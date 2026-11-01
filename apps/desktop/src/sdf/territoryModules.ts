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

  // Clean, supportive island deck opacity (stronger matte backing in Sky & Cyber so islands form a clear reading stage)
  float baseDeckOpacity = style.deckOpacity;
  float deckAlpha = (baseDeckOpacity + focusAlpha * 0.26) * topMask;
  float edgeAlpha = (0.46 + focusAlpha * 0.32) * sideMask;
  float borderAlpha = outerChamfer * (0.30 + focusAlpha * 0.34);
  float bodyAlpha = clamp(deckAlpha + edgeAlpha + borderAlpha, 0.0, 0.84);

  vec3 shadowTint = vec3(0.008, 0.014, 0.032);
  float finalAlpha = clamp(bodyAlpha + shadowAlpha, 0.0, 0.82);
  vec3 finalRgb = mix(shadowTint, slabColor, clamp(bodyAlpha / max(finalAlpha, 1e-4), 0.0, 1.0));
  return vec4(finalRgb, finalAlpha);
}`;

const PLINTH = { key: "territory.plinth", glsl: PLINTH_GLSL };

export const BUILTIN_TERRITORY_MODULES: readonly SdfTerritoryModule[] = [
  {
    // Anodized starlight indigo plinth with brass / cyan trim (深空星图)
    id: "indigo",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.075, 0.105, 0.195], topPrinciple: [0.12, 0.13, 0.23], side: [0.045, 0.065, 0.125], rim: [0.32, 0.78, 1.0], rimPrinciple: [0.96, 0.78, 0.32], patternWeight: 0.85, deckOpacity: 0.24 },
  },
  {
    // Deep twilight slate-jade sanctuary with champagne gold trim (天空浮岛)
    id: "slate",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.048, 0.088, 0.138], topPrinciple: [0.068, 0.114, 0.162], side: [0.036, 0.07, 0.112], rim: [0.24, 0.82, 0.68], rimPrinciple: [0.92, 0.76, 0.36], patternWeight: 0.28, deckOpacity: 0.44 },
  },
  {
    // Matte violet-carbon plinth with electric violet / champagne trim (赛博夜城)
    id: "carbon",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.044, 0.034, 0.096], topPrinciple: [0.068, 0.046, 0.118], side: [0.03, 0.022, 0.066], rim: [0.56, 0.48, 1.0], rimPrinciple: [0.85, 0.76, 0.55], patternWeight: 0.28, deckOpacity: 0.44 },
  },
  {
    // Warm dusk sandstone-terracotta with oasis jade trim (纪念碑绿洲)
    id: "sandstone",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.2, 0.13, 0.12], topPrinciple: [0.24, 0.15, 0.13], side: [0.11, 0.07, 0.07], rim: [0.18, 0.8, 0.72], rimPrinciple: [0.94, 0.72, 0.28], patternWeight: 0.85, deckOpacity: 0.24 },
  },
  {
    // Neutral graphite plinth with pewter / champagne trim (石墨工作台)
    id: "graphite",
    slot: "territory3d",
    chunk: PLINTH,
    style: { top: [0.06, 0.06, 0.066], topPrinciple: [0.075, 0.072, 0.064], side: [0.04, 0.04, 0.044], rim: [0.55, 0.55, 0.58], rimPrinciple: [0.8, 0.74, 0.58], patternWeight: 0.2, deckOpacity: 0.4 },
  },
];
