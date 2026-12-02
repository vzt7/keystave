// Right drawer and floating left sidebar visible width metrics.
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import { DRAWER_MAX_WIDTH, DRAWER_MIN_WIDTH, resolveCanvasDrawerMaxWidth } from "./drawerModel.ts";

/** Width the pinned sidebar takes from the canvas (0 when collapsed; a hover peek floats and is ignored). */
function pinnedSidebarWidth(sidebarPinned: boolean = wb.sidebarPinnedOpen): number {
  return sidebarPinned ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, wb.sidebarWidth)) : 0;
}

function liveStageWidth(): number {
  const stage = document.getElementById("unified-main-stage");
  return stage?.getBoundingClientRect().width ?? window.innerWidth;
}

/**
 * Visible width of the content-area right drawer for the current state: the dragged preference
 * (`wb.canvasDrawerWidth`) capped by `resolveCanvasDrawerMaxWidth`. `stageWidth` and `sidebarPinned`
 * predict a settled layout; without `stageWidth` the live stage is measured (outside a DOM, the
 * preference is returned as is).
 */
export function canvasDrawerVisibleWidth(
  state: "closed" | "expanded" = wb.canvasDrawerState,
  stageWidth?: number,
  sidebarPinned?: boolean,
): number {
  if (state !== "expanded") return 0;
  const preferred = Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, wb.canvasDrawerWidth));
  if (typeof stageWidth === "number" && stageWidth > 0) {
    return Math.min(preferred, canvasDrawerMaxWidth(stageWidth, sidebarPinned));
  }
  if (typeof document === "undefined") return preferred;
  return Math.min(preferred, canvasDrawerMaxWidth(undefined, sidebarPinned));
}

/**
 * Visible width of the pinned left sidebar (`#ks-sidebar`) that overlays the left edge of `<canvas>`.
 * Transient collapsed hover-peek (`wb.sidebarHoverOpen`) floats temporarily and is ignored so
 * settled camera framing and clicks while peeking stay centered on the full canvas.
 * When `maxCanvasWidth` is provided, reserves at least `120px` of unobstructed canvas width.
 */
export function leftSidebarVisibleWidth(
  maxCanvasWidth?: number,
  sidebarOpenOverride?: boolean,
): number {
  const isOpen = sidebarOpenOverride ?? wb.sidebarPinnedOpen;
  if (!isOpen) return 0;
  const raw = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, wb.sidebarWidth));
  if (typeof maxCanvasWidth === "number" && maxCanvasWidth > 0) {
    return Math.max(0, Math.min(raw, Math.max(0, maxCanvasWidth - 120)));
  }
  return raw;
}

/** Upper bound for the shown and dragged width (`resolveCanvasDrawerMaxWidth` on the live stage). */
export function canvasDrawerMaxWidth(stageWidth: number = liveStageWidth(), sidebarPinned?: boolean): number {
  return resolveCanvasDrawerMaxWidth(stageWidth, pinnedSidebarWidth(sidebarPinned));
}

/** Write the shown drawer width (the preference, capped for the current stage and sidebar) to `--drawer-w`. */
export function syncCanvasDrawerWidth() {
  const host = document.getElementById("unified-main-stage") ?? document.documentElement;
  host.style.setProperty("--drawer-w", `${canvasDrawerVisibleWidth("expanded")}px`);
  wb.canvasRectNeedsSync = true;
}

/** Commit a drag-resizable document drawer width preference, then show it within the current cap. */
export function applyCanvasDrawerWidth(width: number) {
  wb.canvasDrawerWidth = Math.round(Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, width)));
  syncCanvasDrawerWidth();
}
