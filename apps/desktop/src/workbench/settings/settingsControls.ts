// Left Ribbon Settings gear trigger -> opens `<SettingsDialog />` via `openSettingsModalAtTab`.
import { hideSidebarHoverTooltip } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import { getAppUpdatePhase, syncAppUpdateSettingsDom } from "./appUpdater.ts";
import { shouldShowRibbonUpdateDot } from "./appUpdateModel.ts";
import { syncByokSettingsAndRuntimeUi } from "./byokSettings.ts";
import { refreshModeLibrarySettingsUi } from "./modeLibrarySettings.ts";
import { openSettingsModalAtTab } from "./settingsModal.ts";

export function wireSettingsModal(): void {
  const ribbonSettingsBtn = document.getElementById("ribbon-settings-btn");
  if (!ribbonSettingsBtn) return;
  ribbonSettingsBtn.addEventListener("click", () => {
    hideSidebarHoverTooltip();
    syncByokSettingsAndRuntimeUi(true);
    syncAppUpdateSettingsDom();
    void refreshModeLibrarySettingsUi(true);
    const targetTab = shouldShowRibbonUpdateDot(getAppUpdatePhase())
      ? "workspace"
      : wb.activeSettingsTab;
    openSettingsModalAtTab(targetTab);
  });
}
