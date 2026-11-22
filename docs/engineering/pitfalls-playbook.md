# Pitfalls Playbook

Bugs that came back more than once, and the rules that keep them fixed. Each entry gives the symptom, its cause, the rule (linking the doc that owns the behavior) and the test that fails if it regresses, or "None". A new recurring bug gets the next free id (PIT-48); code, tests and docs cite these ids, so they are never renumbered, merged or reused.

| Id | Area | Symptom (short) |
| :--- | :--- | :--- |
| PIT-01 | build | `cargo` fails or ships a stale UI after a HUD edit |
| PIT-02 | HUD | Tests pass against markup the app does not serve |
| PIT-03 | HUD | Dropdown menus clipped by the top bar |
| PIT-04 | HUD | Native select chevron cramped |
| PIT-05 | HUD | Path shown without its project, or IPC given a prefixed path |
| PIT-06 | drawer | Drawer text re-wraps during open/close |
| PIT-07 | HUD | Shadow jumps instead of fading |
| PIT-08 | canvas | Text jumps or re-wraps while zooming |
| PIT-09 | canvas | 2.5D territory title floats off its base |
| PIT-10 | canvas | Node drag or zoom drifts from the cursor |
| PIT-11 | editor | Scrolled text shows through the gutter |
| PIT-12 | drawer | Temporary drawer cannot be dismissed |
| PIT-13 | HUD | Menu hover pill stops after a re-render |
| PIT-14 | HUD | Every settings tab shows the BYOK pane |
| PIT-15 | canvas | 3D slabs sliced; particles and dots flicker |
| PIT-16 | canvas | Moiré bands, folding horizon, or 3D nodes cut after a turn |
| PIT-17 | canvas | Reset view after a far pan is off-center |
| PIT-18 | HUD | Bright dock borders, offset playhead, growing track |
| PIT-19 | canvas | 3D territory title drag misses the pill |
| PIT-20 | canvas | Nodes or territories overlap |
| PIT-21 | perf | Sidebar scroll stutters; sidebar flickers on polls |
| PIT-22 | canvas | Unselected 3D nodes almost vanish |
| PIT-23 | canvas | Focus target off-center or behind the dock |
| PIT-24 | IPC/security | Inline handlers or `eval` break only in release |
| PIT-25 | IPC/security | Webview call "not allowed by ACL" |
| PIT-26 | canvas | Edge particles jump on selection |
| PIT-27 | perf | 2D canvas and 2D ⇄ 3D switch stutter |
| PIT-28 | canvas | Canvas ground missing in the desktop window |
| PIT-29 | HUD | Canvas toolbar buttons cut off |
| PIT-30 | assistant | Raw Markdown, or replies arrive all at once |
| PIT-31 | assistant | No system prompt or tools after a branch switch |
| PIT-32 | assistant | Assistant claims a change that never happened |
| PIT-33 | assistant | Canned skill answers instead of the question |
| PIT-34 | MCP | What-if step in mainline Markdown; node loses edges |
| PIT-35 | storage/time | Undated write stamped with an unrelated day |
| PIT-36 | storage/time | Scrubber shows what happened, not what was known |
| PIT-37 | storage/time | Untargeted write lands in the starter sample |
| PIT-38 | storage/time | External edit never reaches the canvas |
| PIT-39 | assistant | Thinking model fails after its first tool call |
| PIT-40 | assistant | Message parts stack with no spacing |
| PIT-41 | perf | Per-frame whole-scene work freezes 1k–10k graphs |
| PIT-42 | perf | Snapshot polling stalls on large vaults |
| PIT-43 | perf | Uniform caps and immediate-mode draws limit large graphs |
| PIT-44 | drawer | Canvas jitters during drawer open/close |
| PIT-45 | build | `pnpm dev` or `cargo` fails linking `_anon.*.llvm.*` symbols |
| PIT-46 | HUD | Dragging timeline, canvas or sliders selects page text |
| PIT-47 | HUD | Clicking inside a popover or droplist closes its parent dock |

## Build and HUD shell

### [PIT-01] `cargo test` or `cargo clippy` fails, or the app shows an old UI, after a HUD edit
- **Cause**: `tauri::generate_context!()` (`desktop_shell.rs`) embeds `apps/desktop/dist/` at compile time (`frontendDist` in `tauri.conf.json`); only `pnpm dev` loads live sources, through a `cfg(dev)` host with `--dev-url`.
- **Rule**: After editing `apps/desktop/src/` or `apps/desktop/index.html`, run `pnpm --filter @keystave/desktop run build` before any `cargo` command ([host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Guard**: None for a stale bundle; a missing one fails compilation (`brand_assets_and_frontend_entry` in `apps/desktop/src-tauri/src/main.rs` includes `dist/index.html`).

### [PIT-45] `pnpm dev` or `cargo` fails at link time with undefined `_anon.*.llvm.*` symbols
- **Cause**: With `opt-level = 1` and Cargo's default `lto = false`, `rustc` runs intra-crate ThinLTO across the incremental codegen units; an incremental rebuild can emit a new `.llvm.<hash>` suffix in a recompiled unit while reusing importing `.rcgu.o` units that still reference the previous hash.
- **Rule**: Keep `lto = "off"` on `[profile.dev]` and `[profile.test]` in `Cargo.toml` whenever `opt-level >= 1` ([host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Guard**: `workbench.test.ts` "Cargo dev and test profiles disable intra-crate ThinLTO (PIT-45)".

### [PIT-02] HUD tests pass against markup the app does not serve
- **Cause**: A copy of the HUD markup used as a test fixture drifts from the page the window loads, so green tests prove nothing.
- **Rule**: Each piece of markup has one source, `index.html` or a migrated panel's React component, and tests assert that source. Snapshot-derived attributes come from pure functions the runtime and tests both call (`byokModel.ts`, `trayModel.ts`) ([hud-shell.md](../modules/hud-shell.md)).
- **Guard**: `workbench.test.ts` asserts `INDEX_HTML` (e.g. "index.html HUD has the unified Preview/Canvas toggle, …") and calls the pure functions ("MCP-first Hijack View dims AI Copilot …", "Built-in Headless MCP Server, …"). Nothing fails if a copy is added.

### [PIT-03] Dropdown menus clipped inside the top bar
- **Cause**: `.ks-topbar` sets `overflow-x: auto; overflow-y: hidden`, clipping absolutely positioned child menus.
- **Rule**: Render select menus in the fixed singleton `#ks-custom-select-portal` on `document.body`, placed from the trigger's `getBoundingClientRect()` (`customSelect.ts`) ([hud-shell.md](../modules/hud-shell.md)).
- **Guard**: None.

### [PIT-04] Native `<select>` chevron cramped against the border or under the text
- **Cause**: The OS select appearance puts the arrow flush against the border or under long labels.
- **Rule**: Use `appearance: none`, an SVG chevron background inset about `10px` from the right and `padding-right` of `28px`–`34px`, then enhance with `.ks-custom-select` ([DESIGN.md](../../DESIGN.md)).
- **Guard**: None.

### [PIT-05] A path shown without its project, or IPC given a project-prefixed path
- **Cause**: Each project is an isolated vault: a bare `cases/<slug>.md` is ambiguous to the user, while IPC resolves `rel_path` against the active project root.
- **Rule**: Show documents under the active project's display label via `vaultPathLabel(activeProjectDisplayLabel(wb.SNAP), relPath)` (new-document path preview, `data-scoped-path`, tab tooltip, overview cards); pass IPC the bare `rel_path` (`data-rel-path`) ([hud-shell.md](../modules/hud-shell.md), [storage-and-schema.md](../architecture/storage-and-schema.md)).
- **Guard**: `workbench.test.ts` "Sidebar local directory filter pills and zero-indent flat file list (Option C)".

### [PIT-07] A shadow jumps instead of fading
- **Cause**: CSS cannot interpolate between `box-shadow: none` and a list with `inset` entries, or between lists of different shape.
- **Rule**: Declare the same shadow list (count, order, `inset` positions) in both states, with alpha `0` at rest ([DESIGN.md › Shadow transitions](../../DESIGN.md#shadow-transitions)).
- **Guard**: None.

### [PIT-13] The menu hover pill stops moving after a menu re-renders
- **Cause**: A handler that captured the pill once keeps a detached node after the portal's `innerHTML` is replaced.
- **Rule**: Resolve the pill on every move (`ensureMenuHoverPill`) and snap it to the selected item without a transition on open (`snapMenuHoverPillToItem`, `customSelect.ts`) ([DESIGN.md › Selects and menus](../../DESIGN.md#selects-and-menus)).
- **Guard**: None.

### [PIT-14] Every settings tab shows the BYOK pane too
- **Cause**: `#settings-byok-section` is both `.ks-settings-pane` and `.ks-settings-section`; a later `display: flex` of equal specificity beat `.ks-settings-pane { display: none }`.
- **Rule**: Keep `.ks-settings-pane { display: none !important }` plus one `display: flex !important` rule per `data-active-settings-tab` (`settings.css`), no `display` on `.ks-settings-section`, and `hidden` set by `setActiveSettingsTab` ([hud-shell.md](../modules/hud-shell.md)).
- **Guard**: None for the CSS; "index.html HUD has the unified Preview/Canvas toggle, …" asserts the initial `hidden` attributes.

### [PIT-18] Bright dock borders, a playhead offset from the clicked tick, or a growing timeline track
- **Cause**: An undefined custom property (`var(--border-subtle)` missing from `:root`) makes `border-color` fall back to bright `currentColor`. A clickable range input with `Math.round(ratio * (N - 1))`, `minmax(112px, 1fr)` columns and unclamped tick subtitles misplaced the playhead and grew the track.
- **Rule**: Define every token in `tokens.css` before use. Unzoomed card ticks use `repeat(N, minmax(0, 1fr))` (`full` / `compact` tiers; `< 42px` switches to `spectrum`), `#time-scrubber-input` keeps `pointer-events: none`, pointer ratios map through `resolveTimelineTickIndexFromViewport` / `resolveTimelineTickIndexFromRatio` (`Math.floor(ratio * N)`), and the track stays `52px` with two-line subtitles in `full` mode ([timeline-and-what-if.md](../modules/timeline-and-what-if.md)).
- **Guard**: `workbench.test.ts` "Unified #scope-toggle-btn …" (tick index and playhead functions); the CSS has none.

### [PIT-21] Sidebar horizontal scroll stutters, and the sidebar flickers every few seconds
- **Cause**: `scroll-behavior: smooth` with `scrollLeft += delta` per wheel event restarts the scroll, and `preventDefault` breaks native trackpad swipes. Rewriting sidebar `innerHTML` on every poll rebuilds the DOM mid-scroll.
- **Rule**: No smooth scrolling on wheel-scrolled bars; translate only vertical wheel input (`computeHorizontalWheelTranslation`). Skip unchanged polls (`computeSnapshotUiDigest`, PIT-42), compare list HTML before writing it, and hide `#ks-sidebar-tooltip` while scrolling ([hud-shell.md](../modules/hud-shell.md)).
- **Guard**: `workbench.test.ts` "Docs tab header overflow scroll, …".

### [PIT-29] Canvas toolbar buttons cut off beside the pinned sidebar and the drawer
- **Cause**: The toolbar's room depends on two resizable panels, the language and plugin buttons, so fixed breakpoints cannot fit it.
- **Rule**: `canvasToolbarFit.ts` measures the bar and sets `data-toolbar-density` to the first of `full`, `compact`, `icons-right`, `icons` that fits; every collapsible trigger needs an icon and a `.ks-trigger-label`. The expanded drawer leaves `CANVAS_MIN_VISIBLE_WIDTH` of canvas ([hud-shell.md](../modules/hud-shell.md), [drawer-and-editor.md](../modules/drawer-and-editor.md)).
- **Guard**: `workbench.test.ts` "canvas toolbar drops badges, then labels, …" and "expanded drawer leaves the canvas room for its toolbar beside the pinned sidebar".

### [PIT-46] Dragging the timeline, canvas, resize grips or sliders selects text across the HUD
- **Cause**: A `mousedown` without `preventDefault()` lets WebKit start a DOM range selection (or extend an earlier editor/drawer selection on `Shift`+drag) once the pointer crosses into `.drawer-full-body` (`user-select: auto`), and a `window` `blur` mid-drag skips `mouseup`, leaving drag classes stuck.
- **Rule**: Every custom drag (`timelineControls.ts`, `pointerDrag.ts`, `leftSidebar.ts`, `documentDrawer.ts`) calls `preventDefault()` on `mousedown` (blurring any prior non-canvas `activeElement` in `wireCanvasMouseDown`), locks `body` with its drag class (`ks-timeline-dragging`, `ks-canvas-dragging`, `ks-drawer-resizing`) and clears it on both `mouseup` and `window` `blur`. Non-prose chrome and `<label>` rows around range sliders set `user-select: none`, while `.cm-editor`, `.doc-diff-body`, assistant prose and text inputs stay selectable ([hud-shell.md](../modules/hud-shell.md), [timeline-and-what-if.md](../modules/timeline-and-what-if.md), [canvas.md](../modules/canvas.md)).
- **Guard**: `workbench.test.ts` "custom drag gestures suppress native DOM text selection and clean up on blur (PIT-46)"; `drawerInput.test.tsx` "clicking or Shift-dragging the canvas, timeline or grip prevents DOM range selection and cleans up on blur (PIT-46)".

### [PIT-47] Clicking inside a popover or droplist closes its parent dock
- **Cause**: A bubbling `mousedown` inside `#timeline-more-menu` hit `#aeon-scrubber-dock`, which re-ran `refreshTimelineRulerLayout` and rewrote `menuEl.innerHTML`, detaching `ev.target` before `document`'s outside-`mousedown` listener checked `contains(target)` (`false`)—closing both the menu and the dock and preventing `click` from firing.
- **Rule**: Update open menu items in place when structure is unchanged (`renderTimelineMoreMenuContent`), re-layout the timeline ruler only on a closed → open transition (`applyBottomDockOpenState`), and check `eventTargetsElement(ev, container)` (`ev.composedPath()` before `contains`) in document outside-click handlers ([timeline-and-what-if.md](../modules/timeline-and-what-if.md), [hud-shell.md](../modules/hud-shell.md)).
- **Guard**: `timelineTransport.test.tsx` "real bubbling mousedown -> mouseup -> click inside #timeline-more-menu keeps dock and menu open (PIT-47)".

## Drawer and editor

### [PIT-06] Drawer text re-wraps on every frame while the right drawer opens or closes
- **Cause**: `#ks-editor-pane` animates `width` between `0px` and `var(--drawer-w)`; content that follows the animated width re-wraps each frame.
- **Rule**: In `canvas` mode `.drawer-head` and `.drawer-full-body` stay at `var(--drawer-w)` (`width`, `min-width`, `max-width`), so only the pane's clip changes; the canvas side is PIT-44 ([drawer-and-editor.md](../modules/drawer-and-editor.md)).
- **Guard**: None.

### [PIT-11] Scrolled editor text shows through the line-number gutter
- **Cause**: `.cm-gutters` is sticky at `left: 0` over a horizontally scrolling `.cm-scroller`; a transparent gutter or any space to its left shows scrolled text.
- **Rule**: Paint `.cm-gutters` with the opaque `var(--bg-drawer)`, keep `.cm-scroller` left padding at `0` and the document view flush left, and put spacing inside the gutter ([drawer-and-editor.md](../modules/drawer-and-editor.md)).
- **Guard**: None.

### [PIT-12] A temporary right drawer cannot be dismissed by click-away or shortcut
- **Cause**: An open-only shortcut and click handlers that ignore the expand mode leave a `temporary` drawer stuck open.
- **Rule**: `Cmd+K` / `Cmd+J` toggle the assistant (`toggleAgentPanel`), closing the drawer in either mode while it shows the assistant. A `temporary` drawer also closes on `Esc`, on any mousedown outside it (canvas node hits and pan starts included) and on a grip click; a `pinned` one ignores those ([drawer-and-editor.md](../modules/drawer-and-editor.md)).
- **Guard**: `workbench.test.ts` "Unified #scope-toggle-btn …" (`stepRightDrawerState`) and the `data-drawer-dismiss` contract in "index.html HUD has the unified Preview/Canvas toggle, …"; the key and mouse wiring has none.

### [PIT-44] Canvas jitters and reallocates its framebuffer while the right drawer opens or closes
- **Cause**: `requestAnimationFrame` runs before `ResizeObserver`, so each frame drew a buffer sized for the previous width that CSS stretched; two passes rounded the backing size differently and reallocated it twice per frame. Focusing the still `0px` wide editor also scrolled its ancestors.
- **Rule**: Round backing sizes with `Math.max(1, Math.round(...))` and set canvas CSS width to `buffer / dpr`. Change drawer state only through `applyRightDrawerState`, which arms `wb.drawerTransitionHoldUntilMs` so the canvas keeps the full stage width until the transition ends; focus the editor only when asked or in `preview` ([drawer-and-editor.md](../modules/drawer-and-editor.md), [canvas.md](../modules/canvas.md)).
- **Guard**: `canvasPerf.test.ts` "rounds physical canvas dimensions consistently, …"; `workbench.test.ts` "frameLoop.ts reads cached canvas bounds …". The focus rule has none.

## Canvas rendering and interaction

### [PIT-08] Canvas text jumps in size or re-wraps while zooming
- **Cause**: Scaling font sizes in screen space (`Math.round(fontSize * zoom)`) changes glyphs in steps and moves CJK line breaks.
- **Rule**: Lay out and wrap text in world units (`wrapCjkTextCached`) and let the camera transform or the GL zoom uniform scale it; the text atlas re-rasterizes per zoom bucket but keeps world-unit line breaks ([canvas.md](../modules/canvas.md)).
- **Guard**: Partial: `canvasPerf.test.ts` "builds distinct keys across font size, maxWidth, maxLines, and zoom*dpr buckets".

### [PIT-09] A 2.5D territory's title bar floats off its tilted base
- **Cause**: A title pill drawn in flat screen space over a projected base breaks the perspective.
- **Rule**: Draw what lies on a territory through the affine basis `computeTerritoryCaptionLayout3D` (`captions3d.ts`) derives from the projected plane; only volumetric 3D billboards it. Hit-test the same layout (PIT-19) ([canvas.md](../modules/canvas.md)).
- **Guard**: `canvasPerf.test.ts` "renders 3D territory captions and node rest caption pills …"; `workbench.test.ts` "3D What-If swimlane planar title tilt (Z = 1.2), …".

### [PIT-10] A dragged 2.5D node, or zoom, drifts away from the cursor
- **Cause**: Adding a screen delta to world coordinates ignores yaw, pitch and perspective; interpolating zoom without re-anchoring pan moves the point under the cursor.
- **Rule**: Convert drags by unprojecting start and current cursor onto the ground (`unprojectPointToGround`, or `unprojectScreenDeltaAt3DPoint` in volumetric 3D). Step zoom with `stepCriticallyDampedZoomSpring` (`cameraRig3d.ts`), which pivots pan around the cursor each frame ([canvas.md](../modules/canvas.md)).
- **Guard**: `workbench.test.ts` "Critically-damped log-zoom spring …" and "KeystaveCameraRig3D (Plan B 4x4 Mat4) …".

### [PIT-15] 3D slabs or nodes sliced near the canvas bottom; particles and grid dots flicker during zoom and pan
- **Cause**: A raymarch started a fixed distance before the view plane leaves near geometry behind the ray origin. Clock-times-variable-speed animation, motion-gated visibility and rounded dot spacing jump while the camera moves.
- **Rule**: Start rays at the object's bounds entry (the node shader's ray-AABB test) and intersect flat surfaces analytically (PIT-16). Keep particle speed constant (PIT-26) and space backdrop dots at the unrounded `worldStep * zoom` ([canvas.md](../modules/canvas.md)).
- **Guard**: Partial: `workbench.test.ts` "GPU SDF Raymarching Studio Renderer …" (ray reconstruction); dot spacing has none.

### [PIT-16] Moiré bands on territory slabs, a folding horizon when the pitch changes, or 3D nodes that stay hidden after a turn
- **Cause**: Sphere tracing a flat slab at grazing angles runs out of steps on alternating pixels. Unprojecting points near the perspective horizon (small `wClip`) yields huge coordinates that fold. A fixed eye distance from the fixed look-at left part of a large scene behind the eye after a turn, and zoom only scales the projected canvas, so zooming out never brought those nodes back.
- **Rule**: Intersect slab and floor planes analytically (`SLAB_FRAGMENT_TEMPLATE`, `sdfStudioRenderer.ts`), never by iterative tracing, and cut points beyond `HORIZON_MIN_WCLIP_3D` (`viewCulling.ts`) before using their unprojection. Every 3D rig gets the scene reach (`sceneReach`, from `measureLayoutSceneReach3D`), so `resolveSandboxFocalDistance` puts the eye behind the whole scene ([canvas.md](../modules/canvas.md)).
- **Guard**: `canvasPerf.test.ts` "culls 2D boxes, screen-crossing Bezier edges, and 3D near-horizon nodes …" and "keeps a wide 3D scene in front of the eye at every yaw …"; the slab shader has none.

### [PIT-17] Resetting the view after panning far away leaves the scene off-center
- **Cause**: Framing with cursor-anchored zoom or orbit pan compensation still on drifts the target; a fixed target pan ignores canvas and scene size; an unbounded clamp drags the expanded card across the world.
- **Rule**: Framing calls (`cameraFocus.ts`) disable `wb.zoomPivotAroundCursor`, set `wb.isCameraResettingOrbit`, and target `computeSceneTargetWorldBounds`; `clampExpandedCardBoxInWorld` shifts a card at most `0.52` of its size. Reset is `#canvas-zoom-label` or `Cmd+0` ([canvas.md](../modules/canvas.md)).
- **Guard**: `workbench.test.ts` "Unified #scope-toggle-btn …" (reset and card clamp) and "Deterministic settled-viewport fit-framing …".

### [PIT-19] Dragging a 3D territory by its title misses the pill, more so when zoomed or off-center
- **Cause**: An orthographic unprojection ignores perspective foreshortening, and hit-testing a ground strip instead of the drawn pill's affine frame drifts from the render.
- **Rule**: Unproject with `KeystaveCameraRig3D.unprojectPointToGround` and take drag deltas between two unprojected points; hit-test titles by inverting the `computeTerritoryCaptionLayout3D` basis (`hitTestTerritoryHeaderBox`) ([canvas.md](../modules/canvas.md)).
- **Guard**: `workbench.test.ts` "Unified #scope-toggle-btn …" (unprojection round trip, header hit test); `canvasPerf.test.ts` "renders 3D territory captions … preserving PIT-19 affine hit boxes".

### [PIT-20] Nodes inside a territory, or whole territories, overlap
- **Cause**: Per-node rows (`Math.floor(localIdx / 2)`) collide within one causal column, fixed radii do not grow with node count, and territory origins placed from fixed gaps ignore measured contents.
- **Rule**: `computeProjectSpatialLayout` (`projectLayout.ts`) places node offsets first (`enforceMinNodeSeparation`), then territories from measured bounds with `enforceTerritoryAABBNonOverlap` ([canvas.md](../modules/canvas.md)).
- **Guard**: `workbench.test.ts` "Unified #scope-toggle-btn …" (no overlap for any layout algorithm in 2D or 3D).

### [PIT-22] Unselected 3D nodes almost vanish when one node is selected
- **Cause**: `premultipliedAlpha: false` with `SRC_ALPHA` blending composites as straight alpha, leaving translucent nodes near `alpha³`. Dimming every non-spotlit node as "another document" also crushed its colour.
- **Rule**: Use `premultipliedAlpha: true`, `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)` and premultiplied output; take node and caption opacity from `compute3DNodeVisualOpacity` and dim only non-active documents in file scope ([canvas.md](../modules/canvas.md)).
- **Guard**: `workbench.test.ts` "3D node selection keeps unselected nodes visible …"; the blend setup has none.

### [PIT-23] Focusing a node, territory or what-if branch leaves it off-center or behind the dock
- **Cause**: The canvas was measured mid drawer transition, centering ignored the open dock, hit boxes were read before a frame with the new snapshot existed, and a fixed zoom clipped large scenes.
- **Rule**: Take the viewport from `resolveSettledCanvasViewportMetrics` (`sceneBounds.ts`: target drawer width, pinned sidebar, open dock), targets from layout geometry rather than hit boxes, and zoom from `computeFitCameraTargetForBounds` ([canvas.md](../modules/canvas.md), [timeline-and-what-if.md](../modules/timeline-and-what-if.md)).
- **Guard**: `workbench.test.ts` "Deterministic settled-viewport fit-framing …".

### [PIT-26] Edge comet particles jump when a node is selected
- **Cause**: The phase was `(animTick * (base + highlight * k)) % 1`; with a session-long `animTick`, a highlight change shifts the phase by many laps.
- **Rule**: Use `edgeParticlePhaseAt` (`edgeStyling.ts`: constant `EDGE_PARTICLE_SPEED`, per-edge offset); highlight drives only alpha and radius. A varying speed is integrated per edge, never multiplied into the clock ([canvas.md](../modules/canvas.md)).
- **Guard**: `canvasPerf.test.ts` "buckets edges into 8 / 16 / 32 segment tiers … (PIT-26)"; `workbench.test.ts` "edge shaders and edgePass keep particle speed independent of highlight (PIT-26, T2.2)".

### [PIT-28] Canvas ground missing in the desktop window
- **Cause**: The canvas skipped its ground under Tauri, assuming a native GPU surface behind the webview that the host never presents.
- **Rule**: Both canvas modes always paint their ground. The host holds no GPU resources: no `wgpu` or other GPU crate in `keystave-renderer`, and an underlay assumption only together with host code that presents it ([canvas.md](../modules/canvas.md), [host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Why WebView canvas + headless Rust host**: Rust→WASM drops native SQLite WAL/FTS5, filesystem watching, the OS tray, and `POST /api/mcp`; a native `wgpu` surface under a transparent WebView introduces cross-OS compositing drift, frame-latency desync, and split hit-testing; pure native Rust GUI drops CodeMirror 6 CJK/IME editing and CSS typography.
- **Guard**: `workbench.test.ts` "Canvas backdrop paints the theme ground inside the Tauri window"; `m3_acceptance.rs` `m3_exit_gate_4_the_host_holds_no_gpu`.

## Performance

### [PIT-27] The 2D canvas, and the 2D ⇄ 3D switch, stutter on larger graphs
- **Cause**: Per-card plugin decorators re-hashed the whole snapshot and every edge route re-solved each frame; the first switch also paid a cold layout and shader compile.
- **Rule**: Never compute a whole-scene value inside a per-node or per-edge loop; hoist it per frame or memoize it behind a signature (`createNodeDecoratorResolver`, `resolveObstacleAware2DSplineMemoized`), and prewarm the hidden dimension in idle time (`dimensionPrewarm.ts`) ([canvas.md](../modules/canvas.md), [plugin-kernel.md](../modules/plugin-kernel.md)).
- **Guard**: `pluginSystem.test.ts` "Snapshot-level memoization caches …"; `workbench.test.ts` "2D edge routing memo re-solves only when the edge or a nearby obstacle moves" and "Deterministic settled-viewport fit-framing …" (prewarm).

### [PIT-41] Per-frame whole-scene maps, sorts and unbounded obstacle routing freeze 1k–10k graphs
- **Cause**: Scene maps, full layer sorts and every-node obstacle scans ran inside `requestAnimationFrame`, and fixed shader array caps truncated large 3D scenes.
- **Rule**: Keep snapshot-derived data in `SceneStatic` (`sceneStatic.ts`), cull to the viewport before sorting, route through the spatial grid (`spatialGrid.ts`) within `ROUTE_BUDGET_MS`, and keep GPU buffers unbounded (PIT-43) ([canvas.md](../modules/canvas.md)).
- **Guard**: `canvasPerf.test.ts` "builds SceneStatic once across 100 frames …", "bounds obstacle checks to < E * 64 via spatial grid …", "grows instance buffer capacities by powers of two without hard caps".

### [PIT-42] Background snapshot polling causes periodic stalls on large vaults
- **Cause**: Every poll fetched and parsed the full `snapshot_state` (megabytes on a 10k-node project) and re-synced the vault, even when nothing had changed.
- **Rule**: The HUD polls `snapshot_revisions` every 2 s and fetches `snapshot_state` only when a counter advanced; `dispatch_ipc` returns `snapshot_omitted` when `knownRevisions` match, and the host runs `sync_all` at most every `SAFETY_SYNC_INTERVAL` ([host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Guard**: `canvasPerf.test.ts` "compares WorkbenchRevisions in O(1) …", "passes knownRevisions to dispatch_ipc …"; `revisions.rs` `revision_counters_stay_constant_across_read_only_calls`; `desktop_shell.rs` `dispatch_ipc_returns_command_results_next_to_the_snapshot`.

### [PIT-43] Uniform-array caps, offscreen `drawImage` copies and immediate-mode 2D draws limit large graphs
- **Cause**: Fixed uniform arrays hit GLSL limits or truncated scenes, offscreen 3D was blitted with `drawImage` every frame, and per-element Canvas 2D calls grew with visible elements.
- **Rule**: No scene arrays in uniforms: power-of-two instance buffers and low-resolution field textures (`territory_field`, `ao_splat`). Render into the one WebGL2 context on `#bitemporal-graph-canvas`, transition through FBOs, and batch cards, edges and text into instanced passes ([canvas.md](../modules/canvas.md)).
- **Guard**: `canvasPerf.test.ts` "generates territory_field and ao_splat shaders …", "acquires WebGL2 on #bitemporal-graph-canvas without drawImage copies …"; `workbench.test.ts` "sdfStudioRenderer.ts has no fixed-length scene uniform arrays …".

## IPC and security

### [PIT-24] Inline handlers, `eval` or a new origin work in `pnpm dev` but break in release builds
- **Cause**: Release builds enforce the CSP in `tauri.conf.json` (`script-src 'self'`, IPC-only `connect-src`); the dev server behind `pnpm dev` sends none.
- **Rule**: Bind events with `addEventListener`, route network calls through host commands (`byok_proxy_stream`), and add a CSP source only for a static asset that needs it ([host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Guard**: `brand_assets_and_frontend_entry` (`apps/desktop/src-tauri/src/main.rs`) fails on inline `onclick=`; `eval` has none.

### [PIT-25] Webview calls rejected with "not allowed by ACL"
- **Cause**: `build.rs` declares the app commands, enabling ACL checks: an undeclared command, one not granted to the window in `capabilities/main-window.json`, or a remote origin is rejected. Window dragging needs core window permissions too.
- **Rule**: Add a command to both `AppManifest::commands` and the `main-window` capability (`allow-<command-kebab>`), keep the window label `main`, and keep `core:window:allow-start-dragging` and `core:window:allow-internal-toggle-maximize` ([host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Guard**: `desktop_shell.rs` `main_window_capability_allows_hud_ipc`, `other_windows_and_remote_pages_cannot_invoke_host_commands`; `workbench.test.ts` "macOS top bar merges with the window title bar: …".

## Assistant

### [PIT-30] Assistant replies show raw Markdown or arrive all at once
- **Cause**: Model Markdown went into the message unparsed (markers visible, HTML live), and non-streaming requests delivered the reply as one delta.
- **Rule**: Render replies only through `renderAgentMarkdown` (escaped HTML, no images, non-navigating links); stream through `byok_proxy_stream`; a failing configured provider ends the turn with its error, never a canned answer ([assistant.md](../modules/assistant.md)).
- **Guard**: `agentMarkdown.test.ts` "escapes raw HTML outside the bare-tag allowlist", "never emits images or navigating links"; `piLlmStream.test.ts` "runPrompt streams partial Markdown …", "a failing configured provider reports its error …".

### [PIT-31] Assistant turns reach the model with no system prompt or tools after a branch switch
- **Cause**: pi-agent-core 1.x keeps prompt and tools in the transcript's leading `system` message; replacing the transcript with `[]` drops both.
- **Rule**: Start every new session from `systemBaseline()` (`piAgentRuntime.ts`) and read prompt and tools from the transcript. On a pi upgrade, check that pi-agent-core imports nothing `piAiBrowserShim.ts` lacks ([assistant.md](../modules/assistant.md)).
- **Guard**: `piLlmStream.test.ts` "a fresh branch session still sends the system prompt and tools".

### [PIT-32] The assistant says it changed the vault, but nothing changed (or the wrong branch did)
- **Cause**: Webview tools answered from the HUD snapshot without writing, and on a what-if branch writes still hit mainline Markdown.
- **Rule**: With the desktop host, tools run through `agent_tool_call` (`piHostTools.ts`); a write returns `kind: "write_diff"` with its `mutationId`, a what-if branch gets `upsert_what_if_node` steps, and `keystave_invalidate` writes only with `apply: true` ([assistant.md](../modules/assistant.md)).
- **Guard**: `piHostTools.test.ts` "on a what-if branch upsert writes sandbox steps …", "with a host the agent gets document tools, …"; `lib.rs` `agent_tools_keep_mainline_documents_read_only_on_a_what_if_branch`.

### [PIT-33] The model answers a canned skill instead of what the user asked
- **Cause**: Keyword matching replaced the question with a quick skill's slash command, so a configured model never saw the request.
- **Rule**: Keyword shortcuts in `answerAgentQuestion` (`agentSkills.ts`) apply only while `hasLlmProvider()` is false ([assistant.md](../modules/assistant.md)).
- **Guard**: None for the routing (`piHostTools.test.ts` "hasLlmProvider tells a configured model from the embedded planner" covers only the check).

### [PIT-39] A thinking model fails on the request after its first tool call
- **Cause**: Replaying a tool call without its thinking breaks providers that require it (DeepSeek thinking mode answers 400), and an overloaded provider ended the turn at once.
- **Rule**: Replay non-empty thinking as `reasoning_content` (never an empty field); retry transient failures (`isTransientProviderError`) only before anything streamed ([assistant.md](../modules/assistant.md)).
- **Guard**: `piLlmStream.test.ts` "a thinking model's reasoning is sent back with its tool call …", "an overloaded provider is retried before anything streamed", "a dropped connection is retried, …".

### [PIT-40] Assistant reply, write card and follow-up chips stack with no spacing
- **Cause**: Inline `style.display = "block"` on `<pi-*>` elements beat the `.ap-msg` flex gap.
- **Rule**: `<pi-*>` elements (`piWebUiComponents.ts`) get `display` only from `agent.css`, never inline ([assistant.md](../modules/assistant.md)).
- **Guard**: `workbench.test.ts` "assistant messages keep their flex gap: …".

## Vault writes, dates and MCP

### [PIT-34] An external agent's what-if step lands in mainline Markdown, or a node loses its edges
- **Cause**: `Vault::upsert` ignored `branch_id`, and a text-only rewrite dropped the node's edges; the guards lived in one caller.
- **Rule**: `Vault::upsert` sends non-main branches to SQLite only and `refuse_dropping_edges` applies to every caller; vault invariants belong in `keystave-core` ([mcp.md](../architecture/mcp.md), [storage-and-schema.md](../architecture/storage-and-schema.md)).
- **Guard**: `upsert_guards.rs` `a_what_if_upsert_stays_in_the_sandbox`, `rewriting_a_node_without_its_edges_is_refused`.

### [PIT-35] A falsification, capture or new case dated a day unrelated to it
- **Cause**: Undated write paths filled in a calendar literal, backdating writes and corrupting every `as_of_time` snapshot in between.
- **Rule**: A write that names no date is dated `keystave_core::local_today()`, and the HUD's dates come from `localDateString()` (`src/lib/localDate.ts`), never the UTC day of `toISOString()`; no calendar literal in non-test write paths ([storage-and-schema.md](../architecture/storage-and-schema.md)).
- **Guard**: `crates/keystave-core/tests/write_dates.rs` and `crates/keystave-renderer/tests/write_dates.rs`; `workbench.test.ts` "HUD dates follow the local calendar, not UTC (PIT-35)" and "HUD runtime code dates writes locally and never targets the scene's first node (PIT-35, PIT-37)".

### [PIT-36] The time scrubber shows what had happened, not what was known
- **Cause**: No write set the transaction time, so `recorded_at` fell back to the event time, and rewrites dropped `(recorded @…)`.
- **Rule**: Every write resolves `recorded_at` with `keystave_core::resolve_recorded_at`: caller's value, else today for a new node, else the first recorded date ([storage-and-schema.md](../architecture/storage-and-schema.md)). The canvas (`isNodeKnownAsOf`) and the host's scrubber count apply the §5 `as_of_time` filter: recorded and, when dated, happened by the scrubber's day ([timeline-and-what-if.md §3.4](../modules/timeline-and-what-if.md)).
- **Guard**: `crates/keystave-core/tests/write_dates.rs` (`a_new_node_is_recorded_on_the_day_it_is_written`, `rewriting_a_node_keeps_the_day_it_was_first_recorded`, …); `scene_view.rs` `the_scrubber_counts_nodes_known_and_happened_by_its_day`; `workbench.test.ts` "the canvas shows a node at a scrubber date only once it was recorded and had happened (storage §5, PIT-36)".

### [PIT-37] A write with no target lands in the starter sample
- **Cause**: Untargeted writes fell back to the sample's ids (`2025-w-partnership`, `#f-101`, `#prin-001`), recreating a deleted sample.
- **Rule**: `WorkbenchController::implicit_target_case` (open case, first case, inbox) is the only fallback; a missing pivot, derivation or citation stays empty, in host and HUD. A HUD form with nothing to target asks or sends nothing, never the scene's first node; a host what-if command with no branch is refused; and the assistant reports only ids the host wrote ([storage-and-schema.md](../architecture/storage-and-schema.md)).
- **Guard**: `implicit_targets.rs`; `lib.rs` `what_if_commands_that_name_no_branch_are_refused`; `workbench.test.ts` "HUD runtime code never falls back to the starter sample's ids (PIT-37)" and "writes with no target stay empty instead of using a sample id or the first node (PIT-37)".

### [PIT-38] A file saved in another editor never reaches the canvas
- **Cause**: Nothing started the vault watcher, `sync_all` kept deleted files indexed, and an empty principles file re-indexed on every sync.
- **Rule**: The host starts `TauriHostBridge::watch_vault`, which feeds `WorkbenchController::sync_external_changes`; `sync_all` forgets vanished files and stores each principles file's hash ([storage-and-schema.md](../architecture/storage-and-schema.md), [host-and-ipc.md](../architecture/host-and-ipc.md)).
- **Guard**: `external_edits.rs` (core and renderer); `lib.rs` `a_case_saved_in_another_editor_reaches_the_snapshot`.
