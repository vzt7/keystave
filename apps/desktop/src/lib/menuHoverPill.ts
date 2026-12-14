// Unified sliding hover-pill controller shared by all menus, selects, comboboxes,
// context menus, and autocomplete popovers (`DESIGN.md` — Editorial Obsidian motion).

export interface MenuHoverPillGeometry {
  top: number;
  height: number;
  left: number | null;
  width: number | null;
  visible: boolean;
}

export interface PositionMenuPillOptions {
  visible?: boolean;
  isVisible?: boolean;
  instant?: boolean;
  /** Snap without sliding when revealing from a hidden state (prevents ghost-glide on re-entry). */
  snapOnReveal?: boolean;
  /** Optional nested scroll viewport inside `container` whose scrollTop clamps the pill. */
  scrollViewport?: HTMLElement | null;
  /** Sync horizontal `left` and `width` to the hovered item (for nested or variable-inset rows). */
  syncHorizontal?: boolean;
  /** Optional semantic tone applied to `pill.dataset.tone` (e.g. `"danger"`). */
  tone?: string | null;
}

export interface AttachMenuHoverPillOptions {
  pill?: HTMLElement | null;
  itemSelector: string;
  /** Items matching this selector are ignored (default: `[data-disabled], :disabled, .is-disabled`). */
  disabledSelector?: string;
  /** Non-item regions that explicitly hide the pill when hovered (dividers NOT matching keep pill steady). */
  hideOnSelector?: string;
  /** Optional nested scroll viewport (element or selector within `container`) for scroll clamping. */
  scrollViewport?: HTMLElement | string | null;
  /** Sync horizontal `left` and `width` from each hovered item. */
  syncHorizontal?: boolean;
  /** Selector for keyboard/state-highlighted item watched via MutationObserver. */
  highlightSelector?: string;
  /** Selector for initially selected item to snap anchor onto on mount. */
  selectedSelector?: string;
  /** Attributes to observe for keyboard highlight changes. */
  observeAttributes?: string[];
  /** Observe child list mutations (e.g. search filtering). */
  observeChildList?: boolean;
  /** Resolve semantic tone (e.g. `"danger"`) for a hovered item. */
  resolveTone?: (item: HTMLElement) => string | null;
  /** Whether to track keyboard `focusin` on items (default: true). */
  trackFocus?: boolean;
}

export interface MenuHoverPillHandle {
  sync: (item: HTMLElement | null, options?: PositionMenuPillOptions) => void;
  snapTo: (item: HTMLElement | null, options?: Omit<PositionMenuPillOptions, "instant">) => void;
  hide: () => void;
  syncFromHighlight: (instant?: boolean) => void;
  disconnect: () => void;
}

const DEFAULT_DISABLED_SELECTOR = "[data-disabled], :disabled, .is-disabled";

function isItemDisabled(item: HTMLElement, disabledSelector: string): boolean {
  if (
    item.hasAttribute("data-disabled") ||
    item.hasAttribute("disabled") ||
    item.getAttribute("aria-disabled") === "true" ||
    item.classList.contains("is-disabled")
  ) {
    return true;
  }
  if (disabledSelector && typeof item.matches === "function") {
    try {
      return item.matches(disabledSelector);
    } catch {
      return false;
    }
  }
  return false;
}

export function resolveItemTone(item: HTMLElement): string | null {
  const explicit = item.getAttribute("data-tone");
  if (explicit) return explicit;
  if (item.classList.contains("is-danger")) return "danger";
  return null;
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

export function ensureMenuHoverPill(container: HTMLElement): HTMLElement {
  let pill = container.querySelector<HTMLElement>(":scope > .ks-menu-hover-pill");
  if (!pill) {
    pill = container.querySelector<HTMLElement>(':scope > [data-slot="menu-hover-pill"]');
  }
  if (!pill) {
    pill = document.createElement("div");
    pill.className = "ks-menu-hover-pill";
    pill.setAttribute("data-slot", "menu-hover-pill");
    pill.setAttribute("aria-hidden", "true");
    container.prepend(pill);
  } else if (!pill.getAttribute("data-slot")) {
    pill.setAttribute("data-slot", "menu-hover-pill");
  }
  return pill;
}

export function measureMenuItemGeometry(
  item: HTMLElement,
  container: HTMLElement,
  options?: { scrollViewport?: HTMLElement | null; syncHorizontal?: boolean },
): MenuHoverPillGeometry {
  const scrollViewport =
    options?.scrollViewport &&
    options.scrollViewport !== container &&
    options.scrollViewport.contains(item)
      ? options.scrollViewport
      : null;

  const rawHeight = item.offsetHeight;
  const syncHorizontal = Boolean(options?.syncHorizontal);

  if (scrollViewport) {
    const vpRel = measureOffsetRelative(scrollViewport, container);
    const itemRel = measureOffsetRelative(item, scrollViewport);
    const left = syncHorizontal && item.offsetWidth > 0 ? vpRel.left + itemRel.left : null;
    const width = syncHorizontal && item.offsetWidth > 0 ? item.offsetWidth : null;
    const viewportTop = vpRel.top;
    const viewportH = scrollViewport.clientHeight;
    const rawTop = viewportTop + itemRel.top - scrollViewport.scrollTop;

    if (viewportH > 0 && rawHeight > 0) {
      const viewportBottom = viewportTop + viewportH;
      const rawBottom = rawTop + rawHeight;
      if (rawBottom <= viewportTop || rawTop >= viewportBottom) {
        return { top: rawTop, height: 0, left, width, visible: false };
      }
      const clampedTop = Math.max(viewportTop, rawTop);
      const clampedBottom = Math.min(viewportBottom, rawBottom);
      return {
        top: clampedTop,
        height: Math.max(0, clampedBottom - clampedTop),
        left,
        width,
        visible: clampedBottom > clampedTop,
      };
    }
    return { top: rawTop, height: rawHeight, left, width, visible: true };
  }

  const rel = measureOffsetRelative(item, container);
  const left = syncHorizontal && item.offsetWidth > 0 ? rel.left : null;
  const width = syncHorizontal && item.offsetWidth > 0 ? item.offsetWidth : null;
  return {
    top: rel.top,
    height: rawHeight,
    left,
    width,
    visible: true,
  };
}

function applyPillTone(pill: HTMLElement, tone: string | null | undefined): void {
  if (tone) {
    pill.dataset.tone = tone;
  } else if (pill.dataset.tone !== undefined) {
    delete pill.dataset.tone;
  }
}

export function positionSlidingMenuPill(
  pill: HTMLElement,
  item: HTMLElement | null,
  container: HTMLElement,
  options?: PositionMenuPillOptions,
): void {
  const wantVisible = options?.isVisible ?? options?.visible ?? Boolean(item);
  if (!item) {
    pill.style.opacity = "0";
    pill.dataset.pillVisible = "false";
    return;
  }

  const geom = measureMenuItemGeometry(item, container, {
    scrollViewport: options?.scrollViewport,
    syncHorizontal: options?.syncHorizontal,
  });

  if (!geom.visible) {
    pill.style.opacity = "0";
    pill.dataset.pillVisible = "false";
    return;
  }

  const wasVisible = pill.dataset.pillVisible === "true";
  const snapOnReveal = options?.snapOnReveal !== false;
  const needsSnap =
    Boolean(options?.instant) ||
    pill.dataset.pillPositioned !== "true" ||
    (wantVisible && !wasVisible && snapOnReveal);

  const tone = options?.tone !== undefined ? options.tone : resolveItemTone(item);

  const applyGeometry = () => {
    pill.style.height = `${geom.height}px`;
    pill.style.transform = `translate3d(0, ${geom.top}px, 0)`;
    if (options?.syncHorizontal) {
      if (geom.left !== null && geom.width !== null) {
        pill.style.left = `${geom.left}px`;
        pill.style.right = "auto";
        pill.style.width = `${geom.width}px`;
      } else {
        pill.style.left = "";
        pill.style.right = "";
        pill.style.width = "";
      }
    }
    applyPillTone(pill, tone);
  };

  if (needsSnap) {
    pill.style.transition = "none";
    applyGeometry();
    pill.dataset.pillPositioned = "true";
    if (!wantVisible) {
      pill.style.opacity = "0";
      pill.dataset.pillVisible = "false";
    }
    void pill.offsetHeight;
    pill.style.transition = "";
  } else {
    applyGeometry();
  }

  pill.style.opacity = wantVisible ? "1" : "0";
  pill.dataset.pillVisible = wantVisible ? "true" : "false";
}

/** Snaps the menu's hover pill onto `itemEl` without sliding (hidden until hovered). */
export function snapMenuHoverPillToItem(
  menuEl: HTMLElement,
  itemEl: HTMLElement | null,
  options?: Omit<PositionMenuPillOptions, "instant">,
): void {
  const pill = ensureMenuHoverPill(menuEl);
  positionSlidingMenuPill(pill, itemEl, menuEl, {
    ...options,
    visible: options?.visible ?? false,
    instant: true,
  });
}

/** Glides the menu's hover pill onto `item`, or hides it for `null`. */
export function glideMenuHoverPillToItem(
  menuEl: HTMLElement,
  item: HTMLElement | null,
  options?: PositionMenuPillOptions,
): void {
  const pill = ensureMenuHoverPill(menuEl);
  positionSlidingMenuPill(pill, item, menuEl, {
    ...options,
    visible: options?.visible ?? Boolean(item),
  });
}

/**
 * Attaches a unified Editorial Obsidian gliding hover pill to a relative-positioned menu/list.
 * Supports both legacy 3-argument `(listEl, pillEl, itemSelector)` calls and rich options.
 */
export function attachSlidingMenuHoverPill(
  listEl: HTMLElement,
  pillEl: HTMLElement,
  itemSelector: string,
): () => void;
export function attachSlidingMenuHoverPill(
  listEl: HTMLElement,
  options: AttachMenuHoverPillOptions,
): MenuHoverPillHandle;
export function attachSlidingMenuHoverPill(
  listEl: HTMLElement,
  pillOrOptions: HTMLElement | AttachMenuHoverPillOptions,
  legacyItemSelector?: string,
): (() => void) | MenuHoverPillHandle {
  const isLegacyCall = typeof legacyItemSelector === "string";
  const opts: AttachMenuHoverPillOptions = isLegacyCall
    ? {
        pill: pillOrOptions as HTMLElement,
        itemSelector: legacyItemSelector,
        highlightSelector: `${legacyItemSelector}[data-highlighted]:not([data-disabled])`,
        selectedSelector: `${legacyItemSelector}[data-selected]:not([data-disabled]), ${legacyItemSelector}[aria-selected="true"]:not([data-disabled])`,
        observeAttributes: ["data-highlighted"],
        trackFocus: false,
      }
    : (pillOrOptions as AttachMenuHoverPillOptions);

  const pillEl = opts.pill ?? ensureMenuHoverPill(listEl);
  if (!pillEl.getAttribute("data-slot")) {
    pillEl.setAttribute("data-slot", "menu-hover-pill");
  }
  listEl.setAttribute("data-has-hover-pill", "true");

  const disabledSelector = opts.disabledSelector ?? DEFAULT_DISABLED_SELECTOR;
  const resolveTone = opts.resolveTone ?? resolveItemTone;
  const trackFocus = opts.trackFocus ?? true;

  const resolveScrollViewport = (): HTMLElement | null => {
    if (!opts.scrollViewport) return null;
    if (typeof opts.scrollViewport === "string") {
      return listEl.querySelector<HTMLElement>(opts.scrollViewport);
    }
    return opts.scrollViewport;
  };

  let activeItem: HTMLElement | null = null;
  let boundScrollEl: HTMLElement | null = null;

  const buildPosOpts = (extra?: PositionMenuPillOptions): PositionMenuPillOptions => ({
    scrollViewport: resolveScrollViewport(),
    syncHorizontal: opts.syncHorizontal,
    ...extra,
  });

  const syncToItem = (item: HTMLElement | null, extra?: PositionMenuPillOptions) => {
    if (item && (!listEl.contains(item) || isItemDisabled(item, disabledSelector))) {
      activeItem = null;
      positionSlidingMenuPill(pillEl, null, listEl, buildPosOpts(extra));
      return;
    }
    activeItem = item;
    positionSlidingMenuPill(
      pillEl,
      item,
      listEl,
      buildPosOpts({
        tone: item ? resolveTone(item) : null,
        ...extra,
      }),
    );
  };

  const findHighlighted = (): HTMLElement | null => {
    if (!opts.highlightSelector) return null;
    const hit = listEl.querySelector<HTMLElement>(opts.highlightSelector);
    if (!hit || isItemDisabled(hit, disabledSelector)) return null;
    return hit;
  };

  const findSelected = (): HTMLElement | null => {
    const sel =
      opts.selectedSelector ??
      `${opts.itemSelector}.active, ${opts.itemSelector}.selected, ${opts.itemSelector}[data-selected], ${opts.itemSelector}[aria-selected="true"]`;
    const hit = listEl.querySelector<HTMLElement>(sel);
    if (!hit || isItemDisabled(hit, disabledSelector)) return null;
    return hit;
  };

  const syncFromHighlight = (instant = false) => {
    const highlighted = findHighlighted();
    if (highlighted) {
      syncToItem(highlighted, { visible: true, instant });
    } else {
      activeItem = null;
      positionSlidingMenuPill(pillEl, null, listEl, buildPosOpts());
    }
  };

  const onScrollViewportScroll = () => {
    if (activeItem && listEl.contains(activeItem) && pillEl.dataset.pillVisible === "true") {
      syncToItem(activeItem, { instant: true, visible: true });
    }
  };

  const bindScrollListener = () => {
    const nextScrollEl = resolveScrollViewport();
    if (nextScrollEl === boundScrollEl) return;
    if (boundScrollEl) {
      boundScrollEl.removeEventListener("scroll", onScrollViewportScroll);
    }
    boundScrollEl = nextScrollEl;
    if (boundScrollEl) {
      boundScrollEl.addEventListener("scroll", onScrollViewportScroll, { passive: true });
    }
  };

  bindScrollListener();

  // Snap initial position silently so first hover/highlight never glides in from y=0.
  const initialHighlighted = findHighlighted();
  const initialAnchor = initialHighlighted ?? findSelected();
  if (initialAnchor) {
    syncToItem(initialAnchor, {
      visible: Boolean(initialHighlighted),
      instant: true,
    });
  } else {
    pillEl.style.opacity = "0";
    pillEl.dataset.pillVisible = "false";
  }

  let observer: MutationObserver | null = null;
  const shouldObserve =
    typeof MutationObserver !== "undefined" &&
    (Boolean(opts.highlightSelector) || Boolean(opts.observeChildList));

  if (shouldObserve) {
    observer = new MutationObserver(() => {
      bindScrollListener();
      if (opts.highlightSelector) {
        syncFromHighlight(false);
      } else if (activeItem && !listEl.contains(activeItem)) {
        syncToItem(null);
      }
    });
    const obsInit: MutationObserverInit = { subtree: true };
    if (opts.highlightSelector) {
      obsInit.attributes = true;
      obsInit.attributeFilter = opts.observeAttributes ?? ["data-highlighted", "aria-selected", "class"];
    }
    if (opts.observeChildList) {
      obsInit.childList = true;
    }
    observer.observe(listEl, obsInit);
  }

  const onPointerOver = (ev: Event) => {
    bindScrollListener();
    const rawTarget = ev.target as HTMLElement | null;
    const target = rawTarget?.closest<HTMLElement>(opts.itemSelector) ?? null;
    if (target && listEl.contains(target)) {
      if (isItemDisabled(target, disabledSelector)) {
        syncToItem(null);
        return;
      }
      syncToItem(target, { visible: true });
      return;
    }
    if (opts.hideOnSelector && rawTarget?.closest(opts.hideOnSelector)) {
      syncToItem(null);
    }
  };

  const onPointerLeave = () => {
    const highlighted = findHighlighted();
    if (highlighted && !isLegacyCall) {
      syncToItem(highlighted, { visible: true });
      return;
    }
    syncToItem(null);
  };

  const onFocusIn = (ev: FocusEvent) => {
    if (!trackFocus) return;
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(opts.itemSelector) ?? null;
    if (target && listEl.contains(target) && !isItemDisabled(target, disabledSelector)) {
      syncToItem(target, { visible: true });
    }
  };

  const onFocusOut = (ev: FocusEvent) => {
    if (!trackFocus) return;
    const next = ev.relatedTarget as Node | null;
    if (next && listEl.contains(next)) return;
    if (typeof listEl.matches === "function" && listEl.matches(":hover")) return;
    const highlighted = findHighlighted();
    if (highlighted) {
      syncToItem(highlighted, { visible: true });
    } else {
      syncToItem(null);
    }
  };

  listEl.addEventListener("pointerover", onPointerOver);
  listEl.addEventListener("mouseover", onPointerOver);
  listEl.addEventListener("pointerleave", onPointerLeave);
  listEl.addEventListener("mouseleave", onPointerLeave);
  if (trackFocus) {
    listEl.addEventListener("focusin", onFocusIn);
    listEl.addEventListener("focusout", onFocusOut);
  }

  const disconnect = () => {
    observer?.disconnect();
    if (boundScrollEl) {
      boundScrollEl.removeEventListener("scroll", onScrollViewportScroll);
      boundScrollEl = null;
    }
    listEl.removeEventListener("pointerover", onPointerOver);
    listEl.removeEventListener("mouseover", onPointerOver);
    listEl.removeEventListener("pointerleave", onPointerLeave);
    listEl.removeEventListener("mouseleave", onPointerLeave);
    if (trackFocus) {
      listEl.removeEventListener("focusin", onFocusIn);
      listEl.removeEventListener("focusout", onFocusOut);
    }
  };

  if (isLegacyCall) {
    return disconnect;
  }

  return {
    sync: syncToItem,
    snapTo: (item, extra) => syncToItem(item, { visible: false, ...extra, instant: true }),
    hide: () => syncToItem(null),
    syncFromHighlight,
    disconnect,
  };
}
