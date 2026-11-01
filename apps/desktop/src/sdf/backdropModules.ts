// Built-in `backdrop3d` modules: the world floor under the 3D diorama (`sdfStudioRenderer.ts` pass 0).
// Extracted from the former per-theme branches of `evalBackdropForTheme`, recolored in the P4 redesign.
import type { SdfBackdropModule } from "./styleTypes.ts";

// 深空星图 Deep Cosmos: anodized star-chart table with grid telemetry pulses.
const STARCHART_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 0: DEEP COSMOS (宇宙星轨 · Anodized Star-Chart Table + Linear Grid Telemetry Pulses) ──
  col = vec3(0.026, 0.040, 0.084);
  horizonCol = vec3(0.012, 0.018, 0.042);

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

  col += vec3(0.16, 0.42, 0.72) * minorGrid * 0.026 * gridFade;
  col += vec3(0.22, 0.58, 0.92) * majorGrid * 0.056 * gridFade;
  col += vec3(0.52, 0.84, 1.0) * crossMask * 0.20 * crossBreathe * gridFade;
  col += vec3(0.38, 0.82, 1.0) * (pulseX + pulseY) * 0.18 * gridFade;

  // Crisp pinpoint starlight (suppressed inside island clear zone)
  col += evalCrispWorldStars(
    wPos,
    190.0,
    0.26,
    u_time,
    vec3(0.52, 0.82, 1.0),
    vec3(1.0, 0.82, 0.48)
  ) * 0.65 * islandClearMask;
}`;

// 天空浮岛 Celestial Sky: dusk-slate cloud-sea terraces with jade breeze filaments.
const CLOUDSEA_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 1: CELESTIAL SKY (天空浮岛 · Calibrated Twilight Cloud-Sea Terraces & Breeze Filaments) ──
  col = vec3(0.046, 0.074, 0.124);
  horizonCol = vec3(0.030, 0.050, 0.090);

  // Sculpted 3D Topographic Cloud-Sea Terraces appear only outside the Intra-Island Clear Zone (islandClearMask)
  float waveHarmonic = sin(wPos.x * 0.0055 + u_time * 0.16) * 16.0 + cos(wPos.y * 0.0055 - u_time * 0.13) * 16.0;
  float field = (u_slabCount > 0) ? (max(0.0, dSmoothArch) + waveHarmonic) : ((wPos.x + wPos.y) * 0.35 + waveHarmonic);
  float stepPitch = 84.0;
  float terraceIdx = clamp(floor(field / stepPitch), 0.0, 8.0);
  float terraceFract = fract(field / stepPitch);
  float contourDist = min(terraceFract, 1.0 - terraceFract) * stepPitch;
  float contourLine = aaLine(contourDist, 0.38);
  float terraceLipShadow = exp(-terraceFract * 6.0) * 0.12;

  vec3 cloudShelfNear = vec3(0.070, 0.112, 0.176);
  vec3 cloudShelfFar = vec3(0.040, 0.066, 0.110);
  vec3 shelfCol = mix(cloudShelfNear, cloudShelfFar, terraceIdx / 8.0);
  shelfCol *= (1.0 - terraceLipShadow);
  col = mix(col, shelfCol, 0.68 * (1.0 - horizonMix * 0.6) * islandClearMask);

  // Delicate twilight celadon-gold contour rims in outer sky basin only
  float contourFade = (1.0 - terraceIdx / 9.0) * (1.0 - horizonMix * 0.8) * islandClearMask;
  col += mix(vec3(0.28, 0.68, 0.64), vec3(0.78, 0.66, 0.42), 0.4) * contourLine * 0.095 * contourFade;

  // Linear diagonal wind-breeze filaments drifting across the outer sky basin (gridFade includes islandClearMask)
  float windCoordY = (wPos.y - wPos.x * 0.42);
  float windLane = abs(fract(windCoordY / 176.0 + 0.5) - 0.5) * 176.0;
  float windLine = aaLine(windLane, 0.32);
  float windPacket = pow(0.5 + 0.5 * sin((wPos.x + wPos.y * 0.42) * 0.009 - u_time * 1.4 + floor(windCoordY / 176.0) * 2.3), 8.0);
  col += vec3(0.36, 0.80, 0.56) * windLine * windPacket * 0.13 * gridFade;

  // Subtle twilight luminous motes in outer periphery only
  col += evalCrispWorldStars(
    wPos + vec2(u_time * 6.0, -u_time * 3.0),
    210.0,
    0.20,
    u_time,
    vec3(0.38, 0.84, 0.76),
    vec3(0.92, 0.78, 0.48)
  ) * 0.45 * islandClearMask;
}`;

// 赛博夜城 Cyber Metropolis: violet-black motherboard with violet / cyan bus packets.
const MOTHERBOARD_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Precision-Milled Dark-Obsidian Motherboard & Bus Packets) ──
  col = vec3(0.026, 0.016, 0.048);
  horizonCol = vec3(0.014, 0.008, 0.028);

  float platePitch = 136.0;
  vec2 plateCell = floor(wPos / platePitch + 0.5);
  vec2 plateDist = abs(fract(wPos / platePitch + 0.5) - 0.5) * platePitch;
  float plateSeam = max(aaLine(plateDist.x, 0.0), aaLine(plateDist.y, 0.0));

  float subPitch = 34.0;
  vec2 subDist = abs(fract(wPos / subPitch + 0.5) - 0.5) * subPitch;
  float subSeam = max(aaLine(subDist.x, 0.0), aaLine(subDist.y, 0.0));

  float plateHash = hash21(plateCell);
  col += vec3(0.007, 0.012, 0.024) * step(0.55, plateHash) * (1.0 - horizonMix) * islandClearMask;

  // Orthogonal neon data packets gliding along outer X/Y motherboard buses only (gridFade includes islandClearMask)
  float packetX = aaLine(plateDist.y, 0.0) * pow(0.5 + 0.5 * sin(wPos.x * 0.016 - u_time * 2.4 + plateCell.y * 1.9), 12.0);
  float packetY = aaLine(plateDist.x, 0.0) * pow(0.5 + 0.5 * cos(wPos.y * 0.016 - u_time * 2.0 + plateCell.x * 2.7), 12.0);
  float viaBreathe = (1.0 - smoothstep(1.5, 2.8, length(plateDist))) * (0.5 + 0.5 * sin(u_time * 2.2 + plateHash * 6.283));

  col += vec3(0.46, 0.36, 0.96) * subSeam * 0.016 * gridFade;
  col += vec3(0.52, 0.42, 1.0) * plateSeam * 0.046 * gridFade;
  col += vec3(0.64, 0.54, 1.0) * packetX * 0.19 * gridFade;
  col += vec3(0.0, 0.84, 1.0) * (packetY * 0.17 + viaBreathe * 0.20) * gridFade;
}`;

// 纪念碑绿洲 Monument Oasis: night-water basin with sandstone joints and turquoise caustics.
const BASIN_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Calibrated Nocturnal Oasis Basin & Shimmering Stone Joints) ──
  col = vec3(0.034, 0.090, 0.096);
  horizonCol = vec3(0.018, 0.050, 0.056);

  float stonePitch = 144.0;
  vec2 stoneCell = floor(wPos / stonePitch + 0.5);
  vec2 stoneDist = abs(fract(wPos / stonePitch + 0.5) - 0.5) * stonePitch;
  float stoneJoint = max(aaLine(stoneDist.x, 0.0), aaLine(stoneDist.y, 0.0));
  float diagJoint = aaLine(abs(stoneDist.x + stoneDist.y - 32.0), 0.35) * step(stoneDist.x + stoneDist.y, 36.0);

  // Gentle directional water-caustic shimmer gliding across submerged stone joints
  float causticWave = 0.5 + 0.5 * sin((wPos.x * 0.011 + wPos.y * 0.009) - u_time * 1.2 + hash21(stoneCell) * 3.14);
  float causticGlint = pow(causticWave, 4.0);

  col += vec3(0.52, 0.42, 0.28) * (stoneJoint * 0.040 + diagJoint * 0.06) * gridFade;
  col += vec3(0.14, 0.56, 0.58) * stoneJoint * causticGlint * 0.08 * gridFade;

  // Subtle drifting warm golden oasis dust motes
  col += evalCrispWorldStars(
    wPos + vec2(u_time * 4.0, -u_time * 4.5),
    200.0,
    0.22,
    u_time,
    vec3(0.96, 0.76, 0.36),
    vec3(0.28, 0.84, 0.78)
  ) * 0.52 * islandClearMask;
}`;

// 石墨工作台 Graphite Studio: flat graphite floor with a world-locked dot grid.
const DOTGRID_GLSL = `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade, float islandClearMask, out vec3 col, out vec3 horizonCol) {
  col = vec3(0.050, 0.050, 0.056);
  horizonCol = vec3(0.030, 0.030, 0.034);
  float pitch = 44.0;
  vec2 cellDist = abs(fract(wPos / pitch + 0.5) - 0.5) * pitch;
  float px = max(fwidth(wPos.x), 0.5);
  float dotMask = 1.0 - smoothstep(px * 0.9, px * 1.9, length(cellDist));
  col += vec3(0.30) * dotMask * 0.30 * gridFade;
}`;

export const BUILTIN_BACKDROP_MODULES: readonly SdfBackdropModule[] = [
  { id: "starchart", slot: "backdrop3d", chunk: { key: "backdrop.starchart", glsl: STARCHART_GLSL } },
  { id: "cloudsea", slot: "backdrop3d", chunk: { key: "backdrop.cloudsea", glsl: CLOUDSEA_GLSL } },
  { id: "motherboard", slot: "backdrop3d", chunk: { key: "backdrop.motherboard", glsl: MOTHERBOARD_GLSL } },
  { id: "basin", slot: "backdrop3d", chunk: { key: "backdrop.basin", glsl: BASIN_GLSL } },
  { id: "dotgrid", slot: "backdrop3d", chunk: { key: "backdrop.dotgrid", glsl: DOTGRID_GLSL } },
];
