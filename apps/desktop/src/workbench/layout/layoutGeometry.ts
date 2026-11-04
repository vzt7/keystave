// Layout geometry helpers: padding, segment/card intersection, edge ports, soft splines.
import { wb } from "../core/state.ts";
import type { LayoutAlgorithmId } from "../core/types.ts";
import type { AdaptiveEdgePortPair2D } from "./layoutTypes.ts";

export function getTerritoryPaddingConfig(
  mode: "2d" | "3d",
  paddingPreset: "compact" | "standard" | "spacious" = wb.activeTerritoryPadding,
) {
  if (mode === "2d") {
    return { padX: 18, padTop: 58, padBottom: 24 };
  }
  // Item 5: Balanced boundary clearance for 3D document islands without bloated left/right dead space
  if (paddingPreset === "compact") {
    return { padX: 46, padTop: 72, padBottom: 56 };
  }
  if (paddingPreset === "standard") {
    return { padX: 60, padTop: 82, padBottom: 66 };
  }
  return { padX: 78, padTop: 94, padBottom: 78 };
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
 * Resolves the canonical 2D workflow card port pair (`sourceSide: "right" -> targetSide: "left"`):
 * - All 2D workflow node cards are wide horizontal plates (`228px × 82px`) with a dedicated Left Input
 *   terminal (`○`) and Right Output terminal (`●`).
 * - Keeping `right -> left` across all 4 layout algorithms (`dag_layered`, `chronological`, `radial_hub`,
 *   `compact_matrix`) guarantees zero port-jumping during layout morphs, zero pin-cushion clutter on top/bottom
 *   card borders, and allows `TIME`, `HUB`, and `GRID` to preserve clean Left -> Right causal flow while
 *   `computeObstacleAware2DSpline` routes inter-row connections smoothly through horizontal inter-row corridors.
 */
export function resolveAdaptive2DEdgePorts(
  sourceBox: { x: number; y: number; w: number; h: number },
  targetBox: { x: number; y: number; w: number; h: number },
  _algo: LayoutAlgorithmId = "dag_layered",
): AdaptiveEdgePortPair2D {
  return {
    sourceSide: "right",
    targetSide: "left",
    sx: sourceBox.x + sourceBox.w,
    sy: sourceBox.y + sourceBox.h * 0.5,
    tx: targetBox.x,
    ty: targetBox.y + targetBox.h * 0.5,
  };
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

  // Smooth horizontal-flow S-spline with gentle catenary lift
  const dir = algo === "dag_layered" || algo === "chronological" ? 1 : Math.tanh(dx / 24);
  const tension = Math.max(52, Math.min(220, Math.abs(dx) * 0.44 + dist * 0.08));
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
