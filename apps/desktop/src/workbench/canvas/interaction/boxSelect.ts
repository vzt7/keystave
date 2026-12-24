// One-shot rectangle selection. The 3D renderer already projects into the
// same hit boxes as 2D, including the visible footprint of each caption.
import { shouldShowNodeInBranchView } from "../../../diffAndWhatIf.ts";
import { renderAgentContextBar } from "../../agent/agentRender.ts";
import { evaluateCurrentCanvasDocScope } from "../../core/canvasScope.ts";
import { hideCanvasHoverTooltip } from "../../core/dom.ts";
import { isImeKey } from "../../core/keyboard.ts";
import { matchesScope, projectScope, type ProjectScope } from "../../core/projectScope.ts";
import { resetCanvasFrameHoverState, wb } from "../../core/state.ts";
import { leftSidebarVisibleWidth } from "../../drawer/drawerMetrics.ts";
import { renderSourceAndProvenanceBar } from "../../editor/sourceCitations.ts";
import { isNodeKnownAsOf } from "../asOfTime.ts";
import { notifyCanvasNodePointerLeave } from "../detailCard/nodeDetailStore.ts";
import { cancelPendingLayoutFit } from "../layoutFit.ts";
import { nodeSelectionKey } from "../nodeIdentity.ts";
import { getCachedCanvasBoundingRect, resolveSettledCanvasViewportMetrics } from "../sceneBounds.ts";
import { findSelectedCanvasNode, syncCanvasSelectionState } from "../selection.ts";
import type { CanvasPointerState } from "./pointerState.ts";

interface BoxDrag {
  pointerId: number;
  x: number;
  y: number;
  add: boolean;
  scope: ProjectScope;
}

function selectInBox(left: number, top: number, width: number, height: number, add: boolean) {
  const snap = wb.SNAP;
  if (!snap) return;
  const selected = new Set(add ? wb.selectedNodeIds : []);
  let focus: string | null = null;
  for (const hit of wb.renderedNodeHitBoxes) {
    if (!hit.isSelectable) continue;
    const x = (hit.wx + hit.ww / 2) * wb.zoom + wb.panX;
    const y = (hit.wy + hit.wh / 2) * wb.zoom + wb.panY;
    if (x < left || x > left + width || y < top || y > top + height) continue;
    // The last frame can contain fading nodes or predate a scope change.
    const key = nodeSelectionKey(hit.node_id, hit.branch_id);
    const node = findSelectedCanvasNode(key, snap);
    if (!node || !isNodeKnownAsOf(node, snap.scrubber_timestamp)) continue;
    if (!shouldShowNodeInBranchView(hit.branch_id, snap.active_branch_id, wb.showAllWhatIfBranches)) continue;
    if (wb.canvasScope === "file" &&
        !evaluateCurrentCanvasDocScope(node.case_id, undefined, snap, "file", node.tier).isSelectable) continue;
    selected.add(key);
    focus = key;
  }
  if (add && !focus) return;
  const keys = [...selected];
  syncCanvasSelectionState({ selectedNodeIds: keys, pinnedDetailNodeIds: keys, focusedNodeId: focus });
  renderSourceAndProvenanceBar();
  renderAgentContextBar();
}

export function wireCanvasBoxSelect(canvas: HTMLCanvasElement, pointer: CanvasPointerState) {
  const button = document.getElementById("canvas-box-select-btn");
  const box = document.getElementById("canvas-selection-box");
  const pane = document.getElementById("ks-graph-pane");
  if (!button || !box || !pane) return;
  let drag: BoxDrag | null = null;
  const controller = new AbortController();
  const { signal } = controller;

  const arm = (active: boolean) => {
    pointer.boxSelectArmed = active;
    button.setAttribute("aria-pressed", String(active));
    pane.setAttribute("data-box-select", String(active));
    if (active) {
      hideCanvasHoverTooltip(canvas);
      notifyCanvasNodePointerLeave(true);
      if (wb.hoveredNodeId) wb.pluginHost?.emitNodeHover(null);
      resetCanvasFrameHoverState(wb);
    }
  };
  const cancel = () => {
    if (!pointer.boxSelectArmed) return;
    const id = drag?.pointerId;
    drag = null;
    if (id !== undefined && canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
    box.hidden = true;
    document.body.classList.remove("ks-canvas-dragging");
    arm(false);
  };

  button.addEventListener("click", () => pointer.boxSelectArmed ? cancel() : arm(true), { signal });
  window.addEventListener("pointerdown", e => {
    if (e.target !== button && (e.target !== canvas || e.button !== 0)) cancel();
  }, { capture: true, signal });
  window.addEventListener("keydown", e => {
    if (!pointer.boxSelectArmed || isImeKey(e)) return;
    if (e.target === button && (e.key === "Enter" || e.key === " ")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (!["Shift", "Control", "Meta", "Alt"].includes(e.key)) cancel();
  }, { capture: true, signal });
  window.addEventListener("blur", cancel, { signal });
  canvas.addEventListener("pointercancel", cancel, { signal });
  canvas.addEventListener("lostpointercapture", cancel, { signal });
  canvas.addEventListener("pointerdown", e => {
    if (e.button !== 0 || drag || !(pointer.boxSelectArmed || e.ctrlKey || e.metaKey) ||
        wb.activeCanvasViewId !== "builtin" || wb.activeStageMode !== "canvas") return;
    // Suppress compatibility mousedown (normal object drag / pan / orbit)
    // and the synthetic click after a drag, even when cancelled with Esc.
    e.preventDefault();
    pointer.dragMoved = true;
    cancelPendingLayoutFit();
    (document.activeElement as HTMLElement | null)?.blur?.();
    arm(true);
    const rect = getCachedCanvasBoundingRect(canvas);
    drag = {
      pointerId: e.pointerId, x: e.clientX - rect.left, y: e.clientY - rect.top,
      add: e.shiftKey, scope: projectScope(wb.SNAP),
    };
    document.body.classList.add("ks-canvas-dragging");
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
  }, { signal });

  const update = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const rect = getCachedCanvasBoundingRect(canvas);
    const { unobstructedHeight } = resolveSettledCanvasViewportMetrics(rect.width, rect.height);
    const x = Math.max(leftSidebarVisibleWidth(rect.width), Math.min(e.clientX - rect.left, rect.width));
    const y = Math.max(0, Math.min(e.clientY - rect.top, unobstructedHeight));
    const left = Math.min(x, drag.x), top = Math.min(y, drag.y);
    const width = Math.abs(x - drag.x), height = Math.abs(y - drag.y);
    const moved = Math.max(width, height) >= 3;
    if (e.type === "pointerup") {
      const { add, scope } = drag;
      cancel();
      if (wb.activeCanvasViewId !== "builtin" || wb.activeStageMode !== "canvas" || !matchesScope(scope, wb.SNAP)) return;
      if (moved) selectInBox(left, top, width, height, add);
      else pointer.dragMoved = false;
      return;
    }
    box.hidden = !moved;
    box.style.left = left + "px";
    box.style.top = top + "px";
    box.style.width = width + "px";
    box.style.height = height + "px";
  };
  canvas.addEventListener("pointermove", update, { signal });
  canvas.addEventListener("pointerup", update, { signal });
  return () => { cancel(); controller.abort(); };
}
