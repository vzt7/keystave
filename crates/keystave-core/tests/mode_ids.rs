//! Domain modes live at the project level (`project.json`), snapshot cleanly into
//! `.keystave/modes/<id>.yml` (`schema: 1`) without unresolved `extends`, support custom modes,
//! and surface unmapped node tags in `overview.unclassified_kinds` without failing indexing.

use std::fs;

use keystave_core::{ModeSchema, NodeClass, Vault, BUILTIN_MODE_IDS};
use tempfile::TempDir;

#[test]
fn every_builtin_mode_is_known_and_snapshotted_flattened_by_init() {
    let tmp = TempDir::new().expect("tempdir");
    let _vault = Vault::init(tmp.path()).expect("init");
    for id in BUILTIN_MODE_IDS {
        assert!(ModeSchema::is_known(tmp.path(), id), "{id}");
        let snap_path = tmp.path().join(format!(".keystave/modes/{id}.yml"));
        assert!(snap_path.exists(), "init writes {id}.yml");
        let raw = fs::read_to_string(&snap_path).expect("read snapshot");
        assert!(
            raw.contains("schema: 1"),
            "{id}: snapshot carries schema: 1"
        );
        assert!(
            raw.contains(&format!("origin: builtin:{id}@"))
                || raw.contains(&format!("origin: \"builtin:{id}@")),
            "{id}: snapshot records builtin origin:\n{raw}"
        );
        assert!(
            !raw.contains("\nextends:"),
            "{id}: snapshot must flatten extends:\n{raw}"
        );
        assert_eq!(ModeSchema::builtin(id).expect("builtin").id, id);
    }
    assert!(!ModeSchema::is_known(tmp.path(), "root_cause"));
    assert!(!ModeSchema::is_known(tmp.path(), "../modes/decision_os"));
    assert!(!ModeSchema::is_known(tmp.path(), ""));
}

#[test]
fn require_known_refuses_unknown_mode_and_lists_available_modes() {
    let tmp = TempDir::new().expect("tempdir");
    let _vault = Vault::init(tmp.path()).expect("init");

    let err = ModeSchema::require_known(tmp.path(), "root_cause").expect_err("unknown mode");
    let msg = err.to_string();
    assert!(msg.contains("root_cause"), "{msg}");
    assert!(
        msg.contains("research_inquiry"),
        "lists the known modes: {msg}"
    );
    ModeSchema::require_known(tmp.path(), "research_inquiry").expect("built-in mode");
}

#[test]
fn a_custom_mode_file_with_extends_resolves_custom_and_inherited_kinds() {
    let tmp = TempDir::new().expect("tempdir");
    let _vault = Vault::init(tmp.path()).expect("init");
    let custom = r#"schema: 1
id: "incident_review"
extends: "adr_architect"
name:
  zh: "故障复盘"
  en: "Incident Review"
kinds:
  告警风暴:
    class: evidence
    label: { zh: "告警风暴", en: "Alert Storm" }
"#;
    fs::write(
        tmp.path().join(".keystave/modes/incident_review.yml"),
        custom,
    )
    .expect("write");

    assert!(ModeSchema::is_known(tmp.path(), "incident_review"));
    let loaded = ModeSchema::load_from_vault(tmp.path(), "incident_review").expect("load custom");
    assert_eq!(loaded.resolve_kind("告警风暴").class, NodeClass::Evidence);
    assert_eq!(loaded.resolve_kind("决议").class, NodeClass::Decision);
    assert_eq!(loaded.resolve_kind("fact").class, NodeClass::Evidence);
}

#[test]
fn unclassified_kinds_and_legacy_frontmatter_keys_index_cleanly() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    fs::write(
        tmp.path().join(".keystave/cases/legacy-rca.md"),
        "---\ncase_id: \"legacy-rca\"\ntitle: \"Legacy\"\nmode: \"root_cause\"\ncustom_field: 42\n---\n\n- [未知标签] #lr-01 @2026-01-05 Written by hand\n",
    )
    .expect("write case");
    vault.sync_all().expect("sync");

    let overview = vault.overview().expect("overview");
    assert!(
        overview.cases.iter().any(|c| c.case_id == "legacy-rca"),
        "still indexed"
    );
    assert!(
        overview
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "未知标签" && u.count == 1),
        "unclassified kind reported: {:?}",
        overview.unclassified_kinds
    );
}
