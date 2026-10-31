// Contracts for the SDF studio renderer's style modules (`docs/modules/canvas-themes.md` §5). A canvas
// theme picks one module per slot; the renderer generates each pass's shader from the registered chunks.

export type SdfStyleSlot = "backdrop3d" | "territory3d" | "sculpture3d";

export type RgbTriple = readonly [number, number, number];

/**
 * GLSL source of one module. It defines the function `KS_FN` (renamed when the shader is generated)
 * with its slot's signature, plus any helpers it needs; helper names must be unique across all modules,
 * so prefix them with the module id. Modules with the same `key` share one compiled function.
 *
 * - `backdrop3d`: `void KS_FN(vec2 wPos, float dSmoothArch, float horizonMix, float gridFade,
 *   float islandClearMask, out vec3 col, out vec3 horizonCol)`; linear color before tone mapping.
 * - `territory3d`: `vec4 KS_FN(SlabStyle style, vec3 pTop, vec2 center, float dTop, float topMask,
 *   float sideMask, float slabMask, float shadowAlpha, float isPrinciple, float focusAlpha, float nodeAO,
 *   float seam, float fiducialCross, float cellBreathe, float outerChamfer, float perimFlow)`; rgb + alpha.
 * - `sculpture3d`: `vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob)`; signed distance
 *   and material (`1.0` body, `2.0` status-colored accent).
 *
 * Every chunk can read the pass's shared helpers and uniforms (`u_time`, `aaLine`, `hash21`, ...).
 */
export interface SdfShaderChunk {
  readonly key: string;
  readonly glsl: string;
}

/** A territory slab look, passed to the chunk as the GLSL struct `SlabStyle`. */
export interface SdfSlabStyle {
  readonly top: RgbTriple;
  readonly topPrinciple: RgbTriple;
  readonly side: RgbTriple;
  readonly rim: RgbTriple;
  readonly rimPrinciple: RgbTriple;
  /** Strength of the deck's seam and fiducial pattern. */
  readonly patternWeight: number;
  /** Deck opacity before focus. */
  readonly deckOpacity: number;
}

/** PBR material of a sculpture body; the accent parts always use the node's status color. */
export interface SdfSculptureMaterial {
  readonly bodyIdle: RgbTriple;
  readonly bodyEmphasis: RgbTriple;
  readonly sky: RgbTriple;
  readonly ground: RgbTriple;
  readonly roughness: number;
  readonly metallic: number;
  readonly subsurface: number;
}

export interface SdfBackdropModule {
  readonly id: string;
  readonly slot: "backdrop3d";
  readonly chunk: SdfShaderChunk;
}

export interface SdfTerritoryModule {
  readonly id: string;
  readonly slot: "territory3d";
  readonly chunk: SdfShaderChunk;
  readonly style: SdfSlabStyle;
}

export interface SdfSculptureModule {
  readonly id: string;
  readonly slot: "sculpture3d";
  readonly chunk: SdfShaderChunk;
  readonly material: SdfSculptureMaterial;
}

export type SdfStyleModule = SdfBackdropModule | SdfTerritoryModule | SdfSculptureModule;

export type SdfStyleModuleOf<Slot extends SdfStyleSlot> = Extract<SdfStyleModule, { slot: Slot }>;
