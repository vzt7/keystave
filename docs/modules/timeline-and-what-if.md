# Timeline & What-If

- **Owns**: `apps/desktop/src/workbench/dock/`, `apps/desktop/src/diffAndWhatIf.ts`
- **Tests**: `workbench.test.ts`, `workbench/dock/timelineTransport.test.tsx`: dock markup and open-state machine, header collapse button (`#bottom-dock-toggle-btn`) and active-tab repeat-click toggle, timeline points from the scene, 3-tier LOD and cursor-anchored wheel zoom / pan, non-overlapping sparse labels, Shift fine scrubbing, milestone stepping and choreography-coupled `0.25×..4.0×` playback, uniform square transport buttons and enhancements droplist (`#timeline-more-menu`: pivot filter & camera follow), timeline tick mapping and playhead, the canvas's scrubber filter, the create-what-if pivot, what-if view and confirm-popover state machines, fallback branch palette separation, swimlane layout and drag, focus profile, auto-framing, cloned-baseline dedup, temporal morph.
- **Related**:
  - [storage-and-schema.md](../architecture/storage-and-schema.md): what-if branch data (SQLite only, promote / discard and their undo, §4) and the `as_of_time` rules (§5).
  - [host-and-ipc.md §3](../architecture/host-and-ipc.md): the scrubber and what-if commands this doc calls.
  - [canvas.md](canvas.md): the render pipeline, hit tests and saved node positions that the encoding in §5 plugs into.
  - [canvas-views.md](canvas-views.md): the reveal dispatcher (`revealOnCanvas`) that routes timeline slice and what-if focus requests to the active canvas view.
  - [canvas-themes.md §6](canvas-themes.md): `branch.palette`, the source of branch colors.
  - [drawer-and-editor.md](drawer-and-editor.md): the document drawer that hosts the sandbox bar and the Diff view that uses the line diff in `diffAndWhatIf.ts`.
  - [hud-shell.md](hud-shell.md): global click and `Esc` routing (`globalInput.ts`), i18n.
  - [plugin-kernel.md §3](plugin-kernel.md): the `bottomDock.tab` slot and the `temporalChange` event.
  - [assistant.md](assistant.md) and [mcp.md](../architecture/mcp.md): agents that create and edit branches.

The bottom dock under the canvas has two tabs. **Timeline** (时间轴) replays what the vault showed at a past date; **What-If** (平行推演) creates, compares, promotes and discards counterfactual sandbox branches. This doc also covers how the canvas draws what-if branches and animates nodes when the scrubber moves; the canvas pipeline itself belongs to [canvas.md](canvas.md).

## 1. Rules

1. **No CSS gradients** (`linear-gradient` / `radial-gradient`) anywhere in `#aeon-scrubber-dock`, including inline styles set from `workbench/dock/`. `bottom-dock.css` has none; `workbench.test.ts` only asserts the `data-timeline-gradients="none"` marker, so check new dock CSS by hand.
2. **The dock never resizes the canvas.** `#aeon-scrubber-dock` is a fixed 36px row and `.aeon-dock-sheet` is absolutely positioned at its bottom, so Layer 2 grows upward over the canvas. Camera framing subtracts `BOTTOM_DOCK_OPEN_INSET_PX` (68px, `sceneBounds.ts`) while Layer 2 is open ([PIT-23](../engineering/pitfalls-playbook.md)).
3. **Open and close only through `applyBottomDockOpenState`**, which steps the pure `stepBottomDockOpenState` (`workbench/core/hudModels.ts`) and mirrors the result to the DOM (§2.2). Never set `data-dock-open` directly.
4. **Branch view changes go through `stepWhatIfViewState`**: a single branch and compare-all are mutually exclusive. Then call `set_active_branch` (with `compare_with_main: true`), `renderWhatIfBottomDock(true)` and `revealOnCanvas` (`kind: "whatIf"`, [canvas-views.md](canvas-views.md)), in that order.
5. **Mainline positions never depend on branches.** `computeTerritoryNodeOffsets` solves `main` nodes on their own and only then places branch nodes in swimlanes below, so creating, switching or comparing branches never moves a mainline node.
6. **The HUD never edits `main` to show a branch.** The status overlay (`filterAndOverlayCounterfactualScene`) returns copies of the nodes; the branch rules themselves (SQLite only, never written to `.md`) are in [storage-and-schema.md](../architecture/storage-and-schema.md).
7. **Branch colors stay apart from status colors and mainline accents.** They come from the theme's `branch.palette` ([canvas-themes.md §6.2–6.3](canvas-themes.md)); `workbench.test.ts` checks the fallback `WHAT_IF_BRANCH_PALETTES` against the status colors, the mainline accents and each other with the §6.2 thresholds.
8. **Timeline slots map 1:1 to pointer position across zoom and LOD tiers**: pointer ratios map through `resolveTimelineTickIndexFromViewport` (`resolveTimelineTickIndexFromRatio`, `floor(ratio * N)`, at `1×`), the playhead sits at the slot center (`computeTimelinePlayheadLeftPct`), the track stays fixed at 52px, and columns adapt by width across `full` (two-line summaries), `compact` (date + density bars) and `spectrum` (high-DPI histogram + sparse non-overlapping labels) ([PIT-18](../engineering/pitfalls-playbook.md)).
9. **Dialogs are `.ks-modal-backdrop` modals or the confirm popover**, never native prompts (AGENTS.md §1).

## 2. Bottom dock

Markup lives in `index.html` under `#aeon-scrubber-dock`; `wireBottomDock` (`bottomDockControls.ts`) wires it at boot from `browserEntry.ts`.

### 2.1 Layers and tabs

- **Layer 1** (`#bottom-dock-header`, 36px): tabs in `#bottom-dock-tabs` with a sliding indicator (`syncBottomDockTabSlider`, [DESIGN.md › Segmented controls](../../DESIGN.md#segmented-controls)); a vertical wheel scrolls the tabs sideways. On the right, `#bottom-dock-summary` holds one `[data-bottom-dock-summary-for]` slot per tab (`data-has-summary="false"` hides it when empty), followed by the `24px × 24px` monochrome chevron button `#bottom-dock-toggle-btn` (`toggleBottomDockFromHeader`).
- **Layer 2** (`#bottom-dock-content-drawer`): one `[data-bottom-dock-panel]` per tab, 66px tall. It collapses with `grid-template-rows: 0fr -> 1fr` plus an 8px `translate3d`.

`setActiveBottomDockTab(tabId)` sets `data-active-dock-tab`, toggles tab buttons (`aria-selected`) and panels (`hidden`), recomputes `data-has-summary`, closes the confirm popover when leaving `what-if`, and sends `close` / `open` / `activate` lifecycle events for the `bottomDock.tab` slot. The core tabs are `timeline` (order 10) and `what-if` (order 20); plugins can add more ([plugin-kernel.md §3](plugin-kernel.md)).

### 2.2 Open, pin and hold

| Action | Trigger | Result |
| :--- | :--- | :--- |
| `hover_enter` | pointer enters the dock (ignored while `wb.suppressBottomDockHoverUntilLeave` is set after an explicit header collapse until `mouseleave`) | open; pin unchanged |
| `open` | `ctx.ui.setBottomDockOpen(true, { pin: false })` or `holdBottomDockOpen()` (default `pin: false`) | open; hover and pin unchanged |
| `hover_leave_timeout` | 130 ms after the pointer leaves (`scheduleBottomDockHoverClose`) | stays open if pinned or held (`isBottomDockHeldOpen`) |
| `click_inside` | mousedown or click in the dock (outside `#bottom-dock-toggle-btn` and `[data-bottom-dock-tab]`), clicking an inactive tab (`handleBottomDockTabClick`), a canvas what-if chip or swimlane header, a created branch, an assistant what-if action, `ctx.ui.setBottomDockOpen(true)` | open and pinned |
| `click_outside` | a document click outside the dock (`globalInput.ts`, checked via `eventTargetsElement`, [PIT-47](../engineering/pitfalls-playbook.md); closes an open `#timeline-more-menu` first) | stays open only when `isBottomDockOutsideClickLocked()` is true (`wb.timelinePlaying` or `holdBottomDockOpen({ lockOutsideClick: true })`); else closed, pin cleared |
| `dismiss` | `#bottom-dock-toggle-btn`, repeat-clicking the active tab while pinned/held (`collapseBottomDockFromHeader`), `Esc` (after an open confirm popover or `#timeline-more-menu` has been closed), or `ctx.ui.setBottomDockOpen(false)` | closed, pin cleared |

`isBottomDockHeldOpen()` (`bottomDock.ts`) returns true whenever timeline auto-playback (`wb.timelinePlaying`) is running, a historical time-travel slice (`scrubber_timestamp !== null`) is active, `#timeline-more-menu` is open, or any active plugin holds a lock via `ctx.ui.holdBottomDockOpen` ([plugin-kernel.md §3](plugin-kernel.md))—keeping Layer 2 open across pointer leave without trapping outside canvas clicks once playback stops.

`applyBottomDockOpenState` writes `data-dock-open`, `data-dock-pinned` and `data-dock-held` on the dock, syncs `#bottom-dock-toggle-btn`, writes `data-bottom-dock-open` on `#ks-graph-pane` (lifting `.canvas-zoom-hud` by 68px and shortening the project overview drawer), and emits `bottomDock.tab` `open` / `close` lifecycle notifications on transitions so plugin holds clean up on collapse. It re-measures the timeline ruler only on a closed → open transition, and `renderTimelineMoreMenuContent` updates toggle states in place so clicking inside `#timeline-more-menu` never detaches `ev.target` mid-gesture ([PIT-47](../engineering/pitfalls-playbook.md)). Closing hides `#timeline-hover-popover`, `#timeline-more-menu` and dismisses the confirm popover.

## 3. Timeline

### 3.1 Points, LOD tiers and ruler

`renderAeonTimelineRuler(scrubber_timestamp)` runs on every snapshot (`workspaceSync.ts`) and memoizes `wb.timelinePoints` via `buildTimelinePoints`, from the scene's nodes alone (all branches included):

- one point per day (`YYYY-MM-DD`) on which a node happened (`event_time`, else `recorded_at`) or was invalidated (`invalidated_at`), oldest first. A node with no date at all (`recorded_at` `1970-01-01`) gets no point of its own;
- a final live point (`date: null`, label 最新 / Latest).

Each dated point counts facts, decisions (`decision` + `outcome`), other nodes, and invalidations. Its summary is the first node's content without its id and `@` tokens (`formatTimelineItemSummary`), else 展示当前全部进展与结论. The live point counts every node by the same types, and the `falsified` ones.

`resolveTimelineLodTier` (`timelineModel.ts`) picks one of three detail tiers from each slot's live pixel width (`computeTimelineColumnWidthPx`) and writes `data-timeline-lod` on `#kinetic-track-wrap`:

- `full` (`>= 108px`): `.aeon-tick-item` columns with date, diamond pip, four density bars, and a two-line summary;
- `compact` (`42px..108px`): `.aeon-tick-item` columns with stacked date and density bars (no single-character summary wrapping); when zoomed in, only the visible slice (`computeTimelineVisibleIndexRange`) is mounted;
- `spectrum` (`< 42px`): a high-DPI `.aeon-spectrum-canvas` drawing daily stacked event bars (normalized across dated points) and milestone diamonds for decision / falsification days, paired with non-overlapping major date labels (`computeSparseTimelineLabels`) that snap to month boundaries.

A single delegated pointer handler (`updateTimelineHoverAtClientX`) drives `#timeline-hover-popover` with the date, counts, summary, up to six node chips (plus an overflow count), and—when columns are dense—nearby slice pills and a zoom / fine-scrub hint.

### 3.2 Scrubbing, zoom and playback

| Input | Effect |
| :--- | :--- |
| click or drag on `#kinetic-track-wrap` | jump / scrub to the slot under the pointer |
| `Shift` + drag on `#kinetic-track-wrap` | damped precision scrubbing (`computeFineScrubIndex`, at least `14px` per step) |
| wheel on `#kinetic-track-wrap` | cursor-anchored zoom (vertical / pinch) or horizontal pan (`stepTimelineWheelViewport`); `Alt`+drag or middle-drag also pans when zoomed |
| `#timeline-zoom-reset-btn` (or `0` while open) | reset zoom to `1.0×` (`#kinetic-viewport-window` shows the active zoom window on the top rail) |
| `#timeline-prev-btn` / `#timeline-next-btn`, or `ArrowLeft` / `ArrowRight` | one point back / forward (`Shift` or `wb.timelineKeyframesOnly` jumps to the adjacent decision / falsification pivot via `findAdjacentTimelineMilestoneIndex`) |
| click `#time-scrubber-label` | back to the live point |
| `#timeline-play-btn` (`toggleTimelinePlayback`, icon-only) | advance across points (or pivots when `wb.timelineKeyframesOnly` is active) using choreography-coupled dwell (`computeTimelinePlaybackStepDelayMs`), restarting from `0` when at the end |
| `#timeline-speed-btn` | cycle 0.25× / 0.5× / 1.0× / 1.5× / 2.0× / 4.0× (`formatTimelinePlaybackSpeed`, coupling camera glide and node morph via `computeTimelineChoreographyPaceFactor`) |
| `#timeline-more-btn` (`toggleTimelineMoreMenu`) | open `#timeline-more-menu` above the dock with enhancement toggles: **关键拐点过滤** (`wb.timelineKeyframesOnly`) and **视角跟随变化** (`wb.timelineFollowCamera`, calling `revealOnCanvas` with `kind: "timeSlice"` — `focusTimelineSliceOnCanvas` on the built-in canvas — ahead of the temporal morph via `computeTimelineCameraLeadDelaySec`); an active toggle lights `.tl-more-active-dot` |

All buttons in `#bottom-dock-panel-timeline .timeline-transport-group` share a uniform `44px × 44px` square footprint. Any manual move stops playback. Scrubbing and zoomed panning call `preventDefault()` on `mousedown`, lock `body.ks-timeline-dragging` (`ew-resize`, `user-select: none`) and release on both `mouseup` and `window` `blur` ([PIT-46](../engineering/pitfalls-playbook.md)). `#time-scrubber-input` is an invisible range input (`pointer-events: none`) that holds the index.

`applyScrubberIndex(idx)` deduplicates identical steps, keeps zoomed viewports following stepped indices (`ensureTimelineIndexVisible`), moves the fill and thumb, runs camera-first framing when `wb.timelineFollowCamera` is enabled, primes the temporal morph (§3.4), emits the plugin `temporalChange` event (the date, or `LIVE`), and coalesces `set_scrubber_timestamp` through a single-flight queue (`pendingScrubberTimestamp`) so rapid dragging never rubber-bands.
The host keeps the timestamp in its scene view and resets it to live when the project changes; it filters nothing, it only counts.

### 3.3 Summary strip

- `#time-scrubber-label` / `#time-scrubber-text`: 最新状态 (Latest) at the live point, else 历史回看 · <date> (Viewing · <date>), with a `historical` class.
- `#timeline-active-summary`: the selected point's summary.
- `#timeline-metrics-strip`: 展示 N 项 (`latest_frame.active_visible_nodes_at_scrubber`), 当时仍有效 N 项 (`restored_falsified_nodes_at_scrubber`, shown when > 0) and 已证伪 N 项 (`overview.falsified_nodes`, shown when > 0).

### 3.4 What the canvas shows at a date

`sceneStatic.ts` and `sceneBounds.ts` decide per node with `isNodeKnownAsOf` (`canvas/asOfTime.ts`), the `as_of_time` filter of [storage-and-schema.md §5](../architecture/storage-and-schema.md) compared by day: a node shows at scrubber date *d* when its `recorded_at` is on or before *d* and its `event_time`, if any, is too. A `falsified` node whose `invalidated_at` is after *d* draws as `active` (`statusAsOf`). The host's count in the metrics strip (`active_visible_nodes_at_scrubber`, `scene_view.rs`) applies the same filter to every scene node, whatever the branch view ([PIT-36](../engineering/pitfalls-playbook.md)).

Layout slots depend only on branch visibility, never on the scrubber, so nodes fade in place instead of reflowing. Each frame `stepNodeTemporalTransition` (`canvas/nodeTemporal.ts`) eases the node's entry in `wb.nodeTemporalStateMap` (key `<id>::<branch>`):

- `holdSec` (seeded from `computeTimelineCameraLeadDelaySec` when `wb.timelineFollowCamera` moves the camera ≥ 10px: `240–420ms × paceFactor` scaled by pan/zoom distance, capped at 70ms during continuous scrubbing, ≤ 36% of `computeTimelinePlaybackStepDelayMs`, and `appearHold ≤ 360ms` on newly appearing nodes so they materialize as the camera arrives) holds the pre-step `presence`, `accentHex` and `heldStatus` while the camera glides into position first (`wb.cameraTimelineLeadSec`, `wb.cameraTimelineOmegaScale`), then ignites any deferred `pendingPulse`. `focusTimelineSliceOnCanvas` filters targets with `isNodeKnownAsOf` so backfilled nodes (`recorded_at > event_time`, [PIT-36](../engineering/pitfalls-playbook.md)) never pull the camera to empty space before their `recorded_at` day;
- `presence` moves toward 1 or 0 (exponential, default rate `7.2/s`, or speed-coupled `morphRate` `4.2 / paceFactor` during timeline steps) and drives the fade and sculptural entrance lift (`12.5px` in 2D, `-18px` in 3D); below 0.012 the node card/sculpture is skipped while its territory deck/island stays anchored;
- `accentHex` cross-fades toward the status color (`lerpHexColor`);
- `pulse` decays (`2.8/s` default, softened with `morphRate` during slow-motion playback) and drives a short lift.

Edges take the lower presence and the higher pulse of their endpoints (`edgeStyling.ts`). `triggerSmoothTemporalSliceTransition` primes appearing, disappearing and status-changing nodes across `prevDate -> targetDate` (holding pre-step state during `holdSec`); no screen-space ripple is drawn.

## 4. What-If dock

### 4.1 Branch list

`getResolvedWhatIfDetails` (`whatIfModel.ts`) returns the host's `overview.what_if_details`, plus an inferred entry for any branch in `overview.branches` that has none (pivot: the first node a step links to outside the branch, else none, so it gets no `⑂ N` badge; title: the slug). `getOrderedWhatIfBranchIds` orders branches as `overview.branches`, then the details, then node branch ids; that order sets colors (§5.1) and lane order (§5.3).

### 4.2 View modes

| Mode | `active_branch_id` | `showAllWhatIfBranches` | Canvas shows (`shouldShowNodeInBranchView`) |
| :--- | :--- | :--- | :--- |
| Mainline | `main` | false | `main` only; pivot nodes carry a `⑂ N` badge |
| Single branch | `what-if/<slug>` | false | `main` plus that branch, with the status overlay (§5.2) |
| Compare all | `main` | true | `main` plus every branch, no overlay |

`stepWhatIfViewState` actions: `switch_main`, `toggle_show_all`, `select_branch`, `click_status_pill` (back to mainline from either other mode).

### 4.3 Layer 1 summary

- `#whatif-tab-count-pill`: the number of branches.
- `#whatif-active-branch-pill` / `#whatif-active-branch-text`: 主线 (Mainline), 全方案对比中 (Comparing All) or 推演中 · <name> (Simulating · <name>), tinted with the branch's colors. Clicking it returns to mainline.
- `#whatif-active-summary`: 假设：<hypothesis> on a branch, else the mode's summary.
- `#whatif-metrics-strip`: 共 N 个推演方案 or 暂无推演方案; the mode (主线内容 · 实时保存, 独立试算 · 不改动原文档, 同屏对比全部方案); on a single branch, 模拟证伪 N · 连锁待复核 N from the overlay counts.

### 4.4 Layer 2 panel

The buttons are `#whatif-main-branch-btn` (主线, `switch_main`), `#whatif-show-all-toggle-btn` (同屏对比全部方案, `toggle_show_all`, mirrored in `data-show-all` and `aria-pressed`) and `#whatif-new-branch-btn` (+ 新建推演, opens the create modal). `#whatif-branches-track` holds one `.whatif-branch-card` per branch (`data-whatif-branch`):

- name, 自 <pivot> 分叉 · N 项 (From <pivot> · N), hypothesis;
- `+ 继续推演` (`data-whatif-add-step`): switches to the branch if needed, then opens the step modal;
- 合入主线 (`data-whatif-promote`) and 放弃方案 (`data-whatif-discard`): open the confirm popover (§4.5).

Clicking a card selects its branch and frames it; hovering a card sets `wb.hoveredWhatIfBranchId` for the spotlight (§5.4), and hovering 主线 while on a branch or comparing spotlights the mainline. With no branches the track shows one card that opens the create modal. `renderWhatIfBottomDock` rebuilds the track only when its signature changes or when called with `true`.

### 4.5 Promote and discard confirmation

`#whatif-confirm-popover` follows `stepWhatIfConfirmPopoverState`. It opens above the dock sheet, centered on the clicked button; the same button again closes it, another promote / discard button retargets it, and cancel, outside click, `Esc`, switching tab or closing the dock dismiss it. Confirming a promote calls `promote_what_if_branch` and frames the mainline at the pivot; confirming a discard calls `discard_what_if_branch` and frames compare-all or the mainline. Both are undoable from mutation history; their effects are in [storage-and-schema.md §4](../architecture/storage-and-schema.md) and [host-and-ipc.md §3](../architecture/host-and-ipc.md).

### 4.6 Modals

- `#create-whatif-modal` (`openCreateWhatIfModal(pivot?)`, submit in `wireCreateWhatIfModal`): pivot select of mainline nodes (`#whatif-pivot-select`, preselecting the given node, else the focused one when it is a mainline node, `resolveWhatIfFormPivot`; else an empty 选择分叉起点节点… option), slug (`#whatif-slug-input`, default `plan-<pivot>-<n>`, or `plan-<n>` without a pivot, reduced to lowercase letters, digits, CJK, `_` and `-`, previewed in `#whatif-branch-preview`), and empty hypothesis and decision fields whose placeholders show examples. Submit calls `create_what_if_branch` (title = slug), selects the `what-if` tab, opens and pins the dock, and frames the new branch.
  - With no pivot chosen while mainline nodes exist, submit toasts `whatif.pivotRequired` and keeps the modal open; with none to choose it sends no `pivot_node_id`. An empty decision sends 平行分支行动结论 (`whatif.decisionFallback`).
- `#whatif-step-modal` (`openWhatIfStepModal({ branchId, editNodeId, defaultTargetNodeId, defaultRelation })`): uses the given branch, else the active one, else the first; with no branch at all it opens the create modal instead. The target select lists the branch's steps ([沙盒]) and then the case's mainline nodes ([主线]); relation is `causes` / `supports` / `depends_on` / `falsifies` / `supersedes` (an edited step's own relation comes from `resolveCounterfactualStepRelation`); type defaults to `outcome`. Submit calls `upsert_what_if_node` with the selected target, else the branch's pivot, else no target (an unlinked step).

### 4.7 Sandbox bar in the document drawer

`#doc-whatif-sandbox-bar` sits in the document drawer's markup; `renderWhatIfSandboxDrawerBar` (`whatIfDock.ts`) fills it, and it shows only in single-branch mode. It shows the branch name, 独立沙盒试算 · 原文档未改动, the overlay impact pills, the actions `+ 继续推演`, 合入主线 and 主线 (return to mainline), and one row per step: type, id, relation to its target (`<-`, `->`, `!`, `~`) and content. Clicking a row centers and selects the step; 编辑 opens the step modal on it; 删除 (shown only when the branch has more than one step) and the bar's 合入主线 each confirm through `#ks-action-confirm-modal` before calling `delete_what_if_node` or `promote_what_if_branch`.

### 4.8 Other entry points

Canvas clicks (`canvas/interaction/canvasClick.ts`) select the `what-if` tab and pin the dock:

- a `⑂ <label>` badge on a branch node, or a `⑂ N` badge on a pivot (its first branch), toggles that branch on or off;
- the detail card's what-if row offers 从这里分叉推演 (create modal), 打开平行推演 (switch to the branch) or 继续推演 (step modal);
- a swimlane header click toggles its branch (§5.3).

The assistant ([assistant.md](assistant.md)) and external agents ([mcp.md](../architecture/mcp.md)) also create and edit branches; the dock picks them up from the next snapshot.

## 5. Counterfactual encoding on the canvas

### 5.1 Branch identity

`getWhatIfBranchVisualToken(branchId)` (`whatIfModel.ts`) calls `resolveWhatIfBranchVisualToken` with the ordered branch list and `themeBranchPalette(theme)` (the theme's `branch.palette`), falling back to the six `WHAT_IF_BRANCH_PALETTES` when the theme has none. A branch's palette index is its position in the ordered list modulo the palette length, so colors repeat after six branches; an FNV-1a hash of the id is used only for a branch missing from the list. The token carries accent, text, badge, lane and card tints, a `shortLabel` (the slug, cut to 12 characters plus `…` when longer than 13), card dashes `[6, 3.5]` and edge dashes `[8, 4]`. The mainline token is fixed and solid.

On the canvas a branch node has a dashed border, a tinted surface and a permanent `⑂ <shortLabel>` badge (2D cards, GL card pass, 3D captions, detail cards). Branch edges are dashed, with a moving dash offset in 2D, and a fork-origin ring (◎) marks where a branch edge leaves its mainline pivot. Mainline pivot nodes show `⑂ N`.

### 5.2 Cloned baseline and status overlay

A SQLite branch holds copies of the mainline nodes and edges so the host can compute its cascade. `filterAndOverlayCounterfactualScene(nodes, edges, activeBranchId, showAll)` (used by `sceneStatic.ts`, `sceneBounds.ts`, the hit tests, the dock and the modals):

- drops branch copies of mainline nodes, and branch edges whose source, target and relation match a mainline edge;
- in single-branch mode, draws a mainline node with its branch copy's status and `invalidated_at` when they differ, and counts new `falsified` / `stale` nodes in `simulatedFalsifiedCount` / `simulatedStaleCount`.

### 5.3 Swimlanes

`computeTerritoryNodeOffsets` (`workbench/layout/territoryNodeOffsets.ts`) solves a territory's mainline nodes first, then `computeWhatIfSwimlaneOffsets` gives each branch its own horizontal lane below the lowest mainline node, ordered by branch order and then by id. Inside a lane, columns follow depth in the branch's own DAG (ties by `event_time`, then layer), with at most two rows per column, starting near the pivot's x. The returned `WhatIfSwimlaneBandLayout` bounds feed the lane fill and header: in 2D a header bar with a `WHAT-IF` badge (`territories2d.ts`), in 3D a caption drawn on the lane plane at Z = 1.2 (`computeSwimlaneCaptionLayout3D`, `drawMinimalSwimlaneCaption3D`, hit-tested by `hitTestSwimlaneHeaderBox`).

Dragging a header more than 4px moves every node of that lane together (`applySwimlaneDragDelta`; Shift locks the axis; in 3D the drag follows the ground plane) and saves them as custom node positions ([canvas.md](canvas.md)). A click without a drag toggles the branch and frames it.

### 5.4 Focus, spotlight and framing

`computeNodeBranchFocusProfile(id, branchId, buildBranchFocusContext())` scales each node's alpha:

| Context | Alpha |
| :--- | :--- |
| hovering a branch card | that branch and its pivot 1.0; other mainline nodes 0.46; other branches 0.22 |
| hovering the 主线 button | mainline 1.0; branch nodes 0.24 |
| single branch, no hover | the branch and its pivot 1.0; everything else 0.66 |
| otherwise | 1.0 |

`focusWhatIfScenarioOnCanvas(target)` (`canvas/cameraFocus.ts`) frames the scenario inside the canvas area above an open Layer 2, leaving preview mode for the canvas first:

- `branch`: the pivot plus the branch's nodes (zoom at most 0.92); selects the pivot and pulses the branch nodes;
- `compare-all`: every branch with its pivot;
- `main`: the pivot's mainline territory, or the whole scene when leaving compare-all.

For `branch` and `compare-all`, a canvas scoped to one file switches to project scope when the scenario has nodes outside that file ([PIT-23](../engineering/pitfalls-playbook.md)).

## 6. Code map

| File / folder | Responsibility |
| :--- | :--- |
| [`bottomDock.ts`](../../apps/desktop/src/workbench/dock/bottomDock.ts) | `setActiveBottomDockTab`, `applyBottomDockOpenState` |
| [`bottomDockControls.ts`](../../apps/desktop/src/workbench/dock/bottomDockControls.ts) | `wireBottomDock`: hover / click wiring, 130 ms close timer, tab clicks and wheel, slider observers |
| [`dockTabSlider.ts`](../../apps/desktop/src/workbench/dock/dockTabSlider.ts) | tab indicator position and scroll-into-view |
| [`timelineModel.ts`](../../apps/desktop/src/workbench/dock/timelineModel.ts) | pure LOD tiers, cursor-anchored wheel zoom / pan, sparse labels, fine scrubbing, milestone stepping, adaptive playback |
| [`timeline.ts`](../../apps/desktop/src/workbench/dock/timeline.ts) | timeline points, multi-LOD ruler and spectrum canvas, hover popover, `applyScrubberIndex`, playback, slice pulse |
| [`timelineControls.ts`](../../apps/desktop/src/workbench/dock/timelineControls.ts) | `wireTimelineControls`: track scrubbing, wheel zoom / pan, Shift fine scrub, transport and pivot controls |
| [`whatIfModel.ts`](../../apps/desktop/src/workbench/dock/whatIfModel.ts) | resolved branch details, branch order, visual tokens, focus context, display names |
| [`whatIfDock.ts`](../../apps/desktop/src/workbench/dock/whatIfDock.ts) | `renderWhatIfBottomDock`, branch cards, confirm popover, sandbox bar |
| [`whatIfControls.ts`](../../apps/desktop/src/workbench/dock/whatIfControls.ts) | Layer 2 buttons, create-branch and step form submits |
| [`whatIfModals.ts`](../../apps/desktop/src/workbench/dock/whatIfModals.ts) | `openCreateWhatIfModal`, `openWhatIfStepModal` |
| [`diffAndWhatIf.ts`](../../apps/desktop/src/diffAndWhatIf.ts) | pure helpers: branch resolution, view and popover state machines, palettes and tokens, focus profile, swimlane layout and drag, overlay, step relation; plus the Markdown line diff (`computeMarkdownLineDiff`, `resolveMutationBeforeAfterMarkdown`) used by the Diff view in `workbench/drawer/mutationDiff.ts` |
