# Canvas

- **Owns**: `workbench/canvas/` (except `theme/`), `workbench/layout/`, `workbench/toolbar/`, `src/sdfStudioRenderer.ts`, `src/cameraRig3d.ts`, `src/meshes3d.ts`, `src/polyforkCatalog.ts`, `src/cardAtlasRasterizer.ts`, `scripts/gen-stress-project.py` (`workbench/` = `apps/desktop/src/workbench/`, `src/` = `apps/desktop/src/`)
- **Tests**: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts) (toolbar, camera rig and zoom spring, scope, framing, highlight, detail card, drag kinds, spotlight, persistence and jump return, route memo, morph, canvas markup); [`canvasPerf.test.ts`](../../apps/desktop/src/workbench/canvas/canvasPerf.test.ts) (§9.11)
- **Related**: [`canvas-themes.md`](canvas-themes.md) (each theme's look, style modules; node accent colors §2.4; edge status and relation rules §2.5); [`timeline-and-what-if.md`](timeline-and-what-if.md) (what-if swimlanes and rings, the scrubber); [`hud-shell.md`](hud-shell.md) (stage, project overview, global shortcuts, settings modal); [`drawer-and-editor.md`](drawer-and-editor.md) (the drawer the canvas opens, source citations); [`host-and-ipc.md`](../architecture/host-and-ipc.md) (snapshot revisions, canvas commands, lightweight mode); [`plugin-kernel.md`](plugin-kernel.md) §3 (`canvas.*` slots); [`canvas-performance-design.md`](../archive/canvas-performance-design.md) (why the performance design is what it is)

The canvas is the central stage of the workbench (`#ks-graph-pane` in `#unified-main-stage`). It draws the active project's documents as territories with their causal nodes and edges in 2D, 2.5D or 3D, and is where the user selects, inspects, drags and frames them. It renders only in the webview, with WebGL2 and Canvas 2D.

## 1. Rules

PIT ids refer to [`pitfalls-playbook.md`](../engineering/pitfalls-playbook.md).

1. Render only in the webview: `#bitemporal-graph-canvas` holds the one WebGL2 context, and `#ks-canvas-overlay` above it is Canvas 2D with `pointer-events: none`, so pointer events and hit testing stay on the canvas below. The host presents no underlay, so every pass paints its own ground (PIT-28; tests "Canvas backdrop paints the theme ground ...", "... declare #ks-canvas-overlay ...").
2. One blend model: `premultipliedAlpha: true`, blend `ONE, ONE_MINUS_SRC_ALPHA`. A 3D sculpture's opacity is the same value as its caption's alpha (`compute3DNodeVisualOpacity`), so unselected nodes dim but never vanish (PIT-22).
3. Keep the frame-loop rules of §9.2: per-frame work scales with what is visible (PIT-27, PIT-41).
4. Hit boxes come from the same projection and layout that draw the element; culled elements publish none (PIT-19).
5. The SDF renderer has no fixed-size scene uniform arrays and no instance caps (PIT-43).
6. A comet particle's position depends only on time and a stable per-edge offset (`edgeParticlePhaseAt`); selection and hover change only its size and alpha (PIT-26).
7. Text keeps fixed world-space font sizes and the same wrap and truncate helpers on every path, and the atlas is sampled by zoom bucket, so zoom never re-wraps or jitters text (PIT-08). 3D intersections stay analytic, with the horizon cut (PIT-15, PIT-16).
8. Programmatic framing takes bounds from layout geometry (`collectDeterministicSceneWorldGeometry`), never from last frame's hit boxes, against the settled viewport (PIT-17, PIT-23). Canvas buffer sizes round the same way on every path, so drawer transitions never reallocate the framebuffer (PIT-44).
9. Selection highlights only what was selected: the spotlight is the selected nodes or the hovered territory's nodes, never a graph traversal (§7.1).
10. `file` scope dims and disables other documents in place; it never hides or moves them (§2.2).
11. Cards, badges and pills keep uniform 4-sided 1px borders and status dots, never a left-border highlight ([`AGENTS.md`](../../AGENTS.md) §1.5). The plugin canvas contracts (`canvas.overlay`, `canvas.decorator`, `canvas.layout`, `canvas.style`, `canvas.toolbar`) are the same in both renderer modes.
12. Toolbar markup is static in [`index.html`](../../apps/desktop/index.html) (PIT-02): a new built-in layout, view preset or theme needs its static droplist button. The toolbar never clips its buttons (§2.1, PIT-29).

## 2. Toolbar

The canvas toolbar (`#ks-graph-pane > .pane-tab-bar`) has two `.pane-tab-group`s: the left holds the scope control and `#toggle-project-overview-btn` (the overview panel is in [`hud-shell.md`](hud-shell.md)); the right holds plugin `canvas.toolbar` buttons, then the layout, view mode and theme controls. Clicking a `.ks-toolbar-dropdown` trigger toggles or cycles; hovering opens its droplist (CSS `:hover`). `toolbarControls.ts` wires the rows; the settings modal's layout, theme, edge intensity and territory padding selects call the same actions.

### 2.1 Density

`wireCanvasToolbarFit` (`canvasToolbarFit.ts`) re-measures on resize and font load and sets `data-toolbar-density` to the first of `full`, `compact`, `icons-right`, `icons` that fits. `compact` hides trigger badges (`.ks-trigger-badge`); `icons-right` hides the right group's `.ks-trigger-label`s, plugin buttons included; `icons` hides every label and shows the overview button's `.ks-trigger-icon-fallback`. Hidden labels are clipped, not removed, so screen readers still read them.

### 2.2 Document scope

Clicking `#scope-toggle-btn` toggles `wb.canvasScope` between `project` (全部文档 / All Docs) and `file` (当前文档 / Current Doc); hovering opens `#scope-droplist-menu` (`[data-scope-opt]`). In `file` scope every document keeps its position, but documents other than the active file turn grey (3D opacity 0.32) and cannot be hovered or selected (`evaluateCanvasDocScopeItem`). A scope change clears hover and refits without resetting the orbit. `#ks-graph-pane` and the button carry `data-canvas-scope`; the scope test asserts `data-file-scope-behavior="dim-and-disable-other-docs"` on the pane.

### 2.3 Layout, view mode and theme

- **Layout** (`#layout-dropdown-wrap`): `#layout-droplist-menu` lists the seven layouts of §4.2 (`[data-layout-opt]`) plus plugin `canvas.layout` rows. `#layout-cycle-btn` cycles the planar layouts, plugin layouts, then the volumetric ones (`cycleSpatialLayoutAlgorithm`). Clicking the active row (`data-active-reclick="reset-positions"`) clears that layout's dragged positions (`resetCustomDraggedPositions`, behind `#ks-action-confirm-modal` when custom positions exist). Picking a volumetric layout from the menu while in 2D switches to `3d_space_iso`. Every switch refits the camera, after the Worker finishes when the solve is offloaded (§9.10).
- **View mode** (`#view-mode-dropdown-wrap`): `#view-mode-droplist-menu` lists the eight presets of §4.1 in three groups; `#view-mode-cycle-btn` cycles them in menu order (`cycleViewPresetOrMode`); `#view-mode-angle-badge` shows the preset's tag. `applyViewPreset` sends `set_viewport_dimension` and starts the morph when the dimension changes (§3.4).
- **Theme** (`#theme-dropdown-wrap`): `#theme-droplist-menu` has the five built-ins as static `[data-theme-opt]` buttons and one runtime row per vault theme in `#theme-droplist-custom`; `#theme-cycle-btn` steps through the catalog (`nextCanvasThemeId`). `applyVisualTheme` sends `set_visual_theme` and saves the viewport state.

### 2.4 Zoom readout and help

`#canvas-zoom-hud` (bottom right) holds `#canvas-zoom-label`, the reset control of §6.2, and `#canvas-help-btn`, which toggles `#canvas-help-popover`: the legend, the drag controls per view (§8) and global shortcuts. The legacy bars `#graph-legend-bar` (mode hint only) and `#wgpu-telemetry-bar` stay in the DOM, hidden.

## 3. Renderer

### 3.1 Canvas stack and renderer modes

`startDioramaAndBoardLoop` (`renderLoop.ts`) creates the `CanvasGlRuntime` (`initCanvasGlRuntime` in `gl/glContext.ts`) on the two canvases in `.graph-canvas-wrap`, wires the pointer handlers and starts the frame loop. In `gl` mode (`DEFAULT_CANVAS_RENDERER_MODE`) the main canvas holds the WebGL2 context, shared with `sharedSdfStudioRenderer` through `attachScreenGlContext`, so passes draw straight to the screen or a transition FBO with no `drawImage` copy. The runtime drops to `canvas2d` when WebGL2 cannot be created or the context is lost (`webglcontextlost`, `getEffectiveMode`), and returns on restore.

`localStorage.keystave_canvas_renderer_v1 = "canvas2d"` (or `setCanvasRendererMode`) forces it, as headless tests do. Everything then draws on the overlay: SDF passes in an offscreen WebGL2 canvas copied with `drawImage` when possible, else 3D nodes as the Canvas 2D meshes of `meshes3d.ts`.

### 3.2 Frame loop and pass order

`startCanvasFrameLoop` (`frameLoop.ts`) runs every animation frame with `dt` clamped to 4–33ms: it reads the canvas size from a `ResizeObserver` cache (`getCachedCanvasBoundingRect`), steps the zoom spring (§6.1), the 2D ⇄ 3D transition, the volumetric mix, the orbit and the frame theme (`stepFrameTheme`), then calls `render2DWorkflowScene` or `render3DIsometricSandboxScene`. In lightweight mode (`runtimeMode === "headless_mcp"`) it schedules frames but draws nothing. Each scene runs its passes in a fixed order through `runScheduledCanvasPasses`:

- 2D (`CANVAS_PASS_ORDER_2D`): `backdrop2d` → `territories2d` → `under_node_overlays` → `edges` → `particles` → `cards2d` → `overlay`.
- 3D (`CANVAS_PASS_ORDER_3D`): `territory_field` → `backdrop` → `ao_splat` → `slabs` → `territory_captions` → `what_if_rings` → `edges` → `particles` → `under_node_overlays` → `sculptures` → `node_captions` → `overlay`.

In `gl` mode the instanced passes of §9.8 draw the backdrop, decks, rest cards, edges and text; the overlay's Canvas 2D draws what changes with interaction: expanded and emphasized cards and captions, plugin decorator rings and `over-nodes` plugin overlays.

### 3.3 2D scene and 3D passes

**2D**: territories are flat decks and nodes are workflow cards with inputs on the left and outputs on the right (`resolveAdaptive2DEdgePorts`), fanned per port. Edges are cubic Béziers that bend around cards (`computeObstacleAware2DSpline`); their control offsets ease per frame with a velocity cap (`stepEdgeSplineOffsets2D`), so dragged cards track the cursor while arches settle. A positive edge blends from its source's accent to its target's (`resolveEdgeEndpointColors`).

**3D**: `sdfStudioRenderer.ts` runs three SDF passes, each solved per pixel against the ray of `KeystaveCameraRig3D`; the theme picks the module each pass runs ([`canvas-themes.md`](canvas-themes.md) §5).

- **Pass 0, backdrop** (`renderBackdropPass`): a quarter-resolution `territory_field` texture (each territory's rounded-rect SDF, `MIN` blended; `RG16F`, or `RGBA8` without float FBOs), then a full-screen pass that intersects the floor `Z = -22` and the deck plane `Z = 0` and keeps grid and ambient effects out of a clear zone around the islands (`smoothstep(-10, 108)` of the distance to the nearest territory). In volumetric space the floor fades into sky (`u_volumetricMix`) and the field is skipped.
- **Pass 1, slabs** (`renderSlabsPass`): a half-resolution `ao_splat` texture (`R8`, `MAX` blended contact shadows under nodes), then one instanced plinth per territory (deck `Z = 0`, bevel `Z = -9`) that samples it; skipped once the volumetric mix reaches 1. Corner props (`drawTerritorySceneProps3D`) and territory captions follow.
- **Pass 2, sculptures** (`renderNodesPass`): one instanced quad per visible node, raymarched against the theme's `sculpture3d` module; the archetype comes from the node's mesh shape, status and layer (`selectNodeMeshArchetype`). During a theme switch the previous and current modules draw weighted by the cross-dissolve.

3D edges are arches between node crowns solved in world space (`compute3DElevatedArchSpline`): they rise and step aside around sculptures near the chord, ease per frame (`stepEdgeSplineOffsets3D`) and cast no ground shadow (`data-3d-edge-shadow="none"`). Each node has a caption pill (status dot, one-line title) that expands into the detail card (§7.2).

### 3.4 2D ⇄ 3D morph

Switching between 2D and a 3D preset runs a 680ms morph (`VIEW_DIMENSION_TRANSITION_SEC`) in which every node keeps a continuous screen path; the two layouts are never simply cross-dissolved. `stepViewDimensionTransition` (`viewDimension.ts`) drives both directions with one phase (`dimensionPhase`, 0 = 2D, 1 = 3D), so 3D → 2D plays it backwards and a reversal mid-flight continues from the frame on screen.

- **Plan**: `beginViewDimensionMorph` (`viewControls.ts`) re-anchors the pan so the scene point at the viewport center stays put; `buildDimensionMorphPlan` (`dimensionMorph.ts`) puts each node on the ground under its 2D card center as seen from overhead (`PLAN_VIEW_PITCH` = 0.95, yaw at the multiple of 2π nearest the end yaw).
- **Phases**: cards dissolve into sculptures in place (phase 0–0.3, smoothstep); then the camera tilts to the preset pose while nodes glide to the 3D layout (phase 0.12–1, ease-in-out cubic, `sandboxMorph`), one ground point pinned to the viewport center (`resolveDimensionMorphCamera`).
- **Compositing**: both layers render only during the dissolve, into two FBOs composited by `toAlpha` (`sharedCanvasTransitionPass`); while only the inactive mode's layer shows, the board publishes no hit boxes. In `gl` mode a theme switch cross-dissolves the same way.
- **Prewarm**: after each snapshot apply and layout change, `scheduleInactiveViewDimensionPrewarm` warms the other dimension's layout and the SDF programs in idle time, so the first switch does not pay for them (PIT-27).

## 4. Views and layouts

### 4.1 Views

| Preset | Menu label | Tag | yaw / pitch (look-at Z) |
| :--- | :--- | :--- | :--- |
| `2d_workflow` | 平面流程图 (2D) | 2D | — |
| `3d_iso` | 立体视图 · 标准视角 | 2.5D Iso | −0.14 / 0.72 |
| `3d_low` | 立体视图 · 平视近景 | Low 33° | 0.22 / 0.56 |
| `3d_west` | 立体视图 · 侧面纵览 | West -18° | −0.32 / 0.66 |
| `3d_top` | 立体视图 · 全局俯视 | Top 50° | 0 / 0.88 |
| `3d_space_iso` | 3D 全维空间 · 全景星图 | 3D Space | −0.28 / 0.48 (90) |
| `3d_space_horizon` | 3D 全维空间 · 水平仰望 | Horizon 14° | 0.18 / 0.24 (110) |
| `3d_space_zenith` | 3D 全维空间 · 穹顶俯瞰 | Zenith 72° | 0 / 0.92 (60) |

Pitch is the sine of the camera elevation. The presets give three views:

- **2D planar** (`viewMode === "2d"`): workflow cards on a flat board.
- **2.5D tabletop** (`viewMode === "3d"`, a `3d_iso` … `3d_top` preset and a planar layout): plinths on a floor, sculptures and caption pills.
- **3D volumetric space** (`isVolumetric3DSceneActive()`: `viewMode === "3d"` with a `3d_space_*` preset or a volumetric layout): `wb.volumetric3DMix` eases to 1, the rig's `orthoBlend` drops from 0.42 to 0.18, pitch may go below the horizon (`allowVolumetricPitch`, −0.45 to 0.98), the floor fades into sky, plinths fade out, and node drags move in 3D (§8).

### 4.2 Layouts

`computeProjectSpatialLayout` (`projectLayout.ts`) places territories and nodes for the mode, algorithm, territory padding, branch and what-if visibility, memoized in `wb.canonicalSpatialLayoutCache`. It solves each territory's node offsets (`computeTerritoryNodeOffsets` in `territoryNodeOffsets.ts`), sizes the territory from its nodes and padding, places territories for the algorithm and pushes overlapping ones apart. The result is deterministic; nodes ease to new positions after a change, and dragged positions override it (§5).

| Id | Label | Tag | Arrangement |
| :--- | :--- | :--- | :--- |
| `dag_layered` | 逻辑层级排列 / Logical Hierarchy | DAG | columns by causal tier, refined by in-territory edges; barycenter sweeps reduce crossings |
| `chronological` | 时间先后排列 / Chronological Order | TIME | left-to-right time columns; undated nodes form a last column, 未标注时间 / Undated; territories draw time bands (`computeTerritoryChronologicalTimeBands`) |
| `radial_hub` | 核心主题聚合 / Topic Hub | HUB | the highest-degree node in the middle, upstream nodes on a left arc, downstream on a right arc |
| `compact_matrix` | 紧凑网格平铺 / Compact Grid | GRID | left-to-right rows with corridors between them |
| `3d_stratified` | 三维五层星塔 / 3D Epistemic Tower | 3D·TOWER | height by cognitive layer (`resolveNodeLayerAltitudeZ`: layer 1 at Z −220 to layer 5 at Z 500) |
| `3d_force_galaxy` | 三维引力星系 / 3D Force Galaxy | 3D·GALAXY | the hub at the center, others on spherical shells, then a fixed number of spring iterations |
| `3d_chronos_helix` | 三维时空螺旋 / 3D Chronos Helix | 3D·HELIX | nodes in time order along an ascending helix |

## 5. Territories

- Each case or principle document with at least one node in the active branch view is a territory: a deck in 2D, an island in 3D. A document with no node is left out of the layout, camera fits and territory passes, stays in the sidebar and the overview, and appears once a node is written. Sources are never territories.
- Decks stay faint and brighten on hover or focus (`territoryFocusAlphaMap`); a header that does not fit is truncated, with the full title as a tooltip (§7.2).
- Hovering a territory's title header, or dragging it, spotlights the territory: its nodes and internal edges light up and other territories dim, overriding the node selection meanwhile (`resolveActiveTerritorySpotlightId`).
- Clicking a title header without dragging opens the document in the right drawer (`open_markdown_file`) and leaves the camera alone; dragging it moves the territory (§8).
- Dragged positions live in `wb.customNodePosMap` and `wb.customTerritoryOffsetMap`, keyed by project, layout, mode and node (or case), and persist in `localStorage` (`keystave_custom_node_positions_v1`, `keystave_custom_territory_offsets_v1`).
- What-if swimlanes and the scrubber's effect on nodes are in [`timeline-and-what-if.md`](timeline-and-what-if.md).

## 6. Camera

### 6.1 Zoom spring

Wheel and trackpad pinch (`wireCanvasWheel`) zoom around the cursor; every wheel event zooms, and a horizontal scroll does not pan. `applyWheelZoomImpulse` adds a magnitude-proportional impulse to the target zoom in log space, clamped with a soft cushion near the limits, so the approach to 10% decelerates instead of snapping. Zoom runs from 10%, a whole-vault overview, to 210% (`ZOOM_MIN` / `ZOOM_MAX` in `cameraRig3d.ts`).

`stepCriticallyDampedZoomSpring` integrates zoom in log space with the closed-form critically damped step (ζ = 1, ω = 14.5 rad/s from `frameLoop.ts`; the spring clamps its `dt` to 1–50ms). It computes the new zoom first, then moves the pan and its target around the cursor anchor by that frame's zoom ratio, so the point under the cursor never drifts; reset and fit skip this pivot (`pivotAroundAnchor = false`). Any remaining pan offset settles on its own critically damped spring (ω = 16 rad/s).

### 6.2 Fit, reset and focus

- `#canvas-zoom-label` (`button.canvas-zoom-readout`, `data-hud-action="reset-view"`, tooltip from `data-i18n-title`) shows the zoom and is the reset control; there is no separate reset button. Clicking it, or `Cmd+0` / `Ctrl+0` on the canvas stage outside inputs and the editor, calls `resetCameraViewAndFit(true)`.
- Reset returns a 3D view to the `3d_iso` pose (yaw −0.14, pitch 0.72), which leaves volumetric space unless the layout is volumetric, then fits the scene with a zoom between 10% and 92% (`computeFitCameraTargetForBounds`) and centers it.
- Framing uses the settled viewport (`resolveSettledCanvasViewportMetrics`): the stage width minus the drawer's target width, offset by the pinned or hover-expanded sidebar, minus 68px while the bottom dock is open (`BOTTOM_DOCK_OPEN_INSET_PX`). Bounds come from the layout (`computeSceneTargetWorldBounds`), so a fit is right mid-transition.
- `cameraFocus.ts` also frames a node (`centerCameraOnNode`, zoom kept within 62%–128% unless the caller opts out), a document (`centerCameraOnTerritory`), an entity's nodes (`focusEntityThreadOnCanvas`) and a what-if scenario (`focusWhatIfScenarioOnCanvas`).

### 6.3 Per-project persistence

`saveCanvasViewportStateToStorage` (`viewport.ts`) writes the settled pan, zoom, yaw, pitch, view mode, preset, layout, theme id and scope to `localStorage` `keystave_canvas_viewport_state_v1` as `{ lastActive, byProject }` (mid-zoom, where the zoom will land). It runs after every camera, preset, layout or theme change, before a project switch, on `beforeunload` and when the page is hidden.

When the snapshot's `active_project_id` changes, `restoreOrFitProjectCanvasViewport` restores that project's state; a project not seen before opens in 2.5D (`3d_iso`, `dag_layered`, `project` scope), fitted. Territory padding (default `spacious`) and edge intensity (default `focus_reactive`) are not persisted.

### 6.4 Jump return

A jump pushes the current place on `wb.jumpReturnStack` (`pushJumpReturnPoint` in `canvasNavigation.ts`, at most 12 entries): a causal or `@source` row on a detail card, a `#node-id` or `@source` pill in the editor, a chronicle node in the sidebar. While the stack is not empty, `#ks-jump-return-pill` floats on the canvas (返回 · <title> / Back · <title>, a depth badge past one entry, a clear button). Clicking it, or `Alt+ArrowLeft` outside inputs, restores the last entry's pan, zoom, file and selection (`popJumpReturnPoint`).

## 7. Selection and node detail cards

### 7.1 Hover, click and Shift+click

- Hover (`wb.hoveredNodeId`) lifts the node and opens its card in the `peek` tier; leaving the node or the canvas closes it unless the node is pinned.
- A click selects only that node (`applyCanvasNodeSelection` in `selection.ts`), focuses it, opens its line in the editor (`selectNodeOnCanvas`) and pins nothing. Shift+click adds the node and pins every selected node's card open; Shift+click on a selected, pinned node removes it. Clicking empty canvas clears the selection.
- The spotlight (`computeActiveSpotlightSet` in `nodeRenderModel.ts`) is the hovered territory's nodes, else a plugin's spotlight set, else the selected nodes, else the focused node. Nodes outside it fade: a 3D sculpture and its caption rest at 0.20 opacity (0.12 when an `@entity` is also highlighted).

### 7.2 Detail card

2D cards and 3D captions share one card (`workbench/canvas/detailCard/`): `buildNodeDetailCardModel` builds the content, `layoutNodeDetailCard` fits every text run into a fixed 288px width (`DETAIL_CARD_WIDTH`), and `drawNodeDetailCardContent` draws it. `resolveNodeDetailCardTier` picks the tier:

- **`peek`** (a hovered node, or every node matching an active `@entity` filter): type · status with plugin badges, the event date, up to 4 lines of text without `@source:` tokens, and the node's entities with in / out / source / pivot counts, each with a tooltip naming what it counts.
- **`inspect`** (a selected node that is hovered or Shift-pinned): the `#id`, up to 8 lines, 因果关联 / Causal links (up to 3 upstream (`←`) and 3 downstream (`→`) nodes, negative relations in the danger tone, `+N` for the rest; a row selects and centers that node). A row reads `<label> <arrow> <peer>` in aligned columns, the label flush left for this node (`被证伪 ← X`, `导致 → C`), worded from its side by `formatCardRelationLabel`: upstream inverts the verb (源于 / caused by). Never put the label after the peer: 「X 被证伪」 reads as X being falsified, 来源与时间 / Sources and time (up to 3 `@source` rows, dates, the falsifier, entities), actions and the `file.md · L<line>` location.
- **Actions**: the what-if action ([`timeline-and-what-if.md`](timeline-and-what-if.md)), plugin card actions (showing `ctaText` as the button label and `label` as its tooltip when both are present) and, for a `stale` node while the scrubber is live, 恢复为有效 / Mark as Valid (`revalidate_stale_node`) and 标记为已证伪 / Mark as Falsified (`invalidate_node`), each confirmed through `#ks-action-confirm-modal` before mutating.

Only `inspect` publishes click targets; a `@source` row opens the cited lines in the drawer (`openSourceCitation`). Truncated text, including territory and swimlane headers, shows in full in `#ks-canvas-tooltip` and the canvas `title` (`syncCanvasHoverTooltip`). An expanding card scales against the zoom so its on-screen scale stays within 1.08–1.24 (`computeAdaptiveDetailCardScale`) and is nudged into the viewport (`clampExpandedCardBoxInWorld`).

### 7.3 Edge highlight and node weight

- Edges incident to a selected node brighten and carry comet particles (`evaluateCanvasEdgeHighlightProfile` in `edgeStyling.ts`): full strength with one selected node or both ends selected, slightly less for one selected end in a multi-selection. Without a selection, a spotlight lights its edges and a hovered node its own.
- An edge follows its stronger end (the `max` of the endpoint spot mixes), so a one-sided selection still shows it; its halo, core, cap, chevron and particles fade toward the end that is not highlighted (`computeEdgeEndpointFadeProfile`), and highlighted edges draw above dimmed ones (`drawRank`).
- Particles travel at `EDGE_PARTICLE_SPEED` (0.24 edge lengths per second). The settings' edge intensity (`focus_reactive`, `minimal`, `full`; `wb.activeEdgeIntensity`) sets how many idle edges show.
- `computeSceneNodeWeights` gives each node a weight in [0, 1] (65% weighted degree, 25% two-hop density, 10% semantic and provenance bonus, log-damped) that scales 3D sculptures 0.88–1.35× and 2D cards 0.95–1.10×; `computeEdgeWeightSalience` widens hub-to-hub edges.

## 8. Pointer gestures

Background drags follow the view (`resolveCanvasBackgroundDragKind` in `pointerDrag.ts`):

| View | Left drag | Right drag or Shift+left drag |
| :--- | :--- | :--- |
| 2D | pan | pan |
| 2.5D tabletop | pan | orbit |
| 3D volumetric | orbit | pan |

- An orbit starts after 5px of movement and a pan after 3px (5px with Shift or the right button), re-anchoring `dragStartX` / `dragStartY` at the deadzone boundary so a Shift+click is never taken for a drag and the first drag frame does not snap. An orbit turns around a pivot locked at its start (`wb.orbitPivotLock`): the focused node when it is on screen, else the viewport center unprojected through `unprojectOrbitPivot` with its exact `wz` and projected screen anchor; starting a pan cancels any in-flight orbit damping and clears the lock. Orbit pitch stays within 0.38–0.95 (−0.42–0.96 in volumetric space); the end of an orbit sends `set_camera_orbit`.
- A plain left press on a node, a territory header or a what-if swimlane header drags that item (Shift+press is kept for selection), 1:1 with the cursor after 4px. In 2.5D a node moves on the ground; in volumetric space, with `Alt` held, or when already off the ground, it moves in 3D, and `Alt` maps vertical motion to height (`unprojectScreenDeltaAt3DPoint`). Shift during any of these drags locks the dominant axis.
- A territory drag moves the territory and every custom-placed node in it (`applyTerritoryDragDelta`). Positions are saved on release; mouse up anywhere and window blur end every drag.
- The cursor (`resolveCanvasCursorStyle`) is `grabbing` from mouse down through a drag (with `#bitemporal-graph-canvas[data-dragging="true"]` and `body.ks-canvas-dragging`), `pointer` over a card's clickable row or button, `grab` over a node or a header, `default` otherwise. The canvas suppresses the context menu.

## 9. Performance

The canvas holds a steady 60fps at 10k nodes and 20k edges in the macOS Tauri window, where WKWebView caps `requestAnimationFrame` near 60Hz. The M3 gate measures the host scene step, not this canvas, so CI guards operation counts (§9.11) and frame times come from the perf HUD and `__ksPerf` reports.

### 9.1 Targets and measurement

`scripts/gen-stress-project.py` writes deterministic stress projects into `<vault>/.keystave/projects/proj-<preset>/` (never committed), with falsified nodes, `stale` cascades, recorded dates, entities and `@source` citations: `stress-1k` (1,000 nodes, 2,000 edges, 15 cases), `stress-3k` (3,000 / 6,000 / 40), `stress-10k` (10,000 / 20,000 / 120). `--nodes`, `--edges`, `--cases` and `--seed` set custom sizes; `--self-check` verifies determinism and the `keystave rebuild` counts.

- **Frame profiler** (`perf/frameProfiler.ts`): off by default (every call a boolean check); when on, per-phase frame times (`prepare` … `overlay`, `total`) in a 600-frame ring, visible and total counts, long tasks (`longtask` entries, else frame gaps over 50ms) and JS heap.
- **Perf HUD** `#ks-perf-hud` (`perf/perfHud.ts`): mounted on demand in every build, toggled with `Cmd+Shift+P` / `Ctrl+Shift+P`, or shown at boot by `?perf=1` or `localStorage.keystave_perf_hud_v1 = "1"`.
- **`window.__ksPerf`** (`perf/perfScenarios.ts`): `runScenario(id, { frames })`, `runAll()`, `report()`, `reset()`, `enable()`, `probeOffscreenWorker()`, `workerStats()`; each scenario runs a default number of frames and returns a JSON report. S1–S6 are 3D (rest, pan, zoom 10% → 120% → 10%, orbit, a 50-node hover sweep, selection), S7 the same in 2D, S8 three morphs, S9 the planar layouts, S10 every theme, S11 idle polling, S12 a `snapshot_state` round trip.

Targets, on Apple Silicon at 1440p, dpr 2, in the Tauri window:

| Metric | Target |
| :--- | :--- |
| S1–S7 on `stress-10k` | p95 ≤ 16.6ms, p99 ≤ 25ms |
| S1–S7 on `stress-3k` | p95 ≤ 8.3ms (headroom for 120Hz) |
| S8, S10 | longest frame ≤ 33ms |
| S9 | longest frame ≤ 33ms; routes settle within 1s |
| S11 | no long task over 50ms |
| 3D sculptures | every node drawn, no cap |

Measured results are in the [P2](../archive/perf-reports/2026-11-08-p2.md) and [P3](../archive/perf-reports/2026-11-08-p3.md) reports.

### 9.2 Frame-loop rules

1. Per-frame work scales with what is visible. Anything that walks the whole graph runs once when the snapshot or the view state changes (§9.3).
2. No regexes, string-built keys, `Array.from(...).find` or string-searching sort comparators in the frame loop.
3. Every cache layer has explicit invalidation keys, proven by unit tests.
4. Hit boxes are published only for visible elements.
5. Per-frame scratch arrays and maps are module-level and reused; the canvas rect comes from the `ResizeObserver` cache, never `getBoundingClientRect()` per frame.

### 9.3 Scene cache

`getOrBuildSceneStatic` (`sceneStatic.ts`) rebuilds only when the snapshot object or `computeSceneStaticKey` changes: active project, snapshot revisions (`scene`, `files`, `mutations`), branch, show-all-what-ifs, scrubber time, highlighted entity, active file, scope, source breadcrumb, layout, territory padding, what-if and branch counts, custom territory offsets, and the layout solve generation and pending Worker key.

It holds the branch-filtered scene (`filterAndOverlayCounterfactualScene`), node weights, per-node static data (clean id, branch key, territory, status at the scrubber, scope, entity match, sources), what-if lookups and edge endpoint indices; each mode's placement data is built on first use. The scene `prepare*` functions read from it, so a frame handles only selection, hover and camera state.

### 9.4 Culling

- **2D**: the viewport's world rectangle, padded by `DEFAULT_2D_CULL_PAD_WORLD` (the detail card width plus 48).
- **3D**: nodes are tested in projected canvas space, padded by `DEFAULT_3D_CANVAS_CULL_PAD` (196), and dropped beyond the horizon cut (`HORIZON_MIN_WCLIP_3D`, PIT-16).
- **Edges** stay while their Bézier control polygon touches the view, so an edge crossing the screen with both ends off it still draws.
- Selected, focused, hovered, dragged and expanding (`expandMix > 0.01`) nodes are never culled. Culling happens at draw time; placement and animation step for every node, so a node entering the view continues smoothly.

### 9.5 LOD tiers

`lod.ts`; highlighted, selected, hovered and expanding elements always draw at the full tier, and tier changes fade over `LOD_FADE_DURATION_SEC` (0.15s).

| Element | Full | Reduced | Minimal |
| :--- | :--- | :--- | :--- |
| 2D card (screen width) | ≥ 120px: everything | 48–120px: title row and status dot, no ports | < 48px: a block in the status color |
| 3D caption pill (screen font) | ≥ 7px | 5–7px: grey bar placeholder | < 5px: not drawn |
| Edge (zoom) | ≥ 0.68: aura, core, chevron, particles | 0.35–0.68: no aura; particles only when highlighted | < 0.35: core only |
| Territory caption (zoom) | ≥ 0.55: title, count, time bands | 0.28–0.55: title only | < 0.28: not drawn |

### 9.6 Edge routing and draw order

- `UniformSpatialGrid` (`spatialGrid.ts`, 256-unit cells) holds card and sculpture obstacle boxes and is rebuilt when positions change; routers query only obstacles in an edge's routing window.
- Each route is memoized under a signature (`computeEdgeRouteSignature2D` / `computeEdgeRouteSignature3D`: endpoints quantized to 0.5 units, fan offsets or sculpture scales, the layout, the obstacles in the window). A route re-solves every frame until it settles (the eased offsets reached it and re-solving returns it), then only when its signature changes, so a still graph spends no time routing.
- Unsettled routes share a per-frame budget, `ROUTE_BUDGET_MS` (3ms): highlighted edges first, then edges with no route yet, then by distance to the viewport center. Edges past the budget keep their previous route while easing continues. Only visible edges are routed.
- `orderItemsByCanvasLayerRank` (`drawOrder.ts`) keeps resting nodes in constant-rank buckets and sorts only the few raised ones (selected, hovered, expanding, spotlit, entity matches) by `computeNodeCanvasLayerRank`, drawing them last: O(V + k log k) per frame instead of a full sort.

### 9.7 SDF renderer

- Instance data grows by powers of two (`nextPowerOfTwoCapacity`) with the GPU buffers; nothing caps sculptures or slabs.
- Scene-sized inputs travel as the `territory_field` and `ao_splat` textures (§3.3), not uniform arrays. Uniform locations are looked up once per linked program (`SdfProgramSet`); programs rebuild only when the registered style modules change.
- Sculpture LOD by screen radius (`computeSculptureLodStepLimit`): under 1.5px a point, under 4px a flat disc, otherwise a raymarch whose step limit scales with the radius (10 to 40 steps).

### 9.8 Instanced WebGL2 passes

- **Edges** (`gl/edgePass.ts`): one instance per edge; the vertex shader tessellates 8, 16 or 32 segments by screen length (`resolveEdgeSegmentTier`), the fragment shader draws aura and core in one pass, and particles, chevrons and end caps are sprites placed with the CPU path's phase function.
- **Cards and territories** (`gl/cardPass.ts`, `gl/territoryPass2d.ts`): instanced SDF rounded boxes with 4-sided 1px borders, bands, status dots and dashed what-if outlines.
- **Text** (`gl/textAtlas.ts`, `gl/glyphPass.ts`): text blocks rasterized with an `OffscreenCanvas` into a 4096² `RG8` atlas (primary and secondary text, colored in the shader), shelf-packed with LRU eviction, at {0.5, 1, 2} × dpr by zoom; at most `MAX_NEW_TEXT_BLOCKS_PER_FRAME` (48) new blocks per frame, the rest grey placeholders until then.
- **Plugin `under-nodes` overlays** (`gl/overlayTexturePass.ts`): drawn offscreen and uploaded as a texture, only while a plugin registers one; `over-nodes` overlays draw on `#ks-canvas-overlay`.

### 9.9 Snapshots

The HUD polls `snapshot_revisions` every 2 seconds and fetches `snapshot_state` only when a revision moved; `dispatch_ipc` replies omit the snapshot while the caller's `knownRevisions` match (`snapshot_omitted`, PIT-42). The host side is in [`host-and-ipc.md`](../architecture/host-and-ipc.md) §2. `SceneStatic` keys on these revisions (§9.3).

### 9.10 Worker offload

- A cold built-in layout solve with at least `WORKER_LAYOUT_NODE_THRESHOLD` (800) nodes runs in a Dedicated Worker (`scheduleWorkerLayoutAndRoutingSolve` in `worker/canvasComputeWorker.ts`), loaded from `canvas-compute-worker.js`, which the build emits next to the bundle so `script-src 'self'` allows it. The Worker also pre-solves the 2D and 3D routes (`batchPreSolveEdgeRoutes`) into the route memos, so the frame loop does no obstacle checks after the switch.
- While the job runs (`wb.pendingWorkerLayoutKey`), `computeProjectSpatialLayout` returns the previous settled layout (`wb.lastSettledSpatialLayoutByMode`). On completion the layout cache fills, `wb.layoutSolveGeneration` advances (invalidating `SceneStatic`), the camera refits and nodes ease to their new positions.
- Plugin layouts always solve on the main thread. If the Worker cannot load, the same solve runs on the main thread after a `setTimeout(0)`.
- Rendering stays on the main thread, because synchronous hit testing (PIT-19), synchronous `canvas.decorator` / `canvas.overlay` plugins and drawer transitions (PIT-44) depend on it; `__ksPerf.probeOffscreenWorker()` reports OffscreenCanvas-in-Worker support.

### 9.11 Testing

- `canvasPerf.test.ts` unit-tests each mechanism of §9.3–§9.10 and §3.1 (cache keys, culling, LOD, grid, route memos and budget, draw order, buffer growth, pass order, context-loss fallback, particle phase, atlas, FBO transitions, revision polling, drawer sizing, Worker offload).
- Its operation counts are the CI guard, on a synthetic snapshot (`headlessSnapshot.ts`): `SceneStatic` built once over 100 frames, obstacle checks below E × 64, hit boxes and rounded rects only for visible nodes.
- Visual checks (the themes across the view presets) and timing (the §9.1 scenarios, reported in `docs/archive/perf-reports/`) are manual.

## 10. Code map

Files under `workbench/canvas/` unless a path is given; the sections above name the rest.

| File / folder | Responsibility |
| :--- | :--- |
| `renderLoop.ts`, `frameLoop.ts`, `render2d.ts`, `render3d.ts` | Boot, the per-frame loop, the two scene entry points |
| `workflow2d/`, `sandbox3d/`, `gl/` | 2D scene; 3D scene; WebGL2 runtime, scheduler and instanced passes |
| `sceneStatic.ts`, `drawOrder.ts`, `viewCulling.ts`, `lod.ts`, `spatialGrid.ts`, `perf/`, `worker/` | Performance layers, profiler and scenarios, Worker offload (§9) |
| `edgeSplines.ts`, `edgeStyling.ts` | Edge routing; highlight, fade, colors, particles, node weights |
| `detailCard/`, `expandedCard.ts`, `nodeCaption3d.ts`, `captions3d.ts` | Detail card; 3D node, territory and swimlane captions |
| `selection.ts`, `nodeRenderModel.ts`, `interaction/`, `customPositions.ts` | Selection, spotlight, opacity, cursor; pointer handlers and hit tests; dragged positions |
| `cameraFocus.ts`, `sceneBounds.ts`, `viewport.ts`, `canvasNavigation.ts` | Framing, settled viewport, persistence, jump return |
| `asOfTime.ts` | Pure: which nodes the scrubber shows and their status then ([`timeline-and-what-if.md`](timeline-and-what-if.md) §3.4) |
| `dimensionMorph.ts`, `viewDimension.ts`, `dimensionPrewarm.ts` | 2D ⇄ 3D morph |
| `backdrop2dStyles.ts`, `cardStyles.ts`, `edgeStyles.ts`, `styleBlend.ts` | Built-in `backdrop2d`, `card`, `edge` style presets and their blend ([`canvas-themes.md`](canvas-themes.md) §5) |
| `workbench/layout/` | Layout solver (`projectLayout.ts`, `territoryNodeOffsets.ts`), causal tiers, geometry and ports |
| `workbench/toolbar/` | Toolbar wiring and actions; `customSelect.ts` is the HUD-wide custom select and menu hover pill ([`DESIGN.md`](../../DESIGN.md)) |
| `src/sdfStudioRenderer.ts`, `src/cameraRig3d.ts`, `src/meshes3d.ts` | SDF passes; camera rig and zoom spring; Canvas 2D node meshes |
| `src/polyforkCatalog.ts` | Attribution (CC BY 4.0) and specs of the Polyfork-derived sculpture kits, checked by tests; shaders are in `src/sdf/` |
| `src/cardAtlasRasterizer.ts` | 128×64 RGBA8 card rasterizer, exported from `src/index.ts` and tested; no render path calls it |
