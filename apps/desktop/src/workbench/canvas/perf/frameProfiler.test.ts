import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  abortIncompleteFrame,
  beginFrame,
  discardGpuContext,
  endFrame,
  FRAME_RING_CAPACITY,
  getFrameProfilerReport,
  resetFrameProfiler,
  setFrameProfilerEnabled,
  setGpuTimingEnabled,
} from "./frameProfiler.ts";

function fakeRuntime() {
  const state = {
    supported: true, lost: false, disjoint: false, ready: false, occupied: false,
    ns: 2_500_000, extensions: 0, created: 0, deleted: 0, reads: 0,
  };
  const gl = {
    CURRENT_QUERY: 1,
    QUERY_RESULT_AVAILABLE: 2,
    QUERY_RESULT: 3,
    isContextLost: () => state.lost,
    getExtension(name: string) {
      assert.equal(name, "EXT_disjoint_timer_query_webgl2");
      state.extensions++;
      return state.supported ? { TIME_ELAPSED_EXT: 4, GPU_DISJOINT_EXT: 5 } : null;
    },
    getParameter(key: number) {
      assert.equal(key, 5);
      const disjoint = state.disjoint;
      state.disjoint = false;
      return disjoint;
    },
    getQuery: () => state.occupied ? {} : null,
    createQuery: () => ({ id: state.created++ }),
    beginQuery() {
      assert.equal(state.occupied, false);
      state.occupied = true;
    },
    endQuery() {
      assert.equal(state.occupied, true);
      state.occupied = false;
    },
    getQueryParameter(_query: WebGLQuery, key: number) {
      if (key === 2) return state.ready;
      assert.equal(key, 3);
      assert.ok(state.ready, "must not read an unavailable result");
      state.reads++;
      return state.ns;
    },
    deleteQuery() {
      assert.equal(state.lost, false);
      state.deleted++;
    },
  } as unknown as WebGL2RenderingContext;
  return { state, getGlContext: () => gl };
}

describe("Frame callback and WebGL elapsed time", () => {
  afterEach(() => {
    setFrameProfilerEnabled(false);
    resetFrameProfiler();
  });

  it("keeps rAF total distinct from callback execution and GPU queries opt-in", () => {
    setFrameProfilerEnabled(true);
    beginFrame(100, 107, { getGlContext: () => assert.fail("unexpected query") });
    endFrame(112);
    const report = getFrameProfilerReport();
    assert.equal(report.total.p95, 12);
    assert.equal(report.cpu.p95, 5);
    assert.equal(report.gpu.enabled, false);
    assert.equal(report.gpu.time, null);
  });

  it("reports only completed queries, in milliseconds, without filling pending slots with zeros", () => {
    const runtime = fakeRuntime();
    setGpuTimingEnabled(true);
    beginFrame(100, 105, runtime);
    endFrame(114);
    assert.equal(getFrameProfilerReport().gpu.pending, 1);
    assert.equal(getFrameProfilerReport().gpu.time, null);
    runtime.state.ready = true;
    beginFrame(120, 122, runtime);
    runtime.state.ready = false;
    endFrame(133);
    const { gpu, cpu } = getFrameProfilerReport();
    assert.equal(cpu.mean, 10);
    assert.equal(gpu.supported, true);
    assert.equal(gpu.pending, 1);
    assert.equal(gpu.sampleCount, 1);
    assert.equal(gpu.time?.mean, 2.5);
    assert.equal(runtime.state.reads, 1);
    setFrameProfilerEnabled(false);
    assert.equal(runtime.state.deleted, 2);
    assert.equal(getFrameProfilerReport().gpu.enabled, false);
  });

  it("discards the entire disjoint batch even if all results have just arrived", () => {
    const runtime = fakeRuntime();
    setGpuTimingEnabled(true);
    for (const start of [0, 20, 40]) {
      beginFrame(start, start, runtime);
      endFrame(start + 8);
    }
    runtime.state.ready = runtime.state.disjoint = true;
    const { gpu } = getFrameProfilerReport();
    assert.equal(gpu.pending, 0);
    assert.equal(gpu.dropped, 3);
    assert.equal(gpu.disjointCount, 1);
    assert.equal(runtime.state.reads, 0);
    assert.equal(runtime.state.deleted, 3);
    beginFrame(60, 60, runtime);
    endFrame(68);
    assert.equal(getFrameProfilerReport().gpu.sampleCount, 1);
  });

  it("bounds pending work and prevents stale results from overwriting newer slots", () => {
    const runtime = fakeRuntime();
    setGpuTimingEnabled(true);
    for (let i = 0; i <= FRAME_RING_CAPACITY; i++) {
      beginFrame(i * 20, i * 20 + 1, runtime);
      endFrame(i * 20 + 9);
    }
    const { gpu } = getFrameProfilerReport();
    assert.ok(gpu.pending > 0 && gpu.pending <= 8);
    assert.equal(gpu.pending + gpu.dropped, FRAME_RING_CAPACITY + 1);
    assert.equal(runtime.state.deleted, 1);
    runtime.state.ready = true;
    assert.equal(getFrameProfilerReport().gpu.sampleCount, gpu.pending);
    setGpuTimingEnabled(false);
    for (let i = 0; i < FRAME_RING_CAPACITY; i++) {
      beginFrame(i * 20);
      endFrame(i * 20 + 5);
    }
    assert.equal(getFrameProfilerReport().gpu.time, null);
  });

  it("recovers after a lost context and ignores unavailable extensions or another timer owner", () => {
    const runtime = fakeRuntime();
    setGpuTimingEnabled(true);
    beginFrame(0, 0, runtime);
    endFrame(9);
    runtime.state.lost = true;
    discardGpuContext();
    assert.equal(getFrameProfilerReport().gpu.pending, 0);
    runtime.state.lost = false;
    runtime.state.supported = false;
    beginFrame(20, 21, runtime);
    endFrame(25);
    assert.equal(getFrameProfilerReport().gpu.supported, false);
    assert.equal(runtime.state.extensions, 2);
    const restored = fakeRuntime();
    restored.state.occupied = true;
    beginFrame(40, 43, restored);
    endFrame(49);
    assert.equal(restored.state.occupied, true);
    assert.equal(restored.state.created, 0);
    restored.state.occupied = false;
    beginFrame(60, 62, restored);
    abortIncompleteFrame();
    assert.equal(restored.state.occupied, false);
    assert.equal(restored.state.deleted, 1);
    beginFrame(80, 82, restored);
    endFrame(89);
    resetFrameProfiler();
    assert.equal(restored.state.deleted, 2);
    assert.equal(getFrameProfilerReport().gpu.enabled, true);
    assert.equal(getFrameProfilerReport().gpu.time, null);
  });
});
