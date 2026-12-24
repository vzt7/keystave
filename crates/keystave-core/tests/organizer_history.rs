//! Compact organizer snapshots retain the same diff, conflict and undo API.
use std::fs;

use keystave_core::{
    vault::{OrganizerProposal, OrganizerState},
    GraphDb, Vault,
};
use serde_json::json;
use tempfile::TempDir;

const CASE: &str = ".keystave/cases/organized-notes.md";

fn append(dir: &TempDir, vault: &mut Vault, n: usize) -> keystave_core::Result<String> {
    // Split at least one UTF-8 sequence across storage blocks.
    let body = format!(
        "Note {n} {}",
        "夜读会".repeat(if n == 0 { 1200 } else { 9 })
    );
    let proposal: OrganizerProposal = serde_json::from_value(json!({"nodes":[{
        "key":"fact","kind":"fact","content":body,"line_start":1,"line_end":1,"edges":[]
    }]}))?;
    let file = format!("entry-{n}.md");
    fs::write(dir.path().join(&file), &body)?;
    let result = vault.apply_organizer(
        &format!("sources/{file}"),
        &body,
        &OrganizerState::default(),
        proposal,
    )?;
    Ok(result.mutation_id.unwrap())
}

fn block_count(vault: &Vault) -> usize {
    vault
        .db()
        .connection()
        .query_row("SELECT count(*) FROM mutation_blocks", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn shared_history_survives_rebuild_move_and_exact_undo() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let file = dir.path().join(CASE);
    let mut versions = Vec::new();
    for i in 0..70 {
        let before = fs::read_to_string(&file).ok();
        versions.push((append(&dir, &mut vault, i).unwrap(), before));
    }
    let db = vault.db().connection();
    let payload: usize = db
        .query_row(
            "SELECT sum(length(data)+length(digest)) + (SELECT sum(
            length(snapshot_root)+length(previous_markdown)+length(files_snapshot_json)
        ) FROM mutation_log) FROM mutation_blocks",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let raw: usize = versions
        .iter()
        .filter_map(|(_, b)| b.as_ref())
        .map(String::len)
        .sum();
    assert!(payload * 4 < raw, "shared={payload}, single-copy={raw}");
    assert!(block_count(&vault) > 0);
    let current = fs::read(&file).unwrap();
    vault
        .move_source("sources/entry-1.md", "sources/moved.md", false)
        .unwrap();
    assert!(vault.undo_mutation(Some(&versions[69].0)).is_err());
    vault.undo().unwrap();
    assert_eq!(fs::read(&file).unwrap(), current);
    drop(vault);

    let mut vault = Vault::open(dir.path()).unwrap();
    vault.rebuild().unwrap();
    let reader = GraphDb::open_read_only(&dir.path().join(".keystave/graph.sqlite")).unwrap();
    let snapshot = reader.overview().unwrap();
    for (record, (id, before)) in snapshot
        .recent_mutations
        .iter()
        .skip(1)
        .zip(versions.iter().rev())
    {
        assert_eq!(record.mutation_id, *id);
        assert_eq!(record.previous_markdown, before.as_deref().unwrap());
    }
    // Direct lookup need not traverse newer mutations. Creation keeps its
    // explicit absent-file sentinel. All other rows return the exact bytes.
    for (id, before) in &versions {
        let entry = reader
            .pop_undoable_mutation_full(Some(id))
            .unwrap()
            .unwrap();
        assert_eq!(entry.3, before.as_deref().unwrap_or_default());
        assert_eq!(entry.6[0].previous_markdown, *before);
    }
    assert!(vault.undo_mutation(Some(&versions[1].0)).is_err());
    for (id, before) in versions.iter().rev() {
        assert_eq!(vault.undo().unwrap().mutation_id, *id);
        assert_eq!(fs::read_to_string(&file).ok(), *before);
    }
    assert!(block_count(&vault) > 0);
    assert_eq!(vault.clear_mutation_log().unwrap(), versions.len() + 1);
    assert_eq!(block_count(&vault), 0);
}

#[test]
fn missing_or_damaged_blocks_cannot_commit_or_overwrite_markdown() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let file = dir.path().join(CASE);
    append(&dir, &mut vault, 0).unwrap();
    let initial = fs::read(&file).unwrap();
    vault
        .db()
        .connection()
        .execute_batch(
            "CREATE TEMP TRIGGER lose_block BEFORE INSERT ON mutation_blocks
         WHEN (SELECT count(*) FROM mutation_blocks) > 0 BEGIN SELECT RAISE(IGNORE); END;",
        )
        .unwrap();
    assert!(append(&dir, &mut vault, 1).is_err());
    assert_eq!(fs::read(&file).unwrap(), initial);
    assert_eq!(block_count(&vault), 0);
    vault
        .db()
        .connection()
        .execute_batch("DROP TRIGGER lose_block")
        .unwrap();
    let id = append(&dir, &mut vault, 1).unwrap();
    let after = fs::read(&file).unwrap();
    assert_eq!(
        vault.overview().unwrap().recent_mutations[0]
            .previous_markdown
            .as_bytes(),
        initial
    );
    for statement in [
        "UPDATE mutation_log SET snapshot_root=NULL",
        "UPDATE mutation_log SET files_snapshot_json='[]'",
        "UPDATE mutation_blocks SET data=zeroblob(length(data))",
        "DELETE FROM mutation_blocks",
    ] {
        vault
            .db()
            .connection()
            .execute_batch("SAVEPOINT corrupt")
            .unwrap();
        vault.db().connection().execute_batch(statement).unwrap();
        assert!(vault.db().pop_undoable_mutation_full(Some(&id)).is_err());
        let history = vault.overview().unwrap().recent_mutations;
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].mutation_id, id);
        assert!(history[0].snapshot_unavailable);
        assert!(!history[1].snapshot_unavailable);
        vault
            .db()
            .connection()
            .execute_batch("ROLLBACK TO corrupt; RELEASE corrupt")
            .unwrap();
    }
    vault
        .db()
        .connection()
        .execute_batch("DELETE FROM mutation_blocks")
        .unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read(&file).unwrap(), after);
}

#[test]
fn a_valid_root_from_an_earlier_edit_cannot_replace_the_before_image() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    append(&dir, &mut vault, 0).unwrap();
    let earlier = append(&dir, &mut vault, 1).unwrap();
    let latest = append(&dir, &mut vault, 2).unwrap();
    let file = dir.path().join(CASE);
    let after = fs::read(&file).unwrap();
    vault
        .db()
        .connection()
        .execute(
            "UPDATE mutation_log SET snapshot_root=(
             SELECT snapshot_root FROM mutation_log WHERE mutation_id=?1
         ) WHERE mutation_id=?2",
            [&earlier, &latest],
        )
        .unwrap();
    let history = vault.overview().unwrap().recent_mutations;
    assert_eq!(history[0].mutation_id, latest);
    assert!(history[0].snapshot_unavailable);
    assert!(!history[1].snapshot_unavailable);
    assert!(!history[1].previous_markdown.is_empty());
    assert!(vault.undo().is_err());
    assert_eq!(fs::read(&file).unwrap(), after);
    assert!(!vault.overview().unwrap().recent_mutations[0].undone);
}

#[test]
fn read_only_history_can_open_a_pre_block_database_without_migrating_it() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("legacy.sqlite");
    let db = GraphDb::open(&db_path).unwrap();
    db.record_mutation(
        "original",
        "case",
        "cases/case.md",
        "organizer",
        "old",
        "旧内容\r\n",
        "old-hash",
    )
    .unwrap();
    db.connection()
        .execute_batch(
            "DROP TRIGGER clear_mutation_blocks;
         DROP TABLE mutation_blocks;
         ALTER TABLE mutation_log DROP COLUMN snapshot_root;",
        )
        .unwrap();
    drop(db);
    let reader = GraphDb::open_read_only(&db_path).unwrap();
    let history = reader.overview().unwrap().recent_mutations;
    assert_eq!(history[0].previous_markdown, "旧内容\r\n");
    assert!(!history[0].snapshot_unavailable);
    assert_eq!(
        reader.pop_latest_undoable_mutation().unwrap().unwrap().3,
        "旧内容\r\n"
    );
    assert!(reader
        .connection()
        .prepare("SELECT snapshot_root FROM mutation_log")
        .is_err());
    assert!(reader
        .connection()
        .prepare("SELECT data FROM mutation_blocks")
        .is_err());
    let _writer = GraphDb::open(&db_path).unwrap();
    assert_eq!(
        reader.overview().unwrap().recent_mutations[0].previous_markdown,
        "旧内容\r\n"
    );
}
