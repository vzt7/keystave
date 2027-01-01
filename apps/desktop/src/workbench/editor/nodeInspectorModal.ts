// Pure `.ts` trigger bridge for `<NodeInspectorDialog />` (`workbench/ui/NodeInspectorDialog.tsx`).
// Keeps legacy callers decoupled from `.tsx` while validating snapshot read-only / case guards.
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { hooks, type OpenNodeInspectorOptions } from "../core/hooks.ts";
import { projectReadOnlyMessage, t } from "../core/i18n.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { branchScope } from "../core/projectScope.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wb } from "../core/state.ts";

const cleanId = (raw: string | null | undefined) => (raw ?? "").trim().replace(/^#/, "");

/** An inherited baseline is a reference candidate, never an editable branch step. */
export function inspectorNode(snapshot: RuntimeSnapshot, branch: string, id: string) {
  return snapshot.scene.nodes.find(n => cleanId(n.node_id) === id &&
    (n.branch_id || "main") === branch && (branch === "main" || n.is_branch_step !== false));
}

export function openNodeInspectorModal(opts: OpenNodeInspectorOptions): void {
  if (!wb.SNAP) return;
  if (wb.SNAP.read_only_newer_format) {
    showToast(projectReadOnlyMessage(wb.SNAP), "READ-ONLY");
    return;
  }

  const branchId = (opts.branchId ?? wb.SNAP.active_branch_id ?? "main").trim() || "main";
  const targetCleanId = cleanId(opts.nodeId);
  const existingNode =
    opts.mode === "edit" && targetCleanId
      ? inspectorNode(wb.SNAP, branchId, targetCleanId)
      : undefined;

  const activeFileCaseId = wb.SNAP.active_file_path.startsWith("cases/")
    ? wb.SNAP.active_file_path.replace(/^cases\//, "").replace(/\.md$/, "")
    : "";
  const firstCaseId =
    wb.SNAP.vault_files.find((f) => f.rel_path.startsWith("cases/"))?.id ?? "";
  const caseId =
    opts.caseId?.trim() || existingNode?.case_id || activeFileCaseId || firstCaseId;
  if (!caseId) {
    showToast(t("inspector.noCaseToast"), "WARN");
    return;
  }

  const scope = branchScope(wb.SNAP, branchId);
  closeAllKsModals();
  if (typeof document !== "undefined") {
    hooks.closeHostPopups();
  }
  dialogStore.getState().openNodeInspector(scope, {
    mode: opts.mode,
    nodeId: targetCleanId,
    caseId,
    branchId,
    defaultKind: opts.defaultKind,
    defaultMaturity: opts.defaultMaturity,
  });
}
