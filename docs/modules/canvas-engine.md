# Spatial Canvas Engine

- **Owns**: `workbench/canvas/` (except `edgeStyling.ts`, `edgeBundling.ts`, `edgeBundleBadges.ts`, `captionDecorations3d.ts`, `canvasLegendModel.ts`, `theme/builtinThemes.generated.ts`), `workbench/canvasView/`, `workbench/layout/`, `workbench/toolbar/`, `workbench/settings/theme*.ts`, `src/sdf/` (except `nodeForms.ts`), `src/sdfStudioRenderer.ts`, `src/cameraRig3d.ts`, `src/meshes3d.ts`, `src/canvasStyleTypes.ts`, `scripts/gen-stress-project.py` (`workbench/` = `apps/desktop/src/workbench/`, `src/` = `apps/desktop/src/`)
- **Tests**: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts), [`canvasEdgeRouting.test.ts`](../../apps/desktop/src/workbench/canvas/canvasEdgeRouting.test.ts), [`canvasView.test.ts`](../../apps/desktop/src/workbench/canvasView/canvasView.test.ts), [`boardViewPlugin.test.ts`](../../apps/desktop/src/plugins/boardViewPlugin.test.ts), [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs)
- **Related**: layer/status colors, forms & wire grammar: [`frontend-and-canvas.md` §3](../standards/frontend-and-canvas.md#3-canvas-visual-semantics); theme manifest schema & built-in presets: [`schemas-and-modes.md` §3](../standards/schemas-and-modes.md#3-canvas-theme-manifest-schema-1); timeline & `what-if/*` swimlanes: [`timeline-and-what-if.md`](timeline-and-what-if.md); HUD shell & drawer width hold: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `canvas.*` slots: [`plugin-kernel.md`](plugin-kernel.md)

The canvas stage (`#ks-graph-pane` inside `#unified-main-stage`) renders the active project's causal graph in 2D, 2.5D tabletop, or volumetric 3D space on a single WebGL2 context, bridged to external views through a unified semantic reveal dispatcher.

---

## 1. Core Invariants

1. **Webview-only single WebGL2 stack ([PIT-28, PIT-43](../lessons/pitfalls.md)).** `#bitemporal-graph-canvas` owns the single WebGL2 context (`DEFAULT_CANVAS_RENDERER_MODE = "gl"`), shared with `sharedSdfStudioRenderer` via `attachScreenGlContext` (zero `drawImage` blits); `#ks-canvas-overlay` sits above it with `pointer-events: none` for active expanded/emphasized cards and plugin rings. Context loss (`webglcontextlost`, `getEffectiveMode`) or `localStorage.keystave_canvas_renderer_v1 = "canvas2d"` falls back seamlessly to Canvas 2D (`meshes3d.ts`).
2. **Premultiplied alpha parity ([PIT-22](../lessons/pitfalls.md)).** `premultipliedAlpha: true`, `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`. 3D sculptures and captions share `compute3DNodeVisualOpacity` so dimmed nodes stay legible (`0.20` rest, `0.12` under entity filter).
3. **Analytic plane intersections & world-unit text ([PIT-08, PIT-15, PIT-16, PIT-19](../lessons/pitfalls.md)).** Floor and slab planes intersect analytically; near-horizon points drop past `HORIZON_MIN_WCLIP_3D`; `resolveSandboxFocalDistance` keeps `measureLayoutSceneReach3D` in front of the eye. Text wraps in world units (`wrapCjkTextCached`), rasterized per zoom×dpr bucket, and hit boxes derive from the exact affine/projected draw geometry.
4. **Deterministic framing & buffer rounding ([PIT-17, PIT-23, PIT-44](../lessons/pitfalls.md)).** Framing uses layout geometry (`collectDeterministicSceneWorldGeometry` / `computeSceneTargetWorldBounds`) against `resolveSettledCanvasViewportMetrics` (accounting for target `--drawer-w`, `--sidebar-width`, and `BOTTOM_DOCK_OPEN_INSET_PX = 68`). Backing buffers round uniformly (`Math.max(1, Math.round(...))`) with CSS width locked to `buffer / dpr`.
5. **Constant particle phase ([PIT-26](../lessons/pitfalls.md)).** `edgeParticlePhaseAt` advances at constant `EDGE_PARTICLE_SPEED` (`0.24` lengths/s) from a per-edge offset; selection/hover alters only alpha and radius.
6. **No theme-id branching.** Render passes read `FrameTheme`; only `workbench/canvas/theme/` names theme IDs (`workbench.test.ts` guard).

---

## 2. Render Pipeline, Style Modules & 2D ⇄ 3D Morph

### 2.1 Frame Loop & Pass Order

`startCanvasFrameLoop` (`frameLoop.ts`, `dt` clamped `4..33ms`) reads cached `ResizeObserver` bounds (`getCachedCanvasBoundingRect`), steps log-zoom spring, 2D ⇄ 3D `dimensionPhase`, `volumetric3DMix`, orbit, and `stepFrameTheme`, then runs `runScheduledCanvasPasses` (no-op in `headless_mcp` or while a non-builtin `canvas.view` is active):
- **2D (`CANVAS_PASS_ORDER_2D`)**: `backdrop2d` → `territories2d` → `edges` → `particles` → `cards2d`. Forward edges exit right-to-left ports; backward/same-column edges blend smoothly onto top/bottom ports (`resolveAdaptive2DEdgePorts`, `portFanSortCoord`) as obstacle-avoiding cubic Béziers (`computeObstacleAware2DSpline`, `stepEdgeSplineOffsets2D`).
- **3D (`CANVAS_PASS_ORDER_3D`)**: `territory_field` (quarter-res SDF island mask) → `backdrop` (floor `Z = -22`, deck `Z = 0`, clear zone around islands) → `ao_splat` (half-res `R8` contact shadows) → `slabs` (instanced plinths `Z = 0..-9`, corner props `drawTerritorySceneProps3D`) → `territory_captions` → `what_if_rings` → `edges` (`compute3DElevatedArchSpline`, lift ≤ `ARCH_LIFT_MAX_Z = 100`, `stepEdgeSplineOffsets3D`, `data-3d-edge-shadow="none"`) → `particles` → `caption_order` → `sculptures` → `node_captions`.

### 2.2 Theme Runtime, Style Modules & Customize Panel

`CanvasThemeCatalog` reloads on host `themes_dir_signature` changes and installs into [`themeRegistry.ts`](../../apps/desktop/src/workbench/canvas/theme/themeRegistry.ts) via `applyCanvasThemeCatalog` (falling back to `studio` / default slot modules on diagnostics). Each theme selects one bundled module per slot ([`styleRegistry.ts`](../../apps/desktop/src/sdf/styleRegistry.ts), [`moduleParams.ts`](../../apps/desktop/src/workbench/canvas/theme/moduleParams.ts)):

| Slot | Built-in Modules | Tunable Params (`listModuleParamSpecs`) |
| :--- | :--- | :--- |
| `backdrop3d` | `starchart`, `topo`, `motherboard`, `flagstone`, `dotgrid` (`backdropModules.ts`) | `floor`, `horizon`, plus module-specific palette keys (≤ 10 colors via `KS_PAL(i)`) |
| `territory3d` | `indigo`, `slate`, `carbon`, `sandstone`, `graphite` (`territoryModules.ts`) | `top`, `topPrinciple`, `side`, `rim`, `rimPrinciple`; `patternWeight` `0..2`, `deckOpacity` `0..1` |
| `sculpture3d` | `orrery`, `terrace`, `mainframe`, `obelisk`, `plaster` (`sculptureModules.ts`) | `bodyIdle`, `bodyEmphasis`, `sky`, `ground`; `roughness`, `metallic`, `subsurface` `0..1` |
| `mesh_family` / `territory_props` | `plaster`, `frosted`, `boardgame`, `contour` / `astrolabe`, `survey`, `helipad`, `courtyard`, `none` | none |
| `edge` | `filament`, `ribbon`, `packet`, `solid` (`edgeStyles.ts`) | `ribbonWidth` `0..16`, `ribbonAlpha` `0..1`, `coreWidth` `0..3` |
| `backdrop2d` / `card` | `dots`, `lines`, `plain` / `obsidian`, `outline` (`backdrop2dStyles.ts`, `cardStyles.ts`) | `spacing` `8..96`, `size` `0.5..3` / `radius` `0..14`, `bodyAlpha` `0.3..1`, `borderAlpha` `0..0.4`, `headerBand` `0..1` |

- **GLSL composition & OKLab dissolve**: `buildSdfFragmentShaders` inlines each distinct `SdfShaderChunk` (`KS_FN`) once and dispatches via `u_backdropCode` / `u_slabCode` / `u_sculptureCode` (rebuilt only when registry revision changes; prewarmed in idle time by `dimensionPrewarm.ts`). `stepFrameTheme` (`frameTheme.ts`) interpolates colors in OKLab (`lerpHexColorOklab`) over `motion.transitionSec`, blending params in one pass when modules match or cross-dissolving active/previous modules when they differ (`sdfStyleInputs`).
- **Settings customize flow (`SettingsCanvasThemeIsland.tsx`, `themeSettings.ts`, `themeDraftModel.ts`)**: `#canvas-theme-gallery` + `#canvas-theme-gallery-custom` switch themes; `#canvas-theme-customize` edits in place (`extends == id`) or creates an `extends` file (`suggestCustomThemeId`, rendering per-module param controls declaratively), saving minimal diffs via `buildCanvasThemeDraft` → `save_canvas_theme` (`delete_canvas_theme` / `rename_canvas_theme` in `#theme-custom-manage`).

### 2.3 2D ⇄ 3D Continuous Morph

`stepViewDimensionTransition` (`viewDimension.ts`, `680ms` `VIEW_DIMENSION_TRANSITION_SEC`) drives reversible 2D ⇄ 3D transitions: `beginViewDimensionMorph` pins the viewport-center scene point, `buildDimensionMorphPlan` (`dimensionMorph.ts`) anchors each node under its overhead 2D card (`PLAN_VIEW_PITCH = 0.95`), cards dissolve into sculptures (`0..0.3`), and camera + node layouts glide (`0.12..1.0`, `resolveDimensionMorphCamera`) across two WebGL2 FBOs (`sharedCanvasTransitionPass`).

---

## 3. Toolbar, Views, Layouts & Territories

- **Adaptive toolbar (`.pane-tab-bar`, `canvasToolbarFit.ts`)**: Left group holds `#scope-toggle-btn` (`project` vs `file` scope via `evaluateCanvasDocScopeItem`—`file` scope dims/disables other docs at `0.32` opacity in place without moving them) and `#toggle-project-overview-btn`; right group holds `canvas.toolbar` plugins plus `#layout-dropdown-wrap` (`data-active-reclick="reset-positions"` resets custom drags after confirm), `#view-mode-dropdown-wrap`, and `#theme-dropdown-wrap`. `data-toolbar-density` steps `full` → `compact` → `icons-right` → `icons` ([PIT-29](../lessons/pitfalls.md)).
- **8 View presets (`applyViewPreset`)**:
  - **2D planar**: `2d_workflow`
  - **2.5D tabletop**: `3d_iso` (`-0.14 / 0.72`, default), `3d_low` (`0.22 / 0.56`), `3d_west` (`-0.32 / 0.66`), `3d_top` (`0 / 0.88`)
  - **3D volumetric space** (`isVolumetric3DSceneActive()`: `orthoBlend` `0.42 → 0.18`, pitch `-0.45..0.98`, floor/plinths fade out): `3d_space_iso`, `3d_space_horizon`, `3d_space_zenith`
- **7 Spatial layouts (`computeProjectSpatialLayout` in `projectLayout.ts`)**: Planar `dag_layered` (causal columns + barycenter sweeps), `chronological` (time columns + `computeTerritoryChronologicalTimeBands`), `radial_hub`, `compact_matrix`; volumetric `3d_stratified` (`resolveNodeLayerAltitudeZ` `-220..500`), `3d_force_galaxy`, `3d_chronos_helix`.
- **Territories**: Every `case` or `principle` with ≥ 1 visible node forms a 2D deck / 3D island (0-node docs and `sources/` are omitted). Hovering or dragging a title spotlights its nodes (`resolveActiveTerritorySpotlightId`); clicking without dragging opens the file in the drawer. Custom drags persist per project/layout/mode in `wb.customNodePosMap` and `wb.customTerritoryOffsetMap` (`localStorage`).

---

## 4. Camera, Reveal Dispatcher & `canvas.view` Host

- **Critically-damped camera (`cameraRig3d.ts`, `viewport.ts`, `canvasNavigation.ts`)**: Wheel/pinch (`applyWheelZoomImpulse`) zooms `10%..210%` (`ZOOM_MIN` / `ZOOM_MAX`), integrated by `stepCriticallyDampedZoomSpring` (`ζ = 1`, `ω = 14.5 rad/s`, pivoting pan around cursor; pan settles at `ω = 16 rad/s`, or timeline-coupled `7.8 * cameraTimelineOmegaScale`). Clicking `#canvas-zoom-label` (`data-hud-action="reset-view"`) or `Cmd+0` runs `resetCameraViewAndFit(true)`. Settled viewport state persists per project in `keystave_canvas_viewport_state_v1` (`restoreOrFitProjectCanvasViewport`). Cross-node/source jumps push up to 12 entries onto `wb.jumpReturnStack` (`pushJumpReturnPoint` / `popJumpReturnPoint`, `Alt+ArrowLeft`), surfacing `#ks-jump-return-pill` aligned with `--sidebar-width`.
- **Single reveal entry point (`workbench/canvasView/reveal.ts`)**: Callers outside `workbench/canvas/` never import `cameraFocus.ts` directly (guarded by `canvasView.test.ts`, with test-only barrel re-exports in `browserEntry.ts`). They call `revealOnCanvas(target, options)` across 6 target kinds (`node`, `territory`, `whatIf`, `entity`, `timeSlice`, `fit`), returning `CanvasCameraTarget | null`.
  - `viewHost.ts` preserves stage-mode exit (`preview → canvas`), `file → project` scope widening, and `whatIf` pivot selection before forwarding to active views; `motionEnergy` stays isolated inside `builtinCanvasView` (`builtinView.ts`), and `restoreCanvasViewportForProject` updates the built-in viewport directly even while a plugin view is active.
- **Plugin view host (`viewHost.ts`, `canvas.view`)**: Toggles `#ks-graph-pane[data-canvas-view]` between `"builtin"` (`.graph-canvas-wrap`) and `#ks-canvas-view-host` (menu rows in `#view-mode-droplist-plugins`, persisted per project in `keystave_canvas_view_v1` with `wb.pendingCanvasViewId` late-registration restore). Built-in frame loops and prewarm suspend without destroying the WebGL2 context.
  - Views receive deduplicated `CanvasViewState` (`notifyCanvasViewHostChange`, including `entityAvatarVersion`), `CanvasViewApi` (`select`, `hover`, `openNode`, `openDocument`, `getTokens`, `getNodeStatusAtCurrentTime`, `createNodeDecoratorResolver`, `getEntityAvatarDataUri`), and `ResizeObserver` updates; `headless_mcp` suppresses `mount`, and faults or plugin stops fall back to `"builtin"` (`runIsolatedPluginHook` → `handleCanvasViewUnregistered`). `listAvailableCanvasViewsForAgent` exposes views to `<keystave_context>` and `keystave_navigate(set_view)`.

---

## 5. Selection, Node Detail Cards & Pointer Gestures

- **Selection & spotlight (`selection.ts`, `nodeRenderModel.ts`)**: Hover opens `peek`; plain click selects a single node and jumps editor line (`selectNodeOnCanvas`); `Shift+click` multi-selects and pins `inspect` cards. Hovering a cross-document edge bundle count badge (`WorldEdgeBundleBadgeHitBox` / `hitTestEdgeBundleBadge`) fans out its member edges while anchoring the badge and showing a localized relation summary in `#ks-canvas-tooltip` (`formatEdgeBundleTooltip`); clicking the badge selects and frames all endpoint nodes (`focusNodeSetOnCanvas`).
  - Entity filtering and transient sidebar hover preview (`wb.hoveredEntityName`, `resolveActiveEntitySpotlightName`, `resolveEntitySpotlightNodeIds`) spotlight matching nodes in rest state with full LOD captions instead of bulk-expanding `peek` cards. In 2D Full LOD, rest-card footers display up to 2 compact entity avatars (`+N` overflow, spotlight entity pinned first via `orderNodeEntitiesForDisplay`); in 3D, rest pills stay minimal normally and embed the `14×14` spotlight entity avatar when spotlighted.
  - Spotlight priority (`computeActiveSpotlightSet`): hovered territory > hovered entity preview > plugin spotlight > locked entity filter (unioned with active node selection) > selected/focused nodes. Incident edges brighten with endpoint fade (`evaluateCanvasEdgeHighlightProfile`, `computeEdgeEndpointFadeProfile`), while `computeSceneNodeWeights` scales hub sculptures (`0.88–1.35×`) and 2D cards (`0.95–1.10×`).
- **Shared detail card (`workbench/canvas/detailCard/`, `DETAIL_CARD_WIDTH = 288`)**:
  - `peek`: type · status + plugin badges, event date, ≤ 4 text lines, up to 2 compact entity avatars beside entity names, and explained in/out/source/pivot counters.
  - `inspect`: `#id`, ≤ 8 lines, subject-implicit causal relation phrases (`formatCardRelationPhrase`: `由 A 导致`, `被 X 证伪`, `导致 C`), clickable `@entity` avatar chips (`WorldCardEntityHitBox`, toggling `highlight_entity_thread` in place without panning the camera), `@source` rows (`openSourceCitation`), and actions (`what-if`, plugin `canvas.cardChip`, plus `revalidate_stale_node` / `invalidate_node` confirmed via `#ks-action-confirm-modal`). Scaled within `1.08–1.24×` (`computeAdaptiveDetailCardScale`) and clamped inside viewport (`clampExpandedCardBoxInWorld`).
- **Pointer gestures (`pointerDrag.ts`)**: Left drag pans in 2D / 2.5D and orbits in 3D volumetric; right drag or `Shift+left` orbits in 2.5D (`wb.orbitPivotLock`) and pans in 3D volumetric (`resolveCanvasBackgroundDragKind`). Plain drag on a node/territory/swimlane header moves it (`Alt` maps vertical drag to Z in 3D; `Shift` locks axis). `wireCanvasMouseDown` prevents native DOM text selection and cleans up on `mouseup` and `blur` ([PIT-46](../lessons/pitfalls.md)).

---

## 6. Performance Architecture (`stress-10k` at 60fps)

Measured via [`scripts/gen-stress-project.py`](../../scripts/gen-stress-project.py) (`stress-1k`, `stress-3k`, `stress-10k`), `perf/frameProfiler.ts`, `#ks-perf-hud` (`Cmd+Shift+P` / `?perf=1`), and `window.__ksPerf` (`S1..S12`; targets: `stress-10k` p95 ≤ `16.6ms`, `stress-3k` p95 ≤ `8.3ms`), guarded in CI by [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts):

1. **`SceneStatic` memoization (`sceneStatic.ts`)**: Rebuilds whole-graph data (branch overlay, weights, static node records including `NodeStaticMeta.entities`, endpoint indices) only when `computeSceneStaticKey` changes (project, revisions, branch, scrubber, entity, scope, layout, solve generation); frame loops touch only visible items ([PIT-41](../lessons/pitfalls.md)).
2. **Culling & 3-tier LOD (`viewCulling.ts`, `lod.ts`)**: Viewport-padded 2D AABB and 3D projected/horizon culling (never culling selected/hovered/expanding nodes; Bézier control-polygon test for screen-crossing edges). Smooth `0.15s` LOD cross-fades across `Full` / `Reduced` / `Minimal` for 2D cards, 3D caption pills, edges, territories, and sculpture raymarch step limits (`computeSculptureLodStepLimit`: point `<1.5px`, glyph `<4px`, else `10..40` steps).
3. **Spatial obstacle grid, route budget & bucketed draw order**: `UniformSpatialGrid` (`256`-unit cells) + quantized route signatures (`computeEdgeRouteSignature2D` / `3D`) bound unsettled obstacle routing inside `ROUTE_BUDGET_MS` (`3ms`/frame, highlighted first). `orderItemsByCanvasLayerRank` (`drawOrder.ts`) buckets resting nodes and sorts only `k` elevated nodes in `O(V + k log k)`.
4. **Power-of-two GPU buffers, `RG8` text atlas & `RGBA8` avatar atlas (`gl/`)**: Unbounded instance buffers (`edgePass.ts` `8/16/32`-segment strips, `cardPass.ts`, `territoryPass2d.ts`), `4096²` shelf-packed LRU `RG8` glyph atlas (`textAtlas.ts`, `glyphPass.ts`, capped at `MAX_NEW_TEXT_BLOCKS_PER_FRAME = 48`), and `1024²` LRU `RGBA8` entity avatar atlas (`avatarPass.ts` / `CanvasAvatarAtlas` + `entityAvatarBitmapCache.ts`, `48px` tiles with `#0d0d0c` gutters, capped at `MAX_NEW_AVATAR_UPLOADS_PER_FRAME = 12`, flushed between `cardPass.ts` and `glyphPass.ts` into the active dual-FBO target).
5. **Worker layout & route offload (`worker/canvasComputeWorker.ts`)**: Built-in layout switches at ≥ `WORKER_LAYOUT_NODE_THRESHOLD` (`800`) nodes solve layout + `batchPreSolveEdgeRoutes` off-thread in `canvas-compute-worker.js` while holding `wb.lastSettledSpatialLayoutByMode`, refitting smoothly once `wb.layoutSolveGeneration` advances.
