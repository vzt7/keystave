// Built-in `territory3d` modules: one bevelled plinth shader (`sdfStudioRenderer.ts` pass 1) in five
// looks. The former per-theme branches of `evalSlabForTheme` differed only in these constants.
import type { SdfTerritoryModule } from "./styleTypes.ts";

const PLINTH_GLSL = `vec4 KS_FN(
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

  float internalPatternWeight = style.patternWeight;
  topAlbedo += rimHighlightCol * (seam * 0.016 + fiducialCross * 0.08 * cellBreathe) * internalPatternWeight;
  topAlbedo *= (1.0 - nodeAO * topMask);

  vec3 slabColor = topAlbedo * topMask + mix(sideChassisAlbedo, rimHighlightCol, 0.22 + perimFlow * 0.18) * sideMask;
  slabColor += rimHighlightCol * outerChamfer * (0.34 + focusAlpha * 0.38 + perimFlow * 0.26);

  // Calibrated architectural deck opacity (composited with exact premultiplied alpha in SLAB_FRAGMENT_TEMPLATE)
  float baseDeckOpacity = style.deckOpacity;
  float deckAlpha = clamp(baseDeckOpacity * 0.78 + focusAlpha * 0.24, 0.0, 0.78) * topMask;
  float edgeAlpha = (0.64 + focusAlpha * 0.26) * sideMask;
  float borderAlpha = outerChamfer * (0.36 + focusAlpha * 0.38);
  float bodyAlpha = clamp(deckAlpha + edgeAlpha + borderAlpha, 0.0, 0.86);

  vec3 shadowTint = vec3(0.006, 0.010, 0.022);
  float finalAlpha = clamp(bodyAlpha + shadowAlpha * 1.15, 0.0, 0.86);
  vec3 finalRgb = mix(shadowTint, slabColor, clamp(bodyAlpha / max(finalAlpha, 1e-4), 0.0, 1.0));
  return vec4(finalRgb, finalAlpha);
}`;

const PLINTH = { key: "territory.plinth", glsl: PLINTH_GLSL };

export const BUILTIN_TERRITORY_MODULES: readonly SdfTerritoryModule[] = [
  {
    // Anodized starlight indigo plinth with cyan trim, ivory on principle territories (深空星图)
    id: "indigo",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.052, 0.061, 0.079], topPrinciple: [0.064, 0.066, 0.078], side: [0.034, 0.04, 0.052], rim: [0.39, 0.71, 0.865], rimPrinciple: [0.88, 0.84, 0.72], patternWeight: 0.3, deckOpacity: 0.42 },
  },
  {
    // Deep twilight slate-jade plinths with jade trim, ivory on principle territories (等高线图 Contour Map)
    id: "slate",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.039, 0.072, 0.074], topPrinciple: [0.048, 0.08, 0.074], side: [0.026, 0.047, 0.049], rim: [0.333, 0.739, 0.641], rimPrinciple: [0.86, 0.82, 0.7], patternWeight: 0.28, deckOpacity: 0.42 },
  },
  {
    // Matte violet-carbon plinth with electric violet trim, ivory on principle territories (赛博夜城)
    id: "carbon",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.064, 0.058, 0.079], topPrinciple: [0.074, 0.068, 0.082], side: [0.042, 0.038, 0.052], rim: [0.557, 0.501, 0.865], rimPrinciple: [0.84, 0.8, 0.7], patternWeight: 0.28, deckOpacity: 0.42 },
  },
  {
    // Pale sandstone with oasis jade trim, ivory on principle territories (纪念碑绿洲)
    id: "sandstone",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.074, 0.064, 0.055], topPrinciple: [0.084, 0.074, 0.06], side: [0.049, 0.042, 0.036], rim: [0.291, 0.725, 0.669], rimPrinciple: [0.88, 0.84, 0.72], patternWeight: 0.3, deckOpacity: 0.44 },
  },
  {
    // Neutral graphite plinth with pewter trim, ivory on principle territories (石墨工作台)
    id: "graphite",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.06, 0.06, 0.066], topPrinciple: [0.075, 0.072, 0.064], side: [0.04, 0.04, 0.044], rim: [0.55, 0.55, 0.58], rimPrinciple: [0.78, 0.75, 0.66], patternWeight: 0.2, deckOpacity: 0.4 },
  },
];
