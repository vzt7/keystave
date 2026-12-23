// Vertex shaders for instanced cubic Bezier edge strips and instanced particle / chevron / ring sprites (T2.2).
import { EDGE_PARTICLE_SPEED } from "../../edgeStyling.ts";

export const EDGE_STRIP_VERTEX_SHADER = `#version 300 es
precision highp float;

// Per-vertex attributes: a_segSide.x = normalized segment index [0..1], a_segSide.y = side [-1, +1]
layout(location = 0) in vec2 a_segSide;

// Eight vec4 attributes. A negative length tags a world-space overview strip.
// a_ctrl01: (p0.x, p0.y, p1.x, p1.y) in canvas-world coords
layout(location = 1) in vec4 a_ctrl01;
// a_ctrl23: (p2.x, p2.y, p3.x, p3.y) in canvas-world coords
layout(location = 2) in vec4 a_ctrl23;
// a_startColor: (r, g, b, startAlpha)
layout(location = 3) in vec4 a_startColor;
// a_endColor: (r, g, b, endAlpha)
layout(location = 4) in vec4 a_endColor;
// a_widths: (coreWidth, auraWidth, ribbonWidth, midAlpha)
layout(location = 5) in vec4 a_widths;
// a_styleParams: (auraAlpha, ribbonAlpha, dashPeriod, dashDuty)
// Positive period and duty enable dashes, including packet overlays.
layout(location = 6) in vec4 a_styleParams;
// a_extraParams: (dashPhase, coreAlphaScale, approxLength, colorHold)
// colorHold: 0 = linear start-to-end color; h > 0 = change within the first h; h < 0 = within the last |h|
layout(location = 7) in vec4 a_extraParams;
// a_pulseParams: (phaseOffset, pulseAlpha, sourceParticleWeight, targetParticleWeight)
// pulseAlpha > 0 enables continuous liquid-fiber comet pulse inside the strip shader;
// pulseAlpha < 0 marks an HDR packet-stream overlay strip.
layout(location = 8) in vec4 a_pulseParams;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_time;

// Same camera as KeystaveCameraRig3D.projectPoint. The perspective
// coefficient is (1 - orthoBlend) / focalDistance.
uniform vec4 u_focus;
uniform vec3 u_right;
uniform vec3 u_down;
uniform vec3 u_depth;
uniform vec3 u_neutral;
uniform highp sampler2D u_endpoints;
vec4 fetchEndpoint(int index) {
  int width = textureSize(u_endpoints, 0).x;
  return texelFetch(u_endpoints, ivec2(index % width, index / width), 0);
}
uniform vec3 u_edgeStyle; // nearest depth, depth span, theme line width

vec2 projectRoof(vec3 p) {
  vec3 d = p - u_focus.xyz;
  float w = clamp(1.0 + dot(d, u_depth) * u_focus.w, 0.42, 2.2);
  return u_focus.xy + vec2(dot(d, u_right), dot(d, u_down)) / w;
}

// projectArchControls3D and smoothMinScalar in the CPU path.
float bendHeight(float y, float chord, float vertical) {
  float limit = chord - 12.0;
  float h = max(8.0 - abs(y - limit), 0.0) / 8.0;
  return mix(min(y, limit) - 2.0 * h * h, y, vertical);
}

// Mirror applyRestingEdgeColorRestraint and lerpHexColor, including
// the second smoothstep and 8-bit rounding of the original hex colors.
vec3 wireTint(vec3 rgb, float chroma, bool alert) {
  float retention = mix(alert ? 0.56 : 0.16, 1.0, chroma);
  if (retention >= 0.999) return rgb;
  vec3 tint = mix(u_neutral, rgb, smoothstep(0.0, 1.0, retention));
  return floor(tint * 255.0 + 0.5) / 255.0;
}

out float v_t;
out float v_perpDist;
out float v_arcPos;
flat out vec3 v_startRgb;
flat out vec3 v_endRgb;
flat out vec3 v_fadeAlphas;
flat out vec3 v_widths;
flat out vec4 v_styleParams;
flat out vec2 v_extra;
flat out float v_colorHold;
flat out vec4 v_pulseParams;

const float STRIP_PARTICLE_SPEED = ${EDGE_PARTICLE_SPEED.toFixed(4)};

vec2 evalBezier(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float u = 1.0 - t;
  float tt = t * t;
  float uu = u * u;
  return (uu * u) * p0 + (3.0 * uu * t) * p1 + (3.0 * u * tt) * p2 + (tt * t) * p3;
}

vec2 evalBezierDerivative(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float u = 1.0 - t;
  return 3.0 * u * u * (p1 - p0) + 6.0 * u * t * (p2 - p1) + 3.0 * t * t * (p3 - p2);
}

// 4-substep chord integral for geometrically uniform dashes/dots along curved Beziers
float evalArcLengthToT(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  vec2 prev = p0;
  float acc = 0.0;
  for (int i = 1; i <= 4; i++) {
    float s = t * (float(i) * 0.25);
    vec2 cur = evalBezier(p0, p1, p2, p3, s);
    acc += length(cur - prev);
    prev = cur;
  }
  return acc;
}

void main() {
  float t = clamp(a_segSide.x, 0.0, 1.0);
  float side = a_segSide.y;

  vec2 p0 = a_ctrl01.xy;
  vec2 p1 = a_ctrl01.zw;
  vec2 p2 = a_ctrl23.xy;
  vec2 p3 = a_ctrl23.zw;

  v_startRgb = a_startColor.rgb;
  v_endRgb = a_endColor.rgb;
  vec3 widths = a_widths.xyz;
  vec3 fade = vec3(a_startColor.a, a_widths.w, a_endColor.a);
  vec4 style = a_styleParams;
  vec4 pulse = a_pulseParams;
  if (a_extraParams.z < 0.0) {
    // Overview strips have no aura, ribbon or particles. Their spare lanes
    // carry the two world controls, base heights and highlight inputs.
    vec3 source = a_ctrl01.xyz;
    vec3 target = a_ctrl23.xyz;
    float highlight = a_widths.z;
    if (a_styleParams.z < 0.0) {
      vec4 s = fetchEndpoint(int(-1.0 - a_styleParams.z));
      vec4 d = fetchEndpoint(int(a_styleParams.w));
      source = s.xyz;
      target = d.xyz;
      // Match stepBackgroundProfile3D. CPU keeps the exact double-precision
      // rank for transparent ordering and interruptions of the transition.
      float incident = max(s.w, d.w);
      bool dim = a_ctrl01.x < 0.0;
      bool quiet = abs(a_ctrl01.x) > 1.5;
      // The rank already uses this light. Reuse its exact float32 value
      // so the tint and depth cutoffs agree during a reversal.
      float base = quiet ? (dim ? 0.14 : 0.24 + 0.12 * highlight) : (dim ? 0.24 : 0.42);
      float peak = min(1.0, base + highlight * (1.0 - base));
      float low = min(peak, (dim ? 0.16 : 0.34) * (quiet ? 0.62 : 1.0));
      vec2 weights = a_ctrl01.yz;
      vec2 taper = 1.0 - 0.24 * (max(weights.x, weights.y) - weights);
      fade.xz = max(vec2(low), peak * taper) * (0.36 + 0.64 * incident);
      fade.y = (fade.x * 0.5 + fade.z * 0.5) * (1.0 - 0.08 * abs(weights.x - weights.y));
      style.zw = vec2(0.0);
    }
    p0 = projectRoof(source);
    p3 = projectRoof(target);
    p1 = projectRoof(vec3(a_styleParams.xy, a_pulseParams.x));
    p2 = projectRoof(a_pulseParams.yzw);
    // Each tint code has a disjoint [2k, 2k + 1] interval for vertical bend.
    float tag = -1.0 - a_extraParams.z;
    int tintCode = int(tag * 0.5);
    float vertical = tag - float(tintCode * 2);
    p1.y = bendHeight(p1.y, mix(p0.y, p3.y, 0.33), vertical);
    p2.y = bendHeight(p2.y, mix(p0.y, p3.y, 0.67), vertical);
    vec3 midpoint = 0.5 * (vec3(source.xy, a_ctrl01.w) + vec3(target.xy, a_ctrl23.w));
    float depth = dot(midpoint - u_focus.xyz, u_depth);
    float farMix = clamp((depth - u_edgeStyle.x) / u_edgeStyle.y, 0.0, 1.0);
    if (tintCode > 0) {
      float chroma = smoothstep(0.24, 0.72, highlight);
      v_startRgb = wireTint(a_startColor.rgb, chroma, ((tintCode - 1) & 1) != 0);
      v_endRgb = wireTint(a_endColor.rgb, chroma, ((tintCode - 1) & 2) != 0);
    }
    float alpha = 1.0 - farMix * 0.16 * (1.0 - min(1.0, highlight * 2.2));
    if (highlight <= 0.42 && alpha < 0.995) fade *= alpha;
    widths = vec3((a_widths.x + highlight * 1.05) * u_edgeStyle.z * a_widths.y, 0.0, 0.0);
    style.xy = vec2(0.0);
    pulse = vec4(0.0);
  }

  vec2 pos = evalBezier(p0, p1, p2, p3, t);
  vec2 deriv = evalBezierDerivative(p0, p1, p2, p3, t);
  float dLen = length(deriv);
  vec2 dir = dLen > 1e-3 ? (deriv / dLen) : normalize(p3 - p0 + vec2(1e-4, 0.0));
  vec2 normal = vec2(-dir.y, dir.x);

  float pulseExtent = pulse.y > 0.01 ? max(widths.x * 4.0, 6.2) : 0.0;
  float maxWidth = max(pulseExtent, max(widths.x, max(widths.y, widths.z)));
  float aaMargin = 2.0 / max(0.05, u_zoom);
  float halfExtent = 0.5 * maxWidth + aaMargin;

  vec2 worldPos = pos + normal * (side * halfExtent);
  vec2 logicalScreen = u_pan + worldPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_t = t;
  v_perpDist = side * halfExtent;
  // Solid wires never sample the dash coordinate.
  v_arcPos = a_styleParams.z > 0.1 && a_styleParams.w > 0.0
    ? evalArcLengthToT(p0, p1, p2, p3, t) : 0.0;
  v_fadeAlphas = fade;
  v_widths = widths;
  v_styleParams = style;
  v_extra = a_extraParams.xy;
  v_colorHold = a_extraParams.w;
  // Exact PIT-26 constant-velocity phase (independent of selection/hover)
  float headPhase = fract(u_time * STRIP_PARTICLE_SPEED + pulse.x);
  v_pulseParams = vec4(headPhase, pulse.yzw);
}
`;

export const EDGE_SPRITE_VERTEX_SHADER = `#version 300 es
precision highp float;

// Unit quad [-1, +1]^2
layout(location = 0) in vec2 a_quad;

// Per-instance attributes (20 floats = 5 vec4 attributes)
// a_ctrl01: (p0.x, p0.y, p1.x, p1.y)
layout(location = 1) in vec4 a_ctrl01;
// a_ctrl23: (p2.x, p2.y, p3.x, p3.y)
layout(location = 2) in vec4 a_ctrl23;
// a_color0: (startR, startG, startB, baseAlpha)
layout(location = 3) in vec4 a_color0;
// a_color1: (endR, endG, endB, sourceParticleWeight)
layout(location = 4) in vec4 a_color1;
// a_spriteParams:
//   x = kind (0 = comet particle, 1 = chevron at t=0.82, 2 = fork ring at t=0, 3 = terminal disc,
//            4 = falsifies cross, 5 = supersedes bar; 1, 4 and 5 are oriented along the wire)
//   y = phaseOffset (for comet) or fixedT (for chevron/ring/disc)
//   z = radiusOrLen (world units)
//   w = encodedExtra (for comet: trailIdx + 4 * (quantizedTargetWeight + 128 * is3dMode);
//                     for chevron/ring: strokeWidth)
layout(location = 5) in vec4 a_spriteParams;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_time;

out vec2 v_localCoord;
flat out int v_kind;
flat out vec3 v_rgb;
flat out float v_alpha;
flat out float v_sizeWorld;
flat out float v_strokeWidth;
flat out float v_haloRadius;

const float PARTICLE_SPEED = ${EDGE_PARTICLE_SPEED.toFixed(4)};

vec2 evalBezier(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float u = 1.0 - t;
  float tt = t * t;
  float uu = u * u;
  return (uu * u) * p0 + (3.0 * uu * t) * p1 + (3.0 * u * tt) * p2 + (tt * t) * p3;
}

void main() {
  int kind = int(a_spriteParams.x + 0.5);
  vec2 p0 = a_ctrl01.xy;
  vec2 p1 = a_ctrl01.zw;
  vec2 p2 = a_ctrl23.xy;
  vec2 p3 = a_ctrl23.zw;

  float t = clamp(a_spriteParams.y, 0.0, 1.0);
  float baseAlpha = a_color0.a;
  float sWeight = a_color1.a;
  float sizeWorld = a_spriteParams.z;
  float extra = a_spriteParams.w;

  vec3 col = a_color0.rgb;
  float alpha = baseAlpha;
  // Comets use extra for packed trail data. Their core and halo define the full footprint.
  float strokeW = kind == 0 ? 0.0 : extra;
  float haloR = 0.0;

  if (kind == 0) {
    // Comet particle: exact PIT-26 phase formula shared with CPU edgeParticlePhaseAt(animTick, phaseOffset)
    int trailIdx = int(mod(extra, 4.0) + 0.5);
    float rem = floor(extra / 4.0);
    float tWeight = clamp(mod(rem, 128.0) / 100.0, 0.0, 1.0);
    float is3dMode = floor(rem / 128.0);

    float trailOff = float(trailIdx) * 0.026;
    float headPhase = fract(u_time * PARTICLE_SPEED + a_spriteParams.y);
    t = fract(headPhase - trailOff + 1.0);

    float smoothT = t * t * (3.0 - 2.0 * t);
    float pWeight = mix(sWeight, tWeight, smoothT);
    float falloff = trailIdx == 0 ? 1.0 : (trailIdx == 1 ? 0.52 : 0.24);
    alpha = baseAlpha * pWeight * falloff;

    vec3 sampleCol = mix(a_color0.rgb, a_color1.rgb, t);
    if (is3dMode > 0.5) {
      col = trailIdx == 0 ? vec3(0.98, 0.976, 0.96) : sampleCol;
    } else {
      col = sampleCol;
    }
    float weightScale = 0.65 + 0.35 * pWeight;
    sizeWorld = a_spriteParams.z * (1.0 - float(trailIdx) * 0.24) * weightScale;
    haloR = (is3dMode > 0.5 && trailIdx == 0) ? (sizeWorld * 2.05) : 0.0;
  } else if (kind == 1 || kind >= 4) {
    col = a_color1.rgb;
  }

  if (alpha <= 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_localCoord = vec2(0.0);
    v_kind = kind;
    v_rgb = col;
    v_alpha = 0.0;
    v_sizeWorld = 0.0;
    v_strokeWidth = 0.0;
    v_haloRadius = 0.0;
    return;
  }

  vec2 center = evalBezier(p0, p1, p2, p3, t);
  vec2 prevPos = evalBezier(p0, p1, p2, p3, max(0.0, t - 0.04));
  vec2 diff = center - prevPos;
  float diffLen = length(diff);
  vec2 dir = diffLen > 1e-4 ? (diff / diffLen) : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);

  float quadExtent = max(sizeWorld, haloR) + strokeW + 2.0 / max(0.05, u_zoom);
  vec2 localWorld = a_quad * quadExtent;
  vec2 worldPos = (kind == 1 || kind >= 4)
    ? center + dir * localWorld.x + normal * localWorld.y
    : center + localWorld;

  vec2 logicalScreen = u_pan + worldPos * u_zoom;
  vec2 physPos = logicalScreen * u_dpr;
  vec2 ndc = vec2(
    (physPos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (physPos.y / u_viewport.y) * 2.0
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localCoord = localWorld;
  v_kind = kind;
  v_rgb = col;
  v_alpha = alpha;
  v_sizeWorld = sizeWorld;
  v_strokeWidth = strokeW;
  v_haloRadius = haloR;
}
`;
