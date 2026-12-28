// Viewport frustum culling for 2D workflow and 3D isometric sandbox scenes (T1.2).
import { type KeystaveCameraRig3D, ZOOM_EPSILON } from "../../cameraRig3d.ts";
import { DETAIL_CARD_WIDTH } from "./detailCard/detailCardLayout.ts";

export interface VisibleWorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface VisibleGroundQuad3D {
  /** Unprojected ground-space corners (NW, NE, SE, SW) on `Z = 0`. */
  corners: [
    { wx: number; wy: number },
    { wx: number; wy: number },
    { wx: number; wy: number },
    { wx: number; wy: number },
  ];
  /** Padded ground-space AABB enclosing the four unprojected corners and sculpture elevation pad. */
  bounds: VisibleWorldRect;
  /** Near-horizon perspective clip floor (`wClip >= 0.42`, PIT-16). */
  minWClip: number;
}

/** Default 2D world-space padding: `max(CARD_W, DETAIL_CARD_WIDTH) + 48` world units (canvas.md §9.4). */
export const DEFAULT_2D_CULL_PAD_WORLD = Math.max(228, DETAIL_CARD_WIDTH) + 48;

/** Default 3D projected-canvas padding (sculpture crown + shadow + rest caption pill). */
export const DEFAULT_3D_CANVAS_CULL_PAD = 196;

/** Default 3D ground-plane padding (`120 * maxScale3d` sculpture elevation + caption height, canvas.md §9.4). */
export const DEFAULT_3D_GROUND_CULL_PAD = Math.ceil(120 * 1.35 + 64);

/** Small scenes stay fully rendered while users inspect them or orbit the camera. */
export const FULL_SCENE_RENDER_LIMIT = 256;

/** Minimum perspective divisor `wClip` before the horizon cut (PIT-16). */
export const HORIZON_MIN_WCLIP_3D = 0.42;

/**
 * Computes the visible 2D world rectangle for the current viewport `[0..viewportW] × [0..viewportH]`,
 * padded by `padWorld` world units on all four sides so cards and edge ports never pop at the screen edge.
 */
export function computeVisibleWorldRect2D(
  viewportW: number,
  viewportH: number,
  panX: number,
  panY: number,
  zoom: number,
  padWorld = DEFAULT_2D_CULL_PAD_WORLD,
): VisibleWorldRect {
  const z = Math.max(ZOOM_EPSILON, Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
  const w = Math.max(1, Number.isFinite(viewportW) ? viewportW : 1280);
  const h = Math.max(1, Number.isFinite(viewportH) ? viewportH : 800);
  const px = Number.isFinite(panX) ? panX : 0;
  const py = Number.isFinite(panY) ? panY : 0;
  const pad = Math.max(0, Number.isFinite(padWorld) ? padWorld : DEFAULT_2D_CULL_PAD_WORLD);
  return {
    minX: -px / z - pad,
    minY: -py / z - pad,
    maxX: (w - px) / z + pad,
    maxY: (h - py) / z + pad,
  };
}

/**
 * Computes the visible 3D projected-canvas rectangle (in `rig.projectPoint` coordinates before `zoom` & `pan`).
 */
export function computeVisibleCanvasRect3D(
  viewportW: number,
  viewportH: number,
  panX: number,
  panY: number,
  zoom: number,
  padCanvas = DEFAULT_3D_CANVAS_CULL_PAD,
): VisibleWorldRect {
  return computeVisibleWorldRect2D(viewportW, viewportH, panX, panY, zoom, padCanvas);
}

/**
 * Unprojects the four viewport corners onto the `Z = 0` ground plane and returns both the ground quad
 * and its padded AABB (padded by the tallest sculpture `Z <= 120 * scale3d` and caption height, canvas.md §9.4).
 */
export function computeVisibleGroundQuad3D(
  rig: KeystaveCameraRig3D,
  viewportW: number,
  viewportH: number,
  panX: number,
  panY: number,
  zoom: number,
  padWorld = DEFAULT_3D_GROUND_CULL_PAD,
): VisibleGroundQuad3D {
  const rawCanvas = computeVisibleWorldRect2D(viewportW, viewportH, panX, panY, zoom, 0);
  const nw = rig.unprojectPointToGround(rawCanvas.minX, rawCanvas.minY, 0);
  const ne = rig.unprojectPointToGround(rawCanvas.maxX, rawCanvas.minY, 0);
  const se = rig.unprojectPointToGround(rawCanvas.maxX, rawCanvas.maxY, 0);
  const sw = rig.unprojectPointToGround(rawCanvas.minX, rawCanvas.maxY, 0);
  const pad = Math.max(0, Number.isFinite(padWorld) ? padWorld : DEFAULT_3D_GROUND_CULL_PAD);
  const minX = Math.min(nw.wx, ne.wx, se.wx, sw.wx) - pad;
  const maxX = Math.max(nw.wx, ne.wx, se.wx, sw.wx) + pad;
  const minY = Math.min(nw.wy, ne.wy, se.wy, sw.wy) - pad;
  const maxY = Math.max(nw.wy, ne.wy, se.wy, sw.wy) + pad;
  return {
    corners: [nw, ne, se, sw],
    bounds: { minX, minY, maxX, maxY },
    minWClip: HORIZON_MIN_WCLIP_3D,
  };
}

/**
 * Returns `true` when a 3D world point lies behind the near-horizon perspective clip plane (`wClip < 0.42`, PIT-16).
 */
export function isPointBeyondHorizon3D(
  rig: KeystaveCameraRig3D,
  wx: number,
  wy: number,
  wz = 0,
): boolean {
  const dx = wx - rig.lookAtX;
  const dy = wy - rig.lookAtY;
  const dz = wz - rig.lookAtZ;
  const camDepth = dx * rig.depthAxis[0] + dy * rig.depthAxis[1] + dz * rig.depthAxis[2];
  return isDepthBeyondHorizon3D(rig, camDepth);
}

function isDepthBeyondHorizon3D(rig: KeystaveCameraRig3D, camDepth: number): boolean {
  const perspStrength = 1.0 - rig.orthoBlend;
  const wClip = 1.0 + (perspStrength * camDepth) / rig.focalDistance;
  return wClip < HORIZON_MIN_WCLIP_3D - 1e-4;
}

/**
 * Selected, focused, hovered, actively dragged, or expanding (`expandMix > 0.01`) nodes must never be culled
 * (canvas.md §9.4).
 */
export function shouldKeepNodeUnculled(params: {
  isSelected?: boolean;
  isHovered?: boolean;
  isFocused?: boolean;
  expandMix?: number;
  isActivelyDragged?: boolean;
}): boolean {
  return Boolean(
    params.isSelected ||
      params.isHovered ||
      params.isFocused ||
      (params.expandMix ?? 0) > 0.01 ||
      params.isActivelyDragged,
  );
}

/** Fast AABB overlap check against a `VisibleWorldRect`. */
export function isRectOverlapping(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  viewRect: VisibleWorldRect,
): boolean {
  return (
    maxX >= viewRect.minX &&
    minX <= viewRect.maxX &&
    maxY >= viewRect.minY &&
    minY <= viewRect.maxY
  );
}

/** Fast box (`x, y, w, h`) overlap check against a `VisibleWorldRect`. */
export function isBoxVisible(
  x: number,
  y: number,
  w: number,
  h: number,
  viewRect: VisibleWorldRect,
): boolean {
  return isRectOverlapping(x, y, x + w, y + h, viewRect);
}

/**
 * Culls a cubic Bezier edge by the bounding box of its 4 control points `(P0, P1, P2, P3)`.
 * Because a cubic Bezier lies strictly inside the convex hull of its control polygon,
 * an edge whose endpoints are off-screen but whose arch/curve crosses the viewport is always kept.
 */
export function isBezierControlPolygonVisible(
  sx: number,
  sy: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  tx: number,
  ty: number,
  viewRect: VisibleWorldRect,
  pad = 24,
): boolean {
  const minX = Math.min(sx, c1x, c2x, tx) - pad;
  const maxX = Math.max(sx, c1x, c2x, tx) + pad;
  const minY = Math.min(sy, c1y, c2y, ty) - pad;
  const maxY = Math.max(sy, c1y, c2y, ty) + pad;
  return isRectOverlapping(minX, minY, maxX, maxY, viewRect);
}

/**
 * Conservative pre-routing edge visibility test using the endpoint segment AABB expanded by `detourMargin`
 * (the maximum obstacle-avoidance lift or arch height).
 */
export function isEdgeSpanRoughlyVisible(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  viewRect: VisibleWorldRect,
  detourMargin = 160,
): boolean {
  const minX = Math.min(sx, tx) - detourMargin;
  const maxX = Math.max(sx, tx) + detourMargin;
  const minY = Math.min(sy, ty) - detourMargin;
  const maxY = Math.max(sy, ty) + detourMargin;
  return isRectOverlapping(minX, minY, maxX, maxY, viewRect);
}

/**
 * Evaluates 3D node visibility against the near-horizon `wClip` cut, projected canvas bounds,
 * and optional ground-plane quad bounds.
 */
export function is3DNodeVisible(
  rig: KeystaveCameraRig3D,
  item: {
    wx: number;
    wy: number;
    wz: number;
    /** Unclamped camera depth of (wx, wy, wz) from this rig's projectPoint. */
    depth?: number;
    topX: number;
    topY: number;
    roofX: number;
    roofY: number;
    scale3d: number;
    expandMix?: number;
  },
  canvasRect: VisibleWorldRect,
  groundQuad?: VisibleGroundQuad3D,
  forceKeep = false,
): boolean {
  if (forceKeep || (item.expandMix ?? 0) > 0.01) {
    return true;
  }
  const beyondHorizon = item.depth === undefined
    ? isPointBeyondHorizon3D(rig, item.wx, item.wy, item.wz)
    : isDepthBeyondHorizon3D(rig, item.depth);
  if (beyondHorizon) return false;
  const halfW = 76 * Math.max(0.85, item.scale3d);
  const topPad = 48 * Math.max(0.85, item.scale3d);
  const botPad = 56;
  const projMinX = Math.min(item.topX, item.roofX) - halfW;
  const projMaxX = Math.max(item.topX, item.roofX) + halfW;
  const projMinY = Math.min(item.topY, item.roofY) - topPad;
  const projMaxY = Math.max(item.topY, item.roofY) + botPad;
  if (!isRectOverlapping(projMinX, projMinY, projMaxX, projMaxY, canvasRect)) {
    return false;
  }
  if (groundQuad) {
    const gPad = 120 * Math.max(0.85, item.scale3d) + 64;
    if (
      !isRectOverlapping(
        item.wx - gPad,
        item.wy - gPad,
        item.wx + gPad,
        item.wy + gPad,
        groundQuad.bounds,
      )
    ) {
      return false;
    }
  }
  return true;
}
