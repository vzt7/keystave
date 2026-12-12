// Instant Cool Editorial Obsidian floating tooltip (`#ks-hud-tooltip`) for chips, inline refs, and truncated HUD badges.

export const HUD_TOOLTIP_ID = "ks-hud-tooltip";

export type HudTooltipMode = "always" | "overflow";

export interface HudTooltipPositionInput {
  anchorRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
  tipWidth: number;
  tipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
}

export function computeHudTooltipPosition(opts: HudTooltipPositionInput): {
  left: number;
  top: number;
  placement: "above" | "below";
} {
  const gap = opts.gap ?? 7;
  const margin = opts.margin ?? 10;
  const { anchorRect, tipWidth, tipHeight, viewportWidth, viewportHeight } = opts;

  let placement: "above" | "below" = "above";
  let top = anchorRect.top - gap - tipHeight;
  if (top < margin) {
    placement = "below";
    top = Math.min(viewportHeight - margin - tipHeight, anchorRect.bottom + gap);
    top = Math.max(margin, top);
  }

  const rawLeft = anchorRect.left + anchorRect.width / 2 - tipWidth / 2;
  const maxLeft = Math.max(margin, viewportWidth - margin - tipWidth);
  const left = Math.max(margin, Math.min(maxLeft, rawLeft));

  return {
    left: Math.round(left),
    top: Math.round(top),
    placement,
  };
}

export function shouldShowHudTooltip(opts: {
  text: string;
  mode: HudTooltipMode;
  overflowing: boolean;
}): boolean {
  if (!opts.text.trim()) return false;
  return opts.mode === "always" ? true : opts.overflowing;
}

export function isTooltipElementOverflowing(el: HTMLElement): boolean {
  if (el.scrollWidth > el.clientWidth + 0.5) return true;
  for (const child of el.children) {
    if (
      child instanceof HTMLElement &&
      child.tagName === "SPAN" &&
      !child.matches('[data-slot="icon"], .ks-icon, .ks-entity-avatar, .smb-ext-dot') &&
      child.scrollWidth > child.clientWidth + 0.5
    ) {
      return true;
    }
  }
  return false;
}

let activeAnchor: HTMLElement | null = null;
const wiredRoots = new WeakSet<Document | HTMLElement>();

function restoreNativeTitle(el: HTMLElement): void {
  if (el.dataset.ksStashedTitle !== undefined) {
    el.setAttribute("title", el.dataset.ksStashedTitle);
    delete el.dataset.ksStashedTitle;
  }
}

function stashNativeTitle(el: HTMLElement): void {
  if (el.hasAttribute("title")) {
    el.dataset.ksStashedTitle = el.getAttribute("title") ?? "";
    el.removeAttribute("title");
  }
}

export function hideHudTooltip(doc: Document = document): void {
  if (activeAnchor) {
    restoreNativeTitle(activeAnchor);
    activeAnchor = null;
  }
  if (typeof doc === "undefined") return;
  const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
  if (tipEl) {
    tipEl.classList.remove("visible");
    tipEl.setAttribute("aria-hidden", "true");
  }
}

export function wireHudTooltips(root: Document | HTMLElement = document): () => void {
  if (typeof document === "undefined" || wiredRoots.has(root)) {
    return () => {};
  }
  wiredRoots.add(root);
  const doc = root instanceof Document ? root : root.ownerDocument ?? document;
  const win = doc.defaultView;

  const showForAnchor = (anchor: HTMLElement): void => {
    const text = (anchor.getAttribute("data-ks-tooltip") ?? "").trim();
    const mode: HudTooltipMode =
      anchor.getAttribute("data-ks-tooltip-mode") === "overflow" ? "overflow" : "always";
    const mono = anchor.getAttribute("data-ks-tooltip-mono") === "true";

    if (!shouldShowHudTooltip({ text, mode, overflowing: isTooltipElementOverflowing(anchor) })) {
      hideHudTooltip(doc);
      return;
    }

    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (!tipEl) return;

    if (activeAnchor && activeAnchor !== anchor) {
      restoreNativeTitle(activeAnchor);
    }
    activeAnchor = anchor;
    stashNativeTitle(anchor);

    if (tipEl.textContent !== text) {
      tipEl.textContent = text;
    }
    tipEl.setAttribute("data-mono", mono ? "true" : "false");
    tipEl.setAttribute("aria-hidden", "false");

    const rect = anchor.getBoundingClientRect();
    const tipWidth = tipEl.offsetWidth || Math.min(360, text.length * 8 + 20);
    const tipHeight = tipEl.offsetHeight || 28;
    const winW = win?.innerWidth || 1280;
    const winH = win?.innerHeight || 800;

    const pos = computeHudTooltipPosition({
      anchorRect: rect,
      tipWidth,
      tipHeight,
      viewportWidth: winW,
      viewportHeight: winH,
    });

    tipEl.style.left = `${pos.left}px`;
    tipEl.style.top = `${pos.top}px`;
    tipEl.setAttribute("data-placement", pos.placement);
    tipEl.classList.add("visible");
  };

  const onMouseOver = (ev: Event): void => {
    const mouseEv = ev as MouseEvent;
    const anchor =
      mouseEv.target instanceof Element
        ? mouseEv.target.closest<HTMLElement>("[data-ks-tooltip]")
        : null;
    if (!anchor) {
      if (activeAnchor) hideHudTooltip(doc);
      return;
    }
    const tipEl = doc.getElementById(HUD_TOOLTIP_ID);
    if (anchor !== activeAnchor || !tipEl?.classList.contains("visible")) {
      showForAnchor(anchor);
    }
  };

  const onMouseOut = (ev: Event): void => {
    if (!activeAnchor) return;
    const mouseEv = ev as MouseEvent;
    const related = mouseEv.relatedTarget;
    if (related instanceof Node && activeAnchor.contains(related)) {
      return;
    }
    const nextAnchor =
      related instanceof Element ? related.closest<HTMLElement>("[data-ks-tooltip]") : null;
    if (!nextAnchor) {
      hideHudTooltip(doc);
    }
  };

  const onFocusIn = (ev: Event): void => {
    const anchor =
      ev.target instanceof Element ? ev.target.closest<HTMLElement>("[data-ks-tooltip]") : null;
    if (anchor) {
      showForAnchor(anchor);
    }
  };

  const onFocusOut = (ev: Event): void => {
    if (!activeAnchor) return;
    const focusEv = ev as FocusEvent;
    if (focusEv.relatedTarget instanceof Node && activeAnchor.contains(focusEv.relatedTarget)) {
      return;
    }
    hideHudTooltip(doc);
  };

  const onScroll = (): void => {
    hideHudTooltip(doc);
  };

  const onMouseDown = (): void => {
    hideHudTooltip(doc);
  };

  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === "Escape") {
      hideHudTooltip(doc);
    }
  };

  const onWindowBlur = (): void => {
    hideHudTooltip(doc);
  };

  root.addEventListener("mouseover", onMouseOver);
  root.addEventListener("mouseout", onMouseOut);
  root.addEventListener("focusin", onFocusIn);
  root.addEventListener("focusout", onFocusOut);
  root.addEventListener("scroll", onScroll, { capture: true, passive: true });
  root.addEventListener("mousedown", onMouseDown);
  root.addEventListener("keydown", onKeyDown);
  win?.addEventListener("blur", onWindowBlur);

  return () => {
    root.removeEventListener("mouseover", onMouseOver);
    root.removeEventListener("mouseout", onMouseOut);
    root.removeEventListener("focusin", onFocusIn);
    root.removeEventListener("focusout", onFocusOut);
    root.removeEventListener("scroll", onScroll, true);
    root.removeEventListener("mousedown", onMouseDown);
    root.removeEventListener("keydown", onKeyDown);
    win?.removeEventListener("blur", onWindowBlur);
    wiredRoots.delete(root);
    hideHudTooltip(doc);
  };
}
