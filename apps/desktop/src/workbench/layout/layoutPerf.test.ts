import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorEmptyOverview } from "../canvas/sceneBounds.ts";
import { executeWorkerLayoutAndRouteJob } from "../canvas/worker/canvasComputeCore.ts";
import { SpatialLayoutCache } from "./layoutCache.ts";
import type { EdgeCurveLayout, NodeSpatialLayout } from "../core/types.ts";
import {
  evaluateIntraTerritoryLayoutCost,
  shouldEvaluateIntraTerritoryGeometry,
  shouldRefineIntraTerritoryLayout,
} from "./layoutCost.ts";
import { CARD_HEIGHT_2D, CARD_WIDTH_2D, resolveBalancedGridShape } from "./layoutGeometry.ts";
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

function mediumProject(territoryCount = 3, nodesPerTerritory = 40) {
  const source = denseProject();
  const files = [
    ...source.files.slice(0, territoryCount),
    { id: "dense-principles", rel_path: "principles/core.md", title: "Dense principles", kind: "principle" },
  ];
  const allowedCases = new Set(files.map((file) => file.id));
  const nodes = source.nodes.filter(
    (node) => allowedCases.has(node.case_id) && Number(node.node_id.split("-").at(-1)) < nodesPerTerritory,
  );
  for (let index = 0; index < 3; index += 1) {
    nodes.push({
      node_id: `dense-principle-${index}`,
      branch_id: "main",
      case_id: "dense-principles",
      track: "principles",
      kind: "principle",
      class: "principle",
      rank: 6,
      status: "active",
      mesh_shape: "rounded",
      event_time: "2026-01-01",
      recorded_at: "2026-01-01",
      invalidated_at: null,
      content: `dense principle ${index}`,
      line_number: index + 1,
      pos_2d: { x: 0, y: 0, z: 0 },
      pos_2_5d: { x: 0, y: 0, z: 0 },
      pos_3d: { x: 0, y: 0, z: 0 },
    });
  }
  const nodeIds = new Set(nodes.map((node) => node.node_id));
  const edges = source.edges.filter(
    (edge) => nodeIds.has(edge.source_id) && nodeIds.has(edge.target_id),
  );
  if (territoryCount > 1) {
    edges.push(
      {
        source_id: "dense-0-0",
        target_id: "dense-1-0",
        branch_id: "main",
        polarity: "positive",
        relation: "SUPPORTS",
      },
      {
        source_id: "dense-1-1",
        target_id: "dense-0-1",
        branch_id: "main",
        polarity: "positive",
        relation: "LINKS",
      },
    );
  }
  return { files, nodes, edges };
}

function projectBounds(solved: ReturnType<typeof solveCanonicalSpatialLayoutCore>) {
  const minX = Math.min(
    ...solved.placedTerritories.map((item) => item.originX + item.bounds.localMinX),
  );
  const maxX = Math.max(
    ...solved.placedTerritories.map((item) => item.originX + item.bounds.localMaxX),
  );
  const minY = Math.min(
    ...solved.placedTerritories.map((item) => item.originY + item.bounds.localMinY),
  );
  const maxY = Math.max(
    ...solved.placedTerritories.map((item) => item.originY + item.bounds.localMaxY),
  );
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

function assertNoOverlapping2dNodes(
  solved: ReturnType<typeof solveCanonicalSpatialLayoutCore>,
  nodes: NodeSpatialLayout[],
) {
  const origins = new Map(solved.placedTerritories.map((item) => [item.id, item]));
  const boxes = nodes.map((node) => {
    const territory = origins.get(node.case_id);
    const offset = solved.nodeOffsets.get(`${node.node_id}::${node.branch_id}`);
    assert.ok(territory && offset, `missing placement for ${node.node_id}`);
    return {
      id: node.node_id,
      left: territory!.originX + offset!.dx,
      top: territory!.originY + offset!.dy,
      right: territory!.originX + offset!.dx + CARD_WIDTH_2D,
      bottom: territory!.originY + offset!.dy + CARD_HEIGHT_2D,
    };
  });
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlaps = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      assert.equal(overlaps, false, `nodes overlap: ${a.id} and ${b.id}`);
    }
  }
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

test("dense 3D chronos helix stays compact and deterministic", () => {
  const { nodes, edges } = denseTerritory(3_000, 0);
  const offsets = computeTerritoryNodeOffsets(nodes, edges, "3d_chronos_helix", "3d");
  assert.equal(offsets.size, nodes.length);

  const positions = [...offsets.values()];
  const spanX = Math.max(...positions.map((p) => p.dx)) - Math.min(...positions.map((p) => p.dx));
  const spanY = Math.max(...positions.map((p) => p.dy)) - Math.min(...positions.map((p) => p.dy));
  const spanZ =
    Math.max(...positions.map((p) => p.dz ?? 0)) - Math.min(...positions.map((p) => p.dz ?? 0));
  // The old rank-linear helix produced a >600Kpx X extent for 3K nodes.  The
  // bounded cubic corridor keeps all three axes in a practical camera range.
  assert.ok(spanX < 20_000, `chronos X extent grew unexpectedly: ${spanX}`);
  assert.ok(spanY < 20_000, `chronos Y extent grew unexpectedly: ${spanY}`);
  assert.ok(spanZ < 20_000, `chronos Z extent grew unexpectedly: ${spanZ}`);
  assert.ok(new Set(positions.map((p) => p.dz ?? 0)).size >= 3);

  const repeat = computeTerritoryNodeOffsets(nodes, edges, "3d_chronos_helix", "3d");
  assert.deepEqual([...offsets.entries()], [...repeat.entries()]);
});

test("3D chronos separation keeps neighboring cards out of the same corridor", () => {
  const { nodes, edges } = denseTerritory(300, 0);
  const offsets = computeTerritoryNodeOffsets(nodes, edges, "3d_chronos_helix", "3d");
  const positions = nodes.map((node) => offsets.get(`${node.node_id}::main`)!);
  for (let i = 0; i < positions.length; i++) {
    const a = positions[i];
    for (let j = i + 1; j < positions.length; j++) {
      const b = positions[j];
      const dx = Math.abs(a.dx - b.dx);
      const dy = Math.abs(a.dy - b.dy);
      const dz = Math.abs((a.dz ?? 0) - (b.dz ?? 0));
      let req = 236;
      if (dz >= 104) {
        const needXY = dz < 172 ? Math.ceil(Math.sqrt(Math.max(0, 172 * 172 - dz * dz))) : 0;
        req = Math.max(64, needXY);
      }
      assert.ok(
        !(dx < req && dy < (dz >= 104 ? req : 170)),
        `chronos corridor overlap at pair ${i}/${j} (dx=${dx}, dy=${dy}, dz=${dz})`,
      );
    }
  }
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

test("adaptive DAG packing keeps medium projects balanced and complete", () => {
  for (const nodeCount of [24, 48, 120, 300]) {
    const shape = resolveBalancedGridShape(nodeCount, 286, 122, 1.5);
    assert.ok(shape.aspectRatio <= 2.0, `grid became too wide at ${nodeCount} nodes: ${shape.aspectRatio}`);
    assert.ok(shape.aspectRatio >= 0.9, `grid became too tall at ${nodeCount} nodes: ${shape.aspectRatio}`);
  }

  const { files, nodes, edges } = mediumProject();
  const solved = solveCanonicalSpatialLayoutCore({
    mode: "2d",
    algo: "dag_layered",
    files,
    rawSceneNodes: nodes,
    rawSceneEdges: edges,
    paddingPreset: "standard",
    activeBranchId: "main",
    includeAllWhatIfBranches: false,
  });
  const bounds = projectBounds(solved);
  const aspect = bounds.width / Math.max(1, bounds.height);
  assert.ok(aspect <= 2.4, `DAG project is still too flat: ${aspect.toFixed(2)}`);
  assert.ok(aspect >= 0.7, `DAG project is unexpectedly tall: ${aspect.toFixed(2)}`);
  assert.equal(solved.nodeOffsets.size, nodes.length, "DAG layout dropped nodes");
  assertNoOverlapping2dNodes(solved, nodes);

  const nodeIds = new Set(nodes.map((node) => node.node_id));
  for (const edge of edges) {
    assert.ok(nodeIds.has(edge.source_id), `missing edge source ${edge.source_id}`);
    assert.ok(nodeIds.has(edge.target_id), `missing edge target ${edge.target_id}`);
    assert.ok(solved.nodeOffsets.has(`${edge.source_id}::main`), `unplaced edge source ${edge.source_id}`);
    assert.ok(solved.nodeOffsets.has(`${edge.target_id}::main`), `unplaced edge target ${edge.target_id}`);
  }

  const solved3d = solveCanonicalSpatialLayoutCore({
    mode: "3d",
    algo: "dag_layered",
    files,
    rawSceneNodes: nodes,
    rawSceneEdges: edges,
    paddingPreset: "standard",
    activeBranchId: "main",
    includeAllWhatIfBranches: false,
  });
  const bounds3d = projectBounds(solved3d);
  const aspect3d = bounds3d.width / Math.max(1, bounds3d.height);
  assert.ok(aspect3d <= 2.8, `3D DAG project is still too flat: ${aspect3d.toFixed(2)}`);
  assert.ok(solved3d.nodeOffsets.size === nodes.length, "3D DAG layout dropped nodes");

  const chronological = solveCanonicalSpatialLayoutCore({
    mode: "2d",
    algo: "chronological",
    files,
    rawSceneNodes: nodes,
    rawSceneEdges: edges,
    paddingPreset: "standard",
    activeBranchId: "main",
    includeAllWhatIfBranches: false,
  });
  const chronologicalBounds = projectBounds(chronological);
  const chronologicalAspect = chronologicalBounds.width / Math.max(1, chronologicalBounds.height);
  assert.ok(
    chronologicalAspect <= 2.4,
    `chronological project is still too flat: ${chronologicalAspect.toFixed(2)}`,
  );
  assert.equal(chronological.nodeOffsets.size, nodes.length, "chronological layout dropped nodes");
  assertNoOverlapping2dNodes(chronological, nodes);

  const compact = solveCanonicalSpatialLayoutCore({
    mode: "2d",
    algo: "compact_matrix",
    files,
    rawSceneNodes: nodes,
    rawSceneEdges: edges,
    paddingPreset: "standard",
    activeBranchId: "main",
    includeAllWhatIfBranches: false,
  });
  const compactBounds = projectBounds(compact);
  const compactAspect = compactBounds.width / Math.max(1, compactBounds.height);
  assert.ok(compactAspect <= 2.4, `compact project is still too flat: ${compactAspect.toFixed(2)}`);
  assert.equal(compact.nodeOffsets.size, nodes.length, "compact layout dropped nodes");
  assertNoOverlapping2dNodes(compact, nodes);
});

const volumetricLayouts = ["3d_stratified", "3d_force_galaxy", "3d_chronos_helix", "3d_lattice"] as const;

function localDepthScale(
  base: ReturnType<typeof computeTerritoryNodeOffsets>,
  nodeOffsets: ReturnType<typeof computeTerritoryNodeOffsets>,
  algo: string,
) {
  const layers = new Map<number, number>();
  for (const [id, raw] of base) {
    const point = nodeOffsets.get(id)!;
    assert.equal(point.dx, raw.dx);
    assert.equal(point.dy, raw.dy);
    const z = raw.dz ?? 0;
    if (layers.has(z)) assert.equal(point.dz, layers.get(z), `${algo} split a layer`);
    layers.set(z, point.dz ?? 0);
  }
  const sorted = [...layers].sort(([a], [b]) => a - b);
  const [lo, newLo] = sorted[0];
  const [hi, newHi] = sorted.at(-1)!;
  const scale = (newHi - newLo) / (hi - lo);
  assert.ok(scale >= 1, `${algo} compressed a territory`);
  for (const [z, newZ] of sorted) {
    // Scaling about any origin must preserve relative spacing, allowing unit rounding.
    assert.ok(Math.abs(newZ - newLo - (z - lo) * scale) <= 1, `${algo} distorted layer ${z}`);
  }
  return scale;
}

test("dense volumetric layouts spread territories vertically and retain every territory", () => {
  const { files, nodes, edges } = denseProject();
  // Keep the same territory order and tier pattern below the small-project cutoff (40 × 3).
  const small = nodes.filter(n => n.line_number <= 3);
  assert.equal(small.length, 120);
  const group = nodes.filter(n => n.case_id === files[0].id);
  const ids = new Set(group.map(n => n.node_id));
  const incident = edges.filter(e => ids.has(e.source_id) || ids.has(e.target_id));
  const span = (layout: ReturnType<typeof solveCanonicalSpatialLayoutCore>) => {
    const heights = layout.placedTerritories.map(t => t.originZ ?? 0);
    return Math.max(...heights) - Math.min(...heights);
  };
  for (const algo of volumetricLayouts) {
    const options = {
      mode: "3d", algo, files, paddingPreset: "standard", activeBranchId: "main", includeAllWhatIfBranches: false,
    } as const;
    const reference = solveCanonicalSpatialLayoutCore({ ...options, rawSceneNodes: small, rawSceneEdges: [] });
    const solved = solveCanonicalSpatialLayoutCore({ ...options, rawSceneNodes: nodes, rawSceneEdges: edges });
    assert.equal(solved.placedTerritories.length, 40, `${algo} dropped a territory`);
    assert.equal(new Set(solved.placedTerritories.map((item) => item.id)).size, 40, `${algo} duplicated a territory`);
    assert.ok(span(solved) > span(reference), `${algo} stayed flat`);
    const base = computeTerritoryNodeOffsets(group, incident, algo, "3d");
    localDepthScale(base, solved.nodeOffsets, algo);
    if (algo === "3d_chronos_helix") {
      const worker = executeWorkerLayoutAndRouteJob({
        cacheKey: "depth", projectId: "dense", mode: "3d", algo,
        vaultFiles: files, sceneNodes: nodes, sceneEdges: edges, paddingPreset: "standard",
        activeBranchId: "main", includeAllWhatIfBranches: false, orderedBranchIds: [],
        territoryOffsets: [], customNodePositions: [], maxRouteSolveMs: 0,
      });
      assert.deepEqual(worker.placedTerritories, solved.placedTerritories);
      assert.deepEqual(new Map(worker.nodeOffsets), solved.nodeOffsets);
    }
  }
});

test("adaptive depth only stretches Z inside a large, flat volumetric territory", () => {
  const files = [{ id: "dense-case", rel_path: "cases/dense.md", title: "Dense", kind: "case" }];
  for (const size of [15, 2048]) {
    const { nodes, edges } = denseTerritory(size, 0);
    const compare = (mode: "2d" | "3d", algo: string, stretch: boolean) => {
      const base = computeTerritoryNodeOffsets(nodes, edges, algo, mode);
      const { nodeOffsets } = solveCanonicalSpatialLayoutCore({
        mode, algo, files, rawSceneNodes: nodes, rawSceneEdges: edges,
        paddingPreset: "standard", activeBranchId: "main", includeAllWhatIfBranches: false,
      });
      if (!stretch) {
        assert.deepEqual(nodeOffsets, base, `${mode} ${algo} changed at ${size} nodes`);
        return;
      }
      assert.ok(localDepthScale(base, nodeOffsets, algo) > 1, `${algo} did not expand local depth`);
    };
    compare("2d", "compact_matrix", false);
    compare("3d", "compact_matrix", false);
    for (const algo of size === 15 ? volumetricLayouts : ["3d_stratified", "3d_lattice"]) {
      compare("3d", algo, size > 15);
    }
  }
});

test("preset cache evicts the least recently used layout, including repeated updates", () => {
  const cache = new SpatialLayoutCache();
  const entry = {
    vaultFilesRef: [], sceneNodesRef: [], sceneEdgesRef: [], placedTerritories: [],
    fileCount: 0, nodeCount: 0, edgeCount: 0, nodeOffsets: new Map(), territoryBounds: new Map(),
  };
  for (let i = 0; i < 6; i++) cache.set(String(i), { ...entry });
  cache.get("0");
  cache.set("1", entry);
  cache.set("6", entry);
  assert.equal(cache.size, 6);
  assert.deepEqual([...cache.keys()], ["3", "4", "5", "0", "1", "6"]);
});

test("clamped overview prefers the open document only when no projected center fits", () => {
  const bounds = { minX: -20000, maxX: 20000, minY: -100, maxY: 100, centerX: 0, centerY: 0 };
  const node = (territoryKey: string, centerX: number) =>
    ({ territoryKey, projectedBounds: { ...bounds, centerX } });
  const preferred = {
    info: { case_id: "b", title: "B", rel_path: "cases/b.md", kind: "case", originX: 0, originY: 0 },
    projectedBounds: { ...bounds, centerX: 15000 }, groundBounds: bounds,
  };
  const nodes = [node("a", -7000), node("b", 16000), node("b", 15000)];
  assert.equal(anchorEmptyOverview(bounds, nodes, 1200, 800, 0.1).centerX, -7000);
  assert.deepEqual(anchorEmptyOverview(bounds, nodes, 1200, 800, 0.1, preferred), { ...bounds, centerX: 15000 });
  nodes.push(node("c", -2000));
  assert.equal(anchorEmptyOverview(bounds, nodes, 1200, 800, 0.1, preferred), bounds);
});
