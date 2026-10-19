import { KeystoneCameraRig3D } from "./cameraRig3d.ts";
import type { VisualThemeId } from "./types.ts";

export interface SdfTerritorySlabInput {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  isPrinciple: boolean;
  focusAlpha: number;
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
  animPhase: number;
}

export interface SdfStudioSceneInput {
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
  panX: number;
  panY: number;
  zoom: number;
  theme: VisualThemeId | string;
  rig: KeystoneCameraRig3D;
  animTick: number;
  slabs: SdfTerritorySlabInput[];
  nodes: SdfNodeSculptureInput[];
}

// ============================================================================
// PASS 0: UNIFIED 3D WORLD-SPACE STAGE FLOOR & ARCHIPELAGO ENVIRONMENT SHADER
// - Projects every screen pixel onto the exact 3D World Stage Plane (Z = -22.0)
//   using KeystoneCameraRig3D inverse ray math (0.00px drift against slabs/nodes).
// - Evaluates exact signed distance `dArchipelago` to all territory islands and
//   `dNode` to all 3D nodes so the world environment physically wraps around
//   every island (shoreline ripples, sculpted cloud terraces, Orrery degree rings,
//   recessed cyber moats, and planar reflections) with 1px `fwidth()` Retina clarity.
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
uniform int u_themeCode; // 0: Deep Cosmos, 1: Celestial Sky, 2: Cyber Metropolis, 3: Monument Oasis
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

// Crisp world-space starfield locked to 3D floor coordinates (zero blur)
vec3 evalCrispWorldStars(vec2 worldP, float cellSize, float density, float time) {
  vec2 gv = fract(worldP / cellSize) - 0.5;
  vec2 id = floor(worldP / cellSize);
  vec2 rnd = hash22(id);
  if (rnd.x > density) return vec3(0.0);

  vec2 offset = (rnd - 0.5) * 0.68;
  vec2 d = (gv - offset) * cellSize;
  float r = length(d);
  float px = max(fwidth(worldP.x), 0.5);

  float core = 1.0 - smoothstep(px * 0.6, px * 2.1, r);
  float glow = exp(-r / max(px * 3.8, 1.0)) * 0.35;
  float twinkle = 0.72 + 0.28 * sin(time * (1.4 + rnd.y * 2.0) + rnd.x * 50.0);

  vec3 sCol = mix(
    vec3(0.56, 0.84, 1.0),
    mix(vec3(0.96, 0.98, 1.0), vec3(1.0, 0.80, 0.45), smoothstep(0.5, 0.95, rnd.y)),
    smoothstep(0.0, 0.5, rnd.y)
  );
  return sCol * (core + glow) * twinkle;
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

  // Intersect ray with the Unified 3D World Stage Plane at Z = -22.0
  vec3 pFloor = pPlane + raySlope * ((-22.0 - pPlane.z) / slopeZ);
  vec2 wPos = pFloor.xy;

  // Evaluate exact signed distance to the Territory Island Archipelago on the Z = -22 plane
  float dArchipelago = 1e5;
  float dSmoothArch = 1e5;
  vec2 nearestCenter = u_lookAt.xy;
  float nearestFocus = 0.0;
  float nearestPrinciple = 0.0;

  for (int i = 0; i < 16; i++) {
    if (i >= u_slabCount) break;
    vec4 sb = u_slabBounds[i];
    vec2 sc = 0.5 * (sb.xy + sb.zw);
    vec2 sh = max(vec2(110.0, 80.0), 0.5 * (sb.zw - sb.xy));
    float d = sdRoundBox2D(wPos - sc, sh, 18.0);
    dSmoothArch = (i == 0) ? d : opSmoothUnion(dSmoothArch, d, 54.0);
    if (d < dArchipelago) {
      dArchipelago = d;
      nearestCenter = sc;
      nearestPrinciple = u_slabMeta[i].x;
      nearestFocus = u_slabMeta[i].y;
    }
  }

  // Evaluate planar light reflection & proximity from all 3D nodes onto the world stage floor
  vec3 nodeFloorBounce = vec3(0.0);
  for (int i = 0; i < 96; i++) {
    if (i >= u_nodeCount) break;
    vec3 np = u_nodePosType[i].xyz;
    float dNode = length(wPos - np.xy);
    vec3 nCol = u_nodeColorFocus[i].rgb;
    float nBoost = u_nodeColorFocus[i].w;
    float refl = exp(-dNode * dNode / (2.0 * 78.0 * 78.0)) * (0.14 + nBoost * 0.16);
    nodeFloorBounce += nCol * refl;
  }

  // Camera depth for smooth 3D aerial perspective horizon blend
  vec3 dFromLook = pFloor - u_lookAt;
  float camDepth = dot(dFromLook, u_depthAxis);
  float radialDist = length(wPos - u_lookAt.xy);
  float horizonMix = clamp(smoothstep(900.0, 3400.0, radialDist) + smoothstep(450.0, 2200.0, camDepth) * 0.45, 0.0, 1.0);

  // Studio key light direction on the world stage plane
  vec2 relToNearest = wPos - nearestCenter;
  float angleToNearest = atan(relToNearest.y, relToNearest.x);
  float studioSpot = exp(-dot(wPos - u_lookAt.xy, wPos - u_lookAt.xy) / (2.0 * 1350.0 * 1350.0));

  vec3 col = vec3(0.04, 0.06, 0.10);
  vec3 horizonCol = vec3(0.02, 0.03, 0.06);

  if (u_themeCode == 0) {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Precision Astral Orrery Star-Chart Studio Table) ──
    vec3 tableCore = vec3(0.042, 0.064, 0.128);
    vec3 tableEdge = vec3(0.018, 0.028, 0.062);
    horizonCol = vec3(0.014, 0.022, 0.052);
    col = mix(tableCore, tableEdge, 1.0 - studioSpot * 0.85);

    // 1. Precision-engraved CAD / Star-Chart coordinate grid on the 3D table (1px fwidth AA, faded cleanly with distance)
    float tileStep = 160.0;
    vec2 tileDist = abs(fract(wPos / tileStep + 0.5) - 0.5) * tileStep;
    float majorGrid = max(aaLine(tileDist.x, 0.0), aaLine(tileDist.y, 0.0));
    float subStep = 40.0;
    vec2 subDist = abs(fract(wPos / subStep + 0.5) - 0.5) * subStep;
    float minorGrid = max(aaLine(subDist.x, 0.0), aaLine(subDist.y, 0.0));

    // Fiducial '+' crosshairs at major intersections
    float crossMask = max(
      aaLine(tileDist.x, 0.0) * (1.0 - smoothstep(4.5, 6.0, tileDist.y)),
      aaLine(tileDist.y, 0.0) * (1.0 - smoothstep(4.5, 6.0, tileDist.x))
    );

    float gridFade = (1.0 - horizonMix * 0.85) * smoothstep(-10.0, 28.0, dArchipelago);
    col += vec3(0.18, 0.46, 0.78) * minorGrid * 0.035 * gridFade;
    col += vec3(0.24, 0.62, 0.96) * majorGrid * 0.075 * gridFade;
    col += vec3(0.56, 0.86, 1.0) * crossMask * 0.24 * gridFade;

    // 2. Island-Coupled Concentric Orrery Astrolabe Rings & Vernier Degree Ticks wrapping every territory!
    if (u_slabCount > 0 && dArchipelago > -8.0 && dArchipelago < 240.0) {
      float ring1 = aaLine(dArchipelago - 16.0, 0.6);
      float ring2 = aaLine(dArchipelago - 42.0, 0.45);
      float ring3 = aaLine(dArchipelago - 88.0, 0.45);
      float ring4 = aaLine(dSmoothArch - 136.0, 0.5);

      // Crisp vernier degree ticks between ring1 (16px) and ring2 (42px)
      float degWave = abs(fract(angleToNearest * 36.0 / 6.2831853) - 0.5) * (dArchipelago + 120.0) * 6.2831853 / 36.0;
      float tickMask = aaLine(degWave, 0.35) * smoothstep(18.0, 21.0, dArchipelago) * (1.0 - smoothstep(35.0, 38.0, dArchipelago));

      vec3 orreryGold = vec3(0.98, 0.78, 0.32);
      vec3 orreryCyan = vec3(0.28, 0.78, 1.0);
      vec3 ringCol = mix(orreryCyan, orreryGold, nearestPrinciple * 0.6 + 0.25);

      // Stepped submerged collar shelf (0..16px around island)
      float collarShelf = 1.0 - aaStep(16.0, max(0.0, dArchipelago));
      col = mix(col, vec3(0.065, 0.098, 0.195), collarShelf * 0.85);

      col += ringCol * (ring1 * 0.52 + ring2 * 0.32 + tickMask * 0.28);
      col += orreryCyan * (ring3 * 0.20 + ring4 * 0.14);
    }

    // 3. Crisp high-DPI pinpoint starlight embedded in the deep obsidian table
    col += evalCrispWorldStars(wPos, 190.0, 0.28, u_time) * smoothstep(4.0, 48.0, dArchipelago) * 0.75;
    col += evalCrispWorldStars(wPos + vec2(67.0, 113.0), 95.0, 0.18, u_time) * smoothstep(8.0, 64.0, dArchipelago) * 0.42;
  } else if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Sculpted Topographic Cloud-Sea Basin & Golden Wind Rings) ──
    vec3 skyBasinCore = vec3(0.085, 0.185, 0.34);
    vec3 skyBasinEdge = vec3(0.052, 0.115, 0.23);
    horizonCol = vec3(0.16, 0.28, 0.46);
    col = mix(skyBasinEdge, skyBasinCore, studioSpot);

    // 1. Crisp Sculpted 3D Topographic Cloud-Sea Terraces (Monument Valley / Spline stepped contour shelves, ZERO blur!)
    float waveHarmonic = sin(wPos.x * 0.0055 + u_time * 0.18) * 18.0 + cos(wPos.y * 0.0055 - u_time * 0.14) * 18.0;
    float field = (u_slabCount > 0) ? (dSmoothArch + waveHarmonic) : (length(wPos - u_lookAt.xy) * 0.5 + waveHarmonic);
    float stepPitch = 56.0;
    float terraceIdx = clamp(floor(field / stepPitch), 0.0, 8.0);
    float terraceFract = fract(field / stepPitch);
    float contourDist = min(terraceFract, 1.0 - terraceFract) * stepPitch;
    float contourLine = aaLine(contourDist, 0.45);
    float terraceLipShadow = exp(-terraceFract * 6.5) * 0.18;

    // Warm golden-ivory sunlit cloud shelves transitioning to deep cerulean sky-sea
    vec3 cloudShelfNear = vec3(0.22, 0.38, 0.56);
    vec3 cloudShelfFar = vec3(0.07, 0.16, 0.30);
    vec3 shelfCol = mix(cloudShelfNear, cloudShelfFar, terraceIdx / 8.0);
    shelfCol *= (1.0 - terraceLipShadow);
    col = mix(col, shelfCol, 0.75 * (1.0 - horizonMix * 0.6));

    // Razor-sharp sunlit ivory-gold contour rims on each cloud terrace step
    float contourFade = (1.0 - terraceIdx / 9.0) * (1.0 - horizonMix * 0.8);
    col += mix(vec3(0.56, 0.84, 0.98), vec3(1.0, 0.88, 0.62), 0.45) * contourLine * 0.28 * contourFade;

    // 2. Island-Coupled Alabaster Foundation Pier & Golden Wind-Current Rings
    if (u_slabCount > 0 && dArchipelago > -8.0 && dArchipelago < 180.0) {
      float pierCollar = 1.0 - aaStep(18.0, max(0.0, dArchipelago));
      col = mix(col, vec3(0.52, 0.58, 0.68), pierCollar * 0.78);

      float pierBorder = aaLine(dArchipelago - 18.0, 0.65);
      float windRing1 = aaLine(dArchipelago - 40.0, 0.45);
      float windRing2 = aaLine(dArchipelago - 76.0, 0.4);

      // Flowing wind-stream dashes along windRing1
      float windDash = smoothstep(-0.2, 0.3, sin(angleToNearest * 12.0 - u_time * 1.2));
      col += vec3(1.0, 0.88, 0.58) * pierBorder * 0.62;
      col += vec3(0.88, 0.96, 1.0) * windRing1 * (0.22 + 0.28 * windDash);
      col += vec3(0.45, 0.88, 0.78) * windRing2 * 0.22;
    }

    // Subtle crisp celestial compass meridian lines on the sky basin
    float compassStep = 220.0;
    vec2 compDist = abs(fract(wPos / compassStep + 0.5) - 0.5) * compassStep;
    float compLine = max(aaLine(compDist.x, 0.0), aaLine(compDist.y, 0.0));
    col += vec3(0.75, 0.90, 1.0) * compLine * 0.04 * (1.0 - horizonMix);
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Precision-Milled Dark-Obsidian Masterplan Motherboard) ──
    vec3 chassisCore = vec3(0.032, 0.042, 0.082);
    vec3 chassisEdge = vec3(0.015, 0.020, 0.044);
    horizonCol = vec3(0.018, 0.026, 0.058);
    col = mix(chassisEdge, chassisCore, studioSpot);

    // 1. Precision-milled architectural chassis plates & micro-circuit buses (1px fwidth AA)
    float platePitch = 128.0;
    vec2 plateCell = floor(wPos / platePitch);
    vec2 plateDist = abs(fract(wPos / platePitch + 0.5) - 0.5) * platePitch;
    float plateSeam = max(aaLine(plateDist.x, 0.0), aaLine(plateDist.y, 0.0));

    float subPitch = 32.0;
    vec2 subDist = abs(fract(wPos / subPitch + 0.5) - 0.5) * subPitch;
    float subSeam = max(aaLine(subDist.x, 0.0), aaLine(subDist.y, 0.0));

    // Deterministic per-plate subtle elevation sheen & active data-trace highlights
    float plateHash = hash21(plateCell);
    col += vec3(0.015, 0.025, 0.045) * step(0.55, plateHash) * (1.0 - horizonMix);

    float gridFade = (1.0 - horizonMix * 0.85) * smoothstep(-6.0, 24.0, dArchipelago);
    col += vec3(0.0, 0.78, 0.96) * subSeam * 0.032 * gridFade;
    col += vec3(0.0, 0.90, 1.0) * plateSeam * 0.085 * gridFade;

    // 2. Island-Coupled Sunken Dark-Chrome Moat & Glowing Neon Bus Perimeter
    if (u_slabCount > 0 && dArchipelago > -8.0 && dArchipelago < 200.0) {
      float moatZone = 1.0 - aaStep(20.0, max(0.0, dArchipelago));
      col = mix(col, vec3(0.014, 0.018, 0.036), moatZone * 0.92);

      // Crisp hazard louvers inside the 20px sunken moat
      float moatTicks = aaLine(abs(fract((wPos.x + wPos.y) / 14.0) - 0.5) * 14.0, 0.4) * moatZone;
      col += vec3(0.0, 0.85, 1.0) * moatTicks * 0.18;

      float busCyan = aaLine(dArchipelago - 20.0, 0.65);
      float busMag = aaLine(dArchipelago - 34.0, 0.45);
      float busOuter = aaLine(dSmoothArch - 72.0, 0.45);

      float dataPulse = 0.55 + 0.45 * sin(angleToNearest * 8.0 - u_time * 2.4);
      col += vec3(0.0, 0.94, 1.0) * busCyan * (0.58 + nearestFocus * 0.25);
      col += vec3(1.0, 0.18, 0.58) * busMag * 0.38 * dataPulse;
      col += vec3(0.0, 0.82, 1.0) * busOuter * 0.18;
    }
  } else {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Monument Valley Turquoise Reflecting Sea & Stepped Causeways) ──
    vec3 waterCore = vec3(0.075, 0.245, 0.295);
    vec3 waterDeep = vec3(0.042, 0.145, 0.195);
    horizonCol = vec3(0.14, 0.16, 0.26);
    col = mix(waterDeep, waterCore, studioSpot);

    // 1. Crisp Submerged Architectural Stone Causeway Tiles visible beneath the crystal-clear oasis water
    float stonePitch = 144.0;
    vec2 stoneDist = abs(fract(wPos / stonePitch + 0.5) - 0.5) * stonePitch;
    float stoneJoint = max(aaLine(stoneDist.x, 0.0), aaLine(stoneDist.y, 0.0));
    float diagJoint = aaLine(abs(stoneDist.x + stoneDist.y - 36.0), 0.35) * step(stoneDist.x + stoneDist.y, 40.0);

    float waterFade = (1.0 - horizonMix * 0.85) * smoothstep(-6.0, 24.0, dArchipelago);
    col += vec3(0.18, 0.56, 0.62) * (stoneJoint * 0.08 + diagJoint * 0.12) * waterFade;

    // 2. Island-Coupled Submerged Terracotta Foundation Ledge & Crisp Concentric Shoreline Water Ripples!
    if (u_slabCount > 0 && dArchipelago > -8.0 && dArchipelago < 210.0) {
      // Submerged warm terracotta-sandstone foundation step (0..18px around every island)
      float submergedStep = 1.0 - aaStep(18.0, max(0.0, dArchipelago));
      vec3 submergedSandstone = vec3(0.32, 0.36, 0.38);
      col = mix(col, submergedSandstone, submergedStep * 0.72);

      float stepEdge = aaLine(dArchipelago - 18.0, 0.55);
      col += vec3(0.52, 0.88, 0.84) * stepEdge * 0.42;

      // 4 Concentric animated 1px shoreline water ripples hugging the exact contour of each island
      for (int rIdx = 0; rIdx < 4; rIdx++) {
        float phase = fract(u_time * 0.22 + float(rIdx) * 0.25);
        float rippleDist = 8.0 + phase * 115.0;
        float rippleEnvelope = sin(phase * 3.14159265);
        float rippleRing = aaLine(dArchipelago - rippleDist, 0.48);
        col += vec3(0.48, 0.96, 0.90) * rippleRing * rippleEnvelope * 0.38;
      }
    }
  }

  // 3. Physical Island Contact Ambient Occlusion & Drop Shadow on the World Floor
  if (u_slabCount > 0) {
    float islandAO = exp(-max(0.0, dArchipelago) / 28.0) * 0.45;
    col *= (1.0 - islandAO);
  }

  // 4. Add planar node light reflections on the world floor + smooth 3D horizon blend
  col += nodeFloorBounce * (1.0 - horizonMix * 0.7);
  col = mix(col, horizonCol, horizonMix);

  col = acesFilm(col);

  // Subtle blue-noise dither for 100% band-free precision
  float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  fragColor = vec4(col + dither, 1.0);
}
`;

// ============================================================================
// PASS 1: ARCHITECTURAL 3D TERRITORY ISLANDS + INLAID NODE SOCKETS + CORNER PROPS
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
  float pad = 72.0;
  vec3 c0 = vec3(a_bounds.x - pad, a_bounds.y - pad, -26.0);
  vec3 c1 = vec3(a_bounds.z + pad, a_bounds.y - pad, -26.0);
  vec3 c2 = vec3(a_bounds.z + pad, a_bounds.w + pad, -26.0);
  vec3 c3 = vec3(a_bounds.x - pad, a_bounds.w + pad, -26.0);
  vec3 c4 = vec3(a_bounds.x - pad, a_bounds.y - pad, 30.0);
  vec3 c5 = vec3(a_bounds.z + pad, a_bounds.y - pad, 30.0);
  vec3 c6 = vec3(a_bounds.z + pad, a_bounds.w + pad, 30.0);
  vec3 c7 = vec3(a_bounds.x - pad, a_bounds.w + pad, 30.0);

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
uniform int u_themeCode; // 0: cosmos, 1: sky, 2: cyber, 3: oasis
uniform float u_time;
uniform int u_nodeCount;
uniform vec4 u_nodePosType[96];    // xyz = world pos, w = archetype
uniform vec4 u_nodeColorFocus[96]; // rgb = status color, w = focus/hover boost

out vec4 fragColor;

float sdRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec2 gradRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  vec2 g = (q.x > 0.0 && q.y > 0.0) ? normalize(max(q, 1e-4)) : step(q.yx, q.xy);
  return sign(p) * g;
}

// 1-pixel hardware-derivative anti-aliased line (razor-sharp at any zoom)
float aaLine(float dist, float halfWidthWorld) {
  float fw = max(fwidth(dist), 1e-3);
  return 1.0 - smoothstep(halfWidthWorld - fw * 0.65, halfWidthWorld + fw * 0.65, abs(dist));
}

float sdSphere(vec3 p, float s) {
  return length(p) - s;
}

float sdRoundBox3D(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + vec3(r);
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float sdCappedCylinder(vec3 p, float r, float h) {
  vec2 d = abs(vec2(length(p.xy), p.z)) - vec2(r, h);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float opSmoothUnion(float d1, float d2, float k) {
  float h = clamp(0.5 + 0.5 * (d2 - d1) / max(k, 0.0001), 0.0, 1.0);
  return mix(d2, d1, h) - k * h * (1.0 - h);
}

// GPU SDF Peripheral 3D Corner Architecture anchored in inlaid corner sockets on each island
vec2 mapCornerProps(vec3 p, vec2 center, vec2 halfSize, int theme, float time) {
  vec2 neCorner = center + vec2(halfSize.x - 32.0, -halfSize.y + 30.0);
  vec2 swCorner = center + vec2(-halfSize.x + 32.0, halfSize.y - 30.0);

  vec3 pNE = p - vec3(neCorner, 0.0);
  vec3 pSW = p - vec3(swCorner, 0.0);
  float bob = sin(time * 1.8 + center.x * 0.01) * 1.5;

  if (theme == 1) {
    // Celestial Sky: Sculpted cloud bank + levitating golden sky lantern + carved sanctuary pillar
    float cNE = opSmoothUnion(
      sdSphere((pNE - vec3(0.0, 0.0, 4.2)) * vec3(1.0, 1.0, 1.4), 10.5),
      opSmoothUnion(
        sdSphere(pNE - vec3(-7.5, 2.5, 3.6), 6.5),
        sdSphere(pNE - vec3(7.5, -2.0, 3.8), 6.8),
        2.8
      ),
      2.8
    );
    float cSW = opSmoothUnion(
      sdSphere((pSW - vec3(0.0, 0.0, 3.8)) * vec3(1.0, 1.0, 1.4), 9.0),
      sdSphere(pSW - vec3(6.5, -2.5, 3.2), 6.2),
      2.6
    );
    float dClouds = min(cNE, cSW);
    float dLantern = sdRoundBox3D(pNE - vec3(0.0, 0.0, 16.5 + bob), vec3(3.2, 3.2, 4.2), 1.2);
    return (dLantern < dClouds) ? vec2(dLantern, 2.0) : vec2(dClouds, 1.0);
  } else if (theme == 2) {
    // Cyber Metropolis: Brutalist twin micro-skyscrapers on NE + data pylon on SW
    float t1 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 10.5), vec3(6.2, 6.2, 10.5), 1.0);
    float t2 = sdRoundBox3D(pNE - vec3(-10.5, 3.5, 7.0), vec3(4.8, 4.8, 7.0), 0.8);
    float beacon = sdSphere(pNE - vec3(0.0, 0.0, 23.5 + bob * 0.5), 2.2);
    float swPylon = sdCappedCylinder(pSW - vec3(0.0, 0.0, 6.0), 3.4, 6.0);
    float dStruct = min(min(t1, t2), swPylon);
    return (beacon < dStruct) ? vec2(beacon, 2.0) : vec2(dStruct, 1.0);
  } else if (theme == 3) {
    // Monument Oasis: 3-tier stepped sandstone ziggurat on NE + sun orb + SW sanctuary pillar
    float z1 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 2.4), vec3(9.8, 9.8, 2.4), 1.0);
    float z2 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 6.2), vec3(6.8, 6.8, 2.0), 0.9);
    float z3 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 9.6), vec3(3.8, 3.8, 1.8), 0.8);
    float swCol = sdRoundBox3D(pSW - vec3(0.0, 0.0, 5.5), vec3(4.2, 4.2, 5.5), 1.0);
    float dZigg = min(min(z1, min(z2, z3)), swCol);
    float sunOrb = sdSphere(pNE - vec3(0.0, 0.0, 15.5 + bob), 3.0);
    return (sunOrb < dZigg) ? vec2(sunOrb, 2.0) : vec2(dZigg, 1.0);
  } else {
    // Deep Cosmos: NE telemetry dish pedestal & orb + SW levitating astral crystal
    float baseNE = sdCappedCylinder(pNE - vec3(0.0, 0.0, 3.6), 7.0, 3.6);
    float orbNE = sdSphere(pNE - vec3(0.0, 0.0, 12.5 + bob), 3.8);
    float baseSW = sdCappedCylinder(pSW - vec3(0.0, 0.0, 2.4), 6.0, 2.4);
    float orbSW = sdSphere(pSW - vec3(0.0, 0.0, 9.8 - bob), 3.2);
    float dBase = min(baseNE, baseSW);
    float dOrb = min(orbNE, orbSW);
    return (dOrb < dBase) ? vec2(dOrb, 2.0) : vec2(dBase, 1.0);
  }
}

vec3 calcPropNormal(vec3 p, vec2 center, vec2 halfSize, int theme, float time) {
  const vec2 e = vec2(0.22, -0.22);
  return normalize(
    e.xyy * mapCornerProps(p + e.xyy, center, halfSize, theme, time).x +
    e.yyx * mapCornerProps(p + e.yyx, center, halfSize, theme, time).x +
    e.yxy * mapCornerProps(p + e.yxy, center, halfSize, theme, time).x +
    e.xxx * mapCornerProps(p + e.xxx, center, halfSize, theme, time).x
  );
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

vec4 shadeCornerProps(vec3 pPlane, vec3 raySlope, vec2 center, vec2 halfSize, int theme, float time, vec3 V) {
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;
  float t0 = (28.0 - pPlane.z) / slopeZ;
  float t1 = (0.0 - pPlane.z) / slopeZ;
  float tStart = min(t0, t1);
  float tEnd = max(t0, t1);
  float rayLen = length(raySlope);
  vec3 rd = raySlope / max(rayLen, 1e-4);
  vec3 ro = pPlane + raySlope * tStart;
  float maxDist = (tEnd - tStart) * rayLen;

  vec2 neCorner = center + vec2(halfSize.x - 32.0, -halfSize.y + 30.0);
  vec2 swCorner = center + vec2(-halfSize.x + 32.0, halfSize.y - 30.0);
  vec3 pMid = pPlane + raySlope * (0.5 * (tStart + tEnd));
  if (min(length(pMid.xy - neCorner), length(pMid.xy - swCorner)) > 36.0) {
    return vec4(0.0);
  }

  float t = 0.0;
  float matId = 0.0;
  bool hit = false;
  for (int i = 0; i < 24; i++) {
    vec3 p = ro + rd * t;
    vec2 res = mapCornerProps(p, center, halfSize, theme, time);
    if (res.x < 0.25) {
      hit = true;
      matId = res.y;
      break;
    }
    t += res.x;
    if (t > maxDist) break;
  }
  if (!hit) return vec4(0.0);

  vec3 pHit = ro + rd * t;
  vec3 N = calcPropNormal(pHit, center, halfSize, theme, time);
  vec3 L = normalize(vec3(-0.48, -0.58, 0.66));
  float diff = max(dot(N, L), 0.0);
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.5);

  vec3 baseCol = vec3(0.8);
  vec3 emissive = vec3(0.0);
  if (theme == 1) {
    baseCol = (matId > 1.5) ? vec3(1.0, 0.88, 0.52) : vec3(0.95, 0.97, 1.0);
    if (matId > 1.5) emissive = vec3(1.0, 0.72, 0.24) * 0.68;
  } else if (theme == 2) {
    baseCol = (matId > 1.5) ? vec3(0.0, 0.95, 1.0) : vec3(0.11, 0.14, 0.24);
    if (matId > 1.5) emissive = vec3(0.0, 0.90, 1.0) * 0.85;
    else {
      float winBand = smoothstep(0.3, 0.7, sin(pHit.z * 2.2));
      emissive = vec3(0.0, 0.82, 1.0) * winBand * 0.28 + vec3(0.95, 0.22, 0.62) * rim * 0.35;
    }
  } else if (theme == 3) {
    baseCol = (matId > 1.5) ? vec3(1.0, 0.84, 0.38) : vec3(0.88, 0.64, 0.48);
    if (matId > 1.5) emissive = vec3(1.0, 0.78, 0.28) * 0.72;
  } else {
    baseCol = (matId > 1.5) ? vec3(0.38, 0.84, 1.0) : vec3(0.18, 0.24, 0.38);
    if (matId > 1.5) emissive = vec3(0.28, 0.78, 1.0) * 0.68;
  }

  vec3 col = baseCol * (0.38 + diff * 0.68) + vec3(0.85, 0.92, 1.0) * rim * 0.25 + emissive;
  return vec4(acesFilm(col), 1.0);
}

void main() {
  vec2 center = 0.5 * (v_bounds.xy + v_bounds.zw);
  vec2 halfSize = max(vec2(110.0, 80.0), 0.5 * (v_bounds.zw - v_bounds.xy));
  float isPrinciple = v_meta.x;
  float focusAlpha = v_meta.y;

  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;

  // Ray-plane intersections with Top Deck (Z = 0), Mid Trim (Z = -7), Base Plinth (Z = -18), and Ground (Z = -22)
  vec3 pTop = pPlane + raySlope * ((0.0 - pPlane.z) / slopeZ);
  vec3 pMid = pPlane + raySlope * ((-7.0 - pPlane.z) / slopeZ);
  vec3 pBot = pPlane + raySlope * ((-18.0 - pPlane.z) / slopeZ);
  vec3 pShadow = pPlane + raySlope * ((-22.0 - pPlane.z) / slopeZ);

  float cornerR = 18.0;
  float dTop = sdRoundBox2D(pTop.xy - center, halfSize, cornerR);
  float dMid = sdRoundBox2D(pMid.xy - center, halfSize + vec2(3.5), cornerR + 2.5);
  float dBot = sdRoundBox2D(pBot.xy - center, halfSize + vec2(7.0), cornerR + 5.0);
  float dShadow = sdRoundBox2D(pShadow.xy - center - vec2(8.0, 12.0), halfSize + vec2(8.0), cornerR + 8.0);

  float fwTop = clamp(fwidth(dTop), 0.5, 2.5);
  float fwBot = clamp(fwidth(dBot), 0.5, 2.5);
  float topMask = 1.0 - smoothstep(-fwTop * 0.5, fwTop * 0.5, dTop);
  float midMask = (1.0 - smoothstep(-fwTop * 0.5, fwTop * 0.5, dMid)) * (1.0 - topMask);
  float sideMask = (1.0 - smoothstep(-fwBot * 0.5, fwBot * 0.5, dBot)) * (1.0 - topMask) * (1.0 - midMask);
  float slabMask = clamp(topMask + midMask + sideMask, 0.0, 1.0);

  float shadowAlpha = (1.0 - smoothstep(-6.0, 34.0, dShadow)) * (0.42 + focusAlpha * 0.14) * (1.0 - slabMask);
  if (slabMask < 0.003 && shadowAlpha < 0.003) {
    discard;
  }

  // Theme-Specific Physical Material Palettes (Synchronized 1:1 with the 3D World Stage Plane at Z = -22)
  vec3 topAlbedo;
  vec3 midTrimAlbedo;
  vec3 sideChassisAlbedo;
  vec3 rimHighlightCol;
  vec3 skyZenithCol;
  vec3 groundBounceCol;
  float roughness = 0.42;
  float metallic = 0.12;

  if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Sunlit Alabaster-Ivory Sanctuary + Jade/Gold Filigree) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.95, 0.91, 0.83) : vec3(0.90, 0.93, 0.97);
    midTrimAlbedo = vec3(0.84, 0.72, 0.48); // Warm sunlit gold trim band
    sideChassisAlbedo = vec3(0.58, 0.65, 0.76);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.98, 0.78, 0.32) : vec3(0.22, 0.82, 0.68);
    skyZenithCol = vec3(0.88, 0.95, 1.0);
    groundBounceCol = vec3(0.32, 0.56, 0.78);
    roughness = 0.34;
    metallic = 0.08;
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Matte Carbon-Obsidian Megastructure + Neon Cyan/Magenta Trim) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.11, 0.09, 0.18) : vec3(0.075, 0.095, 0.155);
    midTrimAlbedo = isPrinciple > 0.5 ? vec3(0.92, 0.22, 0.62) : vec3(0.04, 0.78, 0.94);
    sideChassisAlbedo = vec3(0.04, 0.05, 0.09);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.95, 0.28, 0.68) : vec3(0.02, 0.90, 1.0);
    skyZenithCol = vec3(0.18, 0.42, 0.75);
    groundBounceCol = vec3(0.35, 0.08, 0.38);
    roughness = 0.24;
    metallic = 0.58;
  } else if (u_themeCode == 3) {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Warm Terracotta-Rose & Sunlit Sandstone + Turquoise Inlay) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.91, 0.78, 0.62) : vec3(0.87, 0.69, 0.57);
    midTrimAlbedo = vec3(0.20, 0.74, 0.68); // Sacred turquoise glazed tile band
    sideChassisAlbedo = vec3(0.58, 0.37, 0.30);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.98, 0.76, 0.24) : vec3(0.16, 0.82, 0.74);
    skyZenithCol = vec3(0.98, 0.84, 0.68);
    groundBounceCol = vec3(0.14, 0.52, 0.56);
    roughness = 0.62;
    metallic = 0.04;
  } else {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Anodized Starlight Slate Deck + Brass/Cyan Orrery Inlays) ──
    topAlbedo = isPrinciple > 0.5 ? vec3(0.14, 0.15, 0.24) : vec3(0.10, 0.13, 0.22);
    midTrimAlbedo = isPrinciple > 0.5 ? vec3(0.88, 0.68, 0.28) : vec3(0.22, 0.68, 0.96);
    sideChassisAlbedo = vec3(0.055, 0.075, 0.135);
    rimHighlightCol = isPrinciple > 0.5 ? vec3(0.98, 0.78, 0.32) : vec3(0.32, 0.78, 1.0);
    skyZenithCol = vec3(0.38, 0.62, 0.96);
    groundBounceCol = vec3(0.14, 0.22, 0.42);
    roughness = 0.28;
    metallic = 0.46;
  }

  // ── Razor-Sharp 1px fwidth() Architectural Deck Craftsmanship & Corner Prop Sockets ──
  vec2 localXY = pTop.xy - center;
  vec2 neCorner = center + vec2(halfSize.x - 32.0, -halfSize.y + 30.0);
  vec2 swCorner = center + vec2(-halfSize.x + 32.0, halfSize.y - 30.0);
  float dPropSocket = min(length(pTop.xy - neCorner), length(pTop.xy - swCorner));
  float propSocketRing = aaLine(dPropSocket - 13.0, 0.45);
  float propSocketPad = 1.0 - smoothstep(12.0, 13.5, dPropSocket);

  // Recessed inner border channel (-10px from outer slab edge)
  float innerChannel = aaLine(dTop + 10.0, 0.45);

  if (u_themeCode == 1) {
    // Celestial Sky: Carved marble sanctuary tiles + golden wind-compass rose + jade corner sockets
    vec2 tileDist = abs(fract(pTop.xy / 64.0 + 0.5) - 0.5) * 64.0;
    float seam = max(aaLine(tileDist.x, 0.0), aaLine(tileDist.y, 0.0));
    float ring1 = aaLine(length(localXY) - min(halfSize.x, halfSize.y) * 0.52, 0.45);
    float ring2 = aaLine(length(localXY) - min(halfSize.x, halfSize.y) * 0.76, 0.35);
    topAlbedo = mix(topAlbedo, vec3(0.76, 0.82, 0.90), seam * 0.32);
    topAlbedo = mix(topAlbedo, vec3(0.82, 0.88, 0.95), propSocketPad * 0.6);
    topAlbedo += vec3(0.88, 0.68, 0.28) * (ring1 * 0.28 + ring2 * 0.18 + innerChannel * 0.32 + propSocketRing * 0.45);
  } else if (u_themeCode == 2) {
    // Cyber Metropolis: Precision circuit grid + glowing micro-vias + corner tower pads
    vec2 gridDist = abs(fract(pTop.xy / 44.0 + 0.5) - 0.5) * 44.0;
    float trace = max(aaLine(gridDist.x, 0.0), aaLine(gridDist.y, 0.0));
    float viaDot = 1.0 - smoothstep(1.2, 2.2, length(gridDist));
    topAlbedo = mix(topAlbedo, vec3(0.04, 0.05, 0.09), propSocketPad * 0.75);
    topAlbedo += rimHighlightCol * (trace * 0.09 + viaDot * 0.25 + innerChannel * 0.38 + propSocketRing * 0.52);
  } else if (u_themeCode == 3) {
    // Monument Oasis: Stepped sandstone courtyard + recessed turquoise water channel + ziggurat plinths
    vec2 stoneDist = abs(fract(pTop.xy / 56.0 + 0.5) - 0.5) * 56.0;
    float joint = max(aaLine(stoneDist.x, 0.0), aaLine(stoneDist.y, 0.0));
    float canal = aaLine(dTop + 16.0, 0.85);
    topAlbedo = mix(topAlbedo, topAlbedo * 0.84, joint * 0.42 + propSocketPad * 0.35);
    topAlbedo = mix(topAlbedo, vec3(0.14, 0.78, 0.72), canal * 0.62 + innerChannel * 0.28 + propSocketRing * 0.48);
  } else {
    // Deep Cosmos: Anodized star-chart deck + concentric brass/cyan astrolabe rings
    vec2 deckDist = abs(fract(pTop.xy / 56.0 + 0.5) - 0.5) * 56.0;
    float deckSeam = max(aaLine(deckDist.x, 0.0), aaLine(deckDist.y, 0.0));
    float orbit1 = aaLine(length(localXY) - min(halfSize.x, halfSize.y) * 0.46, 0.45);
    float orbit2 = aaLine(length(localXY) - min(halfSize.x, halfSize.y) * 0.74, 0.35);
    topAlbedo = mix(topAlbedo, vec3(0.06, 0.08, 0.15), propSocketPad * 0.7);
    topAlbedo += rimHighlightCol * (deckSeam * 0.07 + orbit1 * 0.22 + orbit2 * 0.15 + innerChannel * 0.34 + propSocketRing * 0.48);
  }

  // ── Physical Node Mounting Sockets + Contact AO + Coloured Light Bounce on Deck ──
  // Every 3D node sculpture sits inside a precision-inlaid concentric mounting socket on the island deck!
  float nodeAO = 0.0;
  vec3 nodeBounceLight = vec3(0.0);
  float socketWellMask = 0.0;
  vec3 socketRingGlow = vec3(0.0);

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
    vec2 rawDelta = pTop.xy - np.xy;
    float rawDist = length(rawDelta);

    // Precision-inlaid concentric node mounting socket (inner well r=19.5, inner collar r=20, outer degree ring r=25.5)
    float wellPad = 1.0 - smoothstep(18.5, 20.0, rawDist);
    float innerSocketRing = aaLine(rawDist - 20.0, 0.48);
    float outerSocketRing = aaLine(rawDist - 25.5, 0.35);
    float crossTick = (aaLine(rawDelta.x, 0.35) + aaLine(rawDelta.y, 0.35)) *
                      smoothstep(20.0, 21.0, rawDist) * (1.0 - smoothstep(25.0, 26.0, rawDist));

    vec3 nCol = u_nodeColorFocus[i].rgb;
    float focusBoost = u_nodeColorFocus[i].w;
    socketWellMask = max(socketWellMask, wellPad);
    socketRingGlow += nCol * (innerSocketRing * (0.55 + focusBoost * 0.35) + (outerSocketRing + crossTick * 0.7) * (0.28 + focusBoost * 0.22));

    // Soft contact shadow offset slightly along key light
    vec2 shadowCenter = np.xy + vec2(3.5 + lift * 0.22, 5.0 + lift * 0.32);
    float distS = length(pTop.xy - shadowCenter);
    float shadowRadius = 21.0 + lift * 0.45;
    float softPenumbra = exp(- (distS * distS) / (2.0 * shadowRadius * shadowRadius * 0.38));
    float contactCore = (1.0 - smoothstep(4.0, 16.5, rawDist)) * exp(-lift * 0.08);
    nodeAO = max(nodeAO, clamp(softPenumbra * 0.42 + contactCore * 0.32, 0.0, 0.68));

    float bounceFalloff = exp(- (rawDist * rawDist) / (2.0 * (30.0 + lift * 0.6) * (30.0 + lift * 0.6)));
    nodeBounceLight += nCol * bounceFalloff * (0.24 + focusBoost * 0.26);
  }

  // Darken the recessed node mounting well slightly and add crisp glowing socket rings
  vec3 wellBaseCol = (u_themeCode == 1 || u_themeCode == 3) ? (topAlbedo * 0.82) : (topAlbedo * 0.62);
  topAlbedo = mix(topAlbedo, wellBaseCol, socketWellMask * 0.75);
  topAlbedo += socketRingGlow;

  // Normal reconstruction for 3-tier bevelled architectural island
  vec2 g2 = gradRoundBox2D(pTop.xy - center, halfSize, cornerR);
  float bevelFactor = smoothstep(-5.5, 0.0, dTop);
  vec3 topNormal = normalize(vec3(g2 * bevelFactor * 0.58, 1.0));
  vec3 sideNormal = normalize(vec3(g2, 0.18));
  vec3 N = normalize(mix(sideNormal, topNormal, topMask + midMask * 0.35));

  vec3 V = normalize(-u_depthAxis);
  vec3 Lkey = normalize(vec3(-0.48, -0.58, 0.66));
  vec3 Lrim = normalize(vec3(0.62, 0.48, 0.62));
  vec3 Hkey = normalize(V + Lkey);

  vec3 baseAlbedo = topAlbedo * topMask + midTrimAlbedo * midMask + sideChassisAlbedo * sideMask;
  vec3 F0 = mix(vec3(0.04), baseAlbedo, metallic);

  // Cook-Torrance GGX Key Light + Hemisphere GI
  float NDF = distributionGGX(N, Hkey, roughness);
  float G = geometrySmith(N, V, Lkey, roughness);
  vec3 F = fresnelSchlick(max(dot(Hkey, V), 0.0), F0);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
  float NdotL = max(dot(N, Lkey), 0.0);
  vec3 specular = (NDF * G * F) / max(4.0 * max(dot(N, V), 0.0) * NdotL, 0.001);

  float hemiWeight = 0.5 + 0.5 * N.z;
  vec3 ambientGI = mix(groundBounceCol, skyZenithCol, hemiWeight) * baseAlbedo * 0.46;
  float rimNdotL = max(dot(N, Lrim), 0.0);
  vec3 rimLight = rimHighlightCol * rimNdotL * 0.22 * (1.0 - topMask * 0.65);

  // Side chassis architectural fluted louvers
  float chassisFlutes = smoothstep(0.2, 0.8, sin((pBot.x + pBot.y) * 0.22)) * sideMask * 0.06;

  vec3 slabColor = ambientGI + (kD * baseAlbedo / 3.14159265 + specular * 1.45) * NdotL * 1.48 + rimLight + chassisFlutes;
  slabColor *= (1.0 - nodeAO * topMask);
  slabColor += nodeBounceLight * topMask;

  // Razor-sharp 1px top perimeter chamfer highlight
  float outerChamfer = aaLine(dTop + 1.0, 0.55) * topMask;
  slabColor += rimHighlightCol * outerChamfer * (0.38 + focusAlpha * 0.42);
  slabColor += midTrimAlbedo * midMask * (0.22 + focusAlpha * 0.28);

  // Raymarch 3D Corner Props sitting inside the NE & SW corner sockets
  vec4 propHit = shadeCornerProps(pPlane, raySlope, center, halfSize, u_themeCode, u_time, V);
  slabColor = mix(slabColor, propHit.rgb, propHit.a);

  slabColor = acesFilm(slabColor);

  vec3 shadowTint = (u_themeCode == 1)
    ? vec3(0.03, 0.08, 0.16)
    : (u_themeCode == 3)
      ? vec3(0.02, 0.09, 0.12)
      : vec3(0.01, 0.02, 0.05);

  float finalAlpha = clamp(max(slabMask, propHit.a) + shadowAlpha, 0.0, 1.0);
  vec3 finalRgb = mix(shadowTint, slabColor, clamp(max(slabMask, propHit.a) / max(finalAlpha, 1e-4), 0.0, 1.0));
  fragColor = vec4(finalRgb, finalAlpha);
}
`;

// ============================================================================
// PASS 2: 3D NODE SCULPTURES (COOK-TORRANCE GGX PBR + SUBSURFACE SCATTERING)
// ============================================================================

const NODE_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posType;    // wx, wy, wz, archetypeCode
layout(location = 2) in vec4 a_colorFocus; // r, g, b, focusFlags
layout(location = 3) in vec2 a_extra;      // inSpotlight, animPhase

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
flat out vec2 v_extra;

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
  float rx = 38.0;
  float ry = 38.0;
  float zMin = -4.0;
  float zMax = 56.0;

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
flat in vec2 v_extra;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_themeCode;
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

// Returns vec2(signedDistance, materialPartId: 1.0 = body, 2.0 = luminous accent / ring, 3.0 = mounting base collar)
vec2 mapSculpture(vec3 p, int theme, int arch, float time, float phase) {
  float kSmooth = (theme == 1) ? 1.8 : (theme == 2) ? 2.4 : 0.75;
  float bob = sin(time * 2.2 + phase) * 1.4;

  // Universal precision mounting base collar at Z = 0..2.4 that locks physically into the island's 20px socket!
  float socketFlange = sdCappedCylinder(p - vec3(0.0, 0.0, 1.2), 17.5, 1.2);
  float socketRing = sdTorus(p - vec3(0.0, 0.0, 2.2), vec2(15.5, 0.85));

  float dBody = 1e5;
  float dAccent = socketRing;

  if (arch == 0) {
    // FACT: Astrolabe / Sanctuary / Holo / Sundial Pillar + Levitating Core + Orbiting Gimbal Ring
    float basePlinth = sdCappedCylinder(p - vec3(0.0, 0.0, 4.0), 13.5, 3.2);
    float colShaft = sdCappedCylinder(p - vec3(0.0, 0.0, 13.0), 8.2, 8.0);
    dBody = opSmoothUnion(socketFlange, opSmoothUnion(basePlinth, colShaft, kSmooth), 0.8);

    vec3 pOrb = p - vec3(0.0, 0.0, 27.5 + bob);
    float orb = sdSphere(pOrb, 6.2);
    vec3 pRing = pOrb;
    pRing.xz = rot2D(0.42) * pRing.xz;
    pRing.xy = rot2D(time * 0.9 + phase) * pRing.xy;
    float orbitRing = sdTorus(pRing, vec2(10.5, 0.85));
    dAccent = min(dAccent, min(orb, orbitRing));
  } else if (arch == 1) {
    // NOTE / HYPOTHESIS: Levitating Octahedral Crystal / Wind Spire + Twin Energy Rings
    float basePed = sdCappedCylinder(p - vec3(0.0, 0.0, 3.6), 12.2, 2.8);
    dBody = opSmoothUnion(socketFlange, basePed, 0.8);

    vec3 pGem = p - vec3(0.0, 0.0, 20.5 + bob * 1.2);
    pGem.xy = rot2D(time * 0.55 + phase) * pGem.xy;
    float gem = sdOctahedron(pGem * vec3(1.0, 1.0, 0.78), 13.8);
    dBody = opSmoothUnion(dBody, gem, kSmooth * 0.5);

    float core = sdSphere(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), 5.2);
    float midRing = sdTorus(p - vec3(0.0, 0.0, 8.2), vec2(11.5, 0.9));
    dAccent = min(dAccent, min(core, midRing));
  } else if (arch == 2) {
    // DECISION / CONCLUSION: Stepped Citadel Tower + Levitating Sovereign Crown Beacon
    float t1 = sdRoundBox(p - vec3(0.0, 0.0, 5.2), vec3(12.2, 12.2, 4.2), 2.4);
    float t2 = sdRoundBox(p - vec3(0.0, 0.0, 13.5), vec3(8.8, 8.8, 5.2), 2.0);
    float t3 = sdRoundBox(p - vec3(0.0, 0.0, 21.5), vec3(5.8, 5.8, 3.8), 1.5);
    dBody = opSmoothUnion(socketFlange, opSmoothUnion(opSmoothUnion(t1, t2, kSmooth), t3, kSmooth), 0.8);

    vec3 pCrown = p - vec3(0.0, 0.0, 30.5 + bob * 0.8);
    pCrown.xy = rot2D(time * 0.7 + phase) * pCrown.xy;
    float crownRing = sdTorus(pCrown, vec2(7.6, 1.15));
    float crownCore = sdSphere(pCrown, 3.6);
    float waistCollar = sdRoundBox(p - vec3(0.0, 0.0, 9.5), vec3(10.8, 10.8, 0.9), 1.2);
    dAccent = min(dAccent, min(min(crownRing, crownCore), waistCollar));
  } else if (arch == 3) {
    // PRINCIPLE: Grand Sanctuary Rotunda + Levitating Celestial Halo
    float base1 = sdCappedCylinder(p - vec3(0.0, 0.0, 3.6), 15.2, 2.8);
    float base2 = sdCappedCylinder(p - vec3(0.0, 0.0, 8.5), 11.8, 3.0);
    float dome = sdSphere(p - vec3(0.0, 0.0, 14.5), 10.2);
    dBody = opSmoothUnion(socketFlange, opSmoothUnion(opSmoothUnion(base1, base2, kSmooth), dome, kSmooth * 1.1), 0.8);

    float halo = sdTorus(p - vec3(0.0, 0.0, 28.5 + bob), vec2(11.2, 1.25));
    float starCore = sdOctahedron(p - vec3(0.0, 0.0, 28.5 + bob), 4.6);
    dAccent = min(dAccent, min(halo, starCore));
  } else {
    // FALSIFIED: Fractured Split Relic Monolith + Fault-Line Core
    float base = sdCappedCylinder(p - vec3(0.0, 0.0, 3.4), 12.8, 2.6);
    vec3 pShard = p - vec3(0.0, 0.0, 14.0);
    pShard.xz = rot2D(0.24) * pShard.xz;
    float box = sdRoundBox(pShard, vec3(7.6, 7.6, 10.5), 1.5);
    float cleft = abs(pShard.x * 0.82 + pShard.z * 0.44 - 1.2) - 1.55;
    float fractured = max(box, -cleft);
    dBody = opSmoothUnion(socketFlange, opSmoothUnion(base, fractured, 0.8), 0.8);
    dAccent = min(dAccent, sdSphere(p - vec3(0.5, 0.0, 13.5), 4.2));
  }

  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}

vec3 calcNormal(vec3 p, int theme, int arch, float time, float phase) {
  const vec2 e = vec2(0.18, -0.18);
  return normalize(
    e.xyy * mapSculpture(p + e.xyy, theme, arch, time, phase).x +
    e.yyx * mapSculpture(p + e.yyx, theme, arch, time, phase).x +
    e.yxy * mapSculpture(p + e.yxy, theme, arch, time, phase).x +
    e.xxx * mapSculpture(p + e.xxx, theme, arch, time, phase).x
  );
}

float calcSoftAO(vec3 pos, vec3 nor, int theme, int arch, float time, float phase) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 4; i++) {
    float h = 1.2 + 3.2 * float(i) / 3.0;
    float d = mapSculpture(pos + h * nor, theme, arch, time, phase).x;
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

void main() {
  vec3 nodeBase = v_posType.xyz;
  int arch = int(v_posType.w + 0.5);
  vec3 statusCol = v_colorFocus.rgb;
  float focusFlags = v_colorFocus.w;
  bool isEmphasized = focusFlags > 0.5;
  float inSpotlight = v_extra.x;
  float animPhase = v_extra.y;

  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);

  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;
  float t0 = (nodeBase.z + 52.0 - pPlane.z) / slopeZ;
  float t1 = (nodeBase.z - 4.0 - pPlane.z) / slopeZ;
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
    vec2 res = mapSculpture(p, u_themeCode, arch, u_time, animPhase);
    minDist = min(minDist, res.x);
    if (res.x < 0.16) {
      hit = true;
      hitMat = res.y;
      break;
    }
    t += res.x;
    if (t > maxDist) break;
  }

  float edgeAA = 1.0 - smoothstep(0.0, 0.95, minDist);
  if (!hit && edgeAA < 0.01) {
    discard;
  }

  vec3 pHit = ro + rd * t;
  vec3 N = calcNormal(pHit, u_themeCode, arch, u_time, animPhase);
  vec3 V = normalize(-rd);
  vec3 Lkey = normalize(vec3(-0.48, -0.58, 0.66));
  vec3 Lrim = normalize(vec3(0.65, 0.52, 0.55));
  vec3 Hkey = normalize(V + Lkey);
  float ao = calcSoftAO(pHit, N, u_themeCode, arch, u_time, animPhase);

  vec3 bodyAlbedo;
  vec3 skyColor;
  vec3 groundColor;
  float roughness = 0.35;
  float metallic = 0.12;
  float sssStrength = 0.18;

  if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (Sculpted White Marble & Jade Sanctuary) ──
    bodyAlbedo = isEmphasized ? vec3(0.98, 0.99, 1.0) : vec3(0.92, 0.95, 0.99);
    skyColor = vec3(0.85, 0.94, 1.0);
    groundColor = vec3(0.32, 0.54, 0.76);
    roughness = 0.24;
    metallic = 0.08;
    sssStrength = 0.38;
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (Brushed Gunmetal Chrome & Neon Core) ──
    bodyAlbedo = isEmphasized ? vec3(0.18, 0.22, 0.34) : vec3(0.11, 0.14, 0.24);
    skyColor = vec3(0.18, 0.52, 0.92);
    groundColor = vec3(0.38, 0.08, 0.42);
    roughness = 0.18;
    metallic = 0.68;
    sssStrength = 0.28;
  } else if (u_themeCode == 3) {
    // ── THEME 3: MONUMENT OASIS (Sun-Baked Terracotta Sandstone & Turquoise/Gold) ──
    bodyAlbedo = isEmphasized ? vec3(0.96, 0.84, 0.72) : vec3(0.90, 0.74, 0.62);
    skyColor = vec3(0.98, 0.82, 0.64);
    groundColor = vec3(0.14, 0.52, 0.56);
    roughness = 0.54;
    metallic = 0.05;
    sssStrength = 0.22;
  } else {
    // ── THEME 0: DEEP COSMOS (Anodized Starlight Titanium & Brass/Cyan Orrery) ──
    bodyAlbedo = isEmphasized ? vec3(0.24, 0.30, 0.46) : vec3(0.16, 0.20, 0.34);
    skyColor = vec3(0.42, 0.68, 1.0);
    groundColor = vec3(0.12, 0.18, 0.36);
    roughness = 0.22;
    metallic = 0.54;
    sssStrength = 0.24;
  }

  bool isAccentPart = hitMat > 1.5;
  vec3 albedo = isAccentPart ? mix(statusCol, vec3(1.0), 0.18) : bodyAlbedo;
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
  vec3 sssCol = statusCol * wrapNdotL * sssStrength * (isAccentPart ? 0.95 : 0.45);

  float fresnelRim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 rimLight = mix(vec3(0.92, 0.95, 1.0), statusCol, 0.55) * fresnelRim * (0.45 + (isEmphasized ? 0.45 : 0.0));
  float backLight = max(dot(N, Lrim), 0.0);
  rimLight += statusCol * backLight * 0.24 * ao;

  vec3 emissive = isAccentPart
    ? statusCol * (0.62 + (isEmphasized ? 0.42 : 0.0) + 0.14 * sin(u_time * 3.0 + animPhase))
    : statusCol * smoothstep(10.0, 0.0, pHit.z) * 0.18;

  vec3 color = ambientGI + (kD * albedo / 3.14159265 + specular * 1.55) * NdotL * 1.55 * ao + sssCol + rimLight + emissive;
  color = acesFilm(color);

  float alpha = (hit ? 1.0 : edgeAA) * inSpotlight;
  fragColor = vec4(color, alpha);
}
`;

// ============================================================================
// WEBGL2 STUDIO RENDERER CLASS
// ============================================================================

export class KeystoneSdfStudioRenderer {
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
  private nodeInstanceData = new Float32Array(256 * 10);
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
          premultipliedAlpha: false,
          powerPreference: "high-performance",
        });
        if (!gl) return null;

        // Enable standard derivatives just in case, though built-in in WebGL2 GLSL ES 3.00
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
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 40, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 16);
        gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 40, 32);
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

  private themeToCode(theme: string): number {
    if (theme === "glass") return 1;
    if (theme === "tabletop") return 2;
    if (theme === "terrain") return 3;
    return 0;
  }

  private bindCameraUniforms(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    scene: SdfStudioSceneInput,
  ) {
    const { rig } = scene;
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
    gl.uniform1i(gl.getUniformLocation(prog, "u_themeCode"), this.themeToCode(scene.theme));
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
      this.slabMetaUniformData[mOff + 1] = s.focusAlpha;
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
      this.nodePosUniformData[base + 0] = n.wx;
      this.nodePosUniformData[base + 1] = n.wy;
      this.nodePosUniformData[base + 2] = n.wz;
      this.nodePosUniformData[base + 3] = n.archetypeCode;
      this.nodeColUniformData[base + 0] = n.statusRgb[0];
      this.nodeColUniformData[base + 1] = n.statusRgb[1];
      this.nodeColUniformData[base + 2] = n.statusRgb[2];
      this.nodeColUniformData[base + 3] = n.isFocused || n.isHovered ? 1.0 : 0.0;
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
      this.slabInstanceData[off + 5] = s.focusAlpha;
    }

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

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
      const off = i * 10;
      this.nodeInstanceData[off + 0] = n.wx;
      this.nodeInstanceData[off + 1] = n.wy;
      this.nodeInstanceData[off + 2] = n.wz;
      this.nodeInstanceData[off + 3] = n.archetypeCode;
      this.nodeInstanceData[off + 4] = n.statusRgb[0];
      this.nodeInstanceData[off + 5] = n.statusRgb[1];
      this.nodeInstanceData[off + 6] = n.statusRgb[2];
      this.nodeInstanceData[off + 7] = n.isFocused || n.isHovered ? 1.0 : 0.0;
      this.nodeInstanceData[off + 8] = n.inSpotlight ? 1.0 : 0.25;
      this.nodeInstanceData[off + 9] = n.animPhase;
    }

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.nodeProgram);
    this.bindCameraUniforms(gl, this.nodeProgram, scene);

    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeInstanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nodeInstanceData.subarray(0, nodeCount * 10));
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.canvas, 0, 0);
    targetCtx.restore();
    return true;
  }
}

export const sharedSdfStudioRenderer = new KeystoneSdfStudioRenderer();

