use std::fs;

use keystave_core::{
    BranchWhatIfRequest, CaseMetaPatch, ExternalRecallSeed, KeystaveError, RecallRequest,
    RecallSeedProvider, Result, UpsertCaseRequest, UpsertNodeInput, Vault, MAIN_BRANCH,
};
use tempfile::TempDir;

fn seed_cold_start_vault(tmp: &TempDir) -> Vault {
    let mut vault = Vault::init_bare(tmp.path()).expect("init bare");

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-cold-start".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("服务端冷启动治理".to_string()),
                    track: Some("Perf".to_string()),
                    tags: Some(vec!["perf".to_string(), "cold-start".to_string()]),
                    status: Some("active".to_string()),
                    summary: Some(
                        "排查并缓解 Serverless 首次请求慢与初始化耗时过长问题".to_string(),
                    ),
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-05 性能排查".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-cold".to_string(),
                        kind: "fact".to_string(),
                        event_time: Some("2026-05-10".to_string()),
                        recorded_at: Some("2026-05-10".to_string()),
                        entities: vec!["InitPool".to_string()],
                        content: "冷启动延迟飙升，首包 P99 从 180ms 恶化到 1.4s".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "d-warm".to_string(),
                        kind: "decision".to_string(),
                        event_time: Some("2026-05-11".to_string()),
                        recorded_at: Some("2026-05-11".to_string()),
                        entities: vec!["InitPool".to_string()],
                        content: "启用预热池并延迟加载非关键依赖".to_string(),
                        causes: vec!["#f-cold".to_string()],
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "o-drop".to_string(),
                        kind: "outcome".to_string(),
                        event_time: Some("2026-05-12".to_string()),
                        recorded_at: Some("2026-05-12".to_string()),
                        content: "预热后 P99 稳定回到 210ms".to_string(),
                        causes: vec!["#d-warm".to_string()],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .expect("upsert cold-start case");

    vault
}

#[test]
fn unspaced_cjk_phrases_and_bilingual_queries_trigger_causal_expansion() {
    let tmp = TempDir::new().unwrap();
    let vault = seed_cold_start_vault(&tmp);

    // 1. Unspaced 4-char CJK phrase ("冷启动慢") where "冷启动" and "慢" are separated in content
    let unspaced = vault
        .recall(&RecallRequest {
            query: Some("冷启动慢".to_string()),
            ..Default::default()
        })
        .expect("unspaced CJK recall");
    let ids: Vec<&str> = unspaced.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(ids.contains(&"f-cold"), "expected #f-cold in {ids:?}");
    assert!(ids.contains(&"d-warm"), "expected 1-hop #d-warm in {ids:?}");
    assert!(ids.contains(&"o-drop"), "expected 2-hop #o-drop in {ids:?}");
    assert!(unspaced.vault_hints.is_none());

    // 2. Unspaced 4-char CJK phrase sharing only 2-char overlap ("启动耗时" -> "启动")
    let bigram = vault
        .recall(&RecallRequest {
            query: Some("启动耗时".to_string()),
            ..Default::default()
        })
        .expect("CJK bigram recall");
    assert!(bigram.nodes.iter().any(|n| n.id == "f-cold"));

    // 3. Bilingual multi-query (`query` in English + `queries` with Chinese synonyms)
    let bilingual = vault
        .recall(&RecallRequest {
            query: Some("startup slow".to_string()),
            queries: vec![
                "performance bottleneck".to_string(),
                "冷启动".to_string(),
                "延迟".to_string(),
            ],
            ..Default::default()
        })
        .expect("bilingual multi-query recall");
    assert_eq!(
        bilingual.nodes.first().map(|n| n.id.as_str()),
        Some("f-cold"),
        "highest-scoring direct match must surface first before truncation"
    );
    assert!(bilingual.nodes.iter().any(|n| n.id == "d-warm"));
    assert!(bilingual.vault_hints.is_none());
}

#[test]
fn english_porter_stemming_and_stopword_guard_prevent_noise_explosion() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    let mut noise_nodes = Vec::new();
    for i in 0..30 {
        noise_nodes.push(UpsertNodeInput {
            id: format!("n-noise-{i:02}"),
            kind: "note".to_string(),
            event_time: Some("2026-04-01".to_string()),
            content: format!("The other routine update stayed there for item {i}"),
            ..Default::default()
        });
    }
    noise_nodes.push(UpsertNodeInput {
        id: "f-stem".to_string(),
        kind: "fact".to_string(),
        event_time: Some("2026-04-02".to_string()),
        content: "Connection pool bottleneck caused checkpoint stall during startup".to_string(),
        ..Default::default()
    });

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-en-stem".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Database Pool Audit".to_string()),
                    tags: Some(vec!["database".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: noise_nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Plural "bottlenecks" matches singular "bottleneck", and stopword "the" must NOT pull in noise nodes.
    let res = vault
        .recall(&RecallRequest {
            query: Some("the bottlenecks".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    let ids: Vec<&str> = res.nodes.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(ids, vec!["f-stem"]);
}

#[test]
fn case_title_and_summary_are_indexed_and_case_ids_tags_scope_queries() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    // Case A only mentions "冷启动" in its title, not inside node content; tagged `perf`
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-perf".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("边缘节点冷启动优化".to_string()),
                    tags: Some(vec!["perf".to_string()]),
                    summary: Some("降低首次连接耗时".to_string()),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Plan".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-a1".to_string(),
                    kind: "fact".to_string(),
                    content: "开启连接池预热，latency 降半".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Case B mentions "冷启动" & "latency" in node content; tagged `billing`
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-billing".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("账单同步".to_string()),
                    tags: Some(vec!["billing".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Log".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-b1".to_string(),
                    kind: "fact".to_string(),
                    content: "冷启动账单任务 latency 偏高".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Searching "冷启动" must hit BOTH Case A (via indexed case_title, even though Case B matched content!) and Case B
    let both = vault
        .recall(&RecallRequest {
            query: Some("冷启动".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    let both_ids: Vec<&str> = both.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(
        both_ids.contains(&"f-a1"),
        "case_title must not be skipped: {both_ids:?}"
    );
    assert!(both_ids.contains(&"f-b1"));

    // Scoping with `case_ids` when `query` is non-empty filters seeds strictly to `case-perf`
    let by_case = vault
        .recall(&RecallRequest {
            query: Some("latency".to_string()),
            case_ids: vec!["case-perf".to_string()],
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        by_case
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-a1"]
    );

    // Scoping with `tags` when `query` is non-empty filters seeds strictly to matching cases
    let by_tag = vault
        .recall(&RecallRequest {
            query: Some("latency".to_string()),
            tags: vec!["billing".to_string()],
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        by_tag
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-b1"]
    );
}

#[test]
fn zero_hit_recall_returns_bitemporal_safe_vault_hints() {
    let tmp = TempDir::new().unwrap();
    let mut vault = seed_cold_start_vault(&tmp);

    // Add a future case recorded later (`2026-09-01`)
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-future-case".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("秋季架构重构".to_string()),
                    tags: Some(vec!["autumn".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-09".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-future".to_string(),
                    kind: "fact".to_string(),
                    event_time: Some("2026-09-01".to_string()),
                    recorded_at: Some("2026-09-01".to_string()),
                    entities: vec!["FutureService".to_string()],
                    content: "九月才记录的新系统".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Pure English miss against Chinese vault -> returns `vault_hints` with cases, entities, and tags
    let miss = vault
        .recall(&RecallRequest {
            query: Some("performance bottleneck".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert!(miss.nodes.is_empty());
    let hints = miss
        .vault_hints
        .expect("zero-hit query should return vault_hints");
    assert_eq!(hints.reason, "no_matching_nodes");
    assert!(hints.cases.iter().any(|c| c.case_id == "2026-cold-start"));
    assert!(hints
        .top_entities
        .iter()
        .any(|e| e.entity_name == "InitPool"));
    assert!(hints.available_tags.contains(&"cold-start".to_string()));

    // Historical `as_of_time` miss must NOT leak future case or future entity into `vault_hints`!
    let past_miss = vault
        .recall(&RecallRequest {
            query: Some("performance bottleneck".to_string()),
            as_of_time: Some("2026-06-01".to_string()),
            ..Default::default()
        })
        .unwrap();
    let past_hints = past_miss
        .vault_hints
        .expect("past zero-hit returns vault_hints");
    assert_eq!(past_hints.reason, "no_matching_nodes_at_as_of_time");
    assert!(past_hints
        .cases
        .iter()
        .any(|c| c.case_id == "2026-cold-start"));
    assert!(
        !past_hints
            .cases
            .iter()
            .any(|c| c.case_id == "2026-future-case"),
        "future case must not leak into historical vault_hints"
    );
    assert!(
        !past_hints
            .top_entities
            .iter()
            .any(|e| e.entity_name == "FutureService"),
        "future entity must not leak into historical vault_hints"
    );
}

#[test]
fn seed_limit_caps_noisy_query_results_and_ranks_best_match_first() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    let mut nodes = Vec::new();
    for i in 0..35 {
        nodes.push(UpsertNodeInput {
            id: format!("n-{i:02}"),
            kind: "note".to_string(),
            content: if i == 27 {
                "cache eviction latency spike during cold start".to_string()
            } else {
                format!("generic cache record #{i}")
            },
            ..Default::default()
        });
    }
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-cache".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    let res = vault
        .recall(&RecallRequest {
            query: Some("cache eviction latency".to_string()),
            hop_depth: 0,
            seed_limit: Some(5),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(res.nodes.len(), 5);
    assert_eq!(res.nodes[0].id, "n-27");
}

struct MockSemanticProvider {
    id: &'static str,
    seeds: Vec<ExternalRecallSeed>,
}

impl RecallSeedProvider for MockSemanticProvider {
    fn provider_id(&self) -> &str {
        self.id
    }

    fn find_seeds(
        &self,
        _req: &RecallRequest,
        _branch_id: &str,
    ) -> Result<Vec<ExternalRecallSeed>> {
        Ok(self.seeds.clone())
    }
}

struct FailingSemanticProvider;

impl RecallSeedProvider for FailingSemanticProvider {
    fn provider_id(&self) -> &str {
        "ext.broken-cloud-vector"
    }

    fn find_seeds(
        &self,
        _req: &RecallRequest,
        _branch_id: &str,
    ) -> Result<Vec<ExternalRecallSeed>> {
        Err(KeystaveError::InvalidInput("upstream 503".to_string()))
    }
}

#[test]
fn route3_seed_provider_seam_fuses_seeds_enforces_bitemporal_prefilter_and_caps_hops() {
    let tmp = TempDir::new().unwrap();
    let mut vault = seed_cold_start_vault(&tmp);

    // Add a future node recorded after our historical cutoff
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-cold-start".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-11 后续".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-future-cold".to_string(),
                    kind: "fact".to_string(),
                    event_time: Some("2026-11-01".to_string()),
                    recorded_at: Some("2026-11-01".to_string()),
                    content: "十一月才记录的新冷启动指标".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Pure English query misses lexically, while the semantic provider bridges to `#f-cold` and `#f-future-cold`.
    let provider = MockSemanticProvider {
        id: "ext.cloud-vector",
        seeds: vec![
            ExternalRecallSeed {
                node_id: "#f-future-cold".to_string(),
                score: 0.99,
                provider: "ext.cloud-vector".to_string(),
                max_hops: None,
            },
            ExternalRecallSeed {
                node_id: "#f-cold".to_string(),
                score: 0.91,
                provider: "ext.cloud-vector".to_string(),
                max_hops: None, // semantic-only default hop cap = 1 (instead of full 2)
            },
        ],
    };
    let failing = FailingSemanticProvider;

    let res = vault
        .recall_with_providers(
            &RecallRequest {
                query: Some("performance bottleneck".to_string()),
                as_of_time: Some("2026-06-01".to_string()),
                hop_depth: 2,
                ..Default::default()
            },
            &[&failing, &provider],
        )
        .expect("failing provider must fail open");

    let ids: Vec<&str> = res.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(
        !ids.contains(&"f-future-cold"),
        "bi-temporal pre-filter must exclude future semantic seed: {ids:?}"
    );
    assert!(
        ids.contains(&"f-cold"),
        "semantic seed #f-cold must be recalled: {ids:?}"
    );
    assert!(
        ids.contains(&"d-warm"),
        "1-hop neighbor #d-warm must be recalled: {ids:?}"
    );
    assert!(
        !ids.contains(&"o-drop"),
        "semantic-only seed defaults to 1-hop expansion to limit noise: {ids:?}"
    );

    // Inline `external_seeds` with explicit `max_hops: Some(2)` expands full 2 hops to `#o-drop`.
    let deep = vault
        .recall(&RecallRequest {
            query: Some("performance bottleneck".to_string()),
            as_of_time: Some("2026-06-01".to_string()),
            hop_depth: 2,
            external_seeds: vec![ExternalRecallSeed {
                node_id: "f-cold".to_string(),
                score: 0.95,
                provider: "ext.ollama".to_string(),
                max_hops: Some(2),
            }],
            ..Default::default()
        })
        .unwrap();
    let deep_ids: Vec<&str> = deep.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(
        deep_ids.contains(&"o-drop"),
        "explicit max_hops=2 reaches #o-drop: {deep_ids:?}"
    );
}

#[test]
fn legacy_fts_schema_upgrades_in_place_and_what_if_branch_keeps_baseline_fts() {
    let tmp = TempDir::new().unwrap();
    let mut vault = seed_cold_start_vault(&tmp);

    // Create a what-if branch and verify baseline nodes remain searchable on that branch
    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/prewarm-alt".to_string(),
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: "#f-cold".to_string(),
            case_id: "2026-cold-start".to_string(),
            title: "改用常驻容器".to_string(),
            hypothesis: "消除冷启动".to_string(),
            nodes: vec![UpsertNodeInput {
                id: "w-keep-warm".to_string(),
                kind: "decision".to_string(),
                content: "Switch workers to persistent containers to eliminate bottlenecks"
                    .to_string(),
                causes: vec!["#f-cold".to_string()],
                ..Default::default()
            }],
        })
        .unwrap();

    let wi_res = vault
        .recall(&RecallRequest {
            branch_id: "what-if/prewarm-alt".to_string(),
            query: Some("冷启动慢".to_string()),
            queries: vec!["bottleneck".to_string()],
            ..Default::default()
        })
        .unwrap();
    let wi_ids: Vec<&str> = wi_res.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(
        wi_ids.contains(&"f-cold"),
        "what-if branch must search copied baseline FTS: {wi_ids:?}"
    );
    assert!(
        wi_ids.contains(&"w-keep-warm"),
        "what-if branch must stem English sandbox step: {wi_ids:?}"
    );

    // Now simulate a pre-upgrade `user_version = 1` SQLite DB missing `case_title` & `nodes_fts_words`,
    // while keeping an existing `mutation_log` row, and verify in-place upgrade preserves it.
    let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
    vault
        .db()
        .record_mutation(
            "mut-keep-fts-upgrade",
            "2026-cold-start",
            "cases/2026-cold-start.md",
            "test",
            "Keep me across FTS upgrade",
            "",
            "hash123",
        )
        .unwrap();
    drop(vault);

    {
        let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
        conn.execute_batch(
            r#"
            DROP TABLE nodes_fts;
            DROP TABLE nodes_fts_words;
            CREATE VIRTUAL TABLE nodes_fts USING fts5(
                node_id UNINDEXED,
                branch_id UNINDEXED,
                case_id,
                kind,
                class,
                entities,
                tags,
                content,
                tokenize = 'trigram'
            );
            "#,
        )
        .unwrap();
    }

    let reopened = Vault::open(tmp.path()).expect("in-place FTS upgrade succeeds");
    let preserved: String = reopened
        .db()
        .connection()
        .query_row(
            "SELECT summary FROM mutation_log WHERE mutation_id = 'mut-keep-fts-upgrade'",
            [],
            |r| r.get(0),
        )
        .expect("mutation_log preserved across in-place FTS upgrade");
    assert_eq!(preserved, "Keep me across FTS upgrade");
    assert!(fs::metadata(&sqlite_path).is_ok());

    let after = reopened
        .recall(&RecallRequest {
            query: Some("治理".to_string()), // appears in case_title "服务端冷启动治理"
            ..Default::default()
        })
        .unwrap();
    assert!(
        after.nodes.iter().any(|n| n.id == "f-cold"),
        "upgraded FTS must immediately index case_title"
    );
}

#[test]
fn scoped_recall_never_starves_past_per_channel_limit_or_principle_crowding() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    // 80 noise nodes in `case-noise` all matching "latency" (> PER_CHANNEL_CANDIDATE_LIMIT = 64)
    let noise_nodes: Vec<UpsertNodeInput> = (0..80)
        .map(|i| UpsertNodeInput {
            id: format!("n-lat-{i:03}"),
            kind: "note".to_string(),
            event_time: Some("2026-08-01".to_string()),
            recorded_at: Some("2026-08-01".to_string()),
            content: format!("latency latency spike in service batch {i}"),
            ..Default::default()
        })
        .collect();
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-noise".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Noise Latency".to_string()),
                    tags: Some(vec!["noise".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2026-08".to_string()),
                nodes: noise_nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // 1 historical target node in `case-target` matching "latency" AND "guardrail"
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-target".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Historical Target".to_string()),
                    tags: Some(vec!["target".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("2025-05".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-hist-target".to_string(),
                    kind: "fact".to_string(),
                    event_time: Some("2025-05-01".to_string()),
                    recorded_at: Some("2025-05-01".to_string()),
                    content: "Historical latency guardrail baseline".to_string(),
                    ..Default::default()
                }],
                principles: (0..8)
                    .map(|i| keystave_core::UpsertPrincipleInput {
                        id: format!("prin-guard-{i:02}"),
                        kind: "principle".to_string(),
                        title: format!("Guardrail Rule {i}"),
                        content: format!("Always keep guardrail guardrail policy #{i}"),
                        tags: vec!["guardrail".to_string()],
                        derived_from: vec![],
                    })
                    .collect(),
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // 1. Scoped by `case_ids` must NOT starve behind 80 matches in `case-noise`
    let by_case = vault
        .recall(&RecallRequest {
            query: Some("latency".to_string()),
            case_ids: vec!["case-target".to_string()],
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        by_case
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-hist-target"]
    );

    // 2. Scoped by `as_of_time` must NOT starve behind 80 future matches from 2026-08
    let by_time = vault
        .recall(&RecallRequest {
            query: Some("latency".to_string()),
            as_of_time: Some("2025-06-01".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        by_time
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-hist-target"]
    );

    // 3. Matching Tier-3 principles must NOT consume Tier-2 `seed_limit` slots
    let not_crowded = vault
        .recall(&RecallRequest {
            query: Some("guardrail".to_string()),
            hop_depth: 0,
            seed_limit: Some(1),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        not_crowded
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-hist-target"]
    );
}

#[test]
fn like_wildcards_are_escaped_and_what_if_vault_hints_stay_branch_scoped() {
    let tmp = TempDir::new().unwrap();
    let mut vault = seed_cold_start_vault(&tmp);

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-other-main".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Other Main Case".to_string()),
                    tags: Some(vec!["other".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-pct".to_string(),
                        kind: "fact".to_string(),
                        content: "Margin dropped by 50% after promo".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-num".to_string(),
                        kind: "fact".to_string(),
                        content: "Timeout increased to 500ms".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Literal "_" must NOT wildcard-match every node in the vault
    let underscore = vault
        .recall(&RecallRequest {
            query: Some("_".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert!(
        underscore.nodes.is_empty(),
        "SQLite LIKE '_' wildcard must be escaped: {:?}",
        underscore.nodes.iter().map(|n| &n.id).collect::<Vec<_>>()
    );

    // Literal "50%" matches "50%" (`#f-pct`) and NOT "500ms" (`#f-num`)
    let pct = vault
        .recall(&RecallRequest {
            query: Some("50%".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        pct.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        vec!["f-pct"]
    );

    // On a what-if branch scoped to `2026-cold-start`, zero-hit `vault_hints` must NOT suggest `2026-other-main`
    vault
        .branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/only-cold".to_string(),
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: "#f-cold".to_string(),
            case_id: "2026-cold-start".to_string(),
            title: "Cold Branch".to_string(),
            hypothesis: "Only cold-start case exists here".to_string(),
            nodes: vec![],
        })
        .unwrap();
    let wi_miss = vault
        .recall(&RecallRequest {
            branch_id: "what-if/only-cold".to_string(),
            query: Some("nonexistent topic xyz".to_string()),
            ..Default::default()
        })
        .unwrap();
    let wi_hints = wi_miss.vault_hints.expect("what-if miss returns hints");
    let hinted_cases: Vec<&str> = wi_hints.cases.iter().map(|c| c.case_id.as_str()).collect();
    assert_eq!(hinted_cases, vec!["2026-cold-start"]);
}

#[test]
fn folded_nodes_cannot_crowd_seeds_and_entity_tags_and_blank_external_seeds_behave_consistently() {
    let tmp = TempDir::new().unwrap();
    let mut vault = seed_cold_start_vault(&tmp);

    // 1. Add 15 folded active nodes mentioning "latency" plus 1 unfolded active node mentioning "latency"
    let mut extra_nodes: Vec<UpsertNodeInput> = (0..15)
        .map(|i| UpsertNodeInput {
            id: format!("n-fold-{i:02}"),
            kind: "note".to_string(),
            is_folded: Some(true),
            content: format!("archived folded latency latency note #{i}"),
            ..Default::default()
        })
        .collect();
    extra_nodes.push(UpsertNodeInput {
        id: "f-visible-lat".to_string(),
        kind: "fact".to_string(),
        is_folded: Some(false),
        content: "active unfolded latency observation".to_string(),
        ..Default::default()
    });
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-folded-check".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Folded Check".to_string()),
                    tags: Some(vec!["folded-test".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: extra_nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    let unfolded = vault
        .recall(&RecallRequest {
            query: Some("latency".to_string()),
            include_folded: false,
            hop_depth: 0,
            seed_limit: Some(1),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        unfolded
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-visible-lat"],
        "folded active nodes must never consume seed_limit slots when include_folded=false"
    );

    // 2. Partial >=3-char node ID substring (`visible-lat`) still resolves via indexed id lookup
    let by_partial_id = vault
        .recall(&RecallRequest {
            query: Some("visible-lat".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        by_partial_id
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["f-visible-lat"]
    );

    // 3. Entity trajectory honors `tags` filter consistently with recalled `nodes`
    let mismatched_ent = vault
        .recall(&RecallRequest {
            entities: vec!["InitPool".to_string()],
            tags: vec!["folded-test".to_string()],
            ..Default::default()
        })
        .unwrap();
    assert!(mismatched_ent.nodes.is_empty());
    assert!(
        mismatched_ent
            .entity_trajectories
            .get("InitPool")
            .is_some_and(Vec::is_empty),
        "entity trajectory must obey tags filter consistently"
    );

    // 4. Blank `external_seeds` `node_id` does not falsely trigger search-driven empty recall
    let blank_ext = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-cold-start".to_string()],
            external_seeds: vec![ExternalRecallSeed {
                node_id: "   ".to_string(),
                score: 0.9,
                provider: "ext.test".to_string(),
                max_hops: None,
            }],
            ..Default::default()
        })
        .unwrap();
    assert!(
        blank_ext.nodes.iter().any(|n| n.id == "f-cold"),
        "blank external seed must not suppress structural case_ids recall"
    );

    // 5. Blank `entities` and blank `as_of_time` normalize cleanly
    let blank_ent = vault
        .recall(&RecallRequest {
            entities: vec!["  ".to_string(), "@".to_string()],
            case_ids: vec!["2026-cold-start".to_string()],
            as_of_time: Some("   ".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert!(blank_ent.nodes.iter().any(|n| n.id == "f-cold"));
}

#[test]
fn contractions_and_short_ascii_tokens_do_not_flood_recall_or_suppress_vault_hints() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "2026-en-case".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Service Evidence Review".to_string()),
                    tags: Some(vec!["service".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-ev-1".to_string(),
                        kind: "fact".to_string(),
                        content: "Valid evidence shows main service detail without failures"
                            .to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-ai-zh".to_string(),
                        kind: "fact".to_string(),
                        content: "跨境AI硬件原型延迟评估".to_string(),
                        ..Default::default()
                    },
                ],
                principles: vec![keystave_core::UpsertPrincipleInput {
                    id: "prin-strict".to_string(),
                    kind: "principle".to_string(),
                    title: "Strict Evidence".to_string(),
                    content: "Always inspect system logs".to_string(),
                    tags: vec!["ops".to_string()],
                    derived_from: vec![],
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Contractions ("what's", "don't", "Keystave's"), slashes ("I/O"), and 2-char alphanumeric ("id", "ai")
    // inside multi-word zero-hit queries must NEVER trigger LIKE '%s%' / '%o%' / '%id%' / '%ai%' noise floods.
    for query in [
        "what's the nonexistent feature",
        "don't retry nonexistent outage",
        "Keystave's unknown billing",
        "I/O nonexistent glitch",
        "id nonexistent check",
        "ai nonexistent outage",
    ] {
        let res = vault
            .recall(&RecallRequest {
                query: Some(query.to_string()),
                ..Default::default()
            })
            .unwrap();
        assert!(
            res.nodes.is_empty(),
            "query `{query}` should not flood with substring LIKE noise: {:?}",
            res.nodes.iter().map(|n| &n.id).collect::<Vec<_>>()
        );
        assert!(
            res.vault_hints.is_some(),
            "query `{query}` should surface vault_hints on zero-hit"
        );
    }

    // Possessive query with a real keyword still matches cleanly
    let possessive_hit = vault
        .recall(&RecallRequest {
            query: Some("service's evidence".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        possessive_hit.nodes.first().map(|n| n.id.as_str()),
        Some("f-ev-1"),
        "possessive 'service's evidence' must rank exact content+title match #f-ev-1 first"
    );

    // Standalone 2-char query ("AI") still matches unspaced CJK+ASCII "跨境AI硬件"
    let standalone_ai = vault
        .recall(&RecallRequest {
            query: Some("AI".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    assert!(
        standalone_ai.nodes.iter().any(|n| n.id == "f-ai-zh"),
        "standalone 'AI' should still recall '跨境AI硬件'"
    );
}

#[test]
fn principle_seeds_respect_case_scope_and_include_principles_false() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-a".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Alpha Case".to_string()),
                    tags: Some(vec!["alpha".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-alpha".to_string(),
                    kind: "fact".to_string(),
                    content: "Unrelated alpha fact".to_string(),
                    ..Default::default()
                }],
                principles: vec![keystave_core::UpsertPrincipleInput {
                    id: "prin-guard".to_string(),
                    kind: "principle".to_string(),
                    title: "Guardrail Mandate".to_string(),
                    content: "Enforce guardrail checks before rollout".to_string(),
                    tags: vec!["guardrail".to_string()],
                    derived_from: vec![],
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-b".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Beta Secret Case".to_string()),
                    tags: Some(vec!["beta".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "d-beta-secret".to_string(),
                    kind: "decision".to_string(),
                    content: "Beta rollout decision".to_string(),
                    links: vec!["#prin-guard".to_string()],
                    ..Default::default()
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Scoped to `case-a`: matching `#prin-guard` must NOT expand backward into `case-b`!
    let scoped = vault
        .recall(&RecallRequest {
            query: Some("guardrail".to_string()),
            case_ids: vec!["case-a".to_string()],
            hop_depth: 2,
            ..Default::default()
        })
        .unwrap();
    assert!(
        scoped.nodes.is_empty(),
        "principle seed must not leak case-b into case-a scoped recall: {:?}",
        scoped.nodes.iter().map(|n| &n.id).collect::<Vec<_>>()
    );
    assert!(scoped.vault_hints.is_some());

    // `include_principles: false`: must NOT seed or expand through `#prin-guard`!
    let no_prin = vault
        .recall(&RecallRequest {
            query: Some("guardrail".to_string()),
            include_principles: false,
            hop_depth: 2,
            ..Default::default()
        })
        .unwrap();
    assert!(
        no_prin.nodes.is_empty(),
        "include_principles=false must not expand via principle nodes"
    );
}

#[test]
fn class_prefilter_prevents_starvation_structural_intersects_tags_and_concurrent_open_preserves_db()
{
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    // 70 `note` nodes + 1 `decision` node all matching "latency"
    let mut nodes: Vec<UpsertNodeInput> = (0..70)
        .map(|i| UpsertNodeInput {
            id: format!("n-lat-{i:02}"),
            kind: "note".to_string(),
            event_time: Some("2026-04-01".to_string()),
            recorded_at: Some("2026-04-01".to_string()),
            content: format!("latency latency observation #{i}"),
            ..Default::default()
        })
        .collect();
    nodes.push(UpsertNodeInput {
        id: "d-lat-target".to_string(),
        kind: "decision".to_string(),
        event_time: Some("2026-04-02".to_string()),
        recorded_at: Some("2026-04-02".to_string()),
        content: "Final latency mitigation decision".to_string(),
        causes: vec!["#n-lat-00".to_string()],
        ..Default::default()
    });
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-lat".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Latency Decisions".to_string()),
                    tags: Some(vec!["perf".to_string()]),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes,
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Class filter must NOT starve behind 70 matching `note` nodes for either hop_depth=0 or hop_depth=2
    for depth in [0usize, 2usize] {
        let res = vault
            .recall(&RecallRequest {
                query: Some("latency".to_string()),
                classes: vec![keystave_core::NodeClass::Decision],
                hop_depth: depth,
                seed_limit: Some(5),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            res.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
            vec!["d-lat-target"],
            "hop_depth={depth} must recall d-lat-target without starvation"
        );
    }

    // Structural fallback with disjoint `case_ids` and `tags` must intersect (0 nodes), not ignore `tags`
    let disjoint = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-lat".to_string()],
            tags: vec!["billing".to_string()],
            ..Default::default()
        })
        .unwrap();
    assert!(disjoint.nodes.is_empty());

    // Historical `as_of_time` stale cascade stays accurate even with `hop_depth: 0` when root is falsified
    vault
        .invalidate(
            &keystave_core::InvalidateRequest {
                case_id: "case-lat".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                target_node_id: "#n-lat-00".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("2026-04-05".to_string()),
            },
            "test",
        )
        .unwrap();
    let stale_hop0 = vault
        .recall(&RecallRequest {
            query: Some("Final latency mitigation".to_string()),
            as_of_time: Some("2026-04-10".to_string()),
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    let target = stale_hop0
        .nodes
        .iter()
        .find(|n| n.id == "d-lat-target")
        .expect("d-lat-target recalled");
    assert_eq!(target.status, "stale");

    // Concurrent `Vault::open` while another connection holds a brief write lock must wait via busy_timeout
    // and NEVER delete `graph.sqlite` or wipe `mutation_log`.
    let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
    vault
        .db()
        .record_mutation(
            "mut-concurrent-preserve",
            "case-lat",
            "cases/case-lat.md",
            "test",
            "Survive busy lock",
            "",
            "hash-busy",
        )
        .unwrap();
    drop(vault);

    let lock_path = sqlite_path.clone();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let locker = std::thread::spawn(move || {
        let conn = rusqlite::Connection::open(&lock_path).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE;").unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(120));
        conn.execute_batch("COMMIT;").unwrap();
    });
    locked_rx.recv().unwrap();

    let reopened = Vault::open(tmp.path()).expect("Vault::open must wait out brief write lock");
    locker.join().unwrap();
    let preserved: String = reopened
        .db()
        .connection()
        .query_row(
            "SELECT summary FROM mutation_log WHERE mutation_id = 'mut-concurrent-preserve'",
            [],
            |r| r.get(0),
        )
        .expect("mutation_log must survive concurrent open");
    assert_eq!(preserved, "Survive busy lock");
}

#[test]
fn multibyte_utf8_contractions_never_panic_and_uppercase_plural_principles_match() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-utf8".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("UTF-8 Contraction & Principle Case".to_string()),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "f-cold".to_string(),
                    kind: "fact".to_string(),
                    event_time: Some("2026-05-01".to_string()),
                    recorded_at: Some("2026-05-01".to_string()),
                    content: "冷启动延迟在高峰期飙升".to_string(),
                    ..Default::default()
                }],
                principles: vec![keystave_core::UpsertPrincipleInput {
                    id: "prin-outage".to_string(),
                    kind: "principle".to_string(),
                    title: "Outage Mitigation Playbook".to_string(),
                    content: "Isolate upstream timeouts before cascading.".to_string(),
                    tags: vec!["reliability".to_string()],
                    derived_from: vec![],
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    // Multi-byte UTF-8 punctuation / CJK directly before `n't` contractions must never slice mid-char
    for tricky in [
        "“don't”",
        "为什么isn't它工作",
        "（doesn't）",
        "—can't",
        "我didn't发现冷启动",
    ] {
        let res = vault
            .recall(&RecallRequest {
                query: Some(tricky.to_string()),
                ..Default::default()
            })
            .expect("multibyte contraction query must never panic or error");
        if tricky.contains("冷启动") {
            assert!(
                res.nodes.iter().any(|n| n.id == "f-cold"),
                "query `{tricky}` should still recall #f-cold"
            );
        }
    }

    // Uppercase plural `OUTAGES` stems to `outage` and matches the principle
    let upper = vault
        .recall(&RecallRequest {
            query: Some("OUTAGES".to_string()),
            include_principles: true,
            ..Default::default()
        })
        .unwrap();
    assert!(
        upper
            .matched_principles
            .iter()
            .any(|p| p.id == "prin-outage"),
        "uppercase plural query should match principle via case-insensitive stemming"
    );
}

#[test]
fn bitemporal_as_of_time_respects_revalidation_firewall_future_intermediates_and_vault_hints() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-reval".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("Revalidation Firewall".to_string()),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Timeline".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "A".to_string(),
                        kind: "fact".to_string(),
                        event_time: Some("2026-06-01".to_string()),
                        recorded_at: Some("2026-06-01".to_string()),
                        entities: vec!["EntityX".to_string()],
                        content: "Root assumption A".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "B".to_string(),
                        kind: "decision".to_string(),
                        event_time: Some("2026-06-05".to_string()),
                        recorded_at: Some("2026-06-05".to_string()),
                        entities: vec!["EntityX".to_string()],
                        content: "Downstream decision B".to_string(),
                        causes: vec!["#A".to_string()],
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "C".to_string(),
                        kind: "outcome".to_string(),
                        event_time: Some("2026-06-06".to_string()),
                        recorded_at: Some("2026-06-06".to_string()),
                        content: "Transitive outcome C".to_string(),
                        causes: vec!["#B".to_string()],
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "M".to_string(),
                        kind: "note".to_string(),
                        event_time: Some("2026-06-25".to_string()),
                        recorded_at: Some("2026-06-25".to_string()),
                        content: "Future intermediate bridge M".to_string(),
                        causes: vec!["#A".to_string()],
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "D".to_string(),
                        kind: "outcome".to_string(),
                        event_time: Some("2026-06-06".to_string()),
                        recorded_at: Some("2026-06-06".to_string()),
                        content: "Node D linked only via future bridge M".to_string(),
                        causes: vec!["#M".to_string()],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    vault
        .invalidate(
            &keystave_core::InvalidateRequest {
                case_id: "case-reval".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                target_node_id: "#A".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("2026-06-20".to_string()),
            },
            "test",
        )
        .unwrap();

    vault
        .revalidate(
            &keystave_core::RevalidateRequest {
                case_id: "case-reval".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                target_node_id: "#B".to_string(),
                revalidated_at: Some("2026-06-27".to_string()),
            },
            "test",
        )
        .unwrap();

    let status_of = |res: &keystave_core::RecallResponse, id: &str| -> String {
        res.nodes
            .iter()
            .find(|n| n.id == id)
            .unwrap_or_else(|| panic!("missing node #{id}"))
            .status
            .clone()
    };

    // 1. At 2026-06-22 (after #A falsified @06-20, before #M recorded @06-25 and #B revalidated @06-27):
    //    Structural recall sees #A = falsified, #B & #C = stale, #D = active (bridge #M does not exist yet!), #M absent.
    let at_0622_case = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-reval".to_string()],
            as_of_time: Some("2026-06-22".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(status_of(&at_0622_case, "A"), "falsified");
    assert_eq!(status_of(&at_0622_case, "B"), "stale");
    assert_eq!(status_of(&at_0622_case, "C"), "stale");
    assert_eq!(status_of(&at_0622_case, "D"), "active");
    assert!(!at_0622_case.nodes.iter().any(|n| n.id == "M"));

    // Entity recall at 2026-06-22: trajectory shows #B = stale, and BFS must NOT leak #D across future #M.
    let at_0622_ent = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-reval".to_string()],
            entities: vec!["EntityX".to_string()],
            as_of_time: Some("2026-06-22".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert!(!at_0622_ent.nodes.iter().any(|n| n.id == "D"));
    let traj_0622_b = at_0622_ent
        .entity_trajectories
        .get("EntityX")
        .unwrap()
        .iter()
        .find(|p| p.node_id == "B")
        .unwrap();
    assert_eq!(traj_0622_b.status, "stale");

    // Zero-hit vault_hints at 2026-06-22 must exclude historically stale (#B, #C) and falsified (#A): only #D is active.
    let hints_0622 = vault
        .recall(&RecallRequest {
            query: Some("nonexistentxyzterm".to_string()),
            as_of_time: Some("2026-06-22".to_string()),
            ..Default::default()
        })
        .unwrap()
        .vault_hints
        .expect("vault_hints at 2026-06-22");
    assert_eq!(hints_0622.total_active_nodes, 1);

    // 2. At 2026-06-26 (#M now visible, #B not yet revalidated): #M and #D are now stale too.
    let at_0626 = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-reval".to_string()],
            as_of_time: Some("2026-06-26".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(status_of(&at_0626, "B"), "stale");
    assert_eq!(status_of(&at_0626, "C"), "stale");
    assert_eq!(status_of(&at_0626, "M"), "stale");
    assert_eq!(status_of(&at_0626, "D"), "stale");

    // 3. At 2026-07-01 (after #B revalidated @06-27): #B firewall restores #B and #C to active,
    //    while #M and #D remain stale — matching live state identically!
    let at_0701 = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-reval".to_string()],
            entities: vec!["EntityX".to_string()],
            as_of_time: Some("2026-07-01".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(status_of(&at_0701, "A"), "falsified");
    assert_eq!(status_of(&at_0701, "B"), "active");
    assert_eq!(status_of(&at_0701, "C"), "active");
    assert_eq!(status_of(&at_0701, "M"), "stale");
    assert_eq!(status_of(&at_0701, "D"), "stale");
    let traj_0701_b = at_0701
        .entity_trajectories
        .get("EntityX")
        .unwrap()
        .iter()
        .find(|p| p.node_id == "B")
        .unwrap();
    assert_eq!(traj_0701_b.status, "active");

    let hints_0701 = vault
        .recall(&RecallRequest {
            query: Some("nonexistentxyzterm".to_string()),
            as_of_time: Some("2026-07-01".to_string()),
            ..Default::default()
        })
        .unwrap()
        .vault_hints
        .expect("vault_hints at 2026-07-01");
    assert_eq!(hints_0701.total_active_nodes, 2);

    // 4. Step 5 BFS MUST NOT traverse through future invisible bridge #M at 2026-06-22!
    let bfs_0622 = vault
        .recall(&RecallRequest {
            query: Some("Root assumption".to_string()),
            as_of_time: Some("2026-06-22".to_string()),
            hop_depth: 2,
            ..Default::default()
        })
        .unwrap();
    let bfs_ids: Vec<&str> = bfs_0622.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(
        !bfs_ids.contains(&"D"),
        "BFS at 2026-06-22 must not leak #D across future bridge #M: {bfs_ids:?}"
    );
    assert!(bfs_ids.contains(&"A"));
    assert!(bfs_ids.contains(&"B"));
    assert!(bfs_ids.contains(&"C"));
}

#[test]
fn two_char_mixed_ascii_cjk_dateless_revalidated_and_step4_5_isolation() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();

    // 1. 2-char mixed ASCII+CJK queries ("B站", "A股", "C端", "3月", "W总") must never hit a dead zone
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-mixed-2ch".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("渠道复盘".to_string()),
                    ..Default::default()
                }),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-bili".to_string(),
                        kind: "fact".to_string(),
                        event_time: Some("2026-03-01".to_string()),
                        recorded_at: Some("2026-03-01".to_string()),
                        content: "3月在B站投放了C端拉新广告".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "f-stock".to_string(),
                        kind: "fact".to_string(),
                        event_time: Some("2026-03-02".to_string()),
                        recorded_at: Some("2026-03-02".to_string()),
                        entities: vec!["W总".to_string()],
                        content: "A股波动影响融资节奏".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    for (q, expected_id) in [
        ("B站", "f-bili"),
        ("C端", "f-bili"),
        ("3月", "f-bili"),
        ("A股", "f-stock"),
        ("W总", "f-stock"),
    ] {
        let res = vault
            .recall(&RecallRequest {
                query: Some(q.to_string()),
                hop_depth: 0,
                ..Default::default()
            })
            .unwrap();
        assert!(
            res.nodes.iter().any(|n| n.id == expected_id),
            "2-char mixed query `{q}` must recall #{expected_id}, got {:?}",
            res.nodes.iter().map(|n| &n.id).collect::<Vec<_>>()
        );
    }

    // 2. Dateless `(revalidated)` firewall must hold consistently under `as_of_time`
    let dateless_case_path = tmp.path().join(".keystave/cases/case-dateless-reval.md");
    fs::write(
        &dateless_case_path,
        r#"---
case_id: case-dateless-reval
title: Dateless Revalidated Firewall
status: active
---

## Timeline
- [fact] #dr-a @2026-06-01 (falsified @2026-06-20) Root DR-A
- [decision] #dr-b @2026-06-05 (revalidated) Decision DR-B
  - <- causes: #dr-a
- [outcome] #dr-c @2026-06-06 Outcome DR-C
  - <- causes: #dr-b
"#,
    )
    .unwrap();
    vault.rebuild().unwrap();

    let dr_live = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-dateless-reval".to_string()],
            ..Default::default()
        })
        .unwrap();
    let dr_as_of = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-dateless-reval".to_string()],
            as_of_time: Some("2026-07-01".to_string()),
            ..Default::default()
        })
        .unwrap();
    for (label, res) in [("live", &dr_live), ("as_of", &dr_as_of)] {
        assert_eq!(
            res.nodes.iter().find(|n| n.id == "dr-a").unwrap().status,
            "falsified",
            "{label}: dr-a"
        );
        assert_eq!(
            res.nodes.iter().find(|n| n.id == "dr-b").unwrap().status,
            "active",
            "{label}: dateless (revalidated) dr-b must stay active"
        );
        assert_eq!(
            res.nodes.iter().find(|n| n.id == "dr-c").unwrap().status,
            "active",
            "{label}: downstream dr-c behind dateless (revalidated) firewall must stay active"
        );
    }

    // 3. Step 4 structural seeding must NOT seed future nodes to hop into other cases, and
    //    Step 5 BFS with `include_principles: false` must NOT bridge across shared Tier-3 principles.
    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-future-seed".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "fut-m".to_string(),
                        kind: "note".to_string(),
                        event_time: Some("2026-06-25".to_string()),
                        recorded_at: Some("2026-06-25".to_string()),
                        content: "Future node in case-future-seed".to_string(),
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "past-a".to_string(),
                        kind: "fact".to_string(),
                        event_time: Some("2026-06-01".to_string()),
                        recorded_at: Some("2026-06-01".to_string()),
                        content: "Past node in case-future-seed".to_string(),
                        links: vec!["#prin-shared-bridge".to_string()],
                        ..Default::default()
                    },
                ],
                principles: vec![keystave_core::UpsertPrincipleInput {
                    id: "prin-shared-bridge".to_string(),
                    kind: "principle".to_string(),
                    title: "Shared Retry Guardrail".to_string(),
                    content: "Always bound retry attempts.".to_string(),
                    tags: vec!["retry".to_string()],
                    derived_from: vec![],
                }],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "case-neighbor-leak".to_string(),
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some("Notes".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "past-via-future".to_string(),
                        kind: "outcome".to_string(),
                        event_time: Some("2026-06-06".to_string()),
                        recorded_at: Some("2026-06-06".to_string()),
                        content: "Past node attached to future fut-m".to_string(),
                        causes: vec!["#fut-m".to_string()],
                        ..Default::default()
                    },
                    UpsertNodeInput {
                        id: "past-via-prin".to_string(),
                        kind: "decision".to_string(),
                        event_time: Some("2026-06-02".to_string()),
                        recorded_at: Some("2026-06-02".to_string()),
                        content: "Unrelated case linked to shared principle".to_string(),
                        links: vec!["#prin-shared-bridge".to_string()],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            "test",
        )
        .unwrap();

    let struct_isolated = vault
        .recall(&RecallRequest {
            case_ids: vec!["case-future-seed".to_string()],
            as_of_time: Some("2026-06-22".to_string()),
            include_principles: false,
            hop_depth: 2,
            ..Default::default()
        })
        .unwrap();
    let iso_ids: Vec<&str> = struct_isolated
        .nodes
        .iter()
        .map(|n| n.id.as_str())
        .collect();
    assert_eq!(
        iso_ids,
        vec!["past-a"],
        "must not leak #past-via-future (future seed) or #past-via-prin (disabled principle bridge)"
    );

    // 4. Long missed English `query` (12+ non-stopword terms) must NOT starve subsequent CJK/mixed `queries`
    let bilingual_no_starve = vault
        .recall(&RecallRequest {
            query: Some(
                "production database connection pool exhaust worker threads during regional failover deployment rollout"
                    .to_string(),
            ),
            queries: vec!["B站".to_string(), "3月".to_string(), "融资".to_string()],
            hop_depth: 0,
            ..Default::default()
        })
        .unwrap();
    let bi_ids: Vec<&str> = bilingual_no_starve
        .nodes
        .iter()
        .map(|n| n.id.as_str())
        .collect();
    assert!(
        bi_ids.contains(&"f-bili") && bi_ids.contains(&"f-stock"),
        "missed English words must not starve CJK/mixed queries via node_id LIKE budget: {bi_ids:?}"
    );
}

#[test]
fn historical_cascades_merge_overlapping_paths_and_stop_at_cycles() {
    let tmp = TempDir::new().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    fs::write(
        tmp.path().join(".keystave/cases/windows.md"),
        r#"---
case_id: windows
title: Overlapping paths
---
- [fact] #late @2026-01-01 (recorded @2026-01-04T23:00:00Z, falsified @2026-01-03) Late record
- [decision] #first @2026-01-01 (revalidated @2026-01-07) First path
  - <- causes: #late
- [fact] #second @2026-01-01 (falsified @2026-01-06) Independent second path
- [decision] #both @2026-01-01 (falsified @2026-01-08) Later falsified itself
  - <- causes: #first, #second, #cycle
- [outcome] #cycle @2026-01-01 A cycle
  - <- supports: #both
"#,
    )
    .unwrap();
    vault.rebuild().unwrap();

    let scene = vault.compute_layout(false, false).unwrap();
    let changes = |id: &str| {
        let node = scene.nodes.iter().find(|n| n.node_id == id).unwrap();
        node.status_changes
            .iter()
            .map(|change| (change.day.as_str(), change.status.as_str()))
            .collect::<Vec<_>>()
    };
    assert_eq!(changes("late"), [("2026-01-04", "falsified")]);
    assert_eq!(
        changes("first"),
        [("2026-01-04", "stale"), ("2026-01-07", "active")]
    );
    assert_eq!(
        changes("both"),
        [("2026-01-04", "stale"), ("2026-01-08", "falsified")]
    );
    assert_eq!(changes("cycle"), [("2026-01-04", "stale")]);
}
