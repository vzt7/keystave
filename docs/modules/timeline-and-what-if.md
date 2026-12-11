# Timeline & What-If Sandbox

- **Owns**: `apps/desktop/src/workbench/dock/`, `apps/desktop/src/diffAndWhatIf.ts`
- **Tests**: [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), [`timelineTransport.test.tsx`](../../apps/desktop/src/workbench/dock/timelineTransport.test.tsx), [`WhatIfDockIsland.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDockIsland.test.tsx), [`WhatIfDialogs.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDialogs.test.tsx)
- **Related**: bi-temporal `as_of_time` & SQLite sandbox schema: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); IPC commands: [`ipc-and-mcp-contracts.md` §2](../standards/ipc-and-mcp-contracts.md#2-workbench-commands-dispatch_ipc); branch palette validation: [`schemas-and-modes.md` §3.3](../standards/schemas-and-modes.md#33-validation-rules--auto-branch-palettes); canvas pipeline & reveal routing: [`canvas-engine.md`](canvas-engine.md); drawer sandbox bar & mutation diff: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `bottomDock.tab` & holds: [`plugin-kernel.md`](plugin-kernel.md)

The bottom dock (`#aeon-scrubber-dock`) hosts two core tabs—**Timeline** (时间轴, historical `as_of_time` replay) and **What-If** (平行推演, isolated counterfactual branches backed by .keystave/what-if/*.md)—plus counterfactual swimlane and temporal-morph encoding on the canvas.

---

## 1. Rules

1. **Zero CSS gradients** (`linear-gradient` / `radial-gradient`) anywhere in `#aeon-scrubber-dock` (`data-timeline-gradients="none"`).
2. **Never resizes the canvas.** Layer 1 (`#bottom-dock-header`) is a fixed 36px row; Layer 2 (`#bottom-dock-content-drawer`, 66px) floats upward over the canvas via `0fr -> 1fr` grid transition. Camera framing subtracts `BOTTOM_DOCK_OPEN_INSET_PX` (`68px`) when Layer 2 is open ([PIT-23](../lessons/pitfalls.md)).
3. **Pure state machines only.** Dock open/pin/hold transitions run through `applyBottomDockOpenState` (`stepBottomDockOpenState` in `core/hudModels.ts`); branch mode transitions run through `stepWhatIfViewState` → `set_active_branch` (`compare_with_main: true`) → `renderWhatIfBottomDock(true)` → `revealOnCanvas({ kind: "whatIf" })`.
4. **Mainline layout & Markdown invariance.** `computeTerritoryNodeOffsets` solves `main` node positions before placing what-if swimlanes below, and `filterAndOverlayCounterfactualScene` clones nodes in memory without mutating `main` or `.md` files.
5. **1:1 pointer-to-slot tick mapping ([PIT-18](../lessons/pitfalls.md)).** `#time-scrubber-input` keeps `pointer-events: none`; pointer ratios map via `resolveTimelineTickIndexFromViewport` (`floor(ratio * N)` at `1×`), centering the playhead via `computeTimelinePlayheadLeftPct` on a fixed 52px track.

---

## 2. Two-Layer Bottom Dock Lifecycle

- **Tabs & slider**: `#bottom-dock-tabs` (`timeline` order 10, `what-if` order 20, plus plugin `bottomDock.tab` entries) uses `syncBottomDockTabSlider`, `[data-bottom-dock-summary-for]` slots in `#bottom-dock-summary`, and `#bottom-dock-toggle-btn` (`toggleBottomDockFromHeader`).
- **Open, pin & hold (`bottomDock.ts`, `bottomDockControls.ts`)**:
  - `hover_enter` opens Layer 2 (suppressed by `wb.suppressBottomDockHoverUntilLeave` right after an explicit header collapse); `hover_leave_timeout` (130 ms) closes unless pinned or held (`isBottomDockHeldOpen()`).
  - `click_inside` (or switching inactive tabs, clicking canvas `⑂` badges/swimlanes, creating branches) pins the dock open.
  - `isBottomDockHeldOpen()` stays true during `wb.timelinePlaying`, historical `scrubber_timestamp !== null`, an open `#timeline-more-menu`, or active plugin `ctx.ui.holdBottomDockOpen` tokens.
  - `click_outside` (`eventTargetsElement`, [PIT-47](../lessons/pitfalls.md)) closes the dock unless `isBottomDockOutsideClickLocked()` (`wb.timelinePlaying` or `lockOutsideClick: true` hold); `dismiss` (`#bottom-dock-toggle-btn`, active-tab repeat click, `Esc`) always closes and clears pin. `<TimelineOverlaysIsland>` (`dockStore.ts`) reconciles `#timeline-more-menu`, `#timeline-hover-popover`, and `#timeline-metrics-strip` in place so clicks never detach `ev.target`.

---

## 3. Timeline Scrubber, 3-Tier LOD & Temporal Morph

### 3.1 Keyframe Points & 3-Tier LOD (`timelineModel.ts`, `timeline.ts`)

`buildTimelinePoints` builds `wb.timelinePoints` strictly from scene nodes: one point per `YYYY-MM-DD` (`event_time` / `recorded_at` / `invalidated_at`, skipping undated `1970-01-01` fallback) plus a final `LIVE` point (`date: null`, 最新 / Latest). `resolveTimelineLodTier` switches `#kinetic-track-wrap[data-timeline-lod]` by live column width (`computeTimelineColumnWidthPx`):
- `full` (`≥ 108px`): `.aeon-tick-item` columns with date, diamond pip, 4 density bars, and 2-line summary (`formatTimelineItemSummary`).
- `compact` (`42..108px`): date + density bars, windowing only visible slots (`computeTimelineVisibleIndexRange`) when zoomed.
- `spectrum` (`< 42px`): high-DPI `.aeon-spectrum-canvas` histogram + milestone diamonds + sparse non-overlapping month-snapped labels (`computeSparseTimelineLabels`).
`updateTimelineHoverAtClientX` drives `#timeline-hover-popover`.

### 3.2 Scrubbing, Zoom & Choreography-Coupled Playback

- **Gestures**: Click/drag scrubs (`Shift+drag` runs damped `computeFineScrubIndex` ≥ 14px/step); wheel runs cursor-anchored zoom or pan (`stepTimelineWheelViewport`; `#timeline-zoom-reset-btn` or `0` resets `1.0×`); prev/next or arrows step points (`Shift` or `wb.timelineKeyframesOnly` jumps decision/falsification milestones via `findAdjacentTimelineMilestoneIndex`); `#time-scrubber-label` jumps to `LIVE`. Custom drags lock `body.ks-timeline-dragging` and clean up on `mouseup` + `blur` ([PIT-46](../lessons/pitfalls.md)).
- **Transport (`.timeline-transport-group`, uniform `44×44px` buttons)**: `#timeline-play-btn` (`toggleTimelinePlayback`), `#timeline-speed-btn` (`0.25×..4.0×` via `computeTimelinePlaybackStepDelayMs` and `computeTimelineChoreographyPaceFactor`), and `#timeline-more-btn` (`#timeline-more-menu`: **关键拐点过滤** `wb.timelineKeyframesOnly` and **视角跟随变化** `wb.timelineFollowCamera`). `applyScrubberIndex` coalesces `set_scrubber_timestamp` single-flight (`pendingScrubberTimestamp`) and emits `temporalChange`.
- **Canvas `as_of_time` & camera-lead morph (`canvas/asOfTime.ts`, `canvas/nodeTemporal.ts`)**: `isNodeKnownAsOf` and `statusAsOf` filter nodes identically to host `active_visible_nodes_at_scrubber` ([PIT-36](../lessons/pitfalls.md)). Layout positions stay fixed so nodes fade in place via `stepNodeTemporalTransition` (`wb.nodeTemporalStateMap`): when `wb.timelineFollowCamera` moves the camera, `holdSec` (`computeTimelineCameraLeadDelaySec`) holds pre-step state while the camera arrives first, then eases `presence`, `accentHex`, and `pulse`.

---

## 4. What-If Dock & Counterfactual Canvas Encoding

### 4.1 Branch View Modes, Cards & Modals

`getResolvedWhatIfDetails` and `getOrderedWhatIfBranchIds` (`whatIfModel.ts`) establish deterministic branch order across 3 exclusive modes (`stepWhatIfViewState`):
1. **Mainline (`main`, `showAll = false`)**: shows `main` only; pivot nodes carry `⑂ N`.
2. **Single branch (`what-if/<slug>`, `showAll = false`)**: overlays simulated `falsified` / `stale` cascade counts (`simulatedFalsifiedCount`, `simulatedStaleCount`) onto baseline `main` copies (`filterAndOverlayCounterfactualScene`) and shows `#doc-whatif-sandbox-bar` in the document drawer (rendered by `<WhatIfDockIsland>`).
3. **Compare all (`main`, `showAll = true`)**: renders `main` plus all branch swimlanes side by side without baseline status overlay.

- **Dock & confirmations (`<WhatIfDockIsland>`, `whatIfDock.ts`, `dockStore.ts`, `whatIfModals.ts`)**: `#whatif-branches-track` renders `.whatif-branch-card` items backed by incremental `.keystave/what-if/<slug>.md` files (`parent: main`; `+ 继续推演` → `#whatif-step-modal` → `upsert_what_if_node`; `合入主线` / `放弃方案` → `#whatif-confirm-popover` via `stepWhatIfConfirmPopoverState` → `promote_what_if_branch` / `discard_what_if_branch` with multi-file `mutation_log` undo).
  - When the mainline `pivot_node_id` disappears from `main`, `baseline_changed` (`data-baseline-changed`) is flagged and promote controls disable while view and discard stay available. `#create-whatif-modal` (`openCreateWhatIfModal`, `resolveWhatIfFormPivot`) creates branches via `create_what_if_branch`.

### 4.2 Visual Tokens, Swimlanes & Spotlight

- **Branch tokens (`getWhatIfBranchVisualToken`)**: Assigns swatches by ordered branch index modulo 6 from `themeBranchPalette(theme)` (fallback `WHAT_IF_BRANCH_PALETTES`), giving branch cards dashed `[6, 3.5]` borders, permanent `⑂ <shortLabel>` badges, dashed `[8, 4]` edges, and fork-origin rings (`◎`) on pivots.
- **Swimlanes (`computeWhatIfSwimlaneOffsets`)**: Horizontal lanes stacked below a territory's lowest mainline node (`territories2d.ts` header in 2D; planar caption at `Z = 1.2` via `computeSwimlaneCaptionLayout3D` / `hitTestSwimlaneHeaderBox` in 3D). Dragging a lane header moves all its branch nodes (`applySwimlaneDragDelta`); clicking toggles and frames the branch.
- **Focus & framing (`computeNodeBranchFocusProfile`, `focusWhatIfScenarioOnCanvas`)**: Hovering a branch card or `主线` dims non-target nodes (`0.46` / `0.22` / `0.24`), and `focusWhatIfScenarioOnCanvas` widens `file → project` scope when branch nodes span documents ([PIT-23](../lessons/pitfalls.md)).
