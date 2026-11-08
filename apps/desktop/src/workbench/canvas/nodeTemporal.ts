// Per-node temporal transitions (timeline morphs) and plugin pulse state.
import { cleanNodeIdOf } from "../core/dom.ts";
import { wb } from "../core/state.ts";
import type { NodeTemporalTransitionState } from "./canvasTypes.ts";
import { lerpHexColor } from "./drawPrimitives.ts";

export function stepNodeTemporalTransition(
  prev: NodeTemporalTransitionState | undefined,
  targetVisible: boolean,
  targetAccentHex: string,
  dt = 1 / 60,
): NodeTemporalTransitionState {
  const targetPresence = targetVisible ? 1.0 : 0.0;
  if (!prev) {
    return {
      presence: targetPresence,
      pulse: 0.0,
      accentHex: targetAccentHex,
    };
  }
  if (
    prev.presence === targetPresence &&
    prev.pulse === 0.0 &&
    prev.accentHex === targetAccentHex
  ) {
    return prev;
  }
  const safeDt = Math.max(0.001, Math.min(0.08, Number.isFinite(dt) ? dt : 1 / 60));
  const alpha = Math.min(1.0, 1.0 - Math.exp(-13.5 * safeDt));
  const nextPresence = prev.presence + (targetPresence - prev.presence) * alpha;
  const snappedPresence =
    Math.abs(targetPresence - nextPresence) < 0.003 ? targetPresence : nextPresence;
  const nextPulse = prev.pulse > 0.004 ? prev.pulse * Math.exp(-2.8 * safeDt) : 0.0;
  const nextAccentHex =
    prev.accentHex.toLowerCase() === targetAccentHex.toLowerCase()
      ? targetAccentHex
      : lerpHexColor(prev.accentHex, targetAccentHex, Math.min(1.0, alpha * 1.15));
  return {
    presence: snappedPresence,
    pulse: nextPulse,
    accentHex: nextAccentHex,
  };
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
