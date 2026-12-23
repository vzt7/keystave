use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::RwLock;
use std::thread;
use std::time::Instant;

use keystave_core::{
    BranchWhatIfRequest, CaseMetaPatch, InvalidateRequest, ModeSchema, NodeClass, NodeMaturity,
    RecallRequest, RouterSection, StructurerRouter, StructuringContext, UpsertCaseRequest,
    UpsertNodeInput, Vault,
};
use serde_json::json;
use tempfile::TempDir;

// Other fixtures may run together, but keep their writes out of the layout timing window.
static FIXTURE_IO: RwLock<()> = RwLock::new(());

#[test]
fn test_m2_exit_gate_1_500_node_3d_layout_determinism_and_zero_overlap() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init(tmp.path()).unwrap();

    // Create 4 tracks, each with 80 nodes on 'main' (320 nodes), plus 2 'what-if/*' branches (each cloning 80 + 15 new = 190 nodes, total ~515 nodes)
    let tracks = ["Track-Alpha", "Track-Beta", "Track-Gamma", "Track-Delta"];
    for (t_i, track) in tracks.iter().enumerate() {
        let case_id = format!("2026-layout-case-{t_i}");
        let mut nodes = Vec::with_capacity(80);
        for n_i in 0..80 {
            let id = format!("ln-{t_i}-{n_i:03}");
            // Intentionally put multiple nodes into the exact same date bucket to test same-track same-timeslice collision avoidance!
            let day = (n_i / 3) % 28 + 1;
            let kind = match n_i % 4 {
                0 => "fact",
                1 => "note",
                2 => "decision",
                _ => "outcome",
            };
            let causes = if n_i > 0 {
                vec![format!("#ln-{t_i}-{:03}", n_i - 1)]
            } else {
                vec![]
            };
            nodes.push(UpsertNodeInput {
                id,
                kind: kind.to_string(),
                maturity: None,
                event_time: Some(format!("2026-09-{day:02}")),
                entities: vec![format!("Actor-{}", n_i % 8)],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: format!("Node {n_i} on {track}"),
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
                        title: Some(format!("Layout Case {t_i}")),
                        track: Some(track.to_string()),
                        tags: Some(vec!["layout".to_string()]),
                        status: Some("active".to_string()),
                        summary: None,
                    }),
                    branch_id: "main".to_string(),
                    section_heading: Some("Main Sequence".to_string()),
                    nodes,
                    ..Default::default()
                },
                "cli",
            )
            .unwrap();
    }

    // Create 2 what-if branches
    for b_i in 0..2 {
        let mut b_nodes = Vec::new();
        for k in 0..15 {
            b_nodes.push(UpsertNodeInput {
                id: format!("wi-{b_i}-{k:02}"),
                kind: "decision".to_string(),
                maturity: None,
                event_time: Some(format!("2026-09-{:02}", (k % 10) + 1)),
                entities: vec!["Actor-0".to_string()],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: format!("Counterfactual node {k} on branch {b_i}"),
                causes: vec!["#ln-0-005".to_string()],
                supports: vec![],
                depends_on: vec![],
                links: vec![],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec![],
            });
        }
        vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: format!("what-if/sim-{b_i}"),
                parent_branch_id: "main".to_string(),
                pivot_node_id: "#ln-0-005".to_string(),
                case_id: "2026-layout-case-0".to_string(),
                title: format!("Simulation {b_i}"),
                hypothesis: "Counterfactual branch".to_string(),
                nodes: b_nodes,
            })
            .unwrap();
    }

    // Time each complete Vault call, excluding destruction of the previous scene.
    let scene_1 = vault.compute_layout(true, true).unwrap();
    let exclusive = FIXTURE_IO.write().unwrap();
    let mut elapsed_us = u128::MAX;
    let mut scene_2 = vault.compute_layout(true, false).unwrap();
    for _ in 0..10 {
        let layout_start = Instant::now();
        let next = vault.compute_layout(true, false).unwrap();
        elapsed_us = elapsed_us.min(layout_start.elapsed().as_micros());
        scene_2 = next;
    }
    drop(exclusive);

    println!(
        "[M2 Benchmark] {} nodes across 4 tracks & 2 what-if branches laid out in {}us (<3000us)",
        scene_1.nodes.len(),
        elapsed_us
    );

    assert!(
        scene_1.nodes.len() >= 500,
        "Expected >= 500 visible nodes, got {}",
        scene_1.nodes.len()
    );
    assert!(
        elapsed_us < 3_000,
        "3D layout engine took {}us (expected < 3000us / 3ms)",
        elapsed_us
    );

    // Verify 100% determinism across runs
    assert_eq!(scene_1.nodes.len(), scene_2.nodes.len());
    for (n1, n2) in scene_1.nodes.iter().zip(scene_2.nodes.iter()) {
        assert_eq!(n1.node_id, n2.node_id);
        assert_eq!(n1.pos_2d, n2.pos_2d);
        assert_eq!(n1.pos_2_5d, n2.pos_2_5d);
        assert_eq!(n1.pos_3d, n2.pos_3d);
        assert_eq!(n1.pos_2d.z, 0.0, "2D Blueprint mode must have Z = 0.0");
    }

    // Verify zero spatial overlap for nodes within the same branch across 2D, 2.5D, and 3D!
    let main_nodes: Vec<_> = scene_1
        .nodes
        .iter()
        .filter(|n| n.branch_id == "main")
        .collect();
    for i in 0..main_nodes.len() {
        for j in (i + 1)..main_nodes.len() {
            let a = main_nodes[i];
            let b = main_nodes[j];
            assert!(
                a.pos_2d.distance_squared(&b.pos_2d) > 0.01,
                "2D overlap between {} and {}",
                a.node_id,
                b.node_id
            );
            assert!(
                a.pos_2_5d.distance_squared(&b.pos_2_5d) > 0.01,
                "2.5D overlap between {} and {}",
                a.node_id,
                b.node_id
            );
            assert!(
                a.pos_3d.distance_squared(&b.pos_3d) > 0.01,
                "3D overlap between {} and {}",
                a.node_id,
                b.node_id
            );
        }
    }

    // Verify Cubic Bézier curves and @Entity thread ribbons were generated
    assert!(!scene_1.edges.is_empty());
    assert!(scene_1.entity_ribbons.contains_key("Actor-0"));
    assert!(!scene_1.entity_ribbons["Actor-0"].segments_3d.is_empty());
}

#[test]
fn test_m2_exit_gate_2_bitemporal_cascade_and_what_if_promote() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init(tmp.path()).unwrap();

    // Record hypothesis A on 2026-06-20 and derive decision B on 2026-06-20
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-m2-bitemporal".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("M2 Bi-Temporal Verification".to_string()),
                    track: Some("Track-Main".to_string()),
                    tags: Some(vec!["partnership".to_string()]),
                    status: Some("active".to_string()),
                    summary: None,
                }),
                branch_id: "main".to_string(),
                section_heading: Some("Phase 1".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "A".to_string(),
                        kind: "note".to_string(),
                        maturity: None,
                        event_time: Some("2026-06-20".to_string()),
                        entities: vec!["老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-20".to_string()),
                        invalidated_at: None,
                        content: "假说A：老张会在月底前完成打款".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "B".to_string(),
                        kind: "decision".to_string(),
                        maturity: None,
                        event_time: Some("2026-06-20".to_string()),
                        entities: vec!["老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-20".to_string()),
                        invalidated_at: None,
                        content: "决策B：基于假说A提前采购服务器".to_string(),
                        causes: vec!["#A".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "C".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: Some("2026-06-26".to_string()),
                        entities: vec!["老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-26".to_string()),
                        invalidated_at: None,
                        content: "新事实C：老张资金链冻结，明确无法打款".to_string(),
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

    // On 2026-06-26, C falsifies A (which cascades B -> stale)
    let inv = vault
        .invalidate(
            &InvalidateRequest {
                case_id: "2026-m2-bitemporal".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#A".to_string(),
                falsified_by_node_id: Some("#C".to_string()),
                invalidated_at: Some("2026-06-26".to_string()),
            },
            "mcp",
        )
        .unwrap();
    assert_eq!(inv.stale_downstream_nodes, vec!["B"]);

    // Query as_of_time = '2026-06-22': both A and B are 'active'
    let snap_0622 = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-m2-bitemporal".to_string()],
            as_of_time: Some("2026-06-22".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        snap_0622.nodes.iter().find(|n| n.id == "A").unwrap().status,
        "active"
    );
    assert_eq!(
        snap_0622.nodes.iter().find(|n| n.id == "B").unwrap().status,
        "active"
    );

    // Query current time: A is 'falsified' and B is 'stale'
    let snap_now = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-m2-bitemporal".to_string()],
            as_of_time: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        snap_now.nodes.iter().find(|n| n.id == "A").unwrap().status,
        "falsified"
    );
    assert_eq!(
        snap_now.nodes.iter().find(|n| n.id == "B").unwrap().status,
        "stale"
    );

    // Create a what-if branch and Promote it to main `.md`
    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/cancel-server-order".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#C".to_string(),
            case_id: "2026-m2-bitemporal".to_string(),
            title: "退订服务器止损方案".to_string(),
            hypothesis: "在24小时内联系供应商退订可全额退款".to_string(),
            nodes: vec![UpsertNodeInput {
                id: "D-stop-loss".to_string(),
                kind: "decision".to_string(),
                maturity: None,
                event_time: Some("2026-06-26".to_string()),
                entities: vec!["老张".to_string()],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: "立即联系供应商取消服务器采购订单，挽回全部预付款".to_string(),
                causes: vec!["#C".to_string()],
                supports: vec![],
                depends_on: vec![],
                links: vec!["#prin-001".to_string()],
                falsifies: vec![],
                supersedes: vec!["#B".to_string()],
                sources: vec![],
            }],
        })
        .unwrap();

    let md_before_promote =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();

    let promoted = vault
        .promote_what_if_branch(
            "what-if/cancel-server-order",
            "2026-m2-bitemporal",
            "what-if:promote",
        )
        .unwrap();
    assert_eq!(promoted.upserted_node_ids, vec!["D-stop-loss"]);

    let md_after_promote =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();
    assert!(md_after_promote.contains("- [decision] #D-stop-loss @2026-06-26 @老张"));
    assert!(md_after_promote.contains("  - ! supersedes: #B"));
    assert!(
        !vault
            .overview()
            .unwrap()
            .branches
            .contains(&"what-if/cancel-server-order".to_string()),
        "Promoted what-if branch is removed from sandbox after merge"
    );

    // Undo the Promote mutation: reverts mainline `.md` AND restores the `what-if/cancel-server-order` branch
    vault.undo_mutation(Some(&promoted.mutation_id)).unwrap();
    let md_after_undo_promote =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();
    assert_eq!(md_after_undo_promote, md_before_promote);
    assert!(
        vault
            .overview()
            .unwrap()
            .branches
            .contains(&"what-if/cancel-server-order".to_string()),
        "Undo of promote restores the what-if branch in SQLite"
    );
    let recalled_restored = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-m2-bitemporal".to_string()],
            branch_id: "what-if/cancel-server-order".to_string(),
            ..Default::default()
        })
        .unwrap();
    assert!(
        recalled_restored
            .nodes
            .iter()
            .any(|n| n.id == "D-stop-loss" && n.branch_id == "what-if/cancel-server-order"),
        "Restored what-if branch retains counterfactual node D-stop-loss"
    );

    // Discard the what-if branch: records an undoable `what-if:discard` mutation without modifying mainline `.md`
    vault
        .discard_what_if_branch("what-if/cancel-server-order")
        .unwrap();
    let ov_after_discard = vault.overview().unwrap();
    let discard_mut = &ov_after_discard.recent_mutations[0];
    assert_eq!(discard_mut.source_channel, "what-if:discard");
    let md_after_discard =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();
    assert_eq!(md_after_discard, md_before_promote);
    assert!(
        !ov_after_discard
            .branches
            .contains(&"what-if/cancel-server-order".to_string()),
        "Discarded what-if branch is removed from SQLite"
    );

    // Undo the Discard mutation: restores `what-if/cancel-server-order` without touching mainline `.md`
    vault.undo_mutation(Some(&discard_mut.mutation_id)).unwrap();
    let md_after_undo_discard =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();
    assert_eq!(md_after_undo_discard, md_before_promote);
    assert!(
        vault
            .overview()
            .unwrap()
            .branches
            .contains(&"what-if/cancel-server-order".to_string()),
        "Undo of discard restores the what-if branch in SQLite"
    );

    // Re-validate stale node B on main: B becomes 'active' (`(revalidated @2026-06-27)`),
    // `undo()` restores the prior `(stale)` Markdown byte-for-byte, and re-validating + `rebuild()`
    // preserves `active` status from `.md` alone.
    let rev = vault
        .revalidate(
            &keystave_core::RevalidateRequest {
                case_id: "2026-m2-bitemporal".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#B".to_string(),
                revalidated_at: Some("2026-06-27".to_string()),
            },
            "hud-inspect",
        )
        .unwrap();
    assert_eq!(rev.target_node_id, "B");
    assert_eq!(rev.revalidated_at, "2026-06-27");
    let md_after_revalidate =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();
    assert!(md_after_revalidate.contains("revalidated @2026-06-27"));
    assert!(!md_after_revalidate.contains("(stale)"));

    vault.undo().unwrap();
    let md_after_undo_revalidate =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-m2-bitemporal.md")).unwrap();
    assert_eq!(md_after_undo_revalidate, md_before_promote);
    let snap_after_undo_revalidate = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-m2-bitemporal".to_string()],
            as_of_time: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        snap_after_undo_revalidate
            .nodes
            .iter()
            .find(|n| n.id == "B")
            .unwrap()
            .status,
        "stale",
        "Undo of revalidation restores B to stale"
    );

    vault
        .revalidate(
            &keystave_core::RevalidateRequest {
                case_id: "2026-m2-bitemporal".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#B".to_string(),
                revalidated_at: Some("2026-06-27".to_string()),
            },
            "hud-inspect",
        )
        .unwrap();
    vault.rebuild().unwrap();
    let snap_after_rebuild = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-m2-bitemporal".to_string()],
            as_of_time: None,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        snap_after_rebuild
            .nodes
            .iter()
            .find(|n| n.id == "B")
            .unwrap()
            .status,
        "active",
        "Revalidated node B remains active across full SQLite rebuild"
    );
}

#[test]
fn test_m2_exit_gate_3_offline_ollama_and_three_builtin_modes() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init(tmp.path()).unwrap();

    // 1. Verify built-in Mode Schemas (`decision_os`, `research_inquiry`, `knowledge_inquiry`, `narrative_engine`, `adr_architect`)
    let m_decision = ModeSchema::load_from_vault(tmp.path(), "decision_os").unwrap();
    let m_research = ModeSchema::load_from_vault(tmp.path(), "research_inquiry").unwrap();
    let m_inquiry = ModeSchema::load_from_vault(tmp.path(), "knowledge_inquiry").unwrap();
    let m_narrative = ModeSchema::load_from_vault(tmp.path(), "narrative_engine").unwrap();
    let m_adr = ModeSchema::load_from_vault(tmp.path(), "adr_architect").unwrap();

    assert_eq!(m_decision.resolve_kind("fact").class, NodeClass::Evidence);
    assert_eq!(m_decision.resolve_kind("经历").class, NodeClass::Evidence);
    assert_eq!(m_decision.resolve_kind("觉察").class, NodeClass::Claim);
    assert_eq!(
        (
            m_decision.resolve_kind("闪念").class,
            m_decision.resolve_kind("闪念").maturity_default
        ),
        (NodeClass::Claim, NodeMaturity::Draft)
    );
    assert_eq!(m_decision.resolve_kind("抉择").class, NodeClass::Decision);
    assert_eq!(m_decision.resolve_kind("心法").class, NodeClass::Principle);
    assert_eq!(
        m_decision.resolve_kind("idea").maturity_default,
        NodeMaturity::Draft
    );

    assert_eq!(m_research.resolve_kind("线索").class, NodeClass::Evidence);
    assert_eq!(m_research.resolve_kind("推论").class, NodeClass::Claim);
    assert_eq!(m_research.resolve_kind("疑点").class, NodeClass::Question);
    assert_eq!(m_research.resolve_kind("定论").class, NodeClass::Decision);
    assert_eq!(m_research.resolve_kind("模型").class, NodeClass::Principle);

    assert_eq!(m_inquiry.resolve_kind("摘录").class, NodeClass::Evidence);
    assert_eq!(m_inquiry.resolve_kind("思辨").class, NodeClass::Claim);
    assert_eq!(m_inquiry.resolve_kind("存疑").class, NodeClass::Question);
    assert_eq!(m_inquiry.resolve_kind("新解").class, NodeClass::Decision);
    assert_eq!(m_inquiry.resolve_kind("通识").class, NodeClass::Principle);

    assert_eq!(m_narrative.resolve_kind("canon").class, NodeClass::Evidence);
    assert_eq!(m_narrative.resolve_kind("设定").class, NodeClass::Evidence);
    assert_eq!(m_narrative.resolve_kind("伏笔").class, NodeClass::Claim);
    assert_eq!(m_narrative.resolve_kind("脑洞").class, NodeClass::Option);
    assert_eq!(
        m_narrative.resolve_kind("人物抉择").class,
        NodeClass::Decision
    );
    assert_eq!(m_narrative.resolve_kind("名场面").class, NodeClass::Outcome);
    assert_eq!(m_narrative.resolve_kind("法则").class, NodeClass::Principle);
    assert_eq!(m_narrative.resolve_kind("draft").class, NodeClass::Option);
    assert_eq!(m_narrative.resolve_kind("scene").class, NodeClass::Outcome);

    assert_eq!(m_adr.resolve_kind("incident").class, NodeClass::Evidence);
    assert_eq!(m_adr.resolve_kind("现象").class, NodeClass::Evidence);
    assert_eq!(m_adr.resolve_kind("hypothesis").class, NodeClass::Claim);
    assert_eq!(m_adr.resolve_kind("根因").class, NodeClass::Claim);
    assert_eq!(m_adr.resolve_kind("workaround").class, NodeClass::Option);
    assert_eq!(m_adr.resolve_kind("排查").class, NodeClass::Question);
    assert_eq!(m_adr.resolve_kind("决议").class, NodeClass::Decision);
    assert_eq!(m_adr.resolve_kind("规范").class, NodeClass::Principle);

    // 2. Test local Ollama HTTP endpoint (spinning up a local mock Ollama server on 127.0.0.1)
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();

    let server_handle = thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);

            let structured_json = json!({
                "case_id": "2026-ollama-local",
                "section_heading": "2026-10 本地Ollama自动归档",
                "nodes": [
                    {
                        "id": "f-ollama-01",
                        "kind": "fact",
                        "event_time": "2026-10-15",
                        "entities": ["老张"],
                        "content": "老张口头提出技术入股合作"
                    },
                    {
                        "id": "d-ollama-02",
                        "kind": "decision",
                        "event_time": "2026-10-15",
                        "entities": ["老张"],
                        "content": "要求先签署书面合伙协议，留出48小时冷却期",
                        "causes": ["#f-ollama-01"],
                        "links": ["#prin-001", "#prin-002"]
                    }
                ]
            });

            let ollama_body = json!({
                "id": "chatcmpl-local-ollama",
                "object": "chat.completion",
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": structured_json.to_string()
                        }
                    }
                ]
            })
            .to_string();

            let http_resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                ollama_body.len(),
                ollama_body
            );
            let _ = stream.write_all(http_resp.as_bytes());
            let _ = stream.flush();
        }
    });

    let router = StructurerRouter::new(RouterSection {
        enabled: true,
        provider: "ollama".to_string(),
        model: "qwen2.5:14b".to_string(),
        models: vec!["qwen2.5:14b".to_string()],
        base_url: format!("http://{addr}/v1"),
        api_key: String::new(),
        api_key_env: String::new(),
        override_global: false,
    });

    let recall_ctx = vault
        .recall(&RecallRequest {
            query: Some("合伙 协议".to_string()),
            include_principles: true,
            ..Default::default()
        })
        .unwrap();

    let upsert_req = router
        .structure_natural_language(
            &StructuringContext {
                case_id: "2026-ollama-local".to_string(),
                section_heading: Some("2026-10 本地Ollama自动归档".to_string()),
                raw_text: "今天 @老张 口头提出技术入股合作；我决定要求先签署书面合伙协议。"
                    .to_string(),
            },
            &m_decision,
            Some(&recall_ctx),
            "2026-10-15",
        )
        .unwrap();

    server_handle.join().unwrap();

    let saved = vault.upsert(&upsert_req, "gui_cmd_k").unwrap();
    assert_eq!(saved.upserted_node_ids, vec!["f-ollama-01", "d-ollama-02"]);

    // 3. Also test 100% offline deterministic fallback when no local daemon is running
    let offline_res = vault
        .submit_natural_language_dump(
            "2026-offline-dump",
            Some("2026-10 断网随手记".to_string()),
            "@2026-10-15 @老张 提出下周联合路演。我觉得他准备还不充分。决定先看他的BP草稿再拍板。",
            "2026-10-15",
            "gui_cmd_k",
        )
        .unwrap();
    assert_eq!(offline_res.upserted_node_ids.len(), 3);

    let offline_md =
        fs::read_to_string(tmp.path().join(".keystave/cases/2026-offline-dump.md")).unwrap();
    // The capture is about 2026-10-15 but written today, so each new node also carries today's
    // transaction time (PIT-35).
    let recorded = format!("recorded @{}", keystave_core::local_today());
    assert!(
        offline_md.contains("#f-auto-01 @2026-10-15 @老张") && offline_md.contains(&recorded),
        "expected f-auto-01 with recorded date:\n{offline_md}"
    );
    assert!(
        offline_md.contains("#c-auto-02 @2026-10-15 @老张") && offline_md.contains(&recorded),
        "expected c-auto-02 with recorded date:\n{offline_md}"
    );
    assert!(
        offline_md.contains("#d-auto-03 @2026-10-15 @老张") && offline_md.contains(&recorded),
        "expected d-auto-03 with recorded date:\n{offline_md}"
    );
}

#[test]
fn test_what_if_invalidation_persists_in_markdown_and_survives_rebuild() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init(tmp.path()).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "wi-inv-case".to_string(),
                case_meta: None,
                section_heading: Some("Baseline".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "a".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: Some("2026-10-01".to_string()),
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: Some("2026-10-01".to_string()),
                        invalidated_at: None,
                        content: "Core assumption holds".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "b".to_string(),
                        kind: "decision".to_string(),
                        maturity: None,
                        event_time: Some("2026-10-02".to_string()),
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: Some("2026-10-02".to_string()),
                        invalidated_at: None,
                        content: "Proceed with rollout".to_string(),
                        causes: vec!["#a".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "c".to_string(),
                        kind: "outcome".to_string(),
                        maturity: None,
                        event_time: Some("2026-10-03".to_string()),
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: Some("2026-10-03".to_string()),
                        invalidated_at: None,
                        content: "Target SLA met".to_string(),
                        causes: vec!["#b".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                ],
                promote_node_ids: vec![],
                principles_file: None,
                principles: vec![],
                branch_id: "main".to_string(),
                allow_replace_edges: false,
            },
            "test",
        )
        .unwrap();

    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/stress-a".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#a".to_string(),
            case_id: "wi-inv-case".to_string(),
            title: "Stress Test A".to_string(),
            hypothesis: "What if assumption A fails?".to_string(),
            nodes: vec![UpsertNodeInput {
                id: "w-alt".to_string(),
                kind: "note".to_string(),
                maturity: None,
                event_time: Some("2026-10-20".to_string()),
                entities: vec![],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: "Simulated disruption hits A".to_string(),
                causes: vec!["#a".to_string()],
                supports: vec![],
                depends_on: vec![],
                links: vec![],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec![],
            }],
        })
        .unwrap();

    vault
        .invalidate(
            &InvalidateRequest {
                case_id: "wi-inv-case".to_string(),
                branch_id: "what-if/stress-a".to_string(),
                target_node_id: "#a".to_string(),
                falsified_by_node_id: Some("#w-alt".to_string()),
                invalidated_at: Some("2026-10-20".to_string()),
            },
            "gui",
        )
        .unwrap();

    let wi_md = fs::read_to_string(tmp.path().join(".keystave/what-if/stress-a.md")).unwrap();
    assert!(
        wi_md.contains("falsifies: #a"),
        "expected what-if markdown to persist falsifies edge:\n{wi_md}"
    );

    drop(vault);
    let mut reopened = Vault::open(tmp.path()).unwrap();
    reopened.rebuild().unwrap();

    let sim_recall = reopened
        .recall(&RecallRequest {
            case_ids: vec!["wi-inv-case".to_string()],
            branch_id: "what-if/stress-a".to_string(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        sim_recall
            .nodes
            .iter()
            .find(|n| n.id == "a")
            .unwrap()
            .status,
        "falsified"
    );
    assert_eq!(
        sim_recall
            .nodes
            .iter()
            .find(|n| n.id == "b")
            .unwrap()
            .status,
        "stale"
    );
    assert_eq!(
        sim_recall
            .nodes
            .iter()
            .find(|n| n.id == "c")
            .unwrap()
            .status,
        "stale"
    );

    let main_recall = reopened
        .recall(&RecallRequest {
            case_ids: vec!["wi-inv-case".to_string()],
            branch_id: "main".to_string(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        main_recall
            .nodes
            .iter()
            .find(|n| n.id == "a")
            .unwrap()
            .status,
        "active"
    );
    assert_eq!(
        main_recall
            .nodes
            .iter()
            .find(|n| n.id == "b")
            .unwrap()
            .status,
        "active"
    );
}

#[test]
fn test_what_if_update_meta_and_clone_persist_across_rebuild() {
    let _guard = FIXTURE_IO.read().unwrap();
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init(tmp.path()).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "meta-clone-case".to_string(),
                case_meta: None,
                section_heading: Some("Baseline".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "d-1".to_string(),
                        kind: "decision".to_string(),
                        maturity: None,
                        event_time: Some("2026-10-01".to_string()),
                        entities: vec!["Alice".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-10-01".to_string()),
                        invalidated_at: None,
                        content: "Launch initial pricing tier".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                    UpsertNodeInput {
                        id: "f-1".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: Some("2026-10-01".to_string()),
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: Some("2026-10-01".to_string()),
                        invalidated_at: None,
                        content: "Enterprise procurement cycle takes 60 days".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    },
                ],
                promote_node_ids: vec![],
                principles_file: None,
                principles: vec![],
                branch_id: "main".to_string(),
                allow_replace_edges: false,
            },
            "test",
        )
        .unwrap();

    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/base-opt".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#d-1".to_string(),
            case_id: "meta-clone-case".to_string(),
            title: "Original Title".to_string(),
            hypothesis: "Original hypothesis".to_string(),
            nodes: vec![UpsertNodeInput {
                id: "w-1".to_string(),
                kind: "outcome".to_string(),
                maturity: None,
                event_time: Some("2026-11-15".to_string()),
                entities: vec!["Bob".to_string()],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: "Close Q4 deals faster with quarterly billing".to_string(),
                causes: vec!["#d-1".to_string()],
                supports: vec!["#f-1".to_string()],
                depends_on: vec![],
                links: vec![],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec!["sources/q4.md#L1-L5".to_string()],
            }],
        })
        .unwrap();

    vault
        .update_what_if_branch_meta(
            "what-if/base-opt",
            Some("Updated Title"),
            Some("Updated scenario hypothesis"),
        )
        .unwrap();

    let cloned = vault
        .clone_what_if_branch(
            "what-if/base-opt",
            "what-if/base-opt-copy",
            Some("Cloned Variant B"),
            None,
        )
        .unwrap();
    assert_eq!(cloned.branch_id, "what-if/base-opt-copy");
    assert_eq!(cloned.inserted_node_ids, vec!["w-1"]);

    let clone_md =
        fs::read_to_string(tmp.path().join(".keystave/what-if/base-opt-copy.md")).unwrap();
    assert!(clone_md.contains("@Bob"), "clone_md={clone_md}");
    assert!(clone_md.contains("supports: #f-1"), "clone_md={clone_md}");
    assert!(
        clone_md.contains("sources/q4.md#L1-L5"),
        "clone_md={clone_md}"
    );

    drop(vault);
    let mut reopened = Vault::open(tmp.path()).unwrap();
    reopened.rebuild().unwrap();
    let ov = reopened.overview().unwrap();
    let base_detail = ov
        .what_if_details
        .iter()
        .find(|d| d.branch_id == "what-if/base-opt")
        .unwrap();
    assert_eq!(base_detail.title, "Updated Title");
    assert_eq!(base_detail.hypothesis, "Updated scenario hypothesis");

    let copy_detail = ov
        .what_if_details
        .iter()
        .find(|d| d.branch_id == "what-if/base-opt-copy")
        .unwrap();
    assert_eq!(copy_detail.title, "Cloned Variant B");
    assert_eq!(copy_detail.hypothesis, "Updated scenario hypothesis");
    assert_eq!(copy_detail.node_count, 1);
}
