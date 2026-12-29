use std::{fs, path::Path};

use keystave_core::{
    parse_case_markdown, ModeSchema, NodeClass, RecallResponse, RouterSection, StructurerRouter,
    StructuringContext, UpsertNodeInput, Vault,
};

fn offline(text: &str, recall: Option<&RecallResponse>) -> Vec<UpsertNodeInput> {
    let router = StructurerRouter::new(RouterSection::default());
    let mode = ModeSchema::builtin("universal_core").unwrap();
    let ctx = StructuringContext {
        case_id: "example".into(),
        section_heading: None,
        raw_text: text.into(),
    };
    router
        .structure_offline_deterministic(&ctx, &mode, recall, "2026-01-01")
        .nodes
}

#[test]
fn keeps_measurements_and_actions_intact_without_inventing_recall_or_sequence_edges() {
    let recall: RecallResponse = serde_json::from_value(serde_json::json!({
        "matched_principles": [{
            "id": "p-1", "kind": "principle", "title": "Rollout", "content": "Staged rollout",
            "tags": [], "derived_from": []
        }],
        "entity_trajectories": {}, "nodes": [], "edges": [], "related_cases": []
    }))
    .unwrap();
    let nodes = offline(
        "# 灰度\n\n## 复测\n@2026-03-05 @[Team A] 统计 2,000 次；失败 0.12%。\n未超标。\n\
         决定继续观察。结果发给 test@example.org。\n\n1. 决定复核 1.2.3 版本。\n2. 升级后正常。",
        Some(&recall),
    );
    assert_eq!(nodes.len(), 4);
    assert!(nodes[0]
        .content
        .contains("统计 2,000 次；失败 0.12%。 未超标。"));
    assert_eq!(nodes[0].event_time.as_deref(), Some("2026-03-05"));
    assert_eq!(
        nodes[1].content,
        "决定继续观察。结果发给 test@example.org。"
    );
    assert_eq!(nodes[1].entities, ["Team A"]);
    assert_eq!(nodes[2].content, "1. 决定复核 1.2.3 版本。");
    assert!(nodes[2].entities.is_empty());
    let mode = ModeSchema::builtin("universal_core").unwrap();
    assert_eq!(mode.resolve_kind(&nodes[1].kind).class, NodeClass::Decision);
    assert!(nodes
        .iter()
        .all(|n| n.causes.is_empty() && n.links.is_empty()));
}

#[test]
fn appending_an_excerpt_preserves_existing_metadata_and_reads_heading_context() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let file = tmp.path().join(".keystave/cases/review.md");
    let before = "---\n# Keep this comment\ncase_id: review\ntitle: QA Report\nstatus: archived\n---\n\n# QA Report\n\n- [fact] #prior Original evidence\n";
    fs::write(&file, before).unwrap();
    vault
        .extract_source_into_case(
            "review",
            None,
            "## 2025-03-01 @Team\n完成验收",
            "sources/n.md#L1-L2",
            "2026-01-01",
            "test",
        )
        .unwrap();
    let saved = fs::read_to_string(file).unwrap();
    assert!(saved.starts_with(before));
    let nodes = parse_case_markdown(&saved).unwrap().nodes;
    assert_eq!(nodes.len(), 2);
    assert_eq!(nodes[1].entities, ["Team"]);
    assert_eq!(nodes[1].event_time.as_deref(), Some("2025-03-01"));
}

#[test]
fn long_paragraphs_split_at_boundaries_and_preserve_all_text() {
    let sentence = "数值为 3.14。";
    let text = sentence.repeat(10_000);
    let nodes = offline(&text, None);
    assert!(nodes.len() > 1 && nodes.len() < 1_000);
    assert!(nodes.iter().all(|n| n.content.ends_with(sentence)));
    assert_eq!(
        nodes.iter().map(|n| n.content.as_str()).collect::<String>(),
        text
    );
}

#[test]
fn offline_capture_preserves_fixture_text_without_sequence_edges() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/datasets");
    let manifest: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(root.join("manifest.json")).unwrap()).unwrap();
    let mut notes = 0;
    let mut points = 0;
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    for project in manifest["datasets"].as_array().unwrap() {
        let folder = root.join(project["id"].as_str().unwrap()).join("sources");
        if !folder.exists() {
            continue;
        }
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|s| s.to_str()) != Some("md") {
                continue;
            }
            let text = fs::read_to_string(&path).unwrap();
            let case = format!("excerpt-{notes}");
            let source = format!("sources/{case}.md");
            let citation = format!("{source}#L1-L{}", text.lines().count());
            vault.create_source_document(&source, &text).unwrap();
            vault
                .extract_source_into_case(&case, None, &text, &citation, "2026-01-01", "test")
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            let saved = tmp.path().join(format!(".keystave/cases/{case}.md"));
            let nodes = parse_case_markdown(&fs::read_to_string(saved).unwrap())
                .unwrap()
                .nodes;
            let joined = nodes.iter().map(|n| n.content.as_str()).collect::<String>();
            let compact = |s: &str| s.split_whitespace().collect::<String>();
            assert_eq!(compact(&joined), compact(&text), "{}", path.display());
            assert!(nodes
                .iter()
                .all(|n| n.resolved_edges().is_empty() && n.sources == [citation.as_str()]));
            notes += 1;
            points += nodes.len();
        }
    }
    assert!(notes > 0);
    println!("{notes} fixture notes produced {points} points");
}
