// 2D edge routing (ports, fan-out, obstacle-aware splines) and edge drawing.
import { wb } from "../../core/state.ts";
import type { EdgeCurveLayout, RuntimeSnapshot } from "../../core/types.ts";
import type { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import { portFanSortCoord, resolveAdaptive2DEdgePorts } from "../../layout/layoutGeometry.ts";
import type { AdaptiveEdgePortPair2D } from "../../layout/layoutTypes.ts";
import type { CardObstacleBox2D } from "../canvasTypes.ts";
import { drawRoundedRect, evalCubicBezier, lerpHexColor } from "../drawPrimitives.ts";
import { drawEdgeBundleBadgesCpu, enqueueEdgeBundleBadgesGl } from "../edgeBundleBadges.ts";
import {
  addEdgeBundleEnds,
  applyEdgeBundlePortReach2D,
  beginEdgeBundleFrame,
  collectEdgeBundleBadges,
  computeEdgeBundleControls,
  createEdgeBundleControls,
  createEdgeBundleFrame,
  createEdgeBundleTrunk,
  EDGE_BUNDLE_BADGE_MIX,
  type EdgeBundleBadge,
  type EdgeBundleTrunk,
  finalizeEdgeBundleTrunk,
  isEdgeBundleFocus,
  noteEdgeBundleMember,
  noteEdgeBundlePeeled,
  resetEdgeBundleTrunk,
  resolveEdgeBundleTargetMix,
  stepEdgeBundleMix,
} from "../edgeBundling.ts";
import {
  EDGE_ROUTE_WINDOW_PAD_X,
  EDGE_ROUTE_WINDOW_PAD_Y,
  getEffectiveRouteBudgetMs,
  resolveObstacleAware2DSplineMemoized,
  stepEdgeSplineOffsets2D,
} from "../edgeSplines.ts";
import {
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
  resolveEdgeEndpointColors,
  resolveEdgeRelationStyle,
  resolveEdgeWireDash,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "../edgeStyling.ts";
import { resolveEdgeLodTier } from "../lod.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { type GlEdgeInstanceInput, sharedCanvasEdgePass } from "../gl/edgePass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { sharedCanvasOverlayTexturePass } from "../gl/overlayTexturePass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "../gl/textAtlas.ts";
import { cardObstacleBounds2D, UniformSpatialGrid } from "../spatialGrid.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import {
  computeVisibleWorldRect2D,
  isBezierControlPolygonVisible,
  isEdgeSpanRoughlyVisible,
} from "../viewCulling.ts";
import type { EdgeStaticMeta } from "../sceneStatic.ts";
import type { WorkflowScene2D } from "./scene2d.ts";

const obstacleGrid2d = new UniformSpatialGrid<CardObstacleBox2D>();
const reusableLocalObstacles2d: CardObstacleBox2D[] = [];
const reusableSceneCardObstacles2D: CardObstacleBox2D[] = [];
const reusableCardObstacleByCleanId = new Map<string, CardObstacleBox2D>();
const reusableCardObstacleByMappedIdx: Array<CardObstacleBox2D | undefined> = [];
const reusableResolvedPortPairByEdgeIdx: Array<AdaptiveEdgePortPair2D | undefined> = [];
const reusableOutgoingEdgesByNodePort = new Map<
  string,
  Array<{ orderIdx: number; sortCoord: number }>
>();
const reusableIncomingEdgesByNodePort = new Map<
  string,
  Array<{ orderIdx: number; sortCoord: number }>
>();
let reusableOutFanOffsetByEdgeIdx = new Float32Array(0);
let reusableInFanOffsetByEdgeIdx = new Float32Array(0);
let lastSceneStatic2d: WorkflowScene2D["sceneStatic"] | null = null;
let lastGeometryDigest2d = 0;
const reusableNodePos2d = new Map<string, { wx: number; wy: number; wz: number }>();
const reusableGlEdges2d: GlEdgeInstanceInput[] = [];
const reusableBundleTrunks2D: EdgeBundleTrunk[] = [];
const reusableBundleFrame2D = createEdgeBundleFrame();
const reusableBundleControls2D = createEdgeBundleControls();
const reusableBundleBadges2D: EdgeBundleBadge[] = [];


/** Collects node world positions and draws plugin `under-nodes` overlays. */
export function drawUnderNodeOverlays2D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  scene: WorkflowScene2D,
  viewportW = 1280,
  viewportH = 800,
) {
  const nodePos2d = reusableNodePos2d;
  if (wb.pluginHost && wb.pluginHost.hasCanvasOverlays()) {
    const { primaryWorkflowEntries } = scene;
    nodePos2d.clear();
    for (let i = 0; i < primaryWorkflowEntries.length; i++) {
      const item = primaryWorkflowEntries[i][1];
      const cleanId = item.cleanId;
      if (!nodePos2d.has(cleanId) || item.node.branch_id === "main") {
        nodePos2d.set(cleanId, { wx: item.wx, wy: item.wy, wz: 0 });
      }
    }
    sharedCanvasOverlayTexturePass.drawUnderNodeOverlays({
      snap,
      fallbackCtx: ctx,
      mode: "2d",
      animTick,
      viewportW,
      viewportH,
      nodePositions: nodePos2d,
      projectPoint: (wx, wy) => ({ x: wx, y: wy }),
    });
  }
  return { nodePos2d };
}

export type WorkflowOverlayPass2D = ReturnType<typeof drawUnderNodeOverlays2D>;

/** Resolves edge ports, fan-out offsets, card obstacles and draw order for this frame's edges. */
export function routeWorkflowEdges2D(
  _snap: RuntimeSnapshot,
  scene: WorkflowScene2D,
  viewportW = 1280,
  viewportH = 800,
) {
  const {
    CARD_H,
    CARD_W,
    hasSelection,
    isNodeSelected,
    placedNodesByMappedIdx,
    primaryWorkflowEntries,
    sceneStatic,
    selectedCleanId,
    spotlightSet,
  } = scene;
  const { edgeSourceNodeIdx, edgeTargetNodeIdx, mappedNodes } = sceneStatic.activeModeStatic;
  const staticEdges = sceneStatic.staticEdges;
  const edgeCount = staticEdges.length;
  const viewRect2d = computeVisibleWorldRect2D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  const viewCenterWx = (viewRect2d.minX + viewRect2d.maxX) * 0.5;
  const viewCenterWy = (viewRect2d.minY + viewRect2d.maxY) * 0.5;

  // 2. Render Obstacle-Aware & Port-Fanned 2D Workflow Splines (Zero Card Body Pass-Through)
  let geometryDigest2d = 0x811c9dc5;
  const feedGeom2d = (v: number) => {
    geometryDigest2d = Math.imul(geometryDigest2d ^ v, 0x01000193);
  };
  for (let i = 0; i < wb.activeLayoutAlgo.length; i++) {
    feedGeom2d(wb.activeLayoutAlgo.charCodeAt(i));
  }
  feedGeom2d(primaryWorkflowEntries.length);
  for (let i = 0; i < primaryWorkflowEntries.length; i++) {
    const item = primaryWorkflowEntries[i][1];
    if (item.temporalPresence < 0.15) continue;
    feedGeom2d(Math.round(item.wx * 2));
    feedGeom2d(Math.round(item.wy * 2));
    feedGeom2d(item.restCardW);
    feedGeom2d(item.restCardH);
  }
  geometryDigest2d >>>= 0;

  const sceneCardObstacles2D = reusableSceneCardObstacles2D;
  const cardObstacleByCleanId = reusableCardObstacleByCleanId;
  const cardObstacleByMappedIdx = reusableCardObstacleByMappedIdx;
  const resolvedPortPairByEdgeIdx = reusableResolvedPortPairByEdgeIdx;

  if (lastSceneStatic2d !== sceneStatic || lastGeometryDigest2d !== geometryDigest2d) {
    lastSceneStatic2d = sceneStatic;
    lastGeometryDigest2d = geometryDigest2d;

    sceneCardObstacles2D.length = 0;
    cardObstacleByCleanId.clear();
    cardObstacleByMappedIdx.length = mappedNodes.length;
    for (let i = 0; i < mappedNodes.length; i++) {
      const item = placedNodesByMappedIdx[i];
      if (!item || item.temporalPresence < 0.15) {
        cardObstacleByMappedIdx[i] = undefined;
        continue;
      }
      const cleanId = item.cleanId;
      const restOffsetX = (CARD_W - item.restCardW) * 0.5;
      const restOffsetY = (CARD_H - item.restCardH) * 0.5;
      const box: CardObstacleBox2D = {
        id: cleanId,
        x: item.wx + restOffsetX,
        y: item.wy + restOffsetY,
        w: item.restCardW,
        h: item.restCardH,
      };
      sceneCardObstacles2D.push(box);
      cardObstacleByMappedIdx[i] = box;
      if (!cardObstacleByCleanId.has(cleanId) || item.node.branch_id === "main") {
        cardObstacleByCleanId.set(cleanId, box);
      }
    }
    obstacleGrid2d.rebuild(sceneCardObstacles2D, cardObstacleBounds2D);

    // Precompute edge port pairs (side ports forward, top / bottom backward) and per-port fan-out offsets
    resolvedPortPairByEdgeIdx.length = edgeCount;
    if (reusableOutFanOffsetByEdgeIdx.length < edgeCount) {
      reusableOutFanOffsetByEdgeIdx = new Float32Array(edgeCount);
      reusableInFanOffsetByEdgeIdx = new Float32Array(edgeCount);
    } else {
      reusableOutFanOffsetByEdgeIdx.fill(0, 0, edgeCount);
      reusableInFanOffsetByEdgeIdx.fill(0, 0, edgeCount);
    }
    const outgoingEdgesByNodePort = reusableOutgoingEdgesByNodePort;
    outgoingEdgesByNodePort.clear();
    const incomingEdgesByNodePort = reusableIncomingEdgesByNodePort;
    incomingEdgesByNodePort.clear();

    for (let orderIdx = 0; orderIdx < edgeCount; orderIdx++) {
      const sIdx = edgeSourceNodeIdx[orderIdx];
      const tIdx = edgeTargetNodeIdx[orderIdx];
      if (sIdx < 0 || tIdx < 0) {
        resolvedPortPairByEdgeIdx[orderIdx] = undefined;
        continue;
      }
      const s = placedNodesByMappedIdx[sIdx];
      const tNode = placedNodesByMappedIdx[tIdx];
      if (!s || !tNode) {
        resolvedPortPairByEdgeIdx[orderIdx] = undefined;
        continue;
      }
      const { sClean, tClean } = staticEdges[orderIdx];
      const sBox = cardObstacleByMappedIdx[sIdx] ?? {
        id: sClean,
        x: s.wx + (CARD_W - s.restCardW) * 0.5,
        y: s.wy + (CARD_H - s.restCardH) * 0.5,
        w: s.restCardW,
        h: s.restCardH,
      };
      const tBox = cardObstacleByMappedIdx[tIdx] ?? {
        id: tClean,
        x: tNode.wx + (CARD_W - tNode.restCardW) * 0.5,
        y: tNode.wy + (CARD_H - tNode.restCardH) * 0.5,
        w: tNode.restCardW,
        h: tNode.restCardH,
      };
      const portPair = resolveAdaptive2DEdgePorts(sBox, tBox, wb.activeLayoutAlgo);
      resolvedPortPairByEdgeIdx[orderIdx] = portPair;

      const outKey = `${sClean}::${portPair.sourceSide}`;
      let outList = outgoingEdgesByNodePort.get(outKey);
      if (!outList) {
        outList = [];
        outgoingEdgesByNodePort.set(outKey, outList);
      }
      outList.push({
        orderIdx,
        sortCoord: portFanSortCoord(portPair.sourceSide, portPair.tx, portPair.ty),
      });

      const inKey = `${tClean}::${portPair.targetSide}`;
      let inList = incomingEdgesByNodePort.get(inKey);
      if (!inList) {
        inList = [];
        incomingEdgesByNodePort.set(inKey, inList);
      }
      inList.push({
        orderIdx,
        sortCoord: portFanSortCoord(portPair.targetSide, portPair.sx, portPair.sy),
      });
    }

    for (const [, list] of outgoingEdgesByNodePort.entries()) {
      if (list.length <= 1) continue;
      list.sort((a, b) => a.sortCoord - b.sortCoord);
      for (let idx = 0; idx < list.length; idx++) {
        const rankOffset = idx - (list.length - 1) * 0.5;
        reusableOutFanOffsetByEdgeIdx[list[idx].orderIdx] = Math.max(
          -22,
          Math.min(22, rankOffset * 12),
        );
      }
    }
    for (const [, list] of incomingEdgesByNodePort.entries()) {
      if (list.length <= 1) continue;
      list.sort((a, b) => a.sortCoord - b.sortCoord);
      for (let idx = 0; idx < list.length; idx++) {
        const rankOffset = idx - (list.length - 1) * 0.5;
        reusableInFanOffsetByEdgeIdx[list[idx].orderIdx] = Math.max(
          -22,
          Math.min(22, rankOffset * 12),
        );
      }
    }

    // Bundle trunks: the centroid of each cross-document bundle's ports in its two documents
    const edgeBundles = sceneStatic.edgeBundles;
    while (reusableBundleTrunks2D.length < edgeBundles.length) {
      reusableBundleTrunks2D.push(createEdgeBundleTrunk());
    }
    for (let bundleIdx = 0; bundleIdx < edgeBundles.length; bundleIdx++) {
      const trunk = reusableBundleTrunks2D[bundleIdx]!;
      resetEdgeBundleTrunk(trunk);
      for (const orderIdx of edgeBundles[bundleIdx]!.members) {
        const portPair = resolvedPortPairByEdgeIdx[orderIdx];
        const s = placedNodesByMappedIdx[edgeSourceNodeIdx[orderIdx]];
        const tNode = placedNodesByMappedIdx[edgeTargetNodeIdx[orderIdx]];
        if (!portPair || !s || !tNode) continue;
        if (s.temporalPresence < 0.15 || tNode.temporalPresence < 0.15) continue;
        if (staticEdges[orderIdx]!.bundleSourceOnA) {
          addEdgeBundleEnds(trunk, portPair.sx, portPair.sy, 0, portPair.tx, portPair.ty, 0);
        } else {
          addEdgeBundleEnds(trunk, portPair.tx, portPair.ty, 0, portPair.sx, portPair.sy, 0);
        }
      }
      finalizeEdgeBundleTrunk(trunk);
    }
  }
  const bundleFrame = beginEdgeBundleFrame(reusableBundleFrame2D, sceneStatic.edgeBundles.length);
  const outFanOffsetByEdgeIdx = reusableOutFanOffsetByEdgeIdx;
  const inFanOffsetByEdgeIdx = reusableInFanOffsetByEdgeIdx;

  const solveCache2dEmpty = wb.edgeSplineSolveCache2D.size === 0;
  const controlCache2dEmpty = wb.edgeSplineControlCache2D.size === 0;

  const effectiveSelectedCount2d =
    wb.selectedNodeIds.size > 0 ? wb.selectedNodeIds.size : selectedCleanId ? 1 : 0;
  type PreparedEdge2D = {
    orderIdx: number;
    sIdx: number;
    tIdx: number;
    edgeMeta: EdgeStaticMeta;
    drawRank: number;
    isEdgeHighlighted: boolean;
    hasSolvedRoute: boolean;
    distToCenter: number;
    e: EdgeCurveLayout;
    s: NonNullable<typeof placedNodesByMappedIdx[number]>;
    tNode: NonNullable<typeof placedNodesByMappedIdx[number]>;
    sClean: string;
    tClean: string;
    fanEdgeId: string;
    ctrlCacheKey: string;
    sx: number;
    sy: number;
    tx: number;
    ty: number;
    c1x: number;
    c1y: number;
    c2x: number;
    c2y: number;
    touchesOtherDoc: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: EdgeWeightSalienceProfile;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
    bundleIdx: number;
    /** How far the edge sits on its bundle's trunk this frame (`edgeBundling.ts`). */
    bundleMix: number;
  };
  const candidates2d: PreparedEdge2D[] = [];

  for (let orderIdx = 0; orderIdx < edgeCount; orderIdx++) {
    const sIdx = edgeSourceNodeIdx[orderIdx];
    const tIdx = edgeTargetNodeIdx[orderIdx];
    if (sIdx < 0 || tIdx < 0) continue;
    const s = placedNodesByMappedIdx[sIdx];
    const tNode = placedNodesByMappedIdx[tIdx];
    if (!s || !tNode) continue;

    const edgeMeta = staticEdges[orderIdx];
    const {
      edge: e,
      sClean,
      tClean,
      fanEdgeId,
      edgeKey2d: edgeKey,
      ctrlCacheKey2d: ctrlCacheKey,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      edgeSalience,
      anim2d,
    } = edgeMeta;

    if (!anim2d.initialized) {
      anim2d.highlight = wb.edgeHighlightMixMap.get(edgeKey);
      anim2d.particle = wb.edgeParticleMixMap.get(edgeKey);
      anim2d.offsets = controlCache2dEmpty
        ? undefined
        : wb.edgeSplineControlCache2D.get(ctrlCacheKey);
      anim2d.memo = solveCache2dEmpty ? undefined : wb.edgeSplineSolveCache2D.get(ctrlCacheKey);
      anim2d.initialized = true;
    } else {
      if (controlCache2dEmpty) anim2d.offsets = undefined;
      if (solveCache2dEmpty) anim2d.memo = undefined;
    }

    const touchesOtherDoc = s.isOtherDoc || tNode.isOtherDoc;
    const bothOtherDoc = s.isOtherDoc && tNode.isOtherDoc;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered =
      !touchesOtherDoc && wb.hoveredNodeId !== null && sClean === wb.hoveredNodeId;
    const isTargetHovered =
      !touchesOtherDoc && wb.hoveredNodeId !== null && tClean === wb.hoveredNodeId;

    const portPair = resolvedPortPairByEdgeIdx[orderIdx];
    const sx = portPair ? portPair.sx : s.outPortX;
    const sy = portPair ? portPair.sy : s.outPortY;
    const tx = portPair ? portPair.tx : tNode.inPortX;
    const ty = portPair ? portPair.ty : tNode.inPortY;

    const prevHighlight = anim2d.highlight;
    const preForceKeep =
      isSourceSelected ||
      isTargetSelected ||
      isSourceHovered ||
      isTargetHovered ||
      (Boolean(spotlightSet) && (s.inSpotlight || tNode.inSpotlight)) ||
      (prevHighlight !== undefined && prevHighlight > 0.56);
    if (!preForceKeep) {
      const prevOffsets = anim2d.offsets;
      const isVisible = prevOffsets
        ? isBezierControlPolygonVisible(
            sx,
            sy,
            sx + prevOffsets.dC1x,
            sy + prevOffsets.dC1y,
            tx + prevOffsets.dC2x,
            ty + prevOffsets.dC2y,
            tx,
            ty,
            viewRect2d,
            32,
          )
        : isEdgeSpanRoughlyVisible(sx, sy, tx, ty, viewRect2d, 160);
      if (!isVisible) {
        if (prevHighlight !== undefined && prevHighlight > 0.3) {
          const decayed = prevHighlight * 0.78;
          anim2d.highlight = decayed;
          wb.edgeHighlightMixMap.set(edgeKey, decayed);
        }
        anim2d.bundleMix = undefined;
        continue;
      }
    }

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const prevParticle = anim2d.particle;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "2d",
      isDimmedOtherDoc: touchesOtherDoc,
      bothOtherDoc,
      hasSelection: hasSelection && !scene.territorySpotlightId,
      selectedCount: effectiveSelectedCount2d,
      isSourceSelected,
      isTargetSelected,
      isSourceHovered,
      isTargetHovered,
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
      anim2d.highlight = edgeProfile.smoothHighlight;
      wb.edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    }
    if (prevParticle === undefined || Math.abs(edgeProfile.smoothParticle - prevParticle) > 1e-4) {
      anim2d.particle = edgeProfile.smoothParticle;
      wb.edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);
    }

    const bundleIdx = edgeMeta.bundleIdx;
    let bundleMix = 0;
    if (bundleIdx >= 0) {
      bundleMix = stepEdgeBundleMix(
        anim2d.bundleMix,
        resolveEdgeBundleTargetMix(
          reusableBundleTrunks2D[bundleIdx]?.strength ?? 0,
          isEdgeBundleFocus(edgeProfile, Boolean(spotlightSet)),
          wb.activeEdgeIntensity,
        ),
      );
      anim2d.bundleMix = bundleMix;
      if (bundleMix <= EDGE_BUNDLE_BADGE_MIX) noteEdgeBundlePeeled(bundleFrame, bundleIdx);
    }

    const isEdgeHighlighted =
      edgeProfile.isDirectSelected ||
      edgeProfile.isDirectHovered ||
      (Boolean(spotlightSet) && edgeProfile.anyInSpotlight) ||
      edgeProfile.smoothHighlight > 0.56;

    const distToCenter = Math.hypot((sx + tx) * 0.5 - viewCenterWx, (sy + ty) * 0.5 - viewCenterWy);
    const existingMemo = anim2d.memo;
    const hasSolvedRoute = Boolean(existingMemo && existingMemo.signature !== "");
    candidates2d.push({
      orderIdx,
      sIdx,
      tIdx,
      edgeMeta,
      drawRank: edgeProfile.drawRank,
      isEdgeHighlighted,
      hasSolvedRoute,
      distToCenter,
      e,
      s,
      tNode,
      sClean,
      tClean,
      fanEdgeId,
      ctrlCacheKey,
      sx,
      sy,
      tx,
      ty,
      c1x: sx,
      c1y: sy,
      c2x: tx,
      c2y: ty,
      touchesOtherDoc,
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

  // Solve splines in priority order: highlighted edges first, unsolved edges next, then closest to viewport center
  candidates2d.sort(
    (a, b) =>
      (b.isEdgeHighlighted ? 1 : 0) - (a.isEdgeHighlighted ? 1 : 0) ||
      (a.hasSolvedRoute ? 1 : 0) - (b.hasSolvedRoute ? 1 : 0) ||
      a.distToCenter - b.distToCenter ||
      a.orderIdx - b.orderIdx,
  );

  const routeBudgetMs = getEffectiveRouteBudgetMs();
  const routeStartMs = performance.now();
  let solvedUnsettledCount = 0;
  let isBudgetExceeded = false;
  const preparedEdges2d: PreparedEdge2D[] = [];

  for (const item of candidates2d) {
    const {
      orderIdx,
      sIdx,
      tIdx,
      edgeMeta,
      sClean,
      tClean,
      ctrlCacheKey,
      sx,
      sy,
      tx,
      ty,
      isEdgeHighlighted,
    } = item;
    const { anim2d } = edgeMeta;
    const portPair = resolvedPortPairByEdgeIdx[orderIdx];
    const prevOffsets = anim2d.offsets;
    const prevMemo = anim2d.memo;
    if (prevMemo?.workerAlgo && (wb.customNodePosMap.size > 0 || wb.customTerritoryOffsetMap.size > 0)) {
      prevMemo.workerAlgo = undefined;
      prevMemo.workerOffsets = undefined;
    }

    if (prevMemo?.settled && prevMemo.geometryDigest === geometryDigest2d) {
      item.c1x = prevMemo.ctrl.c1x;
      item.c1y = prevMemo.ctrl.c1y;
      item.c2x = prevMemo.ctrl.c2x;
      item.c2y = prevMemo.ctrl.c2y;
    } else if (
      prevMemo?.settled &&
      prevMemo.workerAlgo === wb.activeLayoutAlgo &&
      prevMemo.workerOffsets !== undefined
    ) {
      // P3 (`T3.3`): Route target was pre-solved in the Worker for `wb.activeLayoutAlgo`;
      // the frame loop only reads the cached relative control offsets and steps spring damping.
      const targetCtrl = {
        c1x: sx + prevMemo.workerOffsets.dC1x,
        c1y: sy + prevMemo.workerOffsets.dC1y,
        c2x: tx + prevMemo.workerOffsets.dC2x,
        c2y: ty + prevMemo.workerOffsets.dC2y,
      };
      const smoothedCtrl = stepEdgeSplineOffsets2D(
        prevOffsets,
        { sx, sy, tx, ty },
        targetCtrl,
        wb.lastFrameDt,
      );
      if (
        !prevOffsets ||
        Math.abs(prevOffsets.dC1x - smoothedCtrl.dC1x) > 1e-3 ||
        Math.abs(prevOffsets.dC1y - smoothedCtrl.dC1y) > 1e-3 ||
        Math.abs(prevOffsets.dC2x - smoothedCtrl.dC2x) > 1e-3 ||
        Math.abs(prevOffsets.dC2y - smoothedCtrl.dC2y) > 1e-3
      ) {
        const nextOffsets = {
          dC1x: smoothedCtrl.dC1x,
          dC1y: smoothedCtrl.dC1y,
          dC2x: smoothedCtrl.dC2x,
          dC2y: smoothedCtrl.dC2y,
        };
        anim2d.offsets = nextOffsets;
        wb.edgeSplineControlCache2D.set(ctrlCacheKey, nextOffsets);
      } else {
        prevMemo.ctrl = targetCtrl;
        prevMemo.geometryDigest = geometryDigest2d;
      }
      item.c1x = smoothedCtrl.c1x;
      item.c1y = smoothedCtrl.c1y;
      item.c2x = smoothedCtrl.c2x;
      item.c2y = smoothedCtrl.c2y;
    } else {
      const budgetExceeded =
        !isEdgeHighlighted &&
        solvedUnsettledCount > 0 &&
        (isBudgetExceeded ||
          (isBudgetExceeded = performance.now() - routeStartMs >= routeBudgetMs));

      const canReuseInFlightMemo =
        prevMemo !== undefined &&
        prevMemo.geometryDigest === geometryDigest2d &&
        (budgetExceeded ||
          (prevMemo.signature !== "" &&
            prevOffsets !== undefined &&
            (Math.abs(prevOffsets.dC1x - (prevMemo.ctrl.c1x - sx)) > 0.1 ||
              Math.abs(prevOffsets.dC1y - (prevMemo.ctrl.c1y - sy)) > 0.1 ||
              Math.abs(prevOffsets.dC2x - (prevMemo.ctrl.c2x - tx)) > 0.1 ||
              Math.abs(prevOffsets.dC2y - (prevMemo.ctrl.c2y - ty)) > 0.1)));

      let solveMemo = prevMemo;
      if (!canReuseInFlightMemo || !solveMemo) {
        let localObstacles: ReadonlyArray<CardObstacleBox2D> = reusableLocalObstacles2d;
        if (budgetExceeded) {
          reusableLocalObstacles2d.length = 0;
        } else {
          const hullMinX =
            Math.min(
              sx,
              tx,
              prevOffsets ? Math.min(sx + prevOffsets.dC1x, tx + prevOffsets.dC2x) : sx,
              prevMemo ? Math.min(prevMemo.ctrl.c1x, prevMemo.ctrl.c2x) : sx,
            ) - EDGE_ROUTE_WINDOW_PAD_X;
          const hullMaxX =
            Math.max(
              sx,
              tx,
              prevOffsets ? Math.max(sx + prevOffsets.dC1x, tx + prevOffsets.dC2x) : tx,
              prevMemo ? Math.max(prevMemo.ctrl.c1x, prevMemo.ctrl.c2x) : tx,
            ) + EDGE_ROUTE_WINDOW_PAD_X;
          const hullMinY =
            Math.min(
              sy,
              ty,
              prevOffsets ? Math.min(sy + prevOffsets.dC1y, ty + prevOffsets.dC2y) : sy,
              prevMemo ? Math.min(prevMemo.ctrl.c1y, prevMemo.ctrl.c2y) : sy,
            ) - EDGE_ROUTE_WINDOW_PAD_Y;
          const hullMaxY =
            Math.max(
              sy,
              ty,
              prevOffsets ? Math.max(sy + prevOffsets.dC1y, ty + prevOffsets.dC2y) : ty,
              prevMemo ? Math.max(prevMemo.ctrl.c1y, prevMemo.ctrl.c2y) : ty,
            ) + EDGE_ROUTE_WINDOW_PAD_Y;

          const extraDeflectY = Math.max(
            0,
            prevOffsets
              ? Math.max(Math.abs(prevOffsets.dC1y), Math.abs(prevOffsets.dC2y))
              : 0,
            prevMemo
              ? Math.max(Math.abs(prevMemo.ctrl.c1y - sy), Math.abs(prevMemo.ctrl.c2y - ty))
              : 0,
          );
          localObstacles = obstacleGrid2d.queryCorridor(
            sx,
            sy,
            tx,
            ty,
            hullMinX,
            hullMinY,
            hullMaxX,
            hullMaxY,
            EDGE_ROUTE_WINDOW_PAD_X + 64,
            EDGE_ROUTE_WINDOW_PAD_Y + extraDeflectY + 64,
            reusableLocalObstacles2d,
          );
        }

        solveMemo = resolveObstacleAware2DSplineMemoized(
          prevMemo,
          {
            sourceId: sClean,
            targetId: tClean,
            sx,
            sy,
            tx,
            ty,
            algo: wb.activeLayoutAlgo,
            sourceSide: portPair?.sourceSide ?? "right",
            targetSide: portPair?.targetSide ?? "left",
            obstacles: localObstacles,
            sourceBox: cardObstacleByMappedIdx[sIdx] ?? cardObstacleByCleanId.get(sClean),
            targetBox: cardObstacleByMappedIdx[tIdx] ?? cardObstacleByCleanId.get(tClean),
            outFanOffsetY: outFanOffsetByEdgeIdx[orderIdx] ?? 0,
            inFanOffsetY: inFanOffsetByEdgeIdx[orderIdx] ?? 0,
            prevOffsets,
            portBlend: portPair,
          },
          budgetExceeded,
        );
        if (!budgetExceeded && (!prevMemo?.settled || solveMemo !== prevMemo)) {
          solvedUnsettledCount += 1;
        }
        solveMemo.geometryDigest = geometryDigest2d;
        if (solveMemo !== prevMemo) {
          anim2d.memo = solveMemo;
          wb.edgeSplineSolveCache2D.set(ctrlCacheKey, solveMemo);
        }
      }

      const smoothedCtrl = stepEdgeSplineOffsets2D(
        prevOffsets,
        { sx, sy, tx, ty },
        solveMemo.ctrl,
        wb.lastFrameDt,
      );
      if (
        !prevOffsets ||
        Math.abs(prevOffsets.dC1x - smoothedCtrl.dC1x) > 1e-3 ||
        Math.abs(prevOffsets.dC1y - smoothedCtrl.dC1y) > 1e-3 ||
        Math.abs(prevOffsets.dC2x - smoothedCtrl.dC2x) > 1e-3 ||
        Math.abs(prevOffsets.dC2y - smoothedCtrl.dC2y) > 1e-3
      ) {
        const nextOffsets = {
          dC1x: smoothedCtrl.dC1x,
          dC1y: smoothedCtrl.dC1y,
          dC2x: smoothedCtrl.dC2x,
          dC2y: smoothedCtrl.dC2y,
        };
        anim2d.offsets = nextOffsets;
        wb.edgeSplineControlCache2D.set(ctrlCacheKey, nextOffsets);
      }
      item.c1x = smoothedCtrl.c1x;
      item.c1y = smoothedCtrl.c1y;
      item.c2x = smoothedCtrl.c2x;
      item.c2y = smoothedCtrl.c2y;
    }

    // Bend a resting cross-document edge onto its bundle's trunk; the route caches keep its own route
    const bundleTrunk = item.bundleMix > 1e-3 ? reusableBundleTrunks2D[item.bundleIdx] : undefined;
    if (bundleTrunk) {
      const bundled = applyEdgeBundlePortReach2D(
        computeEdgeBundleControls(bundleTrunk, edgeMeta.bundleSourceOnA, sx, sy, tx, ty, reusableBundleControls2D),
        sx,
        sy,
        portPair?.sourceNormal,
        tx,
        ty,
        portPair?.targetNormal,
      );
      const mix = item.bundleMix;
      item.c1x += (bundled.c1x - item.c1x) * mix;
      item.c1y += (bundled.c1y - item.c1y) * mix;
      item.c2x += (bundled.c2x - item.c2x) * mix;
      item.c2y += (bundled.c2y - item.c2y) * mix;
    }

    if (
      !isEdgeHighlighted &&
      !isBezierControlPolygonVisible(
        sx,
        sy,
        item.c1x,
        item.c1y,
        item.c2x,
        item.c2y,
        tx,
        ty,
        viewRect2d,
        24,
      )
    ) {
      continue;
    }
    preparedEdges2d.push(item);
  }

  // Sort edges so highlighted incident edges draw cleanly above dimmed background crossings
  preparedEdges2d.sort((a, b) => a.drawRank - b.drawRank || a.orderIdx - b.orderIdx);

  for (const item of preparedEdges2d) {
    if (item.bundleIdx < 0 || item.bundleMix <= EDGE_BUNDLE_BADGE_MIX) continue;
    const mid = evalCubicBezier(item.sx, item.sy, item.c1x, item.c1y, item.c2x, item.c2y, item.tx, item.ty, 0.5);
    noteEdgeBundleMember(
      bundleFrame,
      item.bundleIdx,
      mid.x,
      mid.y,
      item.edgeProfile.fadeProfile.midAlpha,
      item.touchesOtherDoc,
    );
  }
  const bundleBadges = collectEdgeBundleBadges(bundleFrame, reusableBundleTrunks2D, reusableBundleBadges2D);

  return {
    bundleBadges,
    inFanOffsetByEdgeIdx,
    outFanOffsetByEdgeIdx,
    preparedEdges2d,
    resolvedPortPairByEdgeIdx,
    sceneCardObstacles2D,
    viewRect2d,
  };
}

export type WorkflowEdgeRoutes2D = ReturnType<typeof routeWorkflowEdges2D>;

/** Draws the prepared edges (splines, endpoint fades, highlight particles). */
export function drawWorkflowEdges2D(
  _snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  edgeRoutes: WorkflowEdgeRoutes2D,
) {
  const { preparedEdges2d } = edgeRoutes;
  const glRuntime = getActiveCanvasGlRuntime();
  const gl = glRuntime?.getGlContext() ?? null;
  if (gl) {
    reusableGlEdges2d.length = 0;
    const { edgeStyle } = frame;
    const mainlineAccentHex = frame.blend("accent.primary");
    for (let i = 0; i < preparedEdges2d.length; i++) {
      const item = preparedEdges2d[i]!;
      const {
        e,
        s,
        tNode,
        sx,
        sy,
        tx,
        ty,
        c1x,
        c1y,
        c2x,
        c2y,
        touchesOtherDoc,
        isNeg,
        isWhatIf,
        wiEdgeToken,
        isCrossDoc,
        edgeSalience,
        edgeProfile,
        isEdgeHighlighted,
      } = item;
      const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;
      const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted);
      const edgeColors = resolveEdgeEndpointColors({
        mainlineAccentHex,
        isDimmed: touchesOtherDoc,
        isNeg,
        isWhatIf,
        branchId: e.branch_id,
        sourceAccentHex: s.smoothAccent,
        targetAccentHex: tNode.smoothAccent,
        sourceStatus: s.node.status,
        targetStatus: tNode.node.status,
        relation: e.relation,
      });

      const hasRibbon =
        edgeLodTier === "full" &&
        edgeStyle.ribbonWidth > 0.05 &&
        !isNeg &&
        !wiEdgeToken &&
        edgeTemporalPresence > 0.05;
      const hasAura =
        edgeLodTier === "full" && smoothHighlight > 0.18 && edgeTemporalPresence > 0.08;
      const coreWidth =
        (1.15 +
          edgeSalience.widthBoost2d +
          smoothHighlight * 1.15 +
          (isCrossDoc ? 0.25 : 0) +
          (isWhatIf ? 0.2 : 0)) *
        edgeStyle.coreWidth *
        edgeProfile.widthScale;

      const relationStyle = resolveEdgeRelationStyle(e.relation);
      const wireDash = resolveEdgeWireDash({
        isNeg,
        whatIfDash: wiEdgeToken ? wiEdgeToken.edgeDashPattern : null,
        relation: e.relation,
        animTick,
        animateNegative: false,
      });

      const allowParticles =
        edgeLodTier !== "minimal" && (edgeLodTier === "full" || isEdgeHighlighted);
      reusableGlEdges2d.push({
        sx,
        sy,
        c1x,
        c1y,
        c2x,
        c2y,
        tx,
        ty,
        colors: edgeColors,
        fadeProfile,
        coreWidth,
        coreAlphaScale: edgeLodTier === "minimal" ? 0.82 : 1.0,
        auraWidth: hasAura
          ? (2.8 +
              edgeSalience.widthBoost2d * 1.5 +
              smoothHighlight * 2.5 +
              (isCrossDoc ? 0.5 : 0)) *
            edgeProfile.widthScale
          : 0,
        auraAlpha: hasAura ? 0.14 + smoothHighlight * 0.14 : 0,
        ribbonWidth: hasRibbon
          ? (edgeStyle.ribbonWidth + edgeSalience.widthBoost2d * 2) * edgeProfile.widthScale
          : 0,
        ribbonAlpha: hasRibbon ? edgeStyle.ribbonAlpha * (1 + smoothHighlight * 0.6) : 0,
        dashPeriod: wireDash.period,
        dashDuty: wireDash.duty,
        dashPhase: wireDash.phase,
        smoothHighlight,
        smoothParticle,
        edgeTemporalPresence,
        allowParticles,
        particleStyle: edgeStyle.particle,
        particleTintHex: wiEdgeToken ? wiEdgeToken.textHex : undefined,
        phaseOffset: 0,
        showChevron:
          relationStyle.terminal === "none" &&
          ((edgeLodTier !== "minimal" && smoothHighlight > 0.25 && edgeTemporalPresence > 0.1) ||
            (relationStyle.restingChevron && edgeLodTier === "full" && edgeTemporalPresence > 0.1)),
        chevronLen: 4.0 + smoothHighlight * 1.6,
        chevronStrokeWidth: 1.15 + smoothHighlight * 0.45,
        relationMark: edgeLodTier !== "minimal" ? relationStyle.terminal : "none",
        relationMarkSize: 3.4 + smoothHighlight * 1.3,
        showForkOriginRing: Boolean(
          edgeLodTier !== "minimal" &&
            wiEdgeToken &&
            s.node.branch_id === "main" &&
            edgeTemporalPresence > 0.15,
        ),
        forkRingRadius: 6.2,
        show3dTerminals: false,
        terminalRadius: 0,
      });

      if (
        edgeLodTier !== "minimal" &&
        smoothHighlight > 0.52 &&
        edgeTemporalPresence > 0.15
      ) {
        const mid = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.5);
        const relLabel = isNeg
          ? `! ${e.relation}`
          : wiEdgeToken
            ? `⑂ ${e.relation}`
            : e.relation;
        const midWeight =
          fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
        const pillAlpha =
          Math.min(1.0, (smoothHighlight - 0.52) * 2.1) * edgeTemporalPresence * midWeight;
        const relFont = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
        ctx.font = relFont;
        const tw = ctx.measureText(relLabel).width + 10;
        const dprForRel = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const bucket = resolveTextZoomBucket(wb.zoom, dprForRel);
        sharedCanvasCardPass2D.enqueueBox({
          wx: mid.x - tw * 0.5,
          wy: mid.y - 7.5,
          ww: tw,
          wh: 15,
          radius: 4,
          fillColor: "#0D0D12",
          borderColor: edgeColors.midHex,
          borderWidth: 1,
          alpha: pillAlpha,
        });
        const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
          text: relLabel,
          font: relFont,
          fontSizePx: 9.5,
          maxWidth: Math.max(24, tw),
          maxLines: 1,
          bucket,
        });
        sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
          x: mid.x - tw * 0.5 + 5 - 1,
          y: mid.y + 3 - 9.5,
          w: lookup.logicalW,
          h: lookup.logicalH,
          lookup,
          primaryColor: isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#E4E4E7",
          primaryAlpha: pillAlpha,
        });
      }
    }

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    if (resolveEdgeLodTier(wb.zoom) !== "minimal") {
      enqueueEdgeBundleBadgesGl(gl, ctx, edgeRoutes.bundleBadges, resolveTextZoomBucket(wb.zoom, dpr));
    }
    const pxW = glRuntime!.mainCanvas.width || 1280;
    const pxH = glRuntime!.mainCanvas.height || 800;
    if (
      sharedCanvasEdgePass.renderEdges(gl, {
        mode: "2d",
        pixelWidth: pxW,
        pixelHeight: pxH,
        dpr,
        panX: wb.panX,
        panY: wb.panY,
        zoom: wb.zoom,
        animTick,
        edges: reusableGlEdges2d,
      })
    ) {
      if (sharedCanvasCardPass2D.getQueuedCount() > 0 || sharedCanvasGlyphPass.getQueuedCount() > 0) {
        sharedCanvasCardPass2D.flush(gl, {
          viewportW: pxW / dpr,
          viewportH: pxH / dpr,
          dpr,
          panX: wb.panX,
          panY: wb.panY,
          zoom: wb.zoom,
        });
        sharedCanvasGlyphPass.flush(gl, {
          pixelWidth: pxW,
          pixelHeight: pxH,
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

  for (const item of preparedEdges2d) {
    const {
      e,
      s,
      tNode,
      sx,
      sy,
      tx,
      ty,
      c1x,
      c1y,
      c2x,
      c2y,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeProfile,
      isEdgeHighlighted,
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;
    const { edgeStyle } = frame;
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted);

    const edgeColors = resolveEdgeEndpointColors({
      mainlineAccentHex: frame.blend("accent.primary"),
      isDimmed: touchesOtherDoc,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
      sourceStatus: s.node.status,
      targetStatus: tNode.node.status,
      relation: e.relation,
    });
    const wireColor = edgeColors.midHex;


    ctx.save();
    ctx.globalAlpha = 1.0;

    // Pass 0: the edge style's translucent band under positive mainline wires (`ribbon`)
    if (
      edgeLodTier === "full" &&
      edgeStyle.ribbonWidth > 0.05 &&
      !isNeg &&
      !wiEdgeToken &&
      edgeTemporalPresence > 0.05
    ) {
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        edgeColors,
        fadeProfile,
        edgeStyle.ribbonAlpha * (1 + smoothHighlight * 0.6),
      );
      ctx.lineWidth = (edgeStyle.ribbonWidth + edgeSalience.widthBoost2d * 2) * edgeProfile.widthScale;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
      ctx.stroke();
    }

    // Pass 1: Soft Optical Bloom Halo when edge is highlighted (selected, spotlighted, or hovered)
    if (edgeLodTier === "full" && smoothHighlight > 0.18 && edgeTemporalPresence > 0.08) {
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        edgeColors,
        fadeProfile,
        0.14 + smoothHighlight * 0.14,
      );
      ctx.lineWidth =
        (2.8 +
          edgeSalience.widthBoost2d * 1.5 +
          smoothHighlight * 2.5 +
          (isCrossDoc ? 0.5 : 0)) *
        edgeProfile.widthScale;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
      ctx.stroke();
    }

    // Pass 2: Crisp Luminous Core Wire
    ctx.strokeStyle =
      edgeLodTier === "minimal"
        ? hexToRgba(wireColor, fadeProfile.midAlpha * 0.82)
        : edgeLodTier === "reduced" && !isEdgeHighlighted
          ? hexToRgba(wireColor, fadeProfile.midAlpha)
          : createEdgeGradientOrColor(
              ctx,
              sx,
              sy,
              tx,
              ty,
              edgeColors,
              fadeProfile,
              1.0,
            );
    ctx.lineWidth =
      (1.15 +
        edgeSalience.widthBoost2d +
        smoothHighlight * 1.15 +
        (isCrossDoc ? 0.25 : 0) +
        (isWhatIf ? 0.2 : 0)) *
      edgeStyle.coreWidth *
      edgeProfile.widthScale;
    const relationStyle = resolveEdgeRelationStyle(e.relation);
    const wireDash = resolveEdgeWireDash({
      isNeg,
      whatIfDash: wiEdgeToken ? wiEdgeToken.edgeDashPattern : null,
      relation: e.relation,
      animTick,
      animateNegative: false,
    });
    ctx.setLineDash(edgeWireDashSegments(wireDash));
    ctx.lineDashOffset = -wireDash.phase;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    if (edgeLodTier === "minimal") {
      ctx.restore();
      continue;
    }
    const allowParticles = edgeLodTier === "full" || isEdgeHighlighted;

    // Direction chevron (highlighted edges, and resting causal edges) and the negative relation mark
    const markCurve = { sx, sy, c1x, c1y, c2x, c2y, tx, ty };
    const isChevronHighlight = smoothHighlight > 0.25 && edgeTemporalPresence > 0.1;
    if (
      relationStyle.terminal === "none" &&
      (isChevronHighlight ||
        (relationStyle.restingChevron && edgeLodTier === "full" && edgeTemporalPresence > 0.1))
    ) {
      drawEdgeRelationMarkCpu(ctx, "chevron", markCurve, EDGE_CHEVRON_T, 4.0 + smoothHighlight * 1.6,
        1.15 + smoothHighlight * 0.45, edgeColors.endHex, sampleEdgeFadeAlphaAtT(fadeProfile, EDGE_CHEVRON_T));
    }
    if (relationStyle.terminal !== "none") {
      drawEdgeRelationMarkCpu(ctx, relationStyle.terminal, markCurve, EDGE_RELATION_MARK_T,
        3.4 + smoothHighlight * 1.3, 1.15 + smoothHighlight * 0.45, edgeColors.endHex,
        Math.min(0.95, sampleEdgeFadeAlphaAtT(fadeProfile, EDGE_RELATION_MARK_T) * 1.4));
    }

    // Fork Origin Ring (`◎`) when a counterfactual edge diverges from a mainline pivot card
    if (wiEdgeToken && s.node.branch_id === "main" && edgeTemporalPresence > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, fadeProfile.startAlpha * 1.25);
      ctx.strokeStyle = edgeColors.startHex;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(sx, sy, 6.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const packetAlpha =
      allowParticles && edgeStyle.particle === "packet"
        ? packetStreamAlpha(smoothParticle, smoothHighlight, edgeTemporalPresence)
        : 0;
    if (packetAlpha > 0.03 && edgeTemporalPresence > 0.05) {
      // `packet`: square data packets marching along highlighted wires
      ctx.save();
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        wiEdgeToken ? wiEdgeToken.textHex : packetEdgeColors(edgeColors),
        fadeProfile,
        packetAlpha,
      );
      ctx.lineWidth = 2.6 + smoothHighlight * 1.2;
      ctx.lineCap = "butt";
      ctx.setLineDash([3.2, 9]);
      ctx.lineDashOffset = -(animTick * 34);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
      ctx.stroke();
      ctx.restore();
    }

    if (
      allowParticles &&
      edgeStyle.particle === "comet" &&
      smoothParticle > 0.03 &&
      edgeTemporalPresence > 0.05
    ) {
      const tPulse = edgeParticlePhaseAt(animTick);
      const pWeight = sampleEdgeParticleWeightAtT(fadeProfile, tPulse);
      const particleAlpha =
        Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence * pWeight;
      if (particleAlpha > 0.02) {
        const p = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, tPulse);
        const pulseTint = wiEdgeToken
          ? wiEdgeToken.textHex
          : lerpHexColor(
              lerpHexColor(edgeColors.startHex, edgeColors.endHex, tPulse),
              "#F8FAFC",
              0.45,
            );
        ctx.save();
        ctx.globalAlpha = particleAlpha;
        ctx.fillStyle = pulseTint;
        ctx.beginPath();
        ctx.arc(
          p.x,
          p.y,
          (2.0 + smoothHighlight * 1.15) * (0.65 + 0.35 * pWeight),
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }
    }

    if (smoothHighlight > 0.52 && edgeTemporalPresence > 0.15) {
      const mid = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.5);
      const relLabel = isNeg
        ? `! ${e.relation}`
        : wiEdgeToken
          ? `⑂ ${e.relation}`
          : e.relation;
      const midWeight =
        fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
      ctx.save();
      ctx.globalAlpha =
        Math.min(1.0, (smoothHighlight - 0.52) * 2.1) * edgeTemporalPresence * midWeight;
      ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
      const tw = ctx.measureText(relLabel).width + 10;
      ctx.fillStyle = "#0D0D12";
      ctx.strokeStyle = wireColor;
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, mid.x - tw * 0.5, mid.y - 7.5, tw, 15, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#E4E4E7";
      ctx.fillText(relLabel, mid.x - tw * 0.5 + 5, mid.y + 3);
      ctx.restore();
    }
    ctx.restore();
  }
  if (resolveEdgeLodTier(wb.zoom) !== "minimal") {
    drawEdgeBundleBadgesCpu(ctx, edgeRoutes.bundleBadges);
  }
}

/** Draws plugin `over-nodes` overlays. */
export function drawOverNodeOverlays2D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  overlayPass: WorkflowOverlayPass2D,
) {
  if (!wb.pluginHost?.hasCanvasOverlays("over-nodes")) return;
  const { nodePos2d } = overlayPass;
  wb.pluginHost.drawCanvasOverlays("over-nodes", {
    ctx,
    mode: "2d",
    zoom: wb.zoom,
    panX: wb.panX,
    panY: wb.panY,
    animTick,
    snapshot: snap,
    nodePositions: nodePos2d,
    projectPoint: (wx, wy) => ({ x: wx, y: wy }),
  });
}
