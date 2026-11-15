// Colocated folder picker, 3-state directory adaptation, `#create-project-modal`, and `#relocate-project-modal`.
import {
  resetCameraViewAndFit,
  restoreOrFitProjectCanvasViewport,
} from "../canvas/cameraFocus.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import {
  callIpc,
  callIpcResult,
  isNativeTauriWindow,
  pickProjectDirectory,
} from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ProjectDirectoryInspection } from "../core/types.ts";
import { stopTimelinePlayback } from "../dock/timeline.ts";
import {
  applyCreateProjectModeSelection,
  type ProjectThemeTabId,
  switchCreateProjectThemeTab,
} from "./projectModes.ts";

export function applyInspectionToCreateProjectModal(
  inspection: ProjectDirectoryInspection,
): void {
  wb.pendingProjectDirectoryInspection = inspection;
  wb.createProjFieldsManuallyEdited = false;

  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  const curMode = newProjModeSelect?.value || "universal_core";
  applyCreateProjectModeSelection(curMode, true);

  const pathDisplayEl = document.getElementById("new-proj-path-display");
  if (pathDisplayEl) {
    pathDisplayEl.textContent = inspection.path;
    pathDisplayEl.title = inspection.path;
  }

  const detectBannerEl = document.getElementById("new-proj-detect-banner");
  if (detectBannerEl) {
    detectBannerEl.hidden = false;
    detectBannerEl.dataset.detectState =
      inspection.existing_source_count > 0 ? "existing_notes" : "empty_dir";
    detectBannerEl.textContent =
      inspection.existing_source_count > 0
        ? tf("modal.projDetectExistingNotes", { n: inspection.existing_source_count })
        : t("modal.projDetectEmptyDir");
  }

  const gitRowEl = document.getElementById("new-proj-git-exclude-row");
  const gitCbEl = document.getElementById("new-proj-git-exclude-cb") as HTMLInputElement | null;
  if (gitRowEl) {
    gitRowEl.hidden = !inspection.has_git_repo;
  }
  if (gitCbEl) {
    gitCbEl.checked = inspection.has_git_repo;
  }

  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjIdInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
  if (newProjNameInput && inspection.suggested_name) {
    newProjNameInput.value = inspection.suggested_name;
  }
  if (newProjIdInput && inspection.suggested_project_id) {
    newProjIdInput.value = inspection.suggested_project_id;
  }
}

export async function openOrCreateProjectFromPicker(): Promise<void> {
  const createProjModal = document.getElementById("create-project-modal");
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;

  if (!isNativeTauriWindow()) {
    wb.pendingProjectDirectoryInspection = null;
    wb.createProjFieldsManuallyEdited = false;
    const curMode = newProjModeSelect?.value || "universal_core";
    applyCreateProjectModeSelection(curMode, true);
    const detectBannerEl = document.getElementById("new-proj-detect-banner");
    if (detectBannerEl) detectBannerEl.hidden = true;
    const gitRowEl = document.getElementById("new-proj-git-exclude-row");
    if (gitRowEl) gitRowEl.hidden = true;
    createProjModal?.classList.add("open");
    newProjNameInput?.focus();
    return;
  }

  const picked = await pickProjectDirectory();
  if (!picked) return;

  const { error, result } = await callIpcResult("inspect_project_directory", { path: picked });
  if (error || !result || typeof result !== "object") {
    showToast(error || "Failed to inspect project directory", "ERROR");
    return;
  }

  const inspection = result as ProjectDirectoryInspection;

  // Case 1: Already registered in `projects.json` and path exists -> switch directly
  if (inspection.already_registered_project_id) {
    const existingEntry = wb.SNAP?.projects?.find(
      (p) => p.project_id === inspection.already_registered_project_id,
    );
    if (!existingEntry?.path_missing) {
      createProjModal?.classList.remove("open");
      stopTimelinePlayback();
      wb.showAllWhatIfBranches = false;
      await callIpc("switch_project", {
        project_id: inspection.already_registered_project_id,
      });
      restoreOrFitProjectCanvasViewport(inspection.already_registered_project_id);
      showToast(existingEntry?.name || inspection.suggested_name, "PROJECT");
      return;
    }
  }

  // Case 2: `<dir>/.keystave/` already exists -> mount & restore directly without modal
  if (inspection.has_keystave_dir) {
    createProjModal?.classList.remove("open");
    stopTimelinePlayback();
    wb.showAllWhatIfBranches = false;
    const openRes = await callIpcResult("open_or_init_project_directory", {
      path: inspection.path,
    });
    if (openRes.error) {
      showToast(openRes.error, "ERROR");
      return;
    }
    resetCameraViewAndFit(true);
    showToast(inspection.suggested_name, "PROJECT");
    return;
  }

  // Case 3 & 4: Existing notes folder or empty folder without `.keystave/` -> open setup modal
  applyInspectionToCreateProjectModal(inspection);
  createProjModal?.classList.add("open");
  newProjNameInput?.focus();
}

export function openRelocateProjectModal(projectId: string): void {
  const modal = document.getElementById("relocate-project-modal");
  if (!modal) return;
  wb.pendingRelocateProjectId = projectId;
  const proj = wb.SNAP?.projects?.find((p) => p.project_id === projectId);
  const nameEl = document.getElementById("relocate-proj-name");
  const missingPathEl = document.getElementById("relocate-proj-missing-path");
  if (nameEl) {
    nameEl.textContent = proj?.name || projectId;
  }
  if (missingPathEl) {
    missingPathEl.textContent = proj?.root_path || "";
  }
  modal.classList.add("open");
}

export function wireCreateProjectModal(): void {
  const newProjBtn = document.getElementById("new-project-btn");
  const emptyWorkspaceOpenBtn = document.getElementById("empty-workspace-open-btn");
  const repickBtn = document.getElementById("new-proj-repick-btn");
  const createProjModal = document.getElementById("create-project-modal");
  const closeProjModalBtn = document.getElementById("close-project-modal-btn");
  const cancelProjModalBtn = document.getElementById("cancel-project-modal-btn");
  const createProjForm = document.getElementById("create-project-form") as HTMLFormElement | null;
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjIdInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
  const newProjDescInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;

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
        const folderName = wb.pendingProjectDirectoryInspection?.suggested_name;
        const folderId = wb.pendingProjectDirectoryInspection?.suggested_project_id;
        switchCreateProjectThemeTab(tabId, true);
        if (!wb.createProjFieldsManuallyEdited && folderName && folderId) {
          if (newProjNameInput) newProjNameInput.value = folderName;
          if (newProjIdInput) newProjIdInput.value = folderId;
        }
      });
    });

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const modeId = cardEl.dataset.projModeCard || "universal_core";
        const folderName = wb.pendingProjectDirectoryInspection?.suggested_name;
        const folderId = wb.pendingProjectDirectoryInspection?.suggested_project_id;
        applyCreateProjectModeSelection(modeId, true);
        if (!wb.createProjFieldsManuallyEdited && folderName && folderId) {
          if (newProjNameInput) newProjNameInput.value = folderName;
          if (newProjIdInput) newProjIdInput.value = folderId;
        }
      });
    });

  newProjModeSelect?.addEventListener("change", () => {
    const folderName = wb.pendingProjectDirectoryInspection?.suggested_name;
    const folderId = wb.pendingProjectDirectoryInspection?.suggested_project_id;
    applyCreateProjectModeSelection(newProjModeSelect.value || "universal_core", true);
    if (!wb.createProjFieldsManuallyEdited && folderName && folderId) {
      if (newProjNameInput) newProjNameInput.value = folderName;
      if (newProjIdInput) newProjIdInput.value = folderId;
    }
  });

  if (newProjBtn) {
    newProjBtn.onclick = () => {
      void openOrCreateProjectFromPicker();
    };
  }
  if (emptyWorkspaceOpenBtn) {
    emptyWorkspaceOpenBtn.onclick = () => {
      void openOrCreateProjectFromPicker();
    };
  }
  if (repickBtn) {
    repickBtn.onclick = () => {
      void openOrCreateProjectFromPicker();
    };
  }

  if (closeProjModalBtn && createProjModal) {
    closeProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }
  if (cancelProjModalBtn && createProjModal) {
    cancelProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }

  if (createProjForm && createProjModal) {
    createProjForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
      const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
      const gitExcludeCb = document.getElementById(
        "new-proj-git-exclude-cb",
      ) as HTMLInputElement | null;

      const project_id = idInput?.value.trim() || `proj-${Date.now()}`;
      const name = nameInput?.value.trim() || "Keystave Project";
      const mode = modeSelect?.value || "universal_core";
      const description =
        descInput?.value.trim() || "Multi-document bi-temporal causal project";
      const targetPath =
        wb.pendingProjectDirectoryInspection?.path || `/browser-projects/${project_id}`;
      const git_exclude_keystave = Boolean(gitExcludeCb?.checked);

      const { error } = await callIpcResult("open_or_init_project_directory", {
        path: targetPath,
        project_id,
        name,
        mode,
        description,
        git_exclude_keystave,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }

      wb.pendingProjectDirectoryInspection = null;
      createProjModal.classList.remove("open");
      wb.showAllWhatIfBranches = false;
      resetCameraViewAndFit(true);
      showToast(name, "NEW PROJECT");
    };
  }

  // Relocate / Remove Missing Project Modal (`#relocate-project-modal`)
  const relocateModal = document.getElementById("relocate-project-modal");
  const closeRelocateBtn = document.getElementById("close-relocate-modal-btn");
  const cancelRelocateBtn = document.getElementById("cancel-relocate-modal-btn");
  const pickRelocateBtn = document.getElementById("relocate-proj-pick-btn");
  const removeRelocateBtn = document.getElementById("relocate-proj-remove-btn");

  const closeRelocate = () => {
    wb.pendingRelocateProjectId = null;
    relocateModal?.classList.remove("open");
  };
  if (closeRelocateBtn) closeRelocateBtn.onclick = closeRelocate;
  if (cancelRelocateBtn) cancelRelocateBtn.onclick = closeRelocate;

  if (pickRelocateBtn) {
    pickRelocateBtn.onclick = async () => {
      const pid = wb.pendingRelocateProjectId;
      if (!pid) return;
      const picked = await pickProjectDirectory();
      if (!picked) return;
      const { error } = await callIpcResult("relocate_project_directory", {
        project_id: pid,
        new_path: picked,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      closeRelocate();
      resetCameraViewAndFit(true);
      showToast(picked, "RELOCATED");
    };
  }

  if (removeRelocateBtn) {
    removeRelocateBtn.onclick = async () => {
      const pid = wb.pendingRelocateProjectId;
      if (!pid) return;
      const { error } = await callIpcResult("remove_project_from_registry", {
        project_id: pid,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      closeRelocate();
      showToast(pid, "REMOVED");
    };
  }
}
