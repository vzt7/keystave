// Pure hover-intent state machine, smart peek placement, and adaptive A1 inspector layout store.
// Kept `.ts`-only (imports only `zustand/vanilla`) so the module graph stays strictly acyclic
// and loadable under `node --test`.
import { nodeSelectionKey } from "../nodeIdentity.ts";
import { createStore } from "zustand/vanilla";

export const HOVER_PEEK_COLD_DELAY_MS = 130;
export const HOVER_PEEK_FAST_MOVE_EXTRA_MS = 60;
export const HOVER_PEEK_WARM_DELAY_MS = 35;
export const HOVER_PEEK_WARM_WINDOW_MS = 380;
export const HOVER_PEEK_EXIT_GRACE_MS = 115;
export const HOVER_PEEK_VELOCITY_GATE_PX_PER_MS = 1.6;

export const HOVER_PEEK_CARD_WIDTH = 252;
export const HOVER_PEEK_EST_HEIGHT = 136;

export const NODE_INSPECTOR_RIGHT_MIN_CANVAS_WIDTH = 820;
export const NODE_INSPECTOR_NARROW_CANVAS_WIDTH = 560;
export const NODE_INSPECTOR_RIGHT_WIDTH = 324;
export const NODE_INSPECTOR_TOP_OFFSET_PX = 48;
export const NODE_INSPECTOR_TOP_WITH_ENTITY_PILL_PX = 86;
export const NODE_INSPECTOR_BOTTOM_CLEARANCE_PX = 84;
export const NODE_INSPECTOR_BOTTOM_DOCK_EXTRA_PX = 68;
export const NODE_INSPECTOR_FRESH_REVEAL_MS = 1200;

export const CANVAS_NODE_DETAIL_HOST_ID = "ks-canvas-node-detail-host";

export type AdaptiveInspectorDockMode = "right" | "bottom";

export interface CanvasNodeAnchorBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
}

export interface HoverPeekPlacement {
  x: number;
  y: number;
  side: "right" | "left" | "top" | "bottom";
}

export interface NodeDetailStoreState {
  peekNodeId: string | null;
  peekBranchId: string | null;
  peekAnchor: CanvasNodeAnchorBox | null;
  peekSeq: number;
  selectedNodeIds: string[];
  focusedNodeId: string | null;
  focusedBranchId?: string | null;
  gestureSuppressed: boolean;
}

function cleanNodeId(id: string | null | undefined): string | null {
  if (!id) return null;
  const trimmed = id.replace(/^#/, "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * Adaptive A1 inspector docking rule:
 * - When the right drawer (`#ks-editor-pane`) is closed AND `#ks-graph-pane` has comfortable width
 *   (`>= 820px`), dock as a floating right-side inspector (`"right"`).
 * - Whenever the right drawer expands OR `#ks-graph-pane` narrows below `820px`, automatically
 *   yield to a centered dual-column bottom focus sheet (`"bottom"`) so there is never a squeezed
 *   double-right-panel stack and the right Assistant / Doc drawer stays uninterrupted.
 */
export function resolveAdaptiveInspectorDockMode(params: {
  canvasWidth: number;
  rightDrawerExpanded: boolean;
}): AdaptiveInspectorDockMode {
  if (params.rightDrawerExpanded) return "bottom";
  if (!Number.isFinite(params.canvasWidth) || params.canvasWidth < NODE_INSPECTOR_RIGHT_MIN_CANVAS_WIDTH) {
    return "bottom";
  }
  return "right";
}

/**
 * Computes the hover-in delay for the whisper-light peek card:
 * - Warm state (already reading a peek or within `380ms` of leaving one): `35ms` rapid glide.
 * - Cold state during fast cursor transit (`> 1.6 px/ms`): `190ms` to prevent minefield popups.
 * - Cold state during deliberate hover: `130ms`.
 */
export function resolveHoverPeekDelayMs(params: {
  hasActivePeek: boolean;
  nowMs: number;
  warmUntilMs: number;
  speedPxPerMs?: number;
}): number {
  if (params.hasActivePeek || params.nowMs < params.warmUntilMs) {
    return HOVER_PEEK_WARM_DELAY_MS;
  }
  if ((params.speedPxPerMs ?? 0) > HOVER_PEEK_VELOCITY_GATE_PX_PER_MS) {
    return HOVER_PEEK_COLD_DELAY_MS + HOVER_PEEK_FAST_MOVE_EXTRA_MS;
  }
  return HOVER_PEEK_COLD_DELAY_MS;
}

/**
 * Places the whisper-light hover peek card cleanly *outside* the hovered node's bounding box
 * (preferring right -> left -> top -> bottom) so it never obscures the node itself, while
 * respecting pinned left sidebar, top toolbar, bottom dock, and an open right-docked inspector.
 */
export function computeHoverPeekPlacement(params: {
  anchor: CanvasNodeAnchorBox;
  viewportW: number;
  viewportH: number;
  cardW?: number;
  cardH?: number;
  leftInset?: number;
  rightInset?: number;
  topInset?: number;
  bottomInset?: number;
  gap?: number;
}): HoverPeekPlacement {
  const cardW = params.cardW ?? HOVER_PEEK_CARD_WIDTH;
  const cardH = params.cardH ?? HOVER_PEEK_EST_HEIGHT;
  const gap = params.gap ?? 12;
  const minX = Math.max(10, (params.leftInset ?? 0) + 12);
  const maxRight = Math.max(minX + cardW, params.viewportW - (params.rightInset ?? 0) - 12);
  const minY = Math.max(10, params.topInset ?? NODE_INSPECTOR_TOP_OFFSET_PX);
  const maxBottom = Math.max(minY + cardH, params.viewportH - (params.bottomInset ?? 48));
  const maxX = Math.max(minX, maxRight - cardW);
  const maxY = Math.max(minY, maxBottom - cardH);

  const clampX = (x: number) => Math.round(Math.max(minX, Math.min(maxX, x)));
  const clampY = (y: number) => Math.round(Math.max(minY, Math.min(maxY, y)));
  const { anchor } = params;

  // 1. Right of node (preferred reading flow)
  if (anchor.right + gap + cardW <= maxRight) {
    return {
      x: Math.round(anchor.right + gap),
      y: clampY(anchor.cy - cardH * 0.44),
      side: "right",
    };
  }
  // 2. Left of node
  if (anchor.left - gap - cardW >= minX) {
    return {
      x: Math.round(anchor.left - gap - cardW),
      y: clampY(anchor.cy - cardH * 0.44),
      side: "left",
    };
  }
  // 3. Above node
  if (anchor.top - gap - cardH >= minY) {
    return {
      x: clampX(anchor.cx - cardW * 0.5),
      y: Math.round(anchor.top - gap - cardH),
      side: "top",
    };
  }
  // 4. Below node (clamped inside viewport)
  return {
    x: clampX(anchor.cx - cardW * 0.5),
    y: clampY(anchor.bottom + gap),
    side: "bottom",
  };
}

/**
 * Whether the desktop DOM React Island host (`#ks-canvas-node-detail-host`) is mounted.
 * When active, hover peek & click inspection render in crisp GPU-composited DOM instead of
 * inflating opaque 288px Canvas 2D boxes directly over nodes; headless tests without the DOM
 * host keep the legacy Canvas 2D detail-card code paths directly testable.
 */
export function isDomNodeDetailOverlayActive(): boolean {
  return typeof document !== "undefined" && document.getElementById(CANVAS_NODE_DETAIL_HOST_ID) !== null;
}

const INITIAL_STATE: NodeDetailStoreState = {
  peekNodeId: null,
  peekBranchId: null,
  peekAnchor: null,
  peekSeq: 0,
  selectedNodeIds: [],
  focusedNodeId: null,
  focusedBranchId: null,
  gestureSuppressed: false,
};

export const nodeDetailStore = createStore<NodeDetailStoreState>(() => ({ ...INITIAL_STATE }));

let pendingHoverNodeId: string | null = null;
let pendingHoverBranchId: string | null = null;
let pendingHoverAnchor: CanvasNodeAnchorBox | null = null;
let warmUntilMs = 0;
let dwellTimer: ReturnType<typeof setTimeout> | null = null;
let exitTimer: ReturnType<typeof setTimeout> | null = null;
let gestureResumeTimer: ReturnType<typeof setTimeout> | null = null;

function clearDwellTimer(): void {
  if (dwellTimer !== null) {
    clearTimeout(dwellTimer);
    dwellTimer = null;
  }
}

function clearExitTimer(): void {
  if (exitTimer !== null) {
    clearTimeout(exitTimer);
    exitTimer = null;
  }
}

function clearGestureResumeTimer(): void {
  if (gestureResumeTimer !== null) {
    clearTimeout(gestureResumeTimer);
    gestureResumeTimer = null;
  }
}

function anchorMovedSignificantly(
  a: CanvasNodeAnchorBox | null,
  b: CanvasNodeAnchorBox | null,
): boolean {
  if (!a || !b) return a !== b;
  return (
    Math.abs(a.left - b.left) > 1.5 ||
    Math.abs(a.top - b.top) > 1.5 ||
    Math.abs(a.right - b.right) > 1.5 ||
    Math.abs(a.bottom - b.bottom) > 1.5
  );
}

/**
 * Feeds pointer hover over a selectable canvas node into the intent-aware dwell/warm-handoff
 * state machine. Never resets the dwell timer on micro-movements inside the same node.
 */
export function notifyCanvasNodePointerHover(
  nodeId: string,
  branchId: string,
  anchor: CanvasNodeAnchorBox,
  opts?: { speedPxPerMs?: number; immediate?: boolean },
): void {
  const cleanId = cleanNodeId(nodeId);
  if (!cleanId) {
    notifyCanvasNodePointerLeave();
    return;
  }
  clearExitTimer();
  const state = nodeDetailStore.getState();
  if (state.gestureSuppressed) return;

  // Already displaying peek for this exact node: keep anchor fresh without re-triggering dwell.
  if (state.peekNodeId === cleanId && pendingHoverNodeId === null) {
    if (anchorMovedSignificantly(state.peekAnchor, anchor) || state.peekBranchId !== branchId) {
      nodeDetailStore.setState({ peekBranchId: branchId, peekAnchor: anchor });
    }
    return;
  }

  // Already waiting on dwell for this exact node: update anchor silently without resetting timer.
  if (pendingHoverNodeId === cleanId && dwellTimer !== null) {
    pendingHoverBranchId = branchId;
    pendingHoverAnchor = anchor;
    return;
  }

  clearDwellTimer();
  pendingHoverNodeId = cleanId;
  pendingHoverBranchId = branchId;
  pendingHoverAnchor = anchor;

  const currentNow = nowMs();
  const delay = opts?.immediate
    ? 0
    : resolveHoverPeekDelayMs({
        hasActivePeek: state.peekNodeId !== null,
        nowMs: currentNow,
        warmUntilMs,
        speedPxPerMs: opts?.speedPxPerMs,
      });

  const commit = () => {
    dwellTimer = null;
    if (pendingHoverNodeId !== cleanId) return;
    const latest = nodeDetailStore.getState();
    if (latest.gestureSuppressed) return;
    const nextAnchor = pendingHoverAnchor ?? anchor;
    const nextBranch = pendingHoverBranchId ?? branchId;
    pendingHoverNodeId = null;
    pendingHoverBranchId = null;
    pendingHoverAnchor = null;
    warmUntilMs = nowMs() + HOVER_PEEK_WARM_WINDOW_MS;
    nodeDetailStore.setState({
      peekNodeId: cleanId,
      peekBranchId: nextBranch,
      peekAnchor: nextAnchor,
      peekSeq: latest.peekNodeId === cleanId ? latest.peekSeq : latest.peekSeq + 1,
    });
  };

  if (delay <= 0) {
    commit();
  } else {
    dwellTimer = setTimeout(commit, delay);
  }
}

/**
 * Feeds pointer leave off a canvas node (or off the canvas element). Cancels any pending cold
 * dwell immediately and holds an open peek card briefly (`115ms` grace) to avoid flicker.
 */
export function notifyCanvasNodePointerLeave(immediate = false): void {
  clearDwellTimer();
  pendingHoverNodeId = null;
  pendingHoverBranchId = null;
  pendingHoverAnchor = null;

  const state = nodeDetailStore.getState();
  if (state.peekNodeId === null) return;

  warmUntilMs = nowMs() + HOVER_PEEK_WARM_WINDOW_MS;
  clearExitTimer();
  if (immediate || HOVER_PEEK_EXIT_GRACE_MS <= 0) {
    nodeDetailStore.setState({ peekNodeId: null, peekBranchId: null, peekAnchor: null });
    return;
  }
  exitTimer = setTimeout(() => {
    exitTimer = null;
    if (pendingHoverNodeId !== null) return;
    nodeDetailStore.setState({ peekNodeId: null, peekBranchId: null, peekAnchor: null });
  }, HOVER_PEEK_EXIT_GRACE_MS);
}

/**
 * Immediately hides any transient hover peek when a pan, orbit, node/territory drag, or wheel zoom
 * starts so the peek card never lags behind moving geometry.
 * Pass `autoResumeMs > 0` for wheel impulses; pass `0` for pointer drags and pair with
 * `releaseHoverPeekGestureSuppression()` on mouseup/blur.
 */
export function suppressHoverPeekForGesture(autoResumeMs = 0): void {
  clearDwellTimer();
  clearExitTimer();
  clearGestureResumeTimer();
  pendingHoverNodeId = null;
  pendingHoverBranchId = null;
  pendingHoverAnchor = null;

  const cur = nodeDetailStore.getState();
  if (cur.peekNodeId !== null || !cur.gestureSuppressed) {
    nodeDetailStore.setState({
      peekNodeId: null,
      peekBranchId: null,
      peekAnchor: null,
      gestureSuppressed: true,
    });
  }
  if (autoResumeMs > 0) {
    gestureResumeTimer = setTimeout(() => {
      gestureResumeTimer = null;
      if (nodeDetailStore.getState().gestureSuppressed) {
        nodeDetailStore.setState({ gestureSuppressed: false });
      }
    }, autoResumeMs);
  }
}

export function releaseHoverPeekGestureSuppression(): void {
  clearGestureResumeTimer();
  if (nodeDetailStore.getState().gestureSuppressed) {
    nodeDetailStore.setState({ gestureSuppressed: false });
  }
}

/** Syncs canvas node selection into the reactive detail store (called by `selection.ts`). */
export function syncNodeDetailSelection(params: {
  selectedNodeIds: readonly string[];
  focusedNodeId: string | null;
  focusedBranchId?: string | null;
}): void {
  const nextSelected: string[] = [];
  const seen = new Set<string>();
  for (const raw of params.selectedNodeIds) {
    const clean = cleanNodeId(raw);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      nextSelected.push(clean);
    }
  }
  const nextFocused = cleanNodeId(params.focusedNodeId) ?? nextSelected[nextSelected.length - 1] ?? null;
  const cur = nodeDetailStore.getState();
  const sameSelected =
    cur.selectedNodeIds.length === nextSelected.length &&
    cur.selectedNodeIds.every((id, idx) => id === nextSelected[idx]);
  if (sameSelected && cur.focusedNodeId === nextFocused && cur.focusedBranchId === params.focusedBranchId) {
    return;
  }
  // If the user just clicked the currently hovered node, clear its duplicate peek immediately.
  const clearDuplicatePeek = cur.peekNodeId !== null && nodeSelectionKey(cur.peekNodeId, cur.peekBranchId) === nextFocused;
  if (clearDuplicatePeek) {
    clearDwellTimer();
    clearExitTimer();
    pendingHoverNodeId = null;
  }
  nodeDetailStore.setState({
    selectedNodeIds: nextSelected,
    focusedNodeId: nextFocused,
    focusedBranchId: params.focusedBranchId,
    ...(clearDuplicatePeek ? { peekNodeId: null, peekBranchId: null, peekAnchor: null } : {}),
  });
}

/** Resets all store state and timers (for deterministic unit tests and project switches). */
export function resetNodeDetailStore(): void {
  clearDwellTimer();
  clearExitTimer();
  clearGestureResumeTimer();
  pendingHoverNodeId = null;
  pendingHoverBranchId = null;
  pendingHoverAnchor = null;
  warmUntilMs = 0;
  nodeDetailStore.setState({ ...INITIAL_STATE });
}
