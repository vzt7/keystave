// Settings modal state & tab switching, backed by `dialogStore` and `<SettingsDialog />`.
import { dialogStore } from "../core/dialogStore.ts";
import { wb } from "../core/state.ts";
import type { SettingsModalTabId } from "../core/types.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { closeByokModelCombobox } from "./byokModelCombobox.ts";
import {
  clearByokEphemeralApiKey,
  endByokSettingsSession,
  refreshSavedByokModels,
  syncByokSettingsAndRuntimeUi,
} from "./byokSettings.ts";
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
  closeByokModelCombobox();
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
