// 2D node cards: compact rest cards that expand into the shared peek / inspect detail card.
import type { CanvasNodeDecoratorResult } from "../../../plugins/pluginContracts.ts";
import type { WhatIfBranchDetail } from "../../../types.ts";
import { formatNodeStatusHumanLabel } from "../../core/dom.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type {
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldNodeHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "../detailCard/detailCardLayout.ts";
import { drawNodeDetailCardContent, resolveNodeDetailCard } from "../detailCard/detailCardRenderer.ts";
import { orderItemsByCanvasLayerRank } from "../drawOrder.ts";
import { drawRoundedRect, truncateTextToWidth, wrapCjkTextCached } from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { enqueueRestNodeCardGl2D, sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { type LodDetailAlphas, resolve2DCardLodTier, stepLodDetailAlphas } from "../lod.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { lerpHexColor } from "../theme/themeColor.ts";
import type { CanvasThemeTokens } from "../theme/themeTypes.ts";
import {
  computeVisibleWorldRect2D,
  isRectOverlapping,
  shouldKeepNodeUnculled,
} from "../viewCulling.ts";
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
  activelyDraggedNodeId: string | null = null,
) {
  const {
    CARD_H,
    CARD_W,
    hasSelection,
    isNodeSelected,
    primaryWorkflowEntries,
    selectedCleanId,
    whatIfByPivotMap,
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
  const viewRect2d = computeVisibleWorldRect2D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  const baseCardLodAlphas = stepLodDetailAlphas(
    "card-2d::base",
    resolve2DCardLodTier(wb.zoom, CARD_W, false),
    wb.lastFrameDt,
  );
  // 3. Render 2D Workflow Node Cards with Smooth Full-Info Expansion & Top-Layer Focus Ordering
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const nextCardRelationHitBoxes: WorldCardRelationHitBox[] = [];
  const nextCardTooltipHitBoxes: WorldCardTooltipHitBox[] = [];
  const resolveNodeDecorators = wb.pluginHost?.createNodeDecoratorResolver() ?? (() => []);
  const visibleWorkflowEntries: typeof primaryWorkflowEntries = [];
  for (let i = 0; i < primaryWorkflowEntries.length; i++) {
    const pair = primaryWorkflowEntries[i];
    const item = pair[1];
    const cleanId = item.cleanId;
    const isOtherDoc = item.isOtherDoc;
    const forceKeep = shouldKeepNodeUnculled({
      isSelected: !isOtherDoc && isNodeSelected(cleanId),
      isHovered: !isOtherDoc && wb.hoveredNodeId === cleanId,
      isFocused: !isOtherDoc && cleanId === selectedCleanId,
      expandMix: item.expandMix,
      isActivelyDragged: activelyDraggedNodeId === cleanId,
    });
    if (
      forceKeep ||
      isRectOverlapping(item.wx, item.wy, item.wx + CARD_W, item.wy + CARD_H, viewRect2d)
    ) {
      visibleWorkflowEntries.push(pair);
    }
  }
  const orderedWorkflowEntries = orderItemsByCanvasLayerRank(
    visibleWorkflowEntries,
    ([, entry]) => {
      const cleanId = entry.cleanId;
      return {
        isSelectable: entry.isSelectable,
        isOtherDoc: entry.isOtherDoc,
        isSelected: !entry.isOtherDoc && isNodeSelected(cleanId),
        isFocused: !entry.isOtherDoc && cleanId === selectedCleanId,
        isHovered: !entry.isOtherDoc && cleanId === wb.hoveredNodeId,
        isHighlightedEntity: !entry.isOtherDoc && entry.meta.inHighlightedEntity,
        inSpotlight: entry.inSpotlight,
        expandMix: entry.expandMix,
        spotMix: entry.spotMix,
      };
    },
  );

  const glRuntime = getActiveCanvasGlRuntime();
  const gl = glRuntime?.getGlContext() ?? null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const flushGlCardBatch = () => {
    if (!gl) return;
    const flushParams = {
      viewportW,
      viewportH,
      dpr,
      panX: wb.panX,
      panY: wb.panY,
      zoom: wb.zoom,
    };
    sharedCanvasCardPass2D.flush(gl, flushParams);
    sharedCanvasGlyphPass.flush(gl, flushParams);
  };
  let flushedBackgroundRestCards = false;
  let visibleNodeCount = 0;
  for (const [, item] of orderedWorkflowEntries) {
    if (item.temporalPresence < 0.012) {
      continue;
    }
    const cleanId = item.cleanId;
    const isOtherDoc = item.isOtherDoc;
    const isSelected = !isOtherDoc && isNodeSelected(cleanId);
    const isHovered = !isOtherDoc && wb.hoveredNodeId === cleanId;
    const isFocused = !isOtherDoc && cleanId === selectedCleanId;
    const isEmphasized = isSelected || isHovered || item.emphMix > 0.35;
    const forceKeep = shouldKeepNodeUnculled({
      isSelected,
      isHovered,
      isFocused,
      expandMix: item.expandMix,
      isActivelyDragged: activelyDraggedNodeId === cleanId,
    });

    const nodeBranchToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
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

    if (!forceKeep && !isRectOverlapping(hitMinX, hitMinY, hitMaxX, hitMaxY, viewRect2d)) {
      continue;
    }
    visibleNodeCount++;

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

    const isOutsideTerritorySpotlight =
      scene.territorySpotlightId !== null && item.node.case_id !== scene.territorySpotlightId;
    const isHighlightedOrExpanding =
      isEmphasized || smoothExpand > 0.01 || (!isOtherDoc && item.meta.inHighlightedEntity);
    const cardLodAlphas: LodDetailAlphas = isHighlightedOrExpanding
      ? { tier: "full", reducedAlpha: 1, fullAlpha: 1 }
      : baseCardLodAlphas;
    const baseAlpha =
      (isOtherDoc
        ? 0.28
        : isSelected && !isOutsideTerritorySpotlight
          ? 1.0
          : Math.max(
              (hasSelection && snap?.highlighted_entity ? 0.12 : 0.18) + item.spotMix * 0.82,
              smoothExpand,
            )) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;
    const nodeDecorators =
      cardLodAlphas.fullAlpha > 0.01 ? resolveNodeDecorators(item.node) : [];

    // In WebGL2 mode, rest cards (`smoothExpand <= 0.01`) render via instanced SDF + glyph passes;
    // expanding detail cards (`smoothExpand > 0.01`) draw on `#ks-canvas-overlay`.
    if (gl && smoothExpand <= 0.01) {
      const isForegroundCard =
        isSelected || isHovered || isFocused || activelyDraggedNodeId === cleanId || item.inSpotlight;
      if (isForegroundCard && !flushedBackgroundRestCards) {
        flushGlCardBatch();
        flushedBackgroundRestCards = true;
      }
      enqueueRestNodeCardGl2D(
        gl,
        ctx,
        {
          cleanId,
          node: item.node,
          effectiveStatus: item.effectiveStatus,
          meta: item.meta,
          inPortX: item.inPortX,
          inPortY: item.inPortY,
          outPortX: item.outPortX,
          outPortY: item.outPortY,
          nodeWeight: item.nodeWeight,
          hoverLift: item.hoverLift,
          emphMix: item.emphMix,
          restCardW: item.restCardW,
          restCardH: item.restCardH,
          worldBoxX,
          worldBoxY,
          baseAlpha,
          isOtherDoc,
          isEmphasized,
          accent,
          groundHex,
          cardFillHex: isEmphasized ? cardFill(cardRaisedHex) : cardFill(cardHex),
          headerFillHex: headerFill,
          cornerRadius: card.radius,
          borderAlpha: card.borderAlpha,
          ink: frame.theme.tokens,
          pivotBranches,
          decorators: nodeDecorators,
          previewW: CARD_W - 22,
          allowBadgeHits: item.isSelectable && cardLodAlphas.fullAlpha > 0.5,
          whatIfHits: nextWhatIfChipHitBoxes,
          lodAlphas: cardLodAlphas,
        },
        dpr,
      );
      continue;
    }

    ctx.save();
    // Smooth spotlight, counterfactual branch focus & temporal presence alpha transition
    // Selected/focused nodes always render at 100% full opacity on the top z-layer
    ctx.globalAlpha = baseAlpha;

    // Left Input Port Handle (○) & Right Output Port Handle (●) anchored to workflow spline ports (full LOD tier)
    if (cardLodAlphas.fullAlpha > 0.01) {
      const portR = 4.2 + item.nodeWeight * 1.5;
      ctx.save();
      ctx.globalAlpha *= cardLodAlphas.fullAlpha;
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
      ctx.restore();
    }

    // Apply zoom-matched local scale so expanded detail card is always clear and legible at any zoom level
    ctx.save();
    ctx.translate(clampedBox.centerX, clampedBox.topY);
    ctx.scale(localScale, localScale);
    const drawX = -drawW * 0.5;
    const drawY = 0;

    // Subtle elevation drop shadow when a single node is hovered or selected (skipped in reduced/minimal LOD)
    if (
      cardLodAlphas.fullAlpha > 0.01 &&
      !isOtherDoc &&
      (item.hoverLift > 0.4 || smoothExpand > 0.05 || item.nodeWeight > 0.55)
    ) {
      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.76, (item.hoverLift * 0.08 + smoothExpand * 0.34 + item.nodeWeight * 0.16) * cardLodAlphas.fullAlpha).toFixed(3)})`;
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
        : cardLodAlphas.reducedAlpha <= 0.01
          ? hexToRgba(accent, 0.55 + item.nodeWeight * 0.25)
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
        allowBadgeHits: item.isSelectable && smoothExpand <= 0.45 && cardLodAlphas.fullAlpha > 0.5,
        whatIfHits: nextWhatIfChipHitBoxes,
        lodAlphas: cardLodAlphas,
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
  flushGlCardBatch();
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedCardRelationHitBoxes = nextCardRelationHitBoxes;
  wb.renderedCardTooltipHitBoxes = nextCardTooltipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;
  return { visibleNodeCount };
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
    lodAlphas: LodDetailAlphas;
  },
) {
  const { cleanId, accent, isOtherDoc, pivotBranches, localScale, originX, originY, lodAlphas } =
    opts;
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

  // Category Color Dot (always drawn in minimal, reduced, and full tiers)
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(x + 11.5, y + hdrH * 0.5 + 0.5, 3.3 + item.nodeWeight * 1.1, 0, Math.PI * 2);
  ctx.fill();

  if (lodAlphas.reducedAlpha <= 0.01) {
    return;
  }

  ctx.save();
  ctx.globalAlpha *= lodAlphas.reducedAlpha;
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
  const resolvedType2d =
    wb.currentLang === "zh" ? item.meta.resolvedTypeZh : item.meta.resolvedTypeEn;
  ctx.fillText(resolvedType2d, x + 26 + idTextW, y + 16);

  const dateLabel = item.meta.dateLabel;
  if (dateLabel && lodAlphas.fullAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha *= lodAlphas.fullAlpha;
    ctx.fillStyle = opts.ink["ink.muted"];
    const dw = ctx.measureText(dateLabel).width;
    ctx.fillText(dateLabel, x + w - dw - 9, y + 16);
    ctx.restore();
  }
  ctx.restore();

  if (lodAlphas.fullAlpha <= 0.01) {
    return;
  }

  ctx.save();
  ctx.globalAlpha *= lodAlphas.fullAlpha;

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
  ctx.fillText(formatNodeStatusHumanLabel(item.effectiveStatus, wb.currentLang), x + 12, y + h - 6.5);

  let footerRightTagX = x + w - 36;
  const srcCount = item.meta.linkedSourceCount;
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
  ctx.restore();
}
