//! MCP protocol behaviour: both eras, tool annotations, branch safety, and the `[mcp]
//! permission` gate with its confirmation round trips.

use std::fs;
use std::io::Cursor;

use keystave_core::{handle_rpc_value, serve_mcp_stdio, Vault};
use serde_json::{json, Value};
use tempfile::TempDir;

const CASE: &str = "cases/2025-w-partnership.md";

fn fresh_vault() -> (TempDir, Vault) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init");
    (tmp, vault)
}

fn modern_meta(capabilities: Value) -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "test", "version": "1" },
        "io.modelcontextprotocol/clientCapabilities": capabilities
    })
}

fn rpc(vault: &mut Vault, method: &str, params: Value) -> Value {
    let response = handle_rpc_value(
        vault,
        &json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params }),
        "mcp:test",
    );
    serde_json::to_value(response).expect("json")
}

fn upsert_args(branch: &str) -> Value {
    json!({
        "case_id": "2025-w-partnership",
        "branch_id": branch,
        "nodes": [{ "id": "n-950", "node_type": "note", "content": "外部补充", "supports": ["d-401"] }]
    })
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
fn legacy_initialize_negotiates_a_supported_revision() {
    let (_tmp, mut vault) = fresh_vault();
    let answer = |vault: &mut Vault, requested: &str| {
        rpc(
            vault,
            "initialize",
            json!({ "protocolVersion": requested, "capabilities": {} }),
        )["result"]["protocolVersion"]
            .clone()
    };
    assert_eq!(answer(&mut vault, "2025-06-18"), "2025-06-18");
    assert_eq!(answer(&mut vault, "2024-11-05"), "2024-11-05");
    assert_eq!(answer(&mut vault, "1999-01-01"), "2025-11-25");
}

#[test]
fn modern_requests_are_stateless_and_versioned() {
    let (_tmp, mut vault) = fresh_vault();
    let discover = rpc(
        &mut vault,
        "server/discover",
        json!({ "_meta": modern_meta(json!({})) }),
    );
    assert_eq!(discover["result"]["resultType"], "complete");
    assert!(discover["result"]["supportedVersions"]
        .as_array()
        .unwrap()
        .contains(&json!("2026-07-28")));
    assert_eq!(
        discover["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"],
        "keystave-mcp"
    );

    let recall = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_recall", "arguments": { "query": "失约" }, "_meta": modern_meta(json!({})) }),
    );
    assert_eq!(recall["result"]["resultType"], "complete");
    assert_eq!(recall["result"]["isError"], false);

    let mut wrong = modern_meta(json!({}));
    wrong["io.modelcontextprotocol/protocolVersion"] = json!("2030-01-01");
    let refused = rpc(&mut vault, "tools/list", json!({ "_meta": wrong }));
    assert_eq!(refused["error"]["code"], -32022);
    assert_eq!(refused["error"]["data"]["requested"], "2030-01-01");

    let mut missing = modern_meta(json!({}));
    missing
        .as_object_mut()
        .unwrap()
        .remove("io.modelcontextprotocol/clientCapabilities");
    assert_eq!(
        rpc(&mut vault, "tools/list", json!({ "_meta": missing }))["error"]["code"],
        -32602
    );
}

#[test]
fn read_only_refuses_writes_but_not_reads() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "read_only").unwrap();
    let before = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let write = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args("main") }),
    );
    assert_eq!(write["result"]["isError"], true);
    assert!(write["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("read_only"));
    assert_eq!(fs::read_to_string(tmp.path().join(CASE)).unwrap(), before);
    let read = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_recall", "arguments": { "query": "失约" } }),
    );
    assert_eq!(read["result"]["isError"], false);
}

#[test]
fn confirm_writes_asks_modern_clients_through_a_signed_round_trip() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").unwrap();
    let call = |extra: Value, capabilities: Value| {
        let mut params = json!({ "name": "keystave_upsert", "arguments": upsert_args("main"), "_meta": modern_meta(capabilities) });
        params
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        params
    };
    let elicit = json!({ "elicitation": { "form": {} } });

    let asked = rpc(&mut vault, "tools/call", call(json!({}), elicit.clone()));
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
            elicit.clone(),
        ),
    );
    assert_eq!(declined["result"]["isError"], true);
    assert!(declined["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("declined"));

    let tampered = rpc(
        &mut vault,
        "tools/call",
        call(
            json!({ "inputResponses": { "keystave_confirm": { "action": "accept", "content": { "confirm": true } } }, "requestState": format!("{state}0") }),
            elicit.clone(),
        ),
    );
    assert_eq!(tampered["error"]["code"], -32602);

    let approved = rpc(
        &mut vault,
        "tools/call",
        call(
            json!({ "inputResponses": { "keystave_confirm": { "action": "accept", "content": { "confirm": true } } }, "requestState": state }),
            elicit,
        ),
    );
    assert_eq!(approved["result"]["resultType"], "complete");
    assert_eq!(approved["result"]["isError"], false, "{approved}");
    assert!(fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));

    let cannot_ask = rpc(&mut vault, "tools/call", call(json!({}), json!({})));
    assert_eq!(cannot_ask["error"]["code"], -32021);
}

#[test]
fn confirm_writes_asks_legacy_stdio_clients_with_elicitation() {
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").unwrap();
    let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "keystave_upsert", "arguments": upsert_args("main") } });
    let input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": { "elicitation": {} } } }),
        call.clone(),
        json!({ "jsonrpc": "2.0", "id": 9, "method": "ping" }),
        json!({ "jsonrpc": "2.0", "id": "keystave-elicit-1", "result": { "action": "accept", "content": { "confirm": true } } }),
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

    assert_eq!(lines[0]["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(
        lines[1]["method"], "elicitation/create",
        "the server asks before writing"
    );
    assert_eq!(lines[2]["id"], 2);
    assert_eq!(lines[2]["result"]["isError"], false, "{}", lines[2]);
    assert_eq!(
        lines[3]["id"], 9,
        "a request that arrived while waiting is answered afterwards"
    );
    assert!(fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));

    // Without the capability there is no way to ask: refused, nothing written.
    let (tmp, mut vault) = fresh_vault();
    Vault::write_mcp_permission_to_root(tmp.path(), "confirm_writes").unwrap();
    let input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {} } }),
        call,
    ]
    .iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join("\n");
    let mut output = Vec::new();
    serve_mcp_stdio(&mut vault, Cursor::new(input), &mut output).expect("serve");
    let last: Value =
        serde_json::from_str(String::from_utf8(output).unwrap().lines().last().unwrap()).unwrap();
    assert_eq!(last["result"]["isError"], true);
    assert!(last["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("cannot show a confirmation"));
    assert!(!fs::read_to_string(tmp.path().join(CASE))
        .unwrap()
        .contains("n-950"));
}
