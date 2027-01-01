//! Node ids used by edges, recall and the canvas identify a single owner on main.

use std::fs;

use keystave_core::{
    handle_rpc_value, parse_case_markdown, StructurerRouter, StructuringContext, UpsertCaseRequest,
    UpsertNodeInput, UpsertPrincipleInput, Vault,
};
use serde_json::json;
use tempfile::TempDir;

fn project() -> (TempDir, Vault) {
    let tmp = TempDir::new().unwrap();
    let vault = Vault::init_bare(tmp.path()).unwrap();
    (tmp, vault)
}

fn fact(case: &str, id: &str) -> UpsertCaseRequest {
    UpsertCaseRequest {
        case_id: case.into(),
        nodes: vec![UpsertNodeInput {
            id: id.into(),
            kind: "fact".into(),
            content: "First version".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
}

#[test]
fn anonymous_ids_reserve_folded_external_and_later_explicit_ids_by_mode_class() {
    let (tmp, mut vault) = project();
    vault
        .switch_mode_schema("adr_architect", None, "test")
        .unwrap();
    let mut hidden = fact("alpha", "f-101");
    hidden.nodes[0].kind = "现象".into();
    hidden.nodes[0].is_folded = Some(true);
    vault.upsert(&hidden, "test").unwrap();
    let path = tmp.path().join(".keystave/cases/alpha.md");
    let original = fs::read(&path).unwrap();
    let other = tmp.path().join(".keystave/cases/beta.md");
    fs::write(
        &other,
        "---\ncase_id: beta\ntitle: Beta\n---\n- [现象] #f-102 External\n",
    )
    .unwrap();
    let mut request = fact("alpha", "");
    request.nodes = [
        ("现象", ""),
        ("现象", "#f-103"),
        ("现象", ""),
        ("根因", ""),
        ("决议", ""),
        ("自定义词", ""),
    ]
    .map(|(kind, id)| UpsertNodeInput {
        id: id.into(),
        kind: kind.into(),
        content: kind.into(),
        ..Default::default()
    })
    .to_vec();
    let saved = vault.upsert(&request, "agent").unwrap();
    assert_eq!(
        saved.upserted_node_ids,
        ["f-104", "f-103", "f-105", "c-101", "d-101", "n-101"]
    );
    let doc = parse_case_markdown(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(doc.nodes.len(), 7);
    assert!(doc.nodes[0].is_folded);
    assert_eq!(doc.nodes[0].content, "First version");
    vault.undo().unwrap();
    assert_eq!(fs::read(path).unwrap(), original);
}

#[test]
fn simultaneous_anonymous_creations_keep_both_nodes_and_return_their_committed_ids() {
    let (tmp, first) = project();
    let second = Vault::open(tmp.path()).unwrap();
    let start = std::sync::Barrier::new(2);
    let receipts = std::thread::scope(|scope| {
        let workers = [(first, "alpha"), (second, "beta")].map(|(mut vault, content)| {
            let start = &start;
            scope.spawn(move || {
                let mut request = fact("shared", "");
                request.nodes[0].content = content.into();
                start.wait();
                let result = vault.upsert(&request, "agent").unwrap();
                (result.upserted_node_ids[0].clone(), content)
            })
        });
        workers.map(|worker| worker.join().unwrap())
    });
    let path = tmp.path().join(".keystave/cases/shared.md");
    let raw = fs::read_to_string(&path).unwrap();
    let doc = parse_case_markdown(&raw).unwrap();
    assert_eq!(doc.nodes.len(), 2);
    assert_ne!(receipts[0].0, receipts[1].0);
    for (id, content) in receipts {
        assert!(doc.nodes.iter().any(|n| n.id == id && n.content == content));
    }
    let mut vault = Vault::open(tmp.path()).unwrap();
    assert!(vault
        .append_nodes(&fact("shared", "#f-101"), "hud-inspector")
        .is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), raw);
    vault.undo().unwrap();
    assert_eq!(
        parse_case_markdown(&fs::read_to_string(path).unwrap())
            .unwrap()
            .nodes
            .len(),
        1
    );
}

#[test]
fn external_mcp_mainline_upserts_still_require_a_stable_id() {
    let (tmp, mut vault) = project();
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    let response = handle_rpc_value(
        &mut vault,
        &json!({"jsonrpc":"2.0", "id":1, "method":"tools/call", "params":{
            "name":"keystave_upsert", "arguments":fact("alpha", ""),
        }}),
        "mcp:test",
    );
    assert_eq!(response.result.unwrap()["isError"], true);
    assert!(!tmp.path().join(".keystave/cases/alpha.md").exists());
}

#[test]
fn cross_case_mcp_rewrite_is_refused_before_writing_but_same_case_rewrite_works() {
    let (tmp, mut vault) = project();
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    vault.upsert(&fact("alpha", "shared"), "test").unwrap();
    let before = vault.snapshot_hash().unwrap();
    let response = handle_rpc_value(
        &mut vault,
        &json!({"jsonrpc":"2.0", "id":1, "method":"tools/call", "params":{
            "name":"keystave_upsert", "arguments":fact("beta", "#shared"),
        }}),
        "mcp:test",
    );
    let result = response.result.unwrap();
    assert_eq!(result["isError"], true);
    let message = result["content"][0]["text"].as_str().unwrap();
    for fragment in ["#shared", "cases/alpha.md", "cases/beta.md"] {
        assert!(message.contains(fragment), "{message}");
    }
    assert!(!tmp.path().join(".keystave/cases/beta.md").exists());
    assert_eq!(before, vault.snapshot_hash().unwrap());
    assert_eq!(vault.overview().unwrap().recent_mutations.len(), 1);

    let mut rewrite = fact("alpha", "#shared");
    rewrite.nodes[0].content = "Second version".into();
    vault.upsert(&rewrite, "test").unwrap();
    let raw = fs::read_to_string(tmp.path().join(".keystave/cases/alpha.md")).unwrap();
    assert_eq!(raw.matches("#shared").count(), 1);
    assert!(raw.contains("Second version"));
}

#[test]
fn duplicate_ids_in_a_batch_and_across_tiers_are_rejected() {
    let (tmp, mut vault) = project();
    let mut duplicate = fact("alpha", "duplicate");
    duplicate
        .nodes
        .push(fact("alpha", "#duplicate").nodes.remove(0));
    assert!(vault.upsert(&duplicate, "test").is_err());
    assert!(!tmp.path().join(".keystave/cases/alpha.md").exists());

    let principles = UpsertCaseRequest {
        principles: vec![UpsertPrincipleInput {
            id: "prin-rule".into(),
            kind: "principle".into(),
            title: "Rule".into(),
            content: "Preserve evidence".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    vault.upsert(&principles, "test").unwrap();
    assert!(vault.upsert(&fact("alpha", "prin-rule"), "test").is_err());
    assert!(!tmp.path().join(".keystave/cases/alpha.md").exists());
    vault.upsert(&fact("alpha", "rule"), "test").unwrap();
    let before = vault.snapshot_hash().unwrap();
    let promote = UpsertCaseRequest {
        case_id: "alpha".into(),
        promote_node_ids: vec!["rule".into()],
        ..Default::default()
    };
    assert!(vault.upsert(&promote, "test").is_err());
    assert_eq!(before, vault.snapshot_hash().unwrap());
}

#[test]
fn promotion_cannot_overwrite_an_unindexed_principle() {
    let (tmp, mut vault) = project();
    vault.upsert(&fact("alpha", "rule"), "test").unwrap();
    let path = tmp.path().join(".keystave/principles/core-principles.md");
    let manual = "---\nprinciples_set: core-principles\n---\n\n## [principle] #prin-rule Keep me\n";
    fs::write(&path, manual).unwrap();
    let before = vault.snapshot_hash().unwrap();
    let promote = UpsertCaseRequest {
        case_id: "alpha".into(),
        promote_node_ids: vec!["rule".into()],
        ..Default::default()
    };
    let error = vault.upsert(&promote, "test").unwrap_err();
    assert!(error.to_string().contains("#prin-rule"), "{error}");
    assert_eq!(fs::read_to_string(path).unwrap(), manual);
    assert_eq!(vault.snapshot_hash().unwrap(), before);
}

#[test]
fn undo_a_promotion_that_moves_an_id_between_documents() {
    let (_tmp, mut vault) = project();
    vault.upsert(&fact("alpha", "prin-rule"), "test").unwrap();
    let before = vault.snapshot_hash().unwrap();
    let promote = UpsertCaseRequest {
        case_id: "alpha".into(),
        promote_node_ids: vec!["prin-rule".into()],
        ..Default::default()
    };
    let saved = vault.upsert(&promote, "test").unwrap();
    assert_eq!(saved.upserted_principle_ids, ["prin-rule"]);
    assert_eq!(vault.undo().unwrap().mutation_id, saved.mutation_id);
    assert_eq!(vault.snapshot_hash().unwrap(), before);
}

#[test]
fn external_duplicate_ids_are_reported_without_replacing_the_original_owner() {
    let (tmp, mut vault) = project();
    vault.upsert(&fact("zulu", "shared"), "test").unwrap();
    let duplicate = tmp.path().join(".keystave/cases/alpha.md");
    let raw = "---\ncase_id: alpha\ntitle: Alpha\n---\n- [fact] #shared conflict\n\
               - [fact] #question Refers to Zulu\n  - -> links: #shared\n";
    fs::write(&duplicate, raw).unwrap();
    let before = vault.snapshot_hash().unwrap();
    for result in [
        vault.sync_file(&duplicate).map(|_| ()),
        vault.rebuild().map(|_| ()),
    ] {
        let message = result.unwrap_err().to_string();
        for fragment in [
            ".keystave/cases/alpha.md",
            ".keystave/cases/zulu.md",
            "#shared",
        ] {
            assert!(message.contains(fragment), "{message}");
        }
    }
    assert_eq!(vault.snapshot_hash().unwrap(), before);
    assert_eq!(fs::read_to_string(&duplicate).unwrap(), raw);
    // Only the conflicting declaration changes. The link still points to Zulu.
    fs::write(&duplicate, raw.replacen("#shared", "#fixed", 1)).unwrap();
    vault.sync_all().unwrap();
    let after = vault.snapshot_hash().unwrap();
    assert_eq!(vault.rebuild().unwrap().snapshot_hash, after);
    let graph = vault.recall(&Default::default()).unwrap();
    assert!(graph
        .nodes
        .iter()
        .any(|n| n.id == "shared" && n.case_id == "zulu"));
    assert!(graph
        .nodes
        .iter()
        .any(|n| n.id == "fixed" && n.case_id == "alpha"));
    assert!(graph
        .edges
        .iter()
        .any(|e| e.source_id == "question" && e.target_id == "shared"));
}

#[test]
fn repeated_offline_captures_and_extractions_append_distinct_nodes_without_inventing_edges() {
    let (tmp, mut vault) = project();
    for case in ["alpha", "alpha", "beta"] {
        let capture = vault
            .submit_natural_language_dump(case, None, "记录现象。决定处理", "2026-01-03", "test")
            .unwrap();
        let extraction = vault
            .extract_source_into_case(
                case,
                None,
                "另一现象。决定跟踪",
                "sources/a.md#L1",
                "2026-01-03",
                "test",
            )
            .unwrap();
        let path = tmp.path().join(format!(".keystave/cases/{case}.md"));
        let doc = parse_case_markdown(&fs::read_to_string(path).unwrap()).unwrap();
        for (ids, cited) in [
            (capture.upserted_node_ids, false),
            (extraction.upserted_node_ids, true),
        ] {
            assert_eq!(ids.len(), 2);
            for id in ids {
                let node = doc.nodes.iter().find(|n| n.id == id).unwrap();
                assert!(node.resolved_edges().is_empty());
                if cited {
                    assert_eq!(node.sources, ["sources/a.md#L1"]);
                }
            }
        }
    }
    assert_eq!(vault.overview().unwrap().active_nodes, 12);
    let hash = vault.snapshot_hash().unwrap();
    assert_eq!(vault.rebuild().unwrap().snapshot_hash, hash);
}

#[test]
fn capture_reserves_ids_from_unsynced_external_edits_in_the_target_case() {
    let (tmp, mut vault) = project();
    let capture = |vault: &mut Vault, text| {
        vault
            .submit_natural_language_dump("alpha", None, text, "2026-01-03", "test")
            .unwrap()
    };
    assert_eq!(
        capture(&mut vault, "First").upserted_node_ids,
        ["f-auto-01"]
    );
    let path = tmp.path().join(".keystave/cases/alpha.md");
    let hand_written = "- [fact] #f-auto-02 Keep this external edit";
    let mut raw = fs::read_to_string(&path).unwrap();
    raw.push_str(&format!("\n{hand_written}\n"));
    fs::write(&path, raw).unwrap();

    assert_eq!(
        capture(&mut vault, "Second").upserted_node_ids,
        ["f-auto-03"]
    );
    assert!(fs::read_to_string(&path).unwrap().contains(hand_written));
    assert_eq!(vault.overview().unwrap().active_nodes, 3);
    let hash = vault.snapshot_hash().unwrap();
    assert_eq!(vault.rebuild().unwrap().snapshot_hash, hash);
}

#[test]
fn separate_offline_drafts_do_not_replace_each_other_when_upserted_directly() {
    let (_tmp, mut vault) = project();
    let router = StructurerRouter::new(vault.config().router.clone());
    let mode = vault.active_mode_schema().unwrap();
    for raw_text in ["First observation", "Second observation"] {
        let draft = router.structure_offline_deterministic(
            &StructuringContext {
                case_id: "alpha".into(),
                section_heading: None,
                raw_text: raw_text.into(),
            },
            &mode,
            None,
            "2026-01-03",
        );
        vault.upsert(&draft, "test").unwrap();
    }
    assert_eq!(vault.overview().unwrap().active_nodes, 2);
}
