import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { resolveMutationBeforeAfterMarkdown } from "../../diffAndWhatIf.ts";
import { formatMutationDateTime } from "../../lib/localDate.ts";
import {
  classifyActivitySource,
  extractActivityFocusNodeId,
  filterActivityMutations,
  resolveActivityChannelIcon,
  summarizeActivityCounts,
  type AgentActivityFilter,
} from "../agent/agentActivityModel.ts";
import { openMcpEdit, resolveMcpTarget } from "../agent/mcpGuide.ts";
import { selectionNodeId } from "../canvas/nodeIdentity.ts";
import { discussMutationWithAgent, navigateForAgent } from "../agent/agentFeedActions.ts";
import {
  classifyMutationOperation,
  formatDocHumanTitle,
  formatMutationHumanSummary,
  markSidebarScrolling,
  showToast,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { projectScope } from "../core/projectScope.ts";
import {
  requestClearMutationLogWithConfirm,
  requestUndoMutationWithConfirm,
} from "../core/modals.ts";
import { undoConfirmedMutation } from "../core/undo.ts";
import { wb } from "../core/state.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { syncMutationsUnreadBadge } from "../sidebar/leftSidebar.ts";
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
  const [sourceFilter, setSourceFilter] = useState<AgentActivityFilter>("all");
  const filterBarRef = useRef<HTMLDivElement | null>(null);

  const lang = hudLang ?? wb.currentLang;
  const recentMuts = snap?.overview?.recent_mutations ?? [];
  const counts = summarizeActivityCounts(recentMuts);
  const effectiveFilter: AgentActivityFilter = counts.total === 0 ? "all" : sourceFilter;

  useSlidingTabIndicator(
    filterBarRef,
    {
      isVisible: counts.total > 0,
      activeSelector: '.mut-filter-btn[aria-selected="true"]',
      axis: "both",
      scrollActiveIntoView: true,
    },
    [effectiveFilter, counts.total, counts.external, counts.local, lang],
  );

  const targetEl =
    container ??
    (typeof document !== "undefined"
      ? (document.getElementById("sidebar-panel-mutations") ??
        document.querySelector<HTMLElement>('.sidebar-tab-panel[data-tab-panel="mutations"]'))
      : null);
  if (!targetEl) return null;

  const visibleMuts = filterActivityMutations(recentMuts, effectiveFilter);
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
        {recentMuts.length > 0 ? (
          <span className="mut-header-right">
            <button
              type="button"
              className="mut-clear-btn"
              data-sidebar-clear-mutations="true"
              disabled={snap?.read_only_newer_format === true}
              aria-label={t("agent.activityClear")}
              data-ks-tooltip={t("agent.activityClear")}
              onClick={(ev) => {
                ev.stopPropagation();
                const scope = projectScope(snap);
                requestClearMutationLogWithConfirm({
                  scope,
                  count: recentMuts.length,
                  onConfirm: async () => {
                    const { error } = await callIpcResult("clear_mutation_log", scope, scope);
                    if (error) {
                      showToast(error, "ERROR");
                      return;
                    }
                    closeMutationDiffInDrawer();
                    wb.agentUnreadActivity = 0;
                    syncMutationsUnreadBadge();
                    renderWhatIfBottomDock(true);
                    showToast(t("agent.activityClearedToast"), "CLEAR");
                  },
                });
              }}
            >
              <Icon name="trash" />
            </button>
          </span>
        ) : null}
      </div>
      {counts.total > 0 ? (
        <div
          ref={filterBarRef}
          className="mut-filter-bar"
          role="tablist"
          aria-label={t("sidebar.mutations")}
        >
          <span className="ks-tab-slider mut-filter-slider" data-slot="tab-slider" aria-hidden="true" />
          {(
            [
              ["all", t("agent.activityFilterAll"), counts.total],
              ["external", "MCP", counts.external],
              ["local", t("sidebar.mutFilterLocal"), counts.local],
            ] as const
          ).map(([key, label, count]) => {
            const active = effectiveFilter === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active ? "true" : "false"}
                className={`mut-filter-btn${active ? " active" : ""}`}
                data-mut-filter={key}
                onClick={(ev) => {
                  ev.stopPropagation();
                  setSourceFilter(key);
                }}
              >
                {key === "external" && counts.external > 0 ? (
                  <span className="mut-filter-dot" aria-hidden="true" />
                ) : null}
                <span>{label}</span>
                <span className="mut-filter-count">{count}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <ul
        id="sidebar-mutation-list"
        onScroll={() => {
          markSidebarScrolling();
          closeTreeContextMenu();
        }}
      >
        {counts.total === 0 ? (
          <li className="mut-empty">
            <Icon name="clock" />
            <span>{t("sidebar.mutationsEmpty")}</span>
          </li>
        ) : visibleMuts.length === 0 ? (
          <li className="mut-empty is-filtered">
            <span>{t("agent.activityFilterEmpty")}</span>
            <button
              type="button"
              className="mut-filter-reset-btn"
              data-mut-filter-reset="true"
              onClick={(ev) => {
                ev.stopPropagation();
                setSourceFilter("all");
              }}
            >
              {t("agent.activityShowAll")}
            </button>
          </li>
        ) : (
          visibleMuts.map((m) => {
            const sourceMeta = classifyActivitySource(m.source_channel);
            const isExt = sourceMeta.kind === "external";
            const channelIconName = resolveActivityChannelIcon(m.source_channel);
            const isUndone = m.undone === true;
            const opMeta = classifyMutationOperation(m, lang);
            const target = isExt ? resolveMcpTarget(m, snap) : null;
            const focusNode = target ? target.keys[0] ?? target.branch : isExt ? "" : extractActivityFocusNodeId(m.summary);
            const focusLabel = target ? tf("mcp.historyTarget", {
              branch: target.branch, nodes: target.keys.map(key => "#" + selectionNodeId(key)).join(", "),
            }) : t("agent.activityFocus");
            const humanSummary = formatMutationHumanSummary(m.summary, lang);
            const docTitle = formatDocHumanTitle(m.file_path);
            const fileDisplay =
              docTitle && docTitle !== m.file_path ? `${docTitle} (${m.file_path})` : m.file_path;
            const timeDisplay = formatMutationDateTime(m.created_at);
            const isActiveDiff = m.mutation_id === activeDiffMutationId;
            const { unavailable } = resolveMutationBeforeAfterMarkdown(
              m.mutation_id, recentMuts, snap?.active_file_path ?? "", snap?.active_file_content ?? "",
            );

            return (
              <li
                key={m.mutation_id}
                className={`mutation-card${isExt ? " is-external" : ""}${isUndone ? " is-undone" : ""}${isActiveDiff ? " active-diff" : ""}`}
                data-mut-id={m.mutation_id}
                data-mut-op={opMeta.kind}
                data-mut-source={sourceMeta.kind}
                onClick={() => {
                  void openMutationDiffInDrawer(m.mutation_id, projectScope(snap));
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
                  {isUndone ? <span className="mut-undone-badge">{t("agent.undone")}</span> : null}
                </div>
                <div className="mut-file-line">
                  <span className="mut-file-name" title={m.file_path}>
                    {fileDisplay}
                  </span>
                  {unavailable ? (
                    <span title={t(unavailable === "before" ? "diff.snapshotUnavailable" : "diff.nextUnavailable")}>
                      {t("diff.unavailable")}
                    </span>
                  ) : (
                    <span className="mut-diff-hint">
                      <Icon name="code" />
                      <span>{diffHintLabel}</span>
                    </span>
                  )}
                </div>
                <div className="mut-meta">
                  <div className="mut-meta-info">
                    <span className="mut-channel" title={m.source_channel}>
                      <Icon name={channelIconName} className="mut-channel-icon" />
                      <span className="mut-channel-label">{m.source_channel}</span>
                    </span>
                    {timeDisplay ? (
                      <time
                        className="mut-time"
                        dateTime={m.created_at}
                        title={timeDisplay}
                      >
                        {timeDisplay}
                      </time>
                    ) : null}
                  </div>
                </div>
                <div className="mut-actions">
                  {focusNode ? (
                    <button
                      type="button"
                      className="mut-action-btn"
                      data-mut-focus={focusNode}
                      title={focusLabel}
                      aria-label={focusLabel}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (target) void openMcpEdit(m, projectScope(snap));
                        else void navigateForAgent("focus_node", focusNode, false);
                      }}
                    >
                      <Icon name="target" />
                      <span>{t("agent.activityFocus")}{target && target.keys.length > 1 ? " " + target.keys.length : ""}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="mut-action-btn"
                    data-mut-discuss={m.mutation_id}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void discussMutationWithAgent(m.mutation_id);
                    }}
                  >
                    <Icon name="chat" />
                    <span>{t("agent.activityDiscuss")}</span>
                  </button>
                  {!isUndone && !m.snapshot_unavailable ? (
                    <button
                      type="button"
                      className="mut-undo-btn"
                      data-mut-id={m.mutation_id}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        const mutId = m.mutation_id;
                        requestUndoMutationWithConfirm({
                          scope: projectScope(snap),
                          mutationId: mutId,
                          onConfirm: async (id) => {
                            if (!(await undoConfirmedMutation(id))) return;
                            if (mutId && mutId === wb.activeDiffMutationId) {
                              closeMutationDiffInDrawer();
                            }
                            renderWhatIfBottomDock(true);
                            showToast(t("top.undo"), "UNDO");
                          },
                        });
                      }}
                    >
                      <Icon name="undo" /> {t("top.undo")}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })
        )}
      </ul>
    </>,
    targetEl,
  );
}
