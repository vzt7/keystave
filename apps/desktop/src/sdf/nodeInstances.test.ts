import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SdfNodePlanes } from "./nodeInstances.ts";

describe("SDF node texture updates", () => {
  it("preserves the previous float32 height for lifts, zero crossings and large scenes", () => {
    const planes = new SdfNodePlanes(16_384);
    const stride = planes.width * planes.rows * 4;
    for (const slot of [0, 255, 256, 9999, 16383]) {
      for (const base of [-40000, -7, -0.02, 0, 0.2, 3567.1]) {
        for (const lift of [0, 0.00001, 3.156, 6.99999994, 7, 14]) {
          planes.update(slot, 0, 1, base, base + lift, 17, [0.8, 0.2, 0.5], 2, 0.6, 0.4, 1.2);
          const at = slot * 4;
          assert.equal(
            Math.fround(planes.data[at + 2]! + planes.data[2 * stride + at]!),
            Math.fround(base + lift),
          );
          assert.equal(planes.data[at + 3], 17);
          assert.equal(planes.data[stride + at], Math.fround(0.8));
          assert.equal(planes.data[stride + at + 3], 2);
          assert.equal(planes.data[2 * stride + at + 2], Math.fround(0.4));
        }
      }
    }
  });

  it("keeps static planes resident and coalesces consecutive motion rows", () => {
    const planes = new SdfNodePlanes(1024);
    const calls: number[][] = [];
    const gl = {
      texSubImage2D(...args: number[]) {
        calls.push([args[3]!, args[5]!, args[9]!]);
      },
    } as unknown as WebGL2RenderingContext;
    const write = (slot: number, lift: number, alpha: number) =>
      planes.update(slot, 50, 60, 0, lift, 3, [0.1, 0.2, 0.3], 2, 1, alpha, 1.2);
    for (let i = 0; i < 1024; i++) write(i, 0, 2);
    planes.flush(gl);
    assert.deepEqual(calls, [[0, 12, 0]]);
    calls.length = 0;
    for (let i = 1023; i >= 0; i--) write(i, 0, 2);
    planes.flush(gl);
    assert.deepEqual(calls, []);
    write(1, 7, 1);
    write(259, 0, -0.321);
    write(1023, 14, 0.6);
    planes.flush(gl);
    assert.deepEqual(calls, [[8, 2, 8192], [11, 1, 11264]]);
  });

  it("invalidates a reused slot when its source changes, even with the same version", () => {
    const planes = new SdfNodePlanes(256);
    const a = {}, b = {};
    assert.equal(planes.needsUpdate(7, a, 1), true);
    assert.equal(planes.needsUpdate(7, a, 1), false);
    assert.equal(planes.needsUpdate(7, a, 2), true);
    assert.equal(planes.needsUpdate(7, b, 2), true);
    assert.equal(planes.needsUpdate(7, a, undefined), true);
    assert.equal(planes.needsUpdate(7, b, 2), true);
  });
});
