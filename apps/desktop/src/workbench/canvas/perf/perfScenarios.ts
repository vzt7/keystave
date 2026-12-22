// Automated canvas benchmark scenario runner (`window.__ksPerf`).
// Drives camera, hover, selection, layout/theme switches and polling for S1..S12.

import { callIpc, pollSnapshotIfChanged } from "../../core/ipc.ts";
import { wb } from "../../core/state.ts";
import type { LayoutAlgorithmId } from "../../core/types.ts";
import {
  applyViewPreset,
  applyVisualTheme,
  setSpatialLayoutAlgorithm,
} from "../../toolbar/viewControls.ts";
import { resetCameraViewAndFit } from "../cameraFocus.ts";
import { listCanvasThemes } from "../theme/themeRegistry.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  setSingleCanvasNodeSelection,
  syncCanvasSelectionState,
} from "../selection.ts";
import {
  getFrameProfilerReport,
  resetFrameProfiler,
  setFrameProfilerEnabled,
  setGpuTimingEnabled,
  type FrameProfilerReport,
} from "./frameProfiler.ts";
import { wirePerfHudShortcut } from "./perfHud.ts";
import {
  getWorkerComputeStats,
  probeOffscreenCanvasWorkerSupport,
  type OffscreenCanvasSpikeReport,
  type WorkerComputeStats,
} from "../worker/canvasComputeWorker.ts";

export type PerfScenarioId =
  | "S1"
  | "S2"
  | "S3"
  | "S4"
  | "S5"
  | "S6"
  | "S7"
  | "S8"
  | "S9"
  | "S10"
  | "S11"
  | "S12";

export const ALL_PERF_SCENARIO_IDS: readonly PerfScenarioId[] = [
  "S1",
  "S2",
  "S3",
  "S4",
  "S5",
  "S6",
  "S7",
  "S8",
  "S9",
  "S10",
  "S11",
  "S12",
] as const;

export interface PerfScenarioOptions {
  frames?: number;
}

export interface PerfScenarioResult {
  scenarioId: PerfScenarioId;
  description: string;
  projectId: string;
  viewMode: "2d" | "3d";
  elapsedWallMs: number;
  report: FrameProfilerReport;
}

export interface KsPerfGlobalApi {
  runScenario: (id: PerfScenarioId, options?: PerfScenarioOptions) => Promise<PerfScenarioResult>;
  runAll: (options?: PerfScenarioOptions) => Promise<Record<PerfScenarioId, PerfScenarioResult>>;
  report: () => FrameProfilerReport;
  reset: () => void;
  enable: (enabled?: boolean) => void;
  gpu: (enabled: boolean) => void;
  probeOffscreenWorker: () => Promise<OffscreenCanvasSpikeReport>;
  workerStats: () => WorkerComputeStats;
}

function nextAnimationFrame(): Promise<number> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => {
      requestAnimationFrame((ts) => resolve(ts));
    });
  }
  return Promise.resolve(performance.now());
}

async function stepFrames(
  frameCount: number,
  onStep?: (frameIdx: number, totalFrames: number) => void,
): Promise<void> {
  const total = Math.max(1, frameCount);
  for (let i = 0; i < total; i += 1) {
    onStep?.(i, total);
    await nextAnimationFrame();
  }
}

function snapCameraToTargets(): void {
  wb.panX = wb.targetPanX;
  wb.panY = wb.targetPanY;
  wb.zoom = wb.targetZoom;
  wb.cameraYaw = wb.targetCameraYaw;
  wb.cameraPitch = wb.targetCameraPitch;
  wb.panVelX = 0;
  wb.panVelY = 0;
  wb.logZoomVelocity = 0;
}

function collectSampleNodeIds(limit = 50): string[] {
  const nodes = wb.SNAP?.scene?.nodes ?? [];
  const out: string[] = [];
  const step = Math.max(1, Math.floor(nodes.length / Math.max(1, limit)));
  for (let i = 0; i < nodes.length && out.length < limit; i += step) {
    out.push(nodes[i].node_id.replace(/^#/, ""));
  }
  return out;
}

const SCENARIO_DESCRIPTIONS: Record<PerfScenarioId, string> = {
  S1: "3D overview at rest",
  S2: "3D horizontal pan",
  S3: "3D zoom 10% -> 120% -> 10%",
  S4: "3D orbit yaw +-0.6 rad",
  S5: "3D hover sweep across 50 nodes",
  S6: "3D single and 5-node Shift selection",
  S7: "2D workflow pan, zoom, hover and selection",
  S8: "2D <-> 3D morph (3 round trips)",
  S9: "Cycle 4 layout algorithms",
  S10: "Cycle 5 built-in canvas themes",
  S11: "Idle snapshot polling long-task check",
  S12: "External write / snapshot refresh round-trip",
};

export async function runPerfScenario(
  id: PerfScenarioId,
  options?: PerfScenarioOptions,
): Promise<PerfScenarioResult> {
  setFrameProfilerEnabled(true);
  const startWall = performance.now();

  switch (id) {
    case "S1": {
      applyViewPreset("3d_iso", false);
      resetCameraViewAndFit(true);
      snapCameraToTargets();
      await stepFrames(4);
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 90);
      break;
    }
    case "S2": {
      applyViewPreset("3d_iso", false);
      resetCameraViewAndFit(true);
      snapCameraToTargets();
      const basePanX = wb.targetPanX;
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 90, (i, total) => {
        const phase = Math.sin((i / total) * Math.PI * 2);
        wb.targetPanX = basePanX + phase * 360;
      });
      break;
    }
    case "S3": {
      applyViewPreset("3d_iso", false);
      resetCameraViewAndFit(true);
      snapCameraToTargets();
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 90, (i, total) => {
        const t = i / Math.max(1, total - 1);
        const tri = t < 0.5 ? t * 2 : (1 - t) * 2;
        wb.targetZoom = 0.1 + tri * 1.1;
      });
      break;
    }
    case "S4": {
      applyViewPreset("3d_iso", false);
      resetCameraViewAndFit(true);
      snapCameraToTargets();
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 90, (i, total) => {
        const phase = Math.sin((i / total) * Math.PI * 2);
        wb.targetCameraYaw = -0.14 + phase * 0.6;
      });
      break;
    }
    case "S5": {
      applyViewPreset("3d_iso", false);
      resetCameraViewAndFit(true);
      snapCameraToTargets();
      const sampleIds = collectSampleNodeIds(50);
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 90, (i) => {
        wb.hoveredNodeId = sampleIds.length > 0 ? sampleIds[i % sampleIds.length] : null;
      });
      wb.hoveredNodeId = null;
      break;
    }
    case "S6": {
      applyViewPreset("3d_iso", false);
      resetCameraViewAndFit(true);
      snapCameraToTargets();
      const sampleIds = collectSampleNodeIds(6);
      setSingleCanvasNodeSelection(null);
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 60, (i) => {
        if (sampleIds.length === 0) return;
        if (i === 0) {
          setSingleCanvasNodeSelection(sampleIds[0], false);
        } else if (i % 10 === 0) {
          const pick = sampleIds[Math.min(sampleIds.length - 1, Math.floor(i / 10))];
          const next = applyCanvasNodeSelection(getCurrentCanvasSelectionState(), pick, true);
          syncCanvasSelectionState(next);
        }
      });
      setSingleCanvasNodeSelection(null);
      break;
    }
    case "S7": {
      applyViewPreset("2d_workflow", false);
      resetCameraViewAndFit(false);
      snapCameraToTargets();
      const basePanX = wb.targetPanX;
      const sampleIds = collectSampleNodeIds(25);
      resetFrameProfiler();
      await stepFrames(options?.frames ?? 100, (i, total) => {
        const t = i / Math.max(1, total - 1);
        wb.targetPanX = basePanX + Math.sin(t * Math.PI * 2) * 280;
        wb.targetZoom = 0.25 + Math.sin(t * Math.PI) * 0.75;
        if (sampleIds.length > 0) {
          wb.hoveredNodeId = sampleIds[i % sampleIds.length];
        }
      });
      wb.hoveredNodeId = null;
      break;
    }
    case "S8": {
      applyViewPreset("3d_iso", false);
      snapCameraToTargets();
      resetFrameProfiler();
      const total = options?.frames ?? 120;
      const interval = Math.max(1, Math.floor(total / 6));
      await stepFrames(total, (i) => {
        if (i % interval === 0) {
          const stepIdx = Math.floor(i / interval);
          applyViewPreset(stepIdx % 2 === 0 ? "2d_workflow" : "3d_iso", false);
        }
      });
      break;
    }
    case "S9": {
      const algos: LayoutAlgorithmId[] = [
        "dag_layered",
        "chronological",
        "radial_hub",
        "compact_matrix",
      ];
      resetFrameProfiler();
      const total = options?.frames ?? 80;
      const interval = Math.max(1, Math.floor(total / algos.length));
      await stepFrames(total, (i) => {
        if (i % interval === 0) {
          const algo = algos[Math.floor(i / interval) % algos.length];
          setSpatialLayoutAlgorithm(algo, false);
        }
      });
      break;
    }
    case "S10": {
      const themes = listCanvasThemes().map((tItem) => tItem.id);
      resetFrameProfiler();
      const total = options?.frames ?? 100;
      const interval = Math.max(1, Math.floor(total / Math.max(1, themes.length)));
      await stepFrames(total, (i) => {
        if (i % interval === 0 && themes.length > 0) {
          const themeId = themes[Math.floor(i / interval) % themes.length];
          applyVisualTheme(themeId, false);
        }
      });
      break;
    }
    case "S11": {
      resetFrameProfiler();
      const total = options?.frames ?? 120;
      await stepFrames(total, (i) => {
        if (i === Math.floor(total * 0.5)) {
          void pollSnapshotIfChanged();
        }
      });
      break;
    }
    case "S12": {
      resetFrameProfiler();
      void callIpc("snapshot_state", {});
      await stepFrames(options?.frames ?? 30);
      break;
    }
  }

  const elapsedWallMs = Number((performance.now() - startWall).toFixed(2));
  return {
    scenarioId: id,
    description: SCENARIO_DESCRIPTIONS[id],
    projectId: wb.SNAP?.active_project_id ?? "unknown",
    viewMode: wb.activeViewMode,
    elapsedWallMs,
    report: getFrameProfilerReport(),
  };
}

export async function runAllPerfScenarios(
  options?: PerfScenarioOptions,
): Promise<Record<PerfScenarioId, PerfScenarioResult>> {
  const results = {} as Record<PerfScenarioId, PerfScenarioResult>;
  for (const id of ALL_PERF_SCENARIO_IDS) {
    results[id] = await runPerfScenario(id, options);
  }
  return results;
}

export function initCanvasPerfHudAndScenarios(): void {
  wirePerfHudShortcut();
  if (typeof window !== "undefined") {
    const api: KsPerfGlobalApi = {
      runScenario: runPerfScenario,
      runAll: runAllPerfScenarios,
      report: getFrameProfilerReport,
      reset: resetFrameProfiler,
      enable: (enabled = true) => setFrameProfilerEnabled(enabled),
      gpu: setGpuTimingEnabled,
      probeOffscreenWorker: probeOffscreenCanvasWorkerSupport,
      workerStats: getWorkerComputeStats,
    };
    (window as unknown as { __ksPerf?: KsPerfGlobalApi }).__ksPerf = api;
  }
}
