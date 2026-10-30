// 3D node caption: rest pill that expands into the shared peek / inspect detail card plate.
import type { WhatIfBranchDetail } from "../../types.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import type {
  WorldCardRelationHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "./canvasTypes.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "./detailCard/detailCardLayout.ts";
import { drawNodeDetailCardContent, resolveNodeDetailCard } from "./detailCard/detailCardRenderer.ts";
import { detailCardPlateSurface3D } from "./detailCard/detailCardTokens.ts";
import { drawRoundedRect, statusAccentColor, wrapCjkTextCached } from "./drawPrimitives.ts";
import { hexToRgba } from "./edgeStyling.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "./expandedCard.ts";

/**
 * De-noised floating micro-caption below a 3D node sculpture (Scheme 3):
 * - At rest (`expandMix -> 0.0`): ultra-clean pill capsule with status dot + concise 1-line title.
 * - On hover (`expandMix -> 1.0`): smoothly expands & cross-fades into the zoom-compensated
 *   (`computeAdaptiveDetailCardScale`) shared detail card, which grows from its `peek` tier into the
 *   `inspect` tier as `inspectMix -> 1.0` (see `detailCard/detailCardLayout.ts`).
 */
export function drawNodeSandboxCaption3D(
  ctx: CanvasRenderingContext2D,
  theme: string,
  item: {
    topX: number;
    topY: number;
    node: NodeSpatialLayout;
    effectiveStatus: string;
    smoothAccent?: string;
    expandMix?: number;
    inspectMix?: number;
    nodeWeight?: number;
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
) {
  const accent = isDimmed
    ? "#52525B"
    : (item.smoothAccent ?? statusAccentColor(item.effectiveStatus, item.node.branch_id, theme));
  const bx = item.topX;
  const by = item.topY;
  const nodeW = Math.max(0, Math.min(1, item.nodeWeight ?? 0));
  const rawExpand = isDimmed
    ? 0.0
    : (item.expandMix ?? (isFocused || isHighlightedEntity ? 1.0 : 0.0));
  const smoothExpand = rawExpand * rawExpand * (3 - 2 * rawExpand);

  const isWhatIfNode = item.node.branch_id !== "main";
  const wiToken = isWhatIfNode ? getWhatIfBranchVisualToken(item.node.branch_id) : null;
  const wiSelfBadgeText = wiToken ? `⑂ ${wiToken.shortLabel.slice(0, 8)}` : "";

  // Measure rest pill dimensions
  const maxRestTextW = Math.round(104 + nodeW * 24);
  ctx.font = `${nodeW > 0.55 ? 600 : 500} ${(10.3 + nodeW * 0.8).toFixed(1)}px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const shortLine = wrapCjkTextCached(ctx, item.node.content, maxRestTextW, 1)[0] ?? `#${cleanId}`;
  const textW = Math.min(maxRestTextW, ctx.measureText(shortLine).width);
  const wiBadgeExtraW = isWhatIfNode ? 52 : pivotBranches.length > 0 ? 32 : 0;
  const pillW = Math.max(58, textW + 24 + wiBadgeExtraW);
  const pillH = Math.round(20.5 + nodeW * 2.0);

  if (smoothExpand <= 0.01) {
    // Whisper-quiet floating museum pill at rest (weighted by structural centrality)
    const pillX = bx - pillW * 0.5;
    const pillY = by + 13;

    ctx.fillStyle = isDimmed
      ? "rgba(12, 12, 16, 0.68)"
      : theme === "glass"
        ? "rgba(10, 20, 35, 0.90)"
        : theme === "tabletop"
          ? "rgba(7, 10, 22, 0.92)"
          : theme === "terrain"
            ? "rgba(28, 19, 38, 0.84)"
            : "rgba(10, 15, 32, 0.84)";
    ctx.strokeStyle = isDimmed
      ? "rgba(113, 113, 122, 0.14)"
      : isWhatIfNode && wiToken
        ? wiToken.badgeBorder
        : nodeW > 0.55
          ? hexToRgba(accent, 0.28 + nodeW * 0.26)
          : theme === "tabletop"
            ? "rgba(6, 182, 212, 0.26)"
            : theme === "glass"
              ? "rgba(16, 185, 129, 0.22)"
              : `rgba(255, 255, 255, ${(0.09 + nodeW * 0.12).toFixed(3)})`;
    ctx.lineWidth = isWhatIfNode ? 1.15 : 0.82 + nodeW * 0.45;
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

    ctx.fillStyle = isDimmed
      ? "#71717A"
      : item.effectiveStatus === "falsified"
        ? "#94A3B8"
        : `rgba(248, 250, 252, ${(0.84 + nodeW * 0.16).toFixed(3)})`;
    ctx.fillText(shortLine, pillX + 16, pillY + pillH * 0.68);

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
      if (!isDimmed) {
        targetWhatIfChipHitBoxes.push({
          key: `whatif-pill-3d::${cleanId}`,
          node_id: cleanId,
          branch_id: pivotBranches[0].branch_id,
          action: "switch-branch",
          wx: wiX,
          wy: wiY,
          ww: 26,
          wh: 13,
        });
      }
    }
    return;
  }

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

  ctx.fillStyle = detailCardPlateSurface3D(theme, isFocused ? 0.99 : 0.84 + smoothExpand * 0.14);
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
    ctx.fillStyle = "rgba(248, 250, 252, 0.92)";
    ctx.font = `500 10.5px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillText(shortLine, curX + 16, curY + 14.2);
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
    },
  });

  ctx.restore();
}
