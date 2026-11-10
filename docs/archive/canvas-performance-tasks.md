# Canvas Performance: Tasks

Spec: the former `canvas-performance.md`, now [`canvas.md`](../modules/canvas.md) §9 (current design) and [`canvas-performance-design.md`](canvas-performance-design.md) (goals, phases, alternatives, and where each former section went). Status: **P0–P3 done ([baseline](perf-reports/2026-11-07-baseline.md), [P1 report](perf-reports/2026-11-07-p1.md), [P2 report](perf-reports/2026-11-08-p2.md), [P3 report](perf-reports/2026-11-08-p3.md))**.

**Every task**: after changing `apps/desktop/src/*`, run `pnpm --filter @keystave/desktop run build`, then `typecheck` and `test`, plus `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace`; when all pass, commit automatically with a Conventional Commit that includes `dist/workbench-bundle.js` and the related docs (`AGENTS.md` §3 / §4). Add new test files to the `test` script in `apps/desktop/package.json`.

Estimates are for one person. "→" lists tasks that must land first.

---

## P0 Baseline (about 3–4 days) — done

### T0.0 Land the spec — done
- **Files**: `canvas-performance.md` (since split into [`canvas.md`](../modules/canvas.md) and [`canvas-performance-design.md`](canvas-performance-design.md)), this file, `AGENTS.md` §2 Intent Router row.

### T0.1 Stress project generator — done (`ce8c994`)
- **Files**: new `scripts/gen-stress-project.py`; update `scripts/mock-data/README.md` and the Mock data section of `AGENTS.md` §4.
- **Content**:
  - Arguments: `--vault <dir> --preset stress-1k|stress-3k|stress-10k`, or `--nodes N --edges E --cases C --seed S`.
  - Writes `<vault>/.keystave/projects/proj-<preset>/`: `project.json`, `cases/*.md`, `principles/*.md`, `sources/*.md`.
  - Node types mix `fact / note / decision / outcome / idea`; edges are ~70% chain and skip edges inside a case, ~30% cross-case; ~2% of nodes `falsified` with their 1–3-hop downstream marked `(stale)`; ~10% carry `(recorded @...)`; 1–3 `@entities` per node; ~5% carry `- @source:` citations; dates spread over 2026.
  - The AST matches `keystave-core` byte for byte (see `proj-stress-mesh`). A fixed `--seed` reproduces the output.
- **Acceptance**: after `cargo run -p ks -- rebuild <vault>`, node and edge counts match the arguments and `falsified` / `stale` counts match the generator's record; two runs with the same seed produce identical files.
- **Tests**: a small (200-node) generate → rebuild smoke test under `crates/ks/tests/`, or a `--self-check` flag that compares counts through `keystave status`.
- **Estimate**: 1 day

### T0.2 Frame profiler — done (`f6326c4`)
- **Files**: new `workbench/canvas/perf/frameProfiler.ts`; `mark` calls only in `frameLoop.ts`, `render2d.ts`, `render3d.ts`, `sandbox3d/*`, `workflow2d/*`.
- **Content**: `beginFrame()` / `mark(phase)` / `endFrame()` with a 600-frame ring buffer and p50/p95/p99; phases `prepare`, `place`, `layout`, `route`, `gpuBase`, `edges`, `nodes`, `captions`, `overlay`, `total`; visible node / edge counts. All calls are no-ops when off. Long tasks through `PerformanceObserver`, falling back to counting rAF gaps > 50ms.
- **Acceptance**: profiler overhead < 0.05ms per frame (on vs off on `stress-1k`).
- **Tests**: `canvasPerf.test.ts`: percentiles, ring buffer, no-op when off.
- **Estimate**: 0.5 day

### T0.3 Dev perf HUD and `__ksPerf` — done (`f6326c4`)
- **Files**: new `workbench/canvas/perf/perfHud.ts`, `perf/perfScenarios.ts`; mounted from `bootWorkbench()` behind the dev switch.
- **Content**:
  - `#ks-perf-hud`, pinned top right of the canvas, toggled by `Cmd+Shift+P`, styled per `DESIGN.md` (monochrome, 4-sided 1px border). Mounted only in dev builds or with `?perf=1`, never as static markup in `index.html` (keeps [PIT-02](../engineering/pitfalls-playbook.md)'s single source).
  - `window.__ksPerf`: `runScenario("S1"…"S12")` drives the camera and pointer through `wb.target*` and the existing framing / selection functions, then returns JSON; `report()`, `reset()`.
- **Acceptance**: S1–S12 run on `stress-1k` and export a complete JSON report.
- **Estimate**: 1 day

### T0.4 Baseline report — done (`91da73d`)
- **Content**: run S1–S12 on `stress-1k` / `3k` / `10k` in the Tauri window (and the Chrome browser preview when available); log `snapshot_state` time and JSON size on the host.
- **Output**: [`docs/archive/perf-reports/2026-11-07-baseline.md`](perf-reports/2026-11-07-baseline.md) (summary table, per-phase breakdown, long tasks). **Revise** spec §3.4 targets and §5.3 LOD thresholds from the results.
- **Estimate**: 0.5–1 day

---

## P1 Cheap, high-yield (about 1.5–2 weeks) — done

### T1.1 `SceneStatic` per-snapshot cache → T0.2 — done (`55d19dd`)
- **Files**: new `workbench/canvas/sceneStatic.ts`; `sandbox3d/scene3d.ts`, `workflow2d/scene2d.ts`, `nodes3d.ts`, `nodeCards2d.ts`, `edges2d.ts`, `edges3d.ts`.
- **Content**: invalidation keys and fields per spec §5.1. `prepare*Scene*` read from the cache; every `node_id.replace(/^#/, "")`, `${id}::${branch}` key, per-node `evaluateCanvasDocScopeItem`, `content.includes(entity)`, `resolveWhatIfBranchesByPivot` and `snap.scene.nodes.find` leaves the frame loop.
- **Acceptance**: `prepare` + `place` time on `stress-3k` drops ≥ 70% from baseline; visuals and interactions unchanged.
- **Tests**: each invalidation key alone triggers a recompute; unchanged references hit; a synthetic 3k snapshot over 120 frames calls `computeSceneNodeWeights` and `filterAndOverlayCounterfactualScene` once each (counting spies).
- **Estimate**: 2 days

### T1.2 Viewport culling → T1.1 — done (`caf52cf`)
- **Files**: new `workbench/canvas/viewCulling.ts`; the node, territory, edge, caption and what-if ring loops in 2D and 3D.
- **Content**: spec §5.2: 2D rect and padded 3D ground quad; edges culled by control-polygon bounds; expanding cards and selected nodes always kept; animation state steps for every node; hit boxes only for visible elements.
- **Acceptance**: on `stress-3k` at 100% zoom, `nodes` + `edges` time drops ≥ 80%; panning at the screen edge never pops elements.
- **Tests**: culling unit tests (inside / outside / screen-crossing edge / 3D near the horizon); count test: close-up `drawRoundedRect` calls ≤ visible × constant.
- **Estimate**: 1.5 days

### T1.3 LOD tiers → T1.2 — done (`caf52cf`)
- **Files**: new `workbench/canvas/lod.ts`; `nodeCards2d.ts`, `nodeCaption3d.ts`, `captions3d.ts`, `territories2d.ts`, `edges2d.ts`, `edges3d.ts`.
- **Content**: spec §5.3 thresholds (as revised by T0.4); highlighted, selected, hovered and expanding elements always full; 0.15s alpha fade between tiers.
- **Acceptance**: `stress-3k` at 10% zoom holds S1 p95 ≤ 16.6ms; no popping while zooming 10% → 120%.
- **Tests**: tier function unit tests, including no downgrade for highlighted elements and the fade at boundaries.
- **Estimate**: 1.5 days

### T1.4 Spatial grid, 3D route cache and solve budget → T1.1 — done (`035fd7f`)
- **Files**: new `workbench/canvas/spatialGrid.ts`; `edgeSplines.ts`, `edges2d.ts`, `edges3d.ts`.
- **Content**: spec §5.4: both routers query only obstacles in the window bounds; new `computeEdgeRouteSignature3D` and `resolveElevatedArch3DMemoized`; `ROUTE_BUDGET_MS = 3`, highlighted edges first, then by distance to the viewport center; visible edges only.
- **Acceptance**: 3D `route` time on `stress-3k` at rest < 0.5ms; S9 longest frame ≤ 50ms.
- **Tests**: grid queries equal brute force on random data; the 3D signature changes with endpoints, obstacles and layout; count test: obstacle checks < `E × 64`; past the budget, previous routes are kept and solved on later frames.
- **Estimate**: 2 days

### T1.5 Layered draw order instead of a full sort → T1.1 — done (`55d19dd`)
- **Files**: `nodeCards2d.ts`, `nodes3d.ts`; new `workbench/canvas/drawOrder.ts`.
- **Content**: spec §5.5: static depth order in `SceneStatic`; only raised nodes are sorted each frame and drawn last.
- **Acceptance**: the order equals the old full sort (same inputs: raised nodes keep their relative order, the rest keep depth order).
- **Tests**: random selection / hover / expand states compared against the old comparator.
- **Estimate**: 0.5 day

### T1.6 Per-frame allocations and forced layout — done (`035fd7f`)
- **Files**: `frameLoop.ts`, `interaction/*.ts`, `sceneBounds.ts`.
- **Content**: reuse module-level arrays and Maps across frames; cache the canvas rect with a `ResizeObserver` (except `resolveSettledCanvasViewportMetrics`, which must read the settled layout).
- **Acceptance**: fewer GC pauses on `stress-3k` at rest in Safari Web Inspector; no `getBoundingClientRect` in the frame loop.
- **Tests**: a source-scan assertion in `workbench.test.ts`: `frameLoop.ts` contains no `getBoundingClientRect`.
- **Estimate**: 0.5 day

### T1.7 SDF renderer: no caps, AO and clear zone as textures, cached uniforms — done (`979ba56`)
- **Files**: `sdfStudioRenderer.ts`, `src/sdf/*.ts` (where chunks read AO and the clear zone), `sandbox3d/gpuScene3d.ts`; docs: `canvas-themes.md` §5.3.
- **Content**: spec §5.6: power-of-two instance buffers; new `ao_splat` (half-res R8) and `territory_field` (quarter-res R16F, RGBA8 fallback) passes; remove `u_slabBounds[16]`, `u_nodePosType[96]`, `u_nodeColorFocus[96]`; cache every location after linking.
- **Acceptance**: every sculpture shows on `stress-3k` in 3D; scenes within the old caps render pixel-identical to before (AO and clear zone ≤ 1/255), checked for all 5 themes; a broken plugin chunk still falls back to the built-ins.
- **Tests**: source-scan assertions in `workbench.test.ts`: no fixed-length scene arrays such as `[16]` / `[96]` in the shaders, and the `Math.min(..., 256)` clamp is gone. Visual check through the browser build and chrome-devtools screenshots.
- **Estimate**: 2.5 days

### T1.8 Sculpture LOD → T1.7 — done (`979ba56`)
- **Files**: `sdfStudioRenderer.ts` (`NODE_VERTEX_SHADER` / `NODE_FRAGMENT_SHADER`).
- **Content**: the vertex shader passes the screen radius; disc impostor below 4px, point below 1.5px; raymarch step limit scales with the radius.
- **Acceptance**: on `stress-10k` at 10% zoom, 3D `gpuBase` + `nodes` time drops ≥ 50%; unchanged visuals at 100% zoom.
- **Estimate**: 1 day

### T1.9 Revision-based polling (webview + minimal host change) — done (`ef8772f`)
- **Files**: `crates/keystave-renderer/src/workbench.rs` (`revisions`, `snapshot_revisions`), `apps/desktop/src-tauri/src/desktop_shell.rs` (command registration), `build.rs` and `capabilities/*.json` ([PIT-25](../engineering/pitfalls-playbook.md)), `workbench/core/ipc.ts`, `browserEntry.ts`; docs: `protocols-and-ipc.md`.
- **Content**: spec §5.8: the host keeps revisions and bumps them on every write, sync, undo and project-switch path; the poll checks `snapshot_revisions` and fetches `snapshot_state` only on change; no `vault.sync_all()` on the poll path, a 30s safety sync instead; `computeSnapshotUiDigest` compares revisions.
- **Acceptance**: no long task > 50ms during S11 on `stress-10k`; after an MCP write, an external edit or an undo the canvas updates within 2s (S12).
- **Tests**: Rust: new `keystave-renderer/tests/revisions.rs`, every write path bumps its revision and reads do not; host: `desktop_shell::tests` cover the new command's ACL; webview: unchanged revisions do not trigger `onSnapshotApplied`.
- **Estimate**: 2 days

### T1.10 P1 acceptance and docs → T1.1–T1.9 — done
- **Content**: S1–S12 on `stress-3k`, report [`perf-reports/2026-11-07-p1.md`](perf-reports/2026-11-07-p1.md); PIT entries (`PIT-41`, `PIT-42`) for whole-scene work per frame and for long tasks from snapshot polling; LOD and culling notes in `spatial-workbench.md`.
- **Acceptance**: all P1 targets in spec §3.4 met; any miss is explained and turned into a P2 task.
- **Estimate**: 0.5 day

---

## P2 Bulk drawing on the GPU (about 4–6 weeks) — done (`abd2458`)

### T2.1 One WebGL2 context and the overlay canvas → T1.7 — done
- **Files**: `index.html` (new `#ks-canvas-overlay`, with the matching `workbench.test.ts` structure assertions), `frameLoop.ts`, `renderLoop.ts`, new `workbench/canvas/gl/glContext.ts`, `sdfStudioRenderer.ts` (draw to the screen).
- **Content**: `#bitemporal-graph-canvas` becomes a WebGL2 context (`premultipliedAlpha: true`) without the offscreen canvas and the three `drawImage` calls; the overlay is Canvas 2D with `pointer-events: none`; a pass scheduler runs the spec §5.7 order; 2D content not migrated yet draws on the overlay meanwhile (only with the switch on).
- **Acceptance**: with the switch on `gl`, 3D base passes look the same as P1; `webglcontextlost` falls back to `canvas2d`.
- **Estimate**: 3 days

### T2.2 Instanced edges, particles and chevrons → T2.1, T1.4 — done
- **Files**: new `workbench/canvas/gl/edgePass.ts`, `gl/shaders/edge.*.glsl.ts`; `edges2d.ts` / `edges3d.ts` keep only routing and instance data.
- **Content**: spec §5.7 instance layout, three segment tiers, aura and core in one pass, fade parameters, what-if dashes, particle phase ([PIT-26](../engineering/pitfalls-playbook.md)), chevron at `t = 0.82`.
- **Acceptance**: 2D / 3D edge screenshots against P1 at SSIM ≥ 0.98; `edges` time on `stress-10k` < 1.5ms.
- **Tests**: particle phase unit test (GPU and CPU share the function, parameters compared); source scan: particle speed does not depend on highlight.
- **Estimate**: 4 days

### T2.3 Text atlas → T2.1 — done
- **Files**: new `workbench/canvas/gl/textAtlas.ts`, `gl/glyphPass.ts`.
- **Content**: whole text blocks rasterized through OffscreenCanvas into RG8 tiles; key `text::font::maxWidth::maxLines::bucket`; buckets {0.5, 1, 2} × dpr; shelf packing with LRU eviction; at most 48 new blocks per frame, greyed placeholder until rasterized; layout keeps `wrapCjkTextCached` / `truncateTextToWidth`.
- **Acceptance**: no text jitter while zooming ([PIT-08](../engineering/pitfalls-playbook.md)); text screenshots against the Canvas 2D version at SSIM ≥ 0.97.
- **Tests**: packing and LRU unit tests; the key changes with font size or width.
- **Estimate**: 4 days

### T2.4 Instanced 2D cards and territories → T2.3 — done
- **Files**: new `gl/cardPass.ts`, `gl/territoryPass2d.ts`; `nodeCards2d.ts` / `territories2d.ts` keep only instance data and hit boxes.
- **Content**: SDF rounded rects with 4-sided 1px borders, header band, category band, status dot, what-if dash `[6, 3.5]` and branch tint, decorator glow rings and badges (badge text through the atlas); expanded cards still draw on the overlay through `drawNodeDetailCardContent`.
- **Acceptance**: 2D screenshots at SSIM ≥ 0.98; `stress-10k` in 2D holds S1–S6 p95 ≤ 16.6ms.
- **Estimate**: 4 days

### T2.5 3D captions through the atlas → T2.3 — done
- **Files**: `captions3d.ts`, `nodeCaption3d.ts`, `gl/glyphPass.ts`.
- **Content**: territory and swimlane captions projected affinely onto `Z = 0.5` / `1.2` (sharing `computeTerritoryCaptionLayout3D`); node caption pills; hit boxes unchanged ([PIT-19](../engineering/pitfalls-playbook.md)).
- **Acceptance**: 3D screenshots match; caption drag hit areas do not drift.
- **Estimate**: 2 days

### T2.6 Plugin under-nodes texture path → T2.1 — done
- **Files**: `pluginHostKernel.ts` (how `drawCanvasOverlays` is called), new `gl/overlayTexturePass.ts`.
- **Content**: with a registered under-nodes overlay, draw it into an offscreen Canvas 2D, upload it and composite it at its layer; over-nodes draws on the overlay; plugin API unchanged.
- **Acceptance**: `riskRadarPlugin` renders correctly in 2D / 3D; no cost when no plugin registers one.
- **Tests**: overlay layering cases in `pluginSystem.test.ts`.
- **Estimate**: 1.5 days

### T2.7 Morph and theme transitions through FBOs → T2.2–T2.5 — done
- **Files**: `frameLoop.ts`, new `gl/transitionPass.ts`.
- **Content**: during the 2D ↔ 3D morph and theme cross-dissolve, both scenes render into FBOs and are composited; `offscreenTransitionCanvas` is removed.
- **Acceptance**: S8 / S10 longest frame ≤ 33ms, visuals match P1.
- **Estimate**: 2 days

### T2.8 Slimmer host snapshots → T1.9 — done
- **Files**: `workbench.rs`, `lib.rs`, `desktop_shell.rs` (`dispatch_ipc`), `workbench/core/ipc.ts`.
- **Content**: `dispatch_ipc` attaches the full snapshot only when revisions changed (`snapshot_omitted` flag), and reuses command-returned snapshots instead of building a second `snapshot_state()` on mutating commands; assess clipping `content` to a summary with full text on demand (search, sidebar, expanded cards) and **decide from the assessment before building it**.
- **Assessment (Content on demand)**: across `stress-10k`, `scene.nodes[].content` averages ~120 bytes (~1.2 MB total, ~17% of the snapshot JSON) and is read synchronously on the client by `cardPass.ts` / `nodeCards2d.ts`, `detailCardRenderer.ts`, `searchModal.ts`, `riskRadarPlugin.ts` (`@source` citation checks & ranking cards), `vaultGraphIndex.ts`, and `piAgentContext.ts`. With `T1.9` (`snapshot_revisions` polling) and `T2.8` (`snapshot_omitted: true` when `known_revisions` match on view/camera/theme/scrubber/highlight commands and read-only `agent_tool_call`s, plus removing duplicate `snapshot_state()` calls), full snapshots are transferred only on actual vault writes, undo, or project/branch switches. **Decision**: keep full `content` in `SceneLayout` rather than clipping and fetching on demand.
- **Acceptance**: on `stress-10k`, plain interaction commands (select, switch view) round-trip in < 5ms.
- **Estimate**: 2 days (without content on demand)

### T2.9 P2 acceptance and docs → T2.1–T2.8 — done ([`2026-11-08-p2.md`](perf-reports/2026-11-08-p2.md))
- **Content**: S1–S12 on `stress-10k` and `stress-3k`, report [`perf-reports/2026-11-08-p2.md`](perf-reports/2026-11-08-p2.md); PIT entry (`[PIT-43]`) for WebGL2 hard caps, offscreen `drawImage` readbacks, and immediate-mode 2D draw calls; render pipeline and overlay notes in `spatial-workbench.md`; `canvas-themes.md` update; default switch becomes `gl` (`DEFAULT_CANVAS_RENDERER_MODE = "gl"`), plus $O(1)$ mainline fast-path and snapshot-memoized branch list in `whatIfModel.ts`.
- **Acceptance**: all P2 targets in spec §3.4 met (`stress-10k` 3D close `3.95 ms` mean / `6.83 ms` p95, 3D overview `4.56 ms` mean / `6.23 ms` p95, 2D close `8.08 ms` mean / `15.43 ms` p95, 2D overview `8.75 ms` mean / `10.25 ms` p95, FBO morph `13.48 ms` mean / `13.94 ms` max, draw calls `5–12`).
- **Estimate**: 1 day

---

## P3 Main-thread protection (optional, about 2 weeks)

### [x] T3.1 OffscreenCanvas spike
- **Files**: [`apps/desktop/src/workbench/canvas/worker/offscreenSpike.ts`](../../apps/desktop/src/workbench/canvas/worker/offscreenSpike.ts), [`apps/desktop/src/workbench/canvas/worker/canvasComputeCore.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeCore.ts), [`apps/desktop/src/workbench/canvas/worker/canvasComputeWorker.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeWorker.ts), [`perf-reports/2026-11-08-p3.md`](perf-reports/2026-11-08-p3.md)
- **Content**: check WebGL2 (`GL_VERSION`, `MAX_TEXTURE_SIZE`), `requestAnimationFrame` delta timing, and `transferControlToOffscreen` inside Dedicated Workers (`probeMainThreadOffscreenSupport`, `runWorkerSideOffscreenProbe`, `probeOffscreenCanvasWorkerSupport`) on WKWebView / Chromium; write up the result in [`perf-reports/2026-11-08-p3.md`](perf-reports/2026-11-08-p3.md) §2.
- **Acceptance**: `probeOffscreenCanvasWorkerSupport()` resolves deterministically under both WebKit/Chromium (`supported: true`, WebGL2 + Worker `rAF` active) and Node test environments.
- **Estimate**: 1 day

### [x] T3.2 Layout in a Worker → T0.4 (only if the baseline shows a cold 10k layout > 50ms)
- **Files**: [`apps/desktop/src/workbench/canvas/worker/canvasComputeCore.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeCore.ts), [`apps/desktop/src/workbench/canvas/worker/canvasComputeWorkerEntry.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeWorkerEntry.ts), [`apps/desktop/src/workbench/canvas/worker/canvasComputeWorker.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeWorker.ts), [`apps/desktop/src/workbench/layout/projectLayout.ts`](../../apps/desktop/src/workbench/layout/projectLayout.ts), [`apps/desktop/src/workbench/layout/territoryNodeOffsets.ts`](../../apps/desktop/src/workbench/layout/territoryNodeOffsets.ts), [`apps/desktop/src/workbench/layout/layoutCost.ts`](../../apps/desktop/src/workbench/layout/layoutCost.ts), [`apps/desktop/src/workbench/toolbar/viewControls.ts`](../../apps/desktop/src/workbench/toolbar/viewControls.ts)
- **Content**: the cold `computeProjectSpatialLayout` solve (`solveCanonicalSpatialLayoutCore`) runs in a Dedicated Worker (`dist/canvas-compute-worker.js`, compiled as a self-origin bundle under `script-src 'self'` CSP) when `nodeCount >= WORKER_LAYOUT_NODE_THRESHOLD` (`800`); the previous settled layout (`wb.lastSettledSpatialLayoutByMode`) stays on screen while `wb.pendingWorkerLayoutKey` is in flight and smoothly interpolates via `wb.nodePositionSpringCache` + `startLayoutSwitchMorph` when the Worker reply arrives; plugin layouts (`canvas.layout`) stay on the main thread; plus $O(E)$ incident-edge partitioning per territory and AABB segment pre-filtering in `evaluateTerritoryCandidateCost`.
- **Acceptance**: switching layout algorithms on `stress-10k` drops main-thread stall from **`5,992.2 ms` (P0) → `0.41 ms` (P3)** (**14,615×** reduction), keeping `mainThreadBlockedMs < 1 ms` while the Worker solves `10,000` nodes off-thread in ~`115 ms`.
- **Estimate**: 3 days

### [x] T3.3 Full routing in a Worker → T1.4
- **Files**: [`apps/desktop/src/workbench/canvas/worker/canvasComputeCore.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeCore.ts), [`apps/desktop/src/workbench/canvas/worker/canvasComputeWorker.ts`](../../apps/desktop/src/workbench/canvas/worker/canvasComputeWorker.ts), [`apps/desktop/src/workbench/canvas/workflow2d/edges2d.ts`](../../apps/desktop/src/workbench/canvas/workflow2d/edges2d.ts), [`apps/desktop/src/workbench/canvas/sandbox3d/edges3d.ts`](../../apps/desktop/src/workbench/canvas/sandbox3d/edges3d.ts), [`apps/desktop/src/workbench/canvas/sceneStatic.ts`](../../apps/desktop/src/workbench/canvas/sceneStatic.ts)
- **Content**: full 2D & 3D edge spline re-solves (`batchPreSolveEdgeRoutes` using `UniformSpatialGrid`, `resolveObstacleAware2DSplineMemoized`, and `resolveElevatedArch3DMemoized`) run inside the Worker alongside layout switches and populate `wb.edgeSplineSolveCache2D` (`workerOffsets`) and `wb.edgeSplineSolveCache3D` (`workerAlgo`); the main-thread frame loop reads the pre-solved cache (`0` main-thread obstacle checks) and only steps spring damping.
- **Acceptance**: `stress-10k` layout switch executes `0` main-thread obstacle checks after Worker pre-solve, and `S11` (HUD heavy work while panning) sustains `58.9 fps` (`3.55 ms` mean / `8.59 ms` p95, `0` dropped frames).
- **Estimate**: 2 days

### [x] T3.4 Render loop in a Worker → T3.1 passes (Assessed — kept on main thread)
- **Files**: [`perf-reports/2026-11-08-p3.md`](perf-reports/2026-11-08-p3.md) §5
- **Content**: architectural assessment of moving GL passes and scene state into an `OffscreenCanvas` Worker vs. keeping the instanced WebGL2 render loop (`3.95–8.75 ms` mean, `5–12` draw calls at 10k nodes) on the main thread with compute + IPC offloaded (`T1.9`, `T2.8`, `T3.2`, `T3.3`).
- **Acceptance**: documented in [`perf-reports/2026-11-08-p3.md`](perf-reports/2026-11-08-p3.md) §5; synchronous hit testing (`[PIT-19]`), plugin `canvas.decorator` / `canvas.overlay` contracts, and zero-lag drawer resize (`[PIT-44]`) preserved with zero frame drops under S11.
- **Estimate**: assessed separately

---

## Summary

| Phase | Tasks | Estimate | Exit |
| :--- | :--- | :--- | :--- |
| P0 | T0.0–T0.4 | 3–4 days | baseline reports, revised targets ([`2026-11-07-baseline.md`](perf-reports/2026-11-07-baseline.md)) — **done** |
| P1 | T1.1–T1.10 | 1.5–2 weeks | `stress-3k` at 60fps, no 3D cap, no long tasks from polling ([`2026-11-07-p1.md`](perf-reports/2026-11-07-p1.md)) — **done** |
| P2 | T2.1–T2.9 | 4–6 weeks | `stress-10k` at 60fps ([`2026-11-08-p2.md`](perf-reports/2026-11-08-p2.md)) — **done** |
| P3 | T3.1–T3.4 | about 2 weeks (optional) | no canvas frame drops while the HUD is busy; cold 10k layout & routing offloaded to Worker ([`2026-11-08-p3.md`](perf-reports/2026-11-08-p3.md)) — **done** |

Suggested order: T0.1 → T0.2 → T0.3 → T0.4 → T1.9 (clear payoff, independent) → T1.1 → T1.5 → T1.2 → T1.3 → T1.4 → T1.6 → T1.7 → T1.8 → T1.10.
