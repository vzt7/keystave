use std::fs;
use std::path::Path;

use anyhow::{bail, Context, Result};
use keystave_core::agent_rules::{
    render_agent_rules, upsert_agent_rules, RulesFormat, RULES_BEGIN_MARKER,
};
use keystave_core::{
    dispatch_tool_call_with_channel, handle_rpc_value_with_options, is_initialized_vault_dir,
    mcp_tool_definitions, read_registered_projects_in_home, resolve_vault_project_id_from_root,
    write_mcp_tray_config_in_home, JsonRpcError, JsonRpcResponse, McpCallOptions, McpPermission,
    Vault, MCP_PROTOCOL_VERSION,
};
use serde_json::{json, Value};

use super::helpers::{default_active_file, normalize_rel_path_slashes, same_path};
use super::types::{
    AgentToolOutcome, BuiltinMcpDispatchResult, WorkbenchRevisions, AGENT_CHANNEL,
    AGENT_DIFF_PREVIEW_CHARS, AGENT_READ_LIMIT_BYTES,
};
use super::WorkbenchController;

impl WorkbenchController {
    /// The built-in assistant's tools, always against the active project and attributed to
    /// [`AGENT_CHANNEL`]: the `keystave-core` tools external agents call over MCP
    /// (`keystave_recall`, `keystave_overview`, `keystave_upsert`, `keystave_invalidate`) plus
    /// `keystave_read_document` and `keystave_edit_document` (exact-text replacement).
    pub fn agent_tool_call(&mut self, tool: &str, args: Value) -> Result<AgentToolOutcome> {
        let on_what_if = self.active_branch_id != "main" && !self.active_branch_id.is_empty();
        let active_branch = self.active_branch_id.clone();
        let show_overlay = self.show_what_if_overlay;
        let is_write_tool = matches!(
            tool,
            "keystave_invalidate" | "keystave_upsert" | "keystave_edit_document"
        );
        let result = match tool {
            "keystave_recall" | "keystave_overview" | "keystave_list_sources" => {
                let vault = self.require_vault_mut()?;
                dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_invalidate" => {
                let mut args = args;
                if let Some(obj) = args.as_object_mut() {
                    obj.insert("branch_id".to_string(), Value::String(active_branch));
                }
                let vault = self.require_vault_mut()?;
                dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_upsert" => {
                let requested_branch = args
                    .get("branch_id")
                    .and_then(Value::as_str)
                    .unwrap_or("main");
                if on_what_if || (requested_branch != "main" && !requested_branch.is_empty()) {
                    bail!("keystave_upsert writes mainline Markdown; on a what-if branch use upsert_what_if_node");
                }
                let vault = self.require_vault_mut()?;
                dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
            }
            "keystave_read_document" => self.agent_read_document(&args)?,
            "keystave_edit_document" => {
                if on_what_if {
                    bail!(
                        "documents are read-only on what-if branch {}; switch to main to edit them",
                        self.active_branch_id
                    );
                }
                self.agent_edit_document(&args)?
            }
            other => bail!("unknown assistant tool: {other}"),
        };
        if is_write_tool {
            let next_scene = self
                .require_vault_mut()?
                .compute_layout(show_overlay, true)?;
            self.current_scene = next_scene;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
        }
        Ok(AgentToolOutcome {
            result,
            snapshot: self.snapshot_state()?,
        })
    }

    /// Variant of [`Self::agent_tool_call`] that omits building the full `WorkbenchHudSnapshot`
    /// when a read-only tool is invoked and the caller's `known_revisions` already match `self.revisions`.
    pub fn agent_tool_call_with_known_revisions(
        &mut self,
        tool: &str,
        args: Value,
        known_revisions: Option<WorkbenchRevisions>,
    ) -> Result<Value> {
        let is_write_tool = matches!(
            tool,
            "keystave_invalidate" | "keystave_upsert" | "keystave_edit_document"
        );
        if !is_write_tool && known_revisions == Some(self.revisions) {
            let result = match tool {
                "keystave_recall" | "keystave_overview" | "keystave_list_sources" => {
                    let vault = self.require_vault_mut()?;
                    dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
                }
                "keystave_read_document" => self.agent_read_document(&args)?,
                other => bail!("unknown assistant tool: {other}"),
            };
            return Ok(json!({
                "snapshot_omitted": true,
                "revisions": self.revisions,
                "result": result,
            }));
        }
        let outcome = self.agent_tool_call(tool, args)?;
        Ok(serde_json::to_value(outcome)?)
    }

    /// Reads a project-relative document (`cases/...`, `sources/...`, `principles/...`,
    /// `what-if/...`) under `vault_root`, truncating safely at `AGENT_READ_LIMIT_BYTES`.
    pub fn read_document_in_root(vault_root: &Path, args: &Value) -> Result<Value> {
        let rel_path = args
            .get("path")
            .and_then(Value::as_str)
            .context("Missing 'path' string")?;
        let clean_rel = normalize_rel_path_slashes(rel_path);
        let abs_path = Vault::resolve_rel_path_in_root(vault_root, &clean_rel)?;
        let text =
            fs::read_to_string(&abs_path).with_context(|| format!("{clean_rel} does not exist"))?;
        let truncated = text.len() > AGENT_READ_LIMIT_BYTES;
        let mut end = text.len().min(AGENT_READ_LIMIT_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        Ok(json!({
            "path": clean_rel,
            "content": &text[..end],
            "truncated": truncated,
            "bytes": text.len(),
        }))
    }

    fn agent_read_document(&self, args: &Value) -> Result<Value> {
        Self::read_document_in_root(self.require_vault()?.root(), args)
    }

    /// Replaces `old_text` (exactly once, or everywhere with `replace_all`) in an existing project
    /// document. The edit is undoable (`mutation_log`) and is rolled back if the result no longer
    /// syncs, so the assistant cannot leave a case file the index cannot read.
    fn agent_edit_document(&mut self, args: &Value) -> Result<Value> {
        let rel_path = args
            .get("path")
            .and_then(Value::as_str)
            .context("Missing 'path' string")?;
        let old_text = args
            .get("old_text")
            .and_then(Value::as_str)
            .context("Missing 'old_text' string")?;
        let new_text = args
            .get("new_text")
            .and_then(Value::as_str)
            .context("Missing 'new_text' string")?;
        let replace_all = args
            .get("replace_all")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let clean_rel = normalize_rel_path_slashes(rel_path);
        if !clean_rel.starts_with("sources/") {
            bail!(
                "keystave_edit_document can only edit free-form notes under sources/* (`{clean_rel}` is a structured document; use keystave_upsert or keystave_invalidate instead)"
            );
        }
        self.ensure_project_writable()?;
        if old_text.is_empty() {
            bail!("old_text is empty; quote the exact text to replace");
        }
        let vault = self.require_vault_mut()?;
        let abs_path = Vault::resolve_rel_path_in_root(vault.root(), &clean_rel)?;
        let previous =
            fs::read_to_string(&abs_path).with_context(|| format!("{clean_rel} does not exist"))?;
        let matches = previous.matches(old_text).count();
        if matches == 0 {
            bail!("old_text was not found in {clean_rel}; read the document and quote it exactly");
        }
        if matches > 1 && !replace_all {
            bail!("old_text matches {matches} places in {clean_rel}; include more surrounding text or set replace_all");
        }
        let updated = if replace_all {
            previous.replace(old_text, new_text)
        } else {
            previous.replacen(old_text, new_text, 1)
        };
        if updated == previous {
            bail!("the edit changes nothing");
        }

        fs::write(&abs_path, updated.as_bytes())?;
        if let Err(err) = vault.sync_file(&abs_path) {
            fs::write(&abs_path, previous.as_bytes())?;
            let _ = vault.sync_file(&abs_path);
            bail!("the edited document no longer parses, so it was restored: {err:#}");
        }
        let case_id = Path::new(&clean_rel)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("doc");
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let mutation_id = format!("mut-agent-{stamp:x}");
        let summary = format!("Assistant edited {clean_rel}");
        vault.db().record_mutation(
            &mutation_id,
            case_id,
            &clean_rel,
            AGENT_CHANNEL,
            &summary,
            &previous,
            &format!("len-{}", updated.len()),
        )?;
        let clip = |text: &str| -> String { text.chars().take(AGENT_DIFF_PREVIEW_CHARS).collect() };
        Ok(json!({
            "path": clean_rel,
            "mutation_id": mutation_id,
            "replacements": if replace_all { matches } else { 1 },
            "old_text": clip(old_text),
            "new_text": clip(new_text),
        }))
    }

    /// Writes or refreshes the marked Keystave external-agent rules block (`<!-- keystave:rules:begin -->`)
    /// inside a whitelisted rules file of the active project (`AGENTS.md`, `CLAUDE.md`, or
    /// `.cursor/rules/keystave.mdc`). User-triggered via UI only; never exposed as an agent tool.
    pub fn write_project_agent_rules(&mut self, target: &str) -> Result<Value> {
        let (rel_path, format) = match target.trim() {
            "agents_md" => ("AGENTS.md", RulesFormat::Markdown),
            "claude_md" => ("CLAUDE.md", RulesFormat::Markdown),
            "cursor_rule" => (".cursor/rules/keystave.mdc", RulesFormat::Cursor),
            other => bail!("Unsupported agent rules target: {other}"),
        };
        let root = self.require_vault()?.root().to_path_buf();
        let project_id = if self.active_project_id.trim().is_empty() {
            resolve_vault_project_id_from_root(&root)
        } else {
            self.active_project_id.clone()
        };
        let abs_path = root.join(rel_path);
        let existed = abs_path.is_file();
        let existing = existed.then(|| fs::read_to_string(&abs_path)).transpose()?;
        let had_rules_before = existing
            .as_deref()
            .is_some_and(|s| s.contains(RULES_BEGIN_MARKER));
        let rendered = render_agent_rules(&project_id, format);
        let next_content = upsert_agent_rules(existing.as_deref(), &rendered)?;
        if let Some(parent) = abs_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let changed = existing.as_deref() != Some(next_content.as_str());
        if changed {
            fs::write(&abs_path, next_content.as_bytes())?;
            self.revisions.files += 1;
            self.revisions.tray += 1;
        }
        let snapshot = self.snapshot_state()?;
        Ok(json!({
            "snapshot": snapshot,
            "result": {
                "target": target.trim(),
                "rel_path": rel_path,
                "project_id": project_id,
                "created": !existed,
                "updated": changed,
                "already_installed": had_rules_before && !changed,
            }
        }))
    }

    /// IPC 20: Dispatches a built-in Headless MCP JSON-RPC 2.0 request directly against the active
    /// or Agent-selected project's Vault while updating System Tray telemetry and scene layout.
    pub fn dispatch_builtin_mcp_rpc(
        &mut self,
        rpc_payload: Value,
        agent_name: Option<String>,
    ) -> Result<BuiltinMcpDispatchResult> {
        let channel = agent_name
            .clone()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "mcp:desktop-headless".to_string());
        let method = rpc_payload
            .get("method")
            .and_then(|v| v.as_str())
            .unwrap_or("tools/call")
            .to_string();
        let tool_label = if method == "tools/call" {
            rpc_payload
                .get("params")
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("tools/call")
                .to_string()
        } else {
            method.clone()
        };

        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );

        // If no project was active yet, check if one was registered externally (e.g. via `ks init`).
        if self.vault.is_none() {
            let entries = read_registered_projects_in_home(&self.home_dir);
            if let Some(first_valid) = entries
                .into_iter()
                .find(|e| is_initialized_vault_dir(Path::new(&e.path)))
            {
                let _ = self.switch_project(&first_valid.project_id);
            }
        }

        let Some(ref mut vault) = self.vault else {
            let resp = handle_no_active_project_mcp_rpc(&rpc_payload);
            self.mcp_call_count += 1;
            self.last_mcp_tool = Some(tool_label);
            self.last_mcp_agent = Some(channel);
            self.revisions.tray += 1;
            let snapshot = self.snapshot_state()?;
            return Ok(BuiltinMcpDispatchResult {
                rpc_response: serde_json::to_value(resp)?,
                snapshot,
            });
        };

        let opts = McpCallOptions {
            channel: &channel,
            permission: McpPermission::parse(&self.mcp_permission)
                .unwrap_or(McpPermission::AllowWrites),
        };
        let resp = handle_rpc_value_with_options(vault, &rpc_payload, &opts);

        let current_root = vault.root().to_path_buf();
        let entries = read_registered_projects_in_home(&self.home_dir);
        let vault_pid = entries
            .iter()
            .find(|e| same_path(Path::new(&e.path), &current_root))
            .map(|e| e.project_id.clone())
            .unwrap_or_else(|| resolve_vault_project_id_from_root(&current_root));

        let is_write_mcp_tool = method == "tools/call"
            && !matches!(
                tool_label.as_str(),
                "keystave_recall"
                    | "keystave_overview"
                    | "keystave_list_sources"
                    | "keystave_read_document"
            );

        if vault_pid != self.active_project_id {
            let next_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
            let next_default_file = default_active_file(vault);
            self.active_project_id = vault_pid;
            self.active_branch_id = "main".to_string();
            self.active_file_path = next_default_file;
            self.current_scene = next_scene;
            self.view.set_scrubber_timestamp(None);
            self.view.set_highlighted_entity(None);
            self.reload_canvas_themes();
            self.bump_all_revisions();
        } else if is_write_mcp_tool {
            self.current_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
        }

        self.mcp_call_count += 1;
        self.last_mcp_tool = Some(tool_label);
        self.last_mcp_agent = Some(channel);
        self.revisions.tray += 1;
        let snapshot = self.snapshot_state()?;

        Ok(BuiltinMcpDispatchResult {
            rpc_response: serde_json::to_value(resp)?,
            snapshot,
        })
    }
}

fn handle_no_active_project_mcp_rpc(payload: &Value) -> JsonRpcResponse {
    let id = payload.get("id").cloned().unwrap_or_else(|| json!(1));
    let Some(method) = payload.get("method").and_then(Value::as_str) else {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32600,
                message: "Invalid Request: missing `method` field".to_string(),
                data: None,
            }),
        };
    };
    let meta = payload
        .get("params")
        .and_then(|p| p.get("_meta"))
        .and_then(Value::as_object);
    let version = meta
        .and_then(|m| m.get("io.modelcontextprotocol/protocolVersion"))
        .and_then(Value::as_str);
    if version != Some(MCP_PROTOCOL_VERSION) {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32000,
                message: format!(
                    "Unsupported protocol version: Keystave's MCP server speaks {MCP_PROTOCOL_VERSION} only"
                ),
                data: Some(json!({ "supported": [MCP_PROTOCOL_VERSION], "requested": version.unwrap_or("") })),
            }),
        };
    }
    let has_caps = meta
        .and_then(|m| m.get("io.modelcontextprotocol/clientCapabilities"))
        .is_some_and(Value::is_object);
    if !has_caps {
        return JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code: -32602,
                message:
                    "Invalid params: _meta is missing io.modelcontextprotocol/clientCapabilities"
                        .to_string(),
                data: None,
            }),
        };
    }
    let server_meta = json!({
        "io.modelcontextprotocol/serverInfo": {
            "name": "keystave",
            "version": env!("CARGO_PKG_VERSION"),
        }
    });
    let result = match method {
        "server/discover" => json!({
            "resultType": "complete",
            "_meta": server_meta,
            "supportedVersions": [MCP_PROTOCOL_VERSION],
            "capabilities": { "tools": {} },
            "instructions": keystave_core::agent_rules::mcp_server_instructions(),
        }),
        "ping" => json!({
            "resultType": "complete",
            "_meta": server_meta,
        }),
        "tools/list" => json!({
            "resultType": "complete",
            "_meta": server_meta,
            "tools": mcp_tool_definitions(),
        }),
        "tools/call" => json!({
            "resultType": "complete",
            "_meta": server_meta,
            "content": [{
                "type": "text",
                "text": "Error: No project directory is open in Keystave yet. Open or initialize a local project folder in the Keystave desktop app (or run `ks init <dir>`) first."
            }],
            "isError": true,
        }),
        _ => {
            return JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: None,
                error: Some(JsonRpcError {
                    code: -32601,
                    message: format!("Method not found: {method}"),
                    data: None,
                }),
            };
        }
    };
    JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: Some(result),
        error: None,
    }
}
