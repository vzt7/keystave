// 2D edge routing (ports, fan-out, obstacle-aware splines) and edge drawing.
import { wb } from "../../core/state.ts";
import type { EdgeCurveLayout, RuntimeSnapshot } from "../../core/types.ts";
import type { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import { portFanSortCoord, resolveAdaptive2DEdgePorts } from "../../layout/layoutGeometry.ts";
import type { AdaptiveEdgePortPair2D } from "../../layout/layoutTypes.ts";
import type { CardObstacleBox2D } from "../canvasTypes.ts";
import { resolveBatchEdgeColors } from "../edgeBatchColors.ts";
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
  doesCubicBezierIntersectCardBox2D,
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
  RESTING_NEUTRAL_EDGE_HEX,
  resolveEdgeRelationStyle,
  resolveEdgeWireDash,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "../edgeStyling.ts";
import { isDenseCanvasScene, resolveEdgeLodTier } from "../lod.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { type GlEdgeInstanceInput, sharedCanvasEdgePass } from "../gl/edgePass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { cardObstacleBounds2D, UniformSpatialGrid } from "../spatialGrid.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import {
  FULL_SCENE_RENDER_LIMIT,
  computeVisibleWorldRect2D,
  isBezierControlPolygonVisible,
  isBoxVisible,
  isEdgeSpanRoughlyVisible,
} from "../viewCulling.ts";
import type { EdgeStaticMeta } from "../sceneStatic.ts";
import type { WorkflowScene2D } from "./scene2d.ts";

const obstacleGrid2d = new UniformSpatialGrid<CardObstacleBox2D>();
const reusableLocalObstacles2d: CardObstacleBox2D[] = [];
const reusableSceneCardObstacles2D: CardObstacleBox2D[] = [];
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
let lastHoveredNode2d: string | null = null;
const reusableGlEdges2d: GlEdgeInstanceInput[] = [];
const reusableRelLabelCandidates2d: EdgeRelationLabelInput[] = [];
const reusableBundleTrunks2D: EdgeBundleTrunk[] = [];
// One obstacle-tested curve per edge, valid for the current ports, trunks and obstacle grid.
interface BundleRoute2D {
  sx: number; sy: number; tx: number; ty: number; mix: number;
  // Include both the queried corridor and the actual curve (lift or fallback).
  minX: number; minY: number; maxX: number; maxY: number;
  base1x: number; base1y: number; base2x: number; base2y: number;
  c1x: number; c1y: number; c2x: number; c2y: number;
}
const bundleRoutes2D: Array<BundleRoute2D | undefined> = [];
const reusableBundleFrame2D = createEdgeBundleFrame();
const reusableBundleControls2D = createEdgeBundleControls();
const reusableBundleBadges2D: EdgeBundleBadge[] = [];

function overlapsRouteWindow(route: BundleRoute2D, box: CardObstacleBox2D): boolean {
  return box.x <= route.maxX && box.x + box.w >= route.minX &&
    box.y <= route.maxY && box.y + box.h >= route.minY;
}

/** A moved endpoint can change its entire bundle's trunk. Other bundles only
 * need clearance again where a card could have entered or left the query. */
function invalidateMovedCardRoutes(
  sceneStatic: WorkflowScene2D["sceneStatic"],
  index: number,
  before: CardObstacleBox2D,
  after: CardObstacleBox2D,
) {
  const { edgeSourceNodeIdx, edgeTargetNodeIdx } = sceneStatic.activeModeStatic;
  for (const { members } of sceneStatic.edgeBundles) {
    const trunkMoved = members.some(i => edgeSourceNodeIdx[i] === index || edgeTargetNodeIdx[i] === index);
    for (const i of members) {
      const route = bundleRoutes2D[i];
      if (route && (trunkMoved || overlapsRouteWindow(route, before) || overlapsRouteWindow(route, after))) {
        bundleRoutes2D[i] = undefined;
      }
    }
  }
}

/** A complete overview is painted once, then refreshed in draw-order ranges.
 * Active wires have a separate pass on every frame. All ranges use the same
 * scene geometry and trunk/fan tables as the initial complete pass. */
export interface OverviewEdgePass {
  indices?: readonly number[];
  foreground?: boolean;
}

/** Resolves edge ports, fan-out offsets, card obstacles and draw order for this frame's edges. */
export function routeWorkflowEdges2D(
  _snap: RuntimeSnapshot,
  scene: WorkflowScene2D,
  viewportW = 1280,
  viewportH = 800,
  overview?: OverviewEdgePass,
) {
  const {
    CARD_H,
    CARD_W,
    hasSelection,
    isNodeSelected,
    placedNodesByMappedIdx,
    sceneStatic,
    focusedKey,
    spotlightSet,
  } = scene;
  const { edgeSourceNodeIdx, edgeTargetNodeIdx, mappedNodes } = sceneStatic.activeModeStatic;
  const staticEdges = sceneStatic.staticEdges;
  const edgeCount = staticEdges.length;
  const dense = isDenseCanvasScene(mappedNodes.length, edgeCount);
  const restingPorts = dense || overview !== undefined;
  const renderCompleteScene = overview !== undefined || edgeCount <= FULL_SCENE_RENDER_LIMIT;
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
  feedGeom2d(placedNodesByMappedIdx.length);
  for (let i = 0; i < placedNodesByMappedIdx.length; i++) {
    const item = placedNodesByMappedIdx[i];
    // Match the worker digest for a complete scene. During timeline fades,
    // distinguish colocated cards that swap membership at the same position.
    if (!item || item.temporalPresence < 0.15) {
      feedGeom2d(~i);
      continue;
    }
    feedGeom2d(Math.round(item.wx * 2));
    // Keep visual lift out of the grid, fan order and document trunks.
    feedGeom2d(Math.round((restingPorts ? item.nodeWy : item.wy) * 2));
    feedGeom2d(item.restCardW);
    feedGeom2d(item.restCardH);
  }
  geometryDigest2d >>>= 0;

  const sceneCardObstacles2D = reusableSceneCardObstacles2D;
  const cardObstacleByMappedIdx = reusableCardObstacleByMappedIdx;
  const resolvedPortPairByEdgeIdx = reusableResolvedPortPairByEdgeIdx;

  const geometryChanged2d = lastSceneStatic2d !== sceneStatic || lastGeometryDigest2d !== geometryDigest2d;
  let singleCardMoved = false;
  if (geometryChanged2d) {
    let trackMove = dense && lastSceneStatic2d === sceneStatic;
    let movedIndex = -1;
    let oldBox: CardObstacleBox2D | undefined;
    lastSceneStatic2d = sceneStatic;
    lastGeometryDigest2d = geometryDigest2d;

    sceneCardObstacles2D.length = 0;
    cardObstacleByMappedIdx.length = mappedNodes.length;
    for (let i = 0; i < mappedNodes.length; i++) {
      const item = placedNodesByMappedIdx[i];
      if (!item || item.temporalPresence < 0.15) {
        trackMove = false;
        cardObstacleByMappedIdx[i] = undefined;
        continue;
      }
      const restOffsetX = (CARD_W - item.restCardW) * 0.5;
      const restOffsetY = (CARD_H - item.restCardH) * 0.5;
      const box: CardObstacleBox2D = {
        id: item.meta.selectionKey,
        x: item.wx + restOffsetX,
        y: (restingPorts ? item.nodeWy : item.wy) + restOffsetY,
        w: item.restCardW,
        h: item.restCardH,
      };
      if (trackMove) {
        const previous = cardObstacleByMappedIdx[i];
        if (!previous || previous.id !== box.id || previous.w !== box.w || previous.h !== box.h) {
          trackMove = false;
        } else if (previous.x !== box.x || previous.y !== box.y) {
          if (oldBox) {
            trackMove = false;
          } else {
            movedIndex = i;
            oldBox = previous;
          }
        }
      }
      sceneCardObstacles2D.push(box);
      cardObstacleByMappedIdx[i] = box;
    }
    if (trackMove && oldBox) {
      singleCardMoved = true;
      invalidateMovedCardRoutes(sceneStatic, movedIndex, oldBox, cardObstacleByMappedIdx[movedIndex]!);
    } else {
      bundleRoutes2D.length = 0;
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
      const sBox = cardObstacleByMappedIdx[sIdx] ?? {
        id: s.meta.selectionKey,
        x: s.wx + (CARD_W - s.restCardW) * 0.5,
        y: (restingPorts ? s.nodeWy : s.wy) + (CARD_H - s.restCardH) * 0.5,
        w: s.restCardW,
        h: s.restCardH,
      };
      const tBox = cardObstacleByMappedIdx[tIdx] ?? {
        id: tNode.meta.selectionKey,
        x: tNode.wx + (CARD_W - tNode.restCardW) * 0.5,
        y: (restingPorts ? tNode.nodeWy : tNode.wy) + (CARD_H - tNode.restCardH) * 0.5,
        w: tNode.restCardW,
        h: tNode.restCardH,
      };
      const portPair = resolveAdaptive2DEdgePorts(sBox, tBox, wb.activeLayoutAlgo);
      resolvedPortPairByEdgeIdx[orderIdx] = portPair;

      const outKey = `${s.meta.selectionKey}::${portPair.sourceSide}`;
      let outList = outgoingEdgesByNodePort.get(outKey);
      if (!outList) {
        outList = [];
        outgoingEdgesByNodePort.set(outKey, outList);
      }
      outList.push({
        orderIdx,
        sortCoord: portFanSortCoord(portPair.sourceSide, portPair.tx, portPair.ty),
      });

      const inKey = `${tNode.meta.selectionKey}::${portPair.targetSide}`;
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
  const edgeBundles2d = sceneStatic.edgeBundles;
  let hoveredBundleIdx2d = -1;
  if (wb.hoveredEdgeBundleKey !== null) {
    for (let i = 0; i < edgeBundles2d.length; i++) {
      if (edgeBundleKey(edgeBundles2d[i]!) === wb.hoveredEdgeBundleKey) {
        hoveredBundleIdx2d = i;
        break;
      }
    }
  }
  const bundleFrame = beginEdgeBundleFrame(reusableBundleFrame2D, edgeBundles2d.length);
  const outFanOffsetByEdgeIdx = reusableOutFanOffsetByEdgeIdx;
  const inFanOffsetByEdgeIdx = reusableInFanOffsetByEdgeIdx;

  const solveCache2dEmpty = wb.edgeSplineSolveCache2D.size === 0;
  const controlCache2dEmpty = wb.edgeSplineControlCache2D.size === 0;

  const effectiveSelectedCount2d =
    scene.selection.selectedNodeIds.size || (focusedKey ? 1 : 0);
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
    bundleRoute: BundleRoute2D | undefined;
  };
  // Only the frame crossing a card boundary gets priority. A stationary
  // pointer must let outstanding background routes finish easing.
  const hoverChanged = lastHoveredNode2d !== wb.hoveredNodeId;
  lastHoveredNode2d = wb.hoveredNodeId;
  const denseMotion = dense && (wb.cameraIsMoving || wb.zoom !== wb.targetZoom || singleCardMoved || hoverChanged);
  const candidates2d: PreparedEdge2D[] = [];
  const settled2d: PreparedEdge2D[] = [];

  const indices = overview?.indices;
  const passCount = indices ? indices.length : edgeCount;
  for (let order = 0; order < passCount; order++) {
    const orderIdx = indices ? indices[order] : order;
    const sIdx = edgeSourceNodeIdx[orderIdx];
    const tIdx = edgeTargetNodeIdx[orderIdx];
    if (sIdx < 0 || tIdx < 0) continue;
    const s = placedNodesByMappedIdx[sIdx];
    const tNode = placedNodesByMappedIdx[tIdx];
    if (!s || !tNode) continue;

    const edgeMeta = staticEdges[orderIdx];
    const {
      edge: e,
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
      const memo = solveCache2dEmpty ? undefined : wb.edgeSplineSolveCache2D.get(ctrlCacheKey);
      anim2d.memo = memo?.workerAlgo && memo.workerLayoutId !== sceneStatic.activeModeStatic.spatialLayout.workerLayoutId
        ? undefined : memo;
      anim2d.initialized = true;
    } else {
      if (controlCache2dEmpty) anim2d.offsets = undefined;
      if (solveCache2dEmpty) anim2d.memo = undefined;
    }

    const touchesOtherDoc = s.isOtherDoc || tNode.isOtherDoc;
    const bothOtherDoc = s.isOtherDoc && tNode.isOtherDoc;
    const isCrossDoc = s.meta.territoryKey !== tNode.meta.territoryKey;
    const isSourceSelected = isNodeSelected(s.meta.selectionKey);
    const isTargetSelected = isNodeSelected(tNode.meta.selectionKey);
    const isSourceHovered =
      !touchesOtherDoc && wb.hoveredNodeId !== null && s.meta.selectionKey === wb.hoveredNodeId;
    const isTargetHovered =
      !touchesOtherDoc && wb.hoveredNodeId !== null && tNode.meta.selectionKey === wb.hoveredNodeId;

    const portPair = resolvedPortPairByEdgeIdx[orderIdx];
    const sx = portPair ? portPair.sx : s.outPortX;
    const sy = portPair ? portPair.sy : s.outPortY;
    const tx = portPair ? portPair.tx : tNode.inPortX;
    const ty = portPair ? portPair.ty : tNode.inPortY;

    const bundleIdx = edgeMeta.bundleIdx;
    const isBundleHovered = bundleIdx >= 0 && bundleIdx === hoveredBundleIdx2d && !touchesOtherDoc;

    const prevHighlight = anim2d.highlight;
    const preForceKeep =
      isSourceSelected ||
      isTargetSelected ||
      isSourceHovered ||
      isTargetHovered ||
      isBundleHovered ||
      (Boolean(spotlightSet) && (s.inSpotlight || tNode.inSpotlight)) ||
      (prevHighlight !== undefined && prevHighlight > 0.56);
    if (!renderCompleteScene && !preForceKeep) {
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
      hasSelection:
        hasSelection && !scene.territorySpotlightId && !scene.hoveredEntitySpotlightName,
      selectedCount: effectiveSelectedCount2d,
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
    if (prevHighlight === undefined || Math.abs(edgeProfile.smoothHighlight - prevHighlight) > 1e-4) {
      anim2d.highlight = edgeProfile.smoothHighlight;
      wb.edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    }
    if (prevParticle === undefined || Math.abs(edgeProfile.smoothParticle - prevParticle) > 1e-4) {
      anim2d.particle = edgeProfile.smoothParticle;
      wb.edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);
    }

    let bundleMix = 0;
    if (bundleIdx >= 0) {
      bundleMix = stepEdgeBundleMix(
        anim2d.bundleMix,
        resolveEdgeBundleTargetMix(
          reusableBundleTrunks2D[bundleIdx]?.strength ?? 0,
          isBundleHovered || isEdgeBundleFocus(edgeProfile, Boolean(spotlightSet)),
          wb.activeEdgeIntensity,
        ),
      );
      anim2d.bundleMix = bundleMix;
      if (bundleMix <= EDGE_BUNDLE_BADGE_MIX) noteEdgeBundlePeeled(bundleFrame, bundleIdx);
    }

    const isEdgeHighlighted =
      edgeProfile.isDirectSelected ||
      edgeProfile.isDirectHovered ||
      isBundleHovered ||
      (Boolean(spotlightSet) && edgeProfile.anyInSpotlight) ||
      edgeProfile.smoothHighlight > 0.56;

    // Only edges competing for solve time need a camera-dependent priority.
    const existingMemo = anim2d.memo;
    const last = bundleMix > 1e-3 ? bundleRoutes2D[orderIdx] : undefined;
    const bundleRoute = last && last.mix === bundleMix &&
      last.sx === sx && last.sy === sy && last.tx === tx && last.ty === ty ? last : undefined;
    const settled = (existingMemo?.settled && existingMemo.geometryDigest === geometryDigest2d) ||
      (denseMotion && !isEdgeHighlighted && bundleRoute);
    const distToCenter = settled ? 0 : Math.hypot((sx + tx) * 0.5 - viewCenterWx, (sy + ty) * 0.5 - viewCenterWy);
    const hasSolvedRoute = Boolean(existingMemo && existingMemo.signature !== "");
    (settled ? settled2d : candidates2d).push({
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
      bundleRoute,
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

  for (const edge of settled2d) candidates2d.push(edge);

  // During dense navigation and drag gestures leave time for projection and drawing. Highlighted
  // routes bypass the budget and pending background solves resume at full speed on rest.
  const routeBudgetMs = denseMotion || (indices && !overview?.foreground)
    ? Math.min(0.75, getEffectiveRouteBudgetMs())
    : getEffectiveRouteBudgetMs();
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
      ctrlCacheKey,
      sx,
      sy,
      tx,
      ty,
      isEdgeHighlighted,
    } = item;
    const { anim2d } = edgeMeta;
    const sourceId = item.s.meta.selectionKey;
    const targetId = item.tNode.meta.selectionKey;
    const portPair = resolvedPortPairByEdgeIdx[orderIdx];
    const prevOffsets = anim2d.offsets;
    const prevMemo = anim2d.memo;
    if (prevMemo?.workerAlgo && (wb.customNodePosMap.size > 0 || wb.customTerritoryOffsetMap.size > 0)) {
      prevMemo.workerAlgo = undefined;
      prevMemo.workerOffsets = undefined;
    }

    // A dense graph may still be easing thousands of background splines from
    // the previous layout. Keep checked routes outside the moving card's
    // influence during motion and resume easing from these offsets at rest.
    const cached = item.bundleRoute;
    if (denseMotion && !isEdgeHighlighted && cached) {
      item.c1x = cached.base1x;
      item.c1y = cached.base1y;
      item.c2x = cached.base2x;
      item.c2y = cached.base2y;
    } else if (prevMemo?.settled && prevMemo.geometryDigest === geometryDigest2d) {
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
            sourceId,
            targetId,
            sx,
            sy,
            tx,
            ty,
            algo: wb.activeLayoutAlgo,
            sourceSide: portPair?.sourceSide ?? "right",
            targetSide: portPair?.targetSide ?? "left",
            obstacles: localObstacles,
            sourceBox: cardObstacleByMappedIdx[sIdx],
            targetBox: cardObstacleByMappedIdx[tIdx],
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
        if (!budgetExceeded) solveMemo.geometryDigest = geometryDigest2d;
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

    // Bend a resting cross-document edge onto its bundle's trunk; if the centroid trunk slices through
    // intermediate 2D cards (e.g. a backward principle->case bridge), gently arch the trunk clear of the
    // blocking cards or fall back smoothly to the obstacle-cleared route so bundled wires never cut cards.
    const bundleTrunk = item.bundleMix > 1e-3 ? reusableBundleTrunks2D[item.bundleIdx] : undefined;
    if (cached && cached.base1x === item.c1x && cached.base1y === item.c1y &&
        cached.base2x === item.c2x && cached.base2y === item.c2y) {
      item.c1x = cached.c1x;
      item.c1y = cached.c1y;
      item.c2x = cached.c2x;
      item.c2y = cached.c2y;
    } else if (bundleTrunk) {
      const { c1x: base1x, c1y: base1y, c2x: base2x, c2y: base2y } = item;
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
      const candC1x = item.c1x + (bundled.c1x - item.c1x) * mix;
      let candC1y = item.c1y + (bundled.c1y - item.c1y) * mix;
      const candC2x = item.c2x + (bundled.c2x - item.c2x) * mix;
      let candC2y = item.c2y + (bundled.c2y - item.c2y) * mix;

      const bMinX = Math.min(sx, tx, candC1x, candC2x) - 16;
      const bMaxX = Math.max(sx, tx, candC1x, candC2x) + 16;
      const bMinY = Math.min(sy, ty, candC1y, candC2y) - 16;
      const bMaxY = Math.max(sy, ty, candC1y, candC2y) + 16;
      const trunkObs = obstacleGrid2d.queryCorridor(
        sx,
        sy,
        tx,
        ty,
        bMinX,
        bMinY,
        bMaxX,
        bMaxY,
        32,
        32,
        reusableLocalObstacles2d,
      );
      let hitMinY = Number.POSITIVE_INFINITY;
      let hitMaxY = Number.NEGATIVE_INFINITY;
      let hitAny = false;
      const candCurve = { sx, sy, c1x: candC1x, c1y: candC1y, c2x: candC2x, c2y: candC2y, tx, ty };
      for (let oi = 0; oi < trunkObs.length; oi++) {
        const ob = trunkObs[oi]!;
        if (ob.id === sourceId || ob.id === targetId) continue;
        if (doesCubicBezierIntersectCardBox2D(candCurve, ob, false, 4, 6)) {
          hitAny = true;
          if (ob.y < hitMinY) hitMinY = ob.y;
          if (ob.y + ob.h > hitMaxY) hitMaxY = ob.y + ob.h;
        }
      }
      if (!hitAny) {
        item.c1x = candC1x;
        item.c1y = candC1y;
        item.c2x = candC2x;
        item.c2y = candC2y;
      } else {
        // Try arching the bundle trunk cleanly above or below the blocking card band
        const avgY = 0.5 * (candC1y + candC2y);
        const upY = hitMinY - 40;
        const downY = hitMaxY + 40;
        const liftedY = Math.abs(upY - avgY) <= Math.abs(downY - avgY) ? upY : downY;
        const liftedCurve = { sx, sy, c1x: candC1x, c1y: liftedY, c2x: candC2x, c2y: liftedY, tx, ty };
        let liftedBlocked = false;
        for (let oi = 0; oi < trunkObs.length; oi++) {
          const ob = trunkObs[oi]!;
          if (ob.id === sourceId || ob.id === targetId) continue;
          if (doesCubicBezierIntersectCardBox2D(liftedCurve, ob, false, 4, 6)) {
            liftedBlocked = true;
            break;
          }
        }
        if (!liftedBlocked) {
          item.c1x = candC1x;
          item.c1y = liftedY;
          item.c2x = candC2x;
          item.c2y = liftedY;
        }
        // Otherwise keep the already-solved obstacle-free route in `item.c1x..c2y`
      }
      bundleRoutes2D[orderIdx] = {
        minX: Math.min(bMinX, item.c1x - 16, item.c2x - 16),
        minY: Math.min(bMinY, item.c1y - 16, item.c2y - 16),
        maxX: Math.max(bMaxX, item.c1x + 16, item.c2x + 16),
        maxY: Math.max(bMaxY, item.c1y + 16, item.c2y + 16),
        sx, sy, tx, ty, mix, base1x, base1y, base2x, base2y,
        c1x: item.c1x, c1y: item.c1y, c2x: item.c2x, c2y: item.c2y,
      };
    }

    if (restingPorts && portPair) {
      // Translate each port and its tangent together, including temporal entry.
      const sourceDy = item.s.wy - item.s.nodeWy;
      const targetDy = item.tNode.wy - item.tNode.nodeWy;
      item.sy += sourceDy;
      item.c1y += sourceDy;
      item.ty += targetDy;
      item.c2y += targetDy;
    }
    if (
      !renderCompleteScene &&
      !isEdgeHighlighted &&
      !isBezierControlPolygonVisible(
        sx,
        item.sy,
        item.c1x,
        item.c1y,
        item.c2x,
        item.c2y,
        tx,
        item.ty,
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
  let hoveredAnchor2d: { x: number; y: number } | null = null;
  if (hoveredBundleIdx2d >= 0 && !geometryChanged2d && wb.hoveredEdgeBundleKey !== null) {
    const prevHit = wb.renderedEdgeBundleBadgeHitBoxes.find(
      (b) => b.key === wb.hoveredEdgeBundleKey,
    );
    if (prevHit) {
      hoveredAnchor2d = { x: prevHit.cx, y: prevHit.cy };
    }
  }
  const hoveredFallback2d =
    hoveredBundleIdx2d >= 0
      ? (() => {
          const trunk = reusableBundleTrunks2D[hoveredBundleIdx2d];
          return trunk
            ? { x: (trunk.ax + trunk.bx) * 0.5, y: (trunk.ay + trunk.by) * 0.5 }
            : undefined;
        })()
      : undefined;
  const bundleBadges = collectEdgeBundleBadges(
    bundleFrame,
    reusableBundleTrunks2D,
    reusableBundleBadges2D,
    hoveredBundleIdx2d >= 0
      ? {
          hoveredBundleIdx: hoveredBundleIdx2d,
          hoveredAnchor: hoveredAnchor2d,
          fallbackAnchors: hoveredFallback2d
            ? Object.assign([], { [hoveredBundleIdx2d]: hoveredFallback2d })
            : undefined,
        }
      : undefined,
  );

  return {
    bundleBadges,
    inFanOffsetByEdgeIdx,
    outFanOffsetByEdgeIdx,
    placedNodesByMappedIdx,
    preparedEdges2d,
    resolvedPortPairByEdgeIdx,
    sceneCardObstacles2D,
    sceneStatic,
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
  const staticEdges = edgeRoutes.sceneStatic.staticEdges;
  const sceneEdgeCount = staticEdges.length;
  const showBundleBadges = resolveEdgeLodTier(wb.zoom, false, sceneEdgeCount) !== "minimal";
  if (!showBundleBadges && wb.hoveredEdgeBundleKey !== null) {
    wb.hoveredEdgeBundleKey = null;
  }
  const themeColors = resolveEdgePillThemeColors(frame);
  const laidOutBadges = showBundleBadges
    ? layoutEdgeBundleBadges(ctx, edgeRoutes.bundleBadges, wb.zoom)
    : [];
  const { edgeSourceNodeIdx, edgeTargetNodeIdx } = edgeRoutes.sceneStatic.activeModeStatic;
  wb.renderedEdgeBundleBadgeHitBoxes = showBundleBadges
    ? buildEdgeBundleBadgeHitBoxes(
        laidOutBadges,
        edgeRoutes.sceneStatic.edgeBundles,
        (orderIdx) => {
          const meta = staticEdges[orderIdx];
          if (!meta) return null;
          const s = edgeRoutes.placedNodesByMappedIdx[edgeSourceNodeIdx[orderIdx]!];
          const tNode = edgeRoutes.placedNodesByMappedIdx[edgeTargetNodeIdx[orderIdx]!];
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

  reusableRelLabelCandidates2d.length = 0;
  for (let i = 0; i < preparedEdges2d.length; i++) {
    const item = preparedEdges2d[i]!;
    const {
      e,
      sx,
      sy,
      tx,
      ty,
      c1x,
      c1y,
      c2x,
      c2y,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      edgeProfile,
      isEdgeHighlighted,
      bundleIdx,
      bundleMix,
      orderIdx,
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
    // Pick a midpoint along the Bézier curve that clears nearby card boxes via O(1) spatial grid lookup
    // so relation pills float in the corridor and never stamp over card borders or text.
    const pillHalfW = 20;
    const pillHalfH = 10;
    const candidateTs = [0.5, 0.44, 0.56, 0.36, 0.64];
    let bestPt = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.5);
    for (let ti = 0; ti < candidateTs.length; ti++) {
      const pt = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, candidateTs[ti]!);
      const nearbyCards = obstacleGrid2d.queryRect(
        pt.x - pillHalfW - 2,
        pt.y - pillHalfH - 2,
        pt.x + pillHalfW + 2,
        pt.y + pillHalfH + 2,
        reusableLocalObstacles2d,
      );
      if (nearbyCards.length === 0) {
        bestPt = pt;
        break;
      }
    }
    const mid = bestPt;
    const midWeight =
      fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
    const pillAlpha =
      Math.min(1.0, (smoothHighlight - EDGE_REL_LABEL_HIGHLIGHT_THRESHOLD) * 2.1) *
      edgeTemporalPresence *
      midWeight;
    if (pillAlpha <= 0.02) continue;
    reusableRelLabelCandidates2d.push({
      x: mid.x,
      y: mid.y,
      relation: e.relation,
      isNeg,
      isWhatIf,
      wiTextHex: wiEdgeToken?.textHex,
      alpha: pillAlpha,
      priority: item.drawRank,
      orderIdx,
    });
  }
  const laidOutRelLabels =
    reusableRelLabelCandidates2d.length === 0
      ? []
      : selectNonOverlappingEdgeRelationLabels(ctx, reusableRelLabelCandidates2d, {
          zoom: wb.zoom,
          lang: wb.currentLang,
          themeColors,
          occupiedRects: laidOutBadges.map(b => b.layout),
          // At fit zoom, querying the viewport visits thousands of grid
          // cells for a handful of labels. Query the padded pill instead.
          intersectsCard(left, top, right, bottom) {
            const cards = obstacleGrid2d.queryRect(left, top, right, bottom, reusableLocalObstacles2d);
            return cards.some(b => left < b.x + b.w && right > b.x && top < b.y + b.h && bottom > b.y &&
              isBoxVisible(b.x, b.y, b.w, b.h, edgeRoutes.viewRect2d));
          },
        });

  const glRuntime = getActiveCanvasGlRuntime();
  const gl = glRuntime?.getGlContext() ?? null;
  if (gl) {
    reusableGlEdges2d.length = 0;
    sharedCanvasCardPass2D.clearQueue();
    sharedCanvasGlyphPass.clearQueue();
    const { edgeStyle } = frame;
    const mainlineAccentHex = frame.blend("accent.primary");
    const neutralWireHex = lerpHexColor(
      frame.theme.tokens["ink.muted"],
      RESTING_NEUTRAL_EDGE_HEX,
      0.78,
    );
    const waveNowSec = (typeof performance !== "undefined" ? performance.now() : Date.now()) * 0.001;
    const causalWaveActive = hasActiveCausalWave(waveNowSec);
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
      const {
        smoothHighlight: baseSmoothHighlight,
        smoothParticle: baseSmoothParticle,
        edgeTemporalPresence,
        fadeProfile,
      } = edgeProfile;
      const edgeWave =
        causalWaveActive && !touchesOtherDoc
          ? sampleCausalWaveEdgeEnergy(s.meta.selectionKey, tNode.meta.selectionKey, waveNowSec)
          : 0;
      const smoothHighlight = Math.min(1.0, baseSmoothHighlight + edgeWave * 0.78);
      const smoothParticle = Math.min(1.0, baseSmoothParticle + edgeWave * 0.85);
      const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted || edgeWave > 0.12, sceneEdgeCount);
      const edgeColors = resolveBatchEdgeColors(item, touchesOtherDoc, mainlineAccentHex, neutralWireHex, smoothHighlight);

      const hasRibbon =
        edgeLodTier === "full" &&
        edgeStyle.ribbonWidth > 0.05 &&
        !isNeg &&
        !wiEdgeToken &&
        edgeTemporalPresence > 0.05;
      const hasAura =
        edgeLodTier === "full" && smoothHighlight > 0.38 && edgeTemporalPresence > 0.08;
      const coreWidth =
        (1.25 +
          edgeSalience.widthBoost2d * 0.75 +
          smoothHighlight * 1.05 +
          (isCrossDoc ? 0.20 : 0) +
          (isWhatIf ? 0.18 : 0)) *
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
        edgeLodTier !== "minimal" &&
        smoothParticle > 0.04 &&
        (edgeLodTier === "full" || isEdgeHighlighted || edgeWave > 0.1);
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
        coreAlphaScale: edgeLodTier === "minimal" ? 0.78 : 1.0,
        auraWidth: hasAura
          ? (2.5 +
              edgeSalience.widthBoost2d * 1.4 +
              smoothHighlight * 2.4 +
              (isCrossDoc ? 0.45 : 0)) *
            edgeProfile.widthScale
          : 0,
        auraAlpha: hasAura ? 0.12 + smoothHighlight * 0.14 : 0,
        ribbonWidth: hasRibbon
          ? (edgeStyle.ribbonWidth + edgeSalience.widthBoost2d * 1.6) * edgeProfile.widthScale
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
    }

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    if (laidOutRelLabels.length > 0) {
      enqueueEdgeRelationLabelsGl(gl, ctx, laidOutRelLabels, wb.zoom, dpr, themeColors);
    }
    if (laidOutBadges.length > 0) {
      enqueueEdgeBundleBadgesGl(gl, ctx, laidOutBadges, wb.zoom, { frame, zoom: wb.zoom, dpr });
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

  const neutralWireHex = lerpHexColor(frame.theme.tokens["ink.muted"], RESTING_NEUTRAL_EDGE_HEX, 0.78);
  const mainlineAccentHex = frame.blend("accent.primary");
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
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted, sceneEdgeCount);

    const edgeColors = resolveBatchEdgeColors(item, touchesOtherDoc, mainlineAccentHex, neutralWireHex, smoothHighlight);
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
    if (edgeLodTier === "full" && smoothHighlight > 0.38 && edgeTemporalPresence > 0.08) {
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        edgeColors,
        fadeProfile,
        0.12 + smoothHighlight * 0.14,
      );
      ctx.lineWidth =
        (2.5 +
          edgeSalience.widthBoost2d * 1.4 +
          smoothHighlight * 2.4 +
          (isCrossDoc ? 0.45 : 0)) *
        edgeProfile.widthScale;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
      ctx.stroke();
    }

    // Pass 2: Crisp Luminous Core Wire
    ctx.strokeStyle =
      edgeLodTier === "minimal"
        ? hexToRgba(wireColor, fadeProfile.midAlpha * 0.78)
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
      (1.25 +
        edgeSalience.widthBoost2d * 0.75 +
        smoothHighlight * 1.05 +
        (isCrossDoc ? 0.20 : 0) +
        (isWhatIf ? 0.18 : 0)) *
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
    const allowParticles = smoothParticle > 0.04 && (edgeLodTier === "full" || isEdgeHighlighted);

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

    ctx.restore();
  }
  if (laidOutRelLabels.length > 0) {
    drawEdgeRelationLabelsCpu(ctx, laidOutRelLabels, themeColors);
  }
  if (laidOutBadges.length > 0) {
    drawEdgeBundleBadgesCpu(ctx, laidOutBadges, { frame, zoom: wb.zoom });
  }
}
