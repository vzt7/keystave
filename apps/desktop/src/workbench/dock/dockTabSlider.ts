// Bottom dock segmented tab slider.
import { computeDrawerSegSliderStyle } from "../drawer/drawerModel.ts";

export function syncBottomDockTabSlider(scrollActiveIntoView = false) {
  if (typeof document === "undefined") return;
  const tabsEl =
    document.getElementById("bottom-dock-tabs") ??
    document.querySelector<HTMLElement>(".aeon-dock-tabs");
  if (!tabsEl) return;
  const buttons = Array.from(tabsEl.querySelectorAll<HTMLElement>(".aeon-dock-tab-btn"));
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
    tabsEl.style.setProperty("--dock-slider-w", `${style.widthPx}px`);
    tabsEl.style.setProperty("--dock-slider-x", `${style.translateXPx}px`);
  }

  const activeBtn = buttons[activeIdx];
  if (scrollActiveIntoView && activeBtn && tabsEl.scrollWidth > tabsEl.clientWidth) {
    const btnLeft = activeBtn.offsetLeft;
    const btnRight = btnLeft + activeBtn.offsetWidth;
    const viewLeft = tabsEl.scrollLeft;
    const viewRight = viewLeft + tabsEl.clientWidth;
    const pad = 6;
    if (btnLeft - pad < viewLeft) {
      tabsEl.scrollLeft = Math.max(0, btnLeft - pad);
    } else if (btnRight + pad > viewRight) {
      tabsEl.scrollLeft = Math.min(
        tabsEl.scrollWidth - tabsEl.clientWidth,
        btnRight - tabsEl.clientWidth + pad,
      );
    }
  }
}
