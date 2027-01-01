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

// Unavailable or unauthenticated history leaves the affected hops on hold.
// Opening a project remains independent of the organizer and model settings.
pub(super) fn restore_history(wb: &mut WorkbenchController) -> bool {
    wb.vault.as_mut().is_some_and(|vault| {
        Queue::restore_history(&wb.home_dir, &wb.active_project_id, vault).unwrap_or(false)
    })
}

// An older client may have rebuilt or reclassified the shared projection.
// Restore authenticated checkpoints even when the review panel is closed.
pub(super) fn refresh_external_projection(wb: &mut WorkbenchController) -> Result<()> {
    wb.refresh_project_format()?;
    if wb.project_config_unreadable() {
        // Retain the last usable view. Verification can require a write.
        return Ok(());
    }
    let Some(vault) = wb.vault.as_mut() else {
        return Ok(());
    };
    if vault.refresh_external_projection()? {
        restore_history(wb);
    }
    Ok(())
}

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

fn allow_manual(wb: &WorkbenchController) -> bool {
    allow_background(wb) || wb.agent_permission == "confirm_writes"
}

fn provider_identity(cfg: &keystave_renderer::ByokRouterView) -> Result<String> {
    // Additional pair reviews can incur model charges. Old extraction-only
    // grants cannot authorize them silently. Existing checkpoints stay valid.
    let identity = blake3::hash(&serde_json::to_vec(&(
        "whole-note-and-link-reviews-v3",
        &cfg.provider,
        &cfg.base_url,
        &cfg.model,
    ))?);
    Ok(identity.to_hex().to_string())
}

impl TauriHostBridge {
    /// Window retention hint only. The running scheduler still has to pass all
    /// checks in poll, relay and apply, including sidecar integrity and leases.
    pub fn keep_extraction_in_tray(&self) -> bool {
        self.with_controller(|wb| {
            let root = require_main(wb)?;
            let effective = wb.resolve_byok_snapshot();
            let cfg = effective.effective_config;
            Ok(allow_background(wb)
                && effective.byok_configured
                && cfg.enabled
                && !cfg.model.trim().is_empty()
                && Queue::tray_enabled(
                    &wb.home_dir,
                    root,
                    &wb.active_project_id,
                    &provider_identity(&cfg)?,
                )?)
        })
        .unwrap_or(false)
    }
}

pub(super) fn open(wb: &WorkbenchController, request: Option<&OrganizerPayload>) -> Result<Queue> {
    let root = require_main(wb)?;
    let effective = wb.resolve_byok_snapshot();
    let cfg = effective.effective_config;
    if let Some(p) = request {
        ensure!(
            (allow_background(wb) || (p.action != "configure" && allow_manual(wb)))
                && effective.byok_configured
                && cfg.enabled
                && !cfg.model.trim().is_empty(),
            "Extraction needs a configured model and permission for reversible writes"
        );
        ensure!(
            p.provider.as_ref() == Some(&cfg.provider)
                && p.model.as_ref() == Some(&cfg.model)
                && p.base_url.as_ref() == Some(&cfg.base_url),
            "Model changed. Review extraction settings."
        );
    }
    let mut queue = Queue::open(
        &wb.home_dir,
        root,
        &wb.active_project_id,
        &provider_identity(&cfg)?,
    )?;
    queue.allow_auto = allow_background(wb);
    Ok(queue)
}

fn current(wb: &mut WorkbenchController, request: Option<&OrganizerPayload>) -> Result<Queue> {
    let mut queue = open(wb, request)?;
    queue.refresh_reviews(wb.vault.as_mut().context("No project")?)?;
    Ok(queue)
}

pub fn check_relay(wb: &WorkbenchController, token: &str, body: &Value) -> Result<()> {
    ensure!(allow_manual(wb), "Extraction paused");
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

pub(super) fn enqueue(
    bridge: &TauriHostBridge,
    origin: &WriteOrigin,
    p: OrganizerPayload,
) -> Result<Value> {
    let mut queue = bridge.with_controller(|wb| {
        origin.check(wb)?;
        current(wb, Some(&p))
    })?;
    let sources = p.sources.as_deref().context("Missing selection")?;
    let counts = queue.enqueue(sources)?;
    let mut result = bridge.with_controller(|wb| {
        origin.check(wb)?;
        queue.status_page(wb.vault.as_ref(), p.review_page.unwrap_or_default())
    })?;
    result["enqueue"] = counts;
    Ok(status(result))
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
        current(wb, Some(&p))
    })?;
    let page = |queue: &Queue| {
        bridge.with_controller(|wb| {
            origin.check(wb)?;
            queue.status_page(wb.vault.as_ref(), p.review_page.unwrap_or_default())
        })
    };
    queue.prepare_model(bridge);
    let job = queue.poll(p.scan.unwrap_or(false))?;
    let Some(job) = job else {
        let link = queue.poll_links(bridge, origin)?;
        let mut result = page(&queue)?;
        if let Some(job) = link {
            result["job"] = job;
        }
        return Ok(status(result));
    };
    let prepared = bridge.with_controller(|wb| {
        origin.check(wb)?;
        ensure!(
            allow_background(wb) || (job.manual && allow_manual(wb)),
            "Permission changed"
        );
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
    if !job.manual && queue.plugin_retrieval() && cfg.enabled && cfg.index_sources {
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
        queue = current;
    }
    // Resolve the final context after semantic retrieval. Topic hints belong
    // only to extraction requests, never to candidate fingerprints or links.
    let catalog = bridge.with_controller(|wb| {
        origin.check(wb)?;
        let vault = wb.vault.as_ref().context("No project")?;
        Ok(vault.organizer_topics_for_context(&context)?)
    });
    let (topics, mut hints) = match catalog {
        Ok(value) => value,
        Err(e) => {
            queue.fail(&job.token, "failed")?;
            return Err(e);
        }
    };
    let mut result = page(&queue)?;
    result["job"] = json!({"phase":"extract","manual":job.manual,"token":job.token,"path":job.path,"content":job.content,
        "topics":topics,"kinds":kinds});
    result["job"]["context"] = Value::Array(
        context
            .into_iter()
            .map(|node| {
                let mut item = json!(node);
                if let Some(title) = hints.remove(&node.id) {
                    item["topic"] = Value::String(title);
                }
                item
            })
            .collect(),
    );
    Ok(status(result))
}

pub(super) fn dispatch(
    wb: &mut WorkbenchController,
    mut p: OrganizerPayload,
    known: Option<WorkbenchRevisions>,
) -> Result<Value> {
    let gated = p.action == "apply"
        || p.action == "renew"
        || p.action == "decline"
        || p.action == "retry"
        || (p.action == "configure" && p.enabled == Some(true));
    let mut queue = current(wb, gated.then_some(&p))?;
    let page = p.review_page.unwrap_or_default();
    match p.action.as_str() {
        "status" => {}
        "configure" => queue.configure_request(&p)?,
        "pause" => queue.pause()?,
        "destination" => queue.destination(&p)?,
        "review_passages" => {
            let detail =
                queue.review_passages(wb.vault.as_ref().context("No project")?, page, &p)?;
            return Ok(status(detail));
        }
        "preview" => {
            let mut result = queue.status_page(wb.vault.as_ref(), page)?;
            result["links"] = queue.preview(wb.vault.as_ref().context("No project")?)?;
            return Ok(status(result));
        }
        "retry" => queue.retry()?,
        "resolve_cause" => {
            require_main(wb)?;
            ensure!(allow_manual(wb), "Extraction paused");
            queue.resolve_cause(
                wb.vault.as_mut().context("No project")?,
                p.token.as_deref().context("Missing review ID")?,
                p.decision.as_deref().context("Missing decision")?,
                p.confirmed == Some(true),
            )?;
            return Ok(
                json!({"result":queue.status_page(wb.vault.as_ref(),page)?,"snapshot":wb.snapshot_state_delta(known)?}),
            );
        }
        "acknowledge" => queue.acknowledge(p.token.as_deref().context("Missing review ID")?)?,
        "renew" => queue.renew(p.token.as_deref().context("Missing job")?)?,
        "decline" => queue.decline(p.token.as_deref().context("Missing job")?)?,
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
                let vault = wb.vault.as_mut().context("No project")?;
                queue.apply_links(token, vault, input)?;
                queue.refresh_reviews(vault)?;
                return Ok(
                    json!({"result":queue.status_page(wb.vault.as_ref(),page)?,"snapshot":wb.snapshot_state_delta(known)?}),
                );
            }
            let job = queue.validate(token)?;
            ensure!(
                allow_background(wb) || (job.manual && p.confirmed == Some(true)),
                "Confirm this proposal before writing"
            );
            let concepts = Queue::take_concepts(&mut input)?;
            let review = input
                .as_object_mut()
                .context("Invalid proposal")?
                .remove("review");
            let corrections: Vec<keystave_core::vault::OrganizerCorrection> = input
                .as_object_mut()
                .context("Invalid proposal")?
                .remove("corrections")
                .map(serde_json::from_value)
                .transpose()?
                .unwrap_or_default();
            let proposal = serde_json::from_value(input)?;
            let vault = wb.vault.as_mut().context("No project")?;
            queue.commit(vault, |queue, vault| {
                let mut committed = vault.apply_organizer_with_history(
                    &job.path,
                    &job.content,
                    &job.state,
                    proposal,
                    keystave_core::vault::OrganizerEvidence {
                        matches: queue.matches(token)?,
                        corrections: &corrections,
                        peer: &|p| queue.authorized_peer(p),
                    },
                    keystave_core::vault::OrganizerHistory {
                        recorded: &|p| queue.recorded_peer(p),
                        deferred: &queue.deferred_for(&job.path),
                        pending: &|p| queue.pending_for(p),
                    },
                )?;
                queue.record_evidence(vault, token, &mut committed, concepts)?;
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
                queue.finish(
                    token,
                    committed.state,
                    notes,
                    committed.node_ids.len(),
                    committed.edges,
                    committed.topics,
                )
            })?;
            queue.refresh_reviews(vault)?;
            queue.refresh_joins(vault)?;
            return Ok(
                json!({"result":queue.status_page(wb.vault.as_ref(),page)?,"snapshot":wb.snapshot_state_delta(known)?}),
            );
        }
        _ => bail!("Unknown organizer action"),
    }
    queue.refresh_joins(wb.vault.as_ref().context("No project")?)?;
    Ok(status(queue.status_page(wb.vault.as_ref(), page)?))
}

#[cfg(test)]
mod tests {
    mod cause_review;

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
    fn manual_writes_require_the_current_permission_and_decline_suppresses_auto_replay() {
        let desk = Desktop::new();
        let path = desk.capture();
        desk.bridge
            .dispatch_current("configure_byok_provider", provider())
            .unwrap();
        let setup = json!({"action":"configure","folder":"Inbox","enabled":true});
        let enqueue = json!({"action":"enqueue","sources":[path]});
        let permission = |level: &str| {
            desk.bridge
                .dispatch_current("set_agent_permission", json!({"level":level}))
                .unwrap();
        };
        let poll = || desk.send(json!({"action":"poll","scan":true})).unwrap()["result"].clone();
        permission("read_only");
        assert!(desk.send(enqueue.clone()).is_err());
        permission("confirm_writes");
        assert!(desk.send(setup.clone()).is_err());
        let queued = desk.send(enqueue.clone()).unwrap();
        assert_eq!(queued["result"]["enabled"], false);
        assert_eq!(queued["result"]["manual"], 1);
        assert!(!desk.bridge.keep_extraction_in_tray());
        let result = poll();
        let token = result["job"]["token"].as_str().unwrap();
        desk.relay(token, MODEL).unwrap();
        assert!(desk.send(proposal(token)).is_err());
        assert!(!desk.root.join(GRAPH).exists());
        desk.send(json!({"action":"decline","token":token}))
            .unwrap();
        permission("confirm_risky");
        desk.send(setup).unwrap();
        assert_eq!(poll()["pending"], 0);
        desk.send(enqueue).unwrap();
        let result = poll();
        let token = result["job"]["token"].as_str().unwrap();
        desk.send(json!({"action":"pause"})).unwrap();
        assert!(desk.bridge.keep_extraction_in_tray());
        permission("confirm_writes");
        let mut request = proposal(token);
        request["confirmed"] = json!(true);
        let applied = desk.send(request).unwrap();
        assert_eq!(applied["result"]["manual"], 0);
        assert_eq!(applied["result"]["last"]["path"], path);
        assert!(desk.root.join(GRAPH).exists());
        permission("confirm_risky");
        assert!(!desk.bridge.keep_extraction_in_tray());
    }

    #[test]
    fn recursive_grants_ignore_capture_changes_and_keep_exceptions_after_pause() {
        let d = Desktop::new();
        let choose = |previous: &str, folder: &str, create: bool| {
            d.send(json!({
                "action":"destination","previous":previous,"folder":folder,"new_folder":create
            }))
        };
        for bad in ["../outside", "/root", ".keystave", "target/a", "A//B", ""] {
            assert!(choose("Inbox", bad, true).is_err());
        }
        let nested = "研究/周会/暂存";
        let draft = choose("Inbox", nested, true).unwrap();
        assert_eq!(draft["result"]["folder"], nested);
        assert_eq!(draft["result"]["enabled"], false);
        assert!(!d.root.join(nested).exists());
        assert!(choose("Inbox", "Other", true).is_err());
        let saved = d
            .bridge
            .dispatch_current("capture_note", json!({"raw_text":NOTE}))
            .unwrap();
        assert!(saved["result"]["file_path"]
            .as_str()
            .unwrap()
            .starts_with("sources/研究/周会/暂存/"));
        for path in [
            "研究/公开.md",
            "研究/周会/对外/报告.md",
            "研究组/内部.md",
            "读书/甲/乙.md",
            "root.md",
        ] {
            let file = d.root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, path).unwrap();
        }
        d.bridge
            .dispatch_current("configure_byok_provider", provider())
            .unwrap();
        for invalid in [
            json!({"include":[]}),
            json!({"exclude":["研究"]}),
            json!({"include":[""]}),
            json!({"include":["研究"],"entire":true}),
            json!({"include":["研究"],"exclude":["研究"]}),
        ] {
            let mut request = invalid;
            request["action"] = json!("configure");
            request["enabled"] = json!(true);
            assert!(d.send(request).is_err());
        }
        d.send(json!({"action":"configure","enabled":true,"include":["研究","研究/周会/对外","读书"],"exclude":["研究/周会"]})).unwrap();
        let location = choose(nested, "研究组", false).unwrap();
        assert_eq!(location["result"]["capture"], "研究组");
        assert_eq!(location["result"]["enabled"], true);
        let queued = d.send(json!({"action":"poll","scan":true})).unwrap();
        assert_eq!(queued["result"]["progress"]["total"], 3);
        let paused = d.send(json!({"action":"pause"})).unwrap();
        let changed = choose("研究组", nested, false).unwrap();
        assert_eq!(changed["result"]["enabled"], false);
        assert_eq!(changed["result"]["rules"], paused["result"]["rules"]);
        assert_eq!(changed["result"]["rules"]["研究/周会"], false);
        assert!(
            d.send(json!({"action":"poll","scan":true})).unwrap()["result"]
                .get("job")
                .is_none()
        );
    }

    #[test]
    fn rename_moves_citations_and_checkpoint_without_reextracting_then_undo_restores_them() {
        let d = Desktop::new();
        let path = d.capture();
        let job = d.claim();
        d.send(proposal(job["token"].as_str().unwrap())).unwrap();
        let rename = |to: &str| {
            d.bridge.dispatch_current(
                "move_source_entry",
                json!({
                    "from_rel":"sources/Inbox","to_rel":to,"rename_capture":true
                }),
            )
        };
        fs::create_dir_all(d.root.join("Taken")).unwrap();
        assert!(rename("sources/Taken").is_err());
        assert!(rename("sources/Taken/Notes").is_err());
        let receipt = rename("sources/灵感").unwrap();
        assert!(rename("sources/Stale").is_err());
        let new = path.replace("/Inbox/", "/灵感/");
        let check = |dir: &str, expected: &str| {
            let status = d.send(json!({"action":"poll","scan":true})).unwrap();
            assert_eq!(status["result"]["capture"], dir);
            assert_eq!(status["result"]["folder"], dir);
            assert_eq!(status["result"]["progress"]["extracted"], 1);
            assert_eq!(status["result"]["pending"], 0);
            assert_eq!(
                fs::read_to_string(d.root.join(expected.strip_prefix("sources/").unwrap()))
                    .unwrap(),
                NOTE
            );
            assert!(fs::read_to_string(d.root.join(GRAPH))
                .unwrap()
                .contains(expected));
        };
        check("灵感", &new);
        let id = &receipt["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"];
        assert!(id.is_string());
        d.bridge
            .dispatch_current("undo_last_mutation", json!({"mutation_id":id}))
            .unwrap();
        check("Inbox", &path);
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
        assert_eq!(failed["result"]["progress"]["failed"], 1);
        assert!(desk.send(json!({"action":"renew","token":token})).is_err());
        assert!(desk.send(proposal(token)).is_err());
        assert!(!desk.root.join(GRAPH).exists());
    }

    #[test]
    fn extraction_reports_topics_and_keeps_them_available_across_notes() {
        let desk = Desktop::new();
        desk.capture();
        let job = desk.claim();
        assert_eq!(job["topics"], json!([]));
        let mut input = proposal(job["token"].as_str().unwrap());
        let rows = &mut input["proposal"]["nodes"];
        rows[0]["topic"] = json!("成员排班");
        rows[1]["topic"] = json!("读书会");
        let reply = desk.send(input).unwrap();
        let result = &reply["result"];
        let topics = result["last"]["topics"].as_array().unwrap();
        assert_eq!(topics.len(), 2);
        assert!(topics.contains(&json!("成员排班")) && topics.contains(&json!("读书会")));
        assert_eq!(result["progress"]["nodes"], 2);
        assert_eq!(result["progress"]["extracted"], 1);
        assert_eq!(result["progress"]["skipped"], 0);
        assert!(!desk.root.join(GRAPH).exists());
        fs::write(desk.root.join("Inbox/next.md"), "读书会改期").unwrap();
        fs::write(
            desk.root.join(".keystave/cases/topic-manual.md"),
            "---\ncase_id: topic-manual\ntitle: 手工文档\n---\n\
             - [fact] #manual-101 手工记录\n  - @source: sources/Inbox/next.md#L1\n",
        )
        .unwrap();
        desk.send(json!({"action":"poll","scan":true})).unwrap();
        thread::sleep(Duration::from_millis(1050));
        let next = desk.send(json!({"action":"poll"})).unwrap();
        let job = &next["result"]["job"];
        assert_eq!(job["topics"], result["last"]["topics"]);
        let context = job["context"].as_array().unwrap();
        for (text, title) in [("三人七点下班", "成员排班"), ("读书会定在七点半", "读书会")]
        {
            let point = context.iter().find(|n| n["content"] == text).unwrap();
            assert_eq!(point["topic"], title);
            assert_eq!(point["owned"], false);
        }
        let manual = context.iter().find(|n| n["id"] == "manual-101").unwrap();
        assert!(manual.get("topic").is_none());
        assert_eq!(next["result"]["progress"]["nodes"], 2);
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
            json!({"path":path,"nodes":2,"edges":1,"topics":["Organized notes"]})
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
        // A scan can hold the queue lock during the native close request.
        let held = desk.bridge.with_controller(|wb| open(wb, None)).unwrap();
        assert!(desk.bridge.keep_extraction_in_tray());
        drop(held);
        let before = desk
            .bridge
            .dispatch_current("snapshot_state", json!({}))
            .unwrap();
        let origin = json!({"project_id":before["active_project_id"],"project_root":before["active_project_root"],"branch_id":"main"});
        for level in ["read_only", "confirm_writes"] {
            desk.bridge
                .dispatch_current("set_agent_permission", json!({"level":level}))
                .unwrap();
            assert!(!desk.bridge.keep_extraction_in_tray());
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
        assert!(!desk.bridge.keep_extraction_in_tray());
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
