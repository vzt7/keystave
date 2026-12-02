import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import {
  contentMentionsEntity,
  extractEntityNameFromToken,
  normalizeEntitySeed,
  renderEntityAvatarDataUri,
  resolveEntityAvatarChoice,
} from "../../entityAvatar.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { prewarmSingleEntityAvatar } from "../canvas/entityAvatarBitmapCache.ts";
import { dialogStore } from "../core/dialogStore.ts";
import {
  hideSidebarHoverTooltip,
  markSidebarScrolling,
  showSidebarHoverTooltip,
  showToast,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import {
  entityAvatarStore,
  resolveEntityAvatarProjectKey,
} from "../sidebar/entityAvatarStore.ts";
import { closeTreeContextMenu } from "../sidebar/sidebarExplorer.ts";
import {
  setOptimisticHighlightedEntity,
  sidebarStore,
} from "../sidebar/sidebarStore.ts";
import { useHudStore } from "./useHudStore.ts";

export interface SidebarEntitiesIslandProps {
  container?: HTMLElement | null;
}

export function SidebarEntitiesIsland({ container }: SidebarEntitiesIslandProps) {
  const snap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  const optimisticHighlighted = useStore(sidebarStore, (s) => s.optimisticHighlightedEntity);
  const projectKey = resolveEntityAvatarProjectKey(snap?.active_project_id);
  const projectAvatars = useStore(entityAvatarStore, (s) => s.byProject[projectKey]);

  const snapshotHighlighted = snap?.highlighted_entity ?? null;

  // Clear optimistic override once snapshot reconciles the highlighted entity.
  useEffect(() => {
    if (sidebarStore.getState().optimisticHighlightedEntity !== undefined) {
      setOptimisticHighlightedEntity(undefined);
    }
  }, [snapshotHighlighted]);

  useEffect(() => {
    return () => {
      wb.hoveredEntityName = null;
    };
  }, []);

  const targetEl =
    container ??
    (typeof document !== "undefined"
      ? (document.getElementById("sidebar-panel-entities") ??
        document.querySelector<HTMLElement>('.sidebar-tab-panel[data-tab-panel="entities"]'))
      : null);
  if (!targetEl) return null;

  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";
  const entityNames = snap?.entity_names ?? [];
  const mainNodes = (snap?.scene?.nodes ?? []).filter((n) => n.branch_id === "main");
  const highlightedEntity =
    optimisticHighlighted !== undefined ? optimisticHighlighted : snapshotHighlighted;

  const handleToggleEntity = (name: string) => {
    hideSidebarHoverTooltip();
    wb.hoveredEntityName = null;
    const next = highlightedEntity === name ? null : name;
    setOptimisticHighlightedEntity(next);
    void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
      if (next) {
        revealOnCanvas({ kind: "entity", entity: next });
      }
    });
    showToast(next ? `@${name}` : "All Entities", "ENTITY");
  };

  const handleOpenAvatarPicker = (ev: React.MouseEvent, name: string) => {
    ev.stopPropagation();
    hideSidebarHoverTooltip();
    wb.hoveredEntityName = null;
    dialogStore.getState().openEntityAvatarPicker(name, snap?.active_project_id ?? "");
  };

  const handleClearEntityFilter = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    hideSidebarHoverTooltip();
    wb.hoveredEntityName = null;
    setOptimisticHighlightedEntity(null);
    void callIpc("highlight_entity_thread", { entity_name: null });
    showToast("All Entities", "ENTITY");
  };

  return createPortal(
    <>
      <div
        className="sidebar-section-header"
        onScroll={() => {
          markSidebarScrolling();
        }}
      >
        <span className="sidebar-header-label">
          <svg
            className="ks-svg-icon mgc-icon"
            data-mgc="mgc_group_line"
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="9" cy="7.5" r="3.2" />
            <path d="M3 19.5c0-3 2.7-5.2 6-5.2s6 2.2 6 5.2" />
            <circle cx="17" cy="8.5" r="2.5" />
            <path d="M16.5 14.5c2.5.3 4.5 2.1 4.5 4.8" />
          </svg>
          <span>{t("sidebar.entities")}</span>
          <span className="sidebar-count-pill" id="sidebar-entity-count-pill">
            {entityNames.length}
          </span>
        </span>
        <button
          type="button"
          className="ks-btn"
          id="clear-entity-filter-btn"
          style={{
            display: highlightedEntity ? "inline-flex" : "none",
            padding: "2px 6px",
            fontSize: "var(--fs-2xs)",
          }}
          onClick={handleClearEntityFilter}
        >
          {zh ? "全部实体" : "All"}
        </button>
      </div>
      <div
        className="entity-chips-wrap"
        id="sidebar-entity-list"
        onScroll={() => {
          markSidebarScrolling();
          closeTreeContextMenu();
          wb.hoveredEntityName = null;
        }}
        onMouseLeave={() => {
          wb.hoveredEntityName = null;
        }}
      >
        {entityNames.map((name) => {
          const isActive = highlightedEntity === name;
          const cleanName = extractEntityNameFromToken(name);
          const ribbon = snap?.scene?.entity_ribbons?.[cleanName];
          const ribbonIds =
            ribbon && Array.isArray(ribbon.node_ids)
              ? new Set(ribbon.node_ids.map((id) => id.replace(/^#/, "")))
              : null;
          const refNodes = mainNodes.filter((n) => {
            if (ribbonIds?.has(n.node_id.replace(/^#/, ""))) return true;
            const explicitEntities = (n as { entities?: ReadonlyArray<string> }).entities;
            if (
              Array.isArray(explicitEntities) &&
              explicitEntities.some((ent) => extractEntityNameFromToken(ent) === cleanName)
            ) {
              return true;
            }
            return contentMentionsEntity(n.content, cleanName);
          });
          const refCount = Math.max(1, refNodes.length);
          const activeCnt = refNodes.filter((n) => n.status === "active").length;
          const falsifiedCnt = refNodes.filter((n) => n.status === "falsified").length;
          const caseSet = new Set(refNodes.map((n) => n.case_id));
          const subText = zh
            ? `${Math.max(1, caseSet.size)} 篇文档 · ${activeCnt} 有效${falsifiedCnt > 0 ? ` · ${falsifiedCnt} 已失效` : ""}`
            : `${Math.max(1, caseSet.size)} Docs · ${activeCnt} Active${falsifiedCnt > 0 ? ` · ${falsifiedCnt} Falsified` : ""}`;
          const cleanEntity = normalizeEntitySeed(name);
          const avatarOverride = projectAvatars?.[cleanEntity] ?? null;
          const avatarChoice = resolveEntityAvatarChoice(name, avatarOverride);
          const avatarUri = renderEntityAvatarDataUri(name, 20, avatarOverride);
          const changeAvatarLabel = tf("entities.changeAvatarTooltip", { name: cleanEntity });

          return (
            <div
              key={name}
              role="button"
              tabIndex={0}
              className={`entity-chip${isActive ? " active" : ""}`}
              title={`@${name} (${refCount} nodes)`}
              data-entity={name}
              data-ref-count={refCount}
              onClick={() => handleToggleEntity(name)}
              onKeyDown={(ev) => {
                if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) {
                  ev.preventDefault();
                  handleToggleEntity(name);
                }
              }}
              onMouseEnter={(ev) => {
                if (wb.activeStageMode === "canvas") {
                  wb.hoveredEntityName = name;
                  prewarmSingleEntityAvatar(snap?.active_project_id, name);
                }
                showSidebarHoverTooltip(ev.currentTarget, {
                  badge: zh ? "关联实体" : "ENTITY THREAD",
                  rightMeta: zh ? `${refCount} 节点` : `${refCount} Nodes`,
                  title: `@${name}`,
                  subMeta: zh
                    ? `悬停预览聚光灯 · 点击锁定并聚焦 @${name}`
                    : `Hover to preview spotlight · Click to lock & frame @${name}`,
                });
              }}
              onMouseLeave={() => {
                if (wb.hoveredEntityName === name) {
                  wb.hoveredEntityName = null;
                }
                hideSidebarHoverTooltip();
              }}
            >
              <div className="entity-chip-top">
                <span className="entity-chip-name">
                  <button
                    type="button"
                    className="ks-entity-avatar ks-entity-avatar-trigger"
                    data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                    data-entity-seed={avatarChoice.seed}
                    data-entity-avatar-trigger={name}
                    title={changeAvatarLabel}
                    aria-label={changeAvatarLabel}
                    onClick={(ev) => handleOpenAvatarPicker(ev, name)}
                  >
                    <img
                      className="ks-entity-avatar-svg"
                      data-avatar-style={`dicebear-${avatarChoice.styleId}`}
                      data-entity-seed={avatarChoice.seed}
                      src={avatarUri}
                      width={20}
                      height={20}
                      alt=""
                      draggable={false}
                    />
                  </button>
                  <span className="entity-chip-label">@{name}</span>
                </span>
                <span className="entity-chip-actions">
                  <button
                    type="button"
                    className="entity-chip-avatar-edit-btn"
                    data-entity-avatar-edit={name}
                    title={changeAvatarLabel}
                    aria-label={changeAvatarLabel}
                    onClick={(ev) => handleOpenAvatarPicker(ev, name)}
                  >
                    <Icon name="edit" />
                  </button>
                  <span className="entity-chip-count">{refCount}</span>
                </span>
              </div>
              <div className="entity-chip-sub">{subText}</div>
            </div>
          );
        })}
      </div>
    </>,
    targetEl,
  );
}
