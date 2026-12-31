// React Islands for the AI composer's declarative chrome:
// 1. `#agent-context-bar` (`data-react-island="agent-context-bar"`)
// 2. `#agent-intent-hint` (`data-react-island="agent-intent-hint"`)
// 3. `#agent-composer-popover` (`data-react-island="agent-composer-popover"`)
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { attachSlidingMenuHoverPill, type MenuHoverPillHandle } from "#lib/menuHoverPill";
import {
  normalizeEntitySeed,
  renderEntityAvatarDataUri,
  resolveEntityAvatarChoice,
} from "../../entityAvatar.ts";
import { computePopoverScrollTop } from "../agent/agentComposerModel.ts";
import { contextChipIconName } from "../agent/agentContext.ts";
import { activateAgentContextItem, removeAgentContextKey } from "../agent/agentFeedActions.ts";
import { toggleAgentContextExpanded } from "../agent/agentRender.ts";
import { agentStore } from "../agent/agentStore.ts";
import { findSnapNode, formatNodeIdHoverTooltip } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import {
  entityAvatarStore,
  resolveEntityAvatarProjectKey,
} from "../sidebar/entityAvatarStore.ts";
import { useHudStore } from "./useHudStore.ts";

function AgentContextBarIsland() {
  const ctx = useStore(agentStore, (s) => s.contextBar);
  const snap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const projectKey = resolveEntityAvatarProjectKey(
    snap?.active_project_id ?? wb.SNAP?.active_project_id,
  );
  const projectAvatars = useStore(entityAvatarStore, (s) => s.byProject[projectKey]);

  const container =
    typeof document !== "undefined" ? document.getElementById("agent-context-bar") : null;
  if (!container) return null;

  if (ctx.empty || ctx.shown.length === 0) {
    return createPortal(null, container);
  }

  return createPortal(
    <div className="ap-ctx-chips">
      {ctx.shown.map(({ item, isNew }) => {
        const node = item.kind === "node" ? findSnapNode(item.value, item.branchId) : undefined;
        const status = item.status ?? node?.status;
        const statusCls = status ? ` st-${status}` : "";
        const origin = item.pinned ? "pinned" : "followed";
        const newCls = isNew ? " is-new" : "";
        const chipTitle =
          item.kind === "node"
            ? formatNodeIdHoverTooltip(item.value, { preferredBranchId: item.branchId, includeContent: true, includePurpose: true })
            : item.value;
        return (
          <span
            key={item.key}
            className={`ap-ctx-chip kind-${item.kind}${statusCls} ${origin}${newCls}`}
            data-ctx-key={item.key}
            title={chipTitle}
            data-ks-tooltip={chipTitle}
            data-ks-tooltip-mode={item.kind === "node" || item.kind === "doc" ? "always" : "overflow"}
            data-ks-tooltip-mono={
              item.kind === "doc" || item.kind === "branch" || item.kind === "slice"
                ? "true"
                : undefined
            }
            onClick={() => activateAgentContextItem(item)}
          >
            {item.kind === "entity" ? (() => {
              const avatarOverride = projectAvatars?.[normalizeEntitySeed(item.value)] ?? null;
              const avatarChoice = resolveEntityAvatarChoice(item.value, avatarOverride);
              return (
                <span
                  className="ks-entity-avatar ks-entity-avatar-chip"
                  data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                  data-entity-seed={avatarChoice.seed}
                >
                  <img
                    className="ks-entity-avatar-svg"
                    data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                    data-entity-seed={avatarChoice.seed}
                    src={renderEntityAvatarDataUri(item.value, 14, avatarOverride)}
                    width={14}
                    height={14}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                  />
                </span>
              );
            })() : (
              <Icon name={contextChipIconName(item.kind)} />
            )}
            <span className="ap-ctx-chip-text">{item.label}</span>
            {item.removable ? (
              <button
                type="button"
                className="ap-ctx-remove"
                data-ctx-remove={item.key}
                aria-label="remove"
                onClick={(ev) => {
                  ev.stopPropagation();
                  removeAgentContextKey(item.key);
                }}
              >
                <Icon name="close" />
              </button>
            ) : null}
          </span>
        );
      })}
      {ctx.hiddenCount > 0 ? (
        <button
          type="button"
          className="ap-ctx-more"
          data-ctx-more=""
          aria-expanded="false"
          title={t("agent.ctxMore")}
          onClick={() => toggleAgentContextExpanded()}
        >
          +{ctx.hiddenCount}
        </button>
      ) : ctx.expanded ? (
        <button
          type="button"
          className="ap-ctx-more"
          data-ctx-more=""
          aria-expanded="true"
          title={t("agent.ctxLess")}
          onClick={() => toggleAgentContextExpanded()}
        >
          <Icon name="close" />
        </button>
      ) : null}
    </div>,
    container,
  );
}

function AgentIntentHintIsland() {
  const hint = useStore(agentStore, (s) => s.intentHint);
  useHudStore((s) => s.lang);

  const container =
    typeof document !== "undefined" ? document.getElementById("agent-intent-hint") : null;
  if (!container) return null;

  if (hint.mode === "slash") {
    return createPortal(
      <>
        <Icon name="slash" />
        <span>{hint.label}</span>
      </>,
      container,
    );
  }
  if (hint.mode === "weave") {
    return createPortal(
      <>
        <Icon name="edit" />
        <span>{hint.label}</span>
      </>,
      container,
    );
  }
  // Keep `#agent-intent-hint` strictly `:empty` in default ask mode so CSS hides it cleanly.
  return createPortal(null, container);
}

function AgentComposerPopoverIsland() {
  const popover = useStore(agentStore, (s) => s.composerPopover);
  const snap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const projectKey = resolveEntityAvatarProjectKey(snap?.active_project_id ?? wb.SNAP?.active_project_id);
  const projectAvatars = useStore(entityAvatarStore, (s) => s.byProject[projectKey]);

  const container =
    typeof document !== "undefined" ? document.getElementById("agent-composer-popover") : null;
  const pillHandleRef = useRef<MenuHoverPillHandle | null>(null);
  const wasOpenRef = useRef(false);

  useLayoutEffect(() => {
    if (!popover.mode || !container) {
      wasOpenRef.current = false;
      pillHandleRef.current?.disconnect();
      pillHandleRef.current = null;
      return;
    }
    container.setAttribute("role", "listbox");
    const handle = attachSlidingMenuHoverPill(container, {
      itemSelector: ".ap-pop-item",
      highlightSelector: ".ap-pop-item.active",
      hideOnSelector: ".ap-pop-header, .ap-pop-empty",
      syncHorizontal: true,
      observeAttributes: ["class"],
      observeChildList: true,
      trackFocus: false,
    });
    pillHandleRef.current = handle;
    return () => {
      handle.disconnect();
      if (pillHandleRef.current === handle) {
        pillHandleRef.current = null;
      }
    };
  }, [Boolean(popover.mode), container]);

  useLayoutEffect(() => {
    if (!popover.mode || !container) return;
    const isFreshOpen = !wasOpenRef.current;
    wasOpenRef.current = true;
    const activeItem = container.querySelector<HTMLElement>(
      `[data-pop-idx="${popover.activeIndex}"]`,
    );
    if (!activeItem) {
      container.scrollTop = 0;
      pillHandleRef.current?.hide();
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const itemRect = activeItem.getBoundingClientRect();
    const itemHeight = itemRect.height || activeItem.offsetHeight;
    if (container.clientHeight > 0 && itemHeight > 0) {
      const itemTop =
        itemRect.height > 0 && containerRect.height > 0
          ? container.scrollTop + (itemRect.top - (containerRect.top + container.clientTop))
          : activeItem.offsetTop;
      const cs =
        typeof getComputedStyle === "function" ? getComputedStyle(container) : null;
      const parsedTop = cs ? Number.parseFloat(cs.paddingTop) : Number.NaN;
      const parsedBottom = cs ? Number.parseFloat(cs.paddingBottom) : Number.NaN;
      const paddingTopPx = Number.isFinite(parsedTop) ? parsedTop : 4;
      const paddingBottomPx = Number.isFinite(parsedBottom) ? parsedBottom : 4;
      const nextScrollTop = computePopoverScrollTop({
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        itemTop,
        itemHeight,
        isFirst: popover.activeIndex === 0,
        paddingTopPx,
        paddingBottomPx,
      });
      if (nextScrollTop !== container.scrollTop) {
        container.scrollTop = nextScrollTop;
      }
    } else {
      activeItem.scrollIntoView?.({ block: "nearest" });
    }

    pillHandleRef.current?.sync(activeItem, { isVisible: true, instant: isFreshOpen });
  }, [popover.mode, popover.activeIndex, popover.rev, container]);

  if (!container) return null;

  if (!popover.mode) {
    return createPortal(null, container);
  }

  const header = popover.mode === "slash" ? t("agent.popSlash") : t("agent.popMention");
  const items = wb.agentPopoverItems;

  return createPortal(
    <>
      <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
      <div className="ap-pop-header">{header}</div>
      {items.length > 0 ? (
        items.map((it, idx) => (
          <button
            key={it.key}
            type="button"
            role="option"
            id={`agent-option-${idx}`}
            tabIndex={-1}
            aria-selected={idx === popover.activeIndex ? "true" : "false"}
            className={`ap-pop-item ${idx === popover.activeIndex ? "active" : ""}`}
            data-pop-idx={idx}
            title={
              it.key.startsWith("m-node:")
                ? formatNodeIdHoverTooltip(it.key.slice(7), { includeContent: true, includePurpose: true })
                : undefined
            }
            onMouseDown={(ev) => {
              ev.preventDefault();
              it.apply();
            }}
          >
            <span className="ap-pop-icon">
              {it.avatarEntity ? (() => {
                const avatarOverride = projectAvatars?.[normalizeEntitySeed(it.avatarEntity)] ?? null;
                const avatarChoice = resolveEntityAvatarChoice(it.avatarEntity, avatarOverride);
                return (
                  <span
                    className="ks-entity-avatar ks-entity-avatar-sm"
                    data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                    data-entity-seed={avatarChoice.seed}
                  >
                    <img
                      className="ks-entity-avatar-svg"
                      data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                      data-entity-seed={avatarChoice.seed}
                      src={renderEntityAvatarDataUri(it.avatarEntity, 16, avatarOverride)}
                      width={16}
                      height={16}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                    />
                  </span>
                );
              })() : (
                <Icon name={it.iconName ?? "sparkles"} />
              )}
            </span>
            <span className="ap-pop-label">{it.label}</span>
            <span className="ap-pop-desc">{it.desc}</span>
          </button>
        ))
      ) : (
        <div className="ap-pop-empty">{t("agent.mentionEmpty")}</div>
      )}
    </>,
    container,
  );
}

export function AgentComposerChromeIsland() {
  return (
    <>
      <AgentContextBarIsland />
      <AgentIntentHintIsland />
      <AgentComposerPopoverIsland />
    </>
  );
}
