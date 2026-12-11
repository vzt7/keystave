// 2D territory frames, headers and what-if swimlanes.
import { computeNodeBranchFocusProfile } from "../../../diffAndWhatIf.ts";
import { t } from "../../core/i18n.ts";
import { wb } from "../../core/state.ts";
import { formatWhatIfFriendlyName, getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import { getInterpolatedTerritoryBounds } from "../../layout/projectLayout.ts";
import { computeTerritoryChronologicalTimeBands } from "../../layout/territoryNodeOffsets.ts";
import type {
  WorldPluginChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { stepTerritoryHeaderHoverMix } from "../captions3d.ts";
import { drawRoundedRect, lerpHexColor, truncateTextToWidth } from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { enqueueTerritoryGl2D, flushTerritoryPass2D } from "../gl/territoryPass2d.ts";
import { resolveTerritoryCaptionLodTier, stepLodDetailAlphas } from "../lod.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { computeVisibleWorldRect2D, isBoxVisible } from "../viewCulling.ts";
import type { WorkflowScene2D } from "./scene2d.ts";

/** Draws territory frames, headers and what-if swimlanes; records territory / swimlane hit boxes. */
export function drawWorkflowTerritories2D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  activelyDraggedNodeId: string | null,
  viewportW: number,
  viewportH: number,
  activelyDraggedTerritoryId: string | null,
  scene: WorkflowScene2D,
) {
  const {
    branchFocusCtx,
    getTerritoryScope,
    selectedCleanId,
    territoryBounds,
    territoryWhatIfLanes,
    whatIfDetailsByBranch,
  } = scene;
  const cardHex = frame.blend("surface.card");
  const cardRaisedHex = frame.blend("surface.cardRaised");
  const { tokens } = frame.theme;
  const tierHex = tokens["tier.principle"];
  const viewCenterWorldX = (viewportW * 0.44 - wb.panX) / wb.zoom;
  const viewCenterWorldY = (viewportH * 0.48 - wb.panY) / wb.zoom;
  const viewRect2d = computeVisibleWorldRect2D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  const baseTerrLodAlphas = stepLodDetailAlphas(
    "terr-caption-2d::base",
    resolveTerritoryCaptionLodTier(wb.zoom, false),
    wb.lastFrameDt,
  );

  // 1. Render 2D Document Territory Ranges (Item 3: Faded by default, Highlighted on Focus, Zero Header Overflow)
  const glRuntime = getActiveCanvasGlRuntime();
  const gl = glRuntime?.getGlContext() ?? null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const accentHex = frame.blend("accent.primary");
  const nextTerritoryBoxes: WorldTerritoryHitBox[] = [];
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  for (const [tid, bnd] of territoryBounds.entries()) {
    if (!Number.isFinite(bnd.minX) || (bnd.nodeCount === 0 && bnd.maxNodePresence < 0.08)) {
      continue;
    }
    const smoothBnd = getInterpolatedTerritoryBounds(
      `2d::bnd::${tid}`,
      bnd.minX,
      bnd.minY,
      bnd.maxX,
      bnd.maxY,
      activelyDraggedTerritoryId === tid || Boolean(activelyDraggedNodeId),
    );
    if (
      Math.abs(bnd.minX - smoothBnd.minX) > 0.25 ||
      Math.abs(bnd.minY - smoothBnd.minY) > 0.25 ||
      Math.abs(bnd.maxX - smoothBnd.maxX) > 0.25 ||
      Math.abs(bnd.maxY - smoothBnd.maxY) > 0.25
    ) {
      wb.hasPendingLayoutLerp = true;
    }
    const gx = smoothBnd.minX;
    const gy = smoothBnd.minY;
    const gw = Math.max(244, smoothBnd.maxX - smoothBnd.minX);
    const gh = Math.max(150, smoothBnd.maxY - smoothBnd.minY);
    const scopeInfo = getTerritoryScope(bnd.info);
    const isActiveDoc = scopeInfo.isActiveDoc;
    const isOtherDoc = scopeInfo.isDimmedOtherDoc;

    // Check if this territory is in viewport focus or hovered/selected
    const centerDist = Math.hypot(
      gx + gw * 0.5 - viewCenterWorldX,
      gy + gh * 0.5 - viewCenterWorldY,
    );
    const isViewportFocused = centerDist < 420 && wb.zoom >= 0.85;
    const activeTerritorySpotlightId = activelyDraggedTerritoryId || wb.hoveredTerritoryHeaderId;
    const isTerritoryFocused =
      !isOtherDoc &&
      (activeTerritorySpotlightId !== null
        ? activeTerritorySpotlightId === tid
        : bnd.hasFocusedOrHoveredNode ||
          wb.hoveredTerritoryId === tid ||
          (wb.hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = wb.territoryFocusAlphaMap.get(`2d::${tid}`) ?? 0.15;
    const targetFocus =
      isOtherDoc || (activeTerritorySpotlightId !== null && activeTerritorySpotlightId !== tid)
        ? 0.0
        : isTerritoryFocused
          ? 1.0
          : isActiveDoc
            ? 0.25
            : 0.0;
    const focusAlpha = prevFocus + (targetFocus - prevFocus) * 0.16;
    wb.territoryFocusAlphaMap.set(`2d::${tid}`, focusAlpha);

    const isTerritoryKeep =
      bnd.hasFocusedOrHoveredNode ||
      wb.hoveredTerritoryId === tid ||
      wb.hoveredTerritoryHeaderId === tid ||
      activelyDraggedTerritoryId === tid;
    if (!isTerritoryKeep && !isBoxVisible(gx, gy, gw, gh, viewRect2d)) {
      continue;
    }

    if (bnd.nodeCount > 0) {
      nextTerritoryBoxes.push({
        case_id: bnd.info.case_id,
        rel_path: bnd.info.rel_path,
        title: bnd.info.title,
        wx: gx,
        wy: gy,
        ww: gw,
        wh: gh,
        headerWx: gx + 6,
        headerWy: gy + 6,
        headerWw: Math.max(80, gw - 12),
        headerWh: 30,
        isActiveDoc,
        isSelectable: scopeInfo.isSelectable,
      });
    }

    const isOtherTerritorySpotlighted =
      !isOtherDoc && activeTerritorySpotlightId !== null && activeTerritorySpotlightId !== tid;
    const baseAlpha =
      (bnd.nodeCount > 0 ? 1.0 : bnd.maxNodePresence) * (isOtherTerritorySpotlighted ? 0.36 : 1.0);
    const isPrinciple = bnd.info.kind === "principle";
    const hdrX = gx + 8;
    const hdrY = gy + 8;
    const hdrW = Math.max(80, gw - 16);
    const hdrH = 26;
    const isHeaderActive =
      !isOtherDoc && (wb.hoveredTerritoryHeaderId === tid || activelyDraggedTerritoryId === tid);
    const headerHoverMix = stepTerritoryHeaderHoverMix(
      `2d::terr::${tid}`,
      isHeaderActive,
      wb.lastFrameDt,
    );
    const smoothHeaderHover =
      headerHoverMix * headerHoverMix * (3 - 2 * headerHoverMix);
    const terrLod =
      isTerritoryFocused || isHeaderActive
        ? { tier: "full" as const, reducedAlpha: 1, fullAlpha: 1 }
        : baseTerrLodAlphas;

    if (gl) {
      const lanesForTerr = territoryWhatIfLanes.get(tid);
      let timeBands: ReturnType<typeof computeTerritoryChronologicalTimeBands> = [];
      let bandTopY = hdrY + hdrH + 4;
      let bandBottomY = gy + gh - 8;
      if (
        terrLod.fullAlpha > 0.01 &&
        wb.activeLayoutAlgo === "chronological" &&
        !isPrinciple &&
        bnd.nodeCount > 0
      ) {
        const terrMainNodes: Array<{
          node: WorkflowScene2D["mappedNodes"][number]["n"];
          wx: number;
          wy: number;
        }> = [];
        for (let i = 0; i < scene.mappedNodes.length; i++) {
          const m = scene.mappedNodes[i];
          if (m.territoryKey !== tid || (m.n.branch_id && m.n.branch_id !== "main")) continue;
          const coord = scene.placedNodesByMappedIdx[i];
          if (coord) {
            terrMainNodes.push({ node: m.n, wx: coord.nodeWx, wy: coord.nodeWy });
          }
        }
        timeBands = computeTerritoryChronologicalTimeBands(
          terrMainNodes,
          { minX: gx, maxX: gx + gw },
          "2d",
          t("timeline.undated"),
        );
        if (timeBands.length > 0) {
          let minSwimlaneY = Number.POSITIVE_INFINITY;
          if (lanesForTerr && lanesForTerr.size > 0) {
            for (const laneBnd of lanesForTerr.values()) {
              if (Number.isFinite(laneBnd.minY)) {
                minSwimlaneY = Math.min(minSwimlaneY, laneBnd.minY - 42);
              }
            }
          }
          bandBottomY = Math.max(
            bandTopY + 56,
            Math.min(gy + gh - 8, Number.isFinite(minSwimlaneY) ? minSwimlaneY : gy + gh - 8),
          );
        }
      }

      const swimlanes: Parameters<typeof enqueueTerritoryGl2D>[2]["swimlanes"] = [];
      if (lanesForTerr && lanesForTerr.size > 0) {
        for (const [branchId, laneBnd] of lanesForTerr.entries()) {
          if (!Number.isFinite(laneBnd.minX)) continue;
          const wiToken = getWhatIfBranchVisualToken(branchId);
          const wiDetail = whatIfDetailsByBranch.get(branchId);
          const laneHeaderKey = `whatif-lane-2d::${tid}::${branchId}`;
          const isLaneHovered =
            wb.hoveredWhatIfBranchId === branchId ||
            wb.hoveredSwimlaneHeaderKey === laneHeaderKey ||
            wb.hoveredWhatIfChipKey === laneHeaderKey ||
            wb.activelyDraggedSwimlaneKey === laneHeaderKey;
          const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx);
          const lx = Math.max(gx + 8, laneBnd.minX - 14);
          const ly = Math.max(gy + 40, laneBnd.minY - 38);
          const lw = Math.min(gx + gw - 8 - lx, Math.max(236, laneBnd.maxX - laneBnd.minX + 28));
          const lh = Math.min(gy + gh - 8 - ly, Math.max(124, laneBnd.maxY - laneBnd.minY + 50));
          swimlanes.push({
            branchId,
            laneHeaderKey,
            lx,
            ly,
            lw,
            lh,
            count: laneBnd.count,
            isLaneHovered,
            alphaMultiplier: laneFocusProfile.alphaMultiplier,
            wiToken,
            wiTitle: wiDetail?.title,
            pivotNodeId: wiDetail?.pivot_node_id,
            isSelectable: scopeInfo.isSelectable,
          });
        }
      }

      enqueueTerritoryGl2D(
        gl,
        ctx,
        {
          tid,
          gx,
          gy,
          gw,
          gh,
          baseAlpha,
          focusAlpha,
          isOtherDoc,
          isPrinciple,
          isHeaderActive,
          headerHoverMix,
          cardHex,
          cardRaisedHex,
          tierHex,
          accentHex,
          tokens,
          info: bnd.info,
          nodeCount: bnd.nodeCount,
          terrLod,
          lastTerritoryHitBox:
            bnd.nodeCount > 0 && nextTerritoryBoxes.length > 0
              ? nextTerritoryBoxes[nextTerritoryBoxes.length - 1]!
              : null,
          timeBands,
          bandTopY,
          bandBottomY,
          swimlanes,
          nextSwimlaneHeaderHitBoxes,
        },
        dpr,
      );
      continue;
    }

    ctx.save();
    ctx.globalAlpha = baseAlpha;
    // Clip to territory rounded rect so nothing ever bleeds outside the doc range
    drawRoundedRect(ctx, gx, gy, gw, gh, 10);
    ctx.fillStyle = isOtherDoc
      ? "rgba(12, 13, 18, 0.07)"
      : hexToRgba(cardHex, 0.22 + focusAlpha * 0.24);
    ctx.fill();

    const restBorderHex = isPrinciple ? tierHex : "#FFFFFF";
    const hoverBorderHex = isPrinciple ? tierHex : accentHex;
    const restBorderAlpha = isPrinciple ? 0.10 + focusAlpha * 0.24 : 0.075 + focusAlpha * 0.14;
    ctx.strokeStyle = isOtherDoc
      ? "rgba(148, 163, 184, 0.032)"
      : hexToRgba(
          smoothHeaderHover > 0.01
            ? lerpHexColor(restBorderHex, hoverBorderHex, smoothHeaderHover)
            : restBorderHex,
          restBorderAlpha + (0.58 - restBorderAlpha) * smoothHeaderHover,
        );
    const restBorderW = 1 + focusAlpha * 0.4;
    ctx.lineWidth = isOtherDoc ? 1 : restBorderW + (1.25 - restBorderW) * smoothHeaderHover;
    ctx.stroke();
    ctx.clip();

    // Top Info Bar inside 2D Doc Territory (borderless tinted strip -> zero nested border)
    const restHdrAlpha = 0.28 + focusAlpha * 0.36;
    const hdrHex =
      smoothHeaderHover > 0.01
        ? lerpHexColor(cardRaisedHex, "#FFFFFF", 0.1 * smoothHeaderHover)
        : cardRaisedHex;
    ctx.fillStyle = isOtherDoc
      ? "rgba(18, 19, 25, 0.12)"
      : hexToRgba(hdrHex, restHdrAlpha + (0.72 - restHdrAlpha) * smoothHeaderHover);
    drawRoundedRect(ctx, hdrX, hdrY, hdrW, hdrH, 6);
    ctx.fill();

    if (terrLod.reducedAlpha > 0.01) {
      const contentAlpha = (isOtherDoc ? 0.26 : 0.66 + focusAlpha * 0.30) * terrLod.reducedAlpha;
      ctx.save();
      ctx.beginPath();
      ctx.rect(hdrX + 4, hdrY, hdrW - 8, hdrH);
      ctx.clip();
      ctx.globalAlpha = contentAlpha;

      // 1) Compact Left Kind Badge Pill
      const badgeLabel = isPrinciple ? "PRINCIPLE" : "CASE";
      ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
      const badgeW = ctx.measureText(badgeLabel).width + 12;
      ctx.fillStyle = isOtherDoc
        ? "rgba(148, 163, 184, 0.08)"
        : isPrinciple
          ? hexToRgba(tierHex, 0.18)
          : "rgba(255, 255, 255, 0.07)";
      drawRoundedRect(ctx, hdrX + 6, hdrY + 5, badgeW, 16, 4);
      ctx.fill();
      ctx.fillStyle = isOtherDoc ? "#64748B" : isPrinciple ? tierHex : tokens["ink.muted"];
      ctx.fillText(badgeLabel, hdrX + 12, hdrY + 16);

      // 2) Right Metadata (only show in full LOD tier)
      let rightMetaW = 0;
      if (terrLod.fullAlpha > 0.01) {
        const rightMetaText =
          hdrW > 430 ? `${bnd.info.rel_path} (${bnd.nodeCount})` : `${bnd.nodeCount}N`;
        ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
        rightMetaW = ctx.measureText(rightMetaText).width;
        ctx.save();
        ctx.globalAlpha = contentAlpha * terrLod.fullAlpha;
        ctx.fillStyle = tokens["ink.faint"];
        ctx.fillText(rightMetaText, hdrX + hdrW - rightMetaW - 8, hdrY + 16.5);
        ctx.restore();
      }

      // 3) Truncated Document Title in between (guaranteed zero overlap / zero overflow)
      const titleStartX = hdrX + 6 + badgeW + 8;
      const maxTitleW = Math.max(24, hdrX + hdrW - rightMetaW - 18 - titleStartX);
      ctx.fillStyle = isOtherDoc ? "#71717A" : tokens["ink.primary"];
      ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
      const fittedTitle = truncateTextToWidth(ctx, bnd.info.title, maxTitleW);
      if (bnd.nodeCount > 0 && nextTerritoryBoxes.length > 0) {
        nextTerritoryBoxes[nextTerritoryBoxes.length - 1].titleTruncated =
          fittedTitle !== bnd.info.title;
      }
      ctx.fillText(fittedTitle, titleStartX, hdrY + 16.8);

      ctx.restore();
    }

    // 3b) Chronological Time Bands & Top Axis Tick Labels (`wb.activeLayoutAlgo === "chronological"` only)
    const lanesForTerr = territoryWhatIfLanes.get(tid);
    if (
      terrLod.fullAlpha > 0.01 &&
      wb.activeLayoutAlgo === "chronological" &&
      !isPrinciple &&
      bnd.nodeCount > 0
    ) {
      const terrMainNodes: Array<{
        node: WorkflowScene2D["mappedNodes"][number]["n"];
        wx: number;
        wy: number;
      }> = [];
      for (let i = 0; i < scene.mappedNodes.length; i++) {
        const m = scene.mappedNodes[i];
        if (m.territoryKey !== tid || (m.n.branch_id && m.n.branch_id !== "main")) continue;
        const coord = scene.placedNodesByMappedIdx[i];
        if (coord) {
          terrMainNodes.push({ node: m.n, wx: coord.nodeWx, wy: coord.nodeWy });
        }
      }

      const timeBands = computeTerritoryChronologicalTimeBands(
        terrMainNodes,
        { minX: gx, maxX: gx + gw },
        "2d",
        t("timeline.undated"),
      );
      if (timeBands.length > 0) {
        let minSwimlaneY = Number.POSITIVE_INFINITY;
        if (lanesForTerr && lanesForTerr.size > 0) {
          for (const laneBnd of lanesForTerr.values()) {
            if (Number.isFinite(laneBnd.minY)) {
              minSwimlaneY = Math.min(minSwimlaneY, laneBnd.minY - 42);
            }
          }
        }
        const bandTopY = hdrY + hdrH + 4;
        const bandBottomY = Math.max(
          bandTopY + 56,
          Math.min(gy + gh - 8, Number.isFinite(minSwimlaneY) ? minSwimlaneY : gy + gh - 8),
        );

        ctx.save();
        ctx.globalAlpha = isOtherDoc ? 0.22 : 0.62 + focusAlpha * 0.34;
        for (const band of timeBands) {
          const bw = Math.max(44, band.maxX - band.minX);

          if (band.dividerX !== null) {
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([3, 4]);
            ctx.strokeStyle = isOtherDoc
              ? "rgba(148, 163, 184, 0.06)"
              : "rgba(255, 255, 255, 0.085)";
            ctx.lineWidth = 1;
            ctx.moveTo(band.dividerX, bandTopY + 2);
            ctx.lineTo(band.dividerX, bandBottomY - 4);
            ctx.stroke();
            ctx.restore();
          }

          // Bottom-Right Time Stamp Pill inside each chronological sub-zone (`band`)
          const tickLabelMaxW = Math.max(32, bw - 20);
          ctx.font = `500 9.5px "JetBrains Mono", "SF Mono", monospace`;
          const fittedTick = truncateTextToWidth(ctx, band.label, tickLabelMaxW);
          const tickTextW = ctx.measureText(fittedTick).width;
          const pillW = Math.min(bw - 8, Math.ceil(tickTextW + 18));
          const pillH = 15;
          const pillX = Math.max(band.minX + 4, band.maxX - pillW - 5);
          const pillY = Math.max(bandTopY + 4, bandBottomY - pillH - 4);

          ctx.fillStyle = band.isUndated
            ? "rgba(148, 163, 184, 0.08)"
            : hexToRgba(accentHex, 0.11);
          drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
          ctx.fill();

          ctx.fillStyle = band.isUndated ? "#71717A" : accentHex;
          ctx.beginPath();
          ctx.arc(pillX + 6, pillY + 7.5, 2.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = isOtherDoc
            ? "#64748B"
            : band.isUndated
              ? tokens["ink.faint"]
              : tokens["ink.muted"];
          ctx.fillText(fittedTick, pillX + 11.5, pillY + 10.8);
        }
        ctx.restore();
      }
    }

    // 4) Counterfactual Parallel Swimlane Sub-Zones (`what-if/*`) inside 2D Territory
    if (lanesForTerr && lanesForTerr.size > 0) {
      for (const [branchId, laneBnd] of lanesForTerr.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch.get(branchId);
        const laneHeaderKey = `whatif-lane-2d::${tid}::${branchId}`;
        const isLaneHovered =
          wb.hoveredWhatIfBranchId === branchId ||
          wb.hoveredSwimlaneHeaderKey === laneHeaderKey ||
          wb.hoveredWhatIfChipKey === laneHeaderKey ||
          wb.activelyDraggedSwimlaneKey === laneHeaderKey;
        const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx);

        const lx = Math.max(gx + 8, laneBnd.minX - 14);
        const ly = Math.max(gy + 40, laneBnd.minY - 38);
        const lw = Math.min(gx + gw - 8 - lx, Math.max(236, laneBnd.maxX - laneBnd.minX + 28));
        const lh = Math.min(gy + gh - 8 - ly, Math.max(124, laneBnd.maxY - laneBnd.minY + 50));

        ctx.save();
        ctx.globalAlpha = (isOtherDoc ? 0.25 : 0.88) * laneFocusProfile.alphaMultiplier;
        ctx.fillStyle = isOtherDoc ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill;
        ctx.strokeStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.14)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.laneBorder;
        ctx.lineWidth = isLaneHovered ? 1.45 : 1.15;
        ctx.setLineDash([7, 4]);
        drawRoundedRect(ctx, lx, ly, lw, lh, 8);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        // Swimlane Header Bar aligned with 2D Territory Header Typography (`[● WHAT-IF]` + `Plus Jakarta Sans` Title + Right Meta)
        const laneHdrX = lx + 6;
        const laneHdrY = ly + 5;
        const laneHdrW = Math.max(80, lw - 12);
        const laneHdrH = 24;
        if (isLaneHovered && !isOtherDoc) {
          ctx.fillStyle = hexToRgba(wiToken.accentHex, 0.14);
          drawRoundedRect(ctx, laneHdrX, laneHdrY, laneHdrW, laneHdrH, 5.5);
          ctx.fill();
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(laneHdrX + 2, laneHdrY, laneHdrW - 4, laneHdrH);
        ctx.clip();

        // 1) Compact Left `[● WHAT-IF]` Badge Pill (borderless tinted pill matching CASE/PRINCIPLE)
        const laneBadgeLabel = "WHAT-IF";
        ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
        const laneBadgeW = ctx.measureText(laneBadgeLabel).width + 19;
        ctx.fillStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.08)"
          : isLaneHovered
            ? hexToRgba(wiToken.accentHex, 0.28)
            : wiToken.badgeBg;
        drawRoundedRect(ctx, laneHdrX + 4, laneHdrY + 4, laneBadgeW, 16, 4);
        ctx.fill();

        ctx.fillStyle = isOtherDoc ? "#64748B" : wiToken.accentHex;
        ctx.beginPath();
        ctx.arc(laneHdrX + 10.5, laneHdrY + 12, 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isOtherDoc ? "#64748B" : isLaneHovered ? "#FFFFFF" : wiToken.textHex;
        ctx.fillText(laneBadgeLabel, laneHdrX + 16.5, laneHdrY + 15);

        // 2) Right Metadata (`#<pivot> (<N>N)` or `<N>N`)
        const pivotClean = wiDetail?.pivot_node_id?.replace(/^#/, "");
        const laneRightMeta =
          pivotClean && laneHdrW > 300
            ? `#${pivotClean} (${laneBnd.count}N)`
            : `${laneBnd.count}N`;
        ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
        const laneRightMetaW = ctx.measureText(laneRightMeta).width;
        ctx.fillStyle = isOtherDoc ? "#64748B" : tokens["ink.muted"];
        ctx.fillText(
          laneRightMeta,
          laneHdrX + laneHdrW - laneRightMetaW - 6,
          laneHdrY + 15.5,
        );

        // 3) Truncated Swimlane Title in between (`600 12px Plus Jakarta Sans` matching Territory Title)
        const friendlyName = formatWhatIfFriendlyName(branchId, wiDetail?.title);
        const laneTitleStartX = laneHdrX + 4 + laneBadgeW + 8;
        const maxLaneTitleW = Math.max(
          24,
          laneHdrX + laneHdrW - laneRightMetaW - 14 - laneTitleStartX,
        );
        ctx.fillStyle = isOtherDoc ? "#71717A" : isLaneHovered ? "#FFFFFF" : tokens["ink.primary"];
        ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
        const fittedLaneTitle = truncateTextToWidth(ctx, friendlyName, maxLaneTitleW);
        ctx.fillText(
          fittedLaneTitle,
          laneTitleStartX,
          laneHdrY + 15.8,
        );
        ctx.restore();

        nextSwimlaneHeaderHitBoxes.push({
          key: laneHeaderKey,
          case_id: tid,
          branch_id: branchId,
          pivot_node_id: pivotClean || "",
          title: friendlyName,
          titleTruncated: fittedLaneTitle !== friendlyName,
          wx: laneHdrX,
          wy: laneHdrY,
          ww: laneHdrW,
          wh: laneHdrH,
          isSelectable: scopeInfo.isSelectable,
        });
        ctx.restore();
      }
    }

    ctx.restore();
  }
  if (gl) {
    flushTerritoryPass2D(gl, {
      viewportW,
      viewportH,
      dpr,
      panX: wb.panX,
      panY: wb.panY,
      zoom: wb.zoom,
    });
  }
  wb.renderedTerritoryHitBoxes = nextTerritoryBoxes;
  return { nextPluginChipHitBoxes, nextSwimlaneHeaderHitBoxes, nextWhatIfChipHitBoxes };
}

export type WorkflowTerritoryPass2D = ReturnType<typeof drawWorkflowTerritories2D>;
