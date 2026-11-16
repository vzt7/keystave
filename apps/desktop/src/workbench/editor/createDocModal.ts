// Streamlined Create-Document Dialog (`#create-doc-modal`) for user Markdown documents (`sources/`).
import { hideSidebarHoverTooltip, showToast } from "../core/dom.ts";
import { callIpc } from "../core/ipc.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { localDateString } from "../../lib/localDate.ts";
import {
  activeProjectDisplayLabel,
  buildCreateSourcePayload,
  createDocDefaults,
  vaultPathLabel,
} from "./createDocModel.ts";

let openCreateDocumentDialogImpl: ((parentDir?: string) => void) | null = null;

export function openCreateDocumentDialog(parentDir = ""): void {
  if (openCreateDocumentDialogImpl) {
    openCreateDocumentDialogImpl(parentDir);
  }
}

function normalizeParentSubdir(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^sources\/?/, "");
}

export function wireCreateDocModal(): void {
  const createDocModal = document.getElementById("create-doc-modal");
  const createDocForm = document.getElementById("create-doc-form") as HTMLFormElement | null;
  const docTitleInput = document.getElementById("new-doc-title") as HTMLInputElement | null;
  const docSlugInput = document.getElementById("new-doc-slug") as HTMLInputElement | null;
  const docPathPreview = document.getElementById("new-doc-path-preview");
  const docPathPrefix = document.getElementById("new-doc-path-prefix");
  const docBodyTextarea = document.getElementById("new-doc-body") as HTMLTextAreaElement | null;

  let docSlugManuallyEdited = false;

  const sanitizeDocSlug = (raw: string, fallback: string): string => {
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/\.md$/i, "")
      .replace(/^[a-z0-9_-]+\/(?:cases|sources)\//i, "")
      .replace(/^(?:cases|sources)\//i, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return cleaned || fallback;
  };

  const nextSourceCount = () =>
    (wb.SNAP?.vault_files.filter(
      (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
    ).length ?? 0) + 1;

  const syncDocPathPreview = () => {
    const { fallbackSlug } = createDocDefaults(wb.currentLang, localDateString(), 1);
    const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallbackSlug);
    const projLabel = activeProjectDisplayLabel(wb.SNAP);
    const subDir = wb.pendingCreateDocParentDir;
    const prefix = subDir ? `sources/${subDir}` : "sources";
    if (docPathPrefix) {
      docPathPrefix.textContent = vaultPathLabel(projLabel, `${prefix}/`);
    }
    if (docPathPreview) {
      docPathPreview.textContent = vaultPathLabel(projLabel, `${prefix}/${slug}.md`);
    }
  };

  openCreateDocumentDialogImpl = (parentDir = "") => {
    if (wb.SNAP?.has_active_project === false) return;
    wb.pendingCreateDocParentDir = normalizeParentSubdir(parentDir);
    hideSidebarHoverTooltip();
    closeAllKsModals();

    docSlugManuallyEdited = false;
    const defaults = createDocDefaults(wb.currentLang, localDateString(), nextSourceCount());
    if (docTitleInput) {
      docTitleInput.value = defaults.title;
    }
    if (docSlugInput) {
      docSlugInput.value = defaults.slug;
    }
    if (docBodyTextarea) {
      docBodyTextarea.value = "";
    }
    syncDocPathPreview();

    createDocModal?.classList.add("open");
    requestAnimationFrame(() => {
      docTitleInput?.focus();
      docTitleInput?.select();
    });
  };

  docTitleInput?.addEventListener("input", () => {
    if (!docSlugManuallyEdited && docSlugInput) {
      const dateStr = localDateString();
      const rawTitle = docTitleInput.value.trim();
      const asciiWords = rawTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (asciiWords.length >= 3) {
        docSlugInput.value = asciiWords.slice(0, 40);
      } else {
        docSlugInput.value = `${dateStr}-doc-${nextSourceCount()}`;
      }
    }
    syncDocPathPreview();
  });

  docSlugInput?.addEventListener("input", () => {
    docSlugManuallyEdited = true;
    syncDocPathPreview();
  });

  document.getElementById("close-doc-modal-btn")?.addEventListener("click", () => {
    createDocModal?.classList.remove("open");
  });
  document.getElementById("cancel-doc-modal-btn")?.addEventListener("click", () => {
    createDocModal?.classList.remove("open");
  });

  if (createDocForm && createDocModal) {
    createDocForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const dateStr = localDateString();
      const { fallbackSlug } = createDocDefaults(wb.currentLang, dateStr, 1);
      const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallbackSlug);
      const title = docTitleInput?.value.trim() || slug;
      const projLabel = activeProjectDisplayLabel(wb.SNAP);
      const parentDir = wb.pendingCreateDocParentDir;
      wb.pendingCreateDocParentDir = "";
      createDocModal.classList.remove("open");

      await callIpc(
        "create_source_file",
        buildCreateSourcePayload({
          slug,
          title,
          today: dateStr,
          body: docBodyTextarea?.value ?? "",
          parentDir,
        }),
      );
      expandRightDrawer({ view: "doc" });
      const relOut = parentDir ? `sources/${parentDir}/${slug}.md` : `sources/${slug}.md`;
      showToast(vaultPathLabel(projLabel, relOut), "NEW DOC");
    };
  }

  const newSourceBtn = document.getElementById("new-source-btn");
  if (newSourceBtn) {
    newSourceBtn.onclick = () => {
      openCreateDocumentDialog("");
    };
  }
}
