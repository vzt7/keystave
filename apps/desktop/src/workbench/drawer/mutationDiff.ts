// Mutation diff view in the right drawer.
import { computeMarkdownLineDiff, resolveMutationBeforeAfterMarkdown } from "../../diffAndWhatIf.ts";
import { formatMutationDateTime } from "../../lib/localDate.ts";
import { centerCameraOnNode, centerCameraOnTerritory, focusWhatIfScenarioOnCanvas } from "../canvas/cameraFocus.ts";
import { setSingleCanvasNodeSelection } from "../canvas/selection.ts";
import {
  escapeHtml,
  formatDocHumanTitle,
  formatMutationHumanSummary,
} from "../core/dom.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import { expandRightDrawer } from "./rightDrawer.ts";

export function closeMutationDiffInDrawer() {
  wb.activeDiffMutationId = null;
  const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
  if (docViewEl) {
    docViewEl.setAttribute("data-diff-open", "false");
  }
  document
    .querySelectorAll<HTMLElement>("#sidebar-mutation-list .mutation-card")
    .forEach((card) => card.classList.remove("active-diff"));
}

export async function openMutationDiffInDrawer(mutationId: string) {
  if (!wb.SNAP) return;
  let recentMuts = wb.SNAP.overview.recent_mutations ?? [];
  let mut = recentMuts.find((m) => m.mutation_id === mutationId);
  if (!mut) return;

  if (mut.file_path && mut.file_path !== wb.SNAP.active_file_path) {
    await callIpc("open_markdown_file", { rel_path: mut.file_path });
    recentMuts = wb.SNAP.overview.recent_mutations ?? [];
    mut = recentMuts.find((m) => m.mutation_id === mutationId) ?? mut;
  }

  wb.activeDiffMutationId = mutationId;
  const currentFileMarkdown =
    (mut.file_path ? wb.fileContentByRelPathCache.get(mut.file_path) : undefined) ??
    wb.SNAP.active_file_content ??
    "";
  const { beforeMarkdown, afterMarkdown } = resolveMutationBeforeAfterMarkdown(
    mutationId,
    recentMuts,
    mut.file_path || wb.SNAP.active_file_path,
    currentFileMarkdown,
  );
  const diff = computeMarkdownLineDiff(beforeMarkdown, afterMarkdown);

  const docViewEl = document.querySelector<HTMLElement>(".drawer-view-doc");
  if (docViewEl) {
    docViewEl.setAttribute("data-diff-open", "true");
  }

  const titleEl = document.getElementById("diff-mut-title");
  if (titleEl) {
    titleEl.textContent = formatMutationHumanSummary(mut.summary, wb.currentLang);
    titleEl.title = mut.summary;
  }
  const metaEl = document.getElementById("diff-mut-meta");
  if (metaEl) {
    const docTitle = formatDocHumanTitle(mut.file_path);
    const pathLabel = vaultPathLabel(activeProjectDisplayLabel(wb.SNAP), mut.file_path);
    const fileLabel = docTitle && docTitle !== mut.file_path ? `${docTitle} (${pathLabel})` : pathLabel;
    const formattedTime = formatMutationDateTime(mut.created_at);
    metaEl.textContent = formattedTime
      ? `${fileLabel} · ${mut.source_channel} · ${formattedTime}`
      : `${fileLabel} · ${mut.source_channel}`;
  }
  const statsEl = document.getElementById("diff-mut-stats");
  if (statsEl) {
    statsEl.textContent = `+${diff.addedCount} / -${diff.removedCount}`;
  }

  const bodyEl = document.getElementById("doc-mutation-diff-body");
  if (bodyEl) {
    bodyEl.innerHTML = diff.lines
      .map((ln) => {
        const cls =
          ln.kind === "add"
            ? "diff-line-add"
            : ln.kind === "del"
              ? "diff-line-del"
              : "diff-line-ctx";
        const sign = ln.kind === "add" ? "+" : ln.kind === "del" ? "-" : " ";
        return `<div class="diff-line ${cls}">
          <span class="diff-line-num">${ln.oldLine ?? ""}</span>
          <span class="diff-line-num">${ln.newLine ?? ""}</span>
          <span class="diff-line-sign">${sign}</span>
          <span class="diff-line-text">${escapeHtml(ln.text || " ")}</span>
        </div>`;
      })
      .join("");

    requestAnimationFrame(() => {
      const firstChanged = bodyEl.querySelector<HTMLElement>(".diff-line-add, .diff-line-del");
      if (firstChanged) {
        firstChanged.scrollIntoView({ block: "center" });
      }
    });
  }

  document
    .querySelectorAll<HTMLElement>("#sidebar-mutation-list .mutation-card")
    .forEach((card) => {
      card.classList.toggle("active-diff", card.dataset.mutId === mutationId);
    });

  expandRightDrawer({ view: "doc", exitPreviewToCanvas: wb.activeStageMode === "preview" });

  // Focus the canvas camera on the mutated what-if branch, node, or territory
  const branchMatch = mut.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
  const nodeMatch = mut.summary.match(/#([a-z0-9_-]+)/i);
  if (
    branchMatch &&
    (wb.SNAP?.active_branch_id === branchMatch[1] || wb.showAllWhatIfBranches)
  ) {
    focusWhatIfScenarioOnCanvas({
      kind: "branch",
      branchId: branchMatch[1],
      pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
    });
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.72);
  } else if (nodeMatch) {
    const cleanId = nodeMatch[1].replace(/^#/, "");
    setSingleCanvasNodeSelection(cleanId, false);
    centerCameraOnNode(cleanId);
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.72);
  } else if (mut.case_id) {
    centerCameraOnTerritory(mut.case_id);
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.55);
  }
}
