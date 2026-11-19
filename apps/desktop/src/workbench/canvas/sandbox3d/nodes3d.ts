// 3D node sculptures, captions, plugin overlays and node hit boxes.
import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import type {
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldNodeHitBox,
  WorldSourceChipHitBox,
} from "../canvasTypes.ts";
import { NO_NODE_DECORATORS } from "../captionDecorations3d.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "../detailCard/detailCardLayout.ts";
import { resolveNodeDetailCard } from "../detailCard/detailCardRenderer.ts";
import { orderItemsByCanvasLayerRank } from "../drawOrder.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { sharedCanvasOverlayTexturePass } from "../gl/overlayTexturePass.ts";
import { drawNodeSandboxCaption3D } from "../nodeCaption3d.ts";
import { drawSkeuomorphicLowPolyNodeModel } from "../sandboxProps3d.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { SandboxScene3D } from "./scene3d.ts";

const reusableNodePos3d = new Map<string, { wx: number; wy: number; wz: number }>();

/** Orders node captions, collects node world positions and draws plugin `under-nodes` overlays. */
export function drawUnderNodeOverlays3D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
  viewportW = 1280,
  viewportH = 800,
) {
  const { isNodeSelected, rig, selectedCleanId } = scene;
  const { sortedModels, visibleModels } = gpuPass;
  // Order caption pass so focused/selected/hovered cards always draw on the highest z-layer above overlapping cards
  const captionModels = orderItemsByCanvasLayerRank(visibleModels, ([, entry]) => {
    const cleanId = entry.cleanId;
    return {
      isSelectable: entry.isSelectable,
      isOtherDoc: entry.isDimmedOtherDoc,
      isSelected: entry.isSelectable && isNodeSelected(cleanId),
      isFocused: entry.isSelectable && cleanId === selectedCleanId,
      isHovered: entry.isSelectable && cleanId === wb.hoveredNodeId,
      isHighlightedEntity: entry.isSelectable && entry.meta.inHighlightedEntity,
      inSpotlight: entry.inSpotlight,
      expandMix: entry.expandMix,
      spotMix: entry.spotMix,
      depth: entry.depth,
    };
  });
  const nodePos3d = reusableNodePos3d;
  if (wb.pluginHost && wb.pluginHost.hasCanvasOverlays()) {
    nodePos3d.clear();
    for (let i = 0; i < sortedModels.length; i++) {
      const item = sortedModels[i][1];
      const cleanId = item.cleanId;
      if (!nodePos3d.has(cleanId) || item.node.branch_id === "main") {
        nodePos3d.set(cleanId, { wx: item.wx, wy: item.wy, wz: item.wz });
      }
    }
    sharedCanvasOverlayTexturePass.drawUnderNodeOverlays({
      snap,
      fallbackCtx: ctx,
      mode: "3d",
      animTick,
      viewportW,
      viewportH,
      nodePositions: nodePos3d,
      projectPoint: (wx, wy, wz = 0) => rig.projectPoint(wx, wy, wz),
    });
  }
  return { captionModels, nodePos3d };
}

export type SandboxCaptionPass3D = ReturnType<typeof drawUnderNodeOverlays3D>;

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
  const { isNodeSelected, rig, spotlightSet, whatIfByPivotMap } = scene;
  const {
    nextPluginChipHitBoxes,
    nextSwimlaneHeaderHitBoxes,
    nextWhatIfChipHitBoxes,
    sdfScene,
  } = gpuPass;
  const { captionModels } = captionPass;
  // ── Layer 3: GPU Per-Pixel SDF Raymarched 3D Sculptures + Smoothly Expanding Full-Info Captions ──
  const gpuNodesRendered = sharedSdfStudioRenderer.renderNodesPass(ctx, sdfScene);
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const nextCardRelationHitBoxes: WorldCardRelationHitBox[] = [];
  const nextCardTooltipHitBoxes: WorldCardTooltipHitBox[] = [];
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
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
    sharedCanvasGlyphPass.flush(gl, flushParams);
  };
  let flushedBackgroundRestCaptions = false;
  // Validate the decorator cache once for the whole pass (PIT-27)
  const resolveNodeDecorators = wb.pluginHost?.createNodeDecoratorResolver() ?? NO_NODE_DECORATORS;

  for (const [, item] of captionModels) {
    const cleanId = item.cleanId;
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isDimmedOtherDoc;
    const isEmphasized =
      !isOtherDoc &&
      (isNodeSelected(cleanId) ||
        wb.hoveredNodeId === cleanId ||
        item.temporalPulse > 0.28 ||
        (Boolean(spotlightSet) && item.inSpotlight));
    const isHighlightedEntity = !isOtherDoc && item.meta.inHighlightedEntity;
    if (gl && (isEmphasized || isHighlightedEntity) && !flushedBackgroundRestCaptions) {
      flushGlCaptionBatch();
      flushedBackgroundRestCaptions = true;
    }

    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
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
    const sculptureHalfW = 28 * item.scale3d;
    const sculptureTopY = Math.min(item.roofY, item.topY - 26 * item.scale3d) - 6;
    const hitMinX = Math.min(item.topX - sculptureHalfW, clampedCard.centerX - estCardW * 0.5);
    const hitMaxX = Math.max(item.topX + sculptureHalfW, clampedCard.centerX + estCardW * 0.5);
    const hitMinY = Math.min(sculptureTopY, clampedCard.topY);
    const hitMaxY = Math.max(item.topY + 36, clampedCard.topY + estCardH);

    if (item.temporalPresence > 0.45) {
      nextHitBoxes.push({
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
      });
    }

    ctx.save();
    // Apply the exact same unified visualOpacity used by the 3D SDF sculpture pass above
    ctx.globalAlpha = item.visualOpacity;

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
      );
    } else {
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
      );
    }

    ctx.restore();
  }
  flushGlCaptionBatch();
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedCardRelationHitBoxes = nextCardRelationHitBoxes;
  wb.renderedCardTooltipHitBoxes = nextCardTooltipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;
  return { visibleNodeCount: captionModels.length };
}

/** Draws plugin `over-nodes` overlays. */
export function drawOverNodeOverlays3D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  scene: SandboxScene3D,
  captionPass: SandboxCaptionPass3D,
) {
  if (!wb.pluginHost?.hasCanvasOverlays("over-nodes")) return;
  const { rig } = scene;
  const { nodePos3d } = captionPass;
  wb.pluginHost.drawCanvasOverlays("over-nodes", {
    ctx,
    mode: "3d",
    zoom: wb.zoom,
    panX: wb.panX,
    panY: wb.panY,
    animTick,
    snapshot: snap,
    nodePositions: nodePos3d,
    projectPoint: (wx, wy, wz = 0) => rig.projectPoint(wx, wy, wz),
  });
}
