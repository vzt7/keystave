// Node form grammar (`docs/standards/frontend-and-canvas.md` §2): one silhouette per cognitive layer, the same
// in every theme and in both renderers (the SDF sculptures and the Canvas2D fallback meshes). Themes
// change material and pedestal only; a node's status changes its form (a falsified node is cleaved, a
// stale one wears a ring), never its archetype.

/** The five layer archetypes, in layer order; the index is the shader's `arch` code. */
export const NODE_FORM_ARCHETYPES = [
  /** Layer 1 · fact: a low, wide ashlar block, the foundation everything rests on. */
  "fact_ashlar",
  /** Layer 2 · note: a faceted prism with a crystal tip. */
  "note_prism",
  /** Layer 3 · idea: a capsule floating over a small socket. */
  "idea_capsule",
  /** Layer 4 · decision: an upright stave, a tall slab with a vertical inlay. */
  "decision_stave",
  /** Layer 5 · principle: a keystone wedge on a short column. */
  "principle_keystone",
] as const;

export type NodeMeshArchetypeId = (typeof NODE_FORM_ARCHETYPES)[number];

/**
 * Top of each form above the node's base, in sculpture units (before the node's weight scale). Forms
 * grow taller with the layer and stay under the edge and caption roof at `wz + 32 * scale`.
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
 * Archetype of a node from its mode's per-layer `mesh_shape`, so every node type a mode maps to a layer
 * (`决定`, `准则`, ...) gets that layer's form; a shape a custom mode invents falls back to the layer.
 */
export function selectNodeMeshArchetype(meshShape: string, layer: number): NodeMeshArchetypeId {
  switch (meshShape) {
    case "sphere":
      return "fact_ashlar";
    case "octahedron":
      return "note_prism";
    case "capsule":
      return "idea_capsule";
    case "monolith":
      return "decision_stave";
    case "hex_prism":
      return "principle_keystone";
  }
  if (layer >= 5) return "principle_keystone";
  if (layer === 4) return "decision_stave";
  if (layer === 3) return "idea_capsule";
  if (layer === 2) return "note_prism";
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
