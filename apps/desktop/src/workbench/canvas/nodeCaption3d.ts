// 3D node caption card renderer.
import { resolveChineseNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import type { WhatIfBranchDetail } from "../../types.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { resolveNodeLinkedSources } from "../editor/citationModel.ts";
import type { WorldPluginChipHitBox, WorldSourceChipHitBox, WorldWhatIfChipHitBox } from "./canvasTypes.ts";
import { drawRoundedRect, statusAccentColor, wrapCjkTextCached } from "./drawPrimitives.ts";
import { hexToRgba } from "./edgeStyling.ts";
import {
  clampExpandedCardBoxInWorld,
  computeAdaptiveDetailCardScale,
  computeLinkedSourcesBlockHeight,
  computePluginChipsBlockHeight,
  drawExpandedCardLinkedSources,
  drawExpandedCardPluginChips,
  drawExpandedCardWhatIfChip,
} from "./expandedCard.ts";
import { computeNodeDegreeStats } from "./nodeRenderModel.ts";

/**
 * De-noised floating micro-caption below a 3D node sculpture (Scheme 3):
 * - At rest (`expandMix -> 0.0`): ultra-clean pill capsule with status dot + concise 1-line title.
 * - On hover/focus (`expandMix -> 1.0`): smoothly expands & cross-fades into a zoom-compensated
 *   inspection card (`computeAdaptiveDetailCardScale`) displaying `#id · TYPE · L<layer> · @date`,
 *   full wrapped `content` (no truncation), `STATUS` badge, connected edge count, `@source` citations,
 *   and `case_id · L<line>`, guaranteed to be clearly readable at any canvas zoom level.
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

  // Measure full expanded multi-line card dimensions in fixed logical units (zero reflow jitter!)
  const plateTargetW = 288;
  ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const fullLines = wrapCjkTextCached(ctx, item.node.content, plateTargetW - 24, 6);
  const linkedSources = resolveNodeLinkedSources(item.node);
  const sourcesBlockH = computeLinkedSourcesBlockHeight(linkedSources.length);
  const whatIfBlockH = 24;
  const pluginChips = wb.pluginHost?.evaluateCardActionChips(item.node) ?? [];
  const pluginChipsH = computePluginChipsBlockHeight(pluginChips.length);
  const lineH = 16.5;
  const plateTargetH = Math.max(
    76,
    30 + fullLines.length * lineH + sourcesBlockH + whatIfBlockH + pluginChipsH + 26,
  );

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

  const cardSurfaceAlpha = isFocused ? 0.99 : 0.84 + smoothExpand * 0.14;
  ctx.fillStyle =
    theme === "glass"
      ? `rgba(14, 26, 44, ${(isFocused ? 0.99 : 0.82 + smoothExpand * 0.15).toFixed(3)})`
      : theme === "tabletop"
        ? `rgba(9, 12, 26, ${(isFocused ? 0.99 : 0.85 + smoothExpand * 0.13).toFixed(3)})`
        : theme === "terrain"
          ? `rgba(26, 18, 36, ${(isFocused ? 0.99 : 0.84 + smoothExpand * 0.13).toFixed(3)})`
          : `rgba(10, 15, 32, ${cardSurfaceAlpha.toFixed(3)})`;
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

  // Cross-fade in full multi-line node inspection content
  if (smoothExpand > 0.15) {
    const contentAlpha = Math.min(1.0, (smoothExpand - 0.15) / 0.85);
    ctx.save();
    ctx.globalAlpha = contentAlpha;

    // 1) Top Header Band: Status Dot + #id + TYPE · L<layer> + @event_time
    ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(curX, curY, curW, 24);

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(curX + 11, curY + 12, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#FAF9F5";
    ctx.font = `600 10.5px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(`#${cleanId}`, curX + 19, curY + 15.8);

    const idW = ctx.measureText(`#${cleanId}`).width;
    ctx.fillStyle = "#94A3B8";
    ctx.font = `500 9.5px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
    const activeProjMode3d =
      wb.SNAP?.projects.find((p) => p.project_id === wb.SNAP?.active_project_id)?.mode ?? "decision_os";
    const resolvedType3d =
      wb.currentLang === "zh"
        ? resolveChineseNodeTypeLabel(item.node.node_type, activeProjMode3d)
        : item.node.node_type.toUpperCase();
    ctx.fillText(
      `${resolvedType3d} · L${item.node.layer}`,
      curX + 25 + idW,
      curY + 15.8,
    );

    const dateStr = item.node.event_time || item.node.recorded_at || "";
    if (dateStr) {
      const dw = ctx.measureText(dateStr).width;
      ctx.fillStyle = "#94A3B8";
      ctx.fillText(dateStr, curX + curW - dw - 11, curY + 15.8);
    }

    // 2) Full Multi-Line Wrapped Body Content (No 1-line truncation!)
    ctx.fillStyle = item.effectiveStatus === "falsified" ? "#94A3B8" : "#F8FAFC";
    ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    fullLines.forEach((ln, idx) => {
      const ly = curY + 40 + idx * lineH;
      ctx.fillText(ln, curX + 12, ly);
    });

    // 2.5) Clickable @source Citation Pills (click to open in Document Preview right drawer)
    const sourcesTopY = curY + 34 + fullLines.length * lineH;
    if (smoothExpand > 0.25 && linkedSources.length > 0) {
      drawExpandedCardLinkedSources(
        ctx,
        cleanId,
        item.node.case_id,
        linkedSources,
        curX,
        sourcesTopY,
        curW,
        clamped.centerX,
        clamped.topY,
        localScale,
        smoothExpand,
        !isDimmed,
        targetSourceChipHitBoxes,
      );
    }

    // 2.6) Clickable What-If Counterfactual Action Chip
    if (smoothExpand > 0.25) {
      const whatIfTopY = sourcesTopY + sourcesBlockH;
      drawExpandedCardWhatIfChip(
        ctx,
        cleanId,
        item.node.branch_id,
        pivotBranches,
        curX,
        whatIfTopY,
        curW,
        clamped.centerX,
        clamped.topY,
        localScale,
        smoothExpand,
        !isDimmed,
        targetWhatIfChipHitBoxes,
      );

      const pluginChipsTopY = whatIfTopY + whatIfBlockH;
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardPluginChips(
        ctx,
        item.node,
        curX,
        pluginChipsTopY,
        curW,
        clamped.centerX,
        clamped.topY,
        localScale,
        smoothExpand,
        !isDimmed,
        targetPluginChipHitBoxes,
      );
      ctx.restore();
    }

    // 3) Bottom Metadata Footer: STATUS · Edge Degree · @source Citations · Case & Line
    const footY = curY + plateTargetH - 8;
    const deg = computeNodeDegreeStats(cleanId);
    ctx.fillStyle = accent;
    ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
    const statusText = `${item.effectiveStatus.toUpperCase()} · ${deg.total}E`;
    ctx.fillText(statusText, curX + 12, footY);

    const srcCount = linkedSources.length;
    let rightOffset = curX + curW - 11;
    const locLabel = `${item.node.case_id.slice(0, 16)} · L${item.node.line_number}`;
    ctx.font = `500 9.2px "JetBrains Mono", "SF Mono", monospace`;
    const locW = ctx.measureText(locLabel).width;
    ctx.fillStyle = "#94A3B8";
    ctx.fillText(locLabel, rightOffset - locW, footY);
    rightOffset -= locW + 6;

    if (srcCount > 0) {
      const srcTag = srcCount > 1 ? `SRC×${srcCount}` : "SRC";
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const stW = ctx.measureText(srcTag).width + 9;
      ctx.fillStyle = "rgba(129, 140, 248, 0.22)";
      drawRoundedRect(ctx, rightOffset - stW, footY - 10, stW, 13, 3.5);
      ctx.fill();
      ctx.fillStyle = "#A5B4FC";
      ctx.fillText(srcTag, rightOffset - stW + 4.5, footY - 0.5);
      rightOffset -= stW + 5;
    }

    if (isWhatIfNode && wiToken) {
      const wiSelfTag = `⑂ ${wiToken.shortLabel}`;
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const wtW = ctx.measureText(wiSelfTag).width + 9;
      ctx.fillStyle = wiToken.badgeBg;
      drawRoundedRect(ctx, rightOffset - wtW, footY - 10, wtW, 13, 3.5);
      ctx.fill();
      ctx.fillStyle = wiToken.textHex;
      ctx.fillText(wiSelfTag, rightOffset - wtW + 4.5, footY - 0.5);
      rightOffset -= wtW + 5;
    } else if (pivotBranches.length > 0) {
      const firstToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
      const wiTag = `⑂ ${pivotBranches.length}`;
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const wtW = ctx.measureText(wiTag).width + 9;
      ctx.fillStyle = firstToken.badgeBg;
      drawRoundedRect(ctx, rightOffset - wtW, footY - 10, wtW, 13, 3.5);
      ctx.fill();
      ctx.fillStyle = firstToken.textHex;
      ctx.fillText(wiTag, rightOffset - wtW + 4.5, footY - 0.5);
      rightOffset -= wtW + 5;
    }

    const nodeDecorators3d = wb.pluginHost?.evaluateNodeDecorators(item.node) ?? [];
    for (const dec of nodeDecorators3d) {
      const badgeText = dec.badgeText ?? dec.badge?.text;
      const badgeAccent = dec.colorHex ?? dec.badge?.color ?? dec.badge?.accentHex ?? "#C084FC";
      if (badgeText) {
        ctx.save();
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const bW = ctx.measureText(badgeText).width + 9;
        ctx.fillStyle = dec.badge?.bgColor ?? hexToRgba(badgeAccent, 0.22);
        drawRoundedRect(ctx, rightOffset - bW, footY - 10, bW, 13, 3.5);
        ctx.fill();
        ctx.strokeStyle = dec.badge?.borderColor ?? hexToRgba(badgeAccent, 0.42);
        ctx.stroke();
        ctx.fillStyle = badgeAccent;
        ctx.fillText(badgeText, rightOffset - bW + 4.5, footY - 0.5);
        rightOffset -= bW + 5;
        ctx.restore();
      }
    }

    ctx.restore();
  }

  ctx.restore();
}
