// Test helper that installs a snapshot without a DOM.
import { SIDEBAR_DEFAULT_WIDTH } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import type { CanvasDocScopeMode, RuntimeSnapshot } from "../core/types.ts";

/**
 * Headless test harness hook for exercising deterministic camera framing (`resetCameraViewAndFit`,
 * `focusWhatIfScenarioOnCanvas`, `centerCameraOnNode`, `centerCameraOnTerritory`, and first-visit
 * project auto-fit) against synthetic multi-territory & `what-if` snapshots without DOM mocks.
 */
export function setHeadlessTestSnapshot(
  snap: RuntimeSnapshot | null,
  options?: {
    clearPersistedProjectId?: string;
    showAllWhatIf?: boolean;
    sidebarExpanded?: boolean;
    sidebarWidth?: number;
    drawerExpanded?: boolean;
    drawerWidth?: number;
    bottomDockOpen?: boolean;
    canvasScopeMode?: CanvasDocScopeMode;
    viewMode?: "2d" | "3d";
  },
): {
  canvasScope: CanvasDocScopeMode;
  viewMode: "2d" | "3d";
  showAllWhatIf: boolean;
  sidebarPinnedOpen: boolean;
  drawerState: "closed" | "expanded";
  bottomDockOpen: boolean;
} {
  wb.SNAP = snap;
  wb.pluginSpotlightSet = null;
  wb.hoveredTerritoryHeaderId = null;
  wb.hoveredEntityName = null;
  wb.territoryHeaderHoverMixMap.clear();
  wb.volumetricCaptionVisibilityMap.clear();
  wb.volumetricCaptionLiftMap.clear();
  wb.selectedNodeIds.clear();
  wb.pinnedDetailNodeIds.clear();
  wb.focusedNodeId = null;
  if (snap?.revisions) {
    wb.lastSyncedRevisions = { ...snap.revisions };
  } else if (snap === null) {
    wb.lastSyncedRevisions = null;
  }
  if (options?.clearPersistedProjectId) {
    wb.persistedProjectViewportMap.delete(options.clearPersistedProjectId);
    if (wb.lastRestoredViewportProjectId === options.clearPersistedProjectId) {
      wb.lastRestoredViewportProjectId = null;
    }
  }
  if (typeof options?.showAllWhatIf === "boolean") {
    wb.showAllWhatIfBranches = options.showAllWhatIf;
  } else if (snap === null) {
    wb.showAllWhatIfBranches = false;
  }
  if (typeof options?.sidebarExpanded === "boolean") {
    wb.sidebarPinnedOpen = options.sidebarExpanded;
    wb.sidebarHoverOpen = false;
  } else if (typeof options?.drawerExpanded === "boolean") {
    wb.sidebarPinnedOpen = false;
    wb.sidebarHoverOpen = false;
  } else if (snap === null) {
    wb.sidebarPinnedOpen = true;
    wb.sidebarHoverOpen = false;
    wb.sidebarWidth = SIDEBAR_DEFAULT_WIDTH;
  }
  if (typeof options?.sidebarWidth === "number") {
    wb.sidebarWidth = options.sidebarWidth;
  }
  if (typeof options?.drawerExpanded === "boolean") {
    wb.activeStageMode = "canvas";
    wb.canvasDrawerState = options.drawerExpanded ? "expanded" : "closed";
  } else if (snap === null) {
    wb.canvasDrawerState = "closed";
  }
  if (typeof options?.drawerWidth === "number") {
    wb.canvasDrawerWidth = options.drawerWidth;
  }
  if (typeof options?.bottomDockOpen === "boolean") {
    wb.bottomDockOpenState = {
      hoverOpen: options.bottomDockOpen,
      pinnedByClick: options.bottomDockOpen,
      isOpen: options.bottomDockOpen,
    };
  } else if (snap === null) {
    wb.bottomDockOpenState = { hoverOpen: false, pinnedByClick: false, isOpen: false };
  }
  if (options?.canvasScopeMode) {
    wb.canvasScope = options.canvasScopeMode;
  } else if (snap === null) {
    wb.canvasScope = "project";
  }
  if (options?.viewMode === "2d" || options?.viewMode === "3d") {
    wb.activeViewMode = options.viewMode;
    wb.activeViewPreset = options.viewMode === "2d" ? "2d_workflow" : "3d_iso";
  }
  return {
    canvasScope: wb.canvasScope,
    viewMode: wb.activeViewMode,
    showAllWhatIf: wb.showAllWhatIfBranches,
    sidebarPinnedOpen: wb.sidebarPinnedOpen,
    drawerState: wb.canvasDrawerState,
    bottomDockOpen: wb.bottomDockOpenState.isOpen,
  };
}
