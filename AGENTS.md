# AGENTS.md

Global repository rules and 4-subsystem router. Read this file first, then load the mapped document from **§2 Intent Router** before modifying code.

---

## 1. Global Invariants

1. **Module & build boundaries**:
   - `crates/keystave-core`: Headless library (AST, SQLite DAG/FTS5, 3D layout, modes, BYOK). Never add `wgpu` or `tauri` dependencies.
   - `crates/keystave-renderer`: Multi-project workbench state machine (`WorkbenchController`, which the desktop host drives) and the host-side canvas state it reports (`SceneView`: camera rig, resolved theme, scrubber, entity highlight, CPU scene counts). The desktop canvas renders only in the webview (WebGL2 SDF + Canvas 2D, [`sdfStudioRenderer.ts`](apps/desktop/src/sdfStudioRenderer.ts)); the host holds no GPU resources, so it starts without a usable adapter and lightweight mode keeps none. Never add `wgpu` (or another GPU crate) here; M3 gate 4 fails if you do ([PIT-28](docs/engineering/pitfalls-playbook.md)).
   - `crates/ks`: CLI and stdio MCP server binary `keystave` (`init`, `mcp`, `status`, `rebuild`, `undo`, `rules`: the external-agent rules block for AGENTS.md / CLAUDE.md / Cursor, [`agent_rules.rs`](crates/keystave-core/src/agent_rules.rs)).
   - `apps/desktop`: Tauri v2 workbench (`src/` TypeScript HUD & modular `src/styles/*.css`, `index.html` HUD entry page, `src-tauri/` host). `pnpm --filter @keystave/desktop run build` writes `dist/` (`index.html`, `workbench-bundle.js` and `canvas-compute-worker.js` from esbuild, `workbench-bundle.css` from the Tailwind CLI, icons), which [`tauri.conf.json`](apps/desktop/src-tauri/tauri.conf.json) embeds as `frontendDist` at compile time; after editing `apps/desktop/src/*` or `index.html`, always run that build before `cargo test` or `cargo clippy`.
   - Host layout: [`main.rs`](apps/desktop/src-tauri/src/main.rs) only parses flags and picks a run mode; [`desktop_shell.rs`](apps/desktop/src-tauri/src/desktop_shell.rs) owns windows, tray, Dock icon, lightweight mode, the vault watcher (`TauriHostBridge::watch_vault`: external Markdown edits reach the index, [storage-and-schema.md §4](docs/architecture/storage-and-schema.md)) and the `dispatch_ipc` / `snapshot_revisions` / `byok_proxy_stream` / `byok_proxy_cancel` / `agent_session_list` / `agent_session_load` / `agent_session_save` / `agent_session_delete` / `byok_list_models` / `byok_test_connection` / `byok_catalog_models` commands; [`mcp_http.rs`](apps/desktop/src-tauri/src/mcp_http.rs) is the guarded MCP endpoint; [`byok_proxy.rs`](apps/desktop/src-tauri/src/byok_proxy.rs) relays LLM calls and streams their SSE back over a Tauri `Channel`; [`agent_sessions.rs`](apps/desktop/src-tauri/src/agent_sessions.rs) stores assistant transcripts under `<project>/.keystave/agent-sessions/`.
   - HUD source layout: [`main.tsx`](apps/desktop/src/main.tsx) is the esbuild entry; it loads [`browserEntry.ts`](apps/desktop/src/browserEntry.ts) (boot + the public re-export barrel) and installs the React HUD root. A `.ts` module never imports `.tsx`, because `node --test` loads them. React panels are built from generated shadcn/ui components on Base UI in `src/components/ui/` ([`hud-react-migration.md`](docs/plans/hud-react-migration.md)); the HUD runtime lives in domain modules under [`apps/desktop/src/workbench/`](apps/desktop/src/workbench) ([`spatial-workbench.md` §3](docs/modules/spatial-workbench.md)). Shared mutable state is a field of `wb` in `workbench/core/state.ts` (an imported `let` cannot be assigned); keep the module graph acyclic, and route upward calls through `workbench/core/hooks.ts`.
   - Each piece of HUD markup has one source: [`apps/desktop/index.html`](apps/desktop/index.html) for the shell, the canvas and the panels not yet migrated to React, and the component for a migrated panel (its container carries `data-react-island`; legacy code never touches DOM inside it). Never add a second copy of either. `workbench.test.ts` asserts markup against `index.html` itself, and a migrated panel's component tests (`*.test.tsx`, Vitest) assert its markup; attributes the runtime derives from a snapshot (`data-byok-ready`, the BYOK key placeholder, lightweight mode) come from pure functions (`workbench/settings/byokModel.ts`, `workbench/tray/trayModel.ts`) that the runtime and the tests both call ([PIT-02](docs/engineering/pitfalls-playbook.md)).
   - The built-in assistant acts only through tools, and every call passes the permission gate in [`piAgentPermissions.ts`](apps/desktop/src/piAgentPermissions.ts) (`[agent] permission` in `config.toml`): a new tool gets a risk class there, and settings, keys, projects and app modes never become assistant tools.
   - Plugins are bundled in-process modules registered at boot ([`plugin-kernel.md`](docs/modules/plugin-kernel.md)); never load plugin code from URLs or user input.
   - Desktop security boundary: the UI and its IPC never travel over TCP (Tauri `tauri://localhost` + `invoke`, gated by [`capabilities/`](apps/desktop/src-tauri/capabilities) and the app ACL in `build.rs`). The only TCP listener is `POST /api/mcp`, which requires a loopback `Host`, rejects any `Origin`, and needs `Authorization: Bearer <[mcp] http_token>` from the gitignored `.keystave/config.toml`. The MCP server speaks protocol 2026-07-28 only (stateless, per-request `_meta`; no `initialize` handshake), and external agents' writes (every MCP entry point) pass `[mcp] permission` (`read_only` / `confirm_writes` via MCP elicitation / `allow_writes`; [`mcp.md`](docs/architecture/mcp.md)). Never add CORS, unauthenticated routes, inline `on*=` handlers, or `eval` / `new Function` (the CSP forbids them).
2. **Three-tier storage & project isolation**:
   - Tiers: `sources/*.md` (free-form notes, excluded from canvas, cited via `- @source: sources/<file>.md#L<start>-L<end>`) -> `cases/*.md` (structured bi-temporal causal nodes/edges rendered on canvas) -> `principles/*.md` (cross-case reusable principles).
   - Project isolation: Each project has an isolated Vault directory: the workspace's primary root is the first project, and every other project lives at `<primary_root>/.keystave/projects/<project_id>/`. UI displays `<active_project_id>/<rel_path>`; backend IPC (`rel_path`) takes paths relative to the active project root (`cases/<slug>.md`, `sources/<slug>.md`).
   - `.md` files are the source of truth; `.keystave/graph.sqlite` (`WAL`, `busy_timeout = 5000`) is a derived cache `<5ms` synced and 100% rebuildable via `keystave rebuild`.
3. **Bi-temporal non-destructive invalidation**:
   - `keystave_invalidate` must never delete a node. Set `status = 'falsified'`, record `invalidated_at`, insert a negative `--[FALSIFIES]->` edge, and recursively mark downstream positively-dependent nodes as `'stale'`.
   - A write that names no date (an invalidation without `invalidated_at`, a Cmd+K capture, a source extraction, a what-if step, a new case's starter node) is dated `keystave_core::local_today()`, never a fixed calendar day: a hardcoded date silently corrupts every `as_of_time` snapshot after it ([PIT-35](docs/engineering/pitfalls-playbook.md)).
   - Every write through Keystave sets the node's transaction time with `keystave_core::resolve_recorded_at`: a new node is recorded today, a rewritten one keeps its first `recorded @` date, so `as_of_time` shows what the vault knew then ([PIT-36](docs/engineering/pitfalls-playbook.md)). Never fall back to the starter sample's ids (`2025-w-partnership`, `#f-101`, `#prin-001`) when a caller names no case, pivot or derivation ([PIT-37](docs/engineering/pitfalls-playbook.md)).
4. **Lossless AST round-trip, polarized edges & sandbox isolation**:
   - Preserve YAML frontmatter order, inline `@time` / `@entity` / `@source` tokens, and user prose. Every write snapshots previous content into `mutation_log` for byte-exact `undo`.
   - Every edge requires explicit direction and polarity: positive (`causes`, `supports`, `depends_on`, `links`) or negative (`falsifies`, `supersedes`). No unpolarized `[[backlinks]]`.
   - `what-if/*` branches exist only in SQLite (`branch_id = 'what-if/<slug>'`) and must never overwrite mainline `.md` files.
5. **UI & interaction hard constraints**:
   - No native `window.prompt`, `window.confirm`, or `window.alert`; use custom `.ks-modal-backdrop > .ks-modal-card` dialogs.
   - No emojis in UI chrome; use `1.5px–1.8px` monochrome SVG stroke icons.
   - No CSS gradients (`linear-gradient` / `radial-gradient`) in `#aeon-scrubber-dock`.
   - **Zero left-border highlights anywhere (`border-left: 2px solid ...` or left-edge active indicator bars)**: All chips, badges, AST pills, cards, and active items use `shadcn/ui` Editorial Obsidian primitives ([`apps/desktop/src/shadcnPrimitives.ts`](apps/desktop/src/shadcnPrimitives.ts) in legacy panels, the generated components in `apps/desktop/src/components/ui/` in React panels) with uniform 4-sided `1px solid` borders + `4.5px–5px` circular status dots (`::before` / `data-slot="badge-dot"`).
   - Left sidebar uses `#ks-ribbon` to switch 3 separate full-height panels (`docs`, `entities`, `mutations`); never merge them into one list.
   - Right drawer (`#ks-editor-pane`) is a real-width flex sibling whose expanded width lives in `--drawer-w` (`560px` default, `300px–920px` drag range; `0px` when closed, while `.drawer-head` and `.drawer-full-body` keep `min-width: var(--drawer-w)` so open/close transitions never re-wrap text, paired with `drawerTransitionHoldUntilMs` to prevent canvas framebuffer jitter, [PIT-06](docs/engineering/pitfalls-playbook.md), [PIT-44](docs/engineering/pitfalls-playbook.md)); `temporary` expanded state must be dismissible via `Esc`, canvas background click, left grip click, and `Cmd+K` / `Cmd+J` toggle, while `pinned` expanded state stays open until toggled via `#toggle-right-drawer-btn`.
   - Sticky editor gutter (`.cm-gutters`) must remain opaque (`var(--bg-drawer)`) and flush with the container's left edge.
   - Never hardcode API keys in source code; persist user BYOK keys and multi-model lists (`enabled`, `models`, `api_key`) and the MCP HTTP token (`[mcp] http_token`) only in gitignored `.keystave/config.toml`; never in separate secret files or webview storage. The key never leaves the host: snapshots carry only `api_key_set` / `api_key_hint`, and LLM requests go through the `byok_proxy_stream` command (the settings probes `byok_list_models` / `byok_test_connection` attach a stored key only for the endpoint it was saved for). Prioritize external Agent connections via `keystave mcp`; when BYOK is unconfigured (`byok_configured = false`), `#agent-panel-view` must remain dimmed (`data-byok-ready="false"`) and display `#agent-byok-hijack-view`.

---

## 2. Intent Router

| Subsystem | Task Scope | Target Document |
| :--- | :--- | :--- |
| **Design** | Static visual tokens, colors, typography, spacing, base components | [`DESIGN.md`](DESIGN.md) *(primary)* |
| **Design** | Easing curves, tab sliders, `0fr->1fr` collapse, select portals, hover pills, springs | [`docs/design/motion-and-interactions.md`](docs/design/motion-and-interactions.md) |
| **Architecture** | Vault directory layout, Markdown AST grammar, SQLite schema, `<5ms` sync & undo, bi-temporal `as_of_time` & `stale` cascade rules | [`docs/architecture/storage-and-schema.md`](docs/architecture/storage-and-schema.md) |
| **Architecture** | MCP tools, protocol revision, HTTP access control, write permission, agent rules, `keystave` CLI | [`docs/architecture/mcp.md`](docs/architecture/mcp.md) |
| **Architecture** | Desktop host layout and run modes, security boundary, Tauri commands, `dispatch_ipc` workbench commands, system tray & lightweight mode | [`docs/architecture/host-and-ipc.md`](docs/architecture/host-and-ipc.md) |
| **Modules** | Desktop 5-domain layout, 3-tab sidebar, 2D/2.5D/3D canvas, right drawer & agent panel, HUD source layout (`src/workbench/`) | [`docs/modules/spatial-workbench.md`](docs/modules/spatial-workbench.md) |
| **Modules** | 5-layer Property DAG mapping & `.keystave/modes/*.yml` domain schemas | [`docs/modules/domain-modes.md`](docs/modules/domain-modes.md) |
| **Modules** | Bundled plugin kernel: slot contracts, lifecycle, dependencies, circuit breaker | [`docs/modules/plugin-kernel.md`](docs/modules/plugin-kernel.md) |
| **Modules** | Canvas themes: `keystave-core::canvas_theme` + `.keystave/themes/*.yml` + HUD runtime (`workbench/canvas/theme/`, module params in `moduleParams.ts`) + style modules (`src/sdf/`, `canvas.style`, incl. `edge` / `backdrop2d` / `card` presets) + settings gallery / customize panel (`save_canvas_theme`, `rename_canvas_theme`, `delete_canvas_theme`); P0–P5 done; audit, manifest & tokens | [`docs/modules/canvas-themes.md`](docs/modules/canvas-themes.md) |
| **Engineering** | Bug fixing (clipping, jitter, path mismatch, gutter bleed, build order) & anti-regression | [`docs/engineering/pitfalls-playbook.md`](docs/engineering/pitfalls-playbook.md) |
| **Engineering** | HUD migration to React: shadcn/ui on Base UI, Tailwind v4 next to the legacy CSS, islands and portal layer, `hudStore`, coexistence rules, phases | [`docs/plans/hud-react-migration.md`](docs/plans/hud-react-migration.md) |

`docs/plans/` holds plans still in progress and `docs/archive/` finished plans, audits and perf reports ([`docs/archive/README.md`](docs/archive/README.md)): records, not specs, so they are not routed.
| **Engineering** | Canvas performance at 1k–10k nodes (webview + WebGL2): targets, stress projects, perf HUD, frame-loop rules, scene cache, culling, LOD, routing budget, SDF caps, instanced GL passes, revision-based snapshots, Worker layout/routing offload | [`docs/engineering/canvas-performance.md`](docs/engineering/canvas-performance.md) |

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
# Docs: links, file paths and router coverage (scripts/check-docs.py)
python3 scripts/check-docs.py

# Frontend (must run `build` first if apps/desktop/src/* changed)
pnpm --filter @keystave/desktop run build
pnpm --filter @keystave/desktop typecheck
pnpm --filter @keystave/desktop test

# Rust workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

| Gate | Entry File | Required Invariants & Performance SLA |
| :--- | :--- | :--- |
| **M1 Storage & Recall** | [`crates/keystave-core/tests/m1_acceptance.rs`](crates/keystave-core/tests/m1_acceptance.rs) | Byte-exact `.md` round-trip after `upsert` + `undo`; single-file sync `<5ms`; 1,000-node recall `<3ms`; deterministic `keystave rebuild` |
| **MCP E2E** | [`crates/ks/tests/mcp_e2e.rs`](crates/ks/tests/mcp_e2e.rs) | `keystave mcp` stdio JSON-RPC for `recall`, `upsert`, `invalidate`, `branch_what_if`, `overview` |
| **M2 Bi-Temporal & Modes** | [`crates/keystave-core/tests/m2_acceptance.rs`](crates/keystave-core/tests/m2_acceptance.rs) | Non-destructive `falsified` + downstream `stale` cascade; `as_of_time` snapshot accuracy; 500-node layout `<3ms` |
| **M3 Workbench** | [`crates/keystave-renderer/tests/m3_acceptance.rs`](crates/keystave-renderer/tests/m3_acceptance.rs) | 300 nodes + 500 edges host scene step `<8.3ms` (120fps budget) across camera morph and scrubber; dual-end live growth `<100ms`; theme switch `<16ms`; the crate depends on no GPU crate and the controller starts without a GPU (gate 4). The webview canvas users see is not measured here |
| **Desktop & HUD** | [`apps/desktop/src-tauri/src/lib.rs`](apps/desktop/src-tauri/src/lib.rs) & [`workbench.test.ts`](apps/desktop/src/workbench.test.ts) | Frontmatter split/join, CodeMirror token scan, IPC coverage, HUD DOM invariants; React house rules ([`reactHouseRules.test.ts`](apps/desktop/src/reactHouseRules.test.ts)) and component tests (`src/**/*.test.tsx`, Vitest + happy-dom) |
| **Canvas Performance** | [`apps/desktop/src/workbench/canvas/canvasPerf.test.ts`](apps/desktop/src/workbench/canvas/canvasPerf.test.ts) | `SceneStatic` cache invalidation, viewport frustum culling, 4-tier zoom LOD, spatial grid routing budget, un-capped SDF/GL instance buffers, instanced 2D/3D GL passes & `RG8` text atlas, FBO transitions, revision-gated snapshots, Dedicated Worker layout & spline routing offload (`stress-10k` 60fps in `gl` mode, [`2026-11-08-p2.md`](docs/archive/perf-reports/2026-11-08-p2.md), [`2026-11-08-p3.md`](docs/archive/perf-reports/2026-11-08-p3.md)) |

### Mock data (one-shot script)

The fixture projects are **not** compiled into the app and never seeded on startup. `Vault::init` (run by `keystave init`, and by the desktop host on an empty folder) writes only the mode files, config, an empty `principles/core-principles.md` and, when the vault has no case yet, the tutorial case `cases/getting-started.md` (`templates::TUTORIAL_CASE_MD`, dated the day of the init: a premise falsified by new evidence and the decision that goes `stale`). `Vault::init_bare` skips the tutorial; `create_project` uses it and writes the mode-matched `cases/01-kickoff.md`. The former "W partnership" sample is test-only: `keystave_core::fixtures` (`init_with_w_partnership_sample`, `write_w_partnership_sample`) exists only for tests and for crates that enable the `test-fixtures` feature from `[dev-dependencies]`, so no shipped binary contains it. [`scripts/seed-mock-data.py`](scripts/seed-mock-data.py) copies the Markdown fixtures in [`scripts/mock-data/`](scripts/mock-data/README.md) into `<vault>/.keystave/projects/<project_id>/`:

```bash
cargo run -p ks -- init ./demo-vault                # once, if the vault is still empty
python3 scripts/seed-mock-data.py --list            # fixture inventory
python3 scripts/seed-mock-data.py --vault ./demo-vault
```

Five projects ship as fixtures: `proj-atlas-growth`, `proj-supply-chain`, `proj-mobile-platform`, `proj-orion-lore`, and the generated `proj-stress-mesh` (120 nodes / 135 edges with a real `stale` cascade). Existing projects are skipped unless `--force` is passed. The script writes no `graph.sqlite`, so `Vault::open` / `keystave rebuild` indexes the fixtures on first open; `what-if/*` branches are SQLite-only and therefore stay out of the fixtures. For large-scale canvas performance benchmarks (`stress-1k` / `stress-3k` / `stress-10k`), [`scripts/gen-stress-project.py`](scripts/gen-stress-project.py) writes deterministic stress projects directly into `<vault>/.keystave/projects/proj-<preset>/` (`--self-check` verifies determinism and `keystave rebuild` counts).
