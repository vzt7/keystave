// Territory and spatial layout result types.
import type { EdgeCurveLayout, NodeSpatialLayout, VaultFileEntry } from "../core/types.ts";

// ── Item 4 & Item 5: Multi-Algorithm Spatial Layout Engine & Generous 3D Padding ──

export interface TerritoryLayoutInfo {
  case_id: string;
  rel_path: string;
  title: string;
  kind: string;
  originX: number;
  originY: number;
  originZ?: number;
}

export interface TerritoryIntrinsicBounds {
  localMinX: number;
  localMinY: number;
  localMaxX: number;
  localMaxY: number;
  width: number;
  height: number;
}

export interface ProjectSpatialLayoutResult {
  /** Worker job that supplied these canonical coordinates, if any. */
  workerLayoutId?: number;
  territories: Map<string, TerritoryLayoutInfo>;
  nodeOffsets: Map<string, { dx: number; dy: number; dz?: number }>;
  territoryBounds: Map<string, TerritoryIntrinsicBounds>;
}

export type PortSide2D = "left" | "right" | "top" | "bottom";

/** How far a 2D edge has turned from forward (side ports) to backward (top / bottom ports). */
export interface EdgePortBlend2D {
  /** 0: right output to left input; 1: top / bottom ports; between: sliding from one to the other. */
  backMix: number;
  /** Outward directions of the two ports, blended with `backMix` (not normalized). */
  sourceNormal: readonly [number, number];
  targetNormal: readonly [number, number];
}

export interface AdaptiveEdgePortPair2D extends EdgePortBlend2D {
  sourceSide: PortSide2D;
  targetSide: PortSide2D;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}

export interface CanonicalSpatialLayoutCacheEntry {
  workerLayoutId?: number;
  vaultFilesRef: VaultFileEntry[];
  sceneNodesRef: NodeSpatialLayout[];
  sceneEdgesRef: EdgeCurveLayout[];
  nodeCount: number;
  edgeCount: number;
  fileCount: number;
  placedTerritories: Array<{
    vf: VaultFileEntry;
    id: string;
    originX: number;
    originY: number;
    originZ?: number;
    bounds: TerritoryIntrinsicBounds;
  }>;
  nodeOffsets: Map<string, { dx: number; dy: number; dz?: number }>;
  territoryBounds: Map<string, TerritoryIntrinsicBounds>;
}
