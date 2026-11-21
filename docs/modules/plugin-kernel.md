# Plugin Kernel

Implementation: [`apps/desktop/src/pluginSystem.ts`](../../apps/desktop/src/pluginSystem.ts) (facade) and [`apps/desktop/src/plugins/`](../../apps/desktop/src/plugins).

Plugins are **bundled, trusted, in-process modules** compiled into `workbench-bundle.js`. There is no remote, URL or third-party loading: the CSP (`script-src 'self'`, no `eval`) would block it, and an in-page plugin would share the webview's full IPC access. A future third-party story must run plugins in a sandboxed iframe or worker behind a postMessage RPC with declarative contributions, not in this kernel.

## 1. Modules

| File | Responsibility |
| :--- | :--- |
| `pluginContracts.ts` | SDK types, the 17 slot contracts (`PluginSlotKind` / `PluginSlotTypeMap`), bridges, `CORE_STATIC_TABS`, `DisposableStore`, sanitizers, snapshot checksums |
| `pluginSlotRegistry.ts` | `PluginSlotRegistry`: one `Map` per slot kind (`slots.map(kind)` read-only view, `slots.entries(kind)` snapshot), service registry, fault-isolated `PluginEventBus` |
| `pluginHostKernel.ts` | `KeystavePluginHost`: lifecycle state machine, plugin context factory, memoized evaluation hooks, circuit breaker, shortcuts |
| `pluginPersistenceStore.ts` | Enabled flags (`keystave_plugin_registry_v1 = { enabledMap }`), plugin-scoped KV storage, declarative settings |
| `pluginDomMounter.ts` | Ordered DOM slot mounting (`syncDynamicDomSlots`), dirty-checked panel refresh, plugin modals |
| `vaultGraphIndex.ts` | Snapshot-memoized graph index behind `ctx.vault`, risk engine |
| `riskRadarPlugin.ts` | The official Risk Radar plugin |
| `boardViewPlugin.ts` | The official Read-Only Document Board plugin (`ext.board-view`) |

Core HUD tabs (`docs`, `entities`, `mutations`, `timeline`, `what-if`, `doc`, `agent`) are static DOM in `index.html`, not plugins. `CORE_STATIC_TABS` gives them an `order` so plugin tabs interleave correctly, and no plugin may register those ids (`[Protected Slot ID]`).

## 2. Lifecycle

States: `disabled` → `standby` → `activating` → `active`, plus `error` (activation failed) and `circuit-broken` (runtime faults).

- **install**: `registerBuiltinPlugins(defs)` at boot (synchronous `activate` hooks finish before it returns, so the first HUD render sees their slots) or `registerPlugin(def)`. `trustTier: "builtin"` plugins are always enabled; `official` (default) ones restore their enabled flag from storage.
- **start**: dependencies first. A missing dependency is an `error`; a dependency that is disabled or failed leaves the plugin in `standby`, and it starts automatically once all its dependencies are active. Each attempt owns a `DisposableStore`; an async `activate` is bounded by `activationTimeoutMs` (default `5000ms`), and a late continuation whose store was disposed is ignored (`[Context Disposed]` on any further registration).
- **stop** (synchronous): active dependents first (they drop to `standby`), then the plugin's own `deactivate()` while its subscriptions still exist, then the subscriptions, spotlight ownership, bottom-dock holds (`bottomDockHolds`) and modals. An async `deactivate` is fire-and-forget with a timeout, so a hung hook never blocks disabling.
- **circuit breaker**: faults are counted per plugin and hook kind (`canvas.decorator`, `event.graphChange`, `command`, ...); three in a row in the same hook stop an `official` plugin as `circuit-broken`, and only a success of that same hook resets its count, so healthy hooks cannot mask a broken one; `builtin` plugins keep running with the error surfaced. `reloadPlugin` retries and restarts `standby` dependents.
- Every registered slot must be declared in `manifest.slots` (`[Undeclared Slot]`), and keys are unique across plugins (`[Slot ID Collision]`).

## 3. Extension Slots, Domain Bridges & Registration API

Plugins register capabilities against formal slot contracts via `PluginContext` (all automatically tracked in `ctx.subscriptions` for deterministic ownership-checked teardown) and interact with the workbench through 7 typed domain bridges (`ctx.vault`, `ctx.settings`, `ctx.canvas`, `ctx.editor`, `ctx.agent`, `ctx.ui`, `ctx.storage`):

| Slot Kind | Target Container | Contract & Registration Method |
| :--- | :--- | :--- |
| `sidebar.tab` | `#ks-ribbon` & `#ks-sidebar` | `ctx.registerSidebarTab(ext)`: Registers a dedicated full-height panel (`.sidebar-tab-panel.ks-plugin-sidebar-panel`) with `.sidebar-head.sidebar-section-header`, optional header actions, search/filter bar, and event-delegated ribbon hover-preview / repeat-click collapse parity. |
| `sidebar.headerAction` | `#ks-sidebar [data-tab-panel="<tabId>"]` | `ctx.registerSidebarHeaderAction(ext)`: Mounts custom action buttons in the target sidebar tab header (`ext.targetTabId`, lazily creating `.ks-sidebar-action-group` if absent). |
| `bottomDock.tab` | `#aeon-scrubber-dock` | `ctx.registerBottomDockTab(ext)`: Layer 1 `.aeon-dock-summary-slot` + Layer 2 (`66px`) interactive tool sheet mounted inside `.aeon-dock-layer-content-inner` (preserving single-child `0fr -> 1fr` CSS Grid collapse), with `onOpen` / `onActivate` / `onClose` lifecycle hooks. |
| `rightDrawer.tab` | `#ks-editor-pane` | `ctx.registerRightDrawerTab(ext)`: Full-height body view (`.drawer-view`) with header actions, `onOpen`/`onClose` lifecycle callbacks, and automatic `.drawer-seg-slider` recalculation. |
| `editor.headerAction` | `#ks-editor-pane .drawer-head-actions[data-for="doc"]` | `ctx.registerDocHeaderAction(ext)`: Mounts custom document action buttons in the Markdown editor header (lazily creating `.drawer-head-actions[data-for="doc"]` if absent, passing live unsaved editor buffer content via `getLiveActiveFileContent`, and supporting controlled document mutations via `ctx.editor.replaceActiveFileBody` and `ctx.editor.insertTextAtCursor`). |
| `canvas.cardChip` | 2D / 3D Expanded Inspection Card | `ctx.registerCardActionChip(ext)`: Clickable action chip inside expanded cards (drawn in the `inspect` tier by `drawNodeDetailCardContent`, hit-tested through `WorldPluginChipHitBox`, memoized per snapshot). |
| `canvas.decorator` | Canvas Node Surface | `ctx.registerCanvasDecorator(ext)`: Evaluates node badges and a ring (`evaluateNodeDecorators`, memoized per snapshot), drawn on the 2D card's border and header and on the 3D caption pill ([`canvas-semantics.md`](canvas-semantics.md) §4). |
| `canvas.overlay` | 2D / 3D Canvas Scene Pass | `ctx.registerCanvasOverlay(ext)`: Renders custom background or foreground vector visuals (`under-nodes` / `over-nodes`) with unified `projectPoint(wx, wy, wz)` coordinates across 2D and 3D. |
| `canvas.view` | `#ks-canvas-view-host` & `#view-mode-droplist-plugins` | `ctx.registerCanvasView(ext)`: Replaces the built-in canvas pane with a custom view (`CanvasViewExtension` -> `CanvasViewHandle`: `reveal`, `resize`, `dispose`) receiving `CanvasViewApi` (`vault`, `getState`, `onChange`, `select`, `hover`, `openNode`, `openDocument`, `getTokens`), with protected built-in/preset view ids (`[Protected Slot ID]` / `[Invalid Slot ID]`), per-project restore, and automatic `"builtin"` fallback + `onCanvasViewUnregistered` on stop/circuit-break (`runIsolatedPluginHook`). See [`canvas-views.md`](canvas-views.md). |
| `canvas.layout` | `#layout-droplist-menu`, `#settings-layout-select` & `computeTerritoryNodeOffsets` | `ctx.registerLayoutAlgorithm(ext)`: Registers custom 2D/3D spatial layout algorithms (`evaluateLayoutOffsets`), integrated into `getLayoutDisplayLabel`, `#sidebar-settings-summary-pill`, `#settings-layout-select`, `cycleSpatialLayoutAlgorithm`, deferred boot viewport persistence (`pendingPersistedPluginLayoutAlgo`), and automatic `'dag_layered'` fallback on plugin deactivation. |
| `canvas.style` | 3D canvas style modules ([`canvas-themes.md`](canvas-themes.md) §5) | `ctx.registerCanvasStyle(module)`: adds an SDF shader module (`backdrop3d`, `territory3d`, `sculpture3d`), a `territory_props` painter, or an `edge`, `backdrop2d` or `card` style preset that canvas themes can name in `modules` and tune with module params. Details below the table. |
| `canvas.toolbar` | Canvas Top Toolbar | `ctx.registerCanvasToolbarItem(ext)`: Tool dropdown entries and quick-trigger actions. |
| `overview.kpi` | `#project-overview-drawer .proj-kpi-strip` | `ctx.registerOverviewKpi(ext)`: Evaluates and renders interactive KPI cards inside the Project Panorama drawer (`evaluateOverviewKpis`, keyed by `getRegistryVersion()`). |
| `editor.tokenRule` | CodeMirror 6 Live-Preview | `ctx.registerEditorTokenRule(ext)`: Custom token regex (e.g. `@risk(...)`) dynamically styled as pill widgets (`colorHex` + `refreshDynamicTokensEffect` immediate view dispatch). |
| `agent.slashCommand` | AI Copilot Composer | `ctx.registerSlashCommand(ext)`: Custom slash command (e.g. `/risk`) with auto-complete and `formatPluginAgentMarkdownToHtml` (`#node-id` interactive pills). |
| `agent.tool` | AI Copilot Runtime (`KeystavePiAgentRuntime`) | `ctx.registerAgentTool(ext)`: Custom callable agent tool (e.g. `audit_causal_risk`), dynamically bridged into `@earendil-works/pi-agent-core` (`setDynamicPluginTools`), auto-discovered in `/` autocomplete (`buildSlashPopoverItems`), and invocable via natural language, `/tool <name>`, or `/<name>`. |
| `command` | Global Shortcuts & `/cmd <id>` | `ctx.registerCommand(ext)`: Registers global workbench commands (`executeCommand`, `matchAndExecuteShortcut` keyboard binding with macOS `Option`/`Alt` `ev.code` normalization and error isolation, and `/cmd <id>` in Copilot). |

`canvas.style` details: a shader module is a GLSL chunk plus its params, and a backdrop may bring a `palette` of up to 10 colors its chunk reads as `KS_PAL(i)`; style presets are range-checked against `PRESET_STYLE_FIELDS`. The kernel records the slot entry (key `<slot>:<id>`) and hands the module to the host through `PluginHostEnvironment.registerCanvasStyle`; a rejected module undoes the entry and fails activation. The renderer regenerates its shaders on the next frame and falls back to the built-in modules if a chunk does not compile; deactivation uninstalls the module.

- **`UiPrimitiveFactory` Bottom-Dock Control (`ctx.ui`)**: Beyond `activateBottomDockTab(tabId, expandLayer2)`, plugins query and control `#aeon-scrubber-dock` through `getBottomDockState()`, `setBottomDockOpen(open, { tabId, pin })`, and `holdBottomDockOpen({ tabId, open, pin, closeOnDispose, lockOutsideClick }): Disposable` ([`timeline-and-what-if.md` §2.2](timeline-and-what-if.md)). Hold tokens are ref-counted per plugin (`hasBottomDockHold`, `getBottomDockHoldPluginIds`), suppress passive hover-leave auto-close (`lockOutsideClick` optionally blocks outside clicks too), and release on dispose, dock close (`onClose`) or plugin stop.
- **`VaultBridge` (`ctx.vault`, `vaultGraphIndex.ts`)**: Provides $O(1)$ pre-indexed domain graph and file queries (`getOrBuildVaultGraphIndex`: `getNode`, `getNodes(filter)`, `getEdges(nodeId)`, `getUpstreamIds(nodeId)`, `getDownstreamIds(nodeId)`, `getNodeDegree(nodeId)`, `searchNodes(query)`, `listFiles(kind)`, `getRiskAssessment(nodeId)`) so plugins never need to manually normalize `#node-id` prefixes or traverse raw `snap.scene.edges`.
- **Inter-Plugin Dependencies & Typed Service Registry (`manifest.dependencies`, `ctx.registerService`, `ctx.getService`)**: Plugins declare upstream plugin IDs in `manifest.dependencies` and expose/consume typed services. Starting a plugin starts its dependencies first, so registration order does not matter.
- **Declarative `settingsSchema` & `PluginSettingsBridge` (`ctx.settings`, `resetPluginSettings`)**: Plugins declare typed configuration fields (`boolean`, `number` with `min`/`max`/`step` clamping, `select`, `string`) in `manifest.settingsSchema`. The host automatically persists values in `ctx.storage`, supports 1-click schema default restoration (`ctx.settings.reset()` / `host.resetPluginSettings(pluginId)`), triggers reactive `ctx.settings.onChange` callbacks, invalidates decorator/risk memo caches (`clearRiskAssessmentMemoCache`), and renders interactive settings controls directly inside each plugin's card in `#settings-plugins-section`.

## 4. Performance

- **Snapshot memoization**: `computeSnapshotStructuralHash` (FNV-1a over nodes, edges and vault files) keys the decorator / card-chip caches, so the 120fps canvas loop hits the cache until the graph actually changes. The hash walks the whole scene, so render loops validate it once per pass with `createNodeDecoratorResolver()` and look nodes up through the returned function instead of calling `evaluateNodeDecorators` per node ([PIT-27](../engineering/pitfalls-playbook.md)).
- **Mounting vs. refresh**: `syncDynamicDomSlots()` mounts containers in `order`; `refreshActiveDynamicPanels()` re-renders only visible panels whose render signature changed, running any cleanup a previous render returned.
- **Spotlight ownership**: the host tracks which plugin owns the canvas spotlight so one plugin clearing it never wipes another's.

## 5. Bundled Plugins

**`ext.risk-radar`**:
- Evaluates cascade blast radius, ungrounded hypothesis risk, and falsified dependency exposure.
- **Left Sidebar (`risk-radar`)**: Renders structured Editorial Obsidian `.entity-chip.entity-card.ks-plugin-list-card` cards with tab header icon + item count badge, active-state header filter button (`headerActions[].active`), status dot, semantic `RISK <score>` pill (`data-tone`), and diagnostic reason + blast radius + citation subtitle.
- **Right Drawer (`risk-radar` / "Risk Audit")**: Provides interactive KPI filter buttons (`all` / `critical` / `warning`) and **in-place inline accordion expansion** inside each `.ks-plugin-rank-item` (`data-expanded-audit-for`) displaying full node content, diagnostic reasons, downstream blast chips (`[data-audit-downstream-jump]`), and 1-click actions (Spotlight Blast, Jump to Doc, Ask AI Copilot).
- **Bottom Dock (`risk-radar` / "Risk Spotlight") & Canvas Integration** (no canvas toolbar button: the dock tab and `ext.risk-radar.toggle-spotlight` / `Alt+Shift+R` are the entry points): Filter pills with match count badges (`all`, `stale`, `falsified`, `unverified`, `hubs`) plus a shortcut to the audit drawer; activating a non-`all` filter holds Layer 2 open via `ctx.ui.holdBottomDockOpen()` until reset or tab close. Switching filters invalidates decorator caches, updates canvas badges (`STALE · N`, `FALSIFIED · N`, `NO @SRC · N`, `HUB · NE`; [`canvas-semantics.md`](canvas-semantics.md) §4), and dims non-spotlight nodes (`0.18–0.20` alpha + `0.86` emphasis boost).
- Also provides `overview.kpi` health score card, `editor.headerAction` & `sidebar.headerAction` quick triggers, `RISK` action chip on expanded canvas cards, `@risk(...)` editor syntax token, `/risk` slash command, and `audit_causal_risk` agent tool.

**`ext.board-view`** ([`boardViewPlugin.ts`](../../apps/desktop/src/plugins/boardViewPlugin.ts), [`board-view.css`](../../apps/desktop/src/styles/board-view.css)):
- Registers the read-only Document Board view (`createBoardViewExtensionPlugin`) in `canvas.view`, grouping populated `case` and `principle` documents into columns (`cases` first, then `principles` in `vault_files` order, omitting empty or `source` documents) with cards ordered by ascending Markdown `line_number`.
- Links directly to workbench state and tokens (`COGNITIVE_LAYER_COLORS`, `getNodeStatusAtCurrentTime`, `branch_palette`, `evaluateDocScope`, `createNodeDecoratorResolver`, `pluginSpotlightSet`, `highlightedEntity`, bi-temporal as-of slice, and `what-if/` branches) and opens documents or nodes in the right drawer via `openDocument` and `openNode`.
- Constructs all DOM via `textContent` (no raw HTML injection), pools detached column/card DOM nodes, and windows both axes (`computeBoardVisibleColumnRange`, `computeBoardVisibleCardRange`) to stay `<16ms` per interaction on `stress-10k` (120 columns, 10,000 nodes).

## 6. Settings Pane

`#settings-plugins-section` lists installed plugins with tier badge, declared slots, dependencies, an enable toggle (locked for `builtin`), a retry button for `error` / `circuit-broken`, and inline controls for `settingsSchema`. Editorial Obsidian styling applies: no left-border indicators, 4-sided `1px` borders, `4.5px–5px` status dots.
