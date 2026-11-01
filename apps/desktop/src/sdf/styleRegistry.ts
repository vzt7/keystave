// Registered SDF style modules per slot: the built-ins first, then modules from bundled plugins
// (`canvas.style`). The renderer regenerates its shaders whenever the revision changes.
import { BUILTIN_BACKDROP_MODULES } from "./backdropModules.ts";
import { BUILTIN_SCULPTURE_MODULES } from "./sculptureModules.ts";
import {
  type RgbTriple,
  SDF_PALETTE_SIZE,
  type SdfStyleModule,
  type SdfStyleModuleOf,
  type SdfStyleSlot,
} from "./styleTypes.ts";
import { BUILTIN_TERRITORY_MODULES } from "./territoryModules.ts";

export const SDF_STYLE_SLOTS: readonly SdfStyleSlot[] = ["backdrop3d", "territory3d", "sculpture3d"];

const BUILTIN_MODULES: readonly SdfStyleModule[] = [
  ...BUILTIN_BACKDROP_MODULES,
  ...BUILTIN_TERRITORY_MODULES,
  ...BUILTIN_SCULPTURE_MODULES,
];

let modules: readonly SdfStyleModule[] = BUILTIN_MODULES;
let revision = 0;

export function isBuiltinSdfStyleModule(module: SdfStyleModule): boolean {
  return BUILTIN_MODULES.includes(module);
}

/** Bumped by every registration change; the renderer rebuilds its programs when it moves. */
export function getSdfStyleRevision(): number {
  return revision;
}

export function listSdfStyleModules<Slot extends SdfStyleSlot>(slot: Slot): readonly SdfStyleModuleOf<Slot>[] {
  return modules.filter((module): module is SdfStyleModuleOf<Slot> => module.slot === slot);
}

/** The module with this id in `slot`, or the slot's first module for an unknown id. */
export function resolveSdfStyleModule<Slot extends SdfStyleSlot>(
  slot: Slot,
  id: string | null | undefined,
): SdfStyleModuleOf<Slot> {
  const inSlot = listSdfStyleModules(slot);
  return inSlot.find((module) => module.id === id) ?? inSlot[0];
}

/** Adds a module and returns its unregister function. Throws on an invalid or duplicate module. */
export function registerSdfStyleModule(module: SdfStyleModule): () => void {
  validateSdfStyleModule(module);
  if (modules.some((existing) => existing.slot === module.slot && existing.id === module.id)) {
    throw new Error(`[Canvas Style] ${module.slot} module \`${module.id}\` is already registered`);
  }
  modules = [...modules, module];
  revision++;
  return () => {
    if (!modules.includes(module)) return;
    modules = modules.filter((existing) => existing !== module);
    revision++;
  };
}

function validateSdfStyleModule(module: SdfStyleModule): void {
  if (!SDF_STYLE_SLOTS.includes(module.slot)) {
    throw new Error(`[Canvas Style] unknown slot \`${String(module.slot)}\``);
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(module.id)) {
    throw new Error(`[Canvas Style] module id \`${module.id}\` must be lower-case letters, digits, \`-\` or \`_\``);
  }
  if (!module.chunk?.key || !module.chunk.glsl.includes("KS_FN")) {
    throw new Error(`[Canvas Style] ${module.slot} module \`${module.id}\` needs a chunk key and a GLSL \`KS_FN\``);
  }
  if (module.slot === "backdrop3d" && module.palette) {
    const keys = module.palette.map((entry) => entry.key);
    if (
      module.palette.length > SDF_PALETTE_SIZE ||
      new Set(keys).size !== keys.length ||
      !keys.every((key) => /^[a-z][A-Za-z0-9]{0,31}$/.test(key))
    ) {
      throw new Error(
        `[Canvas Style] backdrop3d module \`${module.id}\` needs at most ${SDF_PALETTE_SIZE} palette entries with unique camelCase keys`,
      );
    }
  }
  const triples: RgbTriple[] =
    module.slot === "territory3d"
      ? [module.style.top, module.style.topPrinciple, module.style.side, module.style.rim, module.style.rimPrinciple]
      : module.slot === "sculpture3d"
        ? [module.material.bodyIdle, module.material.bodyEmphasis, module.material.sky, module.material.ground]
        : (module.palette ?? []).map((entry) => entry.color);
  const scalars: number[] =
    module.slot === "territory3d"
      ? [module.style.patternWeight, module.style.deckOpacity]
      : module.slot === "sculpture3d"
        ? [module.material.roughness, module.material.metallic, module.material.subsurface]
        : [];
  const valid =
    triples.every((rgb) => Array.isArray(rgb) && rgb.length === 3 && rgb.every(Number.isFinite)) &&
    scalars.every(Number.isFinite);
  if (!valid) {
    throw new Error(`[Canvas Style] ${module.slot} module \`${module.id}\` has a non-numeric parameter`);
  }
}
