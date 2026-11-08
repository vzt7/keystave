// 3D territory islands: depth-sorted layout, hit boxes, captions and what-if swimlanes.
import { computeNodeBranchFocusProfile } from "../../../diffAndWhatIf.ts";
import { t } from "../../core/i18n.ts";
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import { formatWhatIfFriendlyName, getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { TerritoryLayoutInfo } from "../../layout/layoutTypes.ts";
import { getInterpolatedTerritoryBounds } from "../../layout/projectLayout.ts";
import { computeTerritoryChronologicalTimeBands } from "../../layout/territoryNodeOffsets.ts";
import type { WorldTerritoryHitBox } from "../canvasTypes.ts";
import {
  computeSwimlaneCaptionLayout3D,
  computeTerritoryCaptionLayout3D,
  drawChronologicalTimeBands3D,
  drawMinimalSwimlaneCaption3D,
  drawMinimalTerritoryCaption3D,
  type TerritoryCaptionLayout3D,
} from "../captions3d.ts";
import { drawLowPolySandboxIsland, drawTerritorySceneProps3D } from "../sandboxProps3d.ts";
import { sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { resolveTerritoryCaptionLodTier, stepLodDetailAlphas } from "../lod.ts";
import { getVisibleCanvasCenterX } from "../sceneBounds.ts";
import { type FrameTheme, isModuleTransitioning } from "../theme/frameTheme.ts";
import { computeVisibleCanvasRect3D, isBoxVisible } from "../viewCulling.ts";
import type { SandboxGpuPass3D } from "./gpuScene3d.ts";
import type { SandboxScene3D } from "./scene3d.ts";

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
  const volumetricActive = isVolumetric3DSceneActive() || wb.volumetric3DMix > 0.05;
  const preparedTerritories: Array<{
    tid: string;
    bnd: {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      minZ: number;
      maxZ: number;
      sumZ: number;
      zCount: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    };
    smoothBnd: { minX: number; minY: number; maxX: number; maxY: number };
    centerZ: number;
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
    const isTerritoryFocused =
      !isOtherDocDimmed &&
      (bnd.hasFocusedOrHoveredNode ||
        wb.hoveredTerritoryId === tid ||
        activelyDraggedTerritoryId === tid ||
        (wb.hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = wb.territoryFocusAlphaMap.get(`3d::${tid}`) ?? 0.15;
    const targetFocus = isOtherDocDimmed ? 0.0 : isTerritoryFocused ? 1.0 : isActiveDoc ? 0.25 : 0.0;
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

    const captionZ = volumetricActive
      ? Number.isFinite(bnd.maxZ)
        ? bnd.maxZ + 38
        : centerZ + 38
      : 0.5;
    const captionLayout = computeTerritoryCaptionLayout3D(
      ctx,
      smoothBnd.minX,
      smoothBnd.minY,
      clampedMaxX,
      rig,
      bnd.info.title,
      bnd.nodeCount,
      { baseZ: captionZ, billboard: volumetricActive },
    );

    preparedTerritories.push({
      tid,
      bnd,
      smoothBnd,
      centerZ,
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
    });
  }

  // Sort territory islands back-to-front by 3D camera depth (`b.centerDepth - a.centerDepth`)
  preparedTerritories.sort((a, b) => b.centerDepth - a.centerDepth);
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
      isActiveDoc: t.isActiveDoc,
      isSelectable: t.isSelectable,
    });
  }
  wb.renderedTerritoryHitBoxes = nextTerritoryBoxes;
  return { preparedTerritories };
}

export type SandboxTerritoryLayout3D = ReturnType<typeof layoutSandboxTerritories3D>;

/** Draws territory props, captions and what-if swimlane captions; records swimlane header hit boxes. */
export function drawSandboxTerritoryCaptions3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  animTick: number,
  activelyDraggedTerritoryId: string | null,
  scene: SandboxScene3D,
  territoryLayout: SandboxTerritoryLayout3D,
  gpuPass: SandboxGpuPass3D,
) {
  const {
    branchFocusCtx3d,
    isoProject,
    rig,
    territoryWhatIfLanes3d,
    whatIfDetailsByBranch3d,
  } = scene;
  const { preparedTerritories } = territoryLayout;
  const { gpuSlabsRendered, nextSwimlaneHeaderHitBoxes, sdfScene } = gpuPass;
  const volMix = isVolumetric3DSceneActive() ? 1.0 : wb.volumetric3DMix;
  const glForOrbit = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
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
    if (volMix > 0.02) {
      // Draw lightweight 3D Orbital Cluster Ring & Vertical Altitude Tethers in Volumetric 3D Space
      const cxWorld = (t.smoothBnd.minX + clampedMaxX) * 0.5;
      const cyWorld = (t.smoothBnd.minY + clampedMaxY) * 0.5;
      const rxWorld = Math.max(96, (clampedMaxX - t.smoothBnd.minX) * 0.44);
      const ryWorld = Math.max(88, (clampedMaxY - t.smoothBnd.minY) * 0.44);
      const isPrinciple = t.bnd.info.kind === "principle";
      const ringColor = t.isDimmed
        ? "#52525B"
        : isPrinciple
          ? frame.theme.tokens["tier.principle"]
          : frame.blend("accent.primary");
      const ringAlpha = volMix * (t.isDimmed ? 0.14 : 0.24 + t.focusAlpha * 0.36);
      if (glForOrbit) {
        const cPt = isoProject(cxWorld, cyWorld, t.centerZ);
        const aPt = isoProject(cxWorld + rxWorld, cyWorld, t.centerZ);
        const bPt = isoProject(cxWorld, cyWorld + ryWorld, t.centerZ);
        sharedCanvasGlyphPass.enqueueAffineDashedRing({
          centerX: cPt.x,
          centerY: cPt.y,
          semiAxisAx: aPt.x - cPt.x,
          semiAxisAy: aPt.y - cPt.y,
          semiAxisBx: bPt.x - cPt.x,
          semiAxisBy: bPt.y - cPt.y,
          strokeColor: ringColor,
          lineWidthPx: (isTerrFocusedOrHovered ? 1.45 : 1.05) * (sdfScene.dpr || 1),
          dashDuty: 6.0 / 11.0,
          alpha: ringAlpha,
        });
      } else {
        ctx.save();
        ctx.globalAlpha = ringAlpha;
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = isTerrFocusedOrHovered ? 1.45 : 1.05;
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        for (let sIdx = 0; sIdx <= 32; sIdx++) {
          const ang = (sIdx / 32) * Math.PI * 2;
          const pt = isoProject(
            cxWorld + Math.cos(ang) * rxWorld,
            cyWorld + Math.sin(ang) * ryWorld,
            t.centerZ,
          );
          if (sIdx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      if (terrLod.reducedAlpha > 0.05) {
        for (let i = 0; i < scene.mappedNodes.length; i++) {
          const m = scene.mappedNodes[i];
          if (m.territoryKey !== t.tid) continue;
          const sbNode = scene.placedNodesByMappedIdx[i];
          if (!sbNode || Math.abs(sbNode.wz - t.centerZ) < 10) continue;
          const anchorPt = isoProject(sbNode.wx, sbNode.wy, t.centerZ);
          const tetherAlpha =
            volMix *
            terrLod.reducedAlpha *
            sbNode.visualOpacity *
            (t.isDimmed ? 0.14 : 0.28 + sbNode.emphMix * 0.34);
          if (glForOrbit) {
            sharedCanvasCardPass2D.enqueueCircle({
              cx: anchorPt.x,
              cy: anchorPt.y,
              r: 2.2,
              fillColor: sbNode.smoothAccent,
              alpha: tetherAlpha * 1.15,
            });
          } else {
            ctx.save();
            ctx.globalAlpha = tetherAlpha;
            ctx.strokeStyle = sbNode.smoothAccent;
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(anchorPt.x, anchorPt.y);
            ctx.lineTo(sbNode.topX, sbNode.topY);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
        }
      }
    }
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
      );
    } else {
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
    if (lanes3d && lanes3d.size > 0) {
      for (const [branchId, laneBnd] of lanes3d.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch3d.get(branchId);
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
          ? `· #${pivotClean} · ${laneBnd.count}`
          : `· ${laneBnd.count}`;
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
