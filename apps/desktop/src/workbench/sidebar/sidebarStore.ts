// Leaf vanilla store for Left Sidebar React Islands (mutations active-diff state, optimistic
// entity highlight, and docs tree revision signals). Keeps `.ts` modules acyclic and decoupled
// from `.tsx` components.
import { createStore } from "zustand/vanilla";

export interface SidebarUiState {
  activeDiffMutationId: string | null;
  optimisticHighlightedEntity: string | null | undefined;
  docsRev: number;
}

function initialSidebarUiState(): SidebarUiState {
  return {
    activeDiffMutationId: null,
    optimisticHighlightedEntity: undefined,
    docsRev: 0,
  };
}

export const sidebarStore = createStore<SidebarUiState>(() => initialSidebarUiState());

export function setActiveDiffMutationId(mutationId: string | null): void {
  if (sidebarStore.getState().activeDiffMutationId === mutationId) return;
  sidebarStore.setState({ activeDiffMutationId: mutationId });
}

export function setOptimisticHighlightedEntity(entity: string | null | undefined): void {
  sidebarStore.setState({ optimisticHighlightedEntity: entity });
}

export function bumpSidebarDocsRev(): void {
  sidebarStore.setState((prev) => ({ docsRev: prev.docsRev + 1 }));
}

export function resetSidebarStoreForTest(): void {
  sidebarStore.setState(initialSidebarUiState());
}
