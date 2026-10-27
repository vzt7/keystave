#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VAULT_DIR="${1:-$ROOT_DIR/demo-vault}"
PORT="${2:-4319}"

echo "📦 Building CodeMirror 6 Live-Preview & Obsidian Split IDE bundle..."
pnpm --dir "$ROOT_DIR" --filter @keystone/desktop build

echo "🟣 Launching Keystone Native Desktop Workbench (MCP HTTP endpoint: http://127.0.0.1:${PORT}/api/mcp) ..."
exec cargo run -p keystone-desktop-tauri --manifest-path "$ROOT_DIR/Cargo.toml" -- --vault "$VAULT_DIR" --port "$PORT"
