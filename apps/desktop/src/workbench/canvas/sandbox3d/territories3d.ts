// 3D territory islands: depth-sorted layout, hit boxes, captions and what-if swimlanes.
import { computeNodeBranchFocusProfile } from "../../../diffAndWhatIf.ts";
import { t } from "../../core/i18n.ts";
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import { buildBranchFocusContext, formatWhatIfFriendlyName, getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { TerritoryLayoutInfo } from "../../layout/layoutTypes.ts";
import { getInterpolatedTerritoryBounds } from "../../layout/projectLayout.ts";
import { computeTerritoryChronologicalTimeBands } from "../../layout/territoryNodeOffsets.ts";
import type {
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
} from "../canvasTypes.ts";
import {
  computeSwimlaneCaptionLayout3D,
  computeTerritoryCaptionLayout3D,
  drawChronologicalTimeBands3D,
  drawMinimalSwimlaneCaption3D,
  drawMinimalTerritoryCaption3D,
  offsetTerritoryCaptionLayoutY,
  planVolumetricTerritoryCaptions3D,
  resolveVolumetricCaptionOcclusion3D,
  stepVolumetricCaptionLiftY,
  stepVolumetricCaptionVisibilityMix,
  type TerritoryCaptionLayout3D,
  type VolumetricCaptionOccluder3D,
} from "../captions3d.ts";
import { DETAIL_CARD_WIDTH } from "../detailCard/detailCardLayout.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { drawLowPolySandboxIsland, drawTerritorySceneProps3D } from "../sandboxProps3d.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { resolveTerritoryCaptionLodTier, stepLodDetailAlphas } from "../lod.ts";
import { UniformSpatialGrid } from "../spatialGrid.ts";
import { getVisibleCanvasCenterX } from "../sceneBounds.ts";
import { type FrameTheme, isModuleTransitioning } from "../theme/frameTheme.ts";
import { computeVisibleCanvasRect3D, isBoxVisible } from "../viewCulling.ts";
import type { SandboxScene3D } from "./scene3d.ts";

export interface SandboxGpuSlabState3D {
  readonly gpuSlabsRendered: boolean;
  readonly nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[];
  readonly sdfScene: {
    readonly pixelWidth: number;
    readonly pixelHeight: number;
    readonly dpr: number;
    readonly panX: number;
    readonly panY: number;
    readonly zoom: number;
  };
}

const plaqueOccluders = new UniformSpatialGrid<VolumetricCaptionOccluder3D>(160);
const plaqueOccluderPool: VolumetricCaptionOccluder3D[] = [];
let plaqueGridValid = false;
const nearbyOccluders: VolumetricCaptionOccluder3D[] = [];

// Reject obstacles in the empty space between distant plaques before building
// the exact grid. Wrapping only adds false positives, never removes a match.
const PLAQUE_CELL = 128;
const plaqueCells = new Uint8Array(256 * 256);
function touchesPlaqueCell(x: number, y: number, w: number, h: number): boolean {
  // A rectangle at most one cell wide and tall visits only its corner cells.
  // Larger cards and elongated silhouettes always go through the exact test.
  const x0 = Math.floor(x / PLAQUE_CELL), x1 = Math.floor((x + w) / PLAQUE_CELL);
  const y0 = Math.floor(y / PLAQUE_CELL), y1 = Math.floor((y + h) / PLAQUE_CELL);
  if (x1 - x0 > 1 || y1 - y0 > 1) return true;
  const row0 = (y0 & 255) << 8, row1 = (y1 & 255) << 8;
  return !!(plaqueCells[row0 | (x0 & 255)] || plaqueCells[row0 | (x1 & 255)] ||
    plaqueCells[row1 | (x0 & 255)] || plaqueCells[row1 | (x1 & 255)]);
}

/** Projects and depth-sorts territory islands and records their hit boxes. */
export function layoutSandboxTerritories3D(
  ctx: CanvasRenderingContext2D,
  viewportW: number,
  viewportH: number,
  activelyDraggedNodeId: string | null,
  activelyDraggedTerritoryId: string | null,
  scene: SandboxScene3D,
) {
  const { getTerritoryScope, isoProject, rig, selectedCleanId, territoryBounds } = scene;
  // World-space center of the current visible viewport
  const viewCenterWorldX = (getVisibleCanvasCenterX(viewportW) - wb.panX) / wb.zoom;
  const viewCenterWorldY = (viewportH * 0.48 - wb.panY) / wb.zoom;
  const canvasRect3d = computeVisibleCanvasRect3D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);

  // ── Layer 1: Draw True 3D Rounded-Slab Territory Islands (Sorted Back-to-Front by 3D View Depth) ──
  const nextTerritoryBoxes: WorldTerritoryHitBox[] = [];
  const volMix = isVolumetric3DSceneActive() ? 1.0 : wb.volumetric3DMix;
  const volumetricActive = volMix > 0.05;
  const preparedTerritories: Array<{
    tid: string;
    bnd: {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      minZ: number;
      maxZ: number;
      sumX: number;
      sumY: number;
      sumZ: number;
      zCount: number;
      minNodeRoofY: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    };
    smoothBnd: { minX: number; minY: number; maxX: number; maxY: number };
    anchorWx: number;
    anchorWy: number;
    centerZ: number;
    captionZ: number;
    centerDist: number;
    focusAlpha: number;
    centerDepth: number;
    isDimmed: boolean;
    isActiveDoc: boolean;
    isSelectable: boolean;
    boxWx: number;
    boxWy: number;
    boxWw: number;
    boxWh: number;
    clampedMaxX: number;
    clampedMaxY: number;
    captionLayout: TerritoryCaptionLayout3D;
    volumetricAlpha: number;
    volumetricIsLandmark: boolean;
    volumetricOccluded: boolean;
    volumetricLiftY: number;
    absorbedCount: number;
    clusterSummaryTooltip?: string;
  }> = [];

  for (const [tid, bnd] of territoryBounds.entries()) {
    if (!Number.isFinite(bnd.minX) || (bnd.nodeCount === 0 && bnd.maxNodePresence < 0.08)) {
      continue;
    }
    const smoothBnd = getInterpolatedTerritoryBounds(
      `3d::bnd::${tid}`,
      bnd.minX,
      bnd.minY,
      bnd.maxX,
      bnd.maxY,
      activelyDraggedTerritoryId === tid ||
        Boolean(activelyDraggedNodeId) ||
        wb.dimensionMorphFrame !== null,
    );
    if (
      Math.abs(bnd.minX - smoothBnd.minX) > 0.25 ||
      Math.abs(bnd.minY - smoothBnd.minY) > 0.25 ||
      Math.abs(bnd.maxX - smoothBnd.maxX) > 0.25 ||
      Math.abs(bnd.maxY - smoothBnd.maxY) > 0.25
    ) {
      wb.hasPendingLayoutLerp = true;
    }
    const clampedMaxX = Math.max(smoothBnd.minX + 168, smoothBnd.maxX);
    const clampedMaxY = Math.max(smoothBnd.minY + 160, smoothBnd.maxY);
    const centerZ = bnd.zCount > 0 ? bnd.sumZ / bnd.zCount : 0;
    const zLow = volumetricActive && Number.isFinite(bnd.minZ) ? bnd.minZ - 24 : 0;
    const zHigh = volumetricActive && Number.isFinite(bnd.maxZ) ? bnd.maxZ + 48 : 0;

    const pNW = isoProject(smoothBnd.minX, smoothBnd.minY, zLow);
    const pNE = isoProject(clampedMaxX, smoothBnd.minY, zLow);
    const pSE = isoProject(clampedMaxX, clampedMaxY, zLow);
    const pSW = isoProject(smoothBnd.minX, clampedMaxY, zLow);
    const pNWT = volumetricActive ? isoProject(smoothBnd.minX, smoothBnd.minY, zHigh) : pNW;
    const pNET = volumetricActive ? isoProject(clampedMaxX, smoothBnd.minY, zHigh) : pNE;
    const pSET = volumetricActive ? isoProject(clampedMaxX, clampedMaxY, zHigh) : pSE;
    const pSWT = volumetricActive ? isoProject(smoothBnd.minX, clampedMaxY, zHigh) : pSW;

    const boxWx = Math.min(pNW.x, pNE.x, pSE.x, pSW.x, pNWT.x, pNET.x, pSET.x, pSWT.x);
    const boxWy = Math.min(pNW.y, pNE.y, pSE.y, pSW.y, pNWT.y, pNET.y, pSET.y, pSWT.y);
    const boxWw = Math.max(pNW.x, pNE.x, pSE.x, pSW.x, pNWT.x, pNET.x, pSET.x, pSWT.x) - boxWx;
    const boxWh = Math.max(pNW.y, pNE.y, pSE.y, pSW.y, pNWT.y, pNET.y, pSET.y, pSWT.y) - boxWy;

    const docScopeState = getTerritoryScope(bnd.info);
    const isActiveDoc = docScopeState.isActiveDoc;
    const isTerritorySelectable = docScopeState.isSelectable;
    const isOtherDocDimmed = docScopeState.isDimmedOtherDoc;

    const centerPt = isoProject(
      (smoothBnd.minX + clampedMaxX) * 0.5,
      (smoothBnd.minY + clampedMaxY) * 0.5,
      centerZ,
    );
    const centerDist = Math.hypot(
      centerPt.x - viewCenterWorldX,
      centerPt.y - viewCenterWorldY,
    );
    const isViewportFocused = centerDist < 520 && wb.zoom >= 0.8;
    const activeTerritorySpotlightId = activelyDraggedTerritoryId || wb.hoveredTerritoryHeaderId;
    const isTerritoryFocused =
      !isOtherDocDimmed &&
      (activeTerritorySpotlightId !== null
        ? activeTerritorySpotlightId === tid
        : bnd.hasFocusedOrHoveredNode ||
          wb.hoveredTerritoryId === tid ||
          (wb.hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = wb.territoryFocusAlphaMap.get(`3d::${tid}`) ?? 0.15;
    const targetFocus =
      isOtherDocDimmed || (activeTerritorySpotlightId !== null && activeTerritorySpotlightId !== tid)
        ? 0.0
        : isTerritoryFocused
          ? 1.0
          : isActiveDoc
            ? 0.25
            : 0.0;
    const focusAlpha = prevFocus + (targetFocus - prevFocus) * 0.16;
    wb.territoryFocusAlphaMap.set(`3d::${tid}`, focusAlpha);

    const isTerritoryKeep =
      bnd.hasFocusedOrHoveredNode ||
      wb.hoveredTerritoryId === tid ||
      wb.hoveredTerritoryHeaderId === tid ||
      activelyDraggedTerritoryId === tid;
    if (!isTerritoryKeep && !isBoxVisible(boxWx, boxWy, boxWw, boxWh, canvasRect3d)) {
      continue;
    }

    const clusterCenterX =
      bnd.zCount > 0 ? bnd.sumX / bnd.zCount : (smoothBnd.minX + clampedMaxX) * 0.5;
    const clusterCenterY =
      bnd.zCount > 0 ? bnd.sumY / bnd.zCount : (smoothBnd.minY + clampedMaxY) * 0.5;
    const captionZ = volumetricActive
      ? Number.isFinite(bnd.maxZ)
        ? bnd.maxZ + 48
        : centerZ + 48
      : 0.5;
    const captionLayout = computeTerritoryCaptionLayout3D(
      ctx,
      smoothBnd.minX,
      smoothBnd.minY,
      clampedMaxX,
      rig,
      bnd.info.title,
      bnd.nodeCount,
      {
        baseZ: captionZ,
        billboard: volumetricActive,
        volumetricMix: volMix,
        kind: bnd.info.kind,
        anchorX: clusterCenterX,
        anchorY: clusterCenterY,
        clusterTopScreenY: bnd.minNodeRoofY,
      },
    );

    preparedTerritories.push({
      tid,
      bnd,
      smoothBnd,
      anchorWx: clusterCenterX,
      anchorWy: clusterCenterY,
      centerZ,
      captionZ,
      centerDist,
      focusAlpha,
      centerDepth: centerPt.depth,
      isDimmed: isOtherDocDimmed,
      isActiveDoc,
      isSelectable: isTerritorySelectable,
      boxWx,
      boxWy,
      boxWw,
      boxWh,
      clampedMaxX,
      clampedMaxY,
      captionLayout,
      volumetricAlpha: 1,
      volumetricIsLandmark: false,
      volumetricOccluded: false,
      volumetricLiftY: 0,
      absorbedCount: 0,
    });
  }

  // Sort territory islands back-to-front by 3D camera depth (`b.centerDepth - a.centerDepth`)
  preparedTerritories.sort((a, b) => b.centerDepth - a.centerDepth);

  // Volumetric 3D foreground occlusion avoidance + declutter & far-distance secondary cluster aggregation
  if (volMix >= 0.5 && preparedTerritories.length > 0) {
    // 1) Collect only foreground 3D sculptures, rest pills, and expanded detail cards intersecting the plaque union band
    let uMinX = Number.POSITIVE_INFINITY;
    let uMinY = Number.POSITIVE_INFINITY;
    let uMaxX = Number.NEGATIVE_INFINITY;
    let uMaxY = Number.NEGATIVE_INFINITY;
    const indexPlaques = scene.mappedNodes.length >= 512;
    if (indexPlaques) plaqueCells.fill(0);
    for (const t of preparedTerritories) {
      uMinX = Math.min(uMinX, t.captionLayout.headerWx);
      uMinY = Math.min(uMinY, t.captionLayout.headerWy - 48);
      uMaxX = Math.max(uMaxX, t.captionLayout.headerWx + t.captionLayout.headerWw);
      uMaxY = Math.max(uMaxY, t.captionLayout.headerWy + t.captionLayout.headerWh);
      if (indexPlaques) {
        // Cover the whole query below, including upward lift and detail-card padding.
        const p = t.captionLayout;
        const x0 = Math.floor((p.headerWx - 2) / PLAQUE_CELL);
        const y0 = Math.floor((p.headerWy - p.headerWh * 1.35 - 2) / PLAQUE_CELL);
        const x1 = Math.floor((p.headerWx + p.headerWw + 2) / PLAQUE_CELL);
        const y1 = Math.floor((p.headerWy + p.headerWh + 2) / PLAQUE_CELL);
        const rows = Math.min(256, y1 - y0 + 1), cols = Math.min(256, x1 - x0 + 1);
        for (let y = 0; y < rows; y++) {
          const row = ((y0 + y) & 255) << 8;
          for (let x = 0; x < cols; x++) plaqueCells[row | ((x0 + x) & 255)] = 1;
        }
      }
    }

    // Pan/zoom can move the plaques without changing the obstacles in
    // projected world coordinates. Validate each grid slot, including order.
    const occluders = plaqueOccluderPool;
    let count = 0;
    let gridDirty = !plaqueGridValid;
    function addOccluder(
      x: number, y: number, w: number, h: number, depth: number,
      territoryKey: string, kind: VolumetricCaptionOccluder3D["kind"],
    ) {
      const prev = occluders[count++];
      if (!prev) {
        occluders.push({ x, y, w, h, depth, territoryKey, kind });
        gridDirty = true;
        return;
      }
      if (prev.x !== x || prev.y !== y || prev.w !== w || prev.h !== h) {
        gridDirty = true;
        prev.x = x;
        prev.y = y;
        prev.w = w;
        prev.h = h;
      }
      // The grid indexes rectangles only. Queries read metadata from the pool.
      prev.depth = depth;
      prev.territoryKey = territoryKey;
      prev.kind = kind;
    }
    const restPillsVisible = wb.zoom * 10.3 >= 5.0;
    const rectsTouchUnion = (x: number, y: number, w: number, h: number) =>
      x + w > uMinX && x < uMaxX && y + h > uMinY && y < uMaxY &&
      (!indexPlaques || touchesPlaqueCell(x, y, w, h));

    for (let i = 0; i < scene.mappedNodes.length; i++) {
      const entry = scene.placedNodesByMappedIdx[i];
      if (!entry || entry.temporalPresence <= 0.25 || entry.visualOpacity <= 0.12) continue;
      const territoryKey = scene.mappedNodes[i]!.territoryKey;

      // Expanded peek/inspect detail card (always on top on `#ks-canvas-overlay`)
      if (entry.expandMix > 0.08) {
        const smoothExpand = entry.expandMix * entry.expandMix * (3 - 2 * entry.expandMix);
        const localScale = computeAdaptiveDetailCardScale(wb.zoom, smoothExpand);
        const estW = (132 + (DETAIL_CARD_WIDTH - 132) * smoothExpand) * localScale;
        const estTargetH = entry.inspectMix > 0.35 ? 280 : 210;
        const estH = (21 + (estTargetH - 21) * smoothExpand) * localScale;
        const clamped = clampExpandedCardBoxInWorld(
          entry.topX,
          entry.topY + 13,
          estW,
          estH,
          smoothExpand,
          viewportW,
          viewportH,
        );
        const cardX = clamped.centerX - estW * 0.5;
        const cardY = clamped.topY;
        if (rectsTouchUnion(cardX, cardY, estW, estH)) {
          addOccluder(cardX, cardY, estW, estH, entry.depth, territoryKey, "detail_card");
        }
      }

      // 3D sculpture body silhouette
      const scHalfW = 24 * entry.scale3d;
      const scTopY = Math.min(entry.roofY, entry.topY - 22 * entry.scale3d);
      const scBotY = entry.topY + 20 * entry.scale3d;
      const scX = entry.topX - scHalfW;
      const scW = scHalfW * 2;
      const scH = Math.max(24, scBotY - scTopY);
      if (rectsTouchUnion(scX, scTopY, scW, scH)) {
        addOccluder(scX, scTopY, scW, scH, entry.depth, territoryKey, "sculpture");
      }

      // Foreground resting 3D node caption pill
      if (restPillsVisible && entry.expandMix <= 0.08) {
        const pillX = entry.topX - 62;
        const pillY = entry.topY + 11;
        if (rectsTouchUnion(pillX, pillY, 124, 22)) {
          addOccluder(pillX, pillY, 124, 22, entry.depth, territoryKey, "node_pill");
        }
      }
    }

    // 2) Resolve foreground occlusion per plaque: mild edge graze -> smooth upward lift; heavy occlusion -> fade whole plaque
    // Query the plaque and its entire possible lift, including 2px detail-card
    // padding. The grid returns candidates in the same order as the linear scan.
    if (count !== occluders.length) {
      gridDirty = true;
      occluders.length = count;
    }
    const useGrid = preparedTerritories.length >= 16 && occluders.length >= 512;
    if (useGrid && gridDirty) {
      plaqueOccluders.rebuild(occluders, o => ({
        minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h,
      }));
    }
    if (!useGrid && plaqueGridValid) plaqueOccluders.clear();
    plaqueGridValid = useGrid;
    const seenLiftKeys = new Set<string>();
    for (const t of preparedTerritories) {
      const isHeaderInteractive =
        activelyDraggedTerritoryId === t.bnd.info.case_id ||
        wb.hoveredTerritoryHeaderId === t.tid;
      const isClusterFocused =
        isHeaderInteractive ||
        wb.hoveredTerritoryId === t.tid ||
        t.bnd.hasFocusedOrHoveredNode;
      const plaque = t.captionLayout;
      const occRes = resolveVolumetricCaptionOcclusion3D(
        {
          tid: t.tid,
          x: t.captionLayout.headerWx,
          y: t.captionLayout.headerWy,
          w: t.captionLayout.headerWw,
          h: t.captionLayout.headerWh,
          plaqueDepth: t.captionLayout.plaqueDepth,
          depthScale: t.captionLayout.depthScale,
          isHeaderInteractive,
          isClusterFocused,
        },
        useGrid ? plaqueOccluders.queryRect(
          plaque.headerWx - 2,
          plaque.headerWy - plaque.headerWh * 1.35 - 2,
          plaque.headerWx + plaque.headerWw + 2,
          plaque.headerWy + plaque.headerWh + 2,
          nearbyOccluders,
        ) : occluders,
      );
      t.volumetricOccluded = occRes.occluded;
      const liftKey = `3d::vol-lift::${t.tid}`;
      seenLiftKeys.add(liftKey);
      const easedLiftY = stepVolumetricCaptionLiftY(
        liftKey,
        occRes.occluded ? 0 : occRes.liftWorldY,
        wb.lastFrameDt,
      );
      t.volumetricLiftY = easedLiftY;
      if (easedLiftY > 0.05) {
        t.captionLayout = offsetTerritoryCaptionLayoutY(t.captionLayout, -easedLiftY);
      }
    }
    nearbyOccluders.length = 0;
    for (const key of wb.volumetricCaptionLiftMap.keys()) {
      if (!seenLiftKeys.has(key)) {
        wb.volumetricCaptionLiftMap.delete(key);
      }
    }

    // 3) Run plaque-vs-plaque declutter & far-distance aggregation only on unoccluded plaques
    const unoccludedCandidates = preparedTerritories
      .filter((t) => !t.volumetricOccluded)
      .map((t) => ({
        tid: t.tid,
        title: t.bnd.info.title,
        nodeCount: t.bnd.nodeCount,
        depthScale: t.captionLayout.depthScale,
        centerDepth: t.centerDepth,
        centerDist: t.centerDist,
        focusAlpha: t.focusAlpha,
        isActiveDoc: t.isActiveDoc,
        isDimmed: t.isDimmed,
        isPinned:
          activelyDraggedTerritoryId === t.bnd.info.case_id ||
          wb.hoveredTerritoryHeaderId === t.tid ||
          wb.hoveredTerritoryId === t.tid ||
          t.bnd.hasFocusedOrHoveredNode,
        headerWx: t.captionLayout.headerWx,
        headerWy: t.captionLayout.headerWy,
        headerWw: t.captionLayout.headerWw,
        headerWh: t.captionLayout.headerWh,
      }));
    const volPlans = planVolumetricTerritoryCaptions3D(unoccludedCandidates, {
      zoom: wb.zoom,
      previousVisibleMap: wb.volumetricCaptionVisibilityMap,
    });
    const seenVisKeys = new Set<string>();
    for (const t of preparedTerritories) {
      const plan = t.volumetricOccluded ? undefined : volPlans.get(t.tid);
      const visKey = `3d::vol-vis::${t.tid}`;
      seenVisKeys.add(visKey);
      const targetVisible = !t.volumetricOccluded && (plan?.visible ?? true);
      t.volumetricAlpha = stepVolumetricCaptionVisibilityMix(
        visKey,
        targetVisible,
        wb.lastFrameDt,
      );
      t.volumetricIsLandmark = !t.volumetricOccluded && (plan?.isLandmark ?? false);
      t.absorbedCount = plan?.absorbedCount ?? 0;
      if (plan && plan.absorbedCount > 0) {
        const nextLayout = computeTerritoryCaptionLayout3D(
          ctx,
          t.smoothBnd.minX,
          t.smoothBnd.minY,
          t.clampedMaxX,
          rig,
          t.bnd.info.title,
          t.bnd.nodeCount,
          {
            baseZ: t.captionZ,
            billboard: volumetricActive,
            volumetricMix: volMix,
            kind: t.bnd.info.kind,
            extraCountBadge: `+${plan.absorbedCount}`,
            anchorX: t.anchorWx,
            anchorY: t.anchorWy,
            clusterTopScreenY: t.bnd.minNodeRoofY,
          },
        );
        t.captionLayout =
          t.volumetricLiftY > 0.05
            ? offsetTerritoryCaptionLayoutY(nextLayout, -t.volumetricLiftY)
            : nextLayout;
        const isZh = wb.currentLang === "zh";
        const sampleNames = plan.absorbedTitles.slice(0, 3).join(isZh ? "、" : ", ");
        const moreSuffix =
          plan.absorbedTitles.length > 3
            ? isZh
              ? ` 等 ${plan.absorbedTitles.length} 个区域`
              : ` +${plan.absorbedTitles.length - 3} more`
            : "";
        t.clusterSummaryTooltip = isZh
          ? `${t.bnd.info.title}（+${plan.absorbedCount} 聚合区域：${sampleNames}${moreSuffix}）`
          : `${t.bnd.info.title} (+${plan.absorbedCount} grouped: ${sampleNames}${moreSuffix})`;
      }
    }
    for (const key of wb.volumetricCaptionVisibilityMap.keys()) {
      if (!seenVisKeys.has(key)) {
        wb.volumetricCaptionVisibilityMap.delete(key);
      }
    }
  } else {
    if (wb.volumetricCaptionVisibilityMap.size > 0) {
      wb.volumetricCaptionVisibilityMap.clear();
    }
    if (wb.volumetricCaptionLiftMap.size > 0) {
      wb.volumetricCaptionLiftMap.clear();
    }
  }

  for (const t of preparedTerritories) {
    nextTerritoryBoxes.push({
      case_id: t.bnd.info.case_id,
      rel_path: t.bnd.info.rel_path,
      title: t.bnd.info.title,
      titleTruncated: t.captionLayout.fittedTitle !== t.bnd.info.title,
      wx: t.boxWx,
      wy: t.boxWy,
      ww: t.boxWw,
      wh: t.boxWh,
      headerWx: t.captionLayout.headerWx,
      headerWy: t.captionLayout.headerWy,
      headerWw: t.captionLayout.headerWw,
      headerWh: t.captionLayout.headerWh,
      headerOriginX: t.captionLayout.originX,
      headerOriginY: t.captionLayout.originY,
      headerTx: t.captionLayout.tx,
      headerTy: t.captionLayout.ty,
      headerBx: t.captionLayout.bx,
      headerBy: t.captionLayout.by,
      headerLocalMinX: t.captionLayout.localMinX,
      headerLocalMaxX: t.captionLayout.localMaxX,
      headerLocalMinY: t.captionLayout.localMinY,
      headerLocalMaxY: t.captionLayout.localMaxY,
      groundMinX: t.smoothBnd.minX,
      groundMinY: t.smoothBnd.minY,
      groundMaxX: t.clampedMaxX,
      groundMaxY: t.clampedMaxY,
      anchorWx: t.anchorWx,
      anchorWy: t.anchorWy,
      anchorWz: t.centerZ,
      headerHidden: volMix >= 0.5 && t.volumetricAlpha < 0.12,
      clusterSummaryTooltip: t.clusterSummaryTooltip,
      isActiveDoc: t.isActiveDoc,
      isSelectable: t.isSelectable,
    });
  }
  wb.renderedTerritoryHitBoxes = nextTerritoryBoxes;
  return { preparedTerritories };
}

export type SandboxTerritoryLayout3D = ReturnType<typeof layoutSandboxTerritories3D>;

/** Returns true when a planar 2.5D territory header is hovered, dragged, or easing out so it draws above edges/sculptures. */
function shouldElevatePlanarTerritoryCaption3D(
  tid: string,
  caseId: string,
  isDimmed: boolean,
  activelyDraggedTerritoryId: string | null,
): boolean {
  if (isDimmed) return false;
  if (activelyDraggedTerritoryId === caseId || wb.hoveredTerritoryHeaderId === tid) {
    return true;
  }
  return (wb.territoryHeaderHoverMixMap.get(`3d::terr::${caseId}`) ?? 0) > 0.005;
}

/** Draws territory props, captions and what-if swimlane captions; records swimlane header hit boxes. */
export function drawSandboxTerritoryCaptions3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  activelyDraggedTerritoryId: string | null,
  scene: SandboxScene3D,
  territoryLayout: SandboxTerritoryLayout3D,
  gpuPass: SandboxGpuSlabState3D,
) {
  let branchFocusCtx3d: ReturnType<typeof buildBranchFocusContext> | undefined;
  const {
    isoProject,
    rig,
    territoryWhatIfLanes3d,
    whatIfDetailsByBranch3d,
  } = scene;
  const { preparedTerritories } = territoryLayout;
  const { gpuSlabsRendered, nextSwimlaneHeaderHitBoxes } = gpuPass;
  const volMix = isVolumetric3DSceneActive() ? 1.0 : wb.volumetric3DMix;
  const deferCaptionsToVolumetricPass = volMix >= 0.5;
  const undatedLabel3d = t("timeline.undated");
  const baseTerrLodAlphas = stepLodDetailAlphas(
    "terr-caption-3d::base",
    resolveTerritoryCaptionLodTier(wb.zoom, false),
    wb.lastFrameDt,
  );
  for (const t of preparedTerritories) {
    const clampedMaxX = t.clampedMaxX;
    const clampedMaxY = t.clampedMaxY;
    const isBeingDragged = activelyDraggedTerritoryId === t.bnd.info.case_id;
    const isTerrFocusedOrHovered =
      t.focusAlpha > 0.5 ||
      wb.hoveredTerritoryId === t.tid ||
      wb.hoveredTerritoryHeaderId === t.tid ||
      isBeingDragged;
    const terrLod = isTerrFocusedOrHovered
      ? { tier: "full" as const, reducedAlpha: 1, fullAlpha: 1 }
      : baseTerrLodAlphas;
    if (!gpuSlabsRendered && volMix < 0.98) {
      drawLowPolySandboxIsland(
        ctx,
        frame,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        clampedMaxY,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        animTick,
        t.isDimmed,
        isBeingDragged,
        true,
      );
    }
    if (
      !deferCaptionsToVolumetricPass &&
      !shouldElevatePlanarTerritoryCaption3D(
        t.tid,
        t.bnd.info.case_id,
        t.isDimmed,
        activelyDraggedTerritoryId,
      )
    ) {
      drawMinimalTerritoryCaption3D(
        ctx,
        frame,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        t.isDimmed,
        isBeingDragged,
        t.captionLayout,
        terrLod,
      );
    }

    if (
      volMix < 0.5 &&
      terrLod.fullAlpha > 0.01 &&
      wb.activeLayoutAlgo === "chronological" &&
      t.bnd.info.kind !== "principle" &&
      t.bnd.nodeCount > 0
    ) {
      const terrMainNodes3d: Array<{
        node: SandboxScene3D["mappedNodes"][number]["n"];
        wx: number;
        wy: number;
      }> = [];
      for (let i = 0; i < scene.mappedNodes.length; i++) {
        const m = scene.mappedNodes[i];
        if (m.territoryKey !== t.tid || (m.n.branch_id && m.n.branch_id !== "main")) continue;
        const sbNode = scene.placedNodesByMappedIdx[i];
        if (sbNode) {
          terrMainNodes3d.push({ node: m.n, wx: sbNode.wx, wy: sbNode.wy });
        }
      }
      const timeBands3d = computeTerritoryChronologicalTimeBands(
        terrMainNodes3d,
        { minX: t.smoothBnd.minX, maxX: clampedMaxX },
        "3d",
        undatedLabel3d,
      );
      if (timeBands3d.length > 0) {
        let minSwimlaneY3d = Number.POSITIVE_INFINITY;
        const lanes3d = territoryWhatIfLanes3d.get(t.tid);
        if (lanes3d && lanes3d.size > 0) {
          for (const laneBnd of lanes3d.values()) {
            if (Number.isFinite(laneBnd.minY)) {
              minSwimlaneY3d = Math.min(minSwimlaneY3d, laneBnd.minY - 36);
            }
          }
        }
        const effectiveMaxY3d = Number.isFinite(minSwimlaneY3d)
          ? Math.min(clampedMaxY, minSwimlaneY3d)
          : clampedMaxY;
        drawChronologicalTimeBands3D(
          ctx,
          frame,
          timeBands3d,
          t.smoothBnd.minY,
          effectiveMaxY3d,
          rig,
          t.focusAlpha,
          t.isDimmed,
        );
      }
    }
    if (terrLod.fullAlpha > 0.01 && volMix < 0.98) {
      const props = frame.theme.modules.territory_props;
      if (isModuleTransitioning(frame, "territory_props")) {
        const smoothMix = frame.mix * frame.mix * (3.0 - 2.0 * frame.mix);
        if (1.0 - smoothMix > 0.02) {
          ctx.save();
          ctx.globalAlpha = 1.0 - smoothMix;
          drawTerritorySceneProps3D(
            ctx,
            frame.previous.modules.territory_props,
            t.smoothBnd.minX,
            t.smoothBnd.minY,
            clampedMaxX,
            clampedMaxY,
            rig,
            t.focusAlpha,
            animTick,
            t.isDimmed,
            (1.0 - smoothMix) * terrLod.fullAlpha,
          );
          ctx.restore();
        }
        if (smoothMix > 0.02) {
          ctx.save();
          ctx.globalAlpha = smoothMix;
          drawTerritorySceneProps3D(
            ctx,
            props,
            t.smoothBnd.minX,
            t.smoothBnd.minY,
            clampedMaxX,
            clampedMaxY,
            rig,
            t.focusAlpha,
            animTick,
            t.isDimmed,
            smoothMix * terrLod.fullAlpha,
          );
          ctx.restore();
        }
      } else {
        drawTerritorySceneProps3D(
          ctx,
          props,
          t.smoothBnd.minX,
          t.smoothBnd.minY,
          clampedMaxX,
          clampedMaxY,
          rig,
          t.focusAlpha,
          animTick,
          t.isDimmed,
          terrLod.fullAlpha,
        );
      }
    }

    // ── Layer 1.5: 3D Counterfactual Parallel Swimlane Zones (`what-if/*`) on Territory Slab Deck ──
    const lanes3d = territoryWhatIfLanes3d.get(t.tid);
    const glActiveForTerr = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
    if (lanes3d && lanes3d.size > 0 && volMix < 0.5) {
      for (const [branchId, laneBnd] of lanes3d.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch3d.get(branchId);
        branchFocusCtx3d ??= buildBranchFocusContext();
        const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx3d);
        const laneHeaderKey3d = `whatif-lane-3d::${t.tid}::${branchId}`;
        const isLaneBeingDragged = wb.activelyDraggedSwimlaneKey === laneHeaderKey3d;
        const isLaneHovered =
          wb.hoveredWhatIfBranchId === branchId ||
          wb.hoveredSwimlaneHeaderKey === laneHeaderKey3d ||
          wb.hoveredWhatIfChipKey === laneHeaderKey3d ||
          isLaneBeingDragged;

        const lx0 = Math.max(t.smoothBnd.minX + 18, laneBnd.minX);
        const ly0 = Math.max(t.smoothBnd.minY + 42, laneBnd.minY - 36);
        const lx1 = Math.min(clampedMaxX - 18, Math.max(lx0 + 188, laneBnd.maxX));
        const ly1 = Math.min(clampedMaxY - 18, Math.max(ly0 + 118, laneBnd.maxY + 8));

        const p0 = isoProject(lx0, ly0, 1.2);
        const p1 = isoProject(lx1, ly0, 1.2);
        const p2 = isoProject(lx1, ly1, 1.2);
        const p3 = isoProject(lx0, ly1, 1.2);
        const laneDeckAlpha = (t.isDimmed ? 0.22 : 0.88) * laneFocusProfile.alphaMultiplier;
        const laneFillColor = t.isDimmed ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill;
        const laneStrokeColor = t.isDimmed
          ? "rgba(148, 163, 184, 0.14)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.laneBorder;
        const laneBorderW = isLaneHovered ? 1.45 : 1.15;

        if (glActiveForTerr) {
          sharedCanvasGlyphPass.enqueueAffineQuad({
            originX: p0.x,
            originY: p0.y,
            axisXx: p1.x - p0.x,
            axisXy: p1.y - p0.y,
            axisYx: p3.x - p0.x,
            axisYy: p3.y - p0.y,
            fillColor: laneFillColor,
            borderColor: laneStrokeColor,
            borderWidth: laneBorderW,
            dashOn: 7,
            dashOff: 4,
            alpha: laneDeckAlpha,
          });
        } else {
          ctx.save();
          ctx.globalAlpha = laneDeckAlpha;
          ctx.fillStyle = laneFillColor;
          ctx.strokeStyle = laneStrokeColor;
          ctx.lineWidth = laneBorderW;
          ctx.setLineDash([7, 4]);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        // Planar 3D Swimlane Title projected onto the tilted `Z = 1.2` swimlane deck (0.00px drift, visual parity with Territory Captions)
        const friendlyName = formatWhatIfFriendlyName(branchId, wiDetail?.title);
        const pivotClean = wiDetail?.pivot_node_id?.replace(/^#/, "") || "";
        const laneBadgeText = pivotClean
          ? `#${pivotClean} (${laneBnd.count})`
          : `${laneBnd.count}`;
        const laneCaptionLayout = computeSwimlaneCaptionLayout3D(
          ctx,
          lx0,
          ly0,
          lx1,
          rig,
          friendlyName,
          laneBadgeText,
        );

        ctx.save();
        ctx.globalAlpha *= laneFocusProfile.alphaMultiplier;
        drawMinimalSwimlaneCaption3D(
          ctx,
          laneCaptionLayout,
          wiToken,
          t.focusAlpha,
          isLaneHovered,
          t.isDimmed,
          isLaneBeingDragged,
          laneFocusProfile.alphaMultiplier,
          laneHeaderKey3d,
        );
        ctx.restore();

        nextSwimlaneHeaderHitBoxes.push({
          key: laneHeaderKey3d,
          case_id: t.tid,
          branch_id: branchId,
          pivot_node_id: pivotClean,
          title: friendlyName,
          titleTruncated: laneCaptionLayout.fittedTitle !== friendlyName,
          wx: laneCaptionLayout.headerWx,
          wy: laneCaptionLayout.headerWy,
          ww: laneCaptionLayout.headerWw,
          wh: laneCaptionLayout.headerWh,
          isSelectable: t.isSelectable,
          headerOriginX: laneCaptionLayout.originX,
          headerOriginY: laneCaptionLayout.originY,
          headerTx: laneCaptionLayout.tx,
          headerTy: laneCaptionLayout.ty,
          headerBx: laneCaptionLayout.bx,
          headerBy: laneCaptionLayout.by,
          headerLocalMinX: laneCaptionLayout.localMinX,
          headerLocalMaxX: laneCaptionLayout.localMaxX,
          headerLocalMinY: laneCaptionLayout.localMinY,
          headerLocalMaxY: laneCaptionLayout.localMaxY,
        });
      }
    }
  }
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (gl) {
    const { sdfScene } = gpuPass;
    const dpr = sdfScene.dpr || 1;
    const viewportW = Math.max(1, sdfScene.pixelWidth / dpr);
    const viewportH = Math.max(1, sdfScene.pixelHeight / dpr);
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
  }
}

/**
 * Draws elevated territory captions during the `node_captions` pass (after 3D edges, particles,
 * and sculptures, while staying below `#ks-canvas-overlay` expanded node detail cards):
 * - In volumetric 3D (`volMix >= 0.5`): draws occlusion-resolved, stemless crown plaques (`CASE` /
 *   `PRINCIPLE` badges + far-distance declutter/aggregation).
 * - In planar 2.5D (`volMix < 0.5`): draws only hovered/dragged/easing-out slab titles so hovering
 *   a title covered by a tall foreground sculpture or arch edge lifts it cleanly above geometry.
 */
export function drawVolumetricTerritoryCaptions3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  activelyDraggedTerritoryId: string | null,
  scene: SandboxScene3D,
  territoryLayout: SandboxTerritoryLayout3D,
  gpuPass: SandboxGpuSlabState3D,
) {
  const volMix = isVolumetric3DSceneActive() ? 1.0 : wb.volumetric3DMix;
  const { rig } = scene;
  const { preparedTerritories } = territoryLayout;
  if (preparedTerritories.length === 0) return;

  const flushGlyphPass = () => {
    const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
    if (!gl) return;
    const { sdfScene } = gpuPass;
    const dpr = sdfScene.dpr || 1;
    const viewportW = Math.max(1, sdfScene.pixelWidth / dpr);
    const viewportH = Math.max(1, sdfScene.pixelHeight / dpr);
    sharedCanvasGlyphPass.flush(gl, {
      viewportW,
      viewportH,
      pixelWidth: sdfScene.pixelWidth,
      pixelHeight: sdfScene.pixelHeight,
      dpr,
      panX: sdfScene.panX,
      panY: sdfScene.panY,
      zoom: sdfScene.zoom,
    });
  };

  if (volMix < 0.5) {
    let drewElevated = false;
    for (const t of preparedTerritories) {
      if (
        !shouldElevatePlanarTerritoryCaption3D(
          t.tid,
          t.bnd.info.case_id,
          t.isDimmed,
          activelyDraggedTerritoryId,
        )
      ) {
        continue;
      }
      drewElevated = true;
      const isBeingDragged = activelyDraggedTerritoryId === t.bnd.info.case_id;
      drawMinimalTerritoryCaption3D(
        ctx,
        frame,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        t.clampedMaxX,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        t.isDimmed,
        isBeingDragged,
        t.captionLayout,
        { reducedAlpha: 1, fullAlpha: 1 },
      );
    }
    if (drewElevated) {
      flushGlyphPass();
    }
    return;
  }

  const baseTerrLodAlphas = stepLodDetailAlphas(
    "terr-caption-3d::base",
    resolveTerritoryCaptionLodTier(wb.zoom, false),
    wb.lastFrameDt,
  );
  // Draw back-to-front by 3D depth, keeping any hovered or dragged territory title on top
  const deferredTop: typeof preparedTerritories = [];
  const drawOne = (t: (typeof preparedTerritories)[number]) => {
    if (t.volumetricAlpha <= 0.01) return;
    const isBeingDragged = activelyDraggedTerritoryId === t.bnd.info.case_id;
    const isTerrFocusedOrHovered =
      t.focusAlpha > 0.5 ||
      wb.hoveredTerritoryId === t.tid ||
      wb.hoveredTerritoryHeaderId === t.tid ||
      isBeingDragged;
    const terrLod = isTerrFocusedOrHovered
      ? { tier: "full" as const, reducedAlpha: 1, fullAlpha: 1 }
      : t.volumetricIsLandmark && baseTerrLodAlphas.reducedAlpha < 0.99
        ? {
            tier: baseTerrLodAlphas.tier === "full" ? ("full" as const) : ("reduced" as const),
            reducedAlpha: 1,
            fullAlpha: baseTerrLodAlphas.fullAlpha,
          }
        : baseTerrLodAlphas;
    drawMinimalTerritoryCaption3D(
      ctx,
      frame,
      t.smoothBnd.minX,
      t.smoothBnd.minY,
      t.clampedMaxX,
      rig,
      t.bnd.info,
      t.bnd.nodeCount,
      t.focusAlpha,
      t.isDimmed,
      isBeingDragged,
      t.captionLayout,
      terrLod,
      t.volumetricAlpha,
    );
  };

  for (const t of preparedTerritories) {
    const isTop =
      activelyDraggedTerritoryId === t.bnd.info.case_id ||
      wb.hoveredTerritoryHeaderId === t.tid;
    if (isTop) {
      deferredTop.push(t);
    } else {
      drawOne(t);
    }
  }
  for (const t of deferredTop) {
    drawOne(t);
  }

  flushGlyphPass();
}
