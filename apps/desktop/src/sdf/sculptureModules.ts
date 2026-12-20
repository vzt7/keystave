// Built-in `sculpture3d` modules (`sdfStudioRenderer.ts` pass 2). Every module draws the same 8
// silhouette-first semantic forms (`NODE_LAYER_FORM_GLSL`, `docs/standards/frontend-and-canvas.md` §3.2)
// on its own slimmed coaster pedestal, differing only in pedestal silhouette and PBR material.
// Material zones: `1.0` warm body, `2.0` luminous accent/glass, `3.0` pedestal fittings,
// `4.0` dark architectural frame/metal, `5.0` matte secondary cowl, `6.0` bright machined trim.
import { NODE_FORM_ARCHETYPES, NODE_FORM_TOP_Z } from "./nodeForms.ts";
import type { SdfSculptureModule } from "./styleTypes.ts";

/**
 * The shared semantic forms, inlined once into the node pass before the module chunks. `z = 0` is
 * the node's base; a module's slim pedestal stays below `z = 1.6`, where every form begins.
 * `arch` indexes `NODE_FORM_ARCHETYPES` (`0 fact_ashlar` .. `7 goal_beacon`):
 *   0 evidence  -> low, wide stacked slabs
 *   1 claim     -> round assertion orb
 *   2 question  -> open question-mark hook and detached dot
 *   3 option    -> Y-shaped fork
 *   4 decision  -> bold checkmark
 *   5 outcome   -> target disk with concentric rings
 *   6 principle -> broad capped pillar
 *   7 goal      -> vertical beacon with an up-arrow crown
 */
export const NODE_LAYER_FORM_GLSL = `// Shared silhouette-first semantic forms (frontend-and-canvas.md 3.2)
const int KS_ARCH_COUNT = ${NODE_FORM_ARCHETYPES.length};
const float KS_FORM_TOP[${NODE_FORM_ARCHETYPES.length}] = float[${NODE_FORM_ARCHETYPES.length}](${NODE_FORM_ARCHETYPES.map(
  (archetype) => NODE_FORM_TOP_Z[archetype].toFixed(1),
).join(", ")});

float sdArrowBlade(vec3 q) {
  // Kept as a reusable low-detail arrow primitive for custom modules and shader compatibility.
  float body = sdRoundBox(q - vec3(4.5, 0.0, 0.0), vec3(6.3, 0.72, 1.45), 0.24);
  float tipPlane = (abs(q.z) + 0.625 * (q.x - 10.8)) * 0.848;
  return max(body, tipPlane);
}

float sdTorusArcXZ(vec3 q, float R, float rTube, float aMin, float aMax) {
  // Exact branch-cut-free circular arc in the XZ plane (IQ symmetric fold around midpoint angle)
  float mid = 0.5 * (aMin + aMax);
  float halfSpan = 0.5 * (aMax - aMin);
  vec2 xz = rot2D(mid) * q.xz;
  xz.y = abs(xz.y);
  vec2 sc = vec2(cos(halfSpan), sin(halfSpan));
  float d2 = (sc.y * xz.x > sc.x * xz.y)
    ? abs(length(xz) - R)
    : length(xz - R * sc);
  return length(vec2(d2, q.y)) - rTube;
}

// A target is easier to recognize when its disk and rings face the common orbit plane.
// sdTorus and sdCappedCylinder are Z-axis primitives, so swap Y/Z for a vertical target plane.
float sdVerticalTorus(vec3 q, vec2 t) {
  return sdTorus(vec3(q.x, q.z, q.y), t);
}

float sdVerticalCylinder(vec3 q, float r, float h) {
  return sdCappedCylinder(vec3(q.x, q.z, q.y), r, h);
}

vec2 ksLayerForm(vec3 p, int arch, float bob) {
  if (arch == 0) {
    // 0 · evidence (fact_ashlar, top 9.5): low, wide stacked archive slabs
    vec3 lowerQ = p - vec3(-0.45, 0.05, 3.05);
    lowerQ.xy = rot2D(0.10) * lowerQ.xy;
    float lower = sdRoundBox(lowerQ, vec3(8.8, 5.7, 1.35), 0.28);
    vec3 upperQ = p - vec3(0.55, -0.10, 6.15);
    upperQ.xy = rot2D(-0.16) * upperQ.xy;
    float upper = sdRoundBox(upperQ, vec3(7.65, 5.15, 1.28), 0.26);
    float spine = sdRoundBox(upperQ - vec3(-6.95, 0.0, 0.0), vec3(0.52, 5.25, 1.38), 0.18);
    float bookmark = sdRoundBox(upperQ - vec3(5.25, -1.55, 1.48), vec3(0.86, 1.05, 0.22), 0.10);
    float label = sdRoundBox(upperQ - vec3(-0.8, 0.0, 1.48), vec3(2.6, 1.55, 0.20), 0.10);

    vec2 res = opMatMin(vec2(lower, 1.0), vec2(upper, 1.0));
    res = opMatMin(res, vec2(spine, 4.0));
    res = opMatMin(res, vec2(min(bookmark, label), 2.0));
    return res;
  }
  if (arch == 1) {
    // 1 · claim (note_prism, top 12.5): one round assertion orb on a short collar
    float base = sdCappedCylinder(p - vec3(0.0, 0.0, 2.25), 3.0, 1.05);
    float collar = sdTorus(p - vec3(0.0, 0.0, 3.65), vec2(2.92, 0.38));
    float neck = sdCappedCone(p - vec3(0.0, 0.0, 5.65), 2.05, 1.25, 2.25);
    float orb = sdSphere(p - vec3(0.0, 0.0, 9.08 + bob * 0.10), 3.42);

    vec2 res = opMatMin(vec2(base, 4.0), vec2(collar, 6.0));
    res = opMatMin(res, vec2(neck, 1.0));
    res = opMatMin(res, vec2(orb, 2.0));
    return res;
  }
  if (arch == 2) {
    // 2 · question (idea_capsule, top 14.5): open question-mark hook + detached dot
    float cradle = sdTorus(p - vec3(0.0, 0.0, 1.75), vec2(2.65, 0.34));
    float dotOrb = sdSphere(p - vec3(0.0, 0.0, 3.45 + bob * 0.16), 1.42);
    float rTube = 1.32;
    vec3 arcP = p - vec3(0.0, 0.0, 10.78);
    float topArc = sdTorusArcXZ(arcP, 3.15, rTube, -0.35, 2.94);
    float elbow = sdCapsuleSeg(p, vec3(3.0, 0.0, 9.82), vec3(0.0, 0.0, 8.12), rTube);
    float stem = sdCapsuleSeg(p, vec3(0.0, 0.0, 8.12), vec3(0.0, 0.0, 6.15), rTube);
    float hook = opSmoothUnion(topArc, elbow, 0.48);
    hook = opSmoothUnion(hook, stem, 0.55);
    vec3 glowArcP = vec3(arcP.x, abs(arcP.y) - 1.05, arcP.z);
    float faceGlow = sdTorusArcXZ(glowArcP, 3.15, 0.34, 0.15, 2.70);
    float stemCap = sdCappedCylinder(p - vec3(0.0, 0.0, 6.00), 1.34, 0.3);

    vec2 res = opMatMin(vec2(cradle, 4.0), vec2(stemCap, 6.0));
    res = opMatMin(res, vec2(hook, 1.0));
    res = opMatMin(res, vec2(min(dotOrb, faceGlow), 2.0));
    return res;
  }
  if (arch == 3) {
    // 3 · option (option_frame, top 18.5): unmistakable Y-shaped fork
    float base = sdCappedCylinder(p - vec3(0.0, 0.0, 2.15), 2.2, 0.76);
    float stem = sdCapsuleSeg(p, vec3(0.0, 0.0, 2.55), vec3(0.0, 0.0, 9.35), 1.08);
    float forkL = sdCapsuleSeg(p, vec3(0.0, 0.0, 9.35), vec3(-8.3, 0.0, 16.25), 1.18);
    float forkR = sdCapsuleSeg(p, vec3(0.0, 0.0, 9.35), vec3(8.3, 0.0, 16.25), 1.18);
    float hub = sdSphere(p - vec3(0.0, 0.0, 9.35), 1.42);
    float tipL = sdSphere(p - vec3(-8.3, 0.0, 16.25), 1.28);
    float tipR = sdSphere(p - vec3(8.3, 0.0, 16.25), 1.28);

    vec2 res = opMatMin(vec2(base, 4.0), vec2(min(stem, min(forkL, forkR)), 1.0));
    res = opMatMin(res, vec2(hub, 6.0));
    res = opMatMin(res, vec2(min(tipL, tipR), 2.0));
    return res;
  }
  if (arch == 4) {
    // 4 · decision (decision_stave, top 21.0): bold checkmark over a small base
    float base = sdCappedCylinder(p - vec3(-1.5, 0.0, 2.85), 5.0, 1.35);
    float baseRing = sdTorus(p - vec3(-1.5, 0.0, 4.25), vec2(4.45, 0.38));
    float checkDown = sdCapsuleSeg(p, vec3(-7.2, 0.0, 13.0), vec3(-1.0, 0.0, 6.2), 1.42);
    float checkUp = sdCapsuleSeg(p, vec3(-1.0, 0.0, 6.2), vec3(9.0, 0.0, 18.2), 1.42);
    float check = min(checkDown, checkUp);

    vec2 res = opMatMin(vec2(base, 5.0), vec2(baseRing, 6.0));
    res = opMatMin(res, vec2(check, 2.0));
    return res;
  }
  if (arch == 5) {
    // 5 · outcome (outcome_plinth, top 23.5): large target disk with concentric rings
    float stand = sdCappedCylinder(p - vec3(0.0, 0.0, 4.1), 1.55, 2.6);
    vec3 targetQ = p - vec3(0.0, 0.0, 18.0);
    float targetDisk = sdVerticalCylinder(targetQ, 5.15, 0.92);
    float outerRing = sdVerticalTorus(targetQ, vec2(4.55, 0.54));
    float innerRing = sdVerticalTorus(targetQ, vec2(2.25, 0.42));
    float bullseye = sdSphere(targetQ, 1.18);

    vec2 res = opMatMin(vec2(stand, 4.0), vec2(targetDisk, 5.0));
    res = opMatMin(res, vec2(outerRing, 6.0));
    res = opMatMin(res, vec2(min(innerRing, bullseye), 2.0));
    return res;
  }
  if (arch == 6) {
    // 6 · principle (principle_keystone, top 28.0): broad capped pillar
    float baseLow = sdRoundBox(p - vec3(0.0, 0.0, 2.7), vec3(6.8, 6.8, 1.1), 0.3);
    float baseHi = sdRoundBox(p - vec3(0.0, 0.0, 4.45), vec3(5.5, 5.5, 0.8), 0.26);
    float baseRing = sdTorus(p - vec3(0.0, 0.0, 5.55), vec2(4.35, 0.50));
    float shaft = sdHexPrism(p - vec3(0.0, 0.0, 14.2), vec2(4.1, 8.55));
    float neckRing = sdTorus(p - vec3(0.0, 0.0, 22.7), vec2(4.0, 0.44));
    float cap = sdRoundBox(p - vec3(0.0, 0.0, 26.7), vec3(6.85, 6.85, 1.3), 0.30);
    float capBand = sdRoundBox(p - vec3(0.0, 0.0, 26.7), vec3(7.05, 7.05, 0.34), 0.18);

    vec2 res = opMatMin(vec2(min(min(baseLow, baseHi), shaft), 1.0), vec2(min(baseRing, neckRing), 6.0));
    res = opMatMin(res, vec2(cap, 1.0));
    res = opMatMin(res, vec2(capBand, 2.0));
    return res;
  }
  // 7 · goal (goal_beacon, top 31.0): vertical beacon ending in an up-arrow crown
  float foundation = sdOctPrism(p - vec3(0.0, 0.0, 2.85), 6.0, 1.45);
  float tower = sdCappedCone(p - vec3(0.0, 0.0, 13.15), 9.6, 5.0, 2.9);
  float gallery = sdCappedCylinder(p - vec3(0.0, 0.0, 22.25), 4.55, 0.62);
  float galleryRing = sdTorus(p - vec3(0.0, 0.0, 23.0), vec2(4.45, 0.42));
  float arrowStem = sdCappedCylinder(p - vec3(0.0, 0.0, 26.0), 1.35, 3.1);
  float arrowL = sdCapsuleSeg(p, vec3(0.0, 0.0, 27.0), vec3(-5.35, 0.0, 30.0), 1.20);
  float arrowR = sdCapsuleSeg(p, vec3(0.0, 0.0, 27.0), vec3(5.35, 0.0, 30.0), 1.20);
  float beacon = sdSphere(p - vec3(0.0, 0.0, 30.45 + bob * 0.06), 0.62);

  vec2 res = opMatMin(vec2(tower, 1.0), vec2(foundation, 4.0));
  res = opMatMin(res, vec2(gallery, 5.0));
  res = opMatMin(res, vec2(galleryRing, 6.0));
  res = opMatMin(res, vec2(arrowStem, 1.0));
  res = opMatMin(res, vec2(min(arrowL, arrowR), 2.0));
  res = opMatMin(res, vec2(beacon, 2.0));
  return res;
}
`;

/** A module chunk: the shared form on the module's slimmed pedestal (`pedestal` is GLSL returning a zoned vec2). */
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
        "cosmos: slim octagonal instrument coaster inside a fine dial ring",
        `  vec2 base = opMatMin(
    vec2(sdOctPrism(p - vec3(0.0, 0.0, 0.65), 7.0, 0.65), 3.0),
    vec2(sdTorus(p - vec3(0.0, 0.0, 0.38), vec2(7.7, 0.22)), 6.0)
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
        "sky: slim stepped contour coaster, two stacked basalt discs",
        `  vec2 base = vec2(
    min(
      sdCappedCylinder(p - vec3(0.0, 0.0, 0.38), 7.2, 0.38),
      sdCappedCylinder(p - vec3(0.0, 0.0, 0.95), 6.3, 0.3)
    ) - 0.06,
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
        "metropolis: slim square circuit coaster with a raised trace rim",
        `  float trace = max(
    sdRoundBox(p - vec3(0.0, 0.0, 1.35), vec3(7.0, 7.0, 0.14), 0.1),
    -sdRoundBox(p - vec3(0.0, 0.0, 1.35), vec3(6.4, 6.4, 0.45), 0.1)
  );
  vec2 base = opMatMin(vec2(sdRoundBox(p - vec3(0.0, 0.0, 0.62), vec3(7.0, 7.0, 0.62), 0.24), 3.0), vec2(trace, 4.0));`,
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
        "oasis: slim two-step sandstone plinth",
        `  vec2 base = vec2(
    min(
      sdRoundBox(p - vec3(0.0, 0.0, 0.42), vec3(7.2, 7.2, 0.42), 0.2),
      sdRoundBox(p - vec3(0.0, 0.0, 1.05), vec3(6.35, 6.35, 0.3), 0.2)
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
        "studio: slim round architectural coaster",
        `  vec2 base = vec2(sdCappedCylinder(p - vec3(0.0, 0.0, 0.62), 6.9, 0.62), 3.0);`,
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
