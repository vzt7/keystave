import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  areRevisionsEqual,
  callIpcResult,
  computeSnapshotUiDigest,
  pollSnapshotIfChanged,
} from "../core/ipc.ts";
import { applyReply, beginSnapshotRequest } from "../core/ipcSnapshots.ts";
import { wb } from "../core/state.ts";
import {
  KeystaveCameraRig3D,
  resolveSandboxFocalDistance,
  SANDBOX_BASE_FOCAL_DISTANCE,
} from "../../cameraRig3d.ts";
import { listSdfStyleModules } from "../../sdf/styleRegistry.ts";
import {
  buildSdfFragmentShaders,
  computeSculptureLodStepLimit,
  nextPowerOfTwoCapacity,
  sharedSdfStudioRenderer,
} from "../../sdfStudioRenderer.ts";
import {
  CANVAS_PASS_ORDER_2D,
  CANVAS_PASS_ORDER_3D,
  CanvasGlRuntime,
  DEFAULT_CANVAS_RENDERER_MODE,
  getCanvasRendererMode,
  initCanvasGlRuntime,
  batchColorRgb01,
  parseCssColorToRgb01,
  registerGlContextLifecycleListener,
  runScheduledCanvasPasses,
  setCanvasRendererMode,
} from "./gl/glContext.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { applyRightDrawerState, setStageMode } from "../drawer/rightDrawer.ts";
import {
  getCachedCanvasBoundingRect,
  notifyCanvasDrawerTransitionStart,
  observeCanvasBoundingRect,
} from "./sceneBounds.ts";
import { computeProjectSpatialLayout } from "../layout/projectLayout.ts";
import {
  MAX_INTRA_REFINEMENT_WORK,
  shouldRefineIntraTerritoryLayout,
} from "../layout/layoutCost.ts";
import { getActiveCanvasViewHandle, revealOnCanvas, setActiveCanvasViewHandle } from "../canvasView/reveal.ts";
import { setSpatialLayoutAlgorithm } from "../toolbar/viewControls.ts";
import {
  batchPreSolveEdgeRoutes,
  type CanvasComputeWorkerRequest,
  type CanvasComputeWorkerResponse,
  handleCanvasComputeWorkerRequest,
} from "./worker/canvasComputeCore.ts";
import {
  getWorkerComputeStats,
  invalidatePendingWorkerLayout,
  probeOffscreenCanvasWorkerSupport,
  resetWorkerComputeStatsForTest,
  scheduleWorkerLayoutAndRoutingSolve,
  setWorkerLayoutNodeThresholdForTest,
  shouldOffloadLayoutSolveToWorker,
  waitForPendingWorkerLayoutSolve,
} from "./worker/canvasComputeWorker.ts";
import { runWorkerSideOffscreenProbe } from "./worker/offscreenSpike.ts";
import {
  measureLayoutSceneReach3D,
  SANDBOX_SCENE_REACH_STEP,
  syncSandboxSceneReach3D,
} from "./sandboxProjection.ts";
import {
  buildStripVertices,
  encodeCometSpriteExtra,
  evaluateGpuCometParticlePhase,
  resolveEdgeSegmentTier,
  type GlCachedStrip,
  type GlStillStrip,
  sharedCanvasEdgePass,
} from "./gl/edgePass.ts";
import { WireEndpointTexture, type WireEndpoint } from "./gl/edgeEndpoints.ts";
import {
  computeSwimlaneCaptionLayout3D,
  computeTerritoryCaptionLayout3D,
  drawMinimalSwimlaneCaption3D,
  drawMinimalTerritoryCaption3D,
  offsetTerritoryCaptionLayoutY,
  planVolumetricTerritoryCaptions3D,
  resolveVolumetricCaptionOcclusion3D,
  stepTerritoryHeaderHoverMix,
  stepVolumetricCaptionLiftY,
  stepVolumetricCaptionVisibilityMix,
} from "./captions3d.ts";
import { hitTestSwimlaneHeaderBox, hitTestTerritoryHeaderBox } from "./customPositions.ts";
import { sharedCanvasCardPass2D } from "./gl/cardPass.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { sharedCanvasTerritoryPass2D } from "./gl/territoryPass2d.ts";
import {
  isThemeCrossDissolveActive,
  sharedCanvasTransitionPass,
} from "./gl/transitionPass.ts";
import {
  buildTextAtlasKey,
  CanvasTextAtlas,
  MAX_NEW_TEXT_BLOCKS_PER_FRAME,
  resolveTextZoomBucket,
} from "./gl/textAtlas.ts";
import { CanvasGlHdrBloomPass } from "./gl/bloomPass.ts";
import {
  canvasWaveEdges,
  CAUSAL_WAVE_HOP_DELAY_SEC,
  CAUSAL_WAVE_MAX_EDGES,
  CAUSAL_WAVE_MAX_NODES,
  hasActiveCausalWave,
  resetCausalWaveForTest,
  sampleCausalWaveEdgeEnergy,
  sampleCausalWaveNodeEnergy,
  prewarmCausalWaveIndex,
  triggerCausalSelectionWave,
} from "./causalWave.ts";
import {
  CanvasIdleFrameController,
  evaluateCanvasFrameCadence,
  IDLE_AMBIENT_INTERVAL_MS,
  IDLE_SETTLE_GRACE_MS,
  resetGlobalCanvasWakeForTest,
  subscribeCanvasWake,
  wakeCanvasFrameLoop,
} from "./idleThrottle.ts";
import {
  hasActiveNodeTemporalTransitions,
  stepNodeTemporalTransition,
} from "./nodeTemporal.ts";
import { EDGE_SPRITE_VERTEX_SHADER, EDGE_STRIP_VERTEX_SHADER } from "./gl/shaders/edge.vert.glsl.ts";
import {
  EDGE_SPRITE_FRAGMENT_SHADER,
  EDGE_STRIP_FRAGMENT_SHADER,
} from "./gl/shaders/edge.frag.glsl.ts";
import { edgeParticlePhaseAt } from "./edgeStyling.ts";
import {
  clearRenderedCanvasHitBoxes,
  resolveTransitionOverlayLayers,
  startCanvasFrameLoop,
} from "./frameLoop.ts";
import { prewarmInactiveViewDimension } from "./dimensionPrewarm.ts";
import { orderByDepth3D, orderItemsByCanvasLayerRank } from "./drawOrder.ts";
import {
  buildWorldArch3D,
  createWorldArch3D,
  computeEdgeRouteSignature3D,
  project3DElevatedArchSpline,
  getEdgeRoutingObstacleCheckCount,
  resetEdgeRoutingObstacleCheckCount,
  resolveElevatedArch3DMemoized,
  setRouteBudgetMsForTest,
  solve3DElevatedArchTarget,
} from "./edgeSplines.ts";
import { setHeadlessTestSnapshot } from "./headlessSnapshot.ts";
import {
  resetLodAlphaState,
  resolve2DCardLodTier,
  resolve3DCaptionLodTier,
  resolveEdgeLodTier,
  resolveTerritoryCaptionLodTier,
  stepLodDetailAlphas,
  useDenseMotionLod,
} from "./lod.ts";
import { computeNodeCanvasLayerRank } from "./nodeRenderModel.ts";
import { render2DWorkflowScene } from "./render2d.ts";
import { render3DIsometricSandboxScene } from "./render3d.ts";
import {
  getOrBuildSceneStatic,
  getSceneStaticBuildCount,
  resetSceneStaticCache,
} from "./sceneStatic.ts";
import { placeSandboxNodes3D, prepareSandboxScene3D } from "./sandbox3d/scene3d.ts";
import { routeSandboxEdges3D } from "./sandbox3d/edgeRouting3d.ts";
import {
  cardObstacleBounds2D,
  sculptureObstacleBounds3D,
  UniformSpatialGrid,
} from "./spatialGrid.ts";
import { resolveFrameTheme, sdfStyleInputs, stepFrameTheme } from "./theme/frameTheme.ts";
import { drawScreenBackdrop } from "./drawPrimitives.ts";
import { listCanvasThemes } from "./theme/themeRegistry.ts";
import {
  FULL_SCENE_RENDER_LIMIT,
  computeVisibleCanvasRect3D,
  computeVisibleGroundQuad3D,
  computeVisibleWorldRect2D,
  is3DNodeVisible,
  isBezierControlPolygonVisible,
  isBoxVisible,
  isPointBeyondHorizon3D,
  shouldKeepNodeUnculled,
} from "./viewCulling.ts";
import { nodeSelectionKey } from "./nodeIdentity.ts";
import { setSingleCanvasNodeSelection } from "./selection.ts";
import { routeWorkflowEdges2D } from "./workflow2d/edges2d.ts";
import { placeWorkflowNodes2D, prepareWorkflowScene2D } from "./workflow2d/scene2d.ts";
import { triggerSmoothTemporalSliceTransition } from "../dock/timeline.ts";
import {
  beginFrame,
  computePercentilesFromSamples,
  endFrame,
  FRAME_RING_CAPACITY,
  getFrameProfilerReport,
  isFrameProfilerEnabled,
  markFramePhase,
  resetFrameProfiler,
  setFrameProfilerEnabled,
  setFrameSceneCounts,
} from "./perf/frameProfiler.ts";
import { formatPerfHudReportHtml } from "./perf/perfHud.ts";
import { ALL_PERF_SCENARIO_IDS, runPerfScenario } from "./perf/perfScenarios.ts";

describe("Canvas performance profiler & scenarios (T0.2 / T0.3)", () => {
  it("is a complete no-op when disabled", () => {
    setFrameProfilerEnabled(false);
    resetFrameProfiler();
    assert.equal(isFrameProfilerEnabled(), false);

    beginFrame(100);
    markFramePhase("prepare", 104);
    markFramePhase("nodes", 112);
    setFrameSceneCounts(40, 60, 100, 200);
    endFrame(115);

    const report = getFrameProfilerReport();
    assert.equal(report.enabled, false);
    assert.equal(report.sampleCount, 0);
    assert.equal(report.total.p50, 0);
    assert.equal(report.visibleNodes, 0);
  });

  it("computes accurate percentiles and wraps the 600-frame ring buffer", () => {
    const samples = new Float64Array(100);
    for (let i = 0; i < 100; i += 1) {
      samples[i] = i + 1;
    }
    const pct = computePercentilesFromSamples(samples, 100);
    assert.equal(pct.p50, 50);
    assert.equal(pct.p95, 95);
    assert.equal(pct.p99, 99);
    assert.equal(pct.max, 100);
    assert.equal(pct.mean, 50.5);

    setFrameProfilerEnabled(true);
    resetFrameProfiler();

    let clock = 1000;
    for (let i = 0; i < FRAME_RING_CAPACITY + 50; i += 1) {
      beginFrame(clock);
      markFramePhase("prepare", clock + 2);
      markFramePhase("place", clock + 3);
      markFramePhase("route", clock + 6);
      markFramePhase("edges", clock + 9);
      markFramePhase("nodes", clock + 14);
      setFrameSceneCounts(120, 240, 1000, 2000, 3, 9);
      endFrame(clock + 15);
      clock += 16.6;
    }

    const report = getFrameProfilerReport();
    assert.equal(report.sampleCount, FRAME_RING_CAPACITY);
    assert.equal(report.total.p50, 15);
    assert.equal(report.phases.prepare.p50, 2);
    assert.equal(report.phases.route.p50, 3);
    assert.equal(report.phases.nodes.p50, 5);
    assert.equal(report.visibleNodes, 120);
    assert.equal(report.bundleCount, 3);
    assert.equal(report.bundleMemberCount, 9);
    assert.equal(report.totalNodes, 1000);
    assert.equal(report.longTaskCount, 0);

    // Simulate a >50ms rAF gap fallback long task
    beginFrame(clock + 80);
    endFrame(clock + 90);
    const afterGap = getFrameProfilerReport();
    assert.equal(afterGap.longTaskCount, 1);
    assert.ok(afterGap.longTaskMaxMs >= 80);

    setFrameProfilerEnabled(false);
    resetFrameProfiler();
  });

  it("formats the dev perf HUD without left-border highlights", () => {
    setFrameProfilerEnabled(true);
    resetFrameProfiler();
    beginFrame(10);
    markFramePhase("prepare", 12);
    endFrame(20);
    const html = formatPerfHudReportHtml(getFrameProfilerReport());
    assert.ok(!html.includes('data-slot="badge-dot"'));
    assert.ok(html.includes("CANVAS PERF"));
    assert.ok(!html.includes("border-left"));
    setFrameProfilerEnabled(false);
    resetFrameProfiler();
  });

  it("runs S1..S12 scenarios and returns structured JSON reports", async () => {
    setHeadlessTestSnapshot({
      active_project_id: "proj-stress-test",
      active_branch_id: "main",
      active_theme_id: "cosmos",
      active_file_path: "cases/c1.md",
      vault_files: [{ rel_path: "cases/c1.md", tier: "cases", title: "C1", node_count: 4 }],
      scene: {
        dimension: "3d",
        as_of_time: null,
        scrubber_min_date: "2026-01-01",
        scrubber_max_date: "2026-12-31",
        nodes: [
          {
            node_id: "n-1",
            case_id: "c1",
            branch_id: "main",
            node_type: "fact",
            layer: 1,
            event_time: "2026-01-10",
            recorded_at: "2026-01-10",
            status: "active",
            is_folded: false,
            content: "Fact 1 @Alice",
            position: { x: 100, y: 100, z: 0 },
          },
          {
            node_id: "n-2",
            case_id: "c1",
            branch_id: "main",
            node_type: "decision",
            layer: 4,
            event_time: "2026-02-10",
            recorded_at: "2026-02-10",
            status: "active",
            is_folded: false,
            content: "Decision 2 @Alice",
            position: { x: 260, y: 140, z: 0 },
          },
        ],
        edges: [
          {
            source_id: "n-1",
            target_id: "n-2",
            branch_id: "main",
            case_id: "c1",
            polarity: "positive",
            relation: "CAUSES",
            curve: {
              p0: { x: 100, y: 100, z: 0 },
              p1: { x: 150, y: 110, z: 0 },
              p2: { x: 210, y: 130, z: 0 },
              p3: { x: 260, y: 140, z: 0 },
            },
          },
        ],
        entity_ribbons: [],
      },
    } as never);

    for (const id of ALL_PERF_SCENARIO_IDS) {
      const res = await runPerfScenario(id, { frames: 4 });
      assert.equal(res.scenarioId, id);
      assert.equal(res.projectId, "proj-stress-test");
      assert.equal(typeof res.report.total.p95, "number");
    }

    setHeadlessTestSnapshot(null);
    setFrameProfilerEnabled(false);
    resetFrameProfiler();
  });
});

describe("Dense intra-territory layout regression budget", () => {
  it("keeps the 3K/24K dense profile off the quadratic local refinement path", () => {
    // The stress-3k-dense fixture has 3,000 nodes and 24,000 edges spread over
    // 40 territories. Its even per-territory profile is 75 nodes / 600 edges.
    // This is a deterministic work-budget guard and does not depend on host CPU
    // speed or a wall-clock threshold.
    const territoryCount = 40;
    const nodeCount = 3_000;
    const edgeCount = 24_000;
    assert.equal(nodeCount % territoryCount, 0);
    assert.equal(edgeCount % territoryCount, 0);

    const nodesPerTerritory = nodeCount / territoryCount;
    const edgesPerTerritory = edgeCount / territoryCount;
    const candidateWork = nodesPerTerritory * nodesPerTerritory * edgesPerTerritory;
    assert.ok(candidateWork > MAX_INTRA_REFINEMENT_WORK);
    assert.equal(
      shouldRefineIntraTerritoryLayout(nodesPerTerritory, edgesPerTerritory),
      false,
      "dense 3K local refinement must stay on the deterministic base layout",
    );

    // Keep the quality path enabled for a small graph where the exact cost is
    // bounded and remains useful for crossing/occlusion cleanup.
    assert.equal(shouldRefineIntraTerritoryLayout(16, 32), true);
    assert.equal(shouldRefineIntraTerritoryLayout(2, 1), false);
  });
});

describe("Dense graph completeness", () => {
  it("keeps every renderable edge and node in 2D, 3D and worker paths", () => {
    const sources = [
      ["2D edge router", new URL("./workflow2d/edges2d.ts", import.meta.url)],
      ["2D node renderer", new URL("./workflow2d/nodeCards2d.ts", import.meta.url)],
      ["3D edge drawing", new URL("./sandbox3d/edges3d.ts", import.meta.url)],
      ["3D edge router", new URL("./sandbox3d/edgeRouting3d.ts", import.meta.url)],
      ["3D node renderer", new URL("./sandbox3d/gpuScene3d.ts", import.meta.url)],
      ["worker route preparation", new URL("./worker/canvasComputeCore.ts", import.meta.url)],
    ] as const;
    for (const [label, url] of sources) {
      const source = readFileSync(url, "utf8");
      assert.equal(source.includes("buildDenseEdgeRouteOrderIndices"), false, `${label} must not sample edges`);
      assert.equal(source.includes("resolveDenseEdgeRouteStride"), false, `${label} must not stride edges`);
      assert.equal(source.includes("buildDenseNodeRenderOrderIndices"), false, `${label} must not sample nodes`);
      assert.equal(source.includes("resolveDenseNodeRenderStride"), false, `${label} must not stride nodes`);
    }
    const edge3d = readFileSync(new URL("./sandbox3d/edgeRouting3d.ts", import.meta.url), "utf8");
    assert.match(edge3d, /for \(const orderIdx of edgeBundles\[bundleIdx\]!\.members\)/);
    assert.match(edge3d, /for \(let orderIdx = 0; orderIdx < edgeCount; orderIdx\+\+\)/);
    const worker = readFileSync(new URL("./worker/canvasComputeCore.ts", import.meta.url), "utf8");
    assert.match(worker, /for \(let orderIdx = 0; orderIdx < renderableEdges\.length; orderIdx\+\+\)/);
  });
});

describe("Revision-based snapshot polling (T1.9)", () => {
  it("compares WorkbenchRevisions in O(1) and skips snapshot_state when revisions match", async () => {
    const rev1 = { scene: 4, files: 2, mutations: 3, config: 1, tray: 1 };
    const rev2 = { scene: 4, files: 2, mutations: 3, config: 1, tray: 1 };
    const rev3 = { scene: 5, files: 2, mutations: 3, config: 1, tray: 1 };
    assert.equal(areRevisionsEqual(rev1, rev2), true);
    assert.equal(areRevisionsEqual(rev1, rev3), false);
    assert.equal(areRevisionsEqual(rev1, null), false);

    // Verify computeSnapshotUiDigest uses revisions without scanning scene.nodes when revisions exist
    let nodeAccessCount = 0;
    const lazyScene = {
      get nodes() {
        nodeAccessCount += 1;
        return [];
      },
      edges: [],
    };
    const snapWithRev = {
      revisions: rev1,
      active_project_id: "proj-1",
      active_dimension: "3d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c1.md",
      active_file_content: "# Title",
      scene: lazyScene,
    };
    const d1 = computeSnapshotUiDigest(snapWithRev);
    const d2 = computeSnapshotUiDigest({ ...snapWithRev, revisions: rev2 });
    const d3 = computeSnapshotUiDigest({ ...snapWithRev, revisions: rev3 });
    assert.equal(d1, d2);
    assert.notEqual(d1, d3);
    assert.equal(nodeAccessCount, 0, "digest with revisions must not scan scene.nodes/edges");

    // Verify pollSnapshotIfChanged skips snapshot_state when revisions match
    setHeadlessTestSnapshot({
      revisions: rev1,
      active_project_id: "proj-1",
      active_branch_id: "main",
      active_theme_id: "cosmos",
      active_file_path: "cases/c1.md",
      vault_files: [],
      scene: { nodes: [], edges: [] },
    } as never);

    const unchanged = await pollSnapshotIfChanged();
    assert.equal(unchanged.changed, false);

    // Mutate host revisions and verify pollSnapshotIfChanged detects the change
    if (wb.SNAP) {
      wb.SNAP.revisions = rev3;
    }
    const changed = await pollSnapshotIfChanged();
    assert.equal(changed.changed, true);
    assert.deepEqual(wb.lastSyncedRevisions, rev3);

    setHeadlessTestSnapshot(null);
  });
});

describe("SceneStatic per-snapshot cache & layered draw order (T1.1 / T1.5)", () => {
  it("builds SceneStatic once across 100 frames and invalidates on view/snapshot changes", () => {
    resetSceneStaticCache();
    const snap = {
      revisions: { scene: 10, files: 4, mutations: 6, config: 1, tray: 1 },
      active_project_id: "proj-static",
      projects: [{ project_id: "proj-static", name: "Static", mode: "decision_os", case_count: 1 }],
      active_dimension: "3d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null as string | null,
      highlighted_entity: null as string | null,
      active_file_path: "cases/c1.md",
      active_file_content: "# C1",
      vault_files: [
        { rel_path: "cases/c1.md", id: "c1", title: "C1", kind: "case" },
        { rel_path: "cases/other.md", id: "other", title: "Other", kind: "case" },
      ],
      entity_names: ["Alice"],
      overview: {
        total_cases: 1,
        active_nodes: 2,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 1,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: 2,
        edge_count: 1,
        active_visible_nodes_at_scrubber: 2,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: {
        nodes: [
          {
            node_id: "#f-01",
            branch_id: "main",
            case_id: "c1",
            track: "core",
            layer: 1,
            node_type: "fact",
            status: "active",
            mesh_shape: "cube",
            event_time: "2026-03-10",
            recorded_at: "2026-03-10",
            invalidated_at: null,
            content: "Fact 1 @Alice",
            line_number: 10,
            pos_2d: { x: 100, y: 100, z: 0 },
            pos_2_5d: { x: 100, y: 100, z: 0 },
            pos_3d: { x: 100, y: 100, z: 0 },
          },
          {
            node_id: "#d-02",
            branch_id: "main",
            case_id: "c1",
            track: "core",
            layer: 4,
            node_type: "decision",
            status: "active",
            mesh_shape: "Archway",
            event_time: "2026-03-12",
            recorded_at: "2026-03-12",
            invalidated_at: null,
            content: "Decision 2",
            line_number: 20,
            pos_2d: { x: 300, y: 140, z: 0 },
            pos_2_5d: { x: 300, y: 140, z: 0 },
            pos_3d: { x: 300, y: 140, z: 0 },
          },
        ],
        edges: [
          {
            source_id: "#f-01",
            target_id: "#d-02",
            branch_id: "main",
            polarity: "positive",
            relation: "CAUSES",
          },
        ],
      },
    };
    setHeadlessTestSnapshot(snap as never);

    for (let i = 0; i < 100; i += 1) {
      prepareSandboxScene3D(snap as never);
      prepareWorkflowScene2D(snap as never);
    }
    assert.equal(
      getSceneStaticBuildCount(),
      1,
      "100 consecutive 3D+2D frames with unchanged snapshot must build SceneStatic only once",
    );

    const opened = {
      ...snap, active_file_path: "cases/other.md",
      revisions: { ...snap.revisions, files: 5 },
      vault_files: snap.vault_files.map(file => ({ ...file })),
    };
    const before = getOrBuildSceneStatic(snap as never, "3d");
    const scopeInfo = before.activeModeStatic.mappedNodes[0]!.scopeInfo;
    assert.equal(scopeInfo.isActiveDoc, true);
    const after = getOrBuildSceneStatic(opened as never, "3d");
    assert.equal(after.staticEdges, before.staticEdges);
    assert.equal(after.snap, opened);
    assert.equal(after.activeModeStatic.mappedNodes[0]!.scopeInfo, scopeInfo);
    assert.equal(scopeInfo.isActiveDoc, false);
    assert.equal(getOrBuildSceneStatic(snap as never, "2d").activeModeStatic.mappedNodes[0]!.scopeInfo.isActiveDoc, true);
    assert.equal(getSceneStaticBuildCount(), 1);

    // Highlighted entity change invalidates SceneStatic and populates entityHighlightSet
    snap.highlighted_entity = "@Alice";
    const sAfterEntity = getOrBuildSceneStatic(snap as never, "3d");
    assert.equal(getSceneStaticBuildCount(), 2);
    assert.equal(sAfterEntity.entityHighlightSet.has("f-01"), true);
    assert.equal(sAfterEntity.entityHighlightSet.has("d-02"), false);

    // Transient sidebar entity hover preview spotlights matching nodes WITHOUT rebuilding SceneStatic
    wb.hoveredEntityName = "Alice";
    const hoverScene3d = prepareSandboxScene3D(snap as never);
    const hoverScene2d = prepareWorkflowScene2D(snap as never);
    assert.equal(
      getSceneStaticBuildCount(),
      2,
      "Hovering an entity row for spotlight preview must not trigger a SceneStatic rebuild",
    );
    assert.equal(hoverScene3d?.spotlightSet?.has("f-01"), true);
    assert.equal(hoverScene3d?.spotlightSet?.has("d-02"), false);
    assert.equal(hoverScene2d?.spotlightSet?.has("f-01"), true);
    assert.equal(hoverScene2d?.spotlightSet?.has("d-02"), false);
    wb.hoveredEntityName = null;

    // Scrubber timestamp change invalidates SceneStatic
    snap.scrubber_timestamp = "2026-03-11";
    const sAfterScrub = getOrBuildSceneStatic(snap as never, "3d");
    assert.equal(getSceneStaticBuildCount(), 3);
    assert.equal(sAfterScrub.nodeStaticByKey.get("f-01::main")?.isReachedAtScrubber, true);
    assert.equal(sAfterScrub.nodeStaticByKey.get("d-02::main")?.isReachedAtScrubber, false);

    const renamed = { ...snap, vault_files: [{ ...snap.vault_files[0]!, title: "Renamed" }, snap.vault_files[1]!] };
    getOrBuildSceneStatic(renamed as never, "3d");
    assert.equal(getSceneStaticBuildCount(), 4, "a file metadata change still invalidates layout");
    setHeadlessTestSnapshot(null);
    resetSceneStaticCache();
  });

  it("orders items identically to full computeNodeCanvasLayerRank sort without O(V log V) rest comparisons", () => {
    const items = [
      {
        id: "n-rest-1",
        isSelectable: true,
        isOtherDoc: false,
        isSelected: false,
        isFocused: false,
        isHovered: false,
        isHighlightedEntity: false,
        inSpotlight: true,
        expandMix: 0,
        spotMix: 1,
        depth: 50,
      },
      {
        id: "n-focused",
        isSelectable: true,
        isOtherDoc: false,
        isSelected: true,
        isFocused: true,
        isHovered: false,
        isHighlightedEntity: false,
        inSpotlight: true,
        expandMix: 1,
        spotMix: 1,
        depth: 90,
      },
      {
        id: "n-dimmed",
        isSelectable: false,
        isOtherDoc: true,
        isSelected: false,
        isFocused: false,
        isHovered: false,
        isHighlightedEntity: false,
        inSpotlight: false,
        expandMix: 0,
        spotMix: 0,
        depth: 20,
      },
      {
        id: "n-hovered",
        isSelectable: true,
        isOtherDoc: false,
        isSelected: false,
        isFocused: false,
        isHovered: true,
        isHighlightedEntity: false,
        inSpotlight: true,
        expandMix: 0.6,
        spotMix: 1,
        depth: 40,
      },
      {
        id: "n-entity",
        isSelectable: true,
        isOtherDoc: false,
        isSelected: false,
        isFocused: false,
        isHovered: false,
        isHighlightedEntity: true,
        inSpotlight: true,
        expandMix: 0.8,
        spotMix: 1,
        depth: 30,
      },
      {
        id: "n-outside-spot",
        isSelectable: true,
        isOtherDoc: false,
        isSelected: false,
        isFocused: false,
        isHovered: false,
        isHighlightedEntity: false,
        inSpotlight: false,
        expandMix: 0,
        spotMix: 0,
        depth: 60,
      },
      {
        id: "n-rest-2",
        isSelectable: true,
        isOtherDoc: false,
        isSelected: false,
        isFocused: false,
        isHovered: false,
        isHighlightedEntity: false,
        inSpotlight: true,
        expandMix: 0,
        spotMix: 1,
        depth: 10,
      },
    ];

    // Pre-sort by descending depth like 3D visibleModels
    const byDepth = items.slice().sort((a, b) => b.depth - a.depth);
    const expected = byDepth
      .slice()
      .sort(
        (a, b) =>
          computeNodeCanvasLayerRank(a) - computeNodeCanvasLayerRank(b) || b.depth - a.depth,
      );
    const actual = orderItemsByCanvasLayerRank(byDepth, (item) => item);
    assert.deepEqual(
      actual.map((x) => x.id),
      expected.map((x) => x.id),
    );
  });
});

describe("Stable depth ordering", () => {
  it("preserves exact depth and ties in dense clusters, including a single large bin", () => {
    for (const count of [0, 40, 512, 10000]) {
      const entries = Array.from({ length: count }, (_, i): [string, { depth: number }] => [
        String(i), { depth: i % 5 ? ((i * 47) % 173) * 1e-6 : (i % 59) - 22 },
      ]);
      const reference = entries.slice().sort((a, b) => b[1].depth - a[1].depth);
      const sorted = orderByDepth3D(entries);
      assert.deepEqual(sorted, reference);
      assert.deepEqual(orderByDepth3D(sorted), reference);
    }
  });
});

describe("Viewport culling & LOD tiers (T1.2 / T1.3)", () => {
  it("culls 2D boxes, screen-crossing Bezier edges, and 3D near-horizon nodes while keeping selected/expanding nodes", () => {
    assert.equal(FULL_SCENE_RENDER_LIMIT, 256);
    const rect2d = computeVisibleWorldRect2D(1280, 800, 0, 0, 1.0, 100);
    assert.equal(rect2d.minX, -100);
    assert.equal(rect2d.minY, -100);
    assert.equal(rect2d.maxX, 1380);
    assert.equal(rect2d.maxY, 900);

    // Inside vs outside 2D box
    assert.equal(isBoxVisible(200, 200, 228, 82, rect2d), true);
    assert.equal(isBoxVisible(3000, 200, 228, 82, rect2d), false);

    // Screen-crossing edge whose endpoints are both off-screen (left & right) must stay visible
    assert.equal(
      isBezierControlPolygonVisible(-600, 400, 100, 350, 900, 450, 2200, 400, rect2d, 24),
      true,
    );
    // Edge completely below the viewport is culled
    assert.equal(
      isBezierControlPolygonVisible(-600, 1800, 100, 1850, 900, 1850, 2200, 1800, rect2d, 24),
      false,
    );

    // Selected, hovered, focused, or expanding nodes are always kept
    assert.equal(shouldKeepNodeUnculled({ isSelected: true }), true);
    assert.equal(shouldKeepNodeUnculled({ expandMix: 0.25 }), true);
    assert.equal(shouldKeepNodeUnculled({ isSelected: false, expandMix: 0 }), false);

    // 3D ground quad and near-horizon wClip cut (PIT-16)
    const rig = new KeystaveCameraRig3D({
      yaw: 0.42,
      pitch: 0.56,
      lookAtX: 400,
      lookAtY: 300,
      orthoBlend: 0.42,
      aspectRatio: 16 / 10,
    });
    const canvasRect3d = computeVisibleCanvasRect3D(1280, 800, 0, 0, 1.0, 180);
    const groundQuad = computeVisibleGroundQuad3D(rig, 1280, 800, 0, 0, 1.0);
    assert.equal(groundQuad.corners.length, 4);

    const visibleProj = rig.projectPoint(400, 300, 0);
    assert.equal(
      is3DNodeVisible(
        rig,
        {
          wx: 400,
          wy: 300,
          wz: 0,
          topX: visibleProj.x,
          topY: visibleProj.y,
          roofX: visibleProj.x,
          roofY: visibleProj.y - 28,
          scale3d: 1,
        },
        canvasRect3d,
        groundQuad,
      ),
      true,
    );

    // Point far behind camera optical axis triggers horizon wClip cut
    const farBehindX = 400 - rig.depthAxis[0] * 4500;
    const farBehindY = 300 - rig.depthAxis[1] * 4500;
    const farBehindZ = -rig.depthAxis[2] * 4500;
    assert.equal(isPointBeyondHorizon3D(rig, farBehindX, farBehindY, farBehindZ), true);
  });

  it("keeps a wide 3D scene in front of the eye at every yaw once the rig knows the scene reach (PIT-16)", () => {
    const territory = (id: string, originX: number, originY: number) => ({
      case_id: id,
      rel_path: `cases/${id}.md`,
      title: id,
      kind: "case",
      originX,
      originY,
      originZ: 0,
    });
    const bounds = (w: number, h: number) => ({
      localMinX: 0,
      localMinY: 0,
      localMaxX: w,
      localMaxY: h,
      width: w,
      height: h,
    });
    const layout = {
      territories: new Map([
        ["near", territory("near", 0, 0)],
        ["far", territory("far", 5200, 3600)],
      ]),
      territoryBounds: new Map([
        ["near", bounds(640, 360)],
        ["far", bounds(900, 600)],
      ]),
      nodeOffsets: new Map<string, { dx: number; dy: number; dz?: number }>(),
    };
    const lookAtX = 620;
    const lookAtY = 320;
    const reach = measureLayoutSceneReach3D(layout, [], lookAtX, lookAtY);
    assert.equal(reach % SANDBOX_SCENE_REACH_STEP, 0);
    assert.ok(reach >= Math.hypot(6100 - lookAtX, 4200 - lookAtY));

    // Deck corners on the ground and at sculpture height, at every yaw, pitch and ortho blend
    const corners: Array<[number, number]> = [
      [0, 0],
      [640, 360],
      [5200, 3600],
      [6100, 3600],
      [6100, 4200],
      [5200, 4200],
    ];
    let cutByFixedEye = 0;
    for (let k = 0; k < 24; k += 1) {
      for (const [pitch, orthoBlend] of [
        [0.38, 0.42],
        [0.62, 0.42],
        [0.95, 0.42],
        [-0.3, 0.18],
        [0.6, 0.18],
      ] as const) {
        const cfg = {
          yaw: (k * Math.PI) / 12,
          pitch,
          lookAtX,
          lookAtY,
          orthoBlend,
          allowVolumetricPitch: orthoBlend < 0.4,
        };
        const fixedEye = new KeystaveCameraRig3D(cfg);
        const fittedEye = new KeystaveCameraRig3D({ ...cfg, sceneReach: reach });
        for (const [x, y] of corners) {
          for (const z of [0, 160]) {
            if (isPointBeyondHorizon3D(fixedEye, x, y, z)) cutByFixedEye += 1;
            assert.equal(isPointBeyondHorizon3D(fittedEye, x, y, z), false, `yaw ${k} (${x}, ${y}, ${z})`);
          }
        }
      }
    }
    // The fixed eye is the bug: zoom scales the projected canvas, so nothing else brings these points back
    assert.ok(cutByFixedEye > 0);

    // A scene that fits the base eye keeps today's perspective; a dragged node far away pushes the eye back
    assert.equal(resolveSandboxFocalDistance(0, 0.42), SANDBOX_BASE_FOCAL_DISTANCE);
    assert.equal(
      new KeystaveCameraRig3D({ yaw: 0, pitch: 0.6, lookAtX, lookAtY, sceneReach: 2048 }).focalDistance,
      SANDBOX_BASE_FOCAL_DISTANCE,
    );
    assert.ok(measureLayoutSceneReach3D(layout, [{ wx: 12000, wy: 320 }], lookAtX, lookAtY) > reach);

    // The live reach snaps on a project switch and otherwise only moves its target (eased by the frame loop)
    const saved = {
      projectId: wb.sandboxSceneReachProjectId,
      active: wb.activeSandboxSceneReach3D,
      target: wb.targetSandboxSceneReach3D,
    };
    try {
      wb.sandboxSceneReachProjectId = null;
      syncSandboxSceneReach3D("p-wide", 4096);
      assert.equal(wb.activeSandboxSceneReach3D, 4096);
      syncSandboxSceneReach3D("p-wide", 5120);
      assert.equal(wb.activeSandboxSceneReach3D, 4096);
      assert.equal(wb.targetSandboxSceneReach3D, 5120);
      syncSandboxSceneReach3D("p-small", 1024);
      assert.equal(wb.activeSandboxSceneReach3D, 1024);
    } finally {
      wb.sandboxSceneReachProjectId = saved.projectId;
      wb.activeSandboxSceneReach3D = saved.active;
      wb.targetSandboxSceneReach3D = saved.target;
    }
  });

  it("publishes hit boxes and draws rounded rects only for visible nodes on close-up viewport", () => {
    const nodes = [];
    for (let i = 0; i < 60; i += 1) {
      nodes.push({
        node_id: `#n-${i}`,
        branch_id: "main",
        case_id: `c-${Math.floor(i / 6)}`,
        track: "core",
        layer: (i % 5) + 1,
        node_type: "fact",
        status: "active",
        mesh_shape: "cube",
        event_time: "2026-03-10",
        recorded_at: "2026-03-10",
        invalidated_at: null,
        content: `Node ${i}`,
        line_number: i + 1,
        pos_2d: { x: i * 500, y: i * 400, z: 0 },
        pos_2_5d: { x: i * 500, y: i * 400, z: 0 },
        pos_3d: { x: i * 500, y: i * 400, z: 0 },
      });
    }
    const vaultFiles = [];
    for (let c = 0; c < 10; c += 1) {
      vaultFiles.push({ rel_path: `cases/c-${c}.md`, id: `c-${c}`, title: `Case ${c}`, kind: "case" });
    }
    const snap = {
      revisions: { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-cull-test",
      projects: [{ project_id: "proj-cull-test", name: "Cull", mode: "decision_os", case_count: 10 }],
      active_dimension: "2d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c-0.md",
      active_file_content: "# C0",
      vault_files: vaultFiles,
      entity_names: [],
      overview: {
        total_cases: 10,
        active_nodes: 60,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: 60,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 60,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges: [] },
    };
    setHeadlessTestSnapshot(snap as never, { viewMode: "2d" });

    // Pan far to one corner at high zoom so only a small subset of the 60 nodes is in view
    wb.panX = 0;
    wb.panY = 0;
    wb.zoom = 1.5;

    let arcCalls = 0;
    let drawnBodies = 0;
    const mockCtx = {
      canvas: { width: 800, height: 600 },
      save() {},
      restore() {},
      scale() {},
      translate() {},
      transform() {},
      setTransform() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      quadraticCurveTo() {},
      arcTo() {},
      arc() {
        arcCalls += 1;
      },
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText(text: string) {
        if (/^Node \d+$/.test(text)) drawnBodies++;
      },
      setLineDash() {},
      measureText(txt: string) {
        return { width: txt.length * 7 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D;

    const frameTheme = stepFrameTheme("cosmos", 1 / 60);
    render2DWorkflowScene(mockCtx, frameTheme, 1.0, null, 800, 600, null);

    assert.ok(
      wb.renderedNodeHitBoxes.length > 0 && wb.renderedNodeHitBoxes.length < 25,
      `expected only visible subset of 60 nodes in hitBoxes, got ${wb.renderedNodeHitBoxes.length}`,
    );
    assert.equal(arcCalls, 0, "resting cards render category labels without decorative circles");
    assert.equal(drawnBodies, wb.renderedNodeHitBoxes.length, "only visible cards draw their previews");

    setHeadlessTestSnapshot(null);
    resetSceneStaticCache();
  });

  it("resolves LOD tiers and steps 0.15s smooth cross-fade without downgrading highlighted elements", () => {
    resetLodAlphaState();

    // 2D card LOD tiers
    assert.equal(resolve2DCardLodTier(1.0, 228, false), "full");
    assert.equal(resolve2DCardLodTier(0.35, 228, false), "reduced");
    assert.equal(resolve2DCardLodTier(0.15, 228, false), "minimal");
    assert.equal(resolve2DCardLodTier(0.15, 228, true), "full");

    // 3D caption pill LOD tiers
    assert.equal(resolve3DCaptionLodTier(1.0, 0, false), "full");
    assert.equal(resolve3DCaptionLodTier(0.55, 0, false), "reduced");
    assert.equal(resolve3DCaptionLodTier(0.3, 0, false), "minimal");
    assert.equal(resolve3DCaptionLodTier(0.3, 0, true), "full");

    // Edge & territory caption LOD tiers
    assert.equal(resolveEdgeLodTier(0.8, false), "full");
    assert.equal(resolveEdgeLodTier(0.5, false), "reduced");
    assert.equal(resolveEdgeLodTier(0.2, false), "minimal");
    assert.equal(resolveEdgeLodTier(0.2, false, 200), "reduced");
    assert.equal(resolveEdgeLodTier(0.2, true), "full");

    assert.equal(resolveTerritoryCaptionLodTier(0.7, false), "full");
    assert.equal(resolveTerritoryCaptionLodTier(0.4, false), "reduced");
    assert.equal(resolveTerritoryCaptionLodTier(0.2, false), "minimal");
    assert.equal(resolveTerritoryCaptionLodTier(0.2, true), "full");

    // 0.15s smooth alpha fade between tiers
    const init = stepLodDetailAlphas("test-lod", "full", 0.016, true);
    assert.equal(init.reducedAlpha, 1);
    assert.equal(init.fullAlpha, 1);

    const mid = stepLodDetailAlphas("test-lod", "minimal", 0.075);
    assert.ok(mid.reducedAlpha > 0.45 && mid.reducedAlpha < 0.55);
    assert.ok(mid.fullAlpha > 0.45 && mid.fullAlpha < 0.55);

    const done = stepLodDetailAlphas("test-lod", "minimal", 0.08);
    assert.equal(done.reducedAlpha, 0);
    assert.equal(done.fullAlpha, 0);

    resetLodAlphaState();
  });
});

describe("Spatial obstacle grid, 3D route memoization & solve budget (T1.4)", () => {
  it("matches brute-force AABB queries on random 2D card and 3D sculpture obstacles", () => {
    let seed = 42;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const boxes = Array.from({ length: 300 }, (_, i) => ({
      id: `card-${i}`,
      x: (nextRand() - 0.5) * 6000,
      y: (nextRand() - 0.5) * 4000,
      w: 160 + nextRand() * 120,
      h: 64 + nextRand() * 60,
    }));
    const grid2d = new UniformSpatialGrid<(typeof boxes)[number]>();
    grid2d.rebuild(boxes, cardObstacleBounds2D);

    for (let q = 0; q < 50; q += 1) {
      const x1 = (nextRand() - 0.5) * 6000;
      const y1 = (nextRand() - 0.5) * 4000;
      const minX = x1 - 400;
      const maxX = x1 + 400;
      const minY = y1 - 300;
      const maxY = y1 + 300;
      const brute = boxes.filter(
        (b) => b.x + b.w >= minX && b.x <= maxX && b.y + b.h >= minY && b.y <= maxY,
      );
      const queried = grid2d.queryRect(minX, minY, maxX, maxY);
      assert.deepEqual(
        queried.map((b) => b.id),
        brute.map((b) => b.id),
      );
    }

    const sculptures = Array.from({ length: 200 }, (_, i) => ({
      id: `sc-${i}`,
      wx: (nextRand() - 0.5) * 5000,
      wy: (nextRand() - 0.5) * 5000,
      wz: 0,
      scale3d: 0.8 + nextRand() * 0.5,
    }));
    const grid3d = new UniformSpatialGrid<(typeof sculptures)[number]>();
    grid3d.rebuild(sculptures, sculptureObstacleBounds3D);

    for (let q = 0; q < 30; q += 1) {
      const minX = (nextRand() - 0.5) * 4000;
      const minY = (nextRand() - 0.5) * 4000;
      const maxX = minX + 500;
      const maxY = minY + 500;
      const brute = sculptures.filter((ob) => {
        const r = 88 * (ob.scale3d ?? 1);
        return ob.wx + r >= minX && ob.wx - r <= maxX && ob.wy + r >= minY && ob.wy - r <= maxY;
      });
      const queried = grid3d.queryRect(minX, minY, maxX, maxY);
      assert.deepEqual(
        queried.map((ob) => ob.id),
        brute.map((ob) => ob.id),
      );
    }
  });

  it("reuses the two projected sculpture crowns without changing arch geometry", () => {
    let projectionCount = 0;
    const params = {
      sWx: -140, sWy: 18, sWz: -35, sCrownTopZ: 22, sScale3d: 1.2,
      tWx: 178, tWy: 194, tWz: 45, tCrownTopZ: 30, tScale3d: 0.9,
      projectPoint(x: number, y: number, z: number) {
        projectionCount++;
        return { x: x - y * 0.3, y: y * 0.8 - z };
      },
    };
    const state = { archLiftZ: 21, lateralShift: 14 };
    const bundle = { c1x: 5, c1y: 10, c1z: 20, c2x: 28, c2y: 30, c2z: 40, mix: 0.6 };
    const expected = project3DElevatedArchSpline(params, state, bundle);
    assert.equal(projectionCount, 4);
    const output = { ...expected, c1x: 0, c1y: 0, c2x: 0, c2y: 0, archLiftZ: 0, lateralShift: 0 };
    projectionCount = 0;
    assert.equal(project3DElevatedArchSpline(params, state, bundle, output), output);
    assert.equal(projectionCount, 2);
    assert.deepEqual(output, expected);
  });

  it("memoizes 3D arch routes and invalidates on endpoint, nearby obstacle, or layout changes", () => {
    const midOb = { id: "mid", wx: 350, wy: 200, wz: 0, scale3d: 1.0 };
    const farOb = { id: "far", wx: 2800, wy: 1900, wz: 0, scale3d: 1.0 };
    const params = {
      sourceId: "a",
      targetId: "b",
      sWx: 100,
      sWy: 200,
      sWz: 0,
      sScale3d: 1.0,
      tWx: 600,
      tWy: 200,
      tWz: 0,
      tScale3d: 1.0,
      algo: "dag_layered" as const,
      isCrossDoc: false,
      backboneWeight: 0.5,
      obstacles3d: [midOb, farOb],
    };

    const first = resolveElevatedArch3DMemoized(undefined, params);
    assert.deepEqual(first.target, solve3DElevatedArchTarget(params));
    assert.equal(first.settled, false);

    // Mid-flight damping is not settled yet
    const midFlight = resolveElevatedArch3DMemoized(first, {
      ...params,
      prevState: { archLiftZ: 20, lateralShift: 0 },
    });
    assert.equal(midFlight.settled, false);

    // Once prevState reaches target and re-solving returns the same target, route is settled
    const arrived = { ...params, prevState: { ...first.target } };
    const settled = resolveElevatedArch3DMemoized(first, arrived);
    assert.equal(settled.settled, true);
    assert.strictEqual(resolveElevatedArch3DMemoized(settled, arrived), settled);
    // Sub-0.5px jitter stays cached
    assert.strictEqual(
      resolveElevatedArch3DMemoized(settled, { ...arrived, sWy: 200.1 }),
      settled,
    );
    // Far obstacle moving outside window stays cached
    assert.strictEqual(
      resolveElevatedArch3DMemoized(settled, {
        ...arrived,
        obstacles3d: [midOb, { ...farOb, wy: 2400 }],
      }),
      settled,
    );

    // Changing endpoint, nearby obstacle, or layout invalidates signature and re-solves
    for (const changed of [
      { ...arrived, tWy: 320 },
      { ...arrived, obstacles3d: [{ ...midOb, wy: 240 }, farOb] },
      { ...arrived, algo: "radial_hub" as const },
    ]) {
      assert.notEqual(
        computeEdgeRouteSignature3D(changed),
        computeEdgeRouteSignature3D(arrived),
      );
      const next = resolveElevatedArch3DMemoized(settled, changed);
      assert.notStrictEqual(next, settled);
      assert.equal(next.settled, false);
    }
  });

  it("rechecks an empty corridor after a budgeted frame skipped a newly arrived obstacle", () => {
    const empty = {
      sourceId: "a", targetId: "b", sWx: 0, sWy: 0, sWz: 0, sScale3d: 1,
      tWx: 300, tWy: 0, tWz: 0, tScale3d: 1, algo: "dag_layered" as const,
      isCrossDoc: false, backboneWeight: 0.2, obstacles3d: [],
    };
    const initial = resolveElevatedArch3DMemoized(undefined, empty);
    const arrived = { ...empty, prevState: initial.target };
    const settled = resolveElevatedArch3DMemoized(initial, arrived);
    assert.ok(settled.settled);
    const pending = resolveElevatedArch3DMemoized(settled, arrived, true);
    assert.equal(pending.settled, false);
    assert.equal(pending.target, settled.target);
    const blocked = { ...arrived, obstacles3d: [{ id: "c", wx: 150, wy: 0, wz: 0, scale3d: 1 }] };
    const rerouted = resolveElevatedArch3DMemoized(pending, blocked);
    assert.deepEqual(rerouted.target, solve3DElevatedArchTarget(blocked));
    assert.ok(rerouted.target.archLiftZ > settled.target.archLiftZ);
    assert.ok(resolveElevatedArch3DMemoized(rerouted, { ...blocked, prevState: rerouted.target }).settled);
  });

  it("bounds obstacle checks to < E * 64 via spatial grid and defers unsettled edges past ROUTE_BUDGET_MS", () => {
    const nodeCount = 240;
    const edgeCount = 320;
    const nodes = [];
    for (let i = 0; i < nodeCount; i += 1) {
      const col = i % 16;
      const row = Math.floor(i / 16);
      nodes.push({
        node_id: `#n-${i}`,
        branch_id: "main",
        case_id: `c-${Math.floor(i / 40)}`,
        track: "core",
        layer: (i % 5) + 1,
        node_type: "fact",
        status: "active",
        mesh_shape: "cube",
        event_time: "2026-03-10",
        recorded_at: "2026-03-10",
        invalidated_at: null,
        content: `Node ${i}`,
        line_number: i + 1,
        pos_2d: { x: col * 320, y: row * 160, z: 0 },
        pos_2_5d: { x: col * 320, y: row * 160, z: 0 },
        pos_3d: { x: col * 320, y: row * 160, z: 0 },
      });
    }
    const edges = [];
    for (let e = 0; e < edgeCount; e += 1) {
      const src = e % (nodeCount - 1);
      const dst = Math.min(nodeCount - 1, src + 1 + (e % 4));
      edges.push({
        source_id: `#n-${src}`,
        target_id: `#n-${dst}`,
        branch_id: "main",
        relation_type: "causes",
        polarity: "+",
        weight: 1,
      });
    }
    const vaultFiles = Array.from({ length: 6 }, (_, c) => ({
      rel_path: `cases/c-${c}.md`,
      id: `c-${c}`,
      title: `Case ${c}`,
      kind: "case",
    }));
    const snap = {
      revisions: { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-route-test",
      projects: [{ project_id: "proj-route-test", name: "Route", mode: "decision_os", case_count: 6 }],
      active_dimension: "2d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c-0.md",
      active_file_content: "# C0",
      vault_files: vaultFiles,
      entity_names: [],
      overview: {
        total_cases: 6,
        active_nodes: nodeCount,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: edgeCount,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: nodeCount,
        edge_count: edgeCount,
        active_visible_nodes_at_scrubber: nodeCount,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges },
    };

    wb.edgeSplineControlCache2D.clear();
    wb.edgeSplineSolveCache2D.clear();
    setHeadlessTestSnapshot(snap as never, { viewMode: "2d" });
    wb.panX = 200;
    wb.panY = 120;
    wb.zoom = 0.25;

    const mockCtx = {
      canvas: { width: 1600, height: 1000 },
      save() {},
      restore() {},
      scale() {},
      translate() {},
      transform() {},
      setTransform() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      quadraticCurveTo() {},
      arcTo() {},
      arc() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText() {},
      setLineDash() {},
      measureText(txt: string) {
        return { width: txt.length * 7 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D;

    const frameTheme = stepFrameTheme("cosmos", 1 / 60);
    setRouteBudgetMsForTest(1000);
    resetEdgeRoutingObstacleCheckCount();
    render2DWorkflowScene(mockCtx, frameTheme, 1.0, null, 1600, 1000, null);
    const firstFrameChecks = getEdgeRoutingObstacleCheckCount();
    assert.ok(
      firstFrameChecks < edgeCount * 64,
      `expected spatial grid obstacle checks < ${edgeCount * 64}, got ${firstFrameChecks}`,
    );

    // Budget deferral test: setting budget to 0ms solves 1 non-highlighted unsettled edge per frame
    wb.edgeSplineControlCache2D.clear();
    wb.edgeSplineSolveCache2D.clear();
    setRouteBudgetMsForTest(0);
    render2DWorkflowScene(mockCtx, frameTheme, 1.02, null, 1600, 1000, null);
    const deferredCountAfterFrame1 = Array.from(wb.edgeSplineSolveCache2D.values()).filter(
      (m) => m.signature === "",
    ).length;
    assert.ok(
      deferredCountAfterFrame1 > 0,
      "expected edges past the 0ms budget to defer full obstacle solving",
    );

    render2DWorkflowScene(mockCtx, frameTheme, 1.04, null, 1600, 1000, null);
    const deferredCountAfterFrame2 = Array.from(wb.edgeSplineSolveCache2D.values()).filter(
      (m) => m.signature === "",
    ).length;
    assert.ok(
      deferredCountAfterFrame2 < deferredCountAfterFrame1,
      "expected deferred edges to make forward progress on subsequent frames",
    );

    setRouteBudgetMsForTest(null);
    setHeadlessTestSnapshot(null);
    resetSceneStaticCache();
  });
});

describe("SDF renderer cap removal, texture passes & sculpture LOD (T1.7, T1.8)", () => {
  it("grows instance buffer capacities by powers of two without hard caps", () => {
    assert.equal(nextPowerOfTwoCapacity(64, 12), 64);
    assert.equal(nextPowerOfTwoCapacity(64, 64), 64);
    assert.equal(nextPowerOfTwoCapacity(64, 65), 128);
    assert.equal(nextPowerOfTwoCapacity(256, 257), 512);
    assert.equal(nextPowerOfTwoCapacity(256, 3000), 4096);
    assert.equal(nextPowerOfTwoCapacity(256, 10000), 16384);
  });

  it("uses coarser background wires and tiny glyphs only in dense camera motion", () => {
    assert.equal(useDenseMotionLod(false, 10000, 20000), false);
    assert.equal(useDenseMotionLod(true, 999, 1999), false);
    assert.equal(useDenseMotionLod(true, 1000, 1500), true);
    assert.equal(useDenseMotionLod(true, 800, 2000), true);
    assert.equal(resolveEdgeSegmentTier(400, true), 8);
    assert.equal(resolveEdgeSegmentTier(400, false), 32);
    assert.equal(computeSculptureLodStepLimit(1, true).mode, "point");
    assert.equal(computeSculptureLodStepLimit(6.9, true, 0.08).mode, "glyph");
    assert.equal(computeSculptureLodStepLimit(6.9, true, 0.9).mode, "raymarch");
    assert.equal(computeSculptureLodStepLimit(6.9, false).mode, "raymarch");
    assert.equal(computeSculptureLodStepLimit(7, true).mode, "raymarch");
  });

  it("classifies sculpture screen radius into point, layer glyph, and scaled raymarch LOD tiers", () => {
    assert.deepEqual(computeSculptureLodStepLimit(0.8), { mode: "point", maxSteps: 0 });
    assert.deepEqual(computeSculptureLodStepLimit(1.49), { mode: "point", maxSteps: 0 });
    assert.deepEqual(computeSculptureLodStepLimit(1.5), { mode: "glyph", maxSteps: 0 });
    assert.deepEqual(computeSculptureLodStepLimit(3.99), { mode: "glyph", maxSteps: 0 });
    assert.deepEqual(computeSculptureLodStepLimit(4.0), { mode: "raymarch", maxSteps: 10 });
    assert.deepEqual(computeSculptureLodStepLimit(8.0), { mode: "raymarch", maxSteps: 18 });
    assert.deepEqual(computeSculptureLodStepLimit(22.0), { mode: "raymarch", maxSteps: 40 });
  });

  it("generates territory_field and ao_splat shaders and removes fixed-size scene uniform arrays", () => {
    const modules = [
      ...listSdfStyleModules("backdrop3d"),
      ...listSdfStyleModules("territory3d"),
      ...listSdfStyleModules("sculpture3d"),
    ];
    const shaders = buildSdfFragmentShaders(modules);
    assert.match(shaders.territoryField, /sdRoundBox2D/);
    assert.match(shaders.aoSplat, /v_shadowRadius/);
    assert.match(shaders.backdrop, /uniform sampler2D u_territoryFieldTex;/);
    assert.match(shaders.slab, /uniform sampler2D u_aoTex;/);
    assert.doesNotMatch(shaders.backdrop, /u_slabBounds\s*\[/);
    assert.doesNotMatch(shaders.backdrop, /u_nodePosType\s*\[/);
    assert.doesNotMatch(shaders.slab, /u_nodePosType\s*\[/);
    assert.doesNotMatch(shaders.slab, /u_nodeColorFocus\s*\[/);
    assert.match(shaders.node, /v_screenRadius < 1\.5/);
    assert.match(shaders.node, /flat in float v_glyphRadius;/);
    assert.match(shaders.node, /v_screenRadius < v_glyphRadius/);
    assert.match(shaders.node, /int maxSteps = clamp\(int\(v_screenRadius \* 2\.25\), 10, 40\);/);
    assert.match(shaders.node, /agxToneMap/);
    assert.match(shaders.node, /evalStudioEnv/);
    assert.match(shaders.node, /calcSoftShadow/);
    assert.match(shaders.node, /calcSurfaceCurvature/);
    assert.match(shaders.node, /pixelSizeWorld/);
    assert.match(shaders.aoSplat, /giFalloff/);
    assert.match(shaders.slab, /gradRoundBox2D/);
    assert.match(shaders.slab, /giPool/);
  });

  it("reuses pre-allocated GPU instance buffers via bufferSubData across consecutive flushes without reallocating", () => {
    let bufferDataCalls = 0;
    let bufferSubDataCalls = 0;
    const mockGl = createMockWebGL2Context();
    mockGl.bufferData = (() => {
      bufferDataCalls += 1;
    }) as typeof mockGl.bufferData;
    mockGl.bufferSubData = (() => {
      bufferSubDataCalls += 1;
    }) as typeof mockGl.bufferSubData;

    sharedCanvasCardPass2D.resetGlHandles();
    try {
      const flushParams = { viewportW: 1280, viewportH: 800, dpr: 2, panX: 0, panY: 0, zoom: 1 };
      // First flush initializes VAO + VBO (2 bufferData calls: static quad + initial dynamic instance capacity)
      sharedCanvasCardPass2D.enqueueBox({
        wx: 10,
        wy: 20,
        ww: 160,
        wh: 72,
        radius: 7.5,
        shadowBlur: 10,
        fillColor: "rgba(0, 0, 0, 0.32)",
      });
      sharedCanvasCardPass2D.flush(mockGl, flushParams);
      const afterInitBufferData = bufferDataCalls;
      assert.equal(bufferSubDataCalls, 1);

      // Subsequent flushes within capacity must upload strictly via bufferSubData without calling bufferData again
      for (let f = 0; f < 5; f++) {
        sharedCanvasCardPass2D.enqueueBox({
          wx: 10 + f * 20,
          wy: 20,
          ww: 160,
          wh: 72,
          radius: 7.5,
          fillColor: "#11151D",
          borderColor: "rgba(255, 255, 255, 0.12)",
          borderWidth: 1,
        });
        sharedCanvasCardPass2D.flush(mockGl, flushParams);
      }
      assert.equal(bufferDataCalls, afterInitBufferData);
      assert.equal(bufferSubDataCalls, 6);
    } finally {
      sharedCanvasCardPass2D.resetGlHandles();
    }
  });
});

function createMockWebGL2Context(): WebGL2RenderingContext {
  const mockgl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE5: 0x84c5,
    TEXTURE6: 0x84c6,
    RGBA32F: 0x8814,
    UNSIGNED_INT: 0x1405,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    RG16F: 0x822f,
    RG: 0x8227,
    HALF_FLOAT: 0x140b,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    R8: 0x8229,
    RED: 0x1903,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    MIN: 0x8007,
    MAX: 0x8008,
    FUNC_ADD: 0x8006,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLES: 0x0004,
    TRIANGLE_STRIP: 0x0005,
    getExtension: () => ({}),
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    getUniformLocation: () => ({}),
    createBuffer: () => ({}),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    createVertexArray: () => ({}),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribIPointer: () => {},
    vertexAttribDivisor: () => {},
    createTexture: () => ({}),
    deleteTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    enable: () => {},
    disable: () => {},
    blendEquation: () => {},
    blendFunc: () => {},
    useProgram: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    uniform3fv: () => {},
    activeTexture: () => {},
    drawArrays: () => {},
    drawArraysInstanced: () => {},
  };
  return mockgl as unknown as WebGL2RenderingContext;
}

describe("Single WebGL2 context, #ks-canvas-overlay & webglcontextlost fallback (T2.1)", () => {
  it("stays on Canvas2D through failed acquisition and restoration until the screen renderer is ready", () => {
    const mockGl = createMockWebGL2Context();
    let available = false;
    let attempts = 0;
    const main = {
      getContext: () => { attempts++; return available ? mockGl : null; },
    } as unknown as HTMLCanvasElement;
    const overlay = { getContext: () => ({}) } as unknown as HTMLCanvasElement;
    const previousMode = getCanvasRendererMode();
    setCanvasRendererMode("gl");
    const runtime = new CanvasGlRuntime(main, overlay);
    const restored: WebGL2RenderingContext[] = [];
    const unsubscribe = registerGlContextLifecycleListener({ onRestored: (gl) => restored.push(gl) });
    const g = globalThis as { document?: unknown };
    const previousDocument = g.document;
    let offscreenAttempts = 0;
    g.document = { createElement: () => { offscreenAttempts++; return main; } };
    try {
      assert.equal(runtime.getEffectiveMode(), "canvas2d");
      assert.equal(runtime.getGlContext(), null);
      assert.equal(attempts, 1, "pass queries must not retry initialization");
      available = true;
      runtime.syncCanvasDimensions(1280, 800);
      assert.equal(runtime.getGlContext(), mockGl);
      assert.equal(restored.length, 0);

      runtime.handleContextLost();
      sharedSdfStudioRenderer.prewarm();
      assert.equal(offscreenAttempts, 0);
      const createTexture = mockGl.createTexture;
      Object.assign(mockGl, { createTexture: () => null });
      runtime.handleContextRestored();
      assert.equal(runtime.getEffectiveMode(), "canvas2d");
      assert.equal(runtime.getGlContext(), null);
      assert.equal(sharedSdfStudioRenderer.prewarm(), false);
      assert.equal(offscreenAttempts, 0);
      assert.equal(restored.length, 0);

      mockGl.createTexture = createTexture;
      runtime.syncCanvasDimensions(1280, 800);
      runtime.syncCanvasDimensions(1280, 800);
      assert.equal(runtime.getGlContext(), mockGl);
      assert.equal(sharedSdfStudioRenderer.getActiveGlContext(), mockGl);
      assert.deepEqual(restored, [mockGl]);
    } finally {
      g.document = previousDocument;
      unsubscribe();
      runtime.setRequestedMode("canvas2d");
      setCanvasRendererMode(previousMode);
    }
  });

  it("runs §5.7 pass scheduler in canonical 3D and 2D pass order", () => {
    const executed3d = runScheduledCanvasPasses("3d", {
      node_captions: () => {},
      sculptures: () => {},
      caption_order: () => {},
      backdrop: () => {},
      edges: () => {},
      slabs: () => {},
    });
    assert.deepEqual(executed3d, [
      "backdrop",
      "slabs",
      "edges",
      "caption_order",
      "sculptures",
      "node_captions",
    ]);
    assert.deepEqual(CANVAS_PASS_ORDER_3D, [
      "territory_field",
      "backdrop",
      "ao_splat",
      "slabs",
      "territory_captions",
      "what_if_rings",
      "edges",
      "particles",
      "caption_order",
      "sculptures",
      "node_captions",
    ]);

    const executed2d = runScheduledCanvasPasses("2d", {
      cards2d: () => {},
      edges: () => {},
      territories2d: () => {},
      backdrop2d: () => {},
    });
    assert.deepEqual(executed2d, [
      "backdrop2d",
      "territories2d",
      "edges",
      "cards2d",
    ]);
    assert.deepEqual(CANVAS_PASS_ORDER_2D, [
      "backdrop2d",
      "territories2d",
      "edges",
      "particles",
      "cards2d",
    ]);
  });

  it("acquires WebGL2 on #bitemporal-graph-canvas without drawImage copies and falls back to canvas2d on webglcontextlost", () => {
    const mockGl = createMockWebGL2Context();
    let drawImageCalls = 0;
    const mock2d = {
      canvas: { width: 1280, height: 800 },
      save: () => {},
      restore: () => {},
      setTransform: () => {},
      clearRect: () => {},
      drawImage: () => {
        drawImageCalls++;
      },
    } as unknown as CanvasRenderingContext2D;

    const listeners = new Map<string, (ev: { preventDefault: () => void }) => void>();
    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: (type: string, cb: (ev: { preventDefault: () => void }) => void) => {
        listeners.set(type, cb);
      },
      getContext: (kind: string) => (kind === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;

    const overlayCanvas = {
      width: 1280,
      height: 800,
      getContext: (kind: string) => (kind === "2d" ? mock2d : null),
    } as unknown as HTMLCanvasElement;

    setCanvasRendererMode("gl");
    assert.equal(getCanvasRendererMode(), "gl");
    const runtime = new CanvasGlRuntime(mainCanvas, overlayCanvas, "gl");
    assert.equal(runtime.getEffectiveMode(), "gl");
    assert.equal(runtime.isGlActive(), true);
    assert.equal(sharedSdfStudioRenderer.isDirectScreenMode(), true);

    const frame = stepFrameTheme("obsidian-studio", 1 / 60);
    const rig = new KeystaveCameraRig3D({ yaw: -0.62, pitch: 0.58, lookAtX: 0, lookAtY: 0 });
    const sdfScene = {
      pixelWidth: 1280,
      pixelHeight: 800,
      dpr: 1,
      panX: 0,
      panY: 0,
      zoom: 1,
      ...sdfStyleInputs(frame),
      rig,
      animTick: 0,
      slabs: [
        { minX: -100, minY: -100, maxX: 100, maxY: 100, isPrinciple: false, focusAlpha: 1, isDimmed: false },
      ],
      nodes: [
        {
          wx: 0,
          wy: 0,
          wz: 0,
          archetypeCode: 0,
          statusRgb: [0.1, 0.8, 0.5] as [number, number, number],
          isFocused: false,
          isHovered: false,
          isStale: false,
          inSpotlight: false,
          animPhase: 0,
        },
      ],
    };

    assert.equal(sharedSdfStudioRenderer.renderBackdropPass(mock2d, sdfScene), true);
    assert.equal(sharedSdfStudioRenderer.renderSlabsPass(mock2d, sdfScene), true);
    assert.equal(sharedSdfStudioRenderer.renderNodesPass(mock2d, sdfScene), true);
    // Zero drawImage calls in direct screen WebGL2 mode!
    assert.equal(drawImageCalls, 0);
    assert.equal(runtime.renderBackdrop2DPass(1280, 800, 1, 0, 0, 1, frame), true);

    // Simulate webglcontextlost -> must preventDefault and fall back to canvas2d
    let prevented = false;
    listeners.get("webglcontextlost")?.({
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(runtime.isContextLost(), true);
    assert.equal(runtime.getEffectiveMode(), "canvas2d");
    assert.equal(runtime.isGlActive(), false);
    assert.equal(sharedSdfStudioRenderer.isDirectScreenMode(), false);

    // Simulate webglcontextrestored -> restores gl mode
    listeners.get("webglcontextrestored")?.({ preventDefault: () => {} });
    assert.equal(runtime.isContextLost(), false);
    assert.equal(runtime.getEffectiveMode(), "gl");
    assert.equal(sharedSdfStudioRenderer.isDirectScreenMode(), true);

    // Reset to default canvas2d mode for subsequent tests
    setCanvasRendererMode("canvas2d");
    runtime.setRequestedMode("canvas2d");
    assert.equal(sharedSdfStudioRenderer.isDirectScreenMode(), false);
    const rgb = batchColorRgb01("#ff0080");
    assert.equal(batchColorRgb01("#ff0080"), rgb);
    assert.deepEqual(rgb, parseCssColorToRgb01("#ff0080"));
    for (let i = 0; i < 1024; i++) batchColorRgb01("#" + i.toString(16).padStart(6, "0"));
    assert.notEqual(batchColorRgb01("#ff0080"), rgb);
    assert.deepEqual(parseCssColorToRgb01("#ff0080"), [1, 0, 128 / 255]);
  });
});

describe("Instanced edges, comet particles & chevrons (T2.2)", () => {
  it("bounds comet quads by core, halo and AA, independently of packed trail data and RGB", () => {
    assert.deepEqual(EDGE_SPRITE_VERTEX_SHADER.match(/\bstrokeW\s*=\s*[^;]+/g), ["strokeW = kind == 0 ? 0.0 : extra"]);
    assert.match(EDGE_SPRITE_VERTEX_SHADER, /quadExtent = max\(sizeWorld, haloR\) \+ strokeW \+ 2\.0 \//);
  });

  it("uploads wire endpoints by mapped slot and updates only changed texture rows", () => {
    const gl = createMockWebGL2Context();
    const texture = new WireEndpointTexture();
    const nodes: (WireEndpoint | undefined)[] = [];
    const node = { wx: 24.7, wy: -16.3, wz: -35.8, scale3d: 1.17, crownTopZ: 29, spotMix: 0.4 };
    nodes[0] = { ...node };
    nodes[1025] = node;
    nodes[2048] = { ...node };
    const allocations: Float32Array[] = [];
    const updates: number[][] = [];
    let unit = 0;
    gl.activeTexture = (value) => { unit = value; };
    gl.texImage2D = ((...args: unknown[]) => {
      assert.equal(unit, gl.TEXTURE6);
      assert.equal(args[2], gl.RGBA32F);
      allocations.push((args[8] as Float32Array).slice());
    }) as typeof gl.texImage2D;
    gl.texSubImage2D = ((...args: unknown[]) => {
      assert.equal(unit, gl.TEXTURE6);
      const offset = args[9] as number;
      const values = args[8] as Float32Array;
      updates.push([Number(args[3]), Number(args[5]), offset, values[offset + 7]]);
    }) as typeof gl.texSubImage2D;
    assert.ok(texture.bind(gl, nodes, false));
    assert.equal(unit, gl.TEXTURE0);
    assert.equal(allocations[0].length, 3 * 1024 * 4);
    assert.deepEqual(allocations[0].slice(1025 * 4, 1026 * 4), new Float32Array([
      node.wx, node.wy, node.wz + node.crownTopZ * node.scale3d, node.spotMix,
    ]));
    assert.ok(texture.bind(gl, nodes, false));
    assert.ok(texture.bind(gl, nodes, true));
    assert.equal(updates.length, 0);
    node.spotMix = 0.65;
    assert.ok(texture.bind(gl, nodes, false));
    assert.deepEqual(updates, [[1, 1, 4096, Math.fround(node.spotMix)]]);
    nodes[3072] = { ...node };
    assert.ok(texture.bind(gl, nodes, false));
    assert.equal(allocations.length, 2);
    assert.equal(allocations[1].length, 4 * 1024 * 4);
    assert.equal(allocations[1][1025 * 4 + 3], Math.fround(node.spotMix));
    assert.equal(unit, gl.TEXTURE0);
    assert.equal(texture.bind(gl, [], false), false);
    Object.assign(gl, { createTexture: () => null });
    assert.equal(new WireEndpointTexture().bind(gl, nodes, false), false);
  });

  it("retains steady wire slots only across matching frames, order, tier and context", () => {
    const gl = createMockWebGL2Context();
    const rig = new KeystaveCameraRig3D({ yaw: 0, pitch: 0.5, lookAtX: 0, lookAtY: 0 });
    const nodes = Array.from({ length: 4 }, (_, i) => ({
      wx: i * 50, wy: 32, wz: 25, scale3d: 1, crownTopZ: 22, spotMix: 1,
    }));
    const strips: GlCachedStrip[] = [0, 1, 2, 3].map((id) => {
      const data = new Float32Array(32);
      data[0] = nodes[id].wx;
      data[26] = -1;
      return {
        data, length: 80, widthScale: 1, smoothHighlight: 0,
        colors: { startHex: "#334455", midHex: "#334455", endHex: "#334455" },
        fadeProfile: {
          startAlpha: 1, midAlpha: 0.8, endAlpha: 1,
          sourceParticleWeight: 1, targetParticleWeight: 1,
          fadesTowardSource: false, fadesTowardTarget: false,
        },
        background: id ? {
          source: id, target: 0, sourceWeight: 0.3, targetWeight: 0.2,
          mode: -1,
        } : undefined,
      };
    });
    const uploads: { offset: number; values: Float32Array }[] = [];
    const draws: number[][] = [];
    let textureUpdates = 0;
    gl.texSubImage2D = () => { textureUpdates++; };
    gl.bufferSubData = ((_target: number, offset: number, data: Float32Array) => {
      uploads.push({ offset, values: data.slice() });
    }) as typeof gl.bufferSubData;
    gl.drawArraysInstanced = (mode, _first, count, instances) => {
      assert.equal(mode, gl.TRIANGLE_STRIP);
      draws.push([count, instances]);
    };
    let scene = {}, frame = 0, zoom = 1;
    const render = (ids: number[], useEndpoints = true) => {
      const reads: number[] = [];
      uploads.length = draws.length = 0;
      assert.ok(sharedCanvasEdgePass.renderEdges(gl, {
        mode: "3d", pixelWidth: 800, pixelHeight: 480, dpr: 1, panX: 0, panY: 0, zoom, animTick: 1,
        camera: {
          rig, minDepth: -90, depthSpan: 240, coreWidth: 1,
          endpoints: useEndpoints ? nodes : undefined,
          steady: { scene, frame: ++frame, order: new Uint32Array(ids) },
        },
        edges: { length: ids.length, read(i) { reads.push(i); return strips[ids[i]]; } },
      }));
      assert.equal(draws.reduce((sum, draw) => sum + draw[1], 0), ids.length);
      return reads;
    };
    sharedCanvasEdgePass.resetGlHandles();
    try {
      assert.deepEqual(render([1, 2, 3]), [0, 1, 2]);
      assert.equal(uploads[0].values[22], -2);
      assert.equal(uploads[0].values[23], 0);
      nodes[2].wz++;
      assert.deepEqual(render([1, 2, 3]), []);
      assert.equal(textureUpdates, 1);
      assert.equal(uploads.length, 0);
      assert.deepEqual(render([1, 3, 2]), [1, 2]);
      assert.equal(uploads[0].offset, 32 * Float32Array.BYTES_PER_ELEMENT);
      assert.equal(uploads[0].values[22], -4);
      assert.equal(uploads[0].values[32 + 22], -3);
      assert.deepEqual(render([1, 3]), []);
      assert.deepEqual(render([1, 3, 2]), [2]); // A removed tail cannot be reused.

      // Zero denotes an animated foreground wire. When its tier changes,
      // the two unchanged background ids move to different physical slots.
      assert.deepEqual(render([0, 3, 2]), [0]);
      strips[0].length = 200;
      assert.deepEqual(render([0, 3, 2]), [0, 1, 2]);
      assert.deepEqual(draws, [[18, 2], [34, 1]]);
      assert.deepEqual(render([0, 3, 2]), [0]);
      frame++;
      assert.deepEqual(render([0, 3, 2]), [0, 1, 2]);
      scene = {};
      assert.deepEqual(render([0, 3, 2]), [0, 1, 2]);
      zoom = 0.5;
      assert.deepEqual(render([0, 3, 2]), [0, 1, 2]);
      assert.deepEqual(render([0, 3, 2]), [0]);

      sharedCanvasEdgePass.resetGlHandles();
      assert.deepEqual(render([0, 3, 2]), [0, 1, 2]);
      assert.equal(uploads[0].values.length, 3 * 32);
      assert.deepEqual(render([0, 3, 2], false), [0, 1, 2]);
      // Losing the texture restores absolute geometry and the original dash period.
      const off = 32 - uploads[0].offset / Float32Array.BYTES_PER_ELEMENT;
      assert.equal(uploads[0].values[off], nodes[3].wx);
      assert.equal(uploads[0].values[off + 22], 0);
      assert.deepEqual(render([0, 3, 2]), [0, 1, 2]);
    } finally {
      sharedCanvasEdgePass.resetGlHandles();
    }
  });

  it("buckets edges into 8 / 16 / 32 segment tiers and matches CPU edgeParticlePhaseAt (PIT-26)", () => {
    assert.equal(resolveEdgeSegmentTier(45), 8);
    assert.equal(resolveEdgeSegmentTier(119.9), 8);
    assert.equal(resolveEdgeSegmentTier(120), 16);
    assert.equal(resolveEdgeSegmentTier(359.9), 16);
    assert.equal(resolveEdgeSegmentTier(360), 32);
    assert.equal(resolveEdgeSegmentTier(900), 32);

    for (const tick of [0, 0.42, 1.85, 12.7, 99.13]) {
      for (const offset of [0, 0.19, 0.57, 1.33]) {
        const cpuPhase = edgeParticlePhaseAt(tick, offset);
        const gpuPhase0 = evaluateGpuCometParticlePhase(tick, offset, 0);
        assert.ok(Math.abs(cpuPhase - gpuPhase0) < 1e-9);
        const gpuPhase1 = evaluateGpuCometParticlePhase(tick, offset, 1);
        const expected1 = (cpuPhase - 0.026 + 1.0) % 1.0;
        assert.ok(Math.abs(gpuPhase1 - expected1) < 1e-9);
      }
    }

    const extra = encodeCometSpriteExtra(2, 0.75, true);
    assert.equal(extra % 4, 2);
  });

  it("shares strip joints without changing any triangle, including the winding of alternate faces", () => {
    for (const segments of [8, 16, 32] as const) {
      const strip = buildStripVertices(segments);
      assert.equal(strip.length, 4 * (segments + 1));
      const vertex = (i: number) => [strip[2 * i], strip[2 * i + 1]];
      for (let i = 0; i < segments; i++) {
        const a = i / segments;
        const b = (i + 1) / segments;
        const j = i * 2;
        assert.deepEqual([vertex(j), vertex(j + 1), vertex(j + 2)], [[a, -1], [a, 1], [b, -1]]);
        assert.deepEqual([vertex(j + 2), vertex(j + 1), vertex(j + 3)], [[b, -1], [a, 1], [b, 1]]);
      }
    }
  });

  it("renders instanced Bezier strips, comet particles, chevrons, and fork rings via WebGL2", () => {
    const mockGl = createMockWebGL2Context();
    const draws: number[][] = [];
    const uploads: Float32Array[] = [];
    mockGl.drawArraysInstanced = (mode, start, count, instances) => {
      draws.push([mode, start, count, instances]);
    };
    mockGl.bufferSubData = ((_target: number, _offset: number, data: Float32Array) => {
      uploads.push(data.slice());
    }) as typeof mockGl.bufferSubData;
    const frame = {
      mode: "3d",
      pixelWidth: 1280,
      pixelHeight: 800,
      dpr: 1,
      panX: 0,
      panY: 0,
      zoom: 1,
      animTick: 2.5,
      edges: [
        {
          sx: 0,
          sy: 0,
          c1x: 20,
          c1y: -10,
          c2x: 60,
          c2y: -10,
          tx: 80,
          ty: 0,
          colors: { startHex: "#10B981", midHex: "#10B981", endHex: "#38BDF8" },
          fadeProfile: {
            startAlpha: 0.9,
            midAlpha: 0.85,
            endAlpha: 0.8,
            sourceParticleWeight: 1,
            targetParticleWeight: 1,
            fadesTowardSource: false,
            fadesTowardTarget: false,
          },
          coreWidth: 1.8,
          coreAlphaScale: 1.0,
          auraWidth: 4.2,
          auraAlpha: 0.24,
          ribbonWidth: 6.0,
          ribbonAlpha: 0.12,
          dashPeriod: 0,
          dashDuty: 0,
          dashPhase: 0,
          smoothHighlight: 0.85,
          smoothParticle: 0.9,
          edgeTemporalPresence: 1.0,
          allowParticles: true,
          particleStyle: "comet",
          phaseOffset: 0.19,
          showChevron: true,
          chevronLen: 5.0,
          chevronStrokeWidth: 1.4,
          showForkOriginRing: true,
          forkRingRadius: 5.8,
          show3dTerminals: true,
          terminalRadius: 2.2,
          relationMark: "cross",
          relationMarkSize: 3.6,
        },
        {
          sx: 0,
          sy: 0,
          c1x: 150,
          c1y: -60,
          c2x: 350,
          c2y: -60,
          tx: 500,
          ty: 0,
          colors: { startHex: "#F43F5E", midHex: "#F43F5E", endHex: "#F43F5E" },
          fadeProfile: {
            startAlpha: 0.7,
            midAlpha: 0.7,
            endAlpha: 0.7,
            sourceParticleWeight: 1,
            targetParticleWeight: 0.5,
            fadesTowardSource: false,
            fadesTowardTarget: true,
          },
          coreWidth: 1.5,
          coreAlphaScale: 1.0,
          auraWidth: 0,
          auraAlpha: 0,
          ribbonWidth: 0,
          ribbonAlpha: 0,
          dashPeriod: 10,
          dashDuty: 0.6,
          dashPhase: 12,
          smoothHighlight: 0.85, // activate the packet overlay above its 0.56 gate
          smoothParticle: 0.6,
          edgeTemporalPresence: 1.0,
          allowParticles: true,
          particleStyle: "packet",
          phaseOffset: 0.38,
          showChevron: false,
          chevronLen: 0,
          chevronStrokeWidth: 0,
          showForkOriginRing: false,
          forkRingRadius: 0,
          show3dTerminals: false,
          terminalRadius: 0,
          relationMark: "none",
          relationMarkSize: 0,
        },
      ],
    } satisfies Parameters<typeof sharedCanvasEdgePass.renderEdges>[1];
    assert.equal(sharedCanvasEdgePass.renderEdges(mockGl, frame), true);
    assert.deepEqual(draws.slice(0, 2), [
      [mockGl.TRIANGLE_STRIP, 0, 18, 1],
      [mockGl.TRIANGLE_STRIP, 0, 66, 2], // dashed wire plus its packet overlay
    ]);
    assert.equal(draws.length, 3); // one additional sprite batch

    // A streaming producer can overwrite its scratch object on the very next read.
    const expected = uploads.splice(0);
    const scratch = { ...frame.edges[0]! };
    assert.equal(sharedCanvasEdgePass.renderEdges(mockGl, {
      ...frame,
      edges: {
        length: frame.edges.length,
        read: (i) => Object.assign(scratch, frame.edges[i]!),
      },
    }), true);
    assert.deepEqual(uploads, expected);
    assert.deepEqual(draws.slice(3), draws.slice(0, 3));

    const world = createWorldArch3D();
    buildWorldArch3D({
      sWx: 12, sWy: 8, sWz: -36, sScale3d: 2, sCrownTopZ: 10,
      tWx: -30, tWy: 40, tWz: 70, tScale3d: 1, tCrownTopZ: 28,
    }, { archLiftZ: 15, lateralShift: 4 }, undefined, world);
    const rig = new KeystaveCameraRig3D({ yaw: 0, pitch: 0.5, lookAtX: 0, lookAtY: 0 });
    const camera = { rig, minDepth: -90, depthSpan: 240, coreWidth: 0.92, staticBatch: {} };
    const edge = { ...frame.edges[0]!, world, coarse: true, widthScale: 0.75 };
    let reads = 0;
    const stream = { length: 1, read: () => { reads++; return edge; } };
    const render = () => sharedCanvasEdgePass.renderEdges(mockGl, { ...frame, edges: stream, camera });
    uploads.length = 0;
    assert.ok(render());
    const strip = uploads[0]!;
    assert.equal(strip.length, 32);
    assert.deepEqual(Array.from(strip.slice(0, 8)), [12, 8, -16, -36, -30, 40, 98, 70]);
    assert.equal(strip[17], 0.75);
    assert.equal(strip[26], -2);
    assert.deepEqual(strip.slice(28), new Float32Array([world.c1z, world.c2x, world.c2y, world.c2z]));
    camera.rig = new KeystaveCameraRig3D({ yaw: 0.2, pitch: 0.6, lookAtX: 10, lookAtY: 10 });
    camera.minDepth = -108;
    assert.ok(render());
    assert.equal(reads, 1);
    assert.equal(uploads.length, 1);
    assert.deepEqual(draws.slice(-2), Array(2).fill([mockGl.TRIANGLE_STRIP, 0, 18, 1]));
    camera.staticBatch = {};
    assert.ok(render());
    sharedCanvasEdgePass.resetGlHandles();
    assert.ok(render());
    assert.equal(reads, 3);
    assert.equal(uploads.length, 3);

    // Replay an unbundled projection with updated style, then compare
    // the full stream against a fresh pack at the new zoom.
    const single = { ...edge, still: {} as GlStillStrip, coarse: false, tx: 800 };
    const pose = { ...camera, staticBatch: undefined };
    assert.ok(sharedCanvasEdgePass.renderEdges(mockGl, { ...frame, zoom: 0.10, camera: pose, edges: [single] }));
    const faded = { ...single, smoothHighlight: 0.23, widthScale: 0.38,
      fadeProfile: { ...single.fadeProfile, startAlpha: 0.12, midAlpha: 0.2, endAlpha: 0.3 } };
    const cached = single.still.cached!;
    assert.ok(cached);
    const replay = { ...cached, smoothHighlight: faded.smoothHighlight, widthScale: faded.widthScale,
      fadeProfile: faded.fadeProfile };
    assert.ok(sharedCanvasEdgePass.renderEdges(mockGl, {
      ...frame, zoom: 0.26, camera: pose, edges: { length: 1, read: () => replay },
    }));
    assert.ok(sharedCanvasEdgePass.renderEdges(mockGl, {
      ...frame, zoom: 0.26, camera: pose, edges: [{ ...faded, still: undefined }],
    }));
    assert.deepEqual(uploads.at(-1), uploads.at(-2));
    assert.deepEqual(draws.at(-1), draws.at(-2));
    assert.notDeepEqual(uploads.at(-1), uploads.at(-3));

    // A stable prefix keeps its GPU slots while every strip is drawn.
    const second = { ...replay, fadeProfile: { ...replay.fadeProfile } };
    const replayPair = () => sharedCanvasEdgePass.renderEdges(mockGl, {
      ...frame, zoom: 0.26, camera: pose, edges: { length: 2, read: i => i ? second : replay },
    });
    assert.ok(replayPair());
    const uploadCount = uploads.length;
    assert.ok(replayPair());
    assert.equal(uploads.length, uploadCount);
    assert.equal(draws.at(-1)![3], 2);
    second.fadeProfile.midAlpha = 0.56;
    assert.ok(replayPair());
    assert.equal(uploads.at(-1)!.length, 32);
    assert.equal(uploads.at(-1)![19], Math.fround(0.56));
    sharedCanvasEdgePass.resetGlHandles();
    assert.ok(replayPair());
    assert.equal(uploads.at(-1)!.length, 64);
    second.coarse = true;
    assert.ok(replayPair());
    assert.equal(draws.at(-2)![2], 18);
    assert.equal(draws.at(-1)![2], 34);
    sharedCanvasEdgePass.resetGlHandles();
  });
});

describe("RG8 Text Atlas shelf packing, LRU eviction & 48-block frame cap (T2.3)", () => {
  it("builds distinct keys across font size, maxWidth, maxLines, and zoom*dpr buckets", () => {
    assert.equal(resolveTextZoomBucket(0.4, 2), 1.0);
    assert.equal(resolveTextZoomBucket(0.65, 2), 1.5);
    assert.equal(resolveTextZoomBucket(0.9, 2), 2.0);
    assert.equal(resolveTextZoomBucket(1.0, 2), 2.0);
    assert.equal(resolveTextZoomBucket(1.3, 2), 3.0);
    assert.equal(resolveTextZoomBucket(1.8, 2), 4.0);
    for (const z of [0.4, 0.5, 0.65, 0.75, 0.9, 1.0, 1.3, 1.5, 1.8]) {
      assert.ok(resolveTextZoomBucket(z, 2) >= z * 2, `bucket must not upscale at zoom ${z}`);
    }

    const k1 = buildTextAtlasKey({
      text: "Hello Keystave",
      font: '600 11px "Inter"',
      maxWidth: 180,
      maxLines: 2,
      bucket: 1.0,
    });
    const kFontChanged = buildTextAtlasKey({
      text: "Hello Keystave",
      font: '600 12px "Inter"',
      maxWidth: 180,
      maxLines: 2,
      bucket: 1.0,
    });
    const kWidthChanged = buildTextAtlasKey({
      text: "Hello Keystave",
      font: '600 11px "Inter"',
      maxWidth: 200,
      maxLines: 2,
      bucket: 1.0,
    });
    const kBucketChanged = buildTextAtlasKey({
      text: "Hello Keystave",
      font: '600 11px "Inter"',
      maxWidth: 180,
      maxLines: 2,
      bucket: 2.0,
    });

    assert.notEqual(k1, kFontChanged);
    assert.notEqual(k1, kWidthChanged);
    assert.notEqual(k1, kBucketChanged);
  });

  it("defers single-line card measurement past the upload cap and still serves cached labels", () => {
    const atlas = new CanvasTextAtlas(256, 1);
    let measurements = 0;
    const ctx = {
      font: "",
      measureText(text: string) {
        measurements++;
        return { width: text.length * 6 };
      },
    } as unknown as CanvasRenderingContext2D;
    const request = {
      text: "Card", font: "11px sans-serif", fontSizePx: 11, maxWidth: 120, bucket: 1,
      allowFullWidthPlaceholder: true,
    };
    atlas.beginFrame();
    const first = atlas.getOrRasterizeBlock(null, ctx, request);
    assert.ok(first.entry);
    const count = measurements;
    const pending = { ...request, text: "Deferred" };
    const placeholder = atlas.getOrRasterizeBlock(null, ctx, pending);
    assert.equal(placeholder.isPlaceholder, true);
    assert.equal(placeholder.logicalW, request.maxWidth);
    assert.equal(atlas.getOrRasterizeBlock(null, ctx, request).entry, first.entry);
    assert.equal(measurements, count);
    atlas.beginFrame();
    const ready = atlas.getOrRasterizeBlock(null, ctx, pending);
    assert.ok(ready.entry && ready.logicalW < request.maxWidth);
    assert.ok(measurements > count);
    const exact = atlas.getOrRasterizeBlock(null, ctx, { ...request, text: "Pill", allowFullWidthPlaceholder: false });
    assert.ok(exact.isPlaceholder && exact.logicalW < request.maxWidth);
  });

  it("packs tiles into shelves, evicts the least-recently-used shelf when full, and caps new blocks at 48/frame", () => {
    const smallAtlas = new CanvasTextAtlas(128, MAX_NEW_TEXT_BLOCKS_PER_FRAME);
    const measureCtx = {
      font: "",
      measureText: (s: string) => ({ width: s.length * 6.5 }),
    } as unknown as CanvasRenderingContext2D;

    // Fill first shelf and second shelf in a 128x128 atlas
    smallAtlas.beginFrame();
    const s1 = smallAtlas.allocateSlot("k-shelf0-a", 50, 48, 50, 48);
    const s2 = smallAtlas.allocateSlot("k-shelf0-b", 50, 48, 50, 48);
    const s3 = smallAtlas.allocateSlot("k-shelf1-a", 50, 48, 50, 48);
    assert.ok(s1 && s2 && s3);
    assert.equal(s1.shelfIdx, 0);
    assert.equal(s2.shelfIdx, 0);
    assert.equal(s3.shelfIdx, 1);

    // Advance frame and touch shelf 0 so shelf 1 becomes the least-recently-used shelf
    smallAtlas.beginFrame();
    const hit0 = smallAtlas.getOrRasterizeBlock(null, measureCtx, {
      text: "k",
      font: "10px monospace",
      fontSizePx: 10,
      maxWidth: 100,
      bucket: 1,
    });
    assert.equal(hit0.isPlaceholder, false);

    // Touch k-shelf0-a explicitly by re-allocating on a fresh small atlas to test deterministic LRU shelf eviction
    const lruAtlas = new CanvasTextAtlas(100, 100);
    lruAtlas.beginFrame();
    const a0 = lruAtlas.allocateSlot("old-shelf-key", 80, 40, 80, 40);
    assert.ok(a0);
    assert.equal(a0.shelfIdx, 0);

    lruAtlas.beginFrame();
    const a1 = lruAtlas.allocateSlot("newer-shelf-key", 80, 40, 80, 40);
    assert.ok(a1);
    assert.equal(a1.shelfIdx, 1);

    // Atlas (100x100) cannot open a third 42px-tall shelf -> must evict shelf 0 ("old-shelf-key")
    lruAtlas.beginFrame();
    const a2 = lruAtlas.allocateSlot("evicting-key", 80, 40, 80, 40);
    assert.ok(a2);
    assert.equal(a2.shelfIdx, 0);
    assert.equal(lruAtlas.getEntryCount(), 2);

    // Verify 48 new blocks per frame cap & greyed placeholder fallback
    const cappedAtlas = new CanvasTextAtlas(4096, MAX_NEW_TEXT_BLOCKS_PER_FRAME);
    cappedAtlas.beginFrame();
    for (let i = 0; i < MAX_NEW_TEXT_BLOCKS_PER_FRAME; i++) {
      const res = cappedAtlas.getOrRasterizeBlock(null, measureCtx, {
        text: `Node title #${i}`,
        font: '600 11px "Inter"',
        fontSizePx: 11,
        maxWidth: 180,
        maxLines: 1,
        bucket: 1,
      });
      assert.equal(res.isPlaceholder, false);
      assert.ok(res.entry !== null);
    }
    assert.equal(cappedAtlas.getNewBlocksThisFrame(), MAX_NEW_TEXT_BLOCKS_PER_FRAME);

    // 49th distinct block in the same frame returns a placeholder without rasterizing
    const overflowRes = cappedAtlas.getOrRasterizeBlock(null, measureCtx, {
      text: "Node title #48 (overflow)",
      font: '600 11px "Inter"',
      fontSizePx: 11,
      maxWidth: 180,
      maxLines: 1,
      bucket: 1,
    });
    assert.equal(overflowRes.isPlaceholder, true);
    assert.equal(overflowRes.entry, null);

    // Next frame resets the budget and rasterizes the previously deferred block
    cappedAtlas.beginFrame();
    const nextFrameRes = cappedAtlas.getOrRasterizeBlock(null, measureCtx, {
      text: "Node title #48 (overflow)",
      font: '600 11px "Inter"',
      fontSizePx: 11,
      maxWidth: 180,
      maxLines: 1,
      bucket: 1,
    });
    assert.equal(nextFrameRes.isPlaceholder, false);
    assert.ok(nextFrameRes.entry !== null);

    // Enqueue both rasterized and placeholder blocks into sharedCanvasGlyphPass and flush
    const mockGl = createMockWebGL2Context();
    let glyphInstancedCount = 0;
    mockGl.drawArraysInstanced = ((_mode: number, _first: number, _count: number, primCount: number) => {
      glyphInstancedCount = primCount;
    }) as typeof mockGl.drawArraysInstanced;

    sharedCanvasGlyphPass.clearQueue();
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      wx: 10,
      wy: 20,
      lookup: nextFrameRes,
      primaryHex: "#FAF9F5",
      primaryAlpha: 1.0,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      wx: 10,
      wy: 40,
      lookup: overflowRes,
      primaryHex: "#71717A",
      primaryAlpha: 0.8,
    });
    assert.equal(sharedCanvasGlyphPass.getQueuedCount(), 2);
    assert.equal(
      sharedCanvasGlyphPass.flush(mockGl, {
        pixelWidth: 1280,
        pixelHeight: 800,
        dpr: 1,
        panX: 0,
        panY: 0,
        zoom: 1,
      }),
      true,
    );
    assert.equal(glyphInstancedCount, 2);
    sharedCanvasGlyphPass.resetGlHandles();
  });

  it("preserves RG8 anti-aliased glyph coverage via opaque black clear + lighter blend and texel-exact logical bounds", () => {
    const atlas = new CanvasTextAtlas(256, MAX_NEW_TEXT_BLOCKS_PER_FRAME);
    atlas.beginFrame();

    const uploadedChunks: Array<{ width: number; height: number; pixels: Uint8Array }> = [];
    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as {
      texSubImage2D: (
        target: number,
        level: number,
        xoff: number,
        yoff: number,
        w: number,
        h: number,
        format: number,
        type: number,
        pixels: Uint8Array,
      ) => void;
    }).texSubImage2D = (_target, _level, _x, _y, w, h, _fmt, _type, pixels) => {
      uploadedChunks.push({ width: w, height: h, pixels: new Uint8Array(pixels) });
    };

    const ops: string[] = [];
    const widthRef = { w: 64, h: 32 };
    let pixels = new Uint8ClampedArray(widthRef.w * widthRef.h * 4);
    const ensureSize = () => {
      const len = widthRef.w * widthRef.h * 4;
      if (pixels.length !== len) pixels = new Uint8ClampedArray(len);
    };

    const scratchCtx = {
      font: "",
      fillStyle: "",
      textBaseline: "alphabetic",
      globalCompositeOperation: "source-over",
      save() {},
      restore() {
        this.globalCompositeOperation = "source-over";
      },
      setTransform() {},
      scale() {},
      measureText: (s: string) => ({ width: s.length * 6.3 }),
      clearRect() {
        ops.push("clearRect");
        ensureSize();
        pixels.fill(0);
      },
      fillRect() {
        ops.push(`fillRect:${this.fillStyle}:${this.globalCompositeOperation}`);
        ensureSize();
        if (this.fillStyle === "#000000") {
          for (let p = 0; p < widthRef.w * widthRef.h; p++) {
            pixels[p * 4 + 0] = 0;
            pixels[p * 4 + 1] = 0;
            pixels[p * 4 + 2] = 0;
            pixels[p * 4 + 3] = 255;
          }
        }
      },
      fillText() {
        ops.push(`fillText:${this.fillStyle}:${this.globalCompositeOperation}`);
        ensureSize();
        if (this.globalCompositeOperation === "lighter" && this.fillStyle === "#FF0000") {
          // Simulate anti-aliased edge pixel (128 coverage) + solid core (255) on opaque black ground
          pixels[0] = 128;
          pixels[4] = 255;
        } else if (this.globalCompositeOperation === "lighter" && this.fillStyle === "#00FF00") {
          // Secondary text preserves R=128 at pixel 0 and adds G=96
          pixels[1] = 96;
        }
      },
      getImageData(_x: number, _y: number, w: number, h: number) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let row = 0; row < h; row++) {
          for (let col = 0; col < w; col++) {
            const dst = (row * w + col) * 4;
            const src = (row * widthRef.w + col) * 4;
            out[dst] = pixels[src] ?? 0;
            out[dst + 1] = pixels[src + 1] ?? 0;
            out[dst + 2] = pixels[src + 2] ?? 0;
            out[dst + 3] = pixels[src + 3] ?? 255;
          }
        }
        return { data: out };
      },
    };

    const g = globalThis as { OffscreenCanvas?: unknown; document?: unknown };
    const origOffscreen = g.OffscreenCanvas;
    const origDoc = g.document;
    g.OffscreenCanvas = undefined;
    g.document = {
      createElement: () => ({
        get width() {
          return widthRef.w;
        },
        set width(v: number) {
          widthRef.w = v;
        },
        get height() {
          return widthRef.h;
        },
        set height(v: number) {
          widthRef.h = v;
        },
        getContext: () => scratchCtx,
      }),
    };

    try {
      const bucket = resolveTextZoomBucket(1.3, 1);
      assert.equal(bucket, 1.5);
      const res = atlas.getOrRasterizeBlock(
        mockGl,
        scratchCtx as unknown as CanvasRenderingContext2D,
        {
          text: "#n1",
          secondaryText: "fact",
          font: '600 10.8px "JetBrains Mono"',
          secondaryFont: '500 9.8px "JetBrains Mono"',
          fontSizePx: 10.8,
          maxWidth: 160,
          maxLines: 1,
          bucket,
          secondaryOffsetX: 30,
          secondaryOffsetY: 10.8,
        },
      );
      assert.ok(res.entry);
      assert.equal(res.logicalW, res.entry.pixelW / bucket);
      assert.equal(res.logicalH, res.entry.pixelH / bucket);
      assert.ok(!ops.includes("clearRect"), "must clear opaque black, not transparent clearRect");
      assert.ok(ops.includes("fillRect:#000000:source-over"));
      assert.ok(ops.includes("fillText:#FF0000:lighter"));
      assert.ok(ops.includes("fillText:#00FF00:lighter"));
      assert.equal(uploadedChunks.length, 1);
      assert.equal(uploadedChunks[0]!.pixels[0], 128, "primary anti-aliased edge coverage preserved");
      assert.equal(uploadedChunks[0]!.pixels[1], 96, "secondary channel preserved without clobbering primary");
      assert.equal(uploadedChunks[0]!.pixels[2], 255, "core pixel coverage preserved");
    } finally {
      g.OffscreenCanvas = origOffscreen;
      if (origDoc === undefined) delete g.document;
      else g.document = origDoc;
    }
  });
});

describe("Instanced 2D cards and territories (T2.4)", () => {
  it("renders 2D territories and rest cards via WebGL2 instanced SDF boxes + glyphs while preserving hit boxes", () => {
    resetSceneStaticCache();
    resetLodAlphaState();
    const nodes = [];
    for (let i = 0; i < 12; i += 1) {
      nodes.push({
        node_id: `#n-${i}`,
        branch_id: "main",
        case_id: `c-${Math.floor(i / 6)}`,
        track: "core",
        layer: (i % 5) + 1,
        node_type: "fact",
        status: "active",
        mesh_shape: "cube",
        event_time: "2026-03-10",
        recorded_at: "2026-03-10",
        invalidated_at: null,
        content: `Node ${i} preview text`,
        line_number: i + 1,
        pos_2d: { x: (i % 4) * 260, y: Math.floor(i / 4) * 140, z: 0 },
        pos_2_5d: { x: (i % 4) * 260, y: Math.floor(i / 4) * 140, z: 0 },
        pos_3d: { x: (i % 4) * 260, y: Math.floor(i / 4) * 140, z: 0 },
      });
    }
    const snap = {
      revisions: { scene: 2, files: 2, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-t24-test",
      projects: [{ project_id: "proj-t24-test", name: "T24", mode: "decision_os", case_count: 2 }],
      active_dimension: "2d" as const,
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c-0.md",
      active_file_content: "# C0",
      vault_files: [
        { rel_path: "cases/c-0.md", id: "c-0", title: "Case 0", kind: "case" },
        { rel_path: "cases/c-1.md", id: "c-1", title: "Case 1", kind: "case" },
      ],
      entity_names: [],
      overview: {
        total_cases: 2,
        active_nodes: 12,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: 12,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 12,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges: [] },
    };
    setHeadlessTestSnapshot(snap as never, { viewMode: "2d" });
    wb.activeViewMode = "2d";
    wb.activeLayoutAlgo = "chronological";
    wb.panX = 200;
    wb.panY = 180;
    wb.zoom = 1.0;

    const makeMock2D = () => {
      let fills = 0;
      const ctx = {
        canvas: { width: 1280, height: 800 },
        save() {},
        restore() {},
        scale() {},
        translate() {},
        transform() {},
        setTransform() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        bezierCurveTo() {},
        quadraticCurveTo() {},
        arcTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        clip() {},
        fill() {
          fills++;
        },
        stroke() {},
        fillText() {},
        strokeText() {},
        measureText(t: string) {
          return { width: t.length * 6 };
        },
        setLineDash() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createRadialGradient() {
          return { addColorStop() {} };
        },
        getFills: () => fills,
      };
      return ctx as unknown as CanvasRenderingContext2D & { getFills: () => number };
    };

    const frame = stepFrameTheme("obsidian-studio", 0.016);
    const ctx2d = makeMock2D();
    setCanvasRendererMode("canvas2d");
    render2DWorkflowScene(ctx2d, frame, 1.0, null, 1280, 800, null);
    assert.ok(ctx2d.getFills() > 0);
    const expectedNodeHits = wb.renderedNodeHitBoxes.map((b) => ({
      node_id: b.node_id,
      wx: Math.round(b.wx),
      wy: Math.round(b.wy),
    }));
    const expectedTerrHits = wb.renderedTerritoryHitBoxes.map((t) => ({
      case_id: t.case_id,
      wx: Math.round(t.wx),
      wy: Math.round(t.wy),
    }));
    assert.ok(expectedNodeHits.length > 0);
    assert.ok(expectedTerrHits.length > 0);

    // Switch to WebGL2 mode and verify instanced passes execute and hit boxes match identically
    let instancedCalls = 0;
    let totalInstancedQuads = 0;
    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
    (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as { getError: () => number }).getError = () => 0;
    mockGl.drawArraysInstanced = ((
      _mode: number,
      _first: number,
      _count: number,
      primCount: number,
    ) => {
      instancedCalls++;
      totalInstancedQuads += primCount;
    }) as typeof mockGl.drawArraysInstanced;

    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: (type: string) => (type === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;
    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime(mainCanvas, null);
    try {
      const overlayCtx = makeMock2D();
      render2DWorkflowScene(overlayCtx, frame, 1.0, null, 1280, 800, null);
      assert.ok(instancedCalls >= 3, `expected >= 3 instanced draws, got ${instancedCalls}`);
      assert.ok(totalInstancedQuads >= 20, `expected >= 20 instanced quads, got ${totalInstancedQuads}`);
      // Overlay Canvas 2D should not draw any rounded rects for rest cards or territories in GL mode
      assert.equal(overlayCtx.getFills(), 0);

      const glNodeHits = wb.renderedNodeHitBoxes.map((b) => ({
        node_id: b.node_id,
        wx: Math.round(b.wx),
        wy: Math.round(b.wy),
      }));
      const glTerrHits = wb.renderedTerritoryHitBoxes.map((t) => ({
        case_id: t.case_id,
        wx: Math.round(t.wx),
        wy: Math.round(t.wy),
      }));
      assert.deepEqual(glNodeHits, expectedNodeHits);
      assert.deepEqual(glTerrHits, expectedTerrHits);
    } finally {
      runtime.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasTerritoryPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      sharedCanvasEdgePass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
    }
  });
});

describe("3D captions through the atlas (T2.5)", () => {
  it("renders 3D territory captions and node rest caption pills through the atlas while preserving PIT-19 affine hit boxes", () => {
    resetSceneStaticCache();
    resetLodAlphaState();
    const nodes = [];
    for (let i = 0; i < 8; i += 1) {
      nodes.push({
        node_id: `#n3d-${i}`,
        branch_id: "main",
        case_id: `c3d-${Math.floor(i / 4)}`,
        track: "core",
        layer: (i % 4) + 1,
        node_type: "fact",
        status: "active",
        mesh_shape: "cube",
        event_time: "2026-03-10",
        recorded_at: "2026-03-10",
        invalidated_at: null,
        content: `3D Node ${i} caption`,
        line_number: i + 1,
        pos_2d: { x: (i % 4) * 200, y: Math.floor(i / 4) * 200, z: 0 },
        pos_2_5d: { x: (i % 4) * 200, y: Math.floor(i / 4) * 200, z: 0 },
        pos_3d: { x: (i % 4) * 200, y: Math.floor(i / 4) * 200, z: 0 },
      });
    }
    const snap = {
      revisions: { scene: 3, files: 2, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-t25-test",
      projects: [{ project_id: "proj-t25-test", name: "T25", mode: "decision_os", case_count: 2 }],
      active_dimension: "3d" as const,
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c3d-0.md",
      active_file_content: "# C0",
      vault_files: [
        { rel_path: "cases/c3d-0.md", id: "c3d-0", title: "3D Case 0", kind: "case" },
        { rel_path: "cases/c3d-1.md", id: "c3d-1", title: "3D Case 1", kind: "case" },
      ],
      entity_names: [],
      overview: {
        total_cases: 2,
        active_nodes: 8,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: 8,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 8,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges: [] },
    };
    setHeadlessTestSnapshot(snap as never, { viewMode: "3d" });
    wb.activeViewMode = "3d";
    wb.activeLayoutAlgo = "chronological";
    wb.panX = 640;
    wb.panY = 400;
    wb.zoom = 1.0;

    const makeMock2D = () => {
      let fillTexts = 0;
      const ctx = {
        canvas: { width: 1280, height: 800 },
        save() {},
        restore() {},
        scale() {},
        translate() {},
        transform() {},
        setTransform() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        bezierCurveTo() {},
        quadraticCurveTo() {},
        arcTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        clip() {},
        fill() {},
        stroke() {},
        fillText() {
          fillTexts++;
        },
        strokeText() {},
        measureText(t: string) {
          return { width: t.length * 6 };
        },
        setLineDash() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        drawImage() {},
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createRadialGradient() {
          return { addColorStop() {} };
        },
        getFillTexts: () => fillTexts,
      };
      return ctx as unknown as CanvasRenderingContext2D & { getFillTexts: () => number };
    };

    const frame = stepFrameTheme("obsidian-studio", 0.016);
    setCanvasRendererMode("canvas2d");
    const refCtx2d = makeMock2D();
    render3DIsometricSandboxScene(refCtx2d, frame, 1.0, 1280, 800, null, null);
    assert.ok(refCtx2d.getFillTexts() > 0);
    const expectedNodeHits = wb.renderedNodeHitBoxes.map((b) => b.node_id);
    const expectedTerrHits = wb.renderedTerritoryHitBoxes.map((t) => ({
      case_id: t.case_id,
      headerOriginX: Math.round(t.headerOriginX ?? 0),
      headerOriginY: Math.round(t.headerOriginY ?? 0),
    }));
    assert.ok(expectedNodeHits.length > 0);
    assert.equal(expectedTerrHits.length, 2);

    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
    (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as { getError: () => number }).getError = () => 0;
    let instancedCalls = 0;
    mockGl.drawArraysInstanced = (() => {
      instancedCalls++;
    }) as typeof mockGl.drawArraysInstanced;

    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: (type: string) => (type === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;
    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime(mainCanvas, null);
    try {
      const overlayCtx = makeMock2D();
      render3DIsometricSandboxScene(overlayCtx, frame, 1.0, 1280, 800, null, null);
      // 1 unified affine `glyphPass` batch for territory captions and pills + 2 batches (`cardPass` + `glyphPass`) for node rest pills
      assert.ok(instancedCalls >= 3, `expected >= 3 instanced calls in 3D GL mode, got ${instancedCalls}`);
      // Overlay Canvas 2D should not call fillText for 3D territory captions or rest node caption pills
      assert.equal(overlayCtx.getFillTexts(), 0);
      assert.deepEqual(
        wb.renderedTerritoryHitBoxes.map((t) => ({
          case_id: t.case_id,
          headerOriginX: Math.round(t.headerOriginX ?? 0),
          headerOriginY: Math.round(t.headerOriginY ?? 0),
        })),
        expectedTerrHits,
      );
      for (const th of wb.renderedTerritoryHitBoxes) {
        assert.ok(Number.isFinite(th.headerOriginX));
        assert.ok(Number.isFinite(th.headerTx));
        assert.ok(Number.isFinite(th.headerBy));
      }
      assert.deepEqual(
        wb.renderedNodeHitBoxes.map((b) => b.node_id),
        expectedNodeHits,
      );
    } finally {
      runtime.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasTerritoryPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      sharedCanvasEdgePass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
    }
  });

  it("tilts 2.5D territory & swimlane hover pills in the exact slab affine basis (no axis-aligned AABB pop) and eases hover smoothly", () => {
    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
    (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as { getError: () => number }).getError = () => 0;
    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: (type: string) => (type === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;
    const measureCtx = {
      save() {},
      restore() {},
      measureText(t: string) {
        return { width: t.length * 7 };
      },
      font: "",
    } as unknown as CanvasRenderingContext2D;

    const frame = stepFrameTheme("studio", 0.016);
    const rig = new KeystaveCameraRig3D({
      yaw: -0.34,
      pitch: 0.56,
      lookAtX: 620,
      lookAtY: 320,
      orthoBlend: 0.42,
    });
    const layout = computeTerritoryCaptionLayout3D(
      measureCtx,
      900,
      460,
      1460,
      rig,
      "核心推演区",
      6,
    );
    assert.ok(Math.abs(layout.ty) > 0.05, "2.5D tilted slab should have non-zero X-axis slope");
    assert.ok(Math.abs(layout.bx) > 0.05, "2.5D tilted slab should have non-zero Y-axis shear");

    // Smooth hover ramp rises gradually over frames and decays cleanly back to 0 without leaking map entries
    wb.territoryHeaderHoverMixMap.clear();
    const m1 = stepTerritoryHeaderHoverMix("test::hover-ramp", true, 0.016);
    const m2 = stepTerritoryHeaderHoverMix("test::hover-ramp", true, 0.016);
    const m3 = stepTerritoryHeaderHoverMix("test::hover-ramp", true, 0.016);
    assert.ok(m1 > 0.1 && m1 < 0.5, `first frame hover mix should ease smoothly, got ${m1}`);
    assert.ok(m2 > m1 && m3 > m2 && m3 <= 1.0);
    let mOut = m3;
    for (let i = 0; i < 40; i++) {
      mOut = stepTerritoryHeaderHoverMix("test::hover-ramp", false, 0.016);
    }
    assert.equal(mOut, 0);
    assert.equal(wb.territoryHeaderHoverMixMap.has("test::hover-ramp"), false);

    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime(mainCanvas, null);
    try {
      sharedCanvasCardPass2D.clearQueue();
      sharedCanvasGlyphPass.clearQueue();
      wb.hoveredTerritoryHeaderId = "case-tilt";
      wb.lastFrameDt = 0.016;
      const info = {
        case_id: "case-tilt",
        rel_path: "cases/tilt.md",
        title: "核心推演区",
        kind: "case" as const,
        originX: 900,
        originY: 460,
        originZ: 0,
      };
      drawMinimalTerritoryCaption3D(
        measureCtx,
        frame,
        900,
        460,
        1460,
        rig,
        info,
        6,
        0.8,
        false,
        false,
        layout,
      );

      // Zero axis-aligned boxes enqueued into `sharedCanvasCardPass2D` for tilted 2.5D hover pills
      assert.equal(sharedCanvasCardPass2D.getQueuedCount(), 0);
      assert.equal(sharedCanvasGlyphPass.getQueuedCount(), 2);

      const pillInst = sharedCanvasGlyphPass.readQueuedInstance(0)!;
      const glyphInst = sharedCanvasGlyphPass.readQueuedInstance(1)!;
      assert.equal(pillInst.mode, 4.0, "hover pill must use mode 4.0 affine SDF rounded rect");
      assert.equal(glyphInst.mode, 0.0);

      const expectedAngleX = Math.atan2(layout.ty, layout.tx);
      const expectedAngleY = Math.atan2(layout.by, layout.bx);
      assert.ok(
        Math.abs(Math.atan2(pillInst.axisXy, pillInst.axisXx) - expectedAngleX) < 1e-5,
        "hover pill X-axis tilt must match slab caption basis",
      );
      assert.ok(
        Math.abs(Math.atan2(pillInst.axisYy, pillInst.axisYx) - expectedAngleY) < 1e-5,
        "hover pill Y-axis shear must match slab caption basis",
      );
      assert.ok(
        Math.abs(Math.atan2(glyphInst.axisXy, glyphInst.axisXx) - expectedAngleX) < 1e-5,
        "label X-axis tilt must match slab caption basis",
      );
      assert.ok(pillInst.fillAlpha > 0 && pillInst.borderAlpha > 0);

      // Swimlane hover pill also uses affine mode 4.0 in `sharedCanvasGlyphPass` (draws above deck, below text)
      sharedCanvasCardPass2D.clearQueue();
      sharedCanvasGlyphPass.clearQueue();
      const laneLayout = computeSwimlaneCaptionLayout3D(
        measureCtx,
        940,
        520,
        1340,
        rig,
        "counterfactual-lane",
        "#n-1 (2)",
      );
      const wiToken = getWhatIfBranchVisualToken("what-if/test-lane");
      drawMinimalSwimlaneCaption3D(
        measureCtx,
        laneLayout,
        wiToken,
        0.7,
        true,
        false,
        false,
        1.0,
        "whatif-lane-3d::case-tilt::what-if/test-lane",
      );
      assert.equal(sharedCanvasCardPass2D.getQueuedCount(), 0);
      assert.equal(sharedCanvasGlyphPass.getQueuedCount(), 2);
      assert.equal(sharedCanvasGlyphPass.readQueuedInstance(1)!.mode, 0.0);
      const lanePill = sharedCanvasGlyphPass.readQueuedInstance(0)!;
      assert.equal(lanePill.mode, 4.0);
      assert.ok(
        Math.abs(Math.atan2(lanePill.axisXy, lanePill.axisXx) - Math.atan2(laneLayout.ty, laneLayout.tx)) <
          1e-5,
      );
    } finally {
      wb.hoveredTerritoryHeaderId = null;
      wb.territoryHeaderHoverMixMap.clear();
      sharedCanvasCardPass2D.clearQueue();
      sharedCanvasGlyphPass.clearQueue();
      runtime.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
    }
  });

  it("keeps 2.5D slab titles upright during rear-view orbit (|yaw| > 90deg) and centers 3D volumetric crown plaques above clusters", () => {
    const measureCtx = {
      save() {},
      restore() {},
      measureText(t: string) {
        return { width: t.length * 7 };
      },
      font: "",
    } as unknown as CanvasRenderingContext2D;

    // 1) Rear-hemisphere 2.5D orbit (`|yaw| > PI/2`) flips 180deg in-plane so text reads left-to-right with 0.00px hit drift
    for (const rearYaw of [Math.PI, 2.45, -2.6] as const) {
      const rearRig = new KeystaveCameraRig3D({
        yaw: rearYaw,
        pitch: 0.65,
        lookAtX: 620,
        lookAtY: 320,
        orthoBlend: 0.42,
      });
      const rearTerr = computeTerritoryCaptionLayout3D(
        measureCtx,
        780,
        420,
        1340,
        rearRig,
        "背面视角区域",
        5,
      );
      assert.ok(rearTerr.tx > 0, `expected upright tx > 0 at yaw=${rearYaw}, got ${rearTerr.tx}`);
      assert.ok(
        rearTerr.tx * rearTerr.by - rearTerr.bx * rearTerr.ty > 0,
        "rear-view flip must remain right-handed (non-mirrored)",
      );
      const cx = rearTerr.originX + rearTerr.tx * (rearTerr.pillW * 0.4) + rearTerr.bx * 13;
      const cy = rearTerr.originY + rearTerr.ty * (rearTerr.pillW * 0.4) + rearTerr.by * 13;
      assert.equal(
        hitTestTerritoryHeaderBox(
          {
            isSelectable: true,
            wx: rearTerr.headerWx,
            wy: rearTerr.headerWy,
            ww: rearTerr.headerWw,
            wh: rearTerr.headerWh,
            headerOriginX: rearTerr.originX,
            headerOriginY: rearTerr.originY,
            headerTx: rearTerr.tx,
            headerTy: rearTerr.ty,
            headerBx: rearTerr.bx,
            headerBy: rearTerr.by,
            headerLocalMinX: rearTerr.localMinX,
            headerLocalMaxX: rearTerr.localMaxX,
            headerLocalMinY: rearTerr.localMinY,
            headerLocalMaxY: rearTerr.localMaxY,
          },
          cx,
          cy,
          "3d",
        ),
        true,
      );

      const rearLane = computeSwimlaneCaptionLayout3D(
        measureCtx,
        820,
        480,
        1220,
        rearRig,
        "rear-swimlane",
        "2",
      );
      assert.ok(rearLane.tx > 0);
      const lcx = rearLane.originX + rearLane.tx * (rearLane.pillW * 0.4) + rearLane.bx * 13;
      const lcy = rearLane.originY + rearLane.ty * (rearLane.pillW * 0.4) + rearLane.by * 13;
      assert.equal(
        hitTestSwimlaneHeaderBox(
          {
            isSelectable: true,
            wx: rearLane.headerWx,
            wy: rearLane.headerWy,
            ww: rearLane.headerWw,
            wh: rearLane.headerWh,
            headerOriginX: rearLane.originX,
            headerOriginY: rearLane.originY,
            headerTx: rearLane.tx,
            headerTy: rearLane.ty,
            headerBx: rearLane.bx,
            headerBy: rearLane.by,
            headerLocalMinX: rearLane.localMinX,
            headerLocalMaxX: rearLane.localMaxX,
            headerLocalMinY: rearLane.localMinY,
            headerLocalMaxY: rearLane.localMaxY,
          },
          lcx,
          lcy,
          "3d",
        ),
        true,
      );
    }

    // 2) Volumetric 3D stemless crown plaques include CASE / PRINCIPLE tier badges, center on cluster centroid, and clear cluster top
    for (const [yaw, pitch, kind] of [
      [-0.28, 0.48, "case"], // 3d_space_iso
      [0.18, 0.24, "principle"], // 3d_space_horizon
      [0.0, 0.92, "case"], // 3d_space_zenith
    ] as const) {
      const volRig = new KeystaveCameraRig3D({
        yaw,
        pitch,
        lookAtX: 620,
        lookAtY: 360,
        lookAtZ: 90,
        orthoBlend: 0.18,
        allowVolumetricPitch: true,
      });
      const anchorX = 920;
      const anchorY = 480;
      const baseZ = 220;
      const pCrown = volRig.projectPoint(anchorX, anchorY, baseZ);
      const clusterTopScreenY = pCrown.y - 45;
      const volLayout = computeTerritoryCaptionLayout3D(
        measureCtx,
        740,
        340,
        1100,
        volRig,
        "星团主脉络",
        9,
        {
          baseZ,
          billboard: true,
          volumetricMix: 1.0,
          kind,
          extraCountBadge: "+2",
          anchorX,
          anchorY,
          clusterTopScreenY,
        },
      );
      assert.equal(volLayout.volumetricMix, 1.0);
      assert.equal(volLayout.ty, 0);
      assert.equal(volLayout.bx, 0);
      assert.ok(volLayout.depthScale >= 0.80 && volLayout.depthScale <= 1.15);
      assert.equal(volLayout.tierBadgeLabel, kind === "principle" ? "PRINCIPLE" : "CASE");
      assert.ok(volLayout.tierBadgeW > 20, "volumetric crown plaque should measure compact tier badge");
      assert.equal(volLayout.badgeText, "9 +2");
      assert.ok(
        Math.abs(volLayout.plaqueCenterX - pCrown.x) < 1e-3,
        "plaque must center horizontally on 3D cluster centroid",
      );
      assert.ok(
        volLayout.plaqueBottomY <= clusterTopScreenY,
        `plaque bottom (${volLayout.plaqueBottomY}) must stay clear above cluster top (${clusterTopScreenY}) at pitch=${pitch}`,
      );

      const hitCenterX = volLayout.plaqueCenterX;
      const hitCenterY = volLayout.originY + volLayout.by * 13;
      const hitBox = {
        isSelectable: true,
        wx: volLayout.headerWx,
        wy: volLayout.headerWy,
        ww: volLayout.headerWw,
        wh: volLayout.headerWh,
        headerOriginX: volLayout.originX,
        headerOriginY: volLayout.originY,
        headerTx: volLayout.tx,
        headerTy: volLayout.ty,
        headerBx: volLayout.bx,
        headerBy: volLayout.by,
        headerLocalMinX: volLayout.localMinX,
        headerLocalMaxX: volLayout.localMaxX,
        headerLocalMinY: volLayout.localMinY,
        headerLocalMaxY: volLayout.localMaxY,
      };
      assert.equal(hitTestTerritoryHeaderBox(hitBox, hitCenterX, hitCenterY, "3d"), true);
      assert.equal(
        hitTestTerritoryHeaderBox({ ...hitBox, headerHidden: true }, hitCenterX, hitCenterY, "3d"),
        false,
        "hidden secondary volumetric titles must not intercept header pointer hits",
      );
    }

    // 3) Volumetric 3D rendering draws stemless frosted plaques with tier badges (zero mode 2.0 stems, zero cardPass2D)
    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
    (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as { getError: () => number }).getError = () => 0;
    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: (type: string) => (type === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;
    const frame = stepFrameTheme("cosmos", 0.016);
    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime(mainCanvas, null);
    try {
      sharedCanvasCardPass2D.clearQueue();
      sharedCanvasGlyphPass.clearQueue();
      const volRig = new KeystaveCameraRig3D({
        yaw: -0.28,
        pitch: 0.48,
        lookAtX: 620,
        lookAtY: 360,
        lookAtZ: 90,
        orthoBlend: 0.18,
        allowVolumetricPitch: true,
      });
      const volLayout = computeTerritoryCaptionLayout3D(
        measureCtx,
        740,
        340,
        1100,
        volRig,
        "星团主脉络",
        9,
        {
          baseZ: 220,
          billboard: true,
          volumetricMix: 1.0,
          kind: "principle",
          anchorX: 920,
          anchorY: 480,
          clusterTopScreenY: 160,
        },
      );
      wb.hoveredTerritoryHeaderId = null;
      drawMinimalTerritoryCaption3D(
        measureCtx,
        frame,
        740,
        340,
        1100,
        volRig,
        {
          case_id: "prin-vol",
          rel_path: "principles/vol.md",
          title: "星团主脉络",
          kind: "principle",
          originX: 740,
          originY: 340,
          originZ: 120,
        },
        9,
        0.5,
        false,
        false,
        volLayout,
      );
      // Stemless volumetric plaque enqueues: frosted plaque (4.0) + tier badge pill (4.0) + tier text (0.0) + title/count text (0.0)
      assert.equal(sharedCanvasCardPass2D.getQueuedCount(), 0);
      assert.equal(sharedCanvasGlyphPass.getQueuedCount(), 4);
      const plaqueInst = sharedCanvasGlyphPass.readQueuedInstance(0)!;
      assert.equal(plaqueInst.mode, 4.0);
      assert.ok(plaqueInst.fillAlpha > 0.4, "volumetric plaque should have translucent frosted fill at rest");
      assert.ok(plaqueInst.borderAlpha > 0.05, "volumetric plaque should have 1px hairline border at rest");
      assert.equal(sharedCanvasGlyphPass.readQueuedInstance(1)!.mode, 4.0);
      assert.equal(sharedCanvasGlyphPass.readQueuedInstance(2)!.mode, 0.0);
      assert.equal(sharedCanvasGlyphPass.readQueuedInstance(3)!.mode, 0.0);
    } finally {
      sharedCanvasCardPass2D.clearQueue();
      sharedCanvasGlyphPass.clearQueue();
      runtime.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
    }

    // 4) Far-distance decluttering & overlap aggregation suppresses secondary volumetric titles and reveals them smoothly on hover/zoom
    const overlapping = planVolumetricTerritoryCaptions3D(
      [
        {
          tid: "hero",
          title: "核心主脉",
          nodeCount: 14,
          depthScale: 1.08,
          centerDepth: -40,
          centerDist: 120,
          focusAlpha: 0.4,
          isActiveDoc: false,
          isDimmed: false,
          isPinned: false,
          headerWx: 100,
          headerWy: 100,
          headerWw: 160,
          headerWh: 28,
        },
        {
          tid: "behind",
          title: "后景次要簇",
          nodeCount: 3,
          depthScale: 0.86,
          centerDepth: 120,
          centerDist: 140,
          focusAlpha: 0.1,
          isActiveDoc: false,
          isDimmed: false,
          isPinned: false,
          headerWx: 130,
          headerWy: 106,
          headerWw: 140,
          headerWh: 28,
        },
      ],
      { zoom: 0.9 },
    );
    assert.equal(overlapping.get("hero")?.visible, true);
    assert.equal(overlapping.get("hero")?.absorbedCount, 1);
    assert.deepEqual(overlapping.get("hero")?.absorbedTitles, ["后景次要簇"]);
    assert.equal(overlapping.get("behind")?.visible, false);

    // Galaxy far zoom (`zoom = 0.25`) caps non-pinned secondary clusters to 4 hero landmarks while keeping pinned/active clusters visible
    const galaxyCandidates = Array.from({ length: 10 }, (_, idx) => ({
      tid: `cluster-${idx}`,
      title: `星团 ${idx}`,
      nodeCount: 12 - idx,
      depthScale: 1.06 - idx * 0.025,
      centerDepth: idx * 35,
      centerDist: idx * 90,
      focusAlpha: 0.1,
      isActiveDoc: false,
      isDimmed: false,
      isPinned: idx === 9, // hovering the smallest/farthest cluster must still reveal it
      headerWx: (idx % 5) * 420,
      headerWy: Math.floor(idx / 5) * 260,
      headerWw: 150,
      headerWh: 28,
    }));
    const galaxyPlan = planVolumetricTerritoryCaptions3D(galaxyCandidates, { zoom: 0.25 });
    const visibleSecondary = galaxyCandidates.filter(
      (c) => !c.isPinned && galaxyPlan.get(c.tid)?.visible,
    );
    assert.equal(visibleSecondary.length, 4, "far zoom should keep 4 hero landmarks");
    assert.equal(galaxyPlan.get("cluster-9")?.visible, true, "pinned/hovered cluster is never hidden");
    assert.equal(galaxyPlan.get("cluster-8")?.visible, false, "unhovered distant secondary cluster hides");

    // Smooth visibility mix snaps cleanly on first frame and eases on hover reveal
    wb.volumetricCaptionVisibilityMap.clear();
    assert.equal(stepVolumetricCaptionVisibilityMix("3d::vol-vis::cluster-8", false, 0.016), 0);
    const v1 = stepVolumetricCaptionVisibilityMix("3d::vol-vis::cluster-8", true, 0.016);
    const v2 = stepVolumetricCaptionVisibilityMix("3d::vol-vis::cluster-8", true, 0.016);
    assert.ok(v1 > 0.1 && v1 < 0.5 && v2 > v1 && v2 <= 1.0);
    wb.volumetricCaptionVisibilityMap.clear();

    // 5) Foreground occlusion avoidance: mild edge graze lifts plaque upward; heavy occlusion fades whole plaque; hover stays anchored
    const basePlaque = {
      tid: "case-back",
      x: 200,
      y: 120,
      w: 150,
      h: 26,
      plaqueDepth: 120,
      depthScale: 1.0,
      isHeaderInteractive: false,
      isClusterFocused: false,
    };
    // Deeper background sculpture (`depth >= plaqueDepth - 10`) and own-cluster sculpture never occlude
    const clearByDepth = resolveVolumetricCaptionOcclusion3D(basePlaque, [
      { x: 220, y: 118, w: 60, h: 40, depth: 180, territoryKey: "case-far", kind: "sculpture" },
      { x: 220, y: 118, w: 60, h: 40, depth: 40, territoryKey: "case-back", kind: "sculpture" },
    ]);
    assert.equal(clearByDepth.occluded, false);
    assert.equal(clearByDepth.liftWorldY, 0);

    // Mild bottom-edge graze by a closer foreground sculpture -> lifts upward cleanly without hiding
    const mildGraze = resolveVolumetricCaptionOcclusion3D(basePlaque, [
      { x: 230, y: 140, w: 50, h: 46, depth: 40, territoryKey: "case-front", kind: "sculpture" },
    ]);
    assert.equal(mildGraze.occluded, false);
    assert.ok(
      mildGraze.liftWorldY >= 9 && mildGraze.liftWorldY <= 20,
      `mild graze should lift plaque just above occluder, got ${mildGraze.liftWorldY}`,
    );

    // Heavy coverage by a closer foreground sculpture or expanded detail card -> whole plaque fades cleanly
    const heavySculpture = resolveVolumetricCaptionOcclusion3D(basePlaque, [
      { x: 205, y: 105, w: 120, h: 60, depth: 30, territoryKey: "case-front", kind: "sculpture" },
    ]);
    assert.equal(heavySculpture.occluded, true);
    assert.equal(heavySculpture.liftWorldY, 0);

    const detailCardCover = resolveVolumetricCaptionOcclusion3D(basePlaque, [
      { x: 180, y: 95, w: 288, h: 210, depth: 120, territoryKey: "case-back", kind: "detail_card" },
    ]);
    assert.equal(detailCardCover.occluded, true);

    // Interactive hovered/dragged plaque header stays visible and locked under the cursor
    const interactivePinned = resolveVolumetricCaptionOcclusion3D(
      { ...basePlaque, isHeaderInteractive: true },
      [{ x: 205, y: 105, w: 120, h: 60, depth: 30, territoryKey: "case-front", kind: "sculpture" }],
    );
    assert.equal(interactivePinned.occluded, false);
    assert.equal(interactivePinned.liftWorldY, 0);

    // Smooth lift easing & vertical layout shift keep draw and hit-test frames synced
    wb.volumetricCaptionLiftMap.clear();
    assert.equal(stepVolumetricCaptionLiftY("3d::vol-lift::case-back", 14, 0.016), 14);
    const l1 = stepVolumetricCaptionLiftY("3d::vol-lift::case-back", 0, 0.016);
    assert.ok(l1 > 0 && l1 < 14, `lift should decay smoothly back to 0, got ${l1}`);
    let lDone = l1;
    for (let i = 0; i < 40; i++) {
      lDone = stepVolumetricCaptionLiftY("3d::vol-lift::case-back", 0, 0.016);
    }
    assert.equal(lDone, 0);
    assert.equal(wb.volumetricCaptionLiftMap.has("3d::vol-lift::case-back"), false);

    const sampleVol = computeTerritoryCaptionLayout3D(
      measureCtx,
      740,
      340,
      1100,
      new KeystaveCameraRig3D({
        yaw: -0.28,
        pitch: 0.48,
        lookAtX: 620,
        lookAtY: 360,
        lookAtZ: 90,
        orthoBlend: 0.18,
        allowVolumetricPitch: true,
      }),
      "星团主脉络",
      5,
      { baseZ: 180, volumetricMix: 1.0, kind: "case", anchorX: 920, anchorY: 480 },
    );
    const liftedVol = offsetTerritoryCaptionLayoutY(sampleVol, -12);
    assert.equal(liftedVol.originY, sampleVol.originY - 12);
    assert.equal(liftedVol.headerWy, sampleVol.headerWy - 12);
    assert.equal(liftedVol.plaqueBottomY, sampleVol.plaqueBottomY - 12);
  });
});

describe("3D caption decorators (canvas-semantics §4)", () => {
  const RING_HEX = "#E4E4E7";
  const RING_RGB = "228, 228, 231";
  const BADGE_TEXT = "RISK 9";
  const DECORATED_ID = "#dec3d-1";

  const buildDecoratorSnapshot = () => {
    const nodes = [];
    for (let i = 0; i < 4; i += 1) {
      nodes.push({
        node_id: `#dec3d-${i}`,
        branch_id: "main",
        case_id: "cdec-0",
        track: "core",
        layer: (i % 4) + 1,
        node_type: "fact",
        status: "active",
        mesh_shape: "cube",
        event_time: "2026-03-10",
        recorded_at: "2026-03-10",
        invalidated_at: null,
        content: `Decorated node ${i}`,
        line_number: i + 1,
        pos_2d: { x: i * 200, y: 0, z: 0 },
        pos_2_5d: { x: i * 200, y: 0, z: 0 },
        pos_3d: { x: i * 200, y: 0, z: 0 },
      });
    }
    return {
      revisions: { scene: 7, files: 2, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-dec3d-test",
      projects: [{ project_id: "proj-dec3d-test", name: "Dec3D", mode: "decision_os", case_count: 1 }],
      active_dimension: "3d" as const,
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/cdec-0.md",
      active_file_content: "# Dec",
      vault_files: [{ rel_path: "cases/cdec-0.md", id: "cdec-0", title: "Decorated Case", kind: "case" }],
      entity_names: [],
      overview: {
        total_cases: 1,
        active_nodes: 4,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: 4,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 4,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges: [] },
    };
  };

  const makeRecordingCtx = () => {
    const texts: string[] = [];
    const strokes: string[] = [];
    const ctx = {
      canvas: { width: 1280, height: 800 },
      strokeStyle: "" as unknown,
      fillStyle: "" as unknown,
      font: "",
      lineWidth: 1,
      globalAlpha: 1,
      save() {},
      restore() {},
      scale() {},
      translate() {},
      transform() {},
      setTransform() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      quadraticCurveTo() {},
      arcTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {
        strokes.push(String(ctx.strokeStyle));
      },
      fillText(t: string) {
        texts.push(t);
      },
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 6 };
      },
      setLineDash() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, strokes };
  };

  it("validates the decorator cache once per pass and draws the ring and badge on the caption pill in both renderer modes", () => {
    resetSceneStaticCache();
    resetLodAlphaState();
    setHeadlessTestSnapshot(buildDecoratorSnapshot() as never, { viewMode: "3d" });
    wb.activeViewMode = "3d";
    wb.activeLayoutAlgo = "chronological";
    wb.panX = 640;
    wb.panY = 400;
    wb.zoom = 1.0;

    // The host caches one result array per node until the snapshot changes; mirror that here.
    const decoratedResults = [{ colorHex: RING_HEX, ring: { colorHex: RING_HEX }, badgeText: BADGE_TEXT }];
    const noResults: never[] = [];
    let decorate = true;
    let resolverPasses = 0;
    let lookups = 0;
    const previousHost = wb.pluginHost;
    wb.pluginHost = {
      slots: { map: () => new Map() },
      evaluateNodeDecorators: () => [],
      evaluateCardActionChips: () => [],
      evaluateLayoutOffsets: () => null,
      createNodeDecoratorResolver: () => {
        resolverPasses += 1;
        return (node: { node_id: string }) => {
          lookups += 1;
          return decorate && node.node_id === DECORATED_ID ? decoratedResults : noResults;
        };
      },
    } as unknown as typeof wb.pluginHost;

    const frame = stepFrameTheme("obsidian-studio", 0.016);
    const originalEnqueueBox = sharedCanvasCardPass2D.enqueueBox;
    const originalEnqueueGlyph = sharedCanvasGlyphPass.enqueueAxisAlignedGlyph;
    let runtime: ReturnType<typeof initCanvasGlRuntime> | null = null;
    try {
      // Canvas 2D: no WebGL2 in tests, so 3D nodes draw as fallback meshes with their captions
      setCanvasRendererMode("canvas2d");
      const cpu = makeRecordingCtx();
      render3DIsometricSandboxScene(cpu.ctx, frame, 1.0, 1280, 800, null, null);
      render3DIsometricSandboxScene(cpu.ctx, frame, 1.0, 1280, 800, null, null);
      assert.equal(resolverPasses, 2, "one decorator resolver per 3D pass (PIT-27)");
      assert.ok(lookups >= 8, "every visible full-tier caption looks up its decorators");
      assert.equal(
        cpu.texts.filter((t) => t === BADGE_TEXT).length,
        2,
        "the decorated node's caption carries its badge once per frame",
      );
      assert.ok(
        cpu.strokes.some((s) => s.includes(RING_RGB)),
        "the decorator ring becomes the caption pill border",
      );

      // Far zoom: captions below the full tier draw no badge and look up nothing
      resetLodAlphaState();
      wb.zoom = 0.3;
      lookups = 0;
      const far = makeRecordingCtx();
      render3DIsometricSandboxScene(far.ctx, frame, 1.0, 1280, 800, null, null);
      assert.equal(lookups, 0, "no decorator lookups below the full caption tier");
      assert.ok(!far.texts.includes(BADGE_TEXT));
      wb.zoom = 1.0;
      resetLodAlphaState();

      // WebGL2: the ring and badge go through the instanced box and glyph passes
      const boxes: Array<{ borderColor?: string; fillColor?: string }> = [];
      let glyphs = 0;
      sharedCanvasCardPass2D.enqueueBox = (params) => {
        boxes.push({ borderColor: params.borderColor, fillColor: params.fillColor });
        return originalEnqueueBox.call(sharedCanvasCardPass2D, params);
      };
      sharedCanvasGlyphPass.enqueueAxisAlignedGlyph = (params) => {
        glyphs += 1;
        return originalEnqueueGlyph.call(sharedCanvasGlyphPass, params);
      };
      const mockGl = createMockWebGL2Context();
      (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
      (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
      (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
      (mockGl as unknown as { getError: () => number }).getError = () => 0;
      const mainCanvas = {
        width: 1280,
        height: 800,
        addEventListener: () => {},
        removeEventListener: () => {},
        getContext: (type: string) => (type === "webgl2" ? mockGl : null),
      } as unknown as HTMLCanvasElement;
      setCanvasRendererMode("gl");
      runtime = initCanvasGlRuntime(mainCanvas, null);

      decorate = false;
      render3DIsometricSandboxScene(makeRecordingCtx().ctx, frame, 1.0, 1280, 800, null, null);
      const plainGlyphs = glyphs;
      assert.ok(!boxes.some((b) => b.borderColor?.includes(RING_RGB)));

      decorate = true;
      boxes.length = 0;
      glyphs = 0;
      const glOverlay = makeRecordingCtx();
      render3DIsometricSandboxScene(glOverlay.ctx, frame, 1.0, 1280, 800, null, null);
      assert.ok(
        boxes.some((b) => b.borderColor?.includes(RING_RGB)),
        "the GL caption pill takes the decorator ring as its border",
      );
      assert.ok(
        boxes.some((b) => b.fillColor?.includes(RING_RGB) && !b.borderColor),
        "the GL badge is a filled box in the decorator color",
      );
      assert.equal(glyphs, plainGlyphs + 1, "the badge adds exactly one glyph block");
      assert.ok(!glOverlay.texts.includes(BADGE_TEXT), "GL captions never fall back to fillText");
    } finally {
      sharedCanvasCardPass2D.enqueueBox = originalEnqueueBox;
      sharedCanvasGlyphPass.enqueueAxisAlignedGlyph = originalEnqueueGlyph;
      runtime?.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasTerritoryPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      sharedCanvasEdgePass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
      wb.pluginHost = previousHost;
      wb.zoom = 1.0;
    }
  });
});

describe("Morph and theme transitions through FBOs (T2.7)", () => {
  it("keeps the single GL overlay in the same dissolve order as the two scene FBOs", () => {
    assert.deepEqual(resolveTransitionOverlayLayers(0.35, true), {
      fromAlpha: 0.65,
      toAlpha: 0.35,
      clearFrom: true,
      clearTo: false,
    });
    assert.deepEqual(resolveTransitionOverlayLayers(-1, true), {
      fromAlpha: 1,
      toAlpha: 0,
      clearFrom: true,
      clearTo: false,
    });
    assert.deepEqual(resolveTransitionOverlayLayers(2, true), {
      fromAlpha: 0,
      toAlpha: 1,
      clearFrom: true,
      clearTo: false,
    });
    // Canvas2D transition compositing owns a temporary destination canvas and applies alpha
    // when it draws that image. Its callbacks keep their normal opaque backdrop semantics.
    assert.deepEqual(resolveTransitionOverlayLayers(0.35, false), {
      fromAlpha: 1,
      toAlpha: 1,
      clearFrom: true,
      clearTo: true,
    });
  });

  it("renders 2D <-> 3D morphs and theme cross-dissolves into two WebGL2 FBOs and composites without offscreenTransitionCanvas", () => {
    const nodes = [];
    for (let i = 0; i < 6; i += 1) {
      nodes.push({
        node_id: `#nt-${i}`,
        branch_id: "main",
        case_id: "c-0",
        track: "core",
        layer: (i % 3) + 1,
        node_type: "fact",
        status: "active",
        mesh_shape: "cube",
        event_time: "2026-03-10",
        recorded_at: "2026-03-10",
        invalidated_at: null,
        content: `Transition Node ${i}`,
        line_number: i + 1,
        pos_2d: { x: (i % 3) * 260, y: Math.floor(i / 3) * 140, z: 0 },
        pos_2_5d: { x: (i % 3) * 260, y: Math.floor(i / 3) * 140, z: 0 },
        pos_3d: { x: (i % 3) * 260, y: Math.floor(i / 3) * 140, z: 0 },
      });
    }
    const snap = {
      revisions: { scene: 4, files: 2, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-t27-test",
      projects: [{ project_id: "proj-t27-test", name: "T27", mode: "decision_os", case_count: 1 }],
      active_dimension: "3d" as const,
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c-0.md",
      active_file_content: "# C0",
      vault_files: [{ rel_path: "cases/c-0.md", id: "c-0", title: "Case 0", kind: "case" }],
      entity_names: [],
      overview: {
        total_cases: 1,
        active_nodes: 6,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: 6,
        edge_count: 0,
        active_visible_nodes_at_scrubber: 6,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges: [] },
    };
    setHeadlessTestSnapshot(snap as never, { viewMode: "3d" });

    const fboBindings: Array<unknown> = [];
    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { TEXTURE1: number }).TEXTURE1 = 0x84c1;
    (mockGl as unknown as { TRIANGLE_STRIP: number }).TRIANGLE_STRIP = 0x0005;
    (mockGl as unknown as { DEPTH_TEST: number }).DEPTH_TEST = 0x0b71;
    (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
    (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as { getError: () => number }).getError = () => 0;
    let nextFboId = 1;
    mockGl.createFramebuffer = (() => ({ fboId: nextFboId++ })) as typeof mockGl.createFramebuffer;
    mockGl.bindFramebuffer = ((_target: number, fbo: WebGLFramebuffer | null) => {
      fboBindings.push(fbo);
    }) as typeof mockGl.bindFramebuffer;

    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: (type: string) => (type === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;
    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime(mainCanvas, null);
    sharedCanvasTransitionPass.resetDiagnostics();
    sharedCanvasTransitionPass.resetGlHandles();

    const makeOverlayCtx = () => {
      let drawImageCalls = 0;
      const ctx = {
        canvas: { width: 1280, height: 800 },
        save() {},
        restore() {},
        scale() {},
        translate() {},
        rotate() {},
        transform() {},
        setTransform() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        bezierCurveTo() {},
        quadraticCurveTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        clip() {},
        fill() {},
        stroke() {},
        fillText() {},
        strokeText() {},
        measureText(t: string) {
          return { width: t.length * 6 };
        },
        setLineDash() {},
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createRadialGradient() {
          return { addColorStop() {} };
        },
        drawImage() {
          drawImageCalls++;
        },
        getDrawImageCalls: () => drawImageCalls,
      };
      return ctx as unknown as CanvasRenderingContext2D & { getDrawImageCalls: () => number };
    };

    try {
      const overlayCtx = makeOverlayCtx();
      const settledFrame = stepFrameTheme("obsidian-studio", 0.016);
      assert.equal(isThemeCrossDissolveActive(settledFrame), false);

      // 1. 2D <-> 3D morph cross-dissolve through FBO 0 and FBO 1
      sharedCanvasTransitionPass.renderCrossDissolveTransition({
        ctx: overlayCtx,
        pixelWidth: 1280,
        pixelHeight: 800,
        alpha: 0.45,
        renderFrom: (targetCtx) => {
          render2DWorkflowScene(targetCtx, settledFrame, 1.0, null, 1280, 800, null);
        },
        renderTo: (targetCtx) => {
          render3DIsometricSandboxScene(targetCtx, settledFrame, 1.0, 1280, 800, null, null);
        },
      });

      const diagMorph = sharedCanvasTransitionPass.getDiagnostics();
      assert.equal(diagMorph.fboPassCount, 2, "must render both outgoing 2D and incoming 3D scenes into FBOs");
      assert.equal(diagMorph.compositeCount, 1, "must composite both FBOs once in GL");
      assert.equal(diagMorph.fallback2dCount, 0, "must not use 2D fallback canvas when GL is active");
      assert.equal(overlayCtx.getDrawImageCalls(), 0, "must never call ctx.drawImage in GL transition pass");
      assert.equal(sharedSdfStudioRenderer.getTargetFramebuffer(), null, "target FBO must restore to null after composite");

      // 2. Theme cross-dissolve detection and FBO compositing
      const secondThemeId = listCanvasThemes()[1]?.id ?? "ivory-archive";
      wb.themeTransitionFrom = "obsidian-studio";
      wb.themeTransitionMix = 0.0;
      const dissolvingTheme = stepFrameTheme(secondThemeId, 0.05);
      assert.equal(isThemeCrossDissolveActive(dissolvingTheme), true);

      sharedCanvasTransitionPass.renderCrossDissolveTransition({
        ctx: overlayCtx,
        pixelWidth: 1280,
        pixelHeight: 800,
        alpha: dissolvingTheme.mix,
        renderFrom: (targetCtx) => {
          render2DWorkflowScene(targetCtx, settledFrame, 1.1, null, 1280, 800, null);
        },
        renderTo: (targetCtx) => {
          render2DWorkflowScene(targetCtx, dissolvingTheme, 1.1, null, 1280, 800, null);
        },
      });

      const diagTheme = sharedCanvasTransitionPass.getDiagnostics();
      assert.equal(diagTheme.fboPassCount, 4);
      assert.equal(diagTheme.compositeCount, 2);
      assert.equal(diagTheme.fallback2dCount, 0);
      assert.ok(fboBindings.some((b) => b !== null), "must bind non-null scene FBOs during transitions");
    } finally {
      wb.themeTransitionMix = 1.0;
      stepFrameTheme("obsidian-studio", 1.0);
      sharedCanvasTransitionPass.resetDiagnostics();
      sharedCanvasTransitionPass.resetGlHandles();
      runtime.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasTerritoryPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      sharedCanvasEdgePass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
    }
  });
});

describe("Slimmer host snapshots (T2.8)", () => {
  it("passes knownRevisions to dispatch_ipc and patches wb.SNAP in place when snapshot_omitted is true", async () => {
    const rev1 = { scene: 7, files: 3, mutations: 2, config: 1, tray: 1 };
    const sceneRef = { nodes: [{ id: "#f-101", content: "Existing node" }], edges: [] };
    setHeadlessTestSnapshot({
      revisions: rev1,
      active_project_id: "proj-1",
      active_dimension: "2d",
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c1.md",
      active_file_content: "# Title",
      vault_files: [],
      scene: sceneRef,
    } as never);
    wb.lastSyncedRevisions = { ...rev1 };

    const g = globalThis as Record<string, unknown>;
    const prevWindow = g.window;
    const invokeCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    g.window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args?: Record<string, unknown>) => {
          invokeCalls.push({ cmd, args });
          if (args?.command === "agent_tool_call") {
            return {
              snapshot_omitted: true,
              revisions: rev1,
              result: { recalled_nodes: 4 },
            };
          }
          if (args?.command === "set_scrubber_timestamp") {
            return {
              snapshot_omitted: true,
              revisions: rev1,
              scrubber_timestamp: "2026-04-01",
              highlighted_entity: "Atlas",
            };
          }
          return wb.SNAP;
        },
      },
    };

    try {
      const toolOut = await callIpcResult("agent_tool_call", {
        tool: "keystave_recall",
        arguments: { query: "Atlas" },
        project_id: "proj-1",
        project_root: "/test",
      });
      assert.equal(invokeCalls.length, 1);
      assert.deepEqual(invokeCalls[0].args?.knownRevisions, rev1);
      assert.deepEqual(toolOut.result, { recalled_nodes: 4 });
      assert.equal(toolOut.snapshot.scene, sceneRef, "scene reference must remain untouched");

      const scrubOut = await callIpcResult("set_scrubber_timestamp", {
        timestamp: "2026-04-01",
      });
      assert.equal(invokeCalls.length, 2);
      assert.deepEqual(invokeCalls[1].args?.knownRevisions, rev1);
      assert.equal(scrubOut.snapshot.scrubber_timestamp, "2026-04-01");
      assert.equal(scrubOut.snapshot.highlighted_entity, "Atlas");
      assert.equal(scrubOut.snapshot.scene, sceneRef, "scene reference must remain untouched");
    } finally {
      if (prevWindow === undefined) {
        delete g.window;
      } else {
        g.window = prevWindow;
      }
      setHeadlessTestSnapshot(null);
    }
  });

  it("sends knownRevisions on snapshot_state and hydrates scene_omitted / files_omitted deltas", async () => {
    const rev1 = { scene: 4, files: 2, mutations: 1, config: 1, tray: 1 };
    const rev2 = { scene: 4, files: 2, mutations: 1, config: 2, tray: 1 };
    const rev3 = { scene: 4, files: 3, mutations: 2, config: 2, tray: 1 };
    const sceneRef = { nodes: [{ id: "#f-101", content: "Existing node" }], edges: [] };
    const vaultFilesRef = [
      { rel_path: "cases/c1.md", id: "c1", title: "Case 1", kind: "case" },
    ];
    const sourceDirsRef = ["notes"];
    setHeadlessTestSnapshot({
      revisions: rev1,
      active_project_id: "proj-1",
      active_dimension: "2d",
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c1.md",
      active_file_content: "# Initial Content",
      vault_files: vaultFilesRef,
      source_dirs: sourceDirsRef,
      agent_permission: "confirm_risky",
      scene: sceneRef,
    } as never);
    wb.lastSyncedRevisions = { ...rev1 };

    const g = globalThis as Record<string, unknown>;
    const prevWindow = g.window;
    const invokeCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    g.window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args?: Record<string, unknown>) => {
          invokeCalls.push({ cmd, args });
          if (args?.command === "snapshot_state") {
            return {
              has_active_project: true,
              active_project_id: "proj-1",
              active_dimension: "2d",
              active_theme_id: "obsidian-studio",
              active_branch_id: "main",
              show_what_if_overlay: true,
              scrubber_timestamp: null,
              highlighted_entity: null,
              active_file_path: "cases/c1.md",
              agent_permission: "autonomous",
              revisions: rev2,
              scene_omitted: true,
              files_omitted: true,
            };
          }
          if (args?.command === "save_markdown_file") {
            return {
              has_active_project: true,
              active_project_id: "proj-1",
              active_dimension: "2d",
              active_theme_id: "obsidian-studio",
              active_branch_id: "main",
              show_what_if_overlay: true,
              scrubber_timestamp: null,
              highlighted_entity: null,
              active_file_path: "sources/note.md",
              active_file_content: "# Saved source\nBody",
              vault_files: [
                ...vaultFilesRef,
                { rel_path: "sources/note.md", id: "note", title: "Note", kind: "source" },
              ],
              source_dirs: sourceDirsRef,
              agent_permission: "autonomous",
              revisions: rev3,
              scene_omitted: true,
            };
          }
          return wb.SNAP;
        },
      },
    };

    try {
      const cfgSnap = (await callIpcResult("snapshot_state", {})).snapshot;
      assert.equal(invokeCalls.length, 1);
      assert.deepEqual(invokeCalls[0].args?.knownRevisions, rev1);
      assert.equal(cfgSnap.agent_permission, "autonomous");
      assert.equal(cfgSnap.scene, sceneRef, "scene_omitted must reuse existing scene reference");
      assert.equal(
        cfgSnap.vault_files,
        vaultFilesRef,
        "files_omitted must reuse existing vault_files reference",
      );
      assert.equal(cfgSnap.source_dirs, sourceDirsRef);
      assert.equal(cfgSnap.active_file_content, "# Initial Content");
      assert.equal((cfgSnap as unknown as Record<string, unknown>).scene_omitted, undefined);
      assert.equal((cfgSnap as unknown as Record<string, unknown>).files_omitted, undefined);

      const fileSnap = (
        await callIpcResult("save_markdown_file", {
          project_id: "proj-1", project_root: "/test", branch_id: "main", expected_content: "# Initial Content",
          rel_path: "sources/note.md",
          content: "# Saved source\nBody",
        })
      ).snapshot;
      assert.equal(invokeCalls.length, 2);
      assert.deepEqual(invokeCalls[1].args?.knownRevisions, rev2);
      assert.equal(fileSnap.scene, sceneRef, "sources edit preserves scene reference");
      assert.equal(fileSnap.active_file_content, "# Saved source\nBody");
      assert.equal(fileSnap.vault_files.length, 2);
      assert.deepEqual(wb.lastSyncedRevisions, rev3);
    } finally {
      if (prevWindow === undefined) {
        delete g.window;
      } else {
        g.window = prevWindow;
      }
      setHeadlessTestSnapshot(null);
    }
  });
});

describe("T2.9 P2 default renderer & O(1) what-if branch token lookup", () => {
  it("defaults to the single-context WebGL2 renderer and resolves mainline what-if tokens in O(1)", () => {
    assert.equal(DEFAULT_CANVAS_RENDERER_MODE, "gl");
    assert.equal(getCanvasRendererMode(), "gl");

    let nodeAccessCount = 0;
    const lazyScene = {
      get nodes() {
        nodeAccessCount += 1;
        return [];
      },
      edges: [],
    };
    setHeadlessTestSnapshot({
      active_project_id: "proj-1",
      active_branch_id: "main",
      active_theme_id: "cosmos",
      overview: { branches: ["main"], what_if_details: [] },
      scene: lazyScene,
    } as never);
    try {
      nodeAccessCount = 0;
      for (let i = 0; i < 1000; i++) {
        const tok = getWhatIfBranchVisualToken("main");
        assert.equal(tok.isWhatIf, false);
      }
      assert.equal(
        nodeAccessCount,
        0,
        "getWhatIfBranchVisualToken('main') must not scan scene.nodes",
      );
    } finally {
      setHeadlessTestSnapshot(null);
    }
  });

  it("renders 3D what-if swimlanes, plinth rings, territory props and highlighted edge pills in WebGL2 without overlay Canvas 2D strokes", () => {
    const nodes = [
      {
        node_id: "#f-100",
        branch_id: "main",
        case_id: "c-0",
        track: "core",
        layer: 1,
        node_type: "fact",
        status: "active",
        recorded_at: "2026-01-01",
        valid_from: "2026-01-01",
        invalidated_at: null,
        content: "Mainline pivot @Atlas",
        entities: ["Atlas"],
        source_refs: [],
        position: [0, 0, 0],
      },
      {
        node_id: "#f-101",
        branch_id: "what-if/alt",
        case_id: "c-0",
        track: "core",
        layer: 2,
        node_type: "decision",
        status: "active",
        recorded_at: "2026-01-02",
        valid_from: "2026-01-02",
        invalidated_at: null,
        content: "Counterfactual decision @Atlas",
        entities: ["Atlas"],
        source_refs: [],
        position: [4, 2, 0],
      },
    ];
    const edges = [
      {
        source_id: "#f-100",
        target_id: "#f-101",
        branch_id: "what-if/alt",
        relation: "causes",
        polarity: "positive",
      },
    ];
    const snap = {
      active_project_id: "proj-1",
      active_dimension: "3d",
      active_theme_id: "obsidian-studio",
      active_branch_id: "what-if/alt",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: "Atlas",
      active_file_path: "cases/c-0.md",
      active_file_content: "",
      vault_files: [{ rel_path: "cases/c-0.md", case_id: "c-0", title: "Case 0", node_count: 2 }],
      overview: {
        branches: ["main", "what-if/alt"],
        what_if_details: [{ branch_id: "what-if/alt", pivot_node_id: "#f-100", node_count: 1 }],
      },
      scene: {
        nodes,
        edges,
        camera: {
          mode: "sandbox_3d",
          zoom: 1,
          pan: [0, 0],
          orbit_yaw: 0.78,
          orbit_pitch: 0.55,
          transition_progress: 1,
        },
      },
    } as never;

    setHeadlessTestSnapshot(snap);
    wb.zoom = 1.1;
    wb.panX = 640;
    wb.panY = 400;
    wb.selectedNodeIds.clear();
    wb.selectedNodeIds.add("#f-100");

    const mockGl = createMockWebGL2Context();
    (mockGl as unknown as { bufferSubData: () => void }).bufferSubData = () => {};
    (mockGl as unknown as { texSubImage2D: () => void }).texSubImage2D = () => {};
    (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
    (mockGl as unknown as { getError: () => number }).getError = () => 0;

    const mainCanvas = {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: (type: string) => (type === "webgl2" ? mockGl : null),
    } as unknown as HTMLCanvasElement;
    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime(mainCanvas, null);
    try {
      let overlayStrokes = 0;
      let overlayFills = 0;
      const overlayCtx = {
        canvas: { width: 1280, height: 800 },
        save: () => {},
        restore: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        ellipse: () => {},
        quadraticCurveTo: () => {},
        bezierCurveTo: () => {},
        setLineDash: () => {},
        fill: () => {
          overlayFills += 1;
        },
        stroke: () => {
          overlayStrokes += 1;
        },
        fillText: () => {},
        measureText: (s: string) => ({ width: s.length * 6 }),
        createLinearGradient: () => ({ addColorStop: () => {} }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
      } as unknown as CanvasRenderingContext2D;

      const frame = stepFrameTheme("obsidian-studio", 0.016);
      // Run multiple frames so edge & node highlight springs warm up > 0.56
      for (let i = 0; i < 12; i++) {
        overlayStrokes = 0;
        overlayFills = 0;
        render3DIsometricSandboxScene(overlayCtx, frame, 1.0, 1280, 800, null, null);
      }
      assert.equal(overlayStrokes, 0, "3D GL mode must not stroke on overlay Canvas 2D");
      assert.equal(overlayFills, 0, "3D GL mode must not fill on overlay Canvas 2D");
    } finally {
      wb.selectedNodeIds.clear();
      runtime.setRequestedMode("canvas2d");
      sharedCanvasCardPass2D.resetGlHandles();
      sharedCanvasTerritoryPass2D.resetGlHandles();
      sharedCanvasGlyphPass.resetGlHandles();
      sharedCanvasEdgePass.resetGlHandles();
      setCanvasRendererMode(DEFAULT_CANVAS_RENDERER_MODE);
      setHeadlessTestSnapshot(null);
    }
  });
});

describe("Right drawer transition canvas jitter prevention (PIT-44)", () => {
  it("rounds physical canvas dimensions consistently, locks CSS style.width 1:1 to buffer width / dpr, and holds stage width during drawer transitions", () => {
    const mainCanvas = {
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: () => null,
      getBoundingClientRect: () => ({
        left: 44,
        top: 82,
        right: 924,
        bottom: 882,
        width: 880.35,
        height: 800,
      }),
    } as unknown as HTMLCanvasElement;
    const overlayCanvas = {
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      getContext: () => null,
    } as unknown as HTMLCanvasElement;

    const runtime = new CanvasGlRuntime(mainCanvas, overlayCanvas, "canvas2d");
    // Fractional pixelWidth (e.g. 880.35 * 2 = 1760.7) must round to 1761 (matching SdfStudioRenderer.ensureContext)
    // and lock style.width to `1761 / 2 = 880.5px` so CSS never stretches the bitmap.
    runtime.syncCanvasDimensions(880.35 * 2, 800 * 2, 2);
    assert.equal(mainCanvas.width, 1761);
    assert.equal(mainCanvas.height, 1600);
    assert.equal(mainCanvas.style.width, "880.5px");
    assert.equal(mainCanvas.style.height, "800px");
    assert.equal(overlayCanvas.width, 1761);
    assert.equal(overlayCanvas.style.width, "880.5px");

    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    g.document = {
      getElementById: (id: string) => {
        if (id === "unified-main-stage") {
          return {
            setAttribute: () => {},
            getBoundingClientRect: () => ({
              left: 44,
              top: 44,
              right: 1484,
              bottom: 882,
              width: 1440,
              height: 838,
            }),
          };
        }
        return null;
      },
    };
    try {
      wb.drawerTransitionHoldUntilMs = 0;
      observeCanvasBoundingRect(mainCanvas);
      const settledRect = getCachedCanvasBoundingRect(mainCanvas);
      assert.equal(settledRect.width, 880.35);

      // Toggling right drawer state in canvas mode arms wb.drawerTransitionHoldUntilMs
      wb.activeStageMode = "canvas";
      wb.canvasDrawerState = "closed";
      applyRightDrawerState("expand_from_other", false);
      assert.equal(wb.canvasDrawerState, "expanded");
      assert.ok(wb.drawerTransitionHoldUntilMs > 0);

      // During the hold, getCachedCanvasBoundingRect returns the full stage width (1440) instead of
      // the mid-transition flex width (880.35), avoiding 15x WebGL2 backbuffer/FBO reallocations.
      const heldRect = getCachedCanvasBoundingRect(mainCanvas);
      assert.equal(heldRect.width, 1440);

      // Once the transition finishes (or hold expires), it returns the settled canvas width (880.35).
      wb.drawerTransitionHoldUntilMs = 0;
      assert.equal(getCachedCanvasBoundingRect(mainCanvas).width, 880.35);

      notifyCanvasDrawerTransitionStart(100);
      assert.equal(getCachedCanvasBoundingRect(mainCanvas).width, 1440);
      wb.drawerTransitionHoldUntilMs = 0;
    } finally {
      wb.drawerTransitionHoldUntilMs = 0;
      wb.canvasDrawerState = "closed";
      if (prevDoc === undefined) {
        delete g.document;
      } else {
        g.document = prevDoc;
      }
    }
  });

  it("tracks window grow and shrink via the .graph-canvas-wrap host even after inline style.width/height lock (PIT-44)", () => {
    // Regression guard: locking inline `canvas.style.width/height` to `buffer / dpr` must never
    // freeze `getCachedCanvasBoundingRect` or block `.graph-canvas-wrap` flex shrinking on window resize.
    const canvasStageCss = readFileSync(new URL("../../styles/canvas-stage.css", import.meta.url), "utf8");
    const wrapBlock = canvasStageCss.match(/\.graph-canvas-wrap\s*\{([^}]+)\}/)?.[1] ?? "";
    const mainCanvasBlock = canvasStageCss.match(/#bitemporal-graph-canvas\s*\{([^}]+)\}/)?.[1] ?? "";
    assert.match(wrapBlock, /min-width:\s*0;/, ".graph-canvas-wrap must allow flex shrinking horizontally");
    assert.match(wrapBlock, /min-height:\s*0;/, ".graph-canvas-wrap must allow flex shrinking vertically");
    assert.match(
      mainCanvasBlock,
      /position:\s*absolute;/,
      "#bitemporal-graph-canvas must stay out of flex flow so inline px size never expands its host",
    );

    const g = globalThis as Record<string, unknown>;
    const prevResizeObserver = g.ResizeObserver;
    const prevDoc = g.document;
    const observedTargets: unknown[] = [];
    let roCallback: (() => void) | null = null;
    g.ResizeObserver = class MockResizeObserver {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe(target: unknown) {
        observedTargets.push(target);
      }
      disconnect() {
        observedTargets.length = 0;
      }
    };

    let hostW = 1024;
    let hostH = 700;
    const hostWrap = {
      tagName: "DIV",
      getBoundingClientRect: () => ({
        left: 44,
        top: 82,
        right: 44 + hostW,
        bottom: 82 + hostH,
        width: hostW,
        height: hostH,
      }),
    };
    // Simulate real browser behavior: once `syncCanvasDimensions` writes inline `style.width/height`,
    // `mainCanvas.getBoundingClientRect()` mirrors those inline px values rather than the parent wrap!
    const styleObj = { width: "", height: "" };
    const mainCanvas = {
      width: 0,
      height: 0,
      style: styleObj,
      parentElement: hostWrap,
      addEventListener: () => {},
      removeEventListener: () => {},
      getContext: () => null,
      getBoundingClientRect: () => {
        const inlineW = parseFloat(styleObj.width);
        const inlineH = parseFloat(styleObj.height);
        const w = Number.isFinite(inlineW) && inlineW > 0 ? inlineW : hostW;
        const h = Number.isFinite(inlineH) && inlineH > 0 ? inlineH : hostH;
        return { left: 44, top: 82, right: 44 + w, bottom: 82 + h, width: w, height: h };
      },
    } as unknown as HTMLCanvasElement;
    const overlayCanvas = {
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      getContext: () => null,
    } as unknown as HTMLCanvasElement;

    g.document = {
      getElementById: (id: string) =>
        id === "unified-main-stage"
          ? {
              getBoundingClientRect: () => ({
                left: 44,
                top: 44,
                right: 44 + hostW,
                bottom: 82 + hostH,
                width: hostW,
                height: hostH + 38,
              }),
            }
          : null,
    };

    try {
      wb.drawerTransitionHoldUntilMs = 0;
      const runtime = new CanvasGlRuntime(mainCanvas, overlayCanvas, "canvas2d");
      observeCanvasBoundingRect(mainCanvas);
      assert.ok(observedTargets.includes(hostWrap), "ResizeObserver must watch .graph-canvas-wrap host");

      const r1 = getCachedCanvasBoundingRect(mainCanvas);
      assert.equal(r1.width, 1024);
      assert.equal(r1.height, 700);
      runtime.syncCanvasDimensions(r1.width * 2, r1.height * 2, 2);
      assert.equal(mainCanvas.style.width, "1024px");
      assert.equal(mainCanvas.style.height, "700px");

      // Window grows to 1600 x 980 while mainCanvas still carries inline 1024px x 700px
      hostW = 1600;
      hostH = 980;
      assert.equal(mainCanvas.getBoundingClientRect().width, 1024);
      roCallback!();
      const rGrow = getCachedCanvasBoundingRect(mainCanvas);
      assert.equal(rGrow.width, 1600, "cached rect must grow to follow .graph-canvas-wrap");
      assert.equal(rGrow.height, 980);
      runtime.syncCanvasDimensions(rGrow.width * 2, rGrow.height * 2, 2);
      assert.equal(mainCanvas.width, 3200);
      assert.equal(mainCanvas.height, 1960);
      assert.equal(mainCanvas.style.width, "1600px");
      assert.equal(mainCanvas.style.height, "980px");

      // Window shrinks to 760 x 520 while mainCanvas still carries inline 1600px x 980px
      hostW = 760;
      hostH = 520;
      assert.equal(mainCanvas.getBoundingClientRect().width, 1600);
      roCallback!();
      const rShrink = getCachedCanvasBoundingRect(mainCanvas);
      assert.equal(rShrink.width, 760, "cached rect must shrink to follow .graph-canvas-wrap");
      assert.equal(rShrink.height, 520);
      runtime.syncCanvasDimensions(rShrink.width * 2, rShrink.height * 2, 2);
      assert.equal(mainCanvas.width, 1520);
      assert.equal(mainCanvas.height, 1040);
      assert.equal(mainCanvas.style.width, "760px");
      assert.equal(mainCanvas.style.height, "520px");
    } finally {
      wb.drawerTransitionHoldUntilMs = 0;
      if (prevResizeObserver === undefined) {
        delete g.ResizeObserver;
      } else {
        g.ResizeObserver = prevResizeObserver;
      }
      if (prevDoc === undefined) {
        delete g.document;
      } else {
        g.document = prevDoc;
      }
    }
  });

  it("arms transition hold on stage mode switches and ignores bubbled child transitionend events (PIT-44, PIT-52)", () => {
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    const prevStageMode = wb.activeStageMode;
    const prevDrawerState = wb.canvasDrawerState;
    const prevRightDrawerState = { ...wb.rightDrawerState };
    const listeners = new Map<string, Array<(ev: unknown) => void>>();

    const paneEl = {
      setAttribute: () => {},
      removeAttribute: () => {},
      addEventListener: (type: string, cb: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(cb);
        listeners.set(type, list);
      },
    };
    const stageEl = {
      setAttribute: () => {},
      getBoundingClientRect: () => ({
        left: 44,
        top: 44,
        right: 1484,
        bottom: 882,
        width: 1440,
        height: 838,
      }),
    };
    const dummyCanvas = {
      parentElement: null,
      style: { width: "", height: "" },
      getBoundingClientRect: () => ({
        left: 44,
        top: 82,
        right: 924,
        bottom: 882,
        width: 880,
        height: 800,
      }),
    } as unknown as HTMLCanvasElement;

    g.document = {
      getElementById: (id: string) => {
        if (id === "ks-editor-pane") return paneEl;
        if (id === "unified-main-stage") return stageEl;
        return null;
      },
      querySelectorAll: () => [],
    };

    try {
      observeCanvasBoundingRect(dummyCanvas);
      wb.activeStageMode = "canvas";
      wb.canvasDrawerState = "expanded";
      wb.drawerTransitionHoldUntilMs = 0;

      // No-op call to already active mode does not arm transition hold
      setStageMode("canvas");
      assert.equal(wb.drawerTransitionHoldUntilMs, 0);

      // Switching canvas -> preview arms transition hold
      setStageMode("preview");
      assert.ok(wb.drawerTransitionHoldUntilMs > 0);

      // Bubbled transitionend from a child (target !== paneEl) must not clear the hold
      const transitionHandlers = listeners.get("transitionend") ?? [];
      assert.ok(transitionHandlers.length > 0);
      for (const handler of transitionHandlers) {
        handler({ target: { className: "drawer-seg-slider" }, propertyName: "width" });
      }
      assert.ok(wb.drawerTransitionHoldUntilMs > 0);

      // Own transitionend on paneEl clears the hold
      for (const handler of transitionHandlers) {
        handler({ target: paneEl, propertyName: "width" });
      }
      assert.equal(wb.drawerTransitionHoldUntilMs, 0);

      // Switching preview -> canvas arms transition hold
      setStageMode("canvas");
      assert.ok(wb.drawerTransitionHoldUntilMs > 0);

      // Exiting preview via applyRightDrawerState("click_toggle_btn") also arms hold even if drawerState stays closed
      wb.drawerTransitionHoldUntilMs = 0;
      wb.activeStageMode = "preview";
      wb.canvasDrawerState = "closed";
      wb.rightDrawerState = {
        ...wb.rightDrawerState,
        stageMode: "preview",
        drawerState: "closed",
        isOpen: true,
      };
      applyRightDrawerState("click_toggle_btn", false);
      assert.equal(wb.activeStageMode, "canvas");
      assert.equal(wb.canvasDrawerState, "closed");
      assert.ok(wb.drawerTransitionHoldUntilMs > 0);
    } finally {
      wb.drawerTransitionHoldUntilMs = 0;
      wb.activeStageMode = prevStageMode;
      wb.canvasDrawerState = prevDrawerState;
      wb.rightDrawerState = prevRightDrawerState;
      if (prevDoc === undefined) {
        delete g.document;
      } else {
        g.document = prevDoc;
      }
    }
  });
});

describe("P3 Main-Thread Protection: OffscreenCanvas Spike & Worker Layout/Routing Offload (T3.1–T3.3)", () => {
  function buildP3TestSnapshot(nodeCount = 36, edgeCount = 54, caseCount = 3) {
    const vaultFiles = Array.from({ length: caseCount }, (_, idx) => ({
      rel_path: `cases/p3-c${idx + 1}.md`,
      id: `p3-c${idx + 1}`,
      title: `P3 Case ${idx + 1}`,
      kind: "case",
    }));
    const nodes = Array.from({ length: nodeCount }, (_, idx) => {
      const kind = idx % 3 === 0 ? "fact" : idx % 3 === 1 ? "hypothesis" : "decision";
      const cls =
        idx % 3 === 0
          ? ("evidence" as const)
          : idx % 3 === 1
            ? ("claim" as const)
            : ("decision" as const);
      return {
        node_id: `#p3-n${idx + 1}`,
        branch_id: "main",
        case_id: `p3-c${(idx % caseCount) + 1}`,
        tier: "case",
        track: "main",
        rank: (idx % 6) + 1,
        kind,
        class: cls,
        status: "active",
        mesh_shape: "prism",
        event_time: `2026-01-${String((idx % 28) + 1).padStart(2, "0")}`,
        recorded_at: "2026-01-01",
        invalidated_at: null,
        content: `Node ${idx + 1} content`,
        line_number: idx * 3 + 1,
        pos_2d: { x: 0, y: 0, z: 0 },
        pos_2_5d: { x: 0, y: 0, z: 0 },
        pos_3d: { x: 0, y: 0, z: 0 },
      };
    });
    const edges = Array.from({ length: edgeCount }, (_, idx) => {
      const s = (idx % nodeCount) + 1;
      const offset = ((idx * 5 + 3 + Math.floor(idx / nodeCount) * 7) % (nodeCount - 1)) + 1;
      const t = ((s - 1 + offset) % nodeCount) + 1;
      return {
        source_id: `#p3-n${s}`,
        target_id: `#p3-n${t}`,
        branch_id: "main",
        polarity: "positive",
        relation: "causes",
      };
    });
    return {
      revisions: { scene: 1, files: 1, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-p3-test",
      active_dimension: "2d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: false,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/p3-c1.md",
      active_file_content: "# P3 Case 1",
      byok_configured: false,
      byok_provider: "openai",
      byok_endpoint: "",
      byok_models: [],
      byok_active_model: "",
      byok_api_key_set: false,
      byok_api_key_hint: "",
      mcp_http_port: 0,
      mcp_http_url: "",
      mcp_http_token_hint: "",
      mcp_permission: "read_only" as const,
      agent_permission: "confirm_writes" as const,
      projects: [],
      vault_files: vaultFiles,
      entity_names: [],
      overview: {
        total_cases: caseCount,
        active_nodes: nodeCount,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: edgeCount,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 100,
        node_count: nodeCount,
        edge_count: edgeCount,
        active_visible_nodes_at_scrubber: nodeCount,
        restored_falsified_nodes_at_scrubber: 0,
      },
      scene: { nodes, edges },
    };
  }

  function buildP3MockCtx2D(): CanvasRenderingContext2D {
    return {
      canvas: { width: 1440, height: 900 },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      save() {},
      restore() {},
      scale() {},
      translate() {},
      transform() {},
      setTransform() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      quadraticCurveTo() {},
      arcTo() {},
      arc() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText() {},
      setLineDash() {},
      measureText(txt: string) {
        return { width: txt.length * 7 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D;
  }

  it("keeps the tiled fallback backdrop in world coordinates and still draws without a pattern", () => {
    const previous = { document: globalThis.document };
    const camera = { panX: wb.panX, panY: wb.panY, zoom: wb.zoom };
    const renderer = getCanvasRendererMode();
    const ctx = buildP3MockCtx2D();
    const transforms: DOMMatrix2DInit[] = [], fills: number[][] = [];
    const theme = resolveFrameTheme("cosmos", "cosmos", 1);
    const frame = { ...theme, backdrop2d: { ...theme.backdrop2d, pattern: "dots" as const, size: 1, spacing: 25 } };
    const paint = () => drawScreenBackdrop(ctx, 80, 60, frame, "2d");
    try {
      setCanvasRendererMode("canvas2d");
      const cell = { width: 0, height: 0, getContext: () => ({ fillRect() {} }) };
      ctx.clearRect = () => {};
      Object.assign(globalThis, { document: { createElement: () => cell } });
      ctx.createPattern = () => ({ setTransform: (m = {}) => { transforms.push(m); } });
      ctx.fillRect = (...args) => { fills.push(args); };
      wb.zoom = 0.08;
      wb.panX = -5;
      wb.panY = 11;
      paint();
      assert.deepEqual(transforms[0], { a: 8 / cell.width, d: 8 / cell.height, e: 3, f: 3 });
      assert.deepEqual(fills.at(-1), [3, 3, 77, 57]);
      wb.panY += 2;
      paint();
      assert.equal(transforms.at(-1)?.f, 5);
      wb.zoom = 0.06;
      ctx.createPattern = () => null;
      fills.length = 0;
      paint();
      assert.deepEqual(fills[1], [1, 1, 1, 1]);
      assert.deepEqual(fills[2], [1, 7, 1, 1]);
    } finally {
      setCanvasRendererMode(renderer);
      Object.assign(globalThis, previous);
      Object.assign(wb, camera);
    }
  });

  it("composites complete 2D overview layers, with live ports and current viewport picking", () => {
    const previous = { document: globalThis.document, window: globalThis.window };
    const camera = {
      panX: wb.panX, panY: wb.panY, zoom: wb.zoom, targetZoom: wb.targetZoom,
      activeLayoutAlgo: wb.activeLayoutAlgo, hoveredNodeId: wb.hoveredNodeId,
      lastFrameDt: wb.lastFrameDt,
    };
    const renderer = getCanvasRendererMode();
    const snap = buildP3TestSnapshot(90, 2005);
    const ctx = buildP3MockCtx2D();
    const blits: HTMLCanvasElement[] = [];
    const wires = new Map<HTMLCanvasElement, number>();
    const rims = new Map<HTMLCanvasElement, number[]>();
    const canvas = () => {
      const layer = buildP3MockCtx2D();
      const widths: number[] = [];
      rims.set(layer.canvas, widths);
      // The backing surface can sample more densely than the displayed camera.
      layer.getTransform = () => ({ a: 0.1 } as DOMMatrix);
      layer.stroke = () => { widths.push(layer.lineWidth * 0.1); };
      layer.clearRect = () => { wires.set(layer.canvas, 0); };
      layer.bezierCurveTo = () => { wires.set(layer.canvas, (wires.get(layer.canvas) ?? 0) + 1); };
      Object.assign(layer.canvas, { getContext: () => layer });
      return layer.canvas;
    };
    try {
      setHeadlessTestSnapshot(snap as never, { viewMode: "2d" });
      resetSceneStaticCache();
      resetLodAlphaState();
      setCanvasRendererMode("canvas2d");
      wb.activeLayoutAlgo = "dag_layered";
      wb.hoveredNodeId = null;
      wb.lastFrameDt = 1 / 30;
      wb.zoom = 0.04;
      wb.targetZoom = 0.05;
      wb.panX = wb.panY = 100;
      ctx.drawImage = image => { blits.push(image as HTMLCanvasElement); };
      Object.assign(globalThis, { document: { createElement: canvas, getElementById: () => ({}) }, window: { devicePixelRatio: 1 } });
      const theme = resolveFrameTheme("cosmos", "cosmos", 1);
      const render = () => {
        blits.length = 0;
        ctx.globalAlpha = 1;
        render2DWorkflowScene(ctx, theme, 0, null, 1440, 900);
        return blits[0];
      };
      const first = render();
      assert.equal(wires.get(first), snap.scene.edges.length);
      const strokes = rims.get(blits[1]!)!;
      assert.ok(strokes.filter(width => width >= 0.6 && width <= 1).length >= snap.scene.nodes.length,
        "minimal card rims must survive projection from a downsampled software layer");
      assert.equal(wb.renderedNodeHitBoxes.length, snap.scene.nodes.length);
      wb.zoom = 0.048;
      assert.equal(render(), first);
      wb.panX = -1e6;
      assert.equal(render(), first);
      assert.equal(wb.renderedNodeHitBoxes.length, 0);
      wb.panX = 100;
      wb.targetZoom = wb.zoom;
      let current = first;
      for (let i = 0; i < 20 && first === current; i++) {
        current = render();
        assert.equal(wires.get(current), snap.scene.edges.length, "no partially refreshed layer");
      }
      assert.notEqual(current, first);
      const restingOrder = wb.renderedNodeHitBoxes.map(b => b.node_id);
      const resting = wb.renderedNodeHitBoxes.find(b => b.node_id === "p3-n1")!;
      wb.hoveredNodeId = resting.node_id;
      const hovered = render();
      const incident = snap.scene.edges.filter(e => e.source_id === "#p3-n1" || e.target_id === "#p3-n1");
      assert.equal(wires.get(hovered), snap.scene.edges.length - incident.length);
      assert.equal(render(), hovered);
      assert.equal(wb.renderedNodeHitBoxes.length, snap.scene.nodes.length);
      assert.ok(wb.renderedNodeHitBoxes.find(b => b.node_id === "p3-n1")!.wy < resting.wy);
      assert.equal(wb.renderedNodeHitBoxes.at(-1)?.node_id, resting.node_id);
      wb.hoveredNodeId = null;
      for (let i = 0; i < 84; i++) current = render();
      assert.deepEqual(wb.renderedNodeHitBoxes.map(b => b.node_id), restingOrder, "restore overlapping cards' pick order");
      assert.equal(wires.get(current), snap.scene.edges.length, "faded wires rejoin the complete static layer");
      wb.zoom = 0.25;
      assert.equal(render(), undefined, "the next LOD must use the vector pass");
    } finally {
      Object.assign(globalThis, previous);
      Object.assign(wb, camera);
      setCanvasRendererMode(renderer);
      setHeadlessTestSnapshot(null);
      resetLodAlphaState();
      resetSceneStaticCache();
    }
  });

  it("stops orphaned temporal pulses while allowing both 2D and 3D timeline exits to finish", () => {
    const branch = "what-if/alt";
    const frame = stepFrameTheme("cosmos", 1 / 60);
    const previousEnergy = wb.cameraMotionEnergy;
    const states = wb.nodeTemporalStateMap;
    try {
      for (const mode of ["2d", "3d"] as const) {
        const snap = buildP3TestSnapshot(2, 0, 1);
        snap.overview.branches.push(branch);
        const inherited = { ...snap.scene.nodes[0], branch_id: branch, is_branch_step: false };
        const local = { ...snap.scene.nodes[1], branch_id: branch, is_branch_step: true };
        snap.scene.nodes.push(inherited, local);
        setHeadlessTestSnapshot(snap as never, { viewMode: mode, showAllWhatIf: true });
        resetSceneStaticCache();
        states.clear();
        wb.SNAP!.scrubber_timestamp = "2025-12-31";
        triggerSmoothTemporalSliceTransition({
          date: "2025-12-31", label: "", summary: "", nodeIds: ["p3-n1", "p3-n2"],
          factCount: 0, noteCount: 0, decisionCount: 0, falsifiedCount: 0,
        }, { prevDate: null, leadDelaySec: 0.08 });
        assert.equal(states.has("p3-n1::what-if/alt"), false);
        assert.ok(states.has("p3-n2::what-if/alt"));
        // Replace one owner without changing the scene size. Neither the old
        // step nor a stray plugin pulse will be visited by placement again.
        snap.scene.nodes.pop();
        snap.scene.nodes.push({ ...local, node_id: "#new" });
        states.set("missing::main", { presence: 1, pulse: 1, accentHex: "#ffffff" });
        const place = () => {
          if (mode === "2d") placeWorkflowNodes2D(frame, null, null, prepareWorkflowScene2D(snap as never));
          else placeSandboxNodes3D(frame, null, null, prepareSandboxScene3D(snap as never));
        };
        place();
        assert.equal(states.has("p3-n2::what-if/alt"), false);
        assert.equal(states.has("missing::main"), false);
        assert.ok(states.has("new::what-if/alt"));
        assert.ok(hasActiveNodeTemporalTransitions(states));
        for (let i = 0; i < 12; i++) place();
        const exiting = states.get("p3-n2::main")!.presence;
        assert.ok(exiting > 0 && exiting < 1);
        for (let i = 0; i < 180; i++) place();
        assert.equal(states.get("p3-n2::main")?.presence, 0);
        assert.equal(hasActiveNodeTemporalTransitions(states), false);
      }
    } finally {
      states.clear();
      wb.cameraMotionEnergy = previousEnergy;
      setHeadlessTestSnapshot(null);
      resetSceneStaticCache();
    }
  });

  it("lights only the endpoints used by the 3D wires when a branch step shares a mainline ID", () => {
    const snap = buildP3TestSnapshot(3, 0, 1);
    for (const node of snap.scene.nodes) node.node_id = node.node_id.replace("p3-", "branch-");
    const branch = "what-if/clone";
    snap.overview.branches.push(branch);
    const step = { ...snap.scene.nodes[1], branch_id: branch, is_branch_step: true };
    snap.scene.nodes.push(step);
    snap.scene.edges.push(
      { source_id: "#branch-n1", target_id: "#branch-n2", branch_id: branch, polarity: "positive", relation: "causes" },
      { source_id: "#branch-n2", target_id: "#branch-n3", branch_id: "main", polarity: "positive", relation: "supports" },
    );
    setHeadlessTestSnapshot(snap as never, { viewMode: "3d", canvasScopeMode: "project", showAllWhatIf: true });
    resetSceneStaticCache();
    try {
      const frame = stepFrameTheme("cosmos", 1 / 60);
      const settle = (focus?: string) => {
        if (focus) wb.focusedNodeId = focus;
        const scene = prepareSandboxScene3D(snap as never);
        for (let i = 0; i < 80; i++) placeSandboxNodes3D(frame, null, null, scene);
        return scene.placedNodesByMappedIdx.map((entry) => entry?.spotMix);
      };
      // Mapped slots are main 1, main 2, main 3, then the branch copy of 2.
      // The branch edge inherits its source on main. The reverse pick uses only the main edge.
      assert.deepEqual(settle("branch-n1"), [1, 0, 0, 0.5]);
      assert.deepEqual(settle("branch-n3"), [0, 0.5, 1, 0]);

      const key = nodeSelectionKey(step.node_id, branch);
      for (const [branchId, expectedMix, expectedWires] of [
        [branch, [0.5, 0, 0, 1], [branch]],
        ["main", [0, 1, 0.5, 0], ["main"]],
      ] as const) {
        setSingleCanvasNodeSelection(step.node_id, false, branchId);
        assert.deepEqual(settle(), expectedMix);
        const scene = prepareSandboxScene3D(snap as never);
        placeSandboxNodes3D(frame, null, null, scene);
        const route = () => routeSandboxEdges3D(snap as never, scene, {
          canvasRect3d: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 },
          sdfScene: { denseMotion: false },
        } as never).preparedEdges3d;
        assert.deepEqual(route().filter(e => e.edgeProfile.isDirectSelected).map(e => e.edgeMeta.edge.branch_id), expectedWires);
        for (let i = 0; i < 40; i++) route();
        assert.deepEqual(route().filter(e => e.isEdgeHighlighted).map(e => e.edgeMeta.edge.branch_id), expectedWires);
        const workflow = prepareWorkflowScene2D(snap as never);
        assert.equal(workflow.isNodeSelected(key), branchId === branch);
        assert.equal(workflow.isNodeSelected("branch-n2"), branchId === "main");
      }

      const edges = canvasWaveEdges(snap as never, true);
      assert.equal(canvasWaveEdges(snap as never, true), edges);
      triggerCausalSelectionWave(key, edges, 10);
      assert.ok(sampleCausalWaveEdgeEnergy("branch-n1", key, 10.18) > 0);
      assert.equal(sampleCausalWaveEdgeEnergy("branch-n2", "branch-n3", 10.18), 0);
      assert.equal(sampleCausalWaveNodeEnergy("branch-n2", 10.18), 0);
      assert.deepEqual(canvasWaveEdges(snap as never, false), [snap.scene.edges[1]]);
    } finally {
      setSingleCanvasNodeSelection(null);
      resetCausalWaveForTest();
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
    }
  });

  it("reuses zoom-independent node projections and invalidates them on orbit and lift", () => {
    const snap = buildP3TestSnapshot(80, 0, 1);
    // Hover lift and emphasis persist by node key across snapshots.
    for (const node of snap.scene.nodes) node.node_id = node.node_id.replace("p3-", "projection-");
    setHeadlessTestSnapshot(snap as never, { viewMode: "3d", canvasScopeMode: "project" });
    resetSceneStaticCache();
    const { zoom, hoveredNodeId } = wb;
    try {
      const frame = stepFrameTheme("cosmos", 1 / 60);
      const place = (yaw?: number) => {
        const scene = prepareSandboxScene3D(snap as never);
        if (yaw !== undefined) scene.rig = new KeystaveCameraRig3D({
          yaw, pitch: scene.rig.pitch, lookAtX: scene.rig.lookAtX, lookAtY: scene.rig.lookAtY,
        });
        let calls = 0;
        scene.isoProject = (x, y, z) => {
          calls++;
          return scene.rig.projectPoint(x, y, z);
        };
        placeSandboxNodes3D(frame, null, null, scene);
        return { calls, first: scene.primarySandboxEntries[0]![1], yaw: scene.rig.yaw };
      };
      wb.hoveredNodeId = null;
      const initial = place();
      assert.ok(initial.calls >= 160);
      wb.zoom *= 1.12;
      assert.equal(place().calls, 0);
      wb.hoveredNodeId = initial.first.cleanId;
      assert.equal(place().calls, 3);
      assert.ok(place(initial.yaw + 0.25).calls >= 160);
    } finally {
      wb.zoom = zoom;
      wb.hoveredNodeId = hoveredNodeId;
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
    }
  });

  it("retains only a complete settled world batch and invalidates it on lift, selection and zoom", () => {
    const snap = buildP3TestSnapshot(150, 2000, 1);
    setHeadlessTestSnapshot(snap as never, { viewMode: "3d", canvasScopeMode: "project" });
    resetSceneStaticCache();
    const zoom = wb.zoom;
    const mockGl = createMockWebGL2Context();
    const mode = getCanvasRendererMode();
    setCanvasRendererMode("gl");
    const runtime = initCanvasGlRuntime({
      width: 1280, height: 800, addEventListener() {}, removeEventListener() {},
      getContext: (type: string) => type === "webgl2" ? mockGl : null,
    } as unknown as HTMLCanvasElement, null);
    try {
      wb.zoom = 0.12;
      const scene = prepareSandboxScene3D(snap as never);
      placeSandboxNodes3D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
      const route = (denseMotion = true) => routeSandboxEdges3D(snap as never, scene, {
        canvasRect3d: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 },
        sdfScene: { denseMotion },
      } as never);
      const initial = route();
      assert.equal(initial.overview, true);
      assert.equal(initial.preparedEdges3d.length, 2000);
      const settled = route();
      assert.ok(settled.motionBatch);
      const next = route();
      assert.equal(next.motionBatch, settled.motionBatch);
      assert.equal(next.preparedEdges3d.length, 2000);
      assert.equal(next.depthEdges.length, 2000);
      assert.equal(next.depthEdges[0]?.edgeIdx, 1, "the retained plan exposes graph order for depth");
      const edge = next.preparedEdges3d[0]!;
      assert.ok(edge.projectionDeferred);
      const height = edge.world.sz;
      edge.s.wz += 6;
      const lifted = route();
      assert.notEqual(lifted.motionBatch, settled.motionBatch);
      assert.equal(edge.world.sz, height + 6);
      scene.hasSelection = true;
      edge.s.selectionMember = true;
      assert.equal(route().motionBatch, undefined);
      assert.ok(edge.isEdgeHighlighted && !edge.projectionDeferred);
      triggerCausalSelectionWave(edge.s.cleanId, []);
      route(false);
      const ripple = route(false);
      assert.equal(ripple.preparedEdges3d.length, 2000);
      const depths = ripple.preparedEdges3d.map(e => (e.s.depth + e.tNode.depth) * 0.5);
      assert.deepEqual(ripple.selectionDepth, { min: Math.min(...depths), max: Math.max(...depths) });
      const { anim3d, edgeKey3d } = edge.edgeMeta;
      assert.equal(anim3d.savedLight, wb.edgeLightMix3DMap.get(edgeKey3d));
      assert.equal(anim3d.savedLight?.highlight, anim3d.highlight);
      assert.equal(anim3d.savedLight?.particle, anim3d.particle);
      assert.equal(edge.still, undefined);
      const resting = ripple.preparedEdges3d.find(item => item.still)!;
      assert.ok(resting && !resting.isEdgeHighlighted);
      const projection = resting.still;
      route(false);
      assert.equal(resting.still, projection);
      const oldZ = resting.world.tz;
      resting.tNode.wz += 2;
      route(false);
      assert.equal(resting.still, undefined);
      assert.equal(resting.world.tz, oldZ + 2);
      const slot = scene.placedNodesByMappedIdx.indexOf(edge.s);
      scene.placedNodesByMappedIdx[slot] = undefined;
      const partial = route(false);
      assert.ok(partial.preparedEdges3d.length < 2000);
      assert.equal(partial.depthEdges, partial.preparedEdges3d);
      assert.equal(partial.selectionDepth, undefined, "never include hidden endpoints in depth shading");
      scene.placedNodesByMappedIdx[slot] = edge.s;
      wb.zoom = 0.35;
      assert.equal(route().overview, false);
    } finally {
      resetCausalWaveForTest();
      wb.zoom = zoom;
      runtime.setRequestedMode("canvas2d");
      sharedCanvasEdgePass.resetGlHandles();
      setCanvasRendererMode(mode);
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
    }
  });

  it("keeps every arch through lifts, focus changes and a same-size change of visible endpoints", () => {
    const snap = buildP3TestSnapshot(80, 320, 1);
    setHeadlessTestSnapshot(snap as never, { viewMode: "3d", canvasScopeMode: "project" });
    resetSceneStaticCache();
    try {
      const scene = prepareSandboxScene3D(snap as never);
      placeSandboxNodes3D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
      const route = () => routeSandboxEdges3D(snap as never, scene, {
        canvasRect3d: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 },
        sdfScene: { denseMotion: true },
      } as never);
      const initial = route();
      assert.equal(initial.preparedEdges3d.length, 320);
      const first = initial.preparedEdges3d[0]!;
      const point = first.s;
      const obstacle = initial.sceneSculptureObstacles3D.find(o => o.id === point.cleanId)!;
      const prevY = first.roofSpline.startY;
      point.wz += 8;
      point.roofY -= 6;
      point.selectionMember = true;
      scene.hasSelection = true;
      const focused = route();
      const lifted = focused.preparedEdges3d.find(item => item.edgeIdx === first.edgeIdx)!;
      assert.equal(lifted.roofSpline.startY, prevY - 6);
      assert.equal(lifted.isEdgeHighlighted, true);
      assert.equal(obstacle.wz, point.wz);
      const ranks = focused.preparedEdges3d.map(item => item.drawRank);
      assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b));

      // The fixture has equal out-degree. Exchange endpoints of equal total
      // degree so the old order cannot be validated by the edge count alone.
      const placed = scene.placedNodesByMappedIdx;
      const degree = placed.map(node => focused.preparedEdges3d.filter(e => e.s === node || e.tNode === node).length);
      const i = degree.findIndex((d, k) => d > 0 && degree.indexOf(d) < k);
      assert.ok(i >= 0);
      const j = degree.indexOf(degree[i]!);
      const a = placed[i]!;
      const b = placed[j]!;
      placed[i] = undefined;
      const count = route().preparedEdges3d.length;
      placed[i] = a;
      placed[j] = undefined;
      const changed = route().preparedEdges3d;
      assert.equal(count, 320 - degree[i]!);
      assert.equal(changed.length, count);
      assert.ok(changed.every(e => e.s !== b && e.tNode !== b));
      assert.ok(changed.some(e => e.s === a || e.tNode === a));
    } finally {
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
    }
  });

  it("T3.1: probes OffscreenCanvas, transferControlToOffscreen, WebGL2 and Worker rAF support", async () => {
    const report = await probeOffscreenCanvasWorkerSupport();
    assert.equal(typeof report.mainThread.hasOffscreenCanvas, "boolean");
    assert.equal(typeof report.mainThread.hasTransferControlToOffscreen, "boolean");
    assert.equal(typeof report.canMoveRenderLoopToWorker, "boolean");
    assert.ok(report.summary.includes("canMoveRenderLoop="));

    const sideProbe = await runWorkerSideOffscreenProbe(null);
    assert.equal(typeof sideProbe.hasOffscreenCanvas, "boolean");
    assert.equal(typeof sideProbe.hasWorkerRequestAnimationFrame, "boolean");
  });

  it("T3.2: keeps plugin layouts on main thread and offloads cold built-in layout switches while holding previous layout until Worker completion", async () => {
    setWorkerLayoutNodeThresholdForTest(20);
    resetWorkerComputeStatsForTest();
    wb.canonicalSpatialLayoutCache.clear();
    wb.lastSettledSpatialLayoutByMode.clear();
    wb.edgeSplineSolveCache2D.clear();
    wb.edgeSplineSolveCache3D.clear();

    try {
      assert.equal(shouldOffloadLayoutSolveToWorker("dag_layered", 10), false);
      assert.equal(shouldOffloadLayoutSolveToWorker("dag_layered", 24), true);
      assert.equal(shouldOffloadLayoutSolveToWorker("custom_plugin_layout", 5000), false);

      const snap = buildP3TestSnapshot(36, 54, 3);
      setHeadlessTestSnapshot(snap as never);
      wb.activeViewMode = "2d";
      wb.activeLayoutAlgo = "dag_layered";

      // 1. Seed initial settled `dag_layered` layout
      const initialLayout = computeProjectSpatialLayout({ mode: "2d", algo: "dag_layered" });
      assert.ok(initialLayout.nodeOffsets.size >= 36);
      const sampleNodeKey = Array.from(initialLayout.nodeOffsets.keys())[0];
      const dagPos = initialLayout.nodeOffsets.get(sampleNodeKey)!;

      // 2. Switch to cold `radial_hub` layout — Worker job is scheduled and `pendingWorkerLayoutKey` is armed
      const genBefore = wb.layoutSolveGeneration;
      setSpatialLayoutAlgorithm("radial_hub", false);
      assert.ok(
        wb.pendingWorkerLayoutKey !== null,
        "Cold built-in layout switch above threshold must arm pendingWorkerLayoutKey",
      );

      // 3. While the Worker is in flight, `computeProjectSpatialLayout` returns the previous settled
      //    `dag_layered` coordinates in O(1) without blocking the main thread!
      const inFlightLayout = computeProjectSpatialLayout({ mode: "2d", algo: "radial_hub" });
      assert.deepEqual(
        inFlightLayout.nodeOffsets.get(sampleNodeKey),
        dagPos,
        "In-flight layout read must return the previous settled layout while Worker is solving",
      );

      // 4. Await Worker completion: `canonicalSpatialLayoutCache` and route caches are populated
      const workerRes = await waitForPendingWorkerLayoutSolve();
      assert.ok(workerRes !== null, "Worker layout solve must resolve with a result");
      assert.equal(wb.pendingWorkerLayoutKey, null);
      assert.ok(wb.layoutSolveGeneration > genBefore);

      const settledRadialLayout = computeProjectSpatialLayout({ mode: "2d", algo: "radial_hub" });
      assert.equal(settledRadialLayout.nodeOffsets.size, initialLayout.nodeOffsets.size);

      // Verify Worker-computed coordinates match a fresh synchronous solve bit-for-bit
      wb.canonicalSpatialLayoutCache.clear();
      const syncRadialLayout = computeProjectSpatialLayout({ mode: "2d", algo: "radial_hub" });
      assert.deepEqual(
        Array.from(settledRadialLayout.nodeOffsets.entries()),
        Array.from(syncRadialLayout.nodeOffsets.entries()),
      );
    } finally {
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
      wb.activeLayoutAlgo = "dag_layered";
    }
  });

  it("T3.2: coalesces duplicate solves and only publishes the newest scene for the same preset", async () => {
    const algo = wb.activeLayoutAlgo;
    const initialGeneration = wb.layoutSolveGeneration;
    const calls: string[] = [];
    const schedule = (name: string) => scheduleWorkerLayoutAndRoutingSolve({ onSettled: () => calls.push(name) });
    setWorkerLayoutNodeThresholdForTest(1);
    resetWorkerComputeStatsForTest();
    try {
      wb.activeLayoutAlgo = "compact_matrix";
      const snap = buildP3TestSnapshot(6, 4, 1);
      setHeadlessTestSnapshot(snap as never);
      const first = schedule("old");
      const next = { ...snap, scene: { ...snap.scene, nodes: snap.scene.nodes.slice().reverse() } };
      setHeadlessTestSnapshot(next as never);
      const second = schedule("second");
      const duplicate = schedule("latest");
      assert.equal(first.cacheKey, second.cacheKey);
      assert.equal(second.promise, duplicate.promise);
      assert.equal(getWorkerComputeStats().jobsDispatched, 2);
      assert.equal(await first.promise, null);
      assert.equal(wb.pendingWorkerLayoutKey, second.cacheKey);
      assert.ok(await second.promise);
      assert.deepEqual(calls, ["latest"]);
      assert.equal(wb.canonicalSpatialLayoutCache.get(second.cacheKey)?.sceneNodesRef, next.scene.nodes);
      assert.equal(wb.layoutSolveGeneration, initialGeneration + 1);
      assert.equal(getWorkerComputeStats().jobsCompleted, 1);
      assert.equal(await waitForPendingWorkerLayoutSolve(), null, "finished jobs must release their results");

      const cold = buildP3TestSnapshot(6, 4, 1);
      setHeadlessTestSnapshot(cold as never);
      const superseded = schedule("superseded");
      setHeadlessTestSnapshot(next as never);
      assert.equal(schedule("warm").scheduled, false);
      assert.equal(await superseded.promise, null);
      setHeadlessTestSnapshot(cold as never);
      const abandoned = schedule("abandoned");
      invalidatePendingWorkerLayout();
      assert.equal(await abandoned.promise, null);
      assert.equal(wb.pendingWorkerLayoutKey, null);
      assert.deepEqual(calls, ["latest"]);
      assert.equal(wb.layoutSolveGeneration, initialGeneration + 1);
    } finally {
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
      wb.activeLayoutAlgo = algo;
    }
  });

  it("T3.2: a slim dimension acknowledgement preserves layout ownership, a recreated branch does not", async () => {
    const preset = wb.activeViewPreset, mode = wb.activeViewMode, algo = wb.activeLayoutAlgo;
    const snap = buildP3TestSnapshot(6, 4, 1);
    const branch = "what-if/alternate";
    const overview = (generation_id: string) => ({
      ...snap.overview, branches: ["main", branch], what_if_details: [{ branch_id: branch, generation_id }],
    });
    setWorkerLayoutNodeThresholdForTest(1);
    try {
      setHeadlessTestSnapshot({ ...snap, active_branch_id: branch, overview: overview("1") } as never, { viewMode: "3d" });
      wb.activeViewPreset = "3d_space_iso";
      wb.activeLayoutAlgo = "compact_matrix";
      const request = beginSnapshotRequest();
      const job = scheduleWorkerLayoutAndRoutingSolve();
      assert.ok(applyReply({
        snapshot_omitted: true, revisions: { ...snap.revisions, scene: snap.revisions.scene + 1 },
        active_dimension: "3d",
      }, "set_viewport_dimension", request));
      assert.equal(wb.SNAP?.revisions?.scene, snap.revisions.scene + 1);
      assert.equal(wb.SNAP?.scene, snap.scene);
      assert.equal(wb.SNAP?.vault_files, snap.vault_files);
      assert.equal((await job.promise)?.algo, "3d_lattice");

      wb.activeLayoutAlgo = "radial_hub";
      const obsolete = scheduleWorkerLayoutAndRoutingSolve();
      assert.ok(obsolete.scheduled);
      setHeadlessTestSnapshot({ ...wb.SNAP, overview: overview("2") } as never);
      assert.equal(await obsolete.promise, null);
      assert.equal(wb.canonicalSpatialLayoutCache.has(obsolete.cacheKey), false);
    } finally {
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
      wb.activeViewPreset = preset;
      wb.activeViewMode = mode;
      wb.activeLayoutAlgo = algo;
    }
  });

  it("T3.2: ignores late dedicated Worker replies and cleans up synchronous postMessage failures", async () => {
    const previousWorker = globalThis.Worker;
    const previousWindow = globalThis.window;
    let request!: CanvasComputeWorkerRequest;
    let worker!: TestWorker;
    let failPost = false;
    class TestWorker {
      terminated = false;
      onmessage!: (event: { data: CanvasComputeWorkerResponse }) => void;
      constructor() { worker = this; }
      postMessage(msg: CanvasComputeWorkerRequest) {
        if (failPost) throw new Error("structured clone failed");
        request = msg;
      }
      terminate() { this.terminated = true; }
    }
    setWorkerLayoutNodeThresholdForTest(1);
    try {
      Object.assign(globalThis, { Worker: TestWorker, window: { location: { href: "https://localhost/" } } });
      const load = () => setHeadlessTestSnapshot(buildP3TestSnapshot(6, 4, 1) as never);
      load();
      const delayed = scheduleWorkerLayoutAndRoutingSolve();
      const lateReply = await handleCanvasComputeWorkerRequest(request);
      load();
      worker.onmessage({ data: lateReply });
      assert.equal(await delayed.promise, null);
      assert.equal(wb.pendingWorkerLayoutKey, null);
      failPost = true;
      assert.ok(await scheduleWorkerLayoutAndRoutingSolve().promise, "falls back to the local solver");
      assert.equal(getWorkerComputeStats().usedDedicatedWorker, false);
      failPost = false;
      load();
      const abandoned = scheduleWorkerLayoutAndRoutingSolve();
      invalidatePendingWorkerLayout();
      assert.ok(worker.terminated, "the failed post must not leave a phantom request holding this worker");
      assert.equal(await abandoned.promise, null);
    } finally {
      Object.assign(globalThis, { Worker: previousWorker, window: previousWindow });
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
    }
  });

  it("T3.2: rejects stale layout results but lets a fresh solve finish after the user takes over the camera", async () => {
    const view = getActiveCanvasViewHandle();
    const algo = wb.activeLayoutAlgo;
    const reveals: string[] = [];
    setActiveCanvasViewHandle({ reveal(target) { reveals.push(target.kind); return null; } });
    setWorkerLayoutNodeThresholdForTest(1);
    try {
      for (const action of ["none", "reveal", "selection", "document", "root", "branch", "scene"] as const) {
        const snap = buildP3TestSnapshot(6, 4, 2);
        setHeadlessTestSnapshot(snap as never);
        wb.activeLayoutAlgo = "dag_layered";
        const generation = wb.layoutSolveGeneration;
        reveals.length = 0;
        setSpatialLayoutAlgorithm("radial_hub", false);
        const job = waitForPendingWorkerLayoutSolve();
        if (action === "reveal") revealOnCanvas({ kind: "node", nodeId: "p3-n1" });
        if (action === "selection") setSingleCanvasNodeSelection("p3-n1");
        if (action === "document") setHeadlessTestSnapshot({ ...snap, active_file_path: "cases/p3-c2.md" } as never);
        if (action === "root") setHeadlessTestSnapshot({ ...snap, active_project_root: "/other" } as never);
        if (action === "branch") setHeadlessTestSnapshot({ ...snap, active_branch_id: "what-if/other" } as never);
        if (action === "scene") setHeadlessTestSnapshot({ ...snap, scene: { ...snap.scene, edges: [...snap.scene.edges] } } as never);
        const stale = action === "root" || action === "branch" || action === "scene";
        assert.equal(Boolean(await job), !stale, action);
        assert.equal(wb.layoutSolveGeneration, generation + (stale ? 0 : 1), action);
        assert.equal(wb.pendingWorkerLayoutKey, null);
        assert.deepEqual(reveals, action === "none" ? ["fit"] : action === "reveal" ? ["node"] : [], action);
      }
    } finally {
      setActiveCanvasViewHandle(view);
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setSingleCanvasNodeSelection(null);
      resetCausalWaveForTest();
      setHeadlessTestSnapshot(null);
      wb.activeLayoutAlgo = algo;
    }
  });

  it("T3.3: pre-solves 2D and 3D obstacle-avoiding routes in Worker so frame loop performs zero obstacle checks on layout switch", async () => {
    setWorkerLayoutNodeThresholdForTest(20);
    resetWorkerComputeStatsForTest();
    wb.canonicalSpatialLayoutCache.clear();
    wb.lastSettledSpatialLayoutByMode.clear();
    wb.edgeSplineSolveCache2D.clear();
    wb.edgeSplineSolveCache3D.clear();
    wb.edgeSplineControlCache2D.clear();
    wb.edgeSplineControlCache3D.clear();
    wb.customNodePosMap.clear();
    wb.customTerritoryOffsetMap.clear();
    resetSceneStaticCache();

    try {
      const snap = buildP3TestSnapshot(36, 54, 3);
      setHeadlessTestSnapshot(snap as never);

      // Test 2D Worker layout + route pre-solve
      wb.activeViewMode = "2d";
      wb.activeLayoutAlgo = "chronological";
      const job2d = scheduleWorkerLayoutAndRoutingSolve({
        mode: "2d",
        algo: "chronological",
      });
      assert.equal(job2d.scheduled, true);
      const res2d = await job2d.promise;
      assert.ok(res2d !== null);
      assert.equal(res2d!.solvedRoutes2D.length, 54);
      assert.ok(wb.edgeSplineSolveCache2D.size >= 54);

      const statsAfter2d = getWorkerComputeStats();
      assert.equal(statsAfter2d.lastSolvedRoutes2DCount, 54);

      // Render a 2D frame on the new layout: all 54 routes are read from the Worker cache and damped
      // with zero main-thread obstacle checks!
      const ctx2d = buildP3MockCtx2D();
      const frameTheme = stepFrameTheme("cosmos", 1 / 60);
      resetEdgeRoutingObstacleCheckCount();
      render2DWorkflowScene(ctx2d, frameTheme, 1.0, null, 1440, 900, null);
      assert.equal(
        getEdgeRoutingObstacleCheckCount(),
        0,
        "2D frame loop must perform 0 main-thread obstacle checks when Worker pre-solved routes",
      );

      // Test 3D Worker layout + route pre-solve
      wb.activeViewMode = "3d";
      wb.activeLayoutAlgo = "compact_matrix";
      const job3d = scheduleWorkerLayoutAndRoutingSolve({
        mode: "3d",
        algo: "compact_matrix",
      });
      assert.equal(job3d.scheduled, true);
      const res3d = await job3d.promise;
      assert.ok(res3d !== null);
      assert.equal(res3d!.solvedRoutes3D.length, 54);
      assert.ok(wb.edgeSplineSolveCache3D.size >= 54);

      resetEdgeRoutingObstacleCheckCount();
      render3DIsometricSandboxScene(ctx2d, frameTheme, 1.0, 1440, 900, null, null);
      assert.equal(
        getEdgeRoutingObstacleCheckCount(),
        0,
        "3D frame loop must perform 0 main-thread obstacle checks when Worker pre-solved routes",
      );

      // Direct `batchPreSolveEdgeRoutes` invocation check
      const directLayout = computeProjectSpatialLayout({ mode: "2d", algo: "dag_layered" });
      const directRoutes = batchPreSolveEdgeRoutes({
        projectId: snap.active_project_id,
        mode: "2d",
        algo: "dag_layered",
        activeBranchId: "main",
        includeAllWhatIfBranches: false,
        territories: directLayout.territories,
        nodeOffsets: directLayout.nodeOffsets,
        sceneNodes: snap.scene.nodes,
        sceneEdges: snap.scene.edges,
      });
      assert.equal(directRoutes.solvedRoutes2D.length, 54);
      assert.equal(directRoutes.solvedRoutes2D[0][1].settled, true);
      assert.equal(directRoutes.solvedRoutes2D[0][1].workerAlgo, "dag_layered");
      assert.ok(directRoutes.solvedRoutes2D[0][1].workerOffsets !== undefined);

      for (const mode of ["2d", "3d"] as const) {
        const layout = computeProjectSpatialLayout({ mode, algo: "dag_layered" });
        const deferred = batchPreSolveEdgeRoutes({
          projectId: snap.active_project_id, mode, algo: "dag_layered",
          activeBranchId: "main", includeAllWhatIfBranches: false,
          territories: layout.territories, nodeOffsets: layout.nodeOffsets,
          sceneNodes: snap.scene.nodes, sceneEdges: snap.scene.edges, maxRouteSolveMs: 0,
        });
        const routes = mode === "2d" ? deferred.solvedRoutes2D : deferred.solvedRoutes3D;
        assert.equal(routes.length, snap.scene.edges.length, "every edge retains a provisional curve");
        for (const [, memo] of routes) {
          assert.equal(memo.settled, false);
          assert.equal(memo.geometryDigest, undefined);
          assert.equal(memo.workerAlgo, undefined);
        }
      }
    } finally {
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
      wb.activeViewMode = "3d";
      wb.activeLayoutAlgo = "dag_layered";
    }
  });

  it("T3.3: uses the volumetric solver for positions and the same semantic arch as the foreground", async () => {
    const preset = wb.activeViewPreset, mode = wb.activeViewMode, algo = wb.activeLayoutAlgo;
    setWorkerLayoutNodeThresholdForTest(1);
    try {
      for (const [semantic, solver] of [["compact_matrix", "3d_lattice"], ["radial_hub", "3d_force_galaxy"]] as const) {
        const snap = buildP3TestSnapshot();
        setHeadlessTestSnapshot(snap as never, { viewMode: "3d" });
        wb.activeViewPreset = "3d_space_iso";
        wb.activeLayoutAlgo = semantic;
        const result = await scheduleWorkerLayoutAndRoutingSolve({ maxRouteSolveMs: Infinity }).promise;
        assert.equal(result?.algo, solver);
        assert.equal(result.solvedRoutes3D.length, snap.scene.edges.length);
        if (semantic === "radial_hub") {
          assert.ok(result.solvedRoutes3D.some(([, memo]) => memo.target.lateralShift !== 0));
        }
        resetEdgeRoutingObstacleCheckCount();
        const scene = prepareSandboxScene3D(snap as never);
        placeSandboxNodes3D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
        const frame = routeSandboxEdges3D(snap as never, scene, {
          canvasRect3d: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 },
          sdfScene: { denseMotion: false },
        } as never);
        assert.equal(frame.preparedEdges3d.length, snap.scene.edges.length);
        assert.equal(getEdgeRoutingObstacleCheckCount(), 0);
        assert.ok(frame.preparedEdges3d.every(edge => edge.edgeMeta.anim3d.memo?.workerAlgo === semantic));
      }
    } finally {
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
      wb.activeViewPreset = preset;
      wb.activeViewMode = mode;
      wb.activeLayoutAlgo = algo;
    }
  });

  it("reuses settled 2D cross-document bundle controls on zoom and rechecks a moved obstacle", (t) => {
    const { zoom, activeViewMode, activeViewPreset, activeEdgeIntensity } = wb;
    const snap = buildP3TestSnapshot(5, 2, 2);
    snap.active_project_id = "bundle-zoom";
    snap.scene.edges[0].target_id = "#p3-n2";
    Object.assign(snap.scene.edges[1], { source_id: "#p3-n3", target_id: "#p3-n4" });
    const corridor = t.mock.method(UniformSpatialGrid.prototype, "queryCorridor");
    // Only trunk clearance uses a 32-unit corridor. Base splines have their own solve budget.
    const checks = () => corridor.mock.calls.filter((call) => call.arguments[8] === 32).length;
    try {
      setHeadlessTestSnapshot(snap as never, { viewMode: "2d", canvasScopeMode: "project" });
      wb.activeEdgeIntensity = "focus_reactive";
      wb.zoom = 0.92;
      const scene = prepareWorkflowScene2D(snap as never);
      placeWorkflowNodes2D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
      const positions = [[0, 0], [900, 0], [0, 160], [900, 160], [450, 400]];
      const nodes = scene.placedNodesByMappedIdx;
      positions.forEach(([wx, wy], i) => Object.assign(nodes[i]!, { wx, wy, temporalPresence: 1 }));
      const controls = () => routeWorkflowEdges2D(snap as never, scene).preparedEdges2d
        .map(({ c1x, c1y, c2x, c2y }) => [c1x, c1y, c2x, c2y]);
      for (let i = 0; i < 5; i++) controls();
      const resting = controls();
      const initial = checks();
      assert.equal(resting.length, 2);
      assert.ok(initial > 0);
      for (const scale of [0.1, 0.01, 0.001, 0.92]) {
        wb.zoom = scale;
        assert.deepEqual(controls(), resting);
      }
      assert.equal(checks(), initial);
      nodes[4]!.wy = 80;
      assert.notDeepEqual(controls(), resting);
      assert.ok(checks() > initial);
    } finally {
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
      Object.assign(wb, { zoom, activeViewMode, activeViewPreset, activeEdgeIntensity });
    }
  });

  it("1,000-node 2D keeps lifted ports attached and rechecks only affected bundle corridors on drag", (t) => {
    const { zoom, targetZoom, activeViewMode, activeViewPreset, activeEdgeIntensity, activeLayoutAlgo } = wb;
    const { hoveredNodeId, edgeHighlightMixMap } = wb;
    const snap = buildP3TestSnapshot(1000, 2, 2);
    snap.active_project_id = "bundle-drag-dense";
    snap.scene.edges[0].target_id = "#p3-n2";
    Object.assign(snap.scene.edges[1], { source_id: "#p3-n3", target_id: "#p3-n4" });
    const grid = t.mock.method(UniformSpatialGrid.prototype, "rebuild");
    const corridor = t.mock.method(UniformSpatialGrid.prototype, "queryCorridor");
    const checks = () => corridor.mock.calls.filter(call => call.arguments[8] === 32).length;
    try {
      setHeadlessTestSnapshot(snap as never, { viewMode: "2d", canvasScopeMode: "project" });
      wb.hoveredNodeId = null;
      wb.edgeHighlightMixMap = new Map();
      wb.activeEdgeIntensity = "focus_reactive";
      wb.activeLayoutAlgo = "dag_layered";
      wb.zoom = wb.targetZoom = 0.5;
      const prepare = () => {
        const scene = prepareWorkflowScene2D(snap as never);
        placeWorkflowNodes2D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
        const positions = [[0, 0], [900, 0], [0, 160], [900, 160], [450, 400]];
        scene.placedNodesByMappedIdx.forEach((node, i) => {
          const [wx, wy] = positions[i] ?? [4000, i * 120];
          Object.assign(node!, { wx, wy, nodeWy: wy, temporalPresence: 1, hoverLift: 0 });
        });
        return scene;
      };
      let scene = prepare();
      const nodes = scene.placedNodesByMappedIdx;
      const route = () => routeWorkflowEdges2D(snap as never, scene).preparedEdges2d
        .sort((a, b) => a.orderIdx - b.orderIdx);
      const move = (i: number, y: number) => Object.assign(nodes[i]!, { wy: y, nodeWy: y });
      for (let i = 0; i < 5; i++) route();
      const resting = route();
      assert.equal(resting.length, 2);
      const start = checks();
      const builds = grid.mock.callCount();
      assert.ok(start > 0);
      // The source lifts while the target enters from below. Only their own tangents move.
      Object.assign(nodes[0]!, { wy: -6.5, hoverLift: 6.5 });
      nodes[1]!.wy = 4;
      const lifted = route();
      assert.equal(grid.mock.callCount(), builds);
      assert.equal(lifted[0].sy, resting[0].sy - 6.5);
      assert.equal(lifted[0].c1y, resting[0].c1y - 6.5);
      assert.equal(lifted[0].ty, resting[0].ty + 4);
      assert.equal(lifted[0].c2y, resting[0].c2y + 4);
      assert.equal(lifted[1].c1y, resting[1].c1y);
      Object.assign(nodes[0]!, { wy: 0, hoverLift: 0 });
      nodes[1]!.wy = 0;

      move(4, 550);
      route();
      assert.equal(checks(), start, "a distant drag should reuse both checked curves");
      move(4, 80);
      route();
      const blocked = checks();
      assert.ok(blocked > start, "the new obstacle position must invalidate clearance");
      move(4, 550);
      route();
      const cleared = checks();
      assert.ok(cleared > blocked, "the old obstacle position must invalidate clearance");
      move(0, -40);
      const dragged = route();
      assert.notEqual(dragged[0].sy, resting[0].sy);
      assert.equal(checks(), cleared + 2, "both members follow a changed trunk");
      move(4, 650);
      move(5, 900);
      route();
      assert.equal(checks(), cleared + 4, "multiple changes require a fresh pass");
      wb.activeLayoutAlgo = "chronological";
      scene = prepare();
      route();
      assert.equal(checks(), cleared + 6, "another layout must not inherit checked curves");
    } finally {
      Object.assign(wb, { hoveredNodeId, edgeHighlightMixMap });
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
      Object.assign(wb, { zoom, targetZoom, activeViewMode, activeViewPreset, activeEdgeIntensity, activeLayoutAlgo });
    }
  });

  it("dense 2D zoom, pan and hover changes keep checked background bundles until input settles", () => {
    const { zoom, targetZoom, cameraIsMoving, hoveredNodeId, activeViewMode, activeViewPreset, activeEdgeIntensity } = wb;
    const snap = buildP3TestSnapshot(80, 2000, 2);
    snap.active_project_id = "bundle-zoom-dense";
    try {
      setHeadlessTestSnapshot(snap as never, { viewMode: "2d", canvasScopeMode: "project" });
      wb.hoveredNodeId = null;
      wb.cameraIsMoving = false;
      wb.activeEdgeIntensity = "focus_reactive";
      wb.zoom = wb.targetZoom = 0.01;
      const scene = prepareWorkflowScene2D(snap as never);
      placeWorkflowNodes2D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
      scene.placedNodesByMappedIdx.forEach((node, i) => {
        if (node) Object.assign(node, { wx: (i % 2) * 30000, wy: (i >> 1) * 120, nodeWy: (i >> 1) * 120, temporalPresence: 1 });
      });
      const route = () => routeWorkflowEdges2D(snap as never, scene).preparedEdges2d;
      const wire = route().find(item => item.bundleMix > 0.5 && !item.isEdgeHighlighted)!;
      const anim = wire.edgeMeta.anim2d;
      // A background spline is still easing from a different layout.
      anim.memo!.settled = false;
      const moving = { ...anim.offsets!, dC1x: anim.offsets!.dC1x + 500 };
      anim.offsets = moving;
      wb.targetZoom = 0.005;
      const held = route().find(item => item.orderIdx === wire.orderIdx)!;
      assert.equal(anim.offsets, moving);
      assert.equal(held.c1x, wire.c1x);
      wb.zoom = wb.targetZoom;
      wb.cameraIsMoving = true;
      const panned = route().find(item => item.orderIdx === wire.orderIdx)!;
      assert.equal(anim.offsets, moving);
      assert.equal(panned.c1x, wire.c1x);
      wb.cameraIsMoving = false;
      const other = scene.placedNodesByMappedIdx.find(node => node && node !== wire.s && node !== wire.tNode);
      wb.hoveredNodeId = other!.meta.selectionKey;
      route();
      assert.equal(anim.offsets, moving);
      route();
      assert.notEqual(anim.offsets, moving, "a stationary hover must not starve background routing");
    } finally {
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
      Object.assign(wb, { zoom, targetZoom, cameraIsMoving, hoveredNodeId, activeViewMode, activeViewPreset, activeEdgeIntensity });
    }
  });

  it("rebuilds the 2D obstacle grid when colocated timeline cards swap presence", () => {
    const { activeViewPreset, activeViewMode } = wb;
    const snap = buildP3TestSnapshot(4, 1, 1);
    snap.active_project_id = "coincident-timeline";
    try {
      setHeadlessTestSnapshot(snap as never, { viewMode: "2d" });
      const scene = prepareWorkflowScene2D(snap as never);
      placeWorkflowNodes2D(stepFrameTheme("cosmos", 1 / 60), null, null, scene);
      const a = scene.placedNodesByMappedIdx[2]!;
      const b = scene.placedNodesByMappedIdx[3]!;
      const obstacleIds = () => routeWorkflowEdges2D(snap as never, scene).sceneCardObstacles2D.map(box => box.id);
      Object.assign(a, { wx: b.wx, wy: b.wy, restCardW: b.restCardW, restCardH: b.restCardH, temporalPresence: 1 });
      b.temporalPresence = 0.1;
      assert.ok(obstacleIds().includes(a.meta.selectionKey));
      a.temporalPresence = 0.1;
      b.temporalPresence = 1;
      const ids = obstacleIds();
      assert.ok(ids.includes(b.meta.selectionKey) && !ids.includes(a.meta.selectionKey));
    } finally {
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
      Object.assign(wb, { activeViewPreset, activeViewMode });
    }
  });

  it("T3.3: a step sharing a mainline endpoint ID still obstructs its wire in both renderers and Worker", () => {
    const preset = wb.activeViewPreset, mode = wb.activeViewMode, algo = wb.activeLayoutAlgo;
    const snap = buildP3TestSnapshot(2, 1, 1);
    snap.active_project_id = "route-twin";
    const branch = "what-if/twin";
    const step = { ...snap.scene.nodes[0], branch_id: branch, is_branch_step: true };
    snap.scene.nodes.push(step);
    snap.overview.branches.push(branch);
    const offsets = new Map([
      ["p3-n1::main", { dx: 0, dy: 0 }],
      ["p3-n2::main", { dx: 640, dy: 0 }],
      [nodeSelectionKey(step.node_id, branch), { dx: 320, dy: 0 }],
    ]);
    const territory = { case_id: "p3-c1", kind: "case", title: "Case", rel_path: snap.active_file_path, originX: 0, originY: 0 };
    const solve = (mode: "2d" | "3d") => batchPreSolveEdgeRoutes({
      projectId: snap.active_project_id, mode, algo: "dag_layered", activeBranchId: "main",
      includeAllWhatIfBranches: true, territories: new Map([[territory.case_id, territory]]),
      nodeOffsets: offsets, sceneNodes: snap.scene.nodes, sceneEdges: snap.scene.edges,
    });
    const position = (item: { meta: { nodeKey: string }; wx: number; wy: number; temporalPresence: number }) => {
      const offset = offsets.get(item.meta.nodeKey)!;
      item.wx = offset.dx;
      item.wy = offset.dy;
      item.temporalPresence = 1;
    };
    try {
      wb.activeLayoutAlgo = "dag_layered";
      setHeadlessTestSnapshot(snap as never, { viewMode: "2d", showAllWhatIf: true });
      const theme = stepFrameTheme("cosmos", 1 / 60);
      const workflow = prepareWorkflowScene2D(snap as never);
      placeWorkflowNodes2D(theme, null, null, workflow);
      for (const node of workflow.placedNodesByMappedIdx) if (node) position(node);
      const edges2d = routeWorkflowEdges2D(snap as never, workflow);
      const memo2d = solve("2d").solvedRoutes2D[0]![1];
      assert.ok(Math.abs(memo2d.workerOffsets!.dC1y) > 40);
      assert.equal(edges2d.preparedEdges2d[0]!.edgeMeta.anim2d.memo?.geometryDigest, memo2d.geometryDigest);
      assert.deepEqual(edges2d.preparedEdges2d[0]!.edgeMeta.anim2d.memo?.ctrl, memo2d.ctrl);

      setHeadlessTestSnapshot(snap as never, { viewMode: "3d", showAllWhatIf: true });
      const sandbox = prepareSandboxScene3D(snap as never);
      placeSandboxNodes3D(theme, null, null, sandbox);
      for (const node of sandbox.placedNodesByMappedIdx) if (node) { position(node); node.wz = 0; }
      const edges3d = routeSandboxEdges3D(snap as never, sandbox, {
        canvasRect3d: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 },
        sdfScene: { denseMotion: false },
      } as never);
      const memo3d = solve("3d").solvedRoutes3D[0]![1];
      assert.deepEqual(edges3d.preparedEdges3d[0]!.edgeMeta.anim3d.memo?.target, memo3d.target);
      offsets.get(nodeSelectionKey(step.node_id, branch))!.dy = 400;
      assert.ok(memo3d.target.archLiftZ > solve("3d").solvedRoutes3D[0]![1].target.archLiftZ);
      assert.equal(solve("2d").solvedRoutes2D[0]![1].workerOffsets!.dC1y, 0);
    } finally {
      resetSceneStaticCache();
      setHeadlessTestSnapshot(null);
      wb.activeViewPreset = preset;
      wb.activeViewMode = mode;
      wb.activeLayoutAlgo = algo;
    }
  });

  it("T3.3: a Worker route only belongs to its original layout, even with unchanged edge keys and algorithm", async () => {
    const padding = wb.activeTerritoryPadding;
    const algo = wb.activeLayoutAlgo;
    const view = wb.activeViewMode;
    const preset = wb.activeViewPreset;
    setWorkerLayoutNodeThresholdForTest(20);
    try {
      const ctx = buildP3MockCtx2D();
      const theme = stepFrameTheme("cosmos", 1 / 60);
      wb.activeLayoutAlgo = "compact_matrix";
      for (const mode of ["2d", "3d"] as const) {
        for (const change of ["nodes", "edges", "padding"] as const) {
          const snap = buildP3TestSnapshot();
          wb.activeTerritoryPadding = "standard";
          setHeadlessTestSnapshot(snap as never, { viewMode: mode });
          const result = await scheduleWorkerLayoutAndRoutingSolve({ mode }).promise;
          assert.ok(result);
          const render = (current: typeof snap) => {
            if (mode === "2d") render2DWorkflowScene(ctx, theme, 1, null, 1440, 900, null);
            else render3DIsometricSandboxScene(ctx, theme, 1, 1440, 900, null, null);
            const scene = getOrBuildSceneStatic(current as never, mode);
            return scene.staticEdges.map(edge => mode === "2d" ? edge.anim2d.memo : edge.anim3d.memo);
          };
          assert.ok(render(snap).some(memo => memo?.workerAlgo), `${mode} uses its own pre-solve`);
          const next = { ...snap, scene: { ...snap.scene } };
          if (change === "nodes") next.scene.nodes = [...snap.scene.nodes].reverse();
          if (change === "edges") next.scene.edges = [...snap.scene.edges].reverse();
          if (change === "padding") wb.activeTerritoryPadding = "wide";
          setHeadlessTestSnapshot(next as never, { viewMode: mode });
          const memos = render(next);
          assert.ok(memos.some(Boolean), "new scene still routes visible edges");
          assert.ok(memos.every(memo => !memo?.workerAlgo), `${mode} drops stale pre-solve after replacing ${change}`);
        }
      }
    } finally {
      setWorkerLayoutNodeThresholdForTest(null);
      resetWorkerComputeStatsForTest();
      setHeadlessTestSnapshot(null);
      wb.activeViewMode = view;
      wb.activeViewPreset = preset;
      wb.activeTerritoryPadding = padding;
      wb.activeLayoutAlgo = algo;
    }
  });

  it("suspends built-in rendering, hit boxes, and prewarm while a non-builtin view is active without refitting on resume", () => {
    const prevRaf = (globalThis as any).requestAnimationFrame;
    const prevResizeObserver = (globalThis as any).ResizeObserver;
    const prevViewId = wb.activeCanvasViewId;
    const prevPanX = wb.panX;
    const prevPanY = wb.panY;
    const prevZoom = wb.zoom;
    const prevTargetPanX = wb.targetPanX;
    const prevTargetPanY = wb.targetPanY;
    const prevTargetZoom = wb.targetZoom;

    let scheduledRaf: ((nowMs?: number) => void) | null = null;
    let drawOpCount = 0;

    try {
      resetGlobalCanvasWakeForTest();
      (globalThis as any).ResizeObserver = undefined;
      (globalThis as any).requestAnimationFrame = (cb: (nowMs?: number) => void) => {
        scheduledRaf = cb;
        return 1;
      };

      const snap = buildP3TestSnapshot(8, 8, 2);
      setHeadlessTestSnapshot(snap as never);
      wb.panX = -210;
      wb.panY = 145;
      wb.zoom = 1.35;
      wb.targetPanX = -210;
      wb.targetPanY = 145;
      wb.targetZoom = 1.35;
      wb.activeCanvasViewId = "ext.board-view";

      wb.renderedNodeHitBoxes.push({
        nodeId: "n0",
        branchId: "main",
        caseId: "c0",
        x1: 0,
        y1: 0,
        x2: 10,
        y2: 10,
      } as any);
      clearRenderedCanvasHitBoxes();
      assert.equal(wb.renderedNodeHitBoxes.length, 0);

      const canvas = {
        width: 800,
        height: 600,
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      } as unknown as HTMLCanvasElement;
      const ctx = new Proxy(
        {},
        {
          get: (_target, prop) => {
            if (prop === "canvas") return canvas;
            return () => {
              drawOpCount++;
            };
          },
        },
      ) as unknown as CanvasRenderingContext2D;

      startCanvasFrameLoop(canvas, ctx, { hoveredNodeId: null } as any);
      const first = scheduledRaf as ((nowMs?: number) => void) | null;
      assert.ok(first, "frame loop schedules rAF");
      scheduledRaf = null;
      first(16);
      assert.equal(
        scheduledRaf,
        null,
        "suspended built-in loop stops scheduling rAF while non-builtin view is active",
      );

      assert.equal(drawOpCount, 0, "suspended built-in loop performs 0 draw ops");
      assert.equal(wb.renderedNodeHitBoxes.length, 0, "suspended loop emits 0 hit boxes");
      assert.equal(prewarmInactiveViewDimension(), null, "inactive view prewarm skips when suspended");

      // Returning to built-in wakes rAF and keeps the user's exact viewport without any refit
      wb.activeCanvasViewId = "builtin";
      wakeCanvasFrameLoop(32);
      assert.ok(scheduledRaf, "waking on return to built-in view reschedules rAF");
      assert.equal(wb.panX, -210);
      assert.equal(wb.panY, 145);
      assert.equal(wb.zoom, 1.35);
      assert.ok(prewarmInactiveViewDimension() !== null);
    } finally {
      resetGlobalCanvasWakeForTest();
      setHeadlessTestSnapshot(null);
      wb.renderedNodeHitBoxes.length = 0;
      wb.activeCanvasViewId = prevViewId;
      wb.panX = prevPanX;
      wb.panY = prevPanY;
      wb.zoom = prevZoom;
      wb.targetPanX = prevTargetPanX;
      wb.targetPanY = prevTargetPanY;
      wb.targetZoom = prevTargetZoom;
      if (prevRaf === undefined) delete (globalThis as any).requestAnimationFrame;
      else (globalThis as any).requestAnimationFrame = prevRaf;
      if (prevResizeObserver === undefined) delete (globalThis as any).ResizeObserver;
      else (globalThis as any).ResizeObserver = prevResizeObserver;
    }
  });
});

describe("Canvas entity avatar RGBA8 atlas, instanced pass, and SceneStatic entity metadata", () => {
  it("packs RGBA8 tiles with opaque #0d0d0c gutters, enforces per-frame upload budget & LRU eviction, and recovers on context loss", async () => {
    const {
      CanvasAvatarAtlas,
      CanvasGlAvatarPass,
      MAX_NEW_AVATAR_UPLOADS_PER_FRAME,
    } = await import("./gl/avatarPass.ts");
    const {
      ENTITY_AVATAR_TILE_PX,
      injectEntityAvatarBitmapForTest,
      resetEntityAvatarBitmapCacheForTest,
    } = await import("./entityAvatarBitmapCache.ts");
    const {
      resetEntityAvatarStoreForTest,
      setEntityAvatarSelection,
    } = await import("../sidebar/entityAvatarStore.ts");

    resetEntityAvatarBitmapCacheForTest();
    resetEntityAvatarStoreForTest();
    try {
      const uploads: Array<{ x: number; y: number; w: number; h: number; pixels: Uint8Array }> = [];
      let drawInstancedCalls = 0;
      const mockGl = createMockWebGL2Context();
      (mockGl as unknown as { pixelStorei: () => void }).pixelStorei = () => {};
      (mockGl as unknown as {
        texSubImage2D: (
          target: number,
          level: number,
          xoff: number,
          yoff: number,
          w: number,
          h: number,
          fmt: number,
          type: number,
          pixels: Uint8Array,
        ) => void;
      }).texSubImage2D = (_t, _l, x, y, w, h, _f, _ty, pixels) => {
        uploads.push({ x, y, w, h, pixels: new Uint8Array(pixels) });
      };
      const origDraw = mockGl.drawArraysInstanced.bind(mockGl);
      mockGl.drawArraysInstanced = (mode, first, count, instanceCount) => {
        drawInstancedCalls++;
        origDraw(mode, first, count, instanceCount);
      };

      // 2x2 grid (cellPx = 50 -> atlasSize = 100 -> 4 slots max) with budget = 2 uploads/frame
      const atlas = new CanvasAvatarAtlas(100, ENTITY_AVATAR_TILE_PX, 1, 2);
      const makeSolidRgba = (r: number, g: number, b: number) => {
        const px = new Uint8Array(ENTITY_AVATAR_TILE_PX * ENTITY_AVATAR_TILE_PX * 4);
        for (let i = 0; i < px.length; i += 4) {
          px[i] = r;
          px[i + 1] = g;
          px[i + 2] = b;
          px[i + 3] = 255;
        }
        return px;
      };

      for (const [idx, name] of ["Alice", "Bob", "Carol", "Dave", "Eve"].entries()) {
        injectEntityAvatarBitmapForTest(
          "proj-avatar",
          name,
          makeSolidRgba(40 + idx * 30, 120, 200),
          ENTITY_AVATAR_TILE_PX,
        );
      }

      atlas.beginFrame();
      const sAlice = atlas.getOrUploadSlot(mockGl, "proj-avatar", "Alice");
      const sBob = atlas.getOrUploadSlot(mockGl, "proj-avatar", "Bob");
      const sCarolDeferred = atlas.getOrUploadSlot(mockGl, "proj-avatar", "Carol");
      assert.ok(sAlice && sBob, "first two entities upload within frame budget");
      assert.equal(sCarolDeferred, null, "third new upload defers past per-frame budget");
      assert.equal(atlas.getUploadsThisFrame(), 2);
      assert.equal(uploads.length, 2);
      // Verify 1px #0d0d0c gutter corner and opaque center texel
      assert.equal(uploads[0]!.w, ENTITY_AVATAR_TILE_PX + 2);
      assert.equal(uploads[0]!.h, ENTITY_AVATAR_TILE_PX + 2);
      assert.equal(uploads[0]!.pixels[0], 13);
      assert.equal(uploads[0]!.pixels[1], 13);
      assert.equal(uploads[0]!.pixels[2], 12);
      assert.equal(uploads[0]!.pixels[3], 255);

      // Frame 2: touch Alice (making Bob LRU), upload Carol & Dave -> atlas full (4 slots)
      atlas.beginFrame();
      assert.equal(atlas.getOrUploadSlot(mockGl, "proj-avatar", "Alice")?.slotIndex, sAlice!.slotIndex);
      assert.ok(atlas.getOrUploadSlot(mockGl, "proj-avatar", "Carol"));
      assert.ok(atlas.getOrUploadSlot(mockGl, "proj-avatar", "Dave"));
      assert.equal(atlas.getSlotCount(), 4);

      // Frame 3: uploading Eve evicts LRU slot (Bob)
      atlas.beginFrame();
      const sEve = atlas.getOrUploadSlot(mockGl, "proj-avatar", "Eve");
      assert.ok(sEve, "5th entity uploads by evicting LRU slot");
      assert.equal(sEve!.slotIndex, sBob!.slotIndex, "evicted Bob (LRU) rather than touched Alice");
      assert.equal(atlas.getSlotCount(), 4);

      // Context loss resets slots cleanly
      atlas.resetGlHandles();
      assert.equal(atlas.getSlotCount(), 0);

      // Instanced pass flushes both textured and placeholder avatars in one draw call
      const { sharedCanvasAvatarAtlas } = await import("./gl/avatarPass.ts");
      sharedCanvasAvatarAtlas.resetGlHandles();
      sharedCanvasAvatarAtlas.beginFrame();
      const pass = new CanvasGlAvatarPass();
      pass.enqueueAvatar(mockGl, {
        wx: 10,
        wy: 20,
        size: 13.5,
        radius: 3.5,
        borderColor: "rgba(255, 255, 255, 0.14)",
        borderWidth: 1,
        alpha: 0.9,
        projectId: "proj-avatar",
        entityName: "Alice",
      });
      pass.enqueueAvatar(mockGl, {
        wx: 28,
        wy: 20,
        size: 13.5,
        radius: 3.5,
        borderColor: "rgba(255, 255, 255, 0.14)",
        borderWidth: 1,
        alpha: 0.9,
        projectId: "proj-avatar",
        entityName: "PendingNotDecodedYet",
      });
      assert.equal(pass.getQueuedCount(), 2);
      assert.equal(
        pass.flush(mockGl, { viewportW: 800, viewportH: 600, dpr: 1, panX: 0, panY: 0, zoom: 1 }),
        1,
      );
      assert.equal(drawInstancedCalls, 1, "all avatars batch into a single instanced draw call");
      assert.equal(pass.getQueuedCount(), 0);
      assert.ok(MAX_NEW_AVATAR_UPLOADS_PER_FRAME >= 1);

      // Updating avatar selection changes the lookup key for subsequent frames without touching SceneStatic
      setEntityAvatarSelection("proj-avatar", "Alice", { styleId: "rings", presetSeed: "ks-preset-01" });
      pass.resetGlHandles();
      sharedCanvasAvatarAtlas.resetGlHandles();
    } finally {
      resetEntityAvatarBitmapCacheForTest();
      resetEntityAvatarStoreForTest();
    }
  });

  it("precomputes NodeStaticMeta.entities in SceneStatic and orders active spotlight entity first without mutating", async () => {
    const { getOrBuildSceneStatic, orderNodeEntitiesForDisplay } = await import("./sceneStatic.ts");
    const snap = {
      revisions: { scene: 7, files: 1, mutations: 1, config: 1, tray: 1 },
      active_project_id: "proj-entities-static",
      projects: [{ project_id: "proj-entities-static", name: "Static", mode: "decision_os", case_count: 1 }],
      active_dimension: "2d" as const,
      active_theme_id: "cosmos",
      active_branch_id: "main",
      show_what_if_overlay: true,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c1.md",
      active_file_content: "# C1",
      vault_files: [{ rel_path: "cases/c1.md", id: "c1", title: "Case 1", kind: "case" }],
      entity_names: ["Alice", "Bob", "Carol"],
      overview: {
        total_cases: 1,
        active_nodes: 2,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main", "what-if/alt"],
        recent_mutations: [],
      },
      scene: {
        nodes: [
          {
            node_id: "#n1",
            branch_id: "main",
            case_id: "c1",
            track: "core",
            rank: 1,
            kind: "fact",
            class: "evidence",
            status: "active",
            mesh_shape: "cube",
            event_time: "2026-06-01",
            recorded_at: "2026-06-01",
            invalidated_at: null,
            content: "Main node @Alice @Bob @Carol",
            line_number: 5,
            pos_2d: { x: 0, y: 0, z: 0 },
            pos_2_5d: { x: 0, y: 0, z: 0 },
            pos_3d: { x: 0, y: 0, z: 0 },
          },
          {
            node_id: "#w1",
            branch_id: "what-if/alt",
            case_id: "c1",
            track: "alt",
            rank: 1,
            kind: "fact",
            class: "evidence",
            status: "active",
            mesh_shape: "cube",
            event_time: "2026-06-02",
            recorded_at: "2026-06-02",
            invalidated_at: null,
            content: "Branch node mentions @Carol only",
            line_number: 6,
            pos_2d: { x: 200, y: 0, z: 0 },
            pos_2_5d: { x: 200, y: 0, z: 0 },
            pos_3d: { x: 200, y: 0, z: 0 },
          },
        ],
        edges: [],
        entity_ribbons: {
          Alice: { entity_name: "Alice", node_ids: ["#n1"] },
          Bob: { entity_name: "Bob", node_ids: ["#n1"] },
          Carol: { entity_name: "Carol", node_ids: ["#n1"] },
        },
      },
    } as any;

    const prevShowAll = wb.showAllWhatIfBranches;
    wb.showAllWhatIfBranches = true;
    setHeadlessTestSnapshot(snap, { viewMode: "2d" });
    try {
      const sceneStatic = getOrBuildSceneStatic(snap, "2d");
      const n1Entities = sceneStatic.nodeStaticByKey.get("n1::main")?.entities ?? [];
      const w1Entities = sceneStatic.nodeStaticByKey.get("w1::what-if/alt")?.entities ?? [];
      assert.deepEqual(n1Entities, ["Alice", "Bob", "Carol"]);
      assert.deepEqual(w1Entities, ["Carol"], "what-if node resolves entities via boundary-matched fallback");

      const ordered = orderNodeEntitiesForDisplay(n1Entities, "Carol");
      assert.deepEqual(ordered, ["Carol", "Alice", "Bob"]);
      assert.deepEqual(n1Entities, ["Alice", "Bob", "Carol"], "does not mutate cached SceneStatic array");

      // Repeated call reuses identical SceneStatic instance
      assert.strictEqual(getOrBuildSceneStatic(snap, "2d"), sceneStatic);
    } finally {
      wb.showAllWhatIfBranches = prevShowAll;
      setHeadlessTestSnapshot(null);
    }
  });
});

describe("Phase 2 HDR bloom, liquid-fiber edges, and anisotropic text atlas", () => {
  it("falls back cleanly to SDR when RGBA16F is absent and runs 4-level Dual-Kawase bloom when float FBOs exist", () => {
    const pass = new CanvasGlHdrBloomPass();
    const sdrGl = createMockWebGL2Context();

    // Without RGBA16F on the mock context, beginHdrScene is a safe SDR no-op
    assert.equal(pass.beginHdrScene(sdrGl, 1280, 800), false);
    assert.equal(pass.isHdrSupported(), false);
    assert.equal(sharedSdfStudioRenderer.isHdrOutputActive(), false);
    assert.equal(pass.resolveHdrScene(sdrGl), false);
    pass.resetGlHandles();

    // Build an RGBA16F-capable WebGL2 mock tracking fullscreen draws and FBO restoration
    const hdrGl = createMockWebGL2Context() as unknown as Record<string, unknown>;
    let drawCalls = 0;
    const boundFbos: Array<unknown> = [];
    hdrGl.RGBA16F = 0x881a;
    hdrGl.TEXTURE1 = 0x84c1;
    hdrGl.drawArrays = () => {
      drawCalls += 1;
    };
    hdrGl.bindFramebuffer = (_target: number, fbo: unknown) => {
      boundFbos.push(fbo);
    };
    const gl = hdrGl as unknown as WebGL2RenderingContext;

    const fakeOuterFbo = { tag: "transition-outer-fbo" } as unknown as WebGLFramebuffer;
    const prevTarget = sharedSdfStudioRenderer.getTargetFramebuffer();
    sharedSdfStudioRenderer.setTargetFramebuffer(fakeOuterFbo);
    try {
      assert.equal(pass.beginHdrScene(gl, 1280, 800), true);
      assert.equal(pass.isSceneCaptureActive(), true);
      assert.equal(pass.isHdrSupported(), true);
      assert.equal(sharedSdfStudioRenderer.isHdrOutputActive(), true);
      assert.notStrictEqual(sharedSdfStudioRenderer.getTargetFramebuffer(), fakeOuterFbo);

      assert.equal(pass.resolveHdrScene(gl, { bloomIntensity: 0.34 }), true);
      assert.equal(pass.isSceneCaptureActive(), false);
      assert.equal(sharedSdfStudioRenderer.isHdrOutputActive(), false);
      assert.strictEqual(
        sharedSdfStudioRenderer.getTargetFramebuffer(),
        fakeOuterFbo,
        "resolveHdrScene restores the saved outer target FBO (e.g. transitionPass)",
      );
      assert.strictEqual(boundFbos[boundFbos.length - 1], fakeOuterFbo);
      // 1 prefilter + 3 Dual-Kawase downsamples + 3 additive upsamples + 1 composite = 8 fullscreen draws
      assert.equal(drawCalls, 8);
      const diag = pass.getDiagnostics();
      assert.equal(diag.hdrSupported, true);
      assert.equal(diag.mipLevels, 4);
      assert.equal(diag.resolveCount, 1);

      // abortIfActive restores outer FBO and clears HDR output flag on abnormal exit
      assert.equal(pass.beginHdrScene(gl, 1280, 800), true);
      assert.equal(sharedSdfStudioRenderer.isHdrOutputActive(), true);
      pass.abortIfActive(gl);
      assert.equal(pass.isSceneCaptureActive(), false);
      assert.equal(sharedSdfStudioRenderer.isHdrOutputActive(), false);
      assert.strictEqual(sharedSdfStudioRenderer.getTargetFramebuffer(), fakeOuterFbo);
    } finally {
      pass.resetGlHandles();
      sharedSdfStudioRenderer.setTargetFramebuffer(prevTarget);
    }
  });

  it("includes arc-length dash mapping, continuous liquid-fiber pulses, and selective HDR radiance in edge and node shaders", () => {
    assert.match(EDGE_STRIP_VERTEX_SHADER, /evalArcLengthToT/);
    assert.match(EDGE_STRIP_VERTEX_SHADER, /a_pulseParams/);
    assert.match(EDGE_STRIP_VERTEX_SHADER, /STRIP_PARTICLE_SPEED/);
    assert.match(EDGE_STRIP_FRAGMENT_SHADER, /v_pulseParams/);
    assert.match(EDGE_STRIP_FRAGMENT_SHADER, /u_hdrOutput/);
    assert.match(EDGE_SPRITE_FRAGMENT_SHADER, /u_hdrOutput/);

    const shaders = buildSdfFragmentShaders([
      ...listSdfStyleModules("backdrop3d"),
      ...listSdfStyleModules("territory3d"),
      ...listSdfStyleModules("sculpture3d"),
    ]);
    assert.match(shaders.node, /u_hdrOutput/);
    assert.match(shaders.node, /hdrBoost/);
  });

  it("configures 1-level mipmaps + <=8x anisotropy on CanvasTextAtlas and syncs mipmaps lazily only when dirty", () => {
    const atlas = new CanvasTextAtlas(256, MAX_NEW_TEXT_BLOCKS_PER_FRAME);
    const mockGl = createMockWebGL2Context() as unknown as Record<string, unknown>;
    const texParams: Array<{ pname: number; param: number }> = [];
    let mipmapCalls = 0;

    mockGl.LINEAR_MIPMAP_LINEAR = 0x2703;
    mockGl.TEXTURE_MAX_LEVEL = 0x813d;
    mockGl.getExtension = (name: string) =>
      name === "EXT_texture_filter_anisotropic"
        ? {
            TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe,
            MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff,
          }
        : null;
    mockGl.getParameter = (pname: number) => (pname === 0x84ff ? 16 : 0);
    mockGl.texParameteri = (_target: number, pname: number, param: number) => {
      texParams.push({ pname, param });
    };
    mockGl.texParameterf = (_target: number, pname: number, param: number) => {
      texParams.push({ pname, param });
    };
    mockGl.generateMipmap = () => {
      mipmapCalls += 1;
    };

    const gl = mockGl as unknown as WebGL2RenderingContext;
    assert.ok(atlas.ensureTexture(gl));
    assert.equal(atlas.getMaxAnisotropy(), 8, "anisotropy clamps to 8x even on 16x hardware");
    assert.ok(
      texParams.some((p) => p.pname === 0x813d && p.param === 1),
      "TEXTURE_MAX_LEVEL pinned to 1 to prevent cross-tile bleed",
    );
    assert.ok(
      texParams.some((p) => p.pname === 0x84fe && p.param === 8),
      "anisotropy applied to text atlas texture",
    );

    // Initial texture init marks dirty once -> first sync generates mipmaps, second clean frame is a no-op
    atlas.syncMipmapsIfDirty(gl);
    assert.equal(mipmapCalls, 1);
    atlas.syncMipmapsIfDirty(gl);
    assert.equal(mipmapCalls, 1, "clean frames must not regenerate mipmaps");

    atlas.resetGlHandles();
  });
});

describe("Phase 3 architectural plinths, causal wave, status cleave, extrusion, and idle throttling", () => {
  it("compiles five distinct territory3d architectural plinth shaders with fwidth anti-aliasing", () => {
    const shaders = buildSdfFragmentShaders([
      ...listSdfStyleModules("backdrop3d"),
      ...listSdfStyleModules("territory3d"),
      ...listSdfStyleModules("sculpture3d"),
    ]);
    assert.equal(shaders.codes.territory3d.size, 5);
    assert.match(shaders.slab, /astrolabeRing/);
    assert.match(shaders.slab, /basaltGrain/);
    assert.doesNotMatch(shaders.slab, /minorContour|indexContour/);
    assert.match(shaders.slab, /twill/);
    assert.match(shaders.slab, /mortar/);
    assert.match(shaders.slab, /brushLine/);
  });

  it("propagates bounded multi-hop causal selection ripple waves and auto-expires cleanly", () => {
    resetCausalWaveForTest();
    try {
      const edges = [
        { source_id: "#u0", target_id: "#a" },
        { source_id: "#a", target_id: "#b" },
        { source_id: "#b", target_id: "#c" },
        { source_id: "#c", target_id: "#d" }, // hop 3 -> outside 2-hop cap
      ];
      let reads = 0;
      const measured = new Proxy(edges, {
        get(target, prop, receiver) {
          if (prop === Symbol.iterator) reads++;
          return Reflect.get(target, prop, receiver);
        },
      });
      prewarmCausalWaveIndex(measured);
      assert.equal(hasActiveCausalWave(10), false, "idle indexing must not emit a pulse");
      triggerCausalSelectionWave("#a", measured, 10.0);
      assert.equal(reads, 1, "the first pick reuses the raw directed index");
      assert.equal(hasActiveCausalWave(10.05), true);

      // Hop 0 edge (`a->b`) peaks immediately; hop 1 edge (`b->c`) waits for hop delay
      assert.ok(sampleCausalWaveEdgeEnergy("a", "b", 10.12) > 0.25);
      assert.equal(sampleCausalWaveEdgeEnergy("b", "a", 10.12), 0, "reverse wire has no pulse");
      assert.equal(sampleCausalWaveEdgeEnergy("b", "c", 10.12), 0);
      assert.ok(sampleCausalWaveEdgeEnergy("b", "c", 10.0 + CAUSAL_WAVE_HOP_DELAY_SEC + 0.14) > 0.15);
      assert.equal(sampleCausalWaveEdgeEnergy("c", "d", 10.6), 0, "hop 3 stays bounded");

      // Upstream 1-hop echo (`u0->a`) receives softer illumination; downstream nodes lift on arrival
      assert.ok(sampleCausalWaveEdgeEnergy("u0", "a", 10.18) > 0.1);
      assert.ok(sampleCausalWaveNodeEnergy("b", 10.28) > 0.2);

      // Wave auto-expires and clears internal maps
      assert.equal(hasActiveCausalWave(12.5), false);
      assert.equal(sampleCausalWaveEdgeEnergy("a", "b", 12.5), 0);

      // Large fan-out stays strictly bounded within CAUSAL_WAVE_MAX_EDGES / CAUSAL_WAVE_MAX_NODES
      const fanEdges = Array.from({ length: 120 }, (_, i) => ({
        source_id: "#root",
        target_id: `#leaf-${i}`,
      }));
      triggerCausalSelectionWave("#root", fanEdges, 20.0);
      let activeEdgeCount = 0;
      let activeNodeCount = 0;
      for (let i = 0; i < 120; i++) {
        if (sampleCausalWaveEdgeEnergy("root", `leaf-${i}`, 20.15) > 0) activeEdgeCount += 1;
        if (sampleCausalWaveNodeEnergy(`leaf-${i}`, 20.25) > 0) activeNodeCount += 1;
      }
      assert.equal(activeEdgeCount, CAUSAL_WAVE_MAX_EDGES);
      assert.ok(activeNodeCount <= CAUSAL_WAVE_MAX_NODES);
    } finally {
      resetCausalWaveForTest();
    }
  });

  it("triggers decaying statusFlash bursts on live falsified/stale/restored transitions", () => {
    const t0 = stepNodeTemporalTransition(undefined, true, "#10b981", 1 / 60, "active");
    assert.equal(t0.lastStatus, "active");
    assert.equal(t0.statusFlash, undefined);

    const falsified = stepNodeTemporalTransition(t0, true, "#f43f5e", 1 / 60, "falsified");
    assert.equal(falsified.lastStatus, "falsified");
    assert.equal(falsified.statusFlashKind, "falsified");
    assert.ok((falsified.statusFlash ?? 0) > 0.7);
    assert.ok(falsified.pulse > 0.7);

    const map = new Map([["n1::main", falsified]]);
    assert.equal(hasActiveNodeTemporalTransitions(map), true);

    // Step forward until settled
    let cur = falsified;
    for (let i = 0; i < 120; i++) {
      cur = stepNodeTemporalTransition(cur, true, "#f43f5e", 0.04, "falsified");
    }
    assert.equal(cur.statusFlash, undefined);
    assert.equal(cur.pulse, 0);
    map.set("n1::main", cur);
    assert.equal(hasActiveNodeTemporalTransitions(map), false);

    // Restoring back to active fires a restored flash
    const restored = stepNodeTemporalTransition(cur, true, "#10b981", 1 / 60, "active");
    assert.equal(restored.statusFlashKind, "restored");
    assert.ok((restored.statusFlash ?? 0) > 0.7);
  });

  it("stops idle/hidden rAF completely, runs ambient only on hover pulse, and wakes at 0ms latency", () => {
    resetGlobalCanvasWakeForTest();
    let wakeCalls = 0;
    const unsubscribe = subscribeCanvasWake(() => {
      wakeCalls += 1;
    });
    try {
      // Pure cadence check
      const hiddenDecision = evaluateCanvasFrameCadence({
        nowMs: 100,
        lastActivityMs: 0,
        lastRenderedMs: 0,
        hasRenderedFirstFrame: false,
        isHiddenOrCollapsed: true,
        isInteractingOrAnimating: true,
        stateDigestChanged: true,
      });
      assert.equal(hiddenDecision.mode, "hidden");
      assert.equal(hiddenDecision.shouldRender, false);
      assert.equal(hiddenDecision.shouldScheduleNextFrame, false);

      const ctrl = new CanvasIdleFrameController();
      // Frame 0 always renders actively
      const f0 = ctrl.evaluate({
        nowMs: 1000,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
      });
      assert.equal(f0.shouldRender, true);
      assert.equal(f0.shouldScheduleNextFrame, true);
      assert.equal(f0.mode, "active");

      // Within settle grace period -> active 60fps
      const f1 = ctrl.evaluate({
        nowMs: 1000 + IDLE_SETTLE_GRACE_MS - 100,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
      });
      assert.equal(f1.shouldRender, true);
      assert.equal(f1.shouldScheduleNextFrame, true);
      assert.equal(f1.mode, "active");

      // Past settle grace period with no hover pulse -> idle stops rAF completely
      const settledBase = 1000 + IDLE_SETTLE_GRACE_MS + 10;
      const fIdle = ctrl.evaluate({
        nowMs: settledBase,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
        hasAmbientAnimation: false,
      });
      assert.equal(fIdle.mode, "idle");
      assert.equal(fIdle.shouldRender, false);
      assert.equal(fIdle.shouldScheduleNextFrame, false);

      // Past settle grace period with active hover pulse -> ambient 15fps cadence
      const fSkip = ctrl.evaluate({
        nowMs: settledBase,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
        hasAmbientAnimation: true,
      });
      assert.equal(fSkip.mode, "ambient");
      assert.equal(fSkip.shouldRender, true, "first ambient tick after >66ms renders");
      assert.equal(fSkip.shouldScheduleNextFrame, true);

      const fSkip2 = ctrl.evaluate({
        nowMs: settledBase + 16,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
        hasAmbientAnimation: true,
      });
      assert.equal(fSkip2.mode, "ambient");
      assert.equal(fSkip2.shouldRender, false, "16ms after ambient render is skipped");
      assert.equal(fSkip2.shouldScheduleNextFrame, true);
      assert.ok(ctrl.getSkippedFrames() >= 1);

      const fAmbientTick = ctrl.evaluate({
        nowMs: settledBase + IDLE_AMBIENT_INTERVAL_MS + 2,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
        hasAmbientAnimation: true,
      });
      assert.equal(fAmbientTick.mode, "ambient");
      assert.equal(fAmbientTick.shouldRender, true, "renders once ambient interval elapses");
      assert.equal(fAmbientTick.shouldScheduleNextFrame, true);

      // Global wake notifies subscribers and snaps back to active 60fps immediately
      wakeCanvasFrameLoop(settledBase + IDLE_AMBIENT_INTERVAL_MS + 18);
      assert.equal(wakeCalls, 1);
      const fWake = ctrl.evaluate({
        nowMs: settledBase + IDLE_AMBIENT_INTERVAL_MS + 18,
        stateDigest: "v1",
        isHiddenOrCollapsed: false,
        isInteractingOrAnimating: false,
      });
      assert.equal(fWake.mode, "active");
      assert.equal(fWake.shouldRender, true);
      assert.equal(fWake.shouldScheduleNextFrame, true);

      // Hidden/collapsed suspends rendering and stops scheduling rAF completely
      const fHidden = ctrl.evaluate({
        nowMs: settledBase + IDLE_AMBIENT_INTERVAL_MS + 34,
        stateDigest: "v1",
        isHiddenOrCollapsed: true,
        isInteractingOrAnimating: true,
      });
      assert.equal(fHidden.mode, "hidden");
      assert.equal(fHidden.shouldRender, false);
      assert.equal(fHidden.shouldScheduleNextFrame, false);
    } finally {
      unsubscribe();
      resetGlobalCanvasWakeForTest();
    }
  });
});









