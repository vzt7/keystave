// Settings modal tab switching.
import { wb } from "../core/state.ts";
import type { SettingsModalTabId } from "../core/types.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { refreshByokModels } from "./byokProbe.ts";
import { syncByokSettingsAndRuntimeUi } from "./byokSettings.ts";
import { refreshModeLibrarySettingsUi } from "./modeLibrarySettings.ts";
import { renderSettingsPluginsManager } from "./pluginManager.ts";

export function setActiveSettingsTab(tab: SettingsModalTabId) {
  wb.activeSettingsTab = tab;
  closeActiveCustomSelect();
  const modal = document.getElementById("ks-settings-modal");
  modal?.setAttribute("data-active-settings-tab", tab);
  document.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.settingsTab === tab);
  });
  document.querySelectorAll<HTMLElement>(".ks-settings-pane[data-settings-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.settingsPane !== tab;
  });
  if (tab === "workspace") {
    void refreshModeLibrarySettingsUi(true);
  }
  if (tab === "plugins") {
    renderSettingsPluginsManager();
  }
  if (tab === "byok") {
    void refreshByokModels({ auto: true });
  }
}

export function openSettingsModalAtTab(tab: SettingsModalTabId) {
  const settingsModal = document.getElementById("ks-settings-modal");
  if (!settingsModal) return;
  // The BYOK form is filled first, so the pane's model fetch reads the scope it will show.
  if (tab === "byok") {
    if (wb.SNAP?.byok?.project_override_enabled) {
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = "custom";
    }
    syncByokSettingsAndRuntimeUi(true);
  }
  setActiveSettingsTab(tab);
  settingsModal.classList.add("open");
}
