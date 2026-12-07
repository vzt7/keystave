import { KeystaveCameraRig3D } from "./cameraRig3d.ts";
import {
  getSdfStyleRevision,
  isBuiltinSdfStyleModule,
  listSdfStyleModules,
  resolveSdfStyleModule,
} from "./sdf/styleRegistry.ts";
import {
  type RgbTriple,
  SDF_PALETTE_SIZE,
  type SdfSculptureMaterial,
  type SdfSlabStyle,
  type SdfStyleModule,
  type SdfStyleModuleOf,
  type SdfStyleSlot,
} from "./sdf/styleTypes.ts";
import { FALSIFIED_CLEAVE_HEIGHT } from "./sdf/nodeForms.ts";
import { NODE_LAYER_FORM_GLSL } from "./sdf/sculptureModules.ts";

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
  /** `encodeSculptureCode`: layer archetype (0 fact … 4 principle) + 5 × status form (1 stale, 2 falsified) */
  archetypeCode: number;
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
 * Pure power-of-two capacity growth helper for dynamic instance buffers (`T1.7`).
 */
export function nextPowerOfTwoCapacity(current: number, required: number): number {
  let cap = Math.max(16, Math.trunc(current) || 16);
  const target = Math.max(0, Math.trunc(required) || 0);
  while (cap < target) {
    cap *= 2;
  }
  return cap;
}

/**
 * Pure 3D sculpture screen-radius LOD classifier matching `NODE_VERTEX_SHADER` /
 * `NODE_FRAGMENT_TEMPLATE` (`T1.8`).
 */
export function computeSculptureLodStepLimit(screenRadiusPx: number): {
  mode: "point" | "glyph" | "raymarch";
  maxSteps: number;
} {
  const r = Number.isFinite(screenRadiusPx) ? Math.max(0, screenRadiusPx) : 0;
  if (r < 1.5) {
    return { mode: "point", maxSteps: 0 };
  }
  if (r < 4.0) {
    return { mode: "glyph", maxSteps: 0 };
  }
  const maxSteps = Math.max(10, Math.min(40, Math.floor(r * 2.25)));
  return { mode: "raymarch", maxSteps };
}

/**
 * Style module ids per slot (`sdf/styleRegistry.ts`); an unknown id draws the slot's first module.
 * Each slot cross-dissolves on its own when its previous module differs.
 */
export interface SdfSceneStyles {
  backdrop3d: string;
  territory3d: string;
  sculpture3d: string;
  /** Modules being cross-dissolved away from; ignored once `mix` reaches 1. */
  prevBackdrop3d?: string;
  prevTerritory3d?: string;
  prevSculpture3d?: string;
  mix?: number;
  /**
   * The modules' params as the theme set them (`moduleParams.ts`); a module's own values when absent.
   * When both sides use the same module (or backdrop chunk) the caller passes the blended values on both.
   */
  backdropPalette?: readonly RgbTriple[];
  prevBackdropPalette?: readonly RgbTriple[];
  slab?: SdfSlabStyle;
  prevSlab?: SdfSlabStyle;
  material?: SdfSculptureMaterial;
  prevMaterial?: SdfSculptureMaterial;
  /** `material.accentMix`: how strongly the status color tints a sculpture body (default 0.38). */
  accentMix?: number;
}

export interface SdfStudioSceneInput {
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
  panX: number;
  panY: number;
  zoom: number;
  styles: SdfSceneStyles;
  rig: KeystaveCameraRig3D;
  animTick: number;
  slabs: SdfTerritorySlabInput[];
  nodes: SdfNodeSculptureInput[];
  /** `0.0` in 2.5D tabletop mode; `1.0` in true volumetric 3D space (fades tabletop slabs & enables 360° sky projection). */
  volumetricMix?: number;
  /** The rig's scene reach (`measureLayoutSceneReach3D`): the backdrop's horizon fog starts beyond it. */
  sceneReach?: number;
  /** Recessed world-space architectural datum stage `[centerX, centerY, datumZ, stageRadius]` for volumetric 3D space. */
  volumetricStage?: readonly [number, number, number, number];
}

// ============================================================================
// PASS 0A: QUARTER-RES TERRITORY FIELD TEXTURE (`territory_field`, MIN blend)
// - Evaluates each territory slab's dual-plane (`Z = -22.0` floor & `Z = 0.0` top deck)
//   rounded-box SDF instanced across all slabs (no 16-slab cap) and blends via `gl.MIN`
//   into a quarter-resolution texture (`RG16F` when float FBOs are supported, `RGBA8` fallback).
// ============================================================================

const TERRITORY_FIELD_VERTEX_SHADER = `#version 300 es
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
uniform float u_fieldZ;
uniform float u_volumetricMix;

out vec2 v_canvasWorld;
flat out vec4 v_bounds;

vec2 projectWorldToCanvas(vec3 w, out float outWClip) {
  vec3 d = w - u_lookAt;
  float cx = dot(d, u_rightAxis);
  float cy = dot(d, u_screenDownAxis);
  float cz = dot(d, u_depthAxis);
  outWClip = 1.0 + u_perspK * cz;
  float wClip = clamp(outWClip, 0.42, 2.2);
  float s = 1.0 / wClip;
  return u_lookAt.xy + vec2(cx * s, cy * s);
}

void main() {
  float volMix = clamp(u_volumetricMix, 0.0, 1.0);
  float pad = mix(720.0, 140.0, volMix);
  float zLo = u_fieldZ;
  float zHi = u_fieldZ + 38.0 * (1.0 - volMix);
  vec3 c0 = vec3(a_bounds.x - pad, a_bounds.y - pad, zLo);
  vec3 c1 = vec3(a_bounds.z + pad, a_bounds.y - pad, zLo);
  vec3 c2 = vec3(a_bounds.z + pad, a_bounds.w + pad, zLo);
  vec3 c3 = vec3(a_bounds.x - pad, a_bounds.w + pad, zLo);
  vec3 c4 = vec3(a_bounds.x - pad, a_bounds.y - pad, zHi);
  vec3 c5 = vec3(a_bounds.z + pad, a_bounds.y - pad, zHi);
  vec3 c6 = vec3(a_bounds.z + pad, a_bounds.w + pad, zHi);
  vec3 c7 = vec3(a_bounds.x - pad, a_bounds.w + pad, zHi);

  float w0, w1, w2, w3, w4, w5, w6, w7;
  vec2 p0 = projectWorldToCanvas(c0, w0);
  vec2 p1 = projectWorldToCanvas(c1, w1);
  vec2 p2 = projectWorldToCanvas(c2, w2);
  vec2 p3 = projectWorldToCanvas(c3, w3);
  vec2 p4 = projectWorldToCanvas(c4, w4);
  vec2 p5 = projectWorldToCanvas(c5, w5);
  vec2 p6 = projectWorldToCanvas(c6, w6);
  vec2 p7 = projectWorldToCanvas(c7, w7);

  float maxW = max(max(max(w0, w1), max(w2, w3)), max(max(w4, w5), max(w6, w7)));
  if (maxW <= 0.14) {
    v_canvasWorld = vec2(0.0);
    v_bounds = a_bounds;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 minP = min(min(min(p0, p1), min(p2, p3)), min(min(p4, p5), min(p6, p7)));
  vec2 maxP = max(max(max(p0, p1), max(p2, p3)), max(max(p4, p5), max(p6, p7)));

  vec2 cwPos = mix(minP, maxP, a_corner * 0.5 + 0.5);
  v_canvasWorld = cwPos;
  v_bounds = a_bounds;
  // Touch a_meta so attribute layout matches slabVao
  float metaGuard = a_meta.x * 0.0;

  vec2 logicalScreen = u_pan + cwPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.5 + metaGuard, 1.0);
}
`;

const TERRITORY_FIELD_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
flat in vec4 v_bounds;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform float u_fieldZ;
uniform float u_volumetricMix;

out vec4 fragColor;

float sdRoundBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  vec2 uvCam = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uvCam.x * u_rightAxis + uvCam.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uvCam.x * u_rightAxis + uvCam.y * u_screenDownAxis);
  float volMix = clamp(u_volumetricMix, 0.0, 1.0);
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;
  float tEye = -1.0 / max(u_perspK, 1e-4);

  vec2 sc = 0.5 * (v_bounds.xy + v_bounds.zw);
  vec2 sh = max(vec2(110.0, 80.0), 0.5 * (v_bounds.zw - v_bounds.xy));

  float d = 1e4;
  if (volMix >= 0.999) {
    float tDatum = (u_fieldZ - pPlane.z) / slopeZ;
    if (abs(raySlope.z) <= 1e-4 || tDatum < tEye * 0.85) {
      fragColor = vec4(1.0);
      return;
    }
    vec3 pDatum = pPlane + raySlope * tDatum;
    d = sdRoundBox2D(pDatum.xy - sc, sh, 24.0);
  } else {
    vec3 pFloor = pPlane + raySlope * ((u_fieldZ - pPlane.z) / slopeZ);
    vec3 pTopDeck = pPlane + raySlope * (((u_fieldZ + 22.0) - pPlane.z) / slopeZ);
    float dFloor = sdRoundBox2D(pFloor.xy - sc, sh, 18.0);
    float dTop = sdRoundBox2D(pTopDeck.xy - sc, sh, 18.0);
    float d25 = min(dFloor, dTop);
    if (volMix <= 0.001) {
      d = d25;
    } else {
      float tDatum = (u_fieldZ - pPlane.z) / slopeZ;
      float dDatum = (abs(raySlope.z) <= 1e-4 || tDatum < tEye * 0.85)
        ? 1e4
        : sdRoundBox2D((pPlane + raySlope * tDatum).xy - sc, sh, 24.0);
      d = mix(d25, dDatum, volMix);
    }
  }

  // Channel R encodes near-field [-24, +136] for crisp clear-zone & contact AO;
  // Channel G encodes wide-field [-160, +720] for outer cloud-sea terraces.
  float encodedNear = clamp((d + 24.0) / 160.0, 0.0, 1.0);
  float encodedWide = clamp((d + 160.0) / 880.0, 0.0, 1.0);
  fragColor = vec4(encodedNear, encodedWide, encodedWide, 1.0);
}
`;

// ============================================================================
// PASS 0B: UNIFIED 3D WORLD-SPACE STAGE FLOOR & ARCHIPELAGO ENVIRONMENT SHADER
// - Projects every screen pixel onto the exact 3D World Stage Plane (Z = -22.0)
//   using KeystaveCameraRig3D inverse ray math (0.00px drift against slabs/nodes).
// - Samples `u_territoryFieldTex` (`territory_field` pass) for `dArchipelago` / `dSmoothArch`.
// - Module functions are generated in at /*KS_BACKDROP_CHUNKS*/ (`buildSdfFragmentShaders`).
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

const BACKDROP_FRAGMENT_TEMPLATE = `#version 300 es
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
uniform int u_backdropCode;     // chunk index of the active backdrop3d module
uniform int u_prevBackdropCode; // chunk index of the module being cross-dissolved away from
uniform float u_backdropMix;    // 0.0 -> 1.0 smooth transition progress
uniform vec3 u_backdropPalette[20]; // active module's palette [0..9], previous module's [10..19]
uniform float u_time;

uniform int u_slabCount;
uniform float u_volumetricMix;
uniform float u_sceneReach;
uniform vec4 u_volStage;        // centerX, centerY, datumZ, stageRadius
uniform vec3 u_volAccent;       // palette-derived architectural line accent for volumetric 3D
uniform sampler2D u_territoryFieldTex;
uniform vec2 u_territoryFieldTexelSize;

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

// Smooth value noise in [0, 1] for low-frequency floor variation (haze, mottling, terrain). The lattice is
// turned 37° and blended with a quintic curve, so broad patches never line up into blocks along the axes.
float ksValueNoise(vec2 p) {
  p = mat2(0.8, -0.6, 0.6, 0.8) * p;
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 1 while a pattern repeating every spacing world units stays wider than about 12 screen pixels, falling
// to 0 by about 5 pixels, so a floor motif fades out instead of crowding into moire when zoomed out
float ksPatternFade(vec2 wPos, float spacing) {
  float px = max(max(fwidth(wPos.x), fwidth(wPos.y)), 1e-3);
  return 1.0 - smoothstep(spacing / 12.0, spacing / 5.0, px);
}

// Seamless 3D gradient-free quintic value noise (zero atan seams, zero poles, 100% C-infinity on S^2)
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float ksValueNoise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  );
}

// 100% seam-free 6-face equal-area cube-projected 1px crystalline pinpoints (zero atan, zero poles, zero blur)
vec3 evalCubeFacePinpoints(vec3 rd, float scaleInt, float density, vec2 seedOff, vec3 tintA, vec3 tintB) {
  vec3 ar = abs(rd);
  vec2 faceUv;
  float faceId;
  if (ar.x >= ar.y && ar.x >= ar.z) {
    faceId = rd.x >= 0.0 ? 0.0 : 1.0;
    faceUv = vec2(rd.z, rd.y) / max(ar.x, 1e-4);
  } else if (ar.y >= ar.x && ar.y >= ar.z) {
    faceId = rd.y >= 0.0 ? 2.0 : 3.0;
    faceUv = vec2(rd.x, rd.z) / max(ar.y, 1e-4);
  } else {
    faceId = rd.z >= 0.0 ? 4.0 : 5.0;
    faceUv = vec2(rd.x, rd.y) / max(ar.z, 1e-4);
  }
  // Equal-area tangent correction maps [-1, 1]^2 -> [-1, 1]^2 without corner stretching
  vec2 st = atan(faceUv) * 1.27323954;
  vec2 uv = st * scaleInt;
  vec2 dUv = vec2(
    max(length(vec2(dFdx(uv.x), dFdy(uv.x))), 1e-5),
    max(length(vec2(dFdx(uv.y), dFdy(uv.y))), 1e-5)
  );
  // 1px quad straddling a cube edge is strictly outside every star's [0.24..0.76] cell interior -> zero seam
  if (max(dUv.x, dUv.y) > 0.28) return vec3(0.0);

  vec2 id = floor(uv);
  vec2 gv = fract(uv) - 0.5;
  vec2 rnd = hash22(id + seedOff + vec2(faceId * 131.7, faceId * 71.3));
  if (rnd.x > density) return vec3(0.0);
  // Confined strictly inside [0.24..0.76] of each integer cell so no pinpoint ever touches a face or cell edge
  vec2 off = (rnd - 0.5) * 0.52;
  vec2 dPx = (gv - off) / dUv;
  float rPx = length(dPx);

  float mag = fract(rnd.x * 37.3 + rnd.y * 19.1);
  float sizeVar = 0.62 + 0.52 * mag * mag;
  float core = 1.0 - smoothstep(0.30 * sizeVar, 1.02 * sizeVar, rPx);
  float glint = exp(-rPx / max(0.52 * sizeVar, 0.30)) * 0.14;
  float lum = 0.24 + 0.76 * (mag * mag);
  return mix(tintA, tintB, rnd.y) * (core + glint) * lum;
}

// Seamless C-infinity architectural darkroom cyclorama + recessed world-space 3D perspective datum stage
// (Zero equator line, zero spherical wireframe seams, cohesive studio key-light dome, true 3D depth grounding)
vec3 evalVolumetricStudioSpace(
  vec3 pPlane,
  vec3 raySlope,
  vec3 rd,
  vec3 floorCol,
  vec3 horizonCol,
  vec3 accentCol,
  float dDatumField
) {
  // 1. C-infinity museum-dark cyclorama (strictly smooth z^2 Gaussian veil — zero |z| kink, zero equator line)
  float upSmooth = smoothstep(-0.85, 0.85, rd.z);
  float horizonVeil = exp(-rd.z * rd.z * 3.6);
  vec3 nadirCol = horizonCol * 0.58;
  vec3 zenithCol = horizonCol * 0.66;
  vec3 midAirCol = mix(horizonCol * 0.82, floorCol * 1.02, 0.58);
  vec3 col = mix(nadirCol, zenithCol, upSmooth);
  col = mix(col, midAirCol, horizonVeil * 0.68);

  // Cohesive overhead studio softbox key-light wash synced with 3D figurine PBR key light
  vec3 keyDir = normalize(vec3(-0.36, 0.34, 0.86));
  float keyWash = pow(clamp(dot(rd, keyDir) * 0.5 + 0.5, 0.0, 1.0), 2.8);
  col += mix(floorCol, accentCol, 0.18) * keyWash * 0.14;

  // Seamless 3D atmospheric depth mottling on S^2 (zero atan seam anywhere in 360 deg orbit)
  float atmo = ksValueNoise3D(rd * 2.1 + vec3(1.7, 3.1, 0.9)) * 0.65
             + ksValueNoise3D(rd * 4.6 - vec3(2.9, 1.3, 4.1)) * 0.35;
  col += mix(floorCol, accentCol, 0.22) * smoothstep(0.36, 0.94, atmo) * 0.044;

  // 2. Recessed world-space architectural datum stage (Z = u_volStage.z, cleanly below lowest 3D figurine rank)
  vec2 stageCenter = u_volStage.xy;
  float datumZ = u_volStage.z;
  float stageRadius = max(440.0, u_volStage.w);

  float datumOccMask = 0.0;
  float absSlopeZ = abs(raySlope.z);
  if (absSlopeZ > 1e-4) {
    float tDatum = (datumZ - pPlane.z) / raySlope.z;
    float tEye = -1.0 / max(u_perspK, 1e-4);
    float frontMask = smoothstep(tEye * 0.84, tEye * 0.54, tDatum);
    // Smooth grazing fade prevents any horizon cut or horizontal seam even at pitch = 0
    float grazeMask = smoothstep(0.045, 0.20, abs(rd.z));
    // Translucent underside view when orbiting below the datum plane
    float sideMask = mix(0.42, 1.0, smoothstep(-0.04, 0.08, -rd.z));

    vec2 fp = (pPlane + raySlope * clamp(tDatum, tEye * 0.88, 12000.0)).xy;
    vec2 rel = fp - stageCenter;
    float rWorld = length(rel);
    float rNorm = rWorld / stageRadius;
    float stageEnv = exp(-rNorm * rNorm * 0.62) * smoothstep(2.35, 0.92, rNorm);
    float datumVis = frontMask * grazeMask * sideMask * stageEnv;

    if (datumVis > 0.002) {
      datumOccMask = datumVis;
      // Soft architectural stage lighting pool directly under the floating causal constellation
      float poolGlow = exp(-rNorm * rNorm * 1.45);
      vec3 stageSurface = mix(floorCol * 1.38, accentCol * 0.28, 0.14);
      col = mix(col, stageSurface, datumVis * poolGlow * 0.56);

      // Subtle territory ground-projection pads (translucent dark-glass footprints on the datum floor)
      float insidePadMask = 0.0;
      if (u_slabCount > 0 && dDatumField < 640.0) {
        insidePadMask = smoothstep(10.0, -18.0, dDatumField);
        vec3 padFill = mix(floorCol * 1.62, accentCol * 0.34, 0.22);
        col = mix(col, padFill, insidePadMask * datumVis * 0.44);
        // Tight recessed shadow halo outside each projected footprint
        float dOut = max(0.0, dDatumField);
        float padAO = exp(-dOut / 28.0) * 0.20;
        col *= (1.0 - padAO * datumVis);
        // Silky world-unit edge-lit perimeter (zero quarter-res texel stairstepping during orbit)
        float padRim = exp(-abs(dDatumField) / 3.4) * smoothstep(24.0, 4.0, max(fwidth(fp.x), fwidth(fp.y)));
        col += mix(accentCol, vec3(0.92, 0.95, 0.99), 0.18) * padRim * 0.16 * datumVis;
      }

      // Precision 320u structural bay grid + crisp 1px '+' fiducial ticks (anti-moire faded)
      float bayStep = 320.0;
      vec2 bayCell = abs(fract(rel / bayStep + 0.5) - 0.5) * bayStep;
      float bayFade = ksPatternFade(fp, bayStep);
      float bayGrid = max(aaLine(bayCell.x, 0.0), aaLine(bayCell.y, 0.0));
      float bayFiducial = max(
        aaLine(bayCell.x, 0.0) * (1.0 - smoothstep(7.5, 10.5, bayCell.y)),
        aaLine(bayCell.y, 0.0) * (1.0 - smoothstep(7.5, 10.5, bayCell.x))
      );
      float gridPadQuiet = mix(1.0, 0.52, insidePadMask);
      col += accentCol * bayGrid * 0.095 * bayFade * datumVis * gridPadQuiet;
      col += mix(accentCol, vec3(0.92, 0.94, 0.98), 0.30) * bayFiducial * 0.24 * bayFade * datumVis;

      // Tactile 80u core studio micro-dots (anisotropic screen-pixel circular dots — zero grazing oval stretch)
      float subStep = 80.0;
      float subFade = ksPatternFade(fp, subStep) * smoothstep(1.38, 0.50, rNorm);
      if (subFade > 0.01) {
        vec2 subCell = abs(fract(rel / subStep + 0.5) - 0.5) * subStep;
        vec2 subPx = max(
          vec2(length(vec2(dFdx(fp.x), dFdy(fp.x))), length(vec2(dFdx(fp.y), dFdy(fp.y)))),
          vec2(0.5)
        );
        float subDot = 1.0 - smoothstep(0.62, 1.38, length(subCell / subPx));
        col += accentCol * subDot * 0.14 * subFade * datumVis * gridPadQuiet;
      }

      // Concentric architectural observatory rings (foreshortened true-perspective 3D ellipses!)
      float rFw = fwidth(rWorld);
      float ringFade = 1.0 - smoothstep(stageRadius * 0.04, stageRadius * 0.14, rFw);
      float rInner = stageRadius * 0.56;
      float rMain = stageRadius * 1.00;
      float rOuter = stageRadius * 1.44;
      float ring1 = aaLine(rWorld - rInner, 0.0) * 0.16;
      float ring2 = aaLine(rWorld - rMain, 0.0) * 0.29;
      float ring3 = aaLine(rWorld - rOuter, 0.0) * 0.12;
      // Pure algebraic 12-fold compass ticks (every 30 deg) strictly on the primary ring rim (zero atan!)
      vec2 dir = rel / max(rWorld, 1.0);
      float c2 = dir.x * dir.x - dir.y * dir.y;
      float s2 = 2.0 * dir.x * dir.y;
      float c4 = c2 * c2 - s2 * s2;
      float s4 = 2.0 * c2 * s2;
      float s6 = s4 * c2 + c4 * s2;
      float tickMask = smoothstep(15.0, 9.5, abs(rWorld - rMain));
      float compassTicks = aaLine(abs(s6) * (rWorld / 6.0), 0.0) * tickMask * 0.27;
      vec3 ringTint = mix(accentCol, vec3(0.92, 0.94, 0.98), 0.24);
      col += ringTint * (ring1 + ring2 + ring3 + compassTicks) * ringFade * datumVis;
    }
  }

  // 3. Sparse crystalline 1px distant micro-pinpoints in the outer deep space (zero blur, zero seams)
  float starQuietOverStage = 1.0 - datumOccMask * 0.72;
  vec3 starTintA = mix(accentCol, vec3(0.86, 0.90, 0.96), 0.42);
  vec3 starTintB = mix(accentCol, vec3(0.95, 0.94, 0.90), 0.65);
  vec3 starsNear = evalCubeFacePinpoints(rd, 16.0, 0.085, vec2(17.3, 41.9), starTintA, starTintB) * 0.22;
  vec3 starsFar  = evalCubeFacePinpoints(rd, 30.0, 0.105, vec2(73.1, 19.7), starTintB, vec3(0.94, 0.96, 1.0)) * 0.11;
  col += (starsNear + starsFar) * starQuietOverStage;
  return col;
}

// A backdrop chunk reads its module's palette as KS_PAL(i); evalBackdrop points ks_palBase at it.
int ks_palBase = 0;
#define KS_PAL(i) u_backdropPalette[ks_palBase + (i)]

/*KS_BACKDROP_CHUNKS*/

vec3 evalBackdrop(
  int code,
  int palBase,
  vec2 wPos,
  float dArchipelago,
  float dSmoothArch,
  float horizonMix
) {
  ks_palBase = palBase;
  vec3 col = vec3(0.03, 0.04, 0.08);
  vec3 horizonCol = vec3(0.015, 0.022, 0.048);
  // Intra-Island Clear Zone (方案 B · 岛内净空区):
  // Completely suppresses background grids, contour rings, and moving light streams inside and
  // immediately around document islands (dArchipelago <= -10), smoothly revealing environmental
  // textures and animations only in the outer periphery (dArchipelago >= 108).
  float islandClearMask = (u_slabCount > 0) ? smoothstep(-10.0, 108.0, dArchipelago) : 1.0;
  float gridFade = (1.0 - horizonMix * 0.85) * islandClearMask;

  /*KS_BACKDROP_DISPATCH*/

  // Two-tier architectural contact shadow under floating islands (tight contact + broad soft penumbra)
  if (u_slabCount > 0) {
    float dOut = max(0.0, dArchipelago);
    float islandAO = exp(-dOut / 34.0) * 0.22 + exp(-dOut / 9.5) * 0.14;
    col *= (1.0 - clamp(islandAO, 0.0, 0.36));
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
  vec3 rd = normalize(raySlope);

  // Intersect ray with the Unified 3D World Stage Plane (Z = -22.0) in 2.5D tabletop mode,
  // and blend smoothly into a 360-degree celestial sky dome when u_volumetricMix > 0 or near horizon.
  float floorValid = smoothstep(-0.04, -0.24, rd.z) * (1.0 - clamp(u_volumetricMix, 0.0, 1.0) * 0.88);
  float safeSlopeZ = min(raySlope.z, -0.18);
  vec3 pFloor = pPlane + raySlope * clamp((-22.0 - pPlane.z) / safeSlopeZ, -3600.0, 4800.0);
  vec2 wPosSky = u_lookAt.xy + rd.xy / max(abs(rd.z) + 0.38, 0.38) * 1450.0;
  vec2 wPos = mix(wPosSky, pFloor.xy, floorValid);

  // Sample signed distance to the Territory Island Archipelago from the quarter-res territory_field texture
  float dArchipelago = 1e5;
  float dSmoothArch = 1e5;
  if (u_slabCount > 0) {
    vec2 fieldUv = v_ndc * 0.5 + 0.5;
    vec2 centerField = texture(u_territoryFieldTex, fieldUv).rg;
    if (centerField.g < 0.999) {
      vec2 tOff = u_territoryFieldTexelSize * 0.75;
      vec2 f0 = texture(u_territoryFieldTex, fieldUv + vec2(-tOff.x, -tOff.y)).rg;
      vec2 f1 = texture(u_territoryFieldTex, fieldUv + vec2( tOff.x, -tOff.y)).rg;
      vec2 f2 = texture(u_territoryFieldTex, fieldUv + vec2(-tOff.x,  tOff.y)).rg;
      vec2 f3 = texture(u_territoryFieldTex, fieldUv + vec2( tOff.x,  tOff.y)).rg;
      vec2 avgField = centerField * 0.40 + (f0 + f1 + f2 + f3) * 0.15;
      float dWide = avgField.g * 880.0 - 160.0;
      float dNear = avgField.r * 160.0 - 24.0;
      dArchipelago = (avgField.r < 0.98) ? dNear : dWide;
      dSmoothArch = dWide;
    }
  }

  // Camera depth for smooth 3D aerial perspective horizon blend
  float volMix = clamp(u_volumetricMix, 0.0, 1.0);
  vec3 col = vec3(0.0);
  if (volMix < 0.995) {
    vec3 dFromLook = pFloor - u_lookAt;
    float camDepth = dot(dFromLook, u_depthAxis);
    float radialDist = length(wPos - u_lookAt.xy);
    // The fog starts beyond the scene, so a large project's far documents are never dimmed into the horizon
    float fogScale = max(1.0, u_sceneReach / 1800.0);
    float floorHorizon = clamp(smoothstep(900.0 * fogScale, 3400.0 * fogScale, radialDist) + smoothstep(450.0 * fogScale, 2200.0 * fogScale, camDepth) * 0.45, 0.0, 1.0);
    float skyHorizon = clamp(0.28 + (1.0 - abs(rd.z)) * 0.46, 0.0, 0.85);
    float horizonMix = mix(skyHorizon, floorHorizon, floorValid);

    col = evalBackdrop(u_backdropCode, 0, wPos, dArchipelago, dSmoothArch, horizonMix);
    if (u_backdropMix < 0.999 && u_prevBackdropCode != u_backdropCode) {
      vec3 prevCol = evalBackdrop(u_prevBackdropCode, 10, wPos, dArchipelago, dSmoothArch, horizonMix);
      float localMix = smoothstep(0.0, 1.0, clamp(u_backdropMix, 0.0, 1.0));
      col = mix(prevCol, col, localMix);
    }
    // Keep 2.5D floor subtly recessed below decks so foreground edges and sculptures stand out cleanly
    col *= 0.88;
  }

  // In volumetric 3D space, render the seamless studio cyclorama + recessed world-space datum stage
  if (volMix > 0.005) {
    float palMix = smoothstep(0.0, 1.0, clamp(u_backdropMix, 0.0, 1.0));
    vec3 curFloor = u_backdropPalette[0];
    vec3 curHor = u_backdropPalette[1];
    vec3 prevFloor = u_backdropPalette[10];
    vec3 prevHor = u_backdropPalette[11];
    bool dissolving = u_backdropMix < 0.999 && u_prevBackdropCode != u_backdropCode;
    vec3 floorPal = dissolving ? mix(prevFloor, curFloor, palMix) : curFloor;
    vec3 horPal = dissolving ? mix(prevHor, curHor, palMix) : curHor;
    vec3 volCol = evalVolumetricStudioSpace(pPlane, raySlope, rd, floorPal, horPal, u_volAccent, dArchipelago);
    col = volMix >= 0.995 ? volCol : mix(col, volCol, smoothstep(0.0, 1.0, volMix));
  }

  // Subtle studio vignette to anchor spatial focus without competing with foreground graph
  float vig = 1.0 - dot(v_ndc, v_ndc) * 0.068;
  col *= clamp(vig, 0.84, 1.0);

  col = acesFilm(col);

  // Subtle blue-noise dither for 100% band-free precision
  float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  fragColor = vec4(col + dither, 1.0);
}
`;

// ============================================================================
// PASS 1A: HALF-RES CONTACT AO + COLORED SCULPTURE GI SPLAT (`ao_splat`, MAX blend)
// - Splat-renders soft contact AO penumbras (A) and subtle colored sculpture bounce light
//   pools (RGB) under every 3D sculpture onto the Z = 0.0 slab top deck in one instanced draw.
// ============================================================================

const AO_SPLAT_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posType;    // wx, wy, wz, archetypeCode
layout(location = 2) in vec4 a_colorFocus; // r, g, b, emphasisMix
layout(location = 3) in vec3 a_extra;      // encodedOpacity, animPhase, sculptureScale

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
flat out vec2 v_shadowCenter;
flat out float v_shadowRadius;
flat out vec2 v_nodeCenter;
flat out float v_giRadius;
flat out vec4 v_colorFocus;
flat out float v_nodeAlphaWeight;
flat out float v_giStrength;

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
  vec3 np = a_posType.xyz;
  float lift = max(0.0, np.z);
  float nodeScale = clamp(a_extra.z > 0.1 ? a_extra.z : 1.0, 0.75, 1.55);
  float rawOpacity = a_extra.x;
  float isDimmed = rawOpacity < 0.0 ? 1.0 : 0.0;
  float nodeAlphaWeight = clamp(rawOpacity < 0.0 ? (-rawOpacity - 0.001) : rawOpacity, 0.0, 1.0);
  float emphasis = clamp(a_colorFocus.w, 0.0, 1.0);

  // Offset contact shadow opposite Lkey (-0.48, -0.58, 0.66) for physically grounded sculptures
  vec2 shadowCenter = np.xy + vec2(3.0 + lift * 0.22, 4.2 + lift * 0.26);
  float shadowRadius = (15.5 + lift * 0.34) * nodeScale;
  float giRadius = (26.0 + emphasis * 18.0 + lift * 0.26) * nodeScale;
  float heightAtten = 1.0 / (1.0 + lift * 0.032);
  float giStrength = (1.0 - isDimmed) * nodeAlphaWeight * heightAtten * (0.26 + 0.56 * emphasis);

  float pad = max(shadowRadius * 2.6, giRadius * 2.35);
  vec2 centerPad = 0.5 * (np.xy + shadowCenter);

  vec2 p0 = projectWorldToCanvas(vec3(centerPad.x - pad, centerPad.y - pad, 0.0));
  vec2 p1 = projectWorldToCanvas(vec3(centerPad.x + pad, centerPad.y - pad, 0.0));
  vec2 p2 = projectWorldToCanvas(vec3(centerPad.x + pad, centerPad.y + pad, 0.0));
  vec2 p3 = projectWorldToCanvas(vec3(centerPad.x - pad, centerPad.y + pad, 0.0));

  vec2 minP = min(min(p0, p1), min(p2, p3));
  vec2 maxP = max(max(p0, p1), max(p2, p3));

  vec2 cwPos = mix(minP, maxP, a_corner * 0.5 + 0.5);
  v_canvasWorld = cwPos;
  v_shadowCenter = shadowCenter;
  v_shadowRadius = shadowRadius;
  v_nodeCenter = np.xy;
  v_giRadius = giRadius;
  v_colorFocus = a_colorFocus;
  v_nodeAlphaWeight = nodeAlphaWeight;
  v_giStrength = giStrength;

  vec2 logicalScreen = u_pan + cwPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.5, 1.0);
}
`;

const AO_SPLAT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
flat in vec2 v_shadowCenter;
flat in float v_shadowRadius;
flat in vec2 v_nodeCenter;
flat in float v_giRadius;
flat in vec4 v_colorFocus;
flat in float v_nodeAlphaWeight;
flat in float v_giStrength;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;

out vec4 fragColor;

void main() {
  if (v_nodeAlphaWeight < 0.003) {
    discard;
  }
  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;

  vec3 pTop = pPlane + raySlope * ((0.0 - pPlane.z) / slopeZ);
  float distS = length(pTop.xy - v_shadowCenter);
  float softPenumbra = exp(-(distS * distS) / (2.0 * v_shadowRadius * v_shadowRadius * 0.34));
  float tightContact = exp(-(distS * distS) / (2.0 * v_shadowRadius * v_shadowRadius * 0.09));
  float ao = clamp((softPenumbra * 0.24 + tightContact * 0.22) * v_nodeAlphaWeight, 0.0, 0.48);

  float distG = length(pTop.xy - v_nodeCenter);
  float giFalloff = exp(-(distG * distG) / (2.0 * v_giRadius * v_giRadius * 0.28));
  vec3 giRgb = clamp(v_colorFocus.rgb * giFalloff * v_giStrength, 0.0, 1.0);

  if (ao < 0.002 && max(giRgb.r, max(giRgb.g, giRgb.b)) < 0.002) {
    discard;
  }
  fragColor = vec4(giRgb, ao);
}
`;

// ============================================================================
// PASS 1B: SEMI-TRANSLUCENT ARCHITECTURAL 3D TERRITORY ISLANDS
// - Lightweight, low-opacity by default (0.24..0.52 alpha) so territory blocks
//   never overpower the 3D scene or nodes; brightens smoothly on hover/focus.
// - Samples `u_aoTex` (`ao_splat` pass) in O(1) for contact AO under sculptures.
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
out vec2 v_screenUv;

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
  v_screenUv = ndc * 0.5 + 0.5;
  gl_Position = vec4(ndc, 0.5, 1.0);
}
`;

const SLAB_FRAGMENT_TEMPLATE = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
in vec4 v_bounds;
in vec2 v_meta;
in vec2 v_screenUv;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_slabCode;          // chunk index of the active territory3d module
uniform int u_prevSlabCode;      // chunk index of the module being cross-dissolved away from
uniform float u_slabMix;         // 0.0 -> 1.0 transition progress; 1.0 when the module did not change
uniform vec3 u_slabColors[10];   // active SlabStyle colors [0..4], previous [5..9]
uniform vec4 u_slabWeights;      // active patternWeight, deckOpacity, previous patternWeight, deckOpacity
uniform float u_time;
uniform sampler2D u_aoTex;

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

struct SlabStyle {
  vec3 top;
  vec3 topPrinciple;
  vec3 side;
  vec3 rim;
  vec3 rimPrinciple;
  float patternWeight;
  float deckOpacity;
};

/*KS_TERRITORY_CHUNKS*/

vec4 evalSlab(
  int code,
  SlabStyle style,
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
  /*KS_TERRITORY_DISPATCH*/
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

  // Soft contact AO (A) + colored sculpture GI radiance pool (RGB) sampled in O(1) from half-res ao_splat
  vec4 aoGi = texture(u_aoTex, v_screenUv);
  float nodeAO = clamp(aoGi.a, 0.0, 0.48);
  vec3 nodeGI = aoGi.rgb;

  // True 3D directional lighting for the 9px bevelled sidewall & top chamfer matching sculpture Lkey / Lrim
  vec2 wallGrad = gradRoundBox2D(pBot.xy - center, halfSize + vec2(4.0), cornerR + 3.0);
  vec3 sideNormal = normalize(vec3(wallGrad * 0.90, 0.435));
  vec3 Lkey = normalize(vec3(-0.48, -0.58, 0.66));
  vec3 Lrim = normalize(vec3(0.65, 0.52, 0.55));
  float sideKey = max(dot(sideNormal, Lkey), 0.0);
  float sideRim = max(dot(sideNormal, Lrim), 0.0);
  float sideLight = 0.58 + 0.52 * sideKey + 0.22 * sideRim;

  float tilePitch = 56.0;
  vec2 tileDist = abs(fract(pTop.xy / tilePitch + 0.5) - 0.5) * tilePitch;
  float seam = max(aaLine(tileDist.x, 0.0), aaLine(tileDist.y, 0.0));
  // Decks hold still: the cross marks keep one steady weight and the rim no longer carries a running light,
  // so the only change on a deck is its focus. Both inputs stay in the module signature for plugin modules.
  float cellBreathe = 0.3 * (1.0 - isDimmed * 0.85);
  float fiducialCross = max(
    aaLine(tileDist.x, 0.0) * (1.0 - smoothstep(2.5, 3.8, tileDist.y)),
    aaLine(tileDist.y, 0.0) * (1.0 - smoothstep(2.5, 3.8, tileDist.x))
  );

  float perimFlow = 0.0;
  float outerChamfer = aaLine(dTop + 0.8, 0.55) * topMask;

  SlabStyle curStyle = SlabStyle(
    u_slabColors[0], u_slabColors[1], u_slabColors[2], u_slabColors[3], u_slabColors[4],
    u_slabWeights.x, u_slabWeights.y
  );
  vec4 curOut = evalSlab(
    u_slabCode, curStyle, pTop, center, dTop, topMask, sideMask, slabMask, shadowAlpha,
    isPrinciple, focusAlpha, nodeAO, seam, fiducialCross, cellBreathe, outerChamfer, perimFlow
  );

  if (u_slabMix < 0.999) {
    SlabStyle prevStyle = SlabStyle(
      u_slabColors[5], u_slabColors[6], u_slabColors[7], u_slabColors[8], u_slabColors[9],
      u_slabWeights.z, u_slabWeights.w
    );
    vec4 prevOut = evalSlab(
      u_prevSlabCode, prevStyle, pTop, center, dTop, topMask, sideMask, slabMask, shadowAlpha,
      isPrinciple, focusAlpha, nodeAO, seam, fiducialCross, cellBreathe, outerChamfer, perimFlow
    );
    float localMix = smoothstep(0.0, 1.0, clamp(u_slabMix, 0.0, 1.0));
    curOut = mix(prevOut, curOut, localMix);
  }

  // Apply restrained studio skylight gradient on dark top deck so foreground sculptures & wires pop clearly
  vec2 normLocal = clamp((pTop.xy - center) / max(halfSize, vec2(1.0)), vec2(-1.0), vec2(1.0));
  float deckKeySheen = clamp(0.5 - 0.32 * normLocal.x - 0.36 * normLocal.y, 0.0, 1.0);
  vec3 deckLiftTint = isPrinciple > 0.5 ? curStyle.topPrinciple : curStyle.top;
  curOut.rgb += deckLiftTint * (0.26 + 0.34 * deckKeySheen + 0.20 * focusAlpha) * topMask * (1.0 - nodeAO * 0.85);
  curOut.rgb *= mix(1.0, sideLight, sideMask);
  vec3 chamferTint = isPrinciple > 0.5 ? curStyle.rimPrinciple : curStyle.rim;
  curOut.rgb += chamferTint * outerChamfer * sideKey * (0.14 + focusAlpha * 0.20);
  float innerBevel = smoothstep(-26.0, -1.0, dTop) * topMask;
  curOut.rgb += chamferTint * innerBevel * (0.015 + focusAlpha * 0.022);
  if (isDimmed < 0.5) {
    vec3 giPool = pow(max(nodeGI, vec3(0.0)), vec3(1.55)) * (0.045 + focusAlpha * 0.065);
    curOut.rgb += giPool * topMask * (1.0 - nodeAO * 0.58);
  }

  if (isDimmed > 0.5) {
    float luma = dot(curOut.rgb, vec3(0.299, 0.587, 0.114));
    curOut.rgb = mix(curOut.rgb, vec3(luma * 0.72), 0.88);
    curOut.a *= 0.45;
  }

  vec3 slabTone = acesFilm(curOut.rgb);
  // Exact Porter-Duff premultiplied alpha (no double/triple alpha darkening)
  float finalAlpha = clamp(curOut.a, 0.0, 0.88);
  fragColor = vec4(slabTone * finalAlpha, finalAlpha);
}
`;

// ============================================================================
// PASS 2: 3D NODE SCULPTURES (one `sculpture3d` module per draw + PBR + MORPH + LOD)
// Built-in modules (`sdf/sculptureModules.ts`) share the layer forms and differ in pedestal and material;
// status forms (stale ring, falsified cleave) wrap whichever module draws (`ksStatusForm`).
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
flat out vec2 v_impostorCenterCW;
flat out float v_screenRadius;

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

  vec2 centerCW = projectWorldToCanvas(basePos + vec3(0.0, 0.0, 16.0 * nodeScale));
  vec2 edgeCW = projectWorldToCanvas(basePos + u_rightAxis * (22.0 * nodeScale) + vec3(0.0, 0.0, 16.0 * nodeScale));
  float screenRadius = length(edgeCW - centerCW) * u_zoom;

  vec2 minP;
  vec2 maxP;
  if (screenRadius < 4.0) {
    float impostorPadCW = (max(screenRadius, 1.5) + 1.5) / max(u_zoom, 0.01);
    minP = centerCW - vec2(impostorPadCW);
    maxP = centerCW + vec2(impostorPadCW);
  } else {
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

    minP = min(min(min(p0, p1), min(p2, p3)), min(min(p4, p5), min(p6, p7)));
    maxP = max(max(max(p0, p1), max(p2, p3)), max(max(p4, p5), max(p6, p7)));
  }

  vec2 cwPos = mix(minP, maxP, a_corner * 0.5 + 0.5);
  v_canvasWorld = cwPos;
  v_posType = a_posType;
  v_colorFocus = a_colorFocus;
  v_extra = a_extra;
  v_impostorCenterCW = centerCW;
  v_screenRadius = screenRadius;

  vec2 logicalScreen = u_pan + cwPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.2, 1.0);
}
`;

const NODE_FRAGMENT_TEMPLATE = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
flat in vec4 v_posType;
flat in vec4 v_colorFocus;
flat in vec3 v_extra;
flat in vec2 v_impostorCenterCW;
flat in float v_screenRadius;

uniform float u_dpr;
uniform float u_zoom;
uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_sculptureCode;          // chunk index of the sculpture3d module being drawn
uniform vec3 u_sculptureColors[4];    // material bodyIdle, bodyEmphasis, sky, ground
uniform vec3 u_sculptureSurface;      // material roughness, metallic, subsurface
uniform float u_accentMix;            // material.accentMix: status color share of the body albedo
uniform float u_passAlpha;            // pass-level alpha multiplier for direct GL cross-dissolves
uniform float u_hdrOutput;            // 1.0 when rendering into RGBA16F HDR bloom buffer, 0.0 for direct SDR
uniform float u_volumetricMix;        // 1.0 in true volumetric 3D space (enables subtle aerial perspective)
uniform float u_sceneReach;           // scene reach for calibrated 3D depth attenuation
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

vec2 opMatMin(vec2 a, vec2 b) {
  return (a.x < b.x) ? a : b;
}

float sdHexPrism(vec3 p, vec2 h) {
  const vec3 k = vec3(-0.8660254, 0.5, 0.57735027);
  p = abs(p);
  p.xy -= 2.0 * min(dot(k.xy, p.xy), 0.0) * k.xy;
  vec2 d = vec2(
    length(p.xy - vec2(clamp(p.x, -k.z * h.x, k.z * h.x), h.x)) * sign(p.y - h.x),
    p.z - h.y
  );
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float sdOctPrism(vec3 p, float r, float h) {
  const vec3 k = vec3(-0.92387953, 0.38268343, 0.41421356);
  p = abs(p);
  p.xy -= 2.0 * min(dot(vec2(k.x, k.y), p.xy), 0.0) * vec2(k.x, k.y);
  p.xy -= 2.0 * min(dot(vec2(-k.x, k.y), p.xy), 0.0) * vec2(-k.x, k.y);
  vec2 d = vec2(
    length(p.xy - vec2(clamp(p.x, -k.z * r, k.z * r), r)) * sign(p.y - r),
    p.z - h
  );
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float sdCappedCone(vec3 p, float h, float r1, float r2) {
  vec2 q = vec2(length(p.xy), p.z);
  vec2 k1 = vec2(r2, h);
  vec2 k2 = vec2(r2 - r1, 2.0 * h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / max(dot(k2, k2), 0.0001), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(max(min(dot(ca, ca), dot(cb, cb)), 0.0));
}

float sdChamferBox(vec3 p, vec3 b, float ch) {
  vec3 q = abs(p) - b;
  float box = length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
  float cut = (q.x + q.y + q.z - ch) * 0.57735027;
  return max(box, cut);
}

float sdCapsuleSeg(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a;
  vec3 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

${NODE_LAYER_FORM_GLSL}
/*KS_SCULPTURE_CHUNKS*/

vec2 mapSculptureForCode(vec3 p, int code, int arch, float time, float phase) {
  float bob = sin(time * 2.2 + phase) * 1.4;
  /*KS_SCULPTURE_DISPATCH*/
}

// Status forms (frontend-and-canvas.md 2), the same around every module: a stale node wears a ring at its
// base; a falsified node is cleaved along a tilted plane, its upper part slid off and the cut faces lit
// in the status color (zone 2).
const vec3 KS_CLEAVE_N = vec3(0.38, 0.18, 0.907);

vec2 ksStatusForm(vec3 p, int code, int arch, int statusForm, float time, float phase) {
  if (statusForm == 2) {
    float pivotZ = KS_FORM_TOP[arch] * ${FALSIFIED_CLEAVE_HEIGHT.toFixed(2)};
    float h = KS_CLEAVE_N.z * pivotZ;
    vec2 lower = mapSculptureForCode(p, code, arch, time, phase);
    float keepLower = min(dot(p, KS_CLEAVE_N) - h, p.z - 2.0);
    if (keepLower > lower.x) lower = vec2(keepLower, 2.0);
    vec3 q = p - vec3(2.4, 0.6, pivotZ - 0.5);
    q.xz = rot2D(0.16) * q.xz;
    q.z += pivotZ;
    vec2 upper = mapSculptureForCode(q, code, arch, time, phase);
    float keepUpper = max(h - dot(q, KS_CLEAVE_N), 2.0 - q.z);
    if (keepUpper > upper.x) upper = vec2(keepUpper, 2.0);
    return opMatMin(lower, upper);
  }
  vec2 res = mapSculptureForCode(p, code, arch, time, phase);
  if (statusForm == 1) {
    res = opMatMin(res, vec2(sdTorus(p - vec3(0.0, 0.0, 0.7), vec2(8.4, 0.48)), 2.0));
  }
  return res;
}

// Evaluates the active module's exact sculpture SDF for an instance code (\`arch + KS_ARCH_COUNT * statusForm\`);
// modules cross-dissolve in two passes, never by warping distances
vec2 mapSculpture(vec3 p, int arch, float time, float phase) {
  return ksStatusForm(p, u_sculptureCode, arch % KS_ARCH_COUNT, arch / KS_ARCH_COUNT, time, phase);
}

// Small-size impostor: the class silhouette as a flat glyph (unit = the impostor radius, y up)
float sdGlyphBox(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

float ksLayerGlyph(vec2 g, int arch) {
  if (arch == 0) {
    // 0 · evidence: stacked archive books
    float b1 = sdGlyphBox(g - vec2(-0.06, -0.32), vec2(0.86, 0.26)) - 0.06;
    float b2 = sdGlyphBox(g - vec2(0.06, 0.18), vec2(0.76, 0.24)) - 0.06;
    return min(b1, b2);
  }
  if (arch == 1) {
    // 1 · claim: lightbulb globe + screw base
    float bulb = length(g - vec2(0.0, 0.24)) - 0.56;
    float sock = sdGlyphBox(g - vec2(0.0, -0.52), vec2(0.28, 0.26)) - 0.05;
    return min(bulb, sock);
  }
  if (arch == 2) {
    // 2 · question: question mark arc + lower dot
    float ring = abs(length(g - vec2(0.0, 0.36)) - 0.38) - 0.14;
    float cut = max(ring, -g.y + 0.14);
    float dotG = length(g - vec2(0.0, -0.52)) - 0.2;
    return min(cut, dotG);
  }
  if (arch == 3) {
    // 3 · option: forked signpost
    float pole = sdGlyphBox(g, vec2(0.14, 0.86)) - 0.04;
    float armR = sdGlyphBox(g - vec2(0.32, 0.36), vec2(0.54, 0.18)) - 0.04;
    float armL = sdGlyphBox(g - vec2(-0.32, -0.14), vec2(0.54, 0.18)) - 0.04;
    return min(pole, min(armR, armL));
  }
  if (arch == 4) {
    // 4 · decision: tilted gavel
    vec2 rg = rot2D(-0.55) * g;
    float head = sdGlyphBox(rg - vec2(-0.22, 0.0), vec2(0.28, 0.56)) - 0.06;
    float shaft = sdGlyphBox(rg - vec2(0.36, 0.0), vec2(0.54, 0.14)) - 0.04;
    return min(head, shaft);
  }
  if (arch == 5) {
    // 5 · outcome: hourglass X-frame
    float caps = sdGlyphBox(vec2(g.x, abs(g.y) - 0.72), vec2(0.68, 0.14)) - 0.04;
    float waist = max(abs(g.y) - 0.68, (abs(g.x) - abs(g.y) * 0.82 - 0.12) * 0.78);
    return min(caps, waist);
  }
  if (arch == 6) {
    // 6 · principle: classical Doric pillar
    float cap = sdGlyphBox(g - vec2(0.0, 0.66), vec2(0.78, 0.18)) - 0.05;
    float col = sdGlyphBox(g - vec2(0.0, -0.04), vec2(0.36, 0.62)) - 0.05;
    float base = sdGlyphBox(g - vec2(0.0, -0.72), vec2(0.72, 0.16)) - 0.05;
    return min(col, min(cap, base));
  }
  // 7 · goal: lighthouse tower + lantern beacon
  float tower = max(sdGlyphBox(g - vec2(0.0, -0.18), vec2(0.56, 0.68)), (abs(g.x) + g.y * 0.24 - 0.36) * 0.96);
  float lantern = length(g - vec2(0.0, 0.62)) - 0.3;
  return min(tower, lantern);
}

vec3 calcNormal(vec3 p, int arch, float time, float phase) {
  const vec2 e = vec2(0.16, -0.16);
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
    float h = 1.1 + 3.2 * float(i) / 3.0;
    float d = mapSculpture(pos + h * nor, arch, time, phase).x;
    occ += (h - d) * sca;
    sca *= 0.65;
  }
  return clamp(1.0 - 0.145 * occ, 0.22, 1.0);
}

// 6-step SDF soft directional self-shadowing (gated by screen radius LOD so distant nodes pay zero cost)
float calcSoftShadow(vec3 ro, vec3 rd, int arch, float time, float phase) {
  float res = 1.0;
  float t = 0.85;
  for (int i = 0; i < 6; i++) {
    float h = mapSculpture(ro + rd * t, arch, time, phase).x;
    res = min(res, clamp(5.8 * h / max(t, 0.35), 0.0, 1.0));
    if (res < 0.04) break;
    t += clamp(h, 1.0, 4.4);
    if (t > 24.0) break;
  }
  return smoothstep(0.0, 1.0, res);
}

// Geometric bevel curvature from 4 tangent SDF taps: positive on convex ridges/chamfers, negative in crevices
float calcSurfaceCurvature(vec3 p, vec3 N, int arch, float time, float phase) {
  vec3 T1 = normalize(abs(N.z) < 0.9 ? cross(N, vec3(0.0, 0.0, 1.0)) : cross(N, vec3(1.0, 0.0, 0.0)));
  vec3 T2 = cross(N, T1);
  float eps = 0.72;
  float s = mapSculpture(p + T1 * eps, arch, time, phase).x
          + mapSculpture(p - T1 * eps, arch, time, phase).x
          + mapSculpture(p + T2 * eps, arch, time, phase).x
          + mapSculpture(p - T2 * eps, arch, time, phase).x;
  return clamp(s / (eps * 1.15), -1.0, 1.0);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float microGrain3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i);
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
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

vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
  return F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

// Analytic Studio Softbox IBL: overhead architectural skylight, dual angled softboxes, and horizon sheen
vec3 evalStudioEnv(vec3 R, float roughness, vec3 skyLin, vec3 groundLin) {
  float up = clamp(R.z * 0.5 + 0.5, 0.0, 1.0);
  vec3 baseDome = mix(groundLin * 0.72, skyLin * 0.96, smoothstep(0.16, 0.88, up));
  float horizonBand = exp(-abs(R.z) * mix(5.2, 1.6, roughness)) * mix(0.46, 0.20, roughness);
  baseDome += mix(skyLin, vec3(0.92, 0.96, 1.0), 0.42) * horizonBand;

  vec3 keyBoxDir = normalize(vec3(-0.42, -0.52, 0.74));
  float keyCos = max(dot(R, keyBoxDir), 0.0);
  float keyExp = mix(30.0, 3.2, roughness * roughness);
  float keySoftbox = pow(keyCos, keyExp) * mix(1.75, 0.42, roughness);

  vec3 fillBoxDir = normalize(vec3(0.68, 0.46, 0.56));
  float fillCos = max(dot(R, fillBoxDir), 0.0);
  float fillExp = mix(16.0, 2.5, roughness * roughness);
  float fillSoftbox = pow(fillCos, fillExp) * mix(0.78, 0.26, roughness);

  return baseDome
    + vec3(1.0, 0.985, 0.96) * keySoftbox
    + mix(skyLin, vec3(0.86, 0.93, 1.0), 0.50) * fillSoftbox;
}

// AgX Punchy Filmic Tone Mapping (linear HDR -> display-encoded sRGB; preserves hue on bright lenses)
vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2
       - 40.14 * x4 * x
       + 31.96 * x4
       - 6.868 * x2 * x
       + 0.4298 * x2
       + 0.1191 * x
       - 0.00232;
}

vec3 agxToneMap(vec3 col) {
  const mat3 agxMat = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  const mat3 agxMatInv = mat3(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  const float minEv = -12.47393;
  const float maxEv = 4.026069;

  vec3 v = agxMat * max(col, vec3(0.0));
  v = clamp(log2(max(v, vec3(1e-6))), minEv, maxEv);
  v = (v - minEv) / (maxEv - minEv);
  v = clamp(agxDefaultContrastApprox(v), 0.0, 1.0);
  // Subtle Punchy look: sculpted contrast + chroma integrity without shifting luminance
  v = pow(v, vec3(1.10));
  float luma = dot(v, vec3(0.2126, 0.7152, 0.0722));
  v = mix(vec3(luma), v, 1.14);
  v = agxMatInv * v;
  return clamp(v, 0.0, 1.0);
}

void main() {
  vec3 nodeBase = v_posType.xyz;
  int arch = int(v_posType.w + 0.5);
  vec3 statusSrgb = v_colorFocus.rgb;
  vec3 statusLin = srgbToLinear(statusSrgb);
  float emphasisMix = clamp(v_colorFocus.w, 0.0, 1.0);
  float rawOpacity = v_extra.x;
  bool isDimmedDoc = rawOpacity < 0.0;
  float passAlpha = u_passAlpha > 0.0 ? clamp(u_passAlpha, 0.0, 1.0) : 1.0;
  float nodeOpacity = clamp(isDimmedDoc ? (-rawOpacity - 0.001) : rawOpacity, 0.0, 1.0) * passAlpha;
  if (nodeOpacity < 0.003) {
    discard;
  }
  float animPhase = v_extra.y;
  float nodeScale = clamp(v_extra.z > 0.1 ? v_extra.z : 1.0, 0.75, 1.55);
  float invScale = 1.0 / nodeScale;
  float effTime = isDimmedDoc ? 0.0 : u_time;

  float em = clamp(emphasisMix, 0.0, 1.0);
  vec3 rawShellLin = mix(srgbToLinear(u_sculptureColors[0]), srgbToLinear(u_sculptureColors[1]), em);
  // Architectural maquette restraint: resting sculpture bodies stay 85-95% pure theme material so
  // PBR light, shadow, and skyline silhouettes lead; semantic hue infuses gently on focus.
  vec3 bodyAlbedo = mix(rawShellLin, statusLin * (0.72 + 0.24 * em), u_accentMix * (0.04 + 0.14 * em));
  int statusForm = arch / KS_ARCH_COUNT;
  bool isAlertStatus = statusForm > 0;
  float glowGate = max(em, isAlertStatus ? 0.85 : 0.0);
  if (statusForm == 2) {
    // A falsified node's body loses its color; only the cleave and the lens keep the status hue
    float bodyLuma = dot(bodyAlbedo, vec3(0.2126, 0.7152, 0.0722));
    bodyAlbedo = mix(bodyAlbedo, vec3(bodyLuma) * 0.78, 0.70);
  }

  // Screen-radius sculpture LOD (T1.8): point impostor (< 1.5px) & layer glyph impostor (< 4.0px)
  if (v_screenRadius < 1.5) {
    float dPx = length((v_canvasWorld - v_impostorCenterCW) * u_zoom);
    float ptMask = 1.0 - smoothstep(0.35, 1.45, dPx);
    if (ptMask < 0.01) {
      discard;
    }
    vec3 ptCol = mix(bodyAlbedo, statusLin, 0.58 + 0.30 * em) * 1.25;
    if (isDimmedDoc) {
      float luma = dot(ptCol, vec3(0.2126, 0.7152, 0.0722));
      ptCol = mix(ptCol, vec3(luma) * vec3(0.72, 0.76, 0.82), 0.90) * 0.65;
    }
    ptCol = agxToneMap(ptCol);
    float ptAlpha = ptMask * nodeOpacity;
    fragColor = vec4(ptCol * ptAlpha, ptAlpha);
    return;
  }

  if (v_screenRadius < 4.0) {
    // Layer glyph impostor (1.5 to 4px): the form's silhouette, lit by the status color, with a crack
    // through a falsified node
    vec2 deltaPx = (v_canvasWorld - v_impostorCenterCW) * u_zoom;
    vec2 g = vec2(deltaPx.x, -deltaPx.y) / max(v_screenRadius, 1.0);
    float aa = 0.9 / max(v_screenRadius, 1.0);
    float glyphMask = 1.0 - smoothstep(-aa, aa, ksLayerGlyph(g, arch % KS_ARCH_COUNT));
    if (statusForm == 2) {
      glyphMask *= smoothstep(0.04, 0.04 + aa, abs(g.x * 0.6 - g.y * 0.8));
    }
    if (glyphMask < 0.01) {
      discard;
    }
    float glyphLight = 0.68 + 0.36 * clamp(0.5 + 0.5 * (g.y - g.x * 0.4), 0.0, 1.0);
    vec3 glyphCol = mix(bodyAlbedo, statusLin, 0.58 + 0.30 * em) * glyphLight * 1.15 + statusLin * 0.22;
    if (isDimmedDoc) {
      float luma = dot(glyphCol, vec3(0.2126, 0.7152, 0.0722));
      glyphCol = mix(glyphCol, vec3(luma) * vec3(0.72, 0.76, 0.82), 0.90) * 0.65;
    }
    glyphCol = agxToneMap(glyphCol);
    float glyphAlpha = glyphMask * nodeOpacity;
    fragColor = vec4(glyphCol * glyphAlpha, glyphAlpha);
    return;
  }

  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);

  // Full 3D Ray-AABB slab intersection so raymarching is tight at all camera pitches (including pitch <= 0)
  vec3 boxMin = nodeBase + vec3(-42.0, -42.0, -6.0) * nodeScale;
  vec3 boxMax = nodeBase + vec3( 42.0,  42.0, 56.0) * nodeScale;
  vec3 safeSlope = vec3(
    abs(raySlope.x) > 1e-5 ? raySlope.x : (raySlope.x >= 0.0 ? 1e-5 : -1e-5),
    abs(raySlope.y) > 1e-5 ? raySlope.y : (raySlope.y >= 0.0 ? 1e-5 : -1e-5),
    abs(raySlope.z) > 1e-5 ? raySlope.z : (raySlope.z >= 0.0 ? 1e-5 : -1e-5)
  );
  vec3 invSlope = 1.0 / safeSlope;
  vec3 t0 = (boxMin - pPlane) * invSlope;
  vec3 t1 = (boxMax - pPlane) * invSlope;
  vec3 tNear3 = min(t0, t1);
  vec3 tFar3  = max(t0, t1);
  float tStart = max(max(tNear3.x, tNear3.y), tNear3.z);
  float tEnd   = min(min(tFar3.x, tFar3.y), tFar3.z);
  if (tEnd < tStart) {
    discard;
  }

  float rayLen = length(raySlope);
  vec3 rd = raySlope / max(rayLen, 1e-4);
  vec3 ro = (pPlane + raySlope * tStart) - nodeBase;
  float maxDist = (tEnd - tStart) * rayLen;

  // Pixel-aware raymarch hit threshold & silhouette cone AA (razor-sharp at 10%..210% zoom)
  float pixelSizeWorld = 1.0 / max(0.15, u_zoom * max(u_dpr, 1.0));
  float hitEps = clamp(pixelSizeWorld * 0.28, 0.045, 0.16);

  float t = 0.0;
  float minDist = 1e5;
  float bestT = 0.0;
  float hitMat = 1.0;
  bool hit = false;
  int maxSteps = clamp(int(v_screenRadius * 2.25), 10, 40);

  for (int i = 0; i < 40; i++) {
    if (i >= maxSteps) break;
    vec3 p = ro + rd * t;
    vec2 res = mapSculpture(p * invScale, arch, effTime, animPhase);
    float scaledDist = res.x * nodeScale;
    if (scaledDist < minDist) {
      minDist = scaledDist;
      bestT = t;
      hitMat = res.y;
    }
    if (scaledDist < hitEps) {
      hit = true;
      hitMat = res.y;
      break;
    }
    t += scaledDist;
    if (t > maxDist) break;
  }

  float aaWidth = clamp(pixelSizeWorld * 1.15, 0.08, 0.95);
  float edgeAA = 1.0 - smoothstep(0.0, aaWidth, minDist);
  if (!hit && edgeAA < 0.01) {
    discard;
  }

  vec3 pHit = ro + rd * (hit ? t : bestT);
  vec3 pLocal = pHit * invScale;
  vec3 N = calcNormal(pLocal, arch, effTime, animPhase);
  vec3 V = normalize(-rd);
  vec3 Lkey = normalize(vec3(-0.48, -0.58, 0.66));
  vec3 Lrim = normalize(vec3(0.65, 0.52, 0.55));
  vec3 Hkey = normalize(V + Lkey);
  vec3 Hrim = normalize(V + Lrim);
  float NdotV = max(dot(N, V), 0.0);
  float ao = calcSoftAO(pLocal, N, arch, effTime, animPhase);

  // LOD-gated SDF soft self-shadowing (zero cost when zoomed out; crisp penumbras on close-up sculptures)
  float shadowWeight = smoothstep(10.0, 16.0, v_screenRadius);
  float rawShadow = shadowWeight > 0.001
    ? calcSoftShadow(pLocal + N * 0.32, Lkey, arch, effTime, animPhase)
    : 1.0;
  float keyShadow = mix(0.26, 1.0, mix(1.0, rawShadow, shadowWeight));

  // LOD-gated geometric bevel curvature (convex chamfer catch-light + concave crevice AO)
  float curvWeight = smoothstep(12.0, 18.0, v_screenRadius);
  float curvature = curvWeight > 0.001
    ? calcSurfaceCurvature(pLocal, N, arch, effTime, animPhase) * curvWeight
    : 0.0;
  float convexBevel = max(0.0, curvature);
  float cavityAO = clamp(1.0 + min(0.0, curvature) * 0.42, 0.62, 1.0);
  float effAO = ao * cavityAO;

  vec3 skyLin = srgbToLinear(u_sculptureColors[2]);
  vec3 groundLin = srgbToLinear(u_sculptureColors[3]);
  float roughness = u_sculptureSurface.x;
  float metallic = u_sculptureSurface.y;
  float sssStrength = u_sculptureSurface.z;

  bool isAccentPart = hitMat > 1.5 && hitMat < 2.5;
  bool isFittingsPart = hitMat >= 2.5 && hitMat < 3.5;
  bool isFramePart = hitMat >= 3.5 && hitMat < 4.5;
  bool isCowlPart = hitMat >= 4.5 && hitMat < 5.5;
  bool isMountPart = hitMat >= 5.5;

  // Material-property-driven micro-surface tactility (fine mineral grain on matte, brushed satin on metallic)
  float grain = 0.0;
  if (v_screenRadius >= 11.0 && !isAccentPart) {
    float grainFade = smoothstep(11.0, 18.0, v_screenRadius);
    float mineralWeight = smoothstep(0.36, 0.58, roughness) * (1.0 - metallic);
    float brushedWeight = smoothstep(0.22, 0.48, metallic);
    if (mineralWeight > 0.01) {
      float g3 = microGrain3D(pLocal * 1.45) - 0.5;
      grain += g3 * mineralWeight * grainFade;
    }
    if (brushedWeight > 0.01) {
      float brush = sin(pLocal.z * 6.5 + atan(pLocal.y, pLocal.x) * 2.0) * 0.5;
      grain += brush * 0.35 * brushedWeight * grainFade;
    }
  }

  vec3 albedo = bodyAlbedo;
  if (isAccentPart) {
    albedo = mix(statusLin, vec3(0.95, 0.96, 0.98), 0.10 + 0.06 * glowGate);
    roughness = mix(0.24, 0.11, glowGate);
    metallic = 0.18;
  } else if (isFittingsPart) {
    albedo = mix(bodyAlbedo * 0.38, groundLin, 0.32);
    roughness = clamp(roughness + 0.22, 0.28, 0.88);
    metallic = clamp(metallic * 0.55, 0.05, 0.48);
  } else if (isFramePart) {
    albedo = mix(bodyAlbedo * 0.62, skyLin * 0.48, 0.28);
    roughness = clamp(roughness * 0.80, 0.16, 0.48);
    metallic = clamp(metallic + 0.28, 0.36, 0.88);
  } else if (isCowlPart) {
    albedo = mix(
      mix(bodyAlbedo * 0.74, mix(groundLin, skyLin, 0.38), 0.28),
      statusLin,
      u_accentMix * (0.06 + 0.16 * em)
    );
    roughness = clamp(roughness + 0.06, 0.20, 0.68);
  } else if (isMountPart) {
    albedo = mix(clamp(bodyAlbedo * 1.22, 0.0, 1.0), skyLin, 0.38);
    roughness = 0.14;
    metallic = clamp(metallic + 0.36, 0.50, 0.92);
  }

  roughness = clamp(roughness + grain * 0.08, 0.08, 0.92);
  albedo *= (1.0 + grain * 0.055);

  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  float NDF = distributionGGX(N, Hkey, roughness);
  float G = geometrySmith(N, V, Lkey, roughness);
  vec3 F = fresnelSchlick(max(dot(Hkey, V), 0.0), F0);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);

  // Direct studio key light (warm architectural neutral) with soft self-shadow
  float NdotL = max(dot(N, Lkey), 0.0);
  vec3 keySpec = (NDF * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  vec3 keyRadiance = vec3(1.0, 0.99, 0.97) * 3.15;
  vec3 directKey = (kD * albedo / 3.14159265 + keySpec * 1.45) * keyRadiance * NdotL * keyShadow * effAO;

  // Secondary cool fill/rim light (sculpts shadow sides cleanly so figurines pop on dark architectural themes)
  float NdotRim = max(dot(N, Lrim), 0.0);
  float rimNDF = distributionGGX(N, Hrim, clamp(roughness + 0.12, 0.16, 0.92));
  vec3 rimRadiance = mix(skyLin, vec3(0.88, 0.94, 1.0), 0.48) * 1.08;
  vec3 directRim = (kD * albedo / 3.14159265 + rimNDF * F * 0.34) * rimRadiance * NdotRim * effAO;

  // Studio IBL: balanced hemisphere irradiance + crisp softbox specular dome
  vec3 R = reflect(-V, N);
  vec3 F_ibl = fresnelSchlickRoughness(NdotV, F0, roughness);
  vec3 kD_ibl = (vec3(1.0) - F_ibl) * (1.0 - metallic);
  float hemi = 0.5 + 0.5 * max(N.z, -0.35);
  vec3 diffuseIBL = mix(groundLin * 0.78, skyLin * 1.12, hemi) * kD_ibl * albedo * 0.80 * effAO;
  vec3 envSpec = evalStudioEnv(R, roughness, skyLin, groundLin);
  // Restrained status bounce, SSS, rim & emissive: luminous tactile architectural sculptures at rest;
  // alert states (stale/falsified) and focused/hovered nodes ignite with optical HDR radiance.
  float baseBounce = smoothstep(8.0, 0.0, pLocal.z) * (0.04 + 0.16 * glowGate);
  vec3 specularIBL = envSpec * F_ibl * mix(0.68, 1.28, 1.0 - roughness) * mix(0.72, 1.0, effAO);

  // Convex bevel edge catch-light (gives crisp architectural definition to every chamfer)
  float bevelLit = 0.40 + 0.60 * max(dot(N, Lkey), 0.0) * keyShadow;
  vec3 bevelSpecular = mix(vec3(0.96, 0.98, 1.0), mix(skyLin, statusLin, 0.18 + 0.34 * glowGate), 0.38)
    * convexBevel * bevelLit * mix(0.14, 0.30, 1.0 - roughness) * (0.95 + 0.40 * em);

  // Subsurface scattering wrap + architectural rim highlight
  float wrapNdotL = max(0.0, (dot(N, Lkey) + 0.44) / 1.44);
  vec3 sssCol = statusLin * wrapNdotL * sssStrength * (0.36 + 0.64 * glowGate)
    * (isAccentPart ? 0.92 : (isMountPart || isCowlPart ? 0.24 : 0.12));

  float fresnelRim = pow(1.0 - NdotV, 2.8);
  vec3 rimGlow = mix(mix(skyLin, vec3(0.96, 0.98, 1.0), 0.58), statusLin, isAccentPart ? (0.48 + 0.38 * glowGate) : (0.14 + 0.44 * glowGate))
    * fresnelRim * (0.30 + 0.42 * em);

  // Accent inlays gleam warmly as satin enamel/glass at rest (zero HDR bloom); alert & focused nodes ignite
  vec3 emissive = isAccentPart
    ? statusLin * (0.56 + 1.32 * glowGate + 0.14 * glowGate * sin(effTime * 3.0 + animPhase))
    : (isMountPart
        ? statusLin * (0.04 + 0.14 * glowGate)
        : statusLin * baseBounce);

  vec3 color = directKey + directRim + diffuseIBL + specularIBL + bevelSpecular + sssCol + rimGlow + emissive;

  // Unified 2.5D + 3D atmospheric depth cueing (gentle front-to-back separation without darkening into black)
  float camDepth = dot(nodeBase - u_lookAt, u_depthAxis);
  float reachSafe = max(780.0, u_sceneReach);
  float depthMaxAtten = mix(0.11, 0.22, clamp(u_volumetricMix, 0.0, 1.0));
  float depthAtten = smoothstep(reachSafe * 0.16, reachSafe * 1.40, camDepth) * depthMaxAtten;
  if (depthAtten > 0.002) {
    vec3 hazeLin = mix(groundLin, skyLin, 0.32) * 0.24;
    color = mix(color, hazeLin, depthAtten * (1.0 - 0.85 * glowGate));
  }

  if (isDimmedDoc) {
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(color, vec3(luma) * vec3(0.72, 0.76, 0.82), 0.90) * 0.64;
  }
  color = agxToneMap(color);

  // Selective HDR radiance excess reserved strictly for focused/hovered/alert sculptures (zero resting bloom noise)
  if (u_hdrOutput > 0.5 && !isDimmedDoc) {
    float bloomGate = smoothstep(0.18, 0.82, glowGate);
    if (bloomGate > 0.005) {
      vec3 hdrBoost = vec3(0.0);
      if (isAccentPart) {
        float lensBreath = 0.92 + 0.08 * sin(effTime * 3.0 + animPhase);
        hdrBoost += mix(statusSrgb, vec3(1.0), 0.05) * (0.68 * bloomGate) * lensBreath;
      } else if (isMountPart) {
        hdrBoost += mix(statusSrgb, vec3(1.0), 0.16) * (0.18 * bloomGate);
      }
      float specPeak = max(0.0, max(keySpec.r, max(keySpec.g, keySpec.b)) * NdotL * keyShadow - 0.70);
      hdrBoost += vec3(1.0, 0.98, 0.95) * min(specPeak * 0.22, 0.38) * bloomGate;
      hdrBoost += mix(statusSrgb, vec3(1.0), 0.12) * fresnelRim * bloomGate * 0.28;
      color += hdrBoost * passAlpha;
    }
  }

  // Premultiplied Porter-Duff output so WebGL2 -> 2D Canvas compositing applies linear nodeOpacity 1:1 with floating captions
  float alpha = (hit ? 1.0 : edgeAA) * nodeOpacity;
  fragColor = vec4(color * alpha, alpha);
}
`;

// ============================================================================
// SHADER GENERATION FROM STYLE MODULES (`sdf/styleRegistry.ts`)
// Each slot's chunks are inlined once (modules sharing a chunk key share a function) and selected
// by an integer code, so a cross-dissolve still blends two modules inside one draw, before tone mapping.
// ============================================================================

const SLOT_FUNCTION_PREFIX: Readonly<Record<SdfStyleSlot, string>> = {
  backdrop3d: "ks_backdrop",
  territory3d: "ks_territory",
  sculpture3d: "ks_sculpture",
};

export interface SdfShaderSet {
  territoryField: string;
  backdrop: string;
  aoSplat: string;
  slab: string;
  node: string;
  /** Chunk code per chunk key, per slot (the value of `u_backdropCode`, `u_slabCode`, `u_sculptureCode`). */
  codes: Readonly<Record<SdfStyleSlot, ReadonlyMap<string, number>>>;
}

function assembleSlotChunks(modules: readonly SdfStyleModule[], slot: SdfStyleSlot) {
  const codeByKey = new Map<string, number>();
  const functions: string[] = [];
  for (const module of modules) {
    if (module.slot !== slot || codeByKey.has(module.chunk.key)) continue;
    const code = codeByKey.size;
    codeByKey.set(module.chunk.key, code);
    const name = `${SLOT_FUNCTION_PREFIX[slot]}_${code}`;
    functions.push(`// ${slot} chunk ${code}: ${module.chunk.key}\n${module.chunk.glsl.replace(/\bKS_FN\b/g, name)}`);
  }
  if (codeByKey.size === 0) {
    throw new Error(`[Canvas Style] no ${slot} module is registered`);
  }
  return { glsl: functions.join("\n\n"), codeByKey };
}

/** `if (code == 0) {...} else if ... else {last}` over every chunk code of a slot. */
function dispatchByCode(count: number, statement: (functionName: string) => string, prefix: string, indent: string) {
  if (count === 1) return statement(`${prefix}_0`);
  const branches: string[] = [];
  for (let code = 0; code < count - 1; code++) {
    branches.push(`${code === 0 ? "" : "} else "}if (code == ${code}) {\n${indent}  ${statement(`${prefix}_${code}`)}`);
  }
  branches.push(`} else {\n${indent}  ${statement(`${prefix}_${count - 1}`)}\n${indent}}`);
  return branches.join(`\n${indent}`);
}

/** The fragment shaders for `modules` (normally every registered module). */
export function buildSdfFragmentShaders(modules: readonly SdfStyleModule[]): SdfShaderSet {
  const backdrop = assembleSlotChunks(modules, "backdrop3d");
  const territory = assembleSlotChunks(modules, "territory3d");
  const sculpture = assembleSlotChunks(modules, "sculpture3d");
  const territoryArgs =
    "style, pTop, center, dTop, topMask, sideMask, slabMask, shadowAlpha, isPrinciple, focusAlpha, nodeAO, seam, fiducialCross, cellBreathe, outerChamfer, perimFlow";
  return {
    territoryField: TERRITORY_FIELD_FRAGMENT_SHADER,
    backdrop: BACKDROP_FRAGMENT_TEMPLATE.replace("/*KS_BACKDROP_CHUNKS*/", backdrop.glsl).replace(
      "/*KS_BACKDROP_DISPATCH*/",
      dispatchByCode(
        backdrop.codeByKey.size,
        (fn) => `${fn}(wPos, dSmoothArch, horizonMix, gridFade, islandClearMask, col, horizonCol);`,
        SLOT_FUNCTION_PREFIX.backdrop3d,
        "  ",
      ),
    ),
    aoSplat: AO_SPLAT_FRAGMENT_SHADER,
    slab: SLAB_FRAGMENT_TEMPLATE.replace("/*KS_TERRITORY_CHUNKS*/", territory.glsl).replace(
      "/*KS_TERRITORY_DISPATCH*/",
      dispatchByCode(
        territory.codeByKey.size,
        (fn) => `return ${fn}(${territoryArgs});`,
        SLOT_FUNCTION_PREFIX.territory3d,
        "  ",
      ),
    ),
    node: NODE_FRAGMENT_TEMPLATE.replace("/*KS_SCULPTURE_CHUNKS*/", sculpture.glsl).replace(
      "/*KS_SCULPTURE_DISPATCH*/",
      dispatchByCode(
        sculpture.codeByKey.size,
        (fn) => `return ${fn}(p, arch, time, phase, bob);`,
        SLOT_FUNCTION_PREFIX.sculpture3d,
        "  ",
      ),
    ),
    codes: {
      backdrop3d: backdrop.codeByKey,
      territory3d: territory.codeByKey,
      sculpture3d: sculpture.codeByKey,
    },
  };
}

function listRegisteredSdfStyleModules(): SdfStyleModule[] {
  return [
    ...listSdfStyleModules("backdrop3d"),
    ...listSdfStyleModules("territory3d"),
    ...listSdfStyleModules("sculpture3d"),
  ];
}

interface SdfCameraUniformLocations {
  u_viewport: WebGLUniformLocation | null;
  u_dpr: WebGLUniformLocation | null;
  u_pan: WebGLUniformLocation | null;
  u_zoom: WebGLUniformLocation | null;
  u_lookAt: WebGLUniformLocation | null;
  u_rightAxis: WebGLUniformLocation | null;
  u_screenDownAxis: WebGLUniformLocation | null;
  u_depthAxis: WebGLUniformLocation | null;
  u_perspK: WebGLUniformLocation | null;
  u_time: WebGLUniformLocation | null;
}

interface SdfTerritoryFieldProgram {
  program: WebGLProgram;
  camera: SdfCameraUniformLocations;
  u_fieldZ: WebGLUniformLocation | null;
  u_volumetricMix: WebGLUniformLocation | null;
}

interface SdfBackdropProgram {
  program: WebGLProgram;
  camera: SdfCameraUniformLocations;
  u_backdropPalette: WebGLUniformLocation | null;
  u_backdropCode: WebGLUniformLocation | null;
  u_prevBackdropCode: WebGLUniformLocation | null;
  u_backdropMix: WebGLUniformLocation | null;
  u_slabCount: WebGLUniformLocation | null;
  u_volumetricMix: WebGLUniformLocation | null;
  u_sceneReach: WebGLUniformLocation | null;
  u_volStage: WebGLUniformLocation | null;
  u_volAccent: WebGLUniformLocation | null;
  u_territoryFieldTex: WebGLUniformLocation | null;
  u_territoryFieldTexelSize: WebGLUniformLocation | null;
}

interface SdfAoSplatProgram {
  program: WebGLProgram;
  camera: SdfCameraUniformLocations;
}

interface SdfSlabProgram {
  program: WebGLProgram;
  camera: SdfCameraUniformLocations;
  u_slabCode: WebGLUniformLocation | null;
  u_prevSlabCode: WebGLUniformLocation | null;
  u_slabMix: WebGLUniformLocation | null;
  u_slabColors: WebGLUniformLocation | null;
  u_slabWeights: WebGLUniformLocation | null;
  u_aoTex: WebGLUniformLocation | null;
}

interface SdfNodeProgram {
  program: WebGLProgram;
  camera: SdfCameraUniformLocations;
  u_accentMix: WebGLUniformLocation | null;
  u_passAlpha: WebGLUniformLocation | null;
  u_hdrOutput: WebGLUniformLocation | null;
  u_volumetricMix: WebGLUniformLocation | null;
  u_sceneReach: WebGLUniformLocation | null;
  u_sculptureCode: WebGLUniformLocation | null;
  u_sculptureColors: WebGLUniformLocation | null;
  u_sculptureSurface: WebGLUniformLocation | null;
}

interface SdfProgramSet {
  revision: number;
  territoryField: SdfTerritoryFieldProgram;
  backdrop: SdfBackdropProgram;
  aoSplat: SdfAoSplatProgram;
  slab: SdfSlabProgram;
  node: SdfNodeProgram;
  codes: SdfShaderSet["codes"];
}

function cacheCameraUniforms(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
): SdfCameraUniformLocations {
  return {
    u_viewport: gl.getUniformLocation(prog, "u_viewport"),
    u_dpr: gl.getUniformLocation(prog, "u_dpr"),
    u_pan: gl.getUniformLocation(prog, "u_pan"),
    u_zoom: gl.getUniformLocation(prog, "u_zoom"),
    u_lookAt: gl.getUniformLocation(prog, "u_lookAt"),
    u_rightAxis: gl.getUniformLocation(prog, "u_rightAxis"),
    u_screenDownAxis: gl.getUniformLocation(prog, "u_screenDownAxis"),
    u_depthAxis: gl.getUniformLocation(prog, "u_depthAxis"),
    u_perspK: gl.getUniformLocation(prog, "u_perspK"),
    u_time: gl.getUniformLocation(prog, "u_time"),
  };
}

// ============================================================================
// WEBGL2 STUDIO RENDERER CLASS
// ============================================================================

/**
 * Derives a theme-faithful volumetric 3D architectural line accent purely from a `backdrop3d`
 * module's RGB palette (zero theme-id branching). Prefers structural grid/contour/seam slots
 * (`2..4`) when luminous enough; otherwise lifts the floor tone strictly along its own hue.
 */
export function deriveVolumetricBackdropAccent(colors: readonly RgbTriple[]): RgbTriple {
  const floor = colors[0] ?? [0.05, 0.05, 0.056];
  let best: RgbTriple | null = null;
  let bestLuma = 0;
  const structuralEnd = Math.min(colors.length, 5);
  for (let i = 2; i < structuralEnd; i++) {
    const c = colors[i]!;
    const luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if (luma > bestLuma) {
      bestLuma = luma;
      best = c;
    }
  }
  if (best && bestLuma >= 0.14) {
    const target = Math.min(0.62, Math.max(0.38, bestLuma));
    const s = target / bestLuma;
    return [Math.min(1, best[0] * s), Math.min(1, best[1] * s), Math.min(1, best[2] * s)];
  }
  const floorLuma = Math.max(0.02, 0.2126 * floor[0] + 0.7152 * floor[1] + 0.0722 * floor[2]);
  const lift = 0.44 / floorLuma;
  return [
    Math.min(0.95, floor[0] * lift),
    Math.min(0.95, floor[1] * lift),
    Math.min(0.95, floor[2] * lift),
  ];
}

export class KeystaveSdfStudioRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private screenGl: WebGL2RenderingContext | null = null;
  private targetFramebuffer: WebGLFramebuffer | null = null;
  private hdrOutputActive = false;
  private programs: SdfProgramSet | null = null;
  /** Why the last program build left out registered (plugin) modules, if it did. */
  private shaderError: string | null = null;
  private slabColorUniformData = new Float32Array(10 * 3);
  private backdropPaletteUniformData = new Float32Array(SDF_PALETTE_SIZE * 2 * 3);
  private sculptureColorUniformData = new Float32Array(4 * 3);

  private backdropVao: WebGLVertexArrayObject | null = null;
  private slabVao: WebGLVertexArrayObject | null = null;
  private slabInstanceBuffer: WebGLBuffer | null = null;

  private nodeVao: WebGLVertexArrayObject | null = null;
  private nodeInstanceBuffer: WebGLBuffer | null = null;

  private slabCapacity = 64;
  private nodeCapacity = 256;
  private slabInstanceData = new Float32Array(64 * 6);
  private nodeInstanceData = new Float32Array(256 * 11);
  private lastUploadedSlabsRef: readonly SdfTerritorySlabInput[] | null = null;
  private lastUploadedNodesRef: readonly SdfNodeSculptureInput[] | null = null;

  private territoryFieldFbo: WebGLFramebuffer | null = null;
  private territoryFieldTex: WebGLTexture | null = null;
  private territoryFieldWidth = 0;
  private territoryFieldHeight = 0;
  private floatFboSupported = false;

  private aoFbo: WebGLFramebuffer | null = null;
  private aoTex: WebGLTexture | null = null;
  private aoWidth = 0;
  private aoHeight = 0;

  private initAttempted = false;

  private resetGlResources(): void {
    this.programs = null;
    this.backdropVao = null;
    this.slabVao = null;
    this.slabInstanceBuffer = null;
    this.nodeVao = null;
    this.nodeInstanceBuffer = null;
    this.territoryFieldFbo = null;
    this.territoryFieldTex = null;
    this.territoryFieldWidth = 0;
    this.territoryFieldHeight = 0;
    this.aoFbo = null;
    this.aoTex = null;
    this.aoWidth = 0;
    this.aoHeight = 0;
    this.lastUploadedSlabsRef = null;
    this.lastUploadedNodesRef = null;
  }

  private initGlBuffersAndPrograms(gl: WebGL2RenderingContext): boolean {
    try {
      this.floatFboSupported =
        gl.getExtension("EXT_color_buffer_float") !== null &&
        gl.getExtension("EXT_float_blend") !== null &&
        gl.getExtension("OES_texture_float_linear") !== null;
      if (!this.buildPrograms(gl)) {
        return false;
      }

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

      // Slab VAO (shared by territory_field and slab passes)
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

      // Node VAO (shared by ao_splat and node passes)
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
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Attaches the shared on-screen WebGL2 context (`#bitemporal-graph-canvas`) so passes draw
   * directly to the screen / active FBO without an offscreen canvas or `ctx.drawImage` copies (T2.1).
   * Pass `null` to detach (e.g. on `webglcontextlost` or when falling back to `canvas2d`).
   */
  public attachScreenGlContext(gl: WebGL2RenderingContext | null): boolean {
    if (this.screenGl === gl) {
      return gl !== null && this.programs !== null;
    }
    this.resetGlResources();
    this.screenGl = null;
    this.gl = null;
    this.canvas = null;
    this.targetFramebuffer = null;
    if (!gl) {
      this.initAttempted = false;
      return false;
    }
    if (!this.initGlBuffersAndPrograms(gl)) {
      this.initAttempted = false;
      return false;
    }
    this.screenGl = gl;
    this.gl = gl;
    this.initAttempted = true;
    return true;
  }

  public isDirectScreenMode(): boolean {
    return this.screenGl !== null && this.gl === this.screenGl;
  }

  public getActiveGlContext(): WebGL2RenderingContext | null {
    return this.gl;
  }

  public setTargetFramebuffer(fbo: WebGLFramebuffer | null): void {
    this.targetFramebuffer = fbo;
  }

  public getTargetFramebuffer(): WebGLFramebuffer | null {
    return this.targetFramebuffer;
  }

  public setHdrOutputActive(active: boolean): void {
    this.hdrOutputActive = active;
  }

  public isHdrOutputActive(): boolean {
    return this.hdrOutputActive;
  }

  private ensureContext(pixelWidth: number, pixelHeight: number): WebGL2RenderingContext | null {
    if (this.screenGl) {
      if (
        this.programs?.revision !== getSdfStyleRevision() &&
        !this.buildPrograms(this.screenGl)
      ) {
        return null;
      }
      return this.screenGl;
    }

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
        if (!gl || !this.initGlBuffersAndPrograms(gl)) {
          return null;
        }
        this.canvas = c;
        this.gl = gl;
      } catch {
        return null;
      }
    }

    if (!this.gl || !this.canvas) return null;
    if (this.programs?.revision !== getSdfStyleRevision() && !this.buildPrograms(this.gl)) {
      return null;
    }
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return this.gl;
  }

  private ensureSlabCapacity(gl: WebGL2RenderingContext, requiredCount: number): void {
    if (requiredCount <= this.slabCapacity) return;
    const nextCap = nextPowerOfTwoCapacity(this.slabCapacity, requiredCount);
    this.slabCapacity = nextCap;
    this.slabInstanceData = new Float32Array(nextCap * 6);
    this.lastUploadedSlabsRef = null;
    if (this.slabInstanceBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.slabInstanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.slabInstanceData.byteLength, gl.DYNAMIC_DRAW);
    }
  }

  private ensureNodeCapacity(gl: WebGL2RenderingContext, requiredCount: number): void {
    if (requiredCount <= this.nodeCapacity) return;
    const nextCap = nextPowerOfTwoCapacity(this.nodeCapacity, requiredCount);
    this.nodeCapacity = nextCap;
    this.nodeInstanceData = new Float32Array(nextCap * 11);
    this.lastUploadedNodesRef = null;
    if (this.nodeInstanceBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeInstanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.nodeInstanceData.byteLength, gl.DYNAMIC_DRAW);
    }
  }

  private uploadSlabInstances(gl: WebGL2RenderingContext, slabs: readonly SdfTerritorySlabInput[]): number {
    const slabCount = slabs.length;
    if (slabCount === 0 || !this.slabInstanceBuffer) return 0;
    this.ensureSlabCapacity(gl, slabCount);
    if (this.lastUploadedSlabsRef === slabs) {
      return slabCount;
    }
    for (let i = 0; i < slabCount; i++) {
      const s = slabs[i]!;
      const off = i * 6;
      this.slabInstanceData[off + 0] = s.minX;
      this.slabInstanceData[off + 1] = s.minY;
      this.slabInstanceData[off + 2] = s.maxX;
      this.slabInstanceData[off + 3] = s.maxY;
      this.slabInstanceData[off + 4] = s.isPrinciple ? 1.0 : 0.0;
      this.slabInstanceData[off + 5] = s.isDimmed ? -1.0 : s.focusAlpha;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.slabInstanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.slabInstanceData.subarray(0, slabCount * 6));
    this.lastUploadedSlabsRef = slabs;
    return slabCount;
  }

  private uploadNodeInstances(gl: WebGL2RenderingContext, nodes: readonly SdfNodeSculptureInput[]): number {
    const nodeCount = nodes.length;
    if (nodeCount === 0 || !this.nodeInstanceBuffer) return 0;
    this.ensureNodeCapacity(gl, nodeCount);
    if (this.lastUploadedNodesRef === nodes) {
      return nodeCount;
    }
    for (let i = 0; i < nodeCount; i++) {
      const n = nodes[i]!;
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
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeInstanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nodeInstanceData.subarray(0, nodeCount * 11));
    this.lastUploadedNodesRef = nodes;
    return nodeCount;
  }

  private ensureTerritoryFieldTarget(
    gl: WebGL2RenderingContext,
    pixelWidth: number,
    pixelHeight: number,
  ): boolean {
    const tfW = Math.max(1, pixelWidth >> 2);
    const tfH = Math.max(1, pixelHeight >> 2);
    if (
      this.territoryFieldFbo &&
      this.territoryFieldTex &&
      this.territoryFieldWidth === tfW &&
      this.territoryFieldHeight === tfH
    ) {
      return true;
    }
    if (!this.territoryFieldTex) {
      this.territoryFieldTex = gl.createTexture();
    }
    if (!this.territoryFieldFbo) {
      this.territoryFieldFbo = gl.createFramebuffer();
    }
    if (!this.territoryFieldTex || !this.territoryFieldFbo) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.territoryFieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.territoryFieldFbo);
    let allocated = false;
    if (this.floatFboSupported) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, tfW, tfH, 0, gl.RG, gl.HALF_FLOAT, null);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        this.territoryFieldTex,
        0,
      );
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
        allocated = true;
      }
    }
    if (!allocated) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tfW, tfH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        this.territoryFieldTex,
        0,
      );
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.territoryFieldWidth = tfW;
    this.territoryFieldHeight = tfH;
    return true;
  }

  private ensureAoTarget(
    gl: WebGL2RenderingContext,
    pixelWidth: number,
    pixelHeight: number,
  ): boolean {
    const aoW = Math.max(1, pixelWidth >> 1);
    const aoH = Math.max(1, pixelHeight >> 1);
    if (this.aoFbo && this.aoTex && this.aoWidth === aoW && this.aoHeight === aoH) {
      return true;
    }
    if (!this.aoTex) {
      this.aoTex = gl.createTexture();
    }
    if (!this.aoFbo) {
      this.aoFbo = gl.createFramebuffer();
    }
    if (!this.aoTex || !this.aoFbo) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.aoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // RGBA8 holds colored sculpture GI radiance pools (RGB) + contact AO penumbra (A)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, aoW, aoH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.aoFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.aoTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.aoWidth = aoW;
    this.aoHeight = aoH;
    return true;
  }

  /**
   * Compiles the five programs for every registered module. If a plugin chunk breaks the build, it
   * falls back to the built-in modules and keeps the error in `getShaderError()`.
   */
  private buildPrograms(gl: WebGL2RenderingContext): boolean {
    const revision = getSdfStyleRevision();
    const registered = listRegisteredSdfStyleModules();
    let next = this.compileProgramSet(gl, registered, revision);
    this.shaderError = null;
    if (!next && registered.some((module) => !isBuiltinSdfStyleModule(module))) {
      this.shaderError = "a registered canvas style module failed to compile; using the built-in modules";
      next = this.compileProgramSet(gl, registered.filter(isBuiltinSdfStyleModule), revision);
    }
    if (!next) return false;
    if (this.programs) {
      gl.deleteProgram(this.programs.territoryField.program);
      gl.deleteProgram(this.programs.backdrop.program);
      gl.deleteProgram(this.programs.aoSplat.program);
      gl.deleteProgram(this.programs.slab.program);
      gl.deleteProgram(this.programs.node.program);
    }
    this.programs = next;
    return true;
  }

  private compileProgramSet(
    gl: WebGL2RenderingContext,
    modules: readonly SdfStyleModule[],
    revision: number,
  ): SdfProgramSet | null {
    let shaders: SdfShaderSet;
    try {
      shaders = buildSdfFragmentShaders(modules);
    } catch {
      return null;
    }
    const territoryFieldProg = this.createProgram(
      gl,
      TERRITORY_FIELD_VERTEX_SHADER,
      shaders.territoryField,
    );
    const backdropProg = this.createProgram(gl, BACKDROP_VERTEX_SHADER, shaders.backdrop);
    const aoSplatProg = this.createProgram(gl, AO_SPLAT_VERTEX_SHADER, shaders.aoSplat);
    const slabProg = this.createProgram(gl, SLAB_VERTEX_SHADER, shaders.slab);
    const nodeProg = this.createProgram(gl, NODE_VERTEX_SHADER, shaders.node);
    if (!territoryFieldProg || !backdropProg || !aoSplatProg || !slabProg || !nodeProg) {
      for (const program of [territoryFieldProg, backdropProg, aoSplatProg, slabProg, nodeProg]) {
        if (program) gl.deleteProgram(program);
      }
      return null;
    }
    return {
      revision,
      territoryField: {
        program: territoryFieldProg,
        camera: cacheCameraUniforms(gl, territoryFieldProg),
        u_fieldZ: gl.getUniformLocation(territoryFieldProg, "u_fieldZ"),
        u_volumetricMix: gl.getUniformLocation(territoryFieldProg, "u_volumetricMix"),
      },
      backdrop: {
        program: backdropProg,
        camera: cacheCameraUniforms(gl, backdropProg),
        u_backdropPalette: gl.getUniformLocation(backdropProg, "u_backdropPalette"),
        u_backdropCode: gl.getUniformLocation(backdropProg, "u_backdropCode"),
        u_prevBackdropCode: gl.getUniformLocation(backdropProg, "u_prevBackdropCode"),
        u_backdropMix: gl.getUniformLocation(backdropProg, "u_backdropMix"),
        u_slabCount: gl.getUniformLocation(backdropProg, "u_slabCount"),
        u_volumetricMix: gl.getUniformLocation(backdropProg, "u_volumetricMix"),
        u_sceneReach: gl.getUniformLocation(backdropProg, "u_sceneReach"),
        u_volStage: gl.getUniformLocation(backdropProg, "u_volStage"),
        u_volAccent: gl.getUniformLocation(backdropProg, "u_volAccent"),
        u_territoryFieldTex: gl.getUniformLocation(backdropProg, "u_territoryFieldTex"),
        u_territoryFieldTexelSize: gl.getUniformLocation(backdropProg, "u_territoryFieldTexelSize"),
      },
      aoSplat: {
        program: aoSplatProg,
        camera: cacheCameraUniforms(gl, aoSplatProg),
      },
      slab: {
        program: slabProg,
        camera: cacheCameraUniforms(gl, slabProg),
        u_slabCode: gl.getUniformLocation(slabProg, "u_slabCode"),
        u_prevSlabCode: gl.getUniformLocation(slabProg, "u_prevSlabCode"),
        u_slabMix: gl.getUniformLocation(slabProg, "u_slabMix"),
        u_slabColors: gl.getUniformLocation(slabProg, "u_slabColors"),
        u_slabWeights: gl.getUniformLocation(slabProg, "u_slabWeights"),
        u_aoTex: gl.getUniformLocation(slabProg, "u_aoTex"),
      },
      node: {
        program: nodeProg,
        camera: cacheCameraUniforms(gl, nodeProg),
        u_accentMix: gl.getUniformLocation(nodeProg, "u_accentMix"),
        u_passAlpha: gl.getUniformLocation(nodeProg, "u_passAlpha"),
        u_hdrOutput: gl.getUniformLocation(nodeProg, "u_hdrOutput"),
        u_volumetricMix: gl.getUniformLocation(nodeProg, "u_volumetricMix"),
        u_sceneReach: gl.getUniformLocation(nodeProg, "u_sceneReach"),
        u_sculptureCode: gl.getUniformLocation(nodeProg, "u_sculptureCode"),
        u_sculptureColors: gl.getUniformLocation(nodeProg, "u_sculptureColors"),
        u_sculptureSurface: gl.getUniformLocation(nodeProg, "u_sculptureSurface"),
      },
      codes: shaders.codes,
    };
  }

  public getShaderError(): string | null {
    return this.shaderError;
  }

  private chunkCode(programs: SdfProgramSet, module: SdfStyleModule): number {
    return programs.codes[module.slot].get(module.chunk.key) ?? 0;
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

  private bindCameraUniforms(
    gl: WebGL2RenderingContext,
    camera: SdfCameraUniformLocations,
    scene: SdfStudioSceneInput,
  ) {
    const { rig } = scene;
    gl.uniform2f(camera.u_viewport, scene.pixelWidth, scene.pixelHeight);
    gl.uniform1f(camera.u_dpr, scene.dpr);
    gl.uniform2f(camera.u_pan, scene.panX, scene.panY);
    gl.uniform1f(camera.u_zoom, scene.zoom);
    gl.uniform3f(camera.u_lookAt, rig.lookAtX, rig.lookAtY, rig.lookAtZ);
    gl.uniform3f(
      camera.u_rightAxis,
      rig.rightAxis[0],
      rig.rightAxis[1],
      rig.rightAxis[2],
    );
    gl.uniform3f(
      camera.u_screenDownAxis,
      rig.screenDownAxis[0],
      rig.screenDownAxis[1],
      rig.screenDownAxis[2],
    );
    gl.uniform3f(
      camera.u_depthAxis,
      rig.depthAxis[0],
      rig.depthAxis[1],
      rig.depthAxis[2],
    );
    gl.uniform1f(
      camera.u_perspK,
      (1.0 - rig.orthoBlend) / Math.max(200.0, rig.focalDistance),
    );
    gl.uniform1f(camera.u_time, scene.animTick);
  }

  private styleMix(scene: SdfStudioSceneInput): number {
    const mix = scene.styles.mix;
    return mix !== undefined ? Math.max(0, Math.min(1, mix)) : 1.0;
  }

  private bindBackdropStyleUniforms(
    gl: WebGL2RenderingContext,
    programs: SdfProgramSet,
    scene: SdfStudioSceneInput,
  ) {
    const { styles } = scene;
    const cur = resolveSdfStyleModule("backdrop3d", styles.backdrop3d);
    const prev = resolveSdfStyleModule("backdrop3d", styles.prevBackdrop3d ?? styles.backdrop3d);
    const resolveColors = (
      palette: readonly RgbTriple[] | undefined,
      fallback: typeof cur,
    ): readonly RgbTriple[] => palette ?? (fallback.palette ?? []).map((entry) => entry.color);
    const curColors = resolveColors(styles.backdropPalette, cur);
    const prevColors = resolveColors(styles.prevBackdropPalette, prev);

    // Clear unused slots so a shorter palette (e.g. 3-entry dotgrid) never inherits stale entries
    this.backdropPaletteUniformData.fill(0);
    curColors.slice(0, SDF_PALETTE_SIZE).forEach((rgb, i) => {
      this.backdropPaletteUniformData.set(rgb, i * 3);
    });
    prevColors.slice(0, SDF_PALETTE_SIZE).forEach((rgb, i) => {
      this.backdropPaletteUniformData.set(rgb, SDF_PALETTE_SIZE * 3 + i * 3);
    });

    const mixT = this.styleMix(scene);
    const curAcc = deriveVolumetricBackdropAccent(curColors);
    const prevAcc = deriveVolumetricBackdropAccent(prevColors);
    const volAcc: RgbTriple =
      mixT >= 0.999 || prev === cur
        ? curAcc
        : [
            prevAcc[0] + (curAcc[0] - prevAcc[0]) * mixT,
            prevAcc[1] + (curAcc[1] - prevAcc[1]) * mixT,
            prevAcc[2] + (curAcc[2] - prevAcc[2]) * mixT,
          ];

    const backdrop = programs.backdrop;
    gl.uniform3fv(backdrop.u_backdropPalette, this.backdropPaletteUniformData);
    gl.uniform1i(backdrop.u_backdropCode, this.chunkCode(programs, cur));
    gl.uniform1i(backdrop.u_prevBackdropCode, this.chunkCode(programs, prev));
    gl.uniform1f(backdrop.u_backdropMix, mixT);
    gl.uniform3f(backdrop.u_volAccent, volAcc[0], volAcc[1], volAcc[2]);
  }

  private bindSlabStyleUniforms(
    gl: WebGL2RenderingContext,
    programs: SdfProgramSet,
    scene: SdfStudioSceneInput,
  ) {
    const { styles } = scene;
    const cur = resolveSdfStyleModule("territory3d", styles.territory3d);
    const prev = resolveSdfStyleModule("territory3d", styles.prevTerritory3d ?? styles.territory3d);
    const curStyle = styles.slab ?? cur.style;
    const prevStyle = styles.prevSlab ?? prev.style;
    const writeStyle = (style: SdfSlabStyle, offset: number) => {
      const { top, topPrinciple, side, rim, rimPrinciple } = style;
      [top, topPrinciple, side, rim, rimPrinciple].forEach((rgb, i) => {
        this.slabColorUniformData.set(rgb, offset + i * 3);
      });
    };
    writeStyle(curStyle, 0);
    writeStyle(prevStyle, 15);
    const slab = programs.slab;
    gl.uniform1i(slab.u_slabCode, this.chunkCode(programs, cur));
    gl.uniform1i(slab.u_prevSlabCode, this.chunkCode(programs, prev));
    gl.uniform1f(slab.u_slabMix, prev === cur ? 1.0 : this.styleMix(scene));
    gl.uniform3fv(slab.u_slabColors, this.slabColorUniformData);
    const slabFade = Math.max(0, Math.min(1, 1.0 - (scene.volumetricMix ?? 0)));
    gl.uniform4f(
      slab.u_slabWeights,
      curStyle.patternWeight,
      curStyle.deckOpacity * slabFade,
      prevStyle.patternWeight,
      prevStyle.deckOpacity * slabFade,
    );
  }

  private bindSculptureStyleUniforms(
    gl: WebGL2RenderingContext,
    programs: SdfProgramSet,
    module: SdfStyleModuleOf<"sculpture3d">,
    material: SdfSculptureMaterial,
    accentMix: number,
    passAlpha = 1.0,
  ) {
    const { bodyIdle, bodyEmphasis, sky, ground, roughness, metallic, subsurface } = material;
    this.sculptureColorUniformData.set(bodyIdle, 0);
    this.sculptureColorUniformData.set(bodyEmphasis, 3);
    this.sculptureColorUniformData.set(sky, 6);
    this.sculptureColorUniformData.set(ground, 9);
    const node = programs.node;
    gl.uniform1f(node.u_accentMix, accentMix);
    gl.uniform1f(node.u_passAlpha, passAlpha);
    gl.uniform1i(node.u_sculptureCode, this.chunkCode(programs, module));
    gl.uniform3fv(node.u_sculptureColors, this.sculptureColorUniformData);
    gl.uniform3f(node.u_sculptureSurface, roughness, metallic, subsurface);
  }

  /** Creates the WebGL2 context and compiles the SDF programs ahead of the first 3D frame. */
  public prewarm(): boolean {
    return this.ensureContext(1, 1) !== null;
  }

  private renderTerritoryFieldPass(
    gl: WebGL2RenderingContext,
    programs: SdfProgramSet,
    scene: SdfStudioSceneInput,
    fieldZ: number,
    volumetricMix: number,
  ): void {
    if (!this.ensureTerritoryFieldTarget(gl, scene.pixelWidth, scene.pixelHeight)) return;
    if (!this.territoryFieldFbo || !this.slabVao) return;

    const slabCount = this.uploadSlabInstances(gl, scene.slabs);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.territoryFieldFbo);
    gl.viewport(0, 0, this.territoryFieldWidth, this.territoryFieldHeight);
    gl.clearColor(1.0, 1.0, 1.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (slabCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MIN);
      gl.blendFunc(gl.ONE, gl.ONE);

      gl.useProgram(programs.territoryField.program);
      this.bindCameraUniforms(gl, programs.territoryField.camera, scene);
      gl.uniform1f(programs.territoryField.u_fieldZ, fieldZ);
      gl.uniform1f(programs.territoryField.u_volumetricMix, volumetricMix);
      gl.bindVertexArray(this.slabVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, slabCount);
      gl.bindVertexArray(null);

      gl.blendEquation(gl.FUNC_ADD);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFramebuffer);
  }

  private renderAoSplatPass(
    gl: WebGL2RenderingContext,
    programs: SdfProgramSet,
    scene: SdfStudioSceneInput,
  ): void {
    if (!this.ensureAoTarget(gl, scene.pixelWidth, scene.pixelHeight)) return;
    if (!this.aoFbo || !this.nodeVao) return;

    const nodeCount = this.uploadNodeInstances(gl, scene.nodes);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.aoFbo);
    gl.viewport(0, 0, this.aoWidth, this.aoHeight);
    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (nodeCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);

      gl.useProgram(programs.aoSplat.program);
      this.bindCameraUniforms(gl, programs.aoSplat.camera, scene);
      gl.bindVertexArray(this.nodeVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);
      gl.bindVertexArray(null);

      gl.blendEquation(gl.FUNC_ADD);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFramebuffer);
  }

  public renderBackdropPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    const gl = this.ensureContext(scene.pixelWidth, scene.pixelHeight);
    const programs = this.programs;
    const directMode = this.isDirectScreenMode();
    if (!gl || (!directMode && !this.canvas) || !programs || !this.backdropVao) return false;

    const volumetricMix = Math.max(0, Math.min(1, scene.volumetricMix ?? 0));
    const stage = scene.volumetricStage ?? [
      scene.rig.lookAtX,
      scene.rig.lookAtY,
      -260,
      Math.max(520, (scene.sceneReach ?? 900) * 0.65),
    ];
    const smoothVol = volumetricMix * volumetricMix * (3 - 2 * volumetricMix);
    const fieldZ = -22.0 + (stage[2] - -22.0) * smoothVol;
    const effectiveSlabCount = scene.slabs.length;
    if (effectiveSlabCount > 0) {
      this.renderTerritoryFieldPass(gl, programs, scene, fieldZ, volumetricMix);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFramebuffer);
    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    gl.useProgram(programs.backdrop.program);
    this.bindCameraUniforms(gl, programs.backdrop.camera, scene);
    this.bindBackdropStyleUniforms(gl, programs, scene);
    gl.uniform1i(programs.backdrop.u_slabCount, effectiveSlabCount);
    gl.uniform1f(programs.backdrop.u_volumetricMix, volumetricMix);
    gl.uniform1f(programs.backdrop.u_sceneReach, Math.max(0, scene.sceneReach ?? 0));
    gl.uniform4f(programs.backdrop.u_volStage, stage[0], stage[1], stage[2], stage[3]);
    if (this.territoryFieldTex && effectiveSlabCount > 0) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.territoryFieldTex);
      gl.uniform1i(programs.backdrop.u_territoryFieldTex, 0);
      gl.uniform2f(
        programs.backdrop.u_territoryFieldTexelSize,
        1.0 / Math.max(1, this.territoryFieldWidth),
        1.0 / Math.max(1, this.territoryFieldHeight),
      );
    }

    gl.bindVertexArray(this.backdropVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);

    if (!directMode && this.canvas) {
      targetCtx.save();
      targetCtx.setTransform(1, 0, 0, 1, 0, 0);
      targetCtx.drawImage(this.canvas, 0, 0);
      targetCtx.restore();
    }
    return true;
  }

  public renderSlabsPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (scene.slabs.length === 0 || (scene.volumetricMix ?? 0) >= 0.999) return true;
    const gl = this.ensureContext(scene.pixelWidth, scene.pixelHeight);
    const programs = this.programs;
    const directMode = this.isDirectScreenMode();
    if (
      !gl ||
      (!directMode && !this.canvas) ||
      !programs ||
      !this.slabVao ||
      !this.slabInstanceBuffer
    ) {
      return false;
    }

    this.renderAoSplatPass(gl, programs, scene);
    const slabCount = this.uploadSlabInstances(gl, scene.slabs);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFramebuffer);
    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    if (!directMode) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(programs.slab.program);
    this.bindCameraUniforms(gl, programs.slab.camera, scene);
    this.bindSlabStyleUniforms(gl, programs, scene);
    if (this.aoTex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.aoTex);
      gl.uniform1i(programs.slab.u_aoTex, 0);
    }

    gl.bindVertexArray(this.slabVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, slabCount);
    gl.bindVertexArray(null);

    if (!directMode && this.canvas) {
      targetCtx.save();
      targetCtx.setTransform(1, 0, 0, 1, 0, 0);
      targetCtx.drawImage(this.canvas, 0, 0);
      targetCtx.restore();
    }
    return true;
  }

  public renderNodesPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (scene.nodes.length === 0) return true;
    const gl = this.ensureContext(scene.pixelWidth, scene.pixelHeight);
    const programs = this.programs;
    const directMode = this.isDirectScreenMode();
    if (
      !gl ||
      (!directMode && !this.canvas) ||
      !programs ||
      !this.nodeVao ||
      !this.nodeInstanceBuffer
    ) {
      return false;
    }

    const nodeCount = this.uploadNodeInstances(gl, scene.nodes);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFramebuffer);
    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(programs.node.program);
    gl.bindVertexArray(this.nodeVao);

    const rawMix = this.styleMix(scene);
    const curSculpture = resolveSdfStyleModule("sculpture3d", scene.styles.sculpture3d);
    const prevSculpture = resolveSdfStyleModule(
      "sculpture3d",
      scene.styles.prevSculpture3d ?? scene.styles.sculpture3d,
    );
    const curMaterial = scene.styles.material ?? curSculpture.material;
    const accentMix = scene.styles.accentMix ?? 0.38;
    const volumetricMix = Math.max(0, Math.min(1, scene.volumetricMix ?? 0));
    const sceneReach = Math.max(0, scene.sceneReach ?? 0);
    gl.uniform1f(programs.node.u_hdrOutput, this.hdrOutputActive ? 1.0 : 0.0);
    gl.uniform1f(programs.node.u_volumetricMix, volumetricMix);
    gl.uniform1f(programs.node.u_sceneReach, sceneReach);

    if (rawMix < 0.999 && prevSculpture !== curSculpture) {
      const smoothMix = rawMix * rawMix * (3 - 2 * rawMix);
      if (smoothMix < 0.995) {
        if (!directMode) {
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        this.bindCameraUniforms(gl, programs.node.camera, scene);
        this.bindSculptureStyleUniforms(
          gl,
          programs,
          prevSculpture,
          scene.styles.prevMaterial ?? prevSculpture.material,
          accentMix,
          directMode ? 1.0 - smoothMix : 1.0,
        );
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);

        if (!directMode && this.canvas) {
          targetCtx.save();
          targetCtx.setTransform(1, 0, 0, 1, 0, 0);
          targetCtx.globalAlpha = 1.0 - smoothMix;
          targetCtx.drawImage(this.canvas, 0, 0);
          targetCtx.restore();
        }
      }

      if (smoothMix > 0.005) {
        if (!directMode) {
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        this.bindCameraUniforms(gl, programs.node.camera, scene);
        this.bindSculptureStyleUniforms(
          gl,
          programs,
          curSculpture,
          curMaterial,
          accentMix,
          directMode ? smoothMix : 1.0,
        );
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);

        if (!directMode && this.canvas) {
          targetCtx.save();
          targetCtx.setTransform(1, 0, 0, 1, 0, 0);
          targetCtx.globalAlpha = smoothMix;
          targetCtx.drawImage(this.canvas, 0, 0);
          targetCtx.restore();
        }
      }
      gl.bindVertexArray(null);
      return true;
    }

    if (!directMode) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    this.bindCameraUniforms(gl, programs.node.camera, scene);
    this.bindSculptureStyleUniforms(gl, programs, curSculpture, curMaterial, accentMix, 1.0);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);
    gl.bindVertexArray(null);

    if (!directMode && this.canvas) {
      targetCtx.save();
      targetCtx.setTransform(1, 0, 0, 1, 0, 0);
      targetCtx.drawImage(this.canvas, 0, 0);
      targetCtx.restore();
    }
    return true;
  }
}

export const sharedSdfStudioRenderer = new KeystaveSdfStudioRenderer();

