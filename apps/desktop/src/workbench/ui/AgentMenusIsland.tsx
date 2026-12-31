import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { useMenuHoverPill } from "#hooks/useMenuHoverPill";
import { hudPortalContainer } from "#lib/portal";
import { effortOptions, effortStore, getEffort } from "../../reasoningEffort.ts";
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
import { isImeKey } from "../core/keyboard.ts";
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
import { EffortRails } from "./EffortRails.tsx";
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
  useStore(effortStore);

  const [convSearchQuery, setConvSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const convMenuRef = useRef<HTMLDivElement | null>(null);
  const convListRef = useRef<HTMLDivElement | null>(null);
  const modelSwitcherListRef = useRef<HTMLDivElement | null>(null);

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
  const effortBadge = typeof document !== "undefined" ? document.getElementById("agent-model-effort") : null;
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

  // Sync `.open` and `data-has-hover-pill` on `#agent-model-switcher-popover` host element
  useLayoutEffect(() => {
    if (!targetModelSwitcher) return;
    targetModelSwitcher.classList.toggle("open", modelSwitcherOpen);
    targetModelSwitcher.setAttribute("data-has-hover-pill", "true");
    targetModelSwitcher.setAttribute("role", "dialog");
    targetModelSwitcher.setAttribute("aria-label", t("agent.modelPillTip"));
    document.getElementById("agent-model-pill")?.setAttribute("aria-expanded", String(modelSwitcherOpen));
  }, [targetModelSwitcher, modelSwitcherOpen, lang]);

  // Composer buttons retain the textarea on mousedown. Move focus after the
  // click so Enter acts on the open menu and cannot submit the draft behind it.
  useLayoutEffect(() => {
    const list = modelSwitcherListRef.current;
    if (!modelSwitcherOpen || !list) return;
    const active = list.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    (active ?? list.querySelector("button"))?.focus({ preventScroll: true });
  }, [modelSwitcherOpen, targetModelSwitcher]);

  const filteredConvs = filterConversationMenuItems(convMenu.items, convSearchQuery);
  const nowMs = Date.now();

  const effByok = snap?.byok?.effective_config;
  const isByokActive = snap?.byok ? isByokReady(snap.byok) : false;
  const effort = isByokActive && effByok ? effortOptions(effByok.provider, effByok.model, effByok.base_url) : null;
  const chatEffort = effort && effByok ? getEffort(effByok.provider, effByok.model, "chat", effByok.base_url) : null;
  const effortText = !chatEffort ? t("effort.badgeDefault") : chatEffort === "none"
    ? t("effort.badgeNone") : tf("effort.badge", { level: t(`effort.${chatEffort}`) });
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
      : effByok.model ? [effByok.model] : []
    : [];

  // Changing from a model without levels to one with rails shrinks the list.
  // Reveal the selection without moving focus away from an active slider.
  useLayoutEffect(() => {
    if (!modelSwitcherOpen) return;
    const active = modelSwitcherListRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    active?.scrollIntoView({ block: "nearest" });
  }, [modelSwitcherOpen, effByok?.model, switcherModels.length, Boolean(effort)]);

  useMenuHoverPill(
    convListRef,
    {
      enabled: convMenu.open,
      itemSelector: ".ap-conv-item",
      hideOnSelector: ".ap-conv-empty",
      syncHorizontal: true,
      trackFocus: true,
      observeChildList: true,
    },
    [convMenu.open, filteredConvs.length],
  );

  useMenuHoverPill(
    modelSwitcherListRef,
    {
      enabled: Boolean(targetModelSwitcher && effByok && modelSwitcherOpen),
      itemSelector: ".ap-model-switcher-item, .ap-model-switcher-footer-btn",
      hideOnSelector: ".ap-model-switcher-head, .ap-effort",
      scrollViewport: ".ap-model-options",
      syncHorizontal: true,
      trackFocus: true,
      observeChildList: true,
    },
    [modelSwitcherOpen, switcherModels.length, effByok?.model],
  );

  return (
    <>
      {portalTarget && convMenu.open
        ? createPortal(
            <div
              ref={convMenuRef}
              className="ap-conv-menu open"
              id="agent-conversation-menu"
              role="menu"
              data-has-hover-pill="true"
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
                    if (isImeKey(ev.nativeEvent)) return;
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

              <div ref={convListRef} className="ap-conv-list" role="group" data-has-hover-pill="true">
                <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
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

      {effortBadge && effort && effByok
        ? createPortal(effortText, effortBadge)
        : null}
      {targetModelSwitcher && effByok
        ? createPortal(
            <div
              ref={modelSwitcherListRef}
              className="ap-model-switcher-list"
              data-has-hover-pill="true"
              onClick={(ev) => ev.stopPropagation()}
              onKeyDown={(ev) => {
                if (ev.key !== "Escape" || ev.defaultPrevented || isImeKey(ev.nativeEvent)) return;
                ev.preventDefault();
                ev.stopPropagation();
                closeComposerModelSwitcherPopover();
                document.getElementById("agent-model-pill")?.focus({ preventScroll: true });
              }}
            >
              <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
              <div className="ap-model-switcher-head">
                {t("agent.modelHeading")}
                {effort && <span>{t(snap?.byok?.project_override_enabled ? "settings.byokScopeProject" : "settings.byokScopeGlobal")}</span>}
              </div>
              <div
                className="ap-model-options"
                role="menu"
                data-has-hover-pill="true"
                aria-label={t("agent.modelPillTip")}
                onKeyDown={ev => {
                  if (isImeKey(ev.nativeEvent) || ev.defaultPrevented) return;
                  const item = (ev.target as HTMLElement).closest("button");
                  if (!item) return;
                  const list = ev.currentTarget;
                  let next: Element | null;
                  switch (ev.key) {
                    case "ArrowUp": next = item.previousElementSibling ?? list.lastElementChild; break;
                    case "ArrowDown": next = item.nextElementSibling ?? list.firstElementChild; break;
                    case "Home": next = list.firstElementChild; break;
                    case "End": next = list.lastElementChild; break;
                    default: return;
                  }
                  ev.preventDefault();
                  if (next instanceof HTMLButtonElement) next.focus();
                }}
              >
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
                      role="menuitemradio"
                      tabIndex={m === effByok.model ? 0 : -1}
                      aria-checked={m === effByok.model ? "true" : "false"}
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
                      <span className="ap-ms-model" title={m}>{m}</span>
                      <span className="ap-ms-provider">
                        {itemBrand?.label ?? formatFriendlyProviderName(effByok.provider, lang)}
                      </span>
                    </button>
                  );
                })}
              </div>
              {effort && modelSwitcherOpen && (
                <>
                  <div className="ap-model-switcher-divider" role="separator" />
                  <EffortRails provider={effByok.provider} model={effByok.model} baseUrl={effByok.base_url} options={effort} />
                </>
              )}
              <div className="ap-model-switcher-divider" role="separator" />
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
