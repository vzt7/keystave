// Node/edge structural weights, edge highlight profiles and endpoint colors.
import type { EdgeIntensityMode } from "../core/types.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { lerpHexColor, statusAccentColor } from "./drawPrimitives.ts";

export interface NodeStructuralWeightProfile {
  cleanId: string;
  inDeg: number;
  outDeg: number;
  totalDeg: number;
  twoHopNeighborScore: number;
  crossDocEdgeCount: number;
  rawScore: number;
  /** Log-damped normalized centrality weight in `[0.0 .. 1.0]` */
  weight: number;
  /** 2D workflow card scale factor in `[0.95 .. 1.10]` */
  scale2d: number;
  /** 3D SDF sculpture & pedestal scale factor in `[0.88 .. 1.35]` */
  scale3d: number;
}

export interface EdgeWeightSalienceProfile {
  /** Geometric mean of endpoint weights (`sqrt(wS * wT)`): high when connecting two large hubs (Arterial Backbone) */
  backboneWeight: number;
  /** Max of endpoint weights (`max(wS, wT)`): high when touching at least one large hub */
  hubTouchWeight: number;
  /** Idle highlight boost in `[0.0 .. 0.28]` for unselected backbone/hub edges */
  idleHighlightBoost: number;
  /** Additional stroke width in `2D` (`px`) */
  widthBoost2d: number;
  /** Additional core stroke width in `3D` (`px`) */
  widthBoost3d: number;
}

/**
 * Evaluates structural centrality & neighborhood weight (`W_i in [0.0 .. 1.0]`) for every node in the scene:
 * 1. **1-Hop Weighted Degree (65%)**: Active positive edges (`1.0`), negative/falsified edges (`0.45`), plus `+0.5` cross-document bridge bonus.
 * 2. **2-Hop Neighborhood Density (25%)**: Sum of incident degrees of direct 1-hop neighbors (`0.35 * sum(deg(j))`), rewarding nodes embedded in dense relational clusters or bridging hubs.
 * 3. **Epistemic & Provenance Bonus (10%)**: Semantic weight for `principle` / `decision` / `outcome` nodes, `@source` citations, and `what-if/*` pivot branches.
 * 4. **Logarithmic Sub-Linear Saturation (`ln(1 + S_i) / ln(1 + S_ref)`)**: Prevents power-law super-hubs from exploding in size or overlapping neighboring cards.
 */
export function computeSceneNodeWeights(
  nodes: Array<{
    node_id: string;
    case_id?: string;
    node_type?: string;
    content?: string;
    sources?: string[];
  }>,
  edges: Array<{
    source_id: string;
    target_id: string;
    polarity?: string;
  }>,
  pivotBranchCountByNode?: ReadonlyMap<string, number>,
): Map<string, NodeStructuralWeightProfile> {
  const nodeCaseMap = new Map<string, string>();
  const adjMap = new Map<string, Set<string>>();
  const inDegMap = new Map<string, number>();
  const outDegMap = new Map<string, number>();
  const weightedDegMap = new Map<string, number>();
  const crossDocMap = new Map<string, number>();

  for (const n of nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    if (n.case_id) {
      nodeCaseMap.set(cleanId, n.case_id);
    }
    if (!adjMap.has(cleanId)) {
      adjMap.set(cleanId, new Set<string>());
    }
  }

  for (const e of edges) {
    const u = e.source_id.replace(/^#/, "");
    const v = e.target_id.replace(/^#/, "");
    if (!u || !v || u === v) continue;

    outDegMap.set(u, (outDegMap.get(u) ?? 0) + 1);
    inDegMap.set(v, (inDegMap.get(v) ?? 0) + 1);

    if (!adjMap.has(u)) adjMap.set(u, new Set<string>());
    if (!adjMap.has(v)) adjMap.set(v, new Set<string>());
    adjMap.get(u)!.add(v);
    adjMap.get(v)!.add(u);

    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const baseEdgeW = isNeg ? 0.45 : 1.0;
    const uCase = nodeCaseMap.get(u);
    const vCase = nodeCaseMap.get(v);
    const isCrossDoc = Boolean(uCase && vCase && uCase !== vCase);
    const crossBonus = isCrossDoc ? 0.5 : 0.0;
    if (isCrossDoc) {
      crossDocMap.set(u, (crossDocMap.get(u) ?? 0) + 1);
      crossDocMap.set(v, (crossDocMap.get(v) ?? 0) + 1);
    }

    weightedDegMap.set(u, (weightedDegMap.get(u) ?? 0) + baseEdgeW + crossBonus);
    weightedDegMap.set(v, (weightedDegMap.get(v) ?? 0) + baseEdgeW + crossBonus);
  }

  const rawEntries: Array<{
    cleanId: string;
    inDeg: number;
    outDeg: number;
    totalDeg: number;
    twoHopNeighborScore: number;
    crossDocEdgeCount: number;
    rawScore: number;
  }> = [];

  let maxRawScore = 3.2;

  for (const n of nodes) {
    const cleanId = n.node_id.replace(/^#/, "");
    const inDeg = inDegMap.get(cleanId) ?? 0;
    const outDeg = outDegMap.get(cleanId) ?? 0;
    const totalDeg = inDeg + outDeg;
    const degScore = weightedDegMap.get(cleanId) ?? 0;

    // 2-hop neighborhood relational density: sum of (neighbor degree - 1) across direct neighbors.
    // Damped when `totalDeg <= 1` so a degree-1 leaf hanging off a major hub stays leaf-sized instead of inflating.
    const neighbors = adjMap.get(cleanId);
    let neighborDegSum = 0;
    if (neighbors) {
      for (const nb of neighbors) {
        const nbDeg = (inDegMap.get(nb) ?? 0) + (outDegMap.get(nb) ?? 0);
        neighborDegSum += Math.max(0, nbDeg - 1);
      }
    }
    const twoHopDamping = totalDeg <= 1 ? 0.15 : 1.0;
    const twoHopNeighborScore = neighborDegSum * 0.35 * twoHopDamping;

    // Semantic & provenance bonus
    const nType = (n.node_type ?? "").toLowerCase();
    const typeBonus =
      nType === "principle"
        ? 0.85
        : nType === "decision" || nType === "outcome"
          ? 0.45
          : nType === "hypothesis"
            ? 0.25
            : 0.0;
    const sourceCount =
      (Array.isArray(n.sources) ? n.sources.length : 0) +
      (n.content && n.content.includes("@source:") ? 1 : 0);
    const sourceBonus = Math.min(0.7, sourceCount * 0.35);
    const pivotCount = pivotBranchCountByNode?.get(cleanId) ?? 0;
    const pivotBonus = pivotCount > 0 ? Math.min(0.6, 0.35 + pivotCount * 0.15) : 0.0;
    const semanticScore = typeBonus + sourceBonus + pivotBonus;

    const effectiveDegScore = Math.max(0, degScore - 0.45);
    const rawScore = 0.65 * effectiveDegScore + 0.25 * twoHopNeighborScore + 0.10 * semanticScore;
    if (rawScore > maxRawScore) {
      maxRawScore = rawScore;
    }

    rawEntries.push({
      cleanId,
      inDeg,
      outDeg,
      totalDeg,
      twoHopNeighborScore,
      crossDocEdgeCount: crossDocMap.get(cleanId) ?? 0,
      rawScore,
    });
  }

  const denom = Math.log(1 + maxRawScore);
  const result = new Map<string, NodeStructuralWeightProfile>();
  for (const item of rawEntries) {
    const weight =
      denom > 1e-6 ? Math.max(0, Math.min(1, Math.log(1 + item.rawScore) / denom)) : 0;
    result.set(item.cleanId, {
      ...item,
      weight,
      scale2d: Number((0.95 + 0.15 * weight).toFixed(4)),
      scale3d: Number((0.88 + 0.47 * weight).toFixed(4)),
    });
  }
  return result;
}

/**
 * Computes structural salience of an edge based on the weights (`[0.0 .. 1.0]`) of its two endpoints:
 * - **Hub-to-Hub Arterial Backbone (`backboneWeight = sqrt(wS * wT)`)**: Both endpoints are high-weight hubs;
 *   receives strong line-width and idle brightness reinforcement.
 * - **Hub-to-Leaf Branch (`hubTouchWeight = max(wS, wT)`)**: Only one endpoint is a large hub;
 *   receives a modest root boost while tapering toward the leaf in `computeEdgeEndpointFadeProfile`.
 */
export function computeEdgeWeightSalience(
  sourceWeight: number,
  targetWeight: number,
): EdgeWeightSalienceProfile {
  const wS = Math.max(0, Math.min(1, Number.isFinite(sourceWeight) ? sourceWeight : 0));
  const wT = Math.max(0, Math.min(1, Number.isFinite(targetWeight) ? targetWeight : 0));
  const backboneWeight = Math.sqrt(wS * wT);
  const hubTouchWeight = Math.max(wS, wT);
  const idleHighlightBoost = backboneWeight * 0.22 + (hubTouchWeight - backboneWeight) * 0.06;
  const widthBoost2d = backboneWeight * 0.80 + hubTouchWeight * 0.22;
  const widthBoost3d = backboneWeight * 0.90 + hubTouchWeight * 0.25;
  return {
    backboneWeight,
    hubTouchWeight,
    idleHighlightBoost,
    widthBoost2d,
    widthBoost3d,
  };
}

export interface EdgeEndpointFadeProfile {
  startAlpha: number;
  midAlpha: number;
  endAlpha: number;
  sourceParticleWeight: number;
  targetParticleWeight: number;
  fadesTowardSource: boolean;
  fadesTowardTarget: boolean;
}

/**
 * Computes endpoint-aware alpha & particle fade profile along an edge (`t = 0` source -> `t = 1` target).
 * - When an edge connects a highlighted node to an unhighlighted node, the highlight effect smoothly
 *   fades out (`淡出`) along the edge toward the unhighlighted endpoint (`unhighlightedAlpha`), and comet
 *   particles dissolve (`0.0`) before reaching the unhighlighted endpoint.
 * - When both endpoints are highlighted (e.g. `Shift + Click` multi-selection or hover on the second endpoint),
 *   both ends stay at full `peakAlpha`.
 * - When neither endpoint is interactively highlighted (`activeSpan <= 0.05`) and optional node weights
 *   (`sourceNodeWeight`, `targetNodeWeight`) are provided:
 *   - **Hub-to-Hub Backbone (`wS` & `wT` both high)**: stays bright end-to-end.
 *   - **Hub-to-Leaf Branch (`|wS - wT| > 0.15`)**: brightens at the large hub's root and gently tapers toward
 *     the low-weight leaf so large hubs radiate energy without creating a cluttered "spiderweb hairball".
 */
export function computeEdgeEndpointFadeProfile(params: {
  sourceEmphMix: number;
  targetEmphMix: number;
  peakAlpha: number;
  unhighlightedAlpha?: number;
  temporalPresence?: number;
  sourceNodeWeight?: number;
  targetNodeWeight?: number;
}): EdgeEndpointFadeProfile {
  const sW = Math.max(0, Math.min(1, params.sourceEmphMix));
  const tW = Math.max(0, Math.min(1, params.targetEmphMix));
  const presence = Math.max(0, Math.min(1, params.temporalPresence ?? 1.0));
  const peak = Math.max(0, Math.min(1, params.peakAlpha));
  const floor = Math.min(peak, Math.max(0, Math.min(1, params.unhighlightedAlpha ?? 0.14)));

  const hasStructuralWeights =
    params.sourceNodeWeight !== undefined || params.targetNodeWeight !== undefined;
  const nodeWS = Math.max(0, Math.min(1, params.sourceNodeWeight ?? 0));
  const nodeWT = Math.max(0, Math.min(1, params.targetNodeWeight ?? 0));

  const activeSpan = Math.max(sW, tW);
  if (activeSpan <= 0.05 && hasStructuralWeights) {
    const wMax = Math.max(nodeWS, nodeWT);
    const sTaper = 1.0 - 0.36 * Math.max(0, wMax - nodeWS);
    const tTaper = 1.0 - 0.36 * Math.max(0, wMax - nodeWT);
    const startAlpha = Math.max(floor, peak * sTaper) * presence;
    const endAlpha = Math.max(floor, peak * tTaper) * presence;
    const midAlpha = (startAlpha * 0.5 + endAlpha * 0.5) * (1 - 0.08 * Math.abs(nodeWS - nodeWT));
    return {
      startAlpha,
      midAlpha,
      endAlpha,
      sourceParticleWeight: 0.72 + 0.28 * sTaper,
      targetParticleWeight: 0.72 + 0.28 * tTaper,
      fadesTowardSource: nodeWT > nodeWS + 0.25,
      fadesTowardTarget: nodeWS > nodeWT + 0.25,
    };
  }

  const sFloor = hasStructuralWeights ? Math.min(peak, floor + nodeWS * 0.08) : floor;
  const tFloor = hasStructuralWeights ? Math.min(peak, floor + nodeWT * 0.08) : floor;

  const startRaw = peak - (peak - sFloor) * (activeSpan - sW);
  const endRaw = peak - (peak - tFloor) * (activeSpan - tW);
  const startAlpha = startRaw * presence;
  const endAlpha = endRaw * presence;
  const midAlpha = (startAlpha * 0.5 + endAlpha * 0.5) * (1 - 0.12 * Math.abs(sW - tW));

  const sourceParticleWeight = activeSpan > 0.05 ? sW / activeSpan : 1.0;
  const targetParticleWeight = activeSpan > 0.05 ? tW / activeSpan : 1.0;

  return {
    startAlpha,
    midAlpha,
    endAlpha,
    sourceParticleWeight,
    targetParticleWeight,
    fadesTowardSource: tW > sW + 0.2,
    fadesTowardTarget: sW > tW + 0.2,
  };
}

export interface CanvasEdgeHighlightProfileInput {
  mode: "2d" | "3d";
  isDimmedOtherDoc: boolean;
  bothOtherDoc?: boolean;
  hasSelection: boolean;
  selectedCount: number;
  isSourceSelected: boolean;
  isTargetSelected: boolean;
  isSourceHovered: boolean;
  isTargetHovered: boolean;
  hasActiveSpotlight: boolean;
  sourceInSpotlight: boolean;
  targetInSpotlight: boolean;
  sourceSpotMix: number;
  targetSpotMix: number;
  sourceEmphMix: number;
  targetEmphMix: number;
  sourceTemporalPresence: number;
  targetTemporalPresence: number;
  sourceTemporalPulse: number;
  targetTemporalPulse: number;
  edgeBranchAlpha: number;
  backboneWeight: number;
  idleHighlightBoost: number;
  isWhatIf: boolean;
  edgeIntensity: EdgeIntensityMode;
  sourceNodeWeight?: number;
  targetNodeWeight?: number;
  prevHighlight?: number;
  prevParticle?: number;
}

export interface CanvasEdgeHighlightProfileResult {
  isBothSelected: boolean;
  isDirectSelected: boolean;
  isDirectHovered: boolean;
  bothInSpotlight: boolean;
  anyInSpotlight: boolean;
  edgeIncidentSpotMix: number;
  edgeTemporalPresence: number;
  targetHighlight: number;
  smoothHighlight: number;
  targetParticle: number;
  smoothParticle: number;
  peakEdgeAlpha: number;
  unhighlightedEdgeAlpha: number;
  fadeProfile: EdgeEndpointFadeProfile;
  drawRank: number;
}

/**
 * Evaluates incident-aware 2D & 3D edge highlighting, comet particle intensity, z-layer rank,
 * and endpoint fade-out profile:
 * - Selecting a single node (`A -> B` or `U -> A`) highlights all direct incident edges (`targetHighlight = 1.0`,
 *   `targetParticle = 1.0`) and smoothly fades out from `peakEdgeAlpha` at the selected node toward
 *   `unhighlightedEdgeAlpha` at the unselected neighbor.
 * - Multi-selecting (`Shift + Click`) lights up edges whose endpoints are both selected end-to-end (`1.0`),
 *   while one-sided incident edges highlight (`0.90`) with endpoint fade-out.
 * - Unrelated edges touching zero selected/spotlighted/hovered nodes dim cleanly into background context.
 */
export function evaluateCanvasEdgeHighlightProfile(
  input: CanvasEdgeHighlightProfileInput,
): CanvasEdgeHighlightProfileResult {
  const is3d = input.mode === "3d";
  const isBothSelected =
    !input.isDimmedOtherDoc &&
    input.hasSelection &&
    input.isSourceSelected &&
    input.isTargetSelected;
  const isDirectSelected =
    !input.isDimmedOtherDoc &&
    input.hasSelection &&
    (input.isSourceSelected || input.isTargetSelected);
  const isDirectHovered =
    !input.isDimmedOtherDoc && (input.isSourceHovered || input.isTargetHovered);
  const bothInSpotlight = input.sourceInSpotlight && input.targetInSpotlight;
  const anyInSpotlight = input.sourceInSpotlight || input.targetInSpotlight;

  const sSpot = Math.max(0, Math.min(1, input.sourceSpotMix));
  const tSpot = Math.max(0, Math.min(1, input.targetSpotMix));
  const edgeIncidentSpotMix = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(sSpot, tSpot, isDirectHovered ? 0.72 : 0.0);

  const edgeTemporalPresence =
    Math.min(input.sourceTemporalPresence, input.targetTemporalPresence) *
    input.edgeBranchAlpha *
    (0.36 + 0.64 * edgeIncidentSpotMix);
  const edgeSlicePulse =
    Math.max(input.sourceTemporalPulse, input.targetTemporalPulse) * edgeIncidentSpotMix;

  let baseTargetHighlight: number;
  if (input.isDimmedOtherDoc) {
    baseTargetHighlight = 0.0;
  } else if (input.hasSelection) {
    if (isDirectSelected) {
      baseTargetHighlight = isBothSelected || input.selectedCount <= 1 ? 1.0 : 0.90;
    } else if (isDirectHovered) {
      baseTargetHighlight = 0.58 + input.backboneWeight * 0.12;
    } else {
      baseTargetHighlight = 0.0;
    }
  } else if (input.hasActiveSpotlight) {
    if (bothInSpotlight) {
      baseTargetHighlight = (is3d ? 0.80 : 0.78) + input.backboneWeight * 0.14;
    } else if (anyInSpotlight) {
      baseTargetHighlight = (is3d ? 0.68 : 0.66) + input.backboneWeight * 0.12;
    } else if (isDirectHovered) {
      baseTargetHighlight = 0.58 + input.backboneWeight * 0.12;
    } else {
      baseTargetHighlight = 0.0;
    }
  } else if (isDirectHovered) {
    baseTargetHighlight = (is3d ? 0.72 : 0.70) + input.backboneWeight * 0.14;
  } else {
    baseTargetHighlight =
      (is3d ? 0.32 : 0.30) + input.idleHighlightBoost + (input.isWhatIf ? 0.12 : 0);
  }

  const targetHighlight = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(baseTargetHighlight, edgeSlicePulse * (is3d ? 0.75 : 0.72)) * edgeIncidentSpotMix;
  const smoothHighlight =
    input.prevHighlight === undefined
      ? targetHighlight
      : input.prevHighlight + (targetHighlight - input.prevHighlight) * 0.20;

  let baseTargetParticle: number;
  if (input.isDimmedOtherDoc) {
    baseTargetParticle = 0.0;
  } else if (input.hasSelection) {
    if (isDirectSelected) {
      baseTargetParticle =
        isBothSelected || input.selectedCount <= 1
          ? 1.0
          : input.edgeIntensity !== "minimal"
            ? 0.90
            : 0.0;
    } else if (isDirectHovered) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : 0.62;
    } else {
      baseTargetParticle = 0.0;
    }
  } else if (input.hasActiveSpotlight) {
    if (bothInSpotlight) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : is3d ? 0.84 : 0.82;
    } else if (anyInSpotlight) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : is3d ? 0.72 : 0.70;
    } else if (isDirectHovered) {
      baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : 0.62;
    } else {
      baseTargetParticle = 0.0;
    }
  } else if (isDirectHovered) {
    baseTargetParticle = is3d ? 0.72 : 0.70;
  } else if (input.edgeIntensity === "full") {
    baseTargetParticle = (is3d ? 0.54 : 0.50) + input.backboneWeight * 0.14;
  } else if (input.edgeIntensity === "minimal") {
    baseTargetParticle = 0.0;
  } else {
    baseTargetParticle = (is3d ? 0.34 : 0.32) + input.backboneWeight * 0.16;
  }

  const targetParticle = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(baseTargetParticle, edgeSlicePulse * (is3d ? 0.88 : 0.85)) * edgeIncidentSpotMix;
  const smoothParticle =
    input.prevParticle === undefined
      ? targetParticle
      : input.prevParticle + (targetParticle - input.prevParticle) * 0.18;

  const peakEdgeAlpha = input.isDimmedOtherDoc
    ? is3d || input.bothOtherDoc
      ? 0.14
      : 0.22
    : 0.26 + smoothHighlight * 0.70;
  const unhighlightedEdgeAlpha = input.isDimmedOtherDoc
    ? 0.12
    : input.hasSelection || input.hasActiveSpotlight
      ? 0.18
      : 0.22;

  const effectiveSourceEmph = input.isDimmedOtherDoc
    ? 0.0
    : input.sourceEmphMix * Math.max(sSpot, input.isSourceHovered ? 0.85 : 0.0);
  const effectiveTargetEmph = input.isDimmedOtherDoc
    ? 0.0
    : input.targetEmphMix * Math.max(tSpot, input.isTargetHovered ? 0.85 : 0.0);

  const fadeProfile = computeEdgeEndpointFadeProfile({
    sourceEmphMix: effectiveSourceEmph,
    targetEmphMix: effectiveTargetEmph,
    peakAlpha: peakEdgeAlpha,
    unhighlightedAlpha: unhighlightedEdgeAlpha,
    temporalPresence: edgeTemporalPresence,
    sourceNodeWeight: input.sourceNodeWeight,
    targetNodeWeight: input.targetNodeWeight,
  });

  const drawRank =
    (isBothSelected
      ? 300
      : isDirectSelected
        ? 220
        : isDirectHovered
          ? 150
          : bothInSpotlight
            ? 120
            : anyInSpotlight
              ? 90
              : input.isDimmedOtherDoc
                ? 0
                : 20) +
    smoothHighlight * 10;

  return {
    isBothSelected,
    isDirectSelected,
    isDirectHovered,
    bothInSpotlight,
    anyInSpotlight,
    edgeIncidentSpotMix,
    edgeTemporalPresence,
    targetHighlight,
    smoothHighlight,
    targetParticle,
    smoothParticle,
    peakEdgeAlpha,
    unhighlightedEdgeAlpha,
    fadeProfile,
    drawRank,
  };
}

export function sampleEdgeFadeAlphaAtT(profile: EdgeEndpointFadeProfile, t: number): number {
  const clampedT = Math.max(0, Math.min(1, t));
  if (clampedT <= 0.5) {
    const u = clampedT * 2;
    const smoothU = u * u * (3 - 2 * u);
    return profile.startAlpha + (profile.midAlpha - profile.startAlpha) * smoothU;
  }
  const u = (clampedT - 0.5) * 2;
  const smoothU = u * u * (3 - 2 * u);
  return profile.midAlpha + (profile.endAlpha - profile.midAlpha) * smoothU;
}

/** Comet particle travel speed, in edge lengths per second (2D & 3D). */
export const EDGE_PARTICLE_SPEED = 0.24;

/**
 * Position (`t` in `[0, 1)`) of an edge's comet particle. Depends on time and a stable per-edge
 * offset only: selection and hover change a particle's size and alpha, never its position or speed.
 * (A highlight-scaled speed multiplied by the ever-growing `animTick` made particles jump on select.)
 */
export function edgeParticlePhaseAt(animTick: number, phaseOffset = 0): number {
  const phase = (animTick * EDGE_PARTICLE_SPEED + phaseOffset) % 1.0;
  return phase < 0 ? phase + 1.0 : phase;
}

export function sampleEdgeParticleWeightAtT(profile: EdgeEndpointFadeProfile, t: number): number {
  const clampedT = Math.max(0, Math.min(1, t));
  const smoothT = clampedT * clampedT * (3 - 2 * clampedT);
  return (
    profile.sourceParticleWeight +
    (profile.targetParticleWeight - profile.sourceParticleWeight) * smoothT
  );
}

export function hexToRgba(hex: string, alpha: number): string {
  const clampedAlpha = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const clean = hex.replace("#", "").trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${clampedAlpha.toFixed(3)})`;
    }
  }
  return hex;
}

export interface EdgeEndpointColorPair {
  startHex: string;
  midHex: string;
  endHex: string;
}

export interface ResolveEdgeEndpointColorsInput {
  theme: string;
  prevTheme?: string;
  themeMix?: number;
  isDimmed?: boolean;
  isNeg?: boolean;
  isWhatIf?: boolean;
  branchId?: string;
  sourceAccentHex?: string;
  targetAccentHex?: string;
}

/**
 * Resolves unified endpoint & midpoint colors for causal edges in both 2D and 3D modes so
 * edges and their connected nodes always share a coherent visual identity across all 4 themes:
 * - Dimmed (outside active file scope): `#52525B`
 * - Negative (`! falsifies` / `! supersedes`): `#F43F5E` (matches falsified node `#F43F5E`)
 * - Counterfactual (`what-if/*`): branch palette `accentHex` (matches what-if node `accentHex`)
 * - Positive mainline edges: smooth gradient from source node's live `smoothAccent` (`startHex`)
 *   to target node's live `smoothAccent` (`endHex`), defaulting to the active theme's node accent
 *   (`maquette` `#38BDF8`, `glass` `#10B981`, `tabletop` `#06B6D4`, `terrain` `#14B8A6`).
 */
export function resolveEdgeEndpointColors(
  input: ResolveEdgeEndpointColorsInput,
): EdgeEndpointColorPair {
  if (input.isDimmed) {
    return { startHex: "#52525B", midHex: "#52525B", endHex: "#52525B" };
  }
  if (input.isNeg) {
    return { startHex: "#F43F5E", midHex: "#F43F5E", endHex: "#F43F5E" };
  }
  if (input.isWhatIf) {
    const wiHex = getWhatIfBranchVisualToken(input.branchId ?? "what-if/default").accentHex;
    return { startHex: wiHex, midHex: wiHex, endHex: wiHex };
  }
  const mix = input.themeMix ?? 1.0;
  const fromTheme = input.prevTheme ?? input.theme;
  const themeDefaultHex =
    mix < 0.999 && fromTheme !== input.theme
      ? lerpHexColor(
          statusAccentColor("active", "main", fromTheme),
          statusAccentColor("active", "main", input.theme),
          mix,
        )
      : statusAccentColor("active", "main", input.theme);
  const startHex = input.sourceAccentHex || themeDefaultHex;
  const endHex = input.targetAccentHex || themeDefaultHex;
  const midHex = startHex === endHex ? startHex : lerpHexColor(startHex, endHex, 0.5);
  return { startHex, midHex, endHex };
}

export function createEdgeGradientOrColor(
  ctx: CanvasRenderingContext2D,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  colors: string | EdgeEndpointColorPair,
  profile: EdgeEndpointFadeProfile,
  alphaScale = 1.0,
): string | CanvasGradient {
  const startHex = typeof colors === "string" ? colors : colors.startHex;
  const midHex = typeof colors === "string" ? colors : colors.midHex;
  const endHex = typeof colors === "string" ? colors : colors.endHex;
  const a0 = profile.startAlpha * alphaScale;
  const aMid = profile.midAlpha * alphaScale;
  const a1 = profile.endAlpha * alphaScale;
  if (
    typeof ctx.createLinearGradient !== "function" ||
    (Math.abs(a0 - a1) < 0.012 && startHex === endHex) ||
    Math.hypot(endX - startX, endY - startY) < 1
  ) {
    return hexToRgba(midHex, (a0 + a1) * 0.5);
  }
  const grad = ctx.createLinearGradient(startX, startY, endX, endY);
  grad.addColorStop(0.0, hexToRgba(startHex, a0));
  grad.addColorStop(0.5, hexToRgba(midHex, aMid));
  grad.addColorStop(1.0, hexToRgba(endHex, a1));
  return grad;
}
