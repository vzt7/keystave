# AGENTS.md

Global repository rules and task router for Keystone. Read this file first, then load the target doc from **§3 Intent Router** before modifying code.

---

## 1. Module Topology & Build Order Rules

```text
keystone/
├── AGENTS.md                     # Global invariants, workflow rules, and intent router
├── DESIGN.md                     # Primary visual token & component specification
├── crates/
│   ├── keystone-core/            # Headless library: AST parser/weaver, SQLite graph/FTS5, 3D layout, modes, BYOK
│   ├── keystone-renderer/        # wgpu renderer & multi-project workbench state machine
│   └── ks/                       # CLI & stdio MCP server (`init`, `mcp`, `status`, `rebuild`, `undo`)
├── apps/desktop/
│   ├── src/                      # TypeScript HUD, spatial canvas, drawer, timeline scrubber
│   └── src-tauri/                # Tauri v2 host (embeds `../dist/workbench-bundle.js` via `include_str!`)
└── docs/                         # Subsystem specifications and troubleshooting rules
```

1. **`keystone-core` is strictly headless**: Never add `wgpu` or `tauri` dependencies to `crates/keystone-core`.
2. **Frontend build before Rust test/clippy**: `apps/desktop/src-tauri/src/main.rs` embeds `apps/desktop/dist/workbench-bundle.js` at compile time. After editing any file in `apps/desktop/src/*`, always run `pnpm --filter @keystone/desktop run build` before `cargo test` or `cargo clippy`.
3. **Dual HUD template sync**: When changing HUD DOM structure, modal markup, or element IDs, update both [`apps/desktop/src-tauri/src/main.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/main.rs) (runtime HTML) and [`apps/desktop/src/WorkbenchHud.ts`](file:///Users/x/Workspace/keystone/apps/desktop/src/WorkbenchHud.ts) (unit-test snapshot template).

---

## 2. Global Invariants

1. **Three-tier storage & project isolation**:
   - Tiers: `sources/*.md` (free-form notes, excluded from canvas, cited via `- @source: sources/<file>.md#L<start>-L<end>`) -> `cases/*.md` (structured bi-temporal causal nodes/edges rendered on canvas) -> `principles/*.md` (cross-case reusable principles).
   - Project isolation: Each project has an isolated `<project_id>/` Vault directory. UI displays `<active_project_id>/<rel_path>`; backend IPC (`rel_path`) takes paths relative to the active project root (`cases/<slug>.md`, `sources/<slug>.md`).
   - `.md` files are the source of truth; `.keystone/graph.sqlite` (`WAL`, `busy_timeout = 5000`) is a derived cache `<5ms` synced and 100% rebuildable via `ks rebuild`.
2. **Bi-temporal non-destructive invalidation**:
   - `keystone_invalidate` must never delete a node. Set `status = 'falsified'`, record `invalidated_at`, insert a negative `--[FALSIFIES]->` edge, and recursively mark downstream positively-dependent nodes as `'stale'`.
3. **Lossless AST round-trip & undo**:
   - Preserve YAML frontmatter order, inline `@time` / `@entity` / `@source` tokens, and user prose. Every write snapshots previous content into `mutation_log` for byte-exact `undo`.
4. **Polarized edges only**:
   - No unpolarized `[[backlinks]]`. Every edge requires explicit direction and polarity: positive (`causes`, `supports`, `depends_on`, `links`) or negative (`falsifies`, `supersedes`).
5. **Sandbox branch isolation**:
   - `what-if/*` branches exist only in SQLite (`branch_id = 'what-if/<slug>'`) and must never overwrite mainline `.md` files.
6. **UI & interaction hard constraints**:
   - No native `window.prompt`, `window.confirm`, or `window.alert`; use custom `.ks-modal-backdrop > .ks-modal-card` dialogs.
   - No emojis in UI chrome; use `1.5px–1.8px` monochrome SVG stroke icons.
   - No CSS gradients (`linear-gradient` / `radial-gradient`) in `#aeon-scrubber-dock`.
   - Left sidebar uses `#obsidian-ribbon` to switch 3 separate full-height panels (`docs`, `entities`, `mutations`); never merge them into one list.
   - Right drawer (`#obsidian-editor-pane`) width is stored in `--drawer-w` (`560px` default, `300px–920px` drag range). Rail state changes use `translateX(...)` only; never add `width` to CSS `transition`.
   - Floating drawer dismissal: `Esc`, a canvas *background* click (canvas mode only), and `Cmd+K` / `⌘J` toggles must all collapse it back to `peek` — no open-only panel. Node/territory clicks keep it open on purpose.
   - Sticky overlays must stay opaque: the CodeMirror gutter (`.cm-gutters`, `position: sticky; z-index: 200`) paints `var(--bg-drawer)`, the single surface token shared with `#obsidian-editor-pane`, so horizontally scrolled lines can never bleed through the line numbers.
   - Never hardcode API keys; store only environment variable names (`api_key_env`) in `config.toml`.

---

## 3. Intent Router

Read the mapped specification before executing a task:

| Task Scope | Required Reading (in priority order) |
| :--- | :--- |
| Visual tokens, colors, typography, spacing, base component styles | 1. [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md)<br>2. [`docs/ui-motion-and-styling.md`](file:///Users/x/Workspace/keystone/docs/ui-motion-and-styling.md) |
| Tab sliders, collapsible fields, custom select portals, hover pills, zoom springs | 1. [`docs/ui-motion-and-styling.md`](file:///Users/x/Workspace/keystone/docs/ui-motion-and-styling.md)<br>2. [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) |
| Desktop layout, 3-tab sidebar, 2D/2.5D/3D canvas, right drawer/agent panel, Tauri IPC | 1. [`docs/gui-workbench.md`](file:///Users/x/Workspace/keystone/docs/gui-workbench.md)<br>2. [`docs/pitfalls-and-lessons.md`](file:///Users/x/Workspace/keystone/docs/pitfalls-and-lessons.md) |
| Markdown AST parsing/weaving, `sources/cases/principles` format, SQLite DDL, file sync | 1. [`docs/storage-and-ast.md`](file:///Users/x/Workspace/keystone/docs/storage-and-ast.md) |
| MCP tools, CLI commands, `keystone_recall`, `stale` cascade SQL, BYOK routing | 1. [`docs/mcp-and-context.md`](file:///Users/x/Workspace/keystone/docs/mcp-and-context.md) |
| Domain mode schemas (`.keystone/modes/*.yml`) and Layer 1–5 mapping | 1. [`docs/mode-schemas.md`](file:///Users/x/Workspace/keystone/docs/mode-schemas.md) |
| Architecture overview and crate responsibilities | 1. [`docs/blueprint.md`](file:///Users/x/Workspace/keystone/docs/blueprint.md)<br>2. [`docs/README.md`](file:///Users/x/Workspace/keystone/docs/README.md) |
| Bug fixing (clipping, jitter, path mismatch, build failure) & regression gates | 1. [`docs/pitfalls-and-lessons.md`](file:///Users/x/Workspace/keystone/docs/pitfalls-and-lessons.md) |

---

## 4. Workflow Rules: Doc Sync & Auto Commit

1. **Keep subsystem docs updated**:
   - When adding/changing architecture invariants, AST/SQLite schemas, MCP/IPC contracts, UI components/transitions, or fixing a new recurring pitfall, update the corresponding file in `docs/*.md` (or [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) / [`AGENTS.md`](file:///Users/x/Workspace/keystone/AGENTS.md)) in the same task.
   - Maintain single source of truth: global rules in `AGENTS.md`, visual tokens in `DESIGN.md`, motion/interaction patterns in `docs/ui-motion-and-styling.md`, pitfalls in `docs/pitfalls-and-lessons.md`, module contracts in their respective `docs/*.md`.
2. **Automatic smart Git commit**:
   - After completing requested changes and passing all verification commands in **§5**, automatically commit without waiting for user prompting.
   - Inspect `git status` and `git diff --stat`; stage only task-relevant source files, tests, `apps/desktop/dist/workbench-bundle.js` (when frontend changed), and updated docs. Never stage temporary files or secrets.
   - Use Conventional Commits (`feat(<scope>): ...`, `fix(<scope>): ...`, `docs(<scope>): ...`, `refactor(<scope>): ...`). Split orthogonal changes into separate atomic commits.

---

## 5. Verification Commands

```bash
# Frontend (must run `build` first if apps/desktop/src/* changed)
pnpm --filter @keystone/desktop run build
pnpm --filter @keystone/desktop typecheck
pnpm --filter @keystone/desktop test

# Rust workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```
