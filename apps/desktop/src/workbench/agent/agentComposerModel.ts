// Pure sizing rules for the agent composer (`#agent-composer-input`).

/** One line at rest. */
export const COMPOSER_MIN_PX = 22;
/** About three lines while focused, so there is room to write before the box grows further. */
export const COMPOSER_FOCUSED_MIN_PX = 64;
/** Past this the textarea scrolls. Matches `max-height` in agent.css. */
export const COMPOSER_MAX_PX = 168;

/**
 * Whether the composer stays open to about three lines: while it has focus, and also after blur
 * while it holds a draft, so clicking elsewhere does not fold text the user is still writing.
 */
export function composerShouldExpand(focused: boolean, value: string): boolean {
  return focused || value.trim().length > 0;
}

/** The textarea's height for `contentPx` of text: at least the floor (taller while expanded), at most the cap. */
export function composerTargetHeight(contentPx: number, expanded: boolean): number {
  const floor = expanded ? COMPOSER_FOCUSED_MIN_PX : COMPOSER_MIN_PX;
  const content = Number.isFinite(contentPx) ? Math.ceil(contentPx) : 0;
  return Math.min(COMPOSER_MAX_PX, Math.max(floor, content));
}

/**
 * Resolves the effective text height from the offscreen mirror and live textarea overflow.
 * When shrinking, `scrollHeight === clientHeight`, so `realOverflow` stays 0 and smooth
 * collapse is preserved; when live content genuinely overflows, `realOverflow` prevents clipping.
 */
export function resolveComposerContentHeight(
  measuredPx: number,
  scrollHeightPx = 0,
  clientHeightPx = 0,
): number {
  const measured = Number.isFinite(measuredPx) && measuredPx > 0 ? measuredPx : 0;
  const realOverflow =
    Number.isFinite(scrollHeightPx) &&
    Number.isFinite(clientHeightPx) &&
    scrollHeightPx > clientHeightPx
      ? scrollHeightPx
      : 0;
  return Math.max(measured, realOverflow);
}

/**
 * Whether `#agent-composer-input` needs `overflow-y: auto` for `contentPx` and `targetPx`
 * (capped at `COMPOSER_MAX_PX` or genuinely overflowing its rendered box).
 */
export function composerShouldScroll(
  contentPx: number,
  targetPx: number,
  scrollHeightPx = 0,
  clientHeightPx = 0,
): boolean {
  if (Number.isFinite(targetPx) && targetPx >= COMPOSER_MAX_PX) {
    return true;
  }
  if (Number.isFinite(contentPx) && Number.isFinite(targetPx) && Math.ceil(contentPx) > targetPx) {
    return true;
  }
  if (
    Number.isFinite(scrollHeightPx) &&
    Number.isFinite(clientHeightPx) &&
    Number.isFinite(targetPx) &&
    scrollHeightPx > Math.max(targetPx, clientHeightPx) + 1
  ) {
    return true;
  }
  return false;
}

export interface PopoverScrollTargetInput {
  scrollTop: number;
  clientHeight: number;
  itemTop: number;
  itemHeight: number;
  isFirst?: boolean;
  paddingTopPx?: number;
  paddingBottomPx?: number;
}

/**
 * Computes the next `scrollTop` so the active popover item sits comfortably inside the scrollable
 * viewport (accounting for container vertical padding and never pushing an oversized item's top
 * above view). Selecting the first item always resets to `0` so the popover header stays visible.
 */
export function computePopoverScrollTop(input: PopoverScrollTargetInput): number {
  const currentScrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0;
  if (
    !Number.isFinite(input.clientHeight) ||
    !Number.isFinite(input.itemTop) ||
    !Number.isFinite(input.itemHeight) ||
    input.clientHeight <= 0 ||
    input.itemHeight <= 0
  ) {
    return currentScrollTop;
  }
  if (input.isFirst) {
    return 0;
  }

  const maxPad = Math.floor(input.clientHeight / 4);
  const rawPadTop = Number.isFinite(input.paddingTopPx) ? (input.paddingTopPx as number) : 4;
  const rawPadBottom = Number.isFinite(input.paddingBottomPx)
    ? (input.paddingBottomPx as number)
    : 4;
  const padTop = Math.min(maxPad, Math.max(0, rawPadTop));
  const padBottom = Math.min(maxPad, Math.max(0, rawPadBottom));

  const itemBottom = input.itemTop + input.itemHeight;
  const visibleTop = currentScrollTop + padTop;
  const visibleBottom = currentScrollTop + input.clientHeight - padBottom;

  if (input.itemTop < visibleTop) {
    return Math.max(0, input.itemTop - padTop);
  }
  if (itemBottom > visibleBottom) {
    return Math.max(
      0,
      Math.min(input.itemTop - padTop, itemBottom - input.clientHeight + padBottom),
    );
  }
  return currentScrollTop;
}

export type AgentQuickFocusAction = "focus" | "slash";

/**
 * Classifies plain `Enter` or `/` pressed in the Agent area while the composer is unfocused.
 * - Ignores modifier chords, IME composition, and any editable input/editor target.
 * - `Enter` never hijacks focus from a focused button/link/summary interactive control.
 * - `/` focuses the composer (and starts a slash command when empty) even if a non-editable button had focus.
 */
export function classifyAgentQuickFocusKey(input: {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  inEditableTarget: boolean;
  inInteractiveControl: boolean;
}): AgentQuickFocusAction | null {
  if (input.metaKey || input.ctrlKey || input.altKey || input.isComposing) {
    return null;
  }
  if (input.inEditableTarget) {
    return null;
  }
  if (input.key === "Enter" && !input.shiftKey) {
    return input.inInteractiveControl ? null : "focus";
  }
  if (
    !input.shiftKey &&
    (input.key === "/" || input.code === "Slash" || input.code === "NumpadDivide")
  ) {
    return "slash";
  }
  return null;
}
