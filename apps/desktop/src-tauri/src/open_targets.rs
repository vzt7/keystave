use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Supported external open targets for a project workspace.
/// Deliberately excludes code IDEs so Keystave stays focused on filesystem,
/// Markdown/PKM notes, and terminal workflows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OpenTargetId {
    Finder,
    Explorer,
    FileManager,
    Obsidian,
    Typora,
    Ghostty,
    Warp,
    Iterm2,
    Terminal,
    WindowsTerminal,
    Powershell,
    Kitty,
    Alacritty,
    GnomeTerminal,
    Konsole,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OpenTargetCategory {
    FileManager,
    Notes,
    Terminal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenTargetDescriptor {
    pub id: OpenTargetId,
    pub label: String,
    pub category: OpenTargetCategory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub obsidian_vault_registered: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenProjectTargetOutcome {
    pub target_id: OpenTargetId,
    pub launched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub obsidian_vault_registered: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum TargetPlatform {
    MacOs,
    Windows,
    Linux,
}

impl TargetPlatform {
    pub const fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(target_os = "windows")]
        {
            Self::Windows
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Self::Linux
        }
    }
}

#[derive(Debug, Clone)]
pub struct OsSearchEnv {
    pub platform: TargetPlatform,
    pub app_dirs: Vec<PathBuf>,
    pub path_dirs: Vec<PathBuf>,
    pub extra_exec_paths: Vec<PathBuf>,
    pub obsidian_config_path: Option<PathBuf>,
}

impl OsSearchEnv {
    pub fn from_host() -> Self {
        let platform = TargetPlatform::current();
        let path_dirs = std::env::var_os("PATH")
            .map(|raw| std::env::split_paths(&raw).collect::<Vec<_>>())
            .unwrap_or_default();

        match platform {
            TargetPlatform::MacOs => {
                let mut app_dirs = vec![
                    PathBuf::from("/Applications"),
                    PathBuf::from("/System/Applications"),
                    PathBuf::from("/System/Applications/Utilities"),
                    PathBuf::from("/Applications/Setapp"),
                ];
                let home = std::env::var_os("HOME").map(PathBuf::from);
                if let Some(ref home_dir) = home {
                    app_dirs.push(home_dir.join("Applications"));
                }
                let obsidian_config_path =
                    home.map(|h| h.join("Library/Application Support/obsidian/obsidian.json"));
                Self {
                    platform,
                    app_dirs,
                    path_dirs,
                    extra_exec_paths: Vec::new(),
                    obsidian_config_path,
                }
            }
            TargetPlatform::Windows => {
                let mut app_dirs = Vec::new();
                let mut extra_exec_paths = Vec::new();
                let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
                let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from);
                let program_files_x86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);
                let app_data = std::env::var_os("APPDATA").map(PathBuf::from);
                let system_root = std::env::var_os("SystemRoot").map(PathBuf::from);

                if let Some(ref local) = local_app_data {
                    app_dirs.push(local.join("Programs"));
                    extra_exec_paths.push(local.join("Programs/obsidian/Obsidian.exe"));
                    extra_exec_paths.push(local.join("Obsidian/Obsidian.exe"));
                    extra_exec_paths.push(local.join("Programs/Typora/Typora.exe"));
                    extra_exec_paths.push(local.join("Microsoft/WindowsApps/wt.exe"));
                }
                if let Some(ref pf) = program_files {
                    app_dirs.push(pf.clone());
                    extra_exec_paths.push(pf.join("Obsidian/Obsidian.exe"));
                    extra_exec_paths.push(pf.join("Typora/Typora.exe"));
                    extra_exec_paths.push(pf.join("PowerShell/7/pwsh.exe"));
                }
                if let Some(ref pf86) = program_files_x86 {
                    app_dirs.push(pf86.clone());
                    extra_exec_paths.push(pf86.join("Typora/Typora.exe"));
                }
                if let Some(ref root) = system_root {
                    extra_exec_paths
                        .push(root.join("System32/WindowsPowerShell/v1.0/powershell.exe"));
                }

                let obsidian_config_path = app_data.map(|dir| dir.join("obsidian/obsidian.json"));
                Self {
                    platform,
                    app_dirs,
                    path_dirs,
                    extra_exec_paths,
                    obsidian_config_path,
                }
            }
            TargetPlatform::Linux => {
                let mut path_dirs = path_dirs;
                path_dirs.push(PathBuf::from("/var/lib/flatpak/exports/bin"));
                let home = std::env::var_os("HOME").map(PathBuf::from);
                if let Some(ref home_dir) = home {
                    path_dirs.push(home_dir.join(".local/bin"));
                    path_dirs.push(home_dir.join(".local/share/flatpak/exports/bin"));
                }
                let obsidian_config_path = std::env::var_os("XDG_CONFIG_HOME")
                    .map(PathBuf::from)
                    .or_else(|| home.map(|h| h.join(".config")))
                    .map(|cfg| cfg.join("obsidian/obsidian.json"));
                Self {
                    platform,
                    app_dirs: Vec::new(),
                    path_dirs,
                    extra_exec_paths: Vec::new(),
                    obsidian_config_path,
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedAppPath {
    pub path: PathBuf,
}

#[derive(Debug, Deserialize)]
struct ObsidianConfigFile {
    #[serde(default)]
    vaults: HashMap<String, ObsidianVaultEntry>,
}

#[derive(Debug, Deserialize)]
struct ObsidianVaultEntry {
    path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MatchedObsidianVault {
    pub vault_id: String,
    pub exact_root_match: bool,
}

fn normalize_path_for_compare(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

pub(crate) fn match_obsidian_vault(
    obsidian_config_path: Option<&Path>,
    project_root: &Path,
) -> Option<MatchedObsidianVault> {
    let config_path = obsidian_config_path?;
    let raw = std::fs::read_to_string(config_path).ok()?;
    let parsed: ObsidianConfigFile = serde_json::from_str(&raw).ok()?;
    let target_norm = normalize_path_for_compare(project_root);

    let mut best: Option<(usize, MatchedObsidianVault)> = None;
    for (vault_id, entry) in parsed.vaults {
        let Some(raw_path) = entry.path else {
            continue;
        };
        let vault_norm = normalize_path_for_compare(Path::new(&raw_path));
        if target_norm == vault_norm || target_norm.starts_with(&vault_norm) {
            let specificity = vault_norm.as_os_str().len();
            let exact = target_norm == vault_norm;
            if best
                .as_ref()
                .is_none_or(|(best_len, _)| specificity > *best_len)
            {
                best = Some((
                    specificity,
                    MatchedObsidianVault {
                        vault_id,
                        exact_root_match: exact,
                    },
                ));
            }
        }
    }
    best.map(|(_, m)| m)
}

pub fn percent_encode_uri_component(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len() + 8);
    for byte in input.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char);
            }
            b => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0x0f) as usize] as char);
            }
        }
    }
    out
}

pub(crate) fn build_obsidian_open_uri(
    obsidian_config_path: Option<&Path>,
    project_root: &Path,
) -> (String, bool) {
    let matched = match_obsidian_vault(obsidian_config_path, project_root);
    match matched {
        Some(MatchedObsidianVault {
            vault_id,
            exact_root_match: true,
        }) => (
            format!(
                "obsidian://open?vault={}",
                percent_encode_uri_component(&vault_id)
            ),
            true,
        ),
        Some(MatchedObsidianVault {
            exact_root_match: false,
            ..
        }) => (
            format!(
                "obsidian://open?path={}",
                percent_encode_uri_component(&project_root.to_string_lossy())
            ),
            true,
        ),
        None => (
            format!(
                "obsidian://open?path={}",
                percent_encode_uri_component(&project_root.to_string_lossy())
            ),
            false,
        ),
    }
}

fn find_macos_bundle(env: &OsSearchEnv, bundle_names: &[&str]) -> Option<ResolvedAppPath> {
    for dir in &env.app_dirs {
        for bundle_name in bundle_names {
            let candidate = dir.join(bundle_name);
            if candidate.is_dir() {
                return Some(ResolvedAppPath { path: candidate });
            }
        }
    }
    None
}

fn find_executable(env: &OsSearchEnv, bin_names: &[&str]) -> Option<ResolvedAppPath> {
    for extra in &env.extra_exec_paths {
        let Some(file_name) = extra.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if bin_names.iter().any(|b| b.eq_ignore_ascii_case(file_name)) && extra.is_file() {
            return Some(ResolvedAppPath {
                path: extra.clone(),
            });
        }
    }
    for dir in &env.path_dirs {
        for bin in bin_names {
            let candidate = dir.join(bin);
            if candidate.is_file() {
                return Some(ResolvedAppPath { path: candidate });
            }
        }
    }
    None
}

fn find_windows_app(
    env: &OsSearchEnv,
    exe_names: &[&str],
    relative_subpaths: &[&str],
) -> Option<ResolvedAppPath> {
    for dir in &env.app_dirs {
        for rel in relative_subpaths {
            let candidate = dir.join(rel);
            if candidate.is_file() {
                return Some(ResolvedAppPath { path: candidate });
            }
        }
    }
    find_executable(env, exe_names)
}

pub(crate) fn resolve_target_executable(
    env: &OsSearchEnv,
    target_id: OpenTargetId,
) -> Option<ResolvedAppPath> {
    match env.platform {
        TargetPlatform::MacOs => match target_id {
            OpenTargetId::Finder => Some(ResolvedAppPath {
                path: PathBuf::from("/usr/bin/open"),
            }),
            OpenTargetId::Obsidian => find_macos_bundle(env, &["Obsidian.app"]),
            OpenTargetId::Typora => find_macos_bundle(env, &["Typora.app"]),
            OpenTargetId::Ghostty => find_macos_bundle(env, &["Ghostty.app"]),
            OpenTargetId::Warp => find_macos_bundle(env, &["Warp.app"]),
            OpenTargetId::Iterm2 => find_macos_bundle(env, &["iTerm.app", "iTerm2.app"]),
            OpenTargetId::Terminal => find_macos_bundle(env, &["Terminal.app"]),
            _ => None,
        },
        TargetPlatform::Windows => match target_id {
            OpenTargetId::Explorer => Some(ResolvedAppPath {
                path: PathBuf::from("explorer.exe"),
            }),
            OpenTargetId::Obsidian => find_windows_app(
                env,
                &["Obsidian.exe"],
                &["obsidian/Obsidian.exe", "Obsidian/Obsidian.exe"],
            ),
            OpenTargetId::Typora => find_windows_app(env, &["Typora.exe"], &["Typora/Typora.exe"]),
            OpenTargetId::WindowsTerminal => find_executable(env, &["wt.exe"]),
            OpenTargetId::Powershell => find_executable(env, &["pwsh.exe", "powershell.exe"]),
            _ => None,
        },
        TargetPlatform::Linux => match target_id {
            OpenTargetId::FileManager => Some(ResolvedAppPath {
                path: PathBuf::from("xdg-open"),
            }),
            OpenTargetId::Obsidian => find_executable(env, &["obsidian", "md.obsidian.Obsidian"]),
            OpenTargetId::Typora => find_executable(env, &["typora", "io.typora.Typora"]),
            OpenTargetId::Ghostty => find_executable(env, &["ghostty", "com.mitchellh.ghostty"]),
            OpenTargetId::Kitty => find_executable(env, &["kitty", "net.kovidgoyal.kitty"]),
            OpenTargetId::Alacritty => {
                find_executable(env, &["alacritty", "org.alacritty.Alacritty"])
            }
            OpenTargetId::GnomeTerminal => find_executable(env, &["gnome-terminal"]),
            OpenTargetId::Konsole => find_executable(env, &["konsole"]),
            _ => None,
        },
    }
}

pub fn target_label(target_id: OpenTargetId) -> &'static str {
    match target_id {
        OpenTargetId::Finder => "Finder",
        OpenTargetId::Explorer => "Explorer",
        OpenTargetId::FileManager => "File Manager",
        OpenTargetId::Obsidian => "Obsidian",
        OpenTargetId::Typora => "Typora",
        OpenTargetId::Ghostty => "Ghostty",
        OpenTargetId::Warp => "Warp",
        OpenTargetId::Iterm2 => "iTerm2",
        OpenTargetId::Terminal => "Terminal",
        OpenTargetId::WindowsTerminal => "Windows Terminal",
        OpenTargetId::Powershell => "PowerShell",
        OpenTargetId::Kitty => "Kitty",
        OpenTargetId::Alacritty => "Alacritty",
        OpenTargetId::GnomeTerminal => "GNOME Terminal",
        OpenTargetId::Konsole => "Konsole",
    }
}

fn candidate_targets_for_platform(
    platform: TargetPlatform,
) -> &'static [(OpenTargetId, OpenTargetCategory)] {
    match platform {
        TargetPlatform::MacOs => &[
            (OpenTargetId::Finder, OpenTargetCategory::FileManager),
            (OpenTargetId::Obsidian, OpenTargetCategory::Notes),
            (OpenTargetId::Typora, OpenTargetCategory::Notes),
            (OpenTargetId::Ghostty, OpenTargetCategory::Terminal),
            (OpenTargetId::Warp, OpenTargetCategory::Terminal),
            (OpenTargetId::Iterm2, OpenTargetCategory::Terminal),
            (OpenTargetId::Terminal, OpenTargetCategory::Terminal),
        ],
        TargetPlatform::Windows => &[
            (OpenTargetId::Explorer, OpenTargetCategory::FileManager),
            (OpenTargetId::Obsidian, OpenTargetCategory::Notes),
            (OpenTargetId::Typora, OpenTargetCategory::Notes),
            (OpenTargetId::WindowsTerminal, OpenTargetCategory::Terminal),
            (OpenTargetId::Powershell, OpenTargetCategory::Terminal),
        ],
        TargetPlatform::Linux => &[
            (OpenTargetId::FileManager, OpenTargetCategory::FileManager),
            (OpenTargetId::Obsidian, OpenTargetCategory::Notes),
            (OpenTargetId::Typora, OpenTargetCategory::Notes),
            (OpenTargetId::Ghostty, OpenTargetCategory::Terminal),
            (OpenTargetId::Kitty, OpenTargetCategory::Terminal),
            (OpenTargetId::Alacritty, OpenTargetCategory::Terminal),
            (OpenTargetId::GnomeTerminal, OpenTargetCategory::Terminal),
            (OpenTargetId::Konsole, OpenTargetCategory::Terminal),
        ],
    }
}

pub fn detect_open_targets_in(
    env: &OsSearchEnv,
    project_root: Option<&Path>,
) -> Vec<OpenTargetDescriptor> {
    let mut out = Vec::new();
    for &(id, category) in candidate_targets_for_platform(env.platform) {
        if resolve_target_executable(env, id).is_none() {
            continue;
        }
        let obsidian_vault_registered = if id == OpenTargetId::Obsidian {
            project_root.map(|root| {
                match_obsidian_vault(env.obsidian_config_path.as_deref(), root).is_some()
            })
        } else {
            None
        };
        out.push(OpenTargetDescriptor {
            id,
            label: target_label(id).to_string(),
            category,
            obsidian_vault_registered,
        });
    }
    out
}

pub fn detect_open_targets(project_root: Option<&Path>) -> Vec<OpenTargetDescriptor> {
    let env = OsSearchEnv::from_host();
    detect_open_targets_in(&env, project_root)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LaunchCommandSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub current_dir: Option<PathBuf>,
    pub obsidian_vault_registered: Option<bool>,
}

pub(crate) fn build_launch_command_spec(
    env: &OsSearchEnv,
    target_id: OpenTargetId,
    project_root: &Path,
) -> Result<LaunchCommandSpec, String> {
    if !project_root.is_dir() {
        return Err(format!(
            "project directory does not exist: {}",
            project_root.display()
        ));
    }
    let resolved = resolve_target_executable(env, target_id).ok_or_else(|| {
        format!(
            "{} is not installed on this device",
            target_label(target_id)
        )
    })?;
    let dir_str = project_root.to_string_lossy().into_owned();

    if target_id == OpenTargetId::Obsidian {
        let (uri, registered) =
            build_obsidian_open_uri(env.obsidian_config_path.as_deref(), project_root);
        let (program, args) = match env.platform {
            TargetPlatform::MacOs => (PathBuf::from("open"), vec![uri]),
            TargetPlatform::Windows => (
                PathBuf::from("rundll32.exe"),
                vec!["url.dll,FileProtocolHandler".to_string(), uri],
            ),
            TargetPlatform::Linux => (PathBuf::from("xdg-open"), vec![uri]),
        };
        return Ok(LaunchCommandSpec {
            program,
            args,
            current_dir: None,
            obsidian_vault_registered: Some(registered),
        });
    }

    let app_str = resolved.path.to_string_lossy().into_owned();
    match env.platform {
        TargetPlatform::MacOs => {
            let args = match target_id {
                OpenTargetId::Finder => vec![dir_str],
                _ => vec!["-a".to_string(), app_str, dir_str],
            };
            Ok(LaunchCommandSpec {
                program: PathBuf::from("open"),
                args,
                current_dir: None,
                obsidian_vault_registered: None,
            })
        }
        TargetPlatform::Windows => {
            let (args, current_dir) = match target_id {
                OpenTargetId::WindowsTerminal => (vec!["-d".to_string(), dir_str], None),
                OpenTargetId::Powershell => (
                    vec!["-NoExit".to_string()],
                    Some(project_root.to_path_buf()),
                ),
                _ => (vec![dir_str], None),
            };
            Ok(LaunchCommandSpec {
                program: resolved.path,
                args,
                current_dir,
                obsidian_vault_registered: None,
            })
        }
        TargetPlatform::Linux => {
            let args = match target_id {
                OpenTargetId::Ghostty => vec![format!("--working-directory={dir_str}")],
                OpenTargetId::Kitty => vec!["--directory".to_string(), dir_str],
                OpenTargetId::Alacritty => vec!["--working-directory".to_string(), dir_str],
                OpenTargetId::GnomeTerminal => {
                    vec![format!("--working-directory={dir_str}")]
                }
                OpenTargetId::Konsole => vec!["--workdir".to_string(), dir_str],
                _ => vec![dir_str],
            };
            Ok(LaunchCommandSpec {
                program: resolved.path,
                args,
                current_dir: None,
                obsidian_vault_registered: None,
            })
        }
    }
}

pub fn open_project_with_target_host(
    target_id: OpenTargetId,
    project_root: &Path,
) -> Result<OpenProjectTargetOutcome, String> {
    let env = OsSearchEnv::from_host();
    let spec = build_launch_command_spec(&env, target_id, project_root)?;
    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args);
    if let Some(ref cwd) = spec.current_dir {
        cmd.current_dir(cwd);
    }
    cmd.spawn().map_err(|err| {
        format!(
            "failed to launch {} ({}): {err}",
            target_label(target_id),
            spec.program.display()
        )
    })?;
    Ok(OpenProjectTargetOutcome {
        target_id,
        launched: true,
        obsidian_vault_registered: spec.obsidian_vault_registered,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_file(path: &Path) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("create parent dir");
        }
        std::fs::write(path, b"").expect("create stub file");
    }

    #[test]
    fn percent_encoding_handles_spaces_cjk_and_delimiters() {
        assert_eq!(
            percent_encode_uri_component("/Users/alice/My Vault & 笔记#1"),
            "%2FUsers%2Falice%2FMy%20Vault%20%26%20%E7%AC%94%E8%AE%B0%231"
        );
        assert_eq!(
            percent_encode_uri_component("abc-123_XYZ.~"),
            "abc-123_XYZ.~"
        );
    }

    #[test]
    fn macos_detection_only_returns_installed_non_ide_targets() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let apps = tmp.path().join("Applications");
        let utils = tmp.path().join("Utilities");
        let proj = tmp.path().join("demo-vault");
        std::fs::create_dir_all(&proj).expect("proj");
        std::fs::create_dir_all(apps.join("Obsidian.app")).expect("Obsidian.app");
        std::fs::create_dir_all(apps.join("Ghostty.app")).expect("Ghostty.app");
        // IDEs present on disk must NEVER appear in Keystave open targets.
        std::fs::create_dir_all(apps.join("Cursor.app")).expect("Cursor.app");
        std::fs::create_dir_all(apps.join("Visual Studio Code.app")).expect("VSCode.app");
        std::fs::create_dir_all(apps.join("Zed.app")).expect("Zed.app");
        std::fs::create_dir_all(apps.join("Windsurf.app")).expect("Windsurf.app");
        std::fs::create_dir_all(utils.join("Terminal.app")).expect("Terminal.app");

        let env = OsSearchEnv {
            platform: TargetPlatform::MacOs,
            app_dirs: vec![apps, utils],
            path_dirs: vec![],
            extra_exec_paths: vec![],
            obsidian_config_path: None,
        };

        let targets = detect_open_targets_in(&env, Some(&proj));
        let ids: Vec<OpenTargetId> = targets.iter().map(|t| t.id).collect();
        assert_eq!(
            ids,
            vec![
                OpenTargetId::Finder,
                OpenTargetId::Obsidian,
                OpenTargetId::Ghostty,
                OpenTargetId::Terminal,
            ]
        );
        // Typora, Warp, iTerm2 not installed -> hidden.
        assert!(!ids.contains(&OpenTargetId::Typora));
        assert!(!ids.contains(&OpenTargetId::Warp));
        assert!(!ids.contains(&OpenTargetId::Iterm2));
        // Obsidian shows even with no obsidian.json vault config, marked unregistered.
        let obsidian = targets
            .iter()
            .find(|t| t.id == OpenTargetId::Obsidian)
            .expect("obsidian");
        assert_eq!(obsidian.obsidian_vault_registered, Some(false));
    }

    #[test]
    fn obsidian_vault_match_prefers_vault_id_when_registered_and_path_otherwise() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let registered_vault = tmp.path().join("vaults/main-research");
        let nested_subdir = registered_vault.join("sub");
        let unregistered_proj = tmp.path().join("other-vault");
        std::fs::create_dir_all(&nested_subdir).expect("nested");
        std::fs::create_dir_all(&unregistered_proj).expect("unregistered");

        let cfg = tmp.path().join("obsidian.json");
        std::fs::write(
            &cfg,
            serde_json::json!({
                "vaults": {
                    "v_parent": { "path": tmp.path().join("vaults") },
                    "v_exact": { "path": registered_vault }
                }
            })
            .to_string(),
        )
        .expect("write obsidian.json");

        let (uri_exact, reg_exact) = build_obsidian_open_uri(Some(&cfg), &registered_vault);
        assert!(reg_exact);
        assert_eq!(uri_exact, "obsidian://open?vault=v_exact");

        let (uri_nested, reg_nested) = build_obsidian_open_uri(Some(&cfg), &nested_subdir);
        assert!(reg_nested);
        assert!(
            uri_nested.starts_with("obsidian://open?path="),
            "{uri_nested}"
        );

        let (uri_unreg, reg_unreg) = build_obsidian_open_uri(Some(&cfg), &unregistered_proj);
        assert!(!reg_unreg);
        assert!(
            uri_unreg.starts_with("obsidian://open?path="),
            "{uri_unreg}"
        );
    }

    #[test]
    fn windows_and_linux_detection_and_launch_specs_work_without_shell() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let proj = tmp.path().join("workspace");
        std::fs::create_dir_all(&proj).expect("proj");

        let win_bin = tmp.path().join("win-bin");
        let win_typora = tmp.path().join("Programs/Typora/Typora.exe");
        let win_obsidian = tmp.path().join("Programs/obsidian/Obsidian.exe");
        make_file(&win_bin.join("wt.exe"));
        make_file(&win_bin.join("pwsh.exe"));
        make_file(&win_typora);
        make_file(&win_obsidian);
        let win_env = OsSearchEnv {
            platform: TargetPlatform::Windows,
            app_dirs: vec![tmp.path().join("Programs")],
            path_dirs: vec![win_bin],
            extra_exec_paths: vec![],
            obsidian_config_path: None,
        };
        let win_targets = detect_open_targets_in(&win_env, Some(&proj));
        assert_eq!(
            win_targets.iter().map(|t| t.id).collect::<Vec<_>>(),
            vec![
                OpenTargetId::Explorer,
                OpenTargetId::Obsidian,
                OpenTargetId::Typora,
                OpenTargetId::WindowsTerminal,
                OpenTargetId::Powershell,
            ]
        );
        let wt_spec = build_launch_command_spec(&win_env, OpenTargetId::WindowsTerminal, &proj)
            .expect("wt spec");
        assert_eq!(wt_spec.args, vec!["-d", &proj.to_string_lossy()]);
        let obs_win_spec =
            build_launch_command_spec(&win_env, OpenTargetId::Obsidian, &proj).expect("obs spec");
        assert_eq!(obs_win_spec.program, PathBuf::from("rundll32.exe"));
        assert_eq!(obs_win_spec.obsidian_vault_registered, Some(false));

        let linux_bin = tmp.path().join("linux-bin");
        make_file(&linux_bin.join("ghostty"));
        make_file(&linux_bin.join("kitty"));
        make_file(&linux_bin.join("md.obsidian.Obsidian"));
        let linux_env = OsSearchEnv {
            platform: TargetPlatform::Linux,
            app_dirs: vec![],
            path_dirs: vec![linux_bin],
            extra_exec_paths: vec![],
            obsidian_config_path: None,
        };
        let linux_targets = detect_open_targets_in(&linux_env, Some(&proj));
        assert_eq!(
            linux_targets.iter().map(|t| t.id).collect::<Vec<_>>(),
            vec![
                OpenTargetId::FileManager,
                OpenTargetId::Obsidian,
                OpenTargetId::Ghostty,
                OpenTargetId::Kitty,
            ]
        );
        let ghostty_spec =
            build_launch_command_spec(&linux_env, OpenTargetId::Ghostty, &proj).expect("ghostty");
        assert_eq!(
            ghostty_spec.args,
            vec![format!("--working-directory={}", proj.display())]
        );
    }

    #[test]
    fn launch_spec_rejects_uninstalled_targets_and_missing_dirs() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let missing = tmp.path().join("missing");
        let proj = tmp.path().join("proj");
        std::fs::create_dir_all(&proj).expect("proj");
        let env = OsSearchEnv {
            platform: TargetPlatform::MacOs,
            app_dirs: vec![tmp.path().join("EmptyApps")],
            path_dirs: vec![],
            extra_exec_paths: vec![],
            obsidian_config_path: None,
        };

        let err_dir = build_launch_command_spec(&env, OpenTargetId::Finder, &missing)
            .expect_err("missing dir rejected");
        assert!(err_dir.contains("does not exist"), "{err_dir}");

        let err_app = build_launch_command_spec(&env, OpenTargetId::Typora, &proj)
            .expect_err("uninstalled Typora rejected");
        assert!(err_app.contains("not installed"), "{err_app}");
    }
}
