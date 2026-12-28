import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/ui/select";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { hudPortalContainer } from "#lib/portal";
import { t } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import {
  defaultEnvVarForProvider,
  formatContextWindow,
  formatSecretStorageLabel,
} from "../settings/byokModel.ts";
import {
  BYOK_COMBOBOX_PORTAL_ID,
  closeByokModelCombobox,
  openByokModelCombobox,
  resolveByokComboboxData,
} from "../settings/byokModelCombobox.ts";
import { effortStore } from "../../reasoningEffort.ts";
import { refreshByokModels, syncModelCatalog, testByokConnection } from "../settings/byokProbe.ts";
import {
  addByokModel,
  commitByokApiKey,
  commitByokApiKeyEnv,
  commitByokBaseUrl,
  copyGlobalByokToProjectForm,
  formatFriendlyProviderName,
  jumpToGlobalByokScope,
  removeByokModel,
  saveByokSettings,
  selectByokActiveModel,
  selectByokProjectPolicy,
  selectByokProviderPreset,
  selectByokScopeTab,
  setAgentPermissionLevel,
  setByokApiKey,
  setByokApiKeyEnv,
  setByokApiKeyMode,
  setByokBaseUrl,
  setByokModelInput,
  toggleByokEnabled,
} from "../settings/byokSettings.ts";
import { byokSettingsStore } from "../settings/byokSettingsStore.ts";
import { glideMenuHoverPillToItem, snapMenuHoverPillToItem } from "#lib/menuHoverPill";
import { useHudStore } from "./useHudStore.ts";

const AGENT_PERMISSION_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: "read_only", labelKey: "settings.agentPermReadOnly" },
  { value: "confirm_writes", labelKey: "settings.agentPermConfirmWrites" },
  { value: "confirm_risky", labelKey: "settings.agentPermConfirmRisky" },
  { value: "autonomous", labelKey: "settings.agentPermAutonomous" },
];

export interface SettingsByokIslandProps {
  inline?: boolean;
  container?: HTMLElement | null;
}

export function SettingsByokIsland({ inline = false, container }: SettingsByokIslandProps) {
  const hudLang = useHudStore((s) => s.lang);
  const state = useStore(byokSettingsStore);
  const lang = hudLang ?? state.lang;
  const zh = lang === "zh";

  const comboboxAnchorRef = useRef<HTMLDivElement | null>(null);
  const catalogDate = useStore(effortStore, state => state.updatedAt);
  const modelInputRef = useRef<HTMLInputElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const policySwitchRef = useRef<HTMLDivElement | null>(null);
  const keyModeSwitchRef = useRef<HTMLDivElement | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [portalStyle, setPortalStyle] = useState<{
    top: number;
    left: number;
    width: number;
  }>({ top: 0, left: 0, width: 260 });

  const comboboxData = state.comboboxOpen
    ? resolveByokComboboxData({
        provider: state.provider,
        baseUrl: state.baseUrl,
        scopeTab: state.scopeTab,
        projectPolicy: state.projectPolicy,
        addedModels: state.models,
        query: state.comboboxQuery,
        lang,
      })
    : null;

  const itemCount = comboboxData?.items.length ?? 0;
  const effectiveHighlighted =
    highlightedIndex >= itemCount ? itemCount - 1 : highlightedIndex;

  // Position the fixed model combobox dropdown next to its input anchor.
  useLayoutEffect(() => {
    if (!state.comboboxOpen) return;
    const updatePosition = () => {
      const anchor = comboboxAnchorRef.current ?? modelInputRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = Math.max(Math.round(rect.width), 260);
      const portalEl = portalRef.current;
      const spaceBelow = window.innerHeight - rect.bottom;
      const height = Math.min(320, portalEl?.scrollHeight || 240);
      const top =
        spaceBelow < height + 12 && rect.top > height + 12
          ? Math.round(rect.top - height - 5)
          : Math.round(rect.bottom + 5);
      const left = Math.max(8, Math.min(window.innerWidth - width - 12, Math.round(rect.left)));
      setPortalStyle({ top, left, width });
    };
    updatePosition();
  }, [state.comboboxOpen, state.comboboxQuery, state.catalogRev, state.models.length, state.provider, state.baseUrl]);

  // Close the combobox on window resize or outer pane scroll (not scrolls inside the list itself).
  useEffect(() => {
    if (!state.comboboxOpen) return;
    const onResize = () => closeByokModelCombobox();
    const onScroll = (ev: Event) => {
      if (portalRef.current && portalRef.current.contains(ev.target as Node)) return;
      closeByokModelCombobox();
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [state.comboboxOpen]);

  // Snap the hover pill to the active/first option when the combobox opens.
  useLayoutEffect(() => {
    if (!state.comboboxOpen || !portalRef.current) return;
    const anchor =
      portalRef.current.querySelector<HTMLElement>(".ks-cs-option.selected") ??
      portalRef.current.querySelector<HTMLElement>(".ks-cs-option");
    snapMenuHoverPillToItem(portalRef.current, anchor);
  }, [state.comboboxOpen]);

  // Keep keyboard- or pointer-highlighted option scrolled into view and glide the hover pill onto it.
  useEffect(() => {
    if (!state.comboboxOpen || !portalRef.current) return;
    if (effectiveHighlighted < 0) {
      glideMenuHoverPillToItem(portalRef.current, null);
      return;
    }
    const item = portalRef.current.querySelector<HTMLElement>(
      `#byok-model-option-${effectiveHighlighted}`,
    );
    item?.scrollIntoView?.({ block: "nearest" });
    glideMenuHoverPillToItem(portalRef.current, item);
  }, [state.comboboxOpen, effectiveHighlighted]);

  const targetEl = inline
    ? null
    : (container ??
      (typeof document !== "undefined" ? document.getElementById("settings-byok-section") : null));
  if (!inline && !targetEl) return null;

  const isGlobalTab = state.scopeTab === "global";
  const isProj = state.projectOverrideEnabled;
  const isByokConfigured = state.byokReady;
  const showInheritCard = !isGlobalTab && state.projectPolicy === "inherit";
  const showEditorCard = isGlobalTab || state.projectPolicy === "custom";

  useSlidingTabIndicator(
    policySwitchRef,
    {
      isVisible: !isGlobalTab,
      activeSelector: ".ks-byok-policy-btn.active",
      axis: "both",
    },
    [state.projectPolicy, isGlobalTab, lang],
  );

  useSlidingTabIndicator(
    keyModeSwitchRef,
    {
      isVisible: showEditorCard,
      activeSelector: ".ks-byok-key-mode-btn.active",
      axis: "both",
    },
    [state.apiKeyMode, showEditorCard, lang],
  );
  const eff = state.effectiveConfig;
  const globalCfg = state.globalConfig;
  const projCfg = state.projectConfig;

  const friendlyEffProvider = formatFriendlyProviderName(eff.provider, lang);
  const effRouteSummary = isByokConfigured
    ? `${friendlyEffProvider} / ${eff.model}`
    : zh
      ? "内置模型未开启"
      : "Built-in Model Off";
  const effUrlSummary = isByokConfigured
    ? eff.base_url
    : zh
      ? "配置 API Key 或本地 Ollama / LM Studio 后即可在对话中使用"
      : "Add an API key or local Ollama / LM Studio to chat directly";
  const effBadgeText = !isByokConfigured
    ? zh
      ? "未开启"
      : "Off"
    : isProj
      ? zh
        ? "当前项目专属"
        : "Project Custom"
      : zh
        ? "全局生效"
        : "Active";

  const hasStoredApiKey = Boolean(eff.api_key_set);
  const hasEnvApiKey = Boolean(!hasStoredApiKey && eff.api_key_env?.trim());
  const hasKey = hasStoredApiKey || state.apiKeyEnvPresent;
  const envStatusText = hasStoredApiKey
    ? zh
      ? "已填写密钥"
      : "Key Configured"
    : hasEnvApiKey
      ? zh
        ? `环境变量 $${eff.api_key_env}`
        : `Env $${eff.api_key_env}`
      : zh
        ? "未填写密钥"
        : "No Key Set";

  const gModelsCount = Array.isArray(globalCfg.models) ? globalCfg.models.length : 1;
  const globalTabSummary = `${formatFriendlyProviderName(globalCfg.provider, lang)} / ${globalCfg.model} (${gModelsCount})`;
  const projTabSummary = isProj
    ? `${formatFriendlyProviderName(projCfg.provider, lang)} / ${projCfg.model}`
    : `${formatFriendlyProviderName(globalCfg.provider, lang)} / ${globalCfg.model}`;

  const editorScopeTitle = isGlobalTab
    ? zh
      ? "服务商与模型参数（对所有项目默认生效）"
      : "Provider & Model Settings (Default for all projects)"
    : zh
      ? `当前项目专属设置（仅对 ${state.activeProjectLabel} 生效）`
      : `Custom Settings for Project (${state.activeProjectLabel})`;

  const footerKeyMode = showInheritCard
    ? !globalCfg.api_key_set && globalCfg.api_key_env?.trim()
      ? "env"
      : "key"
    : state.apiKeyMode;
  const footerKeyEnv = showInheritCard ? (globalCfg.api_key_env || "") : state.apiKeyEnv;
  const storageLabel = formatSecretStorageLabel(
    state.secretStorage,
    footerKeyMode,
    footerKeyEnv,
    lang,
  );
  const secretStoreFile = state.secretStorage?.store_file || "secrets.enc";
  const targetFileCode = isGlobalTab
    ? footerKeyMode === "env"
      ? "~/.keystave/config.toml"
      : `~/.keystave/${secretStoreFile}`
    : `${state.activeProjectLabel}/.keystave/config.toml`;

  const saveLabelText = isGlobalTab
    ? t("settings.byokSaveBtn")
    : state.projectPolicy === "custom"
      ? t("settings.byokSaveProjectBtn")
      : t("settings.byokApplyInheritBtn");

  const pendingRevert = isProj && state.projectPolicy === "inherit";
  const inheritNoteText = pendingRevert
    ? zh
      ? "当前项目原本使用了独立设置。点击下方「恢复使用全局默认」即可立即恢复为全局默认模型。"
      : `This project currently uses custom settings. Click "${t("settings.byokApplyInheritBtn")}" below to switch back to the global default.`
    : zh
      ? "当前项目直接沿用全局默认设置。如需为这个项目单独指定其他服务商或模型，请点击上方「为此项目单独设置」。"
      : "This project uses your Global Default model settings. To set a different model just for this project, select 'Custom for This Project' above.";

  const inheritModelsText =
    Array.isArray(globalCfg.models) && globalCfg.models.length > 0
      ? globalCfg.models.join(", ")
      : globalCfg.model;

  const inheritEnvText = globalCfg.api_key_set
    ? zh
      ? "已配置密钥"
      : "API Key Set"
    : globalCfg.api_key_env?.trim()
      ? zh
        ? `环境变量 $${globalCfg.api_key_env.trim()}${globalCfg.api_key_available ? "（已生效）" : "（未设置）"}`
        : `Env $${globalCfg.api_key_env.trim()} (${globalCfg.api_key_available ? "set" : "unset"})`
      : zh
        ? "未填写（本地免密服务可留空）"
        : "Empty (Local / Keyless)";

  const activeScopeCfg = isGlobalTab ? globalCfg : projCfg;
  const envMatchesSaved =
    state.apiKeyMode === "env" &&
    Boolean(state.apiKeyEnv.trim()) &&
    state.apiKeyEnv.trim() === (activeScopeCfg.api_key_env || "").trim();

  const masterToggleEnabled = showInheritCard ? Boolean(globalCfg.enabled) : state.enabled;
  const displayModels = state.models.length > 0 ? state.models : state.activeModel ? [state.activeModel] : [];
  const activeModel = displayModels.includes(state.activeModel)
    ? state.activeModel
    : displayModels[0];

  const comboboxPortalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;

  const pickComboboxOption = (modelId: string) => {
    const cleaned = modelId.trim();
    if (!cleaned) return;
    setHighlightedIndex(-1);
    addByokModel(cleaned);
  };

  const content = (
    <>
      {/* 1. Quiet Status & Master Switch Strip */}
      <div className="ks-byok-effective-strip">
        <div className="ks-byok-eff-left">
          <div className="ks-byok-eff-route">
            <span
              id="byok-effective-route-summary"
              title={isByokConfigured ? eff.base_url : undefined}
            >
              {effRouteSummary}
            </span>
            <span
              className={isByokConfigured ? "ks-sr-only" : "ks-byok-eff-url"}
              id="byok-effective-url-summary"
            >
              {effUrlSummary}
            </span>
          </div>
        </div>
        <div className="ks-byok-eff-right">
          <span
            className={`ks-byok-scope-badge${!isByokConfigured ? " is-unconfigured is-disabled" : ""}${isByokConfigured && isProj ? " is-project" : ""}`}
            id="settings-byok-effective-badge"
            hidden={!isByokConfigured}
          >
            {effBadgeText}
          </span>
          <span
            className={`ks-sr-only${isByokConfigured && hasKey ? " is-ready" : ""}`}
            id="settings-byok-env-status"
          >
            {envStatusText}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={masterToggleEnabled ? "true" : "false"}
            className={`ks-byok-enable-toggle-btn${masterToggleEnabled ? " active is-enabled" : ""}`}
            id="byok-enabled-toggle-btn"
            onClick={() => void toggleByokEnabled()}
          >
            <span
              id="byok-enabled-toggle-label"
              data-i18n={masterToggleEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff"}
            >
              {t(masterToggleEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff")}
            </span>
            <span className="ks-byok-switch-track" aria-hidden="true">
              <span className="ks-byok-switch-thumb" />
            </span>
          </button>
        </div>
      </div>

      {/* 2. Connection Group (Scope Switcher + Policy / Snapshot / Form Rows) */}
      <div className="ks-settings-group ks-byok-connection-group">
        <div className="ks-settings-group-bar ks-byok-conn-head">
          <div className="ks-settings-group-title">{t("settings.byokConnectionGroup")}</div>
          <div
            className="ks-byok-scope-switcher"
            role="tablist"
            aria-label="BYOK Configuration Scope"
          >
            <span className="ks-byok-scope-slider" data-slot="tab-slider" aria-hidden="true" />
            <button
              type="button"
              className={`ks-byok-scope-tab${isGlobalTab ? " active" : ""}`}
              data-byok-scope-tab="global"
              onClick={() => selectByokScopeTab("global")}
            >
              <span className="ks-byok-scope-tab-title">
                <span>{t("settings.byokScopeGlobal")}</span>
              </span>
              <span className="ks-sr-only" id="byok-scope-global-summary">
                {globalTabSummary}
              </span>
            </button>

            <button
              type="button"
              className={`ks-byok-scope-tab${!isGlobalTab ? " active" : ""}`}
              data-byok-scope-tab="project"
              title={state.activeProjectLabel}
              onClick={() => selectByokScopeTab("project")}
            >
              <span className="ks-byok-scope-tab-title">
                <span>{t("settings.byokScopeProject")}</span>
                {isProj ? <i className="ks-byok-scope-custom-dot" aria-hidden="true" /> : null}
                <code id="byok-scope-project-id" className="ks-sr-only">
                  {state.activeProjectLabel}
                </code>
              </span>
              <span className="ks-sr-only" id="byok-scope-project-tag">
                {isProj ? (zh ? "独立设置" : "Custom") : zh ? "使用全局" : "Global"}
              </span>
              <span className="ks-sr-only" id="byok-scope-project-summary">
                {projTabSummary}
              </span>
            </button>
          </div>
        </div>

        {/* Project Routing Policy Row (Shown only when Scope == Project) */}
        <div
          className="ks-settings-row ks-byok-project-policy-bar"
          id="byok-project-policy-bar"
          style={{ display: isGlobalTab ? "none" : "flex" }}
        >
          <div className="ks-settings-label-col">
            <div className="ks-settings-title-line">
              <span className="ks-settings-title">{t("settings.byokPolicyRowLabel")}</span>
              <code className="ks-byok-project-badge">{state.activeProjectLabel}</code>
            </div>
          </div>
          <div
            ref={policySwitchRef}
            className="ks-byok-policy-switch"
            role="tablist"
            aria-label={t("settings.byokPolicyRowLabel")}
          >
            <span className="ks-tab-slider ks-byok-policy-slider" data-slot="tab-slider" aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={state.projectPolicy === "inherit" ? "true" : "false"}
              className={`ks-byok-policy-btn${state.projectPolicy === "inherit" ? " active" : ""}`}
              data-byok-proj-policy="inherit"
              onClick={() => selectByokProjectPolicy("inherit")}
            >
              <i className="ks-byok-policy-dot" />
              <span>{t("settings.byokPolicyInherit")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={state.projectPolicy === "custom" ? "true" : "false"}
              className={`ks-byok-policy-btn${state.projectPolicy === "custom" ? " active" : ""}`}
              data-byok-proj-policy="custom"
              onClick={() => selectByokProjectPolicy("custom")}
            >
              <i className="ks-byok-policy-dot" />
              <span>{t("settings.byokPolicyCustom")}</span>
            </button>
          </div>
        </div>

        {/* Read-Only Inherited Snapshot View */}
        <div
          className="ks-byok-inherited-card"
          id="byok-project-inherited-card"
          style={{ display: showInheritCard ? "flex" : "none" }}
        >
          <div className="ks-byok-inherited-head">
            <span className="ks-byok-inherited-title">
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
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
              <span>{t("settings.byokInheritedCardTitle")}</span>
            </span>
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn"
              id="byok-jump-global-btn"
              onClick={() => jumpToGlobalByokScope()}
            >
              <span>{t("settings.byokJumpGlobalBtn")}</span>
            </button>
          </div>
          <div className="ks-byok-inherited-grid">
            <div className="ks-byok-kv-cell">
              <span className="ks-byok-kv-label">{t("settings.byokProvider")}</span>
              <span className="ks-byok-kv-val" id="byok-inherit-val-provider">
                {formatFriendlyProviderName(globalCfg.provider, lang)}
              </span>
            </div>
            <div className="ks-byok-kv-cell">
              <span className="ks-byok-kv-label">{t("settings.byokModel")}</span>
              <span className="ks-byok-kv-val" id="byok-inherit-val-model">
                {inheritModelsText}
              </span>
            </div>
            <div className="ks-byok-kv-cell">
              <span className="ks-byok-kv-label">{t("settings.byokBaseUrl")}</span>
              <span className="ks-byok-kv-val" id="byok-inherit-val-url">
                {globalCfg.base_url}
              </span>
            </div>
            <div className="ks-byok-kv-cell">
              <span className="ks-byok-kv-label">{t("settings.byokApiKeyLabel")}</span>
              <span className="ks-byok-kv-val" id="byok-inherit-val-env">
                {inheritEnvText}
              </span>
            </div>
          </div>
          <div
            className={`ks-byok-inherited-note${pendingRevert ? " is-pending-revert" : ""}`}
            id="byok-inherited-status-note"
            hidden={!pendingRevert}
          >
            {inheritNoteText}
          </div>
        </div>

        {/* Row-Aligned Endpoint Editor */}
        <div
          className="ks-byok-card"
          id="byok-endpoint-editor-card"
          style={{ display: showEditorCard ? "flex" : "none" }}
        >
          <div className={`ks-byok-editor-head${isGlobalTab ? " is-compact" : ""}`}>
            <span
              className={isGlobalTab ? "ks-sr-only" : "ks-byok-editor-title"}
              id="byok-editor-scope-title"
            >
              {editorScopeTitle}
            </span>
            <button
              type="button"
              className="ks-btn ks-settings-ghost-btn"
              id="byok-copy-from-global-btn"
              style={{
                display: !isGlobalTab && state.projectPolicy === "custom" ? "inline-flex" : "none",
              }}
              onClick={() => copyGlobalByokToProjectForm()}
            >
              <span>{t("settings.byokCopyFromGlobal")}</span>
            </button>
          </div>

          {/* Hidden select kept synced for programmatic & test compatibility */}
          <select
            id="settings-byok-provider-select"
            className="ks-sr-only"
            tabIndex={-1}
            aria-hidden="true"
            value={state.provider}
            onChange={(ev) => selectByokProviderPreset(ev.target.value)}
          >
            <option value="openai-compatible">{t("settings.providerCompatTitle")}</option>
            <option value="openai">OpenAI</option>
          </select>

          {/* Row 1: Provider */}
          <div className="ks-settings-row ks-byok-form-row">
            <div className="ks-settings-label-col">
              <span className="ks-settings-title">{t("settings.byokProvider")}</span>
            </div>
            <div
              className="ks-byok-provider-cards"
              id="byok-provider-preset-cards"
              data-slot="segmented-control"
              role="tablist"
              aria-label="Provider Presets"
              data-active-provider-preset={state.provider}
            >
              <span className="ks-byok-provider-slider" data-slot="tab-slider" aria-hidden="true" />
              <button
                type="button"
                className={`ks-provider-preset-btn${state.provider === "openai-compatible" ? " active" : ""}`}
                role="tab"
                aria-selected={state.provider === "openai-compatible" ? "true" : "false"}
                data-provider-preset="openai-compatible"
                title={t("settings.providerCompatSub")}
                onClick={() => selectByokProviderPreset("openai-compatible")}
              >
                <span className="ks-provider-preset-name">{t("settings.providerCompatTitle")}</span>
              </button>
              <button
                type="button"
                className={`ks-provider-preset-btn${state.provider === "openai" ? " active" : ""}`}
                role="tab"
                aria-selected={state.provider === "openai" ? "true" : "false"}
                data-provider-preset="openai"
                title={t("settings.providerOpenaiSub")}
                onClick={() => selectByokProviderPreset("openai")}
              >
                <span className="ks-provider-preset-name">{t("settings.providerOpenaiTitle")}</span>
              </button>
            </div>
          </div>

          {/* Row 2: Base URL */}
          <div className="ks-settings-row ks-byok-form-row">
            <div className="ks-settings-label-col">
              <label htmlFor="settings-byok-baseurl-input" className="ks-settings-title">
                {t("settings.byokBaseUrl")}
              </label>
            </div>
            <div className="ks-byok-row-control">
              <input
                type="text"
                id="settings-byok-baseurl-input"
                className="ks-byok-input"
                placeholder="http://127.0.0.1:11434/v1"
                value={state.baseUrl}
                onChange={(ev) => setByokBaseUrl(ev.target.value)}
                onBlur={() => commitByokBaseUrl()}
              />
            </div>
          </div>

          {/* Row 3: API Key / Env Var */}
          <div className="ks-settings-row ks-byok-form-row">
            <div className="ks-settings-label-col">
              <label
                htmlFor={
                  state.apiKeyMode === "key"
                    ? "settings-byok-apikey-input"
                    : "settings-byok-keyenv-input"
                }
                className="ks-settings-title"
              >
                {t("settings.byokApiKeyLabel")}
              </label>
            </div>
            <div className="ks-byok-row-control">
              <div className="ks-byok-key-well">
                {state.apiKeyMode === "key" ? (
                  <>
                    <input
                      type="password"
                      id="settings-byok-apikey-input"
                      className="ks-byok-key-well-input"
                      placeholder={state.apiKeyPlaceholder}
                      autoComplete="off"
                      value={state.apiKey}
                      onChange={(ev) => setByokApiKey(ev.target.value)}
                      onBlur={() => {
                        if (state.apiKey.trim()) commitByokApiKey();
                      }}
                    />
                    <input type="hidden" id="settings-byok-keyenv-input" value="" />
                  </>
                ) : (
                  <input
                    type="text"
                    id="settings-byok-keyenv-input"
                    className="ks-byok-key-well-input"
                    placeholder={defaultEnvVarForProvider(state.provider)}
                    autoComplete="off"
                    spellCheck={false}
                    value={state.apiKeyEnv}
                    onChange={(ev) => setByokApiKeyEnv(ev.target.value)}
                    onBlur={() => commitByokApiKeyEnv()}
                  />
                )}
                <div
                  ref={keyModeSwitchRef}
                  className="ks-byok-key-mode-switch"
                  id="byok-key-mode-switch"
                  role="tablist"
                  aria-label={zh ? "密钥来源" : "API Key Source"}
                >
                  <span className="ks-tab-slider ks-byok-key-mode-slider" data-slot="tab-slider" aria-hidden="true" />
                  <button
                    type="button"
                    role="tab"
                    aria-selected={state.apiKeyMode === "key" ? "true" : "false"}
                    data-byok-key-mode="key"
                    className={`ks-byok-key-mode-btn${state.apiKeyMode === "key" ? " active" : ""}`}
                    onClick={() => setByokApiKeyMode("key")}
                  >
                    {t("settings.byokKeyModeDirect")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={state.apiKeyMode === "env" ? "true" : "false"}
                    data-byok-key-mode="env"
                    className={`ks-byok-key-mode-btn${state.apiKeyMode === "env" ? " active" : ""}`}
                    onClick={() => setByokApiKeyMode("env")}
                  >
                    {t("settings.byokKeyModeEnv")}
                  </button>
                </div>
              </div>
              {state.apiKeyMode === "env" && envMatchesSaved ? (
                <span
                  className={`ks-byok-field-sub ks-byok-env-hint${activeScopeCfg.api_key_available ? " is-ready" : ""}`}
                  id="byok-keyenv-status-hint"
                >
                  {activeScopeCfg.api_key_available
                    ? zh
                      ? `已检测到环境变量 $${activeScopeCfg.api_key_env}`
                      : `Detected $${activeScopeCfg.api_key_env} in host environment`
                    : zh
                      ? `当前进程未设置 $${activeScopeCfg.api_key_env}`
                      : `$${activeScopeCfg.api_key_env} is not set in host environment`}
                </span>
              ) : null}
            </div>
          </div>

          {/* Row 4: Models Block */}
          <div className="ks-byok-models-block">
            <div className="ks-byok-field-head">
              <div className="ks-byok-field-title-group">
                <span className="ks-settings-title">{t("settings.byokModel")}</span>
                <span
                  className="ks-byok-probe-status"
                  id="byok-probe-status"
                  data-state={state.probeStatus.state}
                  role="status"
                  aria-live="polite"
                  title={state.probeStatus.text}
                  hidden={state.probeStatus.state === "idle" && !state.probeStatus.text}
                >
                  {state.probeStatus.text}
                </span>
              </div>
              <button
                type="button"
                className="ks-btn ks-settings-ghost-btn ks-byok-probe-btn"
                id="byok-fetch-models-btn"
                disabled={state.fetchingModels}
                aria-busy={state.fetchingModels ? "true" : "false"}
                onClick={() => void refreshByokModels({ explicit: true })}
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
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                </svg>
                <span>{t("settings.byokFetchModelsBtn")}</span>
              </button>
            </div>
            <div className="ks-byok-models-chips" id="byok-models-chip-list">
              {displayModels.map((modelId) => {
                const isPrimary = modelId === activeModel;
                return (
                  <span
                    key={modelId}
                    className={`ks-ui-badge ks-ui-badge-${isPrimary ? "active" : "outline"} ks-ui-badge-${isPrimary ? "emerald" : "neutral"} ks-model-chip${isPrimary ? " active" : ""}`}
                    data-slot="badge"
                    data-variant={isPrimary ? "active" : "outline"}
                    data-tone={isPrimary ? "emerald" : "neutral"}
                    data-byok-model-chip={modelId}
                    title={modelId}
                    onClick={() => selectByokActiveModel(modelId)}
                  >
                    <i className="ks-ui-badge-dot" aria-hidden="true" />
                    <span>{modelId}</span>
                    {displayModels.length > 1 ? (
                      <button
                        type="button"
                        className="ks-model-chip-remove ks-chip-remove"
                        data-byok-model-remove={modelId}
                        aria-label="remove"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          removeByokModel(modelId);
                        }}
                      >
                        ×
                      </button>
                    ) : null}
                  </span>
                );
              })}
            </div>
            <div className="ks-byok-models-add-row">
              <div
                className="ks-byok-model-combobox"
                id="byok-model-combobox"
                ref={comboboxAnchorRef}
              >
                <input
                  ref={modelInputRef}
                  type="text"
                  id="settings-byok-model-input"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-controls={BYOK_COMBOBOX_PORTAL_ID}
                  aria-expanded={state.comboboxOpen ? "true" : "false"}
                  aria-activedescendant={
                    state.comboboxOpen && effectiveHighlighted >= 0
                      ? `byok-model-option-${effectiveHighlighted}`
                      : undefined
                  }
                  placeholder={
                    zh
                      ? "搜索或输入服务商返回的模型 ID"
                      : "Search or type a model ID returned by the provider"
                  }
                  value={state.modelInput}
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => {
                    setHighlightedIndex(-1);
                    openByokModelCombobox("");
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (!state.comboboxOpen) {
                      setHighlightedIndex(-1);
                      openByokModelCombobox("");
                    }
                  }}
                  onChange={(ev) => {
                    const nextVal = ev.target.value;
                    setByokModelInput(nextVal);
                    setHighlightedIndex(nextVal.trim() ? 0 : -1);
                    openByokModelCombobox(nextVal);
                  }}
                  onBlur={() => closeByokModelCombobox()}
                  onKeyDown={(ev) => {
                    if (isImeKey(ev.nativeEvent)) return;
                    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
                      ev.preventDefault();
                      if (!state.comboboxOpen) {
                        openByokModelCombobox("");
                        return;
                      }
                      const last = itemCount - 1;
                      if (last < 0) return;
                      const step = ev.key === "ArrowDown" ? 1 : -1;
                      setHighlightedIndex((prev) =>
                        prev < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, prev + step)),
                      );
                    } else if (ev.key === "Enter") {
                      ev.preventDefault();
                      const highlighted =
                        state.comboboxOpen && comboboxData && effectiveHighlighted >= 0
                          ? comboboxData.items[effectiveHighlighted]
                          : undefined;
                      pickComboboxOption(highlighted?.id ?? state.modelInput);
                    } else if (ev.key === "Escape" && state.comboboxOpen) {
                      ev.stopPropagation();
                      ev.preventDefault();
                      closeByokModelCombobox();
                    }
                  }}
                />
                <button
                  type="button"
                  className="ks-byok-model-combobox-toggle"
                  id="byok-model-combobox-toggle"
                  tabIndex={-1}
                  aria-label={zh ? "展开模型列表" : "Toggle model list"}
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    if (state.comboboxOpen) {
                      closeByokModelCombobox();
                    } else {
                      modelInputRef.current?.focus();
                      setHighlightedIndex(-1);
                      openByokModelCombobox("");
                    }
                  }}
                >
                  <svg
                    className="ks-cs-chevron"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="ks-byok-inline-add-btn"
                id="byok-add-model-btn"
                onClick={() => addByokModel(state.modelInput)}
              >
                <span>{t("settings.byokAddModelBtn")}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="ks-settings-row mb-3" id="settings-model-catalog">
        <div className="ks-settings-title-line flex-wrap">
          <span className="ks-settings-title">models.dev</span>
          {catalogDate > 0 && (
            <time className="text-xs text-muted-foreground" dateTime={new Date(catalogDate * 1000).toISOString()}>
              {new Date(catalogDate * 1000).toLocaleDateString(zh ? "zh-CN" : "en-US", { dateStyle: "medium" })}
            </time>
          )}
        </div>
        <button type="button" className="ks-btn ks-settings-ghost-btn ks-byok-probe-btn"
          id="byok-update-catalog-btn" disabled={state.updatingCatalog} aria-busy={state.updatingCatalog}
          onClick={() => void syncModelCatalog("manual")}>
          <Icon name="sync" className="size-3" />
          {t(state.updatingCatalog ? "settings.catalogUpdating" : "settings.catalogUpdate")}
        </button>
      </div>

      {/* 3. Agent Permissions */}
      <div className="ks-settings-group" id="settings-agent-permission-group">
        <div className="ks-settings-group-title">{t("settings.byokPermissionGroup")}</div>
        <div className="ks-settings-row">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.agentPermissionLabel")}</span>
          </div>
          <Select
            value={state.agentPermission}
            onValueChange={(val) => {
              if (!val) return;
              const opt = AGENT_PERMISSION_OPTIONS.find((o) => o.value === val);
              void setAgentPermissionLevel(val, opt ? t(opt.labelKey) : val);
            }}
          >
            <SelectTrigger id="settings-agent-permission-select" className="w-[216px] shrink-0">
              <SelectValue>
                {(() => {
                  const found = AGENT_PERMISSION_OPTIONS.find(
                    (o) => o.value === state.agentPermission,
                  );
                  return found ? t(found.labelKey) : state.agentPermission;
                })()}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {AGENT_PERMISSION_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* 4. Action Footer */}
      <div className="ks-byok-foot">
        <span
          className={`ks-byok-target-path${storageLabel.hasError ? " is-error" : storageLabel.encrypted ? " is-encrypted" : ""}`}
          title={storageLabel.tooltip}
        >
          <svg
            className="ks-svg-icon ks-byok-storage-icon"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          <span
            id="byok-secret-storage-status"
            data-encrypted={storageLabel.encrypted ? "true" : "false"}
            data-storage-backend={
              storageLabel.envOnly ? "env" : (state.secretStorage?.backend ?? "local")
            }
          >
            {storageLabel.text}
          </span>
          <code id="byok-target-file-code" className="ks-sr-only">
            {targetFileCode}
          </code>
        </span>
        <div className="ks-byok-foot-actions">
          <button
            type="button"
            className="ks-btn ks-settings-ghost-btn ks-byok-probe-btn"
            id="byok-test-connection-btn"
            hidden={!showEditorCard}
            disabled={state.testingConnection}
            aria-busy={state.testingConnection ? "true" : "false"}
            onClick={() => void testByokConnection()}
          >
            <svg
              className="ks-svg-icon"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 3v5" />
              <path d="M15 3v5" />
              <path d="M6 8h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z" />
              <path d="M12 18v3" />
            </svg>
            <span>{t("settings.byokTestBtn")}</span>
          </button>
          <button
            type="button"
            className="ks-modal-submit-btn ks-byok-save-btn"
            id="settings-byok-save-btn"
            disabled={state.saving}
            aria-busy={state.saving ? "true" : "false"}
            onClick={() => void saveByokSettings()}
          >
            <span id="settings-byok-save-label" className="ks-byok-save-label">
              {saveLabelText}
            </span>
            <Icon name="sync" className="ks-byok-save-icon" />
          </button>
        </div>
      </div>

      {/* Portal dropdown for BYOK model combobox */}
      {state.comboboxOpen && comboboxData && comboboxPortalTarget
        ? createPortal(
            <div
              ref={portalRef}
              id={BYOK_COMBOBOX_PORTAL_ID}
              className="ks-custom-select-portal ks-byok-model-portal open"
              role="listbox"
              data-has-hover-pill="true"
              style={{
                top: `${portalStyle.top}px`,
                left: `${portalStyle.left}px`,
                minWidth: `${portalStyle.width}px`,
                maxWidth: `${portalStyle.width}px`,
              }}
              onMouseDown={(ev) => ev.preventDefault()}
              onMouseLeave={() => {
                setHighlightedIndex(-1);
                if (portalRef.current) glideMenuHoverPillToItem(portalRef.current, null);
              }}
            >
              <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
              <div className="ks-byok-model-portal-head">{comboboxData.sourceLabel}</div>
              {comboboxData.items.length > 0 ? (
                comboboxData.items.map((option, index) => {
                  const isCustomFirst = comboboxData.hasCustomCandidate && index === 0;
                  const meta = [
                    option.name !== option.id ? option.name : "",
                    formatContextWindow(option.context),
                    option.reasoning ? (zh ? "推理" : "Reasoning") : "",
                  ]
                    .filter(Boolean)
                    .join(zh ? "，" : ", ");
                  return (
                    <button
                      key={`${isCustomFirst ? "custom:" : ""}${option.id}`}
                      type="button"
                      role="option"
                      id={`byok-model-option-${index}`}
                      aria-selected={index === effectiveHighlighted ? "true" : "false"}
                      className={`ks-cs-option ks-byok-model-option${isCustomFirst ? " is-custom" : ""}${option.added ? " selected" : ""}${index === effectiveHighlighted ? " is-hovered" : ""}`}
                      data-model-id={option.id}
                      title={option.id}
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        pickComboboxOption(option.id);
                      }}
                    >
                      <span className="ks-cs-option-label">
                        {isCustomFirst
                          ? zh
                            ? `添加自定义模型「${comboboxData.query}」`
                            : `Add custom model "${comboboxData.query}"`
                          : option.id}
                      </span>
                      {!isCustomFirst && meta ? (
                        <span className="ks-byok-model-option-meta">{meta}</span>
                      ) : null}
                      {!isCustomFirst ? (
                        <svg
                          className="ks-cs-option-check"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : null}
                    </button>
                  );
                })
              ) : (
                <div className="ks-byok-model-portal-empty">
                  {zh ? "没有匹配的模型，可直接输入模型 ID" : "No match; type any model id"}
                </div>
              )}
            </div>,
            comboboxPortalTarget,
          )
        : null}
    </>
  );

  return inline ? content : createPortal(content, targetEl!);
}
