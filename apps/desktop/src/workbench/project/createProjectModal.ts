import { resetCameraViewAndFit } from "../canvas/cameraFocus.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { cacheProjectFileContent, registerProjectAssets } from "./projectAssets.ts";
import {
  type BatchImportInputFile,
  type BatchProjectImportPlan,
  classifyImportedFile,
  planBatchProjectImport,
} from "./projectImport.ts";
import {
  applyCreateProjectModeSelection,
  type ProjectThemeTabId,
  switchCreateProjectThemeTab,
} from "./projectModes.ts";

export const readFileListToBatchInput = async (
  fileList: FileList | null | undefined,
): Promise<BatchImportInputFile[]> => {
  if (!fileList || fileList.length === 0) return [];
  const loaded: BatchImportInputFile[] = [];
  for (const file of Array.from(fileList)) {
    const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (relPath.split("/").some((part) => part.startsWith("."))) {
      continue;
    }
    const classified = classifyImportedFile(relPath, null, file.type, file.size);
    if (classified.isReadableMarkdown) {
      const content = await file.text();
      loaded.push({
        name: file.name,
        webkitRelativePath: relPath !== file.name ? relPath : undefined,
        content,
        type: file.type,
        size: file.size,
      });
    } else {
      loaded.push({
        name: file.name,
        webkitRelativePath: relPath !== file.name ? relPath : undefined,
        content: null,
        type: file.type,
        size: file.size,
        dataRef: `asset://${relPath} (${file.size} bytes)`,
      });
    }
  }
  return loaded;
};

export function wireCreateProjectModal(): void {
  const newProjBtn = document.getElementById("new-project-btn");
  const createProjModal = document.getElementById("create-project-modal");
  const closeProjModalBtn = document.getElementById("close-project-modal-btn");
  const cancelProjModalBtn = document.getElementById("cancel-project-modal-btn");
  const createProjForm = document.getElementById("create-project-form") as HTMLFormElement | null;
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjIdInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
  const newProjDescInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  const importMdZone = document.getElementById("new-proj-import-md-zone");
  const importMdInput = document.getElementById("new-proj-import-md-input") as HTMLInputElement | null;
  const importDirInput = document.getElementById("new-proj-import-dir-input") as HTMLInputElement | null;
  const importMdBtn = document.getElementById("new-proj-import-md-btn");
  const importDirBtn = document.getElementById("new-proj-import-dir-btn");
  const importMdStatus = document.getElementById("new-proj-import-md-status");
  const importMdClearBtn = document.getElementById("new-proj-import-md-clear-btn") as HTMLButtonElement | null;
  const importFileListEl = document.getElementById("new-proj-import-file-list");

  let pendingBatchImportFiles: BatchImportInputFile[] = [];

  const syncPendingImportedMdUi = () => {
    if (!importMdStatus) return;
    if (pendingBatchImportFiles.length === 0) {
      importMdZone?.classList.remove("has-files");
      importMdStatus.setAttribute("data-i18n", "modal.projImportMdEmpty");
      importMdStatus.textContent = t("modal.projImportMdEmpty");
      if (importMdClearBtn) importMdClearBtn.hidden = true;
      if (importFileListEl) {
        importFileListEl.hidden = true;
        importFileListEl.innerHTML = "";
      }
      if (importMdInput) importMdInput.value = "";
      if (importDirInput) importDirInput.value = "";
      return;
    }
    importMdZone?.classList.add("has-files");
    importMdStatus.removeAttribute("data-i18n");
    const names = pendingBatchImportFiles
      .slice(0, 4)
      .map((f) => f.webkitRelativePath || f.name)
      .join(", ");
    importMdStatus.textContent = tf("modal.projImportMdReady", {
      n: pendingBatchImportFiles.length,
      names: pendingBatchImportFiles.length > 4 ? `${names} ...` : names,
    });
    if (importMdClearBtn) importMdClearBtn.hidden = false;

    if (importFileListEl) {
      const curMode = newProjModeSelect?.value || "universal_core";
      const plan = planBatchProjectImport(pendingBatchImportFiles, curMode);
      const rows: string[] = [];
      for (const s of plan.sourceFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${s.relPath} → cases/${s.slug}.md</span><span class="ks-file-badge is-source">源文件 · AI 自动转化</span></div>`,
        );
      }
      for (const c of plan.caseFiles.filter((x) => !x.aiConverted)) {
        rows.push(
          `<div class="ks-import-file-row"><span>${c.relPath}</span><span class="ks-file-badge is-case">结构化卷宗</span></div>`,
        );
      }
      for (const p of plan.principleFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${p.relPath}</span><span class="ks-file-badge is-case">经验准则</span></div>`,
        );
      }
      for (const a of plan.assetFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${a.relPath} (${a.mimeType})</span><span class="ks-file-badge is-asset">非MD资源兼容</span></div>`,
        );
      }
      importFileListEl.innerHTML = rows.join("");
      importFileListEl.hidden = rows.length === 0;
    }
  };

  const handleSelectedBatchFiles = async (fileList: FileList | null | undefined, append = false) => {
    const loaded = await readFileListToBatchInput(fileList);
    if (loaded.length === 0) return;
    pendingBatchImportFiles = append ? [...pendingBatchImportFiles, ...loaded] : loaded;
    syncPendingImportedMdUi();

    if (!wb.createProjFieldsManuallyEdited) {
      const curMode = newProjModeSelect?.value || "universal_core";
      const plan = planBatchProjectImport(pendingBatchImportFiles, curMode);
      if (newProjNameInput) {
        newProjNameInput.value = plan.inferredProjectName;
      }
      if (newProjIdInput) {
        newProjIdInput.value = plan.inferredProjectSlug;
      }
    }
  };

  importMdBtn?.addEventListener("click", () => {
    importMdInput?.click();
  });
  importDirBtn?.addEventListener("click", () => {
    importDirInput?.click();
  });
  importMdInput?.addEventListener("change", () => {
    void handleSelectedBatchFiles(importMdInput.files, true);
  });
  importDirInput?.addEventListener("change", () => {
    void handleSelectedBatchFiles(importDirInput.files, true);
  });
  importMdClearBtn?.addEventListener("click", () => {
    pendingBatchImportFiles = [];
    syncPendingImportedMdUi();
  });
  importMdZone?.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    importMdZone.classList.add("drag-over");
  });
  importMdZone?.addEventListener("dragleave", () => {
    importMdZone.classList.remove("drag-over");
  });
  importMdZone?.addEventListener("drop", (ev) => {
    ev.preventDefault();
    importMdZone.classList.remove("drag-over");
    void handleSelectedBatchFiles(ev.dataTransfer?.files, true);
  });

  [newProjNameInput, newProjIdInput, newProjDescInput].forEach((inp) => {
    inp?.addEventListener("input", () => {
      wb.createProjFieldsManuallyEdited = true;
    });
  });

  document
    .querySelectorAll<HTMLElement>("#new-proj-theme-tabs [data-proj-theme-tab]")
    .forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const tabId = (tabBtn.dataset.projThemeTab || "universal") as ProjectThemeTabId;
        switchCreateProjectThemeTab(tabId, true);
      });
    });

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const modeId = cardEl.dataset.projModeCard || "universal_core";
        applyCreateProjectModeSelection(modeId, true);
      });
    });

  newProjModeSelect?.addEventListener("change", () => {
    applyCreateProjectModeSelection(newProjModeSelect.value || "universal_core", true);
  });

  if (newProjBtn && createProjModal) {
    newProjBtn.onclick = () => {
      wb.createProjFieldsManuallyEdited = false;
      pendingBatchImportFiles = [];
      syncPendingImportedMdUi();
      const curMode = newProjModeSelect?.value || "universal_core";
      applyCreateProjectModeSelection(curMode, true);
      createProjModal.classList.add("open");
      newProjNameInput?.focus();
    };
  }
  if (closeProjModalBtn && createProjModal) {
    closeProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }
  if (cancelProjModalBtn && createProjModal) {
    cancelProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }

  const applyBatchPlanToActiveProject = async (
    projectId: string,
    plan: BatchProjectImportPlan,
    strategy: "overwrite" | "skip_existing" = "overwrite",
  ) => {
    if (plan.assetFiles.length > 0) {
      registerProjectAssets(projectId, plan.assetFiles);
    }
    for (const src of plan.sourceFiles) {
      cacheProjectFileContent(projectId, src.relPath, src.content);
      await callIpc("save_markdown_file", {
        rel_path: src.relPath,
        content: src.content,
      });
    }
    for (const prin of plan.principleFiles) {
      cacheProjectFileContent(projectId, prin.relPath, prin.content);
      await callIpc("save_markdown_file", {
        rel_path: prin.relPath,
        content: prin.content,
      });
    }
    let firstCasePath: string | null = null;
    for (const c of plan.caseFiles) {
      if (strategy === "skip_existing" && c.overwritesExisting) {
        continue;
      }
      cacheProjectFileContent(projectId, c.relPath, c.content);
      await callIpc("save_markdown_file", {
        rel_path: c.relPath,
        content: c.content,
      });
      if (!firstCasePath) {
        firstCasePath = c.relPath;
      }
    }
    if (firstCasePath) {
      await callIpc("open_markdown_file", { rel_path: firstCasePath });
    }
  };

  if (createProjForm && createProjModal) {
    createProjForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
      const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;

      const project_id = idInput?.value.trim() || `proj-${Date.now()}`;
      const name = nameInput?.value.trim() || "New Keystave Project";
      const mode = modeSelect?.value || "universal_core";
      const description =
        descInput?.value.trim() || "Multi-document bi-temporal causal project";

      const filesToImport = [...pendingBatchImportFiles];
      pendingBatchImportFiles = [];
      syncPendingImportedMdUi();

      createProjModal.classList.remove("open");
      wb.showAllWhatIfBranches = false;
      await callIpc("create_project", { project_id, name, mode, description });

      if (filesToImport.length > 0) {
        const plan = planBatchProjectImport(filesToImport, mode, []);
        await applyBatchPlanToActiveProject(project_id, plan, "overwrite");
      }

      resetCameraViewAndFit(true);
      showToast(name, "NEW PROJECT");
    };
  }
}
