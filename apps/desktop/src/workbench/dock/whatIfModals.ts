// Trigger bridges for `<CreateWhatIfDialog />` and `<WhatIfStepDialog />`.
import type { WhatIfStepRelationKind } from "../../diffAndWhatIf.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { branchScope, projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { getResolvedWhatIfDetails } from "./whatIfModel.ts";

export function openCreateWhatIfModal(defaultPivotNodeId?: string): void {
  if (!wb.SNAP) return;
  const scope = projectScope(wb.SNAP);
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  dialogStore.getState().openCreateWhatIf(scope, defaultPivotNodeId ?? "");
}

export function openWhatIfStepModal(options?: {
  branchId?: string;
  editNodeId?: string;
  defaultTargetNodeId?: string;
  defaultRelation?: WhatIfStepRelationKind;
}): void {
  if (!wb.SNAP) return;
  const details = getResolvedWhatIfDetails();
  const resolvedBranch =
    (options?.branchId && options.branchId !== "main" ? options.branchId : null) ||
    (wb.SNAP.active_branch_id && wb.SNAP.active_branch_id !== "main"
      ? wb.SNAP.active_branch_id
      : null) ||
    details[0]?.branch_id;
  if (!resolvedBranch) {
    openCreateWhatIfModal(options?.defaultTargetNodeId);
    return;
  }

  const scope = branchScope(wb.SNAP, resolvedBranch);
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  dialogStore.getState().openWhatIfStep(scope, {
    branchId: resolvedBranch,
    editNodeId: options?.editNodeId,
    defaultTargetNodeId: options?.defaultTargetNodeId,
    defaultRelation: options?.defaultRelation,
  });
}

export function openEditWhatIfMetaModal(branchId: string): void {
  if (!wb.SNAP || !branchId || branchId === "main") return;
  const scope = branchScope(wb.SNAP, branchId);
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  dialogStore.getState().openEditWhatIfMeta(scope, branchId);
}

export function openWhatIfConfirmModal(
  action: "promote" | "discard",
  branchId: string,
): void {
  if (!wb.SNAP || !branchId || branchId === "main") return;
  const scope = branchScope(wb.SNAP, branchId);
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  dialogStore.getState().openWhatIfConfirm(scope, action, branchId);
}
