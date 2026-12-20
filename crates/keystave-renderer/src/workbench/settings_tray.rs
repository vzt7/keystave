use std::fs;

use anyhow::Result;
use keystave_core::{
    validate_api_key_env_name, write_mcp_tray_config_in_home, RouterSection, Vault,
};

use super::helpers::same_path;
use super::types::{
    provider_protocol, retained_api_key, AppRuntimeMode, ByokConfigSnapshot, ByokRouterView,
    SystemTrayStatusSnapshot, WorkbenchHudSnapshot,
};
use super::WorkbenchController;

fn is_local_chat_endpoint(provider: &str, base_url: &str) -> bool {
    let provider = provider.trim().to_ascii_lowercase();
    provider == "ollama"
        || provider == "lmstudio"
        || (provider == "openai-compatible"
            && (base_url.contains("127.0.0.1") || base_url.contains("localhost")))
}

impl WorkbenchController {
    /// Sets how far the built-in assistant may act without asking (`[agent] permission` in
    /// `home_dir/config.toml`; one setting for every project).
    pub fn set_agent_permission(&mut self, level: &str) -> Result<WorkbenchHudSnapshot> {
        Vault::write_agent_permission_to_ks_dir(&self.home_dir, level)?;
        self.agent_permission =
            Vault::read_agent_permission_from_ks_dir(&self.home_dir).to_string();
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// Sets what external agents may change over MCP (`[mcp] permission` in
    /// `home_dir/config.toml`; `ks mcp` reads the same file on every write).
    pub fn set_mcp_permission(&mut self, level: &str) -> Result<WorkbenchHudSnapshot> {
        Vault::write_mcp_permission_to_ks_dir(&self.home_dir, level)?;
        self.mcp_permission = Vault::read_mcp_permission_from_ks_dir(&self.home_dir).to_string();
        self.revisions.config += 1;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// The effective `[router]` section including its secret API key, for host-side LLM calls only.
    pub fn effective_router_config(&self) -> RouterSection {
        self.resolve_router_sections().3
    }

    /// Resolve one host-side model request. Only enabled providers need keyring
    /// access. An unlock or decryption failure must stop the request.
    pub fn try_effective_router_config(&self) -> Result<RouterSection> {
        self.try_request_router_config(|_| true)
    }

    pub(super) fn try_request_router_config(
        &self,
        supports_endpoint: fn(&RouterSection) -> bool,
    ) -> Result<RouterSection> {
        let needs_key = |cfg: &RouterSection| cfg.enabled && supports_endpoint(cfg);
        let distinct_project = self
            .vault
            .as_ref()
            .filter(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));
        if let Some(vault) = distinct_project {
            if vault.config().router.override_global {
                let mut proj = if needs_key(&vault.config().router) {
                    self.try_hydrated_project_router(vault)?
                } else {
                    vault.config().router.clone()
                };
                proj.models = proj.normalized_models();
                return Ok(proj);
            }
        }
        let mut global = Vault::try_read_router_config_with_key_if(&self.home_dir, needs_key)?;
        global.override_global = false;
        global.models = global.normalized_models();
        Ok(global)
    }

    fn try_hydrated_project_router(&self, vault: &Vault) -> Result<RouterSection> {
        let mut cfg = vault.config().router.clone();
        if let Some(stored_key) =
            Vault::try_read_project_api_key_from_ks_dir(&self.home_dir, &self.active_project_id)?
        {
            cfg.api_key = stored_key;
        }
        Ok(cfg)
    }

    /// The `[router]` section the unsaved settings form describes, for listing models and testing
    /// the connection. A typed key wins; an explicit `api_key_env` resolves from the host
    /// environment without reusing any stored key; otherwise the stored key of `scope` (and its
    /// `api_key_env`) comes along only while the endpoint is unchanged (see `retained_api_key`).
    pub fn draft_router_config(
        &self,
        scope: &str,
        provider: &str,
        base_url: &str,
        api_key: Option<&str>,
        api_key_env: Option<&str>,
    ) -> Result<RouterSection> {
        let distinct_project = self
            .vault
            .as_ref()
            .filter(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));
        let existing = match (scope, distinct_project) {
            ("project", Some(vault)) => self.try_hydrated_project_router(vault)?,
            _ => Vault::try_read_router_config_from_ks_dir(&self.home_dir)?,
        };
        let typed_key = api_key.map(str::trim).filter(|key| !key.is_empty());
        let validated_env = api_key_env.map(validate_api_key_env_name).transpose()?;
        let same_endpoint = provider_protocol(&existing.provider) == provider_protocol(provider)
            && existing.base_url.trim() == base_url.trim();
        let (resolved_key, resolved_env) = resolve_key_and_env(
            &existing,
            provider,
            base_url,
            typed_key,
            validated_env.as_deref(),
            same_endpoint,
        );
        Ok(RouterSection {
            enabled: true,
            provider: provider.trim().to_string(),
            base_url: base_url.trim().to_string(),
            api_key: resolved_key,
            api_key_env: resolved_env,
            ..RouterSection::default()
        })
    }

    /// Returns `(global, project, project_override_enabled, effective)` router sections using at
    /// most one passive secret-store read (safe for background `snapshot_state()` polling).
    fn resolve_router_sections(&self) -> (RouterSection, RouterSection, bool, RouterSection) {
        let distinct_project = self
            .vault
            .as_ref()
            .filter(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));
        let project_id = if distinct_project.is_some() {
            self.active_project_id.as_str()
        } else {
            ""
        };
        let (mut global_config, stored_project_key) =
            Vault::read_router_and_project_key_passive_in_ks_dir(&self.home_dir, project_id);
        global_config.override_global = false;
        global_config.models = global_config.normalized_models();

        let mut project_config = match distinct_project {
            Some(vault) => {
                let mut cfg = vault.config().router.clone();
                if let Some(key) = stored_project_key {
                    cfg.api_key = key;
                }
                cfg
            }
            None => {
                let mut cfg = global_config.clone();
                cfg.override_global = false;
                cfg
            }
        };
        project_config.models = project_config.normalized_models();

        let project_override_enabled = distinct_project.is_some() && project_config.override_global;
        let effective_config = if project_override_enabled {
            project_config.clone()
        } else {
            global_config.clone()
        };
        (
            global_config,
            project_config,
            project_override_enabled,
            effective_config,
        )
    }

    pub fn resolve_byok_snapshot(&self) -> ByokConfigSnapshot {
        let (global_config, project_config, project_override_enabled, effective_config) =
            self.resolve_router_sections();

        let byok_configured = effective_config.is_configured();
        let effective_config = ByokRouterView::from(&effective_config);
        let api_key_env_present = byok_configured || effective_config.api_key_available;

        ByokConfigSnapshot {
            global_config: ByokRouterView::from(&global_config),
            project_override_enabled,
            project_config: ByokRouterView::from(&project_config),
            effective_config,
            byok_configured,
            api_key_env_present,
            secret_storage: Vault::secret_storage_status_in_ks_dir(&self.home_dir),
        }
    }

    /// IPC 18: Updates Global App-Level BYOK `[router]` config in `home_dir/config.toml` or
    /// optional Per-Project Override in `<project_dir>/.keystave/config.toml`, keeping all API keys
    /// exclusively in the dedicated encrypted secret store under `home_dir` (or referenced via
    /// `api_key_env` without writing any secret to disk).
    #[allow(clippy::too_many_arguments)]
    pub fn configure_byok_provider(
        &mut self,
        scope: &str,
        override_global: bool,
        enabled: bool,
        provider: &str,
        model: &str,
        models: Vec<String>,
        base_url: &str,
        api_key: Option<&str>,
        api_key_env: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let clean_provider = if provider.trim().is_empty() {
            "ollama".to_string()
        } else {
            provider.trim().to_string()
        };
        let clean_url = if base_url.trim().is_empty() {
            "http://127.0.0.1:11434/v1".to_string()
        } else {
            base_url.trim().to_string()
        };
        let clean_model = if !enabled {
            String::new()
        } else if !model.trim().is_empty() {
            model.trim().to_string()
        } else if let Some(model) = models.iter().map(|s| s.trim()).find(|s| !s.is_empty()) {
            model.to_string()
        } else if is_local_chat_endpoint(&clean_provider, &clean_url) {
            "qwen2.5:14b".to_string()
        } else {
            String::new()
        };
        let mut clean_models = Vec::new();
        if !clean_model.is_empty() {
            clean_models.push(clean_model.clone());
        }
        for m in models {
            let trimmed = m.trim();
            if !trimmed.is_empty() && !clean_models.iter().any(|existing| existing == trimmed) {
                clean_models.push(trimmed.to_string());
            }
        }
        let typed_key = api_key.map(str::trim).filter(|k| !k.is_empty());
        let validated_env = api_key_env.map(validate_api_key_env_name).transpose()?;

        let is_distinct_project = self
            .vault
            .as_ref()
            .is_some_and(|v| !same_path(&self.home_dir, &v.root().join(".keystave")));

        if scope == "project" && is_distinct_project {
            let existing_proj = {
                let vault = self.require_vault()?;
                self.try_hydrated_project_router(vault)?
            };
            let same_endpoint = provider_protocol(&existing_proj.provider)
                == provider_protocol(&clean_provider)
                && existing_proj.base_url.trim() == clean_url.as_str();
            let (clean_key, clean_env) = resolve_key_and_env(
                &existing_proj,
                &clean_provider,
                &clean_url,
                typed_key,
                validated_env.as_deref(),
                same_endpoint,
            );
            Vault::write_project_api_key_to_ks_dir(
                &self.home_dir,
                &self.active_project_id,
                &clean_key,
            )?;
            let proj_router = RouterSection {
                enabled,
                provider: clean_provider,
                model: clean_model,
                models: clean_models,
                base_url: clean_url,
                // Secrets live exclusively in `home_dir`'s dedicated secret store (`secrets.enc`
                // or `0600` `secrets.toml`), never in `<project_dir>/.keystave/config.toml`.
                api_key: String::new(),
                api_key_env: clean_env,
                override_global,
            };
            let vault = self.require_vault_mut()?;
            vault.set_project_router_override(proj_router)?;
        } else {
            let existing_global = Vault::try_read_router_config_from_ks_dir(&self.home_dir)?;
            let same_endpoint = provider_protocol(&existing_global.provider)
                == provider_protocol(&clean_provider)
                && existing_global.base_url.trim() == clean_url.as_str();
            let (clean_key, clean_env) = resolve_key_and_env(
                &existing_global,
                &clean_provider,
                &clean_url,
                typed_key,
                validated_env.as_deref(),
                same_endpoint,
            );
            let global_router = RouterSection {
                enabled,
                provider: clean_provider,
                model: clean_model,
                models: clean_models,
                base_url: clean_url,
                api_key: clean_key,
                api_key_env: clean_env,
                override_global: false,
            };
            let vault_section = self
                .vault
                .as_ref()
                .map(|v| v.config().vault.clone())
                .unwrap_or_default();
            Vault::write_router_config_to_ks_dir(&self.home_dir, &vault_section, &global_router)?;
            if !is_distinct_project {
                if let Some(ref mut vault) = self.vault {
                    let mut synced = global_router;
                    synced.override_global = false;
                    let _ = vault.set_router_config(synced);
                }
            }
        }

        self.revisions.config += 1;
        self.snapshot_state()
    }

    pub fn resolve_system_tray_snapshot(&self) -> SystemTrayStatusSnapshot {
        let vault_path_str = self
            .active_project_root()
            .map(|r| {
                fs::canonicalize(r)
                    .unwrap_or_else(|_| r.to_path_buf())
                    .to_string_lossy()
                    .into_owned()
            })
            .unwrap_or_default();
        let is_headless = self.runtime_mode == AppRuntimeMode::HeadlessMcp;
        let stdio_cmd = if vault_path_str.is_empty() {
            "keystave-desktop-tauri --mcp".to_string()
        } else {
            format!("keystave-desktop-tauri --mcp --vault \"{vault_path_str}\"")
        };
        SystemTrayStatusSnapshot {
            tray_icon_visible: true,
            runtime_mode: self.runtime_mode,
            window_visible: !is_headless,
            desktop_shell_released: is_headless,
            close_to_tray_enabled: self.close_to_tray_enabled,
            mcp_project_scope: self.mcp_project_scope.clone(),
            tray_icon_status_mode: self.tray_icon_status_mode.clone(),
            tray_menu_show_status: self.tray_menu_show_status,
            gpu_rendering_suspended: is_headless,
            builtin_mcp_active: true,
            mcp_vault_path: vault_path_str,
            builtin_mcp_stdio_cmd: stdio_cmd,
            builtin_mcp_http_endpoint: format!("http://127.0.0.1:{}/api/mcp", self.http_port),
            mcp_call_count: self.mcp_call_count,
            last_mcp_tool: self.last_mcp_tool.clone(),
            last_mcp_agent: self.last_mcp_agent.clone(),
        }
    }

    /// IPC 19: Switches the Desktop Application between Full Workbench (`"workbench"`) and
    /// Lightweight Background Mode (`"headless_mcp"`).
    pub fn set_app_runtime_mode(&mut self, mode: &str) -> Result<WorkbenchHudSnapshot> {
        let next_mode = AppRuntimeMode::from_input(mode);
        let was_headless = self.runtime_mode == AppRuntimeMode::HeadlessMcp;
        self.runtime_mode = next_mode;
        self.revisions.tray += 1;
        if was_headless && next_mode == AppRuntimeMode::Workbench {
            if let Some(ref mut vault) = self.vault {
                let _ = vault.sync_all();
                self.current_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
                self.revisions.scene += 1;
                self.revisions.files += 1;
                self.revisions.mutations += 1;
            }
        }
        self.snapshot_state()
    }

    /// IPC 19B: Wakes the Full Workbench from the System Tray / Lightweight Background Mode.
    pub fn wake_workbench_from_tray(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.set_app_runtime_mode("workbench")
    }

    /// IPC 19C: Switches the Desktop Application into Lightweight Background Mode (`headless_mcp`) from the System Tray.
    pub fn enter_lightweight_mcp_mode(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.set_app_runtime_mode("headless_mcp")
    }

    /// IPC 19D: Configures whether closing the Desktop Window (`×`) releases it into the System Tray (`headless_mcp`) instead of quitting.
    pub fn set_close_to_tray_enabled(&mut self, enabled: bool) -> Result<WorkbenchHudSnapshot> {
        self.close_to_tray_enabled = enabled;
        self.revisions.tray += 1;
        self.snapshot_state()
    }

    /// IPC 19G: Sets the MCP project hosting scope (`"all"` for Agent-chosen multi-project access, or `"<project_id>"` to pin to a single project).
    pub fn set_mcp_project_scope(&mut self, scope: &str) -> Result<WorkbenchHudSnapshot> {
        let trimmed = scope.trim();
        if trimmed.is_empty() || trimmed == "all" {
            self.mcp_project_scope = "all".to_string();
        } else {
            self.mcp_project_scope = trimmed.to_string();
            if self.active_project_id != trimmed {
                let _ = self.switch_project(trimmed);
            }
        }
        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.revisions.tray += 1;
        self.revisions.config += 1;
        self.snapshot_state()
    }

    /// IPC 19H: Configures System Tray icon badge mode (`"none" | "mode" | "mcp_calls" | "stale_nodes" | "project"`),
    /// optional dropdown menu status rows (`menu_show_status`), and optional `mcp_project_scope`.
    pub fn configure_system_tray_display(
        &mut self,
        icon_status_mode: Option<&str>,
        menu_show_status: Option<bool>,
        mcp_project_scope: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        if let Some(raw_mode) = icon_status_mode {
            let valid = match raw_mode.trim() {
                "none" | "mode" | "mcp_calls" | "stale_nodes" | "project" => raw_mode.trim(),
                _ => "none",
            };
            self.tray_icon_status_mode = valid.to_string();
        }
        if let Some(show_status) = menu_show_status {
            self.tray_menu_show_status = show_status;
        }
        if let Some(scope) = mcp_project_scope {
            let trimmed = scope.trim();
            if trimmed.is_empty() || trimmed == "all" {
                self.mcp_project_scope = "all".to_string();
            } else {
                self.mcp_project_scope = trimmed.to_string();
                if self.active_project_id != trimmed {
                    let _ = self.switch_project(trimmed);
                }
            }
        }
        let _ = write_mcp_tray_config_in_home(
            &self.home_dir,
            &self.mcp_project_scope,
            Some(&self.active_project_id),
            &self.tray_icon_status_mode,
            self.tray_menu_show_status,
        );
        self.revisions.tray += 1;
        self.revisions.config += 1;
        self.snapshot_state()
    }

    pub fn set_http_port(&mut self, port: u16) {
        if self.http_port != port {
            self.http_port = port;
            self.revisions.tray += 1;
        }
    }
}

fn resolve_key_and_env(
    existing: &RouterSection,
    provider: &str,
    base_url: &str,
    typed_key: Option<&str>,
    validated_env: Option<&str>,
    same_endpoint: bool,
) -> (String, String) {
    if let Some(key) = typed_key {
        return (key.to_string(), String::new());
    }
    match validated_env {
        Some(env_name) if !env_name.is_empty() => (String::new(), env_name.to_string()),
        Some(_) => (
            retained_api_key(existing, provider, base_url, None),
            String::new(),
        ),
        None => (
            retained_api_key(existing, provider, base_url, None),
            if same_endpoint {
                existing.api_key_env.clone()
            } else {
                String::new()
            },
        ),
    }
}
