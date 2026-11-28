import { useCallback, useRef, useState } from "react";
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
import { hudStore } from "../core/hudStore.ts";
import {
  closePluginModal,
  pluginModalStore,
  type PluginModalRequest,
} from "../core/pluginModalStore.ts";
import { PluginSlot } from "./PluginSlot.tsx";

function PluginModalDialogItem({
  modal,
  lang,
}: {
  modal: PluginModalRequest;
  lang: "zh" | "en";
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const [submitting, setSubmitting] = useState(false);

  const mountBody = useCallback(
    (host: HTMLElement) => {
      host.innerHTML = modal.bodyHtml;
      return () => {
        host.replaceChildren();
      };
    },
    [modal.bodyHtml],
  );

  const cancelLabel = modal.cancelText ?? (lang === "en" ? "Cancel" : "取消");
  const confirmLabel = modal.confirmText ?? (lang === "en" ? "Confirm" : "确认");

  const handleConfirm = async () => {
    if (!modal.onConfirm || submitting) return;
    const modalEl = popupRef.current;
    if (!modalEl) return;
    setSubmitting(true);
    try {
      const shouldClose = await modal.onConfirm(modalEl);
      if (shouldClose !== false) {
        closePluginModal(modal.id);
      }
    } catch (err) {
      modal.onError?.(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          closePluginModal(modal.id);
        }
      }}
    >
      <DialogContent
        ref={popupRef}
        id={modal.id}
        data-plugin-modal="true"
        data-plugin-id={modal.pluginId}
      >
        <DialogHeader>
          <DialogTitle>{modal.title}</DialogTitle>
          {modal.subtitle ? <DialogDescription>{modal.subtitle}</DialogDescription> : null}
        </DialogHeader>
        <PluginSlot slot={`modal:${modal.id}`} mount={mountBody} className="ks-modal-body" />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            data-plugin-modal-close="true"
            onClick={() => closePluginModal(modal.id)}
          >
            {cancelLabel}
          </Button>
          {modal.onConfirm ? (
            <Button
              type="button"
              data-plugin-modal-confirm="true"
              disabled={submitting}
              onClick={() => {
                void handleConfirm();
              }}
            >
              {confirmLabel}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PluginModalHost() {
  const modals = useStore(pluginModalStore, (s) => s.modals);
  const lang = useStore(hudStore, (s) => s.lang);
  if (modals.length === 0) return null;
  return (
    <>
      {modals.map((modal) => (
        <PluginModalDialogItem key={modal.id} modal={modal} lang={lang} />
      ))}
    </>
  );
}
