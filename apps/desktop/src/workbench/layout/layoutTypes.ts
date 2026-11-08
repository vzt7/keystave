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
  territories: Map<string, TerritoryLayoutInfo>;
  nodeOffsets: Map<string, { dx: number; dy: number; dz?: number }>;
  territoryBounds: Map<string, TerritoryIntrinsicBounds>;
}

export type PortSide2D = "left" | "right" | "top" | "bottom";

export interface AdaptiveEdgePortPair2D {
  sourceSide: PortSide2D;
  targetSide: PortSide2D;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}

export interface CanonicalSpatialLayoutCacheEntry {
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
