// Per-node temporal transitions (timeline morphs) and plugin pulse state.
import { cleanNodeIdOf } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import type { NodeTemporalTransitionState } from "./canvasTypes.ts";
import { lerpHexColor } from "./drawPrimitives.ts";

const DEFAULT_TEMPORAL_MORPH_RATE = 7.2;
const STATUS_FLASH_DECAY_RATE = 3.4;

function resolveStatusFlashKind(
  prevStatus: string | undefined,
  nextStatus: string | undefined,
): "falsified" | "stale" | "restored" | undefined {
  if (!prevStatus || !nextStatus || prevStatus === nextStatus) return undefined;
  if (nextStatus === "falsified") return "falsified";
  if (nextStatus === "stale") return "stale";
  if (prevStatus === "falsified" || prevStatus === "stale") return "restored";
  return undefined;
}

export function stepNodeTemporalTransition(
  prev: NodeTemporalTransitionState | undefined,
  targetVisible: boolean,
  targetAccentHex: string,
  dt = 1 / 60,
  targetStatus?: string,
): NodeTemporalTransitionState {
  const targetPresence = targetVisible ? 1.0 : 0.0;
  if (!prev) {
    const initial: NodeTemporalTransitionState = {
      presence: targetPresence,
      pulse: 0.0,
      accentHex: targetAccentHex,
    };
    if (targetStatus !== undefined) {
      initial.lastStatus = targetStatus;
    }
    return initial;
  }
  const prevHold = prev.holdSec && prev.holdSec > 0 ? prev.holdSec : 0;
  const statusChangedKind =
    prevHold === 0 ? resolveStatusFlashKind(prev.lastStatus, targetStatus) : undefined;
  const prevFlash = prev.statusFlash && prev.statusFlash > 0 ? prev.statusFlash : 0;
  if (
    prevHold === 0 &&
    prev.presence === targetPresence &&
    prev.pulse === 0.0 &&
    prevFlash === 0 &&
    statusChangedKind === undefined &&
    prev.accentHex === targetAccentHex &&
    prev.pendingPulse === undefined &&
    prev.heldStatus === undefined &&
    prev.morphRate === undefined &&
    (targetStatus === undefined || prev.lastStatus === targetStatus)
  ) {
    return prev;
  }
  const safeDt = Math.max(0.001, Math.min(0.08, Number.isFinite(dt) ? dt : 1 / 60));
  const rate =
    prev.morphRate && Number.isFinite(prev.morphRate) && prev.morphRate > 0
      ? prev.morphRate
      : DEFAULT_TEMPORAL_MORPH_RATE;
  const pulseDecayRate =
    prev.morphRate && Number.isFinite(prev.morphRate) && prev.morphRate > 0
      ? Math.min(2.8, Math.max(1.1, rate * 0.45))
      : 2.8;

  if (prevHold > 0) {
    // If target reversed back to the already-held visual state mid-flight, cancel hold immediately.
    const revertedToHeldState =
      Math.abs(prev.presence - targetPresence) < 0.003 &&
      prev.accentHex.toLowerCase() === targetAccentHex.toLowerCase() &&
      !prev.pendingPulse;
    if (!revertedToHeldState && prevHold > safeDt) {
      const decayedPulse =
        prev.pulse > 0.004 ? prev.pulse * Math.exp(-pulseDecayRate * safeDt) : 0.0;
      const heldNext: NodeTemporalTransitionState = {
        presence: prev.presence,
        pulse: decayedPulse,
        accentHex: prev.accentHex,
        holdSec: prevHold - safeDt,
      };
      if (prev.pendingPulse && prev.pendingPulse > 0) {
        heldNext.pendingPulse = prev.pendingPulse;
      }
      if (prev.heldStatus !== undefined) {
        heldNext.heldStatus = prev.heldStatus;
      }
      if (prev.morphRate !== undefined) {
        heldNext.morphRate = prev.morphRate;
      }
      if (prev.lastStatus !== undefined) {
        heldNext.lastStatus = prev.lastStatus;
      }
      return heldNext;
    }
  }

  const remDt = prevHold > 0 ? Math.max(0.0005, safeDt - prevHold) : safeDt;
  const triggerKind =
    statusChangedKind ??
    (prevHold > 0 ? resolveStatusFlashKind(prev.heldStatus ?? prev.lastStatus, targetStatus) : undefined);
  const rawBasePulse =
    prevHold > 0 && prev.pendingPulse && prev.pendingPulse > 0
      ? Math.max(prev.pulse, prev.pendingPulse)
      : prev.pulse;
  const basePulse = triggerKind ? Math.max(rawBasePulse, 0.92) : rawBasePulse;
  const alpha = Math.min(1.0, 1.0 - Math.exp(-rate * remDt));
  const nextPresence = prev.presence + (targetPresence - prev.presence) * alpha;
  const snappedPresence =
    Math.abs(targetPresence - nextPresence) < 0.003 ? targetPresence : nextPresence;
  const nextPulse =
    prevHold > 0 && prev.pendingPulse && prev.pendingPulse > 0
      ? basePulse * Math.exp(-pulseDecayRate * Math.max(0, safeDt - prevHold))
      : basePulse > 0.004
        ? basePulse * Math.exp(-pulseDecayRate * remDt)
        : 0.0;
  const snappedPulse = nextPulse > 0.004 ? nextPulse : 0.0;

  const baseFlash = triggerKind ? 1.0 : prevFlash;
  const decayedFlash = baseFlash > 0.004 ? baseFlash * Math.exp(-STATUS_FLASH_DECAY_RATE * remDt) : 0.0;
  const snappedFlash = decayedFlash > 0.004 ? decayedFlash : 0.0;
  const nextFlashKind = snappedFlash > 0 ? (triggerKind ?? prev.statusFlashKind) : undefined;

  const nextAccentHex =
    prev.accentHex.toLowerCase() === targetAccentHex.toLowerCase()
      ? targetAccentHex
      : lerpHexColor(prev.accentHex, targetAccentHex, Math.min(1.0, alpha * 1.15));
  const settled =
    snappedPresence === targetPresence &&
    snappedPulse === 0.0 &&
    snappedFlash === 0.0 &&
    nextAccentHex.toLowerCase() === targetAccentHex.toLowerCase();
  const nextState: NodeTemporalTransitionState = {
    presence: snappedPresence,
    pulse: snappedPulse,
    accentHex: nextAccentHex,
  };
  if (targetStatus !== undefined) {
    nextState.lastStatus = targetStatus;
  } else if (prev.lastStatus !== undefined) {
    nextState.lastStatus = prev.lastStatus;
  }
  if (snappedFlash > 0) {
    nextState.statusFlash = snappedFlash;
    if (nextFlashKind) {
      nextState.statusFlashKind = nextFlashKind;
    }
  }
  if (!settled && prev.morphRate !== undefined) {
    nextState.morphRate = prev.morphRate;
  }
  return nextState;
}

/** Run after placement has stepped every mapped node, including hidden ones.
 * The animation map is then a superset of the scene keys. An equal size means
 * no cleanup is needed. Visibility is deliberately irrelevant during exits. */
export function pruneUnmappedTemporalTransitions(
  map: Map<string, NodeTemporalTransitionState>,
  mapped: ReadonlyMap<string, unknown>,
): void {
  if (map.size <= mapped.size) return;
  for (const key of map.keys()) {
    if (!mapped.has(key)) map.delete(key);
  }
}

export function hasActiveNodeTemporalTransitions(
  map: ReadonlyMap<string, NodeTemporalTransitionState>,
): boolean {
  for (const state of map.values()) {
    if (
      (state.holdSec !== undefined && state.holdSec > 0) ||
      state.pulse > 0.004 ||
      (state.statusFlash !== undefined && state.statusFlash > 0.004) ||
      (state.presence > 0.003 && state.presence < 0.997)
    ) {
      return true;
    }
  }
  return false;
}

export function getNodeTemporalPulseState(
  nodeId: string,
  branchId?: string,
): { presence: number; pulse: number; accentHex: string } | undefined {
  const clean = cleanNodeIdOf(nodeId);
  if (branchId) {
    return wb.nodeTemporalStateMap.get(`${clean}::${branchId}`);
  }
  const activeBranch = wb.SNAP?.active_branch_id || "main";
  return (
    wb.nodeTemporalStateMap.get(`${clean}::${activeBranch}`) ??
    wb.nodeTemporalStateMap.get(`${clean}::main`) ??
    wb.nodeTemporalStateMap.get(clean)
  );
}
