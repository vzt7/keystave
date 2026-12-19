//! A sandbox ID identifies a step within that branch. Promotion only adds to main.
use std::fs;

use keystave_core::{
    parse_case_markdown, parse_what_if_markdown, BranchWhatIfRequest, UpsertCaseRequest,
    UpsertNodeInput, Vault,
};
use tempfile::TempDir;

fn step(id: &str, content: &str) -> UpsertNodeInput {
    UpsertNodeInput {
        id: id.into(),
        kind: "note".into(),
        content: content.into(),
        ..Default::default()
    }
}

fn branch(nodes: Vec<UpsertNodeInput>) -> BranchWhatIfRequest {
    BranchWhatIfRequest {
        branch_id: "what-if/first".into(),
        parent_branch_id: "main".into(),
        pivot_node_id: "base".into(),
        case_id: "one".into(),
        title: "first".into(),
        hypothesis: String::new(),
        nodes,
    }
}

fn project() -> (TempDir, Vault) {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    fs::write(
        tmp.path().join(".keystave/cases/one.md"),
        "---\ncase_id: one\ntitle: One\n---\n- [fact] #base baseline\n",
    )
    .unwrap();
    vault.sync_all().unwrap();
    (tmp, vault)
}

#[test]
fn clones_remap_all_internal_edges_together_and_keep_main_references() {
    let (tmp, mut vault) = project();
    let mut a = step("a", "first node");
    a.links = vec!["#b".into(), "#base".into()];
    a.falsifies = vec!["#b".into()];
    a.depends_on = vec!["#b".into()];
    a.sources = vec!["sources/notes.md#L1".into()];
    let mut b = step("b", "second node");
    b.causes = vec!["#a".into()];
    b.supports = vec!["#a".into()];
    b.supersedes = vec!["#a".into()];
    vault.branch_what_if(&branch(vec![a, b])).unwrap();
    vault
        .clone_what_if_branch("first", "copy", None, None)
        .unwrap();
    let case = tmp.path().join(".keystave/cases/one.md");
    let copy = tmp.path().join(".keystave/what-if/copy.md");
    let branch_before = fs::read(&copy).unwrap();
    vault
        .promote_what_if_branch("first", "one", "test")
        .unwrap();
    let main_before = fs::read(&case).unwrap();
    let promotion = vault.promote_what_if_branch("copy", "one", "test").unwrap();
    assert!(!copy.exists());
    assert_eq!(promotion.upserted_node_ids.len(), 2);
    let doc = parse_case_markdown(&fs::read_to_string(&case).unwrap()).unwrap();
    assert_eq!(doc.nodes.len(), 5);
    let a = doc.nodes[3].to_upsert_node_input();
    let b = doc.nodes[4].to_upsert_node_input();
    assert_eq!(
        promotion.upserted_node_ids,
        [&a.id, &b.id].map(Clone::clone)
    );
    let to_a = format!("#{}", a.id);
    let to_b = format!("#{}", b.id);
    assert_eq!(a.links, [to_b.as_str(), "#base"]);
    assert_eq!(a.falsifies, [to_b.as_str()]);
    assert_eq!(a.depends_on, [to_b.as_str()]);
    assert_eq!(a.sources, ["sources/notes.md#L1"]);
    assert_eq!(b.causes, [to_a.as_str()]);
    assert_eq!(b.supports, [to_a.as_str()]);
    assert_eq!(b.supersedes, [to_a.as_str()]);
    vault.rebuild().unwrap();
    let edge_count: i64 = vault
        .db()
        .connection()
        .query_row(
            "SELECT count(*) FROM edges WHERE branch_id='main' AND source_id=?1 AND target_id=?2",
            [&a.id, &b.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(edge_count, 5);
    vault.undo_mutation(Some(&promotion.mutation_id)).unwrap();
    assert_eq!(fs::read(&case).unwrap(), main_before);
    assert_eq!(fs::read(&copy).unwrap(), branch_before);
}

#[test]
fn promotion_preserves_external_edits_even_before_the_watcher_runs() {
    let (tmp, mut vault) = project();
    let mut local = step("local", "alternative");
    local.links = vec!["#w-promoted-02".into()];
    vault
        .branch_what_if(&branch(vec![local, step("w-promoted-01", "keep id")]))
        .unwrap();
    let path = tmp.path().join(".keystave/cases/one.md");
    let edited = format!(
        "{}- [fact] #local outside edit\n",
        fs::read_to_string(&path).unwrap()
    );
    fs::write(&path, &edited).unwrap();
    fs::write(
        tmp.path().join(".keystave/cases/other.md"),
        "---\ncase_id: other\ntitle: Other\n---\n- [fact] #w-promoted-03 third party\n",
    )
    .unwrap();
    let promotion = vault
        .promote_what_if_branch("first", "one", "test")
        .unwrap();
    let allocated = &promotion.upserted_node_ids[0];
    for reserved in ["local", "w-promoted-01", "w-promoted-02", "w-promoted-03"] {
        assert_ne!(allocated, reserved);
    }
    assert_eq!(promotion.upserted_node_ids[1], "w-promoted-01");
    let promoted = fs::read_to_string(&path).unwrap();
    assert!(promoted.contains("#local outside edit"));
    assert!(promoted.contains("alternative"));
    assert!(promoted.contains("links: #w-promoted-02"));
    vault.undo().unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), edited);
}

#[test]
fn adding_a_step_never_replaces_an_existing_prefixed_step() {
    let (tmp, mut vault) = project();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "one".into(),
                nodes: vec![step("w-w-base", "occupied on main")],
                ..Default::default()
            },
            "test",
        )
        .unwrap();
    vault
        .branch_what_if(&branch(vec![step("w-base", "old")]))
        .unwrap();
    let id = vault
        .upsert_what_if_node("first", None, step("#base", "new"))
        .unwrap();
    assert_ne!(id, "base");
    assert_ne!(id, "w-base");
    assert_ne!(id, "w-w-base");
    vault
        .upsert_what_if_node("first", None, step(&id, "edited"))
        .unwrap();
    let file = tmp.path().join(".keystave/what-if/first.md");
    let doc = parse_what_if_markdown(&fs::read_to_string(file).unwrap()).unwrap();
    assert_eq!(doc.nodes.len(), 2);
    assert_eq!(doc.nodes[0].content, "old");
    assert_eq!(doc.nodes[1].content, "edited");
}

#[test]
fn the_graph_api_does_not_overwrite_a_prefixed_step_either() {
    let (_tmp, mut vault) = project();
    vault
        .branch_what_if(&branch(vec![step("w-base", "old")]))
        .unwrap();
    let mode = vault.active_mode_schema().unwrap();
    let id = vault
        .db_mut()
        .upsert_what_if_node("first", "one", step("#base", "new"), &mode)
        .unwrap();
    assert_ne!(id, "base");
    assert_ne!(id, "w-base");
    let old: String = vault
        .db()
        .connection()
        .query_row(
            "SELECT content FROM nodes WHERE id='w-base' AND branch_id='what-if/first'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(old, "old");
}

#[test]
fn overlapping_generated_and_explicit_ids_in_one_request_cannot_drop_a_step() {
    let (tmp, mut vault) = project();
    vault.branch_what_if(&branch(vec![])).unwrap();
    let file = tmp.path().join(".keystave/what-if/first.md");
    let before = fs::read(&file).unwrap();
    let request = UpsertCaseRequest {
        case_id: "one".into(),
        branch_id: "what-if/first".into(),
        nodes: vec![step("base", "main id"), step("#w-base", "explicit")],
        ..Default::default()
    };
    assert!(vault.upsert(&request, "test").is_err());
    assert_eq!(fs::read(&file).unwrap(), before);
}

#[test]
fn ambiguous_step_ids_leave_both_documents_and_history_untouched() {
    let (tmp, mut vault) = project();
    vault
        .branch_what_if(&branch(vec![step("local", "first")]))
        .unwrap();
    let case = tmp.path().join(".keystave/cases/one.md");
    let path = tmp.path().join(".keystave/what-if/first.md");
    let original = fs::read_to_string(&path).unwrap();
    let main = fs::read(&case).unwrap();
    for id in ["local", "base"] {
        let edited = format!("{original}\n- [note] #{id} ambiguous\n");
        fs::write(&path, &edited).unwrap();
        assert!(vault
            .promote_what_if_branch("first", "one", "test")
            .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), edited);
        assert_eq!(fs::read(&case).unwrap(), main);
        assert!(vault.overview().unwrap().recent_mutations.is_empty());
    }
}

#[test]
fn concurrent_anonymous_steps_have_distinct_receipts_and_independent_undo() {
    let (tmp, mut left) = project();
    let mut folded = step("w-001", "original");
    folded.is_folded = Some(true);
    left.branch_what_if(&branch(vec![folded])).unwrap();
    let main = tmp.path().join(".keystave/cases/one.md");
    let file = tmp.path().join(".keystave/what-if/first.md");
    let main_before = fs::read(&main).unwrap();
    let before = fs::read(&file).unwrap();
    let right = Vault::open(tmp.path()).unwrap();
    let barrier = std::sync::Barrier::new(2);
    let receipts = std::thread::scope(|scope| {
        let workers = [(left, "left"), (right, "right")].map(|(mut vault, content)| {
            let barrier = &barrier;
            scope.spawn(move || {
                barrier.wait();
                let id = vault
                    .upsert_what_if_node("what-if/first", Some("one"), step("", content))
                    .unwrap();
                (id, content)
            })
        });
        workers.map(|worker| worker.join().unwrap())
    });
    assert_ne!(receipts[0].0, receipts[1].0);
    let read = || {
        parse_what_if_markdown(&fs::read_to_string(&file).unwrap())
            .unwrap()
            .nodes
    };
    let nodes = read();
    assert_eq!(nodes.len(), 3);
    assert!(nodes[0].is_folded);
    assert_eq!(nodes[0].content, "original");
    for (id, content) in receipts {
        assert!(nodes.iter().any(|n| n.id == id && n.content == content));
    }
    let mut vault = Vault::open(tmp.path()).unwrap();
    vault.undo().unwrap();
    assert_eq!(read().len(), 2);
    vault.undo().unwrap();
    assert_eq!(fs::read(file).unwrap(), before);
    assert_eq!(fs::read(main).unwrap(), main_before);
}
