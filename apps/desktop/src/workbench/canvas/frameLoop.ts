// The canvas requestAnimationFrame loop: camera springs, view transitions and scene rendering.
import {
  formatCanvasZoom,
  KeystaveCameraRig3D,
  stepCriticallyDampedZoomSpring,
  type ZoomDampingSpringState,
} from "../../cameraRig3d.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import { getEntityAvatarStoreVersion } from "../sidebar/entityAvatarStore.ts";
import { hasActiveCausalWave } from "./causalWave.ts";
import { resolveDimensionMorphCamera } from "./dimensionMorph.ts";
import { drawScreenBackdrop } from "./drawPrimitives.ts";
import { beginEntityAvatarBitmapFrame } from "./entityAvatarBitmapCache.ts";
import { sharedCanvasHdrBloomPass } from "./gl/bloomPass.ts";
import { getActiveCanvasGlRuntime, registerGlContextLifecycleListener } from "./gl/glContext.ts";
import {
  isThemeCrossDissolveActive,
  sharedCanvasTransitionPass,
} from "./gl/transitionPass.ts";
import { CanvasIdleFrameController, subscribeCanvasWake } from "./idleThrottle.ts";
import { syncCanvasHoverTooltip } from "./interaction/pointerHover.ts";
import type { CanvasPointerState } from "./interaction/pointerState.ts";
import { hasActiveNodeTemporalTransitions } from "./nodeTemporal.ts";
import { render2DWorkflowScene } from "./render2d.ts";
import { render3DIsometricSandboxScene } from "./render3d.ts";
import {
  abortIncompleteFrame,
  beginFrame,
  discardGpuContext,
  endFrame,
  isFrameProfilerEnabled,
  markFramePhase,
} from "./perf/frameProfiler.ts";
import { liveSandboxSceneReach3D } from "./sandboxProjection.ts";
import { tickPerfHudIfMounted } from "./perf/perfHud.ts";
import {
  getCachedCanvasBoundingRect,
  getVisibleCanvasCenterX,
  observeCanvasBoundingRect,
} from "./sceneBounds.ts";
import { type FrameTheme, resolveFrameTheme, stepFrameTheme } from "./theme/frameTheme.ts";
import { DEFAULT_CANVAS_THEME_ID } from "./theme/themeRegistry.ts";
import { stepViewDimensionTransition } from "./viewDimension.ts";

registerGlContextLifecycleListener({ onLost: discardGpuContext });

const reusableSpringState: ZoomDampingSpringState = {
  zoom: 0.92,
  targetZoom: 0.92,
  logZoomVelocity: 0,
  panX: 54,
  panY: 38,
  targetPanX: 54,
  targetPanY: 38,
  panVelX: 0,
  panVelY: 0,
  anchorScreenX: 640,
  anchorScreenY: 400,
  pivotAroundAnchor: true,
};

/**
 * The GL scene transition has two render targets and one Canvas2D overlay. Keep the overlay
 * layers in the same source-over proportions as the FBO dissolve, and clear it only before the
 * outgoing layer. Canvas2D fallback owns a separate temporary canvas, so the transition pass
 * applies its own alpha there.
 */
export function resolveTransitionOverlayLayers(alpha: number, directGl: boolean): {
  fromAlpha: number;
  toAlpha: number;
  clearFrom: boolean;
  clearTo: boolean;
} {
  const clamped = Math.max(0, Math.min(1, alpha));
  return directGl
    ? { fromAlpha: 1 - clamped, toAlpha: clamped, clearFrom: true, clearTo: false }
    : { fromAlpha: 1, toAlpha: 1, clearFrom: true, clearTo: true };
}

/** Clears cached canvas hit-test arrays (used between frames and when suspending the built-in canvas). */
export function clearRenderedCanvasHitBoxes() {
  wb.renderedNodeHitBoxes.length = 0;
  wb.renderedSourceChipHitBoxes.length = 0;
  wb.renderedWhatIfChipHitBoxes.length = 0;
  wb.renderedPluginChipHitBoxes.length = 0;
  wb.renderedCardRelationHitBoxes.length = 0;
  wb.renderedCardEntityHitBoxes.length = 0;
  wb.renderedCardTooltipHitBoxes.length = 0;
  wb.renderedEdgeBundleBadgeHitBoxes.length = 0;
  wb.renderedSwimlaneHeaderHitBoxes.length = 0;
  wb.renderedTerritoryHitBoxes.length = 0;
}

/** Starts the requestAnimationFrame loop that advances the camera and renders the 2D / 3D scene. */
export function startCanvasFrameLoop(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  pointer: CanvasPointerState,
) {
  let lastReadoutZoom = 0;
  let animTick = 0;
  let lastFrameTimeMs = 0;
  let rafId: number | null = null;
  let inRenderFrame = false;
  let wokenDuringFrame = false;
  const idleController = new CanvasIdleFrameController();
  observeCanvasBoundingRect(canvas);

  function buildCanvasIdleStateDigest(rectW: number, rectH: number, dpr: number): string {
    const snap = wb.SNAP;
    const rev = snap?.revisions;
    return [
      snap?.active_project_id ?? "",
      rev?.scene ?? 0,
      rev?.files ?? 0,
      rev?.config ?? 0,
      snap?.active_theme_id ?? "",
      snap?.active_branch_id ?? "",
      snap?.scrubber_timestamp ?? "",
      snap?.highlighted_entity ?? "",
      snap?.active_file_path ?? "",
      getEntityAvatarStoreVersion(),
      wb.activeViewMode,
      wb.activeViewPreset,
      wb.activeLayoutAlgo,
      wb.activeTerritoryPadding,
      wb.layoutSolveGeneration,
      wb.canvasScope,
      wb.focusedNodeKey ?? "",
      wb.selectedNodeIds.size,
      wb.pinnedDetailNodeIds.size,
      wb.hoveredNodeId ?? "",
      wb.hoveredTerritoryId ?? "",
      wb.hoveredTerritoryHeaderId ?? "",
      wb.hoveredEntityName ?? "",
      wb.hoveredEdgeBundleKey ?? "",
      wb.hoveredCardTooltipKey ?? "",
      wb.hoveredSourceChipKey ?? "",
      wb.hoveredWhatIfChipKey ?? "",
      wb.hoveredPluginChipKey ?? "",
      wb.hoveredCardRelationKey ?? "",
      wb.hoveredCardEntityChipKey ?? "",
      Math.round(rectW),
      Math.round(rectH),
      dpr,
    ].join("|");
  }

  const scheduleNextFrame = () => {
    if (inRenderFrame) {
      wokenDuringFrame = true;
      return;
    }
    if (rafId !== null) return;
    rafId = requestAnimationFrame(renderFrame);
  };

  const finishFrame = (keepRunning: boolean) => {
    inRenderFrame = false;
    if (keepRunning || wokenDuringFrame) {
      wokenDuringFrame = false;
      scheduleNextFrame();
    }
  };

  subscribeCanvasWake(() => {
    scheduleNextFrame();
  });

  function renderFrame(nowMs = performance.now()) {
    const perfProfilerActive = isFrameProfilerEnabled();
    const callbackEntryMs = perfProfilerActive ? performance.now() : 0;
    rafId = null;
    inRenderFrame = true;
    wokenDuringFrame = false;
    let keepRunning = false;
    try {
      if (
        wb.systemTrayUiState.runtimeMode === "headless_mcp" ||
        wb.activeCanvasViewId !== "builtin"
      ) {
        lastFrameTimeMs = 0;
        return;
      }
      const dt =
        lastFrameTimeMs > 0
          ? Math.max(0.004, Math.min(0.033, (nowMs - lastFrameTimeMs) * 0.001))
          : 1 / 60;
      lastFrameTimeMs = nowMs;

      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const rect = getCachedCanvasBoundingRect(canvas);
      const isHiddenOrCollapsed =
        (typeof document !== "undefined" && document.hidden) ||
        (wb.activeStageMode === "preview" && wb.drawerTransitionHoldUntilMs <= nowMs) ||
        rect.width < 2 ||
        rect.height < 2;

      const panPending =
        Math.abs(wb.targetPanX - wb.panX) > 0.05 ||
        Math.abs(wb.targetPanY - wb.panY) > 0.05 ||
        Math.abs(wb.panVelX) > 0.05 ||
        Math.abs(wb.panVelY) > 0.05;
      const zoomPending =
        wb.targetZoom !== wb.zoom || wb.logZoomVelocity !== 0;
      const orbitPending =
        Math.abs(wb.targetCameraYaw - wb.cameraYaw) > 1e-4 ||
        Math.abs(wb.targetCameraPitch - wb.cameraPitch) > 1e-4;
      const volTargetCheck = isVolumetric3DSceneActive() ? 1.0 : 0.0;
      const volPending =
        Math.abs(volTargetCheck - wb.volumetric3DMix) > 1e-4 ||
        Math.abs(wb.targetSandboxLookAtZ - wb.activeSandboxLookAtZ) > 1e-4 ||
        Math.abs(wb.targetSandboxSceneReach3D - wb.activeSandboxSceneReach3D) > 0.5;
      const isAnyDragActive =
        pointer.isDragging ||
        pointer.isOrbitDragging ||
        Boolean(pointer.draggingNode) ||
        Boolean(pointer.draggingTerritory) ||
        Boolean(pointer.draggingSwimlane);
      const waveNowSec = nowMs * 0.001;

      const isInteractingOrAnimating =
        isAnyDragActive ||
        panPending ||
        zoomPending ||
        orbitPending ||
        volPending ||
        wb.cameraMotionEnergy > 0 ||
        wb.hasPendingLayoutLerp ||
        wb.cameraTimelineLeadSec > 0 ||
        wb.viewDimTransitionState.isTransitioning ||
        wb.themeTransitionMix < 0.999 ||
        wb.drawerTransitionHoldUntilMs > nowMs ||
        wb.timelinePlaying ||
        wb.pendingScrubberTimestamp !== undefined ||
        hasActiveCausalWave(waveNowSec) ||
        hasActiveNodeTemporalTransitions(wb.nodeTemporalStateMap);

      const hasAmbientAnimation =
        pointer.isPointerOnCanvas &&
        (wb.hoveredNodeId !== null ||
          wb.hoveredEdgeBundleKey !== null ||
          wb.hoveredTerritoryHeaderId !== null);

      const elapsedAnimDt = idleController.getElapsedSinceLastRenderSec(nowMs, dt);
      const cadence = idleController.evaluate({
        nowMs,
        stateDigest: buildCanvasIdleStateDigest(rect.width, rect.height, dpr),
        isHiddenOrCollapsed,
        isInteractingOrAnimating,
        hasAmbientAnimation,
        forceFullRate: perfProfilerActive,
      });
      if (!cadence.shouldRender) {
        if (!cadence.shouldScheduleNextFrame) {
          lastFrameTimeMs = 0;
        }
        keepRunning = cadence.shouldScheduleNextFrame;
        return;
      }

      // Advance animTick by real elapsed wall time (<=120ms) so liquid pulses stay true-speed at 15fps ambient
      animTick += cadence.mode === "ambient" ? elapsedAnimDt : dt;
      const glRuntime = getActiveCanvasGlRuntime();
      beginFrame(nowMs, callbackEntryMs, glRuntime);
    if (glRuntime) {
      glRuntime.syncCanvasDimensions(rect.width * dpr, rect.height * dpr, dpr);
    } else {
      beginEntityAvatarBitmapFrame();
      const pxW = Math.max(1, Math.round(rect.width * dpr));
      const pxH = Math.max(1, Math.round(rect.height * dpr));
      if (canvas!.width !== pxW || canvas!.height !== pxH) {
        canvas!.width = pxW;
        canvas!.height = pxH;
      }
      if (canvas!.style) {
        const cssW = `${pxW / dpr}px`;
        const cssH = `${pxH / dpr}px`;
        if (canvas!.style.width !== cssW) canvas!.style.width = cssW;
        if (canvas!.style.height !== cssH) canvas!.style.height = cssH;
      }
    }

    const w = (canvas!.width || Math.round(rect.width * dpr)) / dpr;
    const h = (canvas!.height || Math.round(rect.height * dpr)) / dpr;
    const visCenterX = getVisibleCanvasCenterX(w);
    const visCenterY = h * 0.48;

    // Measure camera velocity before updating spring positions to drive 3D edge & particle reveal/fade
    const panVel = Math.hypot(wb.targetPanX - wb.panX, wb.targetPanY - wb.panY);
    const zoomVel = Math.abs(wb.targetZoom - wb.zoom) / Math.max(wb.targetZoom, wb.zoom) * 320;
    const orbitVel =
      (Math.abs(wb.targetCameraYaw - wb.cameraYaw) + Math.abs(wb.targetCameraPitch - wb.cameraPitch)) * 480;
    const instantVel = Math.min(1.0, (panVel + zoomVel + orbitVel) * 0.025);
    // Selection also raises motion energy. Only actual navigation lowers render detail.
    wb.cameraIsMoving = instantVel > 0.006 || pointer.isOrbitDragging ||
      (pointer.isDragging && pointer.dragMoved);
    wb.cameraMotionEnergy = Math.max(instantVel, wb.cameraMotionEnergy * 0.93);
    if (wb.cameraMotionEnergy < 0.004) {
      wb.cameraMotionEnergy = 0;
    }

    // Step critically-damped log-zoom spring & focal-anchor pan pivot (`ζ = 1.0`, zero cursor drift!)
    const springState = reusableSpringState;
    springState.zoom = wb.zoom;
    springState.targetZoom = wb.targetZoom;
    springState.logZoomVelocity = wb.logZoomVelocity;
    springState.panX = wb.panX;
    springState.panY = wb.panY;
    springState.targetPanX = wb.targetPanX;
    springState.targetPanY = wb.targetPanY;
    springState.panVelX = wb.panVelX;
    springState.panVelY = wb.panVelY;
    springState.anchorScreenX = wb.zoomAnchorScreenX;
    springState.anchorScreenY = wb.zoomAnchorScreenY;
    springState.pivotAroundAnchor = wb.zoomPivotAroundCursor;
    if (wb.zoomPivotAroundCursor) {
      wb.cameraTimelineLeadSec = 0;
    } else if (wb.cameraTimelineLeadSec > 0) {
      wb.cameraTimelineLeadSec = Math.max(0, wb.cameraTimelineLeadSec - dt);
    }
    const timelineOmegaScale = Math.max(0.28, Math.min(2.0, wb.cameraTimelineOmegaScale || 1.0));
    const glideOmega = 7.8 * timelineOmegaScale;
    const zoomOmega = wb.cameraTimelineLeadSec > 0 ? glideOmega : 14.5;
    const panOmega = wb.cameraTimelineLeadSec > 0 ? glideOmega : 16.0;
    // The morph owns the visible camera. Keep any newly requested destination
    // (e.g. the worker's final layout fit) for the spring after the tilt.
    if (!wb.dimensionMorphPlan) stepCriticallyDampedZoomSpring(springState, dt, zoomOmega, panOmega);
    wb.zoom = springState.zoom;
    wb.logZoomVelocity = springState.logZoomVelocity;
    wb.panX = springState.panX;
    wb.panY = springState.panY;
    wb.targetPanX = springState.targetPanX;
    wb.targetPanY = springState.targetPanY;
    wb.panVelX = springState.panVelX;
    wb.panVelY = springState.panVelY;

    // While a 2D <-> 3D morph runs, its plan owns the 3D camera (overhead -> 3D pose, anchor pinned)
    wb.viewDimTransitionState = stepViewDimensionTransition(
      wb.viewDimTransitionState,
      wb.activeViewMode,
      dt,
    );
    const dimTransition = wb.viewDimTransitionState;
    wb.modeMorph = dimTransition.sandboxMorph;
    if (!dimTransition.isTransitioning) {
      wb.dimensionMorphPlan = null;
    }
    const morphPlan = wb.dimensionMorphPlan;
    const morphCamera = morphPlan
      ? resolveDimensionMorphCamera(morphPlan, dimTransition.sandboxMorph, w / Math.max(1, h))
      : null;
    const isMorphDrivingCamera = morphCamera !== null && wb.activeViewMode === "3d";
    if (isMorphDrivingCamera) {
      wb.zoom = morphCamera.zoom;
      wb.logZoomVelocity = 0;
      wb.panX = morphCamera.panX;
      wb.panY = morphCamera.panY;
      wb.panVelX = 0;
      wb.panVelY = 0;
    }

    if (lastReadoutZoom !== wb.zoom) {
      const label = formatCanvasZoom(wb.zoom);
      const readout = document.getElementById("canvas-zoom-label");
      if (readout && readout.textContent !== label) readout.textContent = label;
      lastReadoutZoom = wb.zoom;
    }

    // Step camera orbit yaw/pitch and keep the locked 3D pivot (selected node or viewport center) anchored at 0.00px drift
    const prevYaw = wb.cameraYaw;
    const prevPitch = wb.cameraPitch;
    const orbitAlpha = 1 - Math.exp(-10.5 * dt);
    const volActive = isVolumetric3DSceneActive();
    const targetVolMix = volActive ? 1.0 : 0.0;
    wb.volumetric3DMix += (targetVolMix - wb.volumetric3DMix) * orbitAlpha;
    if (Math.abs(targetVolMix - wb.volumetric3DMix) < 1e-4) {
      wb.volumetric3DMix = targetVolMix;
    }
    wb.activeSandboxLookAtZ += (wb.targetSandboxLookAtZ - wb.activeSandboxLookAtZ) * orbitAlpha;
    if (Math.abs(wb.targetSandboxLookAtZ - wb.activeSandboxLookAtZ) < 1e-4) {
      wb.activeSandboxLookAtZ = wb.targetSandboxLookAtZ;
    }
    wb.activeSandboxSceneReach3D +=
      (wb.targetSandboxSceneReach3D - wb.activeSandboxSceneReach3D) * orbitAlpha;
    if (Math.abs(wb.targetSandboxSceneReach3D - wb.activeSandboxSceneReach3D) < 0.5) {
      wb.activeSandboxSceneReach3D = wb.targetSandboxSceneReach3D;
    }
    if (isMorphDrivingCamera) {
      wb.cameraYaw = morphCamera.yaw;
      wb.cameraPitch = morphCamera.pitch;
    } else {
      wb.cameraYaw += (wb.targetCameraYaw - wb.cameraYaw) * orbitAlpha;
      wb.cameraPitch += (wb.targetCameraPitch - wb.cameraPitch) * orbitAlpha;
      if (
        !pointer.isOrbitDragging &&
        Math.abs(wb.targetCameraYaw - wb.cameraYaw) < 1e-4 &&
        Math.abs(wb.targetCameraPitch - wb.cameraPitch) < 1e-4
      ) {
        wb.cameraYaw = wb.targetCameraYaw;
        wb.cameraPitch = wb.targetCameraPitch;
      }
    }

    const nextRig = isMorphDrivingCamera
      ? morphCamera.rig
      : new KeystaveCameraRig3D({
          yaw: wb.cameraYaw,
          pitch: wb.cameraPitch,
          lookAtX: wb.activeSandboxLookAtX,
          lookAtY: wb.activeSandboxLookAtY,
          lookAtZ: wb.activeSandboxLookAtZ,
          orthoBlend: 0.42 - wb.volumetric3DMix * 0.24,
          sceneReach: liveSandboxSceneReach3D(),
          aspectRatio: w / Math.max(1, h),
          allowVolumetricPitch: volActive || wb.volumetric3DMix > 0.02,
        });

    const isOrbitMoving =
      Math.abs(wb.cameraYaw - prevYaw) > 1e-6 || Math.abs(wb.cameraPitch - prevPitch) > 1e-6;
    if (isMorphDrivingCamera) {
      wb.orbitPivotLock = null;
    } else if (
      wb.activeViewMode === "3d" &&
      isOrbitMoving &&
      !wb.isCameraResettingOrbit &&
      !(pointer.isDragging && pointer.dragMoved)
    ) {
      if (wb.orbitPivotLock) {
        const nextProj = nextRig.projectPoint(
          wb.orbitPivotLock.wx,
          wb.orbitPivotLock.wy,
          wb.orbitPivotLock.wz,
        );
        wb.panX = wb.orbitPivotLock.anchorScreenX - nextProj.x * wb.zoom;
        wb.panY = wb.orbitPivotLock.anchorScreenY - nextProj.y * wb.zoom;
        wb.targetPanX = wb.panX;
        wb.targetPanY = wb.panY;
        wb.panVelX = 0;
        wb.panVelY = 0;
      } else {
        const centerCanvasX = (visCenterX - wb.panX) / wb.zoom;
        const centerCanvasY = (visCenterY - wb.panY) / wb.zoom;
        const pivot = wb.activeSandboxCameraRig.unprojectOrbitPivot(
          centerCanvasX,
          centerCanvasY,
          wb.activeSandboxLookAtZ,
        );
        const prevProj = wb.activeSandboxCameraRig.projectPoint(pivot.wx, pivot.wy, pivot.wz);
        const nextProj = nextRig.projectPoint(pivot.wx, pivot.wy, pivot.wz);
        const dxScreen = (nextProj.x - prevProj.x) * wb.zoom;
        const dyScreen = (nextProj.y - prevProj.y) * wb.zoom;
        wb.panX -= dxScreen;
        wb.panY -= dyScreen;
        wb.targetPanX -= dxScreen;
        wb.targetPanY -= dyScreen;
      }
    }
    if (
      !pointer.isOrbitDragging &&
      Math.abs(wb.targetCameraYaw - wb.cameraYaw) < 1e-4 &&
      Math.abs(wb.targetCameraPitch - wb.cameraPitch) < 1e-4
    ) {
      wb.orbitPivotLock = null;
      wb.isCameraResettingOrbit = false;
    }
    wb.activeSandboxCameraRig = nextRig;
    wb.lastFrameDt = dt;
    wb.hasPendingLayoutLerp = false;

    const frameTheme = stepFrameTheme(wb.SNAP?.active_theme_id ?? DEFAULT_CANVAS_THEME_ID, dt);
    if (frameTheme.mix < 0.999) {
      idleController.wake(nowMs);
    }

    const renderModeLayerToCtx = (
      targetCtx: CanvasRenderingContext2D,
      mode: "2d" | "3d",
      layerPanX: number,
      layerPanY: number,
      layerZoom: number,
      layerRig: KeystaveCameraRig3D,
      layerTheme: FrameTheme = frameTheme,
      overlay: { alpha?: number; clear?: boolean } = {},
    ) => {
      // Rendering a morph layer temporarily swaps the world transform. Keep the full layer
      // camera bundle intact so an exception or a second FBO pass cannot leak its pose forward.
      const savedLayerCameraState = {
        panX: wb.panX,
        panY: wb.panY,
        zoom: wb.zoom,
        rig: wb.activeSandboxCameraRig,
        dimensionMorphFrame: wb.dimensionMorphFrame,
      };
      wb.panX = layerPanX;
      wb.panY = layerPanY;
      wb.zoom = layerZoom;
      wb.activeSandboxCameraRig = layerRig;
      wb.dimensionMorphFrame =
        mode === "3d" && morphPlan
          ? { planNodePositions: morphPlan.planNodePositions, mix: dimTransition.sandboxMorph }
          : null;
      const glFor2dHdr = mode === "2d" ? (getActiveCanvasGlRuntime()?.getGlContext() ?? null) : null;
      if (glFor2dHdr && wb.SNAP && wb.SNAP.scene) {
        sharedCanvasHdrBloomPass.beginHdrScene(
          glFor2dHdr,
          targetCtx.canvas.width || Math.round(w * dpr),
          targetCtx.canvas.height || Math.round(h * dpr),
        );
      }
      try {
        targetCtx.save();
        if (overlay.alpha !== undefined) {
          targetCtx.globalAlpha = Math.max(0, Math.min(1, overlay.alpha));
        }
        targetCtx.scale(dpr, dpr);
        drawScreenBackdrop(targetCtx, w, h, layerTheme, mode, animTick, {
          clearOverlay: overlay.clear,
        });
        markFramePhase("gpuBase");
        targetCtx.save();
        targetCtx.translate(layerPanX, layerPanY);
        targetCtx.scale(layerZoom, layerZoom);
        if (wb.SNAP && wb.SNAP.scene) {
          if (mode === "2d") {
            render2DWorkflowScene(
              targetCtx,
              layerTheme,
              animTick,
              pointer.draggingNode?.nodeId ?? null,
              w,
              h,
              pointer.draggingTerritory?.caseId ?? pointer.draggingSwimlane?.caseId ?? null,
            );
          } else {
            render3DIsometricSandboxScene(
              targetCtx,
              layerTheme,
              animTick,
              w,
              h,
              pointer.draggingNode?.nodeId ?? null,
              pointer.draggingTerritory?.caseId ?? pointer.draggingSwimlane?.caseId ?? null,
            );
          }
        }
        targetCtx.restore();
        targetCtx.restore();
      } finally {
        if (glFor2dHdr) {
          sharedCanvasHdrBloomPass.abortIfActive(glFor2dHdr);
        }
        wb.panX = savedLayerCameraState.panX;
        wb.panY = savedLayerCameraState.panY;
        wb.zoom = savedLayerCameraState.zoom;
        wb.activeSandboxCameraRig = savedLayerCameraState.rig;
        wb.dimensionMorphFrame = savedLayerCameraState.dimensionMorphFrame;
      }
    };

    // The layer of the active mode renders from the live camera; the other one from the morph plan
    const renderTransitionLayer = (
      targetCtx: CanvasRenderingContext2D,
      mode: "2d" | "3d",
      layerTheme: FrameTheme = frameTheme,
      overlay: { alpha?: number; clear?: boolean } = {},
    ) => {
      if (mode === wb.activeViewMode || !morphPlan) {
        renderModeLayerToCtx(
          targetCtx,
          mode,
          wb.panX,
          wb.panY,
          wb.zoom,
          wb.activeSandboxCameraRig,
          layerTheme,
          overlay,
        );
      } else if (mode === "3d" && morphCamera) {
        renderModeLayerToCtx(
          targetCtx,
          mode,
          morphCamera.panX,
          morphCamera.panY,
          morphCamera.zoom,
          morphCamera.rig,
          layerTheme,
          overlay,
        );
      } else {
        renderModeLayerToCtx(
          targetCtx,
          mode,
          morphPlan.pan2D.x,
          morphPlan.pan2D.y,
          morphPlan.zoom,
          wb.activeSandboxCameraRig,
          layerTheme,
          overlay,
        );
      }
    };

    const pxW = canvas!.width || Math.round(w * dpr);
    const pxH = canvas!.height || Math.round(h * dpr);
    const isDimensionMorphing =
      dimTransition.isTransitioning && dimTransition.fromMode !== dimTransition.toMode;
    if (isDimensionMorphing && dimTransition.toAlpha >= 0.999) {
      // Past the dissolve the incoming layer covers the outgoing one
      renderTransitionLayer(ctx!, dimTransition.toMode);
    } else if (isDimensionMorphing && dimTransition.toAlpha <= 0.001) {
      // Before the dissolve only the outgoing layer is visible; it belongs to the inactive mode,
      // so its hit boxes would not match the live camera: keep the board inert until the dissolve
      renderTransitionLayer(ctx!, dimTransition.fromMode);
      clearRenderedCanvasHitBoxes();
    } else if (isDimensionMorphing) {
      // Dissolve with subtle 2D <-> 3D extrusion perspective warp: outgoing and incoming scenes render into FBOs
      const extrusionDir = dimTransition.toMode === "3d" ? 1.0 : -1.0;
      const transitionUsesGl = Boolean(glRuntime?.isGlActive());
      const overlayLayers = resolveTransitionOverlayLayers(dimTransition.toAlpha, transitionUsesGl);
      sharedCanvasTransitionPass.renderCrossDissolveTransition({
        ctx: ctx!,
        pixelWidth: pxW,
        pixelHeight: pxH,
        alpha: dimTransition.toAlpha,
        perspectiveWarp: extrusionDir,
        renderFrom: (targetCtx) =>
          renderTransitionLayer(
            targetCtx,
            dimTransition.fromMode,
            frameTheme,
            transitionUsesGl
              ? { alpha: overlayLayers.fromAlpha, clear: overlayLayers.clearFrom }
              : undefined,
          ),
        renderTo: (targetCtx) =>
          renderTransitionLayer(
            targetCtx,
            dimTransition.toMode,
            frameTheme,
            transitionUsesGl
              ? { alpha: overlayLayers.toAlpha, clear: overlayLayers.clearTo }
              : undefined,
          ),
      });
    } else if (glRuntime?.isGlActive() && isThemeCrossDissolveActive(frameTheme)) {
      const fromTheme = resolveFrameTheme(frameTheme.previous.id, frameTheme.previous.id, 1.0);
      const toTheme = resolveFrameTheme(frameTheme.theme.id, frameTheme.theme.id, 1.0);
      const smoothMix = frameTheme.mix * frameTheme.mix * (3 - 2 * frameTheme.mix);
      const transitionUsesGl = Boolean(glRuntime?.isGlActive());
      const overlayLayers = resolveTransitionOverlayLayers(smoothMix, transitionUsesGl);
      sharedCanvasTransitionPass.renderCrossDissolveTransition({
        ctx: ctx!,
        pixelWidth: pxW,
        pixelHeight: pxH,
        alpha: smoothMix,
        renderFrom: (targetCtx) =>
          renderModeLayerToCtx(
            targetCtx,
            wb.activeViewMode,
            wb.panX,
            wb.panY,
            wb.zoom,
            wb.activeSandboxCameraRig,
            fromTheme,
            transitionUsesGl
              ? { alpha: overlayLayers.fromAlpha, clear: overlayLayers.clearFrom }
              : undefined,
          ),
        renderTo: (targetCtx) =>
          renderModeLayerToCtx(
            targetCtx,
            wb.activeViewMode,
            wb.panX,
            wb.panY,
            wb.zoom,
            wb.activeSandboxCameraRig,
            toTheme,
            transitionUsesGl
              ? { alpha: overlayLayers.toAlpha, clear: overlayLayers.clearTo }
              : undefined,
          ),
      });
    } else {
      renderModeLayerToCtx(ctx!, wb.activeViewMode, wb.panX, wb.panY, wb.zoom, wb.activeSandboxCameraRig);
    }
      if (pointer.isPointerOnCanvas && (wb.hoveredNodeId !== null || wb.hoveredCardTooltipKey !== null)) {
        syncCanvasHoverTooltip(canvas!, pointer, rect);
      }
      endFrame();
      tickPerfHudIfMounted(nowMs);
      keepRunning =
        cadence.shouldScheduleNextFrame || wb.hasPendingLayoutLerp || frameTheme.mix < 0.999;
    } finally {
      if (perfProfilerActive) abortIncompleteFrame();
      finishFrame(keepRunning);
    }
  }

  scheduleNextFrame();
}
