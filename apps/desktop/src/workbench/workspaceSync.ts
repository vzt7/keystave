// Applies a snapshot to every HUD panel.
import {
  getActiveEditorDomainMode,
  getActiveEditorModeSchema,
  refreshDynamicTokensEffect,
  setActiveEditorDomainMode,
  setActiveEditorModeSchema,
} from "../codemirrorKeystavePlugin.ts";
import { renderAgentLaunchpadDynamicUi, renderAgentPanel, syncAgentProjectScope } from "./agent/agentRender.ts";
import { detectExternalAgentMutationAndFollow, refreshAgentEnvironmentProbe } from "./agent/agentSkills.ts";
import { restoreCanvasViewportForProject } from "./canvasView/reveal.ts";
import { restoreCanvasViewForProject } from "./canvasView/viewHost.ts";
import { hooks } from "./core/hooks.ts";
import { dialogStore } from "./core/dialogStore.ts";
import {
  clearJumpReturnStack,
  renderJumpReturnBar,
} from "./canvas/canvasNavigation.ts";
import { scheduleInactiveViewDimensionPrewarm } from "./canvas/dimensionPrewarm.ts";
import {
  applyCanvasThemeCatalog,
  getCanvasThemeDiagnostics,
} from "./canvas/theme/themeRegistry.ts";
import {
  escapeHtml,
  formatDocHumanTitle,
  showToast,
} from "./core/dom.ts";
import { t, tf } from "./core/i18n.ts";
import { wb } from "./core/state.ts";
import type { RuntimeSnapshot } from "./core/types.ts";
import { renderAeonTimelineRuler } from "./dock/timeline.ts";
import { renderWhatIfBottomDock } from "./dock/whatIfDock.ts";
import { closeMutationDiffInDrawer } from "./drawer/mutationDiff.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "./editor/createDocModel.ts";
import { setNewlyWovenLinesEffect } from "./editor/editorCore.ts";
import { syncEditorReadOnlyState } from "./editor/codeMirrorSetup.ts";
import { renderObsidianPropertiesPanel } from "./editor/propertiesPanel.ts";
import { renderProjectOverviewDrawer } from "./overview/projectOverview.ts";
import { openRelocateProjectModal } from "./project/createProjectModal.ts";
import { closeOpenTargetMenu, refreshAvailableOpenTargets } from "./project/projectExport.ts";
import { syncByokSettingsAndRuntimeUi } from "./settings/byokSettings.ts";
import { syncCanvasThemeSettings } from "./settings/themeSettings.ts";
import { syncModeLibrarySettings } from "./settings/modeLibrarySettings.ts";
import { resolveVaultFileFolderTier } from "./sidebar/fileTreeModel.ts";
import {
  saveSidebarStateToStorage,
  syncSidebarTreeStateForProject,
} from "./sidebar/leftSidebar.ts";
import { autoExpandActiveSourceAncestors } from "./sidebar/sidebarExplorer.ts";
import { bumpSidebarDocsRev, setOptimisticActiveFilePath } from "./sidebar/sidebarStore.ts";
import { refreshAllCustomSelects } from "./toolbar/customSelect.ts";
import { syncUnifiedToolbarDropdownUi } from "./toolbar/toolbarUi.ts";
import { syncSystemTrayAndLightweightUi } from "./tray/systemTray.ts";

let lastLoadedFilePath = "";

let lastRenderedProjSelectHtml = "";
let lastTreeProjectId: string | null = null;
let lastTreeAutoExpandedFilePath = "";
let lastPluginPersistenceProjectId: string | null | undefined = undefined;

export function computeHorizontalWheelTranslation(
  deltaX: number,
  deltaY: number,
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): { shouldTranslate: boolean; nextScrollLeft: number } {
  const maxScrollLeft = scrollWidth - clientWidth;
  if (maxScrollLeft <= 1) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  // Native horizontal trackpad swipe / Shift+Wheel: let browser GPU compositor handle 120fps inertial scroll natively!
  if (Math.abs(deltaX) >= Math.abs(deltaY) && deltaX !== 0) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  if (deltaY === 0) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  const clamped = Math.max(0, Math.min(maxScrollLeft, scrollLeft + deltaY));
  return {
    shouldTranslate: clamped !== scrollLeft,
    nextScrollLeft: clamped,
  };
}

export function syncWorkspaceUi() {
  if (!wb.SNAP) return;

  const hasActiveProj = wb.SNAP.has_active_project !== false;
  const emptyOverlayEl = document.getElementById("ks-empty-workspace-overlay");
  if (emptyOverlayEl) {
    emptyOverlayEl.hidden = hasActiveProj;
    emptyOverlayEl.setAttribute("data-open", hasActiveProj ? "false" : "true");
    if (!hasActiveProj) {
      const missingWrapEl = document.getElementById("empty-workspace-missing-wrap");
      const missingListEl = document.getElementById("empty-workspace-missing-list");
      const missingProjs = (wb.SNAP.projects ?? []).filter((p) => p.path_missing);
      if (missingWrapEl) {
        missingWrapEl.hidden = missingProjs.length === 0;
      }
      if (missingListEl) {
        missingListEl.innerHTML = missingProjs
          .map(
            (p) =>
              `<div class="ks-empty-missing-row">
                <div class="ks-empty-missing-info">
                  <span class="ks-empty-missing-name">${escapeHtml(p.name)}</span>
                  <span class="ks-empty-missing-path">${escapeHtml(p.root_path || "")}</span>
                </div>
                <button type="button" class="ks-btn" data-relocate-proj="${escapeHtml(p.project_id)}">${escapeHtml(t("emptyWorkspace.relocateBtn"))}</button>
              </div>`,
          )
          .join("");
        missingListEl
          .querySelectorAll<HTMLButtonElement>("[data-relocate-proj]")
          .forEach((btn) => {
            btn.onclick = () => {
              const pid = btn.dataset.relocateProj;
              if (pid) openRelocateProjectModal(pid);
            };
          });
      }
    }
  }

  for (const btnId of [
    "top-reveal-project-btn",
    "top-open-target-menu-btn",
  ]) {
    const btn = document.getElementById(btnId) as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = !hasActiveProj;
    }
  }
  if (!hasActiveProj) {
    closeOpenTargetMenu();
  } else if ((wb.SNAP.active_project_root ?? null) !== wb.openTargetsProjectRoot) {
    wb.openTargetsProjectRoot = wb.SNAP.active_project_root ?? null;
    void refreshAvailableOpenTargets();
  }

  const activeProjEntry =
    wb.SNAP.projects?.find((p) => p.project_id === wb.SNAP?.active_project_id) ??
    (hasActiveProj ? wb.SNAP.projects?.[0] : undefined);
  const prevEditorMode = getActiveEditorDomainMode();
  const prevSchemaId = getActiveEditorModeSchema()?.id ?? "";
  const nextEditorMode =
    wb.SNAP.active_mode_schema?.id ?? activeProjEntry?.mode ?? "decision_os";
  if (wb.SNAP.active_mode_schema) {
    setActiveEditorModeSchema(wb.SNAP.active_mode_schema);
  } else {
    setActiveEditorDomainMode(nextEditorMode);
  }
  if (
    prevEditorMode !== nextEditorMode ||
    prevSchemaId !== (wb.SNAP.active_mode_schema?.id ?? "")
  ) {
    wb.editorView?.dispatch({
      effects: refreshDynamicTokensEffect.of(Date.now()),
    });
  }

  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect && wb.SNAP.projects) {
    const placeholderOpt = !hasActiveProj
      ? `<option value="" selected disabled>${escapeHtml(t("top.noActiveProject"))}</option>`
      : "";
    const projOpts = wb.SNAP.projects
      .map((p) => {
        const isSelected = hasActiveProj && p.project_id === wb.SNAP?.active_project_id;
        const label = p.path_missing
          ? `[${escapeHtml(t("top.projectPathMissingTag"))}] ${escapeHtml(p.name)}`
          : `${escapeHtml(p.name)} (${p.case_count})`;
        return `<option value="${escapeHtml(p.project_id)}" ${isSelected ? "selected" : ""}>${label}</option>`;
      })
      .join("");
    const nextProjHtml = placeholderOpt + projOpts;
    if (nextProjHtml !== lastRenderedProjSelectHtml) {
      lastRenderedProjSelectHtml = nextProjHtml;
      projSelect.innerHTML = nextProjHtml;
    }
  }

  dialogStore.getState().syncSettingsCanvasPrefs({ layoutAlgo: wb.activeLayoutAlgo });
  syncUnifiedToolbarDropdownUi();
  syncCanvasThemeSettings();
  syncModeLibrarySettings();
  refreshAllCustomSelects();

  const activeProjId = hasActiveProj ? wb.SNAP.active_project_id || "" : "";
  const activeFilePath = wb.SNAP.active_file_path || "";
  if (activeProjId !== lastTreeProjectId) {
    lastTreeProjectId = activeProjId;
    lastTreeAutoExpandedFilePath = activeFilePath;
    syncSidebarTreeStateForProject(activeProjId);
  } else if (activeFilePath && activeFilePath !== lastTreeAutoExpandedFilePath) {
    lastTreeAutoExpandedFilePath = activeFilePath;
    const expandedAncestors = autoExpandActiveSourceAncestors(activeFilePath);
    const activeEntry = wb.SNAP.vault_files.find((f) => f.rel_path === activeFilePath);
    const activeTier = resolveVaultFileFolderTier(activeEntry?.kind ?? "", activeFilePath);
    const uncollapsedTier = wb.collapsedSidebarFolders.delete(activeTier);
    if (wb.activeSidebarFolderFilter !== "all" && wb.activeSidebarFolderFilter !== activeTier) {
      wb.activeSidebarFolderFilter = "all";
    }
    if (expandedAncestors || uncollapsedTier) {
      saveSidebarStateToStorage();
    }
  }
  bumpSidebarDocsRev();

  const tabTitleEl = document.getElementById("active-tab-filename");
  if (tabTitleEl) {
    const docHumanTitle = formatDocHumanTitle(wb.SNAP.active_file_path);
    const fullScopedPath = vaultPathLabel(
      activeProjectDisplayLabel(wb.SNAP),
      wb.SNAP.active_file_path,
    );
    tabTitleEl.textContent = docHumanTitle
      ? `${docHumanTitle} · ${wb.SNAP.active_file_path}`
      : fullScopedPath;
    tabTitleEl.title = fullScopedPath;
  }

  if (wb.SNAP.active_file_path && typeof wb.SNAP.active_file_content === "string") {
    wb.fileContentByRelPathCache.set(wb.SNAP.active_file_path, wb.SNAP.active_file_content);
  }

  if (
    wb.editorView &&
    (wb.SNAP.active_file_path !== lastLoadedFilePath ||
      wb.SNAP.active_file_content !== wb.lastLoadedFullContent)
  ) {
    const prevFilePath = lastLoadedFilePath;
    const prevBodyLines = wb.editorView.state.doc.toString().split("\n");
    lastLoadedFilePath = wb.SNAP.active_file_path;
    wb.lastLoadedFullContent = wb.SNAP.active_file_content;

    const cleanBody = renderObsidianPropertiesPanel(wb.SNAP.active_file_content);
    const nextBodyLines = cleanBody.split("\n");

    const addedLineNums: number[] = [];
    if (prevFilePath === wb.SNAP.active_file_path) {
      nextBodyLines.forEach((lineText, idx) => {
        if (!prevBodyLines.includes(lineText) && lineText.trim().startsWith("- [")) {
          addedLineNums.push(idx + 1);
        }
      });
    }

    wb.isApplyingRemoteDoc = true;
    wb.editorView.dispatch({
      changes: {
        from: 0,
        to: wb.editorView.state.doc.length,
        insert: cleanBody,
      },
      effects:
        addedLineNums.length > 0 ? [setNewlyWovenLinesEffect.of(addedLineNums)] : [],
    });
    wb.isApplyingRemoteDoc = false;
  }
  syncEditorReadOnlyState();

  const graphPaneEl = document.getElementById("ks-graph-pane");
  if (graphPaneEl) {
    graphPaneEl.setAttribute("data-canvas-scope", wb.canvasScope);
  }
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.classList.toggle("active", wb.canvasScope === "file");
    scopeToggleBtn.setAttribute("data-canvas-scope", wb.canvasScope);
    const labelSpan = document.getElementById("scope-toggle-label");
    if (labelSpan) {
      const i18nKey = wb.canvasScope === "file" ? "canvas.currentDoc" : "canvas.allDocs";
      labelSpan.setAttribute("data-i18n", i18nKey);
      labelSpan.textContent = t(i18nKey);
    }
    const countSpan = scopeToggleBtn.querySelector(".scope-doc-count");
    if (countSpan) {
      const totalDocs = wb.SNAP.vault_files.length;
      countSpan.textContent = wb.canvasScope === "file" ? `1/${totalDocs}` : `${totalDocs}`;
    }
  }

  renderAeonTimelineRuler(wb.SNAP.scrubber_timestamp);
  renderWhatIfBottomDock();
  renderProjectOverviewDrawer();

  // Close active diff view if its mutation is no longer in recent history (list renders in <SidebarMutationsIsland />)
  const recentMuts = wb.SNAP.overview.recent_mutations ?? [];
  if (
    wb.activeDiffMutationId &&
    !recentMuts.some((m) => m.mutation_id === wb.activeDiffMutationId)
  ) {
    closeMutationDiffInDrawer();
  }

  detectExternalAgentMutationAndFollow();
  renderJumpReturnBar();
  syncSystemTrayAndLightweightUi();
  syncAgentWorkbenchUi();
  wb.pluginHost?.syncDynamicDomSlots();
  wb.pluginHost?.refreshActiveDynamicPanels();
  hooks.syncCanvasViewState();
}

function syncAgentWorkbenchUi() {
  syncAgentProjectScope();
  syncByokSettingsAndRuntimeUi();
  if (wb.SNAP) {
    const nextRoot = wb.SNAP.has_active_project === false ? null : (wb.SNAP.active_project_root ?? "");
    if (nextRoot !== wb.agentEnvProbeProjectRoot) {
      wb.selectedOnboardingSources.clear();
      void refreshAgentEnvironmentProbe();
    }
  }
  renderAgentLaunchpadDynamicUi();
  if (wb.rightPanelView === "agent") {
    renderAgentPanel();
  }
}

/** Everything a freshly applied snapshot triggers: viewport restore, HUD sync, plugin events. */
/** Toasts the first theme file that failed to load (once per catalog change); warnings stay in the snapshot. */
function reportCanvasThemeLoadErrors() {
  const errors = getCanvasThemeDiagnostics().filter((diagnostic) => diagnostic.level === "error");
  if (errors.length === 0) return;
  const [first] = errors;
  const more = errors.length > 1 ? ` (+${errors.length - 1})` : "";
  showToast(`${tf("theme.loadError", { id: first.theme_id, message: first.message })}${more}`, "THEME");
}

export function applySnapshotToWorkspace(data: RuntimeSnapshot, command: string): void {
  setOptimisticActiveFilePath(undefined);
  const nextPersistenceProjectId =
    data.has_active_project === false ? null : (data.active_project_id || null);
  if (nextPersistenceProjectId !== lastPluginPersistenceProjectId) {
    lastPluginPersistenceProjectId = nextPersistenceProjectId;
    void wb.pluginHost?.switchPersistenceProject(nextPersistenceProjectId);
  }
  if (data.active_project_id && wb.lastRestoredViewportProjectId !== data.active_project_id) {
    clearJumpReturnStack();
    restoreCanvasViewportForProject(data.active_project_id);
  }
  if (data.active_project_id && wb.lastRestoredCanvasViewProjectId !== data.active_project_id) {
    restoreCanvasViewForProject(data.active_project_id);
  }
  if (applyCanvasThemeCatalog(data.canvas_theme_catalog)) {
    reportCanvasThemeLoadErrors();
  }
  syncWorkspaceUi();
  if (command === "set_scrubber_timestamp") {
    wb.pluginHost?.emitTemporalChange(data.scrubber_timestamp ?? "LIVE");
  }
  wb.pluginHost?.emitGraphChange(data);
  hooks.syncCanvasViewState();
  scheduleInactiveViewDimensionPrewarm();
}
