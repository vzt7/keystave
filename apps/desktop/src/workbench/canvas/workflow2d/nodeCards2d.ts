// 2D node cards: compact rest cards that expand into the shared peek / inspect detail card.
import type { CanvasNodeDecoratorResult } from "../../../plugins/pluginContracts.ts";
import type { WhatIfBranchDetail } from "../../../types.ts";
import { formatNodeIdHoverTooltip, formatNodeStatusHumanLabel } from "../../core/dom.ts";
import { wb } from "../../core/state.ts";
import type { RuntimeSnapshot } from "../../core/types.ts";
import { getWhatIfBranchVisualToken } from "../../dock/whatIfModel.ts";
import type {
  WorldCardEntityHitBox,
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldNodeHitBox,
  WorldSourceChipHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import { DETAIL_CARD_WIDTH, interpolateDetailCardHeight } from "../detailCard/detailCardLayout.ts";
import { drawNodeDetailCardContent, resolveNodeDetailCard } from "../detailCard/detailCardRenderer.ts";
import { orderItemsByCanvasLayerRank } from "../drawOrder.ts";
import {
  drawRoundedRect,
  resolveNodeClassBadgeStyle,
  truncateTextToWidth,
  wrapCjkTextCached,
} from "../drawPrimitives.ts";
import { hexToRgba } from "../edgeStyling.ts";
import { drawEntityAvatar2D } from "../entityAvatarBitmapCache.ts";
import { clampExpandedCardBoxInWorld, computeAdaptiveDetailCardScale } from "../expandedCard.ts";
import { sharedCanvasAvatarPass } from "../gl/avatarPass.ts";
import { enqueueRestNodeCardGl2D, sharedCanvasCardPass2D } from "../gl/cardPass.ts";
import { getActiveCanvasGlRuntime } from "../gl/glContext.ts";
import { sharedCanvasGlyphPass } from "../gl/glyphPass.ts";
import { type LodDetailAlphas, resolve2DCardLodTier, stepLodDetailAlphas } from "../lod.ts";
import { orderNodeEntitiesForDisplay } from "../sceneStatic.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";
import { lerpHexColor } from "../theme/themeColor.ts";
import type { CanvasThemeTokens } from "../theme/themeTypes.ts";
import {
  FULL_SCENE_RENDER_LIMIT,
  computeVisibleWorldRect2D,
  isRectOverlapping,
  shouldKeepNodeUnculled,
} from "../viewCulling.ts";
import type { WorkflowScene2D } from "./scene2d.ts";
import type { WorkflowTerritoryPass2D } from "./territories2d.ts";

export function workflowCardLod2D(width: number) {
  return stepLodDetailAlphas(
    "card-2d::base",
    resolve2DCardLodTier(wb.zoom, width, false),
    wb.lastFrameDt,
  );
}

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
  baseCardLodAlphas = workflowCardLod2D(scene.CARD_W),
  captureAll = false,
) {
  const {
    CARD_H,
    CARD_W,
    hasSelection,
    isNodeSelected,
    primaryWorkflowEntries,
    focusedKey,
    whatIfByPivotMap,
  } = scene;
  const {
    nextPluginChipHitBoxes,
    nextSwimlaneHeaderHitBoxes,
    nextWhatIfChipHitBoxes,
  } = territoryPass;
  const cardHex = frame.blend("surface.card");
  const cardRaisedHex = frame.blend("surface.cardRaised");
  // The `card` module: corner radius, body opacity, resting border and category band strength
  const card = frame.cardStyle;
  const cardFill = (hex: string) => (card.bodyAlpha >= 0.999 ? hex : hexToRgba(hex, card.bodyAlpha));
  const headerFill =
    card.headerBand <= 0.001 ? "rgba(0, 0, 0, 0)" : cardFill(lerpHexColor(cardHex, cardRaisedHex, card.headerBand));
  const viewRect2d = computeVisibleWorldRect2D(viewportW, viewportH, wb.panX, wb.panY, wb.zoom);
  // 3. Render 2D Workflow Node Cards with Smooth Full-Info Expansion & Top-Layer Focus Ordering
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const nextCardRelationHitBoxes: WorldCardRelationHitBox[] = [];
  const nextCardEntityHitBoxes: WorldCardEntityHitBox[] = [];
  const nextCardTooltipHitBoxes: WorldCardTooltipHitBox[] = [];
  const resolveNodeDecorators = wb.pluginHost?.createNodeDecoratorResolver() ?? (() => []);
  const visibleWorkflowEntries: typeof primaryWorkflowEntries = [];
  for (let i = 0; i < primaryWorkflowEntries.length; i++) {
    const pair = primaryWorkflowEntries[i];
    const item = pair[1];
    const cleanId = item.cleanId;
    const isOtherDoc = item.isOtherDoc;
    const forceKeep = shouldKeepNodeUnculled({
      isSelected: !isOtherDoc && isNodeSelected(item.meta.selectionKey),
      isHovered: !isOtherDoc && wb.hoveredNodeId === item.meta.selectionKey,
      isFocused: !isOtherDoc && item.meta.selectionKey === focusedKey,
      expandMix: item.expandMix,
      isActivelyDragged: activelyDraggedNodeId === cleanId,
    });
    if (
      captureAll || forceKeep ||
      isRectOverlapping(item.wx, item.wy, item.wx + CARD_W, item.wy + CARD_H, viewRect2d)
    ) {
      visibleWorkflowEntries.push(pair);
    }
  }
  const orderedWorkflowEntries = orderItemsByCanvasLayerRank(
    visibleWorkflowEntries,
    ([, entry]) => {
      const selectionKey = entry.meta.selectionKey;
      return {
        isSelectable: entry.isSelectable,
        isOtherDoc: entry.isOtherDoc,
        isSelected: !entry.isOtherDoc && isNodeSelected(selectionKey),
        isFocused: !entry.isOtherDoc && selectionKey === focusedKey,
        isHovered: !entry.isOtherDoc && selectionKey === wb.hoveredNodeId,
        isHighlightedEntity: entry.isHighlightedEntity,
        inSpotlight: entry.inSpotlight,
        expandMix: entry.expandMix,
        spotMix: entry.spotMix,
      };
    },
  );
  const renderCompleteScene = captureAll || orderedWorkflowEntries.length <= FULL_SCENE_RENDER_LIMIT;

  const glRuntime = getActiveCanvasGlRuntime();
  const gl = glRuntime?.getGlContext() ?? null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  // At overview scale a one-world-unit rim can cover less than a tenth of a
  // pixel, then fade a second time as the cached surface is projected. Use
  // the scale of the surface being painted, independent of camera animation.
  const overviewRim = !gl && baseCardLodAlphas.reducedAlpha < 1
    ? 0.85 / (ctx.getTransform?.().a || wb.zoom * dpr || 1)
    : 0;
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
    sharedCanvasAvatarPass.flush(gl, flushParams);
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
    const isSelected = !isOtherDoc && isNodeSelected(item.meta.selectionKey);
    const isHovered = !isOtherDoc && wb.hoveredNodeId === item.meta.selectionKey;
    const isFocused = !isOtherDoc && item.meta.selectionKey === focusedKey;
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

    if (!renderCompleteScene && !forceKeep && !isRectOverlapping(hitMinX, hitMinY, hitMaxX, hitMaxY, viewRect2d)) {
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
      scene.territorySpotlightId !== null && item.meta.territoryKey !== scene.territorySpotlightId;
    const isOutsideTransientSpotlight =
      isOutsideTerritorySpotlight ||
      (scene.hoveredEntitySpotlightName !== null && !item.inSpotlight);
    const isHighlightedOrExpanding =
      isEmphasized || smoothExpand > 0.01 || item.isHighlightedEntity;
    const cardLodAlphas: LodDetailAlphas = isHighlightedOrExpanding
      ? { tier: "full", reducedAlpha: 1, fullAlpha: 1 }
      : baseCardLodAlphas;
    const draftAlpha = item.node.maturity === "draft" ? 0.84 : 1.0;
    const baseAlpha =
      (isOtherDoc
        ? 0.28
        : isSelected && !isOutsideTransientSpotlight
          ? 1.0
          : Math.max(
              (hasSelection && Boolean(scene.activeEntitySpotlightName) ? 0.12 : 0.30) +
                item.spotMix * 0.70,
              smoothExpand,
            )) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier *
      draftAlpha;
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
          emitIdTooltip: item.isSelectable && (isHovered || isFocused),
          tooltipHits: nextCardTooltipHitBoxes,
          lodAlphas: cardLodAlphas,
          projectId: snap.active_project_id,
          activeEntitySpotlightName: scene.activeEntitySpotlightName,
          isHighlightedEntity: item.isHighlightedEntity,
        },
        dpr,
      );
      continue;
    }

    ctx.save();
    // Smooth spotlight, counterfactual branch focus & temporal presence alpha transition
    // Selected/focused nodes always render at 100% full opacity on the top z-layer
    ctx.globalAlpha = baseAlpha;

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

    // Workflow Card Body Fill (Mainline solid dark vs Counterfactual tinted surface)
    ctx.fillStyle = isOtherDoc
      ? "#0E0E13"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.cardSurfaceTint
        : isEmphasized
          ? cardFill(cardRaisedHex)
          : cardFill(cardHex);
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, card.radius);
    ctx.fill();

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
        cardOuterW: drawW,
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
        emitIdTooltip: item.isSelectable && smoothExpand <= 0.45 && (isHovered || isFocused),
        tooltipHits: nextCardTooltipHitBoxes,
        lodAlphas: cardLodAlphas,
        isEmphasized,
        isHighlightedEntity: item.isHighlightedEntity,
        activeEntitySpotlightName: scene.activeEntitySpotlightName,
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
          entities: nextCardEntityHitBoxes,
          tooltips: nextCardTooltipHitBoxes,
        },
      });
    }

    ctx.restore();

    // Single 4-Sided Perimeter Border drawn on top (folds plugin ring accent cleanly without double-border nesting)
    const ringDec = !isOtherDoc
      ? nodeDecorators.find((dec) => Boolean(dec.ringPulse || dec.ring))
      : undefined;
    const ringAccent = ringDec ? (ringDec.ring?.colorHex ?? ringDec.colorHex ?? accent) : null;
    const ringDashed = Boolean(ringDec?.ring?.dashed);
    const minRim = Math.min(overviewRim, drawH * 0.12) * (1 - cardLodAlphas.reducedAlpha);
    if (nodeBranchToken.isWhatIf && !isOtherDoc) {
      ctx.save();
      ctx.setLineDash(nodeBranchToken.dashPattern2d);
      ctx.strokeStyle = hexToRgba(nodeBranchToken.accentHex, 0.72 + item.emphMix * 0.28);
      ctx.lineWidth = Math.max(minRim, 1.2 + item.emphMix * 0.75);
      drawRoundedRect(ctx, drawX, drawY, drawW, drawH, card.radius);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.save();
      if (ringDashed) {
        ctx.setLineDash([4, 3]);
      }
      ctx.strokeStyle = isOtherDoc
        ? "rgba(255, 255, 255, 0.06)"
        : ringAccent && smoothExpand <= 0.4
          ? item.emphMix > 0.15
            ? ringAccent
            : hexToRgba(ringAccent, 0.62 + item.nodeWeight * 0.22)
          : cardLodAlphas.reducedAlpha <= 0.01
            ? hexToRgba(accent, 0.55 + item.nodeWeight * 0.25)
            : item.emphMix > 0.15
              ? accent
              : item.effectiveStatus === "falsified" || item.effectiveStatus === "stale"
                ? hexToRgba(accent, 0.56)
                : `rgba(255, 255, 255, ${(card.borderAlpha + 0.065 + item.nodeWeight * 0.12).toFixed(3)})`;
      ctx.lineWidth = Math.max(minRim, 1 + item.nodeWeight * 0.38 + item.emphMix * 0.75);
      drawRoundedRect(ctx, drawX, drawY, drawW, drawH, card.radius);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
    ctx.restore();
  }
  flushGlCardBatch();
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedCardRelationHitBoxes = nextCardRelationHitBoxes;
  wb.renderedCardEntityHitBoxes = nextCardEntityHitBoxes;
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
    /** Full outer width of the clipped card container so the header band stays flush edge-to-edge. */
    cardOuterW: number;
    /** The theme's `ink.*` text colors. */
    ink: Pick<CanvasThemeTokens, "ink.primary" | "ink.body" | "ink.muted" | "ink.faint">;
    isOtherDoc: boolean;
    pivotBranches: WhatIfBranchDetail[];
    decorators: CanvasNodeDecoratorResult[];
    previewW: number;
    localScale: number;
    originX: number;
    originY: number;
    allowBadgeHits: boolean;
    whatIfHits: WorldWhatIfChipHitBox[];
    emitIdTooltip?: boolean;
    tooltipHits?: WorldCardTooltipHitBox[];
    lodAlphas: LodDetailAlphas;
    isEmphasized: boolean;
    isHighlightedEntity: boolean;
    activeEntitySpotlightName: string | null;
  },
) {
  const { cleanId, accent, isOtherDoc, pivotBranches, localScale, originX, originY, lodAlphas } =
    opts;
  const nodeBranchToken = getWhatIfBranchVisualToken(item.node.branch_id);
  const w = item.restCardW;
  const h = item.restCardH;
  const x = -w * 0.5;
  const y = 0;

  // Flush Top Workflow Node Category Band (clipped by outer rounded card rect — no inner corner nesting)
  const hdrH = 22;
  const hdrFill = isOtherDoc
    ? "#13131A"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.cardHeaderTint
      : opts.headerHex;
  if (hdrFill !== "rgba(0, 0, 0, 0)") {
    ctx.fillStyle = hdrFill;
    ctx.beginPath();
    ctx.rect(-opts.cardOuterW * 0.5, y, opts.cardOuterW, hdrH);
    ctx.fill();
  }

  // Category Badge Dot (solid / bullseye / ring_dot / hollow per NodeClass)
  const dotCx = x + 11.5;
  const dotCy = y + hdrH * 0.5 + 0.5;
  const dotR = 3.3 + item.nodeWeight * 1.1;
  const badgeStyle =
    item.effectiveStatus !== "active" || nodeBranchToken.isWhatIf
      ? "solid"
      : resolveNodeClassBadgeStyle(item.node.class);
  if (badgeStyle === "solid") {
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(dotCx, dotCy, dotR, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = badgeStyle === "hollow" ? 1.35 : 1.2;
    ctx.beginPath();
    ctx.arc(dotCx, dotCy, dotR, 0, Math.PI * 2);
    ctx.stroke();
    if (badgeStyle === "bullseye" || badgeStyle === "ring_dot") {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(dotCx, dotCy, dotR * (badgeStyle === "bullseye" ? 0.44 : 0.34), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (lodAlphas.reducedAlpha <= 0.01) {
    return;
  }

  ctx.save();
  ctx.globalAlpha *= lodAlphas.reducedAlpha;
  const resolvedType2d =
    wb.currentLang === "zh" ? item.meta.resolvedTypeZh : item.meta.resolvedTypeEn;
  const headerMaxW = Math.max(48, w - (item.meta.dateLabel ? 70 : 30));
  ctx.fillStyle = isOtherDoc
    ? "#71717A"
    : nodeBranchToken.isWhatIf
      ? nodeBranchToken.textHex
      : opts.ink["ink.primary"];
  ctx.font = `600 10.6px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const fittedType = truncateTextToWidth(ctx, resolvedType2d, headerMaxW);
  ctx.fillText(fittedType, x + 20, y + 15.8);
  const typeTextW = ctx.measureText(fittedType).width;

  const idAvailW = headerMaxW - typeTextW - 5;
  if (idAvailW > 16) {
    ctx.save();
    ctx.globalAlpha *= 0.68;
    ctx.fillStyle = isOtherDoc ? "#52525B" : opts.ink["ink.faint"];
    ctx.font = `500 9.0px "JetBrains Mono", "SF Mono", monospace`;
    const fittedId = truncateTextToWidth(ctx, `#${cleanId}`, idAvailW);
    ctx.fillText(fittedId, x + 25 + typeTextW, y + 15.8);
    const idTextW = ctx.measureText(fittedId).width;
    ctx.restore();

    if (opts.emitIdTooltip && opts.tooltipHits && !isOtherDoc) {
      const tipText = formatNodeIdHoverTooltip(cleanId, {
        includeContent: false,
        includePurpose: true,
        preferredBranchId: item.node.branch_id,
      });
      if (tipText) {
        opts.tooltipHits.push({
          key: `card-id-tip-2d::${cleanId}::${item.node.branch_id}`,
          node_id: cleanId,
          text: tipText,
          wx: originX + (x + 23 + typeTextW) * localScale,
          wy: originY + (y + 3) * localScale,
          ww: Math.max(18, idTextW + 6) * localScale,
          wh: 16 * localScale,
        });
      }
    }
  }

  const dateLabel = item.meta.dateLabel;
  if (dateLabel && lodAlphas.fullAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha *= lodAlphas.fullAlpha;
    ctx.fillStyle = opts.ink["ink.muted"];
    ctx.font = `500 9.8px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
    const dw = ctx.measureText(dateLabel).width;
    ctx.fillText(dateLabel, x + w - dw - 9, y + 16);
    ctx.restore();
  }
  ctx.restore();

  // Body Text: 1-line summary at Reduced LOD, expanding to 2-line preview at Full LOD
  ctx.save();
  ctx.globalAlpha *=
    lodAlphas.fullAlpha > 0.01
      ? Math.max(lodAlphas.fullAlpha, lodAlphas.reducedAlpha * 0.9)
      : lodAlphas.reducedAlpha * 0.9;
  ctx.fillStyle =
    isOtherDoc || item.effectiveStatus === "falsified" ? "#71717A" : opts.ink["ink.primary"];
  ctx.font = `450 11.2px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
  const maxBodyLines = lodAlphas.fullAlpha > 0.01 ? 2 : 1;
  wrapCjkTextCached(ctx, item.node.content, opts.previewW, maxBodyLines).forEach((ln, idx) => {
    const ly = y + 36.5 + idx * 14.0;
    if (ly < y + h - 18) {
      ctx.fillText(ln, x + 12, ly);
    }
  });
  ctx.restore();

  if (lodAlphas.fullAlpha <= 0.01) {
    return;
  }

  ctx.save();
  ctx.globalAlpha *= lodAlphas.fullAlpha;

  for (const dec of opts.decorators) {
    const badgeText = dec.badgeText ?? dec.badge?.text;
    if (!badgeText) continue;
    const badgeAccent = dec.colorHex ?? dec.badge?.accentHex ?? accent;
    ctx.save();
    ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
    const bW = ctx.measureText(badgeText).width + 12;
    const bX = x + w - bW - 44;
    const bY = y + 3.5;
    ctx.fillStyle = hexToRgba(badgeAccent, 0.22);
    drawRoundedRect(ctx, bX, bY, bW, 15, 3.5);
    ctx.fill();
    ctx.fillStyle = dec.colorHex ?? dec.badge?.accentHex ?? "#FAF9F5";
    ctx.fillText(badgeText, bX + 6, bY + 11);
    ctx.restore();
  }

  // Footer Status, @source Provenance Indicator, What-If Pill & Line Number
  const statusText = formatNodeStatusHumanLabel(item.effectiveStatus, wb.currentLang);
  const isStatusAlertOrBranch =
    item.effectiveStatus === "stale" || item.effectiveStatus === "falsified" || nodeBranchToken.isWhatIf;
  ctx.save();
  if (!isStatusAlertOrBranch) {
    ctx.globalAlpha *= 0.78;
  }
  ctx.fillStyle = isStatusAlertOrBranch ? accent : opts.ink["ink.muted"];
  ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
  ctx.fillText(statusText, x + 12, y + h - 6.5);
  const statusTextW = ctx.measureText(statusText).width;
  ctx.restore();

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
    drawRoundedRect(ctx, footerRightTagX, y + h - 17, pillW, 13.5, 3.5);
    ctx.fill();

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
        owner_branch_id: item.node.branch_id,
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
    drawRoundedRect(ctx, footerRightTagX, y + h - 17, 29, 13.5, 3.5);
    ctx.fill();
    ctx.fillStyle = isOtherDoc ? "#71717A" : primaryPivotToken.textHex;
    ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(wiTag, footerRightTagX + 5, y + h - 7);
    if (opts.allowBadgeHits) {
      opts.whatIfHits.push({
        key: `whatif-badge-2d::${cleanId}`,
        node_id: cleanId,
        owner_branch_id: item.node.branch_id,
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

  // Full-LOD Footer Entity Avatars (mirrors `cardPass.ts` WebGL2 layout)
  const rawEntities = item.meta.entities;
  if (rawEntities && rawEntities.length > 0 && !isOtherDoc) {
    const leftLimit = x + 12 + statusTextW + 7;
    const rightLimit = footerRightTagX - 5;
    const availW = rightLimit - leftLimit;
    const avatarSz = 13.5;
    const avatarGap = 2.5;
    const moreW = 18;
    if (availW >= avatarSz) {
      const ordered = orderNodeEntitiesForDisplay(rawEntities, opts.activeEntitySpotlightName);
      let shownCount = 1;
      if (ordered.length >= 2) {
        const twoNeed = avatarSz * 2 + avatarGap + (ordered.length > 2 ? 3 + moreW : 0);
        if (availW >= twoNeed) {
          shownCount = 2;
        } else if (ordered.length === 2 && availW >= avatarSz * 2 + avatarGap) {
          shownCount = 2;
        }
      }
      const overflowCount = ordered.length - shownCount;
      const avatarRelAlpha = opts.isEmphasized || opts.isHighlightedEntity ? 1.0 : 0.88;
      const avatarY = y + h - 17;
      for (let i = 0; i < shownCount; i++) {
        const entName = ordered[i]!;
        drawEntityAvatar2D(
          ctx,
          snap.active_project_id,
          entName,
          leftLimit + i * (avatarSz + avatarGap),
          avatarY,
          avatarSz,
          {
            radius: 3.5,
            borderWidth: 0,
            alpha: avatarRelAlpha,
          },
        );
      }
      if (overflowCount > 0) {
        const moreX =
          leftLimit + shownCount * avatarSz + Math.max(0, shownCount - 1) * avatarGap + 3;
        if (moreX + 14 <= rightLimit) {
          ctx.save();
          ctx.globalAlpha *= avatarRelAlpha;
          ctx.fillStyle = opts.ink["ink.muted"];
          ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
          ctx.fillText(`+${overflowCount}`, moreX, y + h - 7);
          ctx.restore();
        }
      }
    }
  }
  ctx.restore();
}
