// Right drawer shell: open/close/hover state, toggle button, persisted state, stage mode
// and drawer view switching.
import { hudPortalContainer } from "../../lib/portal.ts";
import type { RightPanelView } from "../agent/agentTypes.ts";
import { dismissAgentModelMenu } from "../agent/agentStore.ts";
import { showChat } from "../agent/captureStore.ts";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { SidebarTabId } from "../core/types.ts";
import { flushCanvasEditorLine } from "../editor/editorCore.ts";
import { closeCanvasReview } from "./drawerStore.ts";
import { applyCanvasDrawerWidth } from "./drawerMetrics.ts";
import {
  computeDrawerSegSliderStyle,
  RIGHT_DRAWER_STORAGE_KEY,
  type RightDrawerExpandMode,
  type RightDrawerExpandOptions,
  type RightDrawerOpenAction,
  type RightDrawerOpenState,
  stepRightDrawerState,
} from "./drawerModel.ts";

// ── Item 1 & Item 2: Stage Mode, Right Drawer State Memory, & Left Sidebar State Machine ──

export function saveRightDrawerStateToStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(
      RIGHT_DRAWER_STORAGE_KEY,
      JSON.stringify({
        stageMode: wb.activeStageMode,
        drawerState: wb.canvasDrawerState,
        expandMode: wb.rightDrawerState.expandMode,
        lastExpandMode: wb.rightDrawerState.lastExpandMode,
        rightView: wb.rightPanelView,
        drawerWidth: wb.canvasDrawerWidth,
      }),
    );
  } catch {
    // Ignore storage write errors
  }
}

function renderRightDrawerToggleTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  const btn = document.getElementById("toggle-right-drawer-btn");
  if (!tipEl || !btn) return;

  const isOpen = wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded";
  const isZh = wb.currentLang === "zh";

  let tipMode: "closed" | "temporary" | "pinned" = "closed";
  let stateLabel = "";

  if (!isOpen) {
    tipMode = "closed";
    stateLabel = isZh ? "已收起" : "Closed";
  } else if (wb.rightDrawerState.hoverOpen && !wb.rightDrawerState.hoverClickedInside) {
    tipMode = "temporary";
    stateLabel = isZh ? "悬浮预览" : "Hover Preview";
  } else if (wb.rightDrawerState.expandMode === "temporary") {
    tipMode = "temporary";
    stateLabel = isZh ? "临时展开" : "Temporary";
  } else {
    tipMode = "pinned";
    stateLabel = isZh ? "固定展开" : "Pinned";
  }

  tipEl.setAttribute("data-tip-mode", tipMode);
  tipEl.textContent = stateLabel;

  const rect = btn.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0 && typeof window !== "undefined") {
    tipEl.style.top = `${Math.round(rect.bottom + 6)}px`;
    tipEl.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
  }
}

export function showRightDrawerToggleTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  if (!tipEl) return;
  renderRightDrawerToggleTooltip();
  tipEl.classList.add("visible");
}

export function hideRightDrawerToggleTooltip() {
  if (typeof document === "undefined") return;
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  tipEl?.classList.remove("visible");
}

export function syncRightDrawerToggleBtn() {
  if (typeof document === "undefined") return;
  const isOpen = wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded";
  const modeAttr = !isOpen
    ? "closed"
    : wb.rightDrawerState.expandMode === "temporary"
      ? "temporary"
      : "pinned";
  const btn = document.getElementById("toggle-right-drawer-btn");
  if (btn) {
    btn.classList.toggle("active", isOpen);
    btn.setAttribute("data-drawer-open", isOpen ? "true" : "false");
    btn.setAttribute("data-drawer-mode", modeAttr);
    btn.setAttribute("data-drawer-hover", wb.rightDrawerState.hoverOpen ? "true" : "false");
    btn.setAttribute("data-last-expand-mode", wb.rightDrawerState.lastExpandMode);
    btn.setAttribute("aria-expanded", isOpen ? "true" : "false");

    const tipKey = !isOpen
      ? "top.drawerTipClosed"
      : wb.rightDrawerState.hoverOpen
        ? "top.drawerTipHover"
        : wb.rightDrawerState.expandMode === "temporary"
          ? "top.drawerTipTemp"
          : "top.drawerTipPinned";
    btn.setAttribute("aria-label", t(tipKey));
    btn.removeAttribute("title");
  }
  const tipEl = document.getElementById("ks-right-drawer-tooltip");
  if (tipEl?.classList.contains("visible")) {
    renderRightDrawerToggleTooltip();
  }
}

function syncDrawerContent() {
  if (wb.rightPanelView === "doc") flushCanvasEditorLine();
  else if (wb.rightPanelView !== "agent") wb.pluginHost?.refreshActiveDynamicPanels();
}

export function applyRightDrawerState(
  action: RightDrawerOpenAction,
  persist = true,
  explicitMode?: RightDrawerExpandMode,
): RightDrawerOpenState {
  wb.rightDrawerState = stepRightDrawerState(
    {
      ...wb.rightDrawerState,
      stageMode: wb.activeStageMode,
      drawerState: wb.canvasDrawerState === "expanded" ? "expanded" : "closed",
      isOpen: wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded",
    },
    action,
    explicitMode,
  );
  if (!wb.rightDrawerState.isOpen || wb.rightDrawerState.stageMode !== "canvas") closeCanvasReview();
  if (!wb.rightDrawerState.isOpen) dismissAgentModelMenu();
  const prevStageMode = wb.activeStageMode;
  const stageModeChanged = prevStageMode !== wb.rightDrawerState.stageMode;
  if (stageModeChanged) {
    wb.activeStageMode = wb.rightDrawerState.stageMode;
    if (typeof document !== "undefined") {
      const stageEl = document.getElementById("unified-main-stage");
      if (stageEl) {
        stageEl.setAttribute("data-stage-mode", wb.activeStageMode);
      }
      syncStageToggleButtons();
    }
  }
  const prevDrawerState = wb.canvasDrawerState;
  wb.canvasDrawerState = wb.rightDrawerState.drawerState;
  if (
    stageModeChanged ||
    (prevDrawerState !== wb.canvasDrawerState && wb.activeStageMode === "canvas")
  ) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    wb.drawerTransitionHoldUntilMs = Math.max(wb.drawerTransitionHoldUntilMs, now + 260);
    wakeCanvasFrameLoop(now);
  }
  if (typeof document !== "undefined") {
    const editorPane = document.getElementById("ks-editor-pane");
    if (editorPane) {
      editorPane.setAttribute("data-drawer-state", wb.canvasDrawerState);
      editorPane.setAttribute("data-drawer-expand-mode", wb.rightDrawerState.expandMode);
      if (wb.rightDrawerState.hoverOpen) {
        editorPane.setAttribute("data-drawer-hover", "true");
      } else {
        editorPane.removeAttribute("data-drawer-hover");
      }
    }
    const stageEl = document.getElementById("unified-main-stage");
    if (stageEl) {
      stageEl.setAttribute("data-drawer-state", wb.canvasDrawerState);
      stageEl.setAttribute("data-drawer-expand-mode", wb.rightDrawerState.expandMode);
    }
    syncRightDrawerToggleBtn();
  }
  if (stageModeChanged || prevDrawerState !== wb.canvasDrawerState) syncDrawerContent();
  if (persist) {
    saveRightDrawerStateToStorage();
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      wb.editorView?.requestMeasure();
    });
  }
  return wb.rightDrawerState;
}

/**
 * Unified entry point for all non-manual-toggle-button right drawer expansions.
 * Defaults to `"temporary"` (`临时展开`) unless `{ mode: "pinned" }` is explicitly specified.
 */
export function expandRightDrawer(options: RightDrawerExpandOptions = {}): RightDrawerOpenState {
  if (wb.rightDrawerHoverCloseTimer) {
    clearTimeout(wb.rightDrawerHoverCloseTimer);
    wb.rightDrawerHoverCloseTimer = null;
  }
  if (options.view) {
    // A discussion, source extraction or explicit assistant launch always reveals the chat.
    if (options.view === "agent") showChat();
    setRightPanelView(options.view);
  }
  if (options.exitPreviewToCanvas && wb.activeStageMode === "preview") {
    setStageMode("canvas");
  }
  if (wb.activeStageMode === "canvas" || options.mode) {
    const state = applyRightDrawerState("expand_from_other", options.persist ?? true, options.mode);
    wakeCanvasFrameLoop();
    return state;
  }
  wakeCanvasFrameLoop();
  return wb.rightDrawerState;
}

export function closeRightDrawer(
  options: { exitPreviewToCanvas?: boolean; persist?: boolean } = {},
): RightDrawerOpenState {
  if (wb.rightDrawerHoverCloseTimer) {
    clearTimeout(wb.rightDrawerHoverCloseTimer);
    wb.rightDrawerHoverCloseTimer = null;
  }
  if (options.exitPreviewToCanvas && wb.activeStageMode === "preview") {
    setStageMode("canvas");
  }
  const prevOpen = wb.rightDrawerState.isOpen;
  const nextState = applyRightDrawerState("close", options.persist ?? true);
  if (prevOpen && !nextState.isOpen) {
    wb.pluginHost?.notifyTabLifecycle("rightDrawer.tab", wb.rightPanelView, "close");
  }
  wakeCanvasFrameLoop();
  return nextState;
}

export function toggleRightDrawer() {
  if (wb.rightDrawerHoverCloseTimer) {
    clearTimeout(wb.rightDrawerHoverCloseTimer);
    wb.rightDrawerHoverCloseTimer = null;
  }
  applyRightDrawerState("click_toggle_btn");
  wb.suppressRightDrawerHoverUntilLeave = !wb.rightDrawerState.isOpen;
}

export function loadRightDrawerStateFromStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(RIGHT_DRAWER_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      stageMode?: "canvas" | "preview";
      drawerState?: string;
      expandMode?: RightDrawerExpandMode;
      lastExpandMode?: RightDrawerExpandMode;
      rightView?: RightPanelView;
      drawerWidth?: number;
    };
    if (typeof parsed.drawerWidth === "number" && Number.isFinite(parsed.drawerWidth)) {
      applyCanvasDrawerWidth(parsed.drawerWidth);
    }
    if (parsed.lastExpandMode === "temporary" || parsed.lastExpandMode === "pinned") {
      wb.rightDrawerState.lastExpandMode = parsed.lastExpandMode;
    }
    if (parsed.expandMode === "temporary" || parsed.expandMode === "pinned") {
      wb.rightDrawerState.expandMode = parsed.expandMode;
      if (!parsed.lastExpandMode) {
        wb.rightDrawerState.lastExpandMode = parsed.expandMode;
      }
    }
    if (parsed.drawerState === "expanded") {
      expandRightDrawer({
        mode: parsed.expandMode === "pinned" ? "pinned" : "temporary",
        persist: false,
      });
    } else if (typeof parsed.drawerState === "string") {
      closeRightDrawer({ persist: false });
    }
    if (parsed.rightView) {
      setRightPanelView(parsed.rightView);
    }
    if (parsed.stageMode === "canvas" || parsed.stageMode === "preview") {
      setStageMode(parsed.stageMode);
    }
  } catch {
    // Ignore storage read errors
  }
}

export function setStageMode(mode: "canvas" | "preview") {
  if (mode !== "canvas") closeCanvasReview();
  const prevMode = wb.activeStageMode;
  if (mode !== prevMode) dismissAgentModelMenu();
  wb.activeStageMode = mode;
  const stageEl = typeof document !== "undefined" ? document.getElementById("unified-main-stage") : null;
  if (stageEl) {
    stageEl.setAttribute("data-stage-mode", mode);
  }
  syncStageToggleButtons();
  saveRightDrawerStateToStorage();
  if (prevMode !== mode) {
    syncDrawerContent();
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    wb.drawerTransitionHoldUntilMs = Math.max(wb.drawerTransitionHoldUntilMs, now + 260);
    wakeCanvasFrameLoop(now);
  } else {
    wakeCanvasFrameLoop();
  }

  if (typeof requestAnimationFrame === "function") {
    if (mode === "preview") {
      requestAnimationFrame(() => {
        wb.editorView?.requestMeasure();
        // The assistant keeps its scroll position; only the document editor takes focus.
        if (wb.rightPanelView === "doc") wb.editorView?.focus();
      });
    } else {
      requestAnimationFrame(() => {
        wb.editorView?.requestMeasure();
      });
    }
  }
}

export function setCanvasDrawerState(
  state: "closed" | "expanded",
  expandAction?: RightDrawerOpenAction,
  explicitMode?: RightDrawerExpandMode,
) {
  if (expandAction) {
    if (wb.rightDrawerHoverCloseTimer) {
      clearTimeout(wb.rightDrawerHoverCloseTimer);
      wb.rightDrawerHoverCloseTimer = null;
    }
    applyRightDrawerState(expandAction, true, explicitMode);
    return;
  }
  if (state === "expanded") {
    expandRightDrawer({ mode: explicitMode });
  } else {
    closeRightDrawer();
  }
}

export function syncDrawerViewSegSlider(scrollActiveIntoView = false) {
  if (typeof document === "undefined") return;
  const segEl =
    document.getElementById("drawer-view-seg") ??
    document.querySelector<HTMLElement>(".drawer-view-seg");
  if (!segEl) return;
  const buttons = Array.from(segEl.querySelectorAll<HTMLElement>(".drawer-seg-btn"));
  if (buttons.length === 0) return;

  let activeIdx = buttons.findIndex((b) => b.classList.contains("active"));
  if (activeIdx < 0) {
    activeIdx = 0;
  }
  const style = computeDrawerSegSliderStyle(
    activeIdx,
    buttons.map((b) => ({
      offsetLeft: b.offsetLeft,
      offsetWidth: b.offsetWidth,
    })),
  );
  if (style) {
    segEl.style.setProperty("--seg-slider-w", `${style.widthPx}px`);
    segEl.style.setProperty("--seg-slider-x", `${style.translateXPx}px`);
  }

  const activeBtn = buttons[activeIdx];
  if (scrollActiveIntoView && activeBtn && segEl.scrollWidth > segEl.clientWidth) {
    const btnLeft = activeBtn.offsetLeft;
    const btnRight = btnLeft + activeBtn.offsetWidth;
    const viewLeft = segEl.scrollLeft;
    const viewRight = viewLeft + segEl.clientWidth;
    const pad = 6;
    if (btnLeft - pad < viewLeft) {
      segEl.scrollLeft = Math.max(0, btnLeft - pad);
    } else if (btnRight + pad > viewRight) {
      segEl.scrollLeft = Math.min(
        segEl.scrollWidth - segEl.clientWidth,
        btnRight - segEl.clientWidth + pad,
      );
    }
  }
}

export function setRightPanelView(view: RightPanelView) {
  closeCanvasReview();
  const prevView = wb.rightPanelView;
  if (view !== "agent") dismissAgentModelMenu();
  wb.rightPanelView = view;
  const pane = document.getElementById("ks-editor-pane");
  pane?.setAttribute("data-right-view", view);
  document.querySelectorAll<HTMLElement>("[data-right-view-btn]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rightViewBtn === view);
  });
  document.querySelectorAll<HTMLElement>(".drawer-view[data-drawer-view]").forEach((viewEl) => {
    viewEl.classList.toggle("active-drawer-view", viewEl.dataset.drawerView === view);
  });
  document.querySelectorAll<HTMLElement>(".drawer-head-actions[data-for]").forEach((bar) => {
    bar.classList.toggle("active", bar.dataset.for === view);
  });
  if (prevView !== view) {
    wb.pluginHost?.notifyTabLifecycle("rightDrawer.tab", prevView, "close");
  }
  wb.pluginHost?.notifyTabLifecycle("rightDrawer.tab", view, "open");
  wb.pluginHost?.notifyTabLifecycle("rightDrawer.tab", view, "activate");
  wb.pluginHost?.refreshActiveDynamicPanels();
  syncDrawerViewSegSlider(true);
  syncStageToggleButtons();
  saveRightDrawerStateToStorage();
  if (view === "agent") {
    // The feed's signature (language, content version, message count) already says whether it
    // changed while hidden; clearing it here rebuilt the feed and jumped it to the bottom.
    wb.agentContextSignature = "";
    hooks.renderAgentPanel();
  } else if (view === "doc") {
    flushCanvasEditorLine();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => wb.editorView?.requestMeasure());
    }
  }
}

export function syncStageToggleButtons() {
  if (typeof document === "undefined") return;
  const activeStageTab: "canvas" | "agent" =
    wb.activeStageMode === "canvas" ? "canvas" : "agent";
  hudPortalContainer()?.toggleAttribute("data-canvas-stage", activeStageTab === "canvas");
  document
    .getElementById("stage-mode-segmented")
    ?.setAttribute("data-active-stage-tab", activeStageTab);
  document
    .getElementById("stage-toggle-canvas")
    ?.classList.toggle("active", activeStageTab === "canvas");
  document
    .getElementById("stage-toggle-agent")
    ?.classList.toggle("active", activeStageTab === "agent");
  document.querySelectorAll<HTMLElement>(".ribbon-icon[data-sidebar-tab]").forEach((tabEl) => {
    const tabId = tabEl.dataset.sidebarTab as SidebarTabId | undefined;
    tabEl.classList.toggle("active", wb.sidebarPinnedOpen && tabId === wb.activeSidebarTab);
  });
  syncRightDrawerToggleBtn();
}
