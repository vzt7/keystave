// Pure, bounded O(1)-idle causal selection ripple wave engine (Phase 3).
//
// When the user selects or focuses a node, launches a brief multi-hop optical wave along its
// downstream causal edges (and a soft 1-hop upstream echo) so cause-to-effect flow is felt
// physically across sculptures and liquid-fiber wires without changing constant particle velocity (PIT-26).
import { filterAndOverlayCounterfactualScene, shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { nodeSelectionKey } from "./nodeIdentity.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";

export interface CausalWaveEdgeRef {
  readonly source_id: string;
  readonly target_id: string;
}

// Main-only scenes keep the raw array and their O(1) warm path. In a branch
// view a wire can inherit either endpoint from main. Resolve once per topology
// and visibility change, preserving the order of the actually rendered edges.
const branchWaveEdges = new WeakMap<RuntimeSnapshot["scene"]["edges"], {
  nodes: RuntimeSnapshot["scene"]["nodes"];
  activeBranch: string;
  showAll: boolean;
  edges: CausalWaveEdgeRef[];
}>();

export function canvasWaveEdges(snap: RuntimeSnapshot, showAll: boolean): readonly CausalWaveEdgeRef[] {
  const { nodes, edges } = snap.scene;
  const activeBranch = snap.active_branch_id || "main";
  if (!edges.length || (!showAll && activeBranch === "main" && !snap.overview?.branches?.some(id => id !== "main"))) return edges;
  const cached = branchWaveEdges.get(edges);
  if (cached?.nodes === nodes && cached.activeBranch === activeBranch && cached.showAll === showAll) return cached.edges;
  const view = filterAndOverlayCounterfactualScene(nodes, edges, activeBranch, showAll);
  const steps = new Set<string>();
  for (const n of view.renderableNodes) {
    if (n.branch_id !== "main") steps.add(nodeSelectionKey(n.node_id, n.branch_id));
  }
  const endpoint = (id: string, branchId: string) => {
    const key = nodeSelectionKey(id, branchId);
    return steps.has(key) ? key : id;
  };
  const resolved: CausalWaveEdgeRef[] = [];
  for (const edge of view.renderableEdges) {
    if (edge.branch_id === "main") resolved.push(edge);
    else if (shouldShowNodeInBranchView(edge.branch_id, activeBranch, showAll)) {
      resolved.push({
        source_id: endpoint(edge.source_id, edge.branch_id),
        target_id: endpoint(edge.target_id, edge.branch_id),
      });
    }
  }
  branchWaveEdges.set(edges, { nodes, activeBranch, showAll, edges: resolved });
  return resolved;
}

export const CAUSAL_WAVE_MAX_HOPS = 2;
export const CAUSAL_WAVE_HOP_DELAY_SEC = 0.2;
export const CAUSAL_WAVE_EDGE_DURATION_SEC = 0.52;
export const CAUSAL_WAVE_NODE_DURATION_SEC = 0.56;
export const CAUSAL_WAVE_MAX_EDGES = 48;
export const CAUSAL_WAVE_MAX_NODES = 32;
const MAX_UPSTREAM_ECHOES = 12;

interface WavePulseEntry {
  startSec: number;
  durationSec: number;
  strength: number;
}

// Only a handful of sources participate in a pulse. Probe those first without
// constructing a composite string for every visible edge on every frame.
const activeEdgeWaves = new Map<string, Map<string, WavePulseEntry>>();
const activeNodeWaves = new Map<string, WavePulseEntry>();
let activeWaveOriginId: string | null = null;
let activeWaveExpiresAtSec = 0;

function cleanId(id: string): string {
  return id.startsWith("#") ? id.slice(1) : id;
}

interface WaveIndex {
  outgoing: Map<string, string[]>;
  upstream: Map<string, string[]>;
}

// Scene deltas retain the raw edge array only while its topology is unchanged.
// Preserve snapshot order and duplicates because the wave budgets apply in order.
const waveIndices = new WeakMap<readonly CausalWaveEdgeRef[], WaveIndex>();

function waveIndexFor(edges: readonly CausalWaveEdgeRef[]): WaveIndex {
  const cached = waveIndices.get(edges);
  if (cached) return cached;
  const outgoing = new Map<string, string[]>();
  const upstream = new Map<string, string[]>();
  for (const edge of edges) {
    const src = cleanId(edge.source_id);
    const tgt = cleanId(edge.target_id);
    if (src === tgt) continue;
    const targets = outgoing.get(src);
    if (targets) targets.push(tgt);
    else outgoing.set(src, [tgt]);
    const sources = upstream.get(tgt);
    if (!sources) upstream.set(tgt, [src]);
    else if (sources.length < MAX_UPSTREAM_ECHOES) sources.push(src);
  }
  const index = { outgoing, upstream };
  waveIndices.set(edges, index);
  return index;
}

export function prewarmCausalWaveIndex(edges: readonly CausalWaveEdgeRef[]): void {
  waveIndexFor(edges);
}

function nowMonotonicSec(): number {
  return (typeof performance !== "undefined" ? performance.now() : Date.now()) * 0.001;
}

function evalWaveBell(entry: WavePulseEntry, nowSec: number): number {
  const u = (nowSec - entry.startSec) / entry.durationSec;
  if (u <= 0 || u >= 1) return 0;
  // Crisp front edge, silky exponential tail: peaks around u = 0.32
  const rise = Math.min(1, u / 0.28);
  const smoothRise = rise * rise * (3 - 2 * rise);
  const tail = Math.pow(1 - u, 1.55);
  return Math.min(1, smoothRise * tail * 1.65 * entry.strength);
}

/**
 * Triggers a bounded 2-hop downstream (+ 1-hop soft upstream echo) optical causal wave from `originNodeId`.
 * The first wave indexes the snapshot if idle warm-up hasn't done so. Each wave lights up to 48 edges and 32 nodes.
 */
export function triggerCausalSelectionWave(
  originNodeId: string | null,
  edges: ReadonlyArray<CausalWaveEdgeRef>,
  nowSec = nowMonotonicSec(),
): void {
  activeEdgeWaves.clear();
  activeNodeWaves.clear();
  activeWaveExpiresAtSec = 0;
  if (!originNodeId) {
    activeWaveOriginId = null;
    return;
  }
  const origin = cleanId(originNodeId);
  activeWaveOriginId = origin;
  if (edges.length === 0) {
    activeNodeWaves.set(origin, {
      startSec: nowSec,
      durationSec: CAUSAL_WAVE_NODE_DURATION_SEC * 0.85,
      strength: 0.75,
    });
    activeWaveExpiresAtSec = nowSec + CAUSAL_WAVE_NODE_DURATION_SEC;
    wakeCanvasFrameLoop();
    return;
  }

  const { outgoing, upstream } = waveIndexFor(edges);
  const directUpstream = upstream.get(origin) ?? [];

  let maxEndSec = nowSec;
  const recordNodeWave = (nid: string, startSec: number, strength: number) => {
    if (activeNodeWaves.size >= CAUSAL_WAVE_MAX_NODES && !activeNodeWaves.has(nid)) return;
    const prev = activeNodeWaves.get(nid);
    if (prev && prev.startSec <= startSec && prev.strength >= strength) return;
    activeNodeWaves.set(nid, {
      startSec,
      durationSec: CAUSAL_WAVE_NODE_DURATION_SEC,
      strength,
    });
    maxEndSec = Math.max(maxEndSec, startSec + CAUSAL_WAVE_NODE_DURATION_SEC);
  };

  let waveEdgeCount = 0;
  const recordEdgeWave = (src: string, tgt: string, startSec: number, strength: number) => {
    if (waveEdgeCount >= CAUSAL_WAVE_MAX_EDGES) return;
    let targets = activeEdgeWaves.get(src);
    if (!targets) {
      targets = new Map();
      activeEdgeWaves.set(src, targets);
    }
    if (targets.has(tgt)) return;
    waveEdgeCount++;
    targets.set(tgt, {
      startSec,
      durationSec: CAUSAL_WAVE_EDGE_DURATION_SEC,
      strength,
    });
    maxEndSec = Math.max(maxEndSec, startSec + CAUSAL_WAVE_EDGE_DURATION_SEC);
  };

  // Origin node ignites immediately
  recordNodeWave(origin, nowSec, 0.85);

  // Soft 1-hop upstream echo so users see what caused the selected node
  for (let i = 0; i < directUpstream.length; i++) {
    const up = directUpstream[i]!;
    recordEdgeWave(up, origin, nowSec + 0.04, 0.52);
    recordNodeWave(up, nowSec + 0.14, 0.42);
  }

  // Bounded 2-hop downstream BFS cascade
  const visited = new Set<string>([origin]);
  let frontier: string[] = [origin];
  for (let hop = 0; hop < CAUSAL_WAVE_MAX_HOPS && frontier.length > 0; hop++) {
    const nextFrontier: string[] = [];
    const edgeStart = nowSec + hop * CAUSAL_WAVE_HOP_DELAY_SEC;
    const nodeArrival = edgeStart + CAUSAL_WAVE_HOP_DELAY_SEC * 0.72;
    const strength = hop === 0 ? 1.0 : 0.68;

    for (let i = 0; i < frontier.length; i++) {
      const src = frontier[i]!;
      const targets = outgoing.get(src);
      if (!targets) continue;
      for (let j = 0; j < targets.length; j++) {
        const tgt = targets[j]!;
        recordEdgeWave(src, tgt, edgeStart, strength);
        recordNodeWave(tgt, nodeArrival, strength * 0.92);
        if (!visited.has(tgt) && activeNodeWaves.size < CAUSAL_WAVE_MAX_NODES) {
          visited.add(tgt);
          nextFrontier.push(tgt);
        }
        if (waveEdgeCount >= CAUSAL_WAVE_MAX_EDGES) break;
      }
      if (waveEdgeCount >= CAUSAL_WAVE_MAX_EDGES) break;
    }
    frontier = nextFrontier;
  }

  activeWaveExpiresAtSec = maxEndSec;
  wakeCanvasFrameLoop();
}

/** O(1) check whether a causal selection ripple is currently animating. Automatically prunes when expired. */
export function hasActiveCausalWave(nowSec = nowMonotonicSec()): boolean {
  if (activeWaveExpiresAtSec <= 0) return false;
  if (nowSec >= activeWaveExpiresAtSec) {
    activeEdgeWaves.clear();
    activeNodeWaves.clear();
    activeWaveExpiresAtSec = 0;
    return false;
  }
  return activeEdgeWaves.size > 0 || activeNodeWaves.size > 0;
}

/** One lookup per placed source, even when it has many outgoing wires. */
export function hasCausalWaveTargets(sourceCleanId: string): boolean {
  return activeEdgeWaves.has(sourceCleanId);
}

/** Returns `[0..1]` wave energy passing along a directed edge at `nowSec`. */
export function sampleCausalWaveEdgeEnergy(
  sourceCleanId: string,
  targetCleanId: string,
  nowSec = nowMonotonicSec(),
): number {
  if (activeEdgeWaves.size === 0 || nowSec >= activeWaveExpiresAtSec) return 0;
  const entry = activeEdgeWaves.get(sourceCleanId)?.get(targetCleanId);
  return entry ? evalWaveBell(entry, nowSec) : 0;
}

/** Returns `[0..1]` buoyant arrival wave energy on a node sculpture at `nowSec`. */
export function sampleCausalWaveNodeEnergy(
  nodeCleanId: string,
  nowSec = nowMonotonicSec(),
): number {
  if (activeNodeWaves.size === 0 || nowSec >= activeWaveExpiresAtSec) return 0;
  const entry = activeNodeWaves.get(nodeCleanId);
  return entry ? evalWaveBell(entry, nowSec) : 0;
}

export function getActiveCausalWaveOriginId(): string | null {
  return activeWaveOriginId;
}

export function resetCausalWaveForTest(): void {
  activeEdgeWaves.clear();
  activeNodeWaves.clear();
  activeWaveOriginId = null;
  activeWaveExpiresAtSec = 0;
}
