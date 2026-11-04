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
  setRightPanelView,
  setStageMode,
  showRightDrawerToggleTooltip,
  toggleRightDrawer,
} from "../drawer/rightDrawer.ts";

let isResizingDrawer = false;

// ── Item 1: Real-Width Content Container Drawer & Persistent Top-Right Toggle Interactions ──
export function initPureDocumentDrawerInteractions() {
  const editorPane = document.getElementById("ks-editor-pane");
  const gripEl = editorPane?.querySelector<HTMLElement>(".drawer-edge-grip") ?? null;
  const collapsePeekBtn = document.getElementById("drawer-collapse-peek-btn");
  const fullPreviewBtn = document.getElementById("drawer-full-preview-btn");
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
    editorPane.addEventListener("mouseleave", () => {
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

    // A click on the expanded container's left drag grip collapses it to `closed` only in `temporary` mode
    // (in `pinned` mode, closing requires manually clicking `#toggle-right-drawer-btn`).
    editorPane.addEventListener("click", (ev) => {
      if (suppressDrawerClick) {
        suppressDrawerClick = false;
        return;
      }
      if (wb.activeStageMode !== "canvas") return;
      if (wb.canvasDrawerState !== "expanded") {
        ev.stopPropagation();
        expandRightDrawer();
        return;
      }
      if (
        wb.rightDrawerState.expandMode === "temporary" &&
        ev.clientX - editorPane.getBoundingClientRect().left <= DRAWER_GRIP_HIT_ZONE
      ) {
        ev.stopPropagation();
        closeRightDrawer();
      }
    });

    // ── Drag-resizable width (300-920px) with live collapse snapping ──
    let dragStartClientX = 0;
    let dragStartWidth = 0;
    let dragMoved = false;

    const hitDrawerResizeZone = (clientX: number): boolean => {
      if (wb.activeStageMode !== "canvas") return false;
      if (wb.canvasDrawerState !== "expanded") return false;
      return clientX - editorPane.getBoundingClientRect().left <= DRAWER_GRIP_HIT_ZONE;
    };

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
      if (
        target.closest("#ks-custom-select-portal") ||
        target.closest(".ks-modal-backdrop") ||
        target.closest("#stage-toggle-preview") ||
        target.closest("#sidebar-docs-view-mode-switch") ||
        target.closest("#vault-file-list .tree-item") ||
        target.closest("#vault-file-list .tree-scope-pill") ||
        target.closest("#vault-file-list .tree-view-mode-btn") ||
        target.closest("#vault-file-list .chronicle-node-item") ||
        target.closest("#vault-file-list .chronicle-date-group-header") ||
        target.closest("#vault-file-list .tree-folder-row") ||
        target.closest("#vault-file-list .tree-vault-root") ||
        target.closest("#sidebar-mutation-list .mutation-card:not(.mut-undo-btn)") ||
        target.closest(".ks-plugin-list-card") ||
        target.closest("#aeon-scrubber-dock") ||
        target.closest("#canvas-zoom-hud") ||
        target.closest(".pane-tab-bar") ||
        target.closest(".proj-doc-card-slot")
      ) {
        return;
      }
      clearRightDrawerHoverCloseTimer();
      applyRightDrawerState("click_outside");
    },
    true,
  );

  if (collapsePeekBtn) {
    collapsePeekBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeRightDrawer({ exitPreviewToCanvas: true });
    };
  }

  if (fullPreviewBtn) {
    fullPreviewBtn.onclick = (ev) => {
      ev.stopPropagation();
      if (wb.activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      } else {
        setRightPanelView("doc");
        setStageMode("preview");
      }
    };
  }
}
