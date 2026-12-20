/**
 * Canvas2D node meshes & studio-shaded renderer (`meshes3d.ts`), drawn when WebGL2 is unavailable.
 *
 * Every node draws its layer form (`NODE_FORM_MESHES`, `docs/standards/frontend-and-canvas.md` §2), cleaved
 * when falsified and ringed when stale. A canvas theme's `meshFamily` module only picks the materials
 * (`NodeMeshFamilyId`): `plaster` (matte white plaster, default), `frosted` (frosted glass over a lit
 * core), `boardgame` (lacquered wood and enamel) or `contour` (survey-stone grey with a colored crown).
 */

import { type KeystaveCameraRig3D, type ProjectedVertex3D } from "./cameraRig3d.ts";
import { resolveWhatIfBranchVisualToken } from "./diffAndWhatIf.ts";

import {
  FALSIFIED_CLEAVE_HEIGHT,
  NODE_FORM_ARCHETYPES,
  NODE_FORM_TOP_Z,
  type NodeMeshArchetypeId,
} from "./sdf/nodeForms.ts";

export type MeshMaterialSlot = "plinth" | "frame" | "body" | "cowl" | "crown" | "core";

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

const QUARTER_TURN = Math.PI / 4;

/** A regular-polygon prism or loft part from `(z, r)` rings. */
function loft(
  slot: MeshMaterialSlot,
  sides: number,
  rings: Array<[z: number, r: number]>,
  options: {
    baseAngleRad?: number;
    floatWeight?: number;
    capTop?: boolean;
    ox?: number;
    oy?: number;
    offsets?: ReadonlyArray<readonly [ox: number, oy: number]>;
  } = {},
): PrebuiltLoftedPart3D {
  return {
    slot,
    sides,
    baseAngleRad: options.baseAngleRad ?? 0,
    floatWeight: options.floatWeight ?? 0,
    rotWeight: 0,
    capTop: options.capTop ?? true,
    rings: rings.map(([z, r], index) => {
      const offset = options.offsets?.[index];
      const ox = offset?.[0] ?? options.ox;
      const oy = offset?.[1] ?? options.oy;
      return {
        z,
        r,
        ...(ox !== undefined ? { ox } : {}),
        ...(oy !== undefined ? { oy } : {}),
      };
    }),
  };
}

/** The slim round coaster every fallback form stands on (the SDF pedestals vary by theme). */
const FALLBACK_PEDESTAL = loft("plinth", 12, [
  [0, 7.0],
  [1.4, 7.0],
]);

/**
 * The silhouette-first forms of `docs/standards/frontend-and-canvas.md` §3.2 as lofted regular
 * polygons, sized to match the 3-tier architectural skyline (`NODE_LAYER_FORM_GLSL`). `crown` parts
 * take the status or semantic class color. Slanted ring offsets keep the fork, checkmark and arrow
 * silhouettes readable in the Canvas2D fallback too.
 */
export const NODE_FORM_MESHES: Readonly<Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset>> = {
  fact_ashlar: {
    id: "fact_ashlar",
    label: "Evidence stack",
    parts: [
      FALLBACK_PEDESTAL,
      loft("body", 4, [[1.4, 9.8], [5.0, 9.8]], { baseAngleRad: QUARTER_TURN }),
      loft("body", 4, [[5.0, 8.8], [8.8, 8.8]], { baseAngleRad: QUARTER_TURN + 0.22 }),
      loft("crown", 4, [[8.8, 4.2], [9.5, 4.2]], { baseAngleRad: QUARTER_TURN + 0.22 }),
    ],
  },
  note_prism: {
    id: "note_prism",
    label: "Assertion orb",
    parts: [
      FALLBACK_PEDESTAL,
      loft("frame", 10, [[1.4, 2.6], [5.2, 2.9]]),
      loft("crown", 14, [[5.2, 2.7], [7.2, 3.8], [9.2, 3.9], [11.2, 2.9], [12.5, 0]], {
        capTop: false,
      }),
    ],
  },
  idea_capsule: {
    id: "idea_capsule",
    label: "Question hook",
    parts: [
      FALLBACK_PEDESTAL,
      loft("crown", 12, [[2.0, 0], [3.6, 1.6], [5.2, 0]], { floatWeight: 0.2, capTop: false }),
      loft("body", 10, [[6.4, 1.4], [9.2, 1.5]]),
      loft("body", 10, [[9.2, 1.4], [11.4, 1.6], [13.2, 1.4]], { ox: 1.7 }),
      loft("crown", 10, [[13.0, 3.3], [14.5, 2.6]]),
    ],
  },
  option_frame: {
    id: "option_frame",
    label: "Y fork",
    parts: [
      FALLBACK_PEDESTAL,
      loft("frame", 8, [[1.4, 1.2], [9.35, 1.2]]),
      loft("body", 8, [[9.35, 1.35], [16.25, 1.35]], {
        offsets: [
          [0, 0],
          [-8.3, 0],
        ],
      }),
      loft("body", 8, [[9.35, 1.35], [16.25, 1.35]], {
        offsets: [
          [0, 0],
          [8.3, 0],
        ],
      }),
      loft("crown", 8, [[16.25, 1.28], [18.5, 1.28]], { offsets: [[-8.3, 0], [-8.3, 0]] }),
      loft("crown", 8, [[16.25, 1.28], [18.5, 1.28]], { offsets: [[8.3, 0], [8.3, 0]] }),
    ],
  },
  decision_stave: {
    id: "decision_stave",
    label: "Checkmark",
    parts: [
      FALLBACK_PEDESTAL,
      loft("cowl", 12, [[1.4, 5.2], [4.4, 5.2]]),
      loft("crown", 10, [[4.8, 1.45], [12.8, 1.45]], {
        offsets: [
          [0, 0],
          [-7.2, 0],
        ],
      }),
      loft("crown", 10, [[4.8, 1.45], [19.2, 1.45]], {
        offsets: [
          [0, 0],
          [9.0, 0],
        ],
      }),
      loft("crown", 10, [[19.2, 1.7], [21.0, 1.7]], { offsets: [[9.0, 0], [10.4, 0]] }),
    ],
  },
  outcome_plinth: {
    id: "outcome_plinth",
    label: "Target disk",
    parts: [
      FALLBACK_PEDESTAL,
      loft("frame", 8, [[1.4, 1.8], [21.2, 1.8]]),
      loft("body", 12, [[21.2, 5.15], [22.15, 5.15]]),
      loft("crown", 12, [[22.0, 5.65], [22.55, 5.65]]),
      loft("cowl", 12, [[22.45, 2.45], [23.5, 2.45]]),
    ],
  },
  principle_keystone: {
    id: "principle_keystone",
    label: "Capped pillar",
    parts: [
      FALLBACK_PEDESTAL,
      loft("body", 4, [[1.4, 9.4], [5.2, 7.9]], { baseAngleRad: QUARTER_TURN }),
      loft("body", 8, [[5.2, 4.4], [21.6, 3.7]]),
      loft("body", 4, [[21.6, 5.2], [25.0, 9.4], [27.0, 10.0]], { baseAngleRad: QUARTER_TURN }),
      loft("crown", 4, [[27.0, 10.2], [28.0, 10.2]], { baseAngleRad: QUARTER_TURN }),
    ],
  },
  goal_beacon: {
    id: "goal_beacon",
    label: "Up-arrow beacon",
    parts: [
      FALLBACK_PEDESTAL,
      loft("frame", 8, [[1.4, 6.1], [4.6, 6.1]]),
      loft("body", 10, [[4.6, 5.2], [21.7, 3.2]]),
      loft("frame", 12, [[21.7, 4.55], [23.0, 4.55]]),
      loft("crown", 10, [[23.0, 1.35], [27.0, 1.35]]),
      loft("crown", 10, [[26.6, 1.2], [30.0, 1.2]], { offsets: [[0, 0], [-5.35, 0]] }),
      loft("crown", 10, [[26.6, 1.2], [30.0, 1.2]], { offsets: [[0, 0], [5.35, 0]] }),
      loft("cowl", 10, [[30.0, 0.8], [31.0, 0.8]]),
    ],
  },
};

/** Sideways slide and drop of a falsified form's upper part (as in the SDF `ksStatusForm`). */
const FALSIFIED_SLIDE = { ox: 2.4, oy: 0.6, dz: -0.5 } as const;

/**
 * A falsified node's form: every part is cut at `FALSIFIED_CLEAVE_HEIGHT` of `topZ`, the upper half slides
 * off, and a thin `crown` slab marks the cut face in the status color. Returns a new asset.
 */
export function buildFalsifiedMeshVariant(asset: Prebuilt3DMeshAsset, topZ: number): Prebuilt3DMeshAsset {
  const cutZ = topZ * FALSIFIED_CLEAVE_HEIGHT;
  const parts: PrebuiltLoftedPart3D[] = [];
  let cutFaceR = 0;
  for (const part of asset.parts) {
    const lower: PrebuiltLoftedPart3D["rings"] = [];
    const upper: PrebuiltLoftedPart3D["rings"] = [];
    part.rings.forEach((ring, i) => {
      const prev = part.rings[i - 1];
      if (prev && prev.z < cutZ && ring.z > cutZ) {
        const t = (cutZ - prev.z) / (ring.z - prev.z);
        const r = prev.r + (ring.r - prev.r) * t;
        lower.push({ z: cutZ, r });
        upper.push({ z: cutZ, r });
        cutFaceR = Math.max(cutFaceR, r);
      }
      (ring.z <= cutZ ? lower : upper).push({ ...ring });
    });
    if (lower.length >= 2) parts.push({ ...part, rings: lower, capTop: part.capTop || upper.length > 0 });
    if (upper.length >= 2) {
      parts.push({
        ...part,
        rings: upper.map((ring) => ({
          ...ring,
          z: ring.z + FALSIFIED_SLIDE.dz,
          ox: (ring.ox ?? 0) + FALSIFIED_SLIDE.ox,
          oy: (ring.oy ?? 0) + FALSIFIED_SLIDE.oy,
        })),
      });
    }
  }
  if (cutFaceR > 0) {
    parts.push(loft("crown", 12, [[cutZ, cutFaceR * 0.92], [cutZ + 0.25, cutFaceR * 0.92]]));
  }
  return { ...asset, label: `${asset.label} (falsified)`, parts };
}

/**
 * Canvas2D node mesh family drawn when WebGL2 is unavailable. Every family draws the same layer forms
 * (`NODE_FORM_MESHES`); a family only picks the materials (`resolveMeshMaterialPalette`).
 */
export type NodeMeshFamilyId = "plaster" | "frosted" | "boardgame" | "contour";

export const NODE_MESH_FAMILY_IDS: readonly NodeMeshFamilyId[] = ["plaster", "frosted", "boardgame", "contour"];

/** The fallback mesh of a layer form; every family shares the geometry. */
export function resolveNodeMesh(_family: NodeMeshFamilyId, archetype: NodeMeshArchetypeId): Prebuilt3DMeshAsset {
  return NODE_FORM_MESHES[archetype] ?? NODE_FORM_MESHES[NODE_FORM_ARCHETYPES[0]];
}

const falsifiedMeshCache = new Map<NodeMeshArchetypeId, Prebuilt3DMeshAsset>();

/** The fallback mesh for a node: its layer form, cleaved when the node is falsified. */
export function resolveNodeMeshForStatus(
  family: NodeMeshFamilyId,
  archetype: NodeMeshArchetypeId,
  effectiveStatus: string,
): Prebuilt3DMeshAsset {
  const asset = resolveNodeMesh(family, archetype);
  if (effectiveStatus !== "falsified") return asset;
  let broken = falsifiedMeshCache.get(archetype);
  if (!broken) {
    broken = buildFalsifiedMeshVariant(asset, NODE_FORM_TOP_Z[archetype]);
    falsifiedMeshCache.set(archetype, broken);
  }
  return broken;
}

/** A stale node's ring around the base of its form, as in the SDF status forms. */
export function drawStatusBaseRing(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  wx: number,
  wy: number,
  wz: number,
  colorHex: string,
  scale = 1.0,
): void {
  const segments = 40;
  ctx.save();
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = 1.4;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const pt = rig.projectPoint(wx + Math.cos(a) * 8.4 * scale, wy + Math.sin(a) * 8.4 * scale, wz + 0.7 * scale);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.stroke();
  ctx.restore();
}

/** The theme colors a mesh palette starts from before status and what-if colors override them. */
export interface MeshThemeAccent {
  /** Active mainline accent (`accent.primary`). */
  accentHex: string;
  /** Inner glow / crown highlight (`accent.core`). */
  coreHex: string;
}

export interface ThemeMeshMaterialPalette {
  plinthBase: [number, number, number];
  bodyBase: [number, number, number];
  crownBase: [number, number, number];
  coreBase: [number, number, number];
  seamStroke: string;
  seamLineWidth: number;
  faceAlpha: number;
  ambientFloorGlow: string;
  /** Center color of the soft contact shadow under the node. */
  contactShadowColor: string;
}

const CONTACT_SHADOW_DARK = "rgba(0, 0, 0, 0.42)";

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
 * Resolves the 3D material palette for `(family, themeAccent, effectiveStatus, branchId, isFocused)`.
 * `branchColors` is the branch's visual token from the active theme (`getWhatIfBranchVisualToken`).
 */
export function resolveMeshMaterialPalette(
  family: NodeMeshFamilyId,
  themeAccent: MeshThemeAccent,
  effectiveStatus: string,
  branchId: string,
  isFocused: boolean,
  branchColors?: { readonly accentHex: string; readonly textHex: string },
): ThemeMeshMaterialPalette {
  const isWhatIf = branchId !== "main";

  // Active nodes share the theme accent with their edges; status and what-if colors override it.
  let { accentHex, coreHex } = themeAccent;

  if (effectiveStatus === "falsified") {
    accentHex = "#F43F5E";
    coreHex = "#FB7185";
  } else if (effectiveStatus === "stale") {
    accentHex = "#F59E0B";
    coreHex = "#FBBF24";
  } else if (isWhatIf) {
    const wiToken = branchColors ?? resolveWhatIfBranchVisualToken(branchId);
    accentHex = wiToken.accentHex;
    coreHex = wiToken.textHex;
  }

  // `frosted`: Frosted Translucent Glass + Glowing Inner Core
  if (family === "frosted") {
    const accentRgb = hexToRgbTuple(accentHex);
    const frostedBody: [number, number, number] = [
      Math.round(145 + accentRgb[0] * 0.35),
      Math.round(162 + accentRgb[1] * 0.32),
      Math.round(188 + accentRgb[2] * 0.25),
    ];
    return {
      plinthBase: hexToRgbTuple(isFocused ? "#1E293B" : "#111827"),
      bodyBase: frostedBody,
      crownBase: hexToRgbTuple(coreHex),
      coreBase: hexToRgbTuple(coreHex),
      seamStroke: isFocused ? "rgba(224, 242, 254, 0.72)" : "rgba(186, 230, 253, 0.32)",
      seamLineWidth: isFocused ? 0.9 : 0.65,
      faceAlpha: 0.74,
      ambientFloorGlow: `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.24)`,
      // The glass shell glows onto the floor instead of casting a dark shadow.
      contactShadowColor: `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.24)`,
    };
  }

  // `boardgame`: Lacquered Wood & Enamel Designer Board Game Pieces
  if (family === "boardgame") {
    return {
      plinthBase: hexToRgbTuple(isFocused ? "#785233" : "#5C3D24"),
      bodyBase: hexToRgbTuple(accentHex),
      crownBase: hexToRgbTuple(coreHex),
      coreBase: hexToRgbTuple("#F5F0E6"),
      seamStroke: isFocused ? "rgba(254, 243, 199, 0.55)" : "rgba(30, 20, 12, 0.28)",
      seamLineWidth: isFocused ? 0.9 : 0.6,
      faceAlpha: 1.0,
      ambientFloorGlow: "rgba(217, 119, 6, 0.14)",
      contactShadowColor: CONTACT_SHADOW_DARK,
    };
  }

  // `contour`: Stepped Topographic Contour Relief + Survey Markers
  if (family === "contour") {
    return {
      plinthBase: hexToRgbTuple(isFocused ? "#3B5268" : "#2B3D4F"),
      bodyBase: hexToRgbTuple("#D6D1C4"),
      crownBase: hexToRgbTuple(accentHex),
      coreBase: hexToRgbTuple(coreHex),
      seamStroke: isFocused ? "rgba(186, 230, 253, 0.68)" : "rgba(148, 163, 184, 0.36)",
      seamLineWidth: isFocused ? 0.95 : 0.7,
      faceAlpha: 0.98,
      ambientFloorGlow: "rgba(56, 189, 248, 0.14)",
      contactShadowColor: CONTACT_SHADOW_DARK,
    };
  }

  // `plaster` (default): Architectural White Plaster Maquette + Single Status Accent
  return {
    plinthBase: hexToRgbTuple(isFocused ? "#CFC9BE" : "#BDB7AC"),
    bodyBase: hexToRgbTuple(effectiveStatus === "falsified" ? "#9E9A93" : "#F3F1EC"),
    crownBase: hexToRgbTuple(accentHex),
    coreBase: hexToRgbTuple(coreHex),
    seamStroke: isFocused ? "rgba(24, 24, 26, 0.32)" : "rgba(24, 24, 26, 0.14)",
    seamLineWidth: isFocused ? 0.8 : 0.5,
    faceAlpha: 1.0,
    ambientFloorGlow: "rgba(0, 0, 0, 0.22)",
    contactShadowColor: CONTACT_SHADOW_DARK,
  };
}
interface ProjectedMeshFace {
  pts: ProjectedVertex3D[];
  avgDepth: number;
  fill: string;
}

/**
 * Renders a 3D mesh asset (`Prebuilt3DMeshAsset`) at world coordinate `(wx, wy, wz)`
 * through `KeystaveCameraRig3D` using analytical 3D face normals, backface culling, painter's
 * depth sorting, and studio hemisphere + ambient occlusion shading.
 */
export function renderPrebuilt3DMesh(
  ctx: CanvasRenderingContext2D,
  rig: KeystaveCameraRig3D,
  asset: Prebuilt3DMeshAsset,
  palette: ThemeMeshMaterialPalette,
  wx: number,
  wy: number,
  wz: number,
  animTick: number,
  phase: number,
  scale = 1.0,
): { apexProjected: ProjectedVertex3D; renderedFaceCount: number } {
  const floatOffsetZ = Math.sin(animTick * 2.0 + phase) * 2.0;
  const spinAngle = animTick * 0.38 + phase;

  const visibleFaces: ProjectedMeshFace[] = [];
  let maxZ = wz + 32;

  const slotColor = (slot: MeshMaterialSlot): [number, number, number] => {
    if (slot === "plinth") return palette.plinthBase;
    if (slot === "frame") {
      return [
        Math.round(palette.plinthBase[0] * 0.65 + palette.bodyBase[0] * 0.35),
        Math.round(palette.plinthBase[1] * 0.65 + palette.bodyBase[1] * 0.35),
        Math.round(palette.plinthBase[2] * 0.65 + palette.bodyBase[2] * 0.35),
      ];
    }
    if (slot === "cowl") {
      return [
        Math.round(palette.bodyBase[0] * 0.78 + palette.crownBase[0] * 0.22),
        Math.round(palette.bodyBase[1] * 0.78 + palette.crownBase[1] * 0.22),
        Math.round(palette.bodyBase[2] * 0.78 + palette.crownBase[2] * 0.22),
      ];
    }
    if (slot === "crown") return palette.crownBase;
    if (slot === "core") return palette.coreBase;
    return palette.bodyBase;
  };

  for (const part of asset.parts) {
    const N = Math.max(3, part.sides);
    const partRot = part.baseAngleRad + part.rotWeight * spinAngle;
    const partFloatZ = part.floatWeight * floatOffsetZ;
    const baseRgb = slotColor(part.slot);
    const partAlpha = part.slot === "core" || part.slot === "plinth" ? 1.0 : palette.faceAlpha;

    const projectedRings: Array<{
      zWorld: number;
      rWorld: number;
      oxWorld: number;
      oyWorld: number;
      centerProj: ProjectedVertex3D;
      verts: ProjectedVertex3D[];
    }> = part.rings.map((ring) => {
      const zWorld = wz + (ring.z + partFloatZ) * scale;
      if (zWorld > maxZ) maxZ = zWorld;
      const rWorld = ring.r * scale;
      const oxWorld = (ring.ox ?? 0) * scale;
      const oyWorld = (ring.oy ?? 0) * scale;
      const centerProj = rig.projectPoint(wx + oxWorld, wy + oyWorld, zWorld);
      const verts: ProjectedVertex3D[] = [];
      for (let i = 0; i < N; i++) {
        const a = partRot + (i / N) * Math.PI * 2;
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
      return { zWorld, rWorld, oxWorld, oyWorld, centerProj, verts };
    });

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

        const dotCam =
          nx * rig.depthAxis[0] + ny * rig.depthAxis[1] + nz * rig.depthAxis[2];
        if (dotCam >= 0.04) continue;

        const camNx = nx * rig.rightAxis[0] + ny * rig.rightAxis[1];
        const keyDot = Math.max(0, -camNx * 0.55 + Math.max(0, nz) * 0.55 + (-dotCam) * 0.35);
        const rimDot = Math.max(0, camNx * 0.45 + Math.max(0, nz) * 0.25);
        const aoFactor = Math.min(1.0, Math.max(0.75, 0.78 + (rA.zWorld - wz) * 0.008));
        const shadeFactor =
          (0.66 + keyDot * 0.42 + rimDot * 0.12 + (nz > 0 ? nz * 0.1 : nz * 0.06)) * aoFactor;
        const specBoost =
          part.slot === "crown" || part.slot === "core"
            ? Math.pow(Math.max(0, keyDot), 3.2) * 0.16
            : Math.pow(Math.max(0, keyDot), 4.0) * 0.05;

        let pts: ProjectedVertex3D[];
        if (rA.rWorld <= 1e-4) {
          pts = [rA.centerProj, rB.verts[i], rB.verts[next]];
        } else if (rB.rWorld <= 1e-4) {
          pts = [rA.verts[i], rA.verts[next], rB.centerProj];
        } else {
          pts = [rB.verts[next], rB.verts[i], rA.verts[i], rA.verts[next]];
        }

        const avgDepth =
          pts.reduce((acc, p) => acc + p.depth, 0) / pts.length +
          (part.slot === "core" ? 0.5 : 0);
        visibleFaces.push({
          pts,
          avgDepth,
          fill: formatShadedRgb(baseRgb, shadeFactor, specBoost, partAlpha),
        });
      }
    }

    const topRing = projectedRings[projectedRings.length - 1];
    if (part.capTop && topRing && topRing.rWorld > 1e-4) {
      const avgDepth =
        topRing.verts.reduce((acc, p) => acc + p.depth, 0) / topRing.verts.length - 0.15;
      const topShade = part.slot === "plinth" ? 1.04 : 1.12;
      const topSpec = part.slot === "crown" ? 0.1 : 0.03;
      visibleFaces.push({
        pts: topRing.verts,
        avgDepth,
        fill: formatShadedRgb(baseRgb, topShade, topSpec, partAlpha),
      });
    }
  }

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
