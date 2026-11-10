import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { requestUndoMutationWithConfirm } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { closeMutationDiffInDrawer } from "./mutationDiff.ts";

export function wireMutationDiffControls(): void {
  // Mutation History Diff Panel Actions (`#diff-revert-mutation-btn` & `#diff-close-btn`)
  const diffRevertBtn = document.getElementById(
    "diff-revert-mutation-btn",
  ) as HTMLButtonElement | null;
  const diffCloseBtn = document.getElementById("diff-close-btn") as HTMLButtonElement | null;
  if (diffRevertBtn) {
    diffRevertBtn.onclick = (ev) => {
      ev.stopPropagation();
      const mutId = wb.activeDiffMutationId;
      requestUndoMutationWithConfirm({
        mutationId: mutId,
        onConfirm: async () => {
          closeMutationDiffInDrawer();
          await callIpc("undo_last_mutation", mutId ? { mutation_id: mutId } : {});
          renderWhatIfBottomDock(true);
          showToast(t("diff.revertedToast"), "UNDO");
        },
      });
    };
  }
  if (diffCloseBtn) {
    diffCloseBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeMutationDiffInDrawer();
    };
  }
}
