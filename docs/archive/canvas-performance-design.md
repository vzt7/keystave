# Canvas Performance: Design History

> Archived from `docs/engineering/canvas-performance.md` on 2026-11-09. This records why the canvas performance work was done and how it was planned (background, goals, documentation plan, phases P0–P3, all done, and the alternatives set aside). It is not a spec: names here may no longer exist. For the current design, targets and rules read [`canvas.md`](../modules/canvas.md) §9.

The tasks in [`canvas-performance-tasks.md`](canvas-performance-tasks.md) and the reports in [`perf-reports/`](perf-reports) cite sections of the former spec. They now live here:

| Former spec section | Now |
| :--- | :--- |
| §1 Background, §2 Goals, §8 Documentation, §9 Phases, Appendix A | this file |
| §3 Targets and measurement | [`canvas.md`](../modules/canvas.md) §9.1 |
| §4 Frame-loop rules | `canvas.md` §9.2 |
| §5.1 `SceneStatic`, §5.2 culling, §5.3 LOD | `canvas.md` §9.3, §9.4, §9.5 |
| §5.4 edge routing, §5.5 sorting and allocations | `canvas.md` §9.6 |
| §5.6 SDF renderer | `canvas.md` §9.7 |
| §5.7 one WebGL2 context with instanced drawing | `canvas.md` §3 and §9.8 |
| §5.8 revision-based snapshots | `canvas.md` §9.9 |
| §5.9 main-thread protection | `canvas.md` §9.10 |
| §6 Invariants | `canvas.md` §1 |
| §7 Testing | `canvas.md` §9.11 |

The phase targets as written before P1 (the end-state targets are in `canvas.md` §9.1):

| Metric | End of P1 (`stress-3k`) | End of P2 (`stress-10k`) |
| :--- | :--- | :--- |
| S1–S7 p95 frame time | ≤ 16.6ms | ≤ 16.6ms |
| S1–S7 p99 frame time | ≤ 25ms | ≤ 25ms |
| `stress-3k` p95 (headroom for 120Hz) | — | ≤ 8.3ms |
| S8 / S10 longest frame | ≤ 33ms | ≤ 33ms |
| S9 layout switch | longest frame ≤ 50ms | longest frame ≤ 33ms, routes settle within 1s |
| S11 long tasks | none > 50ms | none > 50ms |
| Sculptures shown in 3D | all | all |

## 1. Background

The canvas was built for 100–300 nodes (the M3 gate uses 300 nodes / 500 edges and measures only the host-side scene step). The code shows these bottlenecks at a few thousand nodes:

1. **Whole-scene work every frame**, against the rule of [PIT-27](../engineering/pitfalls-playbook.md):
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
## 8. Documentation

- This file is the spec; [`canvas-performance-tasks.md`](canvas-performance-tasks.md) holds the tasks.
- [`pitfalls-playbook.md`](../engineering/pitfalls-playbook.md) gains: whole-scene work per frame and invalidation keys; WebGL2 hard caps and uniform arrays; long tasks from snapshot polling.
- `spatial-workbench.md` (since split into the module docs; the render pipeline is now [`canvas.md`](../modules/canvas.md)): 2D / 3D render pipeline, overlay canvas, LOD.
- [`canvas-themes.md`](../modules/canvas-themes.md) §5.3 (that text is now in [`canvas-themes-history.md`](canvas-themes-history.md) §3.4; the textures are described in [`canvas.md`](../modules/canvas.md) §3.3): AO and clear zone move to textures.
- `AGENTS.md` §4: a "Canvas performance" acceptance row once the instrumentation exists.

## 9. Phases

| Phase | Content | Exit |
| :--- | :--- | :--- |
| P0 | stress projects, instrumentation, baseline report | baseline reports for 1k / 3k / 10k ([`2026-11-07-baseline.md`](perf-reports/2026-11-07-baseline.md)) — **done** |
| P1 | §5.1–§5.6 + the webview side of §5.8 | P1 targets in §3.4 ([`2026-11-07-p1.md`](perf-reports/2026-11-07-p1.md)) — **done** |
| P2 | §5.7 + the host side of §5.8 | P2 targets in §3.4 ([`2026-11-08-p2.md`](perf-reports/2026-11-08-p2.md)) — **done** |
| P3 | §5.9 (Worker layout/routing offload & OffscreenCanvas spike) | no canvas frame drops during S11; cold 10k layout stall `<1 ms` ([`2026-11-08-p3.md`](perf-reports/2026-11-08-p3.md)) — **done** |

Each task ends with the `AGENTS.md` §4 verification commands and an automatic commit (one change per commit).
## Appendix A. Alternatives considered (2026-11)

Before this spec, three ways of moving the canvas to Rust were evaluated. They are recorded here so the decision is not re-litigated without new facts.

| Route | What it is | Canvas result | Cost (one person) | Why not now |
| :--- | :--- | :--- | :--- | :--- |
| **A. Rust → WASM, wgpu in the webview** | the same engine compiled to `wasm32`, drawing through WebGPU (macOS 26+) or WebGL2 | 10k nodes reachable; still capped near 60Hz and sharing the main thread with React | 11–13 weeks | the bottlenecks are architectural (§1), so TypeScript reaches the same throughput; needs `'wasm-unsafe-eval'` in the CSP and a wasm build chain |
| **B. Native wgpu canvas + webview HUD** | a `CAMetalLayer` view under a transparent WKWebView, a host render thread driven by a display link, native input through a hit-test router view | 120Hz, unaffected by JS jank, native input | 18–22 weeks | needs `macOSPrivateApi` (transparent webview, so no Mac App Store), changes the "host holds no GPU" rule (see [PIT-28](../engineering/pitfalls-playbook.md)), moves canvas state ownership to Rust, macOS-only at first |
| **C. Full native Rust app** | HUD, editor and assistant rewritten in a Rust GUI framework (iced or gpui) | 120Hz everywhere | 40–46 person-weeks | rewrites about 53k lines of TypeScript and 11k lines of CSS, including the Markdown editor with CJK IME and the agent runtime |

Facts behind the choice:

- WKWebView caps `requestAnimationFrame` near 60Hz on ProMotion displays by default (WebKit's "Prefer Page Rendering Updates near 60fps"), whatever the graphics API. Lifting it needs a private WebKit preference.
- WebGPU is available in WKWebView only from macOS 26; WebGL2 everywhere.
- With instancing, culling and LOD, a frame is about ten to fifteen draw calls, so WebGPU's lower per-call overhead barely matters; GPU cost is dominated by SDF fill rate, which is the same hardware on every API.

**Revisit B when** a 120Hz canvas or a canvas isolated from webview jank becomes a hard requirement and the app ships outside the Mac App Store. **Revisit A when** P1/P2 leave a CPU hotspot (for example edge routing) that TypeScript cannot bring under budget; port only that hotspot to WASM.
