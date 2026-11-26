// Timeline dock: keyframes, zoomable multi-LOD ruler, scrubber, hover popover, more menu, and adaptive playback.
import { shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import { dayOf, isNodeKnownAsOf, statusAsOf } from "../canvas/asOfTime.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { statusAccentColor } from "../canvas/drawPrimitives.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout, TimelineKeyframePoint } from "../core/types.ts";
import {
  clampTimelineViewport,
  computeFineScrubIndex,
  computeSparseTimelineLabels,
  computeTimelineCameraLeadDelaySec,
  computeTimelineChoreographyPaceFactor,
  computeTimelineColumnWidthPx,
  computeTimelineMaxZoom,
  computeTimelinePlaybackStepDelayMs,
  computeTimelineViewportCellGeometryPct,
  computeTimelineVisibleIndexRange,
  countTimelineMilestones,
  createInitialTimelineViewportState,
  ensureTimelineIndexVisible,
  findAdjacentTimelineMilestoneIndex,
  formatTimelinePlaybackSpeed,
  isTimelineMilestonePoint,
  resolveTimelineLodTier,
  resolveTimelineTickIndexFromRatio,
  resolveTimelineTickIndexFromViewport,
  stepTimelineWheelViewport,
  TIMELINE_DEFAULT_TRACK_WIDTH_PX,
  TIMELINE_PLAYBACK_SPEEDS,
  type SparseTimelineLabel,
  type TimelineCameraLeadInput,
  type TimelineLodTier,
  type TimelineViewportState,
} from "./timelineModel.ts";

export {
  clampTimelineViewport,
  computeFineScrubIndex,
  computeSparseTimelineLabels,
  computeTimelineCameraLeadDelaySec,
  computeTimelineChoreographyPaceFactor,
  computeTimelineColumnWidthPx,
  computeTimelineMaxZoom,
  computeTimelinePlaybackStepDelayMs,
  computeTimelineViewportCellGeometryPct,
  computeTimelineVisibleIndexRange,
  countTimelineMilestones,
  createInitialTimelineViewportState,
  ensureTimelineIndexVisible,
  findAdjacentTimelineMilestoneIndex,
  formatTimelinePlaybackSpeed,
  isTimelineMilestonePoint,
  resolveTimelineLodTier,
  resolveTimelineTickIndexFromRatio,
  resolveTimelineTickIndexFromViewport,
  stepTimelineWheelViewport,
  TIMELINE_DEFAULT_TRACK_WIDTH_PX,
  TIMELINE_PLAYBACK_SPEEDS,
  type SparseTimelineLabel,
  type TimelineCameraLeadInput,
  type TimelineLodTier,
  type TimelineViewportState,
};

let timelinePlayTimer: ReturnType<typeof setTimeout> | null = null;
let lastStepBaseLeadSec = 0;

// Cached scene -> points memo so scrubbing on 10k-node scenes skips rebuilding `wb.timelinePoints`.
let cachedSceneNodesRef: readonly NodeSpatialLayout[] | null = null;
let cachedSceneNodesLen = -1;
let cachedSceneRevision: number | undefined = undefined;
let cachedPointsLang = "";

// Render & scrubber deduplication state.
let lastTimelineRulerSignature = "";
let lastSparseLabelsSignature = "";
let lastHoverPopoverSignature = "";
let lastAppliedScrubberIdx = -1;
let lastAppliedScrubberDate: string | null | undefined = undefined;
let lastAppliedPointsRef: readonly TimelineKeyframePoint[] | null = null;

// Single-flight trailing-latest IPC queue for `set_scrubber_timestamp`.
let scrubberIpcInFlight = false;
let queuedScrubberDate: string | null | undefined = undefined;

// ── Item 2: Authoritative Zero-Gradient Chronograph Bi-Temporal Timeline ──

export function formatTimelineItemSummary(rawContent: string, fallbackSummary: string): string {
  const cleaned = (rawContent || "")
    .replace(/^[-*]\s*\[[a-z_]+:#[a-z0-9_-]+\]\s*/i, "")
    .replace(/@(?:time|entity|source):[^\s,;]+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallbackSummary;
}

/** The scene fields the timeline reads. */
export type TimelineSourceNode = Pick<
  NodeSpatialLayout,
  "node_id" | "kind" | "class" | "status" | "event_time" | "recorded_at" | "invalidated_at" | "content"
>;

/** `recorded_at` of a node with no date at all (storage-and-bitemporal.md §2.1): not a day anything happened. */
const UNDATED_RECORDED_DAY = "1970-01-01";

interface TimelineDayTally {
  factCount: number;
  noteCount: number;
  decisionCount: number;
  falsifiedCount: number;
  nodeIds: Set<string>;
  firstContent: string;
}

function emptyDayTally(): TimelineDayTally {
  return {
    factCount: 0,
    noteCount: 0,
    decisionCount: 0,
    falsifiedCount: 0,
    nodeIds: new Set(),
    firstContent: "",
  };
}

/** Adds one node of `nodeClass` to `tally`. Tallies are local accumulators: one pass, no copies, for 10k-node scenes. */
function countNodeClass(tally: TimelineDayTally, nodeClass: string): void {
  if (nodeClass === "evidence") tally.factCount += 1;
  else if (nodeClass === "decision" || nodeClass === "outcome") tally.decisionCount += 1;
  else tally.noteCount += 1;
}

function noteNode(tally: TimelineDayTally, nodeId: string, content: string): void {
  tally.nodeIds.add(nodeId);
  if (!tally.firstContent) tally.firstContent = content;
}

/**
 * The timeline's points, from the scene alone: one per day on which a node happened (`event_time`,
 * else `recorded_at`) or was invalidated, oldest first, then the live point (`date: null`) with
 * the counts of every node and the falsified ones. Undated nodes get no day of their own.
 */
export function buildTimelinePoints(
  nodes: readonly TimelineSourceNode[],
  labels: { liveTick: string; liveSummary: string },
): TimelineKeyframePoint[] {
  const days = new Map<string, TimelineDayTally>();
  const tallyOn = (day: string): TimelineDayTally => {
    const existing = days.get(day);
    if (existing) return existing;
    const created = emptyDayTally();
    days.set(day, created);
    return created;
  };
  const live = emptyDayTally();

  for (const n of nodes) {
    const nodeId = `#${n.node_id.replace(/^#/, "")}`;
    const happened = dayOf(n.event_time || n.recorded_at || "");
    if (happened && happened !== UNDATED_RECORDED_DAY) {
      const tally = tallyOn(happened);
      noteNode(tally, nodeId, n.content);
      countNodeClass(tally, n.class);
    }
    if (n.invalidated_at) {
      const tally = tallyOn(dayOf(n.invalidated_at));
      noteNode(tally, nodeId, n.content);
      tally.falsifiedCount += 1;
    }
    countNodeClass(live, n.class);
    if (n.status === "falsified") live.falsifiedCount += 1;
  }

  const dated = Array.from(days.keys())
    .sort()
    .map((day): TimelineKeyframePoint => {
      const tally = days.get(day)!;
      return {
        date: day,
        label: day.length >= 10 ? day.slice(5, 10) : day,
        summary: formatTimelineItemSummary(tally.firstContent, labels.liveSummary),
        factCount: tally.factCount,
        noteCount: tally.noteCount,
        decisionCount: tally.decisionCount,
        falsifiedCount: tally.falsifiedCount,
        nodeIds: Array.from(tally.nodeIds),
      };
    });

  return [
    ...dated,
    {
      date: null,
      label: labels.liveTick,
      summary: labels.liveSummary,
      factCount: live.factCount,
      noteCount: live.noteCount,
      decisionCount: live.decisionCount,
      falsifiedCount: live.falsifiedCount,
      nodeIds: ["ALL"],
    },
  ];
}

export function triggerSmoothTemporalSliceTransition(
  pt: TimelineKeyframePoint | undefined,
  options?: { prevDate?: string | null; leadDelaySec?: number; morphRate?: number },
) {
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.45);
  if (!wb.SNAP?.scene?.nodes) return;
  const sliceIds = new Set(
    (pt?.nodeIds ?? [])
      .filter((id) => id !== "ALL")
      .map((id) => id.replace(/^#/, "")),
  );
  const targetDate = pt?.date ?? null;
  const hasPrevSlice = options?.prevDate !== undefined && options.prevDate !== targetDate;
  const prevDate = options?.prevDate ?? null;
  const hold = Math.max(0, options?.leadDelaySec ?? 0);
  const morphRate =
    options?.morphRate && Number.isFinite(options.morphRate) && options.morphRate > 0
      ? options.morphRate
      : undefined;

  const activeBranchId = wb.SNAP.active_branch_id;
  const showAllBranches = wb.showAllWhatIfBranches;
  const appearHold = Math.min(hold * 0.62, 0.36);

  for (const n of wb.SNAP.scene.nodes) {
    if (!shouldShowNodeInBranchView(n.branch_id, activeBranchId, showAllBranches)) {
      continue;
    }
    const cleanId = n.node_id.replace(/^#/, "");
    const key = `${cleanId}::${n.branch_id}`;
    const isDirectSliceEvent =
      sliceIds.has(cleanId) ||
      (targetDate !== null &&
        (n.event_time === targetDate ||
          n.recorded_at.slice(0, 10) === targetDate ||
          (n.invalidated_at && n.invalidated_at.slice(0, 10) === targetDate)));
    const existing = wb.nodeTemporalStateMap.get(key);

    if (hasPrevSlice) {
      const wasVisible = isNodeKnownAsOf(n, prevDate);
      const nowVisible = isNodeKnownAsOf(n, targetDate);
      const prevStatus = statusAsOf(n, prevDate);
      const nextStatus = statusAsOf(n, targetDate);
      const prevAccent = existing?.accentHex ?? statusAccentColor(prevStatus, n.branch_id);
      const nextAccent = statusAccentColor(nextStatus, n.branch_id);

      if (!wasVisible && nowVisible) {
        const curPresence = existing ? existing.presence : 0.0;
        const pulseAmt = isDirectSliceEvent ? 1.0 : targetDate === null ? 0.85 : 0.75;
        if (appearHold > 0 && curPresence < 0.95) {
          wb.nodeTemporalStateMap.set(key, {
            presence: curPresence,
            pulse: existing?.pulse ?? 0.0,
            accentHex: nextAccent,
            holdSec: appearHold,
            pendingPulse: pulseAmt,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        } else {
          wb.nodeTemporalStateMap.set(key, {
            presence: curPresence,
            pulse: Math.max(existing?.pulse ?? 0.0, pulseAmt),
            accentHex: nextAccent,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        }
        continue;
      }

      if (wasVisible && !nowVisible) {
        const curPresence = existing ? Math.max(existing.presence, hold > 0 ? 0.72 : 0) : 1.0;
        if (hold > 0 && curPresence > 0.05) {
          wb.nodeTemporalStateMap.set(key, {
            presence: curPresence,
            pulse: existing?.pulse ?? 0.0,
            accentHex: prevAccent,
            holdSec: hold,
            heldStatus: prevStatus,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        } else if (existing) {
          wb.nodeTemporalStateMap.set(key, {
            presence: existing.presence,
            pulse: existing.pulse,
            accentHex: prevAccent,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        }
        continue;
      }

      if (wasVisible && nowVisible && prevStatus !== nextStatus) {
        const curPresence = existing ? Math.max(existing.presence, 0.9) : 1.0;
        const pulseAmt = isDirectSliceEvent ? 1.0 : 0.65;
        if (hold > 0) {
          wb.nodeTemporalStateMap.set(key, {
            presence: curPresence,
            pulse: existing?.pulse ?? 0.0,
            accentHex: prevAccent,
            holdSec: hold,
            pendingPulse: pulseAmt,
            heldStatus: prevStatus,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        } else {
          wb.nodeTemporalStateMap.set(key, {
            presence: curPresence,
            pulse: Math.max(existing?.pulse ?? 0.0, pulseAmt),
            accentHex: prevAccent,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        }
        continue;
      }

      if (wasVisible && nowVisible) {
        // Never allow an unfinished appear-hold from an earlier slice to keep an already-known node hidden
        const settledPresence = existing ? Math.max(existing.presence, 0.9) : 1.0;
        if (isDirectSliceEvent) {
          if (hold > 0) {
            wb.nodeTemporalStateMap.set(key, {
              presence: settledPresence,
              pulse: existing?.pulse ?? 0.0,
              accentHex: nextAccent,
              holdSec: hold,
              pendingPulse: 1.0,
              ...(morphRate !== undefined ? { morphRate } : {}),
            });
          } else {
            wb.nodeTemporalStateMap.set(key, {
              presence: settledPresence,
              pulse: 1.0,
              accentHex: nextAccent,
              ...(morphRate !== undefined ? { morphRate } : {}),
            });
          }
        } else if (existing && (existing.holdSec || existing.presence < 0.9)) {
          wb.nodeTemporalStateMap.set(key, {
            presence: settledPresence,
            pulse: existing.pulse,
            accentHex: nextAccent,
            ...(morphRate !== undefined ? { morphRate } : {}),
          });
        }
        continue;
      }
    }

    const nowKnown = isNodeKnownAsOf(n, targetDate);
    if (existing) {
      if (isDirectSliceEvent && nowKnown) {
        existing.pulse = 1.0;
        if (morphRate !== undefined) existing.morphRate = morphRate;
      } else if (targetDate === null && existing.presence < 0.95) {
        existing.pulse = 0.85;
        if (morphRate !== undefined) existing.morphRate = morphRate;
      }
    } else if (isDirectSliceEvent && nowKnown) {
      wb.nodeTemporalStateMap.set(key, {
        presence: 0.0,
        pulse: 1.0,
        accentHex: statusAccentColor(statusAsOf(n, targetDate), n.branch_id),
        ...(morphRate !== undefined ? { morphRate } : {}),
      });
    }
  }
}

function scheduleScrubberTimestampIpc(targetDate: string | null): void {
  wb.pendingScrubberTimestamp = targetDate;
  if (wb.SNAP) {
    wb.SNAP.scrubber_timestamp = targetDate;
  }
  if (scrubberIpcInFlight) {
    queuedScrubberDate = targetDate;
    return;
  }
  scrubberIpcInFlight = true;
  queuedScrubberDate = undefined;
  void Promise.resolve(callIpc("set_scrubber_timestamp", { timestamp: targetDate })).finally(() => {
    scrubberIpcInFlight = false;
    if (queuedScrubberDate !== undefined) {
      const nextDate = queuedScrubberDate;
      queuedScrubberDate = undefined;
      scheduleScrubberTimestampIpc(nextDate);
    } else if (wb.pendingScrubberTimestamp === targetDate) {
      wb.pendingScrubberTimestamp = undefined;
    }
  });
}

function getTrackWidthPx(wrapEl?: HTMLElement | null): number {
  const el = wrapEl ?? (typeof document !== "undefined" ? document.getElementById("kinetic-track-wrap") : null);
  const w = el?.clientWidth ?? 0;
  return w > 0 ? w : TIMELINE_DEFAULT_TRACK_WIDTH_PX;
}

export function getCurrentScrubberIndex(): number {
  const n = wb.timelinePoints.length;
  if (n <= 0) return 0;
  if (typeof document !== "undefined") {
    const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
    if (slider) {
      const parsed = Number(slider.value);
      if (Number.isFinite(parsed)) {
        return Math.max(0, Math.min(n - 1, parsed));
      }
    }
  }
  const activeDate =
    wb.pendingScrubberTimestamp !== undefined
      ? wb.pendingScrubberTimestamp
      : (wb.SNAP?.scrubber_timestamp ?? null);
  const idx = wb.timelinePoints.findIndex(
    (pt) => (pt.date === null && activeDate === null) || pt.date === activeDate,
  );
  return idx >= 0 ? idx : n - 1;
}

export function applyScrubberIndex(
  idx: number,
  announceToast = false,
  options?: {
    keepInView?: boolean;
    persistViewport?: boolean;
    continuousScrub?: boolean;
    isPlaybackRestart?: boolean;
  },
) {
  const totalCount = wb.timelinePoints.length;
  if (totalCount === 0) return;
  const clampedIdx = Math.max(0, Math.min(totalCount - 1, idx));
  const pt = wb.timelinePoints[clampedIdx];
  const targetDate = pt?.date ?? null;
  const prevDate: string | null | undefined =
    wb.pendingScrubberTimestamp !== undefined
      ? wb.pendingScrubberTimestamp
      : wb.SNAP
        ? (wb.SNAP.scrubber_timestamp ?? null)
        : lastAppliedScrubberDate;

  let viewportMoved = false;
  if (options?.keepInView !== false && wb.timelineZoom > 1.015) {
    const nextVp = ensureTimelineIndexVisible(
      { zoom: wb.timelineZoom, panRatio: wb.timelinePanRatio },
      clampedIdx,
      totalCount,
      getTrackWidthPx(),
    );
    if (Math.abs(nextVp.panRatio - wb.timelinePanRatio) > 1e-6) {
      wb.timelinePanRatio = nextVp.panRatio;
      viewportMoved = true;
    }
  }

  const snapMatches = !wb.SNAP || (wb.SNAP.scrubber_timestamp ?? null) === targetDate;
  const isDuplicateStep =
    !announceToast &&
    lastAppliedPointsRef === wb.timelinePoints &&
    clampedIdx === lastAppliedScrubberIdx &&
    targetDate === lastAppliedScrubberDate &&
    snapMatches;

  if (isDuplicateStep) {
    if (viewportMoved) {
      renderAeonTimelineRuler(targetDate);
    }
    return;
  }

  lastAppliedScrubberIdx = clampedIdx;
  lastAppliedScrubberDate = targetDate;
  lastAppliedPointsRef = wb.timelinePoints;

  if (typeof document !== "undefined") {
    const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
    if (slider) {
      slider.max = String(Math.max(1, totalCount - 1));
      slider.value = String(clampedIdx);
    }
  }

  if (viewportMoved) {
    renderAeonTimelineRuler(targetDate);
  } else {
    updateKineticTrackVisuals(clampedIdx, totalCount);
  }

  wb.pluginHost?.emitTemporalChange(targetDate ?? "LIVE");
  hooks.syncCanvasViewState();
  scheduleScrubberTimestampIpc(targetDate);

  const paceFactor = options?.continuousScrub
    ? 1.0
    : computeTimelineChoreographyPaceFactor(wb.timelinePlaybackSpeed, wb.timelinePlaying);
  let leadDelaySec = 0;
  lastStepBaseLeadSec = 0;
  if (wb.timelineFollowCamera) {
    const focused = revealOnCanvas({
      kind: "timeSlice",
      point: pt,
      prevDate,
      isPlaybackRestart: options?.isPlaybackRestart,
      paceFactor,
      persist: options?.persistViewport !== false,
    });
    if (focused) {
      const baseLeadSec = computeTimelineCameraLeadDelaySec({
        panX: wb.panX,
        panY: wb.panY,
        targetPanX: wb.targetPanX,
        targetPanY: wb.targetPanY,
        zoom: wb.zoom,
        targetZoom: wb.targetZoom,
        continuousScrub: options?.continuousScrub,
        paceFactor: 1.0,
      });
      lastStepBaseLeadSec = baseLeadSec;
      const playbackStepDelayMs = wb.timelinePlaying
        ? computeTimelinePlaybackStepDelayMs(
            wb.timelinePoints,
            clampedIdx,
            wb.timelinePlaybackSpeed,
            wb.timelineKeyframesOnly,
            wb.timelineFollowCamera,
            baseLeadSec,
          )
        : null;
      leadDelaySec = computeTimelineCameraLeadDelaySec({
        panX: wb.panX,
        panY: wb.panY,
        targetPanX: wb.targetPanX,
        targetPanY: wb.targetPanY,
        zoom: wb.zoom,
        targetZoom: wb.targetZoom,
        playbackStepDelayMs,
        continuousScrub: options?.continuousScrub,
        paceFactor,
      });
    }
  }

  const morphRate = options?.continuousScrub
    ? 8.5
    : Math.round((4.2 / paceFactor) * 100) / 100;
  triggerSmoothTemporalSliceTransition(pt, { prevDate, leadDelaySec, morphRate });

  if (announceToast) {
    showToast(
      pt?.date ? `${t("timeline.slicePrefix")}${pt.date} · ${pt.summary}` : t("timeline.liveHead"),
      "TIMELINE",
    );
  }
}

export function computeTimelinePlayheadLeftPct(
  activeIdx: number,
  totalCount: number,
  tickOffsetLeft?: number,
  tickOffsetWidth?: number,
  trackClientWidth?: number,
  zoom = 1,
  panRatio = 0,
): number {
  if (totalCount <= 0) return 100;
  const clampedIdx = Math.max(0, Math.min(totalCount - 1, activeIdx));
  if (
    typeof tickOffsetLeft === "number" &&
    typeof tickOffsetWidth === "number" &&
    typeof trackClientWidth === "number" &&
    tickOffsetWidth > 0 &&
    trackClientWidth > 0
  ) {
    const centerPx = tickOffsetLeft + tickOffsetWidth * 0.5;
    const rawPct = (centerPx / trackClientWidth) * 100;
    return zoom > 1.015 ? rawPct : Math.max(0, Math.min(100, rawPct));
  }
  return computeTimelineViewportCellGeometryPct(clampedIdx, totalCount, zoom, panRatio).centerPct;
}

function drawTimelineSpectrumCanvas(
  canvas: HTMLCanvasElement,
  points: readonly TimelineKeyframePoint[],
  opts: {
    activeIdx: number;
    hoveredIdx: number;
    zoom: number;
    panRatio: number;
    widthPx: number;
    heightPx: number;
  },
): void {
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return;

  const dpr = typeof window !== "undefined" ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 1;
  const cssW = Math.max(1, opts.widthPx);
  const cssH = Math.max(1, opts.heightPx);
  const physW = Math.max(1, Math.round(cssW * dpr));
  const physH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== physW || canvas.height !== physH) {
    canvas.width = physW;
    canvas.height = physH;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const n = points.length;
  if (n === 0) return;

  const playheadGeom = computeTimelineViewportCellGeometryPct(
    opts.activeIdx,
    n,
    opts.zoom,
    opts.panRatio,
  );
  const passedRightPx = Math.max(0, Math.min(cssW, (playheadGeom.centerPct / 100) * cssW));
  if (passedRightPx > 0.5) {
    ctx.fillStyle = "#09090D";
    ctx.fillRect(0, 0, passedRightPx, cssH);
  }

  if (opts.hoveredIdx >= 0 && opts.hoveredIdx < n && opts.hoveredIdx !== opts.activeIdx) {
    const hg = computeTimelineViewportCellGeometryPct(opts.hoveredIdx, n, opts.zoom, opts.panRatio);
    const hx = (hg.leftPct / 100) * cssW;
    const hw = Math.max(3, (hg.widthPct / 100) * cssW);
    if (hx + hw >= 0 && hx <= cssW) {
      ctx.fillStyle = "#111118";
      ctx.fillRect(hx, 0, hw, cssH);
    }
  }

  {
    const ax = (playheadGeom.leftPct / 100) * cssW;
    const aw = Math.max(3, (playheadGeom.widthPct / 100) * cssW);
    if (ax + aw >= 0 && ax <= cssW) {
      ctx.fillStyle = "#151520";
      ctx.fillRect(ax, 0, aw, cssH);
    }
  }

  const colWidthPx = computeTimelineColumnWidthPx(n, cssW, opts.zoom);
  const { startIdx, endIdx } = computeTimelineVisibleIndexRange(n, opts.zoom, opts.panRatio);

  // Minor vernier scale ticks along the top edge, strided so sub-pixel columns never smear.
  const tickStride = Math.max(1, Math.ceil(6 / Math.max(0.5, colWidthPx)));
  const firstTick = Math.floor(startIdx / tickStride) * tickStride;
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  for (let i = firstTick; i <= endIdx; i += tickStride) {
    const gx = (i / n - opts.panRatio) * opts.zoom * cssW;
    if (gx >= 0 && gx <= cssW) {
      ctx.fillRect(Math.round(gx), 2, 1, 3);
    }
  }

  // Baseline hairline.
  const yBase = cssH - 4;
  ctx.fillStyle = "rgba(255, 255, 255, 0.048)";
  ctx.fillRect(0, yBase, cssW, 1);

  // Normalize daily histogram bars against dated days (excluding cumulative `LIVE` counts).
  let maxDailyTotal = 1;
  for (const p of points) {
    if (p.date === null) continue;
    const tot = p.factCount + p.noteCount + p.decisionCount + p.falsifiedCount;
    if (tot > maxDailyTotal) maxDailyTotal = tot;
  }
  const denomLog = Math.log1p(maxDailyTotal);
  const maxBarH = Math.max(12, cssH - 27);
  const diamondY = 19;
  let lastDiamondX = -Infinity;

  const drawDiamond = (cx: number, cy: number, r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    ctx.fill();
  };

  for (let i = startIdx; i <= endIdx; i++) {
    const pt = points[i]!;
    const geom = computeTimelineViewportCellGeometryPct(i, n, opts.zoom, opts.panRatio);
    const cx = (geom.centerPct / 100) * cssW;
    const slotW = (geom.widthPct / 100) * cssW;
    if (cx + slotW < -2 || cx - slotW > cssW + 2) continue;

    const barW = Math.max(1.5, Math.min(11, slotW >= 3.5 ? slotW - 1.2 : slotW * 0.78));
    const bx = cx - barW * 0.5;
    const isFocused = i === opts.activeIdx || i === opts.hoveredIdx;
    ctx.globalAlpha = isFocused ? 1.0 : i <= opts.activeIdx ? 0.88 : 0.34;

    if (pt.date === null) {
      // Live head beacon: distinct emerald cap + diamond, independent of daily scale.
      const liveH = Math.min(14, maxBarH);
      ctx.fillStyle = "#10B981";
      ctx.fillRect(bx, yBase - liveH, barW, liveH);
      drawDiamond(
        cx,
        diamondY,
        i === opts.activeIdx ? 3.2 : 2.5,
        i === opts.activeIdx ? "#10B981" : "#52525B",
      );
      continue;
    }

    const total = pt.factCount + pt.noteCount + pt.decisionCount + pt.falsifiedCount;
    const totalH =
      total > 0 ? Math.max(4, Math.round((Math.log1p(total) / denomLog) * maxBarH)) : 2;

    if (total <= 0) {
      ctx.fillStyle = "#3F3F46";
      ctx.fillRect(bx, yBase - 2, barW, 2);
    } else {
      const segments: Array<{ count: number; color: string; minPx: number }> = [
        { count: pt.factCount, color: "#10B981", minPx: 1 },
        { count: pt.noteCount, color: "#38BDF8", minPx: 1 },
        { count: pt.decisionCount, color: "#818CF8", minPx: 2 },
        { count: pt.falsifiedCount, color: "#F43F5E", minPx: 2 },
      ].filter((s) => s.count > 0);

      let cursorY = yBase;
      let remainingH = totalH;
      let remainingCount = total;
      for (let sIdx = 0; sIdx < segments.length; sIdx++) {
        const seg = segments[sIdx]!;
        const isLast = sIdx === segments.length - 1;
        const rawH = Math.round((seg.count / Math.max(1, remainingCount)) * remainingH);
        const segH = isLast
          ? Math.max(1, remainingH)
          : Math.max(Math.min(seg.minPx, remainingH), Math.min(remainingH, rawH));
        ctx.fillStyle = seg.color;
        ctx.fillRect(bx, cursorY - segH, barW, segH);
        cursorY -= segH;
        remainingH = Math.max(0, remainingH - segH);
        remainingCount = Math.max(0, remainingCount - seg.count);
      }
    }

    const isPivot = pt.falsifiedCount > 0 || pt.decisionCount > 0;
    if (i === opts.activeIdx || (isPivot && cx - lastDiamondX >= 6.5)) {
      const color =
        i === opts.activeIdx
          ? "#F59E0B"
          : pt.falsifiedCount > 0
            ? "#F43F5E"
            : "#818CF8";
      drawDiamond(cx, diamondY, i === opts.activeIdx ? 3.2 : 2.3, color);
      if (i !== opts.activeIdx) {
        lastDiamondX = cx;
      }
    }
  }

  ctx.globalAlpha = 1.0;
}

function updateKineticTrackVisuals(activeIdx: number, totalCount: number) {
  if (typeof document === "undefined") return;
  const fillEl = document.getElementById("kinetic-track-fill");
  const viewportWinEl = document.getElementById("kinetic-viewport-window");
  const thumbEl = document.getElementById("kinetic-thumb-beacon");
  const wrapEl = document.getElementById("kinetic-track-wrap");
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  const labelEl = document.getElementById("time-scrubber-label");
  const textEl = document.getElementById("time-scrubber-text");
  const summaryEl = document.getElementById("timeline-active-summary");
  const zoomResetBtn = document.getElementById("timeline-zoom-reset-btn") as HTMLButtonElement | null;
  const moreBtn = document.getElementById("timeline-more-btn") as HTMLButtonElement | null;

  const isZoomed = wb.timelineZoom > 1.015;
  if (wrapEl) {
    wrapEl.setAttribute("data-timeline-zoomed", isZoomed ? "true" : "false");
  }
  if (zoomResetBtn) {
    zoomResetBtn.hidden = !isZoomed;
    if (isZoomed) {
      zoomResetBtn.textContent = `${wb.timelineZoom.toFixed(1)}×`;
    }
  }
  const hasActiveEnhancement = wb.timelineKeyframesOnly || wb.timelineFollowCamera;
  if (moreBtn) {
    moreBtn.classList.toggle("has-active-enhancement", hasActiveEnhancement);
    moreBtn.classList.toggle("menu-open", wb.timelineMoreMenuOpen);
    moreBtn.setAttribute("aria-expanded", wb.timelineMoreMenuOpen ? "true" : "false");
    const moreTip = t("timeline.moreTip");
    moreBtn.setAttribute("aria-label", moreTip);
    moreBtn.title = moreTip;
  }
  if (wb.timelineMoreMenuOpen) {
    const moreMenuEl = document.getElementById("timeline-more-menu");
    if (moreMenuEl) {
      renderTimelineMoreMenuContent(moreMenuEl);
    }
  }
  updatePlayButtonUi();

  let activeTickEl: HTMLElement | null = null;
  const isSpectrumMode = rulerEl?.dataset.renderedMode === "spectrum";
  if (rulerEl && !isSpectrumMode) {
    for (const tickEl of rulerEl.querySelectorAll<HTMLElement>(".aeon-tick-item")) {
      const idx = Number(tickEl.dataset.tickIdx ?? -1);
      const isSelected = idx === activeIdx;
      const isPassed = idx <= activeIdx;
      tickEl.classList.toggle("active", isSelected);
      tickEl.classList.toggle("passed", isPassed);
      tickEl.classList.toggle("hovered", idx === wb.timelineHoveredIdx && !isSelected);
      if (isSelected) {
        activeTickEl = tickEl;
      }
    }
  } else if (rulerEl && isSpectrumMode) {
    const canvas = rulerEl.querySelector<HTMLCanvasElement>(".aeon-spectrum-canvas");
    if (canvas) {
      drawTimelineSpectrumCanvas(canvas, wb.timelinePoints, {
        activeIdx,
        hoveredIdx: wb.timelineHoveredIdx,
        zoom: wb.timelineZoom,
        panRatio: wb.timelinePanRatio,
        widthPx: getTrackWidthPx(wrapEl),
        heightPx: wrapEl?.clientHeight || 50,
      });
    }
    rulerEl.querySelectorAll<HTMLElement>(".aeon-spectrum-label").forEach((lblEl) => {
      const idx = Number(lblEl.dataset.tickIdx ?? -1);
      lblEl.classList.toggle("active", idx === activeIdx);
    });
  }

  const useDomOffsets =
    !isSpectrumMode &&
    !isZoomed &&
    activeTickEl !== null &&
    activeTickEl.offsetWidth > 0 &&
    (wrapEl?.clientWidth ?? 0) > 0;

  const cellCenterPct = computeTimelinePlayheadLeftPct(
    activeIdx,
    totalCount,
    useDomOffsets && activeTickEl ? activeTickEl.offsetLeft : undefined,
    useDomOffsets && activeTickEl ? activeTickEl.offsetWidth : undefined,
    useDomOffsets ? wrapEl?.clientWidth : undefined,
    wb.timelineZoom,
    wb.timelinePanRatio,
  );

  const pt = wb.timelinePoints[activeIdx];
  const isHistorical = Boolean(pt && pt.date !== null);

  if (fillEl) {
    if (isZoomed) {
      const globalPct = totalCount > 0 ? ((activeIdx + 0.5) / totalCount) * 100 : 100;
      fillEl.style.width = `${Math.max(0, Math.min(100, globalPct))}%`;
    } else {
      fillEl.style.width = `${Math.max(0, Math.min(100, cellCenterPct))}%`;
    }
  }
  if (viewportWinEl) {
    viewportWinEl.hidden = !isZoomed;
    if (isZoomed) {
      viewportWinEl.style.left = `${(wb.timelinePanRatio * 100).toFixed(3)}%`;
      viewportWinEl.style.width = `${((1 / wb.timelineZoom) * 100).toFixed(3)}%`;
    }
  }
  if (thumbEl) {
    thumbEl.style.left = `${cellCenterPct}%`;
    thumbEl.classList.toggle("offscreen", cellCenterPct < -0.5 || cellCenterPct > 100.5);
  }
  if (wrapEl) wrapEl.classList.toggle("historical", isHistorical);
  if (labelEl) {
    labelEl.classList.toggle("historical", isHistorical);
    labelEl.title = isHistorical ? t("timeline.tipHistorical") : t("timeline.tipLive");
  }
  if (textEl) {
    textEl.textContent = pt?.date ? `${t("timeline.slicePrefix")}${pt.date}` : t("timeline.liveHead");
  }
  if (summaryEl && pt) {
    if (summaryEl.textContent !== pt.summary) {
      summaryEl.textContent = pt.summary;
    }
    summaryEl.title = pt.summary;
  }
}

function ensureTimelinePointsUpToDate(): void {
  const nodes = wb.SNAP?.scene?.nodes ?? [];
  const rev = wb.SNAP?.revisions?.scene;
  if (
    nodes === cachedSceneNodesRef &&
    nodes.length === cachedSceneNodesLen &&
    rev === cachedSceneRevision &&
    wb.currentLang === cachedPointsLang &&
    wb.timelinePoints.length > 0
  ) {
    return;
  }
  cachedSceneNodesRef = nodes;
  cachedSceneNodesLen = nodes.length;
  cachedSceneRevision = rev;
  cachedPointsLang = wb.currentLang;
  wb.timelinePoints = buildTimelinePoints(nodes, {
    liveTick: t("timeline.liveTick"),
    liveSummary: t("timeline.liveSummary"),
  });
}

export function renderAeonTimelineRuler(activeScrubberDate: string | null) {
  if (typeof document === "undefined") return;

  const projId = wb.SNAP?.active_project_id ?? null;
  if (projId !== wb.timelineViewportProjectId) {
    wb.timelineViewportProjectId = projId;
    wb.timelineZoom = 1;
    wb.timelinePanRatio = 0;
    wb.timelineHoveredIdx = -1;
    wb.pendingScrubberTimestamp = undefined;
    lastAppliedScrubberIdx = -1;
  }

  ensureTimelinePointsUpToDate();

  const rulerEl = document.getElementById("aeon-timeline-ticks");
  const wrapEl = document.getElementById("kinetic-track-wrap");
  if (!rulerEl) return;

  const effectiveScrubberDate =
    wb.pendingScrubberTimestamp !== undefined ? wb.pendingScrubberTimestamp : activeScrubberDate;

  const totalCount = wb.timelinePoints.length;
  let activeIdx = wb.timelinePoints.findIndex(
    (pt) => (pt.date === null && effectiveScrubberDate === null) || pt.date === effectiveScrubberDate,
  );
  if (activeIdx < 0) {
    activeIdx = Math.max(0, totalCount - 1);
  }

  lastAppliedScrubberIdx = activeIdx;
  lastAppliedScrubberDate = wb.timelinePoints[activeIdx]?.date ?? null;
  lastAppliedPointsRef = wb.timelinePoints;

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  if (slider) {
    slider.max = String(Math.max(1, totalCount - 1));
    slider.value = String(activeIdx);
  }

  const metricsEl = document.getElementById("timeline-metrics-strip");
  if (metricsEl && wb.SNAP) {
    const vis = wb.SNAP.latest_frame.active_visible_nodes_at_scrubber;
    const res = wb.SNAP.latest_frame.restored_falsified_nodes_at_scrubber;
    const fal = wb.SNAP.overview.falsified_nodes;
    const unitSuffix = t("timeline.unitItems") ? ` ${escapeHtml(t("timeline.unitItems"))}` : "";
    const restoredPillHtml =
      res > 0
        ? `<span class="tl-metric-pill restored-active">${escapeHtml(t("timeline.restored"))} <strong>${res}</strong>${unitSuffix}</span>`
        : "";
    const falsifiedPillHtml =
      fal > 0
        ? `<span class="tl-metric-pill">${escapeHtml(t("timeline.falsified"))} <strong>${fal}</strong>${unitSuffix}</span>`
        : "";
    metricsEl.innerHTML = `
      <span class="tl-metric-pill">${escapeHtml(t("timeline.vis"))} <strong>${vis}</strong>${unitSuffix}</span>
      ${restoredPillHtml}
      ${falsifiedPillHtml}
    `;
  }

  const trackWidthPx = getTrackWidthPx(wrapEl);
  const clampedVp = clampTimelineViewport(
    { zoom: wb.timelineZoom, panRatio: wb.timelinePanRatio },
    totalCount,
    trackWidthPx,
  );
  wb.timelineZoom = clampedVp.zoom;
  wb.timelinePanRatio = clampedVp.panRatio;

  const colWidthPx = computeTimelineColumnWidthPx(totalCount, trackWidthPx, wb.timelineZoom);
  const lodTier = resolveTimelineLodTier(colWidthPx);
  if (wrapEl) {
    wrapEl.setAttribute("data-timeline-lod", lodTier);
  }

  if (lodTier === "spectrum") {
    if (rulerEl.dataset.renderedMode !== "spectrum") {
      rulerEl.dataset.renderedMode = "spectrum";
      rulerEl.style.display = "block";
      rulerEl.style.gridTemplateColumns = "";
      rulerEl.innerHTML = `<canvas class="aeon-spectrum-canvas"></canvas><div class="aeon-spectrum-labels"></div>`;
      lastTimelineRulerSignature = "";
      lastSparseLabelsSignature = "";
    }

    const labelsContainer = rulerEl.querySelector<HTMLElement>(".aeon-spectrum-labels");
    if (labelsContainer) {
      const sparseLabels = computeSparseTimelineLabels(
        wb.timelinePoints,
        trackWidthPx,
        wb.timelineZoom,
        wb.timelinePanRatio,
      );
      const sparseSig = `${wb.currentLang}|${sparseLabels
        .map((l) => `${l.idx}:${l.label}:${l.leftPct.toFixed(2)}`)
        .join(",")}`;
      if (sparseSig !== lastSparseLabelsSignature) {
        lastSparseLabelsSignature = sparseSig;
        labelsContainer.innerHTML = sparseLabels
          .map(
            (l) =>
              `<div class="aeon-spectrum-label ${l.idx === activeIdx ? "active" : ""} ${l.isMilestone ? "milestone" : ""}" data-tick-idx="${l.idx}" style="left:${l.leftPct.toFixed(3)}%"><i class="aeon-spectrum-major-tick"></i><span>${escapeHtml(l.label)}</span></div>`,
          )
          .join("");
      }
    }
  } else {
    // `"full"` or `"compact"` tier: render only the visible slice when zoomed in.
    const isZoomed = wb.timelineZoom > 1.015;
    const { startIdx, endIdx } = computeTimelineVisibleIndexRange(
      totalCount,
      wb.timelineZoom,
      wb.timelinePanRatio,
    );

    const pointsSliceSig = wb.timelinePoints
      .slice(startIdx, endIdx + 1)
      .map(
        (pt, localIdx) =>
          `${startIdx + localIdx}:${pt.date ?? "LIVE"}:${pt.label}:${lodTier === "full" ? pt.summary : ""}:${pt.factCount}:${pt.noteCount}:${pt.decisionCount}:${pt.falsifiedCount}`,
      )
      .join("|");
    const rulerSignature = `${lodTier}|${isZoomed ? `${wb.timelineZoom.toFixed(4)}:${wb.timelinePanRatio.toFixed(5)}` : "1x"}|${startIdx}-${endIdx}|${pointsSliceSig}`;

    rulerEl.dataset.renderedMode = lodTier;
    if (isZoomed) {
      rulerEl.style.display = "block";
      rulerEl.style.gridTemplateColumns = "";
    } else {
      rulerEl.style.display = "grid";
      rulerEl.style.gridTemplateColumns = `repeat(${totalCount}, minmax(0, 1fr))`;
    }

    if (lastTimelineRulerSignature !== rulerSignature) {
      lastTimelineRulerSignature = rulerSignature;
      lastSparseLabelsSignature = "";
      const itemsHtml: string[] = [];
      for (let idx = startIdx; idx <= endIdx; idx++) {
        const pt = wb.timelinePoints[idx]!;
        const isSelected = idx === activeIdx;
        const isPassed = idx <= activeIdx;
        const isHovered = idx === wb.timelineHoveredIdx && !isSelected;
        const fH = Math.min(9, 2 + pt.factCount * 2);
        const nH = Math.min(9, 2 + pt.noteCount * 2);
        const dH = Math.min(9, 2 + pt.decisionCount * 2);
        const xH = pt.falsifiedCount > 0 ? Math.min(9, 3 + pt.falsifiedCount * 2) : 0;
        const milestoneClass =
          pt.date !== null && pt.falsifiedCount > 0
            ? "milestone-falsified"
            : pt.date !== null && pt.decisionCount > 0
              ? "milestone-decision"
              : "";
        const posStyle = isZoomed
          ? (() => {
              const g = computeTimelineViewportCellGeometryPct(
                idx,
                totalCount,
                wb.timelineZoom,
                wb.timelinePanRatio,
              );
              return ` style="position:absolute;top:0;bottom:0;left:${g.leftPct.toFixed(4)}%;width:${g.widthPct.toFixed(4)}%"`;
            })()
          : "";

        itemsHtml.push(`<div class="aeon-tick-item ${isSelected ? "active" : ""} ${isPassed ? "passed" : ""} ${isHovered ? "hovered" : ""} ${milestoneClass}" data-tick-idx="${idx}"${posStyle}>
          <div class="aeon-vernier-subticks"><i></i><i></i><i></i><i></i><i></i></div>
          <div class="aeon-tick-top-row">
            <div class="aeon-tick-date-group">
              <div class="aeon-tick-pip"></div>
              <div class="aeon-tick-date">${escapeHtml(pt.label)}</div>
            </div>
            <div class="aeon-tick-density">
              <span class="density-bar fact" style="height:${fH}px"></span>
              <span class="density-bar note" style="height:${nH}px"></span>
              <span class="density-bar decision" style="height:${dH}px"></span>
              ${xH > 0 ? `<span class="density-bar falsified" style="height:${xH}px"></span>` : ""}
            </div>
          </div>
          ${lodTier === "full" ? `<div class="aeon-tick-sub">${escapeHtml(pt.summary)}</div>` : ""}
        </div>`);
      }
      rulerEl.innerHTML = itemsHtml.join("");
    }
  }

  updateKineticTrackVisuals(activeIdx, totalCount);
}

export function refreshTimelineRulerLayout(): void {
  const activeDate =
    wb.pendingScrubberTimestamp !== undefined
      ? wb.pendingScrubberTimestamp
      : (wb.SNAP?.scrubber_timestamp ?? null);
  renderAeonTimelineRuler(activeDate);
}

/** Single delegated hover preview across all LOD tiers, with neighbor context when columns are dense. */
export function updateTimelineHoverAtClientX(clientX: number): void {
  if (typeof document === "undefined") return;
  const wrapEl = document.getElementById("kinetic-track-wrap");
  const popoverEl = document.getElementById("timeline-hover-popover");
  const dockEl = document.getElementById("aeon-scrubber-dock");
  const totalCount = wb.timelinePoints.length;
  if (!wrapEl || !popoverEl || totalCount === 0) return;

  const trackRect = wrapEl.getBoundingClientRect();
  if (trackRect.width <= 0) return;

  if (wb.timelineMoreMenuOpen) return;

  const vpRatio = (clientX - trackRect.left) / trackRect.width;
  const hoverIdx = resolveTimelineTickIndexFromViewport(
    vpRatio,
    totalCount,
    wb.timelineZoom,
    wb.timelinePanRatio,
  );
  const pt = wb.timelinePoints[hoverIdx];
  if (!pt) return;

  if (wb.timelineHoveredIdx !== hoverIdx) {
    wb.timelineHoveredIdx = hoverIdx;
    updateKineticTrackVisuals(getCurrentScrubberIndex(), totalCount);
  }

  const colWidthPx = computeTimelineColumnWidthPx(totalCount, trackRect.width, wb.timelineZoom);
  const lodTier = resolveTimelineLodTier(colWidthPx);
  const showDenseContext = colWidthPx < 30 && totalCount > 8;
  const popSig = `${wb.currentLang}|${hoverIdx}|${pt.date ?? "LIVE"}|${pt.summary}|${pt.nodeIds.length}|${showDenseContext ? "dense" : lodTier}`;

  if (popSig !== lastHoverPopoverSignature) {
    lastHoverPopoverSignature = popSig;
    const isAllLive = pt.nodeIds.length === 1 && pt.nodeIds[0] === "ALL";
    const visibleChips = pt.nodeIds
      .slice(0, 6)
      .map((id) => {
        const label = id === "ALL" ? t("timeline.allCurrentNodes") : id;
        return `<span class="tl-pop-node-chip">${escapeHtml(label)}</span>`;
      })
      .join("");
    const overflowChip =
      !isAllLive && pt.nodeIds.length > 6
        ? `<span class="tl-pop-node-chip tl-pop-node-more">+${pt.nodeIds.length - 6}</span>`
        : "";
    const countMeta =
      wb.currentLang === "zh"
        ? `事实 ${pt.factCount} · 推演 ${pt.noteCount} · 决策 ${pt.decisionCount}${pt.falsifiedCount > 0 ? ` · 已失效 ${pt.falsifiedCount}` : ""}`
        : `${pt.factCount} Facts · ${pt.noteCount} Notes · ${pt.decisionCount} Decisions${pt.falsifiedCount > 0 ? ` · ${pt.falsifiedCount} Invalidated` : ""}`;

    let denseFooterHtml = "";
    if (showDenseContext) {
      const fromIdx = Math.max(0, hoverIdx - 2);
      const toIdx = Math.min(totalCount - 1, hoverIdx + 2);
      const neighborChips: string[] = [];
      for (let k = fromIdx; k <= toIdx; k++) {
        const np = wb.timelinePoints[k]!;
        const isCurrent = k === hoverIdx;
        const isPivot = np.date !== null && (np.falsifiedCount > 0 || np.decisionCount > 0);
        neighborChips.push(
          `<span class="tl-pop-neighbor-pill ${isCurrent ? "current" : ""} ${isPivot ? "pivot" : ""}">${escapeHtml(np.label)}</span>`,
        );
      }
      denseFooterHtml = `
        <div class="tl-pop-dense-neighbors">
          <span class="tl-pop-dense-tag">${escapeHtml(t("timeline.nearbySlices"))}</span>
          <div class="tl-pop-neighbor-list">${neighborChips.join("")}</div>
        </div>
        <div class="tl-pop-dense-hint">${escapeHtml(t("timeline.denseHint"))}</div>
      `;
    } else if (lodTier === "spectrum") {
      denseFooterHtml = `<div class="tl-pop-dense-hint">${escapeHtml(t("timeline.denseHint"))}</div>`;
    }

    popoverEl.innerHTML = `
      <div class="tl-pop-header">
        <strong>${escapeHtml(pt.date ?? t("timeline.liveHead"))}</strong>
        <span>${escapeHtml(countMeta)}</span>
      </div>
      <div class="tl-pop-summary">${escapeHtml(pt.summary)}</div>
      <div class="tl-pop-nodes">${visibleChips}${overflowChip}</div>
      ${denseFooterHtml}
    `;
  }

  if (dockEl) {
    const dockRect = dockEl.getBoundingClientRect();
    const geom = computeTimelineViewportCellGeometryPct(
      hoverIdx,
      totalCount,
      wb.timelineZoom,
      wb.timelinePanRatio,
    );
    const cellCenterClientX = trackRect.left + (geom.centerPct / 100) * trackRect.width;
    const relCenterX = cellCenterClientX - dockRect.left;
    const clampedX = Math.max(156, Math.min(Math.max(156, dockRect.width - 156), relCenterX));
    popoverEl.style.left = `${clampedX}px`;
  }
  popoverEl.classList.add("visible");
}

export function hideTimelineHoverPopover(): void {
  if (typeof document === "undefined") return;
  if (wb.timelineHoveredIdx !== -1) {
    wb.timelineHoveredIdx = -1;
    updateKineticTrackVisuals(getCurrentScrubberIndex(), wb.timelinePoints.length);
  }
  document.getElementById("timeline-hover-popover")?.classList.remove("visible");
}

function renderTimelineMoreMenuContent(menuEl: HTMLElement): void {
  const pivotCount = countTimelineMilestones(wb.timelinePoints);
  const kfOn = wb.timelineKeyframesOnly;
  const followOn = wb.timelineFollowCamera;
  const structSig = `${wb.currentLang}|${pivotCount}`;
  const existingKfItem = menuEl.querySelector<HTMLElement>('[data-timeline-more-item="keyframes"]');
  const existingFollowItem = menuEl.querySelector<HTMLElement>(
    '[data-timeline-more-item="follow-camera"]',
  );

  // Update toggle states in place when locale and milestone count are unchanged so a click inside
  // `#timeline-more-menu` never detaches `ev.target` (PIT-47) and switch animations run smoothly.
  if (menuEl.dataset.renderedStructSig === structSig && existingKfItem && existingFollowItem) {
    existingKfItem.classList.toggle("is-on", kfOn);
    existingKfItem.setAttribute("aria-checked", kfOn ? "true" : "false");
    existingKfItem.querySelector(".tl-more-switch")?.classList.toggle("is-on", kfOn);

    existingFollowItem.classList.toggle("is-on", followOn);
    existingFollowItem.setAttribute("aria-checked", followOn ? "true" : "false");
    existingFollowItem.querySelector(".tl-more-switch")?.classList.toggle("is-on", followOn);
    return;
  }

  menuEl.dataset.renderedStructSig = structSig;
  menuEl.innerHTML = `
    <div class="tl-more-menu-header">${escapeHtml(t("timeline.moreHeader"))}</div>
    <button type="button" class="tl-more-item ${kfOn ? "is-on" : ""}" role="menuitemcheckbox" aria-checked="${kfOn ? "true" : "false"}" data-timeline-more-item="keyframes">
      <span class="tl-more-item-icon" aria-hidden="true">
        <svg class="ks-svg-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15.5H8"/><circle cx="10.5" cy="15.5" r="2.5"/><path d="M12.27 13.73L20 6"/><path d="M15.5 6H20v4.5"/></svg>
      </span>
      <span class="tl-more-item-body">
        <span class="tl-more-item-title-row">
          <span class="tl-more-item-title">${escapeHtml(t("timeline.keyframeTitle"))}</span>
          <span class="tl-more-item-badge">${escapeHtml(tf("timeline.keyframeCount", { count: pivotCount }))}</span>
        </span>
        <span class="tl-more-item-desc">${escapeHtml(t("timeline.keyframeDesc"))}</span>
      </span>
      <span class="tl-more-switch ${kfOn ? "is-on" : ""}" aria-hidden="true"><i class="tl-more-switch-thumb"></i></span>
    </button>
    <button type="button" class="tl-more-item ${followOn ? "is-on" : ""}" role="menuitemcheckbox" aria-checked="${followOn ? "true" : "false"}" data-timeline-more-item="follow-camera">
      <span class="tl-more-item-icon" aria-hidden="true">
        <svg class="ks-svg-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M3 8V5a2 2 0 0 1 2-2h3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M21 16v3a2 2 0 0 1-2 2h-3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/></svg>
      </span>
      <span class="tl-more-item-body">
        <span class="tl-more-item-title-row">
          <span class="tl-more-item-title">${escapeHtml(t("timeline.followCameraTitle"))}</span>
        </span>
        <span class="tl-more-item-desc">${escapeHtml(t("timeline.followCameraDesc"))}</span>
      </span>
      <span class="tl-more-switch ${followOn ? "is-on" : ""}" aria-hidden="true"><i class="tl-more-switch-thumb"></i></span>
    </button>
  `;
}

export function isTimelineMoreMenuOpen(): boolean {
  return wb.timelineMoreMenuOpen;
}

export function openTimelineMoreMenu(): void {
  if (typeof document === "undefined") return;
  const moreBtn = document.getElementById("timeline-more-btn");
  const menuEl = document.getElementById("timeline-more-menu");
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (!moreBtn || !menuEl) return;

  wb.timelineMoreMenuOpen = true;
  hideTimelineHoverPopover();
  renderTimelineMoreMenuContent(menuEl);
  menuEl.hidden = false;

  if (dockEl) {
    const dockRect = dockEl.getBoundingClientRect();
    const btnRect = moreBtn.getBoundingClientRect();
    if (dockRect.width > 0 && btnRect.width > 0) {
      const relCenterX = btnRect.left + btnRect.width / 2 - dockRect.left;
      const halfW = Math.max(142, (menuEl.offsetWidth || 296) / 2);
      const clampedX = Math.max(
        halfW + 8,
        Math.min(Math.max(halfW + 8, dockRect.width - halfW - 8), relCenterX),
      );
      menuEl.style.left = `${clampedX}px`;
    }
  }
  menuEl.setAttribute("aria-hidden", "false");
  menuEl.classList.add("visible");
  updateKineticTrackVisuals(getCurrentScrubberIndex(), wb.timelinePoints.length);
}

export function closeTimelineMoreMenu(): void {
  if (!wb.timelineMoreMenuOpen && typeof document === "undefined") return;
  wb.timelineMoreMenuOpen = false;
  if (typeof document === "undefined") return;
  const menuEl = document.getElementById("timeline-more-menu");
  if (menuEl) {
    menuEl.classList.remove("visible");
    menuEl.setAttribute("aria-hidden", "true");
    menuEl.hidden = true;
  }
  const moreBtn = document.getElementById("timeline-more-btn");
  if (moreBtn) {
    moreBtn.classList.remove("menu-open");
    moreBtn.setAttribute("aria-expanded", "false");
  }
}

export function toggleTimelineMoreMenu(): void {
  if (wb.timelineMoreMenuOpen) {
    closeTimelineMoreMenu();
  } else {
    openTimelineMoreMenu();
  }
}

export function stepTimelineBy(
  direction: -1 | 1,
  forceMilestone = false,
  announceToast = true,
): void {
  if (wb.timelinePoints.length === 0) return;
  stopTimelinePlayback();
  const curIdx = getCurrentScrubberIndex();
  const useMilestone = forceMilestone || wb.timelineKeyframesOnly;
  const nextIdx = useMilestone
    ? findAdjacentTimelineMilestoneIndex(wb.timelinePoints, curIdx, direction)
    : Math.max(0, Math.min(wb.timelinePoints.length - 1, curIdx + direction));
  applyScrubberIndex(nextIdx, announceToast, { keepInView: true });
}

export function resetTimelineViewportZoom(): void {
  if (wb.timelineZoom <= 1.001 && wb.timelinePanRatio === 0) return;
  wb.timelineZoom = 1;
  wb.timelinePanRatio = 0;
  refreshTimelineRulerLayout();
}

export function toggleTimelineKeyframesMode(): void {
  wb.timelineKeyframesOnly = !wb.timelineKeyframesOnly;
  updateKineticTrackVisuals(getCurrentScrubberIndex(), wb.timelinePoints.length);
}

export function toggleTimelineFollowCameraMode(): void {
  wb.timelineFollowCamera = !wb.timelineFollowCamera;
  const curIdx = getCurrentScrubberIndex();
  updateKineticTrackVisuals(curIdx, wb.timelinePoints.length);
  if (wb.timelineFollowCamera) {
    revealOnCanvas({ kind: "timeSlice", point: wb.timelinePoints[curIdx] });
  }
}

function updatePlayButtonUi() {
  if (typeof document === "undefined") return;
  const speedBtn = document.getElementById("timeline-speed-btn") as HTMLButtonElement | null;
  if (speedBtn) {
    const formattedSpeed = formatTimelinePlaybackSpeed(wb.timelinePlaybackSpeed);
    if (speedBtn.textContent !== formattedSpeed) {
      speedBtn.textContent = formattedSpeed;
    }
  }
  const playBtn = document.getElementById("timeline-play-btn") as HTMLButtonElement | null;
  if (!playBtn) return;
  if (wb.timelinePlaying) {
    playBtn.innerHTML = `<svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>`;
    playBtn.classList.add("playing");
    const tip = t("timeline.pauseTip");
    playBtn.setAttribute("data-i18n-title", "timeline.pauseTip");
    playBtn.setAttribute("aria-label", tip);
    playBtn.title = tip;
  } else {
    playBtn.innerHTML = `<svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
    playBtn.classList.remove("playing");
    const tip = t("timeline.playTip");
    playBtn.setAttribute("data-i18n-title", "timeline.playTip");
    playBtn.setAttribute("aria-label", tip);
    playBtn.title = tip;
  }
}

function scheduleNextPlaybackStep(): void {
  if (!wb.timelinePlaying) return;
  const curIdx = getCurrentScrubberIndex();
  const delayMs = computeTimelinePlaybackStepDelayMs(
    wb.timelinePoints,
    curIdx,
    wb.timelinePlaybackSpeed,
    wb.timelineKeyframesOnly,
    wb.timelineFollowCamera,
    wb.timelineFollowCamera ? lastStepBaseLeadSec : 0,
  );
  timelinePlayTimer = setTimeout(() => {
    timelinePlayTimer = null;
    if (!wb.timelinePlaying) return;
    const nowIdx = getCurrentScrubberIndex();
    if (nowIdx >= wb.timelinePoints.length - 1) {
      stopTimelinePlayback();
      return;
    }
    const nextIdx = wb.timelineKeyframesOnly
      ? findAdjacentTimelineMilestoneIndex(wb.timelinePoints, nowIdx, 1)
      : nowIdx + 1;
    applyScrubberIndex(nextIdx, false, { keepInView: true });
    if (nextIdx >= wb.timelinePoints.length - 1) {
      stopTimelinePlayback();
      return;
    }
    scheduleNextPlaybackStep();
  }, delayMs);
}

export function toggleTimelinePlayback() {
  if (wb.timelinePlaying) {
    stopTimelinePlayback();
    return;
  }
  if (wb.timelinePoints.length <= 1) return;
  wb.timelinePlaying = true;
  updatePlayButtonUi();

  const curIdx = getCurrentScrubberIndex();
  if (curIdx >= wb.timelinePoints.length - 1) {
    applyScrubberIndex(0, false, { keepInView: true, isPlaybackRestart: true });
  }
  scheduleNextPlaybackStep();
}

export function stopTimelinePlayback() {
  wb.timelinePlaying = false;
  if (timelinePlayTimer) {
    clearTimeout(timelinePlayTimer);
    timelinePlayTimer = null;
  }
  updatePlayButtonUi();
}
