import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  createRiskRadarExtensionPlugin,
  defineKeystavePlugin,
  KeystavePluginHost,
} from "../../pluginSystem.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireGlobalShortcuts, wireOutsideClickDismissal } from "../globalInput.ts";
import { TimelineOverlaysIsland } from "../ui/TimelineOverlaysIsland.tsx";
import {
  applyBottomDockOpenState,
  isBottomDockHeldOpen,
  setActiveBottomDockTab,
  setBottomDockPluginHeld,
} from "./bottomDock.ts";
import { clearBottomDockHoverCloseTimer, wireBottomDock } from "./bottomDockControls.ts";
import { resetDockStoreForTest, setTimelineHoverPopoverState } from "./dockStore.ts";
import {
  applyScrubberIndex,
  hideTimelineHoverPopover,
  renderAeonTimelineRuler,
  stopTimelinePlayback,
  updateTimelineHoverAtClientX,
} from "./timeline.ts";
import { wireTimelineControls } from "./timelineControls.ts";

let globalShortcutsBound = false;

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    // An empty object would replace the entire scene when the scrubber reply arrives.
    invoke: async () => ({ snapshot_omitted: true }),
  };
  stopTimelinePlayback();
  resetDockStoreForTest();
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  wb.activeStageMode = "canvas";
  wb.activeViewMode = "2d";
  wb.canvasScope = "project";
  wb.timelinePlaybackSpeed = 1.0;
  wb.timelineZoom = 1;
  wb.timelinePanRatio = 0;
  wb.timelineKeyframesOnly = false;
  wb.timelineFollowCamera = false;
  wb.activeBottomDockTab = "timeline";
  wb.timelineMoreMenuOpen = false;
  wb.bottomDockPluginHeld = false;
  wb.bottomDockPluginOutsideLock = false;
  wb.suppressBottomDockHoverUntilLeave = false;
  wb.pluginHost = null;
  wb.pendingScrubberTimestamp = undefined;
  wb.cameraTimelineLeadSec = 0;
  wb.cameraTimelineOmegaScale = 1.0;
  wb.nodeTemporalStateMap.clear();
  clearBottomDockHoverCloseTimer();
  wb.bottomDockOpenState = { hoverOpen: false, pinnedByClick: true, isOpen: true };
  wb.SNAP = {
    active_project_id: "proj-test",
    active_branch_id: "main",
    active_file_path: "cases/case-alpha.md",
    scrubber_timestamp: null,
    vault_files: [
      { id: "case-alpha", rel_path: "cases/case-alpha.md", kind: "case", title: "Alpha" },
      { id: "case-beta", rel_path: "cases/case-beta.md", kind: "case", title: "Beta" },
    ],
    cases_drawer: [],
    scene: {
      nodes: [
        {
          node_id: "n-alpha",
          case_id: "case-alpha",
          branch_id: "main",
          kind: "fact",
          class: "evidence",
          rank: 1,
          status: "active",
          content: "Alpha event",
          recorded_at: "2026-06-10T09:00:00Z",
          event_time: "2026-06-10",
          invalidated_at: null,
          x: 120,
          y: 140,
          z: 0,
        },
        {
          node_id: "n-beta",
          case_id: "case-beta",
          branch_id: "main",
          kind: "decision",
          class: "decision",
          rank: 4,
          status: "active",
          content: "Beta decision",
          recorded_at: "2026-06-14T09:00:00Z",
          event_time: "2026-06-14",
          invalidated_at: null,
          x: 920,
          y: 360,
          z: 0,
        },
      ],
      edges: [],
    },
    overview: {
      total_nodes: 2,
      active_nodes: 2,
      falsified_nodes: 0,
      stale_nodes: 0,
      branches: ["main"],
      what_if_details: [],
    },
    latest_frame: {
      active_visible_nodes_at_scrubber: 2,
      restored_falsified_nodes_at_scrubber: 0,
    },
  } as unknown as RuntimeSnapshot;
  hudStore.getState().setSnapshot(wb.SNAP);

  wb.timelinePoints = [
    {
      date: "2026-06-10",
      label: "06-10",
      summary: "Alpha event",
      factCount: 1,
      noteCount: 0,
      decisionCount: 0,
      falsifiedCount: 0,
      nodeIds: ["#n-alpha"],
    },
    {
      date: "2026-06-14",
      label: "06-14",
      summary: "Beta decision",
      factCount: 0,
      noteCount: 0,
      decisionCount: 1,
      falsifiedCount: 0,
      nodeIds: ["#n-beta"],
    },
    {
      date: null,
      label: "最新",
      summary: "Latest",
      factCount: 1,
      noteCount: 0,
      decisionCount: 1,
      falsifiedCount: 0,
      nodeIds: ["ALL"],
    },
  ];

  document.body.innerHTML = `
    <main id="unified-main-stage" data-stage-mode="canvas">
      <div id="ks-graph-pane" data-bottom-dock-open="true">
        <canvas id="bitemporal-graph-canvas"></canvas>
      </div>
    </main>
    <div id="aeon-scrubber-dock" data-dock-open="true" data-dock-pinned="true" data-active-dock-tab="timeline">
      <div class="aeon-dock-sheet">
        <div id="bottom-dock-header">
          <div id="bottom-dock-tabs" role="tablist">
            <button type="button" class="aeon-dock-tab-btn active" id="bottom-dock-tab-timeline" data-bottom-dock-tab="timeline" aria-selected="true">时间轴</button>
            <button type="button" class="aeon-dock-tab-btn" id="bottom-dock-tab-whatif" data-bottom-dock-tab="what-if" aria-selected="false">平行推演</button>
          </div>
          <div id="bottom-dock-summary">
            <div data-bottom-dock-summary-for="timeline">
              <span id="time-scrubber-label" hidden><time id="time-scrubber-text"></time><button type="button" id="timeline-return-live">回到最新</button></span>
            </div>
          </div>
          <button type="button" class="aeon-dock-collapse-btn" id="bottom-dock-toggle-btn" aria-expanded="true" aria-label="收起底部面板" title="收起底部面板">
            <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
        </div>
        <div id="bottom-dock-content-drawer">
          <div id="bottom-dock-panel-timeline" data-bottom-dock-panel="timeline">
            <div class="timeline-transport-group">
              <button type="button" class="tl-transport-btn" id="timeline-play-btn" aria-label="自动回放时间演进" title="自动回放时间演进">
                <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              </button>
              <button type="button" class="tl-transport-btn" id="timeline-speed-btn">1.0×</button>
              <button type="button" class="tl-transport-btn tl-more-btn" id="timeline-more-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="timeline-more-menu">
                <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.75"/></svg>
                <i class="tl-more-active-dot" aria-hidden="true"></i>
              </button>
            </div>
            <div id="kinetic-track-wrap" tabindex="0">
              <input type="range" id="time-scrubber-input" min="0" max="2" step="1" value="2" />
              <div id="aeon-timeline-ticks"></div>
            </div>
          </div>
          <div id="bottom-dock-panel-whatif" data-bottom-dock-panel="what-if" hidden></div>
        </div>
      </div>
    </div>
  `;
  const canvasEl = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement;
  canvasEl.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 1280,
      bottom: 800,
      width: 1280,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  render(<TimelineOverlaysIsland />);
  wireBottomDock();
  wireTimelineControls();
  if (!globalShortcutsBound) {
    wireOutsideClickDismissal();
    wireGlobalShortcuts();
    globalShortcutsBound = true;
  }
});

afterEach(() => {
  cleanup();
  stopTimelinePlayback();
  clearBottomDockHoverCloseTimer();
  resetDockStoreForTest();
  wb.bottomDockPluginHeld = false;
  wb.pluginHost = null;
  wb.activeBottomDockTab = "timeline";
  vi.useRealTimers();
});

function dispatchRealMouseClick(el: HTMLElement): void {
  act(() => {
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    el.dispatchEvent(down);
    const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 });
    el.dispatchEvent(up);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    el.dispatchEvent(click);
  });
}

test("play button toggles icon-only play/pause SVGs without text spans", async () => {
  const playBtn = document.getElementById("timeline-play-btn") as HTMLButtonElement;
  expect(playBtn.querySelector("span")).toBeNull();

  await act(async () => {
    playBtn.click();
  });
  expect(hudStore.getState().snapshot?.scene.nodes).toHaveLength(2);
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

test("more button opens enhancements droplist, toggles pivot & camera-follow switches, and dismisses cleanly", () => {
  const moreBtn = document.getElementById("timeline-more-btn") as HTMLButtonElement;
  const moreMenu = document.getElementById("timeline-more-menu") as HTMLElement;

  expect(moreMenu.hidden).toBe(true);
  expect(moreBtn.getAttribute("aria-expanded")).toBe("false");
  expect(moreBtn.classList.contains("has-active-enhancement")).toBe(false);

  // Clicking more button opens the droplist with both enhancement items
  act(() => {
    moreBtn.click();
  });
  expect(moreMenu.hidden).toBe(false);
  expect(moreMenu.getAttribute("data-open")).toBe("true");
  expect(moreBtn.getAttribute("aria-expanded")).toBe("true");
  expect(moreMenu.textContent).toContain("关键拐点过滤");
  expect(moreMenu.textContent).toContain("1 处");
  expect(moreMenu.textContent).toContain("视角跟随变化");

  // Toggle Pivot Keyframes ON inside the droplist (menu stays open, active indicator lights up)
  const kfItem = moreMenu.querySelector<HTMLButtonElement>('[data-timeline-more-item="keyframes"]')!;
  act(() => {
    kfItem.click();
  });
  expect(wb.timelineKeyframesOnly).toBe(true);
  expect(moreMenu.hidden).toBe(false);
  expect(moreBtn.classList.contains("has-active-enhancement")).toBe(true);
  expect(
    moreMenu
      .querySelector('[data-timeline-more-item="keyframes"]')
      ?.getAttribute("aria-checked"),
  ).toBe("true");

  // Escape closes the open droplist first while keeping the bottom dock open
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(moreMenu.hidden).toBe(true);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);

  // Reopen and dismiss via outside mousedown
  act(() => {
    moreBtn.click();
  });
  expect(moreMenu.hidden).toBe(false);
  act(() => {
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  expect(moreMenu.hidden).toBe(true);

  // Reopen and dismiss when bottom dock closes
  act(() => {
    moreBtn.click();
  });
  expect(moreMenu.hidden).toBe(false);
  act(() => {
    applyBottomDockOpenState("dismiss");
  });
  expect(moreMenu.hidden).toBe(true);
});

test("camera-follow switch tracks active timeline slice changes across territories and live overview", () => {
  const moreBtn = document.getElementById("timeline-more-btn") as HTMLButtonElement;
  const moreMenu = document.getElementById("timeline-more-menu") as HTMLElement;

  wb.targetPanX = 0;
  wb.targetPanY = 0;
  wb.targetZoom = 0.85;

  // With follow-camera OFF, moving the timeline leaves camera pan untouched
  applyScrubberIndex(0, false);
  expect(wb.targetPanX).toBe(0);

  // Turn ON follow-camera from the More droplist: immediately frames active slice 0 (case-alpha)
  act(() => {
    moreBtn.click();
  });
  const followItem = moreMenu.querySelector<HTMLButtonElement>(
    '[data-timeline-more-item="follow-camera"]',
  )!;
  act(() => {
    followItem.click();
  });
  expect(wb.timelineFollowCamera).toBe(true);
  const alphaPanX = wb.targetPanX;
  expect(alphaPanX).not.toBe(0);
  // Settle camera at slice 0 so the next step measures clean slice-0 -> slice-1 travel
  wb.panX = wb.targetPanX;
  wb.panY = wb.targetPanY;
  wb.zoom = wb.targetZoom;

  // Forward step 0 -> 1: camera immediately leads toward case-beta while #n-beta holds presence=0 during holdSec
  applyScrubberIndex(1, false);
  const betaPanX = wb.targetPanX;
  expect(betaPanX).not.toBe(alphaPanX);
  expect(betaPanX).toBeLessThan(alphaPanX);
  expect(wb.cameraTimelineLeadSec).toBeGreaterThan(0);
  const betaAppearState = wb.nodeTemporalStateMap.get("n-beta::main");
  expect(betaAppearState).toBeDefined();
  expect(betaAppearState!.presence).toBe(0);
  expect(betaAppearState!.holdSec).toBeGreaterThan(0.1);
  expect(betaAppearState!.pendingPulse).toBe(1);

  // Settle slice 1 on screen (away from beta to test backward camera glide onto disappearing #n-beta)
  wb.nodeTemporalStateMap.set("n-beta::main", {
    presence: 1,
    pulse: 0,
    accentHex: betaAppearState!.accentHex,
  });
  wb.panX = alphaPanX;
  wb.targetPanX = alphaPanX;

  // Backward step 1 -> 0: camera frames disappearing #n-beta (betaPanX) FIRST while #n-beta holds presence=1 during holdSec!
  applyScrubberIndex(0, false);
  expect(wb.targetPanX).toBe(betaPanX);
  const betaVanishState = wb.nodeTemporalStateMap.get("n-beta::main");
  expect(betaVanishState).toBeDefined();
  expect(betaVanishState!.presence).toBe(1);
  expect(betaVanishState!.holdSec).toBeGreaterThan(0.1);

  // Stepping forward to LIVE fits the whole multi-territory overview
  applyScrubberIndex(2, false);
  expect(wb.targetPanX).not.toBe(betaPanX);
});

test("speed button cycles through 1.5x -> 2.0x -> 4.0x -> 0.25x -> 0.5x -> 1.0x", () => {
  const speedBtn = document.getElementById("timeline-speed-btn") as HTMLButtonElement;
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    speedBtn.click();
    seen.push(speedBtn.textContent ?? "");
  }
  expect(seen).toEqual(["1.5×", "2.0×", "4.0×", "0.25×", "0.5×", "1.0×"]);
  expect(wb.timelinePlaybackSpeed).toBe(1.0);
});

test("real bubbling mousedown -> mouseup -> click inside #timeline-more-menu keeps dock and menu open (PIT-47)", () => {
  const dockEl = document.getElementById("aeon-scrubber-dock") as HTMLElement;
  const moreBtn = document.getElementById("timeline-more-btn") as HTMLButtonElement;
  const moreMenu = document.getElementById("timeline-more-menu") as HTMLElement;

  dispatchRealMouseClick(moreBtn);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  expect(dockEl.getAttribute("data-dock-open")).toBe("true");
  expect(moreMenu.hidden).toBe(false);

  const kfItem = moreMenu.querySelector<HTMLButtonElement>('[data-timeline-more-item="keyframes"]')!;
  const followItem = moreMenu.querySelector<HTMLButtonElement>(
    '[data-timeline-more-item="follow-camera"]',
  )!;
  const menuHeader = moreMenu.querySelector<HTMLElement>(".tl-more-menu-header")!;

  // Real browser click on keyframes switch: does NOT detach target, does NOT close menu or bottom dock
  dispatchRealMouseClick(kfItem);
  expect(document.contains(kfItem)).toBe(true);
  expect(wb.timelineKeyframesOnly).toBe(true);
  expect(moreMenu.hidden).toBe(false);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  expect(dockEl.getAttribute("data-dock-open")).toBe("true");

  // Real browser click on camera-follow switch: keeps menu & bottom dock open
  dispatchRealMouseClick(followItem);
  expect(document.contains(followItem)).toBe(true);
  expect(wb.timelineFollowCamera).toBe(true);
  expect(moreMenu.hidden).toBe(false);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);

  // Clicking non-interactive chrome inside the droplist also keeps menu & bottom dock open
  dispatchRealMouseClick(menuHeader);
  expect(moreMenu.hidden).toBe(false);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
});

test("bottom dock stays expanded during active timeline playback, never gets stuck open on historical slices, and always collapses via header button or active tab click", () => {
  vi.useFakeTimers();
  const dockEl = document.getElementById("aeon-scrubber-dock") as HTMLElement;
  const canvasEl = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement;
  const playBtn = document.getElementById("timeline-play-btn") as HTMLButtonElement;
  const toggleBtn = document.getElementById("bottom-dock-toggle-btn") as HTMLButtonElement;
  const timelineTabBtn = document.getElementById("bottom-dock-tab-timeline") as HTMLButtonElement;

  // Start from hover-only open state (unpinned) and activate playback
  wb.bottomDockOpenState = { hoverOpen: true, pinnedByClick: false, isOpen: true };
  playBtn.click();
  expect(wb.timelinePlaying).toBe(true);
  expect(isBottomDockHeldOpen()).toBe(true);

  // Pointer leaving dock + 130ms hover timer MUST NOT auto-close while playing
  dockEl.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
  vi.advanceTimersByTime(200);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  expect(dockEl.getAttribute("data-dock-open")).toBe("true");
  expect(dockEl.getAttribute("data-dock-held")).toBe("true");

  // Clicking on the canvas outside the dock MUST NOT auto-close while actively playing
  canvasEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  expect(dockEl.getAttribute("data-dock-open")).toBe("true");

  // Even while playing, clicking `#bottom-dock-toggle-btn` collapses Layer 2 immediately in 1 click
  // and suppresses hover re-expansion until the pointer leaves the dock
  dispatchRealMouseClick(toggleBtn);
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
  expect(dockEl.getAttribute("data-dock-open")).toBe("false");
  expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
  dockEl.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
  dockEl.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
  dockEl.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
  expect(wb.bottomDockOpenState.isOpen).toBe(true);

  // Stop playback and scrub to a historical slice (`2026-06-14`):
  // - Hover leave does NOT auto-close (so moving pointer to inspect canvas nodes stays comfortable)
  // - Clicking outside on canvas DOES close cleanly (never traps the dock open!)
  stopTimelinePlayback();
  wb.bottomDockOpenState = { hoverOpen: true, pinnedByClick: false, isOpen: true };
  applyScrubberIndex(1, false);
  expect(wb.SNAP?.scrubber_timestamp).toBe("2026-06-14");
  expect(isBottomDockHeldOpen()).toBe(true);
  dockEl.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
  vi.advanceTimersByTime(200);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  canvasEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(wb.bottomDockOpenState.isOpen).toBe(false);

  // Clicking the active tab button (`时间轴`) opens & pins when closed, and collapses on repeat click!
  dispatchRealMouseClick(timelineTabBtn);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  dispatchRealMouseClick(timelineTabBtn);
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
});

test("plugin ctx.ui bottom-dock API opens, switches tabs, holds open against hover auto-close without trapping outside clicks by default, and cleans up on close/dispose/disable", async () => {
  vi.useFakeTimers();
  const dockEl = document.getElementById("aeon-scrubber-dock") as HTMLElement;
  const canvasEl = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement;
  const toggleBtn = document.getElementById("bottom-dock-toggle-btn") as HTMLButtonElement;
  applyBottomDockOpenState("dismiss");
  expect(wb.bottomDockOpenState.isOpen).toBe(false);

  let api!: Parameters<Parameters<typeof defineKeystavePlugin>[0]["activate"]>[0]["ui"];
  const host = new KeystavePluginHost({
    getSnapshot: () => wb.SNAP!,
    getLang: () => wb.currentLang,
    getSelectedNodeIds: () => [],
    getHoveredNodeId: () => null,
    getViewportState: () => ({
      mode: "2d",
      zoom: 1,
      panX: 0,
      panY: 0,
      layoutAlgo: "dag_layered",
      themeId: "cosmos",
    }),
    focusNode: () => {},
    focusTerritory: () => {},
    selectNodes: () => {},
    pulseNodes: () => {},
    setSpotlight: () => {},
    getSpotlight: () => null,
    setViewportDimension: () => {},
    setLayoutAlgorithm: () => {},
    openFile: async () => {},
    scrollToNode: () => {},
    openAgentWithPrompt: () => {},
    showToast: () => {},
    activateSidebarTab: () => {},
    activateBottomDockTab: (tabId, expandLayer2) => {
      setActiveBottomDockTab(tabId);
      if (expandLayer2) applyBottomDockOpenState("click_inside");
    },
    getBottomDockState: () => ({
      isOpen: wb.bottomDockOpenState.isOpen,
      pinned: wb.bottomDockOpenState.pinnedByClick,
      heldOpen: isBottomDockHeldOpen(),
      activeTabId: wb.activeBottomDockTab,
    }),
    setBottomDockOpen: (open, options) => {
      if (options?.tabId) setActiveBottomDockTab(options.tabId);
      if (open) {
        applyBottomDockOpenState((options?.pin ?? true) ? "click_inside" : "open");
      } else {
        wb.suppressBottomDockHoverUntilLeave = true;
        applyBottomDockOpenState("dismiss");
      }
    },
    setBottomDockPluginHold: (held, options) => {
      setBottomDockPluginHeld(held, Boolean(options?.lockOutsideClick));
      if (!held && options?.closeIfUnheld && !wb.bottomDockOpenState.pinnedByClick) {
        applyBottomDockOpenState("click_outside");
      }
    },
    activateRightDrawerTab: () => {},
  });
  wb.pluginHost = host;

  await host.registerPlugin(
    defineKeystavePlugin({
      manifest: {
        id: "ext.dock-controller-test",
        name: "Dock Controller Test",
        version: "1.0.0",
        description: "Tests bottom dock expansion control",
        slots: [],
      },
      activate(ctx) {
        api = ctx.ui;
      },
    }),
    { forceEnable: true },
  );

  // 1. Default hold (`lockOutsideClick` omitted): opens unpinned, survives hover leave, closes cleanly when user clicks canvas
  const hold = api.holdBottomDockOpen({ tabId: "what-if", closeOnDispose: true });
  expect(api.getBottomDockState()).toEqual({
    isOpen: true,
    pinned: false,
    heldOpen: true,
    activeTabId: "what-if",
  });
  expect(dockEl.getAttribute("data-dock-open")).toBe("true");
  expect(dockEl.getAttribute("data-dock-held")).toBe("true");

  dockEl.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
  vi.advanceTimersByTime(200);
  expect(wb.bottomDockOpenState.isOpen).toBe(true);

  canvasEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
  hold.dispose();
  expect(dockEl.getAttribute("data-dock-held")).toBe("false");

  // 2. Opt-in `lockOutsideClick: true`: keeps dock open across outside canvas clicks, while `#bottom-dock-toggle-btn` still collapses cleanly
  const strictHold = api.holdBottomDockOpen({
    tabId: "what-if",
    closeOnDispose: true,
    lockOutsideClick: true,
  });
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  canvasEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(wb.bottomDockOpenState.isOpen).toBe(true);

  dispatchRealMouseClick(toggleBtn);
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
  strictHold.dispose();

  // 3. Acquiring another hold and disabling the plugin automatically releases the lock on teardown
  api.holdBottomDockOpen({ closeOnDispose: true });
  expect(wb.bottomDockOpenState.isOpen).toBe(true);
  expect(host.hasBottomDockHold("ext.dock-controller-test")).toBe(true);

  await host.setPluginEnabled("ext.dock-controller-test", false);
  expect(host.hasBottomDockHold()).toBe(false);
  expect(wb.bottomDockOpenState.isOpen).toBe(false);
  wb.pluginHost = null;
});

test("timeline only shows the return button in history and hides it immediately on return", () => {
  const history = document.getElementById("time-scrubber-label")!;
  const slider = document.getElementById("time-scrubber-input")!;
  const button = document.getElementById("timeline-return-live")!;
  const date = document.getElementById("time-scrubber-text")!;
  act(() => setActiveBottomDockTab("timeline"));
  expect(history.hidden).toBe(true);
  act(() => applyScrubberIndex(0));
  expect(history.hidden).toBe(false);
  expect(date.textContent).toBe("2026-06-10");
  expect(document.getElementById("bottom-dock-summary")?.dataset.hasSummary).toBe("true");
  act(() => applyScrubberIndex(1));
  expect(date.textContent).toBe("2026-06-14");
  expect(slider.getAttribute("aria-label")).toBe("时间轴");
  expect(slider.getAttribute("aria-valuetext")).toBe("2026-06-14 决策");
  dispatchRealMouseClick(date);
  expect(wb.SNAP?.scrubber_timestamp).toBe("2026-06-14");
  dispatchRealMouseClick(button);
  expect(wb.SNAP?.scrubber_timestamp).toBeNull();
  expect(history.hidden).toBe(true);
  expect(date.textContent).toBe("");
  expect(slider.getAttribute("aria-valuetext")).toBe("最新");
});

function dailyEvents(count: number) {
  const node = wb.SNAP!.scene.nodes[0]!;
  return Array.from({ length: count }, (_, i) => ({
    ...node,
    node_id: `event-${i}`,
    event_time: new Date(Date.UTC(2026, 1, 1 + i)).toISOString().slice(0, 10),
  }));
}

test("spectrum restores empty layers and keeps unchanged labels while scrubbing", () => {
  wb.SNAP!.scene.nodes = dailyEvents(110);
  const ruler = document.getElementById("aeon-timeline-ticks")!;
  const draw = (date: string | null = null) => act(() => renderAeonTimelineRuler(date));
  draw();
  expect(ruler.dataset.renderedMode).toBe("spectrum");
  const canvas = ruler.querySelector("canvas")!;
  const labels = ruler.querySelector(".aeon-spectrum-labels")!;
  const first = labels.firstElementChild!;
  draw("2026-02-01");
  expect(labels.firstElementChild).toBe(first);
  expect(first.classList.contains("active")).toBe(true);

  labels.replaceChildren();
  draw();
  expect(ruler.querySelector("canvas")).toBe(canvas);
  expect(labels.querySelector(".active")?.textContent).toBe("最新");
  canvas.remove();
  draw();
  expect(ruler.querySelector("canvas")).toBeTruthy();
  ruler.replaceChildren();
  draw();
  expect(ruler.querySelector("canvas")).toBeTruthy();
  expect(ruler.querySelector(".aeon-spectrum-label.active")?.textContent).toBe("最新");
});

test("spectrum updates milestone and spoken date when the same day changes or is translated", () => {
  const events = dailyEvents(110);
  wb.SNAP!.scene.nodes = events;
  const ruler = document.getElementById("aeon-timeline-ticks")!;
  const slider = document.getElementById("time-scrubber-input")!;
  act(() => renderAeonTimelineRuler(null));
  const index = Number(ruler.querySelector<HTMLElement>(".aeon-spectrum-label:not(.milestone)")!.dataset.tickIdx);
  const date = events[index]!.event_time;
  const current = () => ruler.querySelector(".aeon-spectrum-label.active")!;
  wb.SNAP!.scene.nodes = events.map((n, i) => i === index ? { ...n, kind: "decision", class: "decision" } : n);
  act(() => renderAeonTimelineRuler(date));
  expect(current().classList.contains("milestone")).toBe(true);
  expect(current().textContent).toContain("决策");
  wb.SNAP!.scene.nodes = events.map((n, i) => i === index ? { ...n, invalidated_at: date } : n);
  act(() => renderAeonTimelineRuler(date));
  expect(current().querySelector(".ks-sr-only")?.textContent?.trim()).toBe("已证伪");
  wb.currentLang = "en";
  act(() => renderAeonTimelineRuler(date));
  expect(current().textContent).toContain("Falsified");
  expect(slider.getAttribute("aria-valuetext")).toBe(`${date} Falsified`);
  wb.SNAP!.scene.nodes = events;
  act(() => renderAeonTimelineRuler(date));
  expect(current().classList.contains("milestone")).toBe(false);
  act(() => renderAeonTimelineRuler("2026-01-01"));
  expect(slider.getAttribute("aria-valuetext")).toBe("2026-01-01");
});

test("zoomed ticks follow changed point count even when the visible dates are unchanged", () => {
  const events = dailyEvents(11);
  const ruler = document.getElementById("aeon-timeline-ticks")!;
  wb.SNAP!.scene.nodes = events.slice(0, 10);
  act(() => renderAeonTimelineRuler(null));
  wb.timelineZoom = 2;
  act(() => renderAeonTimelineRuler(null));
  const tick = () => ruler.querySelector<HTMLElement>('[data-tick-idx="5"]')!;
  expect(parseFloat(tick().style.left)).toBeCloseTo(100 * 2 * 5 / 11, 3);
  wb.SNAP!.scene.nodes = events;
  act(() => renderAeonTimelineRuler(null));
  expect(parseFloat(tick().style.left)).toBeCloseTo(100 * 2 * 5 / 12, 3);
  expect(parseFloat(tick().style.width)).toBeCloseTo(100 * 2 / 12, 3);
});

test("TimelineOverlaysIsland renders #timeline-hover-popover reactively", () => {
  const trackWrap = document.getElementById("kinetic-track-wrap")!;
  const dockEl = document.getElementById("aeon-scrubber-dock")!;
  trackWrap.getBoundingClientRect = () =>
    ({ left: 100, top: 0, right: 700, bottom: 52, width: 600, height: 52, x: 100, y: 0, toJSON: () => ({}) }) as DOMRect;
  dockEl.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 800, bottom: 102, width: 800, height: 102, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

  act(() => {
    renderAeonTimelineRuler(null);
  });

  // The ruler can be remounted with the same dates and cached signature.
  document.getElementById("aeon-timeline-ticks")!.replaceChildren();
  act(() => { renderAeonTimelineRuler(null); });
  const decision = trackWrap.querySelector(".milestone-decision .aeon-tick-date");
  expect(decision?.textContent).toContain("06-14");
  expect(decision?.querySelector(".ks-sr-only")?.textContent).toContain("决策");
  const hoverPop = document.getElementById("timeline-hover-popover")!;
  expect(hoverPop.hidden).toBe(true);

  act(() => {
    updateTimelineHoverAtClientX(150);
  });
  expect(hoverPop.hidden).toBe(false);
  expect(hoverPop.getAttribute("data-open")).toBe("true");
  expect(hoverPop.textContent).toContain("2026-06-10");
  expect(hoverPop.textContent).toContain("Alpha event");

  act(() => {
    setTimelineHoverPopoverState({
      open: true, hoverIdx: 1, leftPx: 180, lodTier: "spectrum", showDenseContext: true,
    });
  });
  const pivot = hoverPop.querySelector('.tl-pop-neighbor-pill.pivot[aria-current="date"]');
  expect(pivot?.textContent).toContain("06-14");
  expect(pivot?.querySelector(".ks-sr-only")?.textContent).toContain("关键拐点");

  act(() => {
    hideTimelineHoverPopover();
  });
  expect(hoverPop.hidden).toBe(true);
});

test("switching to boot-mounted Risk Spotlight (risk-radar) plugin tab keeps bottom dock open without instant collapse", async () => {
  // Mirror browserEntry.ts mount order: reset to fresh DOM where `#bottom-dock-tabs` is not yet wired,
  // mount `ext.risk-radar` via PluginHost first, then call `wireBottomDock()` and `setActiveBottomDockTab("timeline")`.
  document.body.innerHTML = `
    <main id="unified-main-stage" data-stage-mode="canvas">
      <div id="ks-graph-pane" data-bottom-dock-open="true">
        <canvas id="bitemporal-graph-canvas"></canvas>
      </div>
    </main>
    <div id="aeon-scrubber-dock" data-dock-open="true" data-dock-pinned="true" data-active-dock-tab="timeline">
      <div class="aeon-dock-sheet">
        <div id="bottom-dock-header">
          <div id="bottom-dock-tabs" role="tablist">
            <span class="aeon-dock-tab-slider" aria-hidden="true"></span>
            <button type="button" class="aeon-dock-tab-btn active" id="bottom-dock-tab-timeline" data-bottom-dock-tab="timeline" aria-selected="true">时间轴</button>
            <button type="button" class="aeon-dock-tab-btn" id="bottom-dock-tab-whatif" data-bottom-dock-tab="what-if" aria-selected="false">平行推演</button>
          </div>
          <div id="bottom-dock-summary" data-has-summary="true">
            <div class="aeon-dock-summary-slot" data-bottom-dock-summary-for="timeline">
              <span id="time-scrubber-label" hidden><time id="time-scrubber-text"></time><button type="button" id="timeline-return-live">回到最新</button></span>
            </div>
            <div class="aeon-dock-summary-slot" id="bottom-dock-summary-whatif" data-bottom-dock-summary-for="what-if" hidden></div>
          </div>
          <button type="button" class="aeon-dock-collapse-btn" id="bottom-dock-toggle-btn" aria-expanded="true" aria-label="收起底部面板" title="收起底部面板">
            <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
        </div>
        <div id="bottom-dock-content-drawer">
          <div class="aeon-dock-layer-content-inner">
            <div class="aeon-dock-panel active" id="bottom-dock-panel-timeline" data-bottom-dock-panel="timeline"></div>
            <div class="aeon-dock-panel" id="bottom-dock-panel-whatif" data-bottom-dock-panel="what-if" hidden></div>
          </div>
        </div>
      </div>
    </div>
  `;

  let spotlightSet: Set<string> | null = null;
  const host = new KeystavePluginHost({
    getSnapshot: () => wb.SNAP!,
    getLang: () => wb.currentLang,
    getSelectedNodeIds: () => Array.from(wb.selectedNodeIds),
    getHoveredNodeId: () => wb.hoveredNodeId,
    getViewportState: () => ({
      mode: "2d",
      zoom: 1,
      panX: 0,
      panY: 0,
      layoutAlgo: "dag_layered",
      themeId: "cosmos",
    }),
    focusNode: () => {},
    focusTerritory: () => {},
    selectNodes: () => {},
    pulseNodes: () => {},
    setSpotlight: (ids) => {
      spotlightSet = ids ? new Set(ids) : null;
    },
    getSpotlight: () => spotlightSet,
    setViewportDimension: () => {},
    setLayoutAlgorithm: () => {},
    openFile: async () => {},
    scrollToNode: () => {},
    openAgentWithPrompt: () => {},
    showToast: () => {},
    activateSidebarTab: () => {},
    activateBottomDockTab: (tabId, expandLayer2) => {
      setActiveBottomDockTab(tabId);
      if (expandLayer2) {
        clearBottomDockHoverCloseTimer();
        applyBottomDockOpenState("click_inside");
      }
    },
    getBottomDockState: () => ({
      isOpen: wb.bottomDockOpenState.isOpen,
      pinned: wb.bottomDockOpenState.pinnedByClick,
      heldOpen: isBottomDockHeldOpen(),
      activeTabId: wb.activeBottomDockTab,
    }),
    setBottomDockOpen: (open, options) => {
      if (options?.tabId) setActiveBottomDockTab(options.tabId);
      clearBottomDockHoverCloseTimer();
      if (open) {
        applyBottomDockOpenState((options?.pin ?? true) ? "click_inside" : "open");
      } else {
        wb.suppressBottomDockHoverUntilLeave = true;
        applyBottomDockOpenState("dismiss");
      }
    },
    setBottomDockPluginHold: (held, options) => {
      setBottomDockPluginHeld(held, Boolean(options?.lockOutsideClick));
      if (held) {
        clearBottomDockHoverCloseTimer();
      } else if (options?.closeIfUnheld && !wb.bottomDockOpenState.pinnedByClick) {
        applyBottomDockOpenState("click_outside");
      }
    },
    activateRightDrawerTab: () => {},
    onSlotsChanged: () => {
      host.syncDynamicDomSlots();
    },
  });
  wb.pluginHost = host;

  try {
    await host.registerPlugin(createRiskRadarExtensionPlugin(), { forceEnable: true });
    host.syncDynamicDomSlots();

    // Now bind bottom dock controls AFTER the plugin mounted `#bottom-dock-tab-risk-radar`
    wireBottomDock();
    setActiveBottomDockTab("timeline");

    const dockEl = document.getElementById("aeon-scrubber-dock") as HTMLElement;
    const summaryEl = document.getElementById("bottom-dock-summary") as HTMLElement;
    const timelineTabBtn = document.getElementById("bottom-dock-tab-timeline") as HTMLButtonElement;
    const riskTabBtn = document.getElementById("bottom-dock-tab-risk-radar") as HTMLButtonElement;
    const riskPanel = document.getElementById("bottom-dock-panel-risk-radar") as HTMLElement;
    expect(riskTabBtn).toBeTruthy();
    expect(riskPanel).toBeTruthy();

    // 1. Dock is open & pinned on `timeline`: clicking `风险聚光灯` switches tab and STAYS open & pinned
    wb.bottomDockOpenState = { hoverOpen: false, pinnedByClick: true, isOpen: true };
    applyBottomDockOpenState("click_inside");
    dispatchRealMouseClick(riskTabBtn);
    expect(wb.activeBottomDockTab).toBe("risk-radar");
    expect(wb.bottomDockOpenState).toEqual({
      hoverOpen: false,
      pinnedByClick: true,
      isOpen: true,
    });
    expect(dockEl.getAttribute("data-dock-open")).toBe("true");
    expect(dockEl.getAttribute("data-dock-pinned")).toBe("true");
    expect(dockEl.getAttribute("data-active-dock-tab")).toBe("risk-radar");
    expect(riskTabBtn.classList.contains("active")).toBe(true);
    expect(riskPanel.hidden).toBe(false);
    expect(riskPanel.classList.contains("active")).toBe(true);
    expect(summaryEl.getAttribute("data-has-summary")).toBe("true");

    // 2. Hover-expanded (unpinned) on `timeline`: clicking `风险聚光灯` switches and pins open
    dispatchRealMouseClick(timelineTabBtn);
    expect(wb.activeBottomDockTab).toBe("timeline");
    applyBottomDockOpenState("dismiss");
    expect(wb.bottomDockOpenState.isOpen).toBe(false);
    applyBottomDockOpenState("hover_enter");
    expect(wb.bottomDockOpenState).toEqual({
      hoverOpen: true,
      pinnedByClick: false,
      isOpen: true,
    });
    dispatchRealMouseClick(riskTabBtn);
    expect(wb.activeBottomDockTab).toBe("risk-radar");
    expect(wb.bottomDockOpenState.isOpen).toBe(true);
    expect(wb.bottomDockOpenState.pinnedByClick).toBe(true);
    expect(dockEl.getAttribute("data-dock-open")).toBe("true");

    // 3. Collapsed on `timeline`: clicking `风险聚光灯` directly opens & pins it
    dispatchRealMouseClick(timelineTabBtn);
    applyBottomDockOpenState("dismiss");
    expect(wb.bottomDockOpenState.isOpen).toBe(false);
    dispatchRealMouseClick(riskTabBtn);
    expect(wb.activeBottomDockTab).toBe("risk-radar");
    expect(wb.bottomDockOpenState.isOpen).toBe(true);
    expect(wb.bottomDockOpenState.pinnedByClick).toBe(true);
    expect(dockEl.getAttribute("data-dock-open")).toBe("true");

    // 4. Clicking a filter inside `风险聚光灯` keeps dock open and summary visible
    const unverifiedFilterBtn = riskPanel.querySelector<HTMLButtonElement>(
      '[data-risk-dock-filter="unverified"]',
    )!;
    expect(unverifiedFilterBtn).toBeTruthy();
    dispatchRealMouseClick(unverifiedFilterBtn);
    expect(wb.bottomDockOpenState.isOpen).toBe(true);
    expect(dockEl.getAttribute("data-dock-open")).toBe("true");
    expect(summaryEl.getAttribute("data-has-summary")).toBe("true");
    expect(host.hasBottomDockHold("ext.risk-radar")).toBe(true);

    // 5. Repeat-clicking active `风险聚光灯` collapses cleanly; clicking again re-expands & pins
    dispatchRealMouseClick(riskTabBtn);
    expect(wb.bottomDockOpenState.isOpen).toBe(false);
    expect(dockEl.getAttribute("data-dock-open")).toBe("false");
    dispatchRealMouseClick(riskTabBtn);
    expect(wb.bottomDockOpenState.isOpen).toBe(true);
    expect(wb.bottomDockOpenState.pinnedByClick).toBe(true);
    expect(dockEl.getAttribute("data-dock-open")).toBe("true");

    // 6. A plugin dock tab registered AFTER `wireBottomDock()` also works cleanly on single/repeat click
    await host.registerPlugin(
      defineKeystavePlugin({
        manifest: {
          id: "ext.late-dock-tab",
          name: "Late Dock Tab",
          version: "1.0.0",
          description: "Registered after wireBottomDock",
          slots: ["bottomDock.tab"],
        },
        activate(ctx) {
          ctx.registerBottomDockTab({
            id: "late-dock",
            title: "Late Tab",
            icon: "radar",
            order: 40,
            resolveSummary: () => ({
              pillText: "Late Summary",
              pillTone: "info",
              summaryText: "",
              metrics: ["1 item"],
            }),
            renderPanel: (container) => {
              container.innerHTML = `<div id="late-dock-body">Late</div>`;
            },
          });
        },
      }),
      { forceEnable: true },
    );
    host.syncDynamicDomSlots();

    const lateTabBtn = document.getElementById("bottom-dock-tab-late-dock") as HTMLButtonElement;
    expect(lateTabBtn).toBeTruthy();
    dispatchRealMouseClick(lateTabBtn);
    expect(wb.activeBottomDockTab).toBe("late-dock");
    expect(wb.bottomDockOpenState.isOpen).toBe(true);
    expect(wb.bottomDockOpenState.pinnedByClick).toBe(true);
    expect(summaryEl.getAttribute("data-has-summary")).toBe("true");
    const chip = summaryEl.querySelector("#plugin-dock-pill-late-dock.ks-status-chip");
    expect(chip?.getAttribute("data-tone")).toBe("info");
    const label = chip?.querySelector('[data-ks-tooltip-mode="overflow"]');
    expect(label?.textContent).toBe("Late Summary");
    expect(label?.getAttribute("data-ks-tooltip")).toBe("Late Summary");

    dispatchRealMouseClick(lateTabBtn);
    expect(wb.bottomDockOpenState.isOpen).toBe(false);
  } finally {
    wb.pluginHost = null;
  }
});
