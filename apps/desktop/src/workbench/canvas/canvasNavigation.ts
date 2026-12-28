// Selecting a node on the canvas, opening its source location, and multi-step jump return history.
import { Icons } from "../../icons.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { evaluateCurrentCanvasDocScope, findNodeDocument, isLocalBranchStep, nodeDocumentPath } from "../core/canvasScope.ts";
import {
  cleanNodeIdOf,
  formatDocHumanTitle,
  formatNodeHumanSummary,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { navigateDocument } from "../core/ipc.ts";
import { branchGeneration } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { closeMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { jumpToEditorLine, syncCanvasEditorLine } from "../editor/editorCore.ts";
import { renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import { selectionBranchId, nodeSelectionKey } from "./nodeIdentity.ts";
import { cancelPendingLayoutFit } from "./layoutFit.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { restoreCanvasScopeMode } from "./scopeSync.ts";
import { navigateToReturnTarget } from "./returnTarget.ts";
import { canvasKeyForDocumentId, findSelectedCanvasNode, setSingleCanvasNodeSelection } from "./selection.ts";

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

function activeJumpViewId(): string {
  return wb.activeCanvasViewId || "builtin";
}

function entryOriginViewId(entry: { originViewId?: string }): string {
  return entry.originViewId || "builtin";
}

export function hasJumpReturnForActiveView(): boolean {
  const activeViewId = activeJumpViewId();
  return wb.jumpReturnStack.some((entry) => entryOriginViewId(entry) === activeViewId);
}

export function pushJumpReturnPoint(customLabel?: string) {
  const activeKey = wb.focusedNodeKey ?? wb.selectedNodeIds.values().next().value;
  const snapNode = activeKey ? findSelectedCanvasNode(activeKey) : undefined;
  const cleanNodeId = snapNode ? cleanNodeIdOf(snapNode.node_id) : null;
  const branchId = activeKey ? selectionBranchId(activeKey) : wb.SNAP?.active_branch_id || "main";
  const generation = branchGeneration(wb.SNAP, branchId);
  const fileRelPath = snapNode ? nodeDocumentPath(snapNode) : wb.SNAP?.active_file_path || "";
  const caseId =
    snapNode?.case_id ||
    wb.SNAP?.vault_files?.find((file) => file.rel_path === fileRelPath)?.id ||
    fileRelPath
      .replace(/^(cases|principles|sources)\//, "")
      .replace(/\.(md|markdown)$/i, "");
  if (!cleanNodeId && !fileRelPath) return;

  const originViewId = activeJumpViewId();
  const label =
    customLabel?.trim() ||
    (cleanNodeId ? formatNodeHumanSummary(cleanNodeId, 16, branchId) : formatDocHumanTitle(fileRelPath));
  let topForView: (typeof wb.jumpReturnStack)[number] | undefined;
  for (let i = wb.jumpReturnStack.length - 1; i >= 0; i--) {
    if (entryOriginViewId(wb.jumpReturnStack[i]!) === originViewId) {
      topForView = wb.jumpReturnStack[i];
      break;
    }
  }
  if (
    topForView &&
    topForView.nodeId === cleanNodeId &&
    topForView.branchId === branchId &&
    topForView.branchGeneration === generation &&
    topForView.fileRelPath === fileRelPath &&
    topForView.label === label
  ) {
    topForView.lineNumber = snapNode?.line_number ?? 1;
    topForView.panX = wb.targetPanX;
    topForView.panY = wb.targetPanY;
    topForView.zoom = wb.targetZoom;
    topForView.canvasScope = wb.canvasScope;
    renderJumpReturnBar();
    return;
  }
  wb.jumpReturnStack.push({
    label,
    caseId,
    fileRelPath,
    nodeId: cleanNodeId,
    lineNumber: snapNode?.line_number ?? 1,
    branchId,
    branchGeneration: generation,
    originViewId,
    canvasScope: wb.canvasScope,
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
  const activeViewId = activeJumpViewId();
  let matchIdx = -1;
  for (let i = wb.jumpReturnStack.length - 1; i >= 0; i--) {
    if (entryOriginViewId(wb.jumpReturnStack[i]!) === activeViewId) {
      matchIdx = i;
      break;
    }
  }
  const entry = matchIdx >= 0 ? (wb.jumpReturnStack.splice(matchIdx, 1)[0] ?? null) : null;
  renderJumpReturnBar();
  if (!entry) return null;
  cancelPendingLayoutFit();

  return (await navigateToReturnTarget(entry, entry.fileRelPath, "canvas", (node) => {
    if (activeViewId !== activeJumpViewId()) return null;
    if (wb.activeCanvasViewId === "builtin") {
      wb.zoomPivotAroundCursor = false;
      wb.targetPanX = entry.panX;
      wb.targetPanY = entry.panY;
      wb.targetZoom = entry.zoom;
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.72);
      wakeCanvasFrameLoop();
    }
    if (entry.canvasScope) {
      const outsideFile = node && isLocalBranchStep(node) && entry.canvasScope === "file" &&
        !evaluateCurrentCanvasDocScope(node.case_id, undefined, wb.SNAP, "file", node.tier).isSelectable;
      restoreCanvasScopeMode(outsideFile ? "project" : entry.canvasScope);
    }
    if (node) {
      setSingleCanvasNodeSelection(node.node_id, false, node.branch_id);
      if (!isLocalBranchStep(node)) jumpToEditorLine(node.line_number, node.node_id, false);
    }
    if (wb.activeCanvasViewId !== "builtin") {
      if (entry.nodeId) {
        revealOnCanvas({ kind: "node", nodeId: entry.nodeId, branchId: entry.branchId });
      } else if (entry.caseId) {
        revealOnCanvas({ kind: "territory", caseId: entry.caseId, relPath: entry.fileRelPath, widenScope: false });
      }
    }
    hooks.syncCanvasViewState();
    if (typeof document !== "undefined") {
      renderSourceAndProvenanceBar();
    }
    return entry;
  })) ?? null;
}

export function clearJumpReturnStack(options?: { activeViewOnly?: boolean }) {
  if (options?.activeViewOnly) {
    const activeViewId = activeJumpViewId();
    wb.jumpReturnStack = wb.jumpReturnStack.filter(
      (entry) => entryOriginViewId(entry) !== activeViewId,
    );
  } else {
    wb.jumpReturnStack = [];
  }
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
  const activeViewId = activeJumpViewId();
  const contextHost =
    activeViewId !== "builtin" ? document.getElementById("pane-tab-context") : null;
  const hostEl =
    contextHost ??
    document.getElementById("ks-graph-pane") ??
    document.querySelector<HTMLElement>(".graph-canvas-wrap");
  if (!hostEl) return;

  let pillEl = document.getElementById("ks-jump-return-pill");
  const matching = wb.jumpReturnStack.filter((entry) => entryOriginViewId(entry) === activeViewId);
  const top = matching[matching.length - 1];
  if (!top) {
    if (pillEl) {
      if (pillEl.parentElement !== hostEl) {
        hostEl.appendChild(pillEl);
      }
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
      clearJumpReturnStack({ activeViewOnly: true });
    });

    pillEl.append(backBtn, sepSpan, clearBtn);
    pillRefsByElement.set(pillEl, { backBtn, depthSpan, textSpan, clearBtn });
  }
  if (pillEl.parentElement !== hostEl) {
    hostEl.appendChild(pillEl);
  }

  const displayLabel = formatJumpReturnDisplayLabel(top.label);
  const fullTarget =
    (top.nodeId ? formatNodeHumanSummary(top.nodeId, 42, top.branchId) : formatDocHumanTitle(top.fileRelPath)) ||
    displayLabel;
  const backTitle = tf("canvas.jumpBackTip", { target: fullTarget || displayLabel });
  const clearTitle = t("canvas.jumpClearTip");

  pillEl.hidden = false;
  pillEl.classList.add("visible");
  const refs = getOrCreateJumpReturnPillRefs(pillEl);
  if (refs) {
    refs.textSpan.textContent = displayLabel;
    refs.depthSpan.hidden = matching.length <= 1;
    refs.depthSpan.textContent = matching.length > 1 ? String(matching.length) : "";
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
  branchId?: string,
) {
  closeMutationDiffInDrawer();
  const cleanId = nodeId.replace(/^#/, "");
  const key = branchId ? nodeSelectionKey(cleanId, branchId) : canvasKeyForDocumentId(cleanId);
  const node = findSelectedCanvasNode(key);
  if (!node && branchId) return navigateDocument("", "canvas");
  // Pointer selection was already synchronized, including the branch and any shift-pins.
  if (!preserveMultiSelect) setSingleCanvasNodeSelection(cleanId, chainMode, selectionBranchId(key));
  const path = node ? nodeDocumentPath(node) : findNodeDocument(caseId)?.rel_path ?? "";
  return navigateDocument(path, "canvas", () => {
    if (wb.focusedNodeKey !== key) return;
    const current = node ? findSelectedCanvasNode(key) : undefined;
    if (node && (!current || nodeDocumentPath(current) !== path)) return;
    const line = current?.line_number ?? fileLineNumber;
    if (expandImmediately) {
      expandRightDrawer();
      jumpToEditorLine(line, nodeId, true);
    } else {
      syncCanvasEditorLine(line, cleanId);
    }
    renderSourceAndProvenanceBar();
  });
}

export async function jumpToNodeInProject(caseId: string, fileLineNumber: number, nodeId: string) {
  await selectNodeOnCanvas(caseId, fileLineNumber, nodeId, false);
}
