// Document-level input: outside-click dismissal and global keyboard shortcuts.
import { returnFromAgentGuide } from "./agent/agentGuide.ts";
import { wireAgentGuideInput } from "./agent/agentGuideInput.ts";
import { agentGuideStore, takeOverAgentGuide } from "./agent/agentGuideStore.ts";
import { dismissAgentModelMenu } from "./agent/agentStore.ts";
import { closeAgentConversationMenu, isAgentConversationMenuOpen } from "./agent/agentConversations.ts";
import {
  openQuickCapture,
  toggleAgentPanel,
  tryFocusAgentComposerOnKey,
  wireAgentAreaFocusTracking,
} from "./agent/agentPanel.ts";
import { renderAgentContextBar } from "./agent/agentRender.ts";
import {
  closeAgentQuickConfirmPopover,
  isAgentQuickConfirmPopoverOpen,
} from "./agent/agentSkills.ts";
import { revealOnCanvas } from "./canvasView/reveal.ts";
import { hasJumpReturnForActiveView, popJumpReturnPoint } from "./canvas/canvasNavigation.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  syncCanvasSelectionState,
} from "./canvas/selection.ts";
import { eventTargetsElement, hideSidebarHoverTooltip } from "./core/dom.ts";
import { hooks } from "./core/hooks.ts";
import { callIpc } from "./core/ipc.ts";
import { isInReactPortal } from "./core/islands.ts";
import { isImeKey } from "./core/keyboard.ts";
import { dialogStore } from "./core/dialogStore.ts";
import { closeAllKsModals, isModalOpen } from "./core/modals.ts";
import { wb } from "./core/state.ts";
import { applyBottomDockOpenState } from "./dock/bottomDock.ts";
import { clearBottomDockHoverCloseTimer } from "./dock/bottomDockControls.ts";
import {
  closeTimelineMoreMenu,
  isTimelineMoreMenuOpen,
  resetTimelineViewportZoom,
  stepTimelineBy,
} from "./dock/timeline.ts";
import { closeWhatIfConfirmPopover } from "./dock/whatIfDock.ts";
import {
  closeRightDrawer,
  setRightPanelView,
  setStageMode,
} from "./drawer/rightDrawer.ts";
import {
  closeSourceExtractConfirmPopover,
  isSourceExtractConfirmPopoverOpen,
  renderSourceAndProvenanceBar,
} from "./editor/sourceCitations.ts";
import {
  closeOpenTargetMenu,
  isOpenTargetMenuOpen,
  openTargetMenuContains,
} from "./project/projectExport.ts";
import {
  closeTreeContextMenu,
  isTreeContextMenuOpen,
  treeContextMenuContains,
} from "./sidebar/sidebarExplorer.ts";
import {
  APP_ZOOM_DEFAULT,
  classifyAppZoomShortcut,
  getAppZoomFactor,
  resetAppZoom,
  stepAppZoom,
} from "./settings/appZoom.ts";
import { setOptimisticHighlightedEntity, sidebarStore } from "./sidebar/sidebarStore.ts";
import { closeActiveCustomSelect, isCustomSelectOpen } from "./toolbar/customSelect.ts";

let boundOutsideClickDoc: Document | null = null;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function resolveDomElement(node: EventTarget | Node | null): Element | null {
  if (node instanceof Element) return node;
  if (node instanceof Node) return node.parentElement;
  return null;
}

/**
 * Whether a `contextmenu` event should fall through to the WebView's native menu
 * (Cut/Copy/Paste/Look Up) instead of being suppressed to block browser Reload/Back chrome:
 * allowed only on explicit opt-ins, editable text inputs/CodeMirror content, or when right-clicking
 * directly on an active non-empty text selection.
 */
export function shouldAllowNativeContextMenu(ev: Event): boolean {
  const target = resolveDomElement(ev.target);
  if (!target) return false;

  if (target.closest('[data-allow-native-contextmenu="true"]')) return true;
  if (target.closest("textarea, .cm-content")) return true;

  const editableEl = target.closest<HTMLElement>(
    '[contenteditable]:not([contenteditable="false"])',
  );
  if (editableEl && editableEl.isContentEditable !== false) return true;

  const inputEl = target.closest("input");
  if (inputEl) {
    const inputType = (inputEl.getAttribute("type") || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }

  const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || sel.toString().trim().length === 0) {
    return false;
  }

  const nonZeroRects: DOMRect[] = [];
  let rangeIntersectsTarget = false;
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    if (!rangeIntersectsTarget && typeof range.intersectsNode === "function") {
      try {
        if (range.intersectsNode(target)) rangeIntersectsTarget = true;
      } catch {
        // Ignore cross-document range errors.
      }
    }
    if (typeof range.getClientRects !== "function") continue;
    const rects = range.getClientRects();
    for (let j = 0; j < rects.length; j++) {
      const r = rects[j];
      if (r && (r.width > 0 || r.height > 0)) {
        nonZeroRects.push(r);
      }
    }
  }

  const anchorEl = resolveDomElement(sel.anchorNode);
  const focusEl = resolveDomElement(sel.focusNode);

  if (nonZeroRects.length > 0) {
    const me = ev as Partial<MouseEvent>;
    if (typeof me.clientX !== "number" || typeof me.clientY !== "number") {
      return false;
    }
    const targetTouchesSelection =
      (anchorEl && (target === anchorEl || anchorEl.contains(target))) ||
      (focusEl && (target === focusEl || focusEl.contains(target))) ||
      rangeIntersectsTarget;
    if (!targetTouchesSelection) {
      return false;
    }
    const x = me.clientX;
    const y = me.clientY;
    return nonZeroRects.some(
      (r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2,
    );
  }

  // Headless DOM fallback when layout rects are absent (e.g. Happy DOM).
  if (anchorEl && (target === anchorEl || anchorEl.contains(target))) return true;
  if (focusEl && (target === focusEl || focusEl.contains(target))) return true;
  if (typeof sel.containsNode === "function" && sel.containsNode(target, false)) return true;
  return false;
}

/** Clicking outside closes the Explorer context menu, source extract popover, what-if confirmation and bottom dock. */
export function wireOutsideClickDismissal(): void {
  if (boundOutsideClickDoc === document) return;
  boundOutsideClickDoc = document;

  const resolveEventElement = (ev: Event): Element | null => resolveDomElement(ev.target);

  const captureHost = typeof window !== "undefined" ? window : document;
  let treeCtxSwallowPhase: "idle" | "pointerdown" | "mousedown" | "mouseup" = "idle";
  let treeCtxSwallowOrigin: Element | null = null;
  let treeCtxSwallowTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTreeCtxSwallow = (): void => {
    if (treeCtxSwallowTimer !== null) {
      clearTimeout(treeCtxSwallowTimer);
      treeCtxSwallowTimer = null;
    }
    treeCtxSwallowPhase = "idle";
    treeCtxSwallowOrigin = null;
  };

  const scheduleTreeCtxSwallowClear = (delayMs: number): void => {
    if (treeCtxSwallowTimer !== null) {
      clearTimeout(treeCtxSwallowTimer);
    }
    treeCtxSwallowTimer = setTimeout(clearTreeCtxSwallow, delayMs);
  };

  const isOutsideOpenTreeContextMenu = (ev: Event): boolean => {
    if (!isTreeContextMenuOpen()) return false;
    const menuEl = document.getElementById("ks-tree-context-menu");
    return !eventTargetsElement(ev, menuEl) && !treeContextMenuContains(resolveEventElement(ev));
  };

  const isRelatedClickTarget = (ev: Event, origin: Element | null): boolean => {
    const clickEl = resolveEventElement(ev);
    return Boolean(
      clickEl && origin && (clickEl === origin || clickEl.contains(origin) || origin.contains(clickEl)),
    );
  };

  const consumeEvent = (ev: Event, preventDefault = true): void => {
    if (preventDefault) ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  };

  const isContextMenuTriggerButton = (ev: Event): boolean => {
    const me = ev as MouseEvent;
    return me.button === 2 || (me.button === 0 && Boolean(me.ctrlKey) && !me.metaKey && !me.altKey);
  };

  // Capture-phase on window ensures an outside click when `#ks-tree-context-menu` is open
  // ONLY dismisses the menu and consumes the full click gesture without triggering underlying
  // rows, buttons, filters, drags, or drawer/dock dismissals.
  captureHost.addEventListener(
    "pointerdown",
    (ev) => {
      if (isOutsideOpenTreeContextMenu(ev)) {
        if (isContextMenuTriggerButton(ev)) return;
        closeTreeContextMenu();
        treeCtxSwallowPhase = "pointerdown";
        treeCtxSwallowOrigin = resolveEventElement(ev);
        scheduleTreeCtxSwallowClear(500);
        consumeEvent(ev, false);
        return;
      }
      if (treeCtxSwallowPhase !== "idle") {
        clearTreeCtxSwallow();
      }
    },
    true,
  );

  captureHost.addEventListener(
    "mousedown",
    (ev) => {
      if (treeCtxSwallowPhase === "pointerdown" && !isContextMenuTriggerButton(ev)) {
        treeCtxSwallowPhase = "mousedown";
        scheduleTreeCtxSwallowClear(500);
        consumeEvent(ev, true);
        return;
      }
      if (isOutsideOpenTreeContextMenu(ev)) {
        if (isContextMenuTriggerButton(ev)) {
          // Keep `#ks-tree-context-backdrop` mounted so the immediately following
          // `contextmenu` event can probe `elementFromPoint` underneath it.
          if (resolveEventElement(ev)?.id !== "ks-tree-context-backdrop") {
            closeTreeContextMenu();
          }
          clearTreeCtxSwallow();
          consumeEvent(ev, false);
          return;
        }
        closeTreeContextMenu();
        treeCtxSwallowPhase = "mousedown";
        treeCtxSwallowOrigin = resolveEventElement(ev);
        scheduleTreeCtxSwallowClear(500);
        consumeEvent(ev, true);
        return;
      }
      if (treeCtxSwallowPhase !== "idle") {
        clearTreeCtxSwallow();
      }
    },
    true,
  );

  captureHost.addEventListener(
    "pointerup",
    (ev) => {
      if (
        (treeCtxSwallowPhase === "pointerdown" || treeCtxSwallowPhase === "mousedown") &&
        !isContextMenuTriggerButton(ev)
      ) {
        consumeEvent(ev, false);
      }
    },
    true,
  );

  captureHost.addEventListener(
    "mouseup",
    (ev) => {
      if (
        (treeCtxSwallowPhase === "pointerdown" || treeCtxSwallowPhase === "mousedown") &&
        !isContextMenuTriggerButton(ev)
      ) {
        treeCtxSwallowPhase = "mouseup";
        scheduleTreeCtxSwallowClear(0);
        consumeEvent(ev, true);
      }
    },
    true,
  );

  captureHost.addEventListener(
    "click",
    (ev) => {
      if (isContextMenuTriggerButton(ev)) return;
      if (isOutsideOpenTreeContextMenu(ev)) {
        closeTreeContextMenu();
        clearTreeCtxSwallow();
        consumeEvent(ev, true);
        return;
      }
      if (treeCtxSwallowPhase !== "idle") {
        const prevPhase = treeCtxSwallowPhase;
        const origin = treeCtxSwallowOrigin;
        clearTreeCtxSwallow();
        if (
          isRelatedClickTarget(ev, origin) ||
          (prevPhase === "mouseup" && origin?.id === "ks-tree-context-backdrop")
        ) {
          consumeEvent(ev, true);
        }
      }
    },
    true,
  );

  captureHost.addEventListener(
    "auxclick",
    (ev) => {
      // Right-click release fires `auxclick(button: 2)` on macOS/Chromium/WebKit right after
      // `contextmenu` opens `#ks-tree-context-menu`; never close the menu on it.
      if (isContextMenuTriggerButton(ev)) return;
      if (treeCtxSwallowPhase !== "idle") {
        const prevPhase = treeCtxSwallowPhase;
        const origin = treeCtxSwallowOrigin;
        clearTreeCtxSwallow();
        if (
          isRelatedClickTarget(ev, origin) ||
          (prevPhase === "mouseup" && origin?.id === "ks-tree-context-backdrop")
        ) {
          consumeEvent(ev, true);
        }
      }
    },
    true,
  );

  captureHost.addEventListener("contextmenu", clearTreeCtxSwallow, true);
  if (typeof window !== "undefined") {
    window.addEventListener("blur", clearTreeCtxSwallow);
  }

  document.addEventListener(
    "mousedown",
    (ev) => {
      const target = resolveEventElement(ev);
      if (isTreeContextMenuOpen()) {
        const menuEl = document.getElementById("ks-tree-context-menu");
        if (!eventTargetsElement(ev, menuEl) && !treeContextMenuContains(target)) {
          closeTreeContextMenu();
        }
      }
      if (isOpenTargetMenuOpen()) {
        const openTargetEl = document.getElementById("ks-open-target-portal");
        if (!eventTargetsElement(ev, openTargetEl) && !openTargetMenuContains(target)) {
          closeOpenTargetMenu();
        }
      }
      if (isSourceExtractConfirmPopoverOpen()) {
        const popEl = document.getElementById("source-extract-confirm-popover");
        const clickedExtractTrigger = target?.closest(
          '[data-tree-quick="extract-source"], [data-tree-quick="batch-extract"]',
        );
        if (target && !eventTargetsElement(ev, popEl) && !clickedExtractTrigger) {
          closeSourceExtractConfirmPopover("close");
        }
      }
      if (isAgentQuickConfirmPopoverOpen()) {
        const popEl = document.getElementById("agent-quick-confirm-popover");
        const clickedQuickTrigger = target?.closest(
          '[data-quick-local-enable], [data-onboard], [data-canvas-preview], [data-chip-kind="confirm_onboard_execute"]',
        );
        if (target && !eventTargetsElement(ev, popEl) && !clickedQuickTrigger) {
          closeAgentQuickConfirmPopover("close");
        }
      }
      if (wb.whatIfConfirmPopoverState.isOpen) {
        const popEl = document.getElementById("whatif-confirm-popover");
        const clickedTrigger = target?.closest("[data-whatif-promote], [data-whatif-discard]");
        if (target && !eventTargetsElement(ev, popEl) && !clickedTrigger) {
          closeWhatIfConfirmPopover("dismiss");
        }
      }
      if (!wb.bottomDockOpenState.isOpen && !wb.bottomDockOpenState.pinnedByClick) return;
      if (target && (isInReactPortal(target) || target.closest("#agent-guide-controls"))) return;
      const aeonDockEl = document.getElementById("aeon-scrubber-dock");
      if (eventTargetsElement(ev, aeonDockEl)) {
        return;
      }
      if (isTimelineMoreMenuOpen()) {
        closeTimelineMoreMenu();
        return;
      }
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_outside");
    },
    true,
  );

  // Prevent accidental HTML5 ghost-element drags on icons, avatars and chrome links while keeping
  // native text/selection drags inside inputs and the CodeMirror editor.
  document.addEventListener("dragstart", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (
      target?.closest?.(
        '[draggable="true"], input, textarea, .cm-editor, [contenteditable="true"]',
      )
    ) {
      return;
    }
    ev.preventDefault();
  });

  // Suppress the native WebView right-click menu (Reload/Back/Forward) on app chrome while
  // preserving native Cut/Copy/Paste in editable inputs, CodeMirror content, and active selections.
  document.addEventListener("contextmenu", (ev) => {
    if (ev.defaultPrevented) return;
    if (shouldAllowNativeContextMenu(ev)) return;
    ev.preventDefault();
  });
}

/** Global keyboard shortcuts: plugin shortcuts, Cmd+K / Cmd+J, Cmd+\, Cmd+=/-/0 (zoom & fit) and layered Esc. */
export function wireGlobalShortcuts(): void {
  wireAgentAreaFocusTracking();
  wireAgentGuideInput(document);
  const canvasHelpBtn = document.getElementById("canvas-help-btn");
  const canvasHelpPopover = document.getElementById("canvas-help-popover");
  window.addEventListener("keydown", (ev) => {
    // A key the focused widget already handled is not also a shortcut: CodeMirror calls
    // `preventDefault()` when its keymap runs (Esc closing autocomplete, `Shift-Mod-k`), so one
    // press acts once (frontend-and-canvas.md §4 rule 4).
    if (ev.defaultPrevented || isImeKey(ev)) return;
    // Base UI dismisses only the top settings layer and runs the unsaved changes guard.
    if (ev.key === "Escape" && dialogStore.getState().settings.open) return;
    if (ev.key !== "Escape" && isModalOpen()) return;
    if (wb.pluginHost && (ev.metaKey || ev.ctrlKey || ev.altKey) && wb.pluginHost.matchAndExecuteShortcut(ev)) {
      ev.preventDefault();
      return;
    }
    const mod = ev.metaKey || ev.ctrlKey;
    const zoomAction = classifyAppZoomShortcut(ev);
    if (zoomAction === "in" || zoomAction === "out") {
      ev.preventDefault();
      stepAppZoom(zoomAction, { notifyToast: true });
    } else if (zoomAction === "reset") {
      const targetEl = ev.target as HTMLElement | null;
      const inTextInput = Boolean(targetEl?.closest?.("input, textarea, .cm-editor"));
      const isAppZoomed = Math.abs(getAppZoomFactor() - APP_ZOOM_DEFAULT) > 1e-4;
      if (isAppZoomed) {
        ev.preventDefault();
        resetAppZoom({ notifyToast: true });
      } else if (wb.activeStageMode === "canvas" && !inTextInput) {
        ev.preventDefault();
        takeOverAgentGuide();
        revealOnCanvas({ kind: "fit" });
      } else {
        ev.preventDefault();
        resetAppZoom({ notifyToast: true });
      }
    } else if (mod && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      // `Cmd+K` toggles (mirrors `#cmd-k-trigger-btn`): a second press must dismiss the panel,
      // never leave it stuck open with no keyboard way out.
      toggleAgentPanel();
    } else if (mod && ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "j") {
      ev.preventDefault();
      openQuickCapture();
    } else if (mod && ev.key.toLowerCase() === "j") {
      ev.preventDefault();
      toggleAgentPanel();
    } else if (mod && ev.key === "\\") {
      ev.preventDefault();
      takeOverAgentGuide();
      if (wb.activeStageMode === "canvas") {
        setRightPanelView("agent");
        setStageMode("preview");
      } else {
        setStageMode("canvas");
      }
    } else if (
      mod &&
      !ev.shiftKey &&
      !ev.altKey &&
      ev.key.toLowerCase() === "a" &&
      !(ev.target as HTMLElement | null)?.closest?.(
        'input, textarea, .cm-editor, [contenteditable="true"]',
      )
    ) {
      ev.preventDefault();
    } else if (
      ev.altKey &&
      !mod &&
      ev.key === "ArrowLeft" &&
      (agentGuideStore.getState().origin || hasJumpReturnForActiveView()) &&
      !(ev.target as HTMLElement | null)?.closest('input, textarea, .cm-editor, [contenteditable="true"]')
    ) {
      ev.preventDefault();
      if (agentGuideStore.getState().origin) void returnFromAgentGuide();
      else void popJumpReturnPoint();
    } else if (
      !mod &&
      !ev.altKey &&
      wb.bottomDockOpenState.isOpen &&
      wb.activeBottomDockTab === "timeline" &&
      (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || (ev.key === "0" && !ev.shiftKey && wb.timelineZoom > 1.015)) &&
      !(ev.target as HTMLElement | null)?.closest?.(
        'input, textarea, select, .cm-editor, [contenteditable="true"]',
      )
    ) {
      ev.preventDefault();
      takeOverAgentGuide();
      if (ev.key === "0") {
        resetTimelineViewportZoom();
      } else {
        stepTimelineBy(ev.key === "ArrowLeft" ? -1 : 1, ev.shiftKey, false);
      }
    } else if (!isAgentConversationMenuOpen() && tryFocusAgentComposerOnKey(ev)) {
      return;
    } else if (ev.key === "Escape") {
      hideSidebarHoverTooltip();
      if (isCustomSelectOpen()) {
        closeActiveCustomSelect();
        return;
      }
      if (isOpenTargetMenuOpen()) {
        closeOpenTargetMenu();
        return;
      }
      if (isTreeContextMenuOpen()) {
        closeTreeContextMenu();
        return;
      }
      if (dismissAgentModelMenu()) {
        ev.preventDefault();
        document.getElementById("agent-model-pill")?.focus({ preventScroll: true });
        return;
      }
      if (isAgentConversationMenuOpen()) {
        closeAgentConversationMenu();
        return;
      }
      if (isSourceExtractConfirmPopoverOpen()) {
        closeSourceExtractConfirmPopover("cancel");
        return;
      }
      if (isAgentQuickConfirmPopoverOpen()) {
        closeAgentQuickConfirmPopover("cancel");
        return;
      }
      if (wb.whatIfConfirmPopoverState.isOpen) {
        closeWhatIfConfirmPopover("dismiss");
        return;
      }
      if (isTimelineMoreMenuOpen()) {
        closeTimelineMoreMenu();
        return;
      }
      if (wb.bottomDockOpenState.isOpen) {
        clearBottomDockHoverCloseTimer();
        applyBottomDockOpenState("dismiss");
        return;
      }
      if (canvasHelpPopover?.classList.contains("open")) {
        canvasHelpPopover.classList.remove("open");
        canvasHelpBtn?.classList.remove("active");
        return;
      }
      if (closeAllKsModals()) {
        return;
      }
      if (hooks.dismissFirstRunOnboarding()) {
        return;
      }
      if (
        wb.activeStageMode === "canvas" &&
        wb.canvasDrawerState === "expanded" &&
        (wb.rightDrawerState.hoverOpen || wb.rightDrawerState.expandMode === "temporary")
      ) {
        closeRightDrawer();
        return;
      }
      wb.hoveredEntityName = null;
      if (wb.selectedNodeIds.size > 0 || wb.focusedNodeId !== null) {
        takeOverAgentGuide();
        syncCanvasSelectionState(
          applyCanvasNodeSelection(getCurrentCanvasSelectionState(), null, false),
        );
        renderSourceAndProvenanceBar();
        renderAgentContextBar();
        return;
      }
      const optimisticEntity = sidebarStore.getState().optimisticHighlightedEntity;
      const activeHighlightedEntity =
        optimisticEntity !== undefined ? optimisticEntity : (wb.SNAP?.highlighted_entity ?? null);
      if (activeHighlightedEntity) {
        takeOverAgentGuide();
        setOptimisticHighlightedEntity(null);
        void callIpc("highlight_entity_thread", { entity_name: null });
        renderAgentContextBar();
      }
    }
  });
}
