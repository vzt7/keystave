// Cross-document edge bundles & unified edge pills (`docs/standards/frontend-and-canvas.md` §3.3):
// positive mainline edges between two documents share a trunk at rest with a count badge, and leave
// it while an end is in focus or while the bundle badge is hovered.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { evalCubicBezier } from "./drawPrimitives.ts";
import {
  buildEdgeBundleBadgeHitBoxes,
  computeCenteredEdgePillLayout,
  drawEdgeBundleBadgesCpu,
  drawEdgeRelationLabelsCpu,
  EDGE_BUNDLE_BADGE_FONT,
  EDGE_BUNDLE_BADGE_FONT_PX,
  EDGE_BUNDLE_BADGE_H,
  EDGE_BUNDLE_BADGE_MIN_W,
  EDGE_BUNDLE_BADGE_PAD_X,
  EDGE_PILL_RADIUS,
  enqueueEdgeBundleBadgesGl,
  enqueueEdgeRelationLabelsGl,
  formatEdgeBundleFocusToast,
  formatEdgeBundleTooltip,
  layoutEdgeBundleBadges,
  resolveEdgePillThemeColors,
  resolveEdgePillWorldScale,
  resolveEdgeRelationLabelTextColor,
  selectNonOverlappingEdgeRelationLabels,
} from "./edgeBundleBadges.ts";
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
  edgeBundleKey,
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
import {
  evaluateCanvasEdgeHighlightProfile,
  formatEdgeRelationDisplayLabel,
} from "./edgeStyling.ts";
import { sharedCanvasCardPass2D, type SdfBoxInstanceInput } from "./gl/cardPass.ts";
import { sharedCanvasGlyphPass } from "./gl/glyphPass.ts";
import { resolveCanvasCursorStyle } from "./nodeRenderModel.ts";
import { getCanvasTheme } from "./theme/themeRegistry.ts";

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

function createMockMeasureCtx(metricsByText?: Record<string, { width: number; ascent?: number; descent?: number }>) {
  const fills: Array<{ text: string; x: number; y: number; align: string; baseline: string }> = [];
  let strokeCount = 0;
  let fillCount = 0;
  let curAlign = "start";
  let curBaseline = "alphabetic";
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    get textAlign() {
      return curAlign;
    },
    set textAlign(v: string) {
      curAlign = v;
    },
    get textBaseline() {
      return curBaseline;
    },
    set textBaseline(v: string) {
      curBaseline = v;
    },
    save() {},
    restore() {},
    translate() {},
    scale() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {
      fillCount += 1;
    },
    stroke() {
      strokeCount += 1;
    },
    measureText(text: string) {
      const m = metricsByText?.[text];
      return {
        width: m?.width ?? text.length * 6,
        actualBoundingBoxAscent: m?.ascent,
        actualBoundingBoxDescent: m?.descent,
      } as TextMetrics;
    },
    fillText(text: string, x: number, y: number) {
      fills.push({ text, x, y, align: curAlign, baseline: curBaseline });
    },
  } as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    fills,
    getStrokeCount: () => strokeCount,
    getFillCount: () => fillCount,
  };
}

describe("edge pill centering, borderless styling & localization", () => {
  it("centers 1-digit, 2-digit and CJK glyphs with 0.00px drift in both GL and CPU coordinates", () => {
    const { ctx } = createMockMeasureCtx({
      "2": { width: 5.4, ascent: 6.8, descent: 0 },
      "12": { width: 10.8, ascent: 6.8, descent: 0 },
      导致: { width: 19, ascent: 7.6, descent: 1.4 },
      plain: { width: 24 },
    });

    for (const [label, zoom] of [
      ["2", 1.0],
      ["12", 1.0],
      ["2", 0.5],
      ["导致", 1.0],
    ] as const) {
      const layout = computeCenteredEdgePillLayout(ctx, label, 200, 120, {
        font: EDGE_BUNDLE_BADGE_FONT,
        fontSizePx: EDGE_BUNDLE_BADGE_FONT_PX,
        minW: EDGE_BUNDLE_BADGE_MIN_W,
        padX: EDGE_BUNDLE_BADGE_PAD_X,
        height: EDGE_BUNDLE_BADGE_H,
        zoom,
      });
      // In `CanvasTextAtlas`, text starts at tile-local x = 1 with baseline at y = fontSizePx.
      const glTextLeft = layout.glyphX + 1 * layout.scale;
      const glTextCenterX = glTextLeft + (layout.textW * 0.5) * layout.scale;
      assert.ok(
        Math.abs(glTextCenterX - 200) < 1e-9,
        `${label} @ zoom ${zoom}: horizontal GL center ${glTextCenterX} === 200`,
      );
      const glBaselineY = layout.glyphY + layout.fontSizePx * layout.scale;
      const expectedBaselineY = 120 + layout.baselineOffsetY * layout.scale;
      assert.ok(
        Math.abs(glBaselineY - expectedBaselineY) < 1e-9,
        `${label} @ zoom ${zoom}: vertical GL baseline ${glBaselineY} === ${expectedBaselineY}`,
      );
      assert.equal(layout.radius, EDGE_PILL_RADIUS * layout.scale, "uniform 4px radius, never stadium");
    }

    const fallback = computeCenteredEdgePillLayout(ctx, "plain", 100, 50, {
      font: EDGE_BUNDLE_BADGE_FONT,
      fontSizePx: EDGE_BUNDLE_BADGE_FONT_PX,
      minW: EDGE_BUNDLE_BADGE_MIN_W,
      padX: EDGE_BUNDLE_BADGE_PAD_X,
      height: EDGE_BUNDLE_BADGE_H,
      zoom: 1,
    });
    assert.ok(Math.abs(fallback.baselineOffsetY - EDGE_BUNDLE_BADGE_FONT_PX * 0.35) < 1e-9);
    assert.equal(resolveEdgePillWorldScale(1.0), 1);
    assert.ok(resolveEdgePillWorldScale(0.5) > 1 && resolveEdgePillWorldScale(0.5) <= 1.55);
  });

  it("renders borderless knockout pills at rest and a subtle hairline only on hovered bundle badges (GL & CPU)", () => {
    const studio = getCanvasTheme("studio");
    const oasis = getCanvasTheme("oasis");
    const studioFrame = {
      theme: studio,
      blend: (token: keyof typeof studio.tokens) => String(studio.tokens[token] ?? "#151518"),
    };
    const oasisFrame = {
      theme: oasis,
      blend: (token: keyof typeof oasis.tokens) => String(oasis.tokens[token] ?? "#1A1613"),
    };
    const studioColors = resolveEdgePillThemeColors(studioFrame);
    const oasisColors = resolveEdgePillThemeColors(oasisFrame);
    assert.notEqual(studioColors.fillColor, oasisColors.fillColor, "pill fill follows canvas theme");

    const mock = createMockMeasureCtx({
      "3": { width: 5.4, ascent: 6.8, descent: 0 },
      "5": { width: 5.4, ascent: 6.8, descent: 0 },
      导致: { width: 19, ascent: 7.6, descent: 1.4 },
    });
    const restingBadges = layoutEdgeBundleBadges(
      mock.ctx,
      [{ x: 100, y: 80, count: 3, alpha: 0.8, bundleIdx: 0, isHovered: false }],
      1,
    );
    const hoveredBadges = layoutEdgeBundleBadges(
      mock.ctx,
      [{ x: 200, y: 80, count: 5, alpha: 0.96, bundleIdx: 1, isHovered: true }],
      1,
    );

    const boxes: SdfBoxInstanceInput[] = [];
    const glyphs: Array<{ x?: number; y?: number; scale?: number }> = [];
    const origBox = sharedCanvasCardPass2D.enqueueBox;
    const origGlyph = sharedCanvasGlyphPass.enqueueAxisAlignedGlyph;
    sharedCanvasCardPass2D.enqueueBox = (input: SdfBoxInstanceInput) => {
      boxes.push(input);
    };
    sharedCanvasGlyphPass.enqueueAxisAlignedGlyph = (params) => {
      glyphs.push({ x: params.x, y: params.y, scale: params.scale });
    };
    try {
      const dummyGl = null as unknown as WebGL2RenderingContext;
      enqueueEdgeBundleBadgesGl(dummyGl, mock.ctx, [...restingBadges, ...hoveredBadges], 1, {
        frame: studioFrame,
        zoom: 1,
        dpr: 1,
      });
      const relLabels = selectNonOverlappingEdgeRelationLabels(
        mock.ctx,
        [
          {
            x: 320,
            y: 80,
            relation: "CAUSES",
            isNeg: false,
            isWhatIf: false,
            alpha: 0.9,
            priority: 200,
            orderIdx: 0,
          },
        ],
        { zoom: 1, lang: "zh", themeColors: studioColors },
      );
      enqueueEdgeRelationLabelsGl(dummyGl, mock.ctx, relLabels, 1, 1, studioColors);
    } finally {
      sharedCanvasCardPass2D.enqueueBox = origBox;
      sharedCanvasGlyphPass.enqueueAxisAlignedGlyph = origGlyph;
    }

    assert.equal(boxes.length, 3);
    assert.equal(boxes[0]!.borderWidth, 0, "resting bundle badge has no border");
    assert.equal(boxes[1]!.borderWidth, 1, "hovered bundle badge shows subtle hairline border");
    assert.equal(boxes[2]!.borderWidth, 0, "relation label pill has no border");
    assert.equal(boxes[0]!.radius, EDGE_PILL_RADIUS);
    assert.equal(glyphs.length, 3);

    // CPU fallback parity: resting draws fill only (0 strokes), hovered draws 1 stroke, explicit center/alphabetic
    drawEdgeBundleBadgesCpu(mock.ctx, restingBadges, { frame: studioFrame, zoom: 1 });
    assert.equal(mock.getStrokeCount(), 0, "CPU resting bundle badge has no stroke");
    drawEdgeBundleBadgesCpu(mock.ctx, hoveredBadges, { frame: studioFrame, zoom: 1 });
    assert.equal(mock.getStrokeCount(), 1, "CPU hovered bundle badge draws hover hairline");
    const relCpu = selectNonOverlappingEdgeRelationLabels(
      mock.ctx,
      [
        {
          x: 320,
          y: 80,
          relation: "CAUSES",
          isNeg: false,
          isWhatIf: false,
          alpha: 0.9,
          priority: 200,
          orderIdx: 0,
        },
      ],
      { zoom: 1, lang: "zh", themeColors: studioColors },
    );
    drawEdgeRelationLabelsCpu(mock.ctx, relCpu, studioColors);
    assert.equal(mock.getStrokeCount(), 1, "CPU relation pill has no stroke");
    assert.equal(mock.fills[0]!.align, "center");
    assert.equal(mock.fills[0]!.baseline, "alphabetic");
  });

  it("localizes edge relation labels and keeps supersedes neutral instead of falsified rose", () => {
    assert.equal(formatEdgeRelationDisplayLabel("CAUSES", "zh"), "导致");
    assert.equal(formatEdgeRelationDisplayLabel("DEPENDS_ON", "zh"), "依赖");
    assert.equal(formatEdgeRelationDisplayLabel("FALSIFIES", "zh", { isNeg: true }), "! 证伪");
    assert.equal(formatEdgeRelationDisplayLabel("SUPERSEDES", "zh", { isNeg: true }), "! 取代");
    assert.equal(formatEdgeRelationDisplayLabel("CAUSES", "zh", { isWhatIf: true }), "⑂ 导致");
    assert.equal(formatEdgeRelationDisplayLabel("DEPENDS_ON", "en"), "depends on");
    assert.equal(formatEdgeRelationDisplayLabel("FALSIFIES", "en", { isNeg: true }), "! falsifies");

    const colors = resolveEdgePillThemeColors();
    assert.equal(
      resolveEdgeRelationLabelTextColor("FALSIFIES", { isNeg: true }, colors),
      "#FDA4AF",
    );
    assert.equal(
      resolveEdgeRelationLabelTextColor("SUPERSEDES", { isNeg: true }, colors),
      colors.bodyTextColor,
      "supersedes stays neutral and never takes falsified rose",
    );
  });

  it("queries the full padded relation pill against nearby cards at overview zoom", () => {
    const { ctx } = createMockMeasureCtx();
    const options = { zoom: 0.05, lang: "en" as const, themeColors: resolveEdgePillThemeColors() };
    const candidate = { x: 100, y: 200, relation: "CAUSES", isNeg: false, isWhatIf: false, alpha: 1, priority: 20, orderIdx: 0 };
    const [{ layout }] = selectNonOverlappingEdgeRelationLabels(ctx, [candidate], options);
    const visited: number[][] = [];
    const result = selectNonOverlappingEdgeRelationLabels(ctx, [candidate], {
      ...options,
      intersectsCard(...bounds) {
        visited.push(bounds);
        return true;
      },
    });
    assert.equal(visited.length, 1);
    const [left, top, right, bottom] = visited[0];
    assert.ok(left < layout.wx && top < layout.wy);
    assert.ok(right > layout.wx + layout.ww && bottom > layout.wy + layout.wh);
    assert.equal(result.length, 0);
  });

  it("de-conflicts overlapping relation labels by priority and keeps clear of bundle badges", () => {
    const { ctx } = createMockMeasureCtx();
    const colors = resolveEdgePillThemeColors();
    const kept = selectNonOverlappingEdgeRelationLabels(
      ctx,
      [
        { x: 100, y: 100, relation: "LINKS", isNeg: false, isWhatIf: false, alpha: 0.9, priority: 100, orderIdx: 1 },
        { x: 104, y: 102, relation: "CAUSES", isNeg: false, isWhatIf: false, alpha: 0.9, priority: 300, orderIdx: 2 },
        { x: 240, y: 100, relation: "SUPPORTS", isNeg: false, isWhatIf: false, alpha: 0.9, priority: 200, orderIdx: 3 },
        { x: 400, y: 100, relation: "DEPENDS_ON", isNeg: false, isWhatIf: false, alpha: 0.9, priority: 220, orderIdx: 4 },
      ],
      {
        zoom: 1,
        lang: "zh",
        themeColors: colors,
        occupiedRects: [{ wx: 230, wy: 92, ww: 20, wh: 15 }],
      },
    );
    assert.deepEqual(
      kept.map((item) => item.input.relation),
      ["CAUSES", "DEPENDS_ON"],
      "higher-priority CAUSES wins over colliding LINKS; SUPPORTS yields to occupied bundle badge",
    );
  });

  it("keeps hovered bundle badges anchored while edges fan out, formats summaries, and sets pointer cursor", () => {
    const trunks = [
      computeEdgeBundleTrunk([
        { a: [0, 0, 0], b: [800, 0, 0] },
        { a: [0, 20, 0], b: [800, 20, 0] },
        { a: [0, 40, 0], b: [800, 40, 0] },
      ]),
    ];
    const frame = beginEdgeBundleFrame(createEdgeBundleFrame(), trunks.length);
    // All 3 edges have peeled off the trunk while hovered -> samples = 0, peeled = 3
    noteEdgeBundlePeeled(frame, 0);
    noteEdgeBundlePeeled(frame, 0);
    noteEdgeBundlePeeled(frame, 0);
    const badges: EdgeBundleBadge[] = [];
    collectEdgeBundleBadges(frame, trunks, badges, {
      hoveredBundleIdx: 0,
      hoveredAnchor: { x: 400, y: 20 },
    });
    assert.equal(badges.length, 1, "hovered badge stays visible at anchor without flickering");
    assert.deepEqual(
      [badges[0]!.x, badges[0]!.y, badges[0]!.count, badges[0]!.isHovered],
      [400, 20, 3, true],
    );

    const bundles = [{ caseA: "doc-a", caseB: "doc-b", members: [0, 1, 2] }];
    const { ctx } = createMockMeasureCtx();
    const laidOut = layoutEdgeBundleBadges(ctx, badges, 1);
    const members = [
      { sClean: "n1", tClean: "n4", relation: "CAUSES", isPresent: true },
      { sClean: "n2", tClean: "n4", relation: "CAUSES", isPresent: true },
      { sClean: "n3", tClean: "n5", relation: "LINKS", isPresent: true },
    ];
    const hitBoxes = buildEdgeBundleBadgeHitBoxes(laidOut, bundles, (idx) => members[idx] ?? null);
    assert.equal(hitBoxes.length, 1);
    assert.equal(hitBoxes[0]!.key, edgeBundleKey(bundles[0]!));
    assert.deepEqual(hitBoxes[0]!.relationCounts, [
      { relation: "causes", count: 2 },
      { relation: "links", count: 1 },
    ]);
    assert.deepEqual(hitBoxes[0]!.endpointNodeIds.sort(), ["n1", "n2", "n3", "n4", "n5"]);

    assert.equal(
      formatEdgeBundleTooltip({
        docA: "需求分析",
        docB: "架构方案",
        count: 3,
        relationCounts: hitBoxes[0]!.relationCounts,
        lang: "zh",
      }),
      "需求分析 ⇄ 架构方案，共 3 条连线（2 导致、1 关联）",
    );
    assert.equal(
      formatEdgeBundleTooltip({
        docA: "Spec",
        docB: "Design",
        count: 3,
        relationCounts: hitBoxes[0]!.relationCounts,
        lang: "en",
      }),
      "Spec ⇄ Design, 3 edges (2 causes, 1 links)",
    );
    assert.equal(
      formatEdgeBundleFocusToast({
        docA: "需求分析",
        docB: "架构方案",
        edgeCount: 3,
        nodeCount: 5,
        lang: "zh",
      }),
      "需求分析 ⇄ 架构方案：3 条连线，涉及 5 个节点",
    );

    const hoveredProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "2d",
      isDimmedOtherDoc: false,
      hasSelection: false,
      selectedCount: 0,
      isSourceSelected: false,
      isTargetSelected: false,
      isSourceHovered: false,
      isTargetHovered: false,
      isBundleHovered: true,
      hasActiveSpotlight: false,
      sourceInSpotlight: false,
      targetInSpotlight: false,
      sourceSpotMix: 1,
      targetSpotMix: 1,
      sourceEmphMix: 0,
      targetEmphMix: 0,
      sourceTemporalPresence: 1,
      targetTemporalPresence: 1,
      sourceTemporalPulse: 0,
      targetTemporalPulse: 0,
      edgeBranchAlpha: 1,
      backboneWeight: 0.2,
      idleHighlightBoost: 0.05,
      isWhatIf: false,
      edgeIntensity: "focus_reactive",
      relation: "LINKS",
    });
    assert.ok(hoveredProfile.targetHighlight >= 0.75, "hovered bundle lights up its members");
    assert.ok(hoveredProfile.drawRank >= 165, "hovered bundle draws above idle wires");

    assert.equal(
      resolveCanvasCursorStyle({
        isDraggingCanvas: false,
        isOrbitDragging: false,
        isDraggingNode: false,
        isHoveringSourceChip: false,
        isHoveringEdgeBundleBadge: true,
        isHoveringNode: false,
      }),
      "pointer",
    );
  });

  it("does not reset sharedCanvasTextAtlas mid-frame inside drawSandboxEdges3D", () => {
    const src = fs.readFileSync(new URL("./sandbox3d/edges3d.ts", import.meta.url), "utf8");
    assert.equal(
      src.includes("sharedCanvasTextAtlas.beginFrame()"),
      false,
      "glContext onFrameStart already advances the text atlas once per frame",
    );
  });
});
