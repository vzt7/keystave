#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VAULT_DIR="${1:-$ROOT_DIR/demo-vault}"
PORT="${2:-1420}"

echo "🌌 Launching Keystone 2D/2.5D/3D Bi-Temporal Workbench on http://127.0.0.1:${PORT} ..."
exec cargo run -p keystone-desktop-tauri --manifest-path "$ROOT_DIR/Cargo.toml" -- --vault "$VAULT_DIR" --port "$PORT"
