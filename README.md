<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/keystave-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/design/keystave-wordmark-light.svg" />
    <img src="docs/design/keystave-wordmark-light.svg" alt="KEYSTAVE" height="24" />
  </picture>
</p>

# Keystave

**Local-First Bi-Temporal Case Vault & Causal Memory for Agents, with a 2D / 2.5D / 3D Spatial Timeline Workbench.**

Keystave turns long-running engineering decisions, root-cause investigations, and multi-thread narratives into plain local Markdown files backed by a `<5ms` derived SQLite causal graph (`WAL` + `FTS5`) and an interactive 2D / 3D spatial canvas.

Instead of burying reasoning inside ephemeral chat logs or overwriting past docs when assumptions change, Keystave records **what was known**, **when it happened**, **why a decision was made**, and **what becomes stale when an earlier premise is falsified**—giving both humans and AI agents a durable, verifiable memory.

---

## Key Features

- **Three-Tier Epistemic Funnel**:
  - **`sources/*.md` (Raw Captures)**: Free-form notes, meeting transcripts, logs, and research snippets cited with exact line ranges (`@source: sources/<file>.md#L4-L12`).
  - **`cases/*.md` (Causal Graph)**: Structured bi-temporal nodes (`[fact]`, `[idea]`, `[note]`, `[decision]`, `[outcome]`), `@entity` trajectories, and polarized directed edges (`<- causes`, `<- supports`, `<- depends_on`, `-> links`, `! falsifies`, `! supersedes`).
  - **`principles/*.md` (Distilled Rules)**: Cross-case guidelines, architectural invariants, and domain lore automatically surfaced when recalling related cases.
- **Bi-Temporal Non-Destructive Invalidation & Time-Travel**:
  - Every node carries two times: when it happened (`@<event_time>`) and when the vault learned it (`recorded @<date>`). Each write stamps the second: a new node is recorded today, a rewritten one keeps its first date.
  - Invalidating a past hypothesis or decision never deletes history. Keystave marks the node `falsified`, records `invalidated_at` (today's date unless you give one), links the counter-evidence via a `--[FALSIFIES]->` edge, and automatically cascades `stale` status to downstream dependent conclusions.
  - Drag the bottom **Timeline Scrubber** to inspect the state of knowledge at any historical `as_of_time` snapshot: a fact learned today about last January is not there in February. Hand-written nodes without `recorded @` count as known since they happened.
- **Counterfactual What-If Sandbox (`what-if/*`)**:
  - Fork any node into an isolated counterfactual branch stored strictly in SQLite without modifying mainline `.md` files.
  - Simulate alternative decisions, inspect downstream `falsified` and `stale` blast radii in dedicated parallel swimlanes, compare multiple branches side by side, and either **Promote** a validated branch into mainline Markdown or **Discard** it.
- **2D / 2.5D / 3D Spatial Workbench**:
  - Smoothly morph between 2D workflow cards and 2.5D / 3D spatial dioramas.
  - Switch across four deterministic layout engines (**Layered Causal DAG**, **Chronological Timeline**, **Radial Hub**, and **Compact Matrix**) and five built-in canvas themes (**Cosmos**, **Sky**, **Metropolis**, **Oasis**, and **Studio**), or define custom themes in `.keystave/themes/*.yml`.
  - Audit graph health with the built-in **Risk Radar** (cascade blast radius, unverified claims, and stale dependencies), edit Markdown live in CodeMirror 6, and inspect or revert any change via the **Mutation Diff & Undo** history.
- **MCP-First External Agent Integration + Built-in Assistant**:
  - **External Agents (MCP)**: Connect **Claude Code**, **Cursor**, **Codex CLI**, **OpenCode**, **DSH**, **Pi**, or any MCP 2026-07-28 client over stdio (`keystave mcp`) or loopback HTTP (`http://127.0.0.1:4319/api/mcp`). Control external agent writes with configurable permissions (`read_only`, `confirm_writes`, or `allow_writes`).
  - **Built-in Causal Assistant (Optional BYOK)**: Connect OpenAI, Anthropic, or any OpenAI-compatible local/cloud endpoint (Ollama, LM Studio, etc.). API keys remain strictly in local `.keystave/config.toml` and stream through the native host proxy. The assistant can query the graph, read and edit documents, weave causal nodes, manage What-If branches, and navigate the canvas under four permission levels (`read_only`, `confirm_writes`, `confirm_risky`, `autonomous`).
- **Local-First Sovereignty & Lightweight Tray Mode**:
  - Each project lives in an isolated Vault directory. Plain `.md` files are the single source of truth; `.keystave/graph.sqlite` is a derived cache that can be rebuilt from Markdown at any time via `keystave rebuild`.
  - Edit the Markdown in any editor or pull it with Git: the workbench re-indexes saved, new and deleted files within a couple of seconds.
  - Close the workbench window or start with `--lightweight` to release the WebView and its canvas completely while staying resident in the OS system tray as a near-zero-memory background MCP server.

---

## Markdown-Native Causal Graph

Every case is a readable, Git-friendly Markdown file under `cases/<case_id>.md`. Keystave parses inline metadata and indented edge declarations into the causal graph in under `5ms` while preserving your prose and formatting byte-for-byte:

```markdown
---
case_id: "2026-q2-search-migration"
title: "Q2 Search Index Migration Review"
mode: "decision_os"
track: "Core-Platform"
tags: ["search", "latency", "sqlite"]
status: "active"
summary: "Switched local recall index to SQLite FTS5 trigram after benchmarks falsified the external vector daemon hypothesis"
---

## 2026-04 Benchmark & Root Cause
- [fact] #f-101 @2026-04-10 @SearchService Cold-start latency reached 420ms on 1,000-node vaults
  - @source: sources/2026-04-10-bench-notes.md#L4-L12 "Q2 benchmark log"
- [idea] #n-301 @2026-04-11 @SearchService (folded, falsified @2026-04-14) External vector daemon is required for sub-10ms CJK recall
- [note] #i-201 @2026-04-14 @SearchService SQLite FTS5 trigram achieves 1.8ms p99 recall without IPC overhead
  - <- causes: #f-101
  - ! falsifies: #n-301
- [decision] #d-401 @2026-04-15 @SearchService Adopt embedded SQLite WAL + FTS5 trigram as the default index
  - <- causes: #i-201
  - -> links: #prin-001
```

- **Node syntax**: `- [<node_type>] #<node_id> [@<event_time>] [@<entity>...] [(<modifiers>)] <content>`
- **Modifiers**: `folded`, `recorded @<date>` (when the vault learned it; written by Keystave when it differs from the event time), `falsified @<date>`, `stale`
- **Positive edges**: `<- causes`, `<- supports`, `<- depends_on`, `-> links`
- **Negative edges**: `! falsifies` (triggers non-destructive invalidation and downstream `stale` cascade), `! supersedes`
- **Provenance**: `@source: sources/<file>.md#L<start>-L<end> "<optional label>"`

---

## Quick Start

### 1. Launch the Desktop Workbench

Initialize a demo vault (optionally seeded with sample projects) and start the desktop app:

```bash
# Initialize a vault (modes, config and a short tutorial case you can delete)
cargo run -p ks -- init ./demo-vault

# (Optional) Seed sample projects to explore 2D/3D layouts and stale cascades
python3 scripts/seed-mock-data.py --vault ./demo-vault

# Launch the desktop workbench (builds embedded frontend + runs Tauri app)
pnpm --filter @keystave/desktop start

# Or run in hot-reload development mode
pnpm dev
```

Desktop runtime modes:
- **Full Workbench (default)**: Opens the 2D/3D spatial window, system tray icon, and loopback HTTP MCP server.
- **Lightweight Tray Mode (`--lightweight`)**: Starts resident in the OS system tray with no window or WebView mounted; wake the full workbench anytime from the tray menu.
- **Headless HTTP Mode (`--headless-http`)**: Serves only the loopback HTTP MCP endpoint with no window or tray.

### 2. Manage Vaults via CLI (`keystave`)

`ks` is the Cargo package; it builds the `keystave` binary (`cargo install --path crates/ks` puts it on your `PATH`).

```bash
# Initialize a new vault
cargo run -p ks -- init ./my-vault

# Inspect vault statistics (cases, active/stale/falsified nodes, recent mutations)
cargo run -p ks -- status --vault ./my-vault

# Rebuild the SQLite graph & FTS5 index from plain Markdown files
cargo run -p ks -- rebuild --vault ./my-vault

# Undo the last write mutation (restores exact previous Markdown content)
cargo run -p ks -- undo --vault ./my-vault
```

### 3. Connect External AI Agents (MCP)

Keystave supports two MCP transports out of the box:

1. **Stdio MCP Server (`keystave mcp`)**:
   ```bash
   keystave mcp
   ```
2. **Desktop Loopback HTTP (`http://127.0.0.1:4319/api/mcp`)**:
   Running the desktop app (in full or `--lightweight` tray mode) automatically hosts `POST http://127.0.0.1:4319/api/mcp` authenticated via `Authorization: Bearer <token>`, where `<token>` is `[mcp] http_token` in `<vault>/.keystave/config.toml`.
   > **Tip**: Open **Settings → MCP Integration** in the workbench (or click **Copy MCP Config** in the system tray menu) to copy ready-to-use snippets and setup prompts for **Claude Code**, **Cursor**, **Codex CLI**, **OpenCode**, **DSH**, and **Pi**.

#### Exposed MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `keystave_overview` | Inspect available projects, cases, tracks, top `@entity` trajectories, `stale` node counts, and recent mutations. |
| `keystave_recall` | Hybrid FTS5 + `@entity` + N-hop causal graph traversal with optional `as_of_time` historical filtering and matched `principles/*.md`. |
| `keystave_upsert` | Weave structured causal nodes, polarized edges, and `@source` citations into `cases/<case_id>.md` (or into a `what-if/*` sandbox branch) in `<5ms` with automatic undo snapshots. |
| `keystave_invalidate` | Non-destructively mark a node `falsified`, attach a `--[FALSIFIES]->` edge, and cascade `stale` status to downstream dependents. |
| `keystave_branch_what_if` | Fork a counterfactual `what-if/<slug>` branch from any pivot node in SQLite without modifying mainline Markdown files. |

---

## Project Structure

```text
keystave/
├── crates/
│   ├── keystave-core/        # Headless Rust engine: Markdown AST, SQLite DAG/FTS5, 3D layout, modes, MCP
│   ├── keystave-renderer/    # Multi-project workbench state machine + host-side canvas state (no GPU)
│   └── ks/                   # `keystave` CLI and stdio MCP server binary (`init`, `status`, `rebuild`, `undo`, `mcp`)
├── apps/
│   └── desktop/              # Tauri v2 desktop workbench (TypeScript/React HUD + Rust host)
└── scripts/
    └── seed-mock-data.py     # Optional fixture seeder for demo and stress-test vaults
```

---

## Building & Verifying from Source

Prerequisites: **Rust** (stable toolchain), **Node.js 22+**, and **pnpm**.

```bash
# Build frontend bundle (embedded into the desktop binary at compile time)
pnpm --filter @keystave/desktop run build
pnpm --filter @keystave/desktop typecheck
pnpm --filter @keystave/desktop test

# Run Rust workspace lints and acceptance test suites
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```
