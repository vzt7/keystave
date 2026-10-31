// Lookup of canvas themes by id. Every theme id the HUD knows about comes from here: the built-ins
// until the first snapshot, then the host's catalog (built-ins plus the vault's `.keystave/themes/`).
import { NODE_MESH_FAMILY_IDS } from "../../../meshes3d.ts";
import { SDF_WORLD_IDS } from "../../../sdfStudioRenderer.ts";
import { BUILTIN_CANVAS_THEMES } from "./builtinThemes.generated.ts";
import {
  type CanvasThemeCatalogSnapshot,
  type CanvasThemeDiagnostic,
  type CanvasThemeManifest,
  type CanvasThemeModules,
  TERRITORY_PROPS_IDS,
} from "./themeTypes.ts";

export const DEFAULT_CANVAS_THEME_ID = BUILTIN_CANVAS_THEMES[0].id;

const KNOWN_MODULES: { readonly [Slot in keyof CanvasThemeModules]: readonly string[] } = {
  sdf_world: SDF_WORLD_IDS,
  mesh_family: NODE_MESH_FAMILY_IDS,
  territory_props: TERRITORY_PROPS_IDS,
};

let catalogThemes: readonly CanvasThemeManifest[] = BUILTIN_CANVAS_THEMES;
let catalogDiagnostics: readonly CanvasThemeDiagnostic[] = [];
let catalogRevision = "";

/** The theme with this id, or the default theme for an unknown or missing id. */
export function getCanvasTheme(id: string | null | undefined): CanvasThemeManifest {
  return (
    catalogThemes.find((theme) => theme.id === id) ??
    catalogThemes.find((theme) => theme.id === DEFAULT_CANVAS_THEME_ID) ??
    BUILTIN_CANVAS_THEMES[0]
  );
}

/** All themes in toolbar and cycle order. */
export function listCanvasThemes(): readonly CanvasThemeManifest[] {
  return catalogThemes;
}

/** Load diagnostics from the host plus module ids this HUD does not have. */
export function getCanvasThemeDiagnostics(): readonly CanvasThemeDiagnostic[] {
  return catalogDiagnostics;
}

/** The theme after `currentId` in cycle order; an unknown id cycles to the first theme. */
export function nextCanvasThemeId(currentId: string | null | undefined): string {
  const themes = listCanvasThemes();
  const index = themes.findIndex((theme) => theme.id === currentId);
  return themes[(index + 1) % themes.length].id;
}

/**
 * Installs the snapshot's `canvas_theme_catalog`. A module id this HUD does not have falls back to
 * the default theme's module and adds a warning. Returns `false` when the revision is unchanged.
 */
export function applyCanvasThemeCatalog(catalog: CanvasThemeCatalogSnapshot | null | undefined): boolean {
  if (!catalog || !Array.isArray(catalog.themes) || catalog.themes.length === 0) return false;
  if (catalog.revision === catalogRevision) return false;
  const fallbackModules = (
    catalog.themes.find((theme) => theme.id === DEFAULT_CANVAS_THEME_ID) ?? BUILTIN_CANVAS_THEMES[0]
  ).modules;
  const hudDiagnostics: CanvasThemeDiagnostic[] = [];
  catalogThemes = catalog.themes.map((theme) => {
    const modules = { ...theme.modules };
    for (const slot of Object.keys(KNOWN_MODULES) as Array<keyof CanvasThemeModules>) {
      if (KNOWN_MODULES[slot].includes(modules[slot])) continue;
      hudDiagnostics.push({
        theme_id: theme.id,
        file: "",
        level: "warning",
        message: `module \`${slot}: ${modules[slot]}\` is not available in this build; using \`${fallbackModules[slot]}\``,
      });
      Object.assign(modules, { [slot]: fallbackModules[slot] });
    }
    return { ...theme, modules };
  });
  catalogDiagnostics = [...(catalog.diagnostics ?? []), ...hudDiagnostics];
  catalogRevision = catalog.revision;
  return true;
}
