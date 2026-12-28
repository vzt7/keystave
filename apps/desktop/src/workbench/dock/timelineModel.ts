// Pure math and state models for the zoomable multi-LOD timeline ruler, sparse labels,
// precision damped scrubbing, milestone navigation, and adaptive playback timing.
import { ZOOM_EPSILON } from "../../cameraRig3d.ts";
import type { TimelineKeyframePoint } from "../core/types.ts";

export type TimelineLodTier = "full" | "compact" | "spectrum";

export interface TimelineViewportState {
  zoom: number;
  panRatio: number;
}

export interface SparseTimelineLabel {
  idx: number;
  label: string;
  leftPct: number;
  isMilestone: boolean;
  isBoundary: boolean;
}

export const TIMELINE_DEFAULT_TRACK_WIDTH_PX = 720;
export const TIMELINE_LOD_FULL_MIN_PX = 108;
export const TIMELINE_LOD_COMPACT_MIN_PX = 42;
export const TIMELINE_TARGET_EXPANDED_COL_PX = 168;
export const TIMELINE_MAX_ZOOM_CAP = 96;
export const TIMELINE_SPARSE_LABEL_MIN_GAP_PX = 72;
export const TIMELINE_PLAYBACK_SPEEDS = [0.25, 0.5, 1.0, 1.5, 2.0, 4.0] as const;

export function formatTimelinePlaybackSpeed(speed: number): string {
  const safe = Number.isFinite(speed) && speed > 0 ? speed : 1.0;
  return Number.isInteger(safe) ? `${safe.toFixed(1)}×` : `${safe}×`;
}

/**
 * Speed-coupled choreography pace factor (`speed^-0.5`, clamped to `[0.55, 2.0]` while playing):
 * slows down camera-follow glide, camera-lead hold, and node materialization/dissolve together
 * (`1.414×` slower at `0.5×`, `2.0×` slower at `0.25×`) so slow-motion gears deliver genuine
 * narrative choreography rather than rapid whips separated by idle pauses.
 */
export function computeTimelineChoreographyPaceFactor(
  playbackSpeed: number,
  isPlaying = true,
): number {
  if (!isPlaying) return 1.0;
  const speed = Math.max(0.25, Number.isFinite(playbackSpeed) ? playbackSpeed : 1.0);
  const raw = Math.pow(speed, -0.5);
  return Math.round(Math.max(0.55, Math.min(2.0, raw)) * 1000) / 1000;
}

export function createInitialTimelineViewportState(): TimelineViewportState {
  return { zoom: 1, panRatio: 0 };
}

/** Maximum zoom factor so even a multi-hundred-day timeline can expand to full L0 cards. */
export function computeTimelineMaxZoom(totalCount: number, viewportWidthPx: number): number {
  if (totalCount <= 1) return 1;
  const safeW = Math.max(180, Number.isFinite(viewportWidthPx) && viewportWidthPx > 0 ? viewportWidthPx : TIMELINE_DEFAULT_TRACK_WIDTH_PX);
  const needed = (totalCount * TIMELINE_TARGET_EXPANDED_COL_PX) / safeW;
  return Math.max(1, Math.min(TIMELINE_MAX_ZOOM_CAP, needed));
}

export function clampTimelineViewport(
  state: TimelineViewportState,
  totalCount: number,
  viewportWidthPx: number,
): TimelineViewportState {
  const maxZoom = computeTimelineMaxZoom(totalCount, viewportWidthPx);
  const rawZoom = Number.isFinite(state.zoom) ? state.zoom : 1;
  const clampedZoom = Math.max(1, Math.min(maxZoom, rawZoom));
  const zoom = clampedZoom < 1.015 ? 1 : clampedZoom;
  if (zoom <= 1) {
    return { zoom: 1, panRatio: 0 };
  }
  const maxPan = Math.max(0, 1 - 1 / zoom);
  const rawPan = Number.isFinite(state.panRatio) ? state.panRatio : 0;
  return {
    zoom,
    panRatio: Math.max(0, Math.min(maxPan, rawPan)),
  };
}

export function computeTimelineColumnWidthPx(
  totalCount: number,
  viewportWidthPx: number,
  zoom = 1,
): number {
  const safeW = Math.max(
    180,
    Number.isFinite(viewportWidthPx) && viewportWidthPx > 0
      ? viewportWidthPx
      : TIMELINE_DEFAULT_TRACK_WIDTH_PX,
  );
  const z = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
  return (safeW * z) / Math.max(1, totalCount);
}

/**
 * Resolves the semantic detail tier from each column's live pixel width:
 * - `full` (>= 108px): date, density bars, and 2-line event summary
 * - `compact` (42..108px): stacked date + density bars (no 1-char-per-line summary wrapping)
 * - `spectrum` (< 42px): high-DPI event histogram, milestone diamonds, and sparse date ruler
 */
export function resolveTimelineLodTier(colWidthPx: number): TimelineLodTier {
  if (colWidthPx >= TIMELINE_LOD_FULL_MIN_PX) return "full";
  if (colWidthPx >= TIMELINE_LOD_COMPACT_MIN_PX) return "compact";
  return "spectrum";
}

export function resolveTimelineTickIndexFromRatio(ratio: number, totalCount: number): number {
  if (totalCount <= 1) return 0;
  const clamped = Math.max(0, Math.min(0.999999, Number.isFinite(ratio) ? ratio : 0));
  return Math.max(0, Math.min(totalCount - 1, Math.floor(clamped * totalCount)));
}

/** Maps a viewport-local pointer ratio `[0, 1)` through `(zoom, panRatio)` to a point index. */
export function resolveTimelineTickIndexFromViewport(
  viewportRatio: number,
  totalCount: number,
  zoom = 1,
  panRatio = 0,
): number {
  if (totalCount <= 1) return 0;
  const clampedVp = Math.max(0, Math.min(0.999999, Number.isFinite(viewportRatio) ? viewportRatio : 0));
  const z = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
  const maxPan = Math.max(0, 1 - 1 / z);
  const pan = Math.max(0, Math.min(maxPan, Number.isFinite(panRatio) ? panRatio : 0));
  return resolveTimelineTickIndexFromRatio(pan + clampedVp / z, totalCount);
}

export function computeTimelineViewportCellGeometryPct(
  idx: number,
  totalCount: number,
  zoom = 1,
  panRatio = 0,
): { leftPct: number; widthPct: number; centerPct: number } {
  if (totalCount <= 0) {
    return { leftPct: 0, widthPct: 100, centerPct: 100 };
  }
  const n = Math.max(1, totalCount);
  const clampedIdx = Math.max(0, Math.min(n - 1, idx));
  const z = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
  const maxPan = Math.max(0, 1 - 1 / z);
  const pan = Math.max(0, Math.min(maxPan, Number.isFinite(panRatio) ? panRatio : 0));
  const leftPct = (clampedIdx / n - pan) * z * 100;
  const widthPct = (z / n) * 100;
  return {
    leftPct,
    widthPct,
    centerPct: leftPct + widthPct * 0.5,
  };
}

export function computeTimelineVisibleIndexRange(
  totalCount: number,
  zoom = 1,
  panRatio = 0,
): { startIdx: number; endIdx: number } {
  if (totalCount <= 0) return { startIdx: 0, endIdx: -1 };
  const z = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
  if (z <= 1.001) {
    return { startIdx: 0, endIdx: totalCount - 1 };
  }
  const maxPan = Math.max(0, 1 - 1 / z);
  const pan = Math.max(0, Math.min(maxPan, Number.isFinite(panRatio) ? panRatio : 0));
  const startIdx = Math.max(0, Math.floor(pan * totalCount) - 1);
  const endIdx = Math.min(totalCount - 1, Math.ceil((pan + 1 / z) * totalCount));
  return { startIdx, endIdx: Math.max(startIdx, endIdx) };
}

/**
 * Cursor-anchored wheel zoom (vertical scroll / trackpad pinch) and horizontal pan
 * (two-finger horizontal swipe or Shift+wheel).
 */
export function stepTimelineWheelViewport(
  state: TimelineViewportState,
  input: {
    deltaX: number;
    deltaY: number;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    anchorViewportRatio: number;
    totalCount: number;
    viewportWidthPx: number;
  },
): TimelineViewportState {
  const safeW = Math.max(
    180,
    Number.isFinite(input.viewportWidthPx) && input.viewportWidthPx > 0
      ? input.viewportWidthPx
      : TIMELINE_DEFAULT_TRACK_WIDTH_PX,
  );
  const current = clampTimelineViewport(state, input.totalCount, safeW);
  const isHorizontalPan =
    !input.ctrlKey &&
    (Math.abs(input.deltaX) > Math.abs(input.deltaY) ||
      (Boolean(input.shiftKey) && Math.abs(input.deltaY) > 0));

  if (isHorizontalPan) {
    if (current.zoom <= 1.001) return { zoom: 1, panRatio: 0 };
    const deltaPx =
      Math.abs(input.deltaX) > Math.abs(input.deltaY) ? input.deltaX : input.deltaY;
    const nextPan = current.panRatio + deltaPx / (safeW * current.zoom);
    return clampTimelineViewport({ zoom: current.zoom, panRatio: nextPan }, input.totalCount, safeW);
  }

  if (!Number.isFinite(input.deltaY) || input.deltaY === 0) {
    return current;
  }

  const maxZoom = computeTimelineMaxZoom(input.totalCount, safeW);
  if (maxZoom <= 1.001) {
    return { zoom: 1, panRatio: 0 };
  }

  const anchor = Math.max(
    0,
    Math.min(1, Number.isFinite(input.anchorViewportRatio) ? input.anchorViewportRatio : 0.5),
  );
  const worldAnchor = current.panRatio + anchor / current.zoom;
  const sensitivity = input.ctrlKey ? 0.0085 : 0.0028;
  const clampedDelta = Math.max(-180, Math.min(180, input.deltaY));
  const rawZoom = current.zoom * Math.exp(-clampedDelta * sensitivity);
  const nextZoom = rawZoom < 1.02 ? 1 : Math.min(maxZoom, rawZoom);
  if (nextZoom <= 1) {
    return { zoom: 1, panRatio: 0 };
  }
  const nextPan = worldAnchor - anchor / nextZoom;
  return clampTimelineViewport({ zoom: nextZoom, panRatio: nextPan }, input.totalCount, safeW);
}

/** Shifts `panRatio` minimally so `idx` remains visible inside a zoomed viewport during stepping/playback. */
export function ensureTimelineIndexVisible(
  state: TimelineViewportState,
  idx: number,
  totalCount: number,
  viewportWidthPx: number,
): TimelineViewportState {
  const current = clampTimelineViewport(state, totalCount, viewportWidthPx);
  if (current.zoom <= 1.001 || totalCount <= 1) {
    return { zoom: 1, panRatio: 0 };
  }
  const clampedIdx = Math.max(0, Math.min(totalCount - 1, idx));
  const span = 1 / current.zoom;
  const cellStart = clampedIdx / totalCount;
  const cellEnd = (clampedIdx + 1) / totalCount;
  const margin = Math.min(span * 0.1, 0.5 / totalCount);

  let nextPan = current.panRatio;
  if (cellStart - margin < current.panRatio) {
    nextPan = cellStart - margin;
  } else if (cellEnd + margin > current.panRatio + span) {
    nextPan = cellEnd + margin - span;
  }
  return clampTimelineViewport({ zoom: current.zoom, panRatio: nextPan }, totalCount, viewportWidthPx);
}

/**
 * Shift+drag precision damped scrubbing: guarantees at least `14px` of pointer travel per index step
 * even when columns are `1..3px` wide in overview mode.
 */
export function computeFineScrubIndex(
  anchorIdx: number,
  deltaClientX: number,
  colWidthPx: number,
  totalCount: number,
): number {
  if (totalCount <= 1) return 0;
  const safeColW = Number.isFinite(colWidthPx) && colWidthPx > 0 ? colWidthPx : 4;
  const stepPx = Math.max(14, safeColW * 2.6);
  const deltaSteps = Math.round((Number.isFinite(deltaClientX) ? deltaClientX : 0) / stepPx);
  return Math.max(0, Math.min(totalCount - 1, anchorIdx + deltaSteps));
}

/** Pivotal inflection points: endpoints (`0` and `LIVE`) or days with decisions / falsifications. */
export function isTimelineMilestonePoint(
  pt: Pick<TimelineKeyframePoint, "date" | "decisionCount" | "falsifiedCount"> | undefined,
  idx: number,
  totalCount: number,
): boolean {
  if (!pt || totalCount <= 0) return false;
  if (idx <= 0 || idx >= totalCount - 1 || pt.date === null) return true;
  return pt.falsifiedCount > 0 || pt.decisionCount > 0;
}

/** Counts dated slices that carry at least one decision or falsification (actual turning points). */
export function countTimelineMilestones(
  points: readonly Pick<TimelineKeyframePoint, "date" | "decisionCount" | "falsifiedCount">[],
): number {
  let count = 0;
  for (const pt of points) {
    if (pt.date !== null && (pt.falsifiedCount > 0 || pt.decisionCount > 0)) {
      count += 1;
    }
  }
  return count;
}

export function findAdjacentTimelineMilestoneIndex(
  points: readonly Pick<TimelineKeyframePoint, "date" | "decisionCount" | "falsifiedCount">[],
  currentIdx: number,
  direction: -1 | 1,
): number {
  const n = points.length;
  if (n <= 1) return 0;
  const start = Math.max(0, Math.min(n - 1, currentIdx));
  for (let i = start + direction; i >= 0 && i < n; i += direction) {
    if (isTimelineMilestonePoint(points[i], i, n)) {
      return i;
    }
  }
  return direction < 0 ? 0 : n - 1;
}

/**
 * Choreography-coupled playback dwell timing:
 * - Sparse timelines (`<= 10` slices) or `keyframesOnly`: `2200ms / speed` (`2700ms / speed` on
 *   pivotal decision/falsification slices), giving `4.4s–5.4s` at `0.5×` and `8.8s–10.8s` at `0.25×`.
 * - Dense timelines with `followCamera` ON: never drops below `1550ms / speed` (`~2250ms / speed`
 *   on pivots) plus a camera-travel allowance so the camera glide + node emergence + reading pause
 *   complete calmly without ever cutting off mid-pan.
 * - Dense timelines with `followCamera` OFF (static overview): floors quiet days at `720ms / speed`
 *   and pivots at `~1330ms+ / speed` instead of strobing at `160ms`.
 */
export function computeTimelinePlaybackStepDelayMs(
  points: readonly Pick<TimelineKeyframePoint, "date" | "decisionCount" | "falsifiedCount">[],
  currentIdx: number,
  playbackSpeed: number,
  keyframesOnly = false,
  followCamera = false,
  leadDelaySec = 0,
): number {
  const n = points.length;
  const speed = Math.max(0.25, Number.isFinite(playbackSpeed) ? playbackSpeed : 1);
  const pt = points[currentIdx];
  const isPivotDay = Boolean(
    pt && pt.date !== null && (pt.falsifiedCount > 0 || pt.decisionCount > 0),
  );
  const leadBonusMs =
    Number.isFinite(leadDelaySec) && leadDelaySec > 0
      ? Math.round(Math.min(0.85, leadDelaySec) * 950)
      : 0;

  if (n <= 10 || keyframesOnly) {
    const sparseBaseMs = (isPivotDay ? 2700 : 2200) + leadBonusMs;
    return Math.max(120, Math.round(sparseBaseMs / speed));
  }

  if (followCamera) {
    const followBaseMs = Math.max(1550, Math.min(2200, Math.round(28000 / n)));
    const weightedFollowMs =
      (isPivotDay ? Math.round(followBaseMs * 1.45) : followBaseMs) + leadBonusMs;
    return Math.max(180, Math.round(weightedFollowMs / speed));
  }

  const baseMs = Math.max(720, Math.min(2000, Math.round(24000 / n)));
  const weightedMs = isPivotDay ? Math.min(2500, Math.round(baseMs * 1.85)) : baseMs;
  return Math.max(120, Math.round(weightedMs / speed));
}

export interface TimelineCameraLeadInput {
  panX: number;
  panY: number;
  targetPanX: number;
  targetPanY: number;
  zoom: number;
  targetZoom: number;
  playbackStepDelayMs?: number | null;
  continuousScrub?: boolean;
  paceFactor?: number;
}

/**
 * Computes the camera-lead hold (`0s` or `[0.04s .. 0.84s]`) so the camera glide arrives
 * perceptibly ahead of node appearance, disappearance, or status transitions when camera-follow is on:
 * - Returns `0` when the camera barely moves (`travelMetric < 10px`), avoiding artificial delay.
 * - Scales `0.24s .. 0.42s` at `1×` across `10px .. 420px` of combined pan + log-zoom travel,
 *   multiplied by `paceFactor` (`~0.34s .. 0.59s` at `0.5×`, `0.48s .. 0.84s` at `0.25×`).
 * - Caps at `0.07s` during continuous pointer scrubbing and `<= 36%` of active playback dwell.
 */
export function computeTimelineCameraLeadDelaySec(input: TimelineCameraLeadInput): number {
  const dx =
    (Number.isFinite(input.targetPanX) ? input.targetPanX : 0) -
    (Number.isFinite(input.panX) ? input.panX : 0);
  const dy =
    (Number.isFinite(input.targetPanY) ? input.targetPanY : 0) -
    (Number.isFinite(input.panY) ? input.panY : 0);
  const panDist = Math.hypot(dx, dy);
  const z0 = Math.max(ZOOM_EPSILON, Number.isFinite(input.zoom) ? input.zoom : 1);
  const z1 = Math.max(ZOOM_EPSILON, Number.isFinite(input.targetZoom) ? input.targetZoom : z0);
  const zoomDistPx = Math.abs(Math.log(z1 / z0)) * 380;
  const travelMetric = panDist + zoomDistPx;
  if (travelMetric < 10) {
    return 0;
  }
  const pace =
    typeof input.paceFactor === "number" && Number.isFinite(input.paceFactor) && input.paceFactor > 0
      ? Math.max(0.55, Math.min(2.2, input.paceFactor))
      : 1.0;
  const norm = Math.max(0, Math.min(1, (travelMetric - 10) / 410));
  let leadSec = (0.24 + norm * 0.18) * pace;
  if (input.continuousScrub) {
    leadSec = Math.min(leadSec, 0.07);
  }
  if (
    typeof input.playbackStepDelayMs === "number" &&
    Number.isFinite(input.playbackStepDelayMs) &&
    input.playbackStepDelayMs > 0
  ) {
    leadSec = Math.min(leadSec, Math.max(0.04, (input.playbackStepDelayMs / 1000) * 0.36));
  }
  return Math.round(leadSec * 10000) / 10000;
}

/**
 * Selects non-overlapping major date ticks for the `"spectrum"` ruler, snapping to month/year
 * boundaries and preserving the rightmost live tick when visible.
 */
export function computeSparseTimelineLabels(
  points: readonly Pick<TimelineKeyframePoint, "date" | "label" | "decisionCount" | "falsifiedCount">[],
  viewportWidthPx: number,
  zoom = 1,
  panRatio = 0,
  minGapPx = TIMELINE_SPARSE_LABEL_MIN_GAP_PX,
): SparseTimelineLabel[] {
  const n = points.length;
  if (n === 0) return [];

  const safeW = Math.max(
    180,
    Number.isFinite(viewportWidthPx) && viewportWidthPx > 0
      ? viewportWidthPx
      : TIMELINE_DEFAULT_TRACK_WIDTH_PX,
  );
  const clamped = clampTimelineViewport({ zoom, panRatio }, n, safeW);
  const { startIdx, endIdx } = computeTimelineVisibleIndexRange(n, clamped.zoom, clamped.panRatio);
  if (endIdx < startIdx) return [];

  const years = new Set<string>();
  for (const p of points) {
    if (p.date && p.date.length >= 4) {
      years.add(p.date.slice(0, 4));
    }
  }
  const multiYear = years.size > 1;

  const formatLabel = (idx: number, isBoundary: boolean): string => {
    const pt = points[idx]!;
    if (!pt.date) return pt.label;
    if (multiYear && isBoundary && pt.date.length >= 7) {
      return pt.date.slice(2, 7);
    }
    return pt.label;
  };

  const isMonthBoundary = (idx: number): boolean => {
    const pt = points[idx]!;
    if (!pt.date) return true;
    if (idx === 0) return true;
    const prev = points[idx - 1];
    if (!prev?.date) return true;
    return pt.date.slice(0, 7) !== prev.date.slice(0, 7);
  };

  const centerPxOf = (idx: number): number => {
    const { centerPct } = computeTimelineViewportCellGeometryPct(
      idx,
      n,
      clamped.zoom,
      clamped.panRatio,
    );
    return (centerPct / 100) * safeW;
  };

  const edgePadPx = 20;
  const lastIdx = n - 1;
  const rawLastCenterPx = centerPxOf(lastIdx);
  const reserveRightAnchor =
    endIdx === lastIdx && rawLastCenterPx >= edgePadPx && rawLastCenterPx <= safeW;
  const anchoredLastPx = Math.min(safeW - edgePadPx, rawLastCenterPx);
  const rightLimitPx = reserveRightAnchor ? anchoredLastPx - minGapPx * 0.88 : safeW - edgePadPx;

  const picked: SparseTimelineLabel[] = [];
  let lastPickedPx = -Infinity;

  let i = startIdx;
  while (i <= endIdx) {
    if (reserveRightAnchor && i === lastIdx) break;
    const rawX = centerPxOf(i);
    if (rawX < 0 || rawX > rightLimitPx) {
      i++;
      continue;
    }
    const clampedX = Math.max(edgePadPx, rawX);
    if (clampedX - lastPickedPx < minGapPx) {
      i++;
      continue;
    }

    // Look ahead within `0.55 * minGapPx` to snap onto a month boundary or causal milestone
    // rather than an arbitrary mid-month day when points are dense (except at `idx === 0`).
    let bestIdx = i;
    let bestScore =
      (i === 0 ? 6 : 0) +
      (isMonthBoundary(i) ? 4 : 0) +
      (isTimelineMilestonePoint(points[i], i, n) ? 2 : 0);
    const lookaheadMaxPx = Math.min(rightLimitPx, clampedX + minGapPx * 0.55);
    for (let j = i + 1; j <= endIdx; j++) {
      if (reserveRightAnchor && j === lastIdx) break;
      const jx = centerPxOf(j);
      if (jx > lookaheadMaxPx) break;
      const score = (isMonthBoundary(j) ? 4 : 0) + (isTimelineMilestonePoint(points[j], j, n) ? 2 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = j;
      }
    }

    const bestPx = Math.min(rightLimitPx, Math.max(edgePadPx, centerPxOf(bestIdx)));
    const boundary = isMonthBoundary(bestIdx);
    picked.push({
      idx: bestIdx,
      label: formatLabel(bestIdx, boundary),
      leftPct: (bestPx / safeW) * 100,
      isMilestone: isTimelineMilestonePoint(points[bestIdx], bestIdx, n),
      isBoundary: boundary,
    });
    lastPickedPx = bestPx;
    i = bestIdx + 1;
  }

  if (reserveRightAnchor) {
    picked.push({
      idx: lastIdx,
      label: points[lastIdx]!.label,
      leftPct: (anchoredLastPx / safeW) * 100,
      isMilestone: true,
      isBoundary: true,
    });
  }

  return picked;
}
