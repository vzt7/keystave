// Cross-document edge bundles (`docs/standards/frontend-and-canvas.md` §3.3). Positive mainline edges between
// the same two documents share one trunk at rest, with a count badge on it, and fan out to their own
// nodes near the ends; an edge leaves the trunk for its own route while either end is in focus or while its
// bundle badge is hovered.
// The 2D and 3D edge passes route each edge as usual and then bend its control points onto the trunk,
// so the Worker routes and the route memos never see a bundle.
import type { EdgeIntensityMode } from "../core/types.ts";
import type { CanvasEdgeHighlightProfileResult } from "./edgeStyling.ts";

/** A document pair needs at least this many edges to bundle. */
export const EDGE_BUNDLE_MIN_SIZE = 2;
/** Where a member's control points sit on the trunk, as a share of its length from each end. */
export const EDGE_BUNDLE_CONTROL_T = 1 / 3;
/**
 * How far a member's control point mirrors its end's offset across the trunk axis. At 1/3 every member
 * would cross the trunk's midpoint; a little less keeps the members a tight cable of parallel lines.
 */
export const EDGE_BUNDLE_PINCH = 0.28;
/** Per-frame easing of an edge into and out of its trunk, the same rate as the highlight. */
export const EDGE_BUNDLE_MIX_RATE = 0.2;
/** A member counts toward its badge while its mix is above this. */
export const EDGE_BUNDLE_BADGE_MIX = 0.5;
/** A 2D member still leaves its source port and enters its target port by at least this much. */
export const EDGE_BUNDLE_PORT_REACH = 36;

/** RMS spread of a side's ends over the trunk length: members bundle fully up to the first, not past the second. */
const COMPACT_FULL = 0.35;
const COMPACT_NONE = 0.7;
/** Trunk lengths (world units) over which bundling fades in: documents closer than this need no trunk. */
const TRUNK_LEN_NONE = 60;
const TRUNK_LEN_FULL = 160;
/** A blended 2D port normal shorter than this belongs to a port sliding between sides: no reach rule. */
const PORT_NORMAL_MIN = 0.3;
const KEY_SEPARATOR = "\u0000";

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** The edges between two documents; side A is `caseA`, the smaller id. */
export interface EdgeBundle {
  caseA: string;
  caseB: string;
  /** The members' `orderIdx` in the scene's edge list. */
  members: readonly number[];
}

/** Canonical stable key for an unordered cross-document bundle pair. */
export function edgeBundleKey(bundle: Pick<EdgeBundle, "caseA" | "caseB">): string {
  return bundle.caseA < bundle.caseB
    ? `${bundle.caseA}${KEY_SEPARATOR}${bundle.caseB}`
    : `${bundle.caseB}${KEY_SEPARATOR}${bundle.caseA}`;
}

/**
 * The bundle an edge belongs to, as a key for its unordered document pair, or `null`: edges inside one
 * document, negative relations and what-if edges always keep their own line.
 */
export function resolveEdgeBundleKey(input: {
  sourceCaseId: string | null | undefined;
  targetCaseId: string | null | undefined;
  isNeg: boolean;
  isWhatIf: boolean;
}): string | null {
  const a = input.sourceCaseId ?? "";
  const b = input.targetCaseId ?? "";
  if (a === "" || b === "" || a === b || input.isNeg || input.isWhatIf) return null;
  return a < b ? `${a}${KEY_SEPARATOR}${b}` : `${b}${KEY_SEPARATOR}${a}`;
}

export interface EdgeBundleIndex {
  bundles: readonly EdgeBundle[];
  /** Each edge's bundle (by `orderIdx`), or -1. */
  bundleIdxByEdge: Int32Array;
}

/** Groups edges by their bundle key (`resolveEdgeBundleKey`), keeping pairs with `EDGE_BUNDLE_MIN_SIZE` edges. */
export function groupEdgeBundles(keys: ReadonlyArray<string | null>): EdgeBundleIndex {
  const membersByKey = new Map<string, number[]>();
  for (let idx = 0; idx < keys.length; idx++) {
    const key = keys[idx];
    if (key === null || key === undefined) continue;
    const members = membersByKey.get(key);
    if (members) {
      members.push(idx);
    } else {
      membersByKey.set(key, [idx]);
    }
  }
  const bundleIdxByEdge = new Int32Array(keys.length).fill(-1);
  const bundles: EdgeBundle[] = [];
  for (const [key, members] of membersByKey) {
    if (members.length < EDGE_BUNDLE_MIN_SIZE) continue;
    const sep = key.indexOf(KEY_SEPARATOR);
    for (const idx of members) bundleIdxByEdge[idx] = bundles.length;
    bundles.push({ caseA: key.slice(0, sep), caseB: key.slice(sep + 1), members });
  }
  return { bundles, bundleIdxByEdge };
}

/**
 * A bundle's trunk: the centroid of its members' ends in each document (`a*` in `caseA`, `b*` in
 * `caseB`; 3D passes the arch crown as z). Built per geometry change with the accumulator functions.
 */
export interface EdgeBundleTrunk {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  /** Members present (placed and not faded out at the scrubber). */
  count: number;
  /** 0..1: how far members may bundle, from the trunk's length and how compact each side's ends are. */
  strength: number;
  sumA: [number, number, number, number];
  sumB: [number, number, number, number];
}

export function createEdgeBundleTrunk(): EdgeBundleTrunk {
  return {
    ax: 0,
    ay: 0,
    az: 0,
    bx: 0,
    by: 0,
    bz: 0,
    count: 0,
    strength: 0,
    sumA: [0, 0, 0, 0],
    sumB: [0, 0, 0, 0],
  };
}

export function resetEdgeBundleTrunk(trunk: EdgeBundleTrunk): void {
  trunk.count = 0;
  trunk.strength = 0;
  trunk.sumA.fill(0);
  trunk.sumB.fill(0);
}

/** Adds one member's ends: `(ax, ay, az)` in `caseA`, `(bx, by, bz)` in `caseB`. */
export function addEdgeBundleEnds(
  trunk: EdgeBundleTrunk,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): void {
  trunk.count += 1;
  trunk.sumA[0] += ax;
  trunk.sumA[1] += ay;
  trunk.sumA[2] += az;
  trunk.sumA[3] += ax * ax + ay * ay + az * az;
  trunk.sumB[0] += bx;
  trunk.sumB[1] += by;
  trunk.sumB[2] += bz;
  trunk.sumB[3] += bx * bx + by * by + bz * bz;
}

/** Turns the sums into the two centroids and the bundling strength. */
export function finalizeEdgeBundleTrunk(trunk: EdgeBundleTrunk): void {
  const n = trunk.count;
  if (n === 0) {
    trunk.strength = 0;
    return;
  }
  const [sax, say, saz, saSq] = trunk.sumA;
  const [sbx, sby, sbz, sbSq] = trunk.sumB;
  trunk.ax = sax / n;
  trunk.ay = say / n;
  trunk.az = saz / n;
  trunk.bx = sbx / n;
  trunk.by = sby / n;
  trunk.bz = sbz / n;
  const varA = Math.max(0, saSq / n - (trunk.ax ** 2 + trunk.ay ** 2 + trunk.az ** 2));
  const varB = Math.max(0, sbSq / n - (trunk.bx ** 2 + trunk.by ** 2 + trunk.bz ** 2));
  const len = Math.hypot(trunk.bx - trunk.ax, trunk.by - trunk.ay, trunk.bz - trunk.az);
  const spread = Math.sqrt(Math.max(varA, varB));
  trunk.strength =
    n < EDGE_BUNDLE_MIN_SIZE
      ? 0
      : (1 - smoothstep01(COMPACT_FULL, COMPACT_NONE, spread / Math.max(len, 1e-3))) *
        smoothstep01(TRUNK_LEN_NONE, TRUNK_LEN_FULL, len);
}

/** A trunk from a list of member ends, for tests and one-off callers. */
export function computeEdgeBundleTrunk(
  ends: ReadonlyArray<{ a: readonly [number, number, number]; b: readonly [number, number, number] }>,
): EdgeBundleTrunk {
  const trunk = createEdgeBundleTrunk();
  for (const { a, b } of ends) addEdgeBundleEnds(trunk, a[0], a[1], a[2], b[0], b[1], b[2]);
  finalizeEdgeBundleTrunk(trunk);
  return trunk;
}

/** An edge is in focus, and leaves its trunk, while either end is selected, hovered or spotlit. */
export function isEdgeBundleFocus(
  profile: Pick<CanvasEdgeHighlightProfileResult, "isDirectSelected" | "isDirectHovered" | "anyInSpotlight">,
  hasActiveSpotlight: boolean,
): boolean {
  return (
    profile.isDirectSelected || profile.isDirectHovered || (hasActiveSpotlight && profile.anyInSpotlight)
  );
}

/** How far a member should sit on its trunk: none in focus or at the `full` edge intensity. */
export function resolveEdgeBundleTargetMix(
  strength: number,
  isFocused: boolean,
  edgeIntensity: EdgeIntensityMode,
): number {
  if (isFocused || edgeIntensity === "full") return 0;
  return Math.max(0, Math.min(1, strength));
}

/** Eases a member's mix toward its target; an edge seen for the first time starts there. */
export function stepEdgeBundleMix(prev: number | undefined, target: number): number {
  if (prev === undefined) return target;
  const next = prev + (target - prev) * EDGE_BUNDLE_MIX_RATE;
  return Math.abs(next - target) < 1e-3 ? target : next;
}

export interface EdgeBundleControls {
  c1x: number;
  c1y: number;
  c1z: number;
  c2x: number;
  c2y: number;
  c2z: number;
}

export function createEdgeBundleControls(): EdgeBundleControls {
  return { c1x: 0, c1y: 0, c1z: 0, c2x: 0, c2y: 0, c2z: 0 };
}

/**
 * Writes a member's control points on its trunk into `out`. Each sits `EDGE_BUNDLE_CONTROL_T` of the
 * way along the trunk from its own end's side and mirrors `EDGE_BUNDLE_PINCH` of that end's offset
 * from the side's centroid across the trunk axis, so members converge mid-trunk however their ends are
 * spread. z interpolates the side centroids; the 3D pass adds its arch lift.
 */
export function computeEdgeBundleControls(
  trunk: EdgeBundleTrunk,
  sourceOnA: boolean,
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  out: EdgeBundleControls,
): EdgeBundleControls {
  const psx = sourceOnA ? trunk.ax : trunk.bx;
  const psy = sourceOnA ? trunk.ay : trunk.by;
  const psz = sourceOnA ? trunk.az : trunk.bz;
  const ptx = sourceOnA ? trunk.bx : trunk.ax;
  const pty = sourceOnA ? trunk.by : trunk.ay;
  const ptz = sourceOnA ? trunk.bz : trunk.az;
  const dx = ptx - psx;
  const dy = pty - psy;
  const len = Math.hypot(dx, dy);
  const nx = len > 1e-6 ? -dy / len : 0;
  const ny = len > 1e-6 ? dx / len : 0;
  const sourceOffset = (sx - psx) * nx + (sy - psy) * ny;
  const targetOffset = (tx - ptx) * nx + (ty - pty) * ny;
  out.c1x = psx + dx * EDGE_BUNDLE_CONTROL_T - nx * sourceOffset * EDGE_BUNDLE_PINCH;
  out.c1y = psy + dy * EDGE_BUNDLE_CONTROL_T - ny * sourceOffset * EDGE_BUNDLE_PINCH;
  out.c1z = psz + (ptz - psz) * EDGE_BUNDLE_CONTROL_T;
  out.c2x = ptx - dx * EDGE_BUNDLE_CONTROL_T - nx * targetOffset * EDGE_BUNDLE_PINCH;
  out.c2y = pty - dy * EDGE_BUNDLE_CONTROL_T - ny * targetOffset * EDGE_BUNDLE_PINCH;
  out.c2z = ptz - (ptz - psz) * EDGE_BUNDLE_CONTROL_T;
  return out;
}

/**
 * Pushes 2D bundle control points out along their ports' normals until the member leaves its source
 * port and enters its target port by `EDGE_BUNDLE_PORT_REACH`, so a bundled edge never starts back
 * through its own card.
 */
export function applyEdgeBundlePortReach2D(
  out: EdgeBundleControls,
  sx: number,
  sy: number,
  sourceNormal: readonly [number, number] | undefined,
  tx: number,
  ty: number,
  targetNormal: readonly [number, number] | undefined,
): EdgeBundleControls {
  if (sourceNormal) {
    const len = Math.hypot(sourceNormal[0], sourceNormal[1]);
    if (len >= PORT_NORMAL_MIN) {
      const nx = sourceNormal[0] / len;
      const ny = sourceNormal[1] / len;
      const deficit = EDGE_BUNDLE_PORT_REACH - ((out.c1x - sx) * nx + (out.c1y - sy) * ny);
      if (deficit > 0) {
        out.c1x += nx * deficit;
        out.c1y += ny * deficit;
      }
    }
  }
  if (targetNormal) {
    const len = Math.hypot(targetNormal[0], targetNormal[1]);
    if (len >= PORT_NORMAL_MIN) {
      const nx = targetNormal[0] / len;
      const ny = targetNormal[1] / len;
      const deficit = EDGE_BUNDLE_PORT_REACH - ((out.c2x - tx) * nx + (out.c2y - ty) * ny);
      if (deficit > 0) {
        out.c2x += nx * deficit;
        out.c2y += ny * deficit;
      }
    }
  }
  return out;
}

/** A count badge where a bundle's resting members meet, in the edge pass's coordinates. */
export interface EdgeBundleBadge {
  x: number;
  y: number;
  count: number;
  alpha: number;
  /** Index into `SceneStatic.edgeBundles` (set by `collectEdgeBundleBadges`). */
  bundleIdx?: number;
  /** True while the pointer hovers this badge (badge stays anchored while members fan out). */
  isHovered?: boolean;
  /** True when every visible member of the bundle sits outside the active document scope. */
  isDimmed?: boolean;
}

export interface CollectEdgeBundleBadgesOptions {
  /** Bundle index currently hovered by the pointer (`-1` or `undefined` when none). */
  hoveredBundleIdx?: number;
  /** World-space anchor holding the hovered badge steady while its members peel out. */
  hoveredAnchor?: { readonly x: number; readonly y: number } | null;
  /** Fallback world-space trunk midpoints indexed by `bundleIdx`. */
  fallbackAnchors?: ReadonlyArray<{ readonly x: number; readonly y: number } | undefined>;
}

/** Per-frame tallies behind the badges: module-level in each edge pass and reused. */
export interface EdgeBundleFrame {
  size: number;
  peeled: Int32Array;
  samples: Int32Array;
  sumX: Float64Array;
  sumY: Float64Array;
  maxMidAlpha: Float32Array;
  anyLit: Uint8Array;
}

export function createEdgeBundleFrame(): EdgeBundleFrame {
  return {
    size: 0,
    peeled: new Int32Array(0),
    samples: new Int32Array(0),
    sumX: new Float64Array(0),
    sumY: new Float64Array(0),
    maxMidAlpha: new Float32Array(0),
    anyLit: new Uint8Array(0),
  };
}

/** Clears the tallies for `bundleCount` bundles, growing the arrays when needed. */
export function beginEdgeBundleFrame(frame: EdgeBundleFrame, bundleCount: number): EdgeBundleFrame {
  if (frame.peeled.length < bundleCount) {
    const capacity = Math.max(bundleCount, frame.peeled.length * 2, 8);
    frame.peeled = new Int32Array(capacity);
    frame.samples = new Int32Array(capacity);
    frame.sumX = new Float64Array(capacity);
    frame.sumY = new Float64Array(capacity);
    frame.maxMidAlpha = new Float32Array(capacity);
    frame.anyLit = new Uint8Array(capacity);
  } else {
    frame.peeled.fill(0, 0, bundleCount);
    frame.samples.fill(0, 0, bundleCount);
    frame.sumX.fill(0, 0, bundleCount);
    frame.sumY.fill(0, 0, bundleCount);
    frame.maxMidAlpha.fill(0, 0, bundleCount);
    frame.anyLit.fill(0, 0, bundleCount);
  }
  frame.size = bundleCount;
  return frame;
}

/** Counts a member that has left its trunk this frame (mix at or below `EDGE_BUNDLE_BADGE_MIX`). */
export function noteEdgeBundlePeeled(frame: EdgeBundleFrame, bundleIdx: number): void {
  frame.peeled[bundleIdx] += 1;
}

/** Records a visible resting member's curve midpoint and its wire's mid alpha. */
export function noteEdgeBundleMember(
  frame: EdgeBundleFrame,
  bundleIdx: number,
  midX: number,
  midY: number,
  midAlpha: number,
  isDimmed: boolean,
): void {
  frame.samples[bundleIdx] += 1;
  frame.sumX[bundleIdx] += midX;
  frame.sumY[bundleIdx] += midY;
  frame.maxMidAlpha[bundleIdx] = Math.max(frame.maxMidAlpha[bundleIdx], midAlpha);
  if (!isDimmed) frame.anyLit[bundleIdx] = 1;
}

/** A badge stays legible over a quiet wire, and dims with its edges when they are outside the active file. */
export function resolveEdgeBundleBadgeAlpha(maxMidAlpha: number, allDimmed: boolean): number {
  const alpha = Math.min(0.85, 0.3 + maxMidAlpha * 1.5);
  return allDimmed ? alpha * 0.55 : alpha;
}

/**
 * Writes one badge per bundle that still has `EDGE_BUNDLE_MIN_SIZE` resting members and at least one
 * of them on screen into `out` (reusing its objects): the count is the present members minus those that
 * left the trunk, the position the mean of the visible resting members' midpoints.
 * A hovered bundle badge stays anchored at its trunk position while its members fan out.
 */
export function collectEdgeBundleBadges(
  frame: EdgeBundleFrame,
  trunks: ReadonlyArray<EdgeBundleTrunk>,
  out: EdgeBundleBadge[],
  options?: CollectEdgeBundleBadgesOptions,
): EdgeBundleBadge[] {
  const hoveredIdx = options?.hoveredBundleIdx ?? -1;
  let n = 0;
  for (let idx = 0; idx < frame.size; idx++) {
    const trunk = trunks[idx];
    if (!trunk) continue;
    const isHovered = idx === hoveredIdx;
    const samples = frame.samples[idx]!;
    if (isHovered) {
      if (trunk.count < EDGE_BUNDLE_MIN_SIZE || trunk.strength <= 1e-3) continue;
      const anchor =
        options?.hoveredAnchor ??
        (samples > 0
          ? { x: frame.sumX[idx]! / samples, y: frame.sumY[idx]! / samples }
          : options?.fallbackAnchors?.[idx]);
      if (!anchor) continue;
      let badge = out[n];
      if (!badge) {
        badge = { x: 0, y: 0, count: 0, alpha: 0 };
        out[n] = badge;
      }
      badge.x = anchor.x;
      badge.y = anchor.y;
      badge.count = trunk.count;
      badge.alpha = 0.96;
      badge.bundleIdx = idx;
      badge.isHovered = true;
      badge.isDimmed = false;
      n += 1;
      continue;
    }
    if (samples === 0) continue;
    const count = trunk.count - frame.peeled[idx]!;
    if (count < EDGE_BUNDLE_MIN_SIZE) continue;
    let badge = out[n];
    if (!badge) {
      badge = { x: 0, y: 0, count: 0, alpha: 0 };
      out[n] = badge;
    }
    badge.x = frame.sumX[idx]! / samples;
    badge.y = frame.sumY[idx]! / samples;
    badge.count = count;
    badge.alpha = resolveEdgeBundleBadgeAlpha(frame.maxMidAlpha[idx]!, frame.anyLit[idx] === 0);
    badge.bundleIdx = idx;
    badge.isHovered = false;
    badge.isDimmed = frame.anyLit[idx] === 0;
    n += 1;
  }
  out.length = n;
  return out;
}
