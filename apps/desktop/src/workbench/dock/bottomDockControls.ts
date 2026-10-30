import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "./bottomDock.ts";
import { syncBottomDockTabSlider } from "./dockTabSlider.ts";

export const clearBottomDockHoverCloseTimer = () => {
  if (wb.bottomDockHoverCloseTimer) {
    clearTimeout(wb.bottomDockHoverCloseTimer);
    wb.bottomDockHoverCloseTimer = null;
  }
};

export const scheduleBottomDockHoverClose = () => {
  clearBottomDockHoverCloseTimer();
  wb.bottomDockHoverCloseTimer = setTimeout(() => {
    wb.bottomDockHoverCloseTimer = null;
    applyBottomDockOpenState("hover_leave_timeout");
  }, 130);
};

export function wireBottomDock(): void {
  // Authoritative Two-Layer Chronograph Bottom Dock & Timeline Controls
  const aeonDockEl = document.getElementById("aeon-scrubber-dock");
  const bottomDockTabsEl = document.getElementById("bottom-dock-tabs");
  if (aeonDockEl) {
    aeonDockEl.addEventListener("mouseenter", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("hover_enter");
    });
    aeonDockEl.addEventListener("mouseleave", () => {
      scheduleBottomDockHoverClose();
    });
    aeonDockEl.addEventListener("mousedown", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_inside");
    });
    aeonDockEl.addEventListener("click", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_inside");
    });
  }
  if (bottomDockTabsEl) {
    bottomDockTabsEl.addEventListener(
      "wheel",
      (ev) => {
        if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
          bottomDockTabsEl.scrollLeft += ev.deltaY;
        }
      },
      { passive: true },
    );
    bottomDockTabsEl
      .querySelectorAll<HTMLButtonElement>("[data-bottom-dock-tab]")
      .forEach((tabBtn) => {
        tabBtn.addEventListener("click", () => {
          const tabId = tabBtn.getAttribute("data-bottom-dock-tab") || "timeline";
          setActiveBottomDockTab(tabId);
          clearBottomDockHoverCloseTimer();
          applyBottomDockOpenState("click_inside");
        });
      });
    if (typeof ResizeObserver !== "undefined") {
      const dockTabsRo = new ResizeObserver(() => {
        syncBottomDockTabSlider(false);
      });
      dockTabsRo.observe(bottomDockTabsEl);
      bottomDockTabsEl.querySelectorAll<HTMLElement>(".aeon-dock-tab-btn").forEach((btn) => {
        dockTabsRo.observe(btn);
      });
    }
    if (typeof MutationObserver !== "undefined") {
      const dockTabsMo = new MutationObserver(() => {
        syncBottomDockTabSlider(false);
      });
      dockTabsMo.observe(bottomDockTabsEl, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  }
}
