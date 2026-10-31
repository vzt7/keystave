// Theme, view preset and spatial layout actions.
import { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { resetCameraViewAndFit } from "../canvas/cameraFocus.ts";
import { resetCustomDraggedPositions } from "../canvas/customPositions.ts";
import { scheduleInactiveViewDimensionPrewarm } from "../canvas/dimensionPrewarm.ts";
import { computeSceneTargetWorldBounds, resolveSettledCanvasViewportMetrics } from "../canvas/sceneBounds.ts";
import { stepViewDimensionTransition } from "../canvas/viewDimension.ts";
import { saveCanvasViewportStateToStorage } from "../canvas/viewport.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { LayoutAlgorithmId, ViewPresetId } from "../core/types.ts";
import { refreshAllCustomSelects } from "./customSelect.ts";
import {
  getLayoutDisplayLabel,
  getThemeI18nKey,
  syncSettingsSummaryPill,
  syncUnifiedToolbarDropdownUi,
  updateLegendHintText,
} from "./toolbarUi.ts";

export function applyVisualTheme(themeId: string, announce = true) {
  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) themeSelect.value = themeId;
  const settingsThemeSelect = document.getElementById(
    "settings-theme-select",
  ) as HTMLSelectElement | null;
  if (settingsThemeSelect) settingsThemeSelect.value = themeId;
  if (wb.SNAP) {
    wb.SNAP.active_theme_id = themeId;
  }
  if (typeof document !== "undefined") {
    const ideRoot = document.querySelector<HTMLElement>(".keystave-obsidian-ide");
    if (ideRoot) {
      ideRoot.setAttribute("data-theme", themeId);
      ideRoot.setAttribute("data-world-profile", themeId);
    }
    const graphPane = document.getElementById("obsidian-graph-pane");
    if (graphPane) {
      graphPane.setAttribute("data-world-sim", themeId);
    }
  }
  void callIpc("set_visual_theme", { theme_id: themeId });
  syncUnifiedToolbarDropdownUi();
  syncSettingsSummaryPill();
  refreshAllCustomSelects();
  if (announce) {
    showToast(t(getThemeI18nKey(themeId)), "THEME");
  }
}

export function cycleVisualTheme() {
  const order = ["maquette", "glass", "tabletop", "terrain"];
  const cur = wb.SNAP?.active_theme_id || "maquette";
  const idx = order.indexOf(cur);
  const nextTheme = order[(idx + 1) % order.length];
  applyVisualTheme(nextTheme, true);
}


export function applyViewPreset(preset: ViewPresetId, announce = true) {
  const prevMode = wb.activeViewMode;
  wb.activeViewPreset = preset;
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
    } else if (preset === "3d_low") {
      wb.targetCameraYaw = 0.22;
      wb.targetCameraPitch = 0.56;
    } else if (preset === "3d_west") {
      wb.targetCameraYaw = -0.32;
      wb.targetCameraPitch = 0.66;
    } else if (preset === "3d_top") {
      wb.targetCameraYaw = 0.0;
      wb.targetCameraPitch = 0.88;
    }
    if (typeof document !== "undefined") {
      void callIpc("set_viewport_dimension", { dimension: "3d" });
    }
  }

  // Trigger Option C Stage Depth Zoom-Through & Crossfade Transition (`景深缩放穿云过渡`) when switching 2D ⇄ 3D
  if (prevMode !== wb.activeViewMode) {
    wb.pluginHost?.emitCameraDimensionChange(wb.activeViewMode);
    wb.transitionOutgoingPanX = wb.panX;
    wb.transitionOutgoingPanY = wb.panY;
    wb.transitionOutgoingZoom = wb.zoom;
    wb.transitionOutgoingRig = wb.activeSandboxCameraRig;

    if (wb.activeViewMode === "3d") {
      // Enter 3D directly at target azimuth with a subtle vertical depth settle
      wb.cameraYaw = wb.targetCameraYaw;
      wb.cameraPitch = Math.min(0.9, wb.targetCameraPitch + 0.06);
      wb.activeSandboxCameraRig = new KeystaveCameraRig3D({
        yaw: wb.cameraYaw,
        pitch: wb.cameraPitch,
        lookAtX: wb.activeSandboxLookAtX,
        lookAtY: wb.activeSandboxLookAtY,
        orthoBlend: 0.42,
      });
    }

    // Re-anchor pan so the relative scene focus at the viewport center stays locked across 2D ⇄ 3D
    if (wb.SNAP && wb.SNAP.scene) {
      const vp = resolveSettledCanvasViewportMetrics();
      const vw = vp.width > 80 ? vp.width : 1280;
      const vh = vp.unobstructedHeight > 80 ? vp.unobstructedHeight : 800;
      const visCenterX = vw * 0.5;
      const visCenterY = vh * 0.5;
      const aspect = vw / Math.max(1, vh);
      const prevBounds = computeSceneTargetWorldBounds(
        prevMode,
        wb.cameraYaw,
        wb.cameraPitch,
        aspect,
      );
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
      const prevFocusWx = (visCenterX - wb.targetPanX) / wb.targetZoom;
      const prevFocusWy = (visCenterY - wb.targetPanY) / wb.targetZoom;
      const relX = (prevFocusWx - prevBounds.centerX) / prevSpanX;
      const relY = (prevFocusWy - prevBounds.centerY) / prevSpanY;
      const nextFocusWx = nextBounds.centerX + relX * nextSpanX;
      const nextFocusWy = nextBounds.centerY + relY * nextSpanY;
      wb.targetPanX = visCenterX - nextFocusWx * wb.targetZoom;
      wb.targetPanY = visCenterY - nextFocusWy * wb.targetZoom;
      wb.panX = wb.targetPanX;
      wb.panY = wb.targetPanY;
      wb.panVelX = 0;
      wb.panVelY = 0;
    }

    wb.viewDimTransitionState = stepViewDimensionTransition(
      wb.viewDimTransitionState,
      wb.activeViewMode,
      0.0,
      0.3,
    );
    wb.modeMorph = wb.activeViewMode === "3d" ? wb.viewDimTransitionState.toAlpha : 1.0 - wb.viewDimTransitionState.toAlpha;
  }

  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.78);
  saveCanvasViewportStateToStorage();
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  updateLegendHintText();
  refreshAllCustomSelects();

  if (announce) {
    const labelMap: Record<ViewPresetId, string> = {
      "2d_workflow": t("view.opt2d"),
      "3d_iso": t("view.opt3dIso"),
      "3d_low": t("view.opt3dLow"),
      "3d_west": t("view.opt3dWest"),
      "3d_top": t("view.opt3dTop"),
    };
    showToast(labelMap[preset], "VIEW");
  }
}

export const VIEW_PRESET_CYCLE_ORDER: readonly ViewPresetId[] = [
  "2d_workflow",
  "3d_iso",
  "3d_low",
  "3d_west",
  "3d_top",
];

export function cycleViewPresetOrMode(): ViewPresetId {
  const domOrder =
    typeof document !== "undefined"
      ? Array.from(
          document.querySelectorAll<HTMLElement>("#view-mode-droplist-menu [data-view-preset]"),
        )
          .map((el) => el.getAttribute("data-view-preset") as ViewPresetId | null)
          .filter(
            (v): v is ViewPresetId =>
              v === "2d_workflow" ||
              v === "3d_iso" ||
              v === "3d_low" ||
              v === "3d_west" ||
              v === "3d_top",
          )
      : [];
  const order: readonly ViewPresetId[] =
    domOrder.length >= 2 ? domOrder : VIEW_PRESET_CYCLE_ORDER;
  const idx = order.indexOf(wb.activeViewPreset);
  const nextPreset = order[(idx + 1) % order.length];
  applyViewPreset(nextPreset, true);
  return nextPreset;
}

export function cycleSpatialLayoutAlgorithm(): LayoutAlgorithmId {
  const builtinOrder: LayoutAlgorithmId[] = [
    "dag_layered",
    "chronological",
    "radial_hub",
    "compact_matrix",
  ];
  const pluginOrder = wb.pluginHost ? Array.from(wb.pluginHost.slots.map("canvas.layout").keys()) : [];
  const order: LayoutAlgorithmId[] = [
    ...builtinOrder,
    ...pluginOrder.filter((id) => !builtinOrder.includes(id)),
  ];
  const idx = order.indexOf(wb.activeLayoutAlgo);
  const nextAlgo = order[(idx + 1) % order.length];
  setSpatialLayoutAlgorithm(nextAlgo, true);
  return nextAlgo;
}

export function setSpatialLayoutAlgorithm(
  algo: LayoutAlgorithmId,
  announce = true,
): { switched: boolean; resetPositions: boolean; activeAlgo: LayoutAlgorithmId } {
  const isReclickActive = algo === wb.activeLayoutAlgo;
  wb.activeLayoutAlgo = algo;
  if (typeof document !== "undefined") {
    const settingsLayoutSelect = document.getElementById(
      "settings-layout-select",
    ) as HTMLSelectElement | null;
    if (settingsLayoutSelect) settingsLayoutSelect.value = algo;
  }

  // Clicking the already-selected layout option resets custom dragged node/territory positions
  if (isReclickActive) {
    resetCustomDraggedPositions(announce);
    if (wb.SNAP && wb.SNAP.scene) {
      resetCameraViewAndFit(false);
    }
    if (typeof document !== "undefined") {
      syncSettingsSummaryPill();
      syncUnifiedToolbarDropdownUi();
      refreshAllCustomSelects();
    }
    return { switched: false, resetPositions: true, activeAlgo: wb.activeLayoutAlgo };
  }

  // Trigger a gentle camera motion pulse and re-fit the newly arranged layout inside the settled viewport
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.75);
  if (wb.SNAP && wb.SNAP.scene) {
    resetCameraViewAndFit(false);
  } else {
    saveCanvasViewportStateToStorage();
  }
  scheduleInactiveViewDimensionPrewarm();
  if (typeof document !== "undefined") {
    syncSettingsSummaryPill();
    syncUnifiedToolbarDropdownUi();
    refreshAllCustomSelects();
    if (announce) {
      showToast(getLayoutDisplayLabel(algo), "LAYOUT");
    }
  }
  return { switched: true, resetPositions: false, activeAlgo: wb.activeLayoutAlgo };
}
