//! What a new vault starts with: modes, config, an empty principles file and one tutorial case
//! whose falsified premise and stale decision are exactly what the engine would produce. No one's
//! private sample.

use std::fs;

use keystave_core::{local_today, templates, InvalidateRequest, RecallRequest, Vault};
use tempfile::TempDir;

fn statuses(vault: &Vault) -> Vec<(String, String)> {
    let mut rows: Vec<(String, String)> = vault
        .recall(&RecallRequest {
            case_ids: vec![templates::TUTORIAL_CASE_ID.to_string()],
            include_folded: true,
            ..Default::default()
        })
        .expect("recall")
        .nodes
        .into_iter()
        .map(|n| (n.id, n.status))
        .collect();
    rows.sort();
    rows
}

fn md_files(dir: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map(|it| {
            it.filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".md"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

#[test]
fn init_writes_one_dated_tutorial_and_no_sample() {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init");

    assert_eq!(
        md_files(&tmp.path().join(".keystave/cases")),
        vec!["getting-started.md"]
    );
    assert!(keystave_core::scan_source_tree(tmp.path())
        .expect("scan sources")
        .files
        .is_empty());
    let principles = fs::read_to_string(tmp.path().join(".keystave/principles/core-principles.md"))
        .expect("principles");
    assert!(
        !principles.contains("[principle]"),
        "no principle is seeded:\n{principles}"
    );

    let md = fs::read_to_string(tmp.path().join(".keystave/cases/getting-started.md"))
        .expect("tutorial");
    assert!(!md.contains("{{"), "placeholders are filled:\n{md}");
    assert!(
        md.contains(&format!("@{} ", local_today())),
        "dated today:\n{md}"
    );
    for literal in ["2025-w-partnership", "W女士", "prin-001"] {
        assert!(!md.contains(literal), "{literal}");
    }

    assert_eq!(
        statuses(&vault),
        vec![
            ("gs-delay".to_string(), "active".to_string()),
            ("gs-plan".to_string(), "stale".to_string()),
            ("gs-premise".to_string(), "falsified".to_string()),
            ("gs-quote".to_string(), "active".to_string()),
        ]
    );
}

#[test]
fn the_tutorial_statuses_are_what_the_engine_derives() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init_bare(tmp.path()).expect("init bare");
    let today = local_today();
    let unresolved = templates::TUTORIAL_CASE_MD
        .replace("{{TODAY}}", &today)
        .replace("{{MODE}}", "decision_os")
        .replace(&format!(" (falsified @{today})"), "")
        .replace(" (stale)", "");
    let path = tmp.path().join(".keystave/cases/getting-started.md");
    fs::write(&path, unresolved).expect("write");
    vault.sync_all().expect("sync");
    // Indexing alone derives the cascade from the `! falsifies` edge ...
    let reference = Vault::init(TempDir::new().expect("tempdir").path()).expect("init");
    assert_eq!(statuses(&vault), statuses(&reference));

    // ... and an explicit invalidation, as an agent would send it, lands in the same state.
    vault
        .invalidate(
            &InvalidateRequest {
                case_id: templates::TUTORIAL_CASE_ID.to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#gs-premise".to_string(),
                falsified_by_node_id: Some("#gs-delay".to_string()),
                invalidated_at: Some(today.clone()),
            },
            "test",
        )
        .expect("invalidate");
    assert_eq!(statuses(&vault), statuses(&reference));
}

#[test]
fn init_on_a_vault_with_cases_adds_no_tutorial() {
    let tmp = TempDir::new().expect("tempdir");
    fs::create_dir_all(tmp.path().join(".keystave/cases")).expect("mkdir");
    fs::write(
        tmp.path().join(".keystave/cases/mine.md"),
        "---\ncase_id: \"mine\"\ntitle: \"Mine\"\nmode: \"decision_os\"\n---\n\n- [fact] #m-01 @2026-01-05 Mine\n",
    )
    .expect("write");
    let _vault = Vault::init(tmp.path()).expect("init");
    assert_eq!(
        md_files(&tmp.path().join(".keystave/cases")),
        vec!["mine.md"]
    );
}

#[test]
fn init_on_a_folder_with_existing_source_notes_adds_no_tutorial() {
    let tmp = TempDir::new().expect("tempdir");
    fs::create_dir_all(tmp.path().join("docs")).expect("mkdir");
    fs::write(tmp.path().join("docs/existing-note.md"), "# Existing\n").expect("write");
    let _vault = Vault::init(tmp.path()).expect("init");
    assert!(
        md_files(&tmp.path().join(".keystave/cases")).is_empty(),
        "non-empty source folder must not get a starter tutorial case"
    );
}
