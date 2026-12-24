//! The graph is derived from Markdown. Undo history and pending-write markers are not.
use std::fs;

use keystave_core::{
    GraphDb, UpsertCaseRequest, UpsertNodeInput, Vault, GRAPH_DB_VERSION, PROJECT_FORMAT,
};
use rusqlite::Connection;
use tempfile::TempDir;

fn write_case(vault: &mut Vault, content: &str) -> String {
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "example".into(),
                nodes: vec![UpsertNodeInput {
                    id: "probe".into(),
                    kind: "fact".into(),
                    content: content.into(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap()
        .mutation_id
}

fn commit_token(vault: &Vault) -> String {
    vault
        .db()
        .connection()
        .query_row("SELECT token FROM file_commit WHERE id=1", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn cold_rebuild_preserves_undo_order_and_other_connections() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let file = dir.path().join(".keystave/cases/example.md");
    let db_path = dir.path().join(".keystave/graph.sqlite");
    let first = write_case(&mut vault, "Before");
    let before = fs::read(&file).unwrap();
    let second = write_case(&mut vault, "After");
    let undone = write_case(&mut vault, "Undone");
    assert_eq!(vault.undo().unwrap().mutation_id, undone);
    let expected_hash = vault.snapshot_hash().unwrap();
    let token = commit_token(&vault);
    let reader = GraphDb::open_read_only(&db_path).unwrap();
    // Make the index inconsistent without touching files. An incremental sync would skip it.
    vault
        .db()
        .connection()
        .execute("DELETE FROM nodes", [])
        .unwrap();
    assert_eq!(reader.overview().unwrap().active_nodes, 0);

    let stats = vault.rebuild().unwrap();
    assert_eq!(stats.snapshot_hash, expected_hash);
    assert_eq!(commit_token(&vault), token);
    assert_eq!(reader.overview().unwrap().active_nodes, 1);
    drop(vault);
    let mut reopened = Vault::open(dir.path()).unwrap();
    assert_eq!(reopened.undo().unwrap().mutation_id, second);
    assert_eq!(fs::read(&file).unwrap(), before);
    assert_eq!(reopened.undo().unwrap().mutation_id, first);
    assert!(!file.exists());
}

#[test]
fn failed_rebuild_keeps_last_good_graph_and_undo_history() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let first = write_case(&mut vault, "Keep me");
    let hash = vault.snapshot_hash().unwrap();
    let file = dir.path().join(".keystave/cases/example.md");
    let original = fs::read_to_string(&file).unwrap();
    fs::write(&file, original.replace("Keep me", "New data")).unwrap();
    let broken = dir.path().join(".keystave/cases/z-invalid.md");
    fs::write(&broken, [0xff]).unwrap();

    assert!(vault.rebuild().is_err());
    assert!(vault.db().connection().is_autocommit());
    assert_eq!(vault.snapshot_hash().unwrap(), hash);
    fs::remove_file(broken).unwrap();
    fs::write(&file, original).unwrap();
    drop(vault);
    let mut reopened = Vault::open(dir.path()).unwrap();
    assert_eq!(reopened.undo().unwrap().mutation_id, first);
}

#[test]
fn automatic_rebuild_of_incompatible_index_preserves_undo() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let first = write_case(&mut vault, "Keep history");
    let hash = vault.snapshot_hash().unwrap();
    let token = commit_token(&vault);
    vault
        .db()
        .connection()
        .execute_batch("DROP TABLE nodes; CREATE TABLE nodes (id TEXT, layer INTEGER);")
        .unwrap();
    drop(vault);
    let mut rebuilt = Vault::open(dir.path()).unwrap();
    assert_eq!(rebuilt.snapshot_hash().unwrap(), hash);
    assert_eq!(commit_token(&rebuilt), token);
    assert_eq!(rebuilt.undo().unwrap().mutation_id, first);
}

#[test]
fn unreadable_branch_aborts_single_file_sync_full_sync_and_cold_rebuild() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    write_case(&mut vault, "Keep me");
    let hash = vault.snapshot_hash().unwrap();
    let file = dir.path().join(".keystave/cases/example.md");
    let original = fs::read_to_string(&file).unwrap();
    fs::write(&file, original.replace("Keep me", "New data")).unwrap();
    let branch = dir.path().join(".keystave/what-if/invalid.md");
    fs::write(&branch, "missing frontmatter").unwrap();
    assert!(vault.sync_file(&file).is_err());
    assert_eq!(vault.snapshot_hash().unwrap(), hash);
    assert!(vault.sync_all().is_err());
    assert_eq!(vault.snapshot_hash().unwrap(), hash);
    fs::write(&branch, [0xff]).unwrap();
    assert!(vault.rebuild().is_err());
    assert_eq!(vault.snapshot_hash().unwrap(), hash);
    fs::remove_file(branch).unwrap();
    assert!(vault.sync_file(&file).unwrap());
    assert_ne!(vault.snapshot_hash().unwrap(), hash);
}

#[test]
fn unrecognized_history_is_left_in_place_on_failed_automatic_rebuild() {
    let dir = TempDir::new().unwrap();
    let vault = Vault::init_bare(dir.path()).unwrap();
    vault
        .db()
        .connection()
        .execute_batch(
            "DROP TABLE mutation_log;
         CREATE TABLE mutation_log (legacy_text TEXT);
         INSERT INTO mutation_log VALUES ('irreplaceable');",
        )
        .unwrap();
    drop(vault);
    assert!(Vault::open(dir.path()).is_err());
    let disk = Connection::open(dir.path().join(".keystave/graph.sqlite")).unwrap();
    let text: String = disk
        .query_row("SELECT legacy_text FROM mutation_log", [], |row| row.get(0))
        .unwrap();
    assert_eq!(text, "irreplaceable");
}

#[test]
fn newer_project_metadata_opens_in_memory_without_creating_an_index_or_lock() {
    let dir = TempDir::new().unwrap();
    let ks = dir.path().join(".keystave");
    fs::create_dir_all(&ks).unwrap();
    let future = serde_json::json!({"keystave": {"format": PROJECT_FORMAT + 1}});
    fs::write(ks.join("project.json"), future.to_string()).unwrap();
    let mut vault = Vault::open(dir.path()).unwrap();
    assert!(vault.is_read_only_newer_format());
    assert!(vault.rebuild().is_err());
    assert!(!ks.join("graph.sqlite").exists());
    assert!(!ks.join("write.lock").exists());
}

#[test]
fn live_mode_version_guard_handles_generated_and_handwritten_yaml() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let file = dir.path().join(".keystave/modes/decision_os.yml");
    let future = keystave_core::MODE_SCHEMA + 1;
    for yaml in [
        format!("schema: {future}\nid: decision_os\n"),
        format!("# hand-edited\nid: decision_os\nschema: {future}\n"),
    ] {
        fs::write(&file, &yaml).unwrap();
        assert!(vault.is_read_only_newer_format());
        assert!(vault.rebuild().is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), yaml);
    }
}

#[test]
fn rebuild_refuses_newer_sqlite_even_after_reopen() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    write_case(&mut vault, "Keep history");
    let future = GRAPH_DB_VERSION + 1;
    let db_path = dir.path().join(".keystave/graph.sqlite");
    vault
        .db()
        .connection()
        .pragma_update(None, "user_version", future)
        .unwrap();
    assert!(vault.rebuild().is_err());
    drop(vault);
    let mut reopened = Vault::open(dir.path()).unwrap();
    assert!(reopened.is_read_only_newer_format());
    assert!(reopened.rebuild().is_err());
    assert!(reopened.is_read_only_newer_format());
    let disk = Connection::open(db_path).unwrap();
    assert_eq!(
        disk.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))
            .unwrap(),
        future
    );
    assert_eq!(
        disk.query_row("SELECT count(*) FROM mutation_log", [], |r| r
            .get::<_, i32>(0))
            .unwrap(),
        1
    );
}

#[test]
fn legacy_history_gains_optional_mcp_targets_without_replaying_or_rewriting_undo() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let first = write_case(&mut vault, "before");
    let file = tmp.path().join(".keystave/cases/example.md");
    let before = fs::read(&file).unwrap();
    vault
        .db()
        .connection()
        .execute(
            "ALTER TABLE mutation_log DROP COLUMN canvas_target_json",
            [],
        )
        .unwrap();
    drop(vault);
    let mut vault = Vault::open(tmp.path()).unwrap();
    let previous = vault.overview().unwrap().recent_mutations.remove(0);
    assert_eq!(previous.mutation_id, first);
    assert!(previous.canvas_target.is_none());

    let write = UpsertCaseRequest {
        case_id: "example".into(),
        nodes: vec![UpsertNodeInput {
            id: "probe".into(),
            kind: "fact".into(),
            content: "changed #wrong".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let edited = vault.upsert(&write, "mcp:test").unwrap();
    vault.rebuild().unwrap();
    let latest = vault.overview().unwrap().recent_mutations.remove(0);
    assert_eq!(latest.mutation_id, edited.mutation_id);
    let target = latest.canvas_target.unwrap();
    assert_eq!(target.node_ids, ["probe"]);
    assert_eq!(target.branch_id, "main");
    assert!(!target.inherited);
    vault.undo().unwrap();
    assert_eq!(fs::read(file).unwrap(), before);
}
