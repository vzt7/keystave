// Project overview drawer state store and layout-placement helper.
// Markup & interactions live in `workbench/ui/ProjectOverviewIsland.tsx`, portaled into `#project-overview-drawer`.
import { createStore } from "zustand/vanilla";
import {
  type ProjectOverviewOpenState,
  resolveOverviewCardHoverPlacement,
  stepProjectOverviewOpenState,
} from "../core/hudModels.ts";
import { wb } from "../core/state.ts";

export type OverviewCanvasScope = typeof wb.canvasScope;
export type OverviewTierFilter = "all" | "case" | "principle" | "source" | "attention";
export type OverviewKpiFilter = "all" | "active" | "stale" | "falsified" | "cross";

export interface ProjectOverviewStoreState {
  openState: ProjectOverviewOpenState;
  canvasScope: OverviewCanvasScope;
  activeCanvasViewId: string;
  tierFilter: OverviewTierFilter;
  kpiFilter: OverviewKpiFilter;
  searchQuery: string;
  revision: number;
  setOpenState(next: ProjectOverviewOpenState): void;
  setTierFilter(next: OverviewTierFilter): void;
  setKpiFilter(next: OverviewKpiFilter): void;
  toggleKpiFilter(target: Exclude<OverviewKpiFilter, "all">): void;
  setSearchQuery(query: string): void;
  resetFilters(): void;
  syncFromRuntime(
    canvasScope: OverviewCanvasScope,
    activeCanvasViewId: string,
    bumpRevision: boolean,
  ): void;
  reset(): void;
}

const INITIAL_OPEN_STATE: ProjectOverviewOpenState = {
  hoverOpen: false,
  pinnedByClick: false,
  isOpen: false,
};

export const projectOverviewStore = createStore<ProjectOverviewStoreState>()((set) => ({
  openState: INITIAL_OPEN_STATE,
  canvasScope: "project",
  activeCanvasViewId: "builtin",
  tierFilter: "all",
  kpiFilter: "all",
  searchQuery: "",
  revision: 0,

  setOpenState: (openState) => set({ openState }),

  setTierFilter: (tierFilter) => set({ tierFilter }),

  setKpiFilter: (kpiFilter) => set({ kpiFilter }),

  toggleKpiFilter: (target) =>
    set((prev) => ({
      kpiFilter: prev.kpiFilter === target ? "all" : target,
    })),

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  resetFilters: () =>
    set({
      tierFilter: "all",
      kpiFilter: "all",
      searchQuery: "",
    }),

  syncFromRuntime: (canvasScope, activeCanvasViewId, bumpRevision) =>
    set((prev) =>
      prev.canvasScope === canvasScope &&
      prev.activeCanvasViewId === activeCanvasViewId &&
      !bumpRevision
        ? prev
        : {
            canvasScope,
            activeCanvasViewId,
            revision: bumpRevision ? prev.revision + 1 : prev.revision,
          },
    ),

  reset: () =>
    set({
      openState: INITIAL_OPEN_STATE,
      canvasScope: "project",
      activeCanvasViewId: "builtin",
      tierFilter: "all",
      kpiFilter: "all",
      searchQuery: "",
      revision: 0,
    }),
}));

let lastOverviewRenderSignature = "";
let lastOverviewProjectId = "";

function estimateOverviewCardExpandedHeight(slot: HTMLElement): number {
  const slotHeight = slot.offsetHeight || 94;
  const titleEl = slot.querySelector<HTMLElement>(".proj-doc-title");
  const expandInnerEl = slot.querySelector<HTMLElement>(".proj-doc-expand-inner");
  const previewCount = slot.querySelectorAll(".proj-doc-node-preview").length;
  const fallbackExpandInnerH = previewCount >= 3 ? 80 : previewCount >= 2 ? 58 : 38;
  const measuredExpandInnerH = Math.max(fallbackExpandInnerH, expandInnerEl?.scrollHeight ?? 0);
  const titleWrapsOnHover =
    titleEl && titleEl.clientWidth > 0 && titleEl.scrollWidth > titleEl.clientWidth + 1;
  const extraTitleHeight = titleWrapsOnHover ? 18 : 0;
  return Math.min(256, slotHeight + extraTitleHeight + 15 + measuredExpandInnerH);
}

export function syncOverviewGridLayoutAndSlotPlacements(drawerEl: HTMLElement | null): void {
  const gridEl = drawerEl?.querySelector<HTMLElement>(".proj-doc-grid");
  if (!gridEl) return;

  const slots = Array.from(gridEl.querySelectorAll<HTMLElement>(".proj-doc-card-slot"));
  if (slots.length === 0) {
    gridEl.setAttribute("data-single-row", "true");
    return;
  }

  let minOffsetTop = Number.POSITIVE_INFINITY;
  let maxOffsetTop = Number.NEGATIVE_INFINITY;
  for (const slot of slots) {
    const top = slot.offsetTop;
    if (top < minOffsetTop) minOffsetTop = top;
    if (top > maxOffsetTop) maxOffsetTop = top;
  }
  const isSingleRow = slots.length <= 1 || maxOffsetTop - minOffsetTop < 24;
  gridEl.setAttribute("data-single-row", isSingleRow ? "true" : "false");

  const gridScrollTop = gridEl.scrollTop;
  const gridClientHeight =
    gridEl.clientHeight || Math.max(94, maxOffsetTop - minOffsetTop + 94 + 30);

  for (const slot of slots) {
    const expandedHeight = estimateOverviewCardExpandedHeight(slot);
    const placement = resolveOverviewCardHoverPlacement({
      slotTop: slot.offsetTop,
      slotHeight: slot.offsetHeight || 94,
      expandedHeight,
      gridScrollTop,
      gridClientHeight,
      isSingleRow,
      bottomInset: 14,
    });
    slot.style.setProperty("--card-hover-lift-y", `${placement.liftY}px`);
    slot.setAttribute("data-expand-dir", placement.expandDirection);
    slot.dataset.singleRowReserve = String(placement.singleRowBottomReservePx);
  }
}

function syncOverviewContainerAttributes(openState: ProjectOverviewOpenState): void {
  if (typeof document === "undefined") return;
  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  if (overviewBtn) {
    overviewBtn.classList.toggle("active", openState.isOpen);
    overviewBtn.setAttribute("data-overview-open", openState.isOpen ? "true" : "false");
    overviewBtn.setAttribute("data-overview-pinned", openState.pinnedByClick ? "true" : "false");
  }
  const drawerEl = document.getElementById("project-overview-drawer");
  if (drawerEl) {
    drawerEl.classList.toggle("open", openState.isOpen);
    drawerEl.setAttribute("data-overview-open", openState.isOpen ? "true" : "false");
    drawerEl.setAttribute(
      "data-open-source",
      openState.pinnedByClick ? "pinned" : openState.hoverOpen ? "hover" : "closed",
    );
  }
}

export function pinProjectOverviewIfHoverOpen(): void {
  const store = projectOverviewStore.getState();
  const prev = store.openState;
  if (!prev.isOpen || prev.pinnedByClick) return;
  const next: ProjectOverviewOpenState = {
    hoverOpen: true,
    pinnedByClick: true,
    isOpen: true,
  };
  wb.showProjectOverviewDrawer = true;
  store.setOpenState(next);
  syncOverviewContainerAttributes(next);
}

export function applyProjectOverviewState(
  action: "hover_enter" | "hover_leave_timeout" | "click_toggle" | "dismiss",
): void {
  const store = projectOverviewStore.getState();
  const prev = store.openState;
  const next = stepProjectOverviewOpenState(prev, action);
  wb.showProjectOverviewDrawer = next.isOpen;
  store.setOpenState(next);
  if (!next.isOpen && (action === "dismiss" || action === "click_toggle" || action === "hover_leave_timeout")) {
    store.resetFilters();
  }
  syncOverviewContainerAttributes(next);
  renderProjectOverviewDrawer();
  if (next.isOpen && typeof document !== "undefined") {
    syncOverviewGridLayoutAndSlotPlacements(document.getElementById("project-overview-drawer"));
  }
}

export function renderProjectOverviewDrawer(forceRebuild = false): void {
  const store = projectOverviewStore.getState();
  const openState = store.openState;
  syncOverviewContainerAttributes(openState);
  if (!wb.SNAP) return;

  const activeProjectId = wb.SNAP.active_project_id ?? "";
  if (activeProjectId !== lastOverviewProjectId) {
    lastOverviewProjectId = activeProjectId;
    store.resetFilters();
  }

  const overviewSig = [
    activeProjectId,
    wb.SNAP.active_file_path,
    wb.canvasScope,
    wb.activeCanvasViewId,
    wb.currentLang,
    wb.SNAP.vault_files.map((f) => `${f.id}:${f.rel_path}:${f.title}`).join("|"),
    wb.SNAP.overview.active_nodes,
    wb.SNAP.overview.stale_nodes,
    wb.SNAP.overview.falsified_nodes,
    wb.SNAP.scene.nodes.length,
    wb.SNAP.scene.edges.length,
    wb.pluginHost?.slots.map("overview.kpi").size ?? 0,
    wb.pluginHost?.getRegistryVersion() ?? 0,
  ].join("::");

  const changed = forceRebuild || overviewSig !== lastOverviewRenderSignature;
  if (changed) {
    lastOverviewRenderSignature = overviewSig;
  }
  store.syncFromRuntime(wb.canvasScope, wb.activeCanvasViewId, changed);
}
