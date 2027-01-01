// Bottom dock open state and active tab.
import { hudPortalContainer } from "../../lib/portal.ts";
import { type BottomDockOpenAction, stepBottomDockOpenState } from "../core/hudModels.ts";
import { t } from "../core/i18n.ts";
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

export function isBottomDockOutsideClickLocked(): boolean {
  return wb.timelinePlaying || wb.bottomDockPluginOutsideLock;
}

export function syncBottomDockDomAttributes(): void {
  if (typeof document === "undefined") return;
  const isOpen = wb.bottomDockOpenState.isOpen;
  hudPortalContainer()?.toggleAttribute("data-bottom-dock-open", isOpen);
  const heldOpen = isBottomDockHeldOpen();
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl) {
    dockEl.setAttribute("data-dock-open", isOpen ? "true" : "false");
    dockEl.setAttribute(
      "data-dock-pinned",
      wb.bottomDockOpenState.pinnedByClick ? "true" : "false",
    );
    dockEl.setAttribute("data-dock-held", heldOpen ? "true" : "false");
  }
  const toggleBtn = document.getElementById("bottom-dock-toggle-btn") as HTMLButtonElement | null;
  if (toggleBtn) {
    const tipKey = isOpen ? "dock.collapseTip" : "dock.expandTip";
    const tipText = t(tipKey);
    toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    toggleBtn.setAttribute("data-i18n-title", tipKey);
    toggleBtn.setAttribute("aria-label", tipText);
    toggleBtn.title = tipText;
  }
  const graphPane = document.getElementById("ks-graph-pane");
  if (graphPane) {
    graphPane.setAttribute("data-bottom-dock-open", isOpen ? "true" : "false");
  }
}

export function setBottomDockPluginHeld(held: boolean, lockOutsideClick = false): void {
  wb.bottomDockPluginHeld = held;
  wb.bottomDockPluginOutsideLock = held && lockOutsideClick;
  syncBottomDockDomAttributes();
}

export function applyBottomDockOpenState(action: BottomDockOpenAction) {
  const wasOpen = wb.bottomDockOpenState.isOpen;
  if (action === "open" || action === "click_inside") {
    wb.suppressBottomDockHoverUntilLeave = false;
  }
  const heldOpen = isBottomDockHeldOpen();
  const lockOutsideClick = isBottomDockOutsideClickLocked();
  wb.bottomDockOpenState = stepBottomDockOpenState(wb.bottomDockOpenState, action, {
    heldOpen,
    lockOutsideClick,
  });
  if (!wb.bottomDockOpenState.isOpen) {
    if (wb.whatIfConfirmPopoverState.isOpen) {
      closeWhatIfConfirmPopover("dismiss");
    }
    hideTimelineHoverPopover();
    closeTimelineMoreMenu();
  }
  syncBottomDockDomAttributes();
  if (wasOpen && !wb.bottomDockOpenState.isOpen) {
    wb.pluginHost?.notifyTabLifecycle("bottomDock.tab", wb.activeBottomDockTab, "close");
  } else if (!wasOpen && wb.bottomDockOpenState.isOpen) {
    wb.pluginHost?.notifyTabLifecycle("bottomDock.tab", wb.activeBottomDockTab, "open");
    // Re-measure the timeline ruler only on a closed -> open transition so inside clicks never
    // rebuild child menus or ticks mid-gesture (PIT-47).
    if (wb.activeBottomDockTab === "timeline") {
      refreshTimelineRulerLayout();
    }
  }
}

export function collapseBottomDockFromHeader(): void {
  wb.suppressBottomDockHoverUntilLeave = true;
  applyBottomDockOpenState("dismiss");
}

export function toggleBottomDockFromHeader(): void {
  if (wb.bottomDockOpenState.isOpen) {
    collapseBottomDockFromHeader();
  } else {
    wb.suppressBottomDockHoverUntilLeave = false;
    applyBottomDockOpenState("click_inside");
  }
}

export function handleBottomDockTabClick(tabId: string): void {
  const normalizedTab = (tabId || "timeline").trim() || "timeline";
  if (
    normalizedTab === wb.activeBottomDockTab &&
    wb.bottomDockOpenState.isOpen &&
    (wb.bottomDockOpenState.pinnedByClick || isBottomDockHeldOpen())
  ) {
    collapseBottomDockFromHeader();
    return;
  }
  setActiveBottomDockTab(normalizedTab);
  applyBottomDockOpenState("click_inside");
}
