// Shared by foreground and worker builds. This module must stay free of the
// workbench singleton, the DOM and the GL runtime.
import type { RuntimeSnapshot } from "../core/types.ts";
import type { CanonicalSpatialLayoutCacheEntry } from "./layoutTypes.ts";

// Six recent layouts shared across 2D, tabletop and volumetric views. During a
// transition each dimension can also hold its last settled layout separately.
export class SpatialLayoutCache extends Map<string, CanonicalSpatialLayoutCacheEntry> {
  override get(key: string) {
    const hit = super.get(key);
    if (hit) {
      super.delete(key);
      super.set(key, hit);
    }
    return hit;
  }

  override set(key: string, layout: CanonicalSpatialLayoutCacheEntry) {
    super.delete(key);
    super.set(key, layout);
    if (this.size > 6) super.delete(this.keys().next().value!);
    return this;
  }
}

export function edgeRouteId(source: string, target: string, branch: string): string {
  return `${source}->${target}::${branch}`;
}

type RouteCache = Pick<Map<string, unknown>, "size" | "keys" | "delete" | "clear">;
interface SpatialCaches {
  canonicalSpatialLayoutCache: SpatialLayoutCache;
  lastSettledSpatialLayoutByMode: Map<string, CanonicalSpatialLayoutCacheEntry>;
  edgeSplineControlCache2D: RouteCache;
  edgeSplineControlCache3D: RouteCache;
  edgeSplineSolveCache2D: RouteCache;
  edgeSplineSolveCache3D: RouteCache;
}

export function reconcileSpatialCaches(cache: SpatialCaches, next: RuntimeSnapshot, projectChanged: boolean) {
  for (const layouts of [cache.canonicalSpatialLayoutCache, cache.lastSettledSpatialLayoutByMode]) {
    if (projectChanged) {
      layouts.clear();
      continue;
    }
    for (const [key, entry] of layouts) {
      if (entry.sceneNodesRef !== next.scene.nodes || entry.sceneEdgesRef !== next.scene.edges ||
          entry.vaultFilesRef !== next.vault_files) layouts.delete(key);
    }
  }
  // Retain control points of surviving edges for interpolation. Avoid scanning
  // a large graph on every edit while bounding deleted routes between sweeps.
  for (const mode of ["2D", "3D"] as const) {
    const controls = cache[`edgeSplineControlCache${mode}`];
    const solves = cache[`edgeSplineSolveCache${mode}`];
    const edges = next.scene.edges;
    if (projectChanged || !edges.length) {
      controls.clear();
      solves.clear();
    } else if (Math.max(controls.size, solves.size) > edges.length) {
      const prefix = `${next.active_project_id ?? "default"}::${mode.toLowerCase()}::`;
      const live = new Set(edges.map((e) =>
        prefix + edgeRouteId(e.source_id.replace(/^#/, ""), e.target_id.replace(/^#/, ""), e.branch_id)));
      for (const entries of [controls, solves]) {
        for (const key of entries.keys()) if (!live.has(key)) entries.delete(key);
      }
    }
  }
}
