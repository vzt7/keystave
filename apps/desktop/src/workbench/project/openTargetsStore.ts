// Pure `.ts` leaf store driving `<OpenTargetMenuIsland />` (`#ks-open-target-portal`).
import { createStore } from "zustand/vanilla";

export interface OpenTargetMenuStoreState {
  open: boolean;
  left: number;
  top: number;
  revision: number;
  openMenu(left: number, top: number): void;
  closeMenu(): void;
  bump(): void;
}

export const openTargetMenuStore = createStore<OpenTargetMenuStoreState>()((set) => ({
  open: false,
  left: 8,
  top: 44,
  revision: 0,
  openMenu: (left, top) => set((prev) => ({ open: true, left, top, revision: prev.revision + 1 })),
  closeMenu: () => set((prev) => (prev.open ? { open: false } : prev)),
  bump: () => set((prev) => ({ revision: prev.revision + 1 })),
}));
