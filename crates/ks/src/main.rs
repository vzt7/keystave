pub mod mcp;
mod rules;

use std::path::PathBuf;

use anyhow::Result;
use clap::{Parser, Subcommand};
use keystave_core::Vault;

#[derive(Debug, Parser)]
#[command(
    name = "keystave",
    version,
    about = "Keystave CLI & Bi-Temporal Case Vault MCP Server"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Initialize a new Keystave Vault directory with default modes, a themes folder, and sample case
    Init {
        /// Target vault path
        #[arg(default_value = ".")]
        path: PathBuf,
    },
    /// Show global Vault status, case counts, @entity trajectories, and recent mutations
    Status {
        /// Optional path to the Keystave Workspace Vault (defaults to active Keystave workspace)
        #[arg(long)]
        vault: Option<PathBuf>,
    },
    /// Cold-rebuild .keystave/graph.sqlite 100% deterministically from Markdown files
    Rebuild {
        /// Optional path to the Keystave Workspace Vault (defaults to active Keystave workspace)
        #[arg(long)]
        vault: Option<PathBuf>,
    },
    /// Revert the most recent mutation from mutation_log byte-for-byte
    Undo {
        /// Optional path to the Keystave Workspace Vault (defaults to active Keystave workspace)
        #[arg(long)]
        vault: Option<PathBuf>,
    },
    /// Start the headless MCP server over stdio
    Mcp {
        /// Optional path to the Keystave Workspace Vault (defaults to active Keystave workspace)
        #[arg(long)]
        vault: Option<PathBuf>,
    },
    /// Run non-blocking schema & structural lint checks for the active mode
    Lint {
        /// Output findings as JSON
        #[arg(long)]
        json: bool,
        /// Optional path to the Keystave Workspace Vault (defaults to active Keystave workspace)
        #[arg(long)]
        vault: Option<PathBuf>,
    },
    /// Print the rules that tell external agents when to use Keystave, or keep them up to date in a rules file
    Rules {
        /// Project the rules point agents at (defaults to the pinned MCP scope, else the active project)
        #[arg(long)]
        project: Option<String>,
        /// Output format
        #[arg(long, value_enum, default_value_t = rules::RulesFormatArg::Markdown)]
        format: rules::RulesFormatArg,
        /// Insert or refresh the marked block in this file (AGENTS.md, CLAUDE.md, .cursor/rules/keystave.mdc) instead of printing it
        #[arg(long, value_name = "FILE")]
        write: Option<PathBuf>,
        /// Optional path to the Keystave Workspace Vault (defaults to active Keystave workspace)
        #[arg(long)]
        vault: Option<PathBuf>,
    },
}

fn require_vault_path(explicit: Option<&std::path::Path>) -> Result<PathBuf> {
    keystave_core::resolve_default_workspace_vault_path(explicit).ok_or_else(|| {
        anyhow::anyhow!(
            "No active Keystave project directory configured. Pass `--vault <dir>` or run `keystave init <dir>` first."
        )
    })
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Init { path } => {
            let vault = Vault::init(&path)?;
            keystave_core::record_default_workspace_vault_path(vault.root());
            let overview = vault.overview()?;
            println!(
                "Initialized Keystave Vault at {}\n  Cases: {}, Active Nodes: {}, Falsified: {}, Principles: {}",
                vault.root().display(),
                overview.total_cases,
                overview.active_nodes,
                overview.falsified_nodes,
                overview.total_principles
            );
        }
        Commands::Status { vault } => {
            let vault_path = require_vault_path(vault.as_deref())?;
            let mut v = Vault::open(&vault_path)?;
            v.sync_all()?;
            let overview = v.overview()?;
            println!("{}", serde_json::to_string_pretty(&overview)?);
        }
        Commands::Rebuild { vault } => {
            let vault_path = require_vault_path(vault.as_deref())?;
            let mut v = Vault::open(&vault_path)?;
            let stats = v.rebuild()?;
            println!("{}", serde_json::to_string_pretty(&stats)?);
        }
        Commands::Undo { vault } => {
            let vault_path = require_vault_path(vault.as_deref())?;
            let mut v = Vault::open(&vault_path)?;
            let undone = v.undo()?;
            println!("{}", serde_json::to_string_pretty(&undone)?);
        }
        Commands::Mcp { vault } => {
            if let Some(explicit) = vault.as_deref() {
                if !keystave_core::is_initialized_vault_dir(explicit) {
                    let v = Vault::init(explicit)?;
                    keystave_core::record_default_workspace_vault_path(v.root());
                } else {
                    keystave_core::record_default_workspace_vault_path(explicit);
                }
            }
            let vault_path = require_vault_path(vault.as_deref())?;
            mcp::run_mcp_stdio(&vault_path)?;
        }
        Commands::Lint { json, vault } => {
            let vault_path = require_vault_path(vault.as_deref())?;
            let mut v = Vault::open(&vault_path)?;
            v.sync_all()?;
            let findings = v.lint_findings("main")?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "mode": v.active_mode_id(),
                        "count": findings.len(),
                        "findings": findings,
                    }))?
                );
            } else if findings.is_empty() {
                println!("No schema findings (mode: {}).", v.active_mode_id());
            } else {
                for f in &findings {
                    let loc = match (f.case_id.as_deref(), f.node_id.as_deref()) {
                        (Some(c), Some(n)) => format!(" ({c} #{n})"),
                        (None, Some(n)) => format!(" (#{n})"),
                        (Some(c), None) => format!(" ({c})"),
                        (None, None) => String::new(),
                    };
                    println!(
                        "[{}] {}{}: {}",
                        f.severity.to_ascii_uppercase(),
                        f.code,
                        loc,
                        f.message
                    );
                }
            }
        }
        Commands::Rules {
            project,
            format,
            write,
            vault,
        } => {
            let vault_path = require_vault_path(vault.as_deref())?;
            rules::run(&vault_path, project.as_deref(), format, write.as_deref())?;
        }
    }

    Ok(())
}
