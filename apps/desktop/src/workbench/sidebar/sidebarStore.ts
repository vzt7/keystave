// Leaf vanilla store for Left Sidebar React Islands (mutations active-diff state, optimistic
// entity highlight, docs explorer revision signals, and tree context menu). Keeps `.ts` modules
// acyclic and decoupled from `.tsx` components.
import { createStore } from "zustand/vanilla";
import type { Icons } from "../../icons.ts";

export type SidebarIconName = keyof typeof Icons;

export interface TreeContextMenuActionItem {
  kind?: "item";
  iconName: SidebarIconName;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void | Promise<void>;
}

export interface TreeContextMenuDivider {
  kind: "divider";
}

export type TreeContextMenuEntry = TreeContextMenuActionItem | TreeContextMenuDivider;

export type TreeContextMenuTarget =
  | { kind: "tier"; tier: "cases" | "principles" | "sources" }
  | { kind: "subdir"; subDir: string }
  | { kind: "doc"; relPath: string }
  | { kind: "blank" };

export interface TreeContextMenuState {
  open: boolean;
  clientX: number;
  clientY: number;
  entries: TreeContextMenuEntry[];
  target: TreeContextMenuTarget | null;
}

export interface SidebarUiState {
  activeDiffMutationId: string | null;
  optimisticHighlightedEntity: string | null | undefined;
  optimisticActiveFilePath: string | null | undefined;
  docsRev: number;
  contextMenu: TreeContextMenuState;
}

const CLOSED_CONTEXT_MENU: TreeContextMenuState = {
  open: false,
  clientX: 0,
  clientY: 0,
  entries: [],
  target: null,
};

function initialSidebarUiState(): SidebarUiState {
  return {
    activeDiffMutationId: null,
    optimisticHighlightedEntity: undefined,
    optimisticActiveFilePath: undefined,
    docsRev: 0,
    contextMenu: CLOSED_CONTEXT_MENU,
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

export function setOptimisticActiveFilePath(relPath: string | null | undefined): void {
  sidebarStore.setState({ optimisticActiveFilePath: relPath });
}

export function bumpSidebarDocsRev(): void {
  sidebarStore.setState((prev) => ({ docsRev: prev.docsRev + 1 }));
}

export function openTreeContextMenuState(
  clientX: number,
  clientY: number,
  entries: TreeContextMenuEntry[],
  target: TreeContextMenuTarget | null = null,
): void {
  if (entries.length === 0) return;
  sidebarStore.setState({
    contextMenu: {
      open: true,
      clientX,
      clientY,
      entries,
      target,
    },
  });
}

export function closeTreeContextMenuState(): void {
  if (!sidebarStore.getState().contextMenu.open) return;
  sidebarStore.setState({ contextMenu: CLOSED_CONTEXT_MENU });
}

export function resetSidebarStoreForTest(): void {
  sidebarStore.setState(initialSidebarUiState());
}
