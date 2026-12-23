// Draw the current 3D wire plan, counterfactual plinths and relation labels.
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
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
import { EDGE_BUNDLE_BADGE_MIX } from "../edgeBundling.ts";
import { projectArchControls3D } from "../edgeSplines.ts";
import {
  applyRestingEdgeColorRestraint,
  createEdgeGradientOrColor,
  drawEdgeRelationMarkCpu,
  EDGE_CHEVRON_T,
  EDGE_RELATION_MARK_T,
  edgeWireDashSegments,
  edgeParticlePhaseAt,
  hexToRgba,
  isStatusTinted,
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
import { type GlEdgeInstanceInput, type GlCachedStrip, sharedCanvasEdgePass } from "../gl/edgePass.ts";
import { batchColorRgb01, getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import type { SandboxScene3D } from "./scene3d.ts";
import type { PreparedEdge3D } from "./edgeRouteCache3d.ts";
import type { SandboxEdgeRoutes3D } from "./edgeRouting3d.ts";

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

const reusableRelLabelCandidates3d: EdgeRelationLabelInput[] = [];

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
    const { depthEdges } = edgeRoutes;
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
          steady: batch ? undefined : edgeRoutes.steady,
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
