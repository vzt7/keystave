// Timeline dock: keyframes, ruler, scrubber and playback.
import { statusAccentColor } from "../canvas/drawPrimitives.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t, TIMELINE_SUMMARIES_I18N } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { TimelineKeyframePoint } from "../core/types.ts";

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

function computeDynamicTimelinePoints(): TimelineKeyframePoint[] {
  const dateMap = new Map<
    string,
    {
      factCount: number;
      noteCount: number;
      decisionCount: number;
      falsifiedCount: number;
      nodeIds: string[];
      firstContent: string;
    }
  >();

  for (const d of ["2026-06-17", "2026-06-18", "2026-06-19", "2026-06-20", "2026-06-26"]) {
    dateMap.set(d, {
      factCount: 0,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 0,
      nodeIds: [],
      firstContent: "",
    });
  }

  if (wb.SNAP?.scene?.nodes) {
    for (const n of wb.SNAP.scene.nodes) {
      const d = n.event_time || n.recorded_at;
      if (!d) continue;
      let entry = dateMap.get(d);
      if (!entry) {
        entry = {
          factCount: 0,
          noteCount: 0,
          decisionCount: 0,
          falsifiedCount: 0,
          nodeIds: [],
          firstContent: "",
        };
        dateMap.set(d, entry);
      }
      const cleanId = `#${n.node_id.replace(/^#/, "")}`;
      if (!entry.nodeIds.includes(cleanId)) {
        entry.nodeIds.push(cleanId);
      }
      if (!entry.firstContent && n.content) {
        entry.firstContent = n.content;
      }
      if (n.node_type === "fact") entry.factCount++;
      else if (n.node_type === "decision" || n.node_type === "outcome") entry.decisionCount++;
      else entry.noteCount++;

      if (n.invalidated_at) {
        let invEntry = dateMap.get(n.invalidated_at);
        if (!invEntry) {
          invEntry = {
            factCount: 0,
            noteCount: 0,
            decisionCount: 0,
            falsifiedCount: 0,
            nodeIds: [],
            firstContent: "",
          };
          dateMap.set(n.invalidated_at, invEntry);
        }
        invEntry.falsifiedCount++;
        if (!invEntry.nodeIds.includes(cleanId)) {
          invEntry.nodeIds.push(cleanId);
        }
      }
    }
  }

  const sortedDates = Array.from(dateMap.keys()).sort();
  const summaries = TIMELINE_SUMMARIES_I18N[wb.currentLang];
  const points: TimelineKeyframePoint[] = sortedDates.map((d) => {
    const info = dateMap.get(d)!;
    const shortLabel = d.length >= 10 ? d.slice(5, 10) : d;
    const summary =
      summaries[d] ||
      formatTimelineItemSummary(info.firstContent, t("timeline.liveSummary"));
    return {
      date: d,
      label: shortLabel,
      summary,
      factCount: info.factCount,
      noteCount: info.noteCount,
      decisionCount: info.decisionCount,
      falsifiedCount: info.falsifiedCount,
      nodeIds: info.nodeIds,
    };
  });

  const totalNodes = wb.SNAP?.scene?.nodes?.length ?? 0;
  points.push({
    date: null,
    label: t("timeline.liveTick"),
    summary: t("timeline.liveSummary"),
    factCount: Math.max(1, Math.round(totalNodes * 0.4)),
    noteCount: Math.max(1, Math.round(totalNodes * 0.3)),
    decisionCount: Math.max(1, Math.round(totalNodes * 0.3)),
    falsifiedCount: wb.SNAP?.overview?.falsified_nodes ?? 1,
    nodeIds: ["ALL"],
  });

  return points;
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
  wb.timelinePoints = computeDynamicTimelinePoints();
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
