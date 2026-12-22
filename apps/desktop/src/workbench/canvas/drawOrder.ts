// O(V + k log k) layered draw-order partitioning for 2D node cards and 3D captions.
// Replaces per-frame O(V log V) full-array sorts by grouping steady-state nodes into
// constant-rank buckets (`0`, `10`, `16`) and sorting only the O(k) transitioning or
// emphasized nodes (`k << V`).
import {
  computeNodeCanvasLayerRank,
  type NodeCanvasLayerRankInput,
} from "./nodeRenderModel.ts";

export interface LayeredNodeSortProbe extends NodeCanvasLayerRankInput {
  depth?: number;
}

interface RankedEntry<T> {
  item: T;
  rank: number;
  depth: number;
}

const RANK_EPS = 1e-6;

function sortRankedBucket<T>(bucket: RankedEntry<T>[]): void {
  if (bucket.length <= 1) return;
  bucket.sort((a, b) => a.rank - b.rank || b.depth - a.depth);
}

/**
 * Orders `items` in non-decreasing `computeNodeCanvasLayerRank` order (breaking ties by
 * descending `depth` when provided, else preserving input order) in O(V + k log k) time.
 */
export function orderItemsByCanvasLayerRank<T>(
  items: readonly T[],
  getProbe: (item: T) => LayeredNodeSortProbe,
): T[] {
  const n = items.length;
  if (n <= 1) return items.slice();

  const dimmedRest: T[] = [];
  const fgBelow10: RankedEntry<T>[] = [];
  const outsideSpotlightRest: T[] = [];
  const fgBetween10And16: RankedEntry<T>[] = [];
  const inSpotlightRest: T[] = [];
  const fgAbove16: RankedEntry<T>[] = [];

  for (let i = 0; i < n; i += 1) {
    const item = items[i];
    const probe = getProbe(item);
    const expand = Math.max(
      0,
      Math.min(1, Number.isFinite(probe.expandMix) ? probe.expandMix : 0),
    );
    const spot = Math.max(
      0,
      Math.min(1, Number.isFinite(probe.spotMix ?? 1) ? (probe.spotMix ?? 1) : 1),
    );

    // Fast path 1: dimmed / other-doc at rest (rank === 0)
    if ((!probe.isSelectable || probe.isOtherDoc) && expand <= RANK_EPS) {
      dimmedRest.push(item);
      continue;
    }

    // Fast path 2: selectable resting node with no focus/selection/hover/entity/expand
    if (
      probe.isSelectable &&
      !probe.isOtherDoc &&
      !probe.isFocused &&
      !probe.isSelected &&
      !probe.isHovered &&
      !probe.isHighlightedEntity &&
      expand <= RANK_EPS
    ) {
      if (probe.inSpotlight === false && spot <= RANK_EPS) {
        // rank === 10
        outsideSpotlightRest.push(item);
        continue;
      }
      if (probe.inSpotlight !== false && spot >= 1 - RANK_EPS) {
        // rank === 16
        inSpotlightRest.push(item);
        continue;
      }
    }

    const rank = computeNodeCanvasLayerRank(probe);
    const entry: RankedEntry<T> = {
      item,
      rank,
      depth: probe.depth ?? 0,
    };
    if (rank < 10) {
      fgBelow10.push(entry);
    } else if (rank < 16) {
      fgBetween10And16.push(entry);
    } else {
      fgAbove16.push(entry);
    }
  }

  sortRankedBucket(fgBelow10);
  sortRankedBucket(fgBetween10And16);
  sortRankedBucket(fgAbove16);

  const out: T[] = new Array(n);
  let cursor = 0;
  for (let i = 0; i < dimmedRest.length; i += 1) out[cursor++] = dimmedRest[i];
  for (let i = 0; i < fgBelow10.length; i += 1) out[cursor++] = fgBelow10[i].item;
  for (let i = 0; i < outsideSpotlightRest.length; i += 1) out[cursor++] = outsideSpotlightRest[i];
  for (let i = 0; i < fgBetween10And16.length; i += 1) out[cursor++] = fgBetween10And16[i].item;
  for (let i = 0; i < inSpotlightRest.length; i += 1) out[cursor++] = inSpotlightRest[i];
  for (let i = 0; i < fgAbove16.length; i += 1) out[cursor++] = fgAbove16[i].item;
  return out;
}

// Stable depth order for alpha blending. Bins partition the numeric range
// only. Every nontrivial bin still compares the original double depths.
const DEPTH_BINS = 4096;
const binEnds = new Uint32Array(DEPTH_BINS);
let binIndices = new Uint16Array(0);

export function orderByDepth3D<T extends [string, { depth: number }]>(items: T[]): T[] {
  const n = items.length;
  if (n < 512) return items.sort((a, b) => b[1].depth - a[1].depth);
  let near = Infinity;
  let far = -Infinity;
  let ordered = true;
  for (let i = 0; i < n; i++) {
    const depth = items[i]![1].depth;
    if (depth > near) ordered = false;
    near = Math.min(near, depth);
    far = Math.max(far, depth);
  }
  if (ordered) return items;
  const scale = (DEPTH_BINS - 1) / (far - near);
  if (!Number.isFinite(scale)) return items.sort((a, b) => b[1].depth - a[1].depth);
  if (binIndices.length < n) binIndices = new Uint16Array(n);
  binEnds.fill(0);
  for (let i = 0; i < n; i++) {
    const bin = Math.floor((far - items[i]![1].depth) * scale);
    binIndices[i] = bin;
    binEnds[bin]++;
  }
  let offset = 0;
  for (let i = 0; i < DEPTH_BINS; i++) {
    const size = binEnds[i]!;
    binEnds[i] = offset;
    offset += size;
  }
  const result = new Array<T>(n);
  for (let i = 0; i < n; i++) result[binEnds[binIndices[i]!]++] = items[i]!;
  let start = 0;
  for (const end of binEnds) {
    if (end - start > 32) {
      const group = result.slice(start, end).sort((a, b) => b[1].depth - a[1].depth);
      for (let i = start; i < end; i++) result[i] = group[i - start]!;
    } else {
      for (let i = start + 1; i < end; i++) {
        const item = result[i]!;
        let j = i;
        while (j > start && result[j - 1]![1].depth < item[1].depth) {
          result[j] = result[j - 1]!;
          j--;
        }
        result[j] = item;
      }
    }
    start = end;
  }
  return result;
}
