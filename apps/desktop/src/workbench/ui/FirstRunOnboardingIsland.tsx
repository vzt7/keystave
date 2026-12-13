import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { pickBestLocalRuntime } from "../agent/agentOnboardingModel.ts";
import {
  applyOnboardingLocalRuntime,
  applyOnboardingPreset,
  applyOnboardingProviderProtocol,
  copyOnboardingMcpSnippet,
  dismissFirstRunOnboarding,
  editOnboardingSection,
  fetchModelsForOnboarding,
  finishOnboardingEnterWorkbench,
  finishOnboardingOpenProject,
  firstRunOnboardingStore,
  ONBOARDING_STEP_ORDER,
  ONBOARDING_TRACK_ORDER,
  openFullByokSettingsFromOnboarding,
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
  ONBOARDING_MCP_CLIENTS,
  resolveConfiguredMcpClientIds,
  resolveReadyHeroTargets,
  type OnboardingAgentTrack,
  type OnboardingConfigureSubtab,
  type OnboardingMcpClientId,
  type OnboardingPresetId,
  type OnboardingStep,
} from "../agent/firstRunOnboardingModel.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { normalizePiProvider } from "../settings/byokSettings.ts";
import { resolveModelProviderBrand } from "../settings/modelProviderBrand.ts";
import { buildMcpClientSnippet } from "../tray/trayModel.ts";
import { AgentBrandLogo, ModelProviderLogo } from "./AgentBrandLogo.tsx";
import { OnboardingReadyHero } from "./OnboardingReadyHero.tsx";
import { useHudStore } from "./useHudStore.ts";

const PRESET_BUTTONS: ReadonlyArray<{ id: OnboardingPresetId; label: string }> = [
  { id: "ollama", label: "Ollama" },
  { id: "lmstudio", label: "LM Studio" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
];

const AGENT_PERMS: ReadonlyArray<{ id: string; labelKey: string; recommended?: boolean }> = [
  { id: "read_only", labelKey: "onboarding.permReadOnly" },
  { id: "confirm_writes", labelKey: "onboarding.permConfirmWrites" },
  { id: "confirm_risky", labelKey: "onboarding.permConfirmRisky", recommended: true },
  { id: "autonomous", labelKey: "onboarding.permAutonomous" },
];

const MCP_PERMS: ReadonlyArray<{ id: string; labelKey: string; recommended?: boolean }> = [
  { id: "read_only", labelKey: "onboarding.mcpPermReadOnly" },
  { id: "confirm_writes", labelKey: "onboarding.mcpPermConfirmWrites" },
  { id: "allow_writes", labelKey: "onboarding.mcpPermAllowWrites", recommended: true },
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
): { kickerKey: string; headlineKey: string; copyKey: string } {
  if (currentStep === "mode") {
    return {
      kickerKey: "onboarding.asideKickerMode",
      headlineKey: "onboarding.asideHeadlineMode",
      copyKey: "onboarding.asideCopyMode",
    };
  }
  if (currentStep === "ready") {
    return {
      kickerKey: "onboarding.asideKickerReady",
      headlineKey: "onboarding.asideHeadlineReady",
      copyKey: "onboarding.asideCopyReady",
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

function syncWrappingTabSlider(
  container: HTMLElement | null,
  slider: HTMLElement | null,
  activeSelector: string,
  instant: boolean,
): void {
  if (!container || !slider) return;
  const activeEl = container.querySelector<HTMLElement>(activeSelector);
  if (!activeEl) {
    slider.style.opacity = "0";
    delete container.dataset.sliderReady;
    return;
  }
  const w = activeEl.offsetWidth;
  const h = activeEl.offsetHeight;
  if (w <= 0 || h <= 0) {
    delete container.dataset.sliderReady;
    delete slider.dataset.positioned;
    return;
  }
  const x = activeEl.offsetLeft;
  const y = activeEl.offsetTop;
  const needsSnap = instant || slider.dataset.positioned !== "true";
  if (needsSnap) {
    slider.style.transition = "none";
    slider.style.width = `${w}px`;
    slider.style.height = `${h}px`;
    slider.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    slider.style.opacity = "1";
    slider.dataset.positioned = "true";
    container.dataset.sliderReady = "true";
    void slider.offsetWidth;
    slider.style.transition = "";
  } else {
    slider.style.width = `${w}px`;
    slider.style.height = `${h}px`;
    slider.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    slider.style.opacity = "1";
    container.dataset.sliderReady = "true";
  }
}

export function FirstRunOnboardingIsland({ container }: { container?: HTMLElement | null }) {
  const s = useStore(firstRunOnboardingStore);
  const storeSnap = useHudStore((st) => st.snapshot);
  const hudLang = useHudStore((st) => st.lang);
  const snap = storeSnap ?? wb.SNAP;
  const lang = wb.currentLang ?? hudLang;

  const sectionRef = useRef<HTMLElement>(null);
  const apiKeyInputRef = useRef<HTMLInputElement>(null);
  const mcpTabsRef = useRef<HTMLDivElement>(null);
  const mcpTabSliderRef = useRef<HTMLSpanElement>(null);
  const presetsRef = useRef<HTMLDivElement>(null);
  const presetSliderRef = useRef<HTMLSpanElement>(null);
  const prevMcpVisibleRef = useRef(false);
  const prevBuiltinVisibleRef = useRef(false);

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
  const isReadyStepShown = overlayShown && s.step === "ready";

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

  useLayoutEffect(() => {
    const wasVisible = prevMcpVisibleRef.current;
    prevMcpVisibleRef.current = mcpVisible;
    const container = mcpTabsRef.current;
    const slider = mcpTabSliderRef.current;
    if (!mcpVisible) {
      if (slider) delete slider.dataset.positioned;
      return;
    }
    syncWrappingTabSlider(
      container,
      slider,
      '[data-onboarding-mcp-client][aria-selected="true"]',
      !wasVisible,
    );
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      syncWrappingTabSlider(
        mcpTabsRef.current,
        mcpTabSliderRef.current,
        '[data-onboarding-mcp-client][aria-selected="true"]',
        true,
      );
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [mcpVisible, s.mcpClient, langForLayout, s.renderTick]);

  useLayoutEffect(() => {
    const wasVisible = prevBuiltinVisibleRef.current;
    prevBuiltinVisibleRef.current = builtinVisible;
    const container = presetsRef.current;
    const slider = presetSliderRef.current;
    if (!builtinVisible) {
      if (slider) delete slider.dataset.positioned;
      return;
    }
    syncWrappingTabSlider(container, slider, ".ks-onb-preset-btn.active", !wasVisible);
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      syncWrappingTabSlider(
        presetsRef.current,
        presetSliderRef.current,
        ".ks-onb-preset-btn.active",
        true,
      );
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [builtinVisible, s.selectedPreset, langForLayout, s.renderTick]);

  const targetEl = container ?? (typeof document !== "undefined" ? document.body : null);
  if (!targetEl) return null;

  const activeStepIdx = Math.max(0, ONBOARDING_STEP_ORDER.indexOf(s.step));
  const effectiveSubtab: OnboardingConfigureSubtab =
    s.track === "mcp" ? "mcp" : s.track === "builtin" ? "builtin" : s.subtab;

  const byokReady = Boolean(snap?.byok && isByokReady(snap.byok));
  const mcpReadyStage = s.mcpStatus.state === "ok" || s.copiedMcpClient !== null;
  const mcpReadySummary = mcpReadyStage || s.track !== "builtin";
  const editorial = resolveAsideEditorialCopy(s.step, s.track, effectiveSubtab);

  const eff = snap?.byok?.effective_config;
  const activeModel = (byokReady && eff?.model ? eff.model : s.model.trim()) || "qwen2.5:14b";
  const showBuiltinSpec = s.track !== "mcp" || byokReady;
  const showMcpSpec = s.track !== "builtin" || mcpReadyStage;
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
  const configuredClientList = resolveConfiguredMcpClientIds({
    probe,
    liveMcpAgent: snap?.system_tray?.last_mcp_agent,
  });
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
    liveMcpAgent: snap?.system_tray?.last_mcp_agent,
  });

  const builtinTrackHint = local
    ? tf("onboarding.trackHintBuiltinLocal", {
        runtime: local.runtimeLabel,
        model: local.model,
      })
    : presentKeys[0]
      ? tf("onboarding.trackHintBuiltinEnv", { env: presentKeys[0].env_var })
      : "";
  const bothTrackHint =
    (local || presentKeys.length > 0) && installedClis.length > 0
      ? t("onboarding.trackHintBoth")
      : "";

  const envKeyHit = probe?.env_keys?.find((k) => k.provider === s.provider && k.present);
  const apiKeyHintText = isLoopbackBaseUrl(s.baseUrl.trim())
    ? t("onboarding.apiKeyLocalHint")
    : envKeyHit
      ? tf("onboarding.apiKeyEnvHint", { env: envKeyHit.env_var })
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

  const step2PrimaryLabel =
    effectiveSubtab === "builtin"
      ? s.track === "both"
        ? t("onboarding.saveAndNextSubtabBtn")
        : t("onboarding.saveContinueBtn")
      : t("onboarding.continueReadyBtn");

  const builtinBrand =
    byokReady && eff
      ? resolveModelProviderBrand({
          model: eff.model,
          baseUrl: eff.base_url,
          provider: eff.provider,
        })
      : null;
  const builtinSummaryDetail =
    byokReady && eff
      ? tf("onboarding.summaryBuiltinReady", {
          provider: eff.provider,
          model: eff.model,
        })
      : t("onboarding.summaryBuiltinUnset");
  const permSummaryDetail = permissionDisplayLabel("agent", s.agentPermission);
  const mcpPermLabel = permissionDisplayLabel("mcp", s.mcpPermission);
  const connectedClientsLabel = configuredClientList
    .slice(0, 3)
    .map((id) => clientDisplayLabel(id, lang))
    .join(lang === "zh" ? "、" : ", ");
  const mcpSummaryDetail =
    configuredClientList.length > 0
      ? tf("onboarding.summaryMcpConnected", {
          clients: connectedClientsLabel,
          perm: mcpPermLabel,
        })
      : s.mcpStatus.state === "ok"
        ? tf("onboarding.summaryMcpChecked", { perm: mcpPermLabel })
        : s.copiedMcpClient
          ? `${tf("onboarding.summaryMcpConfigured", {
              client: clientDisplayLabel(s.copiedMcpClient, lang),
            })}${lang === "zh" ? `（${mcpPermLabel}）` : ` (${mcpPermLabel})`}`
          : tf("onboarding.summaryMcpStandby", { perm: mcpPermLabel });

  const hasActiveProject = snap?.has_active_project === true;
  const activeProject =
    snap?.projects?.find((p) => p.project_id === snap?.active_project_id) ?? snap?.projects?.[0];
  const readyProjectHint = hasActiveProject
    ? tf("onboarding.readyProjectPresentHint", {
        project: activeProject?.name || snap?.active_project_id || "Project",
      })
    : t("onboarding.readyProjectMissingHint");

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLElement>) => {
    if (!s.isOpen || ev.defaultPrevented) return;
    const target = ev.target as HTMLElement | null;
    const inField = Boolean(target?.closest?.("input, textarea, select"));

    if (s.step === "mode" && !inField) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowRight") {
        ev.preventDefault();
        const nextIdx = (ONBOARDING_TRACK_ORDER.indexOf(s.track) + 1) % ONBOARDING_TRACK_ORDER.length;
        selectOnboardingTrack(ONBOARDING_TRACK_ORDER[nextIdx]!);
        return;
      }
      if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") {
        ev.preventDefault();
        const nextIdx =
          (ONBOARDING_TRACK_ORDER.indexOf(s.track) - 1 + ONBOARDING_TRACK_ORDER.length) %
          ONBOARDING_TRACK_ORDER.length;
        selectOnboardingTrack(ONBOARDING_TRACK_ORDER[nextIdx]!);
        return;
      }
      if (ev.key === "Enter" && ((ev.metaKey || ev.ctrlKey) || !target?.closest?.("button"))) {
        ev.preventDefault();
        setOnboardingSubtab(s.track === "mcp" ? "mcp" : "builtin");
        transitionOnboardingStep("configure");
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
      data-onboarding-active-track={s.track}
      data-onboarding-active-subtab={effectiveSubtab}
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

        <div className="ks-onb-steps" role="tablist" aria-label="Onboarding Steps">
          <span className="ks-onb-step-slider" aria-hidden="true" />
          {(
            [
              { step: "mode", labelKey: "onboarding.stepMode" },
              { step: "configure", labelKey: "onboarding.stepConfigure" },
              { step: "ready", labelKey: "onboarding.stepReady" },
            ] as const
          ).map((item, idx) => {
            const isActive = s.step === item.step;
            const isDone = idx < activeStepIdx;
            return (
              <button
                key={item.step}
                type="button"
                className={`ks-onb-step-btn${isActive ? " active" : ""}${isDone ? " is-done" : ""}`}
                role="tab"
                aria-selected={isActive ? "true" : "false"}
                data-onboarding-step-nav={item.step}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (item.step !== s.step) transitionOnboardingStep(item.step);
                }}
              >
                {isDone ? (
                  <Icon name="check" className="ks-onb-step-check" />
                ) : (
                  <span className="ks-onb-step-num" aria-hidden="true">
                    {`0${idx + 1}`}
                  </span>
                )}
                <span>{t(item.labelKey)}</span>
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
            <p className="ks-onb-aside-copy" id="onboarding-aside-copy">
              {t(editorial.copyKey)}
            </p>
          </div>

          <div
            className="ks-onb-visual-stage"
            id="onboarding-visual-stage"
            data-byok-ready={byokReady ? "true" : "false"}
            data-mcp-ready={mcpReadyStage ? "true" : "false"}
          >
            <div className="ks-onb-visual-caption">{t("onboarding.topoTitle")}</div>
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
              <div className="ks-onb-spec-row" data-spec-row="perm">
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

                <div
                  className="ks-onb-track-list ks-onb-stagger-2"
                  role="radiogroup"
                  aria-label="Agent Setup Track"
                >
                  <button
                    type="button"
                    className={`ks-onb-track-card${s.track === "mcp" ? " active" : ""}`}
                    role="radio"
                    aria-checked={s.track === "mcp" ? "true" : "false"}
                    data-onboarding-track="mcp"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      selectOnboardingTrack("mcp");
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      selectOnboardingTrack("mcp", true);
                    }}
                  >
                    <span className="ks-onb-track-icon" aria-hidden="true">
                      <Icon name="plug" />
                    </span>
                    <div className="ks-onb-track-body">
                      <div className="ks-onb-track-title-row">
                        <span className="ks-onb-track-title">{t("onboarding.trackMcpTitle")}</span>
                      </div>
                      <div className="ks-onb-track-desc">{t("onboarding.trackMcpDesc")}</div>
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
                            <div className="ks-onb-env-head">
                              <span className="ks-onb-env-label">
                                {t("onboarding.envDetectedPrefix")}
                              </span>
                              <span className="ks-onb-env-count">{installedClis.length}</span>
                            </div>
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
                              {overflowDetectedCount > 0 ? (
                                <span className="ks-onb-env-chip ks-onb-env-more">
                                  <span>{`+${overflowDetectedCount}`}</span>
                                </span>
                              ) : null}
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <span className="ks-onb-track-radio" aria-hidden="true">
                      <i className="ks-onb-track-radio-core" />
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`ks-onb-track-card${s.track === "builtin" ? " active" : ""}`}
                    role="radio"
                    aria-checked={s.track === "builtin" ? "true" : "false"}
                    data-onboarding-track="builtin"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      selectOnboardingTrack("builtin");
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      selectOnboardingTrack("builtin", true);
                    }}
                  >
                    <span className="ks-onb-track-icon" aria-hidden="true">
                      <Icon name="robot" />
                    </span>
                    <div className="ks-onb-track-body">
                      <div className="ks-onb-track-title-row">
                        <span className="ks-onb-track-title">
                          {t("onboarding.trackBuiltinTitle")}
                        </span>
                      </div>
                      <div className="ks-onb-track-desc">{t("onboarding.trackBuiltinDesc")}</div>
                      <div className="ks-onb-track-hint" id="onboarding-track-builtin-hint">
                        {builtinTrackHint ? (
                          <>
                            <Icon name="bolt" className="ks-onb-track-hint-icon is-ready" />
                            <span>{builtinTrackHint}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <span className="ks-onb-track-radio" aria-hidden="true">
                      <i className="ks-onb-track-radio-core" />
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`ks-onb-track-card${s.track === "both" ? " active" : ""}`}
                    role="radio"
                    aria-checked={s.track === "both" ? "true" : "false"}
                    data-onboarding-track="both"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      selectOnboardingTrack("both");
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      selectOnboardingTrack("both", true);
                    }}
                  >
                    <span className="ks-onb-track-icon" aria-hidden="true">
                      <Icon name="vault" />
                    </span>
                    <div className="ks-onb-track-body">
                      <div className="ks-onb-track-title-row">
                        <span className="ks-onb-track-title">{t("onboarding.trackBothTitle")}</span>
                      </div>
                      <div className="ks-onb-track-desc">{t("onboarding.trackBothDesc")}</div>
                      <div className="ks-onb-track-hint" id="onboarding-track-both-hint">
                        {bothTrackHint ? (
                          <>
                            <Icon name="sparkles" className="ks-onb-track-hint-icon is-accent" />
                            <span>{bothTrackHint}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <span className="ks-onb-track-radio" aria-hidden="true">
                      <i className="ks-onb-track-radio-core" />
                    </span>
                  </button>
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
                          transitionOnboardingStep("configure");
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
                  <span className="ks-onb-subtab-slider" aria-hidden="true" />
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
                      className={`ks-onb-subtab-icon${byokReady ? " is-ready" : ""}`}
                    />
                    <span>{t("onboarding.subtabBuiltin")}</span>
                  </button>
                  <button
                    type="button"
                    className={`ks-onb-subtab-btn${effectiveSubtab === "mcp" ? " active" : ""}`}
                    role="tab"
                    aria-selected={effectiveSubtab === "mcp" ? "true" : "false"}
                    data-onboarding-subtab="mcp"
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
                    aria-label="Provider Presets"
                  >
                    <span ref={presetSliderRef} className="ks-onb-preset-slider" aria-hidden="true" />
                    {PRESET_BUTTONS.map((preset) => {
                      const isLocalPreset = preset.id === "ollama" || preset.id === "lmstudio";
                      const localReachable =
                        isLocalPreset &&
                        Boolean(
                          probe?.local_runtimes?.some(
                            (rt) => rt.id === preset.id && rt.reachable && rt.models.length > 0,
                          ),
                        );
                      const envPresetReady =
                        !isLocalPreset &&
                        Boolean(
                          probe?.env_keys?.some(
                            (k) =>
                              k.present &&
                              (k.provider === preset.id ||
                                k.env_var.toUpperCase().includes(preset.id.toUpperCase())),
                          ),
                        );
                      const presetReady = localReachable || envPresetReady;

                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`ks-onb-preset-btn${
                            s.selectedPreset === preset.id ? " active" : ""
                          }`}
                          data-onboarding-preset={preset.id}
                          data-preset-ready={presetReady ? "true" : "false"}
                          title={presetReady ? t("onboarding.presetDetectedTip") : undefined}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            applyOnboardingPreset(preset.id);
                          }}
                        >
                          <ModelProviderLogo
                            brandId={preset.id}
                            className="ks-onb-brand-logo"
                          />
                          <span className="ks-onb-preset-name">{preset.label}</span>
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
                          <span className="ks-onb-provider-slider" aria-hidden="true" />
                          {(
                            [
                              { id: "openai-compatible", labelKey: "settings.providerCompatTitle" },
                              { id: "openai", labelKey: "settings.providerOpenaiTitle" },
                              { id: "anthropic", labelKey: "settings.providerAnthropicTitle" },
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
                        placeholder="https://api.openai.com/v1"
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
                            placeholder="qwen2.5:14b / deepseek-chat"
                            spellCheck={false}
                            autoComplete="off"
                            onChange={(ev) => setOnboardingModel(ev.target.value)}
                          />
                          <button
                            type="button"
                            className="ks-onb-well-btn"
                            id="onboarding-fetch-models-btn"
                            disabled={s.fetchingModels}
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
                            placeholder={s.apiKeyPlaceholder}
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
                          data-tone={envKeyHit ? "ready" : "muted"}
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
                        disabled={s.testingConnection}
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
                      <span className="ks-onb-perm-slider" aria-hidden="true" />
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
                      <span ref={mcpTabSliderRef} className="ks-onb-mcp-tab-slider" aria-hidden="true" />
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
                        >
                          {mcpHintTextForClient(s.mcpClient, lang)}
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
                          <Icon name={s.copyFlashing ? "check" : "copy"} />
                          <span id="onboarding-copy-mcp-label">
                            {s.copyFlashing
                              ? t("onboarding.copiedLabel")
                              : s.mcpClient === "prompt"
                                ? t("onboarding.copyPromptBtn")
                                : t("agent.copyCmd")}
                          </span>
                        </button>
                      </div>
                      <code key={s.mcpClient} className="ks-onb-code-snippet" id="onboarding-mcp-code">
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
                      <span className="ks-onb-perm-slider" aria-hidden="true" />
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
                        disabled={s.busy}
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

          {/* Step 3: Ready Summary */}
          <div className="ks-onb-panel" data-onboarding-panel="ready" hidden={s.step !== "ready"}>
            <div className="ks-onb-panel-scroll">
              <div className="ks-onb-panel-inner">
                <div className="ks-onb-head ks-onb-stagger-1">
                  <OnboardingReadyHero
                    targets={readyHeroTargets}
                    builtinBrandId={builtinBrand?.id ?? null}
                  />
                  <h2 className="ks-onb-title">{t("onboarding.readyTitle")}</h2>
                  <p className="ks-onb-subtitle">{t("onboarding.readySubtitle")}</p>
                </div>

                <div className="ks-onb-summary-list ks-onb-stagger-2" id="onboarding-summary-list">
                  <button
                    type="button"
                    className="ks-onb-summary-row"
                    data-onboarding-edit-section="builtin"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      editOnboardingSection("builtin");
                    }}
                  >
                    <div className="ks-onb-summary-left">
                      {builtinBrand ? (
                        <ModelProviderLogo
                          brandId={builtinBrand.id}
                          className="ks-onb-brand-logo"
                        />
                      ) : (
                        <Icon
                          name="robot"
                          className={`ks-onb-summary-icon${byokReady ? " is-ready" : ""}`}
                        />
                      )}
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryBuiltinTitle")}
                      </span>
                    </div>
                    <div className="ks-onb-summary-right">
                      <span className="ks-onb-summary-detail">{builtinSummaryDetail}</span>
                      <span className="ks-onb-summary-edit">{t("onboarding.summaryEditAction")}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="ks-onb-summary-row"
                    data-onboarding-edit-section="agent-perm"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      editOnboardingSection("builtin");
                    }}
                  >
                    <div className="ks-onb-summary-left">
                      <Icon name="shieldCheck" className="ks-onb-summary-icon is-accent" />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryAgentPermTitle")}
                      </span>
                    </div>
                    <div className="ks-onb-summary-right">
                      <span className="ks-onb-summary-detail">{permSummaryDetail}</span>
                      <span className="ks-onb-summary-edit">{t("onboarding.summaryEditAction")}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="ks-onb-summary-row"
                    data-onboarding-edit-section="mcp"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      editOnboardingSection("mcp");
                    }}
                  >
                    <div className="ks-onb-summary-left">
                      <Icon
                        name="plug"
                        className={`ks-onb-summary-icon${mcpReadySummary ? " is-ready" : ""}`}
                      />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryMcpTitle")}
                      </span>
                    </div>
                    <div className="ks-onb-summary-right">
                      <span className="ks-onb-summary-detail">{mcpSummaryDetail}</span>
                      <span className="ks-onb-summary-edit">{t("onboarding.summaryEditAction")}</span>
                    </div>
                  </button>
                </div>

                <div className="ks-onb-ready-hint ks-onb-stagger-3" id="onboarding-ready-project-hint">
                  {readyProjectHint}
                </div>

                <div className="ks-onb-footer ks-onb-stagger-3">
                  <div className="ks-onb-footer-inner">
                    <button
                      type="button"
                      className="ks-onb-btn-secondary"
                      id="onboarding-step3-back-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        transitionOnboardingStep("configure");
                      }}
                    >
                      <Icon name="arrowLeft" className="ks-onb-btn-icon" />
                      <span>{t("onboarding.backEditBtn")}</span>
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
                            ? t("onboarding.finishEnterChatBtn")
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
