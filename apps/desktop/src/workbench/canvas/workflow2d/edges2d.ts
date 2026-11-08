// 2D edge routing (ports, fan-out, obstacle-aware splines) and edge drawing.
import { shouldShowNodeInBranchView } from "../../../diffAndWhatIf.ts";
import { wb } from "../../core/state.ts";
import type { EdgeCurveLayout, RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import { resolveAdaptive2DEdgePorts } from "../../layout/layoutGeometry.ts";
import type { AdaptiveEdgePortPair2D } from "../../layout/layoutTypes.ts";
import type { CardObstacleBox2D } from "../canvasTypes.ts";
import { drawRoundedRect, evalCubicBezier, lerpHexColor } from "../drawPrimitives.ts";
import { resolveObstacleAware2DSplineMemoized, stepEdgeSplineOffsets2D } from "../edgeSplines.ts";
import {
  type CanvasEdgeHighlightProfileResult,
  computeEdgeWeightSalience,
  createEdgeGradientOrColor,
  edgeParticlePhaseAt,
  evaluateCanvasEdgeHighlightProfile,
  hexToRgba,
  packetEdgeColors,
  resolveEdgeEndpointColors,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "../edgeStyling.ts";
import { resolveEdgeLodTier } from "../lod.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import {
  computeVisibleWorldRect2D,
  isBezierControlPolygonVisible,
  isEdgeSpanRoughlyVisible,
} from "../viewCulling.ts";
import type { WorkflowScene2D } from "./scene2d.ts";

/** Collects node world positions and draws plugin `under-nodes` overlays. */
export function drawUnderNodeOverlays2D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  scene: WorkflowScene2D,
) {
  const { primaryWorkflowEntries } = scene;
  const nodePos2d = new Map<string, { wx: number; wy: number; wz: number }>();
  for (const [, item] of primaryWorkflowEntries) {
    const cleanId = item.cleanId;
    if (!nodePos2d.has(cleanId) || item.node.branch_id === "main") {
      nodePos2d.set(cleanId, { wx: item.wx, wy: item.wy, wz: 0 });
    }
  }
  wb.pluginHost?.drawCanvasOverlays("under-nodes", {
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
  return { nodePos2d };
}

export type WorkflowOverlayPass2D = ReturnType<typeof drawUnderNodeOverlays2D>;

/** Resolves edge ports, fan-out offsets, card obstacles and draw order for this frame's edges. */
export function routeWorkflowEdges2D(
  snap: RuntimeSnapshot,
  scene: WorkflowScene2D,
  viewportW = 1280,
  viewportH = 800,
) {
  const {
    CARD_H,
    CARD_W,
    filteredScene2d,
    hasSelection,
    isNodeSelected,
    nodeWorkflowCoords,
    primaryWorkflowEntries,
    selectedCleanId,
    spotlightSet,
  } = scene;
  const viewRect2d = computeVisibleWorldRect2D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  // 2. Render Obstacle-Aware & Port-Fanned 2D Workflow Splines (Zero Card Body Pass-Through)
  const sceneCardObstacles2D: CardObstacleBox2D[] = [];
  const cardObstacleByCleanId = new Map<string, CardObstacleBox2D>();
  for (const [, item] of primaryWorkflowEntries) {
    if (item.temporalPresence < 0.15) continue;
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
    if (!cardObstacleByCleanId.has(cleanId) || item.node.branch_id === "main") {
      cardObstacleByCleanId.set(cleanId, box);
    }
  }

  // Precompute canonical Left-Input / Right-Output edge port pairs and per-port tangent fan-out offsets
  const resolvedPortPairByEdge = new Map<string, AdaptiveEdgePortPair2D>();
  const outgoingEdgesByNodePort = new Map<string, Array<{ edgeId: string; sortCoord: number }>>();
  const incomingEdgesByNodePort = new Map<string, Array<{ edgeId: string; sortCoord: number }>>();

  for (const e of filteredScene2d.renderableEdges) {
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, snap.active_branch_id, wb.showAllWhatIfBranches) &&
      !nodeWorkflowCoords.has(`${sClean}::${e.branch_id}`) &&
      !nodeWorkflowCoords.has(`${tClean}::${e.branch_id}`)
    ) {
      continue;
    }
    const s = nodeWorkflowCoords.get(`${sClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(sClean);
    const tNode =
      nodeWorkflowCoords.get(`${tClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(tClean);
    if (!s || !tNode) continue;
    const edgeId = `${sClean}->${tClean}::${e.branch_id}`;
    const sBox = cardObstacleByCleanId.get(sClean) ?? {
      id: sClean,
      x: s.wx + (CARD_W - s.restCardW) * 0.5,
      y: s.wy + (CARD_H - s.restCardH) * 0.5,
      w: s.restCardW,
      h: s.restCardH,
    };
    const tBox = cardObstacleByCleanId.get(tClean) ?? {
      id: tClean,
      x: tNode.wx + (CARD_W - tNode.restCardW) * 0.5,
      y: tNode.wy + (CARD_H - tNode.restCardH) * 0.5,
      w: tNode.restCardW,
      h: tNode.restCardH,
    };
    const portPair = resolveAdaptive2DEdgePorts(sBox, tBox, wb.activeLayoutAlgo);
    resolvedPortPairByEdge.set(edgeId, portPair);

    const outKey = `${sClean}::${portPair.sourceSide}`;
    const outList = outgoingEdgesByNodePort.get(outKey) ?? [];
    outList.push({ edgeId, sortCoord: portPair.ty });
    outgoingEdgesByNodePort.set(outKey, outList);

    const inKey = `${tClean}::${portPair.targetSide}`;
    const inList = incomingEdgesByNodePort.get(inKey) ?? [];
    inList.push({ edgeId, sortCoord: portPair.sy });
    incomingEdgesByNodePort.set(inKey, inList);
  }

  const outFanOffsetMap = new Map<string, number>();
  for (const [, list] of outgoingEdgesByNodePort.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord);
    list.forEach((item, idx) => {
      const rankOffset = idx - (list.length - 1) * 0.5;
      outFanOffsetMap.set(item.edgeId, Math.max(-22, Math.min(22, rankOffset * 12)));
    });
  }
  const inFanOffsetMap = new Map<string, number>();
  for (const [, list] of incomingEdgesByNodePort.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord);
    list.forEach((item, idx) => {
      const rankOffset = idx - (list.length - 1) * 0.5;
      inFanOffsetMap.set(item.edgeId, Math.max(-22, Math.min(22, rankOffset * 12)));
    });
  }

  const effectiveSelectedCount2d =
    wb.selectedNodeIds.size > 0 ? wb.selectedNodeIds.size : selectedCleanId ? 1 : 0;
  const preparedEdges2d: Array<{
    orderIdx: number;
    drawRank: number;
    e: EdgeCurveLayout;
    s: NonNullable<ReturnType<typeof nodeWorkflowCoords.get>>;
    tNode: NonNullable<ReturnType<typeof nodeWorkflowCoords.get>>;
    sClean: string;
    tClean: string;
    touchesOtherDoc: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: ReturnType<typeof computeEdgeWeightSalience>;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
  }> = [];

  filteredScene2d.renderableEdges.forEach((e, orderIdx) => {
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, wb.SNAP!.active_branch_id, wb.showAllWhatIfBranches) &&
      !nodeWorkflowCoords.has(`${sClean}::${e.branch_id}`) &&
      !nodeWorkflowCoords.has(`${tClean}::${e.branch_id}`)
    ) {
      return;
    }
    const s = nodeWorkflowCoords.get(`${sClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(sClean);
    const tNode =
      nodeWorkflowCoords.get(`${tClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(tClean);
    if (!s || !tNode) return;

    const touchesOtherDoc = s.isOtherDoc || tNode.isOtherDoc;
    const bothOtherDoc = s.isOtherDoc && tNode.isOtherDoc;
    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const isWhatIf = e.branch_id !== "main";
    const wiEdgeToken = isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered = !touchesOtherDoc && wb.hoveredNodeId !== null && sClean === wb.hoveredNodeId;
    const isTargetHovered = !touchesOtherDoc && wb.hoveredNodeId !== null && tClean === wb.hoveredNodeId;

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const edgeSalience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
    const edgeKey = `2d::${sClean}->${tClean}::${e.branch_id}`;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "2d",
      isDimmedOtherDoc: touchesOtherDoc,
      bothOtherDoc,
      hasSelection,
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
      sourceNodeWeight: s.nodeWeight,
      targetNodeWeight: tNode.nodeWeight,
      prevHighlight: wb.edgeHighlightMixMap.get(edgeKey),
      prevParticle: wb.edgeParticleMixMap.get(edgeKey),
    });
    wb.edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    wb.edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);

    const forceKeepEdge =
      isSourceSelected ||
      isTargetSelected ||
      isSourceHovered ||
      isTargetHovered ||
      edgeProfile.smoothHighlight > 0.22;
    if (!forceKeepEdge) {
      const fanEdgeId = `${sClean}->${tClean}::${e.branch_id}`;
      const portPair = resolvedPortPairByEdge.get(fanEdgeId);
      const sx = portPair ? portPair.sx : s.outPortX;
      const sy = portPair ? portPair.sy : s.outPortY;
      const tx = portPair ? portPair.tx : tNode.inPortX;
      const ty = portPair ? portPair.ty : tNode.inPortY;
      const ctrlCacheKey = `${snap.active_project_id ?? "default"}::${edgeKey}`;
      const prevOffsets = wb.edgeSplineControlCache2D.get(ctrlCacheKey);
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
        return;
      }
    }

    preparedEdges2d.push({
      orderIdx,
      drawRank: edgeProfile.drawRank,
      e,
      s,
      tNode,
      sClean,
      tClean,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    });
  });

  // Sort edges so highlighted incident edges draw cleanly above dimmed background crossings
  preparedEdges2d.sort((a, b) => a.drawRank - b.drawRank || a.orderIdx - b.orderIdx);
  return {
    inFanOffsetMap,
    outFanOffsetMap,
    preparedEdges2d,
    resolvedPortPairByEdge,
    sceneCardObstacles2D,
    viewRect2d,
  };
}

export type WorkflowEdgeRoutes2D = ReturnType<typeof routeWorkflowEdges2D>;

/** Draws the prepared edges (splines, endpoint fades, highlight particles). */
export function drawWorkflowEdges2D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  edgeRoutes: WorkflowEdgeRoutes2D,
) {
  const {
    inFanOffsetMap,
    outFanOffsetMap,
    preparedEdges2d,
    resolvedPortPairByEdge,
    sceneCardObstacles2D,
    viewRect2d,
  } = edgeRoutes;
  for (const item of preparedEdges2d) {
    const {
      e,
      s,
      tNode,
      sClean,
      tClean,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;
    const { edgeStyle } = frame;
    const isEdgeHighlighted = smoothHighlight > 0.22;
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted);

    const edgeColors = resolveEdgeEndpointColors({
      mainlineAccentHex: frame.blend("accent.primary"),
      isDimmed: touchesOtherDoc,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
    });
    const wireColor = edgeColors.midHex;

    const fanEdgeId = `${sClean}->${tClean}::${e.branch_id}`;
    const portPair = resolvedPortPairByEdge.get(fanEdgeId);
    const sx = portPair ? portPair.sx : s.outPortX;
    const sy = portPair ? portPair.sy : s.outPortY;
    const tx = portPair ? portPair.tx : tNode.inPortX;
    const ty = portPair ? portPair.ty : tNode.inPortY;

    const ctrlCacheKey = `${snap.active_project_id ?? "default"}::${edgeKey}`;
    const prevOffsets = wb.edgeSplineControlCache2D.get(ctrlCacheKey);
    const solveMemo = resolveObstacleAware2DSplineMemoized(wb.edgeSplineSolveCache2D.get(ctrlCacheKey), {
      sourceId: sClean,
      targetId: tClean,
      sx,
      sy,
      tx,
      ty,
      algo: wb.activeLayoutAlgo,
      sourceSide: portPair?.sourceSide ?? "right",
      targetSide: portPair?.targetSide ?? "left",
      obstacles: sceneCardObstacles2D,
      outFanOffsetY: outFanOffsetMap.get(fanEdgeId) ?? 0,
      inFanOffsetY: inFanOffsetMap.get(fanEdgeId) ?? 0,
      prevOffsets,
    });
    wb.edgeSplineSolveCache2D.set(ctrlCacheKey, solveMemo);
    const smoothedCtrl = stepEdgeSplineOffsets2D(
      prevOffsets,
      { sx, sy, tx, ty },
      solveMemo.ctrl,
      wb.lastFrameDt,
    );
    const { c1x, c1y, c2x, c2y } = smoothedCtrl;
    wb.edgeSplineControlCache2D.set(ctrlCacheKey, {
      dC1x: smoothedCtrl.dC1x,
      dC1y: smoothedCtrl.dC1y,
      dC2x: smoothedCtrl.dC2x,
      dC2y: smoothedCtrl.dC2y,
    });

    if (
      !isEdgeHighlighted &&
      !isBezierControlPolygonVisible(sx, sy, c1x, c1y, c2x, c2y, tx, ty, viewRect2d, 24)
    ) {
      continue;
    }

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
      ctx.lineWidth = edgeStyle.ribbonWidth + edgeSalience.widthBoost2d * 2;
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
        2.8 +
        edgeSalience.widthBoost2d * 1.5 +
        smoothHighlight * 2.5 +
        (isCrossDoc ? 0.5 : 0);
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
      edgeStyle.coreWidth;
    if (isNeg) {
      ctx.setLineDash([5, 4]);
    } else if (wiEdgeToken) {
      ctx.setLineDash(wiEdgeToken.edgeDashPattern);
      ctx.lineDashOffset = -(animTick * 18);
    }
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

    // Directional Chevron on highlighted 2D splines (respecting endpoint fade profile)
    if (smoothHighlight > 0.25 && edgeTemporalPresence > 0.1) {
      const pNear = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.82);
      const pPrev = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.78);
      const tangAngle = Math.atan2(pNear.y - pPrev.y, pNear.x - pPrev.x);
      const chevLen = 4.0 + smoothHighlight * 1.6;
      ctx.save();
      ctx.globalAlpha = sampleEdgeFadeAlphaAtT(fadeProfile, 0.82);
      ctx.strokeStyle = edgeColors.endHex;
      ctx.lineWidth = 1.15 + smoothHighlight * 0.45;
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
      ctx.restore();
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

    if (
      allowParticles &&
      edgeStyle.particle === "packet" &&
      smoothParticle > 0.03 &&
      edgeTemporalPresence > 0.05
    ) {
      // `packet`: square data packets marching along the wire
      ctx.save();
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        wiEdgeToken ? wiEdgeToken.textHex : packetEdgeColors(edgeColors),
        fadeProfile,
        Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence,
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
}

/** Draws plugin `over-nodes` overlays. */
export function drawOverNodeOverlays2D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  overlayPass: WorkflowOverlayPass2D,
) {
  const { nodePos2d } = overlayPass;
  wb.pluginHost?.drawCanvasOverlays("over-nodes", {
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
