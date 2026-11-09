<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/keystave-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/design/keystave-wordmark-light.svg" />
    <img src="docs/design/keystave-wordmark-light.svg" alt="KEYSTAVE" height="24" />
  </picture>
</p>

# Keystave

**Local-first causal memory and 2D / 3D spatial timeline workbench for humans and AI agents.**

Keystave keeps your notes, decisions, and reasoning in plain local Markdown files—and turns them into a live causal graph that tracks **what happened**, **when you learned it**, **why a decision was made**, and **what needs review when an earlier assumption turns out to be wrong**.

---

## Highlights

- **Plain Markdown, Three-Tier Vault** — Capture free-form notes in `sources/`, structure causal nodes and decisions in `cases/`, and distill reusable rules into `principles/`. Your `.md` files remain the source of truth and work with Git or any editor.
- **Non-Destructive Invalidation & Time Travel** — Never overwrite history when a premise fails. Mark a node `falsified` to automatically flag dependent conclusions as `stale`, and drag the bottom timeline to see what was known at any point in the past.
- **Parallel What-If Sandbox** — Fork any node into an isolated `what-if/*` scenario to explore alternative decisions side by side without touching your main documents, then promote or discard with one click.
- **2D, 2.5D & Volumetric 3D Canvas** — Switch smoothly between 2D cards, 2.5D tabletops, and full 3D volumetric space across seven layouts and five visual themes, even on vaults with thousands of nodes.
- **Built for AI Agents (MCP + Optional Assistant)** — Connect Claude Code, Cursor, Codex, OpenCode, or Pi via MCP (stdio or local HTTP), or use the optional built-in assistant with your own API key or local model. Close the window anytime to keep a lightweight MCP service running in the system tray.

---

## Quick Start

### 1. Run the Desktop App

Requires **Rust**, **Node.js 22+**, and **pnpm**.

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

Agents gain five tools: `keystave_overview`, `keystave_recall`, `keystave_upsert`, `keystave_invalidate`, and `keystave_branch_what_if`—governed by your write permission setting (`allow_writes`, `confirm_writes`, or `read_only`).

### 3. CLI Commands

```bash
keystave init ./my-vault              # Create a new vault
keystave status --vault ./my-vault    # Show vault summary and stale node count
keystave rebuild --vault ./my-vault   # Rebuild the local index from Markdown
keystave undo --vault ./my-vault      # Revert the latest write
```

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

- **Positive links**: `<- causes`, `<- supports`, `<- depends_on`, `-> links`
- **Negative links**: `! falsifies` (marks target `falsified` and cascades `stale` downstream), `! supersedes`

---

## Documentation

Architecture, design tokens, and contributor guides live in [`docs/`](docs/):

- **Design System**: [`DESIGN.md`](DESIGN.md) · [`Motion & Interactions`](docs/design/motion-and-interactions.md)
- **Architecture**: [`Storage & Schema`](docs/architecture/storage-and-schema.md) · [`Protocols & IPC`](docs/architecture/protocols-and-ipc.md)
- **Modules**: [`Spatial Workbench`](docs/modules/spatial-workbench.md) · [`Domain Modes`](docs/modules/domain-modes.md) · [`Canvas Themes`](docs/modules/canvas-themes.md) · [`Plugin Kernel`](docs/modules/plugin-kernel.md)
- **Engineering**: [`Canvas Performance`](docs/engineering/canvas-performance.md) · [`HUD React Migration`](docs/engineering/hud-react-migration.md) · [`Pitfalls Playbook`](docs/engineering/pitfalls-playbook.md)
