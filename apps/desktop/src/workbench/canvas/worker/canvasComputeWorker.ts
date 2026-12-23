export type {
  OffscreenCanvasMainThreadSupport,
  OffscreenCanvasSpikeReport,
  OffscreenCanvasWorkerProbePayload,
} from "./offscreenSpike.ts";
import { branchGeneration, matchesScope, projectScope } from "../../core/projectScope.ts";
import { isVolumetric3DSceneActive, resolveActiveEffectiveLayoutAlgo, wb } from "../../core/state.ts";
import {
  type EdgeCurveLayout,
  isBuiltinLayoutAlgo,
  isVolumetric3DLayoutAlgo,
  type LayoutAlgorithmId,
  type NodeSpatialLayout,
  resolveEffectiveLayoutSolverAlgo,
  type TerritoryPaddingMode,
  type VaultFileEntry,
} from "../../core/types.ts";
import { getOrderedWhatIfBranchIds } from "../../dock/whatIfModel.ts";
import type { CanonicalSpatialLayoutCacheEntry } from "../../layout/layoutTypes.ts";
import { computeCanonicalSpatialLayoutCacheKey } from "../../layout/projectLayout.ts";
import { wakeCanvasFrameLoop } from "../idleThrottle.ts";
import {
  type CanvasComputeWorkerRequest,
  type CanvasComputeWorkerResponse,
  handleCanvasComputeWorkerRequest,
  type WorkerLayoutAndRouteJobPayload,
  type WorkerLayoutAndRouteJobResult,
} from "./canvasComputeCore.ts";
import {
  type OffscreenCanvasSpikeReport,
  type OffscreenCanvasWorkerProbePayload,
  probeMainThreadOffscreenSupport,
  runWorkerSideOffscreenProbe,
} from "./offscreenSpike.ts";

/** Default node-count threshold above which cold built-in layout switches offload to the Worker (`T3.2`). */
export const WORKER_LAYOUT_NODE_THRESHOLD = 800;

let workerLayoutNodeThresholdOverride: number | null = null;
let workerOffloadEnabled = true;

export function getWorkerLayoutNodeThreshold(): number {
  return workerLayoutNodeThresholdOverride ?? WORKER_LAYOUT_NODE_THRESHOLD;
}

export function setWorkerLayoutNodeThresholdForTest(threshold: number | null): void {
  workerLayoutNodeThresholdOverride = threshold;
}

export function setWorkerOffloadEnabledForTest(enabled: boolean): void {
  workerOffloadEnabled = enabled;
}

export function shouldOffloadLayoutSolveToWorker(
  algo: LayoutAlgorithmId,
  nodeCount: number,
): boolean {
  if (!workerOffloadEnabled) return false;
  // T3.2: Plugin layouts (`canvas.layout`) must stay on the main thread.
  if (!isBuiltinLayoutAlgo(algo)) return false;
  if (wb.pluginHost?.slots.map("canvas.layout").has(algo)) return false;
  return nodeCount >= getWorkerLayoutNodeThreshold();
}

export interface WorkerComputeStats {
  jobsDispatched: number;
  jobsCompleted: number;
  usedDedicatedWorker: boolean;
  lastLayoutMs: number;
  lastRouteMs: number;
  lastSolvedRoutes2DCount: number;
  lastSolvedRoutes3DCount: number;
  lastCacheKey: string | null;
}

const stats: WorkerComputeStats = {
  jobsDispatched: 0,
  jobsCompleted: 0,
  usedDedicatedWorker: false,
  lastLayoutMs: 0,
  lastRouteMs: 0,
  lastSolvedRoutes2DCount: 0,
  lastSolvedRoutes3DCount: 0,
  lastCacheKey: null,
};

export function getWorkerComputeStats(): WorkerComputeStats {
  return { ...stats };
}

export function resetWorkerComputeStatsForTest(): void {
  stats.jobsDispatched = 0;
  stats.jobsCompleted = 0;
  stats.usedDedicatedWorker = false;
  stats.lastLayoutMs = 0;
  stats.lastRouteMs = 0;
  stats.lastSolvedRoutes2DCount = 0;
  stats.lastSolvedRoutes3DCount = 0;
  stats.lastCacheKey = null;
  invalidatePendingWorkerLayout();
}

let nextRequestId = 1;
let sharedWorkerInstance: Worker | null = null;
let sharedWorkerFailed = false;
const pendingRequests = new Map<
  number,
  {
    resolve: (res: CanvasComputeWorkerResponse) => void;
    reject: (err: Error) => void;
  }
>();

interface PendingLayout {
  requestId: number;
  payload: WorkerLayoutAndRouteJobPayload;
  isCurrent: () => boolean;
  promise: Promise<WorkerLayoutAndRouteJobResult | null>;
  onSettled?: (result: WorkerLayoutAndRouteJobResult) => void;
}

let pendingLayout: PendingLayout | null = null;

/** A cache key names a preset. Two requests for that preset need not own the same scene. */
function captureLayoutOwner(): () => boolean {
  const scope = projectScope(wb.SNAP);
  const generation = branchGeneration(wb.SNAP, scope.branch_id);
  // Slim viewport acknowledgements can advance revisions.scene without
  // replacing any layout inputs. Match the graph and catalog themselves.
  const files = wb.SNAP?.vault_files;
  const nodes = wb.SNAP?.scene?.nodes;
  const edges = wb.SNAP?.scene?.edges;
  const mode = wb.activeViewMode;
  const solver = resolveActiveEffectiveLayoutAlgo();
  const padding = wb.activeTerritoryPadding;
  const overlay = wb.showAllWhatIfBranches;
  return () =>
    matchesScope(scope, wb.SNAP) && branchGeneration(wb.SNAP, scope.branch_id) === generation &&
    wb.SNAP?.vault_files === files && wb.SNAP?.scene?.nodes === nodes && wb.SNAP?.scene?.edges === edges &&
    wb.activeViewMode === mode && resolveActiveEffectiveLayoutAlgo() === solver &&
    wb.activeTerritoryPadding === padding && wb.showAllWhatIfBranches === overlay;
}

/** Supersede both in-flight solves and queued fallbacks. Never cancel an unrelated capability probe. */
export function invalidatePendingWorkerLayout(): void {
  const requestId = pendingLayout?.requestId;
  pendingLayout = null;
  wb.pendingWorkerLayoutKey = null;
  if (requestId === undefined) return;
  const request = pendingRequests.get(requestId);
  if (!request) return;
  pendingRequests.delete(requestId);
  request.resolve({ type: "worker_error", requestId, error: "superseded" });
  if (sharedWorkerInstance && pendingRequests.size === 0) {
    sharedWorkerInstance.terminate();
    sharedWorkerInstance = null;
  }
}

function ensureDedicatedWorker(): Worker | null {
  if (sharedWorkerFailed || typeof Worker === "undefined" || typeof window === "undefined") {
    return null;
  }
  if (sharedWorkerInstance) {
    return sharedWorkerInstance;
  }
  try {
    const workerUrl = new URL("./canvas-compute-worker.js", window.location.href).toString();
    const worker = new Worker(workerUrl);
    worker.onmessage = (event: MessageEvent<CanvasComputeWorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.requestId !== "number") return;
      const entry = pendingRequests.get(msg.requestId);
      if (entry) {
        pendingRequests.delete(msg.requestId);
        entry.resolve(msg);
      }
    };
    worker.onerror = worker.onmessageerror = () => {
      if (sharedWorkerInstance !== worker) return;
      worker.terminate();
      sharedWorkerFailed = true;
      sharedWorkerInstance = null;
      for (const [id, entry] of pendingRequests.entries()) {
        pendingRequests.delete(id);
        entry.reject(new Error("canvas-compute-worker failed to load or threw an unhandled error"));
      }
    };
    sharedWorkerInstance = worker;
    return worker;
  } catch {
    sharedWorkerFailed = true;
    sharedWorkerInstance = null;
    return null;
  }
}

async function dispatchWorkerRequest(
  req: CanvasComputeWorkerRequest,
  transfer: Transferable[] = [],
): Promise<{ response: CanvasComputeWorkerResponse; usedDedicatedWorker: boolean }> {
  const worker = ensureDedicatedWorker();
  if (worker) {
    try {
      const response = await new Promise<CanvasComputeWorkerResponse>((resolve, reject) => {
        pendingRequests.set(req.requestId, { resolve, reject });
        worker.postMessage(req, transfer);
      });
      return { response, usedDedicatedWorker: true };
    } catch {
      // A synchronous postMessage failure never reaches either Worker event handler.
      pendingRequests.delete(req.requestId);
    }
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (req.type === "solve_layout_and_routes" &&
      (pendingLayout?.requestId !== req.requestId || !pendingLayout.isCurrent())) {
    return { response: { type: "worker_error", requestId: req.requestId, error: "superseded" }, usedDedicatedWorker: false };
  }
  const response = await handleCanvasComputeWorkerRequest(req);
  return { response, usedDedicatedWorker: false };
}

/**
 * Runs the `T3.1` OffscreenCanvas + Worker WebGL2 + Worker `requestAnimationFrame` +
 * `transferControlToOffscreen` capability spike and returns a structured report.
 */
export async function probeOffscreenCanvasWorkerSupport(): Promise<OffscreenCanvasSpikeReport> {
  const mainThread = probeMainThreadOffscreenSupport();
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  let transferred: OffscreenCanvas | null = null;
  const transferList: Transferable[] = [];

  if (
    mainThread.hasTransferControlToOffscreen &&
    typeof document !== "undefined" &&
    typeof document.createElement === "function"
  ) {
    try {
      const tempCanvas = document.createElement("canvas");
      tempCanvas.width = 4;
      tempCanvas.height = 4;
      if (typeof tempCanvas.transferControlToOffscreen === "function") {
        transferred = tempCanvas.transferControlToOffscreen();
        transferList.push(transferred);
      }
    } catch {
      transferred = null;
    }
  }

  let workerPayload: OffscreenCanvasWorkerProbePayload | null = null;
  try {
    const requestId = nextRequestId++;
    const { response } = await dispatchWorkerRequest(
      {
        type: "probe_offscreen",
        requestId,
        canvas: transferred,
      },
      transferList,
    );
    if (response.type === "probe_offscreen_result") {
      workerPayload = response.payload;
    }
  } catch {
    workerPayload = await runWorkerSideOffscreenProbe(null);
  }
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const roundTripMs = Number((t1 - t0).toFixed(2));

  const canMoveRenderLoopToWorker = Boolean(
    mainThread.hasWorker &&
      mainThread.hasTransferControlToOffscreen &&
      workerPayload?.hasWorkerWebGL2 &&
      workerPayload?.hasTransferredCanvasWebGL2 &&
      workerPayload?.hasWorkerRequestAnimationFrame &&
      workerPayload?.workerRafFired,
  );

  const summary = [
    `main(OffscreenCanvas=${mainThread.hasOffscreenCanvas}, transferControl=${mainThread.hasTransferControlToOffscreen}, webgl2=${mainThread.hasMainThreadOffscreenWebGL2})`,
    workerPayload
      ? `worker(webgl2=${workerPayload.hasWorkerWebGL2}, transferredWebgl2=${workerPayload.hasTransferredCanvasWebGL2}, rAF=${workerPayload.hasWorkerRequestAnimationFrame}/${workerPayload.workerRafFired}, maxTex=${workerPayload.workerMaxTextureSize})`
      : "worker(unavailable)",
    `canMoveRenderLoop=${canMoveRenderLoopToWorker}`,
  ].join("; ");

  return {
    mainThread,
    worker: workerPayload,
    roundTripMs,
    canMoveRenderLoopToWorker,
    summary,
  };
}

/**
 * Schedules a cold built-in spatial layout solve (`T3.2`) + full 2D/3D edge route pre-solve (`T3.3`)
 * in the background Worker while keeping the previous settled layout on screen until completion.
 */
export function scheduleWorkerLayoutAndRoutingSolve(options?: {
  mode?: "2d" | "3d";
  algo?: LayoutAlgorithmId;
  vaultFiles?: VaultFileEntry[];
  sceneNodes?: NodeSpatialLayout[];
  sceneEdges?: EdgeCurveLayout[];
  paddingPreset?: TerritoryPaddingMode;
  activeBranchId?: string;
  includeAllWhatIfBranches?: boolean;
  projectId?: string;
  maxRouteSolveMs?: number;
  onSettled?: (result: WorkerLayoutAndRouteJobResult) => void;
}): {
  scheduled: boolean;
  cacheKey: string;
  promise: Promise<WorkerLayoutAndRouteJobResult | null>;
} {
  const mode = options?.mode ?? wb.activeViewMode;
  const requestedAlgo = options?.algo ?? wb.activeLayoutAlgo;
  const algo = isVolumetric3DLayoutAlgo(requestedAlgo)
    ? requestedAlgo
    : resolveEffectiveLayoutSolverAlgo(requestedAlgo, mode === "3d" && isVolumetric3DSceneActive());
  const vaultFiles = options?.vaultFiles ?? wb.SNAP?.vault_files ?? [];
  const rawSceneNodes = options?.sceneNodes ?? wb.SNAP?.scene?.nodes ?? [];
  const rawSceneEdges = options?.sceneEdges ?? wb.SNAP?.scene?.edges ?? [];
  const paddingPreset = options?.paddingPreset ?? wb.activeTerritoryPadding;
  const activeBranchId = options?.activeBranchId ?? wb.SNAP?.active_branch_id ?? "main";
  const includeAllWhatIfBranches = options?.includeAllWhatIfBranches ?? wb.showAllWhatIfBranches;
  const projectId = options?.projectId ?? wb.SNAP?.active_project_id ?? "default";

  const cacheKey = computeCanonicalSpatialLayoutCacheKey({
    projectId,
    mode,
    algo,
    paddingPreset,
    activeBranchId,
    includeAllWhatIfBranches,
  });

  const active = pendingLayout;
  if (active && active.payload.cacheKey === cacheKey && active.isCurrent() &&
      active.payload.sceneNodes === rawSceneNodes && active.payload.sceneEdges === rawSceneEdges &&
      active.payload.vaultFiles === vaultFiles && active.payload.maxRouteSolveMs === options?.maxRouteSolveMs) {
    // One solve per scene. Only the newest toolbar action owns the deferred camera request.
    if (options?.onSettled) active.onSettled = options.onSettled;
    return { scheduled: true, cacheKey, promise: active.promise };
  }

  const files = vaultFiles.filter((f) => f.kind !== "source");
  const existing = wb.canonicalSpatialLayoutCache.get(cacheKey);
  if (
    existing &&
    existing.vaultFilesRef === vaultFiles &&
    existing.sceneNodesRef === rawSceneNodes &&
    existing.sceneEdgesRef === rawSceneEdges &&
    existing.fileCount === files.length &&
    existing.nodeCount === rawSceneNodes.length &&
    existing.edgeCount === rawSceneEdges.length
  ) {
    invalidatePendingWorkerLayout();
    wb.lastSettledSpatialLayoutByMode.set(`${projectId}::${mode}`, existing);
    return {
      scheduled: false,
      cacheKey,
      promise: Promise.resolve(null),
    };
  }

  if (!shouldOffloadLayoutSolveToWorker(algo, rawSceneNodes.length) || files.length === 0) {
    invalidatePendingWorkerLayout();
    return {
      scheduled: false,
      cacheKey,
      promise: Promise.resolve(null),
    };
  }

  invalidatePendingWorkerLayout();
  const isCurrent = captureLayoutOwner();
  wb.pendingWorkerLayoutKey = cacheKey;
  stats.jobsDispatched += 1;
  const requestId = nextRequestId++;

  const payload: WorkerLayoutAndRouteJobPayload = {
    cacheKey,
    projectId,
    mode,
    algo,
    paddingPreset,
    activeBranchId,
    includeAllWhatIfBranches,
    orderedBranchIds: getOrderedWhatIfBranchIds(),
    vaultFiles,
    sceneNodes: rawSceneNodes,
    sceneEdges: rawSceneEdges,
    territoryOffsets: Array.from(wb.customTerritoryOffsetMap.entries()),
    customNodePositions: Array.from(wb.customNodePosMap.entries()),
    maxRouteSolveMs: options?.maxRouteSolveMs,
  };

  const promise = dispatchWorkerRequest({
    type: "solve_layout_and_routes",
    requestId,
    payload,
  }).then(({ response, usedDedicatedWorker }) => {
    const owner = pendingLayout;
    if (owner?.requestId !== requestId) return null;
    pendingLayout = null;
    wb.pendingWorkerLayoutKey = null;
    if (response.type !== "solve_layout_and_routes_result" ||
        response.payload.cacheKey !== cacheKey || !owner.isCurrent()) {
      // Release the previous-layout hold and let the foreground solve if necessary.
      wakeCanvasFrameLoop();
      return null;
    }

    const res = response.payload;
    const entry: CanonicalSpatialLayoutCacheEntry = {
      workerLayoutId: requestId,
      vaultFilesRef: vaultFiles,
      sceneNodesRef: rawSceneNodes,
      sceneEdgesRef: rawSceneEdges,
      nodeCount: rawSceneNodes.length,
      edgeCount: rawSceneEdges.length,
      fileCount: files.length,
      placedTerritories: res.placedTerritories,
      nodeOffsets: new Map(res.nodeOffsets),
      territoryBounds: new Map(res.territoryBounds),
    };

    wb.canonicalSpatialLayoutCache.set(cacheKey, entry);
    wb.lastSettledSpatialLayoutByMode.set(`${projectId}::${mode}`, entry);

    // A route key survives layout and topology changes. Tag the solve with
    // its canonical layout without retaining that layout's graph per edge.
    for (const [k, memo2d] of res.solvedRoutes2D) {
      if (memo2d.workerAlgo) memo2d.workerLayoutId = requestId;
      wb.edgeSplineSolveCache2D.set(k, memo2d);
    }
    for (const [k, memo3d] of res.solvedRoutes3D) {
      if (memo3d.workerAlgo) memo3d.workerLayoutId = requestId;
      wb.edgeSplineSolveCache3D.set(k, memo3d);
    }

    wb.layoutSolveGeneration += 1;
    wakeCanvasFrameLoop();

    stats.jobsCompleted += 1;
    stats.usedDedicatedWorker = usedDedicatedWorker;
    stats.lastLayoutMs = res.layoutMs;
    stats.lastRouteMs = res.routeMs;
    stats.lastSolvedRoutes2DCount = res.solvedRoutes2D.length;
    stats.lastSolvedRoutes3DCount = res.solvedRoutes3D.length;
    stats.lastCacheKey = cacheKey;

    owner.onSettled?.(res);
    return res;
  });

  pendingLayout = { requestId, payload, isCurrent, promise, onSettled: options?.onSettled };
  return {
    scheduled: true,
    cacheKey,
    promise,
  };
}

/**
 * Awaits the currently in-flight Worker layout/routing solve (if any).
 */
export async function waitForPendingWorkerLayoutSolve(): Promise<WorkerLayoutAndRouteJobResult | null> {
  return pendingLayout?.promise ?? null;
}
