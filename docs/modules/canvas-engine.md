# Spatial Canvas Engine

- **Entry points**: `workbench/canvas/`, `workbench/canvasView/`, `workbench/layout/`, `workbench/toolbar/`, `workbench/settings/theme*.ts`, `src/sdf/`, `src/sdfStudioRenderer.ts`, `src/cameraRig3d.ts`, `src/meshes3d.ts`, [`scripts/gen-stress-project.py`](../../scripts/gen-stress-project.py) (`src/` = `apps/desktop/src/`, `workbench/` = `apps/desktop/src/workbench/`)
- **Tests**: [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts), [`canvasEdgeRouting.test.ts`](../../apps/desktop/src/workbench/canvas/canvasEdgeRouting.test.ts), [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts), [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs)
- **Related**: layer/status colors, forms & wire grammar: [`frontend-and-canvas.md` §3](../standards/frontend-and-canvas.md#3-canvas-visual-semantics); theme manifest schema & built-in presets: [`schemas-and-modes.md` §3](../standards/schemas-and-modes.md#3-canvas-theme-manifest-schema-1); timeline & `what-if/*` swimlanes: [`timeline-and-what-if.md`](timeline-and-what-if.md); HUD shell & drawer width hold: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `canvas.*` slots: [`plugin-kernel.md`](plugin-kernel.md)

The canvas stage (`#ks-graph-pane`) renders the active project's causal graph in 2D, 2.5D tabletop, or volumetric 3D space on a single WebGL2 context, bridged to plugin views through a unified semantic reveal dispatcher.

---

## 1. Core Invariants

1. **Webview-only single WebGL2 stack ([PIT-28, PIT-43](../lessons/pitfalls.md)).** `#bitemporal-graph-canvas` owns the single WebGL2 context shared with the SDF renderer (zero `drawImage` blits); `#ks-canvas-overlay` sits above it with `pointer-events: none` for active overlays and plugin marks. WebGL context loss or explicit `canvas2d` override falls back cleanly to Canvas 2D (`meshes3d.ts`).
2. **Premultiplied alpha parity ([PIT-22](../lessons/pitfalls.md)).** Render passes use `premultipliedAlpha: true` with `(ONE, ONE_MINUS_SRC_ALPHA)` blending; dimmed 3D sculptures and captions share one opacity model so filtered graphs remain legible.
3. **Analytic plane intersections & world-unit text ([PIT-08, PIT-15, PIT-16, PIT-19](../lessons/pitfalls.md)).** Floor and slab intersections are analytic, near-horizon geometry clips cleanly before projection, text wraps in world units (rasterized per zoom×dpr bucket), and hit boxes derive from exact draw geometry.
4. **Deterministic framing & buffer sizing ([PIT-17, PIT-23, PIT-44](../lessons/pitfalls.md)).** Camera framing targets settled layout geometry against settled viewport metrics (accounting for target drawer, sidebar, and open bottom dock). `#bitemporal-graph-canvas` is positioned out of flex flow and sized from its wrapper's cached `ResizeObserver` bounds with uniform integer rounding so window/drawer transitions never freeze or jitter.
5. **Constant particle phase ([PIT-26](../lessons/pitfalls.md)).** Edge particles advance at constant speed from per-edge phase offsets; selection and hover modulate only alpha and radius.
6. **No theme-ID branching.** Render passes read resolved `FrameTheme` values; only `workbench/canvas/theme/` inspects theme IDs (`workbench.test.ts` guard).
7. **Transition overlay parity ([PIT-63](../lessons/pitfalls.md)).** WebGL morph and theme transitions composite the main FBOs and the single `#ks-canvas-overlay` in the same source-over order. The outgoing overlay layer clears once, the incoming layer preserves it while drawing at its transition alpha, and camera/backdrop state is restored after each temporary layer.

---

## 2. Render Pipeline, Style Modules & 2D ⇄ 3D Morph

### 2.1 Frame Loop & Pass Order

`frameLoop.ts` drives animations and camera springs, gated by `idleThrottle.ts`: full frame rate while interacting/animating/settling, low-rate ambient cadence only while hovering flowing pulses, and stopped `requestAnimationFrame` (`0%` CPU/GPU) when idle or hidden with zero-latency wake on input. Rendering suspends in `headless_mcp` or while a plugin `canvas.view` is active.

- **2D (`CANVAS_PASS_ORDER_2D`)**: `backdrop2d` → `territories2d` → `edges` (adaptive ports + obstacle-avoiding cubic Béziers) → `particles` → HDR selective bloom resolve → `cards2d`.
- **3D (`CANVAS_PASS_ORDER_3D`)**: `territory_field` → `backdrop` (2.5D world floor, or volumetric studio cyclorama + recessed datum stage) → `ao_splat` → `slabs` → `territory_captions` → `what_if_rings` → `edges` (arc-length parameterized dashes/pulses, elevated arches) → `particles` → `caption_order` → `sculptures` (linear PBR, studio softbox IBL, AgX tone mapping) → HDR selective bloom resolve (`gl/bloomPass.ts`, graceful SDR no-op when float FBOs are unavailable) → `node_captions` (priority declutter). The backdrop uses a guarded downward-ray floor intersection and a single volumetric cross-fade, so upward-facing rays never sample a second 2.5D pattern during orbit. The default dotgrid swaps to a coarse still point field after its fine pattern fades.
  Volumetric territory projection pads, perimeter hairlines and bay grids remain restrained so the datum stage supports the graph without becoming a second visual layer.
- In 2.5D, territory plinths use shallow bounds, subdued material patterns and short contact shadows. Their fills and bevel highlights stay secondary to nodes and edges.
- **Resting restraint**: Healthy resting wires and sculptures stay neutral with zero idle bloom; focus, hover, alerts (`stale`/`falsified`), and causal ripples selectively emit HDR radiance before cards/captions composite on top.
- During [timeline playback](timeline-and-what-if.md) the 2D and 3D edge passes take endpoint status from the current frame. A later invalidation must not tint an earlier slice.

### 2.2 Theme Runtime & Style Slots

`CanvasThemeCatalog` reloads on host `themes_dir_signature` changes into [`themeRegistry.ts`](../../apps/desktop/src/workbench/canvas/theme/themeRegistry.ts) (falling back to `studio` on diagnostics). Each theme picks one module per slot from [`styleRegistry.ts`](../../apps/desktop/src/sdf/styleRegistry.ts) and [`moduleParams.ts`](../../apps/desktop/src/workbench/canvas/theme/moduleParams.ts):
- **3D slots**: `backdrop3d`, `territory3d`, `sculpture3d`, `mesh_family`, `territory_props`
- **Shared & 2D slots**: `edge`, `backdrop2d`, `card`

GLSL shader chunks inline each active module once per registry revision (prewarmed during idle via `dimensionPrewarm.ts`). `frameTheme.ts` blends colors in OKLab over the theme transition duration, interpolating parameters in-place when modules match or cross-dissolving when modules differ. Settings customize (`themeSettings.ts`, `themeDraftModel.ts`) edits overrides in place (`extends == id`) or writes minimal `extends` diffs via `save_canvas_theme`.

### 2.3 Continuous 2D ⇄ 3D Morph

`viewDimension.ts` and `dimensionMorph.ts` run reversible 2D ⇄ 3D transitions: viewport center stays pinned, 2D cards align over their 3D figurines and cross-dissolve into rising sculptures while camera pitch and layout positions glide into place.

---

## 3. Toolbar, Views, Layouts & Territories

- **Empty canvas** ([implementation](../../apps/desktop/src/workbench/ui/CanvasEmptyIsland.tsx), [tests](../../apps/desktop/src/workbench/ui/CanvasEmptyIsland.test.tsx)). A writable project on the live main branch with no nodes and pending source notes shows a centered count and **Review notes**. The guide stays hidden during time travel, entity focus and branch previews. Its button and the **Canvas docs** menu open the same [review in the assistant drawer](assistant.md#1-core-invariants). Reopening the active checklist focuses its first checkbox and preserves the selection. The guide leaves canvas gestures available outside the button.
- **Adaptive toolbar (`canvasToolbarFit.ts`, `toolbarUi.ts`, `toolbarControls.ts`, [PIT-29](../lessons/pitfalls.md))**: `#scope-dropdown-wrap` switches `project` vs `file` scope, counts only canvas docs (`cases/` + `principles/`, excluding `sources/`), displays the focused doc title in `file` mode, anchors `lastActiveCanvasDocRelPath` across `sources/` visits, and embeds a direct document switcher inside `#scope-droplist-menu` (strict canonical order with in-place active patching and preserved scroll, capped at 40 visible rows with a bottom outside-window active footer and live search when ≥ 7 docs).
  - The [scope switcher](../../apps/desktop/src/workbench/toolbar/scopeSwitcher.test.tsx) uses the [explorer's per-document node counts](workbench-and-editor.md#22-ribbon--left-sidebar-ks-ribbon--asideks-sidebar) for each row and labels counts in nodes.
  - Spatial views dim and disable non-active docs (including cross-doc edge bundle badges) without shifting layout; entering `file` scope prunes cross-doc selection and persists scope immediately. The toolbar also hosts `#pane-tab-context`, `canvas.toolbar` plugins, and layout / view-space / theme dropdowns, stepping `data-toolbar-density` down to icon-only controls under width pressure.
- **3 orthogonal space modes (`viewDimension.ts`, `toolbarControls.ts`)**: View cycling steps strictly across `2D → 2.5D → 3D`, remembering the last chosen camera angle preset per 2.5D tabletop and 3D volumetric space (volumetric 3D fades out floor/plinths and lowers orthographic blend).
- **4 semantic layouts + 4 spacing tiers (`projectLayout.ts`)**: Users choose among `dag_layered`, `chronological`, `radial_hub`, `compact_matrix` (plus `canvas.layout` plugins). In `2D`/`2.5D` they run planar solvers; in volumetric `3D` they elevate automatically to stratified Tower / Helix / Galaxy / Lattice variants. Dense Chronos territories use a compact serpentine corridor so chronology stays readable without replacing the selected layout's geometry.
  `dag_layered`, chronological and compact-matrix project packing choose rows and columns from the real territory bounds so growth does not create a flat strip. Per-project spacing (`compact` / `standard` / `spacious` / `wide`) scales card corridors, node steps, Z spread, and inter-territory gaps together while preserving overlap-free separation.
- **Territories**: Every `case` or `principle` with ≥ 1 visible node forms a 2D deck / 3D island (0-node docs and `sources/` are omitted). Two-phase AABB separation guarantees zero overlap across all solvers and spacing tiers; custom node/territory drags persist per project/layout/mode. In 2.5D, tilted captions auto-flip during rear-hemisphere orbit and elevate above geometry on hover; in volumetric 3D, titles become frosted crown plaques with occlusion lift/fade and `+N` overflow clustering.
- **Aspect-ratio regression**: `layoutPerf.test.ts` checks adaptive DAG packing at 24, 48, 120 and 300 nodes, real-bounds territory packing, node AABB separation and edge endpoint coverage.

---

## 4. Camera, Reveal Dispatcher & `canvas.view` Host

- **Camera (`cameraRig3d.ts`, `viewport.ts`, `canvasNavigation.ts`)**: Critically-damped zoom/pan springs pivot zoom around the cursor and persist settled viewports per project. Cross-node/source navigation pushes onto a bounded view-scoped jump-return stack (`originViewId`, `canvasScope`, `Alt+ArrowLeft`), keeping spatial-canvas and plugin-view jump histories isolated and restoring `canvasScope` on return.
- **Single reveal entry point (`workbench/canvasView/reveal.ts`, `workbench/canvas/scopeSync.ts`)**: Code outside `workbench/canvas/` never imports `cameraFocus.ts` directly (guarded by `canvasView.test.ts`). All navigation routes through `revealOnCanvas` across 6 semantic target kinds (`node`, `territory`, `whatIf`, `entity`, `timeSlice`, `fit`), preserving stage-mode exit (`preview → canvas`), unified `file → project` scope widening (for cross-doc `node`, `territory`, `whatIf`, `entity`, and plugin spotlights; `timeSlice` stays scoped to the focused doc in `file` mode), and `whatIf` pivot selection before forwarding to the active view.
- **Plugin `canvas.view` host (`viewHost.ts`)**: Switches `#ks-graph-pane[data-canvas-view]` between `"builtin"` and `#ks-canvas-view-host` (offsetting for pinned left-sidebar width, persisted per project with late-registration restore) while suspending built-in frame loops without destroying WebGL2.
  - Non-builtin views dock `#ks-entity-filter-pill` and same-view `#ks-jump-return-pill` inline inside `#pane-tab-context`, suppress spatial overlays (`#canvas-zoom-hud`, `#ks-perf-hud`), and dismiss `#canvas-help-popover` and hover tooltips so Kanban stays unobstructed. Views receive deduplicated state, `CanvasViewApi` bridges (`updateNodeField` guarded for active `main` non-principles), and resize updates; `headless_mcp` or faults fall back safely to `"builtin"`. Available views expose to assistant `keystave_navigate(set_view)`.

---

## 5. Selection, Node Detail Cards & Pointer Gestures

When the active project ID or directory changes, including a return to the empty workspace, [workspace sync](../../apps/desktop/src/workbench/workspaceSync.ts) clears selection, pins, hover previews, plugin spotlights, jump history and pending highlight animations before restoring the view. A copy of a project can reuse every node ID. [Regression tests](../../apps/desktop/src/workbench/toolbar/scopeSwitcher.test.tsx) also verify that opening a source within the same project preserves the selection.

- **Selection & spotlight (`selection.ts`, `nodeRenderModel.ts`, `causalWave.ts`)**: Spotlight priority is `hovered territory > hovered entity > plugin spotlight > locked entity filter ∪ selection > selected/focused nodes`. Hover spotlights immediately; click selects, jumps editor line, and opens the inspector; `Shift+click` multi-selects. Clicking empty background dismisses node selection first, then any locked entity filter (mirroring `Esc`). Cross-document bundle count badges fan out member edges on hover and select/frame all endpoints on click. New selections trigger a bounded 2-hop downstream causal ripple wave without changing particle velocity; live temporal/invalidation transitions emit brief flash cues (`nodeTemporal.ts`).
- **Hover Peek & Floating Inspector (`detailCard/nodeDetailStore.ts`, `<CanvasNodeDetailIsland>`)**: Shared across both `"builtin"` and active `canvas.view` plugin views (`viewHost.ts` clears `wb.hoveredNodeId` and active Hover Peek on view switch/dispose, and built-in canvas pointer handlers in `pointerHover.ts`/`pointerDrag.ts` yield while a plugin view owns the stage so plugin hover state is never clobbered — [PIT-53](../lessons/pitfalls.md)):
  - **Hover peek**: Intent-aware, non-blocking floating preview suppressed during pan/orbit/drag/wheel and never duplicating the currently inspected node (allowing side-by-side hover comparison).
  - **Floating inspector**: Persistent scrollable frosted DOM card that animates in clearly (`data-fresh`) before gently fading to its semi-transparent resting state (`node-detail.css`) so underlying items stay readable, rising back on `:hover` or `:focus-visible`. Shows metadata, `#id`, full prose, causal links, `@entity` chips, `@source`, and structured actions (with `Shift+click` multi-select tabs). Docks on the right when space allows and drawer is closed (clearing top plugin toolbars), yielding to a bottom sheet otherwise (clearing `.ks-board-selection-bar` on multi-select in non-builtin views)—never resizing WebGL2 framebuffer (Canvas 2D fallback remains in `detailCard/`).
  - Clicking the inspector’s node ID keeps the ID in place during [copy feedback](../../DESIGN.md#copy-feedback). If access fails, a read-only field selects the ID for manual copying. Escape returns to the copy button. Node, branch or project changes discard pending feedback.
- **Pointer gestures (`pointerDrag.ts`)**: Left drag pans in 2D/2.5D and orbits in volumetric 3D; right drag or `Shift+left` performs the inverse. Dragging a node, territory header, or swimlane moves it (`Alt` maps vertical drag to Z in 3D; `Shift` locks axis). Drag sessions prevent native text selection and always clean up on both `mouseup` and `blur` ([PIT-46](../lessons/pitfalls.md)).

---

## 6. Performance Architecture (`stress-10k` at 60fps)

Benchmarked with [`scripts/gen-stress-project.py`](../../scripts/gen-stress-project.py) (`stress-1k`, `stress-3k`, `stress-3k-dense`, `stress-10k`, `stress-30k`) and `perf/frameProfiler.ts` (`Cmd+Shift+P` / `window.__ksPerf`). Targets are p95 ≤ `16.6ms` for dense `stress-3k-dense` and `stress-10k`, and p95 ≤ `8.3ms` for `stress-3k`. Structural guards live in [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts).

Run `KS_PERF_HARD_BUDGET=1 pnpm test:projects --stress` to enforce the dense 3K browser gate. [`test:projects:scale`](../../tests/datasets/README.md#replaying-the-desktop-import) opens all five scales through the Rust host, while the browser walkthrough measures 1K and dense 3K import, scope search, restart and frame timings. The seeded [`test:projects:medium`](../../tests/datasets/README.md#replaying-the-desktop-import) probe requires every renderable node and edge in both dimensions, checks active bundle members, and repeats the check after a 3D orbit:

1. **`SceneStatic` memoization (`sceneStatic.ts`, [PIT-41](../lessons/pitfalls.md))**: Rebuilds whole-graph indices, branch overlays, and node weights only when revision/branch/scrubber/filter/layout signatures advance; frame loops touch only visible items.
2. **Culling & 3-tier LOD (`viewCulling.ts`, `lod.ts`)**: Viewport/horizon culling (never culling active nodes) plus smooth `Full` / `Reduced` / `Minimal` transitions across cards, captions, edges, territories, and sculpture raymarch step limits. LOD changes detail level and opacity while retaining every node and edge in the scene graph. Scenes with at most 256 renderable edges keep the reduced edge tier and use a modest resting-edge alpha lift for small-project readability.
3. **Spatial obstacle grid, route budget & bucketed draw order (`spatialGrid.ts`, `drawOrder.ts`)**: Uniform spatial grid + quantized route keys bound unsettled obstacle routing inside a per-frame millisecond budget while retaining a route candidate for every renderable edge. Bundle trunks use all members and draw order buckets resting nodes before sorting only elevated items in `O(V + k log k)`.
4. **Reusable GPU buffers & LRU atlases (`gl/`)**: Instance passes reuse power-of-two VBOs via `bufferSubData`; text and entity avatars share mipmapped `RG8` and `RGBA8` LRU atlases with per-frame upload caps.
5. **Worker layout & route offload (`worker/canvasComputeWorker.ts`)**: Large graphs offload built-in layout solving and batch edge pre-routing to `canvas-compute-worker.js` for every renderable edge and hold the last settled layout until the worker generation commits.
