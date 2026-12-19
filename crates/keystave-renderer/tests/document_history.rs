//! Workbench saves and assistant edits use the same checked undo path.
use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use serde_json::json;
use std::fs;
use tempfile::TempDir;

fn fresh() -> (TempDir, WorkbenchController) {
    let dir = TempDir::new().unwrap();
    let vault = Vault::init_bare(dir.path()).unwrap();
    let wb = WorkbenchController::new(vault, 800, 600).unwrap();
    (dir, wb)
}

#[test]
fn same_length_saves_have_distinct_history_and_undo_in_order() {
    let (dir, mut wb) = fresh();
    let path = dir.path().join("note.md");
    fs::write(&path, "AAA").unwrap();
    for value in ["BBB", "CCC", "CCC"] {
        wb.save_markdown_file("sources/note.md", value).unwrap();
    }
    let latest = wb.undo_last_mutation(None).unwrap().undo.mutation_id;
    assert_eq!(fs::read_to_string(&path).unwrap(), "BBB");
    let earlier = wb.undo_last_mutation(None).unwrap().undo.mutation_id;
    assert_ne!(latest, earlier);
    assert_eq!(fs::read_to_string(&path).unwrap(), "AAA");
    assert!(wb.undo_last_mutation(None).is_err());
}

#[test]
fn undo_distinguishes_a_new_note_from_an_existing_empty_note() {
    let (dir, mut wb) = fresh();
    let path = dir.path().join("note.md");
    wb.save_markdown_file("sources/note.md", "").unwrap();
    wb.save_markdown_file("sources/note.md", "content").unwrap();
    wb.undo_last_mutation(None).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"");
    wb.undo_last_mutation(None).unwrap();
    assert!(!path.exists());
}

#[test]
fn assistant_edits_detect_same_length_external_changes() {
    let (dir, mut wb) = fresh();
    let path = dir.path().join("note.md");
    fs::write(&path, "AAA").unwrap();
    let result = wb
        .agent_tool_call(
            "keystave_edit_document",
            json!({"path": "sources/note.md", "old_text":"AAA", "new_text":"BBB"}),
        )
        .unwrap();
    let id = result.result["mutation_id"].as_str().unwrap().to_owned();
    fs::write(&path, "CCC").unwrap();
    assert!(wb.undo_last_mutation(Some(id.clone())).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "CCC");
    fs::write(&path, "BBB").unwrap();
    assert_eq!(wb.undo_last_mutation(None).unwrap().undo.mutation_id, id);
    assert_eq!(fs::read_to_string(&path).unwrap(), "AAA");
}

#[test]
fn history_failure_does_not_save_editor_agent_or_distilled_content() {
    let (dir, mut wb) = fresh();
    let path = dir.path().join("note.md");
    let principles = dir.path().join(".keystave/principles/core-principles.md");
    let before = fs::read(&principles).unwrap();
    fs::write(&path, "AAA").unwrap();
    wb.vault.as_ref().unwrap().db().connection().execute_batch(
        "CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON mutation_log BEGIN SELECT RAISE(ABORT,'history failure'); END;"
    ).unwrap();
    assert!(wb.save_markdown_file("sources/note.md", "BBB").is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "AAA");
    assert!(wb
        .agent_tool_call(
            "keystave_edit_document",
            json!({"path":"sources/note.md", "old_text":"AAA", "new_text":"BBB"})
        )
        .is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "AAA");
    assert!(wb
        .distill_principle(None, "title", "body", vec![], vec![])
        .is_err());
    assert_eq!(fs::read(principles).unwrap(), before);
}

#[test]
fn failed_citation_update_moves_source_back_and_restores_all_cases() {
    let (dir, mut wb) = fresh();
    fs::write(dir.path().join("note.md"), "note").unwrap();
    let vault = wb.vault.as_mut().unwrap();
    for name in ["a", "b"] {
        vault
            .upsert(
                &keystave_core::UpsertCaseRequest {
                    case_id: name.into(),
                    nodes: vec![keystave_core::UpsertNodeInput {
                        id: format!("f-{name}"),
                        kind: "fact".into(),
                        content: "evidence".into(),
                        sources: vec!["sources/note.md".into()],
                        ..Default::default()
                    }],
                    ..Default::default()
                },
                "test",
            )
            .unwrap();
    }
    vault.db().connection().execute_batch(
        "CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON mutation_log BEGIN SELECT RAISE(ABORT,'history failure'); END;"
    ).unwrap();
    let error = wb
        .move_source_entry("sources/note.md", "sources/other.md")
        .unwrap_err();
    assert!(error.to_string().contains("history failure"), "{error}");
    assert!(dir.path().join("note.md").exists());
    assert!(!dir.path().join("other.md").exists());
    for name in ["a", "b"] {
        let raw =
            fs::read_to_string(dir.path().join(format!(".keystave/cases/{name}.md"))).unwrap();
        assert!(raw.contains("sources/note.md"));
    }
}
