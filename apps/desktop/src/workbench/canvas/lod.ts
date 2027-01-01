// Zoom-based level-of-detail (LOD) tiers and 0.15s smooth cross-fade alphas (T1.3).

export type CanvasLodTier = "full" | "reduced" | "minimal";

export interface LodDetailAlphas {
  tier: CanvasLodTier;
  /** Alpha in `[0, 1]` for reduced-tier details (header text, pill placeholder bar). `0` in minimal. */
  reducedAlpha: number;
  /** Alpha in `[0, 1]` for full-tier details (body text, badges, ports, full caption text). `0` in reduced/minimal. */
  fullAlpha: number;
}

/** Duration in seconds for smooth alpha transitions between LOD tiers (canvas.md §9.5). */
export const LOD_FADE_DURATION_SEC = 0.15;

export function isDenseCanvasScene(nodeCount: number, edgeCount: number): boolean {
  return nodeCount >= 1000 || edgeCount >= 2000;
}

/** Apply motion LOD only to dense 3D views. Culling and picking stay unchanged. */
export function useDenseMotionLod(moving: boolean, nodeCount: number, edgeCount: number): boolean {
  return moving && isDenseCanvasScene(nodeCount, edgeCount);
}

const lodAlphaStateByKey = new Map<string, { reducedAlpha: number; fullAlpha: number }>();

/** Resets cached LOD transition alphas (used by tests and project switches). */
export function resetLodAlphaState() {
  lodAlphaStateByKey.clear();
}

/**
 * Resolves the 2D workflow card LOD tier from `zoom`, `restCardW`, and emphasis state (canvas.md §9.5):
 * - Highlighted, selected, hovered, or expanding (`expandMix > 0.01`) cards always return `"full"`.
 * - `screenWidth >= 120px`: `"full"` (ports, category band, 2-line preview, badges, footer).
 * - `48px <= screenWidth < 120px`: `"reduced"` (title row, no ports or footer badges).
 * - `screenWidth < 48px`: `"minimal"` (rounded rect block + status colour only, no text).
 */
export function resolve2DCardLodTier(
  zoom: number,
  restCardW = 228,
  isHighlightedOrExpanding = false,
): CanvasLodTier {
  if (isHighlightedOrExpanding) return "full";
  const screenWidth = Math.max(0, zoom) * Math.max(120, restCardW);
  if (screenWidth >= 120) return "full";
  if (screenWidth >= 48) return "reduced";
  return "minimal";
}

/**
 * Resolves the 3D node caption pill LOD tier from `zoom`, `nodeWeight`, and emphasis state (canvas.md §9.5):
 * - Highlighted, selected, hovered, or expanding (`expandMix > 0.01`) nodes always return `"full"`.
 * - `screenFontPx >= 7.0px`: `"full"` (pill + 1-line title + what-if badge).
 * - `5.0px <= screenFontPx < 7.0px`: `"reduced"` (compact pill + greyed bar placeholder, no text).
 * - `screenFontPx < 5.0px`: `"minimal"` (not drawn).
 */
export function resolve3DCaptionLodTier(
  zoom: number,
  nodeWeight = 0,
  isHighlightedOrExpanding = false,
): CanvasLodTier {
  if (isHighlightedOrExpanding) return "full";
  const baseFontPx = 10.3 + Math.max(0, Math.min(1, nodeWeight)) * 0.8;
  const screenFontPx = Math.max(0, zoom) * baseFontPx;
  if (screenFontPx >= 7.0) return "full";
  if (screenFontPx >= 5.0) return "reduced";
  return "minimal";
}

/**
 * Resolves the edge LOD tier from `zoom` and highlight state (canvas.md §9.5):
 * - Highlighted (`smoothHighlight > 0.22`), selected, or hovered edges always return `"full"`.
 * - `zoom >= 0.68`: `"full"` (ribbon + aura + core + chevron + particles).
 * - `0.35 <= zoom < 0.68`: `"reduced"` (no aura/ribbon; particles only on highlighted edges).
 * - `zoom < 0.35`: `"minimal"` for large scenes, or `"reduced"` for compact scenes up to 256
 *   edges so fit-to-view projects retain readable bundle structure.
 */
export function resolveEdgeLodTier(
  zoom: number,
  isHighlighted = false,
  sceneEdgeCount = Number.POSITIVE_INFINITY,
): CanvasLodTier {
  if (isHighlighted) return "full";
  if (zoom >= 0.68) return "full";
  if (zoom >= 0.35) return "reduced";
  // Keep compact projects structurally legible at fit-to-view zoom. Large scenes retain the
  // minimal wire tier so this exception has a bounded cost.
  if (sceneEdgeCount <= 256) return "reduced";
  return "minimal";
}

/**
 * Resolves the territory caption LOD tier from `zoom` and focus/hover state (canvas.md §9.5):
 * - Focused, hovered, or dragged territories always return `"full"`.
 * - `zoom >= 0.55`: `"full"` (badge + title + count badge + chronological time bands).
 * - `0.28 <= zoom < 0.55`: `"reduced"` (title only, no count badge or time bands).
 * - `zoom < 0.28`: `"minimal"` (not drawn).
 */
export function resolveTerritoryCaptionLodTier(
  zoom: number,
  isFocusedOrHovered = false,
): CanvasLodTier {
  if (isFocusedOrHovered) return "full";
  if (zoom >= 0.55) return "full";
  if (zoom >= 0.28) return "reduced";
  return "minimal";
}

/**
 * Steps a `0.15s` smooth alpha fade for `key` toward `tier` so zooming across LOD boundaries never pops.
 */
export function stepLodDetailAlphas(
  key: string,
  tier: CanvasLodTier,
  dtSeconds: number,
  forceInstant = false,
): LodDetailAlphas {
  const targetReduced = tier === "minimal" ? 0.0 : 1.0;
  const targetFull = tier === "full" ? 1.0 : 0.0;
  const prev = lodAlphaStateByKey.get(key);
  if (!prev || forceInstant || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    const next = { reducedAlpha: targetReduced, fullAlpha: targetFull };
    lodAlphaStateByKey.set(key, next);
    return { tier, ...next };
  }
  const maxDelta = Math.min(1.0, Math.max(0.001, dtSeconds) / LOD_FADE_DURATION_SEC);
  const stepToward = (cur: number, target: number) => {
    const diff = target - cur;
    if (Math.abs(diff) <= maxDelta) return target;
    return cur + Math.sign(diff) * maxDelta;
  };
  const reducedAlpha = stepToward(prev.reducedAlpha, targetReduced);
  const fullAlpha = stepToward(prev.fullAlpha, targetFull);
  prev.reducedAlpha = reducedAlpha;
  prev.fullAlpha = fullAlpha;
  return { tier, reducedAlpha, fullAlpha };
}
