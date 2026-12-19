// Causal tiers, intra-territory layout cost and minimum node separation.
import type { LayoutAlgorithmId, NodeSpatialLayout } from "../core/types.ts";
import { segmentIntersectsCardBox2D, segmentsProperlyIntersect2D } from "./layoutGeometry.ts";

/**
 * Local transpose refinement is quadratic in candidate slots and each candidate
 * re-evaluates every edge. Keep it for small territories where it improves the
 * visual order, and use the deterministic base layout for dense territories.
 */
export const MAX_INTRA_REFINEMENT_NODES = 96;
export const MAX_INTRA_REFINEMENT_EDGES = 384;
/** Upper bound for the full local-refinement pass, including candidate swaps and geometry scoring. */
export const MAX_INTRA_REFINEMENT_WORK = 1_500_000;
/** Conservative single-evaluation work estimate used by regression guards. */
export const MAX_INTRA_EVALUATION_WORK = 250_000;
const INTRA_GEOMETRY_GRID_CELL = 256;

type LayoutSegment = {
  s: string;
  t: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

type CardBox = { id: string; x: number; y: number; w: number; h: number };

type SpatialGrid = Map<string, number[]>;

function spatialCellKey(x: number, y: number): string {
  return `${x},${y}`;
}

function spatialCellRange(min: number, max: number): [number, number] {
  return [
    Math.floor(min / INTRA_GEOMETRY_GRID_CELL),
    Math.floor(max / INTRA_GEOMETRY_GRID_CELL),
  ];
}

function addToSpatialGrid(
  grid: SpatialGrid,
  index: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): void {
  const [x0, x1] = spatialCellRange(minX, maxX);
  const [y0, y1] = spatialCellRange(minY, maxY);
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      const key = spatialCellKey(x, y);
      const bucket = grid.get(key);
      if (bucket) bucket.push(index);
      else grid.set(key, [index]);
    }
  }
}

function querySpatialGrid(
  grid: SpatialGrid,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): Set<number> {
  const [x0, x1] = spatialCellRange(minX, maxX);
  const [y0, y1] = spatialCellRange(minY, maxY);
  const result = new Set<number>();
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      const bucket = grid.get(spatialCellKey(x, y));
      if (!bucket) continue;
      for (const index of bucket) result.add(index);
    }
  }
  return result;
}

export function shouldRefineIntraTerritoryLayout(nodeCount: number, edgeCount: number): boolean {
  if (nodeCount < 3 || edgeCount === 0) return false;
  const candidateWork = nodeCount * nodeCount;
  const geometryWork = nodeCount * edgeCount + edgeCount * edgeCount;
  return (
    nodeCount <= MAX_INTRA_REFINEMENT_NODES &&
    edgeCount <= MAX_INTRA_REFINEMENT_EDGES &&
    candidateWork * geometryWork <= MAX_INTRA_REFINEMENT_WORK
  );
}

export function shouldEvaluateIntraTerritoryGeometry(nodeCount: number, edgeCount: number): boolean {
  return nodeCount > 0 && edgeCount > 0 &&
    nodeCount * edgeCount + edgeCount * edgeCount <= MAX_INTRA_EVALUATION_WORK;
}

export function resolveSemanticCausalTier(n: NodeSpatialLayout): number {
  const cls = n.class;
  if (cls === "evidence") return 0;
  if (cls === "claim" || cls === "question" || cls === "unclassified") return 1;
  if (cls === "option" || cls === "decision") return 2;
  if (cls === "outcome" || cls === "goal" || cls === "principle") return 3;
  const r = Number.isFinite(n.rank) ? n.rank : 2;
  if (r <= 1) return 0;
  if (r === 2) return 1;
  if (r <= 4) return 2;
  return 3;
}

export function evaluateIntraTerritoryLayoutCost(
  coordByCleanId: ReadonlyMap<string, { dx: number; dy: number }>,
  intraEdges: ReadonlyArray<{ s: string; t: string }>,
  mode: "2d" | "3d",
  algo: LayoutAlgorithmId = "dag_layered",
): { crossings: number; occlusions: number; spanCost: number; totalScore: number } {
  const is3d = mode === "3d";
  const cardW = is3d ? 168 : 228;
  const cardH = is3d ? 108 : 82;
  const padX = is3d ? 4 : 8;
  const padY = is3d ? 4 : 10;
  const rw = cardW + padX * 2;
  const rh = cardH + padY * 2;
  const boxOffsetX = is3d ? -cardW * 0.5 - padX : -padX;
  const boxOffsetY = is3d ? -cardH * 0.5 - padY : -padY;

  const segments: LayoutSegment[] = [];

  let occlusions = 0;
  let spanCost = 0;
  const backwardWeight = algo === "dag_layered" || algo === "chronological" ? 420 : 280;
  const sameColWeight = algo === "dag_layered" ? 110 : 45;
  const cardBoxes: CardBox[] = [];
  const cardGrid: SpatialGrid = new Map();
  for (const [id, point] of coordByCleanId.entries()) {
    const box = { id, x: point.dx + boxOffsetX, y: point.dy + boxOffsetY, w: rw, h: rh };
    const index = cardBoxes.push(box) - 1;
    addToSpatialGrid(cardGrid, index, box.x, box.x + box.w, box.y, box.y + box.h);
  }

  for (const e of intraEdges) {
    const pS = coordByCleanId.get(e.s);
    const pT = coordByCleanId.get(e.t);
    if (!pS || !pT) continue;

    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    if (is3d) {
      x1 = pS.dx;
      y1 = pS.dy;
      x2 = pT.dx;
      y2 = pT.dy;
    } else {
      x1 = pS.dx + cardW;
      y1 = pS.dy + cardH * 0.5;
      x2 = pT.dx;
      y2 = pT.dy + cardH * 0.5;
    }
    const minX = x1 < x2 ? x1 : x2;
    const maxX = x1 > x2 ? x1 : x2;
    const minY = y1 < y2 ? y1 : y2;
    const maxY = y1 > y2 ? y1 : y2;
    segments.push({ s: e.s, t: e.t, x1, y1, x2, y2, minX, maxX, minY, maxY });

    const dy = Math.abs(pT.dy - pS.dy);
    const dx = Math.abs(pT.dx - pS.dx);
    const backwardPenalty =
      pS.dx > pT.dx + 12 ? backwardWeight : pS.dx >= pT.dx - 12 ? sameColWeight : 0;
    spanCost += dy * 0.9 + dx * 0.22 + backwardPenalty;

    for (const index of querySpatialGrid(cardGrid, minX, maxX, minY, maxY)) {
      const box = cardBoxes[index];
      if (box.id === e.s || box.id === e.t) continue;
      if (segmentIntersectsCardBox2D(x1, y1, x2, y2, box.x, box.y, box.w, box.h)) {
        occlusions++;
      }
    }
  }

  let crossings = 0;
  const segmentGrid: SpatialGrid = new Map();
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    addToSpatialGrid(segmentGrid, i, segment.minX, segment.maxX, segment.minY, segment.maxY);
  }
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (const j of querySpatialGrid(segmentGrid, a.minX, a.maxX, a.minY, a.maxY)) {
      if (j <= i) continue;
      const b = segments[j];
      if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY) continue;
      if (a.s === b.s || a.s === b.t || a.t === b.s || a.t === b.t) continue;
      if (segmentsProperlyIntersect2D(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2)) {
        crossings++;
      }
    }
  }

  return {
    crossings,
    occlusions,
    spanCost,
    totalScore: crossings * 10000 + occlusions * 3800 + Math.round(spanCost),
  };
}

export interface MinNodeSeparationOptions {
  /** When true, separates full `(minGapX, minGapY)` within each Z band (`|dz| < minGapZ`) and applies gentle vertical-sightline XY clearance across distinct Z bands. */
  volumetric3d?: boolean;
  /** Vertical altitude difference above which two volumetric 3D nodes sit on distinct decks. */
  minGapZ?: number;
  /** Minimum XY stagger kept between nodes on distinct volumetric 3D decks so vertical sightlines stay clear. */
  minSightlineXY?: number;
  /** Minimum Euclidean 3D distance enforced between any two nodes in volumetric 3D space. */
  minDist3d?: number;
}

export function enforceMinNodeSeparation(
  coords: Array<{ key: string; dx: number; dy: number; dz?: number; pinOrder: number }>,
  minGapX: number,
  minGapY: number,
  baseStartX: number,
  baseStartY: number,
  options?: MinNodeSeparationOptions,
) {
  if (coords.length <= 1) return;
  const volumetric3d = Boolean(options?.volumetric3d);
  const minGapZ = options?.minGapZ ?? 104;
  const minSightlineXY = options?.minSightlineXY ?? 60;
  const minDist3d = options?.minDist3d ?? 124;
  // Compact 3D corridors can still move a node across a broad-phase bucket in
  // the final sweep.  Give large scenes a few extra convergence passes so the
  // deterministic safety invariant reaches a stable fixed point.
  const maxPasses = coords.length > 120 ? 32 : 40;

  // The old all-pairs sweep made volumetric layouts quadratic in both the number of
  // nodes and the number of convergence passes.  A 3K-node territory could therefore
  // spend hundreds of millions of iterations in this final safety pass.  Keep the
  // exact overlap predicate below, but use a broad phase with deterministic spatial
  // buckets.  Buckets are rebuilt once per pass because coordinates move during the
  // sweep.  The XY index is intentionally retained for 3D too.  Nodes on different
  // Z decks still need the vertical-sightline clearance check, so a Z-only index
  // would miss those pairs.
  const cellX = Math.max(1, minGapX);
  const cellY = Math.max(1, minGapY);
  const cellZ = Math.max(1, minGapZ);
  const sightlineCell = Math.max(1, minSightlineXY);
  const xyCellKey = (x: number, y: number) =>
    `${Math.floor(x / cellX)}:${Math.floor(y / cellY)}`;
  const sightlineCellKey = (x: number, y: number) =>
    `${Math.floor(x / sightlineCell)}:${Math.floor(y / sightlineCell)}`;
  const xyzCellKey = (x: number, y: number, z: number) =>
    `${Math.floor(x / cellX)}:${Math.floor(y / cellY)}:${Math.floor(z / cellZ)}`;
  const addBucket = (grid: Map<string, number[]>, key: string, index: number) => {
    const bucket = grid.get(key);
    if (bucket) bucket.push(index);
    else grid.set(key, [index]);
  };
  const collectBucketCandidates = (
    grid: Map<string, number[]>,
    x: number,
    y: number,
    z: number,
    radiusX: number,
    radiusY: number,
    radiusZ: number,
    includeZ: boolean,
    gridCellX: number,
    gridCellY: number,
    candidates: number[],
    seen: Int32Array,
    stamp: number,
  ) => {
    const addCandidates = (bucket: number[] | undefined) => {
      if (!bucket) return;
      for (const index of bucket) {
        if (seen[index] === stamp) continue;
        seen[index] = stamp;
        candidates.push(index);
      }
    };
    const ix = Math.floor(x / gridCellX);
    const iy = Math.floor(y / gridCellY);
    const iz = Math.floor(z / cellZ);
    for (let ox = -radiusX; ox <= radiusX; ox++) {
      for (let oy = -radiusY; oy <= radiusY; oy++) {
        if (includeZ) {
          for (let oz = -radiusZ; oz <= radiusZ; oz++) {
            addCandidates(grid.get(`${ix + ox}:${iy + oy}:${iz + oz}`));
          }
        } else {
          addCandidates(grid.get(`${ix + ox}:${iy + oy}`));
        }
      }
    }
  };

  for (let pass = 0; pass < maxPasses; pass++) {
    const xyGrid = new Map<string, number[]>();
    const sightlineGrid = new Map<string, number[]>();
    const xyzGrid = new Map<string, number[]>();
    const currentXYKeys = new Array<string | undefined>(coords.length);
    const currentSightlineKeys = new Array<string | undefined>(coords.length);
    const currentXYZKeys = new Array<string | undefined>(coords.length);
    for (let index = 0; index < coords.length; index++) {
      const c = coords[index];
      if (volumetric3d) {
        const sightKey = sightlineCellKey(c.dx, c.dy);
        const xyzKey = xyzCellKey(c.dx, c.dy, c.dz ?? 0);
        currentSightlineKeys[index] = sightKey;
        currentXYZKeys[index] = xyzKey;
        addBucket(sightlineGrid, sightKey, index);
        addBucket(xyzGrid, xyzKey, index);
      } else {
        const xyKey = xyCellKey(c.dx, c.dy);
        currentXYKeys[index] = xyKey;
        addBucket(xyGrid, xyKey, index);
      }

    }

    const reindexMovedNode = (index: number) => {
      const c = coords[index];
      if (volumetric3d) {
        const sightKey = sightlineCellKey(c.dx, c.dy);
        if (sightKey !== currentSightlineKeys[index]) {
          currentSightlineKeys[index] = sightKey;
          addBucket(sightlineGrid, sightKey, index);
        }
        const xyzKey = xyzCellKey(c.dx, c.dy, c.dz ?? 0);
        if (xyzKey !== currentXYZKeys[index]) {
          currentXYZKeys[index] = xyzKey;
          addBucket(xyzGrid, xyzKey, index);
        }
      } else {
        const xyKey = xyCellKey(c.dx, c.dy);
        if (xyKey !== currentXYKeys[index]) {
          currentXYKeys[index] = xyKey;
          addBucket(xyGrid, xyKey, index);
        }
      }
    };

    let movedAny = false;
    const seenCandidates = new Int32Array(coords.length);
    const candidates: number[] = [];
    let candidateStamp = 0;
    for (let i = 0; i < coords.length; i++) {
      const a = coords[i];
      candidates.length = 0;
      candidateStamp++;
      if (candidateStamp === 2_147_483_647) {
        seenCandidates.fill(0);
        candidateStamp = 1;
      }
      // A radius of two keeps the broad phase conservative when a node crosses a
      // bucket boundary after an earlier pair in the same pass moved it.  Under the
      // normal predicate a valid pair lives in an adjacent bucket at most.
      if (volumetric3d) {
        // Distinct Z decks only need the smaller sightline clearance.  A compact
        // XY cell avoids collecting every node stacked in one column of the 3D
        // corridor, which would reintroduce a near-quadratic candidate set.
        collectBucketCandidates(
          sightlineGrid,
          a.dx,
          a.dy,
          a.dz ?? 0,
          Math.ceil(minSightlineXY / sightlineCell),
          Math.ceil(minSightlineXY / sightlineCell),
          0,
          false,
          sightlineCell,
          sightlineCell,
          candidates,
          seenCandidates,
          candidateStamp,
        );
        collectBucketCandidates(
          xyzGrid,
          a.dx,
          a.dy,
          a.dz ?? 0,
          2,
          2,
          2,
          true,
          cellX,
          cellY,
          candidates,
          seenCandidates,
          candidateStamp,
        );
      } else {
        collectBucketCandidates(
          xyGrid,
          a.dx,
          a.dy,
          a.dz ?? 0,
          2,
          2,
          0,
          false,
          cellX,
          cellY,
          candidates,
          seenCandidates,
          candidateStamp,
        );
      }

      // Bucket insertion and traversal are deterministic, so a reused candidate
      // array avoids the per-node Set/Array.from/sort allocation on dense scenes.
      for (const j of candidates) {
        if (j <= i) continue;
        const b = coords[j];
        const diffX = b.dx - a.dx;
        const diffY = b.dy - a.dy;
        const absX = Math.abs(diffX);
        const absY = Math.abs(diffY);

        let reqX = minGapX;
        let reqY = minGapY;
        if (volumetric3d) {
          const absZ = Math.abs((b.dz ?? 0) - (a.dz ?? 0));
          if (absZ >= minGapZ) {
            const needXY =
              absZ < minDist3d
                ? Math.ceil(Math.sqrt(Math.max(0, minDist3d * minDist3d - absZ * absZ)))
                : 0;
            reqX = Math.max(minSightlineXY, needXY);
            reqY = Math.max(minSightlineXY, needXY);
          }
        }

        if (absX < reqX && absY < reqY) {
          const penX = reqX - absX;
          const penY = reqY - absY;
          // Push both nodes symmetrically along the axis requiring smaller normalized shift
          // so dense clusters converge smoothly without single-sided chain oscillation.
          if (penX / reqX <= penY / reqY) {
            const signX = diffX === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : diffX > 0 ? 1 : -1;
            const totalShift = penX + 4;
            const halfA = Math.floor(totalShift * 0.5);
            const halfB = totalShift - halfA;
            a.dx = Math.round(a.dx - signX * halfA);
            b.dx = Math.round(b.dx + signX * halfB);
            reindexMovedNode(i);
            reindexMovedNode(j);
          } else {
            const signY = diffY === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : diffY > 0 ? 1 : -1;
            const totalShift = penY + 4;
            const halfA = Math.floor(totalShift * 0.5);
            const halfB = totalShift - halfA;
            a.dy = Math.round(a.dy - signY * halfA);
            b.dy = Math.round(b.dy + signY * halfB);
            reindexMovedNode(i);
            reindexMovedNode(j);
          }
          movedAny = true;
        }
      }
    }
    if (!movedAny) break;
  }

  let minDx = Number.POSITIVE_INFINITY;
  let minDy = Number.POSITIVE_INFINITY;
  for (const c of coords) {
    minDx = Math.min(minDx, c.dx);
    minDy = Math.min(minDy, c.dy);
  }
  if (Number.isFinite(minDx) && Number.isFinite(minDy)) {
    const shiftX = minDx !== baseStartX ? baseStartX - minDx : 0;
    const shiftY = minDy !== baseStartY ? baseStartY - minDy : 0;
    if (shiftX !== 0 || shiftY !== 0) {
      for (const c of coords) {
        c.dx = Math.round(c.dx + shiftX);
        c.dy = Math.round(c.dy + shiftY);
      }
    }
  }
}
