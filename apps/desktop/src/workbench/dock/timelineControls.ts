import { saveCanvasViewportStateToStorage } from "../canvas/viewport.ts";
import { eventTargetsElement } from "../core/dom.ts";
import { isReactOwned } from "../core/islands.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, syncBottomDockDomAttributes } from "./bottomDock.ts";
import { clearBottomDockHoverCloseTimer } from "./bottomDockControls.ts";
import {
  applyScrubberIndex,
  clampTimelineViewport,
  closeTimelineMoreMenu,
  computeFineScrubIndex,
  computeTimelineColumnWidthPx,
  formatTimelinePlaybackSpeed,
  getCurrentScrubberIndex,
  hideTimelineHoverPopover,
  isTimelineMoreMenuOpen,
  refreshTimelineRulerLayout,
  resetTimelineViewportZoom,
  resolveTimelineTickIndexFromViewport,
  stepTimelineBy,
  stepTimelineWheelViewport,
  stopTimelinePlayback,
  TIMELINE_PLAYBACK_SPEEDS,
  toggleTimelineFollowCameraMode,
  toggleTimelineKeyframesMode,
  toggleTimelineMoreMenu,
  toggleTimelinePlayback,
  updateTimelineHoverAtClientX,
} from "./timeline.ts";

let moreMenuOutsideListenerBound = false;

export function wireTimelineControls(): void {
  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  const trackWrap = document.getElementById("kinetic-track-wrap");
  const trackGhost = document.getElementById("kinetic-track-ghost");
  const prevBtn = document.getElementById("timeline-prev-btn");
  const nextBtn = document.getElementById("timeline-next-btn");
  const playBtn = document.getElementById("timeline-play-btn");
  const speedBtn = document.getElementById("timeline-speed-btn");
  const moreBtn = document.getElementById("timeline-more-btn");
  const moreMenu = document.getElementById("timeline-more-menu");
  const zoomResetBtn = document.getElementById("timeline-zoom-reset-btn");

  if (scrubber) {
    scrubber.addEventListener("input", () => {
      stopTimelinePlayback();
      const idx = Number(scrubber.value);
      applyScrubberIndex(idx, false, { keepInView: true });
    });
  }
  if (scrubberLabel) {
    scrubberLabel.addEventListener("click", () => {
      stopTimelinePlayback();
      applyScrubberIndex(wb.timelinePoints.length - 1, true, { keepInView: true });
    });
  }

  let isScrubbingTimelineTrack = false;
  let isPanningTimelineTrack = false;
  let isPointerInsideTrack = false;
  let isFineScrubActive = false;
  let fineDragAnchorX = 0;
  let fineDragAnchorIdx = 0;
  let panDragStartX = 0;
  let panDragStartRatio = 0;
  let wheelPanningClearTimer: ReturnType<typeof setTimeout> | null = null;

  const markTransientPanning = () => {
    if (!trackWrap) return;
    trackWrap.setAttribute("data-timeline-panning", "true");
    if (wheelPanningClearTimer) clearTimeout(wheelPanningClearTimer);
    wheelPanningClearTimer = setTimeout(() => {
      wheelPanningClearTimer = null;
      if (!isPanningTimelineTrack) {
        trackWrap.removeAttribute("data-timeline-panning");
      }
    }, 140);
  };

  const scrubDirectAtClientX = (
    clientX: number,
    announceToast: boolean,
    persistViewport = true,
    continuousScrub = false,
  ) => {
    if (!trackWrap || wb.timelinePoints.length === 0) return;
    const r = trackWrap.getBoundingClientRect();
    if (r.width <= 0) return;
    const idx = resolveTimelineTickIndexFromViewport(
      (clientX - r.left) / r.width,
      wb.timelinePoints.length,
      wb.timelineZoom,
      wb.timelinePanRatio,
    );
    stopTimelinePlayback();
    applyScrubberIndex(idx, announceToast, {
      keepInView: false,
      persistViewport,
      continuousScrub,
    });
  };

  if (trackWrap) {
    trackWrap.addEventListener("mouseenter", () => {
      isPointerInsideTrack = true;
    });

    trackWrap.addEventListener("mouseleave", () => {
      isPointerInsideTrack = false;
      if (!isScrubbingTimelineTrack && !isPanningTimelineTrack) {
        hideTimelineHoverPopover();
      }
    });

    const endTimelineTrackGesture = () => {
      if (!isScrubbingTimelineTrack && !isPanningTimelineTrack) return;
      const wasScrubbing = isScrubbingTimelineTrack;
      isScrubbingTimelineTrack = false;
      isPanningTimelineTrack = false;
      isFineScrubActive = false;
      trackWrap.removeAttribute("data-timeline-scrubbing");
      trackWrap.removeAttribute("data-timeline-panning");
      document.body.classList.remove("ks-timeline-dragging");
      if (wasScrubbing && wb.timelineFollowCamera) {
        saveCanvasViewportStateToStorage();
      }
      if (!isPointerInsideTrack) {
        hideTimelineHoverPopover();
      }
    };

    trackWrap.addEventListener("mousedown", (ev) => {
      if (wb.timelinePoints.length === 0) return;

      // Middle-drag or Alt+drag pans when zoomed in.
      if (ev.button === 1 || (ev.button === 0 && ev.altKey && wb.timelineZoom > 1.015)) {
        ev.preventDefault();
        clearBottomDockHoverCloseTimer();
        trackWrap.focus({ preventScroll: true });
        isPanningTimelineTrack = true;
        panDragStartX = ev.clientX;
        panDragStartRatio = wb.timelinePanRatio;
        trackWrap.setAttribute("data-timeline-panning", "true");
        document.body.classList.add("ks-timeline-dragging");
        return;
      }

      if (ev.button !== 0) return;
      // Suppress native DOM text/range selection (especially Shift+mousedown extending an earlier
      // editor or drawer selection across the HUD when dragging or fine-scrubbing, PIT-46).
      ev.preventDefault();
      clearBottomDockHoverCloseTimer();
      trackWrap.focus({ preventScroll: true });
      isScrubbingTimelineTrack = true;
      trackWrap.setAttribute("data-timeline-scrubbing", "true");
      document.body.classList.add("ks-timeline-dragging");

      if (ev.shiftKey) {
        // Shift+drag starts precision jog-scrubbing anchored at the current slice without jumping.
        isFineScrubActive = true;
        fineDragAnchorX = ev.clientX;
        fineDragAnchorIdx = getCurrentScrubberIndex();
        stopTimelinePlayback();
      } else {
        isFineScrubActive = false;
        scrubDirectAtClientX(ev.clientX, false);
      }
    });

    trackWrap.addEventListener("mousemove", (ev) => {
      const r = trackWrap.getBoundingClientRect();
      if (trackGhost && r.width > 0) {
        const pct = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
        trackGhost.style.left = `${pct}%`;
      }
      if (!isScrubbingTimelineTrack && !isPanningTimelineTrack) {
        updateTimelineHoverAtClientX(ev.clientX);
      }
    });

    trackWrap.addEventListener(
      "wheel",
      (ev) => {
        if (wb.timelinePoints.length <= 1) return;
        const r = trackWrap.getBoundingClientRect();
        if (r.width <= 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        clearBottomDockHoverCloseTimer();

        const anchorViewportRatio = (ev.clientX - r.left) / r.width;
        const nextVp = stepTimelineWheelViewport(
          { zoom: wb.timelineZoom, panRatio: wb.timelinePanRatio },
          {
            deltaX: ev.deltaX,
            deltaY: ev.deltaY,
            ctrlKey: ev.ctrlKey,
            shiftKey: ev.shiftKey,
            anchorViewportRatio,
            totalCount: wb.timelinePoints.length,
            viewportWidthPx: r.width,
          },
        );
        if (
          Math.abs(nextVp.zoom - wb.timelineZoom) > 1e-5 ||
          Math.abs(nextVp.panRatio - wb.timelinePanRatio) > 1e-6
        ) {
          wb.timelineZoom = nextVp.zoom;
          wb.timelinePanRatio = nextVp.panRatio;
          markTransientPanning();
          refreshTimelineRulerLayout();
          updateTimelineHoverAtClientX(ev.clientX);
        }
      },
      { passive: false },
    );

    window.addEventListener("mousemove", (ev) => {
      if (isPanningTimelineTrack) {
        const r = trackWrap.getBoundingClientRect();
        if (r.width <= 0 || wb.timelineZoom <= 1.015) return;
        const dx = ev.clientX - panDragStartX;
        const nextVp = clampTimelineViewport(
          {
            zoom: wb.timelineZoom,
            panRatio: panDragStartRatio - dx / (r.width * wb.timelineZoom),
          },
          wb.timelinePoints.length,
          r.width,
        );
        if (Math.abs(nextVp.panRatio - wb.timelinePanRatio) > 1e-6) {
          wb.timelinePanRatio = nextVp.panRatio;
          refreshTimelineRulerLayout();
        }
        return;
      }

      if (!isScrubbingTimelineTrack) return;
      const r = trackWrap.getBoundingClientRect();
      if (r.width <= 0 || wb.timelinePoints.length === 0) return;

      if (trackGhost) {
        const pct = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
        trackGhost.style.left = `${pct}%`;
      }

      if (ev.shiftKey) {
        if (!isFineScrubActive) {
          isFineScrubActive = true;
          fineDragAnchorX = ev.clientX;
          fineDragAnchorIdx = getCurrentScrubberIndex();
        }
        const colW = computeTimelineColumnWidthPx(
          wb.timelinePoints.length,
          r.width,
          wb.timelineZoom,
        );
        const fineIdx = computeFineScrubIndex(
          fineDragAnchorIdx,
          ev.clientX - fineDragAnchorX,
          colW,
          wb.timelinePoints.length,
        );
        stopTimelinePlayback();
        applyScrubberIndex(fineIdx, false, {
          keepInView: true,
          persistViewport: false,
          continuousScrub: true,
        });
      } else {
        isFineScrubActive = false;
        scrubDirectAtClientX(ev.clientX, false, false, true);
      }
      updateTimelineHoverAtClientX(ev.clientX);
    });

    window.addEventListener("mouseup", endTimelineTrackGesture);
    window.addEventListener("blur", endTimelineTrackGesture);

    if (typeof ResizeObserver !== "undefined") {
      let lastObservedWidth = 0;
      const trackRo = new ResizeObserver((entries) => {
        const w = Math.round(entries[0]?.contentRect.width ?? trackWrap.clientWidth);
        if (w > 0 && w !== lastObservedWidth) {
          lastObservedWidth = w;
          refreshTimelineRulerLayout();
        }
      });
      trackRo.observe(trackWrap);
    }
  }

  if (prevBtn) {
    prevBtn.addEventListener("click", (ev) => {
      stepTimelineBy(-1, ev.shiftKey || ev.altKey, true);
    });
  }
  if (nextBtn) {
    nextBtn.addEventListener("click", (ev) => {
      stepTimelineBy(1, ev.shiftKey || ev.altKey, true);
    });
  }
  if (playBtn) {
    playBtn.addEventListener("click", () => {
      toggleTimelinePlayback();
      if (wb.timelinePlaying && !wb.bottomDockOpenState.isOpen) {
        applyBottomDockOpenState("click_inside");
      } else {
        syncBottomDockDomAttributes();
      }
    });
  }
  if (speedBtn) {
    speedBtn.addEventListener("click", () => {
      const curIdx = TIMELINE_PLAYBACK_SPEEDS.indexOf(
        wb.timelinePlaybackSpeed as (typeof TIMELINE_PLAYBACK_SPEEDS)[number],
      );
      const nextIdx = (curIdx + 1) % TIMELINE_PLAYBACK_SPEEDS.length;
      wb.timelinePlaybackSpeed = TIMELINE_PLAYBACK_SPEEDS[nextIdx]!;
      speedBtn.textContent = formatTimelinePlaybackSpeed(wb.timelinePlaybackSpeed);
      if (wb.timelinePlaying) {
        stopTimelinePlayback();
        toggleTimelinePlayback();
      }
    });
  }
  if (moreBtn) {
    moreBtn.addEventListener("click", () => {
      toggleTimelineMoreMenu();
    });
  }
  if (moreMenu && !isReactOwned(moreMenu)) {
    moreMenu.addEventListener("click", (ev) => {
      const item = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-timeline-more-item]",
      );
      if (!item) return;
      const action = item.getAttribute("data-timeline-more-item");
      if (action === "keyframes") {
        toggleTimelineKeyframesMode();
      } else if (action === "follow-camera") {
        toggleTimelineFollowCameraMode();
      }
    });
  }
  if (moreBtn && !moreMenuOutsideListenerBound) {
    moreMenuOutsideListenerBound = true;
    document.addEventListener("mousedown", (ev) => {
      if (!isTimelineMoreMenuOpen()) return;
      const liveMenu = document.getElementById("timeline-more-menu");
      const liveBtn = document.getElementById("timeline-more-btn");
      if (eventTargetsElement(ev, liveMenu) || eventTargetsElement(ev, liveBtn)) {
        return;
      }
      closeTimelineMoreMenu();
    });
  }
  if (zoomResetBtn) {
    zoomResetBtn.addEventListener("click", () => {
      resetTimelineViewportZoom();
    });
  }
}
