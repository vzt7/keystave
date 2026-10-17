# Architecture Blueprint

## 1. System Model

Keystone is a local-first bi-temporal causal vault and spatial workbench:
- **Storage & Epistemic Funnel**:
  1. `sources/*.md`: Free-form notes and transcripts. Not rendered on the spatial canvas; cited from structured nodes via `- @source: sources/<file>.md#L<start>-L<end> "<quote>"`.
  2. `cases/*.md`: Structured bi-temporal causal nodes (`event_time`, `recorded_at`, `invalidated_at`), `@entity` anchors, and polarized directed edges (`<- causes`, `<- supports`, `<- depends_on`, `-> links`, `! falsifies`, `! supersedes`).
  3. `principles/*.md`: Cross-case reusable principles, lore, or architectural guidelines linked via `-> links: #prin-xxx`.
- **Derived Graph Index**: `.keystone/graph.sqlite` (SQLite WAL + FTS5 trigram). Synced in `<5ms` on `.md` writes and 100% rebuildable via `ks rebuild`.
- **Dual Ingress**:
  1. Headless MCP server (`ks mcp` over stdio) for external agents (Claude Code, Cursor, Codex CLI).
  2. Tauri v2 + Rust `wgpu` desktop workbench (`apps/desktop` + `crates/keystone-renderer`) for 2D/2.5D/3D spatial observation, bi-temporal scrubbing, and inline editing.

---

## 2. Crate & Package Boundaries

### 2.1 `crates/keystone-core` (Headless Library, Zero UI/wgpu Deps)
- `ast`: Lossless parser and deterministic weaver for `cases/*.md`, `sources/*.md`, and `principles/*.md`.
- `graph`: SQLite Property DAG, FTS5 + `@entity` hybrid recall, non-destructive invalidation (`! falsifies` -> recursive downstream `stale`), `as_of_time` historical queries, and `what-if/*` sandbox branches.
- `layout`: Deterministic 2D/2.5D/3D coordinate solver (`event_time` -> X, `track + layer` -> Y, `branch + depth` -> Z) and cubic Bezier control points.
- `sync`: File watcher, BLAKE3 content hashing, `<5ms` incremental `.md <-> SQLite` sync, and `mutation_log` snapshots for byte-exact `undo`.
- `modes` & `router`: `.keystone/modes/*.yml` loader and BYOK model router (OpenRouter / Anthropic / OpenAI / local Ollama).

### 2.2 `crates/keystone-renderer` (Native `wgpu` Engine & Workbench State)
- Multi-project state machine isolating each project in its own `<project_id>/` Vault directory.
- Orthographic (2D), isometric (2.5D), and perspective (3D) camera matrices with critically damped morph transitions.
- GPU `scrubber_timestamp` uniform filtering historical node/edge visibility.
- WGSL pipelines for polarized Bezier edges, `@entity` thread ribbons, `what-if/*` branch tracks, and 128x64 rasterized node card textures.

### 2.3 `crates/ks` (CLI & MCP Binary)
- Commands: `ks init [path]`, `ks mcp --vault <path>`, `ks status`, `ks rebuild`, `ks undo [steps]`.

### 2.4 `apps/desktop` (Tauri v2 Workbench)
- `src-tauri`: Embeds `dist/workbench-bundle.js` via `include_str!`, bridges `keystone-renderer` and `keystone-core` over Tauri IPC.
- `src`: Editorial Obsidian HUD, 3-tab left sidebar (`docs` | `entities` | `mutations`), unified creation/settings modals, 2D/2.5D/3D canvas, `--drawer-w` right document/agent drawer, and zero-gradient timeline scrubber.
