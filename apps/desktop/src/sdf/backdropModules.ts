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

// 天空浮岛 Celestial Sky (before it became the contour map): dusk-slate cloud-sea terraces with jade breeze filaments.
const CLOUDSEA_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 1: CELESTIAL SKY (天空浮岛 · Calibrated Twilight Cloud-Sea Terraces & Breeze Filaments) ──
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  // Sculpted 3D Topographic Cloud-Sea Terraces appear only outside the Intra-Island Clear Zone (islandClearMask)
  float waveHarmonic = sin(wPos.x * 0.0055 + u_time * 0.16) * 16.0 + cos(wPos.y * 0.0055 - u_time * 0.13) * 16.0;
  float field = (u_slabCount > 0) ? (max(0.0, dSmoothArch) + waveHarmonic) : ((wPos.x + wPos.y) * 0.35 + waveHarmonic);
  float stepPitch = 84.0;
  float terraceIdx = clamp(floor(field / stepPitch), 0.0, 8.0);
  float terraceFract = fract(field / stepPitch);
  float contourDist = min(terraceFract, 1.0 - terraceFract) * stepPitch;
  float contourLine = aaLine(contourDist, 0.38);
  float terraceLipShadow = exp(-terraceFract * 6.0) * 0.12;

  vec3 cloudShelfNear = KS_PAL(2);
  vec3 cloudShelfFar = KS_PAL(3);
  vec3 shelfCol = mix(cloudShelfNear, cloudShelfFar, terraceIdx / 8.0);
  shelfCol *= (1.0 - terraceLipShadow);
  col = mix(col, shelfCol, 0.68 * (1.0 - horizonMix * 0.6) * islandClearMask);

  // Delicate twilight celadon-gold contour rims in outer sky basin only
  float contourFade = (1.0 - terraceIdx / 9.0) * (1.0 - horizonMix * 0.8) * islandClearMask;
  col += mix(KS_PAL(4), KS_PAL(5), 0.4) * contourLine * 0.095 * contourFade;

  // Linear diagonal wind-breeze filaments drifting across the outer sky basin (gridFade includes islandClearMask)
  float windCoordY = (wPos.y - wPos.x * 0.42);
  float windLane = abs(fract(windCoordY / 176.0 + 0.5) - 0.5) * 176.0;
  float windLine = aaLine(windLane, 0.32);
  float windPacket = pow(0.5 + 0.5 * sin((wPos.x + wPos.y * 0.42) * 0.009 - u_time * 1.4 + floor(windCoordY / 176.0) * 2.3), 8.0);
  col += KS_PAL(6) * windLine * windPacket * 0.13 * gridFade;

  // Subtle twilight luminous motes in outer periphery only
  col += evalCrispWorldStars(
    wPos + vec2(u_time * 6.0, -u_time * 3.0),
    210.0,
    0.20,
    u_time,
    KS_PAL(7),
    KS_PAL(8)
  ) * 0.45 * islandClearMask;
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

// Night-water basin with sandstone joints and turquoise caustics (Monument Oasis before it became a dry court).
const BASIN_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Calibrated Nocturnal Oasis Basin & Shimmering Stone Joints) ──
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  float stonePitch = 144.0;
  vec2 stoneCell = floor(wPos / stonePitch + 0.5);
  vec2 stoneDist = abs(fract(wPos / stonePitch + 0.5) - 0.5) * stonePitch;
  float stoneJoint = max(aaLine(stoneDist.x, 0.0), aaLine(stoneDist.y, 0.0));
  float diagJoint = aaLine(abs(stoneDist.x + stoneDist.y - 32.0), 0.35) * step(stoneDist.x + stoneDist.y, 36.0);

  // Gentle directional water-caustic shimmer gliding across submerged stone joints
  float causticWave = 0.5 + 0.5 * sin((wPos.x * 0.011 + wPos.y * 0.009) - u_time * 1.2 + hash21(stoneCell) * 3.14);
  float causticGlint = pow(causticWave, 4.0);

  col += KS_PAL(2) * (stoneJoint * 0.040 + diagJoint * 0.06) * gridFade;
  col += KS_PAL(3) * stoneJoint * causticGlint * 0.08 * gridFade;

  // Subtle drifting warm golden oasis dust motes
  col += evalCrispWorldStars(
    wPos + vec2(u_time * 4.0, -u_time * 4.5),
    200.0,
    0.22,
    u_time,
    KS_PAL(4),
    KS_PAL(5)
  ) * 0.52 * islandClearMask;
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
  float px = max(fwidth(wPos.x), 0.5);
  float dotMask = 1.0 - smoothstep(px * 0.9, px * 1.9, length(cellDist));
  col += KS_PAL(2) * dotMask * 0.30 * gridFade * ksPatternFade(wPos, pitch);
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
    id: "cloudsea",
    slot: "backdrop3d",
    chunk: { key: "backdrop.cloudsea", glsl: CLOUDSEA_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.046, 0.074, 0.124] },
      { key: "horizon", label: HORIZON, color: [0.03, 0.05, 0.09] },
      entry("shelfNear", "近处云层", "Near cloud shelf", [0.07, 0.112, 0.176]),
      entry("shelfFar", "远处云层", "Far cloud shelf", [0.04, 0.066, 0.11]),
      entry("contourCool", "等高线冷色", "Contour cool", [0.28, 0.68, 0.64]),
      entry("contourWarm", "等高线暖色", "Contour warm", [0.78, 0.66, 0.42]),
      entry("wind", "风带", "Breeze", [0.36, 0.8, 0.56]),
      entry("starA", "微光 A", "Motes A", [0.38, 0.84, 0.76]),
      entry("starB", "微光 B", "Motes B", [0.92, 0.78, 0.48]),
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
    id: "basin",
    slot: "backdrop3d",
    chunk: { key: "backdrop.basin", glsl: BASIN_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.034, 0.09, 0.096] },
      { key: "horizon", label: HORIZON, color: [0.018, 0.05, 0.056] },
      entry("joint", "石缝", "Stone joints", [0.52, 0.42, 0.28]),
      entry("caustic", "水光", "Caustics", [0.14, 0.56, 0.58]),
      entry("moteA", "微尘 A", "Motes A", [0.96, 0.76, 0.36]),
      entry("moteB", "微尘 B", "Motes B", [0.28, 0.84, 0.78]),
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
