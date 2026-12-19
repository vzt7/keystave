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
        "capture" | "principle" | "branch" => {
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
                } else {
                    check::<keystave_core::DistillPrincipleResponse>(command, receipt);
                }
            }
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
    let send = |command: &str, payload| bridge.dispatch_ipc_command(command, payload);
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
        let err = bridge.dispatch_ipc_command(command, payload).unwrap_err();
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
        .dispatch_ipc_command_with_revisions(command, payload, Some(before))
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
            json!({"source_id":"test", "content":"draft"}),
        ),
        (
            "save_markdown_file",
            json!({
                "project_id": scope["active_project_id"], "project_root": scope["active_project_root"],
                "branch_id": "main", "rel_path":"sources/test.md","expected_content":"draft","content":"revision"
            }),
        ),
        ("clear_mutation_log", json!({})),
        ("create_markdown_file", json!({"case_id":"sample"})),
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
    let send = |cmd: &str, payload| bridge.dispatch_ipc_command(cmd, payload);
    let create = || {
        send(
            "create_source_file",
            json!({"source_id":"notes","content":"abc"}),
        )
        .unwrap()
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
        json!({"source_id":"another","content":"keep"}),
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
    let send = |cmd: &str, payload| bridge.dispatch_ipc_command(cmd, payload);
    let base = send("create_markdown_file", json!({"case_id":"base"})).unwrap();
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
