// 3D SDF sculpture inputs and the GPU backdrop / territory slab passes.
import {
  encodeSculptureCode,
  resolveSculptureStatusForm,
  selectNodeMeshArchetype,
} from "../../../sdf/nodeForms.ts";
import {
  type SdfNodeSculptureInput,
  type SdfTerritorySlabInput,
  sharedSdfStudioRenderer,
} from "../../../sdfStudioRenderer.ts";
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import type {
  WorldPluginChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { computeNodeAnimPhase } from "../drawPrimitives.ts";
import { type FrameTheme, sdfStyleInputs } from "../theme/frameTheme.ts";
import {
  computeVisibleCanvasRect3D,
  is3DNodeVisible,
  shouldKeepNodeUnculled,
} from "../viewCulling.ts";
import { liveSandboxSceneReach3D } from "../sandboxProjection.ts";
import {
  buildDenseNodeRenderOrderIndices,
  DENSE_EDGE_INTERACTION_BUDGET,
  resolveDenseNodeRenderStride3D,
} from "../lod.ts";
import type { SandboxScene3D } from "./scene3d.ts";
import type { SandboxTerritoryLayout3D } from "./territories3d.ts";

/** Builds the SDF slab and sculpture inputs, then renders the backdrop and territory slab passes. */
export function renderSandboxGpuBase3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  viewportW: number,
  viewportH: number,
  scene: SandboxScene3D,
  territoryLayout: SandboxTerritoryLayout3D,
  activelyDraggedNodeId: string | null = null,
) {
  const { isNodeSelected, primarySandboxEntries, rig, selectedCleanId, spotlightSet } = scene;
  const { preparedTerritories } = territoryLayout;
  const canvasRect3d = computeVisibleCanvasRect3D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  const denseNodeRenderStride3d = resolveDenseNodeRenderStride3D(
    primarySandboxEntries.length,
    wb.zoom,
  );
  const denseNodeOrderIndices3d =
    denseNodeRenderStride3d > 1
      ? buildDenseNodeRenderOrderIndices(
          primarySandboxEntries.length,
          denseNodeRenderStride3d,
          (nodeIdx) => {
            const pair = primarySandboxEntries[nodeIdx];
            if (!pair) return false;
            const item = pair[1];
            const cleanId = item.cleanId;
            if (item.isDimmedOtherDoc) return false;
            return Boolean(
              isNodeSelected(cleanId) ||
                wb.hoveredNodeId === cleanId ||
                selectedCleanId === cleanId ||
                item.isHighlightedEntity ||
                item.expandMix > 0.01 ||
                item.temporalPulse > 0.28 ||
                (spotlightSet && item.inSpotlight),
            );
          },
          DENSE_EDGE_INTERACTION_BUDGET,
        )
      : null;
  const nodeRenderEntries3d = denseNodeOrderIndices3d
    ? denseNodeOrderIndices3d.map((idx) => primarySandboxEntries[idx]!).filter(Boolean)
    : primarySandboxEntries;
  // Filter visible 3D node models first, then depth-sort only the visible subset
  const sortedModels = nodeRenderEntries3d;
  const visibleModels = nodeRenderEntries3d
    .filter(([, item]) => {
      if (item.temporalPresence < 0.012) {
        return false;
      }
      const cleanId = item.cleanId;
      const isOtherDoc = item.isDimmedOtherDoc;
      const forceKeep = shouldKeepNodeUnculled({
        isSelected: !isOtherDoc && isNodeSelected(cleanId),
        isHovered: !isOtherDoc && wb.hoveredNodeId === cleanId,
        isFocused: !isOtherDoc && cleanId === selectedCleanId,
        expandMix: item.expandMix,
        isActivelyDragged: activelyDraggedNodeId === cleanId,
      });
      return is3DNodeVisible(rig, item, canvasRect3d, undefined, forceKeep);
    })
    .sort((a, b) => b[1].depth - a[1].depth);

  const hexToRgb01 = (hex: string): [number, number, number] => {
    const c = hex.replace("#", "").trim();
    if (c.length !== 6) return [0.06, 0.73, 0.51];
    return [
      parseInt(c.slice(0, 2), 16) / 255,
      parseInt(c.slice(2, 4), 16) / 255,
      parseInt(c.slice(4, 6), 16) / 255,
    ];
  };

  const sdfSlabs: SdfTerritorySlabInput[] = preparedTerritories.map((t) => ({
    minX: t.smoothBnd.minX,
    minY: t.smoothBnd.minY,
    maxX: t.clampedMaxX,
    maxY: t.clampedMaxY,
    isPrinciple: t.bnd.info.kind === "principle",
    focusAlpha: t.focusAlpha,
    isDimmed: t.isDimmed,
  }));

  const sdfNodes: SdfNodeSculptureInput[] = visibleModels.map(([, item]) => {
    const cleanId = item.cleanId;
    const isOtherDoc = item.isDimmedOtherDoc;
    const branchAlpha = item.branchFocus.alphaMultiplier;
    const archetypeCode = encodeSculptureCode(
      selectNodeMeshArchetype(item.node.mesh_shape, item.node.class || item.node.rank),
      resolveSculptureStatusForm(item.effectiveStatus),
    );
    const accentHex = isOtherDoc ? "#52525B" : item.smoothAccent;
    return {
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      archetypeCode,
      statusRgb: hexToRgb01(accentHex),
      isFocused: !isOtherDoc && isNodeSelected(cleanId),
      isHovered: !isOtherDoc && wb.hoveredNodeId === cleanId,
      isStale: item.effectiveStatus === "stale",
      inSpotlight: !isOtherDoc ? item.inSpotlight && branchAlpha >= 0.55 : false,
      emphasisMix: !isOtherDoc
        ? Math.max(item.emphMix, item.nodeWeight * 0.08) * item.temporalPresence * branchAlpha
        : 0.0,
      spotlightMix: !isOtherDoc ? item.spotMix * item.temporalPresence * branchAlpha : 0.0,
      opacity: item.visualOpacity,
      sculptureScale: item.scale3d,
      isDimmed: isOtherDoc,
      animPhase: computeNodeAnimPhase(cleanId),
    };
  });

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const volumetricMix = isVolumetric3DSceneActive() ? 1.0 : wb.volumetric3DMix;
  let stageMinX = Number.POSITIVE_INFINITY;
  let stageMinY = Number.POSITIVE_INFINITY;
  let stageMaxX = Number.NEGATIVE_INFINITY;
  let stageMaxY = Number.NEGATIVE_INFINITY;
  let stageMinZ = Number.POSITIVE_INFINITY;
  for (const bnd of scene.territoryBounds.values()) {
    if (!Number.isFinite(bnd.minX) || bnd.nodeCount === 0) continue;
    const clampedMaxX = Math.max(bnd.minX + 168, bnd.maxX);
    const clampedMaxY = Math.max(bnd.minY + 160, bnd.maxY);
    stageMinX = Math.min(stageMinX, bnd.minX);
    stageMinY = Math.min(stageMinY, bnd.minY);
    stageMaxX = Math.max(stageMaxX, clampedMaxX);
    stageMaxY = Math.max(stageMaxY, clampedMaxY);
    if (Number.isFinite(bnd.minZ)) stageMinZ = Math.min(stageMinZ, bnd.minZ);
  }
  const hasStageBounds = Number.isFinite(stageMinX) && Number.isFinite(stageMaxX);
  const stageCx = hasStageBounds ? (stageMinX + stageMaxX) * 0.5 : rig.lookAtX;
  const stageCy = hasStageBounds ? (stageMinY + stageMaxY) * 0.5 : rig.lookAtY;
  const stageDatumZ = Number.isFinite(stageMinZ) ? stageMinZ - 58 : -260;
  const stageHalfSpan = hasStageBounds
    ? Math.hypot((stageMaxX - stageMinX) * 0.5, (stageMaxY - stageMinY) * 0.5)
    : 520;
  const stageRadius = Math.max(520, Math.min(5400, stageHalfSpan * 1.24));

  const sdfScene = {
    pixelWidth: ctx.canvas.width || Math.round(viewportW * dpr),
    pixelHeight: ctx.canvas.height || Math.round(viewportH * dpr),
    dpr,
    panX: wb.panX,
    panY: wb.panY,
    zoom: wb.zoom,
    ...sdfStyleInputs(frame),
    volumetricMix,
    sceneReach: liveSandboxSceneReach3D(),
    volumetricStage: [stageCx, stageCy, stageDatumZ, stageRadius] as const,
    rig,
    animTick,
    slabs: sdfSlabs,
    nodes: sdfNodes,
  };

  // ── Layer 0: Unified 3D World-Space Stage Plane (Z = -22) physically coupled to all Territory Islands & Nodes ──
  sharedSdfStudioRenderer.renderBackdropPass(ctx, sdfScene);

  // ── Layer 1: GPU Per-Pixel SDF Raymarched Multi-Tiered Territory Islands + 3D Corner Props ──
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  const gpuSlabsRendered = sharedSdfStudioRenderer.renderSlabsPass(ctx, sdfScene);
  return {
    canvasRect3d,
    gpuSlabsRendered,
    nextPluginChipHitBoxes,
    nextSwimlaneHeaderHitBoxes,
    nextWhatIfChipHitBoxes,
    sdfScene,
    sortedModels,
    visibleModels,
  };
}

export type SandboxGpuPass3D = ReturnType<typeof renderSandboxGpuBase3D>;
