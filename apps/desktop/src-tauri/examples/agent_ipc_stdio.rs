//! Headless line-delimited JSON-RPC bridge around [`TauriHostBridge`] for full-stack Agentic E2E tests.
//!
//! Never shipped in release installers; invoked by `tests/agentic-e2e/deterministic.test.ts` (T1)
//! and `tests/agentic-e2e/liveEval.test.ts` (T3) so the TypeScript `KeystavePiAgentRuntime` drives
//! the real Rust `WorkbenchController` + `Vault` + SQLite + Markdown AST weaver without needing a
//! GUI window.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use anyhow::{Context, Result};
use keystave_desktop_tauri::TauriHostBridge;
use serde_json::{json, Value};

fn parse_vault_arg() -> Result<PathBuf> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--vault" {
            let v = args.next().context("missing path after --vault")?;
            return Ok(PathBuf::from(v));
        }
    }
    anyhow::bail!("usage: agent_ipc_stdio --vault <path>");
}

fn main() -> Result<()> {
    let vault_path = parse_vault_arg()?;
    let bridge = TauriHostBridge::open_or_init(&vault_path, 1440, 900)?;

    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();

    for line in stdin.lock().lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                writeln!(
                    stdout,
                    "{}",
                    json!({ "id": null, "ok": false, "error": format!("invalid json: {err}") })
                )?;
                stdout.flush()?;
                continue;
            }
        };
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let command = req.get("command").and_then(Value::as_str).unwrap_or("");
        let payload = req.get("payload").cloned().unwrap_or_else(|| json!({}));

        let reply = match bridge.dispatch_ipc_command(command, payload) {
            Ok(data) => json!({ "id": id, "ok": true, "data": data }),
            Err(err) => json!({ "id": id, "ok": false, "error": format!("{err:#}") }),
        };
        writeln!(stdout, "{}", serde_json::to_string(&reply)?)?;
        stdout.flush()?;
    }

    Ok(())
}
