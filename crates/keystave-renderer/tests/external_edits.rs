//! Edits made outside Keystave reach the workbench scene once the host's watcher reports them.

use std::fs;
use std::path::PathBuf;

use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

fn workbench() -> (PathBuf, TempDir, WorkbenchController) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let root = vault.root().to_path_buf();
    let wb = WorkbenchController::new(vault, 640, 360).expect("init workbench");
    (root, tmp, wb)
}

fn case_md(case_id: &str, node: &str) -> String {
    format!("---\ncase_id: \"{case_id}\"\ntitle: \"{case_id}\"\nmode: \"decision_os\"\n---\n\n- [fact] #{node} @2026-01-05 Edited elsewhere\n")
}

fn has_node(wb: &WorkbenchController, id: &str) -> bool {
    wb.current_scene
        .nodes
        .iter()
        .any(|n| n.node_id.trim_start_matches('#') == id)
}

#[test]
fn a_case_written_elsewhere_appears_and_a_deleted_one_disappears() {
    let (root, _tmp, mut wb) = workbench();
    let path = root.join(".keystave/cases/outside.md");
    fs::write(&path, case_md("outside", "o-01")).expect("write");
    assert!(wb
        .sync_external_changes(std::slice::from_ref(&path))
        .expect("sync"));
    assert!(has_node(&wb, "o-01"));

    wb.open_markdown_file("cases/outside.md").expect("open");
    fs::remove_file(&path).expect("rm");
    assert!(wb.sync_external_changes(&[path]).expect("sync"));
    assert!(!has_node(&wb, "o-01"));
    let snap = wb.snapshot_state().expect("snapshot");
    assert_ne!(
        snap.active_file_path, "cases/outside.md",
        "the deleted file is no longer open"
    );
}

#[test]
fn edits_the_workbench_has_already_synced_change_nothing() {
    let (root, _tmp, mut wb) = workbench();
    let tutorial = root.join(".keystave/cases/getting-started.md");
    assert!(!wb.sync_external_changes(&[tutorial]).expect("sync"));
}

#[test]
fn edits_outside_the_active_project_or_to_sources_are_left_alone() {
    let (root, _tmp, mut wb) = workbench();
    let other_tmp = TempDir::new().expect("other tempdir");
    let other = other_tmp.path().join(".keystave/cases/elsewhere.md");
    fs::create_dir_all(other.parent().unwrap()).expect("mkdir");
    fs::write(&other, case_md("elsewhere", "e-01")).expect("write");
    let note = root.join("note.md");
    fs::write(&note, "# A note\n").expect("write");

    assert!(!wb.sync_external_changes(&[other, note]).expect("sync"));
    assert!(
        !has_node(&wb, "e-01"),
        "another project syncs when it is opened"
    );
}

#[test]
fn remote_notes_and_history_refresh_only_their_domains() {
    let (root, _tmp, mut wb) = workbench();
    let mut writer = Vault::open(&root).unwrap();
    let initial = wb.snapshot_revisions().unwrap();
    writer
        .save_source_document("sources/shared.md", "one", None, "desktop")
        .unwrap();
    let after = wb.snapshot_revisions().unwrap();
    assert_eq!(after.scene, initial.scene);
    assert!(after.files > initial.files && after.mutations > initial.mutations);
    wb.open_markdown_file("sources/shared.md").unwrap();
    let opened = wb.revisions();
    writer
        .save_source_document("sources/shared.md", "two", Some("one"), "desktop")
        .unwrap();
    let snap = wb.snapshot_state_delta(Some(opened)).unwrap();
    assert_eq!(snap["scene_omitted"], true);
    assert_eq!(snap["active_file_content"], "two");
    let saved = wb.revisions();
    writer.clear_mutation_log().unwrap();
    let cleared = wb.snapshot_revisions().unwrap();
    assert_eq!(cleared.scene, saved.scene);
    assert_eq!(cleared.files, saved.files);
    assert!(cleared.mutations > saved.mutations);
}

#[test]
fn switching_projects_uses_a_fresh_baseline_and_ignores_late_watcher_paths() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("first");
    let first = Vault::init_bare(&root).unwrap();
    let mut wb =
        WorkbenchController::new_with_home(tmp.path().join("home"), Some(first), 640, 360).unwrap();
    let first_id = wb.active_project_id.clone();
    let mut other = Vault::open(&root).unwrap();
    let second = tmp.path().join("second");
    wb.open_or_init_project_directory(&second, Some("Second"), None, None)
        .unwrap();
    let before = wb.snapshot_revisions().unwrap();
    let path = root.join(".keystave/cases/outside.md");
    fs::write(&path, case_md("outside", "new-in-first")).unwrap();
    other.sync_all().unwrap();
    assert!(!wb.sync_external_changes(&[path]).unwrap());
    assert_eq!(wb.snapshot_revisions().unwrap(), before);
    assert!(!has_node(&wb, "new-in-first"));
    wb.switch_project(&first_id).unwrap();
    assert!(has_node(&wb, "new-in-first"));
    let current = wb.revisions();
    assert!(current.scene > before.scene && current.files > before.files);
    assert_eq!(wb.snapshot_revisions().unwrap(), current);
}
