// Pure, bounded O(1)-idle causal selection ripple wave engine (Phase 3).
//
// When the user selects or focuses a node, launches a brief multi-hop optical wave along its
// downstream causal edges (and a soft 1-hop upstream echo) so cause-to-effect flow is felt
// physically across sculptures and liquid-fiber wires without changing constant particle velocity (PIT-26).
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";

export interface CausalWaveEdgeRef {
  source_id: string;
  target_id: string;
}

export const CAUSAL_WAVE_MAX_HOPS = 2;
export const CAUSAL_WAVE_HOP_DELAY_SEC = 0.2;
export const CAUSAL_WAVE_EDGE_DURATION_SEC = 0.52;
export const CAUSAL_WAVE_NODE_DURATION_SEC = 0.56;
export const CAUSAL_WAVE_MAX_EDGES = 48;
export const CAUSAL_WAVE_MAX_NODES = 32;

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
 * Safe and sub-millisecond on 10k-node graphs because traversal caps at 48 edges / 32 nodes.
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

  // Build compact outgoing index + collect direct 1-hop upstream edges in a single scan
  const outgoing = new Map<string, string[]>();
  const directUpstream: string[] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    const src = cleanId(e.source_id);
    const tgt = cleanId(e.target_id);
    if (src === tgt) continue;
    let list = outgoing.get(src);
    if (!list) {
      list = [];
      outgoing.set(src, list);
    }
    list.push(tgt);
    if (tgt === origin && directUpstream.length < 12) {
      directUpstream.push(src);
    }
  }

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
