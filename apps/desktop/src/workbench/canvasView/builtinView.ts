// The built-in canvas as a canvas view: each reveal target maps onto one camera function of
// `canvas/cameraFocus.ts`, called exactly as the workbench called it before the dispatcher.
import {
  centerCameraOnNode,
  centerCameraOnTerritory,
  focusNodeSetOnCanvas,
  focusEntityThreadOnCanvas,
  focusTimelineSliceOnCanvas,
  focusWhatIfScenarioOnCanvas,
  resetCameraViewAndFit,
} from "../canvas/cameraFocus.ts";
import { wb } from "../core/state.ts";
import type {
  CanvasCameraTarget,
  CanvasRevealOptions,
  CanvasRevealTarget,
  CanvasViewHandle,
} from "./types.ts";

function frameOnBuiltinCanvas(target: CanvasRevealTarget): CanvasCameraTarget | null {
  switch (target.kind) {
    case "node":
      return target.branchId === undefined
        ? centerCameraOnNode(target.nodeId)
        : centerCameraOnNode(target.nodeId, { branchId: target.branchId });
    case "territory":
      return target.widenScope === undefined
        ? centerCameraOnTerritory(target.relPath || target.caseId)
        : centerCameraOnTerritory(target.relPath || target.caseId, { widenScope: target.widenScope });
    case "whatIf":
      return focusWhatIfScenarioOnCanvas(target.focus);
    case "entity":
      return focusEntityThreadOnCanvas(target.entity);
    case "timeSlice": {
      const { point, prevDate, isPlaybackRestart, paceFactor, persist } = target;
      const hasOptions =
        prevDate !== undefined ||
        isPlaybackRestart !== undefined ||
        paceFactor !== undefined ||
        persist !== undefined;
      return hasOptions
        ? focusTimelineSliceOnCanvas(point, { prevDate, isPlaybackRestart, paceFactor, persist })
        : focusTimelineSliceOnCanvas(point);
    }
    case "fit":
      return resetCameraViewAndFit(target.resetOrbit ?? true);
  }
}

function revealOnBuiltinCanvas(
  target: CanvasRevealTarget,
  options?: CanvasRevealOptions,
): CanvasCameraTarget | null {
  const cameraTarget = target.kind === "node" && options?.frameNodeIds?.length
    ? focusNodeSetOnCanvas(options.frameNodeIds)
    : frameOnBuiltinCanvas(target);
  if (options?.motionEnergy !== undefined) {
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, options.motionEnergy);
  }
  return cameraTarget;
}

export const builtinCanvasView: CanvasViewHandle = Object.freeze({
  reveal: revealOnBuiltinCanvas,
});
