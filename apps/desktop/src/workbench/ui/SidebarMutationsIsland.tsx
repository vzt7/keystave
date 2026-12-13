import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { formatMutationDateTime } from "../../lib/localDate.ts";
import {
  classifyMutationOperation,
  formatDocHumanTitle,
  formatMutationHumanSummary,
  markSidebarScrolling,
  showToast,
} from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import {
  requestClearMutationLogWithConfirm,
  requestUndoMutationWithConfirm,
} from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { closeTreeContextMenu } from "../sidebar/sidebarExplorer.ts";
import { sidebarStore } from "../sidebar/sidebarStore.ts";
import { useHudStore } from "./useHudStore.ts";

export interface SidebarMutationsIslandProps {
  container?: HTMLElement | null;
}

export function SidebarMutationsIsland({ container }: SidebarMutationsIslandProps) {
  const snap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  const activeDiffMutationId = useStore(sidebarStore, (s) => s.activeDiffMutationId);

  const targetEl =
    container ??
    (typeof document !== "undefined"
      ? (document.getElementById("sidebar-panel-mutations") ??
        document.querySelector<HTMLElement>('.sidebar-tab-panel[data-tab-panel="mutations"]'))
      : null);
  if (!targetEl) return null;

  const lang = hudLang ?? wb.currentLang;
  const recentMuts = snap?.overview?.recent_mutations ?? [];
  const latestLabel = recentMuts.length > 0 ? recentMuts[0].source_channel : t("sidebar.ready");
  const diffHintLabel = lang === "zh" ? "点击对比 Diff" : "View Diff";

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
            data-mgc="mgc_time_line"
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="9" />
            <polyline points="12 7 12 12 15.5 14" />
          </svg>
          <span>{t("sidebar.mutations")}</span>
          <span className="sidebar-count-pill" id="sidebar-mutation-count-pill">
            {recentMuts.length}
          </span>
        </span>
        <span className="mut-header-right">
          <span className="mut-toggle-latest" id="sidebar-mutation-latest-label">
            {latestLabel}
          </span>
          {recentMuts.length > 0 ? (
            <button
              type="button"
              className="mut-clear-btn"
              data-sidebar-clear-mutations="true"
              disabled={snap?.read_only_newer_format === true}
              aria-label={t("agent.activityClear")}
              data-ks-tooltip={t("agent.activityClear")}
              onClick={(ev) => {
                ev.stopPropagation();
                requestClearMutationLogWithConfirm({
                  count: recentMuts.length,
                  onConfirm: async () => {
                    closeMutationDiffInDrawer();
                    await callIpc("clear_mutation_log", {});
                    renderWhatIfBottomDock(true);
                    showToast(t("agent.activityClearedToast"), "CLEAR");
                  },
                });
              }}
            >
              <Icon name="trash" />
            </button>
          ) : null}
        </span>
      </div>
      <ul
        id="sidebar-mutation-list"
        onScroll={() => {
          markSidebarScrolling();
          closeTreeContextMenu();
        }}
      >
        {recentMuts.map((m) => {
          const opMeta = classifyMutationOperation(m, lang);
          const humanSummary = formatMutationHumanSummary(m.summary, lang);
          const docTitle = formatDocHumanTitle(m.file_path);
          const fileDisplay =
            docTitle && docTitle !== m.file_path ? `${docTitle} (${m.file_path})` : m.file_path;
          const timeDisplay = formatMutationDateTime(m.created_at);
          const isActiveDiff = m.mutation_id === activeDiffMutationId;

          return (
            <li
              key={m.mutation_id}
              className={`mutation-card${isActiveDiff ? " active-diff" : ""}`}
              data-mut-id={m.mutation_id}
              data-mut-op={opMeta.kind}
              onClick={() => {
                void openMutationDiffInDrawer(m.mutation_id);
              }}
            >
              <div className="mut-summary-row">
                <span
                  className="mut-op-icon"
                  title={opMeta.label}
                  aria-label={opMeta.label}
                >
                  <Icon name={opMeta.iconName} />
                </span>
                <div className="mut-summary" title={m.summary}>
                  {humanSummary}
                </div>
              </div>
              <div className="mut-file-line">
                <span className="mut-file-name" title={m.file_path}>
                  {fileDisplay}
                </span>
                <span className="mut-diff-hint">
                  <Icon name="code" />
                  <span>{diffHintLabel}</span>
                </span>
              </div>
              <div className="mut-meta">
                <div className="mut-meta-info">
                  {timeDisplay ? (
                    <time
                      className="mut-time"
                      dateTime={m.created_at}
                      title={timeDisplay}
                    >
                      {timeDisplay}
                    </time>
                  ) : null}
                  <span className="mut-channel" title={m.source_channel}>
                    {m.source_channel}
                  </span>
                </div>
                <button
                  type="button"
                  className="mut-undo-btn"
                  data-mut-id={m.mutation_id}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    const mutId = m.mutation_id;
                    requestUndoMutationWithConfirm({
                      mutationId: mutId,
                      onConfirm: async () => {
                        if (mutId && mutId === wb.activeDiffMutationId) {
                          closeMutationDiffInDrawer();
                        }
                        await callIpc("undo_last_mutation", { mutation_id: mutId });
                        renderWhatIfBottomDock(true);
                        showToast(t("top.undo"), "UNDO");
                      },
                    });
                  }}
                >
                  <Icon name="undo" /> {t("top.undo")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </>,
    targetEl,
  );
}
