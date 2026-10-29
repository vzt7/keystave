#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VAULT_DIR="${1:-$ROOT_DIR/demo-vault}"

echo "▶ Ensuring demo-vault is initialized at: $VAULT_DIR"
cargo run --quiet -p keystave-desktop-tauri --manifest-path "$ROOT_DIR/Cargo.toml" -- --vault "$VAULT_DIR" --once >/dev/null

echo "▶ Sending JSON-RPC 2.0 MCP requests (initialize -> tools/list -> keystave_overview -> keystave_recall @ 2026-06-20) to 'ks mcp'..."
cat << 'EOF' | cargo run --quiet -p ks --manifest-path "$ROOT_DIR/Cargo.toml" -- mcp --vault "$VAULT_DIR"
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"keystave_overview","arguments":{}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"keystave_recall","arguments":{"entities":["W女士"],"as_of_time":"2026-06-20","include_principles":true}}}
EOF
