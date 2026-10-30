<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/keystave-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/design/keystave-wordmark-light.svg" />
    <img src="docs/design/keystave-wordmark-light.svg" alt="KEYSTAVE" height="24" />
  </picture>
</p>

# Keystave

**Local-First Bi-Temporal Case Vault & Causal Memory for Agents, with a Native `wgpu` 2D/2.5D/3D Timeline Workbench.**

Keystave structures long-running decisions, technical architectures, and multi-thread narratives into plain local Markdown files backed by a `<5ms` derived SQLite graph index (`WAL` + `FTS5`) and a 120fps spatial workbench.

---

## Core Capabilities

- **Three-Tier Epistemic Funnel**:
  - `sources/*.md`: Free-form notes, meeting transcripts, and agent discussions cited via `- @source: sources/<file>.md#L<start>-L<end>`.
  - `cases/*.md`: Structured bi-temporal causal nodes (`event_time`, `recorded_at`, `invalidated_at`), `@entity` trajectories, and polarized directed edges (`<- causes`, `<- supports`, `<- depends_on`, `-> links`, `! falsifies`, `! supersedes`).
  - `principles/*.md`: Cross-case reusable principles, lore, and guidelines recalled automatically.
- **Bi-Temporal Non-Destructive Invalidation**:
  - Invalidating a past hypothesis or decision never deletes the node; it marks the node `falsified`, records `invalidated_at`, attaches a `--[FALSIFIES]->` edge, and cascades `stale` status to downstream dependents while preserving historical `as_of_time` time-travel snapshots.
- **Multi-Project Local-First Sovereignty**:
  - Each project lives in an isolated `<project_id>/` Vault directory. Markdown files are the single source of truth; `.keystave/graph.sqlite` can be rebuilt from `.md` at any time via `ks rebuild`.
- **Dual Ingress (MCP Server + Desktop Workbench)**:
  - **Headless MCP (`ks mcp`)**: Exposes `keystave_recall`, `keystave_upsert`, `keystave_invalidate`, `keystave_branch_what_if`, and `keystave_overview` over stdio JSON-RPC for Claude Code, Cursor, and Codex CLI.
  - **Desktop Workbench (`apps/desktop`)**: Editorial Obsidian UI with a 2D workflow / 2.5D isometric / 3D spatial canvas, bi-temporal chronograph scrubber, CodeMirror 6 document drawer, and built-in causal copilot.

---

## Repository Structure

```text
keystave/
├── AGENTS.md                     # Agent rules, 4-subsystem router, and workflow invariants
├── DESIGN.md                     # Editorial Obsidian visual tokens and component contracts
├── crates/
│   ├── keystave-core/            # Headless Rust library: AST, SQLite DAG/FTS5, 3D layout, modes, BYOK
│   ├── keystave-renderer/        # Native wgpu renderer and multi-project workbench state machine
│   └── ks/                       # CLI and stdio MCP server binary
├── apps/
│   └── desktop/                  # Tauri v2 desktop workbench (TypeScript HUD + Rust host)
└── docs/
    ├── architecture/             # Overview, storage/AST schema, MCP & Tauri IPC protocols
    ├── design/                   # Motion curves, interactive transitions, styling rules
    ├── modules/                  # Spatial workbench and domain mode specifications
    └── engineering/              # Verification gates and recurring pitfalls playbook
```

---

## Quick Start

### 1. Build & Verify

```bash
# Build frontend dist/ (index.html + bundle, embedded into the Tauri binary at compile time)
pnpm --filter @keystave/desktop run build
pnpm --filter @keystave/desktop typecheck
pnpm --filter @keystave/desktop test

# Run Rust checks and test suites
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

### 2. CLI & MCP Server (`ks`)

```bash
# Initialize a vault
cargo run -p ks -- init ./my-vault

# Check vault status or rebuild SQLite cache from Markdown
cargo run -p ks -- status --vault ./my-vault
cargo run -p ks -- rebuild --vault ./my-vault

# Undo last mutation
cargo run -p ks -- undo --vault ./my-vault

# Start stdio MCP server
cargo run -p ks -- mcp --vault ./my-vault
```

### 3. Desktop Workbench

```bash
pnpm dev                                   # Tauri window + frontend/Rust hot reload
pnpm --filter @keystave/desktop start      # one-shot run with the embedded frontend
```

The desktop host also serves MCP over loopback HTTP at `http://127.0.0.1:4319/api/mcp` for agents that cannot spawn a stdio server. Requests need `Authorization: Bearer <token>`, where the token is `[mcp] http_token` in the gitignored `<vault>/.keystave/config.toml` (created on first launch, next to the BYOK keys); the tray item `复制 MCP 接入配置` copies a ready-made client config. `--lightweight` starts tray-only, `--headless-http` serves just the MCP endpoint.

---

## Documentation Index

- **Global Agent Rules & Router**: [`AGENTS.md`](AGENTS.md)
- **Visual Design System**: [`DESIGN.md`](DESIGN.md)
- **Storage & AST Schema**: [`docs/architecture/storage-and-schema.md`](docs/architecture/storage-and-schema.md)
- **MCP & Tauri IPC Protocols**: [`docs/architecture/protocols-and-ipc.md`](docs/architecture/protocols-and-ipc.md)
- **Motion & Interaction Rules**: [`docs/design/motion-and-interactions.md`](docs/design/motion-and-interactions.md)
- **Spatial Workbench Spec**: [`docs/modules/spatial-workbench.md`](docs/modules/spatial-workbench.md)
- **Domain Mode Schemas**: [`docs/modules/domain-modes.md`](docs/modules/domain-modes.md)
- **Recurring Pitfalls Playbook**: [`docs/engineering/pitfalls-playbook.md`](docs/engineering/pitfalls-playbook.md)
