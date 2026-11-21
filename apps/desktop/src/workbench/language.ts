// HUD language switching.
import { refreshDynamicTokensEffect, setActiveEditorLang } from "../codemirrorKeystavePlugin.ts";
import { syncOpenTargetPrimaryButton } from "./project/projectExport.ts";
import { renderJumpReturnBar } from "./canvas/canvasNavigation.ts";
import { hooks } from "./core/hooks.ts";
import { hudStore } from "./core/hudStore.ts";
import { resolveI18nText } from "./core/i18n.ts";
import { isReactOwned } from "./core/islands.ts";
import { wb } from "./core/state.ts";
import type { LangCode } from "./core/types.ts";
import { syncBottomDockTabSlider } from "./dock/dockTabSlider.ts";
import { syncDrawerViewSegSlider, syncRightDrawerToggleBtn } from "./drawer/rightDrawer.ts";
import { renderSourceAndProvenanceBar } from "./editor/sourceCitations.ts";
import { renderProjectOverviewDrawer } from "./overview/projectOverview.ts";
import { syncPluginAgentToolsToPiRuntime } from "./pluginHostBootstrap.ts";
import { applyCreateProjectModeSelection } from "./project/projectModes.ts";
import { syncByokSettingsAndRuntimeUi } from "./settings/byokSettings.ts";
import { syncAppUpdateSettingsDom } from "./settings/appUpdater.ts";
import { renderSettingsPluginsManager } from "./settings/pluginManager.ts";
import { refreshAllCustomSelects } from "./toolbar/customSelect.ts";
import { syncSettingsSummaryPill, syncUnifiedToolbarDropdownUi, updateLegendHintText } from "./toolbar/toolbarUi.ts";
import { syncWorkspaceUi } from "./workspaceSync.ts";

export function applyLanguage(lang: LangCode) {
  wb.currentLang = lang;
  setActiveEditorLang(lang);
  hudStore.getState().setLang(lang);
  if (typeof document === "undefined") {
    syncPluginAgentToolsToPiRuntime();
    hooks.syncCanvasViewState();
    return;
  }
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en-US";

  // React-owned DOM renders `t()` output from the store's `lang` instead of `data-i18n*` attributes.
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    if (isReactOwned(el)) return;
    const key = el.getAttribute("data-i18n");
    if (key) {
      const resolved = resolveI18nText(wb.currentLang, key);
      if (resolved !== undefined) {
        el.textContent = resolved;
      }
    }
  });

  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    if (isReactOwned(el)) return;
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) {
      const resolved = resolveI18nText(wb.currentLang, key);
      if (resolved !== undefined) {
        el.placeholder = resolved;
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    if (isReactOwned(el)) return;
    const key = el.getAttribute("data-i18n-title");
    if (key) {
      const resolved = resolveI18nText(wb.currentLang, key);
      if (resolved !== undefined) {
        el.title = resolved;
      }
    }
  });

  syncOpenTargetPrimaryButton();

  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.value = lang;
  }

  const projModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  if (projModeSelect) {
    applyCreateProjectModeSelection(projModeSelect.value || "universal_core", true);
  }

  updateLegendHintText();
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  syncRightDrawerToggleBtn();
  syncByokSettingsAndRuntimeUi(false);
  syncAppUpdateSettingsDom();
  syncWorkspaceUi();
  renderJumpReturnBar();
  wb.editorView?.dispatch({
    effects: refreshDynamicTokensEffect.of(Date.now()),
  });
  renderSourceAndProvenanceBar();
  wb.pluginHost?.syncDynamicDomSlots();
  wb.pluginHost?.refreshActiveDynamicPanels(true);
  syncPluginAgentToolsToPiRuntime();
  renderProjectOverviewDrawer(true);
  renderSettingsPluginsManager();
  refreshAllCustomSelects();
  syncDrawerViewSegSlider(false);
  syncBottomDockTabSlider(false);
  hooks.syncCanvasViewState();
}
