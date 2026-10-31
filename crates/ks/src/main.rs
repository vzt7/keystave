pub mod mcp;

use std::path::PathBuf;

use anyhow::Result;
use clap::{Parser, Subcommand};
use keystave_core::Vault;

#[derive(Debug, Parser)]
#[command(
    name = "ks",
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
        /// Path to the Keystave Vault
        #[arg(long, default_value = ".")]
        vault: PathBuf,
    },
    /// Cold-rebuild .keystave/graph.sqlite 100% deterministically from Markdown files
    Rebuild {
        /// Path to the Keystave Vault
        #[arg(long, default_value = ".")]
        vault: PathBuf,
    },
    /// Revert the most recent mutation from mutation_log byte-for-byte
    Undo {
        /// Path to the Keystave Vault
        #[arg(long, default_value = ".")]
        vault: PathBuf,
    },
    /// Start the headless MCP server over stdio
    Mcp {
        /// Path to the Keystave Vault
        #[arg(long, default_value = ".")]
        vault: PathBuf,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Init { path } => {
            let vault = Vault::init(&path)?;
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
            let mut v = Vault::open(&vault)?;
            v.sync_all()?;
            let overview = v.overview()?;
            println!("{}", serde_json::to_string_pretty(&overview)?);
        }
        Commands::Rebuild { vault } => {
            let mut v = Vault::open(&vault)?;
            let stats = v.rebuild()?;
            println!("{}", serde_json::to_string_pretty(&stats)?);
        }
        Commands::Undo { vault } => {
            let mut v = Vault::open(&vault)?;
            let undone = v.undo()?;
            println!("{}", serde_json::to_string_pretty(&undone)?);
        }
        Commands::Mcp { vault } => {
            mcp::run_mcp_stdio(&vault)?;
        }
    }

    Ok(())
}
