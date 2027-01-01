import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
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
import { shouldShowRibbonUpdateDot } from "../settings/appUpdateModel.ts";
import { appUpdateStore } from "../settings/appUpdater.ts";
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
import { byokSettingsStore, unsavedByokScope } from "../settings/byokSettingsStore.ts";
import { pluginsSettingsStore } from "../settings/pluginManager.ts";
import {
  closeSettingsModal,
  requestSettingsExit,
  resolveSettingsExit,
  setActiveSettingsTab,
} from "../settings/settingsModal.ts";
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
  { id: "about", labelKey: "settings.tabAbout" },
];

function TabIcon({ id }: { id: SettingsModalTabId }) {
  if (id === "workspace") {
    return (
      <svg
        className="ks-svg-icon"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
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
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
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
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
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
  if (id === "plugins") {
    return (
      <svg
        className="ks-svg-icon mgc-icon"
        data-mgc="mgc_sparkles_line"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3Z" />
      </svg>
    );
  }
  return (
    <svg
      className="ks-svg-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

function UnsavedModelsDialog() {
  const exit = useStore(byokSettingsStore, (s) => s.pendingExit);
  const saving = useStore(byokSettingsStore, (s) => s.saving);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={!!exit} onOpenChange={(open) => { if (!open) void resolveSettingsExit("cancel"); }}>
      <DialogContent id="byok-unsaved-dialog" initialFocus={cancel} showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("settings.byokExitTitle")}</DialogTitle>
          <DialogDescription>{exit && t(`settings.byokExit.${exit.scope}`)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button id="byok-discard-btn" className="sm:mr-auto" variant="destructive" disabled={saving}
            onClick={() => void resolveSettingsExit("discard")}>
            {t("confirm.discardChanges")}
          </Button>
          <Button id="byok-keep-editing-btn" ref={cancel} variant="outline" disabled={saving}
            onClick={() => void resolveSettingsExit("cancel")}>
            {t("confirm.keepEditing")}
          </Button>
          <Button id="byok-exit-primary-btn" disabled={saving}
            onClick={() => void resolveSettingsExit(exit?.canSave ? "save" : "review")}>
            {t(saving ? "capture.saving" : exit?.canSave ? "settings.byokExitSave" : "settings.byokExitReview")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SettingsDialog() {
  const hudLang = useHudStore((s) => s.lang);
  const settings = useStore(dialogStore, (s) => s.settings);
  const appZoom = useStore(appZoomStore, (s) => s.factor);
  const actionConfirmOpen = useStore(dialogStore, (s) => s.actionConfirm.isOpen);
  const byokScopeTab = useStore(byokSettingsStore, (s) => s.scopeTab);
  const unsavedScope = useStore(byokSettingsStore, unsavedByokScope);
  const updatePhase = useStore(appUpdateStore, (s) => s.state.phase);
  const showUpdateStatus = shouldShowRibbonUpdateDot(updatePhase);
  // Subscribe to plugin registry updates so plugin `canvas.layout` algorithms refresh automatically.
  useStore(pluginsSettingsStore, (s) => s.revision);

  const lang = hudLang ?? wb.currentLang;
  const activeTab = settings.activeTab;
  const activeTabMeta = SETTINGS_TABS.find((tab) => tab.id === activeTab) ?? SETTINGS_TABS[0]!;
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [activeTab]);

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

  const handleOpenOnboarding = () => requestSettingsExit(() => {
    closeSettingsModal();
    hooks.openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  return (
    <Dialog
      open={settings.open}
      onOpenChange={(open) => {
        if (!open && !actionConfirmOpen) {
          requestSettingsExit();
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
        className="ks-settings-card flex max-w-none flex-col p-0 gap-0 shadow-[0_36px_84px_rgba(0,0,0,0.88),0_12px_32px_rgba(0,0,0,0.65)] sm:max-w-none"
      >
        <div className="ks-settings-shell">
          <aside className="ks-settings-rail">
            <div className="ks-settings-rail-head" data-slot="dialog-header">
              <DialogTitle className="ks-settings-rail-title">{t("settings.modalTitle")}</DialogTitle>
              <DialogDescription className="ks-sr-only">
                {t("settings.modalSubtitle")}
              </DialogDescription>
            </div>

            {/* Unified Left-Rail 5-Tab Segmented Navigation (通用 -> MCP -> 模型 -> 插件 -> 关于) */}
            <nav
              className="ks-settings-nav"
              data-slot="tabs-list"
              role="tablist"
              aria-orientation="vertical"
              aria-label="Settings Categories"
            >
              <div className="ks-settings-nav-list">
                <span className="ks-settings-nav-indicator" data-slot="tab-slider" aria-hidden="true" />
                {SETTINGS_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.id ? "true" : "false"}
                    className={`ks-settings-nav-btn${activeTab === tab.id ? " active" : ""}`}
                    data-slot="tabs-trigger"
                    data-settings-tab={tab.id}
                    aria-describedby={tab.id === "about" && showUpdateStatus ? "settings-update-status-text" : undefined}
                    onClick={() => setActiveSettingsTab(tab.id)}
                  >
                    <TabIcon id={tab.id} />
                    <span>{t(tab.labelKey)}</span>
                    {tab.id === "about" && showUpdateStatus ? (
                      <Icon
                        name={updatePhase === "installed" ? "check" : "sync"}
                        id="settings-about-update"
                        className="ks-settings-nav-update"
                        data-update-state={updatePhase}
                      />
                    ) : null}
                  </button>
                ))}
              </div>
            </nav>
          </aside>

          <div className="ks-settings-main">
            <div className="ks-settings-header">
              <h2 className="ks-settings-pane-title">{t(activeTabMeta.labelKey)}</h2>
              {activeTab === "byok" && unsavedScope && (
                <span className="ks-status-chip mr-auto" role="status" data-tone="warning" id="byok-unsaved">
                  {t(unsavedScope === byokScopeTab ? "settings.byokUnsaved" : `settings.byokUnsaved.${unsavedScope}`)}
                </span>
              )}
              <button
                type="button"
                className="ks-modal-close-btn"
                id="close-settings-modal-btn"
                title="Close (Esc)"
                aria-label="Close"
                onClick={() => requestSettingsExit()}
              >
                <Icon name="close" className="size-3.5" />
              </button>
            </div>

            <div className="ks-settings-body" ref={bodyRef}>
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
                </div>
                <Select value={lang} onValueChange={handleLanguageChange}>
                  <SelectTrigger
                    id="lang-select"
                    title={t("settings.langLabel")}
                    className="w-[216px] shrink-0"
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
                  <div className="ks-settings-title-line">
                    <span className="ks-settings-title">{t("settings.appZoomLabel")}</span>
                    <span className="ks-settings-kbd-hint">⌘+ / ⌘- / ⌘0</span>
                  </div>
                </div>
                <div className="ks-app-zoom-control" id="settings-app-zoom-control">
                  <button
                    type="button"
                    className="ks-app-zoom-reset-btn"
                    id="settings-app-zoom-reset-btn"
                    title={t("settings.appZoomResetTip")}
                    disabled={isDefaultAppZoom}
                    onClick={() => resetAppZoom({ notifyToast: true })}
                  >
                    <span>{t("settings.appZoomResetBtn")}</span>
                  </button>
                  <div className="ks-app-zoom-stepper">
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
                        width="12"
                        height="12"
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
                        className="flex-1"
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
                        width="12"
                        height="12"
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
                  </div>
                </div>
              </div>
            </div>

            <div className="ks-settings-group">
              <div className="ks-settings-group-title">{t("settings.groupSandbox")}</div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.layoutLabel")}</span>
                </div>
                <Select value={settings.layoutAlgo} onValueChange={handleLayoutChange}>
                  <SelectTrigger id="settings-layout-select" className="w-[216px] shrink-0">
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
                </div>
                <Select value={settings.edgeIntensity} onValueChange={handleEdgeIntensityChange}>
                  <SelectTrigger id="settings-edge-intensity-select" className="w-[216px] shrink-0">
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
                </div>
                <Select
                  value={settings.territoryPadding}
                  onValueChange={handleTerritoryPaddingChange}
                >
                  <SelectTrigger id="settings-territory-padding-select" className="w-[216px] shrink-0">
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
            {activeTab === "byok" && <SettingsByokIsland inline />}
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

          {/* Pane 5: About Keystave, signed updates & local storage posture */}
          <div
            className="ks-settings-pane"
            id="settings-about-pane"
            data-slot="tabs-content"
            data-settings-pane="about"
            hidden={activeTab !== "about"}
          >
            <div className="ks-about-hero">
              <Icon name="brandWordmark" className="ks-about-wordmark" />
              <span className="ks-about-tagline">{t("settings.aboutTagline")}</span>
            </div>

            <div className="ks-settings-group" id="settings-app-update-group">
              <SettingsAppUpdateIsland inline />
            </div>

            <div className="ks-settings-group" id="settings-about-meta-group">
              <div className="ks-settings-group-title">{t("settings.aboutWorkspaceGroup")}</div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.onboardingLabel")}</span>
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
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.aboutConfigPathLabel")}</span>
                </div>
                <code className="ks-about-meta-val">~/.keystave/config.toml</code>
              </div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.aboutSecretsPathLabel")}</span>
                </div>
                <code className="ks-about-meta-val" title={t("settings.aboutSecretsPathTip")}>
                  ~/.keystave/secrets.enc
                </code>
              </div>
              <div className="ks-settings-row">
                <div className="ks-settings-label-col">
                  <span className="ks-settings-title">{t("settings.aboutDataModelLabel")}</span>
                </div>
                <span className="ks-about-meta-val">{t("settings.aboutDataModelValue")}</span>
              </div>
            </div>
          </div>
            </div>
          </div>
        </div>
        <UnsavedModelsDialog />
      </DialogContent>
    </Dialog>
  );
}
