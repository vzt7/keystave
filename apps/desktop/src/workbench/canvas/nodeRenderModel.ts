// Node draw-order, spotlight, detail-card and cursor decisions (pure).
import { wb } from "../core/state.ts";
import { resolveNodeDetailCardTier } from "./detailCard/detailCardModel.ts";

let cachedTerritorySpotlightCaseId: string | null = null;
let cachedTerritorySpotlightNodesRef: unknown = null;
let cachedTerritorySpotlightSet: Set<string> = new Set();

/**
 * Resolves the case/territory ID currently receiving a Territory Spotlight (`方案 A`) when the user
 * hovers a territory's title header (`wb.hoveredTerritoryHeaderId`) or drags a territory (`activelyDraggedTerritoryId`).
 */
export function resolveActiveTerritorySpotlightId(
  activelyDraggedTerritoryId: string | null = null,
  hoveredTerritoryHeaderId: string | null = wb.hoveredTerritoryHeaderId,
): string | null {
  return activelyDraggedTerritoryId || hoveredTerritoryHeaderId || null;
}

/**
 * Active spotlight set:
 * - When a territory title header is hovered (`territorySpotlightId` is non-null), returns all nodes
 *   belonging to that territory (`方案 A：区域聚光灯`), taking precedence over any prior node selection.
 * - Otherwise returns ONLY the explicitly selected nodes (`selectedNodeIds`, or `[seedNodeId]` if passed).
 * Never runs a whole-graph BFS so `Shift + Click` multi-selection never lights up unselected nodes across the graph!
 */
export function computeActiveSpotlightSet(
  seedNodeId: string | null = wb.focusedNodeId,
  territorySpotlightId: string | null = wb.hoveredTerritoryHeaderId,
): Set<string> | null {
  if (territorySpotlightId && wb.SNAP) {
    const nodesRef = wb.SNAP.scene.nodes;
    if (
      cachedTerritorySpotlightCaseId !== territorySpotlightId ||
      cachedTerritorySpotlightNodesRef !== nodesRef
    ) {
      const nextSet = new Set<string>();
      for (const n of nodesRef) {
        if (n.case_id === territorySpotlightId) {
          nextSet.add(n.node_id.replace(/^#/, ""));
        }
      }
      cachedTerritorySpotlightCaseId = territorySpotlightId;
      cachedTerritorySpotlightNodesRef = nodesRef;
      cachedTerritorySpotlightSet = nextSet;
    }
    return cachedTerritorySpotlightSet;
  }
  if (wb.pluginSpotlightSet !== null) {
    return new Set<string>(wb.pluginSpotlightSet);
  }
  if (!wb.SNAP) return null;
  if (wb.selectedNodeIds.size > 0) {
    return new Set<string>(wb.selectedNodeIds);
  }
  if (!seedNodeId) return null;
  const cleanSeed = seedNodeId.replace(/^#/, "");
  return new Set<string>([cleanSeed]);
}

export function computeNodeDegreeStats(cleanId: string): { inDeg: number; outDeg: number; total: number } {
  if (!wb.SNAP) return { inDeg: 0, outDeg: 0, total: 0 };
  let inDeg = 0;
  let outDeg = 0;
  for (const e of wb.SNAP.scene.edges) {
    if (e.source_id.replace(/^#/, "") === cleanId) outDeg++;
    if (e.target_id.replace(/^#/, "") === cleanId) inDeg++;
  }
  return { inDeg, outDeg, total: inDeg + outDeg };
}

export interface NodeCanvasLayerRankInput {
  isSelectable: boolean;
  isOtherDoc?: boolean;
  isSelected: boolean;
  isFocused: boolean;
  isHovered: boolean;
  isHighlightedEntity?: boolean;
  inSpotlight?: boolean;
  expandMix: number;
  spotMix?: number;
}

/**
 * Computes the z-layer draw & hit-test rank for a canvas node (higher rank = drawn later on top & hit-tested first):
 * - Focused (clicked) node (`isFocused = true`) always sits on the highest layer (`320+`) above all overlapping entity/expanded cards.
 * - Multi-selected nodes (`isSelected = true`) sit right below the primary focused node (`240+`).
 * - Hovered nodes (`isHovered = true`) sit above unselected expanded cards (`180+`).
 * - Highlighted-entity expanded nodes (`isHighlightedEntity = true`) sit above rest nodes (`30+`).
 */
export function computeNodeCanvasLayerRank(params: NodeCanvasLayerRankInput): number {
  const expand = Math.max(
    0,
    Math.min(1, Number.isFinite(params.expandMix) ? params.expandMix : 0),
  );
  const spot = Math.max(
    0,
    Math.min(1, Number.isFinite(params.spotMix ?? 1) ? (params.spotMix ?? 1) : 1),
  );
  if (!params.isSelectable || params.isOtherDoc) {
    return expand * 0.1;
  }
  if (params.isFocused) {
    return 320 + (params.isHovered ? 30 : 0) + expand * 10 + spot * 2;
  }
  if (params.isSelected) {
    return 240 + (params.isHovered ? 25 : 0) + expand * 10 + spot * 2;
  }
  if (params.isHovered) {
    return 180 + expand * 10 + spot * 2;
  }
  if (params.isHighlightedEntity) {
    return 30 + (params.inSpotlight !== false ? 8 : 0) + expand * 10 + spot * 2;
  }
  return 10 + (params.inSpotlight !== false ? 4 : 0) + expand * 8 + spot * 2;
}

/**
 * Determines whether a node's full detail card should be expanded on the canvas:
 * - Hovering a node (`isHovered = true`) expands its detail card; moving the pointer away (`isHovered = false`)
 *   automatically closes it unless the node was pinned via `Shift + Click` or belongs to an active entity filter.
 * - Normal click (`isSelected = true`, `isShiftPinned = false`) does NOT pin the detail card open once hover leaves,
 *   unless an entity filter is active (`isHighlightedEntity = true`).
 * - `Shift + Click` (`isSelected = true`, `isShiftPinned = true`) pins the detail card open (`常驻`) until dismissed.
 */
export function shouldExpandNodeDetailCard(params: {
  isSelectable: boolean;
  isHovered: boolean;
  isSelected: boolean;
  isShiftPinned: boolean;
  isHighlightedEntity?: boolean;
}): boolean {
  return resolveNodeDetailCardTier(params) !== "none";
}

export interface Node3DVisualOpacityInput {
  isOtherDoc: boolean;
  isSelected: boolean;
  hasSelection: boolean;
  hasHighlightedEntity: boolean;
  spotMix: number;
  expandMix?: number;
  temporalPresence: number;
  branchAlphaMultiplier: number;
}

/**
 * Computes the unified `[0.0 .. 1.0]` visual opacity shared 1:1 between a 3D node sculpture
 * (`SdfNodeSculptureInput.opacity` / `drawSkeuomorphicLowPolyNodeModel`) and its floating 3D
 * caption (`drawNodeSandboxCaption3D` `ctx.globalAlpha`), so unselected nodes never vanish when
 * another node is selected and instead dim smoothly to the exact same opacity (`0.20`, or `0.12`
 * when an `@entity` thread is highlighted) as their captions.
 */
export function compute3DNodeVisualOpacity(input: Node3DVisualOpacityInput): number {
  const clamp01 = (v: number, fallback = 1): number =>
    Math.max(0, Math.min(1, Number.isFinite(v) ? v : fallback));
  const clampedSpot = clamp01(input.spotMix, 1);
  const rawExpand = clamp01(input.expandMix ?? 0, 0);
  const smoothExpand = rawExpand * rawExpand * (3 - 2 * rawExpand);
  const clampedPresence = clamp01(input.temporalPresence, 1);
  const clampedBranch = clamp01(input.branchAlphaMultiplier, 1);

  const unselectedRestOpacity =
    (input.hasSelection && input.hasHighlightedEntity ? 0.12 : 0.20) + clampedSpot * 0.80;
  const baseOpacity = input.isOtherDoc
    ? 0.32
    : input.isSelected
      ? 1.0
      : Math.max(unselectedRestOpacity, smoothExpand);
  return Math.max(0, Math.min(1, baseOpacity * clampedPresence * clampedBranch));
}

/**
 * Resolves the active CSS cursor for the spatial canvas:
 * - Immediately turns into `"grabbing"` as soon as any canvas pan, 3D orbit, node drag, or territory drag starts (`mousedown`)
 *   and remains `"grabbing"` throughout the entire drag gesture (`mousemove`).
 * - Shows `"pointer"` when hovering a clickable `@source` citation pill.
 * - Shows `"grab"` when hovering a draggable/selectable node or a draggable territory title header bar, and `"default"` on idle canvas background.
 */
export function resolveCanvasCursorStyle(state: {
  isDraggingCanvas: boolean;
  isOrbitDragging: boolean;
  isDraggingNode: boolean;
  isDraggingTerritory?: boolean;
  isDraggingSwimlane?: boolean;
  isHoveringSourceChip: boolean;
  isHoveringTerritoryHeader?: boolean;
  isHoveringSwimlaneHeader?: boolean;
  isHoveringNode: boolean;
}): "grabbing" | "pointer" | "grab" | "default" {
  if (
    state.isDraggingCanvas ||
    state.isOrbitDragging ||
    state.isDraggingNode ||
    state.isDraggingTerritory ||
    state.isDraggingSwimlane
  ) {
    return "grabbing";
  }
  if (state.isHoveringSourceChip) {
    return "pointer";
  }
  if (state.isHoveringNode || state.isHoveringTerritoryHeader || state.isHoveringSwimlaneHeader) {
    return "grab";
  }
  return "default";
}
