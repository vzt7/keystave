// Built-in `sculpture3d` modules: the Polyfork-derived multi-zone faceted SDF node miniatures
// (`sdfStudioRenderer.ts` pass 2). Each module maps to a curated kit from `lucas-martinic/polyfork-catalog`
// (CC BY 4.0, see `polyforkCatalog.ts`) and outputs 6 semantic material zones (`1.0` body, `2.0` lens,
// `3.0` fittings, `4.0` frame, `5.0` cowl, `6.0` mount) via `composePolyforkZones(...)`.
import type { SdfSculptureModule } from "./styleTypes.ts";

const ORRERY_GLSL = `// Theme 0: Deep Cosmos (Space Base Kit — Tripod Landing Beacon, Comms Dish, Habitat Dome, Reactor Block & Damaged Time Core)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float kw = ksNodeKnobWeight();
  float dBody = 1e5;
  float dLens = 1e5;
  float dFittings = 1e5;
  float dFrame = 1e5;
  float dCowl = 1e5;
  float dMount = 1e5;

  if (arch == 0) {
    // Landing Beacon (landing-beacon-389372): Tripod legs + foot pads + clamp collars + faceted drum + dark cowl + cyan lens
    float spread = 9.8 + kw * 1.4;
    float pad0 = sdHexPrism(p - vec3(spread, 0.0, 1.2), vec2(2.6, 1.2));
    float pad1 = sdHexPrism(p - vec3(-0.5 * spread, 0.8660254 * spread, 1.2), vec2(2.6, 1.2));
    float pad2 = sdHexPrism(p - vec3(-0.5 * spread, -0.8660254 * spread, 1.2), vec2(2.6, 1.2));
    float hubSocket = sdHexPrism(p - vec3(0.0, 0.0, 7.6), vec2(5.2, 1.4));
    dFittings = min(min(pad0, min(pad1, pad2)), hubSocket);
    dFrame = sdTripodStruts(p, 1.4, 9.2, spread, 4.0, 1.25);
    dBody = sdOctPrism(p - vec3(0.0, 0.0, 16.2), 6.2, 6.2);
    dCowl = sdCappedCone(p - vec3(0.0, 0.0, 24.0), 2.1, 7.8 + kw * 0.6, 4.6);
    float clamp1 = sdHexPrism(p - vec3(0.0, 0.0, 10.6), vec2(6.9, 0.85));
    float clamp2 = sdHexPrism(p - vec3(0.0, 0.0, 21.2), vec2(6.9, 0.85));
    dMount = min(clamp1, clamp2);
    float lensBand = sdCappedCylinder(p - vec3(0.0, 0.0, 16.4), 6.5, 2.1);
    float topBeacon = sdOctahedron(p - vec3(0.0, 0.0, 28.0 + bob * 0.5), 2.8);
    dLens = min(lensBand, topBeacon);
  } else if (arch == 1) {
    // Comms Dish (comms-dish-7b129a): Splayed tripod + azimuth yoke + tilted faceted parabolic dish + feed-horn crystal
    dFittings = sdHexPrism(p - vec3(0.0, 0.0, 1.6), vec2(11.0, 1.6));
    float tripod = sdTripodStruts(p, 1.8, 10.8, 8.8, 3.6, 1.2);
    float yoke = sdChamferBox(p - vec3(0.0, 0.0, 12.6), vec3(4.2, 2.4, 2.4), 0.7);
    dFrame = min(tripod, yoke);
    vec3 pDish = p - vec3(0.0, 0.0, 20.2 + bob * 0.7);
    pDish.xy = rot2D(sin(time * 0.45 + phase) * 0.35) * pDish.xy;
    pDish.xz = rot2D(-0.52) * pDish.xz;
    float dishOuter = sdCappedCone(pDish, 3.6, 5.2, 11.4);
    float dishCavity = sdCappedCone(pDish - vec3(0.0, 0.0, 1.2), 3.2, 4.2, 10.0);
    dBody = max(dishOuter, -dishCavity);
    dCowl = sdHexPrism(p - vec3(0.0, 0.0, 9.6), vec2(5.4, 1.2));
    float collar = sdHexPrism(pDish - vec3(0.0, 0.0, -3.8), vec2(5.6, 0.9));
    float mast = sdCappedCylinder(pDish - vec3(0.0, 0.0, 4.2), 1.1, 4.2);
    dMount = min(collar, mast);
    float feedGem = sdOctahedron(pDish - vec3(0.0, 0.0, 9.5), 3.6);
    float baseRing = sdTorus(p - vec3(0.0, 0.0, 4.2), vec2(8.8, 0.75));
    dLens = min(feedGem, baseRing);
  } else if (arch == 2) {
    // Habitat Dome (habitat-dome-8d3499): Octagonal base pad + faceted geodesic dome + airlock bay + roof comms spire
    float basePad = sdOctPrism(p - vec3(0.0, 0.0, 1.8), 12.4, 1.8);
    float airlockPad = sdChamferBox(p - vec3(0.0, 9.8, 2.0), vec3(4.4, 3.6, 2.0), 0.6);
    dFittings = min(basePad, airlockPad);
    float airlockFrame = sdChamferBox(p - vec3(0.0, 10.2, 6.8), vec3(4.6, 2.4, 4.4), 0.7);
    float spireMast = sdCappedCylinder(p - vec3(4.8, -3.2, 23.0), 1.1, 6.5);
    dFrame = min(airlockFrame, spireMast);
    float domeOct = sdOctahedron((p - vec3(0.0, 0.0, 6.5)) * vec3(0.86, 0.86, 0.78), 15.8);
    float domeWall = sdOctPrism(p - vec3(0.0, 0.0, 10.8), 10.6, 8.8);
    float airlockBay = sdChamferBox(p - vec3(0.0, 8.2, 6.6), vec3(3.8, 3.8, 3.8), 0.8);
    dBody = min(max(domeOct, domeWall), airlockBay);
    dCowl = sdOctPrism(p - vec3(0.0, 0.0, 19.8), 5.8, 1.5);
    dMount = sdOctPrism(p - vec3(0.0, 0.0, 7.2), 11.2, 0.85);
    float viewport = sdChamferBox(p - vec3(0.0, 12.2, 6.8), vec3(2.8, 0.8, 2.2), 0.3);
    float spireBeacon = sdSphere(p - vec3(4.8, -3.2, 30.8 + bob * 0.5), 2.5);
    dLens = min(viewport, spireBeacon);
  } else if (arch == 3) {
    // Reactor Block (reactor-block-13fe72): 4 corner containment pylons + faceted core + dual rotating gimbal rings + fusion star
    dFittings = sdChamferBox(p - vec3(0.0, 0.0, 1.8), vec3(12.2, 12.2, 1.8), 1.4);
    vec3 qPylon = vec3(abs(p.x) - 7.4, abs(p.y) - 7.4, p.z - 13.5);
    dFrame = sdChamferBox(qPylon, vec3(2.1, 2.1, 10.2), 0.6);
    dBody = sdOctPrism(p - vec3(0.0, 0.0, 7.6), 7.6, 4.0);
    dCowl = sdHexPrism(p - vec3(0.0, 0.0, 24.5), vec2(8.8, 1.5));
    vec3 pC = p - vec3(0.0, 0.0, 19.5 + bob);
    vec3 a1 = pC;
    a1.xz = rot2D(time * 0.55 + phase) * a1.xz;
    vec3 a2 = pC;
    a2.yz = rot2D(-time * 0.65 + phase) * a2.yz;
    dMount = min(sdTorus(a1, vec2(10.6, 0.9)), sdTorus(a2, vec2(8.4, 0.85)));
    vec3 pStar = pC;
    pStar.xy = rot2D(time * 0.8) * pStar.xy;
    dLens = min(sdOctahedron(pStar, 5.8), sdTorus(p - vec3(0.0, 0.0, 11.8), vec2(7.9, 0.75)));
  } else {
    // Damaged Time Core (damaged-time-core-2fbf9b): Sheared tripod + cleaved octagonal drum + displaced cowl + exposed core
    dFittings = sdHexPrism(p - vec3(0.0, 0.0, 1.8), vec2(11.4, 1.8));
    vec3 pLean = p - vec3(0.8, 0.0, 13.0);
    pLean.xz = rot2D(0.32) * pLean.xz;
    dFrame = sdTripodStruts(p, 1.8, 9.5, 9.4, 4.8, 1.2);
    float drum = sdOctPrism(pLean, 7.2, 7.0);
    float cleft = abs(pLean.x * 0.78 + pLean.z * 0.46 - 0.8) - 1.6;
    dBody = max(drum, -cleft);
    dCowl = sdCappedCone(pLean - vec3(1.4, 0.0, 8.2), 1.8, 7.6, 4.4);
    dMount = sdChamferBox(pLean - vec3(-2.4, 0.0, 0.5), vec3(7.8, 1.2, 0.9), 0.3);
    dLens = sdOctahedron(p - vec3(0.6, 0.0, 13.8), 4.6);
  }

  return composePolyforkZones(dBody, dLens, dFittings, dFrame, dCowl, dMount);
}
`;

const CLOUD_GLSL = `// Faceted floating stone-and-cloud terrace pedestal for Theme 1 (Celestial Sky)
float sdCloudCushion(vec3 p) {
  float lowerRock = sdCappedCone(p - vec3(0.0, 0.0, 2.4), 2.4, 7.4, 11.6);
  float upperDeck = sdOctPrism(p - vec3(0.0, 0.0, 5.2), 11.2, 1.4);
  return min(lowerRock, upperDeck);
}

// Theme 1: Celestial Sky (Emerald Gilded Runes & Medieval Japan Kits — Andon Lantern, d20 Polyhedron, Tiered Pagoda & Runic Trophy)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float kw = ksNodeKnobWeight();
  float dFittings = sdCloudCushion(p);
  float dBody = 1e5;
  float dLens = 1e5;
  float dFrame = 1e5;
  float dCowl = 1e5;
  float dMount = 1e5;

  if (arch == 0) {
    // Andon Floor Lantern (andon-floor-lantern-b1b7ea): 4 hinoki timber corner posts + pitched hipped eave + glowing shoji core
    vec3 qPost = vec3(abs(p.x) - 4.8, abs(p.y) - 4.8, p.z - 14.5);
    float posts = sdChamferBox(qPost, vec3(0.95, 0.95, 7.4), 0.25);
    float crossRail = sdChamferBox(p - vec3(0.0, 0.0, 10.2), vec3(5.6, 5.6, 0.65), 0.2);
    dFrame = min(posts, crossRail);
    dBody = sdChamferBox(p - vec3(0.0, 0.0, 7.4), vec3(6.8, 6.8, 1.4), 0.5);
    float eavePlate = sdChamferBox(p - vec3(0.0, 0.0, 21.8), vec3(9.6 + kw * 0.8, 9.6 + kw * 0.8, 0.85), 0.4);
    float hipRoof = sdCappedCone(p - vec3(0.0, 0.0, 24.2), 2.2, 9.8, 3.2);
    dCowl = min(eavePlate, hipRoof);
    dMount = sdHexPrism(p - vec3(0.0, 0.0, 27.2), vec2(2.6, 1.2));
    float shojiCore = sdChamferBox(p - vec3(0.0, 0.0, 15.2), vec3(4.1, 4.1, 5.2), 0.6);
    float finialOrb = sdOctahedron(p - vec3(0.0, 0.0, 30.2 + bob * 0.6), 2.6);
    dLens = min(shojiCore, finialOrb);
  } else if (arch == 1) {
    // d20 Twenty-Sided Die (d20-twenty-sided-die-038f10): Gilded runic cradle + levitating faceted polyhedron die + orbiting runes
    dFrame = sdOctPrism(p - vec3(0.0, 0.0, 7.2), 7.8, 1.2);
    vec3 pDie = p - vec3(0.0, 0.0, 20.5 + bob * 1.1);
    pDie.xy = rot2D(time * 0.55 + phase) * pDie.xy;
    pDie.xz = rot2D(0.52) * pDie.xz;
    float ico = max(sdOctahedron(pDie, 10.8), sdChamferBox(pDie, vec3(6.6, 6.6, 6.6), 2.2));
    dBody = ico;
    dCowl = sdHexPrism(p - vec3(0.0, 0.0, 9.0), vec2(6.2, 1.0));
    vec3 pRing = p - vec3(0.0, 0.0, 20.5 + bob * 1.1);
    pRing.yz = rot2D(-0.48) * pRing.yz;
    dMount = sdTorus(pRing, vec2(9.4, 0.75));
    float ang = time * 1.05 + phase;
    vec2 orbitOff = vec2(cos(ang), sin(ang)) * 10.2;
    float pearl1 = sdOctahedron(p - vec3(orbitOff, 19.5 + bob), 2.5);
    float pearl2 = sdOctahedron(p - vec3(-orbitOff, 21.5 - bob), 2.5);
    float innerCore = sdSphere(p - vec3(0.0, 0.0, 20.5 + bob * 1.1), 5.2);
    dLens = min(innerCore, min(pearl1, pearl2));
  } else if (arch == 2) {
    // Tiered Pagoda (tiered-pagoda-f4ade0): White plaster keep + timber frame + 3 graduated flying eaves + gilded sorin spire
    vec3 qCol = vec3(abs(p.x) - 4.8, abs(p.y) - 4.8, p.z - 15.5);
    dFrame = sdChamferBox(qCol, vec3(0.85, 0.85, 9.2), 0.2);
    dBody = sdChamferBox(p - vec3(0.0, 0.0, 15.8), vec3(5.2, 5.2, 9.2), 0.6);
    float e1 = sdCappedCone(p - vec3(0.0, 0.0, 11.2), 1.4, 11.8 + kw * 0.8, 6.8);
    float e2 = sdCappedCone(p - vec3(0.0, 0.0, 17.8), 1.3, 9.8 + kw * 0.6, 5.6);
    float e3 = sdCappedCone(p - vec3(0.0, 0.0, 24.2), 1.3, 7.8 + kw * 0.4, 3.8);
    dCowl = min(e1, min(e2, e3));
    float sorinShaft = sdCappedCylinder(p - vec3(0.0, 0.0, 28.8), 1.1, 3.8);
    float sorinRing = sdHexPrism(p - vec3(0.0, 0.0, 27.6), vec2(2.6, 0.8));
    dMount = min(sorinShaft, sorinRing);
    float lanternBand = sdChamferBox(p - vec3(0.0, 0.0, 14.4), vec3(5.6, 5.6, 1.1), 0.3);
    float sunPearl = sdOctahedron(p - vec3(0.0, 0.0, 33.8 + bob * 0.6), 3.0);
    dLens = min(lanternBand, sunPearl);
  } else if (arch == 3) {
    // Natural 20 Trophy Plinth (natural-20-trophy-plinth-c31c9c): Stepped octagonal trophy base + runic moon-gate + gilded crest
    vec3 qButtress = vec3(abs(p.x) - 7.6, p.y, p.z - 12.2);
    dFrame = sdChamferBox(qButtress, vec3(1.8, 2.8, 5.8), 0.5);
    dBody = sdOctPrism(p - vec3(0.0, 0.0, 7.8), 8.8, 1.8);
    vec3 pGate = p - vec3(0.0, 0.0, 19.2);
    dCowl = sdTorus(pGate.xzy, vec2(9.6, 1.8));
    float topCrown = sdHexPrism(p - vec3(0.0, 0.0, 29.2), vec2(4.2, 1.1));
    float baseCollar = sdHexPrism(p - vec3(0.0, 0.0, 9.8), vec2(7.4, 0.8));
    dMount = min(topCrown, baseCollar);
    vec3 pSun = p - vec3(0.0, 0.0, 19.2 + bob);
    pSun.xy = rot2D(time * 0.7 + phase) * pSun.xy;
    dLens = sdOctahedron(pSun, 5.4);
  } else {
    // Single Die Vault Relic (single-die-vault-40dd5a): Cleaved runic reliquary pillar
    vec3 pCol = p - vec3(0.8, 0.0, 14.0);
    pCol.xz = rot2D(0.30) * pCol.xz;
    dFrame = sdChamferBox(p - vec3(0.0, 0.0, 7.4), vec3(7.2, 7.2, 1.4), 0.5);
    float vault = sdOctPrism(pCol, 5.8, 7.4);
    float cleft = abs(pCol.x * 0.8 + pCol.z * 0.45 - 0.6) - 1.5;
    dBody = max(vault, -cleft);
    dCowl = sdChamferBox(pCol - vec3(1.2, 0.0, 7.8), vec3(6.4, 6.4, 1.2), 0.4);
    dMount = sdHexPrism(p - vec3(-2.4, 0.0, 9.2), vec2(3.6, 0.9));
    dLens = sdOctahedron(p - vec3(1.4, 0.0, 15.2), 4.0);
  }

  return composePolyforkZones(dBody, dLens, dFittings, dFrame, dCowl, dMount);
}
`;

const MAINFRAME_GLSL = `// Theme 2: Cyber Metropolis (Chrome Arcology Transit Kit — Substation Cabinet, Holo Truss, Capsule Tower & Time Core Stabilizer)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float kw = ksNodeKnobWeight();
  float dFittings = sdChamferBox(p - vec3(0.0, 0.0, 1.6), vec3(12.0, 12.0, 1.6), 1.0);
  float dBody = 1e5;
  float dLens = 1e5;
  float dFrame = 1e5;
  float dCowl = 1e5;
  float dMount = 1e5;

  if (arch == 0) {
    // Utility Substation Cabinet (utility-substation-cabinet-1c903b): Arcology cabinet + side busbars + insulator bushings + telemetry strip
    vec3 qRib = vec3(abs(p.x) - 6.8, p.y, p.z - 13.8);
    dFrame = sdChamferBox(qRib, vec3(1.0, 5.2, 9.8), 0.3);
    float cabinet = sdChamferBox(p - vec3(0.0, 0.0, 14.2), vec3(6.2, 6.0, 10.6), 0.8);
    float louvres = sin(p.z * 2.4) * 0.42 * step(5.0, p.z) * step(p.z, 23.0);
    dBody = cabinet + louvres;
    dCowl = sdChamferBox(p - vec3(0.0, 0.0, 25.4), vec3(7.2 + kw * 0.5, 6.8, 1.3), 0.5);
    vec3 qBush = vec3(abs(p.x) - 3.4, 0.0, p.z - 27.6);
    dMount = sdHexPrism(qBush, vec2(1.4, 1.6));
    vec3 pCube = p - vec3(0.0, 0.0, 31.8 + bob);
    pCube.xy = rot2D(time * 0.9 + phase) * pCube.xy;
    float holoCube = sdChamferBox(pCube, vec3(3.2, 3.2, 3.2), 0.8);
    float neonCore = sdChamferBox(p - vec3(0.0, 0.0, 14.2), vec3(6.6, 1.3, 8.8), 0.3);
    dLens = min(holoCube, neonCore);
  } else if (arch == 1) {
    // Holo Billboard Frame (holo-billboard-frame-96e583): Truss gantry + emitter deck + tilted spinning faceted data cube
    vec3 qTruss = vec3(abs(p.x) - 8.2, 0.0, p.z - 12.0);
    float gantry = sdChamferBox(qTruss, vec3(1.2, 2.2, 8.8), 0.35);
    dFrame = gantry;
    vec3 pCube = p - vec3(0.0, 0.0, 20.5 + bob * 1.2);
    pCube.xy = rot2D(time * 0.8 + phase) * pCube.xy;
    pCube.xz = rot2D(0.68) * pCube.xz;
    pCube.yz = rot2D(0.62) * pCube.yz;
    dBody = sdChamferBox(pCube, vec3(6.2, 6.2, 6.2), 1.4);
    dCowl = sdChamferBox(p - vec3(0.0, 0.0, 4.4), vec3(9.4, 9.4, 1.6), 0.7);
    dMount = sdOctPrism(p - vec3(0.0, 0.0, 6.6), 7.6, 0.8);
    float innerCore = sdOctahedron(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), 6.4);
    float emitterRing = sdChamferBox(p - vec3(0.0, 0.0, 7.6), vec3(6.4, 6.4, 0.6), 0.3);
    dLens = min(innerCore, emitterRing);
  } else if (arch == 2) {
    // Capsule Residential Tower (capsule-residential-tower-80300b): Twin asymmetric arcology towers + structural spine + sky-bridge
    float spineL = sdChamferBox(p - vec3(-5.4, 0.0, 15.5), vec3(2.2, 6.0, 12.8), 0.4);
    float spineR = sdChamferBox(p - vec3(5.4, 0.0, 11.2), vec3(2.2, 6.0, 8.6), 0.4);
    dFrame = min(spineL, spineR);
    float towerL = sdChamferBox(p - vec3(-5.4, 0.0, 15.2), vec3(4.0, 5.2, 12.6), 0.8);
    float towerR = sdChamferBox(p - vec3(5.4, 0.0, 11.0), vec3(4.0, 5.2, 8.4), 0.8);
    dBody = min(towerL, towerR);
    float bridge = sdChamferBox(p - vec3(0.0, 0.0, 15.0), vec3(5.8, 2.8, 1.8), 0.4);
    float roofL = sdChamferBox(p - vec3(-5.4, 0.0, 28.4), vec3(4.4, 5.6, 1.0), 0.4);
    dCowl = min(bridge, roofL);
    float mast = sdCappedCylinder(p - vec3(-5.4, 0.0, 32.2), 0.9, 3.6);
    float collarR = sdChamferBox(p - vec3(5.4, 0.0, 20.0), vec3(4.3, 5.5, 0.8), 0.3);
    dMount = min(mast, collarR);
    float bridgeNeon = sdChamferBox(p - vec3(0.0, 0.0, 15.0), vec3(6.0, 3.1, 0.65), 0.2);
    float beaconTop = sdOctahedron(p - vec3(-5.4, 0.0, 36.6 + bob * 0.4), 2.2);
    dLens = min(bridgeNeon, beaconTop);
  } else if (arch == 3) {
    // Time Core Stabilizer (time-core-stabilizer-034ed1): 4 containment pylons + upper stabilizer ring + gyroscopic time core
    vec3 q = vec3(abs(p.x) - 6.8, abs(p.y) - 6.8, p.z - 14.0);
    dFrame = sdChamferBox(q, vec3(2.1, 2.1, 11.2), 0.6);
    dBody = sdOctPrism(p - vec3(0.0, 0.0, 5.2), 8.4, 2.2);
    float topFrame = sdChamferBox(p - vec3(0.0, 0.0, 25.5), vec3(9.2, 9.2, 1.5), 0.8);
    float frameHole = sdChamferBox(p - vec3(0.0, 0.0, 25.5), vec3(5.4, 5.4, 2.5), 0.4);
    dCowl = max(topFrame, -frameHole);
    vec3 pGyro = p - vec3(0.0, 0.0, 16.0 + bob);
    pGyro.xz = rot2D(time * 0.65 + phase) * pGyro.xz;
    dMount = min(sdTorus(pGyro, vec2(7.6, 0.85)), sdOctPrism(p - vec3(0.0, 0.0, 27.4), 6.2, 0.9));
    float aiCore = sdOctahedron(p - vec3(0.0, 0.0, 16.0 + bob), 5.6);
    float topBeacon = sdOctahedron(p - vec3(0.0, 0.0, 31.6 + bob * 0.6), 3.6);
    dLens = min(aiCore, topBeacon);
  } else {
    // Salvaged Machine Hull Section (salvaged-machine-hull-section-e18dc6): Shear-displaced hull + exposed bus core
    float sliceShift = (p.z > 10.0 && p.z < 18.0) ? 3.2 : ((p.z >= 18.0) ? -2.2 : 0.0);
    dFrame = sdChamferBox(vec3(abs(p.x) - 6.8, p.y, p.z - 9.0), vec3(1.1, 5.6, 6.2), 0.3);
    dBody = sdChamferBox(p - vec3(sliceShift, 0.0, 14.0), vec3(6.4, 6.4, 10.2), 0.8);
    dCowl = sdChamferBox(p - vec3(-2.2, 0.0, 24.8), vec3(6.8, 6.8, 1.2), 0.4);
    dMount = sdHexPrism(p - vec3(3.2, 0.0, 14.0), vec2(7.2, 0.9));
    dLens = sdChamferBox(p - vec3(0.0, 0.0, 14.0), vec3(4.2, 7.2, 2.2), 0.4);
  }

  return composePolyforkZones(dBody, dLens, dFittings, dFrame, dCowl, dMount);
}
`;

const OBELISK_GLSL = `// Theme 3: Monument Oasis (Easter Island Rapa Nui & Chronos Hearth Kits — Tupa Tower, Pipi Horeko Cairn, Ahu Ziggurat & Moai Portal)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float kw = ksNodeKnobWeight();
  float dFittings = sdChamferBox(p - vec3(0.0, 0.0, 1.8), vec3(12.4, 12.4, 1.8), 0.9);
  float dBody = 1e5;
  float dLens = 1e5;
  float dFrame = 1e5;
  float dCowl = 1e5;
  float dMount = 1e5;

  if (arch == 0) {
    // Tupa Stone Tower (tupa-stone-tower-801c13): Stepped basalt plinth + tapered masonry tower + lintel collar + sun pyramidion
    dFrame = sdOctPrism(p - vec3(0.0, 0.0, 4.8), 9.6, 1.6);
    float hNorm = clamp((p.z - 5.0) / 21.0, 0.0, 1.0);
    float halfW = mix(6.6, 3.6, hNorm);
    dBody = sdChamferBox(p - vec3(0.0, 0.0, 15.5), vec3(halfW, halfW, 9.8), 0.8);
    dCowl = sdChamferBox(p - vec3(0.0, 0.0, 25.6), vec3(4.8 + kw * 0.4, 4.8 + kw * 0.4, 1.2), 0.4);
    dMount = min(
      sdOctahedron((p - vec3(0.0, 0.0, 28.4)) * vec3(1.0, 1.0, 0.85), 4.6),
      sdChamferBox(p - vec3(0.0, 0.0, 11.2), vec3(6.2, 6.2, 0.85), 0.3)
    );
    float sunOrb = sdOctahedron(p - vec3(0.0, 0.0, 34.0 + bob * 0.8), 3.4);
    float hearthBand = sdChamferBox(p - vec3(0.0, 0.0, 8.0), vec3(6.6, 6.6, 0.75), 0.3);
    dLens = min(sunOrb, hearthBand);
  } else if (arch == 1) {
    // Pipi Horeko Cairn (pipi-horeko-cairn-f5db4b): Multi-tone stacked volcanic stone cairn + balanced sun prism
    dFrame = sdOctPrism(p - vec3(0.0, 0.0, 5.2), 9.2, 2.0);
    dBody = sdChamferBox(p - vec3(0.8, -0.5, 10.4), vec3(7.0, 7.0, 2.2), 1.2);
    dCowl = sdChamferBox(p - vec3(-0.7, 0.7, 15.2), vec3(5.4, 5.4, 2.0), 1.1);
    dMount = sdHexPrism(p - vec3(0.2, -0.2, 19.2), vec2(4.0, 1.4));
    vec3 pTop = p - vec3(0.0, 0.0, 25.4 + bob);
    pTop.xy = rot2D(time * 0.6 + phase) * pTop.xy;
    dLens = sdOctahedron(pTop, 5.0);
  } else if (arch == 2) {
    // Ahu Platform Ziggurat (ahu-platform-bay-ffe2b7): 4-tier stepped stone pyramid + processional stair ramp + altar beacon
    float stairs = sdChamferBox(p - vec3(0.0, 6.6, 9.4), vec3(2.6, 5.6, 6.2), 0.4);
    dFrame = stairs;
    float t1 = sdChamferBox(p - vec3(0.0, 0.0, 5.2), vec3(11.2, 11.2, 2.0), 0.6);
    float t3 = sdChamferBox(p - vec3(0.0, 0.0, 14.6), vec3(6.4, 6.4, 2.0), 0.6);
    dBody = min(t1, t3);
    float t2 = sdChamferBox(p - vec3(0.0, 0.0, 9.9), vec3(8.8, 8.8, 2.0), 0.6);
    dCowl = t2;
    float t4 = sdChamferBox(p - vec3(0.0, 0.0, 19.2), vec3(4.2, 4.2, 1.8), 0.5);
    dMount = t4;
    vec3 pSun = p - vec3(0.0, 0.0, 27.2 + bob);
    pSun.xy = rot2D(time * 0.75 + phase) * pSun.xy;
    dLens = sdOctahedron(pSun, 4.8);
  } else if (arch == 3) {
    // Standing Moai Portal (standing-moai-caa54f): Twin monolithic stone pillars + red-scoria pukao crown lintel + hearth sun
    vec3 qBase = vec3(abs(p.x) - 6.6, p.y, p.z - 5.5);
    dFrame = sdChamferBox(qBase, vec3(3.0, 4.0, 2.2), 0.5);
    vec3 qCol = vec3(abs(p.x) - 6.6, p.y, p.z - 14.5);
    dBody = sdChamferBox(qCol, vec3(2.4, 3.2, 8.8), 0.7);
    dCowl = sdChamferBox(p - vec3(0.0, 0.0, 24.4), vec3(10.6, 4.0, 2.0), 0.7);
    dMount = sdHexPrism(p - vec3(0.0, 0.0, 27.6), vec2(6.8, 1.4));
    dLens = sdOctahedron(p - vec3(0.0, 0.0, 15.0 + bob), 4.8);
  } else {
    // Fallen Moai Ruin (fallen-moai-800fbb): Toppled monolithic statue on broken ahu plinth + fractured pukao core
    dFrame = sdChamferBox(p - vec3(-3.2, 0.0, 5.2), vec3(4.2, 4.8, 2.0), 0.5);
    vec3 pLean = p - vec3(1.8, 0.0, 12.2);
    pLean.xz = rot2D(0.46) * pLean.xz;
    dBody = sdChamferBox(pLean, vec3(4.6, 4.4, 9.2), 0.8);
    dCowl = sdCappedCylinder(pLean - vec3(0.0, 0.0, 10.2), 4.2, 2.2);
    dMount = sdChamferBox(pLean - vec3(0.0, 0.0, -3.0), vec3(5.0, 4.8, 0.9), 0.3);
    dLens = sdOctahedron(p - vec3(-3.8, 0.0, 8.8), 3.8);
  }

  return composePolyforkZones(dBody, dLens, dFittings, dFrame, dCowl, dMount);
}
`;

const PLASTER_GLSL = `// Theme 4: Architectural Studio (3D UI Kit — Rotary Dial, Chamfered View-Cube, Display Riser, Axis-Triad & Bounding Cage)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float kw = ksNodeKnobWeight();
  float dFittings = sdChamferBox(p - vec3(0.0, 0.0, 1.8), vec3(11.8, 11.8, 1.8), 1.2);
  float dBody = 1e5;
  float dLens = 1e5;
  float dFrame = 1e5;
  float dCowl = 1e5;
  float dMount = 1e5;

  if (arch == 0) {
    // Rotary Dial (rotary-dial-981a5a): Dark-slate gauge base + knurled precision dial column + pointer cap + glowing tick ring
    dFrame = sdOctPrism(p - vec3(0.0, 0.0, 5.0), 9.8, 1.6);
    float dialDrum = sdOctPrism(p - vec3(0.0, 0.0, 15.2), 6.8, 8.6);
    float knurl = sin(atan(p.y, p.x) * 12.0) * 0.28 * step(8.0, p.z) * step(p.z, 22.0);
    dBody = dialDrum + knurl;
    dCowl = sdCappedCone(p - vec3(0.0, 0.0, 25.0), 1.6, 7.2 + kw * 0.5, 5.4);
    dMount = sdChamferBox(p - vec3(0.0, 3.2, 27.2), vec3(1.2, 3.6, 1.0), 0.3);
    float tickRing = sdTorus(p - vec3(0.0, 0.0, 7.2), vec2(8.8, 0.75));
    float apexPin = sdOctahedron(p - vec3(0.0, 0.0, 30.2 + bob * 0.5), 2.6);
    dLens = min(tickRing, apexPin);
  } else if (arch == 1) {
    // View Cube (view-cube-1f8553): Compass turntable ring + levitating chamfered 3D orientation cube + recessed bevels
    dFrame = sdOctPrism(p - vec3(0.0, 0.0, 5.0), 8.8, 1.5);
    vec3 pCube = p - vec3(0.0, 0.0, 19.5 + bob);
    pCube.xy = rot2D(time * 0.5 + phase) * pCube.xy;
    pCube.xz = rot2D(0.42) * pCube.xz;
    dBody = sdChamferBox(pCube, vec3(6.8, 6.8, 6.8), 1.8);
    dCowl = sdHexPrism(p - vec3(0.0, 0.0, 7.2), vec2(6.6, 1.0));
    dMount = sdTorus(p - vec3(0.0, 0.0, 19.5 + bob), vec2(10.2, 0.75));
    float faceDot = sdOctahedron(pCube, 5.2);
    float compassRing = sdTorus(p - vec3(0.0, 0.0, 5.6), vec2(9.2, 0.65));
    dLens = min(faceDot, compassRing);
  } else if (arch == 2) {
    // Tiered Display Riser (tiered-display-riser-4ead78): 3-stepped architectural maquette riser + precision gauge columns
    dFrame = sdChamferBox(vec3(abs(p.x) - 6.8, abs(p.y) - 6.8, p.z - 10.5), vec3(1.2, 1.2, 7.2), 0.3);
    float step1 = sdChamferBox(p - vec3(0.0, 0.0, 5.6), vec3(10.4, 10.4, 2.2), 0.7);
    float step2 = sdChamferBox(p - vec3(0.0, 0.0, 11.6), vec3(8.0, 8.0, 3.8), 0.7);
    float step3 = sdChamferBox(p - vec3(0.0, 0.0, 19.2), vec3(5.6, 5.6, 4.0), 0.6);
    dBody = min(step1, min(step2, step3));
    dCowl = sdChamferBox(p - vec3(0.0, 0.0, 24.4), vec3(6.4 + kw * 0.5, 6.4 + kw * 0.5, 1.2), 0.4);
    dMount = sdHexPrism(p - vec3(0.0, 0.0, 26.6), vec2(4.4, 1.0));
    dLens = min(
      sdOctahedron(p - vec3(0.0, 0.0, 30.8 + bob * 0.6), 3.4),
      sdChamferBox(p - vec3(0.0, 0.0, 15.6), vec3(6.2, 6.2, 0.65), 0.2)
    );
  } else if (arch == 3) {
    // Axis Triad & Waypoint Sanctuary (axis-triad-187443 + waypoint-beacon-23ba00): Orthogonal 3-axis gizmo + waypoint crystal
    vec3 pTriad = p - vec3(0.0, 0.0, 16.5);
    float axX = sdCapsuleSeg(pTriad, vec3(-9.5, 0.0, 0.0), vec3(9.5, 0.0, 0.0), 1.15);
    float axY = sdCapsuleSeg(pTriad, vec3(0.0, -9.5, 0.0), vec3(0.0, 9.5, 0.0), 1.15);
    dFrame = axX;
    dBody = sdOctPrism(p - vec3(0.0, 0.0, 5.6), 9.4, 2.2);
    dCowl = axY;
    vec3 pRing = p - vec3(0.0, 0.0, 19.5 + bob);
    pRing.xz = rot2D(time * 0.55 + phase) * pRing.xz;
    dMount = min(
      sdTorus(pRing, vec2(10.4, 0.85)),
      sdHexPrism(p - vec3(0.0, 0.0, 8.6), vec2(6.8, 1.0))
    );
    vec3 pBeacon = p - vec3(0.0, 0.0, 20.5 + bob);
    pBeacon.xy = rot2D(time * 0.75 + phase) * pBeacon.xy;
    dLens = sdOctahedron(pBeacon * vec3(1.0, 1.0, 0.78), 5.8);
  } else {
    // Bounding Box Cage Relic (bounding-box-cage-57c3d1): Cleaved maquette block + corner wireframe brackets + fault core
    vec3 pShard = p - vec3(0.8, 0.0, 13.5);
    pShard.xz = rot2D(0.32) * pShard.xz;
    vec3 qCorner = vec3(abs(p.x) - 6.8, abs(p.y) - 6.8, p.z - 12.5);
    dFrame = sdChamferBox(qCorner, vec3(0.95, 0.95, 8.8), 0.25);
    float block = sdChamferBox(pShard, vec3(5.8, 5.8, 7.6), 0.9);
    float cleft = abs(pShard.x * 0.8 + pShard.z * 0.45 - 0.8) - 1.5;
    dBody = max(block, -cleft);
    dCowl = sdChamferBox(p - vec3(0.0, 0.0, 5.0), vec3(8.4, 8.4, 1.4), 0.5);
    dMount = sdChamferBox(p - vec3(0.0, 0.0, 22.0), vec3(7.4, 7.4, 0.85), 0.3);
    dLens = sdOctahedron(p - vec3(0.6, 0.0, 14.0), 4.2);
  }

  return composePolyforkZones(dBody, dLens, dFittings, dFrame, dCowl, dMount);
}
`;

export const BUILTIN_SCULPTURE_MODULES: readonly SdfSculptureModule[] = [
  {
    id: "orrery",
    slot: "sculpture3d",
    chunk: { key: "sculpture.orrery", glsl: ORRERY_GLSL },
    // Polyfork Space Base Kit: Astro-titanium shell + copper-terracotta cowl + gunmetal tripod frame + cyan sky rim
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
    chunk: { key: "sculpture.cloud", glsl: CLOUD_GLSL },
    // Polyfork Emerald Gilded Runes & Medieval Japan Kits: Celadon-emerald jade + warm hinoki timber + gilded brass sky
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
    id: "mainframe",
    slot: "sculpture3d",
    chunk: { key: "sculpture.mainframe", glsl: MAINFRAME_GLSL },
    // Polyfork Chrome Arcology Transit Kit: Ceramic arcology shell + anodized slate-violet frame + cyber neon sky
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
    chunk: { key: "sculpture.obelisk", glsl: OBELISK_GLSL },
    // Polyfork Rapa Nui & Chronos Hearth Kits: Warm volcanic tuff & sandstone + patinated turquoise-bronze sky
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
    chunk: { key: "sculpture.plaster", glsl: PLASTER_GLSL },
    // Polyfork 3D UI Kit: Matte architectural ceramic white (`roughness = 0.62`) + dark-slate gauge base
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
