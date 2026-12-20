import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { hudPortalContainer } from "#lib/portal";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import {
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
} from "../agent/agentOnboardingModel.ts";
import { renderAgentPanel } from "../agent/agentRender.ts";
import {
  closeAgentQuickConfirmPopover,
  confirmAgentQuickConfirmPopover,
  copyExternalMcpOnboardPrompt,
  requestEnableLocalModelWithPopover,
} from "../agent/agentSkills.ts";
import { openMutationsSidebarPanel } from "../sidebar/leftSidebar.ts";
import { agentStore } from "../agent/agentStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult, getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { syncByokEnableToggleUi, syncByokSettingsAndRuntimeUi } from "../settings/byokSettings.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { buildMcpClientSnippet } from "../tray/trayModel.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";
import { useHudStore } from "./useHudStore.ts";

interface ToolTabSpec {
  kind: "prompt" | "claude_code" | "cursor" | "dsh" | "opencode" | "codex" | "pi";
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
    kind: "claude_code",
    tabLabelStatic: "Claude Code",
    panelTitleStatic: "Claude Code",
    hintKey: "agent.toolClaudeHint",
    copyLabelKey: "agent.copyCmd",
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
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "opencode",
    tabLabelStatic: "OpenCode",
    panelTitleStatic: "OpenCode",
    hintKey: "agent.toolOpenCodeHint",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "codex",
    tabLabelStatic: "Codex CLI",
    panelTitleStatic: "Codex CLI",
    hintKey: "agent.toolCodexHint",
    copyLabelKey: "agent.copyCmd",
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
  if (prov === "anthropic") {
    return {
      baseUrl: "https://api.anthropic.com",
      model: "",
    };
  }
  return { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" };
}

export function AgentQuickConfirmPopoverPortal() {
  useHudStore((s) => s.lang);
  const pop = useStore(agentStore, (s) => s.agentQuickConfirm);

  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;
  if (!portalTarget || !pop.isOpen || !pop.payload) return null;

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

  return createPortal(
    <div
      className={`source-extract-confirm-popover open${pop.openAbove ? " is-above" : ""}`}
      id="agent-quick-confirm-popover"
      role="dialog"
      aria-modal="false"
      data-confirm-open="true"
      data-confirm-kind={payload.kind}
      data-confirm-tone={confirmTone}
      style={{ left: `${pop.leftPx}px`, top: `${pop.topPx}px`, right: "auto" }}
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
    </div>,
    portalTarget,
  );
}

export interface AgentLaunchpadIslandProps {
  container?: HTMLElement | null;
}

export function AgentLaunchpadIsland({ container }: AgentLaunchpadIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(agentStore, (s) => s.launchpadRev);
  const quickConfirm = useStore(agentStore, (s) => s.agentQuickConfirm);

  const [quickProvider, setQuickProvider] = useState<PiProviderKind>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:11434/v1");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("qwen2.5:14b");
  const [quickStatus, setQuickStatus] = useState<{ state?: "ok" | "error"; text: string }>({
    text: "",
  });
  const [activeToolTab, setActiveToolTab] = useState<ToolTabSpec["kind"]>("prompt");

  const toolTabsRef = useRef<HTMLDivElement | null>(null);

  const snap = storeSnap ?? wb.SNAP;
  const probe = wb.agentEnvProbe;
  const lang = hudLang ?? wb.currentLang;

  const toolTabsSliderHandle = useSlidingTabIndicator(
    toolTabsRef,
    {
      activeSelector: ".ap-hijack-tab-btn.active",
      axis: "x",
      scrollActiveIntoView: true,
      scrollPaddingPx: 8,
    },
    [activeToolTab, lang],
  );

  const selectQuickProvider = (prov: PiProviderKind) => {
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
    const cleanUrl = params.baseUrl.trim() || "http://127.0.0.1:11434/v1";
    const cleanKey = params.apiKey?.trim() || undefined;
    const detectedEnvVar = !cleanKey
      ? wb.agentEnvProbe?.env_keys?.find((k) => k.provider === params.provider && k.present)?.env_var
      : undefined;
    const isLocal = params.provider === "openai-compatible" &&
      /(?:127\.0\.0\.1|localhost)/i.test(cleanUrl);
    let cleanModel = params.model.trim() || (isLocal ? "qwen2.5:14b" : "");
    if (!isLocal) {
      const invoke = getTauriInvoke();
      if (invoke) {
        try {
          const listed = await invoke("byok_list_models", {
            draft: {
              scope: "global",
              provider: params.provider,
              base_url: cleanUrl,
              api_key: cleanKey,
              api_key_env: detectedEnvVar,
            },
          });
          const endpointModels = Array.isArray(listed)
            ? listed.filter((model): model is string => typeof model === "string" && model.trim().length > 0)
            : [];
          if (cleanModel && !endpointModels.includes(cleanModel)) {
            cleanModel = "";
          } else if (!cleanModel) {
            cleanModel = endpointModels[0]?.trim() ?? "";
          }
        } catch {
          // The normal error below keeps the launchpad closed until a model is available.
        }
      }
    }
    if (!cleanModel) {
      const text = lang === "zh" ? "请先获取服务商返回的模型" : "Fetch the provider's models first";
      setQuickStatus({ state: "error", text });
      return;
    }
    setQuickStatus({ text: t("agent.quickEnabling") });
    const { error } = await callIpcResult("configure_byok_provider", {
      scope: "global",
      enabled: true,
      override_global: false,
      provider: params.provider,
      model: cleanModel,
      models: [cleanModel],
      base_url: cleanUrl,
      api_key: cleanKey,
      api_key_env: detectedEnvVar,
    });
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
  };

  const handleCopySnippet = async (kind: ToolTabSpec["kind"]) => {
    const snippet = buildMcpClientSnippet(kind);
    try {
      await navigator.clipboard?.writeText(snippet);
    } catch {
      // Clipboard may be unavailable in headless environments
    }
    showToast(
      kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied"),
      kind === "prompt" ? "PROMPT" : "MCP",
    );
  };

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

  const mcpCalls = snap?.system_tray?.mcp_call_count ?? 0;
  const mcpAgent = snap?.system_tray?.last_mcp_agent?.replace(/^mcp:/, "") ?? "";
  const isMcpConnected = Boolean(mcpCalls > 0 && mcpAgent);
  const mcpStatusText = isMcpConnected
    ? tf("agent.launchpadMcpConnected", { agent: mcpAgent, n: mcpCalls })
    : t("agent.launchpadMcpTag");

  const localRuntime = pickBestLocalRuntime(probe);

  return (
    <>
      {targetEl
        ? createPortal(
            <div className="ap-hijack-sheet ap-launchpad-sheet">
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

              <div className="ap-launchpad-grid">
                {/* Track A: Built-in Agent */}
                <div className="ap-launchpad-card" id="agent-launchpad-builtin-card">
                  <div className="ap-launchpad-card-head">
                    <span className="ap-launchpad-card-title">
                      {t("agent.launchpadBuiltinTitle")}
                    </span>
                    <span className="ap-launchpad-tag">{t("agent.launchpadBuiltinTag")}</span>
                  </div>
                  <p className="ap-launchpad-card-desc">{t("agent.launchpadBuiltinDesc")}</p>

                  <div
                    className="ap-launchpad-local-banner"
                    id="agent-launchpad-local-detect"
                    hidden={!localRuntime}
                  >
                    {localRuntime ? (
                      <>
                        <span>
                          {tf("agent.quickLocalDetected", {
                            runtime: localRuntime.runtimeLabel,
                            model: localRuntime.model,
                          })}
                        </span>
                        <button
                          type="button"
                          className="ks-btn cmdk-trigger"
                          data-quick-local-enable="true"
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

                  <div
                    className="ap-quick-provider-row"
                    id="agent-quick-provider-row"
                    role="tablist"
                    aria-label="Built-in Provider"
                    data-active-quick-provider={quickProvider}
                  >
                    <span className="ap-quick-provider-slider" data-slot="tab-slider" aria-hidden="true" />
                    {(
                      [
                        ["openai-compatible", "settings.providerCompatTitle"],
                        ["openai", "settings.providerOpenaiTitle"],
                        ["anthropic", "settings.providerAnthropicTitle"],
                      ] as const
                    ).map(([prov, labelKey]) => (
                      <button
                        key={prov}
                        type="button"
                        className={`ap-quick-provider-btn${quickProvider === prov ? " active" : ""}`}
                        data-quick-provider={prov}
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

                  <div className="ap-quick-form">
                    <label className="ap-quick-field">
                      <span>{t("agent.quickBaseUrl")}</span>
                      <input
                        type="text"
                        id="agent-quick-baseurl-input"
                        placeholder="http://127.0.0.1:11434/v1"
                        value={baseUrl}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(ev) => setBaseUrl(ev.target.value)}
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
                        onChange={(ev) => setApiKey(ev.target.value)}
                      />
                    </label>
                    <label className="ap-quick-field">
                      <span>{t("agent.quickModel")}</span>
                      <input
                        type="text"
                        id="agent-quick-model-input"
                        placeholder="qwen2.5:14b / provider-model-id"
                        value={model}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(ev) => setModel(ev.target.value)}
                      />
                    </label>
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
                <div className="ap-launchpad-card" id="agent-launchpad-mcp-card">
                  <div className="ap-launchpad-card-head">
                    <span className="ap-launchpad-card-title">{t("agent.launchpadMcpTitle")}</span>
                    <span
                      className={`ap-launchpad-tag${isMcpConnected ? " is-connected" : ""}`}
                      id="agent-launchpad-mcp-status"
                    >
                      {mcpStatusText}
                    </span>
                  </div>
                  <p className="ap-launchpad-card-desc">{t("agent.launchpadMcpDesc")}</p>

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
                          <div className="ap-hijack-panel-meta">
                            <span className="ap-hijack-panel-name">
                              <span>
                                {tab.panelTitleKey ? t(tab.panelTitleKey) : tab.panelTitleStatic}
                              </span>
                            </span>
                            <span className="ap-hijack-panel-hint">{t(tab.hintKey)}</span>
                          </div>
                          <div className="ap-hijack-cmd-row">
                            <code
                              className="ap-hijack-mcp-cmd"
                              id={tab.kind === "prompt" ? "ap-hijack-prompt-snippet" : undefined}
                            >
                              {snippet}
                            </code>
                            <button
                              type="button"
                              className="ks-btn ap-copy-btn"
                              data-copy-mcp={tab.kind}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void handleCopySnippet(tab.kind);
                              }}
                            >
                              <Icon name="copy" />
                              <span>{t(tab.copyLabelKey)}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="ap-launchpad-card-foot">
                    <button
                      type="button"
                      className="ks-btn cmdk-trigger"
                      id="agent-copy-onboard-prompt-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void copyExternalMcpOnboardPrompt();
                      }}
                    >
                      <span>{t("agent.copyOnboardPrompt")}</span>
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
