// Module params (`docs/modules/canvas-themes.md` §5.6): what each slot's modules let a theme change, with
// ranges and defaults; the check of a theme's `module_params` against them; and the styles the render
// passes read once a theme's params are applied. The settings panel renders its param rows from
// `listModuleParamSpecs`, so a new module or param needs no new markup.
import type { Backdrop2dStyle, CardStyle, EdgeStyle } from "../../../canvasStyleTypes.ts";
import { resolveSdfStyleModule } from "../../../sdf/styleRegistry.ts";
import type { RgbTriple, SdfSculptureMaterial, SdfSlabStyle } from "../../../sdf/styleTypes.ts";
import {
  type CanvasStyleSlot,
  PRESET_STYLE_FIELDS,
  resolveBackdrop2dStyle,
  resolveCardStyle,
  resolveEdgeStyle,
} from "./styleRegistry.ts";
import type {
  CanvasThemeDiagnostic,
  CanvasThemeManifest,
  CanvasThemeModuleParams,
  CanvasThemeParam,
} from "./themeTypes.ts";

export interface StyleParamSpec {
  readonly key: string;
  readonly kind: "number" | "color";
  readonly label: { readonly zh: string; readonly en: string };
  /** Number params: the accepted range and the panel's slider step. */
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** The module's own value: a number, or `#RRGGBB` (shader colors are written channel × 255). */
  readonly defaultValue: CanvasThemeParam;
}

type Label = StyleParamSpec["label"];

const LABELS: Readonly<Record<string, Label>> = {
  top: { zh: "台面", en: "Deck" },
  topPrinciple: { zh: "准则台面", en: "Principle deck" },
  side: { zh: "侧壁", en: "Sides" },
  rim: { zh: "边沿光", en: "Rim" },
  rimPrinciple: { zh: "准则边沿光", en: "Principle rim" },
  patternWeight: { zh: "纹样强度", en: "Pattern" },
  deckOpacity: { zh: "台面不透明度", en: "Deck opacity" },
  bodyIdle: { zh: "主体", en: "Body" },
  bodyEmphasis: { zh: "主体高亮", en: "Body highlight" },
  sky: { zh: "天光", en: "Sky light" },
  ground: { zh: "地面反光", en: "Ground bounce" },
  roughness: { zh: "粗糙度", en: "Roughness" },
  metallic: { zh: "金属度", en: "Metallic" },
  subsurface: { zh: "透光", en: "Subsurface" },
  ribbonWidth: { zh: "光带宽度", en: "Band width" },
  ribbonAlpha: { zh: "光带不透明度", en: "Band opacity" },
  coreWidth: { zh: "线宽", en: "Line width" },
  spacing: { zh: "网格间距", en: "Grid spacing" },
  size: { zh: "点 / 线粗细", en: "Dot / line size" },
  radius: { zh: "圆角", en: "Corner radius" },
  bodyAlpha: { zh: "卡片不透明度", en: "Card opacity" },
  borderAlpha: { zh: "边框强度", en: "Border" },
  headerBand: { zh: "分类色带", en: "Category band" },
};

/** Number ranges of the SDF material and slab params (the preset slots use `PRESET_STYLE_FIELDS`). */
const SDF_NUMBER_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  patternWeight: [0, 2],
  deckOpacity: [0, 1],
  roughness: [0, 1],
  metallic: [0, 1],
  subsurface: [0, 1],
};

const SLAB_COLOR_KEYS = ["top", "topPrinciple", "side", "rim", "rimPrinciple"] as const;
const SLAB_NUMBER_KEYS = ["patternWeight", "deckOpacity"] as const;
const MATERIAL_COLOR_KEYS = ["bodyIdle", "bodyEmphasis", "sky", "ground"] as const;
const MATERIAL_NUMBER_KEYS = ["roughness", "metallic", "subsurface"] as const;

const HEX = /^#[0-9A-Fa-f]{6}$/;

/** A shader color as `#RRGGBB`, each channel × 255. */
export function tripleToHex(rgb: RgbTriple): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${rgb.map(channel).join("")}`.toUpperCase();
}

/** `#RRGGBB` as a shader color, each channel ÷ 255. */
export function hexToTriple(hex: string): RgbTriple {
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as unknown as RgbTriple;
}

function stepFor(min: number, max: number): number {
  return max - min > 10 ? 1 : max - min > 2 ? 0.1 : 0.01;
}

function numberSpec(key: string, value: number, [min, max]: readonly [number, number]): StyleParamSpec {
  return { key, kind: "number", label: LABELS[key] ?? { zh: key, en: key }, min, max, step: stepFor(min, max), defaultValue: value };
}

function colorSpec(key: string, value: RgbTriple, label?: Label): StyleParamSpec {
  return { key, kind: "color", label: label ?? LABELS[key] ?? { zh: key, en: key }, defaultValue: tripleToHex(value) };
}

function presetSpecs(slot: "edge" | "backdrop2d" | "card", style: object): StyleParamSpec[] {
  const values = style as Readonly<Record<string, unknown>>;
  return Object.entries(PRESET_STYLE_FIELDS[slot]).flatMap(([key, rule]) =>
    typeof rule[0] === "number" && typeof values[key] === "number"
      ? [numberSpec(key, values[key] as number, rule as readonly [number, number])]
      : [],
  );
}

/** The params the module `moduleId` takes in `slot`, in panel order; none for mesh families and props. */
export function listModuleParamSpecs(slot: CanvasStyleSlot, moduleId: string): readonly StyleParamSpec[] {
  switch (slot) {
    case "backdrop3d":
      return (resolveSdfStyleModule("backdrop3d", moduleId).palette ?? []).map((entry) =>
        colorSpec(entry.key, entry.color, entry.label),
      );
    case "territory3d": {
      const { style } = resolveSdfStyleModule("territory3d", moduleId);
      return [
        ...SLAB_COLOR_KEYS.map((key) => colorSpec(key, style[key])),
        ...SLAB_NUMBER_KEYS.map((key) => numberSpec(key, style[key], SDF_NUMBER_RANGES[key])),
      ];
    }
    case "sculpture3d": {
      const { material } = resolveSdfStyleModule("sculpture3d", moduleId);
      return [
        ...MATERIAL_COLOR_KEYS.map((key) => colorSpec(key, material[key])),
        ...MATERIAL_NUMBER_KEYS.map((key) => numberSpec(key, material[key], SDF_NUMBER_RANGES[key])),
      ];
    }
    case "edge":
      return presetSpecs(slot, resolveEdgeStyle(moduleId));
    case "backdrop2d":
      return presetSpecs(slot, resolveBackdrop2dStyle(moduleId));
    case "card":
      return presetSpecs(slot, resolveCardStyle(moduleId));
    case "mesh_family":
    case "territory_props":
      return [];
  }
}

/**
 * `params` checked against the module's param list: unknown names and values of the wrong kind are
 * dropped and numbers clamped to their range, each with a warning in `diagnostics`.
 */
export function checkModuleParams(
  themeId: string,
  slot: CanvasStyleSlot,
  moduleId: string,
  params: Readonly<Record<string, CanvasThemeParam>>,
  diagnostics: CanvasThemeDiagnostic[],
): Readonly<Record<string, CanvasThemeParam>> {
  const specs = listModuleParamSpecs(slot, moduleId);
  const checked: Record<string, CanvasThemeParam> = {};
  const warn = (message: string) => diagnostics.push({ theme_id: themeId, file: "", level: "warning", message });
  for (const [key, value] of Object.entries(params)) {
    const spec = specs.find((candidate) => candidate.key === key);
    if (!spec) {
      warn(`module \`${slot}: ${moduleId}\` has no param \`${key}\`; it was ignored`);
      continue;
    }
    if (spec.kind === "color") {
      if (typeof value === "string" && HEX.test(value)) checked[key] = value.toUpperCase();
      else warn(`param \`${slot}.${key}\` must be a hex color; it was ignored`);
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      warn(`param \`${slot}.${key}\` must be a number; it was ignored`);
      continue;
    }
    const clamped = Math.min(spec.max ?? value, Math.max(spec.min ?? value, value));
    if (clamped !== value) warn(`param \`${slot}.${key}\` ${value} is outside ${spec.min}–${spec.max}; using ${clamped}`);
    checked[key] = clamped;
  }
  return checked;
}

/** What the render passes read for a theme once its module params are applied. */
export interface ThemeModuleStyles {
  readonly backdropPalette: readonly RgbTriple[];
  readonly slab: SdfSlabStyle;
  readonly material: SdfSculptureMaterial;
  readonly edge: EdgeStyle;
  readonly backdrop2d: Backdrop2dStyle;
  readonly card: CardStyle;
}

/** `base` with the checked params of one slot laid over it (colors as shader triples). */
function withParams<Style extends object>(base: Style, params: Readonly<Record<string, CanvasThemeParam>> | undefined): Style {
  if (!params || Object.keys(params).length === 0) return base;
  const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(params)) {
    if (!(key in merged)) continue;
    merged[key] = typeof value === "string" ? hexToTriple(value) : value;
  }
  return merged as Style;
}

const resolvedStyles = new WeakMap<CanvasThemeManifest, ThemeModuleStyles>();

/**
 * The theme's module styles with its params applied. Cached per manifest object: the theme registry
 * builds new manifests whenever the catalog or the registered modules change.
 */
export function resolveThemeModuleStyles(theme: CanvasThemeManifest): ThemeModuleStyles {
  const cached = resolvedStyles.get(theme);
  if (cached) return cached;
  const params: CanvasThemeModuleParams = theme.module_params ?? {};
  const backdrop = resolveSdfStyleModule("backdrop3d", theme.modules.backdrop3d);
  const styles: ThemeModuleStyles = {
    backdropPalette: (backdrop.palette ?? []).map((entry) => {
      const value = params.backdrop3d?.[entry.key];
      return typeof value === "string" ? hexToTriple(value) : entry.color;
    }),
    slab: withParams(resolveSdfStyleModule("territory3d", theme.modules.territory3d).style, params.territory3d),
    material: withParams(resolveSdfStyleModule("sculpture3d", theme.modules.sculpture3d).material, params.sculpture3d),
    edge: withParams(resolveEdgeStyle(theme.modules.edge), params.edge),
    backdrop2d: withParams(resolveBackdrop2dStyle(theme.modules.backdrop2d), params.backdrop2d),
    card: withParams(resolveCardStyle(theme.modules.card), params.card),
  };
  resolvedStyles.set(theme, styles);
  return styles;
}
