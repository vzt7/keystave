// Canvas style modules a theme can name, per slot: the SDF shader modules (`sdf/styleRegistry.ts`), the
// Canvas2D mesh families, the territory corner props (built-ins in `sandboxProps3d.ts`, plus painters
// from bundled plugins registered here) and the data presets of the edge, 2D grid and 2D card slots
// (`edgeStyles.ts`, `backdrop2dStyles.ts`, `cardStyles.ts`, plus plugin presets).
// Kept free of render-pass imports so the theme registry can use it.
import type {
  Backdrop2dStyle,
  Backdrop2dStyleModule,
  CanvasStyleModule,
  CardStyle,
  CardStyleModule,
  EdgeStyle,
  EdgeStyleModule,
  TerritoryPropsModule,
} from "../../../canvasStyleTypes.ts";
import { NODE_MESH_FAMILY_IDS } from "../../../meshes3d.ts";
import {
  getSdfStyleRevision,
  listSdfStyleModules,
  registerSdfStyleModule,
  SDF_STYLE_SLOTS,
} from "../../../sdf/styleRegistry.ts";
import { BUILTIN_BACKDROP2D_STYLE_MODULES } from "../backdrop2dStyles.ts";
import { BUILTIN_CARD_STYLE_MODULES } from "../cardStyles.ts";
import { BUILTIN_EDGE_STYLE_MODULES } from "../edgeStyles.ts";
import { BUILTIN_TERRITORY_PROPS_IDS, type CanvasThemeModules } from "./themeTypes.ts";

export type CanvasStyleSlot = keyof CanvasThemeModules;

/** Slots whose modules are plain data presets `{ id, slot, style }`. */
type PresetModule = EdgeStyleModule | Backdrop2dStyleModule | CardStyleModule;
type PresetSlot = PresetModule["slot"];
type PresetModuleOf<Slot extends PresetSlot> = Extract<PresetModule, { slot: Slot }>;

/** A preset field: a number range, or the allowed words. */
type PresetField = readonly [min: number, max: number] | readonly string[];

/**
 * The fields of each preset slot's style, with the ranges a plugin preset must stay in. Theme params
 * (`moduleParams.ts`) use the same ranges.
 */
export const PRESET_STYLE_FIELDS: { readonly [Slot in PresetSlot]: Readonly<Record<string, PresetField>> } = {
  edge: { ribbonWidth: [0, 16], ribbonAlpha: [0, 1], coreWidth: [0, 3], particle: ["comet", "packet", "none"] },
  backdrop2d: { pattern: ["dots", "lines", "none"], spacing: [8, 96], size: [0.5, 3] },
  card: { radius: [0, 14], bodyAlpha: [0.3, 1], borderAlpha: [0, 0.4], headerBand: [0, 1] },
};

const BUILTIN_PRESETS: { readonly [Slot in PresetSlot]: readonly PresetModuleOf<Slot>[] } = {
  edge: BUILTIN_EDGE_STYLE_MODULES,
  backdrop2d: BUILTIN_BACKDROP2D_STYLE_MODULES,
  card: BUILTIN_CARD_STYLE_MODULES,
};

let pluginPropsModules: readonly TerritoryPropsModule[] = [];
let pluginPresets: readonly PresetModule[] = [];
let propsRevision = 0;

const MODULE_ID = /^[a-z0-9][a-z0-9_-]*$/;

/** Changes whenever a module is registered or removed in any slot. */
export function getCanvasStyleRevision(): string {
  return `${getSdfStyleRevision()}:${propsRevision}`;
}

function presetModules<Slot extends PresetSlot>(slot: Slot): readonly PresetModuleOf<Slot>[] {
  const plugins = pluginPresets.filter((module): module is PresetModuleOf<Slot> => module.slot === slot);
  return [...BUILTIN_PRESETS[slot], ...plugins];
}

export function listCanvasStyleModuleIds(slot: CanvasStyleSlot): readonly string[] {
  switch (slot) {
    case "backdrop3d":
    case "territory3d":
    case "sculpture3d":
      return listSdfStyleModules(slot).map((module) => module.id);
    case "mesh_family":
      return NODE_MESH_FAMILY_IDS;
    case "territory_props":
      return [...BUILTIN_TERRITORY_PROPS_IDS, ...pluginPropsModules.map((module) => module.id)];
    case "edge":
    case "backdrop2d":
    case "card":
      return presetModules(slot).map((module) => module.id);
  }
}

/** The preset style of `id` in a preset slot; an unknown id gets the slot's first built-in. */
export function resolvePresetStyle<Slot extends PresetSlot>(slot: Slot, id: string): PresetModuleOf<Slot>["style"] {
  const module = presetModules(slot).find((candidate) => candidate.id === id) ?? BUILTIN_PRESETS[slot][0];
  return module.style as PresetModuleOf<Slot>["style"];
}

/** The edge style with this id; an unknown id gets the first built-in (`filament`). */
export function resolveEdgeStyle(id: string): EdgeStyle {
  return resolvePresetStyle("edge", id);
}

/** The 2D grid style with this id; an unknown id gets the first built-in (`dots`). */
export function resolveBackdrop2dStyle(id: string): Backdrop2dStyle {
  return resolvePresetStyle("backdrop2d", id);
}

/** The 2D card style with this id; an unknown id gets the first built-in (`obsidian`). */
export function resolveCardStyle(id: string): CardStyle {
  return resolvePresetStyle("card", id);
}

export function getTerritoryPropsPainter(id: string): TerritoryPropsModule | undefined {
  return pluginPropsModules.find((module) => module.id === id);
}

/** Adds a style module and returns its unregister function. Throws on an invalid or duplicate module. */
export function registerCanvasStyleModule(module: CanvasStyleModule): () => void {
  if (module.slot === "edge" || module.slot === "backdrop2d" || module.slot === "card") {
    return registerPresetModule(module);
  }
  if (module.slot !== "territory_props") {
    if (!SDF_STYLE_SLOTS.includes(module.slot)) {
      throw new Error(`[Canvas Style] unknown slot \`${String((module as { slot?: unknown }).slot)}\``);
    }
    return registerSdfStyleModule(module);
  }
  if (!MODULE_ID.test(module.id) || typeof module.draw !== "function") {
    throw new Error(`[Canvas Style] territory_props module \`${module.id}\` needs a lower-case id and a draw function`);
  }
  if (listCanvasStyleModuleIds("territory_props").includes(module.id)) {
    throw new Error(`[Canvas Style] territory_props module \`${module.id}\` is already registered`);
  }
  pluginPropsModules = [...pluginPropsModules, module];
  propsRevision++;
  return () => {
    if (!pluginPropsModules.includes(module)) return;
    pluginPropsModules = pluginPropsModules.filter((existing) => existing !== module);
    propsRevision++;
  };
}

function describeFields(slot: PresetSlot): string {
  return Object.entries(PRESET_STYLE_FIELDS[slot])
    .map(([field, rule]) =>
      typeof rule[0] === "number" ? `${field} ${rule[0]}–${rule[1]}` : `${field} ${rule.join(" | ")}`,
    )
    .join(", ");
}

function registerPresetModule(module: PresetModule): () => void {
  const style = module.style as unknown as Record<string, unknown> | undefined;
  const fields = PRESET_STYLE_FIELDS[module.slot];
  const valid =
    MODULE_ID.test(module.id) &&
    style !== undefined &&
    Object.entries(fields).every(([field, rule]) => {
      const value = style[field];
      if (typeof rule[0] === "number") {
        const [min, max] = rule as readonly [number, number];
        return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
      }
      return (rule as readonly string[]).includes(value as string);
    });
  if (!valid) {
    throw new Error(
      `[Canvas Style] ${module.slot} module \`${module.id}\` needs a lower-case id and a style with ${describeFields(module.slot)}`,
    );
  }
  if (listCanvasStyleModuleIds(module.slot).includes(module.id)) {
    throw new Error(`[Canvas Style] ${module.slot} module \`${module.id}\` is already registered`);
  }
  pluginPresets = [...pluginPresets, module];
  propsRevision++;
  return () => {
    if (!pluginPresets.includes(module)) return;
    pluginPresets = pluginPresets.filter((existing) => existing !== module);
    propsRevision++;
  };
}
