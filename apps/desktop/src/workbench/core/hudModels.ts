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

export interface OverviewCardHoverPlacementInput {
  slotTop: number;
  slotHeight: number;
  expandedHeight: number;
  gridScrollTop: number;
  gridClientHeight: number;
  isSingleRow: boolean;
  topInset?: number;
  bottomInset?: number;
}

export interface OverviewCardHoverPlacement {
  liftY: number;
  expandDirection: "down" | "up";
  singleRowBottomReservePx: number;
}

export function resolveOverviewCardHoverPlacement(
  input: OverviewCardHoverPlacementInput,
): OverviewCardHoverPlacement {
  const topInset = input.topInset ?? 0;
  const bottomInset = input.bottomInset ?? 8;
  const slotHeight = Math.max(1, input.slotHeight);
  const clampedExpandedHeight = Math.min(256, Math.max(slotHeight, input.expandedHeight));
  const extraHeight = Math.max(0, clampedExpandedHeight - slotHeight);

  if (input.isSingleRow) {
    return {
      liftY: -3,
      expandDirection: "down",
      singleRowBottomReservePx: Math.max(bottomInset, Math.ceil(extraHeight + bottomInset)),
    };
  }

  const visibleTop = input.gridScrollTop + topInset;
  const visibleBottom = Math.max(
    visibleTop + slotHeight,
    input.gridScrollTop + input.gridClientHeight - bottomInset,
  );
  const defaultLift = -3;
  const bottomWithDefaultLift = input.slotTop + defaultLift + clampedExpandedHeight;

  if (bottomWithDefaultLift <= visibleBottom) {
    const topWithDefaultLift = input.slotTop + defaultLift;
    const clampedTopLift =
      topWithDefaultLift < visibleTop
        ? Math.min(0, Math.max(defaultLift, Math.round(visibleTop - input.slotTop)))
        : defaultLift;
    return {
      liftY: clampedTopLift,
      expandDirection: "down",
      singleRowBottomReservePx: 0,
    };
  }

  const neededLift = visibleBottom - (input.slotTop + clampedExpandedHeight);
  const minLift = visibleTop - input.slotTop;
  const liftY = Math.round(Math.min(defaultLift, Math.max(minLift, neededLift)));
  return {
    liftY,
    expandDirection: liftY < defaultLift ? "up" : "down",
    singleRowBottomReservePx: 0,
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
  | "open"
  | "click_outside"
  | "dismiss";

export interface BottomDockStepOptions {
  /**
   * When true (active timeline playback / historical slice / open menu, or a plugin hold-open
   * lock), suppresses passive auto-close on `hover_leave_timeout`.
   */
  heldOpen?: boolean;
  /**
   * When true (active timeline auto-playback or an explicit `holdBottomDockOpen({ lockOutsideClick: true })`),
   * also keeps Layer 2 open across `click_outside` while keeping `dismiss` (`Esc`, header toggle,
   * repeat active-tab click, or `setBottomDockOpen(false)`) authoritative.
   */
  lockOutsideClick?: boolean;
}

export function stepBottomDockOpenState(
  prev: BottomDockOpenState,
  action: BottomDockOpenAction,
  options?: BottomDockStepOptions,
): BottomDockOpenState {
  const heldOpen = Boolean(options?.heldOpen);
  const lockOutsideClick = Boolean(options?.lockOutsideClick);
  if (action === "hover_enter") {
    return {
      hoverOpen: true,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "open") {
    return {
      hoverOpen: prev.hoverOpen,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "hover_leave_timeout") {
    const nextPinned = prev.pinnedByClick;
    const stayOpen = nextPinned || (heldOpen && prev.isOpen);
    return {
      hoverOpen: false,
      pinnedByClick: nextPinned,
      isOpen: stayOpen,
    };
  }
  if (action === "click_inside") {
    return {
      hoverOpen: prev.hoverOpen,
      pinnedByClick: true,
      isOpen: true,
    };
  }
  if (action === "click_outside") {
    if (lockOutsideClick && prev.isOpen) {
      return {
        hoverOpen: false,
        pinnedByClick: prev.pinnedByClick,
        isOpen: true,
      };
    }
    return {
      hoverOpen: false,
      pinnedByClick: false,
      isOpen: false,
    };
  }
  return {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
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

export type ActionConfirmTone = "danger" | "warning" | "valid";

export interface ActionConfirmModalState {
  isOpen: boolean;
  actionKey: string | null;
  tone: ActionConfirmTone;
  title: string;
  description: string;
  targetBadge: string;
  targetDetail: string;
  confirmLabel: string;
  cancelLabel: string;
}

export type ActionConfirmModalAction =
  | {
      type: "open";
      actionKey: string;
      tone?: ActionConfirmTone;
      title: string;
      description: string;
      targetBadge?: string;
      targetDetail?: string;
      confirmLabel: string;
      cancelLabel: string;
    }
  | { type: "confirm" }
  | { type: "cancel" }
  | { type: "dismiss" };

export function createInitialActionConfirmModalState(): ActionConfirmModalState {
  return {
    isOpen: false,
    actionKey: null,
    tone: "warning",
    title: "",
    description: "",
    targetBadge: "",
    targetDetail: "",
    confirmLabel: "",
    cancelLabel: "",
  };
}

export function stepActionConfirmModalState(
  prev: ActionConfirmModalState,
  action: ActionConfirmModalAction,
): ActionConfirmModalState {
  if (action.type === "open") {
    return {
      isOpen: true,
      actionKey: action.actionKey,
      tone: action.tone ?? "warning",
      title: action.title,
      description: action.description,
      targetBadge: action.targetBadge ?? "",
      targetDetail: action.targetDetail ?? "",
      confirmLabel: action.confirmLabel,
      cancelLabel: action.cancelLabel,
    };
  }
  if (action.type === "confirm" || action.type === "cancel" || action.type === "dismiss") {
    return createInitialActionConfirmModalState();
  }
  return prev;
}
