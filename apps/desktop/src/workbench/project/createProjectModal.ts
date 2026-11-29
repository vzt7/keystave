// Modal-first colocated folder picker, 3-state directory adaptation (`#create-project-modal`), and `#relocate-project-modal`.
import { runAgentQuickSkill, setAgentSubView } from "../agent/agentSkills.ts";
import { restoreCanvasViewportForProject, revealOnCanvas } from "../canvasView/reveal.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import {
  callIpc,
  callIpcResult,
  isNativeTauriWindow,
  pickProjectDirectory,
} from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ModeLibraryEntry, ProjectDirectoryInspection } from "../core/types.ts";
import { stopTimelinePlayback } from "../dock/timeline.ts";
import { setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import {
  applyCreateProjectModeSelection,
  type ProjectThemeTabId,
  switchCreateProjectThemeTab,
} from "./projectModes.ts";

function setI18nLabel(el: HTMLElement | null, key: string): void {
  if (!el) return;
  el.setAttribute("data-i18n", key);
  el.textContent = t(key);
}

function setCreateProjectInitFieldsVisible(visible: boolean): void {
  const initFieldsEl = document.getElementById("new-proj-init-fields");
  if (initFieldsEl) {
    initFieldsEl.hidden = !visible;
  }
  const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  if (nameInput) nameInput.disabled = !visible;
  if (descInput) descInput.disabled = !visible;
  if (modeSelect) modeSelect.disabled = !visible;
}

function isInspectionRegisteredAndReachable(inspection: ProjectDirectoryInspection): boolean {
  if (!inspection.already_registered_project_id) return false;
  const existingEntry = wb.SNAP?.projects?.find(
    (p) => p.project_id === inspection.already_registered_project_id,
  );
  return !existingEntry?.path_missing;
}

export function resetCreateProjectModalState(): void {
  wb.pendingProjectDirectoryInspection = null;
  wb.createProjFieldsManuallyEdited = false;

  setCreateProjectInitFieldsVisible(true);
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  const curMode = newProjModeSelect?.value || "universal_core";
  applyCreateProjectModeSelection(curMode, true);

  const folderBarEl = document.getElementById("new-proj-folder-bar");
  if (folderBarEl) {
    folderBarEl.dataset.empty = "true";
  }

  const pathDisplayEl = document.getElementById("new-proj-path-display");
  if (pathDisplayEl) {
    pathDisplayEl.dataset.empty = "true";
    pathDisplayEl.removeAttribute("title");
    setI18nLabel(pathDisplayEl, "modal.projFolderEmptyHint");
  }

  const repickLabelEl = document.getElementById("new-proj-repick-label");
  setI18nLabel(repickLabelEl, "modal.projPickBtn");

  const detectBannerEl = document.getElementById("new-proj-detect-banner");
  if (detectBannerEl) {
    detectBannerEl.hidden = true;
    delete detectBannerEl.dataset.detectState;
    detectBannerEl.removeAttribute("data-i18n");
    detectBannerEl.textContent = "";
  }

  const submitLabelEl = document.getElementById("create-project-submit-label");
  setI18nLabel(submitLabelEl, "modal.createBtn");

  const submitBtn = document.getElementById("create-project-submit-btn") as HTMLButtonElement | null;
  if (submitBtn) {
    submitBtn.disabled = isNativeTauriWindow();
  }
  const customModeToggle = document.getElementById(
    "new-proj-agent-custom-mode-toggle",
  ) as HTMLInputElement | null;
  if (customModeToggle) {
    customModeToggle.checked = false;
  }
}

function renderCreateProjectUserModes(entries: ModeLibraryEntry[]): void {
  if (typeof document === "undefined") return;
  const bar = document.getElementById("new-proj-user-modes-bar");
  const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  if (modeSelect) {
    modeSelect.querySelectorAll("option[data-user-mode-opt]").forEach((opt) => opt.remove());
  }
  const userModes = entries.filter((e) => e.source === "user");
  if (!bar) return;
  if (userModes.length === 0) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  const lang = wb.currentLang === "en" ? "en" : "zh";
  const labelHtml = `<span class="ks-proj-user-modes-label">${escapeHtml(t("modal.userModesLabel"))}:</span>`;
  const pillsHtml = userModes
    .map((e) => {
      const label = (lang === "en" ? e.name?.en || e.name?.zh : e.name?.zh || e.name?.en) || e.id;
      if (modeSelect) {
        const opt = document.createElement("option");
        opt.value = e.id;
        opt.textContent = label;
        opt.setAttribute("data-user-mode-opt", "true");
        modeSelect.appendChild(opt);
      }
      return `<button type="button" class="ks-proj-user-mode-pill" data-user-mode-card="${escapeHtml(e.id)}">${escapeHtml(label)}</button>`;
    })
    .join("");
  bar.innerHTML = labelHtml + pillsHtml;
  bar.hidden = false;
}

export function openCreateProjectModal(): void {
  resetCreateProjectModalState();
  const createProjModal = document.getElementById("create-project-modal");
  createProjModal?.classList.add("open");
  void callIpcResult("list_mode_library", {}).then(({ result, error }) => {
    if (!error && result && typeof result === "object") {
      const modes = (result as { modes?: unknown }).modes;
      if (Array.isArray(modes)) {
        renderCreateProjectUserModes(modes as ModeLibraryEntry[]);
      }
    }
  });

  const repickBtn = document.getElementById("new-proj-repick-btn") as HTMLButtonElement | null;
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  if (isNativeTauriWindow() && repickBtn) {
    repickBtn.focus();
  } else {
    (repickBtn ?? newProjNameInput)?.focus();
  }
}

export async function openOrCreateProjectFromPicker(): Promise<void> {
  openCreateProjectModal();
}

export function applyInspectionToCreateProjectModal(
  inspection: ProjectDirectoryInspection,
): void {
  wb.pendingProjectDirectoryInspection = inspection;
  wb.createProjFieldsManuallyEdited = false;

  const folderBarEl = document.getElementById("new-proj-folder-bar");
  if (folderBarEl) {
    folderBarEl.dataset.empty = "false";
  }

  const pathDisplayEl = document.getElementById("new-proj-path-display");
  if (pathDisplayEl) {
    pathDisplayEl.dataset.empty = "false";
    pathDisplayEl.removeAttribute("data-i18n");
    pathDisplayEl.textContent = inspection.path;
    pathDisplayEl.title = inspection.path;
  }

  const repickLabelEl = document.getElementById("new-proj-repick-label");
  setI18nLabel(repickLabelEl, "modal.projRepickBtn");

  const submitBtn = document.getElementById("create-project-submit-btn") as HTMLButtonElement | null;
  if (submitBtn) {
    submitBtn.disabled = false;
  }

  const detectBannerEl = document.getElementById("new-proj-detect-banner");
  const submitLabelEl = document.getElementById("create-project-submit-label");

  if (isInspectionRegisteredAndReachable(inspection)) {
    setCreateProjectInitFieldsVisible(false);
    if (detectBannerEl) {
      detectBannerEl.hidden = false;
      detectBannerEl.dataset.detectState = "existing_project";
      setI18nLabel(detectBannerEl, "modal.projDetectRegistered");
    }
    setI18nLabel(submitLabelEl, "modal.openExistingProjBtn");
    return;
  }

  if (inspection.has_keystave_dir) {
    setCreateProjectInitFieldsVisible(false);
    if (detectBannerEl) {
      detectBannerEl.hidden = false;
      detectBannerEl.dataset.detectState = "existing_project";
      setI18nLabel(detectBannerEl, "modal.projDetectExistingKs");
    }
    setI18nLabel(submitLabelEl, "modal.openExistingProjBtn");
    return;
  }

  setCreateProjectInitFieldsVisible(true);
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  const curMode = newProjModeSelect?.value || "universal_core";
  applyCreateProjectModeSelection(curMode, true);

  if (detectBannerEl) {
    detectBannerEl.hidden = false;
    if (inspection.existing_source_count > 0) {
      detectBannerEl.dataset.detectState = "existing_notes";
      detectBannerEl.removeAttribute("data-i18n");
      detectBannerEl.textContent = tf("modal.projDetectExistingNotes", {
        n: inspection.existing_source_count,
      });
    } else {
      detectBannerEl.dataset.detectState = "empty_dir";
      setI18nLabel(detectBannerEl, "modal.projDetectEmptyDir");
    }
  }

  setI18nLabel(submitLabelEl, "modal.createBtn");
}

export async function pickDirectoryForCreateProjectModal(): Promise<void> {
  const picked = await pickProjectDirectory();
  if (!picked) return;

  const { error, result } = await callIpcResult("inspect_project_directory", { path: picked });
  if (error || !result || typeof result !== "object") {
    showToast(error || "Failed to inspect project directory", "ERROR");
    return;
  }

  const inspection = result as ProjectDirectoryInspection;
  applyInspectionToCreateProjectModal(inspection);

  const initFieldsEl = document.getElementById("new-proj-init-fields");
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const submitBtn = document.getElementById("create-project-submit-btn") as HTMLButtonElement | null;
  if (initFieldsEl?.hidden) {
    submitBtn?.focus();
  } else {
    newProjNameInput?.focus();
  }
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
  const folderBarEl = document.getElementById("new-proj-folder-bar");
  const repickBtn = document.getElementById("new-proj-repick-btn");
  const createProjModal = document.getElementById("create-project-modal");
  const closeProjModalBtn = document.getElementById("close-project-modal-btn");
  const cancelProjModalBtn = document.getElementById("cancel-project-modal-btn");
  const createProjForm = document.getElementById("create-project-form") as HTMLFormElement | null;
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjDescInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;

  [newProjNameInput, newProjDescInput].forEach((inp) => {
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
        document
          .querySelectorAll<HTMLElement>("#new-proj-user-modes-bar [data-user-mode-card]")
          .forEach((pill) => pill.classList.remove("active"));
        const modeId = cardEl.dataset.projModeCard || "universal_core";
        applyCreateProjectModeSelection(modeId, true);
      });
    });

  document.getElementById("new-proj-user-modes-bar")?.addEventListener("click", (ev) => {
    const pill = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-user-mode-card]");
    const userModeId = pill?.dataset.userModeCard ?? "";
    if (!userModeId || !newProjModeSelect) return;
    document
      .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
      .forEach((cardEl) => {
        cardEl.classList.remove("active");
        cardEl.setAttribute("aria-checked", "false");
      });
    document
      .querySelectorAll<HTMLElement>("#new-proj-user-modes-bar [data-user-mode-card]")
      .forEach((btn) => btn.classList.toggle("active", btn === pill));
    newProjModeSelect.value = userModeId;
  });

  newProjModeSelect?.addEventListener("change", () => {
    applyCreateProjectModeSelection(newProjModeSelect.value || "universal_core", true);
  });

  if (newProjBtn) {
    newProjBtn.onclick = () => {
      openCreateProjectModal();
    };
  }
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
  if (repickBtn) {
    repickBtn.onclick = (ev) => {
      ev.stopPropagation();
      void pickDirectoryForCreateProjectModal();
    };
  }
  if (folderBarEl) {
    folderBarEl.onclick = (ev) => {
      if (folderBarEl.dataset.empty !== "true") return;
      if ((ev.target as HTMLElement | null)?.closest("#new-proj-repick-btn")) return;
      void pickDirectoryForCreateProjectModal();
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
      const inspection = wb.pendingProjectDirectoryInspection;
      if (isNativeTauriWindow() && !inspection) {
        showToast(t("modal.projPickRequiredToast"), "INFO");
        repickBtn?.focus();
        return;
      }

      if (
        inspection &&
        isInspectionRegisteredAndReachable(inspection) &&
        inspection.already_registered_project_id
      ) {
        const regId = inspection.already_registered_project_id;
        const existingEntry = wb.SNAP?.projects?.find((p) => p.project_id === regId);
        stopTimelinePlayback();
        wb.showAllWhatIfBranches = false;
        await callIpc("switch_project", { project_id: regId });
        wb.pendingProjectDirectoryInspection = null;
        createProjModal.classList.remove("open");
        restoreCanvasViewportForProject(regId);
        showToast(existingEntry?.name || inspection.suggested_name, "PROJECT");
        return;
      }

      if (inspection?.has_keystave_dir) {
        stopTimelinePlayback();
        wb.showAllWhatIfBranches = false;
        const openRes = await callIpcResult("open_or_init_project_directory", {
          path: inspection.path,
        });
        if (openRes.error) {
          showToast(openRes.error, "ERROR");
          return;
        }
        wb.pendingProjectDirectoryInspection = null;
        createProjModal.classList.remove("open");
        setRightPanelView("agent");
        setStageMode("preview");
        setAgentSubView("chat");
        showToast(inspection.suggested_name, "PROJECT");
        return;
      }

      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
      const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
      const customModeToggle = document.getElementById(
        "new-proj-agent-custom-mode-toggle",
      ) as HTMLInputElement | null;
      const wantCustomMode = Boolean(customModeToggle?.checked);

      const name = nameInput?.value.trim() || "Keystave Project";
      const mode = modeSelect?.value || "universal_core";
      const description =
        descInput?.value.trim() || "Multi-document bi-temporal causal project";
      const fallbackToken = Math.random().toString(16).slice(2, 8);
      const targetPath = inspection?.path || `/browser-projects/proj-${fallbackToken}`;

      const { error } = await callIpcResult("open_or_init_project_directory", {
        path: targetPath,
        name,
        mode,
        description,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }

      wb.pendingProjectDirectoryInspection = null;
      createProjModal.classList.remove("open");
      wb.showAllWhatIfBranches = false;
      setRightPanelView("agent");
      setStageMode("preview");
      setAgentSubView("chat");
      showToast(name, "NEW PROJECT");
      if (wantCustomMode) {
        void runAgentQuickSkill("mode_design");
      }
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
      revealOnCanvas({ kind: "fit" });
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
