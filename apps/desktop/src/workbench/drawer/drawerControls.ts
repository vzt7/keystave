import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { closeMutationDiffInDrawer } from "./mutationDiff.ts";

export function wireRawYamlToggle(): void {
  const toggleYamlBtn = document.getElementById("toggle-raw-yaml-btn");
  if (toggleYamlBtn) {
    toggleYamlBtn.onclick = () => {
      wb.showRawYamlDrawer = !wb.showRawYamlDrawer;
      toggleYamlBtn.classList.toggle("active", wb.showRawYamlDrawer);
      const yamlPre = document.getElementById("obs-raw-yaml-pre");
      if (yamlPre) {
        yamlPre.style.display = wb.showRawYamlDrawer ? "block" : "none";
      }
    };
  }
}

export function wireMutationDiffControls(): void {
  // Mutation History Diff Panel Actions (`#diff-revert-mutation-btn` & `#diff-close-btn`)
  const diffRevertBtn = document.getElementById(
    "diff-revert-mutation-btn",
  ) as HTMLButtonElement | null;
  const diffCloseBtn = document.getElementById("diff-close-btn") as HTMLButtonElement | null;
  if (diffRevertBtn) {
    diffRevertBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const mutId = wb.activeDiffMutationId;
      closeMutationDiffInDrawer();
      await callIpc("undo_last_mutation", mutId ? { mutation_id: mutId } : {});
      renderWhatIfBottomDock(true);
      showToast(t("diff.revertedToast"), "UNDO");
    };
  }
  if (diffCloseBtn) {
    diffCloseBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeMutationDiffInDrawer();
    };
  }
}
