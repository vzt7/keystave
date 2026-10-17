# Architecture Overview

## 1. System Topology & Dependency Rules

```text
keystone/
├── crates/
│   ├── keystone-core/       # Headless library (zero UI/wgpu/tauri deps): AST, SQLite DAG/FTS5, 3D layout, modes, BYOK
│   ├── keystone-renderer/   # Native wgpu renderer & multi-project workbench state machine
│   └── ks/                  # CLI & stdio MCP server binary (`init`, `mcp`, `status`, `rebuild`, `undo`)
└── apps/desktop/
    ├── src/                 # TypeScript HUD, 2D/2.5D/3D spatial canvas, drawer, timeline scrubber
    └── src-tauri/           # Tauri v2 host (embeds `../dist/workbench-bundle.js` via `include_str!`)
```

### Dependency & Build Invariants
1. `crates/keystone-core` must remain 100% headless (no `wgpu` or `tauri` dependencies).
2. `apps/desktop/src-tauri/src/main.rs` embeds `apps/desktop/dist/workbench-bundle.js` at compile time. Always run `pnpm --filter @keystone/desktop run build` after modifying `apps/desktop/src/*` and before running `cargo test` or `cargo clippy`.
3. Runtime HUD HTML lives in `apps/desktop/src-tauri/src/main.rs`; unit-test HUD snapshot template lives in `apps/desktop/src/WorkbenchHud.ts`. Keep both synchronized when changing DOM structure or element IDs.

---

## 2. Core Data Flow

1. **Three-Tier Epistemic Funnel**:
   - `sources/*.md`: Free-form notes/transcripts. Excluded from spatial canvas; cited by case nodes via `- @source: sources/<file>.md#L<start>-L<end> "<quote>"`.
   - `cases/*.md`: Structured bi-temporal causal nodes (`event_time`, `recorded_at`, `invalidated_at`), `@entity` tags, and polarized directed edges (`<- causes`, `<- supports`, `<- depends_on`, `-> links`, `! falsifies`, `! supersedes`).
   - `principles/*.md`: Cross-case reusable principles, lore, or guidelines linked via `-> links: #prin-xxx`.
2. **Source of Truth vs Derived Cache**:
   - Local `.md` files are the primary source of truth.
   - `.keystone/graph.sqlite` (WAL + FTS5 trigram) is a derived cache synced in `<5ms` on every write and 100% rebuildable via `ks rebuild`.
3. **Dual Ingress**:
   - External agents read/write via `ks mcp` over stdio JSON-RPC.
   - Desktop users and the built-in copilot read/write via Tauri IPC commands bridged to `keystone-renderer` and `keystone-core`.
