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
  Keystave keeps your notes, decisions, and reasoning in plain local Markdown files—and turns them into a live causal graph that tracks what happened, when you learned it, why a decision was made, and what needs review when an earlier assumption turns out to be wrong.
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#markdown-format-at-a-glance">Markdown Format</a> ·
  <a href="#license">License</a>
</p>

<br/>

---

## Highlights

- **Plain Markdown, Three-Tier Vault** — Capture free-form notes in `sources/`, structure causal nodes and decisions in `cases/`, and distill reusable rules into `principles/`. Your `.md` files remain the source of truth and work with Git or any editor.
- **Non-Destructive Invalidation & Time Travel** — Never overwrite history when a premise fails. Mark a node `falsified` to automatically flag dependent conclusions as `stale`, then either confirm a `stale` conclusion still holds (re-validate) or let it follow the falsification, with one click on its card. Drag the bottom timeline to see what was known at any point in the past.
- **Parallel What-If Sandbox** — Fork any node into an isolated `what-if/*` scenario to explore alternative decisions side by side without touching your main documents, then promote or discard with one click.
- **2D, 2.5D & Volumetric 3D Canvas** — Switch smoothly between 2D cards, 2.5D tabletops, and full 3D volumetric space across seven layouts and five visual themes, even on vaults with thousands of nodes.
- **Built for AI Agents (MCP + Optional Assistant)** — Connect Claude Code, Cursor, Codex, OpenCode, or Pi via MCP (stdio or local HTTP), and drop the generated project rules into `AGENTS.md`, `CLAUDE.md` or Cursor so agents know when to recall, record and falsify. Or use the optional built-in assistant with your own API key or local model. Close the window anytime to keep a lightweight MCP service running in the system tray.

---

## Quick Start

### 1. Run the Desktop App

Download the latest installer for **macOS** (`.dmg`), **Windows** (`.exe` / `.msi`), or **Linux** (`.AppImage` / `.deb` / `.rpm`) from [**Releases**](https://github.com/vzt7/keystave/releases), or build from source (requires **Rust**, **Node.js 22+**, and **pnpm**):

```bash
# Optional: initialize a demo vault with sample projects
cargo run -p ks -- init ./demo-vault
python3 scripts/seed-mock-data.py --vault ./demo-vault

# Build and launch the desktop workbench
pnpm --filter @keystave/desktop start

# Or launch in hot-reload development mode
pnpm dev
```

### 2. Connect Your AI Agent (MCP)

Open **Settings → MCP Integration** in the desktop app (or click **Copy MCP Config** in the system tray menu) to copy a ready-to-use configuration for **Claude Code**, **Cursor**, **Codex CLI**, **OpenCode**, **DSH**, or **Pi**.

Or connect via the CLI over stdio:

```bash
cargo install --path crates/ks
keystave mcp
```

Agents gain five tools: `keystave_overview`, `keystave_recall`, `keystave_upsert`, `keystave_invalidate`, and `keystave_branch_what_if`—governed by your write permission setting (`allow_writes`, `confirm_writes`, or `read_only`). The server speaks MCP protocol revision `2026-07-28` (stateless, no `initialize` handshake).

To tell agents *when* to use those tools, copy **Project rules** from the same settings tab, or write them straight into your repository's rules file:

```bash
keystave rules --write AGENTS.md                                       # or CLAUDE.md
keystave rules --format cursor --write .cursor/rules/keystave.mdc      # Cursor
```

Re-running the command refreshes only the block between the `keystave:rules` markers and leaves the rest of the file alone.

### 3. CLI Commands

```bash
keystave init ./my-vault              # Create a new vault
keystave status --vault ./my-vault    # Show vault summary and stale node count
keystave rebuild --vault ./my-vault   # Rebuild the local index from Markdown
keystave undo --vault ./my-vault      # Revert the latest write
keystave mcp --vault ./my-vault       # Serve MCP over stdio
keystave rules --project <id>         # Print the agent rules for one project
```

Without `--vault`, commands use `$KEYSTAVE_VAULT`, then the current folder if it holds a `.keystave/`, then the workspace recorded by the last `keystave init` or `keystave mcp --vault` (`~/.keystave/workspace_path`).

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

## License

[AGPL-3.0-only](LICENSE)
