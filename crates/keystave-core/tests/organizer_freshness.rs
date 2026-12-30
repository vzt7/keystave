//! These tests never submit another proposal after the edit.
use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal, OrganizerState},
    Vault,
};
use std::fs;
const PATH: &str = "sources/test.md";
const SOURCE: &str = "阀门堵塞导致水压下降。\n电机过热也会导致水压下降。\n水压下降触发停机保护。";

fn fixture() -> (tempfile::TempDir, Vault) {
    let (tmp, v, _) = with_state();
    (tmp, v)
}
fn with_state() -> (tempfile::TempDir, Vault, OrganizerState) {
    with_source(SOURCE)
}

fn with_source(source: &str) -> (tempfile::TempDir, Vault, OrganizerState) {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    v.create_source_document(PATH, source).unwrap();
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
            source,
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
fn one_nonprose_citation_does_not_reject_the_other_observations() {
    let (_dir, mut v, state) = with_source(&format!(" \t{SOURCE}"));
    for rebuilt in [false, true] {
        if rebuilt {
            v.rebuild().unwrap();
        }
        v.verify_organizer_history([&state].into_iter()).unwrap();
        assert_eq!(hops(&v), ["水压下降", "电机过热"]);
        assert_eq!(v.organizer_projected_reviews().unwrap().len(), 1);
    }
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

// Recreate an old host checkpoint before making any external edits.
fn checkpoint_for(prior: OrganizerState, legacy: &str) -> OrganizerState {
    let mut checkpoint = serde_json::to_value(prior).unwrap();
    for mut node in keystave_core::parse_case_markdown(legacy).unwrap().nodes {
        node.line_number = 0;
        node.sources[0] = node.sources[0].strip_prefix(PATH).unwrap().to_string();
        checkpoint["fingerprints"][&node.id] = blake3::hash(&serde_json::to_vec(&node).unwrap())
            .to_hex()
            .to_string()
            .into();
    }
    serde_json::from_value(checkpoint).unwrap()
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
    let state = checkpoint_for(prior, &legacy);
    assert!(v.verify_organizer_history([&state].into_iter()).unwrap());
    assert_eq!(hops(&v).len(), 3);
    // An unrelated rewrite of the case must not erase a recovered proof.
    fs::write(&file, format!("{legacy}\n")).unwrap();
    v.sync_all().unwrap();
    assert!(!v.needs_organizer_history().unwrap());
    assert_eq!(hops(&v).len(), 3);
    fs::write(&file, &legacy).unwrap();
    let formatted = SOURCE.replace(
        "水压下降触发停机保护。",
        "## 周报\n- 补录：**水压下降**触发停机保护。",
    );
    fs::write(tmp.path().join("test.md"), formatted).unwrap();
    v.rebuild().unwrap();
    v.verify_organizer_history([&state].into_iter()).unwrap();
    assert_eq!(hops(&v).len(), 3);
    for (reason, expected) in [("水压下降而非电机过热", 3), ("电机过热而非水压下降", 2)]
    {
        let edited = SOURCE.replace("水压下降触发停机保护", &format!("停机保护由{reason}触发"));
        fs::write(tmp.path().join("test.md"), edited).unwrap();
        v.rebuild().unwrap();
        v.verify_organizer_history([&state].into_iter()).unwrap();
        assert_eq!(hops(&v).len(), expected, "{reason}");
    }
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
    // The old citation for water pressure covered both causes. An edit
    // to the first does not invalidate the other or the downstream hop.
    let upstream = SOURCE.replace("阀门堵塞导致水压下降", "滤芯堵塞导致水压下降");
    fs::write(tmp.path().join("test.md"), upstream).unwrap();
    v.rebuild().unwrap();
    v.verify_organizer_history([&state].into_iter()).unwrap();
    assert_eq!(hops(&v), ["水压下降", "电机过热"]);
    for hidden in [
        format!("<!--\n{SOURCE}\n-->"),
        format!("~~~\n{SOURCE}\n~~~"),
        format!("作废。\n{SOURCE}"),
        format!("已作废的旧说法如下。\n{SOURCE}"),
    ] {
        fs::write(tmp.path().join("test.md"), hidden).unwrap();
        v.rebuild().unwrap();
        v.verify_organizer_history([&state].into_iter()).unwrap();
        assert!(hops(&v).is_empty());
    }
    fs::write(tmp.path().join("test.md"), correction).unwrap();
    fs::write(&file, legacy.replace("阀门堵塞", "新阀门堵塞")).unwrap();
    v.sync_all().unwrap();
    v.verify_organizer_history([&state].into_iter()).unwrap();
    assert_eq!(hops(&v), ["电机过热"]);
}

#[test]
fn old_stamps_require_verified_endpoints_including_independent_reports() {
    let (tmp, mut vault, prior) = with_state();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read_to_string(&file).unwrap();
    let id = keystave_core::parse_case_markdown(&original)
        .unwrap()
        .nodes
        .into_iter()
        .find(|n| n.content == "水压下降")
        .unwrap()
        .id;
    let line = original
        .lines()
        .find(|s| s.contains(&format!("@cause-proof: #{id} ")))
        .unwrap();
    let stamp = "c80dfca2dfb2a6260000000000000001af1349b9c80dfca2dfb2a62629c65ec8";
    let extra = "sources/extra.md";
    let legacy = original.replace(
        line,
        &format!(
            "  - @cause-proof: #{id} {stamp} {stamp}\n  - @cause-source: #{id} {stamp} {extra}#L1"
        ),
    );
    let state = checkpoint_for(prior, &legacy);
    vault
        .create_source_document(extra, "水压下降触发停机保护。")
        .unwrap();
    fs::write(&file, &legacy).unwrap();
    vault.sync_all().unwrap();
    assert!(vault.needs_organizer_history().unwrap());
    assert_eq!(hops(&vault).len(), 2);
    vault
        .verify_organizer_history([&state].into_iter())
        .unwrap();
    assert!(!vault.needs_organizer_history().unwrap());
    assert_eq!(hops(&vault).len(), 3);
    let edit = SOURCE.replace("水压下降触发停机保护。", "材料已归档。");
    vault
        .save_source_document(PATH, &edit, None, "editor-cm6")
        .unwrap();
    assert_eq!(hops(&vault).len(), 3);
    // Only the extra account still supplies this hop. Reindexing the same
    // case and reopening without the host must preserve both bindings.
    fs::write(&file, format!("{legacy}\n")).unwrap();
    vault.sync_all().unwrap();
    drop(vault);
    let mut vault = Vault::open(tmp.path()).unwrap();
    assert_eq!(hops(&vault).len(), 3);
    assert!(!vault.needs_organizer_history().unwrap());
    fs::write(&file, &legacy).unwrap();
    vault
        .save_source_document(extra, "材料已归档。", None, "editor-cm6")
        .unwrap();
    assert_eq!(hops(&vault).len(), 2);
    vault.rebuild().unwrap();
    vault
        .verify_organizer_history([&state].into_iter())
        .unwrap();
    assert_eq!(hops(&vault).len(), 2);
    vault
        .save_source_document(PATH, SOURCE, None, "editor-cm6")
        .unwrap();
    assert_eq!(hops(&vault).len(), 3);
    assert_eq!(fs::read_to_string(&file).unwrap(), legacy);
    fs::write(&file, legacy.replace("停机保护", "设备损坏")).unwrap();
    vault.sync_all().unwrap();
    vault
        .verify_organizer_history([&state].into_iter())
        .unwrap();
    assert_eq!(hops(&vault).len(), 2);
}

#[test]
fn a_retracted_quote_or_replacement_assignment_cannot_renew_a_claim() {
    let (_tmp, mut v) = fixture();
    for sentence in [
        "错误说法：水压下降触发停机保护。",
        "并非水压下降触发停机保护。",
        "已作废的旧说法如下。\n水压下降触发停机保护。",
        "水压下降触发停机保护。\n该结论已撤回。",
        "水压下降触发停机保护。\n更正：这一说法不成立。",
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
fn appended_disputes_are_directed_and_do_not_require_another_proposal() {
    let (_tmp, mut vault) = fixture();
    let mut check = |line: &str, expected: &[&str]| {
        vault
            .save_source_document(PATH, &format!("{SOURCE}\n{line}"), None, "editor-cm6")
            .unwrap();
        assert_eq!(hops(&vault), expected, "{line}");
        assert_eq!(
            vault.organizer_projected_review_count().unwrap(),
            3 - expected.len(),
            "{line}"
        );
    };
    for line in [
        "更正：停机保护的实际原因是手动按钮。",
        "更正：停机保护是手动按钮造成的，前文归因有误。",
        "更正：已排除水压下降触发停机保护的可能。",
        "更正：“水压下降触发停机保护”这一结论已推翻。",
        "更正：水压下降不是停机保护的原因。",
        "停机保护与水压下降不存在因果关系。",
        "水压下降和停机保护无因果关系。",
        "复核结论：水压下降和停机保护仅同时发生，没有因果关系。",
        "停机保护并不是因为水压下降。",
        "水压下降并不影响停机保护。",
        "水压下降引发停机保护的说法不成立。",
        "不存在水压下降触发停机保护的情况。",
    ] {
        check(line, &["电机过热", "阀门堵塞"]);
    }
    for line in [
        "更正：水压下降是因为管道泄漏，已排除阀门堵塞。",
        "已排除阀门堵塞这一原因，水压下降系管道泄漏。",
    ] {
        check(line, &["水压下降", "电机过热"]);
    }
    for line in [
        "停机保护不是水压下降的原因。",
        "补录：水压下降触发停机保护的分析报告已归档。",
        "曾误以为水压下降与停机保护无关，现已确认水压下降触发停机保护。",
        "并非水压下降与停机保护无关。",
        "“水压下降未触发停机保护”这一说法已推翻。",
        "水压下降和停机保护无因果关系？",
    ] {
        check(line, &["水压下降", "电机过热", "阀门堵塞"]);
    }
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

#[test]
fn visible_observations_survive_explanatory_edits_but_not_a_change_in_status() {
    let (_tmp, mut vault) = fixture();
    let last = SOURCE.lines().last().unwrap();
    for (change, live) in [
        (format!("周报补录：{last}本周已归档。"), true),
        ("- **水压下降**触发[停机保护](report.md)。".into(), true),
        (
            format!("{last}\n\n~~~\n水压下降与停机保护无关。\n~~~"),
            true,
        ),
        (format!("{last}\n\n> 水压下降与停机保护无关。"), true),
        (format!("周报补录：已撤回：{last}"), false),
        (format!("周报错误记录：{last}"), false),
        (format!("## 待确认\n{last}"), false),
        (format!("假设：{last}"), false),
        ("水压下降触发停机保护？".into(), false),
        (
            format!("{last}\n更正：水压下降与停机保护的因果关系不成立。"),
            false,
        ),
        (format!("## 周报\n{last}"), true),
    ] {
        let edit = SOURCE.replace(last, &change);
        vault
            .save_source_document(PATH, &edit, None, "editor-cm6")
            .unwrap();
        for _ in 0..2 {
            let current = hops(&vault);
            assert_eq!(current.iter().any(|c| c == "水压下降"), live, "{edit}");
            assert_eq!(current.len(), 2 + usize::from(live), "{edit}");
            vault.rebuild().unwrap();
        }
    }
}

#[test]
fn a_missing_primary_anchor_cannot_borrow_the_other_endpoint_after_rebuild() {
    let (tmp, mut vault, state) = with_state();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let changed = fs::read_to_string(&file)
        .unwrap()
        .replace("sources/test.md#L3", PATH);
    fs::write(&file, &changed).unwrap();
    for stamped in [true, false] {
        if !stamped {
            fs::write(
                &file,
                changed
                    .lines()
                    .filter(|s| !s.contains("@cause-proof:"))
                    .collect::<Vec<_>>()
                    .join("\n"),
            )
            .unwrap();
        }
        vault.rebuild().unwrap();
        vault
            .verify_organizer_history([&state].into_iter())
            .unwrap();
        assert!(!hops(&vault).iter().any(|c| c == "水压下降"));
        assert!(!vault.organizer_projected_reviews().unwrap().is_empty());
    }
}

#[test]
fn a_moved_observation_publishes_its_current_lines_without_moving_the_authored_anchor() {
    let (tmp, mut vault) = fixture();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file).unwrap();
    let last = SOURCE.lines().last().unwrap();
    for (observation, range, count) in [
        ("## 周报\n已记录。**水压下降** 触发 停机保护！", "L4", 3),
        ("## 周报\n水压下降触发\n停机保护。", "L4-L5", 3),
        // A failed relocation must not keep publishing the last live line.
        ("停机保护由其他设备触发。", "L3", 2),
        (last, "L3", 3),
    ] {
        vault
            .save_source_document(PATH, &SOURCE.replace(last, observation), None, "editor-cm6")
            .unwrap();
        for _ in 0..2 {
            assert_eq!(hops(&vault).len(), count);
            let stop = vault
                .organizer_graph()
                .unwrap()
                .into_iter()
                .find(|n| n.content == "停机保护")
                .unwrap();
            assert_eq!(stop.sources, [format!("{PATH}#{range}")]);
            assert_eq!(fs::read(&file).unwrap(), original);
            vault.rebuild().unwrap();
        }
    }
}

#[test]
fn a_scope_upgrade_replays_the_original_proof_and_preserves_a_shared_anchor() {
    // Archived checkpoint for the same three observations. The old reader
    // recognized “A厂” in both Shanghai and Hangzhou.
    let source = format!("上海A厂事故125 记录：{SOURCE}");
    let (tmp, mut v, prior) = with_source(&source);
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let mut old = fs::read_to_string(&file).unwrap();
    for (name, stamp) in [
        (
            "阀门堵塞",
            "6934c92a6efdeb7d8000000000000001dc53b407b80e7d4e2789bd67f0ffea6d",
        ),
        (
            "电机过热",
            "3241679d828ea3878000000000000001ad86d05bf0044949289294924eee7c4b",
        ),
        (
            "水压下降",
            "bf61ad5b4a2eb1bc8000000000000001f62384b5af146db9f35e1e362180cd24",
        ),
    ] {
        let id = keystave_core::parse_case_markdown(&old)
            .unwrap()
            .nodes
            .into_iter()
            .find(|n| n.content == name)
            .unwrap()
            .id;
        let tag = format!("@cause-proof: #{id}");
        let line = old.lines().find(|s| s.contains(&tag)).unwrap();
        old = old.replace(line, &format!("  - {tag} {stamp} {stamp}"));
    }
    let mut json = serde_json::to_value(checkpoint_for(prior, &old)).unwrap();
    for scope in json["events"].as_object_mut().unwrap().values_mut() {
        scope[0] = serde_json::json!(6827572582316475602u64);
    }
    let checkpoint: OrganizerState = serde_json::from_value(json).unwrap();
    fs::write(&file, &old).unwrap();
    v.sync_all().unwrap();
    assert!(hops(&v).is_empty());
    assert!(v
        .verify_organizer_history([&checkpoint].into_iter())
        .unwrap());
    assert_eq!(hops(&v).len(), 3);
    assert!(!v.needs_organizer_history().unwrap());
    v.save_source_document(PATH, &source.replace("上海", "杭州"), None, "editor-cm6")
        .unwrap();
    assert!(hops(&v).is_empty());
    v.rebuild().unwrap();
    v.verify_organizer_history([&checkpoint].into_iter())
        .unwrap();
    assert!(hops(&v).is_empty());
    // A failed binding cannot mark the pair complete. Restoring the note
    // with a trailing newline must work without another rebuild.
    assert!(v.needs_organizer_history().unwrap());
    v.save_source_document(PATH, &format!("{source}\n"), None, "editor-cm6")
        .unwrap();
    assert!(v
        .verify_organizer_history([&checkpoint].into_iter())
        .unwrap());
    assert_eq!(hops(&v).len(), 3);
    fs::write(&file, old.replace("阀门堵塞", "新阀门堵塞")).unwrap();
    v.sync_all().unwrap();
    assert_eq!(hops(&v).len(), 2);
    fs::write(&file, &old).unwrap();
    v.sync_all().unwrap();
    v.verify_organizer_history([&checkpoint].into_iter())
        .unwrap();
    assert_eq!(hops(&v).len(), 3);
    assert_eq!(fs::read_to_string(file).unwrap(), old);
}

#[test]
fn upgrading_a_v4_binding_never_changes_the_authored_handoff_identity() {
    let (tmp, mut v, state) = with_state();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let mut old = fs::read_to_string(&file).unwrap();
    // The original format used a three-bit version and no ownership flags.
    let proof = regex::Regex::new(r"\b([a-f0-9]{16})f[04]([a-f0-9]{46})\b").unwrap();
    old = proof.replace_all(&old, "${1}e0${2}").into_owned();
    let checkpoint = checkpoint_for(state, &old);
    fs::write(&file, &old).unwrap();
    v.rebuild().unwrap();
    let ids = checkpoint.node_ids();
    let points = ids.iter().map(String::as_str).collect();
    let original = v.organizer_local_proofs(&points).unwrap();
    assert_eq!(original.len(), 3);
    assert!(v.needs_organizer_history().unwrap());
    v.verify_organizer_history([&checkpoint].into_iter())
        .unwrap();
    assert!(!v.needs_organizer_history().unwrap());
    assert_eq!(original, v.organizer_local_proofs(&points).unwrap());
    v.save_source_document(
        PATH,
        &format!("{SOURCE}\n更正：水压下降与停机保护无关。"),
        None,
        "editor-cm6",
    )
    .unwrap();
    assert_eq!(hops(&v).len(), 2);
    assert_eq!(fs::read_to_string(file).unwrap(), old);
}

#[test]
fn existing_directed_proofs_survive_an_open_without_host_checkpoints() {
    let (tmp, mut v, state) = with_state();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let old = fs::read_to_string(&file)
        .unwrap()
        .replace("f0000000", "80000000");
    let checkpoint = checkpoint_for(state, &old);
    fs::write(&file, &old).unwrap();
    v.rebuild().unwrap();
    assert_eq!(hops(&v).len(), 3);
    v.save_source_document(PATH, &format!("{SOURCE}\n\n整理说明。"), None, "editor-cm6")
        .unwrap();
    drop(v);
    let mut v = Vault::open(tmp.path()).unwrap();
    assert_eq!(hops(&v).len(), 3);
    v.verify_organizer_history([&checkpoint].into_iter())
        .unwrap();
    assert_eq!(hops(&v).len(), 3);
    assert!(!v.needs_organizer_history().unwrap());
    assert_eq!(fs::read_to_string(file).unwrap(), old);
}

fn archived_reports(
    primary: &str,
    account: &str,
    scope: [u64; 4],
    proof: &str,
    support: &str,
) -> (tempfile::TempDir, Vault, OrganizerState, OrganizerState) {
    let extra = "sources/extra.md";
    let tmp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(tmp.path()).unwrap();
    v.create_source_document(PATH, primary).unwrap();
    v.create_source_document(extra, account).unwrap();
    let old = format!(
        r#"---
case_id: "organized-notes"
title: "旧记录"
tags: ["keystave-organizer-v1"]
status: "active"
---

## Notes
- [fact] #f-org-90f4d69647794263 @2026-12-29 保险丝熔断
  - @source: sources/test.md#L1
- [fact] #f-org-a5e2c63444a84bea @2026-12-29 PLC断电
  - <- causes: #f-org-90f4d69647794263
  - @cause-proof: #f-org-90f4d69647794263 {proof} {proof}
  - @cause-source: #f-org-90f4d69647794263 {support} sources/extra.md#L1
  - @source: sources/test.md#L1
"#
    );
    let signed = |path: &str, text: &str| {
        serde_json::json!({
            "path": path,"source_digest":blake3::hash(text.as_bytes()).to_hex().to_string(),
            "fingerprints": {}
        })
    };
    let mut data = signed(PATH, primary);
    data["events"] =
        serde_json::json!({"f-org-90f4d69647794263":scope,"f-org-a5e2c63444a84bea":scope});
    let owner = checkpoint_for(serde_json::from_value(data).unwrap(), &old);
    let report = serde_json::from_value(signed(extra, account)).unwrap();
    fs::write(tmp.path().join(".keystave/cases/organized-notes.md"), old).unwrap();
    (tmp, v, owner, report)
}

#[test]
fn replaying_a_truncated_v3_id_does_not_renew_a_foreign_report() {
    let primary =
        "甲厂事故编号 125-甲 记录：控制柜接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。";
    let account = "甲厂事故编号 125-乙 补录：保险丝熔断导致PLC断电。";
    let (tmp, mut v, owner, report) = archived_reports(
        primary,
        account,
        [4122629815211306988, 15197048977872202504, 0, 0],
        "fd9179505b506a36c0000000000000017f7e3ced211b613dc3d4fa45fb8be4df",
        "de1144696da75940c0000000000000017f7e3ced244878cb5a293b0731cf7a96",
    );
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file).unwrap();
    v.rebuild().unwrap();
    assert!(v.needs_organizer_history().unwrap());
    v.verify_organizer_history([&owner, &report].into_iter())
        .unwrap();
    assert!(!v.needs_organizer_history().unwrap());
    assert_eq!(hops(&v).len(), 1);
    let extra = "sources/extra.md";
    v.save_source_document(
        extra,
        &account.replace("导致PLC断电", "与PLC断电无关"),
        None,
        "editor-cm6",
    )
    .unwrap();
    assert_eq!(hops(&v).len(), 1);
    v.save_source_document(extra, account, None, "editor-cm6")
        .unwrap();
    v.save_source_document(PATH, "已归档。", None, "editor-cm6")
        .unwrap();
    assert!(hops(&v).is_empty());
    v.rebuild().unwrap();
    v.verify_organizer_history([&owner, &report].into_iter())
        .unwrap();
    assert!(hops(&v).is_empty());
    assert_eq!(fs::read(file).unwrap(), original);
}

#[test]
fn a_replayed_v3_checkpoint_cannot_adopt_a_new_report_of_the_bare_number() {
    let primary =
        "甲厂事故 125（上海 1） 记录：控制柜接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。";
    let account = "甲厂事故 125（深圳 2） 补录：保险丝熔断导致PLC断电。";
    let (_tmp, mut v, owner, report) = archived_reports(
        primary,
        account,
        [4122629815211306988, 4215381441538583583, 0, 0],
        "739e2b78425dc723c0000000000000013313d969fb629c715278d457f7f13c17",
        "0cf978e47065d3fcc0000000000000013313d969c8b1d52e0a70fff6eea3bd6a",
    );
    v.rebuild().unwrap();
    v.verify_organizer_history([&owner, &report].into_iter())
        .unwrap();
    assert_eq!(hops(&v).len(), 1);
    let path = "sources/bare.md";
    let bare = "甲厂事故 125 补录：保险丝熔断导致PLC断电。";
    v.create_source_document(path, bare).unwrap();
    let nodes = ["保险丝熔断", "PLC断电"]
        .into_iter()
        .enumerate()
        .map(|(i, label)| OrganizerNode {
            key: format!("n{i}"),
            kind: "fact".into(),
            topic: String::new(),
            content: label.into(),
            line_start: 1,
            line_end: 1,
            edges: (i == 1)
                .then(|| OrganizerEdge {
                    relation: "causes".into(),
                    target: "n0".into(),
                })
                .into_iter()
                .collect(),
        })
        .collect();
    let fresh = v
        .apply_organizer_evidence(
            path,
            bare,
            &Default::default(),
            OrganizerProposal { nodes },
            keystave_core::vault::OrganizerEvidence {
                matches: &Default::default(),
                corrections: &[],
                peer: &|p| (p == PATH).then_some(&owner),
            },
        )
        .unwrap();
    assert_eq!(fresh.node_ids.len(), 2);
    assert_eq!(hops(&v).len(), 2);
}

#[test]
fn migrated_reports_follow_the_owner_incident_even_without_their_own_nodes() {
    // Historical reader stored the same site for 上海A厂 and A厂.
    let primary = "上海A厂事故 125 记录：控制柜接触器焊死导致保险丝熔断，保险丝熔断导致PLC断电。";
    let account = "上海A厂事故 125 补录：保险丝熔断导致PLC断电。";
    let extra = "sources/extra.md";
    let (tmp, mut v, owner, report) = archived_reports(
        primary,
        account,
        [6827572582316475602, 4215381441538583583, 0, 0],
        "092b212823057b53800000000000000145c0fc525d6b7ef606df14acef7f352c",
        "62b23ca48934f351800000000000000145c0fc525eb31095b268b49687a15b89",
    );
    let denied = account.replace("导致PLC断电", "与PLC断电无关");
    // Both files changed before the first upgrade. The abbreviated site
    // still matches the historical signature, but cannot authorize a claim.
    for (owner_text, report_text) in [
        (
            primary.replace("导致PLC断电", "与PLC断电无关"),
            account.replace("上海", ""),
        ),
        (primary.replace("上海", ""), denied.clone()),
    ] {
        fs::write(tmp.path().join("test.md"), owner_text).unwrap();
        fs::write(tmp.path().join("extra.md"), report_text).unwrap();
        v.rebuild().unwrap();
        v.verify_organizer_history([&owner, &report].into_iter())
            .unwrap();
        v.sync_all().unwrap();
        assert!(hops(&v).is_empty());
        assert!(v.needs_organizer_history().unwrap());
    }
    for text in [
        format!("{account}\n"),
        account.replace("保险丝熔断", "**保险丝熔断**"),
    ] {
        fs::write(tmp.path().join("test.md"), primary).unwrap();
        fs::write(tmp.path().join("extra.md"), text).unwrap();
        v.rebuild().unwrap();
        v.verify_organizer_history([&owner, &report].into_iter())
            .unwrap();
        assert!(!v.needs_organizer_history().unwrap());
        v.save_source_document(PATH, "已归档。", None, "editor-cm6")
            .unwrap();
        assert_eq!(hops(&v).len(), 1);
    }
    fs::write(tmp.path().join("test.md"), primary).unwrap();
    for (text, active) in [
        (denied.as_str(), false),
        (&denied.replace("上海", ""), true),
        (&account.replace("上海", ""), true),
    ] {
        fs::write(tmp.path().join("extra.md"), text).unwrap();
        v.rebuild().unwrap();
        v.verify_organizer_history([&owner, &report].into_iter())
            .unwrap();
        assert_eq!(
            hops(&v).len(),
            usize::from(active),
            "before migration: {text}"
        );
    }
    fs::write(tmp.path().join("extra.md"), account).unwrap();
    v.rebuild().unwrap();
    v.verify_organizer_history([&owner, &report].into_iter())
        .unwrap();
    assert!(!v.needs_organizer_history().unwrap());
    for (text, active) in [
        (denied.as_str(), false),
        (&denied.replace("上海", ""), true),
        (account, true),
    ] {
        v.save_source_document(extra, text, None, "editor-cm6")
            .unwrap();
        assert_eq!(hops(&v).len(), usize::from(active), "{text}");
    }
    v.save_source_document(PATH, "已归档。", None, "editor-cm6")
        .unwrap();
    assert_eq!(hops(&v).len(), 1);
    v.save_source_document(extra, &account.replace("上海", ""), None, "editor-cm6")
        .unwrap();
    assert!(hops(&v).is_empty());
}
