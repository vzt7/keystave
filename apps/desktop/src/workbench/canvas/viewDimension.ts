// 2D <-> 3D view-dimension transition metrics (pure).


 // Smooth 0.0 (2D Workflow UX) <-> 1.0 (3D Low-Poly Sandbox)

export interface ViewDimensionTransitionState {
  fromMode: "2d" | "3d";
  toMode: "2d" | "3d";
  /** Normalized transition progress in `[0.0 .. 1.0]` (`1.0` = settled) */
  progress: number;
  isTransitioning: boolean;
  /** Outgoing layer depth scale around viewport center (`2D->3D` recedes `1.0 -> 0.925`; `3D->2D` expands `1.0 -> 1.075`) */
  fromScale: number;
  /** Incoming layer depth scale around viewport center (`2D->3D` descends `1.075 -> 1.0`; `3D->2D` rises `0.925 -> 1.0`) */
  toScale: number;
  /** Outgoing layer opacity `[1.0 -> 0.0]` */
  fromAlpha: number;
  /** Incoming layer opacity `[0.0 -> 1.0]` */
  toAlpha: number;
  /** Mid-transition atmospheric cloud/depth sheen intensity `[0.0 -> 0.14 -> 0.0]` (`sin(π * p)`) */
  cloudVeilAlpha: number;
}

export function evaluateViewDimensionTransitionMetrics(
  fromMode: "2d" | "3d",
  toMode: "2d" | "3d",
  rawProgress: number,
): ViewDimensionTransitionState {
  const progress = Math.max(0, Math.min(1, Number.isFinite(rawProgress) ? rawProgress : 1));
  if (fromMode === toMode || progress >= 0.999) {
    return {
      fromMode: toMode,
      toMode,
      progress: 1.0,
      isTransitioning: false,
      fromScale: 1.0,
      toScale: 1.0,
      fromAlpha: 0.0,
      toAlpha: 1.0,
      cloudVeilAlpha: 0.0,
    };
  }
  const easeOut = 1 - Math.pow(1 - progress, 3);
  const smoothP = progress * progress * (3 - 2 * progress);
  const depthDelta = 0.075;
  // 2D -> 3D dives downward into the 3D diorama (`2D: 1.0 -> 0.925`, `3D: 1.075 -> 1.0`).
  // 3D -> 2D ascends upward to the 2D workflow blueprint (`3D: 1.0 -> 1.075`, `2D: 0.925 -> 1.0`).
  const fromScale =
    toMode === "3d" ? 1.0 - depthDelta * easeOut : 1.0 + depthDelta * easeOut;
  const toScale =
    toMode === "3d"
      ? 1.0 + depthDelta - depthDelta * easeOut
      : 1.0 - depthDelta + depthDelta * easeOut;
  const toAlpha = smoothP;
  const fromAlpha = 1.0 - toAlpha;
  const cloudVeilAlpha = Math.sin(progress * Math.PI) * 0.14;
  return {
    fromMode,
    toMode,
    progress,
    isTransitioning: true,
    fromScale,
    toScale,
    fromAlpha,
    toAlpha,
    cloudVeilAlpha,
  };
}

export function stepViewDimensionTransition(
  prev: ViewDimensionTransitionState,
  targetMode: "2d" | "3d",
  dt: number,
  durationSec = 0.3,
): ViewDimensionTransitionState {
  const safeDuration = Math.max(0.08, durationSec);
  const safeDt = Number.isFinite(dt) ? Math.min(1.0, Math.max(0.0, dt)) : 0;
  if (targetMode !== prev.toMode) {
    if (prev.isTransitioning && prev.fromMode === targetMode) {
      // Mid-flight reversal (`2D->3D` reversed to `3D->2D` mid-transition): mirror progress `1 - p`
      const reversedStart = Math.max(0, Math.min(1, 1.0 - prev.progress));
      const nextP = Math.min(1.0, reversedStart + safeDt / safeDuration);
      return evaluateViewDimensionTransitionMetrics(prev.toMode, targetMode, nextP);
    }
    const nextP = Math.min(1.0, safeDt / safeDuration);
    return evaluateViewDimensionTransitionMetrics(prev.toMode, targetMode, nextP);
  }
  if (!prev.isTransitioning || prev.progress >= 0.999) {
    return evaluateViewDimensionTransitionMetrics(targetMode, targetMode, 1.0);
  }
  const stepDt = safeDt > 0 ? safeDt : 1 / 60;
  const nextP = Math.min(1.0, prev.progress + stepDt / safeDuration);
  return evaluateViewDimensionTransitionMetrics(prev.fromMode, prev.toMode, nextP);
}

export function computeZoomThroughLayerTransform(
  basePanX: number,
  basePanY: number,
  baseZoom: number,
  anchorScreenX: number,
  anchorScreenY: number,
  layerScale: number,
): { panX: number; panY: number; zoom: number } {
  const s = Number.isFinite(layerScale) && layerScale > 0 ? layerScale : 1.0;
  return {
    panX: anchorScreenX - (anchorScreenX - basePanX) * s,
    panY: anchorScreenY - (anchorScreenY - basePanY) * s,
    zoom: baseZoom * s,
  };
}
