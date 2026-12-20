// Layout geometry helpers: spacing presets, padding, segment/card intersection, edge ports, soft splines.
import { wb } from "../core/state.ts";
import type { LayoutAlgorithmId, TerritoryPaddingMode } from "../core/types.ts";
import type { AdaptiveEdgePortPair2D, PortSide2D } from "./layoutTypes.ts";

export const CARD_WIDTH_2D = 228;
export const CARD_HEIGHT_2D = 82;
/** Max extra half-width/half-height overhang of weighted 2D hub cards (`scale2d <= 1.10`, `restCardH <= 86`). */
export const CARD_HUB_OVERHANG_X_2D = 12;
export const CARD_HUB_OVERHANG_Y_2D = 2;

export interface LayoutSpacingProfile {
  preset: TerritoryPaddingMode;
  /** Scales the empty corridor between fixed 228x82 cards in 2D (guarantees zero overlap). */
  gapScale2d: number;
  /** Scales intra-territory XY step & radial/force distances in 2.5D and 3D. */
  xyScale3d: number;
  /** Scales vertical Z altitude stratification in volumetric 3D space. */
  zScale3d: number;
  /** Scales inter-territory gaps and orbital/grid spans. */
  territoryGapScale: number;
}

const LAYOUT_SPACING_PROFILES: Record<TerritoryPaddingMode, LayoutSpacingProfile> = {
  compact: {
    preset: "compact",
    gapScale2d: 0.70,
    xyScale3d: 0.72,
    zScale3d: 0.74,
    territoryGapScale: 0.72,
  },
  standard: {
    preset: "standard",
    gapScale2d: 1.30,
    xyScale3d: 1.0,
    zScale3d: 1.0,
    territoryGapScale: 1.0,
  },
  spacious: {
    preset: "spacious",
    gapScale2d: 2.25,
    xyScale3d: 1.42,
    zScale3d: 1.38,
    territoryGapScale: 1.38,
  },
  wide: {
    preset: "wide",
    gapScale2d: 3.45,
    xyScale3d: 1.92,
    zScale3d: 1.78,
    territoryGapScale: 1.82,
  },
};

export function getLayoutSpacingProfile(
  preset: TerritoryPaddingMode = wb.activeTerritoryPadding,
): LayoutSpacingProfile {
  return LAYOUT_SPACING_PROFILES[preset] ?? LAYOUT_SPACING_PROFILES.standard;
}

export function scaleLayoutStep2D(
  baseStep: number,
  cardSize: number,
  preset: TerritoryPaddingMode = wb.activeTerritoryPadding,
): number {
  const { gapScale2d } = getLayoutSpacingProfile(preset);
  const baseGap = Math.max(16, baseStep - cardSize);
  return Math.round(cardSize + baseGap * gapScale2d);
}

export interface BalancedGridShape {
  columns: number;
  rows: number;
  aspectRatio: number;
}

/**
 * Chooses an integer grid shape whose world-space footprint stays close to the requested aspect.
 * The helper is deliberately independent of canvas state so territory and project packing use the
 * same deterministic policy. `columns * rows` may exceed `itemCount` by the final partial column.
 */
export function resolveBalancedGridShape(
  itemCount: number,
  stepX: number,
  stepY: number,
  targetAspect = 1.5,
): BalancedGridShape {
  const count = Math.max(1, Math.floor(Number.isFinite(itemCount) ? itemCount : 1));
  const safeStepX = Math.max(1, Number.isFinite(stepX) ? stepX : 1);
  const safeStepY = Math.max(1, Number.isFinite(stepY) ? stepY : 1);
  const desiredAspect = Math.max(0.75, Math.min(2.4, Number.isFinite(targetAspect) ? targetAspect : 1.5));

  let best: BalancedGridShape | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    const aspectRatio = (columns * safeStepX) / (rows * safeStepY);
    const aspectError = Math.abs(Math.log(aspectRatio / desiredAspect));
    const occupancyPenalty = (columns * rows - count) / count;
    const score = aspectError + occupancyPenalty * 0.03;
    if (score < bestScore) {
      best = { columns, rows, aspectRatio };
      bestScore = score;
    }
  }
  return best ?? { columns: 1, rows: count, aspectRatio: safeStepX / (count * safeStepY) };
}

export function getTerritoryPaddingConfig(
  mode: "2d" | "3d",
  paddingPreset: TerritoryPaddingMode = wb.activeTerritoryPadding,
) {
  if (mode === "2d") {
    if (paddingPreset === "compact") return { padX: 10, padTop: 52, padBottom: 18 };
    if (paddingPreset === "standard") return { padX: 14, padTop: 58, padBottom: 22 };
    if (paddingPreset === "spacious") return { padX: 22, padTop: 68, padBottom: 30 };
    return { padX: 30, padTop: 78, padBottom: 38 };
  }
  // Balanced boundary clearance for 3D document islands (added to 68px node half-extent)
  if (paddingPreset === "compact") {
    return { padX: 14, padTop: 68, padBottom: 52 };
  }
  if (paddingPreset === "standard") {
    return { padX: 22, padTop: 82, padBottom: 66 };
  }
  if (paddingPreset === "spacious") {
    return { padX: 30, padTop: 94, padBottom: 76 };
  }
  return { padX: 40, padTop: 108, padBottom: 88 };
}

export function segmentsProperlyIntersect2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
    (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = ccw(cx, cy, dx, dy, ax, ay);
  const d2 = ccw(cx, cy, dx, dy, bx, by);
  const d3 = ccw(ax, ay, bx, by, cx, cy);
  const d4 = ccw(ax, ay, bx, by, dx, dy);
  return ((d1 > 1e-5 && d2 < -1e-5) || (d1 < -1e-5 && d2 > 1e-5)) &&
    ((d3 > 1e-5 && d4 < -1e-5) || (d3 < -1e-5 && d4 > 1e-5));
}

export function segmentIntersectsCardBox2D(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): boolean {
  const minX = rx;
  const maxX = rx + rw;
  const minY = ry;
  const maxY = ry + rh;

  if (Math.max(x1, x2) < minX || Math.min(x1, x2) > maxX) return false;
  if (Math.max(y1, y2) < minY || Math.min(y1, y2) > maxY) return false;

  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-8) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

/**
 * Gap between the target card's left edge and the source card's right edge over which a 2D edge turns
 * from forward (right output to left input) to backward (top / bottom ports): fully backward at or
 * below `-40`, fully forward at or above `24`.
 */
const BACK_EDGE_GAP_FULL = -40;
const BACK_EDGE_GAP_NONE = 24;

/**
 * Resolves the 2D port pair of an edge (`docs/modules/canvas-engine.md` §3.3):
 * - A target clearly to the right keeps the card terminals: the source's right output (`●`) to the
 *   target's left input (`○`), in every layout algorithm.
 * - A target in the same column or to the left attaches at the cards' top / bottom centers: down the
 *   column from the source's bottom to the target's top, up it from top to bottom, and over the row from
 *   top to top. Such edges used to leave rightwards and wrap around both cards.
 * - Every port slides continuously between the two (`backMix`, and the vertical position of the
 *   target), so dragging a card or morphing a layout never makes an endpoint jump; mid-slide the port
 *   sits inside its card, which is drawn over the edge.
 */
export function resolveAdaptive2DEdgePorts(
  sourceBox: { x: number; y: number; w: number; h: number },
  targetBox: { x: number; y: number; w: number; h: number },
  _algo: LayoutAlgorithmId = "dag_layered",
): AdaptiveEdgePortPair2D {
  const fwdSx = sourceBox.x + sourceBox.w;
  const fwdSy = sourceBox.y + sourceBox.h * 0.5;
  const fwdTx = targetBox.x;
  const fwdTy = targetBox.y + targetBox.h * 0.5;
  const gap = targetBox.x - (sourceBox.x + sourceBox.w);
  const backMix = 1 - smoothstep01(BACK_EDGE_GAP_FULL, BACK_EDGE_GAP_NONE, gap);
  if (backMix <= 0) {
    return {
      sourceSide: "right",
      targetSide: "left",
      sx: fwdSx,
      sy: fwdSy,
      tx: fwdTx,
      ty: fwdTy,
      backMix: 0,
      sourceNormal: [1, 0],
      targetNormal: [-1, 0],
    };
  }
  // 0: target above, 0.5: same row, 1: target below
  const rowSpan = (sourceBox.h + targetBox.h) * 0.5 + 12;
  const vertical = smoothstep01(-rowSpan, rowSpan, fwdTy - fwdSy);
  const sourceDown = smoothstep01(0.5, 1, vertical);
  const targetUp = smoothstep01(0, 0.5, vertical);
  const backSx = sourceBox.x + sourceBox.w * 0.5;
  const backSy = sourceBox.y + sourceBox.h * sourceDown;
  const backTx = targetBox.x + targetBox.w * 0.5;
  const backTy = targetBox.y + targetBox.h * (1 - targetUp);
  const fwdMix = 1 - backMix;
  return {
    sourceSide: backMix < 0.5 ? "right" : sourceDown < 0.5 ? "top" : "bottom",
    targetSide: backMix < 0.5 ? "left" : targetUp >= 0.5 ? "top" : "bottom",
    sx: fwdSx + (backSx - fwdSx) * backMix,
    sy: fwdSy + (backSy - fwdSy) * backMix,
    tx: fwdTx + (backTx - fwdTx) * backMix,
    ty: fwdTy + (backTy - fwdTy) * backMix,
    backMix,
    sourceNormal: [fwdMix, backMix * (2 * sourceDown - 1)],
    targetNormal: [0 - fwdMix, backMix * (1 - 2 * targetUp)],
  };
}

/**
 * Order of an edge among the edges sharing a port, by its other end: along a top / bottom side by x,
 * along a left / right side by y. The fan offsets that follow spread them along the side.
 */
export function portFanSortCoord(side: PortSide2D, otherX: number, otherY: number): number {
  return side === "top" || side === "bottom" ? otherX : otherY;
}

export function smoothstep01(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

export function smoothMinScalar(a: number, b: number, k = 8): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * Item 5: Layout-Aware Soft Spline Generator (柔性自适应贝塞尔软连接)
 * Adapts cubic Bezier control tangents to `activeLayoutAlgo` and smooths out sharp turns.
 * Uses C1-continuous blending across horizontal/vertical aspect ratios so layout switches
 * and node drags never trigger a hard regime jump at `|dx| = 0.65 * |dy|`.
 */
export function computeLayoutAwareSoftSpline(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  algo: LayoutAlgorithmId,
  verticalArchLift = 0,
): { c1x: number; c1y: number; c2x: number; c2y: number } {
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy);

  if (algo === "radial_hub") {
    // Organic radial arc that always lifts upward in screen Y (never dipping into the 3D floor slab)
    const midX = (sx + tx) * 0.5;
    const midY = (sy + ty) * 0.5;
    const perpX = -dy * 0.14;
    const upwardBowY = -Math.abs(dx) * 0.10 - verticalArchLift;
    return {
      c1x: (sx + midX) * 0.5 + perpX * 0.7,
      c1y: (sy + midY) * 0.5 + upwardBowY * 0.78,
      c2x: (tx + midX) * 0.5 + perpX * 0.7,
      c2y: (ty + midY) * 0.5 + upwardBowY * 0.78,
    };
  }

  // Smooth horizontal-flow S-spline with gentle catenary lift.
  // Smoothly caps forward horizontal tension at `0.46 * dx` across `dx in [-12, 24]` so adjacent
  // columns never cross control handles (`c1x > c2x`) while remaining C1-continuous during drags.
  const dir = algo === "dag_layered" || algo === "chronological" ? 1 : Math.tanh(dx / 24);
  const rawTension = Math.min(220, Math.abs(dx) * 0.44 + dist * 0.06);
  const backTension = Math.max(52, rawTension);
  const fwdTension = Math.min(Math.max(14, Math.max(0, dx) * 0.46), Math.max(14, rawTension));
  const posBlend = smoothstep01(-12, 24, dx);
  const tension = backTension + (fwdTension - backTension) * posBlend;
  const hC1x = sx + dir * tension;
  const hC1y = sy - verticalArchLift * 0.85;
  const hC2x = tx - dir * tension;
  const hC2y = ty - verticalArchLift * 0.85;

  if (algo === "dag_layered" || algo === "chronological") {
    return { c1x: hC1x, c1y: hC1y, c2x: hC2x, c2y: hC2y };
  }

  // Smooth vertical/diagonal S-spline when nodes are stacked vertically in `compact_matrix`,
  // blended C1-continuously with the horizontal S-spline across `|dx|/|dy| in [0.42, 0.90]`.
  const vTension = Math.max(48, Math.min(180, Math.abs(dy) * 0.42));
  const vDir = Math.tanh(dy / 18);
  const vC1x = sx + dx * 0.18;
  const vC1y = sy + vDir * vTension - verticalArchLift * 0.6;
  const vC2x = tx - dx * 0.18;
  const vC2y = ty - vDir * vTension - verticalArchLift * 0.6;

  const aspectRatio = Math.abs(dx) / Math.max(1, Math.abs(dy));
  const horizMix = smoothstep01(0.42, 0.90, aspectRatio);
  return {
    c1x: vC1x + (hC1x - vC1x) * horizMix,
    c1y: vC1y + (hC1y - vC1y) * horizMix,
    c2x: vC2x + (hC2x - vC2x) * horizMix,
    c2y: vC2y + (hC2y - vC2y) * horizMix,
  };
}
