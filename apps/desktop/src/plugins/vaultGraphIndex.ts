import type {
  NodeSpatialLayout,
  SceneEdge,
  VaultFileEntry,
  WorkbenchSnapshot,
} from "../types.ts";
import {
  type VaultBridge,
  type VaultNodeFilter,
  computeSnapshotCacheSignature,
} from "./pluginContracts.ts";

// ============================================================================
// Snapshot-Memoized Branch-Scoped Graph Topology (`VaultGraphIndex`)
// ============================================================================

export interface IndexedVaultGraph {
  signature: string;
  activeBranchId: string;
  nodes: NodeSpatialLayout[];
  edges: SceneEdge[];
  nodeById: Map<string, NodeSpatialLayout>;
  edgesByNode: Map<string, SceneEdge[]>;
  upstreamIdsByNode: Map<string, string[]>;
  /** Memoization table populated lazily as `getDownstreamIds` queries arrive. */
  downstreamIdsByNode: Map<string, string[]>;
  getDownstreamIds(nodeId: string, limit?: number): string[];
  degreeMap: Map<string, number>;
  degreeDetailByNode: Map<string, { in: number; out: number; total: number }>;
  filesByKind: Map<string, VaultFileEntry[]>;
}

let cachedGraphIndex: IndexedVaultGraph | null = null;

export function clearVaultGraphIndexCache(): void {
  cachedGraphIndex = null;
}

function edgeBelongsToActiveBranch(branchId: string | undefined, activeBranch: string): boolean {
  const b = branchId || "main";
  if (activeBranch === "main") {
    return b === "main";
  }
  return b === "main" || b === activeBranch;
}

function isNegativeCausalEdge(edge: SceneEdge): boolean {
  const pol = (edge.polarity || "").toLowerCase();
  const rel = (edge.relation || "").toLowerCase();
  return pol === "negative" || rel === "falsifies" || rel === "supersedes";
}

function pushUnique(map: Map<string, string[]>, key: string, val: string): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(val)) {
    list.push(val);
  }
}

export function getOrBuildVaultGraphIndex(snap: WorkbenchSnapshot): IndexedVaultGraph {
  const sig = JSON.stringify([snap.active_project_root, computeSnapshotCacheSignature(snap)]);
  if (cachedGraphIndex && cachedGraphIndex.signature === sig) {
    return cachedGraphIndex;
  }

  const nodes = snap.scene?.nodes ?? [];
  const rawEdges = snap.scene?.edges ?? [];
  const activeBranch = snap.active_branch_id || "main";

  const branchPriority = (branchId: string | undefined): number => {
    const b = branchId || "main";
    if (b === activeBranch) return 2;
    if (b === "main") return 1;
    return 0;
  };

  const nodeById = new Map<string, NodeSpatialLayout>();
  const edgesByNode = new Map<string, SceneEdge[]>();
  const upstreamIdsByNode = new Map<string, string[]>();
  const causalOutMap = new Map<string, string[]>();
  const degreeMap = new Map<string, number>();
  const degreeDetailByNode = new Map<string, { in: number; out: number; total: number }>();

  for (const n of nodes) {
    const clean = n.node_id.replace(/^#/, "");
    const existing = nodeById.get(clean);
    if (!existing || branchPriority(n.branch_id) > branchPriority(existing.branch_id)) {
      nodeById.set(clean, n);
    }
    if (!edgesByNode.has(clean)) edgesByNode.set(clean, []);
    if (!upstreamIdsByNode.has(clean)) upstreamIdsByNode.set(clean, []);
    if (!causalOutMap.has(clean)) causalOutMap.set(clean, []);
    if (!degreeDetailByNode.has(clean)) {
      degreeDetailByNode.set(clean, { in: 0, out: 0, total: 0 });
    }
  }

  const edges: SceneEdge[] = [];
  for (const e of rawEdges) {
    if (!edgeBelongsToActiveBranch(e.branch_id, activeBranch)) continue;
    edges.push(e);

    const u = e.source_id.replace(/^#/, "");
    const v = e.target_id.replace(/^#/, "");

    let uEdges = edgesByNode.get(u);
    if (!uEdges) {
      uEdges = [];
      edgesByNode.set(u, uEdges);
    }
    uEdges.push(e);

    if (v !== u) {
      let vEdges = edgesByNode.get(v);
      if (!vEdges) {
        vEdges = [];
        edgesByNode.set(v, vEdges);
      }
      vEdges.push(e);
    }

    degreeMap.set(u, (degreeMap.get(u) ?? 0) + 1);
    degreeMap.set(v, (degreeMap.get(v) ?? 0) + 1);

    const uDet = degreeDetailByNode.get(u) ?? { in: 0, out: 0, total: 0 };
    uDet.out += 1;
    uDet.total += 1;
    degreeDetailByNode.set(u, uDet);

    const vDet = degreeDetailByNode.get(v) ?? { in: 0, out: 0, total: 0 };
    vDet.in += 1;
    vDet.total += 1;
    degreeDetailByNode.set(v, vDet);

    // Negative relations (`falsifies`, `supersedes`) do not propagate downstream stale cascades
    // (`storage-and-bitemporal.md` §4). Positive `depends_on` means `source` depends on `target`,
    // so `target` is causally upstream of `source`.
    if (!isNegativeCausalEdge(e)) {
      const rel = (e.relation || "").toLowerCase();
      const causalUpstream = rel === "depends_on" ? v : u;
      const causalDownstream = rel === "depends_on" ? u : v;
      pushUnique(upstreamIdsByNode, causalDownstream, causalUpstream);
      pushUnique(causalOutMap, causalUpstream, causalDownstream);
    }
  }

  const downstreamIdsByNode = new Map<string, string[]>();
  const getDownstreamIds = (nodeId: string, limit = Infinity): string[] => {
    const startId = nodeId.replace(/^#/, "");
    const existing = downstreamIdsByNode.get(startId);
    if (limit <= 0) return [];
    if (existing) return existing.length > limit ? existing.slice(0, limit) : existing;
    const direct = causalOutMap.get(startId);
    if (!direct || direct.length === 0) {
      const empty: string[] = [];
      downstreamIdsByNode.set(startId, empty);
      return empty;
    }
    const visited = new Set<string>();
    const queue = direct.slice();
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      if (curr === startId || visited.has(curr)) continue;
      visited.add(curr);
      // Never cache a prefix as a complete traversal for spotlights or exports.
      if (visited.size >= limit) return Array.from(visited);
      const nextList = causalOutMap.get(curr);
      if (nextList) {
        for (const next of nextList) {
          if (next !== startId && !visited.has(next)) {
            queue.push(next);
          }
        }
      }
    }
    const out = Array.from(visited);
    downstreamIdsByNode.set(startId, out);
    return out;
  };

  const filesByKind = new Map<string, VaultFileEntry[]>();
  for (const f of snap.vault_files ?? []) {
    const list = filesByKind.get(f.kind) ?? [];
    list.push(f);
    filesByKind.set(f.kind, list);
  }

  cachedGraphIndex = {
    signature: sig,
    activeBranchId: activeBranch,
    nodes,
    edges,
    nodeById,
    edgesByNode,
    upstreamIdsByNode,
    downstreamIdsByNode,
    getDownstreamIds,
    degreeMap,
    degreeDetailByNode,
    filesByKind,
  };
  return cachedGraphIndex;
}

export function evaluateSceneNodeDegrees(snap: WorkbenchSnapshot): Map<string, number> {
  return getOrBuildVaultGraphIndex(snap).degreeMap;
}

// ============================================================================
// `VaultBridge` Factory (Indexed Lookups + Rich Filtering)
// ============================================================================

export function createVaultBridge(getSnapshot: () => WorkbenchSnapshot): VaultBridge {
  return {
    getNode: (nodeId: string) => {
      const clean = nodeId.replace(/^#/, "");
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      return idx.nodeById.get(clean) ?? null;
    },
    getNodes: (filter?: VaultNodeFilter) => {
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      const nodes = idx.nodes;
      if (!filter) return [...nodes];
      return nodes.filter((n) => {
        if (filter.status !== undefined && n.status !== filter.status) return false;
        if (filter.caseId !== undefined && n.case_id !== filter.caseId) return false;
        if (filter.branchId !== undefined && (n.branch_id ?? "main") !== filter.branchId) {
          return false;
        }
        if (filter.class !== undefined && n.class !== filter.class) return false;
        if (filter.kind !== undefined && n.kind !== filter.kind) return false;
        if (filter.maturity !== undefined && (n.maturity ?? "working") !== filter.maturity) {
          return false;
        }
        if (filter.tier !== undefined && (n.tier ?? "case") !== filter.tier) return false;
        if (filter.track !== undefined && n.track !== filter.track) return false;
        if (filter.hasSources !== undefined) {
          const has = Array.isArray(n.sources) && n.sources.length > 0;
          if (has !== filter.hasSources) return false;
        }
        return true;
      });
    },
    getEdges: (nodeId?: string) => {
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      if (!nodeId) return [...idx.edges];
      const clean = nodeId.replace(/^#/, "");
      return [...(idx.edgesByNode.get(clean) ?? [])];
    },
    getUpstreamIds: (nodeId: string) => {
      const clean = nodeId.replace(/^#/, "");
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      return [...(idx.upstreamIdsByNode.get(clean) ?? [])];
    },
    getDownstreamIds: (nodeId: string) => {
      const clean = nodeId.replace(/^#/, "");
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      return [...idx.getDownstreamIds(clean)];
    },
    getNodeDegree: (nodeId: string) => {
      const clean = nodeId.replace(/^#/, "");
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      const deg = idx.degreeDetailByNode.get(clean);
      return deg ? { ...deg } : { in: 0, out: 0, total: 0 };
    },
    searchNodes: (query: string) => {
      const q = query.trim().toLowerCase();
      const idx = getOrBuildVaultGraphIndex(getSnapshot());
      if (!q) return [...idx.nodes];

      // Support structured prefix tokens (`class:<x>`, `kind:<x>`) alongside free-text terms
      const tokens = q.split(/\s+/).filter(Boolean);
      const classFilters: string[] = [];
      const kindFilters: string[] = [];
      const freeTerms: string[] = [];
      for (const tok of tokens) {
        if (tok.startsWith("class:") && tok.length > 6) {
          classFilters.push(tok.slice(6));
        } else if (tok.startsWith("kind:") && tok.length > 5) {
          kindFilters.push(tok.slice(5));
        } else {
          freeTerms.push(tok);
        }
      }

      return idx.nodes.filter((n) => {
        if (classFilters.length > 0 && !classFilters.includes((n.class ?? "").toLowerCase())) {
          return false;
        }
        if (kindFilters.length > 0 && !kindFilters.includes((n.kind ?? "").toLowerCase())) {
          return false;
        }
        return freeTerms.every(
          (term) =>
            n.node_id.toLowerCase().includes(term) ||
            n.content.toLowerCase().includes(term) ||
            (n.kind ?? "").toLowerCase().includes(term) ||
            (n.class ?? "").toLowerCase().includes(term) ||
            n.track.toLowerCase().includes(term) ||
            (n.sources ?? []).some((src: string) => src.toLowerCase().includes(term)),
        );
      });
    },
    listFiles: (kind?: VaultFileEntry["kind"]) => {
      const snap = getSnapshot();
      if (!kind) return [...(snap.vault_files ?? [])];
      const idx = getOrBuildVaultGraphIndex(snap);
      return [...(idx.filesByKind.get(kind) ?? [])];
    },
  };
}
