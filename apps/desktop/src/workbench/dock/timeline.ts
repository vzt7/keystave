// Timeline dock: keyframes, ruler, scrubber and playback.
import { dayOf } from "../canvas/asOfTime.ts";
import { statusAccentColor } from "../canvas/drawPrimitives.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout, TimelineKeyframePoint } from "../core/types.ts";

let timelinePlayTimer: ReturnType<typeof setInterval> | null = null;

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
  "node_id" | "node_type" | "status" | "event_time" | "recorded_at" | "invalidated_at" | "content"
>;

/** `recorded_at` of a node with no date at all (storage-and-schema.md §2.1): not a day anything happened. */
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
  return { factCount: 0, noteCount: 0, decisionCount: 0, falsifiedCount: 0, nodeIds: new Set(), firstContent: "" };
}

/** Adds one node of `nodeType` to `tally`. Tallies are local accumulators: one pass, no copies, for 10k-node scenes. */
function countNodeType(tally: TimelineDayTally, nodeType: string): void {
  if (nodeType === "fact") tally.factCount += 1;
  else if (nodeType === "decision" || nodeType === "outcome") tally.decisionCount += 1;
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
      countNodeType(tally, n.node_type);
    }
    if (n.invalidated_at) {
      const tally = tallyOn(dayOf(n.invalidated_at));
      noteNode(tally, nodeId, n.content);
      tally.falsifiedCount += 1;
    }
    countNodeType(live, n.node_type);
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

export function triggerSmoothTemporalSliceTransition(pt: TimelineKeyframePoint | undefined) {
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.45);
  if (!wb.SNAP?.scene?.nodes) return;
  const sliceIds = new Set(
    (pt?.nodeIds ?? [])
      .filter((id) => id !== "ALL")
      .map((id) => id.replace(/^#/, "")),
  );
  const targetDate = pt?.date ?? null;
  for (const n of wb.SNAP.scene.nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    const key = `${cleanId}::${n.branch_id}`;
    const isDirectSliceEvent =
      sliceIds.has(cleanId) ||
      (targetDate !== null &&
        (n.event_time === targetDate ||
          n.recorded_at.slice(0, 10) === targetDate ||
          (n.invalidated_at && n.invalidated_at.slice(0, 10) === targetDate)));
    const existing = wb.nodeTemporalStateMap.get(key);
    if (existing) {
      if (isDirectSliceEvent) {
        existing.pulse = 1.0;
      } else if (targetDate === null && existing.presence < 0.95) {
        existing.pulse = 0.85;
      }
    } else if (isDirectSliceEvent) {
      wb.nodeTemporalStateMap.set(key, {
        presence: 0.0,
        pulse: 1.0,
        accentHex: statusAccentColor(n.status, n.branch_id),
      });
    }
  }
}

export function applyScrubberIndex(idx: number, announceToast = false) {
  if (wb.timelinePoints.length === 0) return;
  const clampedIdx = Math.max(0, Math.min(wb.timelinePoints.length - 1, idx));
  const pt = wb.timelinePoints[clampedIdx];

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  if (slider) {
    slider.max = String(Math.max(1, wb.timelinePoints.length - 1));
    slider.value = String(clampedIdx);
  }

  updateKineticTrackVisuals(clampedIdx, wb.timelinePoints.length);
  triggerSmoothTemporalSliceTransition(pt);
  wb.pluginHost?.emitTemporalChange(pt?.date ?? "LIVE");
  void callIpc("set_scrubber_timestamp", { timestamp: pt?.date ?? null });

  if (announceToast) {
    showToast(
      pt?.date ? `${t("timeline.slicePrefix")}${pt.date} · ${pt.summary}` : t("timeline.liveHead"),
      "TIMELINE",
    );
  }
}

let lastTimelineRulerSignature = "";

export function resolveTimelineTickIndexFromRatio(
  ratio: number,
  totalCount: number,
): number {
  if (totalCount <= 1) return 0;
  const clamped = Math.max(0, Math.min(0.999999, Number.isFinite(ratio) ? ratio : 0));
  return Math.max(0, Math.min(totalCount - 1, Math.floor(clamped * totalCount)));
}

export function computeTimelinePlayheadLeftPct(
  activeIdx: number,
  totalCount: number,
  tickOffsetLeft?: number,
  tickOffsetWidth?: number,
  trackClientWidth?: number,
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
    return Math.max(0, Math.min(100, (centerPx / trackClientWidth) * 100));
  }
  return ((clampedIdx + 0.5) / totalCount) * 100;
}

function updateKineticTrackVisuals(activeIdx: number, totalCount: number) {
  const fillEl = document.getElementById("kinetic-track-fill");
  const thumbEl = document.getElementById("kinetic-thumb-beacon");
  const wrapEl = document.getElementById("kinetic-track-wrap");
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  const labelEl = document.getElementById("time-scrubber-label");
  const textEl = document.getElementById("time-scrubber-text");
  const summaryEl = document.getElementById("timeline-active-summary");

  let activeTickEl: HTMLElement | null = null;
  if (rulerEl) {
    rulerEl.querySelectorAll<HTMLElement>(".aeon-tick-item").forEach((tickEl) => {
      const idx = Number(tickEl.dataset.tickIdx ?? -1);
      const isSelected = idx === activeIdx;
      const isPassed = idx <= activeIdx;
      tickEl.classList.toggle("active", isSelected);
      tickEl.classList.toggle("passed", isPassed);
      if (isSelected) {
        activeTickEl = tickEl;
      }
    });
  }

  const cellCenterPct = computeTimelinePlayheadLeftPct(
    activeIdx,
    totalCount,
    (activeTickEl as HTMLElement | null)?.offsetLeft,
    (activeTickEl as HTMLElement | null)?.offsetWidth,
    wrapEl?.clientWidth,
  );

  const pt = wb.timelinePoints[activeIdx];
  const isHistorical = Boolean(pt && pt.date !== null);

  if (fillEl) fillEl.style.width = `${cellCenterPct}%`;
  if (thumbEl) thumbEl.style.left = `${cellCenterPct}%`;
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

export function renderAeonTimelineRuler(activeScrubberDate: string | null) {
  wb.timelinePoints = buildTimelinePoints(wb.SNAP?.scene?.nodes ?? [], {
    liveTick: t("timeline.liveTick"),
    liveSummary: t("timeline.liveSummary"),
  });
  const rulerEl = document.getElementById("aeon-timeline-ticks");
  if (!rulerEl) return;

  let activeIdx = wb.timelinePoints.findIndex(
    (pt) => (pt.date === null && activeScrubberDate === null) || pt.date === activeScrubberDate,
  );
  if (activeIdx < 0) {
    activeIdx = wb.timelinePoints.length - 1;
  }

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  if (slider) {
    slider.max = String(Math.max(1, wb.timelinePoints.length - 1));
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

  const rulerSignature = wb.timelinePoints
    .map(
      (pt) =>
        `${pt.date ?? "LIVE"}:${pt.label}:${pt.summary}:${pt.factCount}:${pt.noteCount}:${pt.decisionCount}:${pt.falsifiedCount}:${pt.nodeIds.join(",")}`,
    )
    .join("|");

  rulerEl.style.gridTemplateColumns = `repeat(${wb.timelinePoints.length}, minmax(0, 1fr))`;

  if (lastTimelineRulerSignature !== rulerSignature) {
    lastTimelineRulerSignature = rulerSignature;
    rulerEl.innerHTML = wb.timelinePoints
      .map((pt, idx) => {
        const isSelected = idx === activeIdx;
        const isPassed = idx <= activeIdx;
        const fH = Math.min(8, 2 + pt.factCount * 2);
        const nH = Math.min(8, 2 + pt.noteCount * 2);
        const dH = Math.min(8, 2 + pt.decisionCount * 2);
        const xH = pt.falsifiedCount > 0 ? Math.min(8, 3 + pt.falsifiedCount * 2) : 0;

        return `<div class="aeon-tick-item ${isSelected ? "active" : ""} ${isPassed ? "passed" : ""}" data-tick-idx="${idx}" title="${escapeHtml(pt.summary)}">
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
          <div class="aeon-tick-sub">${escapeHtml(pt.summary)}</div>
        </div>`;
      })
      .join("");

    const popoverEl = document.getElementById("timeline-hover-popover");

    rulerEl.querySelectorAll<HTMLElement>(".aeon-tick-item").forEach((el) => {
      const idx = Number(el.dataset.tickIdx ?? wb.timelinePoints.length - 1);
      const pt = wb.timelinePoints[idx];

      el.onclick = () => {
        stopTimelinePlayback();
        applyScrubberIndex(idx, true);
      };

      el.onmouseenter = () => {
        if (!popoverEl || !pt) return;
        const chips = pt.nodeIds
          .slice(0, 6)
          .map((id) => {
            const label =
              id === "ALL" ? (wb.currentLang === "zh" ? "当前全部节点" : "All current nodes") : id;
            return `<span class="tl-pop-node-chip">${escapeHtml(label)}</span>`;
          })
          .join("");
        const countMeta =
          wb.currentLang === "zh"
            ? `事实 ${pt.factCount} · 推演 ${pt.noteCount} · 决策 ${pt.decisionCount}${pt.falsifiedCount > 0 ? ` · 已失效 ${pt.falsifiedCount}` : ""}`
            : `${pt.factCount} Facts · ${pt.noteCount} Notes · ${pt.decisionCount} Decisions${pt.falsifiedCount > 0 ? ` · ${pt.falsifiedCount} Invalidated` : ""}`;
        popoverEl.innerHTML = `
          <div class="tl-pop-header">
            <strong>${escapeHtml(pt.date ?? t("timeline.liveHead"))}</strong>
            <span>${escapeHtml(countMeta)}</span>
          </div>
          <div class="tl-pop-summary">${escapeHtml(pt.summary)}</div>
          <div class="tl-pop-nodes">${chips}</div>
        `;
        const dockRect = document.getElementById("aeon-scrubber-dock")?.getBoundingClientRect();
        const itemRect = el.getBoundingClientRect();
        if (dockRect) {
          const centerX = itemRect.left - dockRect.left + itemRect.width * 0.5;
          const clampedX = Math.max(140, Math.min(dockRect.width - 140, centerX));
          popoverEl.style.left = `${clampedX}px`;
        }
        popoverEl.classList.add("visible");
      };

      el.onmouseleave = () => {
        popoverEl?.classList.remove("visible");
      };
    });
  }

  updateKineticTrackVisuals(activeIdx, wb.timelinePoints.length);
}

function updatePlayButtonUi() {
  const playBtn = document.getElementById("timeline-play-btn");
  if (!playBtn) return;
  if (wb.timelinePlaying) {
    playBtn.innerHTML = `<svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg><span>${escapeHtml(t("timeline.pause"))}</span>`;
    playBtn.classList.add("playing");
  } else {
    playBtn.innerHTML = `<svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg><span>${escapeHtml(t("timeline.play"))}</span>`;
    playBtn.classList.remove("playing");
  }
}

export function toggleTimelinePlayback() {
  if (wb.timelinePlaying) {
    stopTimelinePlayback();
    return;
  }
  wb.timelinePlaying = true;
  updatePlayButtonUi();

  const slider = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  let curIdx = slider ? Number(slider.value) : 0;
  if (curIdx >= wb.timelinePoints.length - 1) {
    curIdx = 0;
    applyScrubberIndex(0, false);
  }

  const intervalMs = Math.round(1350 / wb.timelinePlaybackSpeed);
  timelinePlayTimer = setInterval(() => {
    if (!wb.timelinePlaying) return;
    curIdx++;
    if (curIdx >= wb.timelinePoints.length) {
      stopTimelinePlayback();
      return;
    }
    applyScrubberIndex(curIdx, false);
  }, intervalMs);
}

export function stopTimelinePlayback() {
  wb.timelinePlaying = false;
  if (timelinePlayTimer) {
    clearInterval(timelinePlayTimer);
    timelinePlayTimer = null;
  }
  updatePlayButtonUi();
}
