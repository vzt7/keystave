//! Keystave's MCP server: one dispatcher for `keystave mcp` (stdio), the desktop host's `--mcp`
//! (stdio) and `POST /api/mcp` (HTTP, through `dispatch_builtin_mcp_rpc`).
//!
//! It speaks dual-era MCP:
//! - **MCP `2026-07-28` (stateless core)**: per-request `_meta` (`protocolVersion` +
//!   `clientCapabilities`), `server/discover`, `resultType` / `_meta.serverInfo`, and signed
//!   multi round-trip `confirm_writes` (`inputRequests` / `requestState`).
//! - **MCP `2024-11-05` ..= `2025-11-25` (handshake era)**: `initialize` version negotiation with
//!   `instructions`, silent `notifications/initialized`, standard tools + prompts, synchronous
//!   `stdio` `elicitation/create` when declared, and safe `isError: true` refusal otherwise.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::mcp_confirm::{
    client_supports_elicitation, confirm_elicitation, confirm_elicitation_for_version,
    elicitation_approved, is_write_tool, legacy_confirm_refusal, sign_request_state,
    verify_request_state, McpPermission, CONFIRM_INPUT_KEY,
};
use crate::{
    BranchWhatIfRequest, InvalidateRequest, ProjectSummary, RecallRequest, RecallResponse,
    UpsertCaseRequest, Vault,
};

pub const MCP_PROTOCOL_VERSION: &str = "2026-07-28";
pub const MCP_DEFAULT_LEGACY_VERSION: &str = "2025-11-25";
pub const MCP_SUPPORTED_LEGACY_VERSIONS: [&str; 4] =
    ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
pub const MCP_SUPPORTED_PROTOCOL_VERSIONS: [&str; 5] = [
    MCP_PROTOCOL_VERSION,
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
];

const META_PROTOCOL_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";
const UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
const MISSING_CLIENT_CAPABILITY: i64 = -32021;

const READ_ONLY_REFUSAL: &str = "Refused: Keystave's MCP permission is read_only, so external agents cannot change the vault. Describe the change so the user can make it, or ask them to allow writes in Keystave › Settings › MCP.";
const DECLINED: &str = "The user declined this change in Keystave's confirmation. Do not retry it; ask what they would like instead.";
const NO_ACTIVE_PROJECT_ERROR: &str = "Error: No project directory is open in Keystave yet. Open or initialize a local project folder in the Keystave desktop app (or run `keystave init <dir>`) first.";

/// Returns whether `version` is supported by Keystave's dual-era MCP server.
pub fn is_supported_protocol_version(version: &str) -> bool {
    MCP_SUPPORTED_PROTOCOL_VERSIONS.contains(&version)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpProtocolEra {
    /// MCP `2026-07-28` stateless request/response core.
    Modern2026,
    /// MCP `2024-11-05` ..= `2025-11-25` handshake-era protocol.
    LegacyHandshake,
}

/// Per-connection session state (used by `stdio` transports and tests).
#[derive(Debug, Clone)]
pub struct McpSessionState {
    pub era: McpProtocolEra,
    pub protocol_version: String,
    pub client_capabilities: Value,
    pub initialized: bool,
}

impl Default for McpSessionState {
    fn default() -> Self {
        Self {
            era: McpProtocolEra::LegacyHandshake,
            protocol_version: MCP_DEFAULT_LEGACY_VERSION.to_string(),
            client_capabilities: json!({}),
            initialized: false,
        }
    }
}

/// Result of dispatching a single JSON-RPC 2.0 message.
#[derive(Debug, Clone)]
pub enum McpRpcOutcome {
    Response(JsonRpcResponse),
    /// Notification or client response: silent on stdio; HTTP `202 Accepted` on Streamable HTTP.
    NoResponse,
}

/// Decision returned by a transport-level synchronous elicitation callback (used on legacy stdio).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyElicitationDecision {
    Approved,
    Declined,
    Unsupported,
}

pub type LegacyElicitationHandler<'a> =
    dyn FnMut(&str, &Value, &str) -> LegacyElicitationDecision + 'a;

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

    pub fn unsupported_version(requested: &str) -> Self {
        Self {
            code: UNSUPPORTED_PROTOCOL_VERSION,
            message: format!(
                "Unsupported protocol version `{requested}`: Keystave's MCP server supports {}",
                MCP_SUPPORTED_PROTOCOL_VERSIONS.join(", ")
            ),
            data: Some(json!({
                "supported": MCP_SUPPORTED_PROTOCOL_VERSIONS,
                "requested": requested
            })),
        }
    }
}

/// How one request is served: who its writes are attributed to, what the permission allows, and
/// optional semantic recall seeds precomputed off the desktop controller mutex.
pub struct McpCallOptions<'a> {
    pub channel: &'a str,
    pub permission: McpPermission,
    pub precomputed_semantic: Option<&'a crate::PrecomputedSemanticRecall>,
}

/// Returns `true` when `payload` is a JSON-RPC 2.0 notification (has `method` string, omits `id`)
/// or a client-to-server JSON-RPC response (omits `method`, carries `result` or `error`).
pub fn is_jsonrpc_notification_or_response(payload: &Value) -> bool {
    let Some(obj) = payload.as_object() else {
        return false;
    };
    let has_method = obj.get("method").and_then(Value::as_str).is_some();
    if has_method {
        return !obj.contains_key("id");
    }
    obj.contains_key("result") || obj.contains_key("error")
}

/// `[mcp] permission` for an external MCP call: checks any explicit project-level override in
/// `<vault>/.keystave/config.toml` first, else the app-wide `<ks_home>/config.toml` (`allow_writes`
/// when unset or unknown).
pub fn mcp_permission_of(vault: &Vault) -> McpPermission {
    if let Some(explicit) =
        Vault::read_explicit_mcp_permission_from_ks_dir(&vault.root().join(".keystave"))
    {
        if let Some(parsed) = McpPermission::parse(explicit) {
            return parsed;
        }
    }
    let ks_home = effective_ks_home_for_vault(vault.root());
    McpPermission::parse(Vault::read_mcp_permission_from_ks_dir(&ks_home))
        .unwrap_or(McpPermission::AllowWrites)
}

/// Runs the Keystave Headless MCP Server over `stdio` (JSON-RPC 2.0 line-delimited) against an
/// explicit vault path.
pub fn run_mcp_stdio(vault_root: &Path) -> Result<()> {
    let mut vault = if is_initialized_vault_dir(vault_root) {
        Vault::open(vault_root)?
    } else {
        Vault::init(vault_root)?
    };
    vault.sync_all()?;
    let stdin = io::stdin();
    let stdout = io::stdout();
    serve_mcp_stdio(&mut vault, stdin.lock(), stdout.lock())
}

/// Runs the Keystave Headless MCP Server over `stdio`, starting gracefully even when no project
/// directory has been registered yet and lazily mounting a project if one appears later.
pub fn run_mcp_stdio_optional(explicit_vault: Option<&Path>) -> Result<()> {
    let mut vault = match try_resolve_default_workspace_vault_path(explicit_vault) {
        Some(root) => {
            let mut v = if is_initialized_vault_dir(&root) {
                Vault::open(&root)?
            } else {
                Vault::init(&root)?
            };
            v.sync_all()?;
            Some(v)
        }
        None => None,
    };
    let stdin = io::stdin();
    let stdout = io::stdout();
    serve_mcp_stdio_with_vault_resolver(
        &mut vault,
        || {
            let root = try_resolve_default_workspace_vault_path(explicit_vault)?;
            if !is_initialized_vault_dir(&root) {
                return None;
            }
            let mut v = Vault::open(&root).ok()?;
            let _ = v.sync_all();
            Some(v)
        },
        stdin.lock(),
        stdout.lock(),
    )
}

/// The stdio loop over any line streams (tests drive it with buffers). Supports both stateless
/// `2026-07-28` and legacy `initialize` sessions; re-reads `[mcp] permission` for each request so
/// changes in Settings apply immediately.
pub fn serve_mcp_stdio<R: BufRead, W: Write>(
    vault: &mut Vault,
    reader: R,
    writer: W,
) -> Result<()> {
    serve_mcp_stdio_inner(Some(vault), reader, writer)
}

/// Variant of [`serve_mcp_stdio`] that also runs when no vault is open (`None`).
pub fn serve_mcp_stdio_optional<R: BufRead, W: Write>(
    vault: Option<&mut Vault>,
    reader: R,
    writer: W,
) -> Result<()> {
    serve_mcp_stdio_inner(vault, reader, writer)
}

fn serve_mcp_stdio_inner<R: BufRead, W: Write>(
    mut vault: Option<&mut Vault>,
    mut reader: R,
    mut writer: W,
) -> Result<()> {
    let mut session = McpSessionState::default();
    let mut next_server_req_id: u64 = 1;
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(e) => {
                write_json_line(
                    &mut writer,
                    &serde_json::to_value(error_response(
                        Value::Null,
                        JsonRpcError::new(-32700, format!("Parse error: {e}")),
                    ))?,
                )?;
                continue;
            }
        };
        serve_stdio_parsed_message(
            vault.as_deref_mut(),
            &message,
            &mut session,
            &mut next_server_req_id,
            &mut reader,
            &mut writer,
        )?;
    }
    Ok(())
}

fn serve_mcp_stdio_with_vault_resolver<R: BufRead, W: Write, F>(
    vault: &mut Option<Vault>,
    mut try_resolve: F,
    mut reader: R,
    mut writer: W,
) -> Result<()>
where
    F: FnMut() -> Option<Vault>,
{
    let mut session = McpSessionState::default();
    let mut next_server_req_id: u64 = 1;
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(e) => {
                write_json_line(
                    &mut writer,
                    &serde_json::to_value(error_response(
                        Value::Null,
                        JsonRpcError::new(-32700, format!("Parse error: {e}")),
                    ))?,
                )?;
                continue;
            }
        };
        if vault.is_none() && message_may_need_vault(&message) {
            *vault = try_resolve();
        }
        serve_stdio_parsed_message(
            vault.as_mut(),
            &message,
            &mut session,
            &mut next_server_req_id,
            &mut reader,
            &mut writer,
        )?;
    }
    Ok(())
}

fn message_may_need_vault(message: &Value) -> bool {
    if let Some(arr) = message.as_array() {
        return arr.iter().any(message_may_need_vault);
    }
    matches!(
        message.get("method").and_then(Value::as_str),
        Some("tools/call" | "prompts/get")
    )
}

fn serve_stdio_parsed_message<R: BufRead, W: Write>(
    mut vault: Option<&mut Vault>,
    message: &Value,
    session: &mut McpSessionState,
    next_server_req_id: &mut u64,
    reader: &mut R,
    writer: &mut W,
) -> Result<()> {
    if let Some(batch) = message.as_array() {
        if batch.is_empty() {
            write_json_line(
                writer,
                &serde_json::to_value(error_response(
                    Value::Null,
                    JsonRpcError::new(-32600, "Invalid Request: empty JSON-RPC batch"),
                ))?,
            )?;
            return Ok(());
        }
        let mut replies = Vec::new();
        for item in batch {
            if let McpRpcOutcome::Response(resp) = dispatch_stdio_single(
                vault.as_deref_mut(),
                item,
                session,
                next_server_req_id,
                reader,
                writer,
            ) {
                replies.push(serde_json::to_value(resp)?);
            }
        }
        if !replies.is_empty() {
            write_json_line(writer, &Value::Array(replies))?;
        }
        return Ok(());
    }
    if let McpRpcOutcome::Response(resp) =
        dispatch_stdio_single(vault, message, session, next_server_req_id, reader, writer)
    {
        write_json_line(writer, &serde_json::to_value(resp)?)?;
    }
    Ok(())
}

fn dispatch_stdio_single<R: BufRead, W: Write>(
    vault: Option<&mut Vault>,
    message: &Value,
    session: &mut McpSessionState,
    next_server_req_id: &mut u64,
    reader: &mut R,
    writer: &mut W,
) -> McpRpcOutcome {
    let permission = vault
        .as_deref()
        .map(mcp_permission_of)
        .unwrap_or(McpPermission::AllowWrites);
    let opts = McpCallOptions {
        channel: "mcp",
        permission,
        precomputed_semantic: None,
    };
    let in_flight_id = message.get("id").cloned();
    let mut elicit = |tool: &str, args: &Value, protocol_version: &str| {
        ask_stdio_elicitation(
            reader,
            writer,
            next_server_req_id,
            in_flight_id.as_ref(),
            tool,
            args,
            protocol_version,
        )
    };
    handle_rpc_message_with_elicit(vault, message, &opts, Some(session), Some(&mut elicit))
}

fn ask_stdio_elicitation<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    next_server_req_id: &mut u64,
    in_flight_id: Option<&Value>,
    tool: &str,
    args: &Value,
    protocol_version: &str,
) -> LegacyElicitationDecision {
    let req_id = format!("ks-elicit-{}", *next_server_req_id);
    *next_server_req_id += 1;
    let elicit_req = json!({
        "jsonrpc": "2.0",
        "id": req_id,
        "method": "elicitation/create",
        "params": confirm_elicitation_for_version(tool, args, protocol_version),
    });
    if write_json_line(writer, &elicit_req).is_err() {
        return LegacyElicitationDecision::Declined;
    }

    let expected_id = Value::String(req_id);
    let mut line = String::new();
    loop {
        line.clear();
        let Ok(read) = reader.read_line(&mut line) else {
            return LegacyElicitationDecision::Declined;
        };
        if read == 0 {
            return LegacyElicitationDecision::Declined;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        // Match the client's reply to our `elicitation/create` request.
        if msg.get("method").is_none() && msg.get("id") == Some(&expected_id) {
            if let Some(err) = msg.get("error") {
                if err.get("code").and_then(Value::as_i64) == Some(-32601) {
                    return LegacyElicitationDecision::Unsupported;
                }
                return LegacyElicitationDecision::Declined;
            }
            if let Some(result) = msg.get("result") {
                return if elicitation_approved(result) {
                    LegacyElicitationDecision::Approved
                } else {
                    LegacyElicitationDecision::Declined
                };
            }
            return LegacyElicitationDecision::Declined;
        }
        // Cancellation of the pending `tools/call` aborts confirmation immediately.
        if msg.get("method").and_then(Value::as_str) == Some("notifications/cancelled") {
            let cancelled_id = msg.get("params").and_then(|p| p.get("requestId"));
            if in_flight_id.is_some() && cancelled_id == in_flight_id {
                return LegacyElicitationDecision::Declined;
            }
            continue;
        }
        // Answer interleaved `ping` probes so keepalive checks do not time out during approval.
        if msg.get("method").and_then(Value::as_str) == Some("ping") {
            if let Some(ping_id) = msg.get("id").cloned() {
                let _ = write_json_line(
                    writer,
                    &json!({ "jsonrpc": "2.0", "id": ping_id, "result": {} }),
                );
            }
        }
    }
}

fn write_json_line<W: Write>(writer: &mut W, value: &Value) -> Result<()> {
    writeln!(writer, "{}", serde_json::to_string(value)?)?;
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
        precomputed_semantic: None,
    };
    handle_rpc_request_with_options(vault, id, method, params, &opts)
}

/// Handles one MCP JSON-RPC request (either `2026-07-28` with `_meta`, `initialize`, or a
/// legacy-era method call).
pub fn handle_rpc_request_with_options(
    vault: &mut Vault,
    id: Value,
    method: &str,
    params: &Value,
    opts: &McpCallOptions<'_>,
) -> JsonRpcResponse {
    handle_rpc_request_internal(Some(vault), id, method, params, opts, None, None)
}

fn handle_rpc_request_internal(
    vault: Option<&mut Vault>,
    id: Value,
    method: &str,
    params: &Value,
    opts: &McpCallOptions<'_>,
    session: Option<&mut McpSessionState>,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> JsonRpcResponse {
    match serve(vault, method, params, opts, session, elicit_handler) {
        Ok((era, result)) => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(match era {
                McpProtocolEra::Modern2026 => complete(result),
                McpProtocolEra::LegacyHandshake => result,
            }),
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

fn server_capabilities() -> Value {
    json!({ "tools": {}, "prompts": {} })
}

fn negotiate_legacy_version(requested: &str) -> &'static str {
    MCP_SUPPORTED_LEGACY_VERSIONS
        .into_iter()
        .find(|v| *v == requested)
        .unwrap_or(MCP_DEFAULT_LEGACY_VERSION)
}

fn serve(
    vault: Option<&mut Vault>,
    method: &str,
    params: &Value,
    opts: &McpCallOptions<'_>,
    mut session: Option<&mut McpSessionState>,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> Result<(McpProtocolEra, Value), JsonRpcError> {
    if method == "initialize" {
        let requested = params
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or("");
        let negotiated = negotiate_legacy_version(requested);
        let client_caps = params
            .get("capabilities")
            .filter(|c| c.is_object())
            .cloned()
            .unwrap_or_else(|| json!({}));
        if let Some(sess) = session.as_deref_mut() {
            sess.era = McpProtocolEra::LegacyHandshake;
            sess.protocol_version = negotiated.to_string();
            sess.client_capabilities = client_caps;
        }
        return Ok((
            McpProtocolEra::LegacyHandshake,
            json!({
                "protocolVersion": negotiated,
                "capabilities": server_capabilities(),
                "serverInfo": server_info(),
                "instructions": crate::agent_rules::mcp_server_instructions(),
            }),
        ));
    }

    let meta = params.get("_meta").and_then(Value::as_object);
    let has_modern_meta = meta.is_some_and(|m| {
        m.contains_key(META_PROTOCOL_VERSION) || m.contains_key(META_CLIENT_CAPABILITIES)
    });

    if has_modern_meta || method == "server/discover" {
        let Some(version) = meta
            .and_then(|m| m.get(META_PROTOCOL_VERSION))
            .and_then(Value::as_str)
        else {
            return Err(JsonRpcError {
                code: -32602,
                message: format!(
                    "Invalid params: _meta is missing {META_PROTOCOL_VERSION} (this server supports {})",
                    MCP_SUPPORTED_PROTOCOL_VERSIONS.join(", ")
                ),
                data: Some(json!({ "supported": MCP_SUPPORTED_PROTOCOL_VERSIONS })),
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
        if let Some(sess) = session.as_deref_mut() {
            sess.era = McpProtocolEra::Modern2026;
            sess.protocol_version = MCP_PROTOCOL_VERSION.to_string();
            sess.client_capabilities = capabilities.clone();
        }
        let result = dispatch_method(
            vault,
            method,
            params,
            opts,
            McpProtocolEra::Modern2026,
            MCP_PROTOCOL_VERSION,
            capabilities,
            None,
        )?;
        return Ok((McpProtocolEra::Modern2026, result));
    }

    let fallback_caps = json!({});
    let (protocol_version, capabilities) = match session.as_deref() {
        Some(sess) => (sess.protocol_version.as_str(), &sess.client_capabilities),
        None => (MCP_DEFAULT_LEGACY_VERSION, &fallback_caps),
    };
    let result = dispatch_method(
        vault,
        method,
        params,
        opts,
        McpProtocolEra::LegacyHandshake,
        protocol_version,
        capabilities,
        elicit_handler,
    )?;
    Ok((McpProtocolEra::LegacyHandshake, result))
}

#[allow(clippy::too_many_arguments)]
fn dispatch_method(
    vault: Option<&mut Vault>,
    method: &str,
    params: &Value,
    opts: &McpCallOptions<'_>,
    era: McpProtocolEra,
    protocol_version: &str,
    capabilities: &Value,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> Result<Value, JsonRpcError> {
    Ok(match method {
        "server/discover" => json!({
            "supportedVersions": MCP_SUPPORTED_PROTOCOL_VERSIONS,
            "capabilities": server_capabilities(),
            "instructions": crate::agent_rules::mcp_server_instructions()
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": mcp_tool_definitions() }),
        "tools/call" => call_tool(
            vault,
            params,
            opts,
            era,
            protocol_version,
            capabilities,
            elicit_handler,
        )?,
        "prompts/list" => json!({ "prompts": crate::mcp_prompts::mcp_prompt_definitions() }),
        "prompts/get" => get_prompt(vault, params)?,
        _ => {
            return Err(JsonRpcError::new(
                -32601,
                format!("Method not found: {method}"),
            ))
        }
    })
}

fn get_prompt(vault: Option<&mut Vault>, params: &Value) -> Result<Value, JsonRpcError> {
    let Some(name) = params
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Err(JsonRpcError::new(
            -32602,
            "Invalid params: prompts/get requires a non-empty `name` string",
        ));
    };
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !arguments.is_object() {
        return Err(JsonRpcError::new(
            -32602,
            "Invalid params: prompts/get `arguments` must be an object",
        ));
    }
    crate::mcp_prompts::render_mcp_prompt(vault, name, &arguments)
        .map_err(|msg| JsonRpcError::new(-32602, format!("Invalid params: {msg}")))
}

/// Stamps a `2026-07-28` result: `resultType` (unless it is already `input_required`) and
/// `_meta["io.modelcontextprotocol/serverInfo"]`.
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
    vault: Option<&mut Vault>,
    params: &Value,
    opts: &McpCallOptions<'_>,
    era: McpProtocolEra,
    protocol_version: &str,
    capabilities: &Value,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> Result<Value, JsonRpcError> {
    let Some(vault) = vault else {
        return Ok(tool_error(NO_ACTIVE_PROJECT_ERROR));
    };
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
                if let Some(instead) = confirm_write(
                    params,
                    name,
                    &args,
                    era,
                    protocol_version,
                    capabilities,
                    elicit_handler,
                )? {
                    return Ok(instead);
                }
            }
        }
    }
    Ok(
        match dispatch_tool_call_with_channel_and_semantic(
            vault,
            name,
            args,
            opts.channel,
            opts.precomputed_semantic,
            None,
        ) {
            Ok(payload) => tool_result(payload),
            Err(err) => tool_error(format!("Error: {err}")),
        },
    )
}

/// Asks the user before an external write.
/// `Ok(None)`: approved, execute the tool call.
/// `Ok(Some(result))`: return this instead (2026-07-28 `InputRequiredResult`, decline, or legacy
/// safe refusal).
fn confirm_write(
    params: &Value,
    name: &str,
    args: &Value,
    era: McpProtocolEra,
    protocol_version: &str,
    capabilities: &Value,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> Result<Option<Value>, JsonRpcError> {
    match era {
        McpProtocolEra::Modern2026 => {
            if !client_supports_elicitation(capabilities) {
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
        McpProtocolEra::LegacyHandshake => {
            let can_elicit = matches!(protocol_version, "2025-11-25" | "2025-06-18")
                && client_supports_elicitation(capabilities);
            if can_elicit {
                if let Some(handler) = elicit_handler {
                    return Ok(match handler(name, args, protocol_version) {
                        LegacyElicitationDecision::Approved => None,
                        LegacyElicitationDecision::Declined => Some(tool_error(DECLINED)),
                        LegacyElicitationDecision::Unsupported => {
                            Some(tool_error(legacy_confirm_refusal(name, args)))
                        }
                    });
                }
            }
            Ok(Some(tool_error(legacy_confirm_refusal(name, args))))
        }
    }
}

/// Parses and handles a JSON-RPC 2.0 `Value` payload against a Vault (its own permission).
pub fn handle_rpc_value(vault: &mut Vault, payload: &Value, channel: &str) -> JsonRpcResponse {
    let permission = mcp_permission_of(vault);
    let opts = McpCallOptions {
        channel,
        permission,
        precomputed_semantic: None,
    };
    handle_rpc_value_with_options(vault, payload, &opts)
}

/// [`handle_rpc_value`] with explicit options (the desktop host passes its cached permission).
pub fn handle_rpc_value_with_options(
    vault: &mut Vault,
    payload: &Value,
    opts: &McpCallOptions<'_>,
) -> JsonRpcResponse {
    match handle_rpc_message_in_session(Some(vault), payload, opts, None) {
        McpRpcOutcome::Response(resp) => resp,
        McpRpcOutcome::NoResponse => JsonRpcResponse {
            jsonrpc: "2.0",
            id: Value::Null,
            result: Some(json!({})),
            error: None,
        },
    }
}

/// Unified dual-era message dispatcher supporting optional `Vault` (so desktop host and CLI share
/// one exact implementation even before any project is opened) and distinguishing notifications
/// ([`McpRpcOutcome::NoResponse`]) from requests ([`McpRpcOutcome::Response`]).
pub fn handle_rpc_message_in_session(
    vault: Option<&mut Vault>,
    payload: &Value,
    opts: &McpCallOptions<'_>,
    session: Option<&mut McpSessionState>,
) -> McpRpcOutcome {
    handle_rpc_message_with_elicit(vault, payload, opts, session, None)
}

fn handle_rpc_message_with_elicit(
    vault: Option<&mut Vault>,
    payload: &Value,
    opts: &McpCallOptions<'_>,
    mut session: Option<&mut McpSessionState>,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> McpRpcOutcome {
    if is_jsonrpc_notification_or_response(payload) {
        if payload.get("method").and_then(Value::as_str) == Some("notifications/initialized") {
            if let Some(sess) = session.as_deref_mut() {
                sess.initialized = true;
            }
        }
        return McpRpcOutcome::NoResponse;
    }
    let id = payload.get("id").cloned().unwrap_or(Value::Null);
    let Some(method) = payload.get("method").and_then(|v| v.as_str()) else {
        return McpRpcOutcome::Response(error_response(
            id,
            JsonRpcError::new(-32600, "Invalid Request: missing `method` field"),
        ));
    };
    let params = payload
        .get("params")
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    McpRpcOutcome::Response(handle_rpc_request_internal(
        vault,
        id,
        method,
        &params,
        opts,
        session,
        elicit_handler,
    ))
}

pub fn sanitize_project_slug(raw: &str, fallback: &str) -> String {
    let mut clean = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            clean.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !clean.is_empty() {
            clean.push('-');
            prev_dash = true;
        }
    }
    let trimmed = clean.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Generates an internal unique `project_id` (`<ascii-slug-prefix>-<6-char-hex>`, or
/// `proj-<6-char-hex>` when `folder_name` contains no ASCII alphanumeric characters).
pub fn generate_unique_project_id(folder_name: &str) -> String {
    let raw_prefix = sanitize_project_slug(folder_name, "proj");
    let prefix: String = raw_prefix.chars().take(24).collect();
    let prefix = prefix.trim_end_matches('-');
    let prefix = if prefix.is_empty() { "proj" } else { prefix };
    let rand_hex = &uuid::Uuid::new_v4().simple().to_string()[..6];
    format!("{prefix}-{rand_hex}")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegisteredProjectEntry {
    pub project_id: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
}

fn valid_abs_env_path(v: &std::ffi::OsStr) -> bool {
    !v.to_string_lossy().trim().is_empty() && Path::new(v).is_absolute()
}

fn resolve_keystave_home_dir_from_env(
    keystave_home: Option<&std::ffi::OsStr>,
    home: Option<&std::ffi::OsStr>,
    userprofile: Option<&std::ffi::OsStr>,
) -> Option<PathBuf> {
    if let Some(custom) = keystave_home.filter(|v| valid_abs_env_path(v)) {
        return Some(PathBuf::from(custom));
    }
    let home_dir = home
        .filter(|v| valid_abs_env_path(v))
        .or_else(|| userprofile.filter(|v| valid_abs_env_path(v)))?;
    Some(PathBuf::from(home_dir).join(".keystave"))
}

/// Resolves the global Keystave configuration directory (`$KEYSTAVE_HOME` when set, else
/// `~/.keystave`). Holds app-wide config (`config.toml`, `tray-config.json`, `projects.json`,
/// `themes/*.yml`) and zero project data.
pub fn resolve_keystave_home_dir() -> Option<PathBuf> {
    resolve_keystave_home_dir_from_env(
        std::env::var_os("KEYSTAVE_HOME").as_deref(),
        std::env::var_os("HOME").as_deref(),
        std::env::var_os("USERPROFILE").as_deref(),
    )
}

pub fn is_ephemeral_temp_path(path: &Path) -> bool {
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let temp_dir = std::env::temp_dir();
    let canon_temp = fs::canonicalize(&temp_dir).unwrap_or_else(|_| temp_dir.clone());
    let canon_str = canon.to_string_lossy();
    canon.starts_with(&temp_dir)
        || canon.starts_with(&canon_temp)
        || canon_str.contains("/var/folders/")
        || canon_str.starts_with("/tmp/")
        || canon_str.starts_with("/private/tmp/")
}

/// Resolves the effective `ks_home` config directory for `vault_root`:
/// 1. Explicit `$KEYSTAVE_HOME` override (used in multi-project integration tests),
/// 2. `<vault_root>/.keystave` when `vault_root` is an ephemeral temp directory (isolating parallel
///    single-vault unit tests from `~/.keystave`),
/// 3. `~/.keystave` in production.
pub fn effective_ks_home_for_vault(vault_root: &Path) -> PathBuf {
    if let Some(custom) = std::env::var_os("KEYSTAVE_HOME") {
        if valid_abs_env_path(custom.as_os_str()) {
            return PathBuf::from(custom);
        }
    }
    if is_ephemeral_temp_path(vault_root) {
        return vault_root.join(".keystave");
    }
    resolve_keystave_home_dir().unwrap_or_else(|| vault_root.join(".keystave"))
}

fn resolve_trusted_semantic_ks_home_from_env(
    vault_root: &Path,
    keystave_home: Option<&std::ffi::OsStr>,
    home: Option<&std::ffi::OsStr>,
    userprofile: Option<&std::ffi::OsStr>,
) -> Option<PathBuf> {
    let has_explicit_home = keystave_home.is_some_and(valid_abs_env_path);
    if !has_explicit_home && is_ephemeral_temp_path(vault_root) {
        return None;
    }
    let ks_home = resolve_keystave_home_dir_from_env(keystave_home, home, userprofile)?;
    if crate::semantic::is_untrusted_project_ks_home(&ks_home, Some(vault_root)) {
        return None;
    }
    Some(ks_home)
}

/// Resolves the trusted global `ks_home` (`$KEYSTAVE_HOME` or `~/.keystave`) for semantic recall
/// config & credentials. NEVER falls back to `<vault_root>/.keystave`, and isolates ephemeral
/// `/tmp` / `$TMPDIR` vaults from real `~/.keystave` whenever `$KEYSTAVE_HOME` is unset (mirroring
/// `effective_ks_home_for_vault` so T0 tests and throwaway vaults never leak into `~/.keystave`).
pub fn resolve_trusted_semantic_ks_home(vault_root: &Path) -> Option<PathBuf> {
    resolve_trusted_semantic_ks_home_from_env(
        vault_root,
        std::env::var_os("KEYSTAVE_HOME").as_deref(),
        std::env::var_os("HOME").as_deref(),
        std::env::var_os("USERPROFILE").as_deref(),
    )
}

/// Returns whether `dir` is an initialized Keystave project root, rather than a bare `~` whose
/// `~/.keystave/` only stores global `config.toml`, `projects.json`, `tray-config.json` or `themes/`.
pub fn is_initialized_vault_dir(dir: &Path) -> bool {
    let ks = dir.join(".keystave");
    ks.is_dir()
        && (ks.join("project.json").is_file()
            || ks.join("graph.sqlite").is_file()
            || ks.join("modes").is_dir()
            || ks.join("cases").is_dir())
}

pub fn resolve_vault_project_id_from_root(vault_root: &Path) -> String {
    let meta_path = vault_root.join(".keystave").join("project.json");
    if let Ok(raw) = fs::read_to_string(&meta_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(pid) = val
                .get("project_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return sanitize_project_slug(pid, "project");
            }
        }
    }
    vault_root
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| sanitize_project_slug(s, "project"))
        .unwrap_or_else(|| "project".to_string())
}

pub fn read_registered_projects_in_home(ks_home: &Path) -> Vec<RegisteredProjectEntry> {
    let reg_path = ks_home.join("projects.json");
    let Ok(raw) = fs::read_to_string(&reg_path) else {
        return Vec::new();
    };
    if let Ok(entries) = serde_json::from_str::<Vec<RegisteredProjectEntry>>(&raw) {
        return entries;
    }
    if let Ok(val) = serde_json::from_str::<Value>(&raw) {
        if let Some(arr) = val.get("projects").and_then(Value::as_array) {
            return arr
                .iter()
                .filter_map(|v| serde_json::from_value::<RegisteredProjectEntry>(v.clone()).ok())
                .collect();
        }
    }
    Vec::new()
}

pub fn write_registered_projects_in_home(
    ks_home: &Path,
    entries: &[RegisteredProjectEntry],
) -> Result<()> {
    crate::vault::ensure_private_dir(ks_home)?;
    let target = ks_home.join("projects.json");
    let serialized = serde_json::to_string_pretty(entries)?;
    crate::vault::write_private_file_atomic(&target, format!("{serialized}\n").as_bytes())?;
    Ok(())
}

fn canonical_path_string(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn paths_match(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

/// Registers (or refreshes) `project_root` inside `<ks_home>/projects.json` and returns its
/// [`ProjectSummary`]. Disambiguates `project_id` if another directory already claims the same id.
pub fn register_project_in_home(ks_home: &Path, project_root: &Path) -> Result<ProjectSummary> {
    let canon_str = canonical_path_string(project_root);
    let canon_path = PathBuf::from(&canon_str);
    let folder_name = canon_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project");
    let default_id = generate_unique_project_id(folder_name);
    let mut summary = read_project_summary(&canon_path, &default_id, folder_name);

    let meta_path = canon_path.join(".keystave").join("project.json");
    let has_explicit_meta_id = meta_path.is_file() && summary.project_id != default_id;

    let mut entries = read_registered_projects_in_home(ks_home);
    if let Some(idx) = entries
        .iter()
        .position(|e| paths_match(&e.path, &canon_str))
    {
        let desired_id = if has_explicit_meta_id {
            let candidate = sanitize_project_slug(&summary.project_id, &entries[idx].project_id);
            let taken_elsewhere = entries
                .iter()
                .enumerate()
                .any(|(i, e)| i != idx && e.project_id == candidate);
            if taken_elsewhere {
                entries[idx].project_id.clone()
            } else {
                candidate
            }
        } else {
            entries[idx].project_id.clone()
        };
        entries[idx].project_id = desired_id.clone();
        entries[idx].path = canon_str.clone();
        entries[idx].name = summary.name.clone();
        entries[idx].mode = summary.mode.clone();
        entries[idx].description = summary.description.clone();
        summary.project_id = desired_id;
        summary.root_path = canon_str;
        write_registered_projects_in_home(ks_home, &entries)?;
        return Ok(summary);
    }

    let base_id = sanitize_project_slug(&summary.project_id, &default_id);
    let mut unique_id = base_id.clone();
    let mut suffix = 2usize;
    while entries.iter().any(|e| e.project_id == unique_id) {
        unique_id = format!("{base_id}-{suffix}");
        suffix += 1;
    }
    if (unique_id != summary.project_id || !meta_path.is_file())
        && canon_path.join(".keystave").is_dir()
    {
        let _ = write_project_meta_preserving_extra(
            &canon_path,
            &unique_id,
            &summary.name,
            &summary.mode,
            &summary.description,
        );
    }
    summary.project_id = unique_id.clone();
    summary.root_path = canon_str.clone();

    entries.push(RegisteredProjectEntry {
        project_id: unique_id,
        path: canon_str,
        name: summary.name.clone(),
        mode: summary.mode.clone(),
        description: summary.description.clone(),
    });
    write_registered_projects_in_home(ks_home, &entries)?;
    Ok(summary)
}

/// Updates a registered project's path after its directory was moved on disk.
pub fn relocate_project_in_home(
    ks_home: &Path,
    project_id: &str,
    new_root: &Path,
) -> Result<ProjectSummary> {
    if !new_root.is_dir() {
        anyhow::bail!("Target directory does not exist: {}", new_root.display());
    }
    if !is_initialized_vault_dir(new_root) {
        anyhow::bail!(
            "Selected folder has no `.keystave/` metadata: {}",
            new_root.display()
        );
    }
    let canon_str = canonical_path_string(new_root);
    let canon_path = PathBuf::from(&canon_str);
    let mut entries = read_registered_projects_in_home(ks_home);
    let Some(idx) = entries.iter().position(|e| e.project_id == project_id) else {
        anyhow::bail!("Unknown project_id `{project_id}`");
    };
    if entries
        .iter()
        .enumerate()
        .any(|(i, e)| i != idx && paths_match(&e.path, &canon_str))
    {
        anyhow::bail!(
            "Directory {} is already registered under another project",
            canon_path.display()
        );
    }
    let fallback_name = if entries[idx].name.is_empty() {
        project_id.to_string()
    } else {
        entries[idx].name.clone()
    };
    let mut summary = read_project_summary(&canon_path, project_id, &fallback_name);
    summary.project_id = project_id.to_string();
    summary.root_path = canon_str.clone();
    summary.path_missing = false;

    let _ = write_project_meta_preserving_extra(
        &canon_path,
        &summary.project_id,
        &summary.name,
        &summary.mode,
        &summary.description,
    );

    entries[idx].path = canon_str;
    entries[idx].name = summary.name.clone();
    entries[idx].mode = summary.mode.clone();
    entries[idx].description = summary.description.clone();
    write_registered_projects_in_home(ks_home, &entries)?;
    Ok(summary)
}

/// Removes `project_id` from `<ks_home>/projects.json` without deleting any files on disk.
pub fn remove_project_from_home(ks_home: &Path, project_id: &str) -> Result<bool> {
    let mut entries = read_registered_projects_in_home(ks_home);
    let before = entries.len();
    entries.retain(|e| e.project_id != project_id);
    let removed = entries.len() != before;
    if removed {
        write_registered_projects_in_home(ks_home, &entries)?;
        let (scope, active_pid, icon_mode, menu_status) = read_mcp_tray_config_in_home(ks_home);
        if active_pid.as_deref() == Some(project_id) {
            let next_active = entries
                .iter()
                .find(|e| is_initialized_vault_dir(Path::new(&e.path)))
                .map(|e| e.project_id.as_str())
                .unwrap_or("");
            let next_scope = if scope == project_id { "all" } else { &scope };
            let _ = write_mcp_tray_config_in_home(
                ks_home,
                next_scope,
                Some(next_active),
                &icon_mode,
                menu_status,
            );
        }
    }
    Ok(removed)
}

/// Records `vault_root` in `~/.keystave/projects.json` (and sets it as `active_project_id` in
/// `~/.keystave/tray-config.json`) so `keystave mcp` and the desktop workbench reconnect to it.
/// Ephemeral temp directories are ignored unless `$KEYSTAVE_HOME` is explicitly set.
pub fn record_default_workspace_vault_path(vault_root: &Path) {
    if std::env::var_os("KEYSTAVE_HOME").is_none() && is_ephemeral_temp_path(vault_root) {
        return;
    }
    let Some(ks_home) = resolve_keystave_home_dir() else {
        return;
    };
    if let Ok(summary) = register_project_in_home(&ks_home, vault_root) {
        let _ = update_active_project_id_in_home(&ks_home, &summary.project_id);
    }
}

/// Resolves the default project vault directory when `--vault` is omitted, returning `None` when
/// no project has been initialized or registered yet (so the desktop workbench opens its empty
/// onboarding screen and the CLI reports an explicit hint instead of silently initializing `.`).
pub fn try_resolve_default_workspace_vault_path(explicit_vault: Option<&Path>) -> Option<PathBuf> {
    if let Some(v) = explicit_vault.filter(|p| !p.as_os_str().is_empty()) {
        return Some(v.to_path_buf());
    }
    if let Some(env_vault) = std::env::var_os("KEYSTAVE_VAULT") {
        let p = PathBuf::from(env_vault);
        if !p.as_os_str().is_empty() {
            return Some(p);
        }
    }
    if is_initialized_vault_dir(Path::new(".")) {
        return Some(PathBuf::from("."));
    }
    if let Some(ks_home) = resolve_keystave_home_dir() {
        let (_, active_pid, _, _) = read_mcp_tray_config_in_home(&ks_home);
        let entries = read_registered_projects_in_home(&ks_home);
        if let Some(pid) = active_pid {
            if let Some(found) = entries.iter().find(|e| e.project_id == pid) {
                let candidate = PathBuf::from(&found.path);
                if is_initialized_vault_dir(&candidate) {
                    return Some(candidate);
                }
            }
        }
        if let Some(first_valid) = entries
            .into_iter()
            .map(|e| PathBuf::from(e.path))
            .find(|p| is_initialized_vault_dir(p))
        {
            return Some(first_valid);
        }
    }
    if is_initialized_vault_dir(Path::new("./demo-vault")) {
        return Some(PathBuf::from("./demo-vault"));
    }
    None
}

/// Convenience wrapper around [`try_resolve_default_workspace_vault_path`].
pub fn resolve_default_workspace_vault_path(explicit_vault: Option<&Path>) -> Option<PathBuf> {
    try_resolve_default_workspace_vault_path(explicit_vault)
}

/// Writes `<project_root>/.keystave/project.json`, preserving unknown top-level keys from any
/// existing JSON object and stamping `"keystave": { "format": PROJECT_FORMAT, "written_by": ... }`.
/// Refuses to overwrite a file written by a newer `keystave.format` version.
pub fn write_project_meta_preserving_extra(
    project_root: &Path,
    project_id: &str,
    name: &str,
    mode: &str,
    description: &str,
) -> Result<()> {
    let ks_dir = project_root.join(".keystave");
    fs::create_dir_all(&ks_dir)?;
    let meta_path = ks_dir.join("project.json");
    let previous = match fs::read_to_string(&meta_path) {
        Ok(raw) => Some(raw),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let text = render_project_meta_preserving_extra(
        previous.as_deref(),
        project_id,
        name,
        mode,
        description,
    )?;
    fs::write(meta_path, text)?;
    Ok(())
}

/// Render from the exact bytes captured for undo, without reading or writing the file again.
pub(crate) fn render_project_meta_preserving_extra(
    previous: Option<&str>,
    project_id: &str,
    name: &str,
    mode: &str,
    description: &str,
) -> Result<String> {
    let mut obj = previous
        .map(serde_json::from_str::<serde_json::Map<String, Value>>)
        .transpose()?
        .unwrap_or_default();
    let existing_format = obj
        .get("keystave")
        .and_then(|v| v.get("format"))
        .and_then(Value::as_u64)
        .unwrap_or(1);
    if existing_format > u64::from(crate::PROJECT_FORMAT) {
        anyhow::bail!(
            "Refusing to overwrite project.json written by newer format {} (supported <= {})",
            existing_format,
            crate::PROJECT_FORMAT
        );
    }
    let mut ks_meta = obj
        .remove("keystave")
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default();
    ks_meta.insert("format".to_string(), json!(crate::PROJECT_FORMAT));
    ks_meta.insert("written_by".to_string(), json!(env!("CARGO_PKG_VERSION")));
    obj.insert("keystave".to_string(), Value::Object(ks_meta));
    obj.insert("project_id".to_string(), json!(project_id));
    obj.insert("name".to_string(), json!(name));
    obj.insert("mode".to_string(), json!(mode));
    obj.insert("description".to_string(), json!(description));
    let text = serde_json::to_string_pretty(&Value::Object(obj))?;
    Ok(format!("{text}\n"))
}

pub fn read_project_summary(
    project_root: &Path,
    default_id: &str,
    default_name: &str,
) -> ProjectSummary {
    let root_path = canonical_path_string(project_root);
    let path_missing = !is_initialized_vault_dir(project_root);
    let meta_path = project_root.join(".keystave").join("project.json");
    let (project_id, name, mode, description) = if let Ok(raw) = fs::read_to_string(&meta_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            (
                val.get("project_id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(default_id)
                    .to_string(),
                val.get("name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(default_name)
                    .to_string(),
                val.get("mode")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("decision_os")
                    .to_string(),
                val.get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            )
        } else {
            (
                default_id.to_string(),
                default_name.to_string(),
                "decision_os".to_string(),
                String::new(),
            )
        }
    } else {
        (
            default_id.to_string(),
            default_name.to_string(),
            "decision_os".to_string(),
            String::new(),
        )
    };

    let (case_count, node_count, edge_count) = if !path_missing {
        if let Ok(v) = Vault::open(project_root) {
            if let Ok(ov) = v.overview() {
                (
                    ov.total_cases,
                    ov.active_nodes + ov.falsified_nodes + ov.stale_nodes,
                    ov.total_edges,
                )
            } else {
                (0, 0, 0)
            }
        } else {
            (0, 0, 0)
        }
    } else {
        (0, 0, 0)
    };

    ProjectSummary {
        project_id,
        name,
        mode,
        description,
        case_count,
        node_count,
        edge_count,
        root_path,
        path_missing,
    }
}

/// Lists all projects registered in `<ks_home>/projects.json` (plus `current_vault_root` when not
/// yet registered, e.g. in single-vault unit tests). Missing directories stay in the list with
/// `path_missing = true`.
pub fn list_projects_in_home(
    ks_home: &Path,
    current_vault_root: Option<&Path>,
) -> Vec<ProjectSummary> {
    let entries = read_registered_projects_in_home(ks_home);
    let mut list: Vec<ProjectSummary> = entries
        .into_iter()
        .map(|entry| {
            let p = PathBuf::from(&entry.path);
            if is_initialized_vault_dir(&p) {
                let fallback_name = if entry.name.is_empty() {
                    &entry.project_id
                } else {
                    &entry.name
                };
                let mut summary = read_project_summary(&p, &entry.project_id, fallback_name);
                summary.project_id = entry.project_id;
                summary.root_path = entry.path;
                summary.path_missing = false;
                summary
            } else {
                ProjectSummary {
                    project_id: entry.project_id.clone(),
                    name: if entry.name.is_empty() {
                        entry.project_id
                    } else {
                        entry.name
                    },
                    mode: if entry.mode.is_empty() {
                        "decision_os".to_string()
                    } else {
                        entry.mode
                    },
                    description: entry.description,
                    case_count: 0,
                    node_count: 0,
                    edge_count: 0,
                    root_path: entry.path,
                    path_missing: true,
                }
            }
        })
        .collect();

    if let Some(vr) = current_vault_root {
        let canon_vr = canonical_path_string(vr);
        let already = list.iter().any(|p| paths_match(&p.root_path, &canon_vr));
        if !already && is_initialized_vault_dir(vr) {
            let folder_name = vr.file_name().and_then(|s| s.to_str()).unwrap_or("project");
            let pid = resolve_vault_project_id_from_root(vr);
            list.push(read_project_summary(vr, &pid, folder_name));
        }
    }
    list
}

pub fn list_workspace_projects(vault_or_home: &Path) -> Vec<ProjectSummary> {
    if is_initialized_vault_dir(vault_or_home) {
        let ks_home = effective_ks_home_for_vault(vault_or_home);
        list_projects_in_home(&ks_home, Some(vault_or_home))
    } else {
        list_projects_in_home(vault_or_home, None)
    }
}

pub fn resolve_project_root_in_home(
    ks_home: &Path,
    project_id: &str,
    current_vault_root: Option<&Path>,
) -> Option<PathBuf> {
    let clean_id = sanitize_project_slug(project_id, "");
    if clean_id.is_empty() {
        return None;
    }
    let entries = read_registered_projects_in_home(ks_home);
    if let Some(found) = entries
        .into_iter()
        .find(|e| e.project_id == project_id || e.project_id == clean_id)
    {
        return Some(PathBuf::from(found.path));
    }
    if let Some(vr) = current_vault_root {
        let vr_pid = resolve_vault_project_id_from_root(vr);
        if vr_pid == project_id || vr_pid == clean_id || clean_id == "default" {
            return Some(vr.to_path_buf());
        }
    }
    None
}

pub fn resolve_project_vault_root(vault_or_home: &Path, project_id: &str) -> Option<PathBuf> {
    if is_initialized_vault_dir(vault_or_home) {
        let ks_home = effective_ks_home_for_vault(vault_or_home);
        resolve_project_root_in_home(&ks_home, project_id, Some(vault_or_home))
    } else {
        resolve_project_root_in_home(vault_or_home, project_id, None)
    }
}

pub fn read_mcp_tray_config_in_home(ks_home: &Path) -> (String, Option<String>, String, bool) {
    let cfg_path = ks_home.join("tray-config.json");
    if let Ok(raw) = fs::read_to_string(&cfg_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            let scope = val
                .get("mcp_project_scope")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("all")
                .to_string();
            let active_project_id = val
                .get("active_project_id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && *s != "all")
                .map(String::from);
            let icon_mode = val
                .get("tray_icon_status_mode")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| {
                    matches!(
                        *s,
                        "none" | "mode" | "mcp_calls" | "stale_nodes" | "project"
                    )
                })
                .unwrap_or("none")
                .to_string();
            let menu_status = val
                .get("tray_menu_show_status")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            return (scope, active_project_id, icon_mode, menu_status);
        }
    }
    ("all".to_string(), None, "none".to_string(), false)
}

pub fn write_mcp_tray_config_in_home(
    ks_home: &Path,
    mcp_project_scope: &str,
    active_project_id: Option<&str>,
    tray_icon_status_mode: &str,
    tray_menu_show_status: bool,
) -> Result<()> {
    crate::vault::ensure_private_dir(ks_home)?;
    let (_, prev_active, _, _) = read_mcp_tray_config_in_home(ks_home);
    let effective_active = match active_project_id {
        Some("") => String::new(),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "all" {
                prev_active.unwrap_or_default()
            } else {
                trimmed.to_string()
            }
        }
        None => prev_active.unwrap_or_default(),
    };
    let payload = json!({
        "mcp_project_scope": mcp_project_scope,
        "active_project_id": effective_active,
        "tray_icon_status_mode": tray_icon_status_mode,
        "tray_menu_show_status": tray_menu_show_status,
    });
    let serialized = serde_json::to_string_pretty(&payload)?;
    crate::vault::write_private_file_atomic(
        &ks_home.join("tray-config.json"),
        format!("{serialized}\n").as_bytes(),
    )?;
    Ok(())
}

pub fn update_active_project_id_in_home(ks_home: &Path, active_project_id: &str) -> Result<()> {
    let (scope, _, icon_mode, menu_status) = read_mcp_tray_config_in_home(ks_home);
    write_mcp_tray_config_in_home(
        ks_home,
        &scope,
        Some(active_project_id),
        &icon_mode,
        menu_status,
    )
}

pub fn read_workspace_mcp_tray_config(
    vault_or_home: &Path,
) -> (String, Option<String>, String, bool) {
    let ks_home = if is_initialized_vault_dir(vault_or_home) {
        effective_ks_home_for_vault(vault_or_home)
    } else {
        vault_or_home.to_path_buf()
    };
    read_mcp_tray_config_in_home(&ks_home)
}

pub fn write_workspace_mcp_tray_config(
    vault_or_home: &Path,
    mcp_project_scope: &str,
    active_project_id: Option<&str>,
    tray_icon_status_mode: &str,
    tray_menu_show_status: bool,
) -> Result<()> {
    let ks_home = if is_initialized_vault_dir(vault_or_home) {
        effective_ks_home_for_vault(vault_or_home)
    } else {
        vault_or_home.to_path_buf()
    };
    write_mcp_tray_config_in_home(
        &ks_home,
        mcp_project_scope,
        active_project_id,
        tray_icon_status_mode,
        tray_menu_show_status,
    )
}

pub fn update_workspace_active_project_id(
    vault_or_home: &Path,
    active_project_id: &str,
) -> Result<()> {
    let ks_home = if is_initialized_vault_dir(vault_or_home) {
        effective_ks_home_for_vault(vault_or_home)
    } else {
        vault_or_home.to_path_buf()
    };
    update_active_project_id_in_home(&ks_home, active_project_id)
}

fn recall_across_projects(
    ks_home: &Path,
    current_vault_root: &Path,
    req: &RecallRequest,
    requested_project_ids: &[String],
    precomputed_semantic: Option<&crate::PrecomputedSemanticRecall>,
    explicit_semantic_ks_home: Option<&Path>,
) -> Result<RecallResponse> {
    let all_projects = list_projects_in_home(ks_home, Some(current_vault_root));
    let filter_all = requested_project_ids.is_empty()
        || requested_project_ids.iter().any(|p| p == "all" || p == "*");
    let target_projects: Vec<ProjectSummary> = if filter_all {
        all_projects
            .into_iter()
            .filter(|p| !p.path_missing)
            .collect()
    } else {
        let mut selected = Vec::new();
        for req_pid in requested_project_ids {
            let clean = sanitize_project_slug(req_pid, "");
            if let Some(found) = all_projects
                .iter()
                .find(|p| p.project_id == *req_pid || (!clean.is_empty() && p.project_id == clean))
            {
                if found.path_missing {
                    anyhow::bail!(
                        "Project `{}` directory is missing at {}",
                        found.project_id,
                        found.root_path
                    );
                }
                if !selected
                    .iter()
                    .any(|p: &ProjectSummary| p.project_id == found.project_id)
                {
                    selected.push(found.clone());
                }
            } else {
                let available: Vec<String> =
                    all_projects.iter().map(|p| p.project_id.clone()).collect();
                anyhow::bail!(
                    "Unknown project_id `{req_pid}`. Available projects: {}",
                    available.join(", ")
                );
            }
        }
        selected
    };

    let mut searched_projects = Vec::new();
    let mut matched_principles = Vec::new();
    let mut entity_trajectories: BTreeMap<String, Vec<crate::EntityTrajectoryPoint>> =
        BTreeMap::new();
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    let mut related_cases = Vec::new();
    let mut per_project_hint_cases: Vec<Vec<crate::RelatedCaseSummary>> = Vec::new();
    let mut merged_hint_entities: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    let mut merged_hint_tags = std::collections::BTreeSet::new();
    let mut merged_hint_total_cases = 0usize;
    let mut merged_hint_total_active_nodes = 0usize;
    let mut merged_hint_reason: Option<String> = None;

    let mut query_cache = crate::SemanticQueryVecCache::new();
    let branch_id = if req.branch_id.trim().is_empty() {
        crate::MAIN_BRANCH.to_string()
    } else {
        req.branch_id.trim().to_string()
    };

    for proj in target_projects {
        let proj_root = PathBuf::from(&proj.root_path);
        let Ok(mut proj_vault) = Vault::open(&proj_root) else {
            continue;
        };
        proj_vault.sync_all()?;
        let mut proj_req = req.clone();
        proj_req.external_seeds.clear();
        if let Some(pre) = precomputed_semantic {
            if let Some(seeds) = pre.seeds_for_root(&proj_root) {
                proj_req.external_seeds = seeds.to_vec();
            }
        } else if let Some(sem_home) = explicit_semantic_ks_home
            .map(Path::to_path_buf)
            .or_else(|| resolve_trusted_semantic_ks_home(&proj_root))
        {
            if let Ok((seeds, needs_bg, needs_force)) =
                crate::semantic::search_semantic_seeds_detailed(
                    &proj_root,
                    &sem_home,
                    &proj_req,
                    &branch_id,
                    None,
                    None,
                    Some(&mut query_cache),
                )
            {
                proj_req.external_seeds = seeds;
                if needs_bg {
                    crate::semantic::schedule_cli_background_sync(
                        &proj_root,
                        &sem_home,
                        needs_force,
                    );
                }
            }
        }
        let Ok(mut sub) = proj_vault.recall(&proj_req) else {
            continue;
        };
        let pid = proj.project_id.clone();
        searched_projects.push(pid.clone());
        for p in &mut sub.matched_principles {
            p.project_id = Some(pid.clone());
        }
        matched_principles.extend(sub.matched_principles);

        for n in &mut sub.nodes {
            n.project_id = Some(pid.clone());
        }
        nodes.extend(sub.nodes);

        for e in &mut sub.edges {
            e.project_id = Some(pid.clone());
        }
        edges.extend(sub.edges);

        for c in &mut sub.related_cases {
            c.project_id = Some(pid.clone());
        }
        related_cases.extend(sub.related_cases);

        for (ent, mut pts) in sub.entity_trajectories {
            for pt in &mut pts {
                pt.project_id = Some(pid.clone());
            }
            entity_trajectories.entry(ent).or_default().extend(pts);
        }

        if let Some(mut hints) = sub.vault_hints {
            merged_hint_total_cases += hints.total_cases;
            merged_hint_total_active_nodes += hints.total_active_nodes;
            if merged_hint_reason.is_none() {
                merged_hint_reason = Some(hints.reason);
            }
            for c in &mut hints.cases {
                c.project_id = Some(pid.clone());
            }
            if !hints.cases.is_empty() {
                per_project_hint_cases.push(hints.cases);
            }
            for ent in hints.top_entities {
                let entry = merged_hint_entities
                    .entry(ent.entity_name)
                    .or_insert((0, 0));
                entry.0 += ent.node_count;
                entry.1 += ent.case_count;
            }
            for tag in hints.available_tags {
                merged_hint_tags.insert(tag);
            }
        }
    }

    for pts in entity_trajectories.values_mut() {
        pts.sort_by(|a, b| {
            (
                a.event_time.is_none(),
                &a.event_time,
                &a.project_id,
                &a.case_id,
                &a.node_id,
            )
                .cmp(&(
                    b.event_time.is_none(),
                    &b.event_time,
                    &b.project_id,
                    &b.case_id,
                    &b.node_id,
                ))
        });
    }

    let vault_hints = if nodes.is_empty()
        && (merged_hint_total_cases > 0 || merged_hint_total_active_nodes > 0)
    {
        // Round-robin interleave hinted cases across projects so no single large project starves others.
        let mut merged_hint_cases = Vec::new();
        let mut depth = 0usize;
        while merged_hint_cases.len() < 30 {
            let mut added_any = false;
            for proj_cases in &per_project_hint_cases {
                if let Some(c) = proj_cases.get(depth) {
                    merged_hint_cases.push(c.clone());
                    added_any = true;
                    if merged_hint_cases.len() >= 30 {
                        break;
                    }
                }
            }
            if !added_any {
                break;
            }
            depth += 1;
        }
        let mut top_entities: Vec<crate::EntityStat> = merged_hint_entities
            .into_iter()
            .map(
                |(entity_name, (node_count, case_count))| crate::EntityStat {
                    entity_name,
                    node_count,
                    case_count,
                },
            )
            .collect();
        top_entities.sort_by(|a, b| {
            b.node_count
                .cmp(&a.node_count)
                .then_with(|| a.entity_name.cmp(&b.entity_name))
        });
        top_entities.truncate(30);
        Some(crate::RecallVaultHints {
            reason: merged_hint_reason.unwrap_or_else(|| "no_matching_nodes".to_string()),
            total_cases: merged_hint_total_cases,
            total_active_nodes: merged_hint_total_active_nodes,
            cases: merged_hint_cases,
            top_entities,
            available_tags: merged_hint_tags.into_iter().take(40).collect(),
        })
    } else {
        None
    };

    Ok(RecallResponse {
        project_id: Some("all".to_string()),
        searched_projects,
        matched_principles,
        entity_trajectories,
        nodes,
        edges,
        related_cases,
        vault_hints,
    })
}

fn execute_single_vault_tool(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    effective_channel: &str,
    project_context: Option<(String, String, Vec<ProjectSummary>)>,
    precomputed_semantic: Option<&crate::PrecomputedSemanticRecall>,
    explicit_semantic_ks_home: Option<&Path>,
) -> Result<Value> {
    vault.sync_all()?;
    match tool_name {
        "keystave_recall" => {
            let mut req: RecallRequest = serde_json::from_value(args)?;
            // Only the trusted built-in desktop host (`agent` channel) may pass `external_seeds`
            // collected from bundled `recall.seedProvider` plugins; external MCP clients cannot
            // inject seeds, and instead use host-precomputed seeds (off-mutex on HTTP) or attach
            // `SemanticSeedProvider` directly (stdio CLI) when `ext.semantic-recall` is enabled.
            let mut res = if effective_channel != "agent" {
                req.external_seeds.clear();
                if let Some(pre) = precomputed_semantic {
                    if let Some(seeds) = pre.seeds_for_root(vault.root()) {
                        req.external_seeds = seeds.to_vec();
                    }
                    vault.recall(&req)?
                } else if let Some(sem_home) = explicit_semantic_ks_home
                    .map(Path::to_path_buf)
                    .or_else(|| resolve_trusted_semantic_ks_home(vault.root()))
                {
                    if let Some(provider) =
                        crate::semantic::SemanticSeedProvider::for_project_if_enabled(
                            vault.root(),
                            &sem_home,
                        )
                    {
                        vault.recall_with_providers(&req, &[&provider])?
                    } else {
                        vault.recall(&req)?
                    }
                } else {
                    vault.recall(&req)?
                }
            } else {
                vault.recall(&req)?
            };
            if let Some((_, ref active_pid, _)) = project_context {
                res.project_id = Some(active_pid.clone());
                res.searched_projects = vec![active_pid.clone()];
            }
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
            let include_findings = args
                .get("include_findings")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut res = vault.overview_with_findings(include_findings)?;
            if let Some((scope, active_pid, available_projects)) = project_context {
                res.mcp_project_scope = Some(scope);
                res.active_project_id = Some(active_pid);
                res.available_projects = available_projects;
            }
            Ok(serde_json::to_value(res)?)
        }
        "keystave_list_sources" => {
            let dir = args.get("dir").and_then(Value::as_str);
            let unextracted_only = args
                .get("unextracted_only")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let query = args.get("query").and_then(Value::as_str);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| (n as usize).min(200))
                .unwrap_or(50);
            let sources = vault.list_sources(dir, unextracted_only, query, limit)?;
            let inventory = vault.source_inventory_summary(0)?;
            Ok(json!({
                "total_sources": inventory.total_sources,
                "extracted_sources": inventory.extracted_sources,
                "unextracted_sources": inventory.unextracted_sources,
                "returned": sources.len(),
                "sources": sources,
            }))
        }
        "keystave_read_document" => {
            let path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow::anyhow!("Missing 'path' string"))?;
            let (clean_rel, content, truncated) = vault.read_document(path, 200_000)?;
            Ok(json!({
                "path": clean_rel,
                "content": content,
                "truncated": truncated,
            }))
        }
        _ => anyhow::bail!("Unknown MCP tool: {tool_name}"),
    }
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
    dispatch_tool_call_with_channel_and_semantic(vault, tool_name, args, channel, None, None)
}

/// Dispatches an MCP tool call with an explicit trusted `ks_home` for semantic recall
/// (useful for parallel tests that isolate global `plugins.json` / secrets without mutating
/// process-global `KEYSTAVE_HOME`).
pub fn dispatch_tool_call_with_semantic_home(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    channel: &str,
    semantic_ks_home: Option<&Path>,
) -> Result<Value> {
    dispatch_tool_call_with_channel_and_semantic(
        vault,
        tool_name,
        args,
        channel,
        None,
        semantic_ks_home,
    )
}

fn dispatch_tool_call_with_channel_and_semantic(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    channel: &str,
    precomputed_semantic: Option<&crate::PrecomputedSemanticRecall>,
    explicit_semantic_ks_home: Option<&Path>,
) -> Result<Value> {
    let effective_channel = if channel.trim().is_empty() {
        "mcp"
    } else {
        channel.trim()
    };

    // Built-in assistant runs strictly against the active project's Vault passed by the host.
    if effective_channel == "agent" {
        return execute_single_vault_tool(
            vault,
            tool_name,
            args,
            effective_channel,
            None,
            None,
            None,
        );
    }

    let ks_home = effective_ks_home_for_vault(vault.root());
    let (mcp_project_scope, persisted_active_pid, _, _) = read_mcp_tray_config_in_home(&ks_home);
    let mut current_active_pid = if mcp_project_scope != "all" {
        mcp_project_scope.clone()
    } else if let Some(pid) = persisted_active_pid.filter(|pid| {
        resolve_project_root_in_home(&ks_home, pid, Some(vault.root()))
            .is_some_and(|p| is_initialized_vault_dir(&p))
    }) {
        pid
    } else {
        resolve_vault_project_id_from_root(vault.root())
    };

    let arg_project_id = args
        .get("project_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let arg_project_ids: Vec<String> = args
        .get("project_ids")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let arg_cross_project = args
        .get("cross_project")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let arg_switch_project = args.get("switch_project").and_then(Value::as_bool);

    // Cross-project recall when scope is 'all' and requested via `project_id: "all" | "*"`,
    // `cross_project: true`, or `project_ids: [...]`.
    if tool_name == "keystave_recall"
        && mcp_project_scope == "all"
        && (arg_cross_project
            || !arg_project_ids.is_empty()
            || matches!(arg_project_id.as_deref(), Some("all" | "*")))
    {
        let mut req: RecallRequest = serde_json::from_value(args)?;
        if effective_channel != "agent" {
            req.external_seeds.clear();
        }
        let res = recall_across_projects(
            &ks_home,
            vault.root(),
            &req,
            &arg_project_ids,
            precomputed_semantic,
            explicit_semantic_ks_home,
        )?;
        return Ok(serde_json::to_value(res)?);
    }

    let target_pid = if mcp_project_scope != "all" {
        mcp_project_scope.clone()
    } else if let Some(req_pid) = arg_project_id
        .as_deref()
        .filter(|p| *p != "all" && *p != "*")
    {
        let clean_pid = sanitize_project_slug(req_pid, "");
        let candidate_root = resolve_project_root_in_home(&ks_home, &clean_pid, Some(vault.root()))
            .filter(|p| is_initialized_vault_dir(p));
        let Some(_) = candidate_root else {
            let available: Vec<String> = list_projects_in_home(&ks_home, Some(vault.root()))
                .into_iter()
                .filter(|p| !p.path_missing)
                .map(|p| p.project_id)
                .collect();
            anyhow::bail!(
                "Unknown project_id `{req_pid}`. Available projects: {}",
                available.join(", ")
            );
        };
        let resolved_pid = list_projects_in_home(&ks_home, Some(vault.root()))
            .into_iter()
            .find(|p| p.project_id == req_pid || p.project_id == clean_pid)
            .map(|p| p.project_id)
            .unwrap_or(clean_pid);
        if arg_switch_project != Some(false) {
            let _ = update_active_project_id_in_home(&ks_home, &resolved_pid);
            current_active_pid = resolved_pid.clone();
        }
        resolved_pid
    } else {
        current_active_pid.clone()
    };

    let target_root = resolve_project_root_in_home(&ks_home, &target_pid, Some(vault.root()))
        .unwrap_or_else(|| vault.root().to_path_buf());
    let canon_target = fs::canonicalize(&target_root).unwrap_or_else(|_| target_root.clone());
    let canon_current =
        fs::canonicalize(vault.root()).unwrap_or_else(|_| vault.root().to_path_buf());

    let visible_projects = if tool_name == "keystave_overview" {
        let all_projects = list_projects_in_home(&ks_home, Some(vault.root()))
            .into_iter()
            .filter(|p| !p.path_missing)
            .collect::<Vec<_>>();
        if mcp_project_scope == "all" {
            all_projects
        } else {
            all_projects
                .into_iter()
                .filter(|p| p.project_id == mcp_project_scope)
                .collect()
        }
    } else {
        Vec::new()
    };

    let project_context = Some((mcp_project_scope, current_active_pid, visible_projects));

    if canon_current != canon_target && is_initialized_vault_dir(&target_root) {
        if arg_switch_project == Some(false) {
            let mut temp_vault = Vault::open(&target_root)?;
            return execute_single_vault_tool(
                &mut temp_vault,
                tool_name,
                args,
                effective_channel,
                project_context,
                precomputed_semantic,
                explicit_semantic_ks_home,
            );
        }
        *vault = Vault::open(&target_root)?;
    }

    execute_single_vault_tool(
        vault,
        tool_name,
        args,
        effective_channel,
        project_context,
        precomputed_semantic,
        explicit_semantic_ks_home,
    )
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "keystave_recall",
            "title": "Recall vault context",
            "description": "Call before acting on a task that touches what the vault records (a design change, a choice between options, a recurring failure, an earlier decision). Returns ranked matching nodes with their causal neighbours, @entity trajectories and principles, each with its status (active, stale, falsified): follow the principles and do not retry falsified approaches. Pass 2-4 concise bilingual or synonym keywords in `queries` when notes may use different wording or language; if `nodes` is empty, inspect `vault_hints` (`cases`, `top_entities`, `available_tags`) and pivot with `case_ids` or `entities`. Recalls one project, or several with project_id: 'all', cross_project: true or project_ids: [...].",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project; pass 'all' or '*' to recall across all projects)" },
                    "project_ids": { "type": "array", "items": { "type": "string" }, "description": "Optional list of project IDs to recall across multiple projects simultaneously when MCP project scope is 'all'" },
                    "cross_project": { "type": "boolean", "default": false, "description": "Set true to search across all projects in the workspace simultaneously when MCP project scope is 'all'" },
                    "switch_project": { "type": "boolean", "description": "When a specific project_id is provided, whether to also switch the active default project to it (defaults to true; set false for a one-off read without switching)" },
                    "query": { "type": "string", "description": "Primary search keywords or topic phrase (BM25 + English stemming + CJK substring match; pair with `queries` for bilingual/synonym expansion)" },
                    "queries": { "type": "array", "items": { "type": "string" }, "description": "Additional search phrases or bilingual/synonym keywords (e.g. ['cold start', 'startup latency', '冷启动', '延迟']) so lexical recall hits notes written in Chinese or English" },
                    "entities": { "type": "array", "items": { "type": "string" }, "description": "Optional @entity names to recall cross-case trajectories, e.g. ['老张', 'W女士']" },
                    "case_ids": { "type": "array", "items": { "type": "string" }, "description": "Optional filter by case IDs" },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "Optional filter by tags, e.g. ['partnership', 'equity']" },
                    "classes": { "type": "array", "items": { "type": "string", "enum": ["evidence", "claim", "question", "option", "decision", "outcome", "goal", "principle", "unclassified"] }, "description": "Optional filter by semantic node classes" },
                    "maturity": { "type": "array", "items": { "type": "string", "enum": ["draft", "working", "settled"] }, "description": "Optional filter by author-declared node maturity" },
                    "as_of_time": { "type": "string", "description": "Optional ISO-8601 cognitive time-travel timestamp to restore historical snapshot" },
                    "hop_depth": { "type": "integer", "default": 2, "minimum": 0, "maximum": 6, "description": "Number of causal hops to expand" },
                    "seed_limit": { "type": "integer", "default": 24, "minimum": 1, "maximum": 256, "description": "Optional cap on ranked seed nodes before causal hop expansion" },
                    "include_principles": { "type": "boolean", "default": true, "description": "Whether to automatically include matching principles from principles/*.md" }
                }
            }
        },
        {
            "name": "keystave_upsert",
            "title": "Write nodes or principles into the vault",
            "description": "Call when the user settles a decision, confirms a root cause, or distills a reusable principle. Writes bi-temporal nodes (@time, @entity, polarized causal edges, @source citations) into cases/<case_id>.md and/or reusable principles into principles/<principles_file>.md, syncing SQLite in <5ms. An existing id is rewritten whole, so list its edges (a rewrite that would drop them is refused). With a what-if/* branch_id the steps persist in .keystave/what-if/<slug>.md and replay into SQLite without changing mainline cases/*.md. Recorded in the mutation log (undoable).",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to write without switching)" },
                    "case_id": { "type": "string", "description": "Target case ID (creates cases/<case_id>.md if missing; required when writing case nodes or promoting case nodes)" },
                    "case_meta": {
                        "type": "object",
                        "properties": {
                            "title": { "type": "string" },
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
                            "required": ["id", "kind", "content"],
                            "properties": {
                                "id": { "type": "string" },
                                "kind": { "type": "string", "description": "Scenario kind tag from the project's active mode (e.g. fact, note, question, option, decision, outcome, goal, principle, or mode-defined localized tag)" },
                                "maturity": { "type": "string", "enum": ["draft", "working", "settled"], "description": "Optional author-declared maturity (defaults from kind or 'working')" },
                                "event_time": { "type": "string", "description": "ISO-8601 date the event happened" },
                                "recorded_at": { "type": "string", "description": "ISO-8601 date the vault learned it. Omit it: a new node is recorded today and a rewritten one keeps its first date. Set it only when importing notes that were known earlier" },
                                "entities": { "type": "array", "items": { "type": "string" } },
                                "is_folded": { "type": "boolean" },
                                "content": { "type": "string" },
                                "causes": { "type": "array", "items": { "type": "string" } },
                                "supports": { "type": "array", "items": { "type": "string" } },
                                "depends_on": { "type": "array", "items": { "type": "string" } },
                                "links": { "type": "array", "items": { "type": "string" } },
                                "falsifies": { "type": "array", "items": { "type": "string" } },
                                "supersedes": { "type": "array", "items": { "type": "string" } },
                                "sources": { "type": "array", "items": { "type": "string" }, "description": "Notes in the project's sources/ folder this node rests on, as sources/<file>.md#L<start>-L<end> (optionally followed by a quoted title). Cite code, logs or tests in content instead" }
                            }
                        }
                    },
                    "principles_file": { "type": "string", "default": "core-principles", "description": "Target principles file stem under principles/<stem>.md" },
                    "principles": {
                        "type": "array",
                        "description": "Optional reusable principles to write directly into principles/<principles_file>.md",
                        "items": {
                            "type": "object",
                            "required": ["id", "title", "content"],
                            "properties": {
                                "id": { "type": "string" },
                                "kind": { "type": "string", "default": "principle" },
                                "title": { "type": "string" },
                                "content": { "type": "string" },
                                "tags": { "type": "array", "items": { "type": "string" } },
                                "derived_from": { "type": "array", "items": { "type": "string" } }
                            }
                        }
                    },
                    "promote_node_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional case node IDs in case_id to promote into principles/<principles_file>.md (removing or redirecting edges in the case atomically)"
                    }
                }
            }
        },
        {
            "name": "keystave_invalidate",
            "title": "Falsify a node",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
            "description": "Call only after the user agrees that evidence disproves a node; record that evidence as a node with keystave_upsert first. Marks the node falsified (never deleted), records invalidated_at and a falsifies edge from the evidence node, and marks every node that depends on it stale.",
            "inputSchema": {
                "type": "object",
                "required": ["case_id", "target_node_id"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to falsify without switching)" },
                    "case_id": { "type": "string" },
                    "branch_id": { "type": "string", "default": "main" },
                    "target_node_id": { "type": "string", "description": "ID of the node being falsified (e.g. #n-301)" },
                    "falsified_by_node_id": { "type": "string", "description": "ID of the new evidence/note node that falsifies target_node_id" },
                    "invalidated_at": { "type": "string", "description": "ISO-8601 date when falsification occurred (defaults to today's local date)" }
                }
            }
        },
        {
            "name": "keystave_branch_what_if",
            "title": "Create a what-if branch",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false },
            "description": "Call when the user wants to simulate future paths, stress-test an assumption, or compare options without changing mainline cases/*.md. Creates an isolated what-if/<slug> scenario branch persisted in .keystave/what-if/<slug>.md and replayed into SQLite from a pivot node.",
            "inputSchema": {
                "type": "object",
                "required": ["branch_id", "pivot_node_id", "case_id", "title"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to branch without switching)" },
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
            "description": "Call when you do not yet know what the vault holds. Returns the overview: available projects (when scope is 'all'), active_project_id, mcp_project_scope, active_mode, unclassified_kinds, cases, tracks, top @entities, active/falsified/stale node counts, source_inventory (total/extracted/unextracted sources/ notes), recent mutations, and optional schema_findings. Pass project_id (and optional switch_project) to inspect or switch the active project, or include_findings: true to run schema lint.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID to inspect or switch to when MCP project scope is 'all'" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to inspect without switching)" },
                    "include_findings": { "type": "boolean", "default": false, "description": "When true, runs non-blocking schema lint rules for the active mode and returns schema_findings" }
                }
            }
        },
        {
            "name": "keystave_list_sources",
            "title": "List source notes",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "description": "Call when onboarding a newly imported project or finding unextracted notes to digest into cases/. Lists free-form Markdown/text documents in the project's sources/ tier together with extraction status (whether any mainline node cites them via @source).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all'" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the active default project to it (defaults to true; set false for a read-only listing)" },
                    "dir": { "type": "string", "description": "Optional subdirectory under sources/ to filter by" },
                    "unextracted_only": { "type": "boolean", "default": false, "description": "Return only source documents not yet cited by any case node" },
                    "query": { "type": "string", "description": "Optional case-insensitive substring filter on path or title" },
                    "limit": { "type": "integer", "default": 50, "description": "Maximum number of source entries to return (1..200)" }
                }
            }
        },
        {
            "name": "keystave_read_document",
            "title": "Read a vault document",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "description": "Call when you need the full text of a source note, case, or principle in the project. Reads a Markdown or text document by logical rel_path (`sources/<subpath>`, `cases/<slug>.md`, or `principles/<slug>.md`), capped at 200 KB.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all'" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the active default project to it (defaults to true; set false to read without switching)" },
                    "path": { "type": "string", "description": "Logical vault path, e.g. `sources/architecture-notes.md` or `cases/01-kickoff.md`" }
                }
            }
        }
    ])
}

#[cfg(test)]
mod workspace_resolution_tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn bare_home_keystave_dir_is_not_mistaken_for_a_vault() {
        let tmp = TempDir::new().expect("tempdir");
        let home_ks = tmp.path().join(".keystave");
        fs::create_dir_all(home_ks.join("themes")).expect("mkdir .keystave/themes");
        fs::write(
            home_ks.join("config.toml"),
            "[vault]\ndefault_theme = \"studio\"\n",
        )
        .expect("config");
        fs::write(home_ks.join("projects.json"), "[]\n").expect("projects.json");
        fs::write(home_ks.join("tray-config.json"), "{}\n").expect("tray-config");
        assert!(
            !is_initialized_vault_dir(tmp.path()),
            "a home directory holding only global ~/.keystave/{{config.toml,projects.json,tray-config.json,themes/}} is not a project vault"
        );

        let proj_dir = tmp.path().join("my-notes");
        Vault::init(&proj_dir).expect("init project");
        assert!(is_initialized_vault_dir(&proj_dir));
        assert!(
            !is_initialized_vault_dir(tmp.path()),
            "initializing ~/my-notes still leaves ~ itself not a vault"
        );
    }

    #[test]
    fn projects_registry_tracks_relocation_and_missing_paths_without_deleting_files() {
        let tmp = TempDir::new().expect("tempdir");
        let ks_home = tmp.path().join("ks-home");
        let proj_a = tmp.path().join("notes-a");
        Vault::init(&proj_a).expect("init proj_a");

        let summary = register_project_in_home(&ks_home, &proj_a).expect("register");
        let pid = summary.project_id.clone();
        assert!(
            pid.starts_with("notes-a-") && pid.len() == "notes-a-".len() + 6,
            "expected notes-a-<6hex>, got {pid}"
        );
        assert!(!summary.path_missing);

        let moved_a = tmp.path().join("notes-a-moved");
        fs::rename(&proj_a, &moved_a).expect("move dir");

        let listed_missing = list_projects_in_home(&ks_home, None);
        assert_eq!(listed_missing.len(), 1);
        assert!(listed_missing[0].path_missing);
        assert_eq!(listed_missing[0].name, "notes-a");

        let relocated = relocate_project_in_home(&ks_home, &pid, &moved_a).expect("relocate");
        assert!(!relocated.path_missing);

        assert!(remove_project_from_home(&ks_home, &pid).expect("remove from list"));
        assert!(list_projects_in_home(&ks_home, None).is_empty());
        assert!(
            moved_a.join(".keystave/project.json").is_file(),
            "removing from registry never deletes project files on disk"
        );

        let cjk_dir = tmp.path().join("读书笔记");
        Vault::init(&cjk_dir).expect("init cjk_dir");
        let cjk_summary = register_project_in_home(&ks_home, &cjk_dir).expect("register cjk");
        assert!(
            cjk_summary.project_id.starts_with("proj-")
                && cjk_summary.project_id.len() == "proj-".len() + 6,
            "pure CJK directory name should generate proj-<6hex>, got {}",
            cjk_summary.project_id
        );
    }

    #[test]
    fn resolve_keystave_home_dir_ignores_empty_env_vars_and_never_falls_back_to_cwd() {
        use std::ffi::OsStr;
        #[cfg(windows)]
        let (abs_bob, abs_custom) = ("C:\\Users\\bob", "C:\\custom\\ks");
        #[cfg(not(windows))]
        let (abs_bob, abs_custom) = ("/Users/bob", "/custom/ks");

        // Round-5 P1-1 & Round-6 P2-1: empty, whitespace, or relative env vars must NOT produce
        // relative `.keystave` paths or override valid absolute fallbacks.
        assert_eq!(
            resolve_keystave_home_dir_from_env(None, Some(OsStr::new("")), None),
            None
        );
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                Some(OsStr::new(".keystave")),
                Some(OsStr::new(".")),
                Some(OsStr::new("   ")),
            ),
            None
        );
        // Empty or relative `HOME` falls through to absolute `USERPROFILE` (Windows/MSYS2)
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                None,
                Some(OsStr::new("")),
                Some(OsStr::new(abs_bob)),
            ),
            Some(PathBuf::from(abs_bob).join(".keystave"))
        );
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                Some(OsStr::new(".relative")),
                Some(OsStr::new(".")),
                Some(OsStr::new(abs_bob)),
            ),
            Some(PathBuf::from(abs_bob).join(".keystave"))
        );
        // Explicit absolute `KEYSTAVE_HOME` wins over `HOME`
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                Some(OsStr::new(abs_custom)),
                Some(OsStr::new(abs_bob)),
                None,
            ),
            Some(PathBuf::from(abs_custom))
        );

        // Round-6 P1-2: ephemeral `/tmp` / `TempDir` vaults stay isolated from `~/.keystave`
        // whenever `$KEYSTAVE_HOME` is unset, while honoring an explicit non-project `KEYSTAVE_HOME`.
        let tmp = TempDir::new().expect("tempdir");
        let tmp_vault = tmp.path().join("ephemeral-vault");
        let explicit_ks = tmp.path().join("isolated-ks-home");
        fs::create_dir_all(&tmp_vault).unwrap();
        fs::create_dir_all(&explicit_ks).unwrap();
        assert_eq!(
            resolve_trusted_semantic_ks_home_from_env(
                &tmp_vault,
                None,
                Some(OsStr::new(abs_bob)),
                None,
            ),
            None,
            "ephemeral temp vault without explicit KEYSTAVE_HOME must never read host ~/.keystave"
        );
        assert_eq!(
            resolve_trusted_semantic_ks_home_from_env(
                &tmp_vault,
                Some(explicit_ks.as_os_str()),
                Some(OsStr::new(abs_bob)),
                None,
            ),
            Some(explicit_ks),
            "explicit non-project KEYSTAVE_HOME works for temp vaults in integration tests"
        );
        assert_eq!(
            resolve_trusted_semantic_ks_home_from_env(
                &tmp_vault,
                Some(tmp_vault.join(".keystave").as_os_str()),
                Some(OsStr::new(abs_bob)),
                None,
            ),
            None,
            "KEYSTAVE_HOME pointing inside the vault itself is still rejected"
        );
    }
}
