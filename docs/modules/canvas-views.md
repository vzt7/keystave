# Canvas Views

- **Owns**: [`workbench/canvasView/`](../../apps/desktop/src/workbench/canvasView) (`workbench/` = `apps/desktop/src/workbench/`, `src/` = `apps/desktop/src/`)
- **Tests**: [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts), [`boardViewPlugin.test.ts`](../../apps/desktop/src/plugins/boardViewPlugin.test.ts), [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), [`pluginSystem.test.ts`](../../apps/desktop/src/pluginSystem.test.ts), [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts), [`piAgentContext.test.ts`](../../apps/desktop/src/piAgentContext.test.ts)
- **Related**: [`canvas.md`](canvas.md) (the built-in view's camera and framing); [`timeline-and-what-if.md`](timeline-and-what-if.md) (timeline camera-follow and what-if focus); [`drawer-and-editor.md`](drawer-and-editor.md) (preview stage mode exit and editor pill / diff jumps); [`assistant.md`](assistant.md) (agent focus, `<keystave_context>`, `set_view` and external-write follow); [`plugin-kernel.md`](plugin-kernel.md) (`canvas.view` slot, circuit breaker and `ctx.canvas`); [`hud-shell.md`](hud-shell.md) (`browserEntry.ts` / `index.ts` public API barrel)

The canvas view subsystem sits between the workbench and whatever view fills the canvas pane. Callers outside `workbench/canvas/` never steer the built-in camera directly: they send a semantic reveal target to `revealOnCanvas` ([`reveal.ts`](../../apps/desktop/src/workbench/canvasView/reveal.ts)), which forwards it to the active `CanvasViewHandle` (`builtinCanvasView` by default). Bundled plugins can replace the built-in canvas pane with a custom view registered in `canvas.view`, managed by [`viewHost.ts`](../../apps/desktop/src/workbench/canvasView/viewHost.ts).

## 1. Rules

1. **One reveal entry point.** Every camera or focus request outside `workbench/canvas/` calls `revealOnCanvas(target, options)`. `getActiveCanvasViewHandle()` returns the active `CanvasViewHandle`; `setActiveCanvasViewHandle(view)` sets it and returns to `builtinCanvasView` when passed `null`. Only `workbench/canvas/` and `workbench/canvasView/` may import `workbench/canvas/cameraFocus.ts`.
   - **Test-barrel exception**: [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts) re-exports the underlying `cameraFocus.ts` functions for [`index.ts`](../../apps/desktop/src/index.ts) and the headless camera tests in [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts). No non-test runtime module may import those re-exports. Both restrictions are enforced by [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts).
2. **Built-in camera side effects stay in the adapter.** Hints that belong only to the built-in camera (`CanvasRevealOptions.motionEnergy`, raising `wb.cameraMotionEnergy`) are passed via `options` and applied inside `builtinCanvasView` ([`builtinView.ts`](../../apps/desktop/src/workbench/canvasView/builtinView.ts)) rather than at `revealOnCanvas` call sites, so an active non-builtin view never mutates built-in camera energy.
3. **Per-project viewport restore stays built-in.** `restoreCanvasViewportForProject(projectId)` calls `restoreOrFitProjectCanvasViewport` directly on the built-in canvas even while another view is active, without calling `reveal` on the active view, so the built-in canvas always resumes where the user left it.
4. **Camera target return value.** `CanvasViewHandle.reveal` returns `CanvasCameraTarget | null` (`{ targetPanX, targetPanY, targetZoom }` when the built-in camera framed bounds, or `null` when nothing matched to frame or when handled by another view). `applyScrubberIndex` in [`timeline.ts`](../../apps/desktop/src/workbench/dock/timeline.ts) checks this return value to decide whether to compute `computeTimelineCameraLeadDelaySec`.
5. **Protected view ids & slugs.** `canvas.view` extension ids must match `/^[a-z0-9][a-z0-9._-]*$/i` (`[Invalid Slot ID]`) and may not reuse `builtin`, `2d`, `2.5d`, `3d`, or any `ViewPresetId` (`2d_workflow`, `3d_iso`, `3d_low`, `3d_west`, `3d_top`, `3d_space_iso`, `3d_space_horizon`, `3d_space_zenith`, rejected with `[Protected Slot ID]`).

## 2. Reveal targets and built-in adapter

`CanvasRevealTarget` ([`pluginContracts.ts`](../../apps/desktop/src/plugins/pluginContracts.ts), re-exported by [`types.ts`](../../apps/desktop/src/workbench/canvasView/types.ts)) defines six target kinds; `builtinCanvasView` maps each to its `cameraFocus.ts` function:

| `kind` | Payload | Built-in `cameraFocus.ts` call |
| :--- | :--- | :--- |
| `node` | `nodeId`, optional `branchId` | `centerCameraOnNode(nodeId, branchId ? { branchId } : undefined)` |
| `territory` | `caseId` | `centerCameraOnTerritory(caseId)` |
| `whatIf` | `focus: WhatIfFocusTarget` (`branch` / `compare-all` / `main`) | `focusWhatIfScenarioOnCanvas(focus)` |
| `entity` | `entity` | `focusEntityThreadOnCanvas(entity)` |
| `timeSlice` | `point: TimelineKeyframePoint \| undefined`, optional `prevDate`, `isPlaybackRestart`, `paceFactor`, `persist` | `focusTimelineSliceOnCanvas(point, options?)` |
| `fit` | optional `resetOrbit` (default `true`) | `resetCameraViewAndFit(resetOrbit ?? true)` |

On the built-in canvas, `cameraFocus.ts` also coordinates three workbench-level side effects, which [`viewHost.ts`](../../apps/desktop/src/workbench/canvasView/viewHost.ts) preserves before forwarding a reveal to any non-builtin view:

- **Exit preview stage mode**: `node`, `territory`, `whatIf` and `entity` calls leave `preview` stage mode via `expandRightDrawer({ exitPreviewToCanvas: true })` so the canvas pane is visible.
- **Widen `file` scope**: `node`, `whatIf`, `entity` and `timeSlice` reveals switch `wb.canvasScope` from `"file"` to `"project"` when a revealed node sits outside the active document.
- **Branch pivot selection**: `whatIf` reveals with `kind: "branch"` select the pivot node (or first branch node) via `setSingleCanvasNodeSelection`.

## 3. Plugin View Host (`canvas.view`)

[`viewHost.ts`](../../apps/desktop/src/workbench/canvasView/viewHost.ts) manages switching between `"builtin"` and plugin views registered via `ctx.registerCanvasView(ext)` (`CanvasViewExtension` in [`pluginContracts.ts`](../../apps/desktop/src/plugins/pluginContracts.ts)):

- **Static DOM & CSS**: `#ks-graph-pane` carries `data-canvas-view` (`"builtin"` by default). `.graph-canvas-wrap` and `#ks-canvas-view-host` are siblings; when a plugin view is active, `.graph-canvas-wrap` is `hidden`, `#ks-canvas-view-host` is visible and hosts the plugin DOM, and `canvas-stage.css` hides built-in camera chrome (`#layout-dropdown-wrap`, `#canvas-zoom-hud`, `#view-mode-angle-badge`). `#view-mode-droplist-plugins` renders registered views as runtime menu rows after the built-in 2D/2.5D/3D presets.
- **Built-in suspension without destruction**: while `wb.activeCanvasViewId !== "builtin"`, `startCanvasFrameLoop` ([`frameLoop.ts`](../../apps/desktop/src/workbench/canvas/frameLoop.ts)) and `prewarmInactiveViewDimension` / `scheduleInactiveViewDimensionPrewarm` ([`dimensionPrewarm.ts`](../../apps/desktop/src/workbench/canvas/dimensionPrewarm.ts)) return early, and `clearRenderedCanvasHitBoxes` clears stale hit boxes. The WebGL2 context and camera state remain intact, so switching back to `"builtin"` (`applyViewPreset` / `cycleViewPresetOrMode` / `activateBuiltinCanvasView`) resumes immediately without refitting.
- **Shared state (`CanvasViewState`)**: `buildCanvasViewState` exposes `projectId`, `branchId`, `showAllWhatIfBranches`, `scrubberTimestamp`, `highlightedEntity`, `scope`, `activeFilePath`, `selectedNodeIds`, `focusedNodeId`, `hoveredNodeId`, `spotlight`, and `lang`. `notifyCanvasViewHostChange` (wired into `hooks.syncCanvasViewState`) deduplicates notifications using the serialized state signature plus `computeSnapshotStructuralHash` and active theme id, firing `onChange` only on real changes (`graphChanged`, `themeChanged`).
- **View API & semantic tokens (`CanvasViewApi`)**: `select` and `hover` write back through `syncCanvasSelectionState` and `wb.hoveredNodeId`; `openNode` and `openDocument` open the Markdown file in the right drawer at the node's line; `getTokens()` returns `CanvasViewTokens` (theme tokens, `COGNITIVE_LAYER_COLORS`, status colors, all 6 `CanvasRelationKind` styles, and `branch_palette`); `getNodeStatusAtCurrentTime` resolves bi-temporal `stale`/`falsified` status via `statusAsOf`; `createNodeDecoratorResolver` exposes the per-pass memoized decorator resolver from `KeystavePluginHost` (`ext.board-view` in [`boardViewPlugin.ts`](../../apps/desktop/src/plugins/boardViewPlugin.ts) consumes this API, documented in [`plugin-kernel.md`](plugin-kernel.md) §5).
- **Resize**: `ResizeObserver` on `#ks-canvas-view-host` forwards `CanvasViewSize` (`width`, `height`, `dpr`) to `handle.resize`.
- **Persistence & late activation**: active choices persist per project in `localStorage` under `CANVAS_VIEW_STORAGE_KEY` (`"keystave_canvas_view_v1"`). On project switch, `restoreCanvasViewForProject` activates the saved view if already registered, holds it in `wb.pendingCanvasViewId` for `syncCanvasViewsWithHost` if a plugin registers later, or keeps `"builtin"` otherwise.
- **`headless_mcp` & fault fallback**: `headless_mcp` mode suppresses `ext.mount` without erasing the selected view id (`syncCanvasViewRuntimeMode`). A throwing `mount` falls back immediately to `"builtin"` with a toast. `canvas.view.mount`, `canvas.view.reveal`, `canvas.view.resize`, `canvas.view.onChange`, and `canvas.view.dispose` run via `KeystavePluginHost.runIsolatedPluginHook`; disabling/unloading the active plugin or tripping the circuit breaker fires `onCanvasViewUnregistered` -> `handleCanvasViewUnregistered`, which disposes cleanly, resumes `"builtin"`, and shows a toast.
- **Assistant integration**: `listAvailableCanvasViewsForAgent` feeds `available_views` / `active_view` into `describeCanvasContext`, and `navigateForAgent` (`set_view`) switches between `"2d"`, `"3d"`, and registered `canvas.view` ids (refusing unknown ids with the available list).

## 4. Code map

| File | Responsibility |
| :--- | :--- |
| [`types.ts`](../../apps/desktop/src/workbench/canvasView/types.ts) | `CanvasRevealTarget` (re-exported from `pluginContracts.ts`), `CanvasRevealOptions`, `CanvasCameraTarget`, dispatcher `CanvasViewHandle` |
| [`reveal.ts`](../../apps/desktop/src/workbench/canvasView/reveal.ts) | `revealOnCanvas`, `restoreCanvasViewportForProject`, `getActiveCanvasViewHandle`, `setActiveCanvasViewHandle` |
| [`builtinView.ts`](../../apps/desktop/src/workbench/canvasView/builtinView.ts) | `builtinCanvasView` mapping the six targets onto `cameraFocus.ts` and applying `motionEnergy` |
| [`viewHost.ts`](../../apps/desktop/src/workbench/canvasView/viewHost.ts) | `activateCanvasView`, `activateBuiltinCanvasView`, `restoreCanvasViewForProject`, `syncCanvasViewsWithHost`, `syncCanvasViewRuntimeMode`, `notifyCanvasViewHostChange`, `buildCanvasViewState`, `buildCanvasViewTokens`, `listAvailableCanvasViewsForAgent` |
| [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts) | Dispatcher routing, built-in equivalence, `motionEnergy` isolation, viewport restore, `cameraFocus.ts` import guard, host bridges, `onChange` dedup, reveal linkages, tokens, and `set_view` |
