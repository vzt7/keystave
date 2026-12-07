// 2D edge ports and routing (`docs/modules/canvas-engine.md` §3.3): forward edges run from a card's right
// output to the next card's left input; backward and same-column edges attach to card tops and
// bottoms, sliding there continuously so a drag never makes an endpoint jump.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { portFanSortCoord, resolveAdaptive2DEdgePorts } from "../layout/layoutGeometry.ts";
import { computeObstacleAware2DSpline, doesCubicBezierIntersectCardBox2D } from "./edgeSplines.ts";

const W = 228;
const H = 82;
const card = (id: string, x: number, y: number) => ({ id, x, y, w: W, h: H });

describe("2D edge ports", () => {
  const source = card("s", 400, 300);

  it("keep right output to left input for a target clearly to the right", () => {
    const target = card("t", 740, 360);
    const ports = resolveAdaptive2DEdgePorts(source, target);
    assert.deepEqual([ports.sourceSide, ports.targetSide], ["right", "left"]);
    assert.deepEqual([ports.sx, ports.sy, ports.tx, ports.ty], [source.x + W, source.y + H / 2, target.x, target.y + H / 2]);
    assert.equal(ports.backMix, 0);
    assert.deepEqual([ports.sourceNormal, ports.targetNormal], [[1, 0], [-1, 0]]);
  });

  it("run a same-column edge from the source's bottom to the target's top, or the reverse", () => {
    const below = card("b", 400, 460);
    const down = resolveAdaptive2DEdgePorts(source, below);
    assert.deepEqual([down.sourceSide, down.targetSide], ["bottom", "top"]);
    assert.deepEqual([down.sx, down.sy, down.tx, down.ty], [source.x + W / 2, source.y + H, below.x + W / 2, below.y]);
    assert.equal(down.backMix, 1);
    assert.deepEqual([down.sourceNormal, down.targetNormal], [[0, 1], [0, -1]]);

    const above = card("a", 400, 140);
    const up = resolveAdaptive2DEdgePorts(source, above);
    assert.deepEqual([up.sourceSide, up.targetSide], ["top", "bottom"]);
    assert.deepEqual([up.sy, up.ty], [source.y, above.y + H]);
  });

  it("arch a backward edge in the same row from top to top", () => {
    const left = card("l", 20, 300);
    const back = resolveAdaptive2DEdgePorts(source, left);
    assert.deepEqual([back.sourceSide, back.targetSide], ["top", "top"]);
    assert.deepEqual([back.sy, back.ty], [source.y, left.y]);
    assert.deepEqual([back.sourceNormal, back.targetNormal], [[0, -1], [0, -1]]);
  });

  it("slide continuously while the target is dragged across and around the source", () => {
    // Largest per-step move of the source port and of the target port relative to its own card
    const maxStep = (path: Array<{ x: number; y: number }>) => {
      let worst = 0;
      let prev: { sx: number; sy: number; rx: number; ry: number } | null = null;
      for (const p of path) {
        const ports = resolveAdaptive2DEdgePorts(source, card("t", p.x, p.y));
        const cur = { sx: ports.sx, sy: ports.sy, rx: ports.tx - p.x, ry: ports.ty - p.y };
        if (prev) {
          worst = Math.max(
            worst,
            Math.abs(cur.sx - prev.sx),
            Math.abs(cur.sy - prev.sy),
            Math.abs(cur.rx - prev.rx),
            Math.abs(cur.ry - prev.ry),
          );
        }
        prev = cur;
      }
      return worst;
    };
    const across = Array.from({ length: 900 }, (_, i) => ({ x: 900 - i, y: 300 }));
    assert.ok(maxStep(across) <= 4, `dragging leftwards moves a port at most 4px per px (got ${maxStep(across)})`);
    const downColumn = Array.from({ length: 500 }, (_, i) => ({ x: 400, y: 50 + i }));
    assert.ok(maxStep(downColumn) <= 4, `dragging down the column moves a port at most 4px per px (got ${maxStep(downColumn)})`);
  });

  it("fan edges sharing a top or bottom port along x, and a side port along y", () => {
    assert.equal(portFanSortCoord("top", 120, 40), 120);
    assert.equal(portFanSortCoord("bottom", 120, 40), 120);
    assert.equal(portFanSortCoord("left", 120, 40), 40);
    assert.equal(portFanSortCoord("right", 120, 40), 40);
  });
});

describe("2D routes on top and bottom ports", () => {
  const route = (
    sourceBox: ReturnType<typeof card>,
    targetBox: ReturnType<typeof card>,
    obstacles: ReturnType<typeof card>[],
  ) => {
    const ports = resolveAdaptive2DEdgePorts(sourceBox, targetBox);
    const ctrl = computeObstacleAware2DSpline({
      sourceId: sourceBox.id,
      targetId: targetBox.id,
      sx: ports.sx,
      sy: ports.sy,
      tx: ports.tx,
      ty: ports.ty,
      sourceSide: ports.sourceSide,
      targetSide: ports.targetSide,
      portBlend: ports,
      obstacles: [sourceBox, targetBox, ...obstacles],
      sourceBox,
      targetBox,
    });
    return { ports, curve: { sx: ports.sx, sy: ports.sy, ...ctrl, tx: ports.tx, ty: ports.ty } };
  };

  it("leave and enter along the port's normal", () => {
    const { curve } = route(card("s", 400, 300), card("t", 400, 460), []);
    assert.ok(curve.c1y > curve.sy + 20, "leaves the source's bottom downwards");
    assert.ok(curve.c2y < curve.ty - 20, "enters the target's top from above");
  });

  it("arch a same-row backward edge over both cards without crossing them", () => {
    const sourceBox = card("s", 700, 300);
    const targetBox = card("t", 100, 300);
    const middle = card("m", 400, 300);
    const { curve } = route(sourceBox, targetBox, [middle]);
    for (const box of [middle]) {
      assert.equal(doesCubicBezierIntersectCardBox2D(curve, box), false, `crosses ${box.id}`);
    }
    for (const box of [sourceBox, targetBox]) {
      assert.equal(doesCubicBezierIntersectCardBox2D(curve, box, true), false, `folds back through ${box.id}`);
    }
  });

  it("step around a card between two cards of the same column", () => {
    const sourceBox = card("s", 400, 100);
    const middle = card("m", 400, 260);
    const targetBox = card("t", 400, 420);
    const { curve } = route(sourceBox, targetBox, [middle]);
    assert.equal(doesCubicBezierIntersectCardBox2D(curve, middle), false, "goes around the middle card");
    for (const box of [sourceBox, targetBox]) {
      assert.equal(doesCubicBezierIntersectCardBox2D(curve, box, true), false, `folds back through ${box.id}`);
    }
  });

  it("keeps narrow forward corridors strictly X-monotonic without backward Z-folds", () => {
    for (const gap of [36, 45, 58, 72]) {
      const sourceBox = card("s", 100, 100);
      const targetBox = card("t", 100 + W + gap, 240);
      const { curve } = route(sourceBox, targetBox, []);
      assert.ok(curve.c1x > curve.sx, `gap=${gap}: c1x leaves rightwards`);
      assert.ok(curve.c2x < curve.tx, `gap=${gap}: c2x arrives leftwards`);
      assert.ok(
        curve.c1x <= curve.c2x + 0.5,
        `gap=${gap}: control handles stay monotonic (c1x=${curve.c1x}, c2x=${curve.c2x})`,
      );
    }
  });

  it("clears both corners of an intermediate card on a diagonal forward skip-edge", () => {
    const sourceBox = card("cl-1", 338, 118);
    const middle = card("opt-1", 638, 180);
    const targetBox = card("dec-1", 938, 250);
    const { curve } = route(sourceBox, targetBox, [middle]);
    assert.equal(
      doesCubicBezierIntersectCardBox2D(curve, middle),
      false,
      "diagonal skip-edge clears both top corners of the intermediate card",
    );
    for (const box of [sourceBox, targetBox]) {
      assert.equal(
        doesCubicBezierIntersectCardBox2D(curve, box, true),
        false,
        `does not fold back through ${box.id}`,
      );
    }
  });
});
