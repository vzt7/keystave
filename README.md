<p align="center">
  <img src="assets/brand/keystave-banner.svg" alt="KEYSTAVE — Agent-first personal causal memory" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/github/v/release/vzt7/keystave?style=flat-square&label=Release&color=27272a" alt="Release" /></a>
  <a href="https://github.com/vzt7/keystave/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vzt7/keystave/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-27272a?style=flat-square" alt="Platform: macOS | Windows | Linux" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-27272a?style=flat-square" alt="License: AGPL-3.0-only" /></a>
</p>

---

Mount any local notes folder in place and let your AI agent organize facts, reasoning, and decisions into a live bi-temporal causal graph.

## Highlights

- **Built-in Chat & External MCP**: Talk in **Chat** using local Ollama / LM Studio or your own API key, or connect **Claude Code, Cursor, Codex CLI, OpenCode, DSH, or Pi** via MCP. Close the window anytime to keep the MCP daemon running in the system tray.
- **Zero-Copy Import**: Point Keystave at any local folder or Git repo—your original files stay untouched as `sources/`, while the Agent extracts structured causal nodes into `.keystave/cases/` with `@source` line citations after your approval.
- **Non-Destructive Invalidation & Time Travel**: When a premise fails, mark it `falsified` to flag downstream dependents `stale` without overwriting history. Scrub the timeline to inspect what was known on any past date, with full undo.
- **Parallel What-If Sandbox**: Fork any decision into an isolated `what-if/*` branch without touching mainline Markdown, then promote or discard with one click.
- **2D / 2.5D / 3D Canvas & Plain Markdown**: Switch **Canvas | Chat** or **Agent | Doc** anytime to inspect causal chains across 4 semantic layouts (with 3D forms), 7 domain modes, 5 themes, and a Document Board—or edit the Markdown directly.

---

## Quick Start

### 1. Download & Open a Local Folder

Download from [**Releases**](https://github.com/vzt7/keystave/releases):

- **macOS**: Apple Silicon (`aarch64.dmg`) · Intel (`x64.dmg`)
- **Windows**: x64 (`x64-setup.exe` / `.msi`) · ARM64 (`arm64-setup.exe`)
- **Linux**: `.deb` / `.rpm` (`x86_64`, `ARM64`)

Choose any existing notes folder or create a new directory. Keystave mounts it zero-copy in place (`<project_dir>/.keystave/`) with no account or cloud sync.

### 2. Connect Your Agent

Enable either path—or both—in **First-Run Setup**, **Chat**, or **Settings**:

- **Built-in Agent**: Activate detected Ollama / LM Studio in one click, or pick `OpenAI-Compat`, `OpenAI`, or `Anthropic` and either reference an environment variable (`api_key_env`) or paste your API key (encrypted locally in `~/.keystave/secrets.enc` via OS Keychain / Windows DPAPI / Linux Secret Service, with `0600` `secrets.toml` fallback in headless environments).
- **External Agent (MCP)**: Copy the config snippet for your client and follow live writes in **Activity**.

### 3. Build & Maintain Your Graph

- **Existing notes**: Click **Scan All Notes & Propose Plan**—the Agent scans read-only and writes into `.keystave/cases/` only after you confirm.
- **Empty project**: Click **Start 3-Question Kickoff** to draft your initial causal graph.
- **Day-to-day**: Log findings, flag contradictions, compare `what-if/*` branches, or distill lessons into `principles/`. Every write is undoable.

### 4. Inspect Anytime

Switch **Canvas | Chat**, toggle **Agent | Doc**, or click any `#node-id`, `@YYYY-MM-DD`, `what-if/<slug>`, or file chip in a reply to jump straight to the spatial canvas or Markdown editor.

---

## Plain Markdown Under the Hood

Your Agent maintains plain, Git-friendly Markdown under `.keystave/cases/<slug>.md`:

```markdown
---
case_id: "search-migration"
title: "Search Index Migration"
track: "Core-Platform"
status: "active"
---

## Benchmark & Decision
- [fact] #f-101 @2026-04-10 @Search Cold-start latency reached 420ms
  - @source: sources/bench-notes.md#L4-L12
- [idea] #n-301 @2026-04-11 @Search (folded, falsified @2026-04-14) External vector daemon is required
- [note] #i-201 @2026-04-14 @Search Local full-text index reaches 1.8ms recall without extra processes
  - <- causes: #f-101
  - ! falsifies: #n-301
- [decision] #d-401 @2026-04-15 @Search Adopt embedded index as default
  - <- causes: #i-201
```

- **Three tiers**: `sources/` (your notes in place), `.keystave/cases/` (causal nodes), `.keystave/principles/` (reusable rules).
- **Tags**: `[fact]`, `[note]`, `[idea]`, `[question]`, `[option]`, `[decision]`, `[outcome]`, `[goal]`, `[principle]` (plus mode vocabulary tags mapping to 8 semantic classes).
- **Modifiers**: Maturity (`draft`, `working`, `settled`), view (`folded`), and bi-temporal state (`recorded @date`, `falsified @date`, `stale`, `revalidated @date`).
- **Links**: Positive (`<- causes`, `<- supports`, `<- depends_on`, `-> links`) and negative (`! falsifies`, `! supersedes`).

---

## CLI (Optional)

Grab the standalone `keystave-cli` archive from [**Releases**](https://github.com/vzt7/keystave/releases) and place `keystave` on your `PATH`:

```bash
keystave init ./my-vault                                           # Create a new vault
keystave status --vault ./my-vault                                 # Show vault summary and stale count
keystave rebuild --vault ./my-vault                                # Rebuild local index from Markdown
keystave undo --vault ./my-vault                                   # Revert the latest write
keystave mcp --vault ./my-vault                                    # Serve MCP over stdio
keystave lint --vault ./my-vault                                   # Run schema & edge lint
```

Without `--vault`, commands resolve `$KEYSTAVE_VAULT`, then `./.keystave/`, then the active project in `~/.keystave/projects.json`.

<details>
<summary>Build from source</summary>

Requires **Rust** (stable), **Node.js 24+**, and **pnpm**:

```bash
pnpm install
pnpm dev                    # Launch desktop workbench in development mode
pnpm tauri:build            # Build native installer bundles
cargo build --release -p ks # Build standalone keystave CLI
```

To try the [project templates and import walkthrough](tests/datasets/README.md#replaying-the-desktop-import), install the Chromium headless shell, run `pnpm test:projects --keep`, then `pnpm projects:open`. Each run keeps a separate local project registry and screenshot gallery.

</details>

---

## License

Keystave is dual-licensed:

- **Open Source**: [GNU Affero General Public License v3.0 only (AGPL-3.0-only)](LICENSE) — free to use, modify, and self-host under AGPL-3.0-only. Your local Markdown notes and data remain 100% yours.
- **Commercial License**: For closed-source integration, proprietary redistribution, or enterprise deployments without AGPL-3.0-only obligations, contact [vzt7.zed@gmail.com](mailto:vzt7.zed@gmail.com).

The **Keystave** name, logo, and brand assets are trademarks of the author and are not covered by the open-source code license.
