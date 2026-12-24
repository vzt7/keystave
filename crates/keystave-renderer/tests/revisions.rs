use keystave_core::{Vault, ViewportDimension};
use keystave_renderer::WorkbenchController;
use serde_json::json;
use tempfile::TempDir;

#[test]
fn assistant_reads_long_utf8_source_in_full() {
    let tmp = TempDir::new().expect("tempdir");
    let content = format!("{}\r\n末尾𠮷\n", "文".repeat(70_001));
    std::fs::write(tmp.path().join("long.md"), &content).expect("write note");

    let args = json!({ "path": "sources/long.md" });
    let doc = WorkbenchController::read_document_in_root(tmp.path(), &args).expect("read note");
    assert_eq!(doc["truncated"], false);
    assert_eq!(doc["bytes"], content.len());
    assert_eq!(doc["content"], content);
}

#[test]
fn revision_counters_stay_constant_across_read_only_calls() {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let mut wb = WorkbenchController::new(vault, 1280, 800).expect("new controller");

    let initial = wb.snapshot_revisions().expect("revisions");
    assert_eq!(initial.scene, 1);
    assert_eq!(initial.files, 1);
    assert_eq!(initial.mutations, 1);
    assert_eq!(initial.config, 1);
    assert_eq!(initial.tray, 1);

    // Calling snapshot_state, snapshot_revisions, step_frame, and read-only agent tools must not bump revisions.
    let snap = wb.snapshot_state().expect("snapshot_state");
    assert_eq!(snap.revisions, initial);

    let after_step = wb.step_frame(1.0 / 60.0).expect("step_frame");
    assert!(after_step.node_count >= 1);
    assert_eq!(wb.snapshot_revisions().expect("revisions"), initial);

    for (tool, args) in [
        ("keystave_overview", json!({})),
        ("keystave_recall", json!({ "query": "premise" })),
        (
            "keystave_read_document",
            json!({ "path": "cases/getting-started.md" }),
        ),
    ] {
        let outcome = wb.agent_tool_call(tool, args).expect("read tool");
        assert_eq!(
            outcome.snapshot.revisions, initial,
            "read-only tool {tool} must not bump revisions"
        );
    }
}

#[test]
fn mutating_paths_bump_their_domain_revisions() {
    let ws = TempDir::new().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let first_dir = ws.path().join("proj-first");
    let vault = Vault::init(&first_dir).expect("init vault");
    let mut wb = WorkbenchController::new_with_home(ks_home, Some(vault), 1280, 800)
        .expect("new controller");

    let mut r = wb.snapshot_revisions().expect("initial");

    // 1. Scene-only mutations: viewport dimension, scrubber, entity highlight, branch toggle
    wb.set_viewport_dimension(ViewportDimension::D2)
        .expect("set_viewport_dimension");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert_eq!(next.files, r.files);
    r = next;

    wb.set_scrubber_timestamp(Some("2026-06-01".to_string()))
        .expect("set_scrubber_timestamp");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    r = next;

    wb.highlight_entity_thread(Some("Alice".to_string()))
        .expect("highlight_entity_thread");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    r = next;

    wb.set_active_branch("main".to_string(), false)
        .expect("set_active_branch");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    r = next;

    // 2. Write + undo paths bump scene, files, and mutations
    wb.submit_cmd_k_dump(None, "新的决策推演观察 #f-101")
        .expect("submit_cmd_k_dump");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.files > r.files);
    assert!(next.mutations > r.mutations);
    r = next;

    wb.undo_last_mutation(None).expect("undo_last_mutation");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.files > r.files);
    assert!(next.mutations > r.mutations);
    r = next;

    let cleared_snap = wb.clear_mutation_log().expect("clear_mutation_log");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.mutations > r.mutations);
    assert_eq!(next.scene, r.scene);
    assert_eq!(next.files, r.files);
    assert!(cleared_snap.overview.recent_mutations.is_empty());
    r = next;

    // 3. File creation & switching
    wb.create_markdown_file("2026-q4-plan", "Q4 Plan")
        .expect("create_markdown_file");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.files > r.files);
    assert!(next.mutations > r.mutations);
    r = next;

    wb.open_markdown_file("cases/getting-started.md")
        .expect("open_markdown_file");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.files > r.files);
    r = next;

    // 4. What-if sandbox operations
    wb.create_what_if_branch(
        "test-branch",
        Some("getting-started".to_string()),
        None,
        "Hypothetical",
        "H1",
        Some("D1"),
        None,
    )
    .expect("create_what_if_branch");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.mutations > r.mutations);
    r = next;

    wb.discard_what_if_branch("what-if/test-branch")
        .expect("discard_what_if_branch");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.mutations > r.mutations);
    r = next;

    // 5. Config & theme operations
    wb.set_visual_theme("sky").expect("set_visual_theme");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.config > r.config);
    r = next;

    wb.set_agent_permission("autonomous")
        .expect("set_agent_permission");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.config > r.config);
    r = next;

    wb.set_mcp_permission("allow_writes")
        .expect("set_mcp_permission");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.config > r.config);
    assert!(next.tray > r.tray);
    r = next;

    // 6. Tray & runtime mode operations
    wb.configure_system_tray_display(Some("mcp_calls"), Some(true), Some("all"))
        .expect("configure_system_tray_display");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.tray > r.tray);
    assert!(next.config > r.config);
    r = next;

    // 7. Project creation & switching bumps all domains
    let first_pid = wb.snapshot_state().expect("snap").active_project_id;
    let second_dir = ws.path().join("proj-second");
    wb.open_or_init_project_directory(
        &second_dir,
        Some("Second Project"),
        Some("decision_os"),
        Some("desc"),
    )
    .expect("open_or_init_project_directory");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.files > r.files);
    assert!(next.mutations > r.mutations);
    assert!(next.config > r.config);
    assert!(next.tray > r.tray);
    r = next;

    wb.switch_project(&first_pid).expect("switch_project");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.files > r.files);
    assert!(next.mutations > r.mutations);
    assert!(next.config > r.config);
    assert!(next.tray > r.tray);
    r = next;

    // 8. External file watcher batch sync bumps when a file actually changed on disk
    let case_path = first_dir.join(".keystave/cases/getting-started.md");
    let mut content = std::fs::read_to_string(&case_path).expect("read case");
    content.push_str("\n\n<!-- external edit -->\n");
    std::fs::write(&case_path, content).expect("write case");
    wb.sync_external_changes(&[case_path])
        .expect("sync_external_changes");
    let next = wb.snapshot_revisions().expect("revisions");
    assert!(next.scene > r.scene);
    assert!(next.files > r.files);
}

#[test]
fn snapshot_state_delta_omits_unchanged_scene_and_files() {
    let ws = TempDir::new().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let proj_dir = ws.path().join("proj");
    let vault = Vault::init(&proj_dir).expect("init vault");
    let mut wb = WorkbenchController::new_with_home(ks_home, Some(vault), 1280, 800).expect("new");

    // Baseline (None) returns full scene & files without omission markers.
    let full = wb.snapshot_state_delta(None).expect("full delta");
    assert!(full.get("scene").is_some());
    assert!(full.get("vault_files").is_some());
    assert!(full.get("scene_omitted").is_none());
    assert!(full.get("files_omitted").is_none());
    let rev0 = wb.revisions();

    // Config-only bump omits both scene and files while reflecting updated config.
    wb.set_agent_permission("autonomous")
        .expect("set_agent_permission");
    let after_cfg = wb
        .snapshot_state_delta(Some(rev0))
        .expect("config-only delta");
    assert_eq!(after_cfg["scene_omitted"], json!(true));
    assert_eq!(after_cfg["files_omitted"], json!(true));
    assert!(after_cfg.get("scene").is_none());
    assert!(after_cfg.get("vault_files").is_none());
    assert!(after_cfg.get("source_dirs").is_none());
    assert!(after_cfg.get("active_file_content").is_none());
    assert_eq!(after_cfg["agent_permission"], json!("autonomous"));
    let rev1 = wb.revisions();
    assert!(rev1.config > rev0.config);

    // Sources edit omits scene while returning fresh active_file_content & vault_files.
    wb.create_source_file_in_dir(
        "scratch-note",
        "Scratch Note",
        Some("# Scratch\nInitial source line.\n".to_string()),
        None,
        None,
    )
    .expect("create_source_file_in_dir");
    wb.save_markdown_file(
        "sources/scratch-note.md",
        "# Scratch\nUpdated source line.\n",
    )
    .expect("save_markdown_file");
    let after_source = wb.snapshot_state_delta(Some(rev1)).expect("source delta");
    assert_eq!(after_source["scene_omitted"], json!(true));
    assert!(after_source.get("scene").is_none());
    assert!(after_source.get("files_omitted").is_none());
    assert_eq!(
        after_source["active_file_content"],
        json!("# Scratch\nUpdated source line.\n")
    );
    assert!(after_source["vault_files"].is_array());
    let rev2 = wb.revisions();
    assert!(rev2.files > rev1.files);
    assert_eq!(rev2.scene, rev1.scene);

    // Case mutation bumps both scene and files -> full payload with no omission flags.
    wb.submit_cmd_k_dump(Some("inbox".to_string()), "Delta check fact #d-01")
        .expect("submit_cmd_k_dump");
    let after_case = wb.snapshot_state_delta(Some(rev2)).expect("case delta");
    assert!(after_case.get("scene_omitted").is_none());
    assert!(after_case.get("files_omitted").is_none());
    assert!(after_case.get("scene").is_some());
    assert!(after_case.get("vault_files").is_some());
}
