// Right drawer width: visible width, drag ceiling and `--drawer-w`.
import { wb } from "../core/state.ts";
import { DRAWER_MAX_STAGE_RATIO, DRAWER_MAX_WIDTH, DRAWER_MIN_WIDTH } from "./drawerModel.ts";

/** Visible width of the content-area right drawer for the current state. */
export function canvasDrawerVisibleWidth(state: "closed" | "peek" | "expanded" = wb.canvasDrawerState): number {
  return state === "expanded" ? wb.canvasDrawerWidth : 0;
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
