//! A failure after the first rename must not split Markdown, the graph and undo history.
use std::fs;

use keystave_core::{
    parse_principles_markdown, UpsertCaseRequest, UpsertNodeInput, UpsertPrincipleInput, Vault,
};
use tempfile::TempDir;

fn promotion() -> (TempDir, Vault, UpsertCaseRequest) {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "demo".into(),
                nodes: vec![UpsertNodeInput {
                    id: "candidate".into(),
                    kind: "fact".into(),
                    content: "original text".into(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    let request = UpsertCaseRequest {
        case_id: "demo".into(),
        promote_node_ids: vec!["candidate".into()],
        principles_file: Some("unavailable".into()),
        ..Default::default()
    };
    (tmp, vault, request)
}

fn history(vault: &Vault) -> i64 {
    vault
        .db()
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM mutation_log WHERE undone=0",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn missing_or_mixed_promotion_targets_do_not_partially_commit() {
    let (tmp, mut vault, request) = promotion();
    let ks = tmp.path().join(".keystave");
    let case = ks.join("cases/demo.md");
    let original = fs::read(&case).unwrap();
    let graph = vault.snapshot_hash().unwrap();
    let mut partly_missing = request.clone();
    partly_missing.promote_node_ids.push("unknown".into());
    let mut missing_case = request;
    missing_case.case_id = "missing".into();
    let mut mixed = UpsertCaseRequest {
        principles: vec![UpsertPrincipleInput {
            id: "another-rule".into(),
            content: "another rule".into(),
            ..Default::default()
        }],
        nodes: vec![UpsertNodeInput {
            id: "new".into(),
            kind: "fact".into(),
            content: "another fact".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let unnamed = mixed.clone();
    mixed.case_id = "demo".into();
    mixed.branch_id = "what-if/test".into();
    for invalid in [partly_missing, missing_case, unnamed, mixed] {
        vault.upsert(&invalid, "test").unwrap_err();
        assert_eq!(history(&vault), 1);
        assert_eq!(vault.snapshot_hash().unwrap(), graph);
        assert_eq!(fs::read(&case).unwrap(), original);
        assert!(!ks.join("cases/missing.md").exists());
        assert!(!ks.join("what-if/test.md").exists());
    }
}

#[test]
fn hidden_principle_cannot_consume_the_original_case_node() {
    let (tmp, mut vault, request) = promotion();
    let ks = tmp.path().join(".keystave");
    let case = ks.join("cases/demo.md");
    let dest = ks.join("principles/unavailable.md");
    let original = fs::read(&case).unwrap();
    for opener in ["```markdown", "<!--"] {
        let raw = format!("---\nprinciples_set: unavailable\n---\n{opener}\n");
        fs::write(&dest, &raw).unwrap();
        vault.sync_all().unwrap();
        let graph = vault.snapshot_hash().unwrap();
        vault.upsert(&request, "test").unwrap_err();
        assert_eq!(fs::read(&case).unwrap(), original);
        assert_eq!(fs::read_to_string(&dest).unwrap(), raw);
        assert_eq!(vault.snapshot_hash().unwrap(), graph);
        assert_eq!(history(&vault), 1);
    }
}

#[test]
fn principle_rewrite_only_replaces_authored_fields_and_checks_the_result() {
    let (tmp, mut vault, _) = promotion();
    let path = tmp.path().join(".keystave/principles/core-principles.md");
    let header = "\u{feff}---\r\nprinciples_set: core-principles # custom\r\n---\r\n";
    let manual="Manual paragraph.  \r\n```md\r\n- content: example\r\n```\r\n<!-- hidden\r\n- tags: [hidden]\r\n-->\r\n- custom: keep\r\n";
    let other = "## [principle] #other Elsewhere\r\n- content: another record\r\n";
    let raw=format!("{header}## [principle] #rule Rule\r\n- tags: [old]\r\n{manual}- content: old prose\r\n{other}");
    fs::write(&path, &raw).unwrap();
    vault.sync_all().unwrap();
    let mut request = UpsertCaseRequest {
        principles: vec![UpsertPrincipleInput {
            id: "rule".into(),
            title: "Updated".into(),
            tags: vec!["new".into()],
            content: "new\ttext\n## [principle] #extra \"words\"".into(),
            derived_from: vec!["candidate".into()],
            ..Default::default()
        }],
        ..Default::default()
    };
    vault.upsert(&request, "test").unwrap();
    let changed = fs::read_to_string(&path).unwrap();
    assert!(changed.starts_with(header));
    assert!(changed.contains(manual));
    assert!(changed.ends_with(other));
    assert!(!changed.contains("old prose"));
    let parsed = parse_principles_markdown(&changed).unwrap();
    assert_eq!(parsed.principles.len(), 2);
    assert_eq!(parsed.principles[0].content, request.principles[0].content);
    assert_eq!(parsed.principles[0].tags, ["new"]);
    assert_eq!(parsed.principles[0].derived_from, ["#candidate"]);
    vault.rebuild().unwrap();
    vault.undo().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), raw);
    request.principles[0].title = "Title\n## [principle] #extra".into();
    vault.upsert(&request, "test").unwrap_err();
    assert_eq!(fs::read_to_string(&path).unwrap(), raw);
}

#[test]
fn second_file_failure_keeps_candidate_and_index_and_allows_retry() {
    let (tmp, mut vault, request) = promotion();
    let ks = tmp.path().join(".keystave");
    let case = ks.join("cases/demo.md");
    let dest = ks.join("principles/unavailable.md");
    let blocker = dest.with_extension("md.tmp");
    let before = fs::read(&case).unwrap();
    let graph = vault.snapshot_hash().unwrap();
    fs::create_dir(&blocker).unwrap();
    vault.upsert(&request, "test").unwrap_err();
    assert_eq!(fs::read(&case).unwrap(), before);
    assert!(!dest.exists());
    assert_eq!(vault.snapshot_hash().unwrap(), graph);
    assert_eq!(history(&vault), 1);
    assert!(!ks.join(".backup/pending-write.json").exists());
    fs::remove_dir(blocker).unwrap();
    vault.upsert(&request, "test").unwrap();
    assert!(fs::read_to_string(&dest).unwrap().contains("original text"));
    vault.undo().unwrap();
    assert_eq!(fs::read(case).unwrap(), before);
    assert!(!dest.exists());
}

#[test]
fn failed_history_insert_or_undo_rolls_back_all_files_and_the_graph() {
    let (tmp, mut vault, req) = promotion();
    let ks = tmp.path().join(".keystave");
    let case = ks.join("cases/demo.md");
    let dest = ks.join("principles/unavailable.md");
    let before = fs::read(&case).unwrap();
    let graph = vault.snapshot_hash().unwrap();
    vault.db().connection().execute_batch(
        "CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON mutation_log BEGIN SELECT RAISE(ABORT,'history failure'); END;"
    ).unwrap();
    let err = vault.upsert(&req, "test").unwrap_err();
    assert!(err.to_string().contains("history failure"), "{err}");
    assert_eq!(fs::read(&case).unwrap(), before);
    assert!(!dest.exists());
    assert_eq!(vault.snapshot_hash().unwrap(), graph);
    assert_eq!(history(&vault), 1);
    vault
        .db()
        .connection()
        .execute_batch("DROP TRIGGER fail_insert")
        .unwrap();
    let id = vault.upsert(&req, "test").unwrap().mutation_id;
    let promoted = fs::read(&case).unwrap();
    let principle = fs::read(&dest).unwrap();
    let graph = vault.snapshot_hash().unwrap();
    vault.db().connection().execute_batch(
        "CREATE TEMP TRIGGER fail_undo BEFORE UPDATE OF undone ON mutation_log BEGIN SELECT RAISE(ABORT,'undo failure'); END;"
    ).unwrap();
    let err = vault.undo().unwrap_err();
    assert!(err.to_string().contains("undo failure"), "{err}");
    assert_eq!(fs::read(&case).unwrap(), promoted);
    assert_eq!(fs::read(&dest).unwrap(), principle);
    assert_eq!(vault.snapshot_hash().unwrap(), graph);
    assert_eq!(history(&vault), 2);
    vault
        .db()
        .connection()
        .execute_batch("DROP TRIGGER fail_undo")
        .unwrap();
    assert_eq!(vault.undo().unwrap().mutation_id, id);
    assert_eq!(fs::read(case).unwrap(), before);
    assert!(!dest.exists());
}

#[test]
fn stale_assistant_edit_cannot_replace_a_newer_save() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault
        .save_source_document("sources/note.txt", "BBB", None, "editor-cm6")
        .unwrap();
    vault
        .save_source_document("sources/note.txt", "CCC", Some("AAA"), "agent")
        .unwrap_err();
    assert_eq!(
        fs::read_to_string(tmp.path().join("note.txt")).unwrap(),
        "BBB"
    );
    assert_eq!(history(&vault), 1);
}

#[test]
fn two_writers_share_one_allocation_and_undo_order() {
    let tmp = TempDir::new().unwrap();
    let first = Vault::init_bare(tmp.path()).unwrap();
    let second = Vault::open(tmp.path()).unwrap();
    let start = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        for (mut vault, slug) in [(first, "red"), (second, "blue")] {
            let start = &start;
            scope.spawn(move || {
                start.wait();
                vault
                    .write_case_template(&format!("cases/{slug}.md"), |id| {
                        format!(
                            "---\ncase_id: {slug}\ntitle: {slug}\n---\n\n- [fact] #{id} {slug}\n"
                        )
                    })
                    .unwrap();
            });
        }
    });
    let mut vault = Vault::open(tmp.path()).unwrap();
    assert_eq!(history(&vault), 2);
    vault.rebuild().unwrap();
    assert_eq!(vault.overview().unwrap().active_nodes, 2);
    for id in ["f-002", "f-001"] {
        let undo = vault.undo().unwrap();
        assert!(!tmp.path().join(".keystave").join(undo.file_path).exists());
        let count: i64 = vault
            .db()
            .connection()
            .query_row("SELECT count(*) FROM nodes WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }
}

#[test]
fn concurrent_source_creation_has_one_winner_and_one_undo() {
    let tmp = TempDir::new().unwrap();
    let first = Vault::init_bare(tmp.path()).unwrap();
    let second = Vault::open(tmp.path()).unwrap();
    let start = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let workers = [(first, "left"), (second, "right")].map(|(mut vault, body)| {
            let start = &start;
            scope.spawn(move || {
                start.wait();
                vault
                    .create_source_document("sources/shared.md", body)
                    .map(|_| body)
            })
        });
        workers.map(|worker| worker.join().unwrap())
    });
    let mut vault = Vault::open(tmp.path()).unwrap();
    assert_eq!(history(&vault), 1);
    let (body, err) = match results {
        [Ok(body), Err(err)] | [Err(err), Ok(body)] => (body, err),
        other => panic!("Expected one successful creation, got {other:?}"),
    };
    assert!(err.to_string().contains("already exists"));
    assert_eq!(
        fs::read_to_string(tmp.path().join("shared.md")).unwrap(),
        body
    );
    vault.undo().unwrap();
    assert!(!tmp.path().join("shared.md").exists());
}
