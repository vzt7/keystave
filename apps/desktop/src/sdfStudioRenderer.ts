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
// PASS 0: FULL-SCREEN GPU VOLUMETRIC ENVIRONMENT & CINEMATIC SKYBOX SHADER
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
uniform int u_themeCode; // 0: Deep Cosmos, 1: Celestial Sky, 2: Cyber Metropolis, 3: Monument Oasis
uniform float u_time;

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

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

const mat2 OCT_ROT = mat2(0.80, -0.60, 0.60, 0.80);

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * vnoise(p);
    p = OCT_ROT * p * 2.03 + vec2(17.3, 31.7);
    a *= 0.5;
  }
  return v;
}

float fbmRidge(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    float n = 1.0 - abs(vnoise(p) * 2.0 - 1.0);
    v += a * (n * n);
    p = OCT_ROT * p * 2.08 + vec2(11.4, 23.9);
    a *= 0.5;
  }
  return v;
}

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// Starfield layer with blackbody color temperature & optical Airy-disk cross spikes on hero stars
vec3 evalStarLayer(vec2 p, float scale, float density, float time, bool heroSpikes) {
  vec2 gv = fract(p * scale) - 0.5;
  vec2 id = floor(p * scale);
  vec2 rnd = hash22(id);
  if (rnd.x > density) return vec3(0.0);

  vec2 offset = (rnd - 0.5) * 0.72;
  vec2 d = gv - offset;
  float r = length(d);

  float twinkle = 0.68 + 0.32 * sin(time * (1.2 + rnd.y * 2.4) + rnd.x * 62.8);
  float core = exp(-r * r * 95.0);
  float halo = exp(-r * r * 14.0) * 0.28;
  float brightness = (core + halo) * twinkle;

  if (heroSpikes && rnd.y > 0.82) {
    float spikeX = exp(-abs(d.y) * 42.0) * exp(-abs(d.x) * 6.5);
    float spikeY = exp(-abs(d.x) * 42.0) * exp(-abs(d.y) * 6.5);
    brightness += (spikeX + spikeY) * 0.65 * twinkle;
  }

  // Realistic stellar chromatic temperature (O/B blue-white, A/F pure white, G/K golden-amber)
  vec3 starCol = mix(
    vec3(0.62, 0.84, 1.0),
    mix(vec3(0.98, 0.97, 1.0), vec3(1.0, 0.78, 0.46), smoothstep(0.45, 0.95, rnd.y)),
    smoothstep(0.0, 0.55, rnd.y)
  );
  return starCol * brightness * smoothstep(0.48, 0.05, r);
}

void main() {
  vec2 uv = gl_FragCoord.xy / max(u_viewport, vec2(1.0));
  float aspect = u_viewport.x / max(u_viewport.y, 1.0);
  vec2 centered = (uv - 0.5) * vec2(aspect, 1.0);

  // Subtle camera-parallaxed coordinates (locked smoothly to pan + camera orbit without tilt flicker)
  vec2 camShift = (u_pan / max(u_viewport, vec2(1.0))) * 0.14 + vec2(u_rightAxis.x * 0.08, u_depthAxis.z * 0.06);
  vec2 p = centered - camShift;

  vec3 col = vec3(0.02, 0.03, 0.06);

  if (u_themeCode == 0) {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Interstellar Volumetric Nebula & Relativistic Accretion Cinema) ──
    vec3 voidTop = vec3(0.012, 0.018, 0.045);
    vec3 voidMid = vec3(0.024, 0.038, 0.088);
    vec3 voidBot = vec3(0.014, 0.024, 0.058);
    col = mix(voidBot, mix(voidMid, voidTop, smoothstep(0.25, 1.0, uv.y)), smoothstep(0.0, 0.65, uv.y));

    // Tilted galactic ecliptic plane coordinates
    vec2 galP = OCT_ROT * (p * 1.45 + vec2(-0.12, 0.08));
    float galBand = exp(-galP.y * galP.y * 4.2);

    // Domain-warped multi-octave emission nebula (Carina / Orion Pillars of Creation texture)
    vec2 q = vec2(
      fbm(galP * 1.8 + vec2(0.0, u_time * 0.012)),
      fbm(galP * 1.8 + vec2(5.2, 1.3 - u_time * 0.010))
    );
    vec2 r = vec2(
      fbm(galP * 2.4 + 2.2 * q + vec2(1.7, 9.2)),
      fbm(galP * 2.4 + 2.2 * q + vec2(8.3, 2.8))
    );
    float nebDensity = fbm(galP * 2.1 + 1.8 * r);
    float ridge = fbmRidge(galP * 2.6 + q * 1.4);

    // Deep ionized oxygen/hydrogen teal-cobalt veil
    vec3 nebCyan = vec3(0.06, 0.44, 0.78);
    vec3 nebViolet = vec3(0.28, 0.14, 0.62);
    vec3 nebGold = vec3(0.98, 0.64, 0.24);

    float veilMask = smoothstep(0.22, 0.78, nebDensity) * (0.35 + 0.65 * galBand);
    col += mix(nebViolet, nebCyan, smoothstep(0.2, 0.8, q.x)) * veilMask * 0.46;

    // Warm golden-amber protostar core & ionized dust pillar rims
    float coreMask = smoothstep(0.42, 0.86, ridge * nebDensity) * galBand;
    col += nebGold * coreMask * 0.42;

    // Dark cosmic dust absorption lane along the galactic equator
    float darkLane = smoothstep(0.38, 0.68, fbm(galP * 3.4 - q)) * exp(-galP.y * galP.y * 14.0);
    col *= (1.0 - darkLane * 0.52);

    // Distant relativistic warm-gold horizon curvature glow (upper-left astral sun)
    vec2 sunPos = vec2(-0.48 * aspect, 0.34);
    float dSun = length(centered - sunPos);
    col += vec3(1.0, 0.78, 0.42) * exp(-dSun * 4.2) * 0.24;
    col += vec3(0.24, 0.68, 1.0) * exp(-dSun * 2.1) * 0.14;

    // 3-layer parallax physical starfield
    col += evalStarLayer(p + camShift * 0.2, 16.0, 0.18, u_time, true) * 0.95;
    col += evalStarLayer(p + camShift * 0.5 + vec2(3.7, 1.9), 34.0, 0.26, u_time, false) * 0.55;
    col += evalStarLayer(p + vec2(11.3, 7.1), 68.0, 0.32, u_time, false) * (0.25 + 0.35 * galBand);
  } else if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Makoto Shinkai / Studio Ghibli Golden-Hour Cloud Sea Cinema) ──
    // 1. Physical Rayleigh + Mie atmospheric sky scattering gradient
    vec3 skyZenith = vec3(0.045, 0.135, 0.32);
    vec3 skyMid = vec3(0.14, 0.38, 0.68);
    vec3 skyHorizon = vec3(0.94, 0.62, 0.42);
    vec3 skySubHorizon = vec3(0.22, 0.24, 0.44);

    float hGrad = smoothstep(0.18, 0.95, uv.y);
    col = mix(skyHorizon, mix(skyMid, skyZenith, pow(hGrad, 0.85)), smoothstep(0.18, 0.78, uv.y));
    col = mix(skySubHorizon, col, smoothstep(0.0, 0.28, uv.y));

    // 2. Blazing Golden-Hour Sun Corona & Volumetric Crepuscular God Rays (丁达尔体积光)
    vec2 sunPos = vec2(0.36 * aspect, 0.28);
    vec2 toSun = centered - sunPos;
    float sunDist = length(toSun);
    float sunAngle = atan(toSun.y, toSun.x);

    // Radial crepuscular light shafts modulated by cloud shadow noise
    float rayNoise = fbm(vec2(sunAngle * 4.5, sunDist * 1.6 - u_time * 0.04));
    float godRays = smoothstep(0.32, 0.78, rayNoise) * exp(-sunDist * 2.1) * smoothstep(-0.35, 0.45, uv.y);
    col += vec3(1.0, 0.82, 0.48) * godRays * 0.34;
    col += vec3(1.0, 0.88, 0.62) * exp(-sunDist * 3.8) * 0.42;
    col += vec3(1.0, 0.97, 0.88) * exp(-sunDist * 14.0) * 0.55;

    // 3. Multi-layered 3D Volumetric Cumulus Cloud Sea (云海) with Silver-Lining Forward Scattering
    vec2 wind = vec2(u_time * 0.012, 0.0);

    // Distant high-altitude sunlit cirrus wisps
    float cirrus = fbm(vec2(p.x * 2.2, p.y * 5.5) + wind * 0.6);
    float cirrusMask = smoothstep(0.48, 0.82, cirrus) * smoothstep(0.25, 0.85, uv.y);
    col = mix(col, vec3(1.0, 0.92, 0.80), cirrusMask * 0.24);

    // Mid-altitude billowing cumulus cloud bank across the horizon
    vec2 cloudUV1 = vec2(p.x * 1.65, (uv.y - 0.26) * 3.6) + wind;
    vec2 warp1 = vec2(fbm(cloudUV1 * 1.8), fbm(cloudUV1 * 1.8 + vec2(4.2, 1.9)));
    float nCloud1 = fbm(cloudUV1 + warp1 * 0.65);
    float heightEnvelope1 = smoothstep(0.68, 0.14, uv.y) * smoothstep(-0.05, 0.22, uv.y);
    float density1 = smoothstep(0.36, 0.72, nCloud1 * heightEnvelope1 * 1.55);

    if (density1 > 0.001) {
      // Vertical cloud self-shadowing + Henyey-Greenstein silver lining near the sun
      float nTop1 = fbm(cloudUV1 + vec2(0.0, 0.08) + warp1 * 0.65);
      float topLight1 = clamp((nCloud1 - nTop1) * 4.2 + 0.55, 0.0, 1.0);
      float silverLining1 = pow(clamp(1.0 - density1, 0.0, 1.0), 2.2) * exp(-sunDist * 2.4);

      vec3 cloudShadowCol = vec3(0.32, 0.36, 0.56);
      vec3 cloudUnderBounce = vec3(0.86, 0.52, 0.48);
      vec3 cloudSunlitCol = vec3(1.0, 0.96, 0.88);

      vec3 c1 = mix(cloudShadowCol, cloudSunlitCol, topLight1);
      c1 = mix(c1, cloudUnderBounce, (1.0 - topLight1) * 0.42);
      c1 += vec3(1.0, 0.90, 0.65) * silverLining1 * 0.85;
      col = mix(col, c1, density1 * 0.78);
    }

    // Foreground lower cloud sea abyss (below the floating islands)
    vec2 cloudUV2 = vec2(p.x * 1.25 + 3.1, (uv.y - 0.06) * 3.2) + wind * 1.35;
    float nCloud2 = fbm(cloudUV2 + vec2(fbm(cloudUV2 * 1.5), 0.0) * 0.55);
    float heightEnvelope2 = smoothstep(0.42, 0.02, uv.y);
    float density2 = smoothstep(0.34, 0.68, nCloud2 * heightEnvelope2 * 1.6);
    if (density2 > 0.001) {
      float nTop2 = fbm(cloudUV2 + vec2(0.0, 0.07));
      float topLight2 = clamp((nCloud2 - nTop2) * 3.8 + 0.48, 0.0, 1.0);
      vec3 c2 = mix(vec3(0.24, 0.30, 0.48), vec3(0.98, 0.88, 0.78), topLight2);
      col = mix(col, c2, density2 * 0.72);
    }
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Blade Runner 2049 Volumetric Neon Smog & Rain Megacity Abyss) ──
    vec3 nightTop = vec3(0.015, 0.022, 0.048);
    vec3 nightMid = vec3(0.028, 0.045, 0.088);
    vec3 nightAbyss = vec3(0.045, 0.025, 0.068);
    col = mix(nightAbyss, mix(nightMid, nightTop, smoothstep(0.3, 1.0, uv.y)), smoothstep(0.0, 0.5, uv.y));

    // Dual-tone volumetric neon smog (Electric Cyan left/horizon + Cyberpunk Magenta/Amber right)
    float smogNoise = fbm(p * 1.8 + vec2(u_time * 0.015, -u_time * 0.008));
    float cyanZone = exp(-length(centered - vec2(-0.35 * aspect, 0.12)) * 1.8);
    float magZone = exp(-length(centered - vec2(0.38 * aspect, -0.15)) * 1.8);
    float amberZone = exp(-length(centered - vec2(0.05 * aspect, -0.35)) * 2.2);

    col += vec3(0.0, 0.78, 0.96) * cyanZone * (0.14 + 0.18 * smogNoise);
    col += vec3(0.92, 0.14, 0.58) * magZone * (0.12 + 0.16 * smogNoise);
    col += vec3(0.98, 0.48, 0.12) * amberZone * (0.10 + 0.12 * smogNoise);

    // 2-Layer Procedural Brutalist Megacity Skyline & Window Matrix in the Abyss
    for (int layer = 0; layer < 2; layer++) {
      float fl = float(layer);
      float par = 0.04 + fl * 0.04;
      float colScale = 14.0 - fl * 4.0;
      float xCoord = (centered.x - camShift.x * par) * colScale;
      float bId = floor(xCoord);
      float bFract = fract(xCoord);
      vec2 bSeed = hash22(vec2(bId, fl * 19.7 + 3.1));

      float bHeight = (0.14 + bSeed.x * 0.28) * (1.0 - fl * 0.22);
      float roofY = bHeight;
      float gapMask = step(0.08, bFract) * step(bFract, 0.92);

      if (uv.y < roofY && gapMask > 0.5) {
        vec3 bSil = mix(vec3(0.02, 0.03, 0.065), vec3(0.012, 0.018, 0.04), fl);
        // Illuminated office/apartment window grid
        vec2 winUV = vec2(bFract * 8.0, (roofY - uv.y) * 58.0);
        vec2 winId = floor(winUV);
        vec2 winCell = fract(winUV);
        float winHash = hash21(winId + bSeed * 41.0);
        float winLit = step(0.66, winHash) * step(0.2, winCell.x) * step(winCell.x, 0.8) * step(0.25, winCell.y) * step(winCell.y, 0.75);
        float heightFade = smoothstep(0.0, roofY, uv.y);

        vec3 winCol = (bSeed.y > 0.62)
          ? vec3(0.0, 0.92, 1.0)
          : (bSeed.y > 0.28)
            ? vec3(1.0, 0.68, 0.24)
            : vec3(1.0, 0.18, 0.58);

        vec3 towerCol = bSil + winCol * winLit * heightFade * (0.28 - fl * 0.08);
        // Rooftop neon trim
        float roofTrim = smoothstep(0.004, 0.0, abs(uv.y - roofY));
        towerCol += winCol * roofTrim * 0.45;
        // Atmospheric fog blend over distant towers
        float fogAmt = 0.45 + fl * 0.22;
        col = mix(towerCol, col, fogAmt);
      }
    }

    // Vertical holographic searchlight beams piercing the smog
    float beam1 = exp(-pow((centered.x + 0.28 * aspect - centered.y * 0.22) * 7.5, 2.0)) * smoothstep(0.0, 0.85, uv.y);
    float beam2 = exp(-pow((centered.x - 0.34 * aspect + centered.y * 0.18) * 8.5, 2.0)) * smoothstep(0.0, 0.80, uv.y);
    col += vec3(0.0, 0.88, 1.0) * beam1 * 0.08;
    col += vec3(0.96, 0.20, 0.62) * beam2 * 0.07;

    // Subtle cinematic diagonal rain streaks
    vec2 rainUV = (centered * vec2(1.0, 0.22) + vec2( centered.y * 0.18, u_time * 0.55 )) * vec2(95.0, 18.0);
    float rain = smoothstep(0.965, 0.995, vnoise(rainUV));
    col += vec3(0.45, 0.82, 0.98) * rain * 0.045;
  } else {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Monument Valley / Journey Rose-Gold Twilight & Desert Dunes) ──
    vec3 duskZenith = vec3(0.075, 0.048, 0.155);
    vec3 duskMid = vec3(0.36, 0.16, 0.32);
    vec3 duskHorizon = vec3(0.95, 0.54, 0.36);
    vec3 duskGold = vec3(0.98, 0.76, 0.46);

    col = mix(duskHorizon, mix(duskMid, duskZenith, smoothstep(0.28, 0.96, uv.y)), smoothstep(0.16, 0.82, uv.y));

    // Sacred Desert Sun/Moon Halo & Golden-Hour Horizon Glow
    vec2 sunPos = vec2(0.0, 0.28);
    float sunDist = length(centered - sunPos);
    col += duskGold * exp(-sunDist * 3.2) * 0.36;
    col += vec3(1.0, 0.92, 0.72) * smoothstep(0.095, 0.082, sunDist) * 0.32;

    // Upper twilight starfield
    float starMask = smoothstep(0.45, 0.88, uv.y);
    col += evalStarLayer(p, 22.0, 0.16, u_time, true) * starMask * 0.75;

    // 3-Layer Procedural Sandstone Mesas & Wind-Swept Desert Dunes with Golden Aerial Perspective Mist
    float d1 = 0.26 + 0.055 * sin(p.x * 2.8 + 0.5) + 0.035 * fbmRidge(vec2(p.x * 2.2, 1.4));
    if (uv.y < d1) {
      float haze1 = exp(-(d1 - uv.y) * 9.0);
      vec3 mesa1 = mix(vec3(0.24, 0.12, 0.24), vec3(0.86, 0.48, 0.38), haze1 * 0.65);
      col = mix(col, mesa1, 0.88);
    }

    float d2 = 0.18 + 0.045 * (1.0 - abs(sin(p.x * 3.4 - 0.8))) + 0.022 * fbm(vec2(p.x * 3.5, 4.2));
    if (uv.y < d2) {
      float ridgeLit = smoothstep(-0.02, 0.02, cos(p.x * 3.4 - 0.8));
      vec3 duneLit = vec3(0.68, 0.34, 0.30);
      vec3 duneSha = vec3(0.18, 0.09, 0.19);
      vec3 duneCol = mix(duneSha, duneLit, ridgeLit * 0.65);
      float rim2 = exp(-(d2 - uv.y) * 28.0);
      duneCol += vec3(0.98, 0.72, 0.48) * rim2 * 0.35;
      col = mix(col, duneCol, 0.92);
    }

    // Serene Sunken Oasis Water-Mirror Horizon in the lowest foreground
    if (uv.y < 0.095) {
      float waterDepth = smoothstep(0.095, 0.0, uv.y);
      float ripple = sin(uv.y * 280.0 - u_time * 2.4 + fbm(p * 8.0) * 6.0) * 0.5 + 0.5;
      vec3 oasisWater = mix(vec3(0.08, 0.28, 0.34), vec3(0.05, 0.16, 0.24), waterDepth);
      oasisWater += vec3(0.96, 0.68, 0.46) * smoothstep(0.75, 1.0, ripple) * (1.0 - waterDepth) * 0.25;
      col = mix(col, oasisWater, smoothstep(0.095, 0.075, uv.y));
    }

    // Drifting golden desert starlight motes
    col += evalStarLayer(p - vec2(u_time * 0.015, u_time * 0.008), 18.0, 0.12, u_time * 1.5, false) * vec3(1.0, 0.82, 0.45) * 0.55;
  }

  // Tone mapping + subtle cinematic lens vignette + blue-noise dithering (eliminates 8-bit gradient banding)
  col = acesFilm(col);
  float vig = 1.0 - 0.26 * dot(centered * 0.75, centered * 0.75);
  col *= clamp(vig, 0.68, 1.0);

  float dither = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  fragColor = vec4(col + dither, 1.0);
}
`;

// ============================================================================
// PASS 1: SCULPTED 3D TERRITORY ISLANDS + GPU SDF PERIPHERAL PROPS + PBR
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
  vec3 c0 = vec3(a_bounds.x - pad, a_bounds.y - pad, -34.0);
  vec3 c1 = vec3(a_bounds.z + pad, a_bounds.y - pad, -34.0);
  vec3 c2 = vec3(a_bounds.z + pad, a_bounds.w + pad, -34.0);
  vec3 c3 = vec3(a_bounds.x - pad, a_bounds.w + pad, -34.0);
  vec3 c4 = vec3(a_bounds.x - pad, a_bounds.y - pad, 32.0);
  vec3 c5 = vec3(a_bounds.z + pad, a_bounds.y - pad, 32.0);
  vec3 c6 = vec3(a_bounds.z + pad, a_bounds.w + pad, 32.0);
  vec3 c7 = vec3(a_bounds.x - pad, a_bounds.w + pad, 32.0);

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

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm2(vec2 p) {
  float v = 0.5 * vnoise(p);
  p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.02 + vec2(13.1, 7.7);
  v += 0.25 * vnoise(p);
  p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.03 + vec2(5.3, 19.4);
  v += 0.125 * vnoise(p);
  return v / 0.875;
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

// GPU SDF Peripheral 3D Props anchored on the NE & SW corners of each territory island
vec2 mapCornerProps(vec3 p, vec2 center, vec2 halfSize, int theme, float time) {
  vec2 neCorner = center + vec2(halfSize.x - 32.0, -halfSize.y + 30.0);
  vec2 swCorner = center + vec2(-halfSize.x + 32.0, halfSize.y - 30.0);

  vec3 pNE = p - vec3(neCorner, 0.0);
  vec3 pSW = p - vec3(swCorner, 0.0);
  float bob = sin(time * 1.8 + center.x * 0.01) * 1.8;

  if (theme == 1) {
    // Celestial Sky: Fluffy 3D corner cloud banks + warm glowing sky lantern + carved sanctuary pillar
    float cNE = opSmoothUnion(
      sdSphere((pNE - vec3(0.0, 0.0, 4.5)) * vec3(1.0, 1.0, 1.4), 11.5),
      opSmoothUnion(
        sdSphere(pNE - vec3(-8.5, 3.0, 3.8), 7.2),
        sdSphere(pNE - vec3(8.5, -2.5, 4.0), 7.6),
        3.2
      ),
      3.2
    );
    float cSW = opSmoothUnion(
      sdSphere((pSW - vec3(0.0, 0.0, 4.0)) * vec3(1.0, 1.0, 1.4), 9.8),
      sdSphere(pSW - vec3(7.0, -3.0, 3.5), 6.8),
      3.0
    );
    float dClouds = min(cNE, cSW);
    float dLantern = sdRoundBox3D(pNE - vec3(0.0, 0.0, 17.5 + bob), vec3(3.4, 3.4, 4.6), 1.4);
    return (dLantern < dClouds) ? vec2(dLantern, 2.0) : vec2(dClouds, 1.0);
  } else if (theme == 2) {
    // Cyber Metropolis: Brutalist twin micro-skyscrapers on NE corner + glowing data pylon on SW corner
    float t1 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 11.0), vec3(6.8, 6.8, 11.0), 1.0);
    float t2 = sdRoundBox3D(pNE - vec3(-11.5, 4.0, 7.5), vec3(5.2, 5.2, 7.5), 0.9);
    float beacon = sdSphere(pNE - vec3(0.0, 0.0, 24.5 + bob * 0.5), 2.4);
    float swPylon = sdCappedCylinder(pSW - vec3(0.0, 0.0, 6.5), 3.6, 6.5);
    float dStruct = min(min(t1, t2), swPylon);
    return (beacon < dStruct) ? vec2(beacon, 2.0) : vec2(dStruct, 1.0);
  } else if (theme == 3) {
    // Monument Oasis: 3-tier stepped sandstone ziggurat on NE + sun orb + SW sanctuary pillar
    float z1 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 2.5), vec3(10.5, 10.5, 2.5), 1.0);
    float z2 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 6.5), vec3(7.2, 7.2, 2.2), 0.9);
    float z3 = sdRoundBox3D(pNE - vec3(0.0, 0.0, 10.2), vec3(4.2, 4.2, 2.0), 0.8);
    float swCol = sdRoundBox3D(pSW - vec3(0.0, 0.0, 6.0), vec3(4.5, 4.5, 6.0), 1.2);
    float dZigg = min(min(z1, min(z2, z3)), swCol);
    float sunOrb = sdSphere(pNE - vec3(0.0, 0.0, 16.5 + bob), 3.2);
    return (sunOrb < dZigg) ? vec2(sunOrb, 2.0) : vec2(dZigg, 1.0);
  } else {
    // Deep Cosmos: NE telemetry dish pedestal & orb + SW levitating astral crystal
    float baseNE = sdCappedCylinder(pNE - vec3(0.0, 0.0, 4.0), 7.5, 4.0);
    float orbNE = sdSphere(pNE - vec3(0.0, 0.0, 13.5 + bob), 4.2);
    float baseSW = sdCappedCylinder(pSW - vec3(0.0, 0.0, 2.5), 6.5, 2.5);
    float orbSW = sdSphere(pSW - vec3(0.0, 0.0, 10.5 - bob), 3.5);
    float dBase = min(baseNE, baseSW);
    float dOrb = min(orbNE, orbSW);
    return (dOrb < dBase) ? vec2(dOrb, 2.0) : vec2(dBase, 1.0);
  }
}

vec3 calcPropNormal(vec3 p, vec2 center, vec2 halfSize, int theme, float time) {
  const vec2 e = vec2(0.25, -0.25);
  return normalize(
    e.xyy * mapCornerProps(p + e.xyy, center, halfSize, theme, time).x +
    e.yyx * mapCornerProps(p + e.yyx, center, halfSize, theme, time).x +
    e.yxy * mapCornerProps(p + e.yxy, center, halfSize, theme, time).x +
    e.xxx * mapCornerProps(p + e.xxx, center, halfSize, theme, time).x
  );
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
  vec3 V = -rd;

  vec2 center = 0.5 * (v_bounds.xy + v_bounds.zw);
  vec2 halfSize = max(vec2(110.0, 80.0), 0.5 * (v_bounds.zw - v_bounds.xy));
  float cornerR = 18.0;
  float isPrinciple = v_meta.x;
  float focusAlpha = v_meta.y;

  float slopeZ = abs(raySlope.z) > 1e-4 ? raySlope.z : -1e-4;
  vec3 pTop = pPlane + raySlope * ((0.0 - pPlane.z) / slopeZ);
  vec3 pMid = pPlane + raySlope * ((-15.0 - pPlane.z) / slopeZ);
  vec3 pBot = pPlane + raySlope * ((-27.0 - pPlane.z) / slopeZ);

  // 0. Check if ray hits GPU SDF 3D Peripheral Corner Props sitting on the slab top (Z in [0, 26])
  vec2 neCorner = center + vec2(halfSize.x - 32.0, -halfSize.y + 30.0);
  vec2 swCorner = center + vec2(-halfSize.x + 32.0, halfSize.y - 30.0);
  float distCorner = min(length(pTop.xy - neCorner), length(pTop.xy - swCorner));

  if (distCorner < 28.0) {
    float tZero = (0.0 - pPlane.z) / slopeZ;
    float tHigh = (26.0 - pPlane.z) / slopeZ;
    float tStart = min(tZero, tHigh);
    float tEnd = max(tZero, tHigh);
    float t = tStart;
    for (int i = 0; i < 16; i++) {
      vec3 pRay = pPlane + raySlope * t;
      vec2 mp = mapCornerProps(pRay, center, halfSize, u_themeCode, u_time);
      if (mp.x < 0.12) {
        vec3 nProp = calcPropNormal(pRay, center, halfSize, u_themeCode, u_time);
        vec3 Lkey = normalize(vec3(-0.48, -0.56, 0.67));
        float ndlP = max(dot(nProp, Lkey), 0.0);
        float rimP = pow(clamp(1.0 - max(dot(nProp, V), 0.0), 0.0, 1.0), 2.4);
        vec3 pCol = vec3(0.8);
        if (u_themeCode == 1) {
          pCol = (mp.y > 1.5)
            ? vec3(1.0, 0.86, 0.42) * (1.15 + rimP * 0.6)
            : mix(vec3(0.76, 0.84, 0.95), vec3(1.0, 0.97, 0.92), 0.45 + 0.55 * ndlP) + vec3(1.0, 0.88, 0.65) * rimP * 0.35;
        } else if (u_themeCode == 2) {
          pCol = (mp.y > 1.5)
            ? vec3(0.0, 0.95, 1.0) * 1.25
            : vec3(0.08, 0.11, 0.20) * (0.5 + 0.5 * ndlP) + vec3(0.0, 0.92, 1.0) * rimP * 0.45;
        } else if (u_themeCode == 3) {
          pCol = (mp.y > 1.5)
            ? vec3(1.0, 0.82, 0.36) * 1.2
            : mix(vec3(0.54, 0.28, 0.30), vec3(0.94, 0.64, 0.48), 0.35 + 0.65 * ndlP) + vec3(1.0, 0.82, 0.60) * rimP * 0.3;
        } else {
          pCol = (mp.y > 1.5)
            ? vec3(0.32, 0.84, 1.0) * 1.25
            : vec3(0.16, 0.22, 0.36) * (0.45 + 0.55 * ndlP) + vec3(0.98, 0.78, 0.32) * rimP * 0.4;
        }
        pCol = acesToneMap(pCol);
        fragColor = vec4(pCol, 0.78 + focusAlpha * 0.22);
        return;
      }
      t += max(mp.x * 0.65, 0.08);
      if (t > tEnd) break;
    }
  }

  // 1. Analytical Multi-Tiered 3D Island Intersection (Upper Sanctuary Deck + Lower Sculpted Foundation)
  float dTop = sdRoundBox2D(pTop.xy - center, halfSize, cornerR);
  float dMid = sdRoundBox2D(pMid.xy - center, halfSize, cornerR);
  vec2 subHalf = halfSize - vec2(14.0);
  float dSubMid = sdRoundBox2D(pMid.xy - center, subHalf, max(6.0, cornerR - 6.0));
  float dSubBot = sdRoundBox2D(pBot.xy - center, subHalf - vec2(8.0), max(4.0, cornerR - 8.0));

  vec3 pos = pTop;
  vec3 N = vec3(0.0, 0.0, 1.0);
  float minD = min(min(dTop, dMid), dSubBot);
  bool hit = false;
  int tierHit = 0; // 0: upper top, 1: upper rim skirt, 2: lower foundation skirt

  if (dTop <= 0.0) {
    hit = true;
    tierHit = 0;
    pos = pTop;
    minD = dTop;
    float bevelMaskTop = smoothstep(-4.0, 0.0, dTop);
    if (bevelMaskTop > 0.001) {
      vec2 g2 = gradRoundBox2D(pTop.xy - center, halfSize, cornerR);
      N = normalize(vec3(g2 * bevelMaskTop * 0.85, 1.0));
    }
  } else if (dMid <= 0.0) {
    hit = true;
    tierHit = 1;
    float frac = clamp(dTop / max(0.001, dTop - dMid), 0.0, 1.0);
    float zHit = mix(0.0, -15.0, frac);
    pos = pPlane + raySlope * ((zHit - pPlane.z) / slopeZ);
    minD = dMid;
    vec2 g2 = gradRoundBox2D(pos.xy - center, halfSize, cornerR);
    float topBev = smoothstep(-3.2, 0.0, zHit) * 0.55;
    float botBev = smoothstep(-12.0, -15.0, zHit) * 0.40;
    N = normalize(vec3(g2, topBev - botBev));
  } else if (dSubMid <= 0.0 || dSubBot <= 0.0) {
    hit = true;
    tierHit = 2;
    float frac = clamp(dSubMid / max(0.001, dSubMid - dSubBot), 0.0, 1.0);
    float zHit = mix(-15.0, -27.0, frac);
    pos = pPlane + raySlope * ((zHit - pPlane.z) / slopeZ);
    minD = min(dSubMid, dSubBot);
    vec2 g2 = gradRoundBox2D(pos.xy - center, subHalf, max(6.0, cornerR - 6.0));
    N = normalize(vec3(g2, -0.38));
  }

  // Soft volumetric drop shadow / atmospheric halo below the island (Z = -32.0)
  if (!hit) {
    vec3 pFloor = pPlane + raySlope * ((-32.0 - pPlane.z) / slopeZ);
    float dShadow = sdRoundBox2D(pFloor.xy - (center + vec2(8.0, 10.0)), halfSize, cornerR);
    if (dShadow < 38.0) {
      float shadowAlpha = smoothstep(38.0, -10.0, dShadow) * (0.38 + focusAlpha * 0.28);
      vec3 shadowTint = (u_themeCode == 1)
        ? vec3(0.06, 0.14, 0.28)
        : (u_themeCode == 2)
          ? vec3(0.01, 0.02, 0.05)
          : (u_themeCode == 3)
            ? vec3(0.08, 0.04, 0.12)
            : vec3(0.01, 0.02, 0.06);
      fragColor = vec4(shadowTint, shadowAlpha);
      return;
    }
    discard;
  }

  // Procedural surface micro-normal perturbation for tactile realism
  float surfNoise = fbm2(pos.xy * 0.045);
  float surfNoiseX = fbm2((pos.xy + vec2(1.4, 0.0)) * 0.045);
  float surfNoiseY = fbm2((pos.xy + vec2(0.0, 1.4)) * 0.045);
  vec2 microGrad = vec2(surfNoiseX - surfNoise, surfNoiseY - surfNoise);

  vec3 baseCol = vec3(0.06, 0.09, 0.18);
  float roughness = 0.42;
  float metallic = 0.15;
  vec3 emissive = vec3(0.0);

  if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Carved Alabaster Terrace, Sun-Dappled Emerald Moss & Floating Cliff) ──
    float dInset = sdRoundBox2D(pos.xy - center, halfSize - vec2(15.0), max(4.0, cornerR - 8.0));
    if (tierHit == 0 && dInset < 0.0) {
      // Ghibli/Shinkai sun-dappled celadon-emerald sanctuary meadow with soft FBM moss texture
      N = normalize(N + vec3(microGrad * 0.22, 0.0));
      vec2 relLawn = (pos.xy - center) / max(halfSize, vec2(1.0));
      float dapple = smoothstep(0.28, 0.76, surfNoise);
      vec3 mossDark = isPrinciple > 0.5 ? vec3(0.08, 0.24, 0.26) : vec3(0.07, 0.21, 0.22);
      vec3 mossSunlit = isPrinciple > 0.5 ? vec3(0.16, 0.38, 0.36) : vec3(0.14, 0.35, 0.32);
      baseCol = mix(mossDark, mossSunlit, dapple) * (1.0 - 0.12 * dot(relLawn, relLawn));

      // Inlaid golden celestial sundial rings & carved jade curb
      float rCenter = length(pos.xy - center);
      float maxR = min(halfSize.x, halfSize.y);
      float sunDial = smoothstep(1.8, 0.0, abs(rCenter - maxR * 0.56));
      float innerRing = smoothstep(1.5, 0.0, abs(rCenter - maxR * 0.28));
      float goldBorder = smoothstep(2.0, 0.0, abs(dInset + 4.0));
      float goldMask = max(goldBorder * 0.68, max(sunDial * 0.32, innerRing * 0.24));
      baseCol = mix(baseCol, vec3(0.96, 0.80, 0.46), goldMask);
      roughness = mix(0.62, 0.22, goldMask);
      metallic = goldMask * 0.75;
    } else if (tierHit == 2) {
      // Lower sculpted floating island cliff & mist-wrapped root stone
      baseCol = mix(vec3(0.22, 0.28, 0.40), vec3(0.46, 0.48, 0.54), surfNoise);
      roughness = 0.72;
    } else {
      // Warm sunlit ivory-alabaster carved sanctuary rim
      N = normalize(N + vec3(microGrad * 0.14, 0.0));
      float hFactor = clamp((pos.z + 15.0) / 15.0, 0.0, 1.0);
      baseCol = mix(vec3(0.38, 0.44, 0.56), vec3(0.86, 0.80, 0.68), hFactor * 0.82);
      roughness = 0.34;
    }
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Rain-Slicked Wet Asphalt Plaza, Puddle Reflections & Neon Lanes) ──
    float dInset = sdRoundBox2D(pos.xy - center, halfSize - vec2(13.0), max(4.0, cornerR - 8.0));
    float puddleMask = smoothstep(0.52, 0.68, surfNoise);
    baseCol = isPrinciple > 0.5 ? vec3(0.055, 0.038, 0.105) : vec3(0.036, 0.042, 0.082);

    if (tierHit == 0) {
      // Rain-slicked asphalt micro-roughness (puddles are mirror-smooth, dry concrete has fine grain)
      N = normalize(N + vec3(microGrad * (1.0 - puddleMask * 0.85) * 0.18, 0.0));
      roughness = mix(0.48, 0.08, puddleMask);
      metallic = mix(0.25, 0.82, puddleMask);

      // Wet puddle sky-reflection tint (cyan/magenta neon smog reflected in puddles)
      vec3 puddleRefl = mix(vec3(0.0, 0.42, 0.58), vec3(0.48, 0.10, 0.38), smoothstep(-halfSize.x, halfSize.x, pos.x - center.x));
      baseCol = mix(baseCol, puddleRefl * 0.36, puddleMask * 0.65);

      // Recessed fiber-optic neon circuit lanes
      vec2 localXY = pos.xy - center;
      float laneX = smoothstep(1.1, 0.0, abs(fract(localXY.x / 72.0 + 0.5) - 0.5) * 72.0);
      float laneY = smoothstep(1.1, 0.0, abs(fract(localXY.y / 72.0 + 0.5) - 0.5) * 72.0);
      float circuitMask = max(laneX, laneY) * smoothstep(2.0, -8.0, dInset);
      vec3 neonLaneCol = isPrinciple > 0.5 ? vec3(1.0, 0.18, 0.58) : vec3(0.0, 0.92, 1.0);
      emissive += neonLaneCol * circuitMask * 0.28;

      float curbNeon = smoothstep(2.0, 0.0, abs(dInset + 2.0));
      float innerMagenta = smoothstep(1.8, 0.0, abs(dInset + 9.5));
      emissive += vec3(0.0, 0.94, 1.0) * curbNeon * 0.62;
      emissive += vec3(1.0, 0.18, 0.56) * innerMagenta * 0.38;
    } else {
      // Brushed dark-chrome cyber deck side armor with illuminated horizontal louvers
      float louver = smoothstep(0.35, 0.0, abs(fract(pos.z * 0.25) - 0.5));
      baseCol = vec3(0.03, 0.04, 0.075);
      emissive += (isPrinciple > 0.5 ? vec3(1.0, 0.2, 0.6) : vec3(0.0, 0.88, 1.0)) * louver * 0.16;
      roughness = 0.24;
      metallic = 0.72;
    }
  } else if (u_themeCode == 3) {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Terracotta Sandstone Courtyard & Caustic Turquoise Oasis Pool) ──
    float dPool = sdRoundBox2D(pos.xy - center, halfSize - vec2(22.0), max(4.0, cornerR - 10.0));
    if (tierHit == 0 && dPool < 0.0) {
      // Sunken Turquoise-Jade Reflecting Pool with animated underwater sun caustics (焦散光纹)
      float poolDepth = smoothstep(0.0, -32.0, dPool);
      vec2 waterUV = (pos.xy - center) * 0.055;
      float w1 = vnoise(waterUV + vec2(u_time * 0.45, u_time * 0.32));
      float w2 = vnoise(waterUV * 1.4 - vec2(u_time * 0.38, -u_time * 0.42));
      float caustic = smoothstep(0.58, 0.88, 1.0 - abs(w1 - w2) * 2.2);

      vec2 rippleGrad = vec2(w1 - 0.5, w2 - 0.5) * 0.12;
      N = normalize(vec3(rippleGrad, 1.0));

      baseCol = mix(vec3(0.12, 0.42, 0.46), vec3(0.05, 0.22, 0.29), poolDepth);
      baseCol += vec3(0.38, 0.96, 0.86) * caustic * 0.26 * (0.4 + 0.6 * poolDepth);

      // Stepped terracotta pool lip
      float stepLip = smoothstep(2.4, 0.0, abs(dPool + 2.5));
      baseCol = mix(baseCol, vec3(0.95, 0.68, 0.50), stepLip * 0.68);
      roughness = mix(0.10, 0.48, stepLip);
      metallic = 0.12;
    } else {
      // Warm sun-baked terracotta & rose-sandstone courtyard masonry
      N = normalize(N + vec3(microGrad * 0.20, 0.0));
      float hGrad = clamp((pos.z + 27.0) / 27.0, 0.0, 1.0);
      vec3 plumSha = vec3(0.24, 0.13, 0.21);
      vec3 terraMid = isPrinciple > 0.5 ? vec3(0.56, 0.30, 0.32) : vec3(0.48, 0.26, 0.29);
      vec3 sandTop = vec3(0.76, 0.46, 0.38);
      baseCol = mix(plumSha, mix(terraMid, sandTop, smoothstep(0.4, 1.0, hGrad)), hGrad);

      if (tierHit == 0) {
        float archInlay = smoothstep(1.6, 0.0, abs(sdRoundBox2D(pos.xy - center, halfSize - vec2(10.0), cornerR - 5.0)));
        baseCol = mix(baseCol, vec3(0.98, 0.76, 0.52), archInlay * 0.52);
      }
      roughness = 0.56;
      metallic = 0.08;
    }
  } else {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Brushed Titanium Spacecraft Hull & Golden Orrery Astrolabe Deck) ──
    N = normalize(N + vec3(microGrad * 0.12, 0.0));
    baseCol = isPrinciple > 0.5 ? vec3(0.082, 0.075, 0.175) : vec3(0.052, 0.078, 0.155);
    baseCol *= (0.90 + 0.20 * surfNoise);
    roughness = 0.28;
    metallic = 0.68;

    if (tierHit == 0) {
      vec2 localP = pos.xy - center;
      float r = length(localP);
      float maxR = min(halfSize.x, halfSize.y);
      float orbit1 = smoothstep(1.6, 0.0, abs(r - maxR * 0.42));
      float orbit2 = smoothstep(1.6, 0.0, abs(r - maxR * 0.76));
      float borderTrack = smoothstep(1.8, 0.0, abs(sdRoundBox2D(localP, halfSize - vec2(11.0), cornerR - 6.0)));

      emissive += vec3(0.22, 0.76, 1.0) * (orbit1 + borderTrack) * 0.38;
      emissive += vec3(1.0, 0.78, 0.30) * orbit2 * 0.36;
    } else if (tierHit == 2) {
      baseCol = vec3(0.032, 0.046, 0.095);
    }
  }

  // Analytic soft contact shadows + colored subsurface light pools from all nodes standing on this slab
  float contactOcclusion = 0.0;
  vec3 bounceGlow = vec3(0.0);
  if (N.z > 0.3) {
    for (int i = 0; i < 96; i++) {
      if (i >= u_nodeCount) break;
      vec3 np = u_nodePosType[i].xyz;
      vec2 shadowCenter = np.xy + vec2(4.0, 5.0);
      float dist2D = length(pos.xy - shadowCenter);
      float rawDist = length(pos.xy - np.xy);
      float umbra = exp(-dist2D * dist2D / (2.0 * 14.5 * 14.5)) * 0.56;
      float penumbra = exp(-dist2D * dist2D / (2.0 * 30.0 * 30.0)) * 0.28;
      contactOcclusion = max(contactOcclusion, umbra + penumbra);

      vec3 nCol = u_nodeColorFocus[i].rgb;
      float focusBoost = u_nodeColorFocus[i].w;
      float poolStrength = (u_themeCode == 2 ? 0.52 : 0.32) * (1.0 + focusBoost * 0.65);
      float pool = exp(-rawDist * rawDist / (2.0 * 29.0 * 29.0)) * poolStrength;
      if (focusBoost > 0.2) {
        float ring = smoothstep(2.2, 0.0, abs(rawDist - 30.0)) * focusBoost * 0.72;
        pool += ring;
      }
      bounceGlow += nCol * pool;
    }
  }

  // Theme-Specific 3-Point + Hemisphere Cinematic PBR Lighting
  vec3 Lkey = normalize(vec3(-0.48, -0.56, 0.67));
  vec3 Lfill = normalize(vec3(0.62, 0.35, 0.70));
  vec3 H = normalize(Lkey + V);

  float NdotL = max(dot(N, Lkey), 0.0);
  float NdotV = max(dot(N, V), 1e-4);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);
  float fill = max(dot(N, Lfill), 0.0);
  float rim = pow(clamp(1.0 - NdotV, 0.0, 1.0), 2.6);

  // Cook-Torrance GGX Microfacet Specular
  float a = max(0.06, roughness * roughness);
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 1e-4);
  vec3 F0 = mix(vec3(0.04), baseCol, metallic);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);
  float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
  float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
  vec3 specBRDF = (D * F * G) / max(4.0 * NdotV * max(NdotL, 0.15), 1e-3);

  vec3 keyLightCol = (u_themeCode == 1)
    ? vec3(1.0, 0.94, 0.80)
    : (u_themeCode == 2)
      ? vec3(0.68, 0.94, 1.0)
      : (u_themeCode == 3)
        ? vec3(1.0, 0.84, 0.66)
        : vec3(0.92, 0.96, 1.0);

  vec3 skyAmb = (u_themeCode == 1)
    ? vec3(0.45, 0.68, 0.95)
    : (u_themeCode == 2)
      ? vec3(0.08, 0.26, 0.42)
      : (u_themeCode == 3)
        ? vec3(0.56, 0.32, 0.48)
        : vec3(0.16, 0.28, 0.52);

  vec3 gndAmb = (u_themeCode == 1)
    ? vec3(0.82, 0.62, 0.48)
    : (u_themeCode == 2)
      ? vec3(0.32, 0.08, 0.26)
      : (u_themeCode == 3)
        ? vec3(0.68, 0.36, 0.26)
        : vec3(0.05, 0.07, 0.16);

  vec3 hemiAmb = mix(gndAmb, skyAmb, N.z * 0.5 + 0.5);

  float bevelMask = smoothstep(0.15, 0.85, N.z) * smoothstep(0.98, 0.62, N.z);
  vec3 bevelHighlight = (u_themeCode == 0)
    ? vec3(0.38, 0.78, 1.0) * bevelMask * 0.48
    : (u_themeCode == 1)
      ? vec3(1.0, 0.92, 0.72) * bevelMask * 0.46
      : (u_themeCode == 2)
        ? vec3(0.0, 0.95, 1.0) * bevelMask * 0.62
        : vec3(0.98, 0.72, 0.52) * bevelMask * 0.48;

  vec3 lit = baseCol * (hemiAmb * 0.68 + keyLightCol * NdotL * 0.58 + skyAmb * fill * 0.24);
  lit *= (1.0 - contactOcclusion * (u_themeCode == 2 ? 0.52 : 0.68));
  lit += specBRDF * keyLightCol * (0.45 + 0.55 * NdotL) * (1.0 - contactOcclusion * 0.55);
  lit += bounceGlow + emissive + bevelHighlight;

  // Cinematic back-rim light
  vec3 rimTint = (u_themeCode == 0)
    ? vec3(0.38, 0.76, 1.0)
    : (u_themeCode == 1)
      ? vec3(1.0, 0.86, 0.58)
      : (u_themeCode == 2)
        ? vec3(0.96, 0.20, 0.58)
        : vec3(1.0, 0.74, 0.48);
  lit += rimTint * rim * 0.32;

  lit = acesToneMap(lit);

  float edgeAA = smoothstep(1.2, -0.6, minD);
  float slabAlpha = (0.76 + focusAlpha * 0.22) * edgeAA;
  fragColor = vec4(lit, slabAlpha);
}
`;

// ============================================================================
// PASS 2: CINEMATIC PBR + SUBSURFACE SCATTERING 3D NODE SCULPTURES
// ============================================================================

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
  return clamp(1.0 - 0.14 * occ, 0.24, 1.0);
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

vec3 evalCookTorrancePBR(
  vec3 N,
  vec3 V,
  vec3 Lkey,
  vec3 Lfill,
  vec3 albedo,
  float roughness,
  float metallic,
  vec3 sssTint,
  float sssStrength,
  vec3 emissive,
  float ao,
  float sha,
  int theme
) {
  vec3 H = normalize(Lkey + V);
  float NdotL = max(dot(N, Lkey), 0.0);
  float NdotV = max(dot(N, V), 1e-4);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);
  float fillDiff = max(dot(N, Lfill), 0.0);
  float wrapDiff = clamp((dot(N, Lkey) + 0.42) / 1.42, 0.0, 1.0);
  float rim = pow(clamp(1.0 - NdotV, 0.0, 1.0), 2.5);

  // GGX Microfacet Specular
  float a = max(0.05, roughness * roughness);
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 1e-4);
  vec3 F0 = mix(vec3(0.045), albedo, metallic);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);
  float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
  float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
  vec3 spec = (D * F * G) / max(4.0 * NdotV * max(NdotL, 0.15), 1e-3);

  // Theme-Matched Key / Fill / Rim / Hemisphere Rig
  vec3 keyCol = (theme == 1)
    ? vec3(1.0, 0.93, 0.78)
    : (theme == 2)
      ? vec3(0.65, 0.95, 1.0)
      : (theme == 3)
        ? vec3(1.0, 0.84, 0.64)
        : vec3(0.95, 0.97, 1.0);

  vec3 skyCol = (theme == 1)
    ? vec3(0.42, 0.70, 0.98)
    : (theme == 2)
      ? vec3(0.10, 0.36, 0.56)
      : (theme == 3)
        ? vec3(0.58, 0.34, 0.52)
        : vec3(0.20, 0.38, 0.68);

  vec3 gndCol = (theme == 1)
    ? vec3(0.88, 0.68, 0.52)
    : (theme == 2)
      ? vec3(0.45, 0.10, 0.34)
      : (theme == 3)
        ? vec3(0.76, 0.42, 0.30)
        : vec3(0.08, 0.12, 0.26);

  vec3 rimCol = (theme == 1)
    ? vec3(1.0, 0.88, 0.58)
    : (theme == 2)
      ? vec3(0.25, 0.96, 1.0)
      : (theme == 3)
        ? vec3(1.0, 0.76, 0.50)
        : vec3(0.45, 0.82, 1.0);

  vec3 hemi = mix(gndCol, skyCol, N.z * 0.5 + 0.5);
  vec3 kD = (1.0 - F) * (1.0 - metallic * 0.75);

  // Subsurface scattering / transmissive wrap light (vital for clouds, jade, sandstone, and crystals)
  float backScatter = clamp(dot(-V, Lkey + N * 0.5), 0.0, 1.0);
  vec3 sss = sssTint * (pow(backScatter, 2.0) * 0.65 + wrapDiff * 0.35) * sssStrength;

  vec3 col = kD * albedo * (hemi * 0.62 + keyCol * wrapDiff * sha * 0.72 + skyCol * fillDiff * 0.28) * ao;
  col += spec * keyCol * (0.45 + 0.55 * NdotL * sha);
  col += sss * mix(0.65, 1.0, ao);
  col += rimCol * rim * (0.28 + metallic * 0.25);
  col += emissive;
  return col;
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

  // Soft outer optical bloom halo around active/focused sculptures
  if (!hit) {
    if (minD > 3.6) {
      discard;
    }
    float haloAlpha = exp(-minD * 1.15) * (0.22 + focusBoost * 0.38) * spotlightAlpha;
    vec3 haloCol = (arch == 3) ? vec3(1.0, 0.82, 0.34) : statusCol;
    fragColor = vec4(haloCol, haloAlpha);
    return;
  }

  vec3 pos = ro + rd * t;
  vec3 N = calcNormal(pos, u_themeCode, arch, u_time, v_animPhase);
  vec3 V = -rd;
  float ao = calcAO(pos, N, u_themeCode, arch, u_time, v_animPhase);

  vec3 Lkey = normalize(vec3(-0.52, -0.60, 0.61));
  vec3 Lfill = normalize(vec3(0.65, 0.28, 0.70));
  float sha = calcSoftShadow(pos + N * 0.35, Lkey, u_themeCode, arch, u_time, v_animPhase);
  float rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.5);

  vec3 albedo = vec3(0.5);
  float roughness = 0.35;
  float metallic = 0.1;
  vec3 sssTint = statusCol;
  float sssStrength = 0.15;
  vec3 emissive = vec3(0.0);

  if (u_themeCode == 0) {
    // ── THEME 0: DEEP COSMOS (宇宙星轨 · Spacecraft Titanium, Planetary Atmosphere Bands & Star Cores) ──
    if (hitMat < 1.5) {
      albedo = vec3(0.14, 0.19, 0.32);
      roughness = 0.26;
      metallic = 0.78;
      sssStrength = 0.05;
    } else if (hitMat < 2.5) {
      float latBand = sin(pos.z * 0.55 + pos.x * 0.15 + sin(pos.y * 0.25) * 1.2) * 0.5 + 0.5;
      albedo = mix(vec3(0.20, 0.34, 0.58), mix(vec3(0.78, 0.88, 0.98), statusCol, 0.48), latBand);
      roughness = 0.22;
      metallic = 0.35;
      sssTint = statusCol;
      sssStrength = 0.32;
    } else if (hitMat < 3.5) {
      vec3 starHue = (arch == 3) ? vec3(1.0, 0.80, 0.28) : statusCol;
      albedo = starHue;
      roughness = 0.14;
      metallic = 0.25;
      sssTint = vec3(1.0, 0.95, 0.85);
      sssStrength = 0.45;
      emissive = starHue * (0.52 + focusBoost * 0.45);
    } else {
      albedo = vec3(0.98, 0.78, 0.32);
      roughness = 0.16;
      metallic = 0.88;
      emissive = vec3(0.98, 0.74, 0.24) * 0.22;
    }
  } else if (u_themeCode == 1) {
    // ── THEME 1: CELESTIAL SKY (天空浮岛 · Subsurface Sunlit Clouds, Celadon Jade & Warm Alabaster) ──
    if (hitMat > 3.5) {
      // Volumetric cloud cushion with golden-hour subsurface scattering
      albedo = vec3(0.95, 0.96, 0.99);
      roughness = 0.65;
      metallic = 0.0;
      sssTint = vec3(1.0, 0.84, 0.58);
      sssStrength = 0.62;
    } else if (hitMat < 1.5) {
      // Translucent celadon-emerald jade roof / golden sanctuary ring
      albedo = (arch == 3) ? vec3(0.96, 0.78, 0.30) : mix(vec3(0.14, 0.60, 0.52), statusCol, 0.38);
      roughness = 0.18;
      metallic = (arch == 3) ? 0.82 : 0.15;
      sssTint = mix(vec3(0.28, 0.92, 0.76), statusCol, 0.4);
      sssStrength = (arch == 3) ? 0.15 : 0.48;
    } else if (hitMat < 2.5) {
      // Warm carved alabaster sanctuary stone & lotus petals
      albedo = mix(vec3(0.86, 0.80, 0.72), vec3(0.99, 0.96, 0.90), clamp(pos.z / 42.0, 0.0, 1.0));
      roughness = 0.38;
      metallic = 0.05;
      sssTint = vec3(1.0, 0.82, 0.64);
      sssStrength = 0.28;
    } else {
      // Radiant celestial pearl / sun-halo
      vec3 pearlHue = (arch == 3) ? vec3(1.0, 0.82, 0.32) : statusCol;
      albedo = pearlHue;
      roughness = 0.10;
      metallic = 0.20;
      sssTint = vec3(1.0, 0.96, 0.86);
      sssStrength = 0.52;
      emissive = pearlHue * (0.48 + focusBoost * 0.42);
    }
  } else if (u_themeCode == 2) {
    // ── THEME 2: CYBER METROPOLIS (赛博夜城 · Brushed Dark Chrome, Neon Windows & Holograms) ──
    if (hitMat < 1.5) {
      albedo = vec3(0.08, 0.10, 0.18);
      roughness = 0.22;
      metallic = 0.82;
    } else if (hitMat < 2.5) {
      albedo = vec3(0.12, 0.15, 0.26);
      roughness = 0.16;
      metallic = 0.78;
      float winBandZ = smoothstep(0.32, 0.0, abs(fract(pos.z * 0.22) - 0.5));
      float winSide = step(0.25, abs(N.x) + abs(N.y)) * step(10.0, pos.z);
      vec3 winHue = mix(vec3(0.0, 0.94, 1.0), statusCol, 0.55);
      emissive = winHue * winBandZ * winSide * (0.72 + focusBoost * 0.48);
    } else if (hitMat < 3.5) {
      vec3 neonCol = (arch == 3) ? vec3(1.0, 0.76, 0.14) : statusCol;
      albedo = neonCol;
      roughness = 0.10;
      metallic = 0.35;
      emissive = neonCol * (0.68 + focusBoost * 0.48);
    } else {
      vec3 holoMagenta = vec3(1.0, 0.18, 0.58);
      albedo = holoMagenta;
      roughness = 0.14;
      metallic = 0.40;
      emissive = holoMagenta * 0.58;
    }
  } else {
    // ── THEME 3: MONUMENT OASIS (纪念碑绿洲 · Warm Terracotta Sandstone, Glazed Oasis Ceramic & Sun Gold) ──
    if (hitMat < 1.5) {
      albedo = vec3(0.12, 0.52, 0.56);
      roughness = 0.16;
      metallic = 0.12;
      sssTint = vec3(0.24, 0.92, 0.84);
      sssStrength = 0.42;
    } else if (hitMat < 2.5) {
      albedo = mix(vec3(0.76, 0.42, 0.34), vec3(0.96, 0.68, 0.52), clamp(pos.z / 40.0, 0.0, 1.0));
      roughness = 0.52;
      metallic = 0.04;
      sssTint = vec3(0.98, 0.52, 0.38);
      sssStrength = 0.36;
    } else if (hitMat < 3.5) {
      vec3 domeCol = (arch == 3) ? vec3(0.98, 0.78, 0.28) : mix(statusCol, vec3(0.20, 0.86, 0.78), 0.36);
      albedo = domeCol;
      roughness = 0.18;
      metallic = (arch == 3) ? 0.78 : 0.22;
      sssTint = domeCol;
      sssStrength = 0.38;
      emissive = domeCol * (0.24 + focusBoost * 0.35);
    } else {
      albedo = vec3(0.98, 0.80, 0.32);
      roughness = 0.14;
      metallic = 0.82;
      emissive = vec3(1.0, 0.82, 0.36) * 0.32;
    }
  }

  vec3 col = evalCookTorrancePBR(
    N,
    V,
    Lkey,
    Lfill,
    albedo,
    roughness,
    metallic,
    sssTint,
    sssStrength,
    emissive,
    ao,
    sha,
    u_themeCode
  );

  if (focusBoost > 0.01) {
    col += statusCol * rim * focusBoost * 0.52;
  }

  col = acesToneMap(col);

  float edgeAA = smoothstep(1.15, -0.35, minD);
  fragColor = vec4(col, edgeAA * spotlightAlpha);
}
`;

export class KeystoneSdfStudioRenderer {
  private glCanvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private backdropProg: WebGLProgram | null = null;
  private slabProg: WebGLProgram | null = null;
  private nodeProg: WebGLProgram | null = null;
  private backdropVao: WebGLVertexArrayObject | null = null;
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

        const backdropProg = this.compileProgram(
          gl,
          BACKDROP_VERTEX_SHADER,
          BACKDROP_FRAGMENT_SHADER,
        );
        const slabProg = this.compileProgram(gl, SLAB_VERTEX_SHADER, SLAB_FRAGMENT_SHADER);
        const nodeProg = this.compileProgram(gl, NODE_VERTEX_SHADER, NODE_FRAGMENT_SHADER);
        if (!backdropProg || !slabProg || !nodeProg) return false;

        const quadVerts = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
        const quadBuf = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);

        const backdropVao = gl.createVertexArray()!;
        gl.bindVertexArray(backdropVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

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
        this.backdropProg = backdropProg;
        this.slabProg = slabProg;
        this.nodeProg = nodeProg;
        this.backdropVao = backdropVao;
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

  private resolveThemeCode(theme: string): number {
    return theme === "glass"
      ? 1
      : theme === "tabletop"
        ? 2
        : theme === "terrain"
          ? 3
          : 0;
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

  public renderBackdropPass(
    targetCtx: CanvasRenderingContext2D,
    scene: SdfStudioSceneInput,
  ): boolean {
    if (!this.ensureInitialized(scene.pixelWidth, scene.pixelHeight)) return false;
    const gl = this.gl!;
    const prog = this.backdropProg!;

    gl.viewport(0, 0, scene.pixelWidth, scene.pixelHeight);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);

    const themeCode = this.resolveThemeCode(scene.theme);
    this.bindCameraUniforms(gl, prog, scene, themeCode);

    gl.bindVertexArray(this.backdropVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.drawImage(this.glCanvas!, 0, 0);
    targetCtx.restore();
    return true;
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

    const themeCode = this.resolveThemeCode(scene.theme);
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

    const themeCode = this.resolveThemeCode(scene.theme);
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
