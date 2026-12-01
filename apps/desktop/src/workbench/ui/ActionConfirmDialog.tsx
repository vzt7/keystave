import { cn } from "cn";
import { useState } from "react";
import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#components/ui/dialog";
import { dialogStore } from "../core/dialogStore.ts";
import { t } from "../core/i18n.ts";
import { closeActionConfirmModal, confirmActionConfirmModal } from "../core/modals.ts";
import { useHudStore } from "./useHudStore.ts";

const TONE_DOT_CLASS = {
  danger: "bg-[#f43f5e]",
  warning: "bg-[#f59e0b]",
  valid: "bg-[#45bf82]",
} as const;

export function ActionConfirmDialog() {
  const state = useStore(dialogStore, (s) => s.actionConfirm);
  // Subscribe to language changes so fallback labels re-render on language switch.
  useHudStore((s) => s.lang);
  const [submitting, setSubmitting] = useState(false);

  const hasBadge = state.targetBadge.trim().length > 0;
  const hasDetail = state.targetDetail.trim().length > 0;
  const showTargetWell = hasBadge || hasDetail;

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await confirmActionConfirmModal();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={state.isOpen}
      onOpenChange={(open) => {
        if (!open && !submitting) {
          closeActionConfirmModal("dismiss");
        }
      }}
    >
      <DialogContent
        id="ks-action-confirm-modal"
        data-action-confirm-dialog="true"
        data-confirm-tone={state.tone}
        data-confirm-action-key={state.actionKey ?? ""}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle id="action-confirm-modal-title">
            {state.title || t("confirm.defaultTitle")}
          </DialogTitle>
          <DialogDescription id="action-confirm-modal-subtitle">
            {state.description || t("confirm.defaultSubtitle")}
          </DialogDescription>
        </DialogHeader>

        {showTargetWell ? (
          <div
            id="action-confirm-modal-target"
            className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/60 px-3 py-2.5"
          >
            <div className="flex items-center gap-2">
              <span
                id="action-confirm-modal-dot"
                data-slot="badge-dot"
                className={cn("size-[5px] shrink-0 rounded-full", TONE_DOT_CLASS[state.tone])}
              />
              {hasBadge ? (
                <span
                  id="action-confirm-modal-badge"
                  className="truncate font-mono text-xs text-foreground"
                >
                  {state.targetBadge}
                </span>
              ) : null}
            </div>
            {hasDetail ? (
              <div
                id="action-confirm-modal-detail"
                className="text-xs leading-relaxed text-muted-foreground"
              >
                {state.targetDetail}
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button
            id="cancel-action-confirm-modal-btn"
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => closeActionConfirmModal("cancel")}
          >
            <span id="cancel-action-confirm-modal-label">
              {state.cancelLabel || t("modal.cancelBtn")}
            </span>
          </Button>
          <Button
            id="submit-action-confirm-modal-btn"
            type="button"
            variant={state.tone === "danger" ? "destructive" : "default"}
            disabled={submitting}
            onClick={() => {
              void handleConfirm();
            }}
          >
            <span id="submit-action-confirm-modal-label">
              {state.confirmLabel || t("confirm.confirmBtn")}
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
