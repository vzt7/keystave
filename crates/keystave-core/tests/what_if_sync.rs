//! A branch is a projection of its Markdown, its case on main and the active mode.
use std::fs;
use std::time::Instant;

use keystave_core::{dispatch_tool_call, BranchWhatIfRequest, InvalidateRequest, Vault};
use serde_json::json;
use tempfile::TempDir;

fn add_branch(vault: &mut Vault, case: &str, name: &str) {
    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: format!("what-if/{name}"),
            parent_branch_id: "main".to_owned(),
            pivot_node_id: format!("{case}-0"),
            case_id: case.to_owned(),
            title: name.to_owned(),
            hypothesis: String::new(),
            nodes: Vec::new(),
        })
        .unwrap();
}

fn write_case(vault: &Vault, case: &str, body: &str) {
    fs::write(
        vault.root().join(format!(".keystave/cases/{case}.md")),
        format!("---\ncase_id: {case}\ntitle: {case}\n---\n{body}\n"),
    )
    .unwrap();
}

fn project() -> (TempDir, Vault) {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    write_case(&vault, "alpha", "- [fact] #alpha-0 original");
    write_case(
        &vault,
        "beta",
        "- [decision] #beta-0 related\n  - <- causes: #alpha-0",
    );
    vault.sync_all().unwrap();
    add_branch(&mut vault, "alpha", "one");
    add_branch(&mut vault, "beta", "two");
    (tmp, vault)
}

fn invalidate_alpha(vault: &mut Vault) {
    vault
        .invalidate(
            &InvalidateRequest {
                case_id: "alpha".to_owned(),
                branch_id: "main".to_owned(),
                target_node_id: "alpha-0".to_owned(),
                invalidated_at: Some("2026-01-10".to_owned()),
                falsified_by_node_id: None,
            },
            "test",
        )
        .unwrap();
}

fn changes(vault: &Vault) -> u64 {
    vault.db().connection().total_changes()
}

fn assert_no_replay(vault: &mut Vault) {
    let before = changes(vault);
    assert_eq!(vault.sync_all().unwrap(), (0, 0));
    assert_eq!(vault.sync_what_if_branches().unwrap(), 0);
    assert_eq!(changes(vault), before);
}

#[test]
fn conflicting_branch_declarations_never_replace_a_projection_or_promote_either_file() {
    for (filename, declaration) in [
        ("aaa.md", "what-if/one"),
        ("zzz.md", "what-if/one"),
        ("one.md", "what-if/other"),
    ] {
        let (tmp, mut vault) = project();
        let dir = tmp.path().join(".keystave/what-if");
        let canonical = dir.join("one.md");
        let other = dir.join(filename);
        let case = tmp.path().join(".keystave/cases/alpha.md");
        let original = format!(
            "{}\n- [fact] #one-step original step\n",
            fs::read_to_string(&canonical).unwrap()
        );
        fs::write(&canonical, &original).unwrap();
        vault.sync_all().unwrap();
        invalidate_alpha(&mut vault);
        let before = vault.snapshot_hash().unwrap();
        let revision = vault.db().project_revision().unwrap();

        let main = fs::read(&case).unwrap();
        let overview = serde_json::to_value(vault.db().overview().unwrap()).unwrap();
        assert!(!overview["recent_mutations"].as_array().unwrap().is_empty());
        let conflict = original
            .replace("what-if/one", declaration)
            .replace("original step", "wrong step");
        fs::write(&other, &conflict).unwrap();
        let canonical_before = fs::read(&canonical).unwrap();
        for err in [
            vault.sync_file(&other).unwrap_err(),
            vault.sync_file(&canonical).unwrap_err(),
            vault.sync_what_if_branches().unwrap_err(),
            vault.sync_all().unwrap_err(),
            vault.rebuild().unwrap_err(),
            vault
                .promote_what_if_branch("one", "alpha", "test")
                .unwrap_err(),
            vault.discard_what_if_branch("one").unwrap_err(),
        ] {
            assert!(err.to_string().contains("branch conflict"), "{err}");
        }
        assert_eq!(fs::read(&canonical).unwrap(), canonical_before);
        assert_eq!(fs::read_to_string(&other).unwrap(), conflict);
        assert_eq!(fs::read(&case).unwrap(), main);
        assert_eq!(vault.snapshot_hash().unwrap(), before);
        assert_eq!(vault.db().project_revision().unwrap(), revision);
        assert_eq!(
            serde_json::to_value(vault.db().overview().unwrap()).unwrap(),
            overview
        );
        if other != canonical {
            fs::remove_file(other).unwrap();
        }
        fs::write(canonical, original).unwrap();
        assert_no_replay(&mut vault);
        vault
            .promote_what_if_branch("one", "alpha", "test")
            .unwrap();
        assert!(fs::read_to_string(case).unwrap().contains("original step"));
    }
}

#[test]
fn unchanged_sync_and_mcp_queries_do_not_rewrite_branches_even_after_reopen() {
    let (tmp, mut vault) = project();
    for _ in 0..2 {
        let before = changes(&vault);
        for _ in 0..2 {
            let overview = dispatch_tool_call(&mut vault, "keystave_overview", json!({})).unwrap();
            assert_eq!(overview["total_cases"], 2);
            let recall = dispatch_tool_call(
                &mut vault,
                "keystave_recall",
                json!({"query":"original","branch_id":"what-if/one"}),
            )
            .unwrap();
            assert_eq!(recall["nodes"][0]["id"], "alpha-0");
        }
        assert_eq!(
            changes(&vault),
            before,
            "read-only MCP changed the shared index"
        );
        assert!(!vault
            .sync_file(&tmp.path().join(".keystave/what-if/one.md"))
            .unwrap());
        assert_no_replay(&mut vault);
        vault = Vault::open(tmp.path()).unwrap();
    }
    vault.rebuild().unwrap();
    assert_eq!(vault.db().what_if_branch_ids().unwrap().len(), 2);
    assert_no_replay(&mut vault);
}

#[test]
fn branch_edits_and_case_changes_only_replay_affected_branches() {
    let (tmp, mut vault) = project();
    vault
        .db()
        .connection()
        .execute_batch(
            "CREATE TEMP TRIGGER protect_two BEFORE DELETE ON nodes
         WHEN OLD.branch_id = 'what-if/two' BEGIN SELECT RAISE(ABORT,'unexpected replay'); END;",
        )
        .unwrap();
    let file = tmp.path().join(".keystave/what-if/one.md");
    let raw = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{raw}\n- [fact] #one-step hand-edited\n")).unwrap();
    assert_eq!(vault.sync_what_if_branches().unwrap(), 1);
    assert_no_replay(&mut vault);
    write_case(&vault, "alpha", "- [fact] #alpha-0 revised");
    assert_eq!(vault.sync_all().unwrap(), (1, 0));
    for text in ["revised", "hand-edited"] {
        let hits: i64 = vault
            .db()
            .connection()
            .query_row(
                "SELECT count(*) FROM nodes_fts WHERE branch_id='what-if/one' AND content=?1",
                [text],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hits, 1, "stale FTS for {text}");
    }
    assert_no_replay(&mut vault);
    fs::remove_file(&file).unwrap();
    vault.sync_all().unwrap();
    assert_eq!(vault.db().what_if_branch_ids().unwrap(), ["what-if/two"]);
    assert_no_replay(&mut vault);
}

#[test]
fn cross_case_stale_changes_and_undo_invalidate_a_branch_with_unchanged_markdown() {
    let (_tmp, mut vault) = project();
    let status = |v: &Vault| -> String {
        v.db()
            .connection()
            .query_row(
                "SELECT status FROM nodes WHERE branch_id='what-if/two' AND id='beta-0'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(status(&vault), "active");
    invalidate_alpha(&mut vault);
    assert_eq!(status(&vault), "stale");
    assert_no_replay(&mut vault);
    vault.undo().unwrap();
    assert_eq!(status(&vault), "active");
    assert_no_replay(&mut vault);
}

#[test]
fn same_id_mode_changes_in_another_process_refresh_main_and_branch_steps() {
    let (tmp, mut vault) = project();
    let draft = "schema: 1\nid: sampling\nextends: _core\nkinds:\n  sample: { class: evidence }\n";
    vault
        .apply_mode_schema("sampling", Some(draft), None, "test")
        .unwrap();
    write_case(&vault, "alpha", "- [sample] #alpha-0 sample");
    let file = tmp.path().join(".keystave/what-if/one.md");
    let raw = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{raw}\n- [sample] #one-step new sample\n")).unwrap();
    vault.sync_all().unwrap();
    let classified = |v: &Vault, class: &str| -> i64 {
        v.db()
            .connection()
            .query_row(
                "SELECT count(*) FROM nodes WHERE kind='sample' AND class=?1",
                [class],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(classified(&vault, "evidence"), 3);
    let mut other = Vault::open(tmp.path()).unwrap();
    other
        .apply_mode_schema(
            "sampling",
            Some(&draft.replace("evidence", "claim")),
            None,
            "test",
        )
        .unwrap();
    assert_no_replay(&mut vault);
    assert_eq!(classified(&vault, "claim"), 3);
    fs::write(
        tmp.path().join(".keystave/modes/sampling.yml"),
        draft.replace("evidence", "decision"),
    )
    .unwrap();
    vault.sync_all().unwrap();
    assert_eq!(classified(&vault, "decision"), 3);
    assert_no_replay(&mut other);
    let path = tmp.path().join(".keystave/modes/sampling.yml");
    let yaml = fs::read_to_string(&path).unwrap();
    fs::write(&path, format!("{yaml}visual:\n  decision: {{ rank: 1 }}\n")).unwrap();
    assert!(vault.sync_file(&path).unwrap());
    let ranked: i64 = vault
        .db()
        .connection()
        .query_row(
            "SELECT count(*) FROM nodes WHERE kind='sample' AND rank=1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(ranked, 3);
    assert_no_replay(&mut other);
}

#[test]
fn direct_graph_writes_cannot_poison_the_cached_branch() {
    let (_tmp, mut vault) = project();
    vault
        .db_mut()
        .invalidate_node(&InvalidateRequest {
            case_id: "alpha".to_owned(),
            branch_id: "what-if/one".to_owned(),
            target_node_id: "alpha-0".to_owned(),
            invalidated_at: Some("2026-01-10".to_owned()),
            falsified_by_node_id: None,
        })
        .unwrap();
    assert_eq!(vault.sync_what_if_branches().unwrap(), 1);
    let status: String = vault
        .db()
        .connection()
        .query_row(
            "SELECT status FROM nodes WHERE branch_id='what-if/one' AND id='alpha-0'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "active");
    assert_no_replay(&mut vault);
}

#[test]
fn previous_indexes_fill_projection_hashes_once_and_keep_undo_history() {
    let (tmp, mut vault) = project();
    let file = tmp.path().join(".keystave/cases/alpha.md");
    let before = fs::read(&file).unwrap();
    invalidate_alpha(&mut vault);
    vault
        .db()
        .connection()
        .execute_batch("ALTER TABLE branches DROP COLUMN projection_hash;")
        .unwrap();
    drop(vault);

    let mut reopened = Vault::open(tmp.path()).unwrap();
    assert_eq!(reopened.sync_what_if_branches().unwrap(), 2);
    assert_no_replay(&mut reopened);
    reopened.undo().unwrap();
    assert_eq!(fs::read(file).unwrap(), before);
    assert_no_replay(&mut reopened);
}

#[test]
fn upgrading_an_old_branch_projection_recovers_authored_steps_even_when_main_matches() {
    let (tmp, mut vault) = project();
    let file = tmp.path().join(".keystave/what-if/one.md");
    let raw = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{raw}\n- [fact] #shared same text\n")).unwrap();
    write_case(
        &vault,
        "alpha",
        "- [fact] #alpha-0 original\n- [fact] #shared same text",
    );
    vault.sync_all().unwrap();
    vault
        .db()
        .connection()
        .execute_batch(
            "ALTER TABLE nodes DROP COLUMN is_branch_step;
             ALTER TABLE branches DROP COLUMN generation_id;",
        )
        .unwrap();
    drop(vault);
    let mut reopened = Vault::open(tmp.path()).unwrap();
    // No watcher event, manual sync or safety poll before this first layout.
    let scene = reopened.compute_layout(true, false).unwrap();
    assert!(reopened
        .overview()
        .unwrap()
        .what_if_details
        .iter()
        .all(|d| !d.generation_id.is_empty()));
    assert_no_replay(&mut reopened);
    let step = &scene.what_if_steps["what-if/one"][0];
    assert_eq!(step.node_id, "shared");
    assert_eq!(step.promoted_id, "w-promoted-01");
    assert_eq!(scene.nodes.iter().filter(|n| n.is_branch_step).count(), 1);
}

#[test]
fn failed_replay_rolls_back_previous_branches_and_their_hashes() {
    let (tmp, mut vault) = project();
    for name in ["one", "two"] {
        let file = tmp.path().join(format!(".keystave/what-if/{name}.md"));
        let raw = fs::read_to_string(&file).unwrap();
        fs::write(&file, format!("{raw}\n- [fact] #{name}-step retry\n")).unwrap();
    }
    let conn = vault.db().connection();
    conn.execute_batch(
        "CREATE TEMP TRIGGER fail_two BEFORE INSERT ON nodes
         WHEN NEW.id='two-step' BEGIN SELECT RAISE(ABORT,'test rollback'); END;",
    )
    .unwrap();
    assert!(vault.sync_all().is_err());
    let conn = vault.db().connection();
    let partial: i64 = conn
        .query_row("SELECT COUNT(*) FROM nodes WHERE id='one-step'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(partial, 0);
    conn.execute_batch("DROP TRIGGER fail_two").unwrap();
    assert_eq!(vault.sync_what_if_branches().unwrap(), 2);
    assert_no_replay(&mut vault);
}

#[test]
fn thousand_node_sync_adds_no_writes_for_zero_one_or_three_branches() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let body = (0..1000)
        .map(|n| format!("- [fact] #big-{n} record {n}\n"))
        .collect::<String>();
    write_case(&vault, "big", &body);
    vault.sync_all().unwrap();
    for count in [0, 1, 3] {
        for n in vault.db().what_if_branch_ids().unwrap().len()..count {
            add_branch(&mut vault, "big", &format!("scenario-{n}"));
        }
        let before = changes(&vault);
        let mut samples = [0; 5];
        for micros in &mut samples {
            let start = Instant::now();
            assert_eq!(vault.sync_all().unwrap(), (0, 0));
            *micros = start.elapsed().as_micros();
        }
        assert_eq!(
            changes(&vault),
            before,
            "unchanged sync with {count} branches"
        );
        samples.sort();
        eprintln!("1,000 nodes with {count} branch(es): {samples:?} us");
        if count == 3 {
            for (tool, args) in [
                ("keystave_overview", json!({})),
                (
                    "keystave_recall",
                    json!({"query":"record 999","branch_id":"what-if/scenario-0"}),
                ),
            ] {
                let before = changes(&vault);
                for micros in &mut samples {
                    let start = Instant::now();
                    let result = dispatch_tool_call(&mut vault, tool, args.clone()).unwrap();
                    *micros = start.elapsed().as_micros();
                    if tool == "keystave_recall" {
                        assert_eq!(result["nodes"][0]["id"], "big-999");
                    }
                }
                assert_eq!(changes(&vault), before);
                samples.sort();
                eprintln!("1,000 nodes with 3 branches, {tool}: {samples:?} us");
            }
        }
    }
}

#[test]
fn interrupted_identity_backfill_replays_even_if_the_hash_matches() {
    let (tmp, vault) = project();
    let expected = vault.overview().unwrap().what_if_details;
    vault
        .db()
        .connection()
        .execute(
            "UPDATE branches SET generation_id='' WHERE branch_id='what-if/one'",
            [],
        )
        .unwrap();
    drop(vault);
    let mut vault = Vault::open(tmp.path()).unwrap();
    let actual = vault.overview().unwrap().what_if_details;
    assert_eq!(actual.len(), expected.len());
    for detail in actual {
        let original = expected
            .iter()
            .find(|d| d.branch_id == detail.branch_id)
            .unwrap();
        assert!(!detail.generation_id.is_empty());
        assert_eq!(detail.generation_id, original.generation_id);
    }
    assert_no_replay(&mut vault);
}

#[test]
fn mcp_invalidation_records_the_inherited_owner_and_original_branch_generation() {
    let (_tmp, mut vault) = project();
    vault
        .invalidate(
            &InvalidateRequest {
                case_id: "alpha".to_owned(),
                branch_id: "what-if/one".to_owned(),
                target_node_id: "#alpha-0".to_owned(),
                invalidated_at: Some("2026-01-10".to_owned()),
                falsified_by_node_id: None,
            },
            "mcp",
        )
        .unwrap();
    let mut overview = vault.overview().unwrap();
    let target = overview.recent_mutations.remove(0).canvas_target.unwrap();
    assert_eq!(target.node_ids, ["alpha-0"]);
    assert!(target.inherited);
    assert_eq!(target.branch_id, "what-if/one");
    let branch = overview
        .what_if_details
        .iter()
        .find(|d| d.branch_id == target.branch_id)
        .unwrap();
    assert_eq!(target.generation_id, branch.generation_id);
    assert!(!target.generation_id.is_empty());
}
