# Canvas Performance (Webview + WebGL2)

| Item | Value |
| :--- | :--- |
| Status | P0–P3 done ([baseline report](../archive/perf-reports/2026-11-07-baseline.md), [P1 report](../archive/perf-reports/2026-11-07-p1.md), [P2 report](../archive/perf-reports/2026-11-08-p2.md), [P3 report](../archive/perf-reports/2026-11-08-p3.md)) |
| Scope | `apps/desktop/src/workbench/canvas/**`, [`sdfStudioRenderer.ts`](../../apps/desktop/src/sdfStudioRenderer.ts), `apps/desktop/src/workbench/layout/**`, the snapshot channel ([`ipc.ts`](../../apps/desktop/src/workbench/core/ipc.ts), [`browserEntry.ts`](../../apps/desktop/src/browserEntry.ts), `WorkbenchController::snapshot_state` in [`workbench.rs`](../../crates/keystave-renderer/src/workbench.rs)) |
| Tasks | [`canvas-performance-tasks.md`](../archive/canvas-performance-tasks.md) |

The canvas stays in the webview (TypeScript + WebGL2, WebGPU as a later optional accelerator). Rust/WASM, a native wgpu canvas and a native rewrite were evaluated and set aside ([Appendix A](#appendix-a-alternatives-considered-2026-11)): in the macOS Tauri window WKWebView caps `requestAnimationFrame` near 60Hz whatever the graphics API, so the goal here is a stable 60fps at large graph sizes.

---

## 1. Background

The canvas was built for 100–300 nodes (the M3 gate uses 300 nodes / 500 edges and measures only the host-side scene step). The code shows these bottlenecks at a few thousand nodes:

1. **Whole-scene work every frame**, against the rule of [PIT-27](pitfalls-playbook.md):
   - `prepareSandboxScene3D` / `prepareWorkflowScene2D` call `filterAndOverlayCounterfactualScene` and `computeSceneNodeWeights` (2-hop neighbourhoods) on every frame.
   - `evaluateCanvasDocScopeItem` runs once per node per frame and searches `vault_files` each time: O(N × F).
   - Each node runs `replace(/^#/, "")`, builds `${id}::${branch}` keys and, when its territory is missing, falls back to `Array.from(territories.values()).find`, every frame.
2. **Expensive sorting**: [`nodeCards2d.ts`](../../apps/desktop/src/workbench/canvas/workflow2d/nodeCards2d.ts) and [`nodes3d.ts`](../../apps/desktop/src/workbench/canvas/sandbox3d/nodes3d.ts) sort every node every frame; the comparator calls `computeNodeCanvasLayerRank` and `node.content.includes(highlighted_entity)` on each comparison.
3. **No viewport culling and no LOD**: off-screen nodes are drawn; at 10% zoom full text is still measured and drawn.
4. **3D edges avoid every node every frame**: `compute3DElevatedArchSpline` is O(E × V) and uncached (2D already has a signature cache).
5. **Hard caps in the 3D renderer**: 256 sculptures, 96 contact-AO nodes, 64 slabs, 16 island clear zones; three full-screen `drawImage` calls per frame; `getUniformLocation` for every uniform every frame.
6. **Canvas 2D immediate mode**: API calls grow with O(V + E), tens of thousands per frame at a few thousand nodes.
7. **Snapshot channel**: the HUD calls `snapshot_state` every 2 seconds; the host runs `vault.sync_all()` and serializes JSON that carries **every node's content**; the webview then joins all of it into one string in `computeSnapshotUiDigest`. Every `dispatch_ipc` reply also carries the full snapshot.
8. **Minor**: `frameLoop` calls `getBoundingClientRect()` every frame, which can force layout.

## 2. Goals and non-goals

**Goals**
- G1: 3k nodes / 6k edges hold 60fps in the Tauri window (end of P1).
- G2: 10k nodes / 20k edges hold 60fps (end of P2).
- G3: no node-count cap in 3D.
- G4: snapshot polling causes no main-thread long tasks.
- G5: visuals and interactions stay the same (the invariants in §6).

**Non-goals**
- No Rust/WASM, no native renderer, no CSP change.
- No 120Hz inside WKWebView (system cap near 60Hz; the private WebKit preference is out of scope).
- No WebGPU-only path: WebGL2 is the baseline, WebGPU an optional later accelerator.
- No structural change to the HUD panels.

## 3. Targets and measurement

### 3.1 Stress projects

`scripts/gen-stress-project.py` writes generated projects straight into a vault (**not committed**), in the canonical AST of `proj-stress-mesh`, with `falsified` nodes, `stale` cascades, `recorded @`, entities and `@source` citations.

| Preset | Nodes | Edges | Cases (territories) | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `stress-1k` | 1,000 | 2,000 | 15 | medium size |
| `stress-3k` | 3,000 | 6,000 | 40 | G1 |
| `stress-10k` | 10,000 | 20,000 | 120 | G2 |

### 3.2 Instrumentation

- **Frame profiler** (`workbench/canvas/perf/frameProfiler.ts`): `mark(phase)` per phase (`prepare`, `place`, `layout`, `route`, `gpuBase`, `edges`, `nodes`, `captions`, `overlay`, `total`). Off by default; when on, < 0.05ms per frame.
- **Long tasks**: `PerformanceObserver({ type: "longtask" })`, falling back to rAF gaps where WKWebView lacks it.
- **Dev perf HUD** (`#ks-perf-hud`, `Cmd+Shift+P`): FPS, p50/p95/p99 frame time, per-phase averages, visible nodes / edges, long tasks, JS heap. Mounted only in dev builds.
- **Automation**: `window.__ksPerf.runScenario(name)` replays the §3.3 scenarios and returns a JSON report; `window.__ksPerf.report()` returns the current stats.

### 3.3 Scenarios

| ID | Scenario | Notes |
| :--- | :--- | :--- |
| S1 | 3D overview at rest | fit view, then 5 seconds still |
| S2 | 3D pan | steady horizontal pan for 3 seconds |
| S3 | 3D zoom | 10% → 120% → 10% |
| S4 | 3D orbit | yaw ±0.6 rad |
| S5 | hover sweep | pointer crosses 50 nodes (expands cards) |
| S6 | selection | plain click, then Shift-select 5 nodes |
| S7 | S1–S6 in 2D | |
| S8 | 2D ↔ 3D morph | 3 round trips |
| S9 | layout switch | cycle the 4 layouts |
| S10 | theme switch | cycle the 5 themes |
| S11 | idle polling | 20 seconds still, count long tasks |
| S12 | external write | MCP `keystave_upsert` of 1 node, until it shows |

### 3.4 Targets

Device: Apple Silicon M1/M2, 1440p, dpr 2, Tauri window (60Hz cap); Chrome browser preview (120Hz cap) when available.

| Metric | End of P1 (`stress-3k`) | End of P2 (`stress-10k`) |
| :--- | :--- | :--- |
| S1–S7 p95 frame time | ≤ 16.6ms | ≤ 16.6ms |
| S1–S7 p99 frame time | ≤ 25ms | ≤ 25ms |
| `stress-3k` p95 (headroom for 120Hz) | — | ≤ 8.3ms |
| S8 / S10 longest frame | ≤ 33ms | ≤ 33ms |
| S9 layout switch | longest frame ≤ 50ms | longest frame ≤ 33ms, routes settle within 1s |
| S11 long tasks | none > 50ms | none > 50ms |
| Sculptures shown in 3D | all | all |

> [!NOTE]
> Timing tests are flaky in CI, so CI checks **operation counts** (§7); frame-time targets are accepted from the perf HUD and `__ksPerf` reports. The M3 gate's "120fps" measures the host-side scene step, not the webview canvas.

## 4. Frame-loop rules (become a PIT entry)

1. **Per-frame work scales with what is visible.** Anything that walks the whole graph runs once when the snapshot or the view state changes (§5.1).
2. **No regexes, string-built keys, `Array.from(...).find` or string-searching sort comparators in the frame loop.**
3. **Every cache layer has explicit invalidation keys**, with unit tests proving them.
4. **Hit boxes are published only for visible elements.**

## 5. Design

### 5.1 Per-snapshot scene cache `SceneStatic` (P1)

New `workbench/canvas/sceneStatic.ts`, recomputed **once** when any invalidation key changes:

`snap.scene.nodes` / `snap.scene.edges` reference, `active_branch_id`, `showAllWhatIfBranches`, `canvasScope`, `active_file_path`, `vault_files` reference, `scrubber_timestamp`, `highlighted_entity`, `layoutAlgo`, `mode`.

| Field | Replaces (per frame) |
| :--- | :--- |
| `filtered` (`renderableNodes` / `renderableEdges`) | `filterAndOverlayCounterfactualScene` |
| `nodeWeights` | `computeSceneNodeWeights` |
| `nodes[i].cleanId`, `key` (`${cleanId}::${branch}`), `territoryKey`, `isBranchVisible`, `isReachedAtScrubber`, `effectiveStatus` | per-node regexes, key building and territory lookups |
| `scopeByTerritory: Map<territoryId, ScopeState>` | one `evaluateCanvasDocScopeItem` per node |
| `entityMatch: Uint8Array` | `content.includes(highlighted_entity)` in sorting and drawing |
| `whatIfByPivot` | `resolveWhatIfBranchesByPivot` every frame |
| `nodeIndexByCleanId: Map<string, number>` | `snap.scene.nodes.find(...)` |
| `edgeEndpoints: Int32Array` (source / target indices) | string lookups in the edge loops |

`prepareWorkflowScene2D` / `prepareSandboxScene3D` read only from `SceneStatic`; per frame they handle only selection, hover and camera state.

### 5.2 Viewport culling (P1)

- **2D**: visible world rect `[(-panX)/zoom, (-panY)/zoom, (w - panX)/zoom, (h - panY)/zoom]`, padded by `max(CARD_W, expanded card width) + 48` world units.
- **3D**: the four viewport corners unprojected to the ground with `unprojectPointToGround`, padded by the tallest sculpture (`Z ≤ 120 × scale3d`) and the caption height. Near the horizon, apply the `wClip` cut of [PIT-16](pitfalls-playbook.md).
- Cull nodes, territory captions, sculpture instances and what-if plinth rings; **edges are culled by the bounds of their control polygon** (an edge whose ends are off-screen but crosses the screen stays).
- **Expanding cards** (`expandMix > 0.01`) and **selected nodes** are always kept, so a card never vanishes at the edge.
- Animation state (`nodeTemporalStateMap`, hover / expand / spot mixes) keeps stepping for **all nodes**, so a node entering the view continues smoothly; with the precomputed keys from `SceneStatic` this cost is negligible.

### 5.3 LOD tiers (P1)

Tiers by screen size (`zoom × world size`). Starting thresholds, tuned after the P0 baseline:

| Element | Full | Reduced | Minimal |
| :--- | :--- | :--- | :--- |
| 2D card | screen width ≥ 120px: everything | 48–120px: title row and status dot, no ports | < 48px: block only (rounded rect + status colour), no text |
| 3D node caption pill | screen font ≥ 7px | 5–7px: greyed bar placeholder | < 5px: not drawn |
| Edge | aura + core + chevron + particles | no aura; particles only on highlighted edges | core only (lower alpha for non-highlighted) |
| Territory caption | full | title only, no count badge | not drawn |

Highlighted, selected, hovered and expanding elements always draw at full tier. Tier changes fade over 0.15s to avoid popping.

### 5.4 Edge routing (P1)

- **Spatial grid** `workbench/canvas/spatialGrid.ts`: a uniform grid (256 world-unit cells) of card and sculpture obstacle boxes, rebuilt in O(N) when layout or node positions change. `queryRect(aabb)` returns overlapping obstacles.
- 2D `computeObstacleAware2DSpline` and 3D `compute3DElevatedArchSpline` receive **only the obstacles inside the edge's routing-window bounds**.
- **3D signature cache**: new `computeEdgeRouteSignature3D` (endpoints quantized to 0.5 world units, `scale3d`, obstacles in the window, layout algorithm), with the 2D "cache once settled" rule (`haveOffsetsReachedRoute`).
- **Per-frame solve budget** `ROUTE_BUDGET_MS = 3` (P1). Edges past the budget keep their previous route while `stepEdgeSplineOffsets*` damping keeps running. Order: highlighted edges first, then by distance to the viewport center.
- Only **visible edges** are routed.

### 5.5 Sorting and allocations (P1)

- **Layered draw order instead of a full sort**: `SceneStatic` keeps a static depth order (3D by `depth`, 2D by layout order). Each frame picks out the few raised nodes (selected, hovered, expanding, `spotMix > 0`, matching the highlighted entity), sorts them with `computeNodeCanvasLayerRank` and **draws them last**. O(N log N) with a heavy comparator becomes O(N + k log k).
- Per-frame temporary arrays and Maps become module-level and are reused (`length = 0` / `clear()` at frame start).
- `getBoundingClientRect()` in `frameLoop` is cached through a `ResizeObserver`; the same calls in the interaction handlers follow.

### 5.6 SDF renderer (P1)

- **No caps**: `nodeInstanceData` / `slabInstanceData` become `Float32Array`s that grow by powers of two, and the GPU buffers grow with them.
- **Contact AO**: drop `u_nodePosType[96]` / `u_nodeColorFocus[96]` for an `ao_splat` pass that instances radial blobs into a half-resolution R8 texture; the slab pass samples it.
- **Island clear zone**: drop `u_slabBounds[16]` for a `territory_field` pass that writes each territory's rounded-rect SDF with MIN blending into a quarter-resolution R16F texture (needs `EXT_color_buffer_float`; RGBA8 encoding otherwise). The backdrop pass samples it for `dArchipelago`.
- **Uniform locations** are looked up once after linking and stored in `SdfProgramSet`.
- **Sculpture LOD**: the vertex shader computes the screen radius `r`; for `r < 4px` the fragment shader takes a disc impostor branch (no raymarch), for `r < 1.5px` a single point; the raymarch step limit scales with `r`.
- Visual check: with the caps removed, every built-in module renders pixel-identical to before for scenes within the old caps (AO and clear zone may differ by ≤ 1/255).

### 5.7 One WebGL2 context with instanced drawing (P2)

```mermaid
flowchart TB
  subgraph Stack["Canvas layers in #unified-main-stage"]
    O["#ks-canvas-overlay (Canvas 2D, top): expanded cards, plugin over-nodes, hover frames"]
    G["#bitemporal-graph-canvas (WebGL2, bottom): everything else"]
  end
  O --- G
```

- `#bitemporal-graph-canvas` becomes a WebGL2 context (`premultipliedAlpha: true`) that **draws to the screen directly**, without the offscreen canvas and `drawImage`. `#ks-canvas-overlay` above it is Canvas 2D with `pointer-events: none`; all pointer events still reach the canvas below and hit testing is unchanged.
- **3D pass order** follows [`render3DIsometricSandboxScene`](../../apps/desktop/src/workbench/canvas/render3d.ts): `territory_field` → `ao_splat` → backdrop → slabs → corner props → territory / swimlane captions (text atlas) → what-if plinth rings → edges → particles → (plugin under-nodes texture) → sculptures → node caption pills (text atlas) → overlay (expanded cards, plugin over-nodes).
- **2D pass order** follows [`render2DWorkflowScene`](../../apps/desktop/src/workbench/canvas/render2d.ts): dot-grid backdrop → territories → (plugin under-nodes texture) → edges → particles → cards (SDF + text atlas) → overlay.
- **Edges**: one instance per edge (control points P0..P3, start / end colours, width, `edgeSalience`, fade parameters, dash mode, highlight mix). The vertex shader evaluates the curve along t and expands a screen-space strip in 8 / 16 / 32 segments by screen length; the fragment shader draws aura and core in one pass from the distance to the centerline. 3D control points are in world space and projected with rig uniforms.
- **Particles and chevrons**: 3 sprite instances per edge, positioned in the vertex shader with `edgeParticlePhaseAt(animTick, phaseOffset)` ([PIT-26](pitfalls-playbook.md)).
- **2D cards**: instanced SDF rounded rects with uniform 4-sided 1px borders, header band, category band, status dot; what-if cards get a perimeter dash `[6, 3.5]` and branch tint; decorator glow rings.
- **Text atlas**: whole text blocks are rasterized with OffscreenCanvas 2D `fillText` into RG8 tiles (R = primary text, G = secondary text, coloured by the shader). Size buckets {0.5, 1, 2} × dpr by zoom; 4096² atlas with shelf packing and LRU eviction; at most 48 new blocks per frame, the rest show a greyed placeholder until rasterized. Layout keeps `wrapCjkTextCached` / `truncateTextToWidth`, so line breaks are unchanged ([PIT-08](pitfalls-playbook.md)).
- **Plugin under-nodes overlays**: when a plugin registers one, it draws into an offscreen Canvas 2D that is uploaded with `texImage2D` and composited at its layer; zero cost otherwise. The plugin API (`CanvasOverlayDrawParams`) is **unchanged**.
- **2D ↔ 3D morph and theme cross-dissolve**: both scenes render into FBOs and are composited by alpha, only during the transition.
- **Fallback**: if the WebGL2 context cannot be created or is lost (`webglcontextlost`), fall back to the P1-optimized Canvas 2D path; switch `keystave_canvas_renderer_v1 = "gl" | "canvas2d"` in localStorage, like the existing viewport state.

### 5.8 Revision-based snapshots (P1 webview side, P2 host side)

- **Host**: `WorkbenchController` keeps `revisions { scene, files, mutations, config, tray }`, bumped by every write, external sync, undo and project switch. New O(1) command `snapshot_revisions`.
- **Polling**: the 2-second poll calls `snapshot_revisions` and fetches `snapshot_state` only on change. External edits already arrive through `VaultWatcher` ([PIT-38](pitfalls-playbook.md)), so the poll path **no longer runs `vault.sync_all()`**; a low-frequency (30s) safety sync remains.
- **Digest**: `computeSnapshotUiDigest` compares revisions instead of joining every node's content.
- **`dispatch_ipc` replies** carry the full snapshot only when revisions changed (P2; a `snapshot_omitted: true` flag when `knownRevisions` matches keeps callers compatible, and commands that already build a `WorkbenchHudSnapshot` reuse it instead of calling `snapshot_state` twice).
- **Content on demand (P2, assessed — not built)**: across `stress-10k`, `scene.nodes[].content` averages ~120 bytes (~1.2 MB total, ~17% of the snapshot JSON) and is read synchronously by `cardPass.ts` / `nodeCards2d.ts`, `detailCardRenderer.ts`, `riskRadarPlugin.ts` (`@source` citation checks), `vaultGraphIndex.ts`, and `piAgentContext.ts`. Once `snapshot_revisions` polling (`T1.9`) and `snapshot_omitted: true` deltas (`T2.8`) are active, full snapshots cross IPC only on actual vault writes, undo, or project/branch switches, so `content` stays inline in `SceneLayout`.

### 5.9 Main-thread protection (P3)

- **Layout in a Worker (`T3.2`)**: when `nodeCount >= WORKER_LAYOUT_NODE_THRESHOLD` (`800`) and no `canvas.layout` plugin override is active, cold `computeProjectSpatialLayout` solves (`solveCanonicalSpatialLayoutCore`, with $O(E)$ incident-edge partitioning per territory and AABB segment pre-filtering) run inside a self-origin Dedicated Worker (`dist/canvas-compute-worker.js`, compliant with `script-src 'self'` CSP); the previous settled layout (`wb.lastSettledSpatialLayoutByMode`) stays on screen while `wb.pendingWorkerLayoutKey` is in flight and interpolates via `wb.nodePositionSpringCache` + `startLayoutSwitchMorph` when the Worker finishes (`stress-10k` layout-switch main-thread stall: `5,992.2 ms` → `0.41 ms`).
- **Routing in a Worker (`T3.3`)**: full 2D (`resolveObstacleAware2DSplineMemoized` + `UniformSpatialGrid`) and 3D (`resolveElevatedArch3DMemoized`) spline re-solves run inside the Worker alongside layout switches (`batchPreSolveEdgeRoutes`) and populate `wb.edgeSplineSolveCache2D` (`workerOffsets`) and `wb.edgeSplineSolveCache3D` (`workerAlgo`); the main-thread frame loop reads the pre-solved cache (`0` obstacle checks) and only steps spring damping.
- **OffscreenCanvas spike & render-loop assessment (`T3.1`, `T3.4`)**: `probeOffscreenCanvasWorkerSupport()` verifies `OffscreenCanvas`, `transferControlToOffscreen()`, WebGL2, and `requestAnimationFrame` inside Workers on WKWebView/Chromium; because steady-state `stress-10k` rendering is `3.95–8.75 ms` (`5–12` draw calls) and all cold CPU/IPC spikes are offloaded (`T1.9`, `T2.8`, `T3.2`, `T3.3`), the render loop remains on the main thread to preserve synchronous pointer hit-testing (`[PIT-19]`), synchronous `canvas.decorator` / `canvas.overlay` plugins, and zero-lag drawer transitions (`[PIT-44]`; see [`perf-reports/2026-11-08-p3.md`](../archive/perf-reports/2026-11-08-p3.md)).

## 6. Invariants to keep

| Invariant | How this spec keeps it |
| :--- | :--- |
| PIT-08 no text jitter on zoom | fixed world-space font sizes; atlas sampled by bucket |
| PIT-15 / PIT-16 SDF intersection | analytic intersections kept in every shader change |
| PIT-19 3D hit testing | hit boxes come from the same layout functions; culled elements publish none |
| PIT-22 premultiplied alpha | single context with `premultipliedAlpha: true`, blend `ONE, ONE_MINUS_SRC_ALPHA` |
| PIT-23 camera framing | `resolveSettledCanvasViewportMetrics` unchanged |
| PIT-26 particle phase | the vertex shader uses the same phase function |
| PIT-27 frame loop | extended by §4 |
| PIT-28 | the canvas always paints its own ground; no underlay assumption |
| AGENTS §1.5 UI rules | cards and badges keep 4-sided 1px borders and status dots, no left-border highlight |
| Plugin API | `canvas.overlay` / `canvas.decorator` / `canvas.layout` / `canvas.style` contracts unchanged |

## 7. Testing

| Kind | What | Where |
| :--- | :--- | :--- |
| Unit | `SceneStatic` recomputes on each invalidation key and hits on unchanged references; culling (2D rect, 3D quad, screen-crossing edges, expanding cards and selected nodes kept); LOD tiers; spatial grid queries; 3D route signature; layered draw order equals the old sort | new `src/workbench/canvas/canvasPerf.test.ts` (**add it to the `test` script in `package.json`**) |
| Operation counts (CI performance guard) | a synthetic 3k snapshot over N frames: `computeSceneNodeWeights` and `filterAndOverlayCounterfactualScene` called once; routing obstacle checks < `E × 64`; close-up `drawRoundedRect` calls ≤ visible × constant | same file, through [`headlessSnapshot.ts`](../../apps/desktop/src/workbench/canvas/headlessSnapshot.ts) |
| Visual regression | screenshots before / after cap removal and the single GL context: 5 themes × 5 view presets (browser build + chrome-devtools MCP) | manual, with a script |
| Performance acceptance | §3.3 scenarios, `__ksPerf` JSON reports saved under `docs/archive/perf-reports/<date>-<preset>.json` | end of each phase |
| Existing | `workbench.test.ts` HUD and canvas assertions, M1 / M2 / M3 / MCP E2E stay green | — |

## 8. Documentation

- This file is the spec; [`canvas-performance-tasks.md`](../archive/canvas-performance-tasks.md) holds the tasks.
- [`pitfalls-playbook.md`](pitfalls-playbook.md) gains: whole-scene work per frame and invalidation keys; WebGL2 hard caps and uniform arrays; long tasks from snapshot polling.
- [`spatial-workbench.md`](../modules/spatial-workbench.md): 2D / 3D render pipeline, overlay canvas, LOD.
- [`canvas-themes.md`](../modules/canvas-themes.md) §5.3: AO and clear zone move to textures.
- `AGENTS.md` §4: a "Canvas performance" acceptance row once the instrumentation exists.

## 9. Phases

| Phase | Content | Exit |
| :--- | :--- | :--- |
| P0 | stress projects, instrumentation, baseline report | baseline reports for 1k / 3k / 10k ([`2026-11-07-baseline.md`](../archive/perf-reports/2026-11-07-baseline.md)) — **done** |
| P1 | §5.1–§5.6 + the webview side of §5.8 | P1 targets in §3.4 ([`2026-11-07-p1.md`](../archive/perf-reports/2026-11-07-p1.md)) — **done** |
| P2 | §5.7 + the host side of §5.8 | P2 targets in §3.4 ([`2026-11-08-p2.md`](../archive/perf-reports/2026-11-08-p2.md)) — **done** |
| P3 | §5.9 (Worker layout/routing offload & OffscreenCanvas spike) | no canvas frame drops during S11; cold 10k layout stall `<1 ms` ([`2026-11-08-p3.md`](../archive/perf-reports/2026-11-08-p3.md)) — **done** |

Each task ends with the `AGENTS.md` §4 verification commands and an automatic commit (one change per commit).

---

## Appendix A. Alternatives considered (2026-11)

Before this spec, three ways of moving the canvas to Rust were evaluated. They are recorded here so the decision is not re-litigated without new facts.

| Route | What it is | Canvas result | Cost (one person) | Why not now |
| :--- | :--- | :--- | :--- | :--- |
| **A. Rust → WASM, wgpu in the webview** | the same engine compiled to `wasm32`, drawing through WebGPU (macOS 26+) or WebGL2 | 10k nodes reachable; still capped near 60Hz and sharing the main thread with React | 11–13 weeks | the bottlenecks are architectural (§1), so TypeScript reaches the same throughput; needs `'wasm-unsafe-eval'` in the CSP and a wasm build chain |
| **B. Native wgpu canvas + webview HUD** | a `CAMetalLayer` view under a transparent WKWebView, a host render thread driven by a display link, native input through a hit-test router view | 120Hz, unaffected by JS jank, native input | 18–22 weeks | needs `macOSPrivateApi` (transparent webview, so no Mac App Store), changes the "host holds no GPU" rule (see [PIT-28](pitfalls-playbook.md)), moves canvas state ownership to Rust, macOS-only at first |
| **C. Full native Rust app** | HUD, editor and assistant rewritten in a Rust GUI framework (iced or gpui) | 120Hz everywhere | 40–46 person-weeks | rewrites about 53k lines of TypeScript and 11k lines of CSS, including the Markdown editor with CJK IME and the agent runtime |

Facts behind the choice:

- WKWebView caps `requestAnimationFrame` near 60Hz on ProMotion displays by default (WebKit's "Prefer Page Rendering Updates near 60fps"), whatever the graphics API. Lifting it needs a private WebKit preference.
- WebGPU is available in WKWebView only from macOS 26; WebGL2 everywhere.
- With instancing, culling and LOD, a frame is about ten to fifteen draw calls, so WebGPU's lower per-call overhead barely matters; GPU cost is dominated by SDF fill rate, which is the same hardware on every API.

**Revisit B when** a 120Hz canvas or a canvas isolated from webview jank becomes a hard requirement and the app ships outside the Mac App Store. **Revisit A when** P1/P2 leave a CPU hotspot (for example edge routing) that TypeScript cannot bring under budget; port only that hotspot to WASM.
