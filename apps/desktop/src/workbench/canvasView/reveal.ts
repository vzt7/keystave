// Reveal dispatcher (`docs/modules/canvas-engine.md`): the one way for the workbench outside the
// built-in canvas to move the canvas. Requests go to the active canvas view, the built-in canvas
// unless another view has been made active.
import type { CanvasViewportPersistedState } from "../canvas/canvasTypes.ts";
import { cancelPendingLayoutFit } from "../canvas/layoutFit.ts";
import { restoreOrFitProjectCanvasViewport } from "../canvas/cameraFocus.ts";
import { builtinCanvasView } from "./builtinView.ts";
import type {
  CanvasCameraTarget,
  CanvasRevealOptions,
  CanvasRevealTarget,
  CanvasViewHandle,
} from "./types.ts";

export type {
  CanvasCameraTarget,
  CanvasRevealOptions,
  CanvasRevealTarget,
  CanvasViewHandle,
  WhatIfFocusTarget,
} from "./types.ts";

let activeView: CanvasViewHandle = builtinCanvasView;

/** The view that receives reveal requests. */
export function getActiveCanvasViewHandle(): CanvasViewHandle {
  return activeView;
}

/** Makes `view` receive reveal requests; `null` returns them to the built-in canvas. */
export function setActiveCanvasViewHandle(view: CanvasViewHandle | null): void {
  cancelPendingLayoutFit();
  activeView = view ?? builtinCanvasView;
}

/**
 * Shows `target` in the active canvas view. With the built-in canvas the result is its camera target
 * (or `null` when there was nothing to frame); other views return `null`.
 */
export function revealOnCanvas(
  target: CanvasRevealTarget,
  options?: CanvasRevealOptions,
): CanvasCameraTarget | null {
  cancelPendingLayoutFit();
  return activeView.reveal(target, options);
}

/**
 * Restores the built-in canvas's saved viewport for `projectId`, or fits it. A project switch keeps the
 * built-in viewport right even while another view is active, so the built-in view always resumes where
 * the user left it.
 */
export function restoreCanvasViewportForProject(projectId: string): CanvasViewportPersistedState {
  cancelPendingLayoutFit();
  return restoreOrFitProjectCanvasViewport(projectId);
}
