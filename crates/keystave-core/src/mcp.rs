//! Keystave's MCP server: one dispatcher for `ks mcp` (stdio), the desktop host's `--mcp`
//! (stdio) and `POST /api/mcp` (HTTP, through `dispatch_builtin_mcp_rpc`).
//!
//! It speaks MCP 2026-07-28 only: every request is stateless and carries its protocol version and
//! client capabilities in `_meta`; there is no `initialize` handshake (a client that sends one is
//! told which version to use). Writes pass the `[mcp] permission` gate (`mcp_confirm.rs`).

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::mcp_confirm::{
    confirm_elicitation, elicitation_approved, is_write_tool, sign_request_state,
    verify_request_state, McpPermission, CONFIRM_INPUT_KEY,
};
use crate::{
    BranchWhatIfRequest, InvalidateRequest, ProjectSummary, RecallRequest, RecallResponse,
    UpsertCaseRequest, Vault,
};

pub const MCP_PROTOCOL_VERSION: &str = "2026-07-28";
const META_PROTOCOL_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";
const UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
const MISSING_CLIENT_CAPABILITY: i64 = -32021;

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

/// `[mcp] permission` of the workspace's primary root config (`allow_writes` when unset or unknown).
pub fn mcp_permission_of(vault: &Vault) -> McpPermission {
    let primary_root = resolve_workspace_primary_root(vault.root());
    McpPermission::parse(Vault::read_mcp_permission_from_root(&primary_root))
        .unwrap_or(McpPermission::AllowWrites)
}

/// Runs the Keystave Headless MCP Server over `stdio` (JSON-RPC 2.0 line-delimited).
pub fn run_mcp_stdio(vault_root: &Path) -> Result<()> {
    let primary_root = resolve_workspace_primary_root(vault_root);
    let mut vault = if primary_root.join(".keystave").exists() {
        Vault::open(&primary_root)?
    } else {
        Vault::init(&primary_root)?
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
            "instructions": crate::agent_rules::mcp_server_instructions()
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

pub fn sanitize_project_slug(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = clean.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Resolves the top-level workspace primary root given either the primary root itself or a
/// secondary project directory at `<primary_root>/.keystave/projects/<project_id>`.
pub fn resolve_workspace_primary_root(vault_root: &Path) -> PathBuf {
    if let Some(projects_dir) = vault_root.parent() {
        if projects_dir.file_name().and_then(|s| s.to_str()) == Some("projects") {
            if let Some(ks_dir) = projects_dir.parent() {
                if ks_dir.file_name().and_then(|s| s.to_str()) == Some(".keystave") {
                    if let Some(primary) = ks_dir.parent() {
                        if primary.join(".keystave").is_dir() {
                            return primary.to_path_buf();
                        }
                    }
                }
            }
        }
    }
    vault_root.to_path_buf()
}

fn default_workspace_pointer_file() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("KEYSTAVE_WORKSPACE_POINTER_FILE") {
        let p = PathBuf::from(custom);
        if !p.as_os_str().is_empty() {
            return Some(p);
        }
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(PathBuf::from(home).join(".keystave").join("workspace_path"))
}

/// Records the active top-level workspace root so `ks mcp` (without `--vault`) can connect to it
/// automatically from any working directory.
pub fn record_default_workspace_vault_path(vault_root: &Path) {
    let primary_root = resolve_workspace_primary_root(vault_root);
    let canon = fs::canonicalize(&primary_root).unwrap_or(primary_root);
    if std::env::var_os("KEYSTAVE_WORKSPACE_POINTER_FILE").is_none() {
        let temp_dir = std::env::temp_dir();
        let canon_temp = fs::canonicalize(&temp_dir).unwrap_or_else(|_| temp_dir.clone());
        let canon_str = canon.to_string_lossy();
        if canon.starts_with(&temp_dir)
            || canon.starts_with(&canon_temp)
            || canon_str.contains("/var/folders/")
            || canon_str.starts_with("/tmp/")
            || canon_str.starts_with("/private/tmp/")
        {
            return;
        }
    }
    let Some(pointer_file) = default_workspace_pointer_file() else {
        return;
    };
    if let Some(parent) = pointer_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(pointer_file, format!("{}\n", canon.display()));
}

/// Returns whether `dir` is an initialized Keystave vault root, rather than a bare `~/.keystave`
/// home directory that only stores `workspace_path` or `vault/`.
pub fn is_initialized_vault_dir(dir: &Path) -> bool {
    let ks = dir.join(".keystave");
    ks.is_dir()
        && (ks.join("config.toml").is_file()
            || ks.join("graph.sqlite").is_file()
            || ks.join("project.json").is_file()
            || ks.join("modes").is_dir()
            || dir.join("cases").is_dir())
}

/// Resolves the workspace root when `--vault` is omitted (`ks mcp`).
pub fn resolve_default_workspace_vault_path(explicit_vault: Option<&Path>) -> PathBuf {
    if let Some(v) = explicit_vault.filter(|p| !p.as_os_str().is_empty()) {
        return v.to_path_buf();
    }
    if let Some(env_vault) = std::env::var_os("KEYSTAVE_VAULT") {
        let p = PathBuf::from(env_vault);
        if !p.as_os_str().is_empty() {
            return p;
        }
    }
    if is_initialized_vault_dir(Path::new(".")) {
        return PathBuf::from(".");
    }
    if let Some(pointer_file) = default_workspace_pointer_file() {
        if let Ok(raw) = fs::read_to_string(pointer_file) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let candidate = PathBuf::from(trimmed);
                if is_initialized_vault_dir(&candidate) {
                    return candidate;
                }
            }
        }
    }
    if is_initialized_vault_dir(Path::new("./demo-vault")) {
        return PathBuf::from("./demo-vault");
    }
    PathBuf::from(".")
}

pub fn read_project_summary(
    project_root: &Path,
    default_id: &str,
    default_name: &str,
) -> ProjectSummary {
    let meta_path = project_root.join(".keystave").join("project.json");
    let (project_id, name, mode, description) = if let Ok(raw) = fs::read_to_string(&meta_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            (
                val.get("project_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(default_id)
                    .to_string(),
                val.get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(default_name)
                    .to_string(),
                val.get("mode")
                    .and_then(|v| v.as_str())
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
            "双时态结构化案卷与跨文档因果网络".to_string(),
        )
    };

    let (case_count, node_count, edge_count) = if let Ok(v) = Vault::open(project_root) {
        if let Ok(ov) = v.overview() {
            (
                ov.total_cases,
                ov.active_nodes + ov.falsified_nodes + ov.stale_nodes,
                ov.total_edges,
            )
        } else {
            (1, 0, 0)
        }
    } else {
        (1, 0, 0)
    };

    ProjectSummary {
        project_id,
        name,
        mode,
        description,
        case_count,
        node_count,
        edge_count,
    }
}

pub fn list_workspace_projects(primary_root: &Path) -> Vec<ProjectSummary> {
    let mut list = Vec::new();
    list.push(read_project_summary(
        primary_root,
        "proj-2025-venture",
        "2025 商业尽调与风控复盘",
    ));

    let sub_dir = primary_root.join(".keystave").join("projects");
    if let Ok(rd) = fs::read_dir(&sub_dir) {
        let mut dirs: Vec<_> = rd
            .filter_map(|e| e.ok().map(|d| d.path()))
            .filter(|p| p.is_dir() && p.join(".keystave").exists())
            .collect();
        dirs.sort();
        for d in dirs {
            let folder_name = d
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("project")
                .to_string();
            list.push(read_project_summary(&d, &folder_name, &folder_name));
        }
    }
    list
}

pub fn resolve_project_vault_root(primary_root: &Path, project_id: &str) -> PathBuf {
    let clean_id = sanitize_project_slug(project_id, "proj-2025-venture");
    if clean_id == "proj-2025-venture" || clean_id == "default" {
        primary_root.to_path_buf()
    } else {
        primary_root
            .join(".keystave")
            .join("projects")
            .join(&clean_id)
    }
}

pub fn resolve_vault_project_id(primary_root: &Path, vault_root: &Path) -> String {
    let canon_primary =
        fs::canonicalize(primary_root).unwrap_or_else(|_| primary_root.to_path_buf());
    let canon_vault = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    if canon_primary == canon_vault {
        return "proj-2025-venture".to_string();
    }
    vault_root
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| sanitize_project_slug(s, "proj-2025-venture"))
        .unwrap_or_else(|| "proj-2025-venture".to_string())
}

pub fn read_workspace_mcp_tray_config(
    primary_root: &Path,
) -> (String, Option<String>, String, bool) {
    let cfg_path = primary_root.join(".keystave").join("tray-config.json");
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

pub fn write_workspace_mcp_tray_config(
    primary_root: &Path,
    mcp_project_scope: &str,
    active_project_id: Option<&str>,
    tray_icon_status_mode: &str,
    tray_menu_show_status: bool,
) -> Result<()> {
    let ks_dir = primary_root.join(".keystave");
    fs::create_dir_all(&ks_dir)?;
    let (_, prev_active, _, _) = read_workspace_mcp_tray_config(primary_root);
    let effective_active = active_project_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(String::from)
        .or(prev_active)
        .unwrap_or_else(|| "proj-2025-venture".to_string());
    let payload = json!({
        "mcp_project_scope": mcp_project_scope,
        "active_project_id": effective_active,
        "tray_icon_status_mode": tray_icon_status_mode,
        "tray_menu_show_status": tray_menu_show_status,
    });
    fs::write(
        ks_dir.join("tray-config.json"),
        serde_json::to_string_pretty(&payload)?,
    )?;
    Ok(())
}

pub fn update_workspace_active_project_id(
    primary_root: &Path,
    active_project_id: &str,
) -> Result<()> {
    let (scope, _, icon_mode, menu_status) = read_workspace_mcp_tray_config(primary_root);
    write_workspace_mcp_tray_config(
        primary_root,
        &scope,
        Some(active_project_id),
        &icon_mode,
        menu_status,
    )
}

fn recall_across_projects(
    primary_root: &Path,
    req: &RecallRequest,
    requested_project_ids: &[String],
) -> Result<RecallResponse> {
    let all_projects = list_workspace_projects(primary_root);
    let filter_all = requested_project_ids.is_empty()
        || requested_project_ids.iter().any(|p| p == "all" || p == "*");
    let target_projects: Vec<ProjectSummary> = if filter_all {
        all_projects
    } else {
        let mut selected = Vec::new();
        for req_pid in requested_project_ids {
            let clean = sanitize_project_slug(req_pid, "proj-2025-venture");
            if let Some(found) = all_projects
                .iter()
                .find(|p| p.project_id == *req_pid || p.project_id == clean)
            {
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

    for proj in target_projects {
        let proj_root = resolve_project_vault_root(primary_root, &proj.project_id);
        let Ok(mut proj_vault) = Vault::open(&proj_root) else {
            continue;
        };
        let _ = proj_vault.sync_all();
        let Ok(mut sub) = proj_vault.recall(req) else {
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

    Ok(RecallResponse {
        project_id: Some("all".to_string()),
        searched_projects,
        matched_principles,
        entity_trajectories,
        nodes,
        edges,
        related_cases,
    })
}

fn execute_single_vault_tool(
    vault: &mut Vault,
    tool_name: &str,
    args: Value,
    effective_channel: &str,
    project_context: Option<(String, String, Vec<ProjectSummary>)>,
) -> Result<Value> {
    vault.sync_all()?;
    match tool_name {
        "keystave_recall" => {
            let req: RecallRequest = serde_json::from_value(args)?;
            let mut res = vault.recall(&req)?;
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
            let mut res = vault.overview()?;
            if let Some((scope, active_pid, available_projects)) = project_context {
                res.mcp_project_scope = Some(scope);
                res.active_project_id = Some(active_pid);
                res.available_projects = available_projects;
            }
            Ok(serde_json::to_value(res)?)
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
    let effective_channel = if channel.trim().is_empty() {
        "mcp"
    } else {
        channel.trim()
    };

    // Built-in assistant runs strictly against the active project's Vault passed by the host.
    if effective_channel == "agent" {
        return execute_single_vault_tool(vault, tool_name, args, effective_channel, None);
    }

    let primary_root = resolve_workspace_primary_root(vault.root());
    let (mcp_project_scope, persisted_active_pid, _, _) =
        read_workspace_mcp_tray_config(&primary_root);
    let mut current_active_pid = if mcp_project_scope != "all" {
        mcp_project_scope.clone()
    } else if let Some(pid) = persisted_active_pid.filter(|pid| {
        resolve_project_vault_root(&primary_root, pid)
            .join(".keystave")
            .exists()
    }) {
        pid
    } else {
        resolve_vault_project_id(&primary_root, vault.root())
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
        let req: RecallRequest = serde_json::from_value(args)?;
        let res = recall_across_projects(&primary_root, &req, &arg_project_ids)?;
        return Ok(serde_json::to_value(res)?);
    }

    let target_pid = if mcp_project_scope != "all" {
        mcp_project_scope.clone()
    } else if let Some(req_pid) = arg_project_id
        .as_deref()
        .filter(|p| *p != "all" && *p != "*")
    {
        let clean_pid = sanitize_project_slug(req_pid, "proj-2025-venture");
        let candidate_root = resolve_project_vault_root(&primary_root, &clean_pid);
        if !candidate_root.join(".keystave").exists() {
            let available: Vec<String> = list_workspace_projects(&primary_root)
                .into_iter()
                .map(|p| p.project_id)
                .collect();
            anyhow::bail!(
                "Unknown project_id `{req_pid}`. Available projects: {}",
                available.join(", ")
            );
        }
        if arg_switch_project != Some(false) {
            let _ = update_workspace_active_project_id(&primary_root, &clean_pid);
            current_active_pid = clean_pid.clone();
        }
        clean_pid
    } else {
        current_active_pid.clone()
    };

    let target_root = resolve_project_vault_root(&primary_root, &target_pid);
    let canon_target = fs::canonicalize(&target_root).unwrap_or_else(|_| target_root.clone());
    let canon_current =
        fs::canonicalize(vault.root()).unwrap_or_else(|_| vault.root().to_path_buf());

    let visible_projects = if tool_name == "keystave_overview" {
        let all_projects = list_workspace_projects(&primary_root);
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

    if canon_current != canon_target && target_root.join(".keystave").exists() {
        if arg_switch_project == Some(false) {
            let mut temp_vault = Vault::open(&target_root)?;
            return execute_single_vault_tool(
                &mut temp_vault,
                tool_name,
                args,
                effective_channel,
                project_context,
            );
        }
        *vault = Vault::open(&target_root)?;
    }

    execute_single_vault_tool(vault, tool_name, args, effective_channel, project_context)
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "keystave_recall",
            "title": "Recall vault context",
            "description": "Call before acting on a task that touches what the vault records (a design change, a choice between options, a recurring failure, an earlier decision). Returns the matching nodes with their causal neighbours, @entity trajectories and principles, each with its status (active, stale, falsified): follow the principles and do not retry falsified approaches. Recalls one project, or several with project_id: 'all', cross_project: true or project_ids: [...].",
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project; pass 'all' or '*' to recall across all projects)" },
                    "project_ids": { "type": "array", "items": { "type": "string" }, "description": "Optional list of project IDs to recall across multiple projects simultaneously when MCP project scope is 'all'" },
                    "cross_project": { "type": "boolean", "default": false, "description": "Set true to search across all projects in the workspace simultaneously when MCP project scope is 'all'" },
                    "switch_project": { "type": "boolean", "description": "When a specific project_id is provided, whether to also switch the active default project to it (defaults to true; set false for a one-off read without switching)" },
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
            "description": "Call when the user settles a decision or a root cause is confirmed, to record the conclusion with the nodes it rests on. Writes bi-temporal nodes (@time, @entity, polarized causal edges, @source citations) into cases/<case_id>.md and syncs SQLite in <5ms. An existing id is rewritten whole, so list its edges (a rewrite that would drop them is refused). With a what-if/* branch_id the nodes become sandbox steps in SQLite and no Markdown changes. Recorded in the mutation log (undoable).",
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "required": ["case_id", "nodes"],
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID when MCP project scope is 'all' (defaults to active or pinned project)" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to write without switching)" },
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
            "description": "Call when the user weighs two or more options, to explore one without changing the Markdown. Creates an isolated what-if/<slug> counterfactual branch in SQLite from a pivot node.",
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
            "description": "Call when you do not yet know what the vault holds. Returns the overview: available projects (when scope is 'all'), active_project_id, mcp_project_scope, cases, tracks, top @entities, active/falsified/stale node counts, and recent mutations. Pass project_id (and optional switch_project) to inspect or switch the active project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string", "description": "Optional target project ID to inspect or switch to when MCP project scope is 'all'" },
                    "switch_project": { "type": "boolean", "description": "When project_id is provided, whether to switch the workspace's active default project to it (defaults to true; set false to inspect without switching)" }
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
        fs::create_dir_all(&home_ks).expect("mkdir .keystave");
        fs::write(home_ks.join("workspace_path"), "/tmp/elsewhere\n").expect("pointer");
        assert!(
            !is_initialized_vault_dir(tmp.path()),
            "a home directory holding only .keystave/workspace_path is not a vault"
        );

        let default_vault = home_ks.join("vault");
        Vault::init(&default_vault).expect("init ~/.keystave/vault");
        assert!(is_initialized_vault_dir(&default_vault));
        assert!(
            !is_initialized_vault_dir(tmp.path()),
            "initializing ~/.keystave/vault still leaves ~ itself not a vault"
        );
    }
}
