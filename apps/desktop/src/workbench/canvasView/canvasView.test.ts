// Reveal dispatcher (`docs/modules/canvas-views.md`): every camera request outside the built-in canvas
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
import { wb } from "../core/state.ts";
import type { TimelineKeyframePoint } from "../core/types.ts";
import { builtinCanvasView } from "./builtinView.ts";
import {
  getActiveCanvasViewHandle,
  restoreCanvasViewportForProject,
  revealOnCanvas,
  setActiveCanvasViewHandle,
} from "./reveal.ts";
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
  node_type: "fact",
  layer: 1,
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
      ["fit", { kind: "fit" }, () => resetCameraViewAndFit(true)],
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
