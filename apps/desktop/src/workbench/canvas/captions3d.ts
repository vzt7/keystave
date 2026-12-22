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
const CAPTION_FONT_TIER_3D = `600 9px "JetBrains Mono", "SF Mono", monospace`;
const CAPTION_FONT_BADGE_3D = `500 10px "JetBrains Mono", "SF Mono", monospace`;
const CAPTION_FONT_TICK_3D = `500 9.5px "JetBrains Mono", "SF Mono", monospace`;

const PILL_LOCAL_X = -4;
const PILL_LOCAL_Y = 1.5;
const PILL_LOCAL_H = 23;
const PILL_LOCAL_RADIUS_TERR = 6;
const PILL_LOCAL_RADIUS_LANE = 5.5;
const TIER_BADGE_LOCAL_X = 10.5;
const TIER_BADGE_LOCAL_Y = 5.75;
const TIER_BADGE_LOCAL_H = 14.5;
const TIER_BADGE_LOCAL_RADIUS = 3.5;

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

/**
 * Smoothly steps a volumetric 3D cluster title's declutter visibility alpha in `[0, 1]`.
 * First-seen entries snap cleanly to their initial target (`0` or `1`) so distant clusters never
 * flash on mount, while subsequent zoom/orbit/hover transitions fade smoothly without flicker.
 */
export function stepVolumetricCaptionVisibilityMix(
  key: string,
  visible: boolean,
  dtSeconds = wb.lastFrameDt,
): number {
  const target = visible ? 1 : 0;
  const prev = wb.volumetricCaptionVisibilityMap.get(key);
  if (prev === undefined) {
    wb.volumetricCaptionVisibilityMap.set(key, target);
    return target;
  }
  const dt =
    Number.isFinite(dtSeconds) && dtSeconds > 0
      ? Math.max(0.004, Math.min(0.05, dtSeconds))
      : 1 / 60;
  const rate = visible ? 14 : 10;
  const alpha = 1 - Math.exp(-rate * dt);
  let next = prev + (target - prev) * alpha;
  if (Math.abs(target - next) < 0.008) {
    next = target;
  }
  wb.volumetricCaptionVisibilityMap.set(key, next);
  return next;
}

/**
 * Smoothly steps a volumetric 3D plaque's upward occlusion-avoidance lift (in world-canvas Y units).
 * Snaps on first sight to prevent initial jumps and eases smoothly during camera orbit/zoom.
 */
export function stepVolumetricCaptionLiftY(
  key: string,
  targetLiftY: number,
  dtSeconds = wb.lastFrameDt,
): number {
  const safeTarget = Number.isFinite(targetLiftY) ? Math.max(0, targetLiftY) : 0;
  const prev = wb.volumetricCaptionLiftMap.get(key);
  if (prev === undefined) {
    if (safeTarget > 0) {
      wb.volumetricCaptionLiftMap.set(key, safeTarget);
    }
    return safeTarget;
  }
  const dt =
    Number.isFinite(dtSeconds) && dtSeconds > 0
      ? Math.max(0.004, Math.min(0.05, dtSeconds))
      : 1 / 60;
  const alpha = 1 - Math.exp(-14 * dt);
  let next = prev + (safeTarget - prev) * alpha;
  if (Math.abs(safeTarget - next) < 0.25) {
    next = safeTarget;
  }
  if (next <= 0) {
    wb.volumetricCaptionLiftMap.delete(key);
    return 0;
  }
  wb.volumetricCaptionLiftMap.set(key, next);
  return next;
}

export interface VolumetricCaptionOccluder3D {
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  territoryKey: string;
  kind: "sculpture" | "node_pill" | "detail_card";
}

export interface VolumetricCaptionOcclusionResult3D {
  /** True when foreground 3D sculptures, node pills, or detail cards heavily occlude the plaque. */
  occluded: boolean;
  /** Upward world-canvas Y offset (`>= 0`) that clears a mild foreground edge graze. */
  liftWorldY: number;
  /** Fraction `[0..1]` of the plaque's resting rect covered by foreground occluders. */
  coverRatio: number;
}

/**
 * Pure deterministic occlusion resolver for volumetric 3D crown plaques:
 * - Hovered/dragged plaque headers stay anchored under the pointer (`isHeaderInteractive`).
 * - Mild foreground edge grazes (`4%..36%` covered) compute a small upward lift (`<= maxLift`)
 *   that clears the foreground edge cleanly while keeping the plaque attached to its cluster.
 * - Heavy foreground occlusion (or expanded detail-card overlap that cannot clear within `maxLift`)
 *   marks `occluded: true` so the whole plaque fades out smoothly instead of bleeding across
 *   foreground 3D sculptures or getting cut in half.
 */
export function resolveVolumetricCaptionOcclusion3D(
  plaque: {
    tid: string;
    x: number;
    y: number;
    w: number;
    h: number;
    plaqueDepth: number;
    depthScale: number;
    isHeaderInteractive: boolean;
    isClusterFocused: boolean;
  },
  occluders: ReadonlyArray<VolumetricCaptionOccluder3D>,
): VolumetricCaptionOcclusionResult3D {
  if (plaque.isHeaderInteractive || occluders.length === 0 || plaque.w <= 1 || plaque.h <= 1) {
    return { occluded: false, liftWorldY: 0, coverRatio: 0 };
  }

  const plaqueArea = plaque.w * plaque.h;
  const depthScale = Math.max(0.75, plaque.depthScale || 1.0);
  const maxLift = Math.min(34 * depthScale, plaque.h * 1.35);

  const measureOcclusion = (rectY: number) => {
    const rx0 = plaque.x;
    const rx1 = plaque.x + plaque.w;
    const ry0 = rectY;
    const ry1 = rectY + plaque.h;
    let coveredArea = 0;
    let highestBlockingTopY = Number.POSITIVE_INFINITY;
    let hitByDetailCard = false;

    for (let i = 0; i < occluders.length; i++) {
      const occ = occluders[i]!;
      if (occ.kind !== "detail_card") {
        if (occ.territoryKey === plaque.tid) continue;
        // Smaller camera depth = closer to the viewer; only strictly closer foreground items occlude.
        if (occ.depth >= plaque.plaqueDepth - 10) continue;
      }
      const pad = occ.kind === "detail_card" ? 2 : 0;
      const ox0 = occ.x - pad;
      const ox1 = occ.x + occ.w + pad;
      if (ox1 <= rx0 || ox0 >= rx1) continue;
      const oy0 = occ.y - pad;
      const oy1 = occ.y + occ.h + pad;
      if (oy1 <= ry0 || oy0 >= ry1) continue;

      const interW = Math.min(rx1, ox1) - Math.max(rx0, ox0);
      const interH = Math.min(ry1, oy1) - Math.max(ry0, oy0);
      if (interW <= 0 || interH <= 0) continue;
      coveredArea += interW * interH;
      if (oy0 < highestBlockingTopY) {
        highestBlockingTopY = oy0;
      }
      if (occ.kind === "detail_card") {
        hitByDetailCard = true;
      }
    }

    return {
      coverRatio: Math.min(1, coveredArea / plaqueArea),
      highestBlockingTopY,
      hitByDetailCard,
    };
  };

  const base = measureOcclusion(plaque.y);
  if (base.coverRatio < 0.04) {
    return { occluded: false, liftWorldY: 0, coverRatio: base.coverRatio };
  }

  // Try a gentle upward lift to clear mild edge grazes (or keep a hovered cluster clear of sculptures)
  if (
    Number.isFinite(base.highestBlockingTopY) &&
    (base.coverRatio < 0.36 || (plaque.isClusterFocused && !base.hitByDetailCard))
  ) {
    const neededLift = plaque.y + plaque.h - (base.highestBlockingTopY - 4 * depthScale);
    if (neededLift > 0 && neededLift <= maxLift) {
      const shifted = measureOcclusion(plaque.y - neededLift);
      if (shifted.coverRatio < 0.08) {
        return {
          occluded: false,
          liftWorldY: neededLift,
          coverRatio: base.coverRatio,
        };
      }
    }
  }

  // Explicitly hovered cluster stays visible above unrelated sculptures, but still yields to expanded detail cards
  if (plaque.isClusterFocused && !base.hitByDetailCard) {
    const clampedLift = Number.isFinite(base.highestBlockingTopY)
      ? Math.max(0, Math.min(maxLift, plaque.y + plaque.h - (base.highestBlockingTopY - 4 * depthScale)))
      : 0;
    return {
      occluded: false,
      liftWorldY: clampedLift,
      coverRatio: base.coverRatio,
    };
  }

  return {
    occluded: true,
    liftWorldY: 0,
    coverRatio: base.coverRatio,
  };
}

/** Shifts a caption layout vertically by `deltaY` (negative = upward) so draw and hit-test stay synced. */
export function offsetTerritoryCaptionLayoutY(
  layout: TerritoryCaptionLayout3D,
  deltaY: number,
): TerritoryCaptionLayout3D {
  if (!Number.isFinite(deltaY) || Math.abs(deltaY) < 1e-4) return layout;
  return {
    ...layout,
    originY: layout.originY + deltaY,
    headerWy: layout.headerWy + deltaY,
    plaqueBottomY: layout.plaqueBottomY + deltaY,
  };
}

export interface VolumetricCaptionCandidate3D {
  tid: string;
  title: string;
  nodeCount: number;
  depthScale: number;
  centerDepth: number;
  centerDist: number;
  focusAlpha: number;
  isActiveDoc: boolean;
  isDimmed: boolean;
  /** True when hovered, dragged, or containing a hovered/focused/spotlighted node (always visible). */
  isPinned: boolean;
  headerWx: number;
  headerWy: number;
  headerWw: number;
  headerWh: number;
}

export interface VolumetricCaptionVisibilityPlan3D {
  visible: boolean;
  isLandmark: boolean;
  absorbedCount: number;
  absorbedTitles: string[];
}

/**
 * Pure deterministic volumetric 3D cluster title declutter & far-distance aggregation planner:
 * - Interactive / pinned clusters (`isPinned`) are always visible and never suppressed.
 * - Overlapping screen-space plaques suppress the lower-priority neighbor and roll it into the
 *   foreground plaque's `+N` cluster aggregate count.
 * - At mid/far zoom (`zoom < 0.72`), caps secondary cluster titles to foreground/largest landmarks,
 *   folding nearby suppressed clusters into their closest visible landmark so galaxy view stays clean.
 */
export function planVolumetricTerritoryCaptions3D(
  candidates: ReadonlyArray<VolumetricCaptionCandidate3D>,
  options: {
    zoom: number;
    previousVisibleMap?: ReadonlyMap<string, number>;
    visibilityKeyPrefix?: string;
  },
): Map<string, VolumetricCaptionVisibilityPlan3D> {
  const result = new Map<string, VolumetricCaptionVisibilityPlan3D>();
  if (candidates.length === 0) return result;

  const zoom = Math.max(0.1, Number.isFinite(options.zoom) ? options.zoom : 1.0);
  const keyPrefix = options.visibilityKeyPrefix ?? "3d::vol-vis::";
  const prevMap = options.previousVisibleMap;

  const maxSecondary =
    zoom >= 0.72 ? Number.POSITIVE_INFINITY : zoom >= 0.5 ? 10 : zoom >= 0.32 ? 6 : 4;
  const screenGapPx = zoom < 0.5 ? 12 : zoom < 0.72 ? 8 : 4;
  const padX = screenGapPx / Math.max(0.15, zoom);
  const padY = (screenGapPx * 0.65) / Math.max(0.15, zoom);
  const aggregateRadiusWorld = 240 / Math.max(0.2, zoom);

  const ranked = candidates
    .map((c) => {
      const tier = c.isPinned
        ? 3
        : c.isActiveDoc || c.focusAlpha > 0.55
          ? 2
          : !c.isDimmed
            ? 1
            : 0;
      const prevVis = prevMap?.get(`${keyPrefix}${c.tid}`) ?? 0;
      const hysteresisBonus = prevVis > 0.5 ? 2.5 : 0;
      const score =
        c.nodeCount * 2.4 +
        c.depthScale * 18 -
        Math.min(4000, c.centerDist) * 0.006 +
        hysteresisBonus;
      return { c, tier, score };
    })
    .sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      if (Math.abs(b.score - a.score) > 1e-4) return b.score - a.score;
      return a.c.tid.localeCompare(b.c.tid);
    });

  interface AcceptedEntry {
    c: VolumetricCaptionCandidate3D;
    plan: VolumetricCaptionVisibilityPlan3D;
    cx: number;
    cy: number;
  }
  const accepted: AcceptedEntry[] = [];
  let acceptedSecondaryCount = 0;

  const boxesOverlap = (a: VolumetricCaptionCandidate3D, b: VolumetricCaptionCandidate3D) =>
    a.headerWx - padX < b.headerWx + b.headerWw &&
    a.headerWx + a.headerWw + padX > b.headerWx &&
    a.headerWy - padY < b.headerWy + b.headerWh &&
    a.headerWy + a.headerWh + padY > b.headerWy;

  for (const { c, tier } of ranked) {
    const cx = c.headerWx + c.headerWw * 0.5;
    const cy = c.headerWy + c.headerWh * 0.5;

    if (tier === 3) {
      const plan: VolumetricCaptionVisibilityPlan3D = {
        visible: true,
        isLandmark: true,
        absorbedCount: 0,
        absorbedTitles: [],
      };
      result.set(c.tid, plan);
      accepted.push({ c, plan, cx, cy });
      continue;
    }

    // Check screen-space collision against higher-priority already-accepted plaques
    let overlappingWinner: AcceptedEntry | null = null;
    for (let i = 0; i < accepted.length; i++) {
      const acc = accepted[i]!;
      if (boxesOverlap(c, acc.c)) {
        overlappingWinner = acc;
        break;
      }
    }
    if (overlappingWinner && (tier < 2 || overlappingWinner.c.isPinned)) {
      overlappingWinner.plan.absorbedCount += 1;
      overlappingWinner.plan.absorbedTitles.push(c.title);
      result.set(c.tid, {
        visible: false,
        isLandmark: false,
        absorbedCount: 0,
        absorbedTitles: [],
      });
      continue;
    }

    // Far-distance decluttering for non-pinned secondary clusters
    const isFarDimmed = c.isDimmed && zoom < 0.55;
    const isFarBackgroundSecondary =
      tier <= 1 && zoom < 0.48 && c.depthScale < 0.88 && acceptedSecondaryCount >= 3;
    const exceedsBudget = tier <= 1 && acceptedSecondaryCount >= maxSecondary;
    if (isFarDimmed || isFarBackgroundSecondary || exceedsBudget) {
      // Fold into nearest visible landmark if spatially adjacent in screen-projected world space
      let nearest: AcceptedEntry | null = null;
      let nearestDist = aggregateRadiusWorld;
      for (let i = 0; i < accepted.length; i++) {
        const acc = accepted[i]!;
        const d = Math.hypot(cx - acc.cx, cy - acc.cy);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = acc;
        }
      }
      if (nearest) {
        nearest.plan.absorbedCount += 1;
        nearest.plan.absorbedTitles.push(c.title);
      }
      result.set(c.tid, {
        visible: false,
        isLandmark: false,
        absorbedCount: 0,
        absorbedTitles: [],
      });
      continue;
    }

    if (tier <= 1) {
      acceptedSecondaryCount += 1;
    }
    const plan: VolumetricCaptionVisibilityPlan3D = {
      visible: true,
      isLandmark: tier >= 2 || zoom < 0.55,
      absorbedCount: 0,
      absorbedTitles: [],
    };
    result.set(c.tid, plan);
    accepted.push({ c, plan, cx, cy });
  }

  return result;
}

export interface TerritoryCaptionLayout3D {
  hdrMinX: number;
  hdrMinY: number;
  hdrW: number;
  hdrH: number;
  maxTitleW: number;
  fittedTitle: string;
  titleW: number;
  /** Compact `CASE` / `PRINCIPLE` badge shown inside 3D volumetric plaques (`""` in planar 2.5D). */
  tierBadgeLabel: string;
  tierBadgeX: number;
  tierBadgeW: number;
  titleStartX: number;
  badgeText: string;
  /** Non-empty (`"+N"`) when a volumetric 3D plaque aggregates overlapping/distant cluster titles. */
  extraCountBadge: string;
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
  /** Bottom-center world-canvas point of the minimal floating crown plaque (stemless). */
  plaqueCenterX: number;
  plaqueBottomY: number;
  /** Camera-space 3D depth of the volumetric crown anchor (smaller = closer to viewer). */
  plaqueDepth: number;
}

// Caption fonts and widths are in logical world units. Changes to camera
// zoom, projection and depth never require measuring the same title again.
type PlaqueMetrics = { badgeW: number; tierTextW: number; titleW: number; fittedTitle: string };
let plaqueMeasurements = new WeakMap<CanvasRenderingContext2D, Map<string, PlaqueMetrics>>();
if (typeof document !== "undefined") {
  document.fonts?.addEventListener?.("loadingdone", () => {
    plaqueMeasurements = new WeakMap();
  });
}

function measurePlaque(
  ctx: CanvasRenderingContext2D, tier: string, badge: string, title: string, maxTitleW: number,
): PlaqueMetrics {
  let cache = plaqueMeasurements.get(ctx);
  if (!cache) plaqueMeasurements.set(ctx, cache = new Map());
  const key = `${tier}|${badge}|${maxTitleW}|${title}`;
  const previous = cache.get(key);
  if (previous) return previous;
  ctx.save();
  let tierTextW = 0;
  if (tier) {
    ctx.font = CAPTION_FONT_TIER_3D;
    tierTextW = ctx.measureText(tier).width;
  }
  ctx.font = CAPTION_FONT_BADGE_3D;
  const badgeW = ctx.measureText(badge).width;
  ctx.font = CAPTION_FONT_TITLE_3D;
  const fittedTitle = truncateTextToWidth(ctx, title, maxTitleW);
  const titleW = ctx.measureText(fittedTitle).width;
  ctx.restore();
  const result = { tierTextW, badgeW, fittedTitle, titleW };
  if (cache.size >= 2048) cache.clear();
  cache.set(key, result);
  return result;
}

export interface TerritoryCaptionLayoutOptions3D {
  baseZ?: number;
  billboard?: boolean;
  /** Continuous blend `[0..1]` from planar 2.5D slab engraving (`0`) to centered volumetric 3D crown (`1`). */
  volumetricMix?: number;
  /** Territory document tier used to render the compact `CASE` / `PRINCIPLE` badge in volumetric 3D. */
  kind?: string;
  /** Optional cluster aggregation suffix (e.g. `"+2"`) appended when overlapping distant titles merge. */
  extraCountBadge?: string;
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
 * - In 3D volumetric space (`volumetricMix = 1`): centers a stemless, screen-facing frosted crown plaque
 *   with a compact `CASE` / `PRINCIPLE` tier badge directly above the cluster's 3D silhouette.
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
  const isVolumetric = volMix > 0.5;

  const tierBadgeLabel = isVolumetric
    ? options?.kind === "principle"
      ? "PRINCIPLE"
      : "CASE"
    : "";
  const extraCountBadge = options?.extraCountBadge?.trim() ?? "";
  const badgeText = extraCountBadge ? `${nodeCount} ${extraCountBadge}` : `${nodeCount}`;
  const maxTitleW = isVolumetric
    ? Math.min(200, Math.max(108, hdrW - 56))
    : Math.max(60, hdrW - 64);
  const { tierTextW, badgeW, titleW, fittedTitle } = ctx
    ? measurePlaque(ctx, tierBadgeLabel, badgeText, title, maxTitleW)
    : {
        tierTextW: tierBadgeLabel.length * 5.5, badgeW: Math.max(18, badgeText.length * 6.2),
        fittedTitle: title, titleW: Math.min(maxTitleW, Math.max(24, title.length * 9)),
      };
  const tierBadgeX = tierBadgeLabel ? TIER_BADGE_LOCAL_X : 0;
  const tierBadgeW = tierBadgeLabel ? Math.ceil(tierTextW + 9) : 0;
  const titleStartX = tierBadgeLabel ? tierBadgeX + tierBadgeW + 6 : 13;
  const pillW = isVolumetric
    ? Math.min(
        maxTitleW + tierBadgeW + badgeW + 40,
        Math.max(76, Math.ceil(titleStartX - PILL_LOCAL_X + titleW + 6 + badgeW + 8)),
      )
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

  // 2) Volumetric 3D minimal stemless crown plaque basis with gentle perspective scaling & clearance
  let bbOriginX = planarOriginX;
  let bbOriginY = planarOriginY;
  let depthScale = 1.0;
  let depthAlpha = 1.0;
  let plaqueDepth = 0;
  let crownWorldX = options?.anchorX ?? (minX + maxX) * 0.5;
  let crownWorldY = options?.anchorY ?? minY + 16;
  const crownWorldZ = options?.baseZ ?? 46;

  if (smoothVol > 0.001) {
    if (options?.anchorX === undefined && options?.billboard && options?.volumetricMix === undefined) {
      crownWorldX = (minX + maxX) * 0.5;
      crownWorldY = minY + 16;
    }
    const pCrown = rig.projectPoint(crownWorldX, crownWorldY, crownWorldZ);
    plaqueDepth = pCrown.depth;
    depthScale = Math.max(0.80, Math.min(1.15, 1.0 + (pCrown.scale - 1.0) * 0.34));
    depthAlpha = Math.max(0.58, Math.min(1.0, 0.84 + (pCrown.scale - 1.0) * 0.55));

    const crownScreenY =
      options?.clusterTopScreenY !== undefined && Number.isFinite(options.clusterTopScreenY)
        ? Math.min(pCrown.y, options.clusterTopScreenY - 12 * depthScale)
        : pCrown.y;

    bbOriginX = pCrown.x - localCenterX * depthScale;
    bbOriginY = crownScreenY - (PILL_LOCAL_Y + PILL_LOCAL_H) * depthScale;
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

  const plaqueCenterX = originX + tx * localCenterX + bx * (PILL_LOCAL_Y + PILL_LOCAL_H);
  const plaqueBottomY = originY + ty * localCenterX + by * (PILL_LOCAL_Y + PILL_LOCAL_H);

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
    tierBadgeLabel,
    tierBadgeX,
    tierBadgeW,
    titleStartX,
    badgeText,
    extraCountBadge,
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
    plaqueCenterX,
    plaqueBottomY,
    plaqueDepth,
  };
}

/**
 * Architectural territory title for both 2.5D tabletop slabs (tilted planar engraving with an exact
 * affine-tilted hover pill) and 3D volumetric space (minimal stemless frosted crown plaque with
 * compact `CASE` / `PRINCIPLE` tier badge and far-distance declutter/aggregation).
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
  visibilityAlpha = 1.0,
) {
  const reducedAlpha = lodAlphas ? lodAlphas.reducedAlpha : 1.0;
  const fullAlpha = lodAlphas ? lodAlphas.fullAlpha : 1.0;
  const clampedVis = clamp01(visibilityAlpha);
  if (reducedAlpha <= 0.01 || clampedVis <= 0.01) return;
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
      { kind: info.kind },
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
    (restAlphaBase + (hoveredAlphaTarget - restAlphaBase) * smoothHover) *
    reducedAlpha *
    clampedVis;
  if (baseAlpha <= 0.005) return;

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
  const mutedInkBase = frame.theme.tokens["ink.muted"] || "#A1A1AA";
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

  const showTierBadge = layout.tierBadgeW > 0 && layout.tierBadgeLabel.length > 0;
  const tierFillColor = isDimmed
    ? "rgba(148, 163, 184, 0.08)"
    : isPrinciple
      ? hexToRgba(dotColor, 0.18 + smoothHover * 0.08)
      : `rgba(255, 255, 255, ${(0.075 + smoothHover * 0.045).toFixed(3)})`;
  const tierInkHex = isDimmed
    ? "#64748B"
    : isPrinciple
      ? dotColor
      : smoothHover > 0.02
        ? lerpHexColor(mutedInkBase, primaryInkBase, smoothHover)
        : mutedInkBase;

  const secondaryBadgeText =
    fullAlpha > 0.01
      ? layout.badgeText
      : layout.extraCountBadge
        ? layout.extraCountBadge
        : undefined;
  const secondaryBadgeAlpha =
    fullAlpha > 0.01
      ? baseAlpha * fullAlpha * badgeAlphaMul
      : layout.extraCountBadge
        ? baseAlpha * badgeAlphaMul
        : 0;

  const gl = getActiveCanvasGlRuntime()?.getGlContext() ?? null;
  if (gl) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const bucket = resolveTextZoomBucket(wb.zoom, dpr);

    // 1) Affine-tilted hover pill (2.5D) or stemless frosted crown plaque (3D volumetric)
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

    // 2) Foreshortened planar dot in exact caption basis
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

    // 3) Compact borderless `CASE` / `PRINCIPLE` tier badge inside volumetric 3D plaques
    if (showTierBadge) {
      sharedCanvasGlyphPass.enqueueAffineRoundedRect({
        originX:
          layout.originX + layout.tx * layout.tierBadgeX + layout.bx * TIER_BADGE_LOCAL_Y,
        originY:
          layout.originY + layout.ty * layout.tierBadgeX + layout.by * TIER_BADGE_LOCAL_Y,
        tx: layout.tx,
        ty: layout.ty,
        bx: layout.bx,
        by: layout.by,
        localW: layout.tierBadgeW,
        localH: TIER_BADGE_LOCAL_H,
        radius: TIER_BADGE_LOCAL_RADIUS,
        fillColor: tierFillColor,
        alpha: baseAlpha,
      });
      const tierLookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
        text: layout.tierBadgeLabel,
        font: CAPTION_FONT_TIER_3D,
        fontSizePx: 9,
        maxWidth: layout.tierBadgeW,
        maxLines: 1,
        bucket,
      });
      const tierTextLocalX = layout.tierBadgeX + 4.5 - 1;
      const tierTextLocalY = 7;
      sharedCanvasGlyphPass.enqueueAffineGlyph({
        originX:
          layout.originX + layout.tx * tierTextLocalX + layout.bx * tierTextLocalY,
        originY:
          layout.originY + layout.ty * tierTextLocalX + layout.by * tierTextLocalY,
        axisXx: layout.tx * tierLookup.logicalW,
        axisXy: layout.ty * tierLookup.logicalW,
        axisYx: layout.bx * tierLookup.logicalH,
        axisYy: layout.by * tierLookup.logicalH,
        lookup: tierLookup,
        primaryHex: tierInkHex,
        primaryAlpha: baseAlpha,
      });
    }

    // 4) Affine title + node-count / cluster-aggregate badge glyphs
    const lookup = sharedCanvasTextAtlas.getOrRasterizeBlock(gl, ctx, {
      text: layout.fittedTitle,
      font: CAPTION_FONT_TITLE_3D,
      fontSizePx: 12,
      maxWidth: Math.max(48, layout.titleW + layout.badgeW + 18),
      maxLines: 1,
      bucket,
      secondaryText: secondaryBadgeText,
      secondaryFont: CAPTION_FONT_BADGE_3D,
      secondaryOffsetX: 1 + 6 + layout.titleW,
      secondaryOffsetY: 11.5,
    });
    const localX = layout.titleStartX - 1;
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
      secondaryAlpha: secondaryBadgeAlpha,
    });
    return;
  }

  // Canvas 2D fallback (visual parity with WebGL2 path)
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

  if (showTierBadge) {
    ctx.save();
    ctx.shadowBlur = 0;
    drawRoundedRect(
      ctx,
      layout.tierBadgeX,
      TIER_BADGE_LOCAL_Y,
      layout.tierBadgeW,
      TIER_BADGE_LOCAL_H,
      TIER_BADGE_LOCAL_RADIUS,
    );
    ctx.fillStyle = tierFillColor;
    ctx.fill();
    ctx.fillStyle = tierInkHex;
    ctx.font = CAPTION_FONT_TIER_3D;
    ctx.fillText(layout.tierBadgeLabel, layout.tierBadgeX + 4.5, 16.0);
    ctx.restore();
  }

  ctx.fillStyle = titleHex;
  ctx.font = CAPTION_FONT_TITLE_3D;
  ctx.fillText(layout.fittedTitle, layout.titleStartX, 17);

  if (secondaryBadgeText && secondaryBadgeAlpha > 0.005) {
    ctx.globalAlpha = secondaryBadgeAlpha;
    ctx.fillStyle = badgeHex;
    ctx.font = CAPTION_FONT_BADGE_3D;
    ctx.fillText(secondaryBadgeText, layout.titleStartX + 6 + layout.titleW, 16.5);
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
    tierBadgeLabel: "",
    tierBadgeX: 0,
    tierBadgeW: 0,
    titleStartX: 13,
    badgeText,
    extraCountBadge: "",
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
    plaqueCenterX: originX,
    plaqueBottomY: originY,
    plaqueDepth: 0,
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
