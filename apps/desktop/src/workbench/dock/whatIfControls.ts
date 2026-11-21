import { stepWhatIfViewState, type WhatIfStepRelationKind } from "../../diffAndWhatIf.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { closeActiveCustomSelect } from "../toolbar/customSelect.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "./bottomDock.ts";
import { renderWhatIfBottomDock } from "./whatIfDock.ts";
import { openCreateWhatIfModal } from "./whatIfModals.ts";
import { getResolvedWhatIfDetails } from "./whatIfModel.ts";

export function wireWhatIfDockControls(): void {
  // Bottom Dock What-If Parallel Sandbox Controls & Create What-If Modal
  const whatifMainBtn = document.getElementById(
    "whatif-main-branch-btn",
  ) as HTMLButtonElement | null;
  const whatifShowAllBtn = document.getElementById(
    "whatif-show-all-toggle-btn",
  ) as HTMLButtonElement | null;
  const whatifActivePill = document.getElementById(
    "whatif-active-branch-pill",
  ) as HTMLButtonElement | null;
  const whatifNewBranchBtn = document.getElementById(
    "whatif-new-branch-btn",
  ) as HTMLButtonElement | null;

  if (whatifMainBtn) {
    whatifMainBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = wb.SNAP?.active_branch_id || "main";
      const wasShowAll = wb.showAllWhatIfBranches;
      const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
        { type: "switch_main" },
      );
      wb.showAllWhatIfBranches = next.showAllBranches;
      await callIpc("set_active_branch", {
        branch_id: next.activeBranchId,
        compare_with_main: true,
      });
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "main",
          pivotNodeId: prevDetail?.pivot_node_id,
          fromCompareAll: wasShowAll,
        },
      });
      showToast(t("whatif.switchedMainToast"), "MAIN");
    };
  }
  if (whatifShowAllBtn) {
    whatifShowAllBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = wb.SNAP?.active_branch_id || "main";
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
        { type: "toggle_show_all" },
      );
      wb.showAllWhatIfBranches = next.showAllBranches;
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.55);
      if (wb.SNAP?.scene?.nodes) {
        for (const n of wb.SNAP.scene.nodes) {
          if (n.branch_id !== "main") {
            const cleanId = n.node_id.replace(/^#/, "");
            const key = `${cleanId}::${n.branch_id}`;
            const cur = wb.nodeTemporalStateMap.get(key);
            if (cur) {
              cur.pulse = 0.9;
            }
          }
        }
      }
      if (prevBranch !== next.activeBranchId) {
        await callIpc("set_active_branch", {
          branch_id: next.activeBranchId,
          compare_with_main: true,
        });
      }
      renderWhatIfBottomDock(true);
      if (wb.showAllWhatIfBranches) {
        revealOnCanvas({ kind: "whatIf", focus: { kind: "compare-all" } });
      } else if (next.activeBranchId !== "main") {
        revealOnCanvas({ kind: "whatIf", focus: { kind: "branch", branchId: next.activeBranchId } });
      } else {
        revealOnCanvas({ kind: "whatIf", focus: { kind: "main", fromCompareAll: true } });
      }
      showToast(
        wb.showAllWhatIfBranches ? t("whatif.showAllOnToast") : t("whatif.showAllOffToast"),
        "WHAT-IF",
      );
    };
  }
  if (whatifActivePill) {
    whatifActivePill.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = wb.SNAP?.active_branch_id || "main";
      const wasShowAll = wb.showAllWhatIfBranches;
      const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
        { type: "click_status_pill" },
      );
      if (!next.changed) return;
      wb.showAllWhatIfBranches = next.showAllBranches;
      if (prevBranch !== next.activeBranchId) {
        await callIpc("set_active_branch", {
          branch_id: next.activeBranchId,
          compare_with_main: true,
        });
      }
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "main",
          pivotNodeId: prevDetail?.pivot_node_id,
          fromCompareAll: wasShowAll,
        },
      });
      showToast(t("whatif.switchedMainToast"), "MAIN");
    };
  }
  if (whatifNewBranchBtn) {
    whatifNewBranchBtn.onclick = (ev) => {
      ev.stopPropagation();
      openCreateWhatIfModal();
    };
  }
}

export function wireCreateWhatIfModal(): void {
  const createWhatIfModal = document.getElementById("create-whatif-modal");
  const createWhatIfForm = document.getElementById(
    "create-whatif-form",
  ) as HTMLFormElement | null;
  const whatifSlugInput = document.getElementById(
    "whatif-slug-input",
  ) as HTMLInputElement | null;
  const whatifPivotSelect = document.getElementById(
    "whatif-pivot-select",
  ) as HTMLSelectElement | null;
  const whatifHypothesisInput = document.getElementById(
    "whatif-hypothesis-input",
  ) as HTMLTextAreaElement | null;
  const whatifDecisionInput = document.getElementById(
    "whatif-decision-input",
  ) as HTMLInputElement | null;
  const whatifBranchPreview = document.getElementById("whatif-branch-preview");

  whatifSlugInput?.addEventListener("input", () => {
    const cleaned = whatifSlugInput.value
      .trim()
      .toLowerCase()
      .replace(/^what-if\//i, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (whatifBranchPreview) {
      whatifBranchPreview.textContent = `what-if/${cleaned || "counterfactual-1"}`;
    }
  });

  document.getElementById("close-whatif-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createWhatIfModal?.classList.remove("open");
  });
  document.getElementById("cancel-whatif-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createWhatIfModal?.classList.remove("open");
  });

  if (createWhatIfForm && createWhatIfModal) {
    createWhatIfForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const rawSlug = whatifSlugInput?.value.trim() || "counterfactual-1";
      const slug =
        rawSlug
          .toLowerCase()
          .replace(/^what-if\//i, "")
          .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "counterfactual-1";
      // The pivot is what the form shows; with mainline nodes to choose from, an empty one is asked for.
      const pivotNodeId = whatifPivotSelect?.value.trim() ?? "";
      const hasPivotChoices = Array.from(whatifPivotSelect?.options ?? []).some((o) => o.value !== "");
      if (!pivotNodeId && hasPivotChoices) {
        showToast(t("whatif.pivotRequired"), "WHAT-IF");
        return;
      }
      const hypothesis =
        whatifHypothesisInput?.value.trim() ||
        (wb.currentLang === "zh"
          ? pivotNodeId
            ? `围绕 [${pivotNodeId}] 的平行推演假设`
            : "平行推演假设"
          : pivotNodeId
            ? `What-If hypothesis anchored on [${pivotNodeId}]`
            : "What-If hypothesis");
      const decisionContent = whatifDecisionInput?.value.trim() || t("whatif.decisionFallback");

      createWhatIfModal.classList.remove("open");
      wb.showAllWhatIfBranches = false;
      const createdBranchId = `what-if/${slug}`;
      await callIpc("create_what_if_branch", {
        branch_slug: slug,
        ...(pivotNodeId ? { pivot_node_id: pivotNodeId } : {}),
        title: slug,
        hypothesis,
        decision_content: decisionContent,
      });
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "branch",
          branchId: createdBranchId,
          pivotNodeId,
        },
      });
      showToast(`${t("whatif.createdToast")}: ${createdBranchId}`, "WHAT-IF");
    };
  }
}

export function wireWhatIfStepModal(): void {
  // Counterfactual Sandbox Step Append / Edit Modal (`#whatif-step-modal`)
  const whatifStepModal = document.getElementById("whatif-step-modal");
  const whatifStepForm = document.getElementById("whatif-step-form") as HTMLFormElement | null;
  document.getElementById("close-whatif-step-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    whatifStepModal?.classList.remove("open");
  });
  document.getElementById("cancel-whatif-step-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    whatifStepModal?.classList.remove("open");
  });

  if (whatifStepForm && whatifStepModal) {
    whatifStepForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const branchInput = document.getElementById(
        "whatif-step-branch-input",
      ) as HTMLInputElement | null;
      const nodeIdInput = document.getElementById(
        "whatif-step-node-id-input",
      ) as HTMLInputElement | null;
      const targetSelect = document.getElementById(
        "whatif-step-target-select",
      ) as HTMLSelectElement | null;
      const relationSelect = document.getElementById(
        "whatif-step-relation-select",
      ) as HTMLSelectElement | null;
      const typeSelect = document.getElementById(
        "whatif-step-type-select",
      ) as HTMLSelectElement | null;
      const contentInput = document.getElementById(
        "whatif-step-content-input",
      ) as HTMLTextAreaElement | null;

      const branchId = (
        branchInput?.value.trim() ||
        (wb.SNAP?.active_branch_id !== "main" ? wb.SNAP?.active_branch_id : "") ||
        ""
      ).trim();
      if (!branchId || branchId === "main") {
        whatifStepModal.classList.remove("open");
        return;
      }

      const editNodeId = nodeIdInput?.value.trim().replace(/^#/, "") || "";
      const detail = getResolvedWhatIfDetails().find((d) => d.branch_id === branchId);
      // The target the form shows, else the branch's own pivot; else the step links to nothing.
      const targetNodeId = targetSelect?.value.trim() || detail?.pivot_node_id || "";
      const relation = (relationSelect?.value.trim() || "causes") as WhatIfStepRelationKind;
      const nodeType = typeSelect?.value.trim() || "outcome";
      const content =
        contentInput?.value.trim() ||
        (targetNodeId
          ? wb.currentLang === "zh"
            ? `基于 ${targetNodeId} 的后续推演节点`
            : `Counterfactual step derived from ${targetNodeId}`
          : t("whatif.stepFallback"));

      whatifStepModal.classList.remove("open");
      await callIpc("upsert_what_if_node", {
        branch_id: branchId,
        case_id: detail?.case_id || undefined,
        node_id: editNodeId || undefined,
        node_type: nodeType,
        content,
        target_node_id: targetNodeId,
        relation,
      });
      renderWhatIfBottomDock(true);
      revealOnCanvas({
        kind: "whatIf",
        focus: {
          kind: "branch",
          branchId,
          pivotNodeId: targetNodeId,
        },
      });
      showToast(
        editNodeId ? t("whatif.stepUpdatedToast") : t("whatif.stepAddedToast"),
        "WHAT-IF",
      );
    };
  }
}
