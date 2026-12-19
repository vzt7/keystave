//! A project generation is visible to all clients at the same commit as its data.
use keystave_core::{GraphDb, Vault};

fn add_case(vault: &mut Vault) -> keystave_core::Result<String> {
    vault.write_case_template("cases/new.md", |id| {
        format!("---\ncase_id: new\ntitle: New\n---\n\n- [fact] #{id} A note\n")
    })
}

#[test]
fn revision_rollback_and_rebuild_follow_the_sqlite_transaction() {
    let tmp = tempfile::tempdir().unwrap();
    let mut writer = Vault::init_bare(tmp.path()).unwrap();
    let reader = GraphDb::open_read_only(&tmp.path().join(".keystave/graph.sqlite")).unwrap();
    let start = reader.project_revision().unwrap();
    writer
        .db()
        .connection()
        .execute_batch(
            "CREATE TEMP TRIGGER fail_revision BEFORE UPDATE ON project_revision
         BEGIN SELECT RAISE(ABORT, 'revision failed'); END;",
        )
        .unwrap();
    assert!(add_case(&mut writer)
        .unwrap_err()
        .to_string()
        .contains("revision failed"));
    assert_eq!(reader.project_revision().unwrap(), start);
    assert_eq!(reader.overview().unwrap().active_nodes, 0);
    assert!(!tmp.path().join(".keystave/cases/new.md").exists());
    writer
        .db()
        .connection()
        .execute_batch("DROP TRIGGER fail_revision")
        .unwrap();

    add_case(&mut writer).unwrap();
    let added = reader.project_revision().unwrap();
    assert_eq!(added.generation, start.generation + 1);
    assert_eq!(
        (added.graph, added.files),
        (added.generation, added.generation)
    );
    assert_eq!(reader.overview().unwrap().active_nodes, 1);
    for persist in [true, false] {
        let scene = writer.compute_layout(true, persist).unwrap();
        assert_eq!(scene.project_revision, added);
        assert!(serde_json::to_value(scene)
            .unwrap()
            .get("project_revision")
            .is_none());
    }
    writer.sync_all().unwrap();
    assert_eq!(reader.project_revision().unwrap(), added);
    writer.rebuild().unwrap();
    assert_eq!(
        reader.project_revision().unwrap().generation,
        added.generation + 1
    );
}

#[test]
fn upgrading_an_existing_cache_preserves_undo_and_initializes_the_counter() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    add_case(&mut vault).unwrap();
    vault
        .db()
        .connection()
        .execute_batch("DROP TABLE project_revision")
        .unwrap();
    drop(vault);

    let mut reopened = Vault::open(tmp.path()).unwrap();
    let before = reopened.db().project_revision().unwrap();
    assert_eq!(reopened.overview().unwrap().active_nodes, 1);
    assert_eq!(reopened.clear_mutation_log().unwrap(), 1);
    let after = reopened.db().project_revision().unwrap();
    assert_eq!(after.generation, before.generation + 1);
    assert_eq!((after.graph, after.files), (before.graph, before.files));
    assert_eq!(reopened.clear_mutation_log().unwrap(), 0);
    assert_eq!(reopened.db().project_revision().unwrap(), after);
}
