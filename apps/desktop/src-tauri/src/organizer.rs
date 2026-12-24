//! Recording never needs a model. The organizer can only reconcile a leased
//! source with the managed graph, never edit the source or issue chat commands.
use super::{ipc_payloads::OrganizerPayload, organizer_queue::Queue, TauriHostBridge, WriteOrigin};
use anyhow::{bail, ensure, Context, Result};
use keystave_core::{
    semantic::{load_semantic_config, search_organizer_seeds},
    Vault,
};
use keystave_renderer::{WorkbenchController, WorkbenchRevisions};
use serde_json::{json, Value};
use std::path::Path;

fn require_main(wb: &WorkbenchController) -> Result<&Path> {
    ensure!(
        wb.active_branch_id == "main",
        "Switch to main to record or organize notes"
    );
    let vault = wb.vault.as_ref().context("No open project")?;
    ensure!(!vault.is_read_only_newer_format(), "Project is read-only");
    Ok(vault.root())
}

pub(super) fn capture(
    wb: &mut WorkbenchController,
    raw: &str,
    known: Option<WorkbenchRevisions>,
) -> Result<Value> {
    let root = require_main(wb)?;
    ensure!(!raw.trim().is_empty(), "Write a note first");
    let folder = Queue::capture_folder(&wb.home_dir, root, &wb.active_project_id)?;
    let folder = if folder.is_empty() { "Inbox" } else { &folder };
    // One new file per capture. No append race with editors and undoing a
    // note doesn't depend on any later captures in the same day.
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S");
    let path = format!(
        "sources/{folder}/{stamp}-{}.md",
        &uuid::Uuid::new_v4().simple().to_string()[..10]
    );
    let dest = Vault::resolve_rel_path_in_root(root, &path)?;
    ensure!(
        !dest
            .ancestors()
            .take_while(|p| *p != root)
            .any(Path::is_symlink),
        "Capture folder cannot be a symlink"
    );
    let project = wb.active_project_id.clone();
    let mutation = wb
        .vault
        .as_mut()
        .unwrap()
        .create_source_document(&path, raw)?;
    Ok(json!({
        "result": {"project_id": project, "branch_id":"main", "file_path":path, "mutation_id":mutation},
        "snapshot": wb.snapshot_state_delta(known)?
    }))
}

fn allow_background(wb: &WorkbenchController) -> bool {
    matches!(wb.agent_permission.as_str(), "confirm_risky" | "autonomous")
}

fn open(wb: &WorkbenchController, request: Option<&OrganizerPayload>) -> Result<Queue> {
    let root = require_main(wb)?;
    let effective = wb.resolve_byok_snapshot();
    let cfg = effective.effective_config;
    if let Some(p) = request {
        ensure!(
            allow_background(wb)
                && effective.byok_configured
                && cfg.enabled
                && !cfg.model.trim().is_empty(),
            "Automatic organization needs a configured model and permission for reversible writes"
        );
        ensure!(
            p.provider.as_ref() == Some(&cfg.provider)
                && p.model.as_ref() == Some(&cfg.model)
                && p.base_url.as_ref() == Some(&cfg.base_url),
            "Model changed. Review automatic organization settings."
        );
    }
    // Additional pair reviews can incur model charges. Old extraction-only
    // grants cannot authorize them silently. Existing checkpoints stay valid.
    let identity = blake3::hash(&serde_json::to_vec(&(
        "whole-note-and-link-reviews-v3",
        &cfg.provider,
        &cfg.base_url,
        &cfg.model,
    ))?);
    Queue::open(
        &wb.home_dir,
        root,
        &wb.active_project_id,
        &identity.to_hex(),
    )
}

pub fn check_relay(wb: &WorkbenchController, token: &str, body: &Value) -> Result<()> {
    ensure!(allow_background(wb), "Automatic writes paused");
    let effective = wb.resolve_byok_snapshot();
    ensure!(
        effective.byok_configured && body["model"] == effective.effective_config.model,
        "Organizer model changed"
    );
    open(wb, None)?.validate_for_relay(token)
}

fn status(value: Value) -> Value {
    json!({"snapshot_omitted":true,"result":value})
}

// Scan source trees and hash files without holding the workbench controller.
// A job is re-bound to the current scope before returning any model context.
pub(super) fn poll(
    bridge: &TauriHostBridge,
    origin: &WriteOrigin,
    p: OrganizerPayload,
) -> Result<Value> {
    let mut queue = bridge.with_controller(|wb| {
        origin.check(wb)?;
        open(wb, Some(&p))
    })?;
    let job = queue.poll(p.scan.unwrap_or(false))?;
    let Some(job) = job else {
        let link = queue.poll_links(bridge, origin)?;
        let mut result = queue.status();
        if let Some(job) = link {
            result["job"] = job;
        }
        return Ok(status(result));
    };
    let mut result = queue.status();
    let prepared = bridge.with_controller(|wb| {
        origin.check(wb)?;
        ensure!(allow_background(wb), "Permission changed");
        let vault = wb.vault.as_mut().context("No project")?;
        let context = vault.organizer_context(&job.path, &job.state)?;
        let mode = vault.active_mode_schema()?;
        let kinds = mode.kinds.keys().cloned().collect::<Vec<_>>();
        Ok((context, kinds, vault.root().to_owned(), wb.home_dir.clone()))
    });
    let (mut context, kinds, root, home) = match prepared {
        Ok(value) => value,
        Err(e) => {
            queue.fail(&job.token, "failed")?;
            return Err(e);
        }
    };
    let cfg = load_semantic_config(&home, Some(&root));
    if cfg.enabled && cfg.index_sources {
        // A chat grant alone never allows a second endpoint to see a note.
        // Release both locks across the optional, time-bounded embedding call.
        queue.validate_for_relay(&job.token)?;
        drop(queue);
        let search =
            search_organizer_seeds(&root, &home, &job.content, &context).unwrap_or_default();
        let mut current = bridge.with_controller(|wb| {
            origin.check(wb)?;
            open(wb, Some(&p))
        })?;
        current.validate_for_relay(&job.token)?;
        let latest = load_semantic_config(&home, Some(&root));
        let authorized =
            latest.enabled && latest.index_sources && cfg.model_key() == latest.model_key();
        if authorized && search.needs_bg && latest.auto_index {
            bridge
                .semantic_indexer
                .schedule(root, home, None, search.needs_force, false);
        }
        if authorized && !search.hits.is_empty() {
            let (extra, matches) = bridge.with_controller(|wb| {
                origin.check(wb)?;
                let vault = wb.vault.as_ref().context("No project")?;
                Ok(vault.organizer_matches(&search.hits).unwrap_or_default())
            })?;
            if !matches.is_empty() {
                current.bind_matches(&job.token, matches)?;
                for candidate in extra {
                    if let Some(old) = context.iter_mut().find(|n| n.id == candidate.id) {
                        // Keep the original provenance, ordering and ownership.
                        if !old.owned {
                            old.content = candidate.content;
                        }
                    } else {
                        context.push(candidate);
                    }
                }
            }
        }
        result = current.status();
    }
    result["job"] = json!({"phase":"extract","token":job.token,"path":job.path,"content":job.content,
        "context":context,"kinds":kinds});
    Ok(status(result))
}

pub(super) fn dispatch(
    wb: &mut WorkbenchController,
    mut p: OrganizerPayload,
    known: Option<WorkbenchRevisions>,
) -> Result<Value> {
    let gated = p.action == "apply"
        || p.action == "renew"
        || p.action == "retry"
        || (p.action == "configure" && p.enabled == Some(true));
    let mut queue = open(wb, gated.then_some(&p))?;
    match p.action.as_str() {
        "status" => {}
        "configure" => queue.configure(
            p.enabled.context("Missing consent")?,
            p.folder.as_deref().context("Missing folder")?,
        )?,
        "retry" => queue.retry()?,
        "acknowledge" => queue.acknowledge(p.token.as_deref().context("Missing review ID")?)?,
        "renew" => queue.renew(p.token.as_deref().context("Missing job")?)?,
        "fail" => {
            let reason = p.reason.as_deref().unwrap_or("failed");
            ensure!(
                matches!(
                    reason,
                    "context"
                        | "output"
                        | "size"
                        | "responseSize"
                        | "auth"
                        | "rejected"
                        | "invalid"
                        | "failed"
                        | "timeout"
                ),
                "Unknown organizer failure"
            );
            queue.fail(p.token.as_deref().context("Missing job")?, reason)?;
        }
        "apply" => {
            let token = p.token.as_deref().context("Missing job")?;
            let mut input = p.proposal.take().context("Missing proposal")?;
            if queue.is_link_job(token)? {
                queue.apply_links(token, wb.vault.as_mut().context("No project")?, input)?;
                return Ok(
                    json!({"result":queue.status(),"snapshot":wb.snapshot_state_delta(known)?}),
                );
            }
            let job = queue.validate(token)?;
            let concepts = Queue::take_concepts(&mut input)?;
            let review = input
                .as_object_mut()
                .context("Invalid proposal")?
                .remove("review");
            let proposal = serde_json::from_value(input)?;
            let vault = wb.vault.as_mut().context("No project")?;
            let committed = vault.apply_organizer_with_matches(
                &job.path,
                &job.content,
                &job.state,
                proposal,
                queue.matches(token)?,
            )?;
            let mut notes: Vec<_> = committed
                .review
                .into_iter()
                .map(|id| format!("#{id}"))
                .collect();
            if let Some(note) = review
                .as_ref()
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                notes.insert(0, note.to_owned());
            }
            queue.record_concepts(token, &committed.aliases, concepts)?;
            queue.complete(
                token,
                committed.state,
                notes,
                committed.node_ids.len(),
                committed.edges,
            )?;
            return Ok(json!({"result":queue.status(),"snapshot":wb.snapshot_state_delta(known)?}));
        }
        _ => bail!("Unknown organizer action"),
    }
    Ok(status(queue.status()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf, thread, time::Duration};
    use tempfile::TempDir;

    const NOTE: &str = " \t三人七点下班。\r\n读书会定在七点半。  \r\n\r\n";
    const GRAPH: &str = ".keystave/cases/organized-notes.md";
    const MODEL: &str = "local-organizer";

    struct Desktop {
        bridge: TauriHostBridge,
        root: PathBuf,
        temp: TempDir,
    }

    fn provider() -> Value {
        json!({"provider":"ollama", "base_url":"http://127.0.0.1:11434/v1", "model":MODEL})
    }

    fn proposal(token: &str) -> Value {
        json!({"action":"apply", "token":token, "proposal":{"nodes":[
            {"key":"n1","kind":"fact","content":"三人七点下班","line_start":1,"line_end":1},
            {"key":"n2","kind":"decision","content":"读书会定在七点半","line_start":2,"line_end":2,
             "edges":[{"relation":"causes","target":"n1"}]}
        ],"review":""}})
    }

    impl Desktop {
        fn new() -> Self {
            let temp = TempDir::new().unwrap();
            let root = temp.path().join("notes");
            let home = temp.path().join("home");
            let bridge = TauriHostBridge::open_workspace(home, Some(&root), 900, 600).unwrap();
            Self { bridge, root, temp }
        }

        fn capture(&self) -> String {
            let saved = self
                .bridge
                .dispatch_current("capture_note", json!({"raw_text":NOTE}))
                .unwrap();
            let file = saved["result"]["file_path"].as_str().unwrap();
            assert!(file.starts_with("sources/Inbox/"));
            assert!(saved["result"]["mutation_id"].is_string());
            assert_eq!(
                saved["result"]["project_id"],
                saved["snapshot"]["active_project_id"]
            );
            assert_eq!(
                fs::read(Vault::resolve_rel_path_in_root(&self.root, file).unwrap()).unwrap(),
                NOTE.as_bytes()
            );
            file.into()
        }

        // Exercise the production bridge, stopping just short of HTTP. The
        // model is local and all proposals below are explicit test data.
        fn send(&self, mut request: Value) -> Result<Value> {
            request
                .as_object_mut()
                .unwrap()
                .extend(provider().as_object().unwrap().clone());
            self.bridge.dispatch_current("organizer", request)
        }

        fn claim(&self) -> Value {
            self.bridge
                .dispatch_current("configure_byok_provider", provider())
                .unwrap();
            let poll = json!({"action":"poll","scan":true});
            let before = self.send(poll.clone()).unwrap();
            assert_eq!(before["result"]["enabled"], false);
            assert!(before["result"].get("job").is_none());
            self.send(json!({"action":"configure","folder":"Inbox","enabled":true}))
                .unwrap();
            let queued = self.send(poll).unwrap();
            assert_eq!(queued["result"]["pending"], 1);
            assert!(queued["result"].get("job").is_none());
            thread::sleep(Duration::from_millis(1050));
            let ready = self.send(json!({"action":"poll","scan":false})).unwrap();
            let job = &ready["result"]["job"];
            assert_eq!(job["content"], NOTE);
            assert!(job["context"].is_array() && job["kinds"].is_array());
            assert!(self.relay(job["token"].as_str().unwrap(), MODEL).is_ok());
            job.clone()
        }

        fn relay(&self, token: &str, model: &str) -> Result<()> {
            self.bridge
                .with_controller(|wb| check_relay(wb, token, &json!({"model":model})))
        }
    }

    #[test]
    fn a_grant_that_excluded_large_notes_cannot_send_whole_files_without_consent() {
        let desk = Desktop::new();
        desk.bridge
            .dispatch_current("configure_byok_provider", provider())
            .unwrap();
        desk.bridge
            .with_controller(|wb| {
                let cfg = wb.resolve_byok_snapshot().effective_config;
                let legacy = blake3::hash(&serde_json::to_vec(&(
                    &cfg.provider,
                    &cfg.base_url,
                    &cfg.model,
                ))?);
                Queue::open(
                    &wb.home_dir,
                    &desk.root,
                    &wb.active_project_id,
                    &legacy.to_hex(),
                )?
                .configure(true, "Notes")
            })
            .unwrap();
        let paused = desk.send(json!({"action":"poll","scan":true})).unwrap();
        assert_eq!(paused["result"]["folder"], "Notes");
        assert_eq!(paused["result"]["enabled"], false);
        assert_eq!(paused["result"]["reauthorize"], true);
        let granted = desk
            .send(json!({"action":"configure","folder":"Notes","enabled":true}))
            .unwrap();
        assert_eq!(granted["result"]["enabled"], true);
    }

    #[test]
    fn renewals_and_provider_failures_are_bound_to_the_active_job() {
        let desk = Desktop::new();
        desk.capture();
        let job = desk.claim();
        let token = job["token"].as_str().unwrap();
        desk.send(json!({"action":"renew","token":token})).unwrap();
        assert!(desk
            .send(json!({"action":"fail","token":token,"reason":"raw provider response"}))
            .is_err());
        let failed = desk
            .send(json!({"action":"fail","token":token,"reason":"context"}))
            .unwrap();
        assert_eq!(failed["result"]["review"][0]["reason"], "context");
        assert_eq!(failed["result"]["pending"], 0);
        assert_eq!(failed["result"]["retryable"], true);
        assert!(desk.send(json!({"action":"renew","token":token})).is_err());
        assert!(desk.send(proposal(token)).is_err());
        assert!(!desk.root.join(GRAPH).exists());
    }

    #[test]
    fn offline_capture_is_exact_and_leases_commit_only_once_after_consent() {
        let desk = Desktop::new();
        assert!(desk
            .bridge
            .dispatch_current("capture_note", json!({"raw_text":"  \n"}))
            .is_err());
        let path = desk.capture();
        assert!(!desk.root.join(GRAPH).exists());
        assert!(desk
            .send(json!({"action":"configure","folder":"Inbox","enabled":true}))
            .is_err());
        let job = desk.claim();
        assert_eq!(job["path"], path);
        let token = job["token"].as_str().unwrap();
        assert!(desk.relay(token, "another-model").is_err());
        assert!(
            desk.send(json!({"action":"poll","scan":true})).unwrap()["result"]
                .get("job")
                .is_none()
        );

        let reply = desk.send(proposal(token)).unwrap();
        assert_eq!(reply["result"]["pending"], 0);
        assert_eq!(
            reply["result"]["last"],
            json!({"path":path,"nodes":2,"edges":1})
        );
        let file = desk.root.join(GRAPH);
        let written = fs::read_to_string(&file).unwrap();
        assert!(written.contains(&format!("{path}#L1")));
        assert!(written.contains(&format!("{path}#L2")));
        assert_eq!(
            fs::read_to_string(Vault::resolve_rel_path_in_root(&desk.root, &path).unwrap())
                .unwrap(),
            NOTE
        );
        assert!(desk.relay(token, MODEL).is_err());
        assert!(desk.send(proposal(token)).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), written);
    }

    #[test]
    fn editing_the_source_or_pausing_invalidates_late_relay_and_apply() {
        let desk = Desktop::new();
        let path = desk.capture();
        let job = desk.claim();
        let token = job["token"].as_str().unwrap();
        let file = Vault::resolve_rel_path_in_root(&desk.root, &path).unwrap();
        fs::write(&file, "外部编辑器改成八点。").unwrap();
        assert!(desk.relay(token, MODEL).is_err());
        assert!(desk.send(proposal(token)).is_err());

        fs::write(&file, NOTE).unwrap();
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":false}))
            .unwrap();
        assert!(desk.relay(token, MODEL).is_err());
        assert!(desk.send(proposal(token)).is_err());
        desk.send(json!({"action":"configure","folder":"Inbox","enabled":true}))
            .unwrap();
        assert!(desk.relay(token, MODEL).is_err());
        assert!(desk.send(proposal(token)).is_err());
        assert!(!desk.root.join(GRAPH).exists());
    }

    #[test]
    fn organizer_cannot_write_after_permission_or_project_changes() {
        let desk = Desktop::new();
        desk.capture();
        let job = desk.claim();
        let token = job["token"].as_str().unwrap();
        let before = desk
            .bridge
            .dispatch_current("snapshot_state", json!({}))
            .unwrap();
        let origin = json!({"project_id":before["active_project_id"],"project_root":before["active_project_root"],"branch_id":"main"});
        for level in ["read_only", "confirm_writes"] {
            desk.bridge
                .dispatch_current("set_agent_permission", json!({"level":level}))
                .unwrap();
            assert!(desk.relay(token, MODEL).is_err());
            assert!(desk.send(json!({"action":"renew","token":token})).is_err());
            assert!(desk.send(proposal(token)).is_err());
        }
        desk.bridge
            .dispatch_current("set_agent_permission", json!({"level":"confirm_risky"}))
            .unwrap();

        let other = desk.temp.path().join("other");
        fs::create_dir_all(&other).unwrap();
        desk.bridge
            .dispatch_current("open_or_init_project_directory", json!({"path":other}))
            .unwrap();
        assert!(desk.relay(token, MODEL).is_err());
        assert!(desk.send(proposal(token)).is_err());
        assert!(desk
            .send(json!({"_origin":origin,"action":"poll","scan":true}))
            .is_err());
        assert!(desk
            .bridge
            .dispatch_current("capture_note", json!({"_origin":origin,"raw_text":NOTE}))
            .is_err());
        assert!(!other.join("Inbox").exists());
        assert!(!other.join(GRAPH).exists() && !desk.root.join(GRAPH).exists());
    }
}
