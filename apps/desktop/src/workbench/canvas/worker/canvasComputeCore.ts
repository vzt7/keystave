// Pure Worker compute core for P3 (`T3.1` OffscreenCanvas probe, `T3.2` spatial layout, `T3.3` full routing).
import {
  filterAndOverlayCounterfactualScene,
  shouldShowNodeInBranchView,
} from "../../../diffAndWhatIf.ts";
import { isPrincipleTierNode } from "../../../modeCatalog.ts";
import {
  isVolumetric3DLayoutAlgo,
  type EdgeCurveLayout,
  type LayoutAlgorithmId,
  type NodeSpatialLayout,
  type TerritoryPaddingMode,
  type VaultFileEntry,
} from "../../core/types.ts";
import {
  CARD_HEIGHT_2D,
  CARD_WIDTH_2D,
  getLayoutSpacingProfile,
  portFanSortCoord,
  resolveAdaptive2DEdgePorts,
  scaleLayoutStep2D,
} from "../../layout/layoutGeometry.ts";
import type { TerritoryIntrinsicBounds, TerritoryLayoutInfo } from "../../layout/layoutTypes.ts";
import { solveCanonicalSpatialLayoutCore } from "../../layout/projectLayout.ts";
import type {
  CardObstacleBox2D,
  EdgeSplineSolveMemo2D,
  EdgeSplineSolveMemo3D,
  SculptureObstacle3D,
} from "../canvasTypes.ts";
import {
  EDGE_ROUTE_3D_WINDOW_PAD,
  EDGE_ROUTE_WINDOW_PAD_X,
  EDGE_ROUTE_WINDOW_PAD_Y,
  resolveElevatedArch3DMemoized,
  resolveObstacleAware2DSplineMemoized,
} from "../edgeSplines.ts";
import {
  buildDenseEdgeRouteOrderIndices,
  resolveDenseEdgeRouteStride2D,
  resolveDenseEdgeRouteStride3D,
} from "../lod.ts";
import { computeEdgeWeightSalience, computeSceneNodeWeights } from "../edgeStyling.ts";
import {
  cardObstacleBounds2D,
  sculptureObstacleBounds3D,
  UniformSpatialGrid,
} from "../spatialGrid.ts";
import {
  type OffscreenCanvasWorkerProbePayload,
  runWorkerSideOffscreenProbe,
} from "./offscreenSpike.ts";

export interface WorkerLayoutAndRouteJobPayload {
  cacheKey: string;
  projectId: string;
  mode: "2d" | "3d";
  algo: LayoutAlgorithmId;
  paddingPreset: TerritoryPaddingMode;
  activeBranchId: string;
  includeAllWhatIfBranches: boolean;
  orderedBranchIds: string[];
  vaultFiles: VaultFileEntry[];
  sceneNodes: NodeSpatialLayout[];
  sceneEdges: EdgeCurveLayout[];
  territoryOffsets: Array<[string, { dx: number; dy: number; dz?: number }]>;
  customNodePositions: Array<[string, { wx: number; wy: number; wz?: number }]>;
  /** Optional wall-clock cap (ms) for 2D route pre-solving inside the Worker (`default = 180`). */
  maxRouteSolveMs?: number;
}

export interface WorkerLayoutAndRouteJobResult {
  cacheKey: string;
  projectId: string;
  mode: "2d" | "3d";
  algo: LayoutAlgorithmId;
  placedTerritories: Array<{
    vf: VaultFileEntry;
    id: string;
    originX: number;
    originY: number;
    originZ?: number;
    bounds: TerritoryIntrinsicBounds;
  }>;
  nodeOffsets: Array<[string, { dx: number; dy: number; dz?: number }]>;
  territoryBounds: Array<[string, TerritoryIntrinsicBounds]>;
  solvedRoutes2D: Array<[string, EdgeSplineSolveMemo2D]>;
  solvedRoutes3D: Array<[string, EdgeSplineSolveMemo3D]>;
  layoutMs: number;
  routeMs: number;
}

export type CanvasComputeWorkerRequest =
  | {
      type: "probe_offscreen";
      requestId: number;
      canvas?: OffscreenCanvas | null;
    }
  | {
      type: "solve_layout_and_routes";
      requestId: number;
      payload: WorkerLayoutAndRouteJobPayload;
    };

export type CanvasComputeWorkerResponse =
  | {
      type: "probe_offscreen_result";
      requestId: number;
      payload: OffscreenCanvasWorkerProbePayload;
    }
  | {
      type: "solve_layout_and_routes_result";
      requestId: number;
      payload: WorkerLayoutAndRouteJobResult;
    }
  | {
      type: "worker_error";
      requestId: number;
      error: string;
    };

const CARD_W_2D = 228;
const CARD_H_2D = 82;

/**
 * Pre-solves full obstacle-avoiding 2D or 3D edge routes (`T3.3`) for a given layout so the
 * main-thread frame loop only reads the cache and steps spring damping during layout switches.
 */
export function batchPreSolveEdgeRoutes(params: {
  projectId: string;
  mode: "2d" | "3d";
  algo: LayoutAlgorithmId;
  paddingPreset?: TerritoryPaddingMode;
  activeBranchId: string;
  includeAllWhatIfBranches: boolean;
  territories: ReadonlyMap<string, TerritoryLayoutInfo>;
  nodeOffsets: ReadonlyMap<string, { dx: number; dy: number; dz?: number }>;
  sceneNodes: NodeSpatialLayout[];
  sceneEdges: EdgeCurveLayout[];
  customNodePositions?: ReadonlyMap<string, { wx: number; wy: number; wz?: number }>;
  maxRouteSolveMs?: number;
}): {
  solvedRoutes2D: Array<[string, EdgeSplineSolveMemo2D]>;
  solvedRoutes3D: Array<[string, EdgeSplineSolveMemo3D]>;
} {
  const {
    projectId,
    mode,
    algo,
    paddingPreset = "standard",
    activeBranchId,
    includeAllWhatIfBranches,
    territories,
    nodeOffsets,
    sceneNodes: rawSceneNodes,
    sceneEdges: rawSceneEdges,
    customNodePositions,
    maxRouteSolveMs = 180,
  } = params;

  const solvedRoutes2D: Array<[string, EdgeSplineSolveMemo2D]> = [];
  const solvedRoutes3D: Array<[string, EdgeSplineSolveMemo3D]> = [];
  if (territories.size === 0 || rawSceneEdges.length === 0) {
    return { solvedRoutes2D, solvedRoutes3D };
  }

  const filteredScene = filterAndOverlayCounterfactualScene(
    rawSceneNodes,
    rawSceneEdges,
    activeBranchId,
    includeAllWhatIfBranches,
  );
  const renderableNodes = filteredScene.renderableNodes;
  const renderableEdges = filteredScene.renderableEdges;
  const nodeWeightsMap = computeSceneNodeWeights(renderableNodes, renderableEdges);
  const territoryList = Array.from(territories.values());

  interface PlacedTargetNode {
    node: NodeSpatialLayout;
    cleanId: string;
    nodeKey: string;
    wx: number;
    wy: number;
    wz: number;
    nodeWeight: number;
    scale2d: number;
    scale3d: number;
    restCardW: number;
    restCardH: number;
    box2d: CardObstacleBox2D;
  }

  const placedNodes: PlacedTargetNode[] = [];
  const nodeIdxByKey = new Map<string, number>();
  const territoryTotals = new Map<string, number>();
  const territoryLocalIdx = new Map<string, number>();

  for (const n of renderableNodes) {
    if (!shouldShowNodeInBranchView(n.branch_id, activeBranchId, includeAllWhatIfBranches)) {
      continue;
    }
    let territoryKey = n.case_id;
    if (!territories.has(territoryKey)) {
      const matched = territoryList.find(
        (tItem) =>
          tItem.case_id === n.case_id ||
          (tItem.kind === "principle" && isPrincipleTierNode(n)),
      );
      if (matched) territoryKey = matched.case_id;
    }
    if (!territories.has(territoryKey)) continue;
    territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
  }

  const is3d = mode === "3d";
  for (const n of renderableNodes) {
    if (!shouldShowNodeInBranchView(n.branch_id, activeBranchId, includeAllWhatIfBranches)) {
      continue;
    }
    let territoryKey = n.case_id;
    if (!territories.has(territoryKey)) {
      const matched = territoryList.find(
        (tItem) =>
          tItem.case_id === n.case_id ||
          (tItem.kind === "principle" && isPrincipleTierNode(n)),
      );
      if (matched) territoryKey = matched.case_id;
    }
    const tinfo = territories.get(territoryKey);
    if (!tinfo) continue;

    const cleanId = n.node_id.replace(/^#/, "");
    const nodeKey = `${cleanId}::${n.branch_id}`;
    const localIdx = territoryLocalIdx.get(territoryKey) ?? 0;
    territoryLocalIdx.set(territoryKey, localIdx + 1);
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;

    let offset = nodeOffsets.get(nodeKey);
    if (!offset) {
      const spacing = getLayoutSpacingProfile(paddingPreset);
      const cols = totalInTerritory <= 1 ? 1 : totalInTerritory <= 6 ? 2 : 3;
      const col = localIdx % cols;
      const row = Math.floor(localIdx / cols);
      const stepX = is3d
        ? Math.round(286 * spacing.xyScale3d)
        : scaleLayoutStep2D(288, CARD_WIDTH_2D, paddingPreset);
      const stepY = is3d
        ? Math.round(160 * spacing.xyScale3d)
        : scaleLayoutStep2D(120, CARD_HEIGHT_2D, paddingPreset);
      offset = {
        dx: (is3d ? 148 : 38) + col * stepX,
        dy: (is3d ? 118 : 58) + row * stepY,
      };
    }

    const customKey = `${projectId}::${algo}::${mode}::${cleanId}::${n.branch_id}`;
    const customPos = customNodePositions?.get(customKey);
    const wx = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const wy = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const isVolAlgo = isVolumetric3DLayoutAlgo(algo);
    const wz = customPos && typeof customPos.wz === "number"
      ? customPos.wz
      : isVolAlgo
        ? (tinfo.originZ ?? 0) + (offset.dz ?? 0)
        : 0;
    const wp = nodeWeightsMap.get(cleanId);
    const nodeWeight = wp?.weight ?? 0;
    const scale2d = wp?.scale2d ?? 1.0;
    const scale3d = wp?.scale3d ?? 1.0;
    const restCardW = Math.round(CARD_W_2D * scale2d);
    const restCardH = Math.round(CARD_H_2D * (0.97 + 0.08 * nodeWeight));
    const restOffsetX = (CARD_W_2D - restCardW) * 0.5;
    const restOffsetY = (CARD_H_2D - restCardH) * 0.5;
    const box2d: CardObstacleBox2D = {
      id: cleanId,
      x: wx + restOffsetX,
      y: wy + restOffsetY,
      w: restCardW,
      h: restCardH,
    };

    const idx = placedNodes.length;
    placedNodes.push({
      node: n,
      cleanId,
      nodeKey,
      wx,
      wy,
      wz,
      nodeWeight,
      scale2d,
      scale3d,
      restCardW,
      restCardH,
      box2d,
    });
    nodeIdxByKey.set(nodeKey, idx);
    if (!nodeIdxByKey.has(cleanId) || n.branch_id === "main") {
      nodeIdxByKey.set(cleanId, idx);
    }
  }

  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  const projectPrefix = `${projectId}::`;
  // Keep worker pre-solving on the same bounded deterministic sample as the
  // foreground 2D/3D passes. Unsampled edges are still routed lazily when a
  // selection, hover, or spotlight asks for them on the main thread.
  const denseEdgeStride =
    mode === "3d"
      ? resolveDenseEdgeRouteStride3D(renderableEdges.length, 1)
      : resolveDenseEdgeRouteStride2D(renderableEdges.length, 1);
  const denseRouteOrderIndices = buildDenseEdgeRouteOrderIndices(
    renderableEdges.length,
    denseEdgeStride,
  );
  const routeOrderCount = denseRouteOrderIndices?.length ?? renderableEdges.length;

  if (mode === "2d") {
    let geometryDigest2d = 0x811c9dc5;
    const feedGeom2d = (v: number) => {
      geometryDigest2d = Math.imul(geometryDigest2d ^ v, 0x01000193);
    };
    for (let i = 0; i < algo.length; i++) {
      feedGeom2d(algo.charCodeAt(i));
    }
    feedGeom2d(placedNodes.length);
    const obstacles2d: CardObstacleBox2D[] = [];
    for (let i = 0; i < placedNodes.length; i++) {
      const p = placedNodes[i];
      feedGeom2d(Math.round(p.wx * 2));
      feedGeom2d(Math.round(p.wy * 2));
      feedGeom2d(p.restCardW);
      feedGeom2d(p.restCardH);
      obstacles2d.push(p.box2d);
    }
    geometryDigest2d >>>= 0;

    const grid2d = new UniformSpatialGrid<CardObstacleBox2D>(320);
    grid2d.rebuild(obstacles2d, cardObstacleBounds2D);

    const edgeCount = renderableEdges.length;
    const portPairs = new Array<ReturnType<typeof resolveAdaptive2DEdgePorts> | undefined>(
      edgeCount,
    );
    const outFanOffsets = new Float32Array(edgeCount);
    const inFanOffsets = new Float32Array(edgeCount);
    const outgoingByPort = new Map<string, Array<{ orderIdx: number; sortCoord: number }>>();
    const incomingByPort = new Map<string, Array<{ orderIdx: number; sortCoord: number }>>();

    for (let routeOrderIdx = 0; routeOrderIdx < routeOrderCount; routeOrderIdx++) {
      const orderIdx = denseRouteOrderIndices?.[routeOrderIdx] ?? routeOrderIdx;
      const e = renderableEdges[orderIdx];
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      const sIdx = nodeIdxByKey.get(`${sClean}::${e.branch_id}`) ?? nodeIdxByKey.get(sClean);
      const tIdx = nodeIdxByKey.get(`${tClean}::${e.branch_id}`) ?? nodeIdxByKey.get(tClean);
      if (sIdx === undefined || tIdx === undefined) continue;
      const s = placedNodes[sIdx];
      const tNode = placedNodes[tIdx];
      const portPair = resolveAdaptive2DEdgePorts(s.box2d, tNode.box2d, algo);
      portPairs[orderIdx] = portPair;

      const outKey = `${sClean}::${portPair.sourceSide}`;
      let outList = outgoingByPort.get(outKey);
      if (!outList) {
        outList = [];
        outgoingByPort.set(outKey, outList);
      }
      outList.push({ orderIdx, sortCoord: portFanSortCoord(portPair.sourceSide, portPair.tx, portPair.ty) });

      const inKey = `${tClean}::${portPair.targetSide}`;
      let inList = incomingByPort.get(inKey);
      if (!inList) {
        inList = [];
        incomingByPort.set(inKey, inList);
      }
      inList.push({ orderIdx, sortCoord: portFanSortCoord(portPair.targetSide, portPair.sx, portPair.sy) });
    }

    for (const [, list] of outgoingByPort.entries()) {
      if (list.length <= 1) continue;
      list.sort((a, b) => a.sortCoord - b.sortCoord);
      for (let idx = 0; idx < list.length; idx++) {
        const rankOffset = idx - (list.length - 1) * 0.5;
        outFanOffsets[list[idx].orderIdx] = Math.max(-22, Math.min(22, rankOffset * 12));
      }
    }
    for (const [, list] of incomingByPort.entries()) {
      if (list.length <= 1) continue;
      list.sort((a, b) => a.sortCoord - b.sortCoord);
      for (let idx = 0; idx < list.length; idx++) {
        const rankOffset = idx - (list.length - 1) * 0.5;
        inFanOffsets[list[idx].orderIdx] = Math.max(-22, Math.min(22, rankOffset * 12));
      }
    }

    const localObstacles: CardObstacleBox2D[] = [];
    for (let routeOrderIdx = 0; routeOrderIdx < routeOrderCount; routeOrderIdx++) {
      const orderIdx = denseRouteOrderIndices?.[routeOrderIdx] ?? routeOrderIdx;
      const e = renderableEdges[orderIdx];
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      const sIdx = nodeIdxByKey.get(`${sClean}::${e.branch_id}`) ?? nodeIdxByKey.get(sClean);
      const tIdx = nodeIdxByKey.get(`${tClean}::${e.branch_id}`) ?? nodeIdxByKey.get(tClean);
      const portPair = portPairs[orderIdx];
      if (sIdx === undefined || tIdx === undefined || !portPair) continue;
      const s = placedNodes[sIdx];
      const tNode = placedNodes[tIdx];
      const { sx, sy, tx, ty, sourceSide, targetSide } = portPair;

      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const budgetExceeded = nowMs - startMs >= maxRouteSolveMs;
      if (budgetExceeded) {
        localObstacles.length = 0;
      } else {
        const hullMinX = Math.min(sx, tx) - EDGE_ROUTE_WINDOW_PAD_X;
        const hullMaxX = Math.max(sx, tx) + EDGE_ROUTE_WINDOW_PAD_X;
        const hullMinY = Math.min(sy, ty) - EDGE_ROUTE_WINDOW_PAD_Y;
        const hullMaxY = Math.max(sy, ty) + EDGE_ROUTE_WINDOW_PAD_Y;
        grid2d.queryCorridor(
          sx,
          sy,
          tx,
          ty,
          hullMinX,
          hullMinY,
          hullMaxX,
          hullMaxY,
          EDGE_ROUTE_WINDOW_PAD_X + 64,
          EDGE_ROUTE_WINDOW_PAD_Y + 64,
          localObstacles,
        );
      }

      const memo = resolveObstacleAware2DSplineMemoized(
        undefined,
        {
          sourceId: sClean,
          targetId: tClean,
          sx,
          sy,
          tx,
          ty,
          algo,
          sourceSide,
          targetSide,
          obstacles: localObstacles,
          sourceBox: s.box2d,
          targetBox: tNode.box2d,
          outFanOffsetY: outFanOffsets[orderIdx] ?? 0,
          inFanOffsetY: inFanOffsets[orderIdx] ?? 0,
          portBlend: portPair,
        },
        budgetExceeded,
      );
      memo.settled = true;
      memo.geometryDigest = geometryDigest2d;
      memo.workerAlgo = algo;
      memo.workerOffsets = {
        dC1x: memo.ctrl.c1x - sx,
        dC1y: memo.ctrl.c1y - sy,
        dC2x: memo.ctrl.c2x - tx,
        dC2y: memo.ctrl.c2y - ty,
      };
      const ctrlCacheKey2d = `${projectPrefix}2d::${sClean}->${tClean}::${e.branch_id}`;
      solvedRoutes2D.push([ctrlCacheKey2d, memo]);
    }
  } else {
    let geometryDigest3d = 0x811c9dc5;
    const feedGeom3d = (v: number) => {
      geometryDigest3d = Math.imul(geometryDigest3d ^ v, 0x01000193);
    };
    for (let i = 0; i < algo.length; i++) {
      feedGeom3d(algo.charCodeAt(i));
    }
    feedGeom3d(placedNodes.length);
    const obstacles3d: SculptureObstacle3D[] = [];
    for (let i = 0; i < placedNodes.length; i++) {
      const p = placedNodes[i];
      feedGeom3d(Math.round(p.wx * 2));
      feedGeom3d(Math.round(p.wy * 2));
      feedGeom3d(Math.round(p.wz * 2));
      feedGeom3d(Math.round(p.scale3d * 100));
      obstacles3d.push({
        id: p.cleanId,
        wx: p.wx,
        wy: p.wy,
        wz: p.wz,
        scale3d: p.scale3d,
      });
    }
    geometryDigest3d >>>= 0;

    const grid3d = new UniformSpatialGrid<SculptureObstacle3D>(320);
    grid3d.rebuild(obstacles3d, sculptureObstacleBounds3D);

    const localObstacles3d: SculptureObstacle3D[] = [];
    for (let routeOrderIdx = 0; routeOrderIdx < routeOrderCount; routeOrderIdx++) {
      const orderIdx = denseRouteOrderIndices?.[routeOrderIdx] ?? routeOrderIdx;
      const e = renderableEdges[orderIdx];
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      const sIdx = nodeIdxByKey.get(`${sClean}::${e.branch_id}`) ?? nodeIdxByKey.get(sClean);
      const tIdx = nodeIdxByKey.get(`${tClean}::${e.branch_id}`) ?? nodeIdxByKey.get(tClean);
      if (sIdx === undefined || tIdx === undefined) continue;
      const s = placedNodes[sIdx];
      const tNode = placedNodes[tIdx];

      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const budgetExceeded = nowMs - startMs >= maxRouteSolveMs;
      if (budgetExceeded) {
        localObstacles3d.length = 0;
      } else {
        const minWx = Math.min(s.wx, tNode.wx) - EDGE_ROUTE_3D_WINDOW_PAD;
        const maxWx = Math.max(s.wx, tNode.wx) + EDGE_ROUTE_3D_WINDOW_PAD;
        const minWy = Math.min(s.wy, tNode.wy) - EDGE_ROUTE_3D_WINDOW_PAD;
        const maxWy = Math.max(s.wy, tNode.wy) + EDGE_ROUTE_3D_WINDOW_PAD;
        grid3d.queryCorridor(
          s.wx,
          s.wy,
          tNode.wx,
          tNode.wy,
          minWx,
          minWy,
          maxWx,
          maxWy,
          EDGE_ROUTE_3D_WINDOW_PAD + 48,
          EDGE_ROUTE_3D_WINDOW_PAD + 48,
          localObstacles3d,
        );
      }

      const salience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
      const memo3d = resolveElevatedArch3DMemoized(
        undefined,
        {
          sourceId: sClean,
          targetId: tClean,
          sWx: s.wx,
          sWy: s.wy,
          sWz: s.wz,
          sScale3d: s.scale3d,
          tWx: tNode.wx,
          tWy: tNode.wy,
          tWz: tNode.wz,
          tScale3d: tNode.scale3d,
          algo,
          isCrossDoc: s.node.case_id !== tNode.node.case_id,
          backboneWeight: salience.backboneWeight,
          obstacles3d: localObstacles3d,
        },
        budgetExceeded,
      );
      memo3d.settled = true;
      memo3d.geometryDigest = geometryDigest3d;
      memo3d.workerAlgo = algo;
      const ctrlCacheKey3d = `${projectPrefix}3d::${sClean}->${tClean}::${e.branch_id}`;
      solvedRoutes3D.push([ctrlCacheKey3d, memo3d]);
    }
  }

  return { solvedRoutes2D, solvedRoutes3D };
}

/**
 * Runs a full `T3.2` spatial layout solve + `T3.3` edge routing pre-solve for a `WorkerLayoutAndRouteJobPayload`.
 */
export function executeWorkerLayoutAndRouteJob(
  payload: WorkerLayoutAndRouteJobPayload,
): WorkerLayoutAndRouteJobResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const files = payload.vaultFiles.filter((f) => f.kind !== "source");
  const layoutSolved = solveCanonicalSpatialLayoutCore({
    mode: payload.mode,
    algo: payload.algo,
    files,
    rawSceneNodes: payload.sceneNodes,
    rawSceneEdges: payload.sceneEdges,
    paddingPreset: payload.paddingPreset,
    activeBranchId: payload.activeBranchId,
    includeAllWhatIfBranches: payload.includeAllWhatIfBranches,
    orderedBranchIds: payload.orderedBranchIds,
  });
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();

  const territoryOffsetMap = new Map(payload.territoryOffsets);
  const customNodePosMap = new Map(payload.customNodePositions);
  const territories = new Map<string, TerritoryLayoutInfo>();
  for (const item of layoutSolved.placedTerritories) {
    const customKey = `${payload.projectId}::${payload.algo}::${payload.mode}::${item.vf.id}`;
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

  const routesSolved = batchPreSolveEdgeRoutes({
    projectId: payload.projectId,
    mode: payload.mode,
    algo: payload.algo,
    paddingPreset: payload.paddingPreset,
    activeBranchId: payload.activeBranchId,
    includeAllWhatIfBranches: payload.includeAllWhatIfBranches,
    territories,
    nodeOffsets: layoutSolved.nodeOffsets,
    sceneNodes: payload.sceneNodes,
    sceneEdges: payload.sceneEdges,
    customNodePositions: customNodePosMap,
    maxRouteSolveMs: payload.maxRouteSolveMs,
  });
  const t2 = typeof performance !== "undefined" ? performance.now() : Date.now();

  return {
    cacheKey: payload.cacheKey,
    projectId: payload.projectId,
    mode: payload.mode,
    algo: payload.algo,
    placedTerritories: layoutSolved.placedTerritories,
    nodeOffsets: Array.from(layoutSolved.nodeOffsets.entries()),
    territoryBounds: Array.from(layoutSolved.territoryBounds.entries()),
    solvedRoutes2D: routesSolved.solvedRoutes2D,
    solvedRoutes3D: routesSolved.solvedRoutes3D,
    layoutMs: Number((t1 - t0).toFixed(2)),
    routeMs: Number((t2 - t1).toFixed(2)),
  };
}

/**
 * Handles one `CanvasComputeWorkerRequest` message and returns its `CanvasComputeWorkerResponse`.
 */
export async function handleCanvasComputeWorkerRequest(
  req: CanvasComputeWorkerRequest,
): Promise<CanvasComputeWorkerResponse> {
  try {
    if (req.type === "probe_offscreen") {
      const payload = await runWorkerSideOffscreenProbe(req.canvas ?? null);
      return {
        type: "probe_offscreen_result",
        requestId: req.requestId,
        payload,
      };
    }
    const payload = executeWorkerLayoutAndRouteJob(req.payload);
    return {
      type: "solve_layout_and_routes_result",
      requestId: req.requestId,
      payload,
    };
  } catch (err) {
    return {
      type: "worker_error",
      requestId: req.requestId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
