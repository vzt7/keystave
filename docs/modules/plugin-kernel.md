# In-Process Plugin Kernel

- **Owns**: [`apps/desktop/src/pluginSystem.ts`](../../apps/desktop/src/pluginSystem.ts), [`apps/desktop/src/plugins/`](../../apps/desktop/src/plugins), [`apps/desktop/src/workbench/pluginHostBootstrap.ts`](../../apps/desktop/src/workbench/pluginHostBootstrap.ts), [`apps/desktop/src/workbench/settings/pluginManager.ts`](../../apps/desktop/src/workbench/settings/pluginManager.ts)
- **Tests**: [`pluginSystem.test.ts`](../../apps/desktop/src/pluginSystem.test.ts), [`boardViewPlugin.test.ts`](../../apps/desktop/src/plugins/boardViewPlugin.test.ts), [`pluginAgentBridge.test.tsx`](../../apps/desktop/src/plugins/pluginAgentBridge.test.tsx), [`PluginSlot.test.tsx`](../../apps/desktop/src/workbench/ui/PluginSlot.test.tsx), [`PluginModalHost.test.tsx`](../../apps/desktop/src/workbench/ui/PluginModalHost.test.tsx)
- **Related**: canvas visual marks & view host: [`frontend-and-canvas.md` §3.4](../standards/frontend-and-canvas.md#34-plugin-marks--view-token-parity), [`canvas-engine.md` §4](canvas-engine.md#4-camera-reveal-dispatcher--canvasview-host); bottom-dock holds: [`timeline-and-what-if.md` §2](timeline-and-what-if.md#2-two-layer-bottom-dock-lifecycle); assistant dynamic tools: [`assistant.md` §3](assistant.md#3-tool-catalog--permission-gate)

Plugins are **bundled, trusted, in-process modules** compiled into `workbench-bundle.js` (`pluginContracts.ts`, `pluginSlotRegistry.ts`, `pluginHostKernel.ts`, `pluginPersistenceStore.ts`, `pluginDomMounter.ts`, `vaultGraphIndex.ts`). Remote URL or dynamic user-code loading is forbidden by CSP and webview IPC isolation ([`watchlist.md` §4](../lessons/watchlist.md#4-open-design-boundaries)). Core HUD tabs (`CORE_STATIC_TABS`: `docs`, `entities`, `mutations`, `timeline`, `what-if`, `agent`, `doc`) are protected against plugin override (`[Protected Slot ID]`).

---

## 1. Lifecycle, Dependency DAG & Circuit Breaker

States: `disabled` → `dormant` / `standby` → `activating` → `active`, plus `error` and `circuit-broken`.

- **Install & topological start**: `registerBuiltinPlugins(defs)` activates eager plugins (omitted `activationEvents`, `*`, or `onStartup`) synchronously at boot so initial HUD renders include plugin slots (`trustTier: "builtin"` stays locked on; `"official"` restores persisted enablement). Upstream `manifest.dependencies` start first; missing dependencies mark `error`, while inactive dependencies park dependents in `standby` until satisfied (with typed services via `ctx.registerService` / `ctx.getService`). Async `activate` is bounded by `activationTimeoutMs` (`5000ms`), and late continuations on disposed contexts are quarantined (`[Context Disposed]`).
- **On-demand `activationEvents`**: Plugins declaring scoped `activationEvents` (`onCommand`, `onSlashCommand`, `onTool`, `onCanvasView`, `onSidebarTab`, `onBottomDockTab`, `onRightDrawerTab`, `onLint`, `onImport`, `onExport`) start in `dormant` and activate lazily on `triggerActivationEvent` or matching slot execution (also waking any `dormant` dependencies along the chain).
- **Deterministic stop**: Deactivates active dependents first (`standby`), runs `deactivate()` (bounded by timeout so hung hooks never block), then disposes `DisposableStore` subscriptions, spotlight ownership, `bottomDockHolds`, and modals.
- **Per-hook circuit breaker**: Faults are counted per plugin and hook kind. Three consecutive failures on the same hook trip an `official` plugin into `circuit-broken` (only a success of that exact hook resets its counter); `reloadPlugin` retries and cascades reactivation to `standby` dependents. Every registration must be declared in `manifest.slots` (`[Undeclared Slot]`) with globally unique slot IDs (`[Slot ID Collision]`).

---

## 2. 19 Extension Slots & 7 Domain Bridges

Plugins register disposables on `PluginContext` across 7 bridges (`ctx.vault`, `ctx.settings`, `ctx.canvas`, `ctx.editor`, `ctx.agent`, `ctx.ui`, `ctx.storage`):

| Slot Kind | Target Surface & Registration Method |
| :--- | :--- |
| `sidebar.tab` / `sidebar.headerAction` | `#ks-ribbon` + `#ks-sidebar` (`registerSidebarTab`) and `[data-tab-panel]` action group (`registerSidebarHeaderAction`). |
| `bottomDock.tab` | `#aeon-scrubber-dock` Layer 1 summary + Layer 2 66px sheet (`registerBottomDockTab`), paired with ref-counted `ctx.ui.holdBottomDockOpen` (`hasBottomDockHold`, `getBottomDockHoldPluginIds`). |
| `rightDrawer.tab` / `editor.headerAction` | `#ks-editor-pane` body view (`registerRightDrawerTab`, returning an optional teardown function) and `.drawer-head-actions[data-for="doc"]` (`registerDocHeaderAction`, live buffer `getLiveActiveFileContent` + controlled `replaceActiveFileBody` / `insertTextAtCursor` guarded by `isActiveDocumentPluginWritable` strictly for `sources/*` when not `read_only_newer_format`). |
| `canvas.cardChip` / `canvas.decorator` | `inspect`-tier detail card action chips (`registerCardActionChip`) and memoized node rings/badges (`registerCanvasDecorator` → `createNodeDecoratorResolver`, [PIT-27](../lessons/pitfalls.md)). |
| `canvas.view` / `canvas.layout` | Full-pane replacement views (`registerCanvasView` on `#ks-canvas-view-host`) and custom 2D/3D layout solvers (`registerLayoutAlgorithm`, synced with `#settings-layout-select` and `'dag_layered'` fallback). |
| `canvas.style` / `canvas.toolbar` | Custom SDF shader chunks (`KS_FN` + `KS_PAL(i)`), `territory_props` painters, or `edge`/`backdrop2d`/`card` presets (`registerCanvasStyle`), and toolbar items (`registerCanvasToolbarItem`). |
| `overview.kpi` / `editor.tokenRule` | `#project-overview-drawer` KPI cards (`registerOverviewKpi`) and CM6 live-preview regex pills (`registerEditorTokenRule` + `refreshDynamicTokensEffect`). |
| `agent.slashCommand` / `agent.tool` / `command` | Agent `/` commands (`registerSlashCommand`), `KeystavePiAgentRuntime` callable tools (`registerAgentTool` with optional `parameters` JSON Schema and explicit `risk` defaulting to `write`), and global shortcuts / `/cmd <id>` (`registerCommand`, macOS `Option`/`Alt` `ev.code`-normalized). |
| `lint.rule` / `source.importer` / `vault.exporter` | Snapshot-memoized lint diagnostics (`registerLintRule` → `evaluateLintRules`), structured source ingestion (`registerSourceImporter` → `runSourceImporter` via `createSourceFile`), and report/dataset exporters (`registerVaultExporter` → `runVaultExporter`, exposed in `#ks-open-target-portal` via `<OpenTargetMenuIsland>`). |

- **`VaultBridge` (`ctx.vault`, `vaultGraphIndex.ts`)**: $O(1)$ pre-indexed active-branch graph queries (`getOrBuildVaultGraphIndex`) with positive-edge causal direction (`depends_on` treats `target_id` as upstream of `source_id`, negative `falsifies`/`supersedes` edges excluded from propagation), lazy memoized `getDownstreamIds`, and $O(1)$ revision-anchored `computeSnapshotCacheSignature` (falling back to `computeSnapshotStructuralHash` FNV-1a only when `revisions` is absent) so 60/120fps render passes never re-walk raw scene arrays.
- **UI & modal surface (`ctx.ui`)**: `ui.openModal` closes open host popups (`closeHostPopups`) and renders into Base UI `<Dialog>` via `<PluginModalHost>` + `pluginModalStore` (`sanitizePluginHtmlFragment` strips dangerous tags/handlers/`srcdoc`/URIs via regex + `<template>` DOM walk; fallback DOM modals remain available for headless tests).
- **`PluginSettingsBridge` (`ctx.settings`) & `#settings-plugins-section`**: Declarative `manifest.settingsSchema` (`boolean`, clamped `number`, `select`, `string`) supports global defaults (`~/.keystave/plugins.json`) plus optional per-project overrides (`.keystave/plugin-state.json` via `{ scope: "global" | "project" }`, `hasProjectOverride`, `plugin_state_load` / `plugin_state_save`, with one-time `localStorage` migration in `hydratePersistenceFromHost`), notifies `onChange` listeners before host slot refresh so plugins invalidate their own caches, and renders inline controls in Settings › Plugins.

---

## 3. Bundled Official Plugins

- **`ext.risk-radar` (`riskRadarPlugin.ts`)**: Owns `evaluateSceneRiskAssessments` / `clearRiskAssessmentMemoCache` (invalidated via `ctx.settings.onChange`) and exposes `RISK_RADAR_SERVICE_ID` (`RiskRadarService`) via `ctx.registerService`.
  - Scans blast radius, ungrounded hypotheses, and falsified dependencies across `sidebar.tab`, `rightDrawer.tab` (inline accordion audit cards synced via mounted container ref), `bottomDock.tab` (filter spotlight holding Layer 2 open; shortcut `Alt+Shift+R`), `overview.kpi`, `editor.headerAction`, `sidebar.headerAction`, `canvas.decorator`, `canvas.cardChip`, `@risk(...)` `editor.tokenRule`, `/risk`, `audit_causal_risk` `agent.tool` (`risk: "view"` with schema), `ext.risk-radar.lint` (`lint.rule`), and `ext.risk-radar.audit-markdown` (`vault.exporter`).
- **`ext.board-view` (`boardViewPlugin.ts`, `board-view.css`)**: Registers the read-only Document Board in `canvas.view`, rendering populated `case` and `principle` columns ordered by Markdown `line_number` via pooled `textContent` DOM (with `.ks-board-chip` built-in entity avatars from `CanvasViewApi.getEntityAvatarDataUri`, refreshed in place on `entityAvatarVersion` changes) and dual-axis windowing (`computeBoardVisibleColumnRange`, `computeBoardVisibleCardRange`, `<16ms` on `stress-10k`).
