//! MCP protocol behaviour (dual-era: `2026-07-28` stateless `_meta` + `2024-11-05`..=`2025-11-25`
//! handshake), `prompts/list` + `prompts/get`, tool annotations, and the `[mcp] permission` gate.

use std::fs;
use std::io::{self, BufRead, BufReader, Cursor, Read, Write};
use std::sync::mpsc;
use std::thread;

use keystave_core::{
    fixtures, handle_rpc_value, serve_mcp_stdio, serve_mcp_stdio_optional, Vault, MCP_PROMPT_NAMES,
    MCP_SUPPORTED_PROTOCOL_VERSIONS,
};
use serde_json::{json, Value};
use tempfile::TempDir;

const CASE: &str = ".keystave/cases/2025-w-partnership.md";

fn fresh_vault() -> (TempDir, Vault) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = fixtures::init_with_w_partnership_sample(tmp.path()).expect("init");
    (tmp, vault)
}

fn meta(capabilities: Value) -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "test", "version": "1" },
        "io.modelcontextprotocol/clientCapabilities": capabilities
    })
}

/// Sends a request; `params` without `_meta` get a client with no capabilities.
fn rpc(vault: &mut Vault, method: &str, mut params: Value) -> Value {
    if params.get("_meta").is_none() {
        params["_meta"] = meta(json!({}));
    }
    raw(vault, method, params)
}

fn raw(vault: &mut Vault, method: &str, params: Value) -> Value {
    let request = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
    serde_json::to_value(handle_rpc_value(vault, &request, "mcp:test")).expect("json")
}

fn upsert_args() -> Value {
    json!({
        "case_id": "2025-w-partnership",
        "nodes": [{ "id": "n-950", "kind": "note", "content": "外部补充", "supports": ["d-401"] }]
    })
}

fn text(response: &Value) -> String {
    response["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("")
        .to_string()
}

#[test]
fn list_sources_honors_default_large_and_unlimited_filtered_requests() {
    let (tmp, mut vault) = fresh_vault();
    let dir = tmp.path().join("batch");
    fs::create_dir(&dir).expect("create source folder");
    for i in 0..202 {
        fs::write(dir.join(format!("note-{i}.md")), "原文").expect("write source");
    }
    fs::write(tmp.path().join("outside.md"), "other").expect("write unrelated source");

    for (limit, expected) in [(None, 50), (Some(201), 201), (Some(0), 202)] {
        let mut args = json!({ "dir": "batch" });
        if let Some(limit) = limit {
            args["limit"] = json!(limit);
        }
        let reply = rpc(
            &mut vault,
            "tools/call",
            json!({ "name": "keystave_list_sources", "arguments": args }),
        );
        assert_eq!(reply["result"]["isError"], false, "{}", text(&reply));
        let result = &reply["result"]["structuredContent"];
        assert_eq!(result["returned"], expected);
        let sources = result["sources"].as_array().expect("sources");
        assert_eq!(sources.len(), expected);
        assert!(sources.iter().all(|s| s["rel_path"]
            .as_str()
            .unwrap()
            .starts_with("sources/batch/")));
    }
}

#[test]
fn read_document_returns_complete_utf8_in_both_mcp_representations() {
    let (tmp, mut vault) = fresh_vault();
    let content = format!("{}\r\n末尾𠮷\n", "文".repeat(70_001));
    fs::write(tmp.path().join("long.md"), &content).expect("write note");

    let reply = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_read_document", "arguments": { "path": "sources/long.md" } }),
    );
    assert_eq!(reply["result"]["isError"], false, "{}", text(&reply));
    let doc = &reply["result"]["structuredContent"];
    assert_eq!(doc["truncated"], false);
    assert_eq!(doc["content"], content);
    let plain: Value = serde_json::from_str(&text(&reply)).expect("JSON text");
    assert_eq!(&plain, doc);
}

#[test]
fn tools_carry_annotations_so_clients_can_tell_reads_from_writes() {
    let (_tmp, mut vault) = fresh_vault();
    let tools = rpc(&mut vault, "tools/list", json!({}))["result"]["tools"].clone();
    let by_name = |name: &str| {
        tools
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == name)
            .unwrap()
            .clone()
    };
    assert_eq!(
        by_name("keystave_recall")["annotations"]["readOnlyHint"],
        true
    );
    assert_eq!(
        by_name("keystave_overview")["annotations"]["readOnlyHint"],
        true
    );
    for write in [
        "keystave_upsert",
        "keystave_invalidate",
        "keystave_branch_what_if",
    ] {
        let annotations = &by_name(write)["annotations"];
        assert_eq!(annotations["readOnlyHint"], false, "{write}");
        assert_eq!(
            annotations["destructiveHint"], false,
            "{write}: every write is undoable or sandboxed"
        );
    }
    let undo = &by_name("keystave_undo")["annotations"];
    assert_eq!(undo["readOnlyHint"], false);
    assert_eq!(undo["destructiveHint"], true);
}

#[test]
fn discovery_tells_agents_when_to_use_each_tool() {
    let (_tmp, mut vault) = fresh_vault();
    let discover = rpc(&mut vault, "server/discover", json!({}));
    let instructions = discover["result"]["instructions"].as_str().unwrap();
    assert_eq!(
        instructions,
        keystave_core::agent_rules::mcp_server_instructions()
    );
    for trigger in [
        "Before acting",
        "After deciding",
        "When disproven",
        "keystave_recall",
        "keystave_upsert",
        "keystave_invalidate",
        "keystave_branch_what_if",
        "keystave_undo",
        "switch_project: false",
        "only after they agree",
    ] {
        assert!(
            instructions.contains(trigger),
            "instructions miss `{trigger}`"
        );
    }

    let tools = rpc(&mut vault, "tools/list", json!({}))["result"]["tools"].clone();
    let tools = tools.as_array().unwrap();
    for tool in tools {
        let description = tool["description"].as_str().unwrap();
        assert!(
            description.starts_with("Call "),
            "{}: the first words say when to call it",
            tool["name"]
        );
    }
    let description_of = |name: &str| {
        tools.iter().find(|t| t["name"] == name).unwrap()["description"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert!(description_of("keystave_invalidate").contains("only after the user agrees"));

    let upsert = tools
        .iter()
        .find(|t| t["name"] == "keystave_upsert")
        .unwrap();
    let node = &upsert["inputSchema"]["properties"]["nodes"]["items"]["properties"];
    assert_eq!(
        node["sources"]["type"], "array",
        "upsert advertises sources"
    );
}

#[test]
fn upsert_writes_the_advertised_sources_as_citations() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    fs::write(tmp.path().join("interview.md"), "first\nsecond").unwrap();
    let reply = rpc(
        &mut vault,
        "tools/call",
        json!({
            "name": "keystave_upsert",
            "arguments": {
                "case_id": "2025-w-partnership",
                "nodes": [{
                    "id": "n-951",
                    "kind": "note",
                    "content": "访谈记录佐证",
                    "supports": ["d-401"],
                    "sources": ["sources/interview.md#L1-L2"]
                }]
            }
        }),
    );
    assert_eq!(reply["result"]["isError"], false, "{}", text(&reply));
    let case = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    assert!(case.contains("@source: sources/interview.md#L1-L2"));
}

#[test]
fn only_modern_discovery_and_catalogs_include_private_cache_hints() {
    let (_tmp, mut vault) = fresh_vault();
    for method in ["server/discover", "tools/list", "prompts/list"] {
        let reply = rpc(&mut vault, method, json!({}));
        let result = &reply["result"];
        assert_eq!(result["ttlMs"], 0, "{method}");
        assert_eq!(result["cacheScope"], "private", "{method}");
    }
    for method in ["tools/list", "prompts/list"] {
        let reply = raw(&mut vault, method, json!({}));
        let result = reply["result"].as_object().unwrap();
        assert!(!result.contains_key("ttlMs"));
        assert!(!result.contains_key("cacheScope"));
    }
    let reply = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_overview", "arguments": {} }),
    );
    let result = reply["result"].as_object().unwrap();
    assert!(!result.contains_key("ttlMs"));
    assert!(!result.contains_key("cacheScope"));
}

#[test]
fn requests_are_stateless_and_versioned() {
    let (_tmp, mut vault) = fresh_vault();
    let discover = rpc(&mut vault, "server/discover", json!({}));
    assert_eq!(discover["result"]["resultType"], "complete");
    assert_eq!(
        discover["result"]["supportedVersions"],
        json!(MCP_SUPPORTED_PROTOCOL_VERSIONS)
    );
    assert!(discover["result"]["capabilities"]["tools"].is_object());
    assert!(discover["result"]["capabilities"]["prompts"].is_object());
    assert_eq!(
        discover["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"],
        "keystave-mcp"
    );

    let recall = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_recall", "arguments": { "query": "失约" } }),
    );
    assert_eq!(recall["result"]["resultType"], "complete");
    assert_eq!(recall["result"]["isError"], false);

    let mut other = meta(json!({}));
    other["io.modelcontextprotocol/protocolVersion"] = json!("2030-01-01");
    let refused = rpc(&mut vault, "tools/list", json!({ "_meta": other }));
    assert_eq!(refused["error"]["code"], -32022);
    assert_eq!(
        refused["error"]["data"]["supported"],
        json!(MCP_SUPPORTED_PROTOCOL_VERSIONS)
    );

    let mut no_capabilities = meta(json!({}));
    no_capabilities
        .as_object_mut()
        .unwrap()
        .remove("io.modelcontextprotocol/clientCapabilities");
    assert_eq!(
        rpc(
            &mut vault,
            "tools/list",
            json!({ "_meta": no_capabilities })
        )["error"]["code"],
        -32602
    );

    // `server/discover` without `_meta` still enforces 2026-07-28 `_meta` requirements.
    let bare_discover = raw(&mut vault, "server/discover", json!({}));
    assert_eq!(bare_discover["error"]["code"], -32602);
    assert_eq!(
        bare_discover["error"]["data"]["supported"],
        json!(MCP_SUPPORTED_PROTOCOL_VERSIONS)
    );
}

#[test]
fn legacy_handshake_negotiates_versions_and_delivers_instructions_and_prompts() {
    let (_tmp, mut vault) = fresh_vault();

    for ver in ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] {
        let init = raw(
            &mut vault,
            "initialize",
            json!({
                "protocolVersion": ver,
                "capabilities": {},
                "clientInfo": { "name": "legacy-client", "version": "1.0" }
            }),
        );
        assert!(init.get("error").is_none(), "unexpected error: {init}");
        assert_eq!(init["result"]["protocolVersion"], ver);
        assert_eq!(init["result"]["serverInfo"]["name"], "keystave-mcp");
        assert!(init["result"]["capabilities"]["tools"].is_object());
        assert!(init["result"]["capabilities"]["prompts"].is_object());
        assert_eq!(
            init["result"]["instructions"].as_str().unwrap(),
            keystave_core::agent_rules::mcp_server_instructions()
        );
        assert!(
            init["result"].get("resultType").is_none(),
            "legacy InitializeResult must not carry 2026-07-28 resultType: {init}"
        );
    }

    // Unknown legacy protocol version falls back to latest legacy revision per MCP lifecycle spec.
    let fallback = raw(
        &mut vault,
        "initialize",
        json!({ "protocolVersion": "2024-10-07", "capabilities": {} }),
    );
    assert_eq!(fallback["result"]["protocolVersion"], "2025-11-25");

    // Full legacy stdio session: initialize -> notifications/initialized -> tools/list -> prompts/list -> prompts/get -> tools/call
    let input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {} } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "prompts/list", "params": {} }),
        json!({ "jsonrpc": "2.0", "id": 4, "method": "prompts/get", "params": { "name": "recall-before-task", "arguments": { "topic": "equity" } } }),
        json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "keystave_recall", "arguments": { "query": "失约" } } }),
    ]
    .iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join("\n");
    let mut output = Vec::new();
    serve_mcp_stdio(&mut vault, Cursor::new(input), &mut output).expect("serve legacy");
    let lines: Vec<Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 5, "notification must produce no stdout line");
    assert_eq!(lines[0]["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(lines[1]["result"]["tools"].as_array().unwrap().len(), 8);
    assert!(lines[1]["result"].get("resultType").is_none());
    let prompts = lines[2]["result"]["prompts"].as_array().unwrap();
    assert_eq!(prompts.len(), MCP_PROMPT_NAMES.len());
    let prompt_text = lines[3]["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(prompt_text.contains("equity"));
    assert!(prompt_text.contains("keystave_recall"));
    assert!(prompt_text.contains("Active domain mode"));
    assert_eq!(lines[4]["result"]["isError"], false);
}

#[test]
fn prompts_work_in_modern_2026_mode_and_validate_params() {
    let (_tmp, mut vault) = fresh_vault();
    let listed = rpc(&mut vault, "prompts/list", json!({}));
    assert_eq!(listed["result"]["resultType"], "complete");
    let prompts = listed["result"]["prompts"].as_array().unwrap();
    assert_eq!(prompts.len(), MCP_PROMPT_NAMES.len());
    for name in MCP_PROMPT_NAMES {
        assert!(prompts.iter().any(|p| p["name"] == name), "missing {name}");
    }

    let got = rpc(
        &mut vault,
        "prompts/get",
        json!({ "name": "onboard-sources", "arguments": { "dir": "interviews" } }),
    );
    assert_eq!(got["result"]["resultType"], "complete");
    let body = got["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(body.contains("interviews"));
    assert!(body.contains("keystave_list_sources"));
    assert!(body.contains("do NOT call `keystave_upsert`"));

    let unknown = rpc(&mut vault, "prompts/get", json!({ "name": "nope" }));
    assert_eq!(unknown["error"]["code"], -32602);
    let missing_name = rpc(&mut vault, "prompts/get", json!({}));
    assert_eq!(missing_name["error"]["code"], -32602);
}

#[test]
fn failed_named_tool_calls_keep_the_mounted_project_and_the_tray_in_sync() {
    use keystave_core::{register_project_in_home, update_active_project_id_in_home};

    let (a, mut mounted) = fresh_vault();
    let (b, _) = fresh_vault();
    let home = a.path().join(".keystave");
    let first = register_project_in_home(&home, a.path())
        .unwrap()
        .project_id;
    let second = register_project_in_home(&home, b.path())
        .unwrap()
        .project_id;
    update_active_project_id_in_home(&home, &first).unwrap();
    let tray = home.join("tray-config.json");
    let before = fs::read(&tray).unwrap();
    Vault::write_mcp_permission_to_root(a.path(), "allow_writes").unwrap();
    for (name, args) in [
        (
            "keystave_read_document",
            json!({"project_id":second,"path":"sources/missing.md"}),
        ),
        (
            "keystave_undo",
            json!({"project_id":second,"mutation_id":"missing"}),
        ),
    ] {
        let reply = rpc(
            &mut mounted,
            "tools/call",
            json!({"name":name,"arguments":args}),
        );
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(mounted.root(), a.path().canonicalize().unwrap());
        assert_eq!(fs::read(&tray).unwrap(), before);
    }
    let mut args = upsert_args();
    args["project_id"] = json!(second);
    let reply = rpc(
        &mut mounted,
        "tools/call",
        json!({"name":"keystave_upsert","arguments":args}),
    );
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    assert_eq!(mounted.root(), b.path().canonicalize().unwrap());
    assert_eq!(
        keystave_core::read_mcp_tray_config_in_home(&home).1,
        Some(second)
    );
}

#[test]
fn direct_prompts_use_the_registered_selection_and_reject_replaced_projects() {
    use keystave_core::{register_project_in_home, update_active_project_id_in_home};

    let (a, mut mounted) = fresh_vault();
    let (b, _) = fresh_vault();
    let home = a.path().join(".keystave");
    register_project_in_home(&home, a.path()).unwrap();
    let selected = register_project_in_home(&home, b.path())
        .unwrap()
        .project_id;
    update_active_project_id_in_home(&home, &selected).unwrap();
    let prompt = |vault: &mut Vault, args: Value| {
        rpc(
            vault,
            "prompts/get",
            json!({"name":"recall-before-task","arguments":args}),
        )
    };
    let implicit = prompt(&mut mounted, json!({}));
    assert!(implicit["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap()
        .contains(&selected));
    fs::write(
        b.path().join(".keystave/project.json"),
        r#"{"project_id":"replacement"}"#,
    )
    .unwrap();
    let denied = prompt(&mut mounted, json!({"project_id":selected}));
    assert_eq!(denied["error"]["code"], -32602, "{denied}");
    assert!(denied.get("result").is_none());
}

#[test]
fn http_workspace_prompts_and_overview_honor_the_pin_even_without_a_mount() {
    use keystave_core::{
        mcp::handle_workspace_rpc_message, register_project_in_home, write_mcp_tray_config_in_home,
        McpCallOptions, McpPermission, McpRpcOutcome,
    };

    let tmp = TempDir::new().unwrap();
    let home = tmp.path().join("profile");
    let (a, mut mounted) = fresh_vault();
    let (b, _) = fresh_vault();
    let active = register_project_in_home(&home, a.path())
        .unwrap()
        .project_id;
    let pin = register_project_in_home(&home, b.path())
        .unwrap()
        .project_id;
    write_mcp_tray_config_in_home(&home, &pin, Some(&active), "none", false).unwrap();
    let tray = home.join("tray-config.json");
    let before = fs::read(&tray).unwrap();
    let rpc = |vault: Option<&mut Vault>, method: &str, params: Value| {
        let request = json!({"jsonrpc":"2.0", "id":1, "method":method, "params":params});
        let opts = McpCallOptions {
            channel: "mcp:http-client",
            permission: McpPermission::ReadOnly,
            pin_writes_to_vault: false,
            precomputed_semantic: None,
        };
        let McpRpcOutcome::Response(response) =
            handle_workspace_rpc_message(vault, &home, &request, &opts)
        else {
            panic!("expected JSON-RPC response");
        };
        serde_json::to_value(response).unwrap()
    };
    let prompt = |id: &str| json!({"name":"recall-before-task","arguments":{"project_id":id}});
    for mut mount in [Some(&mut mounted), None] {
        let overview = rpc(
            mount.as_deref_mut(),
            "tools/call",
            json!({"name":"keystave_overview","arguments":{}}),
        );
        let result = &overview["result"]["structuredContent"];
        assert_eq!(result["active_project_id"], pin, "{overview}");
        let projects = result["available_projects"].as_array().unwrap();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0]["project_id"], pin);
        for id in [&active[..], "all", "*"] {
            let denied = rpc(mount.as_deref_mut(), "prompts/get", prompt(id));
            assert_eq!(denied["error"]["code"], -32602, "{denied}");
            assert!(denied.get("result").is_none());
        }
        let allowed = rpc(mount, "prompts/get", prompt(&pin));
        assert!(allowed["result"]["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains(&pin));
    }
    fs::rename(b.path(), tmp.path().join("offline")).unwrap();
    let denied = rpc(None, "prompts/get", prompt(&pin));
    assert_eq!(denied["error"]["code"], -32602, "{denied}");
    assert!(!b.path().exists());
    assert_eq!(fs::read(tray).unwrap(), before);
    assert_eq!(mounted.root(), a.path().canonicalize().unwrap());
}

#[test]
fn read_only_refuses_writes_but_not_reads() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "read_only").unwrap();
    let before = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let write = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args() }),
    );
    assert_eq!(write["result"]["isError"], true);
    assert!(text(&write).contains("read_only"));
    assert_eq!(fs::read_to_string(tmp.path().join(CASE)).unwrap(), before);
    let undo = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_undo", "arguments": { "mutation_id": "mut-not-allowed" } }),
    );
    assert_eq!(undo["result"]["isError"], true);
    assert!(text(&undo).contains("read_only"));
    let read = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_recall", "arguments": { "query": "失约" } }),
    );
    assert_eq!(read["result"]["isError"], false);
}

#[test]
fn unset_mcp_permission_defaults_to_confirm_writes() {
    let (tmp, mut vault) = fresh_vault();
    assert_eq!(
        Vault::read_mcp_permission_from_root(tmp.path()),
        "confirm_writes"
    );
    let before = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let response = rpc(
        &mut vault,
        "tools/call",
        json!({
            "name": "keystave_upsert",
            "arguments": upsert_args(),
            "_meta": meta(json!({ "elicitation": { "form": {} } }))
        }),
    );
    assert_eq!(response["result"]["resultType"], "input_required");
    assert_eq!(
        fs::read_to_string(tmp.path().join(CASE)).unwrap(),
        before,
        "the default must not execute an external write without confirmation"
    );
}

#[test]
fn undo_restores_a_specific_mutation_and_is_confirmed_like_other_writes() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    let before = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let write = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args() }),
    );
    assert_eq!(write["result"]["isError"], false, "{write}");
    let mutation_id = write["result"]["structuredContent"]["mutation_id"]
        .as_str()
        .expect("upsert mutation id")
        .to_string();
    assert_ne!(fs::read_to_string(tmp.path().join(CASE)).unwrap(), before);

    Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").unwrap();
    let elicit = meta(json!({ "elicitation": { "form": {} } }));
    let call = |extra: Value| {
        let mut params = json!({
            "name": "keystave_undo",
            "arguments": { "mutation_id": mutation_id },
            "_meta": elicit.clone()
        });
        params
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        params
    };
    let asked = rpc(&mut vault, "tools/call", call(json!({})));
    assert_eq!(asked["result"]["resultType"], "input_required");
    assert!(
        asked["result"]["inputRequests"]["keystave_confirm"]["params"]["message"]
            .as_str()
            .unwrap()
            .contains(&mutation_id)
    );
    let state = asked["result"]["requestState"]
        .as_str()
        .expect("undo request state")
        .to_string();
    let declined = rpc(
        &mut vault,
        "tools/call",
        call(json!({
            "inputResponses": { "keystave_confirm": { "action": "decline" } },
            "requestState": state
        })),
    );
    assert_eq!(declined["result"]["isError"], true);
    assert_ne!(fs::read_to_string(tmp.path().join(CASE)).unwrap(), before);

    let accepted = rpc(
        &mut vault,
        "tools/call",
        call(json!({
            "inputResponses": { "keystave_confirm": { "action": "accept", "content": { "confirm": true } } },
            "requestState": state
        })),
    );
    assert_eq!(accepted["result"]["isError"], false, "{accepted}");
    assert_eq!(
        accepted["result"]["structuredContent"]["mutation_id"],
        mutation_id
    );
    assert_eq!(fs::read_to_string(tmp.path().join(CASE)).unwrap(), before);

    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    let repeated = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_undo", "arguments": { "mutation_id": mutation_id } }),
    );
    assert_eq!(repeated["result"]["isError"], true);
    assert!(text(&repeated).contains("Nothing to undo"));
}

#[test]
fn explicitly_supplied_standalone_vault_needs_no_registry_for_sequential_calls() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    let before = fs::read(tmp.path().join(CASE)).unwrap();
    let id = keystave_core::resolve_vault_project_id_from_root(tmp.path());
    let input = [
        json!({"jsonrpc":"2.0", "id":1, "method":"tools/call", "params":{"name":"keystave_overview","arguments":{"project_id":id}}}),
        json!({"jsonrpc":"2.0", "id":2, "method":"tools/call", "params":{"name":"keystave_upsert","arguments":upsert_args()}}),
    ].map(|row| row.to_string()).join("\n");
    let mut output = Vec::new();
    serve_mcp_stdio(&mut vault, Cursor::new(input), &mut output).unwrap();
    let replies = String::from_utf8(output).unwrap();
    assert_eq!(replies.lines().count(), 2);
    for line in replies.lines() {
        let response: Value = serde_json::from_str(line).unwrap();
        assert_eq!(response["result"]["isError"], false, "{response}");
    }
    assert_ne!(fs::read(tmp.path().join(CASE)).unwrap(), before);
    assert!(!tmp.path().join(".keystave/projects.json").exists());
    assert!(!tmp.path().join(".keystave/tray-config.json").exists());
}

#[test]
fn confirmed_mcp_writes_follow_neither_an_active_switch_nor_a_relocated_id() {
    use keystave_core::{
        register_project_in_home, relocate_project_in_home, update_active_project_id_in_home,
    };

    let (a, mut vault) = fresh_vault();
    let (b, _) = fresh_vault();
    let (replacement, _) = fresh_vault();
    let home = a.path().join(".keystave");
    let first = register_project_in_home(&home, a.path())
        .unwrap()
        .project_id;
    let other = register_project_in_home(&home, b.path())
        .unwrap()
        .project_id;
    let before = fs::read(a.path().join(CASE)).unwrap();
    let ask = |vault: &mut Vault, args: Value| {
        let mut request = json!({
            "name": "keystave_upsert",
            "arguments": args,
            "_meta": meta(json!({"elicitation": {"form": {}}}))
        });
        let response = rpc(vault, "tools/call", request.clone());
        assert_eq!(
            response["result"]["resultType"], "input_required",
            "{response}"
        );
        request["requestState"] = response["result"]["requestState"].clone();
        request["inputResponses"] = json!({
            "keystave_confirm":{"action":"accept", "content":{"confirm":true}}
        });
        request
    };
    update_active_project_id_in_home(&home, &first).unwrap();
    let implicit = ask(&mut vault, upsert_args());
    update_active_project_id_in_home(&home, &other).unwrap();
    for permission in ["confirm_writes", "allow_writes"] {
        Vault::write_mcp_permission_to_root(a.path(), permission).unwrap();
        let stale = rpc(&mut vault, "tools/call", implicit.clone());
        assert_eq!(stale["error"]["code"], -32602, "{stale}");
    }
    Vault::write_mcp_permission_to_root(a.path(), "confirm_writes").unwrap();
    let mut args = upsert_args();
    args["project_id"] = json!(other);
    args["switch_project"] = json!(false);
    let explicit = ask(&mut vault, args.clone());
    let metadata = ".keystave/project.json";
    fs::copy(b.path().join(metadata), replacement.path().join(metadata)).unwrap();
    fs::remove_file(b.path().join(metadata)).unwrap();
    relocate_project_in_home(&home, &other, replacement.path()).unwrap();
    let stale = rpc(&mut vault, "tools/call", explicit);
    assert_eq!(stale["error"]["code"], -32602, "{stale}");
    for dir in [&a, &b, &replacement] {
        assert_eq!(fs::read(dir.path().join(CASE)).unwrap(), before);
    }

    // A new approval explicitly bound to the replacement remains valid when
    // the user changes the active project without moving the selected one.
    let fresh = ask(&mut vault, args);
    update_active_project_id_in_home(&home, &first).unwrap();
    let applied = rpc(&mut vault, "tools/call", fresh);
    assert_eq!(applied["result"]["isError"], false, "{applied}");
    assert_ne!(fs::read(replacement.path().join(CASE)).unwrap(), before);
    for dir in [&a, &b] {
        assert_eq!(fs::read(dir.path().join(CASE)).unwrap(), before);
    }
}

#[test]
fn confirm_writes_asks_through_a_signed_round_trip() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").unwrap();
    let elicit = meta(json!({ "elicitation": { "form": {} } }));
    let call = |extra: Value| {
        let mut params = json!({ "name": "keystave_upsert", "arguments": upsert_args(), "_meta": elicit.clone() });
        params
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        params
    };
    let accept =
        json!({ "keystave_confirm": { "action": "accept", "content": { "confirm": true } } });

    let asked = rpc(&mut vault, "tools/call", call(json!({})));
    let result = &asked["result"];
    assert_eq!(result["resultType"], "input_required");
    let request = &result["inputRequests"]["keystave_confirm"];
    assert_eq!(request["method"], "elicitation/create");
    assert!(request["params"]["message"]
        .as_str()
        .unwrap()
        .contains("cases/2025-w-partnership.md"));
    let state = result["requestState"].as_str().unwrap().to_string();
    assert!(
        !fs::read_to_string(tmp.path().join(CASE))
            .unwrap()
            .contains("n-950"),
        "nothing written yet"
    );

    let declined = rpc(
        &mut vault,
        "tools/call",
        call(
            json!({ "inputResponses": { "keystave_confirm": { "action": "decline" } }, "requestState": state }),
        ),
    );
    assert_eq!(declined["result"]["isError"], true);
    assert!(text(&declined).contains("declined"));

    let tampered = rpc(
        &mut vault,
        "tools/call",
        call(json!({ "inputResponses": accept, "requestState": format!("{state}0") })),
    );
    assert_eq!(tampered["error"]["code"], -32602);

    let approved = rpc(
        &mut vault,
        "tools/call",
        call(json!({ "inputResponses": accept, "requestState": state })),
    );
    assert_eq!(approved["result"]["resultType"], "complete");
    assert_eq!(approved["result"]["isError"], false, "{approved}");
    assert!(fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));

    let cannot_ask = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args() }),
    );
    assert_eq!(cannot_ask["error"]["code"], -32021);
    assert_eq!(
        cannot_ask["error"]["data"]["requiredCapabilities"]["elicitation"],
        json!({ "form": {} })
    );
}

#[test]
fn stdio_answers_requests_and_ignores_notifications_and_responses() {
    let (_tmp, mut vault) = fresh_vault();
    let input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": { "_meta": meta(json!({})) } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 1 } }),
        json!({ "jsonrpc": "2.0", "id": "stray", "result": {} }),
        json!({ "jsonrpc": "2.0", "id": "two", "method": "tools/list", "params": { "_meta": meta(json!({})) } }),
    ]
    .iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join("\n");
    let mut output = Vec::new();
    serve_mcp_stdio(&mut vault, Cursor::new(input), &mut output).expect("serve");
    let lines: Vec<Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["id"], 1);
    assert_eq!(lines[1]["id"], "two");
    assert_eq!(lines[1]["result"]["resultType"], "complete");
}

#[test]
fn recall_schema_exposes_queries_and_returns_vault_hints_on_zero_hit() {
    let (_tmp, mut vault) = fresh_vault();

    let listed = rpc(&mut vault, "tools/list", json!({}));
    let tools = listed["result"]["tools"].as_array().unwrap();
    let recall_def = tools
        .iter()
        .find(|t| t["name"] == "keystave_recall")
        .expect("keystave_recall tool");
    let props = recall_def["inputSchema"]["properties"].as_object().unwrap();
    assert!(props.contains_key("queries"));
    assert!(props.contains_key("seed_limit"));
    assert!(
        !props.contains_key("external_seeds"),
        "external_seeds is an internal host/plugin seam and must not be advertised to LLMs"
    );

    // Zero-hit English query against the Chinese partnership fixture returns compact `vault_hints`
    let miss = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_recall", "arguments": { "query": "performance bottleneck" } }),
    );
    assert_eq!(miss["result"]["isError"], false);
    let miss_sc = &miss["result"]["structuredContent"];
    assert_eq!(miss_sc["nodes"].as_array().unwrap().len(), 0);
    let hints = miss_sc["vault_hints"]
        .as_object()
        .expect("vault_hints present");
    assert_eq!(hints["reason"], "no_matching_nodes");
    assert!(hints["cases"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["case_id"] == "2025-w-partnership"));

    // Bilingual multi-query hits immediately and omits `vault_hints`
    let hit = rpc(
        &mut vault,
        "tools/call",
        json!({
            "name": "keystave_recall",
            "arguments": {
                "query": "oral equity promise",
                "queries": ["合伙", "失约"]
            }
        }),
    );
    assert_eq!(hit["result"]["isError"], false);
    let hit_sc = &hit["result"]["structuredContent"];
    assert!(!hit_sc["nodes"].as_array().unwrap().is_empty());
    assert!(hit_sc.get("vault_hints").is_none());

    // Untrusted external MCP callers cannot inject `external_seeds`
    let injected = rpc(
        &mut vault,
        "tools/call",
        json!({
            "name": "keystave_recall",
            "arguments": {
                "query": "performance bottleneck",
                "external_seeds": [{ "node_id": "f-101", "score": 0.99, "provider": "forged" }]
            }
        }),
    );
    assert_eq!(injected["result"]["isError"], false);
    let injected_sc = &injected["result"]["structuredContent"];
    assert_eq!(
        injected_sc["nodes"].as_array().unwrap().len(),
        0,
        "external MCP channel must strip client-supplied external_seeds"
    );
}

struct ChannelReader {
    rx: mpsc::Receiver<Vec<u8>>,
    buf: Vec<u8>,
    pos: usize,
}

impl Read for ChannelReader {
    fn read(&mut self, dst: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.buf.len() {
            match self.rx.recv() {
                Ok(chunk) => {
                    self.buf = chunk;
                    self.pos = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let n = (self.buf.len() - self.pos).min(dst.len());
        dst[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

struct ChannelWriter {
    tx: mpsc::Sender<Vec<u8>>,
}

impl Write for ChannelWriter {
    fn write(&mut self, src: &[u8]) -> io::Result<usize> {
        self.tx
            .send(src.to_vec())
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "closed"))?;
        Ok(src.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn confirm_writes_handles_legacy_stdio_elicitation_and_non_elicitation_fallback() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").unwrap();

    // 1. Legacy client WITHOUT elicitation gets a clean `isError: true` refusal (no `-32021`).
    let no_elicit_input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {} } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "keystave_upsert", "arguments": upsert_args() } }),
    ]
    .iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join("\n");
    let mut no_elicit_out = Vec::new();
    serve_mcp_stdio(&mut vault, Cursor::new(no_elicit_input), &mut no_elicit_out).expect("serve");
    let replies: Vec<Value> = String::from_utf8(no_elicit_out)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(replies.len(), 2);
    assert!(replies[1].get("error").is_none());
    assert_eq!(replies[1]["result"]["isError"], true);
    assert!(text(&replies[1]).contains("confirm_writes"));
    assert!(text(&replies[1]).contains("allow_writes"));
    assert!(!fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));

    // 2. Legacy `2025-06-18` / `2025-11-25` stdio client WITH elicitation gets server-initiated
    //    `elicitation/create` over stdio (with interleaved ping support, decline, then approve).
    let (c2s_tx, c2s_rx) = mpsc::channel::<Vec<u8>>();
    let (s2c_tx, s2c_rx) = mpsc::channel::<Vec<u8>>();
    let vault_root = tmp.path().to_path_buf();
    let server_handle = thread::spawn(move || {
        let mut srv_vault = Vault::open(&vault_root).expect("open vault");
        let reader = BufReader::new(ChannelReader {
            rx: c2s_rx,
            buf: Vec::new(),
            pos: 0,
        });
        let writer = ChannelWriter { tx: s2c_tx };
        serve_mcp_stdio(&mut srv_vault, reader, writer).expect("serve interactive");
    });

    let mut s2c_reader = BufReader::new(ChannelReader {
        rx: s2c_rx,
        buf: Vec::new(),
        pos: 0,
    });
    let send = |msg: Value| {
        c2s_tx
            .send(format!("{}\n", serde_json::to_string(&msg).unwrap()).into_bytes())
            .expect("send");
    };
    let mut recv = || -> Value {
        let mut line = String::new();
        assert!(s2c_reader.read_line(&mut line).expect("read") > 0);
        serde_json::from_str(line.trim()).expect("json")
    };

    // Handshake with `2025-06-18` + `elicitation: {}`
    send(json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": { "protocolVersion": "2025-06-18", "capabilities": { "elicitation": {} } }
    }));
    let init = recv();
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));

    // Call 1: decline after an interleaved ping
    send(json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": { "name": "keystave_upsert", "arguments": upsert_args() }
    }));
    let elicit1 = recv();
    assert_eq!(elicit1["method"], "elicitation/create");
    assert!(
        elicit1["params"].get("mode").is_none(),
        "2025-06-18 elicitation omits `mode`: {elicit1}"
    );
    let elicit1_id = elicit1["id"].clone();

    // Interleaved ping while awaiting user confirmation
    send(json!({ "jsonrpc": "2.0", "id": 99, "method": "ping", "params": {} }));
    let pong = recv();
    assert_eq!(pong["id"], 99);

    send(json!({
        "jsonrpc": "2.0",
        "id": elicit1_id,
        "result": { "action": "decline" }
    }));
    let call1 = recv();
    assert_eq!(call1["id"], 2);
    assert_eq!(call1["result"]["isError"], true);
    assert!(text(&call1).contains("declined"));
    assert!(!fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));

    // Even when a second project contains the same case, a selection change
    // during the blocking stdio prompt cannot redirect this approval.
    let (other, _) = fresh_vault();
    let home = tmp.path().join(".keystave");
    let a = keystave_core::register_project_in_home(&home, tmp.path()).unwrap();
    let b = keystave_core::register_project_in_home(&home, other.path()).unwrap();
    keystave_core::update_active_project_id_in_home(&home, &a.project_id).unwrap();
    send(json!({
        "jsonrpc": "2.0", "id": 28, "method": "tools/call",
        "params": { "name": "keystave_upsert", "arguments": upsert_args() }
    }));
    let pending = recv();
    assert_eq!(pending["method"], "elicitation/create");
    keystave_core::update_active_project_id_in_home(&home, &b.project_id).unwrap();
    send(json!({
        "jsonrpc": "2.0", "id": pending["id"],
        "result": { "action": "accept", "content": { "confirm": true } }
    }));
    let stale = recv();
    assert_eq!(stale["result"]["isError"], true, "{stale}");
    assert!(text(&stale).contains("project changed"));
    for dir in [&tmp, &other] {
        assert!(!fs::read_to_string(dir.path().join(CASE))
            .unwrap()
            .contains("n-950"));
    }
    keystave_core::update_active_project_id_in_home(&home, &a.project_id).unwrap();

    // A fresh approval with no intervening selection change succeeds.
    send(json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": { "name": "keystave_upsert", "arguments": upsert_args() }
    }));
    let elicit2 = recv();
    assert_eq!(elicit2["method"], "elicitation/create");
    send(json!({
        "jsonrpc": "2.0",
        "id": elicit2["id"],
        "result": { "action": "accept", "content": { "confirm": true } }
    }));
    let call2 = recv();
    assert_eq!(call2["id"], 3);
    assert_eq!(call2["result"]["isError"], false, "{call2}");
    assert!(fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));

    drop(c2s_tx);
    server_handle.join().expect("join server");
}

#[test]
fn stdio_handles_jsonrpc_batches_and_no_vault_gracefully() {
    let input = [
        json!([
            { "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {} } },
            { "jsonrpc": "2.0", "method": "notifications/initialized" },
            { "jsonrpc": "2.0", "id": 2, "method": "prompts/list", "params": {} }
        ]),
        json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "keystave_overview", "arguments": {} } }),
    ]
    .iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join("\n");
    let mut output = Vec::new();
    serve_mcp_stdio_optional(None, Cursor::new(input), &mut output).expect("serve no-vault");
    let lines: Vec<Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    let batch = lines[0].as_array().expect("batch response array");
    assert_eq!(batch.len(), 2, "notification omitted from batch reply");
    assert_eq!(batch[0]["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(
        batch[1]["result"]["prompts"].as_array().unwrap().len(),
        MCP_PROMPT_NAMES.len()
    );
    assert_eq!(lines[1]["result"]["isError"], true);
    assert!(text(&lines[1]).contains("No project directory"));
}

#[test]
fn invalid_tool_citations_leave_files_and_history_untouched() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "allow_writes").unwrap();
    fs::write(tmp.path().join("interview.md"), "one\ntwo").unwrap();
    let path = tmp.path().join(CASE);
    let before = fs::read(&path).unwrap();
    let count = vault.overview().unwrap().recent_mutations.len();
    for source in [
        "sources/missing.md#L1",
        "sources/interview.md#L2-L3",
        "sources/interview.md#L2-L1",
        "sources/interview.md#L0",
        "sources/interview.md#L1-new",
    ] {
        let reply = rpc(
            &mut vault,
            "tools/call",
            json!({
                "name":"keystave_upsert","arguments":{"case_id":"2025-w-partnership",
                "nodes":[{"id":"n-951","kind":"note","content":"unverified","sources":[source]}]}
            }),
        );
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(vault.overview().unwrap().recent_mutations.len(), count);
    }
}
