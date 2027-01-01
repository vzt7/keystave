//! Check the generated contract against real bridge replies, including the lock-free paths.
use super::{ipc_payloads, TauriHostBridge};
use keystave_core::{
    ExternalRecallSeed, ModeChangePreview, ModeDraftValidation, ModeLibraryEntry, ModeSchema,
    SemanticRecallStatus, SemanticSyncStats, SemanticTestResult,
};
use keystave_renderer::{
    CmdKDumpResult, FrameTelemetry, ProjectDirectoryInspection, ThemeSwitchTelemetry,
    UndoRefreshResult, WorkbenchRevisions,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::fs;
use tempfile::TempDir;

// Existing functional tests model a caller acting on the current UI snapshot.
// Isolation tests send raw requests to the real entry point, including missing origins.
impl TauriHostBridge {
    fn current_payload(&self, mut payload: Value) -> Value {
        if payload.is_object() && payload.get("_origin").is_none() {
            let ctx = self.read_context.read().unwrap();
            let root = ctx
                .active_project_root
                .as_ref()
                .map(|p| p.canonicalize().unwrap())
                .unwrap_or_default();
            payload["_origin"] = json!({
                "project_id": ctx.active_project_id, "project_root": root, "branch_id": ctx.active_branch_id,
            });
        }
        payload
    }

    pub(super) fn dispatch_current(&self, command: &str, payload: Value) -> anyhow::Result<Value> {
        self.dispatch_ipc_command(command, self.current_payload(payload))
    }

    pub(super) fn dispatch_current_with_revisions(
        &self,
        command: &str,
        payload: Value,
        known: Option<WorkbenchRevisions>,
    ) -> anyhow::Result<Value> {
        self.dispatch_ipc_command_with_revisions(command, self.current_payload(payload), known)
    }
}

fn check<T: DeserializeOwned>(command: &str, value: &Value) {
    T::deserialize(value).unwrap_or_else(|err| {
        panic!(
            "{command} returned an invalid {}: {err}",
            std::any::type_name::<T>()
        )
    });
}

fn check_snapshot(command: &str, value: &Value) {
    check::<WorkbenchRevisions>(command, &value["revisions"]);
    assert!(
        value["scene_omitted"] == true
            || (value["scene"]["nodes"].is_array() && value["scene"]["edges"].is_array()),
        "{command}: missing scene"
    );
    assert!(
        value["files_omitted"] == true
            || (value["vault_files"].is_array() && value["active_file_content"].is_string()),
        "{command}: missing files"
    );
}

pub(super) fn assert_reply(command: &str, reply: &Value) {
    let (kind, _) = ipc_payloads::contract(command);
    let result = &reply["result"];
    if let Some(snapshot) = reply.get("snapshot") {
        check_snapshot(command, snapshot);
    }
    match kind {
        "snapshot" => check_snapshot(command, reply),
        "frame" | "theme" if reply["snapshot_omitted"] == true => {
            check::<WorkbenchRevisions>(command, &reply["revisions"]);
            check::<FrameTelemetry>(command, &reply["latest_frame"]);
            assert!(reply["active_theme_id"].is_string() && reply["active_dimension"].is_string());
        }
        "frame" => check::<FrameTelemetry>(command, reply),
        "theme" => check::<ThemeSwitchTelemetry>(command, reply),
        "capture" | "principle" | "branch" | "created" => {
            let receipt = if kind == "capture" {
                &reply["upsert"]
            } else {
                result
            };
            assert_eq!(
                receipt["project_id"],
                reply["snapshot"]["active_project_id"]
            );
            if kind == "branch" {
                check::<keystave_core::BranchWhatIfResponse>(command, receipt);
                assert_eq!(receipt["branch_id"], reply["snapshot"]["active_branch_id"]);
            } else {
                assert_eq!(receipt["branch_id"], "main");
                assert!(receipt["mutation_id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty()));
                if kind == "capture" {
                    check::<CmdKDumpResult>(command, reply);
                } else if kind == "created" {
                    check::<keystave_renderer::CreatedDocument>(command, receipt);
                    assert_eq!(receipt["file_path"], reply["snapshot"]["active_file_path"]);
                } else {
                    check::<keystave_core::DistillPrincipleResponse>(command, receipt);
                }
            }
        }
        "note" => {
            assert!(result["file_path"]
                .as_str()
                .is_some_and(|p| p.starts_with("sources/")));
            assert!(result["mutation_id"].is_string());
            assert_eq!(result["branch_id"], "main");
        }
        "organizer" => {
            assert!(result["enabled"].is_boolean());
            assert!(result["pending"].is_number());
        }
        "stepBatch" => {
            check_snapshot(command, &reply["snapshot"]);
            check::<keystave_core::UpsertCaseResponse>(command, result);
            assert!(!result["upserted_node_ids"].as_array().unwrap().is_empty());
            assert_eq!(
                result["file_path"],
                format!(
                    "{}.md",
                    reply["snapshot"]["active_branch_id"].as_str().unwrap()
                )
            );
        }
        "nodeWrite" => {
            check_snapshot(command, &reply["snapshot"]);
            assert!(result["node_id"].as_str().is_some_and(|id| !id.is_empty()));
        }
        "undo" => check::<UndoRefreshResult>(command, reply),
        "schema" => check::<ModeSchema>(command, reply),
        "revisions" => check::<WorkbenchRevisions>(command, reply),
        "library" | "savedMode" | "deletedMode" => {
            check::<Vec<ModeLibraryEntry>>(command, &result["modes"]);
            match kind {
                "library" => assert!(result["active_mode_id"].is_string()),
                "savedMode" => check::<ModeLibraryEntry>(command, &result["entry"]),
                _ => assert!(result["deleted_mode_id"].is_string()),
            }
        }
        "validation" | "preview" => {
            // Defaulted Serde fields are still required arrays in the webview.
            assert!(
                result["errors"].is_array() && result["warnings"].is_array(),
                "{command}"
            );
            if kind == "preview" {
                check::<ModeChangePreview>(command, result);
            } else {
                check::<ModeDraftValidation>(command, result);
            }
        }
        "inspection" => check::<ProjectDirectoryInspection>(command, result),
        "moved" => assert!(result["updated_citations"].is_u64()),
        "imported" => assert!(result["imported_count"].is_u64()),
        "tool" => assert!(reply.get("result").is_some()),
        "rpc" => assert!(reply
            .get("rpc_response")
            .is_some_and(|v| v.is_object() || v.is_null())),
        "key" => {
            assert!(result["saved"].is_boolean() && result["has_embedding_api_key"].is_boolean())
        }
        "connection" => check::<SemanticTestResult>(command, result),
        "sync" if result.get("embedded_now").is_some() => {
            check::<SemanticSyncStats>(command, result)
        }
        "status" | "sync" => check::<SemanticRecallStatus>(command, result),
        "seeds" => check::<Vec<ExternalRecallSeed>>(command, &result["seeds"]),
        _ => panic!("missing IPC reply check for {kind}"),
    }
}

#[test]
fn assistant_writes_check_the_origin_before_committing() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |command: &str, payload| bridge.dispatch_current(command, payload);
    let before = send("snapshot_state", json!({})).unwrap();
    for (command, mut args) in [
        (
            "submit_cmd_k_dump",
            json!({"case_id": "new", "raw_text": "private"}),
        ),
        ("distill_principle", json!({"content": "private"})),
        ("create_what_if_branch", json!({"branch_slug": "private"})),
    ] {
        args["expected_project_id"] = before["active_project_id"].clone();
        assert!(send(command, args.clone()).is_err());
        args["expected_branch_id"] = json!("what-if/stale");
        assert!(send(command, args.clone()).is_err());
        args["expected_project_id"] = json!("wrong");
        args["expected_branch_id"] = json!("main");
        assert!(send(command, args).is_err());
    }
    assert_eq!(
        send("snapshot_state", json!({})).unwrap()["revisions"],
        before["revisions"]
    );
    let branch = send(
        "create_what_if_branch",
        json!({
            "branch_slug":"probe",
            "expected_project_id":before["active_project_id"],
            "expected_branch_id":"main",
        }),
    )
    .unwrap();
    assert_eq!(branch["result"]["branch_id"], "what-if/probe");
    assert!(send("distill_principle", json!({"content":"private"})).is_err());
}

#[test]
fn inspector_and_assistant_allocate_ids_outside_the_visible_scene() {
    let tmp = TempDir::new().unwrap();
    drop(keystave_core::Vault::init_bare(tmp.path()).unwrap());
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let create = |id: &str, content: &str, folded: bool| {
        send(
            "upsert_structured_node",
            json!({
                "case_id":"alpha", "create_only":true,
                "node":{"id":id,"kind":"fact","content":content,"is_folded":folded},
            }),
        )
    };
    let hidden = create("", "Keep folded", true).unwrap();
    assert_eq!(hidden["result"]["node_id"], "f-101");
    assert!(hidden["snapshot"]["scene"]["nodes"]
        .as_array()
        .unwrap()
        .is_empty());
    let case = tmp.path().join(".keystave/cases/alpha.md");
    let before = fs::read(&case).unwrap();
    assert!(create("#f-101", "collision", false).is_err());
    assert!(send(
        "upsert_structured_node",
        json!({
            "case_id":"alpha","create_only":false,
            "node":{"id":"f-deleted","kind":"fact","content":"stale edit"},
        })
    )
    .is_err());
    assert_eq!(fs::read(&case).unwrap(), before);

    let write = send(
        "agent_tool_call",
        scoped(
            &hidden["snapshot"],
            json!({
                "tool":"keystave_upsert","arguments":{"case_id":"alpha","nodes":[
                    {"id":"","kind":"fact","content":"Assistant entry"},
                ]},
            }),
        ),
    )
    .unwrap();
    assert_eq!(write["result"]["upserted_node_ids"], json!(["f-102"]));
    let saved = create("", "Inspector entry", false).unwrap();
    assert_eq!(saved["result"]["node_id"], "f-103");
    let doc = keystave_core::parse_case_markdown(&fs::read_to_string(&case).unwrap()).unwrap();
    assert_eq!(doc.nodes.len(), 3);
    assert_eq!(doc.nodes[0].content, "Keep folded");
    assert!(doc.nodes[0].is_folded);
    assert_eq!(doc.nodes[1].content, "Assistant entry");
    assert_eq!(doc.nodes[2].content, "Inspector entry");
}

#[test]
fn assistant_sandbox_batches_resolve_edges_together_and_undo_as_one() {
    let tmp = TempDir::new().unwrap();
    drop(keystave_core::Vault::init_bare(tmp.path()).unwrap());
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let snapshot = || send("snapshot_state", json!({})).unwrap();
    send(
        "upsert_structured_node",
        json!({"case_id":"one","node":{"id":"base","kind":"fact","content":"Baseline"}}),
    )
    .unwrap();
    let main = tmp.path().join(".keystave/cases/one.md");
    let baseline = fs::read(&main).unwrap();
    let path = tmp.path().join(".keystave/what-if/probe.md");
    let branch = "what-if/probe";
    let created = send(
        "create_what_if_branch",
        json!({"branch_slug":"probe","case_id":"one","pivot_node_id":"base"}),
    )
    .unwrap();
    let before = &created["snapshot"];
    let original = fs::read(&path).unwrap();
    let generation = &before["overview"]["what_if_details"][0]["generation_id"];
    assert!(generation.is_string());
    let batch = |nodes: Value| {
        send(
            "upsert_what_if_nodes",
            json!({"branch_id":branch, "generation_id":generation,"case_id":"one","nodes":nodes}),
        )
    };
    for id in ["bad id", "#first"] {
        assert!(batch(json!([
            {"id":"first","kind":"note","content":"Valid first row"},
            {"id":id,"kind":"fact","content":"Invalid second row"}
        ]))
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(snapshot()["revisions"], before["revisions"]);
        assert_eq!(
            snapshot()["overview"]["recent_mutations"],
            before["overview"]["recent_mutations"]
        );
    }
    let reply = batch(json!([
        {"id":"first","kind":"note","content":"Forward","links":["#base"],"causes":["base"],
        "supports":["base"],"depends_on":["#base"],"falsifies":["base"],"supersedes":["base"]},
        {"id":"base","kind":"fact","content":"Remapped","links":["#first","#base"]}
    ]))
    .unwrap();
    assert_reply("upsert_what_if_nodes", &reply);
    let receipt = &reply["result"];
    assert_eq!(receipt["upserted_node_ids"], json!(["first", "w-base"]));
    assert_eq!(receipt["remapped_node_ids"], json!({"base":"w-base"}));
    assert_eq!(receipt["file_path"], "what-if/probe.md");
    assert_eq!(
        reply["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"],
        receipt["mutation_id"]
    );
    let doc = keystave_core::parse_what_if_markdown(&fs::read_to_string(&path).unwrap()).unwrap();
    let first = doc
        .nodes
        .iter()
        .find(|n| n.id == "first")
        .unwrap()
        .to_upsert_node_input();
    for targets in [
        first.links,
        first.causes,
        first.supports,
        first.depends_on,
        first.falsifies,
        first.supersedes,
    ] {
        assert_eq!(targets, ["#w-base"]);
    }
    let second = doc
        .nodes
        .iter()
        .find(|n| n.id == "w-base")
        .unwrap()
        .to_upsert_node_input();
    assert_eq!(second.links, ["#first", "#base"]);
    let again =
        batch(json!([{"id":"base","kind":"fact","content":"Third","supports":["#w-base"]}]))
            .unwrap();
    assert_eq!(again["result"]["upserted_node_ids"], json!(["w-w-base"]));
    assert_eq!(
        again["result"]["remapped_node_ids"],
        json!({"base":"w-w-base"})
    );
    let doc = keystave_core::parse_what_if_markdown(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(
        doc.nodes.last().unwrap().to_upsert_node_input().supports,
        ["#w-base"]
    );
    for mutation in [&again["result"]["mutation_id"], &receipt["mutation_id"]] {
        send("undo_last_mutation", json!({"mutation_id":mutation})).unwrap();
    }
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(fs::read(main).unwrap(), baseline);
}

#[test]
fn discarded_branches_cannot_be_recreated_or_written_by_stale_steps() {
    let tmp = TempDir::new().unwrap();
    drop(keystave_core::Vault::init_bare(tmp.path()).unwrap());
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let snapshot = || send("snapshot_state", json!({})).unwrap();
    let branch = "what-if/probe";
    let path = tmp.path().join(".keystave/what-if/probe.md");
    send(
        "upsert_structured_node",
        json!({"case_id":"one","node":{"id":"base","kind":"fact","content":"Baseline"}}),
    )
    .unwrap();
    let create = || {
        let created = send(
            "create_what_if_branch",
            json!({"branch_slug":"probe","case_id":"one","pivot_node_id":"base"}),
        )
        .unwrap();
        created["snapshot"]["overview"]["what_if_details"][0]["generation_id"].clone()
    };
    let discard = || send("discard_what_if_branch", json!({"branch_id":branch})).unwrap();
    let node = json!({"id":"late","kind":"note","content":"Late answer"});
    let batch = |generation: &Value| {
        send(
            "upsert_what_if_nodes",
            json!({"branch_id":branch,"generation_id":generation,"case_id":"one","nodes":[node]}),
        )
    };
    let first = create();
    let original = fs::read(&path).unwrap();
    let discarded = discard();
    assert!(batch(&first).is_err());
    assert!(send(
        "upsert_what_if_node",
        json!({"branch_id":branch,"case_id":"one","content":"Late answer"})
    )
    .is_err());
    assert!(send(
        "upsert_structured_node",
        json!({"branch_id":branch,"case_id":"one","create_only":true,"node":node})
    )
    .is_err());
    assert!(!path.exists());
    assert_eq!(snapshot()["active_branch_id"], "main");
    assert_eq!(snapshot()["revisions"], discarded["revisions"]);
    send("undo_last_mutation", json!({})).unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);
    discard();
    let second = create();
    assert_ne!(first, second);
    let before = snapshot();
    let replacement = fs::read(&path).unwrap();
    assert!(batch(&first).is_err());
    assert!(send(
        "upsert_what_if_node",
        json!({
            "branch_id":branch,"generation_id":first,"case_id":"one","content":"Stale dialog"
        })
    )
    .is_err());
    let direct = scoped(
        &before,
        json!({
            "tool":"keystave_upsert", "arguments":{"branch_id":branch,"case_id":"one","nodes":[node]}
        }),
    );
    let error = send("agent_tool_call", direct).unwrap_err();
    assert!(
        error.to_string().contains("upsert_what_if_nodes"),
        "{error}"
    );
    assert_eq!(fs::read(&path).unwrap(), replacement);
    assert_eq!(snapshot()["revisions"], before["revisions"]);
    assert_eq!(
        snapshot()["overview"]["recent_mutations"],
        before["overview"]["recent_mutations"]
    );
    batch(&second).unwrap();
    let current = snapshot();
    let written = fs::read(&path).unwrap();
    let invalidate = |generation: &Value| {
        let args = scoped(
            &current,
            json!({
                "tool":"keystave_invalidate", "arguments":{
                    "generation_id":generation, "case_id":"one","target_node_id":"late"
                }
            }),
        );
        send("agent_tool_call", args)
    };
    for stale in [&Value::Null, &first] {
        assert!(invalidate(stale).is_err());
        assert_eq!(fs::read(&path).unwrap(), written);
        assert_eq!(snapshot()["revisions"], current["revisions"]);
        assert_eq!(snapshot()["overview"], current["overview"]);
    }
    invalidate(&second).unwrap();
    let status = || {
        let doc =
            keystave_core::parse_what_if_markdown(&fs::read_to_string(&path).unwrap()).unwrap();
        doc.nodes
            .into_iter()
            .find(|n| n.id == "late")
            .unwrap()
            .status
    };
    assert_eq!(status(), keystave_core::NodeStatus::Falsified);
    send(
        "revalidate_stale_node",
        json!({
            "case_id":"one", "node_id":"late", "branch_id":branch, "generation_id":second
        }),
    )
    .unwrap();
    assert_eq!(status(), keystave_core::NodeStatus::Active);
}

#[test]
fn deferred_management_and_inspector_writes_from_main_require_the_original_target() {
    let tmp = TempDir::new().unwrap();
    drop(keystave_core::Vault::init_bare(tmp.path()).unwrap());
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    send(
        "upsert_structured_node",
        json!({
            "case_id":"one","node":{"id":"base","kind":"fact","content":"Baseline"}
        }),
    )
    .unwrap();
    let branch = "what-if/probe";
    let path = tmp.path().join(".keystave/what-if/probe.md");
    let create = || {
        let created = send(
            "create_what_if_branch",
            json!({
                "branch_slug":"probe","case_id":"one","pivot_node_id":"base"
            }),
        )
        .unwrap();
        let id = created["snapshot"]["overview"]["what_if_details"][0]["generation_id"].clone();
        send(
            "upsert_what_if_node",
            json!({"branch_id":branch,"generation_id":id,
            "node_id":"shared","kind":"note","content":"Initial"}),
        )
        .unwrap();
        send("set_active_branch", json!({"branch_id":"main"})).unwrap();
        id
    };
    let first = create();
    send(
        "discard_what_if_branch",
        json!({"branch_id":branch,"generation_id":first}),
    )
    .unwrap();
    let second = create();
    assert_ne!(first, second);
    let before = send("snapshot_state", json!({})).unwrap();
    let original = fs::read(&path).unwrap();
    assert_eq!(before["active_branch_id"], "main");
    for (command, mut payload) in [
        (
            "upsert_structured_node",
            json!({"case_id":"one","create_only":false,
            "node":{"id":"shared","kind":"note","content":"Changed"}}),
        ),
        (
            "upsert_structured_node",
            json!({"case_id":"one","create_only":true,
            "node":{"id":"new","kind":"note","content":"Addition"}}),
        ),
        (
            "delete_structured_node",
            json!({"case_id":"one","node_id":"shared"}),
        ),
        (
            "invalidate_node",
            json!({"case_id":"one", "node_id":"shared"}),
        ),
        (
            "revalidate_stale_node",
            json!({"case_id":"one", "node_id":"shared"}),
        ),
        ("delete_what_if_node", json!({"node_id":"shared"})),
        ("update_what_if_branch_meta", json!({"title":"Changed"})),
        ("clone_what_if_branch", json!({"source_branch_id":branch})),
        ("promote_what_if_branch", json!({})),
        ("discard_what_if_branch", json!({})),
    ] {
        if command != "clone_what_if_branch" {
            payload["branch_id"] = json!(branch);
        }
        payload["generation_id"] = first.clone();
        let err = send(command, payload).unwrap_err();
        assert!(
            format!("{err:#}").contains("changed since"),
            "{command}: {err:#}"
        );
        assert_eq!(fs::read(&path).unwrap(), original, "{command}");
        let after = send("snapshot_state", json!({})).unwrap();
        assert_eq!(before["revisions"], after["revisions"], "{command}");
        assert_eq!(before["overview"], after["overview"], "{command}");
    }
    send(
        "delete_what_if_node",
        json!({"branch_id":branch,"generation_id":second,"node_id":"shared"}),
    )
    .unwrap();
    assert!(!fs::read_to_string(path).unwrap().contains("Initial"));
}

#[test]
fn what_if_receipts_report_generated_and_remapped_step_ids_without_overwriting_hidden_steps() {
    let tmp = TempDir::new().unwrap();
    drop(keystave_core::Vault::init_bare(tmp.path()).unwrap());
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    send(
        "upsert_structured_node",
        json!({
            "case_id":"one","node":{"id":"base","kind":"fact","content":"Baseline"},
        }),
    )
    .unwrap();
    let main = tmp.path().join(".keystave/cases/one.md");
    let baseline = fs::read(&main).unwrap();
    send(
        "create_what_if_branch",
        json!({
            "branch_slug":"probe","case_id":"one","pivot_node_id":"base",
        }),
    )
    .unwrap();
    let branch = "what-if/probe";
    let inspector = |id: &str| {
        send(
            "upsert_structured_node",
            json!({
                "case_id":"one","branch_id":branch,"create_only":true,
                "node":{"id":id,"kind":"fact","content":"Folded step","is_folded":true},
            }),
        )
    };
    let hidden = inspector("").unwrap();
    let id = hidden["result"]["node_id"].as_str().unwrap();
    assert!(inspector(id).is_err());
    let step = |id: &str, content: &str| {
        send(
            "upsert_what_if_node",
            json!({
                "branch_id":branch,"case_id":"one","node_id":id,
                "kind":"fact","maturity":"settled","content":content,
            }),
        )
        .unwrap()
    };
    let next = step("", "Another step");
    let remapped = step("base", "Remapped");
    assert_ne!(next["result"]["node_id"], id);
    assert_ne!(remapped["result"]["node_id"], "base");
    let path = tmp.path().join(".keystave/what-if/probe.md");
    let doc = keystave_core::parse_what_if_markdown(&fs::read_to_string(path).unwrap()).unwrap();
    assert!(doc
        .nodes
        .iter()
        .any(|n| n.id == id && n.is_folded && n.content == "Folded step"));
    for (reply, content) in [(next, "Another step"), (remapped, "Remapped")] {
        let id = reply["result"]["node_id"].as_str().unwrap();
        let node = doc.nodes.iter().find(|n| n.id == id).unwrap();
        assert_eq!(node.content, content);
        assert_eq!(node.maturity, Some(keystave_core::NodeMaturity::Settled));
    }
    assert_eq!(fs::read(main).unwrap(), baseline);
}

#[test]
fn invalid_payloads_cannot_toggle_settings_or_delete_keys_by_default() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    for (command, payload) in [
        ("semantic_recall_set_api_key", json!({})),
        ("semantic_recall_set_api_key", json!({"api_key": null})),
        ("set_close_to_tray_enabled", json!({"enabled": "true"})),
        ("set_app_runtime_mode", Value::Null),
        ("set_active_project_mode", json!({})),
        ("set_mcp_project_scope", json!({})),
        (
            "invalidate_node",
            json!({"case_id": "c", "node_id": "n", "target_node_id": "other"}),
        ),
    ] {
        let err = bridge.dispatch_current(command, payload).unwrap_err();
        assert!(
            err.to_string().contains("Invalid IPC payload"),
            "{command}: {err}"
        );
    }
    assert!(
        ipc_payloads::parse_payload::<ipc_payloads::SetAppRuntimeModePayload>(
            "set_active_project_mode",
            json!({"mode": "workbench"})
        )
        .is_err()
    );
}

// External edits can advance unrelated domains. Compare only on a private fixture with no watcher.
fn dispatch(bridge: &TauriHostBridge, command: &str, payload: Value) -> Value {
    let revisions = || bridge.with_controller(|wb| Ok(wb.revisions())).unwrap();
    let before = revisions();
    let reply = bridge
        .dispatch_current_with_revisions(command, payload, Some(before))
        .unwrap_or_else(|err| panic!("{command}: {err:#}"));
    let after = revisions();
    let (_, domains) = ipc_payloads::contract(command);
    let old = json!(before);
    let new = json!(after);
    for (key, value) in new.as_object().unwrap() {
        assert_eq!(
            *value != old[key],
            domains.contains(&key.as_str()),
            "{command}: {key} changed inconsistently with {domains:?}, {before:?} -> {after:?}"
        );
    }
    reply
}

#[test]
fn bridge_effects_match_the_contract_across_all_five_domains() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let scope = bridge
        .dispatch_ipc_command("snapshot_state", json!({}))
        .unwrap();
    for (command, args) in [
        ("snapshot_state", json!({})),
        ("snapshot_revisions", json!({})),
        ("project_mode_schema", json!({})),
        ("list_mode_library", json!({})),
        (
            "validate_mode_draft",
            json!({"yaml":"schema: 1\nid: sample\nextends: _core\n"}),
        ),
        ("preview_mode_change", json!({"mode_id":"decision_os"})),
        ("semantic_recall_status", json!({})),
        ("set_camera_orbit", json!({"yaw":0.42})),
        ("set_scrubber_timestamp", json!({"timestamp":"2026-01-01"})),
        ("highlight_entity_thread", json!({"entity_name":"test"})),
        ("set_visual_theme", json!({"theme_id":"studio"})),
        ("set_close_to_tray_enabled", json!({"enabled":false})),
        ("enter_lightweight_mcp_mode", json!({})),
        ("wake_workbench_from_tray", json!({})),
        ("set_agent_permission", json!({"level":"read_only"})),
        (
            "configure_system_tray_display",
            json!({"menu_show_status":false}),
        ),
        (
            "create_source_directory",
            json!({"rel_dir":"sources/drafts"}),
        ),
        (
            "create_source_file",
            scoped(&scope, json!({"source_id":"test", "content":"draft"})),
        ),
        (
            "save_markdown_file",
            json!({
                "project_id": scope["active_project_id"], "project_root": scope["active_project_root"],
                "branch_id": "main", "rel_path":"sources/test.md","expected_content":"draft","content":"revision"
            }),
        ),
        ("clear_mutation_log", scoped(&scope, json!({}))),
        (
            "create_markdown_file",
            scoped(&scope, json!({"case_id":"sample"})),
        ),
    ] {
        dispatch(&bridge, command, args);
    }
}

#[test]
fn delayed_editor_save_rejects_wrong_scope_and_external_replacements() {
    let tmp = TempDir::new().unwrap();
    let a = tmp.path().join("project-a");
    let b = tmp.path().join("project-b");
    let bridge = TauriHostBridge::open_or_init(&a, 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let create = || {
        send(
            "create_source_file",
            scoped(
                &send("snapshot_state", json!({})).unwrap(),
                json!({"source_id":"notes","content":"abc"}),
            ),
        )
        .unwrap()["snapshot"]
            .take()
    };
    let original = create();
    let edit = json!({
        "project_id": original["active_project_id"], "project_root": original["active_project_root"],
        "branch_id": "main", "rel_path": "sources/notes.md", "expected_content": "abc", "content": "private-A"
    });
    send("open_or_init_project_directory", json!({"path":b})).unwrap();
    let other = create();
    let save = |payload| send("save_markdown_file", payload);
    // Even identical paths and initial bytes do not authorize a save in another project.
    assert!(save(edit.clone()).is_err());
    let mut stale_root = edit.clone();
    stale_root["project_id"] = other["active_project_id"].clone();
    assert!(save(stale_root).is_err());
    let mut stale_id = edit.clone();
    stale_id["project_root"] = other["active_project_root"].clone();
    assert!(save(stale_id).is_err());
    assert_eq!(fs::read(b.join("notes.md")).unwrap(), b"abc");
    send(
        "switch_project",
        json!({"project_id": original["active_project_id"]}),
    )
    .unwrap();
    let before = send("snapshot_state", json!({})).unwrap();
    let mut wrong_branch = edit.clone();
    wrong_branch["branch_id"] = json!("what-if/old");
    assert!(save(wrong_branch).is_err());
    for field in [
        "project_id",
        "project_root",
        "branch_id",
        "expected_content",
    ] {
        let mut missing = edit.clone();
        missing.as_object_mut().unwrap().remove(field);
        assert!(save(missing).is_err());
    }
    let note = a.join("notes.md");
    assert_eq!(fs::read(&note).unwrap(), b"abc");
    fs::write(&note, "xyz").unwrap();
    assert!(save(edit.clone())
        .unwrap_err()
        .to_string()
        .contains("conflict"));
    assert_eq!(fs::read(&note).unwrap(), b"xyz");
    assert_eq!(
        send("snapshot_state", json!({})).unwrap()["overview"]["recent_mutations"],
        before["overview"]["recent_mutations"]
    );
    fs::write(&note, "abc").unwrap();
    send(
        "create_source_file",
        scoped(&original, json!({"source_id":"another","content":"keep"})),
    )
    .unwrap();
    let saved = save(edit).unwrap();
    assert_eq!(saved["active_file_path"], "sources/another.md");
    let mutation = &saved["overview"]["recent_mutations"][0];
    assert_eq!(mutation["source_channel"], "editor-cm6");
    assert_eq!(mutation["summary"], "Edited sources/notes.md");
    assert!(mutation["mutation_id"]
        .as_str()
        .unwrap()
        .starts_with("mut-edit-"));
    assert_eq!(fs::read(note).unwrap(), b"private-A");
    assert_eq!(fs::read(b.join("notes.md")).unwrap(), b"abc");
}

#[test]
fn source_extraction_requires_the_original_mainline_session() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let base = send(
        "create_markdown_file",
        scoped(
            &send("snapshot_state", json!({})).unwrap(),
            json!({"case_id":"base"}),
        ),
    )
    .unwrap();
    let base = &base["snapshot"];
    let id = &base["active_project_id"];
    let case = tmp.path().join(".keystave/cases/base.md");
    let branch = tmp.path().join(".keystave/what-if/probe.md");
    let before = fs::read(&case).unwrap();
    fs::write(tmp.path().join("sample.md"), "Original local note.").unwrap();
    send(
        "create_what_if_branch",
        json!({"branch_slug":"probe","case_id":"base","hypothesis":"sandbox"}),
    )
    .unwrap();
    let sandbox = fs::read(&branch).unwrap();
    let extract = |project: &Value, scope: &str| {
        send(
            "extract_from_source_to_case",
            json!({"project_id": project, "branch_id": scope, "source_path":"sources/sample.md","case_id":"base"}),
        )
    };
    let snapshot = || send("snapshot_state", json!({})).unwrap();
    let start = snapshot();
    assert_eq!(start["active_branch_id"], "what-if/probe");
    assert!(extract(id, "what-if/probe")
        .unwrap_err()
        .to_string()
        .contains("main"));
    assert!(extract(id, "main").is_err());
    assert!(send(
        "submit_cmd_k_dump",
        json!({"case_id":"base","raw_text":"blocked"})
    )
    .is_err());
    assert_eq!(snapshot()["revisions"], start["revisions"]);
    send("set_active_branch", json!({"branch_id":"main"})).unwrap();
    assert!(extract(id, "what-if/probe").is_err());
    assert!(extract(&json!("different"), "main").is_err());
    assert_eq!(fs::read(&case).unwrap(), before);
    assert_eq!(fs::read(&branch).unwrap(), sandbox);
    extract(id, "main").unwrap();
    assert!(fs::read_to_string(case)
        .unwrap()
        .contains("Original local note."));
    assert_eq!(fs::read(branch).unwrap(), sandbox);
}

#[test]
fn importing_a_directory_reports_copied_files_and_returns_the_files_delta() {
    let tmp = TempDir::new().unwrap();
    let folder = tmp.path().join("notes");
    fs::create_dir_all(folder.join("child")).unwrap();
    for name in ["a.md", "child/b.md", ".hidden.md", "child/.DS_Store"] {
        fs::write(folder.join(name), "note").unwrap();
    }
    let bridge = TauriHostBridge::open_or_init(tmp.path().join("vault"), 640, 360).unwrap();
    let reply = dispatch(
        &bridge,
        "import_external_paths_to_source_dir",
        json!({"external_paths":[folder]}),
    );
    assert_eq!(reply["result"]["imported_count"], 2);
    let snapshot = &reply["snapshot"];
    assert_eq!(snapshot["scene_omitted"], true);
    assert_eq!(snapshot["active_file_path"], "sources/notes/a.md");
    assert!(snapshot["vault_files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|file| file["rel_path"] == "sources/notes/child/b.md"));
}

pub(super) fn scoped(snapshot: &Value, mut args: Value) -> Value {
    for key in ["project_id", "project_root", "branch_id"] {
        args[key] = snapshot[format!("active_{key}")].clone();
    }
    args
}

#[test]
fn stale_confirmations_and_creates_cannot_follow_an_mcp_project_switch() {
    let tmp = TempDir::new().unwrap();
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    let bridge = TauriHostBridge::open_or_init(&a, 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let snapshot = || send("snapshot_state", json!({})).unwrap();
    let create = |text| {
        send(
            "create_source_file",
            scoped(&snapshot(), json!({"source_id":"memo","content":text})),
        )
        .unwrap()["snapshot"]
            .take()
    };
    let first = create("original A");
    send("open_or_init_project_directory", json!({"path":b})).unwrap();
    let other = create("original B");
    send(
        "switch_project",
        json!({"project_id":first["active_project_id"]}),
    )
    .unwrap();
    send("dispatch_builtin_mcp_rpc", json!({"rpc":{
        "jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"keystave_overview","arguments":{"project_id":other["active_project_id"]}}
    }})).unwrap();
    let before = snapshot();
    assert_eq!(before["active_project_id"], other["active_project_id"]);
    assert_ne!(first["active_project_id"], other["active_project_id"]);
    for (command, args) in [
        ("clear_mutation_log", json!({})),
        ("trash_vault_entry", json!({"rel_path":"sources/memo.md"})),
        ("create_source_file", json!({"source_id":"other"})),
        ("create_markdown_file", json!({"case_id":"other"})),
    ] {
        let stale = scoped(&first, args.clone());
        assert!(
            send(command, stale.clone()).is_err(),
            "{command} followed the MCP switch"
        );
        let mut moved = stale;
        moved["project_id"] = other["active_project_id"].clone();
        assert!(
            send(command, moved).is_err(),
            "{command} ignored the changed root"
        );
        let mut different_branch = scoped(&other, args.clone());
        different_branch["branch_id"] = json!("what-if/old");
        assert!(send(command, different_branch).is_err());
        assert!(
            send(command, args).is_err(),
            "{command} accepted missing scope"
        );
    }
    let after = snapshot();
    assert_eq!(before["revisions"], after["revisions"]);
    assert_eq!(
        after["overview"]["recent_mutations"],
        other["overview"]["recent_mutations"]
    );
    let back = send(
        "switch_project",
        json!({"project_id":first["active_project_id"]}),
    )
    .unwrap();
    assert_eq!(
        back["overview"]["recent_mutations"],
        first["overview"]["recent_mutations"]
    );
    for (dir, original) in [(&a, "original A"), (&b, "original B")] {
        assert_eq!(fs::read_to_string(dir.join("memo.md")).unwrap(), original);
        assert!(!dir.join("other.md").exists());
        assert!(!dir.join(".keystave/cases/other.md").exists());
    }
}

#[test]
fn document_receipts_report_the_normalized_file_and_its_own_undo_id() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    for (command, input, written, disk) in [
        (
            "create_markdown_file",
            json!({"case_id":"中文标题"}),
            "cases/new-case.md",
            ".keystave/cases/new-case.md",
        ),
        (
            "create_source_file",
            json!({"source_id":"采访.md"}),
            "sources/采访.md",
            "采访.md",
        ),
        (
            "create_source_file",
            json!({"source_id":"memo.txt"}),
            "sources/memo.txt",
            "memo.txt",
        ),
    ] {
        let snap = bridge
            .dispatch_current("snapshot_state", json!({}))
            .unwrap();
        let response = bridge
            .dispatch_current(command, scoped(&snap, input))
            .unwrap();
        let receipt = &response["result"];
        assert_eq!(receipt["file_path"], written);
        assert_eq!(
            receipt["mutation_id"],
            response["snapshot"]["overview"]["recent_mutations"][0]["mutation_id"]
        );
        assert!(tmp.path().join(disk).is_file());
        bridge
            .dispatch_current(
                "undo_last_mutation",
                json!({"mutation_id":receipt["mutation_id"]}),
            )
            .unwrap();
        assert!(!tmp.path().join(disk).exists());
    }
}

#[test]
fn creation_is_mainline_only_and_never_replaces_existing_sources() {
    let tmp = TempDir::new().unwrap();
    let bridge = TauriHostBridge::open_or_init(tmp.path(), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let snapshot = || send("snapshot_state", json!({})).unwrap();
    let scope = snapshot();
    send(
        "create_markdown_file",
        scoped(&scope, json!({"case_id":"base"})),
    )
    .unwrap();
    send(
        "create_source_file",
        scoped(&scope, json!({"source_id":"memo","content":"important"})),
    )
    .unwrap();
    fs::write(tmp.path().join("empty.md"), "").unwrap();
    let main = snapshot();
    for id in ["memo", "memo.md", "sources/memo.md", "empty.md"] {
        let err = send("create_source_file", scoped(&main, json!({"source_id":id}))).unwrap_err();
        assert!(err.to_string().contains("already exists"), "{id}: {err}");
    }
    assert_eq!(fs::read(tmp.path().join("memo.md")).unwrap(), b"important");
    assert_eq!(fs::read(tmp.path().join("empty.md")).unwrap(), b"");
    assert_eq!(
        snapshot()["overview"]["recent_mutations"],
        main["overview"]["recent_mutations"]
    );
    assert_eq!(snapshot()["revisions"], main["revisions"]);
    send(
        "create_what_if_branch",
        json!({"branch_slug":"probe","case_id":"base","hypothesis":"sandbox"}),
    )
    .unwrap();
    let branch = snapshot();
    assert_eq!(branch["active_branch_id"], "what-if/probe");
    for (command, args) in [
        ("create_source_file", json!({"source_id":"blocked"})),
        ("create_markdown_file", json!({"case_id":"blocked"})),
    ] {
        for scope in [&branch, &main] {
            assert!(
                send(command, scoped(scope, args.clone())).is_err(),
                "{command} escaped the sandbox"
            );
        }
    }
    assert!(!tmp.path().join("blocked.md").exists());
    assert!(!tmp.path().join(".keystave/cases/blocked.md").exists());
    assert_eq!(
        snapshot()["overview"]["recent_mutations"],
        branch["overview"]["recent_mutations"]
    );
    assert_eq!(snapshot()["revisions"], branch["revisions"]);
}

#[test]
fn read_only_projects_reject_creates_trash_and_imports_before_touching_disk() {
    let tmp = TempDir::new().unwrap();
    let dir = tmp.path().join("vault");
    drop(TauriHostBridge::open_or_init(&dir, 640, 360).unwrap());
    let meta = dir.join(".keystave/project.json");
    let mut future: Value = serde_json::from_slice(&fs::read(&meta).unwrap()).unwrap();
    future["keystave"]["format"] = json!(99);
    fs::write(meta, serde_json::to_vec(&future).unwrap()).unwrap();
    let input = tmp.path().join("input.md");
    fs::write(&input, "import").unwrap();
    fs::write(dir.join("keep.md"), "untouched").unwrap();
    let bridge = TauriHostBridge::open_or_init(&dir, 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let before = send("snapshot_state", json!({})).unwrap();
    assert_eq!(before["read_only_newer_format"], true);
    for (command, args) in [
        (
            "create_source_file",
            scoped(&before, json!({"source_id":"new/memo"})),
        ),
        (
            "create_markdown_file",
            scoped(&before, json!({"case_id":"memo"})),
        ),
        (
            "trash_vault_entry",
            scoped(&before, json!({"rel_path":"sources/keep.md"})),
        ),
        (
            "import_external_paths_to_source_dir",
            json!({"external_paths":[input],"target_dir":"sources/new"}),
        ),
    ] {
        assert!(
            send(command, args).is_err(),
            "{command} wrote a read-only vault"
        );
    }
    assert!(!dir.join("new").exists());
    assert!(!dir.join(".keystave/cases/memo.md").exists());
    assert_eq!(fs::read(dir.join("keep.md")).unwrap(), b"untouched");
    assert_eq!(
        send("snapshot_state", json!({})).unwrap()["overview"]["recent_mutations"],
        before["overview"]["recent_mutations"]
    );
}

#[test]
fn unreadable_live_config_keeps_the_hud_readable_and_recovers_after_repair() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("A");
    let bridge =
        TauriHostBridge::open_workspace(tmp.path().join("home"), Some(&root), 640, 360).unwrap();
    let send = |cmd: &str, payload| bridge.dispatch_current(cmd, payload);
    let cfg = root.join(".keystave/config.toml");
    let saved = fs::read(&cfg).unwrap();
    for bad in [
        Some("schema = 1\nvault = [1,2,3]\n"),
        Some("[vault\n"),
        None,
    ] {
        let before = send("snapshot_state", json!({})).unwrap();
        let prior = before["revisions"].clone();
        if let Some(text) = bad {
            fs::write(&cfg, text).unwrap();
        } else {
            // Force a filesystem read error without relying on Unix permissions.
            fs::remove_file(&cfg).unwrap();
            fs::create_dir(&cfg).unwrap();
        }
        let poll = send("snapshot_revisions", json!({})).unwrap();
        assert_ne!(poll["config"], prior["config"]);
        let live = send("snapshot_state", json!({})).unwrap();
        assert_eq!(live["read_only_newer_format"], true);
        assert_eq!(live["project_config_unreadable"], true);
        assert_eq!(live["active_file_path"], before["active_file_path"]);
        assert_eq!(live["active_file_content"], before["active_file_content"]);
        assert_eq!(live["scene"]["nodes"], before["scene"]["nodes"]);
        assert_eq!(poll, send("snapshot_revisions", json!({})).unwrap());
        for (tool, arguments) in [
            ("keystave_recall", json!({"query":"note"})),
            ("keystave_overview", json!({})),
            ("keystave_list_sources", json!({})),
            (
                "keystave_read_document",
                json!({"path":live["active_file_path"]}),
            ),
        ] {
            let args = scoped(&live, json!({"tool":tool,"arguments":arguments}));
            let full = send("agent_tool_call", args.clone()).unwrap();
            assert_eq!(full["snapshot"]["project_config_unreadable"], true);
            let compact = bridge
                .dispatch_current_with_revisions(
                    "agent_tool_call",
                    args,
                    Some(serde_json::from_value(poll.clone()).unwrap()),
                )
                .unwrap();
            assert_eq!(compact["result"], full["result"]);
            assert_eq!(compact["snapshot_omitted"], true);
        }
        assert!(send("agent_tool_call", scoped(&live, json!({
            "tool":"keystave_upsert",
            "arguments":{"case_id":"blocked", "nodes":[{"id":"blocked","kind":"fact","content":"no"}]}
        }))).is_err());
        assert!(!root.join(".keystave/cases/blocked.md").exists());
        assert!(send(
            "create_source_file",
            scoped(&live, json!({"source_id":"blocked"}))
        )
        .is_err());
        assert!(!root.join("blocked.md").exists());
        if let Some(text) = bad {
            assert_eq!(fs::read_to_string(&cfg).unwrap(), text);
        } else {
            fs::remove_dir(&cfg).unwrap();
        }
        fs::write(&cfg, &saved).unwrap();
        let recovered = send("snapshot_revisions", json!({})).unwrap();
        assert_ne!(recovered["config"], poll["config"]);
        let ready = send("snapshot_state", json!({})).unwrap();
        assert_eq!(ready["read_only_newer_format"], false);
        assert_ne!(ready["project_config_unreadable"], true);
    }
    let ready = send("snapshot_state", json!({})).unwrap();
    send(
        "create_source_file",
        scoped(&ready, json!({"source_id":"restored"})),
    )
    .unwrap();
    assert!(root.join("restored.md").exists());
}

#[test]
fn pinned_http_ignores_an_unreadable_config_and_unseen_changes_in_the_open_project() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("profile");
    let a = tmp.path().join("A");
    let b = tmp.path().join("B");
    let bridge = TauriHostBridge::open_workspace(home.clone(), Some(&a), 640, 360).unwrap();
    let state = bridge
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    let aid = state["active_project_id"].as_str().unwrap();
    keystave_core::Vault::init(&b).unwrap();
    let bid = keystave_core::register_project_in_home(&home, &b)
        .unwrap()
        .project_id;
    keystave_core::write_mcp_tray_config_in_home(&home, &bid, Some(aid), "none", false).unwrap();
    keystave_core::Vault::open(&a)
        .unwrap()
        .create_source_document("sources/new.md", "A")
        .unwrap();
    fs::write(
        a.join(".keystave/config.toml"),
        "schema = 1\nvault = [1,2,3]\n",
    )
    .unwrap();
    let reply = bridge.dispatch_http_mcp_rpc(json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"keystave_recall","arguments":{"project_id":bid,"query":"notes","switch_project":false}}})).unwrap();
    assert_eq!(
        reply["rpc_response"]["result"]["structuredContent"]["project_id"],
        bid
    );
    bridge
        .with_controller(|wb| {
            assert_eq!(wb.active_project_id, aid);
            assert_eq!(wb.revisions().files, state["revisions"]["files"]);
            assert_eq!(wb.revisions().config, state["revisions"]["config"]);
            Ok(())
        })
        .unwrap();
    let live = bridge
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    assert_eq!(live["project_config_unreadable"], true);
    assert_eq!(live["read_only_newer_format"], true);
    fs::write(
        a.join(".keystave/config.toml"),
        "schema = 99\nvault = [1,2,3]\n",
    )
    .unwrap();
    let future = bridge
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    assert_eq!(future["read_only_newer_format"], true);
    assert_ne!(future["project_config_unreadable"], true);
    assert_ne!(live["revisions"]["config"], future["revisions"]["config"]);
}

#[test]
fn first_agent_read_after_a_marker_upgrade_refreshes_the_writable_snapshot() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("vault");
    keystave_core::Vault::init(&root).unwrap();
    let bridge =
        TauriHostBridge::open_workspace(tmp.path().join("host"), Some(&root), 640, 360).unwrap();
    let scope = bridge
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    let known = serde_json::from_value(scope["revisions"].clone()).unwrap();
    let config = root.join(".keystave/config.toml");
    let original = fs::read_to_string(&config).unwrap();
    fs::write(&config, original.replace("schema = 1", "schema = 99")).unwrap();

    let read = bridge
        .dispatch_current_with_revisions(
            "agent_tool_call",
            scoped(
                &scope,
                json!({"tool":"keystave_recall", "arguments":{"query":"note"}}),
            ),
            Some(known),
        )
        .unwrap();
    assert_eq!(read["snapshot"]["read_only_newer_format"], true);
    assert_ne!(read["snapshot_omitted"], true);

    // A restored backup can be writable again, but never through the
    // transient graph. Reopen the directory to bind the disk index anew.
    fs::write(config, original).unwrap();
    let restored = bridge
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    assert_eq!(restored["read_only_newer_format"], true);
    let reopened = bridge
        .dispatch_current(
            "switch_project",
            json!({"project_id": scope["active_project_id"]}),
        )
        .unwrap();
    assert_eq!(reopened["read_only_newer_format"], false);
}

#[test]
fn first_view_command_after_an_upgrade_cannot_reuse_the_writable_snapshot() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("vault");
    let other = keystave_core::Vault::init(&root).unwrap();
    let bridge =
        TauriHostBridge::open_workspace(tmp.path().join("host"), Some(&root), 640, 360).unwrap();
    let known = serde_json::from_value(bridge.snapshot_revisions().unwrap()).unwrap();
    other
        .db()
        .connection()
        .execute_batch("PRAGMA user_version = 99")
        .unwrap();

    let view = bridge
        .dispatch_current_with_revisions(
            "set_viewport_dimension",
            json!({"dimension": "3d"}),
            Some(known),
        )
        .unwrap();
    assert_ne!(view["snapshot_omitted"], true);
    let snapshot = bridge
        .dispatch_current_with_revisions("snapshot_state", json!({}), Some(known))
        .unwrap();
    assert_eq!(snapshot["read_only_newer_format"], true);
    assert_ne!(snapshot["files_omitted"], true);
}

#[test]
fn live_and_reopened_projects_block_all_four_newer_formats_before_side_effects() {
    check_format_transitions(false);
}

#[test]
fn upgrade_with_unseen_external_generation_still_publishes_a_read_only_snapshot() {
    check_format_transitions(true);
}

fn check_format_transitions(external_change: bool) {
    use keystave_core::Vault;
    for marker in ["project", "config", "mode", "graph"] {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("vault");
        let home = tmp.path().join("host");
        let ks = root.join(".keystave");
        let input = tmp.path().join("input.md");
        fs::write(&input, "import").unwrap();
        let mut other = Vault::init(&root).unwrap();
        let open = || TauriHostBridge::open_workspace(home.clone(), Some(&root), 640, 360).unwrap();
        let live = open();
        let prior: WorkbenchRevisions =
            serde_json::from_value(live.snapshot_revisions().unwrap()).unwrap();
        if external_change {
            other
                .create_source_document("sources/not-yet-seen.md", "new source")
                .unwrap();
        }
        let config = ks.join("config.toml");
        let initial = fs::read_to_string(&config).unwrap();
        fs::write(&config, format!("{initial}\n[future]\nretain=true\n")).unwrap();
        match marker {
            "project" => {
                let file = ks.join("project.json");
                let mut meta: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
                meta["keystave"]["format"] = json!(99);
                fs::write(file, meta.to_string()).unwrap();
            }
            "config" => {
                let data = fs::read_to_string(&config)
                    .unwrap()
                    .replace("schema = 1", "schema = 99");
                fs::write(&config, data).unwrap();
            }
            "mode" => {
                let file = ks.join("modes/decision_os.yml");
                let data =
                    fs::read_to_string(&file)
                        .unwrap()
                        .replacen("schema: 1", "schema: 99", 1);
                fs::write(file, data).unwrap();
            }
            _ => other
                .db()
                .connection()
                .execute_batch("PRAGMA user_version = 99")
                .unwrap(),
        }
        let before = fs::read(&config).unwrap();
        let polled = live
            .snapshot_revisions()
            .unwrap_or_else(|e| panic!("{marker}: {e}"));
        assert!(
            polled["config"].as_u64().unwrap() > prior.config,
            "{marker}"
        );
        let delta = live
            .dispatch_current_with_revisions("snapshot_state", json!({}), Some(prior))
            .unwrap();
        assert_eq!(delta["read_only_newer_format"], true, "{marker}");
        assert_eq!(delta["revisions"], polled);
        assert_eq!(live.snapshot_revisions().unwrap(), polled);
        if external_change {
            assert!(delta["vault_files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f["rel_path"] == "sources/not-yet-seen.md"));
        }
        live.with_controller(|wb| {
            assert!(wb.vault.as_ref().unwrap().db().is_read_only_newer_version());
            Ok(())
        })
        .unwrap();

        assert!(
            Vault::ensure_project_format_writable(&root).is_err(),
            "{marker}"
        );
        assert!(Vault::init_bare(&root).is_err(), "{marker}");
        let check = |bridge: &TauriHostBridge| {
            let snapshot = bridge
                .dispatch_current("snapshot_state", json!({}))
                .unwrap();
            assert_eq!(snapshot["read_only_newer_format"], true, "{marker}");
            for (command, args) in [
                (
                    "create_source_file",
                    scoped(&snapshot, json!({"source_id":"blocked"})),
                ),
                ("create_source_directory", json!({"rel_dir":"sources/new"})),
                (
                    "import_external_paths_to_source_dir",
                    json!({"external_paths":[input],"target_dir":"sources/imported"}),
                ),
                (
                    "configure_byok_provider",
                    json!({"scope":"project","override_global":true,"enabled":true,"provider":"ollama","model":"offline","base_url":"http://127.0.0.1:11434/v1","api_key":"test-only"}),
                ),
            ] {
                let err = bridge
                    .dispatch_current(command, args)
                    .unwrap_err()
                    .to_string();
                assert!(err.contains("read-only"), "{marker} {command}: {err}");
            }
            assert_eq!(fs::read(&config).unwrap(), before);
            assert!(!root.join("blocked.md").exists());
            assert!(!root.join("new").exists());
            assert!(!root.join("imported").exists());
            assert!(!home.join("secrets.toml").exists() && !home.join("secrets.enc").exists());
        };
        check(&live);
        drop(live);
        drop(other);
        check(&open());
    }
}

#[test]
fn desktop_waits_for_a_complete_selection_before_mounting_on_restart() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("home");
    let project = temp.path().join("A");
    keystave_core::Vault::init_bare(&project).unwrap();
    let id = keystave_core::register_project_in_home(&home, &project)
        .unwrap()
        .project_id;
    let tray = home.join("tray-config.json");
    let invalid = json!({"active_project_id":id,"mcp_project_scope":{"version":2}}).to_string();
    fs::write(&tray, &invalid).unwrap();
    let bridge = TauriHostBridge::open_workspace(home.clone(), None, 640, 360).unwrap();
    assert!(bridge
        .with_controller(|wb| Ok(wb.active_project_root().is_none()))
        .unwrap());
    assert!(keystave_core::projects::resolve_registered_active_project(&home).is_none());
    assert_eq!(fs::read_to_string(&tray).unwrap(), invalid);
    fs::write(&tray, json!({"active_project_id":id}).to_string()).unwrap();
    let state = bridge.with_controller(|wb| wb.snapshot_state()).unwrap();
    assert_eq!(state.active_project_id, id);
}

#[test]
fn desktop_restart_never_reselects_an_unrelated_project_for_cli_or_mcp() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("home");
    let active = temp.path().join("active");
    for root in [temp.path().join("other"), active.clone()] {
        keystave_core::Vault::init_bare(&root).unwrap();
        let summary = keystave_core::register_project_in_home(&home, &root).unwrap();
        keystave_core::update_active_project_id_in_home(&home, &summary.project_id).unwrap();
    }
    let tray = home.join("tray-config.json");
    let before = fs::read(&tray).unwrap();
    fs::rename(&active, temp.path().join("moved")).unwrap();
    for replaced in [false, true] {
        if replaced {
            keystave_core::Vault::init_bare(&active).unwrap();
        }
        let bridge = TauriHostBridge::open_workspace(home.clone(), None, 640, 360).unwrap();
        assert!(bridge
            .with_controller(|wb| Ok(wb.active_project_root().is_none()))
            .unwrap());
        assert_eq!(fs::read(&tray).unwrap(), before);
    }
}

#[test]
fn explicit_startup_never_reinitializes_missing_or_replaced_registrations() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("home");
    let root = temp.path().join("active");
    let open = || TauriHostBridge::open_workspace(home.clone(), Some(&root), 640, 360);
    drop(open().unwrap());
    let file = home.join("projects.json");
    let registry = fs::read(&file).unwrap();
    let tray = fs::read(home.join("tray-config.json")).unwrap();
    fs::rename(&root, temp.path().join("moved")).unwrap();
    assert!(open().is_err());
    assert!(!root.exists());
    let replacement = keystave_core::Vault::init_bare(&root).unwrap();
    let metadata = root.join(".keystave/project.json");
    let bytes = fs::read(&metadata).unwrap();
    drop(replacement);
    let graph = root.join(".keystave/graph.sqlite");
    fs::remove_file(&graph).unwrap();
    let startup = TauriHostBridge::open_workspace(home.clone(), None, 640, 360).unwrap();
    let state = startup
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    assert_eq!(state["has_active_project"], false);
    assert!(
        !graph.exists(),
        "listing must not initialize a different project"
    );
    drop(startup);
    assert!(open().is_err());
    assert!(
        !graph.exists(),
        "must reject before opening a different project"
    );
    assert_eq!(fs::read(metadata).unwrap(), bytes);
    assert_eq!(fs::read(&file).unwrap(), registry);
    assert_eq!(fs::read(home.join("tray-config.json")).unwrap(), tray);
    let fresh = temp.path().join("fresh");
    fs::write(&file, "[{}]").unwrap();
    assert!(TauriHostBridge::open_workspace(home, Some(&fresh), 640, 360).is_err());
    assert!(!fresh.exists());
    assert_eq!(fs::read_to_string(file).unwrap(), "[{}]");
}

#[test]
fn explicit_startup_replays_before_registering_or_changing_the_default() {
    for registered in [false, true] {
        let temp = TempDir::new().unwrap();
        let home = temp.path().join("home");
        let target = temp.path().join("target");
        let current = temp.path().join("current");
        let open = |path| TauriHostBridge::open_workspace(home.clone(), Some(path), 640, 360);
        keystave_core::Vault::init_bare(&target).unwrap();
        let meta = target.join(".keystave/project.json");
        if registered {
            drop(open(&target).unwrap());
        } else {
            fs::write(&meta, r#"{"name":"Legacy","extension":42}"#).unwrap();
        }
        drop(open(&current).unwrap());
        let files = [
            meta.clone(),
            home.join("projects.json"),
            home.join("tray-config.json"),
        ];
        let snapshot = || files.each_ref().map(|file| fs::read(file).unwrap());
        let before = snapshot();
        let bad = target.join(".keystave/cases/bad.md");
        fs::write(&bad, [0xff]).unwrap();
        assert!(open(&target).is_err());
        assert_eq!(snapshot(), before);
        fs::remove_file(&bad).unwrap();
        let snap = open(&target)
            .unwrap()
            .dispatch_current("snapshot_state", json!({}))
            .unwrap();
        assert_eq!(
            snap["active_project_root"],
            json!(target.canonicalize().unwrap())
        );
        let metadata: Value = serde_json::from_slice(&fs::read(&meta).unwrap()).unwrap();
        assert_eq!(metadata["project_id"], snap["active_project_id"]);
        if !registered {
            assert_eq!(metadata["extension"], 42);
        }
    }
}

#[test]
fn picking_a_moved_project_requires_an_explicit_rechecked_relocation() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("home");
    let old = temp.path().join("old");
    let moved = temp.path().join("moved");
    let current = temp.path().join("active");
    let open = |path| TauriHostBridge::open_workspace(home.clone(), path, 640, 360);
    drop(open(Some(&old)).unwrap());
    fs::rename(&old, &moved).unwrap();
    keystave_core::Vault::init_bare(&old).unwrap();
    let occupied = old.join(".keystave/project.json");
    let other = fs::read(&occupied).unwrap();
    let path = moved.join(".keystave/project.json");
    let mut meta: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let id = meta["project_id"].clone();
    meta["keystave"]["format"] = json!(99);
    let bytes = meta.to_string();
    fs::write(&path, &bytes).unwrap();
    assert!(open(Some(&moved)).is_err());
    let startup = open(None).unwrap();
    let state = startup
        .dispatch_current("snapshot_state", json!({}))
        .unwrap();
    assert_eq!(state["has_active_project"], false);
    assert_eq!(state["projects"][0]["path_missing"], true);
    drop(startup);

    let bridge = open(Some(&current)).unwrap();
    let send = |command, payload| bridge.dispatch_current(command, payload);
    let registry = home.join("projects.json");
    let before = fs::read(&registry).unwrap();
    let pick = send("inspect_project_directory", json!({"path":moved})).unwrap();
    assert_eq!(pick["result"]["relocate_project_id"], id);
    assert!(pick["result"]["already_registered_project_id"].is_null());
    assert!(send("open_or_init_project_directory", json!({"path":moved})).is_err());
    let relocate = || {
        send(
            "relocate_project_directory",
            json!({
                "project_id":id,"new_path":moved,"reopen":true
            }),
        )
    };
    // Inspection is advisory. Never stamp the ID onto a replacement.
    for changed in [other.as_slice(), br#"{"name":"ID missing"}"#] {
        fs::write(&path, changed).unwrap();
        assert!(relocate().is_err());
        assert_eq!(fs::read(&path).unwrap(), changed);
        assert_eq!(fs::read(&registry).unwrap(), before);
    }
    fs::write(&path, &bytes).unwrap();
    let opened = relocate().unwrap();
    assert_eq!(opened["active_project_id"], id);
    assert_eq!(opened["read_only_newer_format"], true);
    assert_eq!(opened["projects"].as_array().unwrap().len(), 2);
    assert_eq!(
        opened["active_project_root"],
        json!(moved.canonicalize().unwrap())
    );
    assert_eq!(fs::read_to_string(path).unwrap(), bytes);
    assert_eq!(fs::read(occupied).unwrap(), other);
}

#[test]
fn desktop_switch_and_external_poll_reject_a_replaced_project() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let a = tmp.path().join("active");
    let b = tmp.path().join("other");
    let bridge = TauriHostBridge::open_workspace(home.clone(), Some(&a), 640, 360).unwrap();
    keystave_core::Vault::init_bare(&b).unwrap();
    let id = keystave_core::register_project_in_home(&home, &b)
        .unwrap()
        .project_id;
    let replacement = fs::read(a.join(".keystave/project.json")).unwrap();
    fs::write(b.join(".keystave/project.json"), &replacement).unwrap();
    let registry = fs::read(home.join("projects.json")).unwrap();
    let tray = fs::read(home.join("tray-config.json")).unwrap();
    assert!(TauriHostBridge::open_workspace(home.clone(), Some(&b), 640, 360).is_err());
    assert_eq!(fs::read(home.join("projects.json")).unwrap(), registry);
    assert_eq!(fs::read(home.join("tray-config.json")).unwrap(), tray);
    keystave_core::update_active_project_id_in_home(&home, &id).unwrap();
    bridge
        .with_controller(|wb| {
            let original = wb.active_project_id.clone();
            assert!(wb.switch_project(&id).is_err());
            wb.snapshot_revisions()?;
            assert_eq!(wb.active_project_id, original);
            assert_eq!(wb.active_project_root().unwrap(), a.canonicalize()?);
            Ok(())
        })
        .unwrap();
}

#[test]
fn inspecting_an_identified_project_does_not_initialize_or_migrate_its_graph() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("home");
    let folder = temp.path().join("offline");
    let ks = folder.join(".keystave");
    fs::create_dir_all(&ks).unwrap();
    let meta = br#"{"project_id":"offline","name":"Offline"}"#;
    fs::write(ks.join("project.json"), meta).unwrap();
    let bridge = TauriHostBridge::open_workspace(home.clone(), None, 640, 360).unwrap();
    let inspect = || {
        bridge
            .dispatch_current("inspect_project_directory", json!({"path":folder}))
            .unwrap()
    };
    let pick = inspect();
    assert_eq!(pick["result"]["suggested_name"], "Offline");
    assert_eq!(fs::read_dir(&ks).unwrap().count(), 1);
    // Previewing a registered inactive project also builds a project list.
    keystave_core::register_project_in_home(&home, &folder).unwrap();
    let registered = inspect();
    assert_eq!(
        registered["result"]["already_registered_project_id"],
        "offline"
    );
    assert_eq!(fs::read_dir(&ks).unwrap().count(), 1);
    assert_eq!(fs::read(ks.join("project.json")).unwrap(), meta);
}

#[test]
fn picker_confirmations_cannot_initialize_or_mount_a_replacement() {
    let temp = TempDir::new().unwrap();
    let home = temp.path().join("home");
    let active = temp.path().join("active");
    let bridge = TauriHostBridge::open_workspace(home.clone(), Some(&active), 640, 360).unwrap();
    let send = |command, payload| bridge.dispatch_current(command, payload);
    let registry = home.join("projects.json");
    let before = fs::read(&registry).unwrap();
    let selected = temp.path().join("selected");
    let ks = selected.join(".keystave");
    let meta = ks.join("project.json");
    let inspect = || {
        send("inspect_project_directory", json!({"path": selected})).unwrap()["result"]
            ["inspection_revision"]
            .clone()
    };
    let open = |revision: &Value| {
        send(
            "open_or_init_project_directory",
            json!({"path":selected,"inspection_revision":revision}),
        )
    };
    fs::create_dir_all(&ks).unwrap();
    fs::write(&meta, br#"{"project_id":"original"}"#).unwrap();
    let original = inspect();
    assert!(original.is_string());
    fs::rename(&selected, temp.path().join("moved")).unwrap();
    assert!(open(&original).is_err());
    assert!(!selected.exists());
    fs::create_dir(&selected).unwrap();
    let fresh = inspect();
    assert!(open(&original).is_err());
    assert!(!ks.exists());
    fs::rename(&selected, temp.path().join("moved-again")).unwrap();
    assert!(open(&fresh).is_err());
    assert!(!selected.exists());
    fs::create_dir_all(ks.join("cases")).unwrap();
    let legacy = inspect();
    fs::write(&meta, br#"{"project_id":"replacement"}"#).unwrap();
    for stale in [&original, &fresh, &legacy] {
        assert!(open(stale).is_err());
        assert!(!ks.join("graph.sqlite").exists());
        assert_eq!(fs::read(&registry).unwrap(), before);
    }
    let replacement = inspect();
    fs::write(selected.join("idea.md"), "ordinary note edit").unwrap();
    assert_eq!(
        open(&replacement).unwrap()["active_project_id"],
        "replacement"
    );
    let switch = |revision| {
        send(
            "switch_project",
            json!({"project_id":"replacement","inspection_revision":revision}),
        )
    };
    assert!(switch(&original).is_err());
    assert_eq!(
        switch(&replacement).unwrap()["active_project_id"],
        "replacement"
    );
}
