// Settled viewport metrics and deterministic scene world bounds for camera framing.
import { nodeTerritoryKey } from "../layout/territoryIdentity.ts";
import { clampCanvasZoom, KeystaveCameraRig3D, ZOOM_EPSILON, ZOOM_MIN } from "../../cameraRig3d.ts";
import { filterAndOverlayCounterfactualScene, shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import { resolveCurrentActiveCanvasDoc } from "../core/canvasScope.ts";
import { evaluateResolvedCanvasDocScopeItem } from "../core/hudModels.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import { isBuiltinLayoutAlgo, type NodeSpatialLayout } from "../core/types.ts";
import { canvasDrawerVisibleWidth, leftSidebarVisibleWidth } from "../drawer/drawerMetrics.ts";
import {
  CARD_HEIGHT_2D, CARD_WIDTH_2D, CARD_HUB_OVERHANG_X_2D, CARD_HUB_OVERHANG_Y_2D,
  getTerritoryPaddingConfig,
} from "../layout/layoutGeometry.ts";
import type { TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import { computeProjectSpatialLayout, computeTargetNodeOffsetInTerritory } from "../layout/projectLayout.ts";
import { isNodeKnownAsOf } from "./asOfTime.ts";
import type { WorldBoundsBox } from "./canvasTypes.ts";
import { getCustomNodePosKey } from "./customPositions.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { collectCustom3DNodePositions, measureLayoutSceneReach3D } from "./sandboxProjection.ts";

export type { WorldBoundsBox } from "./canvasTypes.ts";

export interface SettledCanvasViewportMetrics {
  width: number;
  height: number;
  unobstructedHeight: number;
  centerX: number;
  centerY: number;
  bottomDockInset: number;
}

export interface CachedCanvasRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const cachedCanvasRect: CachedCanvasRect = {
  left: 0,
  top: 0,
  right: 1280,
  bottom: 800,
  width: 1280,
  height: 800,
};
const cachedTransitionRect: CachedCanvasRect = {
  left: 0,
  top: 0,
  right: 1280,
  bottom: 800,
  width: 1280,
  height: 800,
};
let cachedStageWidth = 0;
let observedCanvasEl: HTMLCanvasElement | null = null;
let observedBoundsHostEl: Element | null = null;
let canvasResizeObserver: ResizeObserver | null = null;
let windowResizeListenerBound = false;
let boundDrawerTransitionPane: HTMLElement | null = null;

/**
 * Resolves the flex layout container (`.graph-canvas-wrap`) that owns the canvas viewport size.
 * Measuring the `<canvas>` itself is unsafe once PIT-44 locks `canvas.style.width/height` to
 * `buffer / dpr` inline pixels, because the inline px dimensions would freeze `getBoundingClientRect`
 * and `ResizeObserver` when the window grows or shrinks.
 */
function resolveCanvasBoundsHost(canvas: HTMLCanvasElement | null): Element | null {
  if (!canvas) return null;
  const parent = canvas.parentElement;
  if (
    parent &&
    typeof parent.getBoundingClientRect === "function" &&
    parent.tagName?.toUpperCase() !== "BODY" &&
    parent.tagName?.toUpperCase() !== "HTML"
  ) {
    if (parent.classList?.contains("graph-canvas-wrap")) {
      return parent;
    }
    const pr = parent.getBoundingClientRect();
    if (pr.width > 0 || pr.height > 0) {
      return parent;
    }
  }
  return canvas;
}

function readCanvasBoundsRect(canvas: HTMLCanvasElement | null): DOMRect | null {
  if (!canvas) return null;
  const host = resolveCanvasBoundsHost(canvas);
  if (!host || typeof host.getBoundingClientRect !== "function") return null;
  const r = host.getBoundingClientRect();
  if (
    host !== canvas &&
    r.width <= 0 &&
    r.height <= 0 &&
    !canvas.style?.width &&
    typeof canvas.getBoundingClientRect === "function"
  ) {
    const cr = canvas.getBoundingClientRect();
    if (cr.width > 0 || cr.height > 0) {
      return cr;
    }
  }
  return r;
}

function refreshCachedCanvasRect(canvas: HTMLCanvasElement | null = observedCanvasEl): void {
  wb.canvasRectNeedsSync = false;
  const r = readCanvasBoundsRect(canvas);
  if (!r) return;
  const changed =
    cachedCanvasRect.left !== r.left ||
    cachedCanvasRect.top !== r.top ||
    cachedCanvasRect.right !== r.right ||
    cachedCanvasRect.bottom !== r.bottom ||
    cachedCanvasRect.width !== r.width ||
    cachedCanvasRect.height !== r.height;
  cachedCanvasRect.left = r.left;
  cachedCanvasRect.top = r.top;
  cachedCanvasRect.right = r.right;
  cachedCanvasRect.bottom = r.bottom;
  cachedCanvasRect.width = r.width;
  cachedCanvasRect.height = r.height;
  const stageEl =
    typeof document !== "undefined" ? document.getElementById("unified-main-stage") : null;
  if (stageEl && typeof stageEl.getBoundingClientRect === "function") {
    const sr = stageEl.getBoundingClientRect();
    if (sr.width > 0) {
      cachedStageWidth = sr.width;
    }
  }
  if (changed) {
    wakeCanvasFrameLoop();
  }
}

/**
 * Synchronously refreshes the cached `<canvas>` and `#unified-main-stage` bounding rect metrics.
 * Called after interactive grip drags or drawer transition completion so the next `requestAnimationFrame`
 * never sees a 1-frame-stale `ResizeObserver` width.
 */
export function refreshCachedCanvasRectNow(): void {
  refreshCachedCanvasRect(observedCanvasEl);
  wakeCanvasFrameLoop();
}

/**
 * Marks the start of a right-drawer open/close CSS `width` transition (`0.24s`).
 * While the transition is in flight, `getCachedCanvasBoundingRect` holds the canvas backing width
 * at the full stage width (`Math.max(cachedCanvasRect.width, cachedStageWidth)`) so `#bitemporal-graph-canvas`
 * and `#ks-canvas-overlay` do not reallocate their WebGL2/2D framebuffers on every frame or suffer
 * 1-frame `ResizeObserver` vs CSS `width: 100%` horizontal stretching jitter.
 */
export function notifyCanvasDrawerTransitionStart(durationMs = 260): void {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  wb.drawerTransitionHoldUntilMs = Math.max(wb.drawerTransitionHoldUntilMs, now + durationMs);
  if (cachedStageWidth <= 0 && observedCanvasEl) {
    refreshCachedCanvasRect(observedCanvasEl);
  }
  wakeCanvasFrameLoop(now);
}

function bindEditorPaneTransitionEndListener(): void {
  if (typeof document === "undefined") return;
  const pane = document.getElementById("ks-editor-pane");
  if (!pane || boundDrawerTransitionPane === pane) return;
  boundDrawerTransitionPane = pane;
  pane.addEventListener("transitionend", (ev) => {
    if (ev.target && ev.target !== pane) return;
    const prop = (ev as TransitionEvent).propertyName;
    if (!prop || prop === "width" || prop === "flex-basis") {
      wb.drawerTransitionHoldUntilMs = 0;
      refreshCachedCanvasRect(observedCanvasEl);
      wakeCanvasFrameLoop();
    }
  });
}

/**
 * Attaches a `ResizeObserver` (and window resize listener) to cache `<canvas>` bounding metrics
 * so the requestAnimationFrame loop and pointer handlers never trigger synchronous layout reflows.
 */
export function observeCanvasBoundingRect(canvas: HTMLCanvasElement): void {
  bindEditorPaneTransitionEndListener();
  const boundsHost = resolveCanvasBoundsHost(canvas);
  if (
    observedCanvasEl === canvas &&
    observedBoundsHostEl === boundsHost &&
    canvasResizeObserver !== null
  ) {
    refreshCachedCanvasRect(canvas);
    return;
  }
  observedCanvasEl = canvas;
  observedBoundsHostEl = boundsHost;
  refreshCachedCanvasRect(canvas);
  if (typeof ResizeObserver !== "undefined") {
    canvasResizeObserver?.disconnect();
    canvasResizeObserver = new ResizeObserver(() => {
      refreshCachedCanvasRect(observedCanvasEl);
    });
    if (boundsHost) {
      canvasResizeObserver.observe(boundsHost);
    }
    if (boundsHost !== canvas) {
      canvasResizeObserver.observe(canvas);
    }
    const stageEl =
      typeof document !== "undefined" ? document.getElementById("unified-main-stage") : null;
    if (stageEl && stageEl !== boundsHost) {
      canvasResizeObserver.observe(stageEl);
    }
  }
  if (!windowResizeListenerBound && typeof window !== "undefined") {
    windowResizeListenerBound = true;
    window.addEventListener(
      "resize",
      () => {
        wb.drawerTransitionHoldUntilMs = 0;
        refreshCachedCanvasRect(observedCanvasEl);
        wakeCanvasFrameLoop();
      },
      { passive: true },
    );
  }
}

/** Returns the ResizeObserver-cached bounding rect for `canvas`, refreshing on first access if needed. */
export function getCachedCanvasBoundingRect(
  canvas?: HTMLCanvasElement | null,
): CachedCanvasRect {
  if (
    wb.canvasRectNeedsSync ||
    (canvas && (observedCanvasEl !== canvas || cachedCanvasRect.width <= 0))
  ) {
    refreshCachedCanvasRect(canvas ?? observedCanvasEl);
  }
  if (wb.drawerTransitionHoldUntilMs > 0) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (cachedStageWidth <= 0 && (canvas || observedCanvasEl)) {
      refreshCachedCanvasRect(canvas ?? observedCanvasEl);
    }
    const targetStageW = Math.max(cachedCanvasRect.width, cachedStageWidth);
    if (now < wb.drawerTransitionHoldUntilMs && targetStageW > cachedCanvasRect.width) {
      cachedTransitionRect.left = cachedCanvasRect.left;
      cachedTransitionRect.top = cachedCanvasRect.top;
      cachedTransitionRect.width = targetStageW;
      cachedTransitionRect.height = cachedCanvasRect.height;
      cachedTransitionRect.right = cachedCanvasRect.left + targetStageW;
      cachedTransitionRect.bottom = cachedCanvasRect.bottom;
      return cachedTransitionRect;
    }
    if (now >= wb.drawerTransitionHoldUntilMs) {
      wb.drawerTransitionHoldUntilMs = 0;
      refreshCachedCanvasRect(canvas ?? observedCanvasEl);
    }
  }
  return cachedCanvasRect;
}


const BOTTOM_DOCK_OPEN_INSET_PX = 68;

// `.ks-graph-pane` and `.ks-editor-pane` are flex siblings inside `#unified-main-stage`, so `<canvas>`
// already excludes the right drawer width (`rectWidth`). However, `#ks-sidebar` (`position: absolute;
// left: 44px;`) floats over the left edge of `<canvas>` when pinned (transient collapsed hover-peek is
// ignored), shifting the unobstructed horizontal center right by `leftInset * 0.5`.
export function getVisibleCanvasCenterX(rectWidth: number, leftSidebarInset?: number): number {
  const leftInset = Math.max(
    0,
    Math.min(
      Math.max(0, rectWidth - 120),
      leftSidebarInset ?? leftSidebarVisibleWidth(rectWidth),
    ),
  );
  return leftInset + (rectWidth - leftInset) * 0.5;
}

/**
 * Resolves the settled `<canvas>` viewport dimensions and unobstructed visual center:
 * - Immune to mid-transition `.ks-editor-pane` CSS `width` animations (`0px ⇄ --drawer-w`)
 *   by deriving settled canvas width from `#unified-main-stage` width minus target drawer width.
 * - Accounts for the floating left sidebar (`#ks-sidebar`, `--sidebar-width`) only when pinned
 *   so `centerX` sits at the midpoint of the unobstructed `[leftInset .. settledW]` span.
 * - Subtracts the `68px` slide-up Bottom Dock Layer 2 (`#aeon-scrubber-dock[data-dock-open="true"]`)
 *   so focused nodes, territories, and Parallel Deduction (`what-if`) swimlanes are never occluded.
 */
export function resolveSettledCanvasViewportMetrics(
  overrideViewportW?: number,
  overrideViewportH?: number,
  bottomDockOpenOverride?: boolean,
  overrideStageWidth?: number,
  leftSidebarOpenOverride?: boolean,
): SettledCanvasViewportMetrics {
  const isDockOpen = bottomDockOpenOverride ?? wb.bottomDockOpenState.isOpen;
  if (
    typeof overrideViewportW === "number" &&
    overrideViewportW > 0 &&
    typeof overrideViewportH === "number" &&
    overrideViewportH > 0
  ) {
    const leftInset =
      typeof leftSidebarOpenOverride === "boolean"
        ? leftSidebarVisibleWidth(overrideViewportW, leftSidebarOpenOverride)
        : 0;
    const dockInset = isDockOpen && overrideViewportH > 180 ? BOTTOM_DOCK_OPEN_INSET_PX : 0;
    const unobstructedHeight = Math.max(80, overrideViewportH - dockInset);
    return {
      width: overrideViewportW,
      height: overrideViewportH,
      unobstructedHeight,
      centerX: leftInset + (overrideViewportW - leftInset) * 0.5,
      centerY: unobstructedHeight * 0.5,
      bottomDockInset: dockInset,
    };
  }

  if (
    typeof overrideStageWidth === "number" &&
    overrideStageWidth > 0 &&
    typeof overrideViewportH === "number" &&
    overrideViewportH > 0
  ) {
    // The drawer cap depends on the pinned sidebar, so the predicted sidebar state predicts the drawer too.
    const drawerW = canvasDrawerVisibleWidth(wb.canvasDrawerState, overrideStageWidth, leftSidebarOpenOverride);
    const settledW = Math.max(160, overrideStageWidth - drawerW);
    const leftInset = leftSidebarVisibleWidth(settledW, leftSidebarOpenOverride);
    const dockInset = isDockOpen && overrideViewportH > 180 ? BOTTOM_DOCK_OPEN_INSET_PX : 0;
    const unobstructedHeight = Math.max(80, overrideViewportH - dockInset);
    return {
      width: settledW,
      height: overrideViewportH,
      unobstructedHeight,
      centerX: leftInset + (settledW - leftInset) * 0.5,
      centerY: unobstructedHeight * 0.5,
      bottomDockInset: dockInset,
    };
  }

  const stageEl =
    typeof document !== "undefined" ? document.getElementById("unified-main-stage") : null;
  const canvasEl =
    typeof document !== "undefined"
      ? (document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null)
      : null;
  const stageRect = stageEl?.getBoundingClientRect();
  const canvasRect = readCanvasBoundsRect(canvasEl) ?? undefined;

  let settledW = overrideViewportW ?? 0;
  const usedExplicitViewportW = settledW > 0;
  if (settledW <= 0) {
    if (stageRect && stageRect.width > 0) {
      const drawerW = canvasDrawerVisibleWidth(wb.canvasDrawerState, stageRect.width);
      settledW = Math.max(160, stageRect.width - drawerW);
    } else if (canvasRect && canvasRect.width > 0) {
      settledW = canvasRect.width;
    }
  }

  let settledH = overrideViewportH ?? 0;
  if (settledH <= 0) {
    if (canvasRect && canvasRect.height > 40) {
      settledH = canvasRect.height;
    } else if (stageRect && stageRect.height > 80) {
      // Fallback when exiting `preview` stage mode before `<canvas>` flex layout paints (`38px` tab bar + `34px` dock bar)
      settledH = Math.max(120, stageRect.height - 72);
    }
  }

  if (settledW <= 0 || settledH <= 0) {
    return {
      width: 0,
      height: 0,
      unobstructedHeight: 0,
      centerX: 0,
      centerY: 0,
      bottomDockInset: 0,
    };
  }

  const leftInset = usedExplicitViewportW
    ? typeof leftSidebarOpenOverride === "boolean"
      ? leftSidebarVisibleWidth(settledW, leftSidebarOpenOverride)
      : 0
    : leftSidebarVisibleWidth(settledW, leftSidebarOpenOverride);
  const dockInset = isDockOpen && settledH > 180 ? BOTTOM_DOCK_OPEN_INSET_PX : 0;
  const unobstructedHeight = Math.max(80, settledH - dockInset);
  return {
    width: settledW,
    height: settledH,
    unobstructedHeight,
    centerX: leftInset + (settledW - leftInset) * 0.5,
    centerY: unobstructedHeight * 0.5,
    bottomDockInset: dockInset,
  };
}

/**
 * Pure fit-to-viewport solver computing `(targetPanX, targetPanY, targetZoom)` so `bounds`
 * fits inside `(viewportWidth - leftSidebarInset, viewportHeight - bottomDockInset)` with
 * breathing margins and clamped zoom `[minZoom, maxZoom]` (default ceiling 92%).
 */
export function computeFitCameraTargetForBounds(
  bounds: WorldBoundsBox,
  viewportWidth: number,
  viewportHeight: number,
  options?: {
    minZoom?: number;
    maxZoom?: number;
    padX?: number;
    padY?: number;
    bottomDockInset?: number;
    leftSidebarInset?: number;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } {
  const minZoom = options?.minZoom ?? ZOOM_EPSILON;
  const maxZoom = options?.maxZoom ?? 0.92;
  const dockInset = options?.bottomDockInset ?? 0;
  const leftInset = Math.max(
    0,
    Math.min(Math.max(0, viewportWidth - 80), options?.leftSidebarInset ?? 0),
  );
  const unobstructedW = Math.max(80, viewportWidth - leftInset);
  const unobstructedH = Math.max(80, viewportHeight - dockInset);
  const padX = Math.min(options?.padX ?? 36, unobstructedW * 0.12);
  const padY = Math.min(options?.padY ?? 36, unobstructedH * 0.12);
  const availW = Math.max(64, unobstructedW - padX * 2);
  const availH = Math.max(64, unobstructedH - padY * 2);
  const spanX = Math.max(180, bounds.maxX - bounds.minX);
  const spanY = Math.max(140, bounds.maxY - bounds.minY);
  const rawFitZoom = Math.min(availW / spanX, availH / spanY);
  // Even four decimal places can crop a wide scene at sub-percent scale.
  const fitZoom = clampCanvasZoom(Math.max(minZoom, Math.min(maxZoom, rawFitZoom)));
  const visCenterX = getVisibleCanvasCenterX(viewportWidth, leftInset);
  const visCenterY = unobstructedH * 0.5;
  return {
    targetPanX: Math.round(visCenterX - bounds.centerX * fitZoom),
    targetPanY: Math.round(visCenterY - bounds.centerY * fitZoom),
    targetZoom: fitZoom,
  };
}

interface DeterministicNodeWorldEntry {
  node: NodeSpatialLayout;
  cleanId: string;
  territoryKey: string;
  wx: number;
  wy: number;
  projectedBounds: WorldBoundsBox;
}

interface DeterministicTerritoryWorldEntry {
  info: TerritoryLayoutInfo;
  groundBounds: { minX: number; minY: number; maxX: number; maxY: number };
  projectedBounds: WorldBoundsBox;
}

export function collectDeterministicSceneWorldGeometry(options?: {
  mode?: "2d" | "3d";
  targetYaw?: number;
  targetPitch?: number;
  aspectRatio?: number;
  activeBranchId?: string;
  showAllBranches?: boolean;
  scrubberTimestamp?: string | null;
  /** A scene fit only projects territory corners, skipping per-node hit geometry. */
  territoriesOnly?: boolean;
}): {
  nodes: DeterministicNodeWorldEntry[];
  territories: Map<string, DeterministicTerritoryWorldEntry>;
} | null {
  if (!wb.SNAP || !wb.SNAP.scene) return null;
  const mode = options?.mode ?? wb.activeViewMode;
  const targetYaw = options?.targetYaw ?? wb.targetCameraYaw;
  const targetPitch = options?.targetPitch ?? wb.targetCameraPitch;
  const aspectRatio = options?.aspectRatio ?? 16 / 9;
  const branchId = options?.activeBranchId ?? wb.SNAP.active_branch_id;
  const showAll = options?.showAllBranches ?? wb.showAllWhatIfBranches;
  const scrubDate =
    options?.scrubberTimestamp !== undefined
      ? options.scrubberTimestamp
      : wb.SNAP.scrubber_timestamp;

  const spatialLayout = computeProjectSpatialLayout({
    mode,
    activeBranchId: branchId,
    includeAllWhatIfBranches: showAll,
  });
  const territories = spatialLayout.territories;
  if (territories.size === 0) return null;

  const padCfg = getTerritoryPaddingConfig(mode);
  const territoryTotals = new Map<string, number>();
  const territoryCounter = new Map<string, number>();
  const territoryGroundBounds = new Map<
    string,
    {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      minZ: number;
      maxZ: number;
      info: TerritoryLayoutInfo;
    }
  >();

  // The solved layout already encloses every visible node on the live branch.
  // A historical slice or a manually placed node needs its own exact bounds.
  const volActive = mode === "3d" && isVolumetric3DSceneActive();
  const useLayoutBounds = options?.territoriesOnly && !scrubDate && !wb.pendingWorkerLayoutKey &&
    !wb.customNodePosMap.size && isBuiltinLayoutAlgo(wb.activeLayoutAlgo) && !volActive;
  for (const [tid, tinfo] of territories.entries()) {
    const local = useLayoutBounds ? spatialLayout.territoryBounds.get(tid) : undefined;
    territoryGroundBounds.set(tid, {
      minX: local ? tinfo.originX + local.localMinX : Number.POSITIVE_INFINITY,
      minY: local ? tinfo.originY + local.localMinY : Number.POSITIVE_INFINITY,
      maxX: local ? tinfo.originX + local.localMaxX : Number.NEGATIVE_INFINITY,
      maxY: local ? tinfo.originY + local.localMaxY : Number.NEGATIVE_INFINITY,
      minZ: Number.POSITIVE_INFINITY,
      maxZ: Number.NEGATIVE_INFINITY,
      info: tinfo,
    });
  }

  // Mainline needs only branch visibility, with no status overlay or edge pass.
  const candidates = useLayoutBounds ? [] : branchId === "main" && !showAll
    ? wb.SNAP.scene.nodes
    : filterAndOverlayCounterfactualScene(wb.SNAP.scene.nodes, [], branchId, showAll).renderableNodes;
  const visibleNodes: Array<{ n: NodeSpatialLayout; territoryKey: string }> = [];
  for (const n of candidates) {
    if (!shouldShowNodeInBranchView(n.branch_id, branchId, showAll)) {
      continue;
    }
    if (!isNodeKnownAsOf(n, scrubDate)) {
      continue;
    }
    const territoryKey = nodeTerritoryKey(n, territories);
    if (!territories.has(territoryKey)) continue;
    visibleNodes.push({ n, territoryKey });
    territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
  }

  const targetRig =
    mode === "3d"
      ? new KeystaveCameraRig3D({
          yaw: targetYaw,
          pitch: targetPitch,
          lookAtX: wb.activeSandboxLookAtX,
          lookAtY: wb.activeSandboxLookAtY,
          lookAtZ: wb.targetSandboxLookAtZ,
          orthoBlend: volActive ? 0.18 : 0.42,
          sceneReach:
            measureLayoutSceneReach3D(
              spatialLayout,
              collectCustom3DNodePositions(),
              wb.activeSandboxLookAtX,
              wb.activeSandboxLookAtY,
            ) + Math.abs(wb.targetSandboxLookAtZ),
          aspectRatio,
          allowVolumetricPitch: volActive,
        })
      : null;

  const CARD_W = CARD_WIDTH_2D;
  const CARD_H = CARD_HEIGHT_2D;
  const nodeEntries: DeterministicNodeWorldEntry[] = [];

  visibleNodes.forEach(({ n, territoryKey }, globalIdx) => {
    const tinfo = territories.get(territoryKey)!;
    const localIdx = territoryCounter.get(territoryKey) ?? 0;
    territoryCounter.set(territoryKey, localIdx + 1);
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
    const cleanId = n.node_id.replace(/^#/, "");
    const customPos = wb.customNodePosMap.size
      ? wb.customNodePosMap.get(getCustomNodePosKey(cleanId, n.branch_id, mode))
      : undefined;
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      localIdx,
      totalInTerritory,
      globalIdx,
      mode,
      spatialLayout.nodeOffsets,
    );
    const wx = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const wy = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const wz =
      volActive
        ? customPos?.wz !== undefined
          ? customPos.wz
          : (tinfo.originZ ?? 0) + (offset.dz ?? 0)
        : 0;
    const bnd = territoryGroundBounds.get(territoryKey);
    if (bnd) {
      const chronoBottom = wb.activeLayoutAlgo === "chronological" && tinfo.kind !== "principle" ? 18 : 0;
      const laneTop = n.branch_id && n.branch_id !== "main" ? (mode === "2d" ? 24 : 28) : 0;
      if (mode === "2d") {
        bnd.minX = Math.min(bnd.minX, wx - padCfg.padX - CARD_HUB_OVERHANG_X_2D);
        bnd.minY = Math.min(bnd.minY, wy - padCfg.padTop - CARD_HUB_OVERHANG_Y_2D - laneTop);
        bnd.maxX = Math.max(bnd.maxX, wx + CARD_W + padCfg.padX + CARD_HUB_OVERHANG_X_2D);
        bnd.maxY = Math.max(bnd.maxY, wy + CARD_H + padCfg.padBottom + CARD_HUB_OVERHANG_Y_2D + chronoBottom);
        bnd.minZ = 0;
        bnd.maxZ = 0;
      } else {
        bnd.minX = Math.min(bnd.minX, wx - 68 - padCfg.padX);
        bnd.minY = Math.min(bnd.minY, wy - 56 - padCfg.padTop - laneTop);
        bnd.maxX = Math.max(bnd.maxX, wx + 68 + padCfg.padX);
        bnd.maxY = Math.max(bnd.maxY, wy + 52 + padCfg.padBottom + chronoBottom);
        bnd.minZ = Math.min(bnd.minZ, wz);
        bnd.maxZ = Math.max(bnd.maxZ, wz);
      }
    }

    if (options?.territoriesOnly) return;
    let projectedBounds: WorldBoundsBox;
    if (mode === "2d" || !targetRig) {
      projectedBounds = {
        minX: wx,
        minY: wy,
        maxX: wx + CARD_W,
        maxY: wy + CARD_H,
        centerX: wx + CARD_W * 0.5,
        centerY: wy + CARD_H * 0.5,
      };
    } else {
      const anchor = targetRig.projectPoint(wx, wy, wz);
      const pts = [
        targetRig.projectPoint(wx - 92, wy - 58, wz),
        targetRig.projectPoint(wx + 92, wy - 58, wz),
        targetRig.projectPoint(wx + 92, wy + 58, wz),
        targetRig.projectPoint(wx - 92, wy + 58, wz),
        targetRig.projectPoint(wx - 56, wy - 40, wz + 36),
        targetRig.projectPoint(wx + 56, wy + 40, wz + 36),
        targetRig.projectPoint(wx, wy + 58, wz - 10),
      ];
      let nMinX = Number.POSITIVE_INFINITY;
      let nMinY = Number.POSITIVE_INFINITY;
      let nMaxX = Number.NEGATIVE_INFINITY;
      let nMaxY = Number.NEGATIVE_INFINITY;
      for (const pt of pts) {
        nMinX = Math.min(nMinX, pt.x);
        nMinY = Math.min(nMinY, pt.y);
        nMaxX = Math.max(nMaxX, pt.x);
        nMaxY = Math.max(nMaxY, pt.y);
      }
      projectedBounds = {
        minX: nMinX,
        minY: nMinY,
        maxX: nMaxX,
        maxY: nMaxY,
        centerX: anchor.x,
        centerY: anchor.y,
      };
    }

    nodeEntries.push({
      node: n,
      cleanId,
      territoryKey,
      wx,
      wy,
      projectedBounds,
    });
  });

  const territoryMap = new Map<string, DeterministicTerritoryWorldEntry>();
  for (const [tid, bnd] of territoryGroundBounds.entries()) {
    if (!Number.isFinite(bnd.minX)) {
      continue;
    }
    const resolvedGround = {
      minX: bnd.minX,
      minY: bnd.minY,
      maxX: Math.max(bnd.minX + (mode === "3d" ? 168 : 244), bnd.maxX),
      maxY: Math.max(bnd.minY + (mode === "3d" ? 160 : 180), bnd.maxY),
    };

    let projBnd: WorldBoundsBox;
    if (mode === "2d" || !targetRig) {
      projBnd = {
        minX: resolvedGround.minX,
        minY: resolvedGround.minY,
        maxX: resolvedGround.maxX,
        maxY: resolvedGround.maxY,
        centerX: (resolvedGround.minX + resolvedGround.maxX) * 0.5,
        centerY: (resolvedGround.minY + resolvedGround.maxY) * 0.5,
      };
    } else {
      // Any of the eight corners can define the silhouette after an orbit.
      const zLow = volActive && Number.isFinite(bnd.minZ) ? bnd.minZ - 12 : -12;
      const zHigh = volActive && Number.isFinite(bnd.maxZ) ? bnd.maxZ + 36 : 36;
      const corners = [
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.minY, zLow),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.minY, zLow),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.maxY, zLow),
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.maxY, zLow),
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.minY, zHigh),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.minY, zHigh),
        targetRig.projectPoint(resolvedGround.maxX, resolvedGround.maxY, zHigh),
        targetRig.projectPoint(resolvedGround.minX, resolvedGround.maxY, zHigh),
      ];
      let tMinX = Number.POSITIVE_INFINITY;
      let tMinY = Number.POSITIVE_INFINITY;
      let tMaxX = Number.NEGATIVE_INFINITY;
      let tMaxY = Number.NEGATIVE_INFINITY;
      for (const pt of corners) {
        tMinX = Math.min(tMinX, pt.x);
        tMinY = Math.min(tMinY, pt.y);
        tMaxX = Math.max(tMaxX, pt.x);
        tMaxY = Math.max(tMaxY, pt.y);
      }
      projBnd = {
        minX: tMinX,
        minY: tMinY,
        maxX: tMaxX,
        maxY: tMaxY,
        centerX: (tMinX + tMaxX) * 0.5,
        centerY: (tMinY + tMaxY) * 0.5,
      };
    }

    territoryMap.set(tid, {
      info: bnd.info,
      groundBounds: resolvedGround,
      projectedBounds: projBnd,
    });
  }

  return { nodes: nodeEntries, territories: territoryMap };
}

export function unionWorldBounds(boxes: WorldBoundsBox[]): WorldBoundsBox | null {
  if (boxes.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const b of boxes) {
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    centerX: (minX + maxX) * 0.5,
    centerY: (minY + maxY) * 0.5,
  };
}

// If the minimum zoom leaves only the space between territories on screen,
// prefer a node in the active document. Keep the full extents for zoom computation.
export function anchorEmptyOverview(
  bounds: WorldBoundsBox,
  nodes: readonly Pick<DeterministicNodeWorldEntry, "territoryKey" | "projectedBounds">[],
  width: number,
  height: number,
  minZoom: number,
  preferred?: DeterministicTerritoryWorldEntry,
): WorldBoundsBox {
  if (width <= 0 || height <= 0 ||
      ((bounds.maxX - bounds.minX) * minZoom <= width && (bounds.maxY - bounds.minY) * minZoom <= height)) {
    return bounds;
  }
  let nearest: WorldBoundsBox | undefined;
  let best = Infinity;
  let preferredFound = false;
  for (const { territoryKey, projectedBounds: box } of nodes) {
    const x = (box.centerX - bounds.centerX) * minZoom;
    const y = (box.centerY - bounds.centerY) * minZoom;
    if (Math.abs(x) <= width / 2 && Math.abs(y) <= height / 2) return bounds;
    const matches = preferred?.info.case_id === territoryKey;
    if (!matches && preferredFound) continue;
    const center = matches ? preferred.projectedBounds : bounds;
    const distance = (box.centerX - center.centerX) ** 2 + (box.centerY - center.centerY) ** 2;
    if (distance < best || (matches && !preferredFound)) {
      preferredFound = matches;
      nearest = box;
      best = distance;
    }
  }
  return nearest ? { ...bounds, centerX: nearest.centerX, centerY: nearest.centerY } : bounds;
}

function zoomBoundsKey(mode: "2d" | "3d", yaw: number, pitch: number): string {
  return JSON.stringify([
    wb.SNAP?.active_project_id, wb.SNAP?.revisions?.scene, wb.SNAP?.revisions?.files,
    wb.SNAP?.active_branch_id, wb.SNAP?.scrubber_timestamp, wb.showAllWhatIfBranches,
    wb.activeLayoutAlgo, wb.activeTerritoryPadding, wb.layoutSolveGeneration, wb.pendingWorkerLayoutKey,
    wb.customNodePosMap.size, wb.customTerritoryOffsetMap.size, mode,
    ...(mode === "3d" ? [isVolumetric3DSceneActive(), yaw, pitch,
      wb.activeSandboxLookAtX, wb.activeSandboxLookAtY, wb.targetSandboxLookAtZ] : []),
  ]);
}

/** Fit populates the cache. A restored view may first need it when approaching 1%. */
export function resolveCanvasWheelMinZoom(width: number, height: number): number {
  const scene = wb.SNAP?.scene;
  if (!scene || width <= 0 || height <= 0) return ZOOM_MIN;
  const key = zoomBoundsKey(wb.activeViewMode, wb.targetCameraYaw, wb.targetCameraPitch);
  let cached = wb.zoomBoundsByScene.get(scene);
  if (cached?.key !== key) {
    computeSceneTargetWorldBounds();
    cached = wb.zoomBoundsByScene.get(scene);
  }
  if (!cached) return ZOOM_MIN;
  const vp = resolveSettledCanvasViewportMetrics(width, height, undefined, undefined, wb.sidebarPinnedOpen);
  const fit = computeFitCameraTargetForBounds(cached.bounds, width, height, {
    bottomDockInset: vp.bottomDockInset,
    leftSidebarInset: vp.centerX * 2 - width,
  });
  return Math.max(ZOOM_EPSILON, Math.min(ZOOM_MIN, fit.targetZoom * 0.9));
}

/**
 * Computes the deterministic world-space bounding box and geometric center of the scene
 * at the specified `mode` (`"2d"` or `"3d"`) and target 3D camera angles (`targetYaw, targetPitch`).
 * Uses target layout coordinates directly (never affected by in-flight pan, zoom, or old orbit state).
 */
export function computeSceneTargetWorldBounds(
  mode: "2d" | "3d" = wb.activeViewMode,
  targetYaw = wb.targetCameraYaw,
  targetPitch = wb.targetCameraPitch,
  aspectRatio = 16 / 9,
  fit?: { viewport: SettledCanvasViewportMetrics; minZoom: number },
): WorldBoundsBox {
  const projection = { mode, targetYaw, targetPitch, aspectRatio };
  const geom = collectDeterministicSceneWorldGeometry({ ...projection, territoriesOnly: true });
  const entries = geom ? Array.from(geom.territories.values()) : [];
  const bounds = unionWorldBounds(entries.map((entry) => entry.projectedBounds)) ?? {
    minX: 0, minY: 0, maxX: 1240, maxY: 640, centerX: 620, centerY: 320,
  };
  if (!wb.SNAP?.scene) return bounds;
  wb.zoomBoundsByScene.set(wb.SNAP.scene, {
    key: zoomBoundsKey(mode, targetYaw, targetPitch), bounds,
  });
  if (wb.canvasScope === "file") {
    const active = resolveCurrentActiveCanvasDoc();
    const scoped = entries.filter(({ info }) =>
      evaluateResolvedCanvasDocScopeItem("file", info.case_id, info.rel_path, active).isSelectable);
    return unionWorldBounds(scoped.map((entry) => entry.projectedBounds)) ?? bounds;
  }
  if (fit && mode === "3d" && isVolumetric3DSceneActive()) {
    const { viewport, minZoom } = fit;
    const width = 2 * (viewport.width - viewport.centerX);
    const height = viewport.unobstructedHeight;
    if (width > 0 && height > 0 &&
        ((bounds.maxX - bounds.minX) * minZoom > width || (bounds.maxY - bounds.minY) * minZoom > height)) {
      const { activeRelPath } = resolveCurrentActiveCanvasDoc();
      const preferred = entries.find((entry) => entry.info.rel_path === activeRelPath);
      const nodes = collectDeterministicSceneWorldGeometry(projection)?.nodes ?? [];
      return anchorEmptyOverview(bounds, nodes, width, height, minZoom, preferred);
    }
  }
  return bounds;
}
