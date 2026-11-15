//! Markdown edited outside Keystave (another editor, `git pull`, a file manager) reaches the index:
//! `sync_all` re-indexes changed files and forgets deleted ones, and `VaultWatcher` reports such
//! edits in debounced batches.

use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use keystave_core::{
    is_vault_document, is_vault_document_in_root, RecallRequest, Vault, VaultWatcher,
};
use tempfile::TempDir;

fn case_md(case_id: &str, node: &str) -> String {
    format!("---\ncase_id: \"{case_id}\"\ntitle: \"{case_id}\"\nmode: \"decision_os\"\n---\n\n- [fact] #{node} @2026-01-05 Edited elsewhere\n")
}

fn indexed_ids(vault: &Vault, case_id: &str) -> Vec<String> {
    vault
        .recall(&RecallRequest {
            case_ids: vec![case_id.to_string()],
            ..Default::default()
        })
        .expect("recall")
        .nodes
        .into_iter()
        .map(|n| n.id)
        .collect()
}

#[test]
fn sync_all_forgets_a_document_deleted_outside_keystave() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    let path = tmp.path().join(".keystave/cases/outside.md");
    fs::write(&path, case_md("outside", "o-01")).expect("write");
    let (cases, _) = vault.sync_all().expect("sync");
    assert_eq!(cases, 1);
    assert_eq!(indexed_ids(&vault, "outside"), vec!["o-01"]);

    fs::remove_file(&path).expect("rm");
    let (cases, _) = vault.sync_all().expect("sync");
    assert_eq!(cases, 1, "the deletion counts as a change");
    assert!(indexed_ids(&vault, "outside").is_empty());
    assert!(!vault
        .overview()
        .expect("overview")
        .cases
        .iter()
        .any(|c| c.case_id == "outside"));

    let (cases, principles) = vault.sync_all().expect("sync");
    assert_eq!((cases, principles), (0, 0), "nothing left to change");
}

#[test]
fn sync_all_forgets_a_deleted_principles_file() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    let path = tmp.path().join(".keystave/principles/extra.md");
    fs::write(
        &path,
        "---\nprinciples_set: \"extra\"\nmode: \"decision_os\"\n---\n\n## [principle] #prin-x Sleep on it\n- tags: [\"pace\"]\n- derived_from: []\n- content: Wait a day.\n",
    )
    .expect("write");
    vault.sync_all().expect("sync");
    assert_eq!(vault.overview().expect("overview").total_principles, 1);

    fs::remove_file(&path).expect("rm");
    let (_, principles) = vault.sync_all().expect("sync");
    assert_eq!(principles, 1);
    assert_eq!(vault.overview().expect("overview").total_principles, 0);
}

#[test]
fn only_markdown_documents_count_as_vault_documents() {
    let root = PathBuf::from("/v");
    for doc in [
        ".keystave/cases/a.md",
        ".keystave/principles/p.md",
        "s.md",
        "notes/a.md",
        "docs/rfc.txt",
    ] {
        assert!(is_vault_document_in_root(&root, &root.join(doc)), "{doc}");
    }
    for other in [
        ".keystave/graph.sqlite-wal",
        ".keystave/cases/a.md.swp",
        ".git/HEAD",
        ".obsidian/workspace.json",
        ".keystave/cases/.a.md~",
        ".keystave/agent-sessions/main.jsonl",
    ] {
        assert!(
            !is_vault_document_in_root(&root, &root.join(other)),
            "{other}"
        );
    }
}

#[test]
fn the_watcher_reports_external_edits_in_batches() {
    let tmp = TempDir::new().expect("tempdir");
    drop(Vault::init(tmp.path()).expect("init"));
    let root = fs::canonicalize(tmp.path()).expect("canonical");
    let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
    let _watcher = VaultWatcher::start(&root, move |batch| {
        let _ = tx.send(batch);
    })
    .expect("watcher");
    // Give the OS watcher a moment to arm before the first write.
    std::thread::sleep(Duration::from_millis(300));

    let path = root.join(".keystave/cases/watched.md");
    fs::write(&path, case_md("watched", "w-01")).expect("write");
    fs::write(root.join(".keystave/noise.tmp"), "not a document").expect("noise");

    let deadline = Instant::now() + Duration::from_secs(10);
    let mut seen: Vec<PathBuf> = Vec::new();
    while Instant::now() < deadline
        && !seen
            .iter()
            .any(|p| p.ends_with(".keystave/cases/watched.md"))
    {
        if let Ok(batch) = rx.recv_timeout(Duration::from_millis(500)) {
            assert!(batch.iter().all(|p| is_vault_document(p)), "{batch:?}");
            seen.extend(batch);
        }
    }
    assert!(
        seen.iter()
            .any(|p| p.ends_with(".keystave/cases/watched.md")),
        "{seen:?}"
    );
}

#[test]
fn an_unchanged_empty_principles_file_is_not_resynced() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init");
    // `Vault::init` writes `principles/core-principles.md` with no principle in it.
    assert_eq!(vault.sync_all().expect("sync"), (0, 0));
    assert_eq!(vault.sync_all().expect("sync"), (0, 0));
}
