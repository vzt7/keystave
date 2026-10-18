/**
 * Pre-Built Low-Poly 3D Mesh Asset Catalog & Studio-Shaded Renderer (`meshes3d.ts`)
 *
 * Replaces cluttered procedural line/ring/wireframe decorations with clean, canonical
 * 3D indexed polyhedral & architectural mesh assets (lofted ring-stacks & polyhedra with
 * analytical 3D outward surface normals, backface culling, depth-sorted facets, and
 * theme-specific 3-point studio / CAD / astral material shaders).
 */

import { type KeystoneCameraRig3D, type ProjectedVertex3D } from "./cameraRig3d.ts";

export type MeshMaterialSlot = "plinth" | "body" | "crown" | "core";

export type NodeMeshArchetypeId =
  | "fact_monolith"
  | "note_prism_gem"
  | "decision_citadel"
  | "principle_sanctuary"
  | "falsified_relic";

/**
 * A lofted 3D polyhedral component defined by coaxially or eccentrically stacked polygon rings.
 * Each ring `k` specifies its local height `z`, horizontal radius `r`, optional XY offset `(ox, oy)`,
 * and per-component motion weights (`floatWeight`, `rotWeight`).
 */
export interface PrebuiltLoftedPart3D {
  slot: MeshMaterialSlot;
  sides: number;
  baseAngleRad: number;
  floatWeight: number;
  rotWeight: number;
  capTop: boolean;
  capBottom?: boolean;
  rings: Array<{
    z: number;
    r: number;
    ox?: number;
    oy?: number;
  }>;
}

export interface Prebuilt3DMeshAsset {
  id: NodeMeshArchetypeId;
  label: string;
  parts: PrebuiltLoftedPart3D[];
}

/**
 * Canonical Pre-Built 3D Mesh Asset Library for the 5 Keystone Node Archetypes.
 * Designed with clean architectural silhouettes (Monument Valley / Spline 3D aesthetic)
 * and zero extraneous wireframe cages, antennas, or orbital ring clutter.
 */
export const PREBUILT_3D_NODE_MESHES: Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset> = {
  // 1. FACT (`fact_monolith`): Clean Chamfered Hexagonal Prism Obelisk on a Hexagonal Pad
  fact_monolith: {
    id: "fact_monolith",
    label: "Chamfered Hexagonal Obelisk",
    parts: [
      {
        slot: "plinth",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 23.5 },
          { z: -0.5, r: 20.5 },
        ],
      },
      {
        slot: "body",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0.35,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 0, r: 14.5 },
          { z: 25, r: 10.8 },
        ],
      },
      {
        slot: "crown",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0.35,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 25, r: 10.8 },
          { z: 37, r: 0 },
        ],
      },
    ],
  },

  // 2. NOTE / HYPOTHESIS (`note_prism_gem`): Clean Levitating Cut Octagonal Gem Above a Minimalist Dish Pad
  note_prism_gem: {
    id: "note_prism_gem",
    label: "Levitating Cut Polyhedral Gem",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 22.5 },
          { z: -1, r: 18.5 },
        ],
      },
      {
        slot: "body",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 1.0,
        rotWeight: 0.75,
        capTop: false,
        rings: [
          { z: 5, r: 0 },
          { z: 16, r: 14.2 },
          { z: 23, r: 13.5 },
        ],
      },
      {
        slot: "crown",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 1.0,
        rotWeight: 0.75,
        capTop: true,
        rings: [
          { z: 23, r: 13.5 },
          { z: 32, r: 6.2 },
        ],
      },
    ],
  },

  // 3. DECISION / OUTCOME (`decision_citadel`): Cohesive Stepped Chamfered Bastion Tower
  decision_citadel: {
    id: "decision_citadel",
    label: "Stepped Architectural Bastion",
    parts: [
      {
        slot: "plinth",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 27.5 },
          { z: -0.5, r: 24.0 },
        ],
      },
      {
        slot: "body",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.25,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 0, r: 19.5 },
          { z: 13, r: 17.2 },
          { z: 17, r: 13.2 },
          { z: 30, r: 11.4 },
        ],
      },
      {
        slot: "crown",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.55,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 30, r: 11.4 },
          { z: 36.5, r: 6.8 },
        ],
      },
    ],
  },

  // 4. PRINCIPLE (`principle_sanctuary`): Two-Stepped Ziggurat Pedestal + Levitating Keystone Polyhedron
  principle_sanctuary: {
    id: "principle_sanctuary",
    label: "Sanctuary Pedestal & Levitating Keystone",
    parts: [
      {
        slot: "plinth",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 28.5 },
          { z: 1.5, r: 24.0 },
          { z: 3.0, r: 19.2 },
          { z: 9.0, r: 16.0 },
        ],
      },
      {
        slot: "core",
        sides: 4,
        baseAngleRad: 0,
        floatWeight: 1.0,
        rotWeight: 0.85,
        capTop: false,
        rings: [
          { z: 14, r: 0 },
          { z: 26, r: 12.2 },
        ],
      },
      {
        slot: "crown",
        sides: 4,
        baseAngleRad: 0,
        floatWeight: 1.0,
        rotWeight: 0.85,
        capTop: false,
        rings: [
          { z: 26, r: 12.2 },
          { z: 39, r: 0 },
        ],
      },
    ],
  },

  // 5. FALSIFIED (`falsified_relic`): Cleanly Cleaved Asymmetric Twin Shards on a Dark Plinth
  falsified_relic: {
    id: "falsified_relic",
    label: "Cleaved Monolith Relic",
    parts: [
      {
        slot: "plinth",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 23.0 },
          { z: -0.5, r: 20.0 },
        ],
      },
      {
        slot: "body",
        sides: 5,
        baseAngleRad: 0.25,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 10.5, ox: -5.5, oy: -2.5 },
          { z: 14, r: 8.2, ox: -7.5, oy: -3.5 },
          { z: 21, r: 3.5, ox: -9.0, oy: -4.2 },
        ],
      },
      {
        slot: "crown",
        sides: 5,
        baseAngleRad: -0.45,
        floatWeight: 0.35,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 1, r: 9.0, ox: 6.0, oy: 3.0 },
          { z: 11, r: 6.2, ox: 8.2, oy: 4.2 },
          { z: 15, r: 2.4, ox: 9.5, oy: 4.8 },
        ],
      },
    ],
  },
};

export interface ThemeMeshMaterialPalette {
  plinthBase: [number, number, number];
  bodyBase: [number, number, number];
  crownBase: [number, number, number];
  coreBase: [number, number, number];
  seamStroke: string;
  seamLineWidth: number;
  faceAlpha: number;
  ambientFloorGlow: string;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return [160, 160, 170];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function formatShadedRgb(
  rgb: [number, number, number],
  shadeFactor: number,
  specBoost: number,
  alpha = 1.0,
): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * shadeFactor + specBoost * 255)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * shadeFactor + specBoost * 255)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * shadeFactor + specBoost * 255)));
  if (alpha < 0.999) {
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Resolves the 3D material palette for a given `(theme, archetype, effectiveStatus, branchId, isFocused)`.
 * Differentiates the 3 themes via surface material & edge shader rather than noisy extra geometry.
 */
export function resolveMeshMaterialPalette(
  theme: string,
  archetype: NodeMeshArchetypeId,
  effectiveStatus: string,
  branchId: string,
  isFocused: boolean,
): ThemeMeshMaterialPalette {
  const isCad = theme === "blueprint_cad";
  const isAstro = theme === "outer_wilds_stars";
  const isWhatIf = branchId !== "main";

  // Base archetype chromatic identity
  let bodyHex = "#10B981";
  let crownHex = "#6EE7B7";
  let coreHex = "#34D399";

  if (effectiveStatus === "falsified" || archetype === "falsified_relic") {
    bodyHex = "#9F1239";
    crownHex = "#F43F5E";
    coreHex = "#FB7185";
  } else if (effectiveStatus === "stale") {
    bodyHex = "#B45309";
    crownHex = "#F59E0B";
    coreHex = "#FBBF24";
  } else if (isWhatIf) {
    bodyHex = "#0284C7";
    crownHex = "#38BDF8";
    coreHex = "#7DD3FC";
  } else if (archetype === "fact_monolith") {
    bodyHex = isCad ? "#0284C7" : "#059669";
    crownHex = isCad ? "#38BDF8" : "#34D399";
    coreHex = isCad ? "#7DD3FC" : "#6EE7B7";
  } else if (archetype === "note_prism_gem") {
    bodyHex = isAstro ? "#6366F1" : "#0284C7";
    crownHex = isAstro ? "#A78BFA" : "#38BDF8";
    coreHex = isAstro ? "#C4B5FD" : "#7DD3FC";
  } else if (archetype === "decision_citadel") {
    bodyHex = isCad ? "#0369A1" : "#4F46E5";
    crownHex = isCad ? "#38BDF8" : "#818CF8";
    coreHex = isCad ? "#BAE6FD" : "#A5B4FC";
  } else if (archetype === "principle_sanctuary") {
    bodyHex = "#B45309";
    crownHex = "#F59E0B";
    coreHex = "#FDE68A";
  }

  const plinthHex = isCad
    ? isFocused
      ? "#0F3156"
      : "#0A223D"
    : isAstro
      ? isFocused
        ? "#241E42"
        : "#17132B"
      : isFocused
        ? "#2A292E"
        : "#1E1D22";

  if (isCad) {
    // Blueprint CAD Theme: Translucent X-Ray acrylic solid + crisp technical cyan crease lines directly on mesh facets
    return {
      plinthBase: hexToRgbTuple(plinthHex),
      bodyBase: hexToRgbTuple(bodyHex),
      crownBase: hexToRgbTuple(crownHex),
      coreBase: hexToRgbTuple(coreHex),
      seamStroke: isFocused ? "rgba(186, 230, 253, 0.78)" : "rgba(56, 189, 248, 0.42)",
      seamLineWidth: isFocused ? 0.95 : 0.7,
      faceAlpha: 0.9,
      ambientFloorGlow: "rgba(56, 189, 248, 0.16)",
    };
  }

  if (isAstro) {
    // Deep Space Starfield Theme: Iridescent crystalline facets + luminous zenith glow
    return {
      plinthBase: hexToRgbTuple(plinthHex),
      bodyBase: hexToRgbTuple(bodyHex),
      crownBase: hexToRgbTuple(crownHex),
      coreBase: hexToRgbTuple(coreHex),
      seamStroke: isFocused ? "rgba(250, 249, 245, 0.45)" : "rgba(196, 181, 253, 0.18)",
      seamLineWidth: isFocused ? 0.85 : 0.55,
      faceAlpha: 0.96,
      ambientFloorGlow: "rgba(167, 139, 250, 0.18)",
    };
  }

  // Default Obsidian Dark Theme: Satin-matte studio lighting with ultra-clean, low-contrast facet seams
  return {
    plinthBase: hexToRgbTuple(plinthHex),
    bodyBase: hexToRgbTuple(bodyHex),
    crownBase: hexToRgbTuple(crownHex),
    coreBase: hexToRgbTuple(coreHex),
    seamStroke: isFocused ? "rgba(250, 249, 245, 0.42)" : "rgba(255, 255, 255, 0.11)",
    seamLineWidth: isFocused ? 0.85 : 0.55,
    faceAlpha: 1.0,
    ambientFloorGlow: "rgba(250, 249, 245, 0.08)",
  };
}

/**
 * Selects the canonical pre-built 3D mesh asset ID for a node based on its status and type.
 */
export function selectNodeMeshArchetype(
  nodeType: string,
  effectiveStatus: string,
  layer: number,
): NodeMeshArchetypeId {
  if (effectiveStatus === "falsified") {
    return "falsified_relic";
  }
  if (nodeType === "principle" || layer >= 5) {
    return "principle_sanctuary";
  }
  if (nodeType === "decision" || nodeType === "outcome") {
    return "decision_citadel";
  }
  if (nodeType === "fact") {
    return "fact_monolith";
  }
  return "note_prism_gem";
}

interface ProjectedMeshFace {
  pts: ProjectedVertex3D[];
  avgDepth: number;
  fill: string;
}

/**
 * Renders a pre-built 3D mesh asset (`Prebuilt3DMeshAsset`) at world coordinate `(wx, wy, wz)`
 * through `KeystoneCameraRig3D` using analytical 3D face normals, backface culling, painter's
 * depth sorting, and 3-point directional Lambertian + specular lighting.
 */
export function renderPrebuilt3DMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystoneCameraRig3D,
  asset: Prebuilt3DMeshAsset,
  palette: ThemeMeshMaterialPalette,
  wx: number,
  wy: number,
  wz: number,
  animTick: number,
  phase: number,
  scale = 1.0,
): { apexProjected: ProjectedVertex3D; renderedFaceCount: number } {
  const floatOffsetZ = Math.sin(animTick * 2.1 + phase) * 2.2;
  const spinAngle = animTick * 0.42 + phase;

  const visibleFaces: ProjectedMeshFace[] = [];
  let maxZ = wz + 32;

  const slotColor = (slot: MeshMaterialSlot): [number, number, number] => {
    if (slot === "plinth") return palette.plinthBase;
    if (slot === "crown") return palette.crownBase;
    if (slot === "core") return palette.coreBase;
    return palette.bodyBase;
  };

  for (const part of asset.parts) {
    const N = Math.max(3, part.sides);
    const partRot = part.baseAngleRad + part.rotWeight * spinAngle;
    const partFloatZ = part.floatWeight * floatOffsetZ;
    const baseRgb = slotColor(part.slot);

    // Precompute world-space and projected vertices for each ring of this lofted part
    const projectedRings: Array<{
      zWorld: number;
      rWorld: number;
      oxWorld: number;
      oyWorld: number;
      centerProj: ProjectedVertex3D;
      verts: ProjectedVertex3D[];
      angles: number[];
    }> = part.rings.map((ring) => {
      const zWorld = wz + (ring.z + partFloatZ) * scale;
      if (zWorld > maxZ) maxZ = zWorld;
      const rWorld = ring.r * scale;
      const oxWorld = (ring.ox ?? 0) * scale;
      const oyWorld = (ring.oy ?? 0) * scale;
      const centerProj = rig.projectPoint(wx + oxWorld, wy + oyWorld, zWorld);
      const verts: ProjectedVertex3D[] = [];
      const angles: number[] = [];
      for (let i = 0; i < N; i++) {
        const a = partRot + (i / N) * Math.PI * 2;
        angles.push(a);
        if (rWorld <= 1e-4) {
          verts.push(centerProj);
        } else {
          verts.push(
            rig.projectPoint(
              wx + oxWorld + Math.cos(a) * rWorld,
              wy + oyWorld + Math.sin(a) * rWorld,
              zWorld,
            ),
          );
        }
      }
      return { zWorld, rWorld, oxWorld, oyWorld, centerProj, verts, angles };
    });

    // Generate side facets between consecutive rings `k -> k + 1`
    for (let k = 0; k < projectedRings.length - 1; k++) {
      const rA = projectedRings[k];
      const rB = projectedRings[k + 1];
      const dz = rB.zWorld - rA.zWorld;
      const dr = rA.rWorld - rB.rWorld;
      const slopeLen = Math.hypot(dz, dr) || 1;
      const nz = dr / slopeLen;
      const nHorizMag = dz / slopeLen;

      for (let i = 0; i < N; i++) {
        const next = (i + 1) % N;
        const aMid = partRot + ((i + 0.5) / N) * Math.PI * 2;
        const nx = Math.cos(aMid) * nHorizMag;
        const ny = Math.sin(aMid) * nHorizMag;

        // 3D Backface culling against camera optical depthAxis
        const dotCam =
          nx * rig.depthAxis[0] + ny * rig.depthAxis[1] + nz * rig.depthAxis[2];
        if (dotCam >= 0.04) continue;

        // 3-Point Studio Directional Lighting in Camera-Relative Space:
        // Key light from Top-Left-Front (`camRight = -0.58`, `camUp = +0.52`, `nz = +0.62`)
        const camNx = nx * rig.rightAxis[0] + ny * rig.rightAxis[1];
        const keyDot = Math.max(0, -camNx * 0.55 + Math.max(0, nz) * 0.55 + (-dotCam) * 0.35);
        const rimDot = Math.max(0, camNx * 0.45 + Math.max(0, nz) * 0.25);
        const shadeFactor = 0.64 + keyDot * 0.46 + rimDot * 0.14 + (nz > 0 ? nz * 0.12 : nz * 0.08);
        const specBoost =
          part.slot === "crown" || part.slot === "core"
            ? Math.pow(Math.max(0, keyDot), 3.2) * 0.16
            : Math.pow(Math.max(0, keyDot), 4.0) * 0.06;

        let pts: ProjectedVertex3D[];
        if (rA.rWorld <= 1e-4) {
          pts = [rA.centerProj, rB.verts[i], rB.verts[next]];
        } else if (rB.rWorld <= 1e-4) {
          pts = [rA.verts[i], rA.verts[next], rB.centerProj];
        } else {
          pts = [rB.verts[next], rB.verts[i], rA.verts[i], rA.verts[next]];
        }

        const avgDepth =
          pts.reduce((acc, p) => acc + p.depth, 0) / pts.length;
        visibleFaces.push({
          pts,
          avgDepth,
          fill: formatShadedRgb(baseRgb, shadeFactor, specBoost, palette.faceAlpha),
        });
      }
    }

    // Optional flat top cap on the final ring (`nz = +1`)
    const topRing = projectedRings[projectedRings.length - 1];
    if (part.capTop && topRing && topRing.rWorld > 1e-4) {
      const avgDepth =
        topRing.verts.reduce((acc, p) => acc + p.depth, 0) / topRing.verts.length - 0.15;
      const topShade = part.slot === "plinth" ? 1.08 : 1.18;
      const topSpec = part.slot === "crown" ? 0.12 : 0.04;
      visibleFaces.push({
        pts: topRing.verts,
        avgDepth,
        fill: formatShadedRgb(baseRgb, topShade, topSpec, palette.faceAlpha),
      });
    }
  }

  // Painter's algorithm sort: far faces (`avgDepth` large) drawn before near faces (`avgDepth` small)
  visibleFaces.sort((a, b) => b.avgDepth - a.avgDepth);

  ctx.save();
  ctx.strokeStyle = palette.seamStroke;
  ctx.lineWidth = palette.seamLineWidth;
  ctx.lineJoin = "round";

  for (const face of visibleFaces) {
    ctx.fillStyle = face.fill;
    ctx.beginPath();
    ctx.moveTo(face.pts[0].x, face.pts[0].y);
    for (let i = 1; i < face.pts.length; i++) {
      ctx.lineTo(face.pts[i].x, face.pts[i].y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  return {
    apexProjected: rig.projectPoint(wx, wy, maxZ),
    renderedFaceCount: visibleFaces.length,
  };
}
