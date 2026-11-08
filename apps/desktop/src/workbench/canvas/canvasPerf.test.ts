import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  areRevisionsEqual,
  computeSnapshotUiDigest,
  pollSnapshotIfChanged,
} from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { orderItemsByCanvasLayerRank } from "./drawOrder.ts";
import { setHeadlessTestSnapshot } from "./headlessSnapshot.ts";
import { computeNodeCanvasLayerRank } from "./nodeRenderModel.ts";
import {
  getOrBuildSceneStatic,
  getSceneStaticBuildCount,
  resetSceneStaticCache,
} from "./sceneStatic.ts";
import { prepareSandboxScene3D } from "./sandbox3d/scene3d.ts";
import { prepareWorkflowScene2D } from "./workflow2d/scene2d.ts";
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
      setFrameSceneCounts(120, 240, 1000, 2000);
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
    assert.ok(html.includes('data-slot="badge-dot"'));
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
      vault_files: [{ rel_path: "cases/c1.md", id: "c1", title: "C1", kind: "case" }],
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

    // Highlighted entity change invalidates SceneStatic and populates entityHighlightSet
    snap.highlighted_entity = "@Alice";
    const sAfterEntity = getOrBuildSceneStatic(snap as never, "3d");
    assert.equal(getSceneStaticBuildCount(), 2);
    assert.equal(sAfterEntity.entityHighlightSet.has("f-01"), true);
    assert.equal(sAfterEntity.entityHighlightSet.has("d-02"), false);

    // Scrubber timestamp change invalidates SceneStatic
    snap.scrubber_timestamp = "2026-03-11";
    const sAfterScrub = getOrBuildSceneStatic(snap as never, "3d");
    assert.equal(getSceneStaticBuildCount(), 3);
    assert.equal(sAfterScrub.nodeStaticByKey.get("f-01::main")?.isReachedAtScrubber, true);
    assert.equal(sAfterScrub.nodeStaticByKey.get("d-02::main")?.isReachedAtScrubber, false);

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

    // Pre-sort by descending depth like 3D sortedModels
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
