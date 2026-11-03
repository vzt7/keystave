//! Keystave's MCP server: one dispatcher for `ks mcp` (stdio), the desktop host's `--mcp`
//! (stdio) and `POST /api/mcp` (HTTP, through `dispatch_builtin_mcp_rpc`).
//!
//! It speaks MCP 2026-07-28 only: every request is stateless and carries its protocol version and
//! client capabilities in `_meta`; there is no `initialize` handshake (a client that sends one is
//! told which version to use). Writes pass the `[mcp] permission` gate (`mcp_confirm.rs`).

use std::io::{self, BufRead, Write};
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::mcp_confirm::{
    confirm_elicitation, elicitation_approved, is_write_tool, sign_request_state,
    verify_request_state, McpPermission, CONFIRM_INPUT_KEY,
};
use crate::{BranchWhatIfRequest, InvalidateRequest, RecallRequest, UpsertCaseRequest, Vault};

pub const MCP_PROTOCOL_VERSION: &str = "2026-07-28";
const META_PROTOCOL_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";
const UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
const MISSING_CLIENT_CAPABILITY: i64 = -32021;
const INSTRUCTIONS: &str = "Keystave is a bi-temporal causal notebook kept as Markdown. Recall before answering about the vault; writes are recorded and undoable, falsifying never deletes a node, and what-if branches are SQLite-only sandboxes.";

const READ_ONLY_REFUSAL: &str = "Refused: Keystave's MCP permission is read_only, so external agents cannot change the vault. Describe the change so the user can make it, or ask them to allow writes in Keystave › Settings › MCP.";
const DECLINED: &str = "The user declined this change in Keystave's confirmation. Do not retry it; ask what they would like instead.";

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl JsonRpcError {
    fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    fn unsupported_version(requested: &str) -> Self {
        Self {
            code: UNSUPPORTED_PROTOCOL_VERSION,
            message: format!(
                "Unsupported protocol version: Keystave's MCP server speaks {MCP_PROTOCOL_VERSION} only (per-request _meta, no initialize handshake)"
            ),
            data: Some(json!({ "supported": [MCP_PROTOCOL_VERSION], "requested": requested })),
        }
    }
}

/// How one request is served: who its writes are attributed to and what the permission allows.
pub struct McpCallOptions<'a> {
    pub channel: &'a str,
    pub permission: McpPermission,
}

/// `[mcp] permission` of the vault's root config (`allow_writes` when unset or unknown).
pub fn mcp_permission_of(vault: &Vault) -> McpPermission {
    McpPermission::parse(Vault::read_mcp_permission_from_root(vault.root()))
        .unwrap_or(McpPermission::AllowWrites)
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
    let stdout = io::stdout();
    serve_mcp_stdio(&mut vault, stdin.lock(), stdout.lock())
}

/// The stdio loop over any line streams (tests drive it with buffers). Each request is handled
/// on its own; the `[mcp] permission` is re-read for each one, so a change in Settings applies
/// to a running `ks mcp` at once.
pub fn serve_mcp_stdio<R: BufRead, W: Write>(
    vault: &mut Vault,
    reader: R,
    mut writer: W,
) -> Result<()> {
    for line in reader.lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(e) => {
                write_line(
                    &mut writer,
                    &error_response(
                        Value::Null,
                        JsonRpcError::new(-32700, format!("Parse error: {e}")),
                    ),
                )?;
                continue;
            }
        };
        // Responses and notifications (no `method`, or no `id`) need no answer.
        let (Some(_), Some(id)) = (message.get("method"), message.get("id").cloned()) else {
            continue;
        };
        let response = handle_rpc_value(vault, &message, "mcp");
        write_line(&mut writer, &JsonRpcResponse { id, ..response })?;
    }
    Ok(())
}

fn write_line<W: Write>(writer: &mut W, response: &JsonRpcResponse) -> Result<()> {
    writeln!(writer, "{}", serde_json::to_string(response)?)?;
    writer.flush()?;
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

/// Handles a single MCP JSON-RPC 2.0 request with a custom mutation channel label, under the
/// vault's own `[mcp] permission`.
pub fn handle_rpc_request_with_channel(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
    channel: &str,
) -> JsonRpcResponse {
    let permission = mcp_permission_of(vault);
    let opts = McpCallOptions {
        channel,
        permission,
    };
    handle_rpc_request_with_options(vault, id, method, params, &opts)
}

/// Handles one 2026-07-28 request: checks its `_meta`, then serves it.
pub fn handle_rpc_request_with_options(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
    opts: &McpCallOptions<'_>,
) -> JsonRpcResponse {
    match serve(vault, method, params, opts) {
        Ok(result) => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(complete(result)),
            error: None,
        },
        Err(error) => error_response(id, error),
    }
}

fn error_response(id: Value, error: JsonRpcError) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: None,
        error: Some(error),
    }
}

fn server_info() -> Value {
    json!({ "name": "keystave-mcp", "version": env!("CARGO_PKG_VERSION") })
}

fn serve(
    vault: &mut Vault,
    method: &str,
    params: &Value,
    opts: &McpCallOptions<'_>,
) -> Result<Value, JsonRpcError> {
    let meta = params.get("_meta");
    if method == "initialize" {
        let requested = params
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or("");
        return Err(JsonRpcError::unsupported_version(requested));
    }
    let Some(version) = meta
        .and_then(|m| m.get(META_PROTOCOL_VERSION))
        .and_then(Value::as_str)
    else {
        return Err(JsonRpcError {
            code: -32602,
            message: format!(
                "Invalid params: _meta is missing {META_PROTOCOL_VERSION} (this server speaks MCP {MCP_PROTOCOL_VERSION})"
            ),
            data: Some(json!({ "supported": [MCP_PROTOCOL_VERSION] })),
        });
    };
    if version != MCP_PROTOCOL_VERSION {
        return Err(JsonRpcError::unsupported_version(version));
    }
    let Some(capabilities) = meta
        .and_then(|m| m.get(META_CLIENT_CAPABILITIES))
        .filter(|c| c.is_object())
    else {
        return Err(JsonRpcError::new(
            -32602,
            format!("Invalid params: _meta is missing {META_CLIENT_CAPABILITIES}"),
        ));
    };
    Ok(match method {
        "server/discover" => json!({
            "supportedVersions": [MCP_PROTOCOL_VERSION],
            "capabilities": { "tools": {} },
            "instructions": INSTRUCTIONS
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": mcp_tool_definitions() }),
        "tools/call" => call_tool(vault, params, opts, capabilities)?,
        _ => {
            return Err(JsonRpcError::new(
                -32601,
                format!("Method not found: {method}"),
            ))
        }
    })
}

/// Stamps a result: `resultType` (unless it is already `input_required`) and serverInfo.
fn complete(mut result: Value) -> Value {
    if let Some(obj) = result.as_object_mut() {
        obj.entry("resultType").or_insert_with(|| json!("complete"));
        let meta = obj.entry("_meta").or_insert_with(|| json!({}));
        if let Some(meta) = meta.as_object_mut() {
            meta.insert(META_SERVER_INFO.to_string(), server_info());
        }
    }
    result
}

fn tool_result(payload: Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() }],
        "structuredContent": payload,
        "isError": false
    })
}

fn tool_error(text: impl Into<String>) -> Value {
    json!({ "content": [{ "type": "text", "text": text.into() }], "isError": true })
}

/// `tools/call` behind the permission gate.
fn call_tool(
    vault: &mut Vault,
    params: &Value,
    opts: &McpCallOptions<'_>,
    capabilities: &Value,
) -> Result<Value, JsonRpcError> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if is_write_tool(name) {
        match opts.permission {
            McpPermission::AllowWrites => {}
            McpPermission::ReadOnly => return Ok(tool_error(READ_ONLY_REFUSAL)),
            McpPermission::ConfirmWrites => {
                if let Some(instead) = confirm_write(params, name, &args, capabilities)? {
                    return Ok(instead);
                }
            }
        }
    }
    Ok(
        match dispatch_tool_call_with_channel(vault, name, args, opts.channel) {
            Ok(payload) => tool_result(payload),
            Err(err) => tool_error(format!("Error: {err}")),
        },
    )
}

/// Asks the user through a multi round-trip request. `Ok(None)`: the user approved, run the
/// call. `Ok(Some(result))`: answer with this instead (the `InputRequiredResult` that asks, or
/// the refusal after a decline).
fn confirm_write(
    params: &Value,
    name: &str,
    args: &Value,
    capabilities: &Value,
) -> Result<Option<Value>, JsonRpcError> {
    let can_ask = capabilities
        .get("elicitation")
        .and_then(Value::as_object)
        .is_some_and(|e| e.is_empty() || e.contains_key("form"));
    if !can_ask {
        return Err(JsonRpcError {
            code: MISSING_CLIENT_CAPABILITY,
            message:
                "Missing required client capability: Keystave asks the user before external writes"
                    .to_string(),
            data: Some(json!({ "requiredCapabilities": { "elicitation": { "form": {} } } })),
        });
    }
    let answer = params
        .get("inputResponses")
        .and_then(|r| r.get(CONFIRM_INPUT_KEY));
    let state = params.get("requestState").and_then(Value::as_str);
    match (answer, state) {
        (Some(answer), Some(state)) => {
            if !verify_request_state(state, name, args) {
                return Err(JsonRpcError::new(
                    -32602,
                    "Invalid params: requestState is invalid or expired; call the tool again",
                ));
            }
            Ok((!elicitation_approved(answer)).then(|| tool_error(DECLINED)))
        }
        _ => Ok(Some(json!({
            "resultType": "input_required",
            "inputRequests": {
                CONFIRM_INPUT_KEY: { "method": "elicitation/create", "params": confirm_elicitation(name, args) }
            },
            "requestState": sign_request_state(name, args)
        }))),
    }
}

/// Parses and handles a JSON-RPC 2.0 `Value` payload against a Vault (its own permission).
pub fn handle_rpc_value(vault: &mut Vault, payload: &Value, channel: &str) -> JsonRpcResponse {
    let permission = mcp_permission_of(vault);
    let opts = McpCallOptions {
        channel,
        permission,
    };
    handle_rpc_value_with_options(vault, payload, &opts)
}

/// [`handle_rpc_value`] with explicit options (the desktop host passes its cached permission).
pub fn handle_rpc_value_with_options(
    vault: &mut Vault,
    payload: &Value,
    opts: &McpCallOptions<'_>,
) -> JsonRpcResponse {
    let id = payload.get("id").cloned().unwrap_or_else(|| json!(1));
    let Some(method) = payload.get("method").and_then(|v| v.as_str()) else {
        return error_response(
            id,
            JsonRpcError::new(-32600, "Invalid Request: missing `method` field"),
        );
    };
    let params = payload
        .get("params")
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    handle_rpc_request_with_options(vault, id, method, &params, opts)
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
            "title": "Recall vault context",
            "description": "High-SNR bi-temporal context recall across cases, @entity trajectories, causal edges, and principles.",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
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
            "title": "Write nodes into a case",
            "description": "Directly weave structured bi-temporal nodes (@time, @entity, polarized causal edges) into local cases/<case_id>.md and sync to SQLite in <5ms. An existing id is rewritten whole, so list its edges (a rewrite that would drop them is refused). With a what-if/* branch_id the nodes become sandbox steps in SQLite and no Markdown changes. Recorded in the mutation log (undoable).",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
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
            "title": "Falsify a node",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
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
            "title": "Create a what-if branch",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false },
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
            "title": "Vault overview",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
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
