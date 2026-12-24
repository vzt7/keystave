// Document drawer interactions: edge grip resize, rail clicks and hover.
import { wb } from "../core/state.ts";
import { applyCanvasDrawerWidth, canvasDrawerMaxWidth, canvasDrawerVisibleWidth } from "../drawer/drawerMetrics.ts";
import { DRAWER_DEFAULT_WIDTH, DRAWER_EXPAND_AT, DRAWER_GRIP_HIT_ZONE, DRAWER_MIN_WIDTH } from "../drawer/drawerModel.ts";
import {
  applyRightDrawerState,
  closeRightDrawer,
  expandRightDrawer,
  hideRightDrawerToggleTooltip,
  saveRightDrawerStateToStorage,
  showRightDrawerToggleTooltip,
  toggleRightDrawer,
} from "../drawer/rightDrawer.ts";

let isResizingDrawer = false;

/**
 * A mousedown here never counts as outside the drawer (workbench-and-editor.md §4): controls that open or
 * feed the drawer, then the body-level popovers that belong to its content. A new popover the drawer
 * appends to `body` joins the second group.
 */
const DRAWER_OUTSIDE_MOUSEDOWN_EXEMPT = [
  // Every body-level select menu, React popup/toast layer, and modal backdrop.
  "#ks-react-portal",
  ".ks-custom-select-portal",
  "#top-open-target-split",
  "#agent-guide-controls",
  "#organizer-status-host",
  "#ks-open-target-portal",
  ".ks-modal-backdrop",
  "#stage-mode-segmented",
  "#stage-toggle-agent",
  "#sidebar-chronicle-toggle-btn",
  "#vault-file-list .tree-item",
  ".tree-scope-pill",
  ".tree-view-mode-btn",
  "#vault-file-list .chronicle-node-item",
  "#vault-file-list .chronicle-date-group-header",
  "#vault-file-list .tree-folder-row",
  "#vault-file-list .tree-subfolder-row",
  "#vault-file-list .tree-inline-edit-row",
  ".tree-vault-root",
  "#ks-tree-context-menu",
  "#ks-empty-workspace-overlay",
  "#ks-first-run-onboarding",
  "#sidebar-panel-mutations .mut-filter-bar",
  "#sidebar-mutation-list .mutation-card:not(.mut-undo-btn)",
  ".ks-plugin-list-card",
  "#aeon-scrubber-dock",
  "#canvas-empty-guide button",
  "#canvas-zoom-hud",
  "#ks-jump-return-pill",
  "#ks-entity-filter-pill",
  "#ks-canvas-node-detail-host",
  ".pane-tab-bar",
  ".cm-ks-autocomplete-menu",
  "#source-extract-confirm-popover",
  "#agent-quick-confirm-popover",
  "#agent-conversation-menu",
  "#ks-hud-tooltip",
].join(", ");

// ── Item 1: Real-Width Content Container Drawer & Persistent Top-Right Toggle Interactions ──
export function initPureDocumentDrawerInteractions() {
  const editorPane = document.getElementById("ks-editor-pane");
  const gripEl = editorPane?.querySelector<HTMLElement>(".drawer-edge-grip") ?? null;
  const topRightToggleBtn = document.getElementById("toggle-right-drawer-btn");

  const clearRightDrawerHoverCloseTimer = () => {
    if (wb.rightDrawerHoverCloseTimer) {
      clearTimeout(wb.rightDrawerHoverCloseTimer);
      wb.rightDrawerHoverCloseTimer = null;
    }
  };

  const scheduleRightDrawerHoverClose = () => {
    clearRightDrawerHoverCloseTimer();
    if (!wb.rightDrawerState.hoverOpen || wb.rightDrawerState.hoverClickedInside) return;
    wb.rightDrawerHoverCloseTimer = setTimeout(() => {
      wb.rightDrawerHoverCloseTimer = null;
      applyRightDrawerState("hover_leave_timeout");
    }, 150);
  };

  if (topRightToggleBtn) {
    topRightToggleBtn.addEventListener("mouseenter", () => {
      clearRightDrawerHoverCloseTimer();
      if (!wb.suppressRightDrawerHoverUntilLeave && wb.activeStageMode === "canvas" && wb.canvasDrawerState === "closed") {
        applyRightDrawerState("hover_enter", false);
      }
      showRightDrawerToggleTooltip();
    });
    topRightToggleBtn.addEventListener("mouseleave", () => {
      wb.suppressRightDrawerHoverUntilLeave = false;
      hideRightDrawerToggleTooltip();
      scheduleRightDrawerHoverClose();
    });
    topRightToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      toggleRightDrawer();
      showRightDrawerToggleTooltip();
    };
  }

  if (editorPane) {
    // `false` while a width drag is in flight: the trailing click must not toggle the drawer.
    let suppressDrawerClick = false;

    editorPane.addEventListener("mouseenter", () => {
      clearRightDrawerHoverCloseTimer();
    });
    editorPane.addEventListener("mouseleave", (ev) => {
      const related = ev.relatedTarget;
      if (related instanceof Element && related.closest("#ks-hud-tooltip")) {
        return;
      }
      scheduleRightDrawerHoverClose();
    });

    // Capture-phase inside click/mousedown: when the drawer is hover-shown, clicking anywhere inside
    // `#ks-editor-pane` locks it open in `lastExpandMode` so mouse-leave no longer closes it.
    editorPane.addEventListener(
      "mousedown",
      () => {
        clearRightDrawerHoverCloseTimer();
        if (wb.rightDrawerState.hoverOpen) {
          applyRightDrawerState("click_inside");
        }
      },
      true,
    );
    editorPane.addEventListener(
      "click",
      () => {
        clearRightDrawerHoverCloseTimer();
        if (wb.rightDrawerState.hoverOpen) {
          applyRightDrawerState("click_inside");
        }
      },
      true,
    );

    const hitDrawerResizeZone = (clientX: number): boolean => {
      if (wb.activeStageMode !== "canvas" || wb.canvasDrawerState !== "expanded") return false;
      const offset = clientX - editorPane.getBoundingClientRect().left;
      return offset >= 0 && offset <= DRAWER_GRIP_HIT_ZONE;
    };

    // A click on the expanded container's left drag grip collapses it to `closed` only in `temporary` mode
    // (in `pinned` mode, closing requires manually clicking `#toggle-right-drawer-btn`).
    editorPane.addEventListener("click", (ev) => {
      if (suppressDrawerClick) {
        suppressDrawerClick = false;
        return;
      }
      // Keyboard and assistive clicks have no pointer location (detail 0).
      if (wb.activeStageMode !== "canvas" || ev.detail === 0) return;
      if (wb.canvasDrawerState !== "expanded") {
        ev.stopPropagation();
        expandRightDrawer();
        return;
      }
      if (
        wb.rightDrawerState.expandMode === "temporary" &&
        hitDrawerResizeZone(ev.clientX)
      ) {
        ev.stopPropagation();
        closeRightDrawer();
      }
    });

    // ── Drag-resizable width (300-920px) with live collapse snapping ──
    let dragStartClientX = 0;
    let dragStartWidth = 0;
    let dragMoved = false;

    editorPane.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || !hitDrawerResizeZone(ev.clientX)) return;
      ev.preventDefault();
      suppressDrawerClick = false; // a fresh gesture always clears a stale drag trail
      isResizingDrawer = true;
      dragMoved = false;
      dragStartClientX = ev.clientX;
      dragStartWidth = canvasDrawerVisibleWidth();
      editorPane.setAttribute("data-drawer-resizing", "true");
      document.body.classList.add("ks-drawer-resizing");
    });

    window.addEventListener("mousemove", (ev) => {
      if (!isResizingDrawer) return;
      const deltaX = dragStartClientX - ev.clientX; // dragging left widens the drawer
      if (!dragMoved && Math.abs(deltaX) < 3) return;
      dragMoved = true;
      document.body.classList.add("ks-drawer-resizing");
      const nextWidth = Math.max(0, Math.min(canvasDrawerMaxWidth(), dragStartWidth + deltaX));
      const staysExpanded =
        wb.canvasDrawerState === "expanded" ? nextWidth >= DRAWER_MIN_WIDTH : nextWidth >= DRAWER_EXPAND_AT;
      if (staysExpanded) {
        if (wb.canvasDrawerState !== "expanded") expandRightDrawer();
        applyCanvasDrawerWidth(nextWidth);
      } else if (wb.rightDrawerState.expandMode === "temporary") {
        if (wb.canvasDrawerState !== "closed") closeRightDrawer();
      } else {
        applyCanvasDrawerWidth(DRAWER_MIN_WIDTH);
      }
    });

    window.addEventListener("mouseup", () => {
      if (!isResizingDrawer) return;
      isResizingDrawer = false;
      editorPane.removeAttribute("data-drawer-resizing");
      document.body.classList.remove("ks-drawer-resizing");
      if (!dragMoved) return;
      // A finished width drag swallows the click that follows `mouseup`.
      suppressDrawerClick = true;
      saveRightDrawerStateToStorage();
      requestAnimationFrame(() => wb.editorView?.requestMeasure());
    });

    window.addEventListener("blur", () => {
      if (!isResizingDrawer) return;
      const didMove = dragMoved;
      isResizingDrawer = false;
      dragMoved = false;
      editorPane.removeAttribute("data-drawer-resizing");
      document.body.classList.remove("ks-drawer-resizing");
      if (didMove) {
        saveRightDrawerStateToStorage();
        requestAnimationFrame(() => wb.editorView?.requestMeasure());
      }
    });

    // Highlight the left border only when hovering directly over the 8px left border / drag grip zone.
    gripEl?.addEventListener("mouseenter", () => {
      editorPane.setAttribute("data-grip-hover", "true");
    });
    gripEl?.addEventListener("mouseleave", () => {
      editorPane.removeAttribute("data-grip-hover");
    });

    // Double-clicking the grip restores the default 560px container (mirrors the left sidebar handle).
    gripEl?.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      applyCanvasDrawerWidth(DRAWER_DEFAULT_WIDTH);
      saveRightDrawerStateToStorage();
      requestAnimationFrame(() => wb.editorView?.requestMeasure());
    });
  }

  // Outside-click dismissal for `temporary` expand mode (or unpinned hover preview):
  // Clicking outside `#ks-editor-pane` and `#toggle-right-drawer-btn` automatically closes the drawer
  // when in `temporary` mode, while `pinned` mode requires manually clicking `#toggle-right-drawer-btn`.
  document.addEventListener(
    "mousedown",
    (ev) => {
      if (wb.activeStageMode !== "canvas" || wb.canvasDrawerState !== "expanded") return;
      if (wb.rightDrawerState.expandMode !== "temporary" && !wb.rightDrawerState.hoverOpen) return;
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (editorPane?.contains(target) || topRightToggleBtn?.contains(target)) return;
      if (target.closest(DRAWER_OUTSIDE_MOUSEDOWN_EXEMPT)) return;
      clearRightDrawerHoverCloseTimer();
      applyRightDrawerState("click_outside");
    },
    true,
  );
}
