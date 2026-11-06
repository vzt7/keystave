//! Writes that name no date are stamped with today's local date, never a fixed calendar day, so an
//! `as_of_time` snapshot taken before the write still shows the vault as it was.

use std::fs;

use chrono::{Duration, Local};
use keystave_core::{InvalidateRequest, RecallRequest, UpsertCaseRequest, UpsertNodeInput, Vault};
use tempfile::TempDir;

const CASE_ID: &str = "2026-write-dates";

fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn yesterday() -> String {
    (Local::now() - Duration::days(1))
        .format("%Y-%m-%d")
        .to_string()
}

fn node(id: &str, node_type: &str, content: &str, causes: &[&str]) -> UpsertNodeInput {
    UpsertNodeInput {
        id: id.to_string(),
        node_type: node_type.to_string(),
        event_time: Some("2026-01-10".to_string()),
        content: content.to_string(),
        causes: causes.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    }
}

fn vault_with_premise_and_decision() -> (TempDir, Vault) {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: CASE_ID.to_string(),
                case_meta: None,
                branch_id: "main".to_string(),
                section_heading: None,
                nodes: vec![
                    node("h-01", "idea", "Premise: the vendor ships in Q1", &[]),
                    node(
                        "d-01",
                        "decision",
                        "Plan the launch on the vendor date",
                        &["#h-01"],
                    ),
                ],
            },
            "test",
        )
        .expect("upsert");
    (tmp, vault)
}

fn status_as_of(vault: &Vault, id: &str, as_of: Option<String>) -> String {
    vault
        .recall(&RecallRequest {
            case_ids: vec![CASE_ID.to_string()],
            as_of_time: as_of,
            ..Default::default()
        })
        .expect("recall")
        .nodes
        .into_iter()
        .find(|n| n.id == id)
        .unwrap_or_else(|| panic!("node {id} missing"))
        .status
}

#[test]
fn an_invalidation_without_a_date_is_stamped_today() {
    let (tmp, mut vault) = vault_with_premise_and_decision();

    let res = vault
        .invalidate(
            &InvalidateRequest {
                case_id: CASE_ID.to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#h-01".to_string(),
                falsified_by_node_id: None,
                invalidated_at: None,
            },
            "test",
        )
        .expect("invalidate");

    assert_eq!(res.invalidated_at, today());
    let md = fs::read_to_string(tmp.path().join(format!("cases/{CASE_ID}.md"))).expect("read");
    assert!(
        md.contains(&format!("falsified @{}", today())),
        "markdown should carry today's falsification date:\n{md}"
    );

    // Yesterday the premise still held; today it is falsified and its dependent is stale.
    assert_eq!(status_as_of(&vault, "h-01", Some(yesterday())), "active");
    assert_eq!(status_as_of(&vault, "h-01", None), "falsified");
    assert_eq!(status_as_of(&vault, "d-01", None), "stale");
}

#[test]
fn a_blank_invalidation_date_counts_as_missing() {
    let (tmp, mut vault) = vault_with_premise_and_decision();

    let res = vault
        .invalidate(
            &InvalidateRequest {
                case_id: CASE_ID.to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#h-01".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("  ".to_string()),
            },
            "test",
        )
        .expect("invalidate");

    assert_eq!(res.invalidated_at, today());
    let md = fs::read_to_string(tmp.path().join(format!("cases/{CASE_ID}.md"))).expect("read");
    assert!(md.contains(&format!("falsified @{}", today())));
    assert_eq!(status_as_of(&vault, "h-01", Some(yesterday())), "active");
}

#[test]
fn an_explicit_invalidation_date_is_kept() {
    let (_tmp, mut vault) = vault_with_premise_and_decision();

    let res = vault
        .invalidate(
            &InvalidateRequest {
                case_id: CASE_ID.to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#h-01".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("2026-02-01".to_string()),
            },
            "test",
        )
        .expect("invalidate");

    assert_eq!(res.invalidated_at, "2026-02-01");
    assert_eq!(
        status_as_of(&vault, "h-01", Some("2026-01-31".into())),
        "active"
    );
    assert_eq!(
        status_as_of(&vault, "h-01", Some("2026-02-01".into())),
        "falsified"
    );
}
