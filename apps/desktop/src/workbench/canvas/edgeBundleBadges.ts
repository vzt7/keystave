// Unified edge pill layout and rendering (`docs/standards/frontend-and-canvas.md` §3.3):
// - Cross-document bundle count badges (borderless theme-matched knockout pills at rest, subtle hairline on hover).
// - Highlighted edge relation labels (localized, borderless knockout pills with overlap culling).
// Both 2D and 3D edge passes share this module so WebGL2 and Canvas2D render identical centered glyphs.
import { I18N_EN } from "../core/i18nEn.ts";
import { I18N_ZH } from "../core/i18nZh.ts";
import type { LangCode } from "../core/types.ts";
import type { WorldEdgeBundleBadgeHitBox } from "./canvasTypes.ts";
import { drawRoundedRect } from "./drawPrimitives.ts";
import {
  type EdgeBundle,
  type EdgeBundleBadge,
  edgeBundleKey,
} from "./edgeBundling.ts";
import {
  formatEdgeRelationDisplayLabel,
  hexToRgba,
  resolveEdgeRelationStyle,
} from "./edgeStyling.ts";
import { sharedCanvasCardPass2D } from "./gl/cardPass.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { resolveTextZoomBucket, sharedCanvasTextAtlas } from "./gl/textAtlas.ts";
import type { FrameTheme } from "./theme/frameTheme.ts";

/** Uniform 4px radius matching `DESIGN.md` micro-pills (no stadium capsules). */
export const EDGE_PILL_RADIUS = 4;

export const EDGE_BUNDLE_BADGE_FONT_PX = 9.5;
export const EDGE_BUNDLE_BADGE_FONT = `600 ${EDGE_BUNDLE_BADGE_FONT_PX}px "JetBrains Mono", "SF Mono", monospace`;
export const EDGE_BUNDLE_BADGE_H = 15;
export const EDGE_BUNDLE_BADGE_MIN_W = 18;
export const EDGE_BUNDLE_BADGE_PAD_X = 9;

export const EDGE_REL_LABEL_FONT_PX = 9.5;
export const EDGE_REL_LABEL_FONT_ZH = `500 ${EDGE_REL_LABEL_FONT_PX}px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
export const EDGE_REL_LABEL_FONT_EN = `550 ${EDGE_REL_LABEL_FONT_PX}px "Plus Jakarta Sans", "Inter", -apple-system, sans-serif`;
export const EDGE_REL_LABEL_H = 15;
export const EDGE_REL_LABEL_MIN_W = 24;
export const EDGE_REL_LABEL_PAD_X = 9;
export const EDGE_REL_LABEL_HIGHLIGHT_THRESHOLD = 0.52;

const DEFAULT_SURFACE_CARD = "#151518";
const DEFAULT_SURFACE_CARD_RAISED = "#212124";
const DEFAULT_INK_PRIMARY = "#FAF9F5";
const DEFAULT_INK_BODY = "#D4D2CA";
const DEFAULT_INK_MUTED = "#A09D96";
const FALSIFIED_LABEL_TEXT = "#FDA4AF";

/**
 * Mild inverse-zoom scale for edge pills below `0.82` zoom so bundle digits and relation labels stay
 * legible across the reduced LOD band without bloating at high zoom.
 */
export function resolveEdgePillWorldScale(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  if (safeZoom >= 0.82) return 1;
  return Math.min(1.55, Math.max(1, 0.82 / Math.max(0.35, safeZoom)));
}

export interface EdgePillThemeColors {
  fillColor: string;
  hoverFillColor: string;
  hoverBorderColor: string;
  primaryTextColor: string;
  bodyTextColor: string;
}

/** Resolves theme-matched borderless knockout pill colors from `FrameTheme` (with neutral Studio defaults). */
export function resolveEdgePillThemeColors(
  frame?: Pick<FrameTheme, "blend" | "theme">,
): EdgePillThemeColors {
  const cardHex = frame ? frame.blend("surface.card") : DEFAULT_SURFACE_CARD;
  const cardRaisedHex = frame ? frame.blend("surface.cardRaised") : DEFAULT_SURFACE_CARD_RAISED;
  const primaryTextColor = frame?.theme.tokens["ink.primary"] ?? DEFAULT_INK_PRIMARY;
  const bodyTextColor = frame?.theme.tokens["ink.body"] ?? DEFAULT_INK_BODY;
  const mutedHex = frame?.theme.tokens["ink.muted"] ?? DEFAULT_INK_MUTED;
  return {
    fillColor: hexToRgba(cardHex, 0.92),
    hoverFillColor: hexToRgba(cardRaisedHex, 0.96),
    hoverBorderColor: hexToRgba(mutedHex, 0.48),
    primaryTextColor,
    bodyTextColor,
  };
}

/**
 * Relation label ink color: `falsifies` takes soft rose, `supersedes` stays neutral (never rose),
 * `what-if/*` takes its branch text color, and positive mainline edges take theme primary ink.
 */
export function resolveEdgeRelationLabelTextColor(
  relation: string | null | undefined,
  opts: { isNeg?: boolean; wiTextHex?: string },
  themeColors: Pick<EdgePillThemeColors, "primaryTextColor" | "bodyTextColor">,
): string {
  if (opts.isNeg) {
    const kind = resolveEdgeRelationStyle(relation).kind;
    return kind === "supersedes" ? themeColors.bodyTextColor : FALSIFIED_LABEL_TEXT;
  }
  if (opts.wiTextHex) return opts.wiTextHex;
  return themeColors.primaryTextColor;
}

export interface CenteredEdgePillLayout {
  label: string;
  font: string;
  fontSizePx: number;
  centerX: number;
  centerY: number;
  scale: number;
  /** Unscaled logical width / height of the pill box. */
  pillW: number;
  pillH: number;
  /** World-space pill box bounds (scaled by `scale`). */
  wx: number;
  wy: number;
  ww: number;
  wh: number;
  radius: number;
  /** Measured unscaled advance width of `label`. */
  textW: number;
  /** Distance below `centerY` (in unscaled px) where the alphabetic baseline centers ink vertically. */
  baselineOffsetY: number;
  /** World-space top-left `(x, y)` for `sharedCanvasGlyphPass.enqueueAxisAlignedGlyph` (with `scale`). */
  glyphX: number;
  glyphY: number;
}

/**
 * Computes exact centered box and glyph coordinates for an edge pill in both WebGL2 (`textAtlas` draws
 * at tile-local `x = 1`, `textBaseline = "alphabetic"`, `y = fontSizePx`) and Canvas2D.
 */
export function computeCenteredEdgePillLayout(
  ctx: Pick<CanvasRenderingContext2D, "font" | "measureText">,
  label: string,
  centerX: number,
  centerY: number,
  spec: {
    font: string;
    fontSizePx: number;
    minW: number;
    padX: number;
    height: number;
    zoom?: number;
  },
): CenteredEdgePillLayout {
  ctx.font = spec.font;
  const metrics = ctx.measureText(label);
  const textW = Number.isFinite(metrics.width) ? metrics.width : label.length * spec.fontSizePx * 0.6;
  const pillW = Math.max(spec.minW, textW + spec.padX);
  const pillH = spec.height;
  const scale = resolveEdgePillWorldScale(spec.zoom ?? 1);

  const ascent = (metrics as TextMetrics & { actualBoundingBoxAscent?: number }).actualBoundingBoxAscent;
  const descent = (metrics as TextMetrics & { actualBoundingBoxDescent?: number }).actualBoundingBoxDescent;
  const baselineOffsetY =
    typeof ascent === "number" &&
    Number.isFinite(ascent) &&
    ascent > 0 &&
    typeof descent === "number" &&
    Number.isFinite(descent) &&
    descent >= 0
      ? (ascent - descent) * 0.5
      : spec.fontSizePx * 0.35;

  const ww = pillW * scale;
  const wh = pillH * scale;
  const wx = centerX - ww * 0.5;
  const wy = centerY - wh * 0.5;
  // In `CanvasTextAtlas`, text starts at tile-local `x = 1` with alphabetic baseline at `y = fontSizePx`.
  const glyphX = centerX + (-textW * 0.5 - 1) * scale;
  const glyphY = centerY + (baselineOffsetY - spec.fontSizePx) * scale;

  return {
    label,
    font: spec.font,
    fontSizePx: spec.fontSizePx,
    centerX,
    centerY,
    scale,
    pillW,
    pillH,
    wx,
    wy,
    ww,
    wh,
    radius: EDGE_PILL_RADIUS * scale,
    textW,
    baselineOffsetY,
    glyphX,
    glyphY,
  };
}

export interface EdgePillRect {
  wx: number;
  wy: number;
  ww: number;
  wh: number;
}

export interface LaidOutEdgeBundleBadge {
  badge: EdgeBundleBadge;
  layout: CenteredEdgePillLayout;
}

export function layoutEdgeBundleBadges(
  ctx: Pick<CanvasRenderingContext2D, "font" | "measureText">,
  badges: ReadonlyArray<EdgeBundleBadge>,
  zoom = 1,
): LaidOutEdgeBundleBadge[] {
  const out: LaidOutEdgeBundleBadge[] = [];
  for (let i = 0; i < badges.length; i++) {
    const badge = badges[i]!;
    const label = String(badge.count);
    const layout = computeCenteredEdgePillLayout(ctx, label, badge.x, badge.y, {
      font: EDGE_BUNDLE_BADGE_FONT,
      fontSizePx: EDGE_BUNDLE_BADGE_FONT_PX,
      minW: EDGE_BUNDLE_BADGE_MIN_W,
      padX: EDGE_BUNDLE_BADGE_PAD_X,
      height: EDGE_BUNDLE_BADGE_H,
      zoom,
    });
    out.push({ badge, layout });
  }
  return out;
}

export interface EdgeRelationLabelInput {
  x: number;
  y: number;
  relation: string;
  isNeg: boolean;
  isWhatIf: boolean;
  wiTextHex?: string;
  alpha: number;
  /** Higher priority wins when two highlighted edge labels overlap. */
  priority: number;
  orderIdx: number;
}

export interface LaidOutEdgeRelationLabel {
  input: EdgeRelationLabelInput;
  layout: CenteredEdgePillLayout;
  textColor: string;
}

function rectsOverlap(a: EdgePillRect, b: EdgePillRect, pad: number): boolean {
  return (
    a.wx - pad < b.wx + b.ww &&
    a.wx + a.ww + pad > b.wx &&
    a.wy - pad < b.wy + b.wh &&
    a.wy + a.wh + pad > b.wy
  );
}

/**
 * Measures, prioritizes, and de-conflicts highlighted edge relation pills so high-degree hubs and
 * parallel edges never stack illegible labels or collide with active bundle count badges.
 */
export function selectNonOverlappingEdgeRelationLabels(
  ctx: Pick<CanvasRenderingContext2D, "font" | "measureText">,
  candidates: ReadonlyArray<EdgeRelationLabelInput>,
  opts: {
    zoom: number;
    lang: LangCode;
    themeColors: Pick<EdgePillThemeColors, "primaryTextColor" | "bodyTextColor">;
    occupiedRects?: ReadonlyArray<EdgePillRect>;
    intersectsCard?: (left: number, top: number, right: number, bottom: number) => boolean;
    padPx?: number;
  },
): LaidOutEdgeRelationLabel[] {
  if (candidates.length === 0) return [];
  const sorted = candidates.slice().sort((a, b) => b.priority - a.priority || a.orderIdx - b.orderIdx);
  const font = opts.lang === "zh" ? EDGE_REL_LABEL_FONT_ZH : EDGE_REL_LABEL_FONT_EN;
  const pad = (opts.padPx ?? 3) * resolveEdgePillWorldScale(opts.zoom);
  const occupied: EdgePillRect[] = opts.occupiedRects ? opts.occupiedRects.slice() : [];
  const accepted: LaidOutEdgeRelationLabel[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]!;
    if (item.alpha <= 0.02) continue;
    const label = formatEdgeRelationDisplayLabel(item.relation, opts.lang, {
      isNeg: item.isNeg,
      isWhatIf: item.isWhatIf,
    });
    const layout = computeCenteredEdgePillLayout(ctx, label, item.x, item.y, {
      font,
      fontSizePx: EDGE_REL_LABEL_FONT_PX,
      minW: EDGE_REL_LABEL_MIN_W,
      padX: EDGE_REL_LABEL_PAD_X,
      height: EDGE_REL_LABEL_H,
      zoom: opts.zoom,
    });
    if (opts.intersectsCard?.(
      layout.wx - pad, layout.wy - pad, layout.wx + layout.ww + pad, layout.wy + layout.wh + pad,
    )) continue;
    let collides = false;
    for (let j = 0; j < occupied.length; j++) {
      if (rectsOverlap(layout, occupied[j]!, pad)) {
        collides = true;
        break;
      }
    }
    if (collides) continue;
    occupied.push(layout);
    accepted.push({
      input: item,
      layout,
      textColor: resolveEdgeRelationLabelTextColor(
        item.relation,
        { isNeg: item.isNeg, wiTextHex: item.wiTextHex },
        opts.themeColors,
      ),
    });
  }
  return accepted;
}

function enqueueCenteredPillGl(
  gl: WebGL2RenderingContext,
  ctx: CanvasRenderingContext2D,
  layout: CenteredEdgePillLayout,
  style: {
    fillColor: string;
    borderColor?: string;
    borderWidth?: number;
    textColor: string;
    alpha: number;
    zoomBucket: number;
  },
): void {
  sharedCanvasCardPass2D.enqueueBox({
    wx: layout.wx,
    wy: layout.wy,
    ww: layout.ww,
    wh: layout.wh,
    radius: layout.radius,
    fillColor: style.fillColor,
    borderColor: style.borderColor,
    borderWidth: style.borderWidth ?? 0,
    alpha: style.alpha,
  });
  const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
    text: layout.label,
    font: layout.font,
    fontSizePx: layout.fontSizePx,
    maxWidth: Math.max(24, Math.ceil(layout.textW + 6)),
    maxLines: 1,
    bucket: style.zoomBucket,
  });
  sharedCanvasGlyphPass.enqueueAxisAlignedGlyph({
    x: layout.glyphX,
    y: layout.glyphY,
    scale: layout.scale,
    lookup,
    primaryColor: style.textColor,
    primaryAlpha: style.alpha,
  });
}

function drawCenteredPillCpu(
  ctx: CanvasRenderingContext2D,
  layout: CenteredEdgePillLayout,
  style: {
    fillColor: string;
    borderColor?: string;
    borderWidth?: number;
    textColor: string;
    alpha: number;
  },
): void {
  ctx.save();
  ctx.globalAlpha = style.alpha;
  ctx.translate(layout.centerX, layout.centerY);
  if (layout.scale !== 1) {
    ctx.scale(layout.scale, layout.scale);
  }
  ctx.fillStyle = style.fillColor;
  drawRoundedRect(ctx, -layout.pillW * 0.5, -layout.pillH * 0.5, layout.pillW, layout.pillH, EDGE_PILL_RADIUS);
  ctx.fill();
  if (style.borderColor && (style.borderWidth ?? 0) > 0) {
    ctx.strokeStyle = style.borderColor;
    ctx.lineWidth = style.borderWidth!;
    ctx.stroke();
  }
  ctx.font = layout.font;
  ctx.fillStyle = style.textColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(layout.label, 0, layout.baselineOffsetY);
  ctx.restore();
}

/** Queues laid-out bundle count badges on the box and glyph passes (borderless at rest, hairline on hover). */
export function enqueueEdgeBundleBadgesGl(
  gl: WebGL2RenderingContext,
  ctx: CanvasRenderingContext2D,
  badges: ReadonlyArray<EdgeBundleBadge | LaidOutEdgeBundleBadge>,
  zoomOrBucket: number,
  options?: {
    frame?: Pick<FrameTheme, "blend" | "theme">;
    zoom?: number;
    dpr?: number;
  },
): void {
  const themeColors = resolveEdgePillThemeColors(options?.frame);
  const dpr = options?.dpr ?? 1;
  const zoom = options?.zoom;
  for (const item of badges) {
    const laidOut: LaidOutEdgeBundleBadge =
      "layout" in item
        ? item
        : {
            badge: item,
            layout: computeCenteredEdgePillLayout(ctx, String(item.count), item.x, item.y, {
              font: EDGE_BUNDLE_BADGE_FONT,
              fontSizePx: EDGE_BUNDLE_BADGE_FONT_PX,
              minW: EDGE_BUNDLE_BADGE_MIN_W,
              padX: EDGE_BUNDLE_BADGE_PAD_X,
              height: EDGE_BUNDLE_BADGE_H,
              zoom: zoom ?? 1,
            }),
          };
    const isHovered = Boolean(laidOut.badge.isHovered);
    const bucket =
      zoom !== undefined
        ? resolveTextZoomBucket(zoom * laidOut.layout.scale, dpr)
        : zoomOrBucket;
    enqueueCenteredPillGl(gl, ctx, laidOut.layout, {
      fillColor: isHovered ? themeColors.hoverFillColor : themeColors.fillColor,
      borderColor: isHovered ? themeColors.hoverBorderColor : undefined,
      borderWidth: isHovered ? 1 : 0,
      textColor: themeColors.primaryTextColor,
      alpha: laidOut.badge.alpha,
      zoomBucket: bucket,
    });
  }
}

/** Draws laid-out bundle count badges on a Canvas2D context already in the edge pass's transform. */
export function drawEdgeBundleBadgesCpu(
  ctx: CanvasRenderingContext2D,
  badges: ReadonlyArray<EdgeBundleBadge | LaidOutEdgeBundleBadge>,
  options?: {
    frame?: Pick<FrameTheme, "blend" | "theme">;
    zoom?: number;
  },
): void {
  const themeColors = resolveEdgePillThemeColors(options?.frame);
  for (const item of badges) {
    const laidOut: LaidOutEdgeBundleBadge =
      "layout" in item
        ? item
        : {
            badge: item,
            layout: computeCenteredEdgePillLayout(ctx, String(item.count), item.x, item.y, {
              font: EDGE_BUNDLE_BADGE_FONT,
              fontSizePx: EDGE_BUNDLE_BADGE_FONT_PX,
              minW: EDGE_BUNDLE_BADGE_MIN_W,
              padX: EDGE_BUNDLE_BADGE_PAD_X,
              height: EDGE_BUNDLE_BADGE_H,
              zoom: options?.zoom ?? 1,
            }),
          };
    const isHovered = Boolean(laidOut.badge.isHovered);
    drawCenteredPillCpu(ctx, laidOut.layout, {
      fillColor: isHovered ? themeColors.hoverFillColor : themeColors.fillColor,
      borderColor: isHovered ? themeColors.hoverBorderColor : undefined,
      borderWidth: isHovered ? 1 : 0,
      textColor: themeColors.primaryTextColor,
      alpha: laidOut.badge.alpha,
    });
  }
}

/** Queues de-conflicted highlighted edge relation pills on the box and glyph passes (always borderless). */
export function enqueueEdgeRelationLabelsGl(
  gl: WebGL2RenderingContext,
  ctx: CanvasRenderingContext2D,
  labels: ReadonlyArray<LaidOutEdgeRelationLabel>,
  zoom: number,
  dpr: number,
  themeColors: Pick<EdgePillThemeColors, "fillColor">,
): void {
  for (let i = 0; i < labels.length; i++) {
    const item = labels[i]!;
    const bucket = resolveTextZoomBucket(zoom * item.layout.scale, dpr);
    enqueueCenteredPillGl(gl, ctx, item.layout, {
      fillColor: themeColors.fillColor,
      borderWidth: 0,
      textColor: item.textColor,
      alpha: item.input.alpha,
      zoomBucket: bucket,
    });
  }
}

/** Draws de-conflicted highlighted edge relation pills on a Canvas2D context (always borderless). */
export function drawEdgeRelationLabelsCpu(
  ctx: CanvasRenderingContext2D,
  labels: ReadonlyArray<LaidOutEdgeRelationLabel>,
  themeColors: Pick<EdgePillThemeColors, "fillColor">,
): void {
  for (let i = 0; i < labels.length; i++) {
    const item = labels[i]!;
    drawCenteredPillCpu(ctx, item.layout, {
      fillColor: themeColors.fillColor,
      borderWidth: 0,
      textColor: item.textColor,
      alpha: item.input.alpha,
    });
  }
}

export interface EdgeBundleMemberSummarySource {
  readonly sClean: string;
  readonly tClean: string;
  readonly relation: string;
  readonly isPresent: boolean;
}

/**
 * Builds pointer hit boxes (with relation tallies and endpoint node IDs) directly from laid-out
 * bundle badges so pointer hit-testing matches the rendered pill bounds with 0.00px drift.
 */
export function buildEdgeBundleBadgeHitBoxes(
  laidOutBadges: ReadonlyArray<LaidOutEdgeBundleBadge>,
  bundles: ReadonlyArray<EdgeBundle>,
  resolveMember: (orderIdx: number) => EdgeBundleMemberSummarySource | null,
): WorldEdgeBundleBadgeHitBox[] {
  const out: WorldEdgeBundleBadgeHitBox[] = [];
  for (let i = 0; i < laidOutBadges.length; i++) {
    const { badge, layout } = laidOutBadges[i]!;
    const bundleIdx = badge.bundleIdx;
    if (bundleIdx === undefined || bundleIdx < 0) continue;
    const bundle = bundles[bundleIdx];
    if (!bundle) continue;
    const relMap = new Map<string, number>();
    const nodeSet = new Set<string>();
    let presentCount = 0;
    for (let m = 0; m < bundle.members.length; m++) {
      const info = resolveMember(bundle.members[m]!);
      if (!info || !info.isPresent) continue;
      presentCount += 1;
      const relKey = (info.relation || "links").trim().toLowerCase();
      relMap.set(relKey, (relMap.get(relKey) ?? 0) + 1);
      if (info.sClean) nodeSet.add(info.sClean);
      if (info.tClean) nodeSet.add(info.tClean);
    }
    const relationCounts = Array.from(relMap.entries())
      .map(([relation, count]) => ({ relation, count }))
      .sort((a, b) => b.count - a.count || a.relation.localeCompare(b.relation));
    out.push({
      key: edgeBundleKey(bundle),
      caseA: bundle.caseA,
      caseB: bundle.caseB,
      count: presentCount > 0 ? presentCount : badge.count,
      relationCounts,
      endpointNodeIds: Array.from(nodeSet),
      cx: layout.centerX,
      cy: layout.centerY,
      wx: layout.wx,
      wy: layout.wy,
      ww: layout.ww,
      wh: layout.wh,
      isDimmed: Boolean(badge.isDimmed),
    });
  }
  return out;
}

/** Formats the `#ks-canvas-tooltip` summary shown while hovering a cross-document edge bundle badge. */
export function formatEdgeBundleTooltip(params: {
  docA: string;
  docB: string;
  count: number;
  relationCounts: ReadonlyArray<{ relation: string; count: number }>;
  lang: LangCode;
}): string {
  const dict = params.lang === "en" ? I18N_EN : I18N_ZH;
  const relTmpl = dict["edgeBundle.relationCount"] ?? "{count} {relation}";
  const parts: string[] = [];
  for (const rc of params.relationCounts) {
    if (rc.count <= 0) continue;
    const relLabel = formatEdgeRelationDisplayLabel(rc.relation, params.lang);
    parts.push(
      relTmpl
        .replace("{count}", String(rc.count))
        .replace("{relation}", relLabel),
    );
  }
  const tmpl =
    parts.length > 0
      ? (dict["edgeBundle.tooltip"] ?? "{docA} ⇄ {docB}, {count} ({relations})")
      : (dict["edgeBundle.tooltipSimple"] ?? "{docA} ⇄ {docB}, {count}");
  return tmpl
    .replace("{docA}", params.docA)
    .replace("{docB}", params.docB)
    .replace("{count}", String(params.count))
    .replace("{relations}", parts.join(params.lang === "zh" ? "、" : ", "));
}

/** Formats the toast shown when clicking a cross-document edge bundle badge to focus its endpoints. */
export function formatEdgeBundleFocusToast(params: {
  docA: string;
  docB: string;
  edgeCount: number;
  nodeCount: number;
  lang: LangCode;
}): string {
  const dict = params.lang === "en" ? I18N_EN : I18N_ZH;
  const tmpl =
    dict["edgeBundle.focusToast"] ?? "{docA} ⇄ {docB}: {edges}, {nodes}";
  return tmpl
    .replace("{docA}", params.docA)
    .replace("{docB}", params.docB)
    .replace("{edges}", String(params.edgeCount))
    .replace("{nodes}", String(params.nodeCount));
}
