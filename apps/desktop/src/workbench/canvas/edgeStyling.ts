// Node/edge structural weights, edge highlight profiles and endpoint colors.
import { I18N_EN } from "../core/i18nEn.ts";
import { I18N_ZH } from "../core/i18nZh.ts";
import type { EdgeIntensityMode, LangCode } from "../core/types.ts";
import { getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { evalCubicBezier, lerpHexColor } from "./drawPrimitives.ts";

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
    class?: string;
    kind?: string;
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
    const nClass = (n.class ?? n.kind ?? "").toLowerCase();
    const typeBonus =
      nClass === "principle"
        ? 0.85
        : nClass === "decision" || nClass === "outcome" || nClass === "goal"
          ? 0.45
          : nClass === "claim" || nClass === "option" || nClass === "question"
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
    return writeStructuralFade({} as EdgeEndpointFadeProfile, nodeWS, nodeWT, peak, floor, presence);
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

function writeStructuralFade(
  out: EdgeEndpointFadeProfile, nodeWS: number, nodeWT: number, peak: number, floor: number, presence: number,
): EdgeEndpointFadeProfile {
  const wMax = Math.max(nodeWS, nodeWT);
  const sTaper = 1 - 0.24 * Math.max(0, wMax - nodeWS);
  const tTaper = 1 - 0.24 * Math.max(0, wMax - nodeWT);
  out.startAlpha = Math.max(floor, peak * sTaper) * presence;
  out.endAlpha = Math.max(floor, peak * tTaper) * presence;
  out.midAlpha = (out.startAlpha * 0.5 + out.endAlpha * 0.5) * (1 - 0.08 * Math.abs(nodeWS - nodeWT));
  out.sourceParticleWeight = 0.72 + 0.28 * sTaper;
  out.targetParticleWeight = 0.72 + 0.28 * tTaper;
  out.fadesTowardSource = nodeWT > nodeWS + 0.25;
  out.fadesTowardTarget = nodeWS > nodeWT + 0.25;
  return out;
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
  /** True while the pointer hovers this edge's cross-document bundle count badge. */
  isBundleHovered?: boolean;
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
  /** The edge's relation (`CAUSES`, `LINKS`, ...): associative links rest as quiet hairlines. */
  relation?: string;
  sourceNodeWeight?: number;
  targetNodeWeight?: number;
  /** Total renderable scene edge count used for compact-scene readability tuning. */
  sceneEdgeCount?: number;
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
  /** Multiplier for the core, aura and ribbon widths: below 1 only for a resting associative link. */
  widthScale: number;
}

/**
 * Relations that associate rather than cause (`-> links`). Unless the edge intensity is `full`, they
 * rest as thin, faint wires without particles and draw like any edge once an endpoint is in focus
 * (`docs/standards/frontend-and-canvas.md` §3): they are mostly long cross-document arcs to principles and
 * would otherwise outweigh the causal chains inside a document.
 */
export function isAssociativeEdgeRelation(relation: string | null | undefined): boolean {
  return typeof relation === "string" && relation.trim().toLowerCase() === "links";
}

export type EdgeRelationKind = "causes" | "supports" | "depends_on" | "links" | "falsifies" | "supersedes";

/** How a relation draws its wire, the same in every theme (`docs/standards/frontend-and-canvas.md` §3). */
export interface EdgeRelationStyle {
  readonly kind: EdgeRelationKind;
  /** Multiplier for the core, aura and ribbon widths. */
  readonly widthScale: number;
  /** Dash pattern along the wire in world units, or `null` for a solid wire. */
  readonly dash: { readonly period: number; readonly duty: number } | null;
  /** A direction chevron even while the edge rests (positive relations; links only once highlighted). */
  readonly restingChevron: boolean;
  /** Mark near the target end, `cross` (×) or `bar` (⊣); it replaces the chevron. */
  readonly terminal: "none" | "cross" | "bar";
  /** Fixed wire color of a negative relation; `null` takes the endpoint colors. */
  readonly fixedHex: string | null;
}

/** Long dashes of the negative relations, distinct from the `depends_on` dots and the what-if dashes. */
const NEGATIVE_EDGE_DASH = { period: 10, duty: 0.6 } as const;

const EDGE_RELATION_STYLES: Readonly<Record<EdgeRelationKind, EdgeRelationStyle>> = {
  causes: { kind: "causes", widthScale: 1, dash: null, restingChevron: true, terminal: "none", fixedHex: null },
  supports: { kind: "supports", widthScale: 0.7, dash: null, restingChevron: true, terminal: "none", fixedHex: null },
  depends_on: {
    kind: "depends_on",
    widthScale: 0.9,
    dash: { period: 4.2, duty: 0.42 },
    restingChevron: true,
    terminal: "none",
    fixedHex: null,
  },
  links: { kind: "links", widthScale: 1, dash: null, restingChevron: false, terminal: "none", fixedHex: null },
  falsifies: {
    kind: "falsifies",
    widthScale: 1,
    dash: NEGATIVE_EDGE_DASH,
    restingChevron: false,
    terminal: "cross",
    fixedHex: "#F43F5E",
  },
  // `supersedes` replaces a node without falsifying it, so it never takes the falsified rose
  supersedes: {
    kind: "supersedes",
    widthScale: 0.9,
    dash: NEGATIVE_EDGE_DASH,
    restingChevron: false,
    terminal: "bar",
    fixedHex: "#A1A1AA",
  },
};

const edgeRelationStyleMemo = new Map<string, EdgeRelationStyle>();

/** A wire's dash in world units (`period` 0: solid) and its scroll offset. */
export interface EdgeWireDash {
  period: number;
  duty: number;
  phase: number;
}

/**
 * The dash a wire draws with: a negative relation's long dashes win, then the what-if branch's dashes,
 * then the relation's own pattern (the `depends_on` dots); otherwise solid.
 */
export function resolveEdgeWireDash(input: {
  isNeg: boolean;
  whatIfDash: readonly number[] | null;
  relation: string | null | undefined;
  animTick: number;
  /** Negative dashes march in 3D; they stay still in 2D. */
  animateNegative: boolean;
}): EdgeWireDash {
  const relationDash = resolveEdgeRelationStyle(input.relation).dash;
  if (input.isNeg) {
    const dash = relationDash ?? NEGATIVE_EDGE_DASH;
    return { period: dash.period, duty: dash.duty, phase: input.animateNegative ? input.animTick * 22 : 0 };
  }
  if (input.whatIfDash) {
    const d0 = input.whatIfDash[0] ?? 6;
    const d1 = input.whatIfDash[1] ?? 4;
    const period = Math.max(1, d0 + d1);
    return { period, duty: d0 / period, phase: input.animTick * 18 };
  }
  if (relationDash) {
    return { period: relationDash.period, duty: relationDash.duty, phase: 0 };
  }
  return { period: 0, duty: 0, phase: 0 };
}

/** `ctx.setLineDash` segments for an `EdgeWireDash` (empty: solid). */
export function edgeWireDashSegments(dash: EdgeWireDash): number[] {
  return dash.period > 0 ? [dash.period * dash.duty, dash.period * (1 - dash.duty)] : [];
}

/** Where a direction chevron and a negative relation's mark sit along the wire. */
export const EDGE_CHEVRON_T = 0.82;
export const EDGE_RELATION_MARK_T = 0.93;

/** The cubic Bézier of a drawn edge. */
export interface EdgeCurve {
  sx: number;
  sy: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  tx: number;
  ty: number;
}

/**
 * Draws a relation mark on a Canvas2D wire: the direction chevron, the `falsifies` cross or the
 * `supersedes` bar at `t`; the GL sprite pass draws the same shapes (sprite kinds 1, 4, 5).
 */
export function drawEdgeRelationMarkCpu(
  ctx: CanvasRenderingContext2D,
  mark: "chevron" | "cross" | "bar",
  curve: EdgeCurve,
  t: number,
  size: number,
  lineWidth: number,
  colorHex: string,
  alpha: number,
): void {
  if (alpha <= 0.01) return;
  const { sx, sy, c1x, c1y, c2x, c2y, tx, ty } = curve;
  const p = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, t);
  const prev = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, Math.max(0, t - 0.04));
  const angle = Math.atan2(p.y - prev.y, p.x - prev.x);
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.setLineDash([]);
  ctx.beginPath();
  if (mark === "chevron") {
    ctx.moveTo(p.x - Math.cos(angle - 0.48) * size, p.y - Math.sin(angle - 0.48) * size);
    ctx.lineTo(p.x, p.y);
    ctx.lineTo(p.x - Math.cos(angle + 0.48) * size, p.y - Math.sin(angle + 0.48) * size);
  } else if (mark === "cross") {
    const d = size * 0.7071;
    ctx.moveTo(p.x + (ux - uy) * d, p.y + (uy + ux) * d);
    ctx.lineTo(p.x - (ux - uy) * d, p.y - (uy + ux) * d);
    ctx.moveTo(p.x + (ux + uy) * d, p.y + (uy - ux) * d);
    ctx.lineTo(p.x - (ux + uy) * d, p.y - (uy - ux) * d);
  } else {
    ctx.moveTo(p.x - uy * size, p.y + ux * size);
    ctx.lineTo(p.x + uy * size, p.y - ux * size);
  }
  ctx.stroke();
  ctx.restore();
}

const CANONICAL_EDGE_RELATION_SET = new Set<string>([
  "causes",
  "supports",
  "depends_on",
  "links",
  "falsifies",
  "supersedes",
]);

/**
 * Formats a localized canvas edge relation label from its SQL/AST keyword (`CAUSES`, `DEPENDS_ON`, ...).
 * Canonical relations resolve through `legend.edge.*` (Chinese nouns/verbs as-is, lowercase English),
 * while unknown custom relations fall back to human-spaced lowercase words.
 */
export function formatEdgeRelationDisplayLabel(
  relation: string | null | undefined,
  lang: LangCode,
  opts?: { isNeg?: boolean; isWhatIf?: boolean },
): string {
  const raw = typeof relation === "string" ? relation.trim() : "";
  const key = raw.toLowerCase();
  let base: string;
  if (CANONICAL_EDGE_RELATION_SET.has(key)) {
    const dict = lang === "en" ? I18N_EN : I18N_ZH;
    const translated = dict[`legend.edge.${key}`] ?? key.replace(/_/g, " ");
    base = lang === "en" ? translated.toLowerCase() : translated;
  } else {
    base = key ? key.replace(/_/g, " ") : lang === "en" ? "links" : "关联";
  }
  if (opts?.isNeg) return `! ${base}`;
  if (opts?.isWhatIf) return `⑂ ${base}`;
  return base;
}

/** The line style of a relation (`CAUSES`, `falsifies`, ...); an unknown relation draws like `causes`. */
export function resolveEdgeRelationStyle(relation: string | null | undefined): EdgeRelationStyle {
  const key = relation ?? "";
  let style = edgeRelationStyleMemo.get(key);
  if (!style) {
    const kind = key.trim().toLowerCase() as EdgeRelationKind;
    style = EDGE_RELATION_STYLES[kind] ?? EDGE_RELATION_STYLES.causes;
    edgeRelationStyleMemo.set(key, style);
  }
  return style;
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
  const isQuietLink =
    isAssociativeEdgeRelation(input.relation) && input.edgeIntensity !== "full";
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
  const isBundleHovered = !input.isDimmedOtherDoc && Boolean(input.isBundleHovered);
  const isCompactScene =
    Number.isFinite(input.sceneEdgeCount) && (input.sceneEdgeCount as number) <= 256;
  const bothInSpotlight = input.sourceInSpotlight && input.targetInSpotlight;
  const anyInSpotlight = input.sourceInSpotlight || input.targetInSpotlight;

  const sSpot = Math.max(0, Math.min(1, input.sourceSpotMix));
  const tSpot = Math.max(0, Math.min(1, input.targetSpotMix));
  const edgeIncidentSpotMix = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(sSpot, tSpot, isBundleHovered ? 0.92 : isDirectHovered ? 0.72 : 0.0);

  const edgeTemporalPresence =
    Math.min(input.sourceTemporalPresence, input.targetTemporalPresence) *
    input.edgeBranchAlpha *
    ((isCompactScene ? 0.56 : 0.36) + 0.64 * edgeIncidentSpotMix);
  const edgeSlicePulse =
    Math.max(input.sourceTemporalPulse, input.targetTemporalPulse) * edgeIncidentSpotMix;

  let baseTargetHighlight: number;
  if (input.isDimmedOtherDoc) {
    baseTargetHighlight = 0.0;
  } else if (isBundleHovered) {
    baseTargetHighlight = (is3d ? 0.80 : 0.78) + input.backboneWeight * 0.12;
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
  } else if (isQuietLink) {
    baseTargetHighlight = 0.0;
  } else {
    baseTargetHighlight =
      (is3d ? 0.14 : 0.12) + input.idleHighlightBoost * 0.42 + (input.isWhatIf ? 0.10 : 0);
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
  } else if (isBundleHovered) {
    baseTargetParticle = input.edgeIntensity === "minimal" ? 0.0 : is3d ? 0.78 : 0.76;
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
  } else {
    // In `focus_reactive` (default) and `minimal` modes, resting edges stay still and quiet;
    // optical flow pulses ignite only on hovered/selected/spotlit chains or live wave events.
    baseTargetParticle = 0.0;
  }

  const targetParticle = input.isDimmedOtherDoc
    ? 0.0
    : Math.max(baseTargetParticle, edgeSlicePulse * (is3d ? 0.88 : 0.85)) * edgeIncidentSpotMix;
  const smoothParticle =
    input.prevParticle === undefined
      ? targetParticle
      : input.prevParticle + (targetParticle - input.prevParticle) * 0.18;

  // Resting wires stay crisp architectural silver hairlines; when a focus/selection is active,
  // unrelated background wires recede cleanly so the active causal chain dominates.
  const relLower = (input.relation ?? "").trim().toLowerCase();
  const isDashedRest = relLower === "falsifies" || relLower === "supersedes" || input.isWhatIf;
  const isUnrelatedWhileFocused =
    !input.isDimmedOtherDoc &&
    (input.hasSelection || input.hasActiveSpotlight) &&
    !isDirectSelected &&
    !anyInSpotlight &&
    !isDirectHovered &&
    !isBundleHovered;
  const restEdgeAlpha = isQuietLink
    ? isUnrelatedWhileFocused
      ? 0.14
      : 0.24 + 0.12 * smoothHighlight
    : isUnrelatedWhileFocused
      ? 0.24
      : isDashedRest
        ? 0.52
        : isCompactScene
          ? 0.50
          : 0.42;
  const peakEdgeAlpha = input.isDimmedOtherDoc
    ? is3d || input.bothOtherDoc
      ? 0.14
      : 0.20
    : Math.min(1.0, restEdgeAlpha + smoothHighlight * (1.0 - restEdgeAlpha));
  const unhighlightedEdgeAlpha =
    (input.isDimmedOtherDoc
      ? 0.12
      : input.hasSelection || input.hasActiveSpotlight
        ? 0.16
        : isCompactScene
          ? 0.42
          : 0.34) * (isQuietLink && !input.isDimmedOtherDoc ? 0.62 : 1);

  const effectiveSourceEmph = input.isDimmedOtherDoc
    ? 0.0
    : isBundleHovered
      ? Math.max(0.9, input.sourceEmphMix)
      : input.sourceEmphMix * Math.max(sSpot, input.isSourceHovered ? 0.85 : 0.0);
  const effectiveTargetEmph = input.isDimmedOtherDoc
    ? 0.0
    : isBundleHovered
      ? Math.max(0.9, input.targetEmphMix)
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
        : isBundleHovered
          ? 165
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
    widthScale:
      resolveEdgeRelationStyle(input.relation).widthScale *
      (isQuietLink ? 0.5 + 0.5 * smoothHighlight : 1),
  };
}

/**
 * Allocation-free subset of evaluateCanvasEdgeHighlightProfile for a dense
 * project view. Both ends have full temporal presence, no emphasis or pulse,
 * and both are either outside focus or at rest with no spotlight. Direct,
 * hovered, negative and what-if wires always use the general evaluator.
 */
export function stepBackgroundProfile3D(
  profile: CanvasEdgeHighlightProfileResult,
  dim: boolean,
  incident: number,
  sourceWeight: number,
  targetWeight: number,
  salience: EdgeWeightSalienceProfile,
  quietLink: boolean,
  relationWidth: number,
  prevHighlight: number,
  prevParticle: number,
): void {
  const target = dim || quietLink ? 0 : (0.14 + salience.idleHighlightBoost * 0.42) * incident;
  const highlight = prevHighlight + (target - prevHighlight) * 0.20;
  const presence = 0.36 + 0.64 * incident;
  const rest = quietLink ? (dim ? 0.14 : 0.24 + 0.12 * highlight) : (dim ? 0.24 : 0.42);
  const peak = Math.min(1, rest + highlight * (1 - rest));
  const unlit = (dim ? 0.16 : 0.34) * (quietLink ? 0.62 : 1);
  profile.isBothSelected = profile.isDirectSelected = profile.isDirectHovered = false;
  profile.bothInSpotlight = profile.anyInSpotlight = !dim;
  profile.edgeIncidentSpotMix = incident;
  profile.edgeTemporalPresence = presence;
  profile.targetHighlight = target;
  profile.smoothHighlight = highlight;
  profile.targetParticle = 0;
  profile.smoothParticle = prevParticle + (0 - prevParticle) * 0.18;
  profile.peakEdgeAlpha = peak;
  profile.unhighlightedEdgeAlpha = unlit;
  profile.drawRank = (dim ? 20 : 120) + highlight * 10;
  profile.widthScale = relationWidth * (quietLink ? 0.5 + 0.5 * highlight : 1);
  writeStructuralFade(profile.fadeProfile, sourceWeight, targetWeight, peak, Math.min(peak, unlit), presence);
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
  /**
   * Where the start-to-end color change happens (see `edgeColorMixAt`): `0` spreads it over the whole
   * wire, `h > 0` finishes it within the first `h` of the length, `h < 0` starts it in the last `|h|`.
   */
  colorHold?: number;
}

/**
 * How far along the wire a status color (stale, falsified) reaches from its own endpoint before the
 * other endpoint's color takes over (`docs/standards/frontend-and-canvas.md` §3).
 */
export const EDGE_STATUS_COLOR_HOLD = 0.3;

export const isStatusTinted = (status: string | undefined): boolean =>
  status === "stale" || status === "falsified";

const smoothstep01 = (edge0: number, edge1: number, x: number): number => {
  const u = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return u * u * (3 - 2 * u);
};

/** The start-to-end color mix at `t` along an edge with `colorHold` (also the edge shader's rule). */
export function edgeColorMixAt(t: number, colorHold = 0): number {
  const clampedT = Math.max(0, Math.min(1, t));
  if (colorHold > 0) return smoothstep01(0, colorHold, clampedT);
  if (colorHold < 0) return smoothstep01(1 + colorHold, 1, clampedT);
  return clampedT;
}

/**
 * Alpha of the `packet` style's marching packets: none on a resting edge, so an idle wire never reads
 * as the dashes of a negative relation or a what-if branch; they fade in as the edge is highlighted.
 */
export function packetStreamAlpha(
  smoothParticle: number,
  smoothHighlight: number,
  temporalPresence: number,
): number {
  const gate = smoothstep01(0.56, 0.85, smoothHighlight);
  return Math.min(0.96, smoothParticle * 0.96) * temporalPresence * gate;
}

export interface ResolveEdgeEndpointColorsInput {
  /** Theme accent of an active mainline node (`frame.blend("accent.primary")`), the fallback endpoint color. */
  mainlineAccentHex: string;
  isDimmed?: boolean;
  isNeg?: boolean;
  isWhatIf?: boolean;
  branchId?: string;
  sourceAccentHex?: string;
  targetAccentHex?: string;
  /** Node statuses: a stale or falsified color stays near its own endpoint. */
  sourceStatus?: string;
  targetStatus?: string;
  /** The edge's relation: a negative one takes its fixed color (`resolveEdgeRelationStyle`). */
  relation?: string;
}

/**
 * Resolves unified endpoint & midpoint colors for causal edges in both 2D and 3D modes so
 * edges and their connected nodes always share a coherent visual identity across all 4 themes:
 * - Dimmed (outside active file scope): `#52525B`
 * - Negative: `! falsifies` the falsified rose `#F43F5E`, `! supersedes` a neutral grey
 * - Counterfactual (`what-if/*`): branch palette `accentHex` (matches what-if node `accentHex`)
 * - Positive mainline edges: smooth gradient from source node's live `smoothAccent` (`startHex`)
 *   to target node's live `smoothAccent` (`endHex`), defaulting to `mainlineAccentHex`. When exactly
 *   one endpoint is stale or falsified, its color holds only the nearest `EDGE_STATUS_COLOR_HOLD` of
 *   the wire and the middle takes the other endpoint's color.
 */
export function resolveEdgeEndpointColors(
  input: ResolveEdgeEndpointColorsInput,
): EdgeEndpointColorPair {
  if (input.isDimmed) {
    return { startHex: "#52525B", midHex: "#52525B", endHex: "#52525B" };
  }
  if (input.isNeg) {
    const negHex = resolveEdgeRelationStyle(input.relation ?? "FALSIFIES").fixedHex ?? "#F43F5E";
    return { startHex: negHex, midHex: negHex, endHex: negHex };
  }
  if (input.isWhatIf) {
    const wiHex = getWhatIfBranchVisualToken(input.branchId ?? "what-if/default").accentHex;
    return { startHex: wiHex, midHex: wiHex, endHex: wiHex };
  }
  const startHex = input.sourceAccentHex || input.mainlineAccentHex;
  const endHex = input.targetAccentHex || input.mainlineAccentHex;
  if (startHex === endHex) {
    return { startHex, midHex: startHex, endHex };
  }
  const sourceTinted = isStatusTinted(input.sourceStatus);
  const targetTinted = isStatusTinted(input.targetStatus);
  if (sourceTinted && !targetTinted) {
    return { startHex, midHex: endHex, endHex, colorHold: EDGE_STATUS_COLOR_HOLD };
  }
  if (targetTinted && !sourceTinted) {
    return { startHex, midHex: startHex, endHex, colorHold: -EDGE_STATUS_COLOR_HOLD };
  }
  return { startHex, midHex: lerpHexColor(startHex, endHex, 0.5), endHex };
}

/** Default architectural neutral platinum-silver tint for resting positive edges. */
export const RESTING_NEUTRAL_EDGE_HEX = "#D2D5DA";

/**
 * Calms resting positive mainline edges into neutral architectural hairlines so edges never
 * overpower nodes in dense graphs, then smoothly restores full semantic endpoint hues as an edge
 * becomes hovered, selected, spotlit, or energized by a causal ripple wave (`smoothHighlight`).
 * Negative relations, what-if branches, dimmed edges, and stale/falsified endpoint alerts retain
 * their structural clarity.
 */
export function applyRestingEdgeColorRestraint(
  colors: EdgeEndpointColorPair,
  opts: {
    smoothHighlight: number;
    neutralWireHex?: string;
    isDimmed?: boolean;
    isNeg?: boolean;
    isWhatIf?: boolean;
    sourceStatus?: string;
    targetStatus?: string;
  },
): EdgeEndpointColorPair {
  if (opts.isDimmed || opts.isNeg || opts.isWhatIf) {
    return colors;
  }
  const focusChroma = smoothstep01(0.24, 0.72, opts.smoothHighlight);
  if (focusChroma >= 0.999) {
    return colors;
  }
  const neutral = opts.neutralWireHex || RESTING_NEUTRAL_EDGE_HEX;
  const baseRetention = 0.16 + 0.84 * focusChroma;
  const alertRetention = 0.56 + 0.44 * focusChroma;
  const startRet = isStatusTinted(opts.sourceStatus) ? alertRetention : baseRetention;
  const endRet = isStatusTinted(opts.targetStatus) ? alertRetention : baseRetention;
  const startHex = lerpHexColor(neutral, colors.startHex, startRet);
  const endHex = lerpHexColor(neutral, colors.endHex, endRet);
  const midHex =
    colors.colorHold && colors.colorHold > 0
      ? endHex
      : colors.colorHold && colors.colorHold < 0
        ? startHex
        : lerpHexColor(startHex, endHex, 0.5);
  return {
    startHex,
    midHex,
    endHex,
    ...(colors.colorHold !== undefined ? { colorHold: colors.colorHold } : {}),
  };
}

/** Edge colors lifted towards white, for the `packet` edge style's moving dashes. */
export function packetEdgeColors(colors: EdgeEndpointColorPair): EdgeEndpointColorPair {
  return {
    startHex: lerpHexColor(colors.startHex, "#F8FAFC", 0.35),
    midHex: lerpHexColor(colors.midHex, "#F8FAFC", 0.35),
    endHex: lerpHexColor(colors.endHex, "#F8FAFC", 0.35),
    colorHold: colors.colorHold,
  };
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
  const colorHold = typeof colors === "string" ? 0 : (colors.colorHold ?? 0);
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
  if (colorHold === 0) {
    grad.addColorStop(0.0, hexToRgba(startHex, a0));
    grad.addColorStop(0.5, hexToRgba(midHex, aMid));
    grad.addColorStop(1.0, hexToRgba(endHex, a1));
    return grad;
  }
  // The color change sits in the held span; the alpha fade keeps its own 0 / 0.5 / 1 profile.
  const hold = Math.abs(colorHold);
  const stops =
    colorHold > 0 ? [0, hold * 0.5, hold, 0.5, 1] : [0, 0.5, 1 - hold, 1 - hold * 0.5, 1];
  for (const t of stops) {
    const color = lerpHexColor(startHex, endHex, edgeColorMixAt(t, colorHold));
    grad.addColorStop(t, hexToRgba(color, sampleEdgeFadeAlphaAtT(profile, t) * alphaScale));
  }
  return grad;
}
