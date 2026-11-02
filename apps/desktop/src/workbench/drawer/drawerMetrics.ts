// Right drawer and floating left sidebar visible width metrics.
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import { DRAWER_MAX_STAGE_RATIO, DRAWER_MAX_WIDTH, DRAWER_MIN_WIDTH } from "./drawerModel.ts";

/** Visible width of the content-area right drawer for the current state, optionally clamped to stageWidth. */
export function canvasDrawerVisibleWidth(
  state: "closed" | "peek" | "expanded" = wb.canvasDrawerState,
  stageWidth?: number,
): number {
  if (state !== "expanded") return 0;
  const raw = Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, wb.canvasDrawerWidth));
  if (typeof stageWidth === "number" && stageWidth > 0) {
    const maxW = Math.max(
      DRAWER_MIN_WIDTH,
      Math.min(DRAWER_MAX_WIDTH, Math.round(stageWidth * DRAWER_MAX_STAGE_RATIO)),
    );
    return Math.min(raw, maxW);
  }
  return raw;
}

/**
 * Visible width of the floating left sidebar (`#ks-sidebar`) that overlays the left edge of `<canvas>`.
 * When `maxCanvasWidth` is provided, reserves at least `120px` of unobstructed canvas width.
 */
export function leftSidebarVisibleWidth(
  maxCanvasWidth?: number,
  sidebarOpenOverride?: boolean,
): number {
  const isOpen = sidebarOpenOverride ?? (wb.sidebarPinnedOpen || wb.sidebarHoverOpen);
  if (!isOpen) return 0;
  const raw = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, wb.sidebarWidth));
  if (typeof maxCanvasWidth === "number" && maxCanvasWidth > 0) {
    return Math.max(0, Math.min(raw, Math.max(0, maxCanvasWidth - 120)));
  }
  return raw;
}

/** Upper bound for a dragged width: never swallow more than 72% of the stage. */
export function canvasDrawerMaxWidth(): number {
  const stage = document.getElementById("unified-main-stage");
  const stageWidth = stage?.getBoundingClientRect().width ?? window.innerWidth;
  return Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, Math.round(stageWidth * DRAWER_MAX_STAGE_RATIO)));
}

/** Commit a drag-resizable document drawer width (clamped, written to `--drawer-w`). */
export function applyCanvasDrawerWidth(width: number) {
  wb.canvasDrawerWidth = Math.round(Math.min(canvasDrawerMaxWidth(), Math.max(DRAWER_MIN_WIDTH, width)));
  const host = document.getElementById("unified-main-stage") ?? document.documentElement;
  host.style.setProperty("--drawer-w", `${wb.canvasDrawerWidth}px`);
}
