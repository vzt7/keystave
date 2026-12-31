#[cfg(test)]
mod config_write_tests {
    use std::collections::BTreeSet;

    use super::super::config::default_mode_id;
    use super::super::*;
    use crate::{
        BranchWhatIfRequest, MutationFileSnapshot, NodeClass, RecallRequest, UpsertNodeInput,
        MAIN_BRANCH,
    };

    #[test]
    fn agent_permission_round_trips_and_tolerates_typos() {
        let tmp = tempfile::tempdir().expect("tempdir");
        Vault::init(tmp.path()).expect("init");
        assert_eq!(
            Vault::read_agent_permission_from_root(tmp.path()),
            DEFAULT_AGENT_PERMISSION
        );

        Vault::write_mcp_http_token_to_root(tmp.path(), "tok-agent").expect("token");
        Vault::write_agent_permission_to_root(tmp.path(), "confirm_writes").expect("write");
        assert_eq!(
            Vault::read_agent_permission_from_root(tmp.path()),
            "confirm_writes"
        );
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some("tok-agent"),
            "other sections survive"
        );
        assert!(Vault::write_agent_permission_to_root(tmp.path(), "root").is_err());

        let config = tmp.path().join(".keystave/config.toml");
        let raw = fs::read_to_string(&config).unwrap();
        fs::write(&config, raw.replace("confirm_writes", "confirm_writez")).unwrap();
        assert_eq!(
            Vault::read_agent_permission_from_root(tmp.path()),
            DEFAULT_AGENT_PERMISSION
        );
    }

    #[test]
    fn default_theme_write_keeps_the_other_sections() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        Vault::write_mcp_http_token_to_root(tmp.path(), "tok-123").expect("write token");
        Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").expect("write perm");

        Vault::write_default_theme_to_root(tmp.path(), "oasis").expect("write theme");

        let raw = fs::read_to_string(tmp.path().join(".keystave").join("config.toml"))
            .expect("read config");
        assert!(
            !raw.contains("tok-123"),
            "MCP bearer token must never be serialized into config.toml:\n{raw}"
        );
        let cfg: VaultConfigFile = toml::from_str(&raw).expect("parse config");
        assert_eq!(cfg.vault.default_theme, "oasis");
        assert_eq!(cfg.vault.default_mode, default_mode_id());
        assert_eq!(cfg.mcp.permission, "confirm_writes");
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some("tok-123"),
            "MCP bearer token survives in the dedicated secret store"
        );
    }

    #[test]
    fn default_theme_write_refuses_an_unparseable_config() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let ks_dir = tmp.path().join(".keystave");
        fs::create_dir_all(&ks_dir).expect("mkdir");
        fs::write(ks_dir.join("config.toml"), "[vault\nbroken").expect("write broken config");

        assert!(Vault::write_default_theme_to_root(tmp.path(), "sky").is_err());
        let raw = fs::read_to_string(ks_dir.join("config.toml")).expect("read config");
        assert_eq!(raw, "[vault\nbroken");
    }

    #[test]
    fn colocated_init_keeps_root_clean_and_skips_tutorial_when_sources_exist() {
        let empty = tempfile::TempDir::new().expect("tempdir");
        let v_empty = Vault::init(empty.path()).expect("init empty");
        assert!(!empty.path().join("cases").exists());
        assert!(!empty.path().join("principles").exists());
        assert!(!empty.path().join("sources").exists());
        assert!(!empty.path().join(".gitignore").exists());
        assert!(empty.path().join(".keystave/.gitignore").is_file());
        assert!(empty
            .path()
            .join(".keystave/cases/getting-started.md")
            .is_file());
        assert_eq!(v_empty.overview().expect("overview").total_cases, 1);

        let existing = tempfile::TempDir::new().expect("tempdir");
        fs::create_dir_all(existing.path().join("docs/arch")).expect("mkdir");
        fs::write(existing.path().join("docs/arch/rfc.md"), "# RFC\n").expect("write note");
        fs::create_dir_all(existing.path().join("empty-drafts")).expect("mkdir empty");
        fs::write(existing.path().join(".gitignore"), "ignored_dir/\n").expect("write gitignore");
        fs::create_dir_all(existing.path().join("ignored_dir")).expect("mkdir ignored");
        fs::write(existing.path().join("ignored_dir/skip.md"), "# Skip\n").expect("write ignored");
        for dir in ["node_modules/pkg", "target", "docs/dist", "docs/.obsidian"] {
            let generated = existing.path().join(dir);
            fs::create_dir_all(&generated).expect("mkdir excluded");
            fs::write(generated.join("README.md"), "# Generated\n").unwrap();
        }

        let v_existing = Vault::init(existing.path()).expect("init existing");
        assert!(!existing
            .path()
            .join(".keystave/cases/getting-started.md")
            .exists());
        assert_eq!(v_existing.overview().expect("overview").total_cases, 0);

        let scan = scan_source_tree(existing.path()).expect("scan");
        assert_eq!(scan.files, vec!["sources/docs/arch/rfc.md"]);
        assert_eq!(scan.dirs, vec!["docs", "docs/arch", "empty-drafts"]);
        assert_eq!(
            v_existing
                .source_inventory_summary(10)
                .unwrap()
                .total_sources,
            1
        );
    }

    #[test]
    fn multi_file_principle_promotion_and_citation_rewrite_undo_cleanly() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let mut vault = Vault::init_bare(tmp.path()).expect("init");
        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "arch-review".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: Some("Notes".to_string()),
                    nodes: vec![
                        UpsertNodeInput {
                            id: "f-01".to_string(),
                            kind: "fact".to_string(),
                            event_time: Some("2026-06-01".to_string()),
                            content: "RFC cited".to_string(),
                            sources: vec![
                                "sources/drafts/rfc.md#L10-L24 \"Storage section\"".to_string()
                            ],
                            ..Default::default()
                        },
                        UpsertNodeInput {
                            id: "g-cand".to_string(),
                            kind: "principle".to_string(),
                            content: "Never block the WAL checkpoint thread".to_string(),
                            causes: vec!["#f-01".to_string()],
                            ..Default::default()
                        },
                    ],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("upsert");

        // Promote #g-cand to principles/core-principles.md
        let prom = vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "arch-review".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: None,
                    nodes: vec![],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec!["#g-cand".to_string()],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("promote");
        assert_eq!(prom.upserted_principle_ids, vec!["prin-g-cand".to_string()]);
        assert_eq!(vault.overview().unwrap().total_principles, 1);

        // Undo restores BOTH `cases/arch-review.md` and `principles/core-principles.md`
        vault.undo().expect("undo promotion");
        assert_eq!(vault.overview().unwrap().total_principles, 0);
        let recalled = vault
            .recall(&RecallRequest {
                case_ids: vec!["arch-review".to_string()],
                ..Default::default()
            })
            .unwrap();
        assert!(recalled
            .nodes
            .iter()
            .any(|n| n.id == "g-cand" && n.is_principle_candidate));
    }

    #[test]
    fn what_if_incremental_files_survive_rebuild_and_enforce_baseline_changed_and_version_guards() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let gitignore_path = tmp.path().join(".keystave/.gitignore");
        fs::create_dir_all(gitignore_path.parent().unwrap()).expect("mkdir .keystave");
        fs::write(&gitignore_path, "custom-user-rule.tmp\n").expect("write custom gitignore");

        let mut vault = Vault::init_bare(tmp.path()).expect("init bare");
        let gi_after_init = fs::read_to_string(&gitignore_path).expect("read gitignore");
        assert!(gi_after_init.contains("custom-user-rule.tmp"));
        assert!(gi_after_init.contains("# >>> keystave managed"));
        assert!(gi_after_init.contains("# <<< keystave managed"));

        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "wi-case".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: Some("Flow".to_string()),
                    nodes: vec![
                        UpsertNodeInput {
                            id: "f-01".to_string(),
                            kind: "fact".to_string(),
                            event_time: Some("2026-06-01".to_string()),
                            content: "Primary baseline fact".to_string(),
                            ..Default::default()
                        },
                        UpsertNodeInput {
                            id: "d-02".to_string(),
                            kind: "decision".to_string(),
                            event_time: Some("2026-06-02".to_string()),
                            content: "Initial plan".to_string(),
                            causes: vec!["#f-01".to_string()],
                            ..Default::default()
                        },
                    ],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("seed mainline");

        // Nested what-if branches are refused
        assert!(vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: "what-if/nested".to_string(),
                parent_branch_id: "what-if/alt".to_string(),
                pivot_node_id: "#f-01".to_string(),
                case_id: "wi-case".to_string(),
                title: "Nested".to_string(),
                hypothesis: "Unsupported".to_string(),
                nodes: vec![],
            })
            .is_err());

        vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: "what-if/alt".to_string(),
                parent_branch_id: MAIN_BRANCH.to_string(),
                pivot_node_id: "#f-01".to_string(),
                case_id: "wi-case".to_string(),
                title: "Alt Branch".to_string(),
                hypothesis: "Test incremental replay".to_string(),
                nodes: vec![UpsertNodeInput {
                    id: "d-alt".to_string(),
                    kind: "decision".to_string(),
                    event_time: Some("2026-06-03".to_string()),
                    content: "Take alternative option".to_string(),
                    supports: vec!["#f-01".to_string()],
                    falsifies: vec!["#d-02".to_string()],
                    ..Default::default()
                }],
            })
            .expect("create what-if branch");

        let wi_file = tmp.path().join(".keystave/what-if/alt.md");
        assert!(wi_file.is_file(), "what-if file must exist on disk");

        // Cold rebuild replays `.keystave/what-if/alt.md` cleanly
        let _ = vault.rebuild().expect("rebuild");
        let ov_rebuilt = vault.overview().expect("overview");
        let detail = ov_rebuilt
            .what_if_details
            .iter()
            .find(|d| d.branch_id == "what-if/alt")
            .expect("rebuilt branch detail");
        assert!(!detail.baseline_changed);
        assert_eq!(detail.node_count, 1);

        // Removing the pivot from main sets `baseline_changed = true` and blocks promote
        vault
            .delete_case_node("wi-case", "#f-01", "test")
            .expect("delete pivot");
        let ov_changed = vault.overview().expect("overview after pivot delete");
        assert!(
            ov_changed
                .what_if_details
                .iter()
                .find(|d| d.branch_id == "what-if/alt")
                .expect("detail")
                .baseline_changed
        );
        assert!(vault
            .promote_what_if_branch("what-if/alt", "wi-case", "test")
            .expect_err("promote must fail when pivot disappeared")
            .to_string()
            .contains("baseline_changed"));

        // Undo restores `#f-01`, clears `baseline_changed`, and allows promote + multi-file undo
        vault.undo().expect("undo pivot delete");
        let ov_restored = vault.overview().expect("overview restored");
        assert!(
            !ov_restored
                .what_if_details
                .iter()
                .find(|d| d.branch_id == "what-if/alt")
                .expect("detail")
                .baseline_changed
        );

        vault
            .promote_what_if_branch("what-if/alt", "wi-case", "test")
            .expect("promote succeeds");
        assert!(!wi_file.exists(), "promote removes what-if file");
        let case_md = fs::read_to_string(tmp.path().join(".keystave/cases/wi-case.md")).unwrap();
        assert!(case_md.contains("#d-alt"));

        vault.undo().expect("undo promote");
        assert!(wi_file.is_file(), "undo promote restores what-if file");
        let case_md_after_undo =
            fs::read_to_string(tmp.path().join(".keystave/cases/wi-case.md")).unwrap();
        assert!(!case_md_after_undo.contains("#d-alt"));

        // Forward-version read-only guard on `.keystave/project.json` (`keystave.format = 99`)
        let pj_path = tmp.path().join(".keystave/project.json");
        let mut pj_val: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&pj_path).unwrap()).unwrap();
        pj_val["keystave"] = serde_json::json!({ "format": 99, "written_by": "future-keystave" });
        let pj_future_raw = serde_json::to_string_pretty(&pj_val).unwrap();
        fs::write(&pj_path, &pj_future_raw).unwrap();

        let mut ro_vault = Vault::open(tmp.path()).expect("open future-format vault");
        assert!(ro_vault.is_read_only_newer_format());
        assert!(ro_vault
            .delete_case_node("wi-case", "#f-01", "test")
            .is_err());
        assert!(ro_vault
            .branch_what_if(&BranchWhatIfRequest {
                branch_id: "what-if/blocked".to_string(),
                parent_branch_id: MAIN_BRANCH.to_string(),
                pivot_node_id: "#f-01".to_string(),
                case_id: "wi-case".to_string(),
                title: "Blocked".to_string(),
                hypothesis: "Blocked".to_string(),
                nodes: vec![],
            })
            .is_err());
        assert_eq!(fs::read_to_string(&pj_path).unwrap(), pj_future_raw);
    }

    #[test]
    fn mode_preview_apply_classify_undo_and_streamlined_lint() {
        let tmp = tempfile::TempDir::new().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();

        let case_md = r#"---
case_id: lint-case
title: Lint Case
track: eng
---

## 2026-06-01
- [fact] #f-1 Observed latency spike
  - <- causes: #c-rev
- [claim] #c-rev Latency caused by claim reversing grounding
  - <- causes: #f-1
- [question] #q-1 Open question on cache miss
- [decision] #d-orphan Unbacked active decision
- [outcome] #o-orphan Disconnected outcome
- [goal] #g-orphan Isolated active goal
- [claim] #c-stale (settled) Settled claim invalidated later
- [fact] #f-falsifies Bad falsify on question
  - ! falsifies: #q-1, #c-stale
- [claim] #c-self Self loop claim
  - -> links: #c-self
"#;
        let case_path = tmp.path().join(".keystave/cases/lint-case.md");
        fs::write(&case_path, case_md).unwrap();
        vault.sync_file(&case_path).unwrap();

        let findings = vault.lint_findings(MAIN_BRANCH).unwrap();
        let codes: BTreeSet<String> = findings.iter().map(|f| f.code.clone()).collect();
        assert!(codes.contains("decision_without_grounds"), "{codes:?}");
        assert!(codes.contains("settled_but_stale"), "{codes:?}");
        assert!(codes.contains("outcome_orphan"), "{codes:?}");
        assert!(codes.contains("goal_without_path"), "{codes:?}");
        assert!(codes.contains("reversed_evidence_grounding"), "{codes:?}");
        assert!(codes.contains("falsifies_question"), "{codes:?}");
        assert!(codes.contains("self_loop_edge"), "{codes:?}");

        // `decision -> evidence` must NEVER trigger `reversed_evidence_grounding`:
        let md_dec_ev = r#"---
case_id: dec-ev
title: Decision to Evidence
track: eng
---

## 2026-06-02
- [fact] #e-src Ground truth metric
- [decision] #d-good Run canary rollout
  - <- supports: #e-src
- [evidence] #e-new Post-canary measurement
  - <- causes: #d-good
"#;
        let dec_path = tmp.path().join(".keystave/cases/dec-ev.md");
        fs::write(&dec_path, md_dec_ev).unwrap();
        vault.sync_file(&dec_path).unwrap();
        let findings_after_dec = vault.lint_findings(MAIN_BRANCH).unwrap();
        assert!(!findings_after_dec
            .iter()
            .any(|f| f.code == "reversed_evidence_grounding"
                && f.case_id.as_deref() == Some("dec-ev")));

        // Write clean test with custom unclassified kind & preview/apply/undo
        let home_tmp = tempfile::TempDir::new().unwrap();
        let home_dir = home_tmp.path();
        let custom_yaml = r#"
schema: 1
id: med_triage
extends: _core
name: { zh: 医学分诊, en: Medical Triage }
kinds:
  病征: { class: evidence }
  鉴别: { class: claim }
"#;
        ModeSchema::save_user_library_mode_in_home(home_dir, custom_yaml).unwrap();

        let unc_case = r#"---
case_id: unc-case
title: Custom Kind Case
track: ops
---

## 2026-06-03
- [病征] #m-1 Elevated fever
"#;
        let unc_path = tmp.path().join(".keystave/cases/unc-case.md");
        fs::write(&unc_path, unc_case).unwrap();
        vault.sync_file(&unc_path).unwrap();

        let ov_before = vault.overview_with_findings(true).unwrap();
        assert!(ov_before
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "病征"));
        assert!(ov_before.schema_findings.is_some());

        let preview = vault
            .preview_mode_change("med_triage", None, Some(home_dir))
            .unwrap();
        assert!(preview.valid);
        assert_eq!(preview.newly_classified, 1);

        vault
            .apply_mode_schema("med_triage", None, Some(home_dir), "test")
            .unwrap();
        assert_eq!(vault.active_mode_id(), "med_triage");
        assert!(vault.overview().unwrap().unclassified_kinds.is_empty());

        // Undo reverts project.json, removes `.keystave/modes/med_triage.yml`, and reclassifies back to unclassified
        vault.undo().unwrap();
        assert_eq!(vault.active_mode_id(), "decision_os");
        assert!(!tmp.path().join(".keystave/modes/med_triage.yml").exists());
        assert!(vault
            .overview()
            .unwrap()
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "病征"));

        // Quick-classify adds [病征] to active decision_os mode and is undoable
        vault
            .classify_unclassified_kind(
                "病征",
                NodeClass::Evidence,
                None,
                Some("病征"),
                Some("Symptom"),
                Some(home_dir),
                "test",
            )
            .unwrap();
        assert!(vault.overview().unwrap().unclassified_kinds.is_empty());
        vault.undo().unwrap();
        assert!(vault
            .overview()
            .unwrap()
            .unclassified_kinds
            .iter()
            .any(|u| u.kind == "病征"));
    }

    #[test]
    fn user_version_1_sqlite_missing_branches_case_id_and_snapshot_json_upgrades_in_place() {
        let tmp = tempfile::TempDir::new().unwrap();
        let vault = Vault::init(tmp.path()).unwrap();
        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);

        // Simulate an earlier `user_version = 1` SQLite cache where `branches` lacked `case_id`
        // and `mutation_log` lacked `files_snapshot_json`, while keeping an existing log entry.
        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA user_version = 1;
                DROP TABLE branches;
                CREATE TABLE branches (
                    branch_id TEXT PRIMARY KEY,
                    parent_branch_id TEXT NOT NULL DEFAULT 'main',
                    pivot_node_id TEXT,
                    title TEXT NOT NULL,
                    hypothesis TEXT DEFAULT '',
                    created_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z'
                );
                INSERT INTO branches (branch_id, parent_branch_id, pivot_node_id, title, hypothesis, created_at)
                VALUES ('main', 'main', NULL, 'Sacred Timeline (Main)', 'Ground truth main timeline', '1970-01-01T00:00:00Z');

                DROP TABLE mutation_log;
                CREATE TABLE mutation_log (
                    mutation_id TEXT PRIMARY KEY,
                    case_id TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    source_channel TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    previous_markdown TEXT NOT NULL,
                    after_hash TEXT NOT NULL,
                    what_if_snapshot_json TEXT NOT NULL DEFAULT '',
                    undone INTEGER NOT NULL DEFAULT 0,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO mutation_log (mutation_id, case_id, file_path, source_channel, summary, previous_markdown, after_hash)
                VALUES ('mut-legacy-preserve', 'getting-started', 'cases/getting-started.md', 'mcp', 'Legacy entry', '', 'deadbeef');
                "#,
            )
            .unwrap();
        }

        let reopened = Vault::open(tmp.path()).expect("Vault::open must upgrade columns in place");
        let ov = reopened.overview().unwrap();
        assert!(ov.branches.contains(&MAIN_BRANCH.to_string()));
        let preserved_summary: String = reopened
            .db()
            .connection()
            .query_row(
                "SELECT summary FROM mutation_log WHERE mutation_id = 'mut-legacy-preserve'",
                [],
                |r| r.get(0),
            )
            .expect("in-place column upgrade must preserve existing mutation_log entries");
        assert_eq!(preserved_summary, "Legacy entry");
        reopened
            .db()
            .record_mutation_with_snapshots(
                "mut-after-upgrade",
                "getting-started",
                "cases/getting-started.md",
                "test",
                "After upgrade",
                "",
                &[MutationFileSnapshot {
                    rel_path: "cases/getting-started.md".to_string(),
                    previous_markdown: Some("# ok\n".to_string()),
                }],
                "cafebabe",
                "",
            )
            .expect("recording snapshot mutation succeeds after upgrade");
    }

    #[test]
    fn user_version_1_sqlite_with_incompatible_pre_v2_nodes_rebuilds_from_markdown() {
        let tmp = tempfile::TempDir::new().unwrap();
        let vault = Vault::init(tmp.path()).unwrap();
        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);

        // Simulate a pre-Schema-v2 `user_version = 1` DB (`nodes` had `layer`, no `class`/`maturity`/`rank`).
        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA user_version = 1;
                DROP TABLE nodes;
                CREATE TABLE nodes (
                    id TEXT NOT NULL,
                    branch_id TEXT NOT NULL DEFAULT 'main',
                    case_id TEXT NOT NULL,
                    layer INTEGER NOT NULL DEFAULT 1,
                    node_type TEXT NOT NULL DEFAULT 'fact',
                    content TEXT NOT NULL,
                    PRIMARY KEY (id, branch_id)
                );
                DROP TABLE nodes_fts;
                CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, branch_id UNINDEXED, case_id, content);
                "#,
            )
            .unwrap();
        }

        let rebuilt = Vault::open(tmp.path()).expect("incompatible user_version=1 cache rebuilds");
        assert!(!rebuilt.is_read_only_newer_format());
        let ov = rebuilt.overview().unwrap();
        assert!(ov.total_cases >= 1);
        assert!(ov.active_nodes >= 1);
    }

    #[test]
    fn sqlite_user_version_higher_than_current_opens_read_only_without_modifying_disk() {
        let tmp = tempfile::TempDir::new().unwrap();
        let vault = Vault::init(tmp.path()).unwrap();
        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);

        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 99;").unwrap();
        }

        let mut ro_vault = Vault::open(tmp.path()).expect("future SQLite opens read-only");
        assert!(ro_vault.is_read_only_newer_format());
        assert!(ro_vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "getting-started".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: None,
                    nodes: vec![UpsertNodeInput {
                        id: "blocked-01".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: None,
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: None,
                        invalidated_at: None,
                        content: "Should not write".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    }],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .is_err());

        let disk_ver: i32 = rusqlite::Connection::open(&sqlite_path)
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(disk_ver, 99);
    }

    #[test]
    fn clear_mutation_log_removes_history_without_touching_markdown_and_guards_readonly() {
        let tmp = tempfile::TempDir::new().unwrap();
        let mut vault = Vault::init(tmp.path()).unwrap();
        vault
            .upsert(
                &UpsertCaseRequest {
                    case_id: "clear-test".to_string(),
                    case_meta: None,
                    branch_id: MAIN_BRANCH.to_string(),
                    section_heading: None,
                    nodes: vec![UpsertNodeInput {
                        id: "fact-clear-1".to_string(),
                        kind: "fact".to_string(),
                        maturity: None,
                        event_time: None,
                        entities: vec![],
                        is_folded: Some(false),
                        recorded_at: None,
                        invalidated_at: None,
                        content: "Keep this Markdown intact".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                        sources: vec![],
                    }],
                    principles_file: None,
                    principles: vec![],
                    promote_node_ids: vec![],
                    allow_replace_edges: false,
                },
                "test",
            )
            .expect("upsert succeeds");

        let case_path = tmp.path().join(".keystave/cases/clear-test.md");
        let md_before = fs::read_to_string(&case_path).expect("case markdown exists");
        let ov_before = vault.overview().expect("overview before clear");
        assert!(!ov_before.recent_mutations.is_empty());
        let active_before = ov_before.active_nodes;

        let deleted = vault
            .clear_mutation_log()
            .expect("clear_mutation_log succeeds");
        assert!(deleted >= 1);
        assert_eq!(
            vault.clear_mutation_log().expect("second clear returns 0"),
            0
        );

        let ov_after = vault.overview().expect("overview after clear");
        assert!(ov_after.recent_mutations.is_empty());
        assert_eq!(ov_after.active_nodes, active_before);
        assert_eq!(
            fs::read_to_string(&case_path).expect("case markdown still exists"),
            md_before
        );
        assert!(matches!(
            vault.undo(),
            Err(crate::KeystaveError::NothingToUndo)
        ));

        let sqlite_path = tmp.path().join(".keystave/graph.sqlite");
        drop(vault);
        {
            let conn = rusqlite::Connection::open(&sqlite_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 99;").unwrap();
        }
        let mut ro_vault = Vault::open(tmp.path()).expect("newer schema opens read-only");
        assert!(ro_vault.is_read_only_newer_format());
        assert!(ro_vault.clear_mutation_log().is_err());
    }
}

#[test]
fn future_mode_header_does_not_depend_on_legacy_kind_decoding() {
    use super::Vault;
    let temp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(temp.path()).unwrap();
    let mode = temp.path().join(".keystave/modes/decision_os.yml");
    let future = "---\n# future document\nkinds: 17\nschema: 99\n";
    std::fs::write(&mode, future).unwrap();
    assert!(v.is_read_only_newer_format());
    assert!(v.create_source_document("sources/test.md", "test").is_err());
    assert_eq!(std::fs::read_to_string(mode).unwrap(), future);
    assert!(!temp.path().join("test.md").exists());
}

#[cfg(unix)]
#[test]
fn a_moved_live_vault_cannot_write_alongside_a_replacement_index() {
    use super::Vault;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    let mut v = Vault::init_bare(&root).unwrap();
    std::fs::rename(&root, temp.path().join("moved")).unwrap();
    let replacement = Vault::init_bare(&root).unwrap();
    assert!(v
        .create_source_document("sources/wrong.md", "test")
        .is_err());
    assert!(!root.join("wrong.md").exists());
    assert!(!replacement.is_read_only_newer_format());
}

#[test]
fn layout_after_external_upgrade_is_computed_without_updating_the_index() {
    use super::Vault;
    let temp = tempfile::tempdir().unwrap();
    let mut v = Vault::init(temp.path()).unwrap();
    v.db()
        .connection()
        .execute_batch("PRAGMA user_version = 99")
        .unwrap();
    let before = v.db().connection().total_changes();
    let scene = v.compute_layout(true, true).unwrap();
    assert!(!scene.nodes.is_empty());
    assert_eq!(v.db().connection().total_changes(), before);
}

#[test]
fn an_incompatible_future_router_still_opens_as_read_only() {
    use super::Vault;
    let temp = tempfile::tempdir().unwrap();
    let mut v = Vault::init_bare(temp.path()).unwrap();
    let path = temp.path().join(".keystave/config.toml");
    let future = "schema = 99\n[router]\nmodel = { id = 'new' }\n";
    std::fs::write(&path, future).unwrap();
    assert!(v.is_read_only_newer_format());
    assert!(v
        .create_source_document("sources/blocked.md", "blocked")
        .is_err());
    drop(v);
    assert!(Vault::open(temp.path())
        .unwrap()
        .is_read_only_newer_format());
    assert_eq!(std::fs::read_to_string(path).unwrap(), future);
}
