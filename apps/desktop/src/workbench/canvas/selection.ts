// Canvas node selection state machine and its sync into `wb`.
import { overlayBranchStatus } from "../../diffAndWhatIf.ts";
import type { NodeSpatialLayout, RuntimeSnapshot } from "../core/types.ts";
import { evaluateCurrentCanvasDocScope } from "../core/canvasScope.ts";
import { findSceneNode, findSnapNode } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { isSwitchingCanvasDocument } from "../core/ipc.ts";
import { resetCanvasFrameHoverState, wb } from "../core/state.ts";
import { isNodeKnownAsOf } from "./asOfTime.ts";
import { nodeSelectionKey, selectedDocumentIds, selectionBranchId, selectionNodeId } from "./nodeIdentity.ts";
import { canvasWaveEdges, triggerCausalSelectionWave } from "./causalWave.ts";
import {
  notifyCanvasNodePointerLeave,
  resetNodeDetailStore,
  syncNodeDetailSelection,
} from "./detailCard/nodeDetailStore.ts";
import { cancelPendingLayoutFit } from "./layoutFit.ts";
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

/** A single key comparison is enough for the common single-focus path. */
export function canvasFrameSelection() {
  const { selectedNodeIds, pinnedDetailNodeIds } = wb;
  const focusedKey = wb.focusedNodeKey?.replace(/^#/, "") ?? null;
  const hasSelection = selectedNodeIds.size > 0 || focusedKey !== null;
  const onlyFocused = focusedKey !== null &&
    (selectedNodeIds.size === 0 || (selectedNodeIds.size === 1 && selectedNodeIds.has(focusedKey)));
  const isNodeSelected = (key: string) =>
    key === focusedKey || (!onlyFocused && selectedNodeIds.has(key));
  return { selectedNodeIds, pinnedDetailNodeIds, focusedKey, hasSelection, isNodeSelected };
}

export function getCurrentCanvasSelectionState(): CanvasNodeSelectionState {
  return {
    selectedNodeIds: Array.from(wb.selectedNodeIds),
    pinnedDetailNodeIds: Array.from(wb.pinnedDetailNodeIds),
    focusedNodeId: wb.focusedNodeKey,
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
  cancelPendingLayoutFit();
  const prevFocusedId = wb.focusedNodeKey;
  const focusedKey = next.focusedNodeId ? nodeSelectionKey(next.focusedNodeId) : null;
  if (focusedKey !== prevFocusedId) wb.pendingCanvasEditorJump = null;

  wb.selectedNodeIds.clear();
  for (const id of next.selectedNodeIds) wb.selectedNodeIds.add(nodeSelectionKey(id));
  wb.pinnedDetailNodeIds.clear();
  for (const id of next.pinnedDetailNodeIds) wb.pinnedDetailNodeIds.add(nodeSelectionKey(id));
  wb.focusedNodeKey = focusedKey;
  wb.focusedChainMode = wb.pinnedDetailNodeIds.size > 0;
  const focusedBranch = focusedKey ? selectionBranchId(focusedKey) : null;
  syncNodeDetailSelection({
    selectedNodeIds: Array.from(wb.selectedNodeIds),
    focusedNodeId: focusedKey,
    focusedBranchId: focusedBranch,
  });
  if (focusedKey !== prevFocusedId) {
    triggerCausalSelectionWave(focusedKey, focusedKey && wb.SNAP ? canvasWaveEdges(wb.SNAP, wb.showAllWhatIfBranches) : []);
  }
  wakeCanvasFrameLoop();
  if (wb.pluginHost) {
    const selNode = wb.focusedNodeId
      ? findSnapNode(wb.focusedNodeId, focusedBranch) ?? null
      : null;
    wb.pluginHost.emitNodeSelect(selectedDocumentIds(wb.selectedNodeIds), selNode);
    wb.pluginHost.refreshActiveDynamicPanels();
  }
  hooks.syncCanvasViewState({ skipGraphHash: true });
}

/** Resolve callers with only a document ID against the current view. Inherited
 * baseline copies have no separate canvas node. Explicit hit-box keys bypass this. */
export function canvasKeyForDocumentId(id: string): string {
  const cleanId = nodeSelectionKey(id);
  if (!wb.SNAP || (wb.SNAP.overview?.branches?.length ?? 0) <= 1) return cleanId;
  const match = findSnapNode(cleanId);
  if (!match || match.branch_id === "main" || match.is_branch_step === false) return cleanId;
  if (match.is_branch_step === undefined && findSnapNode(cleanId, "main")?.branch_id === "main") return cleanId;
  return nodeSelectionKey(cleanId, match.branch_id);
}

export function setSingleCanvasNodeSelection(nodeId: string | null, pinDetail = false, branchId?: string) {
  if (!nodeId) {
    syncCanvasSelectionState({ selectedNodeIds: [], pinnedDetailNodeIds: [], focusedNodeId: null });
    return;
  }
  const key = branchId ? nodeSelectionKey(nodeId, branchId) : canvasKeyForDocumentId(nodeId);
  syncCanvasSelectionState({
    selectedNodeIds: [key],
    pinnedDetailNodeIds: pinDetail ? [key] : [],
    focusedNodeId: key,
  });
}

/** A selection belongs to one rendered branch. After a deletion or promotion
 * the same ID may still exist on main or as an inherited baseline copy. */
export function findSelectedCanvasNode(key: string, snap = wb.SNAP) {
  if (!snap?.scene?.nodes) return;
  const branch = selectionBranchId(key);
  const node = findSceneNode(snap.scene.nodes, selectionNodeId(key), branch, snap.active_branch_id, "tooltip");
  if (!node || (node.branch_id || "main") !== branch) return;
  if (branch !== "main" && node.is_branch_step === false) return;
  return node;
}

/** Resolve the same simulated status as the rendered canvas without treating a local twin as an overlay. */
export function withActiveBranchStatus(node: NodeSpatialLayout, snap: RuntimeSnapshot) {
  const active = snap.active_branch_id;
  if (!active || active === "main" || wb.showAllWhatIfBranches || node.branch_id !== "main") return node;
  const inherited = findSceneNode(snap.scene.nodes, nodeSelectionKey(node.node_id), active, active, "inspector");
  return inherited?.branch_id === active && !inherited.is_branch_step ? overlayBranchStatus(node, inherited) : node;
}

/** Do not let a future tab remain the inspector focus after a rewind. */
export function pruneHistoricalSelection() {
  const day = wb.SNAP?.scrubber_timestamp;
  if (!day) return;
  pruneCanvasNodeSelection(key => {
    const node = findSelectedCanvasNode(key);
    return !!node && isNodeKnownAsOf(node, day);
  });
}

export function shouldPruneByActiveFile() {
  return wb.canvasScope === "file" && !isSwitchingCanvasDocument();
}

/**
 * Prunes any selected, pinned, focused, or hovered nodes/territories that fall outside the active
 * document under `"file"` scope. Runs across both spatial canvas and plugin views (e.g. Kanban)
 * so floating inspectors, multi-select bars, and agent context chips never linger on dimmed docs.
 */
export function pruneOutOfScopeCanvasSelection(): boolean {
  if (!shouldPruneByActiveFile() || !wb.SNAP?.scene?.nodes) return false;

  const isNodeSelectable = (key: string): boolean => {
    const node = findSelectedCanvasNode(key);
    if (!node) return false;
    return evaluateCurrentCanvasDocScope(node.case_id, undefined, wb.SNAP, "file", node.tier).isSelectable;
  };

  const prunedSelection = pruneCanvasNodeSelection(isNodeSelectable);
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

  return prunedSelection;
}

export function pruneCanvasNodeSelection(isNodeSelectable: (key: string) => boolean): boolean {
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
  let nextFocused = wb.focusedNodeKey?.replace(/^#/, "") ?? null;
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
