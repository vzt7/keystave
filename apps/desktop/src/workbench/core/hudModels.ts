// Pure open/close state machines for the overview drawer and bottom dock, sidebar sizing
// constants, and canvas document-scope matching.
import type { CanvasDocScopeMode } from "./types.ts";

export const SIDEBAR_STORAGE_KEY = "keystave_left_sidebar_state_v1";
export const SIDEBAR_MIN_WIDTH = 180;
export const SIDEBAR_MAX_WIDTH = 420;
export const SIDEBAR_DEFAULT_WIDTH = 248;

export interface ProjectOverviewOpenState {
  hoverOpen: boolean;
  pinnedByClick: boolean;
  isOpen: boolean;
}

export function stepProjectOverviewOpenState(
  prev: ProjectOverviewOpenState,
  action: "hover_enter" | "hover_leave_timeout" | "click_toggle" | "dismiss",
): ProjectOverviewOpenState {
  if (action === "hover_enter") {
    return {
      hoverOpen: true,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "hover_leave_timeout") {
    const nextPinned = prev.pinnedByClick;
    return {
      hoverOpen: false,
      pinnedByClick: nextPinned,
      isOpen: nextPinned,
    };
  }
  if (action === "click_toggle") {
    if (prev.pinnedByClick) {
      return {
        hoverOpen: false,
        pinnedByClick: false,
        isOpen: false,
      };
    }
    return {
      hoverOpen: true,
      pinnedByClick: true,
      isOpen: true,
    };
  }
  return {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
  };
}

export interface BottomDockOpenState {
  hoverOpen: boolean;
  pinnedByClick: boolean;
  isOpen: boolean;
}

export type BottomDockOpenAction =
  | "hover_enter"
  | "hover_leave_timeout"
  | "click_inside"
  | "click_outside"
  | "dismiss";

export function stepBottomDockOpenState(
  prev: BottomDockOpenState,
  action: BottomDockOpenAction,
): BottomDockOpenState {
  if (action === "hover_enter") {
    return {
      hoverOpen: true,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "hover_leave_timeout") {
    const nextPinned = prev.pinnedByClick;
    return {
      hoverOpen: false,
      pinnedByClick: nextPinned,
      isOpen: nextPinned,
    };
  }
  if (action === "click_inside") {
    return {
      hoverOpen: prev.hoverOpen,
      pinnedByClick: true,
      isOpen: true,
    };
  }
  return {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
  };
}

export function resolveBottomDockTabSummary(
  activeTabId: string,
  summaries: Record<string, string | null | undefined>,
): { hasSummary: boolean; summaryText: string } {
  const raw = summaries[activeTabId];
  const summaryText = typeof raw === "string" ? raw.trim() : "";
  return {
    hasSummary: summaryText.length > 0,
    summaryText,
  };
}

export function toggleCanvasDocScope(current: CanvasDocScopeMode): CanvasDocScopeMode {
  return current === "project" ? "file" : "project";
}

export function resolveActiveCanvasDocMatch(
  activeFilePath: string,
  vaultFiles: Array<{ id: string; rel_path: string; kind?: string }>,
  fallbackCaseId?: string | null,
): { activeRelPath: string; activeCaseId: string } {
  const cleanPath = (activeFilePath || "").trim();
  const stem = cleanPath
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/^sources\//, "")
    .replace(/\.md$/, "");
  const directMatch = vaultFiles.find(
    (f) => f.kind !== "source" && (f.rel_path === cleanPath || f.id === stem),
  );
  if (directMatch) {
    return { activeRelPath: directMatch.rel_path, activeCaseId: directMatch.id };
  }
  if (fallbackCaseId) {
    const fb = vaultFiles.find(
      (f) => f.kind !== "source" && (f.id === fallbackCaseId || f.rel_path === fallbackCaseId),
    );
    if (fb) {
      return { activeRelPath: fb.rel_path, activeCaseId: fb.id };
    }
  }
  const firstCanvasDoc = vaultFiles.find((f) => f.kind !== "source");
  return {
    activeRelPath: firstCanvasDoc?.rel_path ?? cleanPath,
    activeCaseId: firstCanvasDoc?.id ?? stem,
  };
}

export function evaluateCanvasDocScopeItem(
  scope: CanvasDocScopeMode,
  itemCaseId: string,
  itemRelPath: string | undefined,
  activeFilePath: string,
  vaultFiles: Array<{ id: string; rel_path: string; kind?: string }>,
  fallbackCaseId?: string | null,
): {
  isActiveDoc: boolean;
  isDimmedOtherDoc: boolean;
  isSelectable: boolean;
} {
  const { activeRelPath, activeCaseId } = resolveActiveCanvasDocMatch(
    activeFilePath,
    vaultFiles,
    fallbackCaseId,
  );
  const isActiveDoc =
    (Boolean(itemRelPath) && itemRelPath === activeRelPath) || itemCaseId === activeCaseId;
  const isDimmedOtherDoc = scope === "file" && !isActiveDoc;
  const isSelectable = !isDimmedOtherDoc;
  return {
    isActiveDoc,
    isDimmedOtherDoc,
    isSelectable,
  };
}
