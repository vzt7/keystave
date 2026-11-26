import type {
  NodeSpatialLayout,
  SceneEdge,
  VaultFileEntry,
  WorkbenchSnapshot,
} from "../types.ts";
import {
  type NodeRiskAssessment,
  type RiskEvaluationThresholds,
  type VaultBridge,
  type VaultNodeFilter,
  computeSnapshotCacheSignature,
} from "./pluginContracts.ts";

// ============================================================================
// 1. Snapshot-Memoized Indexed Graph Topology (`VaultGraphIndex`)
// ============================================================================

export interface IndexedVaultGraph {
  signature: string;
  nodes: NodeSpatialLayout[];
  edges: SceneEdge[];
  nodeById: Map<string, NodeSpatialLayout>;
  edgesByNode: Map<string, SceneEdge[]>;
  upstreamIdsByNode: Map<string, string[]>;
  downstreamIdsByNode: Map<string, string[]>;
  degreeMap: Map<string, number>;
  degreeDetailByNode: Map<string, { in: number; out: number; total: number }>;
  filesByKind: Map<string, VaultFileEntry[]>;
}

let cachedGraphIndex: IndexedVaultGraph | null = null;
let memoizedRiskSignature = "";
let memoizedRiskLang: "zh" | "en" | null = null;
let memoizedRiskMap: Map<string, NodeRiskAssessment> | null = null;

export function clearRiskAssessmentMemoCache(): void {
  cachedGraphIndex = null;
  memoizedRiskSignature = "";
  memoizedRiskLang = null;
  memoizedRiskMap = null;
}

export function getOrBuildVaultGraphIndex(snap: WorkbenchSnapshot): IndexedVaultGraph {
  const sig = computeSnapshotCacheSignature(snap);
  if (cachedGraphIndex && cachedGraphIndex.signature === sig) {
    return cachedGraphIndex;
  }

  const nodes = snap.scene?.nodes ?? [];
  const edges = snap.scene?.edges ?? [];
  const activeBranch = snap.active_branch_id || "main";

  const nodeById = new Map<string, NodeSpatialLayout>();
  const edgesByNode = new Map<string, SceneEdge[]>();
  const upstreamIdsByNode = new Map<string, string[]>();
  const outMap = new Map<string, string[]>();
  const degreeMap = new Map<string, number>();
  const degreeDetailByNode = new Map<string, { in: number; out: number; total: number }>();

  for (const n of nodes) {
    const clean = n.node_id.replace(/^#/, "");
    if (!nodeById.has(clean) || (n.branch_id ?? "main") === activeBranch) {
      nodeById.set(clean, n);
    }
    if (!edgesByNode.has(clean)) edgesByNode.set(clean, []);
    if (!upstreamIdsByNode.has(clean)) upstreamIdsByNode.set(clean, []);
    if (!outMap.has(clean)) outMap.set(clean, []);
    if (!degreeDetailByNode.has(clean)) {
      degreeDetailByNode.set(clean, { in: 0, out: 0, total: 0 });
    }
  }

  for (const e of edges) {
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

    let upList = upstreamIdsByNode.get(v);
    if (!upList) {
      upList = [];
      upstreamIdsByNode.set(v, upList);
    }
    if (!upList.includes(u)) upList.push(u);

    let outList = outMap.get(u);
    if (!outList) {
      outList = [];
      outMap.set(u, outList);
    }
    outList.push(v);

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
  }

  const downstreamIdsByNode = new Map<string, string[]>();
  const computeDownstream = (startId: string): string[] => {
    const existing = downstreamIdsByNode.get(startId);
    if (existing) return existing;
    const visited = new Set<string>();
    const queue = [...(outMap.get(startId) ?? [])];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr === startId || visited.has(curr)) continue;
      visited.add(curr);
      for (const next of outMap.get(curr) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }
    const out = Array.from(visited);
    downstreamIdsByNode.set(startId, out);
    return out;
  };

  for (const n of nodes) {
    computeDownstream(n.node_id.replace(/^#/, ""));
  }

  const filesByKind = new Map<string, VaultFileEntry[]>();
  for (const f of snap.vault_files ?? []) {
    const list = filesByKind.get(f.kind) ?? [];
    list.push(f);
    filesByKind.set(f.kind, list);
  }

  cachedGraphIndex = {
    signature: sig,
    nodes,
    edges,
    nodeById,
    edgesByNode,
    upstreamIdsByNode,
    downstreamIdsByNode,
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
// 2. Snapshot-Memoized Epistemic & Causal Risk Assessment Engine
// ============================================================================

export function evaluateSceneRiskAssessments(
  snap: WorkbenchSnapshot,
  lang: "zh" | "en",
  thresholds?: RiskEvaluationThresholds,
): Map<string, NodeRiskAssessment> {
  const warnThresh = thresholds?.warningThreshold ?? 38;
  const critThresh = thresholds?.criticalThreshold ?? 60;
  const hubMin = thresholds?.hubMinDownstream ?? 2;
  const sig = `${computeSnapshotCacheSignature(snap, lang)}|w:${warnThresh}|c:${critThresh}|h:${hubMin}`;
  if (memoizedRiskMap && memoizedRiskSignature === sig && memoizedRiskLang === lang) {
    return memoizedRiskMap;
  }

  const graphIndex = getOrBuildVaultGraphIndex(snap);
  const result = new Map<string, NodeRiskAssessment>();

  for (const n of graphIndex.nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    const downstreamIds = graphIndex.downstreamIdsByNode.get(cleanId) ?? [];
    const upstreamIds = graphIndex.upstreamIdsByNode.get(cleanId) ?? [];
    const hasSourceCitation =
      (Array.isArray(n.sources) && n.sources.length > 0) ||
      Boolean(n.content && n.content.includes("@source:"));

    let score = 15;
    const reasons: string[] = [];

    if (n.status === "falsified") {
      score += 55;
      reasons.push(
        lang === "zh"
          ? "已证伪节点 (Falsified)，需核查下游依赖"
          : "Falsified node; verify downstream dependencies",
      );
    } else if (n.status === "stale") {
      score += 50;
      reasons.push(
        lang === "zh"
          ? "受上游证伪波及 (Stale 待复核)"
          : "Impacted by upstream falsification (Stale)",
      );
    }

    if (
      (n.class === "decision" || n.class === "principle" || n.class === "claim") &&
      !hasSourceCitation
    ) {
      score += 24;
      reasons.push(
        lang === "zh"
          ? `关键${n.class === "decision" ? "决策" : "结论"}缺少 @source 原始证据引用`
          : `Key ${n.kind || n.class} lacks @source citation`,
      );
    }

    if (downstreamIds.length >= hubMin) {
      score += Math.min(28, downstreamIds.length * 8);
      reasons.push(
        lang === "zh"
          ? `高扇出因果枢纽 (牵连下游 ${downstreamIds.length} 个节点)`
          : `High fan-out hub (${downstreamIds.length} downstream nodes)`,
      );
    }

    const clampedScore = Math.max(0, Math.min(100, score));
    const level: NodeRiskAssessment["level"] =
      clampedScore >= critThresh ? "critical" : clampedScore >= warnThresh ? "warning" : "healthy";

    result.set(cleanId, {
      node: n,
      cleanId,
      riskScore: clampedScore,
      level,
      reasons,
      downstreamIds,
      upstreamIds,
      hasSourceCitation,
    });
  }

  memoizedRiskSignature = sig;
  memoizedRiskLang = lang;
  memoizedRiskMap = result;
  return result;
}

// ============================================================================
// 3. `VaultBridge` Factory (O(1) Indexed Lookups + Rich Filtering)
// ============================================================================

export function createVaultBridge(
  getSnapshot: () => WorkbenchSnapshot,
  getLang: () => "zh" | "en",
): VaultBridge {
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
      return [...(idx.downstreamIdsByNode.get(clean) ?? [])];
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
    getRiskAssessment: (nodeId: string) => {
      const clean = nodeId.replace(/^#/, "");
      return evaluateSceneRiskAssessments(getSnapshot(), getLang()).get(clean) ?? null;
    },
  };
}
