import { useEffect, useRef } from "react";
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
import { buildMcpClientSnippet } from "../tray/trayModel.ts";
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
  { id: "read_only", labelKey: "settings.mcpPermReadOnly" },
  { id: "confirm_writes", labelKey: "settings.mcpPermConfirmWrites" },
  { id: "allow_writes", labelKey: "settings.mcpPermAllowWrites", recommended: true },
];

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

export function FirstRunOnboardingIsland({ container }: { container?: HTMLElement | null }) {
  const s = useStore(firstRunOnboardingStore);
  const storeSnap = useHudStore((st) => st.snapshot);
  const hudLang = useHudStore((st) => st.lang);
  const snap = storeSnap ?? wb.SNAP;
  const lang = wb.currentLang ?? hudLang;

  const sectionRef = useRef<HTMLElement>(null);
  const apiKeyInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const root = sectionRef.current;
    if (!root) return;
    const activePanel = root.querySelector<HTMLElement>(`[data-onboarding-panel="${s.step}"]`);
    const scroller = activePanel?.querySelector<HTMLElement>(".ks-onb-panel-scroll");
    if (scroller) scroller.scrollTop = 0;
  }, [s.step]);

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
  const builtinTopoMeta =
    s.track === "mcp" && !byokReady ? t("onboarding.summaryBuiltinUnset") : activeModel;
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

  const envChips: string[] = [];
  if (local) {
    envChips.push(
      tf("onboarding.envLocalRuntime", {
        runtime: local.runtimeLabel,
        count: local.models.length,
      }),
    );
  }
  for (const k of presentKeys.slice(0, 2)) {
    envChips.push(tf("onboarding.envApiKey", { env: k.env_var }));
  }
  for (const cli of installedClis.slice(0, 3)) {
    envChips.push(tf("onboarding.envCli", { client: cli.label }));
  }

  const builtinTrackHint = local
    ? tf("onboarding.trackHintBuiltinLocal", {
        runtime: local.runtimeLabel,
        model: local.model,
      })
    : presentKeys[0]
      ? tf("onboarding.trackHintBuiltinEnv", { env: presentKeys[0].env_var })
      : "";
  const mcpTrackHint =
    installedClis.length > 0
      ? tf("onboarding.trackHintMcpCli", {
          clients: installedClis
            .slice(0, 2)
            .map((c) => c.label)
            .join(" / "),
        })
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

  const builtinSummaryDetail =
    byokReady && eff
      ? tf("onboarding.summaryBuiltinReady", {
          provider: eff.provider,
          model: eff.model,
        })
      : t("onboarding.summaryBuiltinUnset");
  const permSummaryDetail = permissionDisplayLabel("agent", s.agentPermission);
  const mcpPermLabel = permissionDisplayLabel("mcp", s.mcpPermission);
  const mcpSummaryDetail =
    s.mcpStatus.state === "ok"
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
          <span className="ks-onb-brand-divider" aria-hidden="true" />
          <span className="ks-onb-header-tag">{t("onboarding.headerTag")}</span>
        </div>

        <div className="ks-onb-steps" role="tablist" aria-label="Onboarding Steps">
          <span className="ks-onb-step-slider" aria-hidden="true" />
          {(
            [
              { step: "mode", num: "01", labelKey: "onboarding.stepMode" },
              { step: "configure", num: "02", labelKey: "onboarding.stepConfigure" },
              { step: "ready", num: "03", labelKey: "onboarding.stepReady" },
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
                <i className="ks-onb-step-dot" aria-hidden="true" />
                <span className="ks-onb-step-num">{item.num}</span>
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <div className="ks-onb-topbar-right">
          <span className="ks-onb-step-counter" id="onboarding-step-counter">
            {`0${activeStepIdx + 1} / 0${ONBOARDING_STEP_ORDER.length}`}
          </span>
          <button
            type="button"
            className="ks-btn"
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
            className="ks-modal-cancel-btn"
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
        {/* Left Architectural Column */}
        <aside className="ks-onb-aside">
          <svg className="ks-onb-grid-bg" aria-hidden="true">
            <defs>
              <pattern
                id="ks-onb-dot-grid"
                width="24"
                height="24"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="1.2" cy="1.2" r="0.75" fill="currentColor" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#ks-onb-dot-grid)" />
          </svg>

          <div className="ks-onb-aside-top">
            <div className="ks-onb-kicker">
              <i className="ks-onb-kicker-dot" aria-hidden="true" />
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
            <div className="ks-onb-visual-caption-row">
              <span className="ks-onb-visual-caption">{t("onboarding.topoTitle")}</span>
              <span className="ks-onb-topo-perm-pill">
                <Icon name="shieldCheck" className="ks-onb-topo-perm-icon" />
                <span id="onboarding-topo-perm-meta">{permTopoMeta}</span>
              </span>
            </div>
            <div className="ks-onb-topo-canvas">
              <div className="ks-onb-topo-col-left">
                <div className="ks-onb-topo-node ks-onb-topo-node-builtin" data-topo-node="builtin">
                  <div className="ks-onb-topo-node-head">
                    <i className="ks-onb-topo-dot" aria-hidden="true" />
                    <Icon name="robot" className="ks-onb-topo-node-icon" />
                    <span className="ks-onb-topo-node-title">
                      {t("onboarding.topoBuiltinNode")}
                    </span>
                  </div>
                  <span className="ks-onb-topo-node-meta" id="onboarding-topo-builtin-meta">
                    {builtinTopoMeta}
                  </span>
                  <i className="ks-onb-topo-port ks-onb-topo-port-out" aria-hidden="true" />
                </div>
                <div className="ks-onb-topo-node ks-onb-topo-node-mcp" data-topo-node="mcp">
                  <div className="ks-onb-topo-node-head">
                    <i className="ks-onb-topo-dot" aria-hidden="true" />
                    <Icon name="plug" className="ks-onb-topo-node-icon" />
                    <span className="ks-onb-topo-node-title">{t("onboarding.topoMcpNode")}</span>
                  </div>
                  <span className="ks-onb-topo-node-meta" id="onboarding-topo-mcp-meta">
                    {clientDisplayLabel(s.mcpClient, lang)}
                  </span>
                  <i className="ks-onb-topo-port ks-onb-topo-port-out" aria-hidden="true" />
                </div>
              </div>
              <div className="ks-onb-topo-connector" aria-hidden="true">
                <svg
                  className="ks-onb-topo-svg"
                  viewBox="0 0 48 148"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path
                    className="ks-onb-topo-base"
                    vectorEffect="non-scaling-stroke"
                    d="M 0 36 C 24 36, 24 74, 48 74"
                  />
                  <path
                    className="ks-onb-topo-signal ks-onb-topo-signal-builtin"
                    vectorEffect="non-scaling-stroke"
                    d="M 0 36 C 24 36, 24 74, 48 74"
                  />
                  <path
                    className="ks-onb-topo-base"
                    vectorEffect="non-scaling-stroke"
                    d="M 0 112 C 24 112, 24 74, 48 74"
                  />
                  <path
                    className="ks-onb-topo-signal ks-onb-topo-signal-mcp"
                    vectorEffect="non-scaling-stroke"
                    d="M 0 112 C 24 112, 24 74, 48 74"
                  />
                </svg>
              </div>
              <div className="ks-onb-topo-node ks-onb-topo-node-vault" data-topo-node="vault">
                <i className="ks-onb-topo-port ks-onb-topo-port-in" aria-hidden="true" />
                <div className="ks-onb-topo-node-head">
                  <i className="ks-onb-topo-dot" aria-hidden="true" />
                  <Icon name="vault" className="ks-onb-topo-node-icon" />
                  <span className="ks-onb-topo-node-title">{t("onboarding.topoVaultNode")}</span>
                </div>
                <span className="ks-onb-topo-node-meta">
                  {hasActiveProject && activeProject?.name
                    ? activeProject.name
                    : t("onboarding.topoVaultSubFallback")}
                </span>
                <div className="ks-onb-vault-tiers" aria-hidden="true">
                  <span className="ks-onb-vault-tier-pill">
                    <i className="ks-onb-tier-dot ks-onb-tier-dot-cases" />
                    cases
                  </span>
                  <span className="ks-onb-vault-tier-pill">
                    <i className="ks-onb-tier-dot ks-onb-tier-dot-principles" />
                    principles
                  </span>
                  <span className="ks-onb-vault-tier-pill">
                    <i className="ks-onb-tier-dot ks-onb-tier-dot-sources" />
                    sources
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="ks-onb-aside-foot">
            <div
              className="ks-onb-env-strip"
              id="onboarding-env-strip"
              data-probing={s.probing && envChips.length === 0 ? "true" : undefined}
              hidden={!s.probing && envChips.length === 0}
            >
              {s.probing && envChips.length === 0 ? (
                <>
                  <i className="ks-onb-env-dot" aria-hidden="true" />
                  <span>{t("onboarding.envScanning")}</span>
                </>
              ) : envChips.length > 0 ? (
                <>
                  <span>{t("onboarding.envDetectedPrefix")}</span>
                  {envChips.map((label) => (
                    <span
                      key={label}
                      className="ks-onb-env-chip"
                      data-ks-tooltip={label}
                      data-ks-tooltip-mode="overflow"
                      data-ks-tooltip-mono="true"
                    >
                      <i className="ks-onb-env-dot" aria-hidden="true" />
                      <span>{label}</span>
                    </span>
                  ))}
                </>
              ) : null}
            </div>
            <div className="ks-onb-pillars">
              <div className="ks-onb-pillar">
                <i className="ks-onb-pillar-dot" aria-hidden="true" />
                <span>{t("onboarding.pillarKeys")}</span>
              </div>
              <div className="ks-onb-pillar">
                <i className="ks-onb-pillar-dot" aria-hidden="true" />
                <span>{t("onboarding.pillarMarkdown")}</span>
              </div>
              <div className="ks-onb-pillar">
                <i className="ks-onb-pillar-dot" aria-hidden="true" />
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
                        <span
                          className="ks-onb-track-badge"
                          data-onboarding-recommended-badge="builtin"
                          hidden={s.recommendedTrack !== "builtin"}
                        >
                          <i className="ks-onb-badge-dot" aria-hidden="true" />
                          <span>{t("onboarding.trackRecommended")}</span>
                        </span>
                      </div>
                      <div className="ks-onb-track-desc">{t("onboarding.trackBuiltinDesc")}</div>
                      <div className="ks-onb-track-hint" id="onboarding-track-builtin-hint">
                        {builtinTrackHint}
                      </div>
                    </div>
                    <span className="ks-onb-track-radio" aria-hidden="true">
                      <i className="ks-onb-track-radio-core" />
                    </span>
                  </button>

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
                        <span
                          className="ks-onb-track-badge"
                          data-onboarding-recommended-badge="mcp"
                          hidden={s.recommendedTrack !== "mcp"}
                        >
                          <i className="ks-onb-badge-dot" aria-hidden="true" />
                          <span>{t("onboarding.trackRecommended")}</span>
                        </span>
                      </div>
                      <div className="ks-onb-track-desc">{t("onboarding.trackMcpDesc")}</div>
                      <div className="ks-onb-track-hint" id="onboarding-track-mcp-hint">
                        {mcpTrackHint}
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
                        <span
                          className="ks-onb-track-badge"
                          data-onboarding-recommended-badge="both"
                          hidden={s.recommendedTrack !== "both"}
                        >
                          <i className="ks-onb-badge-dot" aria-hidden="true" />
                          <span>{t("onboarding.trackRecommended")}</span>
                        </span>
                      </div>
                      <div className="ks-onb-track-desc">{t("onboarding.trackBothDesc")}</div>
                      <div className="ks-onb-track-hint" id="onboarding-track-both-hint">
                        {bothTrackHint}
                      </div>
                    </div>
                    <span className="ks-onb-track-radio" aria-hidden="true">
                      <i className="ks-onb-track-radio-core" />
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div className="ks-onb-footer">
              <span className="ks-onb-footer-note">{t("onboarding.footerShortcutsMode")}</span>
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
                  {t("onboarding.skipBtn")}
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
                  <Icon name="arrowRight" />
                </button>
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
                    <i
                      className={`ks-onb-subtab-dot${byokReady ? " is-ready" : ""}`}
                      id="onboarding-subtab-builtin-dot"
                      aria-hidden="true"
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
                    <i
                      className={`ks-onb-subtab-dot${mcpReadyStage ? " is-ready" : ""}`}
                      id="onboarding-subtab-mcp-dot"
                      aria-hidden="true"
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
                          <i className="ks-onb-local-dot" aria-hidden="true" />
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

                  <div className="ks-onb-section-label">{t("onboarding.presetsLabel")}</div>
                  <div
                    className="ks-onb-presets"
                    id="onboarding-presets-row"
                    role="group"
                    aria-label="Provider Presets"
                  >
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
                      const presetMetaText = localReachable
                        ? t("onboarding.presetMetaDetected")
                        : envPresetReady
                          ? t("onboarding.presetMetaEnvReady")
                          : isLocalPreset
                            ? t("onboarding.presetMetaLocal")
                            : t("onboarding.presetMetaCloud");

                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`ks-onb-preset-btn${
                            s.selectedPreset === preset.id ? " active" : ""
                          }`}
                          data-onboarding-preset={preset.id}
                          data-preset-ready={presetReady ? "true" : "false"}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            applyOnboardingPreset(preset.id);
                          }}
                        >
                          <span className="ks-onb-preset-head">
                            <span className="ks-onb-preset-name">{preset.label}</span>
                            {presetReady ? (
                              <i className="ks-onb-preset-dot" aria-hidden="true" />
                            ) : null}
                          </span>
                          <span className="ks-onb-preset-meta">{presetMetaText}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="ks-onb-protocol-row">
                    <div className="ks-onb-section-label">{t("onboarding.protocolLabel")}</div>
                    <div
                      className="ks-onb-provider-seg"
                      id="onboarding-provider-seg"
                      data-active-onb-provider={s.provider}
                      role="tablist"
                      aria-label="API Protocol"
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

                  <div className="ks-onb-form">
                    <div className="ks-onb-form-grid">
                      <label className="ks-form-field">
                        <span>{t("agent.quickBaseUrl")}</span>
                        <input
                          type="text"
                          id="onboarding-byok-baseurl"
                          value={s.baseUrl}
                          placeholder="https://api.openai.com/v1"
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(ev) => setOnboardingBaseUrl(ev.target.value)}
                        />
                      </label>
                      <label className="ks-form-field">
                        <span>{t("agent.quickApiKey")}</span>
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
                      </label>
                    </div>

                    <label className="ks-form-field">
                      <span>{t("onboarding.modelLabel")}</span>
                      <div className="ks-onb-model-row">
                        <input
                          type="text"
                          id="onboarding-byok-model"
                          value={s.model}
                          placeholder="qwen2.5:14b / deepseek-chat / gpt-4.1"
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(ev) => setOnboardingModel(ev.target.value)}
                        />
                        <button
                          type="button"
                          className="ks-btn"
                          id="onboarding-fetch-models-btn"
                          disabled={s.fetchingModels}
                          aria-busy={s.fetchingModels ? "true" : "false"}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void fetchModelsForOnboarding();
                          }}
                        >
                          <Icon name="sync" className={s.fetchingModels ? "ks-onb-spin" : undefined} />
                          <span>{t("onboarding.fetchModelsBtn")}</span>
                        </button>
                      </div>
                    </label>

                    <div className="ks-onb-fetched-models-wrap" hidden={s.fetchedModels.length === 0}>
                      <div className="ks-onb-section-label">{t("onboarding.fetchedModelsLabel")}</div>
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
                            <i className="ks-onb-model-chip-dot" aria-hidden="true" />
                            <span>{m}</span>
                          </button>
                        ))}
                      </div>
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
                        <Icon name="zap" />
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

                  <div className="ks-onb-security-note">
                    <Icon name="shieldCheck" className="ks-onb-security-icon" />
                    <span>{t("onboarding.securityNote")}</span>
                  </div>

                  <div className="ks-onb-perm-section">
                    <div className="ks-onb-section-label">{t("onboarding.agentPermTitle")}</div>
                    <div
                      className="ks-onb-perm-grid"
                      id="onboarding-agent-permission-row"
                      role="radiogroup"
                      aria-label="Built-in Agent Permission"
                    >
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
                            {perm.recommended ? (
                              <i className="ks-onb-perm-rec-dot" aria-hidden="true" />
                            ) : null}
                            <span>{t(perm.labelKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="ks-onb-perm-desc" id="onboarding-agent-perm-desc">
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
                  <div className="ks-onb-section-label">{t("onboarding.mcpClientLabel")}</div>
                  <div
                    className="ks-onb-mcp-tabs"
                    id="onboarding-mcp-tabs"
                    role="tablist"
                    aria-label="External MCP Clients"
                  >
                    {ONBOARDING_MCP_CLIENTS.map((client) => {
                      const isActive = s.mcpClient === client.id;
                      const isInstalled = installedIds.has(client.id);
                      return (
                        <button
                          key={client.id}
                          type="button"
                          className={`ks-onb-mcp-tab${isActive ? " active" : ""}`}
                          role="tab"
                          aria-selected={isActive ? "true" : "false"}
                          data-onboarding-mcp-client={client.id}
                          data-cli-installed={isInstalled ? "true" : "false"}
                          title={isInstalled ? t("onboarding.mcpInstalledTip") : undefined}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setOnboardingMcpClient(client.id);
                          }}
                        >
                          {client.id === "prompt"
                            ? t("agent.toolPrompt")
                            : lang === "zh"
                              ? client.labelZh
                              : client.labelEn}
                        </button>
                      );
                    })}
                  </div>

                  <div className="ks-onb-code-box">
                    <div className="ks-onb-code-head">
                      <span className="ks-onb-code-hint" id="onboarding-mcp-client-hint">
                        {t(mcpHintKeyForClient(s.mcpClient))}
                      </span>
                      <button
                        type="button"
                        className={`ks-btn${s.copyFlashing ? " is-copied" : ""}`}
                        id="onboarding-copy-mcp-btn"
                        data-onboarding-copy-mcp="true"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void copyOnboardingMcpSnippet();
                        }}
                      >
                        <Icon name={s.copyFlashing ? "check" : "copy"} />
                        <span id="onboarding-copy-mcp-label">
                          {s.copyFlashing ? t("onboarding.copiedLabel") : t("agent.copyCmd")}
                        </span>
                      </button>
                    </div>
                    <code className="ks-onb-code-snippet" id="onboarding-mcp-code">
                      {buildMcpClientSnippet(s.mcpClient)}
                    </code>
                  </div>

                  <div className="ks-onb-probe-bar">
                    <button
                      type="button"
                      className="ks-btn"
                      id="onboarding-mcp-selfcheck-btn"
                      disabled={s.checkingMcp}
                      aria-busy={s.checkingMcp ? "true" : "false"}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void runMcpSelfCheck();
                      }}
                    >
                      <Icon name="activity" />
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

                  <div className="ks-onb-perm-section">
                    <div className="ks-onb-section-label">{t("onboarding.mcpPermTitle")}</div>
                    <div
                      className="ks-onb-perm-grid ks-onb-perm-grid-3"
                      id="onboarding-mcp-permission-row"
                      role="radiogroup"
                      aria-label="External MCP Permission"
                    >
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
                            {perm.recommended ? (
                              <i className="ks-onb-perm-rec-dot" aria-hidden="true" />
                            ) : null}
                            <span>{t(perm.labelKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="ks-onb-perm-desc" id="onboarding-mcp-perm-desc">
                      {permissionDescriptionText("mcp", s.mcpPermission)}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="ks-onb-footer">
              <button
                type="button"
                className="ks-modal-cancel-btn"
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
                <Icon name="arrowLeft" />
                <span>{t("onboarding.backBtn")}</span>
              </button>
              <span className="ks-onb-footer-note">
                {t("onboarding.footerShortcutsConfigure")}
              </span>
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
                  <Icon name="arrowRight" />
                </button>
              </div>
            </div>
          </div>

          {/* Step 3: Ready Summary */}
          <div className="ks-onb-panel" data-onboarding-panel="ready" hidden={s.step !== "ready"}>
            <div className="ks-onb-panel-scroll">
              <div className="ks-onb-panel-inner">
                <div className="ks-onb-head ks-onb-stagger-1">
                  <span className="ks-onb-ready-emblem" aria-hidden="true">
                    <svg
                      className="ks-svg-icon"
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path className="ks-onb-ready-check-path" d="M5 12.5 9.5 17 19 7.5" />
                    </svg>
                  </span>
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
                      <i
                        className={`ks-onb-summary-dot ${byokReady ? "is-ready" : "is-skipped"}`}
                        aria-hidden="true"
                      />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryBuiltinTitle")}
                      </span>
                    </div>
                    <div className="ks-onb-summary-right">
                      <span className="ks-onb-summary-detail">{builtinSummaryDetail}</span>
                      <span className="ks-onb-summary-edit">
                        <span>{t("onboarding.summaryEditAction")}</span>
                        <Icon name="arrowRight" />
                      </span>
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
                      <i className="ks-onb-summary-dot is-ready" aria-hidden="true" />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryAgentPermTitle")}
                      </span>
                    </div>
                    <div className="ks-onb-summary-right">
                      <span className="ks-onb-summary-detail">{permSummaryDetail}</span>
                      <span className="ks-onb-summary-edit">
                        <span>{t("onboarding.summaryEditAction")}</span>
                        <Icon name="arrowRight" />
                      </span>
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
                      <i
                        className={`ks-onb-summary-dot ${
                          mcpReadySummary ? "is-ready" : "is-skipped"
                        }`}
                        aria-hidden="true"
                      />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryMcpTitle")}
                      </span>
                    </div>
                    <div className="ks-onb-summary-right">
                      <span className="ks-onb-summary-detail">{mcpSummaryDetail}</span>
                      <span className="ks-onb-summary-edit">
                        <span>{t("onboarding.summaryEditAction")}</span>
                        <Icon name="arrowRight" />
                      </span>
                    </div>
                  </button>
                </div>

                <div className="ks-onb-ready-hint ks-onb-stagger-3" id="onboarding-ready-project-hint">
                  <Icon
                    name={hasActiveProject ? "chat" : "folderOpen"}
                    className="ks-onb-ready-hint-icon"
                  />
                  <span>{readyProjectHint}</span>
                </div>
              </div>
            </div>

            <div className="ks-onb-footer">
              <button
                type="button"
                className="ks-modal-cancel-btn"
                id="onboarding-step3-back-btn"
                onClick={(ev) => {
                  ev.stopPropagation();
                  transitionOnboardingStep("configure");
                }}
              >
                <Icon name="arrowLeft" />
                <span>{t("onboarding.backEditBtn")}</span>
              </button>
              <span className="ks-onb-footer-note">{t("onboarding.reopenHint")}</span>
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
                  {hasActiveProject ? <Icon name="arrowRight" /> : null}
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
                  <span>{t("onboarding.finishOpenProjectBtn")}</span>
                  <Icon name="arrowRight" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>,
    targetEl,
  );
}
