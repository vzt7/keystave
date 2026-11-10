// Canvas theme manifest: the data a theme supplies to the render passes (`docs/modules/canvas-themes.md`).
// The shape matches `ResolvedCanvasTheme` in `crates/keystave-core/src/canvas_theme.rs`, which sends it in
// the snapshot's `canvas_theme_catalog`.
import type { NodeMeshFamilyId } from "../../../meshes3d.ts";

/** Built-in corner scenery (`drawTerritorySceneProps3D` in `sandboxProps3d.ts`); plugins can add more. */
export const BUILTIN_TERRITORY_PROPS_IDS = ["astrolabe", "bonsai", "helipad", "courtyard", "none"] as const;

/** Color tokens. Hex values are `#RRGGBB`; the caption pill tokens are full CSS colors. */
export interface CanvasThemeTokens {
  /** Ground of the 2D canvas, and the 3D ground behind the SDF world floor (its fill without WebGL2). */
  readonly "canvas.ground": string;
  /** Dots of the 2D canvas grid (drawn opaque on `canvas.ground`). */
  readonly "canvas.grid": string;
  /** Active mainline nodes, positive edges and territory dots. */
  readonly "accent.primary": string;
  /** Inner glow / crown highlight of the Canvas2D fallback node meshes. */
  readonly "accent.core": string;
  /** Side walls of the Canvas2D fallback territory slab. */
  readonly "surface.wall": string;
  readonly "surface.wallPrinciple": string;
  /** Top deck of the Canvas2D fallback territory slab. */
  readonly "surface.deck": string;
  readonly "surface.deckPrinciple": string;
  /** Plate behind the expanded 3D node detail card (alpha applied at use). */
  readonly "surface.plate3d": string;
  /** 2D node card body; 2D territory fills use it with alpha. */
  readonly "surface.card": string;
  /** 2D node card header band and emphasized card body; 2D territory headers use it with alpha. */
  readonly "surface.cardRaised": string;
  /** Resting 3D node caption pill fill. */
  readonly "caption.pillFill": string;
  /** Resting 3D node caption pill outline; `null` uses the weight-scaled white hairline. */
  readonly "caption.pillStroke": string | null;
  /** Principle-tier marks: territory label, tint and 3D caption dot. */
  readonly "tier.principle": string;
  /** 2D card and territory text, from strongest to faintest (contrast-checked on `surface.card`). */
  readonly "ink.primary": string;
  readonly "ink.body": string;
  readonly "ink.muted": string;
  readonly "ink.faint": string;
  /** `auto` or 6 hex colors; the host resolves it into `branch_palette`. */
  readonly "branch.palette": string;
  /** Seconds a switch to this theme takes, as a decimal string from 0.1 to 2 (`stepFrameTheme`). */
  readonly "motion.transitionSec": string;
  /** How strongly a node's status color tints its WebGL sculpture body, as a decimal string from 0 to 1. */
  readonly "material.accentMix": string;
}

/** One module param from a theme file: a number, or a `#RRGGBB` color (`CanvasThemeParam` in Rust). */
export type CanvasThemeParam = number | string;

/** Params a theme sets for the module of each slot, by slot and param name. */
export type CanvasThemeModuleParams = Readonly<Record<string, Readonly<Record<string, CanvasThemeParam>>>>;

/** One what-if branch color set (`CanvasThemeBranchSwatch` in `canvas_theme.rs`). */
export interface CanvasThemeBranchSwatch {
  readonly accent: string;
  readonly text: string;
  readonly surface_tint: string;
  readonly header_tint: string;
}

/** Hex tokens that cross-fade during a theme switch (`FrameTheme.blend`). */
export type BlendableColorToken =
  | "canvas.ground"
  | "canvas.grid"
  | "accent.primary"
  | "surface.wall"
  | "surface.wallPrinciple"
  | "surface.deck"
  | "surface.deckPrinciple"
  | "surface.card"
  | "surface.cardRaised";

/**
 * Which style module draws each part of the scene (`styleRegistry.ts`). An id the build does not have
 * falls back to the default theme's module.
 */
export interface CanvasThemeModules {
  /** World floor under the 3D diorama (`sdf/backdropModules.ts`). */
  readonly backdrop3d: string;
  /** Territory slab look (`sdf/territoryModules.ts`). */
  readonly territory3d: string;
  /** Node sculptures (`sdf/sculptureModules.ts`). */
  readonly sculpture3d: string;
  /** Canvas2D node meshes used when WebGL2 is unavailable (`meshes3d.ts`). */
  readonly mesh_family: NodeMeshFamilyId;
  /** Low corner scenery on each 3D territory (`sandboxProps3d.ts`, plus plugin painters). */
  readonly territory_props: string;
  /** Edge look in 2D and 3D (`edgeStyles.ts`, plus plugin presets). */
  readonly edge: string;
  /** 2D canvas grid (`backdrop2dStyles.ts`, plus plugin presets). */
  readonly backdrop2d: string;
  /** 2D node card frame (`cardStyles.ts`, plus plugin presets). */
  readonly card: string;
}

export interface CanvasThemeManifest {
  readonly id: string;
  readonly name: { readonly zh: string; readonly en: string };
  /** I18N key of the display name; built-in themes only. */
  readonly i18n_key: string | null;
  /** Former ids that still select this theme (`maquette` for `cosmos`, ...). */
  readonly aliases: readonly string[];
  readonly source: "builtin" | "vault";
  readonly tokens: CanvasThemeTokens;
  readonly modules: CanvasThemeModules;
  /** Params for the module of each slot, merged along `extends`; only slots that set any. */
  readonly module_params: CanvasThemeModuleParams;
  /** Bloom and depth-of-field strengths; validated and carried, but no canvas pass draws them. */
  readonly fx: { readonly bloom: number; readonly dof: number };
  /** What-if branch colors in assignment order (`branch.palette` resolved by the host). */
  readonly branch_palette: readonly CanvasThemeBranchSwatch[];
}

export interface CanvasThemeDiagnostic {
  readonly theme_id: string;
  readonly file: string;
  /** `error`: the theme was not loaded. `warning`: it loaded, part of its file was ignored. */
  readonly level: "error" | "warning";
  readonly message: string;
}

/** `canvas_theme_catalog` in the snapshot: every loadable theme in cycle order. */
export interface CanvasThemeCatalogSnapshot {
  readonly themes: readonly CanvasThemeManifest[];
  readonly diagnostics: readonly CanvasThemeDiagnostic[];
  readonly revision: string;
}
