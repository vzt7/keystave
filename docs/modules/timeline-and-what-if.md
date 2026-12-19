# Timeline & What-If Sandbox

- **Entry points**: `apps/desktop/src/workbench/dock/`, [`apps/desktop/src/diffAndWhatIf.ts`](../../apps/desktop/src/diffAndWhatIf.ts)
- **Tests**: [`timelineTransport.test.tsx`](../../apps/desktop/src/workbench/dock/timelineTransport.test.tsx), [`WhatIfDockIsland.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDockIsland.test.tsx), [`WhatIfDialogs.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDialogs.test.tsx), [`AgentBranchBarIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentBranchBarIsland.test.tsx), [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: bi-temporal `as_of_time` & SQLite sandbox schema: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); IPC commands: [`ipc-and-mcp-contracts.md` §2](../standards/ipc-and-mcp-contracts.md#2-workbench-commands-dispatch_ipc); branch palette validation: [`schemas-and-modes.md` §3.3](../standards/schemas-and-modes.md#33-validation-rules--auto-branch-palettes); canvas pipeline & reveal routing: [`canvas-engine.md`](canvas-engine.md); drawer sandbox bar & mutation diff: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `bottomDock.tab` & holds: [`plugin-kernel.md`](plugin-kernel.md)

The bottom dock (`#aeon-scrubber-dock`) hosts two core tabs—**Timeline** (historical `as_of_time` replay) and **What-If** (isolated scenario-simulation branches for testing assumptions, stress-testing failures, and exploring future alternatives backed by `.keystave/what-if/*.md`)—plus What-If swimlane and temporal-morph encoding on the canvas.

---

## 1. Core Invariants

1. **Zero CSS gradients** anywhere in `#aeon-scrubber-dock` (`data-timeline-gradients="none"`).
2. **Never resizes the canvas.** Layer 1 (header summary row) stays fixed; Layer 2 (content drawer) floats upward over the canvas. Camera framing accounts for the open dock inset ([PIT-23](../lessons/pitfalls.md)).
3. **Pure state machines.** Dock open/pin/hold transitions flow through `stepBottomDockOpenState` (`core/hudModels.ts`); branch view transitions flow through `stepWhatIfViewState` → `set_active_branch` → `revealOnCanvas({ kind: "whatIf" })`.
4. **Mainline layout & Markdown invariance.** Mainline node positions solve before placing what-if swimlanes below, and scenario scene overlays clone nodes in memory without mutating `main` or `.md` files.
5. **1:1 pointer-to-slot tick mapping ([PIT-18](../lessons/pitfalls.md)).** `#time-scrubber-input` stays `pointer-events: none` while pointer positions map directly onto slot indices and center the playhead over the kinetic track.

---

## 2. Two-Layer Bottom Dock Lifecycle

`bottomDock.ts` and `bottomDockControls.ts` coordinate `#bottom-dock-tabs` (`timeline`, `what-if`, plus plugin `bottomDock.tab` entries via `delegationBound` click delegation mirroring `#ks-ribbon`, so plugin tabs mounted before or after `wireBottomDock()` share one handler without duplicate toggle-collapse) across two layers:
- **Hover peek vs pin**: Hovering the header peeks Layer 2 (suppressed immediately after explicit collapse until pointer leave); clicking inside, switching inactive tabs, interacting with canvas `⑂` badges/swimlanes, or creating a branch pins it open.
- **Hold locks**: Layer 2 stays held open during active timeline playback, historical scrubbing (`scrubber_timestamp !== null`), an open timeline menu, or active plugin `ctx.ui.holdBottomDockOpen` tokens.
- **Dismissal**: Outside clicks (`composedPath`, [PIT-47](../lessons/pitfalls.md)) close the dock unless playback or an outside-click lock is active; explicit collapse, repeat-clicking the active tab, or `Esc` always closes and clears pin. `<TimelineOverlaysIsland>` (`dockStore.ts`) reconciles menus and hover popovers in place so clicks never detach `ev.target`.

---

## 3. Timeline Scrubber, 3-Tier LOD & Temporal Morph

- **Keyframes & 3-tier LOD (`timelineModel.ts`, `timeline.ts`)**: Builds one point per dated `YYYY-MM-DD` scene event (skipping undated `1970-01-01` fallback) plus a final `LIVE` point (`date: null`). Under `canvasScope === "file"`, keyframes, `#timeline-metrics-strip` counts, temporal transitions, and camera-follow focus all scope strictly to the active document without forcing `project` scope. Track density adapts automatically by column width across `full` (date + density bars + summary), `compact` (windowed date + bars), and `spectrum` (high-DPI histogram canvas + sparse month labels).
- **Scrubbing, zoom & playback**: Supports click/drag scrubbing (`Shift+drag` fine scrub, cleaning up drag state on `mouseup` + `blur`, [PIT-46](../lessons/pitfalls.md)), cursor-anchored wheel zoom/pan, milestone stepping, variable-speed playback, keyframe-only filtering, and camera-follow toggle. `set_scrubber_timestamp` coalesces single-flight.
- **Canvas history.** [Core day and status rules](../arch/storage-and-bitemporal.md#4-bi-temporal-queries--non-destructive-stale-cascade) drive recall, the renderer and the webview. Affected nodes carry sorted `status_changes` with `day` and `status`. The timeline includes transition days and `canvas/asOfTime.ts` finds the latest applicable change locally by binary search. Layout positions stay fixed as nodes fade and change status. With camera-follow enabled, transitions pause briefly for the camera.

---

## 4. What-If Dock & Scenario Canvas Encoding

- **Three exclusive branch modes (`whatIfModel.ts`, `<WhatIfDockIsland>`)**:
  1. **Mainline (`main`)**: mainline only; pivot nodes display `⑂ N` fork badges.
  2. **Single branch (`what-if/<slug>`)**: overlays simulated `falsified`/`stale` cascades onto cloned mainline baselines and shows the drawer sandbox bar (edit/delete buttons respect `read_only_newer_format`).
  3. **Compare all (`main`, compare enabled)**: renders mainline alongside all branch swimlanes without baseline status overlay.
- **Bottom dock & empty state (`bottom-dock.css`, `WhatIfDockIsland.tsx`)**: `#bottom-dock-panel-whatif` expands to `86px` (`72px` card well with visible horizontal scrollbar) for two-line hypothesis cards, and its triggers (`.whatif-new-btn`, `.whatif-empty-btn`, `.whatif-action-btn`) keep borderless surface-tint hovers (`border-color: transparent`).
  - When zero branches exist, `.whatif-empty-state` offers manual branch creation alongside a prefill-only AI composer trigger (`/whatif ...`, never firing a turn automatically, rendered with the built-in `robot` `mgc_bot_line` icon rather than `sparkles`). When Compare-All mode is enabled, cards switch to `.whatif-compare-metrics` (`computeAllWhatIfBranchMetrics`) showing step counts, simulated falsified/stale counts, and baseline drift side-by-side.
- **Create & step dialogs (`WhatIfDialogs.tsx`, `diffAndWhatIf.ts`)**: `<CreateWhatIfDialog>` separates friendly `title` from unique ASCII `scenario-N` slugs (`deriveAsciiWhatIfSlug`), adds searchable pivots with document prefixes across multi-case vaults (propagating pivot `case_id`), lets users choose `initial_relation` (`causes` / `falsifies` / `supersedes`), and omits blank `decision_content`. `<WhatIfStepDialog>` loads domain kinds via `listModeCompletionKinds`, starts new steps empty, and accepts optional `@time` and `@entity` inputs.
- **Metadata editing & branch cloning (`WhatIfDialogs.tsx`, `WhatIfDockIsland.tsx`, `what_if.rs`)**: `<EditWhatIfMetaDialog>` updates display `title`/`hypothesis` in `.keystave/what-if/<slug>.md`, while Clone (`clone_what_if_branch`) copies all sandbox steps, edges, entities, and sources into a new branch.
- **File conflicts.** Creating a branch requires a free path. Promotion requires a readable branch with at least one step. Branch removal, mainline changes and their undo entry share the same [recoverable batch](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol). Undo refuses to overwrite a branch recreated under the same name.
- **Step edits.** Text edits retain other metadata, including lifecycle dates, and all unrelated edges. Changing the selected relation replaces just that pair. Adding, editing and deleting steps record the original branch file for [undo](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol). A multi-step Core upsert records one entry. Invalidation and review of branch-owned steps persist in the branch Markdown and can be undone.
- **Step identity.** Only an explicit step ID can edit an existing step. Core allocates anonymous steps under the project write lock, checking the branch file, its projection and main. Duplicate step IDs and steps that shadow the pivot are ambiguous and block promotion.
- **Promotion adds nodes to main.** Core syncs current Markdown before checking the pivot and assigning IDs. An ID already in use on main receives a fresh ID. All six structured relations between promoted steps follow the mapping, including forward references. External references, prose and citations stay intact. A final append-only check protects against concurrent edits. [Core tests](../../crates/keystave-core/tests/what_if_identity.rs) cover clones, conflicts, rebuild and undo. [Workbench tests](../../crates/keystave-renderer/tests/what_if_promotion.rs) exercise both promotion orders and concurrent step writers.
- **Persistence, impact previews & guardrails (`whatIfDock.ts`, `whatIfModals.ts`, `what_if.rs`)**: Sandboxes persist in `.keystave/what-if/<slug>.md` (`parent: main`) with multi-edges (`causes`, `supports`, `depends_on`, `links`, `falsifies`, `supersedes`), `@entity`, `@time`, `@source`, and persistent `Vault::invalidate` across `rebuild`. Promoting or discarding renders `computeWhatIfBranchImpactSummary` previews (in `<WhatIfConfirmDialog>` and `#whatif-confirm-popover`) with atomic multi-file `mutation_log` undo; `baseline_changed` disables promotion while keeping inspection, cloning, and discard available.
- On sync, the [branch projection cache](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol) reuses unchanged baselines. The workbench returns to `main` if another writer removes the selected branch.
- **Multi-branch pivots & swimlanes (`CanvasNodeDetailIsland.tsx`, `canvasClick.ts`)**: `⑂ N` pivot badges cycle across attached branches when `N > 1`, while the node detail inspector lists every attached branch chip alongside a `New What-If` action. Ordered branch swatches come from the active theme's branch palette (dashed borders/edges, `⑂` badges, fork-origin rings). Swimlanes stack horizontally below each territory's lowest mainline node, drag as a unit, re-focus on header click when already active without bouncing to `main`, and dim non-target nodes on focus while widening `file → project` scope when a branch spans documents ([PIT-23](../lessons/pitfalls.md)).
