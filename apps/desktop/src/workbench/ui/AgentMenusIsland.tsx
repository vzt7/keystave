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
import { agentStore } from "../agent/agentStore.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { isByokReady } from "../settings/byokModel.ts";
import {
  closeComposerModelSwitcherPopover,
  formatFriendlyProviderName,
  switchComposerActiveModel,
} from "../settings/byokSettings.ts";
import { resolveModelProviderBrand } from "../settings/modelProviderBrand.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { ModelProviderLogo } from "./AgentBrandLogo.tsx";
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

export interface AgentMenusIslandProps {
  modelSwitcherContainer?: HTMLElement | null;
  modelPillIconContainer?: HTMLElement | null;
}

export function AgentMenusIsland({
  modelSwitcherContainer,
  modelPillIconContainer,
}: AgentMenusIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  const convMenu = useStore(agentStore, (s) => s.conversationMenu);
  const modelSwitcherOpen = useStore(agentStore, (s) => s.modelSwitcherOpen);
  useStore(agentStore, (s) => s.modelSwitcherRev);

  const [convSearchQuery, setConvSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const convMenuRef = useRef<HTMLDivElement | null>(null);

  const snap = storeSnap ?? wb.SNAP;
  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";

  const targetModelSwitcher =
    modelSwitcherContainer ??
    (typeof document !== "undefined"
      ? document.getElementById("agent-model-switcher-popover")
      : null);
  const targetModelPillIcon =
    modelPillIconContainer ??
    (typeof document !== "undefined"
      ? document.getElementById("agent-model-pill-icon")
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

  const filteredConvs = filterConversationMenuItems(convMenu.items, convSearchQuery);
  const nowMs = Date.now();

  const effByok = snap?.byok?.effective_config;
  const isByokActive = snap?.byok ? isByokReady(snap.byok) : false;
  const activePillBrand =
    isByokActive && effByok
      ? resolveModelProviderBrand({
          model: effByok.model,
          baseUrl: effByok.base_url,
          provider: effByok.provider,
        })
      : null;
  const switcherModels = effByok
    ? Array.isArray(effByok.models) && effByok.models.length > 0
      ? effByok.models
      : [effByok.model || "qwen2.5:14b"]
    : [];

  return (
    <>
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

      {targetModelPillIcon
        ? createPortal(
            activePillBrand ? (
              <ModelProviderLogo
                brandId={activePillBrand.id}
                className="ap-model-pill-brand"
              />
            ) : (
              <Icon name="chip" className="ap-model-pill-fallback-icon" />
            ),
            targetModelPillIcon,
          )
        : null}

      {targetModelSwitcher && effByok
        ? createPortal(
            <div onClick={(ev) => ev.stopPropagation()}>
              <div className="ap-model-switcher-head">
                {zh ? "切换当前对话模型" : "SWITCH ACTIVE MODEL"}
              </div>
              {switcherModels.map((m) => {
                const itemBrand = resolveModelProviderBrand({
                  model: m,
                  baseUrl: effByok.base_url,
                  provider: effByok.provider,
                });
                return (
                  <button
                    key={m}
                    type="button"
                    className={`ap-model-switcher-item${m === effByok.model ? " active" : ""}`}
                    data-switch-model={m}
                    data-model-brand={itemBrand?.id ?? "generic"}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void switchComposerActiveModel(m);
                    }}
                  >
                    <span className="ap-ms-icon" aria-hidden="true">
                      {itemBrand ? (
                        <ModelProviderLogo brandId={itemBrand.id} className="ap-ms-brand" />
                      ) : (
                        <Icon name="chip" className="ap-ms-fallback-icon" />
                      )}
                    </span>
                    <span className="ap-ms-model">{m}</span>
                    <span className="ap-ms-provider">
                      {itemBrand?.label ?? formatFriendlyProviderName(effByok.provider, lang)}
                    </span>
                  </button>
                );
              })}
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
