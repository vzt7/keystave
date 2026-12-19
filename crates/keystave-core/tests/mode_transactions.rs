//! Mode changes update the project files, undo log and graph together.
use std::fs;

use keystave_core::{NodeClass, Vault};
use tempfile::TempDir;

const DRAFT: &str =
    "schema: 1\nid: field_notes\nextends: _core\nkinds:\n  sample: { class: evidence }\n";

#[test]
fn reclassification_failure_restores_both_files_and_rolls_back_mutation() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init(dir.path()).unwrap();
    let project = dir.path().join(".keystave/project.json");
    let mode = dir.path().join(".keystave/modes/field_notes.yml");
    let old_project = fs::read(&project).unwrap();
    let old_mode = format!("{DRAFT}# keep this comment\n");
    fs::write(&mode, &old_mode).unwrap();
    let hash = vault.snapshot_hash().unwrap();
    let before = vault.overview().unwrap().recent_mutations.len();
    vault
        .db()
        .connection()
        .execute_batch(
            "CREATE TRIGGER fail_reclassify BEFORE UPDATE OF class ON nodes
         BEGIN SELECT RAISE(ABORT, 'reclassification refused'); END;",
        )
        .unwrap();

    let err = vault
        .apply_mode_schema("field_notes", Some(DRAFT), None, "test")
        .unwrap_err();
    assert!(
        err.to_string().contains("reclassification refused"),
        "{err}"
    );
    assert_eq!(fs::read(&project).unwrap(), old_project);
    assert_eq!(fs::read_to_string(&mode).unwrap(), old_mode);
    assert_eq!(vault.active_mode_id(), "decision_os");
    assert_eq!(vault.snapshot_hash().unwrap(), hash);
    assert_eq!(vault.overview().unwrap().recent_mutations.len(), before);
}

#[test]
fn undo_mode_change_rejects_an_external_yaml_edit_before_restoring_project_json() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let project = dir.path().join(".keystave/project.json");
    let mode = dir.path().join(".keystave/modes/field_notes.yml");
    let old_project = r#"{"mode":"decision_os","extra":5,"keystave":{"extra":7}}"#;
    fs::write(&project, old_project).unwrap();
    let applied = vault
        .apply_mode_schema("field_notes", Some(DRAFT), None, "test")
        .unwrap();
    let applied_project = fs::read(&project).unwrap();
    let metadata: serde_json::Value = serde_json::from_slice(&applied_project).unwrap();
    assert_eq!(metadata["extra"], 5);
    assert_eq!(metadata["keystave"]["extra"], 7);
    let yaml = fs::read_to_string(&mode).unwrap();
    let edited = format!("{yaml}# edited\n");
    fs::write(&mode, &edited).unwrap();
    assert!(vault.undo().is_err());
    assert_eq!(fs::read(&project).unwrap(), applied_project);
    assert_eq!(fs::read_to_string(&mode).unwrap(), edited);
    fs::write(&mode, yaml).unwrap();
    assert_eq!(vault.undo().unwrap().mutation_id, applied.mutation_id);
    assert_eq!(fs::read_to_string(&project).unwrap(), old_project);
    assert!(!mode.exists());
}

#[test]
fn classifying_a_missing_builtin_snapshot_only_materializes_the_final_file_on_success() {
    let dir = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(dir.path()).unwrap();
    let mode = dir.path().join(".keystave/modes/decision_os.yml");
    fs::remove_file(&mode).unwrap();
    let classify = |v: &mut Vault, alias| {
        v.classify_unclassified_kind(
            "sample",
            NodeClass::Evidence,
            alias,
            None,
            None,
            None,
            "test",
        )
    };
    assert!(classify(&mut vault, Some("unknown-kind")).is_err());
    assert!(!mode.exists());
    vault
        .db()
        .connection()
        .execute_batch(
            "CREATE TRIGGER fail_insert BEFORE INSERT ON mutation_log
         BEGIN SELECT RAISE(ABORT, 'log refused'); END;",
        )
        .unwrap();
    let err = classify(&mut vault, None).unwrap_err();
    assert!(err.to_string().contains("log refused"), "{err}");
    assert!(!mode.exists());

    vault
        .db()
        .connection()
        .execute_batch("DROP TRIGGER fail_insert")
        .unwrap();
    let classified = classify(&mut vault, None).unwrap();
    assert!(mode.exists());
    assert_eq!(vault.undo().unwrap().mutation_id, classified.mutation_id);
    assert!(!mode.exists());
}
