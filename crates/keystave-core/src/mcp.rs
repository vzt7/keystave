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
use crate::projects::{try_read_mcp_tray_config_in_home, verified_projects_in_home};
use crate::{
    BranchWhatIfRequest, InvalidateRequest, ProjectSummary, RecallRequest, RecallResponse,
    SourceRecallHit, UpsertCaseRequest, Vault,
};

// Public aliases for clients using the former MCP paths. All callers share
// the same transport-independent registry.
pub use crate::projects::{
    effective_ks_home_for_vault, generate_unique_project_id, is_ephemeral_temp_path,
    is_initialized_vault_dir, list_projects_in_home, list_workspace_projects,
    read_mcp_tray_config_in_home, read_project_summary, read_registered_projects_in_home,
    read_workspace_mcp_tray_config, record_default_workspace_vault_path, register_project_in_home,
    relocate_project_in_home, remove_project_from_home, resolve_default_workspace_vault_path,
    resolve_keystave_home_dir, resolve_project_root_in_home, resolve_project_vault_root,
    resolve_vault_project_id_from_root, sanitize_project_slug,
    try_resolve_default_workspace_vault_path, update_active_project_id_in_home,
    update_workspace_active_project_id, write_mcp_tray_config_in_home,
    write_project_meta_preserving_extra, write_registered_projects_in_home,
    write_workspace_mcp_tray_config, RegisteredProjectEntry,
};
use crate::projects::{resolve_keystave_home_dir_from_env, valid_abs_env_path};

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
const PROJECT_CHANGED: &str =
    "The project changed during confirmation. Check the project and request confirmation again.";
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
    /// Desktop IPC has already validated this exact vault. Do not resolve a write
    /// target again through the shared MCP registry or tray selection.
    pub pin_writes_to_vault: bool,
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
/// `<vault>/.keystave/config.toml` first, else the app-wide `<ks_home>/config.toml`
/// (`confirm_writes` when unset or unknown).
pub fn mcp_permission_of(vault: &Vault) -> McpPermission {
    mcp_permission_in_home(vault.root(), &effective_ks_home_for_vault(vault.root()))
}

fn mcp_permission_in_home(root: &Path, home: &Path) -> McpPermission {
    if let Some(explicit) = Vault::read_explicit_mcp_permission_from_ks_dir(&root.join(".keystave"))
    {
        if let Some(parsed) = McpPermission::parse(explicit) {
            return parsed;
        }
    }
    McpPermission::parse(Vault::read_mcp_permission_from_ks_dir(home))
        .unwrap_or(McpPermission::DEFAULT)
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
    let mount = |request: Option<&Value>| -> Result<Option<(Vault, Option<PathBuf>)>> {
        use crate::projects::{reopen, workspace_target, WorkspaceTarget};
        let home = resolve_keystave_home_dir();
        let scope = match home.as_deref().map(try_read_mcp_tray_config_in_home) {
            Some(Ok((scope, ..))) => scope,
            // Keep discovery available. Each request can retry the mount
            // after repair, without first adopting the enclosing project.
            Some(Err(_)) => return Ok(None),
            None => "all".to_string(),
        };
        // A pin must never initialize or select the enclosing project. Local
        // CLI targets still validate eagerly, even without a first request.
        let target = if scope == "all" {
            workspace_target(explicit_vault)
        } else {
            None
        };
        let (home, default_root) = match target {
            Some(WorkspaceTarget::Local(root)) => {
                let local_home = effective_ks_home_for_vault(&root);
                let initialized = is_initialized_vault_dir(&root);
                if explicit_vault.is_some() && initialized && home.as_ref() == Some(&local_home) {
                    reopen::open_registered(&local_home, &root)?;
                } else if explicit_vault.is_some() {
                    reopen::switchable_id(&local_home, &root)?;
                } else {
                    reopen::check_implicit(&local_home, &root)?;
                }
                let mut vault = if initialized {
                    Vault::open(&root)?
                } else if request.is_none() && explicit_vault.is_some() {
                    Vault::init(&root)?
                } else {
                    anyhow::bail!("No initialized Keystave project at {}", root.display());
                };
                vault.sync_all()?;
                if crate::projects::resolve_registered_active_project(&local_home).as_deref()
                    != Some(vault.root())
                {
                    crate::projects::try_record_default_workspace_vault_path(vault.root())?;
                }
                let registry = home.filter(|app| *app == local_home);
                return Ok(Some((vault, registry)));
            }
            Some(WorkspaceTarget::Registered { root, home }) => (home, Some(root)),
            None => {
                let Some(home) = home else { return Ok(None) };
                (home, None)
            }
        };
        // Delay registered projects until the caller names its target. A
        // broken active project must not terminate the server at startup.
        let Some(request) = request else {
            return Ok(None);
        };
        let mut vault = mount_workspace_target(&home, &scope, request, || default_root);
        // Tools sync their own target after dispatch. A first prompt also
        // needs current inventory, as it did with eager stdio startup.
        if let Some(vault) = vault
            .as_mut()
            .filter(|_| request["method"] == "prompts/get")
        {
            vault.sync_all()?;
        }
        Ok(vault.map(|vault| (vault, Some(home))))
    };
    let mut initial = mount(None)?;
    serve_mcp_stdio_inner(
        initial.as_mut().map(McpMount::from_owned),
        resolve_keystave_home_dir().as_deref(),
        |request| mount(Some(request)).ok().flatten(),
        io::stdin().lock(),
        io::stdout().lock(),
    )
}

/// A workspace binding survives changes to the active vault and the registry.
/// Only a caller supplying an independent vault can operate without registration.
struct McpMount<'a> {
    vault: &'a mut Vault,
    workspace: Option<&'a Path>,
    stdio: bool,
}

// A missing mount must not erase the workspace pin. In particular,
// prompts/get can be requested before any project directory is available.
enum McpBinding<'a> {
    Mounted(McpMount<'a>),
    Idle(Option<&'a Path>),
}

impl<'a> McpMount<'a> {
    fn direct(vault: &'a mut Vault) -> Self {
        Self {
            vault,
            workspace: None,
            stdio: false,
        }
    }

    fn from_owned((vault, home): &'a mut (Vault, Option<PathBuf>)) -> Self {
        Self {
            vault,
            workspace: home.as_deref(),
            stdio: true,
        }
    }

    fn reborrow(&mut self) -> McpMount<'_> {
        McpMount {
            vault: self.vault,
            workspace: self.workspace,
            stdio: self.stdio,
        }
    }

    fn home(&self) -> PathBuf {
        self.workspace
            .map(Path::to_path_buf)
            .unwrap_or_else(|| effective_ks_home_for_vault(self.vault.root()))
    }

    fn standalone(&self, home: &Path) -> bool {
        self.workspace.is_none() && !home.join("projects.json").try_exists().unwrap_or(true)
    }
}

/// The stdio loop over any line streams (tests drive it with buffers). Supports both stateless
/// modern and legacy sessions and re-reads permission for each request.
pub fn serve_mcp_stdio<R: BufRead, W: Write>(
    vault: &mut Vault,
    reader: R,
    writer: W,
) -> Result<()> {
    serve_mcp_stdio_optional(Some(vault), reader, writer)
}

/// Variant of [`serve_mcp_stdio`] that also runs when no vault is open (`None`).
pub fn serve_mcp_stdio_optional<R: BufRead, W: Write>(
    vault: Option<&mut Vault>,
    reader: R,
    writer: W,
) -> Result<()> {
    let home = vault
        .as_deref()
        .map(|v| effective_ks_home_for_vault(v.root()))
        .filter(|h| h.join("projects.json").try_exists().unwrap_or(true));
    let initial = vault.map(|vault| McpMount {
        vault,
        workspace: home.as_deref(),
        stdio: true,
    });
    serve_mcp_stdio_inner(initial, home.as_deref(), |_| None, reader, writer)
}

fn serve_mcp_stdio_inner<R: BufRead, W: Write>(
    mut initial: Option<McpMount<'_>>,
    workspace: Option<&Path>,
    mut resolve: impl FnMut(&Value) -> Option<(Vault, Option<PathBuf>)>,
    mut reader: R,
    mut writer: W,
) -> Result<()> {
    let mut delayed = None;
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
        let items = message
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(&message));
        if items.is_empty() {
            write_json_line(
                &mut writer,
                &serde_json::to_value(error_response(
                    Value::Null,
                    JsonRpcError::new(-32600, "Invalid Request: empty JSON-RPC batch"),
                ))?,
            )?;
            continue;
        }
        let mut replies = Vec::new();
        for item in items {
            // A failed lazy mount belongs only to this request. The next
            // member of the same batch may name a healthy project.
            if initial.is_none() && delayed.is_none() && message_may_need_vault(item) {
                delayed = resolve(item);
            }
            let binding = initial
                .as_mut()
                .map(McpMount::reborrow)
                .or_else(|| delayed.as_mut().map(McpMount::from_owned))
                .map_or(McpBinding::Idle(workspace), McpBinding::Mounted);
            if let McpRpcOutcome::Response(resp) = dispatch_stdio_single(
                binding,
                item,
                &mut session,
                &mut next_server_req_id,
                &mut reader,
                &mut writer,
            ) {
                replies.push(serde_json::to_value(resp)?);
            }
        }
        if !replies.is_empty() {
            if message.is_array() {
                write_json_line(&mut writer, &Value::Array(replies))?;
            } else {
                write_json_line(&mut writer, &replies[0])?;
            }
        }
    }
    Ok(())
}

fn message_may_need_vault(message: &Value) -> bool {
    !is_jsonrpc_notification_or_response(message)
        && matches!(
            message.get("method").and_then(Value::as_str),
            Some("tools/call" | "prompts/get")
        )
}

/// None asks for a single project. An empty list means every registered project.
/// Use the same selection for lazy mounting, prefetch and dispatch.
pub(crate) fn cross_project_ids(args: &Value) -> Option<Vec<String>> {
    let ids: Vec<_> = args
        .get("project_ids")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(String::from)
        .collect();
    if ids.iter().any(|id| matches!(id.as_str(), "all" | "*")) {
        return Some(Vec::new());
    }
    let all = args.get("cross_project").and_then(Value::as_bool) == Some(true)
        || matches!(
            args.get("project_id")
                .and_then(Value::as_str)
                .map(str::trim),
            Some("all" | "*")
        );
    (all || !ids.is_empty()).then_some(ids)
}

pub(crate) fn named_project_id(args: &Value) -> Option<&str> {
    args.get("project_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !matches!(*id, "" | "*" | "all"))
}

/// A missing mount can be supplied by this request's own project. Never
/// adopt it as the default. Wildcard recall can start on any healthy member,
/// including when a project with a valid identity cannot open its config.
fn mount_workspace_target(
    home: &Path,
    scope: &str,
    message: &Value,
    default_root: impl FnOnce() -> Option<PathBuf>,
) -> Option<Vault> {
    let args = &message["params"]["arguments"];
    if scope != "all" {
        return Vault::open(pinned_mcp_target(home, scope, args).ok()?).ok();
    }
    let named = |id: &str| {
        let root =
            crate::projects::resolve_registered_project(home, &sanitize_project_slug(id, ""))?;
        Vault::open(root).ok()
    };
    if message["method"] == "tools/call" && message["params"]["name"] == "keystave_recall" {
        if let Some(ids) = cross_project_ids(args) {
            if !ids.is_empty() {
                return ids.iter().find_map(|id| named(id));
            }
            return verified_projects_in_home(home, None)
                .into_iter()
                .filter(|p| !p.path_missing)
                .find_map(|p| Vault::open(p.root_path).ok());
        }
    }
    match named_project_id(args) {
        Some(id) => named(id),
        None => Vault::open(default_root()?).ok(),
    }
}

fn dispatch_stdio_single<R: BufRead, W: Write>(
    vault: McpBinding<'_>,
    message: &Value,
    session: &mut McpSessionState,
    next_server_req_id: &mut u64,
    reader: &mut R,
    writer: &mut W,
) -> McpRpcOutcome {
    let opts = McpCallOptions {
        channel: "mcp",
        // Stdio resolves the project override at the write gate.
        permission: McpPermission::DEFAULT,
        pin_writes_to_vault: false,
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
        pin_writes_to_vault: false,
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
    handle_rpc_request_internal(
        McpBinding::Mounted(McpMount::direct(vault)),
        id,
        method,
        params,
        opts,
        None,
        None,
    )
}

fn handle_rpc_request_internal(
    vault: McpBinding<'_>,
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
                McpProtocolEra::Modern2026 => complete(method, result),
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
    vault: McpBinding<'_>,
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
    vault: McpBinding<'_>,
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

fn get_prompt(binding: McpBinding<'_>, params: &Value) -> Result<Value, JsonRpcError> {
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
    let (vault, workspace) = match binding {
        McpBinding::Mounted(mount) => (Some(mount.vault), mount.workspace),
        McpBinding::Idle(home) => (None, home),
    };
    crate::mcp_prompts::render_mcp_prompt_in_home(vault, workspace, name, &arguments)
        .map_err(|msg| JsonRpcError::new(-32602, format!("Invalid params: {msg}")))
}

/// Stamps a `2026-07-28` result: `resultType` (unless it is already `input_required`) and
/// `_meta["io.modelcontextprotocol/serverInfo"]`.
fn complete(method: &str, mut result: Value) -> Value {
    if let Some(obj) = result.as_object_mut() {
        // CacheableResult requires explicit freshness and scope, even when caching is disabled.
        if matches!(method, "server/discover" | "tools/list" | "prompts/list") {
            obj.insert("ttlMs".into(), json!(0));
            obj.insert("cacheScope".into(), json!("private"));
        }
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

fn unknown_project(home: &Path, standalone: Option<&Path>, id: &str) -> anyhow::Error {
    let available: Vec<_> = verified_projects_in_home(home, standalone)
        .into_iter()
        .filter(|p| !p.path_missing)
        .map(|p| p.project_id)
        .collect();
    anyhow::anyhow!(
        "Unknown project_id `{id}`. Available projects: {}",
        available.join(", ")
    )
}

// A failed first request should identify its target just like a later call
// in a session where another project has already mounted successfully.
fn unavailable_tool_target(home: &Path, args: &Value) -> Value {
    let (scope, ..) = match try_read_mcp_tray_config_in_home(home) {
        Ok(config) => config,
        Err(err) => return tool_error(format!("Error: {err}")),
    };
    let error = if scope != "all" {
        pinned_mcp_target(home, &scope, args).err()
    } else {
        named_project_id(args).map(|id| {
            let clean = sanitize_project_slug(id, "");
            if crate::projects::resolve_registered_project(home, &clean).is_some() {
                anyhow::anyhow!("Unable to open project `{id}`.")
            } else {
                unknown_project(home, None, id)
            }
        })
    };
    error.map_or_else(
        || tool_error(NO_ACTIVE_PROJECT_ERROR),
        |err| tool_error(format!("Error: {err}")),
    )
}

/// `tools/call` behind the permission gate.
fn call_tool(
    vault: McpBinding<'_>,
    params: &Value,
    opts: &McpCallOptions<'_>,
    era: McpProtocolEra,
    protocol_version: &str,
    capabilities: &Value,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> Result<Value, JsonRpcError> {
    let mount = match vault {
        McpBinding::Mounted(mount) => mount,
        McpBinding::Idle(Some(home)) => {
            return Ok(unavailable_tool_target(home, &params["arguments"]));
        }
        McpBinding::Idle(None) => return Ok(tool_error(NO_ACTIVE_PROJECT_ERROR)),
    };
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let write = is_write_tool(name);
    let mounted = opts.pin_writes_to_vault || opts.channel.trim() == "agent";
    let mut approved = None;
    if write {
        // A pending confirmation remains scoped even if the newly active
        // project allows writes without prompting.
        let pending = era == McpProtocolEra::Modern2026
            && (params.get("requestState").is_some() || params.get("inputResponses").is_some());
        let mut permission = opts.permission;
        if mount.stdio
            || permission == McpPermission::ConfirmWrites
            || (pending && permission == McpPermission::AllowWrites)
        {
            let target = match WriteTarget::for_confirmation(&mount, mounted, &args) {
                Ok(target) => target,
                Err(err) => return Ok(tool_error(format!("Error: {err}"))),
            };
            // A live pin or a one-off call can target a different directory.
            // Bind even an immediate grant to the directory whose policy we read.
            if mount.stdio {
                permission = mcp_permission_in_home(&target.root, &mount.home());
            }
            approved = Some(target);
        }
        if permission == McpPermission::ReadOnly {
            return Ok(tool_error(READ_ONLY_REFUSAL));
        }
        if let Some(target) = approved
            .as_ref()
            .filter(|_| permission == McpPermission::ConfirmWrites || pending)
        {
            if let Some(instead) = confirm_write(
                params,
                name,
                target,
                era,
                protocol_version,
                capabilities,
                elicit_handler,
            )? {
                return Ok(instead);
            }
        }
    }
    let result = if mounted && write {
        let vault = mount.vault;
        if let Some(target) = approved {
            if WriteTarget::mounted(vault).as_ref().ok() != Some(&target) {
                return Ok(tool_error(PROJECT_CHANGED));
            }
        }
        execute_single_vault_tool(vault, name, args, opts.channel, None, None, None)
    } else {
        dispatch_tool_call_with_channel_and_semantic(
            mount,
            name,
            args,
            opts.channel,
            opts.precomputed_semantic,
            None,
            approved.as_ref(),
        )
    };
    Ok(match result {
        Ok(payload) => tool_result(payload),
        Err(err) => tool_error(format!("Error: {err}")),
    })
}

/// Asks the user before an external write.
/// `Ok(None)`: approved, execute the tool call.
/// `Ok(Some(result))`: return this instead (2026-07-28 `InputRequiredResult`, decline, or legacy
/// safe refusal).
fn confirm_write(
    params: &Value,
    name: &str,
    target: &WriteTarget,
    era: McpProtocolEra,
    protocol_version: &str,
    capabilities: &Value,
    elicit_handler: Option<&mut LegacyElicitationHandler<'_>>,
) -> Result<Option<Value>, JsonRpcError> {
    let args = params.get("arguments").unwrap_or(&Value::Null);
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
            // Keep the public arguments and elicitation schema unchanged. Both
            // the project identity and its directory belong to this approval.
            let scope = json!({
                "arguments": args,
                "project_id": target.id,
                "directory": target.root.as_os_str().as_encoded_bytes(),
            });
            let answer = params
                .get("inputResponses")
                .and_then(|r| r.get(CONFIRM_INPUT_KEY));
            let state = params.get("requestState").and_then(Value::as_str);
            match (answer, state) {
                (Some(answer), Some(state)) => {
                    if !verify_request_state(state, name, &scope) {
                        return Err(JsonRpcError::new(
                            -32602,
                            "Invalid params: requestState is invalid, expired or for another project. Check the project and request confirmation again.",
                        ));
                    }
                    Ok((!elicitation_approved(answer)).then(|| tool_error(DECLINED)))
                }
                _ => Ok(Some(json!({
                    "resultType": "input_required",
                    "inputRequests": {
                        CONFIRM_INPUT_KEY: { "method": "elicitation/create", "params": confirm_elicitation(name, args) }
                    },
                    "requestState": sign_request_state(name, &scope)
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
        pin_writes_to_vault: false,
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
    let binding = vault.map_or(McpBinding::Idle(None), |v| {
        McpBinding::Mounted(McpMount::direct(v))
    });
    handle_rpc_message_with_elicit(binding, payload, opts, session, None)
}

/// Desktop MCP shares the controller's registry even when its vault is a
/// temporary directory or the current profile differs from the process default.
pub fn handle_workspace_rpc_message(
    vault: Option<&mut Vault>,
    home: &Path,
    payload: &Value,
    opts: &McpCallOptions<'_>,
) -> McpRpcOutcome {
    // A pin or named project can serve a request without changing an empty
    // workbench. Explicitly bound webview writes still need their own vault.
    let mut bootstrap =
        if vault.is_none() && !opts.pin_writes_to_vault && message_may_need_vault(payload) {
            try_read_mcp_tray_config_in_home(home)
                .ok()
                .and_then(|(scope, active, ..)| {
                    mount_workspace_target(home, &scope, payload, || {
                        crate::projects::resolve_registered_project(home, &active?)
                    })
                })
        } else {
            None
        };
    let binding = vault
        .or(bootstrap.as_mut())
        .map_or(McpBinding::Idle(Some(home)), |vault| {
            McpBinding::Mounted(McpMount {
                vault,
                workspace: Some(home),
                stdio: false,
            })
        });
    handle_rpc_message_with_elicit(binding, payload, opts, None, None)
}

fn handle_rpc_message_with_elicit(
    vault: McpBinding<'_>,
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

fn source_recall_query(req: &RecallRequest) -> String {
    let mut parts = Vec::new();
    if let Some(query) = req
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(query.to_string());
    }
    parts.extend(
        req.queries
            .iter()
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    );
    parts.join(" ")
}

fn source_hits_for_recall(
    root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
) -> Vec<SourceRecallHit> {
    let cfg = crate::load_semantic_config(ks_home, Some(root));
    if !cfg.enabled || !cfg.index_sources {
        return Vec::new();
    }
    let query = source_recall_query(req);
    if !query.is_empty() && cfg.can_auto_index(ks_home) {
        crate::semantic::schedule_cli_source_check(root, ks_home);
    }
    crate::semantic::search_source_vectors(root, ks_home, true, &query, None, None, None)
        .unwrap_or_default()
        .into_iter()
        .map(|hit| SourceRecallHit {
            project_id: None,
            rel_path: hit.rel_path,
            line_start: hit.line_start,
            line_end: hit.line_end,
            score: hit.score,
        })
        .collect()
}

/// Keep source hits conditional on the graph recall succeeding for the same project. Source
/// search is independent and happens first, so callers must merge it only after `recall` returns.
fn merge_source_hits_after_recall<T, E>(
    source_hits: &mut Vec<SourceRecallHit>,
    project_source_hits: Vec<SourceRecallHit>,
    recall: std::result::Result<T, E>,
) -> Option<T> {
    let recalled = recall.ok()?;
    source_hits.extend(project_source_hits);
    Some(recalled)
}

fn recall_across_projects(
    ks_home: &Path,
    current_vault_root: Option<&Path>,
    req: &RecallRequest,
    requested_project_ids: &[String],
    precomputed_semantic: Option<&crate::PrecomputedSemanticRecall>,
    explicit_semantic_ks_home: Option<&Path>,
) -> Result<RecallResponse> {
    let all_projects = verified_projects_in_home(ks_home, current_vault_root);
    let target_projects: Vec<ProjectSummary> = if requested_project_ids.is_empty() {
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
    let mut source_hits = Vec::new();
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
        let mut project_source_hits = Vec::new();
        if let Some(pre) = precomputed_semantic {
            if let Some(seeds) = pre.seeds_for_root(&proj_root) {
                proj_req.external_seeds = seeds.to_vec();
            }
            if let Some(hits) = pre.source_hits_for_root(&proj_root) {
                project_source_hits.extend(hits.iter().cloned().map(|mut hit| {
                    hit.project_id = Some(proj.project_id.clone());
                    hit
                }));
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
            project_source_hits.extend(
                source_hits_for_recall(&proj_root, &sem_home, &proj_req)
                    .into_iter()
                    .map(|mut hit| {
                        hit.project_id = Some(proj.project_id.clone());
                        hit
                    }),
            );
        }
        let Some(mut sub) = merge_source_hits_after_recall(
            &mut source_hits,
            project_source_hits,
            proj_vault.recall(&proj_req),
        ) else {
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

    source_hits.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.project_id.cmp(&b.project_id))
            .then_with(|| a.rel_path.cmp(&b.rel_path))
            .then_with(|| a.line_start.cmp(&b.line_start))
            .then_with(|| a.line_end.cmp(&b.line_end))
    });
    source_hits.truncate(crate::MAX_SEMANTIC_TOP_K);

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
        source_hits,
        vault_hints,
    })
}

struct ProjectContext {
    home: PathBuf,
    scope: String,
    response_pid: String,
    standalone: bool,
}

fn execute_single_vault_tool(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    effective_channel: &str,
    project_context: Option<ProjectContext>,
    precomputed_semantic: Option<&crate::PrecomputedSemanticRecall>,
    explicit_semantic_ks_home: Option<&Path>,
) -> Result<Value> {
    // A partially edited config blocks synchronization. Only read tools can
    // use the existing graph, and a concurrent format upgrade still wins.
    match vault.sync_all() {
        Err(crate::KeystaveError::UnreadableProjectConfig)
            if !is_write_tool(tool_name) && vault.live_project_format()?.config_unreadable => {}
        result => {
            result?;
        }
    }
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
            let source_hits = if let Some(pre) = precomputed_semantic {
                pre.source_hits_for_root(vault.root())
                    .map_or_else(Vec::new, |hits| hits.to_vec())
            } else if effective_channel == "agent" {
                // The built-in assistant may be running under WorkbenchController's mutex.
                // Tauri attaches source hits from its lock-free prefetch after the tool returns.
                Vec::new()
            } else if let Some(sem_home) = explicit_semantic_ks_home
                .map(Path::to_path_buf)
                .or_else(|| resolve_trusted_semantic_ks_home(vault.root()))
            {
                source_hits_for_recall(vault.root(), &sem_home, &req)
            } else {
                Vec::new()
            };
            res.source_hits = source_hits;
            if let Some(context) = project_context {
                let queried_pid = context.response_pid;
                res.project_id = Some(queried_pid.clone());
                res.searched_projects = vec![queried_pid.clone()];
                for hit in &mut res.source_hits {
                    hit.project_id = Some(queried_pid.clone());
                }
            }
            Ok(serde_json::to_value(res)?)
        }
        "keystave_upsert" => {
            let selected = args
                .get("selected_source")
                .cloned()
                .map(serde_json::from_value::<crate::vault::SourceSelection>)
                .transpose()?;
            let req: UpsertCaseRequest = serde_json::from_value(args)?;
            // The assistant may ask Core to allocate a mainline id. External
            // MCP upserts still require stable ids so retries remain idempotent.
            if effective_channel != "agent"
                && matches!(req.branch_id.trim(), "" | "main")
                && req.nodes.iter().any(|node| node.id.is_empty())
            {
                anyhow::bail!("keystave_upsert requires a non-empty node id");
            }
            let res = vault.upsert_tool(&req, effective_channel, selected.as_ref())?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_invalidate" => {
            // The desktop supplies the sandbox identity outside the model schema.
            // External MCP calls retain their existing request and write semantics.
            let generation_id = args
                .get("generation_id")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let req: InvalidateRequest = serde_json::from_value(args)?;
            let expected = if effective_channel == "agent"
                && !req.branch_id.is_empty()
                && req.branch_id != "main"
            {
                Some(generation_id.as_deref().ok_or_else(|| {
                    anyhow::anyhow!("Missing sandbox generation for invalidation")
                })?)
            } else {
                None
            };
            let res = vault.invalidate_from_tool(&req, effective_channel, expected)?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_branch_what_if" => {
            let req: BranchWhatIfRequest = serde_json::from_value(args)?;
            let res = vault.branch_what_if_from_tool(&req, effective_channel)?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_undo" => {
            let mutation_id = args
                .get("mutation_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| anyhow::anyhow!("keystave_undo requires a non-empty mutation_id"))?;
            let res = vault.undo_from_tool(mutation_id, "main")?;
            Ok(serde_json::to_value(res)?)
        }
        "keystave_overview" => {
            let include_findings = args
                .get("include_findings")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut res = vault.overview_with_findings(include_findings)?;
            if let Some(context) = project_context {
                res.available_projects = vault.mcp_overview_projects(
                    &context.home,
                    &context.scope,
                    context.standalone,
                    &res,
                );
                res.mcp_project_scope = Some(context.scope);
                res.active_project_id = Some(context.response_pid);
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
                .map(|n| usize::try_from(n).unwrap_or(usize::MAX))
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
            let (clean_rel, content, truncated) = vault.read_document(path, 0)?;
            let mut result = json!({
                "path": clean_rel,
                "truncated": truncated,
            });
            result["content"] = Value::String(content);
            Ok(result)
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
    dispatch_tool_call_with_channel_and_semantic(
        McpMount::direct(vault),
        tool_name,
        args,
        channel,
        None,
        None,
        None,
    )
}

/// Dispatches an MCP tool call with an explicit trusted `ks_home` for semantic recall and its
/// project registry (useful for parallel tests that isolate global `plugins.json` / secrets
/// without mutating process-global `KEYSTAVE_HOME`).
pub fn dispatch_tool_call_with_semantic_home(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    channel: &str,
    semantic_ks_home: Option<&Path>,
) -> Result<Value> {
    dispatch_tool_call_with_channel_and_semantic(
        McpMount::direct(vault),
        tool_name,
        args,
        channel,
        None,
        semantic_ks_home,
        None,
    )
}

/// A pin restricts where a call may go. Never reinterpret a copied reference
/// for a different project, even when the two projects have identical IDs
/// for their cases and nodes. HTTP prefetch runs the same check as dispatch.
pub(crate) fn pinned_mcp_target(ks_home: &Path, scope: &str, args: &Value) -> Result<PathBuf> {
    let conflicts = |id: &Value| id.as_str().map(str::trim) != Some(scope);
    if args.get("project_id").is_some_and(conflicts)
        || args
            .get("project_ids")
            .is_some_and(|ids| ids.as_array().is_none_or(|ids| ids.iter().any(conflicts)))
        || args
            .get("cross_project")
            .is_some_and(|flag| flag.as_bool() != Some(false))
    {
        anyhow::bail!("Requested project conflicts with the pinned MCP scope. Check the project in Keystave and copy the selection again.");
    }
    // A missing pin must not resolve through the current vault's metadata or
    // the legacy `default` alias.
    crate::projects::verified_target(ks_home, scope, None)
        .ok_or_else(|| anyhow::anyhow!("The project pinned by the MCP scope is unavailable."))
}

/// Resolve without selecting the project. Declining a prompt must not change
/// the shared active project, and a name alone can survive a relocation.
#[derive(PartialEq, Eq)]
struct WriteTarget {
    id: String,
    root: PathBuf,
}

impl WriteTarget {
    fn mounted(vault: &Vault) -> Result<Self> {
        Ok(Self {
            id: resolve_vault_project_id_from_root(vault.root()),
            root: fs::canonicalize(vault.root())?,
        })
    }

    fn for_confirmation(mount: &McpMount<'_>, mounted: bool, args: &Value) -> Result<Self> {
        if mounted {
            return Self::mounted(mount.vault);
        }
        let home = mount.home();
        let (scope, active, _, _) = try_read_mcp_tray_config_in_home(&home)?;
        Self::resolve(mount, &home, &scope, active.as_deref(), args)
    }

    fn resolve(
        mount: &McpMount<'_>,
        home: &Path,
        scope: &str,
        active: Option<&str>,
        args: &Value,
    ) -> Result<Self> {
        if scope != "all" {
            return Ok(Self {
                id: scope.to_owned(),
                root: fs::canonicalize(pinned_mcp_target(home, scope, args)?)?,
            });
        }
        let requested = args.get("project_id").filter(|v| !v.is_null());
        let explicit = requested.and_then(Value::as_str).map(str::trim);
        if args
            .get("cross_project")
            .is_some_and(|v| v.as_bool() != Some(false))
            || args
                .get("project_ids")
                .is_some_and(|v| v.as_array().is_none_or(|ids| !ids.is_empty()))
            || (requested.is_some() && matches!(explicit, None | Some("" | "all" | "*")))
        {
            anyhow::bail!("MCP writes require one unambiguous project.");
        }
        let standalone = mount.standalone(home).then_some(mount.vault.root());
        let id = match (explicit, active, standalone) {
            (Some(id), _, _) => sanitize_project_slug(id, ""),
            (None, Some(id), _) => id.to_owned(),
            (None, None, Some(root)) => resolve_vault_project_id_from_root(root),
            (None, None, None) => {
                anyhow::bail!("No active project. Select a registered project in Keystave.")
            }
        };
        let root = crate::projects::verified_target(home, &id, standalone).ok_or_else(|| {
            anyhow::anyhow!("MCP project `{id}` is unavailable. Select the project again.")
        })?;
        Ok(Self {
            id,
            root: fs::canonicalize(root)?,
        })
    }
}

fn finish_project_switch(
    home: &Path,
    previous: Option<&str>,
    target: &str,
    root: &Path,
) -> Result<()> {
    // A desktop selection or relocation made while the tool waited for a
    // project lock takes precedence over this older request.
    crate::projects::select_after_tool(home, previous, target, root)
}

fn dispatch_tool_call_with_channel_and_semantic(
    mount: McpMount<'_>,
    tool_name: &str,
    args: Value,
    channel: &str,
    precomputed_semantic: Option<&crate::PrecomputedSemanticRecall>,
    explicit_semantic_ks_home: Option<&Path>,
    approved: Option<&WriteTarget>,
) -> Result<Value> {
    let vault = &*mount.vault;
    let effective_channel = if channel.trim().is_empty() {
        "mcp"
    } else {
        channel.trim()
    };

    // Built-in assistant runs strictly against the active project's Vault passed by the host.
    if effective_channel == "agent" {
        return execute_single_vault_tool(
            mount.vault,
            tool_name,
            args,
            effective_channel,
            None,
            None,
            None,
        );
    }

    let ks_home = explicit_semantic_ks_home
        .map(Path::to_path_buf)
        .unwrap_or_else(|| mount.home());
    let standalone = mount.standalone(&ks_home);
    // Workspace reads cannot resurrect a removed registration by naming
    // its old ID. Direct library calls can still read the supplied vault.
    let direct_root = standalone.then_some(vault.root());
    let read_target = |id: &str| {
        if direct_root.is_some() {
            resolve_project_root_in_home(&ks_home, id, direct_root)
                .filter(|root| is_initialized_vault_dir(root))
        } else {
            crate::projects::resolve_registered_project(&ks_home, id)
        }
    };
    let (mcp_project_scope, persisted_active_pid, _, _) =
        try_read_mcp_tray_config_in_home(&ks_home)?;
    let current_active_pid = if mcp_project_scope != "all" {
        mcp_project_scope.clone()
    } else {
        persisted_active_pid
            .clone()
            .or_else(|| {
                mount
                    .workspace
                    .is_none()
                    .then(|| resolve_vault_project_id_from_root(vault.root()))
            })
            .unwrap_or_default()
    };

    let cross = if tool_name == "keystave_recall" && mcp_project_scope == "all" {
        cross_project_ids(&args)
    } else {
        None
    };
    if let Some(arg_project_ids) = cross {
        let mut req: RecallRequest = serde_json::from_value(args)?;
        if effective_channel != "agent" {
            req.external_seeds.clear();
        }
        let res = recall_across_projects(
            &ks_home,
            direct_root,
            &req,
            &arg_project_ids,
            precomputed_semantic,
            explicit_semantic_ks_home,
        )?;
        return Ok(serde_json::to_value(res)?);
    }

    // A long-lived stdio process may outlive its original project directory.
    // Resolve writes at execution time, including after confirmation.
    let named = named_project_id(&args);
    let one_off = mcp_project_scope != "all"
        || args.get("switch_project").and_then(Value::as_bool) == Some(false);
    let switch = !standalone && !one_off && named.is_some();
    let (target_pid, target_root) = if is_write_tool(tool_name) {
        let target = WriteTarget::resolve(
            &mount,
            &ks_home,
            &mcp_project_scope,
            persisted_active_pid.as_deref(),
            &args,
        )?;
        if approved.is_some_and(|previous| previous != &target) {
            anyhow::bail!(PROJECT_CHANGED);
        }
        (target.id, target.root)
    } else if mcp_project_scope != "all" {
        let root = pinned_mcp_target(&ks_home, &mcp_project_scope, &args)?;
        (mcp_project_scope.clone(), root)
    } else if let Some(req_pid) = named {
        let clean_pid = sanitize_project_slug(req_pid, "");
        let root = read_target(&clean_pid)
            .ok_or_else(|| unknown_project(&ks_home, direct_root, req_pid))?;
        let resolved_pid = resolve_vault_project_id_from_root(&root);
        (resolved_pid, root)
    } else {
        let root = read_target(&current_active_pid).ok_or_else(|| {
            anyhow::anyhow!(
                "The active MCP project is unavailable. Select a registered project in Keystave."
            )
        })?;
        (current_active_pid.clone(), root)
    };

    let canon_target = fs::canonicalize(&target_root).unwrap_or_else(|_| target_root.clone());
    let canon_current =
        fs::canonicalize(vault.root()).unwrap_or_else(|_| vault.root().to_path_buf());

    // A one-off recall belongs to the queried project even when the active
    // project reported by overview stays unchanged (`switch_project: false`).
    let response_pid = if switch || tool_name == "keystave_recall" {
        target_pid.clone()
    } else {
        current_active_pid
    };
    let project_context = Some(ProjectContext {
        home: ks_home.clone(),
        scope: mcp_project_scope,
        response_pid,
        standalone,
    });
    let vault = mount.vault;

    // Keep the current mount and default intact until both opening and
    // executing succeed. A failed switch must not redirect the next call.
    let mut candidate = if canon_current != canon_target {
        if !is_initialized_vault_dir(&target_root) {
            anyhow::bail!("The requested MCP project is unavailable.");
        }
        Some(Vault::open(&target_root)?)
    } else {
        // Stdio has no workbench poll. Only refresh after resolving the
        // target, so a removed or unrelated mount is never re-indexed.
        if mount.stdio {
            if let Some(projection) = vault.read_only_after_upgrade()? {
                *vault = projection;
            }
        }
        None
    };

    let result = execute_single_vault_tool(
        candidate.as_mut().unwrap_or(vault),
        tool_name,
        args,
        effective_channel,
        project_context,
        precomputed_semantic,
        explicit_semantic_ks_home,
    )?;
    if switch {
        if let Err(error) = finish_project_switch(
            &ks_home,
            persisted_active_pid.as_deref(),
            &target_pid,
            &canon_target,
        ) {
            // A committed write still needs its receipt, even if the user's
            // later selection prevents us from switching to the destination.
            return if is_write_tool(tool_name) {
                Ok(result)
            } else {
                Err(error)
            };
        }
    }
    if let Some(next) = candidate.filter(|_| !one_off) {
        *vault = next;
    }
    Ok(result)
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "keystave_recall",
            "title": "Recall vault context",
            "description": "Call before acting on a task that touches what the vault records (a design change, a choice between options, a recurring failure, an earlier decision). Returns ranked matching nodes with their causal neighbours, @entity trajectories and principles, each with its status (active, stale, falsified): follow the principles and do not retry falsified approaches. Projects with `ext.semantic-recall.indexSources` enabled also return independent `source_hits` with logical paths and one-based line ranges. Pass 2-4 concise bilingual or synonym keywords in `queries` when notes may use different wording or language; if `nodes` is empty, inspect `vault_hints` (`cases`, `top_entities`, `available_tags`) and pivot with `case_ids` or `entities`. Recalls one project, or several with project_id: 'all', cross_project: true or project_ids: [...].",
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
                    "branch_id": { "type": "string", "default": "main", "description": "One branch per call. For a shared selection, use each supplied branch_id separately. The desktop branch is not inherited." },
                    "as_of_time": { "type": "string", "description": "Optional ISO-8601 timestamp for historical recall. Defaults to latest, independent of the desktop timeline." },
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
            "name": "keystave_undo",
            "title": "Undo a recorded mutation",
            "annotations": { "readOnlyHint": false, "destructiveHint": true, "idempotentHint": false, "openWorldHint": false },
            "description": "Call only when the user explicitly asks to revert a specific recorded mutation. Pass the mutation_id from keystave_overview.recent_mutations. Restores the exact previous file bytes only when no later write changed the affected files; a conflict or already-undone mutation is refused without modifying the vault.",
            "inputSchema": {
                "type": "object",
                "required": ["mutation_id"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to undo without switching)" },
                    "mutation_id": { "type": "string", "description": "Exact mutation ID from keystave_overview.recent_mutations. Required to avoid implicitly undoing an unrelated latest write." }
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
                    "limit": { "type": "integer", "minimum": 0, "default": 50, "description": "Maximum number of matching notes to return. Use 0 for all matches." }
                }
            }
        },
        {
            "name": "keystave_read_document",
            "title": "Read a vault document",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "description": "Call when you need the full text of a source note, case, or principle in the project. Reads a Markdown or text document by logical rel_path (`sources/<subpath>`, `cases/<slug>.md`, or `principles/<slug>.md`).",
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
    fn completing_a_switch_preserves_a_later_selection_or_pin() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().join("profile");
        let root = tmp.path().join("target");
        Vault::init(&root).unwrap();
        let id = crate::register_project_in_home(&home, &root)
            .unwrap()
            .project_id;
        let root = fs::canonicalize(root).unwrap();
        for (scope, active) in [("all", "newer"), ("pinned", "previous")] {
            crate::write_mcp_tray_config_in_home(&home, scope, Some(active), "none", false)
                .unwrap();
            let tray = home.join("tray-config.json");
            let before = fs::read(&tray).unwrap();
            assert!(finish_project_switch(&home, Some("previous"), &id, &root).is_err());
            assert_eq!(fs::read(&tray).unwrap(), before);
        }
    }

    #[test]
    fn semantic_home_is_isolated_from_ephemeral_and_project_folders() {
        use std::ffi::OsStr;
        #[cfg(windows)]
        let abs_bob = r"C:\Users\bob";
        #[cfg(not(windows))]
        let abs_bob = "/Users/bob";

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

    #[test]
    fn source_hits_are_not_merged_when_project_recall_fails() {
        let mut source_hits = vec![SourceRecallHit {
            project_id: Some("healthy".to_string()),
            rel_path: "sources/healthy.md".to_string(),
            line_start: 1,
            line_end: 2,
            score: 0.9,
        }];
        let failed_project_hits = vec![SourceRecallHit {
            project_id: Some("broken".to_string()),
            rel_path: "sources/broken.md".to_string(),
            line_start: 1,
            line_end: 2,
            score: 0.99,
        }];

        let recalled = merge_source_hits_after_recall::<(), anyhow::Error>(
            &mut source_hits,
            failed_project_hits,
            Err(anyhow::anyhow!("simulated project recall failure")),
        );

        assert!(recalled.is_none());
        assert_eq!(source_hits.len(), 1);
        assert_eq!(source_hits[0].project_id.as_deref(), Some("healthy"));
    }
}
