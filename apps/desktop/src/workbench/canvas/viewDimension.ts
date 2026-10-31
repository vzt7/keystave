// 2D <-> 3D view-dimension transition metrics (pure).
//
// Both directions run on one time-symmetric phase (`0` = 2D blueprint, `1` = settled 3D diorama),
// so 3D -> 2D plays 2D -> 3D backwards and a mid-flight reversal continues from the same frame:
//   - phase `0 .. 0.3`:  cards dissolve into sculptures in place (3D camera overhead, every node
//                         under its 2D card);
//   - phase `0.12 .. 1`: the camera tilts down to its 3D pose while nodes glide to the 3D layout.

export const VIEW_DIMENSION_TRANSITION_SEC = 0.68;
const SANDBOX_FADE_END_PHASE = 0.3;
const SANDBOX_MORPH_START_PHASE = 0.12;

export interface ViewDimensionTransitionState {
  fromMode: "2d" | "3d";
  toMode: "2d" | "3d";
  /** Normalized transition progress in `[0.0 .. 1.0]` (`1.0` = settled) */
  progress: number;
  isTransitioning: boolean;
  /** Time-symmetric phase: `0` = 2D blueprint, `1` = settled 3D diorama */
  dimensionPhase: number;
  /** Opacity of the 3D sandbox layer over the 2D layer */
  sandboxAlpha: number;
  /** `0` = nodes under their 2D cards seen from the overhead camera, `1` = 3D layout at the 3D pose */
  sandboxMorph: number;
  /** Outgoing layer opacity (`1 - toAlpha`) */
  fromAlpha: number;
  /** Incoming layer opacity, composited over the outgoing layer */
  toAlpha: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smoothstep = (edge0: number, edge1: number, v: number) => {
  const t = clamp01((v - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function evaluateViewDimensionTransitionMetrics(
  fromMode: "2d" | "3d",
  toMode: "2d" | "3d",
  rawProgress: number,
): ViewDimensionTransitionState {
  const progress = clamp01(Number.isFinite(rawProgress) ? rawProgress : 1);
  if (fromMode === toMode || progress >= 0.999) {
    const settledPhase = toMode === "3d" ? 1.0 : 0.0;
    return {
      fromMode: toMode,
      toMode,
      progress: 1.0,
      isTransitioning: false,
      dimensionPhase: settledPhase,
      sandboxAlpha: settledPhase,
      sandboxMorph: settledPhase,
      fromAlpha: 0.0,
      toAlpha: 1.0,
    };
  }
  const dimensionPhase = toMode === "3d" ? progress : 1.0 - progress;
  const sandboxAlpha = smoothstep(0, SANDBOX_FADE_END_PHASE, dimensionPhase);
  const sandboxMorph = easeInOutCubic(
    clamp01((dimensionPhase - SANDBOX_MORPH_START_PHASE) / (1 - SANDBOX_MORPH_START_PHASE)),
  );
  const toAlpha = toMode === "3d" ? sandboxAlpha : 1.0 - sandboxAlpha;
  return {
    fromMode,
    toMode,
    progress,
    isTransitioning: true,
    dimensionPhase,
    sandboxAlpha,
    sandboxMorph,
    fromAlpha: 1.0 - toAlpha,
    toAlpha,
  };
}

export function stepViewDimensionTransition(
  prev: ViewDimensionTransitionState,
  targetMode: "2d" | "3d",
  dt: number,
  durationSec = VIEW_DIMENSION_TRANSITION_SEC,
): ViewDimensionTransitionState {
  const safeDuration = Math.max(0.08, durationSec);
  const safeDt = Number.isFinite(dt) ? Math.min(1.0, Math.max(0.0, dt)) : 0;
  if (targetMode !== prev.toMode) {
    if (prev.isTransitioning && prev.fromMode === targetMode) {
      // Mid-flight reversal: mirroring progress (`1 - p`) keeps `dimensionPhase` where it was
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
