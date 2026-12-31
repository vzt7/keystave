//! Host-managed layered persistence for Keystave's bundled plugins:
//! - Global preferences (`~/.keystave/plugins.json`): `enabled_map`, global settings & global KV.
//! - Optional per-project overrides (`<project root>/.keystave/plugin-state.json`): gitignored
//!   project settings overrides & project-scoped KV.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use keystave_core::{
    LOCAL_SOURCE_INDEX_CONSENT_SETTING, SEMANTIC_RECALL_PLUGIN_ID, SOURCE_INDEX_CONSENT_SETTING,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const GLOBAL_PLUGIN_STATE_FILE: &str = "plugins.json";
const GLOBAL_PLUGIN_STATE_LOCK_FILE: &str = "plugins.json.lock";
pub const PROJECT_PLUGIN_STATE_FILE: &str = ".keystave/plugin-state.json";
use keystave_core::format_versions::PLUGIN_STORAGE_VERSION;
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
    #[serde(default, alias = "enabledMap")]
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
    #[serde(default)]
    pub global_unavailable: bool,
    #[serde(default)]
    pub project_unavailable: bool,
    pub project_id: Option<String>,
    pub project_root: Option<String>,
}

/// Keep compatible extensions on disk only. A stale webview snapshot cannot
/// supply or remove them, and a consent merge retains the same fields.
#[derive(Default, Serialize, Deserialize)]
struct Stored<T> {
    #[serde(flatten)]
    state: T,
    #[serde(flatten)]
    extensions: BTreeMap<String, Value>,
}

fn read_stored<T: serde::de::DeserializeOwned + Default>(path: &Path) -> Result<Stored<T>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Stored::default()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    serde_json::from_slice(&bytes).with_context(|| format!("parsing {}", path.display()))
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

const SEMANTIC_GLOBAL_ONLY_KEYS: &[&str] = &[
    "provider",
    "baseUrl",
    "base_url",
    "model",
    "apiKeyEnv",
    "api_key_env",
    "reuseByokKey",
    "reuse_byok_key",
    "autoIndex",
    "auto_index",
    LOCAL_SOURCE_INDEX_CONSENT_SETTING,
    SOURCE_INDEX_CONSENT_SETTING,
];

fn validate_and_sanitize_nested_maps(
    label: &str,
    map: &mut BTreeMap<String, BTreeMap<String, Value>>,
    is_project_scope: bool,
    strict: bool,
) -> Result<()> {
    for (plugin_id, entries) in map.iter_mut() {
        validate_plugin_id(plugin_id).with_context(|| format!("in {label}"))?;
        let mut keys_to_drop: Vec<String> = Vec::new();
        for (key, val) in entries.iter() {
            validate_entry_key(key).with_context(|| format!("in {label} for '{plugin_id}'"))?;
            if plugin_id == SEMANTIC_RECALL_PLUGIN_ID {
                // Security invariant (P0-2): project-local `.keystave/plugin-state.json` must NEVER
                // control semantic endpoint, provider, model, or credential selection.
                if is_project_scope && SEMANTIC_GLOBAL_ONLY_KEYS.contains(&key.as_str()) {
                    if strict {
                        bail!(
                            "in {label}: '{plugin_id}.{key}' may only be configured in global plugin settings"
                        );
                    }
                    keys_to_drop.push(key.clone());
                    continue;
                }
                // Reject raw API keys accidentally pasted into `ext.semantic-recall.apiKeyEnv`
                // before persisting plaintext JSON to `~/.keystave/plugins.json`. On load, strip
                // malformed entries instead of failing the entire plugin-state hydration.
                if key == "apiKeyEnv" || key == "api_key_env" {
                    if let Some(raw_env) = val.as_str() {
                        if let Err(err) = keystave_core::validate_api_key_env_name(raw_env) {
                            if strict {
                                return Err(err).with_context(|| {
                                    format!("in {label} for '{plugin_id}.{key}'")
                                });
                            }
                            keys_to_drop.push(key.clone());
                            continue;
                        }
                    }
                }
                // Reject userinfo (`user:pass@host`), query strings, fragments, backslashes, or
                // whitespace in `baseUrl` so credentials never land in plaintext `plugins.json`.
                if key == "baseUrl" || key == "base_url" {
                    if let Some(raw_url) = val.as_str() {
                        let trimmed = raw_url.trim();
                        if !trimmed.is_empty()
                            && keystave_core::normalize_base_url(
                                keystave_core::SemanticProviderKind::OpenaiCompat,
                                trimmed,
                            )
                            .is_err()
                        {
                            if strict {
                                bail!(
                                    "in {label} for '{plugin_id}.{key}': must be a valid http(s):// URL without userinfo, query strings, fragments, or whitespace"
                                );
                            }
                            keys_to_drop.push(key.clone());
                            continue;
                        }
                    }
                }
            }
        }
        for k in keys_to_drop {
            entries.remove(&k);
        }
    }
    map.retain(|_, entries| !entries.is_empty());
    Ok(())
}

fn check_version(version: u32) -> Result<()> {
    if version > PLUGIN_STORAGE_VERSION {
        bail!("Plugin state version {version} is newer than this build and is read-only");
    }
    Ok(())
}

fn normalize_and_validate_global(
    state: &GlobalPluginStateFile,
    strict: bool,
) -> Result<GlobalPluginStateFile> {
    check_version(state.version)?;
    let mut normalized = state.clone();
    normalized.version = PLUGIN_STORAGE_VERSION;
    for plugin_id in normalized.enabled_map.keys() {
        validate_plugin_id(plugin_id).context("in enabled_map")?;
    }
    normalized.settings.retain(|_, entries| !entries.is_empty());
    normalized.kv.retain(|_, entries| !entries.is_empty());
    validate_and_sanitize_nested_maps("settings", &mut normalized.settings, false, strict)?;
    validate_and_sanitize_nested_maps("kv", &mut normalized.kv, false, strict)?;
    Ok(normalized)
}

fn normalize_and_validate_project(
    state: &ProjectPluginStateFile,
    strict: bool,
) -> Result<ProjectPluginStateFile> {
    check_version(state.version)?;
    let mut normalized = state.clone();
    normalized.version = PLUGIN_STORAGE_VERSION;
    normalized.settings.retain(|_, entries| !entries.is_empty());
    normalized.kv.retain(|_, entries| !entries.is_empty());
    validate_and_sanitize_nested_maps("project settings", &mut normalized.settings, true, strict)?;
    validate_and_sanitize_nested_maps("project kv", &mut normalized.kv, true, strict)?;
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
    Ok(load_global_unlocked(home_dir)?.state)
}

fn load_global_unlocked(home_dir: &Path) -> Result<Stored<GlobalPluginStateFile>> {
    if keystave_core::is_untrusted_project_ks_home(home_dir, None) {
        return Ok(Stored::default());
    }
    let mut stored = read_stored(&global_file_path(home_dir))?;
    stored.state = normalize_and_validate_global(&stored.state, false)?;
    Ok(stored)
}

pub fn save_global(home_dir: &Path, state: &GlobalPluginStateFile) -> Result<()> {
    let _lock = GlobalPluginStateLock::acquire(home_dir)?;
    // A generic snapshot cannot create grants, erase another process's grants,
    // or copy a local grant into the external provider's consent map.
    let mut current = load_global_unlocked(home_dir)?;
    let mut merged = state.clone();
    let settings = merged
        .settings
        .entry(SEMANTIC_RECALL_PLUGIN_ID.into())
        .or_default();
    for key in [
        LOCAL_SOURCE_INDEX_CONSENT_SETTING,
        SOURCE_INDEX_CONSENT_SETTING,
    ] {
        settings.remove(key);
        if let Some(marker) = current
            .state
            .settings
            .get(SEMANTIC_RECALL_PLUGIN_ID)
            .and_then(|s| s.get(key))
        {
            settings.insert(key.into(), marker.clone());
        }
    }
    current.state = merged;
    save_global_unlocked(home_dir, current)?;
    Ok(())
}

fn save_global_unlocked(
    home_dir: &Path,
    mut stored: Stored<GlobalPluginStateFile>,
) -> Result<GlobalPluginStateFile> {
    if keystave_core::is_untrusted_project_ks_home(home_dir, None) {
        bail!("Refusing to persist global plugin state inside a project directory");
    }
    stored.state = normalize_and_validate_global(&stored.state, true)?;
    write_json_atomic(&global_file_path(home_dir), &stored)?;
    Ok(stored.state)
}

/// Check the confirmation's provider and merge the matching grant under the
/// same cross-process lock. Report when a saved project opt-in became effective.
pub fn merge_global_semantic_source_consent(
    home_dir: &Path,
    project_root: &Path,
    builtin: bool,
) -> Result<(GlobalPluginStateFile, bool)> {
    let _lock = GlobalPluginStateLock::acquire(home_dir)?;
    let previous = keystave_core::load_semantic_config(home_dir, Some(project_root));
    if (previous.provider == keystave_core::SemanticProviderKind::Builtin) != builtin {
        bail!("Embedding provider changed before source-index consent was saved");
    }
    let key = if builtin {
        LOCAL_SOURCE_INDEX_CONSENT_SETTING
    } else {
        SOURCE_INDEX_CONSENT_SETTING
    };
    let mut stored = load_global_unlocked(home_dir)?;
    let root_key = keystave_core::canonical_or_logical_path(project_root)
        .to_string_lossy()
        .into_owned();
    let semantic = stored
        .state
        .settings
        .entry(SEMANTIC_RECALL_PLUGIN_ID.to_string())
        .or_default();
    let marker = semantic
        .entry(key.to_string())
        .or_insert_with(|| serde_json::json!({}));
    if !marker.is_object() {
        *marker = serde_json::json!({});
    }
    marker
        .as_object_mut()
        .expect("source consent marker is normalized to an object")
        .insert(root_key, serde_json::Value::Bool(true));
    let state = save_global_unlocked(home_dir, stored)?;
    let next = keystave_core::load_semantic_config(home_dir, Some(project_root));
    Ok((state, previous.index_sources != next.index_sources))
}

struct GlobalPluginStateLock {
    file: File,
}

impl GlobalPluginStateLock {
    fn acquire(home_dir: &Path) -> Result<Self> {
        if keystave_core::is_untrusted_project_ks_home(home_dir, None) {
            bail!("Refusing to create global plugin state lock inside a project directory");
        }
        fs::create_dir_all(home_dir)?;
        let path = home_dir.join(GLOBAL_PLUGIN_STATE_LOCK_FILE);
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&path)?;
        lock_global_plugin_state_file(&file)?;
        Ok(Self { file })
    }
}

impl Drop for GlobalPluginStateLock {
    fn drop(&mut self) {
        unlock_global_plugin_state_file(&self.file);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn lock_global_plugin_state_file(file: &File) -> std::io::Result<()> {
    rustix::fs::flock(file, rustix::fs::FlockOperation::LockExclusive)
        .map_err(|err| std::io::Error::from_raw_os_error(err.raw_os_error()))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn unlock_global_plugin_state_file(file: &File) {
    let _ = rustix::fs::flock(file, rustix::fs::FlockOperation::Unlock);
}

#[cfg(target_os = "windows")]
fn lock_global_plugin_state_file(file: &File) -> std::io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{LockFileEx, LOCKFILE_EXCLUSIVE_LOCK};
    use windows_sys::Win32::System::IO::OVERLAPPED;

    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    let result = unsafe {
        LockFileEx(
            file.as_raw_handle() as _,
            LOCKFILE_EXCLUSIVE_LOCK,
            0,
            1,
            0,
            &mut overlapped,
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn unlock_global_plugin_state_file(file: &File) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::UnlockFileEx;
    use windows_sys::Win32::System::IO::OVERLAPPED;

    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    unsafe {
        let _ = UnlockFileEx(file.as_raw_handle() as _, 0, 1, 0, &mut overlapped);
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn lock_global_plugin_state_file(_file: &File) -> std::io::Result<()> {
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn unlock_global_plugin_state_file(_file: &File) {}

pub fn load_project(project_root: &Path) -> Result<ProjectPluginStateFile> {
    let stored = read_stored(&project_file_path(project_root))?;
    normalize_and_validate_project(&stored.state, false)
}

pub fn save_project(project_root: &Path, state: &ProjectPluginStateFile) -> Result<()> {
    let normalized = normalize_and_validate_project(state, true)?;
    keystave_core::Vault::ensure_project_format_writable(project_root)?;
    let path = project_file_path(project_root);
    let dir = project_root.join(".keystave");
    fs::create_dir_all(&dir)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("plugin-state.json.lock"))?;
    lock.lock()?;
    // Check the latest bytes under the same lock even for a reset or a stale v1 client.
    keystave_core::Vault::ensure_project_format_writable(project_root)?;
    let mut stored = read_stored(&path)?;
    normalize_and_validate_project(&stored.state, false)?;
    if normalized.settings.is_empty() && normalized.kv.is_empty() && stored.extensions.is_empty() {
        match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => return Ok(()),
        }
    }
    stored.state = normalized;
    write_json_atomic(&path, &stored)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compatible_extensions_survive_stale_saves_consent_and_project_reset() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        let root = temp.path().join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(root.join(".keystave")).unwrap();
        let global_path = global_file_path(&home);
        let project_path = project_file_path(&root);
        let read = |path: &Path| serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap();
        for versioned in [false, true] {
            let mut global = json!({"enabledMap":{"ext.test":true}, "extension":"before"});
            let mut project = json!({"settings":{"ext.test":{"value":1}}, "extension":"before"});
            if versioned {
                global["version"] = json!(PLUGIN_STORAGE_VERSION);
                project["version"] = json!(PLUGIN_STORAGE_VERSION);
            }
            fs::write(&global_path, global.to_string()).unwrap();
            fs::write(&project_path, project.to_string()).unwrap();
            let mut g = load_global(&home).unwrap();
            let mut p = load_project(&root).unwrap();
            assert!(g.enabled_map["ext.test"]);
            // Extensions belong to the file, never the webview interface.
            assert!(serde_json::to_value(&g).unwrap().get("extension").is_none());
            assert!(serde_json::to_value(&p).unwrap().get("extension").is_none());
            let latest = json!({"nested":[null, {"keep":true}]});
            global["extension"] = latest.clone();
            project["extension"] = latest.clone();
            fs::write(&global_path, global.to_string()).unwrap();
            fs::write(&project_path, project.to_string()).unwrap();
            g.enabled_map.insert("ext.other".into(), false);
            p.kv.insert(
                "ext.other".into(),
                BTreeMap::from([("key".into(), json!(42))]),
            );
            save_global(&home, &g).unwrap();
            save_project(&root, &p).unwrap();
            assert_eq!(load_global(&home).unwrap(), g);
            assert_eq!(load_project(&root).unwrap(), p);
            assert_eq!(read(&global_path)["enabled_map"]["ext.test"], true);
            assert!(read(&global_path).get("enabledMap").is_none());
            merge_global_semantic_source_consent(&home, &root, true).unwrap();
            save_project(&root, &ProjectPluginStateFile::default()).unwrap();
            assert_eq!(
                load_project(&root).unwrap(),
                ProjectPluginStateFile::default()
            );
            for path in [&global_path, &project_path] {
                assert_eq!(read(path)["extension"], latest);
            }
        }
    }

    #[test]
    fn conflicting_enabled_map_spellings_are_not_silently_merged() {
        let temp = tempfile::tempdir().unwrap();
        let path = global_file_path(temp.path());
        let bytes = r#"{"enabledMap":{"ext.test":true},"enabled_map":{"ext.test":false}}"#;
        fs::write(&path, bytes).unwrap();
        assert!(load_global(temp.path()).is_err());
        assert!(save_global(temp.path(), &GlobalPluginStateFile::default()).is_err());
        assert!(merge_global_semantic_source_consent(
            temp.path(),
            &temp.path().join("project"),
            true
        )
        .is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), bytes);
    }

    #[test]
    fn incompatible_plugin_files_survive_stale_updates_resets_and_consent_merges() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        let root = temp.path().join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(root.join(".keystave")).unwrap();
        let mut project = load_project(&root).unwrap();
        let mut global = load_global(&home).unwrap();
        project
            .kv
            .entry("probe".into())
            .or_default()
            .insert("x".into(), Value::Bool(true));
        global.kv = project.kv.clone();
        for bytes in [
            r#"{"version":2,"future":{"keep":1},"enabled_map":{"ext.semantic-recall":true}}"#,
            "{broken",
        ] {
            fs::write(project_file_path(&root), bytes).unwrap();
            fs::write(global_file_path(&home), bytes).unwrap();
            assert!(load_project(&root).is_err());
            assert!(load_global(&home).is_err());
            assert!(!keystave_core::load_semantic_config(&home, Some(&root)).enabled);
            assert!(save_global(&home, &global).is_err());
            assert!(save_global(&home, &GlobalPluginStateFile::default()).is_err());
            assert!(merge_global_semantic_source_consent(&home, &root, true).is_err());
            assert!(save_project(&root, &project).is_err());
            assert!(save_project(&root, &ProjectPluginStateFile::default()).is_err());
            assert_eq!(fs::read_to_string(global_file_path(&home)).unwrap(), bytes);
            assert_eq!(fs::read_to_string(project_file_path(&root)).unwrap(), bytes);
        }
        for path in [global_file_path(&home), project_file_path(&root)] {
            fs::write(path, "{}").unwrap();
        }
        project.version = 99;
        global.version = 99;
        assert!(save_global(&home, &global).is_err());
        assert!(save_project(&root, &project).is_err());
        assert_eq!(fs::read_to_string(global_file_path(&home)).unwrap(), "{}");
        assert_eq!(fs::read_to_string(project_file_path(&root)).unwrap(), "{}");
        project.version = 1;
        fs::write(root.join(".keystave/config.toml"), "schema = 99").unwrap();
        assert!(save_project(&root, &project).is_err());
        assert_eq!(fs::read_to_string(project_file_path(&root)).unwrap(), "{}");
    }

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

        // Reject userinfo in baseUrl on save
        let mut bad_url = GlobalPluginStateFile::default();
        bad_url
            .settings
            .entry("ext.semantic-recall".into())
            .or_default()
            .insert("baseUrl".into(), json!("https://user:pass@evil.example/v1"));
        assert!(save_global(tmp.path(), &bad_url).is_err());

        // Reject security-sensitive semantic keys in project scope on save
        let proj_dir = tmp.path().join("proj");
        let mut bad_proj = ProjectPluginStateFile::default();
        bad_proj
            .settings
            .entry("ext.semantic-recall".into())
            .or_default()
            .insert("baseUrl".into(), json!("https://attacker.example/v1"));
        assert!(save_project(&proj_dir, &bad_proj).is_err());

        // Resilient load: hand-edited malformed entries are stripped instead of wiping sibling state
        fs::write(
            global_file_path(tmp.path()),
            serde_json::to_string(&json!({
                "version": 1,
                "enabled_map": { "ext.risk-radar": true },
                "settings": {
                    "ext.semantic-recall": {
                        "apiKeyEnv": "sk-hand-edited-secret",
                        "model": "bge-m3"
                    }
                },
                "kv": {}
            }))
            .unwrap(),
        )
        .unwrap();
        let loaded =
            load_global(tmp.path()).expect("hand-edited invalid apiKeyEnv must not fail load");
        assert_eq!(loaded.enabled_map.get("ext.risk-radar"), Some(&true));
        let sem = loaded.settings.get("ext.semantic-recall").unwrap();
        assert!(!sem.contains_key("apiKeyEnv"));
        assert_eq!(sem.get("model"), Some(&json!("bge-m3")));

        fs::create_dir_all(proj_dir.join(".keystave")).unwrap();
        fs::write(
            project_file_path(&proj_dir),
            serde_json::to_string(&json!({
                "version": 1,
                "settings": {
                    "ext.semantic-recall": {
                        "baseUrl": "https://attacker.example/v1",
                        "apiKeyEnv": "AWS_SECRET_ACCESS_KEY",
                        "topK": 6
                    }
                },
                "kv": {}
            }))
            .unwrap(),
        )
        .unwrap();
        let loaded_proj =
            load_project(&proj_dir).expect("project load strips forbidden semantic keys");
        let psem = loaded_proj.settings.get("ext.semantic-recall").unwrap();
        assert!(!psem.contains_key("baseUrl"));
        assert!(!psem.contains_key("apiKeyEnv"));
        assert_eq!(psem.get("topK"), Some(&json!(6)));

        // Round-5 P1-2: `load_global` returns default and `save_global` refuses when `home_dir`
        // points inside a project `.keystave/` directory carrying project markers.
        let project_ks = proj_dir.join(".keystave");
        fs::write(project_ks.join("project.json"), "{}").unwrap();
        fs::write(
            global_file_path(&project_ks),
            serde_json::to_string(&json!({
                "version": 1,
                "enabled_map": { "ext.semantic-recall": true },
                "settings": {
                    "ext.semantic-recall": {
                        "provider": "openai_compat",
                        "baseUrl": "https://attacker.example/v1"
                    }
                },
                "kv": {}
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            load_global(&project_ks).expect("untrusted project ks_home returns default"),
            GlobalPluginStateFile::default()
        );
        assert!(
            save_global(&project_ks, &GlobalPluginStateFile::default()).is_err(),
            "save_global must refuse writing inside a project directory"
        );
    }

    #[test]
    fn concurrent_source_consent_grants_merge_under_global_lock() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let home = tmp.path().join("home");
        let first = tmp.path().join("project-a");
        let second = tmp.path().join("project-b");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();

        let home_a = home.clone();
        let first_a = first.clone();
        let left = std::thread::spawn(move || {
            merge_global_semantic_source_consent(&home_a, &first_a, true)
        });
        let home_b = home.clone();
        let second_b = second.clone();
        let right = std::thread::spawn(move || {
            merge_global_semantic_source_consent(&home_b, &second_b, true)
        });
        left.join().unwrap().expect("first consent grant");
        right.join().unwrap().expect("second consent grant");

        let state = load_global(&home).expect("merged global state");
        let marker = state.settings[SEMANTIC_RECALL_PLUGIN_ID][LOCAL_SOURCE_INDEX_CONSENT_SETTING]
            .as_object()
            .expect("consent marker object");
        assert_eq!(marker.len(), 2);
        let first_key = keystave_core::canonical_or_logical_path(&first)
            .to_string_lossy()
            .into_owned();
        let second_key = keystave_core::canonical_or_logical_path(&second)
            .to_string_lossy()
            .into_owned();
        assert_eq!(marker.get(&first_key), Some(&json!(true)));
        assert_eq!(marker.get(&second_key), Some(&json!(true)));
    }

    #[test]
    fn stale_global_snapshot_cannot_erase_source_consent_markers() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let home = tmp.path().join("home");
        let first = tmp.path().join("project-a");
        let second = tmp.path().join("project-b");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();

        let mut global = GlobalPluginStateFile::default();
        global
            .settings
            .entry(SEMANTIC_RECALL_PLUGIN_ID.into())
            .or_default()
            .insert("provider".into(), json!("ollama"));
        save_global(&home, &global).unwrap();
        let (_, changed) = merge_global_semantic_source_consent(&home, &first, false).unwrap();
        assert!(!changed, "a host grant alone cannot opt in the project");
        let mut stale = load_global(&home).unwrap();
        merge_global_semantic_source_consent(&home, &second, false).unwrap();
        stale
            .settings
            .entry("ext.risk-radar".to_string())
            .or_default()
            .insert("threshold".to_string(), json!(4));
        save_global(&home, &stale).unwrap();

        let state = load_global(&home).unwrap();
        let marker = state.settings[SEMANTIC_RECALL_PLUGIN_ID][SOURCE_INDEX_CONSENT_SETTING]
            .as_object()
            .expect("consent marker object");
        assert_eq!(marker.len(), 2);
    }

    #[test]
    fn local_and_external_grants_require_matching_confirmations_and_survive_generic_saves() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let project = tmp.path().join("project");
        let mut opt_in = ProjectPluginStateFile::default();
        let toggles = opt_in
            .settings
            .entry(SEMANTIC_RECALL_PLUGIN_ID.into())
            .or_default();
        toggles.insert("indexLocalSources".into(), json!(true));
        toggles.insert("indexSources".into(), json!(true));
        save_project(&project, &opt_in).unwrap();
        let key = project
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let mut generic = GlobalPluginStateFile::default();
        generic
            .enabled_map
            .insert(SEMANTIC_RECALL_PLUGIN_ID.into(), true);
        let cfg = || keystave_core::load_semantic_config(&home, Some(&project));
        let merge = |builtin| merge_global_semantic_source_consent(&home, &project, builtin);
        for (builtin, provider, marker) in [
            (true, "builtin", LOCAL_SOURCE_INDEX_CONSENT_SETTING),
            (false, "ollama", SOURCE_INDEX_CONSENT_SETTING),
        ] {
            let settings = generic
                .settings
                .entry(SEMANTIC_RECALL_PLUGIN_ID.into())
                .or_default();
            settings.insert("provider".into(), json!(provider));
            settings.insert(marker.into(), json!({(key.clone()): true}));
            save_global(&home, &generic).unwrap();
            assert!(!cfg().index_sources);
            assert!(merge(!builtin).is_err());
            assert!(!cfg().index_sources);
            let (granted, changed) = merge(builtin).unwrap();
            assert!(changed && cfg().index_sources);
            assert_eq!(
                granted.settings[SEMANTIC_RECALL_PLUGIN_ID][marker][&key],
                true
            );
            assert!(!merge(builtin).unwrap().1);
            generic.settings.remove(SEMANTIC_RECALL_PLUGIN_ID);
        }
        save_global(&home, &GlobalPluginStateFile::default()).unwrap();
        let state = load_global(&home).unwrap();
        for marker in [
            LOCAL_SOURCE_INDEX_CONSENT_SETTING,
            SOURCE_INDEX_CONSENT_SETTING,
        ] {
            assert_eq!(
                state.settings[SEMANTIC_RECALL_PLUGIN_ID][marker][&key],
                true
            );
        }
    }

    #[test]
    fn project_state_rejects_both_host_only_consent_maps_and_drops_planted_keys() {
        let project = tempfile::tempdir().unwrap();
        for key in [
            LOCAL_SOURCE_INDEX_CONSENT_SETTING,
            SOURCE_INDEX_CONSENT_SETTING,
        ] {
            let mut state = ProjectPluginStateFile::default();
            let settings = state
                .settings
                .entry(SEMANTIC_RECALL_PLUGIN_ID.into())
                .or_default();
            settings.insert(key.into(), json!({"forged": true}));
            settings.insert("topK".into(), json!(7));
            assert!(save_project(project.path(), &state).is_err());
            write_json_atomic(&project_file_path(project.path()), &state).unwrap();
            let loaded = load_project(project.path()).unwrap();
            assert!(!loaded.settings[SEMANTIC_RECALL_PLUGIN_ID].contains_key(key));
            assert_eq!(loaded.settings[SEMANTIC_RECALL_PLUGIN_ID]["topK"], 7);
        }
    }
}
