//! `keystave rules`: prints the block that tells external agents when to use Keystave
//! ([`keystave_core::agent_rules`]), or keeps it up to date inside a rules file.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use anyhow::{bail, Context, Result};
use clap::ValueEnum;
use keystave_core::agent_rules::{render_agent_rules, upsert_agent_rules, RulesFormat};
use keystave_core::{
    effective_ks_home_for_vault, is_initialized_vault_dir, list_projects_in_home,
    read_mcp_tray_config_in_home, resolve_project_root_in_home, resolve_vault_project_id_from_root,
    sanitize_project_slug,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum RulesFormatArg {
    /// Markdown for AGENTS.md or CLAUDE.md
    Markdown,
    /// A Cursor rule file (.cursor/rules/keystave.mdc)
    Cursor,
}

impl From<RulesFormatArg> for RulesFormat {
    fn from(arg: RulesFormatArg) -> Self {
        match arg {
            RulesFormatArg::Markdown => RulesFormat::Markdown,
            RulesFormatArg::Cursor => RulesFormat::Cursor,
        }
    }
}

/// Renders the rules for `project` (or the project MCP reaches by default) and prints them, or
/// writes them into `write`, replacing an earlier block and keeping everything around it.
pub fn run(
    vault_path: &Path,
    project: Option<&str>,
    format: RulesFormatArg,
    write: Option<&Path>,
) -> Result<()> {
    if !is_initialized_vault_dir(vault_path) {
        bail!(
            "No Keystave project at {}. Pass --vault <path> or run `keystave init` first.",
            vault_path.display()
        );
    }
    let project_id = resolve_rules_project(vault_path, project)?;
    let rendered = render_agent_rules(&project_id, format.into());
    match write {
        None => print!("{rendered}"),
        Some(target) => write_rules(target, &rendered, &project_id)?,
    }
    Ok(())
}

fn write_rules(target: &Path, rendered: &str, project_id: &str) -> Result<()> {
    let existing = match fs::read_to_string(target) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(e).with_context(|| format!("Cannot read {}", target.display())),
    };
    let next = upsert_agent_rules(existing.as_deref(), rendered)
        .with_context(|| format!("Cannot update {}", target.display()))?;
    if existing.as_deref() == Some(next.as_str()) {
        println!(
            "Keystave rules in {} are already up to date (project {project_id})",
            target.display()
        );
        return Ok(());
    }
    if let Some(parent) = target.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .with_context(|| format!("Cannot create {}", parent.display()))?;
    }
    fs::write(target, next).with_context(|| format!("Cannot write {}", target.display()))?;
    println!(
        "Wrote Keystave rules for project {project_id} to {}",
        target.display()
    );
    Ok(())
}

/// The named project when it exists; otherwise the one MCP reaches without a `project_id`: the
/// pinned scope, else the active project, else `vault_path`'s own `project_id`.
fn resolve_rules_project(vault_path: &Path, requested: Option<&str>) -> Result<String> {
    let ks_home = effective_ks_home_for_vault(vault_path);
    let (scope, active, _, _) = read_mcp_tray_config_in_home(&ks_home);
    let exists = |id: &str| {
        !id.is_empty()
            && resolve_project_root_in_home(&ks_home, id, Some(vault_path))
                .is_some_and(|p| is_initialized_vault_dir(&p))
    };
    let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        if scope != "all" {
            return Ok(scope);
        }
        return Ok(active
            .filter(|id| exists(id))
            .unwrap_or_else(|| resolve_vault_project_id_from_root(vault_path)));
    };
    let project_id = sanitize_project_slug(raw, "");
    if !exists(&project_id) {
        let available: Vec<String> = list_projects_in_home(&ks_home, Some(vault_path))
            .into_iter()
            .filter(|p| !p.path_missing)
            .map(|p| p.project_id)
            .collect();
        bail!(
            "Unknown project `{raw}`. Projects in this workspace: {}",
            available.join(", ")
        );
    }
    if scope != "all" && scope != project_id {
        eprintln!(
            "Note: Keystave's MCP access is pinned to project `{scope}`; agents reach `{project_id}` only once the hosted scope is set back to all projects."
        );
    }
    Ok(project_id)
}
