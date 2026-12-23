// Idle-time warm-up of the view dimension that is not on screen, so the first 2D <-> 3D switch
// does not pay its cold costs (layout solve, SDF shader compile) inside the transition frames.
import { sharedSdfStudioRenderer } from "../../sdfStudioRenderer.ts";
import { canvasWaveEdges, prewarmCausalWaveIndex } from "./causalWave.ts";
import { wb } from "../core/state.ts";
import { computeProjectSpatialLayout } from "../layout/projectLayout.ts";

// Fallback delay where `requestIdleCallback` is missing (WKWebView): late enough to clear boot work.
const PREWARM_FALLBACK_DELAY_MS = 600;
const PREWARM_IDLE_TIMEOUT_MS = 2000;

let prewarmScheduled = false;

/**
 * Warms the layout cache of the inactive dimension and, before the first 3D frame, the SDF programs.
 * Returns the warmed dimension, or `null` when no scene is loaded.
 */
export function prewarmInactiveViewDimension(): "2d" | "3d" | null {
  if (
    !wb.SNAP?.scene ||
    wb.activeCanvasViewId !== "builtin" ||
    wb.systemTrayUiState.runtimeMode === "headless_mcp"
  ) {
    return null;
  }
  const inactiveMode = wb.activeViewMode === "3d" ? "2d" : "3d";
  computeProjectSpatialLayout({ mode: inactiveMode });
  if (inactiveMode === "3d") {
    sharedSdfStudioRenderer.prewarm();
  }
  return inactiveMode;
}

/** Schedules `prewarmInactiveViewDimension` for the next idle period; repeated calls coalesce. */
export function scheduleInactiveViewDimensionPrewarm(): void {
  if (
    typeof window === "undefined" ||
    prewarmScheduled ||
    wb.activeCanvasViewId !== "builtin" ||
    wb.systemTrayUiState.runtimeMode === "headless_mcp"
  ) {
    return;
  }
  prewarmScheduled = true;
  const run = (deadline?: IdleDeadline) => {
    prewarmScheduled = false;
    const inactive = prewarmInactiveViewDimension();
    // No forced timeout work for the selection index. A click can always
    // construct it synchronously if there was no idle budget.
    if (inactive === "2d" && wb.activeStageMode === "canvas" &&
        deadline && deadline.timeRemaining() >= 8 && wb.SNAP?.scene.edges.length) {
      prewarmCausalWaveIndex(canvasWaveEdges(wb.SNAP, wb.showAllWhatIfBranches));
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: PREWARM_IDLE_TIMEOUT_MS });
  } else {
    window.setTimeout(run, PREWARM_FALLBACK_DELAY_MS);
  }
}
