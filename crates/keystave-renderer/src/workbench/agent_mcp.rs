use std::fs;
use std::path::Path;

use anyhow::{bail, Context, Result};
use keystave_core::{
    dispatch_tool_call_with_channel, mcp::handle_workspace_rpc_message,
    projects::project_identity_matches, read_registered_projects_in_home,
    resolve_vault_project_id_from_root, McpCallOptions, McpPermission, McpRpcOutcome, Vault,
};
use serde_json::{json, Value};

use super::helpers::{default_active_file, normalize_rel_path_slashes, same_path};
use super::types::{
    AgentToolOutcome, BuiltinMcpDispatchResult, WorkbenchRevisions, AGENT_CHANNEL,
    AGENT_DIFF_PREVIEW_CHARS,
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
        let is_write_tool = keystave_core::mcp_confirm::is_write_tool(tool);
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
                    bail!("keystave_upsert writes mainline Markdown; on a what-if branch use upsert_what_if_nodes");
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
        let is_write_tool = keystave_core::mcp_confirm::is_write_tool(tool);
        if !is_write_tool && known_revisions == Some(self.revisions) {
            let result = match tool {
                "keystave_recall" | "keystave_overview" | "keystave_list_sources" => {
                    let vault = self.require_vault_mut()?;
                    dispatch_tool_call_with_channel(vault, tool, args, AGENT_CHANNEL)?
                }
                "keystave_read_document" => self.agent_read_document(&args)?,
                other => bail!("unknown assistant tool: {other}"),
            };
            // Even a read can import a pending external edit during sync_all.
            if Some(self.snapshot_revisions()?) != known_revisions {
                return Ok(serde_json::to_value(AgentToolOutcome {
                    result,
                    snapshot: self.build_hud_snapshot(false, false)?,
                })?);
            }
            return Ok(json!({
                "snapshot_omitted": true,
                "revisions": self.revisions,
                "result": result,
            }));
        }
        let outcome = self.agent_tool_call(tool, args)?;
        Ok(serde_json::to_value(outcome)?)
    }

    /// Reads a complete UTF-8 document (`cases/...`, `sources/...`, `principles/...`,
    /// `what-if/...`) under `vault_root`.
    pub fn read_document_in_root(vault_root: &Path, args: &Value) -> Result<Value> {
        let rel_path = args
            .get("path")
            .and_then(Value::as_str)
            .context("Missing 'path' string")?;
        let clean_rel = normalize_rel_path_slashes(rel_path);
        let abs_path = Vault::resolve_rel_path_in_root(vault_root, &clean_rel)?;
        let text =
            fs::read_to_string(&abs_path).with_context(|| format!("{clean_rel} does not exist"))?;
        let mut result = json!({
            "path": clean_rel,
            "truncated": false,
            "bytes": text.len(),
        });
        result["content"] = Value::String(text);
        Ok(result)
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

        let mutation_id =
            vault.save_source_document(&clean_rel, &updated, Some(&previous), AGENT_CHANNEL)?;
        let clip = |text: &str| -> String { text.chars().take(AGENT_DIFF_PREVIEW_CHARS).collect() };
        Ok(json!({
            "path": clean_rel,
            "mutation_id": mutation_id,
            "replacements": if replace_all { matches } else { 1 },
            "old_text": clip(old_text),
            "new_text": clip(new_text),
        }))
    }

    /// IPC 20: Dispatches a built-in Headless MCP JSON-RPC 2.0 request directly against the active
    /// or Agent-selected project's Vault while updating System Tray telemetry and scene layout.
    pub fn dispatch_builtin_mcp_rpc(
        &mut self,
        rpc_payload: Value,
        agent_name: Option<String>,
    ) -> Result<BuiltinMcpDispatchResult> {
        self.dispatch_builtin_mcp_rpc_with_semantic(rpc_payload, agent_name, None, false)
    }

    pub fn dispatch_builtin_mcp_rpc_with_semantic(
        &mut self,
        rpc_payload: Value,
        agent_name: Option<String>,
        precomputed_semantic: Option<&keystave_core::PrecomputedSemanticRecall>,
        pin_writes_to_vault: bool,
    ) -> Result<BuiltinMcpDispatchResult> {
        let rpc_response = self.run_workspace_rpc(
            rpc_payload,
            agent_name,
            precomputed_semantic,
            pin_writes_to_vault,
        )?;
        Ok(BuiltinMcpDispatchResult {
            rpc_response,
            snapshot: self.snapshot_state()?,
        })
    }

    /// HTTP needs only the RPC reply. A desktop safety scan may concern a
    /// different, offline project and cannot invalidate an accepted write.
    pub fn dispatch_http_mcp_rpc(
        &mut self,
        rpc_payload: Value,
        precomputed_semantic: Option<&keystave_core::PrecomputedSemanticRecall>,
    ) -> Result<Value> {
        self.dispatch_http_mcp_rpc_with_refresh(
            rpc_payload,
            precomputed_semantic,
            Self::refresh_project_format,
        )
    }

    pub fn dispatch_http_mcp_rpc_with_refresh(
        &mut self,
        rpc_payload: Value,
        precomputed_semantic: Option<&keystave_core::PrecomputedSemanticRecall>,
        refresh: impl FnOnce(&mut Self) -> Result<()>,
    ) -> Result<Value> {
        // A live pin is independent of the desktop's selection. In particular,
        // a damaged or upgrading A must not block or be synced by a call to B.
        let local = keystave_core::projects::try_read_mcp_tray_config_in_home(&self.home_dir)
            .is_ok_and(|(scope, ..)| scope == "all" || scope == self.active_project_id)
            && self
                .active_project_root()
                .is_some_and(|root| project_identity_matches(root, &self.active_project_id));
        if local {
            refresh(self)?;
        }
        let reply = self.run_workspace_rpc(
            rpc_payload,
            Some("mcp:http-client".into()),
            precomputed_semantic,
            false,
        )?;
        // A moved directory can leave an open SQLite connection. Only a
        // connected project's own generation can dirty its scene and index.
        if !local
            || !self
                .active_project_root()
                .is_some_and(|root| project_identity_matches(root, &self.active_project_id))
        {
            return Ok(reply);
        }
        if let Err(err) = self.refresh_project_projection() {
            eprintln!("[keystave] refreshing the desktop after MCP failed: {err:#}");
        }
        Ok(reply)
    }

    fn run_workspace_rpc(
        &mut self,
        rpc_payload: Value,
        agent_name: Option<String>,
        precomputed_semantic: Option<&keystave_core::PrecomputedSemanticRecall>,
        pin_writes_to_vault: bool,
    ) -> Result<Value> {
        let channel = agent_name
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

        let opts = McpCallOptions {
            channel: &channel,
            permission: McpPermission::parse(&self.mcp_permission)
                .unwrap_or(McpPermission::DEFAULT),
            pin_writes_to_vault,
            precomputed_semantic,
        };
        let previous_root = self.active_project_root().map(Path::to_owned);
        let outcome =
            handle_workspace_rpc_message(self.vault.as_mut(), &self.home_dir, &rpc_payload, &opts);
        let McpRpcOutcome::Response(resp) = outcome else {
            return Ok(Value::Null);
        };

        if let Some(vault) = self
            .vault
            .as_mut()
            .filter(|vault| Some(vault.root()) != previous_root.as_deref())
        {
            let current_root = vault.root();
            let entries = read_registered_projects_in_home(&self.home_dir);
            let vault_pid = entries
                .iter()
                .find(|e| same_path(Path::new(&e.path), current_root))
                .map(|e| e.project_id.clone())
                .unwrap_or_else(|| resolve_vault_project_id_from_root(current_root));
            let next_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
            self.active_project_id = vault_pid;
            self.active_branch_id = "main".to_string();
            self.active_file_path = default_active_file(vault);
            self.current_scene = next_scene;
            self.view.set_scrubber_timestamp(None);
            self.view.set_highlighted_entity(None);
            self.reload_canvas_themes();
            self.bump_all_revisions();
        }

        self.mcp_call_count += 1;
        self.last_mcp_tool = Some(tool_label);
        self.last_mcp_agent = Some(channel);
        self.revisions.tray += 1;
        Ok(serde_json::to_value(resp)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keystave_core::{
        read_mcp_tray_config_in_home, register_project_in_home, remove_project_from_home,
        write_mcp_tray_config_in_home,
    };

    fn query(wb: &mut WorkbenchController, name: &str, args: Value) -> Value {
        let rpc = json!({"jsonrpc":"2.0", "id":1, "method":"tools/call",
            "params":{"name":name, "arguments":args}});
        wb.dispatch_builtin_mcp_rpc(rpc, None).unwrap().rpc_response["result"].clone()
    }

    #[test]
    fn http_defers_project_dispatch_and_refresh_until_the_tray_is_readable() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("profile");
        let root = temp.path().join("A");
        let mut wb = WorkbenchController::new_with_home(
            home.clone(),
            Some(Vault::init(&root).unwrap()),
            640,
            360,
        )
        .unwrap();
        let tray = home.join("tray-config.json");
        let before = fs::read(&tray).unwrap();
        let rpc = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
            "name":"keystave_overview","arguments":{}
        }});
        let invalid =
            json!({"active_project_id":wb.active_project_id,"mcp_project_scope":["B"]}).to_string();
        fs::write(&tray, &invalid).unwrap();
        let reply = wb
            .dispatch_http_mcp_rpc_with_refresh(rpc.clone(), None, |_| panic!("unresolved target"))
            .unwrap();
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(fs::read_to_string(&tray).unwrap(), invalid);
        fs::write(&tray, before).unwrap();
        let reply = wb.dispatch_http_mcp_rpc(rpc, None).unwrap();
        assert_eq!(
            reply["result"]["structuredContent"]["active_project_id"],
            wb.active_project_id
        );
    }

    #[test]
    #[cfg(unix)] // Move a directory while its SQLite connection is still open.
    fn pinned_http_write_survives_an_overdue_scan_of_an_offline_project() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("profile");
        let a = temp.path().join("A");
        let b = temp.path().join("B");
        let mut wb = WorkbenchController::new_with_home(
            home.clone(),
            Some(Vault::init(&a).unwrap()),
            640,
            360,
        )
        .unwrap();
        wb.set_mcp_permission("allow_writes").unwrap();
        let aid = wb.active_project_id.clone();
        Vault::init(&b).unwrap();
        let bid = register_project_in_home(&home, &b).unwrap().project_id;
        write_mcp_tray_config_in_home(&home, &bid, Some(&aid), "none", false).unwrap();
        let initial = wb.revisions();
        let active_root = wb.active_project_root().unwrap().to_owned();
        fs::rename(&a, temp.path().join("offline")).unwrap();
        wb.last_safety_sync = std::time::Instant::now() - super::super::SAFETY_SYNC_INTERVAL;
        let rpc = json!({"jsonrpc":"2.0", "id":7, "method":"tools/call", "params":{
            "name":"keystave_upsert", "arguments":{"case_id":"getting-started",
            "nodes":[{"id":"pin-only","kind":"note","content":"pinned write"}]}}});
        let reply = wb.dispatch_http_mcp_rpc(rpc, None).unwrap();
        assert_eq!(reply["id"], 7);
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        let history = Vault::open(&b)
            .unwrap()
            .overview()
            .unwrap()
            .recent_mutations;
        assert_eq!(history.len(), 1);
        assert_eq!(
            reply["result"]["structuredContent"]["mutation_id"],
            history[0].mutation_id
        );
        assert!(!a.exists());
        assert_eq!(wb.active_project_id, aid);
        assert_eq!(wb.active_project_root(), Some(active_root.as_path()));
        assert_eq!(read_mcp_tray_config_in_home(&home).1, Some(aid));
        assert_eq!(wb.revisions().scene, initial.scene);
        assert_eq!(wb.revisions().files, initial.files);
        assert_eq!(wb.revisions().mutations, initial.mutations);
        assert_eq!(wb.revisions().tray, initial.tray + 1);
    }

    #[test]
    fn desktop_mcp_bootstrap_requires_a_pin_explicit_target_or_active_registration() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("profile");
        let b = temp.path().join("B");
        Vault::init(&b).unwrap();
        let bid = register_project_in_home(&home, &b).unwrap().project_id;
        Vault::write_mcp_permission_to_ks_dir(&home, "allow_writes").unwrap();
        write_mcp_tray_config_in_home(&home, "all", Some("offline"), "none", false).unwrap();
        let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
        let write = json!({"case_id":"getting-started",
            "nodes":[{"id":"pin-only","kind":"note","content":"pinned write"}]});
        let case = b.join(".keystave/cases/getting-started.md");
        let before = fs::read(&case).unwrap();
        let denied = query(&mut wb, "keystave_upsert", write.clone());
        assert_eq!(denied["isError"], true, "{denied}");
        assert_eq!(fs::read(&case).unwrap(), before);
        assert!(wb.vault.is_none());
        let rpc = json!({"jsonrpc":"2.0", "id":2, "method":"tools/call",
            "params":{"name":"keystave_recall",
                "arguments":{"project_id":bid,"switch_project":false,"query":"sample"}}});
        let reply = wb.dispatch_http_mcp_rpc(rpc, None).unwrap();
        assert_eq!(
            reply["result"]["structuredContent"]["project_id"], bid,
            "{reply}"
        );
        assert!(wb.vault.is_none());
        assert_eq!(
            read_mcp_tray_config_in_home(&home).1.as_deref(),
            Some("offline")
        );
        assert_eq!(
            query(&mut wb, "keystave_upsert", write.clone())["isError"],
            true
        );
        write_mcp_tray_config_in_home(&home, &bid, Some("offline"), "none", false).unwrap();
        let config = home.join("tray-config.json");
        let selection = fs::read(&config).unwrap();
        let applied = query(&mut wb, "keystave_upsert", write);
        assert_eq!(applied["isError"], false, "{applied}");
        assert!(fs::read_to_string(case).unwrap().contains("pinned write"));
        fs::write(b.join("new.md"), "new note").unwrap();
        let list = query(&mut wb, "keystave_list_sources", json!({}));
        assert!(
            list["structuredContent"].to_string().contains("new.md"),
            "{list}"
        );
        assert_eq!(fs::read(config).unwrap(), selection);
        assert!(wb.vault.is_none() && wb.active_project_id.is_empty());
    }

    #[test]
    fn desktop_mcp_cannot_republish_a_stale_selection_or_take_over_an_open_project() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("profile");
        let a = temp.path().join("A");
        let b = temp.path().join("B");
        let mut wb = WorkbenchController::new_with_home(
            home.clone(),
            Some(Vault::init(&a).unwrap()),
            640,
            360,
        )
        .unwrap();
        wb.set_mcp_permission("allow_writes").unwrap();
        let aid = wb.active_project_id.clone();
        let case = a.join(".keystave/cases/getting-started.md");
        let before = fs::read(&case).unwrap();
        let write = json!({"case_id":"getting-started",
            "nodes":[{"id":"pin-only","kind":"note","content":"pinned write"}]});
        assert!(remove_project_from_home(&home, &aid).unwrap());
        let refused = query(&mut wb, "keystave_upsert", write.clone());
        assert_eq!(refused["isError"], true, "{refused}");
        assert!(read_mcp_tray_config_in_home(&home).1.is_none());
        register_project_in_home(&home, &a).unwrap();
        Vault::init(&b).unwrap();
        let bid = register_project_in_home(&home, &b).unwrap().project_id;
        write_mcp_tray_config_in_home(&home, &bid, Some(&aid), "none", false).unwrap();
        let old_branch = wb.active_branch_id.clone();
        let applied = query(&mut wb, "keystave_upsert", write);
        assert_eq!(applied["isError"], false, "{applied}");
        assert_eq!(fs::read(case).unwrap(), before);
        assert!(
            fs::read_to_string(b.join(".keystave/cases/getting-started.md"))
                .unwrap()
                .contains("pinned write")
        );
        assert_eq!(wb.active_project_id, aid);
        assert_eq!(wb.active_branch_id, old_branch);
        assert_eq!(read_mcp_tray_config_in_home(&home).0, bid);
    }
}
