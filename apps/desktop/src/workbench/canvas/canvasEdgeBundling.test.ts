// Cross-document edge bundles (`docs/standards/frontend-and-canvas.md` §3.4): positive mainline edges between
// two documents share a trunk at rest with a count badge, and leave it while an end is in focus.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evalCubicBezier } from "./drawPrimitives.ts";
import {
  applyEdgeBundlePortReach2D,
  beginEdgeBundleFrame,
  collectEdgeBundleBadges,
  computeEdgeBundleControls,
  computeEdgeBundleTrunk,
  createEdgeBundleControls,
  createEdgeBundleFrame,
  EDGE_BUNDLE_PORT_REACH,
  type EdgeBundleBadge,
  groupEdgeBundles,
  isEdgeBundleFocus,
  noteEdgeBundleMember,
  noteEdgeBundlePeeled,
  resolveEdgeBundleKey,
  resolveEdgeBundleTargetMix,
  stepEdgeBundleMix,
} from "./edgeBundling.ts";
import {
  computeBaseArchLift3D,
  project3DElevatedArchSpline,
  resolveBundleTrunkArchLift3D,
} from "./edgeSplines.ts";

const edge = (sourceCaseId: string, targetCaseId: string, extra: { isNeg?: boolean; isWhatIf?: boolean } = {}) =>
  resolveEdgeBundleKey({ sourceCaseId, targetCaseId, isNeg: extra.isNeg ?? false, isWhatIf: extra.isWhatIf ?? false });

describe("bundle membership", () => {
  it("pairs documents regardless of direction and leaves out edges that must stay their own line", () => {
    assert.equal(edge("cases/a.md", "cases/b.md"), edge("cases/b.md", "cases/a.md"));
    assert.equal(edge("cases/a.md", "cases/a.md"), null, "inside one document");
    assert.equal(edge("cases/a.md", "cases/b.md", { isNeg: true }), null, "falsifies and supersedes");
    assert.equal(edge("cases/a.md", "cases/b.md", { isWhatIf: true }), null, "what-if branches");
    assert.equal(edge("", "cases/b.md"), null);
  });

  it("bundles a document pair only once it has two edges", () => {
    const keys = [
      edge("a", "b"),
      edge("a", "c"),
      edge("b", "a"),
      edge("a", "a"),
      edge("a", "b", { isNeg: true }),
      edge("c", "d"),
    ];
    const { bundles, bundleIdxByEdge } = groupEdgeBundles(keys);
    assert.deepEqual(bundles, [{ caseA: "a", caseB: "b", members: [0, 2] }]);
    assert.deepEqual([...bundleIdxByEdge], [0, -1, 0, -1, -1, -1]);
  });
});

describe("bundle trunks", () => {
  it("run between the centroids of each side's ends", () => {
    const trunk = computeEdgeBundleTrunk([
      { a: [0, 0, 10], b: [1000, 40, 30] },
      { a: [0, 100, 10], b: [1000, 60, 30] },
    ]);
    assert.deepEqual([trunk.ax, trunk.ay, trunk.az, trunk.bx, trunk.by, trunk.bz], [0, 50, 10, 1000, 50, 30]);
    assert.equal(trunk.count, 2);
    assert.equal(trunk.strength, 1, "compact sides far apart bundle fully");
  });

  it("do not bundle scattered documents, documents next to each other or a lone edge", () => {
    const scattered = computeEdgeBundleTrunk([
      { a: [0, -600, 0], b: [600, 0, 0] },
      { a: [0, 600, 0], b: [600, 0, 0] },
    ]);
    assert.equal(scattered.strength, 0, "a side spread wider than the trunk is long");
    const adjacent = computeEdgeBundleTrunk([
      { a: [0, 0, 0], b: [40, 0, 0] },
      { a: [0, 4, 0], b: [40, 4, 0] },
    ]);
    assert.equal(adjacent.strength, 0);
    assert.equal(computeEdgeBundleTrunk([{ a: [0, 0, 0], b: [900, 0, 0] }]).strength, 0);
  });
});

describe("bundled members", () => {
  const sources = [
    [0, -120],
    [0, 0],
    [0, 150],
  ] as const;
  const targets = [
    [900, 60],
    [900, -80],
    [900, 0],
  ] as const;
  const trunk = computeEdgeBundleTrunk(
    sources.map((s, i) => ({ a: [s[0], s[1], 0] as const, b: [targets[i]![0], targets[i]![1], 0] as const })),
  );
  const curveOf = (s: readonly [number, number], t: readonly [number, number], sourceOnA: boolean) => {
    const c = computeEdgeBundleControls(trunk, sourceOnA, s[0], s[1], t[0], t[1], createEdgeBundleControls());
    return { sx: s[0], sy: s[1], c1x: c.c1x, c1y: c.c1y, c2x: c.c2x, c2y: c.c2y, tx: t[0], ty: t[1] };
  };
  const midOf = (curve: ReturnType<typeof curveOf>) =>
    evalCubicBezier(curve.sx, curve.sy, curve.c1x, curve.c1y, curve.c2x, curve.c2y, curve.tx, curve.ty, 0.5);

  it("converge into a cable mid-trunk however their ends are spread", () => {
    const mids = sources.map((s, i) => midOf(curveOf(s, targets[i]!, true)));
    const spread = Math.max(...mids.map((m) => m.y)) - Math.min(...mids.map((m) => m.y));
    assert.ok(spread < 20, `members meet within ${spread.toFixed(1)}px of each other (ends span 270px)`);
  });

  it("share the trunk whichever way they point", () => {
    const forward = midOf(curveOf(sources[0], targets[0], true));
    const backward = midOf(curveOf(targets[0], sources[0], false));
    assert.ok(Math.hypot(forward.x - backward.x, forward.y - backward.y) < 1e-6);
  });

  it("still leave a 2D port outwards", () => {
    const controls = createEdgeBundleControls();
    controls.c1x = 90;
    controls.c1y = 0;
    controls.c2x = 300;
    controls.c2y = 0;
    applyEdgeBundlePortReach2D(controls, 100, 0, [1, 0], 400, 0, [-1, 0]);
    assert.equal(controls.c1x, 100 + EDGE_BUNDLE_PORT_REACH, "pushed out of the right port");
    assert.equal(controls.c2x, 300, "already in front of the left port");
  });
});

describe("leaving the trunk", () => {
  const profile = { isDirectSelected: false, isDirectHovered: false, anyInSpotlight: false };

  it("happens while either end is selected, hovered or spotlit, and at the full edge intensity", () => {
    assert.equal(isEdgeBundleFocus(profile, false), false);
    assert.equal(isEdgeBundleFocus({ ...profile, isDirectHovered: true }, false), true);
    assert.equal(isEdgeBundleFocus({ ...profile, isDirectSelected: true }, false), true);
    assert.equal(isEdgeBundleFocus({ ...profile, anyInSpotlight: true }, false), false);
    assert.equal(isEdgeBundleFocus({ ...profile, anyInSpotlight: true }, true), true);
    assert.equal(resolveEdgeBundleTargetMix(1, false, "focus_reactive"), 1);
    assert.equal(resolveEdgeBundleTargetMix(0.6, false, "minimal"), 0.6);
    assert.equal(resolveEdgeBundleTargetMix(1, true, "focus_reactive"), 0);
    assert.equal(resolveEdgeBundleTargetMix(1, false, "full"), 0);
  });

  it("eases like the highlight, starting at the target for an edge seen for the first time", () => {
    assert.equal(stepEdgeBundleMix(undefined, 1), 1);
    assert.ok(Math.abs(stepEdgeBundleMix(1, 0) - 0.8) < 1e-9);
    assert.equal(stepEdgeBundleMix(0.0005, 0), 0);
  });
});

describe("bundle badges", () => {
  const trunks = [
    computeEdgeBundleTrunk([
      { a: [0, 0, 0], b: [800, 0, 0] },
      { a: [0, 20, 0], b: [800, 20, 0] },
      { a: [0, 40, 0], b: [800, 40, 0] },
    ]),
    computeEdgeBundleTrunk([
      { a: [0, 0, 0], b: [800, 0, 0] },
      { a: [0, 20, 0], b: [800, 20, 0] },
    ]),
  ];

  it("count the members still on the trunk and sit where the visible ones meet", () => {
    const frame = beginEdgeBundleFrame(createEdgeBundleFrame(), trunks.length);
    noteEdgeBundlePeeled(frame, 0);
    noteEdgeBundleMember(frame, 0, 400, 18, 0.2, false);
    noteEdgeBundleMember(frame, 0, 400, 22, 0.3, false);
    noteEdgeBundlePeeled(frame, 1);
    noteEdgeBundleMember(frame, 1, 400, 10, 0.3, false);
    const badges: EdgeBundleBadge[] = [];
    collectEdgeBundleBadges(frame, trunks, badges);
    assert.equal(badges.length, 1, "a bundle down to one resting member shows no badge");
    assert.deepEqual([badges[0]!.x, badges[0]!.y, badges[0]!.count], [400, 20, 2]);
    assert.ok(Math.abs(badges[0]!.alpha - 0.75) < 1e-6);
  });

  it("dim with edges outside the active file and reuse their objects across frames", () => {
    const badges: EdgeBundleBadge[] = [];
    const frame = beginEdgeBundleFrame(createEdgeBundleFrame(), trunks.length);
    noteEdgeBundleMember(frame, 1, 400, 10, 0.2, true);
    collectEdgeBundleBadges(frame, trunks, badges);
    const first = badges[0];
    assert.ok(Math.abs(first!.alpha - 0.6 * 0.55) < 1e-6);
    beginEdgeBundleFrame(frame, trunks.length);
    noteEdgeBundleMember(frame, 1, 410, 10, 0.2, false);
    collectEdgeBundleBadges(frame, trunks, badges);
    assert.equal(badges[0], first);
    assert.equal(badges[0]!.x, 410);
  });
});

describe("3D bundle arches", () => {
  const params = {
    sWx: 0,
    sWy: 0,
    sWz: 0,
    tWx: 800,
    tWy: 300,
    tWz: 0,
    projectPoint: (wx: number, wy: number, wz: number) => ({ x: wx - wy * 0.2, y: wy * 0.5 - wz }),
  };
  const arch = { archLiftZ: 60, lateralShift: 0 };

  it("blend the world control points onto the trunk by the member's mix", () => {
    const own = project3DElevatedArchSpline(params, arch);
    const blend = { c1x: 260, c1y: 40, c1z: 120, c2x: 540, c2y: 260, c2z: 120 };
    assert.deepEqual(project3DElevatedArchSpline(params, arch, { ...blend, mix: 0 }), own);
    const onTrunk = project3DElevatedArchSpline(params, arch, { ...blend, mix: 1 });
    assert.equal(onTrunk.c1x, params.projectPoint(260, 40, 120).x);
    assert.equal(onTrunk.c2x, params.projectPoint(540, 260, 120).x);
    assert.deepEqual([onTrunk.startX, onTrunk.endX], [own.startX, own.endX], "the ends stay at their nodes");
  });

  it("lift the trunk at least as high as a cross-document arch and its highest member", () => {
    assert.equal(resolveBundleTrunkArchLift3D(800, 0, 0), computeBaseArchLift3D(800, 0, true));
    assert.equal(resolveBundleTrunkArchLift3D(800, 0, 99), 99);
    assert.ok(resolveBundleTrunkArchLift3D(800, 120, 99) < 99, "eased over a steep span");
  });
});
