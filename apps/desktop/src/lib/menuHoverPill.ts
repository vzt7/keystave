// Sliding hover-pill controller shared by Base UI Select & DropdownMenu lists.
// Mirrors `.ks-menu-hover-pill` (`DESIGN.md` — Editorial Obsidian menu hover motion)
// while tracking both pointer hover and keyboard `data-highlighted` navigation.

function measureItemOffsetTop(item: HTMLElement, container: HTMLElement): number {
  let top = 0;
  let current: HTMLElement | null = item;
  while (current && current !== container) {
    top += current.offsetTop;
    const parent = current.offsetParent as HTMLElement | null;
    if (!parent || !container.contains(parent)) break;
    current = parent;
  }
  return top;
}

export function positionSlidingMenuPill(
  pill: HTMLElement,
  item: HTMLElement | null,
  container: HTMLElement,
  options?: { visible?: boolean; instant?: boolean },
): void {
  const visible = options?.visible ?? Boolean(item);
  if (!item) {
    pill.style.opacity = "0";
    return;
  }

  const top = measureItemOffsetTop(item, container);
  const height = item.offsetHeight;
  const needsSnap = options?.instant || pill.dataset.pillPositioned !== "true";

  if (needsSnap) {
    pill.style.transition = "none";
    pill.style.height = `${height}px`;
    pill.style.transform = `translate3d(0, ${top}px, 0)`;
    pill.dataset.pillPositioned = "true";
    if (!visible) {
      pill.style.opacity = "0";
    }
    void pill.offsetHeight;
    pill.style.transition = "";
  } else {
    pill.style.height = `${height}px`;
    pill.style.transform = `translate3d(0, ${top}px, 0)`;
  }

  pill.style.opacity = visible ? "1" : "0";
}

/**
 * Attaches a gliding Editorial Obsidian hover pill to a relative-positioned menu/select list.
 * Syncs smoothly across mouse hover, pointer leave, and Base UI keyboard `data-highlighted` updates.
 */
export function attachSlidingMenuHoverPill(
  listEl: HTMLElement,
  pillEl: HTMLElement,
  itemSelector: string,
): () => void {
  const findHighlighted = () =>
    listEl.querySelector<HTMLElement>(`${itemSelector}[data-highlighted]:not([data-disabled])`);

  const findSelected = () =>
    listEl.querySelector<HTMLElement>(
      `${itemSelector}[data-selected]:not([data-disabled]), ${itemSelector}[aria-selected="true"]:not([data-disabled])`,
    );

  // Snap to the currently selected or highlighted item without sliding in from y=0.
  const initialHighlighted = findHighlighted();
  const initialAnchor = initialHighlighted ?? findSelected();
  if (initialAnchor) {
    positionSlidingMenuPill(pillEl, initialAnchor, listEl, {
      visible: Boolean(initialHighlighted),
      instant: true,
    });
  } else {
    pillEl.style.opacity = "0";
  }

  const syncFromHighlight = () => {
    const highlighted = findHighlighted();
    if (highlighted) {
      positionSlidingMenuPill(pillEl, highlighted, listEl, { visible: true });
    } else {
      pillEl.style.opacity = "0";
    }
  };

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      syncFromHighlight();
    });
    observer.observe(listEl, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-highlighted"],
    });
  }

  const onPointerOver = (ev: Event) => {
    const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(itemSelector);
    if (!target || !listEl.contains(target) || target.hasAttribute("data-disabled")) return;
    positionSlidingMenuPill(pillEl, target, listEl, { visible: true });
  };

  const onPointerLeave = () => {
    pillEl.style.opacity = "0";
  };

  listEl.addEventListener("pointerover", onPointerOver);
  listEl.addEventListener("mouseover", onPointerOver);
  listEl.addEventListener("pointerleave", onPointerLeave);
  listEl.addEventListener("mouseleave", onPointerLeave);

  return () => {
    observer?.disconnect();
    listEl.removeEventListener("pointerover", onPointerOver);
    listEl.removeEventListener("mouseover", onPointerOver);
    listEl.removeEventListener("pointerleave", onPointerLeave);
    listEl.removeEventListener("mouseleave", onPointerLeave);
  };
}
