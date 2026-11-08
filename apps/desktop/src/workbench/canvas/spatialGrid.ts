// Uniform 2D spatial grid for fast O(1) cell-bucketed obstacle queries during 2D and 3D edge routing.
import type { CardObstacleBox2D, SculptureObstacle3D } from "./canvasTypes.ts";

export const DEFAULT_SPATIAL_GRID_CELL_SIZE = 256;

export interface SpatialBounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MAX_CELL_SPAN_PER_AXIS = 64;

function packCellKey(cx: number, cy: number): number {
  return (cx & 0xfffff) * 0x100000 + (cy & 0xfffff);
}

/**
 * Uniform spatial hash grid over axis-aligned 2D bounding boxes (`cellSize = 256` world units).
 * - Rebuilt in O(N) once per frame's routing pass from `CardObstacleBox2D[]` or `SculptureObstacle3D[]`.
 * - `queryRect(minX, minY, maxX, maxY)` returns all items overlapping `[minX, minY, maxX, maxY]`
 *   in their original insertion order without duplicate entries.
 */
export class UniformSpatialGrid<T> {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private items: ReadonlyArray<T> = [];
  private boundsMinX = new Float64Array(64);
  private boundsMinY = new Float64Array(64);
  private boundsMaxX = new Float64Array(64);
  private boundsMaxY = new Float64Array(64);
  private seenStamp = new Int32Array(64);
  private currentStamp = 1;
  private readonly cells = new Map<number, number[]>();
  private readonly bucketPool: number[][] = [];
  private readonly matchedIndices: number[] = [];

  constructor(cellSize = DEFAULT_SPATIAL_GRID_CELL_SIZE) {
    this.cellSize = Math.max(16, cellSize);
    this.invCellSize = 1 / this.cellSize;
  }

  private ensureCapacity(count: number): void {
    if (count <= this.boundsMinX.length) return;
    let nextCap = this.boundsMinX.length;
    while (nextCap < count) {
      nextCap *= 2;
    }
    this.boundsMinX = new Float64Array(nextCap);
    this.boundsMinY = new Float64Array(nextCap);
    this.boundsMaxX = new Float64Array(nextCap);
    this.boundsMaxY = new Float64Array(nextCap);
    this.seenStamp = new Int32Array(nextCap);
    this.currentStamp = 1;
  }

  clear(): void {
    for (const bucket of this.cells.values()) {
      bucket.length = 0;
      this.bucketPool.push(bucket);
    }
    this.cells.clear();
    this.items = [];
  }

  rebuild(items: ReadonlyArray<T>, getBounds: (item: T) => SpatialBounds2D): void {
    this.clear();
    this.items = items;
    const n = items.length;
    if (n === 0) return;
    this.ensureCapacity(n);

    for (let i = 0; i < n; i++) {
      const b = getBounds(items[i]);
      const minX = Math.min(b.minX, b.maxX);
      const maxX = Math.max(b.minX, b.maxX);
      const minY = Math.min(b.minY, b.maxY);
      const maxY = Math.max(b.minY, b.maxY);
      this.boundsMinX[i] = minX;
      this.boundsMinY[i] = minY;
      this.boundsMaxX[i] = maxX;
      this.boundsMaxY[i] = maxY;

      const cMinX = Math.floor(minX * this.invCellSize);
      const cMaxX = Math.min(cMinX + MAX_CELL_SPAN_PER_AXIS, Math.floor(maxX * this.invCellSize));
      const cMinY = Math.floor(minY * this.invCellSize);
      const cMaxY = Math.min(cMinY + MAX_CELL_SPAN_PER_AXIS, Math.floor(maxY * this.invCellSize));

      for (let cy = cMinY; cy <= cMaxY; cy++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          const key = packCellKey(cx, cy);
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = this.bucketPool.pop() ?? [];
            this.cells.set(key, bucket);
          }
          bucket.push(i);
        }
      }
    }
  }

  queryRect(minX: number, minY: number, maxX: number, maxY: number, out: T[] = []): T[] {
    out.length = 0;
    const n = this.items.length;
    if (n === 0 || maxX < minX || maxY < minY) {
      return out;
    }

    let stamp = (this.currentStamp + 1) | 0;
    if (stamp <= 0) {
      this.seenStamp.fill(0);
      stamp = 1;
    }
    this.currentStamp = stamp;

    const cMinX = Math.floor(minX * this.invCellSize);
    const cMaxX = Math.floor(maxX * this.invCellSize);
    const cMinY = Math.floor(minY * this.invCellSize);
    const cMaxY = Math.floor(maxY * this.invCellSize);

    const matched = this.matchedIndices;
    matched.length = 0;

    for (let cy = cMinY; cy <= cMaxY; cy++) {
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        const bucket = this.cells.get(packCellKey(cx, cy));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const idx = bucket[k];
          if (this.seenStamp[idx] === stamp) continue;
          this.seenStamp[idx] = stamp;
          if (
            this.boundsMaxX[idx] >= minX &&
            this.boundsMinX[idx] <= maxX &&
            this.boundsMaxY[idx] >= minY &&
            this.boundsMinY[idx] <= maxY
          ) {
            matched.push(idx);
          }
        }
      }
    }

    if (matched.length > 1) {
      matched.sort((a, b) => a - b);
    }
    for (let i = 0; i < matched.length; i++) {
      out.push(this.items[matched[i]]);
    }
    return out;
  }

  /**
   * Queries items overlapping the diagonal corridor around `(sx, sy) -> (tx, ty)` within the
   * bounding envelope `[minX, minY, maxX, maxY]`, visiting only the grid rows in each column
   * that lie within `padY` of the chord when the span is large in both X and Y.
   */
  queryCorridor(
    sx: number,
    sy: number,
    tx: number,
    ty: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    padX: number,
    padY: number,
    out: T[] = [],
  ): T[] {
    const dx = tx - sx;
    const dy = ty - sy;
    if (
      Math.abs(dx) <= this.cellSize * 3 ||
      Math.abs(dy) <= this.cellSize * 3 ||
      maxX - minX <= this.cellSize * 3 ||
      maxY - minY <= this.cellSize * 3
    ) {
      return this.queryRect(minX, minY, maxX, maxY, out);
    }

    out.length = 0;
    const n = this.items.length;
    if (n === 0 || maxX < minX || maxY < minY) {
      return out;
    }

    let stamp = (this.currentStamp + 1) | 0;
    if (stamp <= 0) {
      this.seenStamp.fill(0);
      stamp = 1;
    }
    this.currentStamp = stamp;

    const cMinX = Math.floor(minX * this.invCellSize);
    const cMaxX = Math.floor(maxX * this.invCellSize);
    const cMinY = Math.floor(minY * this.invCellSize);
    const cMaxY = Math.floor(maxY * this.invCellSize);

    const matched = this.matchedIndices;
    matched.length = 0;

    for (let cx = cMinX; cx <= cMaxX; cx++) {
      const colX0 = cx * this.cellSize - padX;
      const colX1 = (cx + 1) * this.cellSize + padX;
      const t0 = Math.max(0, Math.min(1, (colX0 - sx) / dx));
      const t1 = Math.max(0, Math.min(1, (colX1 - sx) / dx));
      const y0 = sy + dy * t0;
      const y1 = sy + dy * t1;
      const colMinY = Math.max(minY, Math.min(y0, y1) - padY);
      const colMaxY = Math.min(maxY, Math.max(y0, y1) + padY);
      const rowMin = Math.max(cMinY, Math.floor(colMinY * this.invCellSize));
      const rowMax = Math.min(cMaxY, Math.floor(colMaxY * this.invCellSize));

      for (let cy = rowMin; cy <= rowMax; cy++) {
        const bucket = this.cells.get(packCellKey(cx, cy));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const idx = bucket[k];
          if (this.seenStamp[idx] === stamp) continue;
          this.seenStamp[idx] = stamp;
          if (
            this.boundsMaxX[idx] >= minX &&
            this.boundsMinX[idx] <= maxX &&
            this.boundsMaxY[idx] >= colMinY &&
            this.boundsMinY[idx] <= colMaxY
          ) {
            matched.push(idx);
          }
        }
      }
    }

    if (matched.length > 1) {
      matched.sort((a, b) => a - b);
    }
    for (let i = 0; i < matched.length; i++) {
      out.push(this.items[matched[i]]);
    }
    return out;
  }
}

export function cardObstacleBounds2D(box: CardObstacleBox2D): SpatialBounds2D {
  return {
    minX: box.x,
    minY: box.y,
    maxX: box.x + box.w,
    maxY: box.y + box.h,
  };
}

export function sculptureObstacleBounds3D(ob: SculptureObstacle3D): SpatialBounds2D {
  const clearRadius = 88 * (ob.scale3d ?? 1.0);
  return {
    minX: ob.wx - clearRadius,
    minY: ob.wy - clearRadius,
    maxX: ob.wx + clearRadius,
    maxY: ob.wy + clearRadius,
  };
}
