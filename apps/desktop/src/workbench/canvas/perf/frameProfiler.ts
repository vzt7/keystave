// Lightweight per-frame phase profiler with a 600-frame typed-array ring buffer.
// Off by default; when disabled, every entry point is an inline boolean check and a no-op.
import { wakeCanvasFrameLoop } from "../idleThrottle.ts";
import { GpuFrameTimer } from "./gpuFrameTimer.ts";

export type FramePerfPhase =
  | "prepare"
  | "place"
  | "layout"
  | "route"
  | "gpuBase"
  | "edges"
  | "nodes"
  | "captions"
  | "overlay"
  | "total";

export const FRAME_PERF_PHASES: readonly FramePerfPhase[] = [
  "prepare",
  "place",
  "layout",
  "route",
  "gpuBase",
  "edges",
  "nodes",
  "captions",
  "overlay",
  "total",
] as const;

const PHASE_INDEX: Record<FramePerfPhase, number> = {
  prepare: 0,
  place: 1,
  layout: 2,
  route: 3,
  gpuBase: 4,
  edges: 5,
  nodes: 6,
  captions: 7,
  overlay: 8,
  total: 9,
};

export const FRAME_RING_CAPACITY = 600;

export interface PhasePercentiles {
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface FrameProfilerReport {
  enabled: boolean;
  sampleCount: number;
  fps: number;
  total: PhasePercentiles;
  /** Main-thread elapsed ms from callback entry, excluding the wait since the rAF timestamp. */
  cpu: PhasePercentiles;
  /** WebGL elapsed ms. Unresolved and unavailable queries do not contribute zeroes. */
  gpu: {
    enabled: boolean;
    supported: boolean | null;
    sampleCount: number;
    pending: number;
    dropped: number;
    disjointCount: number;
    time: PhasePercentiles | null;
  };
  phases: Record<FramePerfPhase, PhasePercentiles>;
  visibleNodes: number;
  visibleEdges: number;
  /** Number of cross-document edge bundles prepared for the current scene. */
  bundleCount: number;
  /** Total members across those bundles. */
  bundleMemberCount: number;
  totalNodes: number;
  totalEdges: number;
  longTaskCount: number;
  longTaskMaxMs: number;
  jsHeapUsedMb: number | null;
}

const phaseBuffers: Float64Array[] = FRAME_PERF_PHASES.map(
  () => new Float64Array(FRAME_RING_CAPACITY),
);
const frameIntervalBuffer = new Float64Array(FRAME_RING_CAPACITY);
const cpuBuffer = new Float64Array(FRAME_RING_CAPACITY);
const gpuTimer = new GpuFrameTimer(FRAME_RING_CAPACITY);
const scratchSortBuffer = new Float64Array(FRAME_RING_CAPACITY);

let profilerEnabled = false;
let gpuTimingEnabled = false;
let writeCursor = 0;
let sampleCount = 0;
let inFrame = false;
let frameStartMs = 0;
let callbackStartMs = 0;
let lastMarkMs = 0;
let lastFrameBeginMs = 0;

let lastVisibleNodes = 0;
let lastVisibleEdges = 0;
let lastBundleCount = 0;
let lastBundleMemberCount = 0;
let lastTotalNodes = 0;
let lastTotalEdges = 0;

let longTaskCount = 0;
let longTaskMaxMs = 0;
let longTaskObserverSupported = false;
let longTaskObserver: PerformanceObserver | null = null;

function ensureLongTaskObserver(): void {
  if (longTaskObserver || typeof PerformanceObserver === "undefined") {
    return;
  }
  try {
    const supported = PerformanceObserver.supportedEntryTypes;
    if (Array.isArray(supported) && !supported.includes("longtask")) {
      return;
    }
    longTaskObserver = new PerformanceObserver((list) => {
      if (!profilerEnabled) return;
      for (const entry of list.getEntries()) {
        longTaskCount += 1;
        if (entry.duration > longTaskMaxMs) {
          longTaskMaxMs = entry.duration;
        }
      }
    });
    longTaskObserver.observe({ type: "longtask", buffered: false });
    longTaskObserverSupported = true;
  } catch {
    longTaskObserver = null;
    longTaskObserverSupported = false;
  }
}

export function isFrameProfilerEnabled(): boolean {
  return profilerEnabled;
}

export function setFrameProfilerEnabled(enabled: boolean): void {
  if (profilerEnabled === enabled) return;
  profilerEnabled = enabled;
  inFrame = false;
  lastFrameBeginMs = 0;
  if (enabled) {
    ensureLongTaskObserver();
    wakeCanvasFrameLoop();
  } else {
    setGpuTimingEnabled(false);
  }
}

export function setGpuTimingEnabled(enabled: boolean): void {
  if (enabled) setFrameProfilerEnabled(true);
  gpuTimingEnabled = enabled;
  if (!enabled) gpuTimer.detach();
}

export function discardGpuContext(): void {
  gpuTimer.detach();
}

export function resetFrameProfiler(): void {
  writeCursor = 0;
  sampleCount = 0;
  inFrame = false;
  frameStartMs = 0;
  lastMarkMs = 0;
  lastFrameBeginMs = 0;
  lastVisibleNodes = 0;
  lastVisibleEdges = 0;
  lastBundleCount = 0;
  lastBundleMemberCount = 0;
  lastTotalNodes = 0;
  lastTotalEdges = 0;
  longTaskCount = 0;
  longTaskMaxMs = 0;
  for (let i = 0; i < phaseBuffers.length; i += 1) {
    phaseBuffers[i].fill(0);
  }
  frameIntervalBuffer.fill(0);
  cpuBuffer.fill(0);
  gpuTimer.reset();
}

export function beginFrame(
  nowMs = performance.now(),
  callbackEntryMs = nowMs,
  runtime?: { getGlContext(): WebGL2RenderingContext | null } | null,
): void {
  if (!profilerEnabled) return;
  if (gpuTimingEnabled) gpuTimer.begin(runtime?.getGlContext() ?? null, writeCursor);
  gpuTimer.samples[writeCursor] = NaN;
  callbackStartMs = callbackEntryMs;
  const intervalMs = lastFrameBeginMs > 0 ? Math.max(0, nowMs - lastFrameBeginMs) : 0;
  if (!longTaskObserverSupported && intervalMs > 50) {
    longTaskCount += 1;
    if (intervalMs > longTaskMaxMs) {
      longTaskMaxMs = intervalMs;
    }
  }
  lastFrameBeginMs = nowMs;
  frameStartMs = nowMs;
  lastMarkMs = nowMs;
  inFrame = true;
  frameIntervalBuffer[writeCursor] = intervalMs;
  for (let i = 0; i < phaseBuffers.length; i += 1) {
    phaseBuffers[i][writeCursor] = 0;
  }
}

export function markFramePhase(
  phase: Exclude<FramePerfPhase, "total">,
  nowMs = performance.now(),
): void {
  if (!profilerEnabled || !inFrame) return;
  const idx = PHASE_INDEX[phase];
  const elapsed = Math.max(0, nowMs - lastMarkMs);
  phaseBuffers[idx][writeCursor] += elapsed;
  lastMarkMs = nowMs;
}

export function setFrameSceneCounts(
  visibleNodes: number,
  visibleEdges: number,
  totalNodes: number,
  totalEdges: number,
  bundleCount = 0,
  bundleMemberCount = 0,
): void {
  if (!profilerEnabled) return;
  lastVisibleNodes = visibleNodes;
  lastVisibleEdges = visibleEdges;
  lastBundleCount = bundleCount;
  lastBundleMemberCount = bundleMemberCount;
  lastTotalNodes = totalNodes;
  lastTotalEdges = totalEdges;
}

export function recordExternalLongTask(durationMs: number): void {
  if (!profilerEnabled || durationMs <= 50) return;
  longTaskCount += 1;
  if (durationMs > longTaskMaxMs) {
    longTaskMaxMs = durationMs;
  }
}

export function endFrame(nowMs = performance.now()): void {
  if (!profilerEnabled || !inFrame) return;
  if (gpuTimingEnabled) gpuTimer.end(true);
  cpuBuffer[writeCursor] = Math.max(0, nowMs - callbackStartMs);
  const totalElapsed = Math.max(0, nowMs - frameStartMs);
  phaseBuffers[PHASE_INDEX.total][writeCursor] = totalElapsed;
  inFrame = false;
  writeCursor = (writeCursor + 1) % FRAME_RING_CAPACITY;
  if (sampleCount < FRAME_RING_CAPACITY) {
    sampleCount += 1;
  }
}

/** A failed draw must not leave a query active for the next frame. */
export function abortIncompleteFrame(): void {
  if (!inFrame) return;
  if (gpuTimingEnabled) gpuTimer.end(false);
  inFrame = false;
}

export function computePercentilesFromSamples(
  source: Float64Array,
  count: number,
): PhasePercentiles {
  if (count <= 0) {
    return { mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  const n = Math.min(count, source.length, scratchSortBuffer.length);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const v = source[i];
    scratchSortBuffer[i] = v;
    sum += v;
  }
  const slice = scratchSortBuffer.subarray(0, n);
  slice.sort();
  const pick = (q: number): number => {
    const idx = Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1));
    return Number(slice[idx].toFixed(3));
  };
  return {
    mean: Number((sum / n).toFixed(3)),
    p50: pick(0.5),
    p95: pick(0.95),
    p99: pick(0.99),
    max: Number(slice[n - 1].toFixed(3)),
  };
}

export function getFrameProfilerReport(): FrameProfilerReport {
  const phases = {} as Record<FramePerfPhase, PhasePercentiles>;
  for (const phase of FRAME_PERF_PHASES) {
    phases[phase] = computePercentilesFromSamples(phaseBuffers[PHASE_INDEX[phase]], sampleCount);
  }
  const total = phases.total;
  const cpu = computePercentilesFromSamples(cpuBuffer, sampleCount);
  if (gpuTimingEnabled) gpuTimer.poll();
  let gpuCount = 0;
  for (let i = 0; i < sampleCount; i++) {
    const ms = gpuTimer.samples[i];
    if (Number.isFinite(ms)) scratchSortBuffer[gpuCount++] = ms;
  }
  const gpuTime = gpuCount ? computePercentilesFromSamples(scratchSortBuffer, gpuCount) : null;

  // Compute effective FPS from inter-frame intervals when available, otherwise from frame total time
  let intervalSum = 0;
  let intervalCount = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    if (frameIntervalBuffer[i] > 0.5 && frameIntervalBuffer[i] < 1000) {
      intervalSum += frameIntervalBuffer[i];
      intervalCount += 1;
    }
  }
  const avgIntervalMs =
    intervalCount > 0 ? intervalSum / intervalCount : total.mean > 0 ? Math.max(16.667, total.mean) : 0;
  const fps = avgIntervalMs > 0 ? Number((1000 / avgIntervalMs).toFixed(1)) : 0;

  const perfMem =
    typeof performance !== "undefined"
      ? (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory
      : undefined;
  const jsHeapUsedMb =
    perfMem && typeof perfMem.usedJSHeapSize === "number"
      ? Number((perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(1))
      : null;

  return {
    enabled: profilerEnabled,
    sampleCount,
    fps,
    total,
    cpu,
    gpu: {
      enabled: gpuTimingEnabled,
      supported: gpuTimer.supported,
      sampleCount: gpuCount,
      pending: gpuTimer.pendingCount,
      dropped: gpuTimer.dropped,
      disjointCount: gpuTimer.disjointCount,
      time: gpuTime,
    },
    phases,
    visibleNodes: lastVisibleNodes,
    visibleEdges: lastVisibleEdges,
    bundleCount: lastBundleCount,
    bundleMemberCount: lastBundleMemberCount,
    totalNodes: lastTotalNodes,
    totalEdges: lastTotalEdges,
    longTaskCount,
    longTaskMaxMs: Number(longTaskMaxMs.toFixed(2)),
    jsHeapUsedMb,
  };
}
