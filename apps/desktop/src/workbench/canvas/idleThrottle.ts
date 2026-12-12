// Adaptive idle frame-rate controller for the spatial canvas loop (Phase 3).
//
// Keeps the canvas locked at full 60fps during any camera motion, drag, hover, transition, timeline
// playback, causal ripple wave, or within 1.2s of user activity/state changes. Once settled, runs
// calm ~15fps ambient frames only while hovering an item with flowing pulses; otherwise stops the
// requestAnimationFrame loop completely (`idle` / `hidden`, 0% CPU/GPU) and wakes at 0ms latency.

export const IDLE_SETTLE_GRACE_MS = 1200;
export const IDLE_AMBIENT_INTERVAL_MS = 66;

export type CanvasCadenceMode = "active" | "ambient" | "idle" | "hidden";

export interface CanvasFrameCadenceInput {
  nowMs: number;
  lastActivityMs: number;
  lastRenderedMs: number;
  hasRenderedFirstFrame: boolean;
  isHiddenOrCollapsed: boolean;
  isInteractingOrAnimating: boolean;
  stateDigestChanged: boolean;
  hasAmbientAnimation?: boolean;
  forceFullRate?: boolean;
}

export interface CanvasFrameCadenceDecision {
  shouldRender: boolean;
  shouldScheduleNextFrame: boolean;
  mode: CanvasCadenceMode;
  nextActivityMs: number;
}

let globalLastWakeMs = 0;
const wakeListeners = new Set<(nowMs: number) => void>();

function defaultNowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** Subscribes to `wakeCanvasFrameLoop()` notifications (returns an unsubscribe callback). */
export function subscribeCanvasWake(listener: (nowMs: number) => void): () => void {
  wakeListeners.add(listener);
  return () => {
    wakeListeners.delete(listener);
  };
}

/** Wakes the canvas frame loop back to full 60fps on the next rAF tick (zero-latency). */
export function wakeCanvasFrameLoop(nowMs = defaultNowMs()): void {
  if (nowMs > globalLastWakeMs) {
    globalLastWakeMs = nowMs;
  }
  for (const listener of wakeListeners) {
    try {
      listener(nowMs);
    } catch {
      // Ignore wake listener errors
    }
  }
}

export function getGlobalCanvasWakeMs(): number {
  return globalLastWakeMs;
}

export function resetGlobalCanvasWakeForTest(): void {
  globalLastWakeMs = 0;
  wakeListeners.clear();
}

/** Pure cadence decision function used by `CanvasIdleFrameController` and unit tests. */
export function evaluateCanvasFrameCadence(
  input: CanvasFrameCadenceInput,
): CanvasFrameCadenceDecision {
  const {
    nowMs,
    lastActivityMs,
    lastRenderedMs,
    hasRenderedFirstFrame,
    isHiddenOrCollapsed,
    isInteractingOrAnimating,
    stateDigestChanged,
    hasAmbientAnimation = false,
    forceFullRate = false,
  } = input;

  const effectiveActivityMs = Math.max(lastActivityMs, stateDigestChanged ? nowMs : 0);

  if (isHiddenOrCollapsed) {
    return {
      shouldRender: false,
      shouldScheduleNextFrame: false,
      mode: "hidden",
      nextActivityMs: effectiveActivityMs,
    };
  }

  if (!hasRenderedFirstFrame || forceFullRate || isInteractingOrAnimating || stateDigestChanged) {
    return {
      shouldRender: true,
      shouldScheduleNextFrame: true,
      mode: "active",
      nextActivityMs: nowMs,
    };
  }

  if (nowMs - effectiveActivityMs < IDLE_SETTLE_GRACE_MS) {
    return {
      shouldRender: true,
      shouldScheduleNextFrame: true,
      mode: "active",
      nextActivityMs: effectiveActivityMs,
    };
  }

  if (!hasAmbientAnimation) {
    return {
      shouldRender: false,
      shouldScheduleNextFrame: false,
      mode: "idle",
      nextActivityMs: effectiveActivityMs,
    };
  }

  const elapsedSinceRender = nowMs - lastRenderedMs;
  if (elapsedSinceRender >= IDLE_AMBIENT_INTERVAL_MS) {
    return {
      shouldRender: true,
      shouldScheduleNextFrame: true,
      mode: "ambient",
      nextActivityMs: effectiveActivityMs,
    };
  }

  return {
    shouldRender: false,
    shouldScheduleNextFrame: true,
    mode: "ambient",
    nextActivityMs: effectiveActivityMs,
  };
}

export class CanvasIdleFrameController {
  private lastActivityMs = 0;
  private lastRenderedMs = 0;
  private lastStateDigest = "";
  private hasRenderedFirstFrame = false;
  private currentMode: CanvasCadenceMode = "active";
  private skippedFrames = 0;

  public wake(nowMs = defaultNowMs()): void {
    if (nowMs > this.lastActivityMs) {
      this.lastActivityMs = nowMs;
    }
  }

  public getMode(): CanvasCadenceMode {
    return this.currentMode;
  }

  public getSkippedFrames(): number {
    return this.skippedFrames;
  }

  public getElapsedSinceLastRenderSec(nowMs: number, fallbackDtSec: number): number {
    if (!this.hasRenderedFirstFrame || this.lastRenderedMs <= 0) {
      return fallbackDtSec;
    }
    const raw = (nowMs - this.lastRenderedMs) * 0.001;
    return Math.max(0.004, Math.min(0.12, Number.isFinite(raw) ? raw : fallbackDtSec));
  }

  public evaluate(params: {
    nowMs: number;
    stateDigest: string;
    isHiddenOrCollapsed: boolean;
    isInteractingOrAnimating: boolean;
    hasAmbientAnimation?: boolean;
    forceFullRate?: boolean;
  }): CanvasFrameCadenceDecision {
    const mergedActivityMs = Math.max(this.lastActivityMs, globalLastWakeMs);
    const stateDigestChanged = params.stateDigest !== this.lastStateDigest;
    const decision = evaluateCanvasFrameCadence({
      nowMs: params.nowMs,
      lastActivityMs: mergedActivityMs,
      lastRenderedMs: this.lastRenderedMs,
      hasRenderedFirstFrame: this.hasRenderedFirstFrame,
      isHiddenOrCollapsed: params.isHiddenOrCollapsed,
      isInteractingOrAnimating: params.isInteractingOrAnimating,
      stateDigestChanged,
      hasAmbientAnimation: params.hasAmbientAnimation,
      forceFullRate: params.forceFullRate,
    });

    this.lastActivityMs = decision.nextActivityMs;
    this.currentMode = decision.mode;
    if (decision.shouldRender) {
      this.lastStateDigest = params.stateDigest;
      this.hasRenderedFirstFrame = true;
      this.lastRenderedMs = params.nowMs;
    } else {
      this.skippedFrames += 1;
    }
    return decision;
  }
}
