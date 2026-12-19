use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::format_versions::PROJECT_CONFIG_SCHEMA;
use crate::templates;

use super::paths::{ensure_private_dir, write_private_file_atomic};
use super::secrets::{self, SecretMigrationOutcome, SecretStorageStatus};
use super::Vault;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultConfigFile {
    #[serde(default = "default_config_schema")]
    pub schema: u32,
    #[serde(default)]
    pub vault: VaultSection,
    #[serde(default)]
    pub router: RouterSection,
    /// Legacy plaintext map accepted on read for automatic migration to the encrypted secret store;
    /// never serialized back to `config.toml`.
    #[serde(default, skip_serializing)]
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
    /// Legacy plaintext token accepted on read for automatic migration to the encrypted secret
    /// store; never serialized back to `config.toml`.
    #[serde(default, skip_serializing)]
    pub http_token: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub permission: String,
}

impl McpSection {
    pub fn is_empty(&self) -> bool {
        self.permission.trim().is_empty()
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
    /// Hydrated in memory from the encrypted secret store (or read from legacy `config.toml`);
    /// never serialized back to `config.toml`.
    #[serde(default, skip_serializing)]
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

    /// Both chat and structured capture must pass this gate before connecting.
    /// An enabled local provider can accept requests without a key.
    pub fn api_key_for_request(&self) -> std::result::Result<Option<String>, &'static str> {
        if !self.enabled {
            return Err("BYOK provider is disabled");
        }
        Ok(self.resolve_api_key())
    }

    /// Settings can report key availability even while the provider is disabled.
    pub(crate) fn resolve_api_key(&self) -> Option<String> {
        if !self.api_key.trim().is_empty() {
            return Some(self.api_key.trim().to_string());
        }
        if self.api_key_env.trim().is_empty() {
            return None;
        }
        std::env::var(self.api_key_env.trim())
            .ok()
            .filter(|v| !v.trim().is_empty())
    }

    pub fn is_configured(&self) -> bool {
        let Ok(api_key) = self.api_key_for_request() else {
            return false;
        };
        let prov = self.provider.trim().to_ascii_lowercase();
        let is_local_or_gateway = matches!(
            prov.as_str(),
            "ollama" | "magpie" | "embedded-pi" | "lmstudio"
        ) || self.base_url.contains("127.0.0.1")
            || self.base_url.contains("localhost");
        (!self.model.trim().is_empty() || !self.models.is_empty())
            && (is_local_or_gateway || api_key.is_some())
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

    /// Writes a non-secret per-project `[router]` override to `<project_dir>/.keystave/config.toml`
    /// without ever creating or writing a secret store inside the project directory.
    pub fn set_project_router_override(&mut self, mut router: RouterSection) -> Result<()> {
        router.api_key.clear();
        self.config.router = router.clone();
        let ks_dir = self.root.join(".keystave");
        let config_path = ks_dir.join("config.toml");
        let existing = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok());
        let (schema, vault, mcp, agent) = match existing {
            Some(cfg) => (cfg.schema, cfg.vault, cfg.mcp, cfg.agent),
            None => (
                PROJECT_CONFIG_SCHEMA,
                self.config.vault.clone(),
                McpSection::default(),
                AgentSection::default(),
            ),
        };
        Self::write_sanitized_config_file_in_ks_dir(
            &ks_dir,
            &VaultConfigFile {
                schema,
                vault,
                router,
                project_api_keys: std::collections::BTreeMap::new(),
                mcp,
                agent,
            },
        )
    }

    pub fn read_router_config_from_root(root: &Path) -> RouterSection {
        Self::read_router_config_from_ks_dir(&root.join(".keystave"))
    }

    /// Reads both the global `[router]` section and an optional project API key from `ks_dir`
    /// with at most one passive secret-store read (never re-prompting a denied/locked OS keyring
    /// during background snapshot polls).
    pub fn read_router_and_project_key_passive_in_ks_dir(
        ks_dir: &Path,
        project_id: &str,
    ) -> (RouterSection, Option<String>) {
        let parsed = fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok());
        let mut router = parsed
            .as_ref()
            .map(|cfg| cfg.router.clone())
            .unwrap_or_default();
        let pid = project_id.trim();
        let mut project_key = if pid.is_empty() {
            None
        } else {
            parsed.as_ref().and_then(|cfg| {
                let k = cfg.project_api_keys.get(pid)?.trim();
                (!k.is_empty()).then(|| k.to_string())
            })
        };
        if let Ok(Some(bundle)) = secrets::read_secret_bundle_in_ks_dir_passive(ks_dir) {
            if let Some(ref key) = bundle.global_api_key {
                router.api_key = key.clone();
            }
            if !pid.is_empty() {
                if let Some(k) = bundle.project_api_keys.get(pid) {
                    let trimmed = k.trim();
                    if !trimmed.is_empty() {
                        project_key = Some(trimmed.to_string());
                    }
                }
            }
        }
        (router, project_key)
    }

    pub fn read_router_config_from_ks_dir(ks_dir: &Path) -> RouterSection {
        Self::read_router_and_project_key_passive_in_ks_dir(ks_dir, "").0
    }

    /// Fallible variant of [`Self::read_router_config_from_ks_dir`] that propagates secret-store
    /// unlock or decryption failures instead of silently returning an empty `api_key`.
    pub fn try_read_router_config_from_ks_dir(ks_dir: &Path) -> Result<RouterSection> {
        // Settings must retain the saved key even when editing a disabled provider.
        Self::try_read_router_config_with_key_if(ks_dir, |_| true)
    }

    /// Check eligibility against the same configuration used for the request,
    /// before accessing the secret store. Offline work needs no keyring unlock.
    pub fn try_read_router_config_with_key_if(
        ks_dir: &Path,
        needs_key: impl FnOnce(&RouterSection) -> bool,
    ) -> Result<RouterSection> {
        let config_path = ks_dir.join("config.toml");
        let mut router = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .map(|parsed| parsed.router)
            .unwrap_or_default();
        if !needs_key(&router) {
            return Ok(router);
        }
        if let Some(bundle) = secrets::read_secret_bundle_in_ks_dir(ks_dir)? {
            if let Some(ref key) = bundle.global_api_key {
                router.api_key = key.clone();
            }
        }
        Ok(router)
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
        // Migrate any legacy plaintext secrets in `config.toml` before rewriting it.
        secrets::migrate_legacy_secrets_in_ks_dir(ks_dir)?;
        // Only write to the dedicated secret store when a key is supplied or a store already
        // exists in `ks_dir` (keeps `<project_dir>/.keystave/` free of secret store files).
        if !router.api_key.trim().is_empty() || secrets::secret_store_exists_in_ks_dir(ks_dir) {
            secrets::update_secret_bundle_in_ks_dir(ks_dir, |bundle| {
                bundle.set_global_api_key(&router.api_key);
            })?;
        }
        let config_path = ks_dir.join("config.toml");
        let existing = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok());
        let (schema, vault, mcp, agent) = match existing {
            Some(cfg) => (cfg.schema, cfg.vault, cfg.mcp, cfg.agent),
            None => (
                PROJECT_CONFIG_SCHEMA,
                vault_section.clone(),
                McpSection::default(),
                AgentSection::default(),
            ),
        };
        Self::write_sanitized_config_file_in_ks_dir(
            ks_dir,
            &VaultConfigFile {
                schema,
                vault,
                router: router.clone(),
                project_api_keys: std::collections::BTreeMap::new(),
                mcp,
                agent,
            },
        )
    }

    pub fn read_project_api_key_from_ks_dir(ks_dir: &Path, project_id: &str) -> Option<String> {
        Self::try_read_project_api_key_from_ks_dir(ks_dir, project_id)
            .ok()
            .flatten()
    }

    /// Fallible variant of [`Self::read_project_api_key_from_ks_dir`] that propagates secret-store
    /// unlock or decryption failures instead of silently returning `None`.
    pub fn try_read_project_api_key_from_ks_dir(
        ks_dir: &Path,
        project_id: &str,
    ) -> Result<Option<String>> {
        let pid = project_id.trim();
        if pid.is_empty() {
            return Ok(None);
        }
        if let Some(bundle) = secrets::read_secret_bundle_in_ks_dir(ks_dir)? {
            if let Some(key) = bundle.project_api_keys.get(pid) {
                let trimmed = key.trim();
                if !trimmed.is_empty() {
                    return Ok(Some(trimmed.to_string()));
                }
            }
        }
        let legacy = fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .and_then(|cfg| {
                let key = cfg.project_api_keys.get(pid)?.trim();
                (!key.is_empty()).then(|| key.to_string())
            });
        Ok(legacy)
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
        if api_key.trim().is_empty() && !secrets::secret_store_exists_in_ks_dir(ks_dir) {
            let outcome = secrets::migrate_legacy_secrets_in_ks_dir(ks_dir)?;
            if !outcome.migrated {
                return Ok(());
            }
        }
        secrets::update_secret_bundle_in_ks_dir(ks_dir, |bundle| {
            bundle.set_project_api_key(pid, api_key);
        })?;
        Ok(())
    }

    pub fn read_mcp_http_token_from_root(root: &Path) -> Option<String> {
        Self::read_mcp_http_token_from_ks_dir(&root.join(".keystave"))
    }

    pub fn read_mcp_http_token_from_ks_dir(ks_dir: &Path) -> Option<String> {
        Self::try_read_mcp_http_token_from_ks_dir(ks_dir)
            .ok()
            .flatten()
    }

    /// Fallible variant of [`Self::read_mcp_http_token_from_ks_dir`] that propagates secret-store
    /// unlock or decryption failures so callers never mint a fresh token over an unreadable store.
    pub fn try_read_mcp_http_token_from_ks_dir(ks_dir: &Path) -> Result<Option<String>> {
        if let Some(bundle) = secrets::read_secret_bundle_in_ks_dir(ks_dir)? {
            if let Some(ref token) = bundle.mcp_http_token {
                let trimmed = token.trim();
                if !trimmed.is_empty() {
                    return Ok(Some(trimmed.to_string()));
                }
            }
        }
        let legacy = fs::read_to_string(ks_dir.join("config.toml"))
            .ok()
            .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
            .and_then(|cfg| {
                let token = cfg.mcp.http_token.trim();
                (!token.is_empty()).then(|| token.to_string())
            });
        Ok(legacy)
    }

    pub fn write_mcp_http_token_to_root(root: &Path, token: &str) -> Result<()> {
        Self::write_mcp_http_token_to_ks_dir(&root.join(".keystave"), token)
    }

    pub fn has_embedding_api_key_passive_in_ks_dir(ks_dir: &Path) -> bool {
        Self::read_semantic_passive_secrets_in_ks_dir(ks_dir, "").0
    }

    /// Single passive secret-store read returning
    /// `(has_embedding_api_key, embedding_api_key_origin, has_global_byok_key, has_project_byok_key)`
    /// without re-decrypting `secrets.enc` multiple times or triggering OS keyring dialogs.
    pub fn read_semantic_passive_secrets_in_ks_dir(
        ks_dir: &Path,
        project_id: &str,
    ) -> (bool, Option<String>, bool, bool) {
        let Some(bundle) = secrets::read_secret_bundle_in_ks_dir_passive(ks_dir)
            .ok()
            .flatten()
        else {
            return (false, None, false, false);
        };
        let has_emb = bundle
            .embedding_api_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        let emb_origin = if has_emb {
            bundle
                .embedding_api_key_origin
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else {
            None
        };
        let has_global = bundle
            .global_api_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        let pid = project_id.trim();
        let has_proj = !pid.is_empty()
            && bundle
                .project_api_keys
                .get(pid)
                .is_some_and(|k| !k.trim().is_empty());
        (has_emb, emb_origin, has_global, has_proj)
    }

    pub fn try_read_embedding_api_key_from_ks_dir(ks_dir: &Path) -> Result<Option<String>> {
        Ok(Self::try_read_embedding_api_key_with_origin_from_ks_dir(ks_dir)?.map(|(k, _)| k))
    }

    pub fn try_read_embedding_api_key_with_origin_from_ks_dir(
        ks_dir: &Path,
    ) -> Result<Option<(String, Option<String>)>> {
        if let Some(bundle) = secrets::read_secret_bundle_in_ks_dir(ks_dir)? {
            if let Some(ref key) = bundle.embedding_api_key {
                let trimmed = key.trim();
                if !trimmed.is_empty() {
                    let origin = bundle
                        .embedding_api_key_origin
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    return Ok(Some((trimmed.to_string(), origin)));
                }
            }
        }
        Ok(None)
    }

    pub fn write_embedding_api_key_to_ks_dir(ks_dir: &Path, api_key: &str) -> Result<()> {
        Self::write_embedding_api_key_with_origin_to_ks_dir(ks_dir, api_key, None)
    }

    pub fn write_embedding_api_key_with_origin_to_ks_dir(
        ks_dir: &Path,
        api_key: &str,
        origin: Option<&str>,
    ) -> Result<()> {
        if api_key.trim().is_empty() && !secrets::secret_store_exists_in_ks_dir(ks_dir) {
            return Ok(());
        }
        secrets::update_secret_bundle_in_ks_dir(ks_dir, |bundle| {
            bundle.set_embedding_api_key_with_origin(api_key, origin);
        })?;
        Ok(())
    }

    pub fn write_mcp_http_token_to_ks_dir(ks_dir: &Path, token: &str) -> Result<()> {
        secrets::update_secret_bundle_in_ks_dir(ks_dir, |bundle| {
            bundle.set_mcp_http_token(token);
        })?;
        Ok(())
    }

    /// Migrates any legacy plaintext secrets in `<ks_dir>/config.toml` into the dedicated secret
    /// store (`secrets.enc`, or `0600` `secrets.toml` when no OS keyring is available) and scrubs
    /// them from `config.toml`.
    pub fn migrate_legacy_secrets_in_ks_dir(ks_dir: &Path) -> Result<SecretMigrationOutcome> {
        secrets::migrate_legacy_secrets_in_ks_dir(ks_dir)
    }

    /// Returns a non-secret status summary of how credentials are protected for `ks_dir`.
    pub fn secret_storage_status_in_ks_dir(ks_dir: &Path) -> SecretStorageStatus {
        secrets::secret_storage_status_in_ks_dir(ks_dir)
    }

    /// Returns the path to the active secret store file (`secrets.enc` or fallback `secrets.toml`).
    pub fn secret_store_path_in_ks_dir(ks_dir: &Path) -> std::path::PathBuf {
        secrets::secret_store_path_in_ks_dir(ks_dir)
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
        let ks_dir = root.join(".keystave");
        let mut cfg = Self::read_config_for_update_in_ks_dir(&ks_dir)?;
        cfg.vault.default_mode = mode_id.trim().to_string();
        Self::write_sanitized_config_file_in_ks_dir(&ks_dir, &cfg)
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
        // Ensure any unmigrated legacy plaintext secrets in `config.toml` are safely moved to the
        // secret store before rewriting `config.toml` without secret fields.
        secrets::migrate_legacy_secrets_in_ks_dir(ks_dir)?;
        Self::write_sanitized_config_file_in_ks_dir(ks_dir, cfg)
    }

    pub(super) fn write_sanitized_config_file_in_ks_dir(
        ks_dir: &Path,
        cfg: &VaultConfigFile,
    ) -> Result<()> {
        if crate::projects::resolve_keystave_home_dir().is_some_and(|home| home == ks_dir) {
            ensure_private_dir(ks_dir)?;
        } else {
            fs::create_dir_all(ks_dir)?;
        }
        let serialized = toml::to_string_pretty(cfg)?;
        write_private_file_atomic(&ks_dir.join("config.toml"), serialized.as_bytes())?;
        Ok(())
    }
}
