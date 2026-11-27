// What-if dock, sandbox drawer bar and the promote/discard confirmation popover.
import {
  createInitialWhatIfConfirmPopoverState,
  filterAndOverlayCounterfactualScene,
  resolveCounterfactualStepRelation,
  stepWhatIfConfirmPopoverState,
  stepWhatIfViewState,
  type WhatIfConfirmActionKind,
} from "../../diffAndWhatIf.ts";
import { Icons } from "../../icons.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  syncCanvasSelectionState,
} from "../canvas/selection.ts";
import { resolveNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  escapeHtml,
  formatNodeHumanSummary,
  showToast,
} from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { syncBottomDockTabSlider } from "./dockTabSlider.ts";
import { openCreateWhatIfModal, openWhatIfStepModal } from "./whatIfModals.ts";
import { formatWhatIfFriendlyName, getResolvedWhatIfDetails, getWhatIfBranchVisualToken } from "./whatIfModel.ts";

let lastWhatIfDockSignature = "";

export function closeWhatIfConfirmPopover(reason: "cancel" | "dismiss" = "dismiss") {
  wb.whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(wb.whatIfConfirmPopoverState, {
    type: reason,
  });
  syncWhatIfConfirmPopoverDom(null);
}

function syncWhatIfConfirmPopoverDom(anchorBtn?: HTMLElement | null) {
  const popEl = document.getElementById("whatif-confirm-popover");
  document
    .querySelectorAll<HTMLElement>("[data-whatif-promote], [data-whatif-discard]")
    .forEach((btn) => {
      const bid = btn.dataset.whatifPromote ?? btn.dataset.whatifDiscard ?? "";
      const kind: WhatIfConfirmActionKind = btn.dataset.whatifPromote ? "promote" : "discard";
      const isMatch =
        wb.whatIfConfirmPopoverState.isOpen &&
        wb.whatIfConfirmPopoverState.action === kind &&
        wb.whatIfConfirmPopoverState.branchId === bid;
      btn.toggleAttribute("data-confirm-active", isMatch);
      btn.setAttribute("aria-expanded", isMatch ? "true" : "false");
    });

  if (!popEl) return;
  if (
    !wb.whatIfConfirmPopoverState.isOpen ||
    !wb.whatIfConfirmPopoverState.action ||
    !wb.whatIfConfirmPopoverState.branchId
  ) {
    popEl.classList.remove("visible");
    popEl.setAttribute("data-confirm-action", "");
    popEl.hidden = true;
    popEl.innerHTML = "";
    return;
  }

  const branchId = wb.whatIfConfirmPopoverState.branchId;
  const actionKind = wb.whatIfConfirmPopoverState.action;
  const details = getResolvedWhatIfDetails();
  const detail = details.find((item) => item.branch_id === branchId);
  if (!detail) {
    wb.whatIfConfirmPopoverState = createInitialWhatIfConfirmPopoverState();
    popEl.classList.remove("visible");
    popEl.setAttribute("data-confirm-action", "");
    popEl.hidden = true;
    popEl.innerHTML = "";
    return;
  }

  const token = getWhatIfBranchVisualToken(branchId);
  const friendlyTitle = formatWhatIfFriendlyName(branchId, detail.title);
  const isPromote = actionKind === "promote";
  const badgeText = isPromote
    ? wb.currentLang === "zh"
      ? "合入主线确认"
      : "PROMOTE TO MAIN"
    : wb.currentLang === "zh"
      ? "放弃分支确认"
      : "DISCARD SANDBOX";
  const titleText = isPromote
    ? wb.currentLang === "zh"
      ? `确认将「${friendlyTitle}」合入主线？`
      : `Merge "${friendlyTitle}" into Mainline?`
    : wb.currentLang === "zh"
      ? `确认放弃推演分支「${friendlyTitle}」？`
      : `Discard branch "${friendlyTitle}"?`;
  const descText = isPromote
    ? wb.currentLang === "zh"
      ? `将把 ${detail.node_count} 个推演节点合入主线文档，后续可在左侧「变更历史」一键撤销并恢复该推演分支。`
      : `Merges ${detail.node_count} counterfactual nodes into mainline Markdown. Undoable anytime from Mutation History.`
    : wb.currentLang === "zh"
      ? `将移除该沙盒推演分支（不修改主线文档），后续可在左侧「变更历史」一键撤销恢复。`
      : `Removes this sandbox branch without touching mainline docs. Undoable anytime from Mutation History.`;
  const cancelLabel = wb.currentLang === "zh" ? "取消" : "Cancel";
  const confirmLabel = isPromote
    ? wb.currentLang === "zh"
      ? "确认合入"
      : "Confirm Merge"
    : wb.currentLang === "zh"
      ? "确认放弃"
      : "Confirm Discard";

  popEl.hidden = false;
  popEl.setAttribute("data-confirm-action", actionKind);
  popEl.setAttribute("data-confirm-branch", branchId);
  popEl.style.setProperty("--wi-pop-accent", isPromote ? "#10B981" : "#F43F5E");
  popEl.style.setProperty("--wi-branch-accent", token.accentHex);
  popEl.innerHTML = `
    <div class="whatif-confirm-top">
      <span class="whatif-confirm-badge ${isPromote ? "promote" : "discard"}">
        <i class="whatif-confirm-dot"></i>
        <span>${escapeHtml(badgeText)}</span>
      </span>
      <span class="whatif-confirm-branch-tag" style="color:${token.textHex};border-color:${token.badgeBorder};background:${token.badgeBg}">
        ${Icons.gitBranch}<span>${escapeHtml(friendlyTitle)}</span>
      </span>
    </div>
    <div class="whatif-confirm-title">${escapeHtml(titleText)}</div>
    <div class="whatif-confirm-desc">${escapeHtml(descText)}</div>
    <div class="whatif-confirm-actions">
      <button type="button" class="whatif-confirm-btn cancel" id="whatif-confirm-cancel-btn">${escapeHtml(cancelLabel)}</button>
      <button type="button" class="whatif-confirm-btn ${isPromote ? "promote" : "discard"}" id="whatif-confirm-submit-btn">
        ${isPromote ? Icons.check : Icons.close}<span>${escapeHtml(confirmLabel)}</span>
      </button>
    </div>
  `;

  const resolvedAnchor =
    anchorBtn ??
    document.querySelector<HTMLElement>(
      isPromote
        ? `[data-whatif-promote="${CSS.escape(branchId)}"]`
        : `[data-whatif-discard="${CSS.escape(branchId)}"]`,
    );
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl && resolvedAnchor) {
    const dockRect = dockEl.getBoundingClientRect();
    const btnRect = resolvedAnchor.getBoundingClientRect();
    if (dockRect.width > 0 && btnRect.width > 0) {
      const centerX = btnRect.left - dockRect.left + btnRect.width * 0.5;
      const clampedX = Math.max(158, Math.min(dockRect.width - 158, centerX));
      popEl.style.left = `${Math.round(clampedX)}px`;
    }
  }
  popEl.classList.add("visible");

  popEl.querySelector<HTMLButtonElement>("#whatif-confirm-cancel-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeWhatIfConfirmPopover("cancel");
  });

  popEl.querySelector<HTMLButtonElement>("#whatif-confirm-submit-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const targetBranch = wb.whatIfConfirmPopoverState.branchId;
    const targetAction = wb.whatIfConfirmPopoverState.action;
    wb.whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(wb.whatIfConfirmPopoverState, {
      type: "confirm",
    });
    syncWhatIfConfirmPopoverDom(null);
    if (!targetBranch || !targetAction) return;
    const branchDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === targetBranch);
    const toastBranchName = formatWhatIfFriendlyName(targetBranch, branchDetail?.title);
    if (targetAction === "promote") {
      wb.hoveredWhatIfBranchId = null;
      wb.showAllWhatIfBranches = false;
      await callIpc("promote_what_if_branch", { branch_id: targetBranch });
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "main",
          pivotNodeId: branchDetail?.pivot_node_id,
        },
      });
      showToast(`${toastBranchName} · ${t("whatif.promotedToast")}`, "PROMOTED");
    } else {
      if (wb.hoveredWhatIfBranchId === targetBranch) wb.hoveredWhatIfBranchId = null;
      await callIpc("discard_what_if_branch", { branch_id: targetBranch });
      if (getResolvedWhatIfDetails().length === 0) {
        wb.showAllWhatIfBranches = false;
      }
      renderWhatIfBottomDock(true);
      if (wb.showAllWhatIfBranches) {
        revealOnCanvas({ kind: "whatIf", focus: { kind: "compare-all" } });
      } else if ((wb.SNAP?.active_branch_id || "main") === "main") {
        revealOnCanvas({
          kind: "whatIf",
          focus: {
            kind: "main",
            pivotNodeId: branchDetail?.pivot_node_id,
          },
        });
      }
      showToast(`${toastBranchName} · ${t("whatif.discardedToast")}`, "DISCARDED");
    }
  });
}

export function renderWhatIfBottomDock(forceRebuild = false) {
  if (!wb.SNAP) return;
  const details = getResolvedWhatIfDetails();
  const activeBranch = wb.SNAP.active_branch_id || "main";
  const isOnWhatIf = activeBranch !== "main" && !wb.showAllWhatIfBranches;
  const activeDetail = details.find((d) => d.branch_id === activeBranch);
  const friendlyActiveName = formatWhatIfFriendlyName(activeBranch, activeDetail?.title);

  const countPill = document.getElementById("whatif-tab-count-pill");
  if (countPill) {
    const nextCountText = String(details.length);
    if (countPill.textContent !== nextCountText) {
      countPill.textContent = nextCountText;
      syncBottomDockTabSlider(false);
    }
  }

  const branchPillEl = document.getElementById("whatif-active-branch-pill");
  const branchTextEl = document.getElementById("whatif-active-branch-text");
  const summaryEl = document.getElementById("whatif-active-summary");
  const metricsEl = document.getElementById("whatif-metrics-strip");

  if (branchPillEl) {
    branchPillEl.classList.toggle("is-whatif", isOnWhatIf || wb.showAllWhatIfBranches);
    if (isOnWhatIf) {
      const activeToken = getWhatIfBranchVisualToken(activeBranch);
      branchPillEl.style.setProperty("--wi-active-accent", activeToken.accentHex);
      branchPillEl.style.setProperty("--wi-active-text", activeToken.textHex);
      branchPillEl.style.setProperty("--wi-active-border", activeToken.badgeBorder);
      branchPillEl.style.setProperty("--wi-active-bg", activeToken.badgeBg);
    } else {
      branchPillEl.style.removeProperty("--wi-active-accent");
      branchPillEl.style.removeProperty("--wi-active-text");
      branchPillEl.style.removeProperty("--wi-active-border");
      branchPillEl.style.removeProperty("--wi-active-bg");
    }
    branchPillEl.title =
      isOnWhatIf || wb.showAllWhatIfBranches
        ? wb.currentLang === "zh"
          ? "点击返回主线"
          : "Click to return to mainline"
        : t("whatif.mainSummary");
  }
  if (branchTextEl) {
    branchTextEl.textContent = isOnWhatIf
      ? `${t("whatif.simulatingPrefix")}${friendlyActiveName}`
      : wb.showAllWhatIfBranches
        ? t("whatif.comparingAllBranch")
        : t("whatif.mainBranch");
  }
  if (summaryEl) {
    const sumText = isOnWhatIf
      ? activeDetail?.hypothesis
        ? `${t("whatif.hypothesisPrefix")}${activeDetail.hypothesis}`
        : `${t("whatif.branchSummaryPrefix")}${friendlyActiveName}`
      : wb.showAllWhatIfBranches
        ? t("whatif.overlayAllSummary")
        : t("whatif.mainSummary");
    summaryEl.textContent = sumText;
    summaryEl.title = sumText;
  }
  if (metricsEl) {
    const branchCountHtml =
      details.length > 0
        ? wb.currentLang === "zh"
          ? `<span class="tl-metric-pill">共 <strong>${details.length}</strong> 个${escapeHtml(t("whatif.branchesLabel"))}</span>`
          : `<span class="tl-metric-pill"><strong>${details.length}</strong> ${escapeHtml(t("whatif.branchesLabel"))}</span>`
        : `<span class="tl-metric-pill">${escapeHtml(t("whatif.noBranches"))}</span>`;
    const modeLabel = wb.showAllWhatIfBranches
      ? t("whatif.modeOverlayAll")
      : isOnWhatIf
        ? t("whatif.modeSandbox")
        : t("whatif.modeMain");
    const activeFiltered = isOnWhatIf
      ? filterAndOverlayCounterfactualScene(
          wb.SNAP.scene.nodes,
          wb.SNAP.scene.edges,
          activeBranch,
          false,
        )
      : null;
    const impactHtml =
      activeFiltered &&
      (activeFiltered.simulatedFalsifiedCount > 0 || activeFiltered.simulatedStaleCount > 0)
        ? `<span class="tl-metric-pill restored-active">${escapeHtml(t("whatif.sandboxImpactFalsified"))} <strong>${activeFiltered.simulatedFalsifiedCount}</strong> · ${escapeHtml(t("whatif.sandboxImpactStale"))} <strong>${activeFiltered.simulatedStaleCount}</strong></span>`
        : "";
    metricsEl.innerHTML = `
      ${branchCountHtml}
      <span class="tl-metric-pill ${isOnWhatIf || wb.showAllWhatIfBranches ? "restored-active" : ""}"><strong>${escapeHtml(modeLabel)}</strong></span>
      ${impactHtml}
    `;
  }

  renderWhatIfSandboxDrawerBar();

  if (wb.activeBottomDockTab === "what-if") {
    document.getElementById("bottom-dock-summary")?.setAttribute("data-has-summary", "true");
  }

  const mainBtn = document.getElementById("whatif-main-branch-btn");
  const showAllBtn = document.getElementById("whatif-show-all-toggle-btn");
  const mainNodeCountEl = document.getElementById("whatif-main-node-count");
  const mainNodesCount = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main").length;
  if (mainBtn) {
    mainBtn.classList.toggle("active", !isOnWhatIf && !wb.showAllWhatIfBranches);
    if (!mainBtn.dataset.hoverBound) {
      mainBtn.dataset.hoverBound = "true";
      mainBtn.addEventListener("mouseenter", () => {
        if (wb.showAllWhatIfBranches || wb.SNAP?.active_branch_id !== "main") {
          wb.hoveredWhatIfBranchId = "main";
          wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
        }
      });
      mainBtn.addEventListener("mouseleave", () => {
        if (wb.hoveredWhatIfBranchId === "main") {
          wb.hoveredWhatIfBranchId = null;
          wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
        }
      });
    }
  }
  if (showAllBtn) {
    showAllBtn.classList.toggle("active", wb.showAllWhatIfBranches);
    showAllBtn.setAttribute("data-show-all", wb.showAllWhatIfBranches ? "true" : "false");
    showAllBtn.setAttribute("aria-pressed", wb.showAllWhatIfBranches ? "true" : "false");
  }
  if (mainNodeCountEl) {
    mainNodeCountEl.textContent = `${mainNodesCount}N`;
  }

  const trackEl = document.getElementById("whatif-branches-track");
  if (!trackEl) return;

  const sig = `${wb.SNAP.active_project_id}|${activeBranch}|${wb.showAllWhatIfBranches}|${wb.currentLang}|${mainNodesCount}|${Boolean(wb.SNAP.read_only_newer_format)}|${details
    .map((d) => `${d.branch_id}:${d.pivot_node_id}:${d.node_count}:${d.title}:${d.hypothesis}:${Boolean(d.baseline_changed)}`)
    .join("||")}`;

  if (!forceRebuild && sig === lastWhatIfDockSignature) {
    return;
  }
  lastWhatIfDockSignature = sig;

  if (details.length === 0) {
    const safeTrialLabel = wb.currentLang === "zh" ? "安全试算" : "SAFE TRIAL";
    trackEl.innerHTML = `
      <div class="whatif-branch-card" data-whatif-open-create="true">
        <div class="whatif-card-top">
          <div class="whatif-card-title-row">
            <span class="whatif-card-dot"></span>
            <span class="whatif-card-name">${escapeHtml(t("whatif.newBranch"))}</span>
          </div>
          <span class="whatif-card-pivot-tag">${escapeHtml(safeTrialLabel)}</span>
        </div>
        <div class="whatif-card-hypo">${escapeHtml(t("modal.whatifHint"))}</div>
      </div>
    `;
    trackEl
      .querySelector<HTMLElement>("[data-whatif-open-create]")
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openCreateWhatIfModal(wb.focusedNodeId ?? undefined);
      });
    syncWhatIfConfirmPopoverDom(null);
    return;
  }

  trackEl.innerHTML = details
    .map((d) => {
      const isActive = !wb.showAllWhatIfBranches && d.branch_id === activeBranch;
      const token = getWhatIfBranchVisualToken(d.branch_id);
      const cleanPivot = `#${d.pivot_node_id.replace(/^#/, "")}`;
      const pivotSummary = formatNodeHumanSummary(cleanPivot, 11);
      const pivotDisplay = pivotSummary.startsWith("#") ? cleanPivot : `「${pivotSummary}」`;
      const friendlyTitle = formatWhatIfFriendlyName(d.branch_id, d.title);
      const pivotMeta =
        wb.currentLang === "zh"
          ? `自 ${pivotDisplay} 分叉 · ${d.node_count} 项`
          : `From ${pivotDisplay} · ${d.node_count}`;
      const pivotTooltip = `${pivotMeta} (${cleanPivot})`;
      const bodyText = d.hypothesis || d.title || friendlyTitle;
      const baselineChanged = Boolean(d.baseline_changed);
      const readOnlyBlocked = Boolean(wb.SNAP?.read_only_newer_format);
      const promoteDisabledAttr =
        baselineChanged || readOnlyBlocked
          ? `disabled title="${escapeHtml(
              readOnlyBlocked
                ? wb.currentLang === "zh"
                  ? "项目格式版本过高，已启用只读保护"
                  : "Project opened in read-only newer-format protection"
                : wb.currentLang === "zh"
                  ? "主线分叉起点节点已移除，无法直接合入主线"
                  : "Mainline pivot node disappeared; promote is disabled",
            )}"`
          : "";
      const baselineBadgeHtml = baselineChanged
        ? `<span class="whatif-card-pivot-tag is-baseline-changed" data-baseline-changed="true">${escapeHtml(
            wb.currentLang === "zh" ? "基线已变" : "Baseline Changed",
          )}</span>`
        : "";
      const cardStyle = `--wi-branch-accent:${token.accentHex};--wi-branch-text:${token.textHex};--wi-branch-bg:${token.badgeBg};--wi-branch-border:${token.badgeBorder};`;
      return `<div class="whatif-branch-card ${isActive ? "active" : ""}" style="${cardStyle}" data-whatif-branch="${escapeHtml(d.branch_id)}" data-whatif-pivot="${escapeHtml(cleanPivot)}" data-baseline-changed="${baselineChanged ? "true" : "false"}">
        <div class="whatif-card-top">
          <div class="whatif-card-title-row">
            <span class="whatif-card-dot" style="background:${token.accentHex}"></span>
            <span class="whatif-card-name" style="color:${token.textHex}" title="${escapeHtml(d.branch_id)}">${escapeHtml(friendlyTitle)}</span>
          </div>
          <span class="whatif-card-pivot-tag" title="${escapeHtml(pivotTooltip)}">${Icons.gitBranch}<span>${escapeHtml(pivotMeta)}</span></span>
          ${baselineBadgeHtml}
        </div>
        <div class="whatif-card-hypo" title="${escapeHtml(bodyText)}">${escapeHtml(bodyText)}</div>
        <div class="whatif-card-footer">
          <button type="button" class="whatif-action-btn step" data-whatif-add-step="${escapeHtml(d.branch_id)}"${readOnlyBlocked ? " disabled" : ""}>
            ${Icons.plus}<span>${escapeHtml(t("whatif.addStepBtn"))}</span>
          </button>
          <button type="button" class="whatif-action-btn promote" data-whatif-promote="${escapeHtml(d.branch_id)}"${promoteDisabledAttr ? ` ${promoteDisabledAttr}` : ""}>
            ${Icons.check}<span>${escapeHtml(t("whatif.promoteBtn"))}</span>
          </button>
          <button type="button" class="whatif-action-btn discard" data-whatif-discard="${escapeHtml(d.branch_id)}"${readOnlyBlocked ? " disabled" : ""}>
            ${Icons.close}<span>${escapeHtml(t("whatif.discardBtn"))}</span>
          </button>
        </div>
      </div>`;
    })
    .join("");

  trackEl.querySelectorAll<HTMLElement>("[data-whatif-add-step]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.whatifAddStep;
      if (!bid) return;
      if (wb.SNAP?.active_branch_id !== bid || wb.showAllWhatIfBranches) {
        wb.showAllWhatIfBranches = false;
        await callIpc("set_active_branch", {
          branch_id: bid,
          compare_with_main: true,
        });
        renderWhatIfBottomDock(true);
      }
      openWhatIfStepModal({ branchId: bid });
    };
  });

  trackEl.querySelectorAll<HTMLElement>("[data-whatif-promote]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.whatifPromote;
      if (!bid) return;
      wb.whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(wb.whatIfConfirmPopoverState, {
        type: "open",
        action: "promote",
        branchId: bid,
      });
      syncWhatIfConfirmPopoverDom(btn);
    };
  });

  trackEl.querySelectorAll<HTMLElement>("[data-whatif-discard]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.whatifDiscard;
      if (!bid) return;
      wb.whatIfConfirmPopoverState = stepWhatIfConfirmPopoverState(wb.whatIfConfirmPopoverState, {
        type: "open",
        action: "discard",
        branchId: bid,
      });
      syncWhatIfConfirmPopoverDom(btn);
    };
  });

  syncWhatIfConfirmPopoverDom(null);

  trackEl.querySelectorAll<HTMLElement>(".whatif-branch-card[data-whatif-branch]").forEach((card) => {
    card.addEventListener("mouseenter", () => {
      const bid = card.dataset.whatifBranch;
      if (bid) {
        wb.hoveredWhatIfBranchId = bid;
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
      }
    });
    card.addEventListener("mouseleave", () => {
      const bid = card.dataset.whatifBranch;
      if (bid && wb.hoveredWhatIfBranchId === bid) {
        wb.hoveredWhatIfBranchId = null;
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.25);
      }
    });
    card.onclick = async (ev) => {
      ev.stopPropagation();
      const bid = card.dataset.whatifBranch;
      const pivotId = card.dataset.whatifPivot;
      if (!bid) return;
      const next = stepWhatIfViewState(
        { activeBranchId: wb.SNAP?.active_branch_id || "main", showAllBranches: wb.showAllWhatIfBranches },
        { type: "select_branch", branchId: bid },
      );
      wb.showAllWhatIfBranches = next.showAllBranches;
      await callIpc("set_active_branch", {
        branch_id: next.activeBranchId,
        compare_with_main: true,
      });
      renderWhatIfBottomDock(true);
      revealOnCanvas(
        {
          kind: "whatIf",
          focus: {
            kind: "branch",
            branchId: next.activeBranchId,
            pivotNodeId: pivotId,
          },
        },
        { motionEnergy: 0.72 },
      );
      const clickedDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === bid);
      showToast(
        `${t("whatif.branchSummaryPrefix")}${formatWhatIfFriendlyName(bid, clickedDetail?.title)}`,
        "WHAT-IF",
      );
    };
  });
}

function renderWhatIfSandboxDrawerBar() {
  const barEl = document.getElementById("doc-whatif-sandbox-bar");
  if (!barEl) return;
  if (!wb.SNAP) {
    barEl.hidden = true;
    return;
  }
  const activeBranch = wb.SNAP.active_branch_id || "main";
  if (activeBranch === "main" || wb.showAllWhatIfBranches) {
    barEl.hidden = true;
    return;
  }

  const token = getWhatIfBranchVisualToken(activeBranch);
  const details = getResolvedWhatIfDetails();
  const detail = details.find((d) => d.branch_id === activeBranch);
  const friendlyName = formatWhatIfFriendlyName(activeBranch, detail?.title);
  const filtered = filterAndOverlayCounterfactualScene(
    wb.SNAP.scene.nodes,
    wb.SNAP.scene.edges,
    activeBranch,
    false,
  );
  const branchSteps = filtered.renderableNodes.filter((n) => n.branch_id === activeBranch);

  barEl.hidden = false;
  barEl.style.setProperty("--wi-sandbox-accent", token.accentHex);
  barEl.style.setProperty("--wi-sandbox-text", token.textHex);
  barEl.style.setProperty("--wi-sandbox-border", token.badgeBorder);

  const impactBadgesHtml = [
    filtered.simulatedFalsifiedCount > 0
      ? `<span class="wi-sb-impact-pill">${escapeHtml(t("whatif.sandboxImpactFalsified"))} ${filtered.simulatedFalsifiedCount}</span>`
      : "",
    filtered.simulatedStaleCount > 0
      ? `<span class="wi-sb-impact-pill is-stale">${escapeHtml(t("whatif.sandboxImpactStale"))} ${filtered.simulatedStaleCount}</span>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const stepsHtml = branchSteps
    .map((step) => {
      const cid = step.node_id.replace(/^#/, "");
      const typeLabel = resolveNodeTypeLabel(step.kind, undefined, wb.currentLang);
      const relInfo = resolveCounterfactualStepRelation(cid, activeBranch, wb.SNAP?.scene.edges ?? []);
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
      return `<div class="wi-sb-step-item" data-wi-focus-node="${escapeHtml(cid)}">
        <div class="wi-sb-step-main">
          <span class="wi-sb-step-tag" title="[${escapeHtml(step.kind)}] #${escapeHtml(cid)}">[${escapeHtml(typeLabel)}] #${escapeHtml(cid)}</span>
          ${relPrefix ? `<span class="wi-sb-step-rel ${isNegative ? "is-negative" : ""}" title="#${escapeHtml(relInfo.targetNodeId ?? "")}">${escapeHtml(relPrefix)}</span>` : ""}
          <span class="wi-sb-step-text" title="${escapeHtml(step.content)}">${escapeHtml(step.content)}</span>
        </div>
        <div class="wi-sb-step-btns">
          <button type="button" class="wi-sb-mini-btn" data-wi-edit-node="${escapeHtml(cid)}">${escapeHtml(t("whatif.stepEditBtn"))}</button>
          ${branchSteps.length > 1 ? `<button type="button" class="wi-sb-mini-btn danger" data-wi-delete-node="${escapeHtml(cid)}">${escapeHtml(t("whatif.stepDeleteBtn"))}</button>` : ""}
        </div>
      </div>`;
    })
    .join("");

  const sbBaselineChanged = Boolean(detail?.baseline_changed);
  const sbReadOnly = Boolean(wb.SNAP?.read_only_newer_format);
  const sbBaselineBadgeHtml = sbBaselineChanged
    ? `<span class="wi-sb-impact-pill is-baseline-changed" data-baseline-changed="true">${escapeHtml(
        wb.currentLang === "zh" ? "基线已变" : "Baseline Changed",
      )}</span>`
    : "";

  barEl.innerHTML = `
    <div class="wi-sb-head">
      <div class="wi-sb-title-row">
        <i class="wi-sb-dot" data-slot="badge-dot"></i>
        <span class="wi-sb-branch-name" title="${escapeHtml(activeBranch)}">${escapeHtml(friendlyName)}</span>
        <span class="wi-sb-safe-pill">${escapeHtml(t("whatif.sandboxBarBadge"))}</span>
        ${sbBaselineBadgeHtml}
        ${impactBadgesHtml}
      </div>
      <div class="wi-sb-actions">
        <button type="button" class="whatif-action-btn step" data-wi-sb-action="add-step"${sbReadOnly ? " disabled" : ""}>
          ${Icons.plus}<span>${escapeHtml(t("whatif.addStepBtn"))}</span>
        </button>
        <button type="button" class="whatif-action-btn promote" data-wi-sb-action="promote"${sbBaselineChanged || sbReadOnly ? " disabled" : ""}>
          ${Icons.check}<span>${escapeHtml(t("whatif.promoteBtn"))}</span>
        </button>
        <button type="button" class="whatif-action-btn" data-wi-sb-action="return-main">
          ${Icons.arrowLeft}<span>${escapeHtml(t("whatif.mainline"))}</span>
        </button>
      </div>
    </div>
    <div class="wi-sb-steps-list">${stepsHtml}</div>
  `;

  barEl.querySelector<HTMLElement>('[data-wi-sb-action="add-step"]')?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openWhatIfStepModal({ branchId: activeBranch });
  });

  barEl.querySelector<HTMLElement>('[data-wi-sb-action="promote"]')?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openActionConfirmModal({
      actionKey: `whatif-promote::${activeBranch}`,
      tone: "valid",
      title: t("confirm.promoteWhatIfTitle"),
      description: t("confirm.promoteWhatIfDesc"),
      targetBadge: `${friendlyName} (${activeBranch})`,
      targetDetail: detail?.case_id ? `cases/${detail.case_id}.md` : "",
      confirmLabel: t("confirm.promoteWhatIfConfirmBtn"),
      onConfirm: async () => {
        await callIpc("promote_what_if_branch", {
          branch_id: activeBranch,
          case_id: detail?.case_id,
        });
        wb.showAllWhatIfBranches = false;
        renderWhatIfBottomDock(true);
        showToast(`${friendlyName} · ${t("whatif.promotedToast")}`, "PROMOTED");
      },
    });
  });

  barEl.querySelector<HTMLElement>('[data-wi-sb-action="return-main"]')?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    wb.showAllWhatIfBranches = false;
    await callIpc("set_active_branch", {
      branch_id: "main",
      compare_with_main: true,
    });
    renderWhatIfBottomDock(true);
    showToast(t("whatif.switchedMainToast"), "MAIN");
  });

  barEl.querySelectorAll<HTMLElement>("[data-wi-focus-node]").forEach((row) => {
    row.addEventListener("click", () => {
      const cid = row.dataset.wiFocusNode;
      if (!cid) return;
      revealOnCanvas({ kind: "node", nodeId: cid, branchId: activeBranch }, { motionEnergy: 0.52 });
      const nextSel = applyCanvasNodeSelection(getCurrentCanvasSelectionState(), cid, false);
      syncCanvasSelectionState(nextSel);
    });
  });

  barEl.querySelectorAll<HTMLElement>("[data-wi-edit-node]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const cid = btn.dataset.wiEditNode;
      if (!cid) return;
      openWhatIfStepModal({ branchId: activeBranch, editNodeId: cid });
    });
  });

  barEl.querySelectorAll<HTMLElement>("[data-wi-delete-node]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const cid = btn.dataset.wiDeleteNode;
      if (!cid) return;
      openActionConfirmModal({
        actionKey: `whatif-delete-node::${activeBranch}::${cid}`,
        tone: "danger",
        title: t("confirm.deleteWhatIfNodeTitle"),
        description: t("confirm.deleteWhatIfNodeDesc"),
        targetBadge: `#${cid} · ${activeBranch}`,
        targetDetail: formatNodeHumanSummary(`#${cid}`, 64),
        confirmLabel: t("confirm.deleteWhatIfNodeConfirmBtn"),
        onConfirm: async () => {
          await callIpc("delete_what_if_node", {
            branch_id: activeBranch,
            node_id: cid,
          });
          renderWhatIfBottomDock(true);
          showToast(`#${cid} · ${t("whatif.stepDeletedToast")}`, "WHAT-IF");
        },
      });
    });
  });
}
