// 2D node cards: compact rest cards that expand into the shared peek / inspect detail card.
import { resolveChineseNodeTypeLabel } from "../../../codemirrorKeystavePlugin.ts";
import { resolveWhatIfBranchesByPivot } from "../../../diffAndWhatIf.ts";
import type { CanvasNodeDecoratorResult } from "../../../plugins/pluginContracts.ts";
import type { WhatIfBranchDetail } from "../../../types.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import { resolveNodeLinkedSources } from "../../editor/citationModel.ts";
import type {
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldNodeHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "../detailCard/detailCardLayout.ts";
import { drawNodeDetailCardContent, resolveNodeDetailCard } from "../detailCard/detailCardRenderer.ts";
import { drawRoundedRect, truncateTextToWidth, wrapCjkTextCached } from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { computeNodeCanvasLayerRank } from "../nodeRenderModel.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { lerpHexColor } from "../theme/themeColor.ts";
import type { CanvasThemeTokens } from "../theme/themeTypes.ts";
import type { WorkflowScene2D } from "./scene2d.ts";
import type { WorkflowTerritoryPass2D } from "./territories2d.ts";

/** Draws node cards in layer order and publishes node / chip / swimlane hit boxes. */
export function drawWorkflowNodeCards2D(
  snap: RuntimeSnapshot,
  ctx: CanvasRenderingContext2D,
  frame: FrameTheme,
  viewportW: number,
  viewportH: number,
  scene: WorkflowScene2D,
  territoryPass: WorkflowTerritoryPass2D,
) {
  const {
    CARD_H,
    CARD_W,
    hasSelection,
    isNodeSelected,
    nodeWorkflowCoords,
    selectedCleanId,
  } = scene;
  const {
    nextPluginChipHitBoxes,
    nextSwimlaneHeaderHitBoxes,
    nextWhatIfChipHitBoxes,
  } = territoryPass;
  const groundHex = frame.blend("canvas.ground");
  const cardHex = frame.blend("surface.card");
  const cardRaisedHex = frame.blend("surface.cardRaised");
  // The `card` module: corner radius, body opacity, resting border and category band strength
  const card = frame.cardStyle;
  const cardFill = (hex: string) => (card.bodyAlpha >= 0.999 ? hex : hexToRgba(hex, card.bodyAlpha));
  const headerFill =
    card.headerBand <= 0.001 ? "rgba(0, 0, 0, 0)" : cardFill(lerpHexColor(cardHex, cardRaisedHex, card.headerBand));
  // 3. Render 2D Workflow Node Cards with Smooth Full-Info Expansion & Top-Layer Focus Ordering
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const nextCardRelationHitBoxes: WorldCardRelationHitBox[] = [];
  const nextCardTooltipHitBoxes: WorldCardTooltipHitBox[] = [];
  const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
    snap.overview.branches ?? [],
    snap.overview.what_if_details,
    snap.scene.nodes,
  ).byPivotNodeId;
  const resolveNodeDecorators = wb.pluginHost?.createNodeDecoratorResolver() ?? (() => []);
  const orderedWorkflowEntries = Array.from(nodeWorkflowCoords.entries())
    .filter(
      ([key, item]) =>
        !(
          item.node.branch_id === "main" &&
          key === item.node.node_id.replace(/^#/, "") &&
          nodeWorkflowCoords.has(`${key}::main`)
        ),
    )
    .sort((a, b) => {
      const aClean = a[1].node.node_id.replace(/^#/, "");
      const bClean = b[1].node.node_id.replace(/^#/, "");
      const rankA = computeNodeCanvasLayerRank({
        isSelectable: a[1].isSelectable,
        isOtherDoc: a[1].isOtherDoc,
        isSelected: !a[1].isOtherDoc && isNodeSelected(aClean),
        isFocused: !a[1].isOtherDoc && aClean === selectedCleanId,
        isHovered: !a[1].isOtherDoc && aClean === wb.hoveredNodeId,
        isHighlightedEntity: Boolean(
          !a[1].isOtherDoc &&
            wb.SNAP?.highlighted_entity &&
            a[1].node.content.includes(wb.SNAP.highlighted_entity),
        ),
        inSpotlight: a[1].inSpotlight,
        expandMix: a[1].expandMix,
        spotMix: a[1].spotMix,
      });
      const rankB = computeNodeCanvasLayerRank({
        isSelectable: b[1].isSelectable,
        isOtherDoc: b[1].isOtherDoc,
        isSelected: !b[1].isOtherDoc && isNodeSelected(bClean),
        isFocused: !b[1].isOtherDoc && bClean === selectedCleanId,
        isHovered: !b[1].isOtherDoc && bClean === wb.hoveredNodeId,
        isHighlightedEntity: Boolean(
          !b[1].isOtherDoc &&
            wb.SNAP?.highlighted_entity &&
            b[1].node.content.includes(wb.SNAP.highlighted_entity),
        ),
        inSpotlight: b[1].inSpotlight,
        expandMix: b[1].expandMix,
        spotMix: b[1].spotMix,
      });
      return rankA - rankB;
    });

  for (const [, item] of orderedWorkflowEntries) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const nodeBranchToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isOtherDoc;
    const isSelected = !isOtherDoc && isNodeSelected(cleanId);
    const isHovered = !isOtherDoc && wb.hoveredNodeId === cleanId;
    const isEmphasized = isSelected || isHovered || item.emphMix > 0.35;
    const accent = isOtherDoc ? "#52525B" : item.smoothAccent;

    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
    const localScale = computeAdaptiveDetailCardScale(wb.zoom, smoothExpand);
    const smoothInspect = item.inspectMix * item.inspectMix * (3 - 2 * item.inspectMix);
    const detailCard =
      smoothExpand > 0.01
        ? resolveNodeDetailCard(ctx, item.node, item.effectiveStatus, pivotBranches)
        : null;
    const expandedW = DETAIL_CARD_WIDTH;
    const expandedH = detailCard
      ? interpolateDetailCardHeight(detailCard.layout, smoothInspect)
      : item.restCardH;
    const drawW = item.restCardW + (expandedW - item.restCardW) * smoothExpand;
    const drawH = item.restCardH + (expandedH - item.restCardH) * smoothExpand;

    const baseCenterX = item.wx + CARD_W * 0.5;
    const baseTopY = item.wy + (CARD_H - item.restCardH) * 0.5 * (1 - smoothExpand);
    const worldCardW = drawW * localScale;
    const worldCardH = drawH * localScale;
    const clampedBox = clampExpandedCardBoxInWorld(
      baseCenterX,
      baseTopY - (worldCardH - item.restCardH) * 0.35 * smoothExpand,
      worldCardW,
      worldCardH,
      smoothExpand,
      viewportW,
      viewportH,
    );
    const worldBoxX = clampedBox.centerX - worldCardW * 0.5;
    const worldBoxY = clampedBox.topY;

    const hitMinX = Math.min(item.wx, worldBoxX);
    const hitMinY = Math.min(item.wy, worldBoxY);
    const hitMaxX = Math.max(item.wx + CARD_W, worldBoxX + worldCardW);
    const hitMaxY = Math.max(item.wy + CARD_H, worldBoxY + worldCardH);

    if (item.temporalPresence > 0.45) {
      nextHitBoxes.push({
        node_id: cleanId,
        branch_id: item.node.branch_id,
        case_id: item.node.case_id,
        line_number: item.node.line_number,
        nodeWx: item.nodeWx,
        nodeWy: item.nodeWy,
        wx: hitMinX,
        wy: hitMinY,
        ww: hitMaxX - hitMinX,
        wh: hitMaxY - hitMinY,
        isActiveDoc: item.isActiveDoc,
        isSelectable: item.isSelectable,
      });
    }

    ctx.save();
    // Smooth spotlight, counterfactual branch focus & temporal presence alpha transition
    // Selected/focused nodes always render at 100% full opacity on the top z-layer
    ctx.globalAlpha =
      (isOtherDoc
        ? 0.28
        : isSelected
          ? 1.0
          : Math.max(
              (hasSelection && snap?.highlighted_entity ? 0.12 : 0.18) + item.spotMix * 0.82,
              smoothExpand,
            )) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;

    // Left Input Port Handle (○) & Right Output Port Handle (●) anchored to workflow spline ports
    const portR = 4.2 + item.nodeWeight * 1.5;
    ctx.fillStyle = groundHex;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6 + item.nodeWeight * 0.5;
    ctx.beginPath();
    ctx.arc(item.inPortX, item.inPortY, portR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(item.outPortX, item.outPortY, portR, 0, Math.PI * 2);
    ctx.fill();

    // Apply zoom-matched local scale so expanded detail card is always clear and legible at any zoom level
    ctx.save();
    ctx.translate(clampedBox.centerX, clampedBox.topY);
    ctx.scale(localScale, localScale);
    const drawX = -drawW * 0.5;
    const drawY = 0;

    // Subtle elevation drop shadow when a single node is hovered or selected
    if (!isOtherDoc && (item.hoverLift > 0.4 || smoothExpand > 0.05 || item.nodeWeight > 0.55)) {
      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.76, item.hoverLift * 0.08 + smoothExpand * 0.34 + item.nodeWeight * 0.16).toFixed(3)})`;
      drawRoundedRect(ctx, drawX + 2, drawY + 5, drawW, drawH, card.radius);
      ctx.fill();
      ctx.restore();
    }

    // Workflow Card Body (Mainline solid dark vs Counterfactual tinted surface + dashed sandbox border)
    ctx.fillStyle = isOtherDoc
      ? "#0E0E13"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.cardSurfaceTint
        : isEmphasized
          ? cardFill(cardRaisedHex)
          : cardFill(cardHex);
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, card.radius);
    ctx.fill();

    if (nodeBranchToken.isWhatIf && !isOtherDoc) {
      // Subtle solid base rim + high-contrast dashed sandbox perimeter
      ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.save();
      ctx.setLineDash(nodeBranchToken.dashPattern2d);
      ctx.strokeStyle = hexToRgba(nodeBranchToken.accentHex, 0.68 + item.emphMix * 0.32);
      ctx.lineWidth = 1.35 + item.emphMix * 0.85;
      drawRoundedRect(ctx, drawX, drawY, drawW, drawH, card.radius);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.strokeStyle = isOtherDoc
        ? "rgba(255, 255, 255, 0.06)"
        : item.emphMix > 0.15
          ? accent
          : item.nodeWeight > 0.55
            ? hexToRgba(accent, 0.28 + item.nodeWeight * 0.28)
            : `rgba(255, 255, 255, ${(card.borderAlpha + item.nodeWeight * 0.14).toFixed(3)})`;
      ctx.lineWidth = 1 + item.nodeWeight * 0.42 + item.emphMix * 0.9;
      ctx.stroke();
    }

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, card.radius);
    ctx.clip();

    // The compact rest card fades out as the card expands; the shared detail card fades in over it.
    const nodeDecorators = resolveNodeDecorators(item.node);
    const restAlpha = Math.max(0, 1 - smoothExpand * 2.4);
    if (restAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha *= restAlpha;
      drawRestCardContent2D(ctx, snap, item, {
        cleanId,
        accent,
        headerHex: headerFill,
        cornerRadius: card.radius,
        ink: frame.theme.tokens,
        isOtherDoc,
        pivotBranches,
        decorators: nodeDecorators,
        localScale,
        originX: clampedBox.centerX,
        originY: clampedBox.topY,
        previewW: CARD_W - 22,
        allowBadgeHits: item.isSelectable && smoothExpand <= 0.45,
        whatIfHits: nextWhatIfChipHitBoxes,
      });
      ctx.restore();
    }
    if (detailCard) {
      drawNodeDetailCardContent(ctx, detailCard, {
        left: drawX,
        top: drawY,
        alpha: Math.min(1, Math.max(0, (smoothExpand - 0.3) / 0.6)),
        inspectMix: smoothInspect,
        accent,
        hits: {
          isInteractive: item.isSelectable && smoothExpand > 0.45,
          originX: clampedBox.centerX,
          originY: clampedBox.topY,
          scale: localScale,
          sources: nextSourceChipHitBoxes,
          whatIf: nextWhatIfChipHitBoxes,
          plugins: nextPluginChipHitBoxes,
          relations: nextCardRelationHitBoxes,
          tooltips: nextCardTooltipHitBoxes,
        },
      });
    }

    for (const dec of nodeDecorators) {
      if (dec.ringPulse || dec.ring) {
        ctx.save();
        ctx.strokeStyle = dec.ring?.colorHex ?? dec.colorHex ?? accent;
        ctx.lineWidth = dec.ring?.width ?? 1.5;
        if (dec.ring?.dashed ?? dec.ringPulse) ctx.setLineDash([4, 3]);
        drawRoundedRect(ctx, drawX - 3, drawY - 3, drawW + 6, drawH + 6, 9.5);
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
    ctx.restore();
    ctx.restore();
  }
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedCardRelationHitBoxes = nextCardRelationHitBoxes;
  wb.renderedCardTooltipHitBoxes = nextCardTooltipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;
}

type WorkflowCardItem2D =
  WorkflowScene2D["nodeWorkflowCoords"] extends Map<string, infer V> ? V : never;

/**
 * Compact rest card content (category band, `#id · type · MM-DD`, 2-line preview, status footer),
 * drawn in the rest-size box at local `(-restCardW / 2, 0)`. Rest-only what-if pills stay clickable.
 */
function drawRestCardContent2D(
  ctx: CanvasRenderingContext2D,
  snap: RuntimeSnapshot,
  item: WorkflowCardItem2D,
  opts: {
    cleanId: string;
    accent: string;
    /** Category band fill of a mainline card (`surface.cardRaised`, by the `card` module's band strength). */
    headerHex: string;
    /** The card's corner radius (`card` module). */
    cornerRadius: number;
    /** The theme's `ink.*` text colors. */
    ink: Pick<CanvasThemeTokens, "ink.primary" | "ink.body" | "ink.muted">;
    isOtherDoc: boolean;
    pivotBranches: WhatIfBranchDetail[];
    decorators: CanvasNodeDecoratorResult[];
    previewW: number;
    localScale: number;
    originX: number;
    originY: number;
    allowBadgeHits: boolean;
    whatIfHits: WorldWhatIfChipHitBox[];
  },
) {
  const { cleanId, accent, isOtherDoc, pivotBranches, localScale, originX, originY } = opts;
  const nodeBranchToken = getWhatIfBranchVisualToken(item.node.branch_id);
  const w = item.restCardW;
  const h = item.restCardH;
  const x = -w * 0.5;
  const y = 0;

  // Top Workflow Node Category Band
  const hdrH = 22;
  ctx.fillStyle = isOtherDoc
    ? "#13131A"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.cardHeaderTint
      : opts.headerHex;
  drawRoundedRect(ctx, x + 1, y + 1, w - 2, hdrH, Math.max(0, opts.cornerRadius - 1));
  ctx.fill();

  // Category Color Dot + #ID + Type + Date
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(x + 11.5, y + hdrH * 0.5 + 0.5, 3.3 + item.nodeWeight * 1.1, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isOtherDoc ? "#71717A" : opts.ink["ink.primary"];
  ctx.font = `600 10.8px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(`#${cleanId}`, x + 20, y + 16);

  const idTextW = ctx.measureText(`#${cleanId}`).width;
  ctx.fillStyle = isOtherDoc
    ? "#52525B"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.textHex
      : opts.ink["ink.body"];
  ctx.font = `500 9.8px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
  const activeProjMode2d =
    snap.projects.find((p) => p.project_id === wb.SNAP?.active_project_id)?.mode ?? "decision_os";
  const resolvedType2d =
    wb.currentLang === "zh"
      ? resolveChineseNodeTypeLabel(item.node.node_type, activeProjMode2d)
      : item.node.node_type.toUpperCase();
  ctx.fillText(resolvedType2d, x + 26 + idTextW, y + 16);

  const dateLabel = item.node.event_time ? item.node.event_time.slice(5) : "";
  if (dateLabel) {
    ctx.fillStyle = opts.ink["ink.muted"];
    const dw = ctx.measureText(dateLabel).width;
    ctx.fillText(dateLabel, x + w - dw - 9, y + 16);
  }

  // Body Text: 2-line preview
  ctx.fillStyle =
    isOtherDoc || item.effectiveStatus === "falsified" ? "#71717A" : opts.ink["ink.primary"];
  ctx.font = `450 11.5px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  wrapCjkTextCached(ctx, item.node.content, opts.previewW, 2).forEach((ln, idx) => {
    const ly = y + 39 + idx * 14.8;
    if (ly < y + h - 19) {
      ctx.fillText(ln, x + 12, ly);
    }
  });

  for (const dec of opts.decorators) {
    const badgeText = dec.badgeText ?? dec.badge?.text;
    if (!badgeText) continue;
    const badgeAccent = dec.colorHex ?? dec.badge?.accentHex ?? accent;
    ctx.save();
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    const bW = ctx.measureText(badgeText).width + 12;
    const bX = x + w - bW - 44;
    const bY = y + 3.5;
    ctx.fillStyle = hexToRgba(badgeAccent, 0.24);
    ctx.strokeStyle = badgeAccent;
    ctx.lineWidth = 0.85;
    drawRoundedRect(ctx, bX, bY, bW, 15, 3.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = dec.colorHex ?? dec.badge?.accentHex ?? "#FAF9F5";
    ctx.fillText(badgeText, bX + 6, bY + 11);
    ctx.restore();
  }

  // Footer Status, @source Provenance Indicator, What-If Pill & Line Number
  ctx.fillStyle = accent;
  ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(item.effectiveStatus.toUpperCase(), x + 12, y + h - 6.5);

  let footerRightTagX = x + w - 36;
  const srcCount = resolveNodeLinkedSources(item.node).length;
  if (srcCount > 0) {
    const srcTag = srcCount > 1 ? `SRC×${srcCount}` : "SRC";
    footerRightTagX -= 38;
    ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : "rgba(129, 140, 248, 0.18)";
    drawRoundedRect(ctx, footerRightTagX, y + h - 17, 36, 13.5, 3);
    ctx.fill();
    ctx.fillStyle = isOtherDoc ? "#71717A" : "#A5B4FC";
    ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(srcTag, footerRightTagX + 5, y + h - 7);
  }

  // Permanent Branch Identity Pill on Counterfactual Nodes (`⑂ <shortLabel>`) OR Pivot Count Badge (`⑂ N`) on Mainline Pivot Nodes
  if (nodeBranchToken.isWhatIf) {
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    const wiLabel = nodeBranchToken.badgeText;
    const pillW = Math.min(92, Math.max(38, ctx.measureText(wiLabel).width + 17));
    footerRightTagX -= pillW + 4;
    ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : nodeBranchToken.badgeBg;
    ctx.strokeStyle = isOtherDoc ? "rgba(113, 113, 122, 0.25)" : nodeBranchToken.badgeBorder;
    ctx.lineWidth = 0.85;
    drawRoundedRect(ctx, footerRightTagX, y + h - 17, pillW, 13.5, 3.5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isOtherDoc ? "#71717A" : nodeBranchToken.accentHex;
    ctx.beginPath();
    ctx.arc(footerRightTagX + 6, y + h - 10.2, 2.0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isOtherDoc ? "#71717A" : nodeBranchToken.textHex;
    ctx.fillText(truncateTextToWidth(ctx, wiLabel, pillW - 12), footerRightTagX + 10.5, y + h - 7);
    if (opts.allowBadgeHits) {
      opts.whatIfHits.push({
        key: `whatif-node-badge-2d::${cleanId}::${item.node.branch_id}`,
        node_id: cleanId,
        branch_id: item.node.branch_id,
        action: "switch-branch",
        wx: originX + footerRightTagX * localScale,
        wy: originY + (y + h - 17) * localScale,
        ww: pillW * localScale,
        wh: 13.5 * localScale,
      });
    }
  } else if (pivotBranches.length > 0) {
    const primaryPivotToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
    const wiTag = `⑂ ${pivotBranches.length}`;
    footerRightTagX -= 32;
    ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : primaryPivotToken.badgeBg;
    ctx.strokeStyle = isOtherDoc ? "rgba(113, 113, 122, 0.25)" : primaryPivotToken.badgeBorder;
    ctx.lineWidth = 0.85;
    drawRoundedRect(ctx, footerRightTagX, y + h - 17, 29, 13.5, 3.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isOtherDoc ? "#71717A" : primaryPivotToken.textHex;
    ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(wiTag, footerRightTagX + 5, y + h - 7);
    if (opts.allowBadgeHits) {
      opts.whatIfHits.push({
        key: `whatif-badge-2d::${cleanId}`,
        node_id: cleanId,
        branch_id: pivotBranches[0].branch_id,
        action: "switch-branch",
        wx: originX + footerRightTagX * localScale,
        wy: originY + (y + h - 17) * localScale,
        ww: 29 * localScale,
        wh: 13.5 * localScale,
      });
    }
  }

  ctx.fillStyle = opts.ink["ink.muted"];
  ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(`L${item.node.line_number}`, x + w - 30, y + h - 6.5);
}
