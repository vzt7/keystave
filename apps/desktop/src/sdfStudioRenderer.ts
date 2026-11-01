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
}

// ============================================================================
// PASS 0: UNIFIED 3D WORLD-SPACE STAGE FLOOR & ARCHIPELAGO ENVIRONMENT SHADER
// - Projects every screen pixel onto the exact 3D World Stage Plane (Z = -22.0)
//   using KeystaveCameraRig3D inverse ray math (0.00px drift against slabs/nodes).
// - Zero circular halo/ring clutter; uses linear/directional world micro-animations
//   and cross-dissolves between two `backdrop3d` modules (u_prevBackdropCode -> u_backdropCode).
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

  vec3 col = evalBackdrop(u_backdropCode, 0, wPos, dArchipelago, dSmoothArch, horizonMix);
  if (u_backdropMix < 0.999 && u_prevBackdropCode != u_backdropCode) {
    vec3 prevCol = evalBackdrop(u_prevBackdropCode, 10, wPos, dArchipelago, dSmoothArch, horizonMix);
    float localMix = smoothstep(0.0, 1.0, clamp(u_backdropMix, 0.0, 1.0));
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

const SLAB_FRAGMENT_TEMPLATE = `#version 300 es
precision highp float;

in vec2 v_canvasWorld;
in vec4 v_bounds;
in vec2 v_meta;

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
// PASS 2: 3D NODE SCULPTURES (one `sculpture3d` module per draw + PBR + MORPH)
// Built-in modules (`sdf/sculptureModules.ts`): `orrery`, `cloud`, `mainframe`, `obelisk`.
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

const NODE_FRAGMENT_TEMPLATE = `#version 300 es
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
uniform int u_sculptureCode;          // chunk index of the sculpture3d module being drawn
uniform vec3 u_sculptureColors[4];    // material bodyIdle, bodyEmphasis, sky, ground
uniform vec3 u_sculptureSurface;      // material roughness, metallic, subsurface
uniform float u_accentMix;            // material.accentMix: status color share of the body albedo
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

/*KS_SCULPTURE_CHUNKS*/

vec2 mapSculptureForCode(vec3 p, int code, int arch, float time, float phase) {
  float bob = sin(time * 2.2 + phase) * 1.4;
  /*KS_SCULPTURE_DISPATCH*/
}

// Evaluates the active module's exact sculpture SDF (modules cross-dissolve in two passes, never by warping distances)
vec2 mapSculpture(vec3 p, int arch, float time, float phase) {
  return mapSculptureForCode(p, u_sculptureCode, arch, time, phase);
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

  float em = clamp(emphasisMix, 0.0, 1.0);
  vec3 bodyAlbedo = mix(u_sculptureColors[0], u_sculptureColors[1], em);
  vec3 skyColor = u_sculptureColors[2];
  vec3 groundColor = u_sculptureColors[3];
  float roughness = u_sculptureSurface.x;
  float metallic = u_sculptureSurface.y;
  float sssStrength = u_sculptureSurface.z;

  // Harmonize sculpture body albedo with the node's live status/theme accent color so 3D node body,
  // glowing core, caption badge dot, and connected causal edges always share one visual identity
  bodyAlbedo = mix(bodyAlbedo, statusCol * (0.54 + 0.16 * emphasisMix), u_accentMix);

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
  backdrop: string;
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

/** The three fragment shaders for `modules` (normally every registered module). */
export function buildSdfFragmentShaders(modules: readonly SdfStyleModule[]): SdfShaderSet {
  const backdrop = assembleSlotChunks(modules, "backdrop3d");
  const territory = assembleSlotChunks(modules, "territory3d");
  const sculpture = assembleSlotChunks(modules, "sculpture3d");
  const territoryArgs =
    "style, pTop, center, dTop, topMask, sideMask, slabMask, shadowAlpha, isPrinciple, focusAlpha, nodeAO, seam, fiducialCross, cellBreathe, outerChamfer, perimFlow";
  return {
    backdrop: BACKDROP_FRAGMENT_TEMPLATE.replace("/*KS_BACKDROP_CHUNKS*/", backdrop.glsl).replace(
      "/*KS_BACKDROP_DISPATCH*/",
      dispatchByCode(
        backdrop.codeByKey.size,
        (fn) => `${fn}(wPos, dSmoothArch, horizonMix, gridFade, islandClearMask, col, horizonCol);`,
        SLOT_FUNCTION_PREFIX.backdrop3d,
        "  ",
      ),
    ),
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

interface SdfProgramSet {
  revision: number;
  backdrop: WebGLProgram;
  slab: WebGLProgram;
  node: WebGLProgram;
  codes: SdfShaderSet["codes"];
}

// ============================================================================
// WEBGL2 STUDIO RENDERER CLASS
// ============================================================================

export class KeystaveSdfStudioRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private programs: SdfProgramSet | null = null;
  /** Why the last program build left out registered (plugin) modules, if it did. */
  private shaderError: string | null = null;
  private slabColorUniformData = new Float32Array(10 * 3);
  private backdropPaletteUniformData = new Float32Array(SDF_PALETTE_SIZE * 2 * 3);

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
        if (!this.buildPrograms(gl)) {
          return null;
        }

        this.canvas = c;
        this.gl = gl;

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

  /**
   * Compiles the three programs for every registered module. If a plugin chunk breaks the build, it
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
      gl.deleteProgram(this.programs.backdrop);
      gl.deleteProgram(this.programs.slab);
      gl.deleteProgram(this.programs.node);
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
    const backdrop = this.createProgram(gl, BACKDROP_VERTEX_SHADER, shaders.backdrop);
    const slab = this.createProgram(gl, SLAB_VERTEX_SHADER, shaders.slab);
    const node = this.createProgram(gl, NODE_VERTEX_SHADER, shaders.node);
    if (!backdrop || !slab || !node) {
      for (const program of [backdrop, slab, node]) {
        if (program) gl.deleteProgram(program);
      }
      return null;
    }
    return { revision, backdrop, slab, node, codes: shaders.codes };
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
    gl.uniform1f(gl.getUniformLocation(prog, "u_time"), scene.animTick);
  }

  private styleMix(scene: SdfStudioSceneInput): number {
    const mix = scene.styles.mix;
    return mix !== undefined ? Math.max(0, Math.min(1, mix)) : 1.0;
  }

  private bindBackdropStyleUniforms(gl: WebGL2RenderingContext, programs: SdfProgramSet, scene: SdfStudioSceneInput) {
    const { styles } = scene;
    const cur = resolveSdfStyleModule("backdrop3d", styles.backdrop3d);
    const prev = resolveSdfStyleModule("backdrop3d", styles.prevBackdrop3d ?? styles.backdrop3d);
    const writePalette = (palette: readonly RgbTriple[] | undefined, fallback: typeof cur, offset: number) => {
      const colors = palette ?? (fallback.palette ?? []).map((entry) => entry.color);
      colors.slice(0, SDF_PALETTE_SIZE).forEach((rgb, i) => {
        this.backdropPaletteUniformData.set(rgb, offset + i * 3);
      });
    };
    writePalette(styles.backdropPalette, cur, 0);
    writePalette(styles.prevBackdropPalette, prev, SDF_PALETTE_SIZE * 3);
    const prog = programs.backdrop;
    gl.uniform3fv(gl.getUniformLocation(prog, "u_backdropPalette"), this.backdropPaletteUniformData);
    gl.uniform1i(gl.getUniformLocation(prog, "u_backdropCode"), this.chunkCode(programs, cur));
    gl.uniform1i(gl.getUniformLocation(prog, "u_prevBackdropCode"), this.chunkCode(programs, prev));
    gl.uniform1f(gl.getUniformLocation(prog, "u_backdropMix"), this.styleMix(scene));
  }

  private bindSlabStyleUniforms(gl: WebGL2RenderingContext, programs: SdfProgramSet, scene: SdfStudioSceneInput) {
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
    const prog = programs.slab;
    gl.uniform1i(gl.getUniformLocation(prog, "u_slabCode"), this.chunkCode(programs, cur));
    gl.uniform1i(gl.getUniformLocation(prog, "u_prevSlabCode"), this.chunkCode(programs, prev));
    gl.uniform1f(gl.getUniformLocation(prog, "u_slabMix"), prev === cur ? 1.0 : this.styleMix(scene));
    gl.uniform3fv(gl.getUniformLocation(prog, "u_slabColors"), this.slabColorUniformData);
    gl.uniform4f(
      gl.getUniformLocation(prog, "u_slabWeights"),
      curStyle.patternWeight,
      curStyle.deckOpacity,
      prevStyle.patternWeight,
      prevStyle.deckOpacity,
    );
  }

  private bindSculptureStyleUniforms(
    gl: WebGL2RenderingContext,
    programs: SdfProgramSet,
    module: SdfStyleModuleOf<"sculpture3d">,
    material: SdfSculptureMaterial,
    accentMix: number,
  ) {
    const { bodyIdle, bodyEmphasis, sky, ground, roughness, metallic, subsurface } = material;
    const prog = programs.node;
    gl.uniform1f(gl.getUniformLocation(prog, "u_accentMix"), accentMix);
    gl.uniform1i(gl.getUniformLocation(prog, "u_sculptureCode"), this.chunkCode(programs, module));
    gl.uniform3fv(gl.getUniformLocation(prog, "u_sculptureColors"), [...bodyIdle, ...bodyEmphasis, ...sky, ...ground]);
    gl.uniform3f(gl.getUniformLocation(prog, "u_sculptureSurface"), roughness, metallic, subsurface);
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
    const programs = this.programs;
    if (!gl || !this.canvas || !programs || !this.backdropVao) return false;

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    gl.useProgram(programs.backdrop);
    this.bindCameraUniforms(gl, programs.backdrop, scene);
    this.bindBackdropStyleUniforms(gl, programs, scene);
    this.bindSceneEntitiesUniforms(gl, programs.backdrop, scene);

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
    const programs = this.programs;
    if (!gl || !this.canvas || !programs || !this.slabVao || !this.slabInstanceBuffer) {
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

    gl.useProgram(programs.slab);
    this.bindCameraUniforms(gl, programs.slab, scene);
    this.bindSlabStyleUniforms(gl, programs, scene);
    this.bindSceneEntitiesUniforms(gl, programs.slab, scene);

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
    const programs = this.programs;
    if (!gl || !this.canvas || !programs || !this.nodeVao || !this.nodeInstanceBuffer) {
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

    gl.useProgram(programs.node);
    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeInstanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nodeInstanceData.subarray(0, nodeCount * 11));

    const rawMix = this.styleMix(scene);
    const curSculpture = resolveSdfStyleModule("sculpture3d", scene.styles.sculpture3d);
    const prevSculpture = resolveSdfStyleModule(
      "sculpture3d",
      scene.styles.prevSculpture3d ?? scene.styles.sculpture3d,
    );
    const curMaterial = scene.styles.material ?? curSculpture.material;
    const accentMix = scene.styles.accentMix ?? 0.38;

    if (rawMix < 0.999 && prevSculpture !== curSculpture) {
      const smoothMix = rawMix * rawMix * (3 - 2 * rawMix);
      if (smoothMix < 0.995) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.bindCameraUniforms(gl, programs.node, scene);
        this.bindSculptureStyleUniforms(
          gl,
          programs,
          prevSculpture,
          scene.styles.prevMaterial ?? prevSculpture.material,
          accentMix,
        );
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
        this.bindCameraUniforms(gl, programs.node, scene);
        this.bindSculptureStyleUniforms(gl, programs, curSculpture, curMaterial, accentMix);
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
    this.bindCameraUniforms(gl, programs.node, scene);
    this.bindSculptureStyleUniforms(gl, programs, curSculpture, curMaterial, accentMix);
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

