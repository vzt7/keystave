// Settings modal state & tab switching, backed by `dialogStore` and `<SettingsDialog />`.
import { dialogStore } from "../core/dialogStore.ts";
import { wb } from "../core/state.ts";
import type { SettingsModalTabId } from "../core/types.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { closeByokModelCombobox } from "./byokModelCombobox.ts";
import { refreshByokModels } from "./byokProbe.ts";
import { clearByokEphemeralApiKey, syncByokSettingsAndRuntimeUi } from "./byokSettings.ts";
import { refreshModeLibrarySettingsUi } from "./modeLibrarySettings.ts";
import { renderSettingsPluginsManager } from "./pluginManager.ts";

export function setActiveSettingsTab(tab: SettingsModalTabId) {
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
    syncByokSettingsAndRuntimeUi(true);
    void refreshByokModels({ auto: true });
  }
}

export function openSettingsModalAtTab(tab: SettingsModalTabId) {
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

export function closeSettingsModal() {
  clearByokEphemeralApiKey();
  dialogStore.getState().closeSettings();
}
