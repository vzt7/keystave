import { useEffect, useLayoutEffect, useMemo } from "react";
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
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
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
import type { RuntimeSnapshot } from "../core/types.ts";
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

type MainSceneNode = RuntimeSnapshot["scene"]["nodes"][number];

function collectMatchingEntityNodes(
  mainNodes: ReadonlyArray<MainSceneNode>,
  entityRibbons: RuntimeSnapshot["scene"]["entity_ribbons"] | undefined,
  rawName: string,
): MainSceneNode[] {
  const cleanName = extractEntityNameFromToken(rawName);
  const ribbon = entityRibbons?.[cleanName];
  const ribbonIds =
    ribbon && Array.isArray(ribbon.node_ids)
      ? new Set(ribbon.node_ids.map((id) => id.replace(/^#/, "")))
      : null;
  return mainNodes.filter((n) => {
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
}

export interface SidebarEntitiesIslandProps {
  container?: HTMLElement | null;
  pillContainer?: HTMLElement | null;
}

export function SidebarEntitiesIsland({ container, pillContainer }: SidebarEntitiesIslandProps) {
  const snap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  // Opening a document can publish a fresh snapshot and entity name list
  // while retaining the same immutable scene. Share counts with the pill.
  const nodes = snap?.scene?.nodes;
  const entityRibbons = snap?.scene?.entity_ribbons;
  const statsFor = useMemo(() => {
    const mainNodes = nodes?.filter((n) => n.branch_id === "main") ?? [];
    const counts = new Map<string, { refCount: number; activeCnt: number; falsifiedCnt: number; docs: number }>();
    return (name: string) => {
      const cached = counts.get(name);
      if (cached) return cached;
      const matches = collectMatchingEntityNodes(mainNodes, entityRibbons, name);
      const stats = {
        refCount: Math.max(1, matches.length),
        activeCnt: matches.filter((n) => n.status === "active").length,
        falsifiedCnt: matches.filter((n) => n.status === "falsified").length,
        docs: Math.max(1, new Set(matches.map((n) => n.case_id)).size),
      };
      counts.set(name, stats);
      return stats;
    };
  }, [nodes, entityRibbons]);
  const optimisticHighlighted = useStore(sidebarStore, (s) => s.optimisticHighlightedEntity);
  const projectKey = resolveEntityAvatarProjectKey(snap?.active_project_id);
  const projectAvatars = useStore(entityAvatarStore, (s) => s.byProject[projectKey]);

  const snapshotHighlighted = snap?.highlighted_entity ?? null;
  const highlightedEntity =
    optimisticHighlighted !== undefined ? optimisticHighlighted : snapshotHighlighted;

  // Clear optimistic override once snapshot reconciles the highlighted entity.
  useEffect(() => {
    if (sidebarStore.getState().optimisticHighlightedEntity !== undefined) {
      setOptimisticHighlightedEntity(undefined);
    }
  }, [snapshotHighlighted]);

  useEffect(() => {
    return () => {
      if (wb.hoveredEntityName !== null) {
        wb.hoveredEntityName = null;
        wakeCanvasFrameLoop();
      }
    };
  }, []);

  const targetEl =
    container ??
    (typeof document !== "undefined"
      ? (document.getElementById("sidebar-panel-entities") ??
        document.querySelector<HTMLElement>('.sidebar-tab-panel[data-tab-panel="entities"]'))
      : null);
  const pillEl =
    pillContainer ??
    (typeof document !== "undefined" ? document.getElementById("ks-entity-filter-pill") : null);

  // Sync the floating canvas entity-filter host and far-left ribbon indicator dot.
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const active = Boolean(highlightedEntity);
    if (pillEl) {
      pillEl.hidden = !active;
      if (active && highlightedEntity) {
        pillEl.setAttribute("data-open", "true");
        pillEl.dataset.entity = highlightedEntity;
      } else {
        pillEl.removeAttribute("data-open");
        delete pillEl.dataset.entity;
      }
    }
    const ribbonDot = document.getElementById("ribbon-entity-filter-dot");
    if (ribbonDot) {
      ribbonDot.hidden = !active;
    }
    const ribbonBtn = document.getElementById("ribbon-entities-btn");
    if (ribbonBtn) {
      if (active) {
        ribbonBtn.dataset.entityFilterActive = "true";
      } else {
        delete ribbonBtn.dataset.entityFilterActive;
      }
    }
    return () => {
      if (pillEl) {
        pillEl.hidden = true;
        pillEl.removeAttribute("data-open");
        delete pillEl.dataset.entity;
      }
      if (ribbonDot) {
        ribbonDot.hidden = true;
      }
      if (ribbonBtn) {
        delete ribbonBtn.dataset.entityFilterActive;
      }
    };
  }, [highlightedEntity, pillEl]);

  if (!targetEl && !pillEl) return null;

  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";
  const entityNames = snap?.entity_names ?? [];
  const clearFilterTip = t("canvas.entityFilterClearTip");

  const handleToggleEntity = (name: string) => {
    hideSidebarHoverTooltip();
    if (wb.hoveredEntityName !== null) {
      wb.hoveredEntityName = null;
      wakeCanvasFrameLoop();
    }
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
    if (wb.hoveredEntityName !== null) {
      wb.hoveredEntityName = null;
      wakeCanvasFrameLoop();
    }
    dialogStore.getState().openEntityAvatarPicker(name, snap?.active_project_id ?? "");
  };

  const handleClearEntityFilter = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    hideSidebarHoverTooltip();
    if (wb.hoveredEntityName !== null) {
      wb.hoveredEntityName = null;
      wakeCanvasFrameLoop();
    }
    setOptimisticHighlightedEntity(null);
    void callIpc("highlight_entity_thread", { entity_name: null });
    showToast("All Entities", "ENTITY");
  };

  const handleFocusActiveEntity = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    if (!highlightedEntity) return;
    revealOnCanvas({ kind: "entity", entity: highlightedEntity });
  };

  let pillPortal: ReturnType<typeof createPortal> | null = null;
  if (pillEl && highlightedEntity) {
    const pillCleanName = extractEntityNameFromToken(highlightedEntity);
    const pillSeed = normalizeEntitySeed(highlightedEntity);
    const pillAvatarOverride = projectAvatars?.[pillSeed] ?? null;
    const pillAvatarChoice = resolveEntityAvatarChoice(highlightedEntity, pillAvatarOverride);
    const pillAvatarUri = renderEntityAvatarDataUri(highlightedEntity, 14, pillAvatarOverride);
    const pillRefCount = statsFor(highlightedEntity).refCount;
    const focusTip = tf("canvas.entityFilterFocusTip", { name: pillCleanName });

    pillPortal = createPortal(
      <>
        <button
          type="button"
          className="ks-entity-filter-main"
          id="ks-entity-filter-focus-btn"
          title={focusTip}
          aria-label={focusTip}
          onClick={handleFocusActiveEntity}
        >
          <span
            className="ks-entity-avatar ks-entity-avatar-chip"
            data-avatar-style={`dicebear-${pillAvatarChoice.styleId}`}
            data-entity-seed={pillAvatarChoice.seed}
          >
            <img
              className="ks-entity-avatar-svg"
              data-avatar-style={`dicebear-${pillAvatarChoice.styleId}`}
              data-entity-seed={pillAvatarChoice.seed}
              src={pillAvatarUri}
              width={14}
              height={14}
              alt=""
              draggable={false}
            />
          </span>
          <span className="ks-entity-filter-name">@{pillCleanName}</span>
          <span className="ks-entity-filter-count">{pillRefCount}</span>
        </button>
        <span className="ks-entity-filter-sep" aria-hidden="true" />
        <button
          type="button"
          className="ks-entity-filter-clear"
          id="ks-entity-filter-clear-btn"
          title={clearFilterTip}
          aria-label={clearFilterTip}
          onClick={handleClearEntityFilter}
        >
          <Icon name="close" />
        </button>
      </>,
      pillEl,
    );
  }

  return (
    <>
      {targetEl
        ? createPortal(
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
                  className="entity-clear-filter-btn"
                  id="clear-entity-filter-btn"
                  style={{ display: highlightedEntity ? "inline-flex" : "none" }}
                  title={clearFilterTip}
                  aria-label={clearFilterTip}
                  onClick={handleClearEntityFilter}
                >
                  <Icon name="close" />
                  <span>{t("entities.clearFilterBtn")}</span>
                </button>
              </div>
              <div
                className="entity-chips-wrap"
                id="sidebar-entity-list"
                onScroll={() => {
                  markSidebarScrolling();
                  closeTreeContextMenu();
                  if (wb.hoveredEntityName !== null) {
                    wb.hoveredEntityName = null;
                    wakeCanvasFrameLoop();
                  }
                }}
                onMouseLeave={() => {
                  if (wb.hoveredEntityName !== null) {
                    wb.hoveredEntityName = null;
                    wakeCanvasFrameLoop();
                  }
                }}
              >
                {entityNames.map((name) => {
                  const isActive = highlightedEntity === name;
                  const { refCount, activeCnt, falsifiedCnt, docs } = statsFor(name);
                  const subText = zh
                    ? `${docs} 篇文档，${activeCnt} 有效${falsifiedCnt > 0 ? `，${falsifiedCnt} 已失效` : ""}`
                    : `${docs} Docs, ${activeCnt} Active${falsifiedCnt > 0 ? `, ${falsifiedCnt} Falsified` : ""}`;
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
                          wakeCanvasFrameLoop();
                          prewarmSingleEntityAvatar(snap?.active_project_id, name);
                        }
                        showSidebarHoverTooltip(ev.currentTarget, {
                          badge: zh ? "关联实体" : "ENTITY THREAD",
                          rightMeta: zh ? `${refCount} 节点` : `${refCount} Nodes`,
                          title: `@${name}`,
                          subMeta: zh
                            ? `悬停预览聚光灯，点击锁定并聚焦 @${name}`
                            : `Hover to preview spotlight, click to lock & frame @${name}`,
                        });
                      }}
                      onMouseLeave={() => {
                        if (wb.hoveredEntityName === name) {
                          wb.hoveredEntityName = null;
                          wakeCanvasFrameLoop();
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
          )
        : null}
      {pillPortal}
    </>
  );
}
