// First-run guided Agent setup pure `.ts` state store & controller (`#ks-first-run-onboarding`).
// Markup & event wiring live in `workbench/ui/FirstRunOnboardingIsland.tsx`.
import { createStore } from "zustand/vanilla";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { SEMANTIC_RECALL_PLUGIN_ID } from "../../plugins/semanticRecallPlugin.ts";
import { COPY_FEEDBACK_MS, writeClipboardText } from "../core/clipboard.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, getTauriInvoke, probeAgentEnvironment } from "../core/ipc.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import type { LangCode, RuntimeSnapshot } from "../core/types.ts";
import { setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import {
  describeByokConnectionTest,
  describeByokHostError,
  describeByokModelList,
  isByokReady,
  resolveByokApiKeyPlaceholder,
  type ByokConnectionTestResult,
  type ByokProbeStatus,
} from "../settings/byokModel.ts";
import { normalizePiProvider, syncByokSettingsAndRuntimeUi } from "../settings/byokSettings.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { buildMcpClientSnippet, buildMcpSelfCheckRpc, summarizeMcpSelfCheck } from "../tray/trayModel.ts";
import { pickBestLocalRuntime } from "./agentOnboardingModel.ts";
import { renderAgentPanel } from "./agentRender.ts";
import {
  chooseEmbeddingKeywords,
  embeddingSetupStore,
  installEmbeddingModel,
  refreshEmbeddingSetup,
  rememberEmbeddingChoice,
} from "./embeddingSetup.ts";
import {
  isLoopbackBaseUrl,
  onboardingEndpointError,
  ONBOARDING_PROVIDER_PRESETS,
  ONBOARDING_STEP_ORDER,
  readFirstRunOnboardingState,
  resolveDefaultOnboardingMcpClient,
  resolveOnboardingPresetEnvVar,
  resolveOnboardingPresetModel,
  resolveRecommendedOnboardingTrack,
  shouldAutoOpenFirstRunOnboarding,
  validateOnboardingBuiltinForm,
  writeFirstRunOnboardingState,
  type OnboardingAgentTrack,
  type OnboardingConfigureSubtab,
  type OnboardingMcpClientId,
  type OnboardingPresetId,
  type OnboardingStep,
} from "./firstRunOnboardingModel.ts";

export interface FirstRunOnboardingDeps {
  onSwitchLanguage?: (lang: LangCode) => void;
  onOpenCreateProject?: () => void;
  onOpenFullByokSettings?: () => void;
}

export interface OpenFirstRunOnboardingOptions {
  resetToFirstStep?: boolean;
  source?: "auto" | "manual";
}

export interface CloseFirstRunOnboardingOptions {
  immediate?: boolean;
}

export interface OnboardingStatusState {
  state: ByokProbeStatus["state"];
  text: string;
}

export interface FirstRunOnboardingStoreState {
  isOpen: boolean;
  visible: boolean;
  closing: boolean;
  step: OnboardingStep;
  stepDirection: "forward" | "backward";
  track: OnboardingAgentTrack;
  recommendedTrack: OnboardingAgentTrack;
  trackManuallyChosen: boolean;
  subtab: OnboardingConfigureSubtab;
  provider: PiProviderKind;
  selectedPreset: OnboardingPresetId;
  baseUrl: string;
  apiKey: string;
  model: string;
  agentPermission: string;
  mcpPermission: string;
  mcpClient: OnboardingMcpClientId;
  mcpClientManuallyChosen: boolean;
  fetchedModels: string[];
  byokStatus: OnboardingStatusState;
  connection: "untested" | "verified" | "failed";
  mcpStatus: OnboardingStatusState;
  copiedMcpClient: OnboardingMcpClientId | null;
  copyFlashing: boolean;
  copyFailed: boolean;
  probing: boolean;
  apiKeyVisible: boolean;
  fetchingModels: boolean;
  testingConnection: boolean;
  checkingMcp: boolean;
  busy: boolean;
  renderTick: number;
}

export const ONBOARDING_TRACK_ORDER: readonly OnboardingAgentTrack[] = ["mcp", "builtin", "both"];
const VALID_AGENT_PERMS = new Set(["read_only", "confirm_writes", "confirm_risky", "autonomous"]);
const VALID_MCP_PERMS = new Set(["read_only", "confirm_writes", "allow_writes"]);
const CLOSE_DISSOLVE_MS = 200;
const DEFAULT_API_KEY_PLACEHOLDER = "sk-...";
const EMBEDDING_GUIDE_SEEN = "keystave_e5_guide_seen_v1";

function createInitialState(): FirstRunOnboardingStoreState {
  return {
    isOpen: false,
    visible: false,
    closing: false,
    step: "mode",
    stepDirection: "forward",
    track: "mcp",
    recommendedTrack: "mcp",
    trackManuallyChosen: false,
    subtab: "mcp",
    provider: "openai-compatible",
    selectedPreset: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "",
    model: "",
    agentPermission: "confirm_risky",
    mcpPermission: "confirm_writes",
    mcpClient: "prompt",
    mcpClientManuallyChosen: false,
    fetchedModels: [],
    byokStatus: { state: "idle", text: "" },
    connection: "untested",
    mcpStatus: { state: "idle", text: "" },
    copiedMcpClient: null,
    copyFlashing: false,
    copyFailed: false,
    probing: false,
    apiKeyVisible: false,
    fetchingModels: false,
    testingConnection: false,
    checkingMcp: false,
    busy: false,
    renderTick: 0,
  };
}

export const firstRunOnboardingStore = createStore<FirstRunOnboardingStoreState>()(() =>
  createInitialState(),
);

let deps: FirstRunOnboardingDeps = {};
let hasEvaluatedAutoOpen = false;
let copyFlashTimer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let probeInFlight = false;
let requestRevision = 0;
let copyRevision = 0;

export function normalizeOnboardingAgentPermission(raw: string | undefined): string {
  const clean = raw?.trim() ?? "";
  return VALID_AGENT_PERMS.has(clean) ? clean : "confirm_risky";
}

export function normalizeOnboardingMcpPermission(raw: string | undefined): string {
  const clean = raw?.trim() ?? "";
  return VALID_MCP_PERMS.has(clean) ? clean : "confirm_writes";
}

function inferPresetFromEndpoint(provider: PiProviderKind, baseUrl: string): OnboardingPresetId {
  const url = baseUrl.trim().replace(/\/+$/, "");
  return ONBOARDING_PROVIDER_PRESETS.find((p) => p.provider === provider && p.baseUrl === url)?.id ?? "custom";
}

/** Match the host's exact endpoint check. Sharing a protocol does not imply sharing a key. */
function matchingGlobalByok(s: FirstRunOnboardingStoreState) {
  const cfg = wb.SNAP?.byok?.global_config;
  return cfg && normalizePiProvider(cfg.provider) === s.provider && cfg.base_url.trim() === s.baseUrl.trim()
    ? cfg
    : undefined;
}

export function onboardingCredentials(s: FirstRunOnboardingStoreState) {
  const saved = matchingGlobalByok(s);
  const hasStoredApiKey = Boolean(saved?.api_key_set);
  const savedEnv = saved?.api_key_env?.trim();
  const env = savedEnv || resolveOnboardingPresetEnvVar(s.selectedPreset) || undefined;
  const hasEnvApiKey = Boolean(
    (savedEnv && (saved?.api_key_available || wb.SNAP?.byok?.api_key_env_present)) ||
      (env && wb.agentEnvProbe?.env_keys?.some((key) => key.present && key.env_var === env)),
  );
  return {
    hasStoredApiKey,
    hasEnvApiKey,
    hasCredential: Boolean(s.apiKey.trim() || hasStoredApiKey || hasEnvApiKey),
    envVar: !s.apiKey.trim() && !hasStoredApiKey && hasEnvApiKey ? env : undefined,
    placeholder: saved
      ? resolveByokApiKeyPlaceholder(saved, wb.currentLang, DEFAULT_API_KEY_PLACEHOLDER)
      : DEFAULT_API_KEY_PLACEHOLDER,
  };
}

/** Allow revisiting MCP only while the built-in draft still matches the host's saved settings. */
export function isOnboardingBuiltinSaved(s: FirstRunOnboardingStoreState): boolean {
  const cfg = matchingGlobalByok(s);
  if (!cfg?.enabled || !s.model.trim() || cfg.model.trim() !== s.model.trim() || s.apiKey.trim()) return false;
  if (!isLoopbackBaseUrl(s.baseUrl) && !cfg.api_key_available && !cfg.api_key_set) return false;
  return wb.SNAP?.agent_permission === s.agentPermission;
}

function resetCopyFeedback() {
  copyRevision++;
  if (copyFlashTimer) clearTimeout(copyFlashTimer);
  copyFlashTimer = null;
  return { copyFlashing: false, copyFailed: false };
}

/** A late reply must not resume a save, even after leaving and re-entering the same panel. */
function invalidatePending() {
  requestRevision++;
  const s = firstRunOnboardingStore.getState();
  const idle = { state: "idle" as const, text: "" };
  return {
    ...resetCopyFeedback(),
    busy: false,
    fetchingModels: false,
    testingConnection: false,
    checkingMcp: false,
    byokStatus: s.byokStatus.state === "pending" ? idle : s.byokStatus,
    mcpStatus: s.mcpStatus.state === "pending" ? idle : s.mcpStatus,
  };
}

function resetConnection() {
  return {
    ...invalidatePending(),
    connection: "untested" as const,
    byokStatus: { state: "idle" as const, text: "" },
  };
}

function resetEndpointState() {
  return {
    ...resetConnection(),
    apiKey: "",
    apiKeyVisible: false,
    fetchedModels: [],
  };
}

export interface OnboardingStepTransitionOptions {
  allowForward?: boolean;
}

export function transitionOnboardingStep(
  nextStep: OnboardingStep,
  options: OnboardingStepTransitionOptions = {},
): boolean {
  const prev = firstRunOnboardingStore.getState();
  const prevIdx = ONBOARDING_STEP_ORDER.indexOf(prev.step);
  const nextIdx = ONBOARDING_STEP_ORDER.indexOf(nextStep);
  if (prevIdx < 0 || nextIdx < 0) return false;
  if (nextIdx > prevIdx && (!options.allowForward || nextIdx !== prevIdx + 1)) return false;
  if (nextIdx > prevIdx && (nextStep === "search" || nextStep === "ready")) {
    if (prev.track !== "mcp" && !isOnboardingBuiltinSaved(prev)) return false;
    if (prev.track !== "builtin" && (prev.subtab !== "mcp" || wb.SNAP?.mcp_permission !== prev.mcpPermission)) {
      return false;
    }
  }
  const stepDirection = nextIdx < prevIdx ? "backward" : "forward";
  firstRunOnboardingStore.setState({ ...invalidatePending(), step: nextStep, stepDirection });
  if (nextStep === "search") void refreshEmbeddingSetup();
  if (nextStep === "ready") {
    void refreshProbeForOnboarding({ silent: true });
  }
  return true;
}

/** Advances only through an explicit primary action. Header step tabs use the guarded transition. */
export function advanceOnboardingStep(nextStep: OnboardingStep): boolean {
  return transitionOnboardingStep(nextStep, { allowForward: true });
}

/** Only the click advances the guide. Model setup can outlive it. */
export async function continueOnboardingSearch(action: "download" | "cached" | "later" | "keywords" | "continue") {
  const s = firstRunOnboardingStore.getState();
  if (!s.isOpen || s.step !== "search") return;
  if (!advanceOnboardingStep("ready")) {
    // The host's saved permissions or provider changed while this step was open.
    const builtin = s.track !== "mcp" && !isOnboardingBuiltinSaved(s);
    transitionOnboardingStep("configure");
    setOnboardingSubtab(builtin ? "builtin" : "mcp");
    const status = { state: "error", text: t("onboarding.saveNotConfirmed") } as const;
    firstRunOnboardingStore.setState(builtin ? { byokStatus: status } : { mcpStatus: status });
    return;
  }
  if (action === "continue") return;
  if (action === "later") return rememberEmbeddingChoice("later");
  const ok = action === "keywords" ? await chooseEmbeddingKeywords() : await installEmbeddingModel(action, true);
  if (ok || !embeddingSetupStore.getState().error) return;
  const { isOpen, step } = firstRunOnboardingStore.getState();
  if (action === "keywords" || !isOpen || (step !== "ready" && step !== "search")) {
    showToast(t(action === "keywords" ? "onboarding.searchChangeFailed" : "onboarding.searchFailed"), t("onboarding.stepSearch"), {
      type: "warning",
      timeout: 10_000,
      action: { label: t("embedding.setup"), onClick: openSemanticSettings },
    });
  }
}

export function selectOnboardingTrack(
  nextTrack: OnboardingAgentTrack,
  advanceToConfigure = false,
): void {
  const subtab: OnboardingConfigureSubtab = nextTrack === "mcp" ? "mcp" : "builtin";
  firstRunOnboardingStore.setState({
    track: nextTrack,
    trackManuallyChosen: true,
    subtab,
  });
  if (advanceToConfigure) {
    advanceOnboardingStep("configure");
  }
}

export function setOnboardingSubtab(nextSubtab: OnboardingConfigureSubtab): void {
  const s = firstRunOnboardingStore.getState();
  if (s.subtab === nextSubtab) return;
  if (s.track === "both" && nextSubtab === "mcp" && !isOnboardingBuiltinSaved(s)) return;
  firstRunOnboardingStore.setState({ ...invalidatePending(), subtab: nextSubtab });
}

/** Editing the summary keeps the selected track. Only Step 1 changes it. */
export function editOnboardingSection(targetSubtab: OnboardingConfigureSubtab): void {
  const { step, track } = firstRunOnboardingStore.getState();
  if (step !== "ready" || (track !== "both" && track !== targetSubtab)) return;
  firstRunOnboardingStore.setState({ subtab: targetSubtab });
  transitionOnboardingStep("configure");
}

export function applyOnboardingPreset(presetId: OnboardingPresetId): void {
  const preset = ONBOARDING_PROVIDER_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;

  const previous = firstRunOnboardingStore.getState();
  if (presetId === "custom" && previous.selectedPreset === "custom") return;

  const local = wb.agentEnvProbe?.local_runtimes?.find(
    (rt) => rt.id === preset.id && rt.reachable && rt.models.length > 0,
  );
  const baseUrl = local?.base_url || preset.baseUrl;
  const model = local?.models[0] || resolveOnboardingPresetModel(preset);
  const sameEndpoint = previous.provider === preset.provider && previous.baseUrl.trim() === baseUrl;

  firstRunOnboardingStore.setState({
    ...resetEndpointState(),
    selectedPreset: preset.id,
    provider: preset.provider,
    baseUrl,
    model,
    apiKey: sameEndpoint ? previous.apiKey : "",
    fetchedModels: local ? [...local.models] : [],
    byokStatus: local
      ? { state: "ok", text: tf("onboarding.localAppliedStatus", { runtime: local.label, model }) }
      : { state: "idle", text: "" },
  });

  if (preset.requiresModelList && onboardingCredentials(firstRunOnboardingStore.getState()).hasCredential) {
    void fetchModelsForOnboarding({ preferAvailable: true });
  }
}

export function applyOnboardingProviderProtocol(nextProv: PiProviderKind): void {
  const prev = firstRunOnboardingStore.getState();
  if (prev.provider === nextProv) return;
  if (prev.selectedPreset === "custom") {
    firstRunOnboardingStore.setState({
      ...resetEndpointState(),
      provider: nextProv,
      selectedPreset: inferPresetFromEndpoint(nextProv, prev.baseUrl),
    });
    return;
  }
  applyOnboardingPreset(nextProv === "openai" ? "openai" : "ollama");
}

export function applyOnboardingLocalRuntime(): void {
  const local = pickBestLocalRuntime(wb.agentEnvProbe);
  if (local) applyOnboardingPreset(local.runtimeId === "lmstudio" ? "lmstudio" : "ollama");
}

export function setOnboardingBaseUrl(nextBaseUrl: string): void {
  const prev = firstRunOnboardingStore.getState();
  const selectedPreset = inferPresetFromEndpoint(prev.provider, nextBaseUrl);
  firstRunOnboardingStore.setState({
    ...(prev.baseUrl.trim() === nextBaseUrl.trim() ? {} : resetEndpointState()),
    baseUrl: nextBaseUrl,
    selectedPreset,
    model: selectedPreset === "custom" && prev.selectedPreset !== "custom" ? "" : prev.model,
  });
}

export function setOnboardingModel(nextModel: string): void {
  if (firstRunOnboardingStore.getState().model === nextModel) return;
  firstRunOnboardingStore.setState({ ...resetConnection(), model: nextModel });
}

export function setOnboardingApiKey(nextApiKey: string): void {
  if (firstRunOnboardingStore.getState().apiKey === nextApiKey) return;
  firstRunOnboardingStore.setState({ ...resetConnection(), apiKey: nextApiKey, fetchedModels: [] });
}

export function toggleOnboardingApiKeyVisible(): void {
  firstRunOnboardingStore.setState((prev) => ({ apiKeyVisible: !prev.apiKeyVisible }));
}

export function setOnboardingAgentPermission(level: string): void {
  if (firstRunOnboardingStore.getState().busy) return;
  firstRunOnboardingStore.setState({
    agentPermission: normalizeOnboardingAgentPermission(level),
  });
}

export function setOnboardingMcpClient(nextClient: OnboardingMcpClientId): void {
  firstRunOnboardingStore.setState({
    ...resetCopyFeedback(),
    mcpClient: nextClient,
    mcpClientManuallyChosen: true,
  });
}

export function setOnboardingMcpPermission(level: string): void {
  if (firstRunOnboardingStore.getState().busy) return;
  firstRunOnboardingStore.setState({
    mcpPermission: normalizeOnboardingMcpPermission(level),
  });
}

export function switchOnboardingLanguage(): void {
  const nextLang: LangCode = wb.currentLang === "zh" ? "en" : "zh";
  deps.onSwitchLanguage?.(nextLang);
  renderFirstRunOnboardingUi();
}

export function openFullByokSettingsFromOnboarding(): void {
  firstRunOnboardingStore.setState({ ...invalidatePending(), apiKeyVisible: false });
  deps.onOpenFullByokSettings?.();
}

/** Open the provider controls above the current guide step or workbench. */
export function openSemanticSettings(): void {
  openSettingsModalAtTab("plugins");
  window.requestAnimationFrame?.(() => {
    const provider = document.querySelector<HTMLSelectElement>(
      `#ks-settings-modal [data-plugin-setting-plugin="${SEMANTIC_RECALL_PLUGIN_ID}"][data-plugin-setting-key="provider"]`,
    );
    provider?.focus({ preventScroll: true });
    provider?.closest(".ks-plugin-card")?.scrollIntoView?.({ block: "start" });
  });
}

// This UI marker suppresses repeated prompts. It never grants download or indexing permission.
function markEmbeddingGuideSeen(): void {
  try { window.localStorage.setItem(EMBEDDING_GUIDE_SEEN, "1"); } catch { /* Storage unavailable. */ }
}

async function suggestLocalModelAfterUpgrade(): Promise<void> {
  try {
    if (window.localStorage.getItem(EMBEDDING_GUIDE_SEEN)) return;
    await wb.pluginHost?.flushPersistence?.();
    if (readHostSemanticSettings(wb.pluginHost).provider !== "builtin") return;
    await refreshEmbeddingSetup();
    const { loaded, busy, choice, model } = embeddingSetupStore.getState();
    // An older enabled-only record may refer to implicit Ollama or E5.
    // Keep the local default. A project's vector index cannot authorize a service.
    const ambiguous = choice === "builtin" && !wb.pluginHost?.getPluginSetting(
      SEMANTIC_RECALL_PLUGIN_ID, "provider", null, { scope: "global" },
    );
    if (!loaded || busy || (model === "ready" && !ambiguous) || model === "downloading" ||
        (choice !== "unknown" && choice !== "builtin") || firstRunOnboardingStore.getState().isOpen) return;
    markEmbeddingGuideSeen();
    showToast(t("embedding.upgrade"), t("onboarding.stepSearch"), {
      id: "embedding-upgrade",
      type: "info",
      description: t(ambiguous ? "embedding.legacyProvider" : "embedding.upgradeHint"),
      action: { label: t("embedding.setup"), onClick: openSemanticSettings },
      timeout: 12_000,
    });
  } catch {
    // An optional migration hint must never interrupt the workbench.
  }
}

export function finishOnboardingEnterWorkbench(): void {
  closeFirstRunOnboarding("completed");
  if (wb.SNAP?.has_active_project === true && wb.SNAP?.byok && isByokReady(wb.SNAP.byok)) {
    setRightPanelView("agent");
    setStageMode("preview");
  }
}

export function finishOnboardingOpenProject(): void {
  closeFirstRunOnboarding("completed", { immediate: true });
  deps.onOpenCreateProject?.();
}

function syncGlobalByokDraft(): void {
  const cfg = wb.SNAP?.byok?.global_config;
  if (!cfg) return;
  const provider = normalizePiProvider(cfg.provider);
  const baseUrl = cfg.base_url || "http://127.0.0.1:11434/v1";
  const selectedPreset = inferPresetFromEndpoint(provider, baseUrl);
  const preset = ONBOARDING_PROVIDER_PRESETS.find((p) => p.id === selectedPreset);
  firstRunOnboardingStore.setState({
    ...resetEndpointState(),
    provider,
    baseUrl,
    selectedPreset,
    model: (cfg.model || cfg.models?.[0] || (cfg.enabled ? preset?.model : "") || "").trim(),
    fetchedModels: cfg.enabled ? [...(cfg.models ?? [])] : [],
  });
}

/** Triggers a reactive re-render of `<FirstRunOnboardingIsland />` after external state/language changes. */
export function renderFirstRunOnboardingUi(options?: { syncGlobalByok?: boolean }): void {
  const s = firstRunOnboardingStore.getState();
  if (options?.syncGlobalByok) {
    if (s.isOpen && s.step === "configure") syncGlobalByokDraft();
    return;
  }
  firstRunOnboardingStore.setState((prev) => ({
    renderTick: prev.renderTick + 1,
  }));
}

/** Refreshes host environment probe (local runtimes, env keys, installed & configured MCP clients). */
export async function refreshProbeForOnboarding(opts?: { silent?: boolean }): Promise<void> {
  if (probeInFlight) return;
  probeInFlight = true;
  if (!opts?.silent) {
    firstRunOnboardingStore.setState({ probing: true });
  }
  try {
    const probe = await probeAgentEnvironment();
    if (!probe) return;
    wb.agentEnvProbe = probe;
    wb.agentEnvProbeProjectRoot =
      wb.SNAP?.has_active_project === false ? null : (wb.SNAP?.active_project_root ?? "");

    const prev = firstRunOnboardingStore.getState();
    const recommendedTrack = resolveRecommendedOnboardingTrack(probe);
    const patch: Partial<FirstRunOnboardingStoreState> = { recommendedTrack };

    if (!prev.mcpClientManuallyChosen) {
      patch.mcpClient = resolveDefaultOnboardingMcpClient(probe);
    }

    const local = pickBestLocalRuntime(probe);
    if (
      local &&
      prev.step === "mode" &&
      prev.selectedPreset !== "custom" &&
      !prev.apiKey &&
      !wb.SNAP?.byok?.byok_configured &&
      prev.fetchedModels.length === 0 &&
      isLoopbackBaseUrl(prev.baseUrl)
    ) {
      patch.fetchedModels = [...local.models];
      patch.connection = "untested";
      patch.byokStatus = { state: "idle", text: "" };
      patch.baseUrl = local.baseUrl;
      patch.model = local.model;
      patch.selectedPreset = local.runtimeId === "lmstudio" ? "lmstudio" : "ollama";
    }
    firstRunOnboardingStore.setState(patch);
  } finally {
    probeInFlight = false;
    firstRunOnboardingStore.setState((prev) => ({
      ...(opts?.silent ? {} : { probing: false }),
      renderTick: prev.renderTick + 1,
    }));
  }
}

export async function fetchModelsForOnboarding(options: { preferAvailable?: boolean } = {}): Promise<void> {
  const s = firstRunOnboardingStore.getState();
  if (s.fetchingModels || s.testingConnection || s.busy) return;
  const revision = requestRevision;
  const baseUrl = s.baseUrl.trim();
  const urlError = onboardingEndpointError(baseUrl, wb.currentLang);
  if (urlError) {
    firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: urlError } });
    return;
  }
  const apiKey = s.apiKey.trim() || undefined;
  const currentModel = s.model.trim();
  const invoke = getTauriInvoke();
  if (!invoke) {
    const local = wb.agentEnvProbe?.local_runtimes?.find(
      (rt) => rt.reachable && rt.models.length > 0 && rt.base_url === baseUrl,
    );
    if (local) {
      firstRunOnboardingStore.setState({
        fetchedModels: [...local.models],
        byokStatus: describeByokModelList(
          local.models,
          currentModel || local.models[0]!,
          wb.currentLang,
        ),
      });
    } else {
      firstRunOnboardingStore.setState({
        byokStatus: { state: "warn", text: t("onboarding.desktopOnlyWarn") },
      });
    }
    return;
  }

  const { envVar } = onboardingCredentials(s);
  firstRunOnboardingStore.setState({
    fetchingModels: true,
    byokStatus: { state: "pending", text: t("onboarding.fetchingModels") },
  });
  try {
    const models = (await invoke("byok_list_models", {
      draft: {
        scope: "global",
        provider: s.provider,
        base_url: baseUrl,
        api_key: apiKey || undefined,
        api_key_env: envVar,
      },
    })) as string[];
    if (revision !== requestRevision) return;
    const fetchedModels = Array.isArray(models) ? models : [];
    const selectedModel = firstRunOnboardingStore.getState().model.trim();
    const nextModel =
      fetchedModels.length > 0 && (!selectedModel || (options.preferAvailable && !fetchedModels.includes(selectedModel)))
        ? fetchedModels[0]!
        : selectedModel;
    firstRunOnboardingStore.setState({
      fetchedModels,
      model: nextModel,
      connection: nextModel === currentModel ? s.connection : "untested",
      byokStatus: describeByokModelList(fetchedModels, nextModel, wb.currentLang),
    });
  } catch (err) {
    if (revision !== requestRevision) return;
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    firstRunOnboardingStore.setState({
      byokStatus: { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) },
    });
  } finally {
    if (revision === requestRevision) firstRunOnboardingStore.setState({ fetchingModels: false });
  }
}

export async function testConnectionForOnboarding(): Promise<void> {
  const s = firstRunOnboardingStore.getState();
  if (s.testingConnection || s.fetchingModels || s.busy) return;
  const revision = requestRevision;
  const baseUrl = s.baseUrl.trim();
  const model = s.model.trim();
  const apiKey = s.apiKey.trim();
  const { hasStoredApiKey, hasEnvApiKey, envVar } = onboardingCredentials(s);
  const validation = validateOnboardingBuiltinForm({
    provider: s.provider,
    baseUrl,
    model,
    apiKey,
    hasStoredApiKey,
    hasEnvApiKey,
    lang: wb.currentLang,
  });
  if (!validation.ok) {
    firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: validation.message } });
    return;
  }

  const invoke = getTauriInvoke();
  if (!invoke) {
    firstRunOnboardingStore.setState({
      byokStatus: { state: "warn", text: t("onboarding.desktopOnlyWarn") },
    });
    return;
  }

  firstRunOnboardingStore.setState({
    testingConnection: true,
    connection: "untested",
    byokStatus: { state: "pending", text: tf("onboarding.testingConnection", { model }) },
  });
  try {
    const result = (await invoke("byok_test_connection", {
      draft: {
        scope: "global",
        provider: s.provider,
        base_url: baseUrl,
        api_key: apiKey || undefined,
        api_key_env: envVar,
      },
      model,
    })) as ByokConnectionTestResult;
    if (revision !== requestRevision) return;
    firstRunOnboardingStore.setState({
      connection: result.ok ? "verified" : "failed",
      byokStatus: describeByokConnectionTest(result, model, wb.currentLang),
    });
  } catch (err) {
    if (revision !== requestRevision) return;
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "连接失败" : "Connection failed";
    firstRunOnboardingStore.setState({
      connection: "failed",
      byokStatus: { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) },
    });
  } finally {
    if (revision === requestRevision) firstRunOnboardingStore.setState({ testingConnection: false });
  }
}

export async function saveBuiltinAndAdvance(): Promise<void> {
  let s = firstRunOnboardingStore.getState();
  if (!s.isOpen || s.step !== "configure" || s.track === "mcp" || s.subtab !== "builtin") return;
  if (s.busy || s.fetchingModels || s.testingConnection) return;
  const revision = requestRevision;
  const baseUrl = s.baseUrl.trim();
  let model = s.model.trim();
  const apiKey = s.apiKey.trim();
  const preset = ONBOARDING_PROVIDER_PRESETS.find((entry) => entry.id === s.selectedPreset);
  const { hasCredential, hasStoredApiKey, hasEnvApiKey, envVar } = onboardingCredentials(s);
  if (preset?.requiresModelList && hasCredential) {
    await fetchModelsForOnboarding({ preferAvailable: true });
    if (revision !== requestRevision) return;
    s = firstRunOnboardingStore.getState();
    if (s.apiKey.trim() !== apiKey || s.byokStatus.state === "error") return;
    model = s.model.trim();
    if (!model || !s.fetchedModels.includes(model)) {
      const msg = wb.currentLang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first";
      firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: msg } });
      return;
    }
  }

  const validation = validateOnboardingBuiltinForm({
    provider: s.provider,
    baseUrl,
    model,
    apiKey,
    hasStoredApiKey,
    hasEnvApiKey,
    lang: wb.currentLang,
  });
  if (!validation.ok) {
    firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: validation.message } });
    return;
  }

  firstRunOnboardingStore.setState({
    busy: true,
    byokStatus: { state: "pending", text: t("onboarding.savingBuiltin") },
  });

  try {
    // Continuing after an advanced save must not truncate its model list to six suggestions.
    const saved = matchingGlobalByok(s);
    const alternatives = saved?.enabled && saved.models?.length ? saved.models : s.fetchedModels.slice(0, 6);
    const models = Array.from(new Set([model, ...alternatives]));
    const byokRes = await callIpcResult("configure_byok_provider", {
      scope: "global",
      enabled: true,
      override_global: false,
      provider: s.provider,
      model,
      models,
      base_url: baseUrl,
      api_key: apiKey || undefined,
      api_key_env: envVar,
    });
    if (revision !== requestRevision) return;
    if (byokRes.error) {
      firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: byokRes.error } });
      showToast(byokRes.error, "AGENT");
      return;
    }

    firstRunOnboardingStore.setState({ apiKey: "", apiKeyVisible: false });

    const currentPerm = s.agentPermission;
    if (wb.SNAP?.agent_permission !== currentPerm) {
      const permRes = await callIpcResult("set_agent_permission", { level: currentPerm });
      if (revision !== requestRevision) return;
      if (permRes.error) {
        firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: permRes.error } });
        showToast(permRes.error, "AGENT");
        return;
      }
    }

    if (!isOnboardingBuiltinSaved(firstRunOnboardingStore.getState())) {
      firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: t("onboarding.saveNotConfirmed") } });
      return;
    }
    firstRunOnboardingStore.setState({ byokStatus: { state: "ok", text: t("onboarding.builtinSavedToast") } });
    syncByokSettingsAndRuntimeUi(true);
    renderAgentPanel();
    showToast(t("onboarding.builtinSavedToast"), "AGENT");

    if (s.track === "both") {
      setOnboardingSubtab("mcp");
    } else {
      advanceOnboardingStep("search");
    }
  } finally {
    if (revision === requestRevision) firstRunOnboardingStore.setState({ busy: false });
  }
}

export async function saveMcpAndAdvance(): Promise<void> {
  const s = firstRunOnboardingStore.getState();
  if (!s.isOpen || s.step !== "configure" || s.track === "builtin" || s.subtab !== "mcp" || s.busy) return;
  if (s.track === "both" && !isOnboardingBuiltinSaved(s)) {
    setOnboardingSubtab("builtin");
    firstRunOnboardingStore.setState({ byokStatus: { state: "warn", text: t("onboarding.saveBuiltinFirst") } });
    return;
  }
  const revision = requestRevision;
  firstRunOnboardingStore.setState({ busy: true });
  try {
    if (wb.SNAP?.mcp_permission !== s.mcpPermission) {
      const permRes = await callIpcResult("set_mcp_permission", { level: s.mcpPermission });
      if (revision !== requestRevision) return;
      if (permRes.error) {
        firstRunOnboardingStore.setState({ mcpStatus: { state: "error", text: permRes.error } });
        showToast(permRes.error, "MCP");
        return;
      }
    }
    if (!advanceOnboardingStep("search")) {
      firstRunOnboardingStore.setState({ mcpStatus: { state: "error", text: t("onboarding.saveNotConfirmed") } });
    }
  } finally {
    if (revision === requestRevision) firstRunOnboardingStore.setState({ busy: false });
  }
}

export async function copyOnboardingMcpSnippet(): Promise<void> {
  const client = firstRunOnboardingStore.getState().mcpClient;
  const snippet = buildMcpClientSnippet(client);
  firstRunOnboardingStore.setState({ ...resetCopyFeedback(), copiedMcpClient: null });
  const revision = copyRevision;
  if (!await writeClipboardText(snippet)) {
    if (revision === copyRevision) firstRunOnboardingStore.setState({ copyFailed: true });
    return;
  }
  if (revision !== copyRevision) return;
  firstRunOnboardingStore.setState({ copiedMcpClient: client, copyFlashing: true });
  copyFlashTimer = setTimeout(() => {
    copyFlashTimer = null;
    firstRunOnboardingStore.setState({ copyFlashing: false });
  }, COPY_FEEDBACK_MS);
}

export async function runMcpSelfCheck(): Promise<void> {
  if (firstRunOnboardingStore.getState().checkingMcp) return;
  const revision = requestRevision;
  if (!getTauriInvoke()) {
    firstRunOnboardingStore.setState({
      mcpStatus: { state: "warn", text: t("onboarding.desktopOnlyWarn") },
    });
    return;
  }
  firstRunOnboardingStore.setState({
    checkingMcp: true,
    mcpStatus: { state: "pending", text: t("onboarding.mcpCheckPending") },
  });
  try {
    const { error, result } = await callIpcResult("dispatch_builtin_mcp_rpc", {
      agent_name: "mcp:onboarding-check",
      rpc: buildMcpSelfCheckRpc(Date.now()),
    });
    if (revision !== requestRevision) return;
    const outcome = summarizeMcpSelfCheck(result, error);
    firstRunOnboardingStore.setState({
      mcpStatus: outcome.ok
        ? { state: "ok", text: tf("onboarding.mcpCheckOk", { count: outcome.toolCount }) }
        : { state: "error", text: tf("onboarding.mcpCheckFailed", { message: outcome.message }) },
    });
  } finally {
    if (revision === requestRevision) firstRunOnboardingStore.setState({ checkingMcp: false });
  }
}

/** Opens the first-run guided Agent setup fullscreen page (`#ks-first-run-onboarding`). */
export function openFirstRunOnboarding(opts?: OpenFirstRunOnboardingOptions): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  const patch: Partial<FirstRunOnboardingStoreState> = {
    ...resetConnection(),
    isOpen: true,
    visible: true,
    closing: false,
    agentPermission: normalizeOnboardingAgentPermission(wb.SNAP?.agent_permission),
    mcpPermission: normalizeOnboardingMcpPermission(wb.SNAP?.mcp_permission),
    apiKeyVisible: false,
  };
  if (opts?.resetToFirstStep !== false) {
    patch.step = "mode";
    patch.stepDirection = "forward";
  }
  if (opts?.source === "manual") {
    patch.track = "mcp";
    patch.subtab = "mcp";
    patch.trackManuallyChosen = false;
    patch.mcpClientManuallyChosen = false;
    patch.byokStatus = { state: "idle", text: "" };
    patch.mcpStatus = { state: "idle", text: "" };
    patch.copiedMcpClient = null;
    patch.copyFlashing = false;
  }
  firstRunOnboardingStore.setState(patch);
  syncGlobalByokDraft();
  void refreshProbeForOnboarding();
}

/** Closes the fullscreen onboarding page and optionally writes `"completed"` or `"skipped"` persistence. */
export function closeFirstRunOnboarding(
  persistStatus?: "completed" | "skipped",
  opts?: CloseFirstRunOnboardingOptions,
): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  const currentTrack = firstRunOnboardingStore.getState().track;
  const pending = invalidatePending();
  if (persistStatus) {
    writeFirstRunOnboardingState(persistStatus, currentTrack);
    markEmbeddingGuideSeen();
  }

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (opts?.immediate || reducedMotion) {
    firstRunOnboardingStore.setState({
      ...pending,
      isOpen: false,
      visible: false,
      closing: false,
      apiKey: "",
      apiKeyVisible: false,
    });
    return;
  }

  firstRunOnboardingStore.setState({
    ...pending,
    isOpen: false,
    visible: true,
    closing: true,
    apiKey: "",
    apiKeyVisible: false,
  });
  closeTimer = setTimeout(() => {
    closeTimer = null;
    if (!firstRunOnboardingStore.getState().isOpen) {
      firstRunOnboardingStore.setState({ visible: false, closing: false });
    }
  }, CLOSE_DISSOLVE_MS);
}

/** Dismisses the page as `"skipped"` when open; returns `false` if already closed. */
export function dismissFirstRunOnboarding(): boolean {
  if (!firstRunOnboardingStore.getState().isOpen) return false;
  closeFirstRunOnboarding("skipped");
  showToast(t("onboarding.skippedToast"), "AGENT");
  return true;
}

/** Evaluates once per session whether a brand-new user should see the guided Agent setup page. */
export function maybeAutoOpenFirstRunOnboarding(snap: RuntimeSnapshot | null | undefined): void {
  if (hasEvaluatedAutoOpen || !snap) return;
  hasEvaluatedAutoOpen = true;
  const persisted = readFirstRunOnboardingState();
  if (shouldAutoOpenFirstRunOnboarding({ snap, persisted, alreadyEvaluated: false })) {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "auto" });
  } else if (snap.has_active_project && snap.system_tray?.runtime_mode !== "headless_mcp" &&
      snap.system_tray?.window_visible !== false && getTauriInvoke()) {
    void suggestLocalModelAfterUpgrade();
  }
}

/** Registers orchestration callbacks consumed by `<FirstRunOnboardingIsland />`. */
export function wireFirstRunOnboarding(nextDeps: FirstRunOnboardingDeps = {}): void {
  deps = nextDeps;
}

/** Resets module-private wizard state between unit tests. */
export function resetFirstRunOnboardingRuntimeForTest(): void {
  if (copyFlashTimer) {
    clearTimeout(copyFlashTimer);
    copyFlashTimer = null;
  }
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  deps = {};
  hasEvaluatedAutoOpen = false;
  probeInFlight = false;
  firstRunOnboardingStore.setState(createInitialState(), true);
}
