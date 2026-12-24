// Opening, toggling and focusing the agent panel.
import { getAgentComposerInput, showToast } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import type { RightDrawerExpandMode } from "../drawer/drawerModel.ts";
import { closeRightDrawer, expandRightDrawer } from "../drawer/rightDrawer.ts";
import { autosizeAgentComposer, onAgentComposerInput } from "./agentComposer.ts";
import { classifyAgentQuickFocusKey } from "./agentComposerModel.ts";
import { isAgentPanelVisible } from "./agentContext.ts";
import { captureScope, captureStore } from "./captureStore.ts";
import { t } from "../core/i18n.ts";

const EDITABLE_TARGET_SELECTOR =
  'input, textarea, select, .cm-editor, [contenteditable="true"]';
const INTERACTIVE_CONTROL_SELECTOR =
  'button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"]';

let documentMousedownTracked = false;
let trackedAgentPanelEl: Element | null = null;
let pointerInsideAgentArea = false;
let lastPointerDownInAgentArea = false;

function isElementInsideAgentRegion(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest("#agent-panel-view")) return true;
  if (wb.rightPanelView === "agent" && el.closest("#ks-editor-pane")) return true;
  return false;
}

/** Tracks whether the pointer is currently in or last clicked inside the Agent region (for docked mode). */
export function wireAgentAreaFocusTracking(): void {
  if (typeof document === "undefined") return;
  const panelEl = document.getElementById("agent-panel-view");
  if (panelEl && panelEl !== trackedAgentPanelEl) {
    trackedAgentPanelEl = panelEl;
    panelEl.addEventListener("pointerenter", () => {
      pointerInsideAgentArea = true;
    });
    panelEl.addEventListener("pointerleave", () => {
      pointerInsideAgentArea = false;
    });
  }
  if (!documentMousedownTracked) {
    documentMousedownTracked = true;
    document.addEventListener(
      "mousedown",
      (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        lastPointerDownInAgentArea = isElementInsideAgentRegion(target);
      },
      true,
    );
  }
}

export function resetAgentAreaFocusTrackingForTest(): void {
  trackedAgentPanelEl = null;
  pointerInsideAgentArea = false;
  lastPointerDownInAgentArea = false;
}

function isBlockingOverlayOpen(): boolean {
  if (typeof document === "undefined") return false;
  if (wb.SNAP && wb.SNAP.has_active_project === false) return true;
  const onboardingEl = document.getElementById("ks-first-run-onboarding");
  if (onboardingEl?.getAttribute("data-open") === "true") {
    return true;
  }
  const modelSwitcherEl = document.getElementById("agent-model-switcher-popover");
  if (modelSwitcherEl?.classList.contains("open")) {
    return true;
  }
  const quickConfirmEl = document.getElementById("agent-quick-confirm-popover");
  if (quickConfirmEl?.getAttribute("data-confirm-open") === "true") {
    return true;
  }
  const extractConfirmEl = document.getElementById("source-extract-confirm-popover");
  if (extractConfirmEl?.getAttribute("data-confirm-open") === "true") {
    return true;
  }
  return false;
}

function isKeyEventInAgentArea(targetEl: Element | null): boolean {
  if (typeof document === "undefined") return false;
  const panelEl = document.getElementById("agent-panel-view");
  if (!panelEl) return false;
  if (isElementInsideAgentRegion(targetEl)) return true;

  // Full-stage Chat mode (`preview` + `agent`): the Agent view owns the stage unless focus is in
  // the left sidebar, ribbon, or a portal popup.
  if (wb.activeStageMode === "preview" && wb.rightPanelView === "agent") {
    if (!targetEl || targetEl === document.body || targetEl === document.documentElement) {
      return true;
    }
    return !targetEl.closest("#ks-sidebar, #ks-ribbon, #ks-react-portal");
  }

  // Docked Canvas drawer mode: unfocusable clicks/hovers inside `#agent-panel-view` leave focus on
  // `document.body`, so use tracked pointer presence / last-click region to avoid hijacking canvas keys.
  const onBodyFallback =
    !targetEl || targetEl === document.body || targetEl === document.documentElement;
  if (!onBodyFallback) return false;
  let hovered = false;
  try {
    hovered = typeof panelEl.matches === "function" && panelEl.matches(":hover");
  } catch {
    hovered = false;
  }
  return pointerInsideAgentArea || lastPointerDownInAgentArea || hovered;
}

/**
 * Handles plain `Enter` or `/` pressed inside the visible Agent area: focuses `#agent-composer-input`,
 * and when `/` is pressed on an empty composer, inserts `/` and opens the slash-command popover.
 */
export function tryFocusAgentComposerOnKey(ev: KeyboardEvent): boolean {
  if (typeof document === "undefined") return false;
  if (!isAgentPanelVisible() || isBlockingOverlayOpen()) return false;
  if (captureStore.getState().scope === captureScope(wb.SNAP)) return false;

  const panelEl = document.getElementById("agent-panel-view");
  if (!panelEl || panelEl.getAttribute("data-byok-ready") === "false" || panelEl.querySelector("#canvas-note-review:not(:empty)")) {
    return false;
  }

  const input = getAgentComposerInput();
  if (!input || input.disabled || document.activeElement === input) return false;

  const rawTarget =
    ev.target instanceof Element
      ? ev.target
      : document.activeElement instanceof Element
        ? document.activeElement
        : null;
  if (!isKeyEventInAgentArea(rawTarget)) return false;

  const action = classifyAgentQuickFocusKey({
    key: ev.key,
    code: ev.code,
    metaKey: ev.metaKey,
    ctrlKey: ev.ctrlKey,
    altKey: ev.altKey,
    shiftKey: ev.shiftKey,
    isComposing: ev.isComposing,
    inEditableTarget: Boolean(rawTarget?.closest(EDITABLE_TARGET_SELECTOR)),
    inInteractiveControl: Boolean(rawTarget?.closest(INTERACTIVE_CONTROL_SELECTOR)),
  });
  if (!action) return false;

  ev.preventDefault();
  if (action === "slash" && input.value.length === 0) {
    input.value = "/";
    input.focus({ preventScroll: true });
    input.setSelectionRange(1, 1);
    onAgentComposerInput();
  } else {
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
    autosizeAgentComposer(input, true);
  }
  return true;
}

export function openQuickCapture() {
  if (isBlockingOverlayOpen() || !wb.SNAP) return;
  if (wb.SNAP.active_branch_id !== "main" || wb.SNAP.read_only_newer_format) {
    showToast(t("capture.locked"), "INFO");
    return;
  }
  const scope = captureScope(wb.SNAP);
  expandRightDrawer({ view: "agent" });
  captureStore.setState({ scope });
  // Repeated shortcut presses should focus an already mounted note without clearing it.
  document.getElementById("capture-input")?.focus({ preventScroll: true });
}

export function openAgentPanel(
  opts: { prefill?: string; mode?: RightDrawerExpandMode } = {},
) {
  expandRightDrawer({ view: "agent", mode: opts.mode });
  requestAnimationFrame(() => {
    const input = getAgentComposerInput();
    if (input) {
      if (opts.prefill !== undefined) {
        input.value = opts.prefill;
        onAgentComposerInput();
      }
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });
}

export function toggleAgentPanel() {
  if (isAgentPanelVisible()) {
    closeRightDrawer({ exitPreviewToCanvas: true });
  } else {
    openAgentPanel();
  }
}
