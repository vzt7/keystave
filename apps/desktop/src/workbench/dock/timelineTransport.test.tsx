import { afterEach, beforeEach, expect, test } from "vitest";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState } from "./bottomDock.ts";
import { stopTimelinePlayback } from "./timeline.ts";
import { wireTimelineControls } from "./timelineControls.ts";

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async () => ({}),
  };
  stopTimelinePlayback();
  wb.currentLang = "zh";
  wb.timelinePlaybackSpeed = 1.0;
  wb.timelineKeyframesOnly = false;
  wb.bottomDockOpenState = { hoverOpen: false, pinnedByClick: true, isOpen: true };
  wb.timelinePoints = [
    {
      date: "2026-06-10",
      label: "06-10",
      summary: "Initial fact",
      factCount: 1,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 0,
      nodeIds: ["#f-1"],
    },
    {
      date: "2026-06-14",
      label: "06-14",
      summary: "Key decision",
      factCount: 0,
      noteCount: 0,
      decisionCount: 1,
      falsifiedCount: 0,
      nodeIds: ["#d-1"],
    },
    {
      date: "2026-06-19",
      label: "06-19",
      summary: "Hypothesis falsified",
      factCount: 0,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 1,
      nodeIds: ["#f-2"],
    },
    {
      date: null,
      label: "最新",
      summary: "Latest",
      factCount: 2,
      noteCount: 0,
      decisionCount: 1,
      falsifiedCount: 1,
      nodeIds: ["ALL"],
    },
  ];

  document.body.innerHTML = `
    <div id="aeon-scrubber-dock" data-dock-open="true" data-dock-pinned="true" data-active-dock-tab="timeline">
      <div class="aeon-dock-sheet">
        <div class="timeline-hover-popover" id="timeline-hover-popover"></div>
        <div class="timeline-keyframe-tooltip" id="timeline-keyframe-tooltip" role="tooltip" aria-hidden="true"></div>
        <button type="button" id="timeline-play-btn" aria-label="自动回放时间演进" title="自动回放时间演进">
          <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>
        </button>
        <button type="button" id="timeline-speed-btn">1.0×</button>
        <button type="button" id="timeline-keyframe-btn" aria-pressed="false" aria-describedby="timeline-keyframe-tooltip">
          <svg class="ks-svg-icon" width="14" height="14" viewBox="0 0 24 24"><circle cx="10.5" cy="15.5" r="2.5"/></svg>
        </button>
        <div id="kinetic-track-wrap" tabindex="0">
          <input type="range" id="time-scrubber-input" min="0" max="3" step="1" value="3" />
          <div id="aeon-timeline-ticks"></div>
        </div>
      </div>
    </div>
  `;
  wireTimelineControls();
});

afterEach(() => {
  stopTimelinePlayback();
});

test("play button toggles icon-only play/pause SVGs without text spans", () => {
  const playBtn = document.getElementById("timeline-play-btn") as HTMLButtonElement;
  expect(playBtn.querySelector("span")).toBeNull();

  playBtn.click();
  expect(wb.timelinePlaying).toBe(true);
  expect(playBtn.classList.contains("playing")).toBe(true);
  expect(playBtn.querySelector("span")).toBeNull();
  expect(playBtn.querySelectorAll("rect").length).toBe(2);
  expect(playBtn.getAttribute("aria-label")).toBe("暂停时间演进回放");

  playBtn.click();
  expect(wb.timelinePlaying).toBe(false);
  expect(playBtn.classList.contains("playing")).toBe(false);
  expect(playBtn.querySelector("span")).toBeNull();
  expect(playBtn.querySelector("polygon")).not.toBeNull();
  expect(playBtn.getAttribute("aria-label")).toBe("自动回放时间演进");
});

test("pivot button shows instant hover tooltip with live status & pivot count and hides on leave or dock close", () => {
  const keyframeBtn = document.getElementById("timeline-keyframe-btn") as HTMLButtonElement;
  const tooltip = document.getElementById("timeline-keyframe-tooltip") as HTMLElement;

  expect(tooltip.classList.contains("visible")).toBe(false);
  expect(tooltip.getAttribute("aria-hidden")).toBe("true");

  keyframeBtn.dispatchEvent(new MouseEvent("mouseenter"));
  expect(tooltip.classList.contains("visible")).toBe(true);
  expect(tooltip.getAttribute("aria-hidden")).toBe("false");
  expect(tooltip.textContent).toContain("关键拐点过滤");
  expect(tooltip.textContent).toContain("未开启");
  expect(tooltip.textContent).toContain("当前拐点 2 处");
  expect(tooltip.querySelector(".tl-kf-tip-state.is-on")).toBeNull();

  // Clicking while hovered updates the open tooltip immediately to ON
  keyframeBtn.click();
  expect(wb.timelineKeyframesOnly).toBe(true);
  expect(keyframeBtn.getAttribute("aria-pressed")).toBe("true");
  expect(tooltip.textContent).toContain("已开启");
  expect(tooltip.querySelector(".tl-kf-tip-state.is-on")).not.toBeNull();

  keyframeBtn.dispatchEvent(new MouseEvent("mouseleave"));
  expect(tooltip.classList.contains("visible")).toBe(false);
  expect(tooltip.getAttribute("aria-hidden")).toBe("true");

  // Keyboard focus also opens the tooltip, and closing the dock dismisses it
  keyframeBtn.dispatchEvent(new FocusEvent("focus"));
  expect(tooltip.classList.contains("visible")).toBe(true);
  applyBottomDockOpenState("dismiss");
  expect(tooltip.classList.contains("visible")).toBe(false);
});

test("speed button cycles through 1.5x -> 2.0x -> 4.0x -> 0.5x -> 1.0x", () => {
  const speedBtn = document.getElementById("timeline-speed-btn") as HTMLButtonElement;
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    speedBtn.click();
    seen.push(speedBtn.textContent ?? "");
  }
  expect(seen).toEqual(["1.5×", "2.0×", "4.0×", "0.5×", "1.0×"]);
  expect(wb.timelinePlaybackSpeed).toBe(1.0);
});
