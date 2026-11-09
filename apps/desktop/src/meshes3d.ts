/**
 * Canvas2D node mesh families & studio-shaded renderer (`meshes3d.ts`), drawn when WebGL2 is unavailable.
 *
 * A canvas theme picks one family through its `meshFamily` module (`NodeMeshFamilyId`):
 * - `plaster` (白膜建筑模型 / Plaster Maquette — Default): Matte white architectural plaster primitives
 *   (square column, sphere on cylinder pedestal, 3-stepped tower, sanctuary keystave, cleaved column)
 *   with a single status-colored accent cap/ring and soft ambient occlusion.
 * - `frosted` (玻璃光体 / Frosted Glass & Inner Light): Translucent frosted glass shells enclosing a
 *   luminous colored inner core that casts a soft colored light pool onto smoked-glass slabs.
 * - `boardgame` (桌游棋子 / Designer Board Game Pieces): Lathed lacquered wood & enamel game pieces
 *   (stacked tokens, pawn, castle rook, regal crown, toppled piece) on felt-inlaid wood boards.
 * - `contour` (地形等高线 / Topographic Relief & Survey Markers): Stepped laser-cut contour relief
 *   terraces topped by cartographic survey markers (obelisk, stone cairn, flag pin, lighthouse beacon).
 */

import { type KeystaveCameraRig3D, type ProjectedVertex3D } from "./cameraRig3d.ts";
import { resolveWhatIfBranchVisualToken } from "./diffAndWhatIf.ts";

export type MeshMaterialSlot = "plinth" | "frame" | "body" | "cowl" | "crown" | "core";

export type NodeMeshArchetypeId =
  | "fact_monolith"
  | "note_prism_gem"
  | "decision_citadel"
  | "principle_sanctuary"
  | "falsified_relic";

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
 * Family `plaster`: Architectural White Plaster Maquette Primitives
 */
export const MAQUETTE_3D_NODE_MESHES: Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset> = {
  // 1. FACT: Precision Faceted Column + Collar Frame + Overhanging Cowl + Status Accent Cap
  fact_monolith: {
    id: "fact_monolith",
    label: "Plaster Square Column",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 22.0 },
          { z: 0, r: 19.5 },
        ],
      },
      {
        slot: "frame",
        sides: 6,
        baseAngleRad: 0,
        floatWeight: 0.05,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 16.2 },
          { z: 6.5, r: 14.2 },
        ],
      },
      {
        slot: "body",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 6.5, r: 13.2 },
          { z: 25.5, r: 12.0 },
        ],
      },
      {
        slot: "cowl",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 25.5, r: 14.4 },
          { z: 29.0, r: 11.4 },
        ],
      },
      {
        slot: "crown",
        sides: 6,
        baseAngleRad: 0,
        floatWeight: 0.25,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 29.0, r: 9.8 },
          { z: 33.8, r: 7.2 },
        ],
      },
    ],
  },

  // 2. NOTE: Smooth Plaster Sphere Resting on Short Cylinder Pedestal + Thin Colored Collar Ring
  note_prism_gem: {
    id: "note_prism_gem",
    label: "Plaster Sphere on Cylinder Pedestal",
    parts: [
      {
        slot: "plinth",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 19.5 },
          { z: 4, r: 15.5 },
        ],
      },
      {
        slot: "crown",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0.2,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 4, r: 14.5 },
          { z: 7.2, r: 14.0 },
        ],
      },
      {
        slot: "body",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0.55,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 8, r: 6.5 },
          { z: 13, r: 13.2 },
          { z: 20, r: 15.0 },
          { z: 27, r: 12.5 },
          { z: 32, r: 5.2 },
        ],
      },
    ],
  },

  // 3. DECISION: 3-Stepped Architectural Plaster Tower + Colored Crown Cap
  decision_citadel: {
    id: "decision_citadel",
    label: "Three-Tier Stepped Plaster Tower",
    parts: [
      {
        slot: "plinth",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 26.0 },
          { z: 0, r: 23.0 },
        ],
      },
      {
        slot: "body",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 19.5 },
          { z: 11, r: 18.5 },
          { z: 11.5, r: 15.2 },
          { z: 22, r: 14.4 },
          { z: 22.5, r: 11.2 },
          { z: 32, r: 10.6 },
        ],
      },
      {
        slot: "crown",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.25,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 32, r: 11.0 },
          { z: 36.5, r: 9.8 },
        ],
      },
    ],
  },

  // 4. PRINCIPLE: Stepped Plaster Sanctuary Pedestal + Levitating Golden Keystave
  principle_sanctuary: {
    id: "principle_sanctuary",
    label: "Plaster Sanctuary & Golden Keystave",
    parts: [
      {
        slot: "plinth",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 27.0 },
          { z: 1, r: 23.5 },
        ],
      },
      {
        slot: "body",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.1,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 1, r: 19.0 },
          { z: 11, r: 16.0 },
        ],
      },
      {
        slot: "crown",
        sides: 4,
        baseAngleRad: 0,
        floatWeight: 1.0,
        rotWeight: 0.65,
        capTop: false,
        rings: [
          { z: 16, r: 0 },
          { z: 27, r: 12.2 },
          { z: 39, r: 0 },
        ],
      },
    ],
  },

  // 5. FALSIFIED: Cleaved Plaster Column with Crimson Fracture Core
  falsified_relic: {
    id: "falsified_relic",
    label: "Cleaved Plaster Column",
    parts: [
      {
        slot: "plinth",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 22.0 },
          { z: 0, r: 19.5 },
        ],
      },
      {
        slot: "body",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.1,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 10.2, ox: -5.2, oy: -2.2 },
          { z: 19, r: 7.5, ox: -8.0, oy: -3.5 },
        ],
      },
      {
        slot: "crown",
        sides: 4,
        baseAngleRad: Math.PI / 4 + 0.2,
        floatWeight: 0.25,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 8.8, ox: 5.5, oy: 2.6 },
          { z: 13, r: 5.8, ox: 8.4, oy: 4.0 },
        ],
      },
    ],
  },
};

/**
 * Family `frosted`: Frosted Glass Shells with Glowing Inner Light Cores
 */
export const GLASS_3D_NODE_MESHES: Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset> = {
  fact_monolith: {
    id: "fact_monolith",
    label: "Frosted Hex Crystal & Inner Core",
    parts: [
      {
        slot: "plinth",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 21.5 },
          { z: 0, r: 18.5 },
        ],
      },
      {
        slot: "core",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0.5,
        rotWeight: 0.35,
        capTop: false,
        rings: [
          { z: 6, r: 0 },
          { z: 17, r: 7.8 },
          { z: 28, r: 0 },
        ],
      },
      {
        slot: "body",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0.3,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 1, r: 14.2 },
          { z: 26, r: 12.0 },
          { z: 34, r: 5.2 },
        ],
      },
    ],
  },
  note_prism_gem: {
    id: "note_prism_gem",
    label: "Frosted Glass Orb & Luminous Nucleus",
    parts: [
      {
        slot: "plinth",
        sides: 10,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 20.0 },
          { z: 0, r: 16.5 },
        ],
      },
      {
        slot: "core",
        sides: 8,
        baseAngleRad: 0,
        floatWeight: 0.85,
        rotWeight: 0.65,
        capTop: false,
        rings: [
          { z: 11, r: 0 },
          { z: 19, r: 8.2 },
          { z: 27, r: 0 },
        ],
      },
      {
        slot: "body",
        sides: 10,
        baseAngleRad: 0,
        floatWeight: 0.75,
        rotWeight: 0.25,
        capTop: true,
        rings: [
          { z: 5, r: 6.5 },
          { z: 13, r: 14.5 },
          { z: 23, r: 14.5 },
          { z: 31, r: 6.0 },
        ],
      },
    ],
  },
  decision_citadel: {
    id: "decision_citadel",
    label: "Frosted Capsule Tower & Energy Pillar",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 24.5 },
          { z: 0, r: 21.0 },
        ],
      },
      {
        slot: "core",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0.4,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 4, r: 8.5 },
          { z: 28, r: 7.2 },
        ],
      },
      {
        slot: "body",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0.25,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 17.5 },
          { z: 24, r: 15.2 },
          { z: 34, r: 9.5 },
          { z: 38, r: 4.0 },
        ],
      },
    ],
  },
  principle_sanctuary: {
    id: "principle_sanctuary",
    label: "Faceted Glass Diamond & Golden Core",
    parts: [
      {
        slot: "plinth",
        sides: 6,
        baseAngleRad: Math.PI / 6,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 26.0 },
          { z: 2, r: 20.0 },
        ],
      },
      {
        slot: "core",
        sides: 4,
        baseAngleRad: 0,
        floatWeight: 1.0,
        rotWeight: 0.9,
        capTop: false,
        rings: [
          { z: 14, r: 0 },
          { z: 24, r: 9.2 },
          { z: 34, r: 0 },
        ],
      },
      {
        slot: "body",
        sides: 6,
        baseAngleRad: 0,
        floatWeight: 0.9,
        rotWeight: 0.45,
        capTop: true,
        rings: [
          { z: 9, r: 0 },
          { z: 22, r: 16.5 },
          { z: 33, r: 10.5 },
          { z: 39, r: 0 },
        ],
      },
    ],
  },
  falsified_relic: MAQUETTE_3D_NODE_MESHES.falsified_relic,
};

/**
 * Family `boardgame`: Designer Board Game Lathed Wood & Enamel Pieces
 */
export const TABLETOP_3D_NODE_MESHES: Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset> = {
  // 1. FACT: Stacked Board-Game Coins / Discs
  fact_monolith: {
    id: "fact_monolith",
    label: "Stacked Game Tokens",
    parts: [
      {
        slot: "plinth",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 22.0 },
          { z: 1, r: 20.5 },
        ],
      },
      {
        slot: "body",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0.1,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 1, r: 17.5 },
          { z: 9, r: 17.0 },
          { z: 10, r: 15.2 },
          { z: 18, r: 14.8 },
        ],
      },
      {
        slot: "crown",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0.25,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 19, r: 13.5 },
          { z: 26, r: 12.8 },
        ],
      },
    ],
  },

  // 2. NOTE: Classic Lathed Wooden Pawn Piece
  note_prism_gem: {
    id: "note_prism_gem",
    label: "Lathed Board Game Pawn",
    parts: [
      {
        slot: "plinth",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 21.5 },
          { z: 1, r: 18.5 },
        ],
      },
      {
        slot: "body",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 1, r: 15.5 },
          { z: 8, r: 11.2 },
          { z: 18, r: 6.8 },
          { z: 20, r: 10.5 },
        ],
      },
      {
        slot: "crown",
        sides: 12,
        baseAngleRad: 0,
        floatWeight: 0.2,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 20, r: 7.5 },
          { z: 26, r: 11.8 },
          { z: 32, r: 9.5 },
          { z: 35, r: 4.2 },
        ],
      },
    ],
  },

  // 3. DECISION: Castle Rook Piece with Flared Battlement Crown
  decision_citadel: {
    id: "decision_citadel",
    label: "Castle Rook Game Piece",
    parts: [
      {
        slot: "plinth",
        sides: 10,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 24.5 },
          { z: 1, r: 21.0 },
        ],
      },
      {
        slot: "body",
        sides: 10,
        baseAngleRad: 0,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 1, r: 17.5 },
          { z: 10, r: 14.0 },
          { z: 25, r: 12.2 },
        ],
      },
      {
        slot: "crown",
        sides: 10,
        baseAngleRad: 0,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 25, r: 15.8 },
          { z: 35, r: 15.5 },
        ],
      },
    ],
  },

  // 4. PRINCIPLE: Sovereign Crown Piece
  principle_sanctuary: {
    id: "principle_sanctuary",
    label: "Sovereign Crown Game Piece",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 25.0 },
          { z: 2, r: 21.5 },
        ],
      },
      {
        slot: "body",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0.2,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 2, r: 16.5 },
          { z: 16, r: 13.5 },
        ],
      },
      {
        slot: "crown",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0.35,
        rotWeight: 0.25,
        capTop: true,
        rings: [
          { z: 16, r: 13.5 },
          { z: 28, r: 19.2 },
          { z: 36, r: 8.5 },
        ],
      },
    ],
  },

  // 5. FALSIFIED: Toppled / Tipped Game Piece
  falsified_relic: {
    id: "falsified_relic",
    label: "Toppled Game Piece",
    parts: [
      {
        slot: "plinth",
        sides: 10,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -5, r: 21.0 },
          { z: 0, r: 18.5 },
        ],
      },
      {
        slot: "body",
        sides: 8,
        baseAngleRad: 0.3,
        floatWeight: 0.05,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 0, r: 11.5, ox: -6.0, oy: -2.0 },
          { z: 10, r: 8.5, ox: 3.5, oy: 1.5 },
          { z: 16, r: 6.5, ox: 9.5, oy: 3.8 },
        ],
      },
    ],
  },
};

/**
 * Family `contour`: Stepped Topographic Contour Relief & Survey Markers
 */
export const TERRAIN_3D_NODE_MESHES: Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset> = {
  // 1. FACT: 3-Layer Contour Relief Mound + Survey Obelisk
  fact_monolith: {
    id: "fact_monolith",
    label: "Contour Relief & Survey Obelisk",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 26.5 },
          { z: -2, r: 25.0 },
          { z: -1.5, r: 20.5 },
          { z: 2.5, r: 19.2 },
          { z: 3.0, r: 14.5 },
          { z: 6.5, r: 13.5 },
        ],
      },
      {
        slot: "body",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 6.5, r: 8.8 },
          { z: 27, r: 5.2 },
        ],
      },
      {
        slot: "crown",
        sides: 4,
        baseAngleRad: Math.PI / 4,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: false,
        rings: [
          { z: 27, r: 5.2 },
          { z: 35, r: 0 },
        ],
      },
    ],
  },

  // 2. NOTE: Contour Relief Mound + Stacked Stone Cairn
  note_prism_gem: {
    id: "note_prism_gem",
    label: "Contour Relief & Stone Cairn",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: 0,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 25.0 },
          { z: -1, r: 21.0 },
          { z: 0, r: 16.5 },
          { z: 4, r: 15.0 },
        ],
      },
      {
        slot: "body",
        sides: 7,
        baseAngleRad: 0.2,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 4, r: 12.2 },
          { z: 12, r: 10.5 },
          { z: 13, r: 8.8, ox: 1.0, oy: -0.5 },
          { z: 21, r: 7.2, ox: 0.5, oy: 0.5 },
        ],
      },
      {
        slot: "crown",
        sides: 6,
        baseAngleRad: 0.5,
        floatWeight: 0.35,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 22, r: 5.8 },
          { z: 29, r: 3.5 },
        ],
      },
    ],
  },

  // 3. DECISION: Stepped Contour Summit + Survey Beacon Flag
  decision_citadel: {
    id: "decision_citadel",
    label: "Contour Summit & Survey Beacon",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 28.0 },
          { z: -1, r: 24.5 },
          { z: 0, r: 19.5 },
          { z: 5, r: 18.0 },
          { z: 6, r: 13.5 },
          { z: 10, r: 12.5 },
        ],
      },
      {
        slot: "body",
        sides: 6,
        baseAngleRad: 0,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 10, r: 8.2 },
          { z: 26, r: 6.4 },
        ],
      },
      {
        slot: "crown",
        sides: 6,
        baseAngleRad: 0,
        floatWeight: 0.35,
        rotWeight: 0.4,
        capTop: true,
        rings: [
          { z: 26, r: 10.5 },
          { z: 35, r: 7.8 },
        ],
      },
    ],
  },

  // 4. PRINCIPLE: High Contour Mesa + Lighthouse Survey Lantern
  principle_sanctuary: {
    id: "principle_sanctuary",
    label: "Contour Mesa & Lighthouse Beacon",
    parts: [
      {
        slot: "plinth",
        sides: 8,
        baseAngleRad: Math.PI / 8,
        floatWeight: 0,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: -6, r: 29.0 },
          { z: -1, r: 25.0 },
          { z: 0, r: 20.5 },
          { z: 5, r: 18.5 },
          { z: 6, r: 14.5 },
          { z: 11, r: 13.5 },
        ],
      },
      {
        slot: "body",
        sides: 8,
        baseAngleRad: 0,
        floatWeight: 0.15,
        rotWeight: 0,
        capTop: true,
        rings: [
          { z: 11, r: 10.0 },
          { z: 25, r: 7.5 },
        ],
      },
      {
        slot: "crown",
        sides: 6,
        baseAngleRad: 0,
        floatWeight: 0.75,
        rotWeight: 0.75,
        capTop: false,
        rings: [
          { z: 26, r: 4.0 },
          { z: 32, r: 10.2 },
          { z: 39, r: 0 },
        ],
      },
    ],
  },

  falsified_relic: MAQUETTE_3D_NODE_MESHES.falsified_relic,
};

/**
 * Default export catalog (the `plaster` family of architectural white plaster models).
 */
export const PREBUILT_3D_NODE_MESHES: Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset> =
  MAQUETTE_3D_NODE_MESHES;

/**
 * Canvas2D node mesh family drawn when WebGL2 is unavailable: architectural plaster, frosted glass
 * shells, board game pieces or contour relief. A canvas theme picks one through its `meshFamily` module.
 */
export type NodeMeshFamilyId = "plaster" | "frosted" | "boardgame" | "contour";

const NODE_MESH_FAMILIES: Readonly<
  Record<NodeMeshFamilyId, Record<NodeMeshArchetypeId, Prebuilt3DMeshAsset>>
> = {
  plaster: MAQUETTE_3D_NODE_MESHES,
  frosted: GLASS_3D_NODE_MESHES,
  boardgame: TABLETOP_3D_NODE_MESHES,
  contour: TERRAIN_3D_NODE_MESHES,
};

export const NODE_MESH_FAMILY_IDS = Object.keys(NODE_MESH_FAMILIES) as readonly NodeMeshFamilyId[];

/**
 * Resolves the 3D mesh asset for `(family, archetype)`; an unknown family uses `plaster`.
 */
export function resolveNodeMesh(
  family: NodeMeshFamilyId,
  archetype: NodeMeshArchetypeId,
): Prebuilt3DMeshAsset {
  return (NODE_MESH_FAMILIES[family] ?? MAQUETTE_3D_NODE_MESHES)[archetype];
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
 * Resolves the 3D material palette for `(family, themeAccent, archetype, effectiveStatus, branchId, isFocused)`.
 * `branchColors` is the branch's visual token from the active theme (`getWhatIfBranchVisualToken`).
 */
export function resolveMeshMaterialPalette(
  family: NodeMeshFamilyId,
  themeAccent: MeshThemeAccent,
  archetype: NodeMeshArchetypeId,
  effectiveStatus: string,
  branchId: string,
  isFocused: boolean,
  branchColors?: { readonly accentHex: string; readonly textHex: string },
): ThemeMeshMaterialPalette {
  const isWhatIf = branchId !== "main";

  // Active nodes share the theme accent with their edges; status and what-if colors override it.
  let { accentHex, coreHex } = themeAccent;

  if (effectiveStatus === "falsified" || archetype === "falsified_relic") {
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

/**
 * Selects the canonical 3D mesh archetype ID for a node from its status and the mode's per-layer
 * `mesh_shape`, so every node type a mode maps to a layer (`决定`, `准则`, ...) gets that layer's
 * archetype. A shape a custom mode invents falls back to the layer. Mirrors `sculpture_archetype`
 * in `crates/keystave-renderer/src/renderer.rs`.
 */
export function selectNodeMeshArchetype(
  meshShape: string,
  effectiveStatus: string,
  layer: number,
): NodeMeshArchetypeId {
  if (effectiveStatus === "falsified") {
    return "falsified_relic";
  }
  switch (meshShape) {
    case "sphere":
      return "fact_monolith";
    case "octahedron":
    case "capsule":
      return "note_prism_gem";
    case "monolith":
      return "decision_citadel";
    case "hex_prism":
      return "principle_sanctuary";
  }
  if (layer >= 5) return "principle_sanctuary";
  if (layer === 4) return "decision_citadel";
  if (layer === 1) return "fact_monolith";
  return "note_prism_gem";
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
