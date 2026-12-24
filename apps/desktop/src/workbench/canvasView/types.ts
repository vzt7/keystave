// Canvas view contract (`docs/modules/canvas-engine.md`): what the workbench asks of whichever view
// fills the canvas pane.
import type { CanvasRevealTarget } from "../../plugins/pluginContracts.ts";
import type { WhatIfFocusTarget } from "../../types.ts";

export type { CanvasRevealTarget, WhatIfFocusTarget };

/** Optional hints for the built-in camera when revealing a target. */
export interface CanvasRevealOptions {
  /** Built-in view: minimum `wb.cameraMotionEnergy` after framing. */
  /** Frame the related selection along with the primary node. */
  readonly frameNodeIds?: readonly string[];
  readonly motionEnergy?: number;
}

/** Where the built-in camera is heading after a reveal. */
export interface CanvasCameraTarget {
  readonly targetPanX: number;
  readonly targetPanY: number;
  readonly targetZoom: number;
}

/** A view the reveal dispatcher can hand targets to. */
export interface CanvasViewHandle {
  /** A view can protect its filters or an active gesture from automatic focus. */
  canAutoReveal?(): boolean;
  /** Shows `target`; the built-in view returns its camera target, or `null` when it had nothing to frame. */
  reveal(target: CanvasRevealTarget, options?: CanvasRevealOptions): CanvasCameraTarget | null;
}
