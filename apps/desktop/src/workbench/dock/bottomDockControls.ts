import { wb } from "../core/state.ts";
import {
  applyBottomDockOpenState,
  handleBottomDockTabClick,
  toggleBottomDockFromHeader,
} from "./bottomDock.ts";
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
  const toggleBtn = document.getElementById("bottom-dock-toggle-btn") as HTMLButtonElement | null;
  if (aeonDockEl) {
    aeonDockEl.addEventListener("mouseenter", () => {
      clearBottomDockHoverCloseTimer();
      if (wb.suppressBottomDockHoverUntilLeave) {
        return;
      }
      applyBottomDockOpenState("hover_enter");
    });
    aeonDockEl.addEventListener("mouseleave", () => {
      wb.suppressBottomDockHoverUntilLeave = false;
      scheduleBottomDockHoverClose();
    });
    aeonDockEl.addEventListener("mousedown", (ev) => {
      clearBottomDockHoverCloseTimer();
      if ((ev.target as HTMLElement | null)?.closest?.("#bottom-dock-toggle-btn, [data-bottom-dock-tab]")) {
        return;
      }
      applyBottomDockOpenState("click_inside");
    });
    aeonDockEl.addEventListener("click", (ev) => {
      clearBottomDockHoverCloseTimer();
      if ((ev.target as HTMLElement | null)?.closest?.("#bottom-dock-toggle-btn, [data-bottom-dock-tab]")) {
        return;
      }
      applyBottomDockOpenState("click_inside");
    });
  }
  if (toggleBtn) {
    toggleBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      clearBottomDockHoverCloseTimer();
      toggleBottomDockFromHeader();
    });
  }
  if (bottomDockTabsEl && bottomDockTabsEl.dataset.delegationBound !== "true") {
    bottomDockTabsEl.dataset.delegationBound = "true";
    bottomDockTabsEl.addEventListener(
      "wheel",
      (ev) => {
        if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
          bottomDockTabsEl.scrollLeft += ev.deltaY;
        }
      },
      { passive: true },
    );
    bottomDockTabsEl.addEventListener("click", (ev) => {
      const tabBtn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        "[data-bottom-dock-tab]",
      );
      if (!tabBtn || !bottomDockTabsEl.contains(tabBtn)) return;
      ev.stopPropagation();
      const tabId = tabBtn.getAttribute("data-bottom-dock-tab") || "timeline";
      clearBottomDockHoverCloseTimer();
      handleBottomDockTabClick(tabId);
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
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
  }
}
