import { wb } from "../core/state.ts";
import {
  applyScrubberIndex,
  resolveTimelineTickIndexFromRatio,
  stopTimelinePlayback,
  toggleTimelinePlayback,
} from "./timeline.ts";

export function wireTimelineControls(): void {
  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  const trackWrap = document.getElementById("kinetic-track-wrap");
  const trackGhost = document.getElementById("kinetic-track-ghost");
  const prevBtn = document.getElementById("timeline-prev-btn");
  const nextBtn = document.getElementById("timeline-next-btn");
  const playBtn = document.getElementById("timeline-play-btn");
  const speedBtn = document.getElementById("timeline-speed-btn");

  if (scrubber) {
    scrubber.oninput = () => {
      stopTimelinePlayback();
      const idx = Number(scrubber.value);
      applyScrubberIndex(idx, false);
    };
  }
  if (scrubberLabel) {
    scrubberLabel.onclick = () => {
      stopTimelinePlayback();
      applyScrubberIndex(wb.timelinePoints.length - 1, true);
    };
  }
  let isScrubbingTimelineTrack = false;
  const scrubTrackAtClientX = (clientX: number, announceToast: boolean) => {
    if (!trackWrap || wb.timelinePoints.length === 0) return;
    const r = trackWrap.getBoundingClientRect();
    if (r.width <= 0) return;
    const idx = resolveTimelineTickIndexFromRatio(
      (clientX - r.left) / r.width,
      wb.timelinePoints.length,
    );
    stopTimelinePlayback();
    applyScrubberIndex(idx, announceToast);
  };
  if (trackWrap) {
    trackWrap.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      isScrubbingTimelineTrack = true;
      scrubTrackAtClientX(ev.clientX, false);
    });
    trackWrap.addEventListener("mousemove", (ev) => {
      const r = trackWrap.getBoundingClientRect();
      if (trackGhost && r.width > 0) {
        const pct = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
        trackGhost.style.left = `${pct}%`;
      }
      if (isScrubbingTimelineTrack) {
        scrubTrackAtClientX(ev.clientX, false);
      }
    });
    window.addEventListener("mouseup", () => {
      isScrubbingTimelineTrack = false;
    });
  }
  if (prevBtn) {
    prevBtn.onclick = () => {
      stopTimelinePlayback();
      const cur = scrubber ? Number(scrubber.value) : wb.timelinePoints.length - 1;
      applyScrubberIndex(Math.max(0, cur - 1), true);
    };
  }
  if (nextBtn) {
    nextBtn.onclick = () => {
      stopTimelinePlayback();
      const cur = scrubber ? Number(scrubber.value) : 0;
      applyScrubberIndex(Math.min(wb.timelinePoints.length - 1, cur + 1), true);
    };
  }
  if (playBtn) {
    playBtn.onclick = () => toggleTimelinePlayback();
  }
  if (speedBtn) {
    speedBtn.onclick = () => {
      const speeds = [1.0, 1.5, 2.0];
      const nextIdx = (speeds.indexOf(wb.timelinePlaybackSpeed) + 1) % speeds.length;
      wb.timelinePlaybackSpeed = speeds[nextIdx];
      speedBtn.textContent = `${wb.timelinePlaybackSpeed.toFixed(1)}×`;
      if (wb.timelinePlaying) {
        stopTimelinePlayback();
        toggleTimelinePlayback();
      }
    };
  }
}
