// React binding for `hudStore`: components read slices through selectors and re-render only when the
// selected value changes (pass `useShallow` from `zustand/shallow` for derived objects or arrays).
import { useStore } from "zustand";
import { type HudState, hudStore } from "../core/hudStore.ts";

export function useHudStore<T>(selector: (state: HudState) => T): T {
  return useStore(hudStore, selector);
}
