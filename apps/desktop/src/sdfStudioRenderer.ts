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
  float pad = 64.0;
  vec3 c0 = vec3(a_bounds.x - pad, a_bounds.y - pad, -28.0);
  vec3 c1 = vec3(a_bounds.z + pad, a_bounds.y - pad, -28.0);
  vec3 c2 = vec3(a_bounds.z + pad, a_bounds.w + pad, -28.0);
  vec3 c3 = vec3(a_bounds.x - pad, a_bounds.w + pad, -28.0);
  vec3 c4 = vec3(a_bounds.x - pad, a_bounds.y - pad, 4.0);
  vec3 c5 = vec3(a_bounds.z + pad, a_bounds.y - pad, 4.0);
  vec3 c6 = vec3(a_bounds.z + pad, a_bounds.w + pad, 4.0);
  vec3 c7 = vec3(a_bounds.x - pad, a_bounds.w + pad, 4.0);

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
uniform int u_themeCode; // 0: maquette, 1: glass, 2: tabletop, 3: terrain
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

void main() {
  // Exact inverse ray matching KeystoneCameraRig3D.projectPoint(wx, wy, wz)
  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);
  vec3 rd = normalize(raySlope);

  vec2 center = 0.5 * (v_bounds.xy + v_bounds.zw);
  vec2 halfSize = max(vec2(110.0, 80.0), 0.5 * (v_bounds.zw - v_bounds.xy));
  float cornerR = 18.0;
  float isPrinciple = v_meta.x;
  float focusAlpha = v_meta.y;

  // 100% Analytical Ray-Slab Intersection (Zero sphere-tracing step exhaustion or tilt-angle Moiré flicker!)
  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;
  vec3 pTop = pPlane + raySlope * ((0.0 - pPlane.z) / slopeZ);
  vec3 pBot = pPlane + raySlope * ((-18.0 - pPlane.z) / slopeZ);

  float dTop = sdRoundBox2D(pTop.xy - center, halfSize, cornerR);
  float dBot = sdRoundBox2D(pBot.xy - center, halfSize, cornerR);

  vec3 pos = pTop;
  vec3 N = vec3(0.0, 0.0, 1.0);
  float minD = min(dTop, dBot);
  bool hit = false;

  if (dTop <= 0.0) {
    hit = true;
    pos = pTop;
    minD = dTop;
    float bevelMaskTop = smoothstep(-3.2, 0.0, dTop);
    if (bevelMaskTop > 0.001) {
      vec2 g2 = gradRoundBox2D(pTop.xy - center, halfSize, cornerR);
      N = normalize(vec3(g2 * bevelMaskTop * 0.82, 1.0));
    }
  } else if (dBot <= 0.0) {
    // Ray crosses the extruded side skirt between Z = 0 and Z = -18
    hit = true;
    float frac = clamp(dTop / max(0.001, dTop - dBot), 0.0, 1.0);
    float zHit = mix(0.0, -18.0, frac);
    pos = pPlane + raySlope * ((zHit - pPlane.z) / slopeZ);
    minD = dBot;
    vec2 g2 = gradRoundBox2D(pos.xy - center, halfSize, cornerR);
    float topBev = smoothstep(-3.2, 0.0, zHit) * 0.55;
    float botBev = smoothstep(-14.8, -18.0, zHit) * 0.35;
    N = normalize(vec3(g2, topBev - botBev));
  }

  // Soft studio drop shadow on the floor plane (Z = -24.0)
  if (!hit) {
    vec3 pFloor = pPlane + raySlope * ((-24.0 - pPlane.z) / slopeZ);
    float dShadow = sdRoundBox2D(pFloor.xy - (center + vec2(7.0, 9.0)), halfSize, cornerR);
    if (dShadow < 32.0) {
      float shadowAlpha = smoothstep(32.0, -8.0, dShadow) * (0.36 + focusAlpha * 0.28);
      fragColor = vec4(0.0, 0.0, 0.0, shadowAlpha);
      return;
    }
    discard;
  }

  vec3 V = -rd;

  vec3 Lkey = normalize(vec3(-0.48, -0.56, 0.67));
  vec3 Lfill = normalize(vec3(0.62, 0.35, 0.70));
  float ndl = max(dot(N, Lkey), 0.0);
  float fill = max(dot(N, Lfill), 0.0);
  float rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.6);

  vec3 baseCol = vec3(0.065, 0.095, 0.185);
  float specStrength = 0.28;
  float shininess = 42.0;

  if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Warm Alabaster Terrace & Celadon Jade Sanctuary Lawn) ──
    float dInset = sdRoundBox2D(pos.xy - center, halfSize - vec2(14.0), max(4.0, cornerR - 8.0));
    if (N.z > 0.65 && dInset < 0.0) {
      vec2 relLawn = (pos.xy - center) / max(halfSize, vec2(1.0));
      float lawnGrad = 1.0 - 0.14 * dot(relLawn, relLawn);
      baseCol = (isPrinciple > 0.5 ? vec3(0.13, 0.28, 0.29) : vec3(0.10, 0.24, 0.25)) * lawnGrad;
      float sunDialRing = smoothstep(1.8, 0.0, abs(length(pos.xy - center) - min(halfSize.x, halfSize.y) * 0.58));
      float goldBorder = smoothstep(1.8, 0.0, abs(dInset + 4.5));
      baseCol = mix(baseCol, vec3(0.92, 0.78, 0.46), max(goldBorder * 0.52, sunDialRing * 0.22));
      specStrength = 0.16;
      shininess = 28.0;
    } else {
      // Warm alabaster-limestone floating island rim
      baseCol = mix(vec3(0.22, 0.29, 0.38), vec3(0.76, 0.70, 0.58), clamp((pos.z + 18.0) / 18.0, 0.0, 1.0) * 0.65);
      specStrength = 0.36;
      shininess = 48.0;
    }
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Obsidian City Block Plaza + Neon Street Lanes) ──
    float dInset = sdRoundBox2D(pos.xy - center, halfSize - vec2(12.0), max(4.0, cornerR - 8.0));
    baseCol = isPrinciple > 0.5 ? vec3(0.075, 0.045, 0.135) : vec3(0.045, 0.048, 0.098);
    if (N.z > 0.65) {
      vec2 localXY = pos.xy - center;
      float laneX = smoothstep(1.1, 0.0, abs( fract(localXY.x / 68.0 + 0.5) - 0.5 ) * 68.0);
      float laneY = smoothstep(1.1, 0.0, abs( fract(localXY.y / 68.0 + 0.5) - 0.5 ) * 68.0);
      float circuitMask = max(laneX, laneY) * smoothstep(2.0, -8.0, dInset);
      vec3 neonLaneCol = isPrinciple > 0.5 ? vec3(1.0, 0.18, 0.56) : vec3(0.0, 0.92, 1.0);
      baseCol = mix(baseCol, neonLaneCol, circuitMask * 0.24);
      float curbNeon = smoothstep(2.0, 0.0, abs(dInset + 2.0));
      baseCol = mix(baseCol, vec3(0.0, 0.94, 1.0), curbNeon * 0.62);
      float innerMagenta = smoothstep(1.8, 0.0, abs(dInset + 9.0));
      baseCol = mix(baseCol, vec3(1.0, 0.18, 0.54), innerMagenta * 0.38);
    }
    specStrength = 0.58;
    shininess = 72.0;
  } else if (u_themeCode == 3) {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Warm Terracotta Courtyard & Turquoise Reflecting Pool) ──
    float dPool = sdRoundBox2D(pos.xy - center, halfSize - vec2(22.0), max(4.0, cornerR - 10.0));
    if (N.z > 0.65 && dPool < 0.0) {
      // Recessed turquoise-jade oasis pool with gentle concentric water ripples
      vec2 relPool = (pos.xy - center) / max(halfSize, vec2(1.0));
      float poolDepth = smoothstep(0.0, -28.0, dPool);
      baseCol = mix(vec3(0.11, 0.34, 0.38), vec3(0.06, 0.22, 0.28), poolDepth);
      float rippleWave = sin(length(pos.xy - center) * 0.14 - u_time * 1.6) * 0.5 + 0.5;
      float rippleRing = smoothstep(0.92, 1.0, rippleWave) * (1.0 - 0.4 * dot(relPool, relPool));
      baseCol = mix(baseCol, vec3(0.24, 0.86, 0.78), rippleRing * 0.22);
      float stepLip = smoothstep(2.2, 0.0, abs(dPool + 2.5));
      baseCol = mix(baseCol, vec3(0.92, 0.68, 0.52), stepLip * 0.55);
      specStrength = 0.48;
      shininess = 64.0;
    } else {
      // Monument Valley warm terracotta sandstone courtyard wall
      baseCol = isPrinciple > 0.5 ? vec3(0.34, 0.21, 0.24) : vec3(0.28, 0.18, 0.22);
      if (N.z > 0.65) {
        float archTile = smoothstep(1.4, 0.0, abs(sdRoundBox2D(pos.xy - center, halfSize - vec2(10.0), cornerR - 5.0)));
        baseCol = mix(baseCol, vec3(0.94, 0.66, 0.48), archTile * 0.42);
      }
      specStrength = 0.22;
      shininess = 32.0;
    }
  } else {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Astral Observatory Deck & Golden Orrery Rings) ──
    baseCol = isPrinciple > 0.5 ? vec3(0.095, 0.082, 0.195) : vec3(0.058, 0.086, 0.175);
    if (N.z > 0.65) {
      vec2 localP = pos.xy - center;
      float r = length(localP);
      float maxR = min(halfSize.x, halfSize.y);
      float orbit1 = smoothstep(1.6, 0.0, abs(r - maxR * 0.42));
      float orbit2 = smoothstep(1.6, 0.0, abs(r - maxR * 0.76));
      float orbit3 = smoothstep(1.8, 0.0, abs(sdRoundBox2D(localP, halfSize - vec2(11.0), cornerR - 6.0)));
      baseCol = mix(baseCol, vec3(0.24, 0.74, 0.98), (orbit1 + orbit3) * 0.34);
      baseCol = mix(baseCol, vec3(0.98, 0.76, 0.28), orbit2 * 0.32);
    }
    specStrength = 0.42;
    shininess = 54.0;
  }

  // Analytic soft contact shadows + colored subsurface bounce from all nodes standing on this slab
  float contactOcclusion = 0.0;
  vec3 bounceGlow = vec3(0.0);
  if (N.z > 0.3) {
    for (int i = 0; i < 96; i++) {
      if (i >= u_nodeCount) break;
      vec3 np = u_nodePosType[i].xyz;
      vec2 shadowCenter = np.xy + vec2(3.5, 4.5);
      float dist2D = length(pos.xy - shadowCenter);
      float rawDist = length(pos.xy - np.xy);
      float umbra = exp(-dist2D * dist2D / (2.0 * 14.0 * 14.0)) * 0.52;
      float penumbra = exp(-dist2D * dist2D / (2.0 * 29.0 * 29.0)) * 0.26;
      contactOcclusion = max(contactOcclusion, umbra + penumbra);

      vec3 nCol = u_nodeColorFocus[i].rgb;
      float focusBoost = u_nodeColorFocus[i].w;
      float poolStrength = (u_themeCode == 2 ? 0.48 : 0.28) * (1.0 + focusBoost * 0.65);
      float pool = exp(-rawDist * rawDist / (2.0 * 28.0 * 28.0)) * poolStrength;
      if (focusBoost > 0.2) {
        float ring = smoothstep(2.2, 0.0, abs(rawDist - 30.0)) * focusBoost * 0.68;
        pool += ring;
      }
      bounceGlow += nCol * pool;
    }
  }

  vec3 H = normalize(Lkey + V);
  float spec = pow(max(dot(N, H), 0.0), shininess) * specStrength;

  float bevelMask = smoothstep(0.15, 0.85, N.z) * smoothstep(0.98, 0.65, N.z);
  vec3 bevelHighlight = (u_themeCode == 0)
    ? vec3(0.38, 0.78, 1.0) * bevelMask * 0.48
    : (u_themeCode == 1)
      ? vec3(1.0, 0.92, 0.72) * bevelMask * 0.42
      : (u_themeCode == 2)
        ? vec3(0.0, 0.95, 1.0) * bevelMask * 0.58
        : vec3(0.96, 0.68, 0.50) * bevelMask * 0.42;

  vec3 lit = baseCol * (0.56 + 0.42 * ndl + 0.18 * fill);
  lit *= (1.0 - contactOcclusion * (u_themeCode == 2 ? 0.52 : 0.68));
  lit += bounceGlow;
  lit += vec3(spec) * (1.0 - contactOcclusion * 0.55);
  lit += bevelHighlight;
  if (u_themeCode == 0) {
    lit += vec3(0.35, 0.68, 1.0) * rim * 0.26;
  } else if (u_themeCode == 2) {
    lit += vec3(0.95, 0.18, 0.56) * rim * 0.30;
  }

  float edgeAA = smoothstep(1.2, -0.6, minD);
  float slabAlpha = (0.64 + focusAlpha * 0.32) * edgeAA;
  fragColor = vec4(lit, slabAlpha);
}
`;

const NODE_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_posArchetype; // wx, wy, wz, archetypeCode
layout(location = 2) in vec4 a_colorFocus;   // r, g, b, flags (hovered=1, focused=2, stale=4, dim=8)
layout(location = 3) in float a_animPhase;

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
out vec4 v_posArchetype;
out vec4 v_colorFocus;
out float v_animPhase;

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
  vec3 center = a_posArchetype.xyz;
  vec3 bMin = center + vec3(-40.0, -40.0, -8.0);
  vec3 bMax = center + vec3(40.0, 40.0, 78.0);

  vec2 p0 = projectWorldToCanvas(vec3(bMin.x, bMin.y, bMin.z));
  vec2 p1 = projectWorldToCanvas(vec3(bMax.x, bMin.y, bMin.z));
  vec2 p2 = projectWorldToCanvas(vec3(bMax.x, bMax.y, bMin.z));
  vec2 p3 = projectWorldToCanvas(vec3(bMin.x, bMax.y, bMin.z));
  vec2 p4 = projectWorldToCanvas(vec3(bMin.x, bMin.y, bMax.z));
  vec2 p5 = projectWorldToCanvas(vec3(bMax.x, bMin.y, bMax.z));
  vec2 p6 = projectWorldToCanvas(vec3(bMax.x, bMax.y, bMax.z));
  vec2 p7 = projectWorldToCanvas(vec3(bMin.x, bMax.y, bMax.z));

  vec2 minP = min(min(min(p0, p1), min(p2, p3)), min(min(p4, p5), min(p6, p7))) - vec2(4.0);
  vec2 maxP = max(max(max(p0, p1), max(p2, p3)), max(max(p4, p5), max(p6, p7))) + vec2(4.0);

  vec2 cwPos = mix(minP, maxP, a_corner * 0.5 + 0.5);
  v_canvasWorld = cwPos;
  v_posArchetype = a_posArchetype;
  v_colorFocus = a_colorFocus;
  v_animPhase = a_animPhase;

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
in vec4 v_posArchetype;
in vec4 v_colorFocus;
in float v_animPhase;

uniform vec3 u_lookAt;
uniform vec3 u_rightAxis;
uniform vec3 u_screenDownAxis;
uniform vec3 u_depthAxis;
uniform float u_perspK;
uniform int u_themeCode; // 0: cosmos (maquette), 1: sky (glass), 2: cyber (tabletop), 3: oasis (terrain)
uniform float u_time;

out vec4 fragColor;

float sdSphere(vec3 p, float s) {
  return length(p) - s;
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + vec3(r);
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float sdCappedCylinder(vec3 p, float r, float h, float bevel) {
  vec2 d = abs(vec2(length(p.xy), p.z)) - vec2(r - bevel, h - bevel);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - bevel;
}

float sdCappedCone(vec3 p, float h, float r1, float r2, float bevel) {
  vec2 q = vec2(length(p.xy), p.z);
  vec2 k1 = vec2(r2, h);
  vec2 k2 = vec2(r2 - r1, 2.0 * h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / dot(k2, k2), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(min(dot(ca, ca), dot(cb, cb))) - bevel;
}

float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xy) - t.x, p.z);
  return length(q) - t.y;
}

float sdOctahedron(vec3 p, float s, float bevel) {
  p = abs(p);
  float m = p.x + p.y + p.z - s;
  vec3 q;
  if (3.0 * p.x < m) q = p.xyz;
  else if (3.0 * p.y < m) q = p.yzx;
  else if (3.0 * p.z < m) q = p.zxy;
  else return m * 0.57735027 - bevel;
  float k = clamp(0.5 * (q.z - q.y + s), 0.0, s);
  return length(vec3(q.x, q.y - s + k, q.z - k)) - bevel;
}

float opSmoothUnion(float d1, float d2, float k) {
  float h = clamp(0.5 + 0.5 * (d2 - d1) / max(k, 0.0001), 0.0, 1.0);
  return mix(d2, d1, h) - k * h * (1.0 - h);
}

float opSmoothSub(float d1, float d2, float k) {
  float h = clamp(0.5 - 0.5 * (d2 + d1) / max(k, 0.0001), 0.0, 1.0);
  return mix(d1, -d2, h) + k * h * (1.0 - h);
}

vec2 minMat(vec2 a, vec2 b) {
  return (a.x < b.x) ? a : b;
}

vec3 rotZ(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z);
}

vec3 rotY(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
}

vec3 rotX(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z);
}

// Organic 3D sculpted cloud cushion for Celestial Sky theme
float sdCloudCushion(vec3 p) {
  float c0 = sdSphere((p - vec3(0.0, 0.0, 5.5)) * vec3(1.0, 1.0, 1.55), 14.5);
  float c1 = sdSphere(p - vec3(10.5, 4.0, 5.2), 7.8);
  float c2 = sdSphere(p - vec3(-10.0, 5.0, 5.0), 7.4);
  float c3 = sdSphere(p - vec3(2.5, -10.0, 4.8), 7.6);
  float c4 = sdSphere(p - vec3(-6.5, -7.5, 5.0), 6.8);
  float d = opSmoothUnion(c0, c1, 3.8);
  d = opSmoothUnion(d, c2, 3.8);
  d = opSmoothUnion(d, c3, 3.8);
  d = opSmoothUnion(d, c4, 3.8);
  return d;
}

vec2 mapSculpture(vec3 p, int theme, int arch, float time, float phase) {
  float bob = sin(time * 2.1 + phase) * 1.6;
  float spin = time * 0.78 + phase;

  if (theme == 0) {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Ringed Planets, Dyson Gyroscopes & Solar Astrolabes) ──
    float dDish = sdCappedCone(p - vec3(0.0, 0.0, 3.6), 3.4, 17.5, 12.5, 1.4);
    float dCup = sdSphere(p - vec3(0.0, 0.0, 9.5), 10.5);
    dDish = opSmoothSub(dDish, dCup, 1.2);
    float dBaseRing = sdTorus(p - vec3(0.0, 0.0, 6.5), vec2(13.2, 1.2));
    vec2 res = minMat(vec2(dDish, 1.0), vec2(dBaseRing, 4.0));

    if (arch == 0) {
      // Fact: Ringed Exoplanet + Tilted Saturn Ring + Orbiting Moonlet
      vec3 pPlanet = p - vec3(0.0, 0.0, 27.5 + bob);
      float dPlanet = sdSphere(pPlanet, 11.2);
      res = minMat(res, vec2(dPlanet, 2.0));

      vec3 pRing = rotY(rotZ(pPlanet, spin * 0.5), 0.46);
      float dRing1 = sdTorus(pRing, vec2(17.8, 1.35));
      float dRing2 = sdTorus(pRing, vec2(21.2, 0.75));
      res = minMat(res, vec2(min(dRing1, dRing2), 3.0));

      vec3 moonPos = vec3(cos(spin * 1.4) * 21.0, sin(spin * 1.4) * 21.0, 29.0 + sin(spin) * 4.5);
      float dMoon = sdSphere(p - moonPos, 3.0);
      res = minMat(res, vec2(dMoon, 4.0));
    } else if (arch == 1) {
      // Note: Binary Astral Crystal Probe + Dual Orbital Rings
      vec3 pCore = p - vec3(0.0, 0.0, 27.0 + bob);
      float dStarA = sdOctahedron(rotZ(pCore, spin), 11.8, 1.8);
      float dStarB = sdSphere(pCore, 8.2);
      res = minMat(res, vec2(opSmoothUnion(dStarA, dStarB, 2.2), 3.0));

      vec3 pOrb = rotX(rotZ(pCore, -spin * 0.7), 0.65);
      float dOrbit = sdTorus(pOrb, vec2(16.5, 1.15));
      res = minMat(res, vec2(dOrbit, 2.0));
    } else if (arch == 2) {
      // Decision: Dyson-Ring Stargate Command Core (Intersecting Dual Gyroscopes)
      vec3 pGate = p - vec3(0.0, 0.0, 28.5 + bob * 0.6);
      float dSun = sdSphere(pGate, 7.6);
      res = minMat(res, vec2(dSun, 3.0));

      float g1 = sdTorus(rotX(rotZ(pGate, spin * 0.6), 0.82), vec2(15.2, 1.65));
      float g2 = sdTorus(rotY(rotZ(pGate, -spin * 0.5), 0.82), vec2(18.5, 1.45));
      res = minMat(res, vec2(min(g1, g2), 2.0));
    } else if (arch == 3) {
      // Principle: Grand Solar Corona Armillary Sphere
      vec3 pSun = p - vec3(0.0, 0.0, 31.0 + bob * 0.8);
      float dSun = sdSphere(pSun, 9.8);
      res = minMat(res, vec2(dSun, 3.0));

      float r1 = sdTorus(rotY(rotZ(pSun, spin * 0.5), 0.52), vec2(15.5, 1.35));
      float r2 = sdTorus(rotX(rotZ(pSun, -spin * 0.6), 0.68), vec2(19.2, 1.35));
      float r3 = sdTorus(pSun, vec2(22.0, 0.95));
      res = minMat(res, vec2(min(r1, r2), 4.0));
      res = minMat(res, vec2(r3, 2.0));
    } else {
      // Falsified: Shattered Drifting Meteorite in Stasis Ring
      vec3 pL = rotY(p - vec3(-4.5, -1.0, 23.0 + bob * 0.4), 0.42);
      vec3 pR = rotX(p - vec3(5.0, 2.0, 26.0 - bob * 0.4), -0.52);
      float dRockL = sdOctahedron(pL, 9.5, 1.6);
      float dRockR = sdOctahedron(pR, 8.2, 1.5);
      res = minMat(res, vec2(min(dRockL, dRockR), 2.0));
      float dStasis = sdTorus(p - vec3(0.0, 0.0, 24.0), vec2(16.5, 1.1));
      res = minMat(res, vec2(dStasis, 3.0));
    }
    return res;
  }

  if (theme == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Cloud-Cradled Pagodas, Lotus Chalices & Sun Halos) ──
    float dCloud = sdCloudCushion(p);
    vec2 res = vec2(dCloud, 4.0);

    if (arch == 0) {
      // Fact: Curved-Eave Wind Pavilion on Cloud Cushion
      float dDeck = sdCappedCylinder(p - vec3(0.0, 0.0, 12.0), 12.5, 2.2, 1.0);
      res = minMat(res, vec2(dDeck, 1.0));

      vec3 pCols = vec3(abs(p.x) - 6.8, abs(p.y) - 6.8, p.z - 21.5);
      float dCols = sdCappedCylinder(pCols, 1.55, 7.5, 0.4);
      res = minMat(res, vec2(dCols, 2.0));

      // Sweeping upturned oriental roof
      float dRoofCone = sdCappedCone(p - vec3(0.0, 0.0, 32.5), 4.8, 16.2, 2.2, 1.2);
      float dEaveFlare = sdTorus(p - vec3(0.0, 0.0, 29.0), vec2(14.8, 1.6));
      res = minMat(res, vec2(opSmoothUnion(dRoofCone, dEaveFlare, 2.0), 1.0));

      float dCrystal = sdOctahedron(rotZ(p - vec3(0.0, 0.0, 21.5 + bob * 0.6), spin), 4.8, 0.8);
      res = minMat(res, vec2(dCrystal, 3.0));
    } else if (arch == 1) {
      // Note: Cloud-Cradled Lotus Chalice & Levitating Pearl
      float dCup1 = sdCappedCone(p - vec3(0.0, 0.0, 14.5), 4.2, 8.5, 14.2, 1.4);
      float dCup2 = sdCappedCone(p - vec3(0.0, 0.0, 19.5), 3.8, 7.2, 11.8, 1.2);
      res = minMat(res, vec2(opSmoothUnion(dCup1, dCup2, 1.8), 2.0));

      float dPearl = sdSphere(p - vec3(0.0, 0.0, 30.0 + bob), 7.8);
      res = minMat(res, vec2(dPearl, 3.0));

      float dHalo = sdTorus(rotX(p - vec3(0.0, 0.0, 30.0 + bob), 0.35), vec2(12.8, 1.0));
      res = minMat(res, vec2(dHalo, 1.0));
    } else if (arch == 2) {
      // Decision: 3-Tiered Winged Sky-Citadel Pagoda
      float body1 = sdRoundBox(p - vec3(0.0, 0.0, 16.5), vec3(9.5, 9.5, 5.0), 1.5);
      float roof1 = sdCappedCone(p - vec3(0.0, 0.0, 22.5), 3.0, 15.0, 7.5, 1.0);
      float body2 = sdRoundBox(p - vec3(0.0, 0.0, 27.5), vec3(7.2, 7.2, 4.0), 1.2);
      float roof2 = sdCappedCone(p - vec3(0.0, 0.0, 32.5), 2.8, 12.2, 5.2, 1.0);
      float body3 = sdRoundBox(p - vec3(0.0, 0.0, 37.0), vec3(5.0, 5.0, 3.5), 1.0);
      float roof3 = sdCappedCone(p - vec3(0.0, 0.0, 42.0), 3.2, 9.2, 1.2, 0.9);
      res = minMat(res, vec2(min(body1, min(body2, body3)), 2.0));
      res = minMat(res, vec2(min(roof1, min(roof2, roof3)), 1.0));

      float dSpireOrb = sdSphere(p - vec3(0.0, 0.0, 47.5 + bob * 0.5), 3.2);
      res = minMat(res, vec2(dSpireOrb, 3.0));
    } else if (arch == 3) {
      // Principle: Celestial Sun-Halo Sanctuary Rotunda
      float dRotunda = sdCappedCylinder(p - vec3(0.0, 0.0, 16.5), 11.5, 5.5, 1.5);
      float dDome = sdSphere(p - vec3(0.0, 0.0, 22.0), 10.2);
      res = minMat(res, vec2(opSmoothUnion(dRotunda, dDome, 1.8), 2.0));

      // Vertical celestial sun-halo behind/around the sanctuary
      float dSunHalo = sdTorus(rotX(rotZ(p - vec3(0.0, 0.0, 33.5 + bob * 0.5), spin * 0.3), 1.25), vec2(15.5, 1.55));
      float dSunCore = sdSphere(p - vec3(0.0, 0.0, 36.5 + bob), 5.6);
      res = minMat(res, vec2(min(dSunHalo, dSunCore), 3.0));
    } else {
      // Falsified: Weathered Sky Ruin & Broken Arch
      vec3 pArch = rotY(p - vec3(0.0, 0.0, 20.0), 0.32);
      float dRing = sdTorus(rotX(pArch, 1.57), vec2(10.5, 2.4));
      float dCut = sdSphere(p - vec3(5.5, 0.0, 26.5), 9.5);
      res = minMat(res, vec2(opSmoothSub(dRing, dCut, 1.0), 2.0));
      float dEmber = sdSphere(p - vec3(-1.5, 0.0, 18.0), 3.8);
      res = minMat(res, vec2(dEmber, 3.0));
    }
    return res;
  }

  if (theme == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Slanted Neon Megatowers, Skybridges & Holo-Domes) ──
    float dPad = sdRoundBox(p - vec3(0.0, 0.0, 2.8), vec3(18.5, 18.5, 2.8), 2.4);
    float dNeonTrim = sdRoundBox(p - vec3(0.0, 0.0, 6.2), vec3(15.5, 15.5, 0.9), 1.2);
    vec2 res = minMat(vec2(dPad, 1.0), vec2(dNeonTrim, 4.0));

    if (arch == 0) {
      // Fact: Blade-Runner Slanted Megatower with Diagonal Wedge Cut & Neon Strips
      vec3 pTower = p - vec3(0.0, 0.0, 26.5);
      float dTower = sdRoundBox(pTower, vec3(9.8, 9.8, 20.5), 1.6);
      float wedgePlane = dot(p - vec3(0.0, 0.0, 41.0), normalize(vec3(0.55, 0.25, 0.80)));
      dTower = opSmoothSub(dTower, -wedgePlane, 1.2);
      res = minMat(res, vec2(dTower, 2.0));

      float dCoreStrip = sdRoundBox(p - vec3(8.8, 0.0, 24.0), vec3(1.6, 4.2, 16.5), 0.6);
      float dSpire = sdCappedCylinder(p - vec3(-4.5, -3.5, 46.0), 1.1, 7.5, 0.3);
      res = minMat(res, vec2(min(dCoreStrip, dSpire), 3.0));
    } else if (arch == 1) {
      // Note: Geodesic Holographic Projection Dome & Orbiting Drone
      float dCollar = sdTorus(p - vec3(0.0, 0.0, 10.5), vec2(13.2, 1.8));
      float dDome = sdSphere(p - vec3(0.0, 0.0, 12.0), 12.8);
      dDome = max(dDome, -(p.z - 9.0));
      res = minMat(res, vec2(dCollar, 1.0));
      res = minMat(res, vec2(dDome, 2.0));

      vec3 pHolo = rotZ(rotY(p - vec3(0.0, 0.0, 32.5 + bob), spin), 0.6);
      float dHolo = sdOctahedron(pHolo, 8.8, 1.2);
      float dDroneRing = sdTorus(p - vec3(0.0, 0.0, 32.5 + bob), vec2(13.5, 0.95));
      res = minMat(res, vec2(dHolo, 3.0));
      res = minMat(res, vec2(dDroneRing, 4.0));
    } else if (arch == 2) {
      // Decision: Twin-Tower Corporate HQ with Elevated Neon Skybridge
      float dT1 = sdRoundBox(p - vec3(-7.2, -2.0, 26.5), vec3(5.6, 6.8, 20.5), 1.4);
      float dT2 = sdRoundBox(p - vec3(7.2, 2.0, 22.5), vec3(5.6, 6.8, 16.5), 1.4);
      res = minMat(res, vec2(min(dT1, dT2), 2.0));

      float dBridge = sdRoundBox(p - vec3(0.0, 0.0, 28.0), vec3(9.5, 3.2, 2.4), 0.8);
      float dHeli = sdTorus(p - vec3(-7.2, -2.0, 48.2), vec2(4.6, 0.85));
      res = minMat(res, vec2(min(dBridge, dHeli), 3.0));
    } else if (arch == 3) {
      // Principle: Levitating Quantum AI Core Pyramid + Triple Holo-Rings
      vec3 pPyr = rotZ(p - vec3(0.0, 0.0, 29.5 + bob * 0.7), spin * 0.4);
      float dPyr = sdOctahedron(pPyr, 13.8, 1.6);
      res = minMat(res, vec2(dPyr, 2.0));

      float r1 = sdTorus(p - vec3(0.0, 0.0, 17.5), vec2(15.5, 1.2));
      float r2 = sdTorus(rotX(p - vec3(0.0, 0.0, 29.5 + bob * 0.7), 0.45), vec2(17.2, 1.1));
      float r3 = sdTorus(p - vec3(0.0, 0.0, 43.5 + bob), vec2(9.2, 1.1));
      res = minMat(res, vec2(min(r1, r3), 3.0));
      res = minMat(res, vec2(r2, 4.0));
    } else {
      // Falsified: Glitched Leaning Quarantine Tower + Red Laser Barrier Ring
      vec3 pLean = rotY(p - vec3(0.0, 0.0, 21.0), 0.36);
      float dShard = sdRoundBox(pLean, vec3(7.5, 7.5, 15.5), 1.4);
      res = minMat(res, vec2(dShard, 2.0));
      float dWarnRing = sdTorus(p - vec3(0.0, 0.0, 22.0), vec2(15.5, 1.25));
      res = minMat(res, vec2(dWarnRing, 3.0));
    }
    return res;
  }

  // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Escher Sandstone Arches, Moroccan Domes & Oasis Pools) ──
  float dPoolBase = sdRoundBox(p - vec3(0.0, 0.0, 2.6), vec3(19.0, 19.0, 2.6), 3.2);
  float dStepRim = sdRoundBox(p - vec3(0.0, 0.0, 6.4), vec3(15.2, 15.2, 1.6), 2.2);
  vec2 res = minMat(vec2(dPoolBase, 1.0), vec2(dStepRim, 2.0));

  if (arch == 0) {
    // Fact: Monument Valley Arched Aqueduct Tower + Pointed Dome Cap
    vec3 pBody = p - vec3(0.0, 0.0, 22.5);
    float dBody = sdRoundBox(pBody, vec3(9.2, 9.2, 15.0), 1.6);
    float dArchX = sdCappedCylinder(rotX(p - vec3(0.0, 0.0, 16.0), 1.5708), 5.2, 12.0, 0.5);
    float dSlotX = sdRoundBox(p - vec3(0.0, 0.0, 11.0), vec3(5.2, 12.0, 5.0), 0.4);
    dBody = opSmoothSub(dBody, min(dArchX, dSlotX), 0.8);
    res = minMat(res, vec2(dBody, 2.0));

    float dRoof = sdCappedCone(p - vec3(0.0, 0.0, 41.5), 5.2, 9.8, 1.2, 1.0);
    res = minMat(res, vec2(dRoof, 3.0));
  } else if (arch == 1) {
    // Note: Oasis Rotunda Pavilion with Moroccan Onion Dome & Turquoise Basin
    vec3 pCols = vec3(abs(p.x) - 6.5, abs(p.y) - 6.5, p.z - 16.5);
    float dCols = sdCappedCylinder(pCols, 1.8, 8.5, 0.5);
    res = minMat(res, vec2(dCols, 2.0));

    float dDomeSphere = sdSphere(p - vec3(0.0, 0.0, 29.5), 9.6);
    float dDomeTip = sdCappedCone(p - vec3(0.0, 0.0, 36.5), 5.5, 6.5, 0.8, 0.8);
    res = minMat(res, vec2(opSmoothUnion(dDomeSphere, dDomeTip, 2.2), 3.0));

    float dOasisOrb = sdSphere(p - vec3(0.0, 0.0, 15.5 + bob * 0.5), 4.5);
    res = minMat(res, vec2(dOasisOrb, 4.0));
  } else if (arch == 2) {
    // Decision: Escher Stepped Citadel with Arched Bridge & Sun Obelisk
    float dKeepL = sdRoundBox(p - vec3(-6.2, 0.0, 21.5), vec3(5.8, 8.8, 14.0), 1.4);
    float dKeepR = sdRoundBox(p - vec3(6.8, 0.0, 16.5), vec3(5.2, 7.8, 9.0), 1.4);
    float dBridge = sdRoundBox(p - vec3(0.5, 0.0, 21.0), vec3(6.5, 3.8, 2.5), 0.8);
    res = minMat(res, vec2(min(dKeepL, min(dKeepR, dBridge)), 2.0));

    float dSpire = sdCappedCone(p - vec3(-6.2, 0.0, 40.5), 5.8, 5.5, 1.0, 0.9);
    float dSunOrb = sdSphere(p - vec3(6.8, 0.0, 30.5 + bob * 0.6), 4.2);
    res = minMat(res, vec2(dSpire, 3.0));
    res = minMat(res, vec2(dSunOrb, 4.0));
  } else if (arch == 3) {
    // Principle: Sacred Sun-Wheel Pantheon Portal & Floating Polyhedron
    float dPillarL = sdRoundBox(p - vec3(-8.5, 0.0, 21.5), vec3(2.8, 4.2, 14.0), 1.0);
    float dPillarR = sdRoundBox(p - vec3(8.5, 0.0, 21.5), vec3(2.8, 4.2, 14.0), 1.0);
    float dLintel = sdRoundBox(p - vec3(0.0, 0.0, 35.5), vec3(12.5, 4.8, 2.6), 1.2);
    res = minMat(res, vec2(min(dPillarL, min(dPillarR, dLintel)), 2.0));

    float dSunWheel = sdTorus(rotX(p - vec3(0.0, 0.0, 23.5), 1.5708), vec2(6.5, 1.2));
    float dGem = sdOctahedron(rotZ(p - vec3(0.0, 0.0, 44.5 + bob), spin), 6.2, 1.0);
    res = minMat(res, vec2(dSunWheel, 4.0));
    res = minMat(res, vec2(dGem, 3.0));
  } else {
    // Falsified: Sunken Sandstone Ruin & Tilted Column in Oasis Pool
    vec3 pFall = rotY(p - vec3(1.5, 0.0, 16.5), 0.58);
    float dArch = sdTorus(rotX(pFall, 1.5708), vec2(9.2, 2.4));
    res = minMat(res, vec2(dArch, 2.0));
    float dSubOrb = sdSphere(p - vec3(-3.0, 0.0, 12.5), 4.5);
    res = minMat(res, vec2(dSubOrb, 3.0));
  }
  return res;
}

vec3 calcNormal(vec3 p, int theme, int arch, float time, float phase) {
  const vec2 e = vec2(0.22, -0.22);
  return normalize(
    e.xyy * mapSculpture(p + e.xyy, theme, arch, time, phase).x +
    e.yyx * mapSculpture(p + e.yyx, theme, arch, time, phase).x +
    e.yxy * mapSculpture(p + e.yxy, theme, arch, time, phase).x +
    e.xxx * mapSculpture(p + e.xxx, theme, arch, time, phase).x
  );
}

float calcAO(vec3 pos, vec3 nor, int theme, int arch, float time, float phase) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 5; i++) {
    float h = 0.8 + 2.6 * float(i);
    float d = mapSculpture(pos + h * nor, theme, arch, time, phase).x;
    occ += (h - d) * sca;
    sca *= 0.68;
  }
  return clamp(1.0 - 0.14 * occ, 0.22, 1.0);
}

float calcSoftShadow(vec3 ro, vec3 rd, int theme, int arch, float time, float phase) {
  float res = 1.0;
  float t = 1.2;
  for (int i = 0; i < 10; i++) {
    float h = mapSculpture(ro + rd * t, theme, arch, time, phase).x;
    res = min(res, 6.0 * h / max(t, 0.1));
    t += clamp(h, 1.2, 5.0);
    if (res < 0.05 || t > 45.0) break;
  }
  return clamp(res, 0.36, 1.0);
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);
  vec3 rd = normalize(raySlope);
  vec3 roWorld = pPlane - 6000.0 * rd;

  vec3 nodeOrigin = v_posArchetype.xyz;
  int arch = int(v_posArchetype.w + 0.5);
  vec3 statusCol = v_colorFocus.rgb;
  int flags = int(v_colorFocus.w + 0.5);
  bool isHovered = (flags & 1) != 0;
  bool isFocused = (flags & 2) != 0;
  bool isDimmed = (flags & 8) != 0;
  float focusBoost = (isFocused ? 0.65 : 0.0) + (isHovered ? 0.35 : 0.0);
  float spotlightAlpha = isDimmed ? 0.28 : 1.0;

  vec3 ro = roWorld - nodeOrigin;

  vec3 oc = vec3(0.0, 0.0, 26.0) - ro;
  float tClosest = dot(oc, rd);
  vec3 perp = oc - tClosest * rd;
  float dist2 = dot(perp, perp);
  const float r2 = 46.0 * 46.0;
  if (dist2 > r2) {
    discard;
  }
  float halfChord = sqrt(r2 - dist2);
  float tStart = max(0.0, tClosest - halfChord);
  float tEnd = tClosest + halfChord;

  float t = tStart;
  float minD = 1e5;
  float hitMat = 0.0;
  bool hit = false;

  for (int i = 0; i < 36; i++) {
    vec3 p = ro + rd * t;
    vec2 m = mapSculpture(p, u_themeCode, arch, u_time, v_animPhase);
    minD = min(minD, m.x);
    if (m.x < 0.06) {
      hit = true;
      hitMat = m.y;
      break;
    }
    t += max(m.x * 0.82, 0.25);
    if (t > tEnd) break;
  }

  if (!hit && minD > 1.35) {
    discard;
  }

  vec3 pos = ro + rd * t;
  vec3 N = calcNormal(pos, u_themeCode, arch, u_time, v_animPhase);
  vec3 V = -rd;
  float ao = calcAO(pos, N, u_themeCode, arch, u_time, v_animPhase);

  vec3 Lkey = normalize(vec3(-0.52, -0.60, 0.61));
  vec3 Lfill = normalize(vec3(0.65, 0.28, 0.70));

  float ndl = max(dot(N, Lkey), 0.0);
  float wrapDiff = clamp((dot(N, Lkey) + 0.38) / 1.38, 0.0, 1.0);
  float fillDiff = max(dot(N, Lfill), 0.0);
  float rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.5);
  float sha = calcSoftShadow(pos + N * 0.35, Lkey, u_themeCode, arch, u_time, v_animPhase);

  vec3 Hkey = normalize(Lkey + V);
  vec3 Hfill = normalize(Lfill + V);

  vec3 col = vec3(0.0);
  float alpha = 1.0;

  if (u_themeCode == 0) {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Astral Titanium, Starlight Cyan-Gold & Planetary Bands) ──
    if (hitMat < 1.5) {
      vec3 titanium = vec3(0.11, 0.15, 0.26);
      float spec = pow(max(dot(N, Hkey), 0.0), 48.0) * 0.45;
      col = titanium * (0.45 + 0.55 * ndl * sha + 0.22 * fillDiff) * ao + vec3(spec) + statusCol * rim * 0.25;
    } else if (hitMat < 2.5) {
      float latBand = sin(pos.z * 0.55 + pos.x * 0.15) * 0.5 + 0.5;
      vec3 bodyCol = mix(vec3(0.22, 0.34, 0.58), mix(vec3(0.75, 0.86, 0.98), statusCol, 0.42), latBand);
      float spec = pow(max(dot(N, Hkey), 0.0), 56.0) * 0.48;
      col = bodyCol * (0.42 + 0.58 * wrapDiff * sha + 0.22 * fillDiff) * ao + vec3(spec) + statusCol * rim * 0.45;
    } else if (hitMat < 3.5) {
      vec3 starHue = (arch == 3) ? vec3(1.0, 0.80, 0.28) : statusCol;
      float spec = pow(max(dot(N, Hkey), 0.0), 72.0) * 0.75;
      col = starHue * (0.85 + 0.55 * wrapDiff + focusBoost * 0.4) + vec3(spec) + vec3(1.0, 0.96, 0.88) * rim * 0.55;
    } else {
      vec3 solarGold = vec3(0.98, 0.78, 0.32);
      float spec = pow(max(dot(N, Hkey), 0.0), 84.0) * 0.82;
      col = solarGold * (0.55 + 0.65 * ndl) * ao + vec3(spec) + solarGold * rim * 0.4;
    }
  } else if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Fluffy Alabaster Clouds, Celadon Jade & Warm Sun-Gold) ──
    if (hitMat > 3.5) {
      // Sculpted volumetric cloud cushion (subsurface sunlit alabaster-ivory)
      vec3 cloudBase = mix(vec3(0.74, 0.82, 0.92), vec3(1.0, 0.98, 0.94), wrapDiff);
      vec3 sunRim = vec3(1.0, 0.88, 0.64) * rim * 0.42;
      col = cloudBase * (0.62 + 0.44 * wrapDiff + 0.18 * fillDiff) * mix(0.65, 1.0, ao) + sunRim;
    } else if (hitMat < 1.5) {
      // Celadon jade roof / golden sanctuary ring
      vec3 jade = (arch == 3) ? vec3(0.95, 0.76, 0.28) : mix(vec3(0.16, 0.58, 0.52), statusCol, 0.35);
      float spec = pow(max(dot(N, Hkey), 0.0), 54.0) * 0.52;
      col = jade * (0.48 + 0.56 * wrapDiff * sha + 0.22 * fillDiff) * ao + vec3(spec) + vec3(0.98, 0.92, 0.76) * rim * 0.32;
    } else if (hitMat < 2.5) {
      // Warm alabaster sanctuary stone & lotus petals
      vec3 alabaster = mix(vec3(0.88, 0.84, 0.76), vec3(0.99, 0.96, 0.90), clamp(pos.z / 42.0, 0.0, 1.0));
      float spec = pow(max(dot(N, Hkey), 0.0), 36.0) * 0.26;
      col = alabaster * (0.52 + 0.52 * wrapDiff * sha + 0.20 * fillDiff) * ao + vec3(spec) + statusCol * 0.12;
    } else {
      // Radiant celestial pearl / sun-halo
      vec3 pearlHue = (arch == 3) ? vec3(1.0, 0.82, 0.32) : statusCol;
      float spec = pow(max(dot(N, Hkey), 0.0), 88.0) * 0.85;
      col = pearlHue * (0.82 + 0.52 * wrapDiff + focusBoost * 0.38) + vec3(spec) + vec3(1.0, 0.97, 0.90) * rim * 0.55;
    }
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Dark Chrome, Neon Window Grids & Holograms) ──
    if (hitMat < 1.5) {
      vec3 carbon = vec3(0.08, 0.08, 0.15);
      float spec = pow(max(dot(N, Hkey), 0.0), 64.0) * 0.55;
      col = carbon * (0.45 + 0.55 * ndl) * ao + vec3(spec) + vec3(0.0, 0.92, 1.0) * rim * 0.28;
    } else if (hitMat < 2.5) {
      vec3 darkChrome = vec3(0.12, 0.14, 0.24);
      float winBandZ = smoothstep(0.32, 0.0, abs(fract(pos.z * 0.22) - 0.5));
      float winSide = step(0.25, abs(N.x) + abs(N.y)) * step(10.0, pos.z);
      vec3 winHue = mix(vec3(0.0, 0.94, 1.0), statusCol, 0.55);
      float spec = pow(max(dot(N, Hkey), 0.0), 96.0) * 0.78;
      col = darkChrome * (0.42 + 0.58 * ndl * sha + 0.24 * fillDiff) * ao;
      col += winHue * winBandZ * winSide * (0.65 + focusBoost * 0.45);
      col += vec3(spec) + winHue * rim * 0.48;
    } else if (hitMat < 3.5) {
      vec3 neonCol = (arch == 3) ? vec3(1.0, 0.76, 0.12) : statusCol;
      float spec = pow(max(dot(N, Hkey), 0.0), 96.0) * 0.90;
      col = neonCol * (0.92 + 0.48 * wrapDiff + focusBoost * 0.45) + vec3(spec) + vec3(0.85, 0.98, 1.0) * rim * 0.65;
    } else {
      vec3 holoMagenta = vec3(1.0, 0.18, 0.58);
      float spec = pow(max(dot(N, Hfill), 0.0), 72.0) * 0.75;
      col = holoMagenta * (0.85 + 0.45 * wrapDiff) + vec3(spec);
    }
  } else {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Warm Terracotta Sandstone, Turquoise Oasis & Sun Gold) ──
    if (hitMat < 1.5) {
      vec3 oasisTeal = vec3(0.12, 0.48, 0.52);
      float spec = pow(max(dot(N, Hkey), 0.0), 56.0) * 0.48;
      col = oasisTeal * (0.50 + 0.52 * wrapDiff * sha + 0.20 * fillDiff) * ao + vec3(spec) + vec3(0.28, 0.92, 0.84) * rim * 0.30;
    } else if (hitMat < 2.5) {
      vec3 terracotta = mix(vec3(0.76, 0.44, 0.36), vec3(0.95, 0.68, 0.52), clamp(pos.z / 40.0, 0.0, 1.0));
      vec3 roseShadow = vec3(0.42, 0.22, 0.32);
      float spec = pow(max(dot(N, Hkey), 0.0), 28.0) * 0.18;
      col = mix(roseShadow, terracotta, 0.38 + 0.62 * wrapDiff * sha) * ao + vec3(spec) + vec3(1.0, 0.84, 0.68) * rim * 0.25;
    } else if (hitMat < 3.5) {
      vec3 domeCol = (arch == 3) ? vec3(0.98, 0.78, 0.28) : mix(statusCol, vec3(0.22, 0.85, 0.78), 0.35);
      float spec = pow(max(dot(N, Hkey), 0.0), 52.0) * 0.45;
      col = domeCol * (0.68 + 0.52 * wrapDiff + focusBoost * 0.35) * ao + vec3(spec) + domeCol * rim * 0.38;
    } else {
      vec3 sunGold = vec3(0.98, 0.80, 0.32);
      float spec = pow(max(dot(N, Hkey), 0.0), 72.0) * 0.70;
      col = sunGold * (0.78 + 0.50 * wrapDiff) + vec3(spec) + vec3(1.0, 0.95, 0.80) * rim * 0.45;
    }
  }

  if (focusBoost > 0.01) {
    col += statusCol * rim * focusBoost * 0.45;
  }

  col = acesToneMap(col);

  float edgeAA = hit ? smoothstep(1.35, -0.35, minD) : smoothstep(1.35, 0.0, minD);
  fragColor = vec4(col, alpha * edgeAA * spotlightAlpha);
}
`;

export class KeystoneSdfStudioRenderer {
  private glCanvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private slabProg: WebGLProgram | null = null;
  private nodeProg: WebGLProgram | null = null;
  private slabVao: WebGLVertexArrayObject | null = null;
  private nodeVao: WebGLVertexArrayObject | null = null;
  private slabInstanceBuf: WebGLBuffer | null = null;
  private nodeInstanceBuf: WebGLBuffer | null = null;
  private initAttempted = false;

  private ensureInitialized(width: number, height: number): boolean {
    if (typeof document === "undefined") return false;
    if (!this.initAttempted) {
      this.initAttempted = true;
      try {
        const canvas = document.createElement("canvas");
        const gl = canvas.getContext("webgl2", {
          alpha: true,
          antialias: true,
          depth: false,
          stencil: false,
          premultipliedAlpha: false,
          preserveDrawingBuffer: true,
        });
        if (!gl) return false;

        const slabProg = this.compileProgram(gl, SLAB_VERTEX_SHADER, SLAB_FRAGMENT_SHADER);
        const nodeProg = this.compileProgram(gl, NODE_VERTEX_SHADER, NODE_FRAGMENT_SHADER);
        if (!slabProg || !nodeProg) return false;

        const quadVerts = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
        const quadBuf = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);

        const slabVao = gl.createVertexArray()!;
        const slabInstBuf = gl.createBuffer()!;
        gl.bindVertexArray(slabVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, slabInstBuf);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 24, 16);
        gl.vertexAttribDivisor(2, 1);

        const nodeVao = gl.createVertexArray()!;
        const nodeInstBuf = gl.createBuffer()!;
        gl.bindVertexArray(nodeVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, nodeInstBuf);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 36, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 36, 16);
        gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, 32);
        gl.vertexAttribDivisor(3, 1);

        gl.bindVertexArray(null);

        this.glCanvas = canvas;
        this.gl = gl;
        this.slabProg = slabProg;
        this.nodeProg = nodeProg;
        this.slabVao = slabVao;
        this.nodeVao = nodeVao;
        this.slabInstanceBuf = slabInstBuf;
        this.nodeInstanceBuf = nodeInstBuf;
      } catch {
        return false;
      }
    }

    if (!this.gl || !this.glCanvas) return false;
    if (this.glCanvas.width !== width || this.glCanvas.height !== height) {
      this.glCanvas.width = Math.max(1, width);
      this.glCanvas.height = Math.max(1, height);
    }
    return true;
  }

  private compileProgram(
    gl: WebGL2RenderingContext,
    vsSource: string,
    fsSource: string,
  ): WebGLProgram | null {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, vsSource);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    if (!vs || !fs) return null;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      return null;
    }
    return prog;
  }

  private compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      return null;
    }
    return shader;
  }

  private bindCameraUniforms(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    scene: SdfStudioSceneInput,
    themeCode: number,
  ) {
    const perspK = (1.0 - scene.rig.orthoBlend) / Math.max(100.0, scene.rig.focalDistance);
    gl.uniform2f(gl.getUniformLocation(prog, "u_viewport"), scene.pixelWidth, scene.pixelHeight);
    gl.uniform1f(gl.getUniformLocation(prog, "u_dpr"), scene.dpr);
    gl.uniform2f(gl.getUniformLocation(prog, "u_pan"), scene.panX, scene.panY);
    gl.uniform1f(gl.getUniformLocation(prog, "u_zoom"), scene.zoom);
    gl.uniform3f(
      gl.getUniformLocation(prog, "u_lookAt"),
      scene.rig.lookAtX,
      scene.rig.lookAtY,
      scene.rig.lookAtZ,
    );
    gl.uniform3fv(gl.getUniformLocation(prog, "u_rightAxis"), scene.rig.rightAxis);
    gl.uniform3fv(gl.getUniformLocation(prog, "u_screenDownAxis"), scene.rig.screenDownAxis);
    gl.uniform3fv(gl.getUniformLocation(prog, "u_depthAxis"), scene.rig.depthAxis);
    gl.uniform1f(gl.getUniformLocation(prog, "u_perspK"), perspK);
    gl.uniform1i(gl.getUniformLocation(prog, "u_themeCode"), themeCode);
    gl.uniform1f(gl.getUniformLocation(prog, "u_time"), scene.animTick);
  }

  public renderSlabsPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (!this.ensureInitialized(scene.pixelWidth, scene.pixelHeight)) return false;
    const gl = this.gl!;
    const prog = this.slabProg!;

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (scene.slabs.length === 0) return true;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(prog);

    const themeCode =
      scene.theme === "glass"
        ? 1
        : scene.theme === "tabletop"
          ? 2
          : scene.theme === "terrain"
            ? 3
            : 0;

    this.bindCameraUniforms(gl, prog, scene, themeCode);

    const cappedNodes = Math.min(96, scene.nodes.length);
    gl.uniform1i(gl.getUniformLocation(prog, "u_nodeCount"), cappedNodes);
    if (cappedNodes > 0) {
      const posTypeArr = new Float32Array(96 * 4);
      const colFocusArr = new Float32Array(96 * 4);
      for (let i = 0; i < cappedNodes; i++) {
        const n = scene.nodes[i];
        posTypeArr[i * 4 + 0] = n.wx;
        posTypeArr[i * 4 + 1] = n.wy;
        posTypeArr[i * 4 + 2] = n.wz;
        posTypeArr[i * 4 + 3] = n.archetypeCode;
        colFocusArr[i * 4 + 0] = n.statusRgb[0];
        colFocusArr[i * 4 + 1] = n.statusRgb[1];
        colFocusArr[i * 4 + 2] = n.statusRgb[2];
        colFocusArr[i * 4 + 3] = (n.isFocused ? 0.7 : 0) + (n.isHovered ? 0.4 : 0);
      }
      gl.uniform4fv(gl.getUniformLocation(prog, "u_nodePosType"), posTypeArr);
      gl.uniform4fv(gl.getUniformLocation(prog, "u_nodeColorFocus"), colFocusArr);
    }

    const instData = new Float32Array(scene.slabs.length * 6);
    for (let i = 0; i < scene.slabs.length; i++) {
      const s = scene.slabs[i];
      instData[i * 6 + 0] = s.minX;
      instData[i * 6 + 1] = s.minY;
      instData[i * 6 + 2] = s.maxX;
      instData[i * 6 + 3] = s.maxY;
      instData[i * 6 + 4] = s.isPrinciple ? 1.0 : 0.0;
      instData[i * 6 + 5] = s.focusAlpha;
    }

    gl.bindVertexArray(this.slabVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.slabInstanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instData, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, scene.slabs.length);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.glCanvas!, 0, 0);
    targetCtx.restore();
    return true;
  }

  public renderNodesPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (!this.ensureInitialized(scene.pixelWidth, scene.pixelHeight)) return false;
    const gl = this.gl!;
    const prog = this.nodeProg!;

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (scene.nodes.length === 0) return true;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(prog);

    const themeCode =
      scene.theme === "glass"
        ? 1
        : scene.theme === "tabletop"
          ? 2
          : scene.theme === "terrain"
            ? 3
            : 0;

    this.bindCameraUniforms(gl, prog, scene, themeCode);

    const instData = new Float32Array(scene.nodes.length * 9);
    for (let i = 0; i < scene.nodes.length; i++) {
      const n = scene.nodes[i];
      const flags =
        (n.isHovered ? 1 : 0) |
        (n.isFocused ? 2 : 0) |
        (n.isStale ? 4 : 0) |
        (!n.inSpotlight ? 8 : 0);
      instData[i * 9 + 0] = n.wx;
      instData[i * 9 + 1] = n.wy;
      instData[i * 9 + 2] = n.wz;
      instData[i * 9 + 3] = n.archetypeCode;
      instData[i * 9 + 4] = n.statusRgb[0];
      instData[i * 9 + 5] = n.statusRgb[1];
      instData[i * 9 + 6] = n.statusRgb[2];
      instData[i * 9 + 7] = flags;
      instData[i * 9 + 8] = n.animPhase;
    }

    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeInstanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instData, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, scene.nodes.length);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.glCanvas!, 0, 0);
    targetCtx.restore();
    return true;
  }
}

export const sharedSdfStudioRenderer = new KeystoneSdfStudioRenderer();
