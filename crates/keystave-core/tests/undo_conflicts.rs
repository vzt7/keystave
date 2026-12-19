//! Undo must never destroy edits outside the selected mutation.

use std::fs;

use keystave_core::{
    BranchWhatIfRequest, KeystaveError, UpsertCaseRequest, UpsertNodeInput, Vault,
};
use tempfile::TempDir;

fn fresh() -> (TempDir, Vault) {
    let tmp = TempDir::new().unwrap();
    let vault = Vault::init_bare(tmp.path()).unwrap();
    (tmp, vault)
}

fn write_node(vault: &mut Vault, case: &str, text: &str) -> String {
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: case.to_owned(),
                nodes: vec![UpsertNodeInput {
                    id: format!("f-{case}"),
                    kind: "fact".into(),
                    content: text.to_owned(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap()
        .mutation_id
}

#[test]
fn explicit_missing_blank_and_already_undone_ids_leave_the_latest_write_alone() {
    let (tmp, mut vault) = fresh();
    let first = write_node(&mut vault, "one", "A");
    let latest = write_node(&mut vault, "two", "B");
    let path = tmp.path().join(".keystave/cases/two.md");
    let content = fs::read(&path).unwrap();
    // A newer, unrelated write doesn't block undo of the first document.
    vault.undo_mutation(Some(&first)).unwrap();
    for id in [&first[..], "missing", "", "  "] {
        assert!(vault.undo_mutation(Some(id)).is_err(), "id {id:?}");
        assert_eq!(fs::read(&path).unwrap(), content);
    }
    assert_eq!(vault.undo().unwrap().mutation_id, latest);
    assert!(!path.exists());
    assert!(matches!(vault.undo(), Err(KeystaveError::NothingToUndo)));
}

#[test]
fn undo_creation_after_another_write_preserves_the_file_and_both_history_entries() {
    let (tmp, mut vault) = fresh();
    let first = write_node(&mut vault, "one", "A");
    let path = tmp.path().join(".keystave/cases/one.md");
    let original = fs::read(&path).unwrap();
    let latest = write_node(&mut vault, "one", "B");
    let changed = fs::read(&path).unwrap();
    assert!(vault.undo_mutation(Some(&first)).is_err());
    assert_eq!(fs::read(&path).unwrap(), changed);
    assert_eq!(vault.undo().unwrap().mutation_id, latest);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(vault.undo().unwrap().mutation_id, first);
    assert!(!path.exists());
}

#[test]
fn equal_bytes_after_later_edits_do_not_authorize_undo_of_creation() {
    let (tmp, mut vault) = fresh();
    let note = "sources/note.md";
    let path = tmp.path().join("note.md");
    let first = vault
        .save_source_document(note, "A", None, "editor")
        .unwrap();
    let mut other = Vault::open(tmp.path()).unwrap();
    let second = other
        .save_source_document(note, "B", None, "agent")
        .unwrap();
    let third = other
        .save_source_document(note, "A", None, "agent")
        .unwrap();
    let independent = write_node(&mut other, "other", "unrelated");
    // Tie timestamps to ensure only commit order decides which writes are later.
    other
        .db()
        .connection()
        .execute(
            "UPDATE mutation_log SET created_at = '2026-01-01 00:00:00'",
            [],
        )
        .unwrap();
    other.rebuild().unwrap();
    let revision = vault.db().project_revision().unwrap();
    let error = vault.undo_mutation(Some(&first)).unwrap_err().to_string();
    assert!(
        error.contains("Undo conflict") && error.contains(note),
        "{error}"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "A");
    assert_eq!(vault.db().project_revision().unwrap(), revision);

    // The failed undo didn't spend the record. Later undone edits and an unrelated
    // pending case write must not block undo once the note's history is unwound.
    vault.undo_mutation(Some(&third)).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "B");
    vault.undo_mutation(Some(&second)).unwrap();
    vault.undo_mutation(Some(&first)).unwrap();
    assert!(!path.exists());
    assert_eq!(vault.undo().unwrap().mutation_id, independent);
}

#[test]
fn shared_secondary_target_blocks_undo_even_when_its_bytes_match() {
    let (tmp, mut vault) = fresh();
    let cases = tmp.path().join(".keystave/cases");
    // Each move records the alphabetically last case as its primary file.
    // Only the secondary case "a" is touched by both sets of moves.
    let paths = [
        ("a", &["old", "other"][..]),
        ("b", &["old"]),
        ("c", &["other"]),
    ]
    .map(|(name, sources)| {
        let path = cases.join(format!("{name}.md"));
        let mut text =
            format!("---\ncase_id: {name}\ntitle: {name}\n---\n- [fact] #f-{name} cited\n");
        for source in sources {
            text.push_str(&format!("  - @source: sources/{source}.md#L1\n"));
        }
        fs::write(&path, text).unwrap();
        path
    });
    let read = || paths.each_ref().map(|path| fs::read(path).unwrap());
    let original = read();
    let move_source = |vault: &mut Vault, from: &str, to: &str| {
        assert_eq!(
            vault
                .rewrite_source_citations_on_move(from, to, false, "test")
                .unwrap(),
            2
        );
    };
    move_source(&mut vault, "sources/old.md", "sources/new.md");
    let first = vault.overview().unwrap().recent_mutations.remove(0);
    assert_eq!(first.file_path, "cases/b.md");
    let after_first = read();
    move_source(&mut vault, "sources/other.md", "sources/temp.md");
    move_source(&mut vault, "sources/temp.md", "sources/other.md");
    assert_eq!(
        vault.overview().unwrap().recent_mutations[0].file_path,
        "cases/c.md"
    );
    assert_eq!(read(), after_first);
    let error = vault
        .undo_mutation(Some(&first.mutation_id))
        .unwrap_err()
        .to_string();
    assert!(error.contains("cases/a.md"), "{error}");
    assert_eq!(read(), after_first);
    vault.undo().unwrap();
    vault.undo().unwrap();
    vault.undo_mutation(Some(&first.mutation_id)).unwrap();
    assert_eq!(read(), original);
}

#[test]
fn external_changes_of_equal_length_and_deletions_survive_sync_and_undo() {
    let (tmp, mut vault) = fresh();
    write_node(&mut vault, "one", "first");
    let id = write_node(&mut vault, "one", "second");
    let path = tmp.path().join(".keystave/cases/one.md");
    let saved = fs::read_to_string(&path).unwrap();
    let edited = saved.replace("second", "manual");
    assert_ne!(saved, edited);
    fs::write(&path, &edited).unwrap();
    vault.sync_all().unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), edited);
    fs::remove_file(&path).unwrap();
    vault.sync_all().unwrap();
    assert!(vault.undo().is_err());
    assert!(!path.exists());

    fs::write(&path, saved).unwrap();
    assert_eq!(vault.undo().unwrap().mutation_id, id);
}

#[test]
fn source_move_undo_verifies_all_citing_cases_before_rewriting_any() {
    let (tmp, mut vault) = fresh();
    let cases = tmp.path().join(".keystave/cases");
    let paths = ["one", "two"].map(|name| {
        let path = cases.join(format!("{name}.md"));
        fs::write(&path, format!(
            "---\ncase_id: {name}\ntitle: {name}\n---\n- [fact] #f-{name} cited\n  - @source: sources/old.md#L1\n"
        )).unwrap();
        path
    });
    let original = paths.each_ref().map(|path| fs::read(path).unwrap());
    assert_eq!(
        vault
            .rewrite_source_citations_on_move("sources/old.md", "sources/new.md", false, "test")
            .unwrap(),
        2
    );
    let updated = paths.each_ref().map(|path| fs::read(path).unwrap());
    fs::write(&paths[0], "manual").unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read_to_string(&paths[0]).unwrap(), "manual");
    assert_eq!(fs::read(&paths[1]).unwrap(), updated[1]);
    fs::write(&paths[0], &updated[0]).unwrap();
    vault.undo().unwrap();
    assert_eq!(
        paths.each_ref().map(|path| fs::read(path).unwrap()),
        original
    );
}

#[test]
fn promotion_checks_the_second_file_before_restoring_the_first() {
    let (tmp, mut vault) = fresh();
    write_node(&mut vault, "one", "source");
    let mutation = vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "one".into(),
                promote_node_ids: vec!["f-one".into()],
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    let case = tmp.path().join(".keystave/cases/one.md");
    let principles = tmp.path().join(".keystave/principles/core-principles.md");
    let current_case = fs::read(&case).unwrap();
    let original = fs::read_to_string(&principles).unwrap();
    let edited = format!("{original}\nchanged by hand\n");
    fs::write(&principles, &edited).unwrap();
    assert!(vault.undo_mutation(Some(&mutation.mutation_id)).is_err());
    assert_eq!(fs::read(&case).unwrap(), current_case);
    assert_eq!(fs::read_to_string(&principles).unwrap(), edited);
    fs::write(&principles, original).unwrap();
    assert_eq!(vault.undo().unwrap().mutation_id, mutation.mutation_id);
}

fn create_branch(vault: &mut Vault) -> BranchWhatIfRequest {
    write_node(vault, "one", "A");
    let branch = BranchWhatIfRequest {
        branch_id: "what-if/test".into(),
        parent_branch_id: "main".into(),
        pivot_node_id: "f-one".into(),
        case_id: "one".into(),
        title: "First".into(),
        hypothesis: String::new(),
        nodes: vec![UpsertNodeInput {
            id: "d-new".into(),
            kind: "decision".into(),
            content: "alternative".into(),
            ..Default::default()
        }],
    };
    vault.branch_what_if(&branch).unwrap();
    branch
}

#[test]
fn missing_discard_targets_follow_the_case_rules_of_their_directory() {
    let (tmp, mut vault) = fresh();
    let mut branch = create_branch(&mut vault);
    let dir = tmp.path().join(".keystave/what-if");
    branch.branch_id = "what-if/Mix".into();
    branch.nodes[0].id = "d-mix".into();
    vault.branch_what_if(&branch).unwrap();
    let insensitive = dir.join("mix.md").exists();
    vault.discard_what_if_branch(&branch.branch_id).unwrap();
    let first = vault
        .overview()
        .unwrap()
        .recent_mutations
        .remove(0)
        .mutation_id;

    branch.title = "Later".into();
    branch.branch_id = "what-if/mix".into();
    vault.branch_what_if(&branch).unwrap();
    vault.discard_what_if_branch(&branch.branch_id).unwrap();
    let second = vault
        .overview()
        .unwrap()
        .recent_mutations
        .remove(0)
        .mutation_id;
    drop(vault);
    let mut vault = Vault::open(tmp.path()).unwrap();
    let revision = vault.db().project_revision().unwrap();
    let result = vault.undo_mutation(Some(&first));
    if insensitive {
        assert!(result.unwrap_err().to_string().contains("Undo conflict"));
        assert!(!dir.join("Mix.md").exists());
        assert_eq!(vault.db().project_revision().unwrap(), revision);
    } else {
        result.unwrap();
        assert!(fs::read_to_string(dir.join("Mix.md"))
            .unwrap()
            .contains("First"));
        assert!(!dir.join("mix.md").exists());
    }
    vault.undo_mutation(Some(&second)).unwrap();
    assert!(fs::read_to_string(dir.join("mix.md"))
        .unwrap()
        .contains("Later"));
}

#[test]
fn later_discard_of_the_same_branch_blocks_restoration_but_not_its_parent_case() {
    let (tmp, mut vault) = fresh();
    let mut branch = create_branch(&mut vault);
    let case = vault.overview().unwrap().recent_mutations.remove(0);
    vault.discard_what_if_branch(&branch.branch_id).unwrap();
    let first = vault.overview().unwrap().recent_mutations.remove(0);
    branch.title = "Replacement".into();
    vault.branch_what_if(&branch).unwrap();
    vault.discard_what_if_branch(&branch.branch_id).unwrap();
    let second = vault.overview().unwrap().recent_mutations.remove(0);
    let path = tmp.path().join(".keystave/what-if/test.md");

    // Even when both outcomes are absence, only the last discard may be undone.
    assert!(vault.undo_mutation(Some(&first.mutation_id)).is_err());
    // Legacy discards named the parent for display and stored the actual target
    // in what_if_snapshot_json instead of a file snapshot.
    vault
        .db()
        .connection()
        .execute(
            "UPDATE mutation_log SET file_path = ?1, files_snapshot_json = '[]',
         what_if_snapshot_json = ?2 WHERE mutation_id = ?3",
            [
                &case.file_path,
                &serde_json::to_string(&branch).unwrap(),
                &second.mutation_id,
            ],
        )
        .unwrap();
    let error = vault
        .undo_mutation(Some(&first.mutation_id))
        .unwrap_err()
        .to_string();
    assert!(error.contains("what-if/test.md"), "{error}");
    assert!(!path.exists());
    vault.undo_mutation(Some(&case.mutation_id)).unwrap();
    assert!(!tmp.path().join(".keystave/cases/one.md").exists());
}

#[test]
fn a_recreated_what_if_file_is_not_overwritten_by_undo_discard() {
    let (tmp, mut vault) = fresh();
    let branch = create_branch(&mut vault);
    let path = tmp.path().join(".keystave/what-if/test.md");
    let original = fs::read(&path).unwrap();
    vault.discard_what_if_branch(&branch.branch_id).unwrap();
    fs::write(&path, "").unwrap();
    assert!(vault.undo().is_err());
    assert!(fs::read(&path).unwrap().is_empty());
    // Earlier releases stored the ID digest rather than an absence marker.
    let legacy_hash = blake3::hash(branch.branch_id.as_bytes())
        .to_hex()
        .to_string();
    vault
        .db()
        .connection()
        .execute(
            "UPDATE mutation_log SET after_hash=?1 WHERE source_channel='what-if:discard'",
            [&legacy_hash],
        )
        .unwrap();
    fs::write(&path, &branch.branch_id).unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), branch.branch_id);
    fs::remove_file(&path).unwrap();
    vault.undo().unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);
}

#[test]
fn undo_what_if_promotion_requires_branch_absence_and_unchanged_mainline() {
    let (tmp, mut vault) = fresh();
    let branch = create_branch(&mut vault);
    let case = tmp.path().join(".keystave/cases/one.md");
    let path = tmp.path().join(".keystave/what-if/test.md");
    let original_case = fs::read(&case).unwrap();
    let original_branch = fs::read(&path).unwrap();
    let promotion = vault
        .promote_what_if_branch(&branch.branch_id, "one", "test")
        .unwrap();
    let promoted = fs::read(&case).unwrap();
    assert_ne!(promoted, original_case);
    fs::write(&path, "recreated").unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read(&case).unwrap(), promoted);
    assert_eq!(fs::read_to_string(&path).unwrap(), "recreated");

    // Legacy entries can still prove both postconditions via the case digest
    // and the implicit removal of the promoted branch.
    let legacy_hash = blake3::hash(&promoted).to_hex().to_string();
    vault
        .db()
        .connection()
        .execute(
            "UPDATE mutation_log SET after_hash=?1 WHERE mutation_id=?2",
            [&legacy_hash, &promotion.mutation_id],
        )
        .unwrap();
    assert!(vault.undo().is_err());
    fs::remove_file(&path).unwrap();
    fs::write(&case, &original_case).unwrap();
    assert!(vault.undo().is_err());
    assert!(!path.exists());
    fs::write(&case, &promoted).unwrap();
    assert_eq!(vault.undo().unwrap().mutation_id, promotion.mutation_id);
    assert_eq!(fs::read(&case).unwrap(), original_case);
    assert_eq!(fs::read(&path).unwrap(), original_branch);
}

#[test]
fn deleting_a_case_via_undo_replays_the_branch_without_its_old_baseline() {
    let (_tmp, mut vault) = fresh();
    create_branch(&mut vault);
    vault.undo().unwrap();
    let branch = vault.overview().unwrap().what_if_details.pop().unwrap();
    assert!(branch.baseline_changed);
    let branch_nodes: i64 = vault
        .db()
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id='what-if/test' AND id='f-one'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(branch_nodes, 0);
}

#[test]
fn ignored_promotion_or_discard_history_write_rolls_back_files_and_index() {
    let (tmp, mut vault) = fresh();
    let branch = create_branch(&mut vault);
    let path = tmp.path().join(".keystave/what-if/test.md");
    let case = tmp.path().join(".keystave/cases/one.md");
    let original = fs::read(&path).unwrap();
    let original_case = fs::read(&case).unwrap();
    let original_index = vault.snapshot_hash().unwrap();
    vault.db().connection().execute_batch(
        "CREATE TEMP TRIGGER ignore_promotion BEFORE UPDATE OF files_snapshot_json ON mutation_log
             BEGIN SELECT RAISE(IGNORE); END;
         CREATE TEMP TRIGGER ignore_discard BEFORE INSERT ON mutation_log
             WHEN NEW.source_channel='what-if:discard' BEGIN SELECT RAISE(IGNORE); END;"
    ).unwrap();
    assert!(vault
        .promote_what_if_branch(&branch.branch_id, "one", "test")
        .is_err());
    assert_eq!(fs::read(&case).unwrap(), original_case);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(vault.snapshot_hash().unwrap(), original_index);
    assert!(vault.discard_what_if_branch(&branch.branch_id).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(vault.snapshot_hash().unwrap(), original_index);
    assert_eq!(vault.overview().unwrap().recent_mutations.len(), 1);
}

#[test]
fn a_failed_branch_edit_cannot_overwrite_or_partially_apply_steps() {
    let (tmp, mut vault) = fresh();
    let mut branch = create_branch(&mut vault);
    let path = tmp.path().join(".keystave/what-if/test.md");
    let original = fs::read(&path).unwrap();
    let original_index = vault.snapshot_hash().unwrap();
    branch.title = "duplicate".into();
    assert!(vault.branch_what_if(&branch).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
    vault
        .db()
        .connection()
        .execute_batch(
            "CREATE TEMP TRIGGER reject_step BEFORE INSERT ON nodes WHEN NEW.id='w-two'
             BEGIN SELECT RAISE(ABORT, 'last step failed'); END;",
        )
        .unwrap();
    let err = vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "one".into(),
                branch_id: branch.branch_id,
                nodes: ["w-one", "w-two"]
                    .map(|id| UpsertNodeInput {
                        id: id.into(),
                        kind: "note".into(),
                        content: id.into(),
                        ..Default::default()
                    })
                    .into(),
                ..Default::default()
            },
            "test",
        )
        .unwrap_err();
    assert!(err.to_string().contains("last step failed"), "{err}");
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(vault.snapshot_hash().unwrap(), original_index);
}

#[test]
fn legacy_snapshots_with_an_unknown_digest_or_malformed_json_fail_closed() {
    let (tmp, mut vault) = fresh();
    let path = tmp.path().join("note.md");
    fs::write(&path, "new").unwrap();
    vault
        .db()
        .record_mutation(
            "old",
            "note",
            "sources/note.md",
            "editor-cm6",
            "edit",
            "old",
            "len-3",
        )
        .unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "new");
    let digest = blake3::hash(b"new").to_hex().to_string();
    for bad_snapshot in [
        "[",
        r#"[{"rel_path":"sources/note.md"}]"#,
        r#"[{"rel_path":"sources/other.md","previous_markdown":null}]"#,
    ] {
        vault.db().connection().execute(
            "UPDATE mutation_log SET after_hash=?1, files_snapshot_json=?2 WHERE mutation_id='old'",
            [digest.as_str(), bad_snapshot],
        ).unwrap();
        assert!(vault.undo().is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
    }
    vault
        .db()
        .connection()
        .execute(
            "UPDATE mutation_log SET files_snapshot_json='[]' WHERE mutation_id='old'",
            [],
        )
        .unwrap();
    vault.undo().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "old");
}
