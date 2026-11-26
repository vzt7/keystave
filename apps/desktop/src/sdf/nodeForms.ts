// Node form grammar (`docs/standards/frontend-and-canvas.md` §2): one silhouette per cognitive layer, the same
// in every theme and in both renderers (the SDF sculptures and the Canvas2D fallback meshes). Themes
// change material and pedestal only; a node's status changes its form (a falsified node is cleaved, a
// stale one wears a ring), never its archetype.

import type { NodeClass } from "../types.ts";

/** The five 3D sculpture archetypes (Slice 4 adds `outcome_plinth`, `option_frame`, `goal_beacon`); index is shader `arch`. */
export const NODE_FORM_ARCHETYPES = [
  /** `evidence` / foundation: a low, wide ashlar block, the foundation everything rests on. */
  "fact_ashlar",
  /** `claim` / analysis: a faceted prism with a crystal tip. */
  "note_prism",
  /** `question` / `option` (placeholder in Slice 1): a capsule floating over a small socket. */
  "idea_capsule",
  /** `decision`: an upright stave, a tall slab with a vertical inlay. */
  "decision_stave",
  /** `principle` / `goal` (placeholder in Slice 1): a keystone wedge on a short column. */
  "principle_keystone",
] as const;

export type NodeMeshArchetypeId = (typeof NODE_FORM_ARCHETYPES)[number];

/**
 * Top of each form above the node's base, in sculpture units (before the node's weight scale). Forms
 * grow taller with semantic rank and stay under the edge and caption roof at `wz + 32 * scale`.
 */
export const NODE_FORM_TOP_Z: Readonly<Record<NodeMeshArchetypeId, number>> = {
  fact_ashlar: 12,
  note_prism: 21,
  idea_capsule: 23,
  decision_stave: 27,
  principle_keystone: 29,
};

/** Share of a form's height where a falsified node's cleave plane crosses its axis. */
export const FALSIFIED_CLEAVE_HEIGHT = 0.6;

/**
 * Archetype of a node from its `mesh_shape` or `NodeClass` (or layout `rank`), falling back deterministically
 * when a custom mode sets an unknown `mesh_shape`.
 */
export function selectNodeMeshArchetype(
  meshShape: string,
  classOrRank?: NodeClass | number,
): NodeMeshArchetypeId {
  switch (meshShape) {
    case "sphere":
    case "plinth":
      return "fact_ashlar";
    case "octahedron":
      return "note_prism";
    case "capsule":
    case "frame":
      return "idea_capsule";
    case "monolith":
      return "decision_stave";
    case "hex_prism":
    case "beacon":
      return "principle_keystone";
  }
  if (typeof classOrRank === "string") {
    switch (classOrRank) {
      case "evidence":
      case "outcome":
      case "unclassified":
        return "fact_ashlar";
      case "claim":
        return "note_prism";
      case "question":
      case "option":
        return "idea_capsule";
      case "decision":
        return "decision_stave";
      case "principle":
      case "goal":
        return "principle_keystone";
    }
  }
  const rank = typeof classOrRank === "number" ? classOrRank : 1;
  if (rank >= 6) return "principle_keystone";
  if (rank >= 4) return "decision_stave";
  if (rank === 3) return "idea_capsule";
  if (rank === 2) return "note_prism";
  return "fact_ashlar";
}

/** How a node's status changes its form: none, a base ring (stale) or a cleave (falsified). */
export type SculptureStatusForm = "none" | "stale" | "falsified";

const STATUS_FORM_CODES: Readonly<Record<SculptureStatusForm, number>> = {
  none: 0,
  stale: 1,
  falsified: 2,
};

export function resolveSculptureStatusForm(effectiveStatus: string): SculptureStatusForm {
  if (effectiveStatus === "falsified") return "falsified";
  if (effectiveStatus === "stale") return "stale";
  return "none";
}

/** The sculpture instance code: `arch + 5 * statusForm` (the node shader splits it again). */
export function encodeSculptureCode(archetype: NodeMeshArchetypeId, form: SculptureStatusForm): number {
  return NODE_FORM_ARCHETYPES.indexOf(archetype) + NODE_FORM_ARCHETYPES.length * STATUS_FORM_CODES[form];
}
