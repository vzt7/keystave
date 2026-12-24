// Shared `.ks-modal-backdrop` dialog behavior: close-all (Esc), backdrop / cancel clicks,
// and the reusable secondary confirmation dialog (`#ks-action-confirm-modal`).
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { dialogStore } from "./dialogStore.ts";
import { formatMutationHumanSummary, showToast } from "./dom.ts";
import { hooks } from "./hooks.ts";
import {
  stepActionConfirmModalState,
  type ActionConfirmTone,
} from "./hudModels.ts";
import { t, tf } from "./i18n.ts";
import { isReactOwned } from "./islands.ts";
import { closeAllPluginModals, pluginModalStore } from "./pluginModalStore.ts";
import { matchesScope, projectScope, type ProjectScope } from "./projectScope.ts";
import { wb } from "./state.ts";

export interface ActionConfirmDialogSpec {
  scope?: ProjectScope;
  actionKey: string;
  tone?: ActionConfirmTone;
  title: string;
  description: string;
  targetBadge?: string;
  targetDetail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
}

/** Opens `#ks-action-confirm-modal` (Base UI `<ActionConfirmDialog />`) with the given specification. */
export function openActionConfirmModal(spec: ActionConfirmDialogSpec): void {
  const scope = spec.scope ?? projectScope(wb.SNAP);
  if (!matchesScope(scope, wb.SNAP)) {
    showToast(t("doc.saveScopeChanged"), "ERROR");
    return;
  }
  closeActiveCustomSelect();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  const next = stepActionConfirmModalState(wb.actionConfirmModalState, {
    type: "open",
    actionKey: spec.actionKey,
    tone: spec.tone ?? "warning",
    title: spec.title,
    description: spec.description,
    targetBadge: spec.targetBadge ?? "",
    targetDetail: spec.targetDetail ?? "",
    confirmLabel: spec.confirmLabel || t("confirm.confirmBtn"),
    cancelLabel: spec.cancelLabel || t("modal.cancelBtn"),
  });
  wb.actionConfirmModalState = next;
  const confirm = () => {
    if (matchesScope(scope, wb.SNAP)) return spec.onConfirm();
  };
  wb.actionConfirmPendingCallback = confirm;
  dialogStore.getState().setActionConfirm(next, confirm);
}

/** Closes `#ks-action-confirm-modal` without executing the pending action. */
export function closeActionConfirmModal(reason: "cancel" | "dismiss" = "dismiss"): void {
  wb.actionConfirmModalState = stepActionConfirmModalState(wb.actionConfirmModalState, {
    type: reason,
  });
  wb.actionConfirmPendingCallback = null;
  dialogStore.getState().clearActionConfirm();
}

/** Confirms and executes the currently pending secondary confirmation callback, then closes the modal. */
export async function confirmActionConfirmModal(): Promise<boolean> {
  const storeState = dialogStore.getState();
  if (
    !wb.actionConfirmModalState.isOpen &&
    !wb.actionConfirmPendingCallback &&
    !storeState.actionConfirm.isOpen &&
    !storeState.actionConfirmCallback
  ) {
    return false;
  }
  const callback = storeState.actionConfirmCallback ?? wb.actionConfirmPendingCallback;
  wb.actionConfirmModalState = stepActionConfirmModalState(wb.actionConfirmModalState, {
    type: "confirm",
  });
  wb.actionConfirmPendingCallback = null;
  dialogStore.getState().clearActionConfirm();
  if (callback) {
    await callback();
  }
  return true;
}

/** Opens `#ks-action-confirm-modal` before reverting a recorded mutation via `undo_last_mutation`. */
export function requestUndoMutationWithConfirm(opts: {
  scope?: ProjectScope;
  mutationId?: string | null;
  summary?: string | null;
  relPath?: string | null;
  onConfirm: (mutationId?: string) => void | Promise<void>;
}): void {
  const recent = wb.SNAP?.overview?.recent_mutations ?? [];
  const matched = opts.mutationId != null
    ? recent.find((m) => m.mutation_id === opts.mutationId)
    : recent.find((m) => !m.undone);
  if (matched?.snapshot_unavailable) {
    showToast(t("diff.snapshotUnavailable"), "ERROR");
    return;
  }
  const mutationId = opts.mutationId ?? matched?.mutation_id;
  const targetBadge =
    opts.relPath?.trim() ||
    matched?.file_path?.trim() ||
    t("confirm.undoTargetFallback");
  const rawSummary = opts.summary?.trim() || matched?.summary?.trim() || "";
  const targetDetail = rawSummary ? formatMutationHumanSummary(rawSummary) : "";
  openActionConfirmModal({
    scope: opts.scope,
    actionKey: `undo-mutation::${mutationId ?? "latest"}`,
    tone: "danger",
    title: t("confirm.undoMutationTitle"),
    description: t("confirm.undoMutationDesc"),
    targetBadge,
    targetDetail,
    confirmLabel: t("confirm.undoMutationConfirmBtn"),
    onConfirm: () => opts.onConfirm(mutationId),
  });
}

/** Opens `#ks-action-confirm-modal` before clearing local `mutation_log` entries via `clear_mutation_log`. */
export function requestClearMutationLogWithConfirm(opts: {
  scope?: ProjectScope;
  count?: number;
  onConfirm: () => void | Promise<void>;
}): void {
  const count = Math.max(0, Math.floor(opts.count ?? 0));
  openActionConfirmModal({
    scope: opts.scope,
    actionKey: "clear-mutation-log",
    tone: "danger",
    title: t("confirm.clearMutationsTitle"),
    description: t("confirm.clearMutationsDesc"),
    targetBadge: count > 0 ? tf("confirm.clearMutationsBadge", { n: count }) : "",
    confirmLabel: t("confirm.clearMutationsConfirmBtn"),
    onConfirm: opts.onConfirm,
  });
}

/** Whether any legacy `.ks-modal-backdrop.open`, pending confirmation dialog, or React Base UI dialog is open. */
export function isModalOpen(): boolean {
  if (wb.actionConfirmModalState.isOpen) return true;
  if (dialogStore.getState().hasOpenDialog()) return true;
  if (pluginModalStore.getState().modals.length > 0) return true;
  if (typeof document === "undefined") return false;
  if (document.getElementById("ks-first-run-onboarding")?.getAttribute("data-open") === "true") {
    return true;
  }
  if (document.querySelector(".ks-modal-backdrop.open")) return true;
  return (
    document.querySelector(
      '#ks-react-portal [data-slot="dialog-content"]:not([data-closed]), #ks-react-root [data-slot="dialog-content"]:not([data-closed])',
    ) !== null
  );
}

/** Closes every open modal (plugin modals are torn down); returns whether any was open. */
export function closeAllKsModals(): boolean {
  closeActiveCustomSelect();
  let closedAny = closeAllPluginModals();
  if (dialogStore.getState().closeAll()) {
    closedAny = true;
  }
  if (wb.actionConfirmModalState.isOpen || wb.actionConfirmPendingCallback) {
    closeActionConfirmModal("dismiss");
    closedAny = true;
  }
  if (typeof document !== "undefined") {
    document
      .querySelectorAll<HTMLElement & { _cleanupModal?: () => void }>(".ks-modal-backdrop.open")
      .forEach((m) => {
        if (isReactOwned(m)) return;
        if (m.dataset.pluginModal === "true") {
          m._cleanupModal?.();
          m.remove();
        } else {
          m.classList.remove("open");
        }
        closedAny = true;
      });
  }
  return closedAny;
}

// Unified Modal Backdrop Click Wiring for remaining legacy `.ks-modal-backdrop` dialogs
export function wireModalBackdrops(): void {
  document.querySelectorAll<HTMLElement>(".ks-modal-backdrop").forEach((backdrop) => {
    if (isReactOwned(backdrop)) return;
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) {
        closeActiveCustomSelect();
        backdrop.classList.remove("open");
      }
    });
  });
}
