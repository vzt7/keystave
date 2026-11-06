//! Workbench writes that name no date (a new case's first node, a Cmd+K capture, a source
//! extraction, a simulated external-agent invalidation) are dated today, never a fixed day.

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

fn read_case(tmp: &TempDir, case_id: &str) -> String {
    fs::read_to_string(tmp.path().join(format!("cases/{case_id}.md"))).expect("read case")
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
    let (tmp, mut wb) = workbench();
    wb.create_what_if_branch(
        "date-check",
        Some(SAMPLE_CASE.to_string()),
        Some("#d-401".to_string()),
        "Date check",
        "A sandbox step without a date",
        "Pivot decision",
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
fn a_simulated_agent_invalidation_is_dated_today() {
    let (tmp, mut wb) = workbench();
    wb.simulate_external_agent_trigger("cursor", "invalidate", Some(SAMPLE_CASE.to_string()), None)
        .expect("simulate");

    let md = read_case(&tmp, SAMPLE_CASE);
    assert!(
        md.contains(&format!("falsified @{}", today())),
        "simulated invalidation should be dated today:\n{md}"
    );
}
