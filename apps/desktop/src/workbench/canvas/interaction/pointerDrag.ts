// Canvas mouse down / up: starts and ends node, territory, swimlane, pan and orbit drags.
import { hideCanvasHoverTooltip } from "../../core/dom.ts";
import { callIpc } from "../../core/ipc.ts";
import { wb } from "../../core/state.ts";
import { saveCustomNodePositionsToStorage } from "../customPositions.ts";
import { getCachedCanvasBoundingRect } from "../sceneBounds.ts";
import { saveCanvasViewportStateToStorage } from "../viewport.ts";
import {
  collectSwimlaneDragSnapshot,
  collectTerritoryCustomNodeSnapshot,
  hitTestCardRelation,
  hitTestPluginChip,
  hitTestSourceChip,
  hitTestSwimlaneHeader,
  hitTestTerritoryHeader,
  hitTestWhatIfChip,
} from "./canvasHitTests.ts";
import type { CanvasPointerState } from "./pointerState.ts";

/** Mouse down starts a node, territory or swimlane drag, a pan, or (right/alt) a 3D orbit. */
export function wireCanvasMouseDown(
  canvas: HTMLCanvasElement,
  syncCanvasCursor: () => void,
  pointer: CanvasPointerState,
) {
  canvas.addEventListener("mousedown", (e) => {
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
        hitTestCardRelation(worldMouseX, worldMouseY))
    ) {
      pointer.dragMoved = false;
      syncCanvasCursor();
      return;
    }

    if (e.button === 2 || e.shiftKey) {
      pointer.isOrbitDragging = true;
      pointer.dragMoved = false;
      pointer.orbitDownClientX = e.clientX;
      pointer.orbitDownClientY = e.clientY;
      pointer.dragStartX = e.clientX;
      pointer.dragStartY = e.clientY;
      wb.orbitPivotLock = null;
      syncCanvasCursor();
      return;
    }

    // Check if pointer pressed down on a node for free node dragging (Item 4)
    if (e.button === 0) {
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
          snapshot: collectTerritoryCustomNodeSnapshot(hitTerrHeader.case_id, wb.activeViewMode),
          moved: false,
        };
        pointer.dragMoved = false;
        syncCanvasCursor();
        return;
      }
    }

    pointer.isDragging = true;
    pointer.dragMoved = false;
    pointer.dragStartX = e.clientX;
    pointer.dragStartY = e.clientY;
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
    pointer.isPointerOnCanvas = false;
    wb.hoveredCardTooltipKey = null;
    hideCanvasHoverTooltip(canvas);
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
      syncCanvasCursor();
    }
  });

  window.addEventListener("mouseup", () => {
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
    syncCanvasCursor();
  });

  window.addEventListener("blur", () => {
    pointer.isPointerOnCanvas = false;
    wb.hoveredCardTooltipKey = null;
    hideCanvasHoverTooltip(canvas);
    pointer.draggingSwimlane = null;
    wb.activelyDraggedSwimlaneKey = null;
    pointer.draggingTerritory = null;
    pointer.draggingNode = null;
    pointer.isDragging = false;
    pointer.isOrbitDragging = false;
    syncCanvasCursor();
  });
}
