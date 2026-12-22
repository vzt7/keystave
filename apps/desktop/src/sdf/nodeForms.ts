// Node form grammar (`docs/standards/frontend-and-canvas.md` §3.2): one silhouette per cognitive layer, the same
// in every theme and in both renderers (the SDF sculptures and the Canvas2D fallback meshes). Themes
// change material and pedestal only; a node's status changes its form (a falsified node is cleaved, a
// stale one wears a ring), never its archetype.

import type { NodeClass } from "../types.ts";

/** The eight shared 3D everyday-object figurines (1-to-1 with the 8 semantic `NodeClass` categories); index is shader `arch`. */
export const NODE_FORM_ARCHETYPES = [
  "fact_ashlar", // evidence · jigsaw piece
  "note_prism", // claim · speech bubble
  "idea_capsule", // question · question mark
  "option_frame", // option · forked arrows
  "decision_stave", // decision · mallet
  "outcome_plinth", // outcome · parcel
  "principle_keystone", // principle · open book
  "goal_beacon", // goal · target
] as const;

export type NodeMeshArchetypeId = (typeof NODE_FORM_ARCHETYPES)[number];

// Model units -> world units. The two sizes normalize the projected span at the home camera.
// The question mark keeps one transform so its dot stays fixed when the upper arc slips.
export const NODE_FORM_PLACEMENT = {
  fact_ashlar: { size: 15.5, brokenSize: 14.4, center: 16, top: 30 },
  note_prism: { size: 15.6, brokenSize: 13.3, center: 16, top: 30 },
  idea_capsule: { size: 13.6, brokenSize: 13.6, center: 16, top: 30 },
  option_frame: { size: 14.5, brokenSize: 10.6, center: 16, top: 30 },
  decision_stave: { size: 14.8, brokenSize: 13.0, center: 15, top: 31 },
  outcome_plinth: { size: 12.6, brokenSize: 11.0, center: 14, top: 25 },
  principle_keystone: { size: 12.3, brokenSize: 11.1, center: 11, top: 18 },
  goal_beacon: { size: 15.0, brokenSize: 13.3, center: 16, top: 30 },
} as const;

/** Shared edge routing and caption roof, including clearance for the displaced fragments. */
export const NODE_FORM_TOP_Z = Object.fromEntries(
  NODE_FORM_ARCHETYPES.map((id) => [id, NODE_FORM_PLACEMENT[id].top]),
) as Readonly<Record<NodeMeshArchetypeId, number>>;

/**
 * Archetype of a node from its `mesh_shape` or `NodeClass` (or layout `rank`), falling back deterministically
 * when a custom mode sets an unknown `mesh_shape`.
 */
export function selectNodeMeshArchetype(
  meshShape: string,
  classOrRank?: NodeClass | number,
): NodeMeshArchetypeId {
  switch (meshShape) {
    case "fact_ashlar":
    case "sphere":
    case "unclassified_wire":
      return "fact_ashlar";
    case "note_prism":
    case "octahedron":
      return "note_prism";
    case "idea_capsule":
    case "capsule":
      return "idea_capsule";
    case "option_frame":
    case "frame":
      return "option_frame";
    case "decision_stave":
    case "monolith":
      return "decision_stave";
    case "outcome_plinth":
    case "plinth":
      return "outcome_plinth";
    case "principle_keystone":
    case "hex_prism":
      return "principle_keystone";
    case "goal_beacon":
    case "beacon":
      return "goal_beacon";
  }
  if (typeof classOrRank === "string") {
    switch (classOrRank) {
      case "evidence":
      case "unclassified":
        return "fact_ashlar";
      case "claim":
        return "note_prism";
      case "question":
        return "idea_capsule";
      case "option":
        return "option_frame";
      case "decision":
        return "decision_stave";
      case "outcome":
        return "outcome_plinth";
      case "principle":
        return "principle_keystone";
      case "goal":
        return "goal_beacon";
    }
  }
  const rank = typeof classOrRank === "number" ? classOrRank : 1;
  if (rank >= 6) return "principle_keystone";
  if (rank === 5) return "outcome_plinth";
  if (rank === 4) return "decision_stave";
  if (rank === 3) return "option_frame";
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

/** The sculpture instance code: `arch + NODE_FORM_ARCHETYPES.length * statusForm` (the node shader splits it by `KS_ARCH_COUNT = 8`). */
export function encodeSculptureCode(archetype: NodeMeshArchetypeId, form: SculptureStatusForm): number {
  return NODE_FORM_ARCHETYPES.indexOf(archetype) + NODE_FORM_ARCHETYPES.length * STATUS_FORM_CODES[form];
}
