import { syncOrganizer } from "./agent/organizer.ts";
// Applies a snapshot to every HUD panel.
import {
  getActiveEditorDomainMode,
  getActiveEditorModeSchema,
  getActiveEditorProjectId,
  refreshDynamicTokensEffect,
  setActiveEditorDomainMode,
  setActiveEditorModeSchema,
  setActiveEditorProjectId,
} from "../codemirrorKeystavePlugin.ts";
import { renderAgentContextBar, renderAgentIntentHint, renderAgentLaunchpadDynamicUi, renderAgentPanel, syncAgentProjectScope } from "./agent/agentRender.ts";
import { resetAgentGuide } from "./agent/agentGuideStore.ts";
import { detectExternalAgentMutationAndFollow } from "./agent/mcpGuide.ts";
import { refreshAgentEnvironmentProbe } from "./agent/agentSkills.ts";
import { restoreCanvasViewportForProject } from "./canvasView/reveal.ts";
import { restoreCanvasViewForProject } from "./canvasView/viewHost.ts";
import { hooks } from "./core/hooks.ts";
import { dialogStore } from "./core/dialogStore.ts";
import {
  clearJumpReturnStack,
  renderJumpReturnBar,
} from "./canvas/canvasNavigation.ts";
import { scheduleInactiveViewDimensionPrewarm } from "./canvas/dimensionPrewarm.ts";
import { prewarmProjectEntityAvatars } from "./canvas/entityAvatarBitmapCache.ts";
import { clearRenderedCanvasHitBoxes } from "./canvas/frameLoop.ts";
import { selectionBranchId } from "./canvas/nodeIdentity.ts";
import { resetSceneStaticCache } from "./canvas/sceneStatic.ts";
import { invalidatePendingWorkerLayout } from "./canvas/worker/canvasComputeWorker.ts";
import { reconcileSpatialCaches } from "./layout/layoutCache.ts";
import { wakeCanvasFrameLoop } from "./canvas/idleThrottle.ts";
import {
  findSelectedCanvasNode,
  pruneCanvasNodeSelection,
  pruneHistoricalSelection,
  pruneOutOfScopeCanvasSelection,
  resetProjectCanvasInteractions,
  shouldPruneByActiveFile,
} from "./canvas/selection.ts";
import {
  applyCanvasThemeCatalog,
  getCanvasThemeDiagnostics,
} from "./canvas/theme/themeRegistry.ts";
import { rememberActiveCanvasDocIfApplicable } from "./core/canvasScope.ts";
import {
  escapeHtml,
  showToast,
} from "./core/dom.ts";
import { t, tf } from "./core/i18n.ts";
import { wb } from "./core/state.ts";
import type { RuntimeSnapshot } from "./core/types.ts";
import { renderAeonTimelineRuler } from "./dock/timeline.ts";
import { renderWhatIfBottomDock } from "./dock/whatIfDock.ts";
import { bumpDocHeaderRev } from "./drawer/drawerStore.ts";
import { closeMutationDiffInDrawer } from "./drawer/mutationDiff.ts";
import { setNewlyWovenLinesEffect } from "./editor/editorCore.ts";
import { Transaction } from "@codemirror/state";
import { bindEditorDocument, syncEditorInputGate } from "./editor/documentSession.ts";
import { resetEditorBuffer, syncEditorReadOnlyState } from "./editor/codeMirrorSetup.ts";
import { renderObsidianPropertiesPanel } from "./editor/propertiesPanel.ts";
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
import {
  bumpSidebarDocsRev,
  setOptimisticActiveFilePath,
  setOptimisticHighlightedEntity,
} from "./sidebar/sidebarStore.ts";
import { refreshAllCustomSelects } from "./toolbar/customSelect.ts";
import { syncUnifiedToolbarDropdownUi } from "./toolbar/toolbarUi.ts";
import { syncSystemTrayAndLightweightUi } from "./tray/systemTray.ts";

let lastRenderedProjSelectHtml = "";
let lastTreeProjectId: string | null = null;
let lastTreeAutoExpandedFilePath = "";
let lastWorkspaceProjectId: string | null | undefined;
let lastWorkspaceProjectRoot: string | undefined;
let lastConfigUnreadable = false;
let lastWorkspaceNodes: RuntimeSnapshot["scene"]["nodes"] | undefined;
let lastBranchGenerations = new Map<string, string | undefined>();
let lastPrewarmedAvatarSig = "";
let lastProjectPanelInputs: ReturnType<typeof projectPanelInputs>;

// Only an installed delta with the same scene can take this path. A file
// open may also carry an external edit or a project/branch switch.
function projectPanelInputs(snap: RuntimeSnapshot) {
  const revisions = snap.revisions;
  if (!revisions || wb.canvasScope !== "project" || !snap.active_project_id || snap.has_active_project === false) return;
  return {
    scene: snap.scene,
    files: snap.vault_files,
    key: JSON.stringify([
      snap.active_project_id, snap.active_project_root, snap.active_branch_id,
      revisions.scene, revisions.mutations, revisions.config, revisions.tray,
      snap.active_mode_schema?.id, snap.active_theme_id, snap.canvas_theme_catalog?.revision,
      snap.show_what_if_overlay, snap.scrubber_timestamp, snap.highlighted_entity, snap.active_dimension,
      wb.currentLang, wb.activeLayoutAlgo, wb.activeViewPreset, wb.activeCanvasViewId,
      wb.activeStageMode, wb.showAllWhatIfBranches, snap.read_only_newer_format,
      snap.overview.recent_mutations?.[0]?.mutation_id, snap.source_dirs,
    ]),
  };
}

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

export function syncEditorDocument(snapshot: RuntimeSnapshot) {
  const change = bindEditorDocument(snapshot, syncEditorDocument);
  if (snapshot.active_file_path && typeof snapshot.active_file_content === "string") {
    wb.fileContentByRelPathCache.set(snapshot.active_file_path, snapshot.active_file_content);
  }
  if (!wb.editorView || !change) return;
  wb.pendingCanvasEditorJump = null;

  wb.isApplyingRemoteDoc = true;
  try {
    const body = renderObsidianPropertiesPanel(change.markdown);
    // Mapping prior undo steps through a whole-document external replacement
    // can insert stale text. Acknowledged local saves never reach this path.
    if (change.switched || snapshot.active_file_path.startsWith("sources/")) {
      resetEditorBuffer(body);
      return;
    }
    const previous = new Set(wb.editorView.state.doc.toString().split("\n"));
    const added: number[] = [];
    body.split("\n").forEach((line, idx) => {
      if (!previous.has(line) && line.trim().startsWith("- [")) added.push(idx + 1);
    });
    wb.editorView.dispatch({
      // A move or undo still holds the user input gate while installing its
      // trusted host reply. The new baseline must reach the view in this dispatch.
      filter: false,
      changes: { from: 0, to: wb.editorView.state.doc.length, insert: body },
      annotations: Transaction.addToHistory.of(false),
      effects: added.length ? [setNewlyWovenLinesEffect.of(added)] : [],
    });
  } finally {
    syncEditorInputGate();
    wb.isApplyingRemoteDoc = false;
  }
}

function syncProjectControls(snap: RuntimeSnapshot) {
  const hasActiveProj = snap.has_active_project !== false;
  const emptyOverlayEl = document.getElementById("ks-empty-workspace-overlay");
  if (emptyOverlayEl) {
    emptyOverlayEl.hidden = hasActiveProj;
    emptyOverlayEl.setAttribute("data-open", hasActiveProj ? "false" : "true");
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
  } else if ((snap.active_project_root ?? null) !== wb.openTargetsProjectRoot) {
    wb.openTargetsProjectRoot = snap.active_project_root ?? null;
    void refreshAvailableOpenTargets();
  }

  const activeProjEntry =
    snap.projects?.find((p) => p.project_id === snap.active_project_id) ??
    (hasActiveProj ? snap.projects?.[0] : undefined);
  const prevEditorMode = getActiveEditorDomainMode();
  const prevSchemaId = getActiveEditorModeSchema()?.id ?? "";
  const prevEditorProjectId = getActiveEditorProjectId();
  const nextEditorProjectId = hasActiveProj ? snap.active_project_id || "" : "";
  setActiveEditorProjectId(nextEditorProjectId);
  const nextEditorMode =
    snap.active_mode_schema?.id ?? activeProjEntry?.mode ?? "decision_os";
  if (snap.active_mode_schema) {
    setActiveEditorModeSchema(snap.active_mode_schema);
  } else {
    setActiveEditorDomainMode(nextEditorMode);
  }
  if (
    prevEditorMode !== nextEditorMode ||
    prevSchemaId !== (snap.active_mode_schema?.id ?? "") ||
    prevEditorProjectId !== nextEditorProjectId
  ) {
    wb.editorView?.dispatch({
      effects: refreshDynamicTokensEffect.of(Date.now()),
    });
  }
  if (hasActiveProj && snap.entity_names && snap.entity_names.length > 0) {
    const prewarmSig = `${nextEditorProjectId}|${snap.entity_names.length}|${snap.entity_names[0] ?? ""}|${snap.entity_names[snap.entity_names.length - 1] ?? ""}`;
    if (prewarmSig !== lastPrewarmedAvatarSig) {
      lastPrewarmedAvatarSig = prewarmSig;
      prewarmProjectEntityAvatars(nextEditorProjectId, snap.entity_names);
    }
  }

  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect && snap.projects) {
    const placeholderOpt = !hasActiveProj
      ? `<option value="" selected disabled>${escapeHtml(t("top.noActiveProject"))}</option>`
      : "";
    const projOpts = snap.projects
      .map((p) => {
        const isSelected = hasActiveProj && p.project_id === snap.active_project_id;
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
}

function syncDocumentUi(snap: RuntimeSnapshot, fileOnly: boolean) {
  const activeProjId = snap.has_active_project !== false ? snap.active_project_id || "" : "";
  const activeFilePath = snap.active_file_path || "";
  if (activeProjId !== lastTreeProjectId) {
    lastTreeProjectId = activeProjId;
    lastTreeAutoExpandedFilePath = activeFilePath;
    syncSidebarTreeStateForProject(activeProjId);
  } else if (activeFilePath && activeFilePath !== lastTreeAutoExpandedFilePath) {
    lastTreeAutoExpandedFilePath = activeFilePath;
    const expandedAncestors = autoExpandActiveSourceAncestors(activeFilePath);
    const activeEntry = snap.vault_files.find((f) => f.rel_path === activeFilePath);
    const activeTier = resolveVaultFileFolderTier(activeEntry?.kind ?? "", activeFilePath);
    const uncollapsedTier = wb.collapsedSidebarFolders.delete(activeTier);
    if (wb.activeSidebarFolderFilter !== "all" && wb.activeSidebarFolderFilter !== activeTier) {
      wb.activeSidebarFolderFilter = "all";
    }
    if (expandedAncestors || uncollapsedTier) {
      saveSidebarStateToStorage();
    }
  }
  rememberActiveCanvasDocIfApplicable(snap);
  if (wb.canvasScope === "file") {
    pruneOutOfScopeCanvasSelection();
  }

  syncUnifiedToolbarDropdownUi(fileOnly);
  if (!fileOnly) {
    dialogStore.getState().syncSettingsCanvasPrefs({ layoutAlgo: wb.activeLayoutAlgo });
    syncCanvasThemeSettings();
    syncModeLibrarySettings();
    refreshAllCustomSelects();
  }
  // SidebarDocsIsland already subscribes to the published snapshot.
  if (!fileOnly) bumpSidebarDocsRev();
  bumpDocHeaderRev();

  syncEditorDocument(snap);
  syncEditorReadOnlyState();

  const graphPaneEl = document.getElementById("ks-graph-pane");
  if (graphPaneEl) {
    graphPaneEl.setAttribute("data-canvas-scope", wb.canvasScope);
  }

  if (!fileOnly) {
    renderAeonTimelineRuler(snap.scrubber_timestamp);
    renderWhatIfBottomDock();
  }
  renderJumpReturnBar();
}

function syncProjectPanels() {
  if (!wb.SNAP) return;
  // Close active diff view if its mutation is no longer in recent history (list renders in <SidebarMutationsIsland />)
  const recentMuts = wb.SNAP.overview.recent_mutations ?? [];
  if (
    wb.activeDiffMutationId &&
    !recentMuts.some((m) => m.mutation_id === wb.activeDiffMutationId)
  ) {
    closeMutationDiffInDrawer();
  }

  detectExternalAgentMutationAndFollow();
  syncSystemTrayAndLightweightUi();
  syncAgentWorkbenchUi();
  wb.pluginHost?.syncDynamicDomSlots();
}

// Explicit refreshes (language, scope, manual tree actions) still refresh every
// panel. Only a validated host file delta can take the document-only path.
export function syncWorkspaceUi() {
  if (!wb.SNAP) return;
  lastProjectPanelInputs = projectPanelInputs(wb.SNAP);
  syncProjectControls(wb.SNAP);
  syncDocumentUi(wb.SNAP, false);
  syncProjectPanels();
  wb.pluginHost?.refreshActiveDynamicPanels();
  hooks.syncCanvasViewState();
  wakeCanvasFrameLoop();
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
  syncOrganizer(data);
  setOptimisticActiveFilePath(undefined);
  const projectId = data.has_active_project === false ? null : (data.active_project_id || null);
  const projectRoot = projectId ? data.active_project_root : undefined;
  const projectChanged = projectId !== lastWorkspaceProjectId || projectRoot !== lastWorkspaceProjectRoot;
  if (data.project_config_unreadable && (projectChanged || !lastConfigUnreadable)) {
    showToast(t("doc.unreadableConfig"), "READ-ONLY");
  }
  lastConfigUnreadable = Boolean(data.project_config_unreadable);
  const generations = new Map((data.overview.what_if_details ?? []).map((d) => [d.branch_id, d.generation_id]));
  const replacedBranch = [...lastBranchGenerations].some(([id, generation]) => generations.get(id) !== generation);
  reconcileSpatialCaches(wb, data, projectChanged);
  if (projectChanged) {
    resetAgentGuide();
    invalidatePendingWorkerLayout();
    resetSceneStaticCache();
    lastWorkspaceProjectId = projectId;
    lastWorkspaceProjectRoot = projectRoot;
    wb.lastActiveCanvasDocRelPath = null;
    wb.sourceReturnBreadcrumb = null;
    // Existing MCP history is the baseline. An empty history still permits the first live edit
    // to trigger auto-follow (null means we haven't sampled the project yet).
    wb.lastKnownMutationId = projectId ? (data.overview.recent_mutations?.[0]?.mutation_id ?? "") : null;
    setOptimisticHighlightedEntity(undefined);
    clearJumpReturnStack();
    clearRenderedCanvasHitBoxes();
    resetProjectCanvasInteractions();
    void wb.pluginHost?.switchPersistenceProject(projectId, projectRoot);
  } else if (replacedBranch || (lastWorkspaceNodes !== data.scene.nodes && !shouldPruneByActiveFile())) {
    // A branch can be deleted and recreated between two host snapshots.
    pruneCanvasNodeSelection((key) => {
      const branch = selectionBranchId(key);
      return lastBranchGenerations.get(branch) === generations.get(branch) && !!findSelectedCanvasNode(key, data);
    });
  }
  pruneHistoricalSelection();
  lastBranchGenerations = generations;
  lastWorkspaceNodes = data.scene.nodes;
  if (data.active_project_id && wb.lastRestoredViewportProjectId !== data.active_project_id) {
    restoreCanvasViewportForProject(data.active_project_id);
  }
  if (data.active_project_id && wb.lastRestoredCanvasViewProjectId !== data.active_project_id) {
    restoreCanvasViewForProject(data.active_project_id);
  }
  const inputs = projectPanelInputs(data);
  const fileOnly = command === "open_markdown_file" && !projectChanged && !!inputs && !!lastProjectPanelInputs &&
    inputs.scene === lastProjectPanelInputs.scene && inputs.files === lastProjectPanelInputs.files &&
    inputs.key === lastProjectPanelInputs.key;
  lastProjectPanelInputs = inputs;

  if (fileOnly) {
    syncDocumentUi(data, true);
    renderAgentContextBar();
    renderAgentIntentHint();
    wb.pluginHost?.refreshActiveDynamicPanels();
  } else {
    if (applyCanvasThemeCatalog(data.canvas_theme_catalog)) reportCanvasThemeLoadErrors();
    syncProjectControls(data);
    syncDocumentUi(data, false);
    syncProjectPanels();
    if (command === "set_scrubber_timestamp") {
      wb.pluginHost?.emitTemporalChange(data.scrubber_timestamp ?? "LIVE");
    }
    // The graph event itself refreshes mounted plugin panels.
    wb.pluginHost?.emitGraphChange(wb.SNAP ?? data);
    scheduleInactiveViewDimensionPrewarm();
  }
  hooks.syncCanvasViewState();
  wakeCanvasFrameLoop();
}
