//! A workbench write whose caller names no case, pivot or derivation picks one from the vault,
//! never from the starter sample: once the user deletes `cases/2025-w-partnership.md`, nothing
//! may write into it, link to `#prin-001` or branch from `#f-101` again.

use std::fs;

use chrono::Local;
use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

const SAMPLE_LITERALS: [&str; 3] = ["2025-w-partnership", "f-101", "prin-001"];

fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

/// A vault with no case left: the starter sample's case and source are deleted and the index is
/// rebuilt from what is on disk.
fn workbench_without_cases(also_remove_principles: bool) -> (TempDir, WorkbenchController) {
    let tmp = TempDir::new().expect("tempdir");
    drop(Vault::init(tmp.path()).expect("init vault"));
    fs::remove_file(tmp.path().join("cases/2025-w-partnership.md")).expect("rm case");
    fs::remove_file(tmp.path().join("sources/2026-06-17-w-meeting.md")).expect("rm source");
    if also_remove_principles {
        fs::remove_file(tmp.path().join("principles/core-principles.md")).expect("rm principles");
    }
    for name in ["graph.sqlite", "graph.sqlite-wal", "graph.sqlite-shm"] {
        let _ = fs::remove_file(tmp.path().join(".keystave").join(name));
    }
    let vault = Vault::open(tmp.path()).expect("reopen vault");
    let wb = WorkbenchController::new(vault, 640, 360).expect("init workbench");
    (tmp, wb)
}

fn assert_no_sample_literal(what: &str, text: &str) {
    for literal in SAMPLE_LITERALS {
        assert!(
            !text.contains(literal),
            "{what} mentions {literal}:\n{text}"
        );
    }
}

#[test]
fn an_empty_vault_does_not_open_the_deleted_sample_case() {
    let (_tmp, mut wb) = workbench_without_cases(true);
    let snap = wb.snapshot_state().expect("snapshot");
    assert_no_sample_literal("active file", &snap.active_file_path);
}

#[test]
fn a_what_if_branch_without_case_or_pivot_invents_neither() {
    let (tmp, mut wb) = workbench_without_cases(false);
    wb.create_what_if_branch(
        "blank",
        None,
        None,
        "Blank",
        "Suppose we wait",
        "Wait a month",
    )
    .expect("branch");

    let vault = Vault::open(tmp.path()).expect("reopen");
    let conn = vault.db().connection();
    let nodes: Vec<String> = conn
        .prepare("SELECT case_id || ' ' || id FROM nodes WHERE branch_id = 'what-if/blank'")
        .expect("prepare")
        .query_map([], |r| r.get(0))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows");
    assert_eq!(nodes.len(), 2, "hypothesis and decision seeds: {nodes:?}");
    assert_no_sample_literal("branch nodes", &nodes.join("\n"));

    let edges: Vec<String> = conn
        .prepare("SELECT source_id || ' ' || relation || ' ' || target_id FROM edges WHERE branch_id = 'what-if/blank'")
        .expect("prepare")
        .query_map([], |r| r.get(0))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows");
    assert_no_sample_literal("branch edges", &edges.join("\n"));

    let pivot: String = conn
        .query_row(
            "SELECT COALESCE(pivot_node_id, '') FROM branches WHERE branch_id = 'what-if/blank'",
            [],
            |r| r.get(0),
        )
        .expect("branch row");
    assert_no_sample_literal("branch pivot", &pivot);
}

#[test]
fn a_new_source_note_without_cases_links_no_case() {
    let (tmp, mut wb) = workbench_without_cases(false);
    wb.create_source_file("raw-notes", "Raw notes", None, None)
        .expect("create source");

    let md = fs::read_to_string(tmp.path().join("sources/raw-notes.md")).expect("read source");
    assert_no_sample_literal("source note", &md);
    assert!(
        !md.contains("2026-06-28"),
        "starter prose carries a fixed date:\n{md}"
    );
    assert!(
        md.contains(&today()),
        "starter prose should be dated today:\n{md}"
    );
}

#[test]
fn a_distilled_principle_without_cases_derives_from_nothing() {
    let (tmp, mut wb) = workbench_without_cases(true);
    wb.distill_principle(
        None,
        "Wait out verbal offers",
        "Sleep on it",
        vec![],
        vec![],
    )
    .expect("distill");

    let md = fs::read_to_string(tmp.path().join("principles/core-principles.md"))
        .expect("read principles");
    let block = md
        .split("## [principle]")
        .find(|b| b.contains("Wait out verbal offers"))
        .unwrap_or_else(|| panic!("principle missing:\n{md}"));
    assert!(
        block.contains("- derived_from: []"),
        "derivation should be empty, not the sample case:\n{block}"
    );
}
