// Trigger bridges for `<CreateProjectDialog />` (`#create-project-modal`) and `<RelocateProjectDialog />` (`#relocate-project-modal`).
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { callIpcResult, pickProjectDirectory } from "../core/ipc.ts";
import { isReactOwned } from "../core/islands.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { ProjectDirectoryInspection } from "../core/types.ts";

export function resetCreateProjectModalState(): void {
  wb.pendingProjectDirectoryInspection = null;
  wb.createProjFieldsManuallyEdited = false;
  dialogStore.getState().setCreateProjectInspection(null);
}

export function openCreateProjectModal(): void {
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  wb.pendingProjectDirectoryInspection = null;
  wb.createProjFieldsManuallyEdited = false;
  dialogStore.getState().openCreateProject();
}

export async function openOrCreateProjectFromPicker(): Promise<void> {
  openCreateProjectModal();
}

export function applyInspectionToCreateProjectModal(
  inspection: ProjectDirectoryInspection,
): void {
  wb.pendingProjectDirectoryInspection = inspection;
  wb.createProjFieldsManuallyEdited = false;
  dialogStore.getState().setCreateProjectInspection(inspection);
}

export async function pickDirectoryForCreateProjectModal(): Promise<void> {
  const picked = await pickProjectDirectory();
  if (!picked) return;

  const { error, result } = await callIpcResult("inspect_project_directory", { path: picked });
  if (error || !result || typeof result !== "object") {
    showToast(error || "Failed to inspect project directory", "ERROR");
    return;
  }

  applyInspectionToCreateProjectModal(result as ProjectDirectoryInspection);
}

export function openRelocateProjectModal(projectId: string): void {
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  wb.pendingRelocateProjectId = projectId;
  dialogStore.getState().openRelocateProject(projectId);
}

export function wireCreateProjectModal(): void {
  const newProjBtn = document.getElementById("new-project-btn");
  if (newProjBtn) {
    newProjBtn.onclick = () => {
      openCreateProjectModal();
    };
  }
  const emptyOverlay = document.getElementById("ks-empty-workspace-overlay");
  if (!emptyOverlay || !isReactOwned(emptyOverlay)) {
    const emptyWorkspaceOpenBtn = document.getElementById("empty-workspace-open-btn");
    if (emptyWorkspaceOpenBtn) {
      emptyWorkspaceOpenBtn.onclick = () => {
        openCreateProjectModal();
      };
    }
    const emptyWorkspaceAgentSetupBtn = document.getElementById("empty-workspace-agent-setup-btn");
    if (emptyWorkspaceAgentSetupBtn) {
      emptyWorkspaceAgentSetupBtn.onclick = () => {
        hooks.openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
      };
    }
  }
}
