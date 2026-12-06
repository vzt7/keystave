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
  // Long sleek wayfinding signboard overhanging the post and tapering to a sharp arrow point along +X
  float body = sdRoundBox(q - vec3(5.1, 0.0, 0.0), vec3(7.1, 0.78, 1.75), 0.26);
  float tipPlane = (abs(q.z) + 0.625 * (q.x - 12.2)) * 0.848;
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
    // 0 · evidence (fact_ashlar, top 12.0): two staggered hardcover archive books + metal spine + glowing bookmark
    vec3 b1p = p - vec3(-0.3, 0.1, 4.1);
    float book1Cover = sdRoundBox(b1p, vec3(8.5, 6.2, 2.0), 0.45);
    float book1Pages = sdRoundBox(b1p - vec3(0.45, 0.0, 0.0), vec3(8.35, 5.7, 1.45), 0.25);
    float book1Spine = sdRoundBox(b1p - vec3(-8.2, 0.0, 0.0), vec3(0.65, 6.25, 2.05), 0.28);

    vec3 b2p = p - vec3(0.3, -0.15, 8.7);
    b2p.xy = rot2D(0.22) * b2p.xy;
    float book2Cover = sdRoundBox(b2p, vec3(7.6, 5.6, 1.9), 0.45);
    float book2Pages = sdRoundBox(b2p - vec3(0.4, 0.0, 0.0), vec3(7.45, 5.15, 1.35), 0.22);
    float book2Spine = sdRoundBox(b2p - vec3(-7.35, 0.0, 0.0), vec3(0.6, 5.65, 1.95), 0.25);
    // Glowing bookmark ribbon peeking out from the upper book + top index clasp
    float bookmark = sdRoundBox(b2p - vec3(7.7, -1.3, 0.1), vec3(1.6, 1.25, 0.42), 0.22);
    float topLabel = sdRoundBox(b2p - vec3(-0.8, 0.0, 2.05), vec3(3.6, 2.0, 0.28), 0.14);

    vec2 res = opMatMin(vec2(book1Cover, 1.0), vec2(book2Cover, 1.0));
    res = opMatMin(res, vec2(min(book1Pages, book2Pages), 5.0));
    res = opMatMin(res, vec2(min(book1Spine, book2Spine), 4.0));
    res = opMatMin(res, vec2(min(bookmark, topLabel), 2.0));
    return res;
  }
  if (arch == 1) {
    // 1 · claim (note_prism, top 19.0): classic warm studio lightbulb (threaded brass socket + frosted glowing bulb)
    float tip = sdCappedCone(p - vec3(0.0, 0.0, 2.3), 0.65, 1.8, 2.9);
    float screwCore = sdCappedCylinder(p - vec3(0.0, 0.0, 4.7), 3.15, 2.1);
    float threadA = sdTorus(p - vec3(0.0, 0.0, 3.8), vec2(3.15, 0.48));
    float threadB = sdTorus(p - vec3(0.0, 0.0, 5.3), vec2(3.25, 0.48));
    float collar = sdCappedCylinder(p - vec3(0.0, 0.0, 7.1), 3.85, 0.95);
    // Classic smooth teardrop bulb profile formed by smooth union of lower neck cone and spherical globe
    float neckCone = sdCappedCone(p - vec3(0.0, 0.0, 10.2), 2.8, 3.4, 5.4);
    float globe = length(p - vec3(0.0, 0.0, 13.4 + bob * 0.12)) - 5.55;
    float bulbGlass = opSmoothUnion(neckCone, globe, 1.65);
    // Crisp metal retention ring around the glass-to-socket junction
    float retentionRing = sdTorus(p - vec3(0.0, 0.0, 8.1), vec2(3.85, 0.42));

    vec2 res = opMatMin(vec2(min(screwCore, min(threadA, threadB)), 4.0), vec2(min(tip, retentionRing), 6.0));
    res = opMatMin(res, vec2(collar, 1.0));
    res = opMatMin(res, vec2(bulbGlass, 2.0));
    return res;
  }
  if (arch == 2) {
    // 2 · question (idea_capsule, top 21.0): silky branch-cut-free sculpted 3D '?' + hovering jewel dot
    float cradle = sdTorus(p - vec3(0.0, 0.0, 2.2), vec2(3.3, 0.46));
    float dotOrb = length(p - vec3(0.0, 0.0, 4.9 + bob * 0.25)) - 2.2;
    // Exact continuous torus arc in XZ plane (center at z=15.8, R=3.6) flowing smoothly into vertical stem
    float rTube = 1.55;
    vec3 arcP = p - vec3(0.0, 0.0, 15.8);
    float topArc = sdTorusArcXZ(arcP, 3.6, rTube, -0.35, 3.0);
    float elbow = sdCapsuleSeg(p, vec3(3.38, 0.0, 14.57), vec3(0.0, 0.0, 12.1), rTube);
    float stem = sdCapsuleSeg(p, vec3(0.0, 0.0, 12.1), vec3(0.0, 0.0, 9.2), rTube);
    float hook = opSmoothUnion(topArc, elbow, 0.65);
    hook = opSmoothUnion(hook, stem, 0.75);
    // Double-sided glowing accent inlay along both front & back faces of the '?' + crisp stem collar
    vec3 glowArcP = vec3(arcP.x, abs(arcP.y) - 1.24, arcP.z);
    float faceGlow = sdTorusArcXZ(glowArcP, 3.6, 0.46, 0.15, 2.75);
    float stemCap = sdCappedCylinder(p - vec3(0.0, 0.0, 8.95), 1.72, 0.4);

    vec2 res = opMatMin(vec2(cradle, 4.0), vec2(stemCap, 6.0));
    res = opMatMin(res, vec2(hook, 1.0));
    res = opMatMin(res, vec2(min(dotOrb, faceGlow), 2.0));
    return res;
  }
  if (arch == 3) {
    // 3 · option (option_frame, top 23.0): forked wayfinding signpost with two wide opposing arrow boards
    float post = sdCappedCylinder(p - vec3(0.0, 0.0, 11.4), 1.05, 9.8);
    float finial = length(p - vec3(0.0, 0.0, 21.65)) - 1.35;
    float baseCollar = sdCappedCylinder(p - vec3(0.0, 0.0, 2.55), 2.15, 0.85);

    // Upper signboard pointing boldly right (+X, slight yaw for 3D depth)
    vec3 qUp = p - vec3(0.0, 0.0, 16.9);
    qUp.xy = rot2D(-0.16) * qUp.xy;
    float bladeUp = sdArrowBlade(qUp);
    float clampUp = sdCappedCylinder(qUp, 1.52, 1.92);
    float tipPlaneUp = (abs(qUp.z) + 0.625 * (qUp.x - 12.2)) * 0.848;
    float tipGlowUp = max(sdRoundBox(qUp - vec3(9.8, 0.0, 0.0), vec3(2.55, 0.88, 1.42), 0.2), tipPlaneUp);

    // Lower signboard pointing boldly left (-X, opposite splay for unmistakable crossroad wingspan)
    vec3 qLo = p - vec3(0.0, 0.0, 10.4);
    qLo.xy = rot2D(0.28) * qLo.xy;
    qLo.x = -qLo.x;
    float bladeLo = sdArrowBlade(qLo);
    float clampLo = sdCappedCylinder(qLo, 1.52, 1.92);
    float tipPlaneLo = (abs(qLo.z) + 0.625 * (qLo.x - 12.2)) * 0.848;
    float tipGlowLo = max(sdRoundBox(qLo - vec3(9.8, 0.0, 0.0), vec3(2.55, 0.88, 1.42), 0.2), tipPlaneLo);

    vec2 res = opMatMin(vec2(min(post, baseCollar), 4.0), vec2(min(finial, min(clampUp, clampLo)), 6.0));
    res = opMatMin(res, vec2(min(bladeUp, bladeLo), 1.0));
    res = opMatMin(res, vec2(min(tipGlowUp, tipGlowLo), 2.0));
    return res;
  }
  if (arch == 4) {
    // 4 · decision (decision_stave, top 25.0): tilted judge's gavel poised decisively over a round sound block
    float block = sdCappedCylinder(p - vec3(-1.4, 0.0, 3.45), 6.2, 1.65);
    float impactRing = sdTorus(p - vec3(-1.4, 0.0, 5.15), vec2(4.9, 0.42));

    // Tilted gavel frame: head sits above the sound block while turned handle sweeps up to top Z ~ 24.8
    vec3 g = p - vec3(-0.2, 0.0, 12.6);
    g.xy = rot2D(0.24) * g.xy;
    g.xz = rot2D(-0.62) * g.xz;

    // Substantial barrel-shaped gavel head aligned along local Z, with brass end bands and central glowing band
    float headCore = sdCappedCylinder(g, 3.65, 5.2);
    float headBevelA = sdCappedCone(g - vec3(0.0, 0.0, 5.65), 0.7, 3.65, 3.05);
    float headBevelB = sdCappedCone(g - vec3(0.0, 0.0, -5.65), 0.7, 3.05, 3.65);
    float headBody = min(headCore, min(headBevelA, headBevelB));
    float bandA = sdTorus(g - vec3(0.0, 0.0, 3.7), vec2(3.68, 0.44));
    float bandB = sdTorus(g - vec3(0.0, 0.0, -3.7), vec2(3.68, 0.44));
    float centerGlow = sdTorus(g, vec2(3.72, 0.56));

    // Turned handle projecting along local +X up toward the crown (with pommel bulb at the tip)
    float handleShaft = sdCapsuleSeg(g, vec3(2.8, 0.0, 0.0), vec3(13.8, 0.0, 0.0), 1.28);
    float pommel = length(g - vec3(14.3, 0.0, 0.0)) - 1.95;
    float gripCollar = sdCapsuleSeg(g, vec3(4.2, 0.0, 0.0), vec3(4.9, 0.0, 0.0), 1.68);

    vec2 res = opMatMin(vec2(block, 5.0), vec2(headBody, 1.0));
    res = opMatMin(res, vec2(min(handleShaft, pommel), 4.0));
    res = opMatMin(res, vec2(min(gripCollar, min(bandA, bandB)), 6.0));
    res = opMatMin(res, vec2(min(impactRing, centerGlow), 2.0));
    return res;
  }
  if (arch == 5) {
    // 5 · outcome (outcome_plinth, top 27.0): architectural 3-pillar hourglass with gleaming sand & open waist
    float botCap = sdCappedCylinder(p - vec3(0.0, 0.0, 3.05), 6.9, 1.25);
    float topCap = sdCappedCylinder(p - vec3(0.0, 0.0, 25.85), 6.9, 1.15);
    float botRim = sdTorus(p - vec3(0.0, 0.0, 4.35), vec2(6.55, 0.42));
    float topRim = sdTorus(p - vec3(0.0, 0.0, 24.65), vec2(6.55, 0.42));

    // Three slender 120-deg frame rods keep the interior hourglass silhouette unobstructed from all angles
    float rRod = 5.95;
    float rod0 = sdCappedCylinder(p - vec3(rRod, 0.0, 14.45), 0.56, 10.5);
    float rod1 = sdCappedCylinder(p - vec3(-0.5 * rRod, 0.866 * rRod, 14.45), 0.56, 10.5);
    float rod2 = sdCappedCylinder(p - vec3(-0.5 * rRod, -0.866 * rRod, 14.45), 0.56, 10.5);
    float rods = min(rod0, min(rod1, rod2));

    // Upper frosted glass dome tapering seamlessly into the draining luminous sand funnel and brass waist collar
    float upperGlass = sdCappedCone(p - vec3(0.0, 0.0, 21.7), 2.95, 3.9, 4.95);
    float upperSand = sdCappedCone(p - vec3(0.0, 0.0, 16.7), 2.15, 0.88, 4.05);
    float waistRing = sdTorus(p - vec3(0.0, 0.0, 14.45), vec2(1.55, 0.42));
    // Open luminous falling sand stream pouring onto the plump glowing settled sand mound below
    float sandStream = sdCappedCylinder(p - vec3(0.0, 0.0, 12.85), 0.68, 2.05);
    float sandMound = sdCappedCone(p - vec3(0.0, 0.0, 7.85), 3.55, 5.1, 1.15);
    float sand = opSmoothUnion(min(upperSand, sandStream), sandMound, 0.45);

    vec2 res = opMatMin(vec2(min(botCap, topCap), 1.0), vec2(rods, 4.0));
    res = opMatMin(res, vec2(min(waistRing, min(botRim, topRim)), 6.0));
    res = opMatMin(res, vec2(upperGlass, 5.0));
    res = opMatMin(res, vec2(sand, 2.0));
    return res;
  }
  if (arch == 6) {
    // 6 · principle (principle_keystone, top 29.0): classical fluted Doric pillar with stepped plinth & crowned capital
    float baseLow = sdRoundBox(p - vec3(0.0, 0.0, 3.0), vec3(7.1, 7.1, 1.15), 0.32);
    float baseHi = sdRoundBox(p - vec3(0.0, 0.0, 4.85), vec3(5.8, 5.8, 0.85), 0.28);
    float torusBase = sdTorus(p - vec3(0.0, 0.0, 6.0), vec2(4.55, 0.55));

    // Gently tapered classical column shaft with 8 architectural vertical flutes (safe Lipschitz scale)
    float shaftRaw = sdCappedCone(p - vec3(0.0, 0.0, 14.2), 8.2, 4.45, 3.75);
    float fluteAng = atan(p.y, p.x);
    float fluteMask = smoothstep(6.2, 7.6, p.z) * smoothstep(22.2, 20.6, p.z);
    float shaft = (shaftRaw + 0.24 * cos(fluteAng * 8.0) * fluteMask) * 0.84;

    // Classical capital: necking ring -> flared echinus -> broad square abacus slab + luminous crown frieze
    float neckRing = sdTorus(p - vec3(0.0, 0.0, 22.4), vec2(4.0, 0.44));
    float echinus = sdCappedCone(p - vec3(0.0, 0.0, 24.3), 1.7, 3.85, 6.35);
    float abacus = sdRoundBox(p - vec3(0.0, 0.0, 27.3), vec3(7.4, 7.4, 1.5), 0.35);
    float crownBand = sdRoundBox(p - vec3(0.0, 0.0, 27.3), vec3(7.65, 7.65, 0.42), 0.2);

    vec2 res = opMatMin(vec2(min(min(baseLow, baseHi), min(shaft, min(echinus, abacus))), 1.0), vec2(min(torusBase, neckRing), 6.0));
    res = opMatMin(res, vec2(crownBand, 2.0));
    return res;
  }
  // 7 · goal (goal_beacon, top 30.5): sculptural maritime lighthouse with gallery, glowing lantern room & dome
  float foundation = sdOctPrism(p - vec3(0.0, 0.0, 3.3), 6.2, 1.5);
  // Classic tapered conical lighthouse tower with a subtle mid-height architectural band
  float tower = sdCappedCone(p - vec3(0.0, 0.0, 12.6), 8.1, 5.25, 3.45);
  float midBand = sdCappedCone(p - vec3(0.0, 0.0, 12.6), 1.45, 4.65, 4.35);
  // Cantilevered observation gallery deck & circumferential handrail
  float galleryDeck = sdCappedCylinder(p - vec3(0.0, 0.0, 21.1), 5.35, 0.72);
  float galleryRail = sdTorus(p - vec3(0.0, 0.0, 22.45), vec2(5.05, 0.38));
  // 360-deg luminous glass lantern room with 4 slender dark metal mullions
  float lanternCore = sdCappedCylinder(p - vec3(0.0, 0.0, 24.5 + bob * 0.08), 3.1, 2.35);
  vec2 mp = abs(p.xy);
  float mullion = sdCappedCylinder(vec3(mp.x - 2.35, mp.y - 2.35, p.z - 24.5), 0.34, 2.45);
  // Domed cupola cap + spire finial topping right at z = 30.5
  float cupola = sdCappedCone(p - vec3(0.0, 0.0, 28.05), 1.4, 3.65, 0.9);
  float finialBall = length(p - vec3(0.0, 0.0, 29.85)) - 0.68;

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
    vec2(sdOctPrism(p - vec3(0.0, 0.0, 0.8), 7.5, 0.8), 3.0),
    vec2(sdTorus(p - vec3(0.0, 0.0, 0.45), vec2(8.35, 0.28)), 6.0)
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
      sdCappedCylinder(p - vec3(0.0, 0.0, 0.45), 7.9, 0.45),
      sdCappedCylinder(p - vec3(0.0, 0.0, 1.15), 6.8, 0.35)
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
        "metropolis: slim square circuit coaster with a raised trace rim",
        `  float trace = max(
    sdRoundBox(p - vec3(0.0, 0.0, 1.65), vec3(7.5, 7.5, 0.16), 0.1),
    -sdRoundBox(p - vec3(0.0, 0.0, 1.65), vec3(6.85, 6.85, 0.5), 0.1)
  );
  vec2 base = opMatMin(vec2(sdRoundBox(p - vec3(0.0, 0.0, 0.75), vec3(7.5, 7.5, 0.75), 0.28), 3.0), vec2(trace, 4.0));`,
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
      sdRoundBox(p - vec3(0.0, 0.0, 0.5), vec3(7.9, 7.9, 0.5), 0.22),
      sdRoundBox(p - vec3(0.0, 0.0, 1.25), vec3(6.9, 6.9, 0.35), 0.22)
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
        `  vec2 base = vec2(sdCappedCylinder(p - vec3(0.0, 0.0, 0.75), 7.4, 0.75), 3.0);`,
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
