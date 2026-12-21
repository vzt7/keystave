import { useEffect, useRef, useState } from "react";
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
import { Input } from "#components/ui/input";
import { Textarea } from "#components/ui/textarea";
import { localDateString } from "#lib/localDate";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import {
  activeProjectDisplayLabel,
  buildCreateSourcePayload,
  createDocDefaults,
  vaultPathLabel,
} from "../editor/createDocModel.ts";
import { useHudStore } from "./useHudStore.ts";

function sanitizeDocSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/^[a-z0-9_-]+\/(?:cases|sources)\//i, "")
    .replace(/^(?:cases|sources)\//i, "")
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

function nextSourceCount(snap: RuntimeSnapshot | null): number {
  return (
    (snap?.vault_files.filter(
      (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
    ).length ?? 0) + 1
  );
}

interface NoteDraft {
  title: string;
  slug: string;
  body: string;
  slugManuallyEdited: boolean;
}

export function CreateDocDialog() {
  const dialog = useStore(dialogStore, (s) => s.createDoc);
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;

  // Unfinished notes stay in memory in this window, isolated by project, branch and folder.
  const drafts = useRef(new Map<string, NoteDraft>());
  const draftKey = JSON.stringify([dialog.scope, dialog.parentDir]);
  const [form, setForm] = useState<NoteDraft>({ title: "", slug: "", body: "", slugManuallyEdited: false });
  const { title, slug, body, slugManuallyEdited } = form;
  const [restored, setRestored] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!dialog.open) return;
    const activeSnap = storeSnap ?? wb.SNAP;
    const defaults = createDocDefaults(lang, localDateString(), nextSourceCount(activeSnap));
    const draft = drafts.current.get(draftKey);
    setForm(draft ?? { title: defaults.title, slug: defaults.slug, body: "", slugManuallyEdited: false });
    setRestored(Boolean(draft));
    setSubmitting(false);
    const raf = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      if (!draft) titleInputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, dialog.seq]);

  const dateStr = localDateString();
  const { fallbackSlug } = createDocDefaults(lang, dateStr, 1);
  const sanitizedSlug = sanitizeDocSlug(slug, fallbackSlug);
  const projLabel = activeProjectDisplayLabel(snap);
  const prefix = dialog.parentDir ? `sources/${dialog.parentDir}` : "sources";
  const pathPrefix = vaultPathLabel(projLabel, `${prefix}/`);
  const pathPreview = vaultPathLabel(projLabel, `${prefix}/${sanitizedSlug}.md`);

  const edit = (patch: Partial<NoteDraft>) => {
    const next = { ...form, ...patch };
    drafts.current.set(draftKey, next);
    setForm(next);
  };

  const handleTitleChange = (nextTitle: string) => {
    let nextSlug = slug;
    if (!slugManuallyEdited) {
      const asciiWords = nextTitle
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (asciiWords.length >= 3) {
        nextSlug = asciiWords.slice(0, 40);
      } else {
        nextSlug = `${localDateString()}-doc-${nextSourceCount(snap)}`;
      }
    }
    edit({ title: nextTitle, slug: nextSlug });
  };

  const handleClose = () => {
    if (submitting) return;
    wb.pendingCreateDocParentDir = "";
    dialogStore.getState().closeCreateDoc();
  };

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting) return;
    const today = localDateString();
    const { fallbackSlug: submitFallback } = createDocDefaults(lang, today, 1);
    const resolvedSlug = sanitizeDocSlug(slug, submitFallback);
    const resolvedTitle = title.trim() || resolvedSlug;
    const parentDir = dialog.parentDir;

    setSubmitting(true);
    try {
      const { error } = await callIpcResult("create_source_file", {
        ...dialog.scope,
        ...buildCreateSourcePayload({ slug: resolvedSlug, title: resolvedTitle, today, body, parentDir }),
      }, dialog.scope);
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      if (drafts.current.get(draftKey) === form) drafts.current.delete(draftKey);
      if (dialogStore.getState().createDoc !== dialog) return;
      wb.pendingCreateDocParentDir = "";
      dialogStore.getState().closeCreateDoc();
      expandRightDrawer({ view: "doc" });
      const relOut = parentDir ? `sources/${parentDir}/${resolvedSlug}.md` : `sources/${resolvedSlug}.md`;
      showToast(vaultPathLabel(projLabel, relOut), "NEW DOC");
    } finally {
      if (dialogStore.getState().createDoc.seq === dialog.seq) setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent id="create-doc-modal" className="sm:max-w-lg">
        <form
          id="create-doc-form"
          className="flex flex-col gap-4"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle id="create-doc-modal-title">{t("modal.newDocTitle")}</DialogTitle>
            <DialogDescription id="create-doc-kind-hint">
              {t("modal.sourceHint")}
            </DialogDescription>
          </DialogHeader>
          {restored && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span role="status">{t("modal.docDraftKept")}</span>
              <Button
                type="button"
                variant="ghost"
                id="discard-doc-draft-btn"
                disabled={submitting}
                onClick={() => {
                  drafts.current.delete(draftKey);
                  const defaults = createDocDefaults(lang, localDateString(), nextSourceCount(snap));
                  setForm({ title: defaults.title, slug: defaults.slug, body: "", slugManuallyEdited: false });
                  setRestored(false);
                  titleInputRef.current?.focus();
                  titleInputRef.current?.select();
                }}
              >
                {t("modal.discardDocDraft")}
              </Button>
            </div>
          )}

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("modal.docTitleLabel")}</span>
            <Input
              ref={titleInputRef}
              id="new-doc-title"
              type="text"
              readOnly={submitting}
              value={title}
              onChange={(ev) => handleTitleChange(ev.target.value)}
              placeholder={t("modal.docTitlePlaceholder")}
              required
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span className="flex items-center justify-between gap-2">
              <span>{t("modal.docSlugLabel")}</span>
              <span
                id="new-doc-path-preview"
                className="max-w-[68%] truncate rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground"
              >
                {pathPreview}
              </span>
            </span>
            <div className="flex h-8 w-full items-center overflow-hidden rounded-lg border border-border bg-input focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50">
              <span
                id="new-doc-path-prefix"
                className="max-w-[52%] shrink-0 truncate border-r border-border bg-muted/60 px-2 font-mono text-xs text-muted-foreground"
              >
                {pathPrefix}
              </span>
              <input
                id="new-doc-slug"
                type="text"
                className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground"
                placeholder="meeting-notes"
                readOnly={submitting}
                value={slug}
                onChange={(ev) => edit({ slugManuallyEdited: true, slug: ev.target.value })}
                required
              />
              <span className="shrink-0 border-r-0 px-2 font-mono text-xs text-muted-foreground">
                .md
              </span>
            </div>
          </label>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("modal.docSourceBodyLabel")}</span>
            <Textarea
              id="new-doc-body"
              rows={3}
              readOnly={submitting}
              value={body}
              onChange={(ev) => edit({ body: ev.target.value })}
              placeholder={t("modal.docSourceBodyPlaceholder")}
            />
          </label>

          <DialogFooter>
            <Button
              id="cancel-doc-modal-btn"
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={handleClose}
            >
              <span>{t("modal.cancelBtn")}</span>
            </Button>
            <Button id="submit-doc-modal-btn" type="submit" disabled={submitting}>
              <span id="submit-doc-modal-label">{t("modal.createDocBtn")}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
