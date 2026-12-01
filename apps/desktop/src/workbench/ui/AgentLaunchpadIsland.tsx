import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import {
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
} from "../agent/agentOnboardingModel.ts";
import { renderAgentPanel } from "../agent/agentRender.ts";
import {
  closeProjectRulesConfirmPopover,
  confirmProjectRulesConfirmPopover,
  copyExternalMcpOnboardPrompt,
  requestEnableLocalModelWithPopover,
  requestWriteProjectRulesWithPopover,
  setAgentSubView,
} from "../agent/agentSkills.ts";
import { agentStore } from "../agent/agentStore.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { syncByokEnableToggleUi, syncByokSettingsAndRuntimeUi } from "../settings/byokSettings.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { resolveMcpCopyText } from "../tray/trayModel.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";
import { useHudStore } from "./useHudStore.ts";

interface ToolTabSpec {
  kind: "prompt" | "rules" | "claude_code" | "cursor" | "dsh" | "opencode" | "codex" | "pi";
  tabLabelKey?: string;
  tabLabelStatic?: string;
  panelTitleKey?: string;
  panelTitleStatic?: string;
  hintKey: string;
  copyLabelKey: string;
  isBlockCode?: boolean;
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
    kind: "rules",
    tabLabelKey: "agent.toolRules",
    panelTitleKey: "agent.toolRules",
    hintKey: "agent.toolRulesHint",
    copyLabelKey: "agent.copyRules",
    isBlockCode: true,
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

const RULE_WRITE_TARGETS: Array<{ target: "agents_md" | "claude_md" | "cursor_rule"; label: string }> = [
  { target: "agents_md", label: "AGENTS.md" },
  { target: "claude_md", label: "CLAUDE.md" },
  { target: "cursor_rule", label: "Cursor Rule" },
];

function defaultPresetValues(prov: PiProviderKind): { baseUrl: string; model: string } {
  if (prov === "openai") {
    return { baseUrl: "https://api.openai.com/v1", model: "gpt-4.1" };
  }
  if (prov === "anthropic") {
    return { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-20250514" };
  }
  return { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" };
}

function ProjectRulesConfirmPopoverPortal() {
  const storeSnap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const pop = useStore(agentStore, (s) => s.projectRulesConfirm);
  const snap = storeSnap ?? wb.SNAP;

  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;
  if (!portalTarget || !pop.isOpen || !pop.payload) return null;

  const payload = pop.payload;
  let titleText = "";
  let badgeText = "";
  let targetCode = "";
  let descText = "";
  let submitText = "";

  if (payload.kind === "write_project_rules") {
    const projName =
      snap?.projects?.find((p) => p.project_id === snap.active_project_id)?.name || "";
    titleText = payload.hasRules
      ? t("agent.rulesConfirmUpdateTitle")
      : t("agent.rulesConfirmTitle");
    badgeText = payload.hasRules
      ? t("agent.rulesConfirmRefreshBadge")
      : payload.exists
        ? t("agent.rulesConfirmAppendBadge")
        : t("agent.rulesConfirmCreateBadge");
    targetCode = projName ? `${projName}/${payload.relPath}` : payload.relPath;
    descText = payload.hasRules
      ? t("agent.rulesConfirmRefreshDesc")
      : payload.exists
        ? t("agent.rulesConfirmAppendDesc")
        : t("agent.rulesConfirmCreateDesc");
    submitText = t("agent.rulesConfirmSubmit");
  } else {
    titleText = t("agent.localConfirmTitle");
    badgeText = t("agent.localConfirmBadge");
    targetCode = `${payload.runtimeLabel} · ${payload.model}`;
    descText = t("agent.localConfirmDesc");
    submitText = t("agent.localConfirmSubmit");
  }

  return createPortal(
    <div
      className={`source-extract-confirm-popover project-rules-confirm-popover open${pop.openAbove ? " is-above" : ""}`}
      id="project-rules-confirm-popover"
      role="dialog"
      aria-modal="false"
      data-confirm-open="true"
      style={{ left: `${pop.leftPx}px`, top: `${pop.topPx}px`, right: "auto" }}
    >
      <div className="source-extract-confirm-top">
        <div className="source-extract-confirm-head">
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
          className="source-extract-confirm-btn"
          data-rules-popover-action="cancel"
          onClick={(ev) => {
            ev.stopPropagation();
            closeProjectRulesConfirmPopover("cancel");
          }}
        >
          {t("modal.cancelBtn")}
        </button>
        <button
          type="button"
          className="source-extract-confirm-btn is-primary"
          data-rules-popover-action="confirm"
          onClick={(ev) => {
            ev.stopPropagation();
            confirmProjectRulesConfirmPopover();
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
  const rulesConfirm = useStore(agentStore, (s) => s.projectRulesConfirm);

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

  const syncSlider = useCallback((scrollActiveIntoView = false) => {
    const tabsEl = toolTabsRef.current;
    if (!tabsEl) return;
    const activeBtn = tabsEl.querySelector<HTMLElement>(".ap-hijack-tab-btn.active");
    if (!activeBtn || activeBtn.offsetWidth <= 0) return;
    tabsEl.style.setProperty("--hijack-tab-w", `${activeBtn.offsetWidth}px`);
    tabsEl.style.setProperty("--hijack-tab-x", `${activeBtn.offsetLeft}px`);
    tabsEl.setAttribute("data-slider-ready", "true");
    if (scrollActiveIntoView && tabsEl.scrollWidth > tabsEl.clientWidth) {
      const btnLeft = activeBtn.offsetLeft;
      const btnRight = btnLeft + activeBtn.offsetWidth;
      const viewLeft = tabsEl.scrollLeft;
      const viewRight = viewLeft + tabsEl.clientWidth;
      const pad = 8;
      if (btnLeft - pad < viewLeft) {
        tabsEl.scrollLeft = Math.max(0, btnLeft - pad);
      } else if (btnRight + pad > viewRight) {
        tabsEl.scrollLeft = Math.min(
          tabsEl.scrollWidth - tabsEl.clientWidth,
          btnRight - tabsEl.clientWidth + pad,
        );
      }
    }
  }, []);

  useLayoutEffect(() => {
    syncSlider(false);
  }, [activeToolTab, lang, syncSlider]);

  useEffect(() => {
    const tabsEl = toolTabsRef.current;
    if (!tabsEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncSlider(false));
    ro.observe(tabsEl);
    return () => ro.disconnect();
  }, [syncSlider]);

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
    const cleanModel = params.model.trim() || "qwen2.5:14b";
    const cleanUrl = params.baseUrl.trim() || "http://127.0.0.1:11434/v1";
    setQuickStatus({ text: t("agent.quickEnabling") });
    const { error } = await callIpcResult("configure_byok_provider", {
      scope: "global",
      enabled: true,
      override_global: false,
      provider: params.provider,
      model: cleanModel,
      models: [cleanModel],
      base_url: cleanUrl,
      api_key: params.apiKey?.trim() || undefined,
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
    const snippet = resolveMcpCopyText(kind, snap);
    try {
      await navigator.clipboard?.writeText(snippet);
    } catch {
      // Clipboard may be unavailable in headless environments
    }
    if (kind === "rules") {
      showToast(t("agent.copiedRules"), "RULES");
    } else {
      showToast(
        kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied"),
        kind === "prompt" ? "PROMPT" : "MCP",
      );
    }
  };

  const targetEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById("agent-byok-hijack-view") : null);

  // Derived project chip, MCP status, local runtime detection, and rule file statuses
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
  const ruleStatusMap = new Map(
    (probe?.project_rule_files ?? []).map((r) => [r.target, r]),
  );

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
                            rulesConfirm.isOpen &&
                            rulesConfirm.actionKey ===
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
                    <span className="ap-quick-provider-slider" aria-hidden="true" />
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
                        placeholder="qwen2.5:14b / deepseek-chat / gpt-4.1"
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
                    <span className="ap-hijack-tab-slider" aria-hidden="true" />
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
                            requestAnimationFrame(() => syncSlider(true));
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
                      const snippet = resolveMcpCopyText(tab.kind, snap);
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
                          <div
                            className={`ap-hijack-cmd-row${tab.isBlockCode ? " ap-hijack-cmd-row-block" : ""}`}
                          >
                            <code
                              className={`ap-hijack-mcp-cmd${tab.isBlockCode ? " ap-hijack-rules-code" : ""}`}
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

                  <div className="ap-launchpad-rules-bar" id="agent-launchpad-rules-bar">
                    <span className="ap-launchpad-rules-label">
                      {t("agent.writeRulesLabel")}
                    </span>
                    <div className="ap-launchpad-rules-btns">
                      {RULE_WRITE_TARGETS.map((item) => {
                        const status = ruleStatusMap.get(item.target);
                        const installed = Boolean(status?.has_keystave_rules);
                        const isExpanded =
                          rulesConfirm.isOpen &&
                          rulesConfirm.actionKey === `rules:${item.target}`;
                        return (
                          <button
                            key={item.target}
                            type="button"
                            className="ks-btn ap-rule-write-btn"
                            data-write-project-rules={item.target}
                            data-installed={installed ? "true" : "false"}
                            data-confirm-active={isExpanded ? "true" : undefined}
                            aria-haspopup="dialog"
                            aria-expanded={isExpanded ? "true" : "false"}
                            title={
                              status
                                ? `${status.rel_path}${installed ? ` (${t("agent.writeRulesInstalled")})` : ""}`
                                : item.target
                            }
                            onClick={(ev) => {
                              ev.stopPropagation();
                              requestWriteProjectRulesWithPopover(ev.currentTarget, item.target);
                            }}
                          >
                            <span>{installed ? `${item.label} ✓` : item.label}</span>
                          </button>
                        );
                      })}
                    </div>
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
                        setAgentSubView("activity");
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

      <ProjectRulesConfirmPopoverPortal />
    </>
  );
}
