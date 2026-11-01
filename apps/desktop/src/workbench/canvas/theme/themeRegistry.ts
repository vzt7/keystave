// Lookup of canvas themes by id. Every theme id the HUD knows about comes from here: the built-ins
// until the first snapshot, then the host's catalog (built-ins plus the vault's `.keystave/themes/`).
import { BUILTIN_CANVAS_THEMES } from "./builtinThemes.generated.ts";
import { checkModuleParams } from "./moduleParams.ts";
import { type CanvasStyleSlot, getCanvasStyleRevision, listCanvasStyleModuleIds } from "./styleRegistry.ts";
import type {
  CanvasThemeCatalogSnapshot,
  CanvasThemeDiagnostic,
  CanvasThemeManifest,
  CanvasThemeModules,
  CanvasThemeParam,
} from "./themeTypes.ts";

export const DEFAULT_CANVAS_THEME_ID = BUILTIN_CANVAS_THEMES[0].id;

const MODULE_SLOTS: readonly CanvasStyleSlot[] = [
  "backdrop3d",
  "territory3d",
  "sculpture3d",
  "mesh_family",
  "territory_props",
  "edge",
  "backdrop2d",
  "card",
];

/** The host's catalog as received; `null` until the first snapshot (the built-ins stand in). */
let hostCatalog: CanvasThemeCatalogSnapshot | null = null;
let catalogRevision = "";
let catalogThemes: readonly CanvasThemeManifest[] = BUILTIN_CANVAS_THEMES;
let catalogDiagnostics: readonly CanvasThemeDiagnostic[] = [];
/** Style registry revision the module checks last ran against (a plugin may add modules later). */
let checkedStyleRevision = "";

/**
 * Re-checks module ids and params whenever the style registry changed: an id this build does not have
 * falls back to the default theme's module (else the slot's first module) and drops that slot's params,
 * and params are checked against their module (`moduleParams.ts`); each adds a warning.
 */
function ensureModulesChecked() {
  const styleRevision = getCanvasStyleRevision();
  if (styleRevision === checkedStyleRevision) return;
  checkedStyleRevision = styleRevision;
  const themes = hostCatalog?.themes ?? BUILTIN_CANVAS_THEMES;
  const defaultModules = (themes.find((theme) => theme.id === DEFAULT_CANVAS_THEME_ID) ?? BUILTIN_CANVAS_THEMES[0])
    .modules;
  const hudDiagnostics: CanvasThemeDiagnostic[] = [];
  catalogThemes = themes.map((theme) => {
    const modules: Record<string, string> = { ...theme.modules };
    for (const slot of MODULE_SLOTS) {
      const known = listCanvasStyleModuleIds(slot);
      if (known.includes(modules[slot])) continue;
      const fallback = known.includes(defaultModules[slot]) ? defaultModules[slot] : known[0];
      hudDiagnostics.push({
        theme_id: theme.id,
        file: "",
        level: "warning",
        message: `module \`${slot}: ${modules[slot]}\` is not available in this build; using \`${fallback}\``,
      });
      modules[slot] = fallback;
    }
    const moduleParams: Record<string, Readonly<Record<string, CanvasThemeParam>>> = {};
    for (const [slot, params] of Object.entries(theme.module_params ?? {})) {
      const known = MODULE_SLOTS.find((candidate) => candidate === slot);
      if (!known || modules[known] !== theme.modules[known]) {
        hudDiagnostics.push({
          theme_id: theme.id,
          file: "",
          level: "warning",
          message: `params for \`${slot}\` were ignored: the module they were written for is not available`,
        });
        continue;
      }
      const checked = checkModuleParams(theme.id, known, modules[known], params, hudDiagnostics);
      if (Object.keys(checked).length > 0) moduleParams[known] = checked;
    }
    return { ...theme, modules: modules as unknown as CanvasThemeModules, module_params: moduleParams };
  });
  catalogDiagnostics = [...(hostCatalog?.diagnostics ?? []), ...hudDiagnostics];
}

/** The theme with this id or former id, or the default theme for an unknown or missing id. */
export function getCanvasTheme(id: string | null | undefined): CanvasThemeManifest {
  ensureModulesChecked();
  return (
    catalogThemes.find((theme) => theme.id === id) ??
    catalogThemes.find((theme) => id != null && theme.aliases.includes(id)) ??
    catalogThemes.find((theme) => theme.id === DEFAULT_CANVAS_THEME_ID) ??
    BUILTIN_CANVAS_THEMES[0]
  );
}

/** All themes in toolbar and cycle order. */
export function listCanvasThemes(): readonly CanvasThemeManifest[] {
  ensureModulesChecked();
  return catalogThemes;
}

/** Load diagnostics from the host plus module ids this HUD does not have. */
export function getCanvasThemeDiagnostics(): readonly CanvasThemeDiagnostic[] {
  ensureModulesChecked();
  return catalogDiagnostics;
}

/** The theme after `currentId` in cycle order; an unknown id cycles to the first theme. */
export function nextCanvasThemeId(currentId: string | null | undefined): string {
  const themes = listCanvasThemes();
  const index = themes.findIndex((theme) => theme.id === currentId);
  return themes[(index + 1) % themes.length].id;
}

/** Installs the snapshot's `canvas_theme_catalog`. Returns `false` when the revision is unchanged. */
export function applyCanvasThemeCatalog(catalog: CanvasThemeCatalogSnapshot | null | undefined): boolean {
  if (!catalog || !Array.isArray(catalog.themes) || catalog.themes.length === 0) return false;
  if (catalog.revision === catalogRevision) return false;
  hostCatalog = catalog;
  catalogRevision = catalog.revision;
  checkedStyleRevision = "";
  ensureModulesChecked();
  return true;
}
