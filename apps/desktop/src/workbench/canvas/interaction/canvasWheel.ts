// Canvas wheel: cursor-anchored zoom and trackpad pan.
import { cancelPendingLayoutFit } from "../layoutFit.ts";
import { applyWheelZoomImpulse, type ZoomDampingSpringState } from "../../../cameraRig3d.ts";
import { hideCanvasHoverTooltip } from "../../core/dom.ts";
import { wb } from "../../core/state.ts";
import { suppressHoverPeekForGesture } from "../detailCard/nodeDetailStore.ts";
import { getCachedCanvasBoundingRect } from "../sceneBounds.ts";
import { saveCanvasViewportStateToStorage } from "../viewport.ts";

/** Wheel zooms around the cursor; trackpad two-finger scroll pans. */
export function wireCanvasWheel(canvas: HTMLCanvasElement) {
  // Zoom around mouse cursor position with continuous logarithmic impulse & critically-damped spring
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      cancelPendingLayoutFit();
      wb.hoveredCardTooltipKey = null;
      hideCanvasHoverTooltip(canvas);
      suppressHoverPeekForGesture(180);
      const rect = getCachedCanvasBoundingRect(canvas);
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      wb.zoomAnchorScreenX = mx;
      wb.zoomAnchorScreenY = my;
      wb.zoomPivotAroundCursor = true;
      wb.isCameraResettingOrbit = false;
      const springState: ZoomDampingSpringState = {
        zoom: wb.zoom,
        targetZoom: wb.targetZoom,
        logZoomVelocity: wb.logZoomVelocity,
        panX: wb.panX,
        panY: wb.panY,
        targetPanX: wb.targetPanX,
        targetPanY: wb.targetPanY,
        panVelX: wb.panVelX,
        panVelY: wb.panVelY,
        anchorScreenX: wb.zoomAnchorScreenX,
        anchorScreenY: wb.zoomAnchorScreenY,
        pivotAroundAnchor: true,
      };
      wb.targetZoom = applyWheelZoomImpulse(
        springState,
        e.deltaY,
        e.deltaMode,
        mx,
        my,
        e.ctrlKey || e.metaKey,
      );
      wb.cameraMotionEnergy = Math.min(
        1.0,
        wb.cameraMotionEnergy + Math.min(0.28, Math.abs(e.deltaY) * 0.006),
      );
      saveCanvasViewportStateToStorage();

      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(wb.targetZoom * 100)}%`;
      }
    },
    { passive: false },
  );
}
