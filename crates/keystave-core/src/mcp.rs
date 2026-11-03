//! Keystave's MCP server: one dispatcher for `ks mcp` (stdio), the desktop host's `--mcp`
//! (stdio) and `POST /api/mcp` (HTTP, through `dispatch_builtin_mcp_rpc`).
//!
//! It is dual-era. A request whose `_meta` carries `io.modelcontextprotocol/protocolVersion` is
//! served statelessly as protocol 2026-07-28 (`server/discover`, `resultType`, multi round-trip
//! confirmation); a client that opens with `initialize` gets a negotiated legacy revision
//! (2025-11-25 back to 2024-11-05). Writes pass the `[mcp] permission` gate (`mcp_confirm.rs`).

use std::collections::VecDeque;
use std::io::{self, BufRead, Write};
use std::path::Path;

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::mcp_confirm::{
    confirm_elicitation, elicitation_approved, is_write_tool, sign_request_state,
    verify_request_state, McpPermission, CONFIRM_INPUT_KEY,
};
use crate::{BranchWhatIfRequest, InvalidateRequest, RecallRequest, UpsertCaseRequest, Vault};

const MODERN_VERSION: &str = "2026-07-28";
/// Handshake-based revisions, newest first; `initialize` answers the requested one when listed.
const LEGACY_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META_PROTOCOL_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";
const UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
const MISSING_CLIENT_CAPABILITY: i64 = -32021;
const INSTRUCTIONS: &str = "Keystave is a bi-temporal causal notebook kept as Markdown. Recall before answering about the vault; writes are recorded and undoable, falsifying never deletes a node, and what-if branches are SQLite-only sandboxes.";

const READ_ONLY_REFUSAL: &str = "Refused: Keystave's MCP permission is read_only, so external agents cannot change the vault. Describe the change so the user can make it, or ask them to allow writes in Keystave › Settings › MCP.";
const DECLINED: &str = "The user declined this change in Keystave's confirmation. Do not retry it; ask what they would like instead.";
const CANNOT_ASK_REFUSAL: &str = "Refused: Keystave asks the user before external writes (MCP permission confirm_writes), but this connection cannot show a confirmation. Connect through `ks mcp` with a client that supports MCP elicitation, or ask the user to allow writes in Keystave › Settings › MCP.";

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
}

/// How one request is served: who it is attributed to, what the permission allows, and (legacy
/// stdio sessions only) how to ask the user mid-call.
pub struct McpCallOptions<'a> {
    pub channel: &'a str,
    pub permission: McpPermission,
    /// Sends `elicitation/create` params to a legacy client and returns its result.
    pub legacy_elicit: Option<&'a mut dyn FnMut(Value) -> Result<Value>>,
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

/// The stdio loop over any line streams. A legacy client that declared `elicitation` in
/// `initialize` can be asked mid-call; messages that arrive while waiting are handled after.
pub fn serve_mcp_stdio<R: BufRead, W: Write>(
    vault: &mut Vault,
    reader: R,
    mut writer: W,
) -> Result<()> {
    let mut lines = reader.lines();
    let mut backlog: VecDeque<String> = VecDeque::new();
    let mut legacy_can_elicit = false;
    let mut elicitations = 0u64;

    loop {
        let line = match backlog.pop_front() {
            Some(line) => line,
            None => match lines.next() {
                Some(line) => line?,
                None => break,
            },
        };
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
        // A late answer to an elicitation we stopped waiting for: nothing to do.
        if message.get("method").is_none() {
            continue;
        }
        let req: JsonRpcRequest = match serde_json::from_value(message) {
            Ok(req) => req,
            Err(e) => {
                write_line(
                    &mut writer,
                    &error_response(
                        Value::Null,
                        JsonRpcError::new(-32600, format!("Invalid Request: {e}")),
                    ),
                )?;
                continue;
            }
        };
        // Notifications (without `id`) do not expect a response.
        let Some(req_id) = req.id.clone() else {
            continue;
        };
        if req.method == "initialize" {
            legacy_can_elicit = legacy_client_can_elicit(&req.params);
        }

        let permission = mcp_permission_of(vault);
        let response = {
            let call_id = req_id.clone();
            let mut ask = |params: Value| -> Result<Value> {
                elicitations += 1;
                elicit_over_stdio(
                    &mut lines,
                    &mut writer,
                    &mut backlog,
                    elicitations,
                    &call_id,
                    params,
                )
            };
            let mut opts = McpCallOptions {
                channel: "mcp",
                permission,
                legacy_elicit: if legacy_can_elicit {
                    Some(&mut ask)
                } else {
                    None
                },
            };
            handle_rpc_request_with_options(vault, req_id, &req.method, &req.params, &mut opts)
        };
        write_line(&mut writer, &response)?;
    }
    Ok(())
}

fn write_line<W: Write>(writer: &mut W, response: &JsonRpcResponse) -> Result<()> {
    writeln!(writer, "{}", serde_json::to_string(response)?)?;
    writer.flush()?;
    Ok(())
}

/// Sends one `elicitation/create` request and waits for its answer. Other messages are parked
/// in `backlog`; a cancellation of the tool call being confirmed ends the wait.
fn elicit_over_stdio<I, W>(
    lines: &mut I,
    writer: &mut W,
    backlog: &mut VecDeque<String>,
    sequence: u64,
    call_id: &Value,
    params: Value,
) -> Result<Value>
where
    I: Iterator<Item = io::Result<String>>,
    W: Write,
{
    let id = format!("keystave-elicit-{sequence}");
    writeln!(
        writer,
        "{}",
        json!({ "jsonrpc": "2.0", "id": id, "method": "elicitation/create", "params": params })
    )?;
    writer.flush()?;
    for line in lines.by_ref() {
        let line = line?;
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
            backlog.push_back(line);
            continue;
        };
        if message.get("method").is_none()
            && message.get("id").and_then(Value::as_str) == Some(id.as_str())
        {
            if let Some(error) = message.get("error") {
                bail!("the client could not ask the user: {error}");
            }
            return Ok(message.get("result").cloned().unwrap_or(Value::Null));
        }
        let cancels_call = message.get("method").and_then(Value::as_str)
            == Some("notifications/cancelled")
            && message.get("params").and_then(|p| p.get("requestId")) == Some(call_id);
        if cancels_call {
            bail!("the tool call was cancelled");
        }
        backlog.push_back(line);
    }
    bail!("the client closed the connection before answering")
}

/// Whether a legacy `initialize` declared form elicitation (`{}` means form for compatibility).
pub fn legacy_client_can_elicit(initialize_params: &Value) -> bool {
    initialize_params
        .get("capabilities")
        .and_then(|c| c.get("elicitation"))
        .and_then(Value::as_object)
        .is_some_and(|e| e.is_empty() || e.contains_key("form"))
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
/// vault's own `[mcp] permission` and without a way to ask the user mid-call.
pub fn handle_rpc_request_with_channel(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
    channel: &str,
) -> JsonRpcResponse {
    let permission = mcp_permission_of(vault);
    let mut opts = McpCallOptions {
        channel,
        permission,
        legacy_elicit: None,
    };
    handle_rpc_request_with_options(vault, id, method, params, &mut opts)
}

/// Handles one request in whichever era it speaks (see the module docs).
pub fn handle_rpc_request_with_options(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
    opts: &mut McpCallOptions<'_>,
) -> JsonRpcResponse {
    let meta = params.get("_meta");
    let outcome = match meta
        .and_then(|m| m.get(META_PROTOCOL_VERSION))
        .and_then(Value::as_str)
    {
        Some(version) => handle_modern(vault, method, params, version, opts),
        None => handle_legacy(vault, method, params, opts),
    };
    match outcome {
        Ok(result) => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(result),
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

fn supported_versions() -> Vec<&'static str> {
    std::iter::once(MODERN_VERSION)
        .chain(LEGACY_VERSIONS)
        .collect()
}

fn handle_legacy(
    vault: &mut Vault,
    method: &str,
    params: &Value,
    opts: &mut McpCallOptions<'_>,
) -> Result<Value, JsonRpcError> {
    match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("");
            let version = LEGACY_VERSIONS
                .into_iter()
                .find(|v| *v == requested)
                .unwrap_or(LEGACY_VERSIONS[0]);
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": server_info(),
                "instructions": INSTRUCTIONS
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": mcp_tool_definitions() })),
        "tools/call" => call_tool(vault, params, opts, None),
        _ => Err(JsonRpcError::new(
            -32601,
            format!("Method not found: {method}"),
        )),
    }
}

fn handle_modern(
    vault: &mut Vault,
    method: &str,
    params: &Value,
    version: &str,
    opts: &mut McpCallOptions<'_>,
) -> Result<Value, JsonRpcError> {
    if version != MODERN_VERSION {
        return Err(JsonRpcError {
            code: UNSUPPORTED_PROTOCOL_VERSION,
            message: "Unsupported protocol version".to_string(),
            data: Some(json!({ "supported": supported_versions(), "requested": version })),
        });
    }
    let Some(capabilities) = params
        .get("_meta")
        .and_then(|m| m.get(META_CLIENT_CAPABILITIES))
        .filter(|c| c.is_object())
    else {
        return Err(JsonRpcError::new(
            -32602,
            format!("Invalid params: _meta is missing {META_CLIENT_CAPABILITIES}"),
        ));
    };
    let result = match method {
        "server/discover" => json!({
            "supportedVersions": supported_versions(),
            "capabilities": { "tools": {} },
            "instructions": INSTRUCTIONS
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": mcp_tool_definitions() }),
        "tools/call" => call_tool(vault, params, opts, Some(capabilities))?,
        _ => {
            return Err(JsonRpcError::new(
                -32601,
                format!("Method not found: {method}"),
            ))
        }
    };
    Ok(complete_modern(result))
}

/// Stamps a modern result: `resultType` (unless it is already `input_required`) and serverInfo.
fn complete_modern(mut result: Value) -> Value {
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

/// `tools/call` behind the permission gate. `modern_capabilities` is set for modern requests.
fn call_tool(
    vault: &mut Vault,
    params: &Value,
    opts: &mut McpCallOptions<'_>,
    modern_capabilities: Option<&Value>,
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
                if let Some(instead) =
                    confirm_write(params, name, &args, opts, modern_capabilities)?
                {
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

/// `Ok(None)`: the user approved, run the call. `Ok(Some(result))`: answer with this instead
/// (a refusal, or the modern `InputRequiredResult` that asks).
fn confirm_write(
    params: &Value,
    name: &str,
    args: &Value,
    opts: &mut McpCallOptions<'_>,
    modern_capabilities: Option<&Value>,
) -> Result<Option<Value>, JsonRpcError> {
    let Some(capabilities) = modern_capabilities else {
        return match opts.legacy_elicit.as_mut() {
            Some(ask) => {
                let answer = ask(confirm_elicitation(name, args))
                    .map_err(|e| JsonRpcError::new(-32603, format!("Confirmation failed: {e}")))?;
                Ok((!elicitation_approved(&answer)).then(|| tool_error(DECLINED)))
            }
            None => Ok(Some(tool_error(CANNOT_ASK_REFUSAL))),
        };
    };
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
    let mut opts = McpCallOptions {
        channel,
        permission,
        legacy_elicit: None,
    };
    handle_rpc_value_with_options(vault, payload, &mut opts)
}

/// [`handle_rpc_value`] with explicit options (the desktop host passes its cached permission).
pub fn handle_rpc_value_with_options(
    vault: &mut Vault,
    payload: &Value,
    opts: &mut McpCallOptions<'_>,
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
