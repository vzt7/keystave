import { hideSidebarHoverTooltip, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { wb } from "../core/state.ts";
import { applyLanguage } from "../language.ts";
import { getAppUpdatePhase, syncAppUpdateSettingsDom } from "./appUpdater.ts";
import { shouldShowRibbonUpdateDot } from "./appUpdateModel.ts";
import { clearByokEphemeralApiKey, syncByokSettingsAndRuntimeUi } from "./byokSettings.ts";
import { refreshModeLibrarySettingsUi } from "./modeLibrarySettings.ts";
import { renderSettingsPluginsManager } from "./pluginManager.ts";
import { setActiveSettingsTab } from "./settingsModal.ts";

export function wireSettingsModal(): void {
  // Left Ribbon Bottom Settings Gear & Settings Modal (`#ks-settings-modal`)
  const ribbonSettingsBtn = document.getElementById("ribbon-settings-btn");
  const settingsModal = document.getElementById("ks-settings-modal");
  const closeSettingsModalBtn = document.getElementById("close-settings-modal-btn");

  if (ribbonSettingsBtn && settingsModal) {
    ribbonSettingsBtn.addEventListener("click", () => {
      hideSidebarHoverTooltip();
      syncByokSettingsAndRuntimeUi(true);
      syncAppUpdateSettingsDom();
      void refreshModeLibrarySettingsUi(true);
      if (shouldShowRibbonUpdateDot(getAppUpdatePhase())) {
        setActiveSettingsTab("workspace");
      } else if (wb.activeSettingsTab === "plugins") {
        renderSettingsPluginsManager();
      }
      settingsModal.classList.add("open");
    });
  }
  if (closeSettingsModalBtn && settingsModal) {
    closeSettingsModalBtn.onclick = () => {
      clearByokEphemeralApiKey();
      settingsModal.classList.remove("open");
    };
  }
  if (settingsModal) {
    settingsModal.addEventListener("click", (ev) => {
      if (ev.target === settingsModal) {
        clearByokEphemeralApiKey();
        settingsModal.classList.remove("open");
      }
    });
  }
  document.getElementById("settings-open-onboarding-btn")?.addEventListener("click", () => {
    clearByokEphemeralApiKey();
    settingsModal?.classList.remove("open");
    hooks.openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });
}

export function wireLanguageSelect(): void {
  // Language Switcher (`zh` ⇄ `en`) inside Settings Modal
  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.onchange = () => {
      const nextLang = langSelect.value === "en" ? "en" : "zh";
      applyLanguage(nextLang);
      showToast(nextLang === "en" ? "Language: English" : "语言：简体中文", "I18N");
    };
  }
}
