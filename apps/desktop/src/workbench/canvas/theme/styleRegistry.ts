// Canvas style modules a theme can name, per slot: the SDF shader modules (`sdf/styleRegistry.ts`), the
// Canvas2D mesh families, and the territory corner props (built-ins in `sandboxProps3d.ts`, plus painters
// from bundled plugins registered here). Kept free of render-pass imports so the theme registry can use it.
import type { CanvasStyleModule, TerritoryPropsModule } from "../../../canvasStyleTypes.ts";
import { NODE_MESH_FAMILY_IDS } from "../../../meshes3d.ts";
import {
  getSdfStyleRevision,
  listSdfStyleModules,
  registerSdfStyleModule,
  SDF_STYLE_SLOTS,
} from "../../../sdf/styleRegistry.ts";
import { BUILTIN_TERRITORY_PROPS_IDS, type CanvasThemeModules } from "./themeTypes.ts";

export type CanvasStyleSlot = keyof CanvasThemeModules;

let pluginPropsModules: readonly TerritoryPropsModule[] = [];
let propsRevision = 0;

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
  }
}

export function getTerritoryPropsPainter(id: string): TerritoryPropsModule | undefined {
  return pluginPropsModules.find((module) => module.id === id);
}

/** Adds a style module and returns its unregister function. Throws on an invalid or duplicate module. */
export function registerCanvasStyleModule(module: CanvasStyleModule): () => void {
  if (module.slot !== "territory_props") {
    if (!SDF_STYLE_SLOTS.includes(module.slot)) {
      throw new Error(`[Canvas Style] unknown slot \`${String((module as { slot?: unknown }).slot)}\``);
    }
    return registerSdfStyleModule(module);
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(module.id) || typeof module.draw !== "function") {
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
