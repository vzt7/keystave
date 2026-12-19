use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{bail, Result};
use keystave_core::{
    local_today, scan_source_tree, themes_dir_signature, themes_ks_dir_signature, OverviewResponse,
    SceneLayout, Vault,
};

use super::types::{VaultFileEntry, INBOX_CASE_ID};

pub fn write_project_meta_json(
    project_root: &Path,
    project_id: &str,
    name: &str,
    mode: &str,
    description: &str,
) -> Result<()> {
    keystave_core::write_project_meta_preserving_extra(
        project_root,
        project_id,
        name,
        mode,
        description,
    )
}

pub(super) fn empty_scene_layout() -> SceneLayout {
    SceneLayout {
        project_revision: Default::default(),
        what_if_steps: Default::default(),
        nodes: Vec::new(),
        edges: Vec::new(),
        entity_ribbons: BTreeMap::new(),
        compute_elapsed_micros: 0,
    }
}

pub(super) fn empty_overview_response() -> OverviewResponse {
    OverviewResponse {
        active_mode: Some("decision_os".to_string()),
        total_cases: 0,
        active_nodes: 0,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        tracks: Vec::new(),
        cases: Vec::new(),
        top_entities: Vec::new(),
        branches: vec!["main".to_string()],
        what_if_details: Vec::new(),
        recent_mutations: Vec::new(),
        mcp_project_scope: None,
        active_project_id: None,
        available_projects: Vec::new(),
        unclassified_kinds: Vec::new(),
        source_inventory: None,
        schema_findings: None,
    }
}

pub(super) fn combined_themes_signature(
    home_dir: &Path,
    active_vault_root: Option<&Path>,
) -> String {
    let home_sig = themes_ks_dir_signature(home_dir);
    match active_vault_root {
        Some(vr) if !same_path(home_dir, &vr.join(".keystave")) => {
            format!("{home_sig}|{}", themes_dir_signature(vr))
        }
        _ => home_sig,
    }
}

pub(super) fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

pub(super) fn is_forbidden_ks_config_dir(home_dir: &Path, candidate: &Path) -> bool {
    if same_path(home_dir, candidate) {
        return true;
    }
    candidate
        .components()
        .any(|c| c.as_os_str().to_string_lossy() == ".keystave")
}

pub(super) fn normalize_rel_path_slashes(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

fn sanitize_source_segment(seg: &str) -> Result<String> {
    let trimmed = seg.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.starts_with('.') {
        bail!("Invalid source filename or folder segment `{seg}`");
    }
    let cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('-').trim().to_string();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        bail!("Invalid source filename or folder segment `{seg}`");
    }
    Ok(cleaned)
}

pub(super) fn build_safe_source_rel_path(
    root: &Path,
    source_id: &str,
    parent_dir: Option<&str>,
) -> Result<String> {
    let mut base_dir = if let Some(dir) = parent_dir.filter(|d| !d.trim().is_empty()) {
        let (sub, _) = Vault::resolve_source_dir_in_root(root, dir)?;
        sub
    } else {
        String::new()
    };

    let raw_norm = normalize_rel_path_slashes(source_id);
    let raw_sub = raw_norm.strip_prefix("sources/").unwrap_or(&raw_norm);
    let parts: Vec<&str> = raw_sub
        .split('/')
        .filter(|s| !s.trim().is_empty())
        .collect();
    let (extra_dirs, leaf_raw) = if parts.is_empty() {
        (&[][..], "source-note")
    } else {
        (&parts[..parts.len() - 1], parts[parts.len() - 1])
    };

    for seg in extra_dirs {
        let clean_seg = sanitize_source_segment(seg)?;
        if base_dir.is_empty() {
            base_dir = clean_seg;
        } else {
            base_dir = format!("{base_dir}/{clean_seg}");
        }
    }

    let clean_leaf =
        sanitize_source_segment(leaf_raw).unwrap_or_else(|_| "source-note".to_string());
    let file_name = if Vault::is_supported_source_extension(Path::new(&clean_leaf)) {
        clean_leaf
    } else {
        format!("{clean_leaf}.md")
    };

    let rel_path = if base_dir.is_empty() {
        format!("sources/{file_name}")
    } else {
        format!("sources/{base_dir}/{file_name}")
    };
    let _ = Vault::resolve_rel_path_in_root(root, &rel_path)?;
    Ok(rel_path)
}

pub(super) fn move_path_to_trash(abs_target: &Path) -> Result<()> {
    if let Some(trash_override) = std::env::var_os("KEYSTAVE_TRASH_DIR") {
        let trash_dir = PathBuf::from(trash_override);
        if !trash_dir.as_os_str().is_empty() {
            fs::create_dir_all(&trash_dir)?;
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default();
            let name = abs_target
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "trashed".to_string());
            let dest = trash_dir.join(format!("{stamp}-{name}"));
            if fs::rename(abs_target, &dest).is_err() {
                copy_dir_or_file_raw(abs_target, &dest)?;
                if abs_target.is_dir() {
                    fs::remove_dir_all(abs_target)?;
                } else {
                    fs::remove_file(abs_target)?;
                }
            }
            return Ok(());
        }
    }
    trash::delete(abs_target).map_err(|err| {
        anyhow::anyhow!(
            "Failed to move `{}` to the system Trash: {err}",
            abs_target.display()
        )
    })
}

fn copy_dir_or_file_raw(src: &Path, dst: &Path) -> Result<()> {
    if dst.try_exists()? || dst.is_symlink() {
        anyhow::bail!("Duplicate import target: {}", dst.display());
    }
    if src.is_dir() {
        fs::create_dir(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_dir_or_file_raw(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
    }
    Ok(())
}

pub(super) fn copy_external_entry_filtered(
    src: &Path,
    dst: &Path,
    vault_root: &Path,
    first_imported_source: &mut Option<String>,
) -> Result<usize> {
    let mut copied = 0;
    if src.is_symlink() {
        anyhow::bail!("Cannot import a symbolic link: {}", src.display());
    }
    if src.is_dir() {
        fs::create_dir_all(dst)?;
        let mut entries: Vec<_> = fs::read_dir(src)?.collect::<std::io::Result<_>>()?;
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            copied += copy_external_entry_filtered(
                &entry.path(),
                &dst.join(name),
                vault_root,
                first_imported_source,
            )?;
        }
    } else if src.is_file() {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
        copied = 1;
        if first_imported_source.is_none() {
            if let Some(rel) = Vault::rel_path_from_abs(vault_root, dst) {
                if rel.starts_with("sources/") {
                    *first_imported_source = Some(rel);
                }
            }
        }
    }
    Ok(copied)
}

pub(super) fn render_starter_kickoff_case_md(
    name: &str,
    valid_mode: &str,
    description: &str,
) -> String {
    // Dated the day the project is created (PIT-35), not a fixed calendar day.
    let today = local_today();
    match valid_mode {
        "universal_core" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：万象事件脉络\"\ntrack: Universal-Life\ntags: [universal, life]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：万象事件脉络\n\n## 核心事件与因果复盘\n- [记录] #f-101 @{today} @自己 记录真实发生的客观事件、见闻或关键节点\n- [剖析] #n-102 @{today} @自己 归因剖析：梳理事件背后的深层原因与脉络连接\n  - <- causes: #f-101\n- [定夺] #d-103 @{today} @自己 关键定夺：明确下一步行动方向并沉淀个人经验准则\n  - <- causes: #n-102\n"
        ),
        "adr_architect" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：架构选型与排障复盘\"\ntrack: System-Architecture\ntags: [architecture, rca]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：架构选型与排障复盘\n\n## 现象指标与架构决议\n- [现象] #f-101 @{today} @核心服务 记录压测基线指标、线上异常现象或架构演进背景\n- [根因] #n-102 @{today} @核心服务 根因推演：定位系统瓶颈机制与关键技术约束\n  - <- causes: #f-101\n- [决议] #d-103 @{today} @核心服务 架构决议：敲定技术改造方案并明确架构红线\n  - <- causes: #n-102\n"
        ),
        "venture_decision" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：筹划博弈与操盘推演\"\ntrack: Venture-Strategy\ntags: [venture, strategy]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：筹划博弈与操盘推演\n\n## 局势筹码与下注拍板\n- [局势] #f-101 @{today} @核心项目 盘点当前市场客观信号、对手方动态与自身筹码\n- [推演] #n-102 @{today} @核心项目 博弈推演：测算潜在赔率胜率与各方核心利益诉求\n  - <- causes: #f-101\n- [拍板] #d-103 @{today} @核心项目 关键拍板：敲定资源投入上限与明确止损红线\n  - <- causes: #n-102\n"
        ),
        "research_inquiry" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：抽丝剥茧与深度求真\"\ntrack: Deep-Probe\ntags: [investigation, truth]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：抽丝剥茧与深度求真\n\n## 一手线索与交叉验证\n- [线索] #f-101 @{today} @核心主体 汇总一手访谈、实测数据与客观反常现象\n- [推论] #n-102 @{today} @核心主体 因果推论：顺着一手线索推导背后的真实运行机制\n  - <- causes: #f-101\n- [定论] #d-103 @{today} @核心主体 核实定论：排除伪命题干扰后得出经得起检验的结论\n  - <- causes: #n-102\n"
        ),
        "knowledge_inquiry" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：阅读与思辨札记\"\ntrack: Inquiry-Stream\ntags: [reading, philosophy]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：阅读与思辨札记\n\n## 原典摘录与认知迭代\n- [摘录] #f-101 @{today} @核心命题 记录触动思考的原典段落或现实见闻\n- [思辨] #n-102 @{today} @核心命题 跨书联结：将书中洞见与过往经验对照印证\n  - <- causes: #f-101\n- [新解] #d-103 @{today} @核心命题 认知更新：修正旧有偏见并沉淀阶段性定论\n  - <- causes: #n-102\n"
        ),
        "narrative_engine" => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：序章与命运脉络\"\ntrack: Main-Storyline\ntags: [story, worldbuilding]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：序章与命运脉络\n\n## 时代背景与暗线铺陈\n- [设定] #f-101 @{today} @主角 确立故事开篇的时代背景与核心人物处境\n- [伏笔] #n-102 @{today} @主角 埋下影响后续命运走向的关键悬念与暗线\n  - <- causes: #f-101\n- [名场面] #d-103 @{today} @主角 第一幕高潮：主角做出无法回头的宿命抉择\n  - <- causes: #n-102\n"
        ),
        _ => format!(
            "---\ncase_id: 01-kickoff\ntitle: \"{name}：知行破局与心智重塑\"\ntrack: Self-Mastery\ntags: [mastery, growth]\nstatus: active\nsummary: \"{description}\"\n---\n\n# {name}：知行破局与心智重塑\n\n## 痛点盲区与破局验证\n- [痛点] #f-101 @{today} @核心习惯 捕捉反复出现的行为卡点或情绪失控触发场景\n- [盲区] #n-102 @{today} @核心习惯 认知盲区：剖析逃避行为背后的底层恐惧与惯性假设\n  - <- causes: #f-101\n- [验证] #d-103 @{today} @核心习惯 最小验证：执行微习惯破局实验并记录真实正反馈\n  - <- causes: #n-102\n"
        ),
    }
}

/// The document a workbench opens on a vault: its first file, else the inbox case a write would
/// create. Never a starter-sample path ([PIT-37]).
pub(super) fn default_active_file(vault: &Vault) -> String {
    list_markdown_files_and_dirs_in_vault(vault)
        .0
        .first()
        .map(|f| f.rel_path.clone())
        .unwrap_or_else(|| format!("cases/{INBOX_CASE_ID}.md"))
}

pub(super) fn list_markdown_files_and_dirs_in_vault(
    vault: &Vault,
) -> (Vec<VaultFileEntry>, Vec<String>) {
    let mut entries = Vec::new();
    let root = vault.root();

    // 1. `.keystave/cases/*.md`
    let cases_dir = root.join(".keystave").join("cases");
    if let Ok(read_dir) = fs::read_dir(&cases_dir) {
        let mut paths: Vec<_> = read_dir
            .filter_map(|e| e.ok().map(|d| d.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        paths.sort();
        for p in paths {
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("doc")
                .to_string();
            let rel_path = format!("cases/{stem}.md");
            let raw = fs::read_to_string(&p).unwrap_or_default();
            let title = extract_title_from_md(&raw).unwrap_or_else(|| stem.clone());
            entries.push(VaultFileEntry {
                rel_path,
                id: stem,
                title,
                kind: "case".to_string(),
            });
        }
    }

    // 2. Recursive `<project_dir>/**/*.{md,markdown,txt}` (`sources/<subpath>`) + subdirectories
    let scan = scan_source_tree(root).unwrap_or_default();
    for rel_path in scan.files {
        let sub = rel_path.strip_prefix("sources/").unwrap_or(&rel_path);
        let abs_p = root.join(sub);
        let stem = Path::new(sub)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("doc")
            .to_string();
        let id = Path::new(sub)
            .with_extension("")
            .to_string_lossy()
            .replace('\\', "/");
        let raw = fs::read_to_string(&abs_p).unwrap_or_default();
        let title = extract_title_from_md(&raw).unwrap_or(stem);
        entries.push(VaultFileEntry {
            rel_path,
            id,
            title,
            kind: "source".to_string(),
        });
    }

    // 3. `.keystave/principles/*.md`
    let principles_dir = root.join(".keystave").join("principles");
    if let Ok(read_dir) = fs::read_dir(&principles_dir) {
        let mut sets = vault.db().indexed_principle_sets().unwrap_or_default();
        let mut paths: Vec<_> = read_dir
            .filter_map(|e| e.ok().map(|d| d.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        paths.sort();
        for p in paths {
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("doc")
                .to_string();
            let rel_path = format!("principles/{stem}.md");
            let raw = fs::read_to_string(&p).unwrap_or_default();
            let title = extract_title_from_md(&raw).unwrap_or_else(|| stem.clone());
            entries.push(VaultFileEntry {
                id: sets.remove(&rel_path).unwrap_or(stem),
                rel_path,
                title,
                kind: "principle".to_string(),
            });
        }
    }

    (entries, scan.dirs)
}

pub(super) fn extract_title_from_md(raw: &str) -> Option<String> {
    for line in raw.lines().take(20) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("title:") {
            return Some(rest.trim().trim_matches('"').trim_matches('\'').to_string());
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            return Some(rest.trim().to_string());
        }
    }
    None
}
