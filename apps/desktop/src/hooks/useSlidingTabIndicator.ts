// React hook wrapping `#lib/slidingIndicator` for declarative horizontal, vertical, and wrapping tablists.
import { type DependencyList, type RefObject, useLayoutEffect, useRef } from "react";
import {
  attachSlidingTabIndicator,
  resetSlidingTabIndicator,
  type SlidingTabIndicatorHandle,
  type SlidingTabIndicatorOptions,
} from "#lib/slidingIndicator";

export interface UseSlidingTabIndicatorOptions extends SlidingTabIndicatorOptions {
  /** Attach & keep synced only while shown/open (default: true). Resets positioned flag when false. */
  isVisible?: boolean;
  /** Optional explicit slider ref (defaults to `:scope > [data-slot="tab-slider"]`). */
  sliderRef?: RefObject<HTMLElement | null>;
}

export function useSlidingTabIndicator(
  containerRef: RefObject<HTMLElement | null>,
  options: UseSlidingTabIndicatorOptions = {},
  deps: DependencyList = [],
): RefObject<SlidingTabIndicatorHandle | null> {
  const handleRef = useRef<SlidingTabIndicatorHandle | null>(null);
  const prevVisibleRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const shown = options.isVisible ?? true;
  const axis = options.axis;
  const activeSelector = options.activeSelector;

  useLayoutEffect(() => {
    const container = containerRef.current;
    const slider = optionsRef.current.sliderRef?.current ?? optionsRef.current.slider ?? null;
    if (!shown || !container) {
      prevVisibleRef.current = false;
      handleRef.current?.disconnect();
      handleRef.current = null;
      resetSlidingTabIndicator(container, slider);
      return;
    }

    const handle = attachSlidingTabIndicator(container, {
      ...optionsRef.current,
      slider,
    });
    handleRef.current = handle;
    prevVisibleRef.current = true;
    return () => {
      handle.disconnect();
      if (handleRef.current === handle) {
        handleRef.current = null;
      }
    };
  }, [containerRef, shown, axis, activeSelector]);

  useLayoutEffect(() => {
    if (!shown) return;
    handleRef.current?.sync({
      instant: !prevVisibleRef.current,
      scrollIntoView: optionsRef.current.scrollActiveIntoView,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, ...deps]);

  return handleRef;
}
