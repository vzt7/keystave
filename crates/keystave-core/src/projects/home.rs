//! Host preferences and project marker checks shared by CLI, MCP and desktop.

use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn valid_abs_env_path(v: &std::ffi::OsStr) -> bool {
    !v.to_string_lossy().trim().is_empty() && Path::new(v).is_absolute()
}

pub(crate) fn resolve_keystave_home_dir_from_env(
    keystave_home: Option<&std::ffi::OsStr>,
    home: Option<&std::ffi::OsStr>,
    userprofile: Option<&std::ffi::OsStr>,
) -> Option<PathBuf> {
    if let Some(custom) = keystave_home.filter(|v| valid_abs_env_path(v)) {
        return Some(PathBuf::from(custom));
    }
    let home_dir = home
        .filter(|v| valid_abs_env_path(v))
        .or_else(|| userprofile.filter(|v| valid_abs_env_path(v)))?;
    Some(PathBuf::from(home_dir).join(".keystave"))
}

/// Resolves the global Keystave configuration directory (`$KEYSTAVE_HOME` when set, else
/// `~/.keystave`). Holds app-wide config (`config.toml`, `tray-config.json`, `projects.json`,
/// `themes/*.yml`) and zero project data.
pub fn resolve_keystave_home_dir() -> Option<PathBuf> {
    resolve_keystave_home_dir_from_env(
        std::env::var_os("KEYSTAVE_HOME").as_deref(),
        std::env::var_os("HOME").as_deref(),
        std::env::var_os("USERPROFILE").as_deref(),
    )
}

pub fn is_ephemeral_temp_path(path: &Path) -> bool {
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let temp_dir = std::env::temp_dir();
    let canon_temp = fs::canonicalize(&temp_dir).unwrap_or_else(|_| temp_dir.clone());
    let canon_str = canon.to_string_lossy();
    canon.starts_with(&temp_dir)
        || canon.starts_with(&canon_temp)
        || canon_str.contains("/var/folders/")
        || canon_str.starts_with("/tmp/")
        || canon_str.starts_with("/private/tmp/")
}

/// Resolves the effective `ks_home` config directory for `vault_root`:
/// 1. Explicit `$KEYSTAVE_HOME` override (used in multi-project integration tests),
/// 2. `<vault_root>/.keystave` when `vault_root` is an ephemeral temp directory (isolating parallel
///    single-vault unit tests from `~/.keystave`),
/// 3. `~/.keystave` in production.
pub fn effective_ks_home_for_vault(vault_root: &Path) -> PathBuf {
    if let Some(custom) = std::env::var_os("KEYSTAVE_HOME") {
        if valid_abs_env_path(custom.as_os_str()) {
            return PathBuf::from(custom);
        }
    }
    if is_ephemeral_temp_path(vault_root) {
        return vault_root.join(".keystave");
    }
    resolve_keystave_home_dir().unwrap_or_else(|| vault_root.join(".keystave"))
}

/// Only project-specific markers count. Both the app home and a project can
/// contain mode libraries, themes and configuration.
pub(crate) fn has_project_vault_markers(dir: &Path) -> bool {
    dir.join("project.json").is_file()
        || dir.join("graph.sqlite").is_file()
        || dir.join("cases").is_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_keystave_home_dir_ignores_empty_env_vars_and_never_falls_back_to_cwd() {
        use std::ffi::OsStr;
        #[cfg(windows)]
        let (abs_bob, abs_custom) = ("C:\\Users\\bob", "C:\\custom\\ks");
        #[cfg(not(windows))]
        let (abs_bob, abs_custom) = ("/Users/bob", "/custom/ks");

        // Round-5 P1-1 & Round-6 P2-1: empty, whitespace, or relative env vars must NOT produce
        // relative `.keystave` paths or override valid absolute fallbacks.
        assert_eq!(
            resolve_keystave_home_dir_from_env(None, Some(OsStr::new("")), None),
            None
        );
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                Some(OsStr::new(".keystave")),
                Some(OsStr::new(".")),
                Some(OsStr::new("   ")),
            ),
            None
        );
        // Empty or relative `HOME` falls through to absolute `USERPROFILE` (Windows/MSYS2)
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                None,
                Some(OsStr::new("")),
                Some(OsStr::new(abs_bob)),
            ),
            Some(PathBuf::from(abs_bob).join(".keystave"))
        );
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                Some(OsStr::new(".relative")),
                Some(OsStr::new(".")),
                Some(OsStr::new(abs_bob)),
            ),
            Some(PathBuf::from(abs_bob).join(".keystave"))
        );
        // Explicit absolute `KEYSTAVE_HOME` wins over `HOME`
        assert_eq!(
            resolve_keystave_home_dir_from_env(
                Some(OsStr::new(abs_custom)),
                Some(OsStr::new(abs_bob)),
                None,
            ),
            Some(PathBuf::from(abs_custom))
        );
    }
}
