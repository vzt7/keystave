// 3D what-if plinth rings, elevated edge arches and their routing.
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import type { EdgeCurveLayout, RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { SculptureObstacle3D } from "../canvasTypes.ts";
import { hasActiveCausalWave, sampleCausalWaveEdgeEnergy } from "../causalWave.ts";
import { evalCubicBezier, lerpHexColor } from "../drawPrimitives.ts";
import {
  buildEdgeBundleBadgeHitBoxes,
  drawEdgeBundleBadgesCpu,
  drawEdgeRelationLabelsCpu,
  EDGE_REL_LABEL_HIGHLIGHT_THRESHOLD,
  type EdgeRelationLabelInput,
  enqueueEdgeBundleBadgesGl,
  enqueueEdgeRelationLabelsGl,
  layoutEdgeBundleBadges,
  resolveEdgePillThemeColors,
  selectNonOverlappingEdgeRelationLabels,
} from "../edgeBundleBadges.ts";
import {
  addEdgeBundleEnds,
  beginEdgeBundleFrame,
  collectEdgeBundleBadges,
  computeEdgeBundleControls,
  createEdgeBundleControls,
  createEdgeBundleFrame,
  createEdgeBundleTrunk,
  EDGE_BUNDLE_BADGE_MIX,
  type EdgeBundleBadge,
  type EdgeBundleTrunk,
  edgeBundleKey,
  finalizeEdgeBundleTrunk,
  isEdgeBundleFocus,
  noteEdgeBundleMember,
  noteEdgeBundlePeeled,
  resetEdgeBundleTrunk,
  resolveEdgeBundleTargetMix,
  stepEdgeBundleMix,
} from "../edgeBundling.ts";
import {
  type ArchBundleBlend3D,
  EDGE_ROUTE_3D_WINDOW_PAD,
  getEffectiveRouteBudgetMs,
  buildWorldArch3D,
  createWorldArch3D,
  type ProjectedArch3D,
  projectArchControls3D,
  type WorldArch3D,
  resolveBundleTrunkArchLift3D,
  resolveElevatedArch3DMemoized,
  stepEdgeSplineOffsets3D,
} from "../edgeSplines.ts";
import {
  applyRestingEdgeColorRestraint,
  type CanvasEdgeHighlightProfileResult,
  createEdgeGradientOrColor,
  drawEdgeRelationMarkCpu,
  EDGE_CHEVRON_T,
  EDGE_RELATION_MARK_T,
  edgeWireDashSegments,
  type EdgeWeightSalienceProfile,
  edgeParticlePhaseAt,
  evaluateCanvasEdgeHighlightProfile,
  hexToRgba,
  isStatusTinted,
  isAssociativeEdgeRelation,
  stepBackgroundProfile3D,
  packetEdgeColors,
  packetStreamAlpha,
  RESTING_NEUTRAL_EDGE_HEX,
  resolveEdgeEndpointColors,
  resolveEdgeRelationStyle,
  resolveEdgeWireDash,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "../edgeStyling.ts";
import { resolveEdgeLodTier } from "../lod.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { type GlEdgeInstanceInput, type GlCachedStrip, type GlStillStrip, measureEdgeStrip, sharedCanvasEdgePass } from "../gl/edgePass.ts";
import { batchColorRgb01, getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { sculptureObstacleBounds3D, UniformSpatialGrid } from "../spatialGrid.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { EdgeStaticMeta } from "../sceneStatic.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import {
  FULL_SCENE_RENDER_LIMIT,
  isBezierControlPolygonVisible,
  isEdgeSpanRoughlyVisible,
} from "../viewCulling.ts";
import type { SandboxScene3D } from "./scene3d.ts";

type PreparedEdge3D = {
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
  steadyIntensity?: typeof wb.activeEdgeIntensity;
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

// Frame scratch follows the immutable edge index. Reset it when the graph is
// replaced, including same-size project switches.
const edgePool3d: PreparedEdge3D[] = [];
let lastDrawOrder3d: PreparedEdge3D[] = [];
let lastSolveOrder3d: PreparedEdge3D[] = [];
let routeFrame3d = 0;
// In a full view all previous records are retained in draw order. A key
// survives exactly as long as its dim strip, blend and route stay unchanged.
let quietOrder = new Uint32Array(0);
let quietEpoch = 0;
let quietKind = 0;
let quietIntensity: typeof wb.activeEdgeIntensity | undefined;
let previousZoom = 0;

// Reuse is limited to a complete, fully settled set of world-space strips.
// Projection and depth shading still change on every draw.
interface MotionBatch {
  intensity: typeof wb.activeEdgeIntensity;
  mainline?: string;
  neutral?: string;
  token?: object;
}
let motionBatch: MotionBatch | undefined;
// A stable endpoint has the same world geometry, pigment and status as
// the preceding frame. The two settled states also have no animation.
const STABLE = 1;
const LIT = 2;
const DIM = 3;
const FADING_IN = 4;
const FADING_OUT = 5;
let previousRig: SandboxScene3D["rig"] | undefined;

function projectForCpu(item: PreparedEdge3D, project: SandboxScene3D["isoProject"]) {
  const { roofSpline, s, tNode } = item;
  roofSpline.startX = s.roofX;
  roofSpline.startY = s.roofY;
  roofSpline.endX = tNode.roofX;
  roofSpline.endY = tNode.roofY;
  projectArchControls3D(item.world, project, roofSpline);
  // A fallback during an orbit may have reprojected these controls at a
  // different pose from the last successful GL pack.
  item.still = undefined;
  item.replay = undefined;
  item.steadyIntensity = undefined;
  item.projectionDeferred = false;
}

function replayBackgroundStrip(item: PreparedEdge3D, coarse: boolean) {
  const cached = (item.still ??= item.spare ?? {}).cached;
  item.spare = undefined;
  if (!cached || (!coarse && !cached.length)) return;
  if (cached.background) cached.background.mode = 0;
  cached.coarse = coarse;
  cached.fadeProfile = item.edgeProfile.fadeProfile;
  cached.widthScale = item.edgeProfile.widthScale;
  cached.smoothHighlight = item.edgeProfile.smoothHighlight;
  item.replay = cached;
}

function compareArchRank(a: PreparedEdge3D, b: PreparedEdge3D): number {
  return a.drawRank - b.drawRank || a.edgeIdx - b.edgeIdx;
}

let gridDirty = true;
const obstacleGrid3d = new UniformSpatialGrid<SculptureObstacle3D>();
const reusableLocalObstacles3d: SculptureObstacle3D[] = [];
const reusableSceneSculptureObstacles3D: (SculptureObstacle3D & {
  accent: string;
  status: string;
  crown: number;
})[] = [];
let lastSceneStatic3d: SandboxScene3D["sceneStatic"] | null = null;
let lastGeometryDigest3d = 0;
const reusableRelLabelCandidates3d: EdgeRelationLabelInput[] = [];
const reusableBundleTrunks3D: EdgeBundleTrunk[] = [];
const reusableBundleFrame3D = createEdgeBundleFrame();
const reusableBundleControls3D = createEdgeBundleControls();
const reusableBundleBlend3D: ArchBundleBlend3D = { c1x: 0, c1y: 0, c1z: 0, c2x: 0, c2y: 0, c2z: 0, mix: 0 };
const reusableBundleBadges3D: EdgeBundleBadge[] = [];
/** Highest member arch lift per bundle, last frame's (read) and this frame's (written). */
const reusableTrunkChanged: boolean[] = [];
let bundleMemberLiftPrev3D = new Float64Array(0);
let bundleMemberLiftNext3D = new Float64Array(0);
let lastBundleSceneStatic3d: SandboxScene3D["sceneStatic"] | null = null;


/** Draws the dashed counterfactual plinth rings under `what-if/*` sculptures. */
export function drawWhatIfPlinthRings3D(
  ctx: CanvasRenderingContext2D,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
) {
  if (isVolumetric3DSceneActive() || wb.volumetric3DMix > 0.5) {
    return;
  }
  const { isoProject } = scene;
  const { sdfScene, visibleModels } = gpuPass;
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  // Draw Dashed 3D Counterfactual Plinth Ring on slab floor beneath visible `what-if/*` sculptures
  for (const [, item] of visibleModels) {
    if (!item.node.branch_id || item.node.branch_id === "main" || item.temporalPresence < 0.15) {
      continue;
    }
    const wiToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const rWorld = 30 * item.scale3d;
    const ringAlpha =
      (item.isSelectable ? 0.68 + item.emphMix * 0.30 : 0.22) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;
    const ringLineW = 1.25 + item.emphMix * 0.55;
    const ringZ = Math.abs(item.wz) > 16 ? item.wz - 6 : 1.5;
    if (gl) {
      const center = isoProject(item.wx, item.wy, ringZ);
      const ptA = isoProject(item.wx + rWorld, item.wy, ringZ);
      const ptB = isoProject(item.wx, item.wy + rWorld, ringZ);
      sharedCanvasGlyphPass.enqueueAffineDashedRing({
        centerX: center.x,
        centerY: center.y,
        semiAxisAx: ptA.x - center.x,
        semiAxisAy: ptA.y - center.y,
        semiAxisBx: ptB.x - center.x,
        semiAxisBy: ptB.y - center.y,
        strokeColor: wiToken.accentHex,
        lineWidthPx: ringLineW * (sdfScene.dpr || 1),
        dashDuty: 5.0 / 8.5,
        alpha: ringAlpha,
      });
      continue;
    }
    ctx.save();
    ctx.globalAlpha = ringAlpha;
    ctx.strokeStyle = wiToken.accentHex;
    ctx.lineWidth = ringLineW;
    ctx.setLineDash([5, 3.5]);
    ctx.beginPath();
    for (let sIdx = 0; sIdx <= 24; sIdx++) {
      const ang = (sIdx / 24) * Math.PI * 2;
      const pt = isoProject(
        item.wx + Math.cos(ang) * rWorld,
        item.wy + Math.sin(ang) * rWorld,
        ringZ,
      );
      if (sIdx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
  if (gl && sharedCanvasGlyphPass.getQueuedCount() > 0) {
    sharedCanvasGlyphPass.flush(gl, {
      pixelWidth: sdfScene.pixelWidth,
      pixelHeight: sdfScene.pixelHeight,
      dpr: sdfScene.dpr || 1,
      panX: sdfScene.panX,
      panY: sdfScene.panY,
      zoom: sdfScene.zoom,
    });
  }
}

/** Collects sculpture obstacles and prepares this frame's edges in draw order. */
export function routeSandboxEdges3D(
  _snap: RuntimeSnapshot,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
) {
  const {
    hasSelection,
    isoProject,
    placedNodesByMappedIdx,
    primarySandboxEntries,
    sceneStatic,
    focusedKey,
    spotlightSet,
  } = scene;
  const { edgeSourceNodeIdx, edgeTargetNodeIdx } = sceneStatic.activeModeStatic;
  const staticEdges = sceneStatic.staticEdges;
  const edgeCount = staticEdges.length;
  if (lastSceneStatic3d !== sceneStatic) {
    edgePool3d.length = 0;
    lastDrawOrder3d = [];
    lastSolveOrder3d = [];
    quietEpoch = 0;
  }
  const renderCompleteScene = edgeCount <= FULL_SCENE_RENDER_LIMIT;
  const { canvasRect3d, sdfScene: { denseMotion } } = gpuPass;
  const viewCenterCx = (canvasRect3d.minX + canvasRect3d.maxX) * 0.5;
  const viewCenterCy = (canvasRect3d.minY + canvasRect3d.maxY) * 0.5;

  // ── Layer 2: Shadowless 3D Causal Light-Threads (无地面投影 · 纯净悬空流光能量弧) ──
  const sceneSculptureObstacles3D = reusableSceneSculptureObstacles3D;
  let rebuildGrid = lastSceneStatic3d !== sceneStatic;
  const overview = edgeCount >= 2000 && wb.zoom < 0.35 && Boolean(getActiveCanvasGlRuntime()?.getGlContext());
  const wheelStep = overview && !rebuildGrid && previousZoom !== wb.zoom;
  previousZoom = wb.zoom;
  const waveActive = hasActiveCausalWave();
  const selectionActive = hasSelection && !scene.territorySpotlightId && !scene.hoveredEntitySpotlightName;
  const replayOverview = overview && !rebuildGrid && wb.canvasScope === "project" &&
    wb.hoveredEdgeBundleKey === null;
  let canRetain = overview && denseMotion && !hasSelection && !spotlightSet && !waveActive &&
    wb.canvasScope === "project" && wb.hoveredNodeId === null && wb.hoveredEdgeBundleKey === null;
  let inputsStable = !rebuildGrid;
  let obstacleCount = 0;
  let geometryDigest3d = 0x811c9dc5;
  for (let i = 0; i < wb.activeLayoutAlgo.length; i++) {
    geometryDigest3d = Math.imul(geometryDigest3d ^ wb.activeLayoutAlgo.charCodeAt(i), 0x01000193);
  }
  geometryDigest3d = Math.imul(geometryDigest3d ^ primarySandboxEntries.length, 0x01000193);
  for (let i = 0; i < primarySandboxEntries.length; i++) {
    const item = primarySandboxEntries[i][1];
    if (canRetain && (
      item.temporalPresence !== 1 || item.temporalPulse !== 0 || item.spotMix !== 1 ||
      item.emphMix !== 0 || !item.inSpotlight || item.branchFocus.alphaMultiplier !== 1 ||
      item.roofX < canvasRect3d.minX || item.roofX > canvasRect3d.maxX ||
      item.roofY < canvasRect3d.minY || item.roofY > canvasRect3d.maxY
    )) canRetain = false;
    item.wireFlags = 0;
    if (item.temporalPresence < 0.15) continue;
    geometryDigest3d = Math.imul(geometryDigest3d ^ Math.round(item.wx * 2), 0x01000193);
    geometryDigest3d = Math.imul(geometryDigest3d ^ Math.round(item.wy * 2), 0x01000193);
    geometryDigest3d = Math.imul(geometryDigest3d ^ Math.round(item.wz * 2), 0x01000193);
    geometryDigest3d = Math.imul(geometryDigest3d ^ Math.round(item.scale3d * 100), 0x01000193);

    // The grid indexes XY footprints, but its corridor results point at these
    // objects. Keep height current through selection lifts without re-binning.
    const previous = sceneSculptureObstacles3D[obstacleCount];
    if (!previous || previous.id !== item.cleanId || previous.wx !== item.wx ||
        previous.wy !== item.wy || previous.scale3d !== item.scale3d) {
      rebuildGrid = true;
      sceneSculptureObstacles3D[obstacleCount] = {
        id: item.cleanId, wx: item.wx, wy: item.wy, wz: item.wz, scale3d: item.scale3d,
        accent: item.smoothAccent, status: item.effectiveStatus, crown: item.crownTopZ,
      };
    } else if (previous.wz !== item.wz || previous.accent !== item.smoothAccent ||
               previous.status !== item.effectiveStatus || previous.crown !== item.crownTopZ) {
      inputsStable = false;
      previous.wz = item.wz;
      previous.accent = item.smoothAccent;
      previous.status = item.effectiveStatus;
      previous.crown = item.crownTopZ;
    } else if (replayOverview && item.smoothAccent && !item.waveSource &&
               !item.selectionMember && item.meta.selectionKey !== wb.hoveredNodeId &&
               item.roofX >= canvasRect3d.minX && item.roofX <= canvasRect3d.maxX &&
               item.roofY >= canvasRect3d.minY && item.roofY <= canvasRect3d.maxY) {
      item.wireFlags = STABLE;
      if (item.temporalPresence === 1 && item.temporalPulse === 0 &&
          item.emphMix === 0 && item.branchFocus.alphaMultiplier === 1) {
        if (item.inSpotlight && !hasSelection && !spotlightSet) item.wireFlags = item.spotMix === 1 ? LIT : FADING_IN;
        if (!item.inSpotlight && (selectionActive || spotlightSet)) item.wireFlags = item.spotMix === 0 ? DIM : FADING_OUT;
      }
    }
    obstacleCount++;
  }
  geometryDigest3d >>>= 0;

  if (obstacleCount !== sceneSculptureObstacles3D.length) rebuildGrid = true;
  if (rebuildGrid) {
    sceneSculptureObstacles3D.length = obstacleCount;
    gridDirty = true;
  }
  const geometryChanged3d = rebuildGrid || lastGeometryDigest3d !== geometryDigest3d;
  if (canRetain && inputsStable && !geometryChanged3d &&
      motionBatch?.intensity === wb.activeEdgeIntensity &&
      wb.edgeSplineControlCache3D.size && wb.edgeSplineSolveCache3D.size) {
    return {
      bundleBadges: reusableBundleBadges3D, canvasRect3d, denseMotion, overview,
      preparedEdges3d: lastDrawOrder3d, sceneSculptureObstacles3D, motionBatch,
    };
  }
  // Repeated picks at one camera pose only move the pulsing node crowns.
  // Screen coordinates here precede pan and zoom, which the shader applies.
  const { rig } = scene;
  const fixedProjection = overview &&
    previousRig && previousRig.yaw === rig.yaw && previousRig.pitch === rig.pitch &&
    previousRig.lookAtX === rig.lookAtX && previousRig.lookAtY === rig.lookAtY &&
    previousRig.lookAtZ === rig.lookAtZ && previousRig.focalDistance === rig.focalDistance &&
    previousRig.orthoBlend === rig.orthoBlend;
  previousRig = rig;
  motionBatch = undefined;
  const currentFrame = ++routeFrame3d;
  if (geometryChanged3d) {
    lastSceneStatic3d = sceneStatic;
    lastGeometryDigest3d = geometryDigest3d;

    // Bundle trunks: the centroid of each cross-document bundle's arch crowns in its two documents
    const edgeBundles = sceneStatic.edgeBundles;
    while (reusableBundleTrunks3D.length < edgeBundles.length) {
      reusableBundleTrunks3D.push(createEdgeBundleTrunk());
    }
    for (let bundleIdx = 0; bundleIdx < edgeBundles.length; bundleIdx++) {
      const trunk = reusableBundleTrunks3D[bundleIdx]!;
      const { ax, ay, az, bx, by, bz, strength } = trunk;
      resetEdgeBundleTrunk(trunk);
      for (const orderIdx of edgeBundles[bundleIdx]!.members) {
        const s = placedNodesByMappedIdx[edgeSourceNodeIdx[orderIdx]];
        const tNode = placedNodesByMappedIdx[edgeTargetNodeIdx[orderIdx]];
        if (!s || !tNode || s.temporalPresence < 0.15 || tNode.temporalPresence < 0.15) continue;
        const sCrown = s.wz + s.crownTopZ * s.scale3d;
        const tCrown = tNode.wz + tNode.crownTopZ * tNode.scale3d;
        if (staticEdges[orderIdx]!.bundleSourceOnA) {
          addEdgeBundleEnds(trunk, s.wx, s.wy, sCrown, tNode.wx, tNode.wy, tCrown);
        } else {
          addEdgeBundleEnds(trunk, tNode.wx, tNode.wy, tCrown, s.wx, s.wy, sCrown);
        }
      }
      finalizeEdgeBundleTrunk(trunk);
      reusableTrunkChanged[bundleIdx] = ax !== trunk.ax || ay !== trunk.ay || az !== trunk.az ||
        bx !== trunk.bx || by !== trunk.by || bz !== trunk.bz || strength !== trunk.strength;
    }
  }
  const edgeBundles3d = sceneStatic.edgeBundles;
  const bundleCount3d = edgeBundles3d.length;
  let hoveredBundleIdx3d = -1;
  if (wb.hoveredEdgeBundleKey !== null) {
    for (let i = 0; i < bundleCount3d; i++) {
      if (edgeBundleKey(edgeBundles3d[i]!) === wb.hoveredEdgeBundleKey) {
        hoveredBundleIdx3d = i;
        break;
      }
    }
  }
  if (bundleMemberLiftNext3D.length < bundleCount3d) {
    bundleMemberLiftPrev3D = new Float64Array(bundleCount3d);
    bundleMemberLiftNext3D = new Float64Array(bundleCount3d);
  } else if (lastBundleSceneStatic3d !== sceneStatic) {
    bundleMemberLiftNext3D.fill(0);
  }
  lastBundleSceneStatic3d = sceneStatic;
  [bundleMemberLiftPrev3D, bundleMemberLiftNext3D] = [bundleMemberLiftNext3D, bundleMemberLiftPrev3D];
  for (let i = 0; i < bundleCount3d; i++) {
    reusableTrunkChanged[i] = (geometryChanged3d && reusableTrunkChanged[i]) ||
      bundleMemberLiftPrev3D[i] !== bundleMemberLiftNext3D[i];
  }
  bundleMemberLiftNext3D.fill(0, 0, bundleCount3d);
  const bundleFrame = beginEdgeBundleFrame(reusableBundleFrame3D, bundleCount3d);

  const solveCache3dEmpty = wb.edgeSplineSolveCache3D.size === 0;
  const controlCache3dEmpty = wb.edgeSplineControlCache3D.size === 0;

  const effectiveSelectedCount3d =
    scene.selection.selectedNodeIds.size || (focusedKey ? 1 : 0);
  let candidates3d: PreparedEdge3D[] = [];
  // The short selection pulse moves crowns and invalidates the global obstacle
  // digest every frame. Reproject all arches, solving foreground routes now and
  // deferring background obstacle searches until those temporary lifts subside.
  // At a wheel reversal the velocity crosses the LOD threshold even though
  // the camera is still moving. Hold existing routes until the first fixed
  // zoom frame. The current projected length still selects the exact tier.
  const deferBackground = denseMotion || wheelStep || (edgeCount >= 2000 && waveActive);
  let preparedEdges3d: PreparedEdge3D[] = [];
  const canReplay = replayOverview && !controlCache3dEmpty && !solveCache3dEmpty;
  const updatingSelection = canReplay && fixedProjection && !denseMotion && waveActive && selectionActive;
  // While switching selections, measure depth while the endpoints are hot.
  // Only a complete draw may use this range. A culled graph needs the visible subset.
  const selectionDepth = updatingSelection
    ? { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY } : undefined;
  const steadyKind = updatingSelection ? DIM : canReplay && denseMotion && !hasSelection && !waveActive ? LIT : 0;
  const resumeQuiet = steadyKind !== 0 && quietEpoch === currentFrame - 1 &&
    quietKind === steadyKind && quietIntensity === wb.activeEdgeIntensity;
  if (!resumeQuiet) quietEpoch = 0;
  quietKind = steadyKind;
  quietIntensity = wb.activeEdgeIntensity;
  let stableCount = 0;
  let sameSolveSet = lastSolveOrder3d.length > 0;
  let sameVisibleSet = true;
  let needsSolveOrder = false;

  for (let orderIdx = 0; orderIdx < edgeCount; orderIdx++) {
    const sIdx = edgeSourceNodeIdx[orderIdx];
    const tIdx = edgeTargetNodeIdx[orderIdx];
    if (sIdx < 0 || tIdx < 0) continue;
    const s = placedNodesByMappedIdx[sIdx];
    const tNode = placedNodesByMappedIdx[tIdx];
    if (!s || !tNode) continue;
    if (selectionDepth) {
      const depth = 0.5 * (s.depth + tNode.depth);
      if (depth < selectionDepth.min) selectionDepth.min = depth;
      if (depth > selectionDepth.max) selectionDepth.max = depth;
    }

    // Reuse a settled strip independently of moving neighbors. The host
    // still checks exact draw order, membership and depth on every frame.
    const prior = edgePool3d[orderIdx];
    // A few waking or fading edges must not force every settled arch
    // through style and bundle resolution at the start of an orbit.
    if (resumeQuiet && s.wireFlags === steadyKind && tNode.wireFlags === steadyKind &&
        prior && prior.steadyIntensity === wb.activeEdgeIntensity && prior.visibleFrame === currentFrame - 1 &&
        prior.s === s && prior.tNode === tNode &&
        (prior.bundleIdx < 0 || !reusableTrunkChanged[prior.bundleIdx])) {
      const b = prior.bundleIdx;
      if (b >= 0) bundleMemberLiftNext3D[b] = Math.max(bundleMemberLiftNext3D[b]!, prior.roofSpline.archLiftZ);
      if (!fixedProjection) prior.projectionDeferred = true;
      stableCount++;
      prior.visibleFrame = currentFrame;
      preparedEdges3d.push(prior);
      continue;
    }
    if (canReplay && s.wireFlags && s.wireFlags !== STABLE && s.wireFlags === tNode.wireFlags &&
        prior && prior.s === s && prior.tNode === tNode && prior.visibleFrame === currentFrame - 1 &&
        prior.still?.cached) {
      const a = prior.edgeMeta.anim3d;
      const b = prior.bundleIdx;
      const arch = deferBackground ? a.arch :
        a.memo?.settled && !a.memo.workerAlgo && a.memo.geometryDigest === geometryDigest3d
          ? a.memo.target : undefined;
      const dim = s.wireFlags === DIM || s.wireFlags === FADING_OUT;
      const atRest = s.wireFlags === DIM || s.wireFlags === LIT;
      const settled = atRest && a.restingProfile === prior.edgeProfile &&
        prior.edgeProfile.bothInSpotlight === !dim;
      if (a.restingIntensity === wb.activeEdgeIntensity &&
          (settled || (wb.activeEdgeIntensity !== "full" && a.highlight !== undefined &&
            a.highlight <= 0.56 && a.particle !== undefined)) &&
          arch && arch.archLiftZ === prior.roofSpline.archLiftZ &&
          arch.lateralShift === prior.roofSpline.lateralShift &&
          (b < 0 || (!reusableTrunkChanged[b] && prior.bundleMix === resolveEdgeBundleTargetMix(
            reusableBundleTrunks3D[b]!.strength, false, wb.activeEdgeIntensity)))) {
        const cached = prior.still.cached;
        if (!denseMotion && (!fixedProjection || prior.projectionDeferred || !cached.length)) {
          const roof = prior.roofSpline;
          roof.startX = s.roofX;
          roof.startY = s.roofY;
          roof.endX = tNode.roofX;
          roof.endY = tNode.roofY;
          projectArchControls3D(prior.world, isoProject, roof);
          cached.length = measureEdgeStrip(roof.startX, roof.startY, roof.c1x, roof.c1y,
            roof.c2x, roof.c2y, roof.endX, roof.endY);
          prior.projectionDeferred = false;
        }
        if (cached.data[22] === 0 && wb.activeEdgeIntensity !== "full" && a.highlight !== undefined) {
          const bg = cached.background ??= {
            source: sIdx, target: tIdx,
            sourceWeight: s.nodeWeight, targetWeight: tNode.nodeWeight,
            mode: 0,
          };
          bg.mode = (dim ? -1 : 1) * (prior.associative ? 2 : 1);
        } else if (cached.background) {
          cached.background.mode = 0;
        }
        if (!settled) {
          canRetain = false;
          const profile = prior.edgeProfile;
          const h = a.highlight!;
          const p = a.particle!;
          stepBackgroundProfile3D(profile, dim, Math.max(s.spotMix, tNode.spotMix),
            s.nodeWeight, tNode.nodeWeight, prior.edgeSalience, prior.associative,
            prior.relationStyle.widthScale, h, p);
          const changeH = Math.abs(profile.smoothHighlight - h) > 1e-4;
          const changeP = Math.abs(profile.smoothParticle - p) > 1e-4;
          if (changeH) {
            a.highlight = profile.smoothHighlight;
            a.savedLight!.highlight = a.highlight;
          }
          if (changeP) {
            a.particle = profile.smoothParticle;
            a.savedLight!.particle = a.particle;
          }
          a.restingProfile = atRest && !changeH && !changeP ? profile : undefined;
          prior.drawRank = profile.drawRank;
          prior.still.cached.widthScale = profile.widthScale;
          prior.still.cached.smoothHighlight = profile.smoothHighlight;
          prior.still.cached.fadeProfile = profile.fadeProfile;
        }
        if (b >= 0) bundleMemberLiftNext3D[b] = Math.max(bundleMemberLiftNext3D[b]!, arch.archLiftZ);
        prior.visibleFrame = currentFrame;
        if (denseMotion && !fixedProjection) prior.projectionDeferred = true;
        prior.replay = prior.still.cached;
        prior.replay.coarse = denseMotion;
        prior.steadyIntensity = steadyKind === s.wireFlags && settled && cached.background?.mode
          ? wb.activeEdgeIntensity : undefined;
        if (prior.steadyIntensity) stableCount++;
        preparedEdges3d.push(prior);
        continue;
      }
    }
    const edgeMeta = staticEdges[orderIdx];
    const {
      edge: e,
      sClean,
      tClean,
      edgeKey3d: edgeKey,
      ctrlCacheKey3d: ctrlCacheKey3D,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      edgeSalience,
      anim3d,
    } = edgeMeta;
    const rawEdgeIdx = orderIdx + 1;

    if (!anim3d.initialized) {
      // Resolve the branch-qualified key once. A selection fade changes
      // thousands of values per frame, but never changes their keys.
      let saved = wb.edgeLightMix3DMap.get(edgeKey);
      if (!saved) wb.edgeLightMix3DMap.set(edgeKey, saved = {});
      anim3d.savedLight = saved;
      anim3d.highlight = saved.highlight;
      anim3d.particle = saved.particle;
      anim3d.arch = controlCache3dEmpty
        ? undefined
        : wb.edgeSplineControlCache3D.get(ctrlCacheKey3D);
      anim3d.memo = solveCache3dEmpty ? undefined : wb.edgeSplineSolveCache3D.get(ctrlCacheKey3D);
      anim3d.initialized = true;
    } else {
      if (controlCache3dEmpty) anim3d.arch = undefined;
      if (solveCache3dEmpty) anim3d.memo = undefined;
    }

    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isEdgeOutsideActiveFile =
      wb.canvasScope === "file" && (!s.isSelectable || !tNode.isSelectable);
    const isSourceSelected = s.selectionMember;
    const isTargetSelected = tNode.selectionMember;
    const isSourceHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && s.meta.selectionKey === wb.hoveredNodeId;
    const isTargetHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && tNode.meta.selectionKey === wb.hoveredNodeId;

    const bundleIdx = edgeMeta.bundleIdx;
    const isBundleHovered =
      bundleIdx >= 0 && bundleIdx === hoveredBundleIdx3d && !isEdgeOutsideActiveFile;

    const prevHighlight = anim3d.highlight;
    const preForceKeep =
      isSourceSelected ||
      isTargetSelected ||
      isSourceHovered ||
      isTargetHovered ||
      isBundleHovered ||
      (Boolean(spotlightSet) && (s.inSpotlight || tNode.inSpotlight)) ||
      (prevHighlight !== undefined && prevHighlight > 0.56);
    // A span touching the viewport passes either expanded-bounds test.
    if (!renderCompleteScene && !preForceKeep &&
        (s.roofX < canvasRect3d.minX || s.roofX > canvasRect3d.maxX ||
         s.roofY < canvasRect3d.minY || s.roofY > canvasRect3d.maxY)) {
      const spanDist = Math.hypot(tNode.roofX - s.roofX, tNode.roofY - s.roofY);
      const archMargin = Math.max(128, spanDist * 0.42);
      if (
        !isEdgeSpanRoughlyVisible(s.roofX, s.roofY, tNode.roofX, tNode.roofY, canvasRect3d, archMargin)
      ) {
        if (prevHighlight !== undefined && prevHighlight > 0.3) {
          anim3d.restingProfile = undefined;
          const decayed = prevHighlight * 0.78;
          anim3d.highlight = decayed;
          anim3d.savedLight!.highlight = decayed;
        }
        anim3d.bundleMix = undefined;
        continue;
      }
    }

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const prevParticle = anim3d.particle;
    // A settled wire may be at rest or fully outside a spotlight. Both
    // endpoints must agree, and transitions always evaluate the animation.
    const fullyLit = !hasSelection && !spotlightSet && s.inSpotlight && tNode.inSpotlight &&
      s.spotMix === 1 && tNode.spotMix === 1;
    const fullyDim = (selectionActive || Boolean(spotlightSet)) && !s.inSpotlight && !tNode.inSpotlight &&
      s.spotMix === 0 && tNode.spotMix === 0;
    const cacheable = (fullyLit || fullyDim) && !preForceKeep && !isEdgeOutsideActiveFile &&
      s.emphMix === 0 && tNode.emphMix === 0 && s.temporalPulse === 0 && tNode.temporalPulse === 0 &&
      s.temporalPresence === 1 && tNode.temporalPresence === 1 && edgeBranchAlpha === 1;
    const cachedProfile = cacheable && anim3d.restingIntensity === wb.activeEdgeIntensity &&
      anim3d.restingProfile?.bothInSpotlight === fullyLit ? anim3d.restingProfile : undefined;
    const edgeProfile = cachedProfile ?? evaluateCanvasEdgeHighlightProfile({
      mode: "3d",
      isDimmedOtherDoc: isEdgeOutsideActiveFile,
      hasSelection: selectionActive,
      selectedCount: effectiveSelectedCount3d,
      isSourceSelected,
      isTargetSelected,
      isSourceHovered,
      isTargetHovered,
      isBundleHovered,
      hasActiveSpotlight: Boolean(spotlightSet),
      sourceInSpotlight: s.inSpotlight,
      targetInSpotlight: tNode.inSpotlight,
      sourceSpotMix: s.spotMix,
      targetSpotMix: tNode.spotMix,
      sourceEmphMix: s.emphMix,
      targetEmphMix: tNode.emphMix,
      sourceTemporalPresence: s.temporalPresence,
      targetTemporalPresence: tNode.temporalPresence,
      sourceTemporalPulse: s.temporalPulse,
      targetTemporalPulse: tNode.temporalPulse,
      edgeBranchAlpha,
      backboneWeight: edgeSalience.backboneWeight,
      idleHighlightBoost: edgeSalience.idleHighlightBoost,
      isWhatIf,
      edgeIntensity: wb.activeEdgeIntensity,
      relation: e.relation,
      sourceNodeWeight: s.nodeWeight,
      targetNodeWeight: tNode.nodeWeight,
      sceneEdgeCount: edgeCount,
      prevHighlight,
      prevParticle,
    });
    if (!cachedProfile) {
      const settled =
        (prevHighlight === undefined || Math.abs(edgeProfile.smoothHighlight - prevHighlight) <= 1e-4) &&
        (prevParticle === undefined || Math.abs(edgeProfile.smoothParticle - prevParticle) <= 1e-4);
      anim3d.restingProfile = cacheable && settled ? edgeProfile : undefined;
      anim3d.restingIntensity = wb.activeEdgeIntensity;
    }
    if (prevHighlight === undefined || Math.abs(edgeProfile.smoothHighlight - prevHighlight) > 1e-4) {
      anim3d.highlight = edgeProfile.smoothHighlight;
      anim3d.savedLight!.highlight = edgeProfile.smoothHighlight;
    }
    if (prevParticle === undefined || Math.abs(edgeProfile.smoothParticle - prevParticle) > 1e-4) {
      anim3d.particle = edgeProfile.smoothParticle;
      anim3d.savedLight!.particle = edgeProfile.smoothParticle;
    }

    const lastMix = prior?.bundleMix;
    let bundleMix = 0;
    if (bundleIdx >= 0) {
      bundleMix = stepEdgeBundleMix(
        anim3d.bundleMix,
        resolveEdgeBundleTargetMix(
          reusableBundleTrunks3D[bundleIdx]?.strength ?? 0,
          isBundleHovered || isEdgeBundleFocus(edgeProfile, Boolean(spotlightSet)),
          wb.activeEdgeIntensity,
        ),
      );
      anim3d.bundleMix = bundleMix;
      if (bundleMix <= EDGE_BUNDLE_BADGE_MIX) noteEdgeBundlePeeled(bundleFrame, bundleIdx);
    }

    const isEdgeHighlighted =
      edgeProfile.isDirectSelected ||
      edgeProfile.isDirectHovered ||
      isBundleHovered ||
      (Boolean(spotlightSet) && edgeProfile.anyInSpotlight) ||
      edgeProfile.smoothHighlight > 0.56;

    if (canRetain && (isEdgeHighlighted || isNeg || isWhatIf ||
        !anim3d.restingProfile || !anim3d.arch || !anim3d.memo ||
        (bundleIdx >= 0 && edgePool3d[orderIdx]?.bundleMix !== bundleMix))) canRetain = false;

    const existingMemo3d = anim3d.memo;
    if (!deferBackground && (!existingMemo3d?.settled || existingMemo3d.geometryDigest !== geometryDigest3d)) {
      needsSolveOrder = true;
    }
    const hasSolvedRoute = Boolean(existingMemo3d && existingMemo3d.signature !== "");
    let item = edgePool3d[orderIdx];
    if (!item) {
      item = edgePool3d[orderIdx] = {
        edgeIdx: rawEdgeIdx,
        edgeMeta,
        drawRank: edgeProfile.drawRank,
        isEdgeHighlighted,
        hasSolvedRoute,
        distToCenter: 0,
        ctrlCacheKey3D,
        world: createWorldArch3D(),
        projectionDeferred: false,
        roofSpline: {
          startX: s.roofX,
          startY: s.roofY,
          c1x: s.roofX,
          c1y: s.roofY,
          c2x: tNode.roofX,
          c2y: tNode.roofY,
          endX: tNode.roofX,
          endY: tNode.roofY,
          archLiftZ: 0,
          lateralShift: 0,
        },
        e,
        s,
        tNode,
        sClean,
        tClean,
        isEdgeOutsideActiveFile,
        isNeg,
        isWhatIf,
        wiEdgeToken,
        isCrossDoc,
        edgeSalience,
        relationStyle: resolveEdgeRelationStyle(e.relation),
        associative: isAssociativeEdgeRelation(e.relation),
        visibleFrame: -1,
        edgeProfile,
        bundleIdx,
        bundleMix,
      };
    } else {
      item.s = s;
      item.tNode = tNode;
      item.roofSpline.startX = s.roofX;
      item.roofSpline.startY = s.roofY;
      item.roofSpline.endX = tNode.roofX;
      item.roofSpline.endY = tNode.roofY;
      item.isEdgeOutsideActiveFile = isEdgeOutsideActiveFile;
      item.edgeProfile = edgeProfile;
      item.drawRank = edgeProfile.drawRank;
      item.isEdgeHighlighted = isEdgeHighlighted;
      item.hasSolvedRoute = hasSolvedRoute;
      item.bundleMix = bundleMix;
    }
    item.steadyIntensity = undefined;
    item.replay = undefined;
    // During transitions the same world strip can keep animating. Its
    // projected length is valid only for the original camera pose.
    item.sameEndpoints = Boolean(canReplay && s.wireFlags && tNode.wireFlags &&
      !isEdgeHighlighted && !isNeg && !isWhatIf && item.visibleFrame === currentFrame - 1 &&
      (denseMotion || (fixedProjection && !item.projectionDeferred)) &&
      (bundleIdx < 0 || (lastMix === bundleMix && !reusableTrunkChanged[bundleIdx])));
    if (item.sameEndpoints && deferBackground && anim3d.arch &&
        item.roofSpline.archLiftZ === anim3d.arch.archLiftZ &&
        item.roofSpline.lateralShift === anim3d.arch.lateralShift) {
      if (bundleIdx >= 0) {
        bundleMemberLiftNext3D[bundleIdx] = Math.max(bundleMemberLiftNext3D[bundleIdx]!, anim3d.arch.archLiftZ);
      }
      if (!fixedProjection) item.projectionDeferred = true;
      replayBackgroundStrip(item, denseMotion);
      item.visibleFrame = currentFrame;
      preparedEdges3d.push(item);
      continue;
    }
    if (sameSolveSet && (item.solveSlot === undefined || lastSolveOrder3d[item.solveSlot] !== item)) {
      sameSolveSet = false;
    }
    candidates3d.push(item);
  }

  // Only budgeted obstacle solves need center-first ordering. With a moving
  // camera every foreground arch is eligible and background targets are held.
  if (needsSolveOrder) {
    for (const item of candidates3d) {
      const dx = (item.s.roofX + item.tNode.roofX) * 0.5 - viewCenterCx;
      const dy = (item.s.roofY + item.tNode.roofY) * 0.5 - viewCenterCy;
      item.distToCenter = dx * dx + dy * dy;
    }
    // Start the stable sort from the previous permutation only with
    // identical membership. The comparator still sees current distances,
    // priorities and ties, including the first frame after navigation.
    if (sameSolveSet && lastSolveOrder3d.length === candidates3d.length) candidates3d = lastSolveOrder3d;
    candidates3d.sort(
      (a, b) =>
        Number(b.isEdgeHighlighted) - Number(a.isEdgeHighlighted) ||
        Number(a.hasSolvedRoute) - Number(b.hasSolvedRoute) ||
        a.distToCenter - b.distToCenter ||
        a.edgeIdx - b.edgeIdx,
    );
    lastSolveOrder3d = candidates3d;
    for (let i = 0; i < candidates3d.length; i++) candidates3d[i]!.solveSlot = i;
  }

  const routeBudgetMs = getEffectiveRouteBudgetMs();
  const routeStartMs = performance.now();
  let solvedUnsettledCount = 0;
  let isBudgetExceeded = false;

  for (const item of candidates3d) {
    const {
      edgeMeta,
      s,
      tNode,
      sClean,
      tClean,
      isCrossDoc,
      edgeSalience,
      ctrlCacheKey3D,
      isEdgeHighlighted,
    } = item;
    const { anim3d } = edgeMeta;
    const prevArch3D = anim3d.arch;
    const prevMemo3D = anim3d.memo;
    if (prevMemo3D?.workerAlgo && (wb.customNodePosMap.size > 0 || wb.customTerritoryOffsetMap.size > 0)) {
      prevMemo3D.workerAlgo = undefined;
    }

    let smoothedArch3D = prevMemo3D?.target;
    if (deferBackground && !isEdgeHighlighted && prevArch3D) {
      smoothedArch3D = prevArch3D;
    } else if (
      prevMemo3D?.settled &&
      prevMemo3D.workerAlgo === wb.activeLayoutAlgo &&
      smoothedArch3D
    ) {
      // P3 (`T3.3`): 3D arch target was pre-solved in the Worker for `wb.activeLayoutAlgo`;
      // the frame loop only reads the cached target and steps damping.
      smoothedArch3D = prevArch3D
        ? stepEdgeSplineOffsets3D(prevArch3D, prevMemo3D.target, wb.lastFrameDt)
        : prevMemo3D.target;
      if (
        !prevArch3D ||
        Math.abs(prevArch3D.archLiftZ - smoothedArch3D.archLiftZ) > 1e-3 ||
        Math.abs(prevArch3D.lateralShift - smoothedArch3D.lateralShift) > 1e-3
      ) {
        anim3d.arch = smoothedArch3D;
        wb.edgeSplineControlCache3D.set(ctrlCacheKey3D, smoothedArch3D);
      } else {
        prevMemo3D.geometryDigest = geometryDigest3d;
      }
    } else if (!prevMemo3D?.settled || prevMemo3D.geometryDigest !== geometryDigest3d || !smoothedArch3D) {
      const budgetExceeded =
        !isEdgeHighlighted &&
        (deferBackground || (solvedUnsettledCount > 0 &&
          (isBudgetExceeded || (isBudgetExceeded = performance.now() - routeStartMs >= routeBudgetMs))));

      const canReuseInFlightMemo3D =
        prevMemo3D !== undefined &&
        prevMemo3D.geometryDigest === geometryDigest3d &&
        (budgetExceeded ||
          (prevMemo3D.signature !== "" &&
            prevArch3D !== undefined &&
            (Math.abs(prevArch3D.archLiftZ - prevMemo3D.target.archLiftZ) > 0.1 ||
              Math.abs(prevArch3D.lateralShift - prevMemo3D.target.lateralShift) > 0.1)));

      let solveMemo3D = prevMemo3D;
      if (!canReuseInFlightMemo3D || !solveMemo3D) {
        let localObstacles3d: ReadonlyArray<SculptureObstacle3D> = reusableLocalObstacles3d;
        if (budgetExceeded) {
          reusableLocalObstacles3d.length = 0;
        } else {
          const minWx = Math.min(s.wx, tNode.wx) - EDGE_ROUTE_3D_WINDOW_PAD;
          const maxWx = Math.max(s.wx, tNode.wx) + EDGE_ROUTE_3D_WINDOW_PAD;
          const minWy = Math.min(s.wy, tNode.wy) - EDGE_ROUTE_3D_WINDOW_PAD;
          const maxWy = Math.max(s.wy, tNode.wy) + EDGE_ROUTE_3D_WINDOW_PAD;
          // The moving overview can have no obstacle queries at all.
          if (gridDirty) {
            obstacleGrid3d.rebuild(sceneSculptureObstacles3D, sculptureObstacleBounds3D);
            gridDirty = false;
          }
          localObstacles3d = obstacleGrid3d.queryCorridor(
            s.wx,
            s.wy,
            tNode.wx,
            tNode.wy,
            minWx,
            minWy,
            maxWx,
            maxWy,
            EDGE_ROUTE_3D_WINDOW_PAD + 48,
            EDGE_ROUTE_3D_WINDOW_PAD + 48,
            reusableLocalObstacles3d,
          );
        }

        solveMemo3D = resolveElevatedArch3DMemoized(
          prevMemo3D,
          {
            sourceId: sClean,
            targetId: tClean,
            sWx: s.wx,
            sWy: s.wy,
            sWz: s.wz,
            sScale3d: s.scale3d,
            tWx: tNode.wx,
            tWy: tNode.wy,
            tWz: tNode.wz,
            tScale3d: tNode.scale3d,
            algo: wb.activeLayoutAlgo,
            isCrossDoc,
            backboneWeight: edgeSalience.backboneWeight,
            obstacles3d: localObstacles3d,
            prevState: prevArch3D,
          },
          budgetExceeded,
        );
        if (!budgetExceeded && (!prevMemo3D?.settled || solveMemo3D !== prevMemo3D)) {
          solvedUnsettledCount += 1;
        }
        solveMemo3D.geometryDigest = geometryDigest3d;
        if (solveMemo3D !== prevMemo3D) {
          anim3d.memo = solveMemo3D;
          wb.edgeSplineSolveCache3D.set(ctrlCacheKey3D, solveMemo3D);
        }
      }

      smoothedArch3D = prevArch3D
        ? stepEdgeSplineOffsets3D(prevArch3D, solveMemo3D.target, wb.lastFrameDt)
        : solveMemo3D.target;
      if (
        !prevArch3D ||
        Math.abs(prevArch3D.archLiftZ - smoothedArch3D.archLiftZ) > 1e-3 ||
        Math.abs(prevArch3D.lateralShift - smoothedArch3D.lateralShift) > 1e-3
      ) {
        anim3d.arch = smoothedArch3D;
        wb.edgeSplineControlCache3D.set(ctrlCacheKey3D, smoothedArch3D);
      }
    }

    // Solving can leave the arch exactly where it was. Keep its packed
    // controls and screen length even on the frame that ends a wheel gesture.
    if (item.sameEndpoints && item.roofSpline.archLiftZ === smoothedArch3D.archLiftZ &&
        item.roofSpline.lateralShift === smoothedArch3D.lateralShift) {
      if (item.bundleIdx >= 0) {
        bundleMemberLiftNext3D[item.bundleIdx] = Math.max(
          bundleMemberLiftNext3D[item.bundleIdx]!, smoothedArch3D.archLiftZ,
        );
      }
      if (!fixedProjection) item.projectionDeferred = true;
      replayBackgroundStrip(item, denseMotion);
      item.visibleFrame = currentFrame;
      preparedEdges3d.push(item);
      continue;
    }
    if (item.still?.cached) {
      item.still.spare = item.still.cached;
      item.still.cached = undefined;
      item.spare = item.still;
    }
    item.still = undefined;
    // Bend a resting cross-document arch onto its bundle's trunk; the route caches keep its own arch
    let bundleBlend: ArchBundleBlend3D | undefined;
    if (item.bundleIdx >= 0) {
      bundleMemberLiftNext3D[item.bundleIdx] = Math.max(
        bundleMemberLiftNext3D[item.bundleIdx]!,
        smoothedArch3D.archLiftZ,
      );
      const trunk = item.bundleMix > 1e-3 ? reusableBundleTrunks3D[item.bundleIdx] : undefined;
      if (trunk) {
        const controls = computeEdgeBundleControls(
          trunk,
          edgeMeta.bundleSourceOnA,
          s.wx,
          s.wy,
          tNode.wx,
          tNode.wy,
          reusableBundleControls3D,
        );
        const lift = resolveBundleTrunkArchLift3D(
          Math.hypot(trunk.bx - trunk.ax, trunk.by - trunk.ay),
          trunk.bz - trunk.az,
          bundleMemberLiftPrev3D[item.bundleIdx]!,
        );
        bundleBlend = reusableBundleBlend3D;
        bundleBlend.c1x = controls.c1x;
        bundleBlend.c1y = controls.c1y;
        bundleBlend.c1z = controls.c1z + lift;
        bundleBlend.c2x = controls.c2x;
        bundleBlend.c2y = controls.c2y;
        bundleBlend.c2z = controls.c2z + lift;
        bundleBlend.mix = item.bundleMix;
      }
    }

    buildWorldArch3D(
      {
        sWx: s.wx,
        sWy: s.wy,
        sWz: s.wz,
        sScale3d: s.scale3d,
        sCrownTopZ: s.crownTopZ,
        tWx: tNode.wx,
        tWy: tNode.wy,
        tWz: tNode.wz,
        tScale3d: tNode.scale3d,
        tCrownTopZ: tNode.crownTopZ,
      },
      smoothedArch3D,
      bundleBlend,
      item.world,
    );
    const { roofSpline } = item;
    roofSpline.archLiftZ = smoothedArch3D.archLiftZ;
    roofSpline.lateralShift = smoothedArch3D.lateralShift;
    // A visible endpoint proves the padded control polygon intersects the
    // view. Only fixed-tier unlabelled wires can skip CPU projection entirely.
    item.projectionDeferred = overview && denseMotion && !isEdgeHighlighted &&
      !item.isNeg && !item.isWhatIf && !waveActive &&
      s.roofX >= canvasRect3d.minX && s.roofX <= canvasRect3d.maxX &&
      s.roofY >= canvasRect3d.minY && s.roofY <= canvasRect3d.maxY;
    if (!item.projectionDeferred) projectArchControls3D(item.world, isoProject, roofSpline);

    if (
      !renderCompleteScene &&
      !item.projectionDeferred &&
      !isEdgeHighlighted &&
      !isBezierControlPolygonVisible(
        s.roofX,
        s.roofY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        tNode.roofX,
        tNode.roofY,
        canvasRect3d,
        24,
      )
    ) {
      continue;
    }
    if (item.visibleFrame !== currentFrame - 1) sameVisibleSet = false;
    item.visibleFrame = currentFrame;
    preparedEdges3d.push(item);
  }

  // During an orbit, or a uniform fade, ranks often stay in the same order.
  // Validate membership and monotonicity, including ties, before reusing it.
  if (sameVisibleSet && lastDrawOrder3d.length === preparedEdges3d.length) {
    preparedEdges3d = lastDrawOrder3d;
    for (let i = 1; i < preparedEdges3d.length; i++) {
      if (compareArchRank(preparedEdges3d[i - 1]!, preparedEdges3d[i]!) > 0) {
        preparedEdges3d.sort(compareArchRank);
        break;
      }
    }
  } else {
    preparedEdges3d.sort(compareArchRank);
    lastDrawOrder3d = preparedEdges3d;
  }

  if (overview) {
    // Inactive slots are explicitly cleared even if the new set is smaller.
    // A key is eligible only after the first settled frame was submitted.
    // Break the GL reuse chain on intensity/interaction changes even if
    // the same edge id happens to occupy the same sorted slot.
    if (stableCount && !resumeQuiet) quietOrder = new Uint32Array(preparedEdges3d.length);
    quietEpoch = stableCount > 0 ? currentFrame : 0;
    // The label pass visits highlighted overview edges only, in the same
    // transparent draw order. Collect them during the existing slot scan.
    const labelEdges: PreparedEdge3D[] | undefined = updatingSelection && stableCount ? [] : undefined;
    if (stableCount > 0) {
      if (quietOrder.length < preparedEdges3d.length) quietOrder = new Uint32Array(preparedEdges3d.length);
      for (let i = 0; i < preparedEdges3d.length; i++) {
        const item = preparedEdges3d[i]!;
        quietOrder[i] = item.steadyIntensity ? item.edgeIdx : 0;
        if (labelEdges && item.isEdgeHighlighted) labelEdges.push(item);
      }
    }
    // Minimal zoom has neither bundle badges nor their hit boxes.
    reusableBundleBadges3D.length = 0;
    if (canRetain && preparedEdges3d.length === edgeCount) {
      for (let i = 0; i < bundleCount3d; i++) {
        if (bundleMemberLiftNext3D[i] !== bundleMemberLiftPrev3D[i]) canRetain = false;
      }
      if (canRetain) motionBatch = { intensity: wb.activeEdgeIntensity };
    }
    return {
      bundleBadges: reusableBundleBadges3D, canvasRect3d, denseMotion, overview,
      preparedEdges3d, sceneSculptureObstacles3D, motionBatch, labelEdges,
      selectionDepth: preparedEdges3d.length === edgeCount ? selectionDepth : undefined,
    };
  }

  for (const item of preparedEdges3d) {
    if (item.bundleIdx < 0 || item.bundleMix <= EDGE_BUNDLE_BADGE_MIX) continue;
    const { roofSpline } = item;
    const mid = evalCubicBezier(
      roofSpline.startX,
      roofSpline.startY,
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      roofSpline.endX,
      roofSpline.endY,
      0.5,
    );
    noteEdgeBundleMember(
      bundleFrame,
      item.bundleIdx,
      mid.x,
      mid.y,
      item.edgeProfile.fadeProfile.midAlpha,
      item.isEdgeOutsideActiveFile,
    );
  }
  let hoveredAnchor3d: { x: number; y: number } | null = null;
  if (hoveredBundleIdx3d >= 0 && !geometryChanged3d && wb.hoveredEdgeBundleKey !== null) {
    const prevHit = wb.renderedEdgeBundleBadgeHitBoxes.find(
      (b) => b.key === wb.hoveredEdgeBundleKey,
    );
    if (prevHit) {
      hoveredAnchor3d = { x: prevHit.cx, y: prevHit.cy };
    }
  }
  const hoveredFallback3d =
    hoveredBundleIdx3d >= 0
      ? (() => {
          const trunk = reusableBundleTrunks3D[hoveredBundleIdx3d];
          if (!trunk) return undefined;
          const lift = resolveBundleTrunkArchLift3D(
            Math.hypot(trunk.bx - trunk.ax, trunk.by - trunk.ay),
            trunk.bz - trunk.az,
            bundleMemberLiftPrev3D[hoveredBundleIdx3d] ?? 0,
          );
          const pt = isoProject(
            (trunk.ax + trunk.bx) * 0.5,
            (trunk.ay + trunk.by) * 0.5,
            (trunk.az + trunk.bz) * 0.5 + lift * 0.75,
          );
          return { x: pt.x, y: pt.y };
        })()
      : undefined;
  const bundleBadges = collectEdgeBundleBadges(
    bundleFrame,
    reusableBundleTrunks3D,
    reusableBundleBadges3D,
    hoveredBundleIdx3d >= 0
      ? {
          hoveredBundleIdx: hoveredBundleIdx3d,
          hoveredAnchor: hoveredAnchor3d,
          fallbackAnchors: hoveredFallback3d
            ? Object.assign([], { [hoveredBundleIdx3d]: hoveredFallback3d })
            : undefined,
        }
      : undefined,
  );
  return { bundleBadges, canvasRect3d, denseMotion, overview, preparedEdges3d, sceneSculptureObstacles3D, motionBatch };
}

export type SandboxEdgeRoutes3D = ReturnType<typeof routeSandboxEdges3D>;

// Relation and branch are immutable on the edge. A single cached pair per edge
// survives camera changes while still tracking theme, status and animation.
function resolveArchColors(
  item: SandboxEdgeRoutes3D["preparedEdges3d"][number],
  mainlineAccentHex: string,
  neutralWireHex: string,
  smoothHighlight: number,
  gpuTint = false,
) {
  const { edgeMeta, e, s, tNode, isEdgeOutsideActiveFile, isNeg, isWhatIf } = item;
  const source = s.smoothAccent || mainlineAccentHex;
  const target = tNode.smoothAccent || mainlineAccentHex;
  const cached = edgeMeta.anim3d.wireColors;
  const blend = gpuTint ? -1 : Math.min(0.72, Math.max(0.24, smoothHighlight));
  if (cached && cached.source === source && cached.target === target &&
      cached.sourceStatus === s.effectiveStatus && cached.targetStatus === tNode.effectiveStatus &&
      cached.neutral === neutralWireHex && cached.dimmed === isEdgeOutsideActiveFile &&
      cached.blend === blend) return cached.pair;

  const rawEdgeColors = resolveEdgeEndpointColors({
    mainlineAccentHex,
    isDimmed: isEdgeOutsideActiveFile,
    isNeg,
    isWhatIf,
    branchId: e.branch_id,
    sourceAccentHex: s.smoothAccent,
    targetAccentHex: tNode.smoothAccent,
    sourceStatus: s.effectiveStatus,
    targetStatus: tNode.effectiveStatus,
    relation: e.relation,
  });
  const edgeColors = gpuTint ? rawEdgeColors : applyRestingEdgeColorRestraint(rawEdgeColors, {
    smoothHighlight,
    neutralWireHex,
    isDimmed: isEdgeOutsideActiveFile,
    isNeg,
    isWhatIf,
    sourceStatus: s.effectiveStatus,
    targetStatus: tNode.effectiveStatus,
  });
  const pair = {
    ...edgeColors,
    startRgb: batchColorRgb01(edgeColors.startHex),
    endRgb: batchColorRgb01(edgeColors.endHex),
  };
  edgeMeta.anim3d.wireColors = {
    source, target, sourceStatus: s.effectiveStatus, targetStatus: tNode.effectiveStatus,
    neutral: neutralWireHex, dimmed: isEdgeOutsideActiveFile, blend, pair,
  };
  return pair;
}


/** Draws the prepared edges as elevated 3D arches. */
export function drawSandboxEdges3D(
  _snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  scene: SandboxScene3D,
  edgeRoutes: SandboxEdgeRoutes3D,
) {
  const { denseMotion, overview, preparedEdges3d, motionBatch: batch } = edgeRoutes;
  const sceneEdgeCount = scene.sceneStatic.staticEdges.length;
  const showBundleBadges = resolveEdgeLodTier(wb.zoom, false, sceneEdgeCount) !== "minimal";
  if (!showBundleBadges && wb.hoveredEdgeBundleKey !== null) {
    wb.hoveredEdgeBundleKey = null;
  }
  const themeColors = resolveEdgePillThemeColors(frame);
  const laidOutBadges = showBundleBadges
    ? layoutEdgeBundleBadges(ctx, edgeRoutes.bundleBadges, wb.zoom)
    : [];
  const { edgeSourceNodeIdx, edgeTargetNodeIdx } = scene.sceneStatic.activeModeStatic;
  const staticEdges = scene.sceneStatic.staticEdges;
  wb.renderedEdgeBundleBadgeHitBoxes = showBundleBadges
    ? buildEdgeBundleBadgeHitBoxes(
        laidOutBadges,
        scene.sceneStatic.edgeBundles,
        (orderIdx) => {
          const meta = staticEdges[orderIdx];
          if (!meta) return null;
          const s = scene.placedNodesByMappedIdx[edgeSourceNodeIdx[orderIdx]!];
          const tNode = scene.placedNodesByMappedIdx[edgeTargetNodeIdx[orderIdx]!];
          return {
            sClean: meta.sClean,
            tClean: meta.tClean,
            relation: meta.edge.relation,
            isPresent: Boolean(
              s && tNode && s.temporalPresence >= 0.15 && tNode.temporalPresence >= 0.15,
            ),
          };
        },
      )
    : [];

  reusableRelLabelCandidates3d.length = 0;
  const labelEdges = edgeRoutes.labelEdges ?? preparedEdges3d;
  for (let i = 0; !batch && i < labelEdges.length; i++) {
    const item = labelEdges[i]!;
    if (overview && !item.isEdgeHighlighted) continue;
    const {
      edgeIdx,
      e,
      s,
      tNode,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      edgeProfile,
      isEdgeHighlighted,
      roofSpline,
      bundleIdx,
      bundleMix,
    } = item;
    const { smoothHighlight, edgeTemporalPresence, fadeProfile } = edgeProfile;
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted, sceneEdgeCount);
    if (
      edgeLodTier === "minimal" ||
      smoothHighlight <= EDGE_REL_LABEL_HIGHLIGHT_THRESHOLD ||
      edgeTemporalPresence <= 0.15 ||
      (bundleIdx >= 0 && bundleMix > EDGE_BUNDLE_BADGE_MIX)
    ) {
      continue;
    }
    const mid = evalCubicBezier(
      s.roofX,
      s.roofY,
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      tNode.roofX,
      tNode.roofY,
      0.5,
    );
    const midWeight =
      fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
    const pillAlpha =
      Math.min(1.0, (smoothHighlight - EDGE_REL_LABEL_HIGHLIGHT_THRESHOLD) * 2.1) *
      edgeTemporalPresence *
      midWeight;
    if (pillAlpha <= 0.02) continue;
    reusableRelLabelCandidates3d.push({
      x: mid.x,
      y: mid.y,
      relation: e.relation,
      isNeg,
      isWhatIf,
      wiTextHex: wiEdgeToken?.textHex,
      alpha: pillAlpha,
      priority: item.drawRank,
      orderIdx: edgeIdx,
    });
  }
  const laidOutRelLabels = selectNonOverlappingEdgeRelationLabels(ctx, reusableRelLabelCandidates3d, {
    zoom: wb.zoom,
    lang: wb.currentLang,
    themeColors,
    occupiedRects: laidOutBadges.map((b) => b.layout),
  });

  const glRuntime = getActiveCanvasGlRuntime();
  const gl = glRuntime?.getGlContext() ?? null;
  if (gl) {
    sharedCanvasCardPass2D.clearQueue();
    sharedCanvasGlyphPass.clearQueue();
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const { edgeStyle } = frame;
    const mainlineAccentHex = frame.blend("accent.primary");
    const neutralWireHex = lerpHexColor(
      frame.theme.tokens["ink.muted"],
      RESTING_NEUTRAL_EDGE_HEX,
      0.78,
    );
    const waveNowSec = (typeof performance !== "undefined" ? performance.now() : Date.now()) * 0.001;
    const causalWaveActive = hasActiveCausalWave(waveNowSec);
    if (batch && (batch.mainline !== mainlineAccentHex || batch.neutral !== neutralWireHex)) {
      batch.mainline = mainlineAccentHex;
      batch.neutral = neutralWireHex;
      batch.token = {};
    }
    // Only the global depth range is needed on the host for overview wires.
    // Traverse in graph order for locality when all edges are present.
    const depthEdges = preparedEdges3d.length === sceneEdgeCount ? edgePool3d : preparedEdges3d;
    const range = edgeRoutes.selectionDepth;
    let minEdgeDepth = range?.min ?? Number.POSITIVE_INFINITY;
    let maxEdgeDepth = range?.max ?? Number.NEGATIVE_INFINITY;
    for (let i = 0; !range && i < depthEdges.length; i++) {
      const item = depthEdges[i]!;
      const md = 0.5 * (item.s.depth + item.tNode.depth);
      if (md < minEdgeDepth) minEdgeDepth = md;
      if (md > maxEdgeDepth) maxEdgeDepth = md;
    }
    const edgeDepthSpan = Math.max(120, maxEdgeDepth - minEdgeDepth);
    let minimalWire: GlEdgeInstanceInput | undefined;
    const readEdge = (i: number): GlEdgeInstanceInput | GlCachedStrip => {
      const item = preparedEdges3d[i]!;
      if (item.replay) return item.replay;
      const {
        edgeIdx,
        e,
        s,
        tNode,
        isEdgeOutsideActiveFile,
        isNeg,
        isWhatIf,
        wiEdgeToken,
        isCrossDoc,
        edgeSalience,
        edgeProfile,
        isEdgeHighlighted,
        roofSpline,
      } = item;
      const {
        smoothHighlight: baseSmoothHighlight,
        smoothParticle: baseSmoothParticle,
        edgeTemporalPresence,
        fadeProfile,
      } = edgeProfile;
      const edgeWave =
        causalWaveActive && s.waveSource && !isEdgeOutsideActiveFile
          ? sampleCausalWaveEdgeEnergy(s.meta.selectionKey, tNode.meta.selectionKey, waveNowSec)
          : 0;
      const smoothHighlight = Math.min(1.0, baseSmoothHighlight + edgeWave * 0.78);
      const smoothParticle = Math.min(1.0, baseSmoothParticle + edgeWave * 0.85);
      const coarse = denseMotion && !isEdgeHighlighted && !isNeg && !isWhatIf && edgeWave === 0;
      const edgeLodTier = coarse
        ? "minimal"
        : resolveEdgeLodTier(wb.zoom, isEdgeHighlighted || edgeWave > 0.12, sceneEdgeCount);
      const world = overview && edgeLodTier === "minimal" ? item.world : undefined;
      const tintCode = world && !isEdgeOutsideActiveFile && !isNeg && !isWhatIf
        ? 1 + Number(isStatusTinted(s.effectiveStatus)) + 2 * Number(isStatusTinted(tNode.effectiveStatus))
        : 0;
      const edgeColors = resolveArchColors(item, mainlineAccentHex, neutralWireHex, smoothHighlight, tintCode > 0);
      let depthAlphaScale = 1;
      if (!world && !isEdgeHighlighted && smoothHighlight <= 0.42) {
        const midDepth = 0.5 * (s.depth + tNode.depth);
        const depthNorm = Math.max(0, Math.min(1, (midDepth - minEdgeDepth) / edgeDepthSpan));
        depthAlphaScale -= depthNorm * 0.16 * (1 - Math.min(1, smoothHighlight * 2.2));
      }
      const startX = s.roofX;
      const startY = s.roofY;
      const endX = tNode.roofX;
      const endY = tNode.roofY;

      const hasRibbon =
        edgeLodTier === "full" &&
        edgeStyle.ribbonWidth > 0.05 &&
        !isNeg &&
        !wiEdgeToken &&
        edgeTemporalPresence > 0.05;
      const hasAura =
        edgeLodTier === "full" && smoothHighlight > 0.38 && edgeTemporalPresence > 0.08;
      const baseWidth = 1.22 + edgeSalience.widthBoost3d * 0.75 + (isCrossDoc ? 0.20 : 0);
      const coreWidth = world ? baseWidth :
        (baseWidth + smoothHighlight * 1.05) * edgeStyle.coreWidth * edgeProfile.widthScale;

      const relationStyle = item.relationStyle;
      const wireDash = isNeg || wiEdgeToken
        ? resolveEdgeWireDash({
            isNeg,
            whatIfDash: wiEdgeToken?.edgeDashPattern ?? null,
            relation: e.relation,
            animTick,
            animateNegative: true,
          })
        : null;
      const dashPeriod = wireDash?.period ?? relationStyle.dash?.period ?? 0;
      const dashDuty = wireDash?.duty ?? relationStyle.dash?.duty ?? 0;
      const dashPhase = wireDash?.phase ?? 0;
      const depthAlpha = depthAlphaScale >= 0.995 ? 1 : depthAlphaScale;

      // Minimal wires have no ribbon, aura, particles, chevrons or terminals.
      // Stream their changing fields directly instead of retaining a second
      // 20k-element list of short-lived draw objects until the GL pass.
      const still = world && !edgeWave && !isNeg && !isWhatIf && !isEdgeOutsideActiveFile &&
        s.smoothAccent && tNode.smoothAccent && !s.waveSource && (s.wireFlags && tNode.wireFlags)
        ? (item.still ??= item.spare ?? {}) : undefined;
      if (still) item.spare = undefined;
      if (edgeLodTier === "minimal" && minimalWire) {
        minimalWire.still = still;
        minimalWire.tintCode = tintCode;
        minimalWire.world = world;
        minimalWire.widthScale = edgeProfile.widthScale;
        minimalWire.coarse = coarse;
        minimalWire.sx = startX;
        minimalWire.sy = startY;
        minimalWire.c1x = roofSpline.c1x;
        minimalWire.c1y = roofSpline.c1y;
        minimalWire.c2x = roofSpline.c2x;
        minimalWire.c2y = roofSpline.c2y;
        minimalWire.tx = endX;
        minimalWire.ty = endY;
        minimalWire.colors = edgeColors;
        minimalWire.fadeProfile = fadeProfile;
        minimalWire.depthAlphaScale = depthAlpha;
        minimalWire.coreWidth = coreWidth;
        minimalWire.dashPeriod = dashPeriod;
        minimalWire.dashDuty = dashDuty;
        minimalWire.dashPhase = dashPhase;
        minimalWire.phaseOffset = edgeIdx * 0.19;
        minimalWire.smoothHighlight = smoothHighlight;
        minimalWire.smoothParticle = smoothParticle;
        minimalWire.edgeTemporalPresence = edgeTemporalPresence;
        return minimalWire;
      }

      const allowParticles =
        edgeLodTier !== "minimal" &&
        smoothParticle > 0.04 &&
        (edgeLodTier === "full" || isEdgeHighlighted || edgeWave > 0.1);
      const hasHighlightExtras =
        edgeLodTier !== "minimal" && smoothHighlight > 0.42 && edgeTemporalPresence > 0.1;

      const wire: GlEdgeInstanceInput = {
        world,
        still,
        tintCode,
        widthScale: edgeProfile.widthScale,
        coarse,
        sx: startX,
        sy: startY,
        c1x: roofSpline.c1x,
        c1y: roofSpline.c1y,
        c2x: roofSpline.c2x,
        c2y: roofSpline.c2y,
        tx: endX,
        ty: endY,
        colors: edgeColors,
        fadeProfile,
        depthAlphaScale: depthAlpha,
        coreWidth,
        coreAlphaScale: edgeLodTier === "minimal" ? 0.78 : 1.0,
        auraWidth: hasAura
          ? (2.2 + edgeSalience.widthBoost3d * 1.4 + smoothHighlight * 2.4 + (isCrossDoc ? 0.5 : 0)) *
            edgeProfile.widthScale
          : 0,
        auraAlpha: hasAura ? (0.12 + smoothHighlight * 0.14) * edgeProfile.widthScale : 0,
        ribbonWidth: hasRibbon
          ? (edgeStyle.ribbonWidth + edgeSalience.widthBoost3d * 1.6) * edgeProfile.widthScale
          : 0,
        ribbonAlpha: hasRibbon
          ? edgeStyle.ribbonAlpha * (0.38 + smoothHighlight * 0.92)
          : 0,
        dashPeriod,
        dashDuty,
        dashPhase,
        smoothHighlight,
        smoothParticle,
        edgeTemporalPresence,
        allowParticles,
        particleStyle: edgeStyle.particle,
        particleTintHex: wiEdgeToken ? wiEdgeToken.textHex : undefined,
        phaseOffset: edgeIdx * 0.19,
        showChevron:
          relationStyle.terminal === "none" &&
          (hasHighlightExtras ||
            (relationStyle.restingChevron && edgeLodTier === "full" && edgeTemporalPresence > 0.1)),
        chevronLen: 3.8 + smoothHighlight * 1.5,
        chevronStrokeWidth: 1.1 + smoothHighlight * 0.45,
        relationMark: edgeLodTier !== "minimal" ? relationStyle.terminal : "none",
        relationMarkSize: 3.2 + smoothHighlight * 1.2,
        showForkOriginRing: Boolean(
          edgeLodTier !== "minimal" &&
            wiEdgeToken &&
            s.node.branch_id === "main" &&
            edgeTemporalPresence > 0.15,
        ),
        forkRingRadius: 5.8,
        show3dTerminals: hasHighlightExtras,
        terminalRadius: 1.6 + smoothHighlight * 0.75,
      };
      if (edgeLodTier === "minimal") minimalWire = wire;
      return wire;
    };

    if (laidOutRelLabels.length > 0) {
      enqueueEdgeRelationLabelsGl(gl, ctx, laidOutRelLabels, wb.zoom, dpr, themeColors);
    }
    if (laidOutBadges.length > 0) {
      enqueueEdgeBundleBadgesGl(gl, ctx, laidOutBadges, wb.zoom, { frame, zoom: wb.zoom, dpr });
    }
    const pixelWidth = glRuntime!.mainCanvas.width || 1280;
    const pixelHeight = glRuntime!.mainCanvas.height || 800;
    if (
      sharedCanvasEdgePass.renderEdges(gl, {
        mode: "3d",
        pixelWidth,
        pixelHeight,
        dpr,
        panX: wb.panX,
        panY: wb.panY,
        zoom: wb.zoom,
        animTick,
        camera: overview ? {
          rig: scene.rig,
          minDepth: minEdgeDepth,
          depthSpan: edgeDepthSpan,
          coreWidth: edgeStyle.coreWidth,
          neutralRgb: batchColorRgb01(neutralWireHex),
          staticBatch: batch?.token,
          endpoints: scene.placedNodesByMappedIdx,
          steady: !batch && quietEpoch && quietEpoch === routeFrame3d ? {
            scene: quietOrder, frame: quietEpoch, order: quietOrder,
          } : undefined,
        } : undefined,
        edges: { length: preparedEdges3d.length, read: readEdge },
      })
    ) {
      if (sharedCanvasCardPass2D.getQueuedCount() > 0 || sharedCanvasGlyphPass.getQueuedCount() > 0) {
        sharedCanvasCardPass2D.flush(gl, {
          viewportW: pixelWidth / dpr,
          viewportH: pixelHeight / dpr,
          dpr,
          panX: wb.panX,
          panY: wb.panY,
          zoom: wb.zoom,
        });
        sharedCanvasGlyphPass.flush(gl, {
          pixelWidth,
          pixelHeight,
          dpr,
          panX: wb.panX,
          panY: wb.panY,
          zoom: wb.zoom,
        });
      }
      return;
    }
    sharedCanvasCardPass2D.clearQueue();
    sharedCanvasGlyphPass.clearQueue();
  }

  for (const item of preparedEdges3d) {
    if (item.projectionDeferred || batch) projectForCpu(item, scene.isoProject);
    const {
      edgeIdx,
      e,
      s,
      tNode,
      isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeProfile,
      isEdgeHighlighted,
      roofSpline,
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;
    const { edgeStyle } = frame;
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted, sceneEdgeCount);

    const neutralWireHex = lerpHexColor(
      frame.theme.tokens["ink.muted"],
      RESTING_NEUTRAL_EDGE_HEX,
      0.78,
    );
    const edgeColors = resolveArchColors(item, frame.blend("accent.primary"), neutralWireHex, smoothHighlight);
    const pipeColor = edgeColors.midHex;

    // Pure Elevated 3D World-Space Arch Spline between Sculpture Crowns (roofX, roofY) — Zero Ground Projection & Zero Intermediate Sculpture Pierce!
    const startX = s.roofX;
    const startY = s.roofY;
    const endX = tNode.roofX;
    const endY = tNode.roofY;


    ctx.save();

    // Pass 0: the edge style's translucent band under positive mainline wires (`ribbon`)
    if (
      edgeLodTier === "full" &&
      edgeStyle.ribbonWidth > 0.05 &&
      !isNeg &&
      !wiEdgeToken &&
      edgeTemporalPresence > 0.05
    ) {
      ctx.globalAlpha = 1.0;
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        startX,
        startY,
        endX,
        endY,
        edgeColors,
        fadeProfile,
        edgeStyle.ribbonAlpha * (1 + smoothHighlight * 0.6),
      );
      ctx.lineWidth = (edgeStyle.ribbonWidth + edgeSalience.widthBoost3d * 2) * edgeProfile.widthScale;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(roofSpline.c1x, roofSpline.c1y, roofSpline.c2x, roofSpline.c2y, endX, endY);
      ctx.stroke();
    }

    // Pass 1: Soft Optical Bloom Halo (strictly on highlighted edges)
    if (edgeLodTier === "full" && smoothHighlight > 0.38 && edgeTemporalPresence > 0.08) {
      ctx.globalAlpha = 1.0;
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        startX,
        startY,
        endX,
        endY,
        edgeColors,
        fadeProfile,
        (0.12 + smoothHighlight * 0.14) * edgeProfile.widthScale,
      );
      ctx.lineWidth =
        (2.2 + edgeSalience.widthBoost3d * 1.4 + smoothHighlight * 2.4 + (isCrossDoc ? 0.5 : 0)) *
        edgeProfile.widthScale;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
      );
      ctx.stroke();
    }

    // Pass 2: Crisp Luminous Core Energy Filament (fades out toward unhighlighted endpoint)
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle =
      edgeLodTier === "minimal"
        ? hexToRgba(pipeColor, fadeProfile.midAlpha * 0.78)
        : edgeLodTier === "reduced" && !isEdgeHighlighted
          ? hexToRgba(pipeColor, fadeProfile.midAlpha)
          : createEdgeGradientOrColor(
              ctx,
              startX,
              startY,
              endX,
              endY,
              edgeColors,
              fadeProfile,
              1.0,
            );
    ctx.lineWidth =
      (1.22 + edgeSalience.widthBoost3d * 0.75 + smoothHighlight * 1.05 + (isCrossDoc ? 0.20 : 0)) *
      edgeStyle.coreWidth *
      edgeProfile.widthScale;
    const relationStyle = resolveEdgeRelationStyle(e.relation);
    const wireDash = resolveEdgeWireDash({
      isNeg,
      whatIfDash: wiEdgeToken ? wiEdgeToken.edgeDashPattern : null,
      relation: e.relation,
      animTick,
      animateNegative: true,
    });
    ctx.setLineDash(edgeWireDashSegments(wireDash));
    ctx.lineDashOffset = -wireDash.phase;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      endX,
      endY,
    );
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    if (edgeLodTier === "minimal") {
      ctx.restore();
      continue;
    }
    const allowParticles = smoothParticle > 0.04 && (edgeLodTier === "full" || isEdgeHighlighted);

    // Relation marks (frontend-and-canvas.md §3.1): the resting causal chevron and the negative mark
    const markCurve = {
      sx: startX,
      sy: startY,
      c1x: roofSpline.c1x,
      c1y: roofSpline.c1y,
      c2x: roofSpline.c2x,
      c2y: roofSpline.c2y,
      tx: endX,
      ty: endY,
    };
    if (
      relationStyle.restingChevron &&
      edgeLodTier === "full" &&
      smoothHighlight <= 0.42 &&
      edgeTemporalPresence > 0.1
    ) {
      drawEdgeRelationMarkCpu(ctx, "chevron", markCurve, EDGE_CHEVRON_T, 3.6, 1.05, edgeColors.endHex,
        sampleEdgeFadeAlphaAtT(fadeProfile, EDGE_CHEVRON_T));
    }
    if (relationStyle.terminal !== "none") {
      drawEdgeRelationMarkCpu(ctx, relationStyle.terminal, markCurve, EDGE_RELATION_MARK_T,
        3.2 + smoothHighlight * 1.2, 1.1 + smoothHighlight * 0.45, edgeColors.endHex,
        Math.min(0.95, sampleEdgeFadeAlphaAtT(fadeProfile, EDGE_RELATION_MARK_T) * 1.4));
    }

    // Fork Origin Ring (`◎`) on mainline pivot sculpture crown when a counterfactual edge diverges
    if (wiEdgeToken && s.node.branch_id === "main" && edgeTemporalPresence > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, fadeProfile.startAlpha * 1.25);
      ctx.strokeStyle = edgeColors.startHex;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(startX, startY, 5.8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Pass 3: Theme-Coordinated 3D Emitter/Receiver Terminals, Relation Badge & Directional Chevron
    if (smoothHighlight > 0.42 && edgeTemporalPresence > 0.1) {
      const termR = 1.6 + smoothHighlight * 0.75;
      ctx.fillStyle = edgeColors.startHex;
      ctx.globalAlpha = fadeProfile.startAlpha;
      ctx.beginPath();
      ctx.arc(startX, startY, termR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = edgeColors.endHex;
      ctx.globalAlpha = fadeProfile.endAlpha;
      ctx.beginPath();
      ctx.arc(endX, endY, termR, 0, Math.PI * 2);
      ctx.fill();

      const pNear = evalCubicBezier(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        0.82,
      );
      const pPrev = evalCubicBezier(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        0.78,
      );
      const tangAngle = Math.atan2(pNear.y - pPrev.y, pNear.x - pPrev.x);
      const chevLen = 3.8 + smoothHighlight * 1.5;
      if (relationStyle.terminal === "none") {
        ctx.globalAlpha = sampleEdgeFadeAlphaAtT(fadeProfile, 0.82);
        ctx.strokeStyle = edgeColors.endHex;
        ctx.lineWidth = 1.1 + smoothHighlight * 0.45;
        ctx.beginPath();
        ctx.moveTo(
          pNear.x - Math.cos(tangAngle - 0.48) * chevLen,
          pNear.y - Math.sin(tangAngle - 0.48) * chevLen,
        );
        ctx.lineTo(pNear.x, pNear.y);
        ctx.lineTo(
          pNear.x - Math.cos(tangAngle + 0.48) * chevLen,
          pNear.y - Math.sin(tangAngle + 0.48) * chevLen,
        );
        ctx.stroke();
      }
    }

    // Pass 4a: `packet` edge style, square data packets marching along highlighted wires
    const packetAlpha =
      allowParticles && edgeStyle.particle === "packet"
        ? packetStreamAlpha(smoothParticle, smoothHighlight, edgeTemporalPresence)
        : 0;
    if (packetAlpha > 0.03 && edgeTemporalPresence > 0.05) {
      ctx.save();
      ctx.globalAlpha = 1.0;
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        startX,
        startY,
        endX,
        endY,
        wiEdgeToken ? wiEdgeToken.textHex : packetEdgeColors(edgeColors),
        fadeProfile,
        packetAlpha,
      );
      ctx.lineWidth = 2.4 + smoothHighlight * 1.1;
      ctx.lineCap = "butt";
      ctx.setLineDash([3, 8.5]);
      ctx.lineDashOffset = -(animTick * 34 + edgeIdx * 5);
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(roofSpline.c1x, roofSpline.c1y, roofSpline.c2x, roofSpline.c2y, endX, endY);
      ctx.stroke();
      ctx.restore();
    }

    // Pass 4: Graduated Multi-Sample Comet Pulse Stream (smoothly fades out toward unhighlighted endpoint)
    if (
      allowParticles &&
      edgeStyle.particle === "comet" &&
      smoothParticle > 0.03 &&
      edgeTemporalPresence > 0.05
    ) {
      const particleAlpha = Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence;
      const headPhase = edgeParticlePhaseAt(animTick, edgeIdx * 0.19);

      const trailOffsets = [0, 0.026, 0.052];
      trailOffsets.forEach((off, tIdx) => {
        const pPhase = (headPhase - off + 1.0) % 1.0;
        const pWeight = sampleEdgeParticleWeightAtT(fadeProfile, pPhase);
        const weightedParticleAlpha = particleAlpha * pWeight;
        if (weightedParticleAlpha <= 0.02) return;
        const orb = evalCubicBezier(
          startX,
          startY,
          roofSpline.c1x,
          roofSpline.c1y,
          roofSpline.c2x,
          roofSpline.c2y,
          endX,
          endY,
          pPhase,
        );
        const sampleColor = lerpHexColor(edgeColors.startHex, edgeColors.endHex, pPhase);
        const falloff = tIdx === 0 ? 1.0 : tIdx === 1 ? 0.52 : 0.24;
        const rCore =
          (1.75 + smoothHighlight * 0.80) * (1 - tIdx * 0.24) * (0.65 + 0.35 * pWeight);

        ctx.save();
        if (tIdx === 0) {
          ctx.globalAlpha = weightedParticleAlpha * 0.32;
          ctx.fillStyle = sampleColor;
          ctx.beginPath();
          ctx.arc(
            orb.x,
            orb.y,
            (3.6 + smoothHighlight * 1.6) * (0.65 + 0.35 * pWeight),
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
        ctx.globalAlpha = weightedParticleAlpha * falloff;
        ctx.fillStyle = tIdx === 0 ? "#FAF9F5" : sampleColor;
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, rCore, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }

    ctx.restore();
  }
  if (laidOutRelLabels.length > 0) {
    drawEdgeRelationLabelsCpu(ctx, laidOutRelLabels, themeColors);
  }
  if (laidOutBadges.length > 0) {
    drawEdgeBundleBadgesCpu(ctx, laidOutBadges, { frame, zoom: wb.zoom });
  }
}
