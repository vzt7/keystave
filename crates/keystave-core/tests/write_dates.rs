//! Writes that name no date are stamped with today's local date, never a fixed calendar day, so an
//! `as_of_time` snapshot taken before the write still shows the vault as it was.

use std::fs;

use chrono::{Duration, Local};
use keystave_core::{
    BranchWhatIfRequest, InvalidateRequest, RecallRequest, UpsertCaseRequest, UpsertNodeInput,
    Vault,
};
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

/// A node that happened on 2026-01-10 and has been in the vault since that day, so snapshots
/// before today already know it.
fn node(id: &str, kind: &str, content: &str, causes: &[&str]) -> UpsertNodeInput {
    UpsertNodeInput {
        id: id.to_string(),
        kind: kind.to_string(),
        event_time: Some("2026-01-10".to_string()),
        recorded_at: Some("2026-01-10".to_string()),
        content: content.to_string(),
        causes: causes.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    }
}

fn recorded_at(vault: &Vault, branch_id: &str, id: &str) -> String {
    vault
        .db()
        .connection()
        .query_row(
            "SELECT recorded_at FROM nodes WHERE branch_id = ?1 AND id = ?2",
            [branch_id, id],
            |r| r.get(0),
        )
        .unwrap_or_else(|e| panic!("node {id} on {branch_id}: {e}"))
}

fn recalled_ids(vault: &Vault, case_id: &str, as_of: Option<String>) -> Vec<String> {
    vault
        .recall(&RecallRequest {
            case_ids: vec![case_id.to_string()],
            as_of_time: as_of,
            ..Default::default()
        })
        .expect("recall")
        .nodes
        .into_iter()
        .map(|n| n.id)
        .collect()
}

fn upsert_one(vault: &mut Vault, case_id: &str, branch_id: &str, input: UpsertNodeInput) {
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: case_id.to_string(),
                case_meta: None,
                branch_id: branch_id.to_string(),
                section_heading: None,
                nodes: vec![input],
                ..Default::default()
            },
            "test",
        )
        .expect("upsert");
}

fn undated_record(id: &str, event_time: Option<&str>, content: &str) -> UpsertNodeInput {
    UpsertNodeInput {
        id: id.to_string(),
        kind: "fact".to_string(),
        event_time: event_time.map(str::to_string),
        content: content.to_string(),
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
                ..Default::default()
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
    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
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
    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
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

// Transaction time: a node written through Keystave is recorded on the day of the write, so an
// `as_of_time` snapshot shows what the vault knew then, not only what had happened by then.

#[test]
fn a_new_node_is_recorded_on_the_day_it_is_written() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    upsert_one(
        &mut vault,
        CASE_ID,
        "main",
        undated_record(
            "late-01",
            Some("2026-01-10"),
            "Learned today about a January outage",
        ),
    );

    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
    assert!(
        md.contains(&format!("recorded @{}", today())),
        "a node about an earlier day should carry today's recorded date:\n{md}"
    );
    assert_eq!(recorded_at(&vault, "main", "late-01"), today());

    // Yesterday the vault did not know it yet; today it does.
    assert!(!recalled_ids(&vault, CASE_ID, Some(yesterday())).contains(&"late-01".to_string()));
    assert!(recalled_ids(&vault, CASE_ID, None).contains(&"late-01".to_string()));

    // The transaction time lives in the Markdown, so a rebuild keeps it.
    drop(vault);
    for name in ["graph.sqlite", "graph.sqlite-wal", "graph.sqlite-shm"] {
        let _ = fs::remove_file(tmp.path().join(".keystave").join(name));
    }
    let vault = Vault::open(tmp.path()).expect("reopen");
    assert_eq!(recorded_at(&vault, "main", "late-01"), today());
}

#[test]
fn a_node_about_today_needs_no_recorded_modifier() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    let today = today();
    upsert_one(
        &mut vault,
        CASE_ID,
        "main",
        undated_record("now-01", Some(&today), "Happened and recorded today"),
    );

    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
    assert!(
        !md.contains("recorded @"),
        "no modifier when both times agree:\n{md}"
    );
    assert_eq!(recorded_at(&vault, "main", "now-01"), today);
}

#[test]
fn rewriting_a_node_keeps_the_day_it_was_first_recorded() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    let mut first = undated_record("rev-01", Some("2026-01-10"), "First wording");
    first.recorded_at = Some("2026-02-01".to_string());
    upsert_one(&mut vault, CASE_ID, "main", first);

    upsert_one(
        &mut vault,
        CASE_ID,
        "main",
        undated_record("rev-01", Some("2026-01-10"), "Second wording"),
    );

    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
    assert!(md.contains("Second wording"), "{md}");
    assert!(
        md.contains("recorded @2026-02-01"),
        "a rewrite must not drop or move the recorded date:\n{md}"
    );
    assert_eq!(recorded_at(&vault, "main", "rev-01"), "2026-02-01");
}

#[test]
fn rewriting_a_hand_written_node_adds_no_recorded_date() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    fs::write(
        tmp.path().join(format!(".keystave/cases/{CASE_ID}.md")),
        format!(
            "---\ncase_id: \"{CASE_ID}\"\ntitle: \"Hand written\"\nmode: \"decision_os\"\n---\n\n## 2026-01\n- [fact] #hand-01 @2026-01-05 Written by hand\n"
        ),
    )
    .expect("write case");
    vault.sync_all().expect("sync");

    upsert_one(
        &mut vault,
        CASE_ID,
        "main",
        undated_record("hand-01", Some("2026-01-05"), "Reworded by an agent"),
    );

    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
    assert!(md.contains("Reworded by an agent"), "{md}");
    assert!(
        !md.contains("recorded @"),
        "a node that predates recorded dates keeps falling back to its event time:\n{md}"
    );
    assert_eq!(recorded_at(&vault, "main", "hand-01"), "2026-01-05");
}

#[test]
fn a_what_if_step_is_recorded_on_the_day_it_is_written() {
    let (_tmp, mut vault) = vault_with_premise_and_decision();
    upsert_one(
        &mut vault,
        CASE_ID,
        "what-if/late-vendor",
        undated_record(
            "w-late-01",
            Some("2026-01-12"),
            "Suppose the vendor slips a week",
        ),
    );

    assert_eq!(
        recorded_at(&vault, "what-if/late-vendor", "w-late-01"),
        today()
    );
}

#[test]
fn a_new_branch_records_its_seed_steps_today() {
    let (_tmp, mut vault) = vault_with_premise_and_decision();
    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/no-vendor".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#h-01".to_string(),
            case_id: CASE_ID.to_string(),
            title: "No vendor".to_string(),
            hypothesis: "Build it in house".to_string(),
            nodes: vec![undated_record(
                "w-seed-01",
                Some("2026-01-11"),
                "In-house build starts the next day",
            )],
        })
        .expect("branch");

    assert_eq!(
        recorded_at(&vault, "what-if/no-vendor", "w-seed-01"),
        today()
    );
}

#[test]
fn an_invalidation_keeps_the_recorded_date() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    let mut late = undated_record("late-02", Some("2026-01-10"), "Premise learned late");
    late.recorded_at = Some("2026-03-01".to_string());
    upsert_one(&mut vault, CASE_ID, "main", late);

    vault
        .invalidate(
            &InvalidateRequest {
                case_id: CASE_ID.to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#late-02".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("2026-04-01".to_string()),
            },
            "test",
        )
        .expect("invalidate");

    let md =
        fs::read_to_string(tmp.path().join(format!(".keystave/cases/{CASE_ID}.md"))).expect("read");
    assert!(md.contains("recorded @2026-03-01"), "{md}");
    assert!(md.contains("falsified @2026-04-01"), "{md}");
    assert_eq!(recorded_at(&vault, "main", "late-02"), "2026-03-01");
}
