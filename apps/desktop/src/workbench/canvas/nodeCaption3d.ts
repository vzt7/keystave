// 3D node caption: rest pill that expands into the shared peek / inspect detail card plate.
import type { WhatIfBranchDetail } from "../../types.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import {
  CAPTION_3D_BADGE_FONT,
  CAPTION_3D_BADGE_FONT_PX,
  CAPTION_3D_BADGE_H,
  CAPTION_3D_BADGE_MAX_TEXT_W,
  CAPTION_3D_BADGE_PAD_X,
  CAPTION_3D_BADGE_RADIUS,
  NO_CAPTION_3D_DECORATIONS,
  NO_NODE_DECORATORS,
  placeCaption3DBadges,
  resolveCaption3DDecorations,
  type Caption3DDecorations,
  type NodeDecoratorLookup,
} from "./captionDecorations3d.ts";
import type {
  WorldCardEntityHitBox,
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "./canvasTypes.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "./detailCard/detailCardLayout.ts";
import { drawNodeDetailCardContent, resolveNodeDetailCard } from "./detailCard/detailCardRenderer.ts";
import { detailCardPlateSurface3D } from "./detailCard/detailCardTokens.ts";
import { drawRoundedRect, statusAccentColor, wrapCjkTextCached } from "./drawPrimitives.ts";
import { hexToRgba } from "./edgeStyling.ts";
import { drawEntityAvatar2D } from "./entityAvatarBitmapCache.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "./expandedCard.ts";
import { sharedCanvasAvatarPass } from "./gl/avatarPass.ts";
import { sharedCanvasCardPass2D } from "./gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "./gl/glContext.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "./gl/textAtlas.ts";
import { resolve3DCaptionLodTier, stepLodDetailAlphas } from "./lod.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";

const DIMMED_BADGE_FILL = "rgba(113, 113, 122, 0.16)";
const DIMMED_BADGE_TEXT = "#71717A";

/** A node's plugin decorator marks for its caption (`captionDecorations3d.ts`). */
function resolveNodeCaptionDecorations(
  ctx: CanvasRenderingContext2D,
  node: NodeSpatialLayout,
  resolveDecorators: NodeDecoratorLookup,
): Caption3DDecorations {
  return resolveCaption3DDecorations(resolveDecorators(node), (text) => {
    ctx.font = CAPTION_3D_BADGE_FONT;
    return ctx.measureText(text).width;
  });
}

/**
 * De-noised floating micro-caption below a 3D node sculpture (Scheme 3):
 * - At rest (`expandMix -> 0.0`): ultra-clean pill capsule with status dot + concise 1-line title.
 * - On hover (`expandMix -> 1.0`): smoothly expands & cross-fades into the zoom-compensated
 *   (`computeAdaptiveDetailCardScale`) shared detail card, which grows from its `peek` tier into the
 *   `inspect` tier as `inspectMix -> 1.0` (see `detailCard/detailCardLayout.ts`).
 */
export function drawNodeSandboxCaption3D(
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  item: {
    topX: number;
    topY: number;
    node: NodeSpatialLayout;
    effectiveStatus: string;
    smoothAccent?: string;
    expandMix?: number;
    inspectMix?: number;
    emphMix?: number;
    inSpotlight?: boolean;
    nodeWeight?: number;
    visualOpacity?: number;
  },
  cleanId: string,
  isFocused: boolean,
  isHighlightedEntity: boolean,
  isDimmed = false,
  viewportW = 1280,
  viewportH = 800,
  targetSourceChipHitBoxes: WorldSourceChipHitBox[] = [],
  pivotBranches: WhatIfBranchDetail[] = [],
  targetWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [],
  targetPluginChipHitBoxes: WorldPluginChipHitBox[] = [],
  targetRelationHitBoxes: WorldCardRelationHitBox[] = [],
  targetTooltipHitBoxes: WorldCardTooltipHitBox[] = [],
  resolveDecorators: NodeDecoratorLookup = NO_NODE_DECORATORS,
  targetEntityHitBoxes: WorldCardEntityHitBox[] = [],
  activeEntitySpotlightName: string | null = null,
) {
  const accent = isDimmed
    ? "#52525B"
    : (item.smoothAccent ??
      statusAccentColor(
        item.effectiveStatus,
        item.node.branch_id,
        frame.theme.tokens["accent.primary"],
        item.node.class || item.node.kind,
        frame.theme.tokens["ink.muted"],
      ));
  const bx = item.topX;
  const by = item.topY;
  const nodeW = Math.max(0, Math.min(1, item.nodeWeight ?? 0));
  const rawExpand = isDimmed ? 0.0 : (item.expandMix ?? 0.0);
  const smoothExpand = rawExpand * rawExpand * (3 - 2 * rawExpand);

  const isWhatIfNode = item.node.branch_id !== "main";
  const wiToken = isWhatIfNode ? getWhatIfBranchVisualToken(item.node.branch_id) : null;
  const wiSelfBadgeText = wiToken ? `⑂ ${wiToken.shortLabel.slice(0, 8)}` : "";
  const wiBadgeExtraW = isWhatIfNode ? 52 : pivotBranches.length > 0 ? 32 : 0;
  const pillH = Math.round(20.5 + nodeW * 2.0);
  const isTerritorySpotlighted =
    !isDimmed &&
    Boolean(wb.hoveredTerritoryHeaderId || wb.activelyDraggedSwimlaneKey) &&
    item.inSpotlight === true;
  const emph = Math.max(0, Math.min(1, item.emphMix ?? 0));
  const showSpotlightAvatar =
    !isDimmed && isHighlightedEntity && Boolean(activeEntitySpotlightName);
  const activeProjectId = wb.SNAP?.active_project_id;

  if (smoothExpand <= 0.01) {
    const forceFullLod = isFocused || isHighlightedEntity || isTerritorySpotlighted;
    const lodTier = resolve3DCaptionLodTier(wb.zoom, nodeW, forceFullLod);
    const lodAlphas = forceFullLod
      ? { tier: "full" as const, reducedAlpha: 1, fullAlpha: 1 }
      : stepLodDetailAlphas(
          nodeW > 0.55 ? "caption-3d::hub" : "caption-3d::base",
          lodTier,
          wb.lastFrameDt,
        );
    if (lodAlphas.reducedAlpha <= 0.01) {
      return;
    }
    // Decorator marks are full-tier details, as on 2D cards
    const deco =
      lodAlphas.fullAlpha > 0.01
        ? resolveNodeCaptionDecorations(ctx, item.node, resolveDecorators)
        : NO_CAPTION_3D_DECORATIONS;

    const avatarSlotW = showSpotlightAvatar && lodAlphas.fullAlpha > 0.01 ? 18 : 0;
    let shortLine = "";
    let pillW = Math.round(68 + nodeW * 18);
    const fontSizePx = Number((10.3 + nodeW * 0.8).toFixed(1));
    const pillFont = `${nodeW > 0.55 ? 600 : 500} ${fontSizePx}px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    if (lodAlphas.fullAlpha > 0.01) {
      const maxRestTextW = Math.round(104 + nodeW * 24);
      ctx.font = pillFont;
      shortLine = wrapCjkTextCached(ctx, item.node.content, maxRestTextW, 1)[0] ?? `#${cleanId}`;
      const textW = Math.min(maxRestTextW, ctx.measureText(shortLine).width);
      pillW = Math.max(58, textW + 24 + avatarSlotW + wiBadgeExtraW + deco.badgesWidth);
    }

    // Whisper-quiet floating museum pill at rest (weighted by structural centrality, brightened under territory spotlight)
    const pillX = bx - pillW * 0.5;
    const pillY = by + 13;
    const pillFill = isDimmed ? "rgba(12, 12, 16, 0.68)" : frame.theme.tokens["caption.pillFill"];
    // A decorator ring is the pill border (never a base ring, which means `stale`); a what-if border wins
    const ringHex = !isDimmed && !isWhatIfNode ? deco.ringHex : null;
    const isAlertStatus = item.effectiveStatus === "falsified" || item.effectiveStatus === "stale";
    const pillStroke = isDimmed
      ? "rgba(113, 113, 122, 0.14)"
      : isWhatIfNode && wiToken
        ? wiToken.badgeBorder
        : ringHex
          ? hexToRgba(ringHex, emph > 0.15 ? 1 : 0.62 + nodeW * 0.22)
          : isTerritorySpotlighted || emph > 0.45 || isAlertStatus
            ? hexToRgba(accent, Math.max(isAlertStatus ? 0.56 : 0.34, isTerritorySpotlighted ? 0.68 : emph * 0.62))
            : (frame.theme.tokens["caption.pillStroke"] ??
              `rgba(255, 255, 255, ${(0.13 + nodeW * 0.12).toFixed(3)})`);
    const pillBorderW = isWhatIfNode
      ? 1.15
      : isTerritorySpotlighted || ringHex
        ? Math.max(1.15, 0.82 + nodeW * 0.45)
        : 0.82 + nodeW * 0.45;
    const badgeRightX = pillX + pillW - 5 - wiBadgeExtraW;
    const badgeY = pillY + (pillH - CAPTION_3D_BADGE_H) * 0.5;
    const baseAlpha = (item.visualOpacity ?? 1.0) * lodAlphas.reducedAlpha;

    const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
    if (gl) {
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const bucket = resolveTextZoomBucket(wb.zoom, dpr);
      if (!isDimmed && isWhatIfNode && wiToken) {
        sharedCanvasCardPass2D.enqueueBox({
          wx: pillX,
          wy: pillY,
          ww: pillW,
          wh: pillH,
          radius: pillH * 0.5,
          fillColor: pillFill,
          alpha: baseAlpha,
        });
        sharedCanvasCardPass2D.enqueueBox({
          wx: pillX,
          wy: pillY,
          ww: pillW,
          wh: pillH,
          radius: pillH * 0.5,
          fillColor: wiToken.laneFill,
          borderColor: pillStroke,
          borderWidth: pillBorderW,
          dashOn: 4.5,
          dashOff: 2.5,
          alpha: baseAlpha,
        });
      } else {
        sharedCanvasCardPass2D.enqueueBox({
          wx: pillX,
          wy: pillY,
          ww: pillW,
          wh: pillH,
          radius: pillH * 0.5,
          fillColor: pillFill,
          borderColor: pillStroke,
          borderWidth: pillBorderW,
          alpha: baseAlpha,
        });
      }

      sharedCanvasCardPass2D.enqueueCircle({
        cx: pillX + 9,
        cy: pillY + pillH * 0.5,
        r: 2.4 + nodeW * 1.35,
        fillColor: accent,
        alpha: baseAlpha,
      });

      if (lodAlphas.fullAlpha < 0.99) {
        sharedCanvasCardPass2D.enqueueBox({
          wx: pillX + 16,
          wy: pillY + pillH * 0.5 - 2.1,
          ww: Math.max(18, pillW - 24),
          wh: 4.2,
          radius: 2.1,
          fillColor: isDimmed ? "rgba(113, 113, 122, 0.35)" : "rgba(148, 163, 184, 0.38)",
          alpha: baseAlpha * (1.0 - lodAlphas.fullAlpha),
        });
      }

      if (lodAlphas.fullAlpha > 0.01) {
        const fullAlpha = baseAlpha * lodAlphas.fullAlpha;
        if (showSpotlightAvatar && activeEntitySpotlightName) {
          sharedCanvasAvatarPass.enqueueAvatar(gl, {
            wx: pillX + 15.5,
            wy: pillY + (pillH - 14) * 0.5,
            size: 14,
            radius: 3.5,
            borderWidth: 0,
            alpha: fullAlpha,
            projectId: activeProjectId,
            entityName: activeEntitySpotlightName,
          });
        }
        const maxRestTextW = Math.round(104 + nodeW * 24);
        const textLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
          text: shortLine,
          font: pillFont,
          fontSizePx,
          maxWidth: maxRestTextW,
          maxLines: 1,
          bucket,
        });
        sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
          x: pillX + 16 + avatarSlotW - 1,
          y: pillY + pillH * 0.68 - fontSizePx,
          w: textLookup.logicalW,
          h: textLookup.logicalH,
          lookup: textLookup,
          primaryColor: isDimmed
            ? "#71717A"
            : item.effectiveStatus === "falsified"
              ? "#94A3B8"
              : "#F8FAFC",
          primaryAlpha: fullAlpha * (isDimmed ? 1.0 : 0.84 + nodeW * 0.16),
        });

        if (isWhatIfNode && wiToken) {
          const wiW = 46;
          const wiX = pillX + pillW - wiW - 5;
          const wiY = pillY + (pillH - 13) * 0.5;
          sharedCanvasCardPass2D.enqueueBox({
            wx: wiX,
            wy: wiY,
            ww: wiW,
            wh: 13,
            radius: 4,
            fillColor: isDimmed ? "rgba(113, 113, 122, 0.16)" : wiToken.badgeBg,
            alpha: fullAlpha,
          });
          const badgeFont = `600 8px "JetBrains Mono", "SF Mono", monospace`;
          const badgeLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
            text: wiSelfBadgeText,
            font: badgeFont,
            fontSizePx: 8,
            maxWidth: wiW,
            maxLines: 1,
            bucket,
          });
          sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
            x: wiX + 3.5 - 1,
            y: wiY + 9.5 - 8,
            w: badgeLookup.logicalW,
            h: badgeLookup.logicalH,
            lookup: badgeLookup,
            primaryColor: isDimmed ? "#71717A" : wiToken.textHex,
            primaryAlpha: fullAlpha,
          });
        } else if (pivotBranches.length > 0) {
          const firstToken = getWhatIfBranchVisualToken(pivotBranches[0]!.branch_id);
          const wiX = pillX + pillW - 31;
          const wiY = pillY + (pillH - 13) * 0.5;
          sharedCanvasCardPass2D.enqueueBox({
            wx: wiX,
            wy: wiY,
            ww: 26,
            wh: 13,
            radius: 4,
            fillColor: isDimmed ? "rgba(113, 113, 122, 0.16)" : firstToken.badgeBg,
            alpha: fullAlpha,
          });
          const pivotFont = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
          const pivotLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
            text: `⑂ ${pivotBranches.length}`,
            font: pivotFont,
            fontSizePx: 8.5,
            maxWidth: 26,
            maxLines: 1,
            bucket,
          });
          sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
            x: wiX + 4 - 1,
            y: wiY + 9.5 - 8.5,
            w: pivotLookup.logicalW,
            h: pivotLookup.logicalH,
            lookup: pivotLookup,
            primaryColor: isDimmed ? "#71717A" : firstToken.textHex,
            primaryAlpha: fullAlpha,
          });
          if (!isDimmed && lodAlphas.fullAlpha > 0.5) {
            targetWhatIfChipHitBoxes.push({
              key: `whatif-pill-3d::${cleanId}`,
              node_id: cleanId,
              owner_branch_id: item.node.branch_id,
              branch_id: pivotBranches[0]!.branch_id,
              action: "switch-branch",
              wx: wiX,
              wy: wiY,
              ww: 26,
              wh: 13,
            });
          }
        }

        if (deco.badges.length > 0) {
          placeCaption3DBadges(deco, badgeRightX, (badge, badgeX) => {
            sharedCanvasCardPass2D.enqueueBox({
              wx: badgeX,
              wy: badgeY,
              ww: badge.width,
              wh: CAPTION_3D_BADGE_H,
              radius: CAPTION_3D_BADGE_RADIUS,
              fillColor: isDimmed ? DIMMED_BADGE_FILL : hexToRgba(badge.accentHex, 0.22),
              alpha: fullAlpha,
            });
            const badgeLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
              text: badge.text,
              font: CAPTION_3D_BADGE_FONT,
              fontSizePx: CAPTION_3D_BADGE_FONT_PX,
              maxWidth: CAPTION_3D_BADGE_MAX_TEXT_W,
              maxLines: 1,
              bucket,
            });
            sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
              x: badgeX + CAPTION_3D_BADGE_PAD_X - 1,
              y: badgeY + 9.5 - CAPTION_3D_BADGE_FONT_PX,
              w: badgeLookup.logicalW,
              h: badgeLookup.logicalH,
              lookup: badgeLookup,
              primaryColor: isDimmed ? DIMMED_BADGE_TEXT : badge.accentHex,
              primaryAlpha: fullAlpha,
            });
          });
        }
      }
      return;
    }

    ctx.save();
    ctx.globalAlpha *= lodAlphas.reducedAlpha;
    ctx.fillStyle = pillFill;
    ctx.strokeStyle = pillStroke;
    ctx.lineWidth = pillBorderW;
    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, pillH * 0.5);
    ctx.fill();
    if (!isDimmed && isWhatIfNode && wiToken) {
      ctx.fillStyle = wiToken.laneFill;
      ctx.fill();
      ctx.save();
      ctx.setLineDash([4.5, 2.5]);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.stroke();
    }

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(pillX + 9, pillY + pillH * 0.5, 2.4 + nodeW * 1.35, 0, Math.PI * 2);
    ctx.fill();

    if (lodAlphas.fullAlpha < 0.99) {
      ctx.save();
      ctx.globalAlpha *= 1.0 - lodAlphas.fullAlpha;
      ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.35)" : "rgba(148, 163, 184, 0.38)";
      drawRoundedRect(
        ctx,
        pillX + 16,
        pillY + pillH * 0.5 - 2.1,
        Math.max(18, pillW - 24),
        4.2,
        2.1,
      );
      ctx.fill();
      ctx.restore();
    }

    if (lodAlphas.fullAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha *= lodAlphas.fullAlpha;
      if (showSpotlightAvatar && activeEntitySpotlightName) {
        drawEntityAvatar2D(
          ctx,
          activeProjectId,
          activeEntitySpotlightName,
          pillX + 15.5,
          pillY + (pillH - 14) * 0.5,
          14,
          {
            radius: 3.5,
            borderWidth: 0,
            alpha: 1,
          },
        );
      }
      ctx.fillStyle = isDimmed
        ? "#71717A"
        : item.effectiveStatus === "falsified"
          ? "#94A3B8"
          : `rgba(248, 250, 252, ${(0.84 + nodeW * 0.16).toFixed(3)})`;
      ctx.fillText(shortLine, pillX + 16 + avatarSlotW, pillY + pillH * 0.68);

      if (isWhatIfNode && wiToken) {
        const wiW = 46;
        const wiX = pillX + pillW - wiW - 5;
        const wiY = pillY + (pillH - 13) * 0.5;
        ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.16)" : wiToken.badgeBg;
        drawRoundedRect(ctx, wiX, wiY, wiW, 13, 4);
        ctx.fill();
        ctx.fillStyle = isDimmed ? "#71717A" : wiToken.textHex;
        ctx.font = `600 8px "JetBrains Mono", "SF Mono", monospace`;
        ctx.fillText(wiSelfBadgeText, wiX + 3.5, wiY + 9.5);
      } else if (pivotBranches.length > 0) {
        const firstToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
        const wiX = pillX + pillW - 31;
        const wiY = pillY + (pillH - 13) * 0.5;
        ctx.fillStyle = isDimmed ? "rgba(113, 113, 122, 0.16)" : firstToken.badgeBg;
        drawRoundedRect(ctx, wiX, wiY, 26, 13, 4);
        ctx.fill();
        ctx.fillStyle = isDimmed ? "#71717A" : firstToken.textHex;
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        ctx.fillText(`⑂ ${pivotBranches.length}`, wiX + 4, wiY + 9.5);
        if (!isDimmed && lodAlphas.fullAlpha > 0.5) {
          targetWhatIfChipHitBoxes.push({
            key: `whatif-pill-3d::${cleanId}`,
            node_id: cleanId,
            owner_branch_id: item.node.branch_id,
            branch_id: pivotBranches[0].branch_id,
            action: "switch-branch",
            wx: wiX,
            wy: wiY,
            ww: 26,
            wh: 13,
          });
        }
      }

      if (deco.badges.length > 0) {
        ctx.font = CAPTION_3D_BADGE_FONT;
        placeCaption3DBadges(deco, badgeRightX, (badge, badgeX) => {
          ctx.fillStyle = isDimmed ? DIMMED_BADGE_FILL : hexToRgba(badge.accentHex, 0.22);
          drawRoundedRect(ctx, badgeX, badgeY, badge.width, CAPTION_3D_BADGE_H, CAPTION_3D_BADGE_RADIUS);
          ctx.fill();
          ctx.fillStyle = isDimmed ? DIMMED_BADGE_TEXT : badge.accentHex;
          ctx.fillText(
            badge.text,
            badgeX + CAPTION_3D_BADGE_PAD_X,
            badgeY + 9.5,
            CAPTION_3D_BADGE_MAX_TEXT_W,
          );
        });
      }
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // Measure rest pill dimensions for smooth expansion interpolation
  const expandDeco = resolveNodeCaptionDecorations(ctx, item.node, resolveDecorators);
  const expandAvatarSlotW = showSpotlightAvatar ? 18 : 0;
  const maxRestTextW = Math.round(104 + nodeW * 24);
  ctx.font = `${nodeW > 0.55 ? 600 : 500} ${(10.3 + nodeW * 0.8).toFixed(1)}px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const shortLine = wrapCjkTextCached(ctx, item.node.content, maxRestTextW, 1)[0] ?? `#${cleanId}`;
  const textW = Math.min(maxRestTextW, ctx.measureText(shortLine).width);
  const pillW = Math.max(58, textW + 24 + expandAvatarSlotW + wiBadgeExtraW + expandDeco.badgesWidth);

  // Shared peek / inspect detail card (fixed logical width, so expanding never re-wraps text)
  const card = resolveNodeDetailCard(ctx, item.node, item.effectiveStatus, pivotBranches);
  if (!card) return;
  const rawInspect = Math.max(0, Math.min(1, item.inspectMix ?? 0));
  const smoothInspect = rawInspect * rawInspect * (3 - 2 * rawInspect);
  const plateTargetW = DETAIL_CARD_WIDTH;
  const plateTargetH = interpolateDetailCardHeight(card.layout, smoothInspect);

  // Smoothly interpolate card box & corner radius from compact rest pill to full inspection card
  const curW = pillW + (plateTargetW - pillW) * smoothExpand;
  const curH = pillH + (plateTargetH - pillH) * smoothExpand;
  const curR = 10.5 + (8.0 - 10.5) * smoothExpand;

  // Apply zoom-compensating local scale & viewport clamping so expanded details are always crisp
  const localScale = computeAdaptiveDetailCardScale(wb.zoom, smoothExpand);
  const worldCardW = curW * localScale;
  const worldCardH = curH * localScale;
  const clamped = clampExpandedCardBoxInWorld(
    bx,
    by + 13,
    worldCardW,
    worldCardH,
    smoothExpand,
    viewportW,
    viewportH,
  );

  // Subtle leader tether from 3D sculpture plinth to expanded detail plaque
  if (smoothExpand > 0.08) {
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = smoothExpand * 0.48;
    ctx.lineWidth = Math.max(1, 1.15 / Math.max(0.35, wb.zoom));
    ctx.beginPath();
    ctx.moveTo(bx, by + 6);
    ctx.lineTo(clamped.centerX, clamped.topY);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(clamped.centerX, clamped.topY);
  ctx.scale(localScale, localScale);
  const curX = -curW * 0.5;
  const curY = 0;

  // Soft elevation shadow beneath expanding inspection plaque (boosted when focused over overlapping entity cards)
  ctx.fillStyle = `rgba(0, 0, 0, ${(isFocused ? 0.42 + smoothExpand * 0.42 : 0.20 + smoothExpand * 0.42).toFixed(3)})`;
  drawRoundedRect(ctx, curX + 1.5, curY + (isFocused ? 5.5 : 4.0), curW, curH, curR);
  ctx.fill();

  ctx.fillStyle = detailCardPlateSurface3D(
    frame.theme.tokens["surface.plate3d"],
    isFocused ? 0.99 : 0.84 + smoothExpand * 0.14,
  );
  ctx.strokeStyle =
    smoothExpand > 0.2 ? accent : isWhatIfNode && wiToken ? wiToken.badgeBorder : "rgba(255, 255, 255, 0.18)";
  ctx.lineWidth = (isFocused ? 1.35 : 0.85) + smoothExpand * 0.55;
  drawRoundedRect(ctx, curX, curY, curW, curH, curR);
  ctx.fill();
  if (isWhatIfNode && wiToken) {
    ctx.fillStyle = wiToken.laneFill;
    ctx.fill();
    ctx.save();
    ctx.setLineDash([6, 3.5]);
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.stroke();
  }

  // Clip inner contents during smooth 0 -> 1 expansion / 1 -> 0 collapse
  drawRoundedRect(ctx, curX, curY, curW, curH, curR);
  ctx.clip();

  // Cross-fade out rest pill text during early expansion
  if (smoothExpand < 0.45) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - smoothExpand * 2.3);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(curX + 9, curY + 10.5, 2.6, 0, Math.PI * 2);
    ctx.fill();
    if (showSpotlightAvatar && activeEntitySpotlightName) {
      drawEntityAvatar2D(
        ctx,
        activeProjectId,
        activeEntitySpotlightName,
        curX + 15.5,
        curY + (21 - 14) * 0.5,
        14,
        {
          radius: 3.5,
          borderWidth: 0,
          alpha: 1,
        },
      );
    }
    ctx.fillStyle = "rgba(248, 250, 252, 0.92)";
    ctx.font = `500 10.5px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillText(shortLine, curX + 16 + expandAvatarSlotW, curY + 14.2);
    ctx.restore();
  }

  // Cross-fade in the shared detail card content
  drawNodeDetailCardContent(ctx, card, {
    left: curX,
    top: curY,
    alpha: Math.min(1.0, Math.max(0, (smoothExpand - 0.15) / 0.85)),
    inspectMix: smoothInspect,
    accent,
    hits: {
      isInteractive: !isDimmed && smoothExpand > 0.45,
      originX: clamped.centerX,
      originY: clamped.topY,
      scale: localScale,
      sources: targetSourceChipHitBoxes,
      whatIf: targetWhatIfChipHitBoxes,
      plugins: targetPluginChipHitBoxes,
      relations: targetRelationHitBoxes,
      entities: targetEntityHitBoxes,
      tooltips: targetTooltipHitBoxes,
    },
  });

  ctx.restore();
}
