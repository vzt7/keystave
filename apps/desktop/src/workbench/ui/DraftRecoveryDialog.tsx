import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { Textarea } from "#components/ui/textarea";
import { dialogStore, type DraftRecovery } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";
import { useHudStore } from "./useHudStore.ts";

export function DraftRecoveryDialog() {
  const draft = useStore(dialogStore, s => s.draftRecovery);
  useHudStore(s => s.lang);
  const [confirming, setConfirming] = useState<DraftRecovery | null>(null);
  const [saving, setSaving] = useState<DraftRecovery | null>(null);
  const preview = useRef<HTMLTextAreaElement>(null);
  const { copy, copiedKind, manual } = useCopyFeedback(confirming === draft ? null : draft);
  useLayoutEffect(() => {
    if (manual?.canFocus) preview.current?.select();
  }, [manual]);
  if (!draft) return null;
  const busy = saving === draft;
  const discard = confirming === draft;
  const save = async () => {
    setSaving(draft);
    try {
      await draft.saveCopy();
    } catch (error) {
      showToast(String(error), "ERROR");
    } finally {
      setSaving(null);
    }
  };
  return (
    <Dialog open onOpenChange={open => {
      if (!open && !busy) dialogStore.setState({ draftRecovery: null });
    }}>
      <DialogContent id="ks-draft-recovery" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t("doc.recoveryTitle")}</DialogTitle>
          <DialogDescription>
            {discard ? t("doc.recoveryWarning") : draft.copyPath ? t("doc.recoveryHint") : t("doc.recoveryCopyHint")}
          </DialogDescription>
        </DialogHeader>
        <label className="grid min-w-0 gap-2 text-xs">
          <span className="break-all">{draft.location}</span>
          <Textarea ref={preview} readOnly value={draft.markdown} className="h-[28vh] resize-none font-mono" />
        </label>
        {draft.copyPath && !discard && <code className="break-all text-xs">{draft.copyPath}</code>}
        {manual && !discard && <span role="alert" className="text-xs">{t("copy.failed")}</span>}
        <DialogFooter>
          {discard ? (
            <>
              <Button variant="ghost" onClick={() => setConfirming(null)}>{t("modal.cancelBtn")}</Button>
              <Button variant="destructive" onClick={draft.discard}>{t("doc.recoveryConfirm")}</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setConfirming(draft)}>{t("doc.recoveryDiscard")}</Button>
              <Button variant="outline" disabled={busy || !draft.markdown} onClick={() => void copy("draft", draft.markdown)}>
                <CopyFeedback copied={copiedKind === "draft"} label={t("doc.recoveryCopy")} />
              </Button>
              {draft.copyPath && <Button disabled={busy} onClick={() => void save()}>{t("doc.recoverySave")}</Button>}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
