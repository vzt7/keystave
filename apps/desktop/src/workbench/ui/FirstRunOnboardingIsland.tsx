import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { pickBestLocalRuntime } from "../agent/agentOnboardingModel.ts";
import {
  applyOnboardingLocalRuntime,
  applyOnboardingPreset,
  applyOnboardingProviderProtocol,
  copyOnboardingMcpSnippet,
  dismissFirstRunOnboarding,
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

const AGENT_PERMS: ReadonlyArray<{ id: string; labelKey: string }> = [
  { id: "read_only", labelKey: "onboarding.permReadOnly" },
  { id: "confirm_writes", labelKey: "onboarding.permConfirmWrites" },
  { id: "confirm_risky", labelKey: "onboarding.permConfirmRisky" },
  { id: "autonomous", labelKey: "onboarding.permAutonomous" },
];

const MCP_PERMS: ReadonlyArray<{ id: string; labelKey: string }> = [
  { id: "read_only", labelKey: "settings.mcpPermReadOnly" },
  { id: "confirm_writes", labelKey: "settings.mcpPermConfirmWrites" },
  { id: "allow_writes", labelKey: "settings.mcpPermAllowWrites" },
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
      if (ev.key === "Enter" && !target?.closest?.("button")) {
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
            <svg
              className="ks-brand-wordmark-svg"
              data-brand-wordmark="optima-flared-humanist"
              viewBox="0 0 501.5 73.3"
              height="11.5"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M16.6 39.9Q16.6 50.8 16.7 58.6Q16.8 66.4 17.4 71Q15.7 70.8 13.7 70.8Q11.7 70.8 9.2 70.8Q6.7 70.8 4.7 70.8Q2.7 70.8 1 71Q1.4 64.8 1.6 58.3Q1.8 51.9 1.8 43.6L1.8 30Q1.8 21.7 1.6 15.2Q1.4 8.8 1 2.3Q2.7 2.5 4.7 2.6Q6.7 2.8 9.2 2.8Q11.7 2.8 13.7 2.6Q15.7 2.5 17.4 2.3Q16.9 5.3 16.8 11.3Q16.6 17.3 16.6 24.6L16.6 34.2Q20 30.2 23.9 25.4Q27.8 20.7 31.4 16.2Q35 11.7 37.9 7.9Q40.8 4.2 42.1 2.3Q43.5 2.5 44.9 2.6Q46.3 2.8 47.7 2.8Q49.1 2.8 50.5 2.6Q52 2.5 53.7 2.3Q52 4 48.5 7.8Q45 11.6 41 16Q37.1 20.4 33.5 24.5Q29.9 28.7 27.9 31.1Q31.1 36 35 41.9Q38.9 47.8 42.8 53.4Q46.6 59.1 49.9 63.8Q53.2 68.6 55.2 71Q52.3 70.8 50 70.8Q47.7 70.8 45.5 70.8Q43.3 70.8 41.1 70.8Q39 70.8 36.8 71Q31.7 63.4 26.8 55.5Q21.9 47.7 16.8 39.9L16.6 39.9ZM74.4 30Q74.4 21.7 74.2 15.2Q74 8.8 73.6 2.3Q78.1 2.4 82.5 2.6Q86.9 2.8 91.4 2.8Q98.8 2.8 104.5 2.6Q110.3 2.5 112.3 2.3Q111.9 3.9 111.9 6.5Q111.9 8.1 112 9Q112.1 9.9 112.3 11Q109.4 10.8 105.9 10.6Q102.5 10.4 99.2 10.2Q96 10 93.4 9.9Q90.8 9.8 89.7 9.8Q89.3 15.3 89.2 20.7Q89.2 26.1 89.2 31.6Q95.7 31.5 100.9 31.3Q106.2 31.1 111.9 30.8Q111.6 32.5 111.5 33.4Q111.4 34.3 111.4 35.3Q111.4 36.1 111.5 36.9Q111.7 37.8 111.9 39.4Q100.5 38.5 89.2 38.5Q89.2 41.7 89.1 44.9Q89.1 48.1 89.1 51.3Q89.1 57.8 89.4 63.8Q95.1 63.8 100.8 63.5Q106.5 63.2 112.3 62.5Q112.1 63.6 112 64.5Q111.9 65.4 111.9 67Q111.9 68.6 112 69.5Q112.1 70.4 112.3 71Q109.6 70.9 105.6 70.8Q101.7 70.8 94.8 70.8Q88.7 70.8 84.9 70.8Q81.2 70.8 78.9 70.8Q76.7 70.8 75.5 70.8Q74.4 70.9 73.6 71Q74 64.8 74.2 58.3Q74.4 51.9 74.4 43.6L74.4 30ZM159.7 32.3Q161.7 29.4 163.7 25.7Q165.7 22.1 167.6 18.1Q169.5 14.1 171.3 10Q173.1 6 174.8 2.3Q175.9 2.5 177.1 2.6Q178.2 2.8 179.4 2.8Q180.6 2.8 181.8 2.6Q182.9 2.5 184.2 2.3Q182.5 5.1 179.9 9.6Q177.4 14.2 174.5 19.5Q171.6 24.8 168.6 30.3Q165.7 35.9 163.3 40.6Q163.3 43 163.2 45.4Q163.1 47.9 163.1 50.4Q163.1 55.5 163.2 60.5Q163.4 65.5 164.1 71Q162 70.8 159.8 70.8Q157.7 70.8 155.6 70.8Q153.5 70.8 151.3 70.8Q149.2 70.8 147.1 71Q147.3 66.4 147.8 61.6Q148.3 56.8 148.3 52Q148.3 49.7 148.2 47.3Q148.2 45 148.1 42.7Q145.6 37.7 142.3 31.5Q139.1 25.4 136 19.6Q133 13.8 130.4 9.1Q127.9 4.4 126.7 2.3Q129 2.5 131.2 2.6Q133.4 2.8 135.7 2.8Q138 2.8 140.1 2.6Q142.3 2.5 144.6 2.3Q146.3 6 148.4 10.5Q150.6 15 152.7 19.3Q154.8 23.6 156.6 27.1Q158.4 30.6 159.5 32.3L159.7 32.3ZM233 15.8Q229.8 7.2 220.9 7.2Q216.3 7.2 213.4 9.9Q210.5 12.6 210.5 16.2Q210.5 19.9 212.8 22.2Q215 24.6 218.4 26.5Q221.8 28.4 225.7 30.1Q229.6 31.9 233 34.4Q236.4 37 238.7 40.6Q240.9 44.3 240.9 50Q240.9 55 239 59.1Q237.1 63.3 233.6 66.2Q230.1 69.2 225.2 70.8Q220.4 72.3 214.4 72.3Q209 72.3 204.8 71.1Q200.5 70 198.3 68.3Q199.3 64.8 200 61.9Q200.7 59 201.2 55.6L203.1 55.6Q203.5 57.8 204.6 59.8Q205.7 61.7 207.4 63.2Q209.1 64.7 211.5 65.5Q213.9 66.4 216.9 66.4Q222.9 66.4 225.8 63.4Q228.6 60.4 228.6 56.2Q228.6 52.4 226.4 50Q224.2 47.6 220.9 45.8Q217.6 43.9 213.7 42.1Q209.8 40.4 206.5 37.9Q203.2 35.4 201 31.7Q198.8 28.1 198.8 22.4Q198.8 17.2 200.7 13.2Q202.5 9.2 205.6 6.5Q208.7 3.8 212.8 2.4Q216.8 1 221.3 1Q226.7 1 230.8 2.3Q234.8 3.6 237.7 5.9Q236.8 8.2 236.2 10.3Q235.5 12.5 234.5 15.8L233 15.8ZM275.8 18.6Q275.8 15.7 275.7 13.3Q275.7 10.9 275.5 9.8Q274 9.8 271.8 9.9Q269.6 10 267.1 10.1Q264.6 10.3 262 10.5Q259.4 10.8 257.2 11.1Q257.4 10 257.5 8.9Q257.7 7.8 257.7 6.7Q257.7 5.6 257.5 4.5Q257.4 3.4 257.2 2.3Q260.6 2.4 263.3 2.5Q266.1 2.6 268.9 2.6Q271.8 2.7 275.1 2.8Q278.5 2.8 283.2 2.8Q287.9 2.8 291.2 2.8Q294.6 2.7 297.4 2.6Q300.2 2.6 302.8 2.5Q305.5 2.4 308.6 2.3Q308.4 3.4 308.2 4.5Q308.1 5.6 308.1 6.7Q308.1 7.8 308.2 8.9Q308.4 10 308.6 11.1Q306.6 10.8 304.1 10.5Q301.6 10.3 299.1 10.1Q296.7 10 294.5 9.9Q292.3 9.8 290.8 9.8Q290.7 10.3 290.6 11.2Q290.6 12.1 290.6 13.3L290.6 18.6L290.6 43.6Q290.6 51.9 290.8 58.3Q291 64.8 291.4 71Q289.7 70.8 287.7 70.8Q285.7 70.8 283.2 70.8Q280.7 70.8 278.7 70.8Q276.7 70.8 275 71Q275.4 64.8 275.6 58.3Q275.8 51.9 275.8 43.6L275.8 18.6ZM339.9 21.1Q337.3 27.1 335 32.9Q332.7 38.8 330.5 44.9L348.8 44.9Q346.6 38.8 344.4 32.9Q342.3 27.1 339.9 21.1ZM375.3 71Q372.9 70.8 370.8 70.8Q368.6 70.8 366.5 70.8Q364.4 70.8 362.2 70.8Q360.1 70.8 358 71Q356.4 66.1 354.7 61Q353 55.9 351.1 50.8Q347.9 50.7 344.7 50.6Q341.5 50.6 338.3 50.6Q335.7 50.6 333.1 50.6Q330.5 50.7 327.9 50.8Q325.9 55.9 324.2 61Q322.5 66.1 321.1 71Q319.9 70.8 318.8 70.8Q317.6 70.8 316.4 70.8Q315.2 70.8 314 70.8Q312.8 70.8 311.4 71Q312.6 68.4 314.6 63.8Q316.6 59.2 319 53.4Q321.4 47.6 324.1 40.9Q326.9 34.3 329.6 27.5Q332.4 20.7 335.1 14.1Q337.7 7.5 339.9 1.8Q340.9 2 341.8 2.1Q342.7 2.3 343.7 2.3Q344.7 2.3 345.6 2.1Q346.5 2 347.5 1.8Q350.7 10.3 354.4 20Q358 29.7 361.7 39Q365.4 48.4 368.9 56.8Q372.4 65.2 375.3 71ZM415.6 52.5Q420.8 39.8 425.7 26.9Q430.6 14.1 434.5 2.3Q437 2.8 438.9 2.8Q440.8 2.8 443.3 2.3Q440.8 8.2 437.3 16.5Q433.8 24.8 430 34.1Q426.2 43.4 422.5 53Q418.8 62.6 415.9 71Q413.9 70.8 411.5 70.8Q409.1 70.8 407.1 71Q405.6 67 403.4 61.3Q401.3 55.6 398.8 49.2Q396.4 42.8 393.7 36.1Q391 29.4 388.5 23.1Q386 16.9 383.8 11.5Q381.6 6.1 380 2.3Q382.3 2.5 384.5 2.6Q386.8 2.8 389 2.8Q391.2 2.8 393.4 2.6Q395.6 2.5 397.8 2.3Q399.5 7.9 401.6 14.1Q403.8 20.3 406.1 26.7Q408.4 33.2 410.8 39.7Q413.3 46.2 415.6 52.5ZM462.6 30Q462.6 21.7 462.4 15.2Q462.2 8.8 461.8 2.3Q466.3 2.4 470.7 2.6Q475.1 2.8 479.6 2.8Q487 2.8 492.7 2.6Q498.5 2.5 500.5 2.3Q500.1 3.9 500.1 6.5Q500.1 8.1 500.2 9Q500.3 9.9 500.5 11Q497.6 10.8 494.1 10.6Q490.7 10.4 487.4 10.2Q484.2 10 481.6 9.9Q479 9.8 477.9 9.8Q477.5 15.3 477.4 20.7Q477.4 26.1 477.4 31.6Q483.9 31.5 489.1 31.3Q494.4 31.1 500.1 30.8Q499.8 32.5 499.7 33.4Q499.6 34.3 499.6 35.3Q499.6 36.1 499.8 36.9Q499.9 37.8 500.1 39.4Q488.7 38.5 477.4 38.5Q477.4 41.7 477.3 44.9Q477.3 48.1 477.3 51.3Q477.3 57.8 477.6 63.8Q483.3 63.8 489 63.5Q494.7 63.2 500.5 62.5Q500.3 63.6 500.2 64.5Q500.1 65.4 500.1 67Q500.1 68.6 500.2 69.5Q500.3 70.4 500.5 71Q497.8 70.9 493.8 70.8Q489.9 70.8 483 70.8Q476.9 70.8 473.1 70.8Q469.4 70.8 467.1 70.8Q464.9 70.8 463.7 70.8Q462.6 70.9 461.8 71Q462.2 64.8 462.4 58.3Q462.6 51.9 462.6 43.6L462.6 30Z"
                fill="currentColor"
              />
            </svg>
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
                width="32"
                height="32"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="1.5" cy="1.5" r="0.9" fill="currentColor" />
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
              <span className="ks-onb-topo-perm-pill" id="onboarding-topo-perm-meta">
                {permTopoMeta}
              </span>
            </div>
            <div className="ks-onb-topo-canvas">
              <svg
                className="ks-onb-topo-svg"
                viewBox="0 0 420 176"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path className="ks-onb-topo-base" d="M 164 44 C 232 44, 214 88, 280 88" />
                <path
                  className="ks-onb-topo-signal ks-onb-topo-signal-builtin"
                  d="M 164 44 C 232 44, 214 88, 280 88"
                />
                <path className="ks-onb-topo-base" d="M 164 132 C 232 132, 214 88, 280 88" />
                <path
                  className="ks-onb-topo-signal ks-onb-topo-signal-mcp"
                  d="M 164 132 C 232 132, 214 88, 280 88"
                />
              </svg>
              <div className="ks-onb-topo-col-left">
                <div className="ks-onb-topo-node ks-onb-topo-node-builtin" data-topo-node="builtin">
                  <div className="ks-onb-topo-node-head">
                    <i className="ks-onb-topo-dot" aria-hidden="true" />
                    <span className="ks-onb-topo-node-title">
                      {t("onboarding.topoBuiltinNode")}
                    </span>
                  </div>
                  <span className="ks-onb-topo-node-meta" id="onboarding-topo-builtin-meta">
                    {builtinTopoMeta}
                  </span>
                </div>
                <div className="ks-onb-topo-node ks-onb-topo-node-mcp" data-topo-node="mcp">
                  <div className="ks-onb-topo-node-head">
                    <i className="ks-onb-topo-dot" aria-hidden="true" />
                    <span className="ks-onb-topo-node-title">{t("onboarding.topoMcpNode")}</span>
                  </div>
                  <span className="ks-onb-topo-node-meta" id="onboarding-topo-mcp-meta">
                    {clientDisplayLabel(s.mcpClient, lang)}
                  </span>
                </div>
              </div>
              <div className="ks-onb-topo-spacer" aria-hidden="true" />
              <div className="ks-onb-topo-node ks-onb-topo-node-vault" data-topo-node="vault">
                <div className="ks-onb-topo-node-head">
                  <i className="ks-onb-topo-dot" aria-hidden="true" />
                  <span className="ks-onb-topo-node-title">{t("onboarding.topoVaultNode")}</span>
                </div>
                <span className="ks-onb-topo-node-meta">~/.keystave/</span>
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
                      <svg
                        className="ks-svg-icon mgc-icon"
                        data-mgc="mgc_bot_line"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <rect width="16" height="12" x="4" y="8" rx="3" />
                        <path d="M12 4v4" />
                        <path d="M9 4h6" />
                        <circle cx="9.5" cy="13.5" r="1.15" fill="currentColor" stroke="none" />
                        <circle cx="14.5" cy="13.5" r="1.15" fill="currentColor" stroke="none" />
                        <path d="M2 14h2" />
                        <path d="M20 14h2" />
                      </svg>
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
                          {t("onboarding.trackRecommended")}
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
                      <svg
                        className="ks-svg-icon mgc-icon"
                        data-mgc="mgc_plug_line"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M9 3v5" />
                        <path d="M15 3v5" />
                        <path d="M6 8h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z" />
                        <path d="M12 18v3" />
                      </svg>
                    </span>
                    <div className="ks-onb-track-body">
                      <div className="ks-onb-track-title-row">
                        <span className="ks-onb-track-title">{t("onboarding.trackMcpTitle")}</span>
                        <span
                          className="ks-onb-track-badge"
                          data-onboarding-recommended-badge="mcp"
                          hidden={s.recommendedTrack !== "mcp"}
                        >
                          {t("onboarding.trackRecommended")}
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
                      <svg
                        className="ks-svg-icon mgc-icon"
                        data-mgc="mgc_layers_line"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 3 2 8.5 12 14l10-5.5L12 3Z" />
                        <path d="m2 13.5 10 5.5 10-5.5" />
                        <path d="m2 17.5 10 5.5 10-5.5" />
                      </svg>
                    </span>
                    <div className="ks-onb-track-body">
                      <div className="ks-onb-track-title-row">
                        <span className="ks-onb-track-title">{t("onboarding.trackBothTitle")}</span>
                        <span
                          className="ks-onb-track-badge"
                          data-onboarding-recommended-badge="both"
                          hidden={s.recommendedTrack !== "both"}
                        >
                          {t("onboarding.trackRecommended")}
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
                  {t("onboarding.nextBtn")}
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
                        <span className="ks-onb-local-text" id="onboarding-local-detect-text">
                          {local
                            ? tf("onboarding.localDetected", {
                                runtime: local.runtimeLabel,
                                count: local.models.length,
                                model: local.model,
                              })
                            : ""}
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
                    {PRESET_BUTTONS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`ks-onb-preset-btn${
                          s.selectedPreset === preset.id ? " active" : ""
                        }`}
                        data-onboarding-preset={preset.id}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          applyOnboardingPreset(preset.id);
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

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
                              <svg
                                className="ks-svg-icon"
                                id="onboarding-apikey-eye-show"
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.75"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                                <circle cx="12" cy="12" r="3" />
                              </svg>
                            ) : (
                              <svg
                                className="ks-svg-icon"
                                id="onboarding-apikey-eye-hide"
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.75"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
                                <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
                                <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
                                <path d="m2 2 20 20" />
                              </svg>
                            )}
                          </button>
                        </div>
                        <span className="ks-onb-field-hint" id="onboarding-apikey-hint">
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
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void fetchModelsForOnboarding();
                          }}
                        >
                          {t("onboarding.fetchModelsBtn")}
                        </button>
                      </div>
                    </label>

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
                          {m}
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
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void testConnectionForOnboarding();
                        }}
                      >
                        {t("onboarding.testConnectionBtn")}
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

                  <div className="ks-onb-security-note">{t("onboarding.securityNote")}</div>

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
                            {t(perm.labelKey)}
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
                      return (
                        <button
                          key={client.id}
                          type="button"
                          className={`ks-onb-mcp-tab${isActive ? " active" : ""}`}
                          role="tab"
                          aria-selected={isActive ? "true" : "false"}
                          data-onboarding-mcp-client={client.id}
                          data-cli-installed={installedIds.has(client.id) ? "true" : "false"}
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
                        className="ks-btn"
                        id="onboarding-copy-mcp-btn"
                        data-onboarding-copy-mcp="true"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void copyOnboardingMcpSnippet();
                        }}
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
                        >
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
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
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void runMcpSelfCheck();
                      }}
                    >
                      {t("onboarding.mcpSelfCheckBtn")}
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
                            {t(perm.labelKey)}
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
                {t("onboarding.backBtn")}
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
                  <div className="ks-onb-summary-row">
                    <div className="ks-onb-summary-left">
                      <i
                        className={`ks-onb-summary-dot ${byokReady ? "is-ready" : "is-skipped"}`}
                        aria-hidden="true"
                      />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryBuiltinTitle")}
                      </span>
                    </div>
                    <span className="ks-onb-summary-detail">{builtinSummaryDetail}</span>
                  </div>
                  <div className="ks-onb-summary-row">
                    <div className="ks-onb-summary-left">
                      <i className="ks-onb-summary-dot is-ready" aria-hidden="true" />
                      <span className="ks-onb-summary-title">
                        {t("onboarding.summaryAgentPermTitle")}
                      </span>
                    </div>
                    <span className="ks-onb-summary-detail">{permSummaryDetail}</span>
                  </div>
                  <div className="ks-onb-summary-row">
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
                    <span className="ks-onb-summary-detail">{mcpSummaryDetail}</span>
                  </div>
                </div>

                <div className="ks-onb-ready-hint ks-onb-stagger-3" id="onboarding-ready-project-hint">
                  {readyProjectHint}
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
                {t("onboarding.backEditBtn")}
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
                  {t("onboarding.finishOpenProjectBtn")}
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
