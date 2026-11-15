//! A write that names a domain mode the vault cannot load is refused instead of silently filed
//! under `decision_os`; a hand-written case with such a mode still loads, and `overview` reports it.

use std::fs;

use keystave_core::{
    templates, CaseMetaPatch, ModeSchema, UpsertCaseRequest, UpsertNodeInput, Vault,
    BUILTIN_MODE_IDS,
};
use tempfile::TempDir;

fn upsert_with_mode(vault: &mut Vault, case_id: &str, mode: &str) -> keystave_core::Result<()> {
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: case_id.to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Mode check".to_string()),
                    mode: Some(mode.to_string()),
                    ..Default::default()
                }),
                branch_id: "main".to_string(),
                section_heading: None,
                nodes: vec![UpsertNodeInput {
                    id: "m-01".to_string(),
                    node_type: "fact".to_string(),
                    content: "A fact".to_string(),
                    ..Default::default()
                }],
            },
            "test",
        )
        .map(|_| ())
}

#[test]
fn every_builtin_mode_is_known_and_written_by_init() {
    let tmp = TempDir::new().expect("tempdir");
    let _vault = Vault::init(tmp.path()).expect("init");
    for id in BUILTIN_MODE_IDS {
        assert!(ModeSchema::is_known(tmp.path(), id), "{id}");
        assert!(
            tmp.path()
                .join(format!(".keystave/modes/{id}.yml"))
                .exists(),
            "init writes {id}.yml"
        );
        assert_eq!(ModeSchema::builtin(id).expect("builtin").id, id);
    }
    assert!(!ModeSchema::is_known(tmp.path(), "root_cause"));
    assert!(!ModeSchema::is_known(tmp.path(), "../modes/decision_os"));
    assert!(!ModeSchema::is_known(tmp.path(), ""));
}

#[test]
fn upserting_a_case_with_an_unknown_mode_is_refused() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");

    let err = upsert_with_mode(&mut vault, "rca-01", "root_cause").expect_err("unknown mode");
    let msg = err.to_string();
    assert!(msg.contains("root_cause"), "{msg}");
    assert!(
        msg.contains("research_inquiry"),
        "lists the known modes: {msg}"
    );
    assert!(
        !tmp.path().join(".keystave/cases/rca-01.md").exists(),
        "nothing written"
    );

    upsert_with_mode(&mut vault, "rca-02", "research_inquiry").expect("built-in mode");
}

#[test]
fn a_custom_mode_file_makes_its_id_known() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    let custom = templates::MODE_RESEARCH_INQUIRY_YML.replacen(
        "id: \"research_inquiry\"",
        "id: \"incident_review\"",
        1,
    );
    fs::write(
        tmp.path().join(".keystave/modes/incident_review.yml"),
        custom,
    )
    .expect("write");

    assert!(ModeSchema::is_known(tmp.path(), "incident_review"));
    upsert_with_mode(&mut vault, "inc-01", "incident_review").expect("custom mode");
}

#[test]
fn a_hand_written_unknown_mode_loads_and_is_reported() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    fs::write(
        tmp.path().join(".keystave/cases/legacy-rca.md"),
        "---\ncase_id: \"legacy-rca\"\ntitle: \"Legacy\"\nmode: \"root_cause\"\n---\n\n- [fact] #lr-01 @2026-01-05 Written by hand\n",
    )
    .expect("write case");
    vault.sync_all().expect("sync");

    let overview = vault.overview().expect("overview");
    assert!(
        overview.cases.iter().any(|c| c.case_id == "legacy-rca"),
        "still indexed"
    );
    let reported: Vec<(String, String)> = overview
        .unknown_modes
        .iter()
        .map(|u| (u.case_id.clone(), u.mode.clone()))
        .collect();
    assert_eq!(
        reported,
        vec![("legacy-rca".to_string(), "root_cause".to_string())]
    );
}
