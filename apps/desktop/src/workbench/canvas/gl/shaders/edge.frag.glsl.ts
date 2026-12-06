// Fragment shaders for instanced cubic Bezier edge strips (single-pass ribbon + aura + core + dashes)
// and instanced comet particles, chevrons, fork rings, and terminal discs (T2.2).

export const EDGE_STRIP_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in float v_t;
in float v_perpDist;
in float v_arcPos;
flat in vec3 v_startRgb;
flat in vec3 v_endRgb;
flat in vec3 v_fadeAlphas;
flat in vec3 v_widths;
flat in vec4 v_styleParams;
flat in vec2 v_extra;
flat in float v_colorHold;
flat in vec4 v_pulseParams;

uniform float u_zoom;
uniform float u_hdrOutput;

out vec4 fragColor;

// Start-to-end color mix at t (edgeColorMixAt in edgeStyling.ts): a stale or falsified color
// holds only near its own endpoint.
float colorMixAt(float t, float hold) {
  if (hold > 0.0) return smoothstep(0.0, hold, t);
  if (hold < 0.0) return smoothstep(1.0 + hold, 1.0, t);
  return t;
}

float sampleFadeAlpha(vec3 fadeAlphas, float t) {
  float ct = clamp(t, 0.0, 1.0);
  if (ct <= 0.5) {
    float u = ct * 2.0;
    float su = u * u * (3.0 - 2.0 * u);
    return mix(fadeAlphas.x, fadeAlphas.y, su);
  }
  float u = (ct - 0.5) * 2.0;
  float su = u * u * (3.0 - 2.0 * u);
  return mix(fadeAlphas.y, fadeAlphas.z, su);
}

void main() {
  float d = abs(v_perpDist);
  float aa = 0.75 / max(0.05, u_zoom);

  vec3 wireCol = mix(v_startRgb, v_endRgb, colorMixAt(clamp(v_t, 0.0, 1.0), v_colorHold));
  float fadeAlpha = sampleFadeAlpha(v_fadeAlphas, v_t);

  float coreHalf = 0.5 * v_widths.x;
  float auraHalf = 0.5 * v_widths.y;
  float ribbonHalf = 0.5 * v_widths.z;

  float auraAlpha = v_styleParams.x;
  float ribbonAlpha = v_styleParams.y;
  float dashPeriod = v_styleParams.z;
  float dashDuty = v_styleParams.w;
  float dashPhase = v_extra.x;
  float coreAlphaScale = v_extra.y;

  // Layer 0: Translucent ribbon band
  float aRibbon = 0.0;
  if (ribbonHalf > 0.02 && ribbonAlpha > 0.005) {
    float rMask = 1.0 - smoothstep(ribbonHalf - aa, ribbonHalf + aa, d);
    aRibbon = fadeAlpha * ribbonAlpha * rMask;
  }

  // Layer 1: Optical bloom halo (aura)
  float aAura = 0.0;
  if (auraHalf > 0.02 && auraAlpha > 0.005) {
    float aMask = 1.0 - smoothstep(auraHalf - aa, auraHalf + aa, d);
    float falloff = exp(-(d * d) / max(0.001, auraHalf * auraHalf * 0.65));
    aAura = fadeAlpha * auraAlpha * aMask * (0.45 + 0.55 * falloff);
  }

  // Layer 2: Crisp core wire (with optional dash pattern)
  float dashMask = 1.0;
  if (dashPeriod > 0.1 && dashDuty > 0.0) {
    float posInPeriod = mod(v_arcPos + dashPhase, dashPeriod);
    float onLen = dashPeriod * dashDuty;
    dashMask = 1.0 - smoothstep(onLen - aa, onLen + aa, posInPeriod);
  }
  float cMask = (1.0 - smoothstep(coreHalf - aa, coreHalf + aa, d)) * dashMask;
  float aCore = fadeAlpha * coreAlphaScale * cMask;

  // Composite premultiplied base layers (ribbon -> aura -> optical core filament)
  float outA = aRibbon + aAura * (1.0 - aRibbon);
  outA = outA + aCore * (1.0 - outA);

  // Optical glass core centerline highlight & HDR radiance reserved strictly for focused/highlighted chains
  float coreCenter = exp(-(d * d) / max(0.06, coreHalf * coreHalf * 0.72)) * cMask;
  float highlightGlow = smoothstep(0.62, 0.96, fadeAlpha);
  vec3 outRgb = mix(wireCol, vec3(0.99, 0.99, 0.97), 0.15 * coreCenter * highlightGlow);

  // Selective HDR radiance only on focused chains & marching packet overlays (zero bloom on resting hairlines)
  float hdrMult = 1.0;
  if (u_hdrOutput > 0.5) {
    bool isPacketOverlay = v_pulseParams.y < -0.5;
    if (isPacketOverlay) {
      hdrMult += 0.95 * cMask * clamp(coreAlphaScale, 0.0, 1.0);
    } else if (highlightGlow > 0.01) {
      hdrMult += 0.30 * highlightGlow * coreCenter;
    }
  }
  vec3 premulRgb = outRgb * hdrMult * outA;

  // Continuous liquid-fiber causal energy pulse travelling along the curve (PIT-26 constant velocity)
  float pulseAlpha = v_pulseParams.y;
  if (pulseAlpha > 0.01) {
    float ct = clamp(v_t, 0.0, 1.0);
    float distBehind = fract(v_pulseParams.x - ct + 1.0);
    float smoothT = ct * ct * (3.0 - 2.0 * ct);
    float pWeight = mix(v_pulseParams.z, v_pulseParams.w, smoothT);
    float endTuck = smoothstep(0.0, 0.045, ct) * smoothstep(1.0, 0.955, ct);
    // Tail smoothly tapers ~22% behind the head and wraps cleanly at head
    float wrapMask = smoothstep(0.0, 0.015, 1.0 - distBehind);
    float tailEnv = exp(-distBehind * 14.5) * wrapMask;
    float headEnv = exp(-distBehind * 62.0) * wrapMask;

    float pulseCoreR = max(coreHalf * 1.45, 0.85);
    float pulseAuraR = max(coreHalf * 3.4, 2.35);
    float crossCore = exp(-(d * d) / max(0.18, pulseCoreR * pulseCoreR));
    float crossAura = exp(-(d * d) / max(0.80, pulseAuraR * pulseAuraR));

    float energy = pWeight * endTuck * pulseAlpha;
    float pCoreA = clamp((tailEnv * 0.68 + headEnv * 0.96) * crossCore * energy, 0.0, 0.98);
    float pAuraA = clamp(tailEnv * 0.36 * crossAura * energy, 0.0, 0.72);
    float pTotalA = clamp(pCoreA + pAuraA * (1.0 - pCoreA), 0.0, 0.98);

    if (pTotalA > 0.002) {
      vec3 pulseCol = mix(wireCol, vec3(1.0, 0.992, 0.968), clamp(headEnv * 0.82 + 0.14, 0.0, 0.92));
      float pulseHdr = u_hdrOutput > 0.5 ? (1.0 + (headEnv * 1.55 + tailEnv * 0.55) * crossCore) : 1.0;
      // Source-over blend luminous liquid pulse cleanly above the wire
      premulRgb = pulseCol * pulseHdr * pTotalA + premulRgb * (1.0 - pTotalA);
      outA = pTotalA + outA * (1.0 - pTotalA);
    }
  }

  if (outA < 0.003) {
    discard;
  }
  fragColor = vec4(premulRgb, outA);
}
`;

export const EDGE_SPRITE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_localCoord;
flat in int v_kind;
flat in vec3 v_rgb;
flat in float v_alpha;
flat in float v_sizeWorld;
flat in float v_strokeWidth;
flat in float v_haloRadius;

uniform float u_zoom;
uniform float u_hdrOutput;

out vec4 fragColor;

float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(1e-5, dot(ba, ba)), 0.0, 1.0);
  return length(pa - ba * h);
}

void main() {
  if (v_alpha <= 0.01) {
    discard;
  }
  float aa = 0.75 / max(0.05, u_zoom);

  if (v_kind == 0) {
    // Comet head spark orb (continuous tail renders inside EDGE_STRIP_FRAGMENT_SHADER)
    float r = length(v_localCoord);
    float coreMask = 1.0 - smoothstep(v_sizeWorld - aa, v_sizeWorld + aa, r);
    float haloMask = 0.0;
    if (v_haloRadius > v_sizeWorld) {
      haloMask = (1.0 - smoothstep(v_haloRadius * 0.22, v_haloRadius, r)) * 0.38;
    }
    float totalA = clamp(v_alpha * max(coreMask, haloMask), 0.0, 1.0);
    if (totalA < 0.005) discard;
    float hdrGain = u_hdrOutput > 0.5 ? (1.0 + coreMask * 1.15 + haloMask * 0.45) : 1.0;
    fragColor = vec4(v_rgb * hdrGain * totalA, totalA);
    return;
  }

  if (v_kind == 1) {
    // Directional chevron at t = 0.82: two arms at +-0.48 rad behind tip at (0, 0)
    const float cosA = 0.8869949; // cos(0.48)
    const float sinA = 0.4617792; // sin(0.48)
    vec2 armTop = vec2(-cosA * v_sizeWorld, -sinA * v_sizeWorld);
    vec2 armBot = vec2(-cosA * v_sizeWorld, sinA * v_sizeWorld);
    float d = min(sdSegment(v_localCoord, vec2(0.0), armTop), sdSegment(v_localCoord, vec2(0.0), armBot));
    float halfW = 0.5 * v_strokeWidth;
    float mask = 1.0 - smoothstep(halfW - aa, halfW + aa, d);
    float outA = v_alpha * mask;
    if (outA < 0.005) discard;
    float markHdr = (u_hdrOutput > 0.5 && v_kind == 4) ? 1.38 : 1.0;
    fragColor = vec4(v_rgb * markHdr * outA, outA);
    return;
  }

  if (v_kind == 2) {
    // Fork origin ring (◎) at t = 0
    float r = length(v_localCoord);
    float dRing = abs(r - v_sizeWorld);
    float halfW = 0.5 * v_strokeWidth;
    float mask = 1.0 - smoothstep(halfW - aa, halfW + aa, dRing);
    float outA = v_alpha * mask;
    if (outA < 0.005) discard;
    fragColor = vec4(v_rgb * outA, outA);
    return;
  }

  if (v_kind == 4 || v_kind == 5) {
    // Relation marks near the target: falsifies cross (x) and supersedes bar across the wire
    float s = v_sizeWorld;
    float d = v_kind == 4
      ? min(
          sdSegment(v_localCoord, vec2(-0.7071 * s, -0.7071 * s), vec2(0.7071 * s, 0.7071 * s)),
          sdSegment(v_localCoord, vec2(-0.7071 * s, 0.7071 * s), vec2(0.7071 * s, -0.7071 * s))
        )
      : sdSegment(v_localCoord, vec2(0.0, -s), vec2(0.0, s));
    float halfW = 0.5 * v_strokeWidth;
    float mask = 1.0 - smoothstep(halfW - aa, halfW + aa, d);
    float outA = v_alpha * mask;
    if (outA < 0.005) discard;
    float markHdr = (u_hdrOutput > 0.5 && v_kind == 4) ? 1.38 : 1.0;
    fragColor = vec4(v_rgb * markHdr * outA, outA);
    return;
  }

  // kind == 3: Terminal disc at endpoint
  float r = length(v_localCoord);
  float mask = 1.0 - smoothstep(v_sizeWorld - aa, v_sizeWorld + aa, r);
  float outA = v_alpha * mask;
  if (outA < 0.005) discard;
  fragColor = vec4(v_rgb * outA, outA);
}
`;
