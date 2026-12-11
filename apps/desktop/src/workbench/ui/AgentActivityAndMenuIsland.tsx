import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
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
  fileBaseName,
  formatDocHumanTitle,
  formatMutationHumanSummary,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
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
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const convMenuRef = useRef<HTMLDivElement | null>(null);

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

  // Activity subview calculations
  const activityOnboardSummary = (() => {
    if (!snap) return "";
    const onboard = resolveProjectOnboardingState(snap);
    const mcpCalls = snap.system_tray?.mcp_call_count ?? 0;
    const mcpAgent = snap.system_tray?.last_mcp_agent?.replace(/^mcp:/, "") ?? "";
    const statusText =
      mcpCalls > 0 && mcpAgent
        ? tf("agent.launchpadMcpConnected", { agent: mcpAgent, n: mcpCalls })
        : t("agent.launchpadMcpTag");
    const extraInfo =
      onboard.unextractedSources > 0
        ? `${hudLang === "zh" ? "；" : "; "}${tf("agent.onboardImportedBadge", { n: onboard.unextractedSources })}`
        : "";
    return statusText + extraInfo;
  })();

  const recentMuts = snap?.overview?.recent_mutations ?? [];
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
            <>
              <div className="ap-activity-head">
                <span>{t("agent.activity")}</span>
                <button
                  type="button"
                  className={`ap-follow-toggle${wb.autoFollowExternalAgent ? " active" : ""}`}
                  id="agent-activity-follow-btn"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    toggleAgentAutoFollow();
                  }}
                >
                  <Icon name="target" />
                  <span>{t(wb.autoFollowExternalAgent ? "agent.followOn" : "agent.followOff")}</span>
                </button>
              </div>

              <div className="ap-activity-onboard-bar" id="agent-activity-onboard-bar">
                {snap ? (
                  <>
                    <span>{activityOnboardSummary}</span>
                    <span className="ap-activity-onboard-btns">
                      <button
                        type="button"
                        className="ap-mini-btn"
                        data-act-copy-onboard="true"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void copyExternalMcpOnboardPrompt();
                        }}
                      >
                        <Icon name="sparkles" />
                        <span>{t("agent.copyOnboardPrompt")}</span>
                      </button>
                    </span>
                  </>
                ) : null}
              </div>

              <ul className="ap-activity-list" id="agent-activity-list">
                {recentMuts.length === 0 ? (
                  <li className="ap-activity-empty">{t("agent.activityEmpty")}</li>
                ) : (
                  recentMuts.slice(0, 12).map((m) => {
                    const isExt = m.source_channel.startsWith("mcp:");
                    const nodeMatch = m.summary.match(/#([a-z0-9_-]+)/i);
                    const focusNode = nodeMatch ? nodeMatch[1] : "";
                    const source = isExt
                      ? m.source_channel.replace(/^mcp:/, "")
                      : t("agent.sourceLocal");
                    const humanSummary = formatMutationHumanSummary(m.summary, lang) || m.summary;
                    const docLabel = formatDocHumanTitle(m.file_path) || fileBaseName(m.file_path);
                    return (
                      <li
                        key={m.mutation_id}
                        className={`ap-activity-item${isExt ? " is-external" : ""}`}
                      >
                        <div className="ap-activity-top">
                          <span className="ap-activity-source">
                            <Icon name={isExt ? "plug" : "edit"} />
                            <span>{source}</span>
                          </span>
                          <span className="ap-activity-file" title={m.file_path}>
                            {docLabel}
                          </span>
                          <span className="ap-activity-time">
                            {m.created_at.slice(11, 19) || "LIVE"}
                          </span>
                        </div>
                        <div className="ap-activity-summary" title={m.summary}>
                          {humanSummary}
                        </div>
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
                            data-act-discuss={m.mutation_id}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void discussAgentActivityMutation(m.mutation_id);
                            }}
                          >
                            <Icon name="chat" />
                            <span>{t("agent.activityDiscuss")}</span>
                          </button>
                          <button
                            type="button"
                            className="ap-mini-btn"
                            data-act-undo={m.mutation_id}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              undoAgentActivityMutation(m.mutation_id);
                            }}
                          >
                            <Icon name="undo" />
                            <span>{t("agent.undo")}</span>
                          </button>
                        </div>
                      </li>
                    );
                  })
                )}
              </ul>
            </>,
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
