import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Icon, type IconName } from "#components/icon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "#components/ui/dialog";
import { Input } from "#components/ui/input";
import { Textarea } from "#components/ui/textarea";
import { restoreCanvasViewportForProject, revealOnCanvas } from "../canvasView/reveal.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import {
  callIpcResult,
  isNativeTauriWindow,
  pickProjectDirectory,
} from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type {
  ModeLibraryEntry,
  ProjectDirectoryInspection,
  RuntimeSnapshot,
} from "../core/types.ts";
import { stopTimelinePlayback } from "../dock/timeline.ts";
import { setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import { pickDirectoryForCreateProjectModal, showProjectOpenError, switchToRegisteredProject } from "../project/createProjectModal.ts";
import {
  HUMANISTIC_PROJECT_MODES,
  type ProjectThemeTabId,
  resolveProjectModePreset,
} from "../project/projectModes.ts";
import { useHudStore } from "./useHudStore.ts";

const THEME_TABS: ReadonlyArray<{
  id: ProjectThemeTabId;
  labelKey: string;
  icon: IconName;
}> = [
  { id: "universal", labelKey: "mode.tabUniversal", icon: "networkHub" },
  { id: "strategy", labelKey: "mode.tabStrategy", icon: "target" },
  { id: "humanistic", labelKey: "mode.tabHumanistic", icon: "search" },
  { id: "creative", labelKey: "mode.tabCreative", icon: "fileText" },
];

const MODE_ICON_MAP: Record<string, IconName> = {
  universal_core: "networkHub",
  adr_architect: "layers",
  venture_decision: "scale",
  research_inquiry: "search",
  decision_os: "zap",
  knowledge_inquiry: "fileText",
  narrative_engine: "sourceNote",
};

function isInspectionRegisteredAndReachable(
  inspection: ProjectDirectoryInspection | null,
  snap: RuntimeSnapshot | null,
): boolean {
  if (!inspection?.already_registered_project_id) return false;
  const existingEntry = snap?.projects?.find(
    (p) => p.project_id === inspection.already_registered_project_id,
  );
  return !existingEntry?.path_missing;
}

export function CreateProjectDialog() {
  const dialog = useStore(dialogStore, (s) => s.createProject);
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;
  const inspection = dialog.inspection;
  const folderPath = dialog.checkingPath ?? inspection?.path;
  const folderName = folderPath?.split(folderPath.startsWith("/") ? "/" : /[\\/]/).filter(Boolean).at(-1);
  const originalName = inspection?.relocate_project_id
    ? snap?.projects?.find(p => p.project_id === inspection.relocate_project_id)?.name
    : undefined;
  const edited = useRef({ name: false, description: false });

  const [activeThemeTab, setActiveThemeTab] = useState<ProjectThemeTabId>("universal");
  const [selectedMode, setSelectedMode] = useState<string>("universal_core");
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [userModes, setUserModes] = useState<ModeLibraryEntry[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const repickBtnRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const submitBtnRef = useRef<HTMLButtonElement>(null);
  const tabBtnRefs = useRef<Partial<Record<ProjectThemeTabId, HTMLButtonElement | null>>>({});

  const visibleModes = useMemo(
    () => HUMANISTIC_PROJECT_MODES.filter((item) => item.themeTab === activeThemeTab),
    [activeThemeTab],
  );
  const isSingleColumn = visibleModes.length === 1;
  const preset = useMemo(() => resolveProjectModePreset(selectedMode), [selectedMode]);
  const isUserModeSelected = useMemo(
    () => userModes.some((m) => m.id === selectedMode),
    [userModes, selectedMode],
  );

  const registeredReachable = isInspectionRegisteredAndReachable(inspection, snap);
  const isExistingProject = Boolean(inspection && (registeredReachable || inspection.has_keystave_dir));
  const showInitFields = !isExistingProject;
  const showFolderName = isExistingProject && Boolean(folderName && folderName !== folderPath);

  const detectBanner = useMemo(() => {
    if (dialog.checkingPath) return { state: "checking", text: t("modal.projChecking") };
    if (!inspection) return null;
    if (inspection.relocate_project_id) {
      return {
        state: "existing_project" as const,
        text: tf("modal.projDetectMoved", { name: originalName || inspection.relocate_project_id }),
      };
    }
    if (registeredReachable) {
      return {
        state: "existing_project" as const,
        text: t("modal.projDetectRegistered"),
      };
    }
    if (inspection.has_keystave_dir) {
      return {
        state: "existing_project" as const,
        text: t("modal.projDetectExistingKs"),
      };
    }
    if (inspection.existing_source_count > 0) {
      return {
        state: "existing_notes" as const,
        text: tf("modal.projDetectExistingNotes", { n: inspection.existing_source_count }),
      };
    }
    return {
      state: "empty_dir" as const,
      text: t("modal.projDetectEmptyDir"),
    };
  }, [inspection, dialog.checkingPath, registeredReachable, originalName, lang]);

  // Reset modal form state whenever opened freshly
  useEffect(() => {
    if (!dialog.open) return;
    edited.current = { name: false, description: false };
    wb.createProjFieldsManuallyEdited = false;
    const defaultPreset = resolveProjectModePreset("universal_core");
    setActiveThemeTab(defaultPreset.themeTab);
    setSelectedMode(defaultPreset.modeId);
    setName(lang === "zh" ? defaultPreset.sampleNameZh : defaultPreset.sampleNameEn);
    setDescription(lang === "zh" ? defaultPreset.sampleDescZh : defaultPreset.sampleDescEn);
    setSubmitting(false);

    let cancelled = false;
    void callIpcResult("list_mode_library", {}).then(({ result, error }) => {
      if (cancelled) return;
      if (!error && result && typeof result === "object") {
        const modes = result.modes;
        if (Array.isArray(modes)) {
          setUserModes((modes as ModeLibraryEntry[]).filter((m) => m.source === "user"));
          return;
        }
      }
      setUserModes([]);
    });

    const raf = requestAnimationFrame(() => {
      if (isNativeTauriWindow() && repickBtnRef.current) {
        repickBtnRef.current.focus();
      } else {
        (repickBtnRef.current ?? nameInputRef.current)?.focus();
      }
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [dialog.open, dialog.seq]);

  // Synchronize default name/description when inspection, mode preset, or language changes
  useEffect(() => {
    if (!dialog.open) return;
    if (dialog.checkingPath) return;
    const sampleName = lang === "zh" ? preset.sampleNameZh : preset.sampleNameEn;
    const sampleDesc = lang === "zh" ? preset.sampleDescZh : preset.sampleDescEn;
    if (!edited.current.name) setName(inspection?.suggested_name || sampleName);
    if (!edited.current.description) setDescription(sampleDesc);
  }, [dialog.open, dialog.checkingPath, inspection, preset, lang]);

  // Focus appropriate control after a directory inspection arrives
  useEffect(() => {
    if (!dialog.open || !inspection) return;
    const raf = requestAnimationFrame(() => {
      if (document.activeElement?.closest("#new-proj-init-fields")) return;
      if (isExistingProject) {
        submitBtnRef.current?.focus();
      } else {
        nameInputRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, inspection, isExistingProject]);

  const handleThemeTabClick = (tabId: ProjectThemeTabId) => {
    if (tabId === activeThemeTab && !isUserModeSelected) return;
    setActiveThemeTab(tabId);
    const firstInTab = HUMANISTIC_PROJECT_MODES.find((m) => m.themeTab === tabId);
    if (firstInTab) {
      setSelectedMode(firstInTab.modeId);
    }
  };

  const handleThemeTabKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = THEME_TABS.findIndex((tab) => tab.id === activeThemeTab);
    if (currentIndex < 0) return;
    let nextIndex = currentIndex;
    if (ev.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % THEME_TABS.length;
    } else if (ev.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + THEME_TABS.length) % THEME_TABS.length;
    } else if (ev.key === "Home") {
      nextIndex = 0;
    } else if (ev.key === "End") {
      nextIndex = THEME_TABS.length - 1;
    } else {
      return;
    }
    ev.preventDefault();
    const nextTab = THEME_TABS[nextIndex];
    if (!nextTab) return;
    handleThemeTabClick(nextTab.id);
    tabBtnRefs.current[nextTab.id]?.focus();
  };

  const handleModeKeyDown = (ev: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1
      : ev.key === "ArrowLeft" || ev.key === "ArrowUp" ? -1 : 0;
    if (!step || ev.altKey || ev.metaKey || ev.ctrlKey) return;
    ev.preventDefault();
    const nextIndex = (index + step + visibleModes.length) % visibleModes.length;
    const next = visibleModes[nextIndex];
    if (next) {
      setSelectedMode(next.modeId);
      ev.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus();
    }
  };

  const handleClose = () => {
    if (submitting) return;
    wb.pendingProjectDirectoryInspection = null;
    dialogStore.getState().closeCreateProject();
  };

  const handlePickFolder = () => {
    if (!submitting) void pickDirectoryForCreateProjectModal();
  };

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting || dialog.checkingPath || dialogStore.getState().createProject !== dialog) return;
    if (isNativeTauriWindow() && !inspection) {
      showToast(t("modal.projPickRequiredToast"), "INFO");
      repickBtnRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      if (inspection && registeredReachable && inspection.already_registered_project_id) {
        const regId = inspection.already_registered_project_id;
        const existingEntry = snap?.projects?.find((p) => p.project_id === regId);
        stopTimelinePlayback();
        if (!(await switchToRegisteredProject(regId, inspection.inspection_revision))) return;
        wb.showAllWhatIfBranches = false;
        wb.pendingProjectDirectoryInspection = null;
        dialogStore.getState().closeCreateProject();
        restoreCanvasViewportForProject(regId);
        showToast(existingEntry?.name || inspection.suggested_name, "PROJECT");
        return;
      }

      if (inspection?.has_keystave_dir) {
        stopTimelinePlayback();
        const openRes = inspection.relocate_project_id
          ? await callIpcResult("relocate_project_directory", {
              project_id: inspection.relocate_project_id,
              new_path: inspection.path,
              reopen: true,
            })
          : await callIpcResult("open_or_init_project_directory", {
              path: inspection.path,
              inspection_revision: inspection.inspection_revision,
            });
        if (openRes.error) {
          showProjectOpenError(openRes.error);
          return;
        }
        wb.showAllWhatIfBranches = false;
        wb.pendingProjectDirectoryInspection = null;
        dialogStore.getState().closeCreateProject();
        setRightPanelView("agent");
        setStageMode("preview");
        showToast(inspection.suggested_name, "PROJECT");
        return;
      }

      const resolvedName = name.trim() || "Keystave Project";
      const resolvedMode = selectedMode || "universal_core";
      const resolvedDesc = description.trim() || "Multi-document bi-temporal causal project";
      const fallbackToken = Math.random().toString(16).slice(2, 8);
      const targetPath = inspection?.path || `/browser-projects/proj-${fallbackToken}`;

      const { error } = await callIpcResult("open_or_init_project_directory", {
        path: targetPath,
        inspection_revision: inspection?.inspection_revision,
        name: resolvedName,
        mode: resolvedMode,
        description: resolvedDesc,
      });
      if (error) {
        showProjectOpenError(error);
        return;
      }

      wb.pendingProjectDirectoryInspection = null;
      dialogStore.getState().closeCreateProject();
      wb.showAllWhatIfBranches = false;
      setRightPanelView("agent");
      setStageMode("preview");
      showToast(resolvedName, "NEW PROJECT");
    } catch (error) {
      showProjectOpenError(error);
    } finally {
      setSubmitting(false);
    }
  };

  const examplePrefix = lang === "zh" ? "例如：" : "e.g. ";
  const namePlaceholder = `${examplePrefix}${lang === "zh" ? preset.sampleNameZh : preset.sampleNameEn}`;
  const descPlaceholder = `${examplePrefix}${lang === "zh" ? preset.sampleDescZh : preset.sampleDescEn}`;
  const submitDisabled = submitting || Boolean(dialog.checkingPath) || (isNativeTauriWindow() && !inspection);
  const folderStatus = (
    <span
      id="new-proj-detect-banner"
      role="status"
      hidden={!detectBanner}
      data-detect-state={detectBanner?.state}
      className="ks-proj-detect-inline"
    >
      {detectBanner?.text}
    </span>
  );

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        id="create-project-modal"
        showCloseButton={false}
        data-project-mode-selector="humanistic-cards"
        data-existing-project={isExistingProject}
        data-active-theme-tab={activeThemeTab}
        className="ks-create-project-card flex max-h-[90vh] max-w-none flex-col overflow-y-auto p-0 gap-0 sm:max-w-none"
      >
        <form
          id="create-project-form"
          className="ks-create-project-form"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <div className="ks-modal-header" data-slot="dialog-header">
            <div className="ks-modal-title-group">
              <DialogTitle className="ks-modal-title">
                {inspection?.relocate_project_id
                  ? t("modal.relocateProjectTitle")
                  : isExistingProject ? t("modal.openProjectTitle") : t("modal.newProjTitle")}
              </DialogTitle>
              <DialogDescription className={isExistingProject ? "ks-modal-subtitle" : "ks-sr-only"}>
                {isExistingProject ? folderStatus : t("modal.newProjSubtitle")}
              </DialogDescription>
            </div>
            <button
              type="button"
              className="ks-modal-close-btn"
              title={t("modal.close") + " (Esc)"}
              aria-label={t("modal.close")}
              disabled={submitting}
              onClick={handleClose}
            >
              <Icon name="close" className="size-3.5" />
            </button>
          </div>

          <div
            id="new-proj-folder-bar"
            data-named={showFolderName}
            data-empty={folderPath ? "false" : "true"}
            data-detect-state={detectBanner?.state}
            onClick={(ev) => {
              if (inspection) return;
              if ((ev.target as HTMLElement | null)?.closest("#new-proj-repick-btn")) return;
              handlePickFolder();
            }}
            className="ks-proj-folder-bar"
          >
            {showFolderName && (
              <bdi className="ks-proj-folder-name" title={folderName}>{folderName}</bdi>
            )}
            <div className="ks-proj-folder-meta">
              <code
                id="new-proj-path-display"
                dir="ltr"
                data-empty={folderPath ? "false" : "true"}
                title={folderPath}
                className="ks-proj-folder-path"
              >
                {folderPath ?? t("modal.projFolderEmptyHint")}
              </code>
              {!isExistingProject && folderStatus}
            </div>
            <button
              ref={repickBtnRef}
              id="new-proj-repick-btn"
              disabled={submitting}
              type="button"
              className="ks-btn"
              onClick={(ev) => {
                ev.stopPropagation();
                handlePickFolder();
              }}
            >
              <span id="new-proj-repick-label">
                {folderPath ? t("modal.projRepickBtn") : t("modal.projPickBtn")}
              </span>
            </button>
          </div>

          <div id="new-proj-init-fields" hidden={!showInitFields} className="ks-proj-init-stack">
            <div className="ks-proj-identity-grid">
              <label className="ks-proj-field">
                <span className="ks-proj-field-label">{t("modal.projName")}</span>
                <Input
                  ref={nameInputRef}
                  id="new-proj-name"
                  type="text"
                  value={name}
                  disabled={!showInitFields}
                  placeholder={namePlaceholder}
                  required={showInitFields}
                  onChange={(ev) => {
                    wb.createProjFieldsManuallyEdited = true;
                    edited.current.name = true;
                    setName(ev.target.value);
                  }}
                />
              </label>

              <label className="ks-proj-field">
                <span className="ks-proj-field-label">{t("modal.projDesc")}</span>
                <Textarea
                  id="new-proj-desc"
                  rows={2}
                  className="ks-proj-desc-textarea"
                  value={description}
                  disabled={!showInitFields}
                  placeholder={descPlaceholder}
                  onChange={(ev) => {
                    wb.createProjFieldsManuallyEdited = true;
                    edited.current.description = true;
                    setDescription(ev.target.value);
                  }}
                />
              </label>
            </div>

            <div className="ks-proj-mode-section">
              <div className="ks-proj-section-head">
                <span className="ks-proj-field-label">{t("modal.projMode")}</span>
              </div>

              <div
                id="new-proj-theme-tabs"
                role="tablist"
                aria-label={t("modal.projMode")}
                onKeyDown={handleThemeTabKeyDown}
                className="ks-proj-theme-tabs"
              >
                <span className="ks-proj-theme-slider" data-slot="tab-slider" aria-hidden="true" />
                {THEME_TABS.map((tab) => {
                  const isTabSelected = activeThemeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        tabBtnRefs.current[tab.id] = el;
                      }}
                      type="button"
                      role="tab"
                      aria-selected={isTabSelected ? "true" : "false"}
                      tabIndex={isTabSelected ? 0 : -1}
                      data-proj-theme-tab={tab.id}
                      onClick={() => handleThemeTabClick(tab.id)}
                      className={`ks-proj-theme-tab${isTabSelected ? " active" : ""}`}
                    >
                      <Icon name={tab.icon} className="ks-proj-theme-tab-icon size-3.5" />
                      <span className="ks-proj-theme-tab-label">{t(tab.labelKey)}</span>
                    </button>
                  );
                })}
              </div>

              <div
                id="new-proj-mode-cards"
                role="radiogroup"
                aria-label={t("modal.projMode")}
                className="ks-proj-mode-stage"
              >
                <div
                  key={activeThemeTab}
                  className="ks-proj-mode-grid"
                  data-columns={isSingleColumn ? "1" : "2"}
                >
                  {visibleModes.map((item, index) => {
                    const isChecked = !isUserModeSelected && selectedMode === item.modeId;
                    const titleText = t(item.titleKey);
                    const descText = t(item.descKey);
                    const entityText = t(item.entityScopeKey);
                    const tags = lang === "en" ? item.tagsEn : item.tagsZh;
                    return (
                      <button
                        key={item.modeId}
                        type="button"
                        role="radio"
                        aria-checked={isChecked ? "true" : "false"}
                        tabIndex={isChecked || (isUserModeSelected && index === 0) ? 0 : -1}
                        onKeyDown={(ev) => handleModeKeyDown(ev, index)}
                        data-proj-mode-card={item.modeId}
                        data-proj-theme-group={item.themeTab}
                        title={descText}
                        onClick={() => {
                          setActiveThemeTab(item.themeTab);
                          setSelectedMode(item.modeId);
                        }}
                        className={`ks-proj-mode-card${isChecked ? " active" : ""}`}
                      >
                        <div className="ks-proj-mode-card-top">
                          <div className="ks-proj-mode-card-head">
                            <span className="ks-proj-mode-title-wrap">
                              <Icon
                                name={MODE_ICON_MAP[item.modeId] ?? "networkHub"}
                                className="ks-proj-mode-icon size-3.5"
                              />
                              <span title={titleText} className="ks-proj-mode-title">
                                {titleText}
                              </span>
                            </span>
                            {isSingleColumn ? (
                              <span className="ks-proj-mode-head-right">
                                <span title={entityText} className="ks-proj-mode-entity-pill">
                                  {entityText}
                                </span>
                                <span className="ks-proj-mode-check" aria-hidden="true">
                                  <Icon name="check" className="size-3.5" />
                                </span>
                              </span>
                            ) : (
                              <span className="ks-proj-mode-check" aria-hidden="true">
                                <Icon name="check" className="size-3.5" />
                              </span>
                            )}
                          </div>
                          {!isSingleColumn ? (
                            <div title={entityText} className="ks-proj-mode-entity-pill is-subline">
                              {entityText}
                            </div>
                          ) : null}
                        </div>

                        <div title={descText} className="ks-proj-mode-card-desc">
                          {descText}
                        </div>

                        <div className="ks-mode-chain-row" aria-label="5-layer semantic node tags">
                          {tags.map((tagText, idx) => (
                            <span key={`${item.modeId}-${idx}`} className="ks-mode-chain-item">
                              {idx > 0 ? (
                                <span className="ks-mode-chain-arrow" aria-hidden="true">
                                  ›
                                </span>
                              ) : null}
                              <span
                                data-mode-tag-layer={`l${idx + 1}`}
                                className="ks-mode-tag-pill"
                              >
                                {tagText}
                              </span>
                            </span>
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                id="new-proj-user-modes-bar"
                hidden={userModes.length === 0}
                className="ks-proj-user-modes-bar"
              >
                <span className="ks-proj-user-modes-label">{t("modal.userModesLabel")}</span>
                {userModes.map((entry) => {
                  const label =
                    (lang === "en"
                      ? entry.name?.en || entry.name?.zh
                      : entry.name?.zh || entry.name?.en) || entry.id;
                  const isUserChecked = selectedMode === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      data-user-mode-card={entry.id}
                      aria-pressed={isUserChecked ? "true" : "false"}
                      onClick={() => setSelectedMode(entry.id)}
                      className={`ks-proj-user-mode-pill${isUserChecked ? " active" : ""}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="ks-create-project-footer" data-slot="dialog-footer">
            <div className="ks-create-project-footer-actions">
              <button
                id="cancel-project-modal-btn"
                type="button"
                className="ks-modal-cancel-btn"
                disabled={submitting}
                onClick={handleClose}
              >
                <span>{t("modal.cancelBtn")}</span>
              </button>
              <button
                ref={submitBtnRef}
                id="create-project-submit-btn"
                type="submit"
                className="ks-modal-submit-btn"
                disabled={submitDisabled}
              >
                <span id="create-project-submit-label">
                  {inspection?.relocate_project_id
                    ? t("modal.relocateAndOpen")
                    : isExistingProject ? t("modal.openExistingProjBtn") : t("modal.createBtn")}
                </span>
              </button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RelocateProjectDialog() {
  const dialog = useStore(dialogStore, (s) => s.relocateProject);
  const storeSnap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;
  const [submitting, setSubmitting] = useState(false);

  const projectId = dialog.projectId;
  const project = useMemo(
    () => (projectId ? snap?.projects?.find((p) => p.project_id === projectId) : undefined),
    [snap, projectId],
  );

  const handleClose = () => {
    if (submitting) return;
    wb.pendingRelocateProjectId = null;
    dialogStore.getState().closeRelocateProject();
  };

  const handlePickNewDir = async () => {
    if (!projectId || submitting) return;
    setSubmitting(true);
    try {
      const picked = await pickProjectDirectory();
      if (!picked || dialogStore.getState().relocateProject !== dialog) return;
      const { error } = await callIpcResult("relocate_project_directory", {
        project_id: projectId,
        new_path: picked,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      wb.pendingRelocateProjectId = null;
      dialogStore.getState().closeRelocateProject();
      revealOnCanvas({ kind: "fit" });
      showToast(picked, "RELOCATED");
    } catch (error) {
      showToast(String(error), "ERROR");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveFromRegistry = async () => {
    if (!projectId || submitting) return;
    setSubmitting(true);
    try {
      const { error } = await callIpcResult("remove_project_from_registry", {
        project_id: projectId,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      wb.pendingRelocateProjectId = null;
      dialogStore.getState().closeRelocateProject();
      showToast(projectId, "REMOVED");
    } catch (error) {
      showToast(String(error), "ERROR");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        id="relocate-project-modal"
        showCloseButton={false}
        data-relocate-project-dialog="true"
        className="ks-relocate-project-card flex max-h-[90vh] max-w-none flex-col overflow-y-auto p-0 gap-0 sm:max-w-none"
      >
        <div className="ks-create-project-form">
          <div className="ks-modal-header" data-slot="dialog-header">
            <div className="ks-modal-title-group">
              <DialogTitle className="ks-modal-title">{t("modal.relocateTitle")}</DialogTitle>
              <DialogDescription className="ks-modal-subtitle">
                {t("modal.relocateSubtitle")}
              </DialogDescription>
            </div>
            <button
              type="button"
              className="ks-modal-close-btn"
              title={t("modal.close") + " (Esc)"}
              aria-label={t("modal.close")}
              disabled={submitting}
              onClick={handleClose}
            >
              <Icon name="close" className="size-3.5" />
            </button>
          </div>

          <div className="ks-relocate-target-well">
            <bdi id="relocate-proj-name" className="ks-proj-folder-name">
              {project?.name || projectId || "project"}
            </bdi>
            <code id="relocate-proj-missing-path" className="ks-proj-folder-path" dir="ltr">
              {project?.root_path || ""}
            </code>
          </div>

          <div className="ks-create-project-footer" data-slot="dialog-footer">
            <button
              id="relocate-proj-remove-btn"
              type="button"
              className="ks-modal-danger-ghost-btn"
              disabled={submitting}
              onClick={() => {
                void handleRemoveFromRegistry();
              }}
            >
              <span>{t("modal.relocateRemoveBtn")}</span>
            </button>
            <div className="ks-create-project-footer-actions">
              <button
                id="cancel-relocate-modal-btn"
                type="button"
                className="ks-modal-cancel-btn"
                disabled={submitting}
                onClick={handleClose}
              >
                <span>{t("modal.cancelBtn")}</span>
              </button>
              <button
                id="relocate-proj-pick-btn"
                type="button"
                className="ks-modal-submit-btn"
                disabled={submitting}
                onClick={() => {
                  void handlePickNewDir();
                }}
              >
                <span>{t("modal.relocatePickBtn")}</span>
              </button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
