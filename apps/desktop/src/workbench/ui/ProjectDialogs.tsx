import { cn } from "cn";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Icon, type IconName } from "#components/icon";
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
import { runAgentQuickSkill, setAgentSubView } from "../agent/agentSkills.ts";
import { restoreCanvasViewportForProject, revealOnCanvas } from "../canvasView/reveal.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import {
  callIpc,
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
import { pickDirectoryForCreateProjectModal } from "../project/createProjectModal.ts";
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
  { id: "universal", labelKey: "mode.tabUniversal", icon: "locate" },
  { id: "strategy", labelKey: "mode.tabStrategy", icon: "target" },
  { id: "humanistic", labelKey: "mode.tabHumanistic", icon: "search" },
  { id: "creative", labelKey: "mode.tabCreative", icon: "fileText" },
];

const MODE_ICON_MAP: Record<string, IconName> = {
  universal_core: "locate",
  adr_architect: "layers",
  venture_decision: "scale",
  research_inquiry: "search",
  decision_os: "zap",
  knowledge_inquiry: "fileText",
  narrative_engine: "sourceNote",
};

const TAG_LAYER_CLASSES = [
  "border-[#45bf82]/35 bg-[#45bf82]/10 text-[#6ee7b7]",
  "border-[#2dbed7]/35 bg-[#2dbed7]/10 text-[#67e8f9]",
  "border-[#c487e8]/35 bg-[#c487e8]/10 text-[#e9d5ff]",
  "border-[#6d9df5]/35 bg-[#6d9df5]/10 text-[#bfdbfe]",
  "border-[#ede8d9]/35 bg-[#ede8d9]/10 text-[#ede8d9]",
] as const;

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

  const [activeThemeTab, setActiveThemeTab] = useState<ProjectThemeTabId>("universal");
  const [selectedMode, setSelectedMode] = useState<string>("universal_core");
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [userModes, setUserModes] = useState<ModeLibraryEntry[]>([]);
  const [wantCustomMode, setWantCustomMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const repickBtnRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const submitBtnRef = useRef<HTMLButtonElement>(null);

  const preset = useMemo(() => resolveProjectModePreset(selectedMode), [selectedMode]);
  const isUserModeSelected = useMemo(
    () => userModes.some((m) => m.id === selectedMode),
    [userModes, selectedMode],
  );

  const registeredReachable = isInspectionRegisteredAndReachable(inspection, snap);
  const isExistingProject = Boolean(inspection && (registeredReachable || inspection.has_keystave_dir));
  const showInitFields = !isExistingProject;

  const detectBanner = useMemo(() => {
    if (!inspection) return null;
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
  }, [inspection, registeredReachable, lang]);

  // Reset modal form state whenever opened freshly
  useEffect(() => {
    if (!dialog.open) return;
    wb.createProjFieldsManuallyEdited = false;
    const defaultPreset = resolveProjectModePreset("universal_core");
    setActiveThemeTab(defaultPreset.themeTab);
    setSelectedMode(defaultPreset.modeId);
    setName(lang === "zh" ? defaultPreset.sampleNameZh : defaultPreset.sampleNameEn);
    setDescription(lang === "zh" ? defaultPreset.sampleDescZh : defaultPreset.sampleDescEn);
    setWantCustomMode(false);
    setSubmitting(false);

    let cancelled = false;
    void callIpcResult("list_mode_library", {}).then(({ result, error }) => {
      if (cancelled) return;
      if (!error && result && typeof result === "object") {
        const modes = (result as { modes?: unknown }).modes;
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
    if (wb.createProjFieldsManuallyEdited) return;
    const sampleName = lang === "zh" ? preset.sampleNameZh : preset.sampleNameEn;
    const sampleDesc = lang === "zh" ? preset.sampleDescZh : preset.sampleDescEn;
    setName(inspection?.suggested_name || sampleName);
    setDescription(sampleDesc);
  }, [dialog.open, inspection, preset, lang]);

  // Focus appropriate control after a directory inspection arrives
  useEffect(() => {
    if (!dialog.open || !inspection) return;
    const raf = requestAnimationFrame(() => {
      if (isExistingProject) {
        submitBtnRef.current?.focus();
      } else {
        nameInputRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [dialog.open, inspection, isExistingProject]);

  const handleThemeTabClick = (tabId: ProjectThemeTabId) => {
    setActiveThemeTab(tabId);
    const firstInTab = HUMANISTIC_PROJECT_MODES.find((m) => m.themeTab === tabId);
    if (firstInTab) {
      setSelectedMode(firstInTab.modeId);
    }
  };

  const handleClose = () => {
    if (submitting) return;
    wb.pendingProjectDirectoryInspection = null;
    dialogStore.getState().closeCreateProject();
  };

  const handlePickFolder = () => {
    void pickDirectoryForCreateProjectModal();
  };

  const handleSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (submitting) return;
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
        wb.showAllWhatIfBranches = false;
        await callIpc("switch_project", { project_id: regId });
        wb.pendingProjectDirectoryInspection = null;
        dialogStore.getState().closeCreateProject();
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
        dialogStore.getState().closeCreateProject();
        setRightPanelView("agent");
        setStageMode("preview");
        setAgentSubView("chat");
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
        name: resolvedName,
        mode: resolvedMode,
        description: resolvedDesc,
      });
      if (error) {
        showToast(error, "ERROR");
        return;
      }

      wb.pendingProjectDirectoryInspection = null;
      dialogStore.getState().closeCreateProject();
      wb.showAllWhatIfBranches = false;
      setRightPanelView("agent");
      setStageMode("preview");
      setAgentSubView("chat");
      showToast(resolvedName, "NEW PROJECT");
      if (wantCustomMode) {
        void runAgentQuickSkill("mode_design");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const examplePrefix = lang === "zh" ? "例如：" : "e.g. ";
  const namePlaceholder = `${examplePrefix}${lang === "zh" ? preset.sampleNameZh : preset.sampleNameEn}`;
  const descPlaceholder = `${examplePrefix}${lang === "zh" ? preset.sampleDescZh : preset.sampleDescEn}`;
  const submitDisabled = submitting || (isNativeTauriWindow() && !inspection);

  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        id="create-project-modal"
        data-project-mode-selector="humanistic-cards"
        data-active-theme-tab={activeThemeTab}
        className="max-h-[90vh] overflow-y-auto sm:max-w-[680px]"
      >
        <form
          id="create-project-form"
          className="flex flex-col gap-4"
          onSubmit={(ev) => {
            void handleSubmit(ev);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("modal.newProjTitle")}</DialogTitle>
            <DialogDescription>{t("modal.newProjSubtitle")}</DialogDescription>
          </DialogHeader>

          <div
            id="new-proj-folder-bar"
            data-empty={inspection ? "false" : "true"}
            onClick={(ev) => {
              if (inspection) return;
              if ((ev.target as HTMLElement | null)?.closest("#new-proj-repick-btn")) return;
              handlePickFolder();
            }}
            className={cn(
              "flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/60 px-3 py-2.5 transition-colors",
              !inspection && "cursor-pointer hover:border-ring",
            )}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("modal.projFolderLabel")}
              </span>
              <code
                id="new-proj-path-display"
                data-empty={inspection ? "false" : "true"}
                title={inspection?.path}
                className={cn(
                  "truncate font-mono text-xs",
                  inspection ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {inspection ? inspection.path : t("modal.projFolderEmptyHint")}
              </code>
            </div>
            <Button
              ref={repickBtnRef}
              id="new-proj-repick-btn"
              type="button"
              variant="outline"
              size="sm"
              onClick={(ev) => {
                ev.stopPropagation();
                handlePickFolder();
              }}
            >
              <Icon name="folder" className="size-3.5" />
              <span id="new-proj-repick-label">
                {inspection ? t("modal.projRepickBtn") : t("modal.projPickBtn")}
              </span>
            </Button>
          </div>

          <div
            id="new-proj-detect-banner"
            hidden={!detectBanner}
            data-detect-state={detectBanner?.state}
            className={cn(
              "rounded-lg border px-3 py-2 text-xs leading-relaxed",
              detectBanner?.state === "existing_project"
                ? "border-[#45bf82]/35 bg-[#45bf82]/10 text-[#a7f3d0]"
                : detectBanner?.state === "existing_notes"
                  ? "border-[#6d9df5]/35 bg-[#6d9df5]/10 text-[#bfdbfe]"
                  : "border-border bg-muted/50 text-muted-foreground",
            )}
          >
            {detectBanner?.text ?? ""}
          </div>

          <div id="new-proj-init-fields" hidden={!showInitFields} className="flex flex-col gap-3.5">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("modal.projName")}</span>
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
                  setName(ev.target.value);
                }}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{t("modal.projDesc")}</span>
              <Input
                id="new-proj-desc"
                type="text"
                value={description}
                disabled={!showInitFields}
                placeholder={descPlaceholder}
                onChange={(ev) => {
                  wb.createProjFieldsManuallyEdited = true;
                  setDescription(ev.target.value);
                }}
              />
            </label>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("modal.projMode")}
              </span>

              <div
                id="new-proj-theme-tabs"
                role="tablist"
                aria-label={t("modal.projMode")}
                className="grid grid-cols-4 gap-1 rounded-lg border border-border bg-muted p-1"
              >
                {THEME_TABS.map((tab) => {
                  const isTabSelected = activeThemeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isTabSelected ? "true" : "false"}
                      data-proj-theme-tab={tab.id}
                      onClick={() => handleThemeTabClick(tab.id)}
                      className={cn(
                        "inline-flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50",
                        isTabSelected
                          ? "border-border bg-accent text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon name={tab.icon} className="size-3.5" />
                      <span className="truncate">{t(tab.labelKey)}</span>
                    </button>
                  );
                })}
              </div>

              <div
                id="new-proj-mode-cards"
                role="radiogroup"
                aria-label={t("modal.projMode")}
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {HUMANISTIC_PROJECT_MODES.map((item) => {
                  const isVisible = item.themeTab === activeThemeTab;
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
                      data-proj-mode-card={item.modeId}
                      data-proj-theme-group={item.themeTab}
                      hidden={!isVisible}
                      title={descText}
                      onClick={() => {
                        setActiveThemeTab(item.themeTab);
                        setSelectedMode(item.modeId);
                      }}
                      className={cn(
                        "flex h-[108px] flex-col justify-between rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50",
                        item.themeTab === "universal" && "sm:col-span-2",
                        isChecked
                          ? "border-foreground/30 bg-accent/85 text-foreground"
                          : "border-border bg-card/70 text-foreground hover:border-ring hover:bg-accent/40",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Icon
                            name={MODE_ICON_MAP[item.modeId] ?? "locate"}
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <span
                            title={titleText}
                            className="truncate text-xs font-semibold text-foreground"
                          >
                            {titleText}
                          </span>
                        </span>
                        <span className="shrink-0 truncate rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                          {entityText}
                        </span>
                      </div>

                      <div
                        title={descText}
                        className="line-clamp-2 text-[11.5px] leading-[1.45] text-muted-foreground"
                      >
                        {descText}
                      </div>

                      <div
                        className="flex flex-wrap items-center gap-1"
                        aria-label="5-layer semantic node tags"
                      >
                        {tags.map((tagText, idx) => (
                          <span key={`${item.modeId}-${idx}`} className="inline-flex items-center gap-1">
                            {idx > 0 ? (
                              <span className="text-[10px] text-muted-foreground/60">→</span>
                            ) : null}
                            <span
                              data-mode-tag-layer={`l${idx + 1}`}
                              className={cn(
                                "rounded border px-1.5 py-0.25 text-[10.5px] leading-tight",
                                TAG_LAYER_CLASSES[idx],
                              )}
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

              <div
                id="new-proj-user-modes-bar"
                hidden={userModes.length === 0}
                className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-2"
              >
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("modal.userModesLabel")}:
                </span>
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
                      className={cn(
                        "rounded-md border px-2 py-0.5 text-xs transition-colors",
                        isUserChecked
                          ? "border-foreground/35 bg-accent text-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-muted-foreground select-none">
                <input
                  id="new-proj-agent-custom-mode-toggle"
                  type="checkbox"
                  checked={wantCustomMode}
                  disabled={!showInitFields}
                  onChange={(ev) => setWantCustomMode(ev.target.checked)}
                  className="size-3.5 accent-foreground"
                />
                <span>{t("modal.agentCustomModeToggle")}</span>
              </label>
            </div>
          </div>

          <DialogFooter>
            <Button
              id="cancel-project-modal-btn"
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={handleClose}
            >
              <span>{t("modal.cancelBtn")}</span>
            </Button>
            <Button
              ref={submitBtnRef}
              id="create-project-submit-btn"
              type="submit"
              disabled={submitDisabled}
            >
              <span id="create-project-submit-label">
                {isExistingProject ? t("modal.openExistingProjBtn") : t("modal.createBtn")}
              </span>
            </Button>
          </DialogFooter>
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
    const picked = await pickProjectDirectory();
    if (!picked) return;
    setSubmitting(true);
    try {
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
        data-relocate-project-dialog="true"
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("modal.relocateTitle")}</DialogTitle>
          <DialogDescription>{t("modal.relocateSubtitle")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/60 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span
              data-slot="badge-dot"
              className="size-[5px] shrink-0 rounded-full bg-[#f59e0b]"
            />
            <span id="relocate-proj-name" className="truncate font-mono text-xs text-foreground">
              {project?.name || projectId || "project"}
            </span>
          </div>
          <div className="text-xs leading-relaxed text-muted-foreground">
            <span>{t("modal.relocateMissingPathLabel")}</span>:{" "}
            <code id="relocate-proj-missing-path" className="break-all font-mono text-[11px]">
              {project?.root_path || ""}
            </code>
          </div>
        </div>

        <DialogFooter>
          <Button
            id="cancel-relocate-modal-btn"
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={handleClose}
          >
            <span>{t("modal.cancelBtn")}</span>
          </Button>
          <Button
            id="relocate-proj-remove-btn"
            type="button"
            variant="destructive"
            disabled={submitting}
            onClick={() => {
              void handleRemoveFromRegistry();
            }}
          >
            <span>{t("modal.relocateRemoveBtn")}</span>
          </Button>
          <Button
            id="relocate-proj-pick-btn"
            type="button"
            disabled={submitting}
            onClick={() => {
              void handlePickNewDir();
            }}
          >
            <span>{t("modal.relocatePickBtn")}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
