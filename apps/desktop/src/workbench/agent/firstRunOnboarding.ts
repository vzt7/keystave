// First-run guided Agent setup pure `.ts` state store & controller (`#ks-first-run-onboarding`).
// Markup & event wiring live in `workbench/ui/FirstRunOnboardingIsland.tsx`.
import { createStore } from "zustand/vanilla";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, getTauriInvoke, probeAgentEnvironment } from "../core/ipc.ts";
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
import { buildMcpClientSnippet, buildMcpSelfCheckRpc, summarizeMcpSelfCheck } from "../tray/trayModel.ts";
import { pickBestLocalRuntime } from "./agentOnboardingModel.ts";
import { renderAgentPanel } from "./agentRender.ts";
import {
  isLoopbackBaseUrl,
  onboardingEndpointError,
  ONBOARDING_PROVIDER_PRESETS,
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
  mcpStatus: OnboardingStatusState;
  copiedMcpClient: OnboardingMcpClientId | null;
  copyFlashing: boolean;
  probing: boolean;
  apiKeyVisible: boolean;
  fetchingModels: boolean;
  testingConnection: boolean;
  checkingMcp: boolean;
  busy: boolean;
  renderTick: number;
}

export const ONBOARDING_STEP_ORDER: readonly OnboardingStep[] = ["mode", "configure", "ready"];
export const ONBOARDING_TRACK_ORDER: readonly OnboardingAgentTrack[] = ["mcp", "builtin", "both"];
const VALID_AGENT_PERMS = new Set(["read_only", "confirm_writes", "confirm_risky", "autonomous"]);
const VALID_MCP_PERMS = new Set(["read_only", "confirm_writes", "allow_writes"]);
const CLOSE_DISSOLVE_MS = 200;
const DEFAULT_API_KEY_PLACEHOLDER = "sk-...";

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
    mcpStatus: { state: "idle", text: "" },
    copiedMcpClient: null,
    copyFlashing: false,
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
let byokDraftRevision = 0;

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

/** Invalidate pending model lists and connection checks when their draft is replaced. */
function resetEndpointState() {
  byokDraftRevision++;
  return {
    apiKey: "",
    apiKeyVisible: false,
    fetchingModels: false,
    testingConnection: false,
    fetchedModels: [],
    byokStatus: { state: "idle" as const, text: "" },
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
  if (nextIdx > prevIdx && !options.allowForward) return false;
  const stepDirection =
    nextIdx >= 0 && prevIdx >= 0 && nextIdx < prevIdx ? "backward" : "forward";
  firstRunOnboardingStore.setState({ step: nextStep, stepDirection });
  if (nextStep === "ready") {
    void refreshProbeForOnboarding({ silent: true });
  }
  return true;
}

/** Advances only through an explicit primary action. Header step tabs use the guarded transition. */
export function advanceOnboardingStep(nextStep: OnboardingStep): boolean {
  return transitionOnboardingStep(nextStep, { allowForward: true });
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
  firstRunOnboardingStore.setState({ subtab: nextSubtab });
}

/** Jumps back from Step 3 summary to edit a specific engine subtab, upgrading single-track selections if needed. */
export function editOnboardingSection(targetSubtab: OnboardingConfigureSubtab): void {
  const prev = firstRunOnboardingStore.getState();
  const needsUpgrade =
    (prev.track === "builtin" && targetSubtab === "mcp") ||
    (prev.track === "mcp" && targetSubtab === "builtin");
  firstRunOnboardingStore.setState({
    ...(needsUpgrade ? { track: "both" as const, trackManuallyChosen: true } : {}),
    subtab: targetSubtab,
  });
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
  const prev = firstRunOnboardingStore.getState();
  firstRunOnboardingStore.setState({
    model: nextModel,
    byokStatus: prev.byokStatus.state === "error" ? { state: "idle", text: "" } : prev.byokStatus,
  });
}

export function setOnboardingApiKey(nextApiKey: string): void {
  const prev = firstRunOnboardingStore.getState();
  firstRunOnboardingStore.setState({
    apiKey: nextApiKey,
    byokStatus: prev.byokStatus.state === "error" ? { state: "idle", text: "" } : prev.byokStatus,
  });
}

export function toggleOnboardingApiKeyVisible(): void {
  firstRunOnboardingStore.setState((prev) => ({ apiKeyVisible: !prev.apiKeyVisible }));
}

export function setOnboardingAgentPermission(level: string): void {
  firstRunOnboardingStore.setState({
    agentPermission: normalizeOnboardingAgentPermission(level),
  });
}

export function setOnboardingMcpClient(nextClient: OnboardingMcpClientId): void {
  firstRunOnboardingStore.setState({
    mcpClient: nextClient,
    mcpClientManuallyChosen: true,
  });
}

export function setOnboardingMcpPermission(level: string): void {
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
  firstRunOnboardingStore.setState({ apiKeyVisible: false });
  deps.onOpenFullByokSettings?.();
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
  if (s.fetchingModels) return;
  const revision = byokDraftRevision;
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
    if (revision !== byokDraftRevision) return;
    const fetchedModels = Array.isArray(models) ? models : [];
    const selectedModel = firstRunOnboardingStore.getState().model.trim();
    const nextModel =
      fetchedModels.length > 0 && (!selectedModel || (options.preferAvailable && !fetchedModels.includes(selectedModel)))
        ? fetchedModels[0]!
        : selectedModel;
    firstRunOnboardingStore.setState({
      fetchedModels,
      model: nextModel,
      byokStatus: describeByokModelList(fetchedModels, nextModel, wb.currentLang),
    });
  } catch (err) {
    if (revision !== byokDraftRevision) return;
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    firstRunOnboardingStore.setState({
      byokStatus: { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) },
    });
  } finally {
    if (revision === byokDraftRevision) firstRunOnboardingStore.setState({ fetchingModels: false });
  }
}

export async function testConnectionForOnboarding(): Promise<void> {
  const s = firstRunOnboardingStore.getState();
  if (s.testingConnection) return;
  const revision = byokDraftRevision;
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
    if (revision !== byokDraftRevision) return;
    firstRunOnboardingStore.setState({
      byokStatus: describeByokConnectionTest(result, model, wb.currentLang),
    });
  } catch (err) {
    if (revision !== byokDraftRevision) return;
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "连接失败" : "Connection failed";
    firstRunOnboardingStore.setState({
      byokStatus: { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) },
    });
  } finally {
    if (revision === byokDraftRevision) firstRunOnboardingStore.setState({ testingConnection: false });
  }
}

export async function saveBuiltinAndAdvance(): Promise<void> {
  let s = firstRunOnboardingStore.getState();
  if (s.busy) return;
  const baseUrl = s.baseUrl.trim();
  let model = s.model.trim();
  const apiKey = s.apiKey.trim();
  const preset = ONBOARDING_PROVIDER_PRESETS.find((entry) => entry.id === s.selectedPreset);
  const { hasCredential, hasStoredApiKey, hasEnvApiKey, envVar } = onboardingCredentials(s);
  if (preset?.requiresModelList && hasCredential) {
    const revision = byokDraftRevision;
    await fetchModelsForOnboarding({ preferAvailable: true });
    if (revision !== byokDraftRevision) return;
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
    if (byokRes.error) {
      firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: byokRes.error } });
      showToast(byokRes.error, "AGENT");
      return;
    }

    firstRunOnboardingStore.setState({ apiKey: "", apiKeyVisible: false });

    const currentPerm = firstRunOnboardingStore.getState().agentPermission;
    if (wb.SNAP?.agent_permission !== currentPerm) {
      const permRes = await callIpcResult("set_agent_permission", { level: currentPerm });
      if (permRes.error) {
        firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: permRes.error } });
        showToast(permRes.error, "AGENT");
        return;
      }
    }

    firstRunOnboardingStore.setState({
      byokStatus: { state: "ok", text: t("onboarding.builtinSavedToast") },
    });
    syncByokSettingsAndRuntimeUi(true);
    renderAgentPanel();
    showToast(t("onboarding.builtinSavedToast"), "AGENT");

    if (firstRunOnboardingStore.getState().track === "both") {
      firstRunOnboardingStore.setState({ subtab: "mcp" });
    } else {
      advanceOnboardingStep("ready");
      return;
    }
  } finally {
    firstRunOnboardingStore.setState((prev) => ({ busy: false, renderTick: prev.renderTick + 1 }));
  }
}

export async function saveMcpAndAdvance(): Promise<void> {
  const s = firstRunOnboardingStore.getState();
  if (s.busy) return;
  firstRunOnboardingStore.setState({ busy: true });
  try {
    if (wb.SNAP?.mcp_permission !== s.mcpPermission) {
      const permRes = await callIpcResult("set_mcp_permission", { level: s.mcpPermission });
      if (permRes.error) {
        firstRunOnboardingStore.setState({ mcpStatus: { state: "error", text: permRes.error } });
        showToast(permRes.error, "MCP");
        return;
      }
    }
    advanceOnboardingStep("ready");
  } finally {
    firstRunOnboardingStore.setState((prev) => ({ busy: false, renderTick: prev.renderTick + 1 }));
  }
}

export async function copyOnboardingMcpSnippet(): Promise<void> {
  const client = firstRunOnboardingStore.getState().mcpClient;
  const snippet = buildMcpClientSnippet(client);
  try {
    await navigator.clipboard?.writeText(snippet);
  } catch {
    // Clipboard may be unavailable in headless environments
  }
  firstRunOnboardingStore.setState({ copiedMcpClient: client, copyFlashing: true });
  if (copyFlashTimer) clearTimeout(copyFlashTimer);
  copyFlashTimer = setTimeout(() => {
    copyFlashTimer = null;
    firstRunOnboardingStore.setState({ copyFlashing: false });
  }, 1500);
  showToast(t("agent.copied"), "MCP");
}

export async function runMcpSelfCheck(): Promise<void> {
  if (firstRunOnboardingStore.getState().checkingMcp) return;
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
    const outcome = summarizeMcpSelfCheck(result, error);
    firstRunOnboardingStore.setState({
      mcpStatus: outcome.ok
        ? { state: "ok", text: tf("onboarding.mcpCheckOk", { count: outcome.toolCount }) }
        : { state: "error", text: tf("onboarding.mcpCheckFailed", { message: outcome.message }) },
    });
  } finally {
    firstRunOnboardingStore.setState({ checkingMcp: false });
  }
}

/** Opens the first-run guided Agent setup fullscreen page (`#ks-first-run-onboarding`). */
export function openFirstRunOnboarding(opts?: OpenFirstRunOnboardingOptions): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  const patch: Partial<FirstRunOnboardingStoreState> = {
    isOpen: true,
    visible: true,
    closing: false,
    agentPermission: normalizeOnboardingAgentPermission(wb.SNAP?.agent_permission),
    mcpPermission: normalizeOnboardingMcpPermission(wb.SNAP?.mcp_permission),
    apiKeyVisible: false,
    fetchingModels: false,
    testingConnection: false,
    checkingMcp: false,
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
  byokDraftRevision++;
  if (persistStatus) {
    writeFirstRunOnboardingState(persistStatus, currentTrack);
  }

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (opts?.immediate || reducedMotion) {
    firstRunOnboardingStore.setState({
      isOpen: false,
      visible: false,
      closing: false,
      apiKey: "",
      apiKeyVisible: false,
      fetchingModels: false,
      testingConnection: false,
      checkingMcp: false,
    });
    return;
  }

  firstRunOnboardingStore.setState({
    isOpen: false,
    visible: true,
    closing: true,
    apiKey: "",
    apiKeyVisible: false,
    fetchingModels: false,
    testingConnection: false,
    checkingMcp: false,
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
