// 3D node sculptures, captions, plugin overlays and node hit boxes.
import { resolveWhatIfBranchesByPivot } from "../../../diffAndWhatIf.ts";
import { sharedSdfStudioRenderer } from "../../../sdfStudioRenderer.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import type {
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldNodeHitBox,
  WorldSourceChipHitBox,
} from "../canvasTypes.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "../detailCard/detailCardLayout.ts";
import { resolveNodeDetailCard } from "../detailCard/detailCardRenderer.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { drawNodeSandboxCaption3D } from "../nodeCaption3d.ts";
import { computeNodeCanvasLayerRank } from "../nodeRenderModel.ts";
import { drawSkeuomorphicLowPolyNodeModel } from "../sandboxProps3d.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { SandboxScene3D } from "./scene3d.ts";

/** Orders node captions, collects node world positions and draws plugin `under-nodes` overlays. */
export function drawUnderNodeOverlays3D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  scene: SandboxScene3D,
  gpuPass: SandboxGpuPass3D,
) {
  const { isNodeSelected, rig, selectedCleanId } = scene;
  const { sortedModels } = gpuPass;
  // Order caption pass so focused/selected/hovered cards always draw on the highest z-layer above overlapping cards
  const captionModels = [...sortedModels].sort((a, b) => {
    const aClean = a[1].node.node_id.replace(/^#/, "");
    const bClean = b[1].node.node_id.replace(/^#/, "");
    const rankA = computeNodeCanvasLayerRank({
      isSelectable: a[1].isSelectable,
      isOtherDoc: a[1].isDimmedOtherDoc,
      isSelected: a[1].isSelectable && isNodeSelected(aClean),
      isFocused: a[1].isSelectable && aClean === selectedCleanId,
      isHovered: a[1].isSelectable && aClean === wb.hoveredNodeId,
      isHighlightedEntity: Boolean(
        a[1].isSelectable &&
          wb.SNAP?.highlighted_entity &&
          a[1].node.content.includes(wb.SNAP.highlighted_entity),
      ),
      inSpotlight: a[1].inSpotlight,
      expandMix: a[1].expandMix,
      spotMix: a[1].spotMix,
    });
    const rankB = computeNodeCanvasLayerRank({
      isSelectable: b[1].isSelectable,
      isOtherDoc: b[1].isDimmedOtherDoc,
      isSelected: b[1].isSelectable && isNodeSelected(bClean),
      isFocused: b[1].isSelectable && bClean === selectedCleanId,
      isHovered: b[1].isSelectable && bClean === wb.hoveredNodeId,
      isHighlightedEntity: Boolean(
        b[1].isSelectable &&
          wb.SNAP?.highlighted_entity &&
          b[1].node.content.includes(wb.SNAP.highlighted_entity),
      ),
      inSpotlight: b[1].inSpotlight,
      expandMix: b[1].expandMix,
      spotMix: b[1].spotMix,
    });
    return rankA - rankB || b[1].depth - a[1].depth;
  });
  const nodePos3d = new Map<string, { wx: number; wy: number; wz: number }>();
  for (const [, item] of captionModels) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    if (!nodePos3d.has(cleanId) || item.node.branch_id === "main") {
      nodePos3d.set(cleanId, { wx: item.wx, wy: item.wy, wz: item.wz });
    }
  }
  wb.pluginHost?.drawCanvasOverlays("under-nodes", {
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
  const { isNodeSelected, rig, spotlightSet } = scene;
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
  const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
    snap.overview.branches ?? [],
    snap.overview.what_if_details,
    snap.scene.nodes,
  ).byPivotNodeId;

  for (const [, item] of captionModels) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isDimmedOtherDoc;
    const isEmphasized =
      !isOtherDoc &&
      (isNodeSelected(cleanId) ||
        wb.hoveredNodeId === cleanId ||
        item.temporalPulse > 0.28 ||
        (Boolean(spotlightSet) && item.inSpotlight));
    const isHighlightedEntity =
      !isOtherDoc &&
      Boolean(snap.highlighted_entity && item.node.content.includes(snap.highlighted_entity));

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
      );
    }

    ctx.restore();
  }
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedCardRelationHitBoxes = nextCardRelationHitBoxes;
  wb.renderedCardTooltipHitBoxes = nextCardTooltipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;
}

/** Draws plugin `over-nodes` overlays. */
export function drawOverNodeOverlays3D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  animTick: number,
  scene: SandboxScene3D,
  captionPass: SandboxCaptionPass3D,
) {
  const { rig } = scene;
  const { nodePos3d } = captionPass;
  wb.pluginHost?.drawCanvasOverlays("over-nodes", {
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
