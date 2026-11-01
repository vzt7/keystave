// Built-in `sculpture3d` modules: the SDF node sculptures (`sdfStudioRenderer.ts` pass 2).
// Geometry extracted unchanged from the former `mapSculpture<Theme>` functions; materials from the
// former `getThemeNodeMaterials` branches, recolored in the P4 redesign.
import type { SdfSculptureModule } from "./styleTypes.ts";

const ORRERY_GLSL = `// Theme 0: Deep Cosmos (宇宙星轨 — Armillary Orreries, Star Crystals & Observatory Domes)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float plinth = sdCappedCylinder(p - vec3(0.0, 0.0, 2.2), 11.8, 2.2);
  float dBody = plinth;
  float dAccent = 1e5;

  if (arch == 0) {
    // Dual-Gimbal Armillary Sphere Orrery (双环浑天仪)
    float stem = sdCappedCylinder(p - vec3(0.0, 0.0, 9.5), 4.6, 6.5);
    dBody = opSmoothUnion(plinth, stem, 0.8);
    vec3 pCenter = p - vec3(0.0, 0.0, 23.5 + bob);
    float core = sdSphere(pCenter, 5.2);
    vec3 r1 = pCenter;
    r1.xy = rot2D(time * 0.85 + phase) * r1.xy;
    r1.xz = rot2D(0.55) * r1.xz;
    vec3 r2 = pCenter;
    r2.xy = rot2D(-time * 0.65 - phase) * r2.xy;
    r2.yz = rot2D(-0.55) * r2.yz;
    float rings = min(sdTorus(r1, vec2(10.8, 0.9)), sdTorus(r2, vec2(8.6, 0.8)));
    dBody = min(dBody, rings);
    dAccent = core;
  } else if (arch == 1) {
    // Astral Bipyramid Star-Crystal & Equatorial Halo
    float baseCone = sdCappedCylinder(p - vec3(0.0, 0.0, 5.0), 8.2, 2.8);
    dBody = opSmoothUnion(plinth, baseCone, 0.8);
    vec3 pGem = p - vec3(0.0, 0.0, 20.5 + bob * 1.2);
    pGem.xy = rot2D(time * 0.6 + phase) * pGem.xy;
    float gem = sdOctahedron(pGem * vec3(1.0, 1.0, 0.72), 12.6);
    dBody = min(dBody, gem);
    float eqRing = sdTorus(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), vec2(11.6, 0.85));
    float core = sdSphere(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), 4.6);
    dAccent = min(eqRing, core);
  } else if (arch == 2) {
    // Deep-Space Observatory Dome & Radio Spire (天文台穹顶与信标塔)
    float drum = sdCappedCylinder(p - vec3(0.0, 0.0, 8.5), 10.2, 6.2);
    float dome = sdSphere(p - vec3(0.0, 0.0, 14.5), 10.0);
    float spire = sdCappedCylinder(p - vec3(5.2, 0.0, 21.0), 1.4, 9.5);
    dBody = opSmoothUnion(plinth, opSmoothUnion(drum, dome, 0.6), 0.6);
    dBody = min(dBody, spire);
    float beacon = sdSphere(p - vec3(5.2, 0.0, 32.5 + bob * 0.6), 2.8);
    float waistRing = sdTorus(p - vec3(0.0, 0.0, 14.2), vec2(10.6, 0.85));
    dAccent = min(beacon, waistRing);
  } else if (arch == 3) {
    // Grand Triple-Ring Planetarium (三环星象圣殿)
    float dial = sdCappedCylinder(p - vec3(0.0, 0.0, 5.2), 12.6, 3.0);
    vec3 pC = p - vec3(0.0, 0.0, 22.0 + bob);
    vec3 a1 = pC; a1.xz = rot2D(time * 0.5 + phase) * a1.xz;
    vec3 a2 = pC; a2.yz = rot2D(-time * 0.6 + phase) * a2.yz;
    float cage = min(sdTorus(a1, vec2(12.2, 1.0)), sdTorus(a2, vec2(9.8, 0.9)));
    dBody = min(opSmoothUnion(plinth, dial, 0.8), cage);
    vec3 pStar = pC;
    pStar.xy = rot2D(time * 0.8) * pStar.xy;
    dAccent = min(sdOctahedron(pStar, 6.8), sdTorus(p - vec3(0.0, 0.0, 8.2), vec2(11.4, 0.85)));
  } else {
    // Cleaved Asteroid Monolith
    vec3 pShard = p - vec3(0.0, 0.0, 14.5);
    pShard.xz = rot2D(0.28) * pShard.xz;
    float rock = sdOctahedron(pShard * vec3(1.0, 1.0, 0.75), 13.5);
    float cleft = abs(pShard.x * 0.8 + pShard.z * 0.45 - 1.0) - 1.5;
    dBody = opSmoothUnion(plinth, max(rock, -cleft), 0.7);
    dAccent = sdSphere(p - vec3(0.4, 0.0, 14.0), 4.2);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}
`;

// `orrery` and `plaster` share this geometry, so it compiles once.
const ORRERY = { key: "sculpture.orrery", glsl: ORRERY_GLSL };

const CLOUD_GLSL = `// Billowing 4-lobe 3D cloud cushion pedestal for Theme 1 (Celestial Sky)
float sdCloudCushion(vec3 p) {
  float c0 = sdSphere((p - vec3(0.0, 0.0, 4.0)) * vec3(1.0, 1.0, 1.45), 9.6);
  float c1 = sdSphere(p - vec3(6.8, 2.2, 3.2), 6.2);
  float c2 = sdSphere(p - vec3(-6.4, 2.8, 3.0), 6.0);
  float c3 = sdSphere(p - vec3(0.4, -6.4, 3.0), 5.8);
  return opSmoothUnion(opSmoothUnion(c0, c1, 2.6), opSmoothUnion(c2, c3, 2.6), 2.6);
}

// Theme 1: Celestial Sky (天空浮岛 — Billowing 3D Cloud Cushions, Flying-Eave Pagodas & Moon-Gates)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float cloudBase = sdCloudCushion(p);
  float dBody = cloudBase;
  float dAccent = 1e5;

  if (arch == 0) {
    // Sky Lantern Pagoda on Billowing Cloud (云端天灯阁)
    float coreShaft = sdRoundBox(p - vec3(0.0, 0.0, 14.0), vec3(5.6, 5.6, 6.5), 1.4);
    float roofEave = sdRoundBox(p - vec3(0.0, 0.0, 21.5), vec3(11.4, 11.4, 1.2), 1.0);
    float roofCap = sdOctahedron((p - vec3(0.0, 0.0, 24.5)) * vec3(0.75, 0.75, 1.3), 7.2);
    dBody = opSmoothUnion(cloudBase, min(coreShaft, opSmoothUnion(roofEave, roofCap, 1.2)), 1.6);
    float lanternHeart = sdSphere(p - vec3(0.0, 0.0, 14.5), 6.2);
    float finial = sdSphere(p - vec3(0.0, 0.0, 29.5 + bob), 3.0);
    dAccent = min(lanternHeart, finial);
  } else if (arch == 1) {
    // Twisted Wind-Chime Spire & Orbiting Jade Pearls (御风螺旋晶柱)
    vec3 pTwist = p - vec3(0.0, 0.0, 18.5 + bob);
    pTwist.xy = rot2D(pTwist.z * 0.12 + time * 0.6 + phase) * pTwist.xy;
    float spire = sdRoundBox(pTwist, vec3(4.5, 4.5, 10.5), 1.6);
    dBody = opSmoothUnion(cloudBase, spire, 1.8);
    float ang = time * 1.1 + phase;
    vec2 orbitOff = vec2(cos(ang), sin(ang)) * 9.6;
    float pearl1 = sdSphere(p - vec3(orbitOff, 17.5 + bob), 2.8);
    float pearl2 = sdSphere(p - vec3(-orbitOff, 21.5 - bob), 2.5);
    float topGem = sdOctahedron(p - vec3(0.0, 0.0, 32.0 + bob), 4.2);
    dAccent = min(topGem, min(pearl1, pearl2));
  } else if (arch == 2) {
    // Three-Tier Flying-Eave Sanctuary Pagoda (三层飞檐天阙)
    float core = sdRoundBox(p - vec3(0.0, 0.0, 16.0), vec3(5.8, 5.8, 9.5), 1.0);
    float eave1 = sdRoundBox(p - vec3(0.0, 0.0, 10.5), vec3(12.2, 12.2, 1.1), 0.9);
    float eave2 = sdRoundBox(p - vec3(0.0, 0.0, 17.5), vec3(9.8, 9.8, 1.0), 0.8);
    float eave3 = sdRoundBox(p - vec3(0.0, 0.0, 24.5), vec3(7.4, 7.4, 0.9), 0.7);
    dBody = opSmoothUnion(cloudBase, min(core, min(eave1, min(eave2, eave3))), 1.4);
    float sunPearl = sdSphere(p - vec3(0.0, 0.0, 31.0 + bob), 3.8);
    float eaveGlow = sdRoundBox(p - vec3(0.0, 0.0, 14.0), vec3(6.8, 6.8, 0.8), 0.6);
    dAccent = min(sunPearl, eaveGlow);
  } else if (arch == 3) {
    // Celestial Vertical Moon-Gate Archway on Cloud (云端月洞圣拱门)
    vec3 pGate = p - vec3(0.0, 0.0, 18.5);
    float moonArch = sdTorus(pGate.xzy, vec2(10.5, 2.1));
    dBody = opSmoothUnion(cloudBase, moonArch, 1.8);
    vec3 pSun = p - vec3(0.0, 0.0, 18.5 + bob);
    pSun.xy = rot2D(time * 0.7 + phase) * pSun.xy;
    dAccent = sdOctahedron(pSun, 5.6);
  } else {
    // Weathered Sky Pillar on Dispersed Cloud
    vec3 pCol = p - vec3(0.0, 0.0, 13.0);
    pCol.xz = rot2D(0.32) * pCol.xz;
    float brokenCol = sdCappedCylinder(pCol, 5.2, 7.5);
    dBody = opSmoothUnion(cloudBase, brokenCol, 1.6);
    dAccent = sdSphere(p - vec3(2.0, 0.0, 16.0), 3.6);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}
`;

const MAINFRAME_GLSL = `// Theme 2: Cyber Metropolis (赛博夜城 — Louvered Mainframes, Holo-Cubes & Twin Skyscrapers)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float pad = sdRoundBox(p - vec3(0.0, 0.0, 1.6), vec3(12.2, 12.2, 1.6), 1.0);
  float dBody = pad;
  float dAccent = 1e5;

  if (arch == 0) {
    // Louvered Blade-Server Mainframe Tower (赛博超算刀片塔)
    float tower = sdRoundBox(p - vec3(0.0, 0.0, 14.5), vec3(7.2, 7.2, 11.5), 0.8);
    float louvres = sin(p.z * 2.4) * 0.55;
    dBody = min(pad, tower + louvres * step(5.0, p.z) * step(p.z, 24.0));
    vec3 pCube = p - vec3(0.0, 0.0, 31.0 + bob);
    pCube.xy = rot2D(time * 0.9 + phase) * pCube.xy;
    float holoCube = sdRoundBox(pCube, vec3(3.6, 3.6, 3.6), 0.5);
    float neonCore = sdRoundBox(p - vec3(0.0, 0.0, 14.5), vec3(7.6, 1.4, 9.5), 0.3);
    dAccent = min(holoCube, neonCore);
  } else if (arch == 1) {
    // Holo-Projector Emitter & Tilted Spinning Data Cube (全息旋转数据魔方)
    float emitter = sdRoundBox(p - vec3(0.0, 0.0, 4.5), vec3(9.4, 9.4, 2.0), 0.8);
    dBody = min(pad, emitter);
    vec3 pCube = p - vec3(0.0, 0.0, 20.5 + bob * 1.2);
    pCube.xy = rot2D(time * 0.8 + phase) * pCube.xy;
    pCube.xz = rot2D(0.68) * pCube.xz;
    pCube.yz = rot2D(0.62) * pCube.yz;
    float outerCube = sdRoundBox(pCube, vec3(6.6, 6.6, 6.6), 0.8);
    dBody = min(dBody, outerCube);
    float innerCore = sdOctahedron(p - vec3(0.0, 0.0, 20.5 + bob * 1.2), 6.2);
    float emitterRing = sdRoundBox(p - vec3(0.0, 0.0, 6.8), vec3(6.8, 6.8, 0.6), 0.4);
    dAccent = min(innerCore, emitterRing);
  } else if (arch == 2) {
    // Twin Asymmetric Megacorp Skyscrapers + Elevated Skybridge (双子赛博摩天楼与天桥)
    float towerL = sdRoundBox(p - vec3(-5.2, 0.0, 15.5), vec3(4.0, 5.4, 13.0), 0.7);
    float towerR = sdRoundBox(p - vec3(5.2, 0.0, 11.0), vec3(4.0, 5.4, 8.5), 0.7);
    float bridge = sdRoundBox(p - vec3(0.0, 0.0, 15.0), vec3(5.6, 2.6, 1.8), 0.4);
    dBody = min(pad, min(min(towerL, towerR), bridge));
    float mast = sdCappedCylinder(p - vec3(-5.2, 0.0, 31.5), 0.9, 4.5);
    float bridgeNeon = sdRoundBox(p - vec3(0.0, 0.0, 15.0), vec3(5.8, 3.0, 0.65), 0.2);
    float roofCap = sdRoundBox(p - vec3(5.2, 0.0, 20.2), vec3(3.2, 4.4, 0.8), 0.3);
    dAccent = min(mast, min(bridgeNeon, roofCap));
  } else if (arch == 3) {
    // Four-Pylon AI Fusion Core Citadel (四柱AI聚变核心塔)
    vec3 q = vec3(abs(p.x) - 6.8, abs(p.y) - 6.8, p.z - 14.0);
    float pylons = sdRoundBox(q, vec3(2.2, 2.2, 11.5), 0.6);
    float topFrame = sdRoundBox(p - vec3(0.0, 0.0, 25.5), vec3(9.2, 9.2, 1.4), 0.8);
    float frameHole = sdRoundBox(p - vec3(0.0, 0.0, 25.5), vec3(5.4, 5.4, 2.5), 0.4);
    dBody = min(pad, min(pylons, max(topFrame, -frameHole)));
    float aiCore = sdSphere(p - vec3(0.0, 0.0, 15.5 + bob), 5.6);
    float topBeacon = sdOctahedron(p - vec3(0.0, 0.0, 31.5 + bob), 4.2);
    dAccent = min(aiCore, topBeacon);
  } else {
    // Glitch-Sliced Displaced Cyber Monolith (故障错位方尖碑)
    float sliceShift = (p.z > 10.0 && p.z < 18.0) ? 3.2 : ((p.z >= 18.0) ? -2.2 : 0.0);
    float glitchBox = sdRoundBox(p - vec3(sliceShift, 0.0, 14.0), vec3(6.8, 6.8, 10.5), 0.7);
    dBody = min(pad, glitchBox);
    dAccent = sdRoundBox(p - vec3(0.0, 0.0, 14.0), vec3(4.2, 7.4, 2.2), 0.4);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}
`;

const OBELISK_GLSL = `// Theme 3: Monument Oasis (纪念碑绿洲 — Tapered Obelisks, Totem Cairns, Ziggurats & Sacred Arches)
vec2 KS_FN(vec3 p, int arch, float time, float phase, float bob) {
  float plinth = sdRoundBox(p - vec3(0.0, 0.0, 1.8), vec3(12.6, 12.6, 1.8), 0.8);
  float dBody = plinth;
  float dAccent = 1e5;

  if (arch == 0) {
    // Tapered Monument Survey Obelisk & Pyramidion (纪念碑方尖碑)
    float hNorm = clamp((p.z - 3.0) / 24.0, 0.0, 1.0);
    float halfW = mix(6.4, 3.0, hNorm);
    float shaft = sdRoundBox(p - vec3(0.0, 0.0, 15.0), vec3(halfW, halfW, 11.5), 0.5);
    float cap = sdOctahedron((p - vec3(0.0, 0.0, 26.5)) * vec3(1.0, 1.0, 0.85), 4.6);
    dBody = min(plinth, min(shaft, cap));
    float sunOrb = sdSphere(p - vec3(0.0, 0.0, 33.0 + bob), 3.4);
    float band = sdRoundBox(p - vec3(0.0, 0.0, 8.0), vec3(6.2, 6.2, 0.75), 0.3);
    dAccent = min(sunOrb, band);
  } else if (arch == 1) {
    // Balanced Desert Totem Stone Cairn (绿洲四层叠石图腾)
    float s1 = sdRoundBox(p - vec3(0.0, 0.0, 5.5), vec3(8.8, 8.8, 2.4), 2.0);
    float s2 = sdRoundBox(p - vec3(1.0, -0.6, 11.0), vec3(6.8, 6.8, 2.2), 1.8);
    float s3 = sdRoundBox(p - vec3(-0.8, 0.8, 16.0), vec3(5.0, 5.0, 2.0), 1.6);
    dBody = min(plinth, min(s1, min(s2, s3)));
    vec3 pTop = p - vec3(0.0, 0.0, 24.0 + bob);
    pTop.xy = rot2D(time * 0.6 + phase) * pTop.xy;
    dAccent = sdOctahedron(pTop, 5.2);
  } else if (arch == 2) {
    // Four-Tier Stepped Mesoamerican Ziggurat Pyramid (四层阶梯太阳金字塔)
    float t1 = sdRoundBox(p - vec3(0.0, 0.0, 5.0), vec3(11.4, 11.4, 2.2), 0.6);
    float t2 = sdRoundBox(p - vec3(0.0, 0.0, 9.8), vec3(8.8, 8.8, 2.2), 0.6);
    float t3 = sdRoundBox(p - vec3(0.0, 0.0, 14.6), vec3(6.2, 6.2, 2.2), 0.6);
    float t4 = sdRoundBox(p - vec3(0.0, 0.0, 19.2), vec3(3.8, 3.8, 2.0), 0.5);
    float stairs = sdRoundBox(p - vec3(0.0, 6.0, 9.5), vec3(2.4, 5.8, 6.2), 0.3);
    dBody = min(plinth, min(min(min(t1, t2), min(t3, t4)), stairs));
    vec3 pSun = p - vec3(0.0, 0.0, 27.5 + bob);
    pSun.xy = rot2D(time * 0.75 + phase) * pSun.xy;
    dAccent = sdOctahedron(pSun, 5.0);
  } else if (arch == 3) {
    // Monument Valley Twin-Pillar Sacred Archway & Portal Sun (纪念碑双柱圣拱门)
    vec3 qCol = vec3(abs(p.x) - 6.6, p.y, p.z - 13.0);
    float pillars = sdRoundBox(qCol, vec3(2.4, 3.4, 10.5), 0.6);
    float lintel1 = sdRoundBox(p - vec3(0.0, 0.0, 24.5), vec3(10.4, 4.0, 2.0), 0.6);
    float lintel2 = sdRoundBox(p - vec3(0.0, 0.0, 27.5), vec3(7.0, 3.2, 1.4), 0.5);
    dBody = min(plinth, min(pillars, min(lintel1, lintel2)));
    float portalSun = sdSphere(p - vec3(0.0, 0.0, 14.5 + bob), 4.6);
    dAccent = portalSun;
  } else {
    // Toppled Desert Obelisk Ruin (断折方尖碑遗迹)
    vec3 pLean = p - vec3(1.5, 0.0, 12.5);
    pLean.xz = rot2D(0.42) * pLean.xz;
    float brokenShaft = sdRoundBox(pLean, vec3(4.8, 4.8, 9.5), 0.6);
    dBody = min(plinth, brokenShaft);
    dAccent = sdSphere(p - vec3(-3.5, 0.0, 7.5), 3.8);
  }
  return (dAccent < dBody) ? vec2(dAccent, 2.0) : vec2(dBody, 1.0);
}`;

export const BUILTIN_SCULPTURE_MODULES: readonly SdfSculptureModule[] = [
  {
    id: "orrery",
    slot: "sculpture3d",
    chunk: ORRERY,
    // Astral cyan-titanium orrery
    material: { bodyIdle: [0.16, 0.3, 0.48], bodyEmphasis: [0.26, 0.44, 0.64], sky: [0.36, 0.74, 1.0], ground: [0.1, 0.22, 0.38], roughness: 0.22, metallic: 0.5, subsurface: 0.26 },
  },
  {
    id: "cloud",
    slot: "sculpture3d",
    chunk: { key: "sculpture.cloud", glsl: CLOUD_GLSL },
    // Celadon-emerald jade ceramic
    material: { bodyIdle: [0.32, 0.56, 0.5], bodyEmphasis: [0.46, 0.72, 0.64], sky: [0.48, 0.84, 0.74], ground: [0.14, 0.36, 0.34], roughness: 0.26, metallic: 0.14, subsurface: 0.34 },
  },
  {
    id: "mainframe",
    slot: "sculpture3d",
    chunk: { key: "sculpture.mainframe", glsl: MAINFRAME_GLSL },
    // Electric violet-anodized titanium
    material: { bodyIdle: [0.26, 0.22, 0.48], bodyEmphasis: [0.38, 0.32, 0.64], sky: [0.56, 0.48, 1.0], ground: [0.12, 0.08, 0.26], roughness: 0.22, metallic: 0.46, subsurface: 0.3 },
  },
  {
    id: "obelisk",
    slot: "sculpture3d",
    chunk: { key: "sculpture.obelisk", glsl: OBELISK_GLSL },
    // Oasis turquoise-jade and patinated stone
    material: { bodyIdle: [0.22, 0.44, 0.42], bodyEmphasis: [0.32, 0.58, 0.55], sky: [0.38, 0.76, 0.72], ground: [0.14, 0.34, 0.32], roughness: 0.36, metallic: 0.16, subsurface: 0.28 },
  },
  {
    id: "plaster",
    slot: "sculpture3d",
    chunk: ORRERY,
    // Matte white plaster on the orrery forms (石墨工作台)
    material: { bodyIdle: [0.8, 0.79, 0.76], bodyEmphasis: [0.9, 0.89, 0.86], sky: [0.85, 0.85, 0.88], ground: [0.3, 0.3, 0.32], roughness: 0.62, metallic: 0, subsurface: 0.12 },
  },
];
