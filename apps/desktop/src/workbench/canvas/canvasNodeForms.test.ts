// Node form grammar (`docs/standards/frontend-and-canvas.md` §3.2): one silhouette per cognitive layer in every
// theme and renderer, status shown by form, themes vary only material and pedestal.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NODE_MESH_FAMILY_IDS,
  buildFalsifiedMeshVariant,
  resolveMeshMaterialPalette,
  resolveNodeMesh,
  resolveNodeMeshForStatus,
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
import { createSelectionNeighborIndex, compute3DNodeVisualOpacity } from "./nodeRenderModel.ts";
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

  it("keeps the eight independently sized forms below the routing roof", () => {
    for (const id of NODE_FORM_ARCHETYPES) {
      assert.ok(NODE_FORM_TOP_Z[id] < ROOF_Z);
    }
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
  it("evaluate one shared form before dispatching the theme finish", () => {
    for (const module of BUILTIN_SCULPTURE_MODULES) {
      assert.ok(module.chunk.glsl.includes("ksSharedForm"), `${module.id} uses the shared forms`);
    }
    const shaders = buildSdfFragmentShaders([
      ...listSdfStyleModules("backdrop3d"),
      ...listSdfStyleModules("territory3d"),
      ...listSdfStyleModules("sculpture3d"),
    ]);
    assert.equal(shaders.node.match(/vec2 ksLayerForm\(/g)?.length, 1, "the forms are defined once per pass");
    assert.equal(shaders.node.match(/ksSharedForm = ksLayerForm/g)?.length, 1);
    assert.ok(shaders.node.includes("ksHook(") && shaders.node.includes("ksFork("));
    assert.ok(shaders.node.includes("atan(0.66) + radians(12.0)"));
    assert.ok(shaders.node.includes("broken ? 0.5 : 1.0"));
    assert.ok(shaders.node.includes("vec2 ksStatusForm("), "status forms wrap every module");
    assert.ok(!/composePolyforkZones|sdTripodStruts/.test(shaders.node), "the retired kits are gone");
  });

  it("keep a distinct material per theme", () => {
    const bodies = new Set(BUILTIN_SCULPTURE_MODULES.map((module) => module.material.bodyIdle.join(",")));
    assert.equal(bodies.size, BUILTIN_SCULPTURE_MODULES.length);
  });
});

describe("Canvas2D fallback meshes", () => {
  it("tints active book pages on what-if branches and preserves mainline paper, details and status colors", () => {
    const theme = { accentHex: "#EAB308", coreHex: "#FFEEDD" };
    const token = { accentHex: "#1234AB", textHex: "#AAAABB" };
    for (const family of NODE_MESH_FAMILY_IDS) {
      const book = resolveNodeMesh(family, "principle_keystone");
      assert.ok(book.faces.some(({ ink }) => ink === "pages"));
      const palette = (branch: string, status = "active") =>
        resolveMeshMaterialPalette(family, theme, status, branch, false, token).inks;
      const main = palette("main");
      const alternative = palette("what-if/alternate");
      assert.deepEqual(main.pages, main.paper);
      assert.deepEqual(alternative.pages, [0x12, 0x34, 0xab]);
      assert.deepEqual(alternative.bronze, main.bronze);
      assert.deepEqual(alternative.paper, main.paper);
      for (const status of ["stale", "falsified"]) {
        assert.deepEqual(palette("what-if/alternate", status), palette("main", status));
      }
    }
  });

  it("share one geometry across mesh families", () => {
    for (const archetype of NODE_FORM_ARCHETYPES) {
      const plaster = resolveNodeMesh("plaster", archetype);
      for (const family of NODE_MESH_FAMILY_IDS) {
        assert.equal(resolveNodeMesh(family, archetype), plaster, `${family} / ${archetype}`);
      }
    }
  });

  it("keeps all facets inside their roof and seals each cached fracture without mutating its source", () => {
    for (const id of NODE_FORM_ARCHETYPES) {
      const base = resolveNodeMesh("plaster", id);
      const before = JSON.stringify(base);
      const broken = buildFalsifiedMeshVariant(base);
      assert.equal(JSON.stringify(base), before);
      assert.ok(!base.faces.some((face) => face.ink === "cut"));
      assert.ok(broken.faces.filter((face) => face.ink === "cut").length >= 2, id);
      assert.equal(resolveNodeMeshForStatus("contour", id, "stale"), base);
      assert.equal(resolveNodeMeshForStatus("plaster", id, "falsified"), resolveNodeMeshForStatus("frosted", id, "falsified"));
      for (const mesh of [base, broken]) {
        assert.ok(mesh.vertices.every(([x, y, z]) => Number.isFinite(x + y + z) && z >= 0 && z <= NODE_FORM_TOP_Z[id]), id);
        assert.ok(mesh.faces.every(({ indices }) => indices.length >= 3 && indices.every((i) => mesh.vertices[i])));
      }
    }
  });
});

describe("3D selection context", () => {
  it("caches one hop in both directions, ignores hidden branches and invalidates on edited selections", () => {
    const index = createSelectionNeighborIndex((slot) => "abcde"[slot]);
    index.addEdge(0, 1, true);
    index.addEdge(1, 2, true);
    index.addEdge(2, 3, true);
    index.addEdge(1, 4, false);
    index.addEdge(1, -1, true);
    const selected = new Set(["b"]);
    const neighbors = index.neighborsFor(selected, "b");
    assert.deepEqual(neighbors, new Set([0, 2]));
    assert.equal(index.neighborsFor(selected, null), neighbors);
    selected.add("c");
    assert.deepEqual(index.neighborsFor(selected, null), new Set([0, 3]));
    selected.delete("b");
    assert.deepEqual(index.neighborsFor(selected, null), new Set([1, 3]));
    selected.clear();
    assert.deepEqual(index.neighborsFor(selected, null), new Set());
  });

  it("uses the static 3D edge index on the first focus without reading the edge list again", () => {
    let reads = 0;
    const edges = [
      { get source() { reads++; return 0; }, target: 1, isBranchVisible: true },
      { source: 0, target: 1, isBranchVisible: true },
      { source: 1, target: 2, isBranchVisible: true },
      { source: 0, target: 2, isBranchVisible: false },
    ];
    const index = createSelectionNeighborIndex((slot) => "abc"[slot]);
    for (const edge of edges) index.addEdge(edge.source, edge.target, edge.isBranchVisible);
    assert.deepEqual(index.neighborsFor(new Set(), "a"), new Set([1]));
    assert.deepEqual(index.neighborsFor(new Set(["a"]), "b"), new Set([2]));
    assert.equal(reads, 1);
  });

  it("retains the 100/60/20 hierarchy through temporal and branch fades", () => {
    const opacity = (isSelected: boolean, spotMix: number, branchAlphaMultiplier = 1) =>
      compute3DNodeVisualOpacity({
        isOtherDoc: false, hasHighlightedEntity: false, temporalPresence: 1,
        isSelected, hasSelection: true, spotMix, branchAlphaMultiplier,
      });
    assert.equal(opacity(true, 0), 1);
    assert.ok(Math.abs(opacity(false, 0.5) - 0.6) < 1e-6);
    assert.equal(opacity(false, 0), 0.2);
    assert.ok(Math.abs(opacity(false, 0.5, 0.5) - 0.3) < 1e-6);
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
