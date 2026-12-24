// A guide can span several tool calls, files and views. Keep the whole starting
// selection separate from the user's per-view, single-destination jump history.
import { shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import { isNodeKnownAsOf } from "../canvas/asOfTime.ts";
import { cancelPendingLayoutFit } from "../canvas/layoutFit.ts";
import { selectionBranchId, selectionNodeId } from "../canvas/nodeIdentity.ts";
import { restoreCanvasScopeMode } from "../canvas/scopeSync.ts";
import { findSelectedCanvasNode, getCurrentCanvasSelectionState, syncCanvasSelectionState } from "../canvas/selection.ts";
import {
  applyPersistedCanvasViewportState,
  getCurrentSettledCanvasViewportState,
  saveCanvasViewportStateToStorage,
} from "../canvas/viewport.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { activateCanvasView } from "../canvasView/viewHost.ts";
import { evaluateCurrentCanvasDocScope, nodeDocumentPath, resolveCurrentActiveCanvasDoc } from "../core/canvasScope.ts";
import { hooks } from "../core/hooks.ts";
import { callIpcResult, navigateDocument } from "../core/ipc.ts";
import { branchGeneration, matchesScope, projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { stopTimelinePlayback, waitForScrubberIdle } from "../dock/timeline.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { setCanvasDrawerState, setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import { syncCanvasEditorLine } from "../editor/editorCore.ts";
import { renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import { setOptimisticHighlightedEntity } from "../sidebar/sidebarStore.ts";
import { applyViewPreset } from "../toolbar/viewControls.ts";

export function captureAgentGuideOrigin() {
  const snap = wb.SNAP;
  if (!snap?.active_project_id || snap.has_active_project === false) return null;
  const scope = projectScope(snap);
  const selection = getCurrentCanvasSelectionState();
  const owners = new Map<string, { caseId: string; tier?: string; generation?: string }>();
  for (const key of selection.selectedNodeIds) {
    const node = findSelectedCanvasNode(key, snap);
    if (node) owners.set(key, {
      caseId: node.case_id, tier: node.tier, generation: branchGeneration(snap, selectionBranchId(key)),
    });
  }
  return {
    scope, selection, owners,
    generation: branchGeneration(snap, scope.branch_id),
    overlay: snap.show_what_if_overlay ?? true,
    compare: wb.showAllWhatIfBranches,
    date: wb.pendingScrubberTimestamp !== undefined ? wb.pendingScrubberTimestamp : snap.scrubber_timestamp ?? null,
    entity: snap.highlighted_entity ?? null,
    file: snap.active_file_path,
    canvasDoc: resolveCurrentActiveCanvasDoc(snap).activeRelPath,
    breadcrumb: wb.sourceReturnBreadcrumb && { ...wb.sourceReturnBreadcrumb },
    viewport: getCurrentSettledCanvasViewportState(),
    lookAtZ: wb.targetSandboxLookAtZ,
    view: wb.activeCanvasViewId,
    stage: wb.activeStageMode,
    panel: wb.rightPanelView,
    drawer: wb.canvasDrawerState,
    mode: wb.rightDrawerState.expandMode,
    dock: wb.activeBottomDockTab,
    dockOpen: wb.bottomDockOpenState.isOpen,
    dockPinned: wb.bottomDockOpenState.pinnedByClick,
  };
}

export type AgentGuideOrigin = NonNullable<ReturnType<typeof captureAgentGuideOrigin>>;

function restoreSelection(origin: AgentGuideOrigin) {
  const { selection, owners, date, scope, compare } = origin;
  // A deleted step may share its ID with a surviving mainline node or with
  // a replacement branch. Only restore members whose original owner survived.
  const selectedNodeIds = selection.selectedNodeIds.filter(key => {
    const node = findSelectedCanvasNode(key);
    const owner = owners.get(key);
    const branch = selectionBranchId(key);
    return node && owner && node.case_id === owner.caseId && node.tier === owner.tier &&
      branchGeneration(wb.SNAP, branch) === owner.generation &&
      shouldShowNodeInBranchView(branch, scope.branch_id, compare) && isNodeKnownAsOf(node, date) &&
      (wb.canvasScope !== "file" ||
        evaluateCurrentCanvasDocScope(node.case_id, undefined, wb.SNAP, "file", node.tier).isSelectable);
  });
  const kept = new Set(selectedNodeIds);
  const focusedNodeId = selection.focusedNodeId && kept.has(selection.focusedNodeId)
    ? selection.focusedNodeId : selectedNodeIds.at(-1) ?? null;
  syncCanvasSelectionState({
    selectedNodeIds, focusedNodeId, pinnedDetailNodeIds: selection.pinnedDetailNodeIds.filter(id => kept.has(id)),
  });
  if (focusedNodeId) {
    const node = findSelectedCanvasNode(focusedNodeId);
    if (node && origin.file && nodeDocumentPath(node) === origin.file) {
      syncCanvasEditorLine(node.line_number, selectionNodeId(focusedNodeId));
    }
    if (origin.view !== "builtin") {
      revealOnCanvas({ kind: "node", nodeId: selectionNodeId(focusedNodeId), branchId: selectionBranchId(focusedNodeId) });
    }
  }
}

function restoreView(origin: AgentGuideOrigin) {
  const { viewport } = origin;
  if (wb.activeViewPreset !== viewport.viewPreset) applyViewPreset(viewport.viewPreset, false);
  if (wb.activeCanvasViewId !== origin.view && !activateCanvasView(origin.view)) return false;
  wb.showAllWhatIfBranches = origin.compare;
  wb.lastActiveCanvasDocRelPath = origin.canvasDoc || null;
  const crumb = origin.breadcrumb;
  wb.sourceReturnBreadcrumb = crumb?.branchId && branchGeneration(wb.SNAP, crumb.branchId) !== crumb.branchGeneration
    ? null : crumb;
  restoreCanvasScopeMode(viewport.canvasScope ?? "project", { persist: false, notifyView: false });
  // Let scope and selection use the original document before showing any
  // inspector. Theme and layout preferences are not part of an Agent jump.
  wb.targetSandboxLookAtZ = wb.activeSandboxLookAtZ = origin.lookAtZ;
  wb.cameraTimelineLeadSec = 0;
  applyPersistedCanvasViewportState({
    panX: viewport.panX, panY: viewport.panY, zoom: viewport.zoom,
    cameraPitch: viewport.cameraPitch, cameraYaw: viewport.cameraYaw,
    viewMode: viewport.viewMode, viewPreset: viewport.viewPreset,
  });
  cancelPendingLayoutFit();
  restoreSelection(origin);
  saveCanvasViewportStateToStorage();
  setOptimisticHighlightedEntity(undefined);
  if (wb.activeBottomDockTab !== origin.dock) setActiveBottomDockTab(origin.dock);
  if ((!origin.dockOpen && wb.bottomDockOpenState.isOpen) ||
      (!origin.dockPinned && wb.bottomDockOpenState.pinnedByClick)) {
    applyBottomDockOpenState("dismiss");
  }
  if (origin.dockOpen && (!wb.bottomDockOpenState.isOpen || origin.dockPinned !== wb.bottomDockOpenState.pinnedByClick)) {
    applyBottomDockOpenState(origin.dockPinned ? "click_inside" : "open");
  }
  if (wb.rightPanelView !== origin.panel) setRightPanelView(origin.panel);
  if (wb.canvasDrawerState !== origin.drawer ||
      (origin.drawer === "expanded" && wb.rightDrawerState.expandMode !== origin.mode)) {
    setCanvasDrawerState(origin.drawer, undefined, origin.mode);
  }
  if (wb.activeStageMode !== origin.stage) setStageMode(origin.stage);
  renderWhatIfBottomDock();
  renderSourceAndProvenanceBar();
  hooks.syncTimelineDock();
  hooks.syncCanvasViewState();
  hooks.renderAgentContextBar();
  return true;
}

/** Restore through the normal editor/host gates. Never let a delayed reply
 * move the camera or replace a selection after the user took over. */
export async function restoreAgentGuideOrigin(origin: AgentGuideOrigin, stillCurrent: () => boolean): Promise<boolean> {
  const { scope, file, date, entity } = origin;
  const start = projectScope(wb.SNAP);
  const valid = (expected = scope) => stillCurrent() && !!wb.SNAP && wb.SNAP.has_active_project !== false &&
    matchesScope(expected, wb.SNAP) && origin.generation === branchGeneration(wb.SNAP, scope.branch_id) &&
    (!file || wb.SNAP.active_file_path === file || wb.SNAP.vault_files.some(f => f.rel_path === file));
  if (start.project_id !== scope.project_id || start.project_root !== scope.project_root || !valid(start)) return false;
  try {
    if (wb.timelinePlaying) stopTimelinePlayback();
    if (!await waitForScrubberIdle() || !valid(start)) return false;
    if (start.branch_id !== scope.branch_id || (wb.SNAP?.show_what_if_overlay ?? true) !== origin.overlay) {
      const { error } = await callIpcResult("set_active_branch", {
        branch_id: scope.branch_id, compare_with_main: origin.overlay,
      }, start);
      if (error || !valid()) return false;
    }
    if ((wb.SNAP?.scrubber_timestamp ?? null) !== date) {
      const { error } = await callIpcResult("set_scrubber_timestamp", { timestamp: date });
      if (error || !valid()) return false;
    }
    if ((wb.SNAP?.highlighted_entity ?? null) !== entity) {
      const { error } = await callIpcResult("highlight_entity_thread", { entity_name: entity });
      if (error || !valid()) return false;
    }
    const finish = () => valid() && (wb.SNAP?.show_what_if_overlay ?? true) === origin.overlay &&
      (wb.SNAP?.scrubber_timestamp ?? null) === date &&
      (wb.SNAP?.highlighted_entity ?? null) === entity && restoreView(origin);
    // Even a same-file return must wait behind any earlier open. An origin
    // without an active file still supersedes a hidden editor line jump.
    if (!file) {
      await navigateDocument("", "ensure");
      return finish();
    }
    return (await navigateDocument(file, "ensure", finish)) ?? false;
  } catch {
    return false;
  }
}
