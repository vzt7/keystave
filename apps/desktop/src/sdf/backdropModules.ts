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

// 深空星图 Deep Cosmos: anodized star-chart table with grid telemetry pulses.
const STARCHART_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 0: DEEP COSMOS (宇宙星轨 · Anodized Star-Chart Table + Linear Grid Telemetry Pulses) ──
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  float tileStep = 160.0;
  vec2 tileId = floor(wPos / tileStep + 0.5);
  vec2 tileDist = abs(fract(wPos / tileStep + 0.5) - 0.5) * tileStep;
  float majorGrid = max(aaLine(tileDist.x, 0.0), aaLine(tileDist.y, 0.0));

  float subStep = 40.0;
  vec2 subDist = abs(fract(wPos / subStep + 0.5) - 0.5) * subStep;
  float minorGrid = max(aaLine(subDist.x, 0.0), aaLine(subDist.y, 0.0));

  // Asynchronous breathing fiducial '+' crosshairs at major intersections
  float crossHash = hash21(tileId);
  float crossBreathe = 0.55 + 0.45 * sin(u_time * 1.6 + crossHash * 6.28318);
  float crossMask = max(
    aaLine(tileDist.x, 0.0) * (1.0 - smoothstep(4.5, 6.0, tileDist.y)),
    aaLine(tileDist.y, 0.0) * (1.0 - smoothstep(4.5, 6.0, tileDist.x))
  );

  // Linear starlight telemetry packet gliding along major X/Y grid filaments (replaces circular rings)
  float pulseX = aaLine(tileDist.y, 0.0) * pow(0.5 + 0.5 * sin(wPos.x * 0.012 - u_time * 1.8 + tileId.y * 1.7), 10.0);
  float pulseY = aaLine(tileDist.x, 0.0) * pow(0.5 + 0.5 * cos(wPos.y * 0.012 - u_time * 1.5 + tileId.x * 2.1), 10.0);

  col += KS_PAL(2) * minorGrid * 0.026 * gridFade;
  col += KS_PAL(3) * majorGrid * 0.056 * gridFade;
  col += KS_PAL(4) * crossMask * 0.20 * crossBreathe * gridFade;
  col += KS_PAL(5) * (pulseX + pulseY) * 0.18 * gridFade;

  // Crisp pinpoint starlight (suppressed inside island clear zone)
  col += evalCrispWorldStars(
    wPos,
    190.0,
    0.26,
    u_time,
    KS_PAL(6),
    KS_PAL(7)
  ) * 0.65 * islandClearMask;
}`;

// 等高线图 Contour Map: a still topographic sheet whose isolines ring the documents like hills.
const TOPO_GLSL = `float ksTopoNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  // Rolling terrain that rises toward the documents
  vec2 p = wPos / 560.0;
  float terrain = ksTopoNoise(p) * 0.58 + ksTopoNoise(p * 2.07 + 5.3) * 0.28 + ksTopoNoise(p * 4.3 + 1.7) * 0.14;
  float rise = (u_slabCount > 0) ? exp(-max(0.0, dSmoothArch) / 360.0) : 0.0;
  float height = terrain * 300.0 + rise * 240.0;

  // Hypsometric tint: lowlands darker, the uplands around the documents lighter
  vec3 tint = mix(KS_PAL(2), KS_PAL(3), smoothstep(80.0, 460.0, height));
  col = mix(col, tint, 0.8 * (1.0 - horizonMix * 0.6));

  // An isoline every 22 units of height and an index contour every fifth, about one and two pixels wide;
  // where they crowd closer than a few pixels (far away, steep ground) they fade instead of shimmering
  float level = height / 22.0;
  float lw = max(fwidth(level), 1e-4);
  float minorLine = 1.0 - smoothstep(lw * 0.5, lw * 1.4, abs(fract(level + 0.5) - 0.5));
  float index = level / 5.0;
  float iw = max(fwidth(index), 1e-4);
  float indexLine = 1.0 - smoothstep(iw * 0.9, iw * 2.0, abs(fract(index + 0.5) - 0.5));
  col += KS_PAL(4) * minorLine * 0.06 * (1.0 - smoothstep(0.18, 0.45, lw)) * gridFade;
  col += KS_PAL(5) * indexLine * 0.10 * (1.0 - smoothstep(0.18, 0.45, iw)) * gridFade;

  // A faint graticule, gone before it would break up toward the horizon
  vec2 g = abs(fract(wPos / 720.0 + 0.5) - 0.5) * 720.0;
  col += KS_PAL(6) * max(aaLine(g.x, 0.0), aaLine(g.y, 0.0)) * 0.035 * gridFade * (1.0 - horizonMix);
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

// 赛博夜城 Cyber Metropolis: violet-black motherboard with violet / cyan bus packets.
const MOTHERBOARD_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Precision-Milled Dark-Obsidian Motherboard & Bus Packets) ──
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  float platePitch = 136.0;
  vec2 plateCell = floor(wPos / platePitch + 0.5);
  vec2 plateDist = abs(fract(wPos / platePitch + 0.5) - 0.5) * platePitch;
  float plateSeam = max(aaLine(plateDist.x, 0.0), aaLine(plateDist.y, 0.0));

  float subPitch = 34.0;
  vec2 subDist = abs(fract(wPos / subPitch + 0.5) - 0.5) * subPitch;
  float subSeam = max(aaLine(subDist.x, 0.0), aaLine(subDist.y, 0.0));

  float plateHash = hash21(plateCell);
  col += KS_PAL(2) * step(0.55, plateHash) * (1.0 - horizonMix) * islandClearMask;

  // Orthogonal neon data packets gliding along outer X/Y motherboard buses only (gridFade includes islandClearMask)
  float packetX = aaLine(plateDist.y, 0.0) * pow(0.5 + 0.5 * sin(wPos.x * 0.016 - u_time * 2.4 + plateCell.y * 1.9), 12.0);
  float packetY = aaLine(plateDist.x, 0.0) * pow(0.5 + 0.5 * cos(wPos.y * 0.016 - u_time * 2.0 + plateCell.x * 2.7), 12.0);
  float viaBreathe = (1.0 - smoothstep(1.5, 2.8, length(plateDist))) * (0.5 + 0.5 * sin(u_time * 2.2 + plateHash * 6.283));

  col += KS_PAL(3) * subSeam * 0.016 * gridFade;
  col += KS_PAL(4) * plateSeam * 0.046 * gridFade;
  col += KS_PAL(5) * packetX * 0.19 * gridFade;
  col += KS_PAL(6) * (packetY * 0.17 + viaBreathe * 0.20) * gridFade;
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

// 砂岩石庭 Sandstone Court: a dry floor of running-bond sandstone flags with dark mortar joints.
const FLAGSTONE_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);

  // Courses of flags, each course with its own flag length and offset (running bond)
  float courseH = 112.0;
  float course = floor(wPos.y / courseH);
  float flagW = 176.0 + 56.0 * (hash21(vec2(course, 3.7)) - 0.5);
  float along = (wPos.x + hash21(vec2(course, 9.1)) * flagW) / flagW;
  vec2 flagId = vec2(floor(along), course);
  float fy = fract(wPos.y / courseH);
  float jointX = min(fract(along), 1.0 - fract(along)) * flagW;
  float jointY = min(fy, 1.0 - fy) * courseH;
  float edgeDist = min(jointX, jointY);

  // Each flag its own tone; a warm rim inside the joints reads as a worn edge
  float tone = hash21(flagId + 17.0);
  vec3 flagCol = mix(KS_PAL(2), KS_PAL(3), tone);
  float px = max(fwidth(wPos.x), 0.5);
  float grainFade = 1.0 - smoothstep(1.5, 4.0, px);
  flagCol *= 0.97 + 0.06 * hash21(floor(wPos / 7.0)) * grainFade;
  col = mix(col, flagCol, 0.85 * islandClearMask * (1.0 - horizonMix * 0.6));

  float joint = aaLine(edgeDist, 1.1);
  float rim = (1.0 - smoothstep(1.5, 8.0, edgeDist)) * (1.0 - joint);
  col += KS_PAL(5) * rim * 0.035 * gridFade;
  col = mix(col, KS_PAL(4), joint * 0.85 * gridFade);

  // A little drifting sand dust far from the courts
  col += evalCrispWorldStars(
    wPos + vec2(u_time * 3.0, -u_time * 2.0),
    230.0,
    0.12,
    u_time,
    KS_PAL(6),
    KS_PAL(7)
  ) * 0.32 * islandClearMask;
}`;

// 石墨工作台 Graphite Studio: flat graphite floor with a world-locked dot grid.
const DOTGRID_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = KS_PAL(0);
  horizonCol = KS_PAL(1);
  float pitch = 44.0;
  vec2 cellDist = abs(fract(wPos / pitch + 0.5) - 0.5) * pitch;
  float px = max(fwidth(wPos.x), 0.5);
  float dotMask = 1.0 - smoothstep(px * 0.9, px * 1.9, length(cellDist));
  col += KS_PAL(2) * dotMask * 0.30 * gridFade;
}`;

export const BUILTIN_BACKDROP_MODULES: readonly SdfBackdropModule[] = [
  {
    id: "starchart",
    slot: "backdrop3d",
    chunk: { key: "backdrop.starchart", glsl: STARCHART_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.026, 0.04, 0.084] },
      { key: "horizon", label: HORIZON, color: [0.012, 0.018, 0.042] },
      entry("minorGrid", "细网格", "Minor grid", [0.16, 0.42, 0.72]),
      entry("majorGrid", "主网格", "Major grid", [0.22, 0.58, 0.92]),
      entry("crosshair", "十字标", "Crosshairs", [0.52, 0.84, 1.0]),
      entry("pulse", "网格脉冲", "Grid pulses", [0.38, 0.82, 1.0]),
      entry("starA", "星光 A", "Stars A", [0.52, 0.82, 1.0]),
      entry("starB", "星光 B", "Stars B", [1.0, 0.82, 0.48]),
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
      { key: "floor", label: FLOOR, color: [0.048, 0.076, 0.126] },
      { key: "horizon", label: HORIZON, color: [0.03, 0.05, 0.09] },
      entry("lowland", "低地", "Lowland", [0.042, 0.068, 0.114]),
      entry("upland", "高地", "Upland", [0.066, 0.1, 0.152]),
      entry("contour", "等高线", "Contours", [0.4, 0.66, 0.6]),
      entry("indexContour", "计曲线", "Index contours", [0.56, 0.84, 0.68]),
      entry("graticule", "经纬网", "Graticule", [0.36, 0.5, 0.66]),
    ],
  },
  {
    id: "motherboard",
    slot: "backdrop3d",
    chunk: { key: "backdrop.motherboard", glsl: MOTHERBOARD_GLSL },
    palette: [
      { key: "floor", label: FLOOR, color: [0.026, 0.016, 0.048] },
      { key: "horizon", label: HORIZON, color: [0.014, 0.008, 0.028] },
      entry("plateTint", "板块色差", "Plate tint", [0.007, 0.012, 0.024]),
      entry("subSeam", "细缝", "Fine seams", [0.46, 0.36, 0.96]),
      entry("plateSeam", "板缝", "Plate seams", [0.52, 0.42, 1.0]),
      entry("packetX", "横向数据包", "Packets X", [0.64, 0.54, 1.0]),
      entry("packetY", "纵向数据包", "Packets Y", [0.0, 0.84, 1.0]),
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
      { key: "floor", label: FLOOR, color: [0.082, 0.07, 0.058] },
      { key: "horizon", label: HORIZON, color: [0.045, 0.038, 0.032] },
      entry("flagA", "石板 A", "Flags A", [0.096, 0.082, 0.066]),
      entry("flagB", "石板 B", "Flags B", [0.114, 0.097, 0.077]),
      entry("joint", "灰缝", "Joints", [0.038, 0.032, 0.026]),
      entry("rim", "石边", "Worn edges", [0.62, 0.5, 0.34]),
      entry("dustA", "沙尘 A", "Dust A", [0.96, 0.8, 0.52]),
      entry("dustB", "沙尘 B", "Dust B", [0.42, 0.8, 0.74]),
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
