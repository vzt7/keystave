//! Upsert guards that protect vault invariants for every caller (MCP, desktop, assistant):
//! what-if branches never reach mainline Markdown, and a rewrite never drops a node's edges.

use std::fs;

use keystave_core::{fixtures, handle_rpc_value, Vault};
use serde_json::{json, Value};
use tempfile::TempDir;

const CASE: &str = ".keystave/cases/2025-w-partnership.md";

fn fresh_vault() -> (TempDir, Vault) {
    let tmp = TempDir::new().expect("tempdir");
    let vault = fixtures::init_with_w_partnership_sample(tmp.path()).expect("init");
    (tmp, vault)
}

fn rpc(vault: &mut Vault, method: &str, mut params: Value) -> Value {
    params["_meta"] = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
    });
    let request = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
    serde_json::to_value(handle_rpc_value(vault, &request, "mcp:test")).expect("json")
}

fn upsert_args(branch: &str) -> Value {
    json!({
        "case_id": "2025-w-partnership",
        "branch_id": branch,
        "nodes": [{ "id": "n-950", "node_type": "note", "content": "外部补充", "supports": ["d-401"] }]
    })
}

#[test]
fn a_what_if_upsert_stays_in_the_sandbox() {
    let (tmp, mut vault) = fresh_vault();
    rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_branch_what_if", "arguments": { "branch_id": "what-if/keep-talking", "pivot_node_id": "d-401", "case_id": "2025-w-partnership", "title": "继续谈" } }),
    );
    let before = fs::read_to_string(tmp.path().join(CASE)).unwrap();
    let result = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args("what-if/keep-talking") }),
    );
    assert_eq!(result["result"]["isError"], false, "{result}");
    assert_eq!(
        result["result"]["structuredContent"]["file_path"],
        "what-if/keep-talking"
    );
    assert_eq!(
        fs::read_to_string(tmp.path().join(CASE)).unwrap(),
        before,
        "mainline Markdown untouched"
    );
}

#[test]
fn rewriting_a_node_without_its_edges_is_refused() {
    let (_tmp, mut vault) = fresh_vault();
    let first = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": upsert_args("main") }),
    );
    assert_eq!(first["result"]["isError"], false, "{first}");
    let bare = json!({ "case_id": "2025-w-partnership", "nodes": [{ "id": "n-950", "node_type": "note", "content": "改写" }] });
    let refused = rpc(
        &mut vault,
        "tools/call",
        json!({ "name": "keystave_upsert", "arguments": bare }),
    );
    assert_eq!(refused["result"]["isError"], true);
    assert!(refused["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("already exists with 1 edge"));
}
