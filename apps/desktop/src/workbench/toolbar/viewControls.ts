// Theme, view preset and spatial layout actions.
import { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { activateBuiltinCanvasView } from "../canvasView/viewHost.ts";
import { resetCustomDraggedPositions } from "../canvas/customPositions.ts";
import { buildDimensionMorphPlan, resolveDimensionMorphCamera } from "../canvas/dimensionMorph.ts";
import {
  refreshSandboxSceneReach3D,
  targetSandboxSceneReach3D,
} from "../canvas/sandboxProjection.ts";
import { scheduleInactiveViewDimensionPrewarm } from "../canvas/dimensionPrewarm.ts";
import { scheduleWorkerLayoutAndRoutingSolve } from "../canvas/worker/canvasComputeWorker.ts";
import {
  collectDeterministicSceneWorldGeometry,
  computeSceneTargetWorldBounds,
  resolveSettledCanvasViewportMetrics,
} from "../canvas/sceneBounds.ts";
import { nextCanvasThemeId } from "../canvas/theme/themeRegistry.ts";
import { stepViewDimensionTransition } from "../canvas/viewDimension.ts";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
import { saveCanvasViewportStateToStorage } from "../canvas/viewport.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import {
  type CanvasSpaceMode,
  isLayoutSpacingPreset,
  isTabletop25DViewPreset,
  isVolumetric3DLayoutAlgo,
  isVolumetric3DViewPreset,
  type LayoutAlgorithmId,
  normalizeSemanticLayoutAlgo,
  resolveCanvasSpaceMode,
  SEMANTIC_LAYOUT_ALGORITHMS,
  type TerritoryPaddingMode,
  type ViewPresetId,
} from "../core/types.ts";
import { refreshAllCustomSelects } from "./customSelect.ts";
import {
  getLayoutDisplayLabel,
  getCanvasThemeLabel,
  syncUnifiedToolbarDropdownUi,
} from "./toolbarUi.ts";

export function applyVisualTheme(themeId: string, announce = true) {
  if (wb.SNAP) {
    wb.SNAP.active_theme_id = themeId;
    hudStore.getState().patchSnapshot({ active_theme_id: themeId });
  }
  wakeCanvasFrameLoop();
  saveCanvasViewportStateToStorage();
  if (typeof document !== "undefined") {
    const graphPane = document.getElementById("ks-graph-pane");
    if (graphPane) {
      graphPane.setAttribute("data-world-sim", themeId);
    }
    void callIpc("set_visual_theme", { theme_id: themeId });
    syncUnifiedToolbarDropdownUi();
    refreshAllCustomSelects();
    if (announce) {
      showToast(getCanvasThemeLabel(themeId), "THEME");
    }
  }
  hooks.syncCanvasViewState();
}

export function cycleVisualTheme() {
  applyVisualTheme(nextCanvasThemeId(wb.SNAP?.active_theme_id), true);
}


/** Re-anchors the pan so the relative scene focus at the viewport center is kept across 2D <-> 3D. */
function reanchorPanAcrossDimensions(
  prevMode: "2d" | "3d",
  center: { x: number; y: number },
  aspect: number,
) {
  if (!wb.SNAP?.scene) return;
  const prevBounds = computeSceneTargetWorldBounds(prevMode, wb.cameraYaw, wb.cameraPitch, aspect);
  const nextBounds = computeSceneTargetWorldBounds(
    wb.activeViewMode,
    wb.targetCameraYaw,
    wb.targetCameraPitch,
    aspect,
  );
  const prevSpanX = Math.max(240, prevBounds.maxX - prevBounds.minX);
  const prevSpanY = Math.max(200, prevBounds.maxY - prevBounds.minY);
  const nextSpanX = Math.max(240, nextBounds.maxX - nextBounds.minX);
  const nextSpanY = Math.max(200, nextBounds.maxY - nextBounds.minY);
  const relX = ((center.x - wb.targetPanX) / wb.targetZoom - prevBounds.centerX) / prevSpanX;
  const relY = ((center.y - wb.targetPanY) / wb.targetZoom - prevBounds.centerY) / prevSpanY;
  wb.targetPanX = center.x - (nextBounds.centerX + relX * nextSpanX) * wb.targetZoom;
  wb.targetPanY = center.y - (nextBounds.centerY + relY * nextSpanY) * wb.targetZoom;
}

/**
 * Starts the 2D <-> 3D morph (`dimensionMorph.ts`): re-anchors the incoming view, then plans the
 * overhead start camera, the ground point pinned to the viewport center and each node's start
 * position under its 2D card. A mid-flight reversal keeps the running plan, so both layers
 * continue from the frame on screen.
 */
function beginViewDimensionMorph(prevMode: "2d" | "3d") {
  const nextMode = wb.activeViewMode;
  const running = wb.viewDimTransitionState;
  const runningPlan = wb.dimensionMorphPlan;
  if (running.isTransitioning && running.fromMode === nextMode && runningPlan) {
    if (nextMode === "2d") {
      wb.zoom = runningPlan.zoom;
      wb.targetZoom = runningPlan.zoom;
      wb.panX = runningPlan.pan2D.x;
      wb.panY = runningPlan.pan2D.y;
      wb.targetPanX = wb.panX;
      wb.targetPanY = wb.panY;
    }
  } else {
    // Both layers share one settled zoom and pan for the whole morph
    wb.zoom = wb.targetZoom;
    wb.logZoomVelocity = 0;
    wb.panX = wb.targetPanX;
    wb.panY = wb.targetPanY;
    const prevPan = { x: wb.panX, y: wb.panY };
    const vp = resolveSettledCanvasViewportMetrics();
    const vw = vp.width > 80 ? vp.width : 1280;
    const vh = vp.unobstructedHeight > 80 ? vp.unobstructedHeight : 800;
    const center = {
      x: vp.width > 80 ? vp.centerX : vw * 0.5,
      y: vp.unobstructedHeight > 80 ? vp.centerY : vh * 0.5,
    };
    reanchorPanAcrossDimensions(prevMode, center, vw / Math.max(1, vh));

    const into3D = nextMode === "3d";
    const pan3D = into3D ? { x: wb.targetPanX, y: wb.targetPanY } : prevPan;
    const endYaw = into3D ? wb.targetCameraYaw : wb.cameraYaw;
    const endPitch = into3D ? wb.targetCameraPitch : wb.cameraPitch;
    if (into3D) refreshSandboxSceneReach3D();
    const endRig = new KeystaveCameraRig3D({
      yaw: endYaw,
      pitch: endPitch,
      lookAtX: wb.activeSandboxLookAtX,
      lookAtY: wb.activeSandboxLookAtY,
      orthoBlend: 0.42,
      sceneReach: targetSandboxSceneReach3D(),
    });
    const anchorGround = endRig.unprojectPointToGround(
      (center.x - pan3D.x) / wb.zoom,
      (center.y - pan3D.y) / wb.zoom,
    );
    const cards2D = collectDeterministicSceneWorldGeometry({ mode: "2d" })?.nodes ?? [];
    wb.dimensionMorphPlan = buildDimensionMorphPlan({
      zoom: wb.zoom,
      pan2D: into3D ? prevPan : { x: wb.targetPanX, y: wb.targetPanY },
      anchor: { wx: anchorGround.wx, wy: anchorGround.wy, screenX: center.x, screenY: center.y },
      lookAtX: wb.activeSandboxLookAtX,
      lookAtY: wb.activeSandboxLookAtY,
      sceneReach: targetSandboxSceneReach3D(),
      endYaw,
      endPitch,
      cards: cards2D.map((entry) => ({
        key: `${entry.cleanId}::${entry.node.branch_id}`,
        wx: entry.wx,
        wy: entry.wy,
      })),
    });
    if (!into3D) {
      wb.panX = wb.targetPanX;
      wb.panY = wb.targetPanY;
    }
  }
  wb.panVelX = 0;
  wb.panVelY = 0;

  wb.viewDimTransitionState = stepViewDimensionTransition(running, nextMode, 0.0);
  wb.modeMorph = wb.viewDimTransitionState.sandboxMorph;
  if (nextMode === "3d" && wb.dimensionMorphPlan) {
    // The live 3D camera starts overhead; the frame loop drives it from the plan until settled
    const start = resolveDimensionMorphCamera(wb.dimensionMorphPlan, wb.modeMorph);
    wb.cameraYaw = start.yaw;
    wb.cameraPitch = start.pitch;
    wb.activeSandboxCameraRig = start.rig;
    wb.panX = start.panX;
    wb.panY = start.panY;
    wb.targetPanX = start.panX;
    wb.targetPanY = start.panY;
  }
}

export function applyViewPreset(preset: ViewPresetId, announce = true) {
  if (wb.activeCanvasViewId !== "builtin") {
    activateBuiltinCanvasView({ persist: true });
  }
  const prevMode = wb.activeViewMode;
  const prevVolumetric = isVolumetric3DSceneActive();
  wb.activeViewPreset = preset;
  if (isTabletop25DViewPreset(preset)) {
    wb.lastTabletopViewPreset = preset;
  } else if (isVolumetric3DViewPreset(preset)) {
    wb.lastVolumetricViewPreset = preset;
  }
  if (preset === "2d_workflow") {
    wb.activeViewMode = "2d";
    if (typeof document !== "undefined") {
      void callIpc("set_viewport_dimension", { dimension: "2d" });
    }
  } else {
    wb.activeViewMode = "3d";
    if (preset === "3d_iso") {
      wb.targetCameraYaw = -0.14;
      wb.targetCameraPitch = 0.72;
      wb.targetSandboxLookAtZ = 0;
    } else if (preset === "3d_low") {
      wb.targetCameraYaw = 0.22;
      wb.targetCameraPitch = 0.56;
      wb.targetSandboxLookAtZ = 0;
    } else if (preset === "3d_west") {
      wb.targetCameraYaw = -0.32;
      wb.targetCameraPitch = 0.66;
      wb.targetSandboxLookAtZ = 0;
    } else if (preset === "3d_top") {
      wb.targetCameraYaw = 0.0;
      wb.targetCameraPitch = 0.88;
      wb.targetSandboxLookAtZ = 0;
    } else if (preset === "3d_space_iso") {
      wb.targetCameraYaw = -0.28;
      wb.targetCameraPitch = 0.48;
      wb.targetSandboxLookAtZ = 90;
    } else if (preset === "3d_space_horizon") {
      wb.targetCameraYaw = 0.18;
      wb.targetCameraPitch = 0.24;
      wb.targetSandboxLookAtZ = 110;
    } else if (preset === "3d_space_zenith") {
      wb.targetCameraYaw = 0.0;
      wb.targetCameraPitch = 0.92;
      wb.targetSandboxLookAtZ = 60;
    }
    if (typeof document !== "undefined") {
      void callIpc("set_viewport_dimension", { dimension: "3d" });
    }
  }

  const nextVolumetric = isVolumetric3DSceneActive();
  const volumetricChanged = prevVolumetric !== nextVolumetric;

  if (prevMode !== wb.activeViewMode) {
    wb.pluginHost?.emitCameraDimensionChange(wb.activeViewMode);
    beginViewDimensionMorph(prevMode);
    if (volumetricChanged && wb.SNAP && wb.SNAP.scene) {
      scheduleWorkerLayoutAndRoutingSolve({
        mode: wb.activeViewMode,
        onSettled: () => {
          if (wb.SNAP && wb.SNAP.scene) {
            revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.78 });
          }
        },
      });
    }
  } else if (volumetricChanged && wb.SNAP && wb.SNAP.scene) {
    // Switching between 2.5D tabletop and 3D volumetric space automatically elevates/flattens
    // the active semantic layout and smoothly frames the newly arranged scene.
    const workerJob = scheduleWorkerLayoutAndRoutingSolve({
      mode: wb.activeViewMode,
      onSettled: () => {
        if (wb.SNAP && wb.SNAP.scene) {
          revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.78 });
        }
      },
    });
    if (!workerJob.scheduled) {
      revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.78 });
    }
  }

  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.78);
  wakeCanvasFrameLoop();
  saveCanvasViewportStateToStorage();
  syncUnifiedToolbarDropdownUi();
  refreshAllCustomSelects();

  if (announce) {
    const labelMap: Record<ViewPresetId, string> = {
      "2d_workflow": t("view.opt2d"),
      "3d_iso": t("view.opt3dIso"),
      "3d_low": t("view.opt3dLow"),
      "3d_west": t("view.opt3dWest"),
      "3d_top": t("view.opt3dTop"),
      "3d_space_iso": t("view.opt3dSpaceIso"),
      "3d_space_horizon": t("view.opt3dSpaceHorizon"),
      "3d_space_zenith": t("view.opt3dSpaceZenith"),
    };
    showToast(labelMap[preset], "VIEW");
  }
}

export const VIEW_SPACE_CYCLE_ORDER: readonly CanvasSpaceMode[] = ["2d", "2.5d", "3d"];

/** Primary preset cycle order across the three orthogonal canvas spaces (2D -> 2.5D -> 3D). */
export const VIEW_PRESET_CYCLE_ORDER: readonly ViewPresetId[] = [
  "2d_workflow",
  "3d_iso",
  "3d_space_iso",
];

/** Switches to one of the three orthogonal canvas spaces using its remembered camera angle preset. */
export function applyViewSpaceMode(space: CanvasSpaceMode, announce = true): ViewPresetId {
  const targetPreset: ViewPresetId =
    space === "2d"
      ? "2d_workflow"
      : space === "3d"
        ? wb.lastVolumetricViewPreset
        : wb.lastTabletopViewPreset;
  applyViewPreset(targetPreset, announce);
  return targetPreset;
}

export function cycleViewPresetOrMode(): ViewPresetId {
  if (wb.activeCanvasViewId !== "builtin") {
    applyViewPreset(wb.activeViewPreset, true);
    return wb.activeViewPreset;
  }
  const currentSpace = resolveCanvasSpaceMode(wb.activeViewPreset);
  const idx = VIEW_SPACE_CYCLE_ORDER.indexOf(currentSpace);
  const nextSpace = VIEW_SPACE_CYCLE_ORDER[(idx + 1) % VIEW_SPACE_CYCLE_ORDER.length]!;
  return applyViewSpaceMode(nextSpace, true);
}

export function cycleSpatialLayoutAlgorithm(): LayoutAlgorithmId {
  const coreOrder: LayoutAlgorithmId[] = [...SEMANTIC_LAYOUT_ALGORITHMS];
  const pluginOrder = wb.pluginHost ? Array.from(wb.pluginHost.slots.map("canvas.layout").keys()) : [];
  const order: LayoutAlgorithmId[] = [
    ...coreOrder,
    ...pluginOrder.filter((id) => !coreOrder.includes(id)),
  ];
  const normalizedCurrent = normalizeSemanticLayoutAlgo(wb.activeLayoutAlgo);
  const idx = order.indexOf(normalizedCurrent);
  const nextAlgo = order[(idx + 1) % order.length]!;
  setSpatialLayoutAlgorithm(nextAlgo, true);
  return nextAlgo;
}

export function setSpatialLayoutAlgorithm(
  algo: LayoutAlgorithmId,
  announce = true,
): { switched: boolean; resetPositions: boolean; activeAlgo: LayoutAlgorithmId } {
  const requestedVolumetricLegacy = isVolumetric3DLayoutAlgo(algo);
  const normalizedAlgo = requestedVolumetricLegacy ? normalizeSemanticLayoutAlgo(algo) : algo;
  const isReclickActive =
    normalizedAlgo === wb.activeLayoutAlgo && (!requestedVolumetricLegacy || isVolumetric3DSceneActive());
  wb.activeLayoutAlgo = normalizedAlgo;
  if (requestedVolumetricLegacy && !isVolumetric3DSceneActive()) {
    applyViewPreset(wb.lastVolumetricViewPreset, false);
  }
  dialogStore.getState().syncSettingsCanvasPrefs({ layoutAlgo: normalizedAlgo });
  wakeCanvasFrameLoop();

  // Clicking the already-selected layout option resets custom dragged node/territory positions
  if (isReclickActive) {
    resetCustomDraggedPositions(announce);
    if (wb.SNAP && wb.SNAP.scene) {
      revealOnCanvas({ kind: "fit", resetOrbit: false });
    }
    if (typeof document !== "undefined") {
      syncUnifiedToolbarDropdownUi();
      refreshAllCustomSelects();
    }
    return { switched: false, resetPositions: true, activeAlgo: wb.activeLayoutAlgo };
  }

  // Trigger a gentle camera motion pulse and re-fit the newly arranged layout inside the settled viewport
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.75);
  if (wb.SNAP && wb.SNAP.scene) {
    const workerJob = scheduleWorkerLayoutAndRoutingSolve({
      mode: wb.activeViewMode,
      onSettled: () => {
        if (wb.SNAP && wb.SNAP.scene) {
          revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.75 });
        } else {
          wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.75);
        }
        scheduleInactiveViewDimensionPrewarm();
      },
    });
    if (!workerJob.scheduled) {
      revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.75 });
      scheduleInactiveViewDimensionPrewarm();
    } else {
      saveCanvasViewportStateToStorage();
    }
  } else {
    saveCanvasViewportStateToStorage();
    scheduleInactiveViewDimensionPrewarm();
  }
  if (typeof document !== "undefined") {
    syncUnifiedToolbarDropdownUi();
    refreshAllCustomSelects();
    if (announce) {
      showToast(getLayoutDisplayLabel(normalizedAlgo), "LAYOUT");
    }
  }
  return { switched: true, resetPositions: false, activeAlgo: wb.activeLayoutAlgo };
}

const SPACING_I18N_KEY_MAP: Record<TerritoryPaddingMode, string> = {
  compact: "settings.padCompact",
  standard: "settings.padStandard",
  spacious: "settings.padSpacious",
  wide: "settings.padWide",
};

/**
 * Switches the per-project 4-tier node & territory spacing preset (`compact` | `standard` | `spacious` | `wide`).
 * Keeps the current viewport zoom and center anchored so nodes glide smoothly outward/inward in place.
 */
export function setLayoutSpacingPreset(
  preset: TerritoryPaddingMode,
  announce = true,
): { changed: boolean; activePreset: TerritoryPaddingMode } {
  const safePreset: TerritoryPaddingMode = isLayoutSpacingPreset(preset) ? preset : "standard";
  const changed = safePreset !== wb.activeTerritoryPadding;
  wb.activeTerritoryPadding = safePreset;
  dialogStore.getState().syncSettingsCanvasPrefs({ territoryPadding: safePreset });
  wakeCanvasFrameLoop();
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.45);

  if (wb.SNAP && wb.SNAP.scene) {
    const workerJob = scheduleWorkerLayoutAndRoutingSolve({
      mode: wb.activeViewMode,
      paddingPreset: safePreset,
      onSettled: () => {
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.45);
        scheduleInactiveViewDimensionPrewarm();
      },
    });
    if (!workerJob.scheduled) {
      scheduleInactiveViewDimensionPrewarm();
    }
  } else {
    scheduleInactiveViewDimensionPrewarm();
  }
  saveCanvasViewportStateToStorage();

  if (typeof document !== "undefined") {
    syncUnifiedToolbarDropdownUi();
    refreshAllCustomSelects();
    if (announce) {
      showToast(`${t("layout.spacingHeader")}: ${t(SPACING_I18N_KEY_MAP[safePreset])}`, "SPACING");
    }
  }
  return { changed, activePreset: safePreset };
}
