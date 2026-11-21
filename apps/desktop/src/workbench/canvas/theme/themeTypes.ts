// Canvas theme manifest: the data a theme supplies to the render passes (`docs/modules/canvas-themes.md`).
// The shape matches `ResolvedCanvasTheme` in `crates/keystave-core/src/canvas_theme.rs`, which sends it in
// the snapshot's `canvas_theme_catalog`.
import type {
  CanvasThemeBranchSwatch,
  CanvasThemeTokens,
} from "../../../canvasStyleTypes.ts";
import type { NodeMeshFamilyId } from "../../../meshes3d.ts";

export type { CanvasThemeBranchSwatch, CanvasThemeTokens };

/** Built-in corner scenery (`drawTerritorySceneProps3D` in `sandboxProps3d.ts`); plugins can add more. */
export const BUILTIN_TERRITORY_PROPS_IDS = ["astrolabe", "bonsai", "survey", "helipad", "courtyard", "none"] as const;

/** One module param from a theme file: a number, or a `#RRGGBB` color (`CanvasThemeParam` in Rust). */
export type CanvasThemeParam = number | string;

/** Params a theme sets for the module of each slot, by slot and param name. */
export type CanvasThemeModuleParams = Readonly<Record<string, Readonly<Record<string, CanvasThemeParam>>>>;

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
