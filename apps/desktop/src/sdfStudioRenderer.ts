import { KeystaveCameraRig3D } from "./cameraRig3d.ts";

export interface SdfTerritorySlabInput {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  isPrinciple: boolean;
  focusAlpha: number;
  isDimmed?: boolean;
}

export interface SdfNodeSculptureInput {
  wx: number;
  wy: number;
  wz: number;
  archetypeCode: number; // 0: fact, 1: note, 2: decision, 3: principle, 4: falsified
  statusRgb: [number, number, number];
  isFocused: boolean;
  isHovered: boolean;
  isStale: boolean;
  inSpotlight: boolean;
  emphasisMix?: number;
  spotlightMix?: number;
  /** Exact [0.0 .. 1.0] visual opacity shared 1:1 with the node's floating 3D caption */
  opacity?: number;
  sculptureScale?: number;
  /** True only when the node belongs to a non-active document in file-scope mode */
  isDimmed?: boolean;
  animPhase: number;
}

export function encodeSdfNodeOpacityAttribute(
  n: Pick<SdfNodeSculptureInput, "opacity" | "spotlightMix" | "inSpotlight" | "isDimmed">,
): {
  resolvedOpacity: number;
  encodedExtraX: number;
} {
  const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
  const fallbackOpacity = n.isDimmed
    ? 0.32
    : n.spotlightMix !== undefined
      ? 0.20 + 0.80 * clamp01(n.spotlightMix)
      : n.inSpotlight
        ? 1.0
        : 0.20;
  const resolvedOpacity = n.opacity !== undefined ? clamp01(n.opacity) : fallbackOpacity;
  const encodedExtraX = n.isDimmed ? -(0.001 + resolvedOpacity) : resolvedOpacity;
  return { resolvedOpacity, encodedExtraX };
}

/**
 * GLSL world family: backdrop floor, territory slab finish and node sculpture models switch together
 * (`u_themeCode` 0-3). A canvas theme picks one through its `sdfWorld` module.
 */
export type SdfWorldId = "cosmos" | "sky" | "metropolis" | "oasis";

const SDF_WORLD_CODES: Readonly<Record<SdfWorldId, number>> = {
  cosmos: 0,
  sky: 1,
  metropolis: 2,
  oasis: 3,
};

export const SDF_WORLD_IDS = Object.keys(SDF_WORLD_CODES) as readonly SdfWorldId[];

export interface SdfStudioSceneInput {
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
  panX: number;
  panY: number;
  zoom: number;
  world: SdfWorldId;
  /** World being cross-dissolved away from; ignored once `worldMix` reaches 1. */
  prevWorld?: SdfWorldId;
  worldMix?: number;
  rig: KeystaveCameraRig3D;
  animTick: number;
  slabs: SdfTerritorySlabInput[];
  nodes: SdfNodeSculptureInput[];
}

// ============================================================================
// PASS 0: UNIFIED 3D WORLD-SPACE STAGE FLOOR & ARCHIPELAGO ENVIRONMENT SHADER
// - Projects every screen pixel onto the exact 3D World Stage Plane (Z = -22.0)
//   using KeystaveCameraRig3D inverse ray math (0.00px drift against slabs/nodes).
// - Zero circular halo/ring clutter; uses linear/directional world micro-animations
//   and supports continuous dual-theme cross-dissolve (u_prevThemeCode -> u_themeCode).
// ============================================================================

const BACKDROP_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
out vec2 v_ndc;
void main() {
  v_ndc = a_corner;
  gl_Position = vec4(a_corner, 0.99, 1.0);
}
`;

const BACKDROP_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_ndc;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_themeCode;     // 0: Deep Cosmos, 1: Celestial Sky, 2: Cyber Metropolis, 3: Monument Oasis
uniform int u_prevThemeCode; // previous theme code during smooth theme transition
uniform float u_themeMix;    // 0.0 -> 1.0 smooth transition progress
uniform float u_time;

uniform int u_slabCount;
uniform vec4 u_slabBounds[16]; // minX, minY, maxX, maxY
uniform vec2 u_slabMeta[16];   // isPrinciple, focusAlpha

uniform int u_nodeCount;
uniform vec4 u_nodePosType[96];
uniform vec4 u_nodeColorFocus[96];

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float sdRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float opSmoothUnion(float d1, float d2, float k) {
  float h = clamp(0.5 + 0.5 * (d2 - d1) / max(k, 0.0001), 0.0, 1.0);
  return mix(d2, d1, h) - k * h * (1.0 - h);
}

// 1-pixel hardware-derivative anti-aliased line (razor-sharp at any zoom or tilt)
float aaLine(float dist, float halfWidthWorld) {
  float fw = max(fwidth(dist), 1e-3);
  return 1.0 - smoothstep(halfWidthWorld - fw * 0.65, halfWidthWorld + fw * 0.65, abs(dist));
}

// 1-pixel hardware-derivative anti-aliased step
float aaStep(float edge, float x) {
  float fw = max(fwidth(x - edge), 1e-3);
  return smoothstep(edge - fw * 0.65, edge + fw * 0.65, x);
}

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// Crisp world-space starfield / dust motes locked to 3D floor coordinates (zero blur)
vec3 evalCrispWorldStars(vec2 worldP, float cellSize, float density, float time, vec3 tintA, vec3 tintB) {
  float px = max(fwidth(worldP.x), 0.5);
  vec2 gv = fract(worldP / cellSize) - 0.5;
  vec2 id = floor(worldP / cellSize);
  vec2 rnd = hash22(id);
  if (rnd.x > density) return vec3(0.0);

  vec2 offset = (rnd - 0.5) * 0.68;
  vec2 d = (gv - offset) * cellSize;
  float r = length(d);

  float core = 1.0 - smoothstep(px * 0.6, px * 2.0, r);
  float glow = exp(-r / max(px * 3.2, 1.0)) * 0.28;
  float twinkle = 0.65 + 0.35 * sin(time * (1.3 + rnd.y * 1.8) + rnd.x * 50.0);

  vec3 sCol = mix(tintA, tintB, rnd.y);
  return sCol * (core + glow) * twinkle;
}

vec3 evalBackdropForTheme(
  int theme,
  vec2 wPos,
  float dArchipelago,
  float dSmoothArch,
  float horizonMix
) {
  vec3 col = vec3(0.03, 0.04, 0.08);
  vec3 horizonCol = vec3(0.015, 0.022, 0.048);
  // Intra-Island Clear Zone (方案 B · 岛内净空区):
  // Completely suppresses background grids, contour rings, and moving light streams inside and
  // immediately around document islands (dArchipelago <= -10), smoothly revealing environmental
  // textures and animations only in the outer periphery (dArchipelago >= 108).
  float islandClearMask = (u_slabCount > 0) ? smoothstep(-10.0, 108.0, dArchipelago) : 1.0;
  float gridFade = (1.0 - horizonMix * 0.85) * islandClearMask;

  if (theme == 0) {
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
  } else if (theme == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Calibrated Twilight Cloud-Sea Terraces & Breeze Filaments) ──
    col = vec3(0.024, 0.048, 0.088);
    horizonCol = vec3(0.016, 0.034, 0.068);

    // Sculpted 3D Topographic Cloud-Sea Terraces appear only outside the Intra-Island Clear Zone (islandClearMask)
    float waveHarmonic = sin(wPos.x * 0.0055 + u_time * 0.16) * 16.0 + cos(wPos.y * 0.0055 - u_time * 0.13) * 16.0;
    float field = (u_slabCount > 0) ? (max(0.0, dSmoothArch) + waveHarmonic) : ((wPos.x + wPos.y) * 0.35 + waveHarmonic);
    float stepPitch = 84.0;
    float terraceIdx = clamp(floor(field / stepPitch), 0.0, 8.0);
    float terraceFract = fract(field / stepPitch);
    float contourDist = min(terraceFract, 1.0 - terraceFract) * stepPitch;
    float contourLine = aaLine(contourDist, 0.38);
    float terraceLipShadow = exp(-terraceFract * 6.0) * 0.12;

    vec3 cloudShelfNear = vec3(0.042, 0.086, 0.142);
    vec3 cloudShelfFar = vec3(0.020, 0.040, 0.076);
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
    col += vec3(0.38, 0.78, 0.72) * windLine * windPacket * 0.13 * gridFade;

    // Subtle twilight luminous motes in outer periphery only
    col += evalCrispWorldStars(
      wPos + vec2(u_time * 6.0, -u_time * 3.0),
      210.0,
      0.20,
      u_time,
      vec3(0.38, 0.84, 0.76),
      vec3(0.92, 0.78, 0.48)
    ) * 0.45 * islandClearMask;
  } else if (theme == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Precision-Milled Dark-Obsidian Motherboard & Bus Packets) ──
    col = vec3(0.018, 0.022, 0.046);
    horizonCol = vec3(0.010, 0.012, 0.030);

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

    col += vec3(0.0, 0.72, 0.90) * subSeam * 0.016 * gridFade;
    col += vec3(0.0, 0.84, 1.0) * plateSeam * 0.046 * gridFade;
    col += vec3(0.0, 0.92, 1.0) * packetX * 0.19 * gridFade;
    col += vec3(0.92, 0.22, 0.60) * (packetY * 0.17 + viaBreathe * 0.20) * gridFade;
  } else {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Calibrated Nocturnal Oasis Basin & Shimmering Stone Joints) ──
    col = vec3(0.022, 0.062, 0.088);
    horizonCol = vec3(0.015, 0.032, 0.054);

    float stonePitch = 144.0;
    vec2 stoneCell = floor(wPos / stonePitch + 0.5);
    vec2 stoneDist = abs(fract(wPos / stonePitch + 0.5) - 0.5) * stonePitch;
    float stoneJoint = max(aaLine(stoneDist.x, 0.0), aaLine(stoneDist.y, 0.0));
    float diagJoint = aaLine(abs(stoneDist.x + stoneDist.y - 32.0), 0.35) * step(stoneDist.x + stoneDist.y, 36.0);

    // Gentle directional water-caustic shimmer gliding across submerged stone joints
    float causticWave = 0.5 + 0.5 * sin((wPos.x * 0.011 + wPos.y * 0.009) - u_time * 1.2 + hash21(stoneCell) * 3.14);
    float causticGlint = pow(causticWave, 4.0);

    col += vec3(0.14, 0.48, 0.52) * (stoneJoint * (0.052 + causticGlint * 0.07) + diagJoint * 0.08) * gridFade;

    // Subtle drifting warm golden oasis dust motes
    col += evalCrispWorldStars(
      wPos + vec2(u_time * 4.0, -u_time * 4.5),
      200.0,
      0.22,
      u_time,
      vec3(0.96, 0.76, 0.36),
      vec3(0.28, 0.84, 0.78)
    ) * 0.52 * islandClearMask;
  }

  // Gentle, understated contact shadow under islands so territory blocks blend softly into the floor
  if (u_slabCount > 0) {
    float islandAO = exp(-max(0.0, dArchipelago) / 26.0) * 0.16;
    col *= (1.0 - islandAO);
  }

  return mix(col, horizonCol, horizonMix);
}

void main() {
  // Reconstruct exact logical screen & canvasWorld coordinates matching SLAB/NODE shaders 1:1
  vec2 physFrag = vec2(gl_FragCoord.x, u_viewport.y - gl_FragCoord.y);
  vec2 logicalScreen = physFrag / max(u_dpr, 1.0);
  vec2 canvasWorld = (logicalScreen - u_pan) / max(u_zoom, 0.05);

  vec2 uvCam = canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uvCam.x * u_rightAxis + uvCam.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uvCam.x * u_rightAxis + uvCam.y * u_screenDownAxis);
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;

  // Intersect ray with both the Unified 3D World Stage Plane (Z = -22.0) and the Island Top Deck Plane (Z = 0.0)
  // so the Intra-Island Clear Zone covers both the screen-space island deck and its floor projection with 0 parallax leak.
  vec3 pFloor = pPlane + raySlope * ((-22.0 - pPlane.z) / slopeZ);
  vec3 pTopDeck = pPlane + raySlope * ((0.0 - pPlane.z) / slopeZ);
  vec2 wPos = pFloor.xy;

  // Evaluate exact signed distance to the Territory Island Archipelago
  float dArchipelago = 1e5;
  float dSmoothArch = 1e5;

  for (int i = 0; i < 16; i++) {
    if (i >= u_slabCount) break;
    vec4 sb = u_slabBounds[i];
    vec2 sc = 0.5 * (sb.xy + sb.zw);
    vec2 sh = max(vec2(110.0, 80.0), 0.5 * (sb.zw - sb.xy));
    float dFloor = sdRoundBox2D(wPos - sc, sh, 18.0);
    float dTop = sdRoundBox2D(pTopDeck.xy - sc, sh, 18.0);
    float d = min(dFloor, dTop);
    dSmoothArch = (i == 0) ? d : opSmoothUnion(dSmoothArch, d, 54.0);
    if (d < dArchipelago) {
      dArchipelago = d;
    }
  }

  // Camera depth for smooth 3D aerial perspective horizon blend
  vec3 dFromLook = pFloor - u_lookAt;
  float camDepth = dot(dFromLook, u_depthAxis);
  float radialDist = length(wPos - u_lookAt.xy);
  float horizonMix = clamp(smoothstep(900.0, 3400.0, radialDist) + smoothstep(450.0, 2200.0, camDepth) * 0.45, 0.0, 1.0);

  vec3 col = evalBackdropForTheme(u_themeCode, wPos, dArchipelago, dSmoothArch, horizonMix);
  if (u_themeMix < 0.999 && u_prevThemeCode != u_themeCode) {
    vec3 prevCol = evalBackdropForTheme(u_prevThemeCode, wPos, dArchipelago, dSmoothArch, horizonMix);
    float localMix = smoothstep(0.0, 1.0, clamp(u_themeMix, 0.0, 1.0));
    col = mix(prevCol, col, localMix);
  }

  col = acesFilm(col);

  // Subtle blue-noise dither for 100% band-free precision
  float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  fragColor = vec4(col + dither, 1.0);
}
`;

// ============================================================================
// PASS 1: SEMI-TRANSLUCENT ARCHITECTURAL 3D TERRITORY ISLANDS
// - Lightweight, low-opacity by default (0.24..0.52 alpha) so territory blocks
//   never overpower the 3D scene or nodes; brightens smoothly on hover/focus.
// ============================================================================

const SLAB_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_bounds; // minX, minY, maxX, maxY
layout(location = 2) in vec2 a_meta;   // isPrinciple, focusAlpha

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;

out vec2 v_canvasWorld;
out vec4 v_bounds;
out vec2 v_meta;

vec2 projectWorldToCanvas(vec3 w) {
  vec3 d = w - u_lookAt;
  float cx = dot(d, u_rightAxis);
  float cy = dot(d, u_screenDownAxis);
  float cz = dot(d, u_depthAxis);
  float wClip = clamp(1.0 + u_perspK * cz, 0.42, 2.2);
  float s = 1.0 / wClip;
  return u_lookAt.xy + vec2(cx * s, cy * s);
}

void main() {
  float pad = 54.0;
  vec3 c0 = vec3(a_bounds.x - pad, a_bounds.y - pad, -22.0);
  vec3 c1 = vec3(a_bounds.z + pad, a_bounds.y - pad, -22.0);
  vec3 c2 = vec3(a_bounds.z + pad, a_bounds.w + pad, -22.0);
  vec3 c3 = vec3(a_bounds.x - pad, a_bounds.w + pad, -22.0);
  vec3 c4 = vec3(a_bounds.x - pad, a_bounds.y - pad, 16.0);
  vec3 c5 = vec3(a_bounds.z + pad, a_bounds.y - pad, 16.0);
  vec3 c6 = vec3(a_bounds.z + pad, a_bounds.w + pad, 16.0);
  vec3 c7 = vec3(a_bounds.x - pad, a_bounds.w + pad, 16.0);

  vec2 p0 = projectWorldToCanvas(c0);
  vec2 p1 = projectWorldToCanvas(c1);
  vec2 p2 = projectWorldToCanvas(c2);
  vec2 p3 = projectWorldToCanvas(c3);
  vec2 p4 = projectWorldToCanvas(c4);
  vec2 p5 = projectWorldToCanvas(c5);
  vec2 p6 = projectWorldToCanvas(c6);
  vec2 p7 = projectWorldToCanvas(c7);

  vec2 minP = min(min(min(p0, p1), min(p2, p3)), min(min(p4, p5), min(p6, p7)));
  vec2 maxP = max(max(max(p0, p1), max(p2, p3)), max(max(p4, p5), max(p6, p7)));

  vec2 cwPos = mix(minP, maxP, a_corner * 0.5 + 0.5);
  v_canvasWorld = cwPos;
  v_bounds = a_bounds;
  v_meta = a_meta;

  vec2 logicalScreen = u_pan + cwPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.5, 1.0);
}
`;

const SLAB_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
in vec4 v_bounds;
in vec2 v_meta;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_themeCode;     // 0: cosmos, 1: sky, 2: cyber, 3: oasis
uniform int u_prevThemeCode; // previous theme during transition
uniform float u_themeMix;    // 0.0 -> 1.0 smooth transition progress
uniform float u_time;
uniform int u_nodeCount;
uniform vec4 u_nodePosType[96];    // xyz = world pos, w = archetype
uniform vec4 u_nodeColorFocus[96]; // rgb = status color, w = focus/hover boost

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float sdRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec2 gradRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  vec2 g = (q.x > 0.0 && q.y > 0.0) ? normalize(max(q, 1e-4)) : step(q.yx, q.xy);
  return sign(p) * g;
}

float aaLine(float dist, float halfWidthWorld) {
  float fw = max(fwidth(dist), 1e-3);
  return 1.0 - smoothstep(halfWidthWorld - fw * 0.65, halfWidthWorld + fw * 0.65, abs(dist));
}

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec4 evalSlabForTheme(
  int theme,
  vec3 pTop,
  vec2 center,
  float dTop,
  float topMask,
  float sideMask,
  float slabMask,
  float shadowAlpha,
  float isPrinciple,
  float focusAlpha,
  float nodeAO,
  float seam,
  float fiducialCross,
  float cellBreathe,
  float outerChamfer,
  float perimFlow
) {
  vec3 topAlbedo;
  vec3 sideChassisAlbedo;
  vec3 rimHighlightCol;

  if (theme == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Deep Twilight Slate-Jade Sanctuary + Champagne Gold Trim) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.068, 0.114, 0.162) : vec3(0.048, 0.088, 0.138);
    sideChassisAlbedo = vec3(0.036, 0.070, 0.112);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.92, 0.76, 0.36) : vec3(0.24, 0.82, 0.68);
  } else if (theme == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Matte Obsidian-Carbon Plinth + Neon Cyan/Magenta Trim) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.068, 0.046, 0.118) : vec3(0.038, 0.048, 0.094);
    sideChassisAlbedo = vec3(0.024, 0.032, 0.068);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.95, 0.25, 0.68) : vec3(0.04, 0.88, 1.0);
  } else if (theme == 3) {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Warm Dusk Sandstone-Terracotta + Oasis Jade Trim) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.24, 0.15, 0.13) : vec3(0.20, 0.13, 0.12);
    sideChassisAlbedo = vec3(0.11, 0.07, 0.07);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.94, 0.72, 0.28) : vec3(0.18, 0.80, 0.72);
  } else {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Anodized Starlight Indigo Plinth + Brass/Cyan Trim) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.12, 0.13, 0.23) : vec3(0.075, 0.105, 0.195);
    sideChassisAlbedo = vec3(0.045, 0.065, 0.125);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.96, 0.78, 0.32) : vec3(0.32, 0.78, 1.0);
  }

  // Keep internal slab deck ultra-quiet in Celestial Sky & Cyber Metropolis so nodes/edges stay crystal-clear
  float internalPatternWeight = (theme == 1 || theme == 2) ? 0.28 : 0.85;
  topAlbedo += rimHighlightCol * (seam * 0.016 + fiducialCross * 0.08 * cellBreathe) * internalPatternWeight;
  topAlbedo *= (1.0 - nodeAO * topMask);

  vec3 slabColor = topAlbedo * topMask + mix(sideChassisAlbedo, rimHighlightCol, 0.22 + perimFlow * 0.18) * sideMask;
  slabColor += rimHighlightCol * outerChamfer * (0.34 + focusAlpha * 0.38 + perimFlow * 0.26);

  // Clean, supportive island deck opacity (stronger matte backing in Sky & Cyber so islands form a clear reading stage)
  float baseDeckOpacity = (theme == 1 || theme == 2) ? 0.44 : 0.24;
  float deckAlpha = (baseDeckOpacity + focusAlpha * 0.26) * topMask;
  float edgeAlpha = (0.46 + focusAlpha * 0.32) * sideMask;
  float borderAlpha = outerChamfer * (0.30 + focusAlpha * 0.34);
  float bodyAlpha = clamp(deckAlpha + edgeAlpha + borderAlpha, 0.0, 0.84);

  vec3 shadowTint = vec3(0.008, 0.014, 0.032);
  float finalAlpha = clamp(bodyAlpha + shadowAlpha, 0.0, 0.82);
  vec3 finalRgb = mix(shadowTint, slabColor, clamp(bodyAlpha / max(finalAlpha, 1e-4), 0.0, 1.0));
  return vec4(finalRgb, finalAlpha);
}

void main() {
  vec2 center = 0.5 * (v_bounds.xy + v_bounds.zw);
  vec2 halfSize = max(vec2(110.0, 80.0), 0.5 * (v_bounds.zw - v_bounds.xy));
  float isPrinciple = v_meta.x;
  float rawFocus = v_meta.y;
  float isDimmed = step(rawFocus, -0.01);
  float focusAlpha = max(0.0, rawFocus);

  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;

  // Sleek 9px bevelled architectural plinth instead of a heavy 22px slab
  vec3 pTop = pPlane + raySlope * ((0.0 - pPlane.z) / slopeZ);
  vec3 pBot = pPlane + raySlope * ((-9.0 - pPlane.z) / slopeZ);
  vec3 pShadow = pPlane + raySlope * ((-16.0 - pPlane.z) / slopeZ);

  float cornerR = 18.0;
  float dTop = sdRoundBox2D(pTop.xy - center, halfSize, cornerR);
  float dBot = sdRoundBox2D(pBot.xy - center, halfSize + vec2(4.0), cornerR + 3.0);
  float dShadow = sdRoundBox2D(pShadow.xy - center - vec2(5.0, 8.0), halfSize + vec2(5.0), cornerR + 6.0);

  float fwTop = clamp(fwidth(dTop), 0.5, 2.5);
  float fwBot = clamp(fwidth(dBot), 0.5, 2.5);
  float topMask = 1.0 - smoothstep(-fwTop * 0.5, fwTop * 0.5, dTop);
  float sideMask = (1.0 - smoothstep(-fwBot * 0.5, fwBot * 0.5, dBot)) * (1.0 - topMask);
  float slabMask = clamp(topMask + sideMask, 0.0, 1.0);

  float shadowAlpha = (1.0 - smoothstep(-4.0, 22.0, dShadow)) * (0.12 + focusAlpha * 0.10) * (1.0 - slabMask);
  if (slabMask < 0.003 && shadowAlpha < 0.003) {
    discard;
  }

  // Soft contact AO under each 3D node
  float nodeAO = 0.0;
  for (int i = 0; i < 96; i++) {
    if (i >= u_nodeCount) break;
    vec3 np = u_nodePosType[i].xyz;
    if (
      np.x < v_bounds.x - 40.0 || np.x > v_bounds.z + 40.0 ||
      np.y < v_bounds.y - 40.0 || np.y > v_bounds.w + 40.0
    ) {
      continue;
    }
    float lift = max(0.0, np.z);
    float nodeAlphaWeight = clamp(u_nodeColorFocus[i].w, 0.0, 1.0);
    vec2 shadowCenter = np.xy + vec2(2.5 + lift * 0.2, 3.8 + lift * 0.25);
    float distS = length(pTop.xy - shadowCenter);
    float shadowRadius = 16.0 + lift * 0.35;
    float softPenumbra = exp(- (distS * distS) / (2.0 * shadowRadius * shadowRadius * 0.36));
    nodeAO = max(nodeAO, clamp(softPenumbra * 0.28 * nodeAlphaWeight, 0.0, 0.42));
  }

  float tilePitch = 56.0;
  vec2 tileCell = floor(pTop.xy / tilePitch + 0.5);
  vec2 tileDist = abs(fract(pTop.xy / tilePitch + 0.5) - 0.5) * tilePitch;
  float seam = max(aaLine(tileDist.x, 0.0), aaLine(tileDist.y, 0.0));
  float cellHash = hash21(tileCell);
  float cellBreathe = pow(0.5 + 0.5 * sin(u_time * 1.5 + cellHash * 6.28318), 3.0) * (1.0 - isDimmed * 0.85);
  float fiducialCross = max(
    aaLine(tileDist.x, 0.0) * (1.0 - smoothstep(2.5, 3.8, tileDist.y)),
    aaLine(tileDist.y, 0.0) * (1.0 - smoothstep(2.5, 3.8, tileDist.x))
  );

  vec2 localXY = pTop.xy - center;
  float perimAngle = atan(localXY.y, localXY.x);
  float perimFlow = pow(0.5 + 0.5 * sin(perimAngle * 2.0 - u_time * 1.15 + center.x * 0.005), 5.0) * (1.0 - isDimmed);
  float outerChamfer = aaLine(dTop + 0.8, 0.55) * topMask;

  vec4 curOut = evalSlabForTheme(
    u_themeCode, pTop, center, dTop, topMask, sideMask, slabMask, shadowAlpha,
    isPrinciple, focusAlpha, nodeAO, seam, fiducialCross, cellBreathe, outerChamfer, perimFlow
  );

  if (u_themeMix < 0.999 && u_prevThemeCode != u_themeCode) {
    vec4 prevOut = evalSlabForTheme(
      u_prevThemeCode, pTop, center, dTop, topMask, sideMask, slabMask, shadowAlpha,
      isPrinciple, focusAlpha, nodeAO, seam, fiducialCross, cellBreathe, outerChamfer, perimFlow
    );
    float localMix = smoothstep(0.0, 1.0, clamp(u_themeMix, 0.0, 1.0));
    curOut = mix(prevOut, curOut, localMix);
  }

  if (isDimmed > 0.5) {
    float luma = dot(curOut.rgb, vec3(0.299, 0.587, 0.114));
    curOut.rgb = mix(curOut.rgb, vec3(luma * 0.72), 0.88);
    curOut.a *= 0.45;
  }

  vec3 slabTone = acesFilm(curOut.rgb);
  float effSlabAlpha = curOut.a * curOut.a;
  fragColor = vec4(slabTone * curOut.a * effSlabAlpha, effSlabAlpha);
}
`;

// ============================================================================
// PASS 2: 3D NODE SCULPTURES (4 DISTINCT THEME MODEL FAMILIES + PBR + MORPH)
// - Theme 0 (Deep Cosmos): Armillary Orreries, Star Crystals & Observatory Domes
// - Theme 1 (Celestial Sky): Billowing 3D Cloud Cushions, Pagoda Eaves & Moon-Gates
// - Theme 2 (Cyber Metropolis): Louvered Mainframes, Holo-Cubes & Twin Skyscrapers
// - Theme 3 (Monument Oasis): Tapered Obelisks, Totem Cairns, Ziggurats & Desert Arches
// ============================================================================

const NODE_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posType;    // wx, wy, wz, archetypeCode
layout(location = 2) in vec4 a_colorFocus; // r, g, b, focusFlags
layout(location = 3) in vec3 a_extra;      // inSpotlight, animPhase, sculptureScale

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;

out vec2 v_canvasWorld;
flat out vec4 v_posType;
flat out vec4 v_colorFocus;
flat out vec3 v_extra;

vec2 projectWorldToCanvas(vec3 w) {
  vec3 d = w - u_lookAt;
  float cx = dot(d, u_rightAxis);
  float cy = dot(d, u_screenDownAxis);
  float cz = dot(d, u_depthAxis);
  float wClip = clamp(1.0 + u_perspK * cz, 0.42, 2.2);
  float s = 1.0 / wClip;
  return u_lookAt.xy + vec2(cx * s, cy * s);
}

void main() {
  vec3 basePos = a_posType.xyz;
  float nodeScale = clamp(a_extra.z > 0.1 ? a_extra.z : 1.0, 0.75, 1.55);
  float rx = 40.0 * nodeScale;
  float ry = 40.0 * nodeScale;
  float zMin = -4.0 * nodeScale;
  float zMax = 58.0 * nodeScale;

  vec3 c0 = basePos + vec3(-rx, -ry, zMin);
  vec3 c1 = basePos + vec3( rx, -ry, zMin);
  vec3 c2 = basePos + vec3( rx,  ry, zMin);
  vec3 c3 = basePos + vec3(-rx,  ry, zMin);
  vec3 c4 = basePos + vec3(-rx, -ry, zMax);
  vec3 c5 = basePos + vec3( rx, -ry, zMax);
  vec3 c6 = basePos + vec3( rx,  ry, zMax);
  vec3 c7 = basePos + vec3(-rx,  ry, zMax);

  vec2 p0 = projectWorldToCanvas(c0);
  vec2 p1 = projectWorldToCanvas(c1);
  vec2 p2 = projectWorldToCanvas(c2);
  vec2 p3 = projectWorldToCanvas(c3);
  vec2 p4 = projectWorldToCanvas(c4);
  vec2 p5 = projectWorldToCanvas(c5);
  vec2 p6 = projectWorldToCanvas(c6);
  vec2 p7 = projectWorldToCanvas(c7);

  vec2 minP = min(min(min(p0, p1), min(p2, p3)), min(min(p4, p5), min(p6, p7)));
  vec2 maxP = max(max(max(p0, p1), max(p2, p3)), max(max(p4, p5), max(p6, p7)));

  vec2 cwPos = mix(minP, maxP, a_corner * 0.5 + 0.5);
  v_canvasWorld = cwPos;
  v_posType = a_posType;
  v_colorFocus = a_colorFocus;
  v_extra = a_extra;

  vec2 logicalScreen = u_pan + cwPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.2, 1.0);
}
`;

const NODE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
flat in vec4 v_posType;
flat in vec4 v_colorFocus;
flat in vec3 v_extra;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_themeCode;
uniform int u_prevThemeCode;
uniform float u_themeMix;
uniform float u_time;

out vec4 fragColor;

float sdSphere(vec3 p, float s) {
  return length(p) - s;
}

float sdCappedCylinder(vec3 p, float r, float h) {
  vec2 d = abs(vec2(length(p.xy), p.z)) - vec2(r, h);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + vec3(r);
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float sdOctahedron(vec3 p, float s) {
  p = abs(p);
  return (p.x + p.y + p.z - s) * 0.57735027;
}

float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xy) - t.x, p.z);
  return length(q) - t.y;
}

float opSmoothUnion(float d1, float d2, float k) {
  float h = clamp(0.5 + 0.5 * (d2 - d1) / max(k, 0.0001), 0.0, 1.0);
  return mix(d2, d1, h) - k * h * (1.0 - h);
}

mat2 rot2D(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

// Billowing 4-lobe 3D cloud cushion pedestal for Theme 1 (Celestial Sky)
float sdCloudCushion(vec3 p) {
  float c0 = sdSphere((p - vec3(0.0, 0.0, 4.0)) * vec3(1.0, 1.0, 1.45), 9.6);
  float c1 = sdSphere(p - vec3(6.8, 2.2, 3.2), 6.2);
  float c2 = sdSphere(p - vec3(-6.4, 2.8, 3.0), 6.0);
  float c3 = sdSphere(p - vec3(0.4, -6.4, 3.0), 5.8);
  return opSmoothUnion(opSmoothUnion(c0, c1, 2.6), opSmoothUnion(c2, c3, 2.6), 2.6);
}

// Theme 0: Deep Cosmos (宇宙星轨 — Armillary Orreries, Star Crystals & Observatory Domes)
vec2 mapSculptureCosmos(vec3 p, int arch, float time, float phase, float bob) {
  float plinth = sdCappedCylinder(p - vec3(0.0, 0.0, 2.2), 11.8, 2.2);
  float dBody = plinth;
  float dAccent = 1e5;

  if (arch == 0) {
    // Dual-Gimbal Armillary Sphere Orrery (双环浑天仪)
    float stem = sdCappedCylinder(p - vec3(0.0, 0.0, 9.5), 4.6, 6.5);
    dBody = opSmoothUnion(plinth, stem, 0.8);
    vec3 pCenter = p - vec3(0.0, 0.0, 23.5 + bob);
    float core = sdSphere(pCenter, 5.2);
    vec3 r1 = pCenter;
    r1.xy = rot2D(time * 0.85 + phase) * r1.xy;
    r1.xz = rot2D(0.55) * r1.xz;
    vec3 r2 = pCenter;
    r2.xy = rot2D(-time * 0.65 - phase) * r2.xy;
    r2.yz = rot2D(-0.55) * r2.yz;
    float rings = min(sdTorus(r1, vec2(10.8, 0.9)), sdTorus(r2, vec2(8.6, 0.8)));
    dBody = min(dBody, rings);
    dAccent = core;
  } else if (arch == 1) {
    // Astral Bipyramid Star-Crystal & Equatorial Halo
    float baseCone = sdCappedCylinder(p - vec3(0.0, 0.0, 5.0), 8.2, 2.8);
    dBody = opSmoothUnion(plinth, baseCone, 0.8);
    vec3 pGem = p - vec3(0.0, 0.0, 20.5 + bob * 1.2);
    pGem.xy = rot2D(time * 0.6 + phase) * pGem.xy;
    float gem = sdOctahedron(pGem * vec3(1.0, 1.0, 0.72), 12.6);
    dBody = min(dBody, gem);
    float eqRing = sdTorus(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), vec2(11.6, 0.85));
    float core = sdSphere(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), 4.6);
    dAccent = min(eqRing, core);
  } else if (arch == 2) {
    // Deep-Space Observatory Dome & Radio Spire (天文台穹顶与信标塔)
    float drum = sdCappedCylinder(p - vec3(0.0, 0.0, 8.5), 10.2, 6.2);
    float dome = sdSphere(p - vec3(0.0, 0.0, 14.5), 10.0);
    float spire = sdCappedCylinder(p - vec3(5.2, 0.0, 21.0), 1.4, 9.5);
    dBody = opSmoothUnion(plinth, opSmoothUnion(drum, dome, 0.6), 0.6);
    dBody = min(dBody, spire);
    float beacon = sdSphere(p - vec3(5.2, 0.0, 32.5 + bob * 0.6), 2.8);
    float waistRing = sdTorus(p - vec3(0.0, 0.0, 14.2), vec2(10.6, 0.85));
    dAccent = min(beacon, waistRing);
  } else if (arch == 3) {
    // Grand Triple-Ring Planetarium (三环星象圣殿)
    float dial = sdCappedCylinder(p - vec3(0.0, 0.0, 5.2), 12.6, 3.0);
    vec3 pC = p - vec3(0.0, 0.0, 22.0 + bob);
    vec3 a1 = pC; a1.xz = rot2D(time * 0.5 + phase) * a1.xz;
    vec3 a2 = pC; a2.yz = rot2D(-time * 0.6 + phase) * a2.yz;
    float cage = min(sdTorus(a1, vec2(12.2, 1.0)), sdTorus(a2, vec2(9.8, 0.9)));
    dBody = min(opSmoothUnion(plinth, dial, 0.8), cage);
    vec3 pStar = pC;
    pStar.xy = rot2D(time * 0.8) * pStar.xy;
    dAccent = min(sdOctahedron(pStar, 6.8), sdTorus(p - vec3(0.0, 0.0, 8.2), vec2(11.4, 0.85)));
  } else {
    // Cleaved Asteroid Monolith
    vec3 pShard = p - vec3(0.0, 0.0, 14.5);
    pShard.xz = rot2D(0.28) * pShard.xz;
    float rock = sdOctahedron(pShard * vec3(1.0, 1.0, 0.75), 13.5);
    float cleft = abs(pShard.x * 0.8 + pShard.z * 0.45 - 1.0) - 1.5;
    dBody = opSmoothUnion(plinth, max(rock, -cleft), 0.7);
    dAccent = sdSphere(p - vec3(0.4, 0.0, 14.0), 4.2);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}

// Theme 1: Celestial Sky (天空浮岛 — Billowing 3D Cloud Cushions, Flying-Eave Pagodas & Moon-Gates)
vec2 mapSculptureSky(vec3 p, int arch, float time, float phase, float bob) {
  float cloudBase = sdCloudCushion(p);
  float dBody = cloudBase;
  float dAccent = 1e5;

  if (arch == 0) {
    // Sky Lantern Pagoda on Billowing Cloud (云端天灯阁)
    float coreShaft = sdRoundBox(p - vec3(0.0, 0.0, 14.0), vec3(5.6, 5.6, 6.5), 1.4);
    float roofEave = sdRoundBox(p - vec3(0.0, 0.0, 21.5), vec3(11.4, 11.4, 1.2), 1.0);
    float roofCap = sdOctahedron((p - vec3(0.0, 0.0, 24.5)) * vec3(0.75, 0.75, 1.3), 7.2);
    dBody = opSmoothUnion(cloudBase, min(coreShaft, opSmoothUnion(roofEave, roofCap, 1.2)), 1.6);
    float lanternHeart = sdSphere(p - vec3(0.0, 0.0, 14.5), 6.2);
    float finial = sdSphere(p - vec3(0.0, 0.0, 29.5 + bob), 3.0);
    dAccent = min(lanternHeart, finial);
  } else if (arch == 1) {
    // Twisted Wind-Chime Spire & Orbiting Jade Pearls (御风螺旋晶柱)
    vec3 pTwist = p - vec3(0.0, 0.0, 18.5 + bob);
    pTwist.xy = rot2D(pTwist.z * 0.12 + time * 0.6 + phase) * pTwist.xy;
    float spire = sdRoundBox(pTwist, vec3(4.5, 4.5, 10.5), 1.6);
    dBody = opSmoothUnion(cloudBase, spire, 1.8);
    float ang = time * 1.1 + phase;
    vec2 orbitOff = vec2(cos(ang), sin(ang)) * 9.6;
    float pearl1 = sdSphere(p - vec3(orbitOff, 17.5 + bob), 2.8);
    float pearl2 = sdSphere(p - vec3(-orbitOff, 21.5 - bob), 2.5);
    float topGem = sdOctahedron(p - vec3(0.0, 0.0, 32.0 + bob), 4.2);
    dAccent = min(topGem, min(pearl1, pearl2));
  } else if (arch == 2) {
    // Three-Tier Flying-Eave Sanctuary Pagoda (三层飞檐天阙)
    float core = sdRoundBox(p - vec3(0.0, 0.0, 16.0), vec3(5.8, 5.8, 9.5), 1.0);
    float eave1 = sdRoundBox(p - vec3(0.0, 0.0, 10.5), vec3(12.2, 12.2, 1.1), 0.9);
    float eave2 = sdRoundBox(p - vec3(0.0, 0.0, 17.5), vec3(9.8, 9.8, 1.0), 0.8);
    float eave3 = sdRoundBox(p - vec3(0.0, 0.0, 24.5), vec3(7.4, 7.4, 0.9), 0.7);
    dBody = opSmoothUnion(cloudBase, min(core, min(eave1, min(eave2, eave3))), 1.4);
    float sunPearl = sdSphere(p - vec3(0.0, 0.0, 31.0 + bob), 3.8);
    float eaveGlow = sdRoundBox(p - vec3(0.0, 0.0, 14.0), vec3(6.8, 6.8, 0.8), 0.6);
    dAccent = min(sunPearl, eaveGlow);
  } else if (arch == 3) {
    // Celestial Vertical Moon-Gate Archway on Cloud (云端月洞圣拱门)
    vec3 pGate = p - vec3(0.0, 0.0, 18.5);
    float moonArch = sdTorus(pGate.xzy, vec2(10.5, 2.1));
    dBody = opSmoothUnion(cloudBase, moonArch, 1.8);
    vec3 pSun = p - vec3(0.0, 0.0, 18.5 + bob);
    pSun.xy = rot2D(time * 0.7 + phase) * pSun.xy;
    dAccent = sdOctahedron(pSun, 5.6);
  } else {
    // Weathered Sky Pillar on Dispersed Cloud
    vec3 pCol = p - vec3(0.0, 0.0, 13.0);
    pCol.xz = rot2D(0.32) * pCol.xz;
    float brokenCol = sdCappedCylinder(pCol, 5.2, 7.5);
    dBody = opSmoothUnion(cloudBase, brokenCol, 1.6);
    dAccent = sdSphere(p - vec3(2.0, 0.0, 16.0), 3.6);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}

// Theme 2: Cyber Metropolis (赛博夜城 — Louvered Mainframes, Holo-Cubes & Twin Skyscrapers)
vec2 mapSculptureCyber(vec3 p, int arch, float time, float phase, float bob) {
  float pad = sdRoundBox(p - vec3(0.0, 0.0, 1.6), vec3(12.2, 12.2, 1.6), 1.0);
  float dBody = pad;
  float dAccent = 1e5;

  if (arch == 0) {
    // Louvered Blade-Server Mainframe Tower (赛博超算刀片塔)
    float tower = sdRoundBox(p - vec3(0.0, 0.0, 14.5), vec3(7.2, 7.2, 11.5), 0.8);
    float louvres = sin(p.z * 2.4) * 0.55;
    dBody = min(pad, tower + louvres * step(5.0, p.z) * step(p.z, 24.0));
    vec3 pCube = p - vec3(0.0, 0.0, 31.0 + bob);
    pCube.xy = rot2D(time * 0.9 + phase) * pCube.xy;
    float holoCube = sdRoundBox(pCube, vec3(3.6, 3.6, 3.6), 0.5);
    float neonCore = sdRoundBox(p - vec3(0.0, 0.0, 14.5), vec3(7.6, 1.4, 9.5), 0.3);
    dAccent = min(holoCube, neonCore);
  } else if (arch == 1) {
    // Holo-Projector Emitter & Tilted Spinning Data Cube (全息旋转数据魔方)
    float emitter = sdRoundBox(p - vec3(0.0, 0.0, 4.5), vec3(9.4, 9.4, 2.0), 0.8);
    dBody = min(pad, emitter);
    vec3 pCube = p - vec3(0.0, 0.0, 20.5 + bob * 1.2);
    pCube.xy = rot2D(time * 0.8 + phase) * pCube.xy;
    pCube.xz = rot2D(0.68) * pCube.xz;
    pCube.yz = rot2D(0.62) * pCube.yz;
    float outerCube = sdRoundBox(pCube, vec3(6.6, 6.6, 6.6), 0.8);
    dBody = min(dBody, outerCube);
    float innerCore = sdOctahedron(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), 6.2);
    float emitterRing = sdRoundBox(p - vec3(0.0, 0.0, 6.8), vec3(6.8, 6.8, 0.6), 0.4);
    dAccent = min(innerCore, emitterRing);
  } else if (arch == 2) {
    // Twin Asymmetric Megacorp Skyscrapers + Elevated Skybridge (双子赛博摩天楼与天桥)
    float towerL = sdRoundBox(p - vec3(-5.2, 0.0, 15.5), vec3(4.0, 5.4, 13.0), 0.7);
    float towerR = sdRoundBox(p - vec3(5.2, 0.0, 11.0), vec3(4.0, 5.4, 8.5), 0.7);
    float bridge = sdRoundBox(p - vec3(0.0, 0.0, 15.0), vec3(5.6, 2.6, 1.8), 0.4);
    dBody = min(pad, min(min(towerL, towerR), bridge));
    float mast = sdCappedCylinder(p - vec3(-5.2, 0.0, 31.5), 0.9, 4.5);
    float bridgeNeon = sdRoundBox(p - vec3(0.0, 0.0, 15.0), vec3(5.8, 3.0, 0.65), 0.2);
    float roofCap = sdRoundBox(p - vec3(5.2, 0.0, 20.2), vec3(3.2, 4.4, 0.8), 0.3);
    dAccent = min(mast, min(bridgeNeon, roofCap));
  } else if (arch == 3) {
    // Four-Pylon AI Fusion Core Citadel (四柱AI聚变核心塔)
    vec3 q = vec3(abs(p.x) - 6.8, abs(p.y) - 6.8, p.z - 14.0);
    float pylons = sdRoundBox(q, vec3(2.2, 2.2, 11.5), 0.6);
    float topFrame = sdRoundBox(p - vec3(0.0, 0.0, 25.5), vec3(9.2, 9.2, 1.4), 0.8);
    float frameHole = sdRoundBox(p - vec3(0.0, 0.0, 25.5), vec3(5.4, 5.4, 2.5), 0.4);
    dBody = min(pad, min(pylons, max(topFrame, -frameHole)));
    float aiCore = sdSphere(p - vec3(0.0, 0.0, 15.5 + bob), 5.6);
    float topBeacon = sdOctahedron(p - vec3(0.0, 0.0, 31.5 + bob), 4.2);
    dAccent = min(aiCore, topBeacon);
  } else {
    // Glitch-Sliced Displaced Cyber Monolith (故障错位方尖碑)
    float sliceShift = (p.z > 10.0 && p.z < 18.0) ? 3.2 : ((p.z >= 18.0) ? -2.2 : 0.0);
    float glitchBox = sdRoundBox(p - vec3(sliceShift, 0.0, 14.0), vec3(6.8, 6.8, 10.5), 0.7);
    dBody = min(pad, glitchBox);
    dAccent = sdRoundBox(p - vec3(0.0, 0.0, 14.0), vec3(4.2, 7.4, 2.2), 0.4);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}

// Theme 3: Monument Oasis (纪念碑绿洲 — Tapered Obelisks, Totem Cairns, Ziggurats & Sacred Arches)
vec2 mapSculptureOasis(vec3 p, int arch, float time, float phase, float bob) {
  float plinth = sdRoundBox(p - vec3(0.0, 0.0, 1.8), vec3(12.6, 12.6, 1.8), 0.8);
  float dBody = plinth;
  float dAccent = 1e5;

  if (arch == 0) {
    // Tapered Monument Survey Obelisk & Pyramidion (纪念碑方尖碑)
    float hNorm = clamp((p.z - 3.0) / 24.0, 0.0, 1.0);
    float halfW = mix(6.4, 3.0, hNorm);
    float shaft = sdRoundBox(p - vec3(0.0, 0.0, 15.0), vec3(halfW, halfW, 11.5), 0.5);
    float cap = sdOctahedron((p - vec3(0.0, 0.0, 26.5)) * vec3(1.0, 1.0, 0.85), 4.6);
    dBody = min(plinth, min(shaft, cap));
    float sunOrb = sdSphere(p - vec3(0.0, 0.0, 33.0 + bob), 3.4);
    float band = sdRoundBox(p - vec3(0.0, 0.0, 8.0), vec3(6.2, 6.2, 0.75), 0.3);
    dAccent = min(sunOrb, band);
  } else if (arch == 1) {
    // Balanced Desert Totem Stone Cairn (绿洲四层叠石图腾)
    float s1 = sdRoundBox(p - vec3(0.0, 0.0, 5.5), vec3(8.8, 8.8, 2.4), 2.0);
    float s2 = sdRoundBox(p - vec3(1.0, -0.6, 11.0), vec3(6.8, 6.8, 2.2), 1.8);
    float s3 = sdRoundBox(p - vec3(-0.8, 0.8, 16.0), vec3(5.0, 5.0, 2.0), 1.6);
    dBody = min(plinth, min(s1, min(s2, s3)));
    vec3 pTop = p - vec3(0.0, 0.0, 24.0 + bob);
    pTop.xy = rot2D(time * 0.6 + phase) * pTop.xy;
    dAccent = sdOctahedron(pTop, 5.2);
  } else if (arch == 2) {
    // Four-Tier Stepped Mesoamerican Ziggurat Pyramid (四层阶梯太阳金字塔)
    float t1 = sdRoundBox(p - vec3(0.0, 0.0, 5.0), vec3(11.4, 11.4, 2.2), 0.6);
    float t2 = sdRoundBox(p - vec3(0.0, 0.0, 9.8), vec3(8.8, 8.8, 2.2), 0.6);
    float t3 = sdRoundBox(p - vec3(0.0, 0.0, 14.6), vec3(6.2, 6.2, 2.2), 0.6);
    float t4 = sdRoundBox(p - vec3(0.0, 0.0, 19.2), vec3(3.8, 3.8, 2.0), 0.5);
    float stairs = sdRoundBox(p - vec3(0.0, 6.0, 9.5), vec3(2.4, 5.8, 6.2), 0.3);
    dBody = min(plinth, min(min(min(t1, t2), min(t3, t4)), stairs));
    vec3 pSun = p - vec3(0.0, 0.0, 27.5 + bob);
    pSun.xy = rot2D(time * 0.75 + phase) * pSun.xy;
    dAccent = sdOctahedron(pSun, 5.0);
  } else if (arch == 3) {
    // Monument Valley Twin-Pillar Sacred Archway & Portal Sun (纪念碑双柱圣拱门)
    vec3 qCol = vec3(abs(p.x) - 6.6, p.y, p.z - 13.0);
    float pillars = sdRoundBox(qCol, vec3(2.4, 3.4, 10.5), 0.6);
    float lintel1 = sdRoundBox(p - vec3(0.0, 0.0, 24.5), vec3(10.4, 4.0, 2.0), 0.6);
    float lintel2 = sdRoundBox(p - vec3(0.0, 0.0, 27.5), vec3(7.0, 3.2, 1.4), 0.5);
    dBody = min(plinth, min(pillars, min(lintel1, lintel2)));
    float portalSun = sdSphere(p - vec3(0.0, 0.0, 14.5 + bob), 4.6);
    dAccent = portalSun;
  } else {
    // Toppled Desert Obelisk Ruin (断折方尖碑遗迹)
    vec3 pLean = p - vec3(1.5, 0.0, 12.5);
    pLean.xz = rot2D(0.42) * pLean.xz;
    float brokenShaft = sdRoundBox(pLean, vec3(4.8, 4.8, 9.5), 0.6);
    dBody = min(plinth, brokenShaft);
    dAccent = sdSphere(p - vec3(-3.5, 0.0, 7.5), 3.8);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}

vec2 mapSculptureForTheme(vec3 p, int theme, int arch, float time, float phase) {
  float bob = sin(time * 2.2 + phase) * 1.4;
  if (theme == 1) return mapSculptureSky(p, arch, time, phase, bob);
  if (theme == 2) return mapSculptureCyber(p, arch, time, phase, bob);
  if (theme == 3) return mapSculptureOasis(p, arch, time, phase, bob);
  return mapSculptureCosmos(p, arch, time, phase, bob);
}

// Evaluates exact theme sculpture SDF without non-eikonal cross-theme distance warping or material snapping
vec2 mapSculpture(vec3 p, int arch, float time, float phase) {
  return mapSculptureForTheme(p, u_themeCode, arch, time, phase);
}

vec3 calcNormal(vec3 p, int arch, float time, float phase) {
  const vec2 e = vec2(0.18, -0.18);
  return normalize(
    e.xyy * mapSculpture(p + e.xyy, arch, time, phase).x +
    e.yyx * mapSculpture(p + e.yyx, arch, time, phase).x +
    e.yxy * mapSculpture(p + e.yxy, arch, time, phase).x +
    e.xxx * mapSculpture(p + e.xxx, arch, time, phase).x
  );
}

float calcSoftAO(vec3 pos, vec3 nor, int arch, float time, float phase) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 4; i++) {
    float h = 1.2 + 3.2 * float(i) / 3.0;
    float d = mapSculpture(pos + h * nor, arch, time, phase).x;
    occ += (h - d) * sca;
    sca *= 0.65;
  }
  return clamp(1.0 - 0.14 * occ, 0.25, 1.0);
}

float distributionGGX(vec3 N, vec3 H, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float NdotH = max(dot(N, H), 0.0);
  float NdotH2 = NdotH * NdotH;
  float denom = (NdotH2 * (a2 - 1.0) + 1.0);
  return a2 / max(3.14159265 * denom * denom, 0.0001);
}

float geometrySchlickGGX(float NdotV, float roughness) {
  float r = (roughness + 1.0);
  float k = (r * r) / 8.0;
  return NdotV / max(NdotV * (1.0 - k) + k, 0.0001);
}

float geometrySmith(vec3 N, vec3 V, vec3 L, float roughness) {
  return geometrySchlickGGX(max(dot(N, V), 0.0), roughness) *
         geometrySchlickGGX(max(dot(N, L), 0.0), roughness);
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void getThemeNodeMaterials(
  int theme,
  float emphasisMix,
  out vec3 bodyAlbedo,
  out vec3 skyColor,
  out vec3 groundColor,
  out float roughness,
  out float metallic,
  out float sssStrength
) {
  float em = clamp(emphasisMix, 0.0, 1.0);
  if (theme == 1) {
    // ── THEME 1: CELESTIAL SKY (Celadon-Emerald Jade Ceramic — unified with #10B981 nodes & edges) ──
    bodyAlbedo = mix(vec3(0.32, 0.56, 0.50), vec3(0.46, 0.72, 0.64), em);
    skyColor = vec3(0.48, 0.84, 0.74);
    groundColor = vec3(0.14, 0.36, 0.34);
    roughness = 0.26;
    metallic = 0.14;
    sssStrength = 0.34;
  } else if (theme == 2) {
    // ── THEME 2: CYBER METROPOLIS (Electric Cyan-Anodized Titanium — unified with #06B6D4 nodes & edges) ──
    bodyAlbedo = mix(vec3(0.14, 0.34, 0.44), vec3(0.22, 0.48, 0.60), em);
    skyColor = vec3(0.20, 0.78, 0.96);
    groundColor = vec3(0.08, 0.24, 0.36);
    roughness = 0.22;
    metallic = 0.46;
    sssStrength = 0.30;
  } else if (theme == 3) {
    // ── THEME 3: MONUMENT OASIS (Oasis Turquoise-Jade & Patinated Stone — unified with #14B8A6 nodes & edges) ──
    bodyAlbedo = mix(vec3(0.22, 0.44, 0.42), vec3(0.32, 0.58, 0.55), em);
    skyColor = vec3(0.38, 0.76, 0.72);
    groundColor = vec3(0.14, 0.34, 0.32);
    roughness = 0.36;
    metallic = 0.16;
    sssStrength = 0.28;
  } else {
    // ── THEME 0: DEEP COSMOS (Astral Cyan-Titanium Orrery — unified with #38BDF8 nodes & edges) ──
    bodyAlbedo = mix(vec3(0.16, 0.30, 0.48), vec3(0.26, 0.44, 0.64), em);
    skyColor = vec3(0.36, 0.74, 1.0);
    groundColor = vec3(0.10, 0.22, 0.38);
    roughness = 0.22;
    metallic = 0.50;
    sssStrength = 0.26;
  }
}

void main() {
  vec3 nodeBase = v_posType.xyz;
  int arch = int(v_posType.w + 0.5);
  vec3 statusCol = v_colorFocus.rgb;
  float emphasisMix = clamp(v_colorFocus.w, 0.0, 1.0);
  float rawOpacity = v_extra.x;
  bool isDimmedDoc = rawOpacity < 0.0;
  float nodeOpacity = clamp(isDimmedDoc ? (-rawOpacity - 0.001) : rawOpacity, 0.0, 1.0);
  if (nodeOpacity < 0.003) {
    discard;
  }
  float animPhase = v_extra.y;
  float nodeScale = clamp(v_extra.z > 0.1 ? v_extra.z : 1.0, 0.75, 1.55);
  float invScale = 1.0 / nodeScale;
  float effTime = isDimmedDoc ? 0.0 : u_time;

  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);

  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;
  float t0 = (nodeBase.z + 52.0 * nodeScale - pPlane.z) / slopeZ;
  float t1 = (nodeBase.z - 4.0 * nodeScale - pPlane.z) / slopeZ;
  float tStart = min(t0, t1);
  float tEnd = max(t0, t1);

  float rayLen = length(raySlope);
  vec3 rd = raySlope / max(rayLen, 1e-4);
  vec3 ro = (pPlane + raySlope * tStart) - nodeBase;
  float maxDist = (tEnd - tStart) * rayLen;

  float t = 0.0;
  float minDist = 1e5;
  float hitMat = 1.0;
  bool hit = false;

  for (int i = 0; i < 40; i++) {
    vec3 p = ro + rd * t;
    vec2 res = mapSculpture(p * invScale, arch, effTime, animPhase);
    float scaledDist = res.x * nodeScale;
    minDist = min(minDist, scaledDist);
    if (scaledDist < 0.16) {
      hit = true;
      hitMat = res.y;
      break;
    }
    t += scaledDist;
    if (t > maxDist) break;
  }

  float edgeAA = 1.0 - smoothstep(0.0, 0.95, minDist);
  if (!hit && edgeAA < 0.01) {
    discard;
  }

  vec3 pHit = ro + rd * t;
  vec3 pLocal = pHit * invScale;
  vec3 N = calcNormal(pLocal, arch, effTime, animPhase);
  vec3 V = normalize(-rd);
  vec3 Lkey = normalize(vec3(-0.48, -0.58, 0.66));
  vec3 Lrim = normalize(vec3(0.65, 0.52, 0.55));
  vec3 Hkey = normalize(V + Lkey);
  float ao = calcSoftAO(pLocal, N, arch, effTime, animPhase);

  vec3 bodyAlbedo;
  vec3 skyColor;
  vec3 groundColor;
  float roughness;
  float metallic;
  float sssStrength;
  getThemeNodeMaterials(
    u_themeCode, emphasisMix,
    bodyAlbedo, skyColor, groundColor, roughness, metallic, sssStrength
  );

  if (u_themeMix < 0.999 && u_prevThemeCode != u_themeCode) {
    vec3 pBody, pSky, pGround;
    float pRough, pMetal, pSss;
    getThemeNodeMaterials(
      u_prevThemeCode, emphasisMix,
      pBody, pSky, pGround, pRough, pMetal, pSss
    );
    float smoothM = smoothstep(0.0, 1.0, u_themeMix);
    bodyAlbedo = mix(pBody, bodyAlbedo, smoothM);
    skyColor = mix(pSky, skyColor, smoothM);
    groundColor = mix(pGround, groundColor, smoothM);
    roughness = mix(pRough, roughness, smoothM);
    metallic = mix(pMetal, metallic, smoothM);
    sssStrength = mix(pSss, sssStrength, smoothM);
  }

  // Harmonize sculpture body albedo with the node's live status/theme accent color so 3D node body,
  // glowing core, caption badge dot, and connected causal edges always share one visual identity
  bodyAlbedo = mix(bodyAlbedo, statusCol * (0.54 + 0.16 * emphasisMix), 0.38);

  bool isAccentPart = hitMat > 1.5;
  vec3 albedo = isAccentPart ? mix(statusCol, vec3(1.0), 0.16) : bodyAlbedo;
  if (isAccentPart) {
    roughness = 0.16;
    metallic = 0.25;
  }

  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  float NDF = distributionGGX(N, Hkey, roughness);
  float G = geometrySmith(N, V, Lkey, roughness);
  vec3 F = fresnelSchlick(max(dot(Hkey, V), 0.0), F0);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);

  float NdotL = max(dot(N, Lkey), 0.0);
  vec3 specular = (NDF * G * F) / max(4.0 * max(dot(N, V), 0.0) * NdotL, 0.001);

  float hemi = 0.5 + 0.5 * N.z;
  vec3 ambientGI = mix(groundColor, skyColor, hemi) * albedo * 0.48 * ao;

  float wrapNdotL = max(0.0, (dot(N, Lkey) + 0.45) / 1.45);
  vec3 sssCol = statusCol * wrapNdotL * sssStrength * (isAccentPart ? 0.85 : 0.40);

  float fresnelRim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 rimLight = mix(vec3(0.92, 0.95, 1.0), statusCol, 0.55) * fresnelRim * (0.40 + 0.44 * emphasisMix);
  float backLight = max(dot(N, Lrim), 0.0);
  rimLight += statusCol * backLight * 0.22 * ao;

  vec3 emissive = isAccentPart
    ? statusCol * (0.58 + 0.42 * emphasisMix + 0.14 * sin(effTime * 3.0 + animPhase))
    : statusCol * smoothstep(10.0, 0.0, pHit.z) * (0.14 + 0.12 * emphasisMix);

  vec3 color = ambientGI + (kD * albedo / 3.14159265 + specular * 1.40) * NdotL * 1.42 * ao + sssCol + rimLight + emissive;
  if (isDimmedDoc) {
    float luma = dot(color, vec3(0.299, 0.587, 0.114));
    color = mix(color, vec3(luma) * vec3(0.74, 0.77, 0.82), 0.90) * 0.78;
  }
  color = acesFilm(color);

  // Premultiplied Porter-Duff output so WebGL2 -> 2D Canvas compositing applies linear nodeOpacity 1:1 with floating captions
  float alpha = (hit ? 1.0 : edgeAA) * nodeOpacity;
  fragColor = vec4(color * alpha, alpha);
}
`;

// ============================================================================
// WEBGL2 STUDIO RENDERER CLASS
// ============================================================================

export class KeystaveSdfStudioRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private backdropProgram: WebGLProgram | null = null;
  private slabProgram: WebGLProgram | null = null;
  private nodeProgram: WebGLProgram | null = null;

  private backdropVao: WebGLVertexArrayObject | null = null;
  private slabVao: WebGLVertexArrayObject | null = null;
  private slabInstanceBuffer: WebGLBuffer | null = null;

  private nodeVao: WebGLVertexArrayObject | null = null;
  private nodeInstanceBuffer: WebGLBuffer | null = null;

  private slabInstanceData = new Float32Array(64 * 6);
  private nodeInstanceData = new Float32Array(256 * 11);
  private slabBoundsUniformData = new Float32Array(16 * 4);
  private slabMetaUniformData = new Float32Array(16 * 2);
  private nodePosUniformData = new Float32Array(96 * 4);
  private nodeColUniformData = new Float32Array(96 * 4);

  private initAttempted = false;

  private ensureContext(pixelWidth: number, pixelHeight: number): WebGL2RenderingContext | null {
    if (typeof document === "undefined") return null;

    if (!this.initAttempted) {
      this.initAttempted = true;
      try {
        const c = document.createElement("canvas");
        const gl = c.getContext("webgl2", {
          alpha: true,
          antialias: true,
          premultipliedAlpha: true,
          powerPreference: "high-performance",
        });
        if (!gl) return null;

        const backdropProg = this.createProgram(gl, BACKDROP_VERTEX_SHADER, BACKDROP_FRAGMENT_SHADER);
        const slabProg = this.createProgram(gl, SLAB_VERTEX_SHADER, SLAB_FRAGMENT_SHADER);
        const nodeProg = this.createProgram(gl, NODE_VERTEX_SHADER, NODE_FRAGMENT_SHADER);
        if (!backdropProg || !slabProg || !nodeProg) {
          return null;
        }

        this.canvas = c;
        this.gl = gl;
        this.backdropProgram = backdropProg;
        this.slabProgram = slabProg;
        this.nodeProgram = nodeProg;

        const quadVerts = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
        const quadVbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
        gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);

        // Backdrop VAO
        const bVao = gl.createVertexArray();
        gl.bindVertexArray(bVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        this.backdropVao = bVao;

        // Slab VAO
        const sVao = gl.createVertexArray();
        gl.bindVertexArray(sVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        const sInstBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, sInstBuf);
        gl.bufferData(gl.ARRAY_BUFFER, this.slabInstanceData.byteLength, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 24, 16);
        gl.vertexAttribDivisor(2, 1);

        this.slabVao = sVao;
        this.slabInstanceBuffer = sInstBuf;

        // Node VAO
        const nVao = gl.createVertexArray();
        gl.bindVertexArray(nVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        const nInstBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, nInstBuf);
        gl.bufferData(gl.ARRAY_BUFFER, this.nodeInstanceData.byteLength, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 44, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 44, 16);
        gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 44, 32);
        gl.vertexAttribDivisor(3, 1);

        this.nodeVao = nVao;
        this.nodeInstanceBuffer = nInstBuf;

        gl.bindVertexArray(null);
      } catch {
        return null;
      }
    }

    if (!this.gl || !this.canvas) return null;
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return this.gl;
  }

  private createProgram(
    gl: WebGL2RenderingContext,
    vsSource: string,
    fsSource: string,
  ): WebGLProgram | null {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, vsSource);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  private compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private worldToCode(world: SdfWorldId): number {
    return SDF_WORLD_CODES[world] ?? 0;
  }

  private bindCameraUniforms(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    scene: SdfStudioSceneInput,
  ) {
    const { rig } = scene;
    const curCode = this.worldToCode(scene.world);
    const prevCode = scene.prevWorld ? this.worldToCode(scene.prevWorld) : curCode;
    const mixVal = scene.worldMix !== undefined ? Math.max(0, Math.min(1, scene.worldMix)) : 1.0;

    gl.uniform2f(gl.getUniformLocation(prog, "u_viewport"), scene.pixelWidth, scene.pixelHeight);
    gl.uniform1f(gl.getUniformLocation(prog, "u_dpr"), scene.dpr);
    gl.uniform2f(gl.getUniformLocation(prog, "u_pan"), scene.panX, scene.panY);
    gl.uniform1f(gl.getUniformLocation(prog, "u_zoom"), scene.zoom);
    gl.uniform3f(gl.getUniformLocation(prog, "u_lookAt"), rig.lookAtX, rig.lookAtY, rig.lookAtZ);
    gl.uniform3f(
      gl.getUniformLocation(prog, "u_rightAxis"),
      rig.rightAxis[0],
      rig.rightAxis[1],
      rig.rightAxis[2],
    );
    gl.uniform3f(
      gl.getUniformLocation(prog, "u_screenDownAxis"),
      rig.screenDownAxis[0],
      rig.screenDownAxis[1],
      rig.screenDownAxis[2],
    );
    gl.uniform3f(
      gl.getUniformLocation(prog, "u_depthAxis"),
      rig.depthAxis[0],
      rig.depthAxis[1],
      rig.depthAxis[2],
    );
    gl.uniform1f(
      gl.getUniformLocation(prog, "u_perspK"),
      (1.0 - rig.orthoBlend) / Math.max(200.0, rig.focalDistance),
    );
    gl.uniform1i(gl.getUniformLocation(prog, "u_themeCode"), curCode);
    const locPrevTheme = gl.getUniformLocation(prog, "u_prevThemeCode");
    if (locPrevTheme !== null) {
      gl.uniform1i(locPrevTheme, prevCode);
    }
    const locThemeMix = gl.getUniformLocation(prog, "u_themeMix");
    if (locThemeMix !== null) {
      gl.uniform1f(locThemeMix, mixVal);
    }
    gl.uniform1f(gl.getUniformLocation(prog, "u_time"), scene.animTick);
  }

  private bindSceneEntitiesUniforms(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    scene: SdfStudioSceneInput,
  ) {
    const slabUniCount = Math.min(scene.slabs.length, 16);
    for (let i = 0; i < slabUniCount; i++) {
      const s = scene.slabs[i]!;
      const bOff = i * 4;
      this.slabBoundsUniformData[bOff + 0] = s.minX;
      this.slabBoundsUniformData[bOff + 1] = s.minY;
      this.slabBoundsUniformData[bOff + 2] = s.maxX;
      this.slabBoundsUniformData[bOff + 3] = s.maxY;
      const mOff = i * 2;
      this.slabMetaUniformData[mOff + 0] = s.isPrinciple ? 1.0 : 0.0;
      this.slabMetaUniformData[mOff + 1] = s.isDimmed ? -1.0 : s.focusAlpha;
    }
    const locSlabCount = gl.getUniformLocation(prog, "u_slabCount");
    if (locSlabCount !== null) {
      gl.uniform1i(locSlabCount, slabUniCount);
      if (slabUniCount > 0) {
        gl.uniform4fv(
          gl.getUniformLocation(prog, "u_slabBounds"),
          this.slabBoundsUniformData.subarray(0, slabUniCount * 4),
        );
        gl.uniform2fv(
          gl.getUniformLocation(prog, "u_slabMeta"),
          this.slabMetaUniformData.subarray(0, slabUniCount * 2),
        );
      }
    }

    const nodeUniCount = Math.min(scene.nodes.length, 96);
    for (let i = 0; i < nodeUniCount; i++) {
      const n = scene.nodes[i]!;
      const base = i * 4;
      const { resolvedOpacity } = encodeSdfNodeOpacityAttribute(n);
      this.nodePosUniformData[base + 0] = n.wx;
      this.nodePosUniformData[base + 1] = n.wy;
      this.nodePosUniformData[base + 2] = n.wz;
      this.nodePosUniformData[base + 3] = n.archetypeCode;
      this.nodeColUniformData[base + 0] = n.statusRgb[0];
      this.nodeColUniformData[base + 1] = n.statusRgb[1];
      this.nodeColUniformData[base + 2] = n.statusRgb[2];
      this.nodeColUniformData[base + 3] = resolvedOpacity;
    }
    const locNodeCount = gl.getUniformLocation(prog, "u_nodeCount");
    if (locNodeCount !== null) {
      gl.uniform1i(locNodeCount, nodeUniCount);
      if (nodeUniCount > 0) {
        gl.uniform4fv(
          gl.getUniformLocation(prog, "u_nodePosType"),
          this.nodePosUniformData.subarray(0, nodeUniCount * 4),
        );
        gl.uniform4fv(
          gl.getUniformLocation(prog, "u_nodeColorFocus"),
          this.nodeColUniformData.subarray(0, nodeUniCount * 4),
        );
      }
    }
  }

  /** Creates the WebGL2 context and compiles the SDF programs ahead of the first 3D frame. */
  public prewarm(): boolean {
    return this.ensureContext(1, 1) !== null;
  }

  public renderBackdropPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    const gl = this.ensureContext(scene.pixelWidth, scene.pixelHeight);
    if (!gl || !this.canvas || !this.backdropProgram || !this.backdropVao) return false;

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    gl.useProgram(this.backdropProgram);
    this.bindCameraUniforms(gl, this.backdropProgram, scene);
    this.bindSceneEntitiesUniforms(gl, this.backdropProgram, scene);

    gl.bindVertexArray(this.backdropVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.canvas, 0, 0);
    targetCtx.restore();
    return true;
  }

  public renderSlabsPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (scene.slabs.length === 0) return true;
    const gl = this.ensureContext(scene.pixelWidth, scene.pixelHeight);
    if (!gl || !this.canvas || !this.slabProgram || !this.slabVao || !this.slabInstanceBuffer) {
      return false;
    }

    const slabCount = Math.min(scene.slabs.length, 64);
    for (let i = 0; i < slabCount; i++) {
      const s = scene.slabs[i]!;
      const off = i * 6;
      this.slabInstanceData[off + 0] = s.minX;
      this.slabInstanceData[off + 1] = s.minY;
      this.slabInstanceData[off + 2] = s.maxX;
      this.slabInstanceData[off + 3] = s.maxY;
      this.slabInstanceData[off + 4] = s.isPrinciple ? 1.0 : 0.0;
      this.slabInstanceData[off + 5] = s.isDimmed ? -1.0 : s.focusAlpha;
    }

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.slabProgram);
    this.bindCameraUniforms(gl, this.slabProgram, scene);
    this.bindSceneEntitiesUniforms(gl, this.slabProgram, scene);

    gl.bindVertexArray(this.slabVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.slabInstanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.slabInstanceData.subarray(0, slabCount * 6));
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, slabCount);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.canvas, 0, 0);
    targetCtx.restore();
    return true;
  }

  public renderNodesPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (scene.nodes.length === 0) return true;
    const gl = this.ensureContext(scene.pixelWidth, scene.pixelHeight);
    if (!gl || !this.canvas || !this.nodeProgram || !this.nodeVao || !this.nodeInstanceBuffer) {
      return false;
    }

    const nodeCount = Math.min(scene.nodes.length, 256);
    for (let i = 0; i < nodeCount; i++) {
      const n = scene.nodes[i]!;
      const off = i * 11;
      const { encodedExtraX } = encodeSdfNodeOpacityAttribute(n);
      this.nodeInstanceData[off + 0] = n.wx;
      this.nodeInstanceData[off + 1] = n.wy;
      this.nodeInstanceData[off + 2] = n.wz;
      this.nodeInstanceData[off + 3] = n.archetypeCode;
      this.nodeInstanceData[off + 4] = n.statusRgb[0];
      this.nodeInstanceData[off + 5] = n.statusRgb[1];
      this.nodeInstanceData[off + 6] = n.statusRgb[2];
      this.nodeInstanceData[off + 7] =
        n.emphasisMix !== undefined ? n.emphasisMix : n.isFocused || n.isHovered ? 1.0 : 0.0;
      this.nodeInstanceData[off + 8] = encodedExtraX;
      this.nodeInstanceData[off + 9] = n.animPhase;
      this.nodeInstanceData[off + 10] = n.sculptureScale ?? 1.0;
    }

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.nodeProgram);
    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeInstanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nodeInstanceData.subarray(0, nodeCount * 11));

    const rawMix = scene.worldMix !== undefined ? Math.max(0, Math.min(1, scene.worldMix)) : 1.0;
    const isTransitioningWorld =
      rawMix < 0.999 && Boolean(scene.prevWorld) && scene.prevWorld !== scene.world;

    if (isTransitioningWorld && scene.prevWorld) {
      const smoothMix = rawMix * rawMix * (3 - 2 * rawMix);
      if (smoothMix < 0.995) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.bindCameraUniforms(gl, this.nodeProgram, {
          ...scene,
          world: scene.prevWorld,
          prevWorld: scene.prevWorld,
          worldMix: 1.0,
        });
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);

        targetCtx.save();
        targetCtx.setTransform(1, 0, 0, 1, 0, 0);
        targetCtx.globalAlpha = 1.0 - smoothMix;
        targetCtx.drawImage(this.canvas, 0, 0);
        targetCtx.restore();
      }

      if (smoothMix > 0.005) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.bindCameraUniforms(gl, this.nodeProgram, {
          ...scene,
          world: scene.world,
          prevWorld: scene.world,
          worldMix: 1.0,
        });
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);

        targetCtx.save();
        targetCtx.setTransform(1, 0, 0, 1, 0, 0);
        targetCtx.globalAlpha = smoothMix;
        targetCtx.drawImage(this.canvas, 0, 0);
        targetCtx.restore();
      }
      gl.bindVertexArray(null);
      return true;
    }

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.bindCameraUniforms(gl, this.nodeProgram, scene);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.canvas, 0, 0);
    targetCtx.restore();
    return true;
  }
}

export const sharedSdfStudioRenderer = new KeystaveSdfStudioRenderer();

