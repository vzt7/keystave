import { nodeSelectionKey, selectionNodeRef } from "../canvas/nodeIdentity.ts";
import { widenCanvasScopeToProject } from "../canvas/scopeSync.ts";
import { findSelectedCanvasNode, syncCanvasSelectionState } from "../canvas/selection.ts";
import { getActiveCanvasViewHandle, revealOnCanvas } from "../canvasView/reveal.ts";
import { evaluateCurrentCanvasDocScope } from "../core/canvasScope.ts";
import { findSceneNode, formatMutationHumanSummary, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { branchGeneration, projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { stopTimelinePlayback, waitForScrubberIdle } from "../dock/timeline.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { syncMutationsUnreadBadge } from "../sidebar/leftSidebar.ts";
import { classifyActivitySource } from "./agentActivityModel.ts";
import { ensureCanvasStageForAgentAction } from "./agentContext.ts";
import { visitAgentTarget } from "./agentGuide.ts";
import { agentGuideStore, setMcpFollowing } from "./agentGuideStore.ts";

type Mutation = RuntimeSnapshot["overview"]["recent_mutations"][number];

/** Never infer a destination from prose. An ID is only meaningful in its
 * original document and branch generation, including in the compare view. */
export function resolveMcpTarget(edit: Mutation, snap = wb.SNAP) {
  const target = edit.canvas_target;
  if (!snap || !target || edit.undone || classifyActivitySource(edit.source_channel).kind !== "external") return null;
  const branch = target.branch_id;
  if (branch !== "main" && (!target.generation_id || branchGeneration(snap, branch) !== target.generation_id)) return null;
  const keys = new Set<string>();
  for (const id of target.node_ids) {
    if (target.inherited) {
      const overlay = findSceneNode(snap.scene.nodes, id, branch, branch, "inspector");
      if (overlay?.branch_id !== branch || overlay.is_branch_step !== false || overlay.case_id !== edit.case_id) continue;
    }
    const key = nodeSelectionKey(id, target.inherited ? "main" : branch);
    const node = findSelectedCanvasNode(key, snap);
    if (node && node.case_id === edit.case_id && node.tier !== "principle") keys.add(key);
  }
  for (const id of target.principle_ids) {
    const key = nodeSelectionKey(id);
    const node = findSelectedCanvasNode(key, snap);
    if (node?.tier === "principle" && node.case_id === target.principles_set) keys.add(key);
  }
  // Only an explicitly empty branch creation has a branch-only destination.
  if (!keys.size && (branch === "main" || target.node_ids.length || target.principle_ids.length)) return null;
  return { branch, keys: [...keys], inherited: target.inherited };
}

type Target = NonNullable<ReturnType<typeof resolveMcpTarget>>;

function inFileScope(target: Target) {
  if (wb.canvasScope !== "file") return true;
  return target.keys.length > 0 && target.keys.every(key => {
    const node = findSelectedCanvasNode(key);
    return node && evaluateCurrentCanvasDocScope(node.case_id, undefined, wb.SNAP, "file", node.tier).isSelectable;
  });
}

function canFollow(target: Target) {
  const state = agentGuideStore.getState();
  const snap = wb.SNAP;
  return wb.autoFollowExternalAgent && snap && wb.activeStageMode === "canvas" &&
    !state.restoring && !state.turn && !state.pending &&
    !document.body.classList.contains("ks-canvas-dragging") &&
    !wb.timelinePlaying && !snap.scrubber_timestamp && wb.pendingScrubberTimestamp === undefined &&
    (wb.showAllWhatIfBranches ? !target.inherited : target.branch === (snap.active_branch_id || "main")) &&
    inFileScope(target) && getActiveCanvasViewHandle().canAutoReveal?.() !== false;
}

function reveal(target: Target) {
  const { branch, keys } = target;
  if (!inFileScope(target)) widenCanvasScopeToProject({ persist: false });
  const first = keys[0];
  if (first) {
    syncCanvasSelectionState({
      selectedNodeIds: keys, focusedNodeId: first, pinnedDetailNodeIds: keys.length > 1 ? keys : [],
    });
    revealOnCanvas({ kind: "node", ...selectionNodeRef(first) }, { motionEnergy: 0.9 });
  } else {
    revealOnCanvas({ kind: "whatIf", focus: { kind: "branch", branchId: branch } });
  }
  hooks.renderAgentContextBar();
}

/** A deliberate History/notification visit may leave a slice or switch branches.
 * A background edit never does either. Re-resolve after every host response. */
export async function openMcpEdit(edit: Mutation, origin = projectScope(wb.SNAP)) {
  const resolve = () => {
    const scope = projectScope(wb.SNAP);
    if (scope.project_id !== origin.project_id || scope.project_root !== origin.project_root) return null;
    const live = wb.SNAP?.overview.recent_mutations.find(m => m.mutation_id === edit.mutation_id);
    return live && resolveMcpTarget(live);
  };
  if (!resolve()) {
    showToast(t("agent.guideOpenFailed"), "MCP");
    return;
  }
  setMcpFollowing(false);
  await visitAgentTarget(false, async current => {
    if (wb.timelinePlaying) stopTimelinePlayback();
    if (wb.pendingScrubberTimestamp !== undefined) {
      if (!await waitForScrubberIdle()) throw new Error("Timeline unavailable");
    }
    if (!current()) return;
    const target = resolve();
    if (!target) throw new Error("Missing MCP write");
    // Compare mode keeps main active. An inherited simulation or an empty
    // sandbox needs the single-branch view to show its actual state.
    const compare = wb.showAllWhatIfBranches && !target.inherited && target.keys.length > 0;
    const branch = compare ? "main" : target.branch;
    if ((wb.SNAP?.active_branch_id || "main") !== branch) {
      const { error } = await callIpcResult("set_active_branch", { branch_id: branch, compare_with_main: true });
      if (!current()) return;
      if (error || wb.SNAP?.active_branch_id !== branch || !resolve()) throw new Error("Missing branch");
    }
    if (!compare && wb.showAllWhatIfBranches) {
      wb.showAllWhatIfBranches = false;
      renderWhatIfBottomDock(true);
      hooks.syncTimelineDock();
      hooks.syncCanvasViewState();
    }
    if (wb.SNAP?.scrubber_timestamp) {
      const { error } = await callIpcResult("set_scrubber_timestamp", { timestamp: null });
      if (!current()) return;
      if (error || wb.SNAP?.scrubber_timestamp) throw new Error("Cannot show latest");
    }
    const next = resolve();
    if (!next || (wb.SNAP?.active_branch_id || "main") !== branch) throw new Error("Missing MCP write");
    ensureCanvasStageForAgentAction();
    reveal(next);
  }, undefined, "mcp");
}

export function detectExternalAgentMutationAndFollow() {
  if (!wb.SNAP) return;
  const recent = wb.SNAP.overview.recent_mutations ?? [];
  const previous = wb.lastKnownMutationId;
  wb.lastKnownMutationId = recent[0]?.mutation_id ?? "";
  if (previous === null || previous === wb.lastKnownMutationId) return;

  // A single snapshot may cover a burst of writes, including later local saves.
  const boundary = recent.findIndex(m => m.mutation_id === previous);
  const added = recent.slice(0, boundary < 0 ? recent.length : boundary)
    .filter(m => !m.undone && classifyActivitySource(m.source_channel).kind === "external");
  const latest = added[0];
  if (!latest) return;
  if (!(wb.activeSidebarTab === "mutations" && (wb.sidebarPinnedOpen || wb.sidebarHoverOpen))) {
    wb.agentUnreadActivity += added.length;
    syncMutationsUnreadBadge();
  }
  const target = resolveMcpTarget(latest);
  const follow = target && canFollow(target);
  const source = classifyActivitySource(latest.source_channel).clientName;
  const scope = projectScope(wb.SNAP);
  if (target && follow) {
    void visitAgentTarget(true, async () => reveal(target), undefined, "mcp")
      .catch(() => showToast(t("agent.guideOpenFailed"), "MCP"));
  }
  const summary = latest.summary.includes("#") ? latest.summary : formatMutationHumanSummary(latest.summary);
  showToast(summary, source === "MCP" ? "MCP" : `MCP / ${source}`, {
    description: t(follow ? "mcp.located" : "mcp.historyHint"),
    action: follow ? {
      label: t("mcp.pause"),
      onClick: () => setMcpFollowing(false),
    } : target ? {
      label: t("agent.activityFocus"),
      onClick: () => void openMcpEdit(latest, scope),
    } : undefined,
  });
}
