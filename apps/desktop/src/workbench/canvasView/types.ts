// Canvas view contract (`docs/modules/canvas-views.md`): what the workbench asks of whichever view
// fills the canvas pane.
import type { WhatIfFocusTarget } from "../canvas/cameraFocus.ts";
import type { TimelineKeyframePoint } from "../core/types.ts";

export type { WhatIfFocusTarget };

/** Something the workbench wants the user to see on the canvas. */
export type CanvasRevealTarget =
  | { readonly kind: "node"; readonly nodeId: string; readonly branchId?: string }
  | { readonly kind: "territory"; readonly caseId: string }
  | { readonly kind: "whatIf"; readonly focus: WhatIfFocusTarget }
  | { readonly kind: "entity"; readonly entity: string }
  | {
      readonly kind: "timeSlice";
      /** The scrubber point being shown; `undefined` when there is none. */
      readonly point: TimelineKeyframePoint | undefined;
      readonly prevDate?: string | null;
      readonly isPlaybackRestart?: boolean;
      readonly paceFactor?: number;
      /** Whether the resulting built-in viewport is saved (default `true`). */
      readonly persist?: boolean;
    }
  | {
      readonly kind: "fit";
      /** Built-in view: also reset the 3D orbit (default `true`). */
      readonly resetOrbit?: boolean;
    };

/** Optional hints for the built-in camera when revealing a target. */
export interface CanvasRevealOptions {
  /** Built-in view: minimum `wb.cameraMotionEnergy` after framing. */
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
  /** Shows `target`; the built-in view returns its camera target, or `null` when it had nothing to frame. */
  reveal(target: CanvasRevealTarget, options?: CanvasRevealOptions): CanvasCameraTarget | null;
}
