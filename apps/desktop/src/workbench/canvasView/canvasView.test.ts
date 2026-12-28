// Reveal dispatcher (`docs/modules/canvas-engine.md`): every camera request outside the built-in canvas
// goes through `revealOnCanvas`, which hands it to the active canvas view.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  centerCameraOnNode,
  centerCameraOnTerritory,
  focusEntityThreadOnCanvas,
  focusTimelineSliceOnCanvas,
  focusWhatIfScenarioOnCanvas,
  resetCameraViewAndFit,
  restoreOrFitProjectCanvasViewport,
} from "../canvas/cameraFocus.ts";
import { setHeadlessTestSnapshot } from "../canvas/headlessSnapshot.ts";
import { KeystavePluginHost, defineKeystavePlugin, type CanvasRevealTarget as PluginRevealTarget, type CanvasViewApi, type CanvasViewChangeEvent, type PluginHostEnvironment } from "../../pluginSystem.ts";
import { navigateForAgent } from "../agent/agentFeedActions.ts";
import { NODE_CLASS_COLORS } from "../canvas/drawPrimitives.ts";
import { syncCanvasSelectionState } from "../canvas/selection.ts";
import { wb } from "../core/state.ts";
import type { TimelineKeyframePoint } from "../core/types.ts";
import { builtinCanvasView } from "./builtinView.ts";
import {
  getActiveCanvasViewHandle,
  restoreCanvasViewportForProject,
  revealOnCanvas,
  setActiveCanvasViewHandle,
} from "./reveal.ts";
import {
  activateCanvasView,
  notifyCanvasViewHostChange,
  resetCanvasViewHostForTest,
  syncCanvasViewsWithHost,
} from "./viewHost.ts";
import type { CanvasRevealTarget, CanvasViewHandle } from "./types.ts";

const CAMERA_FIELDS = [
  "panX",
  "panY",
  "zoom",
  "targetPanX",
  "targetPanY",
  "targetZoom",
  "cameraMotionEnergy",
] as const;
type CameraState = Record<(typeof CAMERA_FIELDS)[number], number>;

const captureCamera = (): CameraState =>
  Object.fromEntries(CAMERA_FIELDS.map((field) => [field, wb[field]])) as CameraState;

const restoreCamera = (state: CameraState): void => {
  for (const field of CAMERA_FIELDS) wb[field] = state[field];
};

const node = (id: string, caseId: string, x: number, entities: string[] = []) => ({
  node_id: id,
  branch_id: "main",
  case_id: caseId,
  track: "core",
  line_number: 3,
  kind: "fact",
  class: "evidence" as const,
  rank: 1,
  status: "active",
  mesh_shape: "sphere",
  event_time: "2026-06-01",
  recorded_at: "2026-06-01",
  invalidated_at: null,
  entities,
  sources: [],
  content: `Node ${id}`,
  pos_2d: { x, y: 0, z: 0 },
  pos_2_5d: { x, y: 0, z: 0 },
  pos_3d: { x, y: 0, z: 0 },
});

const loadRevealFixture = (): void => {
  const nodes = [
    node("#rv-a", "c-0", 0),
    node("#rv-b", "c-1", 600, ["SearchService"]),
    node("#rv-c", "c-2", 1800, ["SearchService"]),
  ];
  setHeadlessTestSnapshot(
    {
      active_project_id: "proj-reveal",
      projects: [],
      active_dimension: "2d",
      active_theme_id: "obsidian-studio",
      active_branch_id: "main",
      show_what_if_overlay: false,
      scrubber_timestamp: null,
      highlighted_entity: null,
      active_file_path: "cases/c-0.md",
      active_file_content: "",
      entity_names: ["SearchService"],
      overview: {
        total_cases: 3,
        active_nodes: nodes.length,
        falsified_nodes: 0,
        stale_nodes: 0,
        total_edges: 0,
        total_principles: 0,
        branches: ["main"],
        recent_mutations: [],
      },
      latest_frame: {
        frame_time_micros: 0,
        node_count: nodes.length,
        edge_count: 0,
        active_visible_nodes_at_scrubber: nodes.length,
        restored_falsified_nodes_at_scrubber: 0,
      },
      vault_files: [0, 1, 2].map((i) => ({
        rel_path: `cases/c-${i}.md`,
        id: `c-${i}`,
        title: `Case ${i}`,
        kind: "case" as const,
      })),
      scene: { nodes, edges: [] },
    } as never,
    { viewMode: "2d", canvasScopeMode: "project" },
  );
  wb.activeLayoutAlgo = "chronological";
  wb.panX = 0;
  wb.panY = 0;
  wb.zoom = 1;
  wb.targetPanX = 0;
  wb.targetPanY = 0;
  wb.targetZoom = 1;
  wb.cameraMotionEnergy = 0;
};

const LIVE_POINT: TimelineKeyframePoint = {
  date: null,
  label: "LIVE",
  summary: "Live",
  factCount: 3,
  noteCount: 0,
  decisionCount: 0,
  falsifiedCount: 0,
  nodeIds: ["#rv-a", "#rv-b", "#rv-c"],
};

describe("reveal dispatcher", () => {
  afterEach(() => {
    setActiveCanvasViewHandle(null);
  });

  it("starts on the built-in view and returns to it when the active view is cleared", () => {
    assert.equal(getActiveCanvasViewHandle(), builtinCanvasView);
    const other: CanvasViewHandle = { reveal: () => null };
    setActiveCanvasViewHandle(other);
    assert.equal(getActiveCanvasViewHandle(), other);
    setActiveCanvasViewHandle(null);
    assert.equal(getActiveCanvasViewHandle(), builtinCanvasView);
  });

  it("hands every target to the active view and leaves the built-in camera alone", () => {
    loadRevealFixture();
    const targets: CanvasRevealTarget[] = [
      { kind: "node", nodeId: "#rv-b", branchId: "main" },
      { kind: "territory", caseId: "c-1" },
      { kind: "whatIf", focus: { kind: "compare-all" } },
      { kind: "entity", entity: "SearchService" },
      { kind: "timeSlice", point: LIVE_POINT, persist: false },
      { kind: "fit", resetOrbit: false },
    ];
    const received: CanvasRevealTarget[] = [];
    setActiveCanvasViewHandle({
      reveal: (target) => {
        received.push(target);
        return null;
      },
    });
    const before = captureCamera();
    for (const target of targets) {
      assert.equal(revealOnCanvas(target, { motionEnergy: 0.9 }), null);
    }
    assert.deepEqual(received, targets);
    assert.deepEqual(captureCamera(), before, "a plugin view's reveal never moves the built-in camera");
  });

  it("applies motionEnergy on the built-in view without clamping higher energy or touching other views", () => {
    loadRevealFixture();
    wb.cameraMotionEnergy = 0;
    revealOnCanvas({ kind: "node", nodeId: "#rv-b" }, { motionEnergy: 0.85 });
    assert.equal(wb.cameraMotionEnergy, 0.85);

    wb.cameraMotionEnergy = 0;
    revealOnCanvas({ kind: "fit" }, { motionEnergy: 0.38 });
    assert.equal(wb.cameraMotionEnergy, 0.65, "cameraFocus's own 0.65 floor still wins over a lower hint");

    wb.cameraMotionEnergy = 0;
    assert.equal(revealOnCanvas({ kind: "node", nodeId: "#missing" }, { motionEnergy: 0.52 }), null);
    assert.equal(wb.cameraMotionEnergy, 0.52, "preserves motionEnergy even when nothing matched to frame");

    setActiveCanvasViewHandle({ reveal: () => null });
    wb.cameraMotionEnergy = 0;
    revealOnCanvas({ kind: "node", nodeId: "#rv-b" }, { motionEnergy: 0.85 });
    assert.equal(wb.cameraMotionEnergy, 0, "a non-built-in view never mutates built-in cameraMotionEnergy");
  });

  it("drives the built-in camera exactly like the camera functions it replaces", () => {
    loadRevealFixture();
    const cases: Array<[string, CanvasRevealTarget, () => unknown]> = [
      ["node", { kind: "node", nodeId: "#rv-c" }, () => centerCameraOnNode("#rv-c")],
      [
        "node on a branch",
        { kind: "node", nodeId: "#rv-b", branchId: "main" },
        () => centerCameraOnNode("#rv-b", { branchId: "main" }),
      ],
      ["territory", { kind: "territory", caseId: "c-2" }, () => centerCameraOnTerritory("c-2")],
      [
        "entity",
        { kind: "entity", entity: "SearchService" },
        () => focusEntityThreadOnCanvas("SearchService"),
      ],
      [
        "what-if main",
        { kind: "whatIf", focus: { kind: "main", fromCompareAll: true } },
        () => focusWhatIfScenarioOnCanvas({ kind: "main", fromCompareAll: true }),
      ],
      [
        "what-if compare-all",
        { kind: "whatIf", focus: { kind: "compare-all" } },
        () => focusWhatIfScenarioOnCanvas({ kind: "compare-all" }),
      ],
      [
        "time slice",
        { kind: "timeSlice", point: LIVE_POINT, prevDate: "2026-06-01", paceFactor: 1, persist: false },
        () => focusTimelineSliceOnCanvas(LIVE_POINT, { prevDate: "2026-06-01", paceFactor: 1, persist: false }),
      ],
      ["time slice without a point", { kind: "timeSlice", point: undefined }, () => focusTimelineSliceOnCanvas(undefined)],
      ["fit", { kind: "fit" }, () => resetCameraViewAndFit()],
      ["fit resetting the orbit", { kind: "fit", resetOrbit: true }, () => resetCameraViewAndFit(true)],
      ["fit keeping the orbit", { kind: "fit", resetOrbit: false }, () => resetCameraViewAndFit(false)],
    ];
    for (const [label, target, direct] of cases) {
      const before = captureCamera();
      const directResult = direct();
      const afterDirect = captureCamera();
      restoreCamera(before);
      const revealed = revealOnCanvas(target);
      assert.deepEqual(revealed, directResult, `${label}: same result`);
      assert.deepEqual(captureCamera(), afterDirect, `${label}: same camera targets`);
    }
  });

  it("restores the built-in viewport of a project even while another view is active", () => {
    loadRevealFixture();
    const before = captureCamera();
    const direct = restoreOrFitProjectCanvasViewport("proj-reveal");
    restoreCamera(before);
    let reveals = 0;
    setActiveCanvasViewHandle({
      reveal: () => {
        reveals += 1;
        return null;
      },
    });
    assert.deepEqual(restoreCanvasViewportForProject("proj-reveal"), direct);
    assert.equal(reveals, 0, "a project switch is the built-in view's own state, not a reveal");
  });
});

describe("camera access rule", () => {
  const SRC_DIR = fileURLToPath(new URL("../../", import.meta.url));
  // The built-in canvas and the dispatcher own the camera; `browserEntry.ts` only re-exports it for
  // `index.ts` and the tests.
  const ALLOWED_PREFIXES = ["workbench/canvas/", "workbench/canvasView/"];
  const ALLOWED_FILES = new Set(["browserEntry.ts"]);
  const ALLOWED_BARREL_FILES = new Set(["browserEntry.ts", "index.ts"]);
  const CAMERA_IMPORT = /["'][^"']*canvas\/cameraFocus(?:\.[cm]?[jt]s)?["']/;
  const BARREL_IMPORT =
    /(?:import|export)\s[\s\S]*?from\s+["'][^"']*(?:browserEntry|\/index)(?:\.[cm]?[jt]s)?["']|import\(\s*["'][^"']*(?:browserEntry|\/index)(?:\.[cm]?[jt]s)?["']\s*\)/g;
  const CAMERA_SYMBOLS =
    /\b(?:centerCameraOnNode|centerCameraOnTerritory|focusWhatIfScenarioOnCanvas|focusEntityThreadOnCanvas|focusTimelineSliceOnCanvas|resetCameraViewAndFit|restoreOrFitProjectCanvasViewport)\b/;

  const listSources = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) return entry === "node_modules" ? [] : listSources(full);
      return /\.tsx?$/.test(entry) ? [full] : [];
    });

  it("only the built-in canvas and the dispatcher import cameraFocus.ts", () => {
    const sources = listSources(SRC_DIR)
      .map((file) => relative(SRC_DIR, file).split(sep).join("/"))
      .filter((rel) => !/\.test\.tsx?$/.test(rel));

    const directOffenders = sources
      .filter((rel) => !ALLOWED_FILES.has(rel) && !ALLOWED_PREFIXES.some((p) => rel.startsWith(p)))
      .filter((rel) => CAMERA_IMPORT.test(readFileSync(join(SRC_DIR, rel), "utf8")));
    assert.deepEqual(directOffenders, [], "route camera requests through revealOnCanvas (canvasView/reveal.ts)");

    const barrelOffenders = sources
      .filter((rel) => !ALLOWED_BARREL_FILES.has(rel))
      .filter((rel) => {
        const src = readFileSync(join(SRC_DIR, rel), "utf8");
        return [...src.matchAll(BARREL_IMPORT)].some((m) => CAMERA_SYMBOLS.test(m[0]));
      });
    assert.deepEqual(
      barrelOffenders,
      [],
      "runtime modules must not import cameraFocus re-exports via browserEntry.ts or index.ts",
    );
  });
});

describe("canvas view host bridges, tokens, reveal linkages, and assistant set_view", () => {
  it("syncs selection/hover/spotlight, deduplicates onChange, preserves reveal linkages, exposes tokens, and routes set_view", async () => {
    const prevPluginHost = wb.pluginHost;
    const prevSnap = wb.SNAP;
    const prevScope = wb.canvasScope;
    const prevHovered = wb.hoveredNodeId;
    const prevSpotlight = wb.pluginSpotlightSet;
    const prevViewMode = wb.activeViewMode;
    const prevViewPreset = wb.activeViewPreset;
    const origDoc = (globalThis as any).document;

    const makeMockSnap = () => ({
      revisions: { scene: 1, files: 1, overview: 1, hud: 1 },
      has_active_project: true,
      active_project_id: "proj-vh",
      projects: [],
      vault_files: [
        { id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" },
        { id: "c2", rel_path: "cases/c2.md", title: "Case 2", kind: "case" },
      ],
      source_dirs: [],
      entity_names: ["Alice"],
      active_file_path: "cases/c1.md",
      active_file_content: "# c1",
      active_theme_id: "cosmos",
      active_dimension: "3d" as const,
      active_branch_id: "main",
      show_what_if_overlay: false,
      highlighted_entity: null,
      scrubber_timestamp: null,
      overview: {
        active_nodes: 2,
        stale_nodes: 0,
        falsified_nodes: 0,
        branches: ["main", "what-if/plan-b"],
        what_if_details: [
          {
            branch_id: "what-if/plan-b",
            title: "Plan B",
            pivot_node_id: "n1",
            step_count: 1,
          },
        ],
        recent_mutations: [],
      },
      scene: {
        nodes: [
          {
            node_id: "n1",
            branch_id: "main",
            case_id: "c1",
            track: "main",
            rank: 1,
            kind: "fact",
            class: "evidence",
            status: "active",
            mesh_shape: "box",
            event_time: "2026-06-01",
            recorded_at: "2026-06-01T00:00:00Z",
            invalidated_at: null,
            content: "Baseline fact",
            line_number: 5,
            pos_2d: { x: 0, y: 0, z: 0 },
            pos_2_5d: { x: 0, y: 0, z: 0 },
            pos_3d: { x: 0, y: 0, z: 0 },
          },
          {
            node_id: "n2",
            branch_id: "main",
            case_id: "c2",
            track: "main",
            rank: 2,
            kind: "note",
            class: "claim",
            status: "stale",
            mesh_shape: "box",
            event_time: "2026-06-02",
            recorded_at: "2026-06-02T00:00:00Z",
            invalidated_at: null,
            content: "Cross-doc note",
            line_number: 7,
            pos_2d: { x: 100, y: 0, z: 0 },
            pos_2_5d: { x: 100, y: 0, z: 0 },
            pos_3d: { x: 100, y: 0, z: 0 },
          },
          {
            node_id: "w1",
            branch_id: "what-if/plan-b",
            case_id: "c1",
            track: "main",
            rank: 2,
            kind: "hypothesis",
            class: "claim",
            status: "active",
            mesh_shape: "octahedron",
            event_time: "2026-06-03",
            recorded_at: "2026-06-03T00:00:00Z",
            invalidated_at: null,
            content: "Try Plan B",
            line_number: 9,
            pos_2d: { x: 50, y: 60, z: 0 },
            pos_2_5d: { x: 50, y: 60, z: 0 },
            pos_3d: { x: 50, y: 60, z: 0 },
          },
        ],
        edges: [],
      },
    });

    try {
      setHeadlessTestSnapshot(makeMockSnap() as any);
      const env: PluginHostEnvironment = {
        getSnapshot: () => wb.SNAP as any,
        getLang: () => "zh",
        getSelectedNodeIds: () => Array.from(wb.selectedNodeIds),
        getHoveredNodeId: () => wb.hoveredNodeId,
        getViewportState: () => ({
          mode: "3d",
          zoom: 1,
          panX: 0,
          panY: 0,
          layoutAlgo: "dag_layered",
          themeId: wb.SNAP?.active_theme_id ?? "cosmos",
        }),
        focusNode() {},
        focusTerritory() {},
        selectNodes(ids, opts) {
          syncCanvasSelectionState({
            selectedNodeIds: ids,
            pinnedDetailNodeIds: opts?.pinDetailCard ? ids : [],
            focusedNodeId: ids[ids.length - 1] ?? null,
          });
        },
        pulseNodes() {},
        setSpotlight(ids) {
          wb.pluginSpotlightSet = ids ? new Set(ids) : null;
          notifyCanvasViewHostChange();
        },
        getSpotlight: () => wb.pluginSpotlightSet,
        setViewportDimension() {},
        setLayoutAlgorithm() {},
        openFile: async () => {},
        scrollToNode() {},
        openAgentWithPrompt() {},
        showToast() {},
        activateSidebarTab() {},
        activateBottomDockTab() {},
        activateRightDrawerTab() {},
        onSlotsChanged: () => syncCanvasViewsWithHost(),
      };
      const host = new KeystavePluginHost(env);
      wb.pluginHost = host;

      let viewApi!: CanvasViewApi;
      const revealed: PluginRevealTarget[] = [];
      const changeEvents: CanvasViewChangeEvent[] = [];

      await host.registerPlugin(
        defineKeystavePlugin({
          manifest: {
            id: "ext.mock-view",
            name: "Mock View",
            version: "1.0.0",
            description: "Host bridge test view",
            slots: ["canvas.view"],
          },
          activate(ctx) {
            ctx.registerCanvasView({
              id: "mock-view",
              label: "Mock View",
              mount(_el, api) {
                viewApi = api;
                api.onChange((ev) => changeEvents.push(ev));
                return {
                  reveal(target) {
                    revealed.push(target);
                  },
                  dispose() {},
                };
              },
            });
          },
        }),
        { forceEnable: true },
      );

      // Switch via assistant set_view
      await navigateForAgent("set_view", "mock-view");
      assert.equal(wb.activeCanvasViewId, "mock-view");

      // Duplicate sync emits nothing; selection / graph / theme changes emit once with exact flags
      notifyCanvasViewHostChange();
      assert.equal(changeEvents.length, 0);

      let selectEventIds: string[] = [];
      let hoverEventId: string | null = null;
      host.events.on("nodeSelect", (e) => {
        selectEventIds = e.selectedNodeIds;
      });
      host.events.on("nodeHover", (n) => {
        hoverEventId = n?.node_id ?? null;
      });

      viewApi.select(["#n1", "n2"], { pinDetail: true });
      assert.deepEqual(Array.from(wb.selectedNodeIds), ["n1", "n2"]);
      assert.deepEqual(Array.from(wb.pinnedDetailNodeIds), ["n1", "n2"]);
      assert.equal(wb.focusedNodeId, "n2");
      assert.deepEqual(selectEventIds, ["n1", "n2"]);
      assert.equal(changeEvents.length, 1);
      assert.equal(changeEvents[0].graphChanged, false);
      assert.equal(changeEvents[0].themeChanged, false);

      viewApi.hover("#n1");
      assert.equal(wb.hoveredNodeId, "n1");
      assert.equal(hoverEventId, "n1");
      assert.equal(changeEvents.length, 2);
      viewApi.hover(null);
      assert.equal(wb.hoveredNodeId, null);
      assert.equal(changeEvents.length, 3);

      // Graph content mutation -> graphChanged: true
      wb.SNAP!.scene.nodes[0].content = "Updated fact text";
      notifyCanvasViewHostChange();
      assert.equal(changeEvents.length, 4);
      assert.equal(changeEvents[3].graphChanged, true);
      assert.equal(changeEvents[3].themeChanged, false);

      // Theme switch -> themeChanged: true
      wb.SNAP!.active_theme_id = "sky";
      notifyCanvasViewHostChange();
      assert.equal(changeEvents.length, 5);
      assert.equal(changeEvents[4].themeChanged, true);
      assert.equal(changeEvents[4].graphChanged, false);

      // Reveal preserves workbench linkages & returns null so timeline skips camera lead
      wb.canvasScope = "file";
      const res = revealOnCanvas({ kind: "node", nodeId: "n2" });
      assert.equal(res, null);
      assert.equal(wb.canvasScope, "project", "revealing another doc widens file scope to project");
      assert.deepEqual(revealed[0], { kind: "node", nodeId: "n2" });

      revealOnCanvas({ kind: "whatIf", focus: { kind: "branch", branchId: "what-if/plan-b" } });
      assert.equal(wb.focusedNodeId, "n1", "what-if branch reveal selects pivot node");

      // focus_node navigation reaches plugin view
      (globalThis as any).document = {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      await navigateForAgent("focus_node", "n1");
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(revealed.some((t) => t.kind === "node" && t.nodeId === "n1"), true);

      // Semantic tokens reflect layers, status, and all 6 relation styles
      const tokens = viewApi.getTokens();
      assert.equal(tokens.themeId, "sky");
      assert.deepEqual(tokens.classes, {
        ...NODE_CLASS_COLORS,
        unclassified: tokens.theme["ink.muted"],
      });
      assert.equal(tokens.status.stale, "#F59E0B");
      assert.equal(tokens.status.falsified, "#F43F5E");
      assert.deepEqual(Object.keys(tokens.relations).sort(), [
        "causes",
        "depends_on",
        "falsifies",
        "links",
        "supersedes",
        "supports",
      ]);

      // Unknown view is refused with available list; 2d/3d return to builtin
      await assert.rejects(
        () => navigateForAgent("set_view", "no-such-view"),
        /Available views: 2d, 3d, mock-view/,
      );
      await navigateForAgent("set_view", "2d");
      assert.equal(wb.activeCanvasViewId, "builtin");
      assert.equal(wb.activeViewPreset, "2d_workflow");
    } finally {
      resetCanvasViewHostForTest();
      setHeadlessTestSnapshot(null);
      wb.pluginHost = prevPluginHost;
      wb.SNAP = prevSnap;
      wb.canvasScope = prevScope;
      wb.hoveredNodeId = prevHovered;
      wb.pluginSpotlightSet = prevSpotlight;
      wb.activeViewMode = prevViewMode;
      wb.activeViewPreset = prevViewPreset;
      wb.selectedNodeIds.clear();
      wb.pinnedDetailNodeIds.clear();
      wb.focusedNodeId = null;
      if (origDoc === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = origDoc;
    }
  });
});
