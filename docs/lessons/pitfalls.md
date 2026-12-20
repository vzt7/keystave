# Pitfalls Playbook

Keep published IDs stable. Each recurrence gets the next free ID and a regression test. Unguarded constraints live in [watchlist.md](watchlist.md).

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
| PIT-48 | assistant | Long LLM turns fail with "relay request '...' is already streaming" |
| PIT-49 | HUD | Popovers or confirm cards render in mismatched warm brown, or extraction actions diverge from tokens/icons |
| PIT-50 | HUD | Switching back to the 1-card tab in Create Project leaves a dark vertical stripe slicing through the card |
| PIT-51 | HUD | Scrollbars float inward instead of hugging container edges |
| PIT-52 | drawer | Right drawer flashes or restarts from `0px` on top stage tab switch |
| PIT-53 | canvas | Hover highlight stays stuck on Causal Board items on leave |
| PIT-54 | storage | Silent overwrite or lost undo |
| PIT-55 | editor | Cross-project undo |
| PIT-56 | host | Delayed actions follow a project switch |
| PIT-57 | storage | A partial edit erases hidden fields |
| PIT-58 | host | A delayed IPC write changes another vault |
| PIT-59 | editor | Losing a draft during navigation or release |
| PIT-60 | branches | Reusing the wrong step or branch |
| PIT-61 | writes | Confirmed and persisted values differ |
| PIT-62 | perf | Dense 3K edge routing exceeds the interaction frame budget |

## Build and HUD shell

### [PIT-01] `cargo test` or `cargo clippy` fails, or the app shows an old UI, after a HUD edit
- **Cause**: `tauri::generate_context!()` (`desktop_shell.rs`) embeds `apps/desktop/dist/` at compile time (`frontendDist` in `tauri.conf.json`); only `pnpm dev` loads live sources, through a `cfg(dev)` host with `--dev-url`.
- **Rule**: After editing `apps/desktop/src/` or `apps/desktop/index.html`, run `pnpm --filter @keystave/desktop run build` before any `cargo` command ([system-and-host.md](../arch/system-and-host.md)).
- **Guard**: None for a stale bundle; a missing one fails compilation (`brand_assets_and_frontend_entry` in `apps/desktop/src-tauri/src/main.rs` includes `dist/index.html`).

### [PIT-45] `pnpm dev` or `cargo` fails at link time with undefined `_anon.*.llvm.*` symbols
- **Cause**: With `opt-level = 1` and Cargo's default `lto = false`, `rustc` runs intra-crate ThinLTO across the incremental codegen units; an incremental rebuild can emit a new `.llvm.<hash>` suffix in a recompiled unit while reusing importing `.rcgu.o` units that still reference the previous hash.
- **Rule**: Keep `lto = "off"` on `[profile.dev]` and `[profile.test]` in `Cargo.toml` whenever `opt-level >= 1` ([system-and-host.md](../arch/system-and-host.md)).
- **Guard**: `workbench.test.ts` "Cargo dev and test profiles disable intra-crate ThinLTO (PIT-45)".

### [PIT-02] HUD tests use stale markup
- Assert the actual shell or migrated component. Share snapshot models with the [runtime](../standards/frontend-and-canvas.md). Guarded by `workbench.test.ts`.

### [PIT-03] Dropdown menus clipped inside the top bar
- **Cause**: `.ks-topbar` sets `overflow-x: auto; overflow-y: hidden`, clipping absolutely positioned child menus.
- **Rule**: Render topbar menus outside `.ks-topbar`—legacy selects in fixed `#ks-custom-select-portal` on `document.body` (`customSelect.ts`), and React menus such as `#ks-open-target-portal` (`OpenTargetMenuIsland.tsx`) in `#ks-react-portal`, placed from the trigger's `getBoundingClientRect()` ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: None.

### [PIT-04] Native `<select>` chevron cramped against the border or under the text
- **Cause**: The OS select appearance puts the arrow flush against the border or under long labels.
- **Rule**: Use `appearance: none`, an SVG chevron background inset about `10px` from the right and `padding-right` of `28px`–`34px`, then enhance with `.ks-custom-select` ([DESIGN.md](../../DESIGN.md)).
- **Guard**: None.

### [PIT-05] A path shown without its project, or IPC given a project-prefixed path
- **Cause**: Each project is an isolated vault: a bare `cases/<slug>.md` is ambiguous to the user, while IPC resolves `rel_path` against the active project root.
- **Rule**: Show documents under the active project's display label via `vaultPathLabel(activeProjectDisplayLabel(wb.SNAP), relPath)` (new-document path preview, `data-scoped-path`, tab tooltip); pass IPC the bare `rel_path` (`data-rel-path`) ([workbench-and-editor.md](../modules/workbench-and-editor.md), [storage-and-bitemporal.md](../arch/storage-and-bitemporal.md)).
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
- **Rule**: Keep `.ks-settings-pane { display: none !important }` plus one `display: flex !important` rule per `data-active-settings-tab` (`settings.css`), no `display` on `.ks-settings-section`, and `hidden` set by `setActiveSettingsTab` ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: Initial `hidden` attributes asserted in `workbench.test.ts`.

### [PIT-18] Bright dock borders, a playhead offset from the clicked tick, or a growing timeline track
- **Cause**: An undefined custom property (`var(--border-subtle)` missing from `:root`) makes `border-color` fall back to bright `currentColor`. A clickable range input with `Math.round(ratio * (N - 1))`, `minmax(112px, 1fr)` columns and unclamped tick subtitles misplaced the playhead and grew the track.
- **Rule**: Define every token in `tokens.css` before use. Unzoomed card ticks use `repeat(N, minmax(0, 1fr))` (`full` / `compact` tiers; `< 42px` switches to `spectrum`), `#time-scrubber-input` keeps `pointer-events: none`, pointer ratios map through `resolveTimelineTickIndexFromViewport` / `resolveTimelineTickIndexFromRatio` (`Math.floor(ratio * N)`), and the track stays `52px` ([timeline-and-what-if.md](../modules/timeline-and-what-if.md)).
- **Guard**: `workbench.test.ts` tick index, playhead, and custom-property token ladder checks.

### [PIT-21] Sidebar horizontal scroll stutters, and the sidebar flickers every few seconds
- **Cause**: `scroll-behavior: smooth` with `scrollLeft += delta` per wheel event restarts the scroll, and `preventDefault` breaks native trackpad swipes. Rewriting sidebar `innerHTML` on every poll rebuilds the DOM mid-scroll.
- **Rule**: No smooth scrolling on wheel-scrolled bars; translate only vertical wheel input (`computeHorizontalWheelTranslation`). Skip unchanged polls (`computeSnapshotUiDigest`, PIT-42), reconcile sidebar lists via React Islands (`SidebarDocsIsland`, `SidebarEntitiesIsland`, `SidebarMutationsIsland`) and diff remaining legacy selects (`lastRenderedProjSelectHtml`), and hide `#ks-sidebar-tooltip` while scrolling ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `workbench.test.ts` "Docs tab header overflow scroll, …".

### [PIT-29] Canvas toolbar buttons cut off beside the pinned sidebar and the drawer
- **Cause**: The toolbar's room depends on two resizable panels, the language and plugin buttons, so fixed breakpoints cannot fit it.
- **Rule**: `canvasToolbarFit.ts` measures the bar and sets `data-toolbar-density` to the first of `full`, `compact`, `icons-right`, `icons` that fits; every collapsible trigger needs an icon and a `.ks-trigger-label`. The expanded drawer leaves `CANVAS_MIN_VISIBLE_WIDTH` of canvas ([canvas-engine.md](../modules/canvas-engine.md), [workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `workbench.test.ts` "canvas toolbar drops badges, then labels, …" and "expanded drawer leaves the canvas room for its toolbar beside the pinned sidebar".

### [PIT-46] Dragging the timeline, canvas, resize grips or sliders selects text across the HUD
- **Cause**: A drag without `preventDefault()` starts text selection, and a window blur can skip cleanup.
- **Rule**: Custom drags use pointer events, lock the body with a scoped drag class, and clear it on pointer-up, `Escape`, and blur ([workbench-and-editor.md](../modules/workbench-and-editor.md), [timeline-and-what-if.md](../modules/timeline-and-what-if.md), [canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` and `drawerInput.test.tsx` PIT-46 tests.

### [PIT-47] Clicking inside a popover or droplist closes its parent dock
- **Cause**: A bubbling `mousedown` inside `#timeline-more-menu` rewrote `menuEl.innerHTML`, detaching `ev.target` before `document`'s outside-`mousedown` listener checked `contains(target)` (`false`).
- **Rule**: Reconcile open menu items in place (`TimelineOverlaysIsland.tsx`), re-layout the timeline ruler only on closed → open (`applyBottomDockOpenState`), and check `eventTargetsElement(ev, container)` (`ev.composedPath()` before `contains`) in document outside-click handlers ([timeline-and-what-if.md](../modules/timeline-and-what-if.md), [workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `timelineTransport.test.tsx` PIT-47 test.

### [PIT-49] Popovers or confirm cards render in mismatched warm brown, or extraction actions diverge from tokens/icons
- Legacy warm shadcn tokens and copied `.ai-convert-confirm-popover` styles diverged from cool Editorial Obsidian. Extraction rows also used generic stars and warm boxes.
- **Rule**: Style every floating popover and confirm card exclusively with `tokens.css` cool tokens (`--surface-popover`, `--border-popover`, `--surface-well`, `--border-well`, `--surface-control`, `--shadow-popover`) or Base UI `PopoverContent`; use the standard `extractNodes` (`mgc_workflow_line`) icon at `10.5px` inside compact sidebar buttons, omit duplicate counts on `#sidebar-batch-extract-btn` so it never collides with `.tree-group-count`, and keep both `.tree-batch-extract-btn` and `.tree-extract-action-btn` borderless with restrained indigo hover tints ([DESIGN.md](../../DESIGN.md)).
- **Guard**: `workbench.test.ts` "Unified cool Editorial Obsidian floating popovers and neutral sidebar triggers (PIT-49)".

### [PIT-50] Switching back to the 1-card tab in Create Project leaves a vertical stripe slicing through the card
- **Cause**: Keeping all 7 mode cards mounted inside a permanent 2-column CSS Grid (`.ks-proj-mode-grid` with `gap: 8px`) via `hidden` (`display: none !important`) and `.is-full-span` (`grid-column: 1 / -1`) kept the grid's outer bounding box and column tracks unchanged when switching between 2-column tabs (`strategy`/`humanistic`/`creative`) and the 1-card tab (`universal`); inside the fixed/transformed `DialogContent`, macOS WebKit/WKWebView repainted only the two column track rects and left the stale center `column-gap` unpainted over the full-width card.
- **Rule**: Render only the active tab's cards inside a keyed `.ks-proj-mode-grid` (`key={activeThemeTab}` in `ProjectDialogs.tsx`) whose `data-columns="1"` mode explicitly sets `grid-template-columns: minmax(0, 1fr); gap: 0;` in `modals-and-plugins.css`, with no `hidden` sibling cards and no `grid-column: 1 / -1` span across a 2-column gap ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `createProjectModal.test.tsx` tab switch/remount assertions and `workbench.test.ts` PIT-50 CSS/TSX assertions.

### [PIT-51] Scrollbars float inward instead of hugging container edges
- **Cause**: Standard scrollbar properties can disable WebKit pseudo-element styling and inset the native overlay scrollbar. A one-pixel drawer border also exposed a right-edge clip.
- **Rule**: Keep WebKit rules unlayered, gate Firefox properties behind feature detection, pair hidden scrollbars with the pseudo-element rule, and size drawer bodies around the border ([DESIGN.md](../../DESIGN.md), [workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `workbench.test.ts` PIT-51 CSS guards and `reactHouseRules.test.ts`.

## Drawer and editor

### [PIT-55] Cross-project undo
- Reset history on [document switches](../modules/workbench-and-editor.md). Guarded by `documentSession.test.tsx` and `ipc_contract_tests.rs`.

### [PIT-06] Drawer text re-wraps on every frame while the right drawer opens or closes
- **Cause**: `#ks-editor-pane` animates `width` between `0px` and `var(--drawer-w)`; content that follows the animated width re-wraps each frame.
- **Rule**: Across `canvas` and `preview`, `.drawer-head` and `.drawer-full-body` stay at `width: 100%; min-width: calc(var(--drawer-w, 560px) - 1px); max-width: none;` (accounting for the `1px` `border-left` per PIT-51), so only the pane's clip changes below `--drawer-w` while expanding seamlessly above it (PIT-52); the canvas side is PIT-44 ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: None.

### [PIT-11] Scrolled editor text shows through the line-number gutter
- **Cause**: `.cm-gutters` is sticky at `left: 0` over a horizontally scrolling `.cm-scroller`; a transparent gutter or any space to its left shows scrolled text.
- **Rule**: Paint `.cm-gutters` with opaque `var(--bg-drawer)`, keep `.cm-scroller` left padding at `0` and the document view flush left, and put spacing inside the gutter ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: None.

### [PIT-12] A temporary right drawer cannot be dismissed by click-away or shortcut
- **Cause**: An open-only shortcut and click handlers that ignore the expand mode leave a `temporary` drawer stuck open.
- **Rule**: `Cmd+K` / `Cmd+J` toggle the assistant (`toggleAgentPanel`), closing the drawer in either mode while showing the assistant. A `temporary` drawer also closes on `Esc`, outside mousedown and grip click; a `pinned` one ignores those ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `workbench.test.ts` `stepRightDrawerState` and `data-drawer-dismiss` checks.

### [PIT-44] Canvas jitters, reallocates its framebuffer while the right drawer opens/closes, or freezes size on window resize
- **Cause**: `requestAnimationFrame` runs before `ResizeObserver`, stretching stale-width buffers, and inconsistent backing-size rounding reallocated twice per frame; focusing a `0px` editor scrolled ancestors. Locking `canvas.style.width/height` inline to `buffer / dpr` while observing `<canvas>` directly also froze `getBoundingClientRect()` when the window resized.
- **Rule**: Round backing sizes with `Math.max(1, Math.round(...))`, keep `#bitemporal-graph-canvas` out of flex flow (`position: absolute`) with CSS width/height locked to `buffer / dpr`, and observe/measure its `.graph-canvas-wrap` host (`observeCanvasBoundingRect` / `sceneBounds.ts`). Change drawer state only through `applyRightDrawerState` (`wb.drawerTransitionHoldUntilMs`); focus the editor only when asked or in `preview` ([workbench-and-editor.md](../modules/workbench-and-editor.md), [canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` PIT-44 test; `workbench.test.ts` cached bounds check.

### [PIT-52] Right drawer flashes or restarts from `0px` when switching top stage tabs (`Canvas | Chat`)
- **Cause**: Stage switches reset flex sizing, margins, opacity, or transition holds, restarting the drawer from zero and repainting a stale width.
- **Rule**: Keep the graph flexed, anchor the drawer on the right, use one width/border/opacity transition, arm the transition hold, and exempt the stage selector ([workbench-and-editor.md](../modules/workbench-and-editor.md)).
- **Guard**: `workbench.test.ts` PIT-52 test; `canvasPerf.test.ts` stage transition hold & `transitionend` test.

## Canvas rendering and interaction

### [PIT-08] Canvas text jumps in size or re-wraps while zooming
- **Cause**: Scaling font sizes in screen space (`Math.round(fontSize * zoom)`) changes glyphs in steps and moves CJK line breaks.
- **Rule**: Lay out and wrap text in world units (`wrapCjkTextCached`) and scale via camera/GL uniform; re-rasterize the text atlas per zoom bucket while keeping world-unit line breaks ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` zoom*dpr atlas key test.

### [PIT-09] A 2.5D territory's title bar floats off its tilted base
- **Cause**: A title pill or hover backdrop drawn in flat screen space (`enqueueBox(headerWx, ...)`) over a projected base breaks perspective and pops as an axis-aligned box.
- **Rule**: Draw territory and swimlane headers—including hover pills and status dots—through the affine basis `computeTerritoryCaptionLayout3D` (`captions3d.ts`, WebGL2 `enqueueAffineRoundedRect` / `enqueueAffineEllipse`); only volumetric 3D unfolds them into centered crown plaques (`drawVolumetricTerritoryCaptions3D`). Hit-test the same layout (PIT-19) ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` and `workbench.test.ts` 3D caption/swimlane affine tests.

### [PIT-10] A dragged 2.5D node, or zoom, drifts away from the cursor
- **Cause**: Adding a screen delta to world coordinates ignores yaw, pitch and perspective; interpolating zoom without re-anchoring pan moves the point under the cursor.
- **Rule**: Unproject cursor positions onto the ground (`unprojectPointToGround`, or `unprojectScreenDeltaAt3DPoint` in volumetric 3D); step zoom via `stepCriticallyDampedZoomSpring` (`cameraRig3d.ts`) ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` zoom spring and `KeystaveCameraRig3D` tests.

### [PIT-15] 3D slabs or nodes sliced near the canvas bottom; particles and grid dots flicker during zoom and pan
- **Cause**: Fixed-offset ray origins clip near geometry; variable-speed clock products and rounded dot spacing jump during camera motion.
- **Rule**: Start node rays at AABB entry, intersect flat planes analytically (PIT-16), keep particle speed constant (PIT-26), and space backdrop dots at unrounded `worldStep * zoom` ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` SDF ray alignment test.

### [PIT-16] Moiré bands on territory slabs, a folding horizon when the pitch changes, or 3D nodes that stay hidden after a turn
- **Cause**: Grazing sphere-tracing steps band on flat slabs; small `wClip` near the horizon folds unprojections; a fixed eye distance leaves wide scenes behind the camera.
- **Rule**: Intersect slab/floor planes analytically (`SLAB_FRAGMENT_TEMPLATE`), cull beyond `HORIZON_MIN_WCLIP_3D` (`viewCulling.ts`), and size focal distance from `measureLayoutSceneReach3D` (`resolveSandboxFocalDistance`) ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` horizon culling and wide-scene reach tests.

### [PIT-17] Resetting the view after panning far away leaves the scene off-center
- **Cause**: Cursor-anchored zoom or orbit pan compensation stayed active during programmatic framing, and unbounded card clamps shifted cards across the world.
- **Rule**: Framing (`cameraFocus.ts`) disables `wb.zoomPivotAroundCursor`, sets `wb.isCameraResettingOrbit`, and frames `computeSceneTargetWorldBounds`; `clampExpandedCardBoxInWorld` shifts at most `0.52` of card size ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` fit-framing and reset tests.

### [PIT-19] Dragging a 3D territory by its title misses the pill, more so when zoomed or off-center
- **Cause**: Orthographic unprojection and ground-strip hit boxes drift from perspective-projected pills.
- **Rule**: Unproject via `KeystaveCameraRig3D.unprojectPointToGround` and hit-test titles by inverting `computeTerritoryCaptionLayout3D` (`hitTestTerritoryHeaderBox`) ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` and `canvasPerf.test.ts` PIT-19 tests.

### [PIT-20] Nodes inside a territory, or whole territories, overlap
- **Cause**: Fixed row formulas collide inside columns and fixed territory gaps ignore measured bounds.
- **Rule**: `computeProjectSpatialLayout` (`projectLayout.ts`) enforces `enforceMinNodeSeparation` first, then `enforceTerritoryAABBNonOverlap` ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` non-overlap layout assertions.

### [PIT-22] Unselected 3D nodes almost vanish when one node is selected
- **Cause**: `premultipliedAlpha: false` with `SRC_ALPHA` crushed translucent nodes near `alpha³`, compounded by over-dimming.
- **Rule**: Use `premultipliedAlpha: true` with `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`, match sculpture and caption opacity via `compute3DNodeVisualOpacity`, and dim other docs only in `file` scope ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `workbench.test.ts` 3D node selection opacity test.

### [PIT-23] Focusing a node, territory or what-if branch leaves it off-center or behind the dock
- **Cause**: Framing measured mid-transition widths, ignored the open bottom dock, or read stale hit boxes.
- **Rule**: Measure `resolveSettledCanvasViewportMetrics` (`sceneBounds.ts`), read layout geometry, and fit with `computeFitCameraTargetForBounds` ([canvas-engine.md](../modules/canvas-engine.md), [timeline-and-what-if.md](../modules/timeline-and-what-if.md)).
- **Guard**: `workbench.test.ts` settled-viewport fit-framing test.

### [PIT-26] Edge comet particles jump when a node is selected
- **Cause**: Multiplying a session-long `animTick` by a highlight-dependent speed jumped phases by many laps.
- **Rule**: Compute phase via `edgeParticlePhaseAt` (`edgeStyling.ts`, constant `EDGE_PARTICLE_SPEED`); highlight changes only alpha and radius ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` and `workbench.test.ts` PIT-26 tests.

### [PIT-28] Canvas ground missing in the desktop window
- **Cause**: The canvas skipped its ground under Tauri, assuming a native GPU underlay the host never creates.
- **Rule**: Both canvas modes always paint their ground; `keystave-renderer` holds zero GPU resources (`no wgpu`) ([canvas-engine.md](../modules/canvas-engine.md), [system-and-host.md](../arch/system-and-host.md)).
- **Why WebView canvas + headless Rust host**: Rust→WASM drops native SQLite WAL/FTS5, filesystem watching, OS tray, and `POST /api/mcp`; a native `wgpu` surface under a transparent WebView causes cross-OS compositing drift, frame-latency desync, and split hit-testing; pure Rust GUI loses CodeMirror 6 CJK/IME editing and CSS typography.
- **Guard**: `workbench.test.ts` backdrop test; `m3_acceptance.rs` `m3_exit_gate_4_the_host_holds_no_gpu`.

### [PIT-53] Hover highlight stays stuck on Causal Board items on leave
- **Cause**: Global `window.mousemove` (`pointerHover.ts`) ran while `ext.board-view` was active, zeroing `wb.hoveredNodeId` out of band so exit handlers skipped `api.hover(null)` and left `data-hovered`/`data-causal-rel` stuck.
- **Rule**: `pointerHover.ts`/`pointerDrag.ts` yield when `wb.activeCanvasViewId !== "builtin"`; `viewHost.ts` resets hover on switch and reconciles `hover(null)`; `boardViewPlugin.ts` clears on `mouseout`/`mouseleave`/`pointerleave`/toolbar/scroll/drag/`blur` ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `boardViewPlugin.test.ts` PIT-53 test.

## Performance

### [PIT-27] The 2D canvas, and the 2D ⇄ 3D switch, stutter on larger graphs
- **Cause**: Per-card plugin decorators re-hashed the whole snapshot, routes re-solved every frame, and the first 3D switch paid cold layout + shader compilation.
- **Rule**: Hoist whole-scene work behind signatures (`createNodeDecoratorResolver`, `resolveObstacleAware2DSplineMemoized`) and prewarm the inactive dimension (`dimensionPrewarm.ts`) ([canvas-engine.md](../modules/canvas-engine.md), [plugin-kernel.md](../modules/plugin-kernel.md)).
- **Guard**: `pluginSystem.test.ts` and `workbench.test.ts` memoization & prewarm tests.

### [PIT-41] Per-frame whole-scene maps, sorts and unbounded obstacle routing freeze 1k–10k graphs
- **Cause**: Per-frame whole-graph maps/sorts and `O(E × V)` obstacle scans ran inside `rAF`.
- **Rule**: Cache snapshot state in `SceneStatic` (`sceneStatic.ts`), cull before bucketed draw order, route via `UniformSpatialGrid` within `ROUTE_BUDGET_MS`, and grow GPU buffers unboundedly ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` `SceneStatic`, spatial grid, and buffer capacity tests.

### [PIT-42] Background snapshot polling causes periodic stalls on large vaults
- **Cause**: 2 s polls serialized multi-MB `snapshot_state` payloads and re-synced unchanged vaults.
- **Rule**: Poll `snapshot_revisions` first, omit unchanged snapshots via `knownRevisions` (`snapshot_omitted`), and cap safety `sync_all` to `SAFETY_SYNC_INTERVAL` ([ipc-and-mcp-contracts.md](../standards/ipc-and-mcp-contracts.md)).
- **Guard**: `canvasPerf.test.ts`, `revisions.rs`, and `desktop_shell.rs` revision tests.

### [PIT-43] Uniform-array caps, offscreen `drawImage` copies and immediate-mode 2D draws limit large graphs
- **Cause**: Fixed GLSL uniform arrays truncated scenes and offscreen `drawImage` blits + per-card Canvas 2D draws choked throughput.
- **Rule**: Pass scene fields via `territory_field` / `ao_splat` textures and power-of-two instance buffers on the single `#bitemporal-graph-canvas` WebGL2 context with FBO transitions and instanced card/edge/glyph passes ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasPerf.test.ts` and `workbench.test.ts` T1.7/T1.8/T2.1 tests.

## IPC and security

### [PIT-24] Inline handlers, `eval` or a new origin work in `pnpm dev` but break in release builds
- **Cause**: Release builds enforce `tauri.conf.json` CSP (`script-src 'self'`, IPC-only `connect-src`); `pnpm dev` serves none.
- **Rule**: Bind events with `addEventListener` and proxy external requests via host commands (`byok_proxy_stream`) ([system-and-host.md](../arch/system-and-host.md)).
- **Guard**: `brand_assets_and_frontend_entry` (`main.rs`) rejects inline `onclick=`.

### [PIT-25] Webview calls rejected with "not allowed by ACL"
- **Cause**: Commands missing from `build.rs` `AppManifest::commands` or `capabilities/main-window.json` are denied by Tauri's ACL.
- **Rule**: Declare every Tauri command in both `build.rs` and `main-window.json`, keep window label `main`, and retain `core:window:allow-start-dragging` + `allow-internal-toggle-maximize` ([system-and-host.md](../arch/system-and-host.md)).
- **Guard**: `desktop_shell.rs` capability tests; `workbench.test.ts` macOS titlebar test.

## Assistant

### [PIT-30] Assistant replies show raw Markdown or arrive all at once
- Use `renderAgentMarkdown`, stream via `byok_proxy_stream` and surface provider errors. Guards include `agentMarkdown.test.ts` and `piLlmStream.test.ts`.

### [PIT-31] A branch switch drops the system prompt or tools
- Replacing a transcript with `[]` drops its system message. Seed each session with `systemBaseline()` and align `piAiBrowserShim.ts` on upgrades. Guarded by `piLlmStream.test.ts`.

### [PIT-32] The assistant reports a failed or misdirected write as successful
- Require [host receipts](../modules/assistant.md), batch sandbox edits through `upsert_what_if_nodes` and require `apply: true` on `keystave_invalidate`. Guards include `piHostTools.test.ts`, `agentWriteReceipts.test.tsx` and `ipc_contract_tests.rs`.

### [PIT-33] A shortcut intercepts a model turn
- Only use `answerAgentQuestion` keyword shortcuts when `hasLlmProvider()` is false. Guarded by `piHostTools.test.ts`.

### [PIT-39] A thinking model fails on the request after its first tool call
- **Cause**: Providers like DeepSeek thinking mode reject tool-call history missing `reasoning_content`, and transient 5xx/429 errors aborted turns immediately.
- **Rule**: Replay non-empty thinking as `reasoning_content` and retry `isTransientProviderError` before streaming starts ([assistant.md](../modules/assistant.md)).
- **Guard**: `piLlmStream.test.ts` reasoning replay and retry tests.

### [PIT-40] Assistant reply, write card and follow-up chips stack with no spacing
- **Cause**: Inline `style.display = "block"` on `<pi-*>` elements overrode `.ap-msg` flex layout.
- **Rule**: Style `<pi-*>` custom elements (`piWebUiComponents.ts`) exclusively in `agent.css` ([assistant.md](../modules/assistant.md)).
- **Guard**: `workbench.test.ts` flex-gap check.

### [PIT-48] Long LLM turns fail with `relay request '<id>' is already streaming`
- **Cause**: Awaiting the entire LLM stream inside `byok_proxy_stream` left Tauri's `fetch("ipc://localhost/byok_proxy_stream")` without HTTP response headers past macOS `WKWebView`'s ~60 s timeout; WebKit dropped the `WKURLSchemeTask` without cancelling the Rust worker, and Tauri's custom-protocol IPC fallback replayed the exact same `requestId` over `window.ipc.postMessage`, colliding in `RelayStreams::begin`.
- **Rule**: Return immediately from `byok_proxy_stream` after `streams.begin(&request_id)` and spawning the blocking worker; deliver all SSE chunks and terminal `done` / `error` outcomes over `Channel<RelayEvent>` (`agentRelay.ts`), cleaning up `RelayStreams` via a `Drop` guard (`RelayWorkerGuard`) ([ipc-and-mcp-contracts.md](../standards/ipc-and-mcp-contracts.md), [assistant.md](../modules/assistant.md)).
- **Guard**: `desktop_shell.rs` `byok_proxy_stream_returns_immediately_and_delivers_events_via_channel`; `agentRelay.test.ts`.

## Vault writes, dates and MCP

### [PIT-34] Sandbox writes reach main or lose edges
- Keep branch routing and [edge checks](../arch/storage-and-bitemporal.md) inside Core. Guarded by `upsert_guards.rs`.

### [PIT-35] A falsification, capture or new case dated a day unrelated to it
- **Cause**: Hardcoded fallback dates backdated undated writes and corrupted `as_of_time` history.
- **Rule**: Stamp undated writes with `keystave_core::local_today()` (and `localDateString()` in the HUD, never UTC `toISOString()`) ([storage-and-bitemporal.md](../arch/storage-and-bitemporal.md)).
- **Guard**: `write_dates.rs` (core & renderer) and `workbench.test.ts` PIT-35 tests.

### [PIT-36] The time scrubber shows what had happened, not what was known
- Missing transaction times and live statuses in past slices distorted history.
- Stamp `recorded_at` with `resolve_recorded_at`. Use [Core calendar days and transitions](../arch/storage-and-bitemporal.md#4-bi-temporal-queries--non-destructive-stale-cascade) for visibility and status.
- Guards include `write_dates.rs`, `scene_view.rs`, `history_slices.rs` and `workbench.test.ts`.

### [PIT-37] A write with no target lands in the starter sample
- **Cause**: Untargeted writes fell back to sample IDs (`2025-w-partnership`, `#f-101`, `#prin-001`).
- **Rule**: Use `WorkbenchController::implicit_target_case` (open case → first case → inbox) for cases only; leave missing pivots/citations/derivations empty and refuse branchless what-if commands ([storage-and-bitemporal.md](../arch/storage-and-bitemporal.md)).
- **Guard**: `implicit_targets.rs`, `lib.rs`, and `workbench.test.ts` PIT-37 tests.

### [PIT-38] A file saved in another editor never reaches the canvas
- A second process can index a file before its watcher event arrives. A zero sync count says nothing about the displayed scene.
- Start `TauriHostBridge::watch_vault`, forget deletions and hash empty principle files. Compare [committed generations](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol) on watcher events and polls. Check [IPC baselines](../standards/ipc-and-mcp-contracts.md#1-tauri-commands) before acknowledging updates.
- Guards include `external_edits.rs`, `workbench_sync.rs`, `what_if_sync.rs` and `ipc.test.tsx`.

### [PIT-54] Silent overwrite or lost undo
- **Cause**: Reused IDs, partial writes, unchecked undo and destructive rebuilds.
- **Rule**: Enforce [ID ownership](../standards/schemas-and-modes.md) and [recoverable writes](../arch/storage-and-bitemporal.md).
- **Guard**: `node_identity.rs`, `write_atomicity.rs`, `undo_conflicts.rs`, `rebuild_history.rs`, `document_history.rs`.

### [PIT-56] Delayed actions follow a project switch
- Pin the [origin](../standards/ipc-and-mcp-contracts.md) before yielding. Guards include `ipc_contract_tests.rs` and `piLlmStream.test.ts`.

### [PIT-57] A partial edit erases hidden fields
- Allocate IDs and merge edits against Markdown under the write lock. Guarded by `node_identity.rs`, `node_edit_tests.rs` and `NodeInspectorDialog.test.tsx`.

### [PIT-58] An old IPC write changes another vault
- Check [the write origin](../standards/ipc-and-mcp-contracts.md#project-write-isolation) before dispatch, even for matching revisions. Guarded by `write_scope_tests.rs` and `ipc.test.tsx`.

### [PIT-59] Losing a draft during navigation or release
- [Flush before leaving](../modules/workbench-and-editor.md). Fence delayed replies and hold edits during moves and native release. Guarded by `documentSession.test.tsx` and `window_release.rs`.

### [PIT-60] Reusing the wrong step or branch
- Distinguish [branch generations and step ownership](../modules/timeline-and-what-if.md#4-what-if-dock--scenario-canvas-encoding). Guarded by `what_if_promotion.rs` and `ipc_contract_tests.rs`.

### [PIT-61] Confirmed and persisted values differ
- Resolve and freeze the destination before approval. Check source selections under the writer lock and parse candidate Markdown before commit. Guarded by `piAgentPermissions.test.ts`, `document_history.rs` and `what_if_identity.rs`.

### [PIT-62] Dense graph completeness
- **Rule**: Dense views retain every node, edge and bundle member. LOD may reduce detail, never route or draw a graph sample.
- **Guard**: `canvasPerf`, `layoutPerf`.

### [PIT-63] The backdrop or captions jump during a camera/view transition
- **Cause**: The WebGL scene transition renders two FBOs while both layers share one Canvas2D overlay. Clearing the overlay for the incoming layer removed the outgoing captions and edge marks before the scene dissolve was composited.
- **Rule**: In direct WebGL mode, clear the overlay once before the outgoing layer, draw both overlay layers with the same source-over alphas as the FBO transition, and restore temporary layer camera state before the next frame. Canvas2D fallback keeps its existing temporary-canvas alpha path.
- **Guard**: `canvasPerf.test.ts` transition overlay parity test.

### [PIT-64] A small graph loses nodes or edges while orbiting
- **Cause**: View-frustum culling was allowed to drop a node or route while a fitted camera was settling at a new yaw or pitch. The resulting frame looked like a data omission even though the graph snapshot was complete.
- **Rule**: Scenes up to 256 renderable nodes or edges stay fully routed and drawn during camera changes. Larger scenes may cull outside the viewport, while never sampling the graph input.
- **Guard**: `tests/project-e2e/medium.mjs` requires complete 2D and 3D frame counts before and after a real 3D orbit.

### [PIT-65] Growing projects become a flat horizontal strip
- **Cause**: Fixed row caps in `dag_layered` and fixed territory columns made width grow faster than height as nodes and documents were added.
- **Rule**: Choose DAG rows and project territory columns from the real bounds and a bounded target aspect. Keep causal columns ordered, preserve all node and edge endpoints, and keep AABBs separated. Never use non-uniform camera scaling to hide a layout aspect problem.
- **Guard**: `layoutPerf.test.ts` checks 24, 48, 120 and 300 node shapes, territory bounds, node separation and edge endpoint coverage.

### [PIT-66] Orbiting the canvas reveals a second backdrop direction
- **Cause**: A reversed `smoothstep` and forced slope fabricated floor points for upward rays near the horizon.
- **Rule**: Gate the floor by a downward ray, use ordered `smoothstep`, blend via `u_volumetricMix`, and keep a coarse dot fallback ([canvas-engine.md](../modules/canvas-engine.md)).
- **Guard**: `canvasSemanticColors.test.ts` rejects reversed smoothstep and forced slope fallback.
