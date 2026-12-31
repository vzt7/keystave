pub mod mcp;

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use anyhow::{ensure, Context, Result};
use clap::{Parser, Subcommand};
use keystave_core::{embedding, Vault};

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
    /// Manage the shared local E5 model without opening a project or changing plugins
    Model {
        #[command(subcommand)]
        action: ModelAction,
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
}

#[derive(Debug, Subcommand)]
enum ModelAction {
    /// Show local availability and download permission as JSON
    Status,
    /// Allow downloads of this E5 revision and install it if missing or damaged
    Download,
    /// Verify and install the official E5 ZIP offline without changing download permission
    Import { zip: PathBuf },
    /// Revoke download permission and keep the installed model
    Revoke,
}

fn manage_model(action: ModelAction) -> Result<()> {
    let home = keystave_core::resolve_keystave_home_dir()
        .context("Set KEYSTAVE_HOME to an absolute application directory")?;
    ensure!(
        !keystave_core::is_untrusted_project_ks_home(&home, None),
        "KEYSTAVE_HOME must be outside project directories"
    );
    match action {
        ModelAction::Status => {}
        ModelAction::Download => {
            embedding::set_local_model_download_allowed(&home, true)?;
            embedding::download_local_model(&home, &AtomicBool::new(false)).context(
                "E5 installation failed. Run `keystave model revoke` to withdraw download permission.",
            )?;
        }
        ModelAction::Import { zip } => embedding::import_local_model(&home, &zip)?,
        ModelAction::Revoke => embedding::set_local_model_download_allowed(&home, false)?,
    }
    println!(
        "{:#}",
        serde_json::json!({
            "model": embedding::MODEL,
            "state": embedding::local_model_state(&home),
            "download_allowed": embedding::local_model_download_allowed(&home),
        })
    );
    Ok(())
}

fn require_vault_path(explicit: Option<&std::path::Path>) -> Result<PathBuf> {
    keystave_core::resolve_default_workspace_vault_path(explicit).filter(|dir| keystave_core::is_initialized_vault_dir(dir)).ok_or_else(|| {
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
            keystave_core::try_record_default_workspace_vault_path(vault.root())?;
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
                    keystave_core::try_record_default_workspace_vault_path(v.root())?;
                } else {
                    keystave_core::try_record_default_workspace_vault_path(explicit)?;
                }
                mcp::run_mcp_stdio(explicit)?;
            } else {
                mcp::run_mcp_stdio_optional(None)?;
            }
        }
        Commands::Model { action } => manage_model(action)?,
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
    }

    Ok(())
}
