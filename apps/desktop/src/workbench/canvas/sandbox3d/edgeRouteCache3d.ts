import type { EdgeCurveLayout, EdgeIntensityMode } from "../../core/types.ts";
import type { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { SculptureObstacle3D } from "../canvasTypes.ts";
import {
  createEdgeBundleControls,
  createEdgeBundleFrame,
  type EdgeBundleBadge,
  type EdgeBundleTrunk,
} from "../edgeBundling.ts";
import {
  type ArchBundleBlend3D,
  EDGE_ROUTE_3D_WINDOW_PAD,
  type ProjectedArch3D,
  type WorldArch3D,
} from "../edgeSplines.ts";
import type {
  CanvasEdgeHighlightProfileResult,
  EdgeWeightSalienceProfile,
  resolveEdgeRelationStyle,
} from "../edgeStyling.ts";
import type { GlCachedStrip, GlStillStrip } from "../gl/edgePass.ts";
import { sculptureObstacleBounds3D, UniformSpatialGrid } from "../spatialGrid.ts";
import type { EdgeStaticMeta } from "../sceneStatic.ts";
import type { SandboxScene3D } from "./scene3d.ts";

export type PreparedEdge3D = {
  edgeIdx: number;
  edgeMeta: EdgeStaticMeta;
  drawRank: number;
  isEdgeHighlighted: boolean;
  hasSolvedRoute: boolean;
  distToCenter: number;
  ctrlCacheKey3D: string;
  roofSpline: ProjectedArch3D;
  world: WorldArch3D;
  projectionDeferred: boolean;
  still?: GlStillStrip;
  spare?: GlStillStrip;
  replay?: GlCachedStrip;
  /** Same two crowns, trunk and camera. Check solved offsets before reusing controls. */
  sameEndpoints?: boolean;
  solveSlot?: number;
  /** Only populated for settled strips while background routing is held. */
  steadyIntensity?: EdgeIntensityMode;
  e: EdgeCurveLayout;
  s: NonNullable<SandboxScene3D["placedNodesByMappedIdx"][number]>;
  tNode: NonNullable<SandboxScene3D["placedNodesByMappedIdx"][number]>;
  sClean: string;
  tClean: string;
  isEdgeOutsideActiveFile: boolean;
  isNeg: boolean;
  isWhatIf: boolean;
  wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
  isCrossDoc: boolean;
  edgeSalience: EdgeWeightSalienceProfile;
  relationStyle: ReturnType<typeof resolveEdgeRelationStyle>;
  associative: boolean;
  visibleFrame: number;
  edgeProfile: CanvasEdgeHighlightProfileResult;
  bundleIdx: number;
  /** How far the arch sits on its bundle's trunk this frame (`edgeBundling.ts`). */
  bundleMix: number;
};

// Reuse is limited to a complete, fully settled set of world-space strips.
// Projection and depth shading still change on every draw.
interface MotionBatch {
  intensity: EdgeIntensityMode;
  mainline?: string;
  neutral?: string;
  token?: object;
}

// All mutable cross-frame routing data belongs to exactly one static scene.
// A file-only delta keeps it. A new layout gets fresh slots, grid and GL
// identity even when both graphs have identical sizes and edge indices.
class EdgeRouteCache3D {
  readonly pool: PreparedEdge3D[] = [];
  drawOrder: PreparedEdge3D[] = [];
  solveOrder: PreparedEdge3D[] = [];
  frame = 0;
  previousZoom = 0;
  previousRig?: SandboxScene3D["rig"];
  motionBatch?: MotionBatch;
  geometryDigest?: number;
  readonly obstacles: (SculptureObstacle3D & { accent: string; status: string; crown: number })[] = [];
  readonly trunks: EdgeBundleTrunk[] = [];
  readonly trunkChanged: boolean[] = [];
  readonly bundleFrame = createEdgeBundleFrame();
  readonly controls = createEdgeBundleControls();
  readonly blend: ArchBundleBlend3D = { c1x: 0, c1y: 0, c1z: 0, c2x: 0, c2y: 0, c2z: 0, mix: 0 };
  readonly badges: EdgeBundleBadge[] = [];
  private previousLifts: Float64Array;
  private nextLifts: Float64Array;
  private readonly grid = new UniformSpatialGrid<SculptureObstacle3D>();
  private readonly corridor: SculptureObstacle3D[] = [];
  gridDirty = true;
  private steady?: { frame: number; kind: number; intensity: EdgeIntensityMode; order: Uint32Array };

  constructor(bundles: number) {
    this.previousLifts = new Float64Array(bundles);
    this.nextLifts = new Float64Array(bundles);
  }

  beginBundles(geometryChanged: boolean) {
    const previous = this.nextLifts;
    const next = this.previousLifts;
    for (let i = 0; i < next.length; i++) {
      this.trunkChanged[i] = (geometryChanged && this.trunkChanged[i]!) || previous[i] !== next[i];
    }
    this.previousLifts = previous;
    this.nextLifts = next;
    next.fill(0);
    return { previous, next };
  }

  // Only XY footprint changes require rebuilding. Vertical lifts update
  // obstacle objects in place. Never query (or mark verified) a skipped corridor.
  query(s: PreparedEdge3D["s"], t: PreparedEdge3D["tNode"]) {
    if (this.gridDirty) {
      this.grid.rebuild(this.obstacles, sculptureObstacleBounds3D);
      this.gridDirty = false;
    }
    const pad = EDGE_ROUTE_3D_WINDOW_PAD;
    return this.grid.queryCorridor(
      s.wx, s.wy, t.wx, t.wy,
      Math.min(s.wx, t.wx) - pad, Math.min(s.wy, t.wy) - pad,
      Math.max(s.wx, t.wx) + pad, Math.max(s.wy, t.wy) + pad,
      pad + 48, pad + 48, this.corridor,
    );
  }

  canReplaySlots(kind: number, intensity: EdgeIntensityMode) {
    return kind !== 0 && this.steady?.frame === this.frame - 1 &&
      this.steady.kind === kind && this.steady.intensity === intensity;
  }

  // The order array is also the identity for consecutive GL submissions.
  // A discontinuity must issue a different identity, even for identical IDs.
  recordSlots(
    edges: PreparedEdge3D[],
    kind: number,
    intensity: EdgeIntensityMode,
    labels?: PreparedEdge3D[],
  ) {
    const reusable = this.canReplaySlots(kind, intensity) && this.steady!.order.length >= edges.length;
    const order = reusable ? this.steady!.order : new Uint32Array(edges.length);
    for (let i = 0; i < edges.length; i++) {
      const item = edges[i]!;
      order[i] = item.steadyIntensity ? item.edgeIdx : 0;
      if (labels && item.isEdgeHighlighted) labels.push(item);
    }
    this.steady = { frame: this.frame, kind, intensity, order };
    return { scene: order, frame: this.frame, order };
  }
}

const routesByScene = new WeakMap<SandboxScene3D["sceneStatic"], EdgeRouteCache3D>();

export function edgeRouteCache3D(scene: SandboxScene3D["sceneStatic"]) {
  let cache = routesByScene.get(scene);
  if (!cache) {
    cache = new EdgeRouteCache3D(scene.edgeBundles.length);
    routesByScene.set(scene, cache);
  }
  return cache;
}
