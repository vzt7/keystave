// Canvas mouse down / up: starts and ends node, territory, swimlane, pan and orbit drags.
import { cancelPendingLayoutFit } from "../layoutFit.ts";
import { hideCanvasHoverTooltip } from "../../core/dom.ts";
import { callIpc } from "../../core/ipc.ts";
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import { saveCustomNodePositionsToStorage } from "../customPositions.ts";
import {
  notifyCanvasNodePointerLeave,
  releaseHoverPeekGestureSuppression,
} from "../detailCard/nodeDetailStore.ts";
import { wakeCanvasFrameLoop } from "../idleThrottle.ts";
import { getCachedCanvasBoundingRect } from "../sceneBounds.ts";
import { saveCanvasViewportStateToStorage } from "../viewport.ts";
import {
  collectSwimlaneDragSnapshot,
  collectTerritoryCustomNodeSnapshot,
  hitTestCardEntityChip,
  hitTestCardRelation,
  hitTestEdgeBundleBadge,
  hitTestPluginChip,
  hitTestSourceChip,
  hitTestSwimlaneHeader,
  hitTestTerritoryHeader,
  hitTestWhatIfChip,
} from "./canvasHitTests.ts";
import type { CanvasPointerState } from "./pointerState.ts";

export type CanvasBackgroundDragKind = "pan" | "orbit";

/**
 * Resolves whether a background canvas drag gesture pans the viewport or orbits the 3D camera.
 * - `2d` mode: Left-drag, Right-drag, and `Shift + Left-drag` all pan the canvas (`"pan"`).
 * - `3d` volumetric space (`isVolumetric3D === true`):
 *   - Primary (`button === 0 && !shiftKey`) on empty canvas orbits the 3D camera (`"orbit"`).
 *   - Secondary (`button === 2 || shiftKey`) pans the canvas (`"pan"`).
 * - `2.5d` tabletop (`viewMode === "3d" && !isVolumetric3D`):
 *   - Primary (`button === 0 && !shiftKey`) pans the canvas (`"pan"`).
 *   - Secondary (`button === 2 || shiftKey`) orbits the camera (`"orbit"`).
 */
export function resolveCanvasBackgroundDragKind(
  button: number,
  shiftKey: boolean,
  viewMode: "2d" | "3d",
  isVolumetric3D: boolean,
): CanvasBackgroundDragKind {
  if (viewMode === "2d") {
    return "pan";
  }
  const isSecondaryGesture = button === 2 || (button === 0 && shiftKey);
  if (isVolumetric3D) {
    return isSecondaryGesture ? "pan" : "orbit";
  }
  return isSecondaryGesture ? "orbit" : "pan";
}

/** Mouse down starts a node, territory or swimlane drag, a pan, or a 3D orbit. */
export function wireCanvasMouseDown(
  canvas: HTMLCanvasElement,
  syncCanvasCursor: () => void,
  pointer: CanvasPointerState,
) {
  canvas.addEventListener("mousedown", (e) => {
    if (e.button === 0 || e.button === 1 || e.button === 2) {
      cancelPendingLayoutFit();
      // Suppress browser text/range selection (including Shift+mousedown extending an editor or
      // drawer selection onto the stage, PIT-46), while releasing focus from any prior input.
      e.preventDefault();
      if (typeof document !== "undefined") {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && activeEl !== document.body && activeEl !== canvas) {
          activeEl.blur?.();
        }
      }
    }
    wb.hoveredCardTooltipKey = null;
    hideCanvasHoverTooltip(canvas);
    const rect = getCachedCanvasBoundingRect(canvas);
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    // Clicking a `@source` row, causal row, `what-if` or plugin button inside an expanded node card acts as a direct button click
    if (
      e.button === 0 &&
      !e.shiftKey &&
      (hitTestSourceChip(worldMouseX, worldMouseY) ||
        hitTestWhatIfChip(worldMouseX, worldMouseY) ||
        hitTestPluginChip(worldMouseX, worldMouseY) ||
        hitTestCardRelation(worldMouseX, worldMouseY) ||
        hitTestCardEntityChip(worldMouseX, worldMouseY))
    ) {
      pointer.dragMoved = false;
      syncCanvasCursor();
      return;
    }

    // Check if primary unmodified left-click pressed down on a node, swimlane header, or territory header
    if (e.button === 0 && !e.shiftKey) {
      for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = wb.renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          pointer.draggingNode = {
            nodeId: b.node_id,
            branchId: b.branch_id,
            caseId: b.case_id,
            lineNumber: b.line_number,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startNodeWx: b.nodeWx,
            startNodeWy: b.nodeWy,
            startNodeWz: b.nodeWz ?? 0,
            moved: false,
          };
          pointer.dragMoved = false;
          syncCanvasCursor();
          return;
        }
      }

      // Clicking a cross-document edge bundle count badge acts as a direct button click rather than starting a pan
      if (hitTestEdgeBundleBadge(worldMouseX, worldMouseY)) {
        pointer.dragMoved = false;
        syncCanvasCursor();
        return;
      }

      // Check if pointer pressed down on a What-If swimlane's title header bar to drag all counterfactual nodes in that swimlane
      const hitSwimlaneHdr = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
      if (hitSwimlaneHdr) {
        wb.activelyDraggedSwimlaneKey = hitSwimlaneHdr.key;
        pointer.draggingSwimlane = {
          key: hitSwimlaneHdr.key,
          caseId: hitSwimlaneHdr.case_id,
          branchId: hitSwimlaneHdr.branch_id,
          pivotNodeId: hitSwimlaneHdr.pivot_node_id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectSwimlaneDragSnapshot(
            hitSwimlaneHdr.case_id,
            hitSwimlaneHdr.branch_id,
            wb.activeViewMode,
          ),
          moved: false,
        };
        pointer.dragMoved = false;
        syncCanvasCursor();
        return;
      }

      // Check if pointer pressed down on a territory's title header bar to drag the entire territory
      const hitTerrHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
      if (hitTerrHeader) {
        pointer.draggingTerritory = {
          caseId: hitTerrHeader.case_id,
          relPath: hitTerrHeader.rel_path,
          title: hitTerrHeader.title,
          startClientX: e.clientX,
          startClientY: e.clientY,
          anchorWx: hitTerrHeader.anchorWx,
          anchorWy: hitTerrHeader.anchorWy,
          anchorWz: hitTerrHeader.anchorWz,
          snapshot: collectTerritoryCustomNodeSnapshot(hitTerrHeader.case_id, wb.activeViewMode),
          moved: false,
        };
        pointer.dragMoved = false;
        syncCanvasCursor();
        return;
      }
    }

    const dragKind = resolveCanvasBackgroundDragKind(
      e.button,
      e.shiftKey,
      wb.activeViewMode,
      isVolumetric3DSceneActive(),
    );
    pointer.dragMoved = false;
    pointer.orbitDownClientX = e.clientX;
    pointer.orbitDownClientY = e.clientY;
    pointer.dragStartX = e.clientX;
    pointer.dragStartY = e.clientY;
    wb.cameraTimelineLeadSec = 0;
    if (dragKind === "orbit") {
      pointer.isOrbitDragging = true;
      pointer.isDragging = false;
    } else {
      pointer.isDragging = true;
      pointer.isOrbitDragging = false;
    }
    syncCanvasCursor();
  });
}

/** Mouse leave, mouse up and window blur end every drag and persist dragged positions. */
export function wireCanvasPointerRelease(
  canvas: HTMLCanvasElement,
  syncCanvasCursor: () => void,
  pointer: CanvasPointerState,
) {
  canvas.addEventListener("mouseleave", () => {
    if (wb.activeCanvasViewId !== "builtin") return;
    pointer.isPointerOnCanvas = false;
    wb.hoveredCardTooltipKey = null;
    wb.hoveredEdgeBundleKey = null;
    hideCanvasHoverTooltip(canvas);
    notifyCanvasNodePointerLeave();
    if (
      !pointer.isDragging &&
      !pointer.isOrbitDragging &&
      !pointer.draggingNode &&
      !pointer.draggingTerritory &&
      !pointer.draggingSwimlane
    ) {
      const prevHoverNodeId = wb.hoveredNodeId;
      wb.hoveredNodeId = null;
      if (prevHoverNodeId !== null && wb.pluginHost) {
        wb.pluginHost.emitNodeHover(null);
      }
      wb.hoveredTerritoryId = null;
      wb.hoveredTerritoryHeaderId = null;
      wb.hoveredSwimlaneHeaderKey = null;
      wb.hoveredSourceChipKey = null;
      wb.hoveredWhatIfChipKey = null;
      wb.hoveredPluginChipKey = null;
      wb.hoveredCardRelationKey = null;
      wb.hoveredCardEntityChipKey = null;
      syncCanvasCursor();
    }
  });

  window.addEventListener("mouseup", () => {
    const hasActiveBuiltinDrag = Boolean(
      pointer.draggingSwimlane ||
        pointer.draggingTerritory ||
        pointer.draggingNode ||
        pointer.isDragging ||
        pointer.isOrbitDragging,
    );
    if (wb.activeCanvasViewId !== "builtin" && !hasActiveBuiltinDrag) {
      return;
    }
    if (pointer.draggingSwimlane) {
      if (pointer.draggingSwimlane.moved) {
        saveCustomNodePositionsToStorage();
      }
      pointer.draggingSwimlane = null;
      wb.activelyDraggedSwimlaneKey = null;
    }
    if (pointer.draggingTerritory) {
      if (pointer.draggingTerritory.moved) {
        saveCustomNodePositionsToStorage();
      }
      pointer.draggingTerritory = null;
    }
    if (pointer.draggingNode) {
      if (pointer.draggingNode.moved) {
        saveCustomNodePositionsToStorage();
      }
      pointer.draggingNode = null;
    }
    if ((pointer.isDragging || pointer.isOrbitDragging) && pointer.dragMoved) {
      saveCanvasViewportStateToStorage();
    }
    if (pointer.isOrbitDragging && pointer.dragMoved) {
      void callIpc("set_camera_orbit", {
        yaw: wb.targetCameraYaw,
        pitch: wb.targetCameraPitch,
      });
    }
    pointer.isDragging = false;
    pointer.isOrbitDragging = false;
    releaseHoverPeekGestureSuppression();
    syncCanvasCursor();
  });

  window.addEventListener("blur", () => {
    pointer.isPointerOnCanvas = false;
    pointer.draggingSwimlane = null;
    wb.activelyDraggedSwimlaneKey = null;
    pointer.draggingTerritory = null;
    pointer.draggingNode = null;
    pointer.isDragging = false;
    pointer.isOrbitDragging = false;
    if (wb.activeCanvasViewId !== "builtin") {
      return;
    }
    const prevHoverNodeId = wb.hoveredNodeId;
    wb.hoveredNodeId = null;
    if (prevHoverNodeId !== null && wb.pluginHost) {
      wb.pluginHost.emitNodeHover(null);
    }
    wb.hoveredCardTooltipKey = null;
    wb.hoveredEdgeBundleKey = null;
    hideCanvasHoverTooltip(canvas);
    notifyCanvasNodePointerLeave(true);
    releaseHoverPeekGestureSuppression();
    syncCanvasCursor();
    wakeCanvasFrameLoop();
  });
}
