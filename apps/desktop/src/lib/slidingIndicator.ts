// Unified sliding active-tab indicator controller for horizontal, vertical, and wrapping tablists
// (`DESIGN.md` — Editorial Obsidian tab/segmented transition standard).

export type SlidingIndicatorAxis = "x" | "y" | "both";

export interface SlidingTabIndicatorOptions {
  /** Slider element (defaults to `:scope > [data-slot="tab-slider"]` or `:scope > .ks-tab-slider`). */
  slider?: HTMLElement | null;
  /** Selector for the currently active tab element. */
  activeSelector?: string;
  /** Axis to position/size: "x" (single row), "y" (vertical rail), or "both" (wrapping multi-row). */
  axis?: SlidingIndicatorAxis;
  /** Auto-scroll active tab into view when container overflows horizontally. */
  scrollActiveIntoView?: boolean;
  /** Padding in px around the active tab when scrolling into view (default: 6). */
  scrollPaddingPx?: number;
  /** Optional callback fired whenever the slider syncs to an active element. */
  onSync?: (activeEl: HTMLElement | null, slider: HTMLElement) => void;
}

export interface SlidingTabIndicatorSyncOptions {
  instant?: boolean;
  scrollIntoView?: boolean;
}

export interface SlidingTabIndicatorHandle {
  sync: (options?: SlidingTabIndicatorSyncOptions) => void;
  reset: () => void;
  disconnect: () => void;
}

const DEFAULT_ACTIVE_SELECTOR =
  '[role="tab"][aria-selected="true"], [data-active="true"], [data-selected], .active';

function findSliderElement(container: HTMLElement, explicit?: HTMLElement | null): HTMLElement | null {
  if (explicit) return explicit;
  return (
    container.querySelector<HTMLElement>(':scope > [data-slot="tab-slider"]') ??
    container.querySelector<HTMLElement>(":scope > .ks-tab-slider")
  );
}

function measureOffsetRelative(
  el: HTMLElement,
  ancestor: HTMLElement,
): { top: number; left: number } {
  if (el === ancestor) return { top: 0, left: 0 };
  let top = 0;
  let left = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== ancestor) {
    top += cur.offsetTop;
    left += cur.offsetLeft;
    const op = cur.offsetParent as HTMLElement | null;
    if (op && (op === ancestor || ancestor.contains(op))) {
      cur = op;
      continue;
    }
    if (op && !ancestor.contains(op)) {
      if (ancestor.offsetParent !== null && op === ancestor.offsetParent) {
        top -= ancestor.offsetTop;
        left -= ancestor.offsetLeft;
        break;
      }
    }
    const pe: HTMLElement | null = cur.parentElement;
    if (!pe || !ancestor.contains(pe)) break;
    cur = pe;
  }
  return { top, left };
}

function scrollTabIntoView(container: HTMLElement, activeEl: HTMLElement, pad: number): void {
  if (container.scrollWidth <= container.clientWidth) return;
  const rel = measureOffsetRelative(activeEl, container);
  const btnLeft = rel.left;
  const btnRight = btnLeft + activeEl.offsetWidth;
  const viewLeft = container.scrollLeft;
  const viewRight = viewLeft + container.clientWidth;
  if (btnLeft - pad < viewLeft) {
    container.scrollLeft = Math.max(0, btnLeft - pad);
  } else if (btnRight + pad > viewRight) {
    container.scrollLeft = Math.min(
      container.scrollWidth - container.clientWidth,
      btnRight - container.clientWidth + pad,
    );
  }
}

export function resetSlidingTabIndicator(
  container: HTMLElement | null,
  slider?: HTMLElement | null,
): void {
  if (!container) return;
  const resolvedSlider = findSliderElement(container, slider);
  delete container.dataset.sliderReady;
  if (resolvedSlider) {
    delete resolvedSlider.dataset.positioned;
  }
}

export function syncSlidingTabIndicator(
  container: HTMLElement | null,
  options: SlidingTabIndicatorOptions = {},
  syncOptions: SlidingTabIndicatorSyncOptions = {},
): void {
  if (!container) return;
  const slider = findSliderElement(container, options.slider);
  if (!slider) return;
  if (!slider.getAttribute("data-slot")) {
    slider.setAttribute("data-slot", "tab-slider");
  }

  const activeSelector = options.activeSelector ?? DEFAULT_ACTIVE_SELECTOR;
  const activeEl = container.querySelector<HTMLElement>(activeSelector);
  if (!activeEl) {
    slider.style.opacity = "0";
    delete container.dataset.sliderReady;
    options.onSync?.(null, slider);
    return;
  }

  const w = activeEl.offsetWidth;
  const h = activeEl.offsetHeight;
  if (w <= 0 || h <= 0) {
    delete container.dataset.sliderReady;
    delete slider.dataset.positioned;
    options.onSync?.(activeEl, slider);
    return;
  }

  const axis = options.axis ?? "both";
  const rel = measureOffsetRelative(activeEl, container);
  const x = axis === "y" ? 0 : rel.left;
  const y = axis === "x" ? 0 : rel.top;
  const needsSnap = Boolean(syncOptions.instant) || slider.dataset.positioned !== "true";

  const applyGeometry = () => {
    if (axis !== "y") slider.style.width = `${w}px`;
    if (axis !== "x") slider.style.height = `${h}px`;
    slider.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    slider.style.opacity = "1";
    container.dataset.sliderReady = "true";
  };

  if (needsSnap) {
    slider.style.transition = "none";
    applyGeometry();
    slider.dataset.positioned = "true";
    void slider.offsetWidth;
    slider.style.transition = "";
  } else {
    applyGeometry();
  }

  if (syncOptions.scrollIntoView ?? options.scrollActiveIntoView) {
    scrollTabIntoView(container, activeEl, options.scrollPaddingPx ?? 6);
  }

  options.onSync?.(activeEl, slider);
}

/**
 * Attaches an auto-syncing sliding tab indicator to a tablist / segmented control container.
 * Handles initial silent snap, ResizeObserver re-measurement, and active-state MutationObserver.
 */
export function attachSlidingTabIndicator(
  container: HTMLElement,
  options: SlidingTabIndicatorOptions = {},
): SlidingTabIndicatorHandle {
  const sync = (syncOptions?: SlidingTabIndicatorSyncOptions) => {
    syncSlidingTabIndicator(container, options, syncOptions);
  };

  const reset = () => {
    resetSlidingTabIndicator(container, options.slider);
  };

  sync({ instant: true, scrollIntoView: false });

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => {
      sync({ instant: true, scrollIntoView: false });
    });
    ro.observe(container);
  }

  let mo: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    mo = new MutationObserver((records) => {
      const slider = findSliderElement(container, options.slider);
      const relevant = records.some((r) => r.target !== slider && r.target !== container);
      if (relevant) {
        sync({ instant: false });
      }
    });
    mo.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-selected", "class", "data-active", "data-selected", "hidden"],
    });
  }

  return {
    sync,
    reset,
    disconnect: () => {
      ro?.disconnect();
      mo?.disconnect();
    },
  };
}
