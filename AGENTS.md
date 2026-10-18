# AGENTS.md

Global repository rules and 4-subsystem router. Read this file first, then load the mapped document from **§2 Intent Router** before modifying code.

---

## 1. Global Invariants

1. **Module & build boundaries**:
   - `crates/keystone-core`: Headless library (AST, SQLite DAG/FTS5, 3D layout, modes, BYOK). Never add `wgpu` or `tauri` dependencies.
   - `crates/keystone-renderer`: Native `wgpu` renderer and multi-project workbench state machine.
   - `crates/ks`: CLI and stdio MCP server binary (`init`, `mcp`, `status`, `rebuild`, `undo`).
   - `apps/desktop`: Tauri v2 workbench (`src/` TypeScript HUD + `src-tauri/` host). [`apps/desktop/src-tauri/src/main.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/main.rs) embeds `apps/desktop/dist/workbench-bundle.js` via `include_str!`; after editing `apps/desktop/src/*`, always run `pnpm --filter @keystone/desktop run build` before `cargo test` or `cargo clippy`.
   - Dual HUD sync: When changing HUD DOM structure, modals, or element IDs, update both [`apps/desktop/src-tauri/src/main.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/main.rs) and [`apps/desktop/src/WorkbenchHud.ts`](file:///Users/x/Workspace/keystone/apps/desktop/src/WorkbenchHud.ts).
2. **Three-tier storage & project isolation**:
   - Tiers: `sources/*.md` (free-form notes, excluded from canvas, cited via `- @source: sources/<file>.md#L<start>-L<end>`) -> `cases/*.md` (structured bi-temporal causal nodes/edges rendered on canvas) -> `principles/*.md` (cross-case reusable principles).
   - Project isolation: Each project has an isolated `<project_id>/` Vault directory. UI displays `<active_project_id>/<rel_path>`; backend IPC (`rel_path`) takes paths relative to the active project root (`cases/<slug>.md`, `sources/<slug>.md`).
   - `.md` files are the source of truth; `.keystone/graph.sqlite` (`WAL`, `busy_timeout = 5000`) is a derived cache `<5ms` synced and 100% rebuildable via `ks rebuild`.
3. **Bi-temporal non-destructive invalidation**:
   - `keystone_invalidate` must never delete a node. Set `status = 'falsified'`, record `invalidated_at`, insert a negative `--[FALSIFIES]->` edge, and recursively mark downstream positively-dependent nodes as `'stale'`.
4. **Lossless AST round-trip, polarized edges & sandbox isolation**:
   - Preserve YAML frontmatter order, inline `@time` / `@entity` / `@source` tokens, and user prose. Every write snapshots previous content into `mutation_log` for byte-exact `undo`.
   - Every edge requires explicit direction and polarity: positive (`causes`, `supports`, `depends_on`, `links`) or negative (`falsifies`, `supersedes`). No unpolarized `[[backlinks]]`.
   - `what-if/*` branches exist only in SQLite (`branch_id = 'what-if/<slug>'`) and must never overwrite mainline `.md` files.
5. **UI & interaction hard constraints**:
   - No native `window.prompt`, `window.confirm`, or `window.alert`; use custom `.ks-modal-backdrop > .ks-modal-card` dialogs.
   - No emojis in UI chrome; use `1.5px–1.8px` monochrome SVG stroke icons.
   - No CSS gradients (`linear-gradient` / `radial-gradient`) in `#aeon-scrubber-dock`.
   - Left sidebar uses `#obsidian-ribbon` to switch 3 separate full-height panels (`docs`, `entities`, `mutations`); never merge them into one list.
   - Right drawer (`#obsidian-editor-pane`) width lives in `--drawer-w` (`560px` default, `300px–920px` drag range). Rail state changes use `translateX(...)` only (never transition `width`); expanded state must be dismissible via `Esc`, canvas background click, left grip click, and `Cmd+K` / `Cmd+J` toggle.
   - Sticky editor gutter (`.cm-gutters`) must remain opaque (`var(--bg-drawer)`) and flush with the container's left edge.
   - Never hardcode API keys; store only environment variable names (`api_key_env`) in `config.toml`.

---

## 2. Intent Router

| Subsystem | Task Scope | Target Document |
| :--- | :--- | :--- |
| **Design** | Static visual tokens, colors, typography, spacing, base components | [`DESIGN.md`](file:///Users/x/Workspace/keystone/DESIGN.md) *(primary)* |
| **Design** | Easing curves, tab sliders, `0fr->1fr` collapse, select portals, hover pills, springs | [`docs/design/motion-and-interactions.md`](file:///Users/x/Workspace/keystone/docs/design/motion-and-interactions.md) |
| **Architecture** | Vault directory layout, Markdown AST grammar, SQLite schema, `<5ms` sync & undo | [`docs/architecture/storage-and-schema.md`](file:///Users/x/Workspace/keystone/docs/architecture/storage-and-schema.md) |
| **Architecture** | MCP tools contracts, Tauri IPC commands, bi-temporal & `stale` cascade rules | [`docs/architecture/protocols-and-ipc.md`](file:///Users/x/Workspace/keystone/docs/architecture/protocols-and-ipc.md) |
| **Modules** | Desktop 5-domain layout, 3-tab sidebar, 2D/2.5D/3D canvas, right drawer & agent panel | [`docs/modules/spatial-workbench.md`](file:///Users/x/Workspace/keystone/docs/modules/spatial-workbench.md) |
| **Modules** | 5-layer Property DAG mapping & `.keystone/modes/*.yml` domain schemas | [`docs/modules/domain-modes.md`](file:///Users/x/Workspace/keystone/docs/modules/domain-modes.md) |
| **Engineering** | Bug fixing (clipping, jitter, path mismatch, gutter bleed, build order) & anti-regression | [`docs/engineering/pitfalls-playbook.md`](file:///Users/x/Workspace/keystone/docs/engineering/pitfalls-playbook.md) |

---

## 3. Workflow Rules: Subsystem Sync & Auto Commit

1. **Keep subsystem docs updated**:
   - When modifying storage/protocols (`docs/architecture/*`), motion/interactions (`docs/design/*`), visual tokens (`DESIGN.md`), feature modules (`docs/modules/*`), or fixing a recurring pitfall (`docs/engineering/pitfalls-playbook.md`), update the corresponding doc in the same task.
   - New project-specific features belong in `docs/modules/<module-name>.md` and must be registered in **§2 Intent Router**.
2. **Automatic smart Git commit**:
   - After completing changes and passing all verification commands in **§4**, automatically commit without waiting for user prompting.
   - Inspect `git status` and `git diff --stat`; stage only task-relevant source files, tests, `apps/desktop/dist/workbench-bundle.js` (when frontend changed), and updated docs. Never stage temporary files or secrets.
   - Use Conventional Commits (`feat(<scope>): ...`, `fix(<scope>): ...`, `docs(<scope>): ...`, `refactor(<scope>): ...`). Split orthogonal changes into separate atomic commits.

---

## 4. Verification & SLA Gates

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

| Gate | Entry File | Required Invariants & Performance SLA |
| :--- | :--- | :--- |
| **M1 Storage & Recall** | [`crates/keystone-core/tests/m1_acceptance.rs`](file:///Users/x/Workspace/keystone/crates/keystone-core/tests/m1_acceptance.rs) | Byte-exact `.md` round-trip after `upsert` + `undo`; single-file sync `<5ms`; 1,000-node recall `<3ms`; deterministic `ks rebuild` |
| **MCP E2E** | [`crates/ks/tests/mcp_e2e.rs`](file:///Users/x/Workspace/keystone/crates/ks/tests/mcp_e2e.rs) | `ks mcp` stdio JSON-RPC for `recall`, `upsert`, `invalidate`, `branch_what_if`, `overview` |
| **M2 Bi-Temporal & Modes** | [`crates/keystone-core/tests/m2_acceptance.rs`](file:///Users/x/Workspace/keystone/crates/keystone-core/tests/m2_acceptance.rs) | Non-destructive `falsified` + downstream `stale` cascade; `as_of_time` snapshot accuracy; 500-node layout `<3ms` |
| **M3 Renderer** | [`crates/keystone-renderer/tests/m3_acceptance.rs`](file:///Users/x/Workspace/keystone/crates/keystone-renderer/tests/m3_acceptance.rs) | 300 nodes + 500 edges frame time `<8.3ms` (120fps) across camera morph, scrubber, and 3 themes |
| **Desktop & HUD** | [`apps/desktop/src-tauri/src/lib.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/lib.rs) & [`workbench.test.ts`](file:///Users/x/Workspace/keystone/apps/desktop/src/workbench.test.ts) | Frontmatter split/join, CodeMirror token scan, IPC coverage, HUD DOM invariants |

### Demo & QA corpus

[`apps/desktop/src-tauri/src/demo_seed.rs`](file:///Users/x/Workspace/keystone/apps/desktop/src-tauri/src/demo_seed.rs) seeds five extra projects next to the three hand-written ones. Seeding is idempotent: a project is skipped as soon as `<project>/.keystone` exists, so existing vaults only gain what they lack.

| Project | Mode | Content |
| :--- | :--- | :--- |
| `proj-atlas-growth` | `decision_os` | Pricing reset, channel audit, onboarding funnel, enterprise pilot, churn postmortem, partner integration |
| `proj-supply-chain` | `decision_os` | Dual sourcing, chip stockpile, factory quality incident, logistics reroute, tariff compliance |
| `proj-mobile-platform` | `adr_architect` | ADR-101..105: state management, offline sync, crash budget, package slimming, release train |
| `proj-orion-lore` | `narrative_engine` | Narrative bible: canon, foreshadowing, payoffs and continuity corrections |
| `proj-stress-mesh` | `decision_os` | Generated 120-node / 141-edge chain with a real `stale` cascade, for layout, FPS and scrubber passes |

Every project carries falsified nodes, `what-if/*` branches, `@source` citations and cross-case principles; the stress graph spreads `event_time` across 2026 and marks every 11th row as *recorded* nine days late to exercise bi-temporal recall.

```bash
# Fresh, fully populated vault (8 projects, ~29 case files, 16 sources, 14 principles)
cargo run -p keystone-desktop-tauri -- --vault /tmp/ks-corpus --once
cargo run -p ks -- status --vault /tmp/ks-corpus/.keystone/projects/proj-stress-mesh
```

Regression guard: `cargo test -p keystone-desktop-tauri` runs `corpus_seeds_every_project_once_and_stays_rebuildable` (≥ 4 cases and ≥ 10 edges per project, ≥ 120 nodes in the stress graph, exactly-once seeding).
