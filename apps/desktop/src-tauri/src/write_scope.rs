//! The write origin is independent of both delta revisions and business targets
//! (a command issued from main may, for example, promote a named branch).
use super::{
    ipc_payloads::{access, Access},
    BridgeReadContext,
};
use anyhow::{bail, ensure, Context, Result};
use keystave_core::mcp_confirm::is_write_tool;
use keystave_renderer::WorkbenchController;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
pub(super) struct WriteOrigin {
    project_id: String,
    project_root: String,
    branch_id: String,
}

impl WriteOrigin {
    pub(super) fn parse(command: &str, payload: &Value) -> Result<Option<Self>> {
        let access = access(command)?;
        // Serde can decode a struct from a positional array, while the policy
        // below intentionally reads named fields only.
        ensure!(
            payload.is_object() || payload.is_null(),
            "Invalid IPC payload for '{command}': expected object"
        );
        let mut target = None;
        let required = match access {
            Access::Project | Access::Workspace => true,
            Access::View | Access::Global | Access::Read => false,
            Access::Provider => match payload.get("scope").and_then(Value::as_str) {
                None | Some("global") => false,
                Some("project") => true,
                Some(_) => bail!("Invalid provider scope"),
            },
            Access::Agent => is_write_tool(payload["tool"].as_str().unwrap_or_default()),
            Access::Mcp => {
                // Mirror the optional Serde wrapper, including rpc: null.
                let rpc = payload
                    .get("rpc")
                    .filter(|v| !v.is_null())
                    .unwrap_or(payload);
                ensure!(!rpc.is_array(), "IPC expects a single MCP request");
                target = rpc
                    .pointer("/params/arguments/project_id")
                    .and_then(Value::as_str);
                rpc["method"] == "tools/call"
                    && is_write_tool(rpc["params"]["name"].as_str().unwrap_or_default())
            }
        };
        if !required {
            return Ok(None);
        }
        ensure!(
            payload["_origin"].is_object(),
            "Invalid IPC payload for '{command}': expected a project _origin object"
        );
        let origin = Self::deserialize(&payload["_origin"]).with_context(|| {
            format!("Invalid IPC payload for '{command}': missing or invalid project _origin")
        })?;
        ensure!(
            (!origin.project_id.is_empty() && !origin.project_root.is_empty())
                || (access == Access::Workspace
                    && origin.project_id.is_empty()
                    && origin.project_root.is_empty()),
            "Invalid project _origin"
        );
        ensure!(
            !origin.branch_id.trim().is_empty(),
            "Missing branch in project _origin"
        );
        if let Some(id) = target {
            ensure!(
                id == origin.project_id,
                "MCP project differs from the write origin"
            );
        }
        Ok(Some(origin))
    }

    pub(super) fn check(&self, wb: &WorkbenchController) -> Result<()> {
        if self.project_id.is_empty() {
            return self.check_context(&BridgeReadContext::from_controller(wb));
        }
        wb.require_project_scope(&self.project_id, &self.project_root, &self.branch_id)
    }

    // Semantic jobs must only use the very same immutable context checked here.
    pub(super) fn check_context(&self, ctx: &BridgeReadContext) -> Result<()> {
        let root_matches = match &ctx.active_project_root {
            Some(root) => root.canonicalize()?.to_string_lossy() == self.project_root,
            None => self.project_root.is_empty(),
        };
        ensure!(
            self.project_id == ctx.active_project_id
                && self.branch_id == ctx.active_branch_id
                && root_matches,
            "The project or branch changed before the operation"
        );
        Ok(())
    }
}
