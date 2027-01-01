import { useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { useMenuHoverPill } from "#hooks/useMenuHoverPill";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { dockStore } from "../dock/dockStore.ts";
import {
  toggleTimelineFollowCameraMode,
  toggleTimelineKeyframesMode,
} from "../dock/timeline.ts";
import { countTimelineMilestones } from "../dock/timelineModel.ts";
import { useHudStore } from "./useHudStore.ts";

export interface TimelineOverlaysIslandProps {
  dockSheetHost?: HTMLElement | null;
}

export function TimelineOverlaysIsland({ dockSheetHost }: TimelineOverlaysIslandProps = {}) {
  const hudLang = useHudStore((s) => s.lang);
  useStore(dockStore, (s) => s.timelineRev);
  const hover = useStore(dockStore, (s) => s.timelineHover);
  const moreMenu = useStore(dockStore, (s) => s.timelineMoreMenu);

  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";

  const targetSheet =
    dockSheetHost ??
    (typeof document !== "undefined"
      ? document.querySelector<HTMLElement>("#aeon-scrubber-dock .aeon-dock-sheet")
      : null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useMenuHoverPill(
    moreMenuRef,
    {
      enabled: moreMenu.open,
      itemSelector: ".tl-more-item",
      hideOnSelector: ".tl-more-menu-header",
      syncHorizontal: true,
      trackFocus: true,
    },
    [moreMenu.open],
  );

  const points = wb.timelinePoints;
  const pivotCount = countTimelineMilestones(points);
  const kfOn = wb.timelineKeyframesOnly;
  const followOn = wb.timelineFollowCamera;

  const hoverPoint = hover.open && hover.hoverIdx >= 0 ? points[hover.hoverIdx] : undefined;
  const isAllLive = Boolean(
    hoverPoint && hoverPoint.nodeIds.length === 1 && hoverPoint.nodeIds[0] === "ALL",
  );
  const hoverNodeChips = hoverPoint ? hoverPoint.nodeIds.slice(0, 6) : [];
  const hoverOverflowCount =
    hoverPoint && !isAllLive && hoverPoint.nodeIds.length > 6 ? hoverPoint.nodeIds.length - 6 : 0;
  const hoverCountMeta = hoverPoint
    ? zh
      ? `事实 ${hoverPoint.factCount}，推演 ${hoverPoint.noteCount}，决策 ${hoverPoint.decisionCount}${hoverPoint.falsifiedCount > 0 ? `，已失效 ${hoverPoint.falsifiedCount}` : ""}`
      : `${hoverPoint.factCount} Facts, ${hoverPoint.noteCount} Notes, ${hoverPoint.decisionCount} Decisions${hoverPoint.falsifiedCount > 0 ? `, ${hoverPoint.falsifiedCount} Invalidated` : ""}`
    : "";

  const denseNeighbors = (() => {
    if (!hoverPoint || !hover.showDenseContext) return [];
    const fromIdx = Math.max(0, hover.hoverIdx - 2);
    const toIdx = Math.min(points.length - 1, hover.hoverIdx + 2);
    const out: Array<{ idx: number; label: string; isCurrent: boolean; isPivot: boolean }> = [];
    for (let k = fromIdx; k <= toIdx; k++) {
      const np = points[k];
      if (!np) continue;
      out.push({
        idx: k,
        label: np.label,
        isCurrent: k === hover.hoverIdx,
        isPivot: np.date !== null && (np.falsifiedCount > 0 || np.decisionCount > 0),
      });
    }
    return out;
  })();

  return (
    <>
      {targetSheet
        ? createPortal(
            <>
              <div
                className="timeline-hover-popover"
                id="timeline-hover-popover"
                data-react-island="timeline-hover-popover"
                data-open={hoverPoint ? "true" : "false"}
                hidden={!hoverPoint}
                style={hover.leftPx !== null ? { left: `${hover.leftPx}px` } : undefined}
              >
                {hoverPoint ? (
                  <>
                    <div className="tl-pop-header">
                      <strong>{hoverPoint.date ?? t("timeline.liveHead")}</strong>
                      <span>{hoverCountMeta}</span>
                    </div>
                    <div className="tl-pop-summary">{hoverPoint.summary}</div>
                    <div className="tl-pop-nodes">
                      {hoverNodeChips.map((id) => (
                        <span key={id} className="tl-pop-node-chip">
                          {id === "ALL" ? t("timeline.allCurrentNodes") : id}
                        </span>
                      ))}
                      {hoverOverflowCount > 0 ? (
                        <span className="tl-pop-node-chip tl-pop-node-more">
                          +{hoverOverflowCount}
                        </span>
                      ) : null}
                    </div>
                    {hover.showDenseContext ? (
                      <>
                        <div className="tl-pop-dense-neighbors">
                          <span className="tl-pop-dense-tag">{t("timeline.nearbySlices")}</span>
                          <div className="tl-pop-neighbor-list">
                            {denseNeighbors.map((n) => (
                              <span
                                key={n.idx}
                                aria-current={n.isCurrent ? "date" : undefined}
                                className={`tl-pop-neighbor-pill${n.isCurrent ? " current" : ""}${n.isPivot ? " pivot" : ""}`}
                              >
                                {n.label}
                                {n.isPivot ? (
                                  <span className="ks-sr-only">{zh ? " 关键拐点" : " Pivot"}</span>
                                ) : null}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="tl-pop-dense-hint">{t("timeline.denseHint")}</div>
                      </>
                    ) : hover.lodTier === "spectrum" ? (
                      <div className="tl-pop-dense-hint">{t("timeline.denseHint")}</div>
                    ) : null}
                  </>
                ) : null}
              </div>

              <div
                ref={moreMenuRef}
                className="timeline-more-menu"
                id="timeline-more-menu"
                role="menu"
                data-react-island="timeline-more-menu"
                data-has-hover-pill="true"
                data-open={moreMenu.open ? "true" : "false"}
                aria-hidden={moreMenu.open ? "false" : "true"}
                hidden={!moreMenu.open}
                style={moreMenu.leftPx !== null ? { left: `${moreMenu.leftPx}px` } : undefined}
              >
                <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
                <div className="tl-more-menu-header">{t("timeline.moreHeader")}</div>
                <button
                  type="button"
                  className={`tl-more-item${kfOn ? " is-on" : ""}`}
                  role="menuitemcheckbox"
                  aria-checked={kfOn ? "true" : "false"}
                  data-timeline-more-item="keyframes"
                  onClick={() => toggleTimelineKeyframesMode()}
                >
                  <span className="tl-more-item-icon" aria-hidden="true">
                    <svg
                      className="ks-svg-icon"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M3 15.5H8" />
                      <circle cx="10.5" cy="15.5" r="2.5" />
                      <path d="M12.27 13.73L20 6" />
                      <path d="M15.5 6H20v4.5" />
                    </svg>
                  </span>
                  <span className="tl-more-item-body">
                    <span className="tl-more-item-title-row">
                      <span className="tl-more-item-title">{t("timeline.keyframeTitle")}</span>
                      <span className="tl-more-item-badge">
                        {tf("timeline.keyframeCount", { count: pivotCount })}
                      </span>
                    </span>
                    <span className="tl-more-item-desc">{t("timeline.keyframeDesc")}</span>
                  </span>
                  <span className={`tl-more-switch${kfOn ? " is-on" : ""}`} aria-hidden="true">
                    <i className="tl-more-switch-thumb" />
                  </span>
                </button>
                <button
                  type="button"
                  className={`tl-more-item${followOn ? " is-on" : ""}`}
                  role="menuitemcheckbox"
                  aria-checked={followOn ? "true" : "false"}
                  data-timeline-more-item="follow-camera"
                  onClick={() => toggleTimelineFollowCameraMode()}
                >
                  <span className="tl-more-item-icon" aria-hidden="true">
                    <svg
                      className="ks-svg-icon"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="12" r="3" />
                      <path d="M3 8V5a2 2 0 0 1 2-2h3" />
                      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
                      <path d="M21 16v3a2 2 0 0 1-2 2h-3" />
                      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
                    </svg>
                  </span>
                  <span className="tl-more-item-body">
                    <span className="tl-more-item-title-row">
                      <span className="tl-more-item-title">{t("timeline.followCameraTitle")}</span>
                    </span>
                    <span className="tl-more-item-desc">{t("timeline.followCameraDesc")}</span>
                  </span>
                  <span className={`tl-more-switch${followOn ? " is-on" : ""}`} aria-hidden="true">
                    <i className="tl-more-switch-thumb" />
                  </span>
                </button>
              </div>
            </>,
            targetSheet,
          )
        : null}
    </>
  );
}
