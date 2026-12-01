// Leaf store for Bottom Dock React islands (`WhatIfDockIsland`, `TimelineOverlaysIsland`).
// Pure `.ts` so legacy dock controllers and `node --test` can import it without touching `.tsx`.
import { createStore } from "zustand/vanilla";
import type { TimelineLodTier } from "./timelineModel.ts";

export interface TimelineHoverPopoverState {
  open: boolean;
  hoverIdx: number;
  leftPx: number | null;
  lodTier: TimelineLodTier;
  showDenseContext: boolean;
}

export interface TimelineMoreMenuState {
  open: boolean;
  leftPx: number | null;
}

export interface DockStoreState {
  whatIfRev: number;
  whatIfConfirmAnchorLeftPx: number | null;
  timelineRev: number;
  timelineHover: TimelineHoverPopoverState;
  timelineMoreMenu: TimelineMoreMenuState;
}

const initialHoverState: TimelineHoverPopoverState = {
  open: false,
  hoverIdx: -1,
  leftPx: null,
  lodTier: "full",
  showDenseContext: false,
};

const initialMoreMenuState: TimelineMoreMenuState = {
  open: false,
  leftPx: null,
};

const initialState: DockStoreState = {
  whatIfRev: 0,
  whatIfConfirmAnchorLeftPx: null,
  timelineRev: 0,
  timelineHover: { ...initialHoverState },
  timelineMoreMenu: { ...initialMoreMenuState },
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

export function setTimelineHoverPopoverState(next: TimelineHoverPopoverState): void {
  const cur = dockStore.getState().timelineHover;
  if (
    cur.open === next.open &&
    cur.hoverIdx === next.hoverIdx &&
    cur.leftPx === next.leftPx &&
    cur.lodTier === next.lodTier &&
    cur.showDenseContext === next.showDenseContext
  ) {
    return;
  }
  dockStore.setState({ timelineHover: next });
}

export function closeTimelineHoverPopoverState(): void {
  const cur = dockStore.getState().timelineHover;
  if (!cur.open && cur.hoverIdx === -1) return;
  dockStore.setState({ timelineHover: { ...initialHoverState } });
}

export function setTimelineMoreMenuState(next: TimelineMoreMenuState): void {
  const cur = dockStore.getState().timelineMoreMenu;
  if (cur.open === next.open && cur.leftPx === next.leftPx) {
    return;
  }
  dockStore.setState({ timelineMoreMenu: next });
}

export function resetDockStoreForTest(): void {
  dockStore.setState({
    whatIfRev: 0,
    whatIfConfirmAnchorLeftPx: null,
    timelineRev: 0,
    timelineHover: { ...initialHoverState },
    timelineMoreMenu: { ...initialMoreMenuState },
  });
}
