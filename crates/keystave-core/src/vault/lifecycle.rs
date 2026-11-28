use std::fs;
use std::path::Path;

use crate::error::{KeystaveError, Result};
use crate::format_versions::PROJECT_FORMAT;
use crate::graph::GraphDb;
use crate::mode::{ModeSchema, BUILTIN_MODE_IDS};
use crate::templates;

use super::paths::{
    atomic_write_string, ensure_managed_keystave_gitignore, write_if_missing,
    write_private_if_missing,
};
use super::{scan_source_tree, Vault, VaultConfigFile};

impl Vault {
    pub fn init(root: impl AsRef<Path>) -> Result<Self> {
        let mut vault = Self::init_bare(root)?;
        let cases_dir = vault.root.join(".keystave").join("cases");
        let has_case = fs::read_dir(&cases_dir)?
            .filter_map(|e| e.ok())
            .any(|e| e.path().extension().is_some_and(|x| x == "md"));
        let has_existing_sources = scan_source_tree(&vault.root)
            .map(|scan| !scan.files.is_empty())
            .unwrap_or(false);
        if !has_case && !has_existing_sources {
            let tutorial =
                templates::TUTORIAL_CASE_MD.replace("{{TODAY}}", &crate::clock::local_today());
            let path = cases_dir.join(format!("{}.md", templates::TUTORIAL_CASE_ID));
            atomic_write_string(&path, &tutorial)?;
            vault.sync_file(&path)?;
        }
        Ok(vault)
    }

    pub fn init_bare(root: impl AsRef<Path>) -> Result<Self> {
        let raw_root = root.as_ref().to_path_buf();
        fs::create_dir_all(&raw_root)?;
        let root = fs::canonicalize(&raw_root).unwrap_or(raw_root);
        let ks_dir = root.join(".keystave");
        let modes_dir = ks_dir.join("modes");
        let themes_dir = ks_dir.join("themes");
        let principles_dir = ks_dir.join("principles");
        let cases_dir = ks_dir.join("cases");
        let what_if_dir = ks_dir.join("what-if");

        fs::create_dir_all(&modes_dir)?;
        fs::create_dir_all(&themes_dir)?;
        fs::create_dir_all(&principles_dir)?;
        fs::create_dir_all(&cases_dir)?;
        fs::create_dir_all(&what_if_dir)?;

        ensure_managed_keystave_gitignore(&ks_dir.join(".gitignore"))?;
        write_private_if_missing(&ks_dir.join("config.toml"), templates::DEFAULT_CONFIG_TOML)?;

        let folder_name = root
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("project");
        let default_pid = crate::mcp::generate_unique_project_id(folder_name);
        let default_project_meta = serde_json::to_string_pretty(&serde_json::json!({
            "project_id": default_pid,
            "name": folder_name,
            "mode": "decision_os",
            "description": "",
            "keystave": {
                "format": PROJECT_FORMAT,
                "written_by": env!("CARGO_PKG_VERSION"),
            }
        }))
        .unwrap_or_default();
        write_if_missing(
            &ks_dir.join("project.json"),
            &format!("{default_project_meta}\n"),
        )?;

        for id in BUILTIN_MODE_IDS {
            Self::snapshot_mode_if_missing(&root, id)?;
        }

        write_if_missing(
            &principles_dir.join("core-principles.md"),
            templates::EMPTY_PRINCIPLES_MD,
        )?;

        let mut vault = Self::open(&root)?;
        vault.sync_all()?;
        Ok(vault)
    }

    /// Writes a flattened mode snapshot into `<root>/.keystave/modes/<mode_id>.yml` if missing
    /// (from built-in catalog or `~/.keystave/modes/<mode_id>.yml` library).
    pub fn snapshot_mode_if_missing(root: &Path, mode_id: &str) -> Result<()> {
        let home = crate::mcp::resolve_keystave_home_dir();
        Self::snapshot_mode_if_missing_with_home(root, mode_id, home.as_deref())
    }

    pub fn snapshot_mode_if_missing_with_home(
        root: &Path,
        mode_id: &str,
        home_dir: Option<&Path>,
    ) -> Result<()> {
        let target = root
            .join(".keystave")
            .join("modes")
            .join(format!("{mode_id}.yml"));
        if target.exists() {
            return Ok(());
        }
        if BUILTIN_MODE_IDS.contains(&mode_id) {
            let snap = ModeSchema::builtin_snapshot_yaml(mode_id)?;
            atomic_write_string(&target, &snap)?;
            return Ok(());
        }
        if let Some(home) = home_dir {
            let lib_file = home.join("modes").join(format!("{mode_id}.yml"));
            if lib_file.is_file() {
                let raw = fs::read_to_string(&lib_file)?;
                let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
                let resolved =
                    ModeSchema::parse_and_resolve_yaml_with_home(&raw, Some(root), Some(home))?;
                let snap = resolved
                    .to_flattened_snapshot_yaml(Some(format!("library:{mode_id}@{hash}")))?;
                atomic_write_string(&target, &snap)?;
            }
        }
        Ok(())
    }

    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        let raw_root = root.as_ref().to_path_buf();
        let root = fs::canonicalize(&raw_root).unwrap_or(raw_root);
        let ks_dir = root.join(".keystave");
        if !ks_dir.exists() {
            return Err(KeystaveError::VaultNotInitialized(root));
        }

        let config_path = ks_dir.join("config.toml");
        let config: VaultConfigFile = if config_path.exists() {
            let raw = fs::read_to_string(&config_path)?;
            toml::from_str(&raw)?
        } else {
            toml::from_str(templates::DEFAULT_CONFIG_TOML)?
        };

        let sqlite_path = ks_dir.join("graph.sqlite");
        let db = GraphDb::open(&sqlite_path)?;
        let needs_sync = db.needs_initial_sync;

        let mut vault = Self {
            root,
            config,
            db,
            mode_cache: std::collections::BTreeMap::new(),
        };
        if !vault.is_read_only_newer_format() {
            let _ =
                ensure_managed_keystave_gitignore(&vault.root.join(".keystave").join(".gitignore"));
        }
        if needs_sync {
            vault.sync_all()?;
        }
        Ok(vault)
    }
}
