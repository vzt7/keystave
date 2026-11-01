// Built-in `backdrop2d` style modules (`docs/modules/canvas-themes.md` §5.1): data presets for the 2D
// canvas grid that `drawScreenBackdrop` reads. The colors are the theme's `canvas.ground` and `canvas.grid`.
import type { Backdrop2dStyle, Backdrop2dStyleModule } from "../../canvasStyleTypes.ts";
import { blendStyle } from "./styleBlend.ts";

export const BUILTIN_BACKDROP2D_STYLE_MODULES: readonly Backdrop2dStyleModule[] = [
  // World-locked dot matrix (every built-in theme)
  { id: "dots", slot: "backdrop2d", style: { pattern: "dots", spacing: 22, size: 1.2 } },
  // Hairline graph-paper grid at twice the dot pitch
  { id: "lines", slot: "backdrop2d", style: { pattern: "lines", spacing: 44, size: 0.8 } },
  // Plain ground, no grid
  { id: "plain", slot: "backdrop2d", style: { pattern: "none", spacing: 22, size: 1.2 } },
];

/** `from` blended towards `to` for a theme cross-dissolve; the pattern flips halfway. */
export function blendBackdrop2dStyle(from: Backdrop2dStyle, to: Backdrop2dStyle, mix: number): Backdrop2dStyle {
  return blendStyle(from, to, mix);
}
