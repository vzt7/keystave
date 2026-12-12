use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{KeystaveError, Result};
use crate::format_versions::{PROJECT_CONFIG_SCHEMA, PROJECT_FORMAT};
use crate::graph::GraphDb;
use crate::mode::ModeSchema;

mod config;
mod lifecycle;
mod modes;
mod mutations;
mod paths;
mod secrets;
mod sources;
mod sync;
mod types;
mod what_if;

#[cfg(test)]
mod tests;

pub use config::{
    AgentSection, McpSection, RouterSection, VaultConfigFile, VaultSection,
    AGENT_PERMISSION_LEVELS, DEFAULT_AGENT_PERMISSION,
};
pub use paths::scan_source_tree;
pub(crate) use paths::{ensure_private_dir, write_private_file_atomic};
pub use secrets::{
    validate_api_key_env_name, SecretMigrationOutcome, SecretStorageBackend, SecretStorageStatus,
    ENCRYPTED_SECRETS_FILE, FALLBACK_SECRETS_FILE,
};
pub use types::{
    ModeChangePreview, RebuildStats, SourceTreeScan, UndoResponse, UpsertCaseRequest,
    UpsertCaseResponse, UpsertPrincipleInput,
};

pub struct Vault {
    pub(super) root: PathBuf,
    pub(super) config: VaultConfigFile,
    pub(super) db: GraphDb,
    pub(super) mode_cache: std::collections::BTreeMap<String, ModeSchema>,
}

impl Vault {
    /// Reads the single project-level domain mode ID from `.keystave/project.json` (falling back to
    /// `config.vault.default_mode`).
    pub fn active_mode_id(&self) -> String {
        let meta_path = self.root.join(".keystave").join("project.json");
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(m) = val
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return m.to_string();
                }
            }
        }
        self.config.vault.default_mode.clone()
    }

    /// Whether any project persistence artifact (`graph.sqlite`, `project.json`, `config.toml`, or
    /// the active `.keystave/modes/<id>.yml`) declares a format/schema version higher than this build.
    pub fn is_read_only_newer_format(&self) -> bool {
        if self.db.is_read_only_newer_version() || self.config.schema > PROJECT_CONFIG_SCHEMA {
            return true;
        }
        let meta_path = self.root.join(".keystave").join("project.json");
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(fmt_ver) = val
                    .get("keystave")
                    .and_then(|k| k.get("format"))
                    .and_then(|f| f.as_u64())
                {
                    if fmt_ver > PROJECT_FORMAT as u64 {
                        return true;
                    }
                }
            }
        }
        let mode_id = self.active_mode_id();
        ModeSchema::load_from_vault(&self.root, &mode_id)
            .is_ok_and(|schema| schema.read_only_newer_schema)
    }

    pub(super) fn check_writable(&self) -> Result<()> {
        if self.is_read_only_newer_format() {
            return Err(KeystaveError::InvalidInput(
                "Project was written by a newer version of Keystave and is opened read-only; upgrade Keystave to modify it.".to_string(),
            ));
        }
        Ok(())
    }

    pub fn active_mode_schema(&mut self) -> Result<ModeSchema> {
        let mode_id = self.active_mode_id();
        self.get_mode_schema(&mode_id)
    }

    pub fn invalidate_mode_cache(&mut self) {
        self.mode_cache.clear();
    }

    pub(super) fn get_mode_schema(&mut self, mode_id: &str) -> Result<ModeSchema> {
        if let Some(s) = self.mode_cache.get(mode_id) {
            return Ok(s.clone());
        }
        let s = ModeSchema::load_from_vault(&self.root, mode_id)?;
        self.mode_cache.insert(mode_id.to_string(), s.clone());
        Ok(s)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn config(&self) -> &VaultConfigFile {
        &self.config
    }

    pub fn db(&self) -> &GraphDb {
        &self.db
    }

    pub fn db_mut(&mut self) -> &mut GraphDb {
        &mut self.db
    }
}
