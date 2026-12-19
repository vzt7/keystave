//! Workbench writes that name no date (a new case's first node, a Cmd+K capture, a source
//! extraction, a what-if step) are dated today, never a fixed day.

use std::fs;

use chrono::Local;
use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

const SAMPLE_CASE: &str = "2025-w-partnership";

fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn workbench() -> (TempDir, WorkbenchController) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let wb = WorkbenchController::new(vault, 640, 360).expect("init workbench");
    (tmp, wb)
}

fn with_pivot() -> (TempDir, WorkbenchController) {
    let (tmp, mut wb) = workbench();
    wb.agent_tool_call(
        "keystave_upsert",
        serde_json::json!({
            "case_id": SAMPLE_CASE,
            "nodes": [{"id":"d-401","kind":"decision","content":"Sign now"}]
        }),
    )
    .expect("create the decision used as the branch pivot");
    (tmp, wb)
}

fn read_case(tmp: &TempDir, case_id: &str) -> String {
    fs::read_to_string(tmp.path().join(format!(".keystave/cases/{case_id}.md"))).expect("read case")
}

#[test]
fn a_new_case_starts_with_a_node_dated_today() {
    let (tmp, mut wb) = workbench();
    wb.create_markdown_file("fresh-case", "Fresh case")
        .expect("create case");

    let md = read_case(&tmp, "fresh-case");
    assert!(
        md.contains(&format!("#f-001 @{} ", today())),
        "starter node should be dated today:\n{md}"
    );
}

#[test]
fn an_undated_cmd_k_capture_is_dated_today() {
    let (tmp, mut wb) = workbench();
    wb.submit_cmd_k_dump(Some(SAMPLE_CASE.to_string()), "@老张 提出新的合作条款")
        .expect("cmd-k dump");

    let md = read_case(&tmp, SAMPLE_CASE);
    assert!(
        md.lines()
            .any(|l| l.contains("提出新的合作条款") && l.contains(&format!("@{}", today()))),
        "capture should be dated today:\n{md}"
    );
}

#[test]
fn an_undated_source_extraction_is_dated_today() {
    let (tmp, mut wb) = workbench();
    fs::write(
        tmp.path().join("2026-06-17-w-meeting.md"),
        "# Notes\n\n@老张 同意补签书面协议\n",
    )
    .unwrap();
    wb.extract_from_source_to_case(
        Some("sources/2026-06-17-w-meeting.md".to_string()),
        Some(SAMPLE_CASE.to_string()),
        Some("@老张 同意补签书面协议".to_string()),
        Some("L1-L3".to_string()),
    )
    .expect("extract");

    let md = read_case(&tmp, SAMPLE_CASE);
    assert!(
        md.lines()
            .any(|l| l.contains("同意补签书面协议") && l.contains(&format!("@{}", today()))),
        "extracted node should be dated today:\n{md}"
    );
}

#[test]
fn an_undated_what_if_step_is_dated_today() {
    let (tmp, mut wb) = with_pivot();
    wb.create_what_if_branch(
        "date-check",
        Some(SAMPLE_CASE.to_string()),
        Some("#d-401".to_string()),
        "Date check",
        "A sandbox step without a date",
        Some("Pivot decision"),
        None,
    )
    .expect("branch");
    wb.upsert_what_if_node(
        "what-if/date-check",
        Some(SAMPLE_CASE.to_string()),
        None,
        "note",
        "沙盒步骤未标日期",
        "#d-401",
        "causes",
        None,
    )
    .expect("what-if step");

    let vault = Vault::open(tmp.path()).expect("reopen");
    let (event_time, recorded_at): (String, String) = vault
        .db()
        .connection()
        .query_row(
            "SELECT event_time, recorded_at FROM nodes WHERE branch_id = ?1 AND content = ?2",
            ["what-if/date-check", "沙盒步骤未标日期"],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("step row");
    assert_eq!(event_time, today());
    assert_eq!(recorded_at, today());
}

#[test]
fn a_new_what_if_branch_seeds_steps_dated_today() {
    let (tmp, mut wb) = with_pivot();
    wb.create_what_if_branch(
        "seed-dates",
        Some(SAMPLE_CASE.to_string()),
        Some("#d-401".to_string()),
        "Seed dates",
        "What if we had waited",
        Some("Sign later"),
        None,
    )
    .expect("branch");

    let vault = Vault::open(tmp.path()).expect("reopen");
    let conn = vault.db().connection();
    let mut stmt = conn
        .prepare(
            "SELECT id, event_time, recorded_at FROM nodes WHERE branch_id = 'what-if/seed-dates' AND (id LIKE 'w-hyp-%' OR id LIKE 'w-dec-%')",
        )
        .expect("prepare");
    let rows: Vec<(String, String, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows");
    assert_eq!(rows.len(), 2, "hypothesis and decision seeds: {rows:?}");
    for (id, event_time, recorded_at) in rows {
        assert_eq!(event_time, today(), "{id} event_time");
        assert_eq!(recorded_at, today(), "{id} recorded_at");
    }
}

#[test]
fn a_new_project_starts_with_nodes_dated_today() {
    let ws = TempDir::new().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let mut wb =
        WorkbenchController::new_with_home(ks_home, None, 640, 360).expect("empty workbench");
    for (slug, mode) in [
        ("p-universal", "universal_core"),
        ("p-venture", "venture_decision"),
        ("p-story", "narrative_engine"),
    ] {
        let project = ws.path().join(slug);
        wb.open_or_init_project_directory(
            &project,
            Some("Starter"),
            Some(mode),
            Some("starter dates"),
        )
        .expect("create project");
        let md = fs::read_to_string(project.join(".keystave/cases/01-kickoff.md"))
            .expect("read starter case");
        assert!(
            !md.contains("@2026-06-1"),
            "{mode} starter keeps a fixed date:\n{md}"
        );
        assert_eq!(
            md.matches(&format!("@{} ", today())).count(),
            3,
            "{mode} starter nodes should be dated today:\n{md}"
        );
        // Only the mode-matched kickoff: no workspace tutorial, no sample, no dangling link.
        let mut cases: Vec<String> = fs::read_dir(project.join(".keystave/cases"))
            .expect("cases dir")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        cases.sort();
        assert_eq!(cases, vec!["01-kickoff.md"], "{mode}");
        assert!(
            !md.contains("prin-001"),
            "{mode} starter links a missing principle:\n{md}"
        );
    }
}
