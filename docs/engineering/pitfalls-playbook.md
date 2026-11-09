# Recurring Pitfalls Playbook

Format for new entries: `### [PIT-XX] <Title>` followed by `- **Cause**: ...` and `- **Fix**: ...`.

---

### [PIT-01] Editing `apps/desktop/src/*` without rebuilding before `cargo test`
- **Cause**: `tauri::generate_context!()` embeds `apps/desktop/dist/` (`frontendDist`: `index.html`, `workbench-bundle.js`, icons) at compile time, so `cargo build` / `cargo test` / `cargo clippy` fail or ship a stale UI when `dist/` is missing or old. `pnpm dev` instead builds the host with `--no-default-features` (`cfg(dev)`) and passes `--dev-url` to its dev server, which serves `dist/` plus the live `index.html` with an SSE reload client.
- **Fix**: Always run `pnpm --filter @keystave/desktop run build` before `cargo test` or `cargo clippy`.

### [PIT-02] HUD tests passing against markup the app does not serve
- **Cause**: The Tauri window loads HTML/CSS only from [`apps/desktop/index.html`](../../apps/desktop/index.html). A TS copy of the HUD markup (`WorkbenchHud.ts`, now removed) used to be what the tests asserted against; it drifted until 49 asserted strings existed only in the copy, so green tests proved nothing about the shipped page.
- **Fix**:
  - Each piece of HUD markup has one source. `index.html` holds the shell, the canvas and the panels not yet migrated to React: assert their structure, ids and i18n attributes against it (`INDEX_HTML` in [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)). A migrated panel's markup lives only in its component, inside a `data-react-island` container, and its component tests (`*.test.tsx`) assert it ([`hud-react-migration.md`](hud-react-migration.md) D10). Never keep a second copy of either; do not reintroduce a parallel markup renderer.
  - Derive snapshot-dependent attributes in pure functions that the runtime calls and the tests exercise: [`byokModel.ts`](../../apps/desktop/src/workbench/settings/byokModel.ts) (`isByokReady`, `resolveByokApiKeyPlaceholder`), [`trayModel.ts`](../../apps/desktop/src/workbench/tray/trayModel.ts) (`stepSystemTrayRuntimeState`, `isLightweightMcpMode`).
  - Known gap: `syncSystemTrayAndLightweightUi` (`data-app-runtime-mode`) writes to `.keystave-obsidian-ide`, which `index.html` does not contain, so that write currently has no effect.

### [PIT-03] Dropdown menus clipped inside `.ks-topbar`
- **Cause**: `.ks-topbar` sets `overflow-x: auto; overflow-y: hidden`, clipping any absolute child menu.
- **Fix**: Render custom select menus inside singleton `#ks-custom-select-portal` (`position: fixed; z-index: 650`) mounted on `document.body`, positioned via `getBoundingClientRect()`.

### [PIT-04] Native `<select>` chevron cramping or text overlap
- **Cause**: Default OS select appearance places the arrow flush against the right border or under long text.
- **Fix**: Set `-webkit-appearance: none; appearance: none;`, right SVG background at `right 10px center`, `padding-right: 28px–34px`, and progressively enhance with `.ks-custom-select`.

### [PIT-05] Multi-project path mismatch between UI display and IPC `rel_path`
- **Cause**: Each project in [`crates/keystave-renderer/src/workbench.rs`](../../crates/keystave-renderer/src/workbench.rs) has its own isolated `<project_id>/` Vault directory. Backend IPC expects `rel_path` relative to the active project root (`cases/<slug>.md`), whereas bare `cases/<slug>.md` in the UI hides project isolation.
- **Fix**:
  - UI display (`#new-doc-path-prefix`, `#new-doc-path-preview`, `.tree-path`, overview cards, `#active-tab-filename`): prefix with `${SNAP.active_project_id}/${rel_path}`.
  - Backend IPC (`open_markdown_file`, `save_markdown_file`, `create_markdown_file`, `create_source_file`): pass relative `cases/<slug>.md` or `sources/<slug>.md` (stored in `data-doc-path`).

### [PIT-06] Right drawer text re-wrapping jitter during open/close transitions
- **Cause**: Animating `width` on `#ks-editor-pane` without locking the inner content width forces Markdown headings, property tables, and CodeMirror lines to re-wrap every frame as the flex container expands or collapses (`0px ⇄ var(--drawer-w)`).
- **Fix**: Store the expanded drawer width in `--drawer-w` (`560px` default, `300px–920px` drag range) on `#unified-main-stage`. While `#ks-editor-pane` transitions `width` and `flex-basis` (`0px ⇄ var(--drawer-w)`) with `overflow: hidden`, lock `.drawer-head` and `.drawer-full-body` to `min-width: var(--drawer-w, 560px)` so inner text layout stays constant throughout open/close transitions (and hold the canvas backing rect via `wb.drawerTransitionHoldUntilMs`, see [PIT-44](#pit-44-canvas-horizontal-jitter-and-framebuffer-thrashing-during-right-drawer-openclose-transitions)). Only live pointer dragging on `.drawer-edge-grip` updates `--drawer-w` (swallowing trailing `click` if drag distance `> 3px`).

### [PIT-07] `box-shadow: none` transition jump with `inset` shadows
- **Cause**: CSS cannot interpolate between `none` and a shadow list containing `inset`.
- **Fix**: Declare the identical 4-part shadow list in both states, setting outer shadow `rgba` alpha to `0` at rest.

### [PIT-08] Canvas text jitter during zoom
- **Cause**: Computing `Math.round(fontSize * zoom)` in screen space triggers discrete glyph size jumps and CJK line re-wrapping.
- **Fix**: Transform canvas via `ctx.translate(panX, panY); ctx.scale(zoom, zoom)`, use fixed world-space font sizes/dimensions, and cache wrapped lines in `textWrapCache` keyed by `${text}::${logicalMaxWidth}::${maxLines}`.

### [PIT-09] 2.5D island top header detaching from tilted ground base
- **Cause**: Drawing the island base with isometric vertices while drawing its top title bar in horizontal screen space breaks perspective cohesion.
- **Fix**: Compute the affine matrix from projected corners `pNW`, `pNE`, `pSW`:
  $$u = \frac{p_{NE} - p_{NW}}{\text{localW}}, \quad v = \frac{p_{SW} - p_{NW}}{\text{localH}}$$
  Call `ctx.transform(u.x, u.y, v.x, v.y, pNW.x, pNW.y)` and draw base, grid, divider, title, and count badge in local `[0..localW, 0..localH]` coordinates. Keep Layer 3 3D building billboards horizontal outside this transform.

### [PIT-10] 2.5D node drag drift & zoom cursor drift
- **Cause**: Adding raw screen delta `(dx, dy)` to world `(wx, wy)` ignores isometric rotation/pitch; linear zoom interpolation shifts the cursor anchor.
- **Fix**:
  - Invert the $2 \times 2$ isometric Jacobian $\begin{bmatrix}\cos\theta & -\sin\theta\cdot 0.48 \\ \sin\theta\cdot 0.28\cdot\text{pitch} & \cos\theta\cdot\text{pitch}\end{bmatrix}$ to map `(dx, dy)` to `(dWx, dWy)` and persist to `localStorage` (`keystave_custom_node_positions_v1`).
  - Step zoom via `stepCriticallyDampedZoomSpring` first, then pivot pan around the cursor anchor by that frame's zoom ratio (`panX = anchorScreenX - (anchorScreenX - panX) * zoomRatio`).

### [PIT-11] Transparent or inset CodeMirror gutter letting scrolled text bleed through
- **Cause**: `.cm-gutters` is `position: sticky; left: 0; z-index: 200` while `.cm-scroller` scrolls horizontally beneath it. A transparent background or any left padding/inset outside `.cm-gutters` leaves a strip where scrolled text shows through.
- **Fix**:
  - Paint `.cm-gutters` with opaque `background: var(--bg-drawer) !important` (shared with `#ks-editor-pane`).
  - Keep `.cm-scroller { padding-left: 0 }` and `.drawer-view-doc { inset: 0 }` in canvas mode so `.cm-gutters` sits flush against the drawer's left border; put any horizontal breathing room inside `.cm-gutters` (`padding-left: 14px` in `preview`).

### [PIT-12] Right drawer with no click-away or shortcut exit in temporary mode
- **Cause**: Calling `openAgentPanel()` on `Cmd+K` made the shortcut open-only, and clicking the canvas background or left drag grip kept a temporary drawer expanded.
- **Fix** (`data-drawer-dismiss="esc,canvas-background-click,cmd-k-toggle,grip-click"`):
  - Bind `Cmd+K` and `Cmd+J` to `toggleAgentPanel()`.
  - When expanded in `temporary` (`临时展开`) mode, close the drawer (`data-drawer-state="closed"`, `0px` width) on `Esc`, on canvas background click (`canvas` stage mode only, after the `dragMoved` guard; node/territory hits return early), and on clicking within `8px` (`DRAWER_GRIP_HIT_ZONE`) of the expanded left edge (trailing `click` of a width drag is swallowed). When expanded in `pinned` (`固定展开`) mode via `#toggle-right-drawer-btn`, outside clicks, `Esc`, and grip clicks keep the drawer open until `#toggle-right-drawer-btn` is clicked again (`drawerModel.ts`).

### [PIT-13] Detached `.ks-menu-hover-pill` closure after portal `innerHTML` re-render
- **Cause**: Capturing `const pill = ...` once when binding `attachMenuHoverPill(sharedSelectPortalEl, ".ks-cs-option")` holds a reference to the initial DOM node. Subsequent `sharedSelectPortalEl.innerHTML = ...` calls on open replace all children, detaching the closure's `pill` so hover events update an invisible detached node.
- **Fix**: Resolve `:scope > .ks-menu-hover-pill` dynamically via `ensureMenuHoverPill(menuEl)` inside `movePillToItem`, and pre-position the pill synchronously (`transition: none`, reflow, `transition: ""`) via `snapMenuHoverPillToItem` when opening.

### [PIT-14] Settings tab pane leakage from later utility class with equal specificity
- **Cause**: `#settings-byok-section` carries `class="ks-settings-pane ks-settings-section"`. If `.ks-settings-section` defines `display: flex;` later in the stylesheet than `.ks-settings-pane { display: none; }`, both have `(0, 1, 0)` specificity and the later rule forces `#settings-byok-section` visible on every settings tab.
- **Fix**: Enforce `.ks-settings-pane { display: none !important; }` with `#ks-settings-modal[data-active-settings-tab="..."] .ks-settings-pane[data-settings-pane="..."] { display: flex !important; }`, omit `display: flex` from `.ks-settings-section`, and sync `pane.hidden = pane.dataset.settingsPane !== tab` in `setActiveSettingsTab`.

### [PIT-15] Lower-canvas 3D slab clipping & particle/grid flicker during zoom and pan
- **Cause**:
  1. Placing the inverse SDF ray origin too close to `pPlane` (`ro = pPlane - 450.0 * rd`) causes lower-canvas territory slabs and nodes (where `camDepth < -450.0`) to lie behind `ro` (`t < 0`), slicing the bottom slabs in half while still drawing the `tFloor` shadow.
  2. Multiplying cumulative `animTick` by a velocity-dependent speed (`animTick * (0.24 + cameraMotionEnergy * 0.16)`), gating particle/crosshair visibility on `cameraMotionEnergy` or `(endGx - startGx)`, or rounding 2D dot spacing (`Math.round(22 * zoom)`) causes particles and grid markers to jump, drift backward, and flash on/off during zoom and pan.
- **Fix**:
  - Place the SDF ray origin at `ro = pPlane - 6000.0 * rd` (`tMax = 12000.0`) and use perpendicular ray-sphere intersection (`perp = oc - dot(oc, rd) * rd`) in [`sdfStudioRenderer.ts`](../../apps/desktop/src/sdfStudioRenderer.ts).
  - Keep edge particle speed and opacity strictly constant (independent of `cameraMotionEnergy` and `viewCenterWorldX`), use unrounded world-locked dot spacing (`worldStep * zoom`), and sample 3D ground grid lines along `gridStep`-aligned world vertices in [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts).

### [PIT-16] Background Moiré banding & horizon grid folding when tilting camera pitch
- **Cause**:
  1. Iterative sphere tracing (`for (int i = 0; i < 32; i++)`) against a flat horizontal territory slab (`Z = 0`) at a grazing pitch angle (`sinPitch ≈ 0.38`) advances vertically by only ~67% per step; as `cameraPitch` tilts, rays starting near `Z = +16` oscillate between hitting the slab on step 31 and exhausting step 32 (falling through to the black floor shadow in alternating Moiré bands).
  2. Unprojecting screen corners `(0, 0)..(w, h)` to the ground plane in `drawScreenBackdrop` explodes when upper screen corners approach the perspective horizon (`wClip <= 0.48`), causing grid bounds and lines to fold and flash during pitch changes.
- **Fix**:
  - Replace iterative slab sphere tracing in `SLAB_FRAGMENT_SHADER` ([`sdfStudioRenderer.ts`](../../apps/desktop/src/sdfStudioRenderer.ts)) with **100% analytical ray-plane intersection** (`pTop` at `Z = 0`, `pBot` at `Z = -18`, `pFloor` at `Z = -24`, and linear root interpolation `frac = dTop / (dTop - dBot)` for the extruded side skirt).
  - Center the 3D ground grid on `unprojectPointToGround(centerWorldX, centerWorldY)` with a bounded `halfSpan`, step strictly along multiples of `segStep`, and cull any vertex outside `wClip ∈ [0.48, 2.05]` via `toScreenSafe`.

### [PIT-17] Off-center scene position when clicking `#canvas-fit-btn` after panning far away
- **Cause**:
  1. `stepCriticallyDampedZoomSpring` in [`cameraRig3d.ts`](../../apps/desktop/src/cameraRig3d.ts) pivoted `targetPanX / targetPanY` around the last wheel cursor position `(anchorScreenX, anchorScreenY)` whenever `zoom !== targetZoom`, scaling the reset `targetPanX / targetPanY` away from the center as `zoom` animated back to `0.92`.
  2. When `cameraYaw / cameraPitch` animated back to `(-0.14, 0.72)` while `panX / panY` was still far away, `renderFrame`'s `isOrbitMoving` block unprojected `(visCenterX - panX) / zoom` thousands of units away in empty space and subtracted a large orbit swing `dxScreen, dyScreen` from `targetPanX, targetPanY`.
  3. Hardcoding `targetPanX = 54; targetPanY = 38;` ignored actual `<canvas>` dimensions and scene bounds, and unbounded `clampExpandedCardBoxInWorld` pulled selected node cards across the world when panned far away.
- **Fix**:
  - Set `pivotAroundAnchor = false` (`zoomPivotAroundCursor = false`) and `isCameraResettingOrbit = true` during programmatic camera reset/centering (`resetCameraViewAndFit`, `centerCameraOnTerritory`, `centerCameraOnNode`), compute `targetPanX / targetPanY` from `computeSceneTargetWorldBounds`, and bound `clampExpandedCardBoxInWorld` world shift to `±0.52 * worldCardW/H`.

### [PIT-18] Undefined `var(--border-subtle)` falling back to bright white `currentColor`, timeline playhead offset, and 2-line height clamp
- **Cause**:
  1. Referencing `border-color: var(--border-subtle)` when `--border-subtle` is omitted from `:root` triggers CSS Invalid-At-Computed-Value-Time (IACVT), resolving `border-color` to its initial value `currentColor` (`#F4F4F6` bright white). Combined with `#E4E4E7` on `.kinetic-track-fill`, the bottom dock borders appeared glaringly bright.
  2. Centering `.aeon-dock-preview-slot` (`justify-content: center`) with `flex: 0 1 auto` on `#timeline-active-summary` and `font-weight: 600` on `.aeon-preview-step.active` shifted step pills horizontally whenever hovered summary text or node chip counts changed.
  3. Placing `<input type="range" id="time-scrubber-input">` at `z-index: 8` over `.aeon-timeline-ticks` (`z-index: 5`) intercepted clicks and mapped pointer `ratio` via `Math.round(ratio * (N - 1))` instead of `Math.floor(ratio * N)`, offsetting the vertical playhead cursor from the clicked cell; and `minmax(112px, 1fr)` made grid columns wider than `100%` of `.kinetic-track-wrap`.
  4. Allowing `.aeon-tick-sub` to wrap to arbitrary lines with `height: auto` pushed up the height of `.kinetic-track-wrap` when node summaries were long.
- **Fix**:
  - Define `--border-subtle: rgba(255, 255, 255, 0.055);` in `:root`, keep `.aeon-dock-sheet` and inner pills at `rgba(255, 255, 255, 0.042–0.062)`, and use a restrained `rgba(16, 185, 129, 0.42)` on `.kinetic-track-fill`.
  - Anchor `.aeon-dock-preview-slot` to `justify-content: flex-start` with `flex: 1 1 0%` on `#timeline-active-summary`, constant `font-weight: 500` on `.aeon-preview-step`, and signature-cached DOM updates (`lastTimelineStepsSignature`, `lastTimelineRulerSignature`).
  - Use `repeat(N, minmax(0, 1fr))` on `.aeon-timeline-ticks`, `pointer-events: none` on `#time-scrubber-input`, and `resolveTimelineTickIndexFromRatio` (`Math.floor(ratio * N)`) + `computeTimelinePlayheadLeftPct` on `#kinetic-track-wrap`.
  - Lock `.kinetic-track-wrap` to `height: 52px; overflow: hidden;` and clamp `.aeon-tick-sub` to at most 2 lines with ellipsis (`display: -webkit-box; -webkit-line-clamp: 2; line-height: 1.24; max-height: 27.5px; overflow: hidden; text-overflow: ellipsis;`).

### [PIT-19] 3D territory title header drag hit-zone offset across zoom and world positions
- **Cause**:
  1. `KeystaveCameraRig3D.projectPoint` applies perspective foreshortening (`wClip = clamp(1 + perspK * camDepth, 0.42, 2.2)`), whereas an orthographic `unprojectDeltaToGround(cx - lookAtX, cy - lookAtY)` assumes `wClip = 1.0`, shifting unprojected ground coordinates by `(1/wClip - 1) * (pos - lookAt)` (`50px–180px` on screen when zoomed) for territories away from `lookAt`.
  2. `drawMinimalTerritoryCaption3D` renders the 3D title pill via a 2D canvas affine matrix `ctx.transform(tx, ty, bx, by, originX, originY)` at `Z = 0.5`; hit-testing a separate ground strip instead of inverting that affine matrix drifts from the rendered pill, and oversized top-row 3D node rest hitboxes (`topY - 62`) intrude into the title bar above.
- **Fix**:
  - Solve the exact perspective ray-plane intersection in `KeystaveCameraRig3D.unprojectPointToGround(cx, cy, targetZ)` ([`cameraRig3d.ts`](../../apps/desktop/src/cameraRig3d.ts)) and compute 3D drag deltas from `unprojectPointToGround(curWorld) - unprojectPointToGround(startWorld)`.
  - Share `computeTerritoryCaptionLayout3D` between `drawMinimalTerritoryCaption3D` and `WorldTerritoryHitBox` ([`captions3d.ts`](../../apps/desktop/src/workbench/canvas/captions3d.ts)), invert the 2×2 affine transform `(tx, ty, bx, by)` in `hitTestTerritoryHeaderBox`, and bound 3D node rest hitboxes to actual sculpture + caption bounds (`Math.min(roofY, topY - 26 * scale3d) - 6`).

### [PIT-20] Intra-territory node collisions (`Math.floor(localIdx / 2)`) and fixed-gap territory overlaps across layout algorithms
- **Cause**:
  1. Computing `rowInLayer = Math.floor(localIdx / 2)` per node in isolation inside `dag_layered` assigns the exact same `(layerCol, rowInLayer)` to any pair of consecutive nodes `(2k, 2k+1)` that map to the same causal column (e.g., `decision` + `outcome`, multiple `principle` nodes, or domain-mode types like `canon`/`scene`/`foreshadow` and `metric`/`hypothesis`).
  2. Fixed small arc radii (`rx = 165..185, ry = 96..118`) in `radial_hub` and raw `branchOffY = 112` offsets in `compact_matrix` / `chronological` cause 2D workflow cards (`228×82`) and 3D sculptures to overlap when territories contain 4+ nodes.
  3. Computing territory `(originX, originY)` from hardcoded `gapX / gapY` constants before measuring actual node bounds causes wide 3–4 column DAG territories, tall multi-row territories, multiple `principle` files, and `radial_hub` satellites to overlap adjacent territories.
- **Fix**:
  - Solve both tiers together in `computeProjectSpatialLayout` ([`projectLayout.ts`](../../apps/desktop/src/workbench/layout/projectLayout.ts)): first compute intra-territory node offsets with per-column sequential row indexing, barycenter ordering, adaptive ring/band sizing, and `enforceMinNodeSeparation`; then compute each territory's exact intrinsic bounds (`computeTerritoryIntrinsicBounds`) and place territory origins using dynamic column widths, row heights, and `enforceTerritoryAABBNonOverlap`.

### [PIT-21] Horizontal scroll jitter from `scroll-behavior: smooth` + `wheel` `scrollLeft += delta` and 2s `snapshot_state` poll DOM thrashing
- **Cause**:
  1. Setting `scroll-behavior: smooth` in CSS on `.sidebar-section-header` while assigning `el.scrollLeft += delta` with `ev.preventDefault()` on `60–120Hz` `wheel` events repeatedly cancels and restarts the 250ms CSS smooth-scroll interpolation from velocity `0` against stale mid-flight `scrollLeft` values, AND intercepts native WebKit 120fps GPU-composited trackpad horizontal scrolling (`deltaX`).
  2. Unconditionally calling `syncWorkspaceUi()` (`fileListEl.innerHTML = ...`, `entityContainer.innerHTML = ...` with DiceBear SVG generation, `mutList.innerHTML = ...`) and `pluginHost.syncDynamicDomSlots()` (`btn.innerHTML = ...`) on every 2-second `snapshot_state` poll tears down and recreates sidebar DOM nodes mid-scroll, while `showSidebarHoverTooltip` (`tipEl.innerHTML` followed by `getBoundingClientRect()`) thrashes layout as items pass under the stationary cursor.
- **Fix**:
  - Omit `scroll-behavior: smooth` on `wheel`-scrollable bars (use `overscroll-behavior-x: contain;`), never call `ev.preventDefault()` or manually mutate `scrollLeft` on native horizontal trackpad swipes (`Math.abs(deltaX) >= Math.abs(deltaY)` via `computeHorizontalWheelTranslation`), and avoid nested/duplicate `[data-overflow-x="scroll-hidden"]` `wheel` listeners.
  - Gate 2-second `snapshot_state` polling on `computeSnapshotUiDigest` so unchanged polls skip `syncWorkspaceUi()` and `emitGraphChange()`, diff sidebar list HTML strings (`lastRenderedVaultFileListHtml`, `lastRenderedEntityListHtml`, `lastRenderedMutationListHtml`) and plugin button `dataset.renderedHtml` before touching `innerHTML`, and suppress `#ks-sidebar-tooltip` during active scroll frames (`markSidebarScrolling`).

### [PIT-22] Unselected 3D SDF nodes vanishing due to `premultipliedAlpha: false` `alpha^3` cubing and `isDimmedDoc` misfire
- **Cause**:
  1. Creating the offscreen WebGL2 canvas with `premultipliedAlpha: false` while enabling `gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)` on a cleared `(0, 0, 0, 0)` buffer writes `(color * alpha, alpha^2)`, which `CanvasRenderingContext2D.drawImage` treats as straight alpha and multiplies by `fb.a` again — attenuating any translucent node (`alpha < 1.0`) to `color * alpha^3` (`0.20^3 = 0.008`, effectively invisible).
  2. Setting `SdfNodeSculptureInput.isDimmed = true` when `(Boolean(spotlightSet) && !item.inSpotlight)` immediately flipped `isDimmedDoc = true` on Frame 1 for all unselected nodes, crushing their albedo to monochrome dark gray before ACES filmic toe compression while their 2D-canvas floating captions remained at `0.20` linear opacity.
- **Fix**:
  - Use `premultipliedAlpha: true` with `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)` and premultiplied `fragColor = vec4(color * alpha, alpha)` in `NODE_FRAGMENT_SHADER` ([`sdfStudioRenderer.ts`](../../apps/desktop/src/sdfStudioRenderer.ts)), and scale slab contact AO (`u_nodeColorFocus[i].w`) by the node's opacity.
  - Share a single `compute3DNodeVisualOpacity` (`visualOpacity`, [`nodeRenderModel.ts`](../../apps/desktop/src/workbench/canvas/nodeRenderModel.ts)) between `SdfNodeSculptureInput.opacity` and `drawNodeSandboxCaption3D` `ctx.globalAlpha` ([`nodeCaption3d.ts`](../../apps/desktop/src/workbench/canvas/nodeCaption3d.ts)), and pass `isDimmed: item.isDimmedOtherDoc` strictly for non-active documents in `file` scope (`encodeSdfNodeOpacityAttribute`).

### [PIT-23] Off-center or unframed canvas camera during Right Drawer transitions, open Bottom Dock Layer 2, and async What-If branch switches
- **Cause**:
  1. Reading `canvas.getBoundingClientRect().width` immediately before or right after `expandRightDrawer()` / `closeRightDrawer()` measures the pre-transition `<canvas>` width while `#ks-editor-pane` is still animating (`0px ⇄ var(--drawer-w)`), leaving the focused node or territory `~280px` off-center once the `560px` drawer settles.
  2. Centering vertically at `canvasHeight * 0.5` ignores the `68px` slide-up Bottom Dock Layer 2 (`#aeon-scrubber-dock[data-dock-open="true"]`), allowing lower nodes and newly spawned `what-if/*` swimlanes (`y = maxMainY + 126`) to sit occluded behind the dock.
  3. Looking up target coordinates in `renderedNodeHitBoxes` / `renderedTerritoryHitBoxes` immediately after `await callIpc("set_active_branch" | "create_what_if_branch" | "create_markdown_file")` or right after switching `preview -> canvas` fails (`box === undefined`) because the render loop has not yet painted a frame with the new snapshot, and hardcoding `targetZoom = 0.92` clips multi-territory graphs and `compare-all` What-If comparisons.
- **Fix**:
  - Always resolve viewport dimensions via `resolveSettledCanvasViewportMetrics` ([`sceneBounds.ts`](../../apps/desktop/src/workbench/canvas/sceneBounds.ts)) — computing settled width as `stageRect.width - canvasDrawerVisibleWidth(canvasDrawerState)` (and mutating drawer state *before* invoking `centerCameraOn*` / `focusWhatIfScenarioOnCanvas`) and subtracting `68px` (`BOTTOM_DOCK_OPEN_INSET_PX`) when Bottom Dock Layer 2 is open.
  - Compute target node, territory, entity-thread, and `what-if` swimlane bounds deterministically from `computeProjectSpatialLayout` + `customNodePosMap` + `KeystaveCameraRig3D` (`collectDeterministicSceneWorldGeometry`), scale multi-node/territory/scene bounds with `computeFitCameraTargetForBounds` (`[0.10, 0.92]`), and invoke `focusWhatIfScenarioOnCanvas` (`branch` / `compare-all` / `main`) on every Parallel Deduction entry point.

### [PIT-24] Inline handlers, `eval` or new origins silently broken in release builds
- **Cause**: Release builds (default `custom-protocol` feature) enforce the CSP in [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json): `script-src 'self'` blocks inline `on*=` attributes, `eval` and `new Function`, and `connect-src` only allows Tauri IPC. `pnpm dev` (`cfg(dev)`) does not apply the CSP, so these regressions only show up in `cargo run` / packaged builds.
- **Fix**: Bind events with `addEventListener` in TS, route network calls through host commands (e.g. `byok_proxy_stream`), and add a CSP source only for static assets that genuinely need it. `brand_assets_and_frontend_entry` in `main.rs` fails on inline `onclick=` in `dist/index.html`.

### [PIT-25] Webview calls rejected with "not allowed by ACL"
- **Cause**: `build.rs` declares the app commands, which enables ACL checks for them; a command that is not listed there or not granted in `capabilities/*.json` for the calling window label is rejected, as is any call from a remote origin.
- **Fix**: Add new commands to both `AppManifest::commands` in `build.rs` and the `main-window` capability (`allow-<command-kebab>`), and keep the window label `main`. `desktop_shell::tests` exercises the real ACL on Tauri's mock runtime.
- Core window APIs go through the same check: the top bar's `data-tauri-drag-region` calls `plugin:window|start_dragging` and `internal_toggle_maximize`, so `main-window` grants exactly `core:window:allow-start-dragging` and `core:window:allow-internal-toggle-maximize`. Without them dragging the macOS window by its merged title bar silently fails.

### [PIT-26] Edge comet particles jumping when a node is selected
- **Cause**: The particle position was `(animTick * (base + smoothHighlight * k)) % 1`. `animTick` is the seconds since the frame loop started, so while selection ramps `smoothHighlight` the phase shifts by `animTick * k * Δhighlight`: after a few minutes, one selection fade spins the particle through many laps in a few frames.
- **Fix**: Compute particle phase with `edgeParticlePhaseAt(animTick, phaseOffset)` ([`edgeStyling.ts`](../../apps/desktop/src/workbench/canvas/edgeStyling.ts)): constant `EDGE_PARTICLE_SPEED` and a per-edge offset that does not depend on selection. Let highlight drive only alpha and radius. If a speed must ever vary, integrate the phase per edge (`phase += dt * speed`) instead of multiplying the accumulated clock.

### [PIT-27] 2D canvas (and the 2D ⇄ 3D crossfade) stuttering on larger graphs
- **Cause**: Two whole-scene computations ran per node or per edge on every frame of the 2D renderer, so a 120-node graph cost `~54ms` per 2D frame (`~17fps`) while 3D stayed at `~2ms`; the crossfade renders both layers, so every switch inherited the stall.
  1. `evaluateNodeDecorators(node)` re-hashed the snapshot signature (`computeSnapshotStructuralHash` walks every node's full `content`) for each card: `O(N × scene)` per frame (`~29ms`).
  2. `computeObstacleAware2DSpline` (`O(candidates × obstacles)`) re-ran for every edge every frame even when nothing moved (`~25ms`).
  3. The first switch after launch also paid the inactive dimension's cold layout solve and the SDF shader compile inside the transition (`~46ms` click + `~50ms` first frame).
- **Fix**:
  - Validate per-snapshot plugin caches once per render pass: `createNodeDecoratorResolver()` ([`pluginHostKernel.ts`](../../apps/desktop/src/plugins/pluginHostKernel.ts)) checks the signature once and serves per-node lookups; `drawWorkflowNodeCards2D` creates one resolver per frame.
  - Route 2D edges through `resolveObstacleAware2DSplineMemoized` ([`edgeSplines.ts`](../../apps/desktop/src/workbench/canvas/edgeSplines.ts), `edgeSplineSolveCache2D`): once a route is settled (eased offsets reached it and re-solving returns it again) it re-solves only when `computeEdgeRouteSignature2D` changes (0.5px-quantized endpoints, fan offsets, sides, algorithm, and obstacles inside the edge's routing window), so a settled graph spends no time routing and a hover lift only re-routes nearby edges.
  - Warm the dimension that is not on screen in idle time (`scheduleInactiveViewDimensionPrewarm`, [`dimensionPrewarm.ts`](../../apps/desktop/src/workbench/canvas/dimensionPrewarm.ts)) after every snapshot apply and layout-algorithm change.
  - Never compute a value that depends on the whole scene inside a per-node or per-edge loop of the frame loop; hoist it to once per frame or memoize it behind a cheap signature.
  - Completed in P1/P2 ([`canvas-performance.md`](canvas-performance.md) §5, [PIT-41](#pit-41-per-frame-whole-scene-maps-sorts-and-unbounded-obstacle-routing-freeze-1k10k-graphs), [PIT-43](#pit-43-webgl2-fixed-size-uniform-arrays-offscreen-drawimage-copies-and-immediate-mode-2d-draw-calls)): `SceneStatic` cache, viewport culling, zoom LOD, spatial grid routing, dynamic WebGL2 instance buffers, and single-context instanced GL passes (`gl/*`).

### [PIT-28] Canvas ground missing in the desktop window (assumed native wgpu underlay)
- **Cause**: `drawScreenBackdrop` and `renderSandboxGpuBase3D` skipped their ground under Tauri (`isNativeTauriWindow()`), assuming a native wgpu surface was rendered behind a transparent webview. The host never presents one (the window is opaque and `present_to_surface_view` has no caller), so the desktop canvas showed `.ks-graph-pane`'s flat `#070709` in every theme: no SDF world floor in 3D, and a different 2D ground than the browser build.
- **Fix**:
  - Both canvas passes always paint their own ground; `workbench.test.ts` ("Canvas backdrop paints the theme ground inside the Tauri window") fails if any file under `workbench/canvas/` references `isNativeTauriWindow`.
  - The offscreen `wgpu` renderer is gone too: the host requested a HighPerformance adapter at startup (and failed without one), rendered an unseen frame on every snapshot, and kept the device through lightweight mode. `keystave-renderer` now holds only `SceneView`; M3 gate 4 fails if the crate depends on `wgpu`, `pollster` or `bytemuck`.
  - Only add an underlay assumption together with the host code that presents the surface, and test both.
  - A native canvas was re-evaluated in 2026-11 and set aside for now; the options and the conditions for revisiting them are in [`canvas-performance.md`](canvas-performance.md) Appendix A.

### [PIT-29] Canvas toolbar buttons cut off beside the pinned sidebar and the expanded drawer
- **Cause**: `.pane-tab-bar` lives inside `.ks-graph-pane`, which the drawer squeezes (it is a real-width flex sibling) while the pinned sidebar adds `padding-left: calc(var(--sidebar-width) + 12px)`. With full labels the bar needs ~660px, so at the default 1440px window the theme trigger was cut, and at 1024px most of the right group was. Fixed width breakpoints cannot track this: the space depends on two drag-resizable panels, labels change with the language, and plugins add `canvas.toolbar` buttons.
- **Fix**:
  - `workbench/toolbar/canvasToolbarFit.ts` measures the groups and sets `data-toolbar-density` on the bar to the first of `full` → `compact` (no `.ks-trigger-badge`) → `icons-right` (right group icon-only) → `icons` (every trigger icon-only, `#toggle-project-overview-btn` shows its `.ks-trigger-icon-fallback`) that fits. A `ResizeObserver` on the bar and its groups refits it, coalesced to one `requestAnimationFrame`; observing sizes instead of DOM mutations keeps the frequent same-text label rewrites from triggering a measure.
  - Every collapsible trigger label carries `.ks-trigger-label` (plugin `canvas.toolbar` buttons only when they have an icon, so none goes blank) and is visually hidden, not `display: none`, so screen readers still read it.
  - A new toolbar trigger needs an icon and a `.ks-trigger-label` span, or it cannot collapse.
  - The expanded drawer's shown width is capped so at least `CANVAS_MIN_VISIBLE_WIDTH` (`280px`, `drawerModel.ts`) of canvas stays beside the pinned sidebar, enough for the `icons` density (~230px) plus padding; the dragged width stays the preference. Only a sidebar dragged near its `420px` maximum on a `960px` window, where the drawer's own `300px` minimum wins, still leaves less.

### [PIT-30] Agent replies showing raw Markdown (`**`, `#`, run-on lines) or arriving all at once
- **Cause**: The model's Markdown went straight into `htmlBody` and `innerHTML`, so nothing parsed it, newlines collapsed, and any HTML in the reply rendered live. Separately, every provider call sent `stream: false` through a one-shot `invoke`, and the runtime pushed the whole reply as a single `text_delta` after it arrived, and no caller passed `onStreamingDelta`.
- **Fix**:
  - A model reply is `markdownBody`, rendered only by `renderAgentMarkdown` (`workbench/agent/agentMarkdown.ts`: `marked` with GFM + line breaks). Raw HTML keeps only bare allowlisted tags (the embedded planner's `<p>` / `<code>` / `<ul>` output), and everything else is escaped. Images render as their alt text, because the URL could exfiltrate context. Links render as a non-navigating `.ap-link` with the URL in `title`, because a click would navigate the webview. `htmlBody` stays for trusted, escaped HTML built by workbench code.
  - Requests set `stream: true` and go through `byok_proxy_stream`, which forwards each SSE event over a Tauri `Channel`. `piLlmStream.ts` decodes OpenAI chat chunks (including `reasoning_content` and a leading `<think>` block) and Anthropic events into pi-ai `text_delta` / `thinking_delta` / `toolcall_delta`.
  - `runStreamingAgentTurn` (`agentSkills.ts`) pushes a placeholder message, `patchStreamingAgentMessage` redraws only that element once per animation frame (keeping `<details>` open state and the bottom pin), and `replaceAgentMessage` swaps in the finished message.
  - A configured provider that fails ends the turn with its error (`errorText`), never the embedded planner's canned answer. Failed or aborted assistant turns are left out of the next request.

### [PIT-31] Agent turns reaching the model with no system prompt or tools after a branch switch (pi 1.x)
- **Cause**: Since `@earendil-works/pi-agent-core` 1.x the prompt and tool declarations live in the transcript as a leading `role: "system"` message, and `agent.state.messages = [...]` replaces the whole transcript. A fresh branch session set to `[]` therefore loses both.
- **Fix**: A new branch session starts from `systemBaseline()` (`getCurrentSystemMessage` of the current transcript), and `resetCurrentBranchSession` keeps what `Agent.reset()` leaves (the baseline). The stream function never reads `context.systemPrompt` / `context.tools`; `toProviderContext` folds the transcript's system messages back into them.
- **Build**: pi-ai's root entry loads every provider SDK, so esbuild and Vitest alias `@earendil-works/pi-ai` to `src/piAiBrowserShim.ts`. The alias also captures `@earendil-works/pi-ai/<subpath>`, which is why the shim imports the package's public `./utils/*` files and the plain-data `models.generated.js` by relative `node_modules` path. When upgrading pi, re-check that `pi-agent-core` imports nothing from pi-ai that the shim lacks (`grep 'from "@earendil-works/pi-ai"' node_modules/@earendil-works/pi-agent-core/dist/*.js`).

### [PIT-32] The built-in assistant claims to have changed the vault, but nothing changed (or the wrong branch did)
- **Cause**: The webview tools answered from the HUD snapshot: `keystave_recall` ignored its query, seed, time slice and branch and returned id lists, and `keystave_invalidate` only listed what was already falsified. Neither ever wrote anything. The model had no way to read or edit a document, and on a what-if branch the natural-language weave still wrote mainline Markdown.
- **Fix**: With the desktop host, the assistant's tools go through `agent_tool_call` (`piHostTools.ts`): the same `keystave-core` tools as `keystave mcp`, run against the active project with channel `agent`, plus document read and exact-text edit. Every write is a `mutation_log` entry, and the write card can undo it. The host refuses mainline writes on a what-if branch; there `keystave_upsert` becomes `upsert_what_if_node` steps. `keystave_invalidate` writes only with `apply: true`, so the embedded planner's diagnosis can never falsify the focused node. A new tool that changes the vault must go through the host and return `kind: "write_diff"` details with the `mutationId`.

### [PIT-33] The model answers a canned skill instead of what the user asked
- **Cause**: `answerAgentQuestion` matched keywords (`what-if`, `如果`, `原则`, `总结`, …) and replaced the question with a quick skill's slash command (`/推演`, `/沉淀`, …) before calling the runtime. That suits the embedded planner, which cannot read free text, but a configured model then received a bare slash command and never saw the request: "把 what-if/x 丢弃" turned into a what-if proposal.
- **Fix**: The shortcuts apply only when `piAgentRuntime.hasLlmProvider()` is false. With a model, the user's own words always go through.

### [PIT-34] An external agent's "what-if" step lands in the mainline document, or a node loses its edges
- **Cause**: `UpsertCaseRequest.branch_id` was part of the MCP schema, but `Vault::upsert` never read it, so `keystave_upsert` with `branch_id: "what-if/x"` wove the "sandbox" step into `cases/<id>.md`. The built-in assistant was only safe because its host path refused that. Separately, upsert rewrites an existing node's block whole, so an agent that sent only new text silently dropped the node's edges; the guard against that lived only in the webview.
- **Fix**: `Vault::upsert` routes a non-main `branch_id` into `upsert_into_what_if` (SQLite only, no Markdown, no mutation entry), and `refuse_dropping_edges` refuses an edge-dropping rewrite for every caller (`keystave mcp`, desktop MCP, built-in assistant). Guards that protect vault invariants belong in `keystave-core`, not in one caller.

### [PIT-35] A falsification, capture or new case dated a day that has nothing to do with it
- **Cause**: write paths that receive no date filled one in from a literal: `GraphDb::invalidate_node` used `"2026-10-15"` for a missing `invalidated_at`, and the workbench dated Cmd+K captures, source extractions, what-if steps, simulated agent writes and a new case's starter node with `2026-10-15`, `2026-06-28` or `2026-06-30`. An agent that falsified a node today without a date backdated it, so every `as_of_time` snapshot between that literal and today showed the node falsified and its dependents stale.
- **Fix**: every such default is `keystave_core::local_today()` (local calendar date, the `@YYYY-MM-DD` granularity of case Markdown). `crates/keystave-core/tests/write_dates.rs` and `crates/keystave-renderer/tests/write_dates.rs` fail if a write that names no date is not dated today. Never write a calendar literal into a non-test write path.

### [PIT-36] The time scrubber shows what had happened, not what was known
- **Cause**: no write set a node's transaction time. `recorded_at` fell back to the event time, so a fact an agent learned today about last January appeared in every snapshot since January, and the "state of knowledge" at a past `as_of_time` was really the state of events. A rewrite also dropped an explicit `(recorded @…)` modifier, because the woven line came only from the caller's input.
- **Fix**: every write through Keystave resolves `recorded_at` with `keystave_core::resolve_recorded_at`: a caller's value wins, a new node is recorded today, a rewritten node keeps its first date (`Vault::upsert` reads it from the previous Markdown, what-if steps from SQLite). The AST writes `(recorded @…)` only when it differs from `@<event_time>`. `crates/keystave-core/tests/write_dates.rs` covers new, same-day, rewritten, hand-written and what-if nodes. A test fixture that means "known since it happened" must set `recorded_at` explicitly.

### [PIT-37] A write with no target lands in the starter sample
- **Cause**: workbench writes whose caller named no case, pivot or derivation fell back to the starter sample's ids (`2025-w-partnership`, `#f-101`, `#prin-001`). Once the user deleted the sample, Cmd+K-like paths recreated it, what-if seeds linked to a principle that did not exist, and distilled principles claimed to derive from a stranger's case.
- **Fix**: `WorkbenchController::implicit_target_case` (open case, else first case, else `inbox-dump`) is the only fallback; a missing pivot gives a branch without one, a missing derivation stays empty, and `Vault::upsert_what_if_node` refuses a step when no case exists. `crates/keystave-renderer/tests/implicit_targets.rs` runs these paths in a vault without cases and fails on any sample id. Never use a sample id as a fallback target.
- **HUD side**: the same fallbacks lived in `whatIfControls.ts`, `whatIfModals.ts`, `diffAndWhatIf.ts`, `createDocModal.ts`, `citationModel.ts` and the canned planner in `piAgentRuntime.ts`; a missing pivot, case or citation is now empty. `workbench.test.ts` ("HUD runtime code never falls back to the starter sample's ids") scans runtime sources outside the browser-preview mock in `ipc.ts`.
- **The sample itself** is no longer seeded: `Vault::init` writes a tutorial case instead, and the former sample is test-only (`keystave_core::fixtures`, `test-fixtures` feature).

### [PIT-38] A file saved in another editor never reaches the canvas
- **Cause**: `VaultWatcher` existed but nothing started it (and it opened a second `Vault` of its own), so edits made in Obsidian, VS Code or by `git pull` reached the index only on the next MCP call, project switch or rebuild, and the controller's in-memory scene not even then. `sync_all` walked only existing files, so a deleted case stayed indexed until a rebuild (which would also drop the SQLite-only what-if branches). And a principles file without principles never recorded its hash, so every `sync_all` re-indexed it as changed.
- **Fix**: the host starts `TauriHostBridge::watch_vault`; `VaultWatcher` only observes and hands debounced document batches to `WorkbenchController::sync_external_changes`, which syncs the active project and recomputes the scene. `sync_all` forgets documents whose file is gone (`GraphDb::forget_document`), and `principle_docs` stores one hash per principles file. Tests: `keystave-core/tests/external_edits.rs`, `keystave-renderer/tests/external_edits.rs`, and the host's `a_case_saved_in_another_editor_reaches_the_snapshot`.

### [PIT-39] A thinking model fails on the request after its first tool call
- **Cause**: `buildOpenAiChatRequest` replayed an assistant tool call with its text and `tool_calls` but dropped the thinking block. DeepSeek's thinking mode requires the earlier `reasoning_content` back on every later request that declares tools and answers HTTP 400 otherwise (Kimi and Qwen behave alike), so an agent turn on such a model stopped right after its first tool (for example 提炼为节点 after `keystave_read_document`). Through a gateway the refusal can surface as a generic upstream error. Separately, a briefly overloaded provider ended the turn on the first failure.
- **Fix**: assistant messages carry `reasoning_content` whenever their thinking is non-empty (never an empty field, which strict endpoints reject). A failure before anything streamed is retried twice when `isTransientProviderError` calls it transient (408 / 409 / 425 / 429 / 5xx / 529, overloaded, rate limit, timeout, dropped connection); other 4xx are reported at once, and nothing is retried once text has streamed. `piLlmStream.test.ts` covers the replay ("a thinking model's reasoning is sent back with its tool call") and the retry rules.

### [PIT-40] Agent reply, write card and follow-ups stack with no spacing
- **Cause**: `registerPiWebUiCustomElements` set `style.display = "block"` on each `<pi-*>` light element when it attached. The inline style beat `.ap-msg { display: flex; gap: 10px }`, so the reply, the `已写入 …` card and the follow-up chips touched each other (and the user bubble lost its right alignment).
- **Fix**: the elements are bare `HTMLElement` subclasses; `agent.css` gives them `display: block`, and `.ap-msg` turns a message into a flex column. `workbench.test.ts` ("assistant messages keep their flex gap") fails on any inline `display` in `piWebUiComponents.ts`.

### [PIT-41] Per-frame whole-scene maps, sorts, and unbounded obstacle routing freeze 1k–10k graphs
- **Cause**: Rebuilding scene filters, node structural weights, what-if maps, string-keyed `Map` lookups, full $O(V \log V)$ layer sorts, and $O(E \times V)$ obstacle scans inside `requestAnimationFrame` scaled frame time from `69 ms` (`stress-1k`) to `> 3,200 ms` (`stress-10k`), while hard shader array caps (`MAX_NODES = 256`, `MAX_SLABS = 64`, `u_ao_count = 96`, `u_clear_count = 16`) silently truncated 3D scenes.
- **Fix**:
  - Keep snapshot-derived data in [`sceneStatic.ts`](../../apps/desktop/src/workbench/canvas/sceneStatic.ts) (`getOrBuildSceneStatic`), invalidated only by `(snap.revisions.scene, active_project_id, active_branch_id, scrubber_timestamp, highlighted_entity, active_file_path, canvasScope, showAllWhatIfBranches, foldIdeaNodes)` and per-mode layout keys. Use dense index arrays (`placedNodesByMappedIdx`, `edgeSourceNodeIdx`, `edgeTargetNodeIdx`) and pre-allocated animation slots (`MappedNodeAnimCache`, `EdgeAnimCache2D`, `EdgeAnimCache3D`) instead of per-frame string `Map` lookups or per-node object allocations.
  - Filter by viewport (`viewCulling.ts`) before sorting (`orderItemsByCanvasLayerRank` in `drawOrder.ts`), query obstacles via `UniformSpatialGrid.queryCorridor` (`spatialGrid.ts`), memoize both 2D and 3D routes with `geometryDigest`, and guard obstacle queries behind `ROUTE_BUDGET_MS` (`edgeSplines.ts`).
  - Keep 3D SDF instance buffers dynamic (`sdfStudioRenderer.ts`) and feed unbounded slab/AO fields through `territory_field` and `ao_splat` textures. Covered by `canvasPerf.test.ts`.

### [PIT-42] Background `snapshot_state` polling causes periodic main-thread and host stalls on large vaults
- **Cause**: Calling `dispatch_ipc("snapshot_state")` every `2.2s` ran `vault.sync_all()`, cloned the full `RuntimeSnapshot` (up to `8.5 MB` JSON on `stress-10k`), and hashed every node and edge in `computeSnapshotUiDigest` on the webview main thread even when nothing had changed.
- **Fix**: `WorkbenchController` and `HostState` maintain monotonic `WorkbenchRevisions { scene, files, mutations, config, tray }`. The background timer calls lightweight `peek_revisions` (`~120 B`, no `vault.sync_all()`) and fetches `snapshot_state` only when a revision advances; `computeSnapshotUiDigest` compares `revisions` plus lightweight view fields in $O(1)$, and `dispatch_ipc` returns `{ snapshot_omitted: true, revisions, ... }` when `knownRevisions` matches on view/camera/scrubber/highlight commands and read-only `agent_tool_call`s (`T2.8`). Covered by `canvasPerf.test.ts` ("Revision-based snapshot polling (T1.9)", "Slimmer host snapshots (T2.8)").

### [PIT-43] WebGL2 fixed-size uniform arrays, offscreen `drawImage` copies, and immediate-mode 2D draw calls
- **Cause**:
  1. Fixed-size fragment shader uniform arrays (`u_slabBounds[16]`, `u_nodePosType[96]`) and hard instance buffer caps (`MAX_NODES = 256`, `MAX_SLABS = 64`) either exceeded GLSL uniform register limits or truncated large 3D graphs, while looking up `gl.getUniformLocation` every frame stalled the driver.
  2. Rendering 3D into an offscreen WebGL2 canvas and copying it onto a 2D `<canvas>` via `ctx.drawImage(...)` (and compositing 2D ↔ 3D morphs through `offscreenTransitionCanvas`) forced full-resolution GPU-to-2D surface blits every frame.
  3. Immediate-mode Canvas 2D `fillText` / `stroke` / `fill` calls for hundreds of visible 2D cards, territories, 3D captions, and Bezier edges scaled linearly with visible element count (`~29 ms` on `stress-10k` overview), and `getWhatIfBranchVisualToken("main")` eagerly evaluated `getOrderedWhatIfBranchIds()` ($O(V)$ over all `scene.nodes`) per card.
- **Fix**:
  - Never pass unbounded scene arrays via GLSL uniforms: grow instance VBOs dynamically by powers of two (`nextPowerOfTwoCapacity`), cache uniform locations once per linked program (`SdfProgramSet`), and encode spatial fields into low-resolution FBO textures (`territory_field` quarter-res `RG16F`/`RGBA8` with `gl.MIN`, `ao_splat` half-res `R8`/`RGBA8` with `gl.MAX`).
  - Render directly to the WebGL2 context on `#bitemporal-graph-canvas` (`glContext.ts`, `DEFAULT_CANVAS_RENDERER_MODE = "gl"`, premultiplied alpha `ONE, ONE_MINUS_SRC_ALPHA`), reserve `#ks-canvas-overlay` (`pointer-events: none`) only for expanded detail cards (`smoothExpand > 0.01`) and `over-nodes` plugin overlays, and composite 2D ↔ 3D morphs and theme cross-dissolves through two WebGL2 FBOs (`transitionPass.ts`).
  - Batch 2D cards (`cardPass.ts`), territories (`territoryPass2d.ts`), Bezier edges/particles/chevrons (`edgePass.ts`), and 2D/3D text blocks (`textAtlas.ts` `4096×4096 RG8` + `glyphPass.ts`, capped at `48` new rasterized blocks/frame) into `5–12` instanced WebGL2 draw calls per frame, and fast-path `getWhatIfBranchVisualToken("main")` in `whatIfModel.ts`. Covered by `canvasPerf.test.ts` (`T1.7`–`T2.8`).

### [PIT-44] Canvas horizontal jitter and framebuffer thrashing during right drawer open/close transitions
- **Cause**:
  1. In `canvas` stage mode, `.ks-editor-pane` transitions `width` and `flex-basis` (`0px ⇄ var(--drawer-w)`) over `0.24s` as a flex sibling of `.ks-graph-pane`. In the HTML5 event loop, `requestAnimationFrame` (`renderFrame`) runs **before** `ResizeObserver` callbacks fire, so `getCachedCanvasBoundingRect(canvas)` returned the previous frame's width $W_{t-1}$ while CSS `width: 100%` on `#bitemporal-graph-canvas` and `#ks-canvas-overlay` stretched/squashed the $W_{t-1}$-wide WebGL2 framebuffer into the current frame's CSS width $W_t$ (a `60px–100px` horizontal compression jump on the steep frames of `cubic-bezier(0.22, 1, 0.36, 1)`).
  2. `CanvasGlRuntime.syncCanvasDimensions` rounded physical dimensions with `Math.floor(pixelWidth)` whereas `SdfStudioRenderer.ensureContext` used `Math.round(pixelWidth)` on the same `mainCanvas`, reallocating and clearing the WebGL2 default framebuffer twice inside the same frame whenever `rect.width * dpr` had a fractional part $\ge 0.5$, while resizing `mainCanvas.width` and `territory_field` / `ao_splat` FBOs 15 times across the `240ms` transition.
  3. Calling `wb.editorView.focus()` inside `jumpToEditorLine` on normal canvas node clicks or before `expandRightDrawer()` triggered native focus-scroll on ancestor `overflow: hidden` containers while `.ks-editor-pane` was still `0px` wide.
- **Fix**:
  - Round physical dimensions with `Math.max(1, Math.round(...))` across `glContext.ts`, `sdfStudioRenderer.ts`, `cardPass.ts`, `glyphPass.ts`, and `frameLoop.ts`, and lock `mainCanvas.style.width = "${w / dpr}px"` / `overlayCanvas.style.width = "${w / dpr}px"` so the CSS display box of `<canvas>` is always 1:1 with its backing buffer (`w / dpr`) while `.graph-canvas-wrap` (`overflow: hidden`) clips the right edge.
  - Arm `wb.drawerTransitionHoldUntilMs` (`260ms`) in `applyRightDrawerState` (`rightDrawer.ts`) when `wb.canvasDrawerState` toggles in `canvas` mode (cleared on `#ks-editor-pane` `transitionend` in `sceneBounds.ts`), holding `getCachedCanvasBoundingRect` at the full stage width (`Math.max(cachedCanvasRect.width, cachedStageWidth)`) throughout the `240ms` transition and subtracting the target drawer width in `clampExpandedCardBoxInWorld` (`expandedCard.ts`).
  - Set `wb.canvasRectNeedsSync = true` in `syncCanvasDrawerWidth` (`drawerMetrics.ts`) so live grip drags refresh `cachedCanvasRect` before `renderFrame`, expand the drawer before `jumpToEditorLine` in `selectNodeOnCanvas`, and focus `wb.editorView` only when `focusEditor` is explicitly true or in `preview` stage mode.



