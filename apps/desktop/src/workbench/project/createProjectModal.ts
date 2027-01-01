// Trigger bridges for `<CreateProjectDialog />` (`#create-project-modal`) and `<RelocateProjectDialog />` (`#relocate-project-modal`).
import { Icons } from "../../icons.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpcResult, isNativeTauriWindow, pickProjectDirectory } from "../core/ipc.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { ProjectDirectoryInspection } from "../core/types.ts";
import { configureCustomSelect } from "../toolbar/customSelect.ts";

export const PROJECT_SELECT_SEARCH_THRESHOLD = 8;

export function showProjectOpenError(error: unknown): void {
  const message = String(error);
  showToast(message.includes("Project folder changed. Select the folder again.")
    ? t("modal.projFolderChanged") : message, "ERROR");
}

/** The host can attach the previous project snapshot to a switch error. */
export async function switchToRegisteredProject(projectId: string, inspectionRevision?: string): Promise<boolean> {
  try {
    const { error, snapshot } = await callIpcResult("switch_project", {
      project_id: projectId, inspection_revision: inspectionRevision,
    });
    if (error) showProjectOpenError(error);
    return !error && snapshot?.active_project_id === projectId;
  } catch (error) {
    showProjectOpenError(error);
    return false;
  }
}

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

export function applyInspectionToCreateProjectModal(
  inspection: ProjectDirectoryInspection,
): void {
  wb.pendingProjectDirectoryInspection = inspection;
  dialogStore.getState().setCreateProjectInspection(inspection);
}

let pickerRequest = 0;

export async function pickDirectoryForCreateProjectModal(): Promise<void> {
  const { createProject, setCreateProjectInspection } = dialogStore.getState();
  if (!createProject.open) return;
  const request = ++pickerRequest;
  const stillOpen = () => {
    const current = dialogStore.getState().createProject;
    return current.open && current.seq === createProject.seq && request === pickerRequest;
  };

  let picked: string | null;
  try {
    picked = await pickProjectDirectory();
  } catch (error) {
    if (stillOpen()) showToast(String(error), "ERROR");
    return;
  }
  if (!picked || !stillOpen()) return;

  // Cancelling the picker keeps the current choice. Accepting a path immediately retires it.
  wb.pendingProjectDirectoryInspection = null;
  setCreateProjectInspection(null, picked);
  const pending = dialogStore.getState().createProject;
  try {
    const { error, result } = await callIpcResult("inspect_project_directory", { path: picked });
    if (dialogStore.getState().createProject !== pending) return;
    if (error || !result?.path || result.exists === false || result.is_dir === false) {
      throw new Error(error || t("modal.projInspectFailed"));
    }
    applyInspectionToCreateProjectModal(result);
  } catch (error) {
    if (dialogStore.getState().createProject !== pending) return;
    setCreateProjectInspection(null);
    showToast(error instanceof Error ? error.message : String(error), "ERROR");
  }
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
  configureCustomSelect("project-select", {
    // Directory moves need not change graph revisions. Refresh on menu open
    // so a replaced active project can still reach the relocation dialog.
    onOpen: () => {
      if (!wb.SNAP || !isNativeTauriWindow()) return;
      void callIpcResult("snapshot_state", {}).catch((error) => showToast(String(error), "ERROR"));
    },
    allowReselect: (id) => Boolean(wb.SNAP?.projects?.some((p) => p.project_id === id && p.path_missing)),
    search: {
      minOptions: PROJECT_SELECT_SEARCH_THRESHOLD,
      getPlaceholder: () => t("top.searchProjectsPlaceholder"),
      getEmptyText: () => t("top.searchProjectsEmpty"),
      getClearLabel: () => t("top.clearSearch"),
      searchIconSvg: Icons.search,
      clearIconSvg: Icons.close,
    },
    footerActions: [
      {
        id: "new-project",
        buttonId: "new-project-btn",
        getLabel: () => t("top.newProjectTip"),
        getTitle: () => t("top.newProjectTip"),
        iconSvg: Icons.plus,
        onSelect: () => {
          openCreateProjectModal();
        },
      },
    ],
  });
}
