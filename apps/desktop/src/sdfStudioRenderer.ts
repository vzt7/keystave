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

float sdSlab3D(vec3 p, vec2 center, vec2 halfSize, float cornerR) {
  float d2 = sdRoundBox2D(p.xy - center, halfSize, cornerR);
  float dz = abs(p.z + 10.0) - 10.0;
  float bevelR = 2.6;
  vec2 w = vec2(d2 + bevelR, dz + bevelR);
  return min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - bevelR;
}

vec3 calcSlabNormal(vec3 p, vec2 center, vec2 halfSize, float cornerR) {
  const vec2 e = vec2(0.35, -0.35);
  return normalize(
    e.xyy * sdSlab3D(p + e.xyy, center, halfSize, cornerR) +
    e.yyx * sdSlab3D(p + e.yyx, center, halfSize, cornerR) +
    e.yxy * sdSlab3D(p + e.yxy, center, halfSize, cornerR) +
    e.xxx * sdSlab3D(p + e.xxx, center, halfSize, cornerR)
  );
}

void main() {
  // Exact inverse ray matching KeystoneCameraRig3D.projectPoint(wx, wy, wz)
  // Place ray origin 6000 units behind pPlane so lower-canvas slabs (negative camDepth) are never clipped
  vec2 uv = v_canvasWorld - u_lookAt.xy;
  vec3 pPlane = u_lookAt + uv.x * u_rightAxis + uv.y * u_screenDownAxis;
  vec3 raySlope = u_depthAxis + u_perspK * (uv.x * u_rightAxis + uv.y * u_screenDownAxis);
  vec3 rd = normalize(raySlope);
  vec3 ro = pPlane - 6000.0 * rd;

  vec2 center = 0.5 * (v_bounds.xy + v_bounds.zw);
  vec2 halfSize = max(vec2(110.0, 80.0), 0.5 * (v_bounds.zw - v_bounds.xy));
  float cornerR = 18.0;
  float isPrinciple = v_meta.x;
  float focusAlpha = v_meta.y;

  float tMin = 0.0;
  float tMax = 12000.0;
  if (abs(rd.z) > 0.001) {
    float tz0 = (4.0 - ro.z) / rd.z;
    float tz1 = (-32.0 - ro.z) / rd.z;
    tMin = max(0.0, min(tz0, tz1) - 20.0);
    tMax = min(12000.0, max(tz0, tz1) + 20.0);
  }

  float t = tMin;
  float minD = 1e5;
  bool hit = false;
  for (int i = 0; i < 32; i++) {
    vec3 p = ro + rd * t;
    float d = sdSlab3D(p, center, halfSize, cornerR);
    minD = min(minD, d);
    if (d < 0.08) {
      hit = true;
      break;
    }
    t += max(d * 0.85, 0.38);
    if (t > tMax) break;
  }

  // Soft studio drop shadow on the floor plane (Z = -24.0)
  if (!hit) {
    if (abs(rd.z) > 0.001) {
      float tFloor = (-24.0 - ro.z) / rd.z;
      if (tFloor > 0.0) {
        vec3 pFloor = ro + rd * tFloor;
        float dShadow = sdRoundBox2D(pFloor.xy - (center + vec2(7.0, 9.0)), halfSize, cornerR);
        if (dShadow < 32.0) {
          float shadowAlpha = smoothstep(32.0, -8.0, dShadow) * (0.36 + focusAlpha * 0.28);
          fragColor = vec4(0.0, 0.0, 0.0, shadowAlpha);
          return;
        }
      }
    }
    discard;
  }

  vec3 pos = ro + rd * t;
  vec3 N = calcSlabNormal(pos, center, halfSize, cornerR);
  vec3 V = -rd;

  vec3 Lkey = normalize(vec3(-0.48, -0.56, 0.67));
  vec3 Lfill = normalize(vec3(0.62, 0.35, 0.70));
  float ndl = max(dot(N, Lkey), 0.0);
  float fill = max(dot(N, Lfill), 0.0);
  float rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.6);

  vec3 baseCol = vec3(0.145, 0.141, 0.133);
  float specStrength = 0.14;
  float shininess = 28.0;

  if (u_themeCode == 1) {
    // Glass: deep smoked optical glass plate
    baseCol = isPrinciple > 0.5 ? vec3(0.11, 0.09, 0.06) : vec3(0.055, 0.082, 0.135);
    specStrength = 0.52;
    shininess = 64.0;
  } else if (u_themeCode == 2) {
    // Tabletop: walnut wooden frame around inlaid baize felt (smooth, zero high-frequency hash shimmer)
    float dInset = sdRoundBox2D(pos.xy - center, halfSize - vec2(12.0), max(4.0, cornerR - 8.0));
    if (N.z > 0.65 && dInset < 0.0) {
      vec2 relFelt = (pos.xy - center) / max(halfSize, vec2(1.0));
      float feltVignette = 1.0 - 0.08 * dot(relFelt, relFelt);
      baseCol = vec3(0.075, 0.165, 0.118) * feltVignette;
      specStrength = 0.05;
      shininess = 10.0;
      float brassLine = smoothstep(1.6, 0.0, abs(dInset + 4.0));
      baseCol = mix(baseCol, vec3(0.78, 0.62, 0.28), brassLine * 0.55);
    } else {
      float woodWave = sin((pos.x * 0.06 + pos.y * 0.025) + sin(pos.y * 0.04) * 1.5) * 0.5 + 0.5;
      baseCol = mix(vec3(0.20, 0.125, 0.078), vec3(0.27, 0.17, 0.105), woodWave);
      specStrength = 0.34;
      shininess = 42.0;
    }
  } else if (u_themeCode == 3) {
    // Terrain: Swiss cartographic relief plate with subtle contour elevation rings
    baseCol = vec3(0.095, 0.148, 0.205);
    if (N.z > 0.65) {
      vec2 rel = (pos.xy - center) / max(halfSize, vec2(1.0));
      float radial = length(rel * vec2(1.0, 1.15));
      float contourSteps = floor((1.0 - clamp(radial, 0.0, 1.0)) * 4.5);
      baseCol += vec3(0.016, 0.024, 0.032) * contourSteps;
      float isoline = smoothstep(0.055, 0.0, abs(fract((1.0 - radial) * 4.5) - 0.5));
      baseCol = mix(baseCol, vec3(0.38, 0.62, 0.78), isoline * 0.16);
    }
    specStrength = 0.18;
    shininess = 28.0;
  } else {
    // Maquette: warm museum architectural scale-model board (smooth, zero high-frequency hash shimmer)
    baseCol = isPrinciple > 0.5 ? vec3(0.165, 0.148, 0.125) : vec3(0.142, 0.138, 0.132);
    if (N.z > 0.65) {
      vec2 relBoard = (pos.xy - center) / max(halfSize, vec2(1.0));
      baseCol *= (1.0 - 0.04 * dot(relBoard, relBoard));
      float dGroove = abs(sdRoundBox2D(pos.xy - center, halfSize - vec2(10.0), cornerR - 6.0));
      float grooveMask = smoothstep(1.2, 0.0, dGroove);
      baseCol *= (1.0 - grooveMask * 0.14);
    }
    specStrength = 0.18;
    shininess = 32.0;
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
      float umbra = exp(-dist2D * dist2D / (2.0 * 13.5 * 13.5)) * 0.56;
      float penumbra = exp(-dist2D * dist2D / (2.0 * 28.0 * 28.0)) * 0.28;
      contactOcclusion = max(contactOcclusion, umbra + penumbra);

      vec3 nCol = u_nodeColorFocus[i].rgb;
      float focusBoost = u_nodeColorFocus[i].w;
      float poolStrength = (u_themeCode == 1 ? 0.42 : 0.14) * (1.0 + focusBoost * 0.65);
      float pool = exp(-rawDist * rawDist / (2.0 * 26.0 * 26.0)) * poolStrength;
      if (focusBoost > 0.2) {
        float ring = smoothstep(2.0, 0.0, abs(rawDist - 29.0)) * focusBoost * 0.62;
        pool += ring;
      }
      bounceGlow += nCol * pool;
    }
  }

  vec3 H = normalize(Lkey + V);
  float spec = pow(max(dot(N, H), 0.0), shininess) * specStrength;

  float bevelMask = smoothstep(0.15, 0.85, N.z) * smoothstep(0.98, 0.65, N.z);
  vec3 bevelHighlight = (u_themeCode == 1)
    ? vec3(0.45, 0.78, 1.0) * bevelMask * 0.45
    : (u_themeCode == 2)
      ? vec3(0.95, 0.76, 0.42) * bevelMask * 0.32
      : vec3(1.0, 0.98, 0.94) * bevelMask * 0.28;

  vec3 lit = baseCol * (0.52 + 0.42 * ndl + 0.16 * fill);
  lit *= (1.0 - contactOcclusion * (u_themeCode == 1 ? 0.55 : 0.78));
  lit += bounceGlow;
  lit += vec3(spec) * (1.0 - contactOcclusion * 0.6);
  lit += bevelHighlight;
  if (u_themeCode == 1) {
    lit += vec3(0.32, 0.65, 0.95) * rim * 0.28;
  }

  float edgeAA = smoothstep(1.2, -0.6, minD);
  float slabAlpha = (0.56 + focusAlpha * 0.38) * edgeAA;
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
  vec3 bMin = center + vec3(-38.0, -38.0, -8.0);
  vec3 bMax = center + vec3(38.0, 38.0, 76.0);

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
uniform int u_themeCode; // 0: maquette, 1: glass, 2: tabletop, 3: terrain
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

vec2 mapSculpture(vec3 p, int theme, int arch, float time, float phase) {
  float bob = sin(time * 2.2 + phase) * 1.4;
  float spin = time * 0.85 + phase;

  if (theme == 0) {
    // ── THEME 0: PLASTER MAQUETTE (Dieter Rams / Architectural Gypsum Models) ──
    float dPlinth = sdRoundBox(p - vec3(0.0, 0.0, 3.2), vec3(19.0, 19.0, 3.2), 3.0);
    vec2 res = vec2(dPlinth, 1.0);

    if (arch == 0) {
      float dCollar = sdRoundBox(p - vec3(0.0, 0.0, 7.6), vec3(13.5, 13.5, 1.6), 1.4);
      res = minMat(res, vec2(dCollar, 3.0));

      vec3 pCol = p - vec3(0.0, 0.0, 29.0);
      float dCol = sdRoundBox(pCol, vec3(11.0, 11.0, 20.5), 2.4);
      float fluteX = sdRoundBox(vec3(abs(pCol.x) - 11.2, pCol.y, pCol.z), vec3(1.6, 3.2, 15.0), 1.0);
      float fluteY = sdRoundBox(vec3(pCol.x, abs(pCol.y) - 11.2, pCol.z), vec3(3.2, 1.6, 15.0), 1.0);
      dCol = opSmoothSub(dCol, min(fluteX, fluteY), 0.8);
      res = minMat(res, vec2(dCol, 2.0));
    } else if (arch == 1) {
      float dPed = sdCappedCylinder(p - vec3(0.0, 0.0, 12.5), 13.0, 6.5, 2.0);
      float dDish = sdSphere(p - vec3(0.0, 0.0, 20.5), 10.5);
      dPed = opSmoothSub(dPed, dDish, 1.5);
      res = minMat(res, vec2(dPed, 2.0));

      float dRing = sdTorus(p - vec3(0.0, 0.0, 19.5), vec2(10.8, 1.45));
      res = minMat(res, vec2(dRing, 3.0));

      float dOrb = sdSphere(p - vec3(0.0, 0.0, 32.5 + bob * 0.7), 12.2);
      res = minMat(res, vec2(dOrb, 2.0));
    } else if (arch == 2) {
      float t1 = sdRoundBox(p - vec3(0.0, 0.0, 13.5), vec3(15.5, 15.5, 7.5), 2.2);
      float t2 = sdRoundBox(p - vec3(0.0, 0.0, 26.5), vec3(12.2, 12.2, 6.2), 2.0);
      float t3 = sdRoundBox(p - vec3(0.0, 0.0, 37.5), vec3(9.2, 9.2, 5.2), 1.8);
      float dTower = min(t1, min(t2, t3));
      res = minMat(res, vec2(dTower, 2.0));

      float dLantern = sdRoundBox(p - vec3(0.0, 0.0, 45.2), vec3(6.2, 6.2, 3.0), 1.4);
      res = minMat(res, vec2(dLantern, 3.0));
    } else if (arch == 3) {
      float s1 = sdRoundBox(p - vec3(0.0, 0.0, 10.0), vec3(16.0, 16.0, 4.0), 2.0);
      float s2 = sdRoundBox(p - vec3(0.0, 0.0, 16.5), vec3(11.8, 11.8, 3.0), 1.8);
      res = minMat(res, vec2(opSmoothUnion(s1, s2, 1.2), 2.0));

      vec3 pKey = rotZ(p - vec3(0.0, 0.0, 36.0 + bob), spin);
      float dKey = sdOctahedron(pKey, 13.5, 1.8);
      res = minMat(res, vec2(dKey, 3.0));

      float dHalo = sdTorus(p - vec3(0.0, 0.0, 21.0), vec2(10.5, 1.1));
      res = minMat(res, vec2(dHalo, 4.0));
    } else {
      vec3 pL = p - vec3(-2.2, 0.0, 24.0);
      float colL = sdRoundBox(pL, vec3(10.5, 10.5, 17.5), 2.0);
      float planeL = dot(p - vec3(0.0, 0.0, 25.0), normalize(vec3(0.68, 0.15, 0.72))) + 1.4;
      colL = opSmoothSub(colL, -planeL, 0.9);

      vec3 pR = rotY(p - vec3(3.2, 0.0, 21.0), 0.22);
      float colR = sdRoundBox(pR, vec3(9.8, 10.2, 15.0), 2.0);
      float planeR = dot(p - vec3(0.0, 0.0, 24.0), normalize(vec3(0.68, 0.15, 0.72))) - 1.4;
      colR = opSmoothSub(colR, planeR, 0.9);

      res = minMat(res, vec2(min(colL, colR), 2.0));
      float dCore = sdSphere(p - vec3(0.5, 0.0, 23.0), 5.0);
      res = minMat(res, vec2(dCore, 3.0));
    }
    return res;
  }

  if (theme == 1) {
    // ── THEME 1: FROSTED GLASS & INNER LIGHT (Optical Crystal Shell + Volumetric Core) ──
    float dPlinth = sdCappedCylinder(p - vec3(0.0, 0.0, 2.6), 19.0, 2.6, 1.5);
    vec2 res = vec2(dPlinth, 1.0);

    if (arch == 0) {
      float dShell = sdRoundBox(rotZ(p - vec3(0.0, 0.0, 28.0), 0.785398), vec3(11.5, 11.5, 22.0), 3.6);
      res = minMat(res, vec2(dShell, 2.0));
    } else if (arch == 1) {
      float dPed = sdCappedCylinder(p - vec3(0.0, 0.0, 8.5), 12.5, 4.0, 1.8);
      float dSphere = sdSphere(p - vec3(0.0, 0.0, 29.0 + bob), 14.8);
      res = minMat(res, vec2(min(dPed, dSphere), 2.0));
    } else if (arch == 2) {
      vec3 pCap = p - vec3(0.0, 0.0, 29.5);
      float dCap = sdCappedCylinder(pCap, 13.5, 23.5, 5.5);
      res = minMat(res, vec2(dCap, 2.0));
    } else if (arch == 3) {
      float dPed = sdCappedCylinder(p - vec3(0.0, 0.0, 8.0), 14.0, 3.5, 1.6);
      vec3 pGem = rotZ(p - vec3(0.0, 0.0, 33.0 + bob), spin * 0.8);
      float dGem = sdOctahedron(pGem, 16.5, 2.4);
      res = minMat(res, vec2(min(dPed, dGem), 2.0));
    } else {
      vec3 pShard = rotY(rotZ(p - vec3(0.0, 0.0, 22.0), 0.4), 0.28);
      float dShard = sdOctahedron(pShard, 15.0, 1.6);
      res = minMat(res, vec2(dShard, 2.0));
    }
    return res;
  }

  if (theme == 2) {
    // ── THEME 2: TABLETOP BOARD GAME PIECES (Lathed Lacquered Enamel, Walnut & Brass) ──
    float dWoodBase = sdCappedCylinder(p - vec3(0.0, 0.0, 3.2), 18.5, 3.2, 1.8);
    float dBrassRing = sdTorus(p - vec3(0.0, 0.0, 6.8), vec2(15.2, 1.8));
    vec2 res = minMat(vec2(dWoodBase, 1.0), vec2(dBrassRing, 4.0));

    if (arch == 0) {
      float c1 = sdCappedCylinder(p - vec3(0.0, 0.0, 11.5), 14.2, 3.8, 1.6);
      float c2 = sdCappedCylinder(p - vec3(1.4, -0.8, 19.5), 13.5, 3.8, 1.6);
      float c3 = sdCappedCylinder(p - vec3(-0.9, 1.1, 27.5), 12.8, 3.8, 1.6);
      float topCap = sdCappedCylinder(p - vec3(-0.9, 1.1, 32.0), 8.2, 1.2, 0.6);
      res = minMat(res, vec2(min(c1, min(c2, c3)), 3.0));
      res = minMat(res, vec2(topCap, 2.0));
    } else if (arch == 1) {
      float dStem = sdCappedCone(p - vec3(0.0, 0.0, 18.5), 11.5, 13.2, 5.8, 1.5);
      float dCollar = sdTorus(p - vec3(0.0, 0.0, 29.5), vec2(7.6, 1.7));
      float dHead = sdSphere(p - vec3(0.0, 0.0, 39.0), 9.4);
      res = minMat(res, vec2(opSmoothUnion(dStem, dHead, 2.2), 3.0));
      res = minMat(res, vec2(dCollar, 4.0));
    } else if (arch == 2) {
      float dBody = sdCappedCone(p - vec3(0.0, 0.0, 21.0), 14.0, 14.2, 11.2, 1.6);
      float dCrown = sdCappedCylinder(p - vec3(0.0, 0.0, 38.5), 13.2, 5.5, 1.5);
      float dInnerCup = sdCappedCylinder(p - vec3(0.0, 0.0, 42.5), 8.5, 4.0, 0.8);
      dCrown = opSmoothSub(dCrown, dInnerCup, 0.8);
      float slotX = sdRoundBox(p - vec3(0.0, 0.0, 43.0), vec3(3.2, 16.0, 3.2), 0.6);
      float slotY = sdRoundBox(p - vec3(0.0, 0.0, 43.0), vec3(16.0, 3.2, 3.2), 0.6);
      dCrown = opSmoothSub(dCrown, min(slotX, slotY), 0.6);
      res = minMat(res, vec2(opSmoothUnion(dBody, dCrown, 2.0), 3.0));
      float dBeacon = sdSphere(p - vec3(0.0, 0.0, 40.5), 5.5);
      res = minMat(res, vec2(dBeacon, 2.0));
    } else if (arch == 3) {
      float dStem = sdCappedCone(p - vec3(0.0, 0.0, 21.0), 14.0, 14.0, 6.8, 1.5);
      float dChalice = sdCappedCone(p - vec3(0.0, 0.0, 37.5), 6.5, 6.8, 12.2, 1.6);
      float dCollar = sdTorus(p - vec3(0.0, 0.0, 31.0), vec2(8.8, 1.8));
      float dOrb = sdSphere(p - vec3(0.0, 0.0, 48.0 + bob * 0.5), 5.2);
      res = minMat(res, vec2(opSmoothUnion(dStem, dChalice, 2.0), 3.0));
      res = minMat(res, vec2(min(dCollar, dOrb), 4.0));
    } else {
      vec3 pTilt = rotY(p - vec3(-2.0, 0.0, 14.5), 1.12);
      float dStem = sdCappedCone(pTilt, 10.5, 11.0, 5.0, 1.4);
      float dHead = sdSphere(p - vec3(11.5, 2.0, 11.5), 7.2);
      res = minMat(res, vec2(min(dStem, dHead), 3.0));
    }
    return res;
  }

  // ── THEME 3: TOPOGRAPHIC RELIEF & SURVEY MARKERS ──
  float t1 = sdCappedCylinder(p - vec3(0.0, 0.0, 2.6), 19.5, 2.6, 1.2);
  float t2 = sdCappedCylinder(p - vec3(0.8, -0.5, 7.2), 15.2, 2.4, 1.1);
  float t3 = sdCappedCylinder(p - vec3(1.4, -0.8, 11.4), 11.2, 2.2, 1.0);
  float dTerrace = min(t1, min(t2, t3));
  vec2 res = vec2(dTerrace, 1.0);

  vec3 pTop = p - vec3(1.4, -0.8, 13.6);
  if (arch == 0) {
    float dObelisk = sdCappedCone(pTop - vec3(0.0, 0.0, 15.0), 15.0, 6.8, 2.8, 1.0);
    float dApex = sdSphere(pTop - vec3(0.0, 0.0, 32.0), 3.6);
    res = minMat(res, vec2(dObelisk, 2.0));
    res = minMat(res, vec2(dApex, 3.0));
  } else if (arch == 1) {
    float s1 = sdSphere((pTop - vec3(0.0, 0.0, 5.2)) * vec3(0.82, 0.88, 1.35), 7.2);
    float s2 = sdSphere((pTop - vec3(-1.0, 0.6, 13.5)) * vec3(0.88, 0.85, 1.3), 5.8);
    float s3 = sdSphere((pTop - vec3(0.6, -0.4, 20.5)) * vec3(0.95, 0.95, 1.15), 4.2);
    res = minMat(res, vec2(min(s1, s2), 2.0));
    res = minMat(res, vec2(s3, 3.0));
  } else if (arch == 2) {
    float dMast = sdCappedCylinder(pTop - vec3(-4.0, 0.0, 16.5), 1.6, 16.5, 0.5);
    float dFlag = sdRoundBox(pTop - vec3(3.5, 0.0, 25.5), vec3(7.2, 1.5, 5.2), 1.0);
    res = minMat(res, vec2(dMast, 2.0));
    res = minMat(res, vec2(dFlag, 3.0));
  } else if (arch == 3) {
    float dTower = sdCappedCone(pTop - vec3(0.0, 0.0, 12.0), 12.0, 7.6, 5.2, 1.0);
    float dLantern = sdCappedCylinder(pTop - vec3(0.0, 0.0, 27.0), 5.6, 3.8, 0.8);
    float dRoof = sdCappedCone(pTop - vec3(0.0, 0.0, 33.0), 2.8, 6.8, 1.2, 0.8);
    res = minMat(res, vec2(min(dTower, dRoof), 2.0));
    res = minMat(res, vec2(dLantern, 3.0));
  } else {
    float dStub = sdCappedCylinder(pTop - vec3(-3.0, 0.0, 4.5), 4.2, 4.5, 0.8);
    vec3 pFall = rotY(pTop - vec3(5.5, 0.0, 6.0), 1.18);
    float dFall = sdCappedCone(pFall, 10.0, 4.0, 2.2, 0.8);
    res = minMat(res, vec2(dStub, 2.0));
    res = minMat(res, vec2(dFall, 3.0));
  }
  return res;
}

float mapGlassInnerCore(vec3 p, int arch, float time, float phase) {
  float bob = sin(time * 2.2 + phase) * 1.4;
  float spin = time * 0.85 + phase;
  if (arch == 0) {
    return sdCappedCylinder(p - vec3(0.0, 0.0, 27.0), 4.5, 13.5, 2.2);
  } else if (arch == 1) {
    return sdSphere(p - vec3(0.0, 0.0, 29.0 + bob), 6.8);
  } else if (arch == 2) {
    float w1 = sdCappedCylinder(p - vec3(0.0, 0.0, 18.0), 7.5, 2.0, 0.9);
    float w2 = sdCappedCylinder(p - vec3(0.0, 0.0, 29.0), 7.5, 2.0, 0.9);
    float w3 = sdCappedCylinder(p - vec3(0.0, 0.0, 40.0), 7.5, 2.0, 0.9);
    return min(w1, min(w2, w3));
  } else if (arch == 3) {
    return sdOctahedron(rotZ(p - vec3(0.0, 0.0, 33.0 + bob), -spin), 8.2, 1.2);
  } else {
    return sdSphere(p - vec3(0.0, 0.0, 19.0), 5.2);
  }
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
  return clamp(1.0 - 0.14 * occ, 0.18, 1.0);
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
  return clamp(res, 0.32, 1.0);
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
  float spotlightAlpha = isDimmed ? 0.25 : 1.0;

  vec3 ro = roWorld - nodeOrigin;

  vec3 oc = vec3(0.0, 0.0, 26.0) - ro;
  float tClosest = dot(oc, rd);
  vec3 perp = oc - tClosest * rd;
  float dist2 = dot(perp, perp);
  const float r2 = 44.0 * 44.0;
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
  float wrapDiff = clamp((dot(N, Lkey) + 0.35) / 1.35, 0.0, 1.0);
  float fillDiff = max(dot(N, Lfill), 0.0);
  float rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.8);
  float sha = calcSoftShadow(pos + N * 0.35, Lkey, u_themeCode, arch, u_time, v_animPhase);

  vec3 Hkey = normalize(Lkey + V);
  vec3 Hfill = normalize(Lfill + V);

  vec3 col = vec3(0.0);
  float alpha = 1.0;

  if (u_themeCode == 0) {
    // ── THEME 0: PLASTER MAQUETTE ──
    if (hitMat < 1.5) {
      vec3 albedo = vec3(0.15, 0.145, 0.14);
      float spec = pow(max(dot(N, Hkey), 0.0), 36.0) * 0.22;
      col = albedo * (0.38 + 0.55 * ndl * sha + 0.20 * fillDiff) * ao + vec3(spec);
    } else if (hitMat < 2.5) {
      vec3 warmGypsum = mix(vec3(0.89, 0.87, 0.83), vec3(0.98, 0.97, 0.94), clamp(pos.z / 48.0, 0.0, 1.0));
      vec3 keyCol = vec3(1.04, 0.99, 0.93);
      vec3 skyFill = vec3(0.76, 0.83, 0.94);
      float spec = pow(max(dot(N, Hkey), 0.0), 28.0) * 0.16;
      col = warmGypsum * (
        0.34 * skyFill +
        0.66 * keyCol * (0.45 * ndl * sha + 0.55 * wrapDiff) +
        0.18 * fillDiff
      ) * ao;
      float accentBounce = exp(-abs(pos.z - 10.0) * 0.11) * 0.18;
      col += statusCol * accentBounce * (1.0 + focusBoost * 0.5);
      col += vec3(spec * sha) + warmGypsum * rim * 0.18;
    } else if (hitMat < 3.5) {
      vec3 accentCol = (arch == 3) ? vec3(0.95, 0.75, 0.22) : statusCol;
      float spec = pow(max(dot(N, Hkey), 0.0), 48.0) * 0.45;
      col = accentCol * (0.72 + 0.55 * wrapDiff + focusBoost * 0.35) + vec3(spec) + accentCol * rim * 0.4;
    } else {
      vec3 gold = vec3(0.88, 0.72, 0.34);
      float spec = pow(max(dot(N, Hkey), 0.0), 64.0) * 0.65;
      col = gold * (0.45 + 0.65 * ndl) * ao + vec3(spec);
    }
  } else if (u_themeCode == 1) {
    // ── THEME 1: FROSTED GLASS & INNER LIGHT ──
    if (hitMat < 1.5) {
      vec3 plinthCol = vec3(0.06, 0.09, 0.15);
      float spec = pow(max(dot(N, Hkey), 0.0), 64.0) * 0.45;
      col = plinthCol * (0.45 + 0.55 * ndl) * ao + vec3(spec) + statusCol * 0.14;
    } else {
      vec3 refrDir = refract(rd, N, 1.0 / 1.46);
      if (length(refrDir) < 0.01) refrDir = rd;
      vec3 coreSamplePos1 = pos + refrDir * 6.5;
      vec3 coreSamplePos2 = pos + refrDir * 12.0;
      float dCore1 = mapGlassInnerCore(coreSamplePos1, arch, u_time, v_animPhase);
      float dCore2 = mapGlassInnerCore(coreSamplePos2, arch, u_time, v_animPhase);
      float dCore = min(dCore1, dCore2);

      vec3 coreHue = (arch == 3) ? mix(statusCol, vec3(1.0, 0.84, 0.35), 0.55) : statusCol;
      float coreTransmission = exp(-max(dCore, 0.0) * 0.19) * (0.95 + focusBoost * 0.35);
      float hotCore = smoothstep(3.5, -1.5, dCore) * 0.65;

      vec3 glassBody = mix(vec3(0.10, 0.16, 0.26), coreHue * 0.38, 0.55);
      float fresnel = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.4);
      float specKey = pow(max(dot(N, Hkey), 0.0), 96.0) * 0.85;
      float specFill = pow(max(dot(N, Hfill), 0.0), 48.0) * 0.32;

      col = glassBody * (0.55 + 0.45 * wrapDiff) * ao;
      col += coreHue * coreTransmission + vec3(1.0, 0.98, 0.95) * hotCore;
      col += mix(vec3(0.65, 0.88, 1.0), coreHue, 0.35) * fresnel * 0.72;
      col += vec3(specKey + specFill);
      alpha = clamp(0.88 + fresnel * 0.12 + hotCore * 0.12, 0.0, 1.0);
    }
  } else if (u_themeCode == 2) {
    // ── THEME 2: TABLETOP BOARD GAME PIECES ──
    if (hitMat < 1.5) {
      vec3 walnut = vec3(0.24, 0.145, 0.088);
      float spec = pow(max(dot(N, Hkey), 0.0), 42.0) * 0.32;
      col = walnut * (0.42 + 0.58 * ndl * sha + 0.18 * fillDiff) * ao + vec3(spec);
    } else if (hitMat > 3.5) {
      vec3 brass = vec3(0.88, 0.69, 0.30);
      float specBroad = pow(max(dot(N, Hkey), 0.0), 24.0) * 0.55;
      float specSharp = pow(max(dot(N, Hkey), 0.0), 96.0) * 0.75;
      col = brass * (0.38 + 0.68 * ndl * sha + 0.25 * fillDiff) * ao + brass * specBroad + vec3(specSharp);
    } else {
      vec3 enamel = (hitMat < 2.5)
        ? vec3(0.95, 0.91, 0.82)
        : mix(statusCol, statusCol * 0.85 + vec3(0.08, 0.06, 0.04), 0.2);
      float baseSpec = pow(max(dot(N, Hkey), 0.0), 28.0) * 0.25;
      float clearcoatSpec = pow(max(dot(N, Hkey), 0.0), 110.0) * 0.82;
      float fillCoat = pow(max(dot(N, Hfill), 0.0), 56.0) * 0.24;
      col = enamel * (0.36 + 0.58 * wrapDiff * sha + 0.20 * fillDiff) * ao;
      col += enamel * baseSpec + vec3(1.0, 0.98, 0.92) * (clearcoatSpec * sha + fillCoat);
      col += vec3(0.98, 0.90, 0.75) * rim * 0.22;
    }
  } else {
    // ── THEME 3: TOPOGRAPHIC RELIEF & SURVEY MARKERS ──
    if (hitMat < 1.5) {
      float stepIdx = clamp(floor(pos.z / 4.4), 0.0, 3.0);
      vec3 lowSlate = vec3(0.14, 0.22, 0.30);
      vec3 highSand = vec3(0.32, 0.44, 0.54);
      vec3 terraceCol = mix(lowSlate, highSand, stepIdx / 3.0);
      float ledgeLine = smoothstep(0.45, 0.0, abs(fract(pos.z / 4.4) - 0.92));
      terraceCol = mix(terraceCol, vec3(0.62, 0.82, 0.95), ledgeLine * 0.45);
      float spec = pow(max(dot(N, Hkey), 0.0), 24.0) * 0.16;
      col = terraceCol * (0.42 + 0.55 * ndl * sha + 0.20 * fillDiff) * ao + vec3(spec);
    } else if (hitMat < 2.5) {
      vec3 stone = vec3(0.88, 0.89, 0.91);
      float spec = pow(max(dot(N, Hkey), 0.0), 32.0) * 0.20;
      col = stone * (0.40 + 0.58 * wrapDiff * sha + 0.20 * fillDiff) * ao + vec3(spec) + stone * rim * 0.16;
    } else {
      float spec = pow(max(dot(N, Hkey), 0.0), 56.0) * 0.48;
      col = statusCol * (0.68 + 0.52 * wrapDiff + focusBoost * 0.35) + vec3(spec) + statusCol * rim * 0.35;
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
