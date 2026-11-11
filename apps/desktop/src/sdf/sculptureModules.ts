// Built-in `sculpture3d` modules (`sdfStudioRenderer.ts` pass 2). Every module draws the same layer forms
// (`NODE_LAYER_FORM_GLSL`, `docs/modules/canvas-semantics.md` §2) on its own pedestal, and differs from the
// others only in that pedestal and its PBR material. Zones: `1.0` body, `2.0` lens (the node's status or
// layer color), `3.0` fittings (pedestal), `4.0` frame, `5.0` cowl, `6.0` mount (bright trim).
import { NODE_FORM_ARCHETYPES, NODE_FORM_TOP_Z } from "./nodeForms.ts";
import type { SdfSculptureModule } from "./styleTypes.ts";

/**
 * The shared layer forms, inlined once into the node pass before the module chunks. `z = 0` is the
 * node's base; a module's pedestal stays below `z = 2`, where every form starts. `arch` is the layer
 * archetype (0 fact … 4 principle, `NODE_FORM_ARCHETYPES`).
 */
export const NODE_LAYER_FORM_GLSL = `// Shared layer forms (canvas-semantics.md 2): the same silhouette per layer in every theme
const float KS_FORM_TOP[${NODE_FORM_ARCHETYPES.length}] = float[${NODE_FORM_ARCHETYPES.length}](${NODE_FORM_ARCHETYPES.map(
  (archetype) => NODE_FORM_TOP_Z[archetype].toFixed(1),
).join(", ")});

vec2 ksLayerForm(vec3 p, int arch, float bob) {
  if (arch == 0) {
    // Layer 1, fact: a low, wide ashlar block girded by a status band
    vec3 q = p - vec3(0.0, 0.0, 7.0);
    float block = sdRoundBox(q, vec3(8.0, 8.0, 5.0), 1.1);
    float band = sdRoundBox(q, vec3(8.45, 8.45, 0.9), 0.5);
    return opMatMin(vec2(block, 1.0), vec2(band, 2.0));
  }
  if (arch == 1) {
    // Layer 2, note: a hexagonal shaft with a crystal tip
    float shaft = sdHexPrism(p - vec3(0.0, 0.0, 8.0), vec2(5.4, 6.0));
    vec3 c = (p - vec3(0.0, 0.0, 15.0)) * vec3(1.0, 1.0, 0.7);
    float tip = sdOctahedron(c, 4.2) * 0.7;
    return opMatMin(vec2(shaft, 1.0), vec2(tip, 2.0));
  }
  if (arch == 2) {
    // Layer 3, idea: a glowing capsule floating over a socket and a hovering ring
    float socket = sdCappedCylinder(p - vec3(0.0, 0.0, 3.4), 1.8, 1.4);
    float ring = sdTorus(p - vec3(0.0, 0.0, 6.2), vec2(5.0, 0.5));
    vec3 c = p - vec3(0.0, 0.0, 15.0 + bob * 0.6);
    float capsule = sdCapsuleSeg(c, vec3(0.0, 0.0, -3.6), vec3(0.0, 0.0, 3.6), 4.4);
    return opMatMin(opMatMin(vec2(socket, 1.0), vec2(ring, 4.0)), vec2(capsule, 2.0));
  }
  if (arch == 3) {
    // Layer 4, decision: an upright stave, a tall slab with a vertical inlay through both faces
    vec3 q = p - vec3(0.0, 0.0, 14.5);
    float slab = sdRoundBox(q, vec3(7.0, 3.0, 12.5), 0.9);
    float inlay = sdRoundBox(q - vec3(0.0, 0.0, 2.0), vec3(1.0, 3.35, 7.5), 0.3);
    return opMatMin(vec2(slab, 1.0), vec2(inlay, 2.0));
  }
  // Layer 5, principle: a keystone wedge widening upward on a short column, crowned by a status band
  float column = sdRoundBox(p - vec3(0.0, 0.0, 8.0), vec3(3.4, 3.4, 6.0), 0.6);
  vec3 q = p - vec3(0.0, 0.0, 21.0);
  float wedge = max(sdRoundBox(q, vec3(8.6, 4.2, 7.0), 0.5), (abs(q.x) - 0.32 * q.z - 6.3) * 0.952);
  float crown = sdRoundBox(p - vec3(0.0, 0.0, 28.4), vec3(8.3, 3.9, 0.6), 0.3);
  return opMatMin(opMatMin(vec2(column, 4.0), vec2(wedge, 1.0)), vec2(crown, 2.0));
}
`;

/** A module chunk: the shared form on the module's pedestal (`pedestal` is GLSL returning a zoned vec2). */
function pedestalChunk(comment: string, pedestal: string): string {
  return `// ${comment}
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  vec2 form = ksLayerForm(p, arch, bob);
${pedestal}
  return opMatMin(form, base);
}
`;
}

export const BUILTIN_SCULPTURE_MODULES: readonly SdfSculptureModule[] = [
  {
    id: "orrery",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.orrery",
      glsl: pedestalChunk(
        "cosmos: an octagonal instrument plate inside a fine dial ring",
        `  vec2 base = opMatMin(
    vec2(sdOctPrism(p - vec3(0.0, 0.0, 1.0), 9.6, 1.0), 3.0),
    vec2(sdTorus(p - vec3(0.0, 0.0, 0.5), vec2(11.2, 0.35)), 6.0)
  );`,
      ),
    },
    // Brushed titanium with a cool sky rim
    material: {
      bodyIdle: [0.38, 0.45, 0.56],
      bodyEmphasis: [0.58, 0.65, 0.75],
      sky: [0.46, 0.78, 0.98],
      ground: [0.16, 0.20, 0.28],
      roughness: 0.24,
      metallic: 0.48,
      subsurface: 0.24,
    },
  },
  {
    id: "cloud",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.cloud",
      glsl: pedestalChunk(
        "sky: a soft cloud-stone cushion",
        `  vec2 base = vec2(sdCappedCylinder(p - vec3(0.0, 0.0, 1.0), 8.4, 0.2) - 0.95, 3.0);`,
      ),
    },
    // Celadon jade with a gilded sky
    material: {
      bodyIdle: [0.36, 0.58, 0.52],
      bodyEmphasis: [0.54, 0.76, 0.68],
      sky: [0.85, 0.77, 0.43],
      ground: [0.18, 0.28, 0.26],
      roughness: 0.26,
      metallic: 0.18,
      subsurface: 0.32,
    },
  },
  {
    id: "terrace",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.terrace",
      glsl: pedestalChunk(
        "sky: a stepped contour terrace, three stacked discs like a relief model",
        `  vec2 base = vec2(
    min(
      min(
        sdCappedCylinder(p - vec3(0.0, 0.0, 0.35), 10.4, 0.35),
        sdCappedCylinder(p - vec3(0.0, 0.0, 1.0), 8.6, 0.3)
      ),
      sdCappedCylinder(p - vec3(0.0, 0.0, 1.6), 6.8, 0.25)
    ) - 0.08,
    3.0
  );`,
      ),
    },
    // Matte celadon, like a tinted relief map
    material: {
      bodyIdle: [0.46, 0.62, 0.56],
      bodyEmphasis: [0.62, 0.8, 0.72],
      sky: [0.8, 0.86, 0.72],
      ground: [0.16, 0.24, 0.26],
      roughness: 0.42,
      metallic: 0.06,
      subsurface: 0.22,
    },
  },
  {
    id: "mainframe",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.mainframe",
      glsl: pedestalChunk(
        "metropolis: a square circuit plate with a raised trace frame",
        `  float trace = max(
    sdRoundBox(p - vec3(0.0, 0.0, 2.0), vec3(10.0, 10.0, 0.2), 0.1),
    -sdRoundBox(p - vec3(0.0, 0.0, 2.0), vec3(9.2, 9.2, 0.6), 0.1)
  );
  vec2 base = opMatMin(vec2(sdRoundBox(p - vec3(0.0, 0.0, 0.9), vec3(10.0, 10.0, 0.9), 0.3), 3.0), vec2(trace, 4.0));`,
      ),
    },
    // Anodized slate-violet ceramic with a neon sky
    material: {
      bodyIdle: [0.36, 0.34, 0.56],
      bodyEmphasis: [0.56, 0.52, 0.78],
      sky: [0.66, 0.58, 1.0],
      ground: [0.14, 0.11, 0.26],
      roughness: 0.22,
      metallic: 0.46,
      subsurface: 0.28,
    },
  },
  {
    id: "obelisk",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.obelisk",
      glsl: pedestalChunk(
        "oasis: a two-step sandstone plinth",
        `  vec2 base = vec2(
    min(
      sdRoundBox(p - vec3(0.0, 0.0, 0.6), vec3(10.6, 10.6, 0.6), 0.25),
      sdRoundBox(p - vec3(0.0, 0.0, 1.6), vec3(9.2, 9.2, 0.4), 0.25)
    ),
    3.0
  );`,
      ),
    },
    // Warm sandstone with a patinated turquoise sky
    material: {
      bodyIdle: [0.46, 0.43, 0.36],
      bodyEmphasis: [0.64, 0.58, 0.48],
      sky: [0.34, 0.82, 0.74],
      ground: [0.22, 0.19, 0.16],
      roughness: 0.36,
      metallic: 0.16,
      subsurface: 0.26,
    },
  },
  {
    id: "plaster",
    slot: "sculpture3d",
    chunk: {
      key: "sculpture.plaster",
      glsl: pedestalChunk(
        "studio: a plain round plate",
        `  vec2 base = vec2(sdCappedCylinder(p - vec3(0.0, 0.0, 1.0), 9.8, 1.0), 3.0);`,
      ),
    },
    // Matte architectural plaster on a slate plate
    material: {
      bodyIdle: [0.80, 0.79, 0.76],
      bodyEmphasis: [0.90, 0.89, 0.86],
      sky: [0.85, 0.85, 0.88],
      ground: [0.30, 0.30, 0.32],
      roughness: 0.62,
      metallic: 0,
      subsurface: 0.12,
    },
  },
];
