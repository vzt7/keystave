// Camera framing: fit, reset, and focus on a territory, node, what-if scenario, timeline slice or entity.
import { clampCanvasZoom, ZOOM_EPSILON, ZOOM_MAX } from "../../cameraRig3d.ts";
import { extractEntityNameFromToken } from "../../entityAvatar.ts";
import { evaluateCurrentCanvasDocScope } from "../core/canvasScope.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import type { WhatIfFocusTarget } from "../../types.ts";
import type { TimelineKeyframePoint } from "../core/types.ts";
import { getResolvedWhatIfDetails } from "../dock/whatIfModel.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { syncUnifiedToolbarDropdownUi } from "../toolbar/toolbarUi.ts";
import { dayOf, isNodeKnownAsOf, statusAsOf } from "./asOfTime.ts";
import type { CanvasViewportPersistedState } from "./canvasTypes.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { guardLayoutFit } from "./layoutFit.ts";
import { setSandboxPresetTarget } from "./sandboxProjection.ts";
import { waitForPendingWorkerLayoutSolve } from "./worker/canvasComputeWorker.ts";
import { findNodeHitBox, nodeSelectionKey } from "./nodeIdentity.ts";
import { resolveEntitySpotlightNodeIds } from "./nodeRenderModel.ts";
import {
  collectDeterministicSceneWorldGeometry,
  computeFitCameraTargetForBounds,
  computeSceneTargetWorldBounds,
  resolveSettledCanvasViewportMetrics,
  unionWorldBounds,
  type WorldBoundsBox,
} from "./sceneBounds.ts";
import { widenCanvasScopeToProject } from "./scopeSync.ts";
import { setSingleCanvasNodeSelection } from "./selection.ts";
import {
  applyPersistedCanvasViewportState,
  loadCanvasViewportStateFromStorage,
  saveCanvasViewportStateToStorage,
} from "./viewport.ts";
import { evaluateViewDimensionTransitionMetrics } from "./viewDimension.ts";

export function restoreOrFitProjectCanvasViewport(
  projectId: string,
  overrideViewportW?: number,
  overrideViewportH?: number,
): CanvasViewportPersistedState {
  const existing =
    wb.persistedProjectViewportMap.get(projectId) ?? loadCanvasViewportStateFromStorage(projectId);
  if (existing) {
    wb.lastRestoredViewportProjectId = projectId;
    return applyPersistedCanvasViewportState(existing);
  }
  wb.lastRestoredViewportProjectId = projectId;
  // Unvisited projects default to 2.5D Sandbox (`3d_iso` + `dag_layered` + `standard` spacing + all-documents scope)
  wb.activeViewMode = "3d";
  wb.activeViewPreset = "3d_iso";
  wb.activeLayoutAlgo = "dag_layered";
  wb.activeTerritoryPadding = "standard";
  wb.canvasScope = "project";
  dialogStore.getState().syncSettingsCanvasPrefs({
    layoutAlgo: wb.activeLayoutAlgo,
    territoryPadding: wb.activeTerritoryPadding,
  });
  wb.modeMorph = 1.0;
  wb.volumetric3DMix = 0.0;
  wb.dimensionMorphPlan = null;
  wb.activeSandboxLookAtZ = 0;
  setSandboxPresetTarget(wb.activeViewPreset);
  wb.cameraYaw = wb.targetCameraYaw;
  wb.cameraPitch = wb.targetCameraPitch;
  wb.viewDimTransitionState = evaluateViewDimensionTransitionMetrics("3d", "3d", 1.0);
  // Save the centered view once, under the explicit destination project.
  fitScene(false, { overrideViewportW, overrideViewportH, persist: false });
  // Snap immediately on first project visit so saved state reflects the centered fit
  wb.panX = wb.targetPanX;
  wb.panY = wb.targetPanY;
  wb.zoom = wb.targetZoom;
  wb.logZoomVelocity = wb.panVelX = wb.panVelY = 0;
  wakeCanvasFrameLoop();
  return saveCanvasViewportStateToStorage(projectId);
}

interface CameraFocusOptions {
  fitZoom?: boolean;
  fixedZoom?: number;
  minZoom?: number;
  maxZoom?: number;
  padX?: number;
  padY?: number;
  overrideViewportW?: number;
  overrideViewportH?: number;
  bottomDockOpen?: boolean;
  overrideStageWidth?: number;
  leftSidebarOpen?: boolean;
  persist?: boolean;
  paceFactor?: number;
}

function applyCameraBoundsFocus(
  bounds: WorldBoundsBox,
  options?: CameraFocusOptions,
): { targetPanX: number; targetPanY: number; targetZoom: number } {
  // Disable cursor-anchor zoom pivoting and orbit-delta pan shifting during programmatic framing
  wb.zoomPivotAroundCursor = false;
  wb.isCameraResettingOrbit = true;
  wb.orbitPivotLock = null;

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );

  if (vp.width > 0 && vp.height > 0) {
    const leftInset = Math.max(0, Math.round(vp.centerX * 2 - vp.width));
    const unobstructedW = Math.max(80, vp.width - leftInset);
    if (options?.fitZoom !== false) {
      const fitted = computeFitCameraTargetForBounds(bounds, vp.width, vp.height, {
        minZoom: options?.minZoom ?? ZOOM_EPSILON,
        maxZoom: options?.maxZoom ?? 0.92,
        padX: options?.padX ?? 36,
        padY: options?.padY ?? 36,
        bottomDockInset: vp.bottomDockInset,
        leftSidebarInset: leftInset,
      });
      wb.targetZoom = fitted.targetZoom;
      wb.targetPanX = fitted.targetPanX;
      wb.targetPanY = fitted.targetPanY;
    } else {
      let desiredZoom =
        typeof options?.fixedZoom === "number"
          ? options.fixedZoom
          : Math.max(options?.minZoom ?? ZOOM_EPSILON, Math.min(options?.maxZoom ?? ZOOM_MAX, wb.targetZoom));
      if (typeof options?.fixedZoom !== "number") {
        const padX = Math.min(options?.padX ?? 24, unobstructedW * 0.12);
        const padY = Math.min(options?.padY ?? 24, vp.unobstructedHeight * 0.12);
        const availW = Math.max(64, unobstructedW - padX * 2);
        const availH = Math.max(64, vp.unobstructedHeight - padY * 2);
        const boxW = Math.max(1, bounds.maxX - bounds.minX);
        const boxH = Math.max(1, bounds.maxY - bounds.minY);
        const maxContainZoom = Math.min(availW / boxW, availH / boxH);
        desiredZoom = Math.min(desiredZoom, maxContainZoom);
      }
      wb.targetZoom = clampCanvasZoom(desiredZoom);
      wb.targetPanX = Math.round(vp.centerX - bounds.centerX * wb.targetZoom);
      wb.targetPanY = Math.round(vp.centerY - bounds.centerY * wb.targetZoom);
    }

    // Preserve in-flight spring momentum when continuing in the same direction; zero only on reversal or rest
    const dx = wb.targetPanX - wb.panX;
    const dy = wb.targetPanY - wb.panY;
    const dLogZ = Math.log(wb.targetZoom / clampCanvasZoom(wb.zoom));
    wb.panVelX = dx * wb.panVelX > 0 ? Math.max(-4200, Math.min(4200, wb.panVelX)) : 0;
    wb.panVelY = dy * wb.panVelY > 0 ? Math.max(-4200, Math.min(4200, wb.panVelY)) : 0;
    wb.logZoomVelocity =
      dLogZ * wb.logZoomVelocity > 0 ? Math.max(-6, Math.min(6, wb.logZoomVelocity)) : 0;

    // Smoothly pace long cross-canvas flights instead of teleport-clamping `wb.panX` / `wb.panY`
    const travelPx = Math.hypot(dx, dy) + Math.abs(dLogZ) * 380;
    const hasExplicitPace =
      typeof options?.paceFactor === "number" &&
      Number.isFinite(options.paceFactor) &&
      options.paceFactor > 0;
    if (hasExplicitPace || travelPx > 420) {
      const basePace = hasExplicitPace
        ? Math.max(0.55, Math.min(2.2, options!.paceFactor!))
        : 1.0;
      const distStretch = 1 + Math.min(0.65, Math.max(0, travelPx - 480) / 3600);
      const effectivePace = basePace * distStretch;
      const omegaScale = Math.max(0.28, Math.min(1.6, 1 / effectivePace));
      wb.cameraTimelineOmegaScale = omegaScale;
      wb.cameraTimelineLeadSec = Math.max(wb.cameraTimelineLeadSec, 7.2 / (7.8 * omegaScale));
    }
  } else {
    wb.panVelX = 0;
    wb.panVelY = 0;
    wb.logZoomVelocity = 0;
    wb.targetZoom = clampCanvasZoom(options?.fixedZoom ?? 0.92);
    wb.targetPanX = 54;
    wb.targetPanY = 38;
  }

  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.65);
  wakeCanvasFrameLoop();
  if (options?.persist !== false) {
    saveCanvasViewportStateToStorage();
  }
  return { targetPanX: wb.targetPanX, targetPanY: wb.targetPanY, targetZoom: wb.targetZoom };
}

/**
 * Fits the current space without changing the orbit unless explicitly requested.
 * Centers the projected bounds (up to 92% zoom)
 * inside the settled unobstructed `<canvas>` viewport without cursor-anchor or drawer-transition drift.
 */
export function resetCameraViewAndFit(
  resetOrbit = false,
  overrideViewportW?: number,
  overrideViewportH?: number,
  bottomDockOpenOverride?: boolean,
  overrideStageWidth?: number,
  leftSidebarOpenOverride?: boolean,
): { targetPanX: number; targetPanY: number; targetZoom: number } {
  const options = {
    overrideViewportW, overrideViewportH, bottomDockOpen: bottomDockOpenOverride,
    overrideStageWidth, leftSidebarOpen: leftSidebarOpenOverride,
  };
  const current = fitScene(resetOrbit, options);
  // A manual fit supersedes the toolbar's pending fit, but the displayed layout
  // can still be the previous one. Follow the same solve unless input intervenes.
  const pending = wb.pendingWorkerLayoutKey;
  if (pending) {
    const refit = guardLayoutFit(() => fitScene(false, options));
    void waitForPendingWorkerLayoutSolve().then(result => {
      if (result?.cacheKey === pending && result.mode === wb.activeViewMode) refit();
    });
  }
  return current;
}

function fitScene(resetOrbit: boolean, options: CameraFocusOptions) {
  if (resetOrbit && wb.activeViewMode === "3d") {
    wb.activeViewPreset = isVolumetric3DSceneActive() ? "3d_space_iso" : "3d_iso";
    setSandboxPresetTarget(wb.activeViewPreset);
    if (typeof document !== "undefined") {
      syncUnifiedToolbarDropdownUi();
    }
  }

  const vp = resolveSettledCanvasViewportMetrics(
    options.overrideViewportW, options.overrideViewportH, options.bottomDockOpen,
    options.overrideStageWidth, options.leftSidebarOpen,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const bounds = computeSceneTargetWorldBounds(
    wb.activeViewMode,
    wb.targetCameraYaw,
    wb.targetCameraPitch,
    aspect,
    { viewport: vp, minZoom: ZOOM_EPSILON },
  );

  return applyCameraBoundsFocus(bounds, {
    fitZoom: true,
    maxZoom: 0.92,
    padX: 36,
    padY: 36,
    ...options,
  });
}

export function centerCameraOnTerritory(
  caseId: string,
  options?: {
    fitZoom?: boolean;
    widenScope?: boolean;
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
    leftSidebarOpen?: boolean;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  if (wb.activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const geom = collectDeterministicSceneWorldGeometry({
    territoriesOnly: true,
    mode: wb.activeViewMode,
    targetYaw: wb.targetCameraYaw,
    targetPitch: wb.targetCameraPitch,
    aspectRatio: aspect,
  });

  const anchoredPath = options?.widenScope === false && wb.lastActiveCanvasDocRelPath;
  const anchor = anchoredPath && wb.SNAP?.vault_files?.find((file) =>
    file.rel_path === anchoredPath && file.id === caseId);
  const targetId = anchor ? anchor.rel_path : caseId;
  let matchedTerritoryInfo = geom?.territories.get(targetId)?.info ?? null;
  let targetBounds = geom?.territories.get(targetId)?.projectedBounds ?? null;
  if (!targetBounds && geom) {
    const entries = Array.from(geom.territories.values());
    const cleanCaseId = targetId.replace(/\.(md|markdown)$/i, "").replace(/^(cases|principles)\//, "");
    const matched = entries.find((entry) => entry.info.rel_path === targetId) ??
      (!/^(cases|principles)\//.test(targetId) && entries.find(
        (entry) =>
          entry.info.case_id === cleanCaseId ||
          entry.info.rel_path === `cases/${cleanCaseId}.md` ||
          entry.info.rel_path === `principles/${cleanCaseId}.md`,
      ));
    if (matched) {
      matchedTerritoryInfo = matched.info;
      targetBounds = matched.projectedBounds;
    }
  }
  if (!targetBounds) {
    const fallbackBox = wb.renderedTerritoryHitBoxes.find((b) => b.case_id === targetId || b.rel_path === targetId);
    if (fallbackBox) {
      targetBounds = {
        minX: fallbackBox.wx,
        minY: fallbackBox.wy,
        maxX: fallbackBox.wx + fallbackBox.ww,
        maxY: fallbackBox.wy + fallbackBox.wh,
        centerX: fallbackBox.wx + fallbackBox.ww * 0.5,
        centerY: fallbackBox.wy + fallbackBox.wh * 0.5,
      };
    }
  }
  if (!targetBounds) return null;

  if (
    options?.widenScope !== false &&
    wb.SNAP &&
    wb.canvasScope === "file" &&
    !evaluateCurrentCanvasDocScope(
      matchedTerritoryInfo?.case_id ?? caseId,
      matchedTerritoryInfo?.rel_path,
      wb.SNAP,
      wb.canvasScope,
    ).isSelectable
  ) {
    widenCanvasScopeToProject({ persist: false });
  }

  return applyCameraBoundsFocus(targetBounds, {
    fitZoom: options?.fitZoom !== false,
    maxZoom: 0.92,
    padX: 40,
    padY: 40,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
    leftSidebarOpen: options?.leftSidebarOpen,
  });
}

export function centerCameraOnNode(
  nodeId: string,
  options?: {
    branchId?: string;
    adjustZoom?: boolean;
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
    leftSidebarOpen?: boolean;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  if (wb.activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
  const cleanId = nodeId.replace(/^#/, "");
  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;
  const preferredBranch = options?.branchId ?? wb.SNAP?.active_branch_id ?? "main";
  const geom = collectDeterministicSceneWorldGeometry({
    mode: wb.activeViewMode,
    targetYaw: wb.targetCameraYaw,
    targetPitch: wb.targetCameraPitch,
    aspectRatio: aspect,
  });

  let nodeEntry =
    geom?.nodes.find((e) => e.cleanId === cleanId && e.node.branch_id === preferredBranch) ??
    geom?.nodes.find((e) => e.cleanId === cleanId && e.node.branch_id === "main") ??
    geom?.nodes.find((e) => e.cleanId === cleanId) ??
    null;

  let targetBounds = nodeEntry?.projectedBounds ?? null;
  if (!targetBounds) {
    const box = findNodeHitBox(wb.renderedNodeHitBoxes, cleanId, preferredBranch) ??
      (preferredBranch !== "main" ? findNodeHitBox(wb.renderedNodeHitBoxes, cleanId, "main") : undefined);
    if (box) {
      let cx = box.wx + box.ww * 0.5;
      let cy = box.wy + box.wh * 0.5;
      if (wb.activeViewMode === "2d") {
        cx = box.nodeWx + 114;
        cy = box.nodeWy + 41;
      } else {
        const pt = wb.activeSandboxCameraRig.projectPoint(box.nodeWx, box.nodeWy, 0);
        cx = pt.x;
        cy = pt.y;
      }
      targetBounds = {
        minX: cx - 114,
        minY: cy - 41,
        maxX: cx + 114,
        maxY: cy + 41,
        centerX: cx,
        centerY: cy,
      };
    }
  }
  if (!targetBounds) return null;

  if (
    nodeEntry &&
    wb.SNAP &&
    wb.canvasScope === "file" &&
    !evaluateCurrentCanvasDocScope(nodeEntry.node.case_id, undefined, wb.SNAP, wb.canvasScope, nodeEntry.node.tier)
      .isSelectable
  ) {
    widenCanvasScopeToProject({ persist: false });
  }

  return applyCameraBoundsFocus(targetBounds, {
    fitZoom: false,
    minZoom: options?.adjustZoom !== false ? 0.62 : ZOOM_EPSILON,
    maxZoom: options?.adjustZoom !== false ? 1.28 : ZOOM_MAX,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
    leftSidebarOpen: options?.leftSidebarOpen,
  });
}

export type { WhatIfFocusTarget };

/**
 * Deterministic auto-locator & adaptive zoom framer for Parallel Deduction (`平行推演` / `what-if`):
 * - `branch`: Frames the combined bounding box of the mainline `pivotNode` AND all counterfactual
 *   `what-if/<slug>` swimlane nodes (plus swimlane header clearance) inside the unobstructed canvas
 *   above the open Bottom Dock Layer 2.
 * - `compare-all`: Frames all `what-if/*` swimlanes and their mainline pivot nodes together.
 * - `main`: Re-anchors cleanly on the pivot's mainline territory (or fits the mainline scene when
 *   exiting multi-branch comparison) so the camera never stares at empty space below shrunk territories.
 */
export function focusWhatIfScenarioOnCanvas(
  target: WhatIfFocusTarget,
  options?: {
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
    leftSidebarOpen?: boolean;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  if (!wb.SNAP || !wb.SNAP.scene) return null;
  if (wb.activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;

  if (target.kind === "branch") {
    if (target.branchId === "main") {
      return focusWhatIfScenarioOnCanvas(
        { kind: "main", pivotNodeId: target.pivotNodeId },
        options,
      );
    }
    const details = getResolvedWhatIfDetails();
    const matchedDetail = details.find((d) => d.branch_id === target.branchId);
    let cleanPivot = (target.pivotNodeId || matchedDetail?.pivot_node_id || "").replace(/^#/, "");
    if (!cleanPivot) {
      const bridgeEdge = wb.SNAP.scene.edges.find(
        (ed) =>
          ed.branch_id === target.branchId &&
          wb.SNAP!.scene.nodes.some(
            (mn) => mn.branch_id === "main" && mn.node_id.replace(/^#/, "") === ed.source_id.replace(/^#/, ""),
          ),
      );
      if (bridgeEdge) {
        cleanPivot = bridgeEdge.source_id.replace(/^#/, "");
      }
    }

    const geom = collectDeterministicSceneWorldGeometry({
      mode: wb.activeViewMode,
      targetYaw: wb.targetCameraYaw,
      targetPitch: wb.targetCameraPitch,
      aspectRatio: aspect,
      activeBranchId: target.branchId,
      showAllBranches: wb.showAllWhatIfBranches,
    });
    if (!geom) return null;

    const branchEntries = geom.nodes.filter((e) => e.node.branch_id === target.branchId);
    const pivotEntry = cleanPivot
      ? geom.nodes.find((e) => e.node.branch_id === "main" && e.cleanId === cleanPivot)
      : undefined;
    const focusEntries = pivotEntry ? [pivotEntry, ...branchEntries] : branchEntries;

    if (
      wb.canvasScope === "file" &&
      focusEntries.some(
        (e) =>
          !evaluateCurrentCanvasDocScope(e.node.case_id, undefined, wb.SNAP!, wb.canvasScope, e.node.tier)
            .isSelectable,
      )
    ) {
      widenCanvasScopeToProject({ persist: false });
    }

    const selectionId = cleanPivot || branchEntries[0]?.cleanId || "";
    if (selectionId) {
      setSingleCanvasNodeSelection(selectionId, false);
    }
    for (const entry of branchEntries) {
      const cur = wb.nodeTemporalStateMap.get(`${entry.cleanId}::${entry.node.branch_id}`);
      if (cur) cur.pulse = Math.max(cur.pulse, 0.92);
    }

    const rawUnion = unionWorldBounds(focusEntries.map((e) => e.projectedBounds));
    if (!rawUnion) {
      if (matchedDetail?.case_id) {
        return centerCameraOnTerritory(matchedDetail.case_id, options);
      }
      return resetCameraViewAndFit(
        false,
        options?.overrideViewportW,
        options?.overrideViewportH,
        options?.bottomDockOpen,
        options?.overrideStageWidth,
        options?.leftSidebarOpen,
      );
    }

    const paddedUnion: WorldBoundsBox = {
      minX: rawUnion.minX - 32,
      minY: rawUnion.minY - 46,
      maxX: rawUnion.maxX + 32,
      maxY: rawUnion.maxY + 28,
      centerX: rawUnion.centerX,
      centerY: (rawUnion.minY - 46 + (rawUnion.maxY + 28)) * 0.5,
    };
    return applyCameraBoundsFocus(paddedUnion, {
      fitZoom: true,
      maxZoom: 0.92,
      padX: 44,
      padY: 40,
      overrideViewportW: options?.overrideViewportW,
      overrideViewportH: options?.overrideViewportH,
      bottomDockOpen: options?.bottomDockOpen,
      overrideStageWidth: options?.overrideStageWidth,
      leftSidebarOpen: options?.leftSidebarOpen,
    });
  }

  if (target.kind === "compare-all") {
    const geom = collectDeterministicSceneWorldGeometry({
      mode: wb.activeViewMode,
      targetYaw: wb.targetCameraYaw,
      targetPitch: wb.targetCameraPitch,
      aspectRatio: aspect,
      activeBranchId: wb.SNAP.active_branch_id,
      showAllBranches: true,
    });
    if (!geom) return null;

    const pivotIds = new Set(
      getResolvedWhatIfDetails()
        .map((d) => d.pivot_node_id.replace(/^#/, ""))
        .filter(Boolean),
    );
    for (const ed of wb.SNAP.scene.edges) {
      if (ed.branch_id !== "main") {
        pivotIds.add(ed.source_id.replace(/^#/, ""));
      }
    }

    const whatIfEntries = geom.nodes.filter((e) => e.node.branch_id !== "main");
    const pivotEntries = geom.nodes.filter(
      (e) => e.node.branch_id === "main" && pivotIds.has(e.cleanId),
    );
    const focusEntries = [...pivotEntries, ...whatIfEntries];

    if (
      wb.canvasScope === "file" &&
      focusEntries.some(
        (e) =>
          !evaluateCurrentCanvasDocScope(e.node.case_id, undefined, wb.SNAP!, wb.canvasScope, e.node.tier)
            .isSelectable,
      )
    ) {
      widenCanvasScopeToProject({ persist: false });
    }

    const rawUnion = unionWorldBounds(focusEntries.map((e) => e.projectedBounds));
    if (!rawUnion) {
      return resetCameraViewAndFit(
        false,
        options?.overrideViewportW,
        options?.overrideViewportH,
        options?.bottomDockOpen,
        options?.overrideStageWidth,
        options?.leftSidebarOpen,
      );
    }

    const paddedUnion: WorldBoundsBox = {
      minX: rawUnion.minX - 36,
      minY: rawUnion.minY - 48,
      maxX: rawUnion.maxX + 36,
      maxY: rawUnion.maxY + 32,
      centerX: rawUnion.centerX,
      centerY: (rawUnion.minY - 48 + (rawUnion.maxY + 32)) * 0.5,
    };
    return applyCameraBoundsFocus(paddedUnion, {
      fitZoom: true,
      maxZoom: 0.92,
      padX: 44,
      padY: 40,
      overrideViewportW: options?.overrideViewportW,
      overrideViewportH: options?.overrideViewportH,
      bottomDockOpen: options?.bottomDockOpen,
      overrideStageWidth: options?.overrideStageWidth,
      leftSidebarOpen: options?.leftSidebarOpen,
    });
  }

  // `target.kind === "main"`
  if (!target.fromCompareAll) {
    const anchorClean = (target.pivotNodeId || wb.focusedNodeId || "").replace(/^#/, "");
    if (anchorClean) {
      const geom = collectDeterministicSceneWorldGeometry({
        mode: wb.activeViewMode,
        targetYaw: wb.targetCameraYaw,
        targetPitch: wb.targetCameraPitch,
        aspectRatio: aspect,
        activeBranchId: "main",
        showAllBranches: false,
      });
      const anchorEntry = geom?.nodes.find(
        (e) => e.node.branch_id === "main" && e.cleanId === anchorClean,
      );
      if (anchorEntry) {
        return centerCameraOnTerritory(anchorEntry.territoryKey, options);
      }
    }
  }
  return resetCameraViewAndFit(
    false,
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
}

export function focusEntityThreadOnCanvas(
  entityName: string,
  options?: {
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
    leftSidebarOpen?: boolean;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  const cleanEntity = extractEntityNameFromToken(entityName);
  if (!cleanEntity || !wb.SNAP || !wb.SNAP.scene) return null;
  if (wb.activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
  // Match `frameLoop.ts` (`w / Math.max(1, h)`) so 3D projected bounds align 1:1 with the live rig
  const aspect = vp.width > 0 && vp.height > 0 ? vp.width / Math.max(1, vp.height) : 16 / 9;
  const geom = collectDeterministicSceneWorldGeometry({
    mode: wb.activeViewMode,
    targetYaw: wb.targetCameraYaw,
    targetPitch: wb.targetCameraPitch,
    aspectRatio: aspect,
  });
  if (!geom) return null;

  const spotlightIds = resolveEntitySpotlightNodeIds(cleanEntity);
  const matched = spotlightIds ? geom.nodes.filter((e) => spotlightIds.has(e.cleanId)) : [];
  if (matched.length === 0) return null;

  if (
    wb.canvasScope === "file" &&
    matched.some(
      (e) =>
        !evaluateCurrentCanvasDocScope(e.node.case_id, undefined, wb.SNAP!, wb.canvasScope, e.node.tier)
          .isSelectable,
    )
  ) {
    widenCanvasScopeToProject({ persist: false });
  }

  if (matched.length === 1) {
    return centerCameraOnNode(matched[0].cleanId, {
      branchId: matched[0].node.branch_id,
      ...options,
    });
  }

  const union = unionWorldBounds(matched.map((e) => e.projectedBounds));
  if (!union) return null;
  const padded: WorldBoundsBox = {
    minX: union.minX - 36,
    minY: union.minY - 36,
    maxX: union.maxX + 36,
    maxY: union.maxY + 36,
    centerX: union.centerX,
    centerY: union.centerY,
  };
  return applyCameraBoundsFocus(padded, {
    fitZoom: true,
    maxZoom: 0.92,
    padX: 48,
    padY: 44,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
    leftSidebarOpen: options?.leftSidebarOpen,
  });
}

/**
 * Smoothly frames an arbitrary set of canvas nodes (e.g., both ends of a clicked cross-document
 * edge bundle), widening `file` scope to `project` when any target node sits in another document.
 */
export function focusNodeSetOnCanvas(
  nodeIds: ReadonlyArray<string>,
  options?: {
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
    leftSidebarOpen?: boolean;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  if (!wb.SNAP || !wb.SNAP.scene || nodeIds.length === 0) return null;
  const targetSet = new Set(nodeIds.map((id) => id.replace(/^#/, "")).filter(Boolean));
  if (targetSet.size === 0) return null;
  if (wb.activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
  const aspect = vp.width > 0 && vp.height > 0 ? vp.width / Math.max(1, vp.height) : 16 / 9;
  const geom = collectDeterministicSceneWorldGeometry({
    mode: wb.activeViewMode,
    targetYaw: wb.targetCameraYaw,
    targetPitch: wb.targetCameraPitch,
    aspectRatio: aspect,
  });
  if (!geom) return null;

  const matched = geom.nodes.filter((e) => targetSet.has(nodeSelectionKey(e.cleanId, e.node.branch_id)));
  if (matched.length === 0) return null;

  if (
    wb.canvasScope === "file" &&
    matched.some(
      (e) =>
        !evaluateCurrentCanvasDocScope(e.node.case_id, undefined, wb.SNAP!, wb.canvasScope, e.node.tier)
          .isSelectable,
    )
  ) {
    widenCanvasScopeToProject({ persist: false });
  }

  if (matched.length === 1) {
    return centerCameraOnNode(matched[0]!.cleanId, {
      branchId: matched[0]!.node.branch_id,
      ...options,
    });
  }

  const union = unionWorldBounds(matched.map((e) => e.projectedBounds));
  if (!union) return null;
  const padded: WorldBoundsBox = {
    minX: union.minX - 36,
    minY: union.minY - 36,
    maxX: union.maxX + 36,
    maxY: union.maxY + 36,
    centerX: union.centerX,
    centerY: union.centerY,
  };
  return applyCameraBoundsFocus(padded, {
    fitZoom: true,
    maxZoom: 0.92,
    padX: 48,
    padY: 44,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
    leftSidebarOpen: options?.leftSidebarOpen,
  });
}

/**
 * Smoothly frames the canvas nodes triggered by a timeline transition when camera-follow is enabled:
 * - Forward dated step: frames appearing / status-changed nodes at `pt.date` (`[62%, 128%]` single-node zoom or fit union).
 * - Backward step (`<= 2` slice dates changed): frames the disappearing / status-reverted nodes first so the camera arrives ahead of their fade-out.
 * - Live head (`pt.date === null`): fits the visible scene overview while preserving the current 3D orbit.
 */
export function focusTimelineSliceOnCanvas(
  pt: TimelineKeyframePoint | undefined,
  options?: {
    prevDate?: string | null;
    isPlaybackRestart?: boolean;
    paceFactor?: number;
    persist?: boolean;
    overrideViewportW?: number;
    overrideViewportH?: number;
    bottomDockOpen?: boolean;
    overrideStageWidth?: number;
    leftSidebarOpen?: boolean;
  },
): { targetPanX: number; targetPanY: number; targetZoom: number } | null {
  if (!pt || !wb.SNAP || !wb.SNAP.scene || wb.activeStageMode !== "canvas") {
    return null;
  }

  const pace =
    typeof options?.paceFactor === "number" &&
    Number.isFinite(options.paceFactor) &&
    options.paceFactor > 0
      ? Math.max(0.55, Math.min(2.2, options.paceFactor))
      : 1.0;

  const vp = resolveSettledCanvasViewportMetrics(
    options?.overrideViewportW,
    options?.overrideViewportH,
    options?.bottomDockOpen,
    options?.overrideStageWidth,
    options?.leftSidebarOpen,
  );
  const aspect =
    vp.width > 0 && vp.unobstructedHeight > 0 ? vp.width / Math.max(1, vp.unobstructedHeight) : 16 / 9;

  if (pt.date === null) {
    const sceneBounds = computeSceneTargetWorldBounds(
      wb.activeViewMode,
      wb.targetCameraYaw,
      wb.targetCameraPitch,
      aspect,
    );
    return applyCameraBoundsFocus(sceneBounds, {
      fitZoom: true,
      maxZoom: 0.92,
      padX: 36,
      padY: 36,
      persist: options?.persist,
      paceFactor: pace,
      overrideViewportW: options?.overrideViewportW,
      overrideViewportH: options?.overrideViewportH,
      bottomDockOpen: options?.bottomDockOpen,
      overrideStageWidth: options?.overrideStageWidth,
      leftSidebarOpen: options?.leftSidebarOpen,
    });
  }

  const geom = collectDeterministicSceneWorldGeometry({
    mode: wb.activeViewMode,
    targetYaw: wb.targetCameraYaw,
    targetPitch: wb.targetCameraPitch,
    aspectRatio: aspect,
    scrubberTimestamp: null,
  });
  if (!geom) return null;

  const sliceIds = new Set(
    pt.nodeIds.filter((id) => id !== "ALL").map((id) => id.replace(/^#/, "")),
  );
  const targetDate = pt.date;
  const scopedNodes =
    wb.canvasScope === "file"
      ? geom.nodes.filter(
          (e) => evaluateCurrentCanvasDocScope(e.node.case_id, undefined, wb.SNAP!, "file", e.node.tier).isSelectable,
        )
      : geom.nodes;
  if (scopedNodes.length === 0) return null;
  const knownAtTarget = scopedNodes.filter((e) => isNodeKnownAsOf(e.node, targetDate));
  // Only match slice nodes that are actually known on the canvas at `targetDate` (PIT-36: backfilled
  // nodes whose `recorded_at > event_time` stay hidden until their `recorded_at` day).
  const visibleSliceMatched = knownAtTarget.filter(
    (e) =>
      sliceIds.has(e.cleanId) ||
      dayOf(e.node.event_time ?? "") === targetDate ||
      dayOf(e.node.recorded_at) === targetDate ||
      (e.node.invalidated_at && dayOf(e.node.invalidated_at) === targetDate),
  );

  let matched = visibleSliceMatched;
  if (
    options?.prevDate !== undefined &&
    options.prevDate !== targetDate &&
    !options.isPlaybackRestart
  ) {
    const prevDate = options.prevDate;
    const deltaChanged = scopedNodes.filter((e) => {
      const wasVis = isNodeKnownAsOf(e.node, prevDate);
      const nowVis = isNodeKnownAsOf(e.node, targetDate);
      if (wasVis !== nowVis) return true;
      if (wasVis && nowVis) {
        return statusAsOf(e.node, prevDate) !== statusAsOf(e.node, targetDate);
      }
      return false;
    });

    if (prevDate !== null && targetDate > prevDate) {
      if (deltaChanged.length > 0) {
        matched = deltaChanged;
      }
    } else if (deltaChanged.length > 0) {
      const changedDates = new Set<string>();
      for (const e of deltaChanged) {
        const invDay = e.node.invalidated_at ? dayOf(e.node.invalidated_at) : "";
        const evDay = dayOf(e.node.event_time || e.node.recorded_at);
        if (invDay && (prevDate === null || invDay <= prevDate) && invDay > targetDate) {
          changedDates.add(invDay);
        } else if (evDay) {
          changedDates.add(evDay);
        }
      }
      if (changedDates.size <= 2) {
        matched = deltaChanged;
      }
    }
  }

  // If this timeline date only referenced backfilled nodes (`recorded_at > targetDate`) or inactive
  // branch nodes so nothing changed at `targetDate`, never fly to an empty space: only frame the
  // currently known scene if nothing known is inside the settled viewport yet.
  if (matched.length === 0) {
    if (knownAtTarget.length === 0) return null;
    const z = clampCanvasZoom(wb.zoom);
    const leftInset = Math.max(0, Math.round(vp.centerX * 2 - vp.width));
    const viewMinX = (leftInset - wb.panX) / z;
    const viewMaxX = (vp.width - wb.panX) / z;
    const viewMinY = -wb.panY / z;
    const viewMaxY = (vp.unobstructedHeight - wb.panY) / z;
    const anyKnownInView = knownAtTarget.some(
      (e) =>
        e.projectedBounds.maxX >= viewMinX &&
        e.projectedBounds.minX <= viewMaxX &&
        e.projectedBounds.maxY >= viewMinY &&
        e.projectedBounds.minY <= viewMaxY,
    );
    if (anyKnownInView) return null;
    matched = knownAtTarget;
  }

  if (matched.length === 1) {
    return applyCameraBoundsFocus(matched[0]!.projectedBounds, {
      fitZoom: false,
      minZoom: 0.62,
      maxZoom: 1.28,
      persist: options?.persist,
      paceFactor: pace,
      overrideViewportW: options?.overrideViewportW,
      overrideViewportH: options?.overrideViewportH,
      bottomDockOpen: options?.bottomDockOpen,
      overrideStageWidth: options?.overrideStageWidth,
      leftSidebarOpen: options?.leftSidebarOpen,
    });
  }

  const union = unionWorldBounds(matched.map((e) => e.projectedBounds));
  if (!union) return null;
  const padded: WorldBoundsBox = {
    minX: union.minX - 36,
    minY: union.minY - 36,
    maxX: union.maxX + 36,
    maxY: union.maxY + 36,
    centerX: union.centerX,
    centerY: union.centerY,
  };
  return applyCameraBoundsFocus(padded, {
    fitZoom: true,
    maxZoom: 0.92,
    padX: 48,
    padY: 44,
    persist: options?.persist,
    paceFactor: pace,
    overrideViewportW: options?.overrideViewportW,
    overrideViewportH: options?.overrideViewportH,
    bottomDockOpen: options?.bottomDockOpen,
    overrideStageWidth: options?.overrideStageWidth,
    leftSidebarOpen: options?.leftSidebarOpen,
  });
}
