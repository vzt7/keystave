// Canvas toolbar (`.pane-tab-bar`) density: the bar sits between the pinned sidebar and the expanded
// drawer, so it drops trigger badges, then the right group's labels, then every label until it fits.
// Measuring beats fixed breakpoints here: labels change with language and plugins add buttons.

export const CANVAS_TOOLBAR_DENSITIES = ["full", "compact", "icons-right", "icons"] as const;
export type CanvasToolbarDensity = (typeof CANVAS_TOOLBAR_DENSITIES)[number];

/** First density whose content fits `availableWidth`; the tightest one when none does. */
export function pickCanvasToolbarDensity(
  availableWidth: number,
  requiredWidth: (density: CanvasToolbarDensity) => number,
): CanvasToolbarDensity {
  for (const density of CANVAS_TOOLBAR_DENSITIES) {
    if (requiredWidth(density) <= availableWidth) return density;
  }
  return CANVAS_TOOLBAR_DENSITIES[CANVAS_TOOLBAR_DENSITIES.length - 1];
}

export function fitCanvasToolbar(bar: HTMLElement): void {
  if (bar.closest?.("#unified-main-stage")?.getAttribute("data-stage-mode") === "preview") {
    return;
  }
  const style = getComputedStyle(bar);
  const available = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  // The preview stage collapses the canvas pane to 0px; keep the last density until it comes back.
  if (available <= 0) return;
  const gap = parseFloat(style.columnGap) || 0;
  const groups = Array.from(bar.querySelectorAll<HTMLElement>(":scope > .pane-tab-group"));
  const contextEl = bar.querySelector<HTMLElement>(":scope > .pane-tab-context");
  const visibleContextCount = contextEl
    ? Array.from(contextEl.children).filter(
        (child) => !(child as HTMLElement).hidden && child.getAttribute("hidden") === null,
      ).length
    : 0;
  const contextBudget = visibleContextCount > 0 ? Math.min(220, visibleContextCount * 116) + gap : 0;
  const density = pickCanvasToolbarDensity(available, (candidate) => {
    bar.dataset.toolbarDensity = candidate;
    const contentWidth = groups.reduce((sum, group) => sum + group.getBoundingClientRect().width, 0);
    return contentWidth + gap * Math.max(0, groups.length - 1) + contextBudget;
  });
  bar.dataset.toolbarDensity = density;
}

// Refit when the space changes (window, drawer width, sidebar pin) or the content does (labels,
// language, plugin buttons, web fonts). Observing the groups' sizes instead of DOM mutations keeps
// the frequent same-text label rewrites from triggering a measure.
export function wireCanvasToolbarFit(): void {
  const bar = document.querySelector<HTMLElement>("#ks-graph-pane > .pane-tab-bar");
  if (!bar || typeof ResizeObserver === "undefined") return;
  let frame = 0;
  const scheduleFit = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fitCanvasToolbar(bar);
    });
  };
  const observer = new ResizeObserver(scheduleFit);
  observer.observe(bar);
  bar.querySelectorAll<HTMLElement>(":scope > .pane-tab-group").forEach((group) => {
    observer.observe(group);
  });
  const contextEl = bar.querySelector<HTMLElement>(":scope > .pane-tab-context");
  if (contextEl && typeof MutationObserver !== "undefined") {
    const mutObserver = new MutationObserver(scheduleFit);
    mutObserver.observe(contextEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "data-open", "class"],
    });
  }
  void document.fonts?.ready.then(scheduleFit);
}
