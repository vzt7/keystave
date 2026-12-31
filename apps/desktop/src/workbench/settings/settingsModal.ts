// Settings modal state & tab switching, backed by `dialogStore` and `<SettingsDialog />`.
import { dialogStore } from "../core/dialogStore.ts";
import { wb } from "../core/state.ts";
import type { SettingsModalTabId } from "../core/types.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import {
  clearByokEphemeralApiKey,
  endByokSettingsSession,
  refreshSavedByokModels,
  saveByokSettings,
  selectByokProjectPolicy,
  selectByokScopeTab,
  syncByokSettingsAndRuntimeUi,
} from "./byokSettings.ts";
import { byokSettingsStore, unsavedByokScope } from "./byokSettingsStore.ts";
import { refreshModeLibrarySettingsUi } from "./modeLibrarySettings.ts";
import { renderSettingsPluginsManager } from "./pluginManager.ts";

export function setActiveSettingsTab(tab: SettingsModalTabId) {
  const { open, activeTab } = dialogStore.getState().settings;
  if (open && activeTab === "byok") {
    if (tab === activeTab) return;
    clearByokEphemeralApiKey();
  }
  wb.activeSettingsTab = tab;
  closeActiveCustomSelect();
  dialogStore.getState().setSettingsTab(tab);
  if (tab === "workspace") {
    void refreshModeLibrarySettingsUi(true);
  }
  if (tab === "plugins") {
    renderSettingsPluginsManager();
  }
  if (tab === "byok") {
    syncByokSettingsAndRuntimeUi();
    refreshSavedByokModels();
  }
}

export function openSettingsModalAtTab(tab: SettingsModalTabId) {
  if (dialogStore.getState().settings.open) return setActiveSettingsTab(tab);
  dialogStore.getState().syncSettingsCanvasPrefs({
    layoutAlgo: wb.activeLayoutAlgo,
    edgeIntensity: wb.activeEdgeIntensity,
    territoryPadding: wb.activeTerritoryPadding,
  });
  // The BYOK form is filled first, so the pane's model fetch reads the scope it will show.
  if (tab === "byok") {
    if (wb.SNAP?.byok?.project_override_enabled) {
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = "custom";
    }
    syncByokSettingsAndRuntimeUi(true);
  }
  setActiveSettingsTab(tab);
  dialogStore.getState().openSettings(tab);
}

// Also cover closeAll(), which bypasses closeSettingsModal.
dialogStore.subscribe((state, previous) => {
  if (previous.settings.open && !state.settings.open) endByokSettingsSession();
});

export function closeSettingsModal() {
  dialogStore.getState().closeSettings();
}

// All user exits come through here, including actions that leave Settings for another view.
export function requestSettingsExit(proceed = closeSettingsModal) {
  const s = byokSettingsStore.getState();
  if (s.saving || s.pendingExit) return;
  const scope = unsavedByokScope(s);
  if (!scope) return proceed();
  const canSave = scope === s.scopeTab && dialogStore.getState().settings.activeTab === "byok" &&
    !(scope === "project" && s.projectPolicy === "inherit" && s.drafts.project);
  byokSettingsStore.setState({ pendingExit: { scope, canSave, proceed } });
}

export async function resolveSettingsExit(choice: "cancel" | "discard" | "review" | "save") {
  const { pendingExit, saving } = byokSettingsStore.getState();
  if (!pendingExit || saving) return;
  const { scope, canSave, proceed } = pendingExit;
  if (choice === "save") {
    if (!canSave) return;
    const saved = await saveByokSettings();
    const current = byokSettingsStore.getState();
    // A project switch or a forced close invalidates the original exit request.
    if (current.pendingExit !== pendingExit) return;
    byokSettingsStore.setState({ pendingExit: null });
    if (saved && !unsavedByokScope(current)) proceed();
    return;
  }
  byokSettingsStore.setState({ pendingExit: null });
  if (choice === "discard") return proceed();
  if (choice === "review") {
    setActiveSettingsTab("byok");
    if (scope !== "both") selectByokScopeTab(scope);
    const s = byokSettingsStore.getState();
    if (s.scopeTab === "project" && s.projectPolicy === "inherit" && s.drafts.project) {
      selectByokProjectPolicy("custom");
    }
  }
}
