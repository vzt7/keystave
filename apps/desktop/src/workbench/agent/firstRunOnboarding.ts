// First-run guided Agent setup overlay controller (`#ks-first-run-onboarding`).
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, getTauriInvoke, probeAgentEnvironment } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { AgentEnvironmentProbe, LangCode, RuntimeSnapshot } from "../core/types.ts";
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
import { buildMcpSelfCheckRpc, resolveMcpCopyText, summarizeMcpSelfCheck } from "../tray/trayModel.ts";
import { pickBestLocalRuntime } from "./agentOnboardingModel.ts";
import { renderAgentPanel } from "./agentRender.ts";
import {
  isLoopbackBaseUrl,
  ONBOARDING_MCP_CLIENTS,
  ONBOARDING_PROVIDER_PRESETS,
  readFirstRunOnboardingState,
  resolveDefaultOnboardingMcpClient,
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

interface OnboardingStatusState {
  state: ByokProbeStatus["state"];
  text: string;
}

const VALID_AGENT_PERMS = new Set(["read_only", "confirm_writes", "confirm_risky", "autonomous"]);
const VALID_MCP_PERMS = new Set(["read_only", "confirm_writes", "allow_writes"]);

let deps: FirstRunOnboardingDeps = {};
let isOpen = false;
let hasEvaluatedAutoOpen = false;
let step: OnboardingStep = "mode";
let track: OnboardingAgentTrack = "builtin";
let trackManuallyChosen = false;
let subtab: OnboardingConfigureSubtab = "builtin";
let provider: PiProviderKind = "openai-compatible";
let selectedPreset: OnboardingPresetId | null = "ollama";
let agentPermission = "confirm_risky";
let mcpPermission = "allow_writes";
let mcpClient: OnboardingMcpClientId = "prompt";
let mcpClientManuallyChosen = false;
let fetchedModels: string[] = [];
let byokStatus: OnboardingStatusState = { state: "idle", text: "" };
let mcpStatus: OnboardingStatusState = { state: "idle", text: "" };
let copiedMcpClient: OnboardingMcpClientId | null = null;
let copyFlashTimer: ReturnType<typeof setTimeout> | null = null;
let busy = false;

function overlayEl(): HTMLElement | null {
  return typeof document === "undefined"
    ? null
    : document.getElementById("ks-first-run-onboarding");
}

function baseUrlInput(): HTMLInputElement | null {
  return document.getElementById("onboarding-byok-baseurl") as HTMLInputElement | null;
}

function apiKeyInput(): HTMLInputElement | null {
  return document.getElementById("onboarding-byok-apikey") as HTMLInputElement | null;
}

function modelInput(): HTMLInputElement | null {
  return document.getElementById("onboarding-byok-model") as HTMLInputElement | null;
}

function normalizeAgentPermission(raw: string | undefined): string {
  const clean = raw?.trim() ?? "";
  return VALID_AGENT_PERMS.has(clean) ? clean : "confirm_risky";
}

function normalizeMcpPermission(raw: string | undefined): string {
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

function mcpHintKeyForClient(client: OnboardingMcpClientId): string {
  switch (client) {
    case "claude_code":
      return "settings.mcpHintClaude";
    case "cursor":
      return "settings.mcpHintCursor";
    case "codex":
      return "settings.mcpHintCodex";
    case "opencode":
      return "settings.mcpHintOpenCode";
    case "dsh":
      return "settings.mcpHintDsh";
    case "pi":
      return "settings.mcpHintPi";
    case "prompt":
    default:
      return "settings.mcpHintPrompt";
  }
}

function clientDisplayLabel(client: OnboardingMcpClientId): string {
  const found = ONBOARDING_MCP_CLIENTS.find((c) => c.id === client);
  if (!found) return client;
  return wb.currentLang === "zh" ? found.labelZh : found.labelEn;
}

function permissionDisplayLabel(kind: "agent" | "mcp", level: string): string {
  if (kind === "agent") {
    switch (level) {
      case "read_only":
        return t("onboarding.permReadOnly");
      case "confirm_writes":
        return t("onboarding.permConfirmWrites");
      case "autonomous":
        return t("onboarding.permAutonomous");
      case "confirm_risky":
      default:
        return t("onboarding.permConfirmRisky");
    }
  }
  switch (level) {
    case "read_only":
      return t("settings.mcpPermReadOnly");
    case "confirm_writes":
      return t("settings.mcpPermConfirmWrites");
    case "allow_writes":
    default:
      return t("settings.mcpPermAllowWrites");
  }
}

function permissionDescriptionText(kind: "agent" | "mcp", level: string): string {
  if (kind === "agent") {
    switch (level) {
      case "read_only":
        return t("onboarding.permReadOnlyDesc");
      case "confirm_writes":
        return t("onboarding.permConfirmWritesDesc");
      case "autonomous":
        return t("onboarding.permAutonomousDesc");
      case "confirm_risky":
      default:
        return t("onboarding.permConfirmRiskyDesc");
    }
  }
  switch (level) {
    case "read_only":
      return t("onboarding.mcpPermReadOnlyDesc");
    case "confirm_writes":
      return t("onboarding.mcpPermConfirmWritesDesc");
    case "allow_writes":
    default:
      return t("onboarding.mcpPermAllowWritesDesc");
  }
}

function syncFormFromSnapshot(snap: RuntimeSnapshot | null | undefined): void {
  if (!snap) return;
  agentPermission = normalizeAgentPermission(snap.agent_permission);
  mcpPermission = normalizeMcpPermission(snap.mcp_permission);
  const globalCfg = snap.byok?.global_config;
  if (globalCfg) {
    provider = normalizePiProvider(globalCfg.provider);
    const url = globalCfg.base_url || "http://127.0.0.1:11434/v1";
    const model = (globalCfg.model || globalCfg.models?.[0] || "qwen2.5:14b").trim();
    selectedPreset = inferPresetFromEndpoint(provider, url);
    if (baseUrlInput()) baseUrlInput()!.value = url;
    if (modelInput()) modelInput()!.value = model;
    if (apiKeyInput()) {
      const inp = apiKeyInput()!;
      inp.value = "";
      inp.dataset.defaultPlaceholder ??= inp.placeholder;
      inp.placeholder = resolveByokApiKeyPlaceholder(
        globalCfg,
        wb.currentLang,
        inp.dataset.defaultPlaceholder,
      );
    }
  }
}

function applyPreset(presetId: OnboardingPresetId): void {
  const preset = ONBOARDING_PROVIDER_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  selectedPreset = preset.id;
  provider = preset.provider;

  const probeRt = wb.agentEnvProbe?.local_runtimes?.find(
    (rt) => rt.id === preset.id && rt.reachable && rt.models.length > 0,
  );
  const nextUrl = probeRt?.base_url || preset.baseUrl;
  const nextModel = probeRt?.models[0] || preset.model;
  fetchedModels = probeRt ? [...probeRt.models] : [];

  if (baseUrlInput()) baseUrlInput()!.value = nextUrl;
  if (modelInput()) modelInput()!.value = nextModel;
  byokStatus = probeRt
    ? {
        state: "ok",
        text: tf("onboarding.localAppliedStatus", {
          runtime: probeRt.label,
          model: nextModel,
        }),
      }
    : { state: "idle", text: "" };
  renderFirstRunOnboardingUi();
}

function applyProviderProtocol(nextProv: PiProviderKind): void {
  provider = nextProv;
  if (nextProv === "openai") {
    selectedPreset = "openai";
    if (baseUrlInput()) baseUrlInput()!.value = "https://api.openai.com/v1";
    if (modelInput()) modelInput()!.value = "gpt-4.1";
  } else if (nextProv === "anthropic") {
    selectedPreset = "anthropic";
    if (baseUrlInput()) baseUrlInput()!.value = "https://api.anthropic.com";
    if (modelInput()) modelInput()!.value = "claude-sonnet-4-20250514";
  } else {
    selectedPreset = "ollama";
    if (baseUrlInput()) baseUrlInput()!.value = "http://127.0.0.1:11434/v1";
    if (modelInput()) modelInput()!.value = "qwen2.5:14b";
  }
  fetchedModels = [];
  byokStatus = { state: "idle", text: "" };
  renderFirstRunOnboardingUi();
}

function renderEnvStripAndTrackHints(probe: AgentEnvironmentProbe | null | undefined): void {
  const envStrip = document.getElementById("onboarding-env-strip");
  const chips: string[] = [];
  const local = pickBestLocalRuntime(probe);
  if (local) {
    chips.push(
      tf("onboarding.envLocalRuntime", {
        runtime: local.runtimeLabel,
        count: local.models.length,
      }),
    );
  }
  const presentKeys = (probe?.env_keys ?? []).filter((k) => k.present);
  for (const k of presentKeys.slice(0, 2)) {
    chips.push(tf("onboarding.envApiKey", { env: k.env_var }));
  }
  const installedClis = (probe?.external_clients ?? []).filter((c) => c.installed);
  for (const cli of installedClis.slice(0, 3)) {
    chips.push(tf("onboarding.envCli", { client: cli.label }));
  }

  if (envStrip) {
    if (chips.length > 0) {
      envStrip.hidden = false;
      envStrip.innerHTML = [
        `<span>${escapeHtml(t("onboarding.envDetectedPrefix"))}</span>`,
        ...chips.map(
          (label) =>
            `<span class="ks-onb-env-chip"><i class="ks-onb-env-dot" aria-hidden="true"></i>${escapeHtml(label)}</span>`,
        ),
      ].join("");
    } else {
      envStrip.hidden = true;
      envStrip.innerHTML = "";
    }
  }

  const builtinHintEl = document.getElementById("onboarding-track-builtin-hint");
  if (builtinHintEl) {
    if (local) {
      builtinHintEl.textContent = tf("onboarding.trackHintBuiltinLocal", {
        runtime: local.runtimeLabel,
        model: local.model,
      });
    } else if (presentKeys[0]) {
      builtinHintEl.textContent = tf("onboarding.trackHintBuiltinEnv", {
        env: presentKeys[0].env_var,
      });
    } else {
      builtinHintEl.textContent = "";
    }
  }

  const mcpHintEl = document.getElementById("onboarding-track-mcp-hint");
  if (mcpHintEl) {
    mcpHintEl.textContent =
      installedClis.length > 0
        ? tf("onboarding.trackHintMcpCli", {
            clients: installedClis
              .slice(0, 2)
              .map((c) => c.label)
              .join(" / "),
          })
        : "";
  }

  const bothHintEl = document.getElementById("onboarding-track-both-hint");
  if (bothHintEl) {
    bothHintEl.textContent =
      (local || presentKeys.length > 0) && installedClis.length > 0
        ? t("onboarding.trackHintBoth")
        : "";
  }

  const localBar = document.getElementById("onboarding-local-detect-bar");
  const localText = document.getElementById("onboarding-local-detect-text");
  if (localBar && localText) {
    if (local) {
      localBar.hidden = false;
      localText.textContent = tf("onboarding.localDetected", {
        runtime: local.runtimeLabel,
        count: local.models.length,
        model: local.model,
      });
    } else {
      localBar.hidden = true;
      localText.textContent = "";
    }
  }
}

function renderSummaryList(): void {
  const listEl = document.getElementById("onboarding-summary-list");
  if (!listEl) return;
  const byokReady = Boolean(wb.SNAP?.byok && isByokReady(wb.SNAP.byok));
  const eff = wb.SNAP?.byok?.effective_config;
  const builtinDetail = byokReady && eff
    ? tf("onboarding.summaryBuiltinReady", {
        provider: eff.provider,
        model: eff.model,
      })
    : t("onboarding.summaryBuiltinUnset");

  const permDetail = permissionDisplayLabel("agent", agentPermission);
  const mcpPermLabel = permissionDisplayLabel("mcp", mcpPermission);
  const mcpDetail =
    mcpStatus.state === "ok"
      ? tf("onboarding.summaryMcpChecked", { perm: mcpPermLabel })
      : copiedMcpClient
        ? `${tf("onboarding.summaryMcpConfigured", { client: clientDisplayLabel(copiedMcpClient) })} · ${mcpPermLabel}`
        : tf("onboarding.summaryMcpStandby", { perm: mcpPermLabel });

  const mcpReady = mcpStatus.state === "ok" || copiedMcpClient !== null || track !== "builtin";

  listEl.innerHTML = [
    `<div class="ks-onb-summary-row">
      <div class="ks-onb-summary-left">
        <i class="ks-onb-summary-dot ${byokReady ? "is-ready" : "is-skipped"}" aria-hidden="true"></i>
        <span class="ks-onb-summary-title">${escapeHtml(t("onboarding.summaryBuiltinTitle"))}</span>
      </div>
      <span class="ks-onb-summary-detail">${escapeHtml(builtinDetail)}</span>
    </div>`,
    `<div class="ks-onb-summary-row">
      <div class="ks-onb-summary-left">
        <i class="ks-onb-summary-dot is-ready" aria-hidden="true"></i>
        <span class="ks-onb-summary-title">${escapeHtml(t("onboarding.summaryAgentPermTitle"))}</span>
      </div>
      <span class="ks-onb-summary-detail">${escapeHtml(permDetail)}</span>
    </div>`,
    `<div class="ks-onb-summary-row">
      <div class="ks-onb-summary-left">
        <i class="ks-onb-summary-dot ${mcpReady ? "is-ready" : "is-skipped"}" aria-hidden="true"></i>
        <span class="ks-onb-summary-title">${escapeHtml(t("onboarding.summaryMcpTitle"))}</span>
      </div>
      <span class="ks-onb-summary-detail">${escapeHtml(mcpDetail)}</span>
    </div>`,
  ].join("");

  const hintEl = document.getElementById("onboarding-ready-project-hint");
  const finishBtn = document.getElementById("onboarding-finish-btn");
  const finishLabel = document.getElementById("onboarding-finish-label");
  const openProjBtn = document.getElementById("onboarding-finish-open-project-btn");
  const hasActiveProject = wb.SNAP?.has_active_project === true;

  if (hintEl) {
    if (hasActiveProject) {
      const proj =
        wb.SNAP?.projects?.find((p) => p.project_id === wb.SNAP?.active_project_id) ??
        wb.SNAP?.projects?.[0];
      hintEl.textContent = tf("onboarding.readyProjectPresentHint", {
        project: proj?.name || wb.SNAP?.active_project_id || "Project",
      });
    } else {
      hintEl.textContent = t("onboarding.readyProjectMissingHint");
    }
  }
  if (openProjBtn) {
    openProjBtn.hidden = hasActiveProject;
  }
  if (finishBtn) {
    finishBtn.classList.toggle("ks-modal-submit-btn", hasActiveProject);
    finishBtn.classList.toggle("ks-modal-cancel-btn", !hasActiveProject);
  }
  if (finishLabel) {
    finishLabel.textContent = hasActiveProject
      ? t("onboarding.finishEnterChatBtn")
      : t("onboarding.finishBtn");
  }
}

/** Syncs all dynamic attributes, labels, probes, presets, and summaries inside `#ks-first-run-onboarding`. */
export function renderFirstRunOnboardingUi(): void {
  const root = overlayEl();
  if (!root) return;

  root.setAttribute("data-onboarding-step", step);
  root.setAttribute("data-onboarding-active-track", track);

  const langBtn = document.getElementById("onboarding-lang-toggle-btn");
  if (langBtn) {
    langBtn.textContent = wb.currentLang === "zh" ? "EN" : "中文";
  }

  const stepOrder: readonly OnboardingStep[] = ["mode", "configure", "ready"];
  const activeStepIdx = stepOrder.indexOf(step);
  root.querySelectorAll<HTMLElement>("[data-onboarding-step-nav]").forEach((btn) => {
    const navStep = btn.dataset.onboardingStepNav as OnboardingStep | undefined;
    const idx = navStep ? stepOrder.indexOf(navStep) : -1;
    const isActive = navStep === step;
    const isDone = idx >= 0 && idx < activeStepIdx;
    btn.classList.toggle("active", isActive);
    btn.classList.toggle("is-done", isDone);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.onboardingPanel !== step;
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-track]").forEach((card) => {
    const isActive = card.dataset.onboardingTrack === track;
    card.classList.toggle("active", isActive);
    card.setAttribute("aria-checked", isActive ? "true" : "false");
  });

  renderEnvStripAndTrackHints(wb.agentEnvProbe);

  const subtabsEl = document.getElementById("onboarding-config-subtabs");
  const effectiveSubtab: OnboardingConfigureSubtab =
    track === "mcp" ? "mcp" : track === "builtin" ? "builtin" : subtab;
  if (subtabsEl) {
    subtabsEl.hidden = track !== "both";
    subtabsEl.setAttribute("data-active-onb-subtab", effectiveSubtab);
  }
  root.querySelectorAll<HTMLElement>("[data-onboarding-subtab]").forEach((btn) => {
    const isActive = btn.dataset.onboardingSubtab === effectiveSubtab;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  const builtinDot = document.getElementById("onboarding-subtab-builtin-dot");
  if (builtinDot) {
    builtinDot.classList.toggle("is-ready", Boolean(wb.SNAP?.byok && isByokReady(wb.SNAP.byok)));
  }
  const mcpDot = document.getElementById("onboarding-subtab-mcp-dot");
  if (mcpDot) {
    mcpDot.classList.toggle("is-ready", mcpStatus.state === "ok" || copiedMcpClient !== null);
  }

  const builtinPanel = document.getElementById("onboarding-builtin-panel");
  const mcpPanel = document.getElementById("onboarding-mcp-panel");
  if (builtinPanel) builtinPanel.hidden = effectiveSubtab !== "builtin";
  if (mcpPanel) mcpPanel.hidden = effectiveSubtab !== "mcp";

  const cfgTitle = document.getElementById("onboarding-config-title");
  const cfgSub = document.getElementById("onboarding-config-subtitle");
  if (cfgTitle) {
    cfgTitle.textContent =
      track === "both"
        ? t("onboarding.configBothTitle")
        : effectiveSubtab === "mcp"
          ? t("onboarding.configMcpTitle")
          : t("onboarding.configBuiltinTitle");
  }
  if (cfgSub) {
    cfgSub.textContent =
      track === "both"
        ? t("onboarding.configBothSubtitle")
        : effectiveSubtab === "mcp"
          ? t("onboarding.configMcpSubtitle")
          : t("onboarding.configBuiltinSubtitle");
  }

  root.querySelectorAll<HTMLElement>("[data-onboarding-preset]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.onboardingPreset === selectedPreset);
  });

  const provSeg = document.getElementById("onboarding-provider-seg");
  provSeg?.setAttribute("data-active-onb-provider", provider);
  root.querySelectorAll<HTMLElement>("[data-onboarding-provider]").forEach((btn) => {
    const isActive = btn.dataset.onboardingProvider === provider;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  const keyHintEl = document.getElementById("onboarding-apikey-hint");
  if (keyHintEl) {
    const curUrl = baseUrlInput()?.value.trim() ?? "";
    const envHit = wb.agentEnvProbe?.env_keys?.find((k) => k.provider === provider && k.present);
    if (isLoopbackBaseUrl(curUrl)) {
      keyHintEl.textContent = t("onboarding.apiKeyLocalHint");
    } else if (envHit) {
      keyHintEl.textContent = tf("onboarding.apiKeyEnvHint", { env: envHit.env_var });
    } else {
      keyHintEl.textContent = "";
    }
  }

  const modelsRow = document.getElementById("onboarding-fetched-models-row");
  if (modelsRow) {
    const activeModel = modelInput()?.value.trim() ?? "";
    if (fetchedModels.length > 0) {
      modelsRow.hidden = false;
      modelsRow.innerHTML = fetchedModels
        .slice(0, 12)
        .map(
          (m) =>
            `<button type="button" class="ks-onb-model-chip ${m === activeModel ? "active" : ""}" data-onboarding-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`,
        )
        .join("");
    } else {
      modelsRow.hidden = true;
      modelsRow.innerHTML = "";
    }
  }

  const byokStatusEl = document.getElementById("onboarding-byok-status");
  if (byokStatusEl) {
    byokStatusEl.setAttribute("data-state", byokStatus.state);
    byokStatusEl.textContent = byokStatus.text;
  }

  root.querySelectorAll<HTMLElement>("[data-onboarding-agent-perm]").forEach((btn) => {
    const isActive = btn.dataset.onboardingAgentPerm === agentPermission;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-checked", isActive ? "true" : "false");
  });
  const agentPermDesc = document.getElementById("onboarding-agent-perm-desc");
  if (agentPermDesc) {
    agentPermDesc.textContent = permissionDescriptionText("agent", agentPermission);
  }

  root.querySelectorAll<HTMLElement>("[data-onboarding-mcp-client]").forEach((btn) => {
    const isActive = btn.dataset.onboardingMcpClient === mcpClient;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });
  const mcpHintEl = document.getElementById("onboarding-mcp-client-hint");
  if (mcpHintEl) {
    mcpHintEl.textContent = t(mcpHintKeyForClient(mcpClient));
  }
  const mcpCodeEl = document.getElementById("onboarding-mcp-code");
  if (mcpCodeEl) {
    mcpCodeEl.textContent = resolveMcpCopyText(mcpClient, wb.SNAP);
  }
  const mcpStatusEl = document.getElementById("onboarding-mcp-status");
  if (mcpStatusEl) {
    mcpStatusEl.setAttribute("data-state", mcpStatus.state);
    mcpStatusEl.textContent = mcpStatus.text;
  }

  root.querySelectorAll<HTMLElement>("[data-onboarding-mcp-perm]").forEach((btn) => {
    const isActive = btn.dataset.onboardingMcpPerm === mcpPermission;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-checked", isActive ? "true" : "false");
  });
  const mcpPermDesc = document.getElementById("onboarding-mcp-perm-desc");
  if (mcpPermDesc) {
    mcpPermDesc.textContent = permissionDescriptionText("mcp", mcpPermission);
  }

  const step2PrimaryBtn = document.getElementById("onboarding-step2-primary-btn") as HTMLButtonElement | null;
  if (step2PrimaryBtn) {
    step2PrimaryBtn.disabled = busy;
  }
  const step2PrimaryLabel = document.getElementById("onboarding-step2-primary-label");
  if (step2PrimaryLabel) {
    if (effectiveSubtab === "builtin") {
      step2PrimaryLabel.textContent =
        track === "both" ? t("onboarding.saveAndNextSubtabBtn") : t("onboarding.saveContinueBtn");
    } else {
      step2PrimaryLabel.textContent = t("onboarding.continueReadyBtn");
    }
  }

  renderSummaryList();
}

async function refreshProbeForOnboarding(): Promise<void> {
  const probe = await probeAgentEnvironment();
  if (!probe) return;
  wb.agentEnvProbe = probe;
  wb.agentEnvProbeProjectRoot =
    wb.SNAP?.has_active_project === false ? null : (wb.SNAP?.active_project_root ?? "");

  if (!trackManuallyChosen && step === "mode") {
    track = resolveRecommendedOnboardingTrack(probe);
    subtab = track === "mcp" ? "mcp" : "builtin";
  }
  if (!mcpClientManuallyChosen) {
    mcpClient = resolveDefaultOnboardingMcpClient(probe);
  }
  const local = pickBestLocalRuntime(probe);
  if (
    local &&
    step === "mode" &&
    fetchedModels.length === 0 &&
    isLoopbackBaseUrl(baseUrlInput()?.value ?? "")
  ) {
    fetchedModels = [...local.models];
    if (baseUrlInput()) baseUrlInput()!.value = local.baseUrl;
    if (modelInput() && !wb.SNAP?.byok?.byok_configured) {
      modelInput()!.value = local.model;
    }
    selectedPreset = local.runtimeId === "lmstudio" ? "lmstudio" : "ollama";
  }
  renderFirstRunOnboardingUi();
}

async function fetchModelsForOnboarding(): Promise<void> {
  const baseUrl = baseUrlInput()?.value.trim() || "http://127.0.0.1:11434/v1";
  const apiKey = apiKeyInput()?.value.trim() || undefined;
  const currentModel = modelInput()?.value.trim() ?? "";
  const invoke = getTauriInvoke();
  if (!invoke) {
    const local = wb.agentEnvProbe?.local_runtimes?.find(
      (rt) => rt.reachable && rt.models.length > 0 && rt.base_url === baseUrl,
    );
    if (local) {
      fetchedModels = [...local.models];
      byokStatus = describeByokModelList(local.models, currentModel || local.models[0]!, wb.currentLang);
    } else {
      byokStatus = { state: "warn", text: t("onboarding.desktopOnlyWarn") };
    }
    renderFirstRunOnboardingUi();
    return;
  }

  byokStatus = { state: "pending", text: t("onboarding.fetchingModels") };
  renderFirstRunOnboardingUi();
  try {
    const models = (await invoke("byok_list_models", {
      draft: {
        scope: "global",
        provider,
        base_url: baseUrl,
        api_key: apiKey,
      },
    })) as string[];
    fetchedModels = Array.isArray(models) ? models : [];
    if (fetchedModels.length > 0 && !currentModel && modelInput()) {
      modelInput()!.value = fetchedModels[0]!;
    }
    byokStatus = describeByokModelList(
      fetchedModels,
      modelInput()?.value.trim() ?? "",
      wb.currentLang,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    byokStatus = { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) };
  }
  renderFirstRunOnboardingUi();
}

async function testConnectionForOnboarding(): Promise<void> {
  const baseUrl = baseUrlInput()?.value.trim() || "";
  const model = modelInput()?.value.trim() || "";
  const apiKey = apiKeyInput()?.value.trim() || "";
  const hasStoredApiKey = Boolean(wb.SNAP?.byok?.global_config?.api_key_set);
  const hasEnvApiKey = Boolean(
    wb.agentEnvProbe?.env_keys?.some((k) => k.provider === provider && k.present) ||
      wb.SNAP?.byok?.api_key_env_present,
  );
  const validation = validateOnboardingBuiltinForm({
    provider,
    baseUrl,
    model,
    apiKey,
    hasStoredApiKey,
    hasEnvApiKey,
    lang: wb.currentLang,
  });
  if (!validation.ok) {
    byokStatus = { state: "error", text: validation.message };
    renderFirstRunOnboardingUi();
    return;
  }

  const invoke = getTauriInvoke();
  if (!invoke) {
    byokStatus = { state: "warn", text: t("onboarding.desktopOnlyWarn") };
    renderFirstRunOnboardingUi();
    return;
  }

  byokStatus = { state: "pending", text: tf("onboarding.testingConnection", { model }) };
  renderFirstRunOnboardingUi();
  try {
    const result = (await invoke("byok_test_connection", {
      draft: {
        scope: "global",
        provider,
        base_url: baseUrl,
        api_key: apiKey || undefined,
      },
      model,
    })) as ByokConnectionTestResult;
    byokStatus = describeByokConnectionTest(result, model, wb.currentLang);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const prefix = wb.currentLang === "zh" ? "连接失败" : "Connection failed";
    byokStatus = { state: "error", text: describeByokHostError(msg, prefix, wb.currentLang) };
  }
  renderFirstRunOnboardingUi();
}

async function saveBuiltinAndAdvance(): Promise<void> {
  if (busy) return;
  const baseUrl = baseUrlInput()?.value.trim() || "";
  const model = modelInput()?.value.trim() || "";
  const apiKey = apiKeyInput()?.value.trim() || "";
  const hasStoredApiKey = Boolean(wb.SNAP?.byok?.global_config?.api_key_set);
  const hasEnvApiKey = Boolean(
    wb.agentEnvProbe?.env_keys?.some((k) => k.provider === provider && k.present) ||
      wb.SNAP?.byok?.api_key_env_present,
  );

  const validation = validateOnboardingBuiltinForm({
    provider,
    baseUrl,
    model,
    apiKey,
    hasStoredApiKey,
    hasEnvApiKey,
    lang: wb.currentLang,
  });
  if (!validation.ok) {
    byokStatus = { state: "error", text: validation.message };
    renderFirstRunOnboardingUi();
    return;
  }

  busy = true;
  byokStatus = { state: "pending", text: t("onboarding.savingBuiltin") };
  renderFirstRunOnboardingUi();

  try {
    const models = Array.from(new Set([model, ...fetchedModels.slice(0, 6)]));
    const byokRes = await callIpcResult("configure_byok_provider", {
      scope: "global",
      enabled: true,
      override_global: false,
      provider,
      model,
      models,
      base_url: baseUrl,
      api_key: apiKey || undefined,
    });
    if (byokRes.error) {
      byokStatus = { state: "error", text: byokRes.error };
      showToast(byokRes.error, "AGENT");
      return;
    }

    if (apiKeyInput()) {
      apiKeyInput()!.value = "";
    }

    if (wb.SNAP?.agent_permission !== agentPermission) {
      const permRes = await callIpcResult("set_agent_permission", { level: agentPermission });
      if (permRes.error) {
        byokStatus = { state: "error", text: permRes.error };
        showToast(permRes.error, "AGENT");
        return;
      }
    }

    byokStatus = { state: "ok", text: t("onboarding.builtinSavedToast") };
    syncByokSettingsAndRuntimeUi(true);
    renderAgentPanel();
    showToast(t("onboarding.builtinSavedToast"), "AGENT");

    if (track === "both") {
      subtab = "mcp";
    } else {
      step = "ready";
    }
  } finally {
    busy = false;
    renderFirstRunOnboardingUi();
  }
}

async function saveMcpAndAdvance(): Promise<void> {
  if (busy) return;
  busy = true;
  renderFirstRunOnboardingUi();
  try {
    if (wb.SNAP?.mcp_permission !== mcpPermission) {
      const permRes = await callIpcResult("set_mcp_permission", { level: mcpPermission });
      if (permRes.error) {
        mcpStatus = { state: "error", text: permRes.error };
        showToast(permRes.error, "MCP");
        return;
      }
    }
    step = "ready";
  } finally {
    busy = false;
    renderFirstRunOnboardingUi();
  }
}

async function runMcpSelfCheck(): Promise<void> {
  if (!getTauriInvoke()) {
    mcpStatus = { state: "warn", text: t("onboarding.desktopOnlyWarn") };
    renderFirstRunOnboardingUi();
    return;
  }
  mcpStatus = { state: "pending", text: t("onboarding.mcpCheckPending") };
  renderFirstRunOnboardingUi();
  const { error, result } = await callIpcResult("dispatch_builtin_mcp_rpc", {
    agent_name: "mcp:onboarding-check",
    rpc: buildMcpSelfCheckRpc(Date.now()),
  });
  const outcome = summarizeMcpSelfCheck(result, error);
  mcpStatus = outcome.ok
    ? { state: "ok", text: tf("onboarding.mcpCheckOk", { count: outcome.toolCount }) }
    : { state: "error", text: tf("onboarding.mcpCheckFailed", { message: outcome.message }) };
  renderFirstRunOnboardingUi();
}

/** Opens the first-run guided Agent setup overlay (`#ks-first-run-onboarding`). */
export function openFirstRunOnboarding(opts?: OpenFirstRunOnboardingOptions): void {
  const root = overlayEl();
  if (!root) return;
  if (opts?.resetToFirstStep !== false) {
    step = "mode";
  }
  if (opts?.source === "manual") {
    trackManuallyChosen = false;
    mcpClientManuallyChosen = false;
  }
  syncFormFromSnapshot(wb.SNAP);
  isOpen = true;
  root.hidden = false;
  root.setAttribute("data-open", "true");
  renderFirstRunOnboardingUi();
  void refreshProbeForOnboarding();
}

/** Closes the onboarding overlay and optionally writes `"completed"` or `"skipped"` persistence. */
export function closeFirstRunOnboarding(persistStatus?: "completed" | "skipped"): void {
  const root = overlayEl();
  if (persistStatus) {
    writeFirstRunOnboardingState(persistStatus, track);
  }
  isOpen = false;
  if (root) {
    root.hidden = true;
    root.setAttribute("data-open", "false");
  }
}

/** Dismisses the overlay as `"skipped"` when open; returns `false` if already closed. */
export function dismissFirstRunOnboarding(): boolean {
  if (!isOpen) return false;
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

/** Wires DOM event handlers inside `#ks-first-run-onboarding`. */
export function wireFirstRunOnboarding(nextDeps: FirstRunOnboardingDeps = {}): void {
  deps = nextDeps;
  const root = overlayEl();
  if (!root || root.dataset.onbWired === "true") return;
  root.dataset.onbWired = "true";

  document.getElementById("onboarding-lang-toggle-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const nextLang: LangCode = wb.currentLang === "zh" ? "en" : "zh";
    deps.onSwitchLanguage?.(nextLang);
    renderFirstRunOnboardingUi();
  });

  const handleSkip = (ev: Event) => {
    ev.stopPropagation();
    dismissFirstRunOnboarding();
  };
  document.getElementById("onboarding-skip-btn")?.addEventListener("click", handleSkip);
  document.getElementById("onboarding-step1-skip-btn")?.addEventListener("click", handleSkip);
  document.getElementById("onboarding-step2-skip-btn")?.addEventListener("click", handleSkip);

  root.querySelectorAll<HTMLElement>("[data-onboarding-step-nav]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const target = btn.dataset.onboardingStepNav as OnboardingStep | undefined;
      if (!target) return;
      step = target;
      renderFirstRunOnboardingUi();
    });
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-track]").forEach((card) => {
    card.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const nextTrack = card.dataset.onboardingTrack as OnboardingAgentTrack | undefined;
      if (!nextTrack) return;
      track = nextTrack;
      trackManuallyChosen = true;
      subtab = nextTrack === "mcp" ? "mcp" : "builtin";
      renderFirstRunOnboardingUi();
    });
  });

  document.getElementById("onboarding-step1-next-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    step = "configure";
    subtab = track === "mcp" ? "mcp" : "builtin";
    renderFirstRunOnboardingUi();
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-subtab]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const nextSub = btn.dataset.onboardingSubtab as OnboardingConfigureSubtab | undefined;
      if (!nextSub) return;
      subtab = nextSub;
      renderFirstRunOnboardingUi();
    });
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-preset]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const presetId = btn.dataset.onboardingPreset as OnboardingPresetId | undefined;
      if (presetId) applyPreset(presetId);
    });
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-provider]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      applyProviderProtocol(normalizePiProvider(btn.dataset.onboardingProvider));
    });
  });

  document.getElementById("onboarding-apply-local-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const local = pickBestLocalRuntime(wb.agentEnvProbe);
    if (!local) return;
    provider = "openai-compatible";
    selectedPreset = local.runtimeId === "lmstudio" ? "lmstudio" : "ollama";
    fetchedModels = [...local.models];
    if (baseUrlInput()) baseUrlInput()!.value = local.baseUrl;
    if (modelInput()) modelInput()!.value = local.model;
    byokStatus = {
      state: "ok",
      text: tf("onboarding.localAppliedStatus", {
        runtime: local.runtimeLabel,
        model: local.model,
      }),
    };
    renderFirstRunOnboardingUi();
  });

  baseUrlInput()?.addEventListener("input", () => {
    selectedPreset = inferPresetFromEndpoint(provider, baseUrlInput()?.value ?? "");
    if (byokStatus.state === "error") byokStatus = { state: "idle", text: "" };
    renderFirstRunOnboardingUi();
  });
  modelInput()?.addEventListener("input", () => {
    if (byokStatus.state === "error") byokStatus = { state: "idle", text: "" };
    renderFirstRunOnboardingUi();
  });
  apiKeyInput()?.addEventListener("input", () => {
    if (byokStatus.state === "error") byokStatus = { state: "idle", text: "" };
  });

  document.getElementById("onboarding-fetched-models-row")?.addEventListener("click", (ev) => {
    const chip = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-onboarding-pick-model]");
    const picked = chip?.dataset.onboardingPickModel;
    if (!picked) return;
    ev.stopPropagation();
    if (modelInput()) modelInput()!.value = picked;
    renderFirstRunOnboardingUi();
  });

  document.getElementById("onboarding-fetch-models-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void fetchModelsForOnboarding();
  });
  document.getElementById("onboarding-test-connection-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void testConnectionForOnboarding();
  });
  document.getElementById("onboarding-open-full-byok-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeFirstRunOnboarding("skipped");
    deps.onOpenFullByokSettings?.();
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-agent-perm]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      agentPermission = normalizeAgentPermission(btn.dataset.onboardingAgentPerm);
      renderFirstRunOnboardingUi();
    });
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-mcp-client]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const nextClient = btn.dataset.onboardingMcpClient as OnboardingMcpClientId | undefined;
      if (!nextClient) return;
      mcpClient = nextClient;
      mcpClientManuallyChosen = true;
      renderFirstRunOnboardingUi();
    });
  });

  document.getElementById("onboarding-copy-mcp-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const snippet = resolveMcpCopyText(mcpClient, wb.SNAP);
    try {
      await navigator.clipboard?.writeText(snippet);
    } catch {
      // Clipboard may be unavailable in headless environments
    }
    copiedMcpClient = mcpClient;
    const copyLabel = document.getElementById("onboarding-copy-mcp-label");
    if (copyLabel) {
      copyLabel.textContent = t("onboarding.copiedLabel");
      if (copyFlashTimer) clearTimeout(copyFlashTimer);
      copyFlashTimer = setTimeout(() => {
        copyFlashTimer = null;
        if (copyLabel) copyLabel.textContent = t("agent.copyCmd");
      }, 1500);
    }
    showToast(t("agent.copied"), "MCP");
    renderFirstRunOnboardingUi();
  });

  document.getElementById("onboarding-mcp-selfcheck-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void runMcpSelfCheck();
  });

  root.querySelectorAll<HTMLElement>("[data-onboarding-mcp-perm]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      mcpPermission = normalizeMcpPermission(btn.dataset.onboardingMcpPerm);
      renderFirstRunOnboardingUi();
    });
  });

  document.getElementById("onboarding-step2-back-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (track === "both" && subtab === "mcp") {
      subtab = "builtin";
    } else {
      step = "mode";
    }
    renderFirstRunOnboardingUi();
  });

  document.getElementById("onboarding-step2-primary-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const effectiveSubtab: OnboardingConfigureSubtab =
      track === "mcp" ? "mcp" : track === "builtin" ? "builtin" : subtab;
    if (effectiveSubtab === "builtin") {
      void saveBuiltinAndAdvance();
    } else {
      void saveMcpAndAdvance();
    }
  });

  document.getElementById("onboarding-step3-back-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    step = "configure";
    renderFirstRunOnboardingUi();
  });

  document.getElementById("onboarding-finish-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeFirstRunOnboarding("completed");
    if (wb.SNAP?.has_active_project === true && wb.SNAP?.byok && isByokReady(wb.SNAP.byok)) {
      setRightPanelView("agent");
      setStageMode("preview");
    }
  });

  document.getElementById("onboarding-finish-open-project-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeFirstRunOnboarding("completed");
    deps.onOpenCreateProject?.();
  });
}

/** Resets module-private wizard state between unit tests. */
export function resetFirstRunOnboardingRuntimeForTest(): void {
  if (copyFlashTimer) {
    clearTimeout(copyFlashTimer);
    copyFlashTimer = null;
  }
  deps = {};
  isOpen = false;
  hasEvaluatedAutoOpen = false;
  step = "mode";
  track = "builtin";
  trackManuallyChosen = false;
  subtab = "builtin";
  provider = "openai-compatible";
  selectedPreset = "ollama";
  agentPermission = "confirm_risky";
  mcpPermission = "allow_writes";
  mcpClient = "prompt";
  mcpClientManuallyChosen = false;
  fetchedModels = [];
  byokStatus = { state: "idle", text: "" };
  mcpStatus = { state: "idle", text: "" };
  copiedMcpClient = null;
  busy = false;
}
