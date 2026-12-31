// Leaf store for Right Document Drawer React islands (`DocMutationDiffIsland`, `DocHeaderPropertiesIsland`).
// Pure `.ts` so legacy drawer/editor modules and `node --test` can import it without touching `.tsx`.
import { createStore } from "zustand/vanilla";
import type { MarkdownDiffLine } from "../../diffAndWhatIf.ts";
import type { ProjectScope } from "../core/projectScope.ts";

export interface DocMutationDiffView {
  scope: ProjectScope;
  mutationId: string;
  channel: string;
  rawSummary: string;
  filePath: string;
  createdAt: string;
  addedCount: number;
  removedCount: number;
  lines: MarkdownDiffLine[];
}

export interface DocPropertiesView {
  title: string;
  entries: Array<[string, string | string[]]>;
}

export interface SourceExtractChoice {
  sourcePath: string;
  origin: "current" | "pinned" | "path";
  rawExcerpt?: string;
  lineRange?: string;
  extractionState: SourceExtractPopoverView["extractionState"];
}

export interface SourceExtractPopoverView {
  choices?: readonly SourceExtractChoice[];
  isOpen: boolean;
  mode: "single" | "batch";
  sourcePath: string | null;
  batchPaths: string[];
  rawExcerpt: string | null;
  lineRange: string | null;
  extractionState: "unextracted" | "updated_pending" | "extracted" | null;
  leftPx: number;
  topPx: number;
}

export interface DrawerStoreState {
  canvasReview: ProjectScope | null;
  mutationDiff: DocMutationDiffView | null;
  docHeaderRev: number;
  docProperties: DocPropertiesView;
  sourceExtractPopover: SourceExtractPopoverView;
}

const initialExtractPopover: SourceExtractPopoverView = {
  isOpen: false,
  mode: "single",
  sourcePath: null,
  batchPaths: [],
  rawExcerpt: null,
  lineRange: null,
  extractionState: null,
  leftPx: 12,
  topPx: 44,
};

const initialState: DrawerStoreState = {
  canvasReview: null,
  mutationDiff: null,
  docHeaderRev: 0,
  docProperties: { title: "Keystave", entries: [] },
  sourceExtractPopover: { ...initialExtractPopover },
};

export const drawerStore = createStore<DrawerStoreState>(() => ({ ...initialState }));

export function closeCanvasReview(): void {
  if (drawerStore.getState().canvasReview) drawerStore.setState({ canvasReview: null });
}

export function setDocMutationDiffView(view: DocMutationDiffView | null): void {
  drawerStore.setState({ mutationDiff: view });
}

export function setDocPropertiesView(view: DocPropertiesView): void {
  drawerStore.setState((s) => ({ docProperties: view, docHeaderRev: s.docHeaderRev + 1 }));
}

export function bumpDocHeaderRev(): void {
  drawerStore.setState((s) => ({ docHeaderRev: s.docHeaderRev + 1 }));
}

export function setSourceExtractPopoverView(view: SourceExtractPopoverView): void {
  drawerStore.setState({ sourceExtractPopover: view });
}

export function resetDrawerStoreForTest(): void {
  drawerStore.setState({
    canvasReview: null,
    mutationDiff: null,
    docHeaderRev: 0,
    docProperties: { title: "Keystave", entries: [] },
    sourceExtractPopover: { ...initialExtractPopover },
  });
}
