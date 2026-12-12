# AGENTS.md

Rules for agents working in this repository. Read §1, then the doc that §2 routes you to for the paths you will change. Docs describe the code as it is now: when a change alters behavior a doc states, update that doc in the same commit (§3).

---

## 1. Invariants

Short forms of the rules every change keeps. The linked doc holds the details and the tests that guard them.

### Boundaries
1. `crates/keystave-core` is the headless library (AST, SQLite graph and FTS5, layout, modes, MCP). Never add `wgpu` or `tauri` to it.
2. `crates/keystave-renderer` holds the workbench state the desktop host drives and no GPU resources: the canvas renders only in the webview. Never add `wgpu` or another GPU crate (M3 gate 4, [PIT-28](docs/lessons/pitfalls.md)).
3. `pnpm --filter @keystave/desktop run build` writes `apps/desktop/dist/` (gitignored), which Tauri embeds at compile time: after editing `apps/desktop/src/` or `index.html`, build before `cargo test` or `cargo clippy` ([PIT-01](docs/lessons/pitfalls.md)).
4. Each piece of HUD markup has one source: `apps/desktop/index.html` holds the shell frame, imperative canvas/editor/timeline/streaming-feed hosts, and empty `[data-react-island]` containers; migrated panels and modals live only in their React components (`workbench/ui/`). A `.ts` module never imports `.tsx`; per-frame canvas and cross-module mutable state live on `wb`, React UI state lives in pure `.ts` `zustand/vanilla` leaf stores (`hudStore`, `dialogStore`, `*Store.ts`), and the module graph stays acyclic ([frontend-and-canvas.md](docs/standards/frontend-and-canvas.md), [PIT-02](docs/lessons/pitfalls.md)).
5. The UI and its IPC never travel over TCP. The only listener is `POST /api/mcp`: loopback `Host`, no `Origin`, bearer token. Never add CORS, unauthenticated routes, inline `on*=` handlers, `eval` or `new Function` ([system-and-host.md §3](docs/arch/system-and-host.md), [ipc-and-mcp-contracts.md §3](docs/standards/ipc-and-mcp-contracts.md)).
6. Plugins are bundled in-process modules registered at boot; never load plugin code from URLs or user input ([plugin-kernel.md](docs/modules/plugin-kernel.md)).
7. The built-in assistant acts only through tools, and every call passes the permission gate: a new tool gets a risk class there, and settings, keys, projects and app modes never become tools ([assistant.md](docs/modules/assistant.md)).
8. BYOK keys and the MCP HTTP bearer token live only in `~/.keystave/secrets.enc` (AES-256-GCM envelope with OS-managed master key via macOS Keychain / Windows DPAPI / Linux Secret Service; explicit `0600` `~/.keystave/secrets.toml` fallback when no OS keyring is available) or are referenced via `api_key_env` without writing secrets to disk; `~/.keystave/config.toml` and `<project_dir>/.keystave/config.toml` hold only non-secret configuration (legacy plaintext entries auto-migrate and scrub on load), and secrets never enter project folders, snapshots, or webview storage ([assistant.md](docs/modules/assistant.md), [ipc-and-mcp-contracts.md §3](docs/standards/ipc-and-mcp-contracts.md)).

### Data
9. `.md` files are the source of truth; `<project_dir>/.keystave/graph.sqlite` is a derived cache, synced on every write and rebuildable with `keystave rebuild` ([storage-and-bitemporal.md](docs/arch/storage-and-bitemporal.md)).
10. Three tiers: `sources/` (free-form notes colocated directly in `<project_dir>/`, cited with `@source`), `cases/` (causal nodes on the canvas under `<project_dir>/.keystave/cases/`), `principles/` (`<project_dir>/.keystave/principles/`). Each project binds to one explicit local directory registered in `~/.keystave/projects.json`; `~/.keystave/` holds zero project data; IPC `rel_path` uses logical prefixes (`sources/...`, `cases/...`, `principles/...`) relative to the active project (§1 there).
11. Writes are lossless (frontmatter order, inline `@time` / `@entity` / `@source` tokens, prose) and snapshot the previous content into `mutation_log` for byte-exact undo (§3 there, [schemas-and-modes.md §1](docs/standards/schemas-and-modes.md)).
12. Every edge has a direction and a polarity: positive `causes`, `supports`, `depends_on`, `links`; negative `falsifies`, `supersedes`. No unpolarized `[[backlinks]]` ([schemas-and-modes.md §1](docs/standards/schemas-and-modes.md)).
13. Invalidation never deletes: `falsified` with `invalidated_at`, a `FALSIFIES` edge, and `stale` on positive dependents downstream ([storage-and-bitemporal.md §4](docs/arch/storage-and-bitemporal.md)).
14. A write that names no date is dated `keystave_core::local_today()`; transaction time comes from `keystave_core::resolve_recorded_at`; a write with no target never falls back to the starter sample's ids ([PIT-35, PIT-36, PIT-37](docs/lessons/pitfalls.md), [schemas-and-modes.md §1.1](docs/standards/schemas-and-modes.md)).
15. `what-if/*` branches persist incrementally in `<project_dir>/.keystave/what-if/<slug>.md` (`parent: main`) and replay into SQLite without overwriting mainline `.md` files ([timeline-and-what-if.md](docs/modules/timeline-and-what-if.md)).

### UI
16. No `window.prompt`, `window.confirm` or `window.alert`: use Base UI `Dialog` ([`dialog.tsx`](apps/desktop/src/components/ui/dialog.tsx) in `#ks-react-portal`; `.ks-modal-backdrop` / `.ks-modal-card` remain only for legacy/plugin fallback).
17. No emoji in UI chrome; icons are `1.5px–1.8px` monochrome SVG strokes.
18. No left-border highlights or left-edge indicator bars: chips, badges, pills, cards and active items have uniform 4-sided `1px` borders and `4.5px–5px` circular status dots ([DESIGN.md](DESIGN.md)).
19. No CSS gradients in `#aeon-scrubber-dock` ([timeline-and-what-if.md](docs/modules/timeline-and-what-if.md)).
20. The left sidebar keeps three separate full-height panels (`docs`, `entities`, `mutations`) switched by `#ks-ribbon` ([workbench-and-editor.md](docs/modules/workbench-and-editor.md)).
21. The top bar switches `Canvas | Chat` (`#stage-toggle-canvas`, `#stage-toggle-agent` default); in canvas mode the right drawer (`#drawer-view-seg`: `助理 | 文档`) stays a real-width flex sibling with `temporary` and `pinned` modes and fixed dismissal rules; the editor gutter stays opaque and flush left ([workbench-and-editor.md](docs/modules/workbench-and-editor.md)).
22. While BYOK is unconfigured, the assistant view keeps `data-byok-ready="false"` and renders the flat dual-track Agent Launchpad (`data-byok-hijack-view="dual-agent-launchpad"`: inline Built-in Agent quick-setup with popover-confirmed `#agent-quick-confirm-popover` local model activation alongside External MCP client snippets); once active, post-import onboarding guides users through read-only scan → confirmation → extraction ([assistant.md](docs/modules/assistant.md)).
23. Never trigger an assistant LLM turn directly from a single button, chip, or menu click: quick triggers must either prefill the composer or require secondary confirmation first ([assistant.md](docs/modules/assistant.md)).

---

## 2. Router

`docs/` is organized into four orthogonal dimensions:
- **`docs/arch/`** — System boundaries, host process & tray lifecycle, three-tier storage & bi-temporal SQLite engine.
- **`docs/standards/`** — Markdown/mode/theme schemas, Tauri/IPC/MCP protocol contracts, React Islands & canvas visual semantics.
- **`docs/modules/`** — Core internal designs of the five key subsystems (`canvas-engine`, `workbench-and-editor`, `timeline-and-what-if`, `assistant`, `plugin-kernel`).
- **`docs/lessons/`** — Recurring regression pitfalls (`PIT-NN`) and active engineering watchpoints / trade-offs.

Find the first row whose paths match the files you will change and read that doc before editing (`workbench/` is `apps/desktop/src/workbench/`, `src/` is `apps/desktop/src/`):

| Paths | Doc |
| :--- | :--- |
| `crates/keystave-core/src/{mcp,mcp_confirm,agent_rules}.rs`, `crates/ks/`, `apps/desktop/src-tauri/src/{mcp_http,ipc_payloads}.rs`, `workbench/core/{ipc,ipcContracts}.ts` | [`docs/standards/ipc-and-mcp-contracts.md`](docs/standards/ipc-and-mcp-contracts.md) |
| `crates/keystave-core/src/{ast,mode,canvas_theme}*.rs`, `crates/keystave-core/src/canvas_theme/`, `crates/keystave-core/assets/{modes,canvas-themes}/`, `src/modeCatalog.ts`, `workbench/project/{projectModes,builtinModes.generated}.ts`, `workbench/canvas/theme/builtinThemes.generated.ts` | [`docs/standards/schemas-and-modes.md`](docs/standards/schemas-and-modes.md) |
| `crates/keystave-core/` (rest), `scripts/seed-mock-data.py`, `tests/datasets/` | [`docs/arch/storage-and-bitemporal.md`](docs/arch/storage-and-bitemporal.md) |
| `apps/desktop/src-tauri/src/{byok_proxy,agent_sessions,model_catalog}.rs`, `apps/desktop/src-tauri/examples/agent_ipc_stdio.rs`, `src/pi*.ts`, `workbench/agent/`, `workbench/settings/byok*.{ts,tsx}`, `tests/agentic-e2e/` | [`docs/modules/assistant.md`](docs/modules/assistant.md) |
| `apps/desktop/src-tauri/` (rest), `crates/keystave-renderer/`, `workbench/tray/`, `scripts/{check-version,build-updater-manifest}.py` | [`docs/arch/system-and-host.md`](docs/arch/system-and-host.md) (command tables: [`ipc-and-mcp-contracts.md`](docs/standards/ipc-and-mcp-contracts.md)) |
| `src/sdf/nodeForms.ts`, `workbench/canvas/{edgeStyling,edgeBundling,edgeBundleBadges,captionDecorations3d,canvasLegendModel}.ts`, `workbench/hudRoot.tsx`, `workbench/hudRoot.test.tsx`, `workbench/islandGuards.test.tsx`, `workbench/ui/`, `workbench/core/{hudStore.ts,hudStore.test.tsx,dialogStore.ts,pluginModalStore.ts,islands.ts}`, `src/styles/react-islands.css` | [`docs/standards/frontend-and-canvas.md`](docs/standards/frontend-and-canvas.md) |
| `workbench/canvas/`, `workbench/canvasView/`, `workbench/layout/`, `workbench/toolbar/` (except `customSelect.ts`), `workbench/settings/theme*.ts`, `src/{sdf,sdfStudioRenderer.ts,cameraRig3d.ts,meshes3d.ts,canvasStyleTypes.ts}`, `scripts/gen-stress-project.py` | [`docs/modules/canvas-engine.md`](docs/modules/canvas-engine.md) |
| `src/plugins/`, `src/pluginSystem.ts`, `workbench/pluginHostBootstrap.ts`, `workbench/settings/pluginManager.ts` | [`docs/modules/plugin-kernel.md`](docs/modules/plugin-kernel.md) |
| `workbench/dock/`, `src/diffAndWhatIf.ts` | [`docs/modules/timeline-and-what-if.md`](docs/modules/timeline-and-what-if.md) |
| `src/styles/`, `src/components/ui/`, `src/components/icon.tsx`, `src/shadcnPrimitives.ts`, `src/icons.ts`, `src/lib/menuHoverPill.ts`, `workbench/toolbar/customSelect.ts` | [`DESIGN.md`](DESIGN.md) |
| everything else in `apps/desktop/src/` (`src/lib/`, `workbench/{core,sidebar,drawer,editor,overview,project,settings}/`, `codemirrorKeystavePlugin.ts`, `frontmatterParser.ts`, `workspaceSync.ts`, `globalInput.ts`, `language.ts`) and `apps/desktop/index.html` | [`docs/modules/workbench-and-editor.md`](docs/modules/workbench-and-editor.md) |

| Task without a single path | Doc |
| :--- | :--- |
| A bug that looks familiar (jitter, clipping, build order, path mismatch, dates) | [`docs/lessons/pitfalls.md`](docs/lessons/pitfalls.md) |
| Known platform quirks, unguarded invariants & steady-state boundaries | [`docs/lessons/watchlist.md`](docs/lessons/watchlist.md) |
| Visual tokens, typography, components, motion (easing, what to animate), brand assets (`assets/brand/`) | [`DESIGN.md`](DESIGN.md) |
| Fixture and stress projects | [`tests/datasets/README.md`](tests/datasets/README.md), [`canvas-engine.md`](docs/modules/canvas-engine.md) |

Local working plans under `docs/plans/` are gitignored and never committed; finished plans and historical records live in git history, not routed specs.

---

## 3. Workflow

1. **Docs move with the code.**
   - Update the doc that owns the paths or contract you changed, in the same commit. Keep `docs/` converged across `arch/`, `standards/`, `modules/`, and `lessons/` (avoid duplicating code directory listings or protocol tables).
   - One fact lives in one place: elsewhere, link it. Docs state the current behavior; history belongs in git.
   - A recurring bug gets the next `PIT-NN` entry in [`docs/lessons/pitfalls.md`](docs/lessons/pitfalls.md) with its guard test; unguarded constraints and cross-platform watchpoints go in [`docs/lessons/watchlist.md`](docs/lessons/watchlist.md).
   - `python3 scripts/check-docs.py` must pass: links and heading anchors, file paths (including `assets/`), identifiers written in backticks, router coverage, the lists the code defines (MCP tools, IPC commands, modes, themes; full lists only in their owner doc), and the size budget (40KB per doc, 800 characters per line). A rule about code that does not exist yet is marked "(planned)".
2. **Commit when the gates pass**, without waiting to be asked: inspect `git status` and `git diff --stat`, stage only task-relevant sources, tests and docs (never temporary files, `docs/plans/`, or secrets), use Conventional Commits (`feat(<scope>):`, `fix(<scope>):`, `docs(<scope>):`, `refactor(<scope>):`), and split orthogonal changes into separate commits.

---

## 4. Verification Gates

```bash
python3 scripts/check-docs.py
python3 scripts/check-version.py
python3 scripts/build-updater-manifest.py --self-test
python3 scripts/seed-mock-data.py --verify-manifest

# Frontend (build first if apps/desktop/src/ or index.html changed)
pnpm --filter @keystave/desktop run build
pnpm --filter @keystave/desktop typecheck
pnpm --filter @keystave/desktop test

# Rust workspace (T0) & deterministic full-stack Agentic E2E (T1)
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build -p keystave-desktop-tauri --example agent_ipc_stdio
pnpm --filter @keystave/desktop run test:agentic

# Agent-orchestrated blind evaluation (T3; zero config — run by the coding agent via subagents)
pnpm eval:agent -- prepare --surface builtin
```

| Gate | Entry file | Holds |
| :--- | :--- | :--- |
| **Docs & Release Hygiene** | [`scripts/check-docs.py`](scripts/check-docs.py), [`scripts/check-version.py`](scripts/check-version.py), [`scripts/build-updater-manifest.py`](scripts/build-updater-manifest.py) | §3.1; single-source SemVer in root `Cargo.toml` (versionless JSON manifests); updater manifest builder self-test |
| **Datasets Corpus** | [`datasets_corpus.rs`](crates/keystave-core/tests/datasets_corpus.rs) | Every fixture in `tests/datasets/manifest.json`: lossless round-trip, `keystave rebuild` determinism, bi-temporal slice, cross-case `stale` cascade & undo |
| **M1 Storage & Recall** | [`m1_acceptance.rs`](crates/keystave-core/tests/m1_acceptance.rs) | Byte-exact `.md` round-trip after `upsert` + `undo`; single-file sync `<5ms`; 1,000-node recall `<3ms`; deterministic `keystave rebuild` |
| **MCP E2E (T0)** | [`mcp_e2e.rs`](crates/ks/tests/mcp_e2e.rs), [`agentic_mcp_e2e.rs`](crates/ks/tests/agentic_mcp_e2e.rs) | `keystave mcp` over stdio (and `POST /api/mcp` in `mcp_http.rs`) for every tool, multi-turn discovery, `confirm_writes` elicitation & cross-project recall |
| **Agentic E2E (T1)** | [`deterministic.test.ts`](tests/agentic-e2e/deterministic.test.ts) | Deterministic full-stack `KeystavePiAgentRuntime` + `agent_ipc_stdio` over local mock OpenAI/Anthropic SSE (CI & local; zero network or credentials) |
| **Agentic Blind Eval (T3)** | [`t3Runner.ts`](tests/agentic-e2e/t3Runner.ts) | Zero-config `prepare` → blind subagent `tool` calls → deterministic `grade` over real `builtin` or `mcp` prompt/tool surfaces (never in CI) |
| **M2 Bi-Temporal & Modes** | [`m2_acceptance.rs`](crates/keystave-core/tests/m2_acceptance.rs) | Non-destructive `falsified` and downstream `stale`; `as_of_time` accuracy; 500-node layout `<3ms` |
| **M3 Workbench** | [`m3_acceptance.rs`](crates/keystave-renderer/tests/m3_acceptance.rs) | 300 nodes + 500 edges host scene step `<8.3ms`; live growth `<100ms`; theme switch `<16ms`; no GPU crate, starts without a GPU (gate 4). Does not measure the webview canvas |
| **Desktop & HUD** | [`lib.rs`](apps/desktop/src-tauri/src/lib.rs) tests, [`workbench.test.ts`](apps/desktop/src/workbench.test.ts), [`reactHouseRules.test.ts`](apps/desktop/src/reactHouseRules.test.ts), `src/**/*.test.tsx` (Vitest) | IPC coverage, HUD DOM invariants against `index.html`, React house rules, component markup |
| **Canvas Performance** | [`canvasPerf.test.ts`](apps/desktop/src/workbench/canvas/canvasPerf.test.ts) | The performance rules in [`canvas-engine.md`](docs/modules/canvas-engine.md); measured `stress-10k` at 60fps |

### E2E Tiers (`T0`–`T3`)

| Tier | Scope | Command | When to run |
| :--- | :--- | :--- | :--- |
| **T0** | Headless Rust core, CLI & MCP E2E (`datasets_corpus.rs`, `m1_acceptance.rs`, `m2_acceptance.rs`, `m3_acceptance.rs`, `mcp_e2e.rs`, `agentic_mcp_e2e.rs`) | `cargo test --workspace` | Every backend change, commit & CI |
| **T1** | Deterministic full-stack TS↔Rust Agentic E2E ([`deterministic.test.ts`](tests/agentic-e2e/deterministic.test.ts) + [`harness.ts`](tests/agentic-e2e/harness.ts), local mock SSE) | `pnpm test:agentic` | Every agent/tool/IPC change, PR & CI |
| **T2** | Real desktop window smoke (WebGL2/SDF canvas, real WebView `ipc://` & `byok_proxy_stream`, tray, shortcuts, packaged app) | Manual smoke (`pnpm dev` / `pnpm tauri:build`) | Canvas/shell changes & pre-release (local manual) |
| **T3** | Agent-orchestrated blind behavioral eval ([`t3Runner.ts`](tests/agentic-e2e/t3Runner.ts), `builtin` & `mcp` surfaces) | `pnpm eval:agent` (`prepare` → blind subagents → `grade`) | System-prompt / tool-schema changes & pre-release (agent-run locally, never CI) |

When asked to run **T3**, the active coding agent runs it directly without asking for any external API keys or project config:
1. Run `pnpm eval:agent -- prepare --surface builtin` (or `--surface mcp`) to create isolated temporary vaults and export each scenario's blind brief JSON (real live system prompt / MCP instructions, tool schemas, and user task).
2. Spawn an isolated blind subagent per scenario with **only** that scenario's blind brief JSON and `toolCommand` (forbidding it from reading repo source, tests, or vault files on disk); let it complete the task purely via `tool` calls and return its final assistant reply.
3. Save each final reply with `pnpm eval:agent -- record-reply --run <runDir> --scenario <id> --reply ...`, then run `pnpm eval:agent -- grade --run <runDir>` to verify all deterministic invariants and clean up `<runDir>`.

### Mock data

Fixture projects are never compiled into the app or seeded on startup (what `Vault::init` writes: [storage-and-bitemporal.md §1](docs/arch/storage-and-bitemporal.md)). To try the workbench on realistic data:

```bash
cargo run -p ks -- init ./demo-vault                # once, if the vault is still empty
python3 scripts/seed-mock-data.py --vault ./demo-vault
python3 scripts/gen-stress-project.py --vault ./demo-vault --preset stress-3k
```

The fixtures and presets are listed in [`tests/datasets/README.md`](tests/datasets/README.md).
