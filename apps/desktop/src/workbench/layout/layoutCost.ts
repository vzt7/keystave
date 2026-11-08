// Causal tiers, intra-territory layout cost and minimum node separation.
import type { LayoutAlgorithmId, NodeSpatialLayout } from "../core/types.ts";
import { segmentIntersectsCardBox2D, segmentsProperlyIntersect2D } from "./layoutGeometry.ts";

export function resolveSemanticCausalTier(n: NodeSpatialLayout): number {
  const nt = (n.node_type || "").toLowerCase();
  if (
    nt === "fact" ||
    nt === "canon" ||
    nt === "incident" ||
    nt === "metric" ||
    nt === "经历" ||
    nt === "往事" ||
    nt === "摘录" ||
    nt === "设定" ||
    n.layer === 1
  ) {
    return 0;
  }
  if (
    nt === "note" ||
    nt === "hypothesis" ||
    nt === "clue" ||
    nt === "foreshadow" ||
    nt === "world_lore" ||
    nt === "idea" ||
    nt === "workaround" ||
    nt === "draft" ||
    nt === "觉察" ||
    nt === "心结" ||
    nt === "思辨" ||
    nt === "伏笔" ||
    nt === "闪念" ||
    nt === "轶事" ||
    nt === "存疑" ||
    nt === "脑洞" ||
    n.layer === 2 ||
    n.layer === 3
  ) {
    return 1;
  }
  if (
    nt === "decision" ||
    nt === "scene" ||
    nt === "adr" ||
    nt === "guideline" ||
    nt === "抉择" ||
    nt === "转折" ||
    nt === "新解" ||
    nt === "名场面" ||
    n.layer === 4
  ) {
    return 2;
  }
  if (
    nt === "outcome" ||
    nt === "principle" ||
    nt === "payoff" ||
    nt === "theme" ||
    nt === "invariant" ||
    nt === "心法" ||
    nt === "家风" ||
    nt === "通识" ||
    nt === "法则" ||
    nt === "结果" ||
    n.layer >= 5
  ) {
    return 3;
  }
  return 1;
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

export function enforceMinNodeSeparation(
  coords: Array<{ key: string; dx: number; dy: number; pinOrder: number }>,
  minGapX: number,
  minGapY: number,
  baseStartX: number,
  baseStartY: number,
) {
  if (coords.length <= 1) return;
  for (let pass = 0; pass < 10; pass++) {
    let movedAny = false;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const a = coords[i];
        const b = coords[j];
        const diffX = b.dx - a.dx;
        const diffY = b.dy - a.dy;
        const absX = Math.abs(diffX);
        const absY = Math.abs(diffY);
        if (absX < minGapX && absY < minGapY) {
          const penX = minGapX - absX;
          const penY = minGapY - absY;
          // Push the later node (`b`) along the axis requiring smaller normalized shift
          if (penX / minGapX <= penY / minGapY) {
            const signX = diffX >= 0 ? 1 : -1;
            b.dx = Math.round(b.dx + signX * (penX + 4));
          } else {
            const signY = diffY >= 0 ? 1 : -1;
            b.dy = Math.round(b.dy + signY * (penY + 4));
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
    const shiftX = minDx < baseStartX ? baseStartX - minDx : 0;
    const shiftY = minDy < baseStartY ? baseStartY - minDy : 0;
    if (shiftX !== 0 || shiftY !== 0) {
      for (const c of coords) {
        c.dx = Math.round(c.dx + shiftX);
        c.dy = Math.round(c.dy + shiftY);
      }
    }
  }
}
