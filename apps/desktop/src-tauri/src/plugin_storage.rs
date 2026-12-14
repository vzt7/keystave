//! Host-managed layered persistence for Keystave's bundled plugins:
//! - Global preferences (`~/.keystave/plugins.json`): `enabled_map`, global settings & global KV.
//! - Optional per-project overrides (`<project root>/.keystave/plugin-state.json`): gitignored
//!   project settings overrides & project-scoped KV.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const GLOBAL_PLUGIN_STATE_FILE: &str = "plugins.json";
pub const PROJECT_PLUGIN_STATE_FILE: &str = ".keystave/plugin-state.json";
pub const PLUGIN_STORAGE_VERSION: u32 = 1;
pub const MAX_PLUGIN_STORAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_PLUGIN_ID_CHARS: usize = 80;
const MAX_ENTRY_KEY_CHARS: usize = 128;

fn default_version() -> u32 {
    PLUGIN_STORAGE_VERSION
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GlobalPluginStateFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub enabled_map: BTreeMap<String, bool>,
    #[serde(default)]
    pub settings: BTreeMap<String, BTreeMap<String, Value>>,
    #[serde(default)]
    pub kv: BTreeMap<String, BTreeMap<String, Value>>,
}

impl Default for GlobalPluginStateFile {
    fn default() -> Self {
        Self {
            version: PLUGIN_STORAGE_VERSION,
            enabled_map: BTreeMap::new(),
            settings: BTreeMap::new(),
            kv: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectPluginStateFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub settings: BTreeMap<String, BTreeMap<String, Value>>,
    #[serde(default)]
    pub kv: BTreeMap<String, BTreeMap<String, Value>>,
}

impl Default for ProjectPluginStateFile {
    fn default() -> Self {
        Self {
            version: PLUGIN_STORAGE_VERSION,
            settings: BTreeMap::new(),
            kv: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PluginStateBundle {
    pub global: GlobalPluginStateFile,
    pub project: ProjectPluginStateFile,
    pub project_id: Option<String>,
}

fn validate_plugin_id(plugin_id: &str) -> Result<()> {
    let valid = !plugin_id.is_empty()
        && plugin_id.len() <= MAX_PLUGIN_ID_CHARS
        && !plugin_id.contains("..")
        && !plugin_id.starts_with('.')
        && !plugin_id.ends_with('.')
        && plugin_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !valid {
        bail!("invalid plugin id '{plugin_id}'");
    }
    Ok(())
}

fn validate_entry_key(key: &str) -> Result<()> {
    if key.is_empty()
        || key.len() > MAX_ENTRY_KEY_CHARS
        || key.chars().any(|c| c.is_control() || c == '\0')
    {
        bail!("invalid plugin storage key '{key}'");
    }
    Ok(())
}

fn validate_nested_maps(
    label: &str,
    map: &BTreeMap<String, BTreeMap<String, Value>>,
) -> Result<()> {
    for (plugin_id, entries) in map {
        validate_plugin_id(plugin_id).with_context(|| format!("in {label}"))?;
        for (key, val) in entries {
            validate_entry_key(key).with_context(|| format!("in {label} for '{plugin_id}'"))?;
            // Reject raw API keys accidentally pasted into `ext.semantic-recall.apiKeyEnv`
            // before persisting plaintext JSON to `~/.keystave/plugins.json`.
            if plugin_id == keystave_core::SEMANTIC_RECALL_PLUGIN_ID
                && (key == "apiKeyEnv" || key == "api_key_env")
            {
                if let Some(raw_env) = val.as_str() {
                    keystave_core::validate_api_key_env_name(raw_env)
                        .with_context(|| format!("in {label} for '{plugin_id}.{key}'"))?;
                }
            }
        }
    }
    Ok(())
}

fn normalize_and_validate_global(state: &GlobalPluginStateFile) -> Result<GlobalPluginStateFile> {
    let mut normalized = state.clone();
    normalized.version = PLUGIN_STORAGE_VERSION;
    for plugin_id in normalized.enabled_map.keys() {
        validate_plugin_id(plugin_id).context("in enabled_map")?;
    }
    normalized.settings.retain(|_, entries| !entries.is_empty());
    normalized.kv.retain(|_, entries| !entries.is_empty());
    validate_nested_maps("settings", &normalized.settings)?;
    validate_nested_maps("kv", &normalized.kv)?;
    Ok(normalized)
}

fn normalize_and_validate_project(
    state: &ProjectPluginStateFile,
) -> Result<ProjectPluginStateFile> {
    let mut normalized = state.clone();
    normalized.version = PLUGIN_STORAGE_VERSION;
    normalized.settings.retain(|_, entries| !entries.is_empty());
    normalized.kv.retain(|_, entries| !entries.is_empty());
    validate_nested_maps("project settings", &normalized.settings)?;
    validate_nested_maps("project kv", &normalized.kv)?;
    Ok(normalized)
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let payload = serde_json::to_vec_pretty(value)?;
    if payload.len() > MAX_PLUGIN_STORAGE_BYTES {
        bail!("plugin state exceeds maximum allowed size of {MAX_PLUGIN_STORAGE_BYTES} bytes");
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        "{}.tmp-{}-{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("plugin-state.json"),
        std::process::id(),
        nanos
    );
    let tmp_path = path.with_file_name(tmp_name);
    let write_res = (|| -> Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(&payload)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&tmp_path, path)?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

pub fn global_file_path(home_dir: &Path) -> PathBuf {
    home_dir.join(GLOBAL_PLUGIN_STATE_FILE)
}

pub fn project_file_path(project_root: &Path) -> PathBuf {
    project_root.join(PROJECT_PLUGIN_STATE_FILE)
}

pub fn load_global(home_dir: &Path) -> Result<GlobalPluginStateFile> {
    let path = global_file_path(home_dir);
    let raw = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(GlobalPluginStateFile::default())
        }
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let parsed: GlobalPluginStateFile =
        serde_json::from_str(&raw).with_context(|| format!("parsing {}", path.display()))?;
    normalize_and_validate_global(&parsed)
}

pub fn save_global(home_dir: &Path, state: &GlobalPluginStateFile) -> Result<()> {
    let normalized = normalize_and_validate_global(state)?;
    write_json_atomic(&global_file_path(home_dir), &normalized)
}

pub fn load_project(project_root: &Path) -> Result<ProjectPluginStateFile> {
    let path = project_file_path(project_root);
    let raw = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ProjectPluginStateFile::default())
        }
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let parsed: ProjectPluginStateFile =
        serde_json::from_str(&raw).with_context(|| format!("parsing {}", path.display()))?;
    normalize_and_validate_project(&parsed)
}

pub fn save_project(project_root: &Path, state: &ProjectPluginStateFile) -> Result<()> {
    let normalized = normalize_and_validate_project(state)?;
    let path = project_file_path(project_root);
    if normalized.settings.is_empty() && normalized.kv.is_empty() {
        match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => return Ok(()),
        }
    }
    write_json_atomic(&path, &normalized)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_files_load_empty_defaults_and_round_trip() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let home = tmp.path().join("home");
        let project = tmp.path().join("proj");

        assert_eq!(
            load_global(&home).unwrap(),
            GlobalPluginStateFile::default()
        );
        assert_eq!(
            load_project(&project).unwrap(),
            ProjectPluginStateFile::default()
        );

        let mut global = GlobalPluginStateFile::default();
        global.enabled_map.insert("ext.risk-radar".into(), true);
        global
            .settings
            .entry("ext.risk-radar".into())
            .or_default()
            .insert("criticalThreshold".into(), json!(75));
        global
            .kv
            .entry("ext.risk-radar".into())
            .or_default()
            .insert("lastSeen".into(), json!("2026-11-29"));
        save_global(&home, &global).unwrap();
        assert_eq!(load_global(&home).unwrap(), global);
        assert!(global_file_path(&home).is_file());

        let mut proj = ProjectPluginStateFile::default();
        proj.settings
            .entry("ext.risk-radar".into())
            .or_default()
            .insert("criticalThreshold".into(), json!(55));
        proj.kv
            .entry("ext.risk-radar".into())
            .or_default()
            .insert("pinnedCase".into(), json!("01-kickoff"));
        save_project(&project, &proj).unwrap();
        assert_eq!(load_project(&project).unwrap(), proj);
        assert!(project_file_path(&project).is_file());

        // Saving empty project state removes the file cleanly.
        save_project(&project, &ProjectPluginStateFile::default()).unwrap();
        assert!(!project_file_path(&project).exists());
    }

    #[test]
    fn invalid_ids_and_oversized_payloads_are_rejected() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let mut bad = GlobalPluginStateFile::default();
        bad.enabled_map.insert("../escape".into(), true);
        assert!(save_global(tmp.path(), &bad).is_err());

        let mut huge = GlobalPluginStateFile::default();
        huge.kv.entry("ext.test".into()).or_default().insert(
            "blob".into(),
            json!("x".repeat(MAX_PLUGIN_STORAGE_BYTES + 128)),
        );
        assert!(save_global(tmp.path(), &huge).is_err());
        assert!(!global_file_path(tmp.path()).exists());
    }

    #[test]
    fn semantic_recall_api_key_env_rejects_raw_secret_strings() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let mut bad = GlobalPluginStateFile::default();
        bad.settings
            .entry("ext.semantic-recall".into())
            .or_default()
            .insert("apiKeyEnv".into(), json!("sk-raw-secret-key"));
        assert!(
            save_global(tmp.path(), &bad).is_err(),
            "raw API key pasted into apiKeyEnv must be refused by host persistence"
        );
        assert!(!global_file_path(tmp.path()).exists());

        let mut good = GlobalPluginStateFile::default();
        good.settings
            .entry("ext.semantic-recall".into())
            .or_default()
            .insert("apiKeyEnv".into(), json!("OPENAI_API_KEY"));
        save_global(tmp.path(), &good).expect("valid env var name saves cleanly");
    }
}
