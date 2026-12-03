// Planar 2.5D and volumetric 3D territory / swimlane captions and their hit-test layouts.
import type { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { wb } from "../core/state.ts";
import type { TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import type { ChronologicalTimeBand } from "../layout/territoryNodeOffsets.ts";
import {
  drawRoundedRect,
  lerpHexColor,
  statusAccentColor,
  truncateTextToWidth,
} from "./drawPrimitives.ts";
import { hexToRgba } from "./edgeStyling.ts";
import { getActiveCanvasGlRuntime } from "./gl/glContext.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "./gl/textAtlas.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";

const CAPTION_FONT_TITLE_3D = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
const CAPTION_FONT_BADGE_3D = `500 10px "JetBrains Mono", "SF Mono", monospace`;
const CAPTION_FONT_TICK_3D = `500 9.5px "JetBrains Mono", "SF Mono", monospace`;

const PILL_LOCAL_X = -4;
const PILL_LOCAL_Y = 1.5;
const PILL_LOCAL_H = 23;
const PILL_LOCAL_RADIUS_TERR = 6;
const PILL_LOCAL_RADIUS_LANE = 5.5;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smoothstep01 = (v: number) => {
  const c = clamp01(v);
  return c * c * (3 - 2 * c);
};

/**
 * Smoothly steps a territory or swimlane header's hover mix in `[0, 1]` using frame-rate-independent
 * exponential smoothing so hover pills and highlight borders glide in/out without a 1-frame snap.
 */
export function stepTerritoryHeaderHoverMix(
  key: string,
  active: boolean,
  dtSeconds = wb.lastFrameDt,
): number {
  const target = active ? 1 : 0;
  const prev = wb.territoryHeaderHoverMixMap.get(key);
  if (prev === undefined) {
    if (!active) return 0;
  }
  const cur = prev ?? 0;
  const dt =
    Number.isFinite(dtSeconds) && dtSeconds > 0
      ? Math.max(0.004, Math.min(0.05, dtSeconds))
      : 1 / 60;
  const rate = active ? 16 : 12;
  const alpha = 1 - Math.exp(-rate * dt);
  let next = cur + (target - cur) * alpha;
  if (Math.abs(target - next) < 0.005) {
    next = target;
  }
  if (next <= 0) {
    wb.territoryHeaderHoverMixMap.delete(key);
    return 0;
  }
  wb.territoryHeaderHoverMixMap.set(key, next);
  return next;
}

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
  /** `0` = planar 2.5D tabletop engraving on the slab, `1` = centered 3D volumetric crown plaque. */
  volumetricMix: number;
  /** Gentle perspective scale applied to volumetric crown plaques (`1.0` in planar 2.5D). */
  depthScale: number;
  /** Distance readability opacity multiplier in volumetric 3D (`1.0` in planar 2.5D). */
  depthAlpha: number;
  /** Bottom-center anchor of the volumetric plaque and plumb stem tip toward the cluster apex. */
  stemTopX: number;
  stemTopY: number;
  stemBottomX: number;
  stemBottomY: number;
  stemAlpha: number;
}

export interface TerritoryCaptionLayoutOptions3D {
  baseZ?: number;
  billboard?: boolean;
  /** Continuous blend `[0..1]` from planar 2.5D slab engraving (`0`) to centered volumetric 3D crown (`1`). */
  volumetricMix?: number;
  /** True 3D cluster node centroid X/Y for centered volumetric crown placement. */
  anchorX?: number;
  anchorY?: number;
  /** Topmost projected node roof Y in world-canvas coordinates (clears the entire cluster silhouette). */
  clusterTopScreenY?: number;
}

/**
 * Computes the exact 2D canvas affine basis `(originX, originY, tx, ty, bx, by)` and local pill
 * bounds `[localMinX .. localMaxX] × [localMinY .. localMaxY]` used by `drawMinimalTerritoryCaption3D`
 * and `hitTestTerritoryHeaderBox` so rendering and pointer hit-testing share a single 0.00px-drift frame.
 *
 * - In 2.5D tabletop (`volumetricMix = 0`): projects onto the tilted slab plane (`Z = 0.5`) and flips
 *   180° in-plane when `tx < 0` (rear hemisphere orbit) so slab titles never read upside-down.
 * - In 3D volumetric space (`volumetricMix = 1`): centers a screen-facing architectural plaque above
 *   the cluster's 3D centroid crown with gentle perspective scaling, zenith clearance, and a vertical stem.
 * - For `0 < volumetricMix < 1`: smoothly glides and unfolds between both layouts.
 */
export function computeTerritoryCaptionLayout3D(
  ctx: CanvasRenderingContext2D | null,
  minX: number,
  minY: number,
  maxX: number,
  rig: KeystaveCameraRig3D,
  title: string,
  nodeCount: number,
  options?: TerritoryCaptionLayoutOptions3D,
): TerritoryCaptionLayout3D {
  const localW = Math.max(168, maxX - minX);
  const hdrMinX = minX + 22;
  const hdrMinY = minY + 16;
  const hdrW = Math.max(120, localW - 44);
  const hdrH = 26;
  const volMix =
    options?.volumetricMix !== undefined
      ? clamp01(options.volumetricMix)
      : options?.billboard
        ? 1.0
        : 0.0;
  const smoothVol = smoothstep01(volMix);
  const maxTitleW =
    volMix > 0.5 ? Math.min(220, Math.max(120, hdrW - 64)) : Math.max(60, hdrW - 64);

  let fittedTitle = title;
  let titleW = Math.min(maxTitleW, Math.max(24, title.length * 9));
  const badgeText = `· ${nodeCount}`;
  let badgeW = Math.max(18, badgeText.length * 6.2);

  if (ctx) {
    ctx.save();
    ctx.font = CAPTION_FONT_TITLE_3D;
    fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
    titleW = ctx.measureText(fittedTitle).width;
    ctx.font = CAPTION_FONT_BADGE_3D;
    badgeW = ctx.measureText(badgeText).width;
    ctx.restore();
  }

  const pillW =
    volMix > 0.5
      ? Math.min(maxTitleW + badgeW + 34, Math.max(68, Math.ceil(19 + titleW + badgeW + 12)))
      : Math.min(hdrW + 8, Math.max(64, Math.ceil(19 + titleW + badgeW + 12)));
  const basisSpanX = Math.max(80, Math.min(hdrW, pillW));

  const localMinX = -7;
  const localMaxX = PILL_LOCAL_X + pillW + 3;
  const localMinY = -2;
  const localMaxY = 26.5;
  const localCenterX = PILL_LOCAL_X + pillW * 0.5;
  const localCenterY = PILL_LOCAL_Y + PILL_LOCAL_H * 0.5;

  // 1) Planar 2.5D tabletop basis projected onto the tilted slab surface
  let planarOriginX = 0;
  let planarOriginY = 0;
  let planarTx = 1;
  let planarTy = 0;
  let planarBx = 0;
  let planarBy = 1;
  if (smoothVol < 0.999) {
    const planarZ = options?.volumetricMix !== undefined ? 0.5 : (options?.baseZ ?? 0.5);
    const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, planarZ);
    const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, planarZ);
    const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, planarZ);
    planarOriginX = pOrigin.x;
    planarOriginY = pOrigin.y;
    planarTx = (pRight.x - pOrigin.x) / basisSpanX;
    planarTy = (pRight.y - pOrigin.y) / basisSpanX;
    planarBx = (pDown.x - pOrigin.x) / hdrH;
    planarBy = (pDown.y - pOrigin.y) / hdrH;

    // Keep slab engraving upright (never upside-down) when orbiting behind the diorama (`|yaw| > 90°`)
    if (planarTx < -1e-3) {
      planarOriginX = planarOriginX + planarTx * (localCenterX * 2) + planarBx * (localCenterY * 2);
      planarOriginY = planarOriginY + planarTy * (localCenterX * 2) + planarBy * (localCenterY * 2);
      planarTx = -planarTx;
      planarTy = -planarTy;
      planarBx = -planarBx;
      planarBy = -planarBy;
    }
  }

  // 2) Volumetric 3D centered crown plaque basis with gentle perspective scaling & zenith clearance
  let bbOriginX = planarOriginX;
  let bbOriginY = planarOriginY;
  let depthScale = 1.0;
  let depthAlpha = 1.0;
  let crownWorldX = options?.anchorX ?? (minX + maxX) * 0.5;
  let crownWorldY = options?.anchorY ?? minY + 16;
  let crownWorldZ = options?.baseZ ?? 46;
  let zenithBlend = 0;

  if (smoothVol > 0.001) {
    if (options?.anchorX === undefined && options?.billboard && options?.volumetricMix === undefined) {
      crownWorldX = (minX + maxX) * 0.5;
      crownWorldY = minY + 16;
    }
    const pCrown = rig.projectPoint(crownWorldX, crownWorldY, crownWorldZ);
    depthScale = Math.max(0.80, Math.min(1.15, 1.0 + (pCrown.scale - 1.0) * 0.34));
    depthAlpha = Math.max(0.58, Math.min(1.0, 0.84 + (pCrown.scale - 1.0) * 0.55));
    zenithBlend = smoothstep01((rig.sinPitch - 0.66) / 0.26);

    const crownScreenY =
      options?.clusterTopScreenY !== undefined && Number.isFinite(options.clusterTopScreenY)
        ? Math.min(pCrown.y, options.clusterTopScreenY - 16 * depthScale)
        : pCrown.y;

    bbOriginX = pCrown.x - localCenterX * depthScale;
    bbOriginY = crownScreenY - (PILL_LOCAL_Y + PILL_LOCAL_H + 1.5) * depthScale;
  }

  const originX =
    smoothVol <= 0.001
      ? planarOriginX
      : smoothVol >= 0.999
        ? bbOriginX
        : planarOriginX + (bbOriginX - planarOriginX) * smoothVol;
  const originY =
    smoothVol <= 0.001
      ? planarOriginY
      : smoothVol >= 0.999
        ? bbOriginY
        : planarOriginY + (bbOriginY - planarOriginY) * smoothVol;
  const tx =
    smoothVol <= 0.001
      ? planarTx
      : smoothVol >= 0.999
        ? depthScale
        : planarTx + (depthScale - planarTx) * smoothVol;
  const ty = smoothVol <= 0.001 ? planarTy : smoothVol >= 0.999 ? 0 : planarTy * (1 - smoothVol);
  const bx = smoothVol <= 0.001 ? planarBx : smoothVol >= 0.999 ? 0 : planarBx * (1 - smoothVol);
  const by =
    smoothVol <= 0.001
      ? planarBy
      : smoothVol >= 0.999
        ? depthScale
        : planarBy + (depthScale - planarBy) * smoothVol;

  const finalDepthScale = 1.0 + (depthScale - 1.0) * smoothVol;
  const finalDepthAlpha = 1.0 + (depthAlpha - 1.0) * smoothVol;

  // Delicate vertical plumb stem from plaque bottom-center pointing toward the cluster crown silhouette
  const stemTopX = originX + tx * localCenterX + bx * (PILL_LOCAL_Y + PILL_LOCAL_H);
  const stemTopY = originY + ty * localCenterX + by * (PILL_LOCAL_Y + PILL_LOCAL_H);
  let stemBottomX = stemTopX;
  let stemBottomY = stemTopY;
  let stemAlpha = 0;
  if (smoothVol > 0.01) {
    const stemLen = (13.5 - zenithBlend * 2.5) * finalDepthScale;
    stemBottomX = stemTopX;
    stemBottomY = stemTopY + stemLen;
    stemAlpha = smoothVol;
  }

  const c0x = originX + tx * localMinX + bx * localMinY;
  const c0y = originY + ty * localMinX + by * localMinY;
  const c1x = originX + tx * localMaxX + bx * localMinY;
  const c1y = originY + ty * localMaxX + by * localMinY;
  const c2x = originX + tx * localMaxX + bx * localMaxY;
  const c2y = originY + ty * localMaxX + by * localMaxY;
  const c3x = originX + tx * localMinX + bx * localMaxY;
  const c3y = originY + ty * localMinX + by * localMaxY;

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
    originX,
    originY,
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
    volumetricMix: volMix,
    depthScale: finalDepthScale,
    depthAlpha: finalDepthAlpha,
    stemTopX,
    stemTopY,
    stemBottomX,
    stemBottomY,
    stemAlpha,
  };
}

/**
 * Architectural territory title for both 2.5D tabletop slabs (tilted planar engraving with an exact
 * affine-tilted hover pill) and 3D volumetric space (centered frosted crown plaque + vertical stem).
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
  const hoverMix = stepTerritoryHeaderHoverMix(
    `3d::terr::${info.case_id}`,
    isHeaderHovered,
    wb.lastFrameDt,
  );
  const smoothHover = smoothstep01(hoverMix);
  const smoothVol = smoothstep01(layout.volumetricMix);

  const isOtherTerritorySpotlighted =
    !isDimmed &&
    !isHeaderHovered &&
    wb.hoveredTerritoryHeaderId !== null &&
    wb.hoveredTerritoryHeaderId !== info.case_id;

  const restAlphaBase = isDimmed
    ? 0.28
    : isOtherTerritorySpotlighted
      ? 0.28
      : (0.68 + focusAlpha * 0.32) * (1 - smoothVol + smoothVol * layout.depthAlpha);
  const hoveredAlphaTarget = isDimmed ? 0.28 : 1.0;
  const baseAlpha =
    (restAlphaBase + (hoveredAlphaTarget - restAlphaBase) * smoothHover) * reducedAlpha;

  // Theme-harmonized pill fill and uniform 1px hairline border (zero theme-id branching)
  const restSurfaceHex = frame.theme.tokens["surface.plate3d"] || frame.blend("surface.card");
  const hoverSurfaceHex = lerpHexColor(frame.blend("surface.cardRaised"), "#FFFFFF", 0.05);
  const pillSurfaceHex =
    smoothHover > 0.01 ? lerpHexColor(restSurfaceHex, hoverSurfaceHex, smoothHover) : restSurfaceHex;
  const restFillOpacity = smoothVol * (isDimmed ? 0.52 : 0.82);
  const hoverFillOpacity = 0.72 + smoothVol * 0.20;
  const pillFillOpacity = restFillOpacity + (hoverFillOpacity - restFillOpacity) * smoothHover;

  const restBorderHex = isDimmed ? "#71717A" : isPrinciple ? dotColor : "#FFFFFF";
  const restBorderOpacity =
    smoothVol * (isDimmed ? 0.16 : isPrinciple ? 0.26 + focusAlpha * 0.16 : 0.15 + focusAlpha * 0.13);
  const hoverBorderOpacity = isBeingDragged ? 0.82 : 0.56 + smoothVol * 0.16;
  const pillBorderHex =
    smoothHover > 0.01 ? lerpHexColor(restBorderHex, dotColor, smoothHover) : restBorderHex;
  const pillBorderOpacity =
    restBorderOpacity + (hoverBorderOpacity - restBorderOpacity) * smoothHover;
  const pillBorderWidth = 1.0 + smoothHover * 0.12;
  const showPill = pillFillOpacity > 0.005 || pillBorderOpacity > 0.005;

  const primaryInkBase = frame.theme.tokens["ink.primary"] || "#FAF9F5";
  const titleHex = isDimmed
    ? "#71717A"
    : smoothHover > 0.02
      ? lerpHexColor(primaryInkBase, "#FFFFFF", smoothHover)
      : primaryInkBase;
  const badgeHex = isDimmed
    ? "#71717A"
    : smoothHover > 0.02
      ? lerpHexColor("#CBD5E1", dotColor, smoothHover)
      : "#CBD5E1";
  const badgeAlphaMul = isDimmed ? 0.65 : 0.80 + smoothHover * 0.20;
  const dotRadius = 2.6 + smoothHover * 0.35;

  const stemVisible = layout.stemAlpha > 0.01;
  const stemColorHex = isDimmed
    ? "#71717A"
    : smoothHover > 0.02
      ? lerpHexColor(isPrinciple ? dotColor : "#E2E8F0", dotColor, smoothHover)
      : isPrinciple
        ? dotColor
        : "#E2E8F0";
  const stemLineAlpha =
    baseAlpha * layout.stemAlpha * (0.24 + focusAlpha * 0.14 + smoothHover * 0.42);
  const stemDotAlpha =
    baseAlpha * layout.stemAlpha * (0.48 + focusAlpha * 0.22 + smoothHover * 0.30);

  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (gl) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const bucket = resolveTextZoomBucket(wb.zoom, dpr);

    // 1) Volumetric 3D plumb stem + crown anchor pinpoint (drawn under the plaque)
    if (stemVisible) {
      const stemW = Math.max(0.9, 1.0 * layout.depthScale);
      const stemLen = layout.stemBottomY - layout.stemTopY;
      if (stemLen > 1 && stemLineAlpha > 0.005) {
        sharedCanvasGlyphPass.enqueueAffineQuad({
          originX: layout.stemTopX - stemW * 0.5,
          originY: layout.stemTopY,
          axisXx: stemW,
          axisXy: 0,
          axisYx: 0,
          axisYy: stemLen,
          fillColor: stemColorHex,
          alpha: stemLineAlpha,
        });
      }
      if (stemDotAlpha > 0.005) {
        sharedCanvasGlyphPass.enqueueAffineEllipse({
          originX: layout.stemBottomX,
          originY: layout.stemBottomY,
          tx: layout.depthScale,
          ty: 0,
          bx: 0,
          by: layout.depthScale,
          localCx: 0,
          localCy: 0,
          r: 1.7 + smoothHover * 0.55,
          fillColor: dotColor,
          alpha: stemDotAlpha,
        });
      }
    }

    // 2) Affine-tilted hover pill (2.5D) or frosted crown plaque (3D volumetric) in exact caption basis
    if (showPill) {
      sharedCanvasGlyphPass.enqueueAffineRoundedRect({
        originX: layout.originX + layout.tx * PILL_LOCAL_X + layout.bx * PILL_LOCAL_Y,
        originY: layout.originY + layout.ty * PILL_LOCAL_X + layout.by * PILL_LOCAL_Y,
        tx: layout.tx,
        ty: layout.ty,
        bx: layout.bx,
        by: layout.by,
        localW: layout.pillW,
        localH: PILL_LOCAL_H,
        radius: PILL_LOCAL_RADIUS_TERR,
        fillColor: pillFillOpacity > 0.004 ? hexToRgba(pillSurfaceHex, pillFillOpacity) : undefined,
        borderColor:
          pillBorderOpacity > 0.004 ? hexToRgba(pillBorderHex, pillBorderOpacity) : undefined,
        borderWidth: pillBorderOpacity > 0.004 ? pillBorderWidth : 0,
        alpha: baseAlpha,
      });
    }

    // 3) Foreshortened planar dot in exact caption basis
    sharedCanvasGlyphPass.enqueueAffineEllipse({
      originX: layout.originX,
      originY: layout.originY,
      tx: layout.tx,
      ty: layout.ty,
      bx: layout.bx,
      by: layout.by,
      localCx: 4,
      localCy: 13,
      r: dotRadius,
      fillColor: dotColor,
      alpha: baseAlpha,
    });

    // 4) Affine title + node-count badge glyphs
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
      primaryHex: titleHex,
      primaryAlpha: baseAlpha,
      secondaryHex: badgeHex,
      secondaryAlpha: fullAlpha > 0.01 ? baseAlpha * fullAlpha * badgeAlphaMul : 0,
    });
    return;
  }

  // Canvas 2D fallback (visual parity with WebGL2 path)
  if (stemVisible) {
    ctx.save();
    if (stemLineAlpha > 0.005) {
      ctx.globalAlpha = stemLineAlpha;
      ctx.strokeStyle = stemColorHex;
      ctx.lineWidth = Math.max(0.9, 1.0 * layout.depthScale);
      ctx.beginPath();
      ctx.moveTo(layout.stemTopX, layout.stemTopY);
      ctx.lineTo(layout.stemBottomX, layout.stemBottomY);
      ctx.stroke();
    }
    if (stemDotAlpha > 0.005) {
      ctx.globalAlpha = stemDotAlpha;
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(
        layout.stemBottomX,
        layout.stemBottomY,
        (1.7 + smoothHover * 0.55) * layout.depthScale,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.restore();
  }

  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = baseAlpha;

  if (showPill) {
    ctx.save();
    ctx.shadowBlur = 0;
    drawRoundedRect(ctx, PILL_LOCAL_X, PILL_LOCAL_Y, layout.pillW, PILL_LOCAL_H, PILL_LOCAL_RADIUS_TERR);
    if (pillFillOpacity > 0.004) {
      ctx.fillStyle = hexToRgba(pillSurfaceHex, pillFillOpacity);
      ctx.fill();
    }
    if (pillBorderOpacity > 0.004) {
      ctx.strokeStyle = hexToRgba(pillBorderHex, pillBorderOpacity);
      ctx.lineWidth = pillBorderWidth;
      ctx.stroke();
    }
    ctx.restore();
  }

  const textShadowFactor = 1 - Math.max(smoothHover, smoothVol);
  if (textShadowFactor > 0.05) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = 4 * textShadowFactor;
  }

  ctx.fillStyle = dotColor;
  ctx.beginPath();
  ctx.arc(4, 13, dotRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = titleHex;
  ctx.font = CAPTION_FONT_TITLE_3D;
  ctx.fillText(layout.fittedTitle, 13, 17);

  if (fullAlpha > 0.01) {
    ctx.globalAlpha = baseAlpha * fullAlpha * badgeAlphaMul;
    ctx.fillStyle = badgeHex;
    ctx.font = CAPTION_FONT_BADGE_3D;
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
    ctx.font = CAPTION_FONT_BADGE_3D;
    badgeW = ctx.measureText(badgeText).width;
    ctx.restore();
  }

  const maxTitleW = Math.max(48, hdrW - badgeW - 34);
  let fittedTitle = title;
  let titleW = Math.min(maxTitleW, Math.max(24, title.length * 9));

  if (ctx) {
    ctx.save();
    ctx.font = CAPTION_FONT_TITLE_3D;
    fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
    titleW = ctx.measureText(fittedTitle).width;
    ctx.restore();
  }

  const pillW = Math.min(hdrW + 8, Math.max(64, Math.ceil(19 + titleW + badgeW + 12)));
  const basisSpanX = Math.max(80, Math.min(hdrW, pillW));

  const pOrigin = rig.projectPoint(hdrMinX, hdrMinY, 1.2);
  const pRight = rig.projectPoint(hdrMinX + basisSpanX, hdrMinY, 1.2);
  const pDown = rig.projectPoint(hdrMinX, hdrMinY + hdrH, 1.2);
  let originX = pOrigin.x;
  let originY = pOrigin.y;
  let tx = (pRight.x - pOrigin.x) / basisSpanX;
  let ty = (pRight.y - pOrigin.y) / basisSpanX;
  let bx = (pDown.x - pOrigin.x) / hdrH;
  let by = (pDown.y - pOrigin.y) / hdrH;

  const localMinX = -7;
  const localMaxX = PILL_LOCAL_X + pillW + 3;
  const localMinY = -2;
  const localMaxY = 26.5;

  if (tx < -1e-3) {
    const localCenterX = PILL_LOCAL_X + pillW * 0.5;
    const localCenterY = PILL_LOCAL_Y + PILL_LOCAL_H * 0.5;
    originX = originX + tx * (localCenterX * 2) + bx * (localCenterY * 2);
    originY = originY + ty * (localCenterX * 2) + by * (localCenterY * 2);
    tx = -tx;
    ty = -ty;
    bx = -bx;
    by = -by;
  }

  const c0x = originX + tx * localMinX + bx * localMinY;
  const c0y = originY + ty * localMinX + by * localMinY;
  const c1x = originX + tx * localMaxX + bx * localMinY;
  const c1y = originY + ty * localMaxX + by * localMinY;
  const c2x = originX + tx * localMaxX + bx * localMaxY;
  const c2y = originY + ty * localMaxX + by * localMaxY;
  const c3x = originX + tx * localMinX + bx * localMaxY;
  const c3y = originY + ty * localMinX + by * localMaxY;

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
    originX,
    originY,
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
    volumetricMix: 0,
    depthScale: 1,
    depthAlpha: 1,
    stemTopX: originX,
    stemTopY: originY,
    stemBottomX: originX,
    stemBottomY: originY,
    stemAlpha: 0,
  };
}

/**
 * Architectural planar engraving for a 3D What-If counterfactual swimlane (`Z = 1.2`),
 * matching `drawMinimalTerritoryCaption3D` typography (`600 12px Plus Jakarta Sans` + `2.6px` accent dot +
 * `500 10px JetBrains Mono` metadata) and tilting seamlessly with the swimlane plane (including its hover pill).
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
  hoverKey?: string,
) {
  const isHeaderActive = !isDimmed && (isHovered || isBeingDragged);
  const hoverMix = stepTerritoryHeaderHoverMix(
    hoverKey ?? `3d::swimlane::${layout.hdrMinX}::${layout.hdrMinY}::${layout.fittedTitle}`,
    isHeaderActive,
    wb.lastFrameDt,
  );
  const smoothHover = smoothstep01(hoverMix);
  const restAlpha = isDimmed ? 0.28 : 0.72 + focusAlpha * 0.28;
  const activeAlpha = isDimmed ? 0.28 : 1.0;
  const baseAlpha = (restAlpha + (activeAlpha - restAlpha) * smoothHover) * alphaMultiplier;
  const dotRadius = 2.6 + smoothHover * 0.3;
  const titleHex = isDimmed
    ? "#71717A"
    : smoothHover > 0.02
      ? lerpHexColor("#FAF9F5", "#FFFFFF", smoothHover)
      : "#FAF9F5";
  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (gl) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const bucket = resolveTextZoomBucket(wb.zoom, dpr);
    if (smoothHover > 0.005) {
      sharedCanvasGlyphPass.enqueueAffineRoundedRect({
        originX: layout.originX + layout.tx * PILL_LOCAL_X + layout.bx * PILL_LOCAL_Y,
        originY: layout.originY + layout.ty * PILL_LOCAL_X + layout.by * PILL_LOCAL_Y,
        tx: layout.tx,
        ty: layout.ty,
        bx: layout.bx,
        by: layout.by,
        localW: layout.pillW,
        localH: PILL_LOCAL_H,
        radius: PILL_LOCAL_RADIUS_LANE,
        fillColor: wiToken.badgeBg,
        borderColor: hexToRgba(wiToken.accentHex, isBeingDragged ? 0.85 : 0.65),
        borderWidth: 1.0,
        alpha: baseAlpha * smoothHover,
      });
    }
    sharedCanvasGlyphPass.enqueueAffineEllipse({
      originX: layout.originX,
      originY: layout.originY,
      tx: layout.tx,
      ty: layout.ty,
      bx: layout.bx,
      by: layout.by,
      localCx: 4,
      localCy: 13,
      r: dotRadius,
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
      primaryHex: titleHex,
      primaryAlpha: baseAlpha,
      secondaryHex: isDimmed ? "#71717A" : wiToken.textHex,
      secondaryAlpha: baseAlpha * (isDimmed ? 0.65 : 1.0),
    });
    return;
  }

  ctx.save();
  ctx.transform(layout.tx, layout.ty, layout.bx, layout.by, layout.originX, layout.originY);
  ctx.globalAlpha = baseAlpha;

  if (smoothHover > 0.005) {
    ctx.save();
    ctx.globalAlpha = baseAlpha * smoothHover;
    ctx.shadowBlur = 0;
    ctx.fillStyle = wiToken.badgeBg;
    ctx.strokeStyle = hexToRgba(wiToken.accentHex, isBeingDragged ? 0.85 : 0.65);
    ctx.lineWidth = 1.0;
    drawRoundedRect(ctx, PILL_LOCAL_X, PILL_LOCAL_Y, layout.pillW, PILL_LOCAL_H, PILL_LOCAL_RADIUS_LANE);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (smoothHover < 0.95) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = 4 * (1 - smoothHover);
  }

  ctx.fillStyle = isDimmed ? "#52525B" : wiToken.accentHex;
  ctx.beginPath();
  ctx.arc(4, 13, dotRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = titleHex;
  ctx.font = CAPTION_FONT_TITLE_3D;
  ctx.fillText(layout.fittedTitle, 13, 17);

  ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.65)" : wiToken.textHex;
  ctx.font = CAPTION_FONT_BADGE_3D;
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
      sharedCanvasGlyphPass.enqueueAffineEllipse({
        originX: pOrigin.x,
        originY: pOrigin.y,
        tx,
        ty,
        bx,
        by,
        localCx: 3.5,
        localCy: 9,
        r: 2.1,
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
