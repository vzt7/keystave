// Right drawer state machine, sizing constants and segmented-tab slider math (pure).
import type { RightPanelView } from "../agent/agentTypes.ts";

// ── Unified Stage Mode ("canvas" ⇄ "preview") & Real-Width Content Container Drawer ──
export type RightDrawerExpandMode = "temporary" | "pinned";

export interface RightDrawerOpenState {
  stageMode: "canvas" | "preview";
  drawerState: "closed" | "expanded";
  isOpen: boolean;
  expandMode: RightDrawerExpandMode;
  lastExpandMode: RightDrawerExpandMode;
  hoverOpen: boolean;
  hoverClickedInside: boolean;
}

export type RightDrawerOpenAction =
  | "hover_enter"
  | "hover_leave_timeout"
  | "click_inside"
  | "click_outside"
  | "click_toggle_btn"
  | "expand_from_other"
  | "set_temporary"
  | "set_pinned"
  | "close";
export const RIGHT_DRAWER_STORAGE_KEY = "keystave_right_drawer_state_v2";

// ── Right Document Container width drag (`--drawer-w`, mirrored by `data-drawer-resizable` in the
//    served markup). Pulling a rail past `DRAWER_EXPAND_AT` expands the drawer live; dragging an
//    expanded drawer below `DRAWER_MIN_WIDTH` collapses it live back to a rail. Widths live in a
//    CSS custom property on `#unified-main-stage`, so the rail offsets stay pixel-exact. ──
export const DRAWER_DEFAULT_WIDTH = 560;
export const DRAWER_MIN_WIDTH = 300;
export const DRAWER_MAX_WIDTH = 920;
export const DRAWER_MAX_STAGE_RATIO = 0.72;
// Canvas width the expanded drawer leaves beside the pinned sidebar: enough for the canvas toolbar's
// icon-only density (`canvasToolbarFit.ts`, ~230px) plus the bar's 12px side padding.
export const CANVAS_MIN_VISIBLE_WIDTH = 280;
export const DRAWER_EXPAND_AT = 360;
const DRAWER_TUCK_AT = 48;
export const DRAWER_GRIP_HIT_ZONE = 8;
const DRAWER_RAIL_PEEK_WIDTH = 76;
const DRAWER_RAIL_CLOSED_WIDTH = 18;

/**
 * Widest the expanded drawer may be shown: the tightest of `DRAWER_MAX_WIDTH`, 72% of the stage and
 * the width that still leaves `CANVAS_MIN_VISIBLE_WIDTH` of canvas beside the pinned sidebar
 * (`pinnedSidebarWidth`, 0 when collapsed), but never below `DRAWER_MIN_WIDTH`.
 */
export function resolveCanvasDrawerMaxWidth(stageWidth: number, pinnedSidebarWidth: number): number {
  const byStageRatio = Math.round(stageWidth * DRAWER_MAX_STAGE_RATIO);
  const byCanvasRoom = Math.round(stageWidth - pinnedSidebarWidth - CANVAS_MIN_VISIBLE_WIDTH);
  return Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, byStageRatio, byCanvasRoom));
}

/**
 * Pure state machine for the Right Drawer (`#ks-editor-pane`) & Top-Right Toggle (`#toggle-right-drawer-btn`):
 * 1. Hovering `#toggle-right-drawer-btn` when closed (`hover_enter`) opens the drawer in hover-preview (`hoverOpen = true, hoverClickedInside = false`).
 *    Leaving both the button and the drawer (`hover_leave_timeout`) auto-closes it unless the user clicked inside (`click_inside`).
 *    Clicking inside the drawer while hover-previewing (`click_inside`) keeps it open in `"temporary"` mode (unless `explicitMode === "pinned"` is declared) so mouse-leave no longer closes it.
 * 2. Clicking `#toggle-right-drawer-btn` (`click_toggle_btn`) cycles sequentially:
 *    `收起 (closed) → 临时展开 (temporary) → 固定展开 (pinned) → 收起 (closed)`.
 * 3. In `临时展开` (`temporary`), clicking outside (`click_outside`), pressing `Esc`, or clicking the left grip auto-closes the drawer.
 *    In `固定展开` (`pinned`), clicking outside does NOT close the drawer; the user must manually click `#toggle-right-drawer-btn` to close it.
 * 4. Expanding from any non-manual-toggle-button trigger (`expand_from_other` via unified `expandRightDrawer(options)`)
 *    defaults to `"temporary"` (`临时展开`) unless `explicitMode === "pinned"` (`{ mode: "pinned" }`) is explicitly declared.
 *    An already-open `pinned` drawer is never downgraded by these triggers, even when they pass `"temporary"`.
 */
export function stepRightDrawerState(
  prev: RightDrawerOpenState,
  action: RightDrawerOpenAction,
  explicitMode?: RightDrawerExpandMode,
): RightDrawerOpenState {
  if (action === "hover_enter") {
    if (prev.stageMode === "preview" || prev.drawerState === "expanded") {
      return {
        ...prev,
        isOpen: true,
      };
    }
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "temporary",
      hoverOpen: true,
      hoverClickedInside: false,
    };
  }

  if (action === "hover_leave_timeout") {
    if (prev.hoverOpen && !prev.hoverClickedInside) {
      return {
        ...prev,
        stageMode: "canvas",
        drawerState: "closed",
        isOpen: false,
        hoverOpen: false,
        hoverClickedInside: false,
      };
    }
    return {
      ...prev,
      hoverOpen: false,
    };
  }

  if (action === "click_inside") {
    if (prev.hoverOpen) {
      const nextMode: RightDrawerExpandMode = explicitMode ?? "temporary";
      return {
        ...prev,
        stageMode: "canvas",
        drawerState: "expanded",
        isOpen: true,
        expandMode: nextMode,
        lastExpandMode: nextMode,
        hoverOpen: false,
        hoverClickedInside: true,
      };
    }
    return prev;
  }

  if (action === "click_outside") {
    if (prev.stageMode === "preview" || prev.drawerState !== "expanded") {
      return prev;
    }
    if (prev.expandMode === "temporary" || prev.hoverOpen) {
      return {
        ...prev,
        stageMode: "canvas",
        drawerState: "closed",
        isOpen: false,
        hoverOpen: false,
        hoverClickedInside: false,
      };
    }
    return prev;
  }

  if (action === "expand_from_other") {
    // An open pinned drawer stays pinned: only `#toggle-right-drawer-btn` may leave `pinned`,
    // so a caller asking for `"temporary"` (e.g. a plugin tab) cannot downgrade it.
    const isOpenSettled = prev.drawerState === "expanded" && !prev.hoverOpen;
    const nextMode: RightDrawerExpandMode =
      isOpenSettled && prev.expandMode === "pinned"
        ? "pinned"
        : (explicitMode ?? (isOpenSettled ? prev.expandMode : "temporary"));
    return {
      ...prev,
      stageMode: prev.stageMode === "preview" ? "preview" : "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: nextMode,
      lastExpandMode: nextMode,
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (action === "set_temporary") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "temporary",
      lastExpandMode: "temporary",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (action === "set_pinned") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "pinned",
      lastExpandMode: "pinned",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (action === "close") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "closed",
      isOpen: false,
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  // `click_toggle_btn`: cycle `closed (or unclicked hover preview) -> temporary -> pinned -> closed`
  if (prev.stageMode === "preview") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "closed",
      isOpen: false,
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  const isClosedOrUnclickedHover =
    prev.drawerState !== "expanded" || (prev.hoverOpen && !prev.hoverClickedInside);
  if (isClosedOrUnclickedHover) {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "temporary",
      lastExpandMode: "temporary",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  if (prev.expandMode === "temporary") {
    return {
      ...prev,
      stageMode: "canvas",
      drawerState: "expanded",
      isOpen: true,
      expandMode: "pinned",
      lastExpandMode: "pinned",
      hoverOpen: false,
      hoverClickedInside: false,
    };
  }

  return {
    ...prev,
    stageMode: "canvas",
    drawerState: "closed",
    isOpen: false,
    hoverOpen: false,
    hoverClickedInside: false,
  };
}

export function stepRightDrawerToggleState(
  stageMode: "canvas" | "preview",
  drawerState: "closed" | "peek" | "expanded",
  expandMode: RightDrawerExpandMode = "pinned",
  hoverOpen = false,
  hoverClickedInside = false,
): {
  stageMode: "canvas" | "preview";
  drawerState: "closed" | "expanded";
  isOpen: boolean;
  expandMode: RightDrawerExpandMode;
  lastExpandMode: RightDrawerExpandMode;
} {
  const normalizedDrawerState: "closed" | "expanded" =
    drawerState === "expanded" ? "expanded" : "closed";
  const next = stepRightDrawerState(
    {
      stageMode,
      drawerState: normalizedDrawerState,
      isOpen: stageMode === "preview" || normalizedDrawerState === "expanded",
      expandMode,
      lastExpandMode: expandMode,
      hoverOpen,
      hoverClickedInside,
    },
    "click_toggle_btn",
  );
  return {
    stageMode: next.stageMode,
    drawerState: next.drawerState,
    isOpen: next.isOpen,
    expandMode: next.expandMode,
    lastExpandMode: next.lastExpandMode,
  };
}

export interface RightDrawerExpandOptions {
  /**
   * Expand mode for the drawer.
   * Defaults to `"temporary"` for all non-manual-toggle-button expansions unless `"pinned"` is explicitly declared.
   */
  mode?: RightDrawerExpandMode;
  /** Optional right panel view (`"doc"` | `"agent"`) to switch to before expanding. */
  view?: RightPanelView;
  /** If true, exits full-bleed `"preview"` mode back to `"canvas"` mode before expanding the drawer. */
  exitPreviewToCanvas?: boolean;
  /** Whether to persist state to localStorage (default `true`). */
  persist?: boolean;
}

// ── Right Container View Switching (文档 | 助理 | Multi-Button Horizontal Overflow) & Focus Mode ──

export interface DrawerSegButtonMetric {
  offsetLeft: number;
  offsetWidth: number;
}

export function computeDrawerSegSliderStyle(
  activeIndex: number,
  buttonMetrics: ReadonlyArray<DrawerSegButtonMetric>,
): { widthPx: number; translateXPx: number } | null {
  if (activeIndex < 0 || activeIndex >= buttonMetrics.length) {
    return null;
  }
  const metric = buttonMetrics[activeIndex];
  if (!metric || metric.offsetWidth <= 0) {
    return null;
  }
  return {
    widthPx: Math.round(metric.offsetWidth),
    translateXPx: Math.round(metric.offsetLeft),
  };
}
