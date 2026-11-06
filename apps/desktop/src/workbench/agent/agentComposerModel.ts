// Pure sizing rules for the agent composer (`#agent-composer-input`).

/** One line at rest. */
export const COMPOSER_MIN_PX = 22;
/** About three lines while focused, so there is room to write before the box grows further. */
export const COMPOSER_FOCUSED_MIN_PX = 64;
/** Past this the textarea scrolls. Matches `max-height` in agent.css. */
export const COMPOSER_MAX_PX = 168;

/** The textarea's height for `contentPx` of text: at least the floor (taller while focused), at most the cap. */
export function composerTargetHeight(contentPx: number, focused: boolean): number {
  const floor = focused ? COMPOSER_FOCUSED_MIN_PX : COMPOSER_MIN_PX;
  const content = Number.isFinite(contentPx) ? Math.ceil(contentPx) : 0;
  return Math.min(COMPOSER_MAX_PX, Math.max(floor, content));
}
