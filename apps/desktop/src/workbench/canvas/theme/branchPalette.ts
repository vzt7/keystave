// What-if branch colors of a canvas theme. The host resolves `branch.palette` into swatches
// (`docs/standards/schemas-and-modes.md` §6.3); this expands them into the HUD's branch palette specs.
import type { WhatIfBranchPaletteSpec } from "../../../diffAndWhatIf.ts";
import { hexToRgbaString } from "./themeColor.ts";
import type { CanvasThemeManifest } from "./themeTypes.ts";

const specsByTheme = new WeakMap<CanvasThemeManifest, readonly WhatIfBranchPaletteSpec[]>();

/** The theme's branch palette in assignment order (empty for a manifest without one). */
export function themeBranchPalette(theme: CanvasThemeManifest): readonly WhatIfBranchPaletteSpec[] {
  let specs = specsByTheme.get(theme);
  if (!specs) {
    specs = (theme.branch_palette ?? []).map((swatch, index) => ({
      id: `branch-${index + 1}`,
      accentHex: swatch.accent,
      textHex: swatch.text,
      badgeBg: hexToRgbaString(swatch.accent, 0.2),
      badgeBorder: hexToRgbaString(swatch.accent, 0.48),
      laneFill: hexToRgbaString(swatch.accent, 0.055),
      laneBorder: hexToRgbaString(swatch.accent, 0.34),
      cardSurfaceTint: swatch.surface_tint,
      cardHeaderTint: swatch.header_tint,
    }));
    specsByTheme.set(theme, specs);
  }
  return specs;
}
