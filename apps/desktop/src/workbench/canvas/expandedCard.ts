// Expanded node inspection card blocks: linked sources, what-if and plugin chips.
import type { WhatIfBranchDetail } from "../../types.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout } from "../core/types.ts";
import { formatWhatIfFriendlyName, getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import type { LinkedSourceChipSpec } from "../editor/citationModel.ts";
import type { WorldPluginChipHitBox, WorldSourceChipHitBox, WorldWhatIfChipHitBox } from "./canvasTypes.ts";
import { drawRoundedRect, truncateTextToWidth } from "./drawPrimitives.ts";
import { hexToRgba } from "./edgeStyling.ts";

export function computeLinkedSourcesBlockHeight(sourceCount: number): number {
  const visibleCount = Math.min(3, Math.max(0, sourceCount));
  return visibleCount > 0 ? visibleCount * 22 + 4 : 0;
}

export function drawExpandedCardLinkedSources(
  ctx: CanvasRenderingContext2D,
  cleanId: string,
  caseId: string,
  linkedSources: LinkedSourceChipSpec[],
  cardLocalX: number,
  startLocalY: number,
  cardLocalW: number,
  worldAnchorCenterX: number,
  worldAnchorTopY: number,
  localScale: number,
  smoothExpand: number,
  isSelectable: boolean,
  targetHitBoxes: WorldSourceChipHitBox[],
) {
  const visibleSources = linkedSources.slice(0, 3);
  if (visibleSources.length === 0) return;

  const chipX = cardLocalX + 10;
  const chipW = cardLocalW - 20;
  const chipH = 19;
  const chipStepY = 22;
  const ctaText = wb.currentLang === "zh" ? "预览 ↗" : "Open ↗";

  visibleSources.forEach((spec, idx) => {
    const chipY = startLocalY + idx * chipStepY;
    const chipKey = `${cleanId}::${spec.raw}`;
    const isChipHovered = isSelectable && wb.hoveredSourceChipKey === chipKey;

    if (isSelectable && smoothExpand > 0.45) {
      targetHitBoxes.push({
        key: chipKey,
        node_id: cleanId,
        case_id: caseId,
        raw_source: spec.raw,
        rel_path: spec.relPath,
        label: spec.label,
        wx: worldAnchorCenterX + chipX * localScale,
        wy: worldAnchorTopY + chipY * localScale,
        ww: chipW * localScale,
        wh: chipH * localScale,
      });
    }

    ctx.save();
    ctx.fillStyle = isChipHovered
      ? "rgba(99, 102, 241, 0.30)"
      : "rgba(99, 102, 241, 0.14)";
    ctx.strokeStyle = isChipHovered
      ? "#818CF8"
      : "rgba(129, 140, 248, 0.34)";
    ctx.lineWidth = isChipHovered ? 1.15 : 0.9;
    drawRoundedRect(ctx, chipX, chipY, chipW, chipH, 4.5);
    ctx.fill();
    ctx.stroke();

    // Circular status dot (Editorial Obsidian 4-sided border + dot)
    ctx.fillStyle = isChipHovered ? "#C7D2FE" : "#818CF8";
    ctx.beginPath();
    ctx.arc(chipX + 7.5, chipY + chipH * 0.5, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // `@source` badge tag
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillStyle = isChipHovered ? "#E0E7FF" : "#A5B4FC";
    const tagText = "SOURCE";
    ctx.fillText(tagText, chipX + 14, chipY + 12.8);
    const tagW = ctx.measureText(tagText).width;

    // Right CTA ("预览 ↗" / "Open ↗")
    ctx.font = `600 8.8px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const ctaW = ctx.measureText(ctaText).width;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#A5B4FC";
    ctx.fillText(ctaText, chipX + chipW - ctaW - 7, chipY + 12.8);

    // Source label (truncated to fit cleanly between SOURCE tag and right CTA)
    const labelStartX = chipX + 19 + tagW;
    const maxLabelW = Math.max(30, chipX + chipW - ctaW - 13 - labelStartX);
    ctx.font = `500 10.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#F1F5F9";
    const fittedLabel = truncateTextToWidth(ctx, spec.label, maxLabelW);
    ctx.fillText(fittedLabel, labelStartX, chipY + 13);
    ctx.restore();
  });
}

export function drawExpandedCardWhatIfChip(
  ctx: CanvasRenderingContext2D,
  cleanId: string,
  nodeBranchId: string,
  pivotBranches: WhatIfBranchDetail[],
  cardLocalX: number,
  startLocalY: number,
  cardLocalW: number,
  worldAnchorCenterX: number,
  worldAnchorTopY: number,
  localScale: number,
  smoothExpand: number,
  isSelectable: boolean,
  targetHitBoxes: WorldWhatIfChipHitBox[],
) {
  const chipX = cardLocalX + 10;
  const chipY = startLocalY;
  const chipW = cardLocalW - 20;
  const chipH = 19;

  const isNodeOnWhatIf = nodeBranchId !== "main";
  const hasPivotBranches = pivotBranches.length > 0;
  const primaryBranch = pivotBranches[0];
  const activeSimBranch =
    !wb.showAllWhatIfBranches && wb.SNAP?.active_branch_id && wb.SNAP.active_branch_id !== "main"
      ? wb.SNAP.active_branch_id
      : null;
  const canAppendToActiveSim = !isNodeOnWhatIf && Boolean(activeSimBranch) && !hasPivotBranches;
  const action: WorldWhatIfChipHitBox["action"] =
    isNodeOnWhatIf || canAppendToActiveSim
      ? "append-step"
      : hasPivotBranches
        ? "switch-branch"
        : "create-branch";
  const targetBranchId = isNodeOnWhatIf
    ? nodeBranchId
    : canAppendToActiveSim && activeSimBranch
      ? activeSimBranch
      : hasPivotBranches
        ? primaryBranch.branch_id
        : `what-if/plan-${cleanId}`;
  const visualBranchId = isNodeOnWhatIf
    ? nodeBranchId
    : canAppendToActiveSim && activeSimBranch
      ? activeSimBranch
      : hasPivotBranches
        ? primaryBranch.branch_id
        : `what-if/plan-${cleanId}`;
  const wiToken = getWhatIfBranchVisualToken(visualBranchId);
  const chipKey = `whatif::${cleanId}::${targetBranchId}`;
  const isChipHovered = isSelectable && wb.hoveredWhatIfChipKey === chipKey;

  if (isSelectable && smoothExpand > 0.45) {
    targetHitBoxes.push({
      key: chipKey,
      node_id: cleanId,
      branch_id: targetBranchId,
      action,
      wx: worldAnchorCenterX + chipX * localScale,
      wy: worldAnchorTopY + chipY * localScale,
      ww: chipW * localScale,
      wh: chipH * localScale,
    });
  }

  ctx.save();
  ctx.fillStyle = isChipHovered
    ? hexToRgba(wiToken.accentHex, 0.28)
    : hasPivotBranches || isNodeOnWhatIf || canAppendToActiveSim
      ? wiToken.badgeBg
      : hexToRgba(wiToken.accentHex, 0.08);
  ctx.strokeStyle = isChipHovered
    ? wiToken.accentHex
    : hasPivotBranches || isNodeOnWhatIf || canAppendToActiveSim
      ? wiToken.badgeBorder
      : hexToRgba(wiToken.accentHex, 0.24);
  ctx.lineWidth = isChipHovered ? 1.15 : 0.9;
  drawRoundedRect(ctx, chipX, chipY, chipW, chipH, 4.5);
  ctx.fill();
  ctx.stroke();

  // Circular status dot (Editorial Obsidian 4-sided border + dot)
  ctx.fillStyle = isChipHovered ? wiToken.textHex : wiToken.accentHex;
  ctx.beginPath();
  ctx.arc(chipX + 7.5, chipY + chipH * 0.5, 2.3, 0, Math.PI * 2);
  ctx.fill();

  // `WHAT-IF` badge tag
  ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillStyle = isChipHovered ? "#FFFFFF" : wiToken.textHex;
  const tagText =
    hasPivotBranches && pivotBranches.length > 1
      ? `WHAT-IF×${pivotBranches.length}`
      : isNodeOnWhatIf
        ? wiToken.badgeText
        : "WHAT-IF";
  ctx.fillText(tagText, chipX + 14, chipY + 12.8);
  const tagW = ctx.measureText(tagText).width;

  const ctaText =
    isNodeOnWhatIf || canAppendToActiveSim
      ? t("whatif.canvasChipCtaStep")
      : hasPivotBranches
        ? t("whatif.canvasChipCtaSwitch")
        : t("whatif.canvasChipCtaCreate");
  ctx.font = `600 8.8px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const ctaW = ctx.measureText(ctaText).width;
  ctx.fillStyle = isChipHovered ? "#FFFFFF" : wiToken.textHex;
  ctx.fillText(ctaText, chipX + chipW - ctaW - 7, chipY + 12.8);

  const labelText = isNodeOnWhatIf
    ? formatWhatIfFriendlyName(nodeBranchId)
    : canAppendToActiveSim && activeSimBranch
      ? formatWhatIfFriendlyName(activeSimBranch)
      : hasPivotBranches
        ? `${primaryBranch.branch_id} · ${primaryBranch.hypothesis}`
        : wb.currentLang === "zh"
          ? `从 #${cleanId} 新建平行推演`
          : `New What-If from #${cleanId}`;
  const labelStartX = chipX + 19 + tagW;
  const maxLabelW = Math.max(30, chipX + chipW - ctaW - 13 - labelStartX);
  ctx.font = `500 10.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#F1F5F9";
  const fittedLabel = truncateTextToWidth(ctx, labelText, maxLabelW);
  ctx.fillText(fittedLabel, labelStartX, chipY + 13);
  ctx.restore();
}

export function computePluginChipsBlockHeight(chipCount: number): number {
  return chipCount > 0 ? chipCount * 22 + 2 : 0;
}

export function drawExpandedCardPluginChips(
  ctx: CanvasRenderingContext2D,
  node: NodeSpatialLayout,
  cardLocalX: number,
  startLocalY: number,
  cardLocalW: number,
  worldAnchorCenterX: number,
  worldAnchorTopY: number,
  localScale: number,
  smoothExpand: number,
  isSelectable: boolean,
  targetHitBoxes: WorldPluginChipHitBox[],
): number {
  if (!wb.pluginHost) return 0;
  const chips = wb.pluginHost.evaluateCardActionChips(node);
  if (chips.length === 0) return 0;

  const chipX = cardLocalX + 10;
  const chipW = cardLocalW - 20;
  const chipH = 19;
  const chipStepY = 22;
  const cleanId = node.node_id.replace(/^#/, "");

  chips.forEach((c, idx) => {
    const chipY = startLocalY + idx * chipStepY;
    const chipKey = `plugin-chip::${cleanId}::${c.key}`;
    const isChipHovered = isSelectable && wb.hoveredPluginChipKey === chipKey;

    if (isSelectable && smoothExpand > 0.45) {
      targetHitBoxes.push({
        key: chipKey,
        chip_id: c.key,
        node_id: cleanId,
        wx: worldAnchorCenterX + chipX * localScale,
        wy: worldAnchorTopY + chipY * localScale,
        ww: chipW * localScale,
        wh: chipH * localScale,
        onActivate: () => c.onClick(node),
      });
    }

    ctx.save();
    const bgRgba = isChipHovered
      ? hexToRgba(c.accentHex, 0.32)
      : hexToRgba(c.accentHex, 0.12);
    const borderRgba = isChipHovered
      ? c.accentHex
      : hexToRgba(c.accentHex, 0.36);

    ctx.fillStyle = bgRgba;
    ctx.strokeStyle = borderRgba;
    ctx.lineWidth = isChipHovered ? 1.15 : 0.9;
    drawRoundedRect(ctx, chipX, chipY, chipW, chipH, 4.5);
    ctx.fill();
    ctx.stroke();

    // Circular status dot
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : c.accentHex;
    ctx.beginPath();
    ctx.arc(chipX + 7.5, chipY + chipH * 0.5, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // Tag / Badge
    const tagText = c.tag ?? "ACTION";
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : c.accentHex;
    ctx.fillText(tagText, chipX + 14, chipY + 12.8);
    const tagW = ctx.measureText(tagText).width;

    // Right CTA
    const ctaText = c.ctaText ?? "↗";
    ctx.font = `600 8.8px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const ctaW = ctx.measureText(ctaText).width;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : c.accentHex;
    ctx.fillText(ctaText, chipX + chipW - ctaW - 7, chipY + 12.8);

    // Label
    const labelStartX = chipX + 19 + tagW;
    const maxLabelW = Math.max(30, chipX + chipW - ctaW - 13 - labelStartX);
    ctx.font = `500 10.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    ctx.fillStyle = isChipHovered ? "#FFFFFF" : "#F1F5F9";
    const fittedLabel = truncateTextToWidth(ctx, c.label, maxLabelW);
    ctx.fillText(fittedLabel, labelStartX, chipY + 13);
    ctx.restore();
  });

  return chips.length * chipStepY;
}

/**
 * Computes a zoom-compensated local world-space scale factor for an expanding node detail card:
 * - At rest (`smoothExpand = 0`): returns `1.0` (standard world-space scale).
 * - When expanded (`smoothExpand -> 1.0`): compensates `1 / zoom` so the card's effective
 *   on-screen scale (`zoom * localScale`) always lands in the high-legibility range `[1.08 .. 1.24]`,
 *   whether the canvas is zoomed out to 10% overview or zoomed in to 200%.
 */
export function computeAdaptiveDetailCardScale(currentZoom: number, smoothExpand: number): number {
  if (smoothExpand <= 0.001) return 1.0;
  const safeZoom = Math.max(0.1, currentZoom);
  const targetScreenScale = Math.max(1.08, Math.min(1.24, 1.14 * Math.pow(safeZoom, 0.08)));
  const fullDetailWorldScale = targetScreenScale / safeZoom;
  return 1.0 + (fullDetailWorldScale - 1.0) * smoothExpand;
}

/**
 * Keeps an expanded node detail card inside the visible canvas viewport when the node is near the
 * screen edge, while bounding the maximum nudge offset so a selected node's card never detaches or
 * stretches across the world when the user pans the scene far away.
 */
export function clampExpandedCardBoxInWorld(
  anchorCenterX: number,
  anchorTopY: number,
  worldCardW: number,
  worldCardH: number,
  smoothExpand: number,
  viewportW = 1280,
  viewportH = 800,
  overridePanX = wb.panX,
  overridePanY = wb.panY,
  overrideZoom = wb.zoom,
): { centerX: number; topY: number } {
  if (smoothExpand <= 0.01) {
    return { centerX: anchorCenterX, topY: anchorTopY };
  }
  const safeZoom = Math.max(0.1, overrideZoom);
  // `<canvas>` sits inside `.obsidian-graph-pane`, which already excludes `.obsidian-editor-pane` width.
  const minScreenX = 14;
  const maxScreenX = Math.max(minScreenX + 260, viewportW - 14);
  const minScreenY = 14;
  const maxScreenY = Math.max(minScreenY + 160, viewportH - 44);

  const minWorldX = (minScreenX - overridePanX) / safeZoom;
  const maxWorldX = (maxScreenX - overridePanX) / safeZoom;
  const minWorldY = (minScreenY - overridePanY) / safeZoom;
  const maxWorldY = (maxScreenY - overridePanY) / safeZoom;

  const halfW = worldCardW * 0.5;
  const clampedCenterX =
    maxWorldX - minWorldX > worldCardW
      ? Math.max(minWorldX + halfW, Math.min(maxWorldX - halfW, anchorCenterX))
      : (minWorldX + maxWorldX) * 0.5;
  const clampedTopY =
    maxWorldY - minWorldY > worldCardH
      ? Math.max(minWorldY, Math.min(maxWorldY - worldCardH, anchorTopY))
      : minWorldY;

  // Bound the maximum world-space shift so panning the scene far away never pulls a card away from its node
  const maxShiftX = worldCardW * 0.52;
  const maxShiftY = worldCardH * 0.52;
  const dx = Math.max(-maxShiftX, Math.min(maxShiftX, clampedCenterX - anchorCenterX));
  const dy = Math.max(-maxShiftY, Math.min(maxShiftY, clampedTopY - anchorTopY));

  return {
    centerX: anchorCenterX + dx * smoothExpand,
    topY: anchorTopY + dy * smoothExpand,
  };
}
