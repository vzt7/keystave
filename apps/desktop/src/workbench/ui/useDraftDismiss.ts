import { useRef } from "react";
import { dialogStore } from "../core/dialogStore.ts";
import { t } from "../core/i18n.ts";
import { openActionConfirmModal } from "../core/modals.ts";

type Editor = "nodeInspector" | "createWhatIf" | "whatIfStep" | "editWhatIfMeta";

// Only user-editable values belong here. Take the baseline when initializing the
// form, so neither new host snapshots nor transient picker state affect dismissal.
export function useDraftDismiss<T extends object>(
  editor: Editor,
  values: T,
  submitting: boolean,
  close: () => void,
) {
  const initialDraft = useRef<T | null>(null);
  const handleClose = () => {
    const state = dialogStore.getState();
    const { open, seq } = state[editor];
    if (!open || submitting || state.actionConfirm.isOpen) return;
    const initial = initialDraft.current;
    const changed = initial && (Object.keys(values) as Array<keyof T>).some(key => {
      if (values[key] === initial[key]) return false;
      // Removing and re-adding the same edges can produce a new, equivalent array.
      return !Array.isArray(values[key]) || JSON.stringify(values[key]) !== JSON.stringify(initial[key]);
    });
    if (!changed) {
      close();
      return;
    }

    // Discard only closes this instance, even if its original project is no longer active.
    openActionConfirmModal({
      actionKey: `discard-draft:${editor}:${seq}`,
      tone: "danger",
      title: t("confirm.discardDraftTitle"),
      description: t("confirm.discardDraftDesc"),
      confirmLabel: t("confirm.discardChanges"),
      cancelLabel: t("confirm.keepEditing"),
      onConfirm: () => {
        const current = dialogStore.getState()[editor];
        if (current.open && current.seq === seq) close();
      },
    });
  };
  return { initialDraft, handleClose };
}
