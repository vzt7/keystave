// Per-project canvas viewport persistence (localStorage) and restore.
import { clampCanvasZoom, formatCanvasZoom, KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { previewSnapshot } from "../core/ipcSnapshots.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import {
  isBuiltinLayoutAlgo,
  isLayoutSpacingPreset,
  isTabletop25DViewPreset,
  isVolumetric3DLayoutAlgo,
  isVolumetric3DViewPreset,
  normalizeSemanticLayoutAlgo,
} from "../core/types.ts";
import { syncUnifiedToolbarDropdownUi } from "../toolbar/toolbarUi.ts";
import type { CanvasViewportPersistedState } from "./canvasTypes.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { liveSandboxSceneReach3D, SANDBOX_PRESETS } from "./sandboxProjection.ts";
import { DEFAULT_CANVAS_THEME_ID } from "./theme/themeRegistry.ts";
import { evaluateViewDimensionTransitionMetrics, type ViewDimensionTransitionState } from "./viewDimension.ts";

export function getCurrentViewDimensionTransitionState(): ViewDimensionTransitionState {
  return { ...wb.viewDimTransitionState };
}

// ── Canvas Camera Viewport Persistence (`panX`, `panY`, `zoom`, 3D Orbit, View Mode & Layout) ──
const CANVAS_VIEWPORT_STORAGE_KEY = "keystave_canvas_viewport_state_v1";

/**
 * Computes the exact settled camera state `(panX, panY, zoom, cameraYaw, cameraPitch, viewMode, viewPreset, layoutAlgo)`.
 * When a cursor-anchored wheel/pinch zoom spring is in flight (`zoomPivotAroundCursor && zoom !== targetZoom`),
 * solves the exact telescoping limit `anchor - (anchor - targetPan) * (targetZoom / zoom)` so saving mid-scroll
 * persists the exact final destination at `targetZoom` with 0.00px drift.
 */
export function getCurrentSettledCanvasViewportState(): CanvasViewportPersistedState {
  const safeZoom = clampCanvasZoom(wb.targetZoom);
  let settledPanX = Number.isFinite(wb.targetPanX) ? wb.targetPanX : 54;
  let settledPanY = Number.isFinite(wb.targetPanY) ? wb.targetPanY : 38;
  if (
    wb.zoomPivotAroundCursor &&
    Number.isFinite(wb.zoom) &&
    wb.zoom > 0 &&
    safeZoom !== wb.zoom
  ) {
    const ratio = safeZoom / wb.zoom;
    settledPanX = wb.zoomAnchorScreenX - (wb.zoomAnchorScreenX - settledPanX) * ratio;
    settledPanY = wb.zoomAnchorScreenY - (wb.zoomAnchorScreenY - settledPanY) * ratio;
  }
  const allowVolPitch = isVolumetric3DSceneActive();
  const safePitch = Math.max(
    allowVolPitch ? -0.45 : 0.38,
    Math.min(allowVolPitch ? 0.98 : 0.95, Number.isFinite(wb.targetCameraPitch) ? wb.targetCameraPitch : 0.72),
  );
  const safeYaw = Number.isFinite(wb.targetCameraYaw) ? wb.targetCameraYaw : -0.14;
  return {
    panX: Math.round(settledPanX * 100) / 100,
    panY: Math.round(settledPanY * 100) / 100,
    zoom: safeZoom,
    cameraYaw: Math.round(safeYaw * 10000) / 10000,
    cameraPitch: Math.round(safePitch * 10000) / 10000,
    viewMode: wb.activeViewMode,
    viewPreset: wb.activeViewPreset,
    layoutAlgo: wb.activeLayoutAlgo,
    layoutSpacing: wb.activeTerritoryPadding,
    themeId: wb.SNAP?.active_theme_id || DEFAULT_CANVAS_THEME_ID,
    canvasScope: wb.canvasScope,
  };
}

export function applyPersistedCanvasViewportState(
  state: Partial<CanvasViewportPersistedState>,
): CanvasViewportPersistedState {
  if (typeof state.panX === "number" && Number.isFinite(state.panX)) {
    wb.panX = state.panX;
    wb.targetPanX = state.panX;
    wb.panVelX = 0;
  }
  if (typeof state.panY === "number" && Number.isFinite(state.panY)) {
    wb.panY = state.panY;
    wb.targetPanY = state.panY;
    wb.panVelY = 0;
  }
  if (typeof state.zoom === "number" && Number.isFinite(state.zoom)) {
    const clampedZoom = clampCanvasZoom(state.zoom);
    wb.zoom = clampedZoom;
    wb.targetZoom = clampedZoom;
    wb.logZoomVelocity = 0;
  }
  if (typeof state.cameraYaw === "number" && Number.isFinite(state.cameraYaw)) {
    wb.cameraYaw = state.cameraYaw;
    wb.targetCameraYaw = state.cameraYaw;
  }
  if (state.viewMode === "2d" || state.viewMode === "3d") {
    wb.activeViewMode = state.viewMode;
    wb.modeMorph = wb.activeViewMode === "3d" ? 1.0 : 0.0;
    wb.viewDimTransitionState = evaluateViewDimensionTransitionMetrics(
      wb.activeViewMode,
      wb.activeViewMode,
      1.0,
    );
  }
  wb.dimensionMorphPlan = null;
  if (
    state.viewPreset === "2d_workflow" ||
    isTabletop25DViewPreset(state.viewPreset ?? "") ||
    isVolumetric3DViewPreset(state.viewPreset ?? "")
  ) {
    wb.activeViewPreset = state.viewPreset!;
    if (isTabletop25DViewPreset(wb.activeViewPreset)) {
      wb.lastTabletopViewPreset = wb.activeViewPreset;
    } else if (isVolumetric3DViewPreset(wb.activeViewPreset)) {
      wb.lastVolumetricViewPreset = wb.activeViewPreset;
    }
  }
  if (state.layoutAlgo) {
    if (
      isBuiltinLayoutAlgo(state.layoutAlgo) ||
      Boolean(wb.pluginHost?.slots.map("canvas.layout").has(state.layoutAlgo))
    ) {
      // Seamless migration for legacy saved volumetric layout IDs (`3d_stratified` etc.)
      if (isVolumetric3DLayoutAlgo(state.layoutAlgo)) {
        wb.activeLayoutAlgo = normalizeSemanticLayoutAlgo(state.layoutAlgo);
        if (wb.activeViewMode === "3d" && !isVolumetric3DViewPreset(wb.activeViewPreset)) {
          wb.activeViewPreset = wb.lastVolumetricViewPreset;
        }
      } else {
        wb.activeLayoutAlgo = state.layoutAlgo;
      }
      wb.pendingPersistedPluginLayoutAlgo = null;
    } else {
      wb.pendingPersistedPluginLayoutAlgo = state.layoutAlgo;
    }
  }
  if (state.canvasScope === "project" || state.canvasScope === "file") {
    wb.canvasScope = state.canvasScope;
  }
  if (isLayoutSpacingPreset(state.layoutSpacing)) {
    wb.activeTerritoryPadding = state.layoutSpacing;
  }
  if (typeof state.themeId === "string" && state.themeId.trim().length > 0) {
    const nextThemeId = state.themeId.trim();
    if (wb.SNAP && wb.SNAP.active_theme_id !== nextThemeId) {
      previewSnapshot({ active_theme_id: nextThemeId });
    }
    if (typeof document !== "undefined") {
      const graphPane = document.getElementById("ks-graph-pane");
      if (graphPane) {
        graphPane.setAttribute("data-world-sim", nextThemeId);
      }
    }
  }
  const allowVolPitch = isVolumetric3DSceneActive();
  if (typeof state.cameraPitch === "number" && Number.isFinite(state.cameraPitch)) {
    const clampedPitch = Math.max(
      allowVolPitch ? -0.45 : 0.38,
      Math.min(allowVolPitch ? 0.98 : 0.95, state.cameraPitch),
    );
    wb.cameraPitch = clampedPitch;
    wb.targetCameraPitch = clampedPitch;
  }
  const lookAtZ = allowVolPitch && wb.activeViewPreset !== "2d_workflow"
    ? SANDBOX_PRESETS[wb.activeViewPreset].lookAtZ : 0;
  wb.targetSandboxLookAtZ = wb.activeSandboxLookAtZ = lookAtZ;
  wb.volumetric3DMix = allowVolPitch && wb.activeViewMode === "3d" ? 1.0 : 0.0;
  wb.orbitPivotLock = null;
  wb.isCameraResettingOrbit = false;
  wb.activeSandboxCameraRig = new KeystaveCameraRig3D({
    yaw: wb.cameraYaw,
    pitch: wb.cameraPitch,
    lookAtX: wb.activeSandboxLookAtX,
    lookAtY: wb.activeSandboxLookAtY,
    lookAtZ: wb.activeSandboxLookAtZ,
    orthoBlend: allowVolPitch ? 0.18 : 0.42,
    sceneReach: liveSandboxSceneReach3D(),
    aspectRatio: 16 / 9,
    allowVolumetricPitch: allowVolPitch,
  });

  dialogStore.getState().syncSettingsCanvasPrefs({
    layoutAlgo: wb.activeLayoutAlgo,
    territoryPadding: wb.activeTerritoryPadding,
  });
  if (typeof document !== "undefined") {
    const zoomLabel = document.getElementById("canvas-zoom-label");
    if (zoomLabel) {
      zoomLabel.textContent = formatCanvasZoom(wb.zoom);
    }
    syncUnifiedToolbarDropdownUi();
  }
  wakeCanvasFrameLoop();
  return getCurrentSettledCanvasViewportState();
}

export function saveCanvasViewportStateToStorage(projectId?: string): CanvasViewportPersistedState {
  const state = getCurrentSettledCanvasViewportState();
  const projId = projectId ?? wb.SNAP?.active_project_id ?? wb.lastRestoredViewportProjectId ?? "default";
  wb.persistedProjectViewportMap.set(projId, state);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const byProjectObj: Record<string, CanvasViewportPersistedState> = {};
      for (const [k, v] of wb.persistedProjectViewportMap.entries()) {
        byProjectObj[k] = v;
      }
      window.localStorage.setItem(
        CANVAS_VIEWPORT_STORAGE_KEY,
        JSON.stringify({
          lastActive: state,
          byProject: byProjectObj,
        }),
      );
    }
  } catch {
    // Ignore storage write errors in restricted/headless environments
  }
  return state;
}

export function loadCanvasViewportStateFromStorage(
  projectId?: string,
): CanvasViewportPersistedState | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(CANVAS_VIEWPORT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          lastActive?: Partial<CanvasViewportPersistedState>;
          byProject?: Record<string, Partial<CanvasViewportPersistedState>>;
        };
        if (parsed.byProject && typeof parsed.byProject === "object") {
          for (const [k, v] of Object.entries(parsed.byProject)) {
            if (v && typeof v.panX === "number" && typeof v.panY === "number" && typeof v.zoom === "number") {
              wb.persistedProjectViewportMap.set(k, {
                panX: v.panX,
                panY: v.panY,
                zoom: v.zoom,
                cameraYaw: typeof v.cameraYaw === "number" ? v.cameraYaw : -0.14,
                cameraPitch: typeof v.cameraPitch === "number" ? v.cameraPitch : 0.72,
                viewMode: v.viewMode === "2d" ? "2d" : "3d",
                viewPreset: v.viewPreset ?? "3d_iso",
                layoutAlgo: v.layoutAlgo ?? "dag_layered",
                layoutSpacing: isLayoutSpacingPreset(v.layoutSpacing) ? v.layoutSpacing : "standard",
                themeId: typeof v.themeId === "string" ? v.themeId : undefined,
                canvasScope: v.canvasScope === "file" ? "file" : "project",
              });
            }
          }
        }
        const targetId = projectId ?? wb.SNAP?.active_project_id;
        if (targetId && wb.persistedProjectViewportMap.has(targetId)) {
          wb.lastRestoredViewportProjectId = targetId;
          return applyPersistedCanvasViewportState(wb.persistedProjectViewportMap.get(targetId)!);
        }
        if (!targetId && parsed.lastActive && typeof parsed.lastActive.zoom === "number") {
          return applyPersistedCanvasViewportState(parsed.lastActive);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
  const fallbackId = projectId ?? wb.SNAP?.active_project_id;
  if (fallbackId && wb.persistedProjectViewportMap.has(fallbackId)) {
    wb.lastRestoredViewportProjectId = fallbackId;
    return applyPersistedCanvasViewportState(wb.persistedProjectViewportMap.get(fallbackId)!);
  }
  return null;
}
