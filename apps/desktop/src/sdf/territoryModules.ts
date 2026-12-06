// Built-in `territory3d` modules: five distinct architectural plinth shaders (`sdfStudioRenderer.ts` pass 1)
// with per-theme tactile micro-surfaces, zoom-safe `fwidth` anti-aliasing, and exact premultiplied alpha.
import type { SdfTerritoryModule } from "./styleTypes.ts";

// Shared architectural plinth composition footer: combines surface albedo, oriented sidewall, outer chamfer,
// calibrated deck opacity, and grounded contact shadow into the premultiplied-ready (unmultiplied rgb, a) output.
const PLINTH_FINISH = `
  topAlbedo *= (1.0 - nodeAO * topMask);
  vec3 slabColor = topAlbedo * topMask + mix(sideChassisAlbedo, rimHighlightCol, 0.22 + perimFlow * 0.18) * sideMask;
  slabColor += rimHighlightCol * outerChamfer * (0.34 + focusAlpha * 0.38 + perimFlow * 0.26);

  float baseDeckOpacity = style.deckOpacity;
  float deckAlpha = clamp(baseDeckOpacity * 0.78 + focusAlpha * 0.24, 0.0, 0.78) * topMask;
  float edgeAlpha = (0.64 + focusAlpha * 0.26) * sideMask;
  float borderAlpha = outerChamfer * (0.36 + focusAlpha * 0.38);
  float bodyAlpha = clamp(deckAlpha + edgeAlpha + borderAlpha, 0.0, 0.86);

  vec3 shadowTint = vec3(0.006, 0.010, 0.022);
  float finalAlpha = clamp(bodyAlpha + shadowAlpha * 1.15, 0.0, 0.86);
  vec3 finalRgb = mix(shadowTint, slabColor, clamp(bodyAlpha / max(finalAlpha, 1e-4), 0.0, 1.0));
  return vec4(finalRgb, finalAlpha);`;

// 1. Indigo (深空星图 Cosmos): micro-crystalline optical glass deck with celestial astrolabe calibration rings,
//    etched crosshair fiducials, and a crisp inner optical bevel hairline.
const INDIGO_PLINTH_GLSL = `vec4 KS_FN(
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
  vec3 topAlbedo = isPrinciple > 0.5 ? style.topPrinciple : style.top;
  vec3 sideChassisAlbedo = style.side;
  vec3 rimHighlightCol = isPrinciple > 0.5 ? style.rimPrinciple : style.rim;

  vec2 rel = pTop.xy - center;
  float r = length(rel);
  float wPat = style.patternWeight;

  // Concentric astrolabe range rings + 45-deg azimuth hairline spokes inside the territory glass
  float ringSpacing = 96.0;
  float ringDist = abs(fract(r / ringSpacing + 0.5) - 0.5) * ringSpacing;
  float astrolabeRing = aaLine(ringDist, 0.15) * smoothstep(24.0, 56.0, r) * smoothstep(-2.0, -14.0, dTop);
  float azimuthCross = max(aaLine(rel.x, 0.08), aaLine(rel.y, 0.08)) * smoothstep(-2.0, -16.0, dTop);
  float innerOpticalBevel = aaLine(dTop + 5.5, 0.22) * topMask;

  // Fine frosted micro-crystalline optical sparkle attenuated safely by screen derivative
  float pxScale = clamp(length(fwidth(pTop.xy)), 0.25, 12.0);
  float crystalFade = 1.0 - smoothstep(1.8, 5.5, pxScale);
  float crystal = (hash21(floor(pTop.xy * 0.45)) - 0.5) * 0.012 * crystalFade;

  topAlbedo += vec3(crystal) * (0.6 + wPat);
  topAlbedo += rimHighlightCol * (
    seam * 0.013 +
    fiducialCross * 0.085 * cellBreathe +
    astrolabeRing * 0.042 +
    azimuthCross * 0.018 +
    innerOpticalBevel * (0.095 + focusAlpha * 0.11)
  ) * wPat;
${PLINTH_FINISH}
}`;

// 2. Slate (等高线图 Contour Map): terraced topographic basalt with continuous anti-aliased cartographic
//    elevation contours, subtle mineral slate grain, and precision surveyor corner bracket framing.
const SLATE_PLINTH_GLSL = `vec4 KS_FN(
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
  vec3 topAlbedo = isPrinciple > 0.5 ? style.topPrinciple : style.top;
  vec3 sideChassisAlbedo = style.side;
  vec3 rimHighlightCol = isPrinciple > 0.5 ? style.rimPrinciple : style.rim;

  vec2 q = pTop.xy * 0.011;
  float wPat = style.patternWeight;

  // Smooth multi-harmonic elevation field producing organic topographic contours across the basalt terrace
  float elev = sin(q.x * 1.4 + sin(q.y * 1.15) * 0.85) * 0.55
             + cos(q.y * 1.25 - cos(q.x * 0.9) * 0.7) * 0.45
             + sin((q.x + q.y) * 0.65) * 0.25;
  float contourFreq = 4.6;
  float elevScaled = elev * contourFreq;
  float contourDist = abs(fract(elevScaled + 0.5) - 0.5) / max(fwidth(elevScaled), 0.015);
  float minorContour = (1.0 - smoothstep(0.45, 1.35, contourDist)) * smoothstep(-1.5, -10.0, dTop);

  // Every 3rd contour is a bolder index contour; terraced shading gives subtle stepped relief
  float indexScaled = elevScaled / 3.0;
  float indexDist = abs(fract(indexScaled + 0.5) - 0.5) / max(fwidth(indexScaled), 0.015);
  float indexContour = (1.0 - smoothstep(0.55, 1.55, indexDist)) * smoothstep(-1.5, -10.0, dTop);
  float terraceShade = (fract(elevScaled) - 0.5) * 0.012 * smoothstep(-1.5, -12.0, dTop);

  float surveyorFrame = aaLine(dTop + 8.0, 0.20) * topMask;
  float pxScale = clamp(length(fwidth(pTop.xy)), 0.25, 12.0);
  float grain = (hash21(floor(pTop.xy * 0.35)) - 0.5) * 0.011 * (1.0 - smoothstep(2.0, 6.0, pxScale));

  topAlbedo += vec3(terraceShade + grain) * (0.7 + wPat * 0.8);
  topAlbedo += rimHighlightCol * (
    minorContour * 0.048 +
    indexContour * 0.088 +
    fiducialCross * 0.065 * cellBreathe +
    surveyorFrame * (0.068 + focusAlpha * 0.085)
  ) * wPat;
${PLINTH_FINISH}
}`;

// 3. Carbon (赛博夜城 Metropolis): 45-degree woven twill carbon fiber (fwidth-clamped mip fade for zero moire)
//    with precision chamfered PCB perimeter bus rail and copper/violet micro-via intersections.
const CARBON_PLINTH_GLSL = `vec4 KS_FN(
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
  vec3 topAlbedo = isPrinciple > 0.5 ? style.topPrinciple : style.top;
  vec3 sideChassisAlbedo = style.side;
  vec3 rimHighlightCol = isPrinciple > 0.5 ? style.rimPrinciple : style.rim;

  float wPat = style.patternWeight;
  // 2x2 diagonal twill carbon-fiber weave, faded cleanly before Nyquist frequency so zooming out stays silky
  float pxScale = clamp(length(fwidth(pTop.xy)), 0.25, 12.0);
  float weaveFade = 1.0 - smoothstep(1.2, 3.6, pxScale);
  vec2 rotP = vec2(pTop.x + pTop.y, pTop.x - pTop.y) * 0.14;
  vec2 cell = floor(rotP);
  vec2 f = fract(rotP);
  float parity = mod(cell.x + cell.y, 2.0);
  float strand = parity < 0.5
    ? sin(f.x * 3.14159) * (0.55 + 0.45 * f.y)
    : sin(f.y * 3.14159) * (0.55 + 0.45 * (1.0 - f.x));
  float twill = (strand - 0.48) * 0.022 * weaveFade;

  // Dual recessed PCB bus rails + precision via dots at 56px grid intersections
  float innerBusA = aaLine(dTop + 6.0, 0.28) * topMask;
  float innerBusB = aaLine(dTop + 10.5, 0.15) * topMask;
  vec2 tileLocal = abs(fract(pTop.xy / 56.0 + 0.5) - 0.5) * 56.0;
  float viaDot = (1.0 - smoothstep(1.3, 2.3, length(tileLocal))) * smoothstep(-4.0, -14.0, dTop);

  topAlbedo += vec3(twill) * (0.85 + wPat * 0.6);
  topAlbedo += rimHighlightCol * (
    seam * 0.022 +
    viaDot * 0.095 * (0.55 + cellBreathe) +
    innerBusA * (0.11 + focusAlpha * 0.14) +
    innerBusB * 0.055
  ) * wPat;
${PLINTH_FINISH}
}`;

// 4. Sandstone (纪念碑绿洲 Monument Oasis): honed travertine limestone running-bond ashlar pavers,
//    warm sedimentary micro-veining, and an inlaid oasis-jade architectural courtyard frame.
const SANDSTONE_PLINTH_GLSL = `vec4 KS_FN(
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
  vec3 topAlbedo = isPrinciple > 0.5 ? style.topPrinciple : style.top;
  vec3 sideChassisAlbedo = style.side;
  vec3 rimHighlightCol = isPrinciple > 0.5 ? style.rimPrinciple : style.rim;

  float wPat = style.patternWeight;
  // Running-bond travertine stone courses (76x44 world units) with subtle per-tile tonal variation
  vec2 stoneSize = vec2(76.0, 44.0);
  float rowIdx = floor(pTop.y / stoneSize.y);
  float rowShift = mod(rowIdx, 2.0) * 0.5;
  vec2 stoneUv = vec2(pTop.x / stoneSize.x + rowShift, pTop.y / stoneSize.y);
  vec2 stoneId = floor(stoneUv);
  vec2 stoneFrac = abs(fract(stoneUv + 0.5) - 0.5) * stoneSize;
  float mortar = max(aaLine(stoneFrac.x, 0.25), aaLine(stoneFrac.y, 0.25)) * smoothstep(-2.0, -10.0, dTop);
  float tileTone = (hash21(stoneId) - 0.5) * 0.015;

  // Soft sedimentary sandstone strata veins + micro-pore speckle
  float vein = sin(pTop.y * 0.045 + sin(pTop.x * 0.018) * 1.4) * 0.008;
  float pxScale = clamp(length(fwidth(pTop.xy)), 0.25, 12.0);
  float pore = (hash21(floor(pTop.xy * 0.42)) - 0.5) * 0.012 * (1.0 - smoothstep(2.0, 6.0, pxScale));

  // Inlaid architectural courtyard jade/ivory channel set 9px inside the bevelled perimeter
  float inlayChannel = aaLine(dTop + 9.0, 0.34) * topMask;
  float innerLip = aaLine(dTop + 4.5, 0.14) * topMask;

  topAlbedo += vec3(tileTone + vein + pore) * (0.85 + wPat * 0.6);
  topAlbedo -= vec3(0.014, 0.012, 0.010) * mortar * (0.65 + wPat * 0.6);
  topAlbedo += rimHighlightCol * (
    inlayChannel * (0.125 + focusAlpha * 0.14) +
    innerLip * 0.048 +
    fiducialCross * 0.055 * cellBreathe
  ) * wPat;
${PLINTH_FINISH}
}`;

// 5. Graphite (石墨工作台 Obsidian Studio): precision CNC bead-blasted & brushed anodized aluminum,
//    horizontal anisotropic micro-brush streaks, and a minimalist milled double-chamfer perimeter.
const GRAPHITE_PLINTH_GLSL = `vec4 KS_FN(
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
  vec3 topAlbedo = isPrinciple > 0.5 ? style.topPrinciple : style.top;
  vec3 sideChassisAlbedo = style.side;
  vec3 rimHighlightCol = isPrinciple > 0.5 ? style.rimPrinciple : style.rim;

  float wPat = style.patternWeight;
  // Anisotropic brushed aluminum streaks along X axis (fwidth-clamped so zoom-outs stay completely smooth)
  float pxScale = clamp(length(fwidth(pTop.xy)), 0.25, 12.0);
  float brushFade = 1.0 - smoothstep(1.6, 5.2, pxScale);
  float brushLine = (hash21(vec2(floor(pTop.x * 0.045), floor(pTop.y * 0.85))) - 0.5) * 0.013 * brushFade;
  float beadGrain = (hash21(floor(pTop.xy * 0.5)) - 0.5) * 0.007 * brushFade;

  // Milled CNC studio groove 4.5px inside the outer bevel + understated drafting crosshairs
  float milledGroove = aaLine(dTop + 4.8, 0.18) * topMask;

  topAlbedo += vec3(brushLine + beadGrain) * (0.8 + wPat * 0.7);
  topAlbedo += rimHighlightCol * (
    seam * 0.012 +
    fiducialCross * 0.068 * cellBreathe +
    milledGroove * (0.095 + focusAlpha * 0.11)
  ) * max(wPat, 0.18);
${PLINTH_FINISH}
}`;

export const BUILTIN_TERRITORY_MODULES: readonly SdfTerritoryModule[] = [
  {
    // Anodized starlight indigo optical glass plinth with astrolabe rings & cyan trim (深空星图)
    id: "indigo",
    slot: "territory3d",
    chunk: { key: "territory.indigo", glsl: INDIGO_PLINTH_GLSL },
    style: { top: [0.052, 0.061, 0.079], topPrinciple: [0.064, 0.066, 0.078], side: [0.034, 0.04, 0.052], rim: [0.39, 0.71, 0.865], rimPrinciple: [0.88, 0.84, 0.72], patternWeight: 0.34, deckOpacity: 0.42 },
  },
  {
    // Terraced twilight basalt plinth with organic topographic contours & jade trim (等高线图 Contour Map)
    id: "slate",
    slot: "territory3d",
    chunk: { key: "territory.slate", glsl: SLATE_PLINTH_GLSL },
    style: { top: [0.039, 0.072, 0.074], topPrinciple: [0.048, 0.08, 0.074], side: [0.026, 0.047, 0.049], rim: [0.333, 0.739, 0.641], rimPrinciple: [0.86, 0.82, 0.7], patternWeight: 0.36, deckOpacity: 0.42 },
  },
  {
    // Woven twill carbon-fiber plinth with PCB perimeter bus rails & electric violet trim (赛博夜城)
    id: "carbon",
    slot: "territory3d",
    chunk: { key: "territory.carbon", glsl: CARBON_PLINTH_GLSL },
    style: { top: [0.064, 0.058, 0.079], topPrinciple: [0.074, 0.068, 0.082], side: [0.042, 0.038, 0.052], rim: [0.557, 0.501, 0.865], rimPrinciple: [0.84, 0.8, 0.7], patternWeight: 0.34, deckOpacity: 0.42 },
  },
  {
    // Honed travertine sandstone ashlar plinth with inlaid oasis-jade courtyard trim (纪念碑绿洲)
    id: "sandstone",
    slot: "territory3d",
    chunk: { key: "territory.sandstone", glsl: SANDSTONE_PLINTH_GLSL },
    style: { top: [0.074, 0.064, 0.055], topPrinciple: [0.084, 0.074, 0.06], side: [0.049, 0.042, 0.036], rim: [0.291, 0.725, 0.669], rimPrinciple: [0.88, 0.84, 0.72], patternWeight: 0.36, deckOpacity: 0.44 },
  },
  {
    // Precision CNC brushed graphite-aluminum plinth with milled chamfer & pewter trim (石墨工作台)
    id: "graphite",
    slot: "territory3d",
    chunk: { key: "territory.graphite", glsl: GRAPHITE_PLINTH_GLSL },
    style: { top: [0.06, 0.06, 0.066], topPrinciple: [0.075, 0.072, 0.064], side: [0.04, 0.04, 0.044], rim: [0.55, 0.55, 0.58], rimPrinciple: [0.78, 0.75, 0.66], patternWeight: 0.26, deckOpacity: 0.4 },
  },
];
