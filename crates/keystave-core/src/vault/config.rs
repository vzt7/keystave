use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::format_versions::PROJECT_CONFIG_SCHEMA;
use crate::templates;

use super::paths::{ensure_private_dir, write_private_file_atomic};
use super::Vault;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultConfigFile {
    #[serde(default = "default_config_schema")]
    pub schema: u32,
    #[serde(default)]
    pub vault: VaultSection,
    #[serde(default)]
    pub router: RouterSection,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub project_api_keys: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "McpSection::is_empty")]
    pub mcp: McpSection,
    #[serde(default, skip_serializing_if = "AgentSection::is_default")]
    pub agent: AgentSection,
}

fn default_config_schema() -> u32 {
    PROJECT_CONFIG_SCHEMA
}

pub const AGENT_PERMISSION_LEVELS: [&str; 4] =
    ["read_only", "confirm_writes", "confirm_risky", "autonomous"];
pub const DEFAULT_AGENT_PERMISSION: &str = "confirm_risky";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSection {
    #[serde(default = "default_agent_permission")]
    pub permission: String,
}

impl Default for AgentSection {
    fn default() -> Self {
        Self {
            permission: default_agent_permission(),
        }
    }
}

impl AgentSection {
    pub fn is_default(&self) -> bool {
        self.level() == DEFAULT_AGENT_PERMISSION
    }

    pub fn level(&self) -> &'static str {
        let raw = self.permission.trim();
        AGENT_PERMISSION_LEVELS
            .into_iter()
            .find(|level| *level == raw)
            .unwrap_or(DEFAULT_AGENT_PERMISSION)
    }
}

fn default_agent_permission() -> String {
    DEFAULT_AGENT_PERMISSION.to_string()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpSection {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub http_token: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub permission: String,
}

impl McpSection {
    pub fn is_empty(&self) -> bool {
        self.http_token.trim().is_empty() && self.permission.trim().is_empty()
    }

    pub fn permission_level(&self) -> &'static str {
        crate::McpPermission::parse(&self.permission)
            .map(crate::McpPermission::as_str)
            .unwrap_or(crate::DEFAULT_MCP_PERMISSION)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSection {
    #[serde(default = "default_mode_id")]
    pub default_mode: String,
    #[serde(default = "default_theme_id")]
    pub default_theme: String,
    #[serde(default = "default_camera_mode")]
    pub default_camera: String,
}

impl Default for VaultSection {
    fn default() -> Self {
        Self {
            default_mode: default_mode_id(),
            default_theme: default_theme_id(),
            default_camera: default_camera_mode(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterSection {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default = "default_models")]
    pub models: Vec<String>,
    #[serde(default = "default_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub api_key_env: String,
    #[serde(default)]
    pub override_global: bool,
}

impl Default for RouterSection {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: default_provider(),
            model: default_model(),
            models: default_models(),
            base_url: default_base_url(),
            api_key: String::new(),
            api_key_env: String::new(),
            override_global: false,
        }
    }
}

impl RouterSection {
    pub fn normalized_models(&self) -> Vec<String> {
        let mut out = Vec::new();
        let primary = self.model.trim();
        if !primary.is_empty() {
            out.push(primary.to_string());
        }
        for m in &self.models {
            let trimmed = m.trim();
            if !trimmed.is_empty() && !out.iter().any(|existing| existing == trimmed) {
                out.push(trimmed.to_string());
            }
        }
        if out.is_empty() {
            out.push(default_model());
        }
        out
    }

    pub fn is_configured(&self) -> bool {
        if !self.enabled {
            return false;
        }
        let prov = self.provider.trim().to_ascii_lowercase();
        let is_local_or_gateway = matches!(
            prov.as_str(),
            "ollama" | "magpie" | "embedded-pi" | "lmstudio"
        ) || self.base_url.contains("127.0.0.1")
            || self.base_url.contains("localhost");
        let has_key = !self.api_key.trim().is_empty()
            || (!self.api_key_env.trim().is_empty()
                && std::env::var(self.api_key_env.trim())
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .is_some());
        (!self.model.trim().is_empty() || !self.models.is_empty())
            && (is_local_or_gateway || has_key)
    }
}

pub(super) fn default_mode_id() -> String {
    "decision_os".to_string()
}
fn default_theme_id() -> String {
    crate::canvas_theme::DEFAULT_CANVAS_THEME_ID.to_string()
}
fn default_camera_mode() -> String {
    "2.5d".to_string()
}
fn default_provider() -> String {
    "ollama".to_string()
}
fn default_model() -> String {
    "qwen2.5:14b".to_string()
}
fn default_models() -> Vec<String> {
    vec!["qwen2.5:14b".to_string(), "qwen2.5:7b".to_string()]
}
fn default_base_url() -> String {
    "http://127.0.0.1:11434/v1".to_string()
}

impl Vault {
    pub fn set_router_config(&mut self, router: RouterSection) -> Result<()> {
        self.config.router = router.clone();
        Self::write_router_config_to_root(&self.root, &self.config.vault, &router)
    }

    pub fn read_router_config_from_root(root: &Path) -> RouterSection {
        Self::read_router_config_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_router_config_from_ks_dir(ks_dir: &Path) -> RouterSection {
        let config_path = ks_dir.join("config.toml");
        if let Ok(raw) = fs::read_to_string(&config_path) {
            if let Ok(parsed) = toml::from_str::<VaultConfigFile>(&raw) {
                return parsed.router;
            }
        }
        RouterSection::default()
    }

    pub fn write_router_config_to_root(
        root: &Path,
        vault_section: &VaultSection,
        router: &RouterSection,
    ) -> Result<()> {
        Self::write_router_config_to_ks_dir(&root.join(".keystave"), vault_section, router)
    }

    pub fn write_router_config_to_ks_dir(
        ks_dir: &Path,
        vault_section: &VaultSection,
        router: &RouterSection,
    ) -> Result<()> {
        let config_path = ks_dir.join("config.toml");
        let existing = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok());
        let (schema, vault, project_api_keys, mcp, agent) = match existing {
            Some(cfg) => (
                cfg.schema,
                cfg.vault,
                cfg.project_api_keys,
                cfg.mcp,
                cfg.agent,
            ),
            None => (
                PROJECT_CONFIG_SCHEMA,
                vault_section.clone(),
                std::collections::BTreeMap::new(),
                McpSection::default(),
                AgentSection::default(),
            ),
        };
        Self::write_config_file_in_ks_dir(
            ks_dir,
            &VaultConfigFile {
                schema,
                vault,
                router: router.clone(),
                project_api_keys,
                mcp,
                agent,
            },
        )
    }

    pub fn read_project_api_key_from_ks_dir(ks_dir: &Path, project_id: &str) -> Option<String> {
        let pid = project_id.trim();
        if pid.is_empty() {
            return None;
        }
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let cfg = toml::from_str::<VaultConfigFile>(&raw).ok()?;
        let key = cfg.project_api_keys.get(pid)?.trim();
        (!key.is_empty()).then(|| key.to_string())
    }

    pub fn write_project_api_key_to_ks_dir(
        ks_dir: &Path,
        project_id: &str,
        api_key: &str,
    ) -> Result<()> {
        let pid = project_id.trim();
        if pid.is_empty() {
            return Ok(());
        }
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        let trimmed_key = api_key.trim();
        if trimmed_key.is_empty() {
            cfg.project_api_keys.remove(pid);
        } else {
            cfg.project_api_keys
                .insert(pid.to_string(), trimmed_key.to_string());
        }
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    pub fn read_mcp_http_token_from_root(root: &Path) -> Option<String> {
        Self::read_mcp_http_token_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_mcp_http_token_from_ks_dir(ks_dir: &Path) -> Option<String> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let token = toml::from_str::<VaultConfigFile>(&raw).ok()?.mcp.http_token;
        let token = token.trim();
        (!token.is_empty()).then(|| token.to_string())
    }

    pub fn write_mcp_http_token_to_root(root: &Path, token: &str) -> Result<()> {
        Self::write_mcp_http_token_to_ks_dir(&root.join(".keystave"), token)
    }

    pub fn write_mcp_http_token_to_ks_dir(ks_dir: &Path, token: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.mcp.http_token = token.trim().to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    pub fn read_mcp_permission_from_root(root: &Path) -> &'static str {
        Self::read_mcp_permission_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_mcp_permission_from_ks_dir(ks_dir: &Path) -> &'static str {
        fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .map(|cfg| cfg.mcp.permission_level())
            .unwrap_or(crate::DEFAULT_MCP_PERMISSION)
    }

    pub fn read_explicit_mcp_permission_from_ks_dir(ks_dir: &Path) -> Option<&'static str> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let cfg = toml::from_str::<VaultConfigFile>(&raw).ok()?;
        crate::McpPermission::parse(&cfg.mcp.permission).map(crate::McpPermission::as_str)
    }

    pub fn write_mcp_permission_to_root(root: &Path, level: &str) -> Result<()> {
        Self::write_mcp_permission_to_ks_dir(&root.join(".keystave"), level)
    }

    pub fn write_mcp_permission_to_ks_dir(ks_dir: &Path, level: &str) -> Result<()> {
        let level = level.trim();
        if crate::McpPermission::parse(level).is_none() {
            return Err(KeystaveError::InvalidInput(format!(
                "unknown MCP permission level '{level}'"
            )));
        }
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.mcp.permission = level.to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    pub fn read_agent_permission_from_root(root: &Path) -> &'static str {
        Self::read_agent_permission_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_agent_permission_from_ks_dir(ks_dir: &Path) -> &'static str {
        fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .map(|cfg| cfg.agent.level())
            .unwrap_or(DEFAULT_AGENT_PERMISSION)
    }

    pub fn write_agent_permission_to_root(root: &Path, level: &str) -> Result<()> {
        Self::write_agent_permission_to_ks_dir(&root.join(".keystave"), level)
    }

    pub fn write_agent_permission_to_ks_dir(ks_dir: &Path, level: &str) -> Result<()> {
        let level = level.trim();
        if !AGENT_PERMISSION_LEVELS.contains(&level) {
            return Err(KeystaveError::InvalidInput(format!(
                "unknown assistant permission level '{level}'"
            )));
        }
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.agent.permission = level.to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    pub fn read_default_theme_from_ks_dir(ks_dir: &Path) -> Option<String> {
        let raw = fs::read_to_string(ks_dir.join("config.toml")).ok()?;
        let theme = toml::from_str::<VaultConfigFile>(&raw)
            .ok()?
            .vault
            .default_theme;
        let trimmed = theme.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }

    pub fn write_default_theme_to_root(root: &Path, theme_id: &str) -> Result<()> {
        Self::write_default_theme_to_ks_dir(&root.join(".keystave"), theme_id)
    }

    pub fn write_default_theme_to_ks_dir(ks_dir: &Path, theme_id: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        cfg.vault.default_theme = theme_id.trim().to_string();
        Self::write_config_file_in_ks_dir(ks_dir, &cfg)
    }

    pub fn write_default_mode_to_root(root: &Path, mode_id: &str) -> Result<()> {
        let mut cfg = Self::read_config_for_update_in_ks_dir(&root.join(".keystave"))?;
        cfg.vault.default_mode = mode_id.trim().to_string();
        Self::write_config_file_in_ks_dir(&root.join(".keystave"), &cfg)
    }

    fn read_config_for_update_in_ks_dir(ks_dir: &Path) -> Result<VaultConfigFile> {
        let config_path = ks_dir.join("config.toml");
        match fs::read_to_string(&config_path) {
            Ok(raw) => Ok(toml::from_str::<VaultConfigFile>(&raw)?),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                Ok(toml::from_str::<VaultConfigFile>(
                    templates::DEFAULT_CONFIG_TOML,
                )?)
            }
            Err(err) => Err(err.into()),
        }
    }

    fn write_config_file_in_ks_dir(ks_dir: &Path, cfg: &VaultConfigFile) -> Result<()> {
        if crate::mcp::resolve_keystave_home_dir().is_some_and(|home| home == ks_dir) {
            ensure_private_dir(ks_dir)?;
        } else {
            fs::create_dir_all(ks_dir)?;
        }
        let serialized = toml::to_string_pretty(cfg)?;
        write_private_file_atomic(&ks_dir.join("config.toml"), serialized.as_bytes())?;
        Ok(())
    }
}
