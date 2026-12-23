// Plan world-space routes and draw order. The drawing pass consumes this frame only.
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { hasActiveCausalWave } from "../causalWave.ts";
import { evalCubicBezier } from "../drawPrimitives.ts";
import {
  addEdgeBundleEnds,
  beginEdgeBundleFrame,
  collectEdgeBundleBadges,
  computeEdgeBundleControls,
  createEdgeBundleTrunk,
  EDGE_BUNDLE_BADGE_MIX,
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
  getEffectiveRouteBudgetMs,
  buildWorldArch3D,
  createWorldArch3D,
  projectArchControls3D,
  resolveBundleTrunkArchLift3D,
  resolveElevatedArch3DMemoized,
  stepEdgeSplineOffsets3D,
} from "../edgeSplines.ts";
import {
  evaluateCanvasEdgeHighlightProfile,
  isAssociativeEdgeRelation,
  stepBackgroundProfile3D,
  resolveEdgeRelationStyle,
} from "../edgeStyling.ts";
import { measureEdgeStrip, supportsIndexedEndpoints } from "../gl/edgePass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import {
  FULL_SCENE_RENDER_LIMIT,
  isBezierControlPolygonVisible,
  isEdgeSpanRoughlyVisible,
} from "../viewCulling.ts";
import type { SandboxScene3D } from "./scene3d.ts";
import { edgeRouteCache3D, type PreparedEdge3D } from "./edgeRouteCache3d.ts";

// A stable endpoint has the same world geometry, pigment and status as
// the preceding frame. The two settled states also have no animation.
const STABLE = 1;
const LIT = 2;
const DIM = 3;
const FADING_IN = 4;
const FADING_OUT = 5;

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
  const cache = edgeRouteCache3D(sceneStatic);
  const {
    pool: edgePool3d, previousRig, drawOrder: lastDrawOrder3d, solveOrder: lastSolveOrder3d,
    trunks: reusableBundleTrunks3D, trunkChanged: reusableTrunkChanged,
    badges: reusableBundleBadges3D, controls: reusableBundleControls3D, blend: reusableBundleBlend3D,
  } = cache;
  const renderCompleteScene = edgeCount <= FULL_SCENE_RENDER_LIMIT;
  const { canvasRect3d, sdfScene: { denseMotion } } = gpuPass;
  const viewCenterCx = (canvasRect3d.minX + canvasRect3d.maxX) * 0.5;
  const viewCenterCy = (canvasRect3d.minY + canvasRect3d.maxY) * 0.5;

  // ── Layer 2: Shadowless 3D Causal Light-Threads (无地面投影 · 纯净悬空流光能量弧) ──
  const sceneSculptureObstacles3D = cache.obstacles;
  let rebuildGrid = cache.geometryDigest === undefined;
  const overview = edgeCount >= 2000 && wb.zoom < 0.35 && Boolean(getActiveCanvasGlRuntime()?.getGlContext());
  const wheelStep = overview && !rebuildGrid && cache.previousZoom !== wb.zoom;
  cache.previousZoom = wb.zoom;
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
    if (!previous || previous.id !== item.meta.selectionKey || previous.wx !== item.wx ||
        previous.wy !== item.wy || previous.scale3d !== item.scale3d) {
      rebuildGrid = true;
      sceneSculptureObstacles3D[obstacleCount] = {
        id: item.meta.selectionKey, wx: item.wx, wy: item.wy, wz: item.wz, scale3d: item.scale3d,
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
    cache.gridDirty = true;
  }
  const geometryChanged3d = rebuildGrid || cache.geometryDigest !== geometryDigest3d;
  if (canRetain && inputsStable && !geometryChanged3d &&
      cache.motionBatch?.intensity === wb.activeEdgeIntensity &&
      wb.edgeSplineControlCache3D.size && wb.edgeSplineSolveCache3D.size) {
    return {
      bundleBadges: reusableBundleBadges3D, canvasRect3d, denseMotion, overview,
      preparedEdges3d: lastDrawOrder3d, depthEdges: edgePool3d, sceneSculptureObstacles3D, motionBatch: cache.motionBatch,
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
  cache.previousRig = rig;
  cache.motionBatch = undefined;
  const currentFrame = ++cache.frame;
  if (geometryChanged3d) {
    cache.geometryDigest = geometryDigest3d;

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
  const { previous: bundleMemberLiftPrev3D, next: bundleMemberLiftNext3D } = cache.beginBundles(geometryChanged3d);
  const bundleFrame = beginEdgeBundleFrame(cache.bundleFrame, bundleCount3d);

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
  const resumeQuiet = cache.canReplaySlots(steadyKind, wb.activeEdgeIntensity);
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
        if (supportsIndexedEndpoints(cached) && wb.activeEdgeIntensity !== "full" && a.highlight !== undefined) {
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
      const memo = solveCache3dEmpty ? undefined : wb.edgeSplineSolveCache3D.get(ctrlCacheKey3D);
      anim3d.memo = memo?.workerAlgo && memo.workerLayoutId !== sceneStatic.activeModeStatic.spatialLayout.workerLayoutId
        ? undefined : memo;
      anim3d.initialized = true;
    } else {
      if (controlCache3dEmpty) anim3d.arch = undefined;
      if (solveCache3dEmpty) anim3d.memo = undefined;
    }

    const isCrossDoc = s.meta.territoryKey !== tNode.meta.territoryKey;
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
    cache.solveOrder = candidates3d;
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
        solveMemo3D = resolveElevatedArch3DMemoized(
          prevMemo3D,
          {
            sourceId: s.meta.selectionKey,
            targetId: tNode.meta.selectionKey,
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
            obstacles3d: budgetExceeded ? undefined : cache.query(s, tNode),
            prevState: prevArch3D,
          },
          budgetExceeded,
        );
        if (!budgetExceeded && (!prevMemo3D?.settled || solveMemo3D !== prevMemo3D)) {
          solvedUnsettledCount += 1;
        }
        if (!budgetExceeded) solveMemo3D.geometryDigest = geometryDigest3d;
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
    cache.drawOrder = preparedEdges3d;
  }

  // Depth can scan in graph order for locality only when no edge was culled.
  const depthEdges = preparedEdges3d.length === edgeCount ? edgePool3d : preparedEdges3d;
  if (overview) {
    const labelEdges: PreparedEdge3D[] | undefined = updatingSelection && stableCount ? [] : undefined;
    const steady = stableCount
      ? cache.recordSlots(preparedEdges3d, steadyKind, wb.activeEdgeIntensity, labelEdges)
      : undefined;
    // Minimal zoom has neither bundle badges nor their hit boxes.
    reusableBundleBadges3D.length = 0;
    if (canRetain && preparedEdges3d.length === edgeCount) {
      for (let i = 0; i < bundleCount3d; i++) {
        if (bundleMemberLiftNext3D[i] !== bundleMemberLiftPrev3D[i]) canRetain = false;
      }
      if (canRetain) cache.motionBatch = { intensity: wb.activeEdgeIntensity };
    }
    return {
      bundleBadges: reusableBundleBadges3D, canvasRect3d, denseMotion, overview,
      preparedEdges3d, depthEdges, sceneSculptureObstacles3D, motionBatch: cache.motionBatch, steady, labelEdges,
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
  return {
    bundleBadges, canvasRect3d, denseMotion, overview, preparedEdges3d, depthEdges,
    sceneSculptureObstacles3D, motionBatch: cache.motionBatch,
  };
}

export type SandboxEdgeRoutes3D = ReturnType<typeof routeSandboxEdges3D>;
