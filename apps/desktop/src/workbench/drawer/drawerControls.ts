// Fallback wiring for standalone mutation diff buttons when mounted outside `<DocMutationDiffIsland />`.
import { isReactOwned } from "../core/islands.ts";
import { closeMutationDiffInDrawer, revertActiveMutationDiff } from "./mutationDiff.ts";

export function wireMutationDiffControls(): void {
  const diffRevertBtn = document.getElementById(
    "diff-revert-mutation-btn",
  ) as HTMLButtonElement | null;
  const diffCloseBtn = document.getElementById("diff-close-btn") as HTMLButtonElement | null;
  if (diffRevertBtn && !isReactOwned(diffRevertBtn)) {
    diffRevertBtn.onclick = (ev) => {
      ev.stopPropagation();
      revertActiveMutationDiff();
    };
  }
  if (diffCloseBtn && !isReactOwned(diffCloseBtn)) {
    diffCloseBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeMutationDiffInDrawer();
    };
  }
}
