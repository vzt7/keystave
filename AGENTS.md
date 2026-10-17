# AGENTS.md

Global repository rules and universal 4-subsystem router. Read this file first, then load the mapped document from **§3 Intent Router** before modifying code.

---

## 1. Topology & Build Rules

```text
<project-root>/
├── AGENTS.md                                 # Global invariants, intent router, sync & auto-commit rules
├── DESIGN.md                                 # Primary static visual tokens & component contracts
├── crates/
│   ├── keystone-core/                        # Headless library: AST, SQLite DAG/FTS5, 3D layout, modes, BYOK
│   ├── keystone-renderer/                    # Native wgpu renderer & multi-project workbench state machine
│   └── ks/                                   # CLI & stdio MCP server (`init`, `mcp`, `status`, `rebuild`, `undo`)
├── apps/desktop/
│   ├── src/                                  # TypeScript HUD, spatial canvas, drawer, timeline scrubber
│   └── src-tauri/                            # Tauri v2 host (embeds `../dist/workbench-bundle.js` via `include_str!`)
└── docs/
    ├── architecture/                         # [Subsystem 1] Overview, storage/schema, external/internal protocols
    ├── design/                               # [Subsystem 2] Motion curves, interactive transitions, styling rules
    ├── modules/                              # [Subsystem 3] Project-specific feature modules (parallel specs)
    └── engineering/                          # [Subsystem 4] Verification gates & recurring pitfalls playbook
```

1. **Headless core**: Never add `wgpu` or `tauri` dependencies to `crates/keystone-core`.
2. **Frontend build before Rust test/clippy**: `apps/desktop/src-tauri/src/main.rs` embeds `apps/desktop/dist/workbench-bundle.js` at compile time. After editing `apps/desktop/src/*`, always run `pnpm --filter @keystone/desktop run build` before `cargo test` or `cargo clippy`.
3. **Dual HUD template sync**: When changing HUD DOM structure, modals, or element IDs, update both [`apps/desktop/src-tauri/src/main.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/main.rs) and [`apps/desktop/src/WorkbenchHud.ts`](file:///Users/x/Workspace/keystone/apps/desktop/src/WorkbenchHud.ts).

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
   - Floating drawer dismissal: `Esc`, a canvas *background* click (canvas mode only), and `Cmd+K` / `Cmd+J` toggles must all collapse it back to `peek` — no open-only panel. Node/territory clicks keep it open on purpose.
   - Sticky overlays must stay opaque: the CodeMirror gutter (`.cm-gutters`, `position: sticky; z-index: 200`) paints `var(--bg-drawer)`, the single surface token shared with `#obsidian-editor-pane`, so horizontally scrolled lines can never bleed through the line numbers.
   - Never hardcode API keys; store only environment variable names (`api_key_env`) in `config.toml`.

---

## 3. Intent Router

| Subsystem | Task Scope | Target Document |
| :--- | :--- | :--- |
| **Design** | Static visual tokens, colors, typography, spacing, base components | [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) *(primary)* |
| **Design** | Easing curves, tab sliders, `0fr->1fr` collapse, select portals, hover pills, springs | [`docs/design/motion-and-interactions.md`](file:///Users/x/Workspace/keystone/docs/design/motion-and-interactions.md) |
| **Architecture** | Module boundaries, crate responsibilities, end-to-end data flow | [`docs/architecture/overview.md`](file:///Users/x/Workspace/keystone/docs/architecture/overview.md) |
| **Architecture** | Vault directory layout, Markdown AST grammar, SQLite DDL, `<5ms` sync & undo | [`docs/architecture/storage-and-schema.md`](file:///Users/x/Workspace/keystone/docs/architecture/storage-and-schema.md) |
| **Architecture** | MCP tools JSON schemas, Tauri IPC commands, bi-temporal & `stale` SQL queries | [`docs/architecture/protocols-and-ipc.md`](file:///Users/x/Workspace/keystone/docs/architecture/protocols-and-ipc.md) |
| **Modules** | Desktop 5-domain layout, 3-tab sidebar, 2D/2.5D/3D canvas, right drawer & agent panel | [`docs/modules/spatial-workbench.md`](file:///Users/x/Workspace/keystone/docs/modules/spatial-workbench.md) |
| **Modules** | 5-layer Property DAG mapping & `.keystone/modes/*.yml` domain schemas | [`docs/modules/domain-modes.md`](file:///Users/x/Workspace/keystone/docs/modules/domain-modes.md) |
| **Engineering** | Pre-commit commands, test suites, performance SLA budgets | [`docs/engineering/verification-gates.md`](file:///Users/x/Workspace/keystone/docs/engineering/verification-gates.md) |
| **Engineering** | Bug fixing (clipping, jitter, path mismatch, build order) & anti-regression rules | [`docs/engineering/pitfalls-playbook.md`](file:///Users/x/Workspace/keystone/docs/engineering/pitfalls-playbook.md) |

---

## 4. Workflow Rules: Subsystem Sync & Auto Commit

1. **Keep subsystem docs updated**:
   - When modifying architecture/schemas (`docs/architecture/*`), motion/interaction patterns (`docs/design/*`), visual tokens (`DESIGN.md`), feature modules (`docs/modules/*`), or fixing a recurring pitfall (`docs/engineering/pitfalls-playbook.md`), update the corresponding doc in the same task.
   - New project-specific features belong in `docs/modules/<module-name>.md` and must be registered in **§3 Intent Router**.
2. **Automatic smart Git commit**:
   - After completing changes and passing all verification commands in **§5**, automatically commit without waiting for user prompting.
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
