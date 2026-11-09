//! `keystave rules`: prints the block that tells external agents when to use Keystave
//! ([`keystave_core::agent_rules`]), or keeps it up to date inside a rules file.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use anyhow::{bail, Context, Result};
use clap::ValueEnum;
use keystave_core::agent_rules::{render_agent_rules, upsert_agent_rules, RulesFormat};
use keystave_core::{
    list_workspace_projects, read_workspace_mcp_tray_config, resolve_project_vault_root,
    resolve_vault_project_id, resolve_workspace_primary_root, sanitize_project_slug,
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
    let primary_root = resolve_workspace_primary_root(vault_path);
    if !primary_root.join(".keystave").is_dir() {
        bail!(
            "No Keystave workspace at {}. Pass --vault <path> or run `keystave init` first.",
            primary_root.display()
        );
    }
    let project_id = resolve_rules_project(&primary_root, project)?;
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
/// pinned scope, else the active project, else the primary root's.
fn resolve_rules_project(primary_root: &Path, requested: Option<&str>) -> Result<String> {
    let (scope, active, _, _) = read_workspace_mcp_tray_config(primary_root);
    let exists = |id: &str| {
        !id.is_empty()
            && resolve_project_vault_root(primary_root, id)
                .join(".keystave")
                .is_dir()
    };
    let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        if scope != "all" {
            return Ok(scope);
        }
        return Ok(active
            .filter(|id| exists(id))
            .unwrap_or_else(|| resolve_vault_project_id(primary_root, primary_root)));
    };
    let project_id = sanitize_project_slug(raw, "");
    if !exists(&project_id) {
        let available: Vec<String> = list_workspace_projects(primary_root)
            .into_iter()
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
