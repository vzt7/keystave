// 3D what-if plinth rings, elevated edge arches and their routing.
import { shouldShowNodeInBranchView } from "../../../diffAndWhatIf.ts";
import { wb } from "../../core/state.ts";
import type { EdgeCurveLayout, RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { SculptureObstacle3D } from "../canvasTypes.ts";
import { drawRoundedRect, evalCubicBezier, lerpHexColor } from "../drawPrimitives.ts";
import { compute3DElevatedArchSpline } from "../edgeSplines.ts";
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
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { isBezierControlPolygonVisible, isEdgeSpanRoughlyVisible } from "../viewCulling.ts";
import type { SandboxScene3D } from "./scene3d.ts";

/** Draws the dashed counterfactual plinth rings under `what-if/*` sculptures. */
export function drawWhatIfPlinthRings3D(
  ctx: CanvasRenderingContext2D,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
) {
  const { isoProject } = scene;
  const { visibleModels } = gpuPass;
  // Draw Dashed 3D Counterfactual Plinth Ring on slab floor beneath visible `what-if/*` sculptures
  for (const [, item] of visibleModels) {
    if (!item.node.branch_id || item.node.branch_id === "main" || item.temporalPresence < 0.15) {
      continue;
    }
    const wiToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const rWorld = 30 * item.scale3d;
    ctx.save();
    ctx.globalAlpha =
      (item.isSelectable ? 0.68 + item.emphMix * 0.30 : 0.22) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;
    ctx.strokeStyle = wiToken.accentHex;
    ctx.lineWidth = 1.25 + item.emphMix * 0.55;
    ctx.setLineDash([5, 3.5]);
    ctx.beginPath();
    for (let sIdx = 0; sIdx <= 24; sIdx++) {
      const ang = (sIdx / 24) * Math.PI * 2;
      const pt = isoProject(
        item.wx + Math.cos(ang) * rWorld,
        item.wy + Math.sin(ang) * rWorld,
        1.5,
      );
      if (sIdx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
}

/** Collects sculpture obstacles and prepares this frame's edges in draw order. */
export function routeSandboxEdges3D(
  snap: RuntimeSnapshot,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
) {
  const {
    filteredScene3d,
    hasSelection,
    isNodeSelected,
    sandboxNodes,
    selectedCleanId,
    spotlightSet,
  } = scene;
  const { canvasRect3d, sortedModels } = gpuPass;
  // ── Layer 2: Shadowless 3D Causal Light-Threads (无地面投影 · 纯净悬空流光能量弧) ──
  const sceneSculptureObstacles3D: SculptureObstacle3D[] = sortedModels
    .filter(([, item]) => item.temporalPresence >= 0.15)
    .map(([, item]) => ({
      id: item.cleanId,
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      scale3d: item.scale3d,
    }));

  const effectiveSelectedCount3d =
    wb.selectedNodeIds.size > 0 ? wb.selectedNodeIds.size : selectedCleanId ? 1 : 0;
  const preparedEdges3d: Array<{
    edgeIdx: number;
    drawRank: number;
    e: EdgeCurveLayout;
    s: NonNullable<ReturnType<typeof sandboxNodes.get>>;
    tNode: NonNullable<ReturnType<typeof sandboxNodes.get>>;
    sClean: string;
    tClean: string;
    isEdgeOutsideActiveFile: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: ReturnType<typeof computeEdgeWeightSalience>;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
  }> = [];

  let rawEdgeIdx = 0;
  for (const e of filteredScene3d.renderableEdges) {
    rawEdgeIdx++;
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, snap.active_branch_id, wb.showAllWhatIfBranches) &&
      !sandboxNodes.has(`${sClean}::${e.branch_id}`) &&
      !sandboxNodes.has(`${tClean}::${e.branch_id}`)
    ) {
      continue;
    }
    const s = sandboxNodes.get(`${sClean}::${e.branch_id}`) ?? sandboxNodes.get(sClean);
    const tNode = sandboxNodes.get(`${tClean}::${e.branch_id}`) ?? sandboxNodes.get(tClean);
    if (!s || !tNode) continue;

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const isWhatIf = e.branch_id !== "main";
    const wiEdgeToken = isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isEdgeOutsideActiveFile =
      wb.canvasScope === "file" && (!s.isSelectable || !tNode.isSelectable);
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && sClean === wb.hoveredNodeId;
    const isTargetHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && tClean === wb.hoveredNodeId;

    const edgeSalience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
    const edgeKey = `3d::${sClean}->${tClean}::${e.branch_id}`;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "3d",
      isDimmedOtherDoc: isEdgeOutsideActiveFile,
      hasSelection,
      selectedCount: effectiveSelectedCount3d,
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
      const spanDist = Math.hypot(tNode.roofX - s.roofX, tNode.roofY - s.roofY);
      const archMargin = Math.max(128, spanDist * 0.42);
      if (
        !isEdgeSpanRoughlyVisible(s.roofX, s.roofY, tNode.roofX, tNode.roofY, canvasRect3d, archMargin)
      ) {
        continue;
      }
    }

    preparedEdges3d.push({
      edgeIdx: rawEdgeIdx,
      drawRank: edgeProfile.drawRank,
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
    });
  }

  // Sort 3D elevated arch edges so highlighted incident arches draw above dimmed background arches
  preparedEdges3d.sort((a, b) => a.drawRank - b.drawRank || a.edgeIdx - b.edgeIdx);
  return { canvasRect3d, preparedEdges3d, sceneSculptureObstacles3D };
}

export type SandboxEdgeRoutes3D = ReturnType<typeof routeSandboxEdges3D>;

/** Draws the prepared edges as elevated 3D arches. */
export function drawSandboxEdges3D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  scene: SandboxScene3D,
  edgeRoutes: SandboxEdgeRoutes3D,
) {
  const { isoProject } = scene;
  const { canvasRect3d, preparedEdges3d, sceneSculptureObstacles3D } = edgeRoutes;
  for (const item of preparedEdges3d) {
    const {
      edgeIdx,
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
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;
    const { edgeStyle } = frame;
    const isEdgeHighlighted = smoothHighlight > 0.22;
    const edgeLodTier = resolveEdgeLodTier(wb.zoom, isEdgeHighlighted);

    const edgeColors = resolveEdgeEndpointColors({
      mainlineAccentHex: frame.blend("accent.primary"),
      isDimmed: isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
    });
    const pipeColor = edgeColors.midHex;

    // Pure Elevated 3D World-Space Arch Spline between Sculpture Crowns (roofX, roofY) — Zero Ground Projection & Zero Intermediate Sculpture Pierce!
    const startX = s.roofX;
    const startY = s.roofY;
    const endX = tNode.roofX;
    const endY = tNode.roofY;
    const ctrlCacheKey3D = `${snap.active_project_id ?? "default"}::${edgeKey}`;
    const prevArch3D = wb.edgeSplineControlCache3D.get(ctrlCacheKey3D);
    const roofSpline = compute3DElevatedArchSpline({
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
      obstacles3d: sceneSculptureObstacles3D,
      prevState: prevArch3D,
      dtSeconds: wb.lastFrameDt,
      projectPoint: (wx, wy, wz) => isoProject(wx, wy, wz),
    });
    wb.edgeSplineControlCache3D.set(ctrlCacheKey3D, {
      archLiftZ: roofSpline.archLiftZ,
      lateralShift: roofSpline.lateralShift,
    });

    if (
      !isEdgeHighlighted &&
      !isBezierControlPolygonVisible(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        canvasRect3d,
        24,
      )
    ) {
      continue;
    }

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
      ctx.lineWidth = edgeStyle.ribbonWidth + edgeSalience.widthBoost3d * 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(roofSpline.c1x, roofSpline.c1y, roofSpline.c2x, roofSpline.c2y, endX, endY);
      ctx.stroke();
    }

    // Pass 1: Soft Optical Bloom Halo (fades out toward unhighlighted endpoint)
    if (edgeLodTier === "full") {
      ctx.globalAlpha = 1.0;
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        startX,
        startY,
        endX,
        endY,
        edgeColors,
        fadeProfile,
        0.18 + smoothHighlight * 0.10,
      );
      ctx.lineWidth =
        2.3 + edgeSalience.widthBoost3d * 1.6 + smoothHighlight * 2.5 + (isCrossDoc ? 0.6 : 0);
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
        ? hexToRgba(pipeColor, fadeProfile.midAlpha * 0.82)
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
      (1.1 + edgeSalience.widthBoost3d + smoothHighlight * 0.90 + (isCrossDoc ? 0.25 : 0)) *
      edgeStyle.coreWidth;
    if (isNeg) {
      ctx.setLineDash([6, 4]);
      ctx.lineDashOffset = -(animTick * 22);
    } else if (wiEdgeToken) {
      ctx.setLineDash(wiEdgeToken.edgeDashPattern);
      ctx.lineDashOffset = -(animTick * 18);
    }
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
    const allowParticles = edgeLodTier === "full" || isEdgeHighlighted;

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
    if (smoothHighlight > 0.20 && edgeTemporalPresence > 0.1) {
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

      if (smoothHighlight > 0.56) {
        const mid = evalCubicBezier(
          startX,
          startY,
          roofSpline.c1x,
          roofSpline.c1y,
          roofSpline.c2x,
          roofSpline.c2y,
          endX,
          endY,
          0.5,
        );
        const relLabel = isNeg
          ? `! ${e.relation}`
          : wiEdgeToken
            ? `⑂ ${e.relation}`
            : e.relation;
        const midWeight =
          fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
        ctx.save();
        ctx.globalAlpha =
          Math.min(0.95, (smoothHighlight - 0.56) * 2.2) * edgeTemporalPresence * midWeight;
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const tw = ctx.measureText(relLabel).width + 10;
        ctx.fillStyle = "rgba(10, 14, 26, 0.90)";
        ctx.strokeStyle = pipeColor;
        ctx.lineWidth = 0.95;
        drawRoundedRect(ctx, mid.x - tw * 0.5, mid.y - 7, tw, 14, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#F1F5F9";
        ctx.fillText(relLabel, mid.x - tw * 0.5 + 5, mid.y + 2.8);
        ctx.restore();
      }
    }

    // Pass 4a: `packet` edge style, square data packets marching along the wire
    if (
      allowParticles &&
      edgeStyle.particle === "packet" &&
      smoothParticle > 0.03 &&
      edgeTemporalPresence > 0.05
    ) {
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
        Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence,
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
}
