// Causal tiers, intra-territory layout cost and minimum node separation.
import type { LayoutAlgorithmId, NodeSpatialLayout } from "../core/types.ts";
import { segmentIntersectsCardBox2D, segmentsProperlyIntersect2D } from "./layoutGeometry.ts";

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

  const segments: Array<{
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
  }> = [];

  let occlusions = 0;
  let spanCost = 0;
  const backwardWeight = algo === "dag_layered" || algo === "chronological" ? 420 : 280;
  const sameColWeight = algo === "dag_layered" ? 110 : 45;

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

    for (const [otherId, pO] of coordByCleanId.entries()) {
      if (otherId === e.s || otherId === e.t) continue;
      const rx = pO.dx + boxOffsetX;
      if (rx > maxX || rx + rw < minX) continue;
      const ry = pO.dy + boxOffsetY;
      if (ry > maxY || ry + rh < minY) continue;
      if (segmentIntersectsCardBox2D(x1, y1, x2, y2, rx, ry, rw, rh)) {
        occlusions++;
      }
    }
  }

  let crossings = 0;
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (let j = i + 1; j < segments.length; j++) {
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
  const maxPasses = coords.length > 120 ? 24 : 40;

  for (let pass = 0; pass < maxPasses; pass++) {
    let movedAny = false;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const a = coords[i];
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
          } else {
            const signY = diffY === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : diffY > 0 ? 1 : -1;
            const totalShift = penY + 4;
            const halfA = Math.floor(totalShift * 0.5);
            const halfB = totalShift - halfA;
            a.dy = Math.round(a.dy - signY * halfA);
            b.dy = Math.round(b.dy + signY * halfB);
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
