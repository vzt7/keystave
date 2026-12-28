import { useEffect, useMemo, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { localDateString } from "#lib/localDate";
import { effortStore } from "../../reasoningEffort.ts";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { defaultEnvVarForProvider, formatSecretStorageLabel } from "../settings/byokModel.ts";
import {
  backFromModels, createModelBrowser, emptyFilter, type ModelBrowser,
} from "../settings/byokModelBrowser.ts";
import { refreshByokModels, syncModelCatalog, testByokConnection } from "../settings/byokProbe.ts";
import {
  addByokModels, commitByokApiKey, commitByokApiKeyEnv, commitByokBaseUrl,
  copyGlobalByokToProjectForm, formatFriendlyProviderName, jumpToGlobalByokScope,
  refreshSavedByokModels, saveByokSettings, selectByokProjectPolicy, selectByokProviderPreset,
  selectByokScopeTab, setAgentPermissionLevel, setByokApiKey, setByokApiKeyEnv, setByokApiKeyMode,
  setByokBaseUrl, setByokSelection, toggleByokEnabled,
} from "../settings/byokSettings.ts";
import { byokSettingsStore } from "../settings/byokSettingsStore.ts";
import { AddModelsButton, ByokModelList, ByokSelect, ByokSwitch } from "./ByokModelList.tsx";
import { useHudStore } from "./useHudStore.ts";

export interface SettingsByokIslandProps {
  inline?: boolean;
  container?: HTMLElement | null;
}

export function SettingsByokIsland({ inline = false, container }: SettingsByokIslandProps) {
  useHudStore(s => s.lang);
  const pane = <ByokPane />;
  if (inline) return pane;
  const target = container ?? (typeof document !== "undefined" && document.getElementById("settings-byok-section"));
  return target ? createPortal(pane, target) : null;
}

function ConnectionFields() {
  const state = useStore(byokSettingsStore);
  const env = state.apiKeyMode === "env";
  const saved = state.scopeTab === "global" ? state.globalConfig : state.projectConfig;
  const storage = formatSecretStorageLabel(state.secretStorage, state.apiKeyMode, state.apiKeyEnv, state.lang);
  const matches = env && state.apiKeyEnv.trim() && state.apiKeyEnv.trim() === saved.api_key_env?.trim();
  return <div className="ks-byok-fields" id="byok-endpoint-editor-card">
    <div className="ks-byok-form-row">
      <span>{t("settings.byokProvider")}</span>
      <ByokSelect id="settings-byok-provider-select" label={t("settings.byokProvider")} value={state.provider}
        items={[["openai-compatible", formatFriendlyProviderName("openai-compatible")], ["openai", "OpenAI"]]}
        onChange={value => { if (value !== state.provider) selectByokProviderPreset(value); }} />
    </div>
    <div className="ks-byok-form-row">
      <label htmlFor="settings-byok-baseurl-input">{t("settings.byokBaseUrl")}</label>
      <input type="text" id="settings-byok-baseurl-input" className="ks-byok-input" autoComplete="off" spellCheck={false}
        placeholder="http://127.0.0.1:11434/v1" value={state.baseUrl}
        onChange={e => setByokBaseUrl(e.target.value)} onBlur={() => commitByokBaseUrl()} />
    </div>
    <div className="ks-byok-form-row">
      <label htmlFor={env ? "settings-byok-keyenv-input" : "settings-byok-apikey-input"}>{t("settings.byokApiKeyLabel")}</label>
      <div className="ks-byok-key-well">
        {env ? <input type="text" key="env" id="settings-byok-keyenv-input" className="ks-byok-key-well-input"
          placeholder={defaultEnvVarForProvider(state.provider)} autoComplete="off" spellCheck={false}
          value={state.apiKeyEnv} onChange={e => setByokApiKeyEnv(e.target.value)} onBlur={() => commitByokApiKeyEnv()} />
        : <input type="password" key="key" id="settings-byok-apikey-input" className="ks-byok-key-well-input"
          placeholder={state.apiKeyPlaceholder} autoComplete="off" value={state.apiKey}
          onChange={e => setByokApiKey(e.target.value)} onBlur={() => { if (state.apiKey.trim()) commitByokApiKey(); }} />}
        <ByokSelect quiet id="byok-key-mode-switch" label={t("settings.byokKeySource")} value={state.apiKeyMode}
          items={[["key", t("settings.byokKeyModeDirect")], ["env", t("settings.byokKeyModeEnv")]]}
          onChange={value => setByokApiKeyMode(value === "env" ? "env" : "key")} />
      </div>
    </div>
    {matches && <span className="ks-byok-env" data-ready={!!saved.api_key_available}>
      {t(saved.api_key_available ? "settings.byokEnvReady" : "settings.byokEnvMissing")}
    </span>}
    <div className="ks-byok-storage" data-error={storage.hasError} title={storage.tooltip}>
      <Icon name="shieldCheck" />
      <span id="byok-secret-storage-status" data-encrypted={storage.encrypted}
        data-storage-backend={storage.envOnly ? "env" : state.secretStorage?.backend ?? "local"}>{storage.text}</span>
    </div>
    {state.scopeTab === "project" && <button type="button" id="byok-copy-from-global-btn" className="ks-byok-action"
      onClick={copyGlobalByokToProjectForm}><Icon name="copy" />{t("settings.byokCopyFromGlobal")}</button>}
  </div>;
}

function ScopeBar() {
  const { scopeTab, projectPolicy, activeProjectLabel, enabled, globalConfig, saving } = useStore(byokSettingsStore);
  const global = scopeTab === "global";
  const inherited = !global && projectPolicy === "inherit";
  return <div className="ks-byok-line ks-byok-top">
    <div className="ks-byok-scope-switcher" role="tablist" aria-label={t("settings.byokScope")}>
      <span className="ks-byok-scope-slider" data-slot="tab-slider" aria-hidden="true" />
      <button type="button" role="tab" aria-selected={global} className={"ks-byok-scope-tab" + (global ? " active" : "")}
        data-byok-scope-tab="global" onClick={() => selectByokScopeTab("global")}>{t("settings.byokScopeGlobal")}</button>
      <button type="button" role="tab" aria-selected={!global} className={"ks-byok-scope-tab" + (!global ? " active" : "")}
        data-byok-scope-tab="project" title={activeProjectLabel} onClick={() => selectByokScopeTab("project")}>
        {t("settings.byokScopeProject")}
      </button>
    </div>
    <ByokSwitch label={t("settings.byokAssistant")} id="byok-enabled-toggle-btn" disabled={saving}
      checked={inherited ? !!globalConfig.enabled : enabled} onClick={() => void toggleByokEnabled()} />
  </div>;
}

function ModelOptions() {
  const permission = useStore(byokSettingsStore, s => s.agentPermission);
  const updating = useStore(byokSettingsStore, s => s.updatingCatalog);
  const catalogDate = useStore(effortStore, s => s.updatedAt);

  const choices: [string, string][] = [
    ["read_only", t("settings.agentPermReadOnly")],
    ["confirm_writes", t("settings.agentPermConfirmWrites")],
    ["confirm_risky", t("settings.agentPermConfirmRisky")],
    ["autonomous", t("settings.agentPermAutonomous")],
  ];
  return <div className="ks-byok-options">
    <div className="ks-byok-line" id="settings-agent-permission-group">
      <span>{t("settings.agentPermissionLabel")}</span>
      <ByokSelect quiet id="settings-agent-permission-select" label={t("settings.agentPermissionLabel")} value={permission}
        items={choices} onChange={value => void setAgentPermissionLevel(value, choices.find(([key]) => key === value)?.[1])} />
    </div>
    <div className="ks-byok-line" id="settings-model-catalog">
      <span title={t("settings.catalogSource")}>{t("settings.catalog")}</span>
      <div className="ks-byok-line">
        {catalogDate > 0 && <time dateTime={new Date(catalogDate * 1000).toISOString()}>
          {localDateString(new Date(catalogDate * 1000))}
        </time>}
        <button type="button" className="ks-byok-action ks-byok-probe-btn" id="byok-update-catalog-btn"
          aria-label={t("settings.catalogUpdate")} disabled={updating} aria-busy={updating} onClick={() => void syncModelCatalog("manual")}>
          <Icon name="sync" />{t(updating ? "settings.catalogUpdating" : "settings.catalogRefresh")}
        </button>
      </div>
    </div>
  </div>;
}

function ModelHome({ browser }: { browser: ModelBrowser }) {
  const state = useStore(byokSettingsStore);
  const project = state.scopeTab === "project";
  const inherit = project && state.projectPolicy === "inherit";
  const cfg = state.globalConfig;
  return <>
    <ScopeBar />
    {inherit ? <div id="byok-project-inherited-card" className="ks-byok-inherit">
      <div className="ks-byok-line">
        <h3>{t("settings.byokInheritedCardTitle")}</h3>
        <button type="button" className="ks-byok-action" data-byok-proj-policy="custom"
          onClick={() => selectByokProjectPolicy("custom")}>{t("settings.byokPolicyCustom")}</button>
      </div>
      <div className="ks-byok-line">{t("settings.byokProvider")}<span>{formatFriendlyProviderName(cfg.provider)}</span></div>
      <div className="ks-byok-line">{t("settings.byokDefault")}<span title={cfg.model}>{cfg.enabled && cfg.model || t("settings.byokUnset")}</span></div>
    </div> : <>
      {project && <div className="ks-byok-line ks-byok-policy">
        <span title={state.activeProjectLabel}>{state.activeProjectLabel}</span>
        <button type="button" className="ks-byok-action" data-byok-proj-policy="inherit"
          onClick={() => selectByokProjectPolicy("inherit")}>{t("settings.byokPolicyInherit")}</button>
      </div>}
      <button type="button" className="ks-byok-connection" id="byok-edit-connection"
        onClick={() => browser.setState({ view: "connection", removed: null })}>
        <Icon name="server" />
        <span className="ks-byok-detail">{formatFriendlyProviderName(state.provider)}
          <span title={state.baseUrl}>{state.baseUrl || "http://127.0.0.1:11434/v1"}</span>
        </span>
        <span>{t(state.enabled ? "settings.byokEdit" : "settings.byokConnect")}</span><Icon name="chevronDown" />
      </button>
      <ByokModelList browser={browser} />
    </>}
    <ModelOptions />
  </>;
}

function TestButton() {
  const busy = useStore(byokSettingsStore, s => s.testingConnection);
  const active = useStore(byokSettingsStore, s => s.activeModel);
  return <button type="button" className="ks-byok-action ks-byok-probe-btn" id="byok-test-connection-btn"
    disabled={busy || !active} title={active || t("settings.byokChooseModel")} aria-busy={busy} onClick={() => void testByokConnection()}>
    <Icon name="plug" />{t("settings.byokTestBtn")}
  </button>;
}

function ByokPane() {
  const state = useStore(byokSettingsStore);
  const browser = useMemo(createModelBrowser, [state.formRevision]);
  const { view, pending, manual, removed, saved, adding } = useStore(browser);
  const inherit = state.scopeTab === "project" && state.projectPolicy === "inherit";
  const saveLabel = inherit ? "settings.byokApplyInheritBtn" :
    state.scopeTab === "global" ? "settings.byokSaveBtn" : "settings.byokSaveProjectBtn";
  const status = state.probeStatus;
  const id = manual.trim();
  const duplicate = pending.has(id) || state.models.includes(id);
  const context = view === "add" ? adding : saved;
  const back = () => backFromModels(browser);

  useEffect(() => {
    if (view === "add" && !byokSettingsStore.getState().fetchingModels) refreshSavedByokModels();
  }, [view]);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => browser.setState({ removed: null }), 5000);
    return () => clearTimeout(timer);
  }, [removed, browser]);

  function commit(ids: string[]) {
    addByokModels(ids);
    browser.setState({ view: "home", pending: new Set(), saved: emptyFilter, manual: "" });
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (isImeKey(e.nativeEvent) || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
    const search = e.currentTarget.querySelector<HTMLInputElement>("#byok-model-search");
    if (search && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      e.stopPropagation();
      search.focus();
      search.select();
    } else if (e.key === "Escape") {
      if (search && (context.query || context.adjustable || context.family || context.hideAdded)) {
        browser.setState(view === "add" ? { adding: emptyFilter } : { saved: emptyFilter });
        search.focus();
      } else if (view !== "home") back();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
  }
  const title = view === "all" ? "settings.byokAll" : view === "connection" ? "settings.byokEdit" :
    view === "add" ? "settings.byokAdd" : "settings.byokManual";
  return <div className="ks-byok-pane" onKeyDown={keyDown}>
    <div className="ks-byok-body" key={view} data-view={view}>
      {view !== "home" && <div className="ks-byok-line ks-byok-heading">
        <button type="button" className="ks-byok-action" onClick={back} aria-label={t("settings.byokBack")}><Icon name="arrowLeft" /></button>
        <h3>{t(title)}</h3>
        {view === "all" && <AddModelsButton browser={browser} />}
        {view === "add" && <button type="button" className="ks-byok-action ks-byok-probe-btn" id="byok-fetch-models-btn"
          aria-busy={state.fetchingModels} disabled={state.fetchingModels} onClick={() => void refreshByokModels({ explicit: true })}>
          <Icon name="sync" />{t("settings.byokFetchModelsBtn")}
        </button>}
      </div>}
      {view === "home" && <ModelHome browser={browser} />}
      {view === "connection" && <ConnectionFields />}
      {(view === "all" || view === "add") && <ByokModelList browser={browser} />}
      {view === "manual" && <div className="ks-byok-fields">
        <input id="settings-byok-model-input" type="text" className="ks-byok-input" autoComplete="off" spellCheck={false}
          aria-label={t("settings.byokManualId")} placeholder={t("settings.byokManualId")} value={manual}
          onChange={e => browser.setState({ manual: e.target.value })}
          onKeyDown={e => { if (!isImeKey(e.nativeEvent) && e.key === "Enter" && id && !duplicate) commit([id, ...pending]); }} />
        {duplicate && <div role="alert">{t("settings.byokDuplicate")}</div>}
      </div>}
    </div>
    <span id="byok-probe-status" className="ks-byok-probe-status" role="status" aria-live="polite"
      data-state={status.state} title={status.text}
      hidden={!status.text || (status.discovery && status.state === "ok") || (state.fetchingModels && status.state === "pending")}>
      {status.text}
    </span>
    <div className="ks-byok-foot">
      {removed ? <div className="ks-byok-line">{t("settings.byokRemoved")}
        <button type="button" className="ks-byok-action" onClick={() => {
          setByokSelection(removed.models, removed.activeModel);
          browser.setState({ removed: null });
        }}>{t("settings.byokUndo")}</button>
      </div> : view === "home" && inherit ?
        <button type="button" className="ks-byok-action" onClick={jumpToGlobalByokScope}>{t("settings.byokJumpGlobalBtn")}</button>
      : view === "home" || view === "connection" ? <TestButton />
      : view === "all" ? <span className="ks-byok-current" title={state.activeModel}>{t("settings.byokDefault")} {state.activeModel}</span>
      : view === "add" ? <button type="button" id="byok-manual" className="ks-byok-action"
          onClick={() => browser.setState({ view: "manual", manual: /\s/.test(adding.query.trim()) ? "" : adding.query.trim() })}>
          <Icon name="plus" />{t("settings.byokManual")}
        </button>
      : <button type="button" className="ks-byok-action" onClick={back}>{t("settings.byokCancel")}</button>}
      <div className="ks-byok-foot-actions">
        {view === "home" ? <button type="button" id="settings-byok-save-btn" className="ks-modal-submit-btn ks-byok-save-btn"
          disabled={state.saving || (inherit && !state.projectOverrideEnabled)} aria-busy={state.saving} onClick={() => void saveByokSettings()}>
          <span id="settings-byok-save-label" className="ks-byok-save-label">{t(saveLabel)}</span>
          <Icon name="sync" className="ks-byok-save-icon" />
        </button> : view === "add" ?
          <button type="button" id="byok-confirm-selection" className="ks-modal-submit-btn" disabled={!pending.size}
            onClick={() => commit([...pending])}>{pending.size ? tf("settings.byokAddBatch", { n: pending.size }) : t("settings.byokAddSelected")}</button>
        : view === "manual" ?
          <button type="button" id="byok-confirm-manual" className="ks-modal-submit-btn" disabled={!id || duplicate}
            onClick={() => commit([id, ...pending])}>{t("settings.byokAddModelBtn")}</button>
        : <button type="button" className="ks-modal-submit-btn" id="byok-done" onClick={back}>{t("settings.byokDone")}</button>}
      </div>
    </div>
  </div>;
}
