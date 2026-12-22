// Settings: BYOK provider/model editor store actions, composer switcher, and runtime sync.
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import { agentStore, bumpAgentModelSwitcherRev, setAgentModelSwitcherOpen } from "../agent/agentStore.ts";
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { callIpcResult, type WorkbenchIpcPayloadMap } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ByokProjectPolicyId, ByokScopeViewId, RouterSectionSnapshot } from "../core/types.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import {
  byokDraftKey,
  defaultEnvVarForProvider,
  isByokReady,
  isLocalChatEndpoint,
  isValidByokEnvVarName,
  resolveByokApiKeyPlaceholder,
  type ByokApiKeyMode,
} from "./byokModel.ts";
import { closeByokModelCombobox } from "./byokModelCombobox.ts";
import { invalidateByokProbe, refreshByokModels } from "./byokProbe.ts";
import { byokSettingsStore, normalizePiProvider } from "./byokSettingsStore.ts";
import { resolveOnboardingPresetModels } from "../agent/firstRunOnboardingModel.ts";

export { normalizePiProvider } from "./byokSettingsStore.ts";

let lastSyncedProjectKeyForByok = "";
let lastByokFormSignature = "";
/** A save that finishes faster than this holds its spinner briefly so it never flickers. */
const MIN_SAVE_BUSY_MS = 380;
const LOCAL_DEFAULT_CHAT_MODEL = "qwen2.5:14b";

function fallbackChatModel(enabled: boolean | undefined, provider: string | undefined, baseUrl: string | undefined): string {
  return enabled && isLocalChatEndpoint(provider, baseUrl) ? LOCAL_DEFAULT_CHAT_MODEL : "";
}

function wait(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export function formatFriendlyProviderName(provRaw: string | undefined, lang = wb.currentLang): string {
  const prov = normalizePiProvider(provRaw);
  if (prov === "openai") return "OpenAI";
  return lang === "zh" ? "OpenAI 兼容服务" : "OpenAI-Compatible";
}

function defaultApiKeyPlaceholder(lang = wb.currentLang): string {
  return lang === "zh"
    ? "sk-...（本地免密可留空）"
    : "sk-... (optional for local)";
}

/** Keeps the provider segmented preset slider synced in store and standalone test fixtures. */
export function syncProviderPresetCardsHighlight(prov: PiProviderKind) {
  byokSettingsStore.setState({ provider: prov });
  const container = document.getElementById("byok-provider-preset-cards");
  if (!container) return;
  container.setAttribute("data-active-provider-preset", prov);
  container.querySelectorAll<HTMLElement>("[data-provider-preset]").forEach((btn) => {
    const isActive = btn.dataset.providerPreset === prov;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });
}

function syncModalScopeViewAttr(scope: ByokScopeViewId) {
  document.getElementById("ks-settings-modal")?.setAttribute("data-byok-scope-view", scope);
}

export function populateByokEditorFieldsFromConfig(cfg: RouterSectionSnapshot) {
  invalidateByokProbe();
  const prov = normalizePiProvider(cfg.provider);
  const enabled = Boolean(cfg.enabled);
  wb.editingByokEnabled = enabled;
  const rawModels = enabled && Array.isArray(cfg.models) && cfg.models.length > 0 ? [...cfg.models] : [];
  const primaryModel = enabled
    ? (cfg.model || rawModels[0] || fallbackChatModel(cfg.enabled, cfg.provider, cfg.base_url)).trim()
    : "";
  if (primaryModel && !rawModels.includes(primaryModel)) {
    rawModels.unshift(primaryModel);
  }
  wb.editingByokModels = rawModels;
  wb.editingActiveModel = primaryModel;

  const savedEnv = (cfg.api_key_env || "").trim();
  const apiKeyMode: ByokApiKeyMode = !cfg.api_key_set && savedEnv ? "env" : "key";

  byokSettingsStore.setState({
    enabled: wb.editingByokEnabled,
    provider: prov,
    baseUrl: cfg.base_url || "http://127.0.0.1:11434/v1",
    apiKeyMode,
    apiKey: "",
    apiKeyEnv: savedEnv,
    apiKeyPlaceholder: resolveByokApiKeyPlaceholder(cfg, wb.currentLang, defaultApiKeyPlaceholder(wb.currentLang)),
    models: rawModels,
    activeModel: primaryModel,
    modelInput: primaryModel,
  });
}

export function syncByokEnableToggleUi() {
  byokSettingsStore.setState({ enabled: Boolean(wb.editingByokEnabled) });
}

export function clearByokEphemeralApiKey(): void {
  invalidateByokProbe();
  closeByokModelCombobox();
  if (byokSettingsStore.getState().apiKey) {
    byokSettingsStore.setState({ apiKey: "" });
  }
}

export function renderComposerModelSwitcherPopover(): void {
  bumpAgentModelSwitcherRev();
}

export function toggleComposerModelSwitcherPopover(): void {
  const next = !agentStore.getState().modelSwitcherOpen;
  setAgentModelSwitcherOpen(next);
}

export function closeComposerModelSwitcherPopover(): void {
  if (agentStore.getState().modelSwitcherOpen) {
    setAgentModelSwitcherOpen(false);
  }
}

export async function switchComposerActiveModel(chosenModelRaw: string): Promise<void> {
  const chosenModel = chosenModelRaw.trim();
  closeComposerModelSwitcherPopover();
  if (!chosenModel || !wb.SNAP?.byok) return;
  const isProj = wb.SNAP.byok.project_override_enabled;
  const eff = wb.SNAP.byok.effective_config;
  const { error } = await callIpcResult("configure_byok_provider", {
    scope: isProj ? "project" : "global",
    enabled: true,
    override_global: isProj,
    provider: eff.provider,
    model: chosenModel,
    models: eff.models ?? [chosenModel],
    base_url: eff.base_url,
    api_key_env: eff.api_key_env,
  });
  syncByokSettingsAndRuntimeUi(true);
  if (error) {
    showToast(error, "BYOK MODEL");
    return;
  }
  showToast(
    wb.currentLang === "zh"
      ? `已切换当前模型为 ${chosenModel}`
      : `Switched active model to ${chosenModel}`,
    "BYOK MODEL",
  );
}

export function syncByokSettingsAndRuntimeUi(forceForm = false) {
  if (!wb.SNAP?.byok) return;
  const byok = wb.SNAP.byok;
  const eff = byok.effective_config;
  const globalCfg = byok.global_config;
  const projCfg = byok.project_config;
  const isProj = byok.project_override_enabled;
  const isByokConfigured = isByokReady(byok);
  const providerKind = normalizePiProvider(eff.provider);

  const projectKey = JSON.stringify([wb.SNAP.active_project_id, wb.SNAP.active_project_root]);
  if (lastSyncedProjectKeyForByok !== projectKey) {
    lastSyncedProjectKeyForByok = projectKey;
    byokSettingsStore.setState({ drafts: {} });
    wb.activeProjectByokPolicy = isProj ? "custom" : "inherit";
  }

  const hasStoredApiKey = Boolean(eff.api_key_set);

  piAgentRuntime.setPermissionLevel(wb.SNAP.agent_permission);

  piAgentRuntime.setEndpointConfig({
    enabled: isByokConfigured,
    provider: providerKind,
    modelId: eff.model || "",
    models: Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : (eff.model ? [eff.model] : []),
    baseUrl: eff.base_url || "http://127.0.0.1:11434/v1",
    apiKeyEnv: eff.api_key_env || "OPENAI_API_KEY",
    scope: isProj ? "project" : "global",
    apiKeySet: eff.api_key_available ?? hasStoredApiKey,
  });

  // Sync dimmed / hijack state (`data-byok-ready="true" | "false"`) on AI Assistant & entry triggers
  const readyAttr = isByokConfigured ? "true" : "false";
  document.getElementById("agent-panel-view")?.setAttribute("data-byok-ready", readyAttr);
  document
    .querySelectorAll<HTMLElement>('[data-right-view-btn="agent"]')
    .forEach((btn) => btn.setAttribute("data-byok-ready", readyAttr));
  document.getElementById("open-cmdk-btn")?.setAttribute("data-byok-ready", readyAttr);

  const composerInput = getAgentComposerInput();
  if (composerInput) {
    composerInput.disabled = !isByokConfigured;
  }
  const sendBtn = document.getElementById("agent-send-btn") as HTMLButtonElement | null;
  if (sendBtn) {
    sendBtn.disabled = !isByokConfigured && sendBtn.dataset.mode !== "stop";
  }

  const pillLabel = document.getElementById("agent-model-pill-label");
  if (pillLabel) {
    const modelCount = Array.isArray(eff.models) ? eff.models.length : 1;
    pillLabel.textContent = isByokConfigured
      ? `${eff.model}${modelCount > 1 ? ` (+${modelCount - 1})` : ""}`
      : wb.currentLang === "zh"
        ? "未开启内置模型"
        : "Built-in Model Off";
  }
  const pillScope = document.getElementById("agent-model-scope-tag");
  if (pillScope) {
    pillScope.textContent = !isByokConfigured
      ? "MCP"
      : isProj
        ? wb.currentLang === "zh"
          ? "项目"
          : "PROJECT"
        : wb.currentLang === "zh"
          ? "全局"
          : "GLOBAL";
    pillScope.classList.toggle("is-project", isByokConfigured && isProj);
  }

  syncModalScopeViewAttr(wb.activeByokScopeTab);

  byokSettingsStore.setState({
    lang: wb.currentLang,
    activeProjectLabel: activeProjectDisplayLabel(wb.SNAP),
    scopeTab: wb.activeByokScopeTab,
    projectPolicy: wb.activeProjectByokPolicy,
    byokReady: isByokConfigured,
    projectOverrideEnabled: isProj,
    apiKeyEnvPresent: Boolean(byok.api_key_env_present),
    secretStorage: byok.secret_storage ?? null,
    effectiveConfig: eff,
    globalConfig: globalCfg,
    projectConfig: projCfg,
    agentPermission: piAgentRuntime.getPermissionLevel(),
  });

  // Only changes to the visible configuration should replace its editor.
  const targetCfg = wb.activeByokScopeTab === "global" ? globalCfg : projCfg;
  const sig = JSON.stringify([projectKey, wb.activeByokScopeTab, targetCfg]);
  if (!forceForm && sig === lastByokFormSignature) {
    // Still refresh placeholder language if language changed without changing backend snapshot.
    const form = byokSettingsStore.getState();
    const sameEndpoint = normalizePiProvider(targetCfg.provider) === form.provider &&
      targetCfg.base_url?.trim() === form.baseUrl.trim();
    byokSettingsStore.setState({
      apiKeyPlaceholder: resolveByokApiKeyPlaceholder(
        sameEndpoint ? targetCfg : {},
        wb.currentLang,
        defaultApiKeyPlaceholder(wb.currentLang),
      ),
    });
    return;
  }
  lastByokFormSignature = sig;

  populateByokEditorFieldsFromConfig(targetCfg);
}

export function resetByokSyncStateForTest(): void {
  lastSyncedProjectKeyForByok = "";
  lastByokFormSignature = "";
  if (byokSettingsStore.getState().saving) {
    byokSettingsStore.setState({ saving: false });
  }
}

// ── React Island Actions ─────────────────────────────────────────────────────

// Save and the enable switch both write settings. Only a host acknowledgement
// may replace the form. A rejected request must leave the draft editable.
async function persistByokForm(
  payload: WorkbenchIpcPayloadMap["configure_byok_provider"],
  minBusyMs = 0,
): Promise<string | null> {
  const started = performance.now();
  invalidateByokProbe();
  byokSettingsStore.setState({ saving: true, apiKey: "" });
  const submitted = byokSettingsStore.getState();
  try {
    const { error } = await callIpcResult("configure_byok_provider", payload)
      .catch(() => ({ error: t("settings.byokSaveFailed") }));
    const current = byokSettingsStore.getState();
    // Each newly loaded form gets its own models array, even at the same URL.
    const sameForm = current.models === submitted.models && current.modelInput === submitted.modelInput &&
      current.apiKeyMode === submitted.apiKeyMode && current.apiKeyEnv === submitted.apiKeyEnv && !current.apiKey;
    if (!error) syncByokSettingsAndRuntimeUi(sameForm);
    else if (sameForm) byokSettingsStore.setState({ probeStatus: { state: "error", text: error } });
    return error;
  } finally {
    if (minBusyMs) await wait(minBusyMs - (performance.now() - started));
    byokSettingsStore.setState({ saving: false });
  }
}

export async function toggleByokEnabled(): Promise<void> {
  const s = byokSettingsStore.getState();
  if (s.saving) return;
  const nextEnabled = !s.enabled;
  const isProjCustom = s.scopeTab === "project" && s.projectPolicy === "custom";
  const isProjInherit = s.scopeTab === "project" && s.projectPolicy === "inherit";

  if (isProjInherit) {
    // Toggling the master switch while viewing Project › Inherit toggles the Global Default
    // config without clobbering Global parameters with the unused project draft form.
    const g = wb.SNAP?.byok?.global_config ?? s.globalConfig;
    const nextGlobalEnabled = !Boolean(g.enabled);
    const gBaseUrl = g.base_url || "http://127.0.0.1:11434/v1";
    const gFallback = fallbackChatModel(nextGlobalEnabled, g.provider, gBaseUrl);
    const gModels = Array.isArray(g.models) && g.models.length > 0 ? [...g.models] : (gFallback ? [gFallback] : []);
    const gPrimary = (g.model || gModels[0] || gFallback).trim();
    if (nextGlobalEnabled && !gPrimary) {
      showToast(wb.currentLang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first", "BYOK");
      return;
    }
    const error = await persistByokForm({
      scope: "global",
      enabled: nextGlobalEnabled,
      override_global: false,
      provider: normalizePiProvider(g.provider),
      model: nextGlobalEnabled ? gPrimary : "",
      models: nextGlobalEnabled ? gModels : [],
      base_url: gBaseUrl,
      api_key: undefined,
      api_key_env: g.api_key_env ?? "",
    });
    if (error) {
      showToast(error, "BYOK");
      return;
    }
    showToast(
      nextGlobalEnabled
        ? wb.currentLang === "zh"
          ? "已启用内置 Agent，可以直接开始对话"
          : "Built-in Agent enabled; Chat is ready"
        : wb.currentLang === "zh"
          ? "已关闭内置 Agent，返回 Agent 接入启动台"
          : "Built-in Agent disabled; showing Agent setup launchpad",
      "BYOK",
    );
    return;
  }

  const provider = normalizePiProvider(s.provider);
  const base_url = s.baseUrl.trim() || "http://127.0.0.1:11434/v1";
  // Enabling a cloud draft writes the same configuration as Save. Validate its model there too.
  if (nextEnabled && !isLocalChatEndpoint(provider, base_url)) return saveByokSettings();
  const model = s.modelInput.trim() || s.activeModel || fallbackChatModel(nextEnabled, provider, base_url);
  if (nextEnabled && !model) {
    showToast(wb.currentLang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first", "BYOK");
    return;
  }
  const nextModels = nextEnabled ? (s.models.includes(model) ? [...s.models] : [model, ...s.models]) : [];
  const isEnvMode = s.apiKeyMode === "env";
  const api_key = !isEnvMode ? s.apiKey.trim() || undefined : undefined;
  const api_key_env = isEnvMode ? s.apiKeyEnv.trim() : "";

  if (isEnvMode && (!api_key_env || !isValidByokEnvVarName(api_key_env))) {
    showToast(
      wb.currentLang === "zh"
        ? "请输入有效的环境变量名（例如 OPENAI_API_KEY），请勿留空或粘贴明文密钥"
        : "Enter a valid env var name (e.g. OPENAI_API_KEY); do not leave empty or paste a raw secret",
      "BYOK",
    );
    return;
  }

  const error = await persistByokForm({
    scope: isProjCustom ? "project" : "global",
    enabled: nextEnabled,
    override_global: isProjCustom,
    provider,
    model,
    models: nextModels,
    base_url,
    api_key,
    api_key_env,
  });
  if (error) {
    showToast(error, "BYOK");
    return;
  }
  showToast(
    nextEnabled
      ? wb.currentLang === "zh"
        ? "已启用内置 Agent，可以直接开始对话"
        : "Built-in Agent enabled; Chat is ready"
      : wb.currentLang === "zh"
        ? "已关闭内置 Agent，返回 Agent 接入启动台"
        : "Built-in Agent disabled; showing Agent setup launchpad",
    "BYOK",
  );
}

// An inherited project shows the saved global summary. Keep any hidden custom
// draft separate so saving "inherit" can never submit that draft or its key.
function switchByokForm(scope: ByokScopeViewId, policy: ByokProjectPolicyId) {
  const s = byokSettingsStore.getState();
  if (!wb.SNAP?.byok || (s.scopeTab === scope && s.projectPolicy === policy)) return;
  closeActiveCustomSelect();
  closeByokModelCombobox();
  const drafts = { ...s.drafts };
  if (s.scopeTab === "global" || s.projectPolicy === "custom") {
    const { provider, baseUrl, apiKeyMode, apiKeyEnv, models, activeModel, modelInput } = s;
    drafts[s.scopeTab] = {
      provider, baseUrl, apiKeyMode, models, activeModel, modelInput,
      apiKeyEnv: isValidByokEnvVarName(apiKeyEnv.trim()) ? apiKeyEnv : "",
    };
  }
  wb.activeByokScopeTab = scope;
  wb.activeProjectByokPolicy = policy;
  syncByokSettingsAndRuntimeUi(true);

  const editable = scope === "global" || policy === "custom";
  const draft = editable && drafts[scope];
  if (draft) {
    delete drafts[scope];
    wb.editingByokModels = draft.models;
    wb.editingActiveModel = draft.activeModel;
    const saved = byokSettingsStore.getState();
    const sameEndpoint = saved.provider === draft.provider && saved.baseUrl.trim() === draft.baseUrl.trim();
    byokSettingsStore.setState({
      ...draft, drafts,
      apiKeyPlaceholder: sameEndpoint ? saved.apiKeyPlaceholder : defaultApiKeyPlaceholder(),
    });
  } else {
    byokSettingsStore.setState({ drafts });
  }
  refreshSavedByokModels();
}

// Returning to a pane can refresh a saved connection. Do not send a probe to
// an unsaved endpoint or with a new credential solely because a tab changed.
export function refreshSavedByokModels(): void {
  const s = byokSettingsStore.getState();
  if (s.scopeTab === "project" && s.projectPolicy === "inherit") return;
  const cfg = s.scopeTab === "global" ? s.globalConfig : s.projectConfig;
  if (s.provider === normalizePiProvider(cfg.provider) && s.baseUrl.trim() === cfg.base_url?.trim() &&
      !s.apiKey && s.apiKeyEnv.trim() === (cfg.api_key_env ?? "").trim()) {
    void refreshByokModels({ auto: true });
  }
}

export function selectByokScopeTab(nextScope: ByokScopeViewId): void {
  switchByokForm(nextScope, wb.activeProjectByokPolicy);
}

export function selectByokProjectPolicy(nextPolicy: ByokProjectPolicyId): void {
  switchByokForm("project", nextPolicy);
}

export function jumpToGlobalByokScope(): void {
  selectByokScopeTab("global");
}

export function endByokSettingsSession(): void {
  clearByokEphemeralApiKey();
  byokSettingsStore.setState({ drafts: {} });
  wb.activeProjectByokPolicy = wb.SNAP?.byok?.project_override_enabled ? "custom" : "inherit";
  syncByokSettingsAndRuntimeUi(true);
}

export function copyGlobalByokToProjectForm(): void {
  if (!wb.SNAP?.byok) return;
  populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
  void refreshByokModels({ auto: true });
  showToast(
    wb.currentLang === "zh"
      ? "已将全局默认参数复制到当前项目表单"
      : "Copied Global Default parameters into project form",
    "BYOK",
  );
}

export function selectByokProviderPreset(provRaw: string): void {
  const prov = normalizePiProvider(provRaw);
  let nextModels: string[];
  let nextBaseUrl: string;
  if (prov === "openai") {
    nextModels = [];
    nextBaseUrl = "https://api.openai.com/v1";
  } else {
    nextModels = resolveOnboardingPresetModels({
      id: "ollama",
      provider: prov,
      catalogProvider: "ollama",
      model: "qwen2.5:14b",
    });
    nextBaseUrl = "http://127.0.0.1:11434/v1";
  }
  const activeModel = nextModels[0] ?? "";
  const cur = byokSettingsStore.getState();
  if (cur.provider === prov && cur.baseUrl.trim() === nextBaseUrl) return;
  wb.editingByokModels = nextModels;
  wb.editingActiveModel = activeModel;
  invalidateByokProbe();
  byokSettingsStore.setState({
    provider: prov,
    baseUrl: nextBaseUrl,
    apiKey: "",
    apiKeyPlaceholder: defaultApiKeyPlaceholder(),
    apiKeyEnv: cur.apiKeyMode === "env" && prov === "openai" ? defaultEnvVarForProvider(prov) : "",
    models: nextModels,
    activeModel,
    modelInput: activeModel,
  });
  void refreshByokModels({ prunePresetModels: true });
}

export function setByokBaseUrl(baseUrl: string): void {
  const current = byokSettingsStore.getState();
  if (current.baseUrl.trim() === baseUrl.trim()) {
    byokSettingsStore.setState({ baseUrl });
    return;
  }
  invalidateByokProbe();
  wb.editingByokModels = [];
  wb.editingActiveModel = "";
  byokSettingsStore.setState({
    baseUrl, apiKey: "", apiKeyEnv: "", apiKeyPlaceholder: defaultApiKeyPlaceholder(),
    models: [], activeModel: "", modelInput: "",
  });
}

export function commitByokBaseUrl(): void {
  void refreshByokModels();
}

export function setByokApiKeyMode(mode: ByokApiKeyMode): void {
  const s = byokSettingsStore.getState();
  if (mode === s.apiKeyMode) return;
  invalidateByokProbe();
  if (mode === "env") {
    const suggested = s.apiKeyEnv.trim() || defaultEnvVarForProvider(s.provider);
    byokSettingsStore.setState({ apiKeyMode: "env", apiKey: "", apiKeyEnv: suggested });
  } else {
    byokSettingsStore.setState({ apiKeyMode: "key" });
  }
}

export function setByokApiKey(apiKey: string): void {
  invalidateByokProbe();
  byokSettingsStore.setState({ apiKey });
}

export function commitByokApiKey(): void {
  void refreshByokModels();
}

export function setByokApiKeyEnv(apiKeyEnv: string): void {
  invalidateByokProbe();
  byokSettingsStore.setState({ apiKeyEnv });
}

export function commitByokApiKeyEnv(): void {
  const envName = byokSettingsStore.getState().apiKeyEnv.trim();
  if (envName && isValidByokEnvVarName(envName)) {
    void refreshByokModels();
  }
}

export function setByokModelInput(modelInput: string): void {
  if (byokSettingsStore.getState().modelInput !== modelInput) invalidateByokProbe(false);
  byokSettingsStore.setState({ modelInput });
}

export function addByokModel(rawModelId: string): void {
  const cleaned = rawModelId.trim();
  if (!cleaned) return;
  invalidateByokProbe(false);
  const curr = byokSettingsStore.getState();
  const nextModels = curr.models.includes(cleaned) ? [...curr.models] : [...curr.models, cleaned];
  wb.editingByokModels = nextModels;
  wb.editingActiveModel = cleaned;
  byokSettingsStore.setState({
    models: nextModels,
    activeModel: cleaned,
    modelInput: cleaned,
    comboboxOpen: false,
  });
}

export function selectByokActiveModel(modelId: string): void {
  const cleaned = modelId.trim();
  if (!cleaned) return;
  invalidateByokProbe(false);
  wb.editingActiveModel = cleaned;
  byokSettingsStore.setState({
    activeModel: cleaned,
    modelInput: cleaned,
  });
}

export function removeByokModel(modelId: string): void {
  invalidateByokProbe(false);
  const curr = byokSettingsStore.getState();
  let nextModels = curr.models.filter((m) => m !== modelId);
  if (nextModels.length === 0) {
    const fallback = fallbackChatModel(curr.enabled, curr.provider, curr.baseUrl);
    nextModels = fallback ? [fallback] : [];
  }
  let nextActive = curr.activeModel;
  let nextInput = curr.modelInput;
  if (nextActive === modelId || !nextModels.includes(nextActive)) {
    nextActive = nextModels[0] ?? "";
    nextInput = nextActive;
  }
  wb.editingByokModels = nextModels;
  wb.editingActiveModel = nextActive;
  byokSettingsStore.setState({
    models: nextModels,
    activeModel: nextActive,
    modelInput: nextInput,
  });
}

export async function saveByokSettings(): Promise<void> {
  const s = byokSettingsStore.getState();
  if (s.saving) return;

  const provider = normalizePiProvider(s.provider);
  const base_url = s.baseUrl.trim() || "http://127.0.0.1:11434/v1";
  const typedModel = s.modelInput.trim() || s.activeModel || fallbackChatModel(true, s.provider, base_url);

  if (!typedModel) {
    const msg = wb.currentLang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first";
    byokSettingsStore.setState({ probeStatus: { state: "error", text: msg } });
    showToast(msg, "BYOK", { id: "byok-save", type: "error" });
    return;
  }
  let nextModels = s.models.includes(typedModel) ? [...s.models] : [typedModel, ...s.models];
  // Cloud models are accepted only when the current endpoint advertises them. The catalog is a
  // search aid, while the endpoint list is the source of truth for what gets saved.
  if (!isLocalChatEndpoint(provider, base_url)) {
    const endpointKey = byokDraftKey(
      s.scopeTab === "project" && s.projectPolicy === "custom" ? "project" : "global",
      provider,
      base_url,
    );
    let listed = wb.byokRemoteModels?.key === endpointKey ? wb.byokRemoteModels.models : undefined;
    if (!listed?.includes(typedModel)) {
      // Keep the exact user selection. A changed form, closed dialog or superseding probe
      // invalidates the pending validation, so it can never save a different draft.
      byokSettingsStore.setState({ saving: true });
      try {
        listed = await refreshByokModels({ explicit: true });
      } finally {
        byokSettingsStore.setState({ saving: false });
      }
      if (!listed || wb.byokRemoteModels?.models !== listed) return;
    }
    if (!listed.includes(typedModel)) {
      const msg = t("settings.byokUnlistedModel");
      byokSettingsStore.setState({ probeStatus: { state: "error", text: msg } });
      showToast(msg, "BYOK", { id: "byok-save", type: "error" });
      return;
    }
    const available = new Set(listed);
    nextModels = nextModels.filter(model => available.has(model));
  }
  const isEditingForm = s.scopeTab === "global" || s.projectPolicy === "custom";
  const isEnvMode = isEditingForm && s.apiKeyMode === "env";
  // Empty keeps the stored key (the host drops it if provider / base URL changed).
  const api_key = !isEnvMode ? s.apiKey.trim() || undefined : undefined;
  const api_key_env = isEnvMode ? s.apiKeyEnv.trim() : "";

  if (isEnvMode && (!api_key_env || !isValidByokEnvVarName(api_key_env))) {
    const msg =
      wb.currentLang === "zh"
        ? "请输入有效的环境变量名（例如 OPENAI_API_KEY），请勿留空或粘贴明文密钥"
        : "Enter a valid env var name (e.g. OPENAI_API_KEY); do not leave empty or paste a raw secret";
    byokSettingsStore.setState({
      probeStatus: { state: "error", text: msg },
    });
    showToast(msg, "BYOK", { id: "byok-save", type: "error" });
    return;
  }

  const global = s.scopeTab === "global";
  const enableCustom = !global && s.projectPolicy === "custom";
  const label = global ? "BYOK GLOBAL" : enableCustom ? "BYOK PROJECT" : "BYOK INHERIT";
  const error = await persistByokForm({
    scope: s.scopeTab,
    enabled: isEditingForm || Boolean(wb.SNAP?.byok?.global_config.enabled),
    override_global: enableCustom,
    provider,
    model: typedModel,
    models: nextModels,
    base_url,
    api_key,
    api_key_env,
  }, MIN_SAVE_BUSY_MS);
  if (error) {
    showToast(error, label, { id: "byok-save", type: "error" });
    return;
  }
  if (global) hooks.renderFirstRunOnboardingUi({ syncGlobalByok: true });
  const message = global ? "settings.byokSavedGlobal" :
    enableCustom ? "settings.byokSavedProject" : "settings.byokSavedInherit";
  showToast(t(message), label, { id: "byok-save", type: "success" });
}

export async function setAgentPermissionLevel(level: string, label?: string): Promise<void> {
  const prev = piAgentRuntime.getPermissionLevel();
  byokSettingsStore.setState({ agentPermission: level });
  const { error } = await callIpcResult("set_agent_permission", { level });
  if (error) {
    byokSettingsStore.setState({ agentPermission: prev });
    showToast(error, "AGENT");
    return;
  }
  piAgentRuntime.setPermissionLevel(level);
  showToast(label ?? level, "AGENT");
}
