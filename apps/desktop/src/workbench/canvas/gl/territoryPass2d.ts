// WebGL2 instanced 2D territory, header, time-band, and swimlane pass (`T2.4`).
import { wb } from "../../core/state.ts";
import { formatWhatIfFriendlyName, type getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type { WorldSwimlaneHeaderHitBox, WorldTerritoryHitBox } from "../canvasTypes.ts";

type WhatIfBranchVisualToken = ReturnType<typeof getWhatIfBranchVisualToken>;
import { lerpHexColor, truncateTextToWidth } from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import type { LodDetailAlphas } from "../lod.ts";
import type { CanvasThemeTokens } from "../theme/themeTypes.ts";
import { CanvasGlSdfBoxPass } from "./cardPass.ts";
import { sharedCanvasGlyphPass } from "./glyphPass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "./textAtlas.ts";

export const sharedCanvasTerritoryPass2D = new CanvasGlSdfBoxPass();

const TERR_FONT_BADGE = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
const TERR_FONT_META = `500 10px "JetBrains Mono", "SF Mono", monospace`;
const TERR_FONT_TICK = `500 9.5px "JetBrains Mono", "SF Mono", monospace`;
const TERR_FONT_TITLE = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;

export interface TerritoryGlRenderInput {
  tid: string;
  gx: number;
  gy: number;
  gw: number;
  gh: number;
  baseAlpha: number;
  focusAlpha: number;
  isOtherDoc: boolean;
  isPrinciple: boolean;
  isHeaderActive: boolean;
  headerHoverMix?: number;
  cardHex: string;
  cardRaisedHex: string;
  tierHex: string;
  accentHex: string;
  tokens: Pick<CanvasThemeTokens, "ink.primary" | "ink.muted" | "ink.faint">;
  info: {
    case_id: string;
    rel_path: string;
    title: string;
    kind: string;
  };
  nodeCount: number;
  terrLod: LodDetailAlphas;
  lastTerritoryHitBox: WorldTerritoryHitBox | null;
  timeBands: Array<{
    minX: number;
    maxX: number;
    dividerX: number | null;
    label: string;
    isUndated: boolean;
  }>;
  bandTopY: number;
  bandBottomY: number;
  swimlanes: Array<{
    branchId: string;
    laneHeaderKey: string;
    lx: number;
    ly: number;
    lw: number;
    lh: number;
    count: number;
    isLaneHovered: boolean;
    alphaMultiplier: number;
    wiToken: WhatIfBranchVisualToken;
    wiTitle?: string;
    pivotNodeId?: string;
    isSelectable: boolean;
  }>;
  nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[];
}

export function enqueueTerritoryGl2D(
  gl: WebGL2RenderingContext,
  measureCtx: CanvasRenderingContext2D,
  input: TerritoryGlRenderInput,
  dpr: number,
): void {
  const {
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
    info,
    nodeCount,
    terrLod,
    lastTerritoryHitBox,
    timeBands,
    bandTopY,
    bandBottomY,
    swimlanes,
    nextSwimlaneHeaderHitBoxes,
  } = input;

  if (baseAlpha <= 0.005) return;
  const bucket = resolveTextZoomBucket(wb.zoom, dpr);

  // 1. Territory Outer Rounded Rect + Single Perimeter Border
  const rawHover = Math.max(0, Math.min(1, headerHoverMix ?? (isHeaderActive ? 1 : 0)));
  const smoothHover = rawHover * rawHover * (3 - 2 * rawHover);
  const terrFill = isOtherDoc
    ? "rgba(12, 13, 18, 0.07)"
    : hexToRgba(cardHex, 0.12 + focusAlpha * 0.28);
  const restBorderHex = isPrinciple ? tierHex : "#FFFFFF";
  const hoverBorderHex = isPrinciple ? tierHex : accentHex;
  const restBorderAlpha = isPrinciple ? 0.07 + focusAlpha * 0.26 : 0.038 + focusAlpha * 0.14;
  const terrStroke = isOtherDoc
    ? "rgba(148, 163, 184, 0.032)"
    : hexToRgba(
        smoothHover > 0.01 ? lerpHexColor(restBorderHex, hoverBorderHex, smoothHover) : restBorderHex,
        restBorderAlpha + (0.58 - restBorderAlpha) * smoothHover,
      );
  const restBorderW = 1 + focusAlpha * 0.4;
  sharedCanvasTerritoryPass2D.enqueueBox({
    wx: gx,
    wy: gy,
    ww: gw,
    wh: gh,
    radius: 10,
    fillColor: terrFill,
    borderColor: terrStroke,
    borderWidth: isOtherDoc ? 1 : restBorderW + (1.25 - restBorderW) * smoothHover,
    alpha: baseAlpha,
  });

  // 2. Top Info Bar (borderless tinted strip -> zero nested border)
  const hdrX = gx + 8;
  const hdrY = gy + 8;
  const hdrW = Math.max(80, gw - 16);
  const hdrH = 26;
  const restHdrAlpha = 0.18 + focusAlpha * 0.42;
  const hdrHex =
    smoothHover > 0.01 ? lerpHexColor(cardRaisedHex, "#FFFFFF", 0.1 * smoothHover) : cardRaisedHex;
  const hdrFill = isOtherDoc
    ? "rgba(18, 19, 25, 0.12)"
    : hexToRgba(hdrHex, restHdrAlpha + (0.72 - restHdrAlpha) * smoothHover);
  sharedCanvasTerritoryPass2D.enqueueBox({
    wx: hdrX,
    wy: hdrY,
    ww: hdrW,
    wh: hdrH,
    radius: 6,
    fillColor: hdrFill,
    alpha: baseAlpha,
  });

  // 3. Header Content (Badge Pill + Right Meta + Truncated Title)
  if (terrLod.reducedAlpha > 0.01) {
    const contentAlpha =
      baseAlpha * (isOtherDoc ? 0.24 : 0.42 + focusAlpha * 0.52) * terrLod.reducedAlpha;
    const badgeLabel = isPrinciple ? "PRINCIPLE" : "CASE";
    measureCtx.font = TERR_FONT_BADGE;
    const badgeW = measureCtx.measureText(badgeLabel).width + 12;
    const badgeFill = isOtherDoc
      ? "rgba(148, 163, 184, 0.08)"
      : isPrinciple
        ? hexToRgba(tierHex, 0.18)
        : "rgba(255, 255, 255, 0.07)";
    sharedCanvasTerritoryPass2D.enqueueBox({
      wx: hdrX + 6,
      wy: hdrY + 5,
      ww: badgeW,
      wh: 16,
      radius: 4,
      fillColor: badgeFill,
      alpha: contentAlpha,
    });
    const badgeLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: badgeLabel,
      font: TERR_FONT_BADGE,
      fontSizePx: 9.5,
      maxWidth: badgeW,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: hdrX + 12 - 1,
      y: hdrY + 16 - 9.5,
      w: badgeLookup.logicalW,
      h: badgeLookup.logicalH,
      lookup: badgeLookup,
      primaryColor: isOtherDoc ? "#64748B" : isPrinciple ? tierHex : tokens["ink.muted"],
      primaryAlpha: contentAlpha,
    });

    let rightMetaW = 0;
    if (terrLod.fullAlpha > 0.01) {
      const rightMetaText = hdrW > 430 ? `${info.rel_path} · ${nodeCount}` : `${nodeCount}N`;
      measureCtx.font = TERR_FONT_META;
      rightMetaW = measureCtx.measureText(rightMetaText).width;
      const metaLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
        text: rightMetaText,
        font: TERR_FONT_META,
        fontSizePx: 10,
        maxWidth: Math.max(24, rightMetaW + 8),
        maxLines: 1,
        bucket,
      });
      sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
        x: hdrX + hdrW - rightMetaW - 8 - 1,
        y: hdrY + 16.5 - 10,
        w: metaLookup.logicalW,
        h: metaLookup.logicalH,
        lookup: metaLookup,
        primaryColor: tokens["ink.faint"],
        primaryAlpha: contentAlpha * terrLod.fullAlpha,
      });
    }

    const titleStartX = hdrX + 6 + badgeW + 8;
    const maxTitleW = Math.max(24, hdrX + hdrW - rightMetaW - 18 - titleStartX);
    measureCtx.font = TERR_FONT_TITLE;
    const fittedTitle = truncateTextToWidth(measureCtx, info.title, maxTitleW);
    if (lastTerritoryHitBox) {
      lastTerritoryHitBox.titleTruncated = fittedTitle !== info.title;
    }
    const titleLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: fittedTitle,
      font: TERR_FONT_TITLE,
      fontSizePx: 12,
      maxWidth: maxTitleW,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: titleStartX - 1,
      y: hdrY + 16.8 - 12,
      w: titleLookup.logicalW,
      h: titleLookup.logicalH,
      lookup: titleLookup,
      primaryColor: isOtherDoc ? "#71717A" : tokens["ink.primary"],
      primaryAlpha: contentAlpha,
    });
  }

  // 4. Chronological Time Bands
  if (timeBands.length > 0) {
    const bandAlpha = baseAlpha * (isOtherDoc ? 0.22 : 0.62 + focusAlpha * 0.34);
    for (let i = 0; i < timeBands.length; i++) {
      const band = timeBands[i]!;
      const bw = Math.max(44, band.maxX - band.minX);
      if (band.dividerX !== null) {
        sharedCanvasTerritoryPass2D.enqueueBox({
          wx: band.dividerX - 0.5,
          wy: bandTopY + 2,
          ww: 1,
          wh: Math.max(4, bandBottomY - 4 - (bandTopY + 2)),
          fillColor: isOtherDoc ? "rgba(148, 163, 184, 0.06)" : "rgba(255, 255, 255, 0.085)",
          dashOn: 3,
          dashOff: 4,
          alpha: bandAlpha,
        });
      }

      const tickLabelMaxW = Math.max(32, bw - 20);
      measureCtx.font = TERR_FONT_TICK;
      const fittedTick = truncateTextToWidth(measureCtx, band.label, tickLabelMaxW);
      const tickTextW = measureCtx.measureText(fittedTick).width;
      const pillW = Math.min(bw - 8, Math.ceil(tickTextW + 18));
      const pillH = 15;
      const pillX = Math.max(band.minX + 4, band.maxX - pillW - 5);
      const pillY = Math.max(bandTopY + 4, bandBottomY - pillH - 4);

      sharedCanvasTerritoryPass2D.enqueueBox({
        wx: pillX,
        wy: pillY,
        ww: pillW,
        wh: pillH,
        radius: 4,
        fillColor: band.isUndated ? "rgba(148, 163, 184, 0.08)" : hexToRgba(accentHex, 0.11),
        alpha: bandAlpha,
      });
      sharedCanvasTerritoryPass2D.enqueueCircle({
        cx: pillX + 6,
        cy: pillY + 7.5,
        r: 2.2,
        fillColor: band.isUndated ? "#71717A" : accentHex,
        alpha: bandAlpha,
      });
      const tickLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
        text: fittedTick,
        font: TERR_FONT_TICK,
        fontSizePx: 9.5,
        maxWidth: pillW,
        maxLines: 1,
        bucket,
      });
      sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
        x: pillX + 11.5 - 1,
        y: pillY + 10.8 - 9.5,
        w: tickLookup.logicalW,
        h: tickLookup.logicalH,
        lookup: tickLookup,
        primaryColor: isOtherDoc
          ? "#64748B"
          : band.isUndated
            ? tokens["ink.faint"]
            : tokens["ink.muted"],
        primaryAlpha: bandAlpha,
      });
    }
  }

  // 5. Counterfactual Parallel Swimlanes (`what-if/*`)
  for (let i = 0; i < swimlanes.length; i++) {
    const lane = swimlanes[i]!;
    const laneAlpha = baseAlpha * (isOtherDoc ? 0.25 : 0.88) * lane.alphaMultiplier;
    const { lx, ly, lw, lh, wiToken, isLaneHovered, branchId, laneHeaderKey } = lane;

    sharedCanvasTerritoryPass2D.enqueueBox({
      wx: lx,
      wy: ly,
      ww: lw,
      wh: lh,
      radius: 8,
      fillColor: isOtherDoc ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill,
      borderColor: isOtherDoc
        ? "rgba(148, 163, 184, 0.14)"
        : isLaneHovered
          ? wiToken.accentHex
          : wiToken.laneBorder,
      borderWidth: isLaneHovered ? 1.45 : 1.15,
      dashOn: 7,
      dashOff: 4,
      alpha: laneAlpha,
    });

    const laneHdrX = lx + 6;
    const laneHdrY = ly + 5;
    const laneHdrW = Math.max(80, lw - 12);
    const laneHdrH = 24;
    if (isLaneHovered && !isOtherDoc) {
      sharedCanvasTerritoryPass2D.enqueueBox({
        wx: laneHdrX,
        wy: laneHdrY,
        ww: laneHdrW,
        wh: laneHdrH,
        radius: 5.5,
        fillColor: hexToRgba(wiToken.accentHex, 0.14),
        alpha: laneAlpha,
      });
    }

    const laneBadgeLabel = "WHAT-IF";
    measureCtx.font = TERR_FONT_BADGE;
    const laneBadgeW = measureCtx.measureText(laneBadgeLabel).width + 19;
    sharedCanvasTerritoryPass2D.enqueueBox({
      wx: laneHdrX + 4,
      wy: laneHdrY + 4,
      ww: laneBadgeW,
      wh: 16,
      radius: 4,
      fillColor: isOtherDoc
        ? "rgba(148, 163, 184, 0.08)"
        : isLaneHovered
          ? hexToRgba(wiToken.accentHex, 0.28)
          : wiToken.badgeBg,
      alpha: laneAlpha,
    });
    sharedCanvasTerritoryPass2D.enqueueCircle({
      cx: laneHdrX + 10.5,
      cy: laneHdrY + 12,
      r: 2.2,
      fillColor: isOtherDoc ? "#64748B" : wiToken.accentHex,
      alpha: laneAlpha,
    });
    const laneBadgeLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: laneBadgeLabel,
      font: TERR_FONT_BADGE,
      fontSizePx: 9.5,
      maxWidth: laneBadgeW,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: laneHdrX + 16.5 - 1,
      y: laneHdrY + 15 - 9.5,
      w: laneBadgeLookup.logicalW,
      h: laneBadgeLookup.logicalH,
      lookup: laneBadgeLookup,
      primaryColor: isOtherDoc ? "#64748B" : isLaneHovered ? "#FFFFFF" : wiToken.textHex,
      primaryAlpha: laneAlpha,
    });

    const pivotClean = lane.pivotNodeId?.replace(/^#/, "");
    const laneRightMeta =
      pivotClean && laneHdrW > 300 ? `#${pivotClean} · ${lane.count}N` : `${lane.count}N`;
    measureCtx.font = TERR_FONT_META;
    const laneRightMetaW = measureCtx.measureText(laneRightMeta).width;
    const laneMetaLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: laneRightMeta,
      font: TERR_FONT_META,
      fontSizePx: 10,
      maxWidth: Math.max(24, laneRightMetaW + 8),
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: laneHdrX + laneHdrW - laneRightMetaW - 6 - 1,
      y: laneHdrY + 15.5 - 10,
      w: laneMetaLookup.logicalW,
      h: laneMetaLookup.logicalH,
      lookup: laneMetaLookup,
      primaryColor: isOtherDoc ? "#64748B" : tokens["ink.muted"],
      primaryAlpha: laneAlpha,
    });

    const friendlyName = formatWhatIfFriendlyName(branchId, lane.wiTitle);
    const laneTitleStartX = laneHdrX + 4 + laneBadgeW + 8;
    const maxLaneTitleW = Math.max(
      24,
      laneHdrX + laneHdrW - laneRightMetaW - 14 - laneTitleStartX,
    );
    measureCtx.font = TERR_FONT_TITLE;
    const fittedLaneTitle = truncateTextToWidth(measureCtx, friendlyName, maxLaneTitleW);
    const laneTitleLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, measureCtx, {
      text: fittedLaneTitle,
      font: TERR_FONT_TITLE,
      fontSizePx: 12,
      maxWidth: maxLaneTitleW,
      maxLines: 1,
      bucket,
    });
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
      x: laneTitleStartX - 1,
      y: laneHdrY + 15.8 - 12,
      w: laneTitleLookup.logicalW,
      h: laneTitleLookup.logicalH,
      lookup: laneTitleLookup,
      primaryColor: isOtherDoc ? "#71717A" : isLaneHovered ? "#FFFFFF" : tokens["ink.primary"],
      primaryAlpha: laneAlpha,
    });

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
      isSelectable: lane.isSelectable,
    });
  }
}

export function flushTerritoryPass2D(
  gl: WebGL2RenderingContext,
  params: {
    viewportW: number;
    viewportH: number;
    dpr: number;
    panX: number;
    panY: number;
    zoom: number;
  },
): number {
  let draws = 0;
  draws += sharedCanvasTerritoryPass2D.flush(gl, params);
  if (sharedCanvasGlyphPass.flush(gl, params)) draws += 1;
  return draws;
}
