// What-if dock, sandbox drawer bar and promote/discard confirmation controller.
// Markup lives in `workbench/ui/WhatIfDockIsland.tsx`.
import {
  stepWhatIfConfirmPopoverState,
  stepWhatIfViewState,
  type WhatIfConfirmActionKind,
} from "../../diffAndWhatIf.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  syncCanvasSelectionState,
} from "../canvas/selection.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { formatNodeHumanSummary, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { branchScope, matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { bumpWhatIfDockRev, setWhatIfConfirmAnchorLeftPx } from "./dockStore.ts";
import { syncBottomDockTabSlider } from "./dockTabSlider.ts";
import { openWhatIfConfirmModal, openWhatIfStepModal } from "./whatIfModals.ts";
import { formatWhatIfFriendlyName, getResolvedWhatIfDetails } from "./whatIfModel.ts";

export function closeWhatIfConfirmPopover(reason: "cancel" | "dismiss" = "dismiss"): void {
  wb.whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(wb.whatIfConfirmPopoverState, {
    type: reason,
  });
  setWhatIfConfirmAnchorLeftPx(null);
  bumpWhatIfDockRev();
}

export function openWhatIfConfirmPopover(
  action: WhatIfConfirmActionKind,
  branchId: string,
  anchorEl?: HTMLElement | null,
): void {
  if (!branchId) return;
  wb.whatIfConfirmPopoverState = {
    ...stepWhatIfConfirmPopoverState(wb.whatIfConfirmPopoverState, { type: "open", action, branchId }),
    scope: branchScope(wb.SNAP, branchId),
  };
  let clampedX: number | null = null;
  if (typeof document !== "undefined") {
    const dockEl = document.getElementById("aeon-scrubber-dock");
    if (dockEl && anchorEl) {
      const dockRect = dockEl.getBoundingClientRect();
      const btnRect = anchorEl.getBoundingClientRect();
      if (dockRect.width > 0 && btnRect.width > 0) {
        const centerX = btnRect.left - dockRect.left + btnRect.width * 0.5;
        clampedX = Math.round(Math.max(158, Math.min(dockRect.width - 158, centerX)));
      }
    }
  }
  setWhatIfConfirmAnchorLeftPx(clampedX);
  bumpWhatIfDockRev();
}

export async function confirmWhatIfPopoverAction(): Promise<void> {
  const current = wb.whatIfConfirmPopoverState;
  const { branchId, action, scope } = current;
  if (!branchId || !action || !scope || current.submitting) return;
  current.submitting = true;
  bumpWhatIfDockRev();
  try {
    const applied = await applyWhatIfBranchAction(action, branchId, scope);
    if (applied && wb.whatIfConfirmPopoverState === current) {
      wb.whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(current, { type: "confirm" });
      setWhatIfConfirmAnchorLeftPx(null);
    }
  } finally {
    current.submitting = false;
    bumpWhatIfDockRev();
  }
}

/** Both confirmation surfaces retain the active branch at open, independently of the target. */
export async function applyWhatIfBranchAction(
  targetAction: WhatIfConfirmActionKind,
  targetBranch: string,
  scope: ProjectScope,
  caseId?: string,
): Promise<boolean> {
  const branchDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === targetBranch);
  const toastBranchName = formatWhatIfFriendlyName(targetBranch, branchDetail?.title);
  const { error } = await (targetAction === "promote"
    ? callIpcResult("promote_what_if_branch", {
        branch_id: targetBranch, ...(caseId ? { case_id: caseId } : {}),
      }, scope)
    : callIpcResult("discard_what_if_branch", { branch_id: targetBranch }, scope))
    .catch((reason: unknown) => ({ error: String(reason) }));
  if (error) {
    showToast(error, "ERROR");
    return false;
  }
  if (targetAction === "promote") {
    wb.hoveredWhatIfBranchId = null;
    wb.showAllWhatIfBranches = false;
    renderWhatIfBottomDock(true);
    revealOnCanvas({
      kind: "whatIf",
      focus: {
        kind: "main",
        pivotNodeId: branchDetail?.pivot_node_id,
      },
    });
    showToast(`${toastBranchName}：${t("whatif.promotedToast")}`, "PROMOTED");
    return true;
  }

  if (wb.hoveredWhatIfBranchId === targetBranch) wb.hoveredWhatIfBranchId = null;
  if (getResolvedWhatIfDetails().length === 0) {
    wb.showAllWhatIfBranches = false;
  }
  renderWhatIfBottomDock(true);
  if (wb.showAllWhatIfBranches) {
    revealOnCanvas({ kind: "whatIf", focus: { kind: "compare-all" } });
  } else if ((wb.SNAP?.active_branch_id || "main") === "main") {
    revealOnCanvas({
      kind: "whatIf",
      focus: {
        kind: "main",
        pivotNodeId: branchDetail?.pivot_node_id,
      },
    });
  }
  showToast(`${toastBranchName}：${t("whatif.discardedToast")}`, "DISCARDED");
  return true;
}

async function activateBranch(branchId: string): Promise<boolean> {
  const scope = projectScope(wb.SNAP);
  const { error } = await callIpcResult("set_active_branch", {
    branch_id: branchId,
    compare_with_main: true,
  }, scope);
  if (error) {
    showToast(error, "ERROR");
    return false;
  }
  return matchesScope({ ...scope, branch_id: branchId }, wb.SNAP);
}

export async function switchToMainlineWhatIfView(): Promise<void> {
  const prevBranch = wb.SNAP?.active_branch_id || "main";
  const wasShowAll = wb.showAllWhatIfBranches;
  const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
  const next = stepWhatIfViewState(
    { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
    { type: "switch_main" },
  );
  if (!(await activateBranch(next.activeBranchId))) return;
  wb.showAllWhatIfBranches = next.showAllBranches;
  renderWhatIfBottomDock(true);
  revealOnCanvas({
    kind: "whatIf",
    focus: {
      kind: "main",
      pivotNodeId: prevDetail?.pivot_node_id,
      fromCompareAll: wasShowAll,
    },
  });
  showToast(t("whatif.switchedMainToast"), "MAIN");
}

export async function toggleShowAllWhatIfView(): Promise<void> {
  const prevBranch = wb.SNAP?.active_branch_id || "main";
  const next = stepWhatIfViewState(
    { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
    { type: "toggle_show_all" },
  );
  if (prevBranch !== next.activeBranchId && !(await activateBranch(next.activeBranchId))) return;
  wb.showAllWhatIfBranches = next.showAllBranches;
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.55);
  if (wb.SNAP?.scene?.nodes) {
    for (const n of wb.SNAP.scene.nodes) {
      if (n.branch_id !== "main") {
        const cleanId = n.node_id.replace(/^#/, "");
        const key = `${cleanId}::${n.branch_id}`;
        const cur = wb.nodeTemporalStateMap.get(key);
        if (cur) {
          cur.pulse = 0.9;
        }
      }
    }
  }
  renderWhatIfBottomDock(true);
  if (wb.showAllWhatIfBranches) {
    revealOnCanvas({ kind: "whatIf", focus: { kind: "compare-all" } });
  } else if (next.activeBranchId !== "main") {
    revealOnCanvas({ kind: "whatIf", focus: { kind: "branch", branchId: next.activeBranchId } });
  } else {
    revealOnCanvas({ kind: "whatIf", focus: { kind: "main", fromCompareAll: true } });
  }
  showToast(
    wb.showAllWhatIfBranches ? t("whatif.showAllOnToast") : t("whatif.showAllOffToast"),
    "WHAT-IF",
  );
}

export async function clickWhatIfStatusPill(): Promise<void> {
  const prevBranch = wb.SNAP?.active_branch_id || "main";
  const wasShowAll = wb.showAllWhatIfBranches;
  const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
  const next = stepWhatIfViewState(
    { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
    { type: "click_status_pill" },
  );
  if (!next.changed) return;
  if (prevBranch !== next.activeBranchId && !(await activateBranch(next.activeBranchId))) return;
  wb.showAllWhatIfBranches = next.showAllBranches;
  renderWhatIfBottomDock(true);
  revealOnCanvas({
    kind: "whatIf",
    focus: {
      kind: "main",
      pivotNodeId: prevDetail?.pivot_node_id,
      fromCompareAll: wasShowAll,
    },
  });
  showToast(t("whatif.switchedMainToast"), "MAIN");
}

export async function selectWhatIfBranchCard(
  branchId: string,
  pivotId?: string,
): Promise<void> {
  if (!branchId) return;
  const next = stepWhatIfViewState(
    {
      activeBranchId: wb.SNAP?.active_branch_id || "main",
      showAllBranches: wb.showAllWhatIfBranches,
    },
    { type: "select_branch", branchId },
  );
  if (!(await activateBranch(next.activeBranchId))) return;
  wb.showAllWhatIfBranches = next.showAllBranches;
  renderWhatIfBottomDock(true);
  revealOnCanvas(
    {
      kind: "whatIf",
      focus: {
        kind: "branch",
        branchId: next.activeBranchId,
        pivotNodeId: pivotId,
      },
    },
    { motionEnergy: 0.72 },
  );
  const clickedDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === branchId);
  showToast(
    `${t("whatif.branchSummaryPrefix")}${formatWhatIfFriendlyName(branchId, clickedDetail?.title)}`,
    "WHAT-IF",
  );
}

export async function openWhatIfAddStepForBranch(branchId: string): Promise<void> {
  if (!branchId) return;
  if (wb.SNAP?.active_branch_id !== branchId || wb.showAllWhatIfBranches) {
    const destination = { ...projectScope(wb.SNAP), branch_id: branchId };
    if (!(await activateBranch(branchId)) || !matchesScope(destination, wb.SNAP)) return;
    wb.showAllWhatIfBranches = false;
    renderWhatIfBottomDock(true);
  }
  openWhatIfStepModal({ branchId });
}

export function setWhatIfHoverBranch(branchId: string | null): void {
  if (branchId === "main") {
    if (wb.showAllWhatIfBranches || wb.SNAP?.active_branch_id !== "main") {
      wb.hoveredWhatIfBranchId = "main";
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
    }
    return;
  }
  if (branchId) {
    wb.hoveredWhatIfBranchId = branchId;
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
    return;
  }
  if (wb.hoveredWhatIfBranchId !== null) {
    wb.hoveredWhatIfBranchId = null;
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
  }
}

export function clearWhatIfHoverBranchIf(branchId: string): void {
  if (wb.hoveredWhatIfBranchId === branchId) {
    wb.hoveredWhatIfBranchId = null;
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
  }
}

export function promoteActiveSandboxBranch(
  branchId: string,
  _friendlyName?: string,
  _caseId?: string,
): void {
  openWhatIfConfirmModal("promote", branchId);
}

export function discardActiveSandboxBranch(branchId: string): void {
  openWhatIfConfirmModal("discard", branchId);
}

export async function cloneWhatIfBranchAction(sourceBranchId: string): Promise<void> {
  if (!sourceBranchId || sourceBranchId === "main") return;
  const { snapshot: nextSnap, error } = await callIpcResult("clone_what_if_branch", {
    source_branch_id: sourceBranchId,
  }, branchScope(wb.SNAP, sourceBranchId));
  if (error) {
    showToast(error, "ERROR");
    return;
  }
  wb.showAllWhatIfBranches = false;
  const createdBranch =
    nextSnap?.active_branch_id && nextSnap.active_branch_id !== "main"
      ? nextSnap.active_branch_id
      : "";
  const createdDetail = createdBranch
    ? getResolvedWhatIfDetails().find((d) => d.branch_id === createdBranch)
    : undefined;
  renderWhatIfBottomDock(true);
  if (createdBranch) {
    revealOnCanvas({
      kind: "whatIf",
      focus: {
        kind: "branch",
        branchId: createdBranch,
        pivotNodeId: createdDetail?.pivot_node_id,
      },
    });
  }
  showToast(
    createdBranch
      ? `${t("whatif.clonedToast")}: ${formatWhatIfFriendlyName(createdBranch, createdDetail?.title)}`
      : t("whatif.clonedToast"),
    "WHAT-IF",
  );
}

export async function returnToMainlineFromSandboxBar(): Promise<void> {
  if (!(await activateBranch("main"))) return;
  wb.showAllWhatIfBranches = false;
  renderWhatIfBottomDock(true);
  showToast(t("whatif.switchedMainToast"), "MAIN");
}

export function focusWhatIfSandboxNode(cleanId: string, branchId: string): void {
  if (!cleanId) return;
  revealOnCanvas({ kind: "node", nodeId: cleanId, branchId }, { motionEnergy: 0.52 });
  const nextSel = applyCanvasNodeSelection(getCurrentCanvasSelectionState(), cleanId, false);
  syncCanvasSelectionState(nextSel);
}

export function confirmDeleteWhatIfSandboxNode(branchId: string, cleanId: string): void {
  if (!cleanId) return;
  const scope = branchScope(wb.SNAP, branchId);
  openActionConfirmModal({
    scope,
    actionKey: `whatif-delete-node::${branchId}::${cleanId}`,
    tone: "danger",
    title: t("confirm.deleteWhatIfNodeTitle"),
    description: t("confirm.deleteWhatIfNodeDesc"),
    targetBadge: `#${cleanId} (${branchId})`,
    targetDetail: formatNodeHumanSummary(`#${cleanId}`, 64),
    confirmLabel: t("confirm.deleteWhatIfNodeConfirmBtn"),
    onConfirm: async () => {
      const { error } = await callIpcResult("delete_what_if_node", {
        branch_id: branchId,
        node_id: cleanId,
      }, scope);
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      renderWhatIfBottomDock(true);
      showToast(`#${cleanId} ${t("whatif.stepDeletedToast")}`, "WHAT-IF");
    },
  });
}

export function renderWhatIfBottomDock(_forceRebuild = false): void {
  if (!wb.SNAP) return;
  const details = getResolvedWhatIfDetails();
  if (typeof document !== "undefined") {
    const countPill = document.getElementById("whatif-tab-count-pill");
    if (countPill) {
      if (countPill.hidden !== (details.length === 0)) countPill.hidden = details.length === 0;
      const nextCountText = String(details.length);
      if (countPill.textContent !== nextCountText) {
        countPill.textContent = nextCountText;
        syncBottomDockTabSlider(false);
      }
    }
    if (wb.activeBottomDockTab === "what-if") {
      document.getElementById("bottom-dock-summary")?.setAttribute("data-has-summary", "true");
    }
  }
  bumpWhatIfDockRev();
}
