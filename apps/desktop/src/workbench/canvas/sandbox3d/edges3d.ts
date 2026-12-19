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
  project3DElevatedArchSpline,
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
  packetEdgeColors,
  packetStreamAlpha,
  RESTING_NEUTRAL_EDGE_HEX,
  resolveEdgeEndpointColors,
  resolveEdgeRelationStyle,
  resolveEdgeWireDash,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "../edgeStyling.ts";
import {
  buildDenseEdgeRouteOrderIndices,
  resolveDenseEdgeBundleMemberStride3D,
  DENSE_EDGE_INTERACTION_BUDGET,
  resolveDenseEdgeRouteStride3D,
  resolveEdgeLodTier,
} from "../lod.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { type GlEdgeInstanceInput, sharedCanvasEdgePass } from "../gl/edgePass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { sculptureObstacleBounds3D, UniformSpatialGrid } from "../spatialGrid.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { EdgeStaticMeta } from "../sceneStatic.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { isBezierControlPolygonVisible, isEdgeSpanRoughlyVisible } from "../viewCulling.ts";
import type { SandboxScene3D } from "./scene3d.ts";

const obstacleGrid3d = new UniformSpatialGrid<SculptureObstacle3D>();
const reusableLocalObstacles3d: SculptureObstacle3D[] = [];
const reusableSceneSculptureObstacles3D: SculptureObstacle3D[] = [];
let lastSceneStatic3d: SandboxScene3D["sceneStatic"] | null = null;
let lastGeometryDigest3d = 0;
const reusableGlEdges3d: GlEdgeInstanceInput[] = [];
const reusableRelLabelCandidates3d: EdgeRelationLabelInput[] = [];
const reusableBundleTrunks3D: EdgeBundleTrunk[] = [];
const reusableBundleFrame3D = createEdgeBundleFrame();
const reusableBundleControls3D = createEdgeBundleControls();
const reusableBundleBlend3D: ArchBundleBlend3D = { c1x: 0, c1y: 0, c1z: 0, c2x: 0, c2y: 0, c2z: 0, mix: 0 };
const reusableBundleBadges3D: EdgeBundleBadge[] = [];
/** Highest member arch lift per bundle, last frame's (read) and this frame's (written). */
let bundleMemberLiftPrev3D = new Float64Array(0);
let bundleMemberLiftNext3D = new Float64Array(0);
let lastBundleSceneStatic3d: SandboxScene3D["sceneStatic"] | null = null;
let lastDenseRouteSceneStatic3d: SandboxScene3D["sceneStatic"] | null = null;
let lastDenseRouteInteractionKey3d = "";
let lastDenseRouteStride3d = 1;
let lastDenseRouteOrderIndices3d: number[] | null = null;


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
    isNodeSelected,
    isoProject,
    placedNodesByMappedIdx,
    primarySandboxEntries,
    sceneStatic,
    selectedCleanId,
    spotlightSet,
  } = scene;
  const { edgeSourceNodeIdx, edgeTargetNodeIdx } = sceneStatic.activeModeStatic;
  const staticEdges = sceneStatic.staticEdges;
  const edgeCount = staticEdges.length;
  const denseEdgeRouteStride3d = resolveDenseEdgeRouteStride3D(edgeCount, wb.zoom);
  const isFocusedDenseEdge3d = (
    orderIdx: number,
    sClean: string,
    tClean: string,
    edgeKey?: string,
    bundleIdx = -1,
  ) => {
    if (
      wb.selectedNodeIds.has(sClean) ||
      wb.selectedNodeIds.has(tClean) ||
      selectedCleanId === sClean ||
      selectedCleanId === tClean ||
      wb.hoveredNodeId === sClean ||
      wb.hoveredNodeId === tClean ||
      spotlightSet?.has(sClean) ||
      spotlightSet?.has(tClean)
    ) {
      return true;
    }
    const source = placedNodesByMappedIdx[edgeSourceNodeIdx[orderIdx]];
    const target = placedNodesByMappedIdx[edgeTargetNodeIdx[orderIdx]];
    if (source?.isHighlightedEntity || target?.isHighlightedEntity) return true;
    if (edgeKey && (wb.edgeHighlightMixMap.get(edgeKey) ?? 0) > 0.3) return true;
    if (wb.hoveredEdgeBundleKey !== null && bundleIdx >= 0) {
      const bundle = sceneStatic.edgeBundles[bundleIdx];
      if (bundle && edgeBundleKey(bundle) === wb.hoveredEdgeBundleKey) return true;
    }
    return false;
  };
  const keepDenseEdge3d = (
    orderIdx: number,
    sClean: string,
    tClean: string,
    edgeKey?: string,
    bundleIdx = -1,
  ) =>
    denseEdgeRouteStride3d === 1 ||
    orderIdx % denseEdgeRouteStride3d === 0 ||
    isFocusedDenseEdge3d(orderIdx, sClean, tClean, edgeKey, bundleIdx);
  const hasForcedDenseEdges =
    wb.selectedNodeIds.size > 0 ||
    selectedCleanId !== null ||
    wb.hoveredNodeId !== null ||
    wb.hoveredEdgeBundleKey !== null ||
    Boolean(spotlightSet && spotlightSet.size > 0) ||
    primarySandboxEntries.some(([, item]) => item.isHighlightedEntity);
  const denseRouteInteractionKey3d = [
    Array.from(wb.selectedNodeIds).join(","),
    selectedCleanId ?? "",
    wb.hoveredNodeId ?? "",
    wb.hoveredEdgeBundleKey ?? "",
    spotlightSet ? Array.from(spotlightSet).join(",") : "",
    scene.activeEntitySpotlightName ?? "",
  ].join("|");
  let denseRouteOrderIndices3d: number[] | null;
  if (
    lastDenseRouteSceneStatic3d === sceneStatic &&
    lastDenseRouteInteractionKey3d === denseRouteInteractionKey3d &&
    lastDenseRouteStride3d === denseEdgeRouteStride3d
  ) {
    denseRouteOrderIndices3d = lastDenseRouteOrderIndices3d;
  } else {
    denseRouteOrderIndices3d =
      denseEdgeRouteStride3d > 1
        ? buildDenseEdgeRouteOrderIndices(
            edgeCount,
            denseEdgeRouteStride3d,
            hasForcedDenseEdges
              ? (orderIdx) => {
                  const staticEdge = staticEdges[orderIdx];
                  return Boolean(
                    staticEdge &&
                      isFocusedDenseEdge3d(
                        orderIdx,
                        staticEdge.sClean,
                        staticEdge.tClean,
                        staticEdge.edgeKey3d,
                        staticEdge.bundleIdx,
                      ),
                  );
                }
              : undefined,
            DENSE_EDGE_INTERACTION_BUDGET,
          )
        : null;
    lastDenseRouteSceneStatic3d = sceneStatic;
    lastDenseRouteInteractionKey3d = denseRouteInteractionKey3d;
    lastDenseRouteStride3d = denseEdgeRouteStride3d;
    lastDenseRouteOrderIndices3d = denseRouteOrderIndices3d;
  }
  const { canvasRect3d } = gpuPass;
  const viewCenterCx = (canvasRect3d.minX + canvasRect3d.maxX) * 0.5;
  const viewCenterCy = (canvasRect3d.minY + canvasRect3d.maxY) * 0.5;

  // ── Layer 2: Shadowless 3D Causal Light-Threads (无地面投影 · 纯净悬空流光能量弧) ──
  let geometryDigest3d = 0x811c9dc5;
  const feedGeom3d = (v: number) => {
    geometryDigest3d = Math.imul(geometryDigest3d ^ v, 0x01000193);
  };
  for (let i = 0; i < wb.activeLayoutAlgo.length; i++) {
    feedGeom3d(wb.activeLayoutAlgo.charCodeAt(i));
  }
  feedGeom3d(primarySandboxEntries.length);
  for (let i = 0; i < primarySandboxEntries.length; i++) {
    const item = primarySandboxEntries[i][1];
    if (item.temporalPresence < 0.15) continue;
    feedGeom3d(Math.round(item.wx * 2));
    feedGeom3d(Math.round(item.wy * 2));
    feedGeom3d(Math.round(item.wz * 2));
    feedGeom3d(Math.round(item.scale3d * 100));
  }
  geometryDigest3d >>>= 0;

  const sceneSculptureObstacles3D = reusableSceneSculptureObstacles3D;
  const geometryChanged3d = lastSceneStatic3d !== sceneStatic || lastGeometryDigest3d !== geometryDigest3d;
  if (geometryChanged3d) {
    lastSceneStatic3d = sceneStatic;
    lastGeometryDigest3d = geometryDigest3d;
    sceneSculptureObstacles3D.length = 0;
    for (let i = 0; i < primarySandboxEntries.length; i++) {
      const item = primarySandboxEntries[i][1];
      if (item.temporalPresence < 0.15) continue;
      sceneSculptureObstacles3D.push({
        id: item.cleanId,
        wx: item.wx,
        wy: item.wy,
        wz: item.wz,
        scale3d: item.scale3d,
      });
    }
    obstacleGrid3d.rebuild(sceneSculptureObstacles3D, sculptureObstacleBounds3D);

    // Bundle trunks: the centroid of each cross-document bundle's arch crowns in its two documents
    const edgeBundles = sceneStatic.edgeBundles;
    while (reusableBundleTrunks3D.length < edgeBundles.length) {
      reusableBundleTrunks3D.push(createEdgeBundleTrunk());
    }
    for (let bundleIdx = 0; bundleIdx < edgeBundles.length; bundleIdx++) {
      const trunk = reusableBundleTrunks3D[bundleIdx]!;
      resetEdgeBundleTrunk(trunk);
      const members = edgeBundles[bundleIdx]!.members;
      const memberStride = resolveDenseEdgeBundleMemberStride3D(
        members.length,
        edgeCount,
        wb.zoom,
      );
      for (let memberOffset = 0; memberOffset < members.length; memberOffset += memberStride) {
        const orderIdx = members[memberOffset]!;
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
  bundleMemberLiftNext3D.fill(0, 0, bundleCount3d);
  const bundleFrame = beginEdgeBundleFrame(reusableBundleFrame3D, bundleCount3d);

  const solveCache3dEmpty = wb.edgeSplineSolveCache3D.size === 0;
  const controlCache3dEmpty = wb.edgeSplineControlCache3D.size === 0;

  const effectiveSelectedCount3d =
    wb.selectedNodeIds.size > 0 ? wb.selectedNodeIds.size : selectedCleanId ? 1 : 0;
  type PreparedEdge3D = {
    edgeIdx: number;
    edgeMeta: EdgeStaticMeta;
    drawRank: number;
    isEdgeHighlighted: boolean;
    hasSolvedRoute: boolean;
    distToCenter: number;
    ctrlCacheKey3D: string;
    roofSpline: ReturnType<typeof project3DElevatedArchSpline>;
    e: EdgeCurveLayout;
    s: NonNullable<typeof placedNodesByMappedIdx[number]>;
    tNode: NonNullable<typeof placedNodesByMappedIdx[number]>;
    sClean: string;
    tClean: string;
    isEdgeOutsideActiveFile: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: EdgeWeightSalienceProfile;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
    bundleIdx: number;
    /** How far the arch sits on its bundle's trunk this frame (`edgeBundling.ts`). */
    bundleMix: number;
  };
  const candidates3d: PreparedEdge3D[] = [];

  const routeOrderCount3d = denseRouteOrderIndices3d?.length ?? edgeCount;
  for (let routeOrderIdx = 0; routeOrderIdx < routeOrderCount3d; routeOrderIdx++) {
    const orderIdx = denseRouteOrderIndices3d?.[routeOrderIdx] ?? routeOrderIdx;
    const sIdx = edgeSourceNodeIdx[orderIdx];
    const tIdx = edgeTargetNodeIdx[orderIdx];
    if (sIdx < 0 || tIdx < 0) continue;
    const s = placedNodesByMappedIdx[sIdx];
    const tNode = placedNodesByMappedIdx[tIdx];
    if (!s || !tNode) continue;

    const edgeMeta = staticEdges[orderIdx];
    if (
      !edgeMeta ||
      !keepDenseEdge3d(
        orderIdx,
        edgeMeta.sClean,
        edgeMeta.tClean,
        edgeMeta.edgeKey3d,
        edgeMeta.bundleIdx,
      )
    ) {
      continue;
    }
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
      anim3d.highlight = wb.edgeHighlightMixMap.get(edgeKey);
      anim3d.particle = wb.edgeParticleMixMap.get(edgeKey);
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
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && sClean === wb.hoveredNodeId;
    const isTargetHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && tClean === wb.hoveredNodeId;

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
    if (!preForceKeep) {
      const spanDist = Math.hypot(tNode.roofX - s.roofX, tNode.roofY - s.roofY);
      const archMargin = Math.max(128, spanDist * 0.42);
      if (
        !isEdgeSpanRoughlyVisible(s.roofX, s.roofY, tNode.roofX, tNode.roofY, canvasRect3d, archMargin)
      ) {
        if (prevHighlight !== undefined && prevHighlight > 0.3) {
          const decayed = prevHighlight * 0.78;
          anim3d.highlight = decayed;
          wb.edgeHighlightMixMap.set(edgeKey, decayed);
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
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "3d",
      isDimmedOtherDoc: isEdgeOutsideActiveFile,
      hasSelection:
        hasSelection && !scene.territorySpotlightId && !scene.hoveredEntitySpotlightName,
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
      prevHighlight,
      prevParticle,
    });
    if (prevHighlight === undefined || Math.abs(edgeProfile.smoothHighlight - prevHighlight) > 1e-4) {
      anim3d.highlight = edgeProfile.smoothHighlight;
      wb.edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    }
    if (prevParticle === undefined || Math.abs(edgeProfile.smoothParticle - prevParticle) > 1e-4) {
      anim3d.particle = edgeProfile.smoothParticle;
      wb.edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);
    }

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

    const distToCenter = Math.hypot(
      (s.roofX + tNode.roofX) * 0.5 - viewCenterCx,
      (s.roofY + tNode.roofY) * 0.5 - viewCenterCy,
    );
    const existingMemo3d = anim3d.memo;
    const hasSolvedRoute = Boolean(existingMemo3d && existingMemo3d.signature !== "");
    candidates3d.push({
      edgeIdx: rawEdgeIdx,
      edgeMeta,
      drawRank: edgeProfile.drawRank,
      isEdgeHighlighted,
      hasSolvedRoute,
      distToCenter,
      ctrlCacheKey3D,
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
      edgeKey,
      edgeProfile,
      bundleIdx,
      bundleMix,
    });
  }

  // Solve 3D arch targets in priority order: highlighted edges first, unsolved edges next, then closest to viewport center
  candidates3d.sort(
    (a, b) =>
      (b.isEdgeHighlighted ? 1 : 0) - (a.isEdgeHighlighted ? 1 : 0) ||
      (a.hasSolvedRoute ? 1 : 0) - (b.hasSolvedRoute ? 1 : 0) ||
      a.distToCenter - b.distToCenter ||
      a.edgeIdx - b.edgeIdx,
  );

  const routeBudgetMs = getEffectiveRouteBudgetMs();
  const routeStartMs = performance.now();
  let solvedUnsettledCount = 0;
  let isBudgetExceeded = false;
  const preparedEdges3d: PreparedEdge3D[] = [];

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
    if (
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
        solvedUnsettledCount > 0 &&
        (isBudgetExceeded ||
          (isBudgetExceeded = performance.now() - routeStartMs >= routeBudgetMs));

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

    const roofSpline = project3DElevatedArchSpline(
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
        projectPoint: (wx, wy, wz) => isoProject(wx, wy, wz),
      },
      smoothedArch3D,
      bundleBlend,
    );
    item.roofSpline = roofSpline;

    if (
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
    preparedEdges3d.push(item);
  }

  // Sort 3D elevated arch edges so highlighted incident arches draw above dimmed background arches
  preparedEdges3d.sort((a, b) => a.drawRank - b.drawRank || a.edgeIdx - b.edgeIdx);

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
  return { bundleBadges, canvasRect3d, preparedEdges3d, sceneSculptureObstacles3D };
}

export type SandboxEdgeRoutes3D = ReturnType<typeof routeSandboxEdges3D>;

/** Draws the prepared edges as elevated 3D arches. */
export function drawSandboxEdges3D(
  _snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  scene: SandboxScene3D,
  edgeRoutes: SandboxEdgeRoutes3D,
) {
  const { preparedEdges3d } = edgeRoutes;
  const showBundleBadges = resolveEdgeLodTier(wb.zoom) !== "minimal";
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
  for (let i = 0; i < preparedEdges3d.length; i++) {
    const item = preparedEdges3d[i]!;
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
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted);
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
    reusableGlEdges3d.length = 0;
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
    // Compute visible 3D depth span once for smooth front-to-back edge depth cueing (zero allocations)
    let minEdgeDepth = Number.POSITIVE_INFINITY;
    let maxEdgeDepth = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < preparedEdges3d.length; i++) {
      const item = preparedEdges3d[i]!;
      const md = 0.5 * (item.s.depth + item.tNode.depth);
      if (md < minEdgeDepth) minEdgeDepth = md;
      if (md > maxEdgeDepth) maxEdgeDepth = md;
    }
    const edgeDepthSpan = Math.max(120, maxEdgeDepth - minEdgeDepth);
    for (let i = 0; i < preparedEdges3d.length; i++) {
      const item = preparedEdges3d[i]!;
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
        causalWaveActive && !isEdgeOutsideActiveFile
          ? sampleCausalWaveEdgeEnergy(s.cleanId, tNode.cleanId, waveNowSec)
          : 0;
      const smoothHighlight = Math.min(1.0, baseSmoothHighlight + edgeWave * 0.78);
      const smoothParticle = Math.min(1.0, baseSmoothParticle + edgeWave * 0.85);
      const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted || edgeWave > 0.12);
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
      const edgeColors = applyRestingEdgeColorRestraint(rawEdgeColors, {
        smoothHighlight,
        neutralWireHex,
        isDimmed: isEdgeOutsideActiveFile,
        isNeg,
        isWhatIf,
        sourceStatus: s.effectiveStatus,
        targetStatus: tNode.effectiveStatus,
      });

      // Smooth 3D depth cueing: distant resting arches recede gently behind foreground wires
      const midDepth = 0.5 * (s.depth + tNode.depth);
      const depthNorm = Math.max(0, Math.min(1, (midDepth - minEdgeDepth) / edgeDepthSpan));
      const depthAlphaScale =
        isEdgeHighlighted || smoothHighlight > 0.42
          ? 1.0
          : 1.0 - depthNorm * 0.16 * (1.0 - Math.min(1, smoothHighlight * 2.2));
      const depthFadeProfile =
        depthAlphaScale >= 0.995
          ? fadeProfile
          : {
              ...fadeProfile,
              startAlpha: fadeProfile.startAlpha * depthAlphaScale,
              midAlpha: fadeProfile.midAlpha * depthAlphaScale,
              endAlpha: fadeProfile.endAlpha * depthAlphaScale,
            };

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
      const coreWidth =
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

      const allowParticles =
        edgeLodTier !== "minimal" &&
        smoothParticle > 0.04 &&
        (edgeLodTier === "full" || isEdgeHighlighted || edgeWave > 0.1);
      const hasHighlightExtras =
        edgeLodTier !== "minimal" && smoothHighlight > 0.42 && edgeTemporalPresence > 0.1;

      reusableGlEdges3d.push({
        sx: startX,
        sy: startY,
        c1x: roofSpline.c1x,
        c1y: roofSpline.c1y,
        c2x: roofSpline.c2x,
        c2y: roofSpline.c2y,
        tx: endX,
        ty: endY,
        colors: edgeColors,
        fadeProfile: depthFadeProfile,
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
        dashPeriod: wireDash.period,
        dashDuty: wireDash.duty,
        dashPhase: wireDash.phase,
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
      });
    }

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
        edges: reusableGlEdges3d,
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
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted);

    const neutralWireHex = lerpHexColor(
      frame.theme.tokens["ink.muted"],
      RESTING_NEUTRAL_EDGE_HEX,
      0.78,
    );
    const rawEdgeColors = resolveEdgeEndpointColors({
      mainlineAccentHex: frame.blend("accent.primary"),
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
    const edgeColors = applyRestingEdgeColorRestraint(rawEdgeColors, {
      smoothHighlight,
      neutralWireHex,
      isDimmed: isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      sourceStatus: s.effectiveStatus,
      targetStatus: tNode.effectiveStatus,
    });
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
