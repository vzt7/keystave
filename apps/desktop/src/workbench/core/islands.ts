// React-owned DOM (docs/standards/frontend-and-canvas.md §4 rule 1): a container marked
// `data-react-island`, the root and the popup portal. Legacy code never reads or writes inside them.
export const REACT_OWNED_SELECTOR = "[data-react-island], #ks-react-root, #ks-react-portal";
export const REACT_PORTAL_SELECTOR = "#ks-react-portal";

/** Whether `el` sits inside React-owned DOM, so document-wide legacy walkers must skip it. */
export function isReactOwned(el: Element): boolean {
  return el.closest(REACT_OWNED_SELECTOR) !== null;
}

/**
 * Whether `el` sits inside the floating React popup/toast/dialog portal (`#ks-react-portal`).
 * Use this—not `isReactOwned`—in outside-click handlers for docked panels so clicks inside
 * docked `[data-react-island]` panels are not treated as floating portal clicks.
 */
export function isInReactPortal(el: Element): boolean {
  return el.closest(REACT_PORTAL_SELECTOR) !== null;
}
