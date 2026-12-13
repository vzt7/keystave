# Timeline & What-If Sandbox

- **Entry points**: `apps/desktop/src/workbench/dock/`, [`apps/desktop/src/diffAndWhatIf.ts`](../../apps/desktop/src/diffAndWhatIf.ts)
- **Tests**: [`timelineTransport.test.tsx`](../../apps/desktop/src/workbench/dock/timelineTransport.test.tsx), [`WhatIfDockIsland.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDockIsland.test.tsx), [`WhatIfDialogs.test.tsx`](../../apps/desktop/src/workbench/ui/WhatIfDialogs.test.tsx), [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: bi-temporal `as_of_time` & SQLite sandbox schema: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); IPC commands: [`ipc-and-mcp-contracts.md` §2](../standards/ipc-and-mcp-contracts.md#2-workbench-commands-dispatch_ipc); branch palette validation: [`schemas-and-modes.md` §3.3](../standards/schemas-and-modes.md#33-validation-rules--auto-branch-palettes); canvas pipeline & reveal routing: [`canvas-engine.md`](canvas-engine.md); drawer sandbox bar & mutation diff: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `bottomDock.tab` & holds: [`plugin-kernel.md`](plugin-kernel.md)

The bottom dock (`#aeon-scrubber-dock`) hosts two core tabs—**Timeline** (historical `as_of_time` replay) and **What-If** (isolated counterfactual branches backed by `.keystave/what-if/*.md`)—plus counterfactual swimlane and temporal-morph encoding on the canvas.

---

## 1. Core Invariants

1. **Zero CSS gradients** anywhere in `#aeon-scrubber-dock` (`data-timeline-gradients="none"`).
2. **Never resizes the canvas.** Layer 1 (header summary row) stays fixed; Layer 2 (content drawer) floats upward over the canvas. Camera framing accounts for the open dock inset ([PIT-23](../lessons/pitfalls.md)).
3. **Pure state machines.** Dock open/pin/hold transitions flow through `stepBottomDockOpenState` (`core/hudModels.ts`); branch view transitions flow through `stepWhatIfViewState` → `set_active_branch` → `revealOnCanvas({ kind: "whatIf" })`.
4. **Mainline layout & Markdown invariance.** Mainline node positions solve before placing what-if swimlanes below, and counterfactual scene overlays clone nodes in memory without mutating `main` or `.md` files.
5. **1:1 pointer-to-slot tick mapping ([PIT-18](../lessons/pitfalls.md)).** `#time-scrubber-input` stays `pointer-events: none` while pointer positions map directly onto slot indices and center the playhead over the kinetic track.

---

## 2. Two-Layer Bottom Dock Lifecycle

`bottomDock.ts` and `bottomDockControls.ts` coordinate `#bottom-dock-tabs` (`timeline`, `what-if`, plus plugin `bottomDock.tab` entries via `delegationBound` click delegation mirroring `#ks-ribbon`, so plugin tabs mounted before or after `wireBottomDock()` share one handler without duplicate toggle-collapse) across two layers:
- **Hover peek vs pin**: Hovering the header peeks Layer 2 (suppressed immediately after explicit collapse until pointer leave); clicking inside, switching inactive tabs, interacting with canvas `⑂` badges/swimlanes, or creating a branch pins it open.
- **Hold locks**: Layer 2 stays held open during active timeline playback, historical scrubbing (`scrubber_timestamp !== null`), an open timeline menu, or active plugin `ctx.ui.holdBottomDockOpen` tokens.
- **Dismissal**: Outside clicks (`composedPath`, [PIT-47](../lessons/pitfalls.md)) close the dock unless playback or an outside-click lock is active; explicit collapse, repeat-clicking the active tab, or `Esc` always closes and clears pin. `<TimelineOverlaysIsland>` (`dockStore.ts`) reconciles menus and hover popovers in place so clicks never detach `ev.target`.

---

## 3. Timeline Scrubber, 3-Tier LOD & Temporal Morph

- **Keyframes & 3-tier LOD (`timelineModel.ts`, `timeline.ts`)**: Builds one point per dated `YYYY-MM-DD` scene event (skipping undated `1970-01-01` fallback) plus a final `LIVE` point (`date: null`). Track density adapts automatically by column width across `full` (date + density bars + summary), `compact` (windowed date + bars), and `spectrum` (high-DPI histogram canvas + sparse month labels).
- **Scrubbing, zoom & playback**: Supports click/drag scrubbing (`Shift+drag` fine scrub, cleaning up drag state on `mouseup` + `blur`, [PIT-46](../lessons/pitfalls.md)), cursor-anchored wheel zoom/pan, milestone stepping, variable-speed playback, keyframe-only filtering, and camera-follow toggle. `set_scrubber_timestamp` coalesces single-flight.
- **Canvas `as_of_time` & camera-lead morph (`canvas/asOfTime.ts`, `canvas/nodeTemporal.ts`)**: Frontend node visibility/status matches host `as_of_time` semantics identically ([PIT-36](../lessons/pitfalls.md)). Layout positions stay fixed so nodes fade and transition status in place; when camera-follow is enabled, temporal morphs pause briefly while the camera arrives first.

---

## 4. What-If Dock & Counterfactual Canvas Encoding

- **Three exclusive branch modes (`whatIfModel.ts`, `<WhatIfDockIsland>`)**:
  1. **Mainline (`main`)**: mainline only; pivot nodes display `⑂ N` fork badges.
  2. **Single branch (`what-if/<slug>`)**: overlays simulated `falsified`/`stale` cascades onto cloned mainline baselines and shows the drawer sandbox bar.
  3. **Compare all (`main`, compare enabled)**: renders mainline alongside all branch swimlanes without baseline status overlay.
- **Branch persistence & guardrails (`whatIfDock.ts`, `whatIfModals.ts`)**: Branches persist incrementally in `.keystave/what-if/<slug>.md` (`parent: main`) and support adding steps (`upsert_what_if_node`), promoting to mainline (`promote_what_if_branch`), or discarding (`discard_what_if_branch`) with confirmation and atomic multi-file `mutation_log` undo. If the mainline pivot node disappears, `baseline_changed` disables promotion while keeping inspection and discard available.
- **Swimlanes & visual encoding**: Ordered branch swatches come from the active theme's branch palette (dashed borders/edges, `⑂` badges, fork-origin rings). Swimlanes stack horizontally below each territory's lowest mainline node, drag as a unit, and dim non-target nodes on focus while widening `file → project` scope when a branch spans documents ([PIT-23](../lessons/pitfalls.md)).
