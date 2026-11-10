// Create-what-if and add-step modals.
import {
  filterAndOverlayCounterfactualScene,
  resolveCounterfactualStepRelation,
  resolveWhatIfFormPivot,
  type WhatIfStepRelationKind,
} from "../../diffAndWhatIf.ts";
import { escapeHtml } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { closeActiveCustomSelect, refreshAllCustomSelects, upgradeSelectToCustomSelect } from "../toolbar/customSelect.ts";
import { formatWhatIfFriendlyName, getResolvedWhatIfDetails, getWhatIfBranchVisualToken } from "./whatIfModel.ts";

export function openCreateWhatIfModal(defaultPivotNodeId?: string) {
  const modal = document.getElementById("create-whatif-modal");
  if (!modal || !wb.SNAP) return;
  closeActiveCustomSelect();

  const pivotSelect = document.getElementById("whatif-pivot-select") as HTMLSelectElement | null;
  const slugInput = document.getElementById("whatif-slug-input") as HTMLInputElement | null;
  const previewEl = document.getElementById("whatif-branch-preview");
  const hypoInput = document.getElementById("whatif-hypothesis-input") as HTMLInputElement | null;
  const decInput = document.getElementById("whatif-decision-input") as HTMLInputElement | null;

  const mainNodes = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const targetCleanPivot = resolveWhatIfFormPivot(
    defaultPivotNodeId,
    wb.focusedNodeId,
    mainNodes.map((n) => n.node_id),
  );

  if (pivotSelect) {
    // Without a node to start from, the form asks for one instead of preselecting the first.
    const placeholder =
      mainNodes.length > 0
        ? `<option value="" ${targetCleanPivot ? "" : "selected"}>${escapeHtml(t("whatif.pivotPlaceholder"))}</option>`
        : "";
    pivotSelect.innerHTML =
      placeholder +
      mainNodes
        .map((n) => {
          const cid = n.node_id.replace(/^#/, "");
          const selected = cid === targetCleanPivot ? "selected" : "";
          const shortText = n.content.length > 42 ? `${n.content.slice(0, 42)}…` : n.content;
          return `<option value="#${escapeHtml(cid)}" ${selected}>#${escapeHtml(cid)} · ${escapeHtml(shortText)}</option>`;
        })
        .join("");
    upgradeSelectToCustomSelect(pivotSelect);
    refreshAllCustomSelects();
  }

  const nextIdx = (getResolvedWhatIfDetails().length || 0) + 1;
  const defaultSlug = targetCleanPivot ? `plan-${targetCleanPivot}-${nextIdx}` : `plan-${nextIdx}`;
  if (slugInput) {
    slugInput.value = defaultSlug;
  }
  if (previewEl) {
    previewEl.textContent = `what-if/${defaultSlug}`;
  }
  // The hypothesis and decision are the user's to write; the placeholders show examples.
  if (hypoInput) {
    hypoInput.value = "";
  }
  if (decInput) {
    decInput.value = "";
  }

  modal.classList.add("open");
  requestAnimationFrame(() => {
    hypoInput?.focus();
    hypoInput?.select();
  });
}

export function openWhatIfStepModal(options?: {
  branchId?: string;
  editNodeId?: string;
  defaultTargetNodeId?: string;
  defaultRelation?: WhatIfStepRelationKind;
}) {
  const modal = document.getElementById("whatif-step-modal");
  if (!modal || !wb.SNAP) return;
  closeActiveCustomSelect();

  const details = getResolvedWhatIfDetails();
  const resolvedBranch =
    (options?.branchId && options.branchId !== "main" ? options.branchId : null) ||
    (wb.SNAP.active_branch_id && wb.SNAP.active_branch_id !== "main" ? wb.SNAP.active_branch_id : null) ||
    details[0]?.branch_id;
  if (!resolvedBranch) {
    openCreateWhatIfModal(options?.defaultTargetNodeId);
    return;
  }

  const detail = details.find((d) => d.branch_id === resolvedBranch);
  const token = getWhatIfBranchVisualToken(resolvedBranch);
  const friendlyName = formatWhatIfFriendlyName(resolvedBranch, detail?.title);

  const titleEl = document.getElementById("whatif-step-modal-title");
  const submitLabelEl = document.getElementById("submit-whatif-step-label");
  const branchPillEl = document.getElementById("whatif-step-branch-pill");
  const branchInput = document.getElementById("whatif-step-branch-input") as HTMLInputElement | null;
  const nodeIdInput = document.getElementById("whatif-step-node-id-input") as HTMLInputElement | null;
  const targetSelect = document.getElementById("whatif-step-target-select") as HTMLSelectElement | null;
  const relationSelect = document.getElementById("whatif-step-relation-select") as HTMLSelectElement | null;
  const typeSelect = document.getElementById("whatif-step-type-select") as HTMLSelectElement | null;
  const contentInput = document.getElementById("whatif-step-content-input") as HTMLTextAreaElement | null;

  const filtered = filterAndOverlayCounterfactualScene(
    wb.SNAP.scene.nodes,
    wb.SNAP.scene.edges,
    resolvedBranch,
    false,
  );
  const branchSteps = filtered.renderableNodes.filter((n) => n.branch_id === resolvedBranch);
  const caseMainNodes = filtered.renderableNodes.filter(
    (n) => n.branch_id === "main" && (!detail?.case_id || n.case_id === detail.case_id),
  );
  const mainCandidates =
    caseMainNodes.length > 0
      ? caseMainNodes
      : filtered.renderableNodes.filter((n) => n.branch_id === "main");

  const cleanEditId = (options?.editNodeId ?? "").trim().replace(/^#/, "");
  const editingNode = cleanEditId
    ? branchSteps.find((n) => n.node_id.replace(/^#/, "") === cleanEditId)
    : undefined;

  if (titleEl) {
    titleEl.textContent = editingNode ? t("whatif.stepModalEditTitle") : t("whatif.stepModalTitle");
  }
  if (submitLabelEl) {
    submitLabelEl.textContent = editingNode ? t("whatif.stepSaveEditBtn") : t("whatif.stepSubmitBtn");
  }
  if (branchPillEl) {
    branchPillEl.innerHTML = `<span class="wi-sb-dot" style="background:${token.accentHex}"></span><span>${escapeHtml(friendlyName)}</span><span style="opacity:0.65">(${escapeHtml(resolvedBranch)})</span>`;
  }
  if (branchInput) {
    branchInput.value = resolvedBranch;
  }
  if (nodeIdInput) {
    nodeIdInput.value = editingNode ? cleanEditId : "";
  }

  const existingRel = editingNode
    ? resolveCounterfactualStepRelation(cleanEditId, resolvedBranch, wb.SNAP.scene.edges)
    : null;
  const latestBranchStep = branchSteps[branchSteps.length - 1];
  const preferredTarget = (
    options?.defaultTargetNodeId ||
    existingRel?.targetNodeId ||
    (wb.focusedNodeId && wb.focusedNodeId !== cleanEditId ? wb.focusedNodeId : "") ||
    latestBranchStep?.node_id ||
    detail?.pivot_node_id ||
    mainCandidates[0]?.node_id ||
    ""
  ).replace(/^#/, "");

  if (targetSelect) {
    const stepOpts = branchSteps
      .filter((n) => n.node_id.replace(/^#/, "") !== cleanEditId)
      .map((n) => {
        const cid = n.node_id.replace(/^#/, "");
        const sel = cid === preferredTarget ? "selected" : "";
        const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
        const prefix = wb.currentLang === "zh" ? "[沙盒]" : "[What-If]";
        return `<option value="#${escapeHtml(cid)}" ${sel}>${prefix} #${escapeHtml(cid)} · ${escapeHtml(shortText)}</option>`;
      });
    const mainOpts = mainCandidates.map((n) => {
      const cid = n.node_id.replace(/^#/, "");
      const sel = cid === preferredTarget ? "selected" : "";
      const shortText = n.content.length > 40 ? `${n.content.slice(0, 40)}…` : n.content;
      const prefix = wb.currentLang === "zh" ? "[主线]" : "[Main]";
      return `<option value="#${escapeHtml(cid)}" ${sel}>${prefix} #${escapeHtml(cid)} · ${escapeHtml(shortText)}</option>`;
    });
    targetSelect.innerHTML = [...stepOpts, ...mainOpts].join("");
    upgradeSelectToCustomSelect(targetSelect);
  }

  if (relationSelect) {
    relationSelect.value = options?.defaultRelation ?? existingRel?.relation ?? "causes";
    upgradeSelectToCustomSelect(relationSelect);
  }
  if (typeSelect) {
    typeSelect.value = editingNode?.node_type ?? "outcome";
    upgradeSelectToCustomSelect(typeSelect);
  }
  refreshAllCustomSelects();

  if (contentInput) {
    contentInput.value = editingNode
      ? editingNode.content
      : wb.currentLang === "zh"
        ? `基于 #${preferredTarget} 的后续推演：评估替代路径的收益与风险边界`
        : `Downstream counterfactual step from #${preferredTarget}`;
  }

  modal.classList.add("open");
  requestAnimationFrame(() => {
    contentInput?.focus();
    contentInput?.select();
  });
}
