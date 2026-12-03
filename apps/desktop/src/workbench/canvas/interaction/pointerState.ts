// Canvas pointer state shared by the mouse handlers and the frame loop.
import type { SwimlaneDragSnapshot } from "../../../diffAndWhatIf.ts";
import type { TerritoryDragSnapshot } from "../customPositions.ts";

/** Drag / orbit state of the canvas pointer; one instance per canvas, created by `startDioramaAndBoardLoop`. */
export class CanvasPointerState {
  isDragging = false;
  isOrbitDragging = false;
  dragMoved = false;
  dragStartX = 0;
  dragStartY = 0;
  orbitDownClientX = 0;
  orbitDownClientY = 0;
  lastClientX = 0;
  lastClientY = 0;
  isPointerOnCanvas = false;
  // Item 4: Free Node & Territory Dragging State (works in both 2D and 2.5D/3D modes & auto-saves to localStorage)
  draggingNode: {
    nodeId: string;
    branchId: string;
    caseId: string;
    lineNumber: number;
    startClientX: number;
    startClientY: number;
    startNodeWx: number;
    startNodeWy: number;
    startNodeWz: number;
    moved: boolean;
  } | null = null;
  draggingTerritory: {
    caseId: string;
    relPath: string;
    title: string;
    startClientX: number;
    startClientY: number;
    anchorWx?: number;
    anchorWy?: number;
    anchorWz?: number;
    snapshot: TerritoryDragSnapshot;
    moved: boolean;
  } | null = null;
  draggingSwimlane: {
    key: string;
    caseId: string;
    branchId: string;
    pivotNodeId: string;
    startClientX: number;
    startClientY: number;
    snapshot: SwimlaneDragSnapshot;
    moved: boolean;
  } | null = null;
}
