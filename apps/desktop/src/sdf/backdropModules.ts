// Built-in `backdrop3d` modules: the world floor under the 3D diorama (`sdfStudioRenderer.ts` pass 0).
// Extracted from the former per-theme branches of `evalBackdropForTheme`, recolored in the P4 redesign.
// Each chunk reads its colors as `KS_PAL(i)`, entry `i` of the module's `palette`, so a theme can
// override them as module params (P5).
import type { SdfBackdropModule, SdfPaletteEntry } from "./styleTypes.ts";

const FLOOR = { zh: "地面", en: "Floor" } as const;
const HORIZON = { zh: "远景", en: "Horizon" } as const;

const entry = (key: string, zh: string, en: string, color: SdfPaletteEntry["color"]): SdfPaletteEntry => ({
  key,
  label: { zh, en },
  color,
});

// 深空星图 Deep Cosmos: a still star chart. A deep haze that changes only over thousands of units, a sparse
// chart grid with small fiducial crosses, and a few dim stars that show only up close, where no node glyph is
// that small. Nothing moves, so motion on the canvas always means the graph.
const STARCHART_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  float haze = ksValueNoise(wPos / 1700.0) * 0.65 + ksValueNoise(wPos / 640.0 + 7.1) * 0.35;
  col = mix(col, KS_PAL(2), smoothstep(0.35, 0.95, haze) * 0.6 * (1.0 - horizonMix));

  float chartStep = 480.0;
  vec2 cell = abs(fract(wPos / chartStep + 0.5) - 0.5) * chartStep;
  float grid = max(aaLine(cell.x, 0.0), aaLine(cell.y, 0.0));
  float fiducial = max(
    aaLine(cell.x, 0.0) * (1.0 - smoothstep(10.0, 14.0, cell.y)),
    aaLine(cell.y, 0.0) * (1.0 - smoothstep(10.0, 14.0, cell.x))
  );
  float chartFade = gridFade * ksPatternFade(wPos, chartStep);
  col += KS_PAL(3) * grid * 0.038 * chartFade;
  col += KS_PAL(4) * fiducial * 0.09 * chartFade;

  float px = max(fwidth(wPos.x), fwidth(wPos.y));
  float starFade = 1.0 - smoothstep(1.2, 2.4, px);
  col += evalCrispWorldStars(wPos, 220.0, 0.22, 0.0, KS_PAL(5), KS_PAL(6)) * 0.34 * starFade * islandClearMask;
}`;

// 等高线图 Contour Map: a still topographic sheet. Faint isolines of a rolling terrain that rises toward the
// documents, a slightly firmer index contour every fifth, a light lowland-to-upland tint and a sparse
// graticule; every line fades out before it would crowd, and none comes near a deck.
const TOPO_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  vec2 p = wPos / 620.0;
  float terrain = ksValueNoise(p) * 0.58 + ksValueNoise(p * 2.07 + 5.3) * 0.28 + ksValueNoise(p * 4.3 + 1.7) * 0.14;
  float rise = (u_slabCount > 0) ? exp(-max(0.0, dSmoothArch) / 420.0) : 0.0;
  float height = terrain * 300.0 + rise * 200.0;

  vec3 tint = mix(KS_PAL(2), KS_PAL(3), smoothstep(80.0, 460.0, height));
  col = mix(col, tint, 0.5 * (1.0 - horizonMix * 0.6));

  float level = height / 30.0;
  float lw = max(fwidth(level), 1e-4);
  float minorLine = 1.0 - smoothstep(lw * 0.5, lw * 1.4, abs(fract(level + 0.5) - 0.5));
  float index = level / 5.0;
  float iw = max(fwidth(index), 1e-4);
  float indexLine = 1.0 - smoothstep(iw * 0.6, iw * 1.6, abs(fract(index + 0.5) - 0.5));
  col += KS_PAL(4) * minorLine * 0.022 * (1.0 - smoothstep(0.08, 0.2, lw)) * gridFade;
  col += KS_PAL(5) * indexLine * 0.042 * (1.0 - smoothstep(0.12, 0.3, iw)) * gridFade;

  float gratStep = 960.0;
  vec2 g = abs(fract(wPos / gratStep + 0.5) - 0.5) * gratStep;
  col += KS_PAL(6) * max(aaLine(g.x, 0.0), aaLine(g.y, 0.0)) * 0.018 * gridFade * (1.0 - horizonMix) * ksPatternFade(wPos, gratStep);
}`;

// 赛博夜城 Cyber Metropolis: a night city plan seen from far above. Avenues and streets in faint violet over
// a district glow that changes only across whole districts; no packets, vias or lit plates, since anything
// that moves or blinks on the floor would compete with the edges.
const MOTHERBOARD_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  float districtA = smoothstep(0.45, 1.0, ksValueNoise(wPos / 1500.0 + 3.7));
  float districtB = smoothstep(0.6, 1.0, ksValueNoise(wPos / 1100.0 - 5.2));
  col += (KS_PAL(4) * districtA + KS_PAL(5) * districtB * 0.6) * 0.022 * (1.0 - horizonMix);

  float avenueStep = 480.0;
  float streetStep = 120.0;
  vec2 av = abs(fract(wPos / avenueStep + 0.5) - 0.5) * avenueStep;
  vec2 st = abs(fract(wPos / streetStep + 0.5) - 0.5) * streetStep;
  float avenue = max(aaLine(av.x, 0.6), aaLine(av.y, 0.6));
  float street = max(aaLine(st.x, 0.0), aaLine(st.y, 0.0));
  col += KS_PAL(3) * avenue * 0.044 * gridFade * ksPatternFade(wPos, avenueStep);
  col += KS_PAL(2) * street * 0.018 * gridFade * ksPatternFade(wPos, streetStep);
}`;

// 砂岩石庭 Sandstone Court: a honed sandstone floor. A slow mottle between two stone tones, and large
// running-bond flags whose hairline joints show only up close; from afar the floor reads as one surface,
// so no flag is ever mistaken for a document deck.
const FLAGSTONE_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  float mottle = ksValueNoise(wPos / 820.0) * 0.6 + ksValueNoise(wPos / 260.0 + 4.3) * 0.4;
  col = mix(col, mix(KS_PAL(2), KS_PAL(3), mottle), 0.7 * (1.0 - horizonMix * 0.6));

  float courseH = 160.0;
  float course = floor(wPos.y / courseH);
  float flagW = 260.0 + 80.0 * (hash21(vec2(course, 3.7)) - 0.5);
  float along = (wPos.x + hash21(vec2(course, 9.1)) * flagW) / flagW;
  float fy = fract(wPos.y / courseH);
  float jointX = min(fract(along), 1.0 - fract(along)) * flagW;
  float jointY = min(fy, 1.0 - fy) * courseH;
  float joint = aaLine(min(jointX, jointY), 0.5);
  col = mix(col, KS_PAL(4), joint * 0.45 * gridFade * ksPatternFade(wPos, courseH * 0.25));
}`;

// 石墨工作台 Graphite Studio: flat graphite floor with a world-locked dot grid that fades out before it crowds.
const DOTGRID_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);
  float pitch = 44.0;
  vec2 cellDist = abs(fract(wPos / pitch + 0.5) - 0.5) * pitch;
  float px = max(max(fwidth(wPos.x), fwidth(wPos.y)), 0.5);
  float fineFade = ksPatternFade(wPos, pitch);
  float fineDotMask = 1.0 - smoothstep(px * 0.9, px * 1.9, length(cellDist));
  col += KS_PAL(2) * fineDotMask * 0.30 * gridFade * fineFade;

  // Keep a readable, still point field through the perspective horizon. The coarse layer only
  // takes over after the 44u pattern has faded, so zooming out or grazing the floor cannot leave
  // a black hole while the fine layer remains free of moire.
  float coarsePitch = 176.0;
  vec2 coarseCellDist = abs(fract(wPos / coarsePitch + 0.5) - 0.5) * coarsePitch;
  float coarseFade = ksPatternFade(wPos, coarsePitch) * (1.0 - fineFade);
  float coarseDotMask = 1.0 - smoothstep(px * 0.9, px * 1.9, length(coarseCellDist));
  col += KS_PAL(2) * coarseDotMask * 0.13 * gridFade * coarseFade;

  // The horizon blend intentionally darkens the floor, so carry a restrained copy of the coarse
  // field into the horizon color as well. This keeps the transition continuous instead of leaving
  // a solid black band when the floor ray turns into the sky ray.
  horizonCol += KS_PAL(2) * coarseDotMask * 0.10 * coarseFade * islandClearMask;
}`;

export const BUILTIN_BACKDROP_MODULES: readonly SdfBackdropModule[] = [
  {
    id: "starchart",
    slot: "backdrop3d",
    chunk: { key: "backdrop.starchart", glsl: STARCHART_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.0429, 0.05, 0.0649] },
      { key: "horizon", label: HORIZON, color: [0.0257, 0.03, 0.0388] },
      entry("haze", "星云", "Haze", [0.054, 0.058, 0.092]),
      entry("majorGrid", "星图网格", "Chart grid", [0.36, 0.5, 0.78]),
      entry("crosshair", "十字标", "Crosshairs", [0.5, 0.68, 0.96]),
      entry("starA", "星光 A", "Stars A", [0.62, 0.76, 0.96]),
      entry("starB", "星光 B", "Stars B", [0.94, 0.86, 0.7]),
    ],
  },
  {
    id: "topo",
    slot: "backdrop3d",
    chunk: { key: "backdrop.topo", glsl: TOPO_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.0323, 0.0588, 0.0608] },
      { key: "horizon", label: HORIZON, color: [0.0193, 0.0352, 0.0364] },
      entry("lowland", "低地", "Lowland", [0.0297, 0.054, 0.056]),
      entry("upland", "高地", "Upland", [0.0384, 0.0694, 0.0716]),
      entry("contour", "等高线", "Contours", [0.36, 0.62, 0.58]),
      entry("indexContour", "计曲线", "Index contours", [0.5, 0.78, 0.66]),
      entry("graticule", "经纬网", "Graticule", [0.34, 0.52, 0.56]),
    ],
  },
  {
    id: "motherboard",
    slot: "backdrop3d",
    chunk: { key: "backdrop.motherboard", glsl: MOTHERBOARD_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.0523, 0.0477, 0.0649] },
      { key: "horizon", label: HORIZON, color: [0.0314, 0.0286, 0.0388] },
      entry("subSeam", "街道", "Streets", [0.46, 0.38, 0.9]),
      entry("plateSeam", "大道", "Avenues", [0.54, 0.44, 1.0]),
      entry("glowA", "街区光 A", "District glow A", [0.5, 0.36, 1.0]),
      entry("glowB", "街区光 B", "District glow B", [0.0, 0.74, 1.0]),
    ],
  },
  {
    id: "flagstone",
    slot: "backdrop3d",
    chunk: { key: "backdrop.flagstone", glsl: FLAGSTONE_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.0608, 0.0523, 0.0453] },
      { key: "horizon", label: HORIZON, color: [0.0364, 0.0314, 0.0272] },
      entry("flagA", "石面 A", "Stone A", [0.058, 0.05, 0.0432]),
      entry("flagB", "石面 B", "Stone B", [0.0676, 0.0584, 0.0502]),
      entry("joint", "灰缝", "Joints", [0.036, 0.031, 0.027]),
    ],
  },
  {
    id: "dotgrid",
    slot: "backdrop3d",
    chunk: { key: "backdrop.dotgrid", glsl: DOTGRID_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.05, 0.05, 0.056] },
      { key: "horizon", label: HORIZON, color: [0.03, 0.03, 0.034] },
      entry("dot", "点阵", "Dots", [0.3, 0.3, 0.3]),
    ],
  },
];
