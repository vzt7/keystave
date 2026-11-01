// Pure model of the canvas theme customize panel (`docs/modules/canvas-themes.md` §6.5): turns the
// form into the `save_canvas_theme` draft. The runtime and `workbench.test.ts` both call it.
import type { CanvasThemeManifest, CanvasThemeModules } from "../canvas/theme/themeTypes.ts";

/** Tokens the panel edits with a color input. */
export const CUSTOMIZABLE_THEME_TOKENS = ["accent.primary", "canvas.ground", "surface.card"] as const;
export type CustomizableThemeToken = (typeof CUSTOMIZABLE_THEME_TOKENS)[number];

/** Module slots the panel edits with a select. */
export const CUSTOMIZABLE_THEME_MODULES = [
  "backdrop3d",
  "territory3d",
  "sculpture3d",
  "edge",
  "territory_props",
  "mesh_family",
] as const satisfies readonly (keyof CanvasThemeModules)[];

export interface ThemeDraftForm {
  readonly baseId: string;
  readonly name: string;
  readonly id: string;
  readonly tokens: Readonly<Record<CustomizableThemeToken, string>>;
  readonly modules: Readonly<Record<(typeof CUSTOMIZABLE_THEME_MODULES)[number], string>>;
}

/** The `theme` payload of `save_canvas_theme` (`CanvasThemeDraft` in `canvas_theme/save.rs`). */
export interface CanvasThemeDraft {
  readonly id: string;
  readonly name: { readonly zh: string; readonly en: string };
  readonly extends: string;
  readonly tokens: Readonly<Record<string, string>>;
  readonly modules: Readonly<Record<string, string>>;
}

export type ThemeDraftResult =
  | { readonly draft: CanvasThemeDraft; readonly errorKey?: undefined }
  | { readonly draft?: undefined; readonly errorKey: string; readonly errorVars?: Readonly<Record<string, string>> };

const THEME_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_NAME_CHARS = 40;

/** The form a base theme starts the panel with. */
export function themeDraftFormFromTheme(theme: CanvasThemeManifest): ThemeDraftForm {
  return {
    baseId: theme.id,
    name: "",
    id: "",
    tokens: {
      "accent.primary": theme.tokens["accent.primary"],
      "canvas.ground": theme.tokens["canvas.ground"],
      "surface.card": theme.tokens["surface.card"],
    },
    modules: {
      backdrop3d: theme.modules.backdrop3d,
      territory3d: theme.modules.territory3d,
      sculpture3d: theme.modules.sculpture3d,
      edge: theme.modules.edge,
      territory_props: theme.modules.territory_props,
      mesh_family: theme.modules.mesh_family,
    },
  };
}

/**
 * Checks the form and builds a draft that `extends` the base theme with only what differs from it.
 * `catalog` is the current theme list: built-in ids and their former ids cannot be saved over.
 * The host validates the colors (§6.2) again before writing.
 */
export function buildCanvasThemeDraft(
  form: ThemeDraftForm,
  base: CanvasThemeManifest,
  catalog: readonly CanvasThemeManifest[],
): ThemeDraftResult {
  const name = form.name.trim();
  if (name.length === 0 || [...name].length > MAX_NAME_CHARS) return { errorKey: "themeCustom.errorName" };
  const id = form.id.trim();
  if (!THEME_ID.test(id)) return { errorKey: "themeCustom.errorId" };
  const builtin = catalog.find(
    (theme) => theme.source === "builtin" && (theme.id === id || theme.aliases.includes(id)),
  );
  if (builtin) return { errorKey: "themeCustom.errorBuiltinId", errorVars: { id } };
  if (id === base.id) return { errorKey: "themeCustom.errorSameAsBase" };

  const tokens: Record<string, string> = {};
  for (const token of CUSTOMIZABLE_THEME_TOKENS) {
    const value = form.tokens[token].toUpperCase();
    if (value !== base.tokens[token].toUpperCase()) tokens[token] = value;
  }
  const modules: Record<string, string> = {};
  for (const slot of CUSTOMIZABLE_THEME_MODULES) {
    if (form.modules[slot] !== base.modules[slot]) modules[slot] = form.modules[slot];
  }
  return { draft: { id, name: { zh: name, en: name }, extends: base.id, tokens, modules } };
}
