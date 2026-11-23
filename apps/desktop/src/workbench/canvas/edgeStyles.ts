// Built-in `edge` style modules (`docs/modules/canvas-engine.md` §5.1): data presets the 2D and 3D edge
// passes read. Negative and what-if edges keep their dashes in every style; the style changes the
// positive wire, its band and what travels along it.
import type { EdgeStyle, EdgeStyleModule } from "../../canvasStyleTypes.ts";
import { blendStyle } from "./styleBlend.ts";

export const BUILTIN_EDGE_STYLE_MODULES: readonly EdgeStyleModule[] = [
  // Thin gradient filament with a comet (深空星图)
  { id: "filament", slot: "edge", style: { ribbonWidth: 0, ribbonAlpha: 0, coreWidth: 1, particle: "comet" } },
  // Wide, soft ribbon under a lighter core (等高线图 Contour Map)
  { id: "ribbon", slot: "edge", style: { ribbonWidth: 6, ribbonAlpha: 0.14, coreWidth: 0.85, particle: "comet" } },
  // Fine bus trace carrying square data packets (赛博夜城)
  { id: "packet", slot: "edge", style: { ribbonWidth: 0, ribbonAlpha: 0, coreWidth: 0.8, particle: "packet" } },
  // Plain solid line, nothing travelling (纪念碑绿洲, 石墨工作台)
  { id: "solid", slot: "edge", style: { ribbonWidth: 0, ribbonAlpha: 0, coreWidth: 1.1, particle: "none" } },
];

/** `from` blended towards `to` for a theme cross-dissolve; the particle kind flips halfway. */
export function blendEdgeStyle(from: EdgeStyle, to: EdgeStyle, mix: number): EdgeStyle {
  return blendStyle(from, to, mix);
}
