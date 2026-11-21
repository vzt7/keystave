# AGENTS.md

Rules for agents working in this repository. Read §1, then the doc that §2 routes you to for the paths you will change. Docs describe the code as it is now: when a change alters behavior a doc states, update that doc in the same commit (§3).

---

## 1. Invariants

Short forms of the rules every change keeps. The linked doc holds the details and the tests that guard them.

### Boundaries
1. `crates/keystave-core` is the headless library (AST, SQLite graph and FTS5, layout, modes, MCP). Never add `wgpu` or `tauri` to it.
2. `crates/keystave-renderer` holds the workbench state the desktop host drives and no GPU resources: the canvas renders only in the webview. Never add `wgpu` or another GPU crate (M3 gate 4, [PIT-28](docs/engineering/pitfalls-playbook.md)).
3. `pnpm --filter @keystave/desktop run build` writes `apps/desktop/dist/` (gitignored), which Tauri embeds at compile time: after editing `apps/desktop/src/` or `index.html`, build before `cargo test` or `cargo clippy` ([PIT-01](docs/engineering/pitfalls-playbook.md)).
4. Each piece of HUD markup has one source: `apps/desktop/index.html` for the shell, the canvas and every panel not yet migrated to React, the component for a migrated panel. A `.ts` module never imports `.tsx`; shared mutable state is a field of `wb`; the module graph stays acyclic ([hud-shell.md](docs/modules/hud-shell.md), [PIT-02](docs/engineering/pitfalls-playbook.md)).
5. The UI and its IPC never travel over TCP. The only listener is `POST /api/mcp`: loopback `Host`, no `Origin`, bearer token. Never add CORS, unauthenticated routes, inline `on*=` handlers, `eval` or `new Function` ([host-and-ipc.md §1](docs/architecture/host-and-ipc.md), [mcp.md §2](docs/architecture/mcp.md)).
6. Plugins are bundled in-process modules registered at boot; never load plugin code from URLs or user input ([plugin-kernel.md](docs/modules/plugin-kernel.md)).
7. The built-in assistant acts only through tools, and every call passes the permission gate: a new tool gets a risk class there, and settings, keys, projects and app modes never become tools ([assistant.md](docs/modules/assistant.md)).
8. BYOK keys and the MCP HTTP token live only in `0600` `~/.keystave/config.toml` (global `[router]` and per-project `[project_api_keys]`; optional `<project_dir>/.keystave/config.toml` stores only non-secret routing overrides), never in project folders, source, other files or webview storage; the key never reaches the webview ([assistant.md](docs/modules/assistant.md), [mcp.md §2](docs/architecture/mcp.md)).

### Data
9. `.md` files are the source of truth; `<project_dir>/.keystave/graph.sqlite` is a derived cache, synced on every write and rebuildable with `keystave rebuild` ([storage-and-schema.md](docs/architecture/storage-and-schema.md)).
10. Three tiers: `sources/` (free-form notes colocated directly in `<project_dir>/`, cited with `@source`), `cases/` (causal nodes on the canvas under `<project_dir>/.keystave/cases/`), `principles/` (`<project_dir>/.keystave/principles/`). Each project binds to one explicit local directory registered in `~/.keystave/projects.json`; `~/.keystave/` holds zero project data; IPC `rel_path` uses logical prefixes (`sources/...`, `cases/...`, `principles/...`) relative to the active project (§1 there).
11. Writes are lossless (frontmatter order, inline `@time` / `@entity` / `@source` tokens, prose) and snapshot the previous content into `mutation_log` for byte-exact undo (§2, §4 there).
12. Every edge has a direction and a polarity: positive `causes`, `supports`, `depends_on`, `links`; negative `falsifies`, `supersedes`. No unpolarized `[[backlinks]]` (§2 there).
13. Invalidation never deletes: `falsified` with `invalidated_at`, a `FALSIFIES` edge, and `stale` on positive dependents downstream (§5 there).
14. A write that names no date is dated `keystave_core::local_today()`; transaction time comes from `keystave_core::resolve_recorded_at`; a write with no target never falls back to the starter sample's ids ([PIT-35, PIT-36, PIT-37](docs/engineering/pitfalls-playbook.md), §2.1 there).
15. `what-if/*` branches exist only in SQLite and never overwrite mainline `.md` files ([timeline-and-what-if.md](docs/modules/timeline-and-what-if.md)).

### UI
16. No `window.prompt`, `window.confirm` or `window.alert`: use `.ks-modal-backdrop > .ks-modal-card` dialogs.
17. No emoji in UI chrome; icons are `1.5px–1.8px` monochrome SVG strokes.
18. No left-border highlights or left-edge indicator bars: chips, badges, pills, cards and active items have uniform 4-sided `1px` borders and `4.5px–5px` circular status dots ([DESIGN.md](DESIGN.md)).
19. No CSS gradients in `#aeon-scrubber-dock` ([timeline-and-what-if.md](docs/modules/timeline-and-what-if.md)).
20. The left sidebar keeps three separate full-height panels (`docs`, `entities`, `mutations`) switched by `#ks-ribbon` ([hud-shell.md](docs/modules/hud-shell.md)).
21. The right drawer is a real-width flex sibling with `temporary` and `pinned` modes and fixed dismissal rules; the editor gutter stays opaque and flush left ([drawer-and-editor.md](docs/modules/drawer-and-editor.md)).
22. While BYOK is unconfigured, the assistant panel stays dimmed (`data-byok-ready="false"`) and shows the MCP onboarding view ([assistant.md](docs/modules/assistant.md)).

---

## 2. Router

Find the first row whose paths match the files you will change and read that doc before editing. Each doc lists the same paths under **Owns**. `workbench/` is `apps/desktop/src/workbench/`, `src/` is `apps/desktop/src/`.

| Paths | Doc |
| :--- | :--- |
| `crates/keystave-core/src/{mcp,mcp_confirm,agent_rules}.rs`, `crates/ks/`, `apps/desktop/src-tauri/src/mcp_http.rs` | [`docs/architecture/mcp.md`](docs/architecture/mcp.md) |
| `apps/desktop/src-tauri/src/{byok_proxy,agent_sessions,model_catalog}.rs`, `apps/desktop/src-tauri/examples/agent_ipc_stdio.rs`, `src/pi*.ts`, `workbench/agent/`, `workbench/settings/byok*.ts`, `tests/agentic-e2e/` | [`docs/modules/assistant.md`](docs/modules/assistant.md) |
| `apps/desktop/src-tauri/` (rest), `crates/keystave-renderer/`, `src/ipc.ts`, `workbench/core/ipc.ts`, `workbench/tray/` | [`docs/architecture/host-and-ipc.md`](docs/architecture/host-and-ipc.md) |
| `src/sdf/nodeForms.ts`, `workbench/canvas/{edgeStyling,edgeBundling,edgeBundleBadges,captionDecorations3d}.ts` | [`docs/modules/canvas-semantics.md`](docs/modules/canvas-semantics.md) |
| `crates/keystave-core/src/canvas_theme*`, `crates/keystave-core/assets/canvas-themes/`, `workbench/canvas/theme/`, `src/sdf/`, `src/canvasStyleTypes.ts`, `workbench/settings/theme*.ts` | [`docs/modules/canvas-themes.md`](docs/modules/canvas-themes.md) |
| `crates/keystave-core/src/mode.rs`, `workbench/project/projectModes.ts` | [`docs/modules/domain-modes.md`](docs/modules/domain-modes.md) |
| `crates/keystave-core/` (rest), `scripts/seed-mock-data.py`, `tests/datasets/` | [`docs/architecture/storage-and-schema.md`](docs/architecture/storage-and-schema.md) |
| `src/plugins/`, `src/pluginSystem.ts`, `workbench/pluginHostBootstrap.ts`, `workbench/settings/pluginManager.ts` | [`docs/modules/plugin-kernel.md`](docs/modules/plugin-kernel.md) |
| `workbench/dock/`, `src/diffAndWhatIf.ts` | [`docs/modules/timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md) |
| `workbench/drawer/`, `workbench/editor/`, `src/codemirrorKeystavePlugin.ts`, `src/frontmatterParser.ts` | [`docs/modules/drawer-and-editor.md`](docs/modules/drawer-and-editor.md) |
| `workbench/canvasView/` | [`docs/modules/canvas-views.md`](docs/modules/canvas-views.md) |
| `workbench/canvas/`, `workbench/layout/`, `workbench/toolbar/`, `src/sdfStudioRenderer.ts`, `src/cameraRig3d.ts`, `src/meshes3d.ts`, `src/cardAtlasRasterizer.ts`, `scripts/gen-stress-project.py` | [`docs/modules/canvas.md`](docs/modules/canvas.md) |
| `src/styles/`, `src/components/ui/`, `src/components/icon.tsx`, `src/shadcnPrimitives.ts`, `src/icons.ts` | [`DESIGN.md`](DESIGN.md) |
| everything else in `apps/desktop/src/` and `apps/desktop/index.html` | [`docs/modules/hud-shell.md`](docs/modules/hud-shell.md) |

| Task without a single path | Doc |
| :--- | :--- |
| A bug that looks familiar (jitter, clipping, build order, path mismatch, dates) | [`docs/engineering/pitfalls-playbook.md`](docs/engineering/pitfalls-playbook.md) |
| Visual tokens, typography, components, motion (easing, what to animate) | [`DESIGN.md`](DESIGN.md) |
| Fixture and stress projects | [`tests/datasets/README.md`](tests/datasets/README.md), [`canvas.md`](docs/modules/canvas.md) |

`docs/plans/` holds plans in progress and `docs/archive/` finished plans, audits and perf reports ([`docs/archive/README.md`](docs/archive/README.md)): records, not specs, so they are not routed.

---

## 3. Workflow

1. **Docs move with the code.**
   - Update the doc that owns the paths you changed, in the same commit. A new module gets a doc under `docs/modules/` with an **Owns / Tests / Related** header and a row in §2.
   - One fact lives in one place: elsewhere, link it. Docs state the current behavior; history belongs in git and `docs/archive/`.
   - A recurring bug gets the next `PIT-NN` entry with its guard test.
   - `python3 scripts/check-docs.py` must pass: links and heading anchors, file paths, identifiers written in backticks, router coverage, the lists the code defines (MCP tools, IPC commands, modes, themes; full lists only in their owner doc), and the size budget (40KB per doc, 800 characters per line). A rule about code that does not exist yet is marked "(planned)".
2. **Commit when the gates pass**, without waiting to be asked: inspect `git status` and `git diff --stat`, stage only task-relevant sources, tests and docs (never temporary files or secrets), use Conventional Commits (`feat(<scope>):`, `fix(<scope>):`, `docs(<scope>):`, `refactor(<scope>):`), and split orthogonal changes into separate commits.

---

## 4. Verification Gates

```bash
python3 scripts/check-docs.py
python3 scripts/seed-mock-data.py --verify-manifest

# Frontend (build first if apps/desktop/src/ or index.html changed)
pnpm --filter @keystave/desktop run build
pnpm --filter @keystave/desktop typecheck
pnpm --filter @keystave/desktop test

# Rust workspace & full-stack Agentic E2E
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build -p keystave-desktop-tauri --example agent_ipc_stdio
pnpm --filter @keystave/desktop run test:agentic
```

| Gate | Entry file | Holds |
| :--- | :--- | :--- |
| **Docs** | [`scripts/check-docs.py`](scripts/check-docs.py) | §3.1 |
| **Datasets Corpus** | [`datasets_corpus.rs`](crates/keystave-core/tests/datasets_corpus.rs) | Every fixture in `tests/datasets/manifest.json`: lossless round-trip, `keystave rebuild` determinism, bi-temporal slice, cross-case `stale` cascade & undo |
| **M1 Storage & Recall** | [`m1_acceptance.rs`](crates/keystave-core/tests/m1_acceptance.rs) | Byte-exact `.md` round-trip after `upsert` + `undo`; single-file sync `<5ms`; 1,000-node recall `<3ms`; deterministic `keystave rebuild` |
| **MCP E2E** | [`mcp_e2e.rs`](crates/ks/tests/mcp_e2e.rs), [`agentic_mcp_e2e.rs`](crates/ks/tests/agentic_mcp_e2e.rs) | `keystave mcp` over stdio (and `POST /api/mcp` in `mcp_http.rs`) for every tool, multi-turn discovery, `confirm_writes` elicitation & cross-project recall |
| **Agentic E2E** | [`agenticE2e.test.ts`](tests/agentic-e2e/agenticE2e.test.ts) | Full-stack `KeystavePiAgentRuntime` + `agent_ipc_stdio`: Mode A deterministic OpenAI/Anthropic SSE loop (always on) + Mode B env-configured live LLM eval (non-blocking) |
| **M2 Bi-Temporal & Modes** | [`m2_acceptance.rs`](crates/keystave-core/tests/m2_acceptance.rs) | Non-destructive `falsified` and downstream `stale`; `as_of_time` accuracy; 500-node layout `<3ms` |
| **M3 Workbench** | [`m3_acceptance.rs`](crates/keystave-renderer/tests/m3_acceptance.rs) | 300 nodes + 500 edges host scene step `<8.3ms`; live growth `<100ms`; theme switch `<16ms`; no GPU crate, starts without a GPU (gate 4). Does not measure the webview canvas |
| **Desktop & HUD** | [`lib.rs`](apps/desktop/src-tauri/src/lib.rs) tests, [`workbench.test.ts`](apps/desktop/src/workbench.test.ts), [`reactHouseRules.test.ts`](apps/desktop/src/reactHouseRules.test.ts), `src/**/*.test.tsx` (Vitest) | IPC coverage, HUD DOM invariants against `index.html`, React house rules, component markup |
| **Canvas Performance** | [`canvasPerf.test.ts`](apps/desktop/src/workbench/canvas/canvasPerf.test.ts) | The performance rules in [`canvas.md`](docs/modules/canvas.md); measured `stress-10k` at 60fps ([P2](docs/archive/perf-reports/2026-11-08-p2.md), [P3](docs/archive/perf-reports/2026-11-08-p3.md) reports) |

### Mock data

Fixture projects are never compiled into the app or seeded on startup (what `Vault::init` writes: [storage-and-schema.md §1](docs/architecture/storage-and-schema.md)). To try the workbench on realistic data:

```bash
cargo run -p ks -- init ./demo-vault                # once, if the vault is still empty
python3 scripts/seed-mock-data.py --vault ./demo-vault
python3 scripts/gen-stress-project.py --vault ./demo-vault --preset stress-3k
```

The fixtures and presets are listed in [`tests/datasets/README.md`](tests/datasets/README.md).
