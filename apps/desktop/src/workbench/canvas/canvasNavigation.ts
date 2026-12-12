// Selecting a node on the canvas, opening its source location, and multi-step jump return history.
import { Icons } from "../../icons.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import {
  cleanNodeIdOf,
  findSnapNode,
  formatDocHumanTitle,
  formatNodeHumanSummary,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { VaultFileEntry } from "../core/types.ts";
import { closeMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { jumpToEditorLine } from "../editor/editorCore.ts";
import { renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import { syncNodeDetailSelection } from "./detailCard/nodeDetailStore.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { setSingleCanvasNodeSelection } from "./selection.ts";

const LEGACY_JUMP_BADGE_RE = /^「(.+)」\s*(?:·\s*#[A-Za-z0-9._:-]+|\(#[A-Za-z0-9._:-]+\))$/;

interface JumpReturnPillRefs {
  backBtn: HTMLButtonElement;
  depthSpan: HTMLSpanElement;
  textSpan: HTMLSpanElement;
  clearBtn: HTMLButtonElement;
}

const pillRefsByElement = new WeakMap<HTMLElement, JumpReturnPillRefs>();

export function formatJumpReturnDisplayLabel(rawLabel: string): string {
  const trimmed = (rawLabel ?? "").trim();
  if (!trimmed) return "";
  const match = trimmed.match(LEGACY_JUMP_BADGE_RE);
  return match ? match[1].trim() : trimmed;
}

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
    (cleanNodeId ? formatNodeHumanSummary(cleanNodeId, 16) : formatDocHumanTitle(fileRelPath));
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
  if (wb.activeCanvasViewId === "builtin") {
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.72);
    wakeCanvasFrameLoop();
  }

  if (entry.fileRelPath && wb.SNAP && entry.fileRelPath !== wb.SNAP.active_file_path) {
    await callIpc("open_markdown_file", { rel_path: entry.fileRelPath });
  }
  if (entry.nodeId) {
    setSingleCanvasNodeSelection(entry.nodeId, false);
    jumpToEditorLine(entry.lineNumber, entry.nodeId, false);
  }
  if (wb.activeCanvasViewId !== "builtin") {
    if (entry.nodeId) {
      revealOnCanvas({ kind: "node", nodeId: entry.nodeId, branchId: entry.branchId });
    } else if (entry.caseId) {
      revealOnCanvas({ kind: "territory", caseId: entry.caseId });
    }
  }
  hooks.syncCanvasViewState();
  if (typeof document !== "undefined") {
    renderSourceAndProvenanceBar();
  }
  return entry;
}

export function clearJumpReturnStack() {
  wb.jumpReturnStack = [];
  renderJumpReturnBar();
}

function getOrCreateJumpReturnPillRefs(pillEl: HTMLElement): JumpReturnPillRefs | null {
  const cached = pillRefsByElement.get(pillEl);
  if (cached) return cached;
  const backBtn = pillEl.querySelector<HTMLButtonElement>("#ks-jump-return-back-btn");
  const depthSpan = pillEl.querySelector<HTMLSpanElement>(".ks-jump-return-depth");
  const textSpan = pillEl.querySelector<HTMLSpanElement>(".ks-jump-return-text");
  const clearBtn = pillEl.querySelector<HTMLButtonElement>("#ks-jump-return-clear-btn");
  if (!backBtn || !depthSpan || !textSpan || !clearBtn) return null;
  const refs = { backBtn, depthSpan, textSpan, clearBtn };
  pillRefsByElement.set(pillEl, refs);
  return refs;
}

export function renderJumpReturnBar() {
  if (typeof document === "undefined") return;
  const hostEl =
    document.getElementById("ks-graph-pane") ??
    document.querySelector<HTMLElement>(".graph-canvas-wrap");
  if (!hostEl) return;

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

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.id = "ks-jump-return-back-btn";
    backBtn.className = "ks-jump-return-main";

    const iconSpan = document.createElement("span");
    iconSpan.className = "ks-jump-return-icon";
    iconSpan.setAttribute("aria-hidden", "true");
    iconSpan.innerHTML = Icons.arrowLeft;

    const depthSpan = document.createElement("span");
    depthSpan.className = "ks-jump-return-depth";

    const textSpan = document.createElement("span");
    textSpan.className = "ks-jump-return-text";

    backBtn.append(iconSpan, depthSpan, textSpan);

    const sepSpan = document.createElement("span");
    sepSpan.className = "ks-jump-return-sep";
    sepSpan.setAttribute("aria-hidden", "true");

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.id = "ks-jump-return-clear-btn";
    clearBtn.className = "ks-jump-return-clear";
    clearBtn.innerHTML = Icons.close;

    backBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void popJumpReturnPoint();
    });
    clearBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      clearJumpReturnStack();
    });

    pillEl.append(backBtn, sepSpan, clearBtn);
    pillRefsByElement.set(pillEl, { backBtn, depthSpan, textSpan, clearBtn });
  }
  if (pillEl.parentElement !== hostEl) {
    hostEl.appendChild(pillEl);
  }

  const displayLabel = formatJumpReturnDisplayLabel(top.label);
  const fullTarget =
    (top.nodeId ? formatNodeHumanSummary(top.nodeId, 42) : formatDocHumanTitle(top.fileRelPath)) ||
    displayLabel;
  const backTitle = tf("canvas.jumpBackTip", { target: fullTarget || displayLabel });
  const clearTitle = t("canvas.jumpClearTip");

  pillEl.hidden = false;
  pillEl.classList.add("visible");
  const refs = getOrCreateJumpReturnPillRefs(pillEl);
  if (refs) {
    refs.textSpan.textContent = displayLabel;
    refs.depthSpan.hidden = wb.jumpReturnStack.length <= 1;
    refs.depthSpan.textContent =
      wb.jumpReturnStack.length > 1 ? String(wb.jumpReturnStack.length) : "";
    refs.backBtn.title = backTitle;
    refs.backBtn.setAttribute("aria-label", backTitle);
    refs.clearBtn.title = clearTitle;
    refs.clearBtn.setAttribute("aria-label", clearTitle);
  }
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
    syncNodeDetailSelection({
      selectedNodeIds: Array.from(wb.selectedNodeIds),
      focusedNodeId: wb.focusedNodeId,
    });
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
