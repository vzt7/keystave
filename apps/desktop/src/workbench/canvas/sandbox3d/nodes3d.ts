// 3D node sculptures, captions and node hit boxes.
import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import type { WhatIfBranchDetail } from "../../../types.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import type {
  WorldCardEntityHitBox,
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldNodeHitBox,
  WorldSourceChipHitBox,
} from "../canvasTypes.ts";
import {
  type Caption3DDeclutterCandidate,
  computeCaptionDepthAlpha3D,
  selectVisibleRestingCaptions3D,
} from "../captionDeclutter3d.ts";
import { NO_NODE_DECORATORS } from "../captionDecorations3d.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "../detailCard/detailCardLayout.ts";
import { resolveNodeDetailCard } from "../detailCard/detailCardRenderer.ts";
import { orderItemsByCanvasLayerRank } from "../drawOrder.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { sharedCanvasAvatarPass } from "../gl/avatarPass.ts";
import { sharedCanvasHdrBloomPass } from "../gl/bloomPass.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { resolve3DCaptionLodTier, stepLodDetailAlphas } from "../lod.ts";
import { drawNodeSandboxCaption3D } from "../nodeCaption3d.ts";
import { drawSkeuomorphicLowPolyNodeModel } from "../sandboxProps3d.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { SandboxScene3D } from "./scene3d.ts";

const reusableDeclutterCandidates3d: Caption3DDeclutterCandidate[] = [];

/** Orders node captions so focused/selected/hovered cards draw above overlapping cards. */
export function orderSandboxCaptions3D(
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
) {
  const { focusedKey } = scene;
  const { visibleModels } = gpuPass;
  const captionModels = orderItemsByCanvasLayerRank(visibleModels, ([, entry]) => {
    const selectionKey = entry.meta.selectionKey;
    return {
      isSelectable: entry.isSelectable,
      isOtherDoc: entry.isDimmedOtherDoc,
      isSelected: entry.isSelectable && entry.selectionMember,
      isFocused: entry.isSelectable && selectionKey === focusedKey,
      isHovered: entry.isSelectable && selectionKey === wb.hoveredNodeId,
      isHighlightedEntity: entry.isHighlightedEntity,
      inSpotlight: entry.inSpotlight,
      expandMix: entry.expandMix,
      spotMix: entry.spotMix,
      depth: entry.depth,
    };
  });
  return { captionModels };
}

export type SandboxCaptionPass3D = ReturnType<typeof orderSandboxCaptions3D>;

/** Renders the GPU sculpture pass, node models and captions; publishes node / chip / swimlane hit boxes. */
export function drawSandboxNodes3D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  viewportW: number,
  viewportH: number,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
  captionPass: SandboxCaptionPass3D,
) {
  const { rig, spotlightSet, whatIfByPivotMap } = scene;
  const {
    nextPluginChipHitBoxes,
    nextSwimlaneHeaderHitBoxes,
    nextWhatIfChipHitBoxes,
    sdfScene,
  } = gpuPass;
  const { captionModels } = captionPass;
  const noBranches: WhatIfBranchDetail[] = [];
  // ── Layer 3: GPU Per-Pixel SDF Raymarched 3D Sculptures + Selective HDR Bloom Resolve ──
  const gpuNodesRendered = sharedSdfStudioRenderer.renderNodesPass(ctx, sdfScene);
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  // Resolve the RGBA16F HDR world buffer + Dual-Kawase Bloom BEFORE floating captions/pills draw,
  // keeping typography 100% razor-sharp while emissive lenses and causal pulses radiate true optical bloom.
  sharedCanvasHdrBloomPass.resolveHdrScene(gl, { bloomIntensity: 0.34 });
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const nextCardRelationHitBoxes: WorldCardRelationHitBox[] = [];
  const nextCardEntityHitBoxes: WorldCardEntityHitBox[] = [];
  const nextCardTooltipHitBoxes: WorldCardTooltipHitBox[] = [];
  const flushGlCaptionBatch = () => {
    if (!gl) return;
    const dpr = sdfScene.dpr || 1;
    const flushParams = {
      viewportW,
      viewportH,
      pixelWidth: sdfScene.pixelWidth,
      pixelHeight: sdfScene.pixelHeight,
      dpr,
      panX: sdfScene.panX,
      panY: sdfScene.panY,
      zoom: sdfScene.zoom,
    };
    sharedCanvasCardPass2D.flush(gl, flushParams);
    sharedCanvasAvatarPass.flush(gl, flushParams);
    sharedCanvasGlyphPass.flush(gl, flushParams);
  };
  let flushedBackgroundRestCaptions = false;
  // Validate the decorator cache once for the whole pass (PIT-27)
  const resolveNodeDecorators = wb.pluginHost?.createNodeDecoratorResolver() ?? NO_NODE_DECORATORS;

  // Compute screen-space non-overlapping resting 3D captions + depth bounds once per frame
  reusableDeclutterCandidates3d.length = 0;
  // Keep the fade-out on the way to the overview. Once both groups have
  // disappeared, only forced labels need decluttering or card hit geometry.
  const hideRestingCaptions = gpuNodesRendered && resolve3DCaptionLodTier(wb.zoom, 1) === "minimal" &&
    stepLodDetailAlphas("caption-3d::base", "minimal", wb.lastFrameDt).reducedAlpha <= 0.01 &&
    stepLodDetailAlphas("caption-3d::hub", "minimal", wb.lastFrameDt).reducedAlpha <= 0.01;
  let minCaptionDepth = Number.POSITIVE_INFINITY;
  let maxCaptionDepth = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < captionModels.length; i++) {
    const item = captionModels[i]![1];
    if (item.depth < minCaptionDepth) minCaptionDepth = item.depth;
    if (item.depth > maxCaptionDepth) maxCaptionDepth = item.depth;
    const isOtherDoc = item.isDimmedOtherDoc;
    const isForceKeep =
      !isOtherDoc &&
      (item.selectionMember ||
        wb.hoveredNodeId === item.meta.selectionKey ||
        item.expandMix > 0.01 ||
        item.isHighlightedEntity ||
        item.temporalPulse > 0.28 ||
        (Boolean(spotlightSet) && item.inSpotlight) ||
        (Boolean(wb.hoveredTerritoryHeaderId || wb.activelyDraggedSwimlaneKey) &&
          item.inSpotlight === true));
    if (hideRestingCaptions && !isForceKeep) continue;
    const estW = Math.min(138, Math.max(76, 86 + item.nodeWeight * 28));
    const estH = Math.round(20.5 + item.nodeWeight * 2.0);
    reusableDeclutterCandidates3d.push({
      cleanId: item.meta.selectionKey,
      topX: item.topX,
      topY: item.topY,
      depth: item.depth,
      nodeWeight: item.nodeWeight,
      nodeClass: item.node.class,
      effectiveStatus: item.effectiveStatus,
      isWhatIf: item.node.branch_id !== "main",
      isOtherDoc,
      forceKeep: isForceKeep,
      estWidth: estW,
      estHeight: estH,
    });
  }
  const visibleRestingCaptions = selectVisibleRestingCaptions3D(reusableDeclutterCandidates3d, wb.zoom);
  const captionDepthSpan = Math.max(120, maxCaptionDepth - minCaptionDepth);

  for (const [, item] of captionModels) {
    const cleanId = item.cleanId;
    const isOtherDoc = item.isDimmedOtherDoc;
    const isEmphasized =
      !isOtherDoc &&
      (item.selectionMember ||
        wb.hoveredNodeId === item.meta.selectionKey ||
        item.temporalPulse > 0.28 ||
        (Boolean(spotlightSet) && item.inSpotlight));
    const isHighlightedEntity = item.isHighlightedEntity;
    if (gl && (isEmphasized || isHighlightedEntity) && !flushedBackgroundRestCaptions) {
      flushGlCaptionBatch();
      flushedBackgroundRestCaptions = true;
    }

    const showCaptionPill = visibleRestingCaptions.has(item.meta.selectionKey);
    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
    const sculptureOnly = gpuNodesRendered && !showCaptionPill && smoothExpand <= 0.01;
    // Unlabelled sculptures keep the same world-space hit box across zooms.
    // Placement invalidates it on any change to the projected geometry.
    if (sculptureOnly) {
      if (item.temporalPresence <= 0.45) continue;
      const hit = item.sculptureHit;
      if (hit && hit.isActiveDoc === item.isActiveDoc && hit.isSelectable === item.isSelectable) {
        nextHitBoxes.push(hit);
        continue;
      }
    }
    const pivotBranches = !sculptureOnly && item.node.branch_id === "main"
      ? (whatIfByPivotMap.get(cleanId) ?? noBranches) : noBranches;
    const sculptureHalfW = 28 * item.scale3d;
    const sculptureTopY = Math.min(item.roofY, item.topY - 26 * item.scale3d) - 6;
    let hitMinX = item.topX - sculptureHalfW;
    let hitMaxX = item.topX + sculptureHalfW;
    let hitMinY = sculptureTopY;
    let hitMaxY = item.topY + 20;
    if (showCaptionPill) {
      const localScale = computeAdaptiveDetailCardScale(wb.zoom, smoothExpand);
      const estCard =
        smoothExpand > 0.01
          ? resolveNodeDetailCard(ctx, item.node, item.effectiveStatus, pivotBranches)
          : null;
      const smoothInspect = item.inspectMix * item.inspectMix * (3 - 2 * item.inspectMix);
      const estPlateTargetH = estCard ? interpolateDetailCardHeight(estCard.layout, smoothInspect) : 21;
      const estCardW = (132 + (DETAIL_CARD_WIDTH - 132) * smoothExpand) * localScale;
      const estCardH = (21 + (estPlateTargetH - 21) * smoothExpand) * localScale;
      const clampedCard = clampExpandedCardBoxInWorld(
        item.topX,
        item.topY + 13,
        estCardW,
        estCardH,
        smoothExpand,
        viewportW,
        viewportH,
      );
      hitMinX = Math.min(hitMinX, clampedCard.centerX - estCardW * 0.5);
      hitMaxX = Math.max(hitMaxX, clampedCard.centerX + estCardW * 0.5);
      hitMinY = Math.min(hitMinY, clampedCard.topY);
      hitMaxY = Math.max(item.topY + 36, clampedCard.topY + estCardH);
    }

    if (item.temporalPresence > 0.45) {
      const hit = {
        node_id: cleanId,
        branch_id: item.node.branch_id,
        case_id: item.node.case_id,
        line_number: item.node.line_number,
        nodeWx: item.wx,
        nodeWy: item.wy,
        nodeWz: item.wz,
        wx: hitMinX,
        wy: hitMinY,
        ww: hitMaxX - hitMinX,
        wh: hitMaxY - hitMinY,
        isActiveDoc: item.isActiveDoc,
        isSelectable: item.isSelectable,
      };
      nextHitBoxes.push(hit);
      if (sculptureOnly) item.sculptureHit = hit;
    }

    if (sculptureOnly) {
      continue;
    }

    const isFocusedOrAlert =
      isEmphasized ||
      isHighlightedEntity ||
      item.effectiveStatus === "falsified" ||
      item.effectiveStatus === "stale";
    const depthCaptionAlpha = computeCaptionDepthAlpha3D(
      item.depth,
      minCaptionDepth,
      captionDepthSpan,
      isFocusedOrAlert,
    );
    const effectiveCaptionOpacity = item.visualOpacity * depthCaptionAlpha;

    ctx.save();
    // Apply unified visualOpacity + front-to-back 3D depth cueing
    ctx.globalAlpha = effectiveCaptionOpacity;

    if (!gpuNodesRendered) {
      drawSkeuomorphicLowPolyNodeModel(
        ctx,
        rig,
        frame,
        item,
        cleanId,
        isEmphasized,
        isHighlightedEntity,
        animTick,
        isOtherDoc,
        viewportW,
        viewportH,
        nextSourceChipHitBoxes,
        pivotBranches,
        nextWhatIfChipHitBoxes,
        nextPluginChipHitBoxes,
        nextCardRelationHitBoxes,
        nextCardTooltipHitBoxes,
        resolveNodeDecorators,
        nextCardEntityHitBoxes,
        scene.activeEntitySpotlightName,
      );
    } else {
      const prevVisualOpacity = item.visualOpacity;
      item.visualOpacity = effectiveCaptionOpacity;
      drawNodeSandboxCaption3D(
        ctx,
        frame,
        item,
        cleanId,
        isEmphasized,
        isHighlightedEntity,
        isOtherDoc,
        viewportW,
        viewportH,
        nextSourceChipHitBoxes,
        pivotBranches,
        nextWhatIfChipHitBoxes,
        nextPluginChipHitBoxes,
        nextCardRelationHitBoxes,
        nextCardTooltipHitBoxes,
        resolveNodeDecorators,
        nextCardEntityHitBoxes,
        scene.activeEntitySpotlightName,
      );
      item.visualOpacity = prevVisualOpacity;
    }

    ctx.restore();
  }
  flushGlCaptionBatch();
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedCardRelationHitBoxes = nextCardRelationHitBoxes;
  wb.renderedCardEntityHitBoxes = nextCardEntityHitBoxes;
  wb.renderedCardTooltipHitBoxes = nextCardTooltipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;
  return { visibleNodeCount: captionModels.length };
}
