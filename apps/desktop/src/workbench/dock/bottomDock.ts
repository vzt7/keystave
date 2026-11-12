// Bottom dock open state and active tab.
import { type BottomDockOpenAction, stepBottomDockOpenState } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import { syncBottomDockTabSlider } from "./dockTabSlider.ts";
import {
  closeTimelineMoreMenu,
  hideTimelineHoverPopover,
  refreshTimelineRulerLayout,
} from "./timeline.ts";
import { closeWhatIfConfirmPopover } from "./whatIfDock.ts";

export function setActiveBottomDockTab(tabId: string) {
  const prevTab = wb.activeBottomDockTab;
  const normalizedTab = (tabId || "timeline").trim() || "timeline";
  wb.activeBottomDockTab = normalizedTab;
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl) {
    dockEl.setAttribute("data-active-dock-tab", normalizedTab);
  }
  document
    .querySelectorAll<HTMLElement>("#bottom-dock-tabs [data-bottom-dock-tab]")
    .forEach((btn) => {
      const isMatch = btn.getAttribute("data-bottom-dock-tab") === normalizedTab;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-selected", isMatch ? "true" : "false");
    });
  syncBottomDockTabSlider(true);
  document
    .querySelectorAll<HTMLElement>("#bottom-dock-content-drawer [data-bottom-dock-panel]")
    .forEach((panel) => {
      const isMatch = panel.getAttribute("data-bottom-dock-panel") === normalizedTab;
      panel.classList.toggle("active", isMatch);
      panel.hidden = !isMatch;
    });
  if (normalizedTab !== "what-if" && wb.whatIfConfirmPopoverState.isOpen) {
    closeWhatIfConfirmPopover("dismiss");
  }
  if (normalizedTab === "timeline") {
    refreshTimelineRulerLayout();
  } else {
    hideTimelineHoverPopover();
    closeTimelineMoreMenu();
  }
  const summaryContainer = document.getElementById("bottom-dock-summary");
  if (summaryContainer) {
    let matchedHasContent = false;
    summaryContainer
      .querySelectorAll<HTMLElement>("[data-bottom-dock-summary-for]")
      .forEach((slot) => {
        const isMatch = slot.getAttribute("data-bottom-dock-summary-for") === normalizedTab;
        slot.hidden = !isMatch;
        if (isMatch && (slot.textContent || "").trim().length > 0) {
          matchedHasContent = true;
        }
      });
    summaryContainer.setAttribute("data-has-summary", matchedHasContent ? "true" : "false");
  }
  if (prevTab !== normalizedTab) {
    wb.pluginHost?.notifyTabLifecycle("bottomDock.tab", prevTab, "close");
  }
  wb.pluginHost?.notifyTabLifecycle("bottomDock.tab", normalizedTab, "open");
  wb.pluginHost?.notifyTabLifecycle("bottomDock.tab", normalizedTab, "activate");
  wb.pluginHost?.refreshActiveDynamicPanels();
}

export function isTimelineDockHoldActive(): boolean {
  if (wb.timelinePlaying || wb.timelineMoreMenuOpen) return true;
  const activeScrubberTs =
    wb.pendingScrubberTimestamp !== undefined
      ? wb.pendingScrubberTimestamp
      : (wb.SNAP?.scrubber_timestamp ?? null);
  return activeScrubberTs !== null;
}

export function isBottomDockHeldOpen(): boolean {
  return wb.bottomDockPluginHeld || isTimelineDockHoldActive();
}

export function syncBottomDockDomAttributes(): void {
  if (typeof document === "undefined") return;
  const heldOpen = isBottomDockHeldOpen();
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl) {
    dockEl.setAttribute("data-dock-open", wb.bottomDockOpenState.isOpen ? "true" : "false");
    dockEl.setAttribute(
      "data-dock-pinned",
      wb.bottomDockOpenState.pinnedByClick ? "true" : "false",
    );
    dockEl.setAttribute("data-dock-held", heldOpen ? "true" : "false");
  }
  const graphPane = document.getElementById("ks-graph-pane");
  if (graphPane) {
    graphPane.setAttribute("data-bottom-dock-open", wb.bottomDockOpenState.isOpen ? "true" : "false");
  }
}

export function setBottomDockPluginHeld(held: boolean): void {
  wb.bottomDockPluginHeld = held;
  syncBottomDockDomAttributes();
}

export function applyBottomDockOpenState(action: BottomDockOpenAction) {
  const wasOpen = wb.bottomDockOpenState.isOpen;
  const heldOpen = isBottomDockHeldOpen();
  wb.bottomDockOpenState = stepBottomDockOpenState(wb.bottomDockOpenState, action, { heldOpen });
  if (!wb.bottomDockOpenState.isOpen) {
    if (wb.whatIfConfirmPopoverState.isOpen) {
      closeWhatIfConfirmPopover("dismiss");
    }
    hideTimelineHoverPopover();
    closeTimelineMoreMenu();
  }
  syncBottomDockDomAttributes();
  // Re-measure the timeline ruler only on a closed -> open transition so inside clicks never
  // rebuild child menus or ticks mid-gesture (PIT-47).
  if (!wasOpen && wb.bottomDockOpenState.isOpen && wb.activeBottomDockTab === "timeline") {
    refreshTimelineRulerLayout();
  }
}
