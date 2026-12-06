// Node form grammar (`docs/standards/frontend-and-canvas.md` §2): one silhouette per cognitive layer, the same
// in every theme and in both renderers (the SDF sculptures and the Canvas2D fallback meshes). Themes
// change material and pedestal only; a node's status changes its form (a falsified node is cleaved, a
// stale one wears a ring), never its archetype.

import type { NodeClass } from "../types.ts";

/** The eight shared 3D everyday-object figurines (1-to-1 with the 8 semantic `NodeClass` categories); index is shader `arch`. */
export const NODE_FORM_ARCHETYPES = [
  /** `evidence` (and `unclassified` fallback): staggered hardcover archive book stack with glowing bookmark. */
  "fact_ashlar",
  /** `claim`: studio lightbulb with threaded metal socket and warm glowing globe. */
  "note_prism",
  /** `question`: sculpted 3D question mark (`?`) with hovering jewel dot. */
  "idea_capsule",
  /** `option`: forked wayfinding signpost with two staggered angled arrow blades. */
  "option_frame",
  /** `decision`: tilted judge's gavel poised over a circular sound block. */
  "decision_stave",
  /** `outcome`: three-pillar architectural hourglass with glowing settled sand cone. */
  "outcome_plinth",
  /** `principle`: classical fluted Doric pillar with stepped plinth and crowned capital. */
  "principle_keystone",
  /** `goal`: maritime lighthouse with cantilevered gallery, glowing lantern room, and dome. */
  "goal_beacon",
] as const;

export type NodeMeshArchetypeId = (typeof NODE_FORM_ARCHETYPES)[number];

/**
 * Top of each form above the node's base, in sculpture units (before the node's weight scale). Forms
 * follow a 3-tier architectural skyline — grounded foundation (`9.5..14.5`), midground decisions/outcomes
 * (`18.5..23.5`), and towering landmarks (`28.0..31.0`) — staying under the edge/caption roof (`wz + 32 * scale`).
 */
export const NODE_FORM_TOP_Z: Readonly<Record<NodeMeshArchetypeId, number>> = {
  fact_ashlar: 9.5,
  note_prism: 12.5,
  idea_capsule: 14.5,
  option_frame: 18.5,
  decision_stave: 21.0,
  outcome_plinth: 23.5,
  principle_keystone: 28.0,
  goal_beacon: 31.0,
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
