// Built-in `card` style modules (`docs/modules/canvas-engine.md` §5.1): data presets for the 2D node card
// frame that `nodeCards2d.ts` reads. The colors are the theme's `surface.card` / `surface.cardRaised`.
import type { CardStyle, CardStyleModule } from "../../canvasStyleTypes.ts";
import { blendStyle } from "./styleBlend.ts";

export const BUILTIN_CARD_STYLE_MODULES: readonly CardStyleModule[] = [
  // Solid Obsidian card with a raised category band (every built-in theme)
  { id: "obsidian", slot: "card", style: { radius: 7.5, bodyAlpha: 1, borderAlpha: 0.11, headerBand: 1 } },
  // See-through outline card: the ground shows through, a firmer border, no band
  { id: "outline", slot: "card", style: { radius: 4, bodyAlpha: 0.55, borderAlpha: 0.22, headerBand: 0 } },
];

/** `from` blended towards `to` for a theme cross-dissolve. */
export function blendCardStyle(from: CardStyle, to: CardStyle, mix: number): CardStyle {
  return blendStyle(from, to, mix);
}
