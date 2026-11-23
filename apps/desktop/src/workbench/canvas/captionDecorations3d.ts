// Plugin `canvas.decorator` marks on 3D caption pills (`docs/standards/frontend-and-canvas.md` §4).
//
// In 3D a decorator never draws at the sculpture's base, where a ring already means `stale`: its ring
// becomes the caption pill's border and its badge a small pill after the title. A dashed ring stays
// solid, since dashes mean negative relations and what-if branches on the canvas.
import type { CanvasNodeDecoratorResult } from "../../plugins/pluginContracts.ts";
import type { NodeSpatialLayout } from "../core/types.ts";

/** Badges a 3D caption shows at most; further decorators still reach the detail card. */
export const CAPTION_3D_MAX_DECORATOR_BADGES = 2;
export const CAPTION_3D_BADGE_FONT = `600 8px "JetBrains Mono", "SF Mono", monospace`;
export const CAPTION_3D_BADGE_FONT_PX = 8;
export const CAPTION_3D_BADGE_H = 13;
export const CAPTION_3D_BADGE_RADIUS = 4;
/** Horizontal text inset inside a badge. */
export const CAPTION_3D_BADGE_PAD_X = 4;
/** Widest badge text before the atlas clips it. */
export const CAPTION_3D_BADGE_MAX_TEXT_W = 64;
const CAPTION_3D_BADGE_GAP = 4;
/** Badge color when a decorator names none (the neutral of the hub badge). */
const CAPTION_3D_BADGE_NEUTRAL_HEX = "#A1A1AA";

export interface Caption3DBadge {
  readonly text: string;
  readonly accentHex: string;
  /** Outer width, text plus padding. */
  readonly width: number;
}

export interface Caption3DDecorations {
  /** Pill border color from the first decorator with a ring, else `null`. */
  readonly ringHex: string | null;
  readonly badges: readonly Caption3DBadge[];
  /** Width the pill reserves for the badges, one gap per badge included. */
  readonly badgesWidth: number;
}

export type NodeDecoratorLookup = (node: NodeSpatialLayout) => readonly CanvasNodeDecoratorResult[];

const NO_DECORATOR_RESULTS: readonly CanvasNodeDecoratorResult[] = Object.freeze([]);

/** Lookup for passes without a plugin host. */
export const NO_NODE_DECORATORS: NodeDecoratorLookup = () => NO_DECORATOR_RESULTS;

export const NO_CAPTION_3D_DECORATIONS: Caption3DDecorations = Object.freeze({
  ringHex: null,
  badges: Object.freeze([]),
  badgesWidth: 0,
});

// The plugin host keeps one result array per node until the snapshot changes, so keying on the array
// makes a still frame measure no text and allocate nothing.
const decorationsByResults = new WeakMap<
  readonly CanvasNodeDecoratorResult[],
  Caption3DDecorations
>();

/**
 * Folds a node's decorator results into its 3D caption marks. `measureText` returns the width of a
 * badge text in `CAPTION_3D_BADGE_FONT`; it runs only when the results are new.
 */
export function resolveCaption3DDecorations(
  decorators: readonly CanvasNodeDecoratorResult[],
  measureText: (text: string) => number,
): Caption3DDecorations {
  if (decorators.length === 0) return NO_CAPTION_3D_DECORATIONS;
  const cached = decorationsByResults.get(decorators);
  if (cached) return cached;

  let ringHex: string | null = null;
  const badges: Caption3DBadge[] = [];
  let badgesWidth = 0;
  for (const dec of decorators) {
    if (ringHex === null && (dec.ring || dec.ringPulse)) {
      ringHex = dec.ring?.colorHex || dec.colorHex || null;
    }
    const text = dec.badgeText ?? dec.badge?.text;
    if (text && badges.length < CAPTION_3D_MAX_DECORATOR_BADGES) {
      const textW = Math.min(CAPTION_3D_BADGE_MAX_TEXT_W, Math.max(0, measureText(text)));
      const width = Math.ceil(textW) + CAPTION_3D_BADGE_PAD_X * 2;
      badges.push(
        Object.freeze({
          text,
          accentHex: dec.colorHex || dec.badge?.accentHex || CAPTION_3D_BADGE_NEUTRAL_HEX,
          width,
        }),
      );
      badgesWidth += width + CAPTION_3D_BADGE_GAP;
    }
  }

  const resolved: Caption3DDecorations = Object.freeze({
    ringHex,
    badges: Object.freeze(badges),
    badgesWidth,
  });
  decorationsByResults.set(decorators, resolved);
  return resolved;
}

/**
 * Lays the badges out right to left so the last one ends at `rightEdgeX`, keeping decorator order from
 * left to right, and calls `visit` with each badge's left edge.
 */
export function placeCaption3DBadges(
  decorations: Caption3DDecorations,
  rightEdgeX: number,
  visit: (badge: Caption3DBadge, x: number) => void,
): void {
  let cursor = rightEdgeX;
  for (let i = decorations.badges.length - 1; i >= 0; i -= 1) {
    const badge = decorations.badges[i]!;
    const x = cursor - badge.width;
    visit(badge, x);
    cursor = x - CAPTION_3D_BADGE_GAP;
  }
}
