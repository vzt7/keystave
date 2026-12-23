import { type CSSProperties, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { resolveNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  computeAllWhatIfBranchMetrics,
  computeWhatIfBranchImpactSummary,
  filterAndOverlayCounterfactualScene,
  resolveCounterfactualStepRelation,
} from "../../diffAndWhatIf.ts";
import { prefillAgentComposer } from "../agent/agentComposer.ts";
import { formatNodeHumanSummary } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { dockStore } from "../dock/dockStore.ts";
import { syncBottomDockTabSlider } from "../dock/dockTabSlider.ts";
import {
  clearWhatIfHoverBranchIf,
  clickWhatIfStatusPill,
  cloneWhatIfBranchAction,
  closeWhatIfConfirmPopover,
  confirmDeleteWhatIfSandboxNode,
  confirmWhatIfPopoverAction,
  discardActiveSandboxBranch,
  focusWhatIfSandboxNode,
  openWhatIfAddStepForBranch,
  openWhatIfConfirmPopover,
  promoteActiveSandboxBranch,
  returnToMainlineFromSandboxBar,
  selectWhatIfBranchCard,
  setWhatIfHoverBranch,
  switchToMainlineWhatIfView,
  toggleShowAllWhatIfView,
} from "../dock/whatIfDock.ts";
import {
  openCreateWhatIfModal,
  openEditWhatIfMetaModal,
  openWhatIfStepModal,
} from "../dock/whatIfModals.ts";
import {
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { useHudStore } from "./useHudStore.ts";

export interface WhatIfDockIslandProps {
  panelContainer?: HTMLElement | null;
  summaryContainer?: HTMLElement | null;
  popoverHost?: HTMLElement | null;
  sandboxBarContainer?: HTMLElement | null;
}

export function WhatIfDockIsland({
  panelContainer,
  summaryContainer,
  popoverHost,
  sandboxBarContainer,
}: WhatIfDockIslandProps = {}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(dockStore, (s) => s.whatIfRev);
  const confirmAnchorLeftPx = useStore(dockStore, (s) => s.whatIfConfirmAnchorLeftPx);

  const snap = storeSnap ?? wb.SNAP;
  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";

  const details = snap ? getResolvedWhatIfDetails() : [];
  const activeBranch = snap?.active_branch_id || "main";
  const isShowAll = wb.showAllWhatIfBranches;
  const isOnWhatIf = activeBranch !== "main" && !isShowAll;
  const activeDetail = details.find((d) => d.branch_id === activeBranch);
  const friendlyActiveName = formatWhatIfFriendlyName(activeBranch, activeDetail?.title);

  const activeToken = isOnWhatIf ? getWhatIfBranchVisualToken(activeBranch) : null;
  const activeFiltered =
    snap && isOnWhatIf
      ? filterAndOverlayCounterfactualScene(snap.scene.nodes, snap.scene.edges, activeBranch, false)
      : null;

  const targetPanel =
    panelContainer ??
    (typeof document !== "undefined" ? document.getElementById("bottom-dock-panel-whatif") : null);
  const targetSummary =
    summaryContainer ??
    (typeof document !== "undefined"
      ? (document.getElementById("bottom-dock-summary-whatif") ??
        document.querySelector<HTMLElement>('[data-bottom-dock-summary-for="what-if"]'))
      : null);
  const targetPopoverHost =
    popoverHost ??
    (typeof document !== "undefined"
      ? document.querySelector<HTMLElement>("#aeon-scrubber-dock .aeon-dock-sheet")
      : null);
  const targetSandboxBar =
    sandboxBarContainer ??
    (typeof document !== "undefined" ? document.getElementById("doc-whatif-sandbox-bar") : null);

  // Sync the tab count pill and sandbox drawer bar host attributes.
  useLayoutEffect(() => {
    if (typeof document !== "undefined") {
      const countPill = document.getElementById("whatif-tab-count-pill");
      if (countPill) {
        const nextCountText = String(details.length);
        if (countPill.textContent !== nextCountText) {
          countPill.textContent = nextCountText;
          syncBottomDockTabSlider(false);
        }
      }
    }
    if (targetSandboxBar) {
      if (!snap || !isOnWhatIf || !activeToken) {
        targetSandboxBar.hidden = true;
      } else {
        targetSandboxBar.hidden = false;
        targetSandboxBar.style.setProperty("--wi-sandbox-accent", activeToken.accentHex);
        targetSandboxBar.style.setProperty("--wi-sandbox-text", activeToken.textHex);
        targetSandboxBar.style.setProperty("--wi-sandbox-border", activeToken.badgeBorder);
      }
    }
  }, [snap, details.length, isOnWhatIf, activeToken, targetSandboxBar]);

  const branchPillStyle: CSSProperties | undefined = activeToken
    ? ({
        "--wi-active-accent": activeToken.accentHex,
      } as CSSProperties)
    : undefined;

  const branchPillTitle =
    isOnWhatIf || isShowAll
      ? zh
        ? "点击返回主线"
        : "Click to return to mainline"
      : t("whatif.mainSummary");

  const branchPillText = isOnWhatIf
    ? `${t("whatif.simulatingPrefix")}${friendlyActiveName}`
    : isShowAll
      ? t("whatif.comparingAllBranch")
      : t("whatif.mainBranch");

  const summaryText = isOnWhatIf
    ? activeDetail?.hypothesis
      ? `${t("whatif.hypothesisPrefix")}${activeDetail.hypothesis}`
      : `${t("whatif.branchSummaryPrefix")}${friendlyActiveName}`
    : isShowAll
      ? t("whatif.overlayAllSummary")
      : t("whatif.mainSummary");

  const modeLabel = isShowAll
    ? t("whatif.modeOverlayAll")
    : isOnWhatIf
      ? t("whatif.modeSandbox")
      : t("whatif.modeMain");

  const popState = wb.whatIfConfirmPopoverState;
  const popDetail =
    popState.isOpen && popState.action && popState.branchId
      ? details.find((item) => item.branch_id === popState.branchId)
      : undefined;

  const readOnlyBlocked = Boolean(snap?.read_only_newer_format);

  const branchMetricsMap = useMemo(
    () =>
      snap && details.length > 0
        ? computeAllWhatIfBranchMetrics(details, snap.scene.nodes ?? [], snap.scene.edges ?? [])
        : new Map(),
    [snap, details],
  );
  const compareTotals = useMemo(() => {
    let totalFalsified = 0;
    let totalStale = 0;
    for (const m of branchMetricsMap.values()) {
      totalFalsified += m.falsifiedCount;
      totalStale += m.staleCount;
    }
    return { totalFalsified, totalStale };
  }, [branchMetricsMap]);

  // Sandbox drawer bar step rows (only computed when inspecting a single what-if branch)
  const sandboxSteps =
    activeFiltered && isOnWhatIf
      ? activeFiltered.renderableNodes.filter((n) => n.branch_id === activeBranch)
      : [];
  const detail = activeDetail;
  const sbBaselineChanged = Boolean(detail?.baseline_changed);

  return (
    <>
      {targetSummary
        ? createPortal(
            <>
              <span
                className={`whatif-active-branch-pill ks-status-chip${isOnWhatIf || isShowAll ? " is-whatif" : ""}`}
                id="whatif-active-branch-pill"
                style={branchPillStyle}
                title={branchPillTitle}
                onClick={(ev) => {
                  ev.stopPropagation();
                  void clickWhatIfStatusPill();
                }}
              >
                <span id="whatif-active-branch-text" data-ks-tooltip={branchPillText} data-ks-tooltip-mode="overflow">
                  {branchPillText}
                </span>
              </span>
              <span
                className="tl-active-summary-badge"
                id="whatif-active-summary"
                title={summaryText}
              >
                {summaryText}
              </span>
              <div className="timeline-metrics-strip" id="whatif-metrics-strip">
                {details.length > 0 ? (
                  zh ? (
                    <span className="tl-metric-pill">
                      共 <strong>{details.length}</strong> 个{t("whatif.branchesLabel")}
                    </span>
                  ) : (
                    <span className="tl-metric-pill">
                      <strong>{details.length}</strong> {t("whatif.branchesLabel")}
                    </span>
                  )
                ) : (
                  <span className="tl-metric-pill">{t("whatif.noBranches")}</span>
                )}
                <span
                  className={`tl-metric-pill${isOnWhatIf || isShowAll ? " restored-active" : ""}`}
                >
                  <strong>{modeLabel}</strong>
                </span>
                {activeFiltered &&
                (activeFiltered.simulatedFalsifiedCount > 0 ||
                  activeFiltered.simulatedStaleCount > 0) ? (
                  <span className="tl-metric-pill restored-active">
                    {t("whatif.sandboxImpactFalsified")}{" "}
                    <strong>{activeFiltered.simulatedFalsifiedCount}</strong> /{" "}
                    {t("whatif.sandboxImpactStale")}{" "}
                    <strong>{activeFiltered.simulatedStaleCount}</strong>
                  </span>
                ) : null}
                {isShowAll && compareTotals.totalFalsified > 0 ? (
                  <span className="tl-metric-pill restored-active" data-compare-summary="falsified">
                    {tf("whatif.compareSummaryFalsified", { n: compareTotals.totalFalsified })}
                  </span>
                ) : null}
                {isShowAll && compareTotals.totalStale > 0 ? (
                  <span className="tl-metric-pill" data-compare-summary="stale">
                    {tf("whatif.compareSummaryStale", { n: compareTotals.totalStale })}
                  </span>
                ) : null}
              </div>
            </>,
            targetSummary,
          )
        : null}

      {targetPanel
        ? createPortal(
            <>
              <div className="timeline-transport-group whatif-transport-group">
                <button
                  type="button"
                  className={`tl-transport-btn${!isOnWhatIf && !isShowAll ? " active" : ""}`}
                  id="whatif-main-branch-btn"
                  data-whatif-action="switch-main"
                  title={zh ? "返回主线" : "Return to mainline"}
                  onMouseEnter={() => setWhatIfHoverBranch("main")}
                  onMouseLeave={() => clearWhatIfHoverBranchIf("main")}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void switchToMainlineWhatIfView();
                  }}
                >
                  <i className="wi-branch-dot main" />
                  <span>{t("whatif.mainline")}</span>
                </button>
                <button
                  type="button"
                  className={`tl-transport-btn whatif-show-all-btn${isShowAll ? " active" : ""}`}
                  id="whatif-show-all-toggle-btn"
                  data-whatif-action="toggle-show-all"
                  data-show-all={isShowAll ? "true" : "false"}
                  aria-pressed={isShowAll ? "true" : "false"}
                  title={
                    zh ? "在画布同屏对比全部推演方案" : "Compare all what-if branches on canvas"
                  }
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void toggleShowAllWhatIfView();
                  }}
                >
                  <i className="wi-branch-dot whatif" />
                  <span>{t("whatif.showAllBranches")}</span>
                </button>
                <button
                  type="button"
                  className="tl-transport-btn whatif-new-btn"
                  id="whatif-new-branch-btn"
                  data-whatif-action="open-create-modal"
                  title={zh ? "从指定节点新建假设推演方案" : "Create a What-If scenario branch"}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    openCreateWhatIfModal();
                  }}
                >
                  <Icon name="gitBranch" />
                  <span>{t("whatif.newBranch")}</span>
                </button>
              </div>

              <div className="whatif-branches-well" id="whatif-branches-well">
                <div className="whatif-branches-track" id="whatif-branches-track">
                  {details.length === 0 ? (
                    <div className="whatif-empty-state" data-whatif-empty="true">
                      <div className="whatif-empty-copy">{t("whatif.emptyHint")}</div>
                      <div className="whatif-empty-actions">
                        <button
                          type="button"
                          className="whatif-empty-btn is-primary"
                          data-whatif-open-create="true"
                          disabled={readOnlyBlocked}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            openCreateWhatIfModal(wb.focusedNodeId ?? undefined);
                          }}
                        >
                          <Icon name="gitBranch" />
                          <span>{t("whatif.emptyCreateBtn")}</span>
                        </button>
                        <button
                          type="button"
                          className="whatif-empty-btn is-ai"
                          data-whatif-ask-ai="true"
                          disabled={readOnlyBlocked}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            const focused = (wb.focusedNodeId ?? "").trim().replace(/^#/, "");
                            expandRightDrawer({ view: "agent" });
                            prefillAgentComposer(focused ? `/whatif #${focused} ` : "/whatif ");
                          }}
                        >
                          <Icon name="robot" />
                          <span>{t("whatif.emptyAskAiBtn")}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    details.map((d) => {
                      const isActive = !isShowAll && d.branch_id === activeBranch;
                      const token = getWhatIfBranchVisualToken(d.branch_id);
                      const cleanPivot = `#${d.pivot_node_id.replace(/^#/, "")}`;
                      const pivotSummary = formatNodeHumanSummary(cleanPivot, 11);
                      const pivotDisplay = pivotSummary.startsWith("#")
                        ? cleanPivot
                        : `「${pivotSummary}」`;
                      const friendlyTitle = formatWhatIfFriendlyName(d.branch_id, d.title);
                      const pivotMeta = zh
                        ? `自 ${pivotDisplay} 分叉，共 ${d.node_count} 项`
                        : `From ${pivotDisplay} (${d.node_count})`;
                      const pivotTooltip = `${pivotMeta} (${cleanPivot})`;
                      const bodyText = d.hypothesis || d.title || friendlyTitle;
                      const baselineChanged = Boolean(d.baseline_changed);
                      const promoteDisabled = baselineChanged || readOnlyBlocked;
                      const promoteDisabledTitle = readOnlyBlocked
                        ? zh
                          ? "项目格式版本过高，已启用只读保护"
                          : "Project opened in read-only newer-format protection"
                        : baselineChanged
                          ? zh
                            ? "主线分叉起点节点已移除，无法直接合入主线"
                            : "Mainline pivot node disappeared; promote is disabled"
                          : undefined;
                      const isPromoteConfirmActive =
                        popState.isOpen &&
                        popState.action === "promote" &&
                        popState.branchId === d.branch_id;
                      const isDiscardConfirmActive =
                        popState.isOpen &&
                        popState.action === "discard" &&
                        popState.branchId === d.branch_id;

                      const cardStyle = {
                        "--wi-branch-accent": token.accentHex,
                        "--wi-branch-text": token.textHex,
                        "--wi-branch-bg": token.badgeBg,
                        "--wi-branch-border": token.badgeBorder,
                      } as CSSProperties;

                      const metrics = branchMetricsMap.get(d.branch_id);
                      const falsifiedCount = metrics?.falsifiedCount ?? 0;
                      const staleCount = metrics?.staleCount ?? 0;
                      const stepCount = metrics?.nodeCount ?? d.node_count;

                      return (
                        <div
                          key={d.branch_id}
                          className={`whatif-branch-card${isActive ? " active" : ""}${isShowAll ? " is-compare" : ""}`}
                          style={cardStyle}
                          data-whatif-branch={d.branch_id}
                          data-whatif-pivot={cleanPivot}
                          data-baseline-changed={baselineChanged ? "true" : "false"}
                          data-compare-mode={isShowAll ? "true" : "false"}
                          onMouseEnter={() => setWhatIfHoverBranch(d.branch_id)}
                          onMouseLeave={() => clearWhatIfHoverBranchIf(d.branch_id)}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void selectWhatIfBranchCard(d.branch_id, cleanPivot);
                          }}
                        >
                          <div className="whatif-card-top">
                            <div className="whatif-card-title-row">
                              <span
                                className="whatif-card-dot"
                                style={{ background: token.accentHex }}
                              />
                              <span
                                className="whatif-card-name"
                                style={{ color: token.textHex }}
                                title={d.branch_id}
                              >
                                {friendlyTitle}
                              </span>
                            </div>
                            <span className="whatif-card-pivot-tag" title={pivotTooltip}>
                              <Icon name="gitBranch" />
                              <span>{pivotMeta}</span>
                            </span>
                            {baselineChanged ? (
                              <span
                                className="ks-status-chip" data-size="compact" data-tone="warning"
                                data-baseline-changed="true"
                              >
                                {zh ? "基线已变" : "Baseline Changed"}
                              </span>
                            ) : null}
                          </div>
                          {isShowAll ? (
                            <div
                              className="whatif-compare-metrics"
                              data-whatif-compare-metrics={d.branch_id}
                            >
                              <span className="whatif-metric-chip">
                                {tf("whatif.metricSteps", { n: stepCount })}
                              </span>
                              <span
                                className="ks-status-chip" data-size="compact"
                                data-tone={falsifiedCount > 0 ? "falsified" : "neutral"}
                                data-metric="falsified"
                              >
                                {t("whatif.sandboxImpactFalsified")} {falsifiedCount}
                              </span>
                              <span
                                className="ks-status-chip" data-size="compact"
                                data-tone={staleCount > 0 ? "stale" : "neutral"}
                                data-metric="stale"
                              >
                                {t("whatif.sandboxImpactStale")} {staleCount}
                              </span>
                              <span
                                className="ks-status-chip" data-size="compact"
                                data-tone={baselineChanged ? "warning" : "active"}
                                data-metric="baseline"
                              >
                                {baselineChanged
                                  ? t("whatif.metricBaselineChanged")
                                  : t("whatif.metricBaselineOk")}
                              </span>
                            </div>
                          ) : (
                            <div className="whatif-card-hypo" title={bodyText}>
                              {bodyText}
                            </div>
                          )}
                          <div className="whatif-card-footer">
                            <button
                              type="button"
                              className="whatif-action-btn step"
                              data-whatif-add-step={d.branch_id}
                              disabled={readOnlyBlocked}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void openWhatIfAddStepForBranch(d.branch_id);
                              }}
                            >
                              <Icon name="plus" />
                              <span>{t("whatif.addStepBtn")}</span>
                            </button>
                            <button
                              type="button"
                              className="whatif-action-btn icon-only"
                              data-whatif-edit-meta={d.branch_id}
                              disabled={readOnlyBlocked}
                              title={t("whatif.editMetaBtn")}
                              aria-label={t("whatif.editMetaBtn")}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                openEditWhatIfMetaModal(d.branch_id);
                              }}
                            >
                              <Icon name="edit" />
                            </button>
                            <button
                              type="button"
                              className="whatif-action-btn icon-only"
                              data-whatif-clone={d.branch_id}
                              disabled={readOnlyBlocked}
                              title={t("whatif.cloneBtn")}
                              aria-label={t("whatif.cloneBtn")}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void cloneWhatIfBranchAction(d.branch_id);
                              }}
                            >
                              <Icon name="copy" />
                            </button>
                            <button
                              type="button"
                              className="whatif-action-btn promote"
                              data-whatif-promote={d.branch_id}
                              data-confirm-active={isPromoteConfirmActive ? "" : undefined}
                              aria-expanded={isPromoteConfirmActive ? "true" : "false"}
                              disabled={promoteDisabled}
                              title={promoteDisabledTitle}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                openWhatIfConfirmPopover("promote", d.branch_id, ev.currentTarget);
                              }}
                            >
                              <Icon name="check" />
                              <span>{t("whatif.promoteBtn")}</span>
                            </button>
                            <button
                              type="button"
                              className="whatif-action-btn discard"
                              data-whatif-discard={d.branch_id}
                              data-confirm-active={isDiscardConfirmActive ? "" : undefined}
                              aria-expanded={isDiscardConfirmActive ? "true" : "false"}
                              disabled={readOnlyBlocked}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                openWhatIfConfirmPopover("discard", d.branch_id, ev.currentTarget);
                              }}
                            >
                              <Icon name="close" />
                              <span>{t("whatif.discardBtn")}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </>,
            targetPanel,
          )
        : null}

      {targetPopoverHost && popState.isOpen && popState.action && popDetail
        ? (() => {
            const branchId = popDetail.branch_id;
            const actionKind = popState.action;
            const isPromote = actionKind === "promote";
            const token = getWhatIfBranchVisualToken(branchId);
            const friendlyTitle = formatWhatIfFriendlyName(branchId, popDetail.title);
            const badgeText = isPromote
              ? zh
                ? "合入主线确认"
                : "PROMOTE TO MAIN"
              : zh
                ? "放弃分支确认"
                : "DISCARD SANDBOX";
            const titleText = isPromote
              ? zh
                ? `确认将「${friendlyTitle}」合入主线？`
                : `Merge "${friendlyTitle}" into Mainline?`
              : zh
                ? `确认放弃推演分支「${friendlyTitle}」？`
                : `Discard branch "${friendlyTitle}"?`;
            const descText = isPromote
              ? zh
                ? `将把 ${popDetail.node_count} 个推演节点合入主线文档，后续可在左侧「变更历史」一键撤销并恢复该推演分支。`
                : `Merges ${popDetail.node_count} What-If nodes into mainline Markdown. Undoable anytime from Mutation History.`
              : zh
                ? "将移除该沙盒推演分支（不修改主线文档），后续可在左侧「变更历史」一键撤销恢复。"
                : "Removes this sandbox branch without touching mainline docs. Undoable anytime from Mutation History.";
            const popImpact = snap
              ? computeWhatIfBranchImpactSummary({
                  branchId,
                  detail: popDetail,
                  steps: snap.scene.what_if_steps?.[branchId],
                  action: isPromote ? "promote" : "discard",
                  nodes: snap.scene.nodes ?? [],
                  edges: snap.scene.edges ?? [],
                })
              : null;
            const popPreviewItems = popImpact?.addedNodes.slice(0, 3) ?? [];
            const popMoreCount = Math.max(
              0,
              (popImpact?.addedNodes.length ?? 0) - popPreviewItems.length,
            );
            const popStyle = {
              "--wi-pop-accent": isPromote ? "#10B981" : "#F43F5E",
              "--wi-branch-accent": token.accentHex,
              ...(confirmAnchorLeftPx !== null ? { left: `${confirmAnchorLeftPx}px` } : {}),
            } as CSSProperties;

            return createPortal(
              <div
                className="whatif-confirm-popover"
                id="whatif-confirm-popover"
                role="dialog"
                aria-modal="false"
                data-react-island="whatif-confirm-popover"
                data-open="true"
                data-confirm-action={actionKind}
                data-confirm-branch={branchId}
                style={popStyle}
              >
                <div className="whatif-confirm-top">
                  <span className={`whatif-confirm-badge ${isPromote ? "promote" : "discard"}`}>
                    <i className="whatif-confirm-dot" />
                    <span>{badgeText}</span>
                  </span>
                  <span
                    className="whatif-confirm-branch-tag"
                    style={{
                      color: token.textHex,
                      borderColor: token.badgeBorder,
                      background: token.badgeBg,
                    }}
                  >
                    <Icon name="gitBranch" />
                    <span>{friendlyTitle}</span>
                  </span>
                </div>
                <div className="whatif-confirm-title">{titleText}</div>
                <div className="whatif-confirm-desc">{descText}</div>
                {popImpact ? (
                  <div className="whatif-confirm-impact-row" data-whatif-popover-impact="true">
                    <span className="whatif-metric-chip">
                      {isPromote ? popImpact.targetRelPath : `.keystave/${branchId}.md`}
                    </span>
                    {popImpact.simulatedFalsifiedIds.length > 0 ? (
                      <span className="ks-status-chip" data-size="compact" data-tone="falsified">
                        {tf("whatif.impactFalsifiedLabel", {
                          n: popImpact.simulatedFalsifiedIds.length,
                        })}
                      </span>
                    ) : null}
                    {popImpact.simulatedStaleIds.length > 0 ? (
                      <span className="ks-status-chip" data-size="compact" data-tone="stale">
                        {tf("whatif.impactStaleLabel", { n: popImpact.simulatedStaleIds.length })}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {popPreviewItems.length > 0 ? (
                  <div className="whatif-confirm-preview">
                    {popPreviewItems.map((item) => (
                      <div key={item.nodeId} className="whatif-confirm-preview-item">
                        <span className="whatif-confirm-preview-id">
                          [{item.kind}] #{item.nodeId}
                        </span>
                        <span className="whatif-confirm-preview-text">{item.content}</span>
                      </div>
                    ))}
                    {popMoreCount > 0 ? (
                      <div className="whatif-confirm-preview-more">
                        {tf("whatif.impactMoreNodes", { n: popMoreCount })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <div className="whatif-confirm-actions">
                  <button
                    type="button"
                    className="whatif-confirm-btn cancel"
                    id="whatif-confirm-cancel-btn"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      closeWhatIfConfirmPopover("cancel");
                    }}
                  >
                    {zh ? "取消" : "Cancel"}
                  </button>
                  <button
                    type="button"
                    className={`whatif-confirm-btn ${isPromote ? "promote" : "discard"}`}
                    id="whatif-confirm-submit-btn"
                    disabled={popState.submitting}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void confirmWhatIfPopoverAction();
                    }}
                  >
                    <Icon name={isPromote ? "check" : "close"} />
                    <span>
                      {isPromote
                        ? zh
                          ? "确认合入"
                          : "Confirm Merge"
                        : zh
                          ? "确认放弃"
                          : "Confirm Discard"}
                    </span>
                  </button>
                </div>
              </div>,
              targetPopoverHost,
            );
          })()
        : null}

      {targetSandboxBar && snap && isOnWhatIf && activeFiltered
        ? createPortal(
            <>
              <div className="wi-sb-head">
                <div className="wi-sb-title-row">
                  <i className="wi-sb-dot" data-slot="badge-dot" />
                  <span className="wi-sb-branch-name" title={activeBranch}>
                    {friendlyActiveName}
                  </span>
                  <span className="wi-sb-safe-pill">{t("whatif.sandboxBarBadge")}</span>
                  {sbBaselineChanged ? (
                    <span
                      className="ks-status-chip" data-size="compact" data-tone="warning"
                      data-baseline-changed="true"
                    >
                      {zh ? "基线已变" : "Baseline Changed"}
                    </span>
                  ) : null}
                  {activeFiltered.simulatedFalsifiedCount > 0 ? (
                    <span className="ks-status-chip" data-size="compact" data-tone="falsified">
                      {t("whatif.sandboxImpactFalsified")} {activeFiltered.simulatedFalsifiedCount}
                    </span>
                  ) : null}
                  {activeFiltered.simulatedStaleCount > 0 ? (
                    <span className="ks-status-chip" data-size="compact" data-tone="stale">
                      {t("whatif.sandboxImpactStale")} {activeFiltered.simulatedStaleCount}
                    </span>
                  ) : null}
                </div>
                <div className="wi-sb-actions">
                  <button
                    type="button"
                    className="whatif-action-btn step"
                    data-wi-sb-action="add-step"
                    disabled={readOnlyBlocked}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      openWhatIfStepModal({ branchId: activeBranch });
                    }}
                  >
                    <Icon name="plus" />
                    <span>{t("whatif.addStepBtn")}</span>
                  </button>
                  <button
                    type="button"
                    className="whatif-action-btn icon-only"
                    data-wi-sb-action="edit-meta"
                    disabled={readOnlyBlocked}
                    title={t("whatif.editMetaBtn")}
                    aria-label={t("whatif.editMetaBtn")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      openEditWhatIfMetaModal(activeBranch);
                    }}
                  >
                    <Icon name="edit" />
                  </button>
                  <button
                    type="button"
                    className="whatif-action-btn icon-only"
                    data-wi-sb-action="clone"
                    disabled={readOnlyBlocked}
                    title={t("whatif.cloneBtn")}
                    aria-label={t("whatif.cloneBtn")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void cloneWhatIfBranchAction(activeBranch);
                    }}
                  >
                    <Icon name="copy" />
                  </button>
                  <button
                    type="button"
                    className="whatif-action-btn promote"
                    data-wi-sb-action="promote"
                    disabled={sbBaselineChanged || readOnlyBlocked}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      promoteActiveSandboxBranch(activeBranch, friendlyActiveName, detail?.case_id);
                    }}
                  >
                    <Icon name="check" />
                    <span>{t("whatif.promoteBtn")}</span>
                  </button>
                  <button
                    type="button"
                    className="whatif-action-btn discard"
                    data-wi-sb-action="discard"
                    disabled={readOnlyBlocked}
                    title={t("whatif.discardBtn")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      discardActiveSandboxBranch(activeBranch);
                    }}
                  >
                    <Icon name="close" />
                    <span>{t("whatif.discardBtn")}</span>
                  </button>
                  <button
                    type="button"
                    className="whatif-action-btn"
                    data-wi-sb-action="return-main"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void returnToMainlineFromSandboxBar();
                    }}
                  >
                    <Icon name="arrowLeft" />
                    <span>{t("whatif.mainline")}</span>
                  </button>
                </div>
              </div>
              <div className="wi-sb-steps-list">
                {sandboxSteps.map((step) => {
                  const cid = step.node_id.replace(/^#/, "");
                  const typeLabel = resolveNodeTypeLabel(step.kind, undefined, lang);
                  const relInfo = resolveCounterfactualStepRelation(
                    cid,
                    activeBranch,
                    snap.scene.edges ?? [],
                  );
                  const isNegative =
                    relInfo.relation === "falsifies" || relInfo.relation === "supersedes";
                  const targetHuman = relInfo.targetNodeId
                    ? formatNodeHumanSummary(relInfo.targetNodeId, 10)
                    : "";
                  const targetDisplay =
                    targetHuman && !targetHuman.startsWith("#")
                      ? `「${targetHuman}」`
                      : relInfo.targetNodeId
                        ? `#${relInfo.targetNodeId}`
                        : "";
                  const relPrefix =
                    relInfo.relation === "falsifies"
                      ? `! ${targetDisplay}`
                      : relInfo.relation === "supersedes"
                        ? `~ ${targetDisplay}`
                        : relInfo.relation === "depends_on"
                          ? `-> ${targetDisplay}`
                          : targetDisplay
                            ? `<- ${targetDisplay}`
                            : "";

                  return (
                    <div
                      key={`${activeBranch}:${cid}`}
                      className="wi-sb-step-item"
                      data-wi-focus-node={cid}
                      onClick={() => focusWhatIfSandboxNode(cid, activeBranch)}
                    >
                      <div className="wi-sb-step-main">
                        <span className="wi-sb-step-tag" title={`[${step.kind}] #${cid}`}>
                          [{typeLabel}] #{cid}
                        </span>
                        {relPrefix ? (
                          <span
                            className={`wi-sb-step-rel${isNegative ? " is-negative" : ""}`}
                            title={`#${relInfo.targetNodeId ?? ""}`}
                          >
                            {relPrefix}
                          </span>
                        ) : null}
                        <span className="wi-sb-step-text" title={step.content}>
                          {step.content}
                        </span>
                      </div>
                      <div className="wi-sb-step-btns">
                        <button
                          type="button"
                          className="wi-sb-mini-btn"
                          data-wi-edit-node={cid}
                          disabled={readOnlyBlocked}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            openWhatIfStepModal({ branchId: activeBranch, editNodeId: cid });
                          }}
                        >
                          {t("whatif.stepEditBtn")}
                        </button>
                        {sandboxSteps.length > 1 ? (
                          <button
                            type="button"
                            className="wi-sb-mini-btn danger"
                            data-wi-delete-node={cid}
                            disabled={readOnlyBlocked}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              confirmDeleteWhatIfSandboxNode(activeBranch, cid);
                            }}
                          >
                            {t("whatif.stepDeleteBtn")}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>,
            targetSandboxBar,
          )
        : null}
    </>
  );
}
