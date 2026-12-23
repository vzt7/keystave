// 3D SDF sculpture inputs and the GPU backdrop / territory slab passes.
import {
  encodeSculptureCode,
  resolveSculptureStatusForm,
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
import { orderByDepth3D } from "../drawOrder.ts";
import { computeNodeAnimPhase, resolveNodeClassAccentColor } from "../drawPrimitives.ts";
import { batchColorRgb01 } from "../gl/glContext.ts";
import { useDenseMotionLod } from "../lod.ts";
import { type FrameTheme, sdfStyleInputs } from "../theme/frameTheme.ts";
import {
  computeVisibleCanvasRect3D,
  FULL_SCENE_RENDER_LIMIT,
  is3DNodeVisible,
  shouldKeepNodeUnculled,
} from "../viewCulling.ts";
import { liveSandboxSceneReach3D } from "../sandboxProjection.ts";
import type { SandboxScene3D } from "./scene3d.ts";
import type { SandboxTerritoryLayout3D } from "./territories3d.ts";

type VisibleEntry = SandboxScene3D["primarySandboxEntries"][number];
let previousVisible: VisibleEntry[] = [];
let previousOrder: VisibleEntry[] = [];
let previousBatch: SdfNodeSculptureInput[] = [];
let previousDepths = new Float64Array(0);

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
  const { primarySandboxEntries, rig, focusedKey } = scene;
  const { preparedTerritories } = territoryLayout;
  const canvasRect3d = computeVisibleCanvasRect3D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  // Filter visible 3D node models first, then depth-sort only the visible subset
  const sortedModels = primarySandboxEntries;
  const renderCompleteScene = primarySandboxEntries.length <= FULL_SCENE_RENDER_LIMIT;
  // Update instances in graph order while testing visibility, before the
  // depth permutation scatters accesses across the placement cache.
  const visible: VisibleEntry[] = [];
  // Compare depth and membership in graph order during culling. A newly
  // visible node can displace an equally deep one, so depth alone is not enough.
  let sameOrder = previousVisible.length > 0;
  if (previousDepths.length < primarySandboxEntries.length) {
    previousDepths = new Float64Array(primarySandboxEntries.length);
    sameOrder = false;
  }
  let inputsChanged = false;
  for (let i = 0; i < primarySandboxEntries.length; i++) {
    const pair = primarySandboxEntries[i]!;
    const item = pair[1];
    if (item.temporalPresence < 0.012) continue;
    const cleanId = item.cleanId;
    const isOtherDoc = item.isDimmedOtherDoc;
    const isFocused = !isOtherDoc && item.selectionMember;
    const isHovered = !isOtherDoc && wb.hoveredNodeId === item.meta.selectionKey;
    if (!renderCompleteScene && !is3DNodeVisible(rig, item, canvasRect3d, undefined, shouldKeepNodeUnculled({
      isSelected: isFocused,
      isHovered,
      isFocused: !isOtherDoc && item.meta.selectionKey === focusedKey,
      expandMix: item.expandMix,
      isActivelyDragged: activelyDraggedNodeId === cleanId,
    }))) continue;
    const index = visible.length;
    if (sameOrder && (previousVisible[index] !== pair || previousDepths[index] !== item.depth)) {
      sameOrder = false;
    }
    if (!sameOrder) previousDepths[index] = item.depth;
    visible.push(pair);
    const branchAlpha = item.branchFocus.alphaMultiplier;
    const inSpotlight = !isOtherDoc && item.inSpotlight && branchAlpha >= 0.55;
    const emphasisMix = isOtherDoc ? 0 :
      Math.max(item.emphMix, item.nodeWeight * 0.08) * item.temporalPresence * branchAlpha;
    const spotlightMix = isOtherDoc ? 0 : item.spotMix * item.temporalPresence * branchAlpha;
    // Falsification paints the cut surface. Preserve the class pigment for the two solid pieces.
    const accentHex = isOtherDoc ? "#52525B" : item.effectiveStatus === "falsified"
      ? resolveNodeClassAccentColor(item.node.class || item.node.kind, frame.theme.tokens["ink.muted"])
      : item.smoothAccent;
    const input = item.gpuInput ??= {
      slot: item.slot, version: 0,
      wx: 0, wy: 0, wz: 0, archetypeCode: 0, statusRgb: [0, 0, 0],
      isFocused: false, isHovered: false, isStale: false, inSpotlight: false,
      animPhase: computeNodeAnimPhase(cleanId),
    };
    // The archetype and animation seed are fixed for the lifetime of the entry.
    let changed = false;
    if (item.gpuStatus !== item.effectiveStatus) {
      item.gpuStatus = item.effectiveStatus;
      input.archetypeCode = encodeSculptureCode(item.arch, resolveSculptureStatusForm(item.effectiveStatus));
      input.isStale = item.effectiveStatus === "stale";
      changed = true;
    }
    if (item.gpuAccent !== accentHex) {
      item.gpuAccent = accentHex;
      input.statusRgb = batchColorRgb01(accentHex);
      changed = true;
    }
    const usesRestOpacity = !isOtherDoc && item.visualOpacity === scene.restOpacity;
    // Focus flags and spotlightMix are fallbacks. Canvas instances always have
    // explicit emphasis and opacity, so only the effective values enter the atlas.
    if (!changed && input.wx === item.wx && input.wy === item.wy && input.wz === item.wz &&
        input.baseWz === item.baseWz && input.emphasisMix === emphasisMix &&
        input.usesRestOpacity === usesRestOpacity && (usesRestOpacity || input.opacity === item.visualOpacity) &&
        input.sculptureScale === item.scale3d && input.isDimmed === isOtherDoc) {
      if (input.opacity !== item.visualOpacity) input.opacity = item.visualOpacity;
      if (input.spotlightMix !== spotlightMix) input.spotlightMix = spotlightMix;
      if (input.inSpotlight !== inSpotlight) input.inSpotlight = inSpotlight;
      if (input.isFocused !== isFocused) input.isFocused = isFocused;
      if (input.isHovered !== isHovered) input.isHovered = isHovered;
      continue;
    }
    inputsChanged = true;
    input.version = (input.version ?? 0) + 1;
    input.baseWz = item.baseWz;
    input.usesRestOpacity = usesRestOpacity;
    input.wx = item.wx;
    input.wy = item.wy;
    input.wz = item.wz;
    input.isFocused = isFocused;
    input.isHovered = isHovered;
    input.inSpotlight = inSpotlight;
    input.emphasisMix = emphasisMix;
    input.spotlightMix = spotlightMix;
    input.opacity = item.visualOpacity;
    input.sculptureScale = item.scale3d;
    input.isDimmed = isOtherDoc;
  }
  if (!sameOrder || previousVisible.length !== visible.length) {
    // Small lists sort in place, so they cannot serve as a graph-order key.
    previousVisible = visible.length >= 512 ? visible : [];
    previousOrder = orderByDepth3D(visible);
    inputsChanged = true;
  }
  const visibleModels = previousOrder;
  // The SDF renderer uses array identity as its instance-buffer upload key.
  if (inputsChanged) {
    previousBatch = visibleModels.map(pair => pair[1].gpuInput!);
  }
  const sdfNodes = previousBatch;

  const sdfSlabs: SdfTerritorySlabInput[] = preparedTerritories.map((t) => ({
    minX: t.smoothBnd.minX,
    minY: t.smoothBnd.minY,
    maxX: t.clampedMaxX,
    maxY: t.clampedMaxY,
    isPrinciple: t.bnd.info.kind === "principle",
    focusAlpha: t.focusAlpha,
    isDimmed: t.isDimmed,
  }));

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
    denseMotion: useDenseMotionLod(
      wb.cameraIsMoving, primarySandboxEntries.length, scene.sceneStatic.staticEdges.length,
    ),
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
    nodeSlotCount: scene.mappedNodes.length,
    restOpacity: scene.restOpacity,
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
