import { useStore } from "zustand";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "#components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/ui/select";
import { resolveLocalizedText } from "../../pluginSystem.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type {
  EdgeIntensityMode,
  LayoutAlgorithmId,
  SettingsModalTabId,
  TerritoryPaddingMode,
} from "../core/types.ts";
import { applyLanguage } from "../language.ts";
import {
  APP_ZOOM_DEFAULT,
  APP_ZOOM_MAX,
  APP_ZOOM_MIN,
  APP_ZOOM_PRESETS,
  appZoomStore,
  applyAppZoom,
  formatAppZoomPercent,
  resetAppZoom,
  stepAppZoom,
} from "../settings/appZoom.ts";
import { byokSettingsStore } from "../settings/byokSettingsStore.ts";
import { pluginsSettingsStore } from "../settings/pluginManager.ts";
import { closeSettingsModal, setActiveSettingsTab } from "../settings/settingsModal.ts";
import { setLayoutSpacingPreset, setSpatialLayoutAlgorithm } from "../toolbar/viewControls.ts";
import { SettingsAppUpdateIsland } from "./SettingsAppUpdateIsland.tsx";
import { SettingsByokIsland } from "./SettingsByokIsland.tsx";
import { SettingsCanvasThemeIsland } from "./SettingsCanvasThemeIsland.tsx";
import { SettingsMcpIsland } from "./SettingsMcpIsland.tsx";
import { SettingsModeLibraryIsland } from "./SettingsModeLibraryIsland.tsx";
import { SettingsPluginsIsland } from "./SettingsPluginsIsland.tsx";
import { useHudStore } from "./useHudStore.ts";

const BUILTIN_LAYOUT_OPTIONS: ReadonlyArray<{ value: LayoutAlgorithmId; labelKey: string }> = [
  { value: "dag_layered", labelKey: "layout.dag" },
  { value: "chronological", labelKey: "layout.chrono" },
  { value: "radial_hub", labelKey: "layout.radial" },
  { value: "compact_matrix", labelKey: "layout.matrix" },
];

const EDGE_INTENSITY_OPTIONS: ReadonlyArray<{ value: EdgeIntensityMode; labelKey: string }> = [
  { value: "focus_reactive", labelKey: "settings.edgeFocusReactive" },
  { value: "minimal", labelKey: "settings.edgeMinimal" },
  { value: "full", labelKey: "settings.edgeFull" },
];

const TERRITORY_PADDING_OPTIONS: ReadonlyArray<{ value: TerritoryPaddingMode; labelKey: string }> = [
  { value: "compact", labelKey: "settings.padCompact" },
  { value: "standard", labelKey: "settings.padStandard" },
  { value: "spacious", labelKey: "settings.padSpacious" },
  { value: "wide", labelKey: "settings.padWide" },
];

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsModalTabId; labelKey: string }> = [
  { id: "workspace", labelKey: "settings.tabWorkspace" },
  { id: "mcp", labelKey: "settings.tabMcp" },
  { id: "byok", labelKey: "settings.tabByok" },
  { id: "plugins", labelKey: "settings.tabPlugins" },
];

function TabIcon({ id }: { id: SettingsModalTabId }) {
  if (id === "workspace") {
    return (
      <svg
        className="ks-svg-icon"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <line x1="4" x2="10" y1="6" y2="6" />
        <line x1="14" x2="20" y1="6" y2="6" />
        <circle cx="12" cy="6" r="2" />
        <line x1="4" x2="14" y1="12" y2="12" />
        <line x1="18" x2="20" y1="12" y2="12" />
        <circle cx="16" cy="12" r="2" />
        <line x1="4" x2="6" y1="18" y2="18" />
        <line x1="10" x2="20" y1="18" y2="18" />
        <circle cx="8" cy="18" r="2" />
      </svg>
    );
  }
  if (id === "mcp") {
    return (
      <svg
        className="ks-svg-icon mgc-icon"
        data-mgc="mgc_plug_line"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9 3v5" />
        <path d="M15 3v5" />
        <path d="M6 8h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z" />
        <path d="M12 18v3" />
      </svg>
    );
  }
  if (id === "byok") {
    return (
      <svg
        className="ks-svg-icon mgc-icon"
        data-mgc="mgc_bot_line"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="4" y="7" width="16" height="13" rx="3" />
        <path d="M12 3v4" />
        <circle cx="9" cy="13" r="1.2" fill="currentColor" />
        <circle cx="15" cy="13" r="1.2" fill="currentColor" />
        <path d="M9 17h6" />
      </svg>
    );
  }
  return (
    <svg
      className="ks-svg-icon mgc-icon"
      data-mgc="mgc_sparkles_line"
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3Z" />
    </svg>
  );
}

export function SettingsDialog() {
  const hudLang = useHudStore((s) => s.lang);
  const settings = useStore(dialogStore, (s) => s.settings);
  const appZoom = useStore(appZoomStore, (s) => s.factor);
  const actionConfirmOpen = useStore(dialogStore, (s) => s.actionConfirm.isOpen);
  const byokScopeTab = useStore(byokSettingsStore, (s) => s.scopeTab);
  // Subscribe to plugin registry updates so plugin `canvas.layout` algorithms refresh automatically.
  useStore(pluginsSettingsStore, (s) => s.revision);

  const lang = hudLang ?? wb.currentLang;
  const activeTab = settings.activeTab;

  const pluginLayoutOptions: Array<{ value: LayoutAlgorithmId; label: string }> = wb.pluginHost
    ? Array.from(wb.pluginHost.slots.map("canvas.layout").values()).map(({ ext }) => ({
        value: ext.id as LayoutAlgorithmId,
        label: resolveLocalizedText(ext.label, lang),
      }))
    : [];

  const allLayoutOptions: Array<{ value: LayoutAlgorithmId; label: string }> = [
    ...BUILTIN_LAYOUT_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey) })),
    ...pluginLayoutOptions,
  ];

  const selectedLayoutLabel =
    allLayoutOptions.find((opt) => opt.value === settings.layoutAlgo)?.label ?? settings.layoutAlgo;
  const selectedEdgeLabel = t(
    EDGE_INTENSITY_OPTIONS.find((opt) => opt.value === settings.edgeIntensity)?.labelKey ??
      "settings.edgeFocusReactive",
  );
  const selectedPaddingLabel = t(
    TERRITORY_PADDING_OPTIONS.find((opt) => opt.value === settings.territoryPadding)?.labelKey ??
      "settings.padStandard",
  );
  const selectedLangLabel = lang === "en" ? "English" : "简体中文";
  const selectedAppZoomLabel = formatAppZoomPercent(appZoom);
  const isDefaultAppZoom = Math.abs(appZoom - APP_ZOOM_DEFAULT) <= 1e-4;
  const canZoomOut = appZoom > APP_ZOOM_MIN + 1e-4;
  const canZoomIn = appZoom < APP_ZOOM_MAX - 1e-4;

  const handleLanguageChange = (val: string | null) => {
    if (!val) return;
    const nextLang = val === "en" ? "en" : "zh";
    applyLanguage(nextLang);
    showToast(nextLang === "en" ? "Language: English" : "语言：简体中文", "I18N");
  };

  const handleAppZoomChange = (val: string | null) => {
    if (!val) return;
    applyAppZoom(Number(val), { persist: true, notifyToast: true });
  };

  const handleLayoutChange = (val: string | null) => {
    if (!val) return;
    const algo = val as LayoutAlgorithmId;
    setSpatialLayoutAlgorithm(algo, true);
    dialogStore.getState().syncSettingsCanvasPrefs({ layoutAlgo: algo });
  };

  const handleEdgeIntensityChange = (val: string | null) => {
    if (!val) return;
    const mode = val as EdgeIntensityMode;
    wb.activeEdgeIntensity = mode;
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.55);
    dialogStore.getState().syncSettingsCanvasPrefs({ edgeIntensity: mode });
    const opt = EDGE_INTENSITY_OPTIONS.find((o) => o.value === mode);
    showToast(opt ? t(opt.labelKey) : mode, "EDGES");
  };

  const handleTerritoryPaddingChange = (val: string | null) => {
    if (!val) return;
    const mode = val as TerritoryPaddingMode;
    setLayoutSpacingPreset(mode, true);
  };

  const handleOpenOnboarding = () => {
    closeSettingsModal();
    hooks.openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  };

  return (
    <Dialog
      open={settings.open}
      onOpenChange={(open) => {
        if (!open && !actionConfirmOpen && !byokSettingsStore.getState().comboboxOpen) {
          closeSettingsModal();
        }
      }}
    >
      <DialogContent
        id="ks-settings-modal"
        showCloseButton={false}
        data-react-island="settings"
        data-settings-size="large"
        data-ui-library="shadcn-editorial-obsidian"
        data-zero-left-border-highlight="true"
        data-active-settings-tab={activeTab}
        data-byok-scope-view={byokScopeTab}
        className="ks-settings-card flex max-w-none flex-col rounded-[14px] border border-[#1f1f27] bg-[#0b0b0e] p-0 gap-0 shadow-[0_36px_84px_rgba(0,0,0,0.88),0_12px_32px_rgba(0,0,0,0.65)] sm:max-w-none"
      >
        <div className="ks-modal-header" data-slot="dialog-header">
          <div className="ks-modal-title-group">
            <DialogTitle className="ks-modal-title">{t("settings.modalTitle")}</DialogTitle>
            <DialogDescription className="ks-modal-subtitle">
              {t("settings.modalSubtitle")}
            </DialogDescription>
          </div>
          <button
            type="button"
            className="ks-modal-close-btn"
            id="close-settings-modal-btn"
            title="Close (Esc)"
            aria-label="Close"
            onClick={() => closeSettingsModal()}
          >
            <svg
              className="ks-svg-icon"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        {/* Top-Level 4-Tab Segmented Navigation (通用 -> MCP 接入 -> 内置模型 (BYOK) -> 插件扩展) */}
        <div
          className="ks-settings-nav"
          data-slot="tabs-list"
          role="tablist"
          aria-label="Settings Categories"
        >
          <div className="ks-settings-nav-track">
            <span className="ks-settings-nav-slider" aria-hidden="true" />
            {SETTINGS_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id ? "true" : "false"}
                className={`ks-settings-nav-btn${activeTab === tab.id ? " active" : ""}`}
                data-slot="tabs-trigger"
                data-settings-tab={tab.id}
                onClick={() => setActiveSettingsTab(tab.id)}
              >
                <TabIcon id={tab.id} />
                <span>{t(tab.labelKey)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="ks-settings-body">
          {/* Pane 1: General Preferences (Appearance & Canvas Defaults) */}
          <div
            className="ks-settings-pane"
            data-slot="tabs-content"
            data-settings-pane="workspace"
            hidden={activeTab !== "workspace"}
          >
            <div className="ks-settings-group">
              <div className="ks-settings-group-title">{t("settings.groupGeneral")}</div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.langLabel")}</span>
                  <span className="ks-settings-desc">{t("settings.langDesc")}</span>
                </div>
                <Select value={lang} onValueChange={handleLanguageChange}>
                  <SelectTrigger
                    id="lang-select"
                    title="Switch Interface Language / 切换语言"
                    className="min-w-[160px]"
                  >
                    <SelectValue>{() => selectedLangLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="zh">简体中文</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.appZoomLabel")}</span>
                  <span className="ks-settings-desc">{t("settings.appZoomDesc")}</span>
                </div>
                <div className="ks-app-zoom-control" id="settings-app-zoom-control">
                  <button
                    type="button"
                    className="ks-app-zoom-step-btn"
                    id="settings-app-zoom-out-btn"
                    title={t("settings.appZoomOutTip")}
                    aria-label={t("settings.appZoomOutTip")}
                    disabled={!canZoomOut}
                    onClick={() => stepAppZoom("out", { notifyToast: true })}
                  >
                    <svg
                      className="ks-svg-icon"
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    >
                      <path d="M5 12h14" />
                    </svg>
                  </button>
                  <Select value={String(appZoom)} onValueChange={handleAppZoomChange}>
                    <SelectTrigger
                      id="settings-app-zoom-select"
                      title={t("settings.appZoomLabel")}
                      className="min-w-[104px]"
                    >
                      <SelectValue>{() => selectedAppZoomLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {APP_ZOOM_PRESETS.map((preset) => (
                        <SelectItem key={preset} value={String(preset)}>
                          {formatAppZoomPercent(preset)}
                          {Math.abs(preset - APP_ZOOM_DEFAULT) <= 1e-4
                            ? t("settings.appZoomDefaultSuffix")
                            : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <button
                    type="button"
                    className="ks-app-zoom-step-btn"
                    id="settings-app-zoom-in-btn"
                    title={t("settings.appZoomInTip")}
                    aria-label={t("settings.appZoomInTip")}
                    disabled={!canZoomIn}
                    onClick={() => stepAppZoom("in", { notifyToast: true })}
                  >
                    <svg
                      className="ks-svg-icon"
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    >
                      <path d="M12 5v14" />
                      <path d="M5 12h14" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="ks-btn ks-app-zoom-reset-btn"
                    id="settings-app-zoom-reset-btn"
                    title={t("settings.appZoomResetTip")}
                    disabled={isDefaultAppZoom}
                    onClick={() => resetAppZoom({ notifyToast: true })}
                  >
                    <span>{t("settings.appZoomResetBtn")}</span>
                  </button>
                </div>
              </div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.onboardingLabel")}</span>
                  <span className="ks-settings-desc">{t("settings.onboardingDesc")}</span>
                </div>
                <button
                  type="button"
                  className="ks-btn"
                  id="settings-open-onboarding-btn"
                  onClick={handleOpenOnboarding}
                >
                  <span>{t("settings.onboardingBtn")}</span>
                </button>
              </div>
            </div>

            <div className="ks-settings-group">
              <div className="ks-settings-group-title">{t("settings.groupSandbox")}</div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.layoutLabel")}</span>
                  <span className="ks-settings-desc">{t("settings.layoutDesc")}</span>
                </div>
                <Select value={settings.layoutAlgo} onValueChange={handleLayoutChange}>
                  <SelectTrigger id="settings-layout-select" className="min-w-[190px]">
                    <SelectValue>{() => selectedLayoutLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {allLayoutOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.edgeIntensityLabel")}</span>
                  <span className="ks-settings-desc">{t("settings.edgeIntensityDesc")}</span>
                </div>
                <Select value={settings.edgeIntensity} onValueChange={handleEdgeIntensityChange}>
                  <SelectTrigger id="settings-edge-intensity-select" className="min-w-[190px]">
                    <SelectValue>{() => selectedEdgeLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {EDGE_INTENSITY_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {t(opt.labelKey)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.paddingLabel")}</span>
                  <span className="ks-settings-desc">{t("settings.paddingDesc")}</span>
                </div>
                <Select
                  value={settings.territoryPadding}
                  onValueChange={handleTerritoryPaddingChange}
                >
                  <SelectTrigger id="settings-territory-padding-select" className="min-w-[160px]">
                    <SelectValue>{() => selectedPaddingLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {TERRITORY_PADDING_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {t(opt.labelKey)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="ks-settings-group" id="settings-canvas-theme-group">
              <SettingsCanvasThemeIsland inline />
            </div>

            <div className="ks-settings-group" id="settings-mode-library-group">
              <SettingsModeLibraryIsland inline />
            </div>

            <div className="ks-settings-group" id="settings-app-update-group">
              <SettingsAppUpdateIsland inline />
            </div>
          </div>

          {/* Pane 2: External Agent Integrations (MCP - Recommended) */}
          <div
            className="ks-settings-pane"
            id="settings-mcp-pane"
            data-slot="tabs-content"
            data-settings-pane="mcp"
            hidden={activeTab !== "mcp"}
          >
            <SettingsMcpIsland inline />
          </div>

          {/* Pane 3: Built-in Model (BYOK) */}
          <div
            className="ks-settings-pane ks-settings-section"
            id="settings-byok-section"
            data-slot="tabs-content"
            data-settings-pane="byok"
            data-byok-config="global-default-plus-project-override"
            data-byok-storage="direct-config-toml-multi-model"
            hidden={activeTab !== "byok"}
          >
            <SettingsByokIsland inline />
          </div>

          {/* Pane 4: Bundled plugin registry */}
          <div
            className="ks-settings-pane ks-settings-section"
            id="settings-plugins-section"
            data-slot="tabs-content"
            data-settings-pane="plugins"
            data-plugin-manager="registry"
            hidden={activeTab !== "plugins"}
          >
            <SettingsPluginsIsland inline />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
