import { centerCameraOnTerritory } from "../canvas/cameraFocus.ts";
import { escapeHtml, hideSidebarHoverTooltip, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { closeActiveCustomSelect, refreshAllCustomSelects } from "../toolbar/customSelect.ts";

export function wireCreateDocModal(): void {
  // Unified Create Case / Source Document Dialog (`#create-doc-modal`)
  const createDocModal = document.getElementById("create-doc-modal");
  const createDocForm = document.getElementById("create-doc-form") as HTMLFormElement | null;
  const docTitleInput = document.getElementById("new-doc-title") as HTMLInputElement | null;
  const docSlugInput = document.getElementById("new-doc-slug") as HTMLInputElement | null;
  const docPathPreview = document.getElementById("new-doc-path-preview");
  const docPathPrefix = document.getElementById("new-doc-path-prefix");
  const docSourceFields = document.getElementById("new-doc-source-fields");
  const docLinkedCaseSelect = document.getElementById(
    "new-doc-linked-case",
  ) as HTMLSelectElement | null;
  const docBodyTextarea = document.getElementById("new-doc-body") as HTMLTextAreaElement | null;
  const docKindHint = document.getElementById("create-doc-kind-hint");
  const docSubmitLabel = document.getElementById("submit-doc-modal-label");

  let activeDocModalKind: "case" | "source" = "case";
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

  const syncDocPathPreview = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    const fallback = activeDocModalKind === "source" ? `${dateStr}-field-note` : "2026-q4-strategy";
    const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallback);
    const projId = wb.SNAP?.active_project_id || "proj-2025-venture";
    const prefix = activeDocModalKind === "source" ? "sources" : "cases";
    if (docPathPrefix) {
      docPathPrefix.textContent = `${projId}/${prefix}/`;
    }
    if (docPathPreview) {
      docPathPreview.textContent = `${projId}/${prefix}/${slug}.md`;
    }
  };

  const syncCreateDocModalKindUi = (kind: "case" | "source", resetDefaults = true) => {
    const isTabSwitch = activeDocModalKind !== kind;
    activeDocModalKind = kind;
    closeActiveCustomSelect();
    createDocModal?.setAttribute("data-doc-modal-kind", kind);
    createDocModal
      ?.querySelectorAll<HTMLElement>("[data-doc-kind-tab]")
      .forEach((tabBtn) => {
        tabBtn.classList.toggle("active", tabBtn.dataset.docKindTab === kind);
      });

    if (docKindHint) {
      if (isTabSwitch) {
        docKindHint.style.opacity = "0";
        docKindHint.style.transform = "translateY(-2px)";
        requestAnimationFrame(() => {
          if (!docKindHint) return;
          docKindHint.textContent = t(kind === "source" ? "modal.sourceHint" : "modal.caseHint");
          docKindHint.style.opacity = "1";
          docKindHint.style.transform = "translateY(0)";
        });
      } else {
        docKindHint.textContent = t(kind === "source" ? "modal.sourceHint" : "modal.caseHint");
      }
    }
    if (docSubmitLabel) {
      docSubmitLabel.textContent = t(
        kind === "source" ? "modal.createSourceBtn" : "modal.createCaseBtn",
      );
    }
    if (docSourceFields) {
      docSourceFields.classList.toggle("open", kind === "source");
    }

    if (docLinkedCaseSelect && wb.SNAP) {
      const caseFiles = wb.SNAP.vault_files.filter((f) => f.kind === "case");
      const activeCase =
        caseFiles.find((f) => f.rel_path === wb.SNAP?.active_file_path) ?? caseFiles[0];
      docLinkedCaseSelect.innerHTML = caseFiles
        .map(
          (cf) =>
            `<option value="${escapeHtml(cf.id)}" ${cf.id === activeCase?.id ? "selected" : ""}>${escapeHtml(cf.title)} (${escapeHtml(cf.id)})</option>`,
        )
        .join("");
    }
    refreshAllCustomSelects();

    if (resetDefaults) {
      docSlugManuallyEdited = false;
      const dateStr = new Date().toISOString().slice(0, 10);
      const existingCount =
        (wb.SNAP?.vault_files.filter((f) => f.kind === kind).length ?? 0) + 1;
      if (kind === "source") {
        if (docTitleInput) {
          docTitleInput.value =
            wb.currentLang === "zh"
              ? `${dateStr} 随写与会议原始记录 #${existingCount}`
              : `${dateStr} Field & Meeting Note #${existingCount}`;
        }
        if (docSlugInput) {
          docSlugInput.value = `${dateStr}-note-${existingCount}`;
        }
        if (docBodyTextarea) {
          docBodyTextarea.value = "";
        }
      } else {
        if (docTitleInput) {
          docTitleInput.value =
            wb.currentLang === "zh"
              ? `2026 关键决策与因果复盘 #${existingCount}`
              : `2026 Strategic Case Review #${existingCount}`;
        }
        if (docSlugInput) {
          docSlugInput.value = `${dateStr}-case-${existingCount}`;
        }
      }
    }
    syncDocPathPreview();
  };

  const openCreateDocumentDialog = (kind: "case" | "source") => {
    hideSidebarHoverTooltip();
    closeAllKsModals();
    syncCreateDocModalKindUi(kind, true);
    createDocModal?.classList.add("open");
    requestAnimationFrame(() => {
      docTitleInput?.focus();
      docTitleInput?.select();
    });
  };

  createDocModal
    ?.querySelectorAll<HTMLElement>("[data-doc-kind-tab]")
    .forEach((tabBtn) => {
      tabBtn.onclick = () => {
        const nextKind = tabBtn.dataset.docKindTab === "source" ? "source" : "case";
        syncCreateDocModalKindUi(nextKind, true);
        docTitleInput?.focus();
      };
    });

  docTitleInput?.addEventListener("input", () => {
    if (!docSlugManuallyEdited && docSlugInput) {
      const dateStr = new Date().toISOString().slice(0, 10);
      const rawTitle = docTitleInput.value.trim();
      const asciiWords = rawTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (asciiWords.length >= 3) {
        docSlugInput.value = asciiWords.slice(0, 40);
      } else {
        const count = (wb.SNAP?.vault_files.filter((f) => f.kind === activeDocModalKind).length ?? 0) + 1;
        docSlugInput.value = `${dateStr}-${activeDocModalKind}-${count}`;
      }
    }
    syncDocPathPreview();
  });

  docSlugInput?.addEventListener("input", () => {
    docSlugManuallyEdited = true;
    syncDocPathPreview();
  });

  document.getElementById("close-doc-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createDocModal?.classList.remove("open");
  });
  document.getElementById("cancel-doc-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createDocModal?.classList.remove("open");
  });

  if (createDocForm && createDocModal) {
    createDocForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const dateStr = new Date().toISOString().slice(0, 10);
      const fallbackSlug =
        activeDocModalKind === "source" ? `${dateStr}-field-note` : "2026-q4-strategy";
      const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallbackSlug);
      const title = docTitleInput?.value.trim() || slug;
      const projId = wb.SNAP?.active_project_id || "proj-2025-venture";
      createDocModal.classList.remove("open");

      if (activeDocModalKind === "source") {
        const linkedCaseId =
          docLinkedCaseSelect?.value ||
          wb.SNAP?.vault_files.find((f) => f.kind === "case")?.id ||
          "2025-w-partnership";
        const rawBody = docBodyTextarea?.value.trim();
        await callIpc("create_source_file", {
          source_id: slug,
          title,
          body_markdown: rawBody && rawBody.length > 0 ? `## ${dateStr} 原始记录\n\n${rawBody}\n` : undefined,
          linked_case_id: linkedCaseId,
        });
        expandRightDrawer({ view: "doc" });
        showToast(`${projId}/sources/${slug}.md`, "SOURCE");
      } else {
        await callIpc("create_markdown_file", { case_id: slug, title });
        expandRightDrawer({ view: "doc" });
        centerCameraOnTerritory(slug);
        showToast(`${projId}/cases/${slug}.md`, "NEW DOC");
      }
    };
  }

  const newCaseBtn = document.getElementById("new-case-btn");
  if (newCaseBtn) {
    newCaseBtn.onclick = () => {
      openCreateDocumentDialog("case");
    };
  }

  const newSourceBtn = document.getElementById("new-source-btn");
  if (newSourceBtn) {
    newSourceBtn.onclick = () => {
      openCreateDocumentDialog("source");
    };
  }
}
