// Built-in `sculpture3d` modules (`sdfStudioRenderer.ts` pass 2). Every module draws the same layer forms
// (`NODE_LAYER_FORM_GLSL`, `docs/standards/frontend-and-canvas.md` §2) on its own pedestal, and differs from the
// others only in that pedestal and its PBR material. Zones: `1.0` body, `2.0` lens (the node's status or
// layer color), `3.0` fittings (pedestal), `4.0` frame, `5.0` cowl, `6.0` mount (bright trim).
import { NODE_FORM_ARCHETYPES, NODE_FORM_TOP_Z } from "./nodeForms.ts";
import type { SdfSculptureModule } from "./styleTypes.ts";

/**
 * The shared semantic forms, inlined once into the node pass before the module chunks. `z = 0` is the
 * node's base; a module's pedestal stays below `z = 2`, where every form starts. `arch` indexes
 * `NODE_FORM_ARCHETYPES` (`0 fact_ashlar` .. `7 goal_beacon`).
 */
export const NODE_LAYER_FORM_GLSL = `// Shared class forms (frontend-and-canvas.md 3.2): the same silhouette per class in every theme
const int KS_ARCH_COUNT = ${NODE_FORM_ARCHETYPES.length};
const float KS_FORM_TOP[${NODE_FORM_ARCHETYPES.length}] = float[${NODE_FORM_ARCHETYPES.length}](${NODE_FORM_ARCHETYPES.map(
  (archetype) => NODE_FORM_TOP_Z[archetype].toFixed(1),
).join(", ")});

vec2 ksLayerForm(vec3 p, int arch, float bob) {
  if (arch == 0) {
    // 0 · evidence (fact_ashlar, top 12): a low, wide ashlar block girded by a status band
    vec3 q = p - vec3(0.0, 0.0, 7.0);
    float block = sdRoundBox(q, vec3(8.0, 8.0, 5.0), 1.1);
    float band = sdRoundBox(q, vec3(8.45, 8.45, 0.9), 0.5);
    return opMatMin(vec2(block, 1.0), vec2(band, 2.0));
  }
  if (arch == 1) {
    // 1 · claim (note_prism, top 19): a hexagonal shaft with a crystal tip
    float shaft = sdHexPrism(p - vec3(0.0, 0.0, 7.2), vec2(5.4, 5.2));
    vec3 c = (p - vec3(0.0, 0.0, 13.8)) * vec3(1.0, 1.0, 0.72);
    float tip = sdOctahedron(c, 3.8) * 0.7;
    return opMatMin(vec2(shaft, 1.0), vec2(tip, 2.0));
  }
  if (arch == 2) {
    // 2 · question (idea_capsule, top 21): a glowing capsule hovering over socket and ring
    float socket = sdCappedCylinder(p - vec3(0.0, 0.0, 3.2), 1.8, 1.2);
    float ring = sdTorus(p - vec3(0.0, 0.0, 5.8), vec2(5.0, 0.45));
    vec3 c = p - vec3(0.0, 0.0, 14.0 + bob * 0.5);
    float capsule = sdCapsuleSeg(c, vec3(0.0, 0.0, -3.0), vec3(0.0, 0.0, 3.0), 4.0);
    return opMatMin(opMatMin(vec2(socket, 1.0), vec2(ring, 4.0)), vec2(capsule, 2.0));
  }
  if (arch == 3) {
    // 3 · option (option_frame, top 23): a hollow upright portal frame crowned by a lens lintel
    vec3 q = p - vec3(0.0, 0.0, 12.2);
    float outerBox = sdRoundBox(q, vec3(7.2, 2.8, 10.2), 0.7);
    float cutOpening = sdRoundBox(q - vec3(0.0, 0.0, -0.4), vec3(4.2, 4.2, 6.8), 0.35);
    float frame = max(outerBox, -cutOpening);
    float lintel = sdRoundBox(p - vec3(0.0, 0.0, 22.3), vec3(7.4, 3.1, 0.7), 0.35);
    return opMatMin(vec2(frame, 1.0), vec2(lintel, 2.0));
  }
  if (arch == 4) {
    // 4 · decision (decision_stave, top 25): an upright stave, a tall slab with a vertical inlay
    vec3 q = p - vec3(0.0, 0.0, 13.5);
    float slab = sdRoundBox(q, vec3(7.0, 3.0, 11.5), 0.9);
    float inlay = sdRoundBox(q - vec3(0.0, 0.0, 1.6), vec3(1.0, 3.35, 7.0), 0.3);
    return opMatMin(vec2(slab, 1.0), vec2(inlay, 2.0));
  }
  if (arch == 5) {
    // 5 · outcome (outcome_plinth, top 27): stepped octagonal plinth with hovering crown ring
    float lowerPlinth = sdRoundBox(p - vec3(0.0, 0.0, 6.8), vec3(8.0, 8.0, 4.8), 0.8);
    float upperPlinth = sdRoundBox(p - vec3(0.0, 0.0, 15.2), vec3(5.8, 5.8, 3.8), 0.6);
    float crownRing = sdTorus(p - vec3(0.0, 0.0, 24.4 + bob * 0.35), vec2(5.6, 1.35));
    float body = min(lowerPlinth, upperPlinth);
    return opMatMin(vec2(body, 1.0), vec2(crownRing, 2.0));
  }
  if (arch == 6) {
    // 6 · principle (principle_keystone, top 29): keystone wedge on a column under a crown band
    float column = sdRoundBox(p - vec3(0.0, 0.0, 8.0), vec3(3.4, 3.4, 6.0), 0.6);
    vec3 q = p - vec3(0.0, 0.0, 21.0);
    float wedge = max(sdRoundBox(q, vec3(8.6, 4.2, 7.0), 0.5), (abs(q.x) - 0.32 * q.z - 6.3) * 0.952);
    float crown = sdRoundBox(p - vec3(0.0, 0.0, 28.4), vec3(8.3, 3.9, 0.6), 0.3);
    return opMatMin(opMatMin(vec2(column, 4.0), vec2(wedge, 1.0)), vec2(crown, 2.0));
  }
  // 7 · goal (goal_beacon, top 30.5): slender tapered spire carrying an elevated beacon ring & core
  float baseShaft = sdCappedCylinder(p - vec3(0.0, 0.0, 11.5), 4.2, 9.5);
  float collar = sdCappedCylinder(p - vec3(0.0, 0.0, 22.0), 5.2, 0.9);
  float beaconRing = sdTorus(p - vec3(0.0, 0.0, 26.2), vec2(4.4, 0.65));
  vec3 c = (p - vec3(0.0, 0.0, 27.1 + bob * 0.3)) * vec3(1.0, 1.0, 0.85);
  float beaconCore = sdOctahedron(c, 3.2) * 0.72;
  return opMatMin(opMatMin(vec2(baseShaft, 1.0), vec2(collar, 4.0)), opMatMin(vec2(beaconRing, 4.0), vec2(beaconCore, 2.0)));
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
