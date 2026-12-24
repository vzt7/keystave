use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{json, Value};
use tempfile::TempDir;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates/")
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn datasets_root() -> PathBuf {
    repo_root().join("tests").join("datasets")
}

fn copy_dataset_into(ks_home: &Path, target_root: &Path, dataset_id: &str) {
    let ds = datasets_root().join(dataset_id);
    assert!(ds.is_dir(), "missing dataset {}", ds.display());

    let ks_dir = target_root.join(".keystave");
    for tier in ["cases", "principles"] {
        let dst = ks_dir.join(tier);
        if dst.is_dir() {
            fs::remove_dir_all(&dst).expect("clear tier");
        }
        fs::create_dir_all(&dst).expect("mkdir tier");
        let src = ds.join(tier);
        if src.is_dir() {
            let mut entries: Vec<_> = fs::read_dir(&src)
                .expect("read tier")
                .filter_map(|e| e.ok())
                .collect();
            entries.sort_by_key(|e| e.file_name());
            for entry in entries {
                if entry.path().extension().and_then(|s| s.to_str()) == Some("md") {
                    fs::copy(entry.path(), dst.join(entry.file_name())).expect("copy md");
                }
            }
        }
    }

    fs::create_dir_all(target_root).expect("mkdir target_root");
    for existing in fs::read_dir(target_root).expect("read root").flatten() {
        let p = existing.path();
        if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("md") {
            let _ = fs::remove_file(p);
        }
    }
    let src_sources = ds.join("sources");
    if src_sources.is_dir() {
        let mut entries: Vec<_> = fs::read_dir(&src_sources)
            .expect("read sources")
            .filter_map(|e| e.ok())
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("md") {
                fs::copy(entry.path(), target_root.join(entry.file_name())).expect("copy source");
            }
        }
    }

    let modes_dst = ks_dir.join("modes");
    fs::create_dir_all(&modes_dst).expect("mkdir modes");
    let custom_modes = ds.join("modes");
    if custom_modes.is_dir() {
        for entry in fs::read_dir(custom_modes)
            .expect("read custom modes")
            .flatten()
        {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("yml") {
                fs::copy(entry.path(), modes_dst.join(entry.file_name()))
                    .expect("copy custom mode");
            }
        }
    }

    let meta_raw = fs::read_to_string(ds.join("project.json")).expect("read project.json");
    fs::write(ks_dir.join("project.json"), &meta_raw).expect("write project.json");

    for db_file in ["graph.sqlite", "graph.sqlite-wal", "graph.sqlite-shm"] {
        let _ = fs::remove_file(ks_dir.join(db_file));
    }

    keystave_core::register_project_in_home(ks_home, target_root)
        .expect("register project in ks_home");
}

/// Interactive line-oriented MCP 2026-07-28 agent client driving a live `keystave mcp` subprocess
/// turn by turn (reading each tool response before planning the next request).
struct LiveMcpAgentSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    capabilities: Value,
}

impl LiveMcpAgentSession {
    fn spawn(vault_path: &Path, ks_home: &Path, capabilities: Value) -> Self {
        let ks_bin = env!("CARGO_BIN_EXE_keystave");
        let mut child = Command::new(ks_bin)
            .env("KEYSTAVE_HOME", ks_home)
            .arg("mcp")
            .arg("--vault")
            .arg(vault_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn keystave mcp");
        let stdin = child.stdin.take().expect("stdin");
        let stdout = BufReader::new(child.stdout.take().expect("stdout"));
        Self {
            child,
            stdin,
            stdout,
            next_id: 1,
            capabilities,
        }
    }

    fn rpc(&mut self, method: &str, mut params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        if params.get("_meta").is_none() {
            params["_meta"] = json!({
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { "name": "agentic-e2e-harness", "version": "1.0.0" },
                "io.modelcontextprotocol/clientCapabilities": self.capabilities,
            });
        }
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        writeln!(self.stdin, "{}", serde_json::to_string(&req).unwrap()).expect("write rpc");
        self.stdin.flush().expect("flush rpc");

        let mut line = String::new();
        let read = self.stdout.read_line(&mut line).expect("read rpc line");
        assert!(read > 0, "unexpected EOF from keystave mcp on {method}");
        let resp: Value = serde_json::from_str(line.trim()).expect("parse rpc json");
        assert_eq!(resp["id"], id);
        resp
    }

    fn call_tool(&mut self, name: &str, arguments: Value) -> Value {
        self.rpc(
            "tools/call",
            json!({
                "name": name,
                "arguments": arguments,
            }),
        )
    }

    fn close(self) {
        let Self {
            mut child, stdin, ..
        } = self;
        drop(stdin);
        let status = child.wait().expect("wait keystave mcp");
        assert!(status.success(), "keystave mcp exited with {status}");
    }
}

#[test]
fn agentic_mcp_incident_investigation_invalidation_what_if_and_undo_loop() {
    let tmp = TempDir::new().expect("tempdir");
    let ks_home = tmp.path().join("ks-home");
    let vault_root = tmp.path().join("ds-adr-incident");
    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    // 1. Seed standalone colocated project folders and register them in `ks_home/projects.json`.
    let init = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&vault_root)
        .output()
        .expect("ks init");
    assert!(init.status.success());

    copy_dataset_into(&ks_home, &vault_root, "ds-adr-incident");
    for sec in ["ds-venture-bitemporal", "ds-research-forensics"] {
        let sec_dir = tmp.path().join(sec);
        copy_dataset_into(&ks_home, &sec_dir, sec);
    }

    let adr_case_path = vault_root.join(".keystave/cases/adr-201-wal-checkpoint-storm.md");
    let original_adr_bytes = fs::read(&adr_case_path).expect("read original adr case");

    keystave_core::Vault::write_mcp_permission_to_ks_dir(&ks_home, "allow_writes").unwrap();
    let mut agent = LiveMcpAgentSession::spawn(&vault_root, &ks_home, json!({}));

    // Turn 1: Discover server contract & list tools.
    let discover = agent.rpc("server/discover", json!({}));
    let instructions = discover["result"]["instructions"]
        .as_str()
        .expect("instructions");
    assert!(instructions.contains("keystave_recall"));
    assert!(instructions.contains("switch_project: false"));

    let tools = agent.rpc("tools/list", json!({}));
    let definitions = tools["result"]["tools"].as_array().unwrap();
    assert_eq!(definitions.len(), 8);
    let recall_tool = definitions
        .iter()
        .find(|t| t["name"] == "keystave_recall")
        .unwrap();
    assert_eq!(
        recall_tool["inputSchema"]["properties"]["branch_id"]["default"],
        "main"
    );
    assert!(!definitions.iter().any(|t| t["name"] == "keystave_navigate"));

    // Turn 2: Cross-project entity recall across all workspace projects (`@苏晴` appears in both
    // `ds-venture-bitemporal` and `ds-research-forensics`).
    let cross = agent.call_tool(
        "keystave_recall",
        json!({
            "project_id": "all",
            "entities": ["苏晴"],
            "include_principles": true
        }),
    );
    let cross_sc = &cross["result"]["structuredContent"];
    let su_traj = cross_sc["entity_trajectories"]["苏晴"]
        .as_array()
        .expect("苏晴 trajectory");
    assert!(
        su_traj
            .iter()
            .any(|p| p["project_id"] == "ds-venture-bitemporal"),
        "cross-project recall includes ds-venture-bitemporal"
    );
    assert!(
        su_traj
            .iter()
            .any(|p| p["project_id"] == "ds-research-forensics"),
        "cross-project recall includes ds-research-forensics"
    );

    // Turn 3: Recall active incident context on primary project & dynamically extract node/principle IDs.
    let recall = agent.call_tool(
        "keystave_recall",
        json!({
            "query": "只读快照 checkpoint",
            "include_principles": true
        }),
    );
    let recall_sc = &recall["result"]["structuredContent"];
    let target_hyp_id = recall_sc["nodes"]
        .as_array()
        .expect("recalled nodes")
        .iter()
        .find(|n| {
            n["kind"] == "hypothesis"
                && n["status"] == "active"
                && n["content"].as_str().unwrap_or("").contains("导出任务")
        })
        .and_then(|n| n["id"].as_str())
        .expect("dynamically locate active hypothesis #h-202")
        .to_string();
    assert_eq!(target_hyp_id, "h-202");

    let cursor_prin_id = recall_sc["matched_principles"]
        .as_array()
        .expect("principles")
        .iter()
        .find(|p| p["content"].as_str().unwrap_or("").contains("游标"))
        .or_else(|| recall_sc["matched_principles"].as_array().unwrap().first())
        .and_then(|p| p["id"].as_str())
        .expect("dynamically locate principle")
        .to_string();

    // Agent reads the unextracted on-call transcript from the project root to ground its evidence node.
    let transcript =
        fs::read_to_string(vault_root.join("2026-09-11-oncall-transcript.md")).unwrap();
    assert!(transcript.contains("sqlite3_reset"));

    // Turn 4: Upsert new evidence `#m-103` + fix decision `#d-404` citing the transcript lines.
    let upsert = agent.call_tool(
        "keystave_upsert",
        json!({
            "case_id": "adr-201-wal-checkpoint-storm",
            "nodes": [
                {
                    "id": "m-103",
                    "kind": "metric",
                    "event_time": "2026-09-11",
                    "entities": ["周工", "SqliteStore"],
                    "content": "关闭全部导出任务后 WAL 仍膨胀至 38MB，定位到连接池归还时遗漏 sqlite3_reset 悬空游标",
                    "sources": ["sources/2026-09-11-oncall-transcript.md#L4-L6 \"9月11日复测日志\""]
                },
                {
                    "id": "d-404",
                    "kind": "decision",
                    "event_time": "2026-09-11",
                    "entities": ["周工", "SqliteStore"],
                    "content": "连接池归还钩子强制执行 statement reset 与活跃游标断言，800 RPS 压测 p99 降至 2.9ms",
                    "causes": ["#m-103"],
                    "links": [format!("#{cursor_prin_id}")],
                    "sources": ["sources/2026-09-11-oncall-transcript.md#L6-L7 \"修复压测验收\""]
                }
            ]
        }),
    );
    assert_eq!(upsert["result"]["isError"], false, "{upsert}");

    // Turn 5: Invalidate disproven hypothesis `#h-202` with `#m-103`, cascading `#d-403` -> `stale`
    // while keeping earlier revalidated `#d-401` and its downstream `#d-402` active.
    let invalidate = agent.call_tool(
        "keystave_invalidate",
        json!({
            "case_id": "adr-201-wal-checkpoint-storm",
            "target_node_id": format!("#{target_hyp_id}"),
            "falsified_by_node_id": "#m-103",
            "invalidated_at": "2026-09-11"
        }),
    );
    assert_eq!(invalidate["result"]["isError"], false, "{invalidate}");
    let inv_sc = &invalidate["result"]["structuredContent"];
    let stale_list: Vec<&str> = inv_sc["stale_downstream_nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(stale_list.contains(&"d-403"));
    assert!(!stale_list.contains(&"d-401"));
    assert!(!stale_list.contains(&"d-402"));

    // Snapshot mainline Markdown before exploring a counterfactual `what-if/*` branch.
    let mainline_after_inv = fs::read(&adr_case_path).expect("read mainline after invalidate");
    assert_ne!(mainline_after_inv, original_adr_bytes);

    // Turn 6: Explore a counterfactual option in `what-if/dedicated-ro-pool` without touching `.md`.
    let what_if = agent.call_tool(
        "keystave_branch_what_if",
        json!({
            "branch_id": "what-if/dedicated-ro-pool",
            "case_id": "adr-201-wal-checkpoint-storm",
            "pivot_node_id": "#m-103",
            "title": "评估独立只读副本进程池",
            "hypothesis": "若只读查询完全迁移至独立进程池则无需在主池做每次归还检查",
            "nodes": [
                {
                    "id": "wi-401",
                    "kind": "decision",
                    "event_time": "2026-09-12",
                    "entities": ["SqliteStore"],
                    "content": "拆分读写连接池并限制只读池最大连接数为 4",
                    "causes": ["#m-103"]
                }
            ]
        }),
    );
    assert_eq!(what_if["result"]["isError"], false, "{what_if}");
    assert_eq!(
        fs::read(&adr_case_path).unwrap(),
        mainline_after_inv,
        "what-if branch creation and steps must never mutate mainline .md"
    );

    let recall_branch = agent.call_tool(
        "keystave_recall",
        json!({
            "branch_id": "what-if/dedicated-ro-pool",
            "case_ids": ["adr-201-wal-checkpoint-storm"]
        }),
    );
    let branch_nodes = recall_branch["result"]["structuredContent"]["nodes"]
        .as_array()
        .expect("branch nodes");
    assert!(branch_nodes.iter().any(|n| n["id"] == "wi-401"));

    let overview = agent.call_tool("keystave_overview", json!({}));
    let log = &overview["result"]["structuredContent"]["recent_mutations"];
    let branch = &log[0]["canvas_target"];
    assert_eq!(branch["branch_id"], "what-if/dedicated-ro-pool");
    assert!(!branch["generation_id"].as_str().unwrap().is_empty());
    assert_eq!(branch["node_ids"], json!(["wi-401"]));
    assert_eq!(log[1]["canvas_target"]["node_ids"], json!(["h-202"]));
    assert_eq!(log[2]["canvas_target"]["branch_id"], "main");
    assert_eq!(
        log[2]["canvas_target"]["node_ids"],
        json!(["m-103", "d-404"])
    );
    agent.close();

    // Turn 7: All three external edits have their own undoable history entry.
    let branch_file = vault_root.join(".keystave/what-if/dedicated-ro-pool.md");
    assert!(branch_file.is_file());
    for step in ["undo branch", "undo invalidate", "undo upsert"] {
        let undo_out = Command::new(ks_bin)
            .env("KEYSTAVE_HOME", &ks_home)
            .arg("undo")
            .arg("--vault")
            .arg(&vault_root)
            .output()
            .expect(step);
        assert!(undo_out.status.success(), "{step} failed");
        if step == "undo branch" {
            assert!(!branch_file.exists());
            assert_eq!(fs::read(&adr_case_path).unwrap(), mainline_after_inv);
        }
    }
    assert_eq!(
        fs::read(&adr_case_path).unwrap(),
        original_adr_bytes,
        "undo must restore dataset Markdown 100% byte-for-byte"
    );
}

#[test]
fn external_mcp_undo_restores_the_targeted_mutation() {
    let tmp = TempDir::new().expect("tempdir");
    let ks_home = tmp.path().join("ks-home");
    let vault_root = tmp.path().join("vault");
    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    let init = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&vault_root)
        .output()
        .expect("ks init");
    assert!(init.status.success());

    let case_path = vault_root.join(".keystave/cases/getting-started.md");
    let before = fs::read(&case_path).expect("read tutorial case");
    keystave_core::Vault::write_mcp_permission_to_ks_dir(&ks_home, "allow_writes").unwrap();
    let mut agent = LiveMcpAgentSession::spawn(&vault_root, &ks_home, json!({}));

    let write = agent.call_tool(
        "keystave_upsert",
        json!({
            "case_id": "getting-started",
            "nodes": [{
                "id": "undo-e2e-1",
                "kind": "note",
                "content": "外部 MCP 撤销验证"
            }]
        }),
    );
    assert_eq!(write["result"]["isError"], false, "{write}");
    let mutation_id = write["result"]["structuredContent"]["mutation_id"]
        .as_str()
        .expect("mutation id")
        .to_string();
    assert_ne!(fs::read(&case_path).unwrap(), before);

    let undo = agent.call_tool("keystave_undo", json!({ "mutation_id": mutation_id }));
    assert_eq!(undo["result"]["isError"], false, "{undo}");
    assert_eq!(
        undo["result"]["structuredContent"]["mutation_id"],
        mutation_id
    );
    assert_eq!(fs::read(&case_path).unwrap(), before);

    let repeated = agent.call_tool("keystave_undo", json!({ "mutation_id": mutation_id }));
    assert_eq!(repeated["result"]["isError"], true);
    agent.close();
}

#[test]
fn copied_selection_keeps_its_project_when_the_desktop_moves_or_pins_another_project() {
    use keystave_core::{register_project_in_home, write_mcp_tray_config_in_home, Vault};

    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("home");
    let case = ".keystave/cases/shared.md";
    let make_project = |name: &str| {
        let root = tmp.path().join(name);
        Vault::init_bare(&root).unwrap();
        let body = format!("---\ncase_id: shared\ntitle: Test\n---\n- [fact] #same-id {name}\n");
        fs::write(root.join(case), &body).unwrap();
        let id = register_project_in_home(&home, &root).unwrap().project_id;
        (root, id, body)
    };
    let (a, first, before_a) = make_project("first");
    let (b, second, before_b) = make_project("second");
    Vault::write_mcp_permission_to_ks_dir(&home, "allow_writes").unwrap();
    let pin = |scope: &str| {
        write_mcp_tray_config_in_home(&home, scope, Some(&second), "none", false).unwrap();
    };
    pin("all");
    let mut agent = LiveMcpAgentSession::spawn(&b, &home, json!({}));
    let copied = json!({
        "project_id": first, "switch_project": false, "branch_id": "main", "case_ids": ["shared"]
    });
    let recall = agent.call_tool("keystave_recall", copied.clone());
    let answer = &recall["result"]["structuredContent"];
    assert_eq!(answer["project_id"], first);
    assert_eq!(answer["searched_projects"], json!([first]));
    assert_eq!(answer["nodes"][0]["content"], "first");
    let overview = agent.call_tool("keystave_overview", json!({}));
    assert_eq!(
        overview["result"]["structuredContent"]["active_project_id"],
        second
    );

    // A previously valid selection must not silently refer to an identically named node.
    pin(&second);
    let assert_refused = |reply: Value| {
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert!(reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("scope"));
    };
    for args in [
        copied,
        json!({"project_id": "all"}),
        json!({"project_id": "*"}),
        json!({"cross_project": true}),
        json!({"project_ids": [first]}),
        json!({"project_id": second, "project_ids": [second, first]}),
    ] {
        assert_refused(agent.call_tool("keystave_recall", args));
    }
    for args in [
        json!({}),
        json!({"project_id": second}),
        json!({"project_ids": [second]}),
    ] {
        let result = agent.call_tool("keystave_recall", args);
        assert_eq!(result["result"]["structuredContent"]["project_id"], second);
    }
    let write = json!({
        "project_id": first, "switch_project": false, "case_id": "shared",
        "nodes": [{"id": "new-id", "kind": "fact", "content": "not for the second project"}]
    });
    assert_refused(agent.call_tool("keystave_upsert", write));
    assert_eq!(fs::read_to_string(a.join(case)).unwrap(), before_a);
    assert_eq!(fs::read_to_string(b.join(case)).unwrap(), before_b);

    // An omitted project uses the pin. Losing its directory must not fall back to the open vault.
    pin(&first);
    let pinned = agent.call_tool(
        "keystave_recall",
        json!({"switch_project":false, "case_ids":["shared"]}),
    );
    assert_eq!(
        pinned["result"]["structuredContent"]["nodes"][0]["content"],
        "first"
    );
    fs::rename(&a, tmp.path().join("moved")).unwrap();
    assert_refused(agent.call_tool("keystave_overview", json!({})));
    pin("default");
    assert_refused(agent.call_tool("keystave_overview", json!({})));
    agent.close();
}

#[test]
fn agentic_mcp_permission_gate_elicitation_and_scope_isolation_loop() {
    let tmp = TempDir::new().expect("tempdir");
    let ks_home = tmp.path().join("ks-home");
    let vault_root = tmp.path().join("ds-adr-incident");
    let venture_dir = tmp.path().join("ds-venture-bitemporal");
    let ks_bin = env!("CARGO_BIN_EXE_keystave");

    let init = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&vault_root)
        .output()
        .expect("ks init");
    assert!(init.status.success());

    copy_dataset_into(&ks_home, &vault_root, "ds-adr-incident");
    copy_dataset_into(&ks_home, &venture_dir, "ds-venture-bitemporal");

    // Pin MCP scope to `ds-venture-bitemporal` and set `[mcp] permission = "read_only"` first.
    fs::write(
        ks_home.join("tray-config.json"),
        serde_json::to_string_pretty(&json!({
            "mcp_project_scope": "ds-venture-bitemporal",
            "active_project_id": "ds-adr-incident"
        }))
        .unwrap(),
    )
    .unwrap();
    keystave_core::Vault::write_mcp_permission_to_ks_dir(&ks_home, "read_only").unwrap();

    let mut agent = LiveMcpAgentSession::spawn(
        &vault_root,
        &ks_home,
        json!({ "elicitation": { "form": {} } }),
    );

    // 1. Scope pinning blocks targeting another project (`ds-adr-incident`), while reads on pinned project work.
    let ov = agent.call_tool("keystave_overview", json!({}));
    assert_eq!(
        ov["result"]["structuredContent"]["mcp_project_scope"],
        "ds-venture-bitemporal"
    );

    let write_args = json!({
        "project_id": "ds-venture-bitemporal",
        "switch_project": false,
        "case_id": "2026-cobalt-supplier-hedge",
        "nodes": [
            {
                "id": "v-403",
                "kind": "拍板",
                "event_time": "2026-06-05",
                "entities": ["苏晴"],
                "content": "将电表月度交叉核验写入所有长单合同附件条款",
                "causes": ["#v-402"]
            }
        ]
    });

    // 2. `read_only` refuses the write immediately without touching disk.
    let blocked = agent.call_tool("keystave_upsert", write_args.clone());
    assert_eq!(blocked["result"]["isError"], true);
    let hedge_md_path = venture_dir.join(".keystave/cases/2026-cobalt-supplier-hedge.md");
    assert!(!fs::read_to_string(&hedge_md_path)
        .unwrap()
        .contains("#v-403"));

    // 3. Switch permission to `confirm_writes` (live re-read on next write by `keystave mcp`!).
    keystave_core::Vault::write_mcp_permission_to_ks_dir(&ks_home, "confirm_writes").unwrap();

    let prompt_res = agent.call_tool("keystave_upsert", write_args.clone());
    assert_eq!(prompt_res["result"]["resultType"], "input_required");
    let state = prompt_res["result"]["requestState"]
        .as_str()
        .expect("signed requestState")
        .to_string();

    // User declines first -> write is aborted.
    let declined = agent.rpc(
        "tools/call",
        json!({
            "name": "keystave_upsert",
            "arguments": write_args,
            "requestState": state,
            "inputResponses": {
                "keystave_confirm": { "action": "decline" }
            }
        }),
    );
    assert_eq!(declined["result"]["isError"], true);
    assert!(!fs::read_to_string(&hedge_md_path)
        .unwrap()
        .contains("#v-403"));

    // User approves -> write succeeds into `ds-venture-bitemporal`, keeping `active_project_id` put!
    let approved = agent.rpc(
        "tools/call",
        json!({
            "name": "keystave_upsert",
            "arguments": write_args,
            "requestState": state,
            "inputResponses": {
                "keystave_confirm": {
                    "action": "accept",
                    "content": { "confirm": true }
                }
            }
        }),
    );
    assert_eq!(approved["result"]["resultType"], "complete");
    assert_eq!(approved["result"]["isError"], false, "{approved}");
    assert!(fs::read_to_string(&hedge_md_path)
        .unwrap()
        .contains("#v-403"));

    let tray_after: Value =
        serde_json::from_str(&fs::read_to_string(ks_home.join("tray-config.json")).unwrap())
            .unwrap();
    assert_eq!(
        tray_after["active_project_id"], "ds-adr-incident",
        "switch_project: false must preserve active_project_id"
    );

    agent.close();
}

fn python_bin() -> &'static str {
    if cfg!(windows) && Command::new("python3").arg("--version").output().is_err() {
        "python"
    } else {
        "python3"
    }
}

#[test]
fn seed_mock_data_script_verifies_manifest_and_seeds_primary_and_projects() {
    let tmp = TempDir::new().expect("tempdir");
    let ks_home = tmp.path().join("ks-home");
    let vault_root = tmp.path().join("demo");
    let ks_bin = env!("CARGO_BIN_EXE_keystave");
    let py = python_bin();

    let script = repo_root().join("scripts/seed-mock-data.py");
    let verify = Command::new(py)
        .arg(&script)
        .arg("--verify-manifest")
        .output()
        .expect("run seed-mock-data.py --verify-manifest");
    assert!(
        verify.status.success(),
        "verify-manifest failed: {}",
        String::from_utf8_lossy(&verify.stderr)
    );

    let seed = Command::new(py)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg(&script)
        .arg("--vault")
        .arg(&vault_root)
        .arg("--as-primary")
        .arg("ds-adr-incident")
        .arg("--only")
        .arg("ds-adr-incident,ds-mode-compat-edges")
        .output()
        .expect("seed subset");
    assert!(
        seed.status.success(),
        "seed failed: {}",
        String::from_utf8_lossy(&seed.stderr)
    );

    let status_primary = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("status")
        .arg("--vault")
        .arg(&vault_root)
        .output()
        .expect("status primary");
    assert!(status_primary.status.success());
    let ov_primary: Value = serde_json::from_slice(&status_primary.stdout).unwrap();
    assert_eq!(ov_primary["active_nodes"], 6);

    let compat_dir = tmp.path().join("ds-mode-compat-edges");
    let status_compat = Command::new(ks_bin)
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("status")
        .arg("--vault")
        .arg(&compat_dir)
        .output()
        .expect("status compat");
    assert!(status_compat.status.success());
    let ov_compat: Value = serde_json::from_slice(&status_compat.stdout).unwrap();
    assert_eq!(ov_compat["total_cases"], 3);
    assert_eq!(
        ov_compat["active_mode"], "clinical_trial",
        "custom clinical_trial mode loads cleanly as active project mode"
    );
}
