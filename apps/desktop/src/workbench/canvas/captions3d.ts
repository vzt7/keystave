// Planar 3D territory and swimlane captions and their hit-test layouts.
import type { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { wb } from "../core/state.ts";
import type { TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import type { ChronologicalTimeBand } from "../layout/territoryNodeOffsets.ts";
import { drawRoundedRect, statusAccentColor, truncateTextToWidth } from "./drawPrimitives.ts";
import { sharedCanvasCardPass2D } from "./gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "./gl/glContext.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "./gl/textAtlas.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";

const CAPTION_FONT_TITLE_3D = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
const CAPTION_FONT_BADGE_3D = `500 10px "JetBrains Mono", "SF Mono", monospace`;
const CAPTION_FONT_TICK_3D = `500 9.5px "JetBrains Mono", "SF Mono", monospace`;

export interface TerritoryCaptionLayout3D {
  hdrMinX: number;
  hdrMinY: number;
  hdrW: number;
  hdrH: number;
  maxTitleW: number;
  fittedTitle: string;
  titleW: number;
  badgeText: string;
  badgeW: number;
  pillW: number;
  originX: number;
  originY: number;
  tx: number;
  ty: number;
  bx: number;
  by: number;
  localMinX: number;
  localMaxX: number;
  localMinY: number;
  localMaxY: number;
  headerWx: number;
  headerWy: number;
  headerWw: number;
  headerWh: number;
}

/**
 * Computes the exact 2D canvas affine basis `(originX, originY, tx, ty, bx, by)` and local pill
 * bounds `[localMinX .. localMaxX] × [localMinY .. localMaxY]` used by `drawMinimalTerritoryCaption3D`
 * and `hitTestTerritoryHeaderBox` so rendering and pointer hit-testing share a single 0.00px-drift frame.
 */
export function computeTerritoryCaptionLayout3D(
  ctx: CanvasRenderingContext2D | null,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  title: string,
  nodeCount: number,
  options?: { baseZ?: number; billboard?: boolean },
): TerritoryCaptionLayout3D {
  const localW = Math.max(168, maxX - minX);
  const hdrMinX = minX + 22;
  const hdrMinY = minY + 16;
  const hdrW = Math.max(120, localW - 44);
  const hdrH = 26;
  const maxTitleW = Math.max(60, hdrW - 64);

  let fittedTitle = title;
  let titleW = Math.min(maxTitleW, Math.max(24, title.length * 9));
  const badgeText = `· ${nodeCount}`;
  let badgeW = Math.max(18, badgeText.length * 6.2);

  if (ctx) {
    ctx.save();
    ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
    titleW = ctx.measureText(fittedTitle).width;
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    badgeW = ctx.measureText(badgeText).width;
    ctx.restore();
  }

  const pillW = Math.min(hdrW + 8, Math.max(64, Math.ceil(19 + titleW + badgeW + 12)));
  const basisSpanX = Math.max(80, Math.min(hdrW, pillW));
  const baseZ = options?.baseZ ?? 0.5;
  const billboard = options?.billboard ?? false;

  const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, baseZ);
  let tx = 1;
  let ty = 0;
  let bx = 0;
  let by = 1;
  if (!billboard) {
    const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, baseZ);
    const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, baseZ);
    tx = (pRight.x - pOrigin.x) / basisSpanX;
    ty = (pRight.y - pOrigin.y) / basisSpanX;
    bx = (pDown.x - pOrigin.x) / hdrH;
    by = (pDown.y - pOrigin.y) / hdrH;
  }

  const localMinX = -7;
  const localMaxX = -4 + pillW + 3;
  const localMinY = -2;
  const localMaxY = 26.5;

  const c0x = pOrigin.x + tx * localMinX + bx * localMinY;
  const c0y = pOrigin.y + ty * localMinX + by * localMinY;
  const c1x = pOrigin.x + tx * localMaxX + bx * localMinY;
  const c1y = pOrigin.y + ty * localMaxX + by * localMinY;
  const c2x = pOrigin.x + tx * localMaxX + bx * localMaxY;
  const c2y = pOrigin.y + ty * localMaxX + by * localMaxY;
  const c3x = pOrigin.x + tx * localMinX + bx * localMaxY;
  const c3y = pOrigin.y + ty * localMinX + by * localMaxY;

  const headerWx = Math.min(c0x, c1x, c2x, c3x);
  const headerWy = Math.min(c0y, c1y, c2y, c3y);
  const headerWw = Math.max(c0x, c1x, c2x, c3x) - headerWx;
  const headerWh = Math.max(24, Math.max(c0y, c1y, c2y, c3y) - headerWy);

  return {
    hdrMinX,
    hdrMinY,
    hdrW,
    hdrH,
    maxTitleW,
    fittedTitle,
    titleW,
    badgeText,
    badgeW,
    pillW,
    originX: pOrigin.x,
    originY: pOrigin.y,
    tx,
    ty,
    bx,
    by,
    localMinX,
    localMaxX,
    localMinY,
    localMaxY,
    headerWx,
    headerWy,
    headerWw,
    headerWh,
  };
}

/**
 * Minimalist frameless architectural engraving on the top-left of a 3D territory slab (Scheme 3).
 * Replaces bulky boxed header bars with whisper-quiet museum typography projected onto the slab plane.
 */
export function drawMinimalTerritoryCaption3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  info: TerritoryLayoutInfo,
  nodeCount: number,
  focusAlpha: number,
  isDimmed = false,
  isBeingDragged = false,
  precomputedLayout?: TerritoryCaptionLayout3D,
  lodAlphas?: { reducedAlpha: number; fullAlpha: number },
) {
  const reducedAlpha = lodAlphas ? lodAlphas.reducedAlpha : 1.0;
  const fullAlpha = lodAlphas ? lodAlphas.fullAlpha : 1.0;
  if (reducedAlpha <= 0.01) return;
  const layout =
    precomputedLayout ??
    computeTerritoryCaptionLayout3D(
      ctx,
      minX,
      minY,
      maxX,
      rig,
      info.title,
      nodeCount,
    );

  const isPrinciple = info.kind === "principle";
  const dotColor = isDimmed
    ? "#52525B"
    : isPrinciple
      ? frame.theme.tokens["tier.principle"]
      : statusAccentColor("active", "main", frame.blend("accent.primary"));

  const isHeaderHovered =
    !isDimmed && (wb.hoveredTerritoryHeaderId === info.case_id || isBeingDragged);
  const isOtherTerritorySpotlighted =
    !isDimmed &&
    !isHeaderHovered &&
    wb.hoveredTerritoryHeaderId !== null &&
    wb.hoveredTerritoryHeaderId !== info.case_id;
  const baseAlpha =
    (isDimmed
      ? 0.28
      : isHeaderHovered
        ? 1.0
        : isOtherTerritorySpotlighted
          ? 0.28
          : 0.68 + focusAlpha * 0.32) * reducedAlpha;
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (gl) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const bucket = resolveTextZoomBucket(wb.zoom, dpr);
    if (isHeaderHovered) {
      sharedCanvasCardPass2D.enqueueBox({
        wx: layout.headerWx,
        wy: layout.headerWy,
        ww: layout.headerWw,
        wh: layout.headerWh,
        radius: 6,
        fillColor: "rgba(18, 26, 40, 0.88)",
        borderColor: dotColor,
        borderWidth: 1.35,
        alpha: baseAlpha,
      });
    }
    const dotScale = Math.max(0.5, Math.hypot(layout.tx, layout.ty));
    sharedCanvasCardPass2D.enqueueCircle({
      cx: layout.originX + layout.tx * 4 + layout.bx * 13,
      cy: layout.originY + layout.ty * 4 + layout.by * 13,
      r: (isHeaderHovered ? 3.0 : 2.6) * dotScale,
      fillColor: dotColor,
      alpha: baseAlpha,
    });
    const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
      text: layout.fittedTitle,
      font: CAPTION_FONT_TITLE_3D,
      fontSizePx: 12,
      maxWidth: Math.max(48, layout.titleW + layout.badgeW + 18),
      maxLines: 1,
      bucket,
      secondaryText: fullAlpha > 0.01 ? layout.badgeText : undefined,
      secondaryFont: CAPTION_FONT_BADGE_3D,
      secondaryOffsetX: 1 + 6 + layout.titleW,
      secondaryOffsetY: 11.5,
    });
    const localX = 12;
    const localY = 5;
    sharedCanvasGlyphPass.enqueueAffineGlyph({
      originX: layout.originX + layout.tx * localX + layout.bx * localY,
      originY: layout.originY + layout.ty * localX + layout.by * localY,
      axisXx: layout.tx * lookup.logicalW,
      axisXy: layout.ty * lookup.logicalW,
      axisYx: layout.bx * lookup.logicalH,
      axisYy: layout.by * lookup.logicalH,
      lookup,
      primaryHex: isDimmed ? "#71717A" : isHeaderHovered ? "#FFFFFF" : "#FAF9F5",
      primaryAlpha: baseAlpha,
      secondaryHex: isDimmed ? "#71717A" : isHeaderHovered ? dotColor : "#E2E8F0",
      secondaryAlpha: fullAlpha > 0.01 ? baseAlpha * fullAlpha * (isDimmed ? 0.65 : isHeaderHovered ? 1.0 : 0.82) : 0,
    });
    return;
  }

  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = baseAlpha;

  if (isHeaderHovered) {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(18, 26, 40, 0.88)";
    ctx.strokeStyle = dotColor;
    ctx.lineWidth = 1.35;
    drawRoundedRect(ctx, -4, 1.5, layout.pillW, 23, 6);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 4;

  ctx.fillStyle = dotColor;
  ctx.beginPath();
  ctx.arc(4, 13, isHeaderHovered ? 3.0 : 2.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isDimmed ? "#71717A" : isHeaderHovered ? "#FFFFFF" : "#FAF9F5";
  ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillText(layout.fittedTitle, 13, 17);

  if (fullAlpha > 0.01) {
    ctx.globalAlpha = baseAlpha * fullAlpha;
    ctx.fillStyle = isDimmed
      ? "rgba(113, 113, 122, 0.65)"
      : isHeaderHovered
        ? dotColor
        : "rgba(226, 232, 240, 0.82)";
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(layout.badgeText, 19 + layout.titleW, 16.5);
  }

  ctx.restore();
}

export type SwimlaneCaptionLayout3D = TerritoryCaptionLayout3D;

/**
 * Computes the exact 2D canvas affine basis `(originX, originY, tx, ty, bx, by)` projected onto
 * the counterfactual swimlane plane (`Z = 1.2`) and local pill bounds `[localMinX .. localMaxX] × [localMinY .. localMaxY]`
 * so What-If swimlane titles tilt identically with the 3D swimlane deck and share a 0.00px-drift hit-test frame
 * with `hitTestSwimlaneHeaderBox`.
 */
export function computeSwimlaneCaptionLayout3D(
  ctx: CanvasRenderingContext2D | null,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  title: string,
  badgeText: string,
): SwimlaneCaptionLayout3D {
  const localW = Math.max(180, maxX - minX);
  const hdrMinX = minX + 16;
  const hdrMinY = minY + 10;
  const hdrW = Math.max(110, localW - 32);
  const hdrH = 26;

  let badgeW = Math.max(18, badgeText.length * 6.2);
  if (ctx) {
    ctx.save();
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    badgeW = ctx.measureText(badgeText).width;
    ctx.restore();
  }

  const maxTitleW = Math.max(48, hdrW - badgeW - 34);
  let fittedTitle = title;
  let titleW = Math.min(maxTitleW, Math.max(24, title.length * 9));

  if (ctx) {
    ctx.save();
    ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
    titleW = ctx.measureText(fittedTitle).width;
    ctx.restore();
  }

  const pillW = Math.min(hdrW + 8, Math.max(64, Math.ceil(19 + titleW + badgeW + 12)));
  const basisSpanX = Math.max(80, Math.min(hdrW, pillW));

  const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, 1.2);
  const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, 1.2);
  const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, 1.2);
  const tx = (pRight.x - pOrigin.x) / basisSpanX;
  const ty = (pRight.y - pOrigin.y) / basisSpanX;
  const bx = (pDown.x - pOrigin.x) / hdrH;
  const by = (pDown.y - pOrigin.y) / hdrH;

  const localMinX = -7;
  const localMaxX = -4 + pillW + 3;
  const localMinY = -2;
  const localMaxY = 26.5;

  const c0x = pOrigin.x + tx * localMinX + bx * localMinY;
  const c0y = pOrigin.y + ty * localMinX + by * localMinY;
  const c1x = pOrigin.x + tx * localMaxX + bx * localMinY;
  const c1y = pOrigin.y + ty * localMaxX + by * localMinY;
  const c2x = pOrigin.x + tx * localMaxX + bx * localMaxY;
  const c2y = pOrigin.y + ty * localMaxX + by * localMaxY;
  const c3x = pOrigin.x + tx * localMinX + bx * localMaxY;
  const c3y = pOrigin.y + ty * localMinX + by * localMaxY;

  const headerWx = Math.min(c0x, c1x, c2x, c3x);
  const headerWy = Math.min(c0y, c1y, c2y, c3y);
  const headerWw = Math.max(c0x, c1x, c2x, c3x) - headerWx;
  const headerWh = Math.max(24, Math.max(c0y, c1y, c2y, c3y) - headerWy);

  return {
    hdrMinX,
    hdrMinY,
    hdrW,
    hdrH,
    maxTitleW,
    fittedTitle,
    titleW,
    badgeText,
    badgeW,
    pillW,
    originX: pOrigin.x,
    originY: pOrigin.y,
    tx,
    ty,
    bx,
    by,
    localMinX,
    localMaxX,
    localMinY,
    localMaxY,
    headerWx,
    headerWy,
    headerWw,
    headerWh,
  };
}

/**
 * Architectural planar engraving for a 3D What-If counterfactual swimlane (`Z = 1.2`),
 * matching `drawMinimalTerritoryCaption3D` typography (`600 12px Plus Jakarta Sans` + `2.6px` accent dot +
 * `500 10px JetBrains Mono` metadata) and tilting seamlessly with the swimlane plane.
 */
export function drawMinimalSwimlaneCaption3D(
  ctx: CanvasRenderingContext2D,
  layout: SwimlaneCaptionLayout3D,
  wiToken: { accentHex: string; textHex: string; badgeBg: string; badgeBorder: string },
  focusAlpha: number,
  isHovered = false,
  isDimmed = false,
  isBeingDragged = false,
  alphaMultiplier = 1,
) {
  const isHeaderActive = !isDimmed && (isHovered || isBeingDragged);
  const baseAlpha =
    (isDimmed ? 0.28 : isHeaderActive ? 1.0 : 0.72 + focusAlpha * 0.28) * alphaMultiplier;
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (gl) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const bucket = resolveTextZoomBucket(wb.zoom, dpr);
    if (isHeaderActive) {
      sharedCanvasCardPass2D.enqueueBox({
        wx: layout.headerWx,
        wy: layout.headerWy,
        ww: layout.headerWw,
        wh: layout.headerWh,
        radius: 5,
        fillColor: wiToken.badgeBg,
        borderColor: wiToken.accentHex,
        borderWidth: 0.9,
        alpha: baseAlpha,
      });
    }
    const dotScale = Math.max(0.5, Math.hypot(layout.tx, layout.ty));
    sharedCanvasCardPass2D.enqueueCircle({
      cx: layout.originX + layout.tx * 4 + layout.bx * 13,
      cy: layout.originY + layout.ty * 4 + layout.by * 13,
      r: 2.6 * dotScale,
      fillColor: isDimmed ? "#52525B" : wiToken.accentHex,
      alpha: baseAlpha,
    });
    const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
      text: layout.fittedTitle,
      font: CAPTION_FONT_TITLE_3D,
      fontSizePx: 12,
      maxWidth: Math.max(48, layout.titleW + layout.badgeW + 18),
      maxLines: 1,
      bucket,
      secondaryText: layout.badgeText,
      secondaryFont: CAPTION_FONT_BADGE_3D,
      secondaryOffsetX: 1 + 6 + layout.titleW,
      secondaryOffsetY: 11.5,
    });
    const localX = 12;
    const localY = 5;
    sharedCanvasGlyphPass.enqueueAffineGlyph({
      originX: layout.originX + layout.tx * localX + layout.bx * localY,
      originY: layout.originY + layout.ty * localX + layout.by * localY,
      axisXx: layout.tx * lookup.logicalW,
      axisXy: layout.ty * lookup.logicalW,
      axisYx: layout.bx * lookup.logicalH,
      axisYy: layout.by * lookup.logicalH,
      lookup,
      primaryHex: isDimmed ? "#71717A" : isHeaderActive ? "#FFFFFF" : "#FAF9F5",
      primaryAlpha: baseAlpha,
      secondaryHex: isDimmed ? "#71717A" : wiToken.textHex,
      secondaryAlpha: baseAlpha * (isDimmed ? 0.65 : 1.0),
    });
    return;
  }

  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = baseAlpha;

  if (isHeaderActive) {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = wiToken.badgeBg;
    ctx.strokeStyle = wiToken.accentHex;
    ctx.lineWidth = 0.9;
    drawRoundedRect(ctx, -4, 1.5, layout.pillW, 23, 5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 4;

  ctx.fillStyle = isDimmed ? "#52525B" : wiToken.accentHex;
  ctx.beginPath();
  ctx.arc(4, 13, 2.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isDimmed ? "#71717A" : isHeaderActive ? "#FFFFFF" : "#FAF9F5";
  ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillText(layout.fittedTitle, 13, 17);

  ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.65)" : wiToken.textHex;
  ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(layout.badgeText, 19 + layout.titleW, 16.5);

  ctx.restore();
}

/**
 * Projects chronological time band dividers and planar top time-axis labels onto the 3D territory slab (`Z = 0.35`)
 * when `wb.activeLayoutAlgo === "chronological"`.
 */
export function drawChronologicalTimeBands3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  bands: readonly ChronologicalTimeBand[],
  minY: number,
  maxY: number,
  rig: KeystaveCameraRig3D,
  focusAlpha: number,
  isDimmed = false,
) {
  if (bands.length === 0) return;
  const accentHex = statusAccentColor("active", "main", frame.blend("accent.primary"));
  const topLineY = minY + 46;
  const bottomLineY = Math.max(topLineY + 44, maxY - 12);

  const bandAlpha = isDimmed ? 0.22 : 0.56 + focusAlpha * 0.34;
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const bucket = resolveTextZoomBucket(wb.zoom, dpr);

  ctx.save();
  ctx.globalAlpha = bandAlpha;

  for (const band of bands) {
    if (band.dividerX !== null) {
      const pTop = rig.projectPoint(band.dividerX, topLineY - 2, 0.35);
      const pBot = rig.projectPoint(band.dividerX, bottomLineY, 0.35);
      if (gl) {
        const dx = pBot.x - pTop.x;
        const dy = pBot.y - pTop.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen > 1) {
          const halfThick = 0.65 / Math.max(0.25, wb.zoom);
          const nx = (-dy / segLen) * halfThick;
          const ny = (dx / segLen) * halfThick;
          sharedCanvasGlyphPass.enqueueAffineQuad({
            originX: pTop.x - nx,
            originY: pTop.y - ny,
            axisXx: nx * 2,
            axisXy: ny * 2,
            axisYx: dx,
            axisYy: dy,
            fillColor: isDimmed ? "rgba(148, 163, 184, 0.08)" : "rgba(255, 255, 255, 0.14)",
            dashOn: 4,
            dashOff: 5,
            alpha: bandAlpha,
          });
        }
      } else {
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = isDimmed ? "rgba(148, 163, 184, 0.08)" : "rgba(255, 255, 255, 0.14)";
        ctx.lineWidth = 1;
        ctx.moveTo(pTop.x, pTop.y);
        ctx.lineTo(pBot.x, pBot.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    const labelSpanX = Math.max(64, Math.min(180, band.maxX - band.minX - 8));
    ctx.font = CAPTION_FONT_TICK_3D;
    const fitted = truncateTextToWidth(ctx, band.label, Math.max(36, labelSpanX - 18));
    const textW = ctx.measureText(fitted).width;
    const badgeTotalW = Math.ceil(12 + textW + 4);

    // Anchor planar time stamp in the bottom-right corner of each 3D sub-zone (`band`)
    const lblOriginX = Math.max(band.minX + 4, band.maxX - badgeTotalW - 6);
    const lblOriginY = Math.max(topLineY + 4, bottomLineY - 18);
    const pOrigin = rig.projectPoint(lblOriginX, lblOriginY, 0.35);
    const pRight = rig.projectPoint(lblOriginX + labelSpanX, lblOriginY, 0.35);
    const pDown = rig.projectPoint(lblOriginX, lblOriginY + 18, 0.35);
    const tx = (pRight.x - pOrigin.x) / labelSpanX;
    const ty = (pRight.y - pOrigin.y) / labelSpanX;
    const bx = (pDown.x - pOrigin.x) / 18;
    const by = (pDown.y - pOrigin.y) / 18;

    if (gl) {
      const dotScale = Math.max(0.5, Math.hypot(tx, ty));
      sharedCanvasCardPass2D.enqueueCircle({
        cx: pOrigin.x + tx * 3.5 + bx * 9,
        cy: pOrigin.y + ty * 3.5 + by * 9,
        r: 2.1 * dotScale,
        fillColor: isDimmed ? "#52525B" : band.isUndated ? "#71717A" : accentHex,
        alpha: bandAlpha,
      });
      const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
        text: fitted,
        font: CAPTION_FONT_TICK_3D,
        fontSizePx: 9.5,
        maxWidth: Math.max(36, textW + 8),
        maxLines: 1,
        bucket,
      });
      const localX = 9;
      const localY = 2.7;
      sharedCanvasGlyphPass.enqueueAffineGlyph({
        originX: pOrigin.x + tx * localX + bx * localY,
        originY: pOrigin.y + ty * localX + by * localY,
        axisXx: tx * lookup.logicalW,
        axisXy: ty * lookup.logicalW,
        axisYx: bx * lookup.logicalH,
        axisYy: by * lookup.logicalH,
        lookup,
        primaryHex: isDimmed ? "#71717A" : band.isUndated ? "#A1A1AA" : "#E2E8F0",
        primaryAlpha: bandAlpha * (isDimmed ? 0.65 : band.isUndated ? 0.78 : 0.88),
      });
      continue;
    }

    ctx.save();
    ctx.transform(tx, ty, bx, by, pOrigin.x, pOrigin.y);
    ctx.font = CAPTION_FONT_TICK_3D;

    ctx.shadowColor = "rgba(0, 0, 0, 0.68)";
    ctx.shadowBlur = 3;
    ctx.fillStyle = isDimmed ? "#52525B" : band.isUndated ? "#71717A" : accentHex;
    ctx.beginPath();
    ctx.arc(3.5, 9, 2.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isDimmed
      ? "rgba(113, 113, 122, 0.65)"
      : band.isUndated
        ? "rgba(161, 161, 170, 0.78)"
        : "rgba(226, 232, 240, 0.88)";
    ctx.fillText(fitted, 10, 12.2);
    ctx.restore();
  }

  ctx.restore();
}
