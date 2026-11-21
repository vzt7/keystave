# Canvas Views

- **Owns**: [`workbench/canvasView/`](../../apps/desktop/src/workbench/canvasView) (`workbench/` = `apps/desktop/src/workbench/`, `src/` = `apps/desktop/src/`)
- **Tests**: [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts)
- **Related**: [`canvas.md`](canvas.md) (the built-in view's camera and framing); [`timeline-and-what-if.md`](timeline-and-what-if.md) (timeline camera-follow and what-if focus); [`drawer-and-editor.md`](drawer-and-editor.md) (preview stage mode exit and editor pill / diff jumps); [`assistant.md`](assistant.md) (agent focus and external-write follow); [`plugin-kernel.md`](plugin-kernel.md) (plugins and `ctx.canvas`); [`hud-shell.md`](hud-shell.md) (`browserEntry.ts` / `index.ts` public API barrel)

The reveal dispatcher sits between the workbench and whatever view fills the canvas pane. Callers outside `workbench/canvas/` never steer the built-in camera directly: they send a semantic reveal target to `revealOnCanvas` ([`reveal.ts`](../../apps/desktop/src/workbench/canvasView/reveal.ts)), which forwards it to the active `CanvasViewHandle` (`builtinCanvasView` by default).

## 1. Rules

1. **One reveal entry point.** Every camera or focus request outside `workbench/canvas/` calls `revealOnCanvas(target, options)`. `getActiveCanvasViewHandle()` returns the active `CanvasViewHandle`; `setActiveCanvasViewHandle(view)` sets it and returns to `builtinCanvasView` when passed `null`. Only `workbench/canvas/` and `workbench/canvasView/` may import `workbench/canvas/cameraFocus.ts`.
   - **Test-barrel exception**: [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts) re-exports the underlying `cameraFocus.ts` functions for [`index.ts`](../../apps/desktop/src/index.ts) and the headless camera tests in [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts). No non-test runtime module may import those re-exports. Both restrictions are enforced by [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts).
2. **Built-in camera side effects stay in the adapter.** Hints that belong only to the built-in camera (`CanvasRevealOptions.motionEnergy`, raising `wb.cameraMotionEnergy`) are passed via `options` and applied inside `builtinCanvasView` ([`builtinView.ts`](../../apps/desktop/src/workbench/canvasView/builtinView.ts)) rather than at `revealOnCanvas` call sites, so an active non-builtin view never mutates built-in camera energy.
3. **Per-project viewport restore stays built-in.** `restoreCanvasViewportForProject(projectId)` calls `restoreOrFitProjectCanvasViewport` directly on the built-in canvas even while another view is active, without calling `reveal` on the active view, so the built-in canvas always resumes where the user left it.
4. **Camera target return value.** `CanvasViewHandle.reveal` returns `CanvasCameraTarget | null` (`{ targetPanX, targetPanY, targetZoom }` when the built-in camera framed bounds, or `null` when nothing matched to frame or when handled by another view). `applyScrubberIndex` in [`timeline.ts`](../../apps/desktop/src/workbench/dock/timeline.ts) checks this return value to decide whether to compute `computeTimelineCameraLeadDelaySec`.

## 2. Reveal targets and built-in adapter

`CanvasRevealTarget` ([`types.ts`](../../apps/desktop/src/workbench/canvasView/types.ts)) defines six target kinds; `builtinCanvasView` maps each to its `cameraFocus.ts` function:

| `kind` | Payload | Built-in `cameraFocus.ts` call |
| :--- | :--- | :--- |
| `node` | `nodeId`, optional `branchId` | `centerCameraOnNode(nodeId, branchId ? { branchId } : undefined)` |
| `territory` | `caseId` | `centerCameraOnTerritory(caseId)` |
| `whatIf` | `focus: WhatIfFocusTarget` (`branch` / `compare-all` / `main`) | `focusWhatIfScenarioOnCanvas(focus)` |
| `entity` | `entity` | `focusEntityThreadOnCanvas(entity)` |
| `timeSlice` | `point: TimelineKeyframePoint \| undefined`, optional `prevDate`, `isPlaybackRestart`, `paceFactor`, `persist` | `focusTimelineSliceOnCanvas(point, options?)` |
| `fit` | optional `resetOrbit` (default `true`) | `resetCameraViewAndFit(resetOrbit ?? true)` |

On the built-in canvas, `cameraFocus.ts` also coordinates three workbench-level side effects that non-builtin views will preserve when view switching is introduced:

- **Exit preview stage mode**: `node`, `territory`, `whatIf` and `entity` calls leave `preview` stage mode via `expandRightDrawer({ exitPreviewToCanvas: true })` so the canvas pane is visible.
- **Widen `file` scope**: `node`, `whatIf`, `entity` and `timeSlice` reveals switch `wb.canvasScope` from `"file"` to `"project"` when a revealed node sits outside the active document.
- **Branch pivot selection**: `whatIf` reveals with `kind: "branch"` select the pivot node (or first branch node) via `setSingleCanvasNodeSelection` and pulse the branch's nodes.

## 3. Code map

| File | Responsibility |
| :--- | :--- |
| [`types.ts`](../../apps/desktop/src/workbench/canvasView/types.ts) | `CanvasRevealTarget`, `CanvasRevealOptions`, `CanvasCameraTarget`, `CanvasViewHandle` |
| [`reveal.ts`](../../apps/desktop/src/workbench/canvasView/reveal.ts) | `revealOnCanvas`, `restoreCanvasViewportForProject`, `getActiveCanvasViewHandle`, `setActiveCanvasViewHandle` |
| [`builtinView.ts`](../../apps/desktop/src/workbench/canvasView/builtinView.ts) | `builtinCanvasView` mapping the six targets onto `cameraFocus.ts` and applying `motionEnergy` |
| [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts) | Dispatcher routing, built-in equivalence, `motionEnergy` isolation, viewport restore, `cameraFocus.ts` import guard |
