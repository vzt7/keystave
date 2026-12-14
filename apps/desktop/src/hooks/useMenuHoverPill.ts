// React hook wrapping `#lib/menuHoverPill` for declarative floating menus, selects, and popovers.
import { type DependencyList, type RefObject, useLayoutEffect, useRef } from "react";
import {
  type AttachMenuHoverPillOptions,
  attachSlidingMenuHoverPill,
  type MenuHoverPillHandle,
} from "#lib/menuHoverPill";

export interface UseMenuHoverPillOptions extends AttachMenuHoverPillOptions {
  /** Only attach listeners when the menu is mounted/open (default: true). */
  enabled?: boolean;
}

export function useMenuHoverPill(
  containerRef: RefObject<HTMLElement | null>,
  options: UseMenuHoverPillOptions,
  deps: DependencyList = [],
): RefObject<MenuHoverPillHandle | null> {
  const handleRef = useRef<MenuHoverPillHandle | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const enabled = options.enabled ?? true;
  const itemSelector = options.itemSelector;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!enabled || !el) {
      handleRef.current?.disconnect();
      handleRef.current = null;
      return;
    }

    const handle = attachSlidingMenuHoverPill(el, optionsRef.current);
    handleRef.current = handle;
    return () => {
      handle.disconnect();
      if (handleRef.current === handle) {
        handleRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, enabled, itemSelector, ...deps]);

  return handleRef;
}
