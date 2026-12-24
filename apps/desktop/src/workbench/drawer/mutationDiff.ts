// Mutation diff controller for `<DocMutationDiffIsland />` in the right drawer.
import { computeMarkdownLineDiff, resolveMutationBeforeAfterMarkdown } from "../../diffAndWhatIf.ts";
import { setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { navigateDocument } from "../core/ipc.ts";
import { requestUndoMutationWithConfirm } from "../core/modals.ts";
import { undoConfirmedMutation } from "../core/undo.ts";
import { matchesScope, projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { setActiveDiffMutationId } from "../sidebar/sidebarStore.ts";
import { drawerStore, setDocMutationDiffView } from "./drawerStore.ts";
import { expandRightDrawer } from "./rightDrawer.ts";

export function closeMutationDiffInDrawer(): void {
  wb.activeDiffMutationId = null;
  setActiveDiffMutationId(null);
  setDocMutationDiffView(null);
  if (typeof document !== "undefined") {
    const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
    if (docViewEl) {
      docViewEl.setAttribute("data-diff-open", "false");
    }
  }
}

export function revertActiveMutationDiff(): void {
  const mutId = wb.activeDiffMutationId;
  const diff = drawerStore.getState().mutationDiff;
  if (!mutId || !diff || diff.mutationId !== mutId) return;
  requestUndoMutationWithConfirm({
    scope: diff.scope,
    mutationId: mutId,
    onConfirm: async (id) => {
      if (!(await undoConfirmedMutation(id))) return;
      if (drawerStore.getState().mutationDiff === diff) closeMutationDiffInDrawer();
      renderWhatIfBottomDock(true);
      showToast(t("diff.revertedToast"), "UNDO");
    },
  });
}

export async function openMutationDiffInDrawer(
  mutationId: string, scope = projectScope(wb.SNAP),
): Promise<void> {
  if (!wb.SNAP || !matchesScope(scope, wb.SNAP)) return;
  const preview = resolvePreview(mutationId);
  if (!preview) return;
  return navigateDocument(preview.mut.file_path || wb.SNAP.active_file_path, "ensure", () => {
    showMutationDiff(mutationId, scope);
  });
}

// Check both before navigation and after it, when a new snapshot may have arrived.
function resolvePreview(mutationId: string) {
  if (!wb.SNAP) return;
  const recentMuts = wb.SNAP.overview.recent_mutations ?? [];
  const mut = recentMuts.find((m) => m.mutation_id === mutationId);
  if (!mut) return;

  const currentFileMarkdown =
    (mut.file_path ? wb.fileContentByRelPathCache.get(mut.file_path) : undefined) ??
    wb.SNAP.active_file_content ??
    "";
  const preview = resolveMutationBeforeAfterMarkdown(
    mutationId,
    recentMuts,
    mut.file_path || wb.SNAP.active_file_path,
    currentFileMarkdown,
  );
  if (preview.unavailable) {
    showToast(t(preview.unavailable === "before" ? "diff.snapshotUnavailable" : "diff.nextUnavailable"), "ERROR");
    return;
  }
  return { mut, beforeMarkdown: preview.beforeMarkdown, afterMarkdown: preview.afterMarkdown };
}

function showMutationDiff(mutationId: string, scope: ReturnType<typeof projectScope>) {
  if (!wb.SNAP) return;
  const preview = resolvePreview(mutationId);
  if (!preview) return;
  const { mut, beforeMarkdown, afterMarkdown } = preview;
  wb.activeDiffMutationId = mutationId;
  setActiveDiffMutationId(mutationId);
  const diff = computeMarkdownLineDiff(beforeMarkdown, afterMarkdown);

  setDocMutationDiffView({
    scope,
    mutationId,
    channel: mut.source_channel || "ui",
    rawSummary: mut.summary,
    filePath: mut.file_path || wb.SNAP.active_file_path || "",
    createdAt: mut.created_at,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
    lines: diff.lines,
  });

  if (typeof document !== "undefined") {
    const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
    if (docViewEl) {
      docViewEl.setAttribute("data-diff-open", "true");
    }
  }

  expandRightDrawer({ view: "doc", exitPreviewToCanvas: wb.activeStageMode === "preview" });

  // Focus the canvas camera on the mutated what-if branch, node, or territory
  const branchMatch = mut.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
  const nodeMatch = mut.summary.match(/#([a-z0-9_-]+)/i);
  if (
    branchMatch &&
    (wb.SNAP?.active_branch_id === branchMatch[1] || wb.showAllWhatIfBranches)
  ) {
    revealOnCanvas(
      {
        kind: "whatIf",
        focus: {
          kind: "branch",
          branchId: branchMatch[1],
          pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
        },
      },
      { motionEnergy: 0.72 },
    );
  } else if (nodeMatch) {
    const cleanId = nodeMatch[1].replace(/^#/, "");
    setSingleCanvasNodeSelection(cleanId, false);
    revealOnCanvas({ kind: "node", nodeId: cleanId }, { motionEnergy: 0.72 });
  } else if (mut.case_id) {
    revealOnCanvas({ kind: "territory", caseId: mut.case_id }, { motionEnergy: 0.55 });
  }
}
