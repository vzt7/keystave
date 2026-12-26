//! Headless line-delimited JSON-RPC bridge around [`TauriHostBridge`] for full-stack Agentic E2E tests.
//!
//! Never shipped in release installers; invoked by `tests/agentic-e2e/deterministic.test.ts` (T1)
//! and `tests/agentic-e2e/t3Runner.ts` (T3) so the TypeScript `KeystavePiAgentRuntime` drives
//! the real Rust `WorkbenchController` + `Vault` + SQLite + Markdown AST weaver without needing a
//! GUI window. The project import E2E uses `--home` to boot the registry without a preset vault.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use anyhow::{Context, Result};
use keystave_desktop_tauri::TauriHostBridge;
use serde_json::{json, Value};

fn open_bridge() -> Result<TauriHostBridge> {
    let mut args = std::env::args_os().skip(1);
    let flag = args.next().context("expected --vault or --home")?;
    let path = PathBuf::from(args.next().context("missing bridge directory")?);
    if flag == "--home" {
        return TauriHostBridge::open_workspace(path, None, 1440, 900);
    }
    anyhow::ensure!(flag == "--vault", "expected --vault or --home");
    TauriHostBridge::open_or_init(path, 1440, 900)
}

fn main() -> Result<()> {
    let bridge = open_bridge()?;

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

        // Model setup belongs to the native shell. The test driver supplies
        // a fixture picker and cannot accept a path or URL in its IPC payload.
        let result = if command == "embedding_model" {
            serde_json::from_value(payload["action"].clone())
                .context("invalid model action")
                .and_then(|action| {
                    bridge.embedding_model(action, || {
                        std::env::var_os("KEYSTAVE_TEST_MODEL_PACKAGE")
                            .filter(|p| !p.is_empty())
                            .map(PathBuf::from)
                    })
                })
        } else {
            serde_json::from_value(req["knownRevisions"].clone())
                .context("invalid knownRevisions")
                .and_then(|known| {
                    bridge.dispatch_ipc_command_with_revisions(command, payload, known)
                })
        };
        let reply = match result {
            Ok(data) => json!({ "id": id, "ok": true, "data": data }),
            Err(err) => json!({ "id": id, "ok": false, "error": format!("{err:#}") }),
        };
        writeln!(stdout, "{}", serde_json::to_string(&reply)?)?;
        stdout.flush()?;
    }

    Ok(())
}
