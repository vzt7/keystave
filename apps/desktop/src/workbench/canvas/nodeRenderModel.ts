// Node draw-order, spotlight, detail-card and cursor decisions (pure).
import { contentMentionsEntity, extractEntityNameFromToken } from "../../entityAvatar.ts";
import { wb } from "../core/state.ts";
import { resolveNodeDetailCardTier } from "./detailCard/detailCardModel.ts";

let cachedTerritorySpotlightCaseId: string | null = null;
let cachedTerritorySpotlightNodesRef: unknown = null;
let cachedTerritorySpotlightSet: Set<string> = new Set();

let cachedEntitySpotlightName: string | null = null;
let cachedEntitySpotlightNodesRef: unknown = null;
let cachedEntitySpotlightRibbonsRef: unknown = null;
let cachedEntitySpotlightSet: Set<string> = new Set();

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
 * Resolves the entity name currently spotlighted on the canvas: transient sidebar hover preview
 * (`hoveredEntityName`) takes precedence over the locked entity filter (`highlightedEntity`).
 */
export function resolveActiveEntitySpotlightName(
  hoveredEntityName: string | null = wb.hoveredEntityName,
  highlightedEntity: string | null = wb.SNAP?.highlighted_entity ?? null,
): string | null {
  const hovered = hoveredEntityName?.replace(/^@+/, "").trim() ?? "";
  if (hovered) return hovered;
  const locked = highlightedEntity?.replace(/^@+/, "").trim() ?? "";
  return locked || null;
}

/**
 * Collects the clean node IDs matching `entityName` from the current snapshot (cached by snapshot
 * object identity so hovering entity rows never triggers a `SceneStatic` rebuild).
 * Combines Rust AST `entity_ribbons` (authoritative for stripped leading `@entity` tokens),
 * optional node-level `entities` arrays, and boundary-safe `@entity` mentions in `content`
 * (covering `what-if/*` branches and inline prose mentions without false substring hits).
 */
export function resolveEntitySpotlightNodeIds(entityName: string | null): Set<string> | null {
  const cleanEntity = extractEntityNameFromToken(entityName ?? "");
  if (!cleanEntity || !wb.SNAP?.scene) return null;
  const nodesRef = wb.SNAP.scene.nodes;
  const ribbonsRef = wb.SNAP.scene.entity_ribbons;
  if (
    cachedEntitySpotlightName !== cleanEntity ||
    cachedEntitySpotlightNodesRef !== nodesRef ||
    cachedEntitySpotlightRibbonsRef !== ribbonsRef
  ) {
    const nextSet = new Set<string>();
    const ribbons = ribbonsRef;
    if (ribbons && !Array.isArray(ribbons)) {
      const directRibbon = ribbons[cleanEntity];
      if (directRibbon && Array.isArray(directRibbon.node_ids)) {
        for (const id of directRibbon.node_ids) {
          nextSet.add(id.replace(/^#/, ""));
        }
      }
    }
    for (const n of nodesRef) {
      const cleanId = n.node_id.replace(/^#/, "");
      if (nextSet.has(cleanId)) continue;
      const explicitEntities = (n as { entities?: ReadonlyArray<string> }).entities;
      if (
        (Array.isArray(explicitEntities) &&
          explicitEntities.some((ent) => extractEntityNameFromToken(ent) === cleanEntity)) ||
        contentMentionsEntity(n.content, cleanEntity)
      ) {
        nextSet.add(cleanId);
      }
    }
    cachedEntitySpotlightName = cleanEntity;
    cachedEntitySpotlightNodesRef = nodesRef;
    cachedEntitySpotlightRibbonsRef = ribbonsRef;
    cachedEntitySpotlightSet = nextSet;
  }
  return cachedEntitySpotlightSet.size > 0 ? cachedEntitySpotlightSet : null;
}

/**
 * Active spotlight set (priority order):
 * 1. Hovered/dragged territory header (`territorySpotlightId`)
 * 2. Transient sidebar entity hover preview (`hoveredEntityName`)
 * 3. Plugin spotlight (`wb.pluginSpotlightSet`)
 * 4. Locked entity filter (`wb.SNAP.highlighted_entity`, unioned with any active node selection)
 * 5. Explicitly selected / focused nodes (`selectedNodeIds`, or `[seedNodeId]`)
 * Never runs a whole-graph BFS so `Shift + Click` multi-selection never lights up unselected nodes across the graph.
 */
export function computeActiveSpotlightSet(
  seedNodeId: string | null = wb.focusedNodeId,
  territorySpotlightId: string | null = wb.hoveredTerritoryHeaderId,
  hoveredEntityName: string | null = wb.hoveredEntityName,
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
  if (!wb.SNAP) return null;
  const hoverEntity = hoveredEntityName?.replace(/^@+/, "").trim() ?? "";
  if (hoverEntity) {
    const hoverSet = resolveEntitySpotlightNodeIds(hoverEntity);
    if (hoverSet) return hoverSet;
  }
  if (wb.pluginSpotlightSet !== null) {
    return new Set<string>(wb.pluginSpotlightSet);
  }
  const lockedEntity = wb.SNAP.highlighted_entity?.replace(/^@+/, "").trim() ?? "";
  if (lockedEntity) {
    const lockedSet = resolveEntitySpotlightNodeIds(lockedEntity);
    if (lockedSet) {
      if (wb.selectedNodeIds.size > 0 || seedNodeId) {
        const merged = new Set<string>(lockedSet);
        for (const id of wb.selectedNodeIds) merged.add(id.replace(/^#/, ""));
        if (seedNodeId) merged.add(seedNodeId.replace(/^#/, ""));
        return merged;
      }
      return lockedSet;
    }
  }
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
 * Determines whether a node's detail card should be expanded on the canvas:
 * - Hovering a node (`isHovered = true`) expands its detail card; moving the pointer away (`isHovered = false`)
 *   automatically closes it unless the node was pinned via `Shift + Click`.
 * - Normal click (`isSelected = true`, `isShiftPinned = false`) and active entity spotlighting keep nodes
 *   in their clean rest-state cards without bulk-expanding detail plaques.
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

type SpotlightEdge = { readonly sClean: string; readonly tClean: string; readonly isBranchVisible: boolean };

// SceneStatic replaces the array when endpoints or branch visibility change.
const neighborCache = new WeakMap<readonly SpotlightEdge[], {
  adjacency: Map<string, string[]>;
  seeds: Set<string>;
  neighbors: Set<string>;
}>();

/** Populate alongside the existing 3D edge mapping pass, once per static edge list. */
export function createSelectionNeighborIndex(edges: readonly SpotlightEdge[]) {
  const adjacency = new Map<string, string[]>();
  const add = (from: string, to: string) => {
    const list = adjacency.get(from);
    if (list) list.push(to);
    else adjacency.set(from, [to]);
  };
  const addEdge = ({ sClean, tClean, isBranchVisible }: SpotlightEdge) => {
    if (!isBranchVisible || sClean === tClean) return;
    add(sClean, tClean);
    add(tClean, sClean);
  };
  neighborCache.set(edges, { adjacency, seeds: new Set(), neighbors: new Set() });
  return { adjacency, addEdge };
}

export function directSelectionNeighbors(
  edges: readonly SpotlightEdge[],
  selected: ReadonlySet<string>,
  focused: string | null,
): ReadonlySet<string> {
  const previous = neighborCache.get(edges);
  const size = selected.size + (focused && !selected.has(focused) ? 1 : 0);
  if (previous && previous.seeds.size === size && (!focused || previous.seeds.has(focused))) {
    let same = true;
    for (const id of selected) {
      if (!previous.seeds.has(id)) {
        same = false;
        break;
      }
    }
    if (same) return previous.neighbors;
  }
  const seeds = new Set(selected);
  if (focused) seeds.add(focused);
  let adjacency = previous?.adjacency;
  if (!adjacency) {
    const index = createSelectionNeighborIndex(edges);
    for (const edge of edges) index.addEdge(edge);
    adjacency = index.adjacency;
  }
  const neighbors = new Set<string>();
  for (const seed of seeds) {
    const adjacent = adjacency.get(seed);
    if (!adjacent) continue;
    for (const id of adjacent) {
      if (!seeds.has(id)) neighbors.add(id);
    }
  }
  neighborCache.set(edges, { adjacency, seeds, neighbors });
  return neighbors;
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
 * caption (`drawNodeSandboxCaption3D` `ctx.globalAlpha`), with a continuous spotlight mix.
 * During selection direct neighbors settle at 0.60 (mix 0.5), other nodes at 0.20.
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
  isHoveringEdgeBundleBadge?: boolean;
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
  if (state.isHoveringSourceChip || state.isHoveringEdgeBundleBadge) {
    return "pointer";
  }
  if (state.isHoveringNode || state.isHoveringTerritoryHeader || state.isHoveringSwimlaneHeader) {
    return "grab";
  }
  return "default";
}
