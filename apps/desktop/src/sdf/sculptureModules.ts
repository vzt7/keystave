// Built-in `sculpture3d` modules (`sdfStudioRenderer.ts` pass 2). Every module draws the same 8 iconic
// everyday-object figurines (`NODE_LAYER_FORM_GLSL`, `docs/standards/frontend-and-canvas.md` §3.2) on
// its own slimmed coaster pedestal, differing only in pedestal silhouette and PBR material.
// Material zones: `1.0` warm body, `2.0` luminous accent/glass, `3.0` pedestal fittings,
// `4.0` dark architectural frame/metal, `5.0` matte secondary cowl, `6.0` bright machined trim.
import { NODE_FORM_ARCHETYPES, NODE_FORM_TOP_Z } from "./nodeForms.ts";
import type { SdfSculptureModule } from "./styleTypes.ts";

/**
 * The shared semantic figurines, inlined once into the node pass before the module chunks. `z = 0` is
 * the node's base; a module's slim pedestal stays below `z = 1.6`, where every figurine begins.
 * `arch` indexes `NODE_FORM_ARCHETYPES` (`0 fact_ashlar` .. `7 goal_beacon`):
 *   0 evidence  -> Stacked archive books / dossier with glowing bookmark
 *   1 claim     -> Studio lightbulb with threaded metal socket and warm glowing globe
 *   2 question  -> Sculpted 3D question mark (`?`) with hovering jewel dot
 *   3 option    -> Forked wayfinding signpost with two staggered angled arrow blades
 *   4 decision  -> Tilted judge's gavel poised over a circular sound block
 *   5 outcome   -> Three-pillar hourglass with glowing settled sand cone
 *   6 principle -> Classical fluted Doric pillar with stepped base and crowned capital
 *   7 goal      -> Maritime lighthouse with observation gallery, glowing lantern room, and dome
 */
export const NODE_LAYER_FORM_GLSL = `// Shared everyday-object figurines (frontend-and-canvas.md 3.2): unmistakable silhouettes in every theme
const int KS_ARCH_COUNT = ${NODE_FORM_ARCHETYPES.length};
const float KS_FORM_TOP[${NODE_FORM_ARCHETYPES.length}] = float[${NODE_FORM_ARCHETYPES.length}](${NODE_FORM_ARCHETYPES.map(
  (archetype) => NODE_FORM_TOP_Z[archetype].toFixed(1),
).join(", ")});

float sdArrowBlade(vec3 q) {
  // Sleek wayfinding signboard overhanging the post and tapering to a sharp arrow point along +X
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

vec2 ksLayerForm(vec3 p, int arch, float bob) {
  if (arch == 0) {
    // 0 · evidence (fact_ashlar, top 9.5): grounded low-profile archive book stack + restrained bookmark
    vec3 b1p = p - vec3(-0.25, 0.08, 3.25);
    float book1Cover = sdRoundBox(b1p, vec3(7.9, 5.7, 1.5), 0.38);
    float book1Pages = sdRoundBox(b1p - vec3(0.4, 0.0, 0.0), vec3(7.75, 5.25, 1.05), 0.22);
    float book1Spine = sdRoundBox(b1p - vec3(-7.6, 0.0, 0.0), vec3(0.58, 5.75, 1.55), 0.24);

    vec3 b2p = p - vec3(0.25, -0.12, 6.75);
    b2p.xy = rot2D(0.22) * b2p.xy;
    float book2Cover = sdRoundBox(b2p, vec3(7.1, 5.15, 1.42), 0.38);
    float book2Pages = sdRoundBox(b2p - vec3(0.38, 0.0, 0.0), vec3(6.95, 4.72, 0.98), 0.2);
    float book2Spine = sdRoundBox(b2p - vec3(-6.85, 0.0, 0.0), vec3(0.54, 5.2, 1.48), 0.22);
    float bookmark = sdRoundBox(b2p - vec3(7.1, -1.15, 0.08), vec3(1.4, 1.05, 0.34), 0.18);
    float topLabel = sdRoundBox(b2p - vec3(-0.65, 0.0, 1.52), vec3(3.2, 1.75, 0.24), 0.12);

    vec2 res = opMatMin(vec2(book1Cover, 1.0), vec2(book2Cover, 1.0));
    res = opMatMin(res, vec2(min(book1Pages, book2Pages), 5.0));
    res = opMatMin(res, vec2(min(book1Spine, book2Spine), 4.0));
    res = opMatMin(res, vec2(min(bookmark, topLabel), 2.0));
    return res;
  }
  if (arch == 1) {
    // 1 · claim (note_prism, top 12.5): compact grounded studio lightbulb (threaded socket + warm bulb)
    float tip = sdCappedCone(p - vec3(0.0, 0.0, 1.85), 0.45, 1.5, 2.35);
    float screwCore = sdCappedCylinder(p - vec3(0.0, 0.0, 3.25), 2.45, 1.25);
    float threadA = sdTorus(p - vec3(0.0, 0.0, 2.7), vec2(2.48, 0.34));
    float threadB = sdTorus(p - vec3(0.0, 0.0, 3.75), vec2(2.55, 0.34));
    float collar = sdCappedCylinder(p - vec3(0.0, 0.0, 4.85), 2.95, 0.58);
    float neckCone = sdCappedCone(p - vec3(0.0, 0.0, 6.8), 1.65, 2.55, 3.9);
    float globe = length(p - vec3(0.0, 0.0, 8.95 + bob * 0.08)) - 3.55;
    float bulbGlass = opSmoothUnion(neckCone, globe, 1.15);
    float retentionRing = sdTorus(p - vec3(0.0, 0.0, 5.45), vec2(2.98, 0.32));

    vec2 res = opMatMin(vec2(min(screwCore, min(threadA, threadB)), 4.0), vec2(min(tip, retentionRing), 6.0));
    res = opMatMin(res, vec2(collar, 1.0));
    res = opMatMin(res, vec2(bulbGlass, 2.0));
    return res;
  }
  if (arch == 2) {
    // 2 · question (idea_capsule, top 14.5): compact branch-cut-free sculpted 3D '?' + jewel dot
    float cradle = sdTorus(p - vec3(0.0, 0.0, 1.8), vec2(2.65, 0.36));
    float dotOrb = length(p - vec3(0.0, 0.0, 3.65 + bob * 0.16)) - 1.55;
    float rTube = 1.14;
    vec3 arcP = p - vec3(0.0, 0.0, 10.75);
    float topArc = sdTorusArcXZ(arcP, 2.55, rTube, -0.35, 3.0);
    float elbow = sdCapsuleSeg(p, vec3(2.4, 0.0, 9.88), vec3(0.0, 0.0, 8.2), rTube);
    float stem = sdCapsuleSeg(p, vec3(0.0, 0.0, 8.2), vec3(0.0, 0.0, 6.35), rTube);
    float hook = opSmoothUnion(topArc, elbow, 0.48);
    hook = opSmoothUnion(hook, stem, 0.55);
    vec3 glowArcP = vec3(arcP.x, abs(arcP.y) - 0.92, arcP.z);
    float faceGlow = sdTorusArcXZ(glowArcP, 2.55, 0.34, 0.15, 2.75);
    float stemCap = sdCappedCylinder(p - vec3(0.0, 0.0, 6.18), 1.28, 0.3);

    vec2 res = opMatMin(vec2(cradle, 4.0), vec2(stemCap, 6.0));
    res = opMatMin(res, vec2(hook, 1.0));
    res = opMatMin(res, vec2(min(dotOrb, faceGlow), 2.0));
    return res;
  }
  if (arch == 3) {
    // 3 · option (option_frame, top 18.5): midground forked wayfinding signpost with wide opposing arrows
    float post = sdCappedCylinder(p - vec3(0.0, 0.0, 9.4), 0.96, 7.9);
    float finial = length(p - vec3(0.0, 0.0, 17.4)) - 1.1;
    float baseCollar = sdCappedCylinder(p - vec3(0.0, 0.0, 2.25), 1.95, 0.72);

    vec3 qUp = p - vec3(0.0, 0.0, 13.6);
    qUp.xy = rot2D(-0.16) * qUp.xy;
    float bladeUp = sdArrowBlade(qUp);
    float clampUp = sdCappedCylinder(qUp, 1.38, 1.62);
    float tipPlaneUp = (abs(qUp.z) + 0.625 * (qUp.x - 10.8)) * 0.848;
    float tipGlowUp = max(sdRoundBox(qUp - vec3(8.65, 0.0, 0.0), vec3(2.25, 0.82, 1.18), 0.18), tipPlaneUp);

    vec3 qLo = p - vec3(0.0, 0.0, 8.35);
    qLo.xy = rot2D(0.28) * qLo.xy;
    qLo.x = -qLo.x;
    float bladeLo = sdArrowBlade(qLo);
    float clampLo = sdCappedCylinder(qLo, 1.38, 1.62);
    float tipPlaneLo = (abs(qLo.z) + 0.625 * (qLo.x - 10.8)) * 0.848;
    float tipGlowLo = max(sdRoundBox(qLo - vec3(8.65, 0.0, 0.0), vec3(2.25, 0.82, 1.18), 0.18), tipPlaneLo);

    vec2 res = opMatMin(vec2(min(post, baseCollar), 4.0), vec2(min(finial, min(clampUp, clampLo)), 6.0));
    res = opMatMin(res, vec2(min(bladeUp, bladeLo), 1.0));
    res = opMatMin(res, vec2(min(tipGlowUp, tipGlowLo), 2.0));
    return res;
  }
  if (arch == 4) {
    // 4 · decision (decision_stave, top 21.0): midground tilted judge's gavel over a circular sound block
    float block = sdCappedCylinder(p - vec3(-1.2, 0.0, 2.95), 5.8, 1.4);
    float impactRing = sdTorus(p - vec3(-1.2, 0.0, 4.4), vec2(4.55, 0.36));

    vec3 g = p - vec3(-0.15, 0.0, 10.8);
    g.xy = rot2D(0.24) * g.xy;
    g.xz = rot2D(-0.62) * g.xz;

    float headCore = sdCappedCylinder(g, 3.25, 4.6);
    float headBevelA = sdCappedCone(g - vec3(0.0, 0.0, 5.0), 0.62, 3.25, 2.7);
    float headBevelB = sdCappedCone(g - vec3(0.0, 0.0, -5.0), 0.62, 2.7, 3.25);
    float headBody = min(headCore, min(headBevelA, headBevelB));
    float bandA = sdTorus(g - vec3(0.0, 0.0, 3.25), vec2(3.28, 0.38));
    float bandB = sdTorus(g - vec3(0.0, 0.0, -3.25), vec2(3.28, 0.38));
    float centerGlow = sdTorus(g, vec2(3.32, 0.48));

    float handleShaft = sdCapsuleSeg(g, vec3(2.4, 0.0, 0.0), vec3(11.9, 0.0, 0.0), 1.12);
    float pommel = length(g - vec3(12.35, 0.0, 0.0)) - 1.68;
    float gripCollar = sdCapsuleSeg(g, vec3(3.7, 0.0, 0.0), vec3(4.3, 0.0, 0.0), 1.48);

    vec2 res = opMatMin(vec2(block, 5.0), vec2(headBody, 1.0));
    res = opMatMin(res, vec2(min(handleShaft, pommel), 4.0));
    res = opMatMin(res, vec2(min(gripCollar, min(bandA, bandB)), 6.0));
    res = opMatMin(res, vec2(min(impactRing, centerGlow), 2.0));
    return res;
  }
  if (arch == 5) {
    // 5 · outcome (outcome_plinth, top 23.5): midground 3-pillar architectural hourglass with settled sand
    float botCap = sdCappedCylinder(p - vec3(0.0, 0.0, 2.7), 6.4, 1.05);
    float topCap = sdCappedCylinder(p - vec3(0.0, 0.0, 22.45), 6.4, 1.05);
    float botRim = sdTorus(p - vec3(0.0, 0.0, 3.8), vec2(6.05, 0.38));
    float topRim = sdTorus(p - vec3(0.0, 0.0, 21.35), vec2(6.05, 0.38));

    float rRod = 5.5;
    float rod0 = sdCappedCylinder(p - vec3(rRod, 0.0, 12.6), 0.52, 9.05);
    float rod1 = sdCappedCylinder(p - vec3(-0.5 * rRod, 0.866 * rRod, 12.6), 0.52, 9.05);
    float rod2 = sdCappedCylinder(p - vec3(-0.5 * rRod, -0.866 * rRod, 12.6), 0.52, 9.05);
    float rods = min(rod0, min(rod1, rod2));

    float upperGlass = sdCappedCone(p - vec3(0.0, 0.0, 18.8), 2.55, 3.6, 4.55);
    float upperSand = sdCappedCone(p - vec3(0.0, 0.0, 14.55), 1.85, 0.82, 3.72);
    float waistRing = sdTorus(p - vec3(0.0, 0.0, 12.6), vec2(1.42, 0.38));
    float sandStream = sdCappedCylinder(p - vec3(0.0, 0.0, 11.2), 0.62, 1.75);
    float sandMound = sdCappedCone(p - vec3(0.0, 0.0, 6.9), 3.05, 4.75, 1.08);
    float sand = opSmoothUnion(min(upperSand, sandStream), sandMound, 0.42);

    vec2 res = opMatMin(vec2(min(botCap, topCap), 1.0), vec2(rods, 4.0));
    res = opMatMin(res, vec2(min(waistRing, min(botRim, topRim)), 6.0));
    res = opMatMin(res, vec2(upperGlass, 5.0));
    res = opMatMin(res, vec2(sand, 2.0));
    return res;
  }
  if (arch == 6) {
    // 6 · principle (principle_keystone, top 28.0): towering fluted Doric landmark pillar
    float baseLow = sdRoundBox(p - vec3(0.0, 0.0, 2.7), vec3(6.8, 6.8, 1.1), 0.3);
    float baseHi = sdRoundBox(p - vec3(0.0, 0.0, 4.45), vec3(5.6, 5.6, 0.8), 0.26);
    float torusBase = sdTorus(p - vec3(0.0, 0.0, 5.55), vec2(4.4, 0.52));

    float shaftRaw = sdCappedCone(p - vec3(0.0, 0.0, 13.5), 7.8, 4.35, 3.65);
    float fluteAng = atan(p.y, p.x);
    float fluteMask = smoothstep(5.8, 7.2, p.z) * smoothstep(21.4, 19.8, p.z);
    float shaft = (shaftRaw + 0.24 * cos(fluteAng * 8.0) * fluteMask) * 0.84;

    float neckRing = sdTorus(p - vec3(0.0, 0.0, 21.55), vec2(3.9, 0.42));
    float echinus = sdCappedCone(p - vec3(0.0, 0.0, 23.4), 1.65, 3.75, 6.2);
    float abacus = sdRoundBox(p - vec3(0.0, 0.0, 26.45), vec3(7.2, 7.2, 1.48), 0.34);
    float crownBand = sdRoundBox(p - vec3(0.0, 0.0, 26.45), vec3(7.45, 7.45, 0.4), 0.18);

    vec2 res = opMatMin(vec2(min(min(baseLow, baseHi), min(shaft, min(echinus, abacus))), 1.0), vec2(min(torusBase, neckRing), 6.0));
    res = opMatMin(res, vec2(crownBand, 2.0));
    return res;
  }
  // 7 · goal (goal_beacon, top 31.0): commanding skyline maritime lighthouse with gallery, lantern & dome
  float foundation = sdOctPrism(p - vec3(0.0, 0.0, 3.05), 6.1, 1.5);
  float tower = sdCappedCone(p - vec3(0.0, 0.0, 12.7), 8.4, 5.2, 3.4);
  float midBand = sdCappedCone(p - vec3(0.0, 0.0, 12.7), 1.45, 4.6, 4.3);
  float galleryDeck = sdCappedCylinder(p - vec3(0.0, 0.0, 21.4), 5.35, 0.72);
  float galleryRail = sdTorus(p - vec3(0.0, 0.0, 22.75), vec2(5.05, 0.38));
  float lanternCore = sdCappedCylinder(p - vec3(0.0, 0.0, 24.85 + bob * 0.06), 3.1, 2.45);
  vec2 mp = abs(p.xy);
  float mullion = sdCappedCylinder(vec3(mp.x - 2.35, mp.y - 2.35, p.z - 24.85), 0.34, 2.55);
  float cupola = sdCappedCone(p - vec3(0.0, 0.0, 28.45), 1.45, 3.65, 0.9);
  float finialBall = length(p - vec3(0.0, 0.0, 30.3)) - 0.7;

  vec2 res = opMatMin(vec2(tower, 1.0), vec2(min(foundation, min(galleryDeck, mullion)), 4.0));
  res = opMatMin(res, vec2(min(midBand, cupola), 5.0));
  res = opMatMin(res, vec2(min(galleryRail, finialBall), 6.0));
  res = opMatMin(res, vec2(lanternCore, 2.0));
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
