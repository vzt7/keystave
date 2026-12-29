//! These tests never submit another proposal after the edit.
use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal},
    Vault,
};
use std::fs;
const PATH: &str = "sources/test.md";
const SOURCE: &str = "阀门堵塞导致水压下降。\n电机过热也会导致水压下降。\n水压下降触发停机保护。";

fn fixture() -> (tempfile::TempDir, Vault) {
    let (tmp, v, _) = with_state();
    (tmp, v)
}
fn with_state() -> (
    tempfile::TempDir,
    Vault,
    keystave_core::vault::OrganizerState,
) {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    v.create_source_document(PATH, SOURCE).unwrap();
    let point = |key: &str, content: &str, line_start, line_end, causes: &[&str]| OrganizerNode {
        key: key.into(),
        topic: String::new(),
        kind: "fact".into(),
        content: content.into(),
        line_start,
        line_end,
        edges: causes
            .iter()
            .map(|id| OrganizerEdge {
                relation: "causes".into(),
                target: id.to_string(),
            })
            .collect(),
    };
    let extraction = v
        .apply_organizer(
            PATH,
            SOURCE,
            &Default::default(),
            OrganizerProposal {
                nodes: vec![
                    point("a", "阀门堵塞", 1, 1, &[]),
                    point("b", "电机过热", 2, 2, &[]),
                    point("c", "水压下降", 1, 2, &["a", "b"]),
                    point("d", "停机保护", 3, 3, &["c"]),
                ],
            },
        )
        .unwrap();
    (tmp, v, extraction.state)
}

fn hops(v: &Vault) -> Vec<String> {
    let mut stmt = v
        .db()
        .connection()
        .prepare(
            "SELECT a.content FROM edges e
        JOIN nodes a ON a.id=e.source_id AND a.branch_id=e.branch_id
        WHERE e.relation='CAUSES' AND e.branch_id='main' ORDER BY a.content",
        )
        .unwrap();
    stmt.query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn a_saved_correction_only_disables_the_unsupported_hop_and_is_reversible() {
    let (tmp, mut v) = fixture();
    let case = tmp.path().join(".keystave/cases/organized-notes.md");
    let before = fs::read(&case).unwrap();
    let graph = v.db().project_revision().unwrap().graph;
    let original = hops(&v);
    assert_eq!(original.len(), 3);
    let changed = SOURCE.replace("阀门堵塞导致水压下降", "调查更正，阀门堵塞与水压下降无关");
    let edit = v
        .save_source_document(PATH, &changed, Some(SOURCE), "editor-cm6")
        .unwrap();
    assert!(v.db().project_revision().unwrap().graph > graph);
    assert_eq!(hops(&v), ["水压下降", "电机过热"]);
    assert_eq!(fs::read(&case).unwrap(), before);
    v.rebuild().unwrap();
    assert_eq!(hops(&v), ["水压下降", "电机过热"]);
    v.undo_mutation(Some(&edit)).unwrap();
    assert_eq!(hops(&v), original);
    assert_eq!(fs::read(&case).unwrap(), before);
}

#[test]
fn external_changes_reopen_and_rebuild_check_the_same_passages() {
    let (tmp, mut v) = fixture();
    let src = tmp.path().join("test.md");
    let before = v.db().project_revision().unwrap().graph;
    let moved = format!("本周例会。\n\n{SOURCE}");
    fs::write(&src, &moved).unwrap();
    assert!(!v.sync_file(&src).unwrap());
    assert_eq!(v.db().project_revision().unwrap().graph, before);
    let denied = format!("{moved}\n复核发现水压下降并非停机保护的原因。");
    fs::write(&src, &denied).unwrap();
    assert!(v.sync_causal_sources(&[PATH.into()]).unwrap());
    assert_eq!(hops(&v), ["电机过热", "阀门堵塞"]);
    let stable = v.db().project_revision().unwrap();
    v.sync_all().unwrap();
    assert_eq!(v.db().project_revision().unwrap(), stable);
    drop(v);
    fs::write(&src, SOURCE).unwrap();
    let mut v = Vault::open(tmp.path()).unwrap();
    assert_eq!(hops(&v).len(), 3);
    fs::write(&src, &denied).unwrap();
    v.rebuild().unwrap();
    assert_eq!(hops(&v), ["电机过热", "阀门堵塞"]);
    fs::rename(&src, tmp.path().join("parked.md")).unwrap();
    v.sync_all().unwrap();
    assert!(hops(&v).is_empty());
    fs::write(src, SOURCE).unwrap();
    v.sync_all().unwrap();
    assert_eq!(hops(&v).len(), 3);
}

#[test]
fn refuting_a_terminal_event_hides_only_its_incoming_hop() {
    let (_tmp, mut v) = fixture();
    let edited = "阀门堵塞导致水压下降。\n电机过热也会导致水压下降。\n更正，未发生停机。";
    v.save_source_document(PATH, edited, None, "editor-cm6")
        .unwrap();
    assert_eq!(hops(&v), ["电机过热", "阀门堵塞"]);
}

#[test]
fn a_pre_stamp_project_upgrades_without_rewriting_cases_or_touching_manual_knowledge() {
    let (tmp, mut v) = fixture();
    let case = tmp.path().join(".keystave/cases/organized-notes.md");
    let legacy = fs::read_to_string(&case)
        .unwrap()
        .lines()
        .filter(|l| !l.contains("@cause-proof:"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(&case, &legacy).unwrap();
    fs::write(tmp.path().join(".keystave/cases/hand.md"),"---\ncase_id: hand\ntitle: Manual\n---\n- [fact] #f-hand-a 水压下降\n  - @source: sources/test.md#L3\n- [fact] #f-hand-b 停机保护\n  - <- causes: #f-hand-a\n  - @source: sources/test.md#L3\n").unwrap();
    v.sync_all().unwrap();
    let before = hops(&v);
    assert_eq!(before, ["水压下降"]); // Only the hand-authored edge is verified.
                                      // Simulate the old projection, where the three automatic edges
                                      // were present and the proof tables did not exist.
    v.db()
        .connection()
        .execute_batch(
            "INSERT INTO edges(source_id,target_id,branch_id,case_id,polarity,relation)
        SELECT cause,effect,'main',case_id,'positive','CAUSES' FROM cause_proofs",
        )
        .unwrap();
    v.db()
        .connection()
        .execute_batch(
            "DROP VIEW organizer_edges; DROP TABLE cause_proofs; DROP TABLE cause_points;",
        )
        .unwrap();
    drop(v);
    let mut v = Vault::open(tmp.path()).unwrap();
    assert_eq!(hops(&v), before);
    let denied = format!("{SOURCE}\n水压下降与停机保护无关。");
    v.save_source_document(PATH, &denied, None, "editor-cm6")
        .unwrap();
    for _ in 0..2 {
        assert_eq!(hops(&v), before);
        assert_eq!(v.organizer_projected_reviews().unwrap().len(), 3);
        assert_eq!(fs::read_to_string(&case).unwrap(), legacy);
        v.rebuild().unwrap();
    }
}

#[test]
fn rebuilding_never_propagates_stale_through_a_suspended_cause() {
    let (_tmp, mut v) = fixture();
    let edited = SOURCE.replace("阀门堵塞导致水压下降", "阀门堵塞与水压下降无关");
    v.save_source_document(PATH, &edited, None, "editor-cm6")
        .unwrap();
    let (case_id, id): (String, String) = v
        .db()
        .connection()
        .query_row(
            "SELECT case_id, id FROM nodes WHERE content='阀门堵塞'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let result = v
        .invalidate(
            &keystave_core::InvalidateRequest {
                case_id,
                branch_id: "main".into(),
                target_node_id: id,
                falsified_by_node_id: None,
                invalidated_at: None,
            },
            "gui",
        )
        .unwrap();
    assert!(result.stale_downstream_nodes.is_empty());
    v.rebuild().unwrap();
    let stale: usize = v
        .db()
        .connection()
        .query_row("SELECT count(*) FROM nodes WHERE status='stale'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(stale, 0);
}

#[test]
fn a_checkpoint_must_verify_both_the_case_and_original_passage() {
    let (tmp, mut v, prior) = with_state();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let legacy = fs::read_to_string(&file)
        .unwrap()
        .lines()
        .filter(|s| !s.contains("@cause-proof:"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(&file, &legacy).unwrap();
    v.sync_all().unwrap();
    assert!(hops(&v).is_empty());
    // Build an equivalent pre-stamp checkpoint using the original AST
    // and citation layout. The host is the only source of trusted states.
    let mut checkpoint = serde_json::to_value(prior).unwrap();
    for mut node in keystave_core::parse_case_markdown(&legacy).unwrap().nodes {
        node.line_number = 0;
        node.sources[0] = node.sources[0].strip_prefix(PATH).unwrap().to_string();
        checkpoint["fingerprints"][&node.id] = blake3::hash(&serde_json::to_vec(&node).unwrap())
            .to_hex()
            .to_string()
            .into();
    }
    let state = serde_json::from_value(checkpoint).unwrap();
    assert!(v.verify_organizer_history([&state].into_iter()).unwrap());
    assert_eq!(hops(&v).len(), 3);
    let correction = SOURCE.replace("水压下降触发停机保护", "值班员按下按钮触发停机保护");
    v.save_source_document(PATH, &correction, None, "editor-cm6")
        .unwrap();
    for _ in 0..2 {
        assert_eq!(hops(&v), ["电机过热", "阀门堵塞"]);
        assert_eq!(fs::read_to_string(&file).unwrap(), legacy);
        v.rebuild().unwrap();
        assert!(hops(&v).is_empty());
        v.verify_organizer_history([&state].into_iter()).unwrap();
    }
    fs::write(&file, legacy.replace("阀门堵塞", "新阀门堵塞")).unwrap();
    v.sync_all().unwrap();
    v.verify_organizer_history([&state].into_iter()).unwrap();
    assert_eq!(hops(&v), ["电机过热"]);
}

#[test]
fn a_retracted_quote_or_replacement_assignment_cannot_renew_a_claim() {
    let (_tmp, mut v) = fixture();
    for sentence in [
        "错误说法：水压下降触发停机保护。",
        "并非水压下降触发停机保护。",
        "已作废的旧说法如下。\n水压下降触发停机保护。",
        "水压下降触发停机保护。\n更正：停机保护的唯一触发源是手动按钮。",
        "水压下降触发停机保护。\n复核：停机保护由人工操作。",
        "水压下降触发停机保护。\n更正：停机保护触发水压下降。",
    ] {
        let text = SOURCE.replace("水压下降触发停机保护。", sentence);
        v.save_source_document(PATH, &text, None, "editor-cm6")
            .unwrap();
        assert_eq!(hops(&v), ["电机过热", "阀门堵塞"], "{text}");
    }
    let positive = SOURCE.replace("水压下降触发停机保护", "补录：因水压下降而触发停机保护");
    v.save_source_document(PATH, &positive, None, "editor-cm6")
        .unwrap();
    assert_eq!(hops(&v).len(), 3);
}

#[test]
fn scoped_conflicts_are_filtered_before_selecting_a_correction() {
    let (tmp, mut v) = fixture();
    let titled = format!("# 设备检查\n{SOURCE}");
    v.save_source_document(PATH, &titled, None, "editor-cm6")
        .unwrap();
    // Repoint the citations after a heading-only edit.
    let root = tmp.path().join(".keystave/cases/organized-notes.md");
    let md = fs::read_to_string(&root)
        .unwrap()
        .replace("L3", "L4")
        .replace("L2", "L3")
        .replace("L1", "L2");
    fs::write(root, md).unwrap();
    let denial = "水压下降与停机保护无关。";
    for (extra, count) in [("", 3), (denial, 2)] {
        let text = format!("{titled}\n{extra}\n# 另一处检查\n{denial}");
        v.save_source_document(PATH, &text, None, "editor-cm6")
            .unwrap();
        v.sync_all().unwrap();
        assert_eq!(hops(&v).len(), count);
    }
}
