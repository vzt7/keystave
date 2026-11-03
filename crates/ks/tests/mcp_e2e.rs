use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::{json, Value};
use tempfile::TempDir;

#[test]
fn test_m1_exit_gate_4_mcp_stdio_end_to_end_closed_loop() {
    let tmp = TempDir::new().unwrap();
    let vault_path = tmp.path();

    let ks_bin = env!("CARGO_BIN_EXE_ks");

    // 1. Run `ks init <vault>`
    let init_out = Command::new(ks_bin)
        .arg("init")
        .arg(vault_path)
        .output()
        .expect("Failed to execute ks init");
    assert!(init_out.status.success());

    // 2. Spawn `ks mcp --vault <vault>` over stdio and simulate Claude Code (`cc`) E2E session
    let mut child = Command::new(ks_bin)
        .arg("mcp")
        .arg("--vault")
        .arg(vault_path)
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
        // Step C: User tells Claude Code about 老张 proposing a partnership with oral 15% equity promise;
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
                            "node_type": "fact",
                            "event_time": "2026-10-15",
                            "entities": ["老张"],
                            "content": "老张口头承诺给15%干股，催促本周先交付核心算法原型"
                        },
                        {
                            "id": "d-201",
                            "node_type": "decision",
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
        "io.modelcontextprotocol/clientInfo": { "name": "claude-code", "version": "test" },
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
        lines[5]["error"]["code"], -32022,
        "a handshake client is told which version to speak"
    );

    // Verify Step B: 5 MCP tools exposed
    let tools = lines[1]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 5);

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

    // Verify Step D: `cases/2026-zhang-partnership.md` written on disk
    let new_case_md =
        std::fs::read_to_string(vault_path.join("cases/2026-zhang-partnership.md")).unwrap();
    assert!(new_case_md.contains("- [fact] #f-201 @2026-10-15 @老张"));
    assert!(new_case_md.contains("- [decision] #d-201 @2026-10-15 @老张"));
    assert!(new_case_md.contains("  - <- causes: #f-201"));
    assert!(new_case_md.contains("  - -> links: #prin-001, #prin-002"));

    // Verify Step E: `keystave_overview` shows 2 cases and @老张 / @W女士 entities
    let overview_data = &lines[4]["result"]["structuredContent"];
    assert_eq!(overview_data["total_cases"], 2);
}
