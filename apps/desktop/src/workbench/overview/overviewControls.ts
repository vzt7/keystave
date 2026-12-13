import { eventTargetsElement } from "../core/dom.ts";
import { isInReactPortal } from "../core/islands.ts";
import { wb } from "../core/state.ts";
import { applyProjectOverviewState } from "./projectOverview.ts";

export function wireProjectOverviewToggle(): void {
  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  const overviewDrawerEl = document.getElementById("project-overview-drawer");
  const clearOverviewHoverCloseTimer = () => {
    if (wb.overviewHoverCloseTimer) {
      clearTimeout(wb.overviewHoverCloseTimer);
      wb.overviewHoverCloseTimer = null;
    }
  };
  const scheduleOverviewHoverClose = () => {
    clearOverviewHoverCloseTimer();
    wb.overviewHoverCloseTimer = setTimeout(() => {
      wb.overviewHoverCloseTimer = null;
      applyProjectOverviewState("hover_leave_timeout");
    }, 130);
  };
  if (overviewBtn) {
    overviewBtn.addEventListener("mouseenter", () => {
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("hover_enter");
    });
    overviewBtn.addEventListener("mouseleave", () => {
      scheduleOverviewHoverClose();
    });
    overviewBtn.onclick = (ev) => {
      ev.stopPropagation();
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("click_toggle");
    };
  }
  if (overviewDrawerEl) {
    overviewDrawerEl.addEventListener("mouseenter", () => {
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("hover_enter");
    });
    overviewDrawerEl.addEventListener("mouseleave", () => {
      scheduleOverviewHoverClose();
    });
    overviewDrawerEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
    });
  }
  document.addEventListener("mousedown", (ev) => {
    if (!wb.showProjectOverviewDrawer) return;
    const target =
      ev.target instanceof Element
        ? ev.target
        : ev.target instanceof Node
          ? ev.target.parentElement
          : null;
    if (target && isInReactPortal(target)) return;
    if (eventTargetsElement(ev, overviewBtn) || eventTargetsElement(ev, overviewDrawerEl)) {
      return;
    }
    clearOverviewHoverCloseTimer();
    applyProjectOverviewState("dismiss");
  });
}
