// Node placement inside a territory for every built-in and plugin layout algorithm.
import { computeWhatIfSwimlaneOffsets } from "../../diffAndWhatIf.ts";
import { wb } from "../core/state.ts";
import type { EdgeCurveLayout, LayoutAlgorithmId, NodeSpatialLayout } from "../core/types.ts";
import { getOrderedWhatIfBranchIds } from "../dock/whatIfModel.ts";
import {
  enforceMinNodeSeparation,
  evaluateIntraTerritoryLayoutCost,
  resolveSemanticCausalTier,
} from "./layoutCost.ts";

export function computeTerritoryNodeOffsets(
  nodesInTerr: NodeSpatialLayout[],
  sceneEdges: EdgeCurveLayout[],
  algo: LayoutAlgorithmId,
  mode: "2d" | "3d",
  orderedBranchIds?: ReadonlyArray<string>,
): Map<string, { dx: number; dy: number }> {
  const result = new Map<string, { dx: number; dy: number }>();
  if (nodesInTerr.length === 0) return result;

  // Partition Mainline (`main`) baseline nodes from Counterfactual (`what-if/*`) nodes:
  // - Mainline nodes are solved independently at the top of the territory so toggling branches never shifts mainline layout.
  // - Counterfactual branches are placed into dedicated Parallel Swimlanes directly beneath the mainline baseline.
  const mainNodes = nodesInTerr.filter((n) => !n.branch_id || n.branch_id === "main");
  const whatIfNodes = nodesInTerr.filter((n) => Boolean(n.branch_id && n.branch_id !== "main"));
  if (whatIfNodes.length > 0 && mainNodes.length > 0) {
    const mainEdges = sceneEdges.filter((e) => !e.branch_id || e.branch_id === "main");
    const mainOffsets = computeTerritoryNodeOffsets(
      mainNodes,
      mainEdges,
      algo,
      mode,
      orderedBranchIds,
    );
    const swimlaneRes = computeWhatIfSwimlaneOffsets({
      mainOffsets,
      whatIfNodes,
      edges: sceneEdges,
      mode,
      orderedBranchIds: orderedBranchIds ?? getOrderedWhatIfBranchIds(),
    });
    for (const [k, pos] of mainOffsets.entries()) {
      result.set(k, pos);
    }
    for (const [k, pos] of swimlaneRes.nodeOffsets.entries()) {
      result.set(k, pos);
    }
    return result;
  }

  const is3d = mode === "3d";
  const baseStartX = is3d ? 148 : 38;
  const baseStartY = is3d ? 118 : 58;
  const minGapX = is3d ? 236 : 272;
  const minGapY = is3d ? 148 : 112;

  const nodeKey = (n: NodeSpatialLayout) => `${n.node_id.replace(/^#/, "")}::${n.branch_id}`;
  const cleanIdOf = (n: NodeSpatialLayout) => n.node_id.replace(/^#/, "");

  if (wb.pluginHost) {
    const customOffsets = wb.pluginHost.evaluateLayoutOffsets(String(algo), {
      nodes: nodesInTerr,
      edges: sceneEdges,
      mode,
    });
    if (customOffsets) {
      for (const n of nodesInTerr) {
        const cleanId = cleanIdOf(n);
        const key = nodeKey(n);
        const pos =
          customOffsets.get(key) ?? customOffsets.get(cleanId) ?? customOffsets.get(n.node_id);
        if (pos) {
          result.set(key, { dx: Math.round(pos.dx), dy: Math.round(pos.dy) });
        }
      }
      if (result.size > 0) {
        return result;
      }
    }
  }

  // Build intra-territory adjacency, outgoing/incoming lists & degree maps
  const inTerritoryIds = new Set<string>(nodesInTerr.map(cleanIdOf));
  const incomingInTerr = new Map<string, string[]>();
  const outgoingInTerr = new Map<string, string[]>();
  const neighborsInTerr = new Map<string, string[]>();
  const degreeMap = new Map<string, number>();
  const intraEdges: Array<{ s: string; t: string }> = [];

  for (const id of inTerritoryIds) {
    incomingInTerr.set(id, []);
    outgoingInTerr.set(id, []);
    neighborsInTerr.set(id, []);
    degreeMap.set(id, 0);
  }
  for (const e of sceneEdges) {
    const s = e.source_id.replace(/^#/, "");
    const tId = e.target_id.replace(/^#/, "");
    if (degreeMap.has(s)) degreeMap.set(s, (degreeMap.get(s) ?? 0) + 1);
    if (degreeMap.has(tId)) degreeMap.set(tId, (degreeMap.get(tId) ?? 0) + 1);
    if (s !== tId && inTerritoryIds.has(s) && inTerritoryIds.has(tId)) {
      const inArr = incomingInTerr.get(tId)!;
      if (!inArr.includes(s)) {
        inArr.push(s);
        intraEdges.push({ s, t: tId });
      }
      const outArr = outgoingInTerr.get(s)!;
      if (!outArr.includes(tId)) outArr.push(tId);
      const nbS = neighborsInTerr.get(s)!;
      if (!nbS.includes(tId)) nbS.push(tId);
      const nbT = neighborsInTerr.get(tId)!;
      if (!nbT.includes(s)) nbT.push(s);
    }
  }

  const placedCoords: Array<{
    key: string;
    cleanId: string;
    branchId: string;
    colGroup: number;
    dx: number;
    dy: number;
    pinOrder: number;
  }> = [];

  if (algo === "dag_layered") {
    // 1. Semantic causal tier (0..3) refined by intra-territory directed edges up to tier 5
    const tierByCleanId = new Map<string, number>();
    for (const n of nodesInTerr) {
      tierByCleanId.set(cleanIdOf(n), resolveSemanticCausalTier(n));
    }
    for (let pass = 0; pass < 5; pass++) {
      for (const n of nodesInTerr) {
        const cid = cleanIdOf(n);
        const curTier = tierByCleanId.get(cid) ?? 1;
        const parents = incomingInTerr.get(cid) ?? [];
        for (const pId of parents) {
          const pTier = tierByCleanId.get(pId) ?? 0;
          // Guard against 2-cycles pushing both nodes to max tier
          const isMutualCycle = (incomingInTerr.get(pId) ?? []).includes(cid);
          if (!isMutualCycle && curTier <= pTier && pTier < 5) {
            tierByCleanId.set(cid, Math.min(5, pTier + 1));
          }
        }
      }
    }

    // 2. Group nodes by causal column
    const rawCols = new Map<number, Array<{ n: NodeSpatialLayout; docIdx: number }>>();
    nodesInTerr.forEach((n, docIdx) => {
      const tVal = tierByCleanId.get(cleanIdOf(n)) ?? 1;
      const list = rawCols.get(tVal) ?? [];
      list.push({ n, docIdx });
      rawCols.set(tVal, list);
    });
    const sortedTiers = Array.from(rawCols.keys()).sort((a, b) => a - b);

    // Max rows per column before splitting into an adjacent sub-column so columns stay balanced
    const maxRowsPerCol =
      sortedTiers.length === 1 && nodesInTerr.length >= 3
        ? 2
        : nodesInTerr.length <= 9
          ? 3
          : nodesInTerr.length <= 20
            ? 4
            : 5;

    const finalColumns: Array<Array<{ n: NodeSpatialLayout; docIdx: number }>> = [];
    for (const tVal of sortedTiers) {
      const group = rawCols.get(tVal)!;
      const tierMemberIds = new Set(group.map((g) => cleanIdOf(g.n)));
      // Sort intra-tier parents before intra-tier children when splitting a large tier into sub-columns
      group.sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        const idA = cleanIdOf(a.n);
        const idB = cleanIdOf(b.n);
        if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
        if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
        const intraInA = (incomingInTerr.get(idA) ?? []).filter((p) => tierMemberIds.has(p)).length;
        const intraInB = (incomingInTerr.get(idB) ?? []).filter((p) => tierMemberIds.has(p)).length;
        if (intraInA !== intraInB) return intraInA - intraInB;
        return a.docIdx - b.docIdx;
      });

      for (let start = 0; start < group.length; start += maxRowsPerCol) {
        finalColumns.push(group.slice(start, start + maxRowsPerCol));
      }
    }

    // 3. Multi-Pass Bi-Directional Sugiyama Barycenter Sweep (Forward 0 -> K-1 & Backward K-1 -> 0)
    const assignedPos = new Map<string, { col: number; row: number; normY: number }>();
    const syncAssignedPos = () => {
      finalColumns.forEach((col, cIdx) => {
        const len = col.length;
        col.forEach((item, rIdx) => {
          assignedPos.set(cleanIdOf(item.n), {
            col: cIdx,
            row: rIdx,
            normY: len <= 1 ? 0.5 : rIdx / (len - 1),
          });
        });
      });
    };
    syncAssignedPos();

    const computeBarycenterForNode = (
      cid: string,
      curCol: number,
      preferUpstream: boolean,
    ): number | null => {
      let weightedSum = 0;
      let totalWeight = 0;
      const parents = incomingInTerr.get(cid) ?? [];
      const children = outgoingInTerr.get(cid) ?? [];

      for (const pId of parents) {
        const pos = assignedPos.get(pId);
        if (!pos) continue;
        const w = pos.col < curCol ? (preferUpstream ? 1.0 : 0.45) : 0.25;
        weightedSum += pos.normY * w;
        totalWeight += w;
      }
      for (const chId of children) {
        const pos = assignedPos.get(chId);
        if (!pos) continue;
        const w = pos.col > curCol ? (!preferUpstream ? 1.0 : 0.45) : 0.25;
        weightedSum += pos.normY * w;
        totalWeight += w;
      }
      return totalWeight > 0 ? weightedSum / totalWeight : null;
    };

    for (let sweep = 0; sweep < 4; sweep++) {
      // Forward pass (Left -> Right)
      for (let c = 0; c < finalColumns.length; c++) {
        const col = finalColumns[c];
        if (col.length <= 1) continue;
        col.sort((a, b) => {
          const branchCmp =
            (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
          if (branchCmp !== 0) return branchCmp;
          const bA = computeBarycenterForNode(cleanIdOf(a.n), c, true);
          const bB = computeBarycenterForNode(cleanIdOf(b.n), c, true);
          if (bA !== null && bB !== null && Math.abs(bA - bB) > 0.01) {
            return bA - bB;
          }
          return a.docIdx - b.docIdx;
        });
        syncAssignedPos();
      }

      // Backward pass (Right -> Left)
      for (let c = finalColumns.length - 1; c >= 0; c--) {
        const col = finalColumns[c];
        if (col.length <= 1) continue;
        col.sort((a, b) => {
          const branchCmp =
            (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
          if (branchCmp !== 0) return branchCmp;
          const bA = computeBarycenterForNode(cleanIdOf(a.n), c, false);
          const bB = computeBarycenterForNode(cleanIdOf(b.n), c, false);
          if (bA !== null && bB !== null && Math.abs(bA - bB) > 0.01) {
            return bA - bB;
          }
          return a.docIdx - b.docIdx;
        });
        syncAssignedPos();
      }
    }

    const stepX = is3d ? 264 : 286;
    const stepY = is3d ? 162 : 122;
    const maxRows = Math.max(1, ...finalColumns.map((col) => col.length));

    finalColumns.forEach((colItems, colIdx) => {
      const centerOffY = ((maxRows - colItems.length) * stepY) * 0.5;
      const staggerY = (colIdx % 2) * (is3d ? 20 : 16);
      colItems.forEach((item, rowInCol) => {
        const dx = Math.round(baseStartX + colIdx * stepX);
        const dy = Math.round(baseStartY + centerOffY + rowInCol * stepY + staggerY);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: colIdx,
          dx,
          dy,
          pinOrder: colIdx * 100 + rowInCol,
        });
      });
    });
  } else if (algo === "chronological") {
    // Left -> Right Chronological Time Columns (`TIME`):
    // - Never reverses odd rows right-to-left (which would force Left-Input / Right-Output 2D cards into backward loops).
    // - For small territories (`<= 5` nodes): places nodes in a single Left -> Right chronological stream (`col = 0 .. N-1`)
    //   with vertical `Y` stepped by semantic causal tier + alternating wave (`>= 54px` vertical separation between consecutive
    //   columns) so skip-edges (`col 0 -> col 2`) pass cleanly above/below intermediate cards.
    // - For larger territories (`> 5` nodes): partitions chronological nodes into Left -> Right Time Window Columns
    //   (`col = Math.floor(rank / rowsPerCol)`), stacking events within each time window vertically (`row = rank % rowsPerCol`)
    //   and aligning rows by barycenter so every cross-window edge flows strictly Left -> Right!
    const normalizeNodeDate = (n: NodeSpatialLayout): string | null => {
      const raw = String(n.event_time ?? "").trim().replace(/^@/, "").trim();
      if (!raw || raw === "9999-99-99" || raw === "1970-01-01" || raw.startsWith("1970-01-01T")) {
        return null;
      }
      return raw;
    };

    const sorted = nodesInTerr
      .map((n, docIdx) => ({ n, docIdx, dateKey: normalizeNodeDate(n) }))
      .sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        const etA = a.dateKey ?? "9999-99-99";
        const etB = b.dateKey ?? "9999-99-99";
        if (etA !== etB) return etA.localeCompare(etB);
        if (a.n.recorded_at !== b.n.recorded_at) {
          return a.n.recorded_at.localeCompare(b.n.recorded_at);
        }
        return a.docIdx - b.docIdx;
      });

    const datedItems = sorted.filter((it) => it.dateKey !== null);
    const undatedItems = sorted.filter((it) => it.dateKey === null);
    const distinctDateBuckets = new Map<string, typeof sorted>();
    for (const it of datedItems) {
      const k = it.dateKey!;
      const list = distinctDateBuckets.get(k) ?? [];
      list.push(it);
      distinctDateBuckets.set(k, list);
    }
    const totalDistinctBuckets =
      distinctDateBuckets.size + (undatedItems.length > 0 ? 1 : 0);

    if (sorted.length <= 5 && totalDistinctBuckets === sorted.length) {
      const stepX = is3d ? 256 : 272;
      const tierStepY = is3d ? 44 : 38;
      const waveStepY = is3d ? 38 : 34;
      sorted.forEach((item, rank) => {
        const tier = resolveSemanticCausalTier(item.n);
        const wave = (rank % 2 === 0 ? 0 : 1) * waveStepY + (rank % 3 === 2 ? -18 : 0);
        const dx = Math.round(baseStartX + rank * stepX);
        const dy = Math.round(baseStartY + tier * tierStepY + wave);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: rank,
          dx,
          dy,
          pinOrder: rank,
        });
      });
    } else {
      const timeColumns: Array<Array<{ n: NodeSpatialLayout; docIdx: number; chronoRank: number }>> = [];
      const sortIntraColumn = (
        slice: Array<{ n: NodeSpatialLayout; docIdx: number; chronoRank: number }>,
      ) => {
        slice.sort((a, b) => {
          const idA = cleanIdOf(a.n);
          const idB = cleanIdOf(b.n);
          if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
          if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
          return a.chronoRank - b.chronoRank;
        });
      };

      if (totalDistinctBuckets >= 1 && totalDistinctBuckets <= 5) {
        // Group nodes of the exact same date into the same vertical time column
        const maxRowsPerDateCol = sorted.length <= 8 ? 3 : 4;
        let globalRankOffset = 0;
        const bucketLists = [
          ...Array.from(distinctDateBuckets.values()),
          ...(undatedItems.length > 0 ? [undatedItems] : []),
        ];
        for (const bucket of bucketLists) {
          for (let start = 0; start < bucket.length; start += maxRowsPerDateCol) {
            const slice = bucket.slice(start, start + maxRowsPerDateCol).map((it, idx) => ({
              ...it,
              chronoRank: globalRankOffset + start + idx,
            }));
            sortIntraColumn(slice);
            timeColumns.push(slice);
          }
          globalRankOffset += bucket.length;
        }
      } else {
        const numCols = Math.min(5, Math.max(2, Math.ceil(Math.sqrt(sorted.length * 1.5))));
        const rowsPerCol = Math.max(2, Math.ceil(sorted.length / numCols));
        const partitionGroups =
          datedItems.length > 0 && undatedItems.length > 0
            ? [datedItems, undatedItems]
            : [sorted];

        let globalRankOffset = 0;
        for (const group of partitionGroups) {
          for (let start = 0; start < group.length; start += rowsPerCol) {
            const slice = group.slice(start, start + rowsPerCol).map((it, idx) => ({
              ...it,
              chronoRank: globalRankOffset + start + idx,
            }));
            sortIntraColumn(slice);
            timeColumns.push(slice);
          }
          globalRankOffset += group.length;
        }
      }

      const stepX = is3d ? 256 : 272;
      const stepY = is3d ? 160 : 128;
      const maxRows = Math.max(1, ...timeColumns.map((c) => c.length));

      timeColumns.forEach((colItems, colIdx) => {
        const centerOffY = ((maxRows - colItems.length) * stepY) * 0.5;
        const staggerY = maxRows === 1 ? (colIdx % 2) * (is3d ? 22 : 18) : 0;
        colItems.forEach((item, rowInCol) => {
          placedCoords.push({
            key: nodeKey(item.n),
            cleanId: cleanIdOf(item.n),
            branchId: item.n.branch_id,
            colGroup: colIdx,
            dx: Math.round(baseStartX + colIdx * stepX),
            dy: Math.round(baseStartY + centerOffY + rowInCol * stepY + staggerY),
            pinOrder: item.chronoRank,
          });
        });
      });
    }
  } else if (algo === "radial_hub") {
    // Polarized Causal Hub-and-Spoke (`HUB`):
    // - Places the highest-degree/salience Hub node (`degreeSorted[0]`) at the central focal origin `(0, 0)`.
    // - Partitions satellite nodes into a Left Upstream Radial Arc (`dx < 0`) and Right Downstream Radial Arc (`dx > 0`)
    //   based on causal direction relative to the hub:
    //   - Upstream causes/inputs (`sat -> hub`) sit on the Left Arc so their `right -> left` splines flow straight into the hub's left input port.
    //   - Downstream effects/actions (`hub -> sat`) sit on the Right Arc so `hub -> sat` spokes fan out cleanly from the hub's right output port without ever wrapping backward across the hub card!
    const degreeSorted = nodesInTerr
      .map((n, docIdx) => ({
        n,
        docIdx,
        deg: degreeMap.get(cleanIdOf(n)) ?? 0,
      }))
      .sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        if (b.deg !== a.deg) return b.deg - a.deg;
        if (b.n.layer !== a.n.layer) return b.n.layer - a.n.layer;
        return a.docIdx - b.docIdx;
      });

    if (degreeSorted.length === 1) {
      placedCoords.push({
        key: nodeKey(degreeSorted[0].n),
        cleanId: cleanIdOf(degreeSorted[0].n),
        branchId: degreeSorted[0].n.branch_id,
        colGroup: 0,
        dx: baseStartX + (is3d ? 110 : 80),
        dy: baseStartY + (is3d ? 70 : 50),
        pinOrder: 0,
      });
    } else {
      const hubItem = degreeSorted[0];
      const hubId = cleanIdOf(hubItem.n);
      const hubTier = resolveSemanticCausalTier(hubItem.n);
      const hubParents = new Set(incomingInTerr.get(hubId) ?? []);
      const hubChildren = new Set(outgoingInTerr.get(hubId) ?? []);

      placedCoords.push({
        key: nodeKey(hubItem.n),
        cleanId: hubId,
        branchId: hubItem.n.branch_id,
        colGroup: 0,
        dx: 0,
        dy: 0,
        pinOrder: 0,
      });

      // Cluster satellites by neighbor walk so connected satellites sit adjacent on their radial arc
      const rawSatellites = degreeSorted.slice(1);
      const satByCleanId = new Map(rawSatellites.map((item) => [cleanIdOf(item.n), item]));
      const visitedSatIds = new Set<string>();
      const satellites: typeof rawSatellites = [];

      for (const seed of rawSatellites) {
        const seedId = cleanIdOf(seed.n);
        if (visitedSatIds.has(seedId)) continue;
        const queue = [seed];
        visitedSatIds.add(seedId);
        while (queue.length > 0) {
          const cur = queue.shift()!;
          satellites.push(cur);
          const nbs = (neighborsInTerr.get(cleanIdOf(cur.n)) ?? [])
            .map((nbId) => satByCleanId.get(nbId))
            .filter(
              (nb): nb is (typeof rawSatellites)[number] =>
                Boolean(nb) &&
                !visitedSatIds.has(cleanIdOf(nb!.n)) &&
                (nb!.n.branch_id === "main") === (cur.n.branch_id === "main"),
            );
          for (const nb of nbs) {
            visitedSatIds.add(cleanIdOf(nb.n));
            queue.push(nb);
          }
        }
      }

      const upstreamSats: typeof satellites = [];
      const downstreamSats: typeof satellites = [];

      for (const sat of satellites) {
        const sid = cleanIdOf(sat.n);
        const sTier = resolveSemanticCausalTier(sat.n);
        const isParentOfHub = hubParents.has(sid) && !hubChildren.has(sid);
        const isChildOfHub = hubChildren.has(sid);
        if (isParentOfHub) {
          upstreamSats.push(sat);
        } else if (isChildOfHub) {
          downstreamSats.push(sat);
        } else if (sTier < hubTier) {
          upstreamSats.push(sat);
        } else if (sTier > hubTier) {
          downstreamSats.push(sat);
        } else if (upstreamSats.length < downstreamSats.length) {
          upstreamSats.push(sat);
        } else {
          downstreamSats.push(sat);
        }
      }

      // If all satellites fell on the right side and none are direct children of the hub (`hub -> sat`),
      // balance the earliest satellites onto the Left Arc so the hub sits in the middle.
      if (
        upstreamSats.length === 0 &&
        downstreamSats.length >= 2 &&
        downstreamSats.every((s) => !hubChildren.has(cleanIdOf(s.n)))
      ) {
        const moveCount = Math.floor(downstreamSats.length / 2);
        upstreamSats.push(...downstreamSats.splice(0, moveCount));
      }

      const placeArc = (
        arcNodes: typeof satellites,
        sideSign: -1 | 1,
        baseOrderOffset: number,
      ) => {
        if (arcNodes.length === 0) return;
        // Sort within arc so any intra-arc parent sits above its intra-arc child
        const arcMemberIds = new Set(arcNodes.map((a) => cleanIdOf(a.n)));
        arcNodes.sort((a, b) => {
          const idA = cleanIdOf(a.n);
          const idB = cleanIdOf(b.n);
          if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
          if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
          const inA = (incomingInTerr.get(idA) ?? []).filter((p) => arcMemberIds.has(p)).length;
          const inB = (incomingInTerr.get(idB) ?? []).filter((p) => arcMemberIds.has(p)).length;
          if (inA !== inB) return inA - inB;
          return a.docIdx - b.docIdx;
        });

        let cursor = 0;
        let ringIdx = 1;
        while (cursor < arcNodes.length) {
          const arcCap = 4 + (ringIdx - 1) * 2;
          const slice = arcNodes.slice(cursor, cursor + arcCap);
          cursor += slice.length;
          const count = slice.length;

          const baseRx = (is3d ? 286 : 324) + (ringIdx - 1) * (is3d ? 262 : 296);
          const stepY = is3d ? 162 : 128;
          const halfSpan = (count - 1) * 0.5;

          slice.forEach((item, idxInArc) => {
            const normIdx = count <= 1 ? 0 : (idxInArc - halfSpan) / Math.max(1, halfSpan);
            const curvePullX =
              count <= 1 ? 0 : Math.round((1 - normIdx * normIdx) * (is3d ? 38 : 34));
            const staggerY = count === 1 ? (ringIdx % 2 === 1 ? -18 : 18) : 0;
            const dx = sideSign * (baseRx + curvePullX);
            const dy = Math.round((idxInArc - halfSpan) * stepY + staggerY);
            placedCoords.push({
              key: nodeKey(item.n),
              cleanId: cleanIdOf(item.n),
              branchId: item.n.branch_id,
              colGroup: sideSign * ringIdx,
              dx,
              dy,
              pinOrder: baseOrderOffset + ringIdx * 100 + idxInArc + 1,
            });
          });
          ringIdx++;
        }
      };

      placeArc(upstreamSats, -1, 100);
      placeArc(downstreamSats, 1, 500);

      // Normalize radial coordinates so top-left starts cleanly at (baseStartX, baseStartY)
      let minDx = Number.POSITIVE_INFINITY;
      let minDy = Number.POSITIVE_INFINITY;
      for (const c of placedCoords) {
        minDx = Math.min(minDx, c.dx);
        minDy = Math.min(minDy, c.dy);
      }
      for (const c of placedCoords) {
        c.dx = Math.round(c.dx - minDx + baseStartX);
        c.dy = Math.round(c.dy - minDy + baseStartY);
      }
    }
  } else {
    // `compact_matrix` (`GRID`): Left -> Right, Top -> Bottom Corridor Matrix
    // - Never reverses odd rows right-to-left (preserving canonical Left -> Right card flow within every row).
    // - Orders nodes within each row so any intra-row edge `u -> v` has `col(u) < col(v)`.
    // - Uses generous inter-row vertical spacing (`stepY = 138` in 2D -> `56px` empty horizontal corridor between `82px`-tall cards)
    //   and subtle column stagger so inter-row connections glide cleanly through the horizontal corridor between rows.
    const docOrdered = nodesInTerr
      .map((n, docIdx) => ({
        n,
        docIdx,
        inDeg: (incomingInTerr.get(cleanIdOf(n)) ?? []).length,
        tier: resolveSemanticCausalTier(n),
      }))
      .sort((a, b) => {
        const branchCmp = (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
        if (branchCmp !== 0) return branchCmp;
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.inDeg !== b.inDeg) return a.inDeg - b.inDeg;
        return a.docIdx - b.docIdx;
      });

    const nodeByCleanId = new Map(docOrdered.map((item) => [cleanIdOf(item.n), item]));
    const visitedGridIds = new Set<string>();
    const topoWalked: typeof docOrdered = [];

    for (const seed of docOrdered) {
      const seedId = cleanIdOf(seed.n);
      if (visitedGridIds.has(seedId)) continue;
      const queue = [seed];
      visitedGridIds.add(seedId);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        topoWalked.push(cur);
        const curId = cleanIdOf(cur.n);
        const nextIds = [
          ...(outgoingInTerr.get(curId) ?? []),
          ...(neighborsInTerr.get(curId) ?? []),
        ];
        for (const nbId of nextIds) {
          const nbItem = nodeByCleanId.get(nbId);
          if (
            nbItem &&
            !visitedGridIds.has(nbId) &&
            (nbItem.n.branch_id === "main") === (cur.n.branch_id === "main")
          ) {
            visitedGridIds.add(nbId);
            queue.push(nbItem);
          }
        }
      }
    }

    const cols =
      topoWalked.length <= 1 ? 1 : topoWalked.length <= 4 ? 2 : topoWalked.length <= 12 ? 3 : 4;
    const stepX = is3d ? 256 : 284;
    const stepY = is3d ? 168 : 138;

    for (let rowStart = 0; rowStart < topoWalked.length; rowStart += cols) {
      const rowIdx = Math.floor(rowStart / cols);
      const rowSlice = topoWalked.slice(rowStart, rowStart + cols);
      const rowMemberIds = new Set(rowSlice.map((it) => cleanIdOf(it.n)));
      // Ensure intra-row edges always point Left -> Right (`col(u) < col(v)`)
      rowSlice.sort((a, b) => {
        const idA = cleanIdOf(a.n);
        const idB = cleanIdOf(b.n);
        if ((incomingInTerr.get(idB) ?? []).includes(idA)) return -1;
        if ((incomingInTerr.get(idA) ?? []).includes(idB)) return 1;
        const inA = (incomingInTerr.get(idA) ?? []).filter((p) => rowMemberIds.has(p)).length;
        const inB = (incomingInTerr.get(idB) ?? []).filter((p) => rowMemberIds.has(p)).length;
        if (inA !== inB) return inA - inB;
        if (a.tier !== b.tier) return a.tier - b.tier;
        return a.docIdx - b.docIdx;
      });

      rowSlice.forEach((item, colIdx) => {
        const staggerY = (colIdx % 2) * (is3d ? 18 : 14);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: rowIdx + 1,
          dx: Math.round(baseStartX + colIdx * stepX),
          dy: Math.round(baseStartY + rowIdx * stepY + staggerY),
          pinOrder: rowStart + colIdx,
        });
      });
    }
  }

  // 4. Local Transpose & Slot-Swap Crossing/Occlusion Minimization Pass (for DAG columns, Time columns, Radial arcs, and Matrix rows)
  if (intraEdges.length > 0 && placedCoords.length >= 3) {
    const coordByCleanId = new Map<string, { dx: number; dy: number }>();
    for (const c of placedCoords) {
      coordByCleanId.set(c.cleanId, { dx: c.dx, dy: c.dy });
    }
    let bestEval = evaluateIntraTerritoryLayoutCost(coordByCleanId, intraEdges, mode, algo);

    for (let pass = 0; pass < 4 && bestEval.totalScore > 0; pass++) {
      let improved = false;
      for (let i = 0; i < placedCoords.length; i++) {
        for (let j = i + 1; j < placedCoords.length; j++) {
          const a = placedCoords[i];
          const b = placedCoords[j];
          // Preserve column/arc/row assignment and main vs what-if branch grouping
          if (a.colGroup !== b.colGroup) continue;
          if ((a.branchId === "main") !== (b.branchId === "main")) continue;

          // Test swapping slots (dx, dy) between node `a` and node `b`
          const tmpX = a.dx;
          const tmpY = a.dy;
          a.dx = b.dx;
          a.dy = b.dy;
          b.dx = tmpX;
          b.dy = tmpY;
          coordByCleanId.set(a.cleanId, { dx: a.dx, dy: a.dy });
          coordByCleanId.set(b.cleanId, { dx: b.dx, dy: b.dy });

          const candEval = evaluateIntraTerritoryLayoutCost(
            coordByCleanId,
            intraEdges,
            mode,
            algo,
          );
          if (candEval.totalScore < bestEval.totalScore) {
            bestEval = candEval;
            improved = true;
          } else {
            // Revert swap
            b.dx = a.dx;
            b.dy = a.dy;
            a.dx = tmpX;
            a.dy = tmpY;
            coordByCleanId.set(a.cleanId, { dx: a.dx, dy: a.dy });
            coordByCleanId.set(b.cleanId, { dx: b.dx, dy: b.dy });
          }
        }
      }
      if (!improved) break;
    }

    // 5. Skip-Layer Corridor Nudge: if a long edge still passes directly over an intermediate node,
    // test nudging that intermediate node vertically out of the edge's line of sight
    if (bestEval.occlusions > 0) {
      const nudgeCandidates = is3d ? [-74, 74] : [-58, 58];
      for (const item of placedCoords) {
        const origDy = item.dy;
        for (const deltaY of nudgeCandidates) {
          item.dy = origDy + deltaY;
          coordByCleanId.set(item.cleanId, { dx: item.dx, dy: item.dy });
          const candEval = evaluateIntraTerritoryLayoutCost(
            coordByCleanId,
            intraEdges,
            mode,
            algo,
          );
          if (
            candEval.occlusions < bestEval.occlusions &&
            candEval.crossings <= bestEval.crossings
          ) {
            bestEval = candEval;
            break;
          } else {
            item.dy = origDy;
            coordByCleanId.set(item.cleanId, { dx: item.dx, dy: origDy });
          }
        }
      }
    }
  }

  // Final deterministic separation pass so zero nodes ever overlap in any layout
  enforceMinNodeSeparation(placedCoords, minGapX, minGapY, baseStartX, baseStartY);

  for (const c of placedCoords) {
    result.set(c.key, { dx: c.dx, dy: c.dy });
  }
  return result;
}

export interface ChronologicalTimeBand {
  bandIndex: number;
  label: string;
  isUndated: boolean;
  minX: number;
  maxX: number;
  contentMinX: number;
  contentMaxX: number;
  centerX: number;
  dividerX: number | null;
  nodeCount: number;
  dates: string[];
}

export function formatTimeBandRangeLabel(
  dates: readonly string[],
  undatedLabel = "未标注时间",
): { label: string; isUndated: boolean } {
  const validDates = Array.from(
    new Set(
      dates
        .map((d) => String(d ?? "").trim().replace(/^@/, "").trim())
        .filter(
          (d) =>
            Boolean(d) &&
            d !== "9999-99-99" &&
            d !== "1970-01-01" &&
            !d.startsWith("1970-01-01T"),
        ),
    ),
  ).sort((a, b) => a.localeCompare(b));

  if (validDates.length === 0) {
    return { label: undatedLabel, isUndated: true };
  }
  if (validDates.length === 1) {
    return { label: validDates[0], isUndated: false };
  }
  const first = validDates[0];
  const last = validDates[validDates.length - 1];
  if (first.length >= 7 && last.length >= 7 && first.slice(0, 5) === last.slice(0, 5)) {
    return { label: `${first} ~ ${last.slice(5)}`, isUndated: false };
  }
  return { label: `${first} ~ ${last}`, isUndated: false };
}

/**
 * Computes Left-to-Right vertical time bands (`ChronologicalTimeBand[]`) and top time-axis labels
 * for a territory when the canvas is in `chronological` (`TIME`) layout mode.
 */
export function computeTerritoryChronologicalTimeBands(
  nodesWithCoords: ReadonlyArray<{ node: NodeSpatialLayout; wx: number; wy: number }>,
  territoryBox: { minX: number; maxX: number },
  mode: "2d" | "3d",
  undatedLabel = "未标注时间",
): ChronologicalTimeBand[] {
  const mainItems = nodesWithCoords.filter(
    (item) =>
      (!item.node.branch_id || item.node.branch_id === "main") &&
      Number.isFinite(item.wx) &&
      Number.isFinite(item.wy),
  );
  if (mainItems.length === 0) return [];

  const is3d = mode === "3d";
  const entries = mainItems
    .map((item) => {
      const rawDate = String(item.node.event_time ?? "")
        .trim()
        .replace(/^@/, "")
        .trim();
      const dateKey =
        rawDate &&
        rawDate !== "9999-99-99" &&
        rawDate !== "1970-01-01" &&
        !rawDate.startsWith("1970-01-01T")
          ? rawDate
          : null;
      const spanMinX = is3d ? item.wx - 68 : item.wx;
      const spanMaxX = is3d ? item.wx + 68 : item.wx + 228;
      const centerX = (spanMinX + spanMaxX) * 0.5;
      return {
        node: item.node,
        dateKey,
        isUndated: dateKey === null,
        spanMinX,
        spanMaxX,
        centerX,
      };
    })
    .sort((a, b) => {
      if (Math.abs(a.centerX - b.centerX) > 1) return a.centerX - b.centerX;
      if (a.isUndated !== b.isUndated) return a.isUndated ? 1 : -1;
      return (a.dateKey ?? "").localeCompare(b.dateKey ?? "");
    });

  const clusterThreshold = is3d ? 155 : 175;
  const rawClusters: Array<{
    items: typeof entries;
    rawMinX: number;
    rawMaxX: number;
    anchorCenterX: number;
    hasDated: boolean;
    hasUndated: boolean;
  }> = [];

  for (const entry of entries) {
    const prev = rawClusters[rawClusters.length - 1];
    const shouldSplitForUndated =
      prev && prev.hasDated && entry.isUndated && entry.centerX - prev.anchorCenterX > 40;
    if (
      !prev ||
      entry.centerX - prev.anchorCenterX > clusterThreshold ||
      shouldSplitForUndated
    ) {
      rawClusters.push({
        items: [entry],
        rawMinX: entry.spanMinX,
        rawMaxX: entry.spanMaxX,
        anchorCenterX: entry.centerX,
        hasDated: !entry.isUndated,
        hasUndated: entry.isUndated,
      });
    } else {
      prev.items.push(entry);
      prev.rawMinX = Math.min(prev.rawMinX, entry.spanMinX);
      prev.rawMaxX = Math.max(prev.rawMaxX, entry.spanMaxX);
      prev.anchorCenterX =
        prev.items.reduce((sum, it) => sum + it.centerX, 0) / prev.items.length;
      if (!entry.isUndated) prev.hasDated = true;
      if (entry.isUndated) prev.hasUndated = true;
    }
  }

  // Merge adjacent sub-columns that represent the exact same date bucket (e.g. a 6-node territory where all nodes share one date)
  const clusters: typeof rawClusters = [];
  const clusterSignature = (c: (typeof rawClusters)[number]): string => {
    const dSet = Array.from(
      new Set(c.items.map((it) => it.dateKey).filter((d): d is string => d !== null)),
    ).sort();
    if (dSet.length === 0) return "__undated__";
    return dSet.join("|");
  };
  for (const c of rawClusters) {
    const prev = clusters[clusters.length - 1];
    if (prev && clusterSignature(prev) === clusterSignature(c)) {
      prev.items.push(...c.items);
      prev.rawMinX = Math.min(prev.rawMinX, c.rawMinX);
      prev.rawMaxX = Math.max(prev.rawMaxX, c.rawMaxX);
      prev.anchorCenterX =
        prev.items.reduce((sum, it) => sum + it.centerX, 0) / prev.items.length;
      prev.hasDated = prev.hasDated || c.hasDated;
      prev.hasUndated = prev.hasUndated || c.hasUndated;
    } else {
      clusters.push(c);
    }
  }

  return clusters.map((cluster, idx) => {
    const prevCluster = idx > 0 ? clusters[idx - 1] : null;
    const nextCluster = idx < clusters.length - 1 ? clusters[idx + 1] : null;
    const dividerX = prevCluster
      ? Math.round((prevCluster.rawMaxX + cluster.rawMinX) * 0.5)
      : null;
    const rightDividerX = nextCluster
      ? Math.round((cluster.rawMaxX + nextCluster.rawMinX) * 0.5)
      : null;

    const outerPad = is3d ? 18 : 8;
    const contentMinX = Math.round(cluster.rawMinX);
    const contentMaxX = Math.round(cluster.rawMaxX);
    const minX =
      dividerX !== null
        ? dividerX + 3
        : Math.min(contentMinX, Math.round(territoryBox.minX + outerPad));
    const maxX =
      rightDividerX !== null
        ? Math.max(minX + 64, rightDividerX - 3)
        : Math.max(
            minX + 64,
            contentMaxX,
            Math.round(territoryBox.maxX - outerPad),
          );
    const centerX = Math.round((contentMinX + contentMaxX) * 0.5);
    const dates = cluster.items
      .map((it) => it.dateKey)
      .filter((d): d is string => d !== null);
    const formatted = formatTimeBandRangeLabel(dates, undatedLabel);

    return {
      bandIndex: idx,
      label: formatted.label,
      isUndated: formatted.isUndated,
      minX,
      maxX,
      contentMinX,
      contentMaxX,
      centerX,
      dividerX,
      nodeCount: cluster.items.length,
      dates: Array.from(new Set(dates)),
    };
  });
}
