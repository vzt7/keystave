// Expanded node detail card placement: zoom-compensated card scale and viewport clamping.
import { clampCanvasZoom } from "../../cameraRig3d.ts";
import { wb } from "../core/state.ts";
import { canvasDrawerVisibleWidth, leftSidebarVisibleWidth } from "../drawer/drawerMetrics.ts";

/**
 * Computes a zoom-compensated local world-space scale factor for an expanding node detail card:
 * - At rest (`smoothExpand = 0`): returns `1.0` (standard world-space scale).
 * - When expanded (`smoothExpand -> 1.0`): compensates `1 / zoom` so the card's effective
 *   on-screen scale (`zoom * localScale`) always lands in the high-legibility range `[1.08 .. 1.24]`,
 *   across the entire canvas zoom range.
 */
export function computeAdaptiveDetailCardScale(currentZoom: number, smoothExpand: number): number {
  if (smoothExpand <= 0.001) return 1.0;
  const safeZoom = clampCanvasZoom(currentZoom);
  const targetScreenScale = Math.max(1.08, Math.min(1.24, 1.14 * Math.pow(safeZoom, 0.08)));
  const fullDetailWorldScale = targetScreenScale / safeZoom;
  return 1.0 + (fullDetailWorldScale - 1.0) * smoothExpand;
}

/**
 * Keeps an expanded node detail card inside the visible canvas viewport when the node is near the
 * screen edge, while bounding the maximum nudge offset so a selected node's card never detaches or
 * stretches across the world when the user pans the scene far away.
 */
export function clampExpandedCardBoxInWorld(
  anchorCenterX: number,
  anchorTopY: number,
  worldCardW: number,
  worldCardH: number,
  smoothExpand: number,
  viewportW = 1280,
  viewportH = 800,
  overridePanX = wb.panX,
  overridePanY = wb.panY,
  overrideZoom = wb.zoom,
  leftSidebarInset?: number,
): { centerX: number; topY: number } {
  if (smoothExpand <= 0.01) {
    return { centerX: anchorCenterX, topY: anchorTopY };
  }
  const safeZoom = clampCanvasZoom(overrideZoom);
  // `<canvas>` sits inside `.ks-graph-pane`, which already excludes `.ks-editor-pane` width once settled;
  // while the drawer open transition holds `<canvas>` at full stage width, subtract the target drawer width
  // immediately so `effectiveViewportW` is identical before and after `transitionend`.
  const drawerHoldInset =
    typeof document !== "undefined" &&
    wb.drawerTransitionHoldUntilMs > 0 &&
    wb.canvasDrawerState === "expanded"
      ? canvasDrawerVisibleWidth("expanded", viewportW)
      : 0;
  const effectiveViewportW = Math.max(320, viewportW - drawerHoldInset);
  const resolvedLeftInset =
    leftSidebarInset ??
    (typeof document !== "undefined" ? leftSidebarVisibleWidth(effectiveViewportW) : 0);
  const minScreenX = resolvedLeftInset + 14;
  const maxScreenX = Math.max(minScreenX + 260, effectiveViewportW - 14);
  const dockInset = wb.bottomDockOpenState.isOpen && viewportH > 180 ? 68 : 0;
  const minScreenY = 14;
  const maxScreenY = Math.max(minScreenY + 160, viewportH - dockInset - 44);

  const minWorldX = (minScreenX - overridePanX) / safeZoom;
  const maxWorldX = (maxScreenX - overridePanX) / safeZoom;
  const minWorldY = (minScreenY - overridePanY) / safeZoom;
  const maxWorldY = (maxScreenY - overridePanY) / safeZoom;

  const halfW = worldCardW * 0.5;
  const clampedCenterX =
    maxWorldX - minWorldX > worldCardW
      ? Math.max(minWorldX + halfW, Math.min(maxWorldX - halfW, anchorCenterX))
      : (minWorldX + maxWorldX) * 0.5;
  const clampedTopY =
    maxWorldY - minWorldY > worldCardH
      ? Math.max(minWorldY, Math.min(maxWorldY - worldCardH, anchorTopY))
      : minWorldY;

  // Bound the maximum world-space shift so panning the scene far away never pulls a card away from its node
  const maxShiftX = worldCardW * 0.52;
  const maxShiftY = worldCardH * 0.52;
  const dx = Math.max(-maxShiftX, Math.min(maxShiftX, clampedCenterX - anchorCenterX));
  const dy = Math.max(-maxShiftY, Math.min(maxShiftY, clampedTopY - anchorTopY));

  return {
    centerX: anchorCenterX + dx * smoothExpand,
    topY: anchorTopY + dy * smoothExpand,
  };
}
