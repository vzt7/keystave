// Camera-independent Z spacing for the four volumetric solvers.
import type { VolumetricLayoutAlgorithmId } from "../core/types.ts";
import { smoothstep01 } from "./layoutGeometry.ts";
import type { TerritoryIntrinsicBounds } from "./layoutTypes.ts";

export const SMALL_PROJECT_NODES = 128;

// Shallow tower rings benefit from more lift. Wider gaps between the lattice's
// three repeating tiers can project different rows directly onto one another.
const limits = {
  "3d_stratified": { territories: 4, nodes: 2 },
  "3d_chronos_helix": { territories: 2, nodes: 1.65 },
  "3d_force_galaxy": { territories: 3.5, nodes: 1.6 },
  "3d_lattice": { territories: 1.5, nodes: 2 },
} satisfies Record<VolumetricLayoutAlgorithmId, { territories: number; nodes: number }>;

export interface TerritoryDepth {
  offsets: { dz?: number }[];
  min: number;
  max: number;
  center: number;
}

/** Retain the solver's offset references only until project packing finishes. */
export function measureTerritoryDepth(offsets: TerritoryDepth["offsets"]): TerritoryDepth {
  let min = Infinity;
  let max = -Infinity;
  let anchored = false;
  for (const { dz = 0 } of offsets) {
    if (dz === 0) anchored = true;
    min = Math.min(min, dz);
    max = Math.max(max, dz);
  }
  // Keep a galaxy hub or a what-if lane at the solver's zero plane.
  return { offsets, min, max, center: anchored ? 0 : (min + max) * 0.5 };
}

interface PlacedTerritory {
  id: string;
  originX: number;
  originY: number;
  originZ?: number;
  bounds: TerritoryIntrinsicBounds;
}

/** One pass over the packed footprints, then a uniform vertical stretch per island.
 * Never shrink a solved separation or change layer order, XY, or manual offsets. */
export function applyAdaptiveDepth(
  algo: VolumetricLayoutAlgorithmId,
  placed: PlacedTerritory[],
  depths: ReadonlyMap<string, TerritoryDepth>,
  nodeCount: number,
  xyScale: number,
): void {
  const strength = smoothstep01(SMALL_PROJECT_NODES, 512, nodeCount);
  if (!strength || !placed.length) return;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const { id, originX, originY, originZ = 0, bounds } of placed) {
    const depth = depths.get(id)!;
    minX = Math.min(minX, originX + bounds.localMinX);
    maxX = Math.max(maxX, originX + bounds.localMaxX);
    minY = Math.min(minY, originY + bounds.localMinY);
    maxY = Math.max(maxY, originY + bounds.localMaxY);
    minZ = Math.min(minZ, originZ + depth.min);
    maxZ = Math.max(maxZ, originZ + depth.max);
  }

  // Floors on the reference height keep a small or single-layer footprint
  // from looking arbitrarily flat. Both thresholds track the spacing preset.
  const span = Math.max(maxX - minX, maxY - minY);
  const aspect = span / Math.max(1024 * xyScale, maxZ - minZ);
  const project = smoothstep01(6, 22, aspect) * smoothstep01(1, 12, placed.length);
  const cap = limits[algo];
  const lift = 1 + (cap.territories - 1) * strength * project;
  for (const t of placed) {
    if (lift > 1 && t.originZ !== undefined) t.originZ = Math.round(t.originZ * lift);
    const { offsets, min, max, center } = depths.get(t.id)!;
    const height = max - min;
    if (height <= 0) continue;
    const width = Math.max(t.bounds.width, t.bounds.height);
    const local = smoothstep01(2.5, 9, width / Math.max(640 * xyScale, height));
    // A single wide lattice already has distinct decks. Keep their local
    // separation moderate unless many islands also share a flat project.
    const demand = Math.max(project, algo === "3d_lattice" ? local * 0.5 : local);
    const factor = Math.min(1 + (cap.nodes - 1) * strength * demand, 1.5 * width / height);
    if (factor <= 1) continue;
    for (const offset of offsets) {
      if (offset.dz !== undefined) offset.dz = Math.round(center + (offset.dz - center) * factor);
    }
  }
}
