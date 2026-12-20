# In-Process Plugin Kernel

- **Entry points**: [`apps/desktop/src/pluginSystem.ts`](../../apps/desktop/src/pluginSystem.ts), `apps/desktop/src/plugins/`, [`apps/desktop/src/workbench/pluginHostBootstrap.ts`](../../apps/desktop/src/workbench/pluginHostBootstrap.ts), [`apps/desktop/src/workbench/settings/pluginManager.ts`](../../apps/desktop/src/workbench/settings/pluginManager.ts)
- **Tests**: [`pluginSystem.test.ts`](../../apps/desktop/src/pluginSystem.test.ts), [`boardViewPlugin.test.ts`](../../apps/desktop/src/plugins/boardViewPlugin.test.ts), [`pluginAgentBridge.test.tsx`](../../apps/desktop/src/plugins/pluginAgentBridge.test.tsx), [`PluginSlot.test.tsx`](../../apps/desktop/src/workbench/ui/PluginSlot.test.tsx), [`PluginModalHost.test.tsx`](../../apps/desktop/src/workbench/ui/PluginModalHost.test.tsx)
- **Related**: canvas visual marks & view host: [`frontend-and-canvas.md` §3.4](../standards/frontend-and-canvas.md#34-plugin-marks--view-token-parity), [`canvas-engine.md` §4](canvas-engine.md#4-camera-reveal-dispatcher--canvasview-host); bottom-dock holds: [`timeline-and-what-if.md` §2](timeline-and-what-if.md#2-two-layer-bottom-dock-lifecycle); assistant dynamic tools: [`assistant.md` §3](assistant.md#3-tool-catalog--permission-gate)

Plugins are **bundled, trusted, in-process modules** compiled into `workbench-bundle.js`. Loading plugin code from URLs or user input is forbidden by CSP and webview IPC isolation ([`watchlist.md` §4](../lessons/watchlist.md#4-open-design-boundaries)). Core HUD tabs (`docs`, `entities`, `mutations`, `timeline`, `what-if`, `agent`, `doc`) are protected against plugin override.

---

## 1. Lifecycle, Dependency DAG & Circuit Breaker

States: `disabled` → `dormant` / `standby` → `activating` → `active`, plus `error` and `circuit-broken`.

- **Install & topological activation**: Eager plugins (`*`, `onStartup`, or omitted `activationEvents`) activate synchronously at boot so initial HUD renders include plugin slots (`trustTier: "builtin"` stays locked on; `"official"` restores persisted enablement). Upstream `manifest.dependencies` start first and may expose typed services (`registerService` / `getService`); missing dependencies enter `error`, while inactive dependencies park dependents in `standby`. Async activation is timeout-bounded and late continuations on disposed contexts are quarantined.
- **Lazy `activationEvents`**: Scoped triggers (`onCommand`, `onSlashCommand`, `onTool`, `onCanvasView`, `onSidebarTab`, `onBottomDockTab`, `onRightDrawerTab`, `onLint`, `onRecall`, `onImport`, `onExport`) start plugins in `dormant` and wake them (plus any dormant dependencies) on first invocation.
- **Deterministic teardown**: Deactivates active dependents first (`standby`), runs timeout-bounded `deactivate()`, then disposes all subscriptions, spotlight ownership, bottom-dock holds, and modals.
- **Slot guards & per-hook circuit breaker**: Registrations must be declared in `manifest.slots` with globally unique IDs. Three consecutive faults on the same hook trip an `official` plugin into `circuit-broken` (reset only on a subsequent success of that hook); `reloadPlugin` retries and reactivates `standby` dependents.

---

## 2. 19 Extension Slots & 7 Domain Bridges

Plugins register disposables on `PluginContext` across 7 bridges (`ctx.vault`, `ctx.settings`, `ctx.canvas`, `ctx.editor`, `ctx.agent`, `ctx.ui`, `ctx.storage`):

| Surface | Slot Kinds |
| :--- | :--- |
| **Sidebar** | `sidebar.tab`, `sidebar.headerAction` |
| **Bottom Dock & Drawer** | `bottomDock.tab` (with ref-counted `holdBottomDockOpen`), `rightDrawer.tab`, `editor.headerAction` (writes restricted to writable `sources/*`) |
| **Canvas** | `canvas.cardChip`, `canvas.decorator` (memoized per pass, [PIT-27](../lessons/pitfalls.md)), `canvas.view`, `canvas.layout`, `canvas.style`, `canvas.toolbar` |
| **Editor & Assistant** | `editor.tokenRule`, `agent.slashCommand`, `agent.tool` (risk defaults to `write`; cannot shadow built-in tools), `command` |
| **Vault Pipelines** | `lint.rule`, `source.importer`, `vault.exporter`, `recall.seedProvider` (fail-open external/semantic seed providers fused via RRF into `keystave_recall`) |

- **Source import.** The kernel captures the [write origin](../standards/ipc-and-mcp-contracts.md#project-write-isolation) before activation and checks it before each draft. The host `createSourceFile` bridge returns false on a rejected write, including [creation conflicts](../standards/ipc-and-mcp-contracts.md). Only successful drafts contribute to `writtenCount`.
- **Indexed graph bridge (`vaultGraphIndex.ts`)**: Provides $O(1)$ revision-anchored active-branch graph queries and memoized positive-edge downstream traversal (`depends_on` inverted; negative edges excluded) so render passes never re-walk raw scene arrays.
- **Sanitized UI modals (`ctx.ui`)**: `ui.openModal` closes host popups and mounts into Base UI `<Dialog>` via `<PluginModalHost>` after sanitizing HTML fragments (stripping scripts, handlers, `srcdoc`, and dangerous URIs).
- **Scoped persistence (`ctx.settings`, `pluginPersistenceStore.ts`)**: Declarative `manifest.settingsSchema` persists global defaults in `~/.keystave/plugins.json` and optional per-project overrides in `.keystave/plugin-state.json` via `plugin_state_load` / `plugin_state_save`, notifying `onChange` listeners before refreshing host slots. Queued project saves carry the canonical directory of the loaded project state.

---

## 3. Bundled Official Plugins

- **`ext.risk-radar` (`riskRadarPlugin.ts`)**: Exposes `RiskRadarService` and audits blast radius, ungrounded hypotheses, and falsified dependencies across right-drawer audit & bottom-dock spotlight panels (auto-widening `file → project` scope when spotlighting cross-doc risks). Bottom-dock filters use a 52px control well with 44px click targets, each semantic state carried by a single color on its icon, and borderless numeric counts. Canvas decorators & card chips, editor token pills, assistant `/risk` & `audit_causal_risk` tool, lint rules, and Markdown export remain available.
- A board drop requires the same project, directory and branch as the initial pointer press.
- **`ext.board-view` (`boardViewPlugin.ts`, `boardViewModel.ts`)**: Registers the multi-axis Causal Board in `canvas.view` (`flow` default using active mode schema labels, `triage`, `document`, and `maturity`) with sliding-pill command tabs & directional view transitions, quick filters, live search, sort, density, 5+ column jump rail, causal spotlight (`upstream`/`downstream`/`falsifies`), Hover Peek & Floating Inspector integration, interactive `@entity`/`@source`/`+`/revalidation/multi-select actions, pointer-based DnD (6-dot grips, inline column drop banners, floating drag guide on active `main` non-principle cards without HTML5 `draggable`), and dual-axis DOM windowing (`<16ms` on `stress-10k`).
  - Under `canvasScope === "file"`, the board filters columns, cards, quick-filter tallies, search, and jump rail strictly to the active focused document (without rebuilding `BoardProjectIndex`) and provides a one-click `Show All Docs` empty-state CTA when the focused doc has no cards.
- **`ext.semantic-recall` (`semanticRecallPlugin.ts`, `SemanticRecallPluginControls.tsx`, `crates/keystave-core/src/semantic.rs`)**: Disabled by default (`defaultEnabled: false`), lazy-activated via `onRecall` on the `recall.seedProvider` slot (`3000ms` timeout over Rust's combined `2200ms` recall budget`). Delegates local Ollama (`/api/embed`) or OpenAI-compatible (`/v1/embeddings`, zero redirects) vector embedding and `.keystave/vectors.sqlite` similarity search to the lock-free host path. The index uses L2-normalized `f16`, zero-duplication `what-if/*` deltas, non-destructive `force_rebuild`, and scope pre-filtering by `case_ids`/`tags`/`as_of_time`.
  The graph cache covers nodes from `cases/` and `principles/`. Tier-1 `sources/` notes remain excluded by default. A project-level `indexSources` opt-in adds an independent `.keystave/source-vectors.sqlite` chunk cache with logical paths and one-based inclusive line ranges after a first-use confirmation recorded in host-global plugin state. Source hits are returned separately from graph nodes so enabling the cache does not alter causal traversal. Current chunk hashes are checked before citations are returned, and cross-project citations are globally ranked and capped. Source sync uses a cross-process advisory lock. Vector identity includes the provider, normalized embedding endpoint and model, so changing endpoints cannot reuse vectors from another embedding space.
  - Enforces anti-exfiltration invariants: endpoint/provider/credential fields load strictly from `~/.keystave/plugins.json` (never untrusted project `.keystave/plugin-state.json`), dedicated `embedding_api_key` is origin-bound inside `~/.keystave/secrets.enc` (wiped on origin change), and `reuse_byok_key` requires exact same-origin match plus registered `project_id` lookup; shares the index with external MCP (`stdio` & off-mutex `POST /api/mcp`).
  - [Semantic recall](../../crates/keystave-core/src/semantic.rs) exposes the in-process API. [Internal modules](../../crates/keystave-core/src/semantic/) separate configuration and credentials, embedding requests, document selection, index storage, search and scheduling. The CLI coalesces automatic jobs by project root, runs at most two at a time and waits 30 seconds after a failure before retrying that project.
  - [Index regressions](../../crates/keystave-core/tests/semantic_recall.rs) cover atomic batches and cancellation. [Source index regressions](../../crates/keystave-core/tests/semantic_sources.rs) cover project opt-in, path and line citations, incremental reuse, stale-file invalidation, deletion pruning, cross-project ranking and endpoint identity. A cancelled sync discards an in-flight response and skips stale-row cleanup. Previously committed batches remain readable. A newer project format blocks both inline and bulk index writes.
