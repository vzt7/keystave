import assert from "node:assert/strict";
import { test } from "node:test";
import type { EdgeCurveLayout, NodeSpatialLayout } from "../core/types.ts";
import {
  evaluateIntraTerritoryLayoutCost,
  shouldEvaluateIntraTerritoryGeometry,
  shouldRefineIntraTerritoryLayout,
} from "./layoutCost.ts";
import { solveCanonicalSpatialLayoutCore } from "./projectLayout.ts";
import { computeTerritoryNodeOffsets } from "./territoryNodeOffsets.ts";

function denseTerritory(nodeCount = 75, edgeCount = 600) {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    node_id: `dense-${index}`,
    branch_id: "main",
    case_id: "dense-case",
    track: "dense",
    kind: index % 2 ? "note" : "fact",
    class: index % 2 ? "claim" : "evidence",
    rank: (index % 6) + 1,
    status: "active",
    mesh_shape: "rounded",
    event_time: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`,
    recorded_at: "2026-01-01",
    invalidated_at: null,
    content: `dense node ${index}`,
    line_number: index + 1,
    pos_2d: { x: 0, y: 0, z: 0 },
    pos_2_5d: { x: 0, y: 0, z: 0 },
    pos_3d: { x: 0, y: 0, z: 0 },
  })) as NodeSpatialLayout[];
  const edges: EdgeCurveLayout[] = [];
  for (let source = 0; source < nodeCount && edges.length < edgeCount; source += 1) {
    for (let target = source + 1; target < nodeCount && edges.length < edgeCount; target += 1) {
      edges.push({ source_id: `dense-${source}`, target_id: `dense-${target}`, branch_id: "main", polarity: "positive", relation: "CAUSES" });
    }
  }
  return { nodes, edges };
}

function denseProject() {
  const files = Array.from({ length: 40 }, (_, territory) => ({
    id: `dense-case-${territory}`,
    rel_path: `cases/dense-${territory}.md`,
    title: `Dense ${territory}`,
    kind: "case",
  }));
  const nodes: NodeSpatialLayout[] = [];
  const edges: EdgeCurveLayout[] = [];
  for (let territory = 0; territory < files.length; territory += 1) {
    const caseId = files[territory].id;
    for (let index = 0; index < 75; index += 1) {
      nodes.push({
        node_id: `dense-${territory}-${index}`,
        branch_id: "main",
        case_id: caseId,
        track: "dense",
        kind: index % 2 ? "note" : "fact",
        class: index % 2 ? "claim" : "evidence",
        rank: (index % 6) + 1,
        status: "active",
        mesh_shape: "rounded",
        event_time: "2026-01-01",
        recorded_at: "2026-01-01",
        invalidated_at: null,
        content: `dense node ${territory}-${index}`,
        line_number: index + 1,
        pos_2d: { x: 0, y: 0, z: 0 },
        pos_2_5d: { x: 0, y: 0, z: 0 },
        pos_3d: { x: 0, y: 0, z: 0 },
      });
    }
    const prefix = `dense-${territory}-`;
    let edgeCount = 0;
    for (let source = 0; source < 75 && edgeCount < 600; source += 1) {
      for (let target = source + 1; target < 75 && edgeCount < 600; target += 1) {
        edges.push({
          source_id: `${prefix}${source}`,
          target_id: `${prefix}${target}`,
          branch_id: "main",
          polarity: "positive",
          relation: "CAUSES",
        });
        edgeCount += 1;
      }
    }
  }
  return { files, nodes, edges };
}

test("dense territories bypass quadratic transpose refinement", () => {
  assert.equal(shouldRefineIntraTerritoryLayout(75, 600), false);
  assert.equal(shouldEvaluateIntraTerritoryGeometry(75, 600), false);
  assert.equal(shouldRefineIntraTerritoryLayout(16, 32), true);
  assert.equal(shouldEvaluateIntraTerritoryGeometry(24, 96), true);
  assert.equal(shouldRefineIntraTerritoryLayout(24, 96), false);
  assert.equal(shouldRefineIntraTerritoryLayout(120, 100), false);
});

test("intra-territory geometry index preserves crossing and occlusion scores", () => {
  const coords = new Map([
    ["a", { dx: 0, dy: 0 }],
    ["b", { dx: 0, dy: 200 }],
    ["c", { dx: 500, dy: 200 }],
    ["d", { dx: 500, dy: 0 }],
  ]);
  const crossing = evaluateIntraTerritoryLayoutCost(
    coords,
    [
      { s: "a", t: "c" },
      { s: "b", t: "d" },
    ],
    "2d",
  );
  assert.equal(crossing.crossings, 1);
  assert.equal(crossing.occlusions, 0);

  const occlusion = evaluateIntraTerritoryLayoutCost(
    new Map([
      ["a", { dx: 0, dy: 0 }],
      ["b", { dx: 250, dy: 250 }],
      ["c", { dx: 500, dy: 500 }],
    ]),
    [{ s: "a", t: "c" }],
    "2d",
  );
  assert.equal(occlusion.crossings, 0);
  assert.equal(occlusion.occlusions, 1);
});

test("dense 3K territory placement stays within the layout budget", () => {
  const { nodes, edges } = denseTerritory();
  const offsets = computeTerritoryNodeOffsets(nodes, edges, "dag_layered", "2d");
  assert.equal(offsets.size, nodes.length);
  const repeat = computeTerritoryNodeOffsets(nodes, edges, "dag_layered", "2d");
  assert.deepEqual([...offsets.entries()], [...repeat.entries()]);
});

test("dense 3K/24K canonical solve stays on the deterministic base path", () => {
  const { files, nodes, edges } = denseProject();
  const solve = () =>
    solveCanonicalSpatialLayoutCore({
      mode: "2d",
      algo: "dag_layered",
      files,
      rawSceneNodes: nodes,
      rawSceneEdges: edges,
      paddingPreset: "standard",
      activeBranchId: "main",
      includeAllWhatIfBranches: false,
    });
  const first = solve();
  assert.equal(first.nodeOffsets.size, 3_000);
  assert.equal(first.placedTerritories.length, 40);
  const repeat = solve();
  assert.deepEqual([...first.nodeOffsets.entries()], [...repeat.nodeOffsets.entries()]);
});
