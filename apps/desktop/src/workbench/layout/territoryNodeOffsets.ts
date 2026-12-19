// Node placement inside a territory for every built-in and plugin layout algorithm.
import { computeWhatIfSwimlaneOffsets } from "../../diffAndWhatIf.ts";
import { wb } from "../core/state.ts";
import {
  type EdgeCurveLayout,
  isVolumetric3DLayoutAlgo,
  type LayoutAlgorithmId,
  type NodeSpatialLayout,
  type TerritoryPaddingMode,
} from "../core/types.ts";
import { getOrderedWhatIfBranchIds } from "../dock/whatIfModel.ts";
import {
  enforceMinNodeSeparation,
  evaluateIntraTerritoryLayoutCost,
  resolveSemanticCausalTier,
  shouldRefineIntraTerritoryLayout,
} from "./layoutCost.ts";
import {
  CARD_HEIGHT_2D,
  CARD_WIDTH_2D,
  getLayoutSpacingProfile,
  scaleLayoutStep2D,
} from "./layoutGeometry.ts";

/**
 * Maps a node's layout `rank` (`1..6`) to a vertical 3D world-space altitude `Z` (`-220` .. `+500`),
 * scaled cleanly by the active layout spacing preset's vertical Z spread (`zScale`).
 */
export function resolveNodeLayerAltitudeZ(
  n: NodeSpatialLayout,
  localRank = 0,
  zScale = 1.0,
): number {
  const rawRank =
    Number.isFinite(n.rank) && n.rank >= 1 && n.rank <= 6
      ? Math.round(n.rank)
      : Math.min(6, Math.max(1, resolveSemanticCausalTier(n) * 2 + 1));
  const baseAltitudes: Record<number, number> = {
    1: -220,
    2: -76,
    3: 68,
    4: 212,
    5: 356,
    6: 500,
  };
  const baseZ = baseAltitudes[rawRank] ?? 0;
  const microStep = ((localRank % 3) - 1) * 24;
  return Math.round((baseZ + microStep) * zScale);
}

export function computeTerritoryNodeOffsets(
  nodesInTerr: NodeSpatialLayout[],
  sceneEdges: EdgeCurveLayout[],
  algo: LayoutAlgorithmId,
  mode: "2d" | "3d",
  orderedBranchIds?: ReadonlyArray<string>,
  paddingPreset: TerritoryPaddingMode = "standard",
): Map<string, { dx: number; dy: number; dz?: number }> {
  const result = new Map<string, { dx: number; dy: number; dz?: number }>();
  if (nodesInTerr.length === 0) return result;

  const spacing = getLayoutSpacingProfile(paddingPreset);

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
      paddingPreset,
    );
    const swimlaneRes = computeWhatIfSwimlaneOffsets({
      mainOffsets,
      whatIfNodes,
      edges: sceneEdges,
      mode,
      orderedBranchIds: orderedBranchIds ?? getOrderedWhatIfBranchIds(),
      spacingScale2d: spacing.gapScale2d,
      spacingScale3d: spacing.xyScale3d,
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
  const minGapX = is3d
    ? Math.round(236 * spacing.xyScale3d)
    : scaleLayoutStep2D(272, CARD_WIDTH_2D, paddingPreset);
  const minGapY = is3d
    ? Math.round(170 * spacing.xyScale3d)
    : scaleLayoutStep2D(112, CARD_HEIGHT_2D, paddingPreset);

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
    dz: number;
    pinOrder: number;
  }> = [];

  if (algo === "dag_layered") {
    const stepX = is3d
      ? Math.round(264 * spacing.xyScale3d)
      : scaleLayoutStep2D(286, CARD_WIDTH_2D, paddingPreset);
    const stepY = is3d
      ? Math.round(162 * spacing.xyScale3d)
      : scaleLayoutStep2D(122, CARD_HEIGHT_2D, paddingPreset);
    const staggerUnit = is3d
      ? Math.round(20 * spacing.xyScale3d)
      : Math.round(14 * Math.min(2.0, spacing.gapScale2d));

    // Separate intra-territory connected nodes from intra-territory isolated nodes (`0` intra-edges):
    // - Connected nodes form clean causal columns without isolated nodes splitting tiers or breaking barycenter sort order.
    // - Isolated nodes sit in a dedicated, spacing-scaled bottom shelf (or balanced grid if the whole territory is unlinked).
    const connectedItems: Array<{ n: NodeSpatialLayout; docIdx: number }> = [];
    const isolatedItems: Array<{ n: NodeSpatialLayout; docIdx: number }> = [];
    nodesInTerr.forEach((n, docIdx) => {
      const cid = cleanIdOf(n);
      const hasIntraEdge =
        (incomingInTerr.get(cid)?.length ?? 0) > 0 ||
        (outgoingInTerr.get(cid)?.length ?? 0) > 0;
      if (hasIntraEdge) {
        connectedItems.push({ n, docIdx });
      } else {
        isolatedItems.push({ n, docIdx });
      }
    });

    isolatedItems.sort((a, b) => {
      const branchCmp =
        (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
      if (branchCmp !== 0) return branchCmp;
      const tierCmp = resolveSemanticCausalTier(a.n) - resolveSemanticCausalTier(b.n);
      if (tierCmp !== 0) return tierCmp;
      return a.docIdx - b.docIdx;
    });

    if (connectedItems.length === 0) {
      const isoCols = Math.max(
        1,
        Math.min(4, Math.ceil(Math.sqrt(isolatedItems.length * 1.4))),
      );
      isolatedItems.forEach((item, idx) => {
        const colIdx = idx % isoCols;
        const rowIdx = Math.floor(idx / isoCols);
        const staggerY = isoCols > 1 ? (colIdx % 2) * staggerUnit : 0;
        const dx = Math.round(baseStartX + colIdx * stepX);
        const dy = Math.round(baseStartY + rowIdx * stepY + staggerY);
        const dz = resolveNodeLayerAltitudeZ(item.n, colIdx + rowIdx, spacing.zScale3d);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: colIdx,
          dx,
          dy,
          dz,
          pinOrder: idx,
        });
      });
    } else {
      // 1. Semantic causal tier (0..3) refined by intra-territory directed edges up to tier 5
      const tierByCleanId = new Map<string, number>();
      for (const item of connectedItems) {
        tierByCleanId.set(cleanIdOf(item.n), resolveSemanticCausalTier(item.n));
      }
      for (let pass = 0; pass < 5; pass++) {
        for (const item of connectedItems) {
          const cid = cleanIdOf(item.n);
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

      // 2. Group connected nodes by causal column
      const rawCols = new Map<number, Array<{ n: NodeSpatialLayout; docIdx: number }>>();
      for (const item of connectedItems) {
        const tVal = tierByCleanId.get(cleanIdOf(item.n)) ?? 1;
        const list = rawCols.get(tVal) ?? [];
        list.push(item);
        rawCols.set(tVal, list);
      }
      const sortedTiers = Array.from(rawCols.keys()).sort((a, b) => a - b);

      // Max rows per column before splitting into an adjacent sub-column so columns stay balanced
      const maxRowsPerCol =
        sortedTiers.length === 1 && connectedItems.length >= 3
          ? 2
          : connectedItems.length <= 9
            ? 3
            : connectedItems.length <= 20
              ? 4
              : 5;

      const finalColumns: Array<Array<{ n: NodeSpatialLayout; docIdx: number }>> = [];
      for (const tVal of sortedTiers) {
        const group = rawCols.get(tVal)!;
        const tierMemberIds = new Set(group.map((g) => cleanIdOf(g.n)));
        // Sort intra-tier parents before intra-tier children when splitting a large tier into sub-columns
        group.sort((a, b) => {
          const branchCmp =
            (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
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

      const sortColumnByBarycenter = (
        col: Array<{ n: NodeSpatialLayout; docIdx: number }>,
        colIdx: number,
        preferUpstream: boolean,
      ) => {
        // Precompute strict-weak-order scalar keys so null barycenters never break sort transitivity
        const keyMap = new Map<string, number>();
        for (const item of col) {
          const cid = cleanIdOf(item.n);
          const b = computeBarycenterForNode(cid, colIdx, preferUpstream);
          keyMap.set(cid, b ?? 0.5);
        }
        col.sort((a, b) => {
          const branchCmp =
            (a.n.branch_id === "main" ? 0 : 1) - (b.n.branch_id === "main" ? 0 : 1);
          if (branchCmp !== 0) return branchCmp;
          const kA = keyMap.get(cleanIdOf(a.n)) ?? 0.5;
          const kB = keyMap.get(cleanIdOf(b.n)) ?? 0.5;
          if (Math.abs(kA - kB) > 0.01) return kA - kB;
          return a.docIdx - b.docIdx;
        });
      };

      for (let sweep = 0; sweep < 4; sweep++) {
        // Forward pass (Left -> Right)
        for (let c = 0; c < finalColumns.length; c++) {
          const col = finalColumns[c];
          if (col.length <= 1) continue;
          sortColumnByBarycenter(col, c, true);
          syncAssignedPos();
        }

        // Backward pass (Right -> Left)
        for (let c = finalColumns.length - 1; c >= 0; c--) {
          const col = finalColumns[c];
          if (col.length <= 1) continue;
          sortColumnByBarycenter(col, c, false);
          syncAssignedPos();
        }
      }

      const maxRows = Math.max(1, ...finalColumns.map((col) => col.length));
      let connectedMaxY = baseStartY;

      finalColumns.forEach((colItems, colIdx) => {
        const centerOffY = (maxRows - colItems.length) * stepY * 0.5;
        const staggerY = (colIdx % 2) * staggerUnit;
        colItems.forEach((item, rowInCol) => {
          const dx = Math.round(baseStartX + colIdx * stepX);
          const dy = Math.round(baseStartY + centerOffY + rowInCol * stepY + staggerY);
          connectedMaxY = Math.max(connectedMaxY, dy);
          const dz = resolveNodeLayerAltitudeZ(item.n, colIdx + rowInCol, spacing.zScale3d);
          placedCoords.push({
            key: nodeKey(item.n),
            cleanId: cleanIdOf(item.n),
            branchId: item.n.branch_id,
            colGroup: colIdx,
            dx,
            dy,
            dz,
            pinOrder: colIdx * 100 + rowInCol,
          });
        });
      });

      // 4. Place intra-territory isolated nodes in a clean spacing-scaled shelf beneath the causal DAG
      if (isolatedItems.length > 0) {
        const isoCols = Math.max(
          1,
          Math.min(
            Math.max(2, finalColumns.length),
            Math.ceil(Math.sqrt(isolatedItems.length * 1.6)),
          ),
        );
        const isoStartY = Math.round(connectedMaxY + stepY * 1.15);
        isolatedItems.forEach((item, idx) => {
          const colIdx = idx % isoCols;
          const rowIdx = Math.floor(idx / isoCols);
          const dx = Math.round(baseStartX + colIdx * stepX);
          const dy = Math.round(isoStartY + rowIdx * stepY);
          const dz = resolveNodeLayerAltitudeZ(item.n, colIdx + rowIdx, spacing.zScale3d);
          placedCoords.push({
            key: nodeKey(item.n),
            cleanId: cleanIdOf(item.n),
            branchId: item.n.branch_id,
            colGroup: 1000 + rowIdx,
            dx,
            dy,
            dz,
            pinOrder: 10000 + idx,
          });
        });
      }
    }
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
      const stepX = is3d
        ? Math.round(256 * spacing.xyScale3d)
        : scaleLayoutStep2D(272, CARD_WIDTH_2D, paddingPreset);
      const tierStepY = is3d
        ? Math.round(44 * spacing.xyScale3d)
        : Math.round(38 * spacing.gapScale2d);
      const waveStepY = is3d
        ? Math.round(38 * spacing.xyScale3d)
        : Math.round(34 * spacing.gapScale2d);
      const microDipY = is3d
        ? Math.round(18 * spacing.xyScale3d)
        : Math.round(18 * Math.min(2.0, spacing.gapScale2d));
      sorted.forEach((item, rank) => {
        const tier = resolveSemanticCausalTier(item.n);
        const wave = (rank % 2 === 0 ? 0 : 1) * waveStepY + (rank % 3 === 2 ? -microDipY : 0);
        const dx = Math.round(baseStartX + rank * stepX);
        const dy = Math.round(baseStartY + tier * tierStepY + wave);
        const dz = Math.round((-160 + rank * 76 + (tier - 1.5) * 42) * spacing.zScale3d);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: rank,
          dx,
          dy,
          dz,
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

      const stepX = is3d
        ? Math.round(256 * spacing.xyScale3d)
        : scaleLayoutStep2D(272, CARD_WIDTH_2D, paddingPreset);
      const stepY = is3d
        ? Math.round(160 * spacing.xyScale3d)
        : scaleLayoutStep2D(128, CARD_HEIGHT_2D, paddingPreset);
      const maxRows = Math.max(1, ...timeColumns.map((c) => c.length));

      timeColumns.forEach((colItems, colIdx) => {
        const centerOffY = ((maxRows - colItems.length) * stepY) * 0.5;
        const staggerY =
          maxRows === 1
            ? (colIdx % 2) *
              (is3d
                ? Math.round(22 * spacing.xyScale3d)
                : Math.round(18 * Math.min(2.0, spacing.gapScale2d)))
            : 0;
        colItems.forEach((item, rowInCol) => {
          const tier = resolveSemanticCausalTier(item.n);
          const dz = Math.round(
            (-180 + colIdx * 82 + (rowInCol - (colItems.length - 1) * 0.5) * 48 + tier * 24) *
              spacing.zScale3d,
          );
          placedCoords.push({
            key: nodeKey(item.n),
            cleanId: cleanIdOf(item.n),
            branchId: item.n.branch_id,
            colGroup: colIdx,
            dx: Math.round(baseStartX + colIdx * stepX),
            dy: Math.round(baseStartY + centerOffY + rowInCol * stepY + staggerY),
            dz,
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
        if ((b.n.rank ?? 1) !== (a.n.rank ?? 1)) return (b.n.rank ?? 1) - (a.n.rank ?? 1);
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
        dz: resolveNodeLayerAltitudeZ(degreeSorted[0].n, 0, spacing.zScale3d),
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
        dz: 0,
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

          const baseRx =
            (is3d
              ? Math.round(286 * spacing.xyScale3d)
              : scaleLayoutStep2D(324, CARD_WIDTH_2D, paddingPreset)) +
            (ringIdx - 1) *
              (is3d
                ? Math.round(262 * spacing.xyScale3d)
                : scaleLayoutStep2D(296, CARD_WIDTH_2D, paddingPreset));
          const stepY = is3d
            ? Math.round(162 * spacing.xyScale3d)
            : scaleLayoutStep2D(128, CARD_HEIGHT_2D, paddingPreset);
          const halfSpan = (count - 1) * 0.5;

          slice.forEach((item, idxInArc) => {
            const normIdx = count <= 1 ? 0 : (idxInArc - halfSpan) / Math.max(1, halfSpan);
            const curvePullX =
              count <= 1
                ? 0
                : Math.round(
                    (1 - normIdx * normIdx) *
                      (is3d
                        ? 38 * spacing.xyScale3d
                        : 34 * Math.min(2.2, spacing.gapScale2d)),
                  );
            const staggerY =
              count === 1
                ? (ringIdx % 2 === 1 ? -1 : 1) *
                  Math.round(
                    18 * (is3d ? spacing.xyScale3d : Math.min(2.0, spacing.gapScale2d)),
                  )
                : 0;
            const dx = sideSign * (baseRx + curvePullX);
            const dy = Math.round((idxInArc - halfSpan) * stepY + staggerY);
            const dz = Math.round(
              (sideSign * (95 + (ringIdx - 1) * 65) +
                Math.sin(idxInArc * 1.45 + ringIdx) * 72 +
                (resolveSemanticCausalTier(item.n) - hubTier) * 44) *
                spacing.zScale3d,
            );
            placedCoords.push({
              key: nodeKey(item.n),
              cleanId: cleanIdOf(item.n),
              branchId: item.n.branch_id,
              colGroup: sideSign * ringIdx,
              dx,
              dy,
              dz,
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
  } else if (algo === "3d_stratified") {
    // ── Volumetric 3D Layout 1: 5-Layer Stratified Epistemic Tower (`3d_stratified`) ──
    // - Maps vertical world `Z` strictly to the 5 epistemic layers (`L1 = -220` -> `L5 = +500`).
    // - Within each layer, distributes sibling nodes around a circular horizontal orbital deck
    //   with golden-angle phase offset per layer so inter-layer vertical causal links form a
    //   clean 3D open-sightline lattice without vertical self-occlusion.
    const byLayer = new Map<number, Array<{ n: NodeSpatialLayout; docIdx: number }>>();
    nodesInTerr.forEach((n, docIdx) => {
      const layerNum =
        Number.isFinite(n.rank) && n.rank >= 1 && n.rank <= 6
          ? Math.round(n.rank)
          : Math.min(6, Math.max(1, resolveSemanticCausalTier(n) * 2 + 1));
      const list = byLayer.get(layerNum) ?? [];
      list.push({ n, docIdx });
      byLayer.set(layerNum, list);
    });

    const sortedLayers = Array.from(byLayer.keys()).sort((a, b) => a - b);
    const towerCenterX = baseStartX + 280;
    const towerCenterY = baseStartY + 210;

    const singleOrbitR =
      sortedLayers.length <= 1 ? 0 : Math.round(145 * spacing.xyScale3d);

    sortedLayers.forEach((layerNum, layerOrderIdx) => {
      const items = byLayer.get(layerNum)!;
      const count = items.length;
      const layerPhase = layerNum * 1.18 + layerOrderIdx * 0.65;
      const useDenseDeckGrid = count > 32;
      const deckCols = useDenseDeckGrid ? Math.max(1, Math.ceil(Math.sqrt(count))) : 1;
      const deckStepX = Math.round(264 * spacing.xyScale3d);
      const deckStepY = Math.round(198 * spacing.xyScale3d);
      const ringRadiusX =
        count <= 1 ? singleOrbitR : Math.round(Math.max(178, count * 68) * spacing.xyScale3d);
      const ringRadiusY =
        count <= 1
          ? Math.round(singleOrbitR * 0.82)
          : Math.round(Math.max(142, count * 54) * spacing.xyScale3d);

      items.forEach((item, idxInLayer) => {
        const deckRow = useDenseDeckGrid ? Math.floor(idxInLayer / deckCols) : 0;
        const deckCol = useDenseDeckGrid ? idxInLayer % deckCols : 0;
        const angle =
          count <= 1
            ? layerPhase
            : layerPhase + (idxInLayer / count) * Math.PI * 2;
        const layerShearX = useDenseDeckGrid ? layerOrderIdx * Math.round(112 * spacing.xyScale3d) : 0;
        const layerShearY = useDenseDeckGrid ? layerOrderIdx * Math.round(76 * spacing.xyScale3d) : 0;
        const dx = useDenseDeckGrid
          ? Math.round(
              towerCenterX +
                (deckCol - (deckCols - 1) * 0.5) * deckStepX +
                layerShearX,
            )
          : Math.round(towerCenterX + Math.cos(angle) * ringRadiusX);
        const dy = useDenseDeckGrid
          ? Math.round(
              towerCenterY +
                (deckRow - (Math.ceil(count / deckCols) - 1) * 0.5) * deckStepY +
                layerShearY,
            )
          : Math.round(towerCenterY + Math.sin(angle) * ringRadiusY);
        const dz = resolveNodeLayerAltitudeZ(item.n, idxInLayer, spacing.zScale3d);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: layerNum,
          dx,
          dy,
          dz,
          pinOrder: layerNum * 100 + idxInLayer,
        });
      });
    });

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
  } else if (algo === "3d_force_galaxy") {
    // ── Volumetric 3D Layout 2: 3D Force Constellation / Galaxy (`3d_force_galaxy`) ──
    // - Places the highest-degree Hub node at the cluster's 3D center of gravity `(0, 0, 0)`.
    // - Places satellite nodes on concentric 3D Fibonacci spherical shells (`R1 = 230`, `R2 = 380`),
    //   followed by 20 deterministic iterations of 3D spring-electric relaxation.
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
        if ((b.n.rank ?? 1) !== (a.n.rank ?? 1)) return (b.n.rank ?? 1) - (a.n.rank ?? 1);
        return a.docIdx - b.docIdx;
      });

    const pts3d: Array<{
      item: (typeof degreeSorted)[number];
      x: number;
      y: number;
      z: number;
      pinned: boolean;
      isIsolated: boolean;
      targetShellR: number;
      targetZ: number;
    }> = [];

    const hub = degreeSorted[0];
    const hubId = cleanIdOf(hub.n);
    const hubNeighbors = new Set(neighborsInTerr.get(hubId) ?? []);
    pts3d.push({
      item: hub,
      x: 0,
      y: 0,
      z: 0,
      pinned: true,
      isIsolated: (neighborsInTerr.get(hubId)?.length ?? 0) === 0,
      targetShellR: 0,
      targetZ: 0,
    });

    const sats = degreeSorted.slice(1);
    // A fixed pair of shells collapses thousands of nodes into a visual ball.
    // Grow the galaxy volume with cbrt(N) so the minimum card clearance remains
    // legible while keeping scene reach bounded by O(cbrt(N)).
    const galaxyVolumeScale = Math.max(1, Math.cbrt(degreeSorted.length / 8));
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    sats.forEach((sat, idx) => {
      const sid = cleanIdOf(sat.n);
      const isDirect = hubNeighbors.has(sid);
      const isIsolated = (neighborsInTerr.get(sid)?.length ?? 0) === 0;
      const shellR = Math.round(
        (isDirect ? 255 : 395) * galaxyVolumeScale * spacing.xyScale3d,
      );
      const u = sats.length <= 1 ? 0 : 1 - (2 * (idx + 0.5)) / sats.length;
      const tierBias = (resolveSemanticCausalTier(sat.n) - 1.5) * 0.28;
      const zNorm = Math.max(-0.92, Math.min(0.92, u * 0.72 + tierBias));
      const rXY = Math.sqrt(Math.max(0.08, 1 - zNorm * zNorm));
      const theta = idx * goldenAngle;
      const targetZ = zNorm * 260 * galaxyVolumeScale * spacing.zScale3d;
      pts3d.push({
        item: sat,
        x: Math.cos(theta) * rXY * shellR,
        y: Math.sin(theta) * rXY * shellR * 0.86,
        z: targetZ,
        pinned: false,
        isIsolated,
        targetShellR: Math.max(120 * galaxyVolumeScale * spacing.xyScale3d, rXY * shellR),
        targetZ,
      });
    });

    // 3D Force-Directed Spring-Electric Relaxation (deterministic)
    const idxByCleanId = new Map<string, number>();
    pts3d.forEach((p, idx) => idxByCleanId.set(cleanIdOf(p.item.n), idx));
    const galaxyRepulsion = 420000 * spacing.xyScale3d * spacing.xyScale3d;
    const galaxyIdealLen = Math.round(250 * spacing.xyScale3d);
    const galaxyStepCapXY = 36 * spacing.xyScale3d;
    const galaxyStepCapZ = 28 * spacing.zScale3d;

    // The deterministic shells already provide the visual placement for dense
    // territories. Pairwise Coulomb relaxation is reserved for small graphs,
    // where it improves the constellation without turning a cold layout switch
    // into an O(N²) stall or pulling nodes back into one opaque cluster.
    const relaxationIterations = pts3d.length <= 320 ? 20 : 0;
    for (let iter = 0; iter < relaxationIterations && pts3d.length > 2; iter++) {
      const fx = new Float64Array(pts3d.length);
      const fy = new Float64Array(pts3d.length);
      const fz = new Float64Array(pts3d.length);

      // Pairwise 3D Coulomb repulsion
      for (let i = 0; i < pts3d.length; i++) {
        for (let j = i + 1; j < pts3d.length; j++) {
          const dx = pts3d[j].x - pts3d[i].x;
          const dy = pts3d[j].y - pts3d[i].y;
          const dz = pts3d[j].z - pts3d[i].z;
          const dSq = dx * dx + dy * dy + dz * dz + 900;
          const d = Math.sqrt(dSq);
          const rep = galaxyRepulsion / dSq;
          const rx = (dx / d) * rep;
          const ry = (dy / d) * rep;
          const rz = (dz / d) * rep;
          fx[i] -= rx;
          fy[i] -= ry;
          fz[i] -= rz;
          fx[j] += rx;
          fy[j] += ry;
          fz[j] += rz;
        }
      }

      // Intra-territory 3D Hooke spring attraction along causal edges
      for (const edge of intraEdges) {
        const ia = idxByCleanId.get(edge.s);
        const ib = idxByCleanId.get(edge.t);
        if (ia === undefined || ib === undefined) continue;
        const dx = pts3d[ib].x - pts3d[ia].x;
        const dy = pts3d[ib].y - pts3d[ia].y;
        const dz = pts3d[ib].z - pts3d[ia].z;
        const d = Math.hypot(dx, dy, dz) || 1;
        const springF = (d - galaxyIdealLen) * 0.08;
        const sx = (dx / d) * springF;
        const sy = (dy / d) * springF;
        const sz = (dz / d) * springF;
        fx[ia] += sx;
        fy[ia] += sy;
        fz[ia] += sz;
        fx[ib] -= sx;
        fy[ib] -= sy;
        fz[ib] -= sz;
      }

      // Gentle radial shell tether for isolated & disconnected satellites so Coulomb repulsion
      // spreads them evenly around the orbital shell at the active spacing preset without flinging them away
      for (let i = 1; i < pts3d.length; i++) {
        const p = pts3d[i];
        if (p.pinned) continue;
        const curR = Math.hypot(p.x, p.y) || 1;
        const kShell = p.isIsolated ? 0.095 : 0.018;
        const radialErr = p.targetShellR - curR;
        fx[i] += (p.x / curR) * radialErr * kShell;
        fy[i] += (p.y / curR) * radialErr * kShell;
        fz[i] += (p.targetZ - p.z) * (p.isIsolated ? 0.08 : 0.015);
      }

      const damping = 0.22 * (1 - iter / 28);
      for (let i = 1; i < pts3d.length; i++) {
        if (pts3d[i].pinned) continue;
        pts3d[i].x += Math.max(-galaxyStepCapXY, Math.min(galaxyStepCapXY, fx[i] * damping));
        pts3d[i].y += Math.max(-galaxyStepCapXY, Math.min(galaxyStepCapXY, fy[i] * damping));
        pts3d[i].z += Math.max(-galaxyStepCapZ, Math.min(galaxyStepCapZ, fz[i] * damping));
      }
    }

    let minDx = Number.POSITIVE_INFINITY;
    let minDy = Number.POSITIVE_INFINITY;
    for (const p of pts3d) {
      minDx = Math.min(minDx, p.x);
      minDy = Math.min(minDy, p.y);
    }
    pts3d.forEach((p, idx) => {
      placedCoords.push({
        key: nodeKey(p.item.n),
        cleanId: cleanIdOf(p.item.n),
        branchId: p.item.n.branch_id,
        colGroup: idx === 0 ? 0 : 1,
        dx: Math.round(p.x - minDx + baseStartX),
        dy: Math.round(p.y - minDy + baseStartY),
        dz: Math.round(p.z),
        pinOrder: idx,
      });
    });
  } else if (algo === "3d_chronos_helix") {
    // ── Volumetric 3D Layout 3: 3D Chronos Helix (`3d_chronos_helix`) ──
    // - Sorts nodes chronologically by `@event_time` -> `recorded_at` -> `docIdx`.
    // - Advances nodes along a 3D ascending helical DNA/time corridor (`+X` forward, `Y/Z` spiral).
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

    const total = Math.max(1, sorted.length);
    // Wind chronological order through a compact cubic corridor.  The previous
    // `rank * 218` axis made the scene width grow linearly with node count.  A
    // 3K-node territory consequently produced a several-hundred-thousand-pixel
    // camera extent and forced the separation pass to resolve an enormous,
    // overlapping one-dimensional chain.  A serpentine cube keeps each axis at
    // O(cuberoot(N)) while preserving strict chronological order along the path.
    // Keep only a few broad decks. More layers make the same XY cells recur
    // under perspective and create visual sightline collisions.
    const layerCount = Math.min(3, Math.max(1, Math.ceil(Math.cbrt(total))));
    const cubeSide = Math.max(2, Math.ceil(Math.sqrt(total / layerCount)));
    const planeCapacity = cubeSide * cubeSide;
    const stepX = Math.round(270 * spacing.xyScale3d);
    const stepY = Math.round(220 * spacing.xyScale3d);
    // Keep adjacent decks farther apart than the 3D distance threshold. This
    // leaves the XY shear responsible only for vertical-sightline clearance.
    const stepZ = Math.round(320 * spacing.zScale3d);
    const corridorOriginX = baseStartX + Math.round(stepX * 0.5);
    const corridorOriginY = baseStartY + Math.round(stepY * 0.5);

    // Choose deterministic sub-cell shears that never line up with a prior deck.
    // A constant shear eventually re-aligns with the lattice and creates a large
    // cross-deck sightline collision set.
    const sightlineGap = Math.round(72 * spacing.xyScale3d);
    const layerShears: Array<{ x: number; y: number }> = [];
    const shearStepX = Math.max(1, Math.round(stepX / 8));
    const shearStepY = Math.max(1, Math.round(stepY / 8));
    for (let layer = 0; layer < layerCount; layer++) {
      let chosen = { x: 0, y: 0 };
      let found = false;
      for (let x = 0; x < stepX && !found; x += shearStepX) {
        for (let y = 0; y < stepY && !found; y += shearStepY) {
          let conflict = false;
          for (const prev of layerShears) {
            for (let dc = -(cubeSide - 1); dc <= cubeSide - 1 && !conflict; dc++) {
              if (Math.abs(x - prev.x + dc * stepX) >= sightlineGap) continue;
              for (let dr = -(cubeSide - 1); dr <= cubeSide - 1; dr++) {
                if (Math.abs(y - prev.y + dr * stepY) < sightlineGap) {
                  conflict = true;
                  break;
                }
              }
            }
            if (conflict) break;
          }
          if (!conflict) {
            chosen = { x, y };
            found = true;
          }
        }
      }
      if (!found) {
        chosen = {
          x: (layer * shearStepX * 3) % Math.max(1, stepX),
          y: (layer * shearStepY * 5) % Math.max(1, stepY),
        };
      }
      layerShears.push(chosen);
    }
    sorted.forEach((item, rank) => {
      const tier = resolveSemanticCausalTier(item.n);
      const layer = Math.floor(rank / planeCapacity);
      const slot = rank % planeCapacity;
      const row = Math.floor(slot / cubeSide);
      const col = slot % cubeSide;
      // Alternate each row and each layer so the time path does not jump back to
      // the opposite side of a deck between adjacent chronological nodes.
      const serpentineCol = row % 2 === 0 ? col : cubeSide - 1 - col;
      const serpentineRow = layer % 2 === 0 ? row : cubeSide - 1 - row;
      const theta = rank * 1.05 + tier * 0.22;
      // Shear successive Z decks so a vertical sightline never lands on the same
      // XY cell.  This keeps the broad-phase candidate set sparse while retaining
      // a visibly continuous 3D winding path.
      const layerShear = layerShears[layer] ?? { x: 0, y: 0 };
      const dx = Math.round(
        corridorOriginX + serpentineCol * stepX + layerShear.x,
      );
      const dy = Math.round(
        corridorOriginY + serpentineRow * stepY + layerShear.y,
      );
      const dz = Math.round(
        (layer - (layerCount - 1) * 0.5) * stepZ +
          (Math.cos(theta) * 34 + (tier - 1.5) * 24) * spacing.zScale3d,
      );
      placedCoords.push({
        key: nodeKey(item.n),
        cleanId: cleanIdOf(item.n),
        branchId: item.n.branch_id,
        colGroup: layer,
        dx,
        dy,
        dz,
        pinOrder: rank,
      });
    });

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
  } else if (algo === "3d_lattice") {
    // ── Volumetric 3D Layout 4: 3D Stratified Orthogonal Lattice (`3d_lattice`) ──
    // - Elevates `compact_matrix` into an architectural 3D cubic lattice: nodes group by epistemic
    //   layer into crisp orthogonal XY decks with half-cell inter-layer shear for clean vertical sightlines.
    const byLayer = new Map<number, Array<{ n: NodeSpatialLayout; docIdx: number }>>();
    nodesInTerr.forEach((n, docIdx) => {
      const layerNum =
        Number.isFinite(n.rank) && n.rank >= 1 && n.rank <= 6
          ? Math.round(n.rank)
          : Math.min(6, Math.max(1, resolveSemanticCausalTier(n) * 2 + 1));
      const list = byLayer.get(layerNum) ?? [];
      list.push({ n, docIdx });
      byLayer.set(layerNum, list);
    });

    const sortedLayers = Array.from(byLayer.keys()).sort((a, b) => a - b);
    const stepX = Math.round(252 * spacing.xyScale3d);
    const stepY = Math.round(192 * spacing.xyScale3d);
    const forceTierZ = sortedLayers.length < 3 && nodesInTerr.length >= 3;

    sortedLayers.forEach((layerNum, layerOrderIdx) => {
      const items = byLayer.get(layerNum)!;
      const cols = Math.max(1, Math.ceil(Math.sqrt(items.length)));
      const rows = Math.max(1, Math.ceil(items.length / cols));
      const halfSpanX = ((cols - 1) * stepX) * 0.5;
      const halfSpanY = ((rows - 1) * stepY) * 0.5;
      const shearAngle = layerOrderIdx * ((Math.PI * 2) / 3);
      const shearX =
        sortedLayers.length <= 1
          ? 0
          : Math.round(Math.cos(shearAngle) * 62 * spacing.xyScale3d);
      const shearY =
        sortedLayers.length <= 1
          ? 0
          : Math.round(Math.sin(shearAngle) * 48 * spacing.xyScale3d);

      items.forEach((item, idxInLayer) => {
        const col = idxInLayer % cols;
        const row = Math.floor(idxInLayer / cols);
        const dx = Math.round(baseStartX + 260 + col * stepX - halfSpanX + shearX);
        const dy = Math.round(baseStartY + 190 + row * stepY - halfSpanY + shearY);
        const dz = forceTierZ
          ? Math.round(((idxInLayer % 3) - 1) * 165 * spacing.zScale3d)
          : resolveNodeLayerAltitudeZ(item.n, idxInLayer, spacing.zScale3d);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: layerNum,
          dx,
          dy,
          dz,
          pinOrder: layerNum * 100 + idxInLayer,
        });
      });
    });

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
    const stepX = is3d
      ? Math.round(256 * spacing.xyScale3d)
      : scaleLayoutStep2D(284, CARD_WIDTH_2D, paddingPreset);
    const stepY = is3d
      ? Math.round(168 * spacing.xyScale3d)
      : scaleLayoutStep2D(138, CARD_HEIGHT_2D, paddingPreset);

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
        const staggerY =
          (colIdx % 2) *
          (is3d
            ? Math.round(18 * spacing.xyScale3d)
            : Math.round(14 * Math.min(2.0, spacing.gapScale2d)));
        const dz = resolveNodeLayerAltitudeZ(item.n, rowIdx + colIdx, spacing.zScale3d);
        placedCoords.push({
          key: nodeKey(item.n),
          cleanId: cleanIdOf(item.n),
          branchId: item.n.branch_id,
          colGroup: rowIdx + 1,
          dx: Math.round(baseStartX + colIdx * stepX),
          dy: Math.round(baseStartY + rowIdx * stepY + staggerY),
          dz,
          pinOrder: rowStart + colIdx,
        });
      });
    }
  }

  const isVolumetricAlgo = isVolumetric3DLayoutAlgo(algo);

  // Dense volumetric graphs need a readable spatial scaffold before any
  // aesthetic solver can add detail. Repack the large force/stratified/lattice
  // results into three staggered decks. This keeps the selected layout's
  // semantic ordering while preventing a spherical blob or a linear orbit from
  // projecting into one opaque screen-space pile.
  const denseVolumetricFallback = isVolumetricAlgo && placedCoords.length >= 256;
  if (denseVolumetricFallback && algo !== "3d_chronos_helix") {
    const total = placedCoords.length;
    const layerCount = Math.min(3, Math.max(1, Math.ceil(Math.cbrt(total))));
    const cols = Math.max(2, Math.ceil(Math.sqrt(total / layerCount)));
    const planeCapacity = cols * cols;
    const stepX = Math.round(270 * spacing.xyScale3d);
    const stepY = Math.round(220 * spacing.xyScale3d);
    const stepZ = Math.round(320 * spacing.zScale3d);
    const shears = [
      { x: 0, y: 0 },
      { x: Math.round(90 * spacing.xyScale3d), y: Math.round(75 * spacing.xyScale3d) },
      { x: Math.round(180 * spacing.xyScale3d), y: Math.round(150 * spacing.xyScale3d) },
    ];
    for (let idx = 0; idx < placedCoords.length; idx++) {
      const layer = Math.floor(idx / planeCapacity);
      const slot = idx % planeCapacity;
      const row = Math.floor(slot / cols);
      const col = slot % cols;
      const serpentineCol = row % 2 === 0 ? col : cols - 1 - col;
      const serpentineRow = layer % 2 === 0 ? row : cols - 1 - row;
      const shear = shears[layer % shears.length]!;
      const c = placedCoords[idx]!;
      c.dx = Math.round(baseStartX + serpentineCol * stepX + shear.x);
      c.dy = Math.round(baseStartY + serpentineRow * stepY + shear.y);
      c.dz = Math.round((layer - (layerCount - 1) * 0.5) * stepZ);
    }
    if (algo === "3d_force_galaxy" && placedCoords.length > 1) {
      const centerLayer = Math.floor((layerCount - 1) * 0.5);
      const centerRow = Math.floor((cols - 1) * 0.5);
      const centerCol = Math.floor((cols - 1) * 0.5);
      const centerIdx = Math.min(
        placedCoords.length - 1,
        centerLayer * planeCapacity + centerRow * cols + centerCol,
      );
      const hub = placedCoords[0]!;
      const center = placedCoords[centerIdx]!;
      [hub.dx, center.dx] = [center.dx, hub.dx];
      [hub.dy, center.dy] = [center.dy, hub.dy];
      [hub.dz, center.dz] = [center.dz, hub.dz];
    }
  }

  // 4. Local Transpose & Slot-Swap Crossing/Occlusion Minimization Pass (for planar DAG columns, Time columns, Radial arcs, and Matrix rows)
  const allowLocalRefinement =
    !isVolumetricAlgo && shouldRefineIntraTerritoryLayout(placedCoords.length, intraEdges.length);
  if (allowLocalRefinement) {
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
      const nudgeAmp = is3d
        ? Math.round(74 * spacing.xyScale3d)
        : Math.round(58 * Math.min(2.2, spacing.gapScale2d));
      const nudgeCandidates = [-nudgeAmp, nudgeAmp];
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

  // The dense Chronos corridor is built from a staggered lattice with proven
  // cell steps. Skip the generic sweep for that one case because a 3K-node
  // territory would otherwise pay a needless cold-switch pass over every pair.
  const generatedDenseVolumetricCorridor = denseVolumetricFallback;
  if (!generatedDenseVolumetricCorridor) {
    enforceMinNodeSeparation(
      placedCoords,
      minGapX,
      minGapY,
      baseStartX,
      baseStartY,
      isVolumetricAlgo
        ? {
            volumetric3d: true,
            minGapZ: Math.round(104 * spacing.zScale3d),
            minSightlineXY: Math.round(64 * spacing.xyScale3d),
            minDist3d: Math.round(172 * spacing.xyScale3d),
          }
        : undefined,
    );
  }

  for (const c of placedCoords) {
    result.set(c.key, { dx: c.dx, dy: c.dy, dz: c.dz });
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
