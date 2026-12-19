// Project-wide spatial layout (territories + nodes), cached per snapshot, with interpolation.
import { filterAndOverlayCounterfactualScene, shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import { isPrincipleTierNode } from "../../modeCatalog.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import {
  type EdgeCurveLayout,
  isBuiltinLayoutAlgo,
  isVolumetric3DLayoutAlgo,
  type LayoutAlgorithmId,
  type NodeSpatialLayout,
  resolveEffectiveLayoutSolverAlgo,
  type TerritoryPaddingMode,
  type VaultFileEntry,
} from "../core/types.ts";
import {
  CARD_HEIGHT_2D,
  CARD_HUB_OVERHANG_X_2D,
  CARD_HUB_OVERHANG_Y_2D,
  CARD_WIDTH_2D,
  getLayoutSpacingProfile,
  getTerritoryPaddingConfig,
  scaleLayoutStep2D,
} from "./layoutGeometry.ts";
import type {
  CanonicalSpatialLayoutCacheEntry,
  ProjectSpatialLayoutResult,
  TerritoryIntrinsicBounds,
  TerritoryLayoutInfo,
} from "./layoutTypes.ts";
import { computeTerritoryNodeOffsets } from "./territoryNodeOffsets.ts";

// Smoothly interpolated world-space positions for nodes and territories when switching layout algorithms
const animatedNodePosMap = new Map<string, { wx: number; wy: number; wz: number }>();
const animatedTerritoryBoundsMap = new Map<
  string,
  { minX: number; minY: number; maxX: number; maxY: number }
>();

function computeTerritoryIntrinsicBounds(
  offsets: Array<{ dx: number; dy: number }>,
  mode: "2d" | "3d",
  paddingPreset: TerritoryPaddingMode,
  extraBottom = 0,
  extraTop = 0,
): TerritoryIntrinsicBounds {
  const padCfg = getTerritoryPaddingConfig(mode, paddingPreset);
  if (offsets.length === 0) {
    const w = mode === "3d" ? 640 : 540;
    const h = mode === "3d" ? 360 : 260;
    return { localMinX: 0, localMinY: 0, localMaxX: w, localMaxY: h, width: w, height: h };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of offsets) {
    if (mode === "2d") {
      minX = Math.min(minX, pt.dx - CARD_HUB_OVERHANG_X_2D - padCfg.padX);
      minY = Math.min(minY, pt.dy - CARD_HUB_OVERHANG_Y_2D - padCfg.padTop - extraTop);
      maxX = Math.max(maxX, pt.dx + CARD_WIDTH_2D + CARD_HUB_OVERHANG_X_2D + padCfg.padX);
      maxY = Math.max(
        maxY,
        pt.dy + CARD_HEIGHT_2D + CARD_HUB_OVERHANG_Y_2D + padCfg.padBottom + extraBottom,
      );
    } else {
      minX = Math.min(minX, pt.dx - 68 - padCfg.padX);
      minY = Math.min(minY, pt.dy - 56 - padCfg.padTop - extraTop);
      maxX = Math.max(maxX, pt.dx + 68 + padCfg.padX);
      maxY = Math.max(maxY, pt.dy + 52 + padCfg.padBottom + extraBottom);
    }
  }

  // Expand minimum spans rightward/downward to match `territories2d.ts` and `territories3d.ts` 1:1.
  const minSpanX = mode === "3d" ? 168 : 244;
  const minSpanY = mode === "3d" ? 160 : 180;
  if (maxX - minX < minSpanX) {
    maxX = minX + minSpanX;
  }
  if (maxY - minY < minSpanY) {
    maxY = minY + minSpanY;
  }
  return {
    localMinX: minX,
    localMinY: minY,
    localMaxX: maxX,
    localMaxY: maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function enforceTerritoryAABBNonOverlap(
  items: Array<{
    id: string;
    originX: number;
    originY: number;
    bounds: TerritoryIntrinsicBounds;
  }>,
  interGapX: number,
  interGapY: number,
) {
  if (items.length <= 1) return;

  // Phase 1: Symmetric AABB relaxation (eliminates single-sided oscillation when surrounded)
  let converged = false;
  for (let pass = 0; pass < 64; pass++) {
    let movedAny = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const aMinX = a.originX + a.bounds.localMinX;
        const aMaxX = a.originX + a.bounds.localMaxX;
        const aMinY = a.originY + a.bounds.localMinY;
        const aMaxY = a.originY + a.bounds.localMaxY;

        const bMinX = b.originX + b.bounds.localMinX;
        const bMaxX = b.originX + b.bounds.localMaxX;
        const bMinY = b.originY + b.bounds.localMinY;
        const bMaxY = b.originY + b.bounds.localMaxY;

        const penRight = aMaxX + interGapX - bMinX;
        const penLeft = bMaxX + interGapX - aMinX;
        const penDown = aMaxY + interGapY - bMinY;
        const penUp = bMaxY + interGapY - aMinY;

        if (penRight > 0 && penLeft > 0 && penDown > 0 && penUp > 0) {
          const aCenterX = (aMinX + aMaxX) * 0.5;
          const bCenterX = (bMinX + bMaxX) * 0.5;
          const aCenterY = (aMinY + aMaxY) * 0.5;
          const bCenterY = (bMinY + bMaxY) * 0.5;
          const sameCenter = Math.abs(bCenterX - aCenterX) < 1 && Math.abs(bCenterY - aCenterY) < 1;
          const shiftX =
            sameCenter
              ? ((i + j) % 2 === 0 ? penRight : -penLeft)
              : bCenterX >= aCenterX
                ? penRight
                : -penLeft;
          const shiftY =
            sameCenter
              ? ((i + j) % 2 === 0 ? penDown : -penUp)
              : bCenterY >= aCenterY
                ? penDown
                : -penUp;

          if (Math.abs(shiftX) <= Math.abs(shiftY)) {
            const total = Math.ceil(Math.abs(shiftX));
            const sign = shiftX >= 0 ? 1 : -1;
            const halfA = Math.floor(total * 0.5);
            const halfB = total - halfA;
            a.originX -= sign * halfA;
            b.originX += sign * halfB;
          } else {
            const total = Math.ceil(Math.abs(shiftY));
            const sign = shiftY >= 0 ? 1 : -1;
            const halfA = Math.floor(total * 0.5);
            const halfB = total - halfA;
            a.originY -= sign * halfA;
            b.originY += sign * halfB;
          }
          movedAny = true;
        }
      }
    }
    if (!movedAny) {
      converged = true;
      break;
    }
  }

  // Phase 2: Deterministic monotone rightward sweep guarantee if any dense cluster did not finish in Phase 1
  if (!converged) {
    const order = items
      .map((item, idx) => ({
        item,
        idx,
        minY: item.originY + item.bounds.localMinY,
        minX: item.originX + item.bounds.localMinX,
      }))
      .sort((u, v) => (u.minY !== v.minY ? u.minY - v.minY : u.minX !== v.minX ? u.minX - v.minX : u.idx - v.idx));

    for (let k = 1; k < order.length; k++) {
      const cur = order[k].item;
      let cleared = false;
      while (!cleared) {
        cleared = true;
        const cMinX = cur.originX + cur.bounds.localMinX;
        const cMaxX = cur.originX + cur.bounds.localMaxX;
        const cMinY = cur.originY + cur.bounds.localMinY;
        const cMaxY = cur.originY + cur.bounds.localMaxY;
        for (let p = 0; p < k; p++) {
          const prev = order[p].item;
          const pMinX = prev.originX + prev.bounds.localMinX;
          const pMaxX = prev.originX + prev.bounds.localMaxX;
          const pMinY = prev.originY + prev.bounds.localMinY;
          const pMaxY = prev.originY + prev.bounds.localMaxY;
          if (
            cMinX < pMaxX + interGapX &&
            cMaxX + interGapX > pMinX &&
            cMinY < pMaxY + interGapY &&
            cMaxY + interGapY > pMinY
          ) {
            cur.originX = Math.ceil(pMaxX + interGapX - cur.bounds.localMinX);
            cleared = false;
            break;
          }
        }
      }
    }
  }
}

export function computeCanonicalSpatialLayoutCacheKey(params: {
  projectId: string;
  mode: "2d" | "3d";
  algo: LayoutAlgorithmId;
  paddingPreset: TerritoryPaddingMode;
  activeBranchId: string;
  includeAllWhatIfBranches: boolean;
}): string {
  return `${params.projectId}::${params.mode}::${params.algo}::${params.paddingPreset}::${params.activeBranchId}::${params.includeAllWhatIfBranches ? 1 : 0}`;
}

export interface CanonicalSpatialLayoutCoreResult {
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

/**
 * Pure canonical layout solver (`dag_layered`, `chronological`, `radial_hub`, `compact_matrix`,
 * or main-thread plugin layout) used by both synchronous main-thread calls and the P3 Web Worker (`T3.2`).
 */
export function solveCanonicalSpatialLayoutCore(params: {
  mode: "2d" | "3d";
  algo: LayoutAlgorithmId;
  files: VaultFileEntry[];
  rawSceneNodes: NodeSpatialLayout[];
  rawSceneEdges: EdgeCurveLayout[];
  paddingPreset: TerritoryPaddingMode;
  activeBranchId: string;
  includeAllWhatIfBranches: boolean;
  orderedBranchIds?: ReadonlyArray<string>;
}): CanonicalSpatialLayoutCoreResult {
  const {
    mode,
    algo,
    files,
    rawSceneNodes,
    rawSceneEdges,
    paddingPreset,
    activeBranchId,
    includeAllWhatIfBranches,
    orderedBranchIds,
  } = params;

  const filteredScene = filterAndOverlayCounterfactualScene(
    rawSceneNodes,
    rawSceneEdges,
    activeBranchId,
    includeAllWhatIfBranches,
  );
  const sceneNodes = filteredScene.renderableNodes;
  const sceneEdges = filteredScene.renderableEdges;

  const nodeOffsets = new Map<string, { dx: number; dy: number; dz?: number }>();
  const territoryBounds = new Map<string, TerritoryIntrinsicBounds>();

  const fileById = new Map<string, VaultFileEntry>();
  const nodesByTerritory = new Map<string, NodeSpatialLayout[]>();
  for (const vf of files) {
    fileById.set(vf.id, vf);
    nodesByTerritory.set(vf.id, []);
  }

  for (const n of sceneNodes) {
    if (!shouldShowNodeInBranchView(n.branch_id, activeBranchId, includeAllWhatIfBranches)) {
      continue;
    }
    let territoryKey = n.case_id;
    if (!fileById.has(territoryKey)) {
      const matched = files.find(
        (tItem) =>
          tItem.id === n.case_id ||
          (tItem.kind === "principle" && isPrincipleTierNode(n)),
      );
      if (matched) {
        territoryKey = matched.id;
      }
    }
    if (!nodesByTerritory.has(territoryKey)) continue;
    nodesByTerritory.get(territoryKey)!.push(n);
  }

  // Omit 0-node documents (e.g. empty `principles/core-principles.md` or empty draft `cases/*.md`)
  // from spatial canvas layout so ghost 0-node islands never waste canvas space or skew Fit View.
  // Empty documents remain accessible in Left Sidebar & Panorama and materialize once a node is added.
  const populatedFiles = files.filter((vf) => (nodesByTerritory.get(vf.id)?.length ?? 0) > 0);
  if (populatedFiles.length === 0) {
    return {
      placedTerritories: [],
      nodeOffsets,
      territoryBounds,
    };
  }

  // Pre-partition incident edges per territory in a single O(E) pass for built-in algorithms so
  // multi-territory scenes (e.g. 250 territories × 20,000 edges) do not scan all 20k edges 250 times.
  const useIncidentEdgePartition = isBuiltinLayoutAlgo(algo) || !wb.pluginHost;
  const incidentEdgesByTerritory = new Map<string, EdgeCurveLayout[]>();
  if (useIncidentEdgePartition) {
    const cleanIdToTerritories = new Map<string, string[]>();
    for (const vf of populatedFiles) {
      incidentEdgesByTerritory.set(vf.id, []);
      for (const n of nodesByTerritory.get(vf.id) ?? []) {
        const cleanId = n.node_id.replace(/^#/, "");
        let list = cleanIdToTerritories.get(cleanId);
        if (!list) {
          list = [];
          cleanIdToTerritories.set(cleanId, list);
        }
        if (!list.includes(vf.id)) {
          list.push(vf.id);
        }
      }
    }
    for (const e of sceneEdges) {
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      const sTerrs = cleanIdToTerritories.get(sClean);
      const tTerrs = cleanIdToTerritories.get(tClean);
      if (sTerrs) {
        for (let i = 0; i < sTerrs.length; i++) {
          incidentEdgesByTerritory.get(sTerrs[i])?.push(e);
        }
      }
      if (tTerrs) {
        for (let i = 0; i < tTerrs.length; i++) {
          const tid = tTerrs[i];
          if (!sTerrs || !sTerrs.includes(tid)) {
            incidentEdgesByTerritory.get(tid)?.push(e);
          }
        }
      }
    }
  }

  // 1. Solve intra-territory node positions and intrinsic bounding box for each populated territory
  for (const vf of populatedFiles) {
    const terrNodes = nodesByTerritory.get(vf.id) ?? [];
    const terrEdges = useIncidentEdgePartition
      ? (incidentEdgesByTerritory.get(vf.id) ?? [])
      : sceneEdges;
    const terrNodeMap = computeTerritoryNodeOffsets(
      terrNodes,
      terrEdges,
      algo,
      mode,
      orderedBranchIds,
      paddingPreset,
    );
    for (const [k, pos] of terrNodeMap.entries()) {
      nodeOffsets.set(k, pos);
    }
    const extraChronoBottom =
      (algo === "chronological" || algo === "3d_chronos_helix") && vf.kind !== "principle"
        ? 18
        : 0;
    const hasWhatIfNodes = terrNodes.some((n) => Boolean(n.branch_id && n.branch_id !== "main"));
    const extraSwimlaneTop = hasWhatIfNodes ? (mode === "2d" ? 24 : 28) : 0;
    const intrinsic = computeTerritoryIntrinsicBounds(
      Array.from(terrNodeMap.values()),
      mode,
      paddingPreset,
      extraChronoBottom,
      extraSwimlaneTop,
    );
    territoryBounds.set(vf.id, intrinsic);
  }

  // 2. Solve inter-territory origins using actual territory widths & heights
  const is3d = mode === "3d";
  const spacing = getLayoutSpacingProfile(paddingPreset);
  const interGapX = Math.round((is3d ? 136 : 104) * spacing.territoryGapScale);
  const interGapY = Math.round((is3d ? 124 : 92) * spacing.territoryGapScale);
  const placedTerritories: Array<{
    vf: VaultFileEntry;
    id: string;
    originX: number;
    originY: number;
    originZ?: number;
    bounds: TerritoryIntrinsicBounds;
  }> = [];

  if (algo === "dag_layered") {
    const caseFiles = populatedFiles.filter((f) => f.kind !== "principle");
    const principleFiles = populatedFiles.filter((f) => f.kind === "principle");

    const caseCols = Math.min(2, Math.max(1, caseFiles.length));
    const caseRows = Math.max(1, Math.ceil(caseFiles.length / caseCols));
    const colWidths = new Array<number>(caseCols).fill(0);
    const rowHeights = new Array<number>(caseRows).fill(0);

    caseFiles.forEach((vf, idx) => {
      const col = idx % caseCols;
      const row = Math.floor(idx / caseCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height);
    });

    const colLeftX = new Array<number>(caseCols).fill(0);
    for (let c = 1; c < caseCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(caseRows).fill(0);
    for (let r = 1; r < caseRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    caseFiles.forEach((vf, idx) => {
      const col = idx % caseCols;
      const row = Math.floor(idx / caseCols);
      const bnd = territoryBounds.get(vf.id)!;
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] - bnd.localMinX),
        originY: Math.round(rowTopY[row] - bnd.localMinY),
        originZ: (row - (caseRows - 1) * 0.5) * 85 + (col % 2 === 0 ? -35 : 35),
        bounds: bnd,
      });
    });

    if (principleFiles.length > 0) {
      const totalCaseW =
        caseFiles.length > 0
          ? colLeftX[caseCols - 1] + colWidths[caseCols - 1]
          : 0;
      const totalCaseH =
        caseFiles.length > 0
          ? rowTopY[caseRows - 1] + rowHeights[caseRows - 1]
          : 0;
      const govLeftX =
        caseFiles.length > 0 ? totalCaseW + Math.round(interGapX * 1.15) : 0;
      const totalGovH =
        principleFiles.reduce((acc, pf) => acc + territoryBounds.get(pf.id)!.height, 0) +
        Math.max(0, principleFiles.length - 1) * interGapY;
      let curGovTopY = Math.max(0, Math.round((totalCaseH - totalGovH) * 0.5));

      for (const pf of principleFiles) {
        const bnd = territoryBounds.get(pf.id)!;
        placedTerritories.push({
          vf: pf,
          id: pf.id,
          originX: Math.round(govLeftX - bnd.localMinX),
          originY: Math.round(curGovTopY - bnd.localMinY),
          originZ: 180,
          bounds: bnd,
        });
        curGovTopY += bnd.height + interGapY;
      }
    }
  } else if (algo === "chronological") {
    // Sort territories by earliest node timestamp (cases first in chronological order, principles next)
    const chronoOrderedFiles = [...populatedFiles].sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === "principle" ? 1 : -1;
      }
      const nodesA = nodesByTerritory.get(a.id) ?? [];
      const nodesB = nodesByTerritory.get(b.id) ?? [];
      const earliestOf = (list: NodeSpatialLayout[]): string => {
        let minT = "9999-99-99";
        for (const n of list) {
          const t = (n.event_time || n.recorded_at || "9999-99-99").trim();
          if (t && t < minT) minT = t;
        }
        return minT;
      };
      const tA = earliestOf(nodesA);
      const tB = earliestOf(nodesB);
      if (tA !== tB) return tA.localeCompare(tB);
      return populatedFiles.indexOf(a) - populatedFiles.indexOf(b);
    });

    // Left -> Right, Top -> Bottom Chronological Territory Stream (never reversing odd rows)
    const timeCols = Math.min(2, Math.max(1, chronoOrderedFiles.length));
    const timeRows = Math.max(1, Math.ceil(chronoOrderedFiles.length / timeCols));
    const colWidths = new Array<number>(timeCols).fill(0);
    const rowHeights = new Array<number>(timeRows).fill(0);
    const stepStaggerY = timeCols > 1 ? (is3d ? 46 : 36) : 0;

    chronoOrderedFiles.forEach((vf, idx) => {
      const col = idx % timeCols;
      const row = Math.floor(idx / timeCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height + col * stepStaggerY);
    });

    const colLeftX = new Array<number>(timeCols).fill(0);
    for (let c = 1; c < timeCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(timeRows).fill(0);
    for (let r = 1; r < timeRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    chronoOrderedFiles.forEach((vf, idx) => {
      const col = idx % timeCols;
      const row = Math.floor(idx / timeCols);
      const bnd = territoryBounds.get(vf.id)!;
      const normIdx =
        chronoOrderedFiles.length <= 1
          ? 0
          : idx / (chronoOrderedFiles.length - 1) - 0.5;
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] - bnd.localMinX),
        originY: Math.round(rowTopY[row] + col * stepStaggerY - bnd.localMinY),
        originZ: vf.kind === "principle" ? 210 : Math.round(normIdx * 240),
        bounds: bnd,
      });
    });
  } else if (algo === "radial_hub") {
    const hubCenterX = is3d ? 480 : 420;
    const hubCenterY = is3d ? 320 : 260;

    // Pick the highest-salience Case territory (node count + cross-territory edge degree) as the central hub
    const nodeToTerr = new Map<string, string>();
    for (const vf of populatedFiles) {
      for (const n of nodesByTerritory.get(vf.id) ?? []) {
        nodeToTerr.set(n.node_id.replace(/^#/, ""), vf.id);
      }
    }
    const crossTerrDegree = new Map<string, number>();
    const outToHub = new Map<string, number>();
    const inFromHub = new Map<string, number>();
    for (const vf of populatedFiles) {
      crossTerrDegree.set(vf.id, 0);
      outToHub.set(vf.id, 0);
      inFromHub.set(vf.id, 0);
    }
    for (const e of sceneEdges) {
      const sT = nodeToTerr.get(e.source_id.replace(/^#/, ""));
      const tT = nodeToTerr.get(e.target_id.replace(/^#/, ""));
      if (sT && tT && sT !== tT) {
        crossTerrDegree.set(sT, (crossTerrDegree.get(sT) ?? 0) + 1);
        crossTerrDegree.set(tT, (crossTerrDegree.get(tT) ?? 0) + 1);
      }
    }

    const sortedByHubSalience = [...populatedFiles].sort((a, b) => {
      const aIsCase = a.kind !== "principle" ? 1 : 0;
      const bIsCase = b.kind !== "principle" ? 1 : 0;
      if (aIsCase !== bIsCase) return bIsCase - aIsCase;
      const scoreA =
        (nodesByTerritory.get(a.id)?.length ?? 0) * 2 + (crossTerrDegree.get(a.id) ?? 0) * 3;
      const scoreB =
        (nodesByTerritory.get(b.id)?.length ?? 0) * 2 + (crossTerrDegree.get(b.id) ?? 0) * 3;
      if (scoreA !== scoreB) return scoreB - scoreA;
      return populatedFiles.indexOf(a) - populatedFiles.indexOf(b);
    });

    const hubVf = sortedByHubSalience[0];
    const hubBnd = territoryBounds.get(hubVf.id)!;
    placedTerritories.push({
      vf: hubVf,
      id: hubVf.id,
      originX: Math.round(hubCenterX - (hubBnd.localMinX + hubBnd.width * 0.5)),
      originY: Math.round(hubCenterY - (hubBnd.localMinY + hubBnd.height * 0.5)),
      originZ: 0,
      bounds: hubBnd,
    });

    for (const e of sceneEdges) {
      const sT = nodeToTerr.get(e.source_id.replace(/^#/, ""));
      const tT = nodeToTerr.get(e.target_id.replace(/^#/, ""));
      if (sT && tT && sT !== tT) {
        if (tT === hubVf.id) outToHub.set(sT, (outToHub.get(sT) ?? 0) + 1);
        if (sT === hubVf.id) inFromHub.set(tT, (inFromHub.get(tT) ?? 0) + 1);
      }
    }

    const satellites = sortedByHubSalience.slice(1);
    if (satellites.length > 0) {
      // Polarize satellite territories into Left Arc (upstream / feeding into hub) and Right Arc (downstream / principles)
      const leftSats: VaultFileEntry[] = [];
      const rightSats: VaultFileEntry[] = [];
      satellites.forEach((satVf) => {
        if (satVf.kind === "principle") {
          rightSats.push(satVf);
        } else if ((outToHub.get(satVf.id) ?? 0) > (inFromHub.get(satVf.id) ?? 0)) {
          leftSats.push(satVf);
        } else if ((inFromHub.get(satVf.id) ?? 0) > (outToHub.get(satVf.id) ?? 0)) {
          rightSats.push(satVf);
        } else if (leftSats.length < rightSats.length) {
          leftSats.push(satVf);
        } else {
          rightSats.push(satVf);
        }
      });

      const placeSatelliteArc = (list: VaultFileEntry[], sideSign: -1 | 1) => {
        if (list.length === 0) return;
        const maxArcW = Math.max(...list.map((v) => territoryBounds.get(v.id)!.width));
        const totalArcH =
          list.reduce((acc, v) => acc + territoryBounds.get(v.id)!.height, 0) +
          Math.max(0, list.length - 1) * interGapY;
        const baseArcCenterX =
          hubCenterX + sideSign * (hubBnd.width * 0.5 + maxArcW * 0.5 + interGapX * 1.15);
        let curTopY = hubCenterY - totalArcH * 0.5;

        list.forEach((satVf, idx) => {
          const sb = territoryBounds.get(satVf.id)!;
          const normIdx =
            list.length <= 1 ? 0 : (idx - (list.length - 1) * 0.5) / ((list.length - 1) * 0.5);
          const curveBowX = list.length <= 1 ? 0 : Math.round((1 - normIdx * normIdx) * 44);
          const cx = baseArcCenterX + sideSign * curveBowX;
          const cy = curTopY + sb.height * 0.5;
          placedTerritories.push({
            vf: satVf,
            id: satVf.id,
            originX: Math.round(cx - (sb.localMinX + sb.width * 0.5)),
            originY: Math.round(cy - (sb.localMinY + sb.height * 0.5)),
            originZ: satVf.kind === "principle" ? 210 : Math.round(sideSign * 110 + normIdx * 95),
            bounds: sb,
          });
          curTopY += sb.height + interGapY;
        });
      };

      placeSatelliteArc(leftSats, -1);
      placeSatelliteArc(rightSats, 1);
    }
  } else if (algo === "3d_stratified") {
    // ── Volumetric 3D Inter-Territory Layout 1: Stratified Epistemic Tower Ring (`3d_stratified`) ──
    // - Places Principle files at the central Apex Sanctuary (`originZ = +180`) without colliding with surrounding Cases.
    // - Places Case pillars on a spacious horizontal orbital ring sized cleanly outside the Principle sanctuary.
    const caseFiles = populatedFiles.filter((f) => f.kind !== "principle");
    const principleFiles = populatedFiles.filter((f) => f.kind === "principle");
    const ringCenterX = 620;
    const ringCenterY = 360;

    const principleTotalW =
      principleFiles.reduce((s, pf) => s + territoryBounds.get(pf.id)!.width, 0) +
      Math.max(0, principleFiles.length - 1) * interGapX;
    const principleMaxH =
      principleFiles.length > 0
        ? Math.max(...principleFiles.map((pf) => territoryBounds.get(pf.id)!.height))
        : 0;

    let curPrincX = ringCenterX - principleTotalW * 0.5;
    principleFiles.forEach((pf, idx) => {
      const bnd = territoryBounds.get(pf.id)!;
      placedTerritories.push({
        vf: pf,
        id: pf.id,
        originX: Math.round(curPrincX - bnd.localMinX),
        originY: Math.round(ringCenterY - (bnd.localMinY + bnd.height * 0.5)),
        originZ: Math.round((180 + idx * 70) * spacing.zScale3d),
        bounds: bnd,
      });
      curPrincX += bnd.width + interGapX;
    });

    const maxCaseW =
      caseFiles.length > 0
        ? Math.max(...caseFiles.map((f) => territoryBounds.get(f.id)!.width))
        : 640;
    const maxCaseH =
      caseFiles.length > 0
        ? Math.max(...caseFiles.map((f) => territoryBounds.get(f.id)!.height))
        : 420;
    const sumCaseW = caseFiles.reduce((s, f) => s + territoryBounds.get(f.id)!.width + interGapX, 0);
    const sumCaseH = caseFiles.reduce((s, f) => s + territoryBounds.get(f.id)!.height + interGapY, 0);
    const minCoreClearX =
      principleFiles.length > 0
        ? principleTotalW * 0.5 + maxCaseW * 0.5 + interGapX * 1.15
        : maxCaseW * 0.65 + interGapX;
    const minCoreClearY =
      principleFiles.length > 0
        ? principleMaxH * 0.5 + maxCaseH * 0.5 + interGapY * 1.15
        : maxCaseH * 0.65 + interGapY;
    const ringRadiusX =
      caseFiles.length <= 1
        ? principleFiles.length > 0
          ? minCoreClearX
          : 0
        : Math.max(minCoreClearX, sumCaseW / (Math.PI * 1.85));
    const ringRadiusY =
      caseFiles.length <= 1
        ? 0
        : Math.max(minCoreClearY, sumCaseH / (Math.PI * 1.85));

    caseFiles.forEach((vf, idx) => {
      const bnd = territoryBounds.get(vf.id)!;
      const angle =
        caseFiles.length <= 1 ? Math.PI : -Math.PI * 0.5 + (idx / caseFiles.length) * Math.PI * 2;
      const cx = ringCenterX + Math.cos(angle) * ringRadiusX;
      const cy = ringCenterY + Math.sin(angle) * ringRadiusY;
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(cx - (bnd.localMinX + bnd.width * 0.5)),
        originY: Math.round(cy - (bnd.localMinY + bnd.height * 0.5)),
        originZ: Math.round(Math.sin(angle * 2) * 36 * spacing.zScale3d),
        bounds: bnd,
      });
    });
  } else if (algo === "3d_force_galaxy") {
    // ── Volumetric 3D Inter-Territory Layout 2: 3D Force Constellation / Fibonacci Sphere (`3d_force_galaxy`) ──
    // - Places Principle files at the Galactic Core `(620, 360, originZ = +180)` side-by-side without overlap.
    // - Distributes Case nebulae on concentric 3D orbital shells outside the core footprint with distinct `originZ`.
    const caseFiles = populatedFiles.filter((f) => f.kind !== "principle");
    const principleFiles = populatedFiles.filter((f) => f.kind === "principle");
    const coreX = 620;
    const coreY = 360;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    const principleTotalW =
      principleFiles.reduce((s, pf) => s + territoryBounds.get(pf.id)!.width, 0) +
      Math.max(0, principleFiles.length - 1) * interGapX;
    const principleMaxH =
      principleFiles.length > 0
        ? Math.max(...principleFiles.map((pf) => territoryBounds.get(pf.id)!.height))
        : 0;

    let curCoreX = coreX - principleTotalW * 0.5;
    principleFiles.forEach((pf, idx) => {
      const bnd = territoryBounds.get(pf.id)!;
      placedTerritories.push({
        vf: pf,
        id: pf.id,
        originX: Math.round(curCoreX - bnd.localMinX),
        originY: Math.round(coreY - (bnd.localMinY + bnd.height * 0.5)),
        originZ: Math.round((180 + idx * 80) * spacing.zScale3d),
        bounds: bnd,
      });
      curCoreX += bnd.width + interGapX;
    });

    const totalCases = Math.max(1, caseFiles.length);
    const maxCaseW =
      caseFiles.length > 0
        ? Math.max(...caseFiles.map((f) => territoryBounds.get(f.id)!.width))
        : 540;
    const maxCaseH =
      caseFiles.length > 0
        ? Math.max(...caseFiles.map((f) => territoryBounds.get(f.id)!.height))
        : 420;
    const baseShellX = Math.max(
      Math.round(540 * spacing.territoryGapScale),
      principleTotalW * 0.5 + maxCaseW * 0.55 + interGapX * 1.35,
    );
    const baseShellY = Math.max(
      Math.round(420 * spacing.territoryGapScale),
      principleMaxH * 0.5 + maxCaseH * 0.55 + interGapY * 1.35,
    );

    caseFiles.forEach((vf, idx) => {
      const bnd = territoryBounds.get(vf.id)!;
      const u = totalCases <= 1 ? 0 : 1 - (2 * (idx + 0.5)) / totalCases;
      const shellIdx = Math.floor(idx / 6);
      const rSphereXY = Math.max(0.82, Math.sqrt(Math.max(0.22, 1 - u * u * 0.45)));
      const theta = idx * goldenAngle;
      const shellDistX = baseShellX * (1 + shellIdx * 0.85);
      const shellDistY = baseShellY * (1 + shellIdx * 0.85);
      const cx =
        totalCases <= 1 && principleFiles.length === 0
          ? coreX
          : coreX + Math.cos(theta) * rSphereXY * shellDistX;
      const cy =
        totalCases <= 1 && principleFiles.length === 0
          ? coreY
          : coreY + Math.sin(theta) * rSphereXY * shellDistY;
      const cz = Math.round(u * 320 * spacing.zScale3d);
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(cx - (bnd.localMinX + bnd.width * 0.5)),
        originY: Math.round(cy - (bnd.localMinY + bnd.height * 0.5)),
        originZ: cz,
        bounds: bnd,
      });
    });
  } else if (algo === "3d_chronos_helix") {
    // ── Volumetric 3D Inter-Territory Layout 3: 3D Chronos Helix (`3d_chronos_helix`) ──
    // - Orders territories chronologically by earliest `@event_time` and places them along an
    //   ascending 3D helical spine (`originX` forward, `originY` wave, `originZ` climbing `-240 -> +280`).
    const chronoOrderedFiles = [...populatedFiles].sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === "principle" ? 1 : -1;
      }
      const nodesA = nodesByTerritory.get(a.id) ?? [];
      const nodesB = nodesByTerritory.get(b.id) ?? [];
      const earliestOf = (list: NodeSpatialLayout[]): string => {
        let minT = "9999-99-99";
        for (const n of list) {
          const t = (n.event_time || n.recorded_at || "9999-99-99").trim();
          if (t && t < minT) minT = t;
        }
        return minT;
      };
      const tA = earliestOf(nodesA);
      const tB = earliestOf(nodesB);
      if (tA !== tB) return tA.localeCompare(tB);
      return populatedFiles.indexOf(a) - populatedFiles.indexOf(b);
    });

    const total = Math.max(1, chronoOrderedFiles.length);
    // Keep the chronological spine readable when a project contains many
    // territories. A single X-axis corridor makes the camera fit the whole
    // project into a hairline. Pack the ordered territories into a compact
    // serpentine 3D lattice whose side grows with cbrt(N), while retaining
    // chronology in the traversal order and the Z climb between layers.
    const cubeSide = Math.max(2, Math.ceil(Math.cbrt(total)));
    const planeCapacity = cubeSide * cubeSide;
    const layerCount = Math.max(1, Math.ceil(total / planeCapacity));
    const colWidths = new Array<number>(cubeSide).fill(0);
    const rowHeights = new Array<number>(cubeSide).fill(0);
    chronoOrderedFiles.forEach((vf, idx) => {
      const bnd = territoryBounds.get(vf.id)!;
      const slot = idx % planeCapacity;
      const row = Math.floor(slot / cubeSide);
      const col = slot % cubeSide;
      colWidths[col] = Math.max(colWidths[col]!, bnd.width);
      rowHeights[row] = Math.max(rowHeights[row]!, bnd.height);
    });
    const colLeftX = new Array<number>(cubeSide).fill(0);
    const rowTopY = new Array<number>(cubeSide).fill(0);
    for (let col = 1; col < cubeSide; col++) {
      colLeftX[col] = colLeftX[col - 1]! + colWidths[col - 1]! + interGapX;
    }
    for (let row = 1; row < cubeSide; row++) {
      rowTopY[row] = rowTopY[row - 1]! + rowHeights[row - 1]! + interGapY;
    }
    chronoOrderedFiles.forEach((vf, idx) => {
      const bnd = territoryBounds.get(vf.id)!;
      const layer = Math.floor(idx / planeCapacity);
      const slot = idx % planeCapacity;
      const row = Math.floor(slot / cubeSide);
      const col = slot % cubeSide;
      const serpentineCol = row % 2 === 0 ? col : cubeSide - 1 - col;
      const serpentineRow = layer % 2 === 0 ? row : cubeSide - 1 - row;
      const helixPhase = idx * 1.15;
      const climbZ =
        vf.kind === "principle"
          ? Math.round(320 * spacing.zScale3d)
          : layerCount <= 1
            ? 0
            : Math.round(
                ((layer / (layerCount - 1) - 0.5) * 480 + Math.cos(helixPhase) * 75) *
                  spacing.zScale3d,
              );
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[serpentineCol]! - bnd.localMinX),
        originY: Math.round(rowTopY[serpentineRow]! - bnd.localMinY),
        originZ: climbZ,
        bounds: bnd,
      });
    });
  } else if (algo === "3d_lattice") {
    // ── Volumetric 3D Inter-Territory Layout 4: 3D Stratified Lattice (`3d_lattice`) ──
    // - Arranges Case blocks on an orderly orthogonal XY grid with crisp Z-tier staging (`-140 / 0 / +140`),
    //   and crowns Principle blocks on a dedicated elevated sanctuary column (`originZ = +240`) with zero XY overlap.
    const caseFiles = populatedFiles.filter((f) => f.kind !== "principle");
    const principleFiles = populatedFiles.filter((f) => f.kind === "principle");
    const gridCols = caseFiles.length <= 1 ? 1 : caseFiles.length <= 5 ? 2 : 3;
    const gridRows = Math.max(1, Math.ceil(caseFiles.length / gridCols));
    const colWidths = new Array<number>(gridCols).fill(0);
    const rowHeights = new Array<number>(gridRows).fill(0);

    caseFiles.forEach((vf, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height);
    });

    const colLeftX = new Array<number>(gridCols).fill(0);
    for (let c = 1; c < gridCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(gridRows).fill(0);
    for (let r = 1; r < gridRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    const totalGridW =
      caseFiles.length > 0 ? colLeftX[gridCols - 1] + colWidths[gridCols - 1] : 0;
    const totalGridH =
      caseFiles.length > 0 ? rowTopY[gridRows - 1] + rowHeights[gridRows - 1] : 0;

    caseFiles.forEach((vf, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      const bnd = territoryBounds.get(vf.id)!;
      const cellCenterOffsetX = Math.max(0, Math.round((colWidths[col] - bnd.width) * 0.5));
      const zTier =
        caseFiles.length <= 1 ? 0 : Math.round((((col + row) % 3) - 1) * 140 * spacing.zScale3d);
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] + cellCenterOffsetX - bnd.localMinX),
        originY: Math.round(rowTopY[row] - bnd.localMinY),
        originZ: zTier,
        bounds: bnd,
      });
    });

    if (principleFiles.length > 0) {
      const govLeftX = caseFiles.length > 0 ? totalGridW + Math.round(interGapX * 1.2) : 0;
      const totalGovH =
        principleFiles.reduce((acc, pf) => acc + territoryBounds.get(pf.id)!.height, 0) +
        Math.max(0, principleFiles.length - 1) * interGapY;
      let curGovTopY = Math.max(0, Math.round((totalGridH - totalGovH) * 0.5));

      principleFiles.forEach((pf, idx) => {
        const bnd = territoryBounds.get(pf.id)!;
        placedTerritories.push({
          vf: pf,
          id: pf.id,
          originX: Math.round(govLeftX - bnd.localMinX),
          originY: Math.round(curGovTopY - bnd.localMinY),
          originZ: Math.round((240 + idx * 70) * spacing.zScale3d),
          bounds: bnd,
        });
        curGovTopY += bnd.height + interGapY;
      });
    }
  } else {
    // `compact_matrix`: Left -> Right, Top -> Bottom Bento Matrix with balanced column centering
    const gridCols = populatedFiles.length <= 1 ? 1 : populatedFiles.length <= 5 ? 2 : 3;
    const gridRows = Math.max(1, Math.ceil(populatedFiles.length / gridCols));
    const colWidths = new Array<number>(gridCols).fill(0);
    const rowHeights = new Array<number>(gridRows).fill(0);

    populatedFiles.forEach((vf, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      const bnd = territoryBounds.get(vf.id)!;
      colWidths[col] = Math.max(colWidths[col], bnd.width);
      rowHeights[row] = Math.max(rowHeights[row], bnd.height);
    });

    const colLeftX = new Array<number>(gridCols).fill(0);
    for (let c = 1; c < gridCols; c++) {
      colLeftX[c] = colLeftX[c - 1] + colWidths[c - 1] + interGapX;
    }
    const rowTopY = new Array<number>(gridRows).fill(0);
    for (let r = 1; r < gridRows; r++) {
      rowTopY[r] = rowTopY[r - 1] + rowHeights[r - 1] + interGapY;
    }

    populatedFiles.forEach((vf, idx) => {
      const col = idx % gridCols;
      const row = Math.floor(idx / gridCols);
      const bnd = territoryBounds.get(vf.id)!;
      const cellCenterOffsetX = Math.max(0, Math.round((colWidths[col] - bnd.width) * 0.5));
      placedTerritories.push({
        vf,
        id: vf.id,
        originX: Math.round(colLeftX[col] + cellCenterOffsetX - bnd.localMinX),
        originY: Math.round(rowTopY[row] - bnd.localMinY),
        originZ: vf.kind === "principle" ? 200 : Math.round((row - (gridRows - 1) * 0.5) * 110 + (col - (gridCols - 1) * 0.5) * 65),
        bounds: bnd,
      });
    });
  }

  // Dense volumetric projects use a compact three-deck territory scaffold. The
  // existing order remains the semantic cue, while shell/ring radius growth is
  // prevented from shrinking the whole project to an unreadable overview.
  if (mode === "3d" && isVolumetric3DLayoutAlgo(algo) && placedTerritories.length > 16) {
    const total = placedTerritories.length;
    const layerCount = Math.min(3, Math.max(1, Math.ceil(Math.cbrt(total))));
    const cols = Math.max(2, Math.ceil(Math.sqrt(total / layerCount)));
    const planeCapacity = cols * cols;
    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(cols).fill(0);
    for (let idx = 0; idx < total; idx++) {
      const bnd = placedTerritories[idx]!.bounds;
      const slot = idx % planeCapacity;
      colWidths[slot % cols] = Math.max(colWidths[slot % cols]!, bnd.width);
      rowHeights[Math.floor(slot / cols)] = Math.max(rowHeights[Math.floor(slot / cols)]!, bnd.height);
    }
    const colLeftX = new Array<number>(cols).fill(0);
    const rowTopY = new Array<number>(cols).fill(0);
    for (let col = 1; col < cols; col++) colLeftX[col] = colLeftX[col - 1]! + colWidths[col - 1]! + interGapX;
    for (let row = 1; row < cols; row++) rowTopY[row] = rowTopY[row - 1]! + rowHeights[row - 1]! + interGapY;
    const shears = [
      { x: 0, y: 0 },
      { x: Math.round(90 * spacing.xyScale3d), y: Math.round(75 * spacing.xyScale3d) },
      { x: Math.round(180 * spacing.xyScale3d), y: Math.round(150 * spacing.xyScale3d) },
    ];
    for (let idx = 0; idx < total; idx++) {
      const item = placedTerritories[idx]!;
      const bnd = item.bounds;
      const layer = Math.floor(idx / planeCapacity);
      const slot = idx % planeCapacity;
      const row = Math.floor(slot / cols);
      const col = slot % cols;
      const serpentineCol = row % 2 === 0 ? col : cols - 1 - col;
      const serpentineRow = layer % 2 === 0 ? row : cols - 1 - row;
      const shear = shears[layer % shears.length]!;
      item.originX = Math.round(colLeftX[serpentineCol]! + shear.x + (colWidths[serpentineCol]! - bnd.width) * 0.5 - bnd.localMinX);
      item.originY = Math.round(rowTopY[serpentineRow]! + shear.y + (rowHeights[serpentineRow]! - bnd.height) * 0.5 - bnd.localMinY);
      item.originZ = item.vf.kind === "principle"
        ? Math.round(280 * spacing.zScale3d)
        : Math.round((layer - (layerCount - 1) * 0.5) * 260 * spacing.zScale3d);
    }
  }

  // Guarantee zero canonical territory-to-territory overlap across all layout algorithms
  enforceTerritoryAABBNonOverlap(placedTerritories, interGapX, interGapY);

  return {
    placedTerritories,
    nodeOffsets,
    territoryBounds,
  };
}

function materializeSpatialLayoutFromCacheEntry(
  entry: CanonicalSpatialLayoutCacheEntry,
  projectId: string,
  algo: LayoutAlgorithmId,
  mode: "2d" | "3d",
  territoryOffsetMap: Map<string, { dx: number; dy: number; dz?: number }>,
): ProjectSpatialLayoutResult {
  const territories = new Map<string, TerritoryLayoutInfo>();
  for (const item of entry.placedTerritories) {
    const customKey = `${projectId}::${algo}::${mode}::${item.vf.id}`;
    const customOffset = territoryOffsetMap.get(customKey);
    territories.set(item.vf.id, {
      case_id: item.vf.id,
      rel_path: item.vf.rel_path,
      title: item.vf.title,
      kind: item.vf.kind,
      originX: item.originX + (customOffset?.dx ?? 0),
      originY: item.originY + (customOffset?.dy ?? 0),
      originZ: (item.originZ ?? 0) + (customOffset?.dz ?? 0),
    });
  }
  return {
    territories,
    nodeOffsets: entry.nodeOffsets,
    territoryBounds: entry.territoryBounds,
  };
}

/**
 * Unified, deterministic multi-algorithm spatial layout solver (`dag_layered`, `chronological`,
 * `radial_hub`, `compact_matrix`) for both `2d` and `3d` modes:
 * 1. Solves intra-territory node offsets (`nodeOffsets`) with full awareness of sibling nodes,
 *    causal edges, semantic layers, and minimum AABB clearance (zero node-on-node overlap).
 * 2. Computes each territory's exact intrinsic bounding box (`territoryBounds`) from its nodes + padding.
 * 3. Positions territory islands (`territories`) using their true dimensions and an AABB separation
 *    pass so no two territories ever overlap in any layout mode.
 * 4. Memoizes canonical layout results by `(projectId, mode, algo, paddingPreset, activeBranchId, includeAllWhatIfBranches)`
 *    so 60–120fps render frames are O(1) cache hits when scene topology is unchanged.
 */
export function computeProjectSpatialLayout(options?: {
  mode?: "2d" | "3d";
  algo?: LayoutAlgorithmId;
  volumetric?: boolean;
  vaultFiles?: VaultFileEntry[];
  sceneNodes?: NodeSpatialLayout[];
  sceneEdges?: EdgeCurveLayout[];
  paddingPreset?: TerritoryPaddingMode;
  activeBranchId?: string;
  includeAllWhatIfBranches?: boolean;
  territoryOffsetMap?: Map<string, { dx: number; dy: number; dz?: number }>;
  projectId?: string;
  orderedBranchIds?: ReadonlyArray<string>;
}): ProjectSpatialLayoutResult {
  const mode = options?.mode ?? wb.activeViewMode;
  const requestedAlgo = options?.algo ?? wb.activeLayoutAlgo;
  const isVolumetric =
    options?.volumetric ??
    (mode === "3d" &&
      (isVolumetric3DLayoutAlgo(requestedAlgo) ||
        (options?.algo === undefined && isVolumetric3DSceneActive())));
  const algo = isVolumetric3DLayoutAlgo(requestedAlgo)
    ? requestedAlgo
    : resolveEffectiveLayoutSolverAlgo(requestedAlgo, mode === "3d" && isVolumetric);
  const vaultFiles = options?.vaultFiles ?? wb.SNAP?.vault_files ?? [];
  const rawSceneNodes = options?.sceneNodes ?? wb.SNAP?.scene?.nodes ?? [];
  const rawSceneEdges = options?.sceneEdges ?? wb.SNAP?.scene?.edges ?? [];
  const paddingPreset = options?.paddingPreset ?? wb.activeTerritoryPadding;
  const activeBranchId = options?.activeBranchId ?? wb.SNAP?.active_branch_id ?? "main";
  const includeAllWhatIfBranches = options?.includeAllWhatIfBranches ?? wb.showAllWhatIfBranches;
  const territoryOffsetMap = options?.territoryOffsetMap ?? wb.customTerritoryOffsetMap;
  const projectId = options?.projectId ?? wb.SNAP?.active_project_id ?? "default";

  const files = vaultFiles.filter((f) => f.kind !== "source");
  if (files.length === 0) {
    return {
      territories: new Map<string, TerritoryLayoutInfo>(),
      nodeOffsets: new Map<string, { dx: number; dy: number }>(),
      territoryBounds: new Map<string, TerritoryIntrinsicBounds>(),
    };
  }

  const cacheKey = computeCanonicalSpatialLayoutCacheKey({
    projectId,
    mode,
    algo,
    paddingPreset,
    activeBranchId,
    includeAllWhatIfBranches,
  });
  const modeSettledKey = `${projectId}::${mode}`;
  const cached = wb.canonicalSpatialLayoutCache.get(cacheKey);
  if (
    cached &&
    cached.vaultFilesRef === vaultFiles &&
    cached.sceneNodesRef === rawSceneNodes &&
    cached.sceneEdgesRef === rawSceneEdges &&
    cached.fileCount === files.length &&
    cached.nodeCount === rawSceneNodes.length &&
    cached.edgeCount === rawSceneEdges.length
  ) {
    wb.lastSettledSpatialLayoutByMode.set(modeSettledKey, cached);
    return materializeSpatialLayoutFromCacheEntry(
      cached,
      projectId,
      algo,
      mode,
      territoryOffsetMap,
    );
  }

  // P3 (`T3.2`): While a cold built-in layout solve for `cacheKey` is in flight on the background Worker,
  // keep the previous settled layout on screen so the main thread never stalls on 10k-node cold solves.
  if (wb.pendingWorkerLayoutKey === cacheKey && isBuiltinLayoutAlgo(algo)) {
    const previousModeKey = `${projectId}::${mode === "3d" ? "2d" : "3d"}`;
    const prevSettled =
      wb.lastSettledSpatialLayoutByMode.get(modeSettledKey) ??
      wb.lastSettledSpatialLayoutByMode.get(previousModeKey);
    if (
      prevSettled &&
      prevSettled.vaultFilesRef === vaultFiles &&
      prevSettled.sceneNodesRef === rawSceneNodes &&
      prevSettled.sceneEdgesRef === rawSceneEdges
    ) {
      return materializeSpatialLayoutFromCacheEntry(
        prevSettled,
        projectId,
        algo,
        mode,
        territoryOffsetMap,
      );
    }
  }

  const solved = solveCanonicalSpatialLayoutCore({
    mode,
    algo,
    files,
    rawSceneNodes,
    rawSceneEdges,
    paddingPreset,
    activeBranchId,
    includeAllWhatIfBranches,
    orderedBranchIds: options?.orderedBranchIds,
  });

  if (solved.placedTerritories.length === 0) {
    return {
      territories: new Map<string, TerritoryLayoutInfo>(),
      nodeOffsets: new Map<string, { dx: number; dy: number }>(),
      territoryBounds: new Map<string, TerritoryIntrinsicBounds>(),
    };
  }

  const entry: CanonicalSpatialLayoutCacheEntry = {
    vaultFilesRef: vaultFiles,
    sceneNodesRef: rawSceneNodes,
    sceneEdgesRef: rawSceneEdges,
    nodeCount: rawSceneNodes.length,
    edgeCount: rawSceneEdges.length,
    fileCount: files.length,
    placedTerritories: solved.placedTerritories,
    nodeOffsets: solved.nodeOffsets,
    territoryBounds: solved.territoryBounds,
  };
  wb.canonicalSpatialLayoutCache.set(cacheKey, entry);
  wb.lastSettledSpatialLayoutByMode.set(modeSettledKey, entry);

  return materializeSpatialLayoutFromCacheEntry(entry, projectId, algo, mode, territoryOffsetMap);
}

export function computeProjectTerritories(mode: "2d" | "3d" = wb.activeViewMode): Map<string, TerritoryLayoutInfo> {
  if (!wb.SNAP) return new Map<string, TerritoryLayoutInfo>();
  return computeProjectSpatialLayout({ mode }).territories;
}

/**
 * Computes deterministic target node positions within its territory according to `activeLayoutAlgo`,
 * then smoothly interpolates (`lerp`) from the previous frame's coordinates for silky layout transitions.
 */
export function computeTargetNodeOffsetInTerritory(
  n: NodeSpatialLayout,
  localIdx: number,
  totalInTerritory: number,
  _globalChronoRank: number,
  mode: "2d" | "3d",
  precomputedOffsets?: Map<string, { dx: number; dy: number; dz?: number }>,
): { dx: number; dy: number; dz?: number } {
  const cleanId = n.node_id.replace(/^#/, "");
  const lookupKey = `${cleanId}::${n.branch_id}`;
  const hit = precomputedOffsets?.get(lookupKey);
  if (hit) {
    return hit;
  }
  if (wb.SNAP) {
    const layoutHit = computeProjectSpatialLayout({ mode }).nodeOffsets.get(lookupKey);
    if (layoutHit) {
      return layoutHit;
    }
  }

  const is3d = mode === "3d";
  const spacing = getLayoutSpacingProfile(wb.activeTerritoryPadding);
  const cols = totalInTerritory <= 1 ? 1 : totalInTerritory <= 6 ? 2 : 3;
  const col = localIdx % cols;
  const row = Math.floor(localIdx / cols);
  const stepX = is3d
    ? Math.round(286 * spacing.xyScale3d)
    : scaleLayoutStep2D(288, CARD_WIDTH_2D, wb.activeTerritoryPadding);
  const stepY = is3d
    ? Math.round(160 * spacing.xyScale3d)
    : scaleLayoutStep2D(120, CARD_HEIGHT_2D, wb.activeTerritoryPadding);
  return {
    dx: (is3d ? 148 : 38) + col * stepX,
    dy: (is3d ? 118 : 58) + row * stepY,
    dz: 0,
  };
}

export function getInterpolatedNodeWorldPos(
  key: string,
  targetWx: number,
  targetWy: number,
  instantSnap = false,
  targetWz = 0,
): { wx: number; wy: number; wz: number } {
  const scopedKey = `${wb.SNAP?.active_project_id ?? "default"}::${key}`;
  const prev = animatedNodePosMap.get(scopedKey);
  if (!prev || instantSnap) {
    const init = { wx: targetWx, wy: targetWy, wz: targetWz };
    animatedNodePosMap.set(scopedKey, init);
    return init;
  }
  prev.wx += (targetWx - prev.wx) * 0.18;
  prev.wy += (targetWy - prev.wy) * 0.18;
  prev.wz += (targetWz - prev.wz) * 0.18;
  return prev;
}

export function getInterpolatedTerritoryBounds(
  key: string,
  targetMinX: number,
  targetMinY: number,
  targetMaxX: number,
  targetMaxY: number,
  instantSnap = false,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const scopedKey = `${wb.SNAP?.active_project_id ?? "default"}::${key}`;
  const prev = animatedTerritoryBoundsMap.get(scopedKey);
  if (!prev || instantSnap) {
    const init = {
      minX: targetMinX,
      minY: targetMinY,
      maxX: targetMaxX,
      maxY: targetMaxY,
    };
    animatedTerritoryBoundsMap.set(scopedKey, init);
    return init;
  }
  prev.minX += (targetMinX - prev.minX) * 0.18;
  prev.minY += (targetMinY - prev.minY) * 0.18;
  prev.maxX += (targetMaxX - prev.maxX) * 0.18;
  prev.maxY += (targetMaxY - prev.maxY) * 0.18;
  return prev;
}
