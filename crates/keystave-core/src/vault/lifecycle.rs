use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{KeystaveError, Result};
use crate::graph::GraphDb;
use crate::mode::{ModeSchema, BUILTIN_MODE_IDS};
use crate::templates;

use super::paths::{
    atomic_write_string, ensure_managed_keystave_gitignore, write_if_missing,
    write_private_if_missing,
};
use super::{scan_source_tree, LiveProjectFormat, Vault, VaultConfigFile};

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
        if ks_dir.try_exists()? {
            Self::ensure_project_format_writable(&root)?;
        }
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
        let default_pid = crate::projects::generate_unique_project_id(folder_name);
        let default_project_meta = crate::projects::render_project_meta_preserving_extra(
            None,
            &default_pid,
            folder_name,
            "decision_os",
            "",
        )?;
        write_if_missing(&ks_dir.join("project.json"), &default_project_meta)?;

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
        let home = crate::projects::resolve_keystave_home_dir();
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
        Self::ensure_project_format_writable(root)?;
        if let Some(yaml) = Self::library_mode_snapshot(root, mode_id, home_dir)? {
            atomic_write_string(&target, &yaml)?;
        }
        Ok(())
    }

    /// Resolve a missing project snapshot without creating a file before validation.
    pub(super) fn library_mode_snapshot(
        root: &Path,
        mode_id: &str,
        home_dir: Option<&Path>,
    ) -> Result<Option<String>> {
        if BUILTIN_MODE_IDS.contains(&mode_id) {
            return ModeSchema::builtin_snapshot_yaml(mode_id).map(Some);
        }
        if let Some(home) = home_dir {
            let lib_file = home.join("modes").join(format!("{mode_id}.yml"));
            if lib_file.is_file() {
                let raw = fs::read_to_string(&lib_file)?;
                let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
                let resolved =
                    ModeSchema::parse_and_resolve_yaml_with_home(&raw, Some(root), Some(home))?;
                if resolved.read_only_newer_schema {
                    return Err(KeystaveError::InvalidInput(format!(
                        "mode \"{mode_id}\" uses a newer schema version and is read-only"
                    )));
                }
                return resolved
                    .to_flattened_snapshot_yaml(Some(format!("library:{mode_id}@{hash}")))
                    .map(Some);
            }
        }
        Ok(None)
    }

    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        let raw_root = root.as_ref().to_path_buf();
        let root = fs::canonicalize(&raw_root).unwrap_or(raw_root);
        let ks_dir = root.join(".keystave");
        if !ks_dir.exists() {
            return Err(KeystaveError::VaultNotInitialized(root));
        }

        let config = Self::read_current_config(&ks_dir)?;

        let db = if Self::project_uses_newer_format(&root, &config) {
            GraphDb::read_only_projection()?
        } else {
            GraphDb::connect(&ks_dir.join("graph.sqlite"))?
        };

        Self::from_open_graph(root, config, db)
    }

    /// Prepare the same in-memory projection as a cold read-only open. Only
    /// switch on a format marker: a temporary lock or a replaced connection
    /// must never cause an implicit writable reopen of this directory.
    pub fn read_only_after_upgrade(&self) -> Result<Option<Self>> {
        Ok(self.live_project_format()?.projection)
    }

    pub fn live_project_format(&self) -> Result<LiveProjectFormat> {
        if self.db.is_read_only_newer_version() || self.check_writable().is_ok() {
            return Ok(LiveProjectFormat {
                config_unreadable: false,
                projection: None,
            });
        }
        // A partial edit or incompatible value must not interrupt HUD reads.
        // Still check the other markers before querying a possibly newer graph.
        let config = Self::read_current_config(&self.root.join(".keystave"));
        if !Self::project_uses_newer_format(&self.root, config.as_ref().unwrap_or(&self.config))
            && !GraphDb::file_uses_newer_version(&self.root.join(".keystave/graph.sqlite"))?
        {
            return Ok(LiveProjectFormat {
                config_unreadable: config.is_err(),
                projection: None,
            });
        }
        let db = GraphDb::read_only_projection()?;
        let projection = Self::from_open_graph(
            self.root.clone(),
            config.unwrap_or_else(|_| self.config.clone()),
            db,
        )?;
        Ok(LiveProjectFormat {
            config_unreadable: false,
            projection: Some(projection),
        })
    }

    fn from_open_graph(root: PathBuf, config: VaultConfigFile, db: GraphDb) -> Result<Self> {
        let mut vault = Self {
            #[cfg(unix)]
            graph_identity: if db.is_read_only_newer_version() {
                None
            } else {
                Some(Self::graph_file_identity(&root)?)
            },
            root,
            config,
            db,
            mode_cache: std::collections::BTreeMap::new(),
            pending_files: None,
            verified_generation: None,
        };
        if vault.db.is_read_only_newer_version() {
            vault.sync_all()?;
            return Ok(vault);
        }
        vault.recover_interrupted_write()?;
        let _ = ensure_managed_keystave_gitignore(&vault.root.join(".keystave").join(".gitignore"));
        if vault.db.needs_index_rebuild()? {
            vault.reset_and_sync_index(|_, _| Ok(()))?;
            return Ok(vault);
        }
        let generation = vault.db.project_revision()?.generation;
        if vault.db.connection().query_row(
            "SELECT EXISTS (SELECT 1 FROM branches WHERE branch_id != 'main' AND generation_id = '')
                 OR EXISTS (SELECT 1 FROM cases WHERE content_hash='')",
            [],
            |row| row.get::<_, bool>(0),
        )? {
            // Empty identities survive interruption between schema upgrade
            // and replay of the affected branches or cases.
            vault.sync_all()?;
        } else if vault.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM cause_proofs)
                 OR EXISTS(SELECT 1 FROM cause_points)",
            [],
            |row| row.get::<_, bool>(0),
        )? {
            vault.refresh_external_projection()?;
        } else {
            vault.verified_generation = Some(generation);
        }
        Ok(vault)
    }
}
