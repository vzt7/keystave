<br />
<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/keystave-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/design/keystave-wordmark-light.svg" />
    <img src="docs/design/keystave-wordmark-light.svg" alt="KEYSTAVE" height="24" />
  </picture>
</p>

<p align="center">
  <strong>Local-first causal memory and 2D / 3D spatial timeline workbench for humans and AI agents.</strong>
</p>

<p align="center">
  Keystave keeps your notes, decisions, and reasoning in plain local Markdown files, turning them into a live causal graph that tracks what happened, when you learned it, why a decision was made, and what needs review when an earlier assumption turns out to be wrong.
</p>

<p align="center">
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/github/v/release/vzt7/keystave?style=flat-square&label=Release&color=27272a" alt="Release" /></a>
  <a href="https://github.com/vzt7/keystave/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vzt7/keystave/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-27272a?style=flat-square" alt="Platform: macOS | Windows | Linux" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-27272a?style=flat-square" alt="License: AGPL-3.0-only" /></a>
</p>

<br />

---

## Highlights

- **Plain Markdown, Three-Tier Vault**: Capture free-form notes in `sources/`, structure causal nodes and decisions in `cases/`, and distill reusable rules into `principles/`. Your `.md` files remain the source of truth and work with Git or any editor.
- **Non-Destructive Invalidation & Time Travel**: Never overwrite history when a premise fails. Mark a node `falsified` to automatically flag dependent conclusions as `stale`, then either confirm a `stale` conclusion still holds (re-validate) or let it follow the falsification, with one click on its card. Drag the bottom timeline to see what was known at any point in the past.
- **Parallel What-If Sandbox**: Fork any node into an isolated `what-if/*` scenario to explore alternative decisions side by side without touching your main documents, then promote or discard with one click.
- **2D, 2.5D & Volumetric 3D Canvas**: Switch smoothly between 2D cards, 2.5D tabletops, and full 3D volumetric space across seven layouts and five visual themes, even on vaults with thousands of nodes.
- **Built for AI Agents (MCP + Optional Assistant)**: Connect Claude Code, Cursor, Codex, OpenCode, or Pi via MCP (stdio or local HTTP), and drop the generated project rules into `AGENTS.md`, `CLAUDE.md` or Cursor so agents know when to recall, record and falsify. Or use the optional built-in assistant with your own API key or local model. Close the window anytime to keep a lightweight MCP service running in the system tray.

---

## Quick Start

### 1. Download & Launch

Download the installer for your platform from [**Releases**](https://github.com/vzt7/keystave/releases):

- **macOS**: `Keystave_<version>_aarch64.dmg` (Apple Silicon) or `Keystave_<version>_x64.dmg` (Intel)
- **Windows**: `Keystave_<version>_x64-setup.exe` / `.msi` (x64) or `Keystave_<version>_arm64-setup.exe` (ARM64)
- **Linux**: `.AppImage`, `.deb`, or `.rpm` (`x86_64` and `ARM64`)

Open **Keystave**. On first launch, choose an existing notes folder or create a new project folder—Keystave mounts it in place (`<project_dir>/.keystave/`), with no account, cloud sign-in, or external database required.

> **macOS note:** If Gatekeeper warns about an unverified developer on first open, allow it in **System Settings → Privacy & Security → Open Anyway**.

### 2. Create a Project & Capture Reasoning

1. **Open or create a project folder**: Click **`+`** in the top bar to pick any local directory. Existing notes folders mount zero-copy as `sources/` without copying files; empty folders initialize with a scenario preset (general notes, architecture & incident review, research, strategy, or worldbuilding).
2. **Write in three tiers**: Organize raw notes and nested subfolders directly in `<project_dir>/` (`sources/`), map facts, hypotheses, and decisions in `.keystave/cases/`, and distill lasting takeaways into `.keystave/principles/`.
3. **Explore across space and time**: Toggle between the **Spatial Canvas** (`2D` / `2.5D` / `3D`) and the **Document Editor** (`⌘\` / `Ctrl+\`), drag the bottom **Timeline** to inspect what was known on any past date, or fork any card into a **`what-if/*`** sandbox branch to compare alternatives before committing.

### 3. Connect Your AI Agent (Optional)

- **External Coding & Research Agents (MCP)**: Open **Settings → MCP Integration** (or click **Copy MCP Config** in the system tray menu) to copy a one-click configuration for **Claude Code**, **Cursor**, **Codex CLI**, **OpenCode**, **DSH**, or **Pi**, regulated by your write permission (`allow_writes`, `confirm_writes`, or `read_only`). Copy **Project rules** from the same tab into your project's `AGENTS.md`, `CLAUDE.md`, or `.cursor/rules/keystave.mdc` so agents automatically recall prior decisions and record new ones. Closing the main window releases UI memory while keeping MCP active in the system tray.
- **Built-in Assistant (BYOK or Local Models)**: Press `⌘K` (`Ctrl+K`) to open the assistant panel, then configure **Settings → AI Model** with your own API key (OpenAI, Anthropic, or any OpenAI-compatible provider) or a local Ollama / LM Studio endpoint.

---

## Markdown Format at a Glance

Cases live in `cases/<slug>.md` as standard Markdown lists with lightweight inline tags and indented causal links:

```markdown
---
case_id: "search-migration"
title: "Search Index Migration"
mode: "decision_os"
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

- **Node tags**: `[fact]`, `[note]`, `[idea]`, `[decision]`, `[principle]` and each mode's own tags (such as `[决议]` or `[canon]`); any other `[tag]` is mapped to one of the five layers.
- **Modifiers** in parentheses: `folded`, `recorded @date` (when the vault learned it, if different from the event date), `falsified @date`, `stale`, `revalidated @date`. Keystave writes them for you.
- **Positive links**: `<- causes`, `<- supports`, `<- depends_on`, `-> links`
- **Negative links**: `! falsifies` (marks target `falsified` and cascades `stale` downstream), `! supersedes`

---

## CLI (Optional)

For terminal workflows or headless servers, grab the standalone `keystave-cli` archive from [**Releases**](https://github.com/vzt7/keystave/releases) and place `keystave` on your `PATH`:

```bash
keystave init ./my-vault                                           # Create a new vault
keystave status --vault ./my-vault                                 # Show vault summary and stale node count
keystave rebuild --vault ./my-vault                                # Rebuild the local index from Markdown
keystave undo --vault ./my-vault                                   # Revert the latest write
keystave mcp --vault ./my-vault                                    # Serve MCP over stdio
keystave rules --write AGENTS.md                                   # Inject or refresh agent rules (or CLAUDE.md)
keystave rules --format cursor --write .cursor/rules/keystave.mdc  # Inject or refresh Cursor rules
```

Without `--vault`, commands use `$KEYSTAVE_VAULT`, then the current folder (or an ancestor) if it holds `.keystave/`, then the active project registered in `~/.keystave/projects.json`.

<details>
<summary>Build from source (for contributors)</summary>

Requires **Rust** (stable), **Node.js 24+**, and **pnpm**:

```bash
pnpm install
pnpm dev                    # Launch desktop workbench in development mode
pnpm tauri:build            # Build native installer bundles
cargo build --release -p ks # Build standalone keystave CLI
```

</details>

---

## License

[AGPL-3.0-only](LICENSE)
