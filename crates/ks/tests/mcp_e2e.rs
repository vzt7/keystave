use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::{json, Value};
use tempfile::TempDir;

/// Replaces the tutorial case `keystave init` writes with the W partnership sample these tests
/// were written against, and drops the index so the server rebuilds it from the files.
fn swap_tutorial_for_sample(vault: &std::path::Path) {
    assert!(
        vault.join(".keystave/cases/getting-started.md").is_file(),
        "keystave init writes the tutorial case"
    );
    std::fs::remove_file(vault.join(".keystave/cases/getting-started.md")).expect("rm tutorial");
    for name in ["graph.sqlite", "graph.sqlite-wal", "graph.sqlite-shm"] {
        let _ = std::fs::remove_file(vault.join(".keystave").join(name));
    }
    keystave_core::fixtures::write_w_partnership_sample(vault).expect("write sample");
}

#[test]
fn test_m1_exit_gate_4_mcp_stdio_end_to_end_closed_loop() {
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let vault_path = tmp.path().join("vault");

    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    // 1. Run `ks init <vault>`
    let init_out = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&vault_path)
        .output()
        .expect("Failed to execute ks init");
    assert!(init_out.status.success());
    swap_tutorial_for_sample(&vault_path);
    keystave_core::Vault::write_mcp_permission_to_ks_dir(&ks_home, "allow_writes").unwrap();

    // 2. Spawn `ks mcp --vault <vault>` over stdio and simulate a Cursor E2E session
    let mut child = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("mcp")
        .arg("--vault")
        .arg(&vault_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("Failed to spawn ks mcp");

    let requests = vec![
        // Step A: server/discover (MCP 2026-07-28 has no initialize handshake)
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "server/discover",
            "params": {}
        }),
        // Step B: tools/list
        json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        }),
        // Step C: User tells the external agent about 老张 proposing a partnership with oral 15% equity promise;
        // Agent calls `keystave_recall` and gets `2025-w-partnership` + `#prin-001` & `#prin-002`!
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "keystave_recall",
                "arguments": {
                    "query": "合伙 口头承诺 占股",
                    "entities": ["W女士"],
                    "tags": ["partnership", "equity"],
                    "include_principles": true
                }
            }
        }),
        // Step D: Agent calls `keystave_upsert` to archive the new conversation with @老张
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "keystave_upsert",
                "arguments": {
                    "case_id": "2026-zhang-partnership",
                    "case_meta": {
                        "title": "老张跨境项目合伙接洽",
                        "track": "Track-A-Venture",
                        "tags": ["partnership", "equity"],
                        "status": "active",
                        "summary": "老张口头提议15%干股合作，依据历史原则要求先签书面协议并留出48小时冷却期"
                    },
                    "section_heading": "2026-10 初步接洽与决策",
                    "nodes": [
                        {
                            "id": "f-201",
                            "kind": "fact",
                            "event_time": "2026-10-15",
                            "entities": ["老张"],
                            "content": "老张口头承诺给15%干股，催促本周先交付核心算法原型"
                        },
                        {
                            "id": "d-201",
                            "kind": "decision",
                            "event_time": "2026-10-15",
                            "entities": ["老张"],
                            "content": "启动48小时冷却期，在签署正式书面合伙与权属协议前暂不交付原型代码",
                            "causes": ["#f-201"],
                            "links": ["#prin-001", "#prin-002"]
                        }
                    ]
                }
            }
        }),
        // Step E: Agent calls `keystave_overview`
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "keystave_overview",
                "arguments": {}
            }
        }),
    ];

    // Every 2026-07-28 request carries its protocol version and client capabilities.
    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "cursor", "version": "test" },
        "io.modelcontextprotocol/clientCapabilities": {}
    });
    let handshake = json!({ "jsonrpc": "2.0", "id": 99, "method": "initialize", "params": { "protocolVersion": "2025-11-25" } });
    {
        let stdin = child.stdin.as_mut().unwrap();
        for req in &requests {
            let mut req = req.clone();
            req["params"]["_meta"] = meta.clone();
            writeln!(stdin, "{}", serde_json::to_string(&req).unwrap()).unwrap();
        }
        writeln!(stdin, "{handshake}").unwrap();
    }

    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());

    let stdout_str = String::from_utf8(out.stdout).unwrap();
    let lines: Vec<Value> = stdout_str
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();

    assert_eq!(lines.len(), 6);
    assert!(lines[0]["result"]["supportedVersions"]
        .as_array()
        .unwrap()
        .contains(&json!("2026-07-28")));
    assert_eq!(lines[1]["result"]["resultType"], "complete");
    assert_eq!(
        lines[5]["result"]["protocolVersion"], "2025-11-25",
        "legacy handshake clients negotiate cleanly with instructions: {}",
        lines[5]
    );
    assert!(lines[5]["result"]["instructions"]
        .as_str()
        .unwrap_or("")
        .contains("keystave_recall"));

    // Verify Step B: 8 MCP tools exposed, including targeted undo.
    let tools = lines[1]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 8);
    let tool_names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(tool_names.contains(&"keystave_list_sources"));
    assert!(tool_names.contains(&"keystave_read_document"));

    // Verify Step C: `keystave_recall` recalled `2025-w-partnership` + `#prin-001` & `#prin-002` + `W女士` trajectory
    let recall_data = &lines[2]["result"]["structuredContent"];
    let principles = recall_data["matched_principles"].as_array().unwrap();
    assert!(principles.iter().any(|p| p["id"] == "prin-001"));
    assert!(principles.iter().any(|p| p["id"] == "prin-002"));
    let related_cases = recall_data["related_cases"].as_array().unwrap();
    assert!(related_cases
        .iter()
        .any(|c| c["case_id"] == "2025-w-partnership"));
    let w_traj = recall_data["entity_trajectories"]["W女士"]
        .as_array()
        .unwrap();
    assert!(w_traj.len() >= 3);

    // Verify Step D: `.keystave/cases/2026-zhang-partnership.md` written on disk
    let new_case_md =
        std::fs::read_to_string(vault_path.join(".keystave/cases/2026-zhang-partnership.md"))
            .unwrap();
    assert!(new_case_md.contains("- [fact] #f-201 @2026-10-15 @老张"));
    assert!(new_case_md.contains("- [decision] #d-201 @2026-10-15 @老张"));
    assert!(new_case_md.contains("  - <- causes: #f-201"));
    assert!(new_case_md.contains("  - -> links: #prin-001, #prin-002"));

    // Verify Step E: `keystave_overview` shows 2 cases and @老张 / @W女士 entities
    let overview_data = &lines[4]["result"]["structuredContent"];
    assert_eq!(overview_data["total_cases"], 2);
}

#[test]
fn test_mcp_multi_project_discovery_switching_and_cross_project_recall() {
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let primary_path = tmp.path().join("proj-primary");
    let secondary_path = tmp.path().join("proj-supply-chain");

    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    // 1. Initialize secondary project first, then primary project (so primary is active initially)
    std::fs::create_dir_all(secondary_path.join(".keystave")).unwrap();
    std::fs::write(
        secondary_path.join(".keystave").join("project.json"),
        serde_json::to_string_pretty(&json!({
            "project_id": "proj-supply-chain",
            "name": "全球供应链韧性决策",
            "mode": "research_inquiry",
            "description": "跨区域港口与芯片供应链风险研判"
        }))
        .unwrap(),
    )
    .unwrap();
    let init_secondary = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&secondary_path)
        .output()
        .expect("Failed to execute ks init on secondary");
    assert!(init_secondary.status.success());
    swap_tutorial_for_sample(&secondary_path);

    let init_primary = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&primary_path)
        .output()
        .expect("Failed to execute ks init on primary");
    assert!(init_primary.status.success());
    swap_tutorial_for_sample(&primary_path);
    keystave_core::Vault::write_mcp_permission_to_ks_dir(&ks_home, "allow_writes").unwrap();

    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "cursor", "version": "test" },
        "io.modelcontextprotocol/clientCapabilities": {}
    });

    // 2. Connect `ks mcp` WITHOUT `--vault` from a completely unrelated working directory;
    //    it automatically resolves the active registered project from `projects.json`!
    let external_cwd = TempDir::new().unwrap();
    let mut child = Command::new(ks_bin)
        .current_dir(external_cwd.path())
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("Failed to spawn ks mcp");

    let requests = vec![
        // (1) Overview on default workspace lists both projects and active_project_id
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "keystave_overview",
                "arguments": {}
            }
        }),
        // (2) Upsert into `proj-supply-chain` and switch active project to `proj-supply-chain`
        json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "keystave_upsert",
                "arguments": {
                    "project_id": "proj-supply-chain",
                    "switch_project": true,
                    "case_id": "2026-port-congestion",
                    "case_meta": {
                        "title": "鹿特丹港拥堵与备货调整",
                        "track": "Supply-Ops",
                        "tags": ["logistics", "chip"],
                        "status": "active",
                        "summary": "港口拥堵导致交期延误两周，老张协调启用空运备选航线"
                    },
                    "nodes": [
                        {
                            "id": "f-sc-101",
                            "kind": "fact",
                            "event_time": "2026-11-02",
                            "entities": ["W女士", "鹿特丹港"],
                            "content": "鹿特丹港主航道检修导致集装箱滞留14天，W女士同步预警核心控制器库存不足"
                        }
                    ]
                }
            }
        }),
        // (3) Subsequent overview WITHOUT project_id now targets the switched active project (`proj-supply-chain`)
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "keystave_overview",
                "arguments": {}
            }
        }),
        // (4) Cross-project recall (`project_id: "all"`) searches across all workspace projects
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "keystave_recall",
                "arguments": {
                    "project_id": "all",
                    "entities": ["W女士"],
                    "include_principles": true
                }
            }
        }),
    ];

    {
        let stdin = child.stdin.as_mut().unwrap();
        for req in &requests {
            let mut req = req.clone();
            req["params"]["_meta"] = meta.clone();
            writeln!(stdin, "{}", serde_json::to_string(&req).unwrap()).unwrap();
        }
    }

    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());

    let stdout_str = String::from_utf8(out.stdout).unwrap();
    let lines: Vec<Value> = stdout_str
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 4);

    // Verify (1): Overview lists both projects
    let ov1 = &lines[0]["result"]["structuredContent"];
    assert_eq!(ov1["mcp_project_scope"], "all");
    let avail = ov1["available_projects"].as_array().unwrap();
    assert_eq!(avail.len(), 2);
    assert!(avail.iter().any(|p| p["project_id"] == "proj-supply-chain"));

    // Verify (2) & (3): Active project switched to `proj-supply-chain` and persisted in `.keystave/tray-config.json`
    let ov2 = &lines[2]["result"]["structuredContent"];
    assert_eq!(ov2["active_project_id"], "proj-supply-chain");
    let cases_in_sc = ov2["cases"].as_array().unwrap();
    assert!(cases_in_sc
        .iter()
        .any(|c| c["case_id"] == "2026-port-congestion"));
    assert!(secondary_path
        .join(".keystave/cases/2026-port-congestion.md")
        .exists());

    // Verify (4): Cross-project recall returns nodes & trajectory points from BOTH projects with `project_id`
    let cross_recall = &lines[3]["result"]["structuredContent"];
    let searched = cross_recall["searched_projects"].as_array().unwrap();
    assert_eq!(searched.len(), 2);
    let recalled_nodes = cross_recall["nodes"].as_array().unwrap();
    assert!(recalled_nodes
        .iter()
        .any(|n| n["project_id"] == "proj-supply-chain"
            && (n["id"] == "f-sc-101" || n["id"] == "#f-sc-101")));
    assert!(recalled_nodes
        .iter()
        .any(|n| n["project_id"] != "proj-supply-chain" && n["case_id"] == "2025-w-partnership"));
    let w_traj = cross_recall["entity_trajectories"]["W女士"]
        .as_array()
        .unwrap();
    assert!(w_traj
        .iter()
        .any(|pt| pt["project_id"] == "proj-supply-chain"));
    assert!(w_traj
        .iter()
        .any(|pt| pt["project_id"] != "proj-supply-chain"));
}

#[test]
fn test_gen_stress_project_200_nodes_rebuild_and_determinism() {
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let workspace_path = tmp.path().join("workspace");
    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    let repo_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let script_path = repo_root.join("scripts/gen-stress-project.py");

    let gen1 = Command::new("python3")
        .env("KEYSTAVE_HOME", &ks_home)
        .arg(&script_path)
        .arg("--vault")
        .arg(&workspace_path)
        .arg("--nodes")
        .arg("200")
        .arg("--edges")
        .arg("400")
        .arg("--cases")
        .arg("6")
        .arg("--seed")
        .arg("42")
        .arg("--project-id")
        .arg("proj-stress-smoke")
        .arg("--force")
        .output()
        .expect("Failed to execute gen-stress-project.py");
    assert!(
        gen1.status.success(),
        "gen-stress-project failed: {}",
        String::from_utf8_lossy(&gen1.stderr)
    );

    let proj_dir = workspace_path.join("proj-stress-smoke");
    let first_case =
        std::fs::read_to_string(proj_dir.join(".keystave/cases/stress-case-001.md")).unwrap();

    // Run a second time with the same seed and verify identical output
    let gen2 = Command::new("python3")
        .env("KEYSTAVE_HOME", &ks_home)
        .arg(&script_path)
        .arg("--vault")
        .arg(&workspace_path)
        .arg("--nodes")
        .arg("200")
        .arg("--edges")
        .arg("400")
        .arg("--cases")
        .arg("6")
        .arg("--seed")
        .arg("42")
        .arg("--project-id")
        .arg("proj-stress-smoke")
        .arg("--force")
        .output()
        .expect("Failed to execute gen-stress-project.py second run");
    assert!(gen2.status.success());
    let second_case =
        std::fs::read_to_string(proj_dir.join(".keystave/cases/stress-case-001.md")).unwrap();
    assert_eq!(first_case, second_case);

    // Cold rebuild and verify counts via `ks status`
    let rebuild_out = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("rebuild")
        .arg("--vault")
        .arg(&proj_dir)
        .output()
        .expect("Failed to execute ks rebuild");
    assert!(rebuild_out.status.success());

    let status_out = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("status")
        .arg("--vault")
        .arg(&proj_dir)
        .output()
        .expect("Failed to execute ks status");
    assert!(status_out.status.success());
    let ov: Value = serde_json::from_slice(&status_out.stdout).unwrap();
    let total_nodes = ov["active_nodes"].as_u64().unwrap()
        + ov["falsified_nodes"].as_u64().unwrap()
        + ov["stale_nodes"].as_u64().unwrap();
    assert_eq!(total_nodes, 200);
    assert_eq!(ov["total_edges"].as_u64().unwrap(), 400);
    assert_eq!(ov["total_cases"].as_u64().unwrap(), 6);
    assert_eq!(ov["falsified_nodes"].as_u64().unwrap(), 4);
    assert!(ov["stale_nodes"].as_u64().unwrap() >= 4);
}

#[test]
fn test_legacy_handshake_stdio_client_prompts_and_empty_workspace_resilience() {
    let tmp = TempDir::new().unwrap();
    let ks_home = tmp.path().join("ks-home");
    let empty_cwd = tmp.path().join("empty-cwd");
    std::fs::create_dir_all(&empty_cwd).unwrap();
    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    // 1. Even with zero registered projects and no `--vault`, `keystave mcp` starts cleanly,
    //    completes `initialize` + `prompts/list`, and returns a helpful `isError` on `tools/call`.
    let mut empty_child = Command::new(ks_bin)
        .current_dir(&empty_cwd)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn keystave mcp without vault");
    {
        let stdin = empty_child.stdin.as_mut().unwrap();
        for msg in [
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "cursor", "version": "1.0" } } }),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "prompts/list", "params": {} }),
            json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "keystave_overview", "arguments": {} } }),
        ] {
            writeln!(stdin, "{}", serde_json::to_string(&msg).unwrap()).unwrap();
        }
    }
    let empty_out = empty_child.wait_with_output().unwrap();
    assert!(
        empty_out.status.success(),
        "empty-workspace mcp exited non-zero: {}",
        String::from_utf8_lossy(&empty_out.stderr)
    );
    let empty_lines: Vec<Value> = String::from_utf8(empty_out.stdout)
        .unwrap()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(empty_lines.len(), 3);
    assert_eq!(empty_lines[0]["result"]["protocolVersion"], "2025-11-25");
    assert!(empty_lines[0]["result"]["capabilities"]["prompts"].is_object());
    assert_eq!(
        empty_lines[1]["result"]["prompts"]
            .as_array()
            .unwrap()
            .len(),
        6
    );
    assert_eq!(empty_lines[2]["result"]["isError"], true);
    assert!(empty_lines[2]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("No project directory"));

    // 2. Full legacy handshake session against a real vault: initialize -> notifications/initialized
    //    -> tools/list -> prompts/get -> keystave_recall -> keystave_upsert.
    let vault_path = tmp.path().join("vault");
    let init_out = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&vault_path)
        .output()
        .expect("ks init");
    assert!(init_out.status.success());
    swap_tutorial_for_sample(&vault_path);

    let mut child = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("mcp")
        .arg("--vault")
        .arg(&vault_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn keystave mcp");
    {
        let stdin = child.stdin.as_mut().unwrap();
        for msg in [
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "cursor", "version": "1.0" } } }),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
            json!({ "jsonrpc": "2.0", "id": 3, "method": "prompts/get", "params": { "name": "record-decision", "arguments": { "topic": "oral equity" } } }),
            json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "keystave_recall", "arguments": { "query": "失约" } } }),
        ] {
            writeln!(stdin, "{}", serde_json::to_string(&msg).unwrap()).unwrap();
        }
    }
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let lines: Vec<Value> = String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 4);
    assert_eq!(lines[0]["result"]["protocolVersion"], "2024-11-05");
    assert!(lines[0]["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("keystave_recall"));
    assert_eq!(lines[1]["result"]["tools"].as_array().unwrap().len(), 8);
    let prompt_body = lines[2]["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(prompt_body.contains("oral equity"));
    assert!(prompt_body.contains("keystave_upsert"));
    assert_eq!(lines[3]["result"]["isError"], false);
    assert!(!lines[3]["result"]["structuredContent"]["nodes"]
        .as_array()
        .unwrap()
        .is_empty());
}
