// Selecting a node on the canvas, opening its source location, and multi-step jump return history.
import { Icons } from "../../icons.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  findSnapNode,
  formatDocHumanTitle,
  formatNodeHumanBadge,
} from "../core/dom.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { VaultFileEntry } from "../core/types.ts";
import { closeMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { jumpToEditorLine } from "../editor/editorCore.ts";
import { renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import { updateFloatingNodeInspector } from "../toolbar/toolbarUi.ts";
import { setSingleCanvasNodeSelection } from "./selection.ts";

export function pushJumpReturnPoint(customLabel?: string) {
  const activeNodeId =
    wb.focusedNodeId ??
    (wb.selectedNodeIds.size > 0 ? Array.from(wb.selectedNodeIds)[0] ?? null : null);
  const cleanNodeId = activeNodeId ? cleanNodeIdOf(activeNodeId) : null;
  const snapNode = cleanNodeId ? findSnapNode(cleanNodeId) : undefined;
  const fileRelPath =
    wb.SNAP?.active_file_path || (snapNode ? `cases/${snapNode.case_id}.md` : "");
  const caseId =
    snapNode?.case_id ||
    fileRelPath
      .replace(/^(cases|principles|sources)\//, "")
      .replace(/\.(md|markdown)$/i, "");
  if (!cleanNodeId && !fileRelPath) return;

  const label =
    customLabel?.trim() ||
    (cleanNodeId ? formatNodeHumanBadge(cleanNodeId, 14) : formatDocHumanTitle(fileRelPath));
  const top = wb.jumpReturnStack[wb.jumpReturnStack.length - 1];
  if (top && top.nodeId === cleanNodeId && top.fileRelPath === fileRelPath && top.label === label) {
    top.panX = wb.targetPanX;
    top.panY = wb.targetPanY;
    top.zoom = wb.targetZoom;
    renderJumpReturnBar();
    return;
  }
  wb.jumpReturnStack.push({
    label,
    caseId,
    fileRelPath,
    nodeId: cleanNodeId,
    lineNumber: snapNode?.line_number ?? 1,
    branchId: wb.SNAP?.active_branch_id || "main",
    panX: wb.targetPanX,
    panY: wb.targetPanY,
    zoom: wb.targetZoom,
  });
  if (wb.jumpReturnStack.length > 12) {
    wb.jumpReturnStack.shift();
  }
  renderJumpReturnBar();
}

export async function popJumpReturnPoint() {
  const entry = wb.jumpReturnStack.pop() ?? null;
  renderJumpReturnBar();
  if (!entry) return null;

  wb.targetPanX = entry.panX;
  wb.targetPanY = entry.panY;
  wb.targetZoom = entry.zoom;
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.72);

  if (entry.fileRelPath && wb.SNAP && entry.fileRelPath !== wb.SNAP.active_file_path) {
    await callIpc("open_markdown_file", { rel_path: entry.fileRelPath });
  }
  if (entry.nodeId) {
    setSingleCanvasNodeSelection(entry.nodeId, false);
    jumpToEditorLine(entry.lineNumber, entry.nodeId, false);
  }
  if (typeof document !== "undefined") {
    renderSourceAndProvenanceBar();
    updateFloatingNodeInspector();
  }
  return entry;
}

export function clearJumpReturnStack() {
  wb.jumpReturnStack = [];
  renderJumpReturnBar();
}

export function renderJumpReturnBar() {
  if (typeof document === "undefined") return;
  const wrapEl = document.querySelector<HTMLElement>(".graph-canvas-wrap");
  if (!wrapEl) return;

  let pillEl = document.getElementById("ks-jump-return-pill");
  const top = wb.jumpReturnStack[wb.jumpReturnStack.length - 1];
  if (!top) {
    if (pillEl) {
      pillEl.hidden = true;
      pillEl.classList.remove("visible");
    }
    return;
  }
  if (!pillEl) {
    pillEl = document.createElement("div");
    pillEl.id = "ks-jump-return-pill";
    pillEl.className = "ks-jump-return-pill";
    wrapEl.appendChild(pillEl);
  }
  const backPrefix = wb.currentLang === "zh" ? "返回" : "Back";
  const depthBadge =
    wb.jumpReturnStack.length > 1 ? `<span class="ks-jump-return-depth">${wb.jumpReturnStack.length}</span>` : "";
  const titleHint =
    wb.currentLang === "zh"
      ? `返回上一跳转位置 (Alt + ←)`
      : `Return to previous location (Alt + Left)`;
  pillEl.hidden = false;
  pillEl.classList.add("visible");
  pillEl.innerHTML = `
    <button type="button" class="ks-jump-return-main" id="ks-jump-return-back-btn" title="${escapeHtml(titleHint)}">
      <span class="ks-jump-return-dot" data-slot="badge-dot" aria-hidden="true"></span>
      ${Icons.arrowLeft}
      <span class="ks-jump-return-text">${escapeHtml(backPrefix)} · ${escapeHtml(top.label)}</span>
      ${depthBadge}
    </button>
    <button type="button" class="ks-jump-return-clear" id="ks-jump-return-clear-btn" aria-label="Clear jump history">
      ${Icons.close}
    </button>
  `;
  pillEl.querySelector<HTMLButtonElement>("#ks-jump-return-back-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void popJumpReturnPoint();
  });
  pillEl.querySelector<HTMLButtonElement>("#ks-jump-return-clear-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    clearJumpReturnStack();
  });
}

export async function selectNodeOnCanvas(
  caseId: string,
  fileLineNumber: number,
  nodeId: string,
  expandImmediately = false,
  chainMode = false,
  preserveMultiSelect = false,
) {
  closeMutationDiffInDrawer();
  const cleanId = nodeId.replace(/^#/, "");
  if (preserveMultiSelect) {
    wb.focusedNodeId = cleanId;
    wb.focusedChainMode = wb.pinnedDetailNodeIds.size > 0;
  } else {
    setSingleCanvasNodeSelection(cleanId, chainMode);
  }

  if (wb.SNAP) {
    const targetFile = findVaultFileForCaseId(caseId);
    if (targetFile && targetFile.rel_path !== wb.SNAP.active_file_path) {
      await callIpc("open_markdown_file", { rel_path: targetFile.rel_path });
    }
  }

  if (expandImmediately) {
    expandRightDrawer();
  }
  jumpToEditorLine(fileLineNumber, nodeId, expandImmediately);
  renderSourceAndProvenanceBar();
  updateFloatingNodeInspector();
}

export async function jumpToNodeInProject(caseId: string, fileLineNumber: number, nodeId: string) {
  await selectNodeOnCanvas(caseId, fileLineNumber, nodeId, false);
}

export function findVaultFileForCaseId(caseId: string): VaultFileEntry | undefined {
  if (!wb.SNAP) return undefined;
  return (
    wb.SNAP.vault_files.find((f) => f.id === caseId) ??
    wb.SNAP.vault_files.find((f) => caseId.includes(f.id) || f.id.includes(caseId))
  );
}
