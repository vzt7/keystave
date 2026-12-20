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
  selectedPreset: OnboardingPresetId | null;
  baseUrl: string;
  apiKey: string;
  apiKeyPlaceholder: string;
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

function normalizedEndpoint(value: string | undefined): string {
  return (value ?? "").trim().replace(/\/+$/, "").toLowerCase();
}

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
    apiKeyPlaceholder: DEFAULT_API_KEY_PLACEHOLDER,
    model: "",
    agentPermission: "confirm_risky",
    mcpPermission: "allow_writes",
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

export function normalizeOnboardingAgentPermission(raw: string | undefined): string {
  const clean = raw?.trim() ?? "";
  return VALID_AGENT_PERMS.has(clean) ? clean : "confirm_risky";
}

export function normalizeOnboardingMcpPermission(raw: string | undefined): string {
  const clean = raw?.trim() ?? "";
  return VALID_MCP_PERMS.has(clean) ? clean : "allow_writes";
}

function inferPresetFromEndpoint(prov: PiProviderKind, baseUrl: string): OnboardingPresetId | null {
  const normalizedUrl = baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  for (const preset of ONBOARDING_PROVIDER_PRESETS) {
    if (preset.provider !== prov) continue;
    const presetUrl = preset.baseUrl.replace(/\/+$/, "").toLowerCase();
    if (normalizedUrl === presetUrl) return preset.id;
  }
  if (prov === "openai") return "openai";
  if (prov === "anthropic") return "anthropic";
  return null;
}

export function transitionOnboardingStep(nextStep: OnboardingStep): void {
  const prev = firstRunOnboardingStore.getState();
  const prevIdx = ONBOARDING_STEP_ORDER.indexOf(prev.step);
  const nextIdx = ONBOARDING_STEP_ORDER.indexOf(nextStep);
  const stepDirection =
    nextIdx >= 0 && prevIdx >= 0 && nextIdx < prevIdx ? "backward" : "forward";
  firstRunOnboardingStore.setState({ step: nextStep, stepDirection });
  if (nextStep === "ready") {
    void refreshProbeForOnboarding({ silent: true });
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
    transitionOnboardingStep("configure");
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

  const probeRt = wb.agentEnvProbe?.local_runtimes?.find(
    (rt) => rt.id === preset.id && rt.reachable && rt.models.length > 0,
  );
  const nextUrl = probeRt?.base_url || preset.baseUrl;
  const previous = firstRunOnboardingStore.getState();
  const endpointChanged =
    normalizePiProvider(previous.provider) !== normalizePiProvider(preset.provider) ||
    normalizedEndpoint(previous.baseUrl) !== normalizedEndpoint(nextUrl);
  const nextModel = probeRt?.models[0] || (preset.requiresApiKey ? "" : resolveOnboardingPresetModel(preset));
  const fetchedModels = probeRt ? [...probeRt.models] : [];
  const byokStatus: OnboardingStatusState = probeRt
    ? {
        state: "ok",
        text: tf("onboarding.localAppliedStatus", {
          runtime: probeRt.label,
          model: nextModel,
        }),
      }
    : { state: "idle", text: "" };

  firstRunOnboardingStore.setState({
    selectedPreset: preset.id,
    provider: preset.provider,
    baseUrl: nextUrl,
    model: nextModel,
    apiKey: endpointChanged ? "" : previous.apiKey,
    fetchedModels,
    byokStatus,
  });

  // When a cloud credential is already available, replace the bundled suggestion with the
  // endpoint's actual model list. Without a credential the user can fetch after entering one.
  if (!probeRt && preset.requiresApiKey) {
    const state = firstRunOnboardingStore.getState();
    const globalConfig = wb.SNAP?.byok?.global_config;
    const hasStoredCredentialForEndpoint = Boolean(
      globalConfig &&
        normalizePiProvider(globalConfig.provider) === state.provider &&
        normalizedEndpoint(globalConfig.base_url) === normalizedEndpoint(state.baseUrl) &&
        (globalConfig.api_key_set ||
          globalConfig.api_key_available ||
          (globalConfig.api_key_env?.trim() && wb.SNAP?.byok?.api_key_env_present)),
    );
    const presetEnvVar = resolveOnboardingPresetEnvVar(preset.id);
    const hasCredential = Boolean(
      state.apiKey.trim() ||
        wb.agentEnvProbe?.env_keys?.some(
          (key) => key.present && (presetEnvVar ? key.env_var === presetEnvVar : key.provider === state.provider),
        ) ||
        hasStoredCredentialForEndpoint,
    );
    if (hasCredential) void fetchModelsForOnboarding({ preferAvailable: true });
  }
}

export function applyOnboardingProviderProtocol(nextProv: PiProviderKind): void {
  if (nextProv === "openai") {
    firstRunOnboardingStore.setState({
      provider: nextProv,
      selectedPreset: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "",
      fetchedModels: [],
      byokStatus: { state: "idle", text: "" },
    });
  } else if (nextProv === "anthropic") {
    firstRunOnboardingStore.setState({
      provider: nextProv,
      selectedPreset: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "",
      fetchedModels: [],
      byokStatus: { state: "idle", text: "" },
    });
  } else {
    firstRunOnboardingStore.setState({
      provider: nextProv,
      selectedPreset: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      fetchedModels: [],
      byokStatus: { state: "idle", text: "" },
    });
  }
}

export function applyOnboardingLocalRuntime(): void {
  const local = pickBestLocalRuntime(wb.agentEnvProbe);
  if (!local) return;
  firstRunOnboardingStore.setState({
    provider: "openai-compatible",
    selectedPreset: local.runtimeId === "lmstudio" ? "lmstudio" : "ollama",
    fetchedModels: [...local.models],
    baseUrl: local.baseUrl,
    model: local.model,
    byokStatus: {
      state: "ok",
      text: tf("onboarding.localAppliedStatus", {
        runtime: local.runtimeLabel,
        model: local.model,
      }),
    },
  });
}

export function setOnboardingBaseUrl(nextBaseUrl: string): void {
  const prev = firstRunOnboardingStore.getState();
  firstRunOnboardingStore.setState({
    baseUrl: nextBaseUrl,
    selectedPreset: inferPresetFromEndpoint(prev.provider, nextBaseUrl),
    byokStatus: prev.byokStatus.state === "error" ? { state: "idle", text: "" } : prev.byokStatus,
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
  closeFirstRunOnboarding("skipped", { immediate: true });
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

function syncFormFromSnapshot(snap: RuntimeSnapshot | null | undefined): void {
  if (!snap) return;
  const patch: Partial<FirstRunOnboardingStoreState> = {
    agentPermission: normalizeOnboardingAgentPermission(snap.agent_permission),
    mcpPermission: normalizeOnboardingMcpPermission(snap.mcp_permission),
  };
  const globalCfg = snap.byok?.global_config;
  if (globalCfg) {
    const provider = normalizePiProvider(globalCfg.provider);
    const url = globalCfg.base_url || "http://127.0.0.1:11434/v1";
    const localFallback =
      globalCfg.enabled &&
      (provider === "openai-compatible" && isLoopbackBaseUrl(url))
        ? "qwen2.5:14b"
        : "";
    const model = (globalCfg.model || globalCfg.models?.[0] || localFallback).trim();
    patch.provider = provider;
    patch.baseUrl = url;
    patch.model = model;
    patch.selectedPreset = inferPresetFromEndpoint(provider, url);
    patch.apiKey = "";
    patch.apiKeyPlaceholder = resolveByokApiKeyPlaceholder(
      globalCfg,
      wb.currentLang,
      DEFAULT_API_KEY_PLACEHOLDER,
    );
  }
  firstRunOnboardingStore.setState(patch);
}

/** Triggers a reactive re-render of `<FirstRunOnboardingIsland />` after external state/language changes. */
export function renderFirstRunOnboardingUi(): void {
  const snap = wb.SNAP;
  const globalCfg = snap?.byok?.global_config;
  firstRunOnboardingStore.setState((prev) => ({
    apiKeyPlaceholder: globalCfg
      ? resolveByokApiKeyPlaceholder(globalCfg, wb.currentLang, DEFAULT_API_KEY_PLACEHOLDER)
      : prev.apiKeyPlaceholder,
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
      prev.fetchedModels.length === 0 &&
      isLoopbackBaseUrl(prev.baseUrl)
    ) {
      patch.fetchedModels = [...local.models];
      patch.baseUrl = local.baseUrl;
      if (!wb.SNAP?.byok?.byok_configured) {
        patch.model = local.model;
      }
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
  const baseUrl = s.baseUrl.trim() || "http://127.0.0.1:11434/v1";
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

  const detectedEnvVar =
    !apiKey
      ? wb.agentEnvProbe?.env_keys?.find((k) => {
          const presetEnvVar = s.selectedPreset
            ? resolveOnboardingPresetEnvVar(s.selectedPreset)
            : null;
          return k.present && (presetEnvVar ? k.env_var === presetEnvVar : k.provider === s.provider);
        })?.env_var
      : undefined;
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
        api_key_env: detectedEnvVar,
      },
    })) as string[];
    const fetchedModels = Array.isArray(models) ? models : [];
    const nextModel =
      fetchedModels.length > 0 && (!currentModel || options.preferAvailable)
        ? fetchedModels[0]!
        : currentModel;
    firstRunOnboardingStore.setState({
      fetchedModels,
      model: nextModel,
      byokStatus: describeByokModelList(fetchedModels, nextModel, wb.currentLang),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    firstRunOnboardingStore.setState({
      byokStatus: { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) },
    });
  } finally {
    firstRunOnboardingStore.setState({ fetchingModels: false });
  }
}

export async function testConnectionForOnboarding(): Promise<void> {
  const s = firstRunOnboardingStore.getState();
  if (s.testingConnection) return;
  const baseUrl = s.baseUrl.trim();
  const model = s.model.trim();
  const apiKey = s.apiKey.trim();
  const hasStoredApiKey = Boolean(wb.SNAP?.byok?.global_config?.api_key_set);
  const hasEnvApiKey = Boolean(
    wb.agentEnvProbe?.env_keys?.some((k) => k.provider === s.provider && k.present) ||
      wb.SNAP?.byok?.api_key_env_present,
  );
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

  const detectedEnvVar = !apiKey
    ? wb.agentEnvProbe?.env_keys?.find((k) => k.provider === s.provider && k.present)?.env_var
    : undefined;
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
        api_key_env: detectedEnvVar,
      },
      model,
    })) as ByokConnectionTestResult;
    firstRunOnboardingStore.setState({
      byokStatus: describeByokConnectionTest(result, model, wb.currentLang),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "连接失败" : "Connection failed";
    firstRunOnboardingStore.setState({
      byokStatus: { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) },
    });
  } finally {
    firstRunOnboardingStore.setState({ testingConnection: false });
  }
}

export async function saveBuiltinAndAdvance(): Promise<void> {
  let s = firstRunOnboardingStore.getState();
  if (s.busy) return;
  let baseUrl = s.baseUrl.trim();
  let model = s.model.trim();
  const apiKey = s.apiKey.trim();
  const preset = ONBOARDING_PROVIDER_PRESETS.find((entry) => entry.id === s.selectedPreset);
  const hasCredential = Boolean(
    apiKey ||
      wb.SNAP?.byok?.global_config?.api_key_set ||
      wb.SNAP?.byok?.api_key_env_present ||
      wb.agentEnvProbe?.env_keys?.some((entry) => entry.provider === s.provider && entry.present),
  );
  if (preset?.requiresApiKey && hasCredential) {
    await fetchModelsForOnboarding({ preferAvailable: true });
    s = firstRunOnboardingStore.getState();
    baseUrl = s.baseUrl.trim();
    model = s.model.trim();
    if (!model || !s.fetchedModels.includes(model)) {
      const msg = wb.currentLang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first";
      firstRunOnboardingStore.setState({ byokStatus: { state: "error", text: msg } });
      return;
    }
  }
  const hasStoredApiKey = Boolean(wb.SNAP?.byok?.global_config?.api_key_set);
  const hasEnvApiKey = Boolean(
    wb.agentEnvProbe?.env_keys?.some((k) => k.provider === s.provider && k.present) ||
      wb.SNAP?.byok?.api_key_env_present,
  );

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
    const detectedEnvVar = !apiKey
      ? wb.agentEnvProbe?.env_keys?.find((k) => k.provider === s.provider && k.present)?.env_var
      : undefined;
    const models = Array.from(new Set([model, ...s.fetchedModels.slice(0, 6)]));
    const byokRes = await callIpcResult("configure_byok_provider", {
      scope: "global",
      enabled: true,
      override_global: false,
      provider: s.provider,
      model,
      models,
      base_url: baseUrl,
      api_key: apiKey || undefined,
      api_key_env: detectedEnvVar,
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
      transitionOnboardingStep("ready");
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
    transitionOnboardingStep("ready");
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
  }
  firstRunOnboardingStore.setState(patch);
  syncFormFromSnapshot(wb.SNAP);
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
