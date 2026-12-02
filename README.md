<br />
<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/keystave-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/keystave-wordmark-light.svg" />
    <img src="assets/brand/keystave-wordmark-light.svg" alt="KEYSTAVE" height="24" />
  </picture>
</p>

<p align="center">
  <strong>Agent-first local causal memory workbench — talk to your AI agent; inspect in 2D / 3D space and plain Markdown whenever you need the big picture.</strong>
</p>

<p align="center">
  Keystave mounts any local folder of notes in place and puts an AI agent (built-in or external via MCP) in charge of organizing your facts, reasoning, and decisions into a live bi-temporal causal graph—tracking what happened, when you learned it, why a decision was made, and what needs review when an assumption breaks.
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

- **Agent-First Workflow (Built-in Agent & External MCP as Equal First-Class Engines)**: Work primarily through natural language in the **Chat** stage using a built-in model (auto-detecting local Ollama / LM Studio, or your own OpenAI / Anthropic / OpenAI-compatible API key), or connect **Claude Code, Cursor, Codex CLI, OpenCode, DSH, or Pi** via MCP with 1-click project rules injection (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/keystave.mdc`). Close the window anytime to keep a lightweight MCP daemon running in the system tray.
- **Zero-Copy Import & Guided Two-Phase Onboarding**: Point Keystave at any existing notes folder or Git repository—your original files stay untouched as `sources/`. Immediately after import, the Agent scans your folder read-only, proposes a topic-grouped extraction plan, and waits for your confirmation before writing structured causal nodes into `.keystave/cases/` with exact `@source` line citations.
- **Non-Destructive Invalidation & Time Travel**: Never overwrite history when a premise fails. When evidence disproves an earlier assumption, the Agent (or you) marks it `falsified`, automatically flags downstream dependents as `stale`, and lets you re-validate or update conclusions with full undo. Scrub the bottom timeline to see what was known on any past date.
- **Parallel What-If Sandbox**: Ask the Agent to fork any decision into an isolated `what-if/*` branch (persisted incrementally in `.keystave/what-if/<slug>.md` and replayed into SQLite without touching mainline Markdown), then promote or discard with one click.
- **On-Demand 2D / 2.5D / 3D Canvas & Plain Markdown**: Switch top-bar tabs (**Canvas | Chat**) or the right drawer switch (**Copilot | Docs**) anytime to audit causal chains visually across seven layouts and five themes, or inspect and edit the underlying plain Markdown files directly.

---

## Quick Start

### 1. Download & Import a Local Folder

Download the installer for your platform from [**Releases**](https://github.com/vzt7/keystave/releases):

- **macOS**: `Keystave_<version>_aarch64.dmg` (Apple Silicon) or `Keystave_<version>_x64.dmg` (Intel)
- **Windows**: `Keystave_<version>_x64-setup.exe` / `.msi` (x64) or `Keystave_<version>_arm64-setup.exe` (ARM64)
- **Linux**: `.deb` or `.rpm` (`x86_64` and `ARM64`)

Open **Keystave** and choose an existing notes folder or create a new directory. Keystave mounts it zero-copy (`<project_dir>/.keystave/`) with no account, cloud sync, or external database required, and opens directly into the **Chat** stage.

### 2. Activate Your Agent (Core Step)

The **Chat** launchpad presents two equal paths side by side—activate either (or both):

- **Built-in Agent (In-App Chat)**: If Ollama or LM Studio is running locally, Keystave detects it for 1-click activation. Otherwise pick a provider preset (`OpenAI-Compatible`, `OpenAI`, or `Anthropic`), paste your API key (stored strictly in local `0600 ~/.keystave/config.toml`), and click **Save & Activate Built-in Agent**.
- **External Agent (MCP)**: Copy the setup snippet for **Claude Code**, **Cursor**, **Codex CLI**, **OpenCode**, **DSH**, or **Pi**, click **`AGENTS.md` / `CLAUDE.md` / Cursor Rule** (confirmed via popover) to inject Keystave's project rules into your folder, and monitor live writes in the **Activity** view.

### 3. Let Your Agent Digest the Project & Start Conversing

- **Imported an existing notes folder?** Click **Scan All Notes & Propose Plan** (or check specific priority files first). The Agent runs a strictly read-only scan via `keystave_overview`, `keystave_list_sources`, and `keystave_read_document`, presents a proposed topic plan, and writes structured nodes into `.keystave/cases/` only after you click **Confirm Plan & Start Extraction**.
- **Started an empty project?** Click **Start 3-Question Kickoff** so the Agent interviews you based on your project mode and drafts your initial causal graph for confirmation.
- **Day-to-day**: Just talk to the Agent—ask why an earlier decision was made, log new findings, flag contradictions, compare `what-if/*` options, or distill recurring lessons into `principles/`. Every write is recorded and undoable.

### 4. Inspect on the Canvas & Docs Whenever You Need

Use the top bar (**Canvas | Chat**), the drawer switch (**Copilot | Docs**), or click any `#node-id`, `@YYYY-MM-DD`, `what-if/<slug>`, or file chip inside an Agent reply to jump straight to the **Spatial Canvas** (`2D` / `2.5D` / `3D`, Timeline scrubber, What-If dock) or the **Markdown Editor**.

---

## Under the Hood: Plain Markdown Maintained by Your Agent

You don't need to write Keystave's causal syntax by hand—your Agent maintains it for you in plain local Markdown under `.keystave/cases/<slug>.md`, so everything stays human-readable, Git-friendly, and inspectable in any editor:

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

- **Three tiers**: Free-form notes stay in place in `<project_dir>/` (`sources/`), structured causal nodes live in `.keystave/cases/`, and reusable rules live in `.keystave/principles/`.
- **Semantic classes & tags**: Built-in tags (`[fact]`, `[note]`, `[idea]`, `[question]`, `[option]`, `[decision]`, `[outcome]`, `[goal]`, `[principle]`) and domain-mode vocabulary tags (such as `[决议]` or `[canon]`) map cleanly to 8 semantic classes.
- **Bi-temporal modifiers**: `folded`, `recorded @date`, `falsified @date`, `stale`, `revalidated @date`.
- **Polarized links**: Positive (`<- causes`, `<- supports`, `<- depends_on`, `-> links`) and negative (`! falsifies`, `! supersedes`).

---

## CLI (Optional)

For terminal workflows or headless servers, grab the standalone `keystave-cli` archive from [**Releases**](https://github.com/vzt7/keystave/releases) and place `keystave` on your `PATH`:

```bash
keystave init ./my-vault                                           # Create a new vault
keystave status --vault ./my-vault                                 # Show vault summary and stale node count
keystave rebuild --vault ./my-vault                                # Rebuild the local index from Markdown
keystave undo --vault ./my-vault                                   # Revert the latest write
keystave mcp --vault ./my-vault                                    # Serve MCP over stdio
keystave lint --vault ./my-vault                                   # Run non-blocking schema & edge lint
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
