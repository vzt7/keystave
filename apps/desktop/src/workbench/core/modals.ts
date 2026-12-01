// Shared `.ks-modal-backdrop` dialog behavior: close-all (Esc), backdrop / cancel clicks,
// and the reusable secondary confirmation dialog (`#ks-action-confirm-modal`).
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { dialogStore } from "./dialogStore.ts";
import { formatMutationHumanSummary } from "./dom.ts";
import {
  stepActionConfirmModalState,
  type ActionConfirmTone,
} from "./hudModels.ts";
import { t } from "./i18n.ts";
import { isReactOwned } from "./islands.ts";
import { closeAllPluginModals, pluginModalStore } from "./pluginModalStore.ts";
import { wb } from "./state.ts";

export interface ActionConfirmDialogSpec {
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

function syncActionConfirmModalDom(): void {
  if (typeof document === "undefined") return;
  const modal = document.getElementById("ks-action-confirm-modal");
  if (!modal) return;
  const st = wb.actionConfirmModalState;
  modal.dataset.confirmTone = st.tone;
  modal.dataset.confirmActionKey = st.actionKey ?? "";

  const titleEl = document.getElementById("action-confirm-modal-title");
  if (titleEl) titleEl.textContent = st.title;
  const subtitleEl = document.getElementById("action-confirm-modal-subtitle");
  if (subtitleEl) subtitleEl.textContent = st.description;

  const targetWell = document.getElementById("action-confirm-modal-target");
  const badgeEl = document.getElementById("action-confirm-modal-badge");
  const detailEl = document.getElementById("action-confirm-modal-detail");
  const hasBadge = st.targetBadge.trim().length > 0;
  const hasDetail = st.targetDetail.trim().length > 0;
  if (targetWell) {
    targetWell.toggleAttribute("hidden", !hasBadge && !hasDetail);
  }
  if (badgeEl) {
    badgeEl.textContent = st.targetBadge;
    badgeEl.toggleAttribute("hidden", !hasBadge);
  }
  if (detailEl) {
    detailEl.textContent = st.targetDetail;
    detailEl.toggleAttribute("hidden", !hasDetail);
  }

  const cancelLabelEl = document.getElementById("cancel-action-confirm-modal-label");
  if (cancelLabelEl) cancelLabelEl.textContent = st.cancelLabel || t("modal.cancelBtn");
  const submitLabelEl = document.getElementById("submit-action-confirm-modal-label");
  if (submitLabelEl) submitLabelEl.textContent = st.confirmLabel || t("confirm.confirmBtn");

  modal.classList.toggle("open", st.isOpen);
}

/** Opens `#ks-action-confirm-modal` with the given confirmation specification. */
export function openActionConfirmModal(spec: ActionConfirmDialogSpec): void {
  closeActiveCustomSelect();
  wb.actionConfirmModalState = stepActionConfirmModalState(wb.actionConfirmModalState, {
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
  wb.actionConfirmPendingCallback = spec.onConfirm;
  syncActionConfirmModalDom();
}

/** Closes `#ks-action-confirm-modal` without executing the pending action. */
export function closeActionConfirmModal(reason: "cancel" | "dismiss" = "dismiss"): void {
  wb.actionConfirmModalState = stepActionConfirmModalState(wb.actionConfirmModalState, {
    type: reason,
  });
  wb.actionConfirmPendingCallback = null;
  if (typeof document !== "undefined") {
    document.getElementById("ks-action-confirm-modal")?.classList.remove("open");
  }
}

/** Confirms and executes the currently pending secondary confirmation callback, then closes the modal. */
export async function confirmActionConfirmModal(): Promise<boolean> {
  if (!wb.actionConfirmModalState.isOpen && !wb.actionConfirmPendingCallback) {
    return false;
  }
  const callback = wb.actionConfirmPendingCallback;
  wb.actionConfirmModalState = stepActionConfirmModalState(wb.actionConfirmModalState, {
    type: "confirm",
  });
  wb.actionConfirmPendingCallback = null;
  if (typeof document !== "undefined") {
    document.getElementById("ks-action-confirm-modal")?.classList.remove("open");
  }
  if (callback) {
    await callback();
  }
  return true;
}

/** Opens `#ks-action-confirm-modal` before reverting a recorded mutation via `undo_last_mutation`. */
export function requestUndoMutationWithConfirm(opts: {
  mutationId?: string | null;
  summary?: string | null;
  relPath?: string | null;
  onConfirm: () => void | Promise<void>;
}): void {
  const recent = wb.SNAP?.overview?.recent_mutations ?? [];
  const matched = opts.mutationId
    ? recent.find((m) => m.mutation_id === opts.mutationId)
    : recent[0];
  const targetBadge =
    opts.relPath?.trim() ||
    matched?.file_path?.trim() ||
    t("confirm.undoTargetFallback");
  const rawSummary = opts.summary?.trim() || matched?.summary?.trim() || "";
  const targetDetail = rawSummary ? formatMutationHumanSummary(rawSummary) : "";
  openActionConfirmModal({
    actionKey: `undo-mutation::${opts.mutationId || matched?.mutation_id || "latest"}`,
    tone: "danger",
    title: t("confirm.undoMutationTitle"),
    description: t("confirm.undoMutationDesc"),
    targetBadge,
    targetDetail,
    confirmLabel: t("confirm.undoMutationConfirmBtn"),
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

// Unified Modal Backdrop Click & Cancel Button Wiring for all `.ks-modal-backdrop` dialogs
export function wireModalBackdrops(): void {
  document.querySelectorAll<HTMLElement>(".ks-modal-backdrop").forEach((backdrop) => {
    if (isReactOwned(backdrop)) return;
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) {
        closeActiveCustomSelect();
        if (backdrop.id === "ks-action-confirm-modal") {
          closeActionConfirmModal("dismiss");
        } else {
          backdrop.classList.remove("open");
        }
      }
    });
  });

  const createProjModal = document.getElementById("create-project-modal");
  document.getElementById("cancel-project-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createProjModal?.classList.remove("open");
  });

  document.getElementById("close-action-confirm-modal-btn")?.addEventListener("click", () => {
    closeActionConfirmModal("cancel");
  });
  document.getElementById("cancel-action-confirm-modal-btn")?.addEventListener("click", () => {
    closeActionConfirmModal("cancel");
  });
  document.getElementById("submit-action-confirm-modal-btn")?.addEventListener("click", () => {
    void confirmActionConfirmModal();
  });
}
