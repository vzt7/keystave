// Pure model of the canvas theme customize panel (`docs/modules/canvas-themes.md` §6.5): turns the
// form into the `save_canvas_theme` draft. The runtime and `workbench.test.ts` both call it.
import { BUILTIN_CANVAS_THEMES } from "../canvas/theme/builtinThemes.generated.ts";
import { listModuleParamSpecs } from "../canvas/theme/moduleParams.ts";
import type { CanvasThemeManifest, CanvasThemeModules, CanvasThemeParam } from "../canvas/theme/themeTypes.ts";

/** Tokens the panel edits with a color input. */
export const CUSTOMIZABLE_THEME_TOKENS = ["accent.primary", "canvas.ground", "surface.card"] as const;
export type CustomizableThemeToken = (typeof CUSTOMIZABLE_THEME_TOKENS)[number];

/** Number tokens the panel edits with a slider: `[token, min, max, step]` (§4.3 ranges). */
export const CUSTOMIZABLE_NUMBER_TOKENS = [
  ["motion.transitionSec", 0.1, 2, 0.02],
  ["material.accentMix", 0, 1, 0.01],
] as const;
export type CustomizableNumberToken = (typeof CUSTOMIZABLE_NUMBER_TOKENS)[number][0];

/** Module slots the panel edits with a select, in panel order. */
export const CUSTOMIZABLE_THEME_MODULES = [
  "backdrop3d",
  "territory3d",
  "sculpture3d",
  "edge",
  "territory_props",
  "mesh_family",
  "backdrop2d",
  "card",
] as const satisfies readonly (keyof CanvasThemeModules)[];
export type CustomizableThemeModule = (typeof CUSTOMIZABLE_THEME_MODULES)[number];

/** Params the panel shows, by slot and name. */
export type ThemeFormParams = Readonly<Partial<Record<CustomizableThemeModule, Readonly<Record<string, CanvasThemeParam>>>>>;

export interface ThemeDraftForm {
  readonly baseId: string;
  readonly name: string;
  readonly id: string;
  readonly tokens: Readonly<Record<CustomizableThemeToken, string>>;
  readonly numberTokens: Readonly<Record<CustomizableNumberToken, number>>;
  readonly modules: Readonly<Record<CustomizableThemeModule, string>>;
  /** The values of every param of each selected module, as shown (the theme's or the module's own). */
  readonly params: ThemeFormParams;
}

/** The `theme` payload of `save_canvas_theme` (`CanvasThemeDraft` in `canvas_theme/save.rs`). */
export interface CanvasThemeDraft {
  readonly id: string;
  readonly name: { readonly zh: string; readonly en: string };
  /** The base theme, or the draft's own id to update that vault theme in place. */
  readonly extends: string;
  readonly tokens: Readonly<Record<string, string>>;
  readonly modules: Readonly<Record<string, string>>;
  readonly module_params: Readonly<Record<string, Readonly<Record<string, CanvasThemeParam>>>>;
}

export type ThemeDraftResult =
  | { readonly draft: CanvasThemeDraft; readonly errorKey?: undefined }
  | { readonly draft?: undefined; readonly errorKey: string; readonly errorVars?: Readonly<Record<string, string>> };

export const THEME_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_NAME_CHARS = 40;

export const BUILTIN_THEME_IDS: ReadonlySet<string> = new Set(
  BUILTIN_CANVAS_THEMES.map((theme) => theme.id),
);

export function isBuiltinThemeId(id: string): boolean {
  return BUILTIN_THEME_IDS.has(id);
}

/**
 * Panel editing mode:
 * - `"create"`: creating a brand-new theme (`id` is empty, or extending a built-in under a new ID)
 * - `"update"`: editing the selected theme in place (`id === base.id`, built-in or custom)
 * - `"fork"`: saving a modified custom theme under a different ID (`id !== base.id`)
 */
export type ThemeCustomizeMode = "create" | "update" | "fork";

export function resolveThemeCustomizeMode(
  form: { readonly id: string },
  base: CanvasThemeManifest,
): ThemeCustomizeMode {
  const trimmedId = form.id.trim();
  if (!trimmedId) return "create";
  if (trimmedId === base.id) return "update";
  return isBuiltinThemeId(base.id) && base.source === "builtin" ? "create" : "fork";
}

/**
 * Suggests a valid, non-colliding file ID when the user types a theme name without manually
 * entering an ID. ASCII words are slugified; non-ASCII names (e.g. Chinese) fall back to
 * `<baseId>-custom`, with `-2`, `-3`, ... appended when taken.
 */
export function suggestCustomThemeId(
  name: string,
  baseId: string,
  existingIds: Iterable<string>,
): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const taken = new Set(Array.from(existingIds, (id) => id.toLowerCase()));
  const safeBase =
    baseId
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+|[-_]+$/g, "")
      .slice(0, 24) || "theme";
  const asciiSlug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let root: string;
  if (!asciiSlug) {
    root = `${safeBase}-custom`;
  } else if (/^[0-9]+$/.test(asciiSlug)) {
    root = `${safeBase}-${asciiSlug}`;
  } else {
    root = asciiSlug;
  }
  root = root.slice(0, MAX_NAME_CHARS).replace(/[-_]+$/g, "") || `${safeBase}-custom`;
  if (!taken.has(root)) return root;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const candidate = `${root.slice(0, MAX_NAME_CHARS - suffix.length).replace(/[-_]+$/g, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return root;
}

/** A number token of `theme` (decimal strings in the manifest); `fallback` when malformed. */
function numberToken(theme: CanvasThemeManifest, token: CustomizableNumberToken, fallback: number): number {
  const value = Number.parseFloat(theme.tokens[token] ?? "");
  return Number.isFinite(value) ? value : fallback;
}

/** The params of `moduleId` in `slot` as `theme` resolves them (its params over the module's own values). */
export function themeParamValues(
  theme: CanvasThemeManifest | null,
  slot: CustomizableThemeModule,
  moduleId: string,
): Readonly<Record<string, CanvasThemeParam>> {
  const set = theme && theme.modules[slot] === moduleId ? (theme.module_params?.[slot] ?? {}) : {};
  return Object.fromEntries(
    listModuleParamSpecs(slot, moduleId).map((spec) => [spec.key, set[spec.key] ?? spec.defaultValue]),
  );
}

/**
 * The form a base theme starts the panel with. A vault theme also fills its name and id, so saving
 * updates it in place; `displayName` is its name in the current language.
 */
export function themeDraftFormFromTheme(theme: CanvasThemeManifest, displayName = ""): ThemeDraftForm {
  const modules = Object.fromEntries(CUSTOMIZABLE_THEME_MODULES.map((slot) => [slot, theme.modules[slot]])) as Record<
    CustomizableThemeModule,
    string
  >;
  const isVault = theme.source === "vault";
  return {
    baseId: theme.id,
    name: isVault ? displayName : "",
    id: isVault ? theme.id : "",
    tokens: {
      "accent.primary": theme.tokens["accent.primary"],
      "canvas.ground": theme.tokens["canvas.ground"],
      "surface.card": theme.tokens["surface.card"],
    },
    numberTokens: {
      "motion.transitionSec": numberToken(theme, "motion.transitionSec", 0.44),
      "material.accentMix": numberToken(theme, "material.accentMix", 0.38),
    },
    modules,
    params: Object.fromEntries(
      CUSTOMIZABLE_THEME_MODULES.map((slot) => [slot, themeParamValues(theme, slot, modules[slot])]),
    ),
  };
}

const sameParam = (a: CanvasThemeParam | undefined, b: CanvasThemeParam) =>
  typeof a === "number" && typeof b === "number"
    ? Math.abs(a - b) < 1e-9
    : typeof a === "string" && typeof b === "string" && a.toUpperCase() === b.toUpperCase();

/**
 * Checks the form and builds a draft with only what differs from the base theme. A new id `extends`
 * the base; the base's own id (a vault theme) updates that theme in place. `catalog` is the current
 * theme list: built-in ids and their former ids cannot be saved over. The host validates the colors
 * (§6.2) again before writing.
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
  const isAlias = catalog.some((theme) => theme.aliases.includes(id));
  if (isAlias || (isBuiltinThemeId(id) && id !== base.id)) {
    return { errorKey: "themeCustom.errorBuiltinId", errorVars: { id } };
  }

  const tokens: Record<string, string> = {};
  for (const token of CUSTOMIZABLE_THEME_TOKENS) {
    const value = form.tokens[token].toUpperCase();
    if (value !== base.tokens[token].toUpperCase()) tokens[token] = value;
  }
  for (const [token, , , step] of CUSTOMIZABLE_NUMBER_TOKENS) {
    const value = form.numberTokens[token];
    const baseValue = numberToken(base, token, Number.NaN);
    if (!(Math.abs(value - baseValue) < step / 2)) tokens[token] = String(Number(value.toFixed(3)));
  }
  const modules: Record<string, string> = {};
  const moduleParams: Record<string, Record<string, CanvasThemeParam>> = {};
  for (const slot of CUSTOMIZABLE_THEME_MODULES) {
    const moduleId = form.modules[slot];
    if (moduleId !== base.modules[slot]) modules[slot] = moduleId;
    // Against the base's values while the module is the same; else against the new module's own values.
    const reference = themeParamValues(base, slot, moduleId);
    for (const [key, value] of Object.entries(form.params[slot] ?? {})) {
      if (!(key in reference) || sameParam(value, reference[key])) continue;
      (moduleParams[slot] ??= {})[key] = typeof value === "string" ? value.toUpperCase() : value;
    }
  }
  return {
    draft: { id, name: draftName(name, base), extends: base.id, tokens, modules, module_params: moduleParams },
  };
}

/**
 * The name to write: one field fills both languages, but an untouched name of a vault theme (equal to
 * either of its names) keeps both, so a theme saved with `{ zh, en }` does not lose its English name.
 */
export function draftName(name: string, base: CanvasThemeManifest): { readonly zh: string; readonly en: string } {
  const trimmed = name.trim();
  if (trimmed === base.name.zh || trimmed === base.name.en) return base.name;
  return { zh: trimmed, en: trimmed };
}
