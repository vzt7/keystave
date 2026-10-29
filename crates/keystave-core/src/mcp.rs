use std::io::{self, BufRead, Write};
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{BranchWhatIfRequest, InvalidateRequest, RecallRequest, UpsertCaseRequest, Vault};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct JsonRpcRequest {
    #[serde(default)]
    pub jsonrpc: Option<String>,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
}

/// Runs the Keystave Headless MCP Server over `stdio` (JSON-RPC 2.0 line-delimited).
pub fn run_mcp_stdio(vault_root: &Path) -> Result<()> {
    let mut vault = if vault_root.join(".keystave").exists() {
        Vault::open(vault_root)?
    } else {
        Vault::init(vault_root)?
    };
    vault.sync_all()?;

    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let req: JsonRpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                let err_resp = JsonRpcResponse {
                    jsonrpc: "2.0",
                    id: Value::Null,
                    result: None,
                    error: Some(JsonRpcError {
                        code: -32700,
                        message: format!("Parse error: {e}"),
                    }),
                };
                writeln!(stdout, "{}", serde_json::to_string(&err_resp)?)?;
                stdout.flush()?;
                continue;
            }
        };

        // Notifications (without `id`) do not expect a response
        let Some(req_id) = req.id.clone() else {
            continue;
        };

        let response = handle_rpc_request(&mut vault, req_id, &req.method, &req.params);
        writeln!(stdout, "{}", serde_json::to_string(&response)?)?;
        stdout.flush()?;
    }

    Ok(())
}

/// Handles a single MCP JSON-RPC 2.0 request (defaulting mutation channel to `"mcp"`).
pub fn handle_rpc_request(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
) -> JsonRpcResponse {
    handle_rpc_request_with_channel(vault, id, method, params, "mcp")
}

/// Handles a single MCP JSON-RPC 2.0 request with a custom mutation channel label.
pub fn handle_rpc_request_with_channel(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
    channel: &str,
) -> JsonRpcResponse {
    match method {
        "initialize" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "keystave-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                }
            })),
            error: None,
        },
        "ping" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({})),
            error: None,
        },
        "tools/list" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({
                "tools": mcp_tool_definitions()
            })),
            error: None,
        },
        "tools/call" => {
            let tool_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match dispatch_tool_call_with_channel(vault, tool_name, args, channel) {
                Ok(payload) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": serde_json::to_string_pretty(&payload).unwrap_or_default()
                            }
                        ],
                        "structuredContent": payload,
                        "isError": false
                    })),
                    error: None,
                },
                Err(err) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": format!("Error: {err}")
                            }
                        ],
                        "isError": true
                    })),
                    error: None,
                },
            }
        }
        _ => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32601,
                message: format!("Method not found: {method}"),
            }),
        },
    }
}

/// Parses and handles a JSON-RPC 2.0 `Value` payload against a Vault.
pub fn handle_rpc_value(vault: &mut Vault, payload: &Value, channel: &str) -> JsonRpcResponse {
    let id = payload.get("id").cloned().unwrap_or_else(|| json!(1));
    let Some(method) = payload.get("method").and_then(|v| v.as_str()) else {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32600,
                message: "Invalid Request: missing `method` field".to_string(),
            }),
        };
    };
    let params = payload
        .get("params")
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    handle_rpc_request_with_channel(vault, id, method, &params, channel)
}

pub fn dispatch_tool_call(vault: &mut Vault, tool_name: &str, args: Value) -> Result<Value> {
    dispatch_tool_call_with_channel(vault, tool_name, args, "mcp")
}

pub fn dispatch_tool_call_with_channel(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    channel: &str,
) -> Result<Value> {
    // Opportunistically refresh any modified .md files on disk (`<1ms` hash check)
    vault.sync_all()?;

    let effective_channel = if channel.trim().is_empty() {
        "mcp"
    } else {
        channel.trim()
    };

    match tool_name {
        "keystave_recall" => {
            let req: RecallRequest = serde_json::from_value(args)?;
            let res = vault.recall(&req)?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_upsert" => {
            let req: UpsertCaseRequest = serde_json::from_value(args)?;
            let res = vault.upsert(&req, effective_channel)?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_invalidate" => {
            let req: InvalidateRequest = serde_json::from_value(args)?;
            let res = vault.invalidate(&req, effective_channel)?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_branch_what_if" => {
            let req: BranchWhatIfRequest = serde_json::from_value(args)?;
            let res = vault.branch_what_if(&req)?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_overview" => {
            let res = vault.overview()?;
            Ok(serde_json::to_value(res)?)
        }
        _ => anyhow::bail!("Unknown MCP tool: {tool_name}"),
    }
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "keystave_recall",
            "description": "High-SNR bi-temporal context recall across cases, @entity trajectories, causal edges, and principles.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "query": { "type": "string", "description": "Search keywords or topic phrase (FTS5 + substring match)" },
                    "entities": { "type": "array", "items": { "type": "string" }, "description": "Optional @entity names to recall cross-case trajectories, e.g. ['老张', 'W女士']" },
                    "case_ids": { "type": "array", "items": { "type": "string" }, "description": "Optional filter by case IDs" },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "Optional filter by tags, e.g. ['partnership', 'equity']" },
                    "as_of_time": { "type": "string", "description": "Optional ISO-8601 cognitive time-travel timestamp to restore historical snapshot" },
                    "hop_depth": { "type": "integer", "default": 2, "description": "Number of causal hops to expand" },
                    "include_principles": { "type": "boolean", "default": true, "description": "Whether to automatically include matching principles from principles/*.md" }
                }
            }
        },
        {
            "name": "keystave_upsert",
            "description": "Directly weave structured bi-temporal nodes (@time, @entity, polarized causal edges) into local cases/<case_id>.md and sync to SQLite in <5ms.",
            "inputSchema": {
                "type": "object",
                "required": ["case_id", "nodes"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "case_id": { "type": "string", "description": "Target case ID (creates cases/<case_id>.md if missing)" },
                    "case_meta": {
                        "type": "object",
                        "properties": {
                            "title": { "type": "string" },
                            "mode": { "type": "string" },
                            "track": { "type": "string" },
                            "tags": { "type": "array", "items": { "type": "string" } },
                            "status": { "type": "string", "enum": ["active", "closed", "archived"] },
                            "summary": { "type": "string" }
                        }
                    },
                    "branch_id": { "type": "string", "default": "main" },
                    "section_heading": { "type": "string", "description": "Markdown H2 section heading to group nodes under" },
                    "nodes": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["id", "node_type", "content"],
                            "properties": {
                                "id": { "type": "string" },
                                "node_type": { "type": "string", "description": "fact, note, idea, decision, outcome, canon, scene, etc." },
                                "event_time": { "type": "string" },
                                "entities": { "type": "array", "items": { "type": "string" } },
                                "is_folded": { "type": "boolean" },
                                "content": { "type": "string" },
                                "causes": { "type": "array", "items": { "type": "string" } },
                                "supports": { "type": "array", "items": { "type": "string" } },
                                "depends_on": { "type": "array", "items": { "type": "string" } },
                                "links": { "type": "array", "items": { "type": "string" } },
                                "falsifies": { "type": "array", "items": { "type": "string" } },
                                "supersedes": { "type": "array", "items": { "type": "string" } }
                            }
                        }
                    }
                }
            }
        },
        {
            "name": "keystave_invalidate",
            "description": "Non-destructively falsify a hypothesis/decision node (recording invalidated_at and ! falsifies edge) and cascade 'stale' status to downstream dependents.",
            "inputSchema": {
                "type": "object",
                "required": ["case_id", "target_node_id"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "case_id": { "type": "string" },
                    "branch_id": { "type": "string", "default": "main" },
                    "target_node_id": { "type": "string", "description": "ID of the node being falsified (e.g. #n-301)" },
                    "falsified_by_node_id": { "type": "string", "description": "ID of the new evidence/note node that falsifies target_node_id" },
                    "invalidated_at": { "type": "string", "description": "ISO-8601 date when falsification occurred" }
                }
            }
        },
        {
            "name": "keystave_branch_what_if",
            "description": "Create an isolated what-if/<slug> counterfactual sandbox branch in SQLite from a pivot node without modifying main .md files.",
            "inputSchema": {
                "type": "object",
                "required": ["branch_id", "pivot_node_id", "case_id", "title"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "branch_id": { "type": "string", "description": "Branch slug, e.g. 'what-if/accept-offer'" },
                    "parent_branch_id": { "type": "string", "default": "main" },
                    "pivot_node_id": { "type": "string" },
                    "case_id": { "type": "string" },
                    "title": { "type": "string" },
                    "hypothesis": { "type": "string" },
                    "nodes": { "type": "array", "items": { "type": "object" } }
                }
            }
        },
        {
            "name": "keystave_overview",
            "description": "Return global Vault overview including available projects (when scope is 'all'), cases, tracks, top @entities, active/falsified/stale node counts, and recent mutations.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all'" }
                }
            }
        }
    ])
}
