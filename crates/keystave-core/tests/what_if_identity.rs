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
fn branch_creation_checks_live_main_case_ownership_even_without_a_watcher_sync() {
    let (tmp, mut vault) = project();
    let case = tmp.path().join(".keystave/cases/one.md");
    let dest = tmp.path().join(".keystave/what-if/first.md");
    let original = fs::read_to_string(&case).unwrap();
    let mut request = branch(vec![step("z", "What if?")]);
    for pivot in ["#missing", "#"] {
        request.pivot_node_id = pivot.into();
        assert!(vault.branch_what_if(&request).is_err());
    }
    request.pivot_node_id = "#base".into();
    fs::write(&case, original.replace("#base", "#replacement")).unwrap();
    assert!(vault.branch_what_if(&request).is_err());
    fs::write(
        tmp.path().join(".keystave/cases/two.md"),
        original.replace("case_id: one", "case_id: two"),
    )
    .unwrap();
    assert!(vault.branch_what_if(&request).is_err());
    assert!(!dest.exists());
    assert!(vault.db().what_if_branch_ids().unwrap().is_empty());
    request.case_id = "two".into();
    let created = vault.branch_what_if(&request).unwrap();
    assert_eq!(created.pivot_node_id, "base");
    assert!(dest.exists());
    request.branch_id = "what-if/no-pivot".into();
    request.pivot_node_id.clear();
    assert!(vault
        .branch_what_if(&request)
        .unwrap()
        .pivot_node_id
        .is_empty());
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
fn legacy_sandbox_identity_tracks_file_bytes_and_rejects_replacement() {
    let (tmp, mut vault) = project();
    let path = tmp.path().join(".keystave/what-if/first.md");
    let source = "---\nbranch: what-if/first\nparent: main\ncase_id: one\npivot: base\ntitle: Legacy\n---\nLegacy prose\n";
    fs::write(&path, source).unwrap();
    vault.sync_all().unwrap();
    let generation = |vault: &Vault, branch: &str| {
        vault
            .overview()
            .unwrap()
            .what_if_details
            .into_iter()
            .find(|d| d.branch_id == branch)
            .unwrap()
            .generation_id
    };
    let req = UpsertCaseRequest {
        case_id: "one".into(),
        branch_id: "what-if/first".into(),
        nodes: vec![step("a", "Assistant step")],
        ..Default::default()
    };
    let old = generation(&vault, &req.branch_id);
    assert!(old.starts_with("legacy-"));
    assert_eq!(fs::read_to_string(&path).unwrap(), source);
    // No watcher round trip. The old filename and every structured field match.
    let other = source.replace("Legacy prose", "Replacement prose");
    fs::write(&path, &other).unwrap();
    assert!(vault.upsert_what_if_steps(&req, &old).is_err());
    assert!(vault.append_branch_nodes(&req, "inspector", &old).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), other);
    vault.sync_all().unwrap();
    let fresh = generation(&vault, &req.branch_id);
    assert_ne!(old, fresh);
    vault.upsert_what_if_steps(&req, &fresh).unwrap();
    let edited = fs::read_to_string(&path).unwrap();
    assert!(edited.contains("Replacement prose"));
    assert!(!edited.contains("generation_id:"));
    let old = generation(&vault, &req.branch_id);
    assert_ne!(old, fresh);
    vault.rebuild().unwrap();
    assert_eq!(generation(&vault, &req.branch_id), old);
    vault
        .clone_what_if_branch("first", "copy", None, None)
        .unwrap();
    let copied = generation(&vault, "what-if/copy");
    assert_ne!(old, copied);
    vault.discard_what_if_branch("first").unwrap();
    assert!(vault.upsert_what_if_steps(&req, &old).is_err());
    assert!(!path.exists());
    vault.undo().unwrap();
    assert_eq!(generation(&vault, &req.branch_id), old);
    vault.discard_what_if_branch("first").unwrap();
    vault.branch_what_if(&branch(vec![])).unwrap();
    let current = generation(&vault, &req.branch_id);
    assert_ne!(old, current);
    assert_ne!(copied, current);
    let replacement = fs::read(&path).unwrap();
    assert!(vault.upsert_what_if_steps(&req, &old).is_err());
    assert_eq!(fs::read(&path).unwrap(), replacement);
    vault.upsert_what_if_steps(&req, &current).unwrap();
    vault.rebuild().unwrap();
    assert_eq!(generation(&vault, &req.branch_id), current);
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
    let response = vault.upsert(&request, "test").unwrap();
    assert_eq!(response.upserted_node_ids, ["w-w-base", "w-base"]);
    let written = parse_what_if_markdown(&fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(written.nodes.len(), 2);
    assert_eq!(written.nodes[1].content, "explicit");
    vault.undo().unwrap();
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

fn generation(vault: &Vault) -> String {
    vault.overview().unwrap().what_if_details[0]
        .generation_id
        .clone()
}

fn batch(nodes: Vec<UpsertNodeInput>) -> UpsertCaseRequest {
    UpsertCaseRequest {
        case_id: "one".into(),
        branch_id: "what-if/first".into(),
        nodes,
        ..Default::default()
    }
}

#[test]
fn legacy_and_named_branches_keep_handwritten_bytes_across_step_and_metadata_undo() {
    for id in ["", "what-if/first"] {
        let (tmp, mut vault) = project();
        let file = tmp.path().join(".keystave/what-if/first.md");
        let original = format!("\u{feff}---\r\n# hand written\r\nbranch: \"{id}\"\r\ncase_id: one\r\ntitle: 'A # title'   # keep this comment\r\npivot: '#base'\r\nx: [3, 2, 1]\r\n---\r\n# Custom heading\r\n> User prose\r\n- [note] #firstStep initial\r\n  - keep this list\r\nMore prose\r\n");
        fs::write(&file, &original).unwrap();
        vault.rebuild().unwrap();
        vault
            .upsert_what_if_steps(&batch(vec![step("next", "Second")]), &generation(&vault))
            .unwrap();
        let added = fs::read_to_string(&file).unwrap();
        assert!(added.starts_with(&original));
        assert!(added.ends_with("Second\r\n"));
        vault
            .update_what_if_branch_meta("first", Some("quoted \"value\""), Some("first\nsecond"))
            .unwrap();
        let actual = fs::read_to_string(&file).unwrap();
        assert_eq!(
            actual,
            added
                .replace("'A # title'", "\"quoted \\\"value\\\"\"")
                .replace(
                    "---\r\n# Custom",
                    "hypothesis: \"first\\nsecond\"\r\n---\r\n# Custom"
                )
        );
        vault.rebuild().unwrap();
        vault.undo().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), added);
        vault.undo().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
    }
}

#[test]
fn generated_banner_changes_without_discarding_trailing_prose() {
    let (tmp, mut vault) = project();
    vault
        .branch_what_if(&branch(vec![step("z", "Step")]))
        .unwrap();
    let file = tmp.path().join(".keystave/what-if/first.md");
    let raw = format!(
        "{}\n# My notes\n\nExtra\n",
        fs::read_to_string(&file).unwrap()
    );
    fs::write(&file, &raw).unwrap();
    vault
        .update_what_if_branch_meta("first", Some("New"), Some("Test"))
        .unwrap();
    let edited = fs::read_to_string(&file).unwrap();
    assert!(edited.contains("# New\n\n> Test\n"));
    assert!(edited.ends_with("\n# My notes\n\nExtra\n"));
    vault
        .update_what_if_branch_meta("first", Some("New"), Some("Test"))
        .unwrap();
    // A no-op must not consume an extra undo step.
    vault.undo().unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), raw);
}

#[test]
fn structured_writes_reject_lossy_roundtrips_without_a_partial_batch_or_history() {
    let (tmp, mut vault) = project();
    vault.branch_what_if(&branch(vec![])).unwrap();
    let branch_file = tmp.path().join(".keystave/what-if/first.md");
    let case_file = tmp.path().join(".keystave/cases/one.md");
    let before = fs::read(&branch_file).unwrap();
    let case_before = fs::read(&case_file).unwrap();
    fs::write(tmp.path().join("note.md"), "source").unwrap();
    for content in [
        "Line one\nLine two",
        "(stale) this is text",
        "one\n- [fact] #hidden injected",
    ] {
        let mut node = step("bad", content);
        node.sources = vec!["sources/note.md#L1".into()];
        node.supports = vec!["base".into()];
        let mut req = batch(vec![step("ok", "Good"), node.clone()]);
        assert!(vault
            .upsert_what_if_node("first", Some("one"), node)
            .is_err());
        assert!(vault
            .upsert_what_if_steps(&req, &generation(&vault))
            .is_err());
        req.branch_id = "main".into();
        assert!(vault.upsert(&req, "test").is_err());
        assert_eq!(fs::read(&branch_file).unwrap(), before);
        assert_eq!(fs::read(&case_file).unwrap(), case_before);
        assert!(vault.overview().unwrap().recent_mutations.is_empty());
    }
}

#[test]
fn failed_promotion_inside_unclosed_fence_or_comment_restores_both_files() {
    let (tmp, mut vault) = project();
    vault
        .branch_what_if(&branch(vec![step("z", "Keep me")]))
        .unwrap();
    let branch_file = tmp.path().join(".keystave/what-if/first.md");
    let case_file = tmp.path().join(".keystave/cases/one.md");
    let before = fs::read(&branch_file).unwrap();
    let case_before = fs::read_to_string(&case_file).unwrap();
    for mark in ["~~~rust", "<!--"] {
        let main = format!("{case_before}\n{mark}\n");
        fs::write(&case_file, &main).unwrap();
        assert!(vault
            .promote_what_if_branch("first", "one", "test")
            .is_err());
        assert_eq!(fs::read_to_string(&case_file).unwrap(), main);
        assert_eq!(fs::read(&branch_file).unwrap(), before);
        vault.rebuild().unwrap();
        assert_eq!(vault.overview().unwrap().what_if_details[0].node_count, 1);
        assert!(vault.overview().unwrap().recent_mutations.is_empty());
    }
}

#[test]
fn assistant_batches_reserve_all_ids_and_refuse_conflicting_cases() {
    for reverse in [false, true] {
        let (tmp, mut vault) = project();
        vault.branch_what_if(&branch(vec![])).unwrap();
        let branch_file = tmp.path().join(".keystave/what-if/first.md");
        let before = fs::read(&branch_file).unwrap();
        let mut auto = step("", "Auto");
        auto.kind = "fact".into();
        auto.links = vec!["w-evt-01".into()];
        let mut req = batch(vec![auto, step("w-evt-01", "Requested")]);
        if reverse {
            req.nodes.reverse();
        }
        req.case_id = "other".into();
        assert!(vault
            .upsert_what_if_steps(&req, &generation(&vault))
            .is_err());
        assert_eq!(fs::read(&branch_file).unwrap(), before);
        assert!(vault.overview().unwrap().recent_mutations.is_empty());
        req.case_id.clear();
        vault
            .upsert_what_if_steps(&req, &generation(&vault))
            .unwrap();
        let doc = parse_what_if_markdown(&fs::read_to_string(&branch_file).unwrap()).unwrap();
        assert_eq!(doc.nodes[usize::from(reverse)].id, "w-evt-02");
        assert_eq!(
            doc.nodes[usize::from(reverse)].edge_groups[0].target_ids,
            ["w-evt-01"]
        );
    }
}

fn invalidate(id: &str) -> keystave_core::InvalidateRequest {
    keystave_core::InvalidateRequest {
        branch_id: "what-if/first".into(),
        case_id: "one".into(),
        target_node_id: id.into(),
        invalidated_at: Some("2025-05-05".into()),
        falsified_by_node_id: None,
    }
}

#[test]
fn deleted_steps_cannot_be_reinterpreted_as_baseline_invalidations() {
    let (tmp, mut vault) = project();
    vault
        .branch_what_if(&branch(vec![step("gone", "transient")]))
        .unwrap();
    let file = tmp.path().join(".keystave/what-if/first.md");
    let gen = generation(&vault);
    let edited = fs::read_to_string(&file)
        .unwrap()
        .lines()
        .filter(|line| !line.contains("#gone"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&file, &edited).unwrap();
    assert!(vault
        .invalidate_at_generation(&invalidate("gone"), "test", Some(&gen))
        .is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), edited);
    assert!(vault.overview().unwrap().recent_mutations.is_empty());
}

#[test]
fn revalidation_survives_promotion_and_replay_without_affecting_inherited_dependents() {
    let (tmp, mut vault) = project();
    let mut step_z = step("z", "Dependent");
    step_z.causes = vec!["a".into()];
    vault
        .branch_what_if(&branch(vec![step_z, step("a", "Shadow")]))
        .unwrap();
    let file = tmp.path().join(".keystave/cases/one.md");
    let case = fs::read_to_string(&file).unwrap();
    fs::write(
        &file,
        format!("{case}- [fact] #a main\n- [note] #later inherited\n  - <- causes: #a\n"),
    )
    .unwrap();
    let invalidation = vault.invalidate(&invalidate("a"), "test").unwrap();
    assert_eq!(invalidation.stale_downstream_nodes, ["z"]);
    vault
        .revalidate(
            &keystave_core::RevalidateRequest {
                branch_id: "what-if/first".into(),
                case_id: "one".into(),
                target_node_id: "z".into(),
                revalidated_at: Some("2025-05-06".into()),
            },
            "test",
        )
        .unwrap();
    vault
        .promote_what_if_branch("first", "one", "test")
        .unwrap();
    vault.rebuild().unwrap();
    let parsed = parse_case_markdown(&fs::read_to_string(&file).unwrap()).unwrap();
    let z = parsed.nodes.iter().find(|n| n.id == "z").unwrap();
    assert_eq!(z.revalidated_at.as_deref(), Some("2025-05-06"));
    assert_ne!(z.edge_groups[0].target_ids, ["a"]);
    for id in ["later", "z"] {
        let status: String = vault
            .db()
            .connection()
            .query_row(
                "SELECT status FROM nodes WHERE branch_id='main' AND id=?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(status, "active");
    }
}

#[test]
fn promotion_respects_main_header_and_dates_inherited_from_branch_sections() {
    let (tmp, mut vault) = project();
    let case = tmp.path().join(".keystave/cases/one.md");
    let path = tmp.path().join(".keystave/what-if/first.md");
    let raw = "\u{feff}---\r\ncase_id: one\r\n# original\r\ntitle: One\r\n---\r\n- [fact] #base baseline\r\n";
    fs::write(&case, raw).unwrap();
    fs::write(&path,"---\nbranch: first\nparent: main\ncase_id: one\npivot: base\ntitle: First\n---\n## 2025-03-23 Decision\n- [note] #a Dated\n").unwrap();
    vault
        .promote_what_if_branch("first", "one", "test")
        .unwrap();
    let written = fs::read_to_string(&case).unwrap();
    assert!(written.starts_with(raw));
    assert!(written.ends_with("#a @2025-03-23 Dated\r\n"));
    vault.undo().unwrap();
    assert_eq!(fs::read_to_string(&case).unwrap(), raw);
}

#[test]
fn removing_a_shadow_step_must_not_redirect_a_pending_invalidation_to_the_baseline() {
    let (tmp, mut vault) = project();
    vault
        .branch_what_if(&branch(vec![step("z", "Shadow")]))
        .unwrap();
    let case = tmp.path().join(".keystave/cases/one.md");
    let file = tmp.path().join(".keystave/what-if/first.md");
    let raw = format!(
        "{}- [fact] #z baseline\n",
        fs::read_to_string(&case).unwrap()
    );
    fs::write(&case, &raw).unwrap();
    vault.sync_all().unwrap();
    let edited = fs::read_to_string(&file)
        .unwrap()
        .lines()
        .filter(|line| !line.contains("#z "))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&file, &edited).unwrap();
    assert!(vault
        .invalidate_at_generation(&invalidate("z"), "test", Some(&generation(&vault)))
        .is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), edited);
    assert_eq!(fs::read_to_string(&case).unwrap(), raw);
    assert!(vault.overview().unwrap().recent_mutations.is_empty());
}

#[test]
fn shadow_does_not_break_inherited_outgoing_links() {
    let (tmp, mut vault) = project();
    let case = tmp.path().join(".keystave/cases/one.md");
    let mut negative = step("negative", "Alternative");
    negative.falsifies = vec!["base".into()];
    fs::write(
        &case,
        concat!(
            "---\ncase_id: one\ntitle: One\n---\n- [note] #base baseline\n",
            "- [fact] #a primary\n  - <- causes: #base\n",
            "- [note] #later inherited\n  - <- causes: #a\n",
        ),
    )
    .unwrap();
    vault.sync_all().unwrap();
    vault
        .branch_what_if(&branch(vec![step("a", "Shadow"), negative]))
        .unwrap();
    let read = |v: &Vault, b: &str| {
        v.db()
            .connection()
            .query_row(
                "SELECT status FROM nodes WHERE branch_id=?1 AND id='later'",
                [b],
                |r| r.get::<_, String>(0),
            )
            .unwrap()
    };
    let preview = read(&vault, "what-if/first");
    assert_eq!(preview, "stale");
    let visible: bool = vault.db().connection().query_row(
        "SELECT EXISTS (SELECT 1 FROM nodes WHERE id GLOB '~*'
                        UNION ALL SELECT 1 FROM edges WHERE source_id GLOB '~*' OR target_id GLOB '~*')",
        [],|r|r.get(0),
    ).unwrap();
    assert!(!visible);
    vault.rebuild().unwrap();
    assert_eq!(preview, read(&vault, "what-if/first"));
    vault
        .promote_what_if_branch("first", "one", "test")
        .unwrap();
    assert_eq!(preview, read(&vault, "main"));
}

#[test]
fn legacy_multiline_steps_and_unparsed_prose_block_promotion_before_file_removal() {
    for extra in [
        "second line\n  - @source: sources/a.md#L1\n",
        "\nManual paragraph\n",
        "\n  - ordinary list\n",
        "<!-- author note -->\n",
        "\n~~~md\n- [note] #hidden example\n~~~\n",
    ] {
        let (tmp, mut vault) = project();
        let mut request = branch(vec![step("z", "first line")]);
        request.hypothesis = "first\nsecond".into();
        vault.branch_what_if(&request).unwrap();
        let case = tmp.path().join(".keystave/cases/one.md");
        let file = tmp.path().join(".keystave/what-if/first.md");
        let before = fs::read(&case).unwrap();
        let valid = fs::read_to_string(&file).unwrap().replace('\n', "\r\n");
        let raw = format!("{valid}{extra}");
        fs::write(&file, &raw).unwrap();
        let history = vault.overview().unwrap().recent_mutations.len();
        let err = vault
            .promote_what_if_branch("first", "one", "test")
            .unwrap_err();
        assert!(err.to_string().contains("unstructured"), "{err}");
        assert_eq!(fs::read(&case).unwrap(), before);
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
        assert_eq!(vault.overview().unwrap().recent_mutations.len(), history);
        fs::write(&file, &valid).unwrap();
        vault
            .promote_what_if_branch("first", "one", "test")
            .unwrap();
        assert!(!file.exists());
    }
}
