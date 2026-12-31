use std::collections::HashSet;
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
    /// Keep the first occurrence of each ID in configured order. Older files
    /// may specify the active model separately without listing it in models.
    pub fn normalized_models(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        self.models
            .iter()
            .chain(std::iter::once(&self.model))
            .map(|id| id.trim())
            .filter(|id| !id.is_empty() && seen.insert(*id))
            .map(str::to_owned)
            .collect()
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
    String::new()
}
fn default_models() -> Vec<String> {
    Vec::new()
}
fn default_base_url() -> String {
    "http://127.0.0.1:11434/v1".to_string()
}

impl Vault {
    pub fn set_router_config(&mut self, router: RouterSection) -> Result<()> {
        self.check_writable()?;
        Self::write_router_config_to_root(&self.root, &self.config.vault, &router)?;
        self.config.router = router;
        Ok(())
    }

    /// Writes a non-secret per-project `[router]` override to `<project_dir>/.keystave/config.toml`
    /// without ever creating or writing a secret store inside the project directory.
    pub fn set_project_router_override(&mut self, mut router: RouterSection) -> Result<()> {
        self.check_writable()?;
        let ks_dir = self.root.join(".keystave");
        let mut cfg = Self::read_config_for_update_in_ks_dir(&ks_dir)?;
        router.api_key.clear();
        cfg.router = router;
        Self::write_sanitized_config_file_in_ks_dir(&ks_dir, &cfg)?;
        self.config.router = cfg.router;
        Ok(())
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
        let mut cfg = Self::read_config_for_update_in_ks_dir(ks_dir)?;
        if !ks_dir.join("config.toml").try_exists()? {
            cfg.vault = vault_section.clone();
        }
        // Migrate any legacy plaintext secrets in `config.toml` before rewriting it.
        secrets::migrate_legacy_secrets_in_ks_dir(ks_dir)?;
        // Only write to the dedicated secret store when a key is supplied or a store already
        // exists in `ks_dir` (keeps `<project_dir>/.keystave/` free of secret store files).
        if !router.api_key.trim().is_empty() || secrets::secret_store_exists_in_ks_dir(ks_dir) {
            secrets::update_secret_bundle_in_ks_dir(ks_dir, |bundle| {
                bundle.set_global_api_key(&router.api_key);
            })?;
        }
        cfg.router = router.clone();
        Self::write_sanitized_config_file_in_ks_dir(ks_dir, &cfg)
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

    pub(super) fn read_current_config(ks_dir: &Path) -> Result<VaultConfigFile> {
        match fs::read_to_string(ks_dir.join("config.toml")) {
            Ok(raw) => {
                if let Ok(config) = toml::from_str(&raw) {
                    return Ok(config);
                }
                // A newer version may have changed the types of known settings.
                // Preserve its read-only marker without interpreting those values.
                #[derive(Deserialize)]
                struct Header {
                    schema: u32,
                }
                if let Ok(header) = toml::from_str::<Header>(&raw) {
                    if header.schema > PROJECT_CONFIG_SCHEMA {
                        let mut safe: VaultConfigFile =
                            toml::from_str(templates::DEFAULT_CONFIG_TOML)?;
                        safe.schema = header.schema;
                        return Ok(safe);
                    }
                }
                Err(KeystaveError::InvalidInput(
                    "Unable to read the configuration; check config.toml".into(),
                ))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                Ok(toml::from_str(templates::DEFAULT_CONFIG_TOML)?)
            }
            Err(err) => Err(err.into()),
        }
    }

    pub(super) fn check_config_write(ks_dir: &Path, cfg: &VaultConfigFile) -> Result<()> {
        if cfg.schema > PROJECT_CONFIG_SCHEMA {
            return Err(Self::newer_format_error());
        }
        if crate::projects::has_project_vault_markers(ks_dir) {
            if let Some(root) = ks_dir.parent() {
                Self::ensure_project_format_writable(root)?;
            }
        }
        Ok(())
    }

    fn read_config_for_update_in_ks_dir(ks_dir: &Path) -> Result<VaultConfigFile> {
        let cfg = Self::read_current_config(ks_dir)?;
        Self::check_config_write(ks_dir, &cfg)?;
        Ok(cfg)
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
        Self::check_config_write(ks_dir, cfg)?;
        let path = ks_dir.join("config.toml");
        // Keep extensions from the latest disk document, including nested
        // fields. Remove legacy credentials and optional fields omitted by serde.
        let mut current: toml::Table = match fs::read_to_string(&path) {
            Ok(raw) => {
                let existing: VaultConfigFile = toml::from_str(&raw)?;
                if existing.schema > PROJECT_CONFIG_SCHEMA {
                    return Err(Self::newer_format_error());
                }
                toml::from_str(&raw)?
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => toml::Table::new(),
            Err(err) => return Err(err.into()),
        };
        // Old clients could append plaintext keys after any table header.
        // The resulting TOML places them inside that last table.
        strip_legacy_credentials(&mut current);
        for (section, keys) in [
            ("router", &["api_key_env"][..]),
            ("mcp", &["permission"][..]),
            ("agent", &["permission"][..]),
        ] {
            if let Some(table) = current.get_mut(section).and_then(toml::Value::as_table_mut) {
                for key in keys {
                    table.remove(*key);
                }
                if table.is_empty() {
                    current.remove(section);
                }
            }
        }
        for (key, value) in toml::Table::try_from(cfg)? {
            if let (Some(toml::Value::Table(previous)), toml::Value::Table(fields)) =
                (current.get_mut(&key), &value)
            {
                previous.extend(fields.clone());
            } else {
                current.insert(key, value);
            }
        }
        if crate::projects::resolve_keystave_home_dir().is_some_and(|home| home == ks_dir) {
            ensure_private_dir(ks_dir)?;
        } else {
            fs::create_dir_all(ks_dir)?;
        }
        let serialized = toml::to_string_pretty(&current)?;
        write_private_file_atomic(&ks_dir.join("config.toml"), serialized.as_bytes())?;
        Ok(())
    }
}

fn strip_legacy_credentials(table: &mut toml::Table) {
    fn visit(value: &mut toml::Value) {
        match value {
            toml::Value::Table(fields) => strip_legacy_credentials(fields),
            toml::Value::Array(values) => values.iter_mut().for_each(visit),
            _ => {}
        }
    }
    for key in ["api_key", "http_token", "project_api_keys"] {
        table.remove(key);
    }
    for (_, value) in table.iter_mut() {
        visit(value);
    }
}

#[cfg(test)]
mod preservation_tests {
    use super::*;

    #[test]
    fn update_preserves_unknown_values_and_strips_retired_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let file = tmp.path().join(".keystave/config.toml");
        fs::write(
            &file,
            r#"schema = 1
extra = ["a", "b"]
api_key = "legacy-root"
[vault]
ext = 123
api_key = "legacy-appended"
[router]
api_key = "legacy-only"
api_key_env = "RETIRED"
extra = { nested = true }
[project_api_keys]
p = "legacy-project"
[mcp]
http_token = "legacy-mcp"
field = 4.5
[agent]
flag = false
[future]
v = 42
profiles = [{ api_key = "legacy-inline", label = "keep" }]
"#,
        )
        .unwrap();
        vault
            .set_project_router_override(RouterSection {
                model: "offline".into(),
                ..Default::default()
            })
            .unwrap();
        let raw = fs::read_to_string(&file).unwrap();
        let after: toml::Value = toml::from_str(&raw).unwrap();
        assert_eq!(after["extra"][1].as_str(), Some("b"));
        assert_eq!(after["router"]["model"].as_str(), Some("offline"));
        assert_eq!(after["router"]["extra"]["nested"].as_bool(), Some(true));
        assert_eq!(after["vault"]["ext"].as_integer(), Some(123));
        assert_eq!(after["mcp"]["field"].as_float(), Some(4.5));
        assert_eq!(after["agent"]["flag"].as_bool(), Some(false));
        assert_eq!(after["future"]["v"].as_integer(), Some(42));
        assert_eq!(
            after["future"]["profiles"][0]["label"].as_str(),
            Some("keep")
        );
        assert!(!raw.contains("legacy") && !raw.contains("RETIRED"));
        for invalid in ["schema = 999", "bad = ["] {
            fs::write(&file, invalid).unwrap();
            assert!(vault
                .set_project_router_override(RouterSection::default())
                .is_err());
            assert_eq!(vault.config.router.model, "offline");
            assert_eq!(fs::read_to_string(&file).unwrap(), invalid);
        }
    }
}
