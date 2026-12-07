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
