import { escapeHtml, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { cacheProjectFileContent } from "./projectAssets.ts";
import {
  buildProjectExportMarkdown,
  buildProjectExportPackage,
  type ProjectExportOptions,
  type ProjectExportScope,
} from "./projectExport.ts";

export function wireExportProjectModal(): void {
  // Desktop Top-Right Export Button & Multi-File Export Project Modal
  const topExportBtn = document.getElementById("top-export-project-btn");
  const exportProjModal = document.getElementById("export-project-modal");
  const closeExportModalBtn = document.getElementById("close-export-modal-btn");
  const cancelExportModalBtn = document.getElementById("cancel-export-modal-btn");
  const copyExportMdBtn = document.getElementById("copy-export-markdown-btn");
  const confirmExportBtn = document.getElementById("confirm-export-project-btn");
  const exportSummaryEl = document.getElementById("export-project-summary");
  const exportIncludeSourcesCb = document.getElementById("export-include-sources-cb") as HTMLInputElement | null;
  const exportIncludeDerivedCb = document.getElementById("export-include-derived-cb") as HTMLInputElement | null;
  const exportIncludeAssetsCb = document.getElementById("export-include-assets-cb") as HTMLInputElement | null;
  const exportFileListPreviewEl = document.getElementById("export-file-list-preview");
  let activeExportScope: ProjectExportScope = "sources_only";

  const getActiveExportOptions = (): ProjectExportOptions => ({
    includeSources: exportIncludeSourcesCb ? exportIncludeSourcesCb.checked : true,
    includeDerived: exportIncludeDerivedCb ? exportIncludeDerivedCb.checked : activeExportScope === "project_bundle",
    includeAssets: exportIncludeAssetsCb ? exportIncludeAssetsCb.checked : true,
  });

  const renderExportFilePreview = () => {
    if (!exportFileListPreviewEl) return;
    const pkg = buildProjectExportPackage(wb.SNAP, activeExportScope, getActiveExportOptions());
    if (exportSummaryEl) {
      exportSummaryEl.textContent = `${pkg.projectId} · 共导出 ${pkg.files.length} 个文件`;
    }
    exportFileListPreviewEl.innerHTML = pkg.files
      .map((f) => {
        const badgeLabel =
          f.category === "source_md"
            ? "源文件 .md"
            : f.category === "derived_case_md"
              ? "结构化卷宗 .md"
              : f.category === "derived_principle_md"
                ? "经验准则 .md"
                : f.category === "non_md_asset"
                  ? "非MD资源"
                  : "项目清单";
        const badgeCls =
          f.category === "source_md"
            ? "is-source"
            : f.category === "non_md_asset"
              ? "is-asset"
              : "is-case";
        // Vault paths are file names from disk: any character a file system allows can reach here.
        return `<div class="ks-export-file-row"><span>${escapeHtml(f.relPath)}</span><span class="ks-file-badge ${badgeCls}">${badgeLabel}</span></div>`;
      })
      .join("");
  };

  const syncExportScopeCards = (scope: ProjectExportScope) => {
    activeExportScope = scope;
    document
      .querySelectorAll<HTMLElement>("#export-scope-cards [data-export-scope]")
      .forEach((cardEl) => {
        const isMatch = cardEl.dataset.exportScope === scope;
        cardEl.classList.toggle("active", isMatch);
        cardEl.setAttribute("aria-checked", isMatch ? "true" : "false");
      });
    if (exportIncludeSourcesCb && exportIncludeDerivedCb) {
      if (scope === "sources_only") {
        exportIncludeSourcesCb.checked = true;
        exportIncludeDerivedCb.checked = false;
      } else if (scope === "project_bundle") {
        exportIncludeSourcesCb.checked = true;
        exportIncludeDerivedCb.checked = true;
      }
    }
    renderExportFilePreview();
  };

  document
    .querySelectorAll<HTMLElement>("#export-scope-cards [data-export-scope]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const raw = cardEl.dataset.exportScope;
        const scope: ProjectExportScope =
          raw === "project_bundle" ? "project_bundle" : raw === "active_doc" ? "active_doc" : "sources_only";
        syncExportScopeCards(scope);
      });
    });

  [exportIncludeSourcesCb, exportIncludeDerivedCb, exportIncludeAssetsCb].forEach((cb) => {
    cb?.addEventListener("change", () => {
      renderExportFilePreview();
    });
  });

  if (topExportBtn && exportProjModal) {
    topExportBtn.onclick = () => {
      const projId = wb.SNAP?.active_project_id || "default";
      if (wb.SNAP?.active_file_path && wb.SNAP?.active_file_content) {
        cacheProjectFileContent(projId, wb.SNAP.active_file_path, wb.SNAP.active_file_content);
      }
      syncExportScopeCards(activeExportScope);
      exportProjModal.classList.add("open");
    };
  }
  closeExportModalBtn?.addEventListener("click", () => exportProjModal?.classList.remove("open"));
  cancelExportModalBtn?.addEventListener("click", () => exportProjModal?.classList.remove("open"));

  copyExportMdBtn?.addEventListener("click", async () => {
    const exported = buildProjectExportMarkdown(wb.SNAP, activeExportScope, getActiveExportOptions());
    try {
      await navigator.clipboard?.writeText(exported.markdown);
    } catch {
      // ignore clipboard permission fallback in headless tests
    }
    exportProjModal?.classList.remove("open");
    showToast(t("modal.exportCopiedToast"), "EXPORT");
  });

  confirmExportBtn?.addEventListener("click", () => {
    const pkg = buildProjectExportPackage(wb.SNAP, activeExportScope, getActiveExportOptions());
    if (typeof document !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      for (const fileEntry of pkg.files) {
        const blob = new Blob([fileEntry.content], {
          type: `${fileEntry.mimeType};charset=utf-8`,
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileEntry.relPath.replace(/\//g, "__");
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    }
    exportProjModal?.classList.remove("open");
    showToast(t("modal.exportDownloadedToast"), "EXPORT");
  });
}
