// React-owned DOM (docs/engineering/hud-react-migration.md §4.1): a container marked
// `data-react-island`, the root and the popup portal. Legacy code never reads or writes inside them.
export const REACT_OWNED_SELECTOR = "[data-react-island], #ks-react-root, #ks-react-portal";

/** Whether `el` sits inside React-owned DOM, so document-wide legacy walkers must skip it. */
export function isReactOwned(el: Element): boolean {
  return el.closest(REACT_OWNED_SELECTOR) !== null;
}
