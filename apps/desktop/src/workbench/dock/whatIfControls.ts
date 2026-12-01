import { stepWhatIfViewState } from "../../diffAndWhatIf.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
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
