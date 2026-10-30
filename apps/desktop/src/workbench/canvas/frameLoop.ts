// The canvas requestAnimationFrame loop: camera springs, view transitions and scene rendering.
import {
  KeystaveCameraRig3D,
  stepCriticallyDampedZoomSpring,
  type ZoomDampingSpringState,
} from "../../cameraRig3d.ts";
import { wb } from "../core/state.ts";
import { drawScreenBackdrop, stepThemeTransition } from "./drawPrimitives.ts";
import type { CanvasPointerState } from "./interaction/pointerState.ts";
import { render2DWorkflowScene } from "./render2d.ts";
import { render3DIsometricSandboxScene } from "./render3d.ts";
import { getVisibleCanvasCenterX } from "./sceneBounds.ts";
import { computeZoomThroughLayerTransform, stepViewDimensionTransition } from "./viewDimension.ts";

let offscreenTransitionCanvas: HTMLCanvasElement | null = null;
let offscreenTransitionCtx: CanvasRenderingContext2D | null = null;

/** Starts the requestAnimationFrame loop that advances the camera and renders the 2D / 3D scene. */
export function startCanvasFrameLoop(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  pointer: CanvasPointerState,
) {
  let animTick = 0;
  let lastFrameTimeMs = 0;

  function renderFrame(nowMs = performance.now()) {
    if (wb.systemTrayUiState.runtimeMode === "headless_mcp") {
      lastFrameTimeMs = nowMs;
      requestAnimationFrame(renderFrame);
      return;
    }
    const dt =
      lastFrameTimeMs > 0
        ? Math.max(0.004, Math.min(0.033, (nowMs - lastFrameTimeMs) * 0.001))
        : 1 / 60;
    lastFrameTimeMs = nowMs;
    animTick += dt;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas!.getBoundingClientRect();
    if (
      canvas!.width !== Math.floor(rect.width * dpr) ||
      canvas!.height !== Math.floor(rect.height * dpr)
    ) {
      canvas!.width = Math.floor(rect.width * dpr);
      canvas!.height = Math.floor(rect.height * dpr);
    }

    const w = rect.width;
    const h = rect.height;
    const visCenterX = getVisibleCanvasCenterX(w);
    const visCenterY = h * 0.48;

    // Measure camera velocity before updating spring positions to drive 3D edge & particle reveal/fade
    const panVel = Math.hypot(wb.targetPanX - wb.panX, wb.targetPanY - wb.panY);
    const zoomVel = Math.abs(wb.targetZoom - wb.zoom) * 320;
    const orbitVel =
      (Math.abs(wb.targetCameraYaw - wb.cameraYaw) + Math.abs(wb.targetCameraPitch - wb.cameraPitch)) * 480;
    const instantVel = Math.min(1.0, (panVel + zoomVel + orbitVel) * 0.025);
    wb.cameraMotionEnergy = Math.max(instantVel, wb.cameraMotionEnergy * 0.93);
    if (wb.cameraMotionEnergy < 0.004) {
      wb.cameraMotionEnergy = 0;
    }

    // Step critically-damped log-zoom spring & focal-anchor pan pivot (`ζ = 1.0`, zero cursor drift!)
    const springState: ZoomDampingSpringState = {
      zoom: wb.zoom,
      targetZoom: wb.targetZoom,
      logZoomVelocity: wb.logZoomVelocity,
      panX: wb.panX,
      panY: wb.panY,
      targetPanX: wb.targetPanX,
      targetPanY: wb.targetPanY,
      panVelX: wb.panVelX,
      panVelY: wb.panVelY,
      anchorScreenX: wb.zoomAnchorScreenX,
      anchorScreenY: wb.zoomAnchorScreenY,
      pivotAroundAnchor: wb.zoomPivotAroundCursor,
    };
    const prevZoomBeforeStep = wb.zoom;
    const { isZooming } = stepCriticallyDampedZoomSpring(springState, dt, 14.5, 16.0);
    wb.zoom = springState.zoom;
    wb.logZoomVelocity = springState.logZoomVelocity;
    wb.panX = springState.panX;
    wb.panY = springState.panY;
    wb.targetPanX = springState.targetPanX;
    wb.targetPanY = springState.targetPanY;
    wb.panVelX = springState.panVelX;
    wb.panVelY = springState.panVelY;

    if (isZooming || Math.round(prevZoomBeforeStep * 100) !== Math.round(wb.zoom * 100)) {
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(wb.zoom * 100)}%`;
      }
    }

    // Step camera orbit yaw/pitch and keep the locked 3D pivot (selected node or viewport center) anchored at 0.00px drift
    const prevYaw = wb.cameraYaw;
    const prevPitch = wb.cameraPitch;
    const orbitAlpha = 1 - Math.exp(-10.5 * dt);
    wb.cameraYaw += (wb.targetCameraYaw - wb.cameraYaw) * orbitAlpha;
    wb.cameraPitch += (wb.targetCameraPitch - wb.cameraPitch) * orbitAlpha;

    const nextRig = new KeystaveCameraRig3D({
      yaw: wb.cameraYaw,
      pitch: wb.cameraPitch,
      lookAtX: wb.activeSandboxLookAtX,
      lookAtY: wb.activeSandboxLookAtY,
      orthoBlend: 0.42,
      aspectRatio: w / Math.max(1, h),
    });

    const isOrbitMoving =
      Math.abs(wb.cameraYaw - prevYaw) > 1e-6 || Math.abs(wb.cameraPitch - prevPitch) > 1e-6;
    if (wb.activeViewMode === "3d" && isOrbitMoving && !wb.isCameraResettingOrbit) {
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
        const rawGround = wb.activeSandboxCameraRig.unprojectPointToGround(
          centerCanvasX,
          centerCanvasY,
        );
        const clampedWx = Math.max(
          wb.activeSandboxLookAtX - 1400,
          Math.min(wb.activeSandboxLookAtX + 1400, rawGround.wx),
        );
        const clampedWy = Math.max(
          wb.activeSandboxLookAtY - 1400,
          Math.min(wb.activeSandboxLookAtY + 1400, rawGround.wy),
        );
        const prevProj = wb.activeSandboxCameraRig.projectPoint(clampedWx, clampedWy, 0);
        const nextProj = nextRig.projectPoint(clampedWx, clampedWy, 0);
        const dxScreen = (nextProj.x - prevProj.x) * wb.zoom;
        const dyScreen = (nextProj.y - prevProj.y) * wb.zoom;
        wb.panX -= dxScreen;
        wb.panY -= dyScreen;
        wb.targetPanX -= dxScreen;
        wb.targetPanY -= dyScreen;
      }
    } else if (
      !pointer.isOrbitDragging &&
      Math.abs(wb.targetCameraYaw - wb.cameraYaw) < 1e-4 &&
      Math.abs(wb.targetCameraPitch - wb.cameraPitch) < 1e-4
    ) {
      wb.orbitPivotLock = null;
      wb.isCameraResettingOrbit = false;
    }
    wb.activeSandboxCameraRig = nextRig;

    wb.viewDimTransitionState = stepViewDimensionTransition(
      wb.viewDimTransitionState,
      wb.activeViewMode,
      dt,
      0.3,
    );
    wb.modeMorph =
      wb.activeViewMode === "3d"
        ? wb.viewDimTransitionState.toAlpha
        : 1.0 - wb.viewDimTransitionState.toAlpha;
    wb.lastFrameDt = dt;

    const rawTheme = wb.SNAP?.active_theme_id ?? "maquette";
    const { activeTheme: theme } = stepThemeTransition(rawTheme, dt);

    const renderModeLayerToCtx = (
      targetCtx: CanvasRenderingContext2D,
      mode: "2d" | "3d",
      layerPanX: number,
      layerPanY: number,
      layerZoom: number,
      layerRig: KeystaveCameraRig3D,
    ) => {
      const savedPanX = wb.panX;
      const savedPanY = wb.panY;
      const savedZoom = wb.zoom;
      const savedRig = wb.activeSandboxCameraRig;
      wb.panX = layerPanX;
      wb.panY = layerPanY;
      wb.zoom = layerZoom;
      wb.activeSandboxCameraRig = layerRig;
      try {
        targetCtx.save();
        targetCtx.scale(dpr, dpr);
        drawScreenBackdrop(targetCtx, w, h, theme, mode, animTick);
        targetCtx.save();
        targetCtx.translate(layerPanX, layerPanY);
        targetCtx.scale(layerZoom, layerZoom);
        if (wb.SNAP && wb.SNAP.scene) {
          if (mode === "2d") {
            render2DWorkflowScene(
              targetCtx,
              theme,
              animTick,
              pointer.draggingNode?.nodeId ?? null,
              w,
              h,
              pointer.draggingTerritory?.caseId ?? pointer.draggingSwimlane?.caseId ?? null,
            );
          } else {
            render3DIsometricSandboxScene(
              targetCtx,
              theme,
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
        wb.panX = savedPanX;
        wb.panY = savedPanY;
        wb.zoom = savedZoom;
        wb.activeSandboxCameraRig = savedRig;
      }
    };

    if (
      wb.viewDimTransitionState.isTransitioning &&
      wb.viewDimTransitionState.fromMode !== wb.viewDimTransitionState.toMode
    ) {
      // Option C: Stage Depth Zoom-Through & Crossfade Transition (`景深缩放穿云过渡`)
      const outXf = computeZoomThroughLayerTransform(
        wb.transitionOutgoingPanX,
        wb.transitionOutgoingPanY,
        wb.transitionOutgoingZoom,
        visCenterX,
        visCenterY,
        wb.viewDimTransitionState.fromScale,
      );
      const inXf = computeZoomThroughLayerTransform(
        wb.panX,
        wb.panY,
        wb.zoom,
        visCenterX,
        visCenterY,
        wb.viewDimTransitionState.toScale,
      );

      // 1. Render receding/ascending outgoing dimension layer onto main canvas
      renderModeLayerToCtx(
        ctx!,
        wb.viewDimTransitionState.fromMode,
        outXf.panX,
        outXf.panY,
        outXf.zoom,
        wb.transitionOutgoingRig ?? wb.activeSandboxCameraRig,
      );

      // 2. Render incoming dimension layer onto offscreen buffer and cross-dissolve on top
      if (!offscreenTransitionCanvas && typeof document !== "undefined") {
        offscreenTransitionCanvas = document.createElement("canvas");
        offscreenTransitionCtx = offscreenTransitionCanvas.getContext("2d");
      }
      if (offscreenTransitionCanvas && offscreenTransitionCtx) {
        const pxW = canvas!.width || Math.round(w * dpr);
        const pxH = canvas!.height || Math.round(h * dpr);
        if (
          offscreenTransitionCanvas.width !== pxW ||
          offscreenTransitionCanvas.height !== pxH
        ) {
          offscreenTransitionCanvas.width = pxW;
          offscreenTransitionCanvas.height = pxH;
        }
        offscreenTransitionCtx.setTransform(1, 0, 0, 1, 0, 0);
        offscreenTransitionCtx.clearRect(0, 0, pxW, pxH);
        renderModeLayerToCtx(
          offscreenTransitionCtx,
          wb.viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          wb.activeSandboxCameraRig,
        );

        ctx!.save();
        ctx!.setTransform(1, 0, 0, 1, 0, 0);
        ctx!.globalAlpha = wb.viewDimTransitionState.toAlpha;
        ctx!.drawImage(offscreenTransitionCanvas, 0, 0);
        ctx!.restore();
      } else {
        renderModeLayerToCtx(
          ctx!,
          wb.viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          wb.activeSandboxCameraRig,
        );
      }

      // 3. Subtle radial atmospheric cloud/depth sheen (`穿云景深雾化光晕`) at peak zoom-through
      if (wb.viewDimTransitionState.cloudVeilAlpha > 0.005) {
        ctx!.save();
        ctx!.scale(dpr, dpr);
        const veilR = Math.hypot(w, h) * 0.62;
        const grad = ctx!.createRadialGradient(
          visCenterX,
          visCenterY,
          veilR * 0.08,
          visCenterX,
          visCenterY,
          veilR,
        );
        const veilA = wb.viewDimTransitionState.cloudVeilAlpha;
        grad.addColorStop(0.0, `rgba(129, 140, 248, ${(veilA * 0.45).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(56, 189, 248, ${(veilA * 0.22).toFixed(3)})`);
        grad.addColorStop(1.0, `rgba(9, 11, 18, ${(veilA * 0.85).toFixed(3)})`);
        ctx!.fillStyle = grad;
        ctx!.fillRect(0, 0, w, h);
        ctx!.restore();
      }
    } else {
      renderModeLayerToCtx(ctx!, wb.activeViewMode, wb.panX, wb.panY, wb.zoom, wb.activeSandboxCameraRig);
    }
    requestAnimationFrame(renderFrame);
  }

  requestAnimationFrame(renderFrame);
}
