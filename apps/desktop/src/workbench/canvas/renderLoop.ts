// Canvas pointer/wheel interaction and the requestAnimationFrame render loop.
import { wb } from "../core/state.ts";
import { startCanvasFrameLoop } from "./frameLoop.ts";
import { initCanvasGlRuntime } from "./gl/glContext.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { wireCanvasClick } from "./interaction/canvasClick.ts";
import { wireCanvasWheel } from "./interaction/canvasWheel.ts";
import { wireCanvasMouseDown, wireCanvasPointerRelease } from "./interaction/pointerDrag.ts";
import { wireCanvasMouseMove } from "./interaction/pointerHover.ts";
import { CanvasPointerState } from "./interaction/pointerState.ts";
import { resolveCanvasCursorStyle } from "./nodeRenderModel.ts";

/**
 * Dual-Mode Spatial Renderer with Unified World-Space Affine Transform (Zero Zoom Text Jitter!):
 * - Mode 3D (`activeViewMode === "3d"`): 2.5D Isometric Low-Poly Simulation Sandbox Diorama
 *   with unified tilted ground-layer territories, free node dragging, and camera-reactive soft splines.
 * - Mode 2D (`activeViewMode === "2d"`): Authoritative Node-Port Workflow Graph UI/UX.
 */
export function startDioramaAndBoardLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const overlayCanvas = document.getElementById("ks-canvas-overlay") as HTMLCanvasElement | null;
  const glRuntime = initCanvasGlRuntime(canvas, overlayCanvas);
  const ctx = glRuntime.overlayCtx;
  if (!ctx) return;

  const pointer = new CanvasPointerState();

  const syncCanvasCursor = () => {
    const isAnyDrag =
      pointer.isDragging ||
      pointer.isOrbitDragging ||
      Boolean(pointer.draggingNode) ||
      Boolean(pointer.draggingTerritory) ||
      Boolean(pointer.draggingSwimlane);
    const cursorStyle = resolveCanvasCursorStyle({
      isDraggingCanvas: pointer.isDragging,
      isOrbitDragging: pointer.isOrbitDragging,
      isDraggingNode: Boolean(pointer.draggingNode),
      isDraggingTerritory: Boolean(pointer.draggingTerritory),
      isDraggingSwimlane: Boolean(pointer.draggingSwimlane),
      isHoveringSourceChip:
        wb.hoveredSourceChipKey !== null ||
        wb.hoveredWhatIfChipKey !== null ||
        wb.hoveredPluginChipKey !== null ||
        wb.hoveredCardRelationKey !== null ||
        wb.hoveredCardEntityChipKey !== null,
      isHoveringEdgeBundleBadge: wb.hoveredEdgeBundleKey !== null,
      isHoveringTerritoryHeader: wb.hoveredTerritoryHeaderId !== null,
      isHoveringSwimlaneHeader: wb.hoveredSwimlaneHeaderKey !== null,
      isHoveringNode: wb.hoveredNodeId !== null,
    });
    canvas.style.cursor = cursorStyle;
    if (isAnyDrag) {
      canvas.setAttribute("data-dragging", "true");
      document.body.classList.add("ks-canvas-dragging");
    } else {
      canvas.removeAttribute("data-dragging");
      document.body.classList.remove("ks-canvas-dragging");
    }
  };

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  const wakeOnInput = () => wakeCanvasFrameLoop();
  canvas.addEventListener("pointermove", wakeOnInput, { passive: true });
  canvas.addEventListener("pointerdown", wakeOnInput, { passive: true });
  canvas.addEventListener("pointerleave", wakeOnInput, { passive: true });
  canvas.addEventListener("wheel", wakeOnInput, { passive: true });
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", wakeOnInput, { passive: true });
    window.addEventListener("resize", wakeOnInput, { passive: true });
    window.addEventListener("focus", wakeOnInput, { passive: true });
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) wakeCanvasFrameLoop();
    });
  }
  wireCanvasMouseDown(canvas, syncCanvasCursor, pointer);
  wireCanvasMouseMove(canvas, syncCanvasCursor, pointer);
  wireCanvasPointerRelease(canvas, syncCanvasCursor, pointer);
  wireCanvasWheel(canvas);
  wireCanvasClick(canvas, pointer);
  startCanvasFrameLoop(canvas, ctx, pointer);
}
