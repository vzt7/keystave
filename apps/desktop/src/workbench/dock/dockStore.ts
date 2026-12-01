// Leaf store for Bottom Dock React islands (`WhatIfDockIsland`, `TimelineDockIsland`).
// Pure `.ts` so legacy dock controllers and `node --test` can import it without touching `.tsx`.
import { createStore } from "zustand/vanilla";

export interface DockStoreState {
  whatIfRev: number;
  whatIfConfirmAnchorLeftPx: number | null;
  timelineRev: number;
}

const initialState: DockStoreState = {
  whatIfRev: 0,
  whatIfConfirmAnchorLeftPx: null,
  timelineRev: 0,
};

export const dockStore = createStore<DockStoreState>(() => ({ ...initialState }));

export function bumpWhatIfDockRev(): void {
  dockStore.setState((s) => ({ whatIfRev: s.whatIfRev + 1 }));
}

export function setWhatIfConfirmAnchorLeftPx(leftPx: number | null): void {
  dockStore.setState({ whatIfConfirmAnchorLeftPx: leftPx });
}

export function bumpTimelineDockRev(): void {
  dockStore.setState((s) => ({ timelineRev: s.timelineRev + 1 }));
}

export function resetDockStoreForTest(): void {
  dockStore.setState({ ...initialState });
}
