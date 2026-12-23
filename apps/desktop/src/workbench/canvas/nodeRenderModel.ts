// Node draw-order, spotlight, detail-card and cursor decisions (pure).
import { indexTerritoryFiles, nodeTerritoryKey } from "../layout/territoryIdentity.ts";
import { contentMentionsEntity, extractEntityNameFromToken } from "../../entityAvatar.ts";
import { wb } from "../core/state.ts";
import { resolveNodeDetailCardTier } from "./detailCard/detailCardModel.ts";

let cachedTerritorySpotlightCaseId: string | null = null;
let cachedTerritorySpotlightNodesRef: unknown = null;
let cachedTerritorySpotlightFilesRef: unknown = null;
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
  seedNodeId: string | null = wb.focusedNodeKey,
  territorySpotlightId: string | null = wb.hoveredTerritoryHeaderId,
  hoveredEntityName: string | null = wb.hoveredEntityName,
): Set<string> | null {
  if (territorySpotlightId && wb.SNAP) {
    const nodesRef = wb.SNAP.scene.nodes;
    if (
      cachedTerritorySpotlightCaseId !== territorySpotlightId ||
      cachedTerritorySpotlightFilesRef !== wb.SNAP.vault_files ||
      cachedTerritorySpotlightNodesRef !== nodesRef
    ) {
      const nextSet = new Set<string>();
      const files = indexTerritoryFiles(wb.SNAP.vault_files ?? []);
      for (const n of nodesRef) {
        if (nodeTerritoryKey(n, files) === territorySpotlightId) {
          nextSet.add(n.node_id.replace(/^#/, ""));
        }
      }
      cachedTerritorySpotlightCaseId = territorySpotlightId;
      cachedTerritorySpotlightNodesRef = nodesRef;
      cachedTerritorySpotlightFilesRef = wb.SNAP.vault_files;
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

/**
 * Selection keys distinguish main from same-ID what-if steps. Direct neighbors are the actual
 * slots of the wires' opposite endpoints, including any fallback to main.
 * Each static 3D layout owns this index and populates it while mapping wires.
 */
export function createSelectionNeighborIndex(selectionKeyAt: (slot: number) => string) {
  const adjacency = new Map<string, number[]>();
  let seeds = new Set<string>();
  let neighbors = new Set<number>();

  function add(from: string, to: number) {
    const list = adjacency.get(from);
    if (list) list.push(to);
    else adjacency.set(from, [to]);
  }

  function addEdge(source: number, target: number, isBranchVisible: boolean) {
    if (!isBranchVisible || source < 0 || target < 0 || source === target) return;
    add(selectionKeyAt(source), target);
    add(selectionKeyAt(target), source);
  }

  function matches(selected: ReadonlySet<string>, focused: string | null) {
    const size = selected.size + (focused && !selected.has(focused) ? 1 : 0);
    if (seeds.size !== size || (focused && !seeds.has(focused))) return false;
    for (const id of selected) if (!seeds.has(id)) return false;
    return true;
  }

  function neighborsFor(selected: ReadonlySet<string>, focused: string | null): ReadonlySet<number> {
    if (matches(selected, focused)) return neighbors;
    seeds = new Set(selected);
    if (focused) seeds.add(focused);
    neighbors = new Set<number>();
    for (const seed of seeds) {
      const adjacent = adjacency.get(seed);
      if (!adjacent) continue;
      for (const slot of adjacent) {
        if (!seeds.has(selectionKeyAt(slot))) neighbors.add(slot);
      }
    }
    return neighbors;
  }

  return { addEdge, neighborsFor };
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
