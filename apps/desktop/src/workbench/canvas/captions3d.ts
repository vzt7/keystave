// Planar 3D territory and swimlane captions and their hit-test layouts.
import type { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { wb } from "../core/state.ts";
import type { TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import type { ChronologicalTimeBand } from "../layout/territoryNodeOffsets.ts";
import { drawRoundedRect, statusAccentColor, truncateTextToWidth } from "./drawPrimitives.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";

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
): TerritoryCaptionLayout3D {
  const localW = Math.max(220, maxX - minX);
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

  const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, 0.5);
  const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, 0.5);
  const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, 0.5);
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
) {
  const layout = computeTerritoryCaptionLayout3D(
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
  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = isDimmed ? 0.28 : isHeaderHovered ? 1.0 : 0.68 + focusAlpha * 0.32;

  if (isHeaderHovered) {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 0.85;
    drawRoundedRect(ctx, -4, 1.5, layout.pillW, 23, 5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 4;

  ctx.fillStyle = dotColor;
  ctx.beginPath();
  ctx.arc(4, 13, 2.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isDimmed ? "#71717A" : isHeaderHovered ? "#FFFFFF" : "#FAF9F5";
  ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillText(layout.fittedTitle, 13, 17);

  ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.65)" : "rgba(226, 232, 240, 0.82)";
  ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(layout.badgeText, 19 + layout.titleW, 16.5);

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
) {
  const isHeaderActive = !isDimmed && (isHovered || isBeingDragged);
  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = isDimmed ? 0.28 : isHeaderActive ? 1.0 : 0.72 + focusAlpha * 0.28;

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
  const bottomLineY = Math.max(topLineY + 44, maxY - 18);

  ctx.save();
  ctx.globalAlpha = isDimmed ? 0.22 : 0.56 + focusAlpha * 0.34;

  for (const band of bands) {
    const pNW = rig.projectPoint(band.minX, topLineY - 2, 0.32);
    const pNE = rig.projectPoint(band.maxX, topLineY - 2, 0.32);
    const pSE = rig.projectPoint(band.maxX, bottomLineY, 0.32);
    const pSW = rig.projectPoint(band.minX, bottomLineY, 0.32);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pNW.x, pNW.y);
    ctx.lineTo(pNE.x, pNE.y);
    ctx.lineTo(pSE.x, pSE.y);
    ctx.lineTo(pSW.x, pSW.y);
    ctx.closePath();
    ctx.fillStyle = isDimmed
      ? "rgba(148, 163, 184, 0.015)"
      : band.isUndated
        ? "rgba(148, 163, 184, 0.025)"
        : band.bandIndex % 2 === 0
          ? "rgba(255, 255, 255, 0.028)"
          : "rgba(255, 255, 255, 0.012)";
    ctx.fill();
    ctx.restore();

    if (band.dividerX !== null) {
      const pTop = rig.projectPoint(band.dividerX, topLineY - 2, 0.35);
      const pBot = rig.projectPoint(band.dividerX, bottomLineY, 0.35);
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

    const labelSpanX = Math.max(64, Math.min(180, band.maxX - band.minX - 8));
    const lblOriginX = band.minX + 4;
    const lblOriginY = topLineY;
    const pOrigin = rig.projectPoint(lblOriginX, lblOriginY, 0.35);
    const pRight = rig.projectPoint(lblOriginX + labelSpanX, lblOriginY, 0.35);
    const pDown = rig.projectPoint(lblOriginX, lblOriginY + 18, 0.35);
    const tx = (pRight.x - pOrigin.x) / labelSpanX;
    const ty = (pRight.y - pOrigin.y) / labelSpanX;
    const bx = (pDown.x - pOrigin.x) / 18;
    const by = (pDown.y - pOrigin.y) / 18;

    ctx.save();
    ctx.transform(tx, ty, bx, by, pOrigin.x, pOrigin.y);
    ctx.font = `500 9.5px "JetBrains Mono", "SF Mono", monospace`;
    const fitted = truncateTextToWidth(ctx, band.label, Math.max(36, labelSpanX - 18));
    const textW = ctx.measureText(fitted).width;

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

    const ruleStartX = lblOriginX + 14 + textW + 6;
    const ruleEndX = band.maxX - 4;
    if (ruleEndX - ruleStartX >= 14) {
      const pR0 = rig.projectPoint(ruleStartX, lblOriginY + 9, 0.35);
      const pR1 = rig.projectPoint(ruleEndX, lblOriginY + 9, 0.35);
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = isDimmed
        ? "rgba(148, 163, 184, 0.08)"
        : band.isUndated
          ? "rgba(148, 163, 184, 0.16)"
          : "rgba(226, 232, 240, 0.22)";
      ctx.lineWidth = 1;
      ctx.moveTo(pR0.x, pR0.y);
      ctx.lineTo(pR1.x, pR1.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
}
