use std::fs;
use std::time::Instant;

use keystave_core::{
    fixtures, BranchWhatIfRequest, CaseMetaPatch, InvalidateRequest, RecallRequest,
    UpsertCaseRequest, UpsertNodeInput,
};
use tempfile::TempDir;

// This gate measures single-file latency. The other fixtures can run together,
// but their journal flushes and WAL checkpoints must not overlap the benchmark.
// Concurrent writers are exercised independently in write_atomicity.rs.
static FIXTURE_IO: std::sync::RwLock<()> = std::sync::RwLock::new(());

#[test]
fn test_m1_exit_gate_1_round_trip_and_byte_exact_undo() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = fixtures::init_with_w_partnership_sample(tmp.path()).unwrap();

    let case_path = tmp.path().join(".keystave/cases/2025-w-partnership.md");
    let original_bytes = fs::read(&case_path).unwrap();

    // Upsert a new follow-up node into 2025-w-partnership.md
    let upsert_req = UpsertCaseRequest {
        case_id: "2025-w-partnership".to_string(),
        case_meta: None,
        branch_id: "main".to_string(),
        section_heading: Some("2026-07 决策与经验沉淀".to_string()),
        nodes: vec![UpsertNodeInput {
            id: "o-501".to_string(),
            kind: "outcome".to_string(),
            maturity: None,
            event_time: Some("2026-07-05".to_string()),
            entities: vec!["W女士".to_string()],
            is_folded: Some(false),
            recorded_at: None,
            invalidated_at: None,
            content: "止损后节省了约 3 个月全职研发投入，未产生任何知识产权纠纷".to_string(),
            causes: vec!["#d-401".to_string()],
            supports: vec![],
            depends_on: vec![],
            links: vec!["#prin-001".to_string()],
            falsifies: vec![],
            supersedes: vec![],
            sources: vec![],
        }],
        ..Default::default()
    };

    let res = vault.upsert(&upsert_req, "mcp").unwrap();
    assert_eq!(res.upserted_node_ids, vec!["o-501"]);

    let modified_str = fs::read_to_string(&case_path).unwrap();
    assert!(modified_str.contains("- [outcome] #o-501 @2026-07-05 @W女士"));
    assert!(modified_str.contains("  - <- causes: #d-401"));
    assert!(modified_str.contains("  - -> links: #prin-001"));

    // Now execute Undo and verify 100% byte-for-byte identity with original file
    let undo_res = vault.undo().unwrap();
    assert_eq!(undo_res.case_id, "2025-w-partnership");

    let restored_bytes = fs::read(&case_path).unwrap();
    assert_eq!(
        original_bytes, restored_bytes,
        "Restored file after `ks undo` must be 100% byte-for-byte identical to original"
    );
}

#[test]
fn test_m1_exit_gate_2_sync_and_1000_node_recall_performance() {
    let _guard = FIXTURE_IO.write().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = fixtures::init_with_w_partnership_sample(tmp.path()).unwrap();

    // 1. Measure single-case incremental sync (<5ms requirement; best of 3 genuine edits to avoid
    // single-quantum OS scheduler preemption under parallel test execution)
    let case_path = tmp.path().join(".keystave/cases/2025-w-partnership.md");
    let orig = fs::read_to_string(&case_path).unwrap();
    let mut sync_elapsed = std::time::Duration::MAX;
    for attempt in 1..=3 {
        let touched = format!("{orig}{}", "\n".repeat(attempt));
        fs::write(&case_path, touched).unwrap();
        let sync_start = Instant::now();
        let updated = vault.sync_file(&case_path).unwrap();
        sync_elapsed = sync_elapsed.min(sync_start.elapsed());
        assert!(updated);
    }
    assert!(
        sync_elapsed.as_micros() < 5_000,
        "Single-case incremental sync took {}us (expected < 5000us / 5ms)",
        sync_elapsed.as_micros()
    );

    // 2. Populate 1,000 nodes across 20 cases (50 nodes per case) and benchmark recall (<3ms requirement)
    for c_idx in 0..20 {
        let case_id = format!("2026-bench-case-{c_idx:02}");
        let mut nodes = Vec::with_capacity(50);
        for n_idx in 0..50 {
            let global_id = c_idx * 50 + n_idx;
            let node_id = format!("bn-{global_id:04}");
            let entity = if global_id == 42 || global_id == 43 {
                "老张".to_string()
            } else {
                format!("Actor-{}", global_id % 25)
            };
            let causes = if n_idx > 0 {
                vec![format!("#bn-{:04}", global_id - 1)]
            } else {
                vec![]
            };
            nodes.push(UpsertNodeInput {
                id: node_id,
                kind: if n_idx % 4 == 0 {
                    "fact".to_string()
                } else {
                    "note".to_string()
                },
                maturity: None,
                event_time: Some(format!("2026-08-{:02}", (n_idx % 28) + 1)),
                entities: vec![entity],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: if global_id == 42 {
                    "老张提议口头合伙开发跨境AI硬件，暂不签书面合同".to_string()
                } else {
                    format!("常规业务进展记录条目 #{global_id}")
                },
                causes,
                supports: vec![],
                depends_on: vec![],
                links: vec![],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec![],
            });
        }

        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id,
                    case_meta: Some(CaseMetaPatch {
                        title: Some(format!("Benchmark Case {c_idx}")),
                        track: Some("Track-Bench".to_string()),
                        tags: Some(if c_idx == 0 {
                            vec!["partnership".to_string(), "equity".to_string()]
                        } else {
                            vec!["routine".to_string()]
                        }),
                        status: Some("active".to_string()),
                        summary: Some("Benchmark summary".to_string()),
                    }),
                    branch_id: "main".to_string(),
                    section_heading: Some("Bench Section".to_string()),
                    nodes,
                    ..Default::default()
                },
                "cli",
            )
            .unwrap();
    }

    let overview = vault.overview().unwrap();
    assert!(overview.active_nodes >= 1000);

    // Benchmark keystave_recall (FTS5 + @entity filter + 2-hop graph expansion + principle matching)
    let recall_req = RecallRequest {
        query: Some("跨境AI硬件".to_string()),
        entities: vec!["老张".to_string()],
        case_ids: vec![],
        tags: vec!["partnership".to_string()],
        classes: vec![],
        maturity: vec![],
        as_of_time: None,
        hop_depth: 2,
        include_principles: true,
        branch_id: "main".to_string(),
        include_folded: false,
        ..Default::default()
    };
    let mut recall_elapsed = std::time::Duration::MAX;
    let mut recall_res = vault.recall(&recall_req).unwrap();
    for _ in 0..3 {
        let recall_start = Instant::now();
        recall_res = vault.recall(&recall_req).unwrap();
        recall_elapsed = recall_elapsed.min(recall_start.elapsed());
    }

    assert!(!recall_res.matched_principles.is_empty());
    assert!(recall_res.entity_trajectories.contains_key("老张"));
    assert_eq!(recall_res.entity_trajectories["老张"].len(), 2);
    println!(
        "[M1 Benchmark] single-case incremental sync = {}us (<5000us), 1000-node recall = {}us (<3000us)",
        sync_elapsed.as_micros(),
        recall_elapsed.as_micros()
    );
    assert!(
        recall_elapsed.as_micros() < 3_000,
        "1,000-node recall took {}us (expected < 3000us / 3ms)",
        recall_elapsed.as_micros()
    );
}

#[test]
fn test_m1_exit_gate_3_rebuild_idempotency() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = fixtures::init_with_w_partnership_sample(tmp.path()).unwrap();

    let hash_before = vault.snapshot_hash().unwrap();
    let stats_1 = vault.rebuild().unwrap();
    let stats_2 = vault.rebuild().unwrap();

    assert_eq!(hash_before, stats_1.snapshot_hash);
    assert_eq!(
        stats_1.snapshot_hash, stats_2.snapshot_hash,
        "Two consecutive `ks rebuild` runs must produce 100% identical SQLite table snapshot hashes"
    );
}

#[test]
fn test_bitemporal_invalidation_cascade_and_time_travel_scrubber() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = fixtures::init_with_w_partnership_sample(tmp.path()).unwrap();

    // Create a case where hypothesis #h-01 @2026-06-20 leads to decision #d-01 @2026-06-21
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-zhang-venture".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("老张注资合作推演".to_string()),
                    track: Some("Track-A".to_string()),
                    tags: Some(vec!["partnership".to_string()]),
                    status: Some("active".to_string()),
                    summary: Some("老张口头注资承诺与后续变动".to_string()),
                }),
                branch_id: "main".to_string(),
                section_heading: Some("2026-06 接洽与决策".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "h-01".to_string(),
                        kind: "note".to_string(),
                        maturity: None,
                        event_time: Some("2026-06-20".to_string()),
                        entities: vec!["老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-20".to_string()),
                        invalidated_at: None,
                        content: "老张承诺下周注资50万，资金链充裕".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "d-01".to_string(),
                        kind: "decision".to_string(),
                        maturity: None,
                        event_time: Some("2026-06-21".to_string()),
                        entities: vec!["老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-21".to_string()),
                        invalidated_at: None,
                        content: "停掉B渠道现金流业务，全员转向新项目".to_string(),
                        causes: vec!["#h-01".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "f-02".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: Some("2026-06-26".to_string()),
                        entities: vec!["老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-26".to_string()),
                        invalidated_at: None,
                        content: "老张失联放鸽子，注资未到账".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                ],
                ..Default::default()
            },
            "mcp",
        )
        .unwrap();

    // Now invalidate #h-01 on 2026-06-26 via #f-02
    let inv_res = vault
        .invalidate(
            &InvalidateRequest {
                case_id: "2026-zhang-venture".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#h-01".to_string(),
                falsified_by_node_id: Some("#f-02".to_string()),
                invalidated_at: Some("2026-06-26".to_string()),
            },
            "mcp",
        )
        .unwrap();

    assert_eq!(inv_res.target_node_id, "h-01");
    assert_eq!(inv_res.stale_downstream_nodes, vec!["d-01"]);

    // Verify Markdown file was updated with `(falsified @2026-06-26)`, `(stale)`, and `- ! falsifies: #h-01`
    let md_raw =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-zhang-venture.md")).unwrap();
    assert!(md_raw.contains("falsified @2026-06-26"));
    assert!(md_raw.contains("(stale)"));
    assert!(md_raw.contains("- ! falsifies: #h-01"));

    // Query with Time-Travel Scrubber `as_of_time = "2026-06-22"`:
    // Both #h-01 and #d-01 must be 'active', and #f-02 (from 06-26) is not yet visible!
    let past_snapshot = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-zhang-venture".to_string()],
            as_of_time: Some("2026-06-22".to_string()),
            ..Default::default()
        })
        .unwrap();

    let h01_past = past_snapshot.nodes.iter().find(|n| n.id == "h-01").unwrap();
    let d01_past = past_snapshot.nodes.iter().find(|n| n.id == "d-01").unwrap();
    assert_eq!(h01_past.status, "active");
    assert_eq!(d01_past.status, "active");
    assert!(past_snapshot.nodes.iter().all(|n| n.id != "f-02"));

    // Query at current time: #h-01 is 'falsified' and #d-01 is 'stale'
    let now_snapshot = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-zhang-venture".to_string()],
            as_of_time: None,
            ..Default::default()
        })
        .unwrap();

    let h01_now = now_snapshot.nodes.iter().find(|n| n.id == "h-01").unwrap();
    let d01_now = now_snapshot.nodes.iter().find(|n| n.id == "d-01").unwrap();
    assert_eq!(h01_now.status, "falsified");
    assert_eq!(d01_now.status, "stale");

    // Also test what-if branch isolation (`what-if/keep-channel-b`)
    let branch_res = vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/keep-channel-b".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#h-01".to_string(),
            case_id: "2026-zhang-venture".to_string(),
            title: "保留B渠道并行观察".to_string(),
            hypothesis: "在注资未到账前绝不砍掉现金流业务".to_string(),
            nodes: vec![UpsertNodeInput {
                id: "d-alt-01".to_string(),
                kind: "decision".to_string(),
                maturity: None,
                event_time: Some("2026-06-21".to_string()),
                entities: vec!["老张".to_string()],
                is_folded: Some(false),
                recorded_at: Some("2026-06-21".to_string()),
                invalidated_at: None,
                content: "继续保留B渠道，要求老张先签署书面投资协议".to_string(),
                causes: vec!["#h-01".to_string()],
                supports: vec![],
                depends_on: vec![],
                links: vec!["#prin-001".to_string()],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec![],
            }],
        })
        .unwrap();

    assert_eq!(branch_res.branch_id, "what-if/keep-channel-b");
    let md_after_branch =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-zhang-venture.md")).unwrap();
    assert_eq!(
        md_raw, md_after_branch,
        "`what-if/*` branch must never pollute main `.md` files"
    );
}

#[test]
fn test_sources_provenance_round_trip_and_extract() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = fixtures::init_with_w_partnership_sample(tmp.path()).unwrap();

    // Verify sample source file was created directly in the project root
    assert!(tmp.path().join("2026-06-17-w-meeting.md").exists());

    // Distill an excerpt from `sources/2026-06-17-w-meeting.md` into `cases/2025-w-partnership.md`
    let extracted = vault
        .extract_source_into_case(
            "2025-w-partnership",
            Some("从来源手稿提炼".to_string()),
            "@2026-06-28 @W女士 补充核实：对方此前关联公司已有两起股权冻结；决定永久列入黑名单",
            "sources/2026-06-17-w-meeting.md#L12-L15 \"6月17日晚间语音通话随记\"",
            "2026-06-28",
            "source-distiller",
        )
        .unwrap();
    assert!(!extracted.upserted_node_ids.is_empty());

    let case_md =
        fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md")).unwrap();
    assert!(
        case_md.contains(
            "  - @source: sources/2026-06-17-w-meeting.md#L12-L15 \"6月17日晚间语音通话随记\""
        ),
        "Case markdown must include indented `- @source:` citation line"
    );

    let scene = vault.compute_layout(false, false).unwrap();
    let cited_node = scene
        .nodes
        .iter()
        .find(|n| n.node_id == extracted.upserted_node_ids[0])
        .expect("extracted node in scene");
    assert_eq!(
        cited_node.sources,
        vec!["sources/2026-06-17-w-meeting.md#L12-L15 \"6月17日晚间语音通话随记\""]
    );
}
