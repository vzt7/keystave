import { applyRestingEdgeColorRestraint, resolveEdgeEndpointColors } from "./edgeStyling.ts";
import { batchColorRgb01 } from "./gl/glContext.ts";
import type { EdgeStaticMeta } from "./sceneStatic.ts";

interface EdgeEndpoint {
  smoothAccent: string;
  effectiveStatus: string;
}

// Relation and branch are immutable on the edge. A single cached pair per edge
// survives camera changes while still tracking theme, status and animation.
export function resolveBatchEdgeColors(
  item: { edgeMeta: EdgeStaticMeta; s: EdgeEndpoint; tNode: EdgeEndpoint },
  isDimmed: boolean,
  mainlineAccentHex: string,
  neutralWireHex: string,
  smoothHighlight: number,
  gpuTint = false,
) {
  const { edgeMeta, s, tNode } = item;
  const { edge: e, isNeg, isWhatIf } = edgeMeta;
  const source = s.smoothAccent || mainlineAccentHex;
  const target = tNode.smoothAccent || mainlineAccentHex;
  const cached = edgeMeta.wireColors;
  const blend = gpuTint ? -1 : Math.min(0.72, Math.max(0.24, smoothHighlight));
  if (cached && cached.source === source && cached.target === target &&
      cached.sourceStatus === s.effectiveStatus && cached.targetStatus === tNode.effectiveStatus &&
      cached.neutral === neutralWireHex && cached.dimmed === isDimmed &&
      cached.blend === blend) return cached.pair;

  const rawEdgeColors = resolveEdgeEndpointColors({
    mainlineAccentHex,
    isDimmed,
    isNeg,
    isWhatIf,
    branchId: e.branch_id,
    sourceAccentHex: s.smoothAccent,
    targetAccentHex: tNode.smoothAccent,
    sourceStatus: s.effectiveStatus,
    targetStatus: tNode.effectiveStatus,
    relation: e.relation,
  });
  const edgeColors = gpuTint ? rawEdgeColors : applyRestingEdgeColorRestraint(rawEdgeColors, {
    smoothHighlight,
    neutralWireHex,
    isDimmed,
    isNeg,
    isWhatIf,
    sourceStatus: s.effectiveStatus,
    targetStatus: tNode.effectiveStatus,
  });
  const pair = {
    ...edgeColors,
    startRgb: batchColorRgb01(edgeColors.startHex),
    endRgb: batchColorRgb01(edgeColors.endHex),
  };
  edgeMeta.wireColors = {
    source, target, sourceStatus: s.effectiveStatus, targetStatus: tNode.effectiveStatus,
    neutral: neutralWireHex, dimmed: isDimmed, blend, pair,
  };
  return pair;
}
