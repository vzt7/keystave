import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Popover, PopoverContent } from "#components/ui/popover";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import {
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
} from "../agent/agentOnboardingModel.ts";
import { renderAgentPanel } from "../agent/agentRender.ts";
import {
  closeAgentQuickConfirmPopover,
  confirmAgentQuickConfirmPopover,
  externalMcpOnboardPrompt,
  requestEnableLocalModelWithPopover,
} from "../agent/agentSkills.ts";
import { openMutationsSidebarPanel } from "../sidebar/leftSidebar.ts";
import { agentStore } from "../agent/agentStore.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { isLocalChatEndpoint } from "../settings/byokModel.ts";
import { syncByokEnableToggleUi, syncByokSettingsAndRuntimeUi } from "../settings/byokSettings.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { buildMcpClientSnippet } from "../tray/trayModel.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";
import { CopyFallback, CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";
import { useHudStore } from "./useHudStore.ts";

interface ToolTabSpec {
  kind: "prompt" | "cursor" | "dsh" | "opencode" | "codex" | "pi";
  tabLabelKey?: string;
  tabLabelStatic?: string;
  panelTitleKey?: string;
  panelTitleStatic?: string;
  hintKey: string;
  copyLabelKey: string;
}

const TOOL_TABS: ToolTabSpec[] = [
  {
    kind: "prompt",
    tabLabelKey: "agent.toolPrompt",
    panelTitleKey: "agent.toolPromptTitle",
    hintKey: "agent.toolPromptHint",
    copyLabelKey: "agent.copyPrompt",
  },
  {
    kind: "cursor",
    tabLabelStatic: "Cursor",
    panelTitleStatic: "Cursor",
    hintKey: "agent.toolCursorHint",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "dsh",
    tabLabelStatic: "DSH",
    panelTitleStatic: "DSH (DeepSeek Harness)",
    hintKey: "agent.toolDshHint",
    copyLabelKey: "agent.copyCliCmd",
  },
  {
    kind: "opencode",
    tabLabelStatic: "OpenCode",
    panelTitleStatic: "OpenCode",
    hintKey: "agent.toolOpenCodeHint",
    copyLabelKey: "agent.copyCliCmd",
  },
  {
    kind: "codex",
    tabLabelStatic: "Codex CLI",
    panelTitleStatic: "Codex CLI",
    hintKey: "agent.toolCodexHint",
    copyLabelKey: "agent.copyCliCmd",
  },
  {
    kind: "pi",
    tabLabelStatic: "Pi",
    panelTitleStatic: "Pi",
    hintKey: "agent.toolPiHint",
    copyLabelKey: "agent.copyCmd",
  },
];

function defaultPresetValues(prov: PiProviderKind): { baseUrl: string; model: string } {
  if (prov === "openai") {
    return {
      baseUrl: "https://api.openai.com/v1",
      model: "",
    };
  }
  return { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" };
}

export function AgentQuickConfirmPopoverPortal() {
  useHudStore((s) => s.lang);
  const pop = useStore(agentStore, (s) => s.agentQuickConfirm);

  const cancelRef = useRef<HTMLButtonElement>(null);
  if (!pop.isOpen || !pop.payload || !pop.trigger) return null;

  const payload = pop.payload;
  const confirmTone =
    payload.kind === "confirm_agent_turn" ? (payload.tone ?? "default") : "default";
  const titleText =
    payload.kind === "enable_local_model" ? t("agent.localConfirmTitle") : payload.title;
  const badgeText =
    payload.kind === "enable_local_model" ? t("agent.localConfirmBadge") : payload.badge;
  const targetCode =
    payload.kind === "enable_local_model"
      ? `${payload.runtimeLabel} / ${payload.model}`
      : payload.targetCode;
  const descText =
    payload.kind === "enable_local_model" ? t("agent.localConfirmDesc") : payload.description;
  const submitText =
    payload.kind === "enable_local_model" ? t("agent.localConfirmSubmit") : payload.submitLabel;

  return (
    <Popover open modal="trap-focus" onOpenChange={(open, details) => {
      // The workbench handles outside presses and repeated activation of the same trigger.
      if (!open && details.reason === "escape-key") closeAgentQuickConfirmPopover("cancel");
    }}>
      <PopoverContent
        anchor={pop.trigger}
        align="start"
        collisionPadding={12}
        initialFocus={cancelRef}
        finalFocus={false}
        className="source-extract-confirm-popover open"
        id="agent-quick-confirm-popover"
        aria-label={titleText}
        data-confirm-open="true"
        data-confirm-kind={payload.kind}
        data-confirm-tone={confirmTone}
      >
        <div className="source-extract-confirm-top">
          <div className="source-extract-confirm-head">
            <span className="source-extract-confirm-dot" aria-hidden="true" />
            <span className="source-extract-confirm-title">{titleText}</span>
          </div>
          <span className="source-extract-confirm-badge">{badgeText}</span>
        </div>
        <div className="source-extract-confirm-meta">
          <code>{targetCode}</code>
        </div>
        <div className="source-extract-confirm-desc">{descText}</div>
        <div className="source-extract-confirm-actions">
          <button
            type="button"
            className="source-extract-confirm-btn is-ghost"
            ref={cancelRef}
            data-quick-confirm-action="cancel"
            onClick={(ev) => {
              ev.stopPropagation();
              closeAgentQuickConfirmPopover("cancel");
            }}
          >
            {t("modal.cancelBtn")}
          </button>
          <button
            type="button"
            className="source-extract-confirm-btn is-primary"
            data-quick-confirm-action="confirm"
            onClick={(ev) => {
              ev.stopPropagation();
              confirmAgentQuickConfirmPopover();
            }}
          >
            {submitText}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export type LaunchpadTrack = "builtin" | "mcp";

export interface AgentLaunchpadIslandProps {
  container?: HTMLElement | null;
}

export function AgentLaunchpadIsland({ container }: AgentLaunchpadIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(agentStore, (s) => s.launchpadRev);
  const quickConfirm = useStore(agentStore, (s) => s.agentQuickConfirm);

  const [selectedTrack, setSelectedTrack] = useState<LaunchpadTrack | null>(null);
  const [quickProvider, setQuickProvider] = useState<PiProviderKind>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:11434/v1");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("qwen2.5:14b");
  const [quickPhase, setQuickPhase] = useState<"idle" | "listing" | "saving">("idle");
  const quickRequest = useRef(0);
  const settingsOpen = useStore(dialogStore, (s) => s.settings.open);
  const [quickStatus, setQuickStatus] = useState<{ state?: "ok" | "error"; text: string }>({
    text: "",
  });
  const [activeToolTab, setActiveToolTab] = useState<ToolTabSpec["kind"]>("prompt");

  const trackTabsRef = useRef<HTMLDivElement | null>(null);
  const toolTabsRef = useRef<HTMLDivElement | null>(null);

  const snap = storeSnap ?? wb.SNAP;
  const probe = wb.agentEnvProbe;
  const lang = hudLang ?? wb.currentLang;

  const mcpCalls = snap?.system_tray?.mcp_call_count ?? 0;
  const mcpAgent = snap?.system_tray?.last_mcp_agent?.replace(/^mcp:/, "") ?? "";
  const isMcpConnected = Boolean(mcpCalls > 0 && mcpAgent);
  const activeTrack: LaunchpadTrack = selectedTrack ?? (isMcpConnected ? "mcp" : "builtin");

  const { copy, copiedKind, manual } = useCopyFeedback(JSON.stringify([
    snap?.active_project_id,
    snap?.active_project_root,
    snap?.active_branch_id,
    activeTrack,
    activeToolTab,
    hudLang,
  ]));

  const trackTabsSliderHandle = useSlidingTabIndicator(
    trackTabsRef,
    {
      activeSelector: ".ap-launchpad-track-btn.active",
      axis: "x",
    },
    [activeTrack, isMcpConnected, lang],
  );

  const toolTabsSliderHandle = useSlidingTabIndicator(
    toolTabsRef,
    {
      activeSelector: ".ap-hijack-tab-btn.active",
      axis: "x",
      scrollActiveIntoView: true,
      scrollPaddingPx: 8,
      isVisible: activeTrack === "mcp",
    },
    [activeToolTab, lang],
  );

  const selectTrack = (next: LaunchpadTrack) => {
    setSelectedTrack(next);
    requestAnimationFrame(() => trackTabsSliderHandle.current?.sync());
  };

  const cancelQuick = () => {
    ++quickRequest.current;
    setQuickPhase("idle");
    setQuickStatus({ text: "" });
  };

  useLayoutEffect(() => {
    cancelQuick();
    setApiKey("");
    return () => { ++quickRequest.current; };
  }, [snap?.active_project_id, snap?.active_project_root, settingsOpen]);

  const selectQuickProvider = (prov: PiProviderKind) => {
    if (prov === quickProvider && defaultPresetValues(prov).baseUrl === baseUrl.trim()) return;
    cancelQuick();
    setApiKey("");
    setQuickProvider(prov);
    const defaults = defaultPresetValues(prov);
    setBaseUrl(defaults.baseUrl);
    setModel(defaults.model);
    const envHit = wb.agentEnvProbe?.env_keys?.find((k) => k.provider === prov && k.present);
    setQuickStatus({
      text: envHit ? t("agent.quickEnvHint").replace("{env}", envHit.env_var) : "",
    });
  };

  const activateBuiltInQuick = async (params: {
    provider: PiProviderKind;
    baseUrl: string;
    model: string;
    apiKey?: string;
  }) => {
    if (quickPhase !== "idle" || settingsOpen) return;
    const request = ++quickRequest.current;
    const cleanUrl = params.baseUrl.trim() || "http://127.0.0.1:11434/v1";
    const cleanKey = params.apiKey?.trim() || undefined;
    // A detected provider credential belongs to the preset, never an arbitrary edited URL.
    const detectedEnvVar = !cleanKey && cleanUrl === defaultPresetValues(params.provider).baseUrl
      ? wb.agentEnvProbe?.env_keys?.find((k) => k.provider === params.provider && k.present)?.env_var
      : undefined;
    const isLocal = isLocalChatEndpoint(params.provider, cleanUrl);
    let cleanModel = params.model.trim() || (isLocal ? "qwen2.5:14b" : "");
    const config = {
      scope: "global" as const,
      provider: params.provider,
      base_url: cleanUrl,
      api_key: cleanKey,
      api_key_env: detectedEnvVar,
    };
    try {
      if (!isLocal) {
        setQuickPhase("listing");
        setQuickStatus({ text: t("settings.byokFetchingModels") });
        const invoke = getTauriInvoke();
        const listed = await invoke?.("byok_list_models", { draft: config });
        if (request !== quickRequest.current) return;
        const models: string[] = Array.isArray(listed)
          ? listed.filter((id) => typeof id === "string" && id.trim())
          : [];
        if (cleanModel && !models.includes(cleanModel)) {
          setQuickStatus({ state: "error", text: t("settings.byokUnlistedModel") });
          return;
        }
        cleanModel ||= models[0]?.trim() ?? "";
      }
      if (!cleanModel) {
        const text = lang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first";
        setQuickStatus({ state: "error", text });
        return;
      }
      setQuickPhase("saving");
      setQuickStatus({ text: t("agent.quickEnabling") });
      const { error } = await callIpcResult("configure_byok_provider", {
        ...config,
        enabled: true,
        override_global: false,
        model: cleanModel,
        models: [cleanModel],
      });
      if (request !== quickRequest.current) return;
      if (error) {
        setQuickStatus({ state: "error", text: error });
        showToast(error, "AGENT");
        return;
      }
      setApiKey("");
      setQuickStatus({ state: "ok", text: "" });
      syncByokSettingsAndRuntimeUi(true);
      renderAgentPanel();
      showToast(t("agent.quickEnabledToast"), "AGENT");
    } catch (error) {
      if (request === quickRequest.current) {
        setQuickStatus({ state: "error", text: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (request === quickRequest.current) setQuickPhase("idle");
    }
  };

  const handleCopySnippet = (kind: ToolTabSpec["kind"]) => copy(kind, buildMcpClientSnippet(kind));

  const targetEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById("agent-byok-hijack-view") : null);

  // Derived project chip, MCP status, and local runtime detection
  const projectChipText = (() => {
    if (!snap || snap.has_active_project === false) return "";
    const onboard = resolveProjectOnboardingState(snap);
    if (onboard.unextractedSources > 0) {
      return tf("agent.onboardImportedBadge", { n: onboard.unextractedSources });
    }
    return onboard.projectName || "";
  })();

  const mcpStatusText = isMcpConnected
    ? tf("agent.launchpadMcpConnected", { agent: mcpAgent, n: mcpCalls })
    : t("agent.launchpadMcpTag");

  const localRuntime = pickBestLocalRuntime(probe);

  return (
    <>
      {targetEl
        ? createPortal(
            <div
              className="ap-hijack-sheet ap-launchpad-sheet"
              data-active-launchpad-track={activeTrack}
            >
              <div className="ap-hijack-badge-row">
                <span className="ap-hijack-status-tag" id="agent-hijack-status-tag">
                  {t("agent.hijackBadge")}
                </span>
                <span
                  className="ap-launchpad-project-chip"
                  id="agent-launchpad-project-chip"
                  hidden={!projectChipText}
                >
                  {projectChipText}
                </span>
              </div>
              <div className="ap-hijack-title">{t("agent.hijackTitle")}</div>
              <div className="ap-hijack-desc">{t("agent.hijackDesc")}</div>

              <div
                className="ap-launchpad-track-tabs"
                id="agent-launchpad-track-tabs"
                role="tablist"
                aria-label={t("agent.launchpadTrackTabsLabel")}
                data-active-launchpad-track={activeTrack}
                ref={trackTabsRef}
                onKeyDown={(ev) => {
                  if (
                    ev.key !== "ArrowLeft" &&
                    ev.key !== "ArrowRight" &&
                    ev.key !== "Home" &&
                    ev.key !== "End"
                  ) {
                    return;
                  }
                  ev.preventDefault();
                  const next: LaunchpadTrack =
                    ev.key === "Home"
                      ? "builtin"
                      : ev.key === "End"
                        ? "mcp"
                        : activeTrack === "builtin"
                          ? "mcp"
                          : "builtin";
                  selectTrack(next);
                  trackTabsRef.current
                    ?.querySelector<HTMLButtonElement>(`[data-launchpad-track="${next}"]`)
                    ?.focus();
                }}
              >
                <span
                  className="ap-launchpad-track-slider"
                  data-slot="tab-slider"
                  aria-hidden="true"
                />
                <button
                  type="button"
                  id="agent-launchpad-tab-builtin"
                  className={`ap-launchpad-track-btn${activeTrack === "builtin" ? " active" : ""}`}
                  role="tab"
                  aria-selected={activeTrack === "builtin" ? "true" : "false"}
                  aria-controls="agent-launchpad-builtin-card"
                  tabIndex={activeTrack === "builtin" ? 0 : -1}
                  data-launchpad-track="builtin"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    selectTrack("builtin");
                  }}
                >
                  <Icon name="robot" className="ap-launchpad-track-icon" />
                  <span>{t("agent.launchpadBuiltinTitle")}</span>
                </button>
                <button
                  type="button"
                  id="agent-launchpad-tab-mcp"
                  className={`ap-launchpad-track-btn${activeTrack === "mcp" ? " active" : ""}`}
                  role="tab"
                  aria-selected={activeTrack === "mcp" ? "true" : "false"}
                  aria-controls="agent-launchpad-mcp-card"
                  tabIndex={activeTrack === "mcp" ? 0 : -1}
                  data-launchpad-track="mcp"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    selectTrack("mcp");
                  }}
                >
                  <Icon name="plug" className="ap-launchpad-track-icon" />
                  <span>{t("agent.launchpadMcpTitle")}</span>
                  {isMcpConnected ? (
                    <span
                      className="ap-launchpad-live-dot"
                      data-mcp-connected-dot="true"
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              </div>

              <div className="ap-launchpad-panels">
                {/* Track A: Built-in Agent */}
                <div
                  className={`ap-launchpad-card ap-launchpad-panel${activeTrack === "builtin" ? " active" : ""}`}
                  id="agent-launchpad-builtin-card"
                  role="tabpanel"
                  aria-labelledby="agent-launchpad-tab-builtin"
                  hidden={activeTrack !== "builtin"}
                >
                  <div className="ap-launchpad-panel-lead">
                    <p className="ap-launchpad-card-desc">{t("agent.launchpadBuiltinDesc")}</p>
                    <span className="ap-launchpad-tag">{t("agent.launchpadBuiltinTag")}</span>
                  </div>

                  <div
                    className="ap-launchpad-local-banner"
                    id="agent-launchpad-local-detect"
                    hidden={!localRuntime}
                  >
                    {localRuntime ? (
                      <>
                        <span className="ap-launchpad-local-label">
                          <span className="ap-launchpad-status-dot is-live" aria-hidden="true" />
                          <span>
                            {tf("agent.quickLocalDetected", {
                              runtime: localRuntime.runtimeLabel,
                              model: localRuntime.model,
                            })}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="ks-btn cmdk-trigger"
                          data-quick-local-enable="true"
                          disabled={quickPhase !== "idle"}
                          data-local-runtime={localRuntime.runtimeLabel}
                          data-local-base-url={localRuntime.baseUrl}
                          data-local-model={localRuntime.model}
                          aria-haspopup="dialog"
                          aria-expanded={
                            quickConfirm.isOpen &&
                            quickConfirm.actionKey ===
                              `local:${localRuntime.baseUrl}::${localRuntime.model}`
                              ? "true"
                              : "false"
                          }
                          onClick={(ev) => {
                            ev.stopPropagation();
                            requestEnableLocalModelWithPopover(
                              ev.currentTarget,
                              {
                                runtimeLabel: localRuntime.runtimeLabel,
                                baseUrl: localRuntime.baseUrl,
                                model: localRuntime.model,
                              },
                              () =>
                                activateBuiltInQuick({
                                  provider: "openai-compatible",
                                  baseUrl: localRuntime.baseUrl,
                                  model: localRuntime.model,
                                }),
                            );
                          }}
                        >
                          {t("agent.quickLocalEnableBtn")}
                        </button>
                      </>
                    ) : null}
                  </div>

                  <div className="ap-quick-form">
                    <div className="ap-quick-field">
                      <div className="ap-quick-field-head">
                        <label htmlFor="agent-quick-baseurl-input">{t("agent.quickBaseUrl")}</label>
                        <div
                          className="ap-quick-provider-row"
                          id="agent-quick-provider-row"
                          role="tablist"
                          aria-label={t("agent.quickProtocolLabel")}
                          data-active-quick-provider={quickProvider}
                        >
                          <span
                            className="ap-quick-provider-slider"
                            data-slot="tab-slider"
                            aria-hidden="true"
                          />
                          {(
                            [
                              ["openai-compatible", "settings.providerCompatTitle"],
                              ["openai", "settings.providerOpenaiTitle"],
                            ] as const
                          ).map(([prov, labelKey]) => (
                            <button
                              key={prov}
                              type="button"
                              className={`ap-quick-provider-btn${quickProvider === prov ? " active" : ""}`}
                              data-quick-provider={prov}
                              disabled={quickPhase === "saving"}
                              role="tab"
                              aria-selected={quickProvider === prov ? "true" : "false"}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                selectQuickProvider(prov);
                              }}
                            >
                              {t(labelKey)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="text"
                        id="agent-quick-baseurl-input"
                        placeholder={
                          quickProvider === "openai"
                            ? "https://api.openai.com/v1"
                            : "http://127.0.0.1:11434/v1"
                        }
                        value={baseUrl}
                        spellCheck={false}
                        autoComplete="off"
                        readOnly={quickPhase === "saving"}
                        onChange={(ev) => {
                          cancelQuick();
                          if (ev.target.value.trim() !== baseUrl.trim()) {
                            setApiKey("");
                            setModel("");
                          }
                          setBaseUrl(ev.target.value);
                        }}
                      />
                    </div>
                    <div className="ap-quick-form-grid">
                      <label className="ap-quick-field">
                        <span>{t("agent.quickModel")}</span>
                        <input
                          type="text"
                          id="agent-quick-model-input"
                          placeholder="qwen2.5:14b / provider-model-id"
                          value={model}
                          spellCheck={false}
                          autoComplete="off"
                          readOnly={quickPhase === "saving"}
                          onChange={(ev) => {
                            cancelQuick();
                            setModel(ev.target.value);
                          }}
                        />
                      </label>
                      <label className="ap-quick-field">
                        <span>{t("agent.quickApiKey")}</span>
                        <input
                          type="password"
                          id="agent-quick-apikey-input"
                          placeholder="sk-..."
                          value={apiKey}
                          autoComplete="off"
                          readOnly={quickPhase === "saving"}
                          onChange={(ev) => {
                            cancelQuick();
                            setApiKey(ev.target.value);
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  <div
                    className="ap-quick-status"
                    id="agent-quick-status"
                    role="status"
                    aria-live="polite"
                    data-state={quickStatus.state}
                  >
                    {quickStatus.text}
                  </div>

                  <div className="ap-launchpad-card-foot">
                    <button
                      type="button"
                      className="ks-modal-submit-btn ap-quick-enable-btn"
                      id="agent-quick-enable-btn"
                      disabled={quickPhase !== "idle"}
                      aria-busy={quickPhase !== "idle"}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void activateBuiltInQuick({
                          provider: quickProvider,
                          baseUrl,
                          model,
                          apiKey,
                        });
                      }}
                    >
                      <span>{t("agent.quickEnableBtn")}</span>
                    </button>
                    <button
                      type="button"
                      className="ks-btn"
                      id="agent-hijack-open-byok-btn"
                      disabled={quickPhase === "saving"}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openSettingsModalAtTab("byok");
                        wb.editingByokEnabled = true;
                        syncByokEnableToggleUi();
                      }}
                    >
                      <span>{t("agent.hijackOpenByokBtn")}</span>
                    </button>
                  </div>
                </div>

                {/* Track B: External Agent (MCP) */}
                <div
                  className={`ap-launchpad-card ap-launchpad-panel${activeTrack === "mcp" ? " active" : ""}`}
                  id="agent-launchpad-mcp-card"
                  role="tabpanel"
                  aria-labelledby="agent-launchpad-tab-mcp"
                  hidden={activeTrack !== "mcp"}
                >
                  <div className="ap-launchpad-panel-lead">
                    <p className="ap-launchpad-card-desc">{t("agent.launchpadMcpDesc")}</p>
                    <span
                      className={`ap-launchpad-tag${isMcpConnected ? " is-connected" : ""}`}
                      id="agent-launchpad-mcp-status"
                    >
                      <span
                        className={`ap-launchpad-status-dot${isMcpConnected ? " is-live" : ""}`}
                        aria-hidden="true"
                      />
                      <span>{mcpStatusText}</span>
                    </span>
                  </div>

                  <div
                    className="ap-hijack-tabs"
                    id="agent-hijack-tool-tabs"
                    role="tablist"
                    aria-label="Tool Integrations"
                    ref={toolTabsRef}
                    onWheel={(ev) => {
                      const tabsEl = ev.currentTarget;
                      const res = computeHorizontalWheelTranslation(
                        ev.deltaX,
                        ev.deltaY,
                        tabsEl.scrollLeft,
                        tabsEl.scrollWidth,
                        tabsEl.clientWidth,
                      );
                      if (res.shouldTranslate) {
                        tabsEl.scrollLeft = res.nextScrollLeft;
                      }
                    }}
                  >
                    <span className="ap-hijack-tab-slider" data-slot="tab-slider" aria-hidden="true" />
                    {TOOL_TABS.map((tab) => {
                      const isActive = activeToolTab === tab.kind;
                      return (
                        <button
                          key={tab.kind}
                          type="button"
                          className={`ap-hijack-tab-btn${isActive ? " active" : ""}`}
                          data-tool-tab={tab.kind}
                          role="tab"
                          aria-selected={isActive ? "true" : "false"}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setActiveToolTab(tab.kind);
                            requestAnimationFrame(() =>
                              toolTabsSliderHandle.current?.sync({ scrollIntoView: true }),
                            );
                          }}
                        >
                          <span>{tab.tabLabelKey ? t(tab.tabLabelKey) : tab.tabLabelStatic}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="ap-hijack-panels" id="agent-hijack-tool-panels">
                    {TOOL_TABS.map((tab) => {
                      const isActive = activeToolTab === tab.kind;
                      const snippet = buildMcpClientSnippet(tab.kind);
                      return (
                        <div
                          key={tab.kind}
                          className={`ap-hijack-panel${isActive ? " active" : ""}`}
                          data-tool-panel={tab.kind}
                          role="tabpanel"
                        >
                          <div className="ap-hijack-code-box">
                            <div className="ap-hijack-code-head">
                              <div className="ap-hijack-panel-meta">
                                <span className="ap-hijack-panel-name">
                                  <span>
                                    {tab.panelTitleKey ? t(tab.panelTitleKey) : tab.panelTitleStatic}
                                  </span>
                                </span>
                                <span className="ap-hijack-panel-hint">{t(tab.hintKey)}</span>
                              </div>
                              <button
                                type="button"
                                className={
                                  isMcpConnected
                                    ? "ks-btn ap-copy-btn"
                                    : "ks-modal-submit-btn ap-copy-btn is-primary"
                                }
                                data-copy-mcp={tab.kind}
                                data-primary-cta={!isMcpConnected ? "true" : undefined}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void handleCopySnippet(tab.kind);
                                }}
                              >
                                <CopyFeedback icon copied={copiedKind === tab.kind} label={t(tab.copyLabelKey)} />
                              </button>
                            </div>
                            <div className="ap-hijack-cmd-row">
                              <code
                                className="ap-hijack-mcp-cmd"
                                id={tab.kind === "prompt" ? "ap-hijack-prompt-snippet" : undefined}
                              >
                                {snippet}
                              </code>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="ap-launchpad-card-foot">
                    <button
                      type="button"
                      className={
                        isMcpConnected
                          ? "ks-modal-submit-btn ap-quick-enable-btn"
                          : "ks-btn cmdk-trigger"
                      }
                      id="agent-copy-onboard-prompt-btn"
                      data-primary-cta={isMcpConnected ? "true" : undefined}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        const prompt = externalMcpOnboardPrompt();
                        if (prompt) void copy("onboard", prompt);
                      }}
                    >
                      <CopyFeedback copied={copiedKind === "onboard"} label={t("agent.copyOnboardPrompt")} />
                    </button>
                    <button
                      type="button"
                      className="ks-btn"
                      id="agent-open-activity-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openMutationsSidebarPanel();
                      }}
                    >
                      <span>{t("agent.openActivityConsole")}</span>
                    </button>
                  </div>
                  {manual && <CopyFallback text={manual.text} />}
                </div>
              </div>
            </div>,
            targetEl,
          )
        : null}

      <AgentQuickConfirmPopoverPortal />
    </>
  );
}
