// Lookup of canvas themes by id. Every theme id the HUD knows about comes from here.
import { BUILTIN_CANVAS_THEMES } from "./builtinThemes.ts";
import type { CanvasThemeManifest } from "./themeTypes.ts";

export const DEFAULT_CANVAS_THEME_ID = BUILTIN_CANVAS_THEMES[0].id;

const themesById = new Map(BUILTIN_CANVAS_THEMES.map((theme) => [theme.id, theme]));

/** The theme with this id, or the default theme for an unknown or missing id. */
export function getCanvasTheme(id: string | null | undefined): CanvasThemeManifest {
  return themesById.get(id ?? "") ?? themesById.get(DEFAULT_CANVAS_THEME_ID)!;
}

/** All themes in toolbar and cycle order. */
export function listCanvasThemes(): readonly CanvasThemeManifest[] {
  return BUILTIN_CANVAS_THEMES;
}

/** The theme after `currentId` in cycle order; an unknown id cycles to the first theme. */
export function nextCanvasThemeId(currentId: string | null | undefined): string {
  const themes = listCanvasThemes();
  const index = themes.findIndex((theme) => theme.id === currentId);
  return themes[(index + 1) % themes.length].id;
}
