import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { useMenuHoverPill } from "#hooks/useMenuHoverPill";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { pickBestLocalRuntime } from "../agent/agentOnboardingModel.ts";
import {
  currentEmbeddingChoice,
  embeddingSetupStore,
  refreshEmbeddingSetup,
} from "../agent/embeddingSetup.ts";
import {
  advanceOnboardingStep,
  applyOnboardingLocalRuntime,
  applyOnboardingPreset,
  applyOnboardingProviderProtocol,
  continueOnboardingSearch,
  copyOnboardingMcpSnippet,
  dismissFirstRunOnboarding,
  editOnboardingSection,
  fetchModelsForOnboarding,
  finishOnboardingEnterWorkbench,
  finishOnboardingOpenProject,
  firstRunOnboardingStore,
  isOnboardingBuiltinSaved,
  ONBOARDING_TRACK_ORDER,
  onboardingCredentials,
  openFullByokSettingsFromOnboarding,
  openSemanticSettings,
  refreshProbeForOnboarding,
  runMcpSelfCheck,
  saveBuiltinAndAdvance,
  saveMcpAndAdvance,
  selectOnboardingTrack,
  setOnboardingAgentPermission,
  setOnboardingApiKey,
  setOnboardingBaseUrl,
  setOnboardingMcpClient,
  setOnboardingMcpPermission,
  setOnboardingModel,
  setOnboardingSubtab,
  switchOnboardingLanguage,
  testConnectionForOnboarding,
  toggleOnboardingApiKeyVisible,
  transitionOnboardingStep,
} from "../agent/firstRunOnboarding.ts";
import {
  isLoopbackBaseUrl,
  resolveOnboardingMcpExternalStatus,
  ONBOARDING_MCP_CLIENTS,
  ONBOARDING_PROVIDER_PRESETS,
  ONBOARDING_STEP_ORDER,
  resolveOnboardingPresetEnvVar,
  resolveReadyHeroTargets,
  type OnboardingAgentTrack,
  type OnboardingConfigureSubtab,
  type OnboardingMcpClientId,
  type OnboardingStep,
} from "../agent/firstRunOnboardingModel.ts";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { isNativeTauriWindow } from "../core/ipc.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { normalizePiProvider } from "../settings/byokSettings.ts";
import { resolveModelProviderBrand } from "../settings/modelProviderBrand.ts";
import { pluginsSettingsStore } from "../settings/pluginManager.ts";
import { buildMcpClientSnippet } from "../tray/trayModel.ts";
import { AgentBrandLogo, ModelProviderLogo } from "./AgentBrandLogo.tsx";
import { OnboardingReadyHero } from "./OnboardingReadyHero.tsx";
import { CopyFeedback } from "./CopyFeedback.tsx";
import { useHudStore } from "./useHudStore.ts";
import { useOnboardingTrackMotion } from "./useOnboardingTrackMotion.ts";

const STEP_LABELS: Record<OnboardingStep, string> = {
  mode: "onboarding.stepMode",
  configure: "onboarding.stepConfigure",
  search: "onboarding.stepSearch",
  ready: "onboarding.stepReady",
};

const TRACKS = {
  mcp: { icon: "plug", title: "onboarding.trackMcpTitle", desc: "onboarding.trackMcpDesc" },
  builtin: { icon: "robot", title: "onboarding.trackBuiltinTitle", desc: "onboarding.trackBuiltinDesc" },
  both: { icon: "vault", title: "onboarding.trackBothTitle", desc: "onboarding.trackBothDesc" },
} as const;

const AGENT_PERMS: ReadonlyArray<{ id: string; labelKey: string; recommended?: boolean }> = [
  { id: "read_only", labelKey: "onboarding.permReadOnly" },
  { id: "confirm_writes", labelKey: "onboarding.permConfirmWrites" },
  { id: "confirm_risky", labelKey: "onboarding.permConfirmRisky", recommended: true },
  { id: "autonomous", labelKey: "onboarding.permAutonomous" },
];

const MCP_PERMS: ReadonlyArray<{ id: string; labelKey: string; recommended?: boolean }> = [
  { id: "read_only", labelKey: "onboarding.mcpPermReadOnly" },
  { id: "confirm_writes", labelKey: "onboarding.mcpPermConfirmWrites", recommended: true },
  { id: "allow_writes", labelKey: "onboarding.mcpPermAllowWrites" },
];

function mcpHintTextForClient(client: OnboardingMcpClientId, lang: "zh" | "en"): string {
  const found = ONBOARDING_MCP_CLIENTS.find((c) => c.id === client);
  if (!found) {
    return lang === "zh" ? "发给 AI Agent 自动完成 MCP 接入" : "Send to your AI Agent for automatic MCP setup";
  }
  return lang === "zh" ? found.hintZh : found.hintEn;
}

function clientDisplayLabel(client: OnboardingMcpClientId, lang: "zh" | "en"): string {
  const found = ONBOARDING_MCP_CLIENTS.find((c) => c.id === client);
  if (!found) return client;
  return lang === "zh" ? found.labelZh : found.labelEn;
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
      return t("onboarding.mcpPermReadOnly");
    case "confirm_writes":
      return t("onboarding.mcpPermConfirmWrites");
    case "allow_writes":
    default:
      return t("onboarding.mcpPermAllowWrites");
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

function resolveAsideEditorialCopy(
  currentStep: OnboardingStep,
  track: OnboardingAgentTrack,
  effectiveSubtab: OnboardingConfigureSubtab,
): { kickerKey: string; headlineKey: string; copyKey?: string } {
  if (currentStep === "mode") {
    return {
      kickerKey: "onboarding.asideKickerMode",
      headlineKey: "onboarding.asideHeadlineMode",
      copyKey: "onboarding.asideCopyMode",
    };
  }
  if (currentStep === "search") {
    return {
      kickerKey: "onboarding.asideKickerSearch",
      headlineKey: "onboarding.asideHeadlineSearch",
      copyKey: "onboarding.asideCopySearch",
    };
  }
  if (currentStep === "ready") {
    return {
      kickerKey: "onboarding.asideKickerReady",
      headlineKey: "onboarding.asideHeadlineReady",
    };
  }
  if (track === "both") {
    return {
      kickerKey: "onboarding.asideKickerConfigureBoth",
      headlineKey: "onboarding.asideHeadlineBoth",
      copyKey: "onboarding.asideCopyBoth",
    };
  }
  if (effectiveSubtab === "mcp") {
    return {
      kickerKey: "onboarding.asideKickerConfigureMcp",
      headlineKey: "onboarding.asideHeadlineMcp",
      copyKey: "onboarding.asideCopyMcp",
    };
  }
  return {
    kickerKey: "onboarding.asideKickerConfigureBuiltin",
    headlineKey: "onboarding.asideHeadlineBuiltin",
    copyKey: "onboarding.asideCopyBuiltin",
  };
}

const SUMMARY_SECTIONS = {
  builtin: { subtab: "builtin", title: "onboarding.summaryBuiltinTitle" },
  "agent-perm": { subtab: "builtin", title: "onboarding.summaryAgentPermTitle" },
  mcp: { subtab: "mcp", title: "onboarding.summaryMcpTitle" },
  "mcp-perm": { subtab: "mcp", title: "onboarding.summaryMcpPermTitle" },
  search: { subtab: null, title: "onboarding.stepSearch" },
} as const;

function SummaryRow({ section, icon, detail }: {
  section: keyof typeof SUMMARY_SECTIONS;
  icon: ReactNode;
  detail: string;
}) {
  const { subtab, title } = SUMMARY_SECTIONS[section];
  return (
    <button
      type="button"
      className="ks-onb-summary-row"
      data-onboarding-edit-section={section}
      onClick={(ev) => {
        ev.stopPropagation();
        if (subtab) editOnboardingSection(subtab);
        else transitionOnboardingStep("search");
      }}
    >
      <span className="ks-onb-summary-left">
        {icon}
        <span className="ks-onb-summary-title">{t(title)}</span>
      </span>
      <span className="ks-onb-summary-right">
        <span className="ks-onb-summary-detail" aria-live={section === "search" ? "polite" : undefined}>{detail}</span>
        <span className="ks-onb-summary-edit">{t("onboarding.summaryEditAction")}</span>
      </span>
    </button>
  );
}

function useSearchSetup() {
  const setup = useStore(embeddingSetupStore);
  useStore(pluginsSettingsStore, s => s.revision);
  const choice = currentEmbeddingChoice();
  const service = choice === "service";
  const ready = setup.loaded && setup.model === "ready";
  const active = choice === "builtin" && ready;
  const downloading = setup.model === "downloading" && setup.loaded && !setup.error;
  return { ...setup, choice, service, ready, active, downloading };
}

function SearchSummaryRow() {
  const { service, active, busy, downloading, error, loaded, choice } = useSearchSetup();
  const detail = service ? "onboarding.searchService"
    : downloading ? "onboarding.searchDownloading"
    : busy ? "onboarding.searchPreparing"
    : active ? "onboarding.searchEnabled"
    : (loaded && error) || choice === "builtin" ? "onboarding.searchFailed"
    : "embedding.keywords";
  return (
    <SummaryRow section="search" icon={<Icon name="search" className="ks-onb-summary-icon" />} detail={t(detail)} />
  );
}

function SearchSetup() {
  const { loaded, model, busy, error, allowed, choice, service, ready, active, downloading } = useSearchSetup();
  const customDisabled = !service && choice !== "builtin" && readHostSemanticSettings(wb.pluginHost).provider !== "builtin";
  const preview = !isNativeTauriWindow();
  const pending = busy || downloading;
  const canChoose = !preview && !service && !pending;
  const retry = model === "offline" || Boolean(error);
  const primary = !canChoose || active ? "continue" : ready ? "cached" : "download";
  const secondary = choice === "builtin" || (retry && allowed) ? "keywords" : "later";
  const label = primary === "continue" ? "onboarding.continueBtn"
    : !loaded && error ? "onboarding.searchCheckAgain"
    : primary === "cached" ? "embedding.enable"
    : retry ? "embedding.retryEnable" : "embedding.downloadEnable";
  const status = service ? "embedding.serviceActive"
    : preview ? "onboarding.searchDesktop"
    : downloading ? "embedding.downloading"
    : busy ? "onboarding.searchPreparing"
    : !loaded ? error ? "onboarding.searchUnavailable" : "onboarding.searchChecking"
    : active ? "onboarding.searchEnabled"
    : ready ? "embedding.ready"
    : "embedding.size";

  return (
    <div className="ks-onb-panel-inner" data-embedding-choice={choice} data-embedding-model-state={model}>
      <div className="ks-onb-head ks-onb-stagger-1">
        <h2 className="ks-onb-title" id="onboarding-search-title">
          {t(active || service ? "onboarding.searchOnTitle" : "embedding.title")}
        </h2>
        <p className="ks-onb-subtitle">{t(customDisabled ? "onboarding.searchCustomDisabled" : "embedding.hint")}</p>
      </div>
      <div className="ks-onb-search ks-onb-stagger-2">
        {!service && (
          <dl className="ks-onb-search-comparison">
            <div>
              <dt>
                <Icon name="sparkles" />
                {t("onboarding.searchOn")}
                {!active && <span>{t("embedding.recommended")}</span>}
              </dt>
              <dd>{t("onboarding.searchOnHint")}</dd>
            </div>
            <div>
              <dt><Icon name="search" />{t("onboarding.searchOff")}</dt>
              <dd>{t(secondary === "keywords" ? "onboarding.searchDisableHint" : "onboarding.searchOffHint")}</dd>
            </div>
          </dl>
        )}
        <div className="ks-onb-probe-bar">
          <span className="ks-onb-status-line" role="status"
            data-state={service || active ? "ok" : pending ? "pending" : "idle"}>
            {t(status)}
          </span>
          <button type="button" className="ks-onb-inline-action" id="onboarding-search-customize-btn"
            aria-haspopup="dialog" onClick={openSemanticSettings}>
            <Icon name="plug" className="ks-onb-btn-icon" />
            {t("onboarding.searchCustomize")}
          </button>
        </div>
        {canChoose && loaded && retry && !active && (
          <div className="ks-onb-status-line" data-state="warn" role="alert">{t("onboarding.searchFailed")}</div>
        )}
      </div>
      <div className="ks-onb-footer ks-onb-stagger-3">
        <div className="ks-onb-footer-inner">
          <button type="button" className="ks-onb-btn-secondary" id="onboarding-step3-back-btn"
            onClick={() => transitionOnboardingStep("configure")}>
            <Icon name="arrowLeft" className="ks-onb-btn-icon" />
            {t("onboarding.backBtn")}
          </button>
          <div className="ks-onb-footer-actions">
            {canChoose && (
              <button type="button" className="ks-modal-cancel-btn" id="onboarding-step3-skip-btn"
                data-embedding-action={secondary} onClick={() => void continueOnboardingSearch(secondary)}>
                {t(secondary === "keywords" ? "onboarding.searchDisable" : "embedding.later")}
              </button>
            )}
            <button type="button" className="ks-modal-submit-btn" id="onboarding-step3-primary-btn"
              data-embedding-action={primary} disabled={canChoose && !loaded && !error}
              onClick={() => {
                if (canChoose && !loaded) void refreshEmbeddingSetup();
                else void continueOnboardingSearch(primary);
              }}>
              {t(label)}
              <Icon name="arrowRight" className="ks-onb-btn-icon" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function FirstRunOnboardingIsland({ container }: { container?: HTMLElement | null }) {
  const s = useStore(firstRunOnboardingStore);
  const storeSnap = useHudStore((st) => st.snapshot);
  const hudLang = useHudStore((st) => st.lang);
  const snap = storeSnap ?? wb.SNAP;
  const lang = wb.currentLang ?? hudLang;

  const sectionRef = useRef<HTMLElement>(null);
  const apiKeyInputRef = useRef<HTMLInputElement>(null);
  const trackListRef = useRef<HTMLDivElement>(null);
  const mcpTabsRef = useRef<HTMLDivElement>(null);
  const mcpCodeRef = useRef<HTMLElement>(null);
  const mcpTabSliderRef = useRef<HTMLSpanElement>(null);
  const presetsRef = useRef<HTMLDivElement>(null);
  const presetSliderRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = sectionRef.current;
    if (!root) return;
    const activePanel = root.querySelector<HTMLElement>(`[data-onboarding-panel="${s.step}"]`);
    const scroller = activePanel?.querySelector<HTMLElement>(".ks-onb-panel-scroll");
    if (scroller) scroller.scrollTop = 0;
  }, [s.step]);

  const effectiveSubtabPre: OnboardingConfigureSubtab =
    s.track === "mcp" ? "mcp" : s.track === "builtin" ? "builtin" : s.subtab;
  const overlayShown = s.isOpen || s.closing;
  const modeVisible = overlayShown && s.step === "mode";
  const isReadyStepShown = overlayShown && s.step === "ready";
  useMenuHoverPill(trackListRef, {
    enabled: modeVisible,
    itemSelector: ".ks-onb-track-card",
    trackFocus: false,
  });
  useSlidingTabIndicator(
    trackListRef,
    { isVisible: modeVisible, activeSelector: '[role="radio"][aria-checked="true"]', axis: "y" },
    [s.track, lang, s.renderTick],
  );
  const trackCanvas = useOnboardingTrackMotion(
    s.isOpen && s.step === "mode",
    ONBOARDING_TRACK_ORDER.indexOf(s.track),
  );

  useEffect(() => {
    if (!isReadyStepShown || typeof window === "undefined") return;
    const handleFocus = () => {
      void refreshProbeForOnboarding({ silent: true });
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [isReadyStepShown]);
  const mcpVisible = overlayShown && s.step === "configure" && effectiveSubtabPre === "mcp";
  const builtinVisible = overlayShown && s.step === "configure" && effectiveSubtabPre === "builtin";
  const langForLayout = wb.currentLang ?? hudLang;

  useEffect(() => {
    if (mcpVisible && s.copyFailed && mcpCodeRef.current) {
      window.getSelection()?.selectAllChildren(mcpCodeRef.current);
    }
  }, [mcpVisible, s.copyFailed]);

  useSlidingTabIndicator(
    mcpTabsRef,
    {
      isVisible: mcpVisible,
      sliderRef: mcpTabSliderRef,
      activeSelector: '[data-onboarding-mcp-client][aria-selected="true"]',
      axis: "both",
    },
    [mcpVisible, s.mcpClient, langForLayout, s.renderTick],
  );

  useSlidingTabIndicator(
    presetsRef,
    {
      isVisible: builtinVisible,
      sliderRef: presetSliderRef,
      activeSelector: ".ks-onb-preset-btn.active",
      axis: "both",
    },
    [builtinVisible, s.selectedPreset, langForLayout, s.renderTick],
  );

  const targetEl = container ?? (typeof document !== "undefined" ? document.body : null);
  if (!targetEl) return null;

  const activeStepIdx = Math.max(0, ONBOARDING_STEP_ORDER.indexOf(s.step));
  const effectiveSubtab: OnboardingConfigureSubtab =
    s.track === "mcp" ? "mcp" : s.track === "builtin" ? "builtin" : s.subtab;

  const byokReady = Boolean(snap?.byok && isByokReady(snap.byok));
  const builtinSaved = isOnboardingBuiltinSaved(s);
  const builtinPending = s.busy || s.fetchingModels || s.testingConnection;
  const connection = builtinSaved && !snap?.byok?.project_override_enabled ? s.connection : "untested";
  const verified = connection === "verified";
  const mcpServiceReady = s.mcpStatus.state === "ok";
  const editorial = resolveAsideEditorialCopy(s.step, s.track, effectiveSubtab);

  const eff = snap?.byok?.effective_config;
  const activeModel = s.step === "ready" && byokReady && eff?.model ? eff.model : s.model.trim();
  const hasBuiltin = s.track !== "mcp";
  const hasMcp = s.track !== "builtin";
  const showBuiltinSpec = hasBuiltin || (s.step !== "ready" && byokReady);
  const showMcpSpec = hasMcp || (s.step !== "ready" && (mcpServiceReady || s.copiedMcpClient !== null));
  const trackModeLabel =
    s.track === "mcp"
      ? t("onboarding.topoModeMcp")
      : s.track === "builtin"
        ? t("onboarding.topoModeBuiltin")
        : t("onboarding.topoModeBoth");
  const builtinTopoMeta = activeModel;
  const permTopoMeta = tf("onboarding.topoPermSummary", {
    perm:
      effectiveSubtab === "mcp" || s.track === "mcp"
        ? permissionDisplayLabel("mcp", s.mcpPermission)
        : permissionDisplayLabel("agent", s.agentPermission),
  });

  const probe = wb.agentEnvProbe;
  const local = pickBestLocalRuntime(probe);
  const presentKeys = (probe?.env_keys ?? []).filter((k) => k.present);
  const installedClis = (probe?.external_clients ?? []).filter((c) => c.installed);
  const installedIds = new Set(installedClis.map((c) => c.id));
  const externalMcpStatus = resolveOnboardingMcpExternalStatus({
    probe,
    copiedMcpClient: s.copiedMcpClient,
    liveMcpAgent: snap?.system_tray?.last_mcp_agent,
  });
  const configuredClientList = externalMcpStatus.clientIds;
  const configuredIds = new Set<string>(configuredClientList);
  const visibleDetectedClis = installedClis.slice(0, 10);
  const overflowDetectedCount = Math.max(0, installedClis.length - visibleDetectedClis.length);
  const orderedMcpClients = [...ONBOARDING_MCP_CLIENTS].sort((a, b) => {
    const rank = (c: (typeof ONBOARDING_MCP_CLIENTS)[number]) =>
      c.id === "prompt"
        ? 0
        : configuredIds.has(c.id)
          ? 1
          : installedIds.has(c.id)
            ? 2
            : 3;
    return rank(a) - rank(b);
  });
  const readyHeroTargets = resolveReadyHeroTargets({
    track: s.track,
    copiedMcpClient: s.copiedMcpClient,
    configuredClientIds: configuredClientList,
  });
  const readyHeroLinked =
    (s.track === "mcp" || (byokReady && verified)) &&
    (s.track === "builtin" || externalMcpStatus.state === "connected");
  const mcpExternalReady =
    externalMcpStatus.state === "configured" || externalMcpStatus.state === "connected";
  const mcpReadyStage = mcpServiceReady;
  const mcpReadySummary = mcpExternalReady;

  const trackHints = {
    mcp: "",
    builtin: local
      ? tf("onboarding.trackHintBuiltinLocal", { runtime: local.runtimeLabel, model: local.model })
      : presentKeys[0]
        ? tf("onboarding.trackHintBuiltinEnv", { env: presentKeys[0].env_var })
        : "",
    both: (local || presentKeys.length > 0) && installedClis.length > 0
      ? t("onboarding.trackHintBoth")
      : "",
  };

  const { envVar, placeholder } = onboardingCredentials(s);
  const apiKeyHintText = isLoopbackBaseUrl(s.baseUrl.trim())
    ? t("onboarding.apiKeyLocalHint")
    : envVar
      ? tf("onboarding.apiKeyEnvHint", { env: envVar })
      : "";

  const cfgTitle =
    s.track === "both"
      ? t("onboarding.configBothTitle")
      : effectiveSubtab === "mcp"
        ? t("onboarding.configMcpTitle")
        : t("onboarding.configBuiltinTitle");
  const cfgSubtitle =
    s.track === "both"
      ? t("onboarding.configBothSubtitle")
      : effectiveSubtab === "mcp"
        ? t("onboarding.configMcpSubtitle")
        : t("onboarding.configBuiltinSubtitle");

  const step2PrimaryLabel = effectiveSubtab === "builtin" && s.track === "both"
    ? t("onboarding.saveAndNextSubtabBtn")
    : t("onboarding.saveContinueBtn");

  const builtinBrand =
    byokReady && eff
      ? resolveModelProviderBrand({
          model: eff.model,
          baseUrl: eff.base_url,
          provider: eff.provider,
        })
      : null;
  const connectionLabel = verified
    ? t("onboarding.connectionVerified")
    : connection === "failed"
      ? t("onboarding.connectionFailed")
      : t("onboarding.connectionUntested");
  const builtinSummaryDetail =
    byokReady && eff
      ? tf("onboarding.summaryBuiltinReady", {
          connection: connectionLabel,
          model: eff.model,
        })
      : t("onboarding.summaryBuiltinUnset");
  const discoveredClientsLabel = configuredClientList
    .slice(0, 3)
    .map((id) => clientDisplayLabel(id, lang))
    .join(lang === "zh" ? "、" : ", ");
  const mcpSummaryDetail =
    externalMcpStatus.state === "connected" && externalMcpStatus.clientId
      ? tf("onboarding.summaryMcpConnected", {
          clients: clientDisplayLabel(externalMcpStatus.clientId, lang),
        })
      : externalMcpStatus.state === "configured"
        ? tf("onboarding.summaryMcpDetected", { clients: discoveredClientsLabel })
        : externalMcpStatus.state === "copied" && externalMcpStatus.clientId
          ? tf("onboarding.summaryMcpConfigured", {
              client: clientDisplayLabel(externalMcpStatus.clientId, lang),
            })
          : mcpServiceReady
            ? t("onboarding.summaryMcpServiceChecked")
            : t("onboarding.summaryMcpStandby");

  const hasActiveProject = snap?.has_active_project === true;
  const activeProject =
    snap?.projects?.find((p) => p.project_id === snap?.active_project_id) ?? snap?.projects?.[0];
  const readyProjectHint = hasActiveProject
    ? tf("onboarding.readyProjectPresentHint", {
        project: activeProject?.name || snap?.active_project_id || "Project",
      })
    : t("onboarding.readyProjectMissingHint");

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLElement>) => {
    if (!s.isOpen || ev.defaultPrevented || isImeKey(ev.nativeEvent)) return;
    const target = ev.target as HTMLElement | null;
    const inField = Boolean(target?.closest?.("input, textarea, select"));

    if (s.step === "mode" && !inField) {
      const forward = ev.key === "ArrowDown" || ev.key === "ArrowRight";
      const backward = ev.key === "ArrowUp" || ev.key === "ArrowLeft";
      if (forward || backward) {
        ev.preventDefault();
        const count = ONBOARDING_TRACK_ORDER.length;
        const index = (ONBOARDING_TRACK_ORDER.indexOf(s.track) + (forward ? 1 : -1) + count) % count;
        const next = ONBOARDING_TRACK_ORDER[index]!;
        selectOnboardingTrack(next);
        target?.closest(".ks-onb-track-list")
          ?.querySelector<HTMLButtonElement>(`[data-onboarding-track="${next}"]`)
          ?.focus();
        return;
      }
      if (ev.key === "Enter" && ((ev.metaKey || ev.ctrlKey) || !target?.closest?.("button"))) {
        ev.preventDefault();
        setOnboardingSubtab(s.track === "mcp" ? "mcp" : "builtin");
        advanceOnboardingStep("configure");
        return;
      }
    }

    if (s.step === "configure" && (ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      if (effectiveSubtab === "builtin") {
        void saveBuiltinAndAdvance();
      } else {
        void saveMcpAndAdvance();
      }
    }
  };

  return createPortal(
    <section
      ref={sectionRef}
      className="ks-onboarding-overlay"
      id="ks-first-run-onboarding"
      data-react-island="first-run-onboarding"
      data-open={s.isOpen ? "true" : "false"}
      data-closing={s.closing ? "true" : undefined}
      data-onboarding-layout="fullscreen-editorial"
      data-onboarding-dir={s.stepDirection}
      data-onboarding-step={s.step}
      style={{ "--onb-step-index": activeStepIdx, "--onb-step-count": ONBOARDING_STEP_ORDER.length } as CSSProperties}
      data-onboarding-active-track={s.track}
      data-onboarding-active-subtab={effectiveSubtab}
      data-mcp-external-state={externalMcpStatus.state}
      hidden={!s.visible}
      role="region"
      aria-labelledby="onboarding-heading"
      onKeyDown={handleKeyDown}
    >
      <header className="ks-onb-topbar" data-tauri-drag-region="deep">
        <div className="ks-onb-topbar-left">
          <span
            className="brand-pill brand-logo-text"
            data-brand-wordmark="optima-flared-humanist"
            aria-label="KEYSTAVE"
          >
            <Icon name="brandWordmark" />
            <span className="ks-sr-only">Keystave</span>
          </span>
        </div>

        <div className="ks-onb-steps" role="tablist" aria-label={t("onboarding.steps")}>
          <span className="ks-onb-step-slider" data-slot="tab-slider" aria-hidden="true" />
          {ONBOARDING_STEP_ORDER.map((step, idx) => {
            const isActive = s.step === step;
            const isDone = idx < activeStepIdx;
            const canNavigate = idx <= activeStepIdx;
            return (
              <button
                key={step}
                type="button"
                className={`ks-onb-step-btn${isActive ? " active" : ""}${isDone ? " is-done" : ""}`}
                role="tab"
                aria-selected={isActive ? "true" : "false"}
                aria-disabled={canNavigate ? "false" : "true"}
                disabled={!canNavigate}
                data-onboarding-step-nav={step}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (canNavigate && step !== s.step) transitionOnboardingStep(step);
                }}
              >
                {isDone ? (
                  <Icon name="check" className="ks-onb-step-check" />
                ) : (
                  <span className="ks-onb-step-num" aria-hidden="true">
                    {`0${idx + 1}`}
                  </span>
                )}
                <span>{t(STEP_LABELS[step])}</span>
              </button>
            );
          })}
        </div>

        <div className="ks-onb-topbar-right">
          <span className="ks-sr-only" id="onboarding-step-counter">
            {`0${activeStepIdx + 1} / 0${ONBOARDING_STEP_ORDER.length}`}
          </span>
          <button
            type="button"
            className="ks-onb-topbar-link"
            id="onboarding-lang-toggle-btn"
            onClick={(ev) => {
              ev.stopPropagation();
              switchOnboardingLanguage();
            }}
          >
            {lang === "zh" ? "EN" : "中文"}
          </button>
          <button
            type="button"
            className="ks-onb-topbar-link"
            id="onboarding-skip-btn"
            onClick={(ev) => {
              ev.stopPropagation();
              dismissFirstRunOnboarding();
            }}
          >
            {t("onboarding.skipBtn")}
          </button>
        </div>
      </header>

      <div className="ks-onb-progress-track" aria-hidden="true">
        <div className="ks-onb-progress-fill" id="onboarding-progress-fill" />
      </div>

      <div className="ks-onb-main">
        {/* Left Quiet Editorial & Live Spec Column */}
        <aside className="ks-onb-aside">
          <div className="ks-onb-aside-top">
            <div className="ks-onb-kicker">
              <span id="onboarding-aside-kicker">{t(editorial.kickerKey)}</span>
            </div>
            <h2 className="ks-onb-aside-headline" id="onboarding-aside-headline">
              {t(editorial.headlineKey)}
            </h2>
            {editorial.copyKey && (
              <p className="ks-onb-aside-copy" id="onboarding-aside-copy">
                {t(editorial.copyKey)}
              </p>
            )}
          </div>

          <div
            className="ks-onb-visual-stage"
            id="onboarding-visual-stage"
            data-byok-ready={byokReady ? "true" : "false"}
            data-byok-verified={verified ? "true" : "false"}
            data-mcp-ready={mcpReadyStage ? "true" : "false"}
          >
            {s.step !== "ready" && <div className="ks-onb-visual-caption">{t("onboarding.topoTitle")}</div>}
            <div className="ks-onb-spec-list">
              <div className="ks-onb-spec-row" data-spec-row="mode">
                <span className="ks-onb-spec-key">
                  <Icon name="layers" className="ks-onb-spec-icon" />
                  <span>{t("onboarding.topoModeLabel")}</span>
                </span>
                <span className="ks-onb-spec-val" id="onboarding-topo-mode-meta">
                  {trackModeLabel}
                </span>
              </div>
              <div className="ks-onb-spec-row" data-spec-row="builtin" hidden={!showBuiltinSpec}>
                <span className="ks-onb-spec-key">
                  <Icon name="robot" className="ks-onb-spec-icon" />
                  <span>{t("onboarding.topoBuiltinNode")}</span>
                </span>
                <span className="ks-onb-spec-val" id="onboarding-topo-builtin-meta">
                  {builtinTopoMeta}
                </span>
              </div>
              <div className="ks-onb-spec-row" data-spec-row="mcp" hidden={!showMcpSpec}>
                <span className="ks-onb-spec-key">
                  <Icon name="plug" className="ks-onb-spec-icon" />
                  <span>{t("onboarding.topoMcpNode")}</span>
                </span>
                <span className="ks-onb-spec-val" id="onboarding-topo-mcp-meta">
                  {clientDisplayLabel(s.mcpClient, lang)}
                </span>
              </div>
              <div className="ks-onb-spec-row" data-spec-row="perm" hidden={s.step === "ready"}>
                <span className="ks-onb-spec-key">
                  <Icon name="shieldCheck" className="ks-onb-spec-icon" />
                  <span>{t("onboarding.topoPermLabel")}</span>
                </span>
                <span className="ks-onb-spec-val" id="onboarding-topo-perm-meta">
                  {permTopoMeta}
                </span>
              </div>
              <div className="ks-onb-spec-row" data-spec-row="vault">
                <span className="ks-onb-spec-key">
                  <Icon name="folder" className="ks-onb-spec-icon" />
                  <span>{t("onboarding.topoVaultNode")}</span>
                </span>
                <span className="ks-onb-spec-val">
                  {hasActiveProject && activeProject?.name
                    ? activeProject.name
                    : t("onboarding.topoVaultSubFallback")}
                </span>
              </div>
            </div>
          </div>

          <div className="ks-onb-aside-foot">
            <div className="ks-onb-pillars">
              <div className="ks-onb-pillar">
                <Icon name="shieldCheck" className="ks-onb-pillar-icon" />
                <span>{t("onboarding.pillarKeys")}</span>
              </div>
              <div className="ks-onb-pillar">
                <Icon name="fileText" className="ks-onb-pillar-icon" />
                <span>{t("onboarding.pillarMarkdown")}</span>
              </div>
              <div className="ks-onb-pillar">
                <Icon name="undo" className="ks-onb-pillar-icon" />
                <span>{t("onboarding.pillarUndo")}</span>
              </div>
            </div>
          </div>
        </aside>

        {/* Right Frameless Workspace Column */}
        <div className="ks-onb-workspace">
          {/* Step 1: Choose Agent Track */}
          <div className="ks-onb-panel" data-onboarding-panel="mode" hidden={s.step !== "mode"}>
            <div className="ks-onb-panel-scroll">
              <div className="ks-onb-panel-inner">
                <div className="ks-onb-head ks-onb-stagger-1">
                  <h1 className="ks-onb-title" id="onboarding-heading">
                    {t("onboarding.modeTitle")}
                  </h1>
                  <p className="ks-onb-subtitle">{t("onboarding.modeSubtitle")}</p>
                </div>

                <div className="ks-onb-stagger-2">
                  <div ref={trackListRef} className="ks-onb-track-list" role="radiogroup" aria-labelledby="onboarding-heading">
                    <span className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
                    <span className="ks-tab-slider" data-slot="tab-slider" aria-hidden="true" />
                    {ONBOARDING_TRACK_ORDER.map((track) => {
                      const { icon, title, desc } = TRACKS[track];
                      const selected = s.track === track;
                      return (
                        <button
                          key={track}
                          type="button"
                          className="ks-onb-track-card"
                          role="radio"
                          aria-checked={selected}
                          tabIndex={selected ? 0 : -1}
                          data-onboarding-track={track}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            selectOnboardingTrack(track);
                          }}
                          onDoubleClick={(ev) => {
                            ev.stopPropagation();
                            selectOnboardingTrack(track, true);
                          }}
                        >
                          <span className="ks-onb-track-icon" aria-hidden="true">
                            <Icon name={icon} />
                          </span>
                          <span className="ks-onb-track-body">
                            <span className="ks-onb-track-title">{t(title)}</span>
                            <span className="ks-onb-track-desc">{t(desc)}</span>
                            {trackHints[track] && (
                              <span className="ks-onb-track-hint" id={`onboarding-track-${track}-hint`}>
                                <Icon name={track === "builtin" ? "bolt" : "check"} />
                                {trackHints[track]}
                              </span>
                            )}
                          </span>
                          <span className="ks-onb-track-radio" aria-hidden="true" />
                        </button>
                      );
                    })}
                    <canvas ref={trackCanvas} className="ks-onb-track-fx" aria-hidden="true" />
                  </div>

                  <div
                    className="ks-onb-env-strip"
                    id="onboarding-env-strip"
                    data-probing={s.probing && installedClis.length === 0 ? "true" : undefined}
                    hidden={!s.probing && installedClis.length === 0}
                  >
                    {s.probing && installedClis.length === 0 ? (
                      <span>{t("onboarding.envScanning")}</span>
                    ) : installedClis.length > 0 ? (
                      <>
                        <span className="ks-onb-env-count">
                          {installedClis.length === 1
                            ? t("onboarding.envDetectedOne")
                            : tf("onboarding.envDetectedMany", { count: installedClis.length })}
                        </span>
                        <div className="ks-onb-env-chips">
                          {visibleDetectedClis.map((cli) => (
                            <span
                              key={cli.id}
                              className="ks-onb-env-chip"
                              data-ks-tooltip={cli.label}
                              data-ks-tooltip-mode="overflow"
                              data-ks-tooltip-mono="true"
                            >
                              <AgentBrandLogo clientId={cli.id} className="ks-onb-brand-logo" />
                              <span>{cli.label}</span>
                            </span>
                          ))}
                          {overflowDetectedCount > 0 && (
                            <span className="ks-onb-env-chip ks-onb-env-more">+{overflowDetectedCount}</span>
                          )}
                        </div>
                      </>
                    ) : null}
                  </div>
                </div>

                <div className="ks-onb-footer ks-onb-stagger-3">
                  <div className="ks-onb-footer-inner">
                    <div className="ks-onb-footer-actions">
                      <button
                        type="button"
                        className="ks-modal-cancel-btn"
                        id="onboarding-step1-skip-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          dismissFirstRunOnboarding();
                        }}
                      >
                        {t("onboarding.skipStepBtn")}
                      </button>
                      <button
                        type="button"
                        className="ks-modal-submit-btn"
                        id="onboarding-step1-next-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setOnboardingSubtab(s.track === "mcp" ? "mcp" : "builtin");
                          advanceOnboardingStep("configure");
                        }}
                      >
                        <span>{t("onboarding.nextBtn")}</span>
                        <Icon name="arrowRight" className="ks-onb-btn-icon" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Step 2: Configure Selected Agent Track */}
          <div
            className="ks-onb-panel"
            data-onboarding-panel="configure"
            hidden={s.step !== "configure"}
          >
            <div className="ks-onb-panel-scroll">
              <div className="ks-onb-panel-inner">
                <div className="ks-onb-head ks-onb-stagger-1">
                  <h2 className="ks-onb-title" id="onboarding-config-title">
                    {cfgTitle}
                  </h2>
                  <p className="ks-onb-subtitle" id="onboarding-config-subtitle">
                    {cfgSubtitle}
                  </p>
                </div>

                <div
                  className="ks-onb-subtabs ks-onb-stagger-2"
                  id="onboarding-config-subtabs"
                  data-active-onb-subtab={effectiveSubtab}
                  role="tablist"
                  hidden={s.track !== "both"}
                >
                  <span className="ks-onb-subtab-slider" data-slot="tab-slider" aria-hidden="true" />
                  <button
                    type="button"
                    className={`ks-onb-subtab-btn${effectiveSubtab === "builtin" ? " active" : ""}`}
                    role="tab"
                    aria-selected={effectiveSubtab === "builtin" ? "true" : "false"}
                    data-onboarding-subtab="builtin"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setOnboardingSubtab("builtin");
                    }}
                  >
                    <Icon
                      name="robot"
                      className={`ks-onb-subtab-icon${verified ? " is-ready" : ""}`}
                    />
                    <span>{t("onboarding.subtabBuiltin")}</span>
                  </button>
                  <button
                    type="button"
                    className={`ks-onb-subtab-btn${effectiveSubtab === "mcp" ? " active" : ""}`}
                    role="tab"
                    aria-selected={effectiveSubtab === "mcp" ? "true" : "false"}
                    data-onboarding-subtab="mcp"
                    disabled={!builtinSaved || builtinPending}
                    title={builtinSaved ? undefined : t("onboarding.saveBuiltinFirst")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setOnboardingSubtab("mcp");
                    }}
                  >
                    <Icon
                      name="plug"
                      className={`ks-onb-subtab-icon${mcpReadyStage ? " is-ready" : ""}`}
                    />
                    <span>{t("onboarding.subtabMcp")}</span>
                  </button>
                </div>

                {/* Built-in Agent Config Form */}
                <div
                  className="ks-onb-subpanel ks-onb-stagger-3"
                  id="onboarding-builtin-panel"
                  hidden={effectiveSubtab !== "builtin"}
                >
                  <div
                    className="ks-onb-local-collapse"
                    id="onboarding-local-collapse"
                    data-expanded={local ? "true" : "false"}
                  >
                    <div className="ks-onb-local-collapse-inner">
                      <div
                        className="ks-onb-local-banner"
                        id="onboarding-local-detect-bar"
                        hidden={!local}
                      >
                        <span className="ks-onb-local-info">
                          <Icon name="bolt" className="ks-onb-local-icon" />
                          <span className="ks-onb-local-text" id="onboarding-local-detect-text">
                            {local
                              ? tf("onboarding.localDetected", {
                                  runtime: local.runtimeLabel,
                                  count: local.models.length,
                                  model: local.model,
                                })
                              : ""}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="ks-btn"
                          id="onboarding-apply-local-btn"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            applyOnboardingLocalRuntime();
                          }}
                        >
                          {t("onboarding.applyLocalBtn")}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div
                    ref={presetsRef}
                    className="ks-onb-presets"
                    id="onboarding-provider-presets"
                    role="group"
                    aria-label={t("onboarding.presetsLabel")}
                  >
                    <span ref={presetSliderRef} className="ks-onb-preset-slider" data-slot="tab-slider" aria-hidden="true" />
                    {ONBOARDING_PROVIDER_PRESETS.map((preset) => {
                      const isLocalPreset = preset.id === "ollama" || preset.id === "lmstudio";
                      const localReachable =
                        isLocalPreset &&
                        Boolean(
                          probe?.local_runtimes?.some(
                            (rt) => rt.id === preset.id && rt.reachable && rt.models.length > 0,
                          ),
                        );
                      const presetEnv = resolveOnboardingPresetEnvVar(preset.id);
                      const envPresetReady = presetEnv && presentKeys.some((k) => k.env_var === presetEnv);
                      const presetReady = localReachable || envPresetReady;

                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`ks-onb-preset-btn${
                            s.selectedPreset === preset.id ? " active" : ""
                          }`}
                          data-onboarding-preset={preset.id}
                          aria-pressed={s.selectedPreset === preset.id}
                          data-preset-ready={presetReady ? "true" : "false"}
                          title={presetReady ? t("onboarding.presetDetectedTip") : undefined}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            applyOnboardingPreset(preset.id);
                          }}
                        >
                          {preset.id === "custom" ? (
                            <Icon name="plus" className="ks-onb-brand-logo" />
                          ) : (
                            <ModelProviderLogo brandId={preset.id} className="ks-onb-brand-logo" />
                          )}
                          <span className="ks-onb-preset-name">
                            {lang === "zh" ? preset.labelZh : preset.labelEn}
                          </span>
                          {presetReady ? (
                            <Icon name="check" className="ks-onb-preset-ready-icon" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  <div className="ks-onb-form">
                    <div className="ks-form-field">
                      <div className="ks-onb-field-head">
                        <label htmlFor="onboarding-byok-baseurl">{t("agent.quickBaseUrl")}</label>
                        <div
                          className="ks-onb-provider-seg"
                          id="onboarding-provider-seg"
                          data-active-onb-provider={s.provider}
                          role="tablist"
                          aria-label={t("onboarding.protocolLabel")}
                        >
                          <span className="ks-onb-provider-slider" data-slot="tab-slider" aria-hidden="true" />
                          {(
                            [
                              { id: "openai-compatible", labelKey: "settings.providerCompatTitle" },
                              { id: "openai", labelKey: "settings.providerOpenaiTitle" },
                            ] as const
                          ).map((prot) => (
                            <button
                              key={prot.id}
                              type="button"
                              className={`ks-onb-provider-btn${s.provider === prot.id ? " active" : ""}`}
                              role="tab"
                              aria-selected={s.provider === prot.id ? "true" : "false"}
                              data-onboarding-provider={prot.id}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                applyOnboardingProviderProtocol(normalizePiProvider(prot.id));
                              }}
                            >
                              {t(prot.labelKey)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="text"
                        id="onboarding-byok-baseurl"
                        value={s.baseUrl}
                        placeholder={s.selectedPreset === "custom" ? "https://api.example.com/v1" : "https://api.openai.com/v1"}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(ev) => setOnboardingBaseUrl(ev.target.value)}
                      />
                    </div>

                    <div className="ks-onb-form-grid">
                      <div className="ks-form-field">
                        <label htmlFor="onboarding-byok-model">{t("onboarding.modelLabel")}</label>
                        <div className="ks-onb-input-well">
                          <input
                            type="text"
                            id="onboarding-byok-model"
                            value={s.model}
                            placeholder="provider-model-id"
                            spellCheck={false}
                            autoComplete="off"
                            onChange={(ev) => setOnboardingModel(ev.target.value)}
                          />
                          <button
                            type="button"
                            className="ks-onb-well-btn"
                            id="onboarding-fetch-models-btn"
                            disabled={builtinPending}
                            aria-busy={s.fetchingModels ? "true" : "false"}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void fetchModelsForOnboarding();
                            }}
                          >
                            {s.fetchingModels ? (
                              <Icon name="sync" className="ks-onb-spin" />
                            ) : null}
                            <span>{t("onboarding.fetchModelsBtn")}</span>
                          </button>
                        </div>
                      </div>
                      <div className="ks-form-field">
                        <label htmlFor="onboarding-byok-apikey">{t("agent.quickApiKey")}</label>
                        <div className="ks-onb-key-input-wrap">
                          <input
                            ref={apiKeyInputRef}
                            type={s.apiKeyVisible ? "text" : "password"}
                            id="onboarding-byok-apikey"
                            value={s.apiKey}
                            placeholder={placeholder}
                            autoComplete="off"
                            onChange={(ev) => setOnboardingApiKey(ev.target.value)}
                          />
                          <button
                            type="button"
                            className="ks-onb-eye-btn"
                            id="onboarding-apikey-toggle-btn"
                            aria-pressed={s.apiKeyVisible ? "true" : "false"}
                            title={t("onboarding.toggleKeyVisibility")}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              toggleOnboardingApiKeyVisible();
                              apiKeyInputRef.current?.focus();
                            }}
                          >
                            {!s.apiKeyVisible ? (
                              <Icon name="eye" id="onboarding-apikey-eye-show" />
                            ) : (
                              <Icon name="eyeOff" id="onboarding-apikey-eye-hide" />
                            )}
                          </button>
                        </div>
                        <span
                          className="ks-onb-field-hint"
                          id="onboarding-apikey-hint"
                          data-tone={envVar ? "ready" : "muted"}
                        >
                          {apiKeyHintText}
                        </span>
                      </div>
                    </div>

                    <div
                      className="ks-onb-fetched-models"
                      id="onboarding-fetched-models-row"
                      hidden={s.fetchedModels.length === 0}
                    >
                      {s.fetchedModels.slice(0, 12).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`ks-onb-model-chip${m === s.model.trim() ? " active" : ""}`}
                          data-onboarding-pick-model={m}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setOnboardingModel(m);
                          }}
                        >
                          <span>{m}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ks-onb-probe-bar">
                    <div className="ks-onb-probe-btns">
                      <button
                        type="button"
                        className="ks-btn"
                        id="onboarding-test-connection-btn"
                        disabled={builtinPending}
                        aria-busy={s.testingConnection ? "true" : "false"}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void testConnectionForOnboarding();
                        }}
                      >
                        <Icon
                          name={s.testingConnection ? "sync" : "bolt"}
                          className={s.testingConnection ? "ks-onb-spin" : "ks-onb-btn-icon"}
                        />
                        <span>{t("onboarding.testConnectionBtn")}</span>
                      </button>
                      <button
                        type="button"
                        className="ks-modal-cancel-btn"
                        id="onboarding-open-full-byok-btn"
                        disabled={s.busy}
                        aria-haspopup="dialog"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          openFullByokSettingsFromOnboarding();
                        }}
                      >
                        {t("onboarding.openFullByokBtn")}
                      </button>
                    </div>
                    <span
                      className="ks-onb-status-line"
                      id="onboarding-byok-status"
                      data-state={s.byokStatus.state}
                      role="status"
                      aria-live="polite"
                    >
                      {s.byokStatus.text}
                    </span>
                  </div>

                  <div className="ks-onb-perm-section">
                    <div className="ks-onb-section-label">
                      <Icon name="shieldCheck" className="ks-onb-section-icon" />
                      <span>{t("onboarding.agentPermTitle")}</span>
                    </div>
                    <div
                      className="ks-onb-perm-grid"
                      id="onboarding-agent-permission-row"
                      data-active-perm-index={Math.max(
                        0,
                        AGENT_PERMS.findIndex((p) => p.id === s.agentPermission),
                      )}
                      role="radiogroup"
                      aria-label="Built-in Agent Permission"
                    >
                      <span className="ks-onb-perm-slider" data-slot="tab-slider" aria-hidden="true" />
                      {AGENT_PERMS.map((perm) => {
                        const isActive = s.agentPermission === perm.id;
                        return (
                          <button
                            key={perm.id}
                            type="button"
                            className={`ks-onb-perm-btn${isActive ? " active" : ""}`}
                            role="radio"
                            aria-checked={isActive ? "true" : "false"}
                            data-onboarding-agent-perm={perm.id}
                            disabled={s.busy}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setOnboardingAgentPermission(perm.id);
                            }}
                          >
                            <span>{t(perm.labelKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div
                      key={s.agentPermission}
                      className="ks-onb-perm-desc"
                      id="onboarding-agent-perm-desc"
                    >
                      {permissionDescriptionText("agent", s.agentPermission)}
                    </div>
                  </div>
                </div>

                {/* External MCP Config Form */}
                <div
                  className="ks-onb-subpanel ks-onb-stagger-3"
                  id="onboarding-mcp-panel"
                  hidden={effectiveSubtab !== "mcp"}
                >
                  <div className="ks-onb-mcp-group">
                    <div className="ks-onb-mcp-head">
                      <div className="ks-onb-section-label">{t("onboarding.mcpClientLabel")}</div>
                      <span
                        key={s.mcpClient === "prompt" ? "prompt" : "manual"}
                        className="ks-onb-mcp-mode-tag"
                      >
                        {s.mcpClient === "prompt"
                          ? t("onboarding.mcpModePromptTag")
                          : t("onboarding.mcpModeManualTag")}
                      </span>
                    </div>
                    <div
                      ref={mcpTabsRef}
                      className="ks-onb-mcp-tabs"
                      id="onboarding-mcp-tabs"
                      role="tablist"
                      aria-label="External MCP Clients"
                    >
                      <span ref={mcpTabSliderRef} className="ks-onb-mcp-tab-slider" data-slot="tab-slider" aria-hidden="true" />
                      {orderedMcpClients.flatMap((client) => {
                        const isActive = s.mcpClient === client.id;
                        const isInstalled = installedIds.has(client.id);
                        const isConfigured = configuredIds.has(client.id);
                        const tabBtn = (
                          <button
                            key={client.id}
                            type="button"
                            className={`ks-onb-mcp-tab${isActive ? " active" : ""}`}
                            role="tab"
                            aria-selected={isActive ? "true" : "false"}
                            data-onboarding-mcp-client={client.id}
                            data-mcp-primary={client.id === "prompt" ? "true" : undefined}
                            data-cli-installed={isInstalled ? "true" : "false"}
                            data-cli-configured={isConfigured ? "true" : undefined}
                            title={isInstalled ? t("onboarding.mcpInstalledTip") : undefined}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setOnboardingMcpClient(client.id);
                            }}
                          >
                            <AgentBrandLogo clientId={client.id} className="ks-onb-tab-logo" />
                            <span>{lang === "zh" ? client.labelZh : client.labelEn}</span>
                            {isInstalled ? (
                              <Icon name="check" className="ks-onb-mcp-installed-icon" />
                            ) : null}
                          </button>
                        );
                        return client.id === "prompt"
                          ? [
                              tabBtn,
                              <span
                                key="__prompt-sep"
                                className="ks-onb-mcp-tab-sep"
                                aria-hidden="true"
                              />,
                            ]
                          : [tabBtn];
                      })}
                    </div>

                    <div className="ks-onb-code-box">
                      <div className="ks-onb-code-head">
                        <span
                          key={s.mcpClient}
                          className="ks-onb-code-hint"
                          id="onboarding-mcp-client-hint"
                          role="status"
                          data-copy-failed={s.copyFailed}
                        >
                          {s.copyFailed ? t("copy.failed") : mcpHintTextForClient(s.mcpClient, lang)}
                        </span>
                        <button
                          type="button"
                          className={`ks-onb-copy-btn${s.copyFlashing ? " is-copied" : ""}`}
                          id="onboarding-copy-mcp-btn"
                          data-onboarding-copy-mcp="true"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void copyOnboardingMcpSnippet();
                          }}
                        >
                          <CopyFeedback
                            icon
                            copied={s.copyFlashing}
                            labelId="onboarding-copy-mcp-label"
                            label={t(s.mcpClient === "prompt" ? "onboarding.copyPromptBtn" : "agent.copyCmd")}
                          />
                        </button>
                      </div>
                      <code ref={mcpCodeRef} key={s.mcpClient} className="ks-onb-code-snippet" id="onboarding-mcp-code">
                        {buildMcpClientSnippet(s.mcpClient)}
                      </code>
                      <div className="ks-onb-code-foot">
                        <button
                          type="button"
                          className="ks-onb-inline-action"
                          id="onboarding-mcp-selfcheck-btn"
                          disabled={s.checkingMcp}
                          aria-busy={s.checkingMcp ? "true" : "false"}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void runMcpSelfCheck();
                          }}
                        >
                          <Icon
                            name={s.checkingMcp ? "sync" : "shieldCheck"}
                            className={s.checkingMcp ? "ks-onb-spin" : "ks-onb-btn-icon"}
                          />
                          <span>{t("onboarding.mcpSelfCheckBtn")}</span>
                        </button>
                        <span
                          className="ks-onb-status-line"
                          id="onboarding-mcp-status"
                          data-state={s.mcpStatus.state}
                          role="status"
                          aria-live="polite"
                        >
                          {s.mcpStatus.text}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="ks-onb-perm-section">
                    <div className="ks-onb-section-label">
                      <Icon name="shieldCheck" className="ks-onb-section-icon" />
                      <span>{t("onboarding.mcpPermTitle")}</span>
                    </div>
                    <div
                      className="ks-onb-perm-grid ks-onb-perm-grid-3"
                      id="onboarding-mcp-permission-row"
                      data-active-perm-index={Math.max(
                        0,
                        MCP_PERMS.findIndex((p) => p.id === s.mcpPermission),
                      )}
                      role="radiogroup"
                      aria-label="External MCP Permission"
                    >
                      <span className="ks-onb-perm-slider" data-slot="tab-slider" aria-hidden="true" />
                      {MCP_PERMS.map((perm) => {
                        const isActive = s.mcpPermission === perm.id;
                        return (
                          <button
                            key={perm.id}
                            type="button"
                            className={`ks-onb-perm-btn${isActive ? " active" : ""}`}
                            role="radio"
                            aria-checked={isActive ? "true" : "false"}
                            data-onboarding-mcp-perm={perm.id}
                            disabled={s.busy}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setOnboardingMcpPermission(perm.id);
                            }}
                          >
                            <span>{t(perm.labelKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div
                      key={s.mcpPermission}
                      className="ks-onb-perm-desc"
                      id="onboarding-mcp-perm-desc"
                    >
                      {permissionDescriptionText("mcp", s.mcpPermission)}
                    </div>
                  </div>
                </div>

                <div className="ks-onb-footer ks-onb-stagger-3">
                  <div className="ks-onb-footer-inner">
                    <button
                      type="button"
                      className="ks-onb-btn-secondary"
                      id="onboarding-step2-back-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (s.track === "both" && s.subtab === "mcp") {
                          setOnboardingSubtab("builtin");
                        } else {
                          transitionOnboardingStep("mode");
                        }
                      }}
                    >
                      <Icon name="arrowLeft" className="ks-onb-btn-icon" />
                      <span>{t("onboarding.backBtn")}</span>
                    </button>
                    <div className="ks-onb-footer-actions">
                      <button
                        type="button"
                        className="ks-modal-cancel-btn"
                        id="onboarding-step2-skip-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          dismissFirstRunOnboarding();
                        }}
                      >
                        {t("onboarding.skipStepBtn")}
                      </button>
                      <button
                        type="button"
                        className="ks-modal-submit-btn"
                        id="onboarding-step2-primary-btn"
                        disabled={effectiveSubtab === "builtin" ? builtinPending : s.busy}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (effectiveSubtab === "builtin") {
                            void saveBuiltinAndAdvance();
                          } else {
                            void saveMcpAndAdvance();
                          }
                        }}
                      >
                        <span id="onboarding-step2-primary-label">{step2PrimaryLabel}</span>
                        <Icon name="arrowRight" className="ks-onb-btn-icon" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Step 3: Optional semantic search */}
          <div className="ks-onb-panel" data-onboarding-panel="search" hidden={s.step !== "search"}
            aria-labelledby="onboarding-search-title">
            <div className="ks-onb-panel-scroll">
              {overlayShown && s.step === "search" && <SearchSetup />}
            </div>
          </div>

          {/* Step 4: Ready Summary */}
          <div className="ks-onb-panel" data-onboarding-panel="ready" hidden={s.step !== "ready"}>
            <div className="ks-onb-panel-scroll">
              <div className="ks-onb-panel-inner">
                <div className="ks-onb-head ks-onb-stagger-1">
                  <OnboardingReadyHero
                    active={isReadyStepShown}
                    linked={readyHeroLinked}
                    targets={readyHeroTargets}
                    builtinBrandId={builtinBrand?.id ?? null}
                  />
                  <h2 className="ks-onb-title">{t("onboarding.readyTitle")}</h2>
                  <p className="ks-onb-subtitle" id="onboarding-ready-project-hint">{readyProjectHint}</p>
                </div>

                <div className="ks-onb-summary-list ks-onb-stagger-2" id="onboarding-summary-list">
                  {hasBuiltin && (
                    <>
                      <SummaryRow
                        section="builtin"
                        icon={builtinBrand ? (
                          <ModelProviderLogo brandId={builtinBrand.id} className="ks-onb-brand-logo" />
                        ) : (
                          <Icon name="robot" className={`ks-onb-summary-icon${verified ? " is-ready" : ""}`} />
                        )}
                        detail={builtinSummaryDetail}
                      />
                      <SummaryRow
                        section="agent-perm"
                        icon={<Icon name="shieldCheck" className="ks-onb-summary-icon is-accent" />}
                        detail={permissionDisplayLabel("agent", snap?.agent_permission ?? s.agentPermission)}
                      />
                    </>
                  )}
                  {hasMcp && (
                    <>
                      <SummaryRow
                        section="mcp"
                        icon={<Icon name="plug" className={`ks-onb-summary-icon${mcpReadySummary ? " is-ready" : ""}`} />}
                        detail={mcpSummaryDetail}
                      />
                      <SummaryRow
                        section="mcp-perm"
                        icon={<Icon name="shieldCheck" className="ks-onb-summary-icon is-accent" />}
                        detail={permissionDisplayLabel("mcp", snap?.mcp_permission ?? s.mcpPermission)}
                      />
                    </>
                  )}
                  {isReadyStepShown && <SearchSummaryRow />}
                </div>

                <div className="ks-onb-footer ks-onb-stagger-3">
                  <div className="ks-onb-footer-inner">
                    <button
                      type="button"
                      className="ks-onb-btn-secondary"
                      id="onboarding-step4-back-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        transitionOnboardingStep("search");
                      }}
                    >
                      <Icon name="arrowLeft" className="ks-onb-btn-icon" />
                      <span>{t("onboarding.backBtn")}</span>
                    </button>
                    <div className="ks-onb-footer-actions">
                      <button
                        type="button"
                        className={hasActiveProject ? "ks-modal-submit-btn" : "ks-modal-cancel-btn"}
                        id="onboarding-finish-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          finishOnboardingEnterWorkbench();
                        }}
                      >
                        <span id="onboarding-finish-label">
                          {hasActiveProject
                            ? t("onboarding.finishCurrentProjectBtn")
                            : t("onboarding.finishBtn")}
                        </span>
                        {hasActiveProject ? (
                          <Icon name="arrowRight" className="ks-onb-btn-icon" />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="ks-modal-submit-btn"
                        id="onboarding-finish-open-project-btn"
                        hidden={hasActiveProject}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          finishOnboardingOpenProject();
                        }}
                      >
                        <Icon name="folderOpen" className="ks-onb-btn-icon" />
                        <span>{t("onboarding.finishOpenProjectBtn")}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>,
    targetEl,
  );
}
