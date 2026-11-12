// Bottom dock open state and active tab.
import { type BottomDockOpenAction, stepBottomDockOpenState } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import { syncBottomDockTabSlider } from "./dockTabSlider.ts";
import {
  hideTimelineHoverPopover,
  hideTimelineKeyframeTooltip,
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
    hideTimelineKeyframeTooltip();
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

export function applyBottomDockOpenState(action: BottomDockOpenAction) {
  wb.bottomDockOpenState = stepBottomDockOpenState(wb.bottomDockOpenState, action);
  if (!wb.bottomDockOpenState.isOpen && wb.whatIfConfirmPopoverState.isOpen) {
    closeWhatIfConfirmPopover("dismiss");
  }
  const dockEl = document.getElementById("aeon-scrubber-dock");
  if (dockEl) {
    dockEl.setAttribute("data-dock-open", wb.bottomDockOpenState.isOpen ? "true" : "false");
    dockEl.setAttribute(
      "data-dock-pinned",
      wb.bottomDockOpenState.pinnedByClick ? "true" : "false",
    );
  }
  const graphPane = document.getElementById("ks-graph-pane");
  if (graphPane) {
    graphPane.setAttribute("data-bottom-dock-open", wb.bottomDockOpenState.isOpen ? "true" : "false");
  }
  if (!wb.bottomDockOpenState.isOpen) {
    hideTimelineHoverPopover();
    hideTimelineKeyframeTooltip();
  } else if (wb.activeBottomDockTab === "timeline") {
    refreshTimelineRulerLayout();
  }
}
