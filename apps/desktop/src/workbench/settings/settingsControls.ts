import { hideSidebarHoverTooltip, showToast } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import { applyLanguage } from "../language.ts";
import { getAppUpdatePhase, syncAppUpdateSettingsDom } from "./appUpdater.ts";
import { shouldShowRibbonUpdateDot } from "./appUpdateModel.ts";
import { syncByokSettingsAndRuntimeUi } from "./byokSettings.ts";
import { renderSettingsPluginsManager } from "./pluginManager.ts";
import { setActiveSettingsTab } from "./settingsModal.ts";

export function wireSettingsModal(): void {
  // Item 3: Left Sidebar Bottom Settings Button & Settings Modal (`#ks-settings-modal`)
  const sidebarSettingsBtn = document.getElementById("sidebar-settings-btn");
  const settingsModal = document.getElementById("ks-settings-modal");
  const closeSettingsModalBtn = document.getElementById("close-settings-modal-btn");

  if (sidebarSettingsBtn && settingsModal) {
    sidebarSettingsBtn.onclick = () => {
      hideSidebarHoverTooltip();
      syncByokSettingsAndRuntimeUi(true);
      syncAppUpdateSettingsDom();
      if (shouldShowRibbonUpdateDot(getAppUpdatePhase())) {
        setActiveSettingsTab("workspace");
      } else if (wb.activeSettingsTab === "plugins") {
        renderSettingsPluginsManager();
      }
      settingsModal.classList.add("open");
    };
    // The ribbon gear mirrors the sidebar button (inline `onclick` is blocked by the CSP).
    document.getElementById("ribbon-settings-btn")?.addEventListener("click", () => {
      sidebarSettingsBtn.click();
    });
  }
  if (closeSettingsModalBtn && settingsModal) {
    closeSettingsModalBtn.onclick = () => {
      settingsModal.classList.remove("open");
    };
  }
  if (settingsModal) {
    settingsModal.addEventListener("click", (ev) => {
      if (ev.target === settingsModal) {
        settingsModal.classList.remove("open");
      }
    });
  }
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
