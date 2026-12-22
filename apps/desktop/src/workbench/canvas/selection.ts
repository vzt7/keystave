// Canvas node selection state machine and its sync into `wb`.
import { evaluateCurrentCanvasDocScope } from "../core/canvasScope.ts";
import { hooks } from "../core/hooks.ts";
import { resetCanvasFrameHoverState, wb } from "../core/state.ts";
import { triggerCausalSelectionWave } from "./causalWave.ts";
import {
  notifyCanvasNodePointerLeave,
  resetNodeDetailStore,
  syncNodeDetailSelection,
} from "./detailCard/nodeDetailStore.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";

export interface CanvasNodeSelectionState {
  selectedNodeIds: string[];
  pinnedDetailNodeIds: string[];
  focusedNodeId: string | null;
}

export interface CanvasEmptyClickClearPlan {
  clearNodeSelection: boolean;
  clearEntityFilter: boolean;
}

/**
 * Layered dismissal order when clicking empty canvas background (mirrors Esc):
 * 1. If any canvas node is selected/pinned/focused, clear node selection first while keeping
 *    an active entity filter intact so users can step out of a node without losing the entity spotlight.
 * 2. Otherwise, if a locked entity spotlight is active, a single empty-canvas click clears it.
 */
export function resolveCanvasEmptyClickClearPlan(state: {
  hasNodeSelection: boolean;
  hasHighlightedEntity: boolean;
}): CanvasEmptyClickClearPlan {
  if (state.hasNodeSelection) {
    return { clearNodeSelection: true, clearEntityFilter: false };
  }
  if (state.hasHighlightedEntity) {
    return { clearNodeSelection: false, clearEntityFilter: true };
  }
  return { clearNodeSelection: false, clearEntityFilter: false };
}

/**
 * Pure state machine for Normal Click vs `Shift + Click` multi-selection on the spatial canvas:
 * - Normal Click (`isShiftClick = false`):
 *   - Replaces selection with ONLY the clicked node (`selectedNodeIds = [cleanId]`).
 *   - Clears `pinnedDetailNodeIds = []` so the detail card auto-closes when pointer hover leaves.
 * - `Shift + Click` (`isShiftClick = true` — Multi-Select & Pin Detail Card `常驻`):
 *   - If `cleanId` is already selected AND already pinned, toggles it off (removes from `selectedNodeIds` and `pinnedDetailNodeIds`).
 *   - Otherwise, adds `cleanId` to `selectedNodeIds` (preserving any already-selected nodes for multi-selection)
 *     and pins all currently selected nodes in `pinnedDetailNodeIds` so their expanded detail cards remain open (`常驻`).
 *   - Never runs whole-graph BFS (`computeConnectedSubgraph`) — only explicitly selected nodes in `selectedNodeIds` are highlighted.
 */
export function applyCanvasNodeSelection(
  prev: CanvasNodeSelectionState,
  clickedNodeId: string | null,
  isShiftClick: boolean,
): CanvasNodeSelectionState {
  if (!clickedNodeId) {
    return {
      selectedNodeIds: [],
      pinnedDetailNodeIds: [],
      focusedNodeId: null,
    };
  }
  const cleanId = clickedNodeId.replace(/^#/, "");
  if (!isShiftClick) {
    return {
      selectedNodeIds: [cleanId],
      pinnedDetailNodeIds: [],
      focusedNodeId: cleanId,
    };
  }

  const nextSelected = new Set(prev.selectedNodeIds.map((id) => id.replace(/^#/, "")));
  const nextPinned = new Set(prev.pinnedDetailNodeIds.map((id) => id.replace(/^#/, "")));

  if (nextSelected.has(cleanId) && nextPinned.has(cleanId)) {
    nextSelected.delete(cleanId);
    nextPinned.delete(cleanId);
    const remaining = Array.from(nextSelected);
    return {
      selectedNodeIds: remaining,
      pinnedDetailNodeIds: Array.from(nextPinned),
      focusedNodeId: remaining.length > 0 ? remaining[remaining.length - 1] : null,
    };
  }

  nextSelected.add(cleanId);
  for (const id of nextSelected) {
    nextPinned.add(id);
  }
  return {
    selectedNodeIds: Array.from(nextSelected),
    pinnedDetailNodeIds: Array.from(nextPinned),
    focusedNodeId: cleanId,
  };
}

export function getCurrentCanvasSelectionState(): CanvasNodeSelectionState {
  return {
    selectedNodeIds: Array.from(wb.selectedNodeIds),
    pinnedDetailNodeIds: Array.from(wb.pinnedDetailNodeIds),
    focusedNodeId: wb.focusedNodeId,
  };
}

/** Reset before restoring the incoming view. Its normal snapshot sync will refresh the panels. */
export function resetProjectCanvasInteractions() {
  const hadSelection = wb.focusedNodeId !== null || wb.selectedNodeIds.size > 0;
  const hadHover = wb.hoveredNodeId !== null;
  wb.selectedNodeIds.clear();
  wb.pinnedDetailNodeIds.clear();
  wb.focusedNodeId = null;
  wb.focusedChainMode = false;
  resetCanvasFrameHoverState(wb);
  wb.hoveredWhatIfBranchId = null;
  wb.pluginSpotlightSet = null;
  triggerCausalSelectionWave(null, []);
  wb.pendingCanvasEditorJump = null;
  resetNodeDetailStore();

  // Animation keys are local to the graph. A copied project can reuse every node and edge ID.
  wb.nodeHoverLiftMap.clear();
  wb.nodeSpotlightMixMap.clear();
  wb.nodeEmphasisMixMap.clear();
  wb.nodeLightMix3DMap.clear();
  wb.nodeInfoExpandMap.clear();
  wb.nodeInspectMixMap.clear();
  wb.nodeTemporalStateMap.clear();
  wb.edgeHighlightMixMap.clear();
  wb.edgeParticleMixMap.clear();
  wb.edgeLightMix3DMap.clear();
  wb.territoryFocusAlphaMap.clear();
  wb.territoryHeaderHoverMixMap.clear();
  wb.volumetricCaptionVisibilityMap.clear();
  wb.volumetricCaptionLiftMap.clear();
  if (hadHover) wb.pluginHost?.emitNodeHover(null);
  if (hadSelection) wb.pluginHost?.emitNodeSelect([], null);
}

export function syncCanvasSelectionState(next: CanvasNodeSelectionState) {
  const prevFocusedId = wb.focusedNodeId;
  if (next.focusedNodeId !== prevFocusedId) wb.pendingCanvasEditorJump = null;
  wb.selectedNodeIds.clear();
  for (const id of next.selectedNodeIds) {
    wb.selectedNodeIds.add(id.replace(/^#/, ""));
  }
  wb.pinnedDetailNodeIds.clear();
  for (const id of next.pinnedDetailNodeIds) {
    wb.pinnedDetailNodeIds.add(id.replace(/^#/, ""));
  }
  wb.focusedNodeId = next.focusedNodeId ? next.focusedNodeId.replace(/^#/, "") : null;
  wb.focusedChainMode = wb.pinnedDetailNodeIds.size > 0;
  syncNodeDetailSelection({
    selectedNodeIds: Array.from(wb.selectedNodeIds),
    focusedNodeId: wb.focusedNodeId,
  });
  if (wb.focusedNodeId && wb.focusedNodeId !== prevFocusedId) {
    triggerCausalSelectionWave(wb.focusedNodeId, wb.SNAP?.scene?.edges ?? []);
  } else if (!wb.focusedNodeId && prevFocusedId) {
    triggerCausalSelectionWave(null, []);
  }
  wakeCanvasFrameLoop();
  if (wb.pluginHost) {
    const selNode = wb.focusedNodeId
      ? (wb.SNAP?.scene.nodes.find((n) => n.node_id.replace(/^#/, "") === wb.focusedNodeId) ?? null)
      : null;
    wb.pluginHost.emitNodeSelect(Array.from(wb.selectedNodeIds), selNode);
    wb.pluginHost.refreshActiveDynamicPanels();
  }
  hooks.syncCanvasViewState({ skipGraphHash: true });
}

export function setSingleCanvasNodeSelection(nodeId: string | null, pinDetail = false) {
  if (!nodeId) {
    syncCanvasSelectionState({ selectedNodeIds: [], pinnedDetailNodeIds: [], focusedNodeId: null });
    return;
  }
  const cleanId = nodeId.replace(/^#/, "");
  syncCanvasSelectionState({
    selectedNodeIds: [cleanId],
    pinnedDetailNodeIds: pinDetail ? [cleanId] : [],
    focusedNodeId: cleanId,
  });
}

/**
 * Prunes any selected, pinned, focused, or hovered nodes/territories that fall outside the active
 * document under `"file"` scope. Runs across both spatial canvas and plugin views (e.g. Kanban)
 * so floating inspectors, multi-select bars, and agent context chips never linger on dimmed docs.
 */
export function pruneOutOfScopeCanvasSelection(): boolean {
  if (wb.canvasScope !== "file" || !wb.SNAP?.scene?.nodes) return false;

  const nodeByCleanId = new Map<string, { case_id: string; tier?: string }>();
  for (const n of wb.SNAP.scene.nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    if (!nodeByCleanId.has(cleanId) || n.branch_id === "main") {
      nodeByCleanId.set(cleanId, n);
    }
  }

  const isNodeSelectable = (cleanId: string): boolean => {
    const node = nodeByCleanId.get(cleanId);
    if (!node) return true;
    return evaluateCurrentCanvasDocScope(node.case_id, undefined, wb.SNAP, "file").isSelectable;
  };

  let prunedSelection = false;
  const nextSelected: string[] = [];
  for (const selId of wb.selectedNodeIds) {
    const clean = selId.replace(/^#/, "");
    if (isNodeSelectable(clean)) {
      nextSelected.push(clean);
    } else {
      prunedSelection = true;
    }
  }
  const nextPinned: string[] = [];
  for (const pinId of wb.pinnedDetailNodeIds) {
    const clean = pinId.replace(/^#/, "");
    if (isNodeSelectable(clean)) {
      nextPinned.push(clean);
    } else {
      prunedSelection = true;
    }
  }
  let nextFocused = wb.focusedNodeId ? wb.focusedNodeId.replace(/^#/, "") : null;
  if (nextFocused && !isNodeSelectable(nextFocused)) {
    nextFocused = nextSelected.length > 0 ? nextSelected[nextSelected.length - 1]! : null;
    prunedSelection = true;
  }

  if (wb.hoveredNodeId) {
    const cleanHover = wb.hoveredNodeId.replace(/^#/, "");
    if (!isNodeSelectable(cleanHover)) {
      wb.hoveredNodeId = null;
      wb.pluginHost?.emitNodeHover(null);
      notifyCanvasNodePointerLeave(true);
    }
  }
  if (
    wb.hoveredTerritoryId &&
    !evaluateCurrentCanvasDocScope(wb.hoveredTerritoryId, undefined, wb.SNAP, "file").isSelectable
  ) {
    wb.hoveredTerritoryId = null;
  }
  if (
    wb.hoveredTerritoryHeaderId &&
    !evaluateCurrentCanvasDocScope(wb.hoveredTerritoryHeaderId, undefined, wb.SNAP, "file").isSelectable
  ) {
    wb.hoveredTerritoryHeaderId = null;
  }
  if (wb.hoveredEdgeBundleKey) {
    wb.hoveredEdgeBundleKey = null;
  }

  if (prunedSelection) {
    syncCanvasSelectionState({
      selectedNodeIds: nextSelected,
      pinnedDetailNodeIds: nextPinned,
      focusedNodeId: nextFocused,
    });
    hooks.renderAgentContextBar();
  }
  return prunedSelection;
}
