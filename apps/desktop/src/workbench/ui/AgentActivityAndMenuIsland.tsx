import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
import {
  classifyActivitySource,
  extractActivityFocusNodeId,
  filterActivityMutations,
  formatActivityTimestamp,
  resolveActivityDocTier,
  resolveMcpPermissionBadge,
  summarizeActivityCounts,
  type AgentActivityFilter,
} from "../agent/agentActivityModel.ts";
import {
  filterConversationMenuItems,
  relativeTime,
  type RelativeTime,
} from "../agent/agentConversationModel.ts";
import {
  clearAgentConversationPendingDelete,
  startAgentConversation,
  switchAgentConversation,
  triggerAgentConversationDelete,
} from "../agent/agentConversations.ts";
import {
  clearAgentActivityMutations,
  discussAgentActivityMutation,
  toggleAgentAutoFollow,
  undoAgentActivityMutation,
} from "../agent/agentFeedActions.ts";
import { resolveProjectOnboardingState } from "../agent/agentOnboardingModel.ts";
import {
  copyExternalMcpOnboardPrompt,
  focusNodeFromAgent,
  setAgentSubView,
} from "../agent/agentSkills.ts";
import { agentStore } from "../agent/agentStore.ts";
import {
  classifyMutationOperation,
  fileBaseName,
  formatDocHumanTitle,
  formatMutationHumanSummary,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import {
  closeComposerModelSwitcherPopover,
  formatFriendlyProviderName,
  switchComposerActiveModel,
} from "../settings/byokSettings.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { useHudStore } from "./useHudStore.ts";

function formatConversationTimeLabel(rel: RelativeTime): string {
  switch (rel.unit) {
    case "now":
      return t("agent.timeJustNow");
    case "minutes":
      return tf("agent.timeMinutes", { n: rel.n });
    case "hours":
      return tf("agent.timeHours", { n: rel.n });
    case "days":
      return tf("agent.timeDays", { n: rel.n });
    case "date":
      return rel.date;
  }
}

export interface AgentActivityAndMenuIslandProps {
  activityContainer?: HTMLElement | null;
  modelSwitcherContainer?: HTMLElement | null;
}

export function AgentActivityAndMenuIsland({
  activityContainer,
  modelSwitcherContainer,
}: AgentActivityAndMenuIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(agentStore, (s) => s.activityRev);
  const convMenu = useStore(agentStore, (s) => s.conversationMenu);
  const modelSwitcherOpen = useStore(agentStore, (s) => s.modelSwitcherOpen);
  useStore(agentStore, (s) => s.modelSwitcherRev);

  const [convSearchQuery, setConvSearchQuery] = useState("");
  const [activityFilter, setActivityFilter] = useState<AgentActivityFilter>("all");
  const [copiedOnboard, setCopiedOnboard] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const convMenuRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const snap = storeSnap ?? wb.SNAP;
  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";

  const targetActivity =
    activityContainer ??
    (typeof document !== "undefined" ? document.getElementById("agent-activity-view") : null);
  const targetModelSwitcher =
    modelSwitcherContainer ??
    (typeof document !== "undefined"
      ? document.getElementById("agent-model-switcher-popover")
      : null);
  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;

  // Reset search input and focus it when the conversation menu opens
  useEffect(() => {
    if (!convMenu.open) {
      setConvSearchQuery("");
      return;
    }
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [convMenu.open]);

  // Sync `.open` class on `#agent-model-switcher-popover` host element
  useLayoutEffect(() => {
    if (!targetModelSwitcher) return;
    targetModelSwitcher.classList.toggle("open", modelSwitcherOpen);
  }, [targetModelSwitcher, modelSwitcherOpen]);

  // Activity subview derivations
  const onboard = snap ? resolveProjectOnboardingState(snap) : null;
  const mcpCalls = snap?.system_tray?.mcp_call_count ?? 0;
  const mcpAgent = snap?.system_tray?.last_mcp_agent?.replace(/^mcp:/, "") ?? "";
  const isMcpConnected = Boolean(mcpCalls > 0 && mcpAgent);
  const mcpPermBadge = resolveMcpPermissionBadge(snap?.mcp_permission, lang);

  const recentMuts = snap?.overview?.recent_mutations ?? [];
  const counts = summarizeActivityCounts(recentMuts);
  const effectiveFilter: AgentActivityFilter = recentMuts.length === 0 ? "all" : activityFilter;
  const visibleMuts = filterActivityMutations(recentMuts, effectiveFilter);
  const filteredConvs = filterConversationMenuItems(convMenu.items, convSearchQuery);
  const nowMs = Date.now();

  const effByok = snap?.byok?.effective_config;
  const switcherModels = effByok
    ? Array.isArray(effByok.models) && effByok.models.length > 0
      ? effByok.models
      : [effByok.model || "qwen2.5:14b"]
    : [];

  return (
    <>
      {targetActivity
        ? createPortal(
            <div className="ap-activity-inner">
              <div className="ap-activity-head">
                <div className="ap-activity-title-group">
                  <span className="ap-activity-title">{t("agent.activity")}</span>
                  {counts.total > 0 ? (
                    <span className="ap-activity-count">{counts.total}</span>
                  ) : null}
                  {snap ? (
                    <button
                      type="button"
                      className={`ap-activity-mcp-link${isMcpConnected ? " is-live" : ""}`}
                      data-act-open-mcp="true"
                      aria-label={t("agent.activityMcpSettings")}
                      data-ks-tooltip={t("agent.activityMcpConfigureTip")}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openSettingsModalAtTab("mcp");
                      }}
                    >
                      <span
                        className={`ap-activity-live-dot${isMcpConnected ? " is-live" : ""}`}
                        aria-hidden="true"
                      />
                      <span>
                        {isMcpConnected
                          ? tf("agent.launchpadMcpConnected", { agent: mcpAgent, n: mcpCalls })
                          : t("agent.activityMcpWaiting")}
                      </span>
                    </button>
                  ) : null}
                </div>
                <div className="ap-activity-head-controls">
                  <button
                    type="button"
                    className={`ap-follow-toggle${wb.autoFollowExternalAgent ? " active" : ""}`}
                    id="agent-activity-follow-btn"
                    aria-pressed={wb.autoFollowExternalAgent ? "true" : "false"}
                    data-ks-tooltip={t("settings.followDesc")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      toggleAgentAutoFollow();
                    }}
                  >
                    <span className="ap-activity-dot" aria-hidden="true" />
                    <Icon name="target" />
                    <span>
                      {t(wb.autoFollowExternalAgent ? "agent.followOn" : "agent.followOff")}
                    </span>
                  </button>
                </div>
              </div>

              <div className="ap-activity-onboard-bar" id="agent-activity-onboard-bar">
                {snap ? (
                  <>
                    <div className="ap-activity-meta-pills">
                      {mcpPermBadge ? (
                        <button
                          type="button"
                          className="ap-activity-pill is-clickable"
                          data-pill-tone={mcpPermBadge.tone}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            openSettingsModalAtTab("mcp");
                          }}
                        >
                          <span className="ap-activity-pill-dot" aria-hidden="true" />
                          <span>{mcpPermBadge.label}</span>
                        </button>
                      ) : null}
                      {onboard && onboard.unextractedSources > 0 ? (
                        <span className="ap-activity-pill" data-pill-tone="source">
                          <span className="ap-activity-pill-dot" aria-hidden="true" />
                          <span>
                            {tf("agent.activityUnextractedCount", {
                              n: onboard.unextractedSources,
                            })}
                          </span>
                        </span>
                      ) : null}
                    </div>
                    <span className="ap-activity-onboard-btns">
                      <button
                        type="button"
                        className={`ap-activity-onboard-btn${copiedOnboard ? " is-copied" : ""}`}
                        data-act-copy-onboard="true"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void copyExternalMcpOnboardPrompt();
                          setCopiedOnboard(true);
                          if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
                          copiedTimerRef.current = setTimeout(() => setCopiedOnboard(false), 1600);
                        }}
                      >
                        <Icon name={copiedOnboard ? "check" : "sparkles"} />
                        <span>
                          {t(copiedOnboard ? "agent.activityCopied" : "agent.copyOnboardPrompt")}
                        </span>
                      </button>
                    </span>
                  </>
                ) : null}
              </div>

              {counts.total > 0 ? (
                <div className="ap-activity-filter-bar">
                  <div
                    className="ap-activity-filters"
                    role="tablist"
                    aria-label={t("agent.activity")}
                  >
                    {(
                      [
                        ["all", t("agent.activityFilterAll"), counts.total],
                        ["external", t("agent.activityFilterExternal"), counts.external],
                        ["local", t("agent.activityFilterLocal"), counts.local],
                      ] as const
                    ).map(([key, label, count]) => {
                      const active = effectiveFilter === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={active ? "true" : "false"}
                          className={`ap-activity-filter-btn${active ? " active" : ""}`}
                          data-act-filter={key}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setActivityFilter(key);
                          }}
                        >
                          {key === "external" && counts.external > 0 ? (
                            <span className="ap-activity-filter-dot" aria-hidden="true" />
                          ) : null}
                          <span>{label}</span>
                          <span className="ap-activity-filter-count">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    className="ap-activity-clear-btn"
                    data-act-clear="true"
                    disabled={snap?.read_only_newer_format === true}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      clearAgentActivityMutations();
                    }}
                  >
                    <Icon name="trash" />
                    <span>{t("agent.activityClear")}</span>
                  </button>
                </div>
              ) : null}

              <ul className="ap-activity-list" id="agent-activity-list">
                {counts.total === 0 ? (
                  <li className="ap-activity-empty">
                    <span className="ap-activity-empty-icon" aria-hidden="true">
                      <Icon name="activity" />
                    </span>
                    <div className="ap-activity-empty-title">{t("agent.activityEmptyTitle")}</div>
                    <p className="ap-activity-empty-desc">{t("agent.activityEmpty")}</p>
                    <div className="ap-activity-empty-actions">
                      <button
                        type="button"
                        className="ap-activity-empty-btn"
                        data-act-empty-mcp="true"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          openSettingsModalAtTab("mcp");
                        }}
                      >
                        <Icon name="plug" />
                        <span>{t("agent.activityMcpSettings")}</span>
                      </button>
                      <button
                        type="button"
                        className="ap-activity-empty-btn"
                        data-act-empty-chat="true"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setAgentSubView("chat");
                        }}
                      >
                        <Icon name="chat" />
                        <span>{t("agent.activityGoChat")}</span>
                      </button>
                    </div>
                  </li>
                ) : visibleMuts.length === 0 ? (
                  <li className="ap-activity-empty is-filtered">
                    <p className="ap-activity-empty-desc">{t("agent.activityFilterEmpty")}</p>
                    <button
                      type="button"
                      className="ap-activity-empty-btn"
                      data-act-filter-reset="true"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setActivityFilter("all");
                      }}
                    >
                      {t("agent.activityShowAll")}
                    </button>
                  </li>
                ) : (
                  visibleMuts.slice(0, 12).map((m) => {
                    const sourceMeta = classifyActivitySource(m.source_channel);
                    const isExt = sourceMeta.kind === "external";
                    const isBuiltin = sourceMeta.kind === "builtin";
                    const isUndone = m.undone === true;
                    const opMeta = classifyMutationOperation(m, lang);
                    const focusNode = extractActivityFocusNodeId(m.summary);
                    const sourceLabel = isExt
                      ? sourceMeta.clientName
                      : isBuiltin
                        ? t("agent.sourceBuiltin")
                        : t("agent.sourceLocal");
                    const sourceIcon = isExt ? "plug" : isBuiltin ? "robot" : "edit";
                    const humanSummary = formatMutationHumanSummary(m.summary, lang) || m.summary;
                    const docLabel = formatDocHumanTitle(m.file_path) || fileBaseName(m.file_path);
                    const baseFile = fileBaseName(m.file_path);
                    const docTier = resolveActivityDocTier(m.file_path);
                    const ts = formatActivityTimestamp(m.created_at);

                    return (
                      <li
                        key={m.mutation_id}
                        className={`ap-activity-item${isExt ? " is-external" : isBuiltin ? " is-builtin" : ""}${isUndone ? " is-undone" : ""}`}
                        data-mut-op={opMeta.kind}
                        data-mut-source={sourceMeta.kind}
                      >
                        <span
                          className="ap-activity-op-badge"
                          title={opMeta.label}
                          aria-label={opMeta.label}
                        >
                          <Icon name={opMeta.iconName} />
                        </span>
                        <div className="ap-activity-main">
                          <div className="ap-activity-top">
                            <span className="ap-activity-source">
                              {isExt ? (
                                <span className="ap-activity-source-dot" aria-hidden="true" />
                              ) : null}
                              <Icon name={sourceIcon} />
                              <span>{sourceLabel}</span>
                            </span>
                            <span className="ap-activity-op-label">{opMeta.label}</span>
                            {isUndone ? (
                              <span className="ap-activity-undone-badge">{t("agent.undone")}</span>
                            ) : null}
                            <time
                              className="ap-activity-time"
                              dateTime={m.created_at}
                              data-ks-tooltip={ts.fullLabel || undefined}
                              data-ks-tooltip-mono="true"
                              title={ts.fullLabel || m.created_at}
                            >
                              {ts.shortLabel}
                            </time>
                          </div>
                          <div className="ap-activity-summary" title={m.summary}>
                            {humanSummary}
                          </div>
                          <div className="ap-activity-foot">
                            {m.file_path ? (
                              <button
                                type="button"
                                className="ap-activity-file"
                                data-doc-tier={docTier}
                                data-ks-tooltip={m.file_path}
                                data-ks-tooltip-mono="true"
                                title={m.file_path}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void openMutationDiffInDrawer(m.mutation_id);
                                }}
                              >
                                <span className="ap-activity-tier-dot" aria-hidden="true" />
                                <span className="ap-activity-file-title">{docLabel}</span>
                                {baseFile && baseFile !== docLabel ? (
                                  <span className="ap-activity-file-path">{baseFile}</span>
                                ) : null}
                              </button>
                            ) : null}
                            <div className="ap-activity-actions">
                              {focusNode ? (
                                <button
                                  type="button"
                                  className="ap-mini-btn"
                                  data-act-focus={focusNode}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    focusNodeFromAgent(focusNode);
                                  }}
                                >
                                  <Icon name="target" />
                                  <span>{t("agent.activityFocus")}</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="ap-mini-btn"
                                data-act-diff={m.mutation_id}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void openMutationDiffInDrawer(m.mutation_id);
                                }}
                              >
                                <Icon name="code" />
                                <span>{t("agent.activityDiff")}</span>
                              </button>
                              <button
                                type="button"
                                className="ap-mini-btn"
                                data-act-discuss={m.mutation_id}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void discussAgentActivityMutation(m.mutation_id);
                                }}
                              >
                                <Icon name="chat" />
                                <span>{t("agent.activityDiscuss")}</span>
                              </button>
                              {!isUndone ? (
                                <button
                                  type="button"
                                  className="ap-mini-btn danger"
                                  data-act-undo={m.mutation_id}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    undoAgentActivityMutation(m.mutation_id);
                                  }}
                                >
                                  <Icon name="undo" />
                                  <span>{t("agent.undo")}</span>
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  })
                )}
              </ul>
            </div>,
            targetActivity,
          )
        : null}

      {portalTarget && convMenu.open
        ? createPortal(
            <div
              ref={convMenuRef}
              className="ap-conv-menu open"
              id="agent-conversation-menu"
              role="menu"
              aria-label={t("agent.conversations")}
              style={{ left: `${convMenu.leftPx}px`, top: `${convMenu.topPx}px` }}
              onClick={(ev) => ev.stopPropagation()}
            >
              <div className="ap-conv-head">
                <span className="ap-conv-head-label">{t("agent.conversations")}</span>
                <button
                  type="button"
                  className="ap-conv-new"
                  data-conv-new="true"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    startAgentConversation();
                    setAgentSubView("chat");
                  }}
                >
                  <Icon name="newChat" />
                  <span>{t("agent.newConversation")}</span>
                </button>
              </div>

              <label className="ap-conv-search">
                <Icon name="search" />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="ap-conv-search-input"
                  id="agent-conversation-search"
                  autoComplete="off"
                  spellCheck={false}
                  value={convSearchQuery}
                  placeholder={t("agent.conversationSearch")}
                  aria-label={t("agent.conversationSearch")}
                  onChange={(ev) => {
                    clearAgentConversationPendingDelete();
                    setConvSearchQuery(ev.target.value);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" && filteredConvs[0]) {
                      ev.preventDefault();
                      void switchAgentConversation(filteredConvs[0].id);
                      setAgentSubView("chat");
                    } else if (ev.key === "ArrowDown") {
                      ev.preventDefault();
                      convMenuRef.current?.querySelector<HTMLElement>(".ap-conv-item")?.focus();
                    }
                  }}
                />
              </label>

              <div className="ap-conv-list" role="group">
                {filteredConvs.length === 0 ? (
                  <div className="ap-conv-empty">
                    {t(
                      convMenu.items.length === 0
                        ? "agent.conversationsEmpty"
                        : "agent.conversationSearchEmpty",
                    )}
                  </div>
                ) : (
                  filteredConvs.map((item) => {
                    const isDeleteArmed = convMenu.pendingDeleteId === item.id;
                    const itemClasses = [
                      "ap-conv-item",
                      item.active ? "active" : "",
                      item.busy ? "is-busy" : "",
                      item.needsConfirm ? "is-confirm" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    const statusLabel = item.needsConfirm
                      ? t("agent.conversationNeedsConfirm")
                      : item.busy
                        ? t("agent.streaming")
                        : item.active
                          ? t("agent.conversationCurrent")
                          : formatConversationTimeLabel(relativeTime(item.updatedAtMs, nowMs));
                    return (
                      <div
                        key={item.id}
                        className={itemClasses}
                        role="menuitem"
                        tabIndex={0}
                        data-conv-id={item.id}
                        data-conv-busy={item.busy ? "true" : "false"}
                        data-conv-confirm={item.needsConfirm ? "true" : "false"}
                        title={item.label}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void switchAgentConversation(item.id);
                          setAgentSubView("chat");
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
                            const next =
                              ev.key === "ArrowDown"
                                ? ev.currentTarget.nextElementSibling
                                : ev.currentTarget.previousElementSibling;
                            if (next instanceof HTMLElement) {
                              ev.preventDefault();
                              next.focus();
                            } else if (ev.key === "ArrowUp") {
                              ev.preventDefault();
                              searchInputRef.current?.focus();
                            }
                            return;
                          }
                          if (ev.key === "Enter" || ev.key === " ") {
                            if ((ev.target as HTMLElement).closest("[data-conv-delete]")) return;
                            ev.preventDefault();
                            void switchAgentConversation(item.id);
                            setAgentSubView("chat");
                          }
                        }}
                      >
                        <span className="ap-conv-dot" aria-hidden="true" />
                        <span className="ap-conv-title">{item.label}</span>
                        <span className="ap-conv-time">{statusLabel}</span>
                        <button
                          type="button"
                          className="ap-conv-delete"
                          data-conv-delete={item.id}
                          data-confirm={isDeleteArmed ? "true" : "false"}
                          title={t(
                            item.busy
                              ? "agent.conversationBusy"
                              : isDeleteArmed
                                ? "agent.conversationDeleteConfirm"
                                : "agent.conversationDelete",
                          )}
                          aria-label={t("agent.conversationDelete")}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            triggerAgentConversationDelete(item.id);
                          }}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>,
            portalTarget,
          )
        : null}

      {targetModelSwitcher && effByok
        ? createPortal(
            <div onClick={(ev) => ev.stopPropagation()}>
              <div className="ap-model-switcher-head">
                {zh ? "切换当前对话模型" : "SWITCH ACTIVE MODEL"}
              </div>
              {switcherModels.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`ap-model-switcher-item${m === effByok.model ? " active" : ""}`}
                  data-switch-model={m}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void switchComposerActiveModel(m);
                  }}
                >
                  <span>{m}</span>
                  <span className="ap-ms-provider">
                    {formatFriendlyProviderName(effByok.provider, lang)}
                  </span>
                </button>
              ))}
              <button
                type="button"
                className="ap-model-switcher-footer-btn"
                data-open-byok-settings="true"
                onClick={(ev) => {
                  ev.stopPropagation();
                  closeComposerModelSwitcherPopover();
                  openSettingsModalAtTab("byok");
                }}
              >
                <Icon name="sliders" />
                <span>{zh ? "管理模型与连接设置…" : "Manage Models & Connections…"}</span>
              </button>
            </div>,
            targetModelSwitcher,
          )
        : null}
    </>
  );
}
