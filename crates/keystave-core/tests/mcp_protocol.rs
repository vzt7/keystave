//! MCP protocol behaviour (2026-07-28 only): per-request `_meta`, tool annotations, and the
//! `[mcp] permission` gate with its multi round-trip confirmation.

use std::fs;
use std::io::Cursor;

use keystave_core::{fixtures, handle_rpc_value, serve_mcp_stdio, Vault};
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
fn requests_are_stateless_and_versioned() {
    let (_tmp, mut vault) = fresh_vault();
    let discover = rpc(&mut vault, "server/discover", json!({}));
    assert_eq!(discover["result"]["resultType"], "complete");
    assert_eq!(
        discover["result"]["supportedVersions"],
        json!(["2026-07-28"])
    );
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
    assert_eq!(refused["error"]["data"]["supported"], json!(["2026-07-28"]));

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
}

#[test]
fn handshake_clients_are_told_which_version_to_speak() {
    let (_tmp, mut vault) = fresh_vault();
    let initialize = raw(
        &mut vault,
        "initialize",
        json!({ "protocolVersion": "2025-11-25", "capabilities": {} }),
    );
    assert_eq!(initialize["error"]["code"], -32022);
    assert_eq!(initialize["error"]["data"]["requested"], "2025-11-25");
    assert!(initialize["error"]["message"]
        .as_str()
        .unwrap()
        .contains("2026-07-28"));

    let bare = raw(&mut vault, "tools/list", json!({}));
    assert_eq!(bare["error"]["code"], -32602);
    assert_eq!(bare["error"]["data"]["supported"], json!(["2026-07-28"]));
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
    let read = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_recall", "arguments": { "query": "失约" } }),
    );
    assert_eq!(read["result"]["isError"], false);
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
