// Canvas style modules a theme can name, per slot: the SDF shader modules (`sdf/styleRegistry.ts`), the
// Canvas2D mesh families, the territory corner props (built-ins in `sandboxProps3d.ts`, plus painters
// from bundled plugins registered here) and the edge styles (`edgeStyles.ts`, plus plugin presets).
// Kept free of render-pass imports so the theme registry can use it.
import type {
  CanvasStyleModule,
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
import { BUILTIN_EDGE_STYLE_MODULES } from "../edgeStyles.ts";
import { BUILTIN_TERRITORY_PROPS_IDS, type CanvasThemeModules } from "./themeTypes.ts";

export type CanvasStyleSlot = keyof CanvasThemeModules;

let pluginPropsModules: readonly TerritoryPropsModule[] = [];
let pluginEdgeModules: readonly EdgeStyleModule[] = [];
let propsRevision = 0;

const MODULE_ID = /^[a-z0-9][a-z0-9_-]*$/;
const EDGE_PARTICLES: readonly EdgeStyle["particle"][] = ["comet", "packet", "none"];

/** Changes whenever a module is registered or removed in any slot. */
export function getCanvasStyleRevision(): string {
  return `${getSdfStyleRevision()}:${propsRevision}`;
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
      return [...BUILTIN_EDGE_STYLE_MODULES, ...pluginEdgeModules].map((module) => module.id);
  }
}

/** The edge style with this id; an unknown id gets the first built-in (`filament`). */
export function resolveEdgeStyle(id: string): EdgeStyle {
  return (
    [...BUILTIN_EDGE_STYLE_MODULES, ...pluginEdgeModules].find((module) => module.id === id) ??
    BUILTIN_EDGE_STYLE_MODULES[0]
  ).style;
}

export function getTerritoryPropsPainter(id: string): TerritoryPropsModule | undefined {
  return pluginPropsModules.find((module) => module.id === id);
}

/** Adds a style module and returns its unregister function. Throws on an invalid or duplicate module. */
export function registerCanvasStyleModule(module: CanvasStyleModule): () => void {
  if (module.slot === "edge") return registerEdgeStyleModule(module);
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

function registerEdgeStyleModule(module: EdgeStyleModule): () => void {
  const style = module.style as Partial<EdgeStyle> | undefined;
  const inRange = (value: unknown, max: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
  if (
    !MODULE_ID.test(module.id) ||
    !style ||
    !inRange(style.ribbonWidth, 16) ||
    !inRange(style.ribbonAlpha, 1) ||
    !inRange(style.coreWidth, 3) ||
    !EDGE_PARTICLES.includes(style.particle as EdgeStyle["particle"])
  ) {
    throw new Error(
      `[Canvas Style] edge module \`${module.id}\` needs a lower-case id and a style with ribbonWidth 0–16, ` +
        "ribbonAlpha 0–1, coreWidth 0–3 and particle comet | packet | none",
    );
  }
  if (listCanvasStyleModuleIds("edge").includes(module.id)) {
    throw new Error(`[Canvas Style] edge module \`${module.id}\` is already registered`);
  }
  pluginEdgeModules = [...pluginEdgeModules, module];
  propsRevision++;
  return () => {
    if (!pluginEdgeModules.includes(module)) return;
    pluginEdgeModules = pluginEdgeModules.filter((existing) => existing !== module);
    propsRevision++;
  };
}
