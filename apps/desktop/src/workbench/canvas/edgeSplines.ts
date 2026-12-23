// Obstacle-aware 2D edge splines and elevated 3D edge arches.
import type { LayoutAlgorithmId } from "../core/types.ts";
import {
  computeLayoutAwareSoftSpline,
  segmentIntersectsCardBox2D,
  smoothMinScalar,
  smoothstep01,
} from "../layout/layoutGeometry.ts";
import type { EdgePortBlend2D, PortSide2D } from "../layout/layoutTypes.ts";
import type {
  CardObstacleBox2D,
  EdgeArchState3D,
  EdgeSplineOffsets2D,
  EdgeSplineSolveMemo2D,
  EdgeSplineSolveMemo3D,
  SculptureObstacle3D,
} from "./canvasTypes.ts";
import { evalCubicBezier } from "./drawPrimitives.ts";

/** Per-frame wall-clock budget (ms) for solving unsettled visible edge routes. */
export const ROUTE_BUDGET_MS = 3;

let routeBudgetOverrideMs: number | null = null;
let edgeRoutingObstacleCheckCount = 0;

export function getEffectiveRouteBudgetMs(): number {
  return routeBudgetOverrideMs !== null ? routeBudgetOverrideMs : ROUTE_BUDGET_MS;
}

export function setRouteBudgetMsForTest(budgetMs: number | null): void {
  routeBudgetOverrideMs = budgetMs;
}

export function getEdgeRoutingObstacleCheckCount(): number {
  return edgeRoutingObstacleCheckCount;
}

export function resetEdgeRoutingObstacleCheckCount(): void {
  edgeRoutingObstacleCheckCount = 0;
}


/**
 * Smoothly damps 3D world-space arch parameters (`archLiftZ` and `lateralShift`) across frames
 * with both exponential smoothing and bounded per-frame velocity so 3D light-threads never flash
 * or snap when sculptures are dragged or when layout algorithms switch.
 */
export function stepEdgeSplineOffsets3D(
  prev: EdgeArchState3D | undefined,
  target: EdgeArchState3D,
  dtSeconds = 1 / 60,
): EdgeArchState3D {
  if (
    !prev ||
    !Number.isFinite(prev.archLiftZ) ||
    !Number.isFinite(prev.lateralShift)
  ) {
    return {
      archLiftZ: target.archLiftZ,
      lateralShift: target.lateralShift,
    };
  }
  const dt = Math.max(1 / 240, Math.min(0.08, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const alpha = 1 - Math.exp(-dt * 14);
  const maxLiftStep = 340 * dt;
  const maxLatStep = 300 * dt;

  const rawLiftDelta = (target.archLiftZ - prev.archLiftZ) * alpha;
  const clampedLiftDelta = Math.max(-maxLiftStep, Math.min(maxLiftStep, rawLiftDelta));
  const rawLatDelta = (target.lateralShift - prev.lateralShift) * alpha;
  const clampedLatDelta = Math.max(-maxLatStep, Math.min(maxLatStep, rawLatDelta));

  return {
    archLiftZ: prev.archLiftZ + clampedLiftDelta,
    lateralShift: prev.lateralShift + clampedLatDelta,
  };
}

export interface ElevatedArch3DSolveParams {
  sourceId: string;
  targetId: string;
  sWx: number;
  sWy: number;
  sWz: number;
  sScale3d?: number;
  sCrownTopZ?: number;
  tWx: number;
  tWy: number;
  tWz: number;
  tScale3d?: number;
  tCrownTopZ?: number;
  algo: LayoutAlgorithmId;
  isCrossDoc?: boolean;
  backboneWeight?: number;
  obstacles3d?: ReadonlyArray<SculptureObstacle3D>;
  prevState?: EdgeArchState3D;
}

/**
 * Highest arch lift above the crown chord for an edge on the tabletop (both ends on the floor). Long and
 * cross-document arches used to tower over the scene; past this height an obstacle is passed by the
 * lateral shift instead. A volumetric span (an end lifted off the floor) is not capped.
 */
export const ARCH_LIFT_MAX_Z = 60;

/**
 * Solves the target 3D world-space arch lift and lateral shift (`EdgeArchState3D`) for one 3D edge
 * against intermediate sculpture obstacles.
 */
/** An arch's lift before obstacle clearance: disciplined low-profile curve hugging the architectural skyline. */
export function computeBaseArchLift3D(worldDist: number, backboneWeight = 0, isCrossDoc = false): number {
  return 18 + backboneWeight * 10 + (isCrossDoc ? 8 : 0) + Math.min(26, worldDist * 0.042);
}

/**
 * Lift of a bundle trunk's arch above its crowns: at least a cross-document arch over the trunk's span
 * and as high as its highest member, so it clears what they clear (members on the tabletop are already
 * under `ARCH_LIFT_MAX_Z`); eased over steep spans like any arch.
 */
export function resolveBundleTrunkArchLift3D(
  spanDist: number,
  dCrownWz: number,
  memberLiftMax: number,
): number {
  const lift = Math.max(computeBaseArchLift3D(spanDist, 0, true), memberLiftMax);
  return lift * (1 - smoothstep01(36, 110, Math.abs(dCrownWz)) * 0.52);
}

export function solve3DElevatedArchTarget(params: ElevatedArch3DSolveParams): EdgeArchState3D {
  const sScale = params.sScale3d ?? 1.0;
  const tScale = params.tScale3d ?? 1.0;
  const sCrownWz = params.sWz + (params.sCrownTopZ ?? 32) * sScale;
  const tCrownWz = params.tWz + (params.tCrownTopZ ?? 32) * tScale;

  const dWx = params.tWx - params.sWx;
  const dWy = params.tWy - params.sWy;
  const worldDist = Math.hypot(dWx, dWy);
  const nx = worldDist > 1e-3 ? -dWy / worldDist : 0;
  const ny = worldDist > 1e-3 ? dWx / worldDist : -1;

  const baseArchLiftZ = computeBaseArchLift3D(worldDist, params.backboneWeight ?? 0, params.isCrossDoc);
  const isVolumetricSpan =
    Math.abs(tCrownWz - sCrownWz) > 36 || Math.abs(params.sWz) > 20 || Math.abs(params.tWz) > 20;
  const baseLateralShift =
    params.algo === "radial_hub" ? Math.min(36, worldDist * 0.075) : 0;

  let targetArchLiftZ = baseArchLiftZ;
  let targetLateralShift = baseLateralShift;

  if (params.obstacles3d && params.obstacles3d.length > 0 && worldDist > 24) {
    const prevLat = params.prevState?.lateralShift ?? baseLateralShift;
    for (const ob of params.obstacles3d) {
      if (ob.id === params.sourceId || ob.id === params.targetId) continue;
      edgeRoutingObstacleCheckCount += 1;
      const tProj =
        ((ob.wx - params.sWx) * dWx + (ob.wy - params.sWy) * dWy) / (worldDist * worldDist);
      const longW =
        smoothstep01(0.04, 0.22, tProj) * (1 - smoothstep01(0.78, 0.96, tProj));
      if (longW <= 1e-4) continue;

      const cx = params.sWx + dWx * tProj;
      const cy = params.sWy + dWy * tProj;
      const perpDist = Math.hypot(ob.wx - cx, ob.wy - cy);
      const obScale = ob.scale3d ?? 1.0;
      const clearRadius = 88 * obScale;
      if (perpDist >= clearRadius) continue;

      const u = Math.max(0, 1 - perpDist / clearRadius);
      const radW = u * u * (3 - 2 * u);

      const obCrownWz = ob.wz + 42 * obScale;
      const chordWz = sCrownWz + (tCrownWz - sCrownWz) * tProj;
      const zProxW = isVolumetricSpan
        ? 1 - smoothstep01(48, 128, Math.abs(obCrownWz - chordWz))
        : 1.0;
      if (zProxW <= 1e-4) continue;
      const obsW = longW * radW * zProxW;

      const extraClearanceZ = Math.max(0, obCrownWz - chordWz) + 56;
      const neededLift = baseArchLiftZ + obsW * extraClearanceZ;
      targetArchLiftZ = Math.max(targetArchLiftZ, neededLift);

      const signedSide = (ob.wx - cx) * nx + (ob.wy - cy) * ny;
      const hystBias =
        Math.abs(prevLat) > 1.5
          ? -Math.sign(prevLat) *
            Math.min(10, Math.abs(prevLat) * 0.28) *
            (1 - smoothstep01(4, 24, Math.abs(signedSide)))
          : 0;
      const pushShift =
        -Math.tanh((signedSide + hystBias) / 14) * clearRadius * 0.54 * obsW;
      if (Math.abs(pushShift) > Math.abs(targetLateralShift)) {
        targetLateralShift = pushShift;
      }
    }
  }

  return {
    archLiftZ: isVolumetricSpan
      ? targetArchLiftZ
      : Math.min(targetArchLiftZ, ARCH_LIFT_MAX_Z),
    lateralShift: targetLateralShift,
  };
}

/**
 * World-space control points of a bundle trunk (`edgeBundling.ts`, z already lifted) and how far an
 * arch blends onto them.
 */
export interface ArchBundleBlend3D {
  c1x: number;
  c1y: number;
  c1z: number;
  c2x: number;
  c2y: number;
  c2z: number;
  mix: number;
}

export interface ProjectedArch3D {
  startX: number;
  startY: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  endX: number;
  endY: number;
  archLiftZ: number;
  lateralShift: number;
}

export interface ArchEndpoints3D {
  sWx: number;
  sWy: number;
  sWz: number;
  sScale3d?: number;
  sCrownTopZ?: number;
  tWx: number;
  tWy: number;
  tWz: number;
  tScale3d?: number;
  tCrownTopZ?: number;
}

export interface WorldArch3D {
  sx: number; sy: number; sz: number; sourceBaseZ: number;
  tx: number; ty: number; tz: number; targetBaseZ: number;
  c1x: number; c1y: number; c1z: number;
  c2x: number; c2y: number; c2z: number;
  vertSpanMix: number;
}

export function createWorldArch3D(): WorldArch3D {
  return {
    sx: 0, sy: 0, sz: 0, sourceBaseZ: 0, tx: 0, ty: 0, tz: 0, targetBaseZ: 0,
    c1x: 0, c1y: 0, c1z: 0, c2x: 0, c2y: 0, c2z: 0, vertSpanMix: 0,
  };
}

/** Shared control geometry before either the CPU or the GL camera projects it. */
export function buildWorldArch3D(
  params: ArchEndpoints3D,
  smoothedState: EdgeArchState3D,
  bundle: ArchBundleBlend3D | undefined,
  out: WorldArch3D,
): void {
  const sScale = params.sScale3d ?? 1.0;
  const tScale = params.tScale3d ?? 1.0;
  const sCrownWz = params.sWz + (params.sCrownTopZ ?? 32) * sScale;
  const tCrownWz = params.tWz + (params.tCrownTopZ ?? 32) * tScale;

  const dWx = params.tWx - params.sWx;
  const dWy = params.tWy - params.sWy;
  const worldDist = Math.hypot(dWx, dWy);
  const nx = worldDist > 1e-3 ? -dWy / worldDist : 0;
  const ny = worldDist > 1e-3 ? dWx / worldDist : -1;

  const archLiftZ = smoothedState.archLiftZ;
  const lateralShift = smoothedState.lateralShift;
  const dWz = tCrownWz - sCrownWz;
  const vertSpanMix = smoothstep01(36, 110, Math.abs(dWz));
  const effArchLift = archLiftZ * (1 - vertSpanMix * 0.52);

  const ownC1Wx = params.sWx + dWx * 0.33 + nx * lateralShift;
  const ownC1Wy = params.sWy + dWy * 0.33 + ny * lateralShift;
  const ownC1Wz = sCrownWz + dWz * (0.33 - vertSpanMix * 0.05) + effArchLift;

  const ownC2Wx = params.sWx + dWx * 0.67 + nx * lateralShift;
  const ownC2Wy = params.sWy + dWy * 0.67 + ny * lateralShift;
  const ownC2Wz = sCrownWz + dWz * (0.67 + vertSpanMix * 0.05) + effArchLift;

  const mix = bundle ? Math.max(0, Math.min(1, bundle.mix)) : 0;
  const c1Wx = bundle ? ownC1Wx + (bundle.c1x - ownC1Wx) * mix : ownC1Wx;
  const c1Wy = bundle ? ownC1Wy + (bundle.c1y - ownC1Wy) * mix : ownC1Wy;
  const c1Wz = bundle ? ownC1Wz + (bundle.c1z - ownC1Wz) * mix : ownC1Wz;
  const c2Wx = bundle ? ownC2Wx + (bundle.c2x - ownC2Wx) * mix : ownC2Wx;
  const c2Wy = bundle ? ownC2Wy + (bundle.c2y - ownC2Wy) * mix : ownC2Wy;
  const c2Wz = bundle ? ownC2Wz + (bundle.c2z - ownC2Wz) * mix : ownC2Wz;

  out.sx = params.sWx;
  out.sy = params.sWy;
  out.sz = sCrownWz;
  out.sourceBaseZ = params.sWz;
  out.tx = params.tWx;
  out.ty = params.tWy;
  out.tz = tCrownWz;
  out.targetBaseZ = params.tWz;
  out.c1x = c1Wx;
  out.c1y = c1Wy;
  out.c1z = c1Wz;
  out.c2x = c2Wx;
  out.c2y = c2Wy;
  out.c2z = c2Wz;
  out.vertSpanMix = vertSpanMix;
}

type ArchProjection = (wx: number, wy: number, wz: number) => { x: number; y: number };

/** Endpoints are already projected by the node pass. Keep the matching
 * shader clamp in edge.vert.glsl.ts in sync with this screen-space bend. */
export function projectArchControls3D(
  world: WorldArch3D,
  projectPoint: ArchProjection,
  projected: ProjectedArch3D,
): void {
  const { startY, endY } = projected;
  const { vertSpanMix } = world;
  const c1Pt = projectPoint(world.c1x, world.c1y, world.c1z);
  const c2Pt = projectPoint(world.c2x, world.c2y, world.c2z);

  const chordY1 = startY + (endY - startY) * 0.33;
  const chordY2 = startY + (endY - startY) * 0.67;
  const clampedC1y = smoothMinScalar(c1Pt.y, chordY1 - 12, 8);
  const clampedC2y = smoothMinScalar(c2Pt.y, chordY2 - 12, 8);

  projected.c1x = c1Pt.x;
  projected.c1y = clampedC1y + (c1Pt.y - clampedC1y) * vertSpanMix;
  projected.c2x = c2Pt.x;
  projected.c2y = clampedC2y + (c2Pt.y - clampedC2y) * vertSpanMix;
}

export function project3DElevatedArchSpline(
  params: ArchEndpoints3D & { projectPoint: ArchProjection },
  smoothedState: EdgeArchState3D,
  bundle?: ArchBundleBlend3D,
  projected?: ProjectedArch3D,
): ProjectedArch3D {
  const world = createWorldArch3D();
  buildWorldArch3D(params, smoothedState, bundle, world);
  if (!projected) {
    const start = params.projectPoint(world.sx, world.sy, world.sz);
    const end = params.projectPoint(world.tx, world.ty, world.tz);
    projected = {
      startX: start.x, startY: start.y, endX: end.x, endY: end.y,
      c1x: 0, c1y: 0, c2x: 0, c2y: 0, archLiftZ: 0, lateralShift: 0,
    };
  }
  projectArchControls3D(world, params.projectPoint, projected);
  projected.archLiftZ = smoothedState.archLiftZ;
  projected.lateralShift = smoothedState.lateralShift;
  return projected;
}

/**
 * Computes a perspective-correct 3D elevated arch spline between two 3D node sculpture crowns:
 * - Constructs control points in 3D world space `(wx, wy, wz + archLiftZ)` and projects them through
 *   the active 3D camera rig so arches rotate and foreshorten naturally across all camera yaw/pitch angles
 *   and across all 4 layout algorithms (`dag_layered`, `chronological`, `radial_hub`, `compact_matrix`).
 * - Uses C1-continuous `smoothstep` longitudinal and radial clearance windows plus hysteresis-stabilized
 *   `tanh` lateral repulsion so intermediate 3D sculptures never trigger 1-frame step jumps or left/right flips.
 */
export function compute3DElevatedArchSpline(
  params: ElevatedArch3DSolveParams & {
    dtSeconds?: number;
    projectPoint: (wx: number, wy: number, wz: number) => { x: number; y: number };
  },
): {
  startX: number;
  startY: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  endX: number;
  endY: number;
  archLiftZ: number;
  lateralShift: number;
} {
  const target = solve3DElevatedArchTarget(params);
  const smoothedState = params.prevState
    ? stepEdgeSplineOffsets3D(params.prevState, target, params.dtSeconds ?? 1 / 60)
    : target;
  return project3DElevatedArchSpline(params, smoothedState);
}

/**
 * Smoothly damps 2D cubic Bezier control-point offsets relative to the live endpoint ports:
 * `dC1 = (c1x - sx, c1y - sy)` and `dC2 = (c2x - tx, c2y - ty)`.
 * - Because offsets are stored relative to `(sx, sy)` and `(tx, ty)`, rigid translations (e.g. dragging
 *   a node, territory, or counterfactual swimlane) keep ports 100% locked to the moving cards with zero
 *   rubber-band lag.
 * - Any curve deflection or obstacle-avoidance arch change is smoothed over time via exponential damping
 *   plus a per-frame deflection velocity cap so edges never flash or snap to a new position in 1 frame.
 */
export function stepEdgeSplineOffsets2D(
  prev: EdgeSplineOffsets2D | undefined,
  endpoints: { sx: number; sy: number; tx: number; ty: number },
  targetCtrl: { c1x: number; c1y: number; c2x: number; c2y: number },
  dtSeconds = 1 / 60,
): {
  dC1x: number;
  dC1y: number;
  dC2x: number;
  dC2y: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
} {
  const targetDC1x = targetCtrl.c1x - endpoints.sx;
  const targetDC1y = targetCtrl.c1y - endpoints.sy;
  const targetDC2x = targetCtrl.c2x - endpoints.tx;
  const targetDC2y = targetCtrl.c2y - endpoints.ty;

  if (
    !prev ||
    !Number.isFinite(prev.dC1x) ||
    !Number.isFinite(prev.dC1y) ||
    !Number.isFinite(prev.dC2x) ||
    !Number.isFinite(prev.dC2y)
  ) {
    return {
      dC1x: targetDC1x,
      dC1y: targetDC1y,
      dC2x: targetDC2x,
      dC2y: targetDC2y,
      c1x: targetCtrl.c1x,
      c1y: targetCtrl.c1y,
      c2x: targetCtrl.c2x,
      c2y: targetCtrl.c2y,
    };
  }

  const dt = Math.max(1 / 240, Math.min(0.08, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const alpha = 1 - Math.exp(-dt * 14);
  const maxStep = 520 * dt;

  const stepComponent = (prevVal: number, targetVal: number): number => {
    const rawDelta = (targetVal - prevVal) * alpha;
    const clampedDelta = Math.max(-maxStep, Math.min(maxStep, rawDelta));
    return prevVal + clampedDelta;
  };

  const dC1x = stepComponent(prev.dC1x, targetDC1x);
  const dC1y = stepComponent(prev.dC1y, targetDC1y);
  const dC2x = stepComponent(prev.dC2x, targetDC2x);
  const dC2y = stepComponent(prev.dC2y, targetDC2y);

  return {
    dC1x,
    dC1y,
    dC2x,
    dC2y,
    c1x: endpoints.sx + dC1x,
    c1y: endpoints.sy + dC1y,
    c2x: endpoints.tx + dC2x,
    c2y: endpoints.ty + dC2y,
  };
}

/**
 * Tests whether a 2D cubic Bezier curve `(sx, sy) .. (tx, ty)` passes through a 2D node card's bounding box.
 * - For intermediate third-party cards (`isEndpoint = false`), checks the entire curve (`t in [0, 1]`)
 *   against the card box expanded by `(padX, padY)`.
 * - For the edge's own source/target endpoint cards (`isEndpoint = true`), checks the interior parameter span
 *   (`t in [0.125, 0.875]`) against the slightly inset card interior so port attachment at `t = 0` / `t = 1`
 *   is permitted while curves folding back through the card body are detected.
 */
export function doesCubicBezierIntersectCardBox2D(
  spline: {
    sx: number;
    sy: number;
    c1x: number;
    c1y: number;
    c2x: number;
    c2y: number;
    tx: number;
    ty: number;
  },
  box: { x: number; y: number; w: number; h: number },
  isEndpoint = false,
  padX = 6,
  padY = 8,
): boolean {
  const rx = isEndpoint ? box.x + 3 : box.x - padX;
  const ry = isEndpoint ? box.y + 2 : box.y - padY;
  const rw = isEndpoint ? Math.max(4, box.w - 6) : box.w + padX * 2;
  const rh = isEndpoint ? Math.max(4, box.h - 4) : box.h + padY * 2;

  const steps = 16;
  const startStep = isEndpoint ? 2 : 0;
  const endStep = isEndpoint ? 14 : 16;

  let prev = evalCubicBezier(
    spline.sx,
    spline.sy,
    spline.c1x,
    spline.c1y,
    spline.c2x,
    spline.c2y,
    spline.tx,
    spline.ty,
    startStep / steps,
  );
  for (let k = startStep + 1; k <= endStep; k++) {
    const cur = evalCubicBezier(
      spline.sx,
      spline.sy,
      spline.c1x,
      spline.c1y,
      spline.c2x,
      spline.c2y,
      spline.tx,
      spline.ty,
      k / steps,
    );
    if (segmentIntersectsCardBox2D(prev.x, prev.y, cur.x, cur.y, rx, ry, rw, rh)) {
      return true;
    }
    prev = cur;
  }
  return false;
}

const reusableBezierPts2D: Array<{ x: number; y: number }> = Array.from({ length: 17 }, () => ({
  x: 0,
  y: 0,
}));

function evalCubicBezierScalar(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

/**
 * Computes obstacle-avoiding cubic Bezier control points `(c1x, c1y, c2x, c2y)` for a 2D workflow edge:
 * 1. Guarantees right-facing departure (`c1x > sx`) and left-facing arrival (`c2x < tx`) so backward or
 *    same-column edges never fold back through the source or target card's own body.
 * 2. Smoothly blends between forward S-splines, inter-row S-curves, and C-arches across `dx` and `dy`
 *    transition zones so moving a node across `dx = 24` or `|dy| = 72` never causes a hard step jump.
 * 3. Uses soft proximity cushioning and directional hysteresis (`prevOffsets`) so edges arching around
 *    an obstacle card never flip abruptly between top-arch and bottom-arch during drag or layout morphs.
 */
export function computeObstacleAware2DSpline(params: {
  sourceId: string;
  targetId: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  algo?: LayoutAlgorithmId;
  sourceSide?: PortSide2D;
  targetSide?: PortSide2D;
  obstacles?: ReadonlyArray<CardObstacleBox2D>;
  sourceBox?: CardObstacleBox2D;
  targetBox?: CardObstacleBox2D;
  outFanOffsetY?: number;
  inFanOffsetY?: number;
  prevOffsets?: EdgeSplineOffsets2D;
  /**
   * How far the ports have turned to top / bottom attachment (`resolveAdaptive2DEdgePorts`): the
   * control points leave along the blended port normals, and the fan offsets spread along the side.
   */
  portBlend?: EdgePortBlend2D;
}): { c1x: number; c1y: number; c2x: number; c2y: number } {
  const { sx, sy, tx, ty, prevOffsets } = params;
  const algo = params.algo ?? "dag_layered";
  const sourceSide: PortSide2D = params.sourceSide ?? "right";
  const outFan = params.outFanOffsetY ?? 0;
  const inFan = params.inFanOffsetY ?? 0;
  const dx = tx - sx;
  const dy = ty - sy;

  // 1. Forward S-spline branch (C1-smooth into `dx >= 36`).
  // Keep `sx < fwdC1x <= fwdC2x < tx` for every positive corridor so tight gaps never fold backward in X.
  const raw = computeLayoutAwareSoftSpline(sx, sy, tx, ty, algo, 0);
  const fwdCap = Math.max(14, Math.max(0, dx) * 0.48);
  const fwdMin = Math.min(44, fwdCap * 0.88);
  const fwdC1x = Math.max(sx + fwdMin, Math.min(sx + fwdCap, raw.c1x));
  const fwdC2x = Math.min(tx - fwdMin, Math.max(tx - fwdCap, raw.c2x));
  const fwdC1y = raw.c1y + outFan;
  const fwdC2y = raw.c2y + inFan;

  // 2. Step-back / same-column branch (smoothly blended between C-arch for small `|dy|` and inter-row S-curve for larger `|dy|`)
  const outReach = Math.max(64, Math.min(108, 60 + Math.max(0, -dx) * 0.055));
  const backC1x = sx + outReach;
  const backC2x = tx - outReach;

  const vSign = Math.tanh(dy / 20);
  const vPull = Math.max(82, Math.min(148, Math.abs(dy) * 0.70));
  const sCurveC1y = sy + vSign * vPull + outFan * 0.35;
  const sCurveC2y = ty - vSign * vPull + inFan * 0.35;

  const prevMeanDy = prevOffsets ? 0.5 * (prevOffsets.dC1y + prevOffsets.dC2y) : 0;
  const archDir =
    Math.abs(dy) < 28 && Math.abs(prevMeanDy) > 10
      ? prevMeanDy < 0
        ? -1
        : 1
      : dy > 8
        ? 1
        : -1;
  const archMag = 104;
  const cArchC1y = sy + archDir * archMag + outFan * 0.35;
  const cArchC2y = ty + archDir * archMag + inFan * 0.35;

  const sCurveMix = smoothstep01(42, 92, Math.abs(dy));
  const backC1y = cArchC1y + (sCurveC1y - cArchC1y) * sCurveMix;
  const backC2y = cArchC2y + (sCurveC2y - cArchC2y) * sCurveMix;

  const fwdMix = smoothstep01(-20, 36, dx);
  const sideC1x = backC1x + (fwdC1x - backC1x) * fwdMix;
  const sideC1y = backC1y + (fwdC1y - backC1y) * fwdMix;
  const sideC2x = backC2x + (fwdC2x - backC2x) * fwdMix;
  const sideC2y = backC2y + (fwdC2y - backC2y) * fwdMix;

  // 3. Top / bottom ports: leave and arrive along the port normals; a same-row arch (top to top) gets
  //    enough reach to clear the cards between, a column S-curve about a third of the span
  const portBackMix = params.portBlend?.backMix ?? 0;
  let baseC1x = sideC1x;
  let baseC1y = sideC1y;
  let baseC2x = sideC2x;
  let baseC2y = sideC2y;
  if (portBackMix > 0 && params.portBlend) {
    const [snx, sny] = params.portBlend.sourceNormal;
    const [tnx, tny] = params.portBlend.targetNormal;
    const reach = Math.max(56, Math.min(150, Math.hypot(dx, dy) * 0.42));
    baseC1x = sideC1x + (sx + snx * reach + outFan - sideC1x) * portBackMix;
    baseC1y = sideC1y + (sy + sny * reach - sideC1y) * portBackMix;
    baseC2x = sideC2x + (tx + tnx * reach + inFan - sideC2x) * portBackMix;
    baseC2y = sideC2y + (ty + tny * reach - sideC2y) * portBackMix;
  }

  const prevC1x = prevOffsets ? sx + prevOffsets.dC1x : baseC1x;
  const prevC1y = prevOffsets ? sy + prevOffsets.dC1y : baseC1y;
  const prevC2x = prevOffsets ? tx + prevOffsets.dC2x : baseC2x;
  const prevC2y = prevOffsets ? ty + prevOffsets.dC2y : baseC2y;
  const prevDeflectionMag = prevOffsets
    ? Math.hypot(prevC1y - baseC1y, prevC2y - baseC2y) +
      0.45 * Math.hypot(prevC1x - baseC1x, prevC2x - baseC2x)
    : 0;

  const allObstacles = params.obstacles ?? [];
  const sBox = params.sourceBox ?? allObstacles.find((b) => b.id === params.sourceId);
  const tBox = params.targetBox ?? allObstacles.find((b) => b.id === params.targetId);
  const envMinX = Math.min(sx, tx, baseC1x, baseC2x) - 132;
  const envMaxX = Math.max(sx, tx, baseC1x, baseC2x) + 132;
  const envMinY = Math.min(sy, ty, baseC1y, baseC2y) - 222;
  const envMaxY = Math.max(sy, ty, baseC1y, baseC2y) + 222;
  const prevShiftAllowanceY = Math.max(
    0,
    Math.abs(prevC1y - baseC1y) - 190,
    Math.abs(prevC2y - baseC2y) - 190,
  );
  const otherBoxes: CardObstacleBox2D[] = [];
  for (const b of allObstacles) {
    if (
      b.id === params.sourceId ||
      b.id === params.targetId ||
      b.x + b.w < envMinX ||
      b.x > envMaxX ||
      b.y + b.h < envMinY ||
      b.y > envMaxY
    ) {
      continue;
    }
    if (dx >= 48) {
      const obCenterX = b.x + b.w * 0.5;
      const obCenterY = b.y + b.h * 0.5;
      const tOb = Math.max(0, Math.min(1, (obCenterX - sx) / dx));
      const basePtY = evalCubicBezierScalar(sy, baseC1y, baseC2y, ty, tOb);
      const slopeAllowance = Math.abs(dy) * ((b.w * 0.5 + 24) / dx) * 1.35;
      const corridorHalfH = b.h * 0.5 + 224 + prevShiftAllowanceY + slopeAllowance;
      if (Math.abs(obCenterY - basePtY) > corridorHalfH) {
        continue;
      }
    }
    otherBoxes.push(b);
  }
  if (otherBoxes.length > 28 && dx >= 48) {
    otherBoxes.sort((a, b) => {
      const ta = Math.max(0, Math.min(1, (a.x + a.w * 0.5 - sx) / dx));
      const tb = Math.max(0, Math.min(1, (b.x + b.w * 0.5 - sx) / dx));
      const da = Math.abs(a.y + a.h * 0.5 - evalCubicBezierScalar(sy, baseC1y, baseC2y, ty, ta));
      const db = Math.abs(b.y + b.h * 0.5 - evalCubicBezierScalar(sy, baseC1y, baseC2y, ty, tb));
      return da - db;
    });
    otherBoxes.length = 28;
  }
  edgeRoutingObstacleCheckCount += otherBoxes.length;

  if (otherBoxes.length === 0 && !sBox && !tBox) {
    return { c1x: baseC1x, c1y: baseC1y, c2x: baseC2x, c2y: baseC2y };
  }

  const scoreCandidate = (
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
  ): { hitCount: number; penDepth: number; softProxCost: number } => {
    const minX = Math.min(sx, tx, c1x, c2x) - 24;
    const maxX = Math.max(sx, tx, c1x, c2x) + 24;
    const minY = Math.min(sy, ty, c1y, c2y) - 26;
    const maxY = Math.max(sy, ty, c1y, c2y) + 26;

    const steps = 16;
    const pts = reusableBezierPts2D;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      pts[k].x = evalCubicBezierScalar(sx, c1x, c2x, tx, t);
      pts[k].y = evalCubicBezierScalar(sy, c1y, c2y, ty, t);
    }

    let hitCount = 0;
    let penDepth = 0;
    let softProxCost = 0;

    for (const ob of otherBoxes) {
      if (ob.x + ob.w < minX || ob.x > maxX || ob.y + ob.h < minY || ob.y > maxY) {
        continue;
      }
      const rx = ob.x - 6;
      const ry = ob.y - 8;
      const rw = ob.w + 12;
      const rh = ob.h + 16;

      const srx = ob.x - 18;
      const sry = ob.y - 22;
      const srw = ob.w + 36;
      const srh = ob.h + 44;

      let hitThisBox = false;
      let maxBoxPen = 0;
      let maxSoftPen = 0;

      for (let k = 1; k <= steps; k++) {
        const p0 = pts[k - 1];
        const p1 = pts[k];
        if (segmentIntersectsCardBox2D(p0.x, p0.y, p1.x, p1.y, rx, ry, rw, rh)) {
          hitThisBox = true;
          const midY = (p0.y + p1.y) * 0.5;
          const clearUp = Math.max(0, midY - ry);
          const clearDown = Math.max(0, ry + rh - midY);
          maxBoxPen = Math.max(maxBoxPen, Math.min(clearUp, clearDown));
        } else if (segmentIntersectsCardBox2D(p0.x, p0.y, p1.x, p1.y, srx, sry, srw, srh)) {
          const midY = (p0.y + p1.y) * 0.5;
          const softUp = Math.max(0, midY - sry);
          const softDown = Math.max(0, sry + srh - midY);
          maxSoftPen = Math.max(maxSoftPen, Math.min(18, Math.min(softUp, softDown)));
        }
      }
      if (hitThisBox) {
        hitCount++;
        penDepth += 24 + maxBoxPen;
      } else if (maxSoftPen > 0) {
        softProxCost += maxSoftPen * 1.4;
      }
    }

    for (const epBox of [sBox, tBox]) {
      if (!epBox) continue;
      const rx = epBox.x + 3;
      const ry = epBox.y + 2;
      const rw = Math.max(4, epBox.w - 6);
      const rh = Math.max(4, epBox.h - 4);
      let hitEp = false;
      for (let k = 2; k <= 14; k++) {
        if (segmentIntersectsCardBox2D(pts[k - 1].x, pts[k - 1].y, pts[k].x, pts[k].y, rx, ry, rw, rh)) {
          hitEp = true;
          break;
        }
      }
      if (hitEp) {
        hitCount++;
        penDepth += 48;
      }
    }

    return { hitCount, penDepth, softProxCost };
  };

  const baseEval = scoreCandidate(baseC1x, baseC1y, baseC2x, baseC2y);
  if (baseEval.hitCount === 0 && (prevDeflectionMag < 8 || baseEval.softProxCost === 0)) {
    return { c1x: baseC1x, c1y: baseC1y, c2x: baseC2x, c2y: baseC2y };
  }

  const candidates: Array<{ c1x: number; c1y: number; c2x: number; c2y: number }> = [];

  if (prevOffsets) {
    candidates.push({ c1x: prevC1x, c1y: prevC1y, c2x: prevC2x, c2y: prevC2y });
    candidates.push({
      c1x: (prevC1x + baseC1x) * 0.5,
      c1y: (prevC1y + baseC1y) * 0.5,
      c2x: (prevC2x + baseC2x) * 0.5,
      c2y: (prevC2y + baseC2y) * 0.5,
    });
  }

  // 1. Obstacle-targeted top & bottom clearance arches (bounded to [-196, +196] to prevent extreme loops)
  const spanMinX = Math.min(sx, tx) - 80;
  const spanMaxX = Math.max(sx, tx) + 80;
  let targetedObstacleCount = 0;
  for (const ob of otherBoxes) {
    if (ob.x + ob.w < spanMinX || ob.x > spanMaxX) continue;
    const obCenterX = ob.x + ob.w * 0.5;
    const rawT = Math.abs(dx) > 24 ? (obCenterX - sx) / dx : 0.5;
    const tOb = Math.max(0.20, Math.min(0.80, rawT));
    const basePt = evalCubicBezier(sx, sy, baseC1x, baseC1y, baseC2x, baseC2y, tx, ty, tOb);
    const slopeMargin =
      Math.abs(dy) > 24 && Math.abs(dx) > 24
        ? Math.min(48, Math.abs(dy / dx) * (ob.w * 0.5))
        : 0;
    if (basePt.y < ob.y - 32 - slopeMargin || basePt.y > ob.y + ob.h + 32 + slopeMargin) {
      continue;
    }
    targetedObstacleCount += 1;
    if (targetedObstacleCount > 8) break;
    const basisSum = Math.max(0.32, 3 * tOb * (1 - tOb));

    const targetTopY = ob.y - 20;
    const targetBotY = ob.y + ob.h + 20;
    const shiftUp = Math.max(-196, Math.min(196, ((targetTopY - basePt.y) / basisSum) * 1.22));
    const shiftDown = Math.max(-196, Math.min(196, ((targetBotY - basePt.y) / basisSum) * 1.22));

    for (const shift of [shiftUp, shiftDown, shiftUp * 0.72, shiftDown * 0.72]) {
      candidates.push({
        c1x: baseC1x,
        c1y: baseC1y + shift,
        c2x: baseC2x,
        c2y: baseC2y + shift,
      });
      // Obstacle-biased asymmetric arch (stronger lift near the closer endpoint)
      const w1 = 1.24 - 0.48 * tOb;
      const w2 = 0.76 + 0.48 * tOb;
      candidates.push({
        c1x: baseC1x,
        c1y: baseC1y + shift * w1,
        c2x: baseC2x,
        c2y: baseC2y + shift * w2,
      });
    }
    // Level-crowned and endpoint-compensated ceiling & floor arches: align control points above/below
    // the obstacle's full width and compensate the drop-off side (`sy > ob.y` or `ty > ob.y`) so diagonal
    // skip-edges glide cleanly past BOTH corners with zero lopsided hump and zero corner grazing.
    if (dx > 24 && portBackMix < 0.5) {
      const archC1x = Math.max(sx + 16, Math.min(baseC1x, ob.x - 16));
      const archC2x = Math.min(tx - 16, Math.max(baseC2x, ob.x + ob.w + 16));
      const dropStartTop = Math.max(0, sy - ob.y);
      const dropEndTop = Math.max(0, ty - ob.y);
      const dropStartBot = Math.max(0, ob.y + ob.h - sy);
      const dropEndBot = Math.max(0, ob.y + ob.h - ty);
      for (const clearPad of [26, 44, 68]) {
        const ceilY = Math.min(ob.y - clearPad, Math.min(sy, ty) - 8);
        const floorY = Math.max(ob.y + ob.h + clearPad, Math.max(sy, ty) + 8);
        const compCeil1 = ceilY - Math.min(96, dropStartTop * 0.55);
        const compCeil2 = ceilY - Math.min(96, dropEndTop * 0.55);
        const compFloor1 = floorY + Math.min(96, dropStartBot * 0.55);
        const compFloor2 = floorY + Math.min(96, dropEndBot * 0.55);
        candidates.push({ c1x: baseC1x, c1y: ceilY, c2x: baseC2x, c2y: ceilY });
        candidates.push({ c1x: archC1x, c1y: compCeil1, c2x: archC2x, c2y: compCeil2 });
        candidates.push({ c1x: baseC1x, c1y: floorY, c2x: baseC2x, c2y: floorY });
        candidates.push({ c1x: archC1x, c1y: compFloor1, c2x: archC2x, c2y: compFloor2 });
      }
    }
  }

  // 2. Fine-grained bounded symmetric vertical arch ladder for smooth graduated transitions
  const archOffsets = [
    -20, 20, -36, 36, -52, 52, -68, 68, -84, 84, -102, 102, -120, 120, -138, 138, -156, 156, -174,
    174, -192, 192,
  ];
  for (const dY of archOffsets) {
    candidates.push({
      c1x: baseC1x,
      c1y: baseC1y + dY,
      c2x: baseC2x,
      c2y: baseC2y + dY,
    });
  }

  // 3. Sideways ladder for column edges on top / bottom ports: step around cards stacked between
  if (portBackMix >= 0.5) {
    for (const dX of [-60, 60, -100, 100, -140, 140, -180, 180, -220, 220, -260, 260]) {
      candidates.push({ c1x: baseC1x + dX, c1y: baseC1y, c2x: baseC2x + dX, c2y: baseC2y });
    }
  }

  // 4. Corridor S-curves and outer envelope arches for inter-row / same-column edges on side ports
  if (dx < 48 && portBackMix < 0.5) {
    const outDir = sourceSide === "left" ? -1 : 1;
    const vSignCand = dy >= 0 ? 1 : -1;
    for (const reach of [72, 98]) {
      for (const pull of [88, 118, 148]) {
        candidates.push({
          c1x: sx + outDir * reach,
          c1y: sy + vSignCand * pull,
          c2x: tx - outDir * reach,
          c2y: ty - vSignCand * pull,
        });
      }
      const envTopY = Math.min(sBox ? sBox.y : sy - 41, tBox ? tBox.y : ty - 41);
      const envBotY = Math.max(
        sBox ? sBox.y + sBox.h : sy + 41,
        tBox ? tBox.y + tBox.h : ty + 41,
      );
      for (const margin of [48, 84, 124]) {
        candidates.push({
          c1x: sx + outDir * reach,
          c1y: envTopY - margin,
          c2x: tx - outDir * reach,
          c2y: envTopY - margin,
        });
        candidates.push({
          c1x: sx + outDir * reach,
          c1y: envBotY + margin,
          c2x: tx - outDir * reach,
          c2y: envBotY + margin,
        });
      }
    }
  }

  let best = { c1x: baseC1x, c1y: baseC1y, c2x: baseC2x, c2y: baseC2y };
  const baseTemporalCost = prevOffsets
    ? 0.62 * Math.hypot(baseC1y - prevC1y, baseC2y - prevC2y) +
      0.35 * Math.hypot(baseC1x - prevC1x, baseC2x - prevC2x)
    : 0;
  let bestCost =
    baseEval.hitCount * 100000 +
    baseEval.penDepth * 250 +
    baseEval.softProxCost * 8 +
    baseTemporalCost;

  for (const cand of candidates) {
    const ev = scoreCandidate(cand.c1x, cand.c1y, cand.c2x, cand.c2y);
    const deflectDist =
      Math.hypot(cand.c1y - baseC1y, cand.c2y - baseC2y) +
      0.45 * Math.hypot(cand.c1x - baseC1x, cand.c2x - baseC2x);
    const temporalCost = prevOffsets
      ? 0.62 * Math.hypot(cand.c1y - prevC1y, cand.c2y - prevC2y) +
        0.35 * Math.hypot(cand.c1x - prevC1x, cand.c2x - prevC2x)
      : 0;
    const totalCost =
      ev.hitCount * 100000 +
      ev.penDepth * 250 +
      ev.softProxCost * 8 +
      deflectDist +
      temporalCost;
    if (totalCost < bestCost) {
      bestCost = totalCost;
      best = cand;
    }
  }

  return {
    c1x: Math.round(best.c1x * 10) / 10,
    c1y: Math.round(best.c1y * 10) / 10,
    c2x: Math.round(best.c2x * 10) / 10,
    c2y: Math.round(best.c2y * 10) / 10,
  };
}

type ObstacleAware2DSplineParams = Parameters<typeof computeObstacleAware2DSpline>[0];

// The candidate search moves control points at most ~196px vertically and ~108px past a port
// horizontally, so obstacles beyond this pad around the endpoints and the solved control hull
// cannot steer the route.
export const EDGE_ROUTE_WINDOW_PAD_X = 200;
export const EDGE_ROUTE_WINDOW_PAD_Y = 240;
export const EDGE_ROUTE_3D_WINDOW_PAD = 104;

// 0.5px buckets: sub-pixel easing (hover lift tails, layout lerps) does not re-run the solver.
const quantizeRoutePx = (v: number) => Math.round(v * 2);

/**
 * Signature of everything `computeObstacleAware2DSpline` routes against: quantized endpoints and
 * fan offsets, port sides, layout algorithm, and every obstacle inside the edge's routing window
 * (endpoints plus the solved control hull `ctrl`, padded by the search reach).
 */
export function computeEdgeRouteSignature2D(
  params: ObstacleAware2DSplineParams,
  ctrl: EdgeSplineSolveMemo2D["ctrl"],
): string {
  const { sx, sy, tx, ty } = params;
  const minX = Math.min(sx, tx, ctrl.c1x, ctrl.c2x) - EDGE_ROUTE_WINDOW_PAD_X;
  const maxX = Math.max(sx, tx, ctrl.c1x, ctrl.c2x) + EDGE_ROUTE_WINDOW_PAD_X;
  const minY = Math.min(sy, ty, ctrl.c1y, ctrl.c2y) - EDGE_ROUTE_WINDOW_PAD_Y;
  const maxY = Math.max(sy, ty, ctrl.c1y, ctrl.c2y) + EDGE_ROUTE_WINDOW_PAD_Y;
  let h = 0x811c9dc5;
  const feed = (v: number) => {
    h = Math.imul(h ^ v, 0x01000193);
  };
  const feedBox = (b: CardObstacleBox2D) => {
    for (let i = 0; i < b.id.length; i++) feed(b.id.charCodeAt(i));
    feed(quantizeRoutePx(b.x));
    feed(quantizeRoutePx(b.y));
    feed(quantizeRoutePx(b.w));
    feed(quantizeRoutePx(b.h));
  };
  let nearbyCount = 0;
  const dx = tx - sx;
  const dy = ty - sy;
  for (const b of params.obstacles ?? []) {
    if (b.x + b.w < minX || b.x > maxX || b.y + b.h < minY || b.y > maxY) continue;
    if (dx >= 48) {
      const obCenterX = b.x + b.w * 0.5;
      const obCenterY = b.y + b.h * 0.5;
      const tOb = Math.max(0, Math.min(1, (obCenterX - sx) / dx));
      const curveY = evalCubicBezierScalar(sy, ctrl.c1y, ctrl.c2y, ty, tOb);
      const chordY = sy + dy * tOb;
      const refMinY = Math.min(curveY, chordY);
      const refMaxY = Math.max(curveY, chordY);
      const slopeAllowance = Math.abs(dy) * ((b.w * 0.5 + 24) / dx) * 1.35;
      const padH = b.h * 0.5 + EDGE_ROUTE_WINDOW_PAD_Y + slopeAllowance;
      if (obCenterY < refMinY - padH || obCenterY > refMaxY + padH) continue;
    }
    feedBox(b);
    nearbyCount++;
  }
  if (params.sourceBox) feedBox(params.sourceBox);
  if (params.targetBox) feedBox(params.targetBox);
  return [
    params.sourceId,
    params.targetId,
    params.algo ?? "dag_layered",
    params.sourceSide ?? "right",
    params.targetSide ?? "left",
    quantizeRoutePx(sx),
    quantizeRoutePx(sy),
    quantizeRoutePx(tx),
    quantizeRoutePx(ty),
    quantizeRoutePx(params.outFanOffsetY ?? 0),
    quantizeRoutePx(params.inFanOffsetY ?? 0),
    nearbyCount,
    (h >>> 0).toString(16),
  ].join("|");
}

// Solved control points are rounded to 0.1px, so eased offsets within this distance have arrived.
const EDGE_ROUTE_SETTLE_EPS_PX = 0.1;

function haveOffsetsReachedRoute2D(
  params: ObstacleAware2DSplineParams,
  ctrl: EdgeSplineSolveMemo2D["ctrl"],
): boolean {
  const prev = params.prevOffsets;
  if (!prev) return false;
  return (
    Math.abs(prev.dC1x - (ctrl.c1x - params.sx)) <= EDGE_ROUTE_SETTLE_EPS_PX &&
    Math.abs(prev.dC1y - (ctrl.c1y - params.sy)) <= EDGE_ROUTE_SETTLE_EPS_PX &&
    Math.abs(prev.dC2x - (ctrl.c2x - params.tx)) <= EDGE_ROUTE_SETTLE_EPS_PX &&
    Math.abs(prev.dC2y - (ctrl.c2y - params.ty)) <= EDGE_ROUTE_SETTLE_EPS_PX
  );
}

/**
 * `computeObstacleAware2DSpline` behind a per-edge memo. The candidate search costs
 * O(candidates × obstacles) per edge, so once an edge's route is settled it re-runs only when the
 * routing signature changes, and a settled 2D graph spends no frame time routing. Until then it
 * re-solves every frame: the solver's `prevOffsets` hysteresis can walk the target over several
 * frames, so a route counts as settled only when the eased offsets have reached it and solving
 * again from there returns the same control points. When `budgetExceeded` is true, unsettled edges
 * retain their previous route target (`settled: false`) and are solved on subsequent frames.
 */
export function resolveObstacleAware2DSplineMemoized(
  memo: EdgeSplineSolveMemo2D | undefined,
  params: ObstacleAware2DSplineParams,
  budgetExceeded = false,
): EdgeSplineSolveMemo2D {
  if (budgetExceeded) {
    if (memo) {
      return memo.settled ? { signature: memo.signature, ctrl: memo.ctrl, settled: false } : memo;
    }
    const baseCtrl = computeObstacleAware2DSpline({
      ...params,
      obstacles: undefined,
      sourceBox: undefined,
      targetBox: undefined,
    });
    return { signature: "", ctrl: baseCtrl, settled: false };
  }
  if (memo?.settled && computeEdgeRouteSignature2D(params, memo.ctrl) === memo.signature) {
    return memo;
  }
  const ctrl = computeObstacleAware2DSpline(params);
  const signature = computeEdgeRouteSignature2D(params, ctrl);
  const settled =
    memo !== undefined &&
    memo.signature === signature &&
    memo.ctrl.c1x === ctrl.c1x &&
    memo.ctrl.c1y === ctrl.c1y &&
    memo.ctrl.c2x === ctrl.c2x &&
    memo.ctrl.c2y === ctrl.c2y &&
    haveOffsetsReachedRoute2D(params, ctrl);
  return { signature, ctrl, settled };
}

/**
 * Signature of everything `solve3DElevatedArchTarget` routes against: quantized 3D endpoints,
 * sculpture scales, layout algorithm, cross-doc flag, backbone weight, and every sculpture obstacle
 * inside the edge's ground-plane routing window.
 */
export function computeEdgeRouteSignature3D(params: ElevatedArch3DSolveParams): string {
  const { sWx, sWy, sWz, tWx, tWy, tWz } = params;
  const minX = Math.min(sWx, tWx) - EDGE_ROUTE_3D_WINDOW_PAD;
  const maxX = Math.max(sWx, tWx) + EDGE_ROUTE_3D_WINDOW_PAD;
  const minY = Math.min(sWy, tWy) - EDGE_ROUTE_3D_WINDOW_PAD;
  const maxY = Math.max(sWy, tWy) + EDGE_ROUTE_3D_WINDOW_PAD;

  let h = 0x811c9dc5;
  const feed = (v: number) => {
    h = Math.imul(h ^ v, 0x01000193);
  };
  let nearbyCount = 0;
  const dWx = tWx - sWx;
  const dWy = tWy - sWy;
  const lenSq = dWx * dWx + dWy * dWy;
  for (const ob of params.obstacles3d ?? []) {
    if (ob.id === params.sourceId || ob.id === params.targetId) continue;
    const obScale = ob.scale3d ?? 1.0;
    const r = 88 * obScale;
    if (ob.wx + r < minX || ob.wx - r > maxX || ob.wy + r < minY || ob.wy - r > maxY) continue;
    if (lenSq > 576) {
      const tProj = Math.max(0, Math.min(1, ((ob.wx - sWx) * dWx + (ob.wy - sWy) * dWy) / lenSq));
      const cx = sWx + dWx * tProj;
      const cy = sWy + dWy * tProj;
      if (Math.hypot(ob.wx - cx, ob.wy - cy) > r + 16) continue;
    }
    for (let i = 0; i < ob.id.length; i++) feed(ob.id.charCodeAt(i));
    feed(quantizeRoutePx(ob.wx));
    feed(quantizeRoutePx(ob.wy));
    feed(quantizeRoutePx(ob.wz));
    feed(Math.round(obScale * 100));
    nearbyCount++;
  }

  return [
    params.sourceId,
    params.targetId,
    params.algo,
    params.isCrossDoc ? 1 : 0,
    quantizeRoutePx(sWx),
    quantizeRoutePx(sWy),
    quantizeRoutePx(sWz),
    Math.round((params.sScale3d ?? 1.0) * 100),
    quantizeRoutePx(tWx),
    quantizeRoutePx(tWy),
    quantizeRoutePx(tWz),
    Math.round((params.tScale3d ?? 1.0) * 100),
    Math.round((params.backboneWeight ?? 0) * 100),
    nearbyCount,
    (h >>> 0).toString(16),
  ].join("|");
}

function haveOffsetsReachedRoute3D(
  prevState: EdgeArchState3D | undefined,
  target: EdgeArchState3D,
): boolean {
  if (!prevState) return false;
  return (
    Math.abs(prevState.archLiftZ - target.archLiftZ) <= EDGE_ROUTE_SETTLE_EPS_PX &&
    Math.abs(prevState.lateralShift - target.lateralShift) <= EDGE_ROUTE_SETTLE_EPS_PX
  );
}

/**
 * `solve3DElevatedArchTarget` behind a per-edge memo. Once an edge's eased `archLiftZ` and
 * `lateralShift` have reached `target` and re-solving returns the same target for the same
 * `computeEdgeRouteSignature3D`, the route is marked `settled` and reused without scanning
 * obstacles until endpoints, nearby sculptures, or layout change. When `budgetExceeded` is true,
 * unsettled edges keep their previous target (`settled: false`) and are solved on subsequent frames.
 */
export function resolveElevatedArch3DMemoized(
  memo: EdgeSplineSolveMemo3D | undefined,
  params: ElevatedArch3DSolveParams,
  budgetExceeded = false,
): EdgeSplineSolveMemo3D {
  // A skipped corridor query can look identical to an empty, verified one.
  // Never certify the old signature against that placeholder.
  if (budgetExceeded) {
    if (memo) {
      return memo.settled ? { signature: memo.signature, target: memo.target, settled: false } : memo;
    }
    const baseTarget = solve3DElevatedArchTarget({
      ...params,
      obstacles3d: undefined,
    });
    return { signature: "", target: baseTarget, settled: false };
  }
  const signature = computeEdgeRouteSignature3D(params);
  if (memo?.settled && signature === memo.signature) return memo;
  const target = solve3DElevatedArchTarget(params);
  const settled =
    memo !== undefined &&
    memo.signature === signature &&
    Math.abs(memo.target.archLiftZ - target.archLiftZ) <= 1e-3 &&
    Math.abs(memo.target.lateralShift - target.lateralShift) <= 1e-3 &&
    haveOffsetsReachedRoute3D(params.prevState, target);
  return { signature, target, settled };
}

