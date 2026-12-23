// Jump history and source breadcrumbs are captured before the next host
// reply. Re-resolve their owners both before dispatch and after the await.
import { shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import { isLocalBranchStep, nodeDocumentPath } from "../core/canvasScope.ts";
import { navigateDocument } from "../core/ipc.ts";
import { branchGeneration } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { nodeSelectionKey } from "./nodeIdentity.ts";
import { findSelectedCanvasNode } from "./selection.ts";

type ReturnTarget = {
  caseId: string;
  nodeId: string | null;
  branchId?: string;
  branchGeneration?: string;
};

function returnNode(target: ReturnTarget, path: string) {
  if (!target.nodeId) return;
  const branch = target.branchId ?? "main";
  const node = findSelectedCanvasNode(nodeSelectionKey(target.nodeId, branch));
  if (!node || node.case_id !== target.caseId) return;
  if (isLocalBranchStep(node)) {
    if (!shouldShowNodeInBranchView(branch, wb.SNAP?.active_branch_id, wb.showAllWhatIfBranches) ||
        branchGeneration(wb.SNAP, branch) !== target.branchGeneration) return;
  } else if (!path || nodeDocumentPath(node) !== path) {
    return;
  }
  return node;
}

export async function navigateToReturnTarget<T>(
  target: ReturnTarget,
  path: string,
  mode: "canvas" | "reload",
  restore: (node?: NodeSpatialLayout) => T,
  onInvalid?: () => void,
) {
  const node = returnNode(target, path);
  // Older, unqualified breadcrumbs can still open the recorded file. They
  // never authorize a line jump when the node cannot be resolved.
  if ((target.nodeId && target.branchId && !node) ||
      (!target.nodeId && !wb.SNAP?.vault_files?.some((file) => file.rel_path === path))) {
    onInvalid?.();
    return;
  }
  if (node && isLocalBranchStep(node)) {
    // A branch step is a canvas-only destination. Cancel older line jumps
    // without opening its parent case or passing a private path to the host.
    void navigateDocument("", mode);
    return restore(node);
  }
  return navigateDocument(path, mode, () => {
    const current = returnNode(target, path);
    if (target.nodeId && !current) {
      onInvalid?.();
      return;
    }
    return restore(current);
  });
}
