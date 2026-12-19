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

#[test]
fn rename_and_undo_restore_sources_and_citations_in_all_tiers() {
    for directory in [false, true] {
        let (dir, mut wb) = fresh();
        let root = dir.path();
        fs::create_dir_all(root.join("old/empty")).unwrap();
        fs::write(root.join("old/note.md"), "paper").unwrap();
        fs::write(root.join("old/data.bin"), [255, 0]).unwrap();
        wb.create_markdown_file("base", "Base").unwrap();
        wb.create_what_if_branch(
            "probe",
            Some("base".into()),
            None,
            "Probe",
            "prediction",
            None,
            None,
        )
        .unwrap();
        let files = [
            root.join(".keystave/cases/base.md"),
            root.join(".keystave/what-if/probe.md"),
        ];
        let before=files.each_ref().map(|path|{
            let mut raw=fs::read_to_string(path).unwrap();
            raw.push_str("  - @source: sources/old/note.md#L1 \"Title\"\n\n```md\n  - @source: sources/old/note.md#L1\n```\n");
            fs::write(path,&raw).unwrap();
            raw
        });
        wb.vault.as_mut().unwrap().sync_all().unwrap();
        wb.set_active_branch("main".into(), true).unwrap();
        let (from, to) = if directory {
            ("sources/old", "sources/new")
        } else {
            ("sources/old/note.md", "sources/new/note.md")
        };
        let revisions = wb.revisions();
        let (snap, count) = wb.move_source_entry_with_count(from, to).unwrap();
        assert!(wb.revisions().files > revisions.files);
        assert!(wb.revisions().mutations > revisions.mutations);
        assert_eq!(count, 2);
        let record = &snap.overview.recent_mutations[0];
        assert_eq!(record.source_move.as_ref().unwrap().to, to);
        let id = record.mutation_id.clone();
        let renamed = root.join("new/note.md");
        let original = root.join("old/note.md");
        assert!(!original.exists());
        for path in &files {
            let s = fs::read_to_string(path).unwrap();
            assert!(s.contains("sources/new/note.md#L1 \"Title\""), "{s}");
            assert!(s.contains("```md\n  - @source: sources/old/note.md"));
        }
        wb.vault.as_mut().unwrap().rebuild().unwrap();
        fs::write(&renamed, "other").unwrap();
        assert!(wb.undo_last_mutation(Some(id.clone())).is_err());
        assert_eq!(fs::read_to_string(&renamed).unwrap(), "other");
        fs::write(&renamed, "paper").unwrap();
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        fs::write(&original, "external").unwrap();
        assert!(wb.undo_last_mutation(Some(id.clone())).is_err());
        assert_eq!(fs::read_to_string(&original).unwrap(), "external");
        fs::remove_file(&original).unwrap();
        if directory {
            fs::remove_dir(original.parent().unwrap()).unwrap();
        }
        wb.undo_last_mutation(Some(id)).unwrap();
        assert_eq!(fs::read_to_string(&original).unwrap(), "paper");
        assert!(!renamed.exists());
        assert!(root.join("old/empty").is_dir());
        assert_eq!(fs::read(root.join("old/data.bin")).unwrap(), [255, 0]);
        assert_eq!(
            files.each_ref().map(|p| fs::read_to_string(p).unwrap()),
            before
        );
    }
}

#[test]
fn rename_without_citations_still_records_undo_and_checks_later_writes() {
    let (dir, mut wb) = fresh();
    fs::write(dir.path().join("a.md"), "A").unwrap();
    let snap = wb
        .move_source_entry("sources/a.md", "sources/b.md")
        .unwrap();
    let id = snap.overview.recent_mutations[0].mutation_id.clone();
    for body in ["B", "A"] {
        wb.save_markdown_file("sources/b.md", body).unwrap();
    }
    assert!(wb.undo_last_mutation(Some(id.clone())).is_err());
    for _ in 0..2 {
        wb.undo_last_mutation(None).unwrap();
    }
    wb.undo_last_mutation(Some(id)).unwrap();
    assert_eq!(fs::read_to_string(dir.path().join("a.md")).unwrap(), "A");
}

#[test]
fn structured_trash_and_sandbox_undo_cannot_delete_main_or_branch_files() {
    let (dir, mut wb) = fresh();
    let snap = wb.create_markdown_file("base", "Base").unwrap();
    let id = snap.overview.recent_mutations[0].mutation_id.clone();
    wb.create_what_if_branch(
        "probe",
        Some("base".into()),
        None,
        "Probe",
        "hypothesis",
        None,
        None,
    )
    .unwrap();
    assert!(wb.undo_last_mutation(Some(id)).is_err());
    for rel in [
        "what-if/probe.md",
        "cases/base.md",
        "principles/core-principles.md",
    ] {
        let path = dir.path().join(".keystave").join(rel);
        let before = fs::read(&path).unwrap();
        assert!(wb.trash_vault_entry(rel).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
    }
}

#[test]
fn importing_duplicate_names_and_self_descendants_leaves_the_folder_unchanged() {
    let (dir, mut wb) = fresh();
    let incoming = TempDir::new().unwrap();
    let paths = ["one", "two"].map(|name| {
        let parent = incoming.path().join(name);
        fs::create_dir(&parent).unwrap();
        let path = parent.join("same.md");
        fs::write(&path, name).unwrap();
        path
    });
    let before = wb.revisions();
    assert!(wb
        .import_external_paths_with_count(&paths, "sources/")
        .is_err());
    assert!(!dir.path().join("same.md").exists());
    let folder = dir.path().join("parent");
    fs::create_dir(&folder).unwrap();
    assert!(wb
        .import_external_paths_with_count(std::slice::from_ref(&folder), "sources/parent/sub")
        .is_err());
    assert!(!folder.join("sub").exists());
    assert_eq!(wb.revisions(), before);
}

#[test]
fn quoted_titles_and_empty_derivation_are_preserved_even_with_a_case_open() {
    let (dir, mut wb) = fresh();
    let title = "方案 \"A\" \\ Q1\n- [note] #extra";
    wb.create_markdown_file("base", title).unwrap();
    let raw = fs::read_to_string(dir.path().join(".keystave/cases/base.md")).unwrap();
    let parsed = keystave_core::parse_case_markdown(&raw).unwrap();
    assert_eq!(parsed.frontmatter.title, title);
    assert_eq!(parsed.nodes.len(), 1);
    wb.distill_principle(None, "Title", "Body", vec![], vec![])
        .unwrap();
    let path = dir.path().join(".keystave/principles/core-principles.md");
    let md = fs::read_to_string(&path).unwrap();
    assert!(md.contains("- derived_from: []"));
    let body = "line\n## [principle] #extra\n- content: \"quoted\"";
    wb.distill_principle(None, "Title", body, vec![], vec![])
        .unwrap();
    let parsed =
        keystave_core::parse_principles_markdown(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(parsed.principles.len(), 2);
    assert_eq!(parsed.principles[1].content, body);
    wb.undo_last_mutation(None).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), md);
}

#[test]
fn agent_upsert_rechecks_selected_text_at_the_pinned_line() {
    let (dir, mut wb) = fresh();
    let path = dir.path().join("a.md");
    fs::write(&path, "title\r\nsame  words\r\nnext\r\nsome  words\r\n").unwrap();
    let upsert = |citation: &str| {
        json!({
           "case_id":"base",
           "selected_source":{"source_path":"sources/a.md","line_range":"L4","excerpt":"same  words"},
           "nodes":[{"id":"n-1","kind":"fact","content":"evidence","sources":[citation]}]
        })
    };
    let before = wb.revisions();
    assert!(wb
        .agent_tool_call("keystave_upsert", upsert("sources/a.md#L4"))
        .is_err());
    fs::write(&path, "title\r\nsame  words\r\nnext\r\nsame  words\r\n").unwrap();
    assert!(wb
        .agent_tool_call("keystave_upsert", upsert("sources/a.md#L2"))
        .is_err());
    assert_eq!(wb.revisions(), before);
    let case = dir.path().join(".keystave/cases/base.md");
    assert!(!case.exists());
    wb.agent_tool_call("keystave_upsert", upsert("sources/a.md#L4"))
        .unwrap();
    assert!(fs::read_to_string(case)
        .unwrap()
        .contains("sources/a.md#L4"));
}

#[test]
fn source_move_undo_rejects_new_references_in_other_documents() {
    let (dir, mut wb) = fresh();
    fs::write(dir.path().join("a.md"), "A").unwrap();
    let snap = wb
        .move_source_entry("sources/a.md", "sources/b.md")
        .unwrap();
    let id = snap.overview.recent_mutations[0].mutation_id.clone();
    wb.agent_tool_call(
        "keystave_upsert",
        json!({"case_id":"later","nodes":[
            {"id":"n","kind":"fact","content":"evidence","sources":["sources/b.md#L1"]}
        ]}),
    )
    .unwrap();
    assert!(wb.undo_last_mutation(Some(id.clone())).is_err());
    assert!(dir.path().join("b.md").exists());
    wb.undo_last_mutation(None).unwrap();
    wb.undo_last_mutation(Some(id)).unwrap();
    assert!(dir.path().join("a.md").exists());
}
