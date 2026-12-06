// Node form grammar (`docs/standards/frontend-and-canvas.md` §2): one silhouette per cognitive layer in every
// theme and renderer, status shown by form, themes vary only material and pedestal.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NODE_MESH_FAMILY_IDS,
  buildFalsifiedMeshVariant,
  resolveNodeMesh,
  type Prebuilt3DMeshAsset,
} from "../../meshes3d.ts";
import {
  NODE_FORM_ARCHETYPES,
  NODE_FORM_TOP_Z,
  encodeSculptureCode,
  resolveSculptureStatusForm,
  selectNodeMeshArchetype,
} from "../../sdf/nodeForms.ts";
import { BUILTIN_SCULPTURE_MODULES } from "../../sdf/sculptureModules.ts";
import { listSdfStyleModules } from "../../sdf/styleRegistry.ts";
import {
  computeCaptionDepthAlpha3D,
  selectVisibleRestingCaptions3D,
  type Caption3DDeclutterCandidate,
} from "./captionDeclutter3d.ts";
import { buildSdfFragmentShaders } from "../../sdfStudioRenderer.ts";

/** The edge and caption anchor sits at `wz + 32 * scale` (`scene3d.ts` roof). */
const ROOF_Z = 32;

describe("semantic class archetypes", () => {
  it("map every mode mesh_shape and legacy shape cleanly to the 8 archetypes", () => {
    assert.equal(selectNodeMeshArchetype("fact_ashlar", "evidence"), "fact_ashlar");
    assert.equal(selectNodeMeshArchetype("note_prism", "claim"), "note_prism");
    assert.equal(selectNodeMeshArchetype("idea_capsule", "question"), "idea_capsule");
    assert.equal(selectNodeMeshArchetype("option_frame", "option"), "option_frame");
    assert.equal(selectNodeMeshArchetype("decision_stave", "decision"), "decision_stave");
    assert.equal(selectNodeMeshArchetype("outcome_plinth", "outcome"), "outcome_plinth");
    assert.equal(selectNodeMeshArchetype("principle_keystone", "principle"), "principle_keystone");
    assert.equal(selectNodeMeshArchetype("goal_beacon", "goal"), "goal_beacon");
    // Legacy shape compatibility
    assert.equal(selectNodeMeshArchetype("sphere", 1), "fact_ashlar");
    assert.equal(selectNodeMeshArchetype("octahedron", 2), "note_prism");
    assert.equal(selectNodeMeshArchetype("capsule", 2), "idea_capsule");
    assert.equal(selectNodeMeshArchetype("frame", 3), "option_frame");
    assert.equal(selectNodeMeshArchetype("monolith", 4), "decision_stave");
    assert.equal(selectNodeMeshArchetype("plinth", 5), "outcome_plinth");
    assert.equal(selectNodeMeshArchetype("hex_prism", 6), "principle_keystone");
    assert.equal(selectNodeMeshArchetype("beacon", 6), "goal_beacon");
  });

  it("fall back to semantic class or rank for a shape a custom mode invents", () => {
    assert.deepEqual(
      (["evidence", "claim", "question", "option", "decision", "outcome", "principle", "goal"] as const).map(
        (cls) => selectNodeMeshArchetype("torus", cls),
      ),
      [
        "fact_ashlar",
        "note_prism",
        "idea_capsule",
        "option_frame",
        "decision_stave",
        "outcome_plinth",
        "principle_keystone",
        "goal_beacon",
      ],
    );
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 9].map((rank) => selectNodeMeshArchetype("torus", rank)),
      [
        "fact_ashlar",
        "note_prism",
        "option_frame",
        "decision_stave",
        "outcome_plinth",
        "principle_keystone",
        "principle_keystone",
      ],
    );
    assert.equal(selectNodeMeshArchetype("", 0), "fact_ashlar");
    assert.equal(selectNodeMeshArchetype("", "unclassified"), "fact_ashlar");
  });

  it("grow taller across the 8 archetypes as a 3-tier architectural skyline under the edge roof", () => {
    const tops = NODE_FORM_ARCHETYPES.map((archetype) => NODE_FORM_TOP_Z[archetype]);
    for (let i = 1; i < tops.length; i++) {
      assert.ok(tops[i]! > tops[i - 1]!, `${NODE_FORM_ARCHETYPES[i]} is taller than ${NODE_FORM_ARCHETYPES[i - 1]}`);
    }
    assert.ok(tops[tops.length - 1]! < ROOF_Z);
    assert.ok(
      NODE_FORM_TOP_Z.goal_beacon / NODE_FORM_TOP_Z.fact_ashlar >= 2.5,
      "skyline landmarks tower clearly above foundation figurines",
    );
  });

  it("encode all 8 archetypes and the status form in one instance code", () => {
    assert.deepEqual(NODE_FORM_ARCHETYPES, [
      "fact_ashlar",
      "note_prism",
      "idea_capsule",
      "option_frame",
      "decision_stave",
      "outcome_plinth",
      "principle_keystone",
      "goal_beacon",
    ]);
    assert.equal(resolveSculptureStatusForm("active"), "none");
    assert.equal(resolveSculptureStatusForm("stale"), "stale");
    assert.equal(resolveSculptureStatusForm("falsified"), "falsified");
    assert.equal(encodeSculptureCode("fact_ashlar", "none"), 0);
    assert.equal(encodeSculptureCode("decision_stave", "none"), 4);
    assert.equal(encodeSculptureCode("idea_capsule", "stale"), 10);
    assert.equal(encodeSculptureCode("goal_beacon", "falsified"), 23);
  });
});

describe("SDF sculpture modules", () => {
  it("draw the shared layer forms on their own pedestal", () => {
    for (const module of BUILTIN_SCULPTURE_MODULES) {
      assert.ok(module.chunk.glsl.includes("ksLayerForm(p, arch, bob)"), `${module.id} uses the shared forms`);
    }
    const shaders = buildSdfFragmentShaders([
      ...listSdfStyleModules("backdrop3d"),
      ...listSdfStyleModules("territory3d"),
      ...listSdfStyleModules("sculpture3d"),
    ]);
    assert.equal(shaders.node.match(/vec2 ksLayerForm\(/g)?.length, 1, "the forms are defined once per pass");
    assert.ok(shaders.node.includes("float sdTorusArcXZ("), "exact arc helper powers the sculpted question mark");
    assert.ok(shaders.node.includes("float sdArrowBlade("), "signpost arrow helper powers the option figurine");
    assert.ok(shaders.node.includes("vec2 ksStatusForm("), "status forms wrap every module");
    assert.ok(!/composePolyforkZones|sdTripodStruts/.test(shaders.node), "the retired kits are gone");
  });

  it("keep a distinct material per theme", () => {
    const bodies = new Set(BUILTIN_SCULPTURE_MODULES.map((module) => module.material.bodyIdle.join(",")));
    assert.equal(bodies.size, BUILTIN_SCULPTURE_MODULES.length);
  });
});

describe("Canvas2D fallback meshes", () => {
  const topOf = (asset: Prebuilt3DMeshAsset): number =>
    Math.max(...asset.parts.flatMap((part) => part.rings.map((ring) => ring.z)));

  it("share one geometry across mesh families", () => {
    for (const archetype of NODE_FORM_ARCHETYPES) {
      const plaster = resolveNodeMesh("plaster", archetype);
      for (const family of NODE_MESH_FAMILY_IDS) {
        assert.equal(resolveNodeMesh(family, archetype), plaster, `${family} / ${archetype}`);
      }
    }
  });

  it("match the SDF form heights", () => {
    for (const archetype of NODE_FORM_ARCHETYPES) {
      assert.ok(
        Math.abs(topOf(resolveNodeMesh("plaster", archetype)) - NODE_FORM_TOP_Z[archetype]) <= 1,
        `${archetype} top`,
      );
    }
  });

  it("break a falsified node's upper part off its base, leaving the original asset alone", () => {
    const stave = resolveNodeMesh("plaster", "decision_stave");
    const before = JSON.stringify(stave);
    const broken = buildFalsifiedMeshVariant(stave, NODE_FORM_TOP_Z.decision_stave);
    assert.equal(JSON.stringify(stave), before, "the shared asset is not mutated");
    const rings = broken.parts.flatMap((part) => part.rings);
    const cut = NODE_FORM_TOP_Z.decision_stave * 0.6;
    assert.ok(rings.filter((ring) => ring.z < cut - 1).every((ring) => !ring.ox), "the base stays put");
    assert.ok(rings.some((ring) => (ring.ox ?? 0) > 1), "the upper part slides off");
  });
});

describe("3D resting caption decluttering & depth cueing", () => {
  const mkCand = (
    cleanId: string,
    overrides: Partial<Caption3DDeclutterCandidate> = {},
  ): Caption3DDeclutterCandidate => ({
    cleanId,
    topX: 0,
    topY: 0,
    depth: 100,
    nodeWeight: 0.2,
    nodeClass: "evidence",
    effectiveStatus: "active",
    isWhatIf: false,
    isOtherDoc: false,
    forceKeep: false,
    estWidth: 100,
    estHeight: 21,
    ...overrides,
  });

  it("always retains focused/forced captions and hides colliding lower-priority resting pills", () => {
    const visible = selectVisibleRestingCaptions3D(
      [
        mkCand("bg-evidence", { topX: 100, topY: 100, depth: 320, nodeClass: "evidence" }),
        mkCand("fg-goal", { topX: 108, topY: 104, depth: 120, nodeClass: "goal", nodeWeight: 0.8 }),
        mkCand("forced-node", { topX: 250, topY: 100, depth: 400, forceKeep: true }),
        mkCand("collides-forced", { topX: 255, topY: 102, depth: 50, nodeClass: "goal", nodeWeight: 1 }),
        mkCand("far-clear", { topX: 460, topY: 100, depth: 300 }),
      ],
      1.0,
      new Set(),
    );
    assert.equal(visible.has("fg-goal"), true, "higher-tier foreground landmark wins over colliding evidence");
    assert.equal(visible.has("bg-evidence"), false, "colliding low-priority resting pill is hidden");
    assert.equal(visible.has("forced-node"), true, "forceKeep caption always stays visible");
    assert.equal(visible.has("collides-forced"), false, "resting pill colliding with forceKeep is hidden");
    assert.equal(visible.has("far-clear"), true, "non-overlapping resting pill remains visible");
  });

  it("recedes distant resting caption alpha monotonically while keeping focused/alert captions at 1.0", () => {
    assert.equal(computeCaptionDepthAlpha3D(500, 100, 400, true), 1.0);
    const near = computeCaptionDepthAlpha3D(100, 100, 400, false);
    const mid = computeCaptionDepthAlpha3D(300, 100, 400, false);
    const far = computeCaptionDepthAlpha3D(500, 100, 400, false);
    assert.equal(near, 1.0);
    assert.ok(mid < near && far < mid && far >= 0.65);
  });
});
