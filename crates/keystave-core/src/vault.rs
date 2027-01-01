use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{KeystaveError, Result};
use crate::format_versions::{PROJECT_CONFIG_SCHEMA, PROJECT_FORMAT};
use crate::graph::GraphDb;
use crate::mode::ModeSchema;

mod batch;
mod config;
mod identity;
mod lifecycle;
mod modes;
mod mutations;
mod organizer;
mod paths;
mod secrets;
mod source_move;
mod sources;
pub use sources::source_line_bounds;
pub(crate) use sources::SourceSelection;
mod sync;
mod types;
mod undo;
mod what_if;

#[cfg(test)]
mod tests;

pub use config::{
    AgentSection, McpSection, RouterSection, VaultConfigFile, VaultSection,
    AGENT_PERMISSION_LEVELS, DEFAULT_AGENT_PERMISSION,
};
pub(crate) use organizer::ORGANIZER_SUMMARY_CHARS;
pub use organizer::{
    organizer_revision, CorrectionDecision, OrganizerCauseReview, OrganizerContextNode,
    OrganizerContinuation, OrganizerCorrection, OrganizerEdge, OrganizerEvidence, OrganizerHistory,
    OrganizerJunctions, OrganizerLink, OrganizerMatches, OrganizerNode, OrganizerProposal,
    OrganizerResult, OrganizerReviewEvidence, OrganizerState,
};
pub use paths::scan_source_tree;
pub(crate) use paths::{atomic_write_string, ensure_private_dir, write_private_file_atomic};
pub use secrets::{
    validate_api_key_env_name, SecretMigrationOutcome, SecretStorageBackend, SecretStorageStatus,
    ENCRYPTED_SECRETS_FILE, FALLBACK_SECRETS_FILE,
};
pub use source_move::{rename_new, source_tree_hash};
pub use types::{
    DistillPrincipleResponse, ModeChangePreview, RebuildStats, SourceTreeScan, UndoResponse,
    UpsertCaseRequest, UpsertCaseResponse, UpsertPrincipleInput,
};
pub use what_if::WhatIfTarget;

/// A bad live config can recover without replacing the open connection.
/// An actual upgrade requires a separate, permanent read-only projection.
pub struct LiveProjectFormat {
    pub config_unreadable: bool,
    pub projection: Option<Vault>,
}

pub struct Vault {
    // A moved project can leave a valid connection to a different database.
    // Never write files beside a replacement index through that connection.
    #[cfg(unix)]
    graph_identity: Option<(u64, u64)>,

    pending_files: Option<batch::FileBatch>,
    // A different client can commit different proof decisions without
    // changing either the Markdown or the indexed proof format.
    verified_generation: Option<u64>,
    pub(super) root: PathBuf,
    pub(super) config: VaultConfigFile,
    pub(super) db: GraphDb,
    pub(super) mode_cache: std::collections::BTreeMap<String, (blake3::Hash, ModeSchema)>,
}

impl Vault {
    /// Reads the single project-level domain mode ID from `.keystave/project.json` (falling back to
    /// `config.vault.default_mode`).
    pub fn active_mode_id(&self) -> String {
        Self::project_mode(
            &crate::projects::read_project_metadata(&self.root),
            &self.config,
        )
        .to_string()
    }

    fn project_mode<'a>(meta: &'a serde_json::Value, config: &'a VaultConfigFile) -> &'a str {
        meta.get("mode")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&config.vault.default_mode)
    }

    #[cfg(unix)]
    fn graph_file_identity(root: &Path) -> Result<(u64, u64)> {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::metadata(root.join(".keystave/graph.sqlite"))?;
        Ok((meta.dev(), meta.ino()))
    }

    /// Whether any project persistence artifact (`graph.sqlite`, `project.json`, `config.toml`, or
    /// the active `.keystave/modes/<id>.yml`) declares a format/schema version higher than this build.
    pub fn is_read_only_newer_format(&self) -> bool {
        self.check_writable().is_err()
    }

    /// Sidecar writers (settings, sessions, plugins) have no live Vault. Never
    /// initialize a missing graph, run migrations or touch Markdown to check it.
    pub fn ensure_project_format_writable(root: &Path) -> Result<()> {
        Self::check_current_files(root)?;
        Self::check_graph_file(root)
    }

    /// A fast reader may use the on-disk graph only if the surrounding
    /// project still has a compatible format. Otherwise use the live vault.
    pub fn open_compatible_graph_read_only(root: &Path) -> Result<GraphDb> {
        Self::check_current_files(root)?;
        GraphDb::open_read_only(&root.join(".keystave/graph.sqlite"))
    }

    fn check_graph_file(root: &Path) -> Result<()> {
        if GraphDb::file_uses_newer_version(&root.join(".keystave/graph.sqlite"))? {
            return Err(Self::newer_format_error());
        }
        Ok(())
    }

    fn newer_format_error() -> KeystaveError {
        KeystaveError::InvalidInput(
            "Project was written by a newer version of Keystave and is opened read-only; upgrade Keystave to modify it.".into(),
        )
    }

    fn check_current_files(root: &Path) -> Result<()> {
        // Classify only errors reading this file. A lock, graph or Markdown
        // error must still fail a read tool, even while config is being edited.
        let config = Self::read_current_config(&root.join(".keystave"))
            .map_err(|_| KeystaveError::UnreadableProjectConfig)?;
        if Self::project_uses_newer_format(root, &config) {
            return Err(Self::newer_format_error());
        }
        Ok(())
    }

    pub(crate) fn project_uses_newer_format(root: &Path, config: &VaultConfigFile) -> bool {
        let meta = crate::projects::read_project_metadata(root);
        config.schema > PROJECT_CONFIG_SCHEMA
            || (!meta.is_object()
                && root
                    .join(".keystave/project.json")
                    .try_exists()
                    .unwrap_or(true))
            || meta.get("keystave").is_some_and(|header| {
                !header.is_object()
                    || header.get("format").is_some_and(|v| {
                        v.as_u64()
                            .is_none_or(|version| version > u64::from(PROJECT_FORMAT))
                    })
            })
            || Self::mode_uses_newer_schema(root, Self::project_mode(&meta, config))
    }

    pub(crate) fn mode_uses_newer_schema(root: &Path, id: &str) -> bool {
        // Flattened snapshots start with a plain integer schema header. Re-read it on
        // every sync without resolving all kinds. Other YAML and library modes use
        // the normal loader, including files with comments or reordered keys.
        let path = root.join(".keystave/modes").join(format!("{id}.yml"));
        if let Ok(raw) = fs::read_to_string(path) {
            if let Some(version) = raw
                .lines()
                .next()
                .and_then(|line| line.strip_prefix("schema: "))
                .and_then(|value| value.parse::<u32>().ok())
            {
                return version > crate::MODE_SCHEMA;
            }
            // A newer schema may also change the shape of kinds. Its header
            // must work independently of the full, potentially older decoder.
            #[derive(serde::Deserialize)]
            struct Header {
                schema: u64,
            }
            if let Ok(header) = serde_yaml::from_str::<Header>(&raw) {
                if header.schema > u64::from(crate::MODE_SCHEMA) {
                    return true;
                }
            }
        }
        ModeSchema::load_from_vault(root, id).is_ok_and(|schema| schema.read_only_newer_schema)
    }

    pub(super) fn check_writable(&self) -> Result<()> {
        if self.db.is_read_only_newer_version() {
            return Err(Self::newer_format_error());
        }
        #[cfg(unix)]
        if self.graph_identity != Some(Self::graph_file_identity(&self.root)?) {
            return Err(KeystaveError::InvalidInput(
                "Project database was replaced. Reopen the project before writing.".into(),
            ));
        }
        #[cfg(not(unix))]
        Self::check_graph_file(&self.root)?;
        self.db.check_index_version()?;
        Self::check_current_files(&self.root)
    }

    pub fn active_mode_schema(&mut self) -> Result<ModeSchema> {
        let mode_id = self.active_mode_id();
        self.get_mode_schema(&mode_id)
    }

    pub fn invalidate_mode_cache(&mut self) {
        self.mode_cache.clear();
    }

    pub(super) fn get_mode_schema(&mut self, mode_id: &str) -> Result<ModeSchema> {
        // Another client may replace the project's snapshot under the same mode ID.
        // Inherited and library modes can depend on files outside this snapshot.
        let path = self
            .root
            .join(".keystave/modes")
            .join(format!("{mode_id}.yml"));
        if let Ok(raw) = fs::read_to_string(path) {
            let hash = blake3::hash(raw.as_bytes());
            if let Some((cached, schema)) = self.mode_cache.get(mode_id) {
                if hash == *cached {
                    return Ok(schema.clone());
                }
            }
            if let Ok(schema) = ModeSchema::parse_and_resolve_yaml(&raw, Some(&self.root)) {
                if schema.extends.is_none() {
                    self.mode_cache
                        .insert(mode_id.to_string(), (hash, schema.clone()));
                }
                return Ok(schema);
            }
        }
        ModeSchema::load_from_vault(&self.root, mode_id)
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
