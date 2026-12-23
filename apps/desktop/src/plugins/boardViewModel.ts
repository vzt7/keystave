import { filterAndOverlayCounterfactualScene, shouldShowNodeInBranchView } from "../diffAndWhatIf.ts";
import { nodeSelectionKey, resolveEdgeEndpointIndex } from "../workbench/canvas/nodeIdentity.ts";
import { indexTerritoryFiles, nodeTerritoryKey } from "../workbench/layout/territoryIdentity.ts";
import {
  DEFAULT_CLASS_LABELS,
  isNodeClass,
  isPrincipleTierNode,
  normalizeKindKey,
  resolveModeSchema,
} from "../modeCatalog.ts";
import type {
  ModeSchemaManifest,
  NodeClass,
  NodeMaturity,
  NodeSpatialLayout,
  WorkbenchSnapshot,
} from "../types.ts";
import type {
  CanvasViewApi,
  CanvasViewRiskSummary,
  CanvasViewState,
} from "./pluginContracts.ts";

export type BoardGroupBy = "flow" | "triage" | "document" | "maturity";
export type BoardQuickFilter = "all" | "stale" | "ungrounded" | "falsified" | "whatif_changed";
export type BoardSortBy = "order" | "time" | "impact" | "risk";
export type BoardDensity = "standard" | "compact";

export interface BoardViewPrefs {
  readonly groupBy: BoardGroupBy;
  readonly sortBy: BoardSortBy;
  readonly density: BoardDensity;
}

export const DEFAULT_BOARD_VIEW_PREFS: BoardViewPrefs = {
  groupBy: "flow",
  sortBy: "order",
  density: "standard",
};

export interface BoardViewIntent {
  readonly groupBy?: BoardGroupBy;
  readonly quickFilter?: BoardQuickFilter;
  readonly focusColumnId?: string;
  readonly searchQuery?: string;
}

export const BOARD_PREFS_STORAGE_KEY = "keystave_board_prefs_v1";

export const FLOW_CLASS_ORDER: readonly NodeClass[] = [
  "question",
  "evidence",
  "claim",
  "option",
  "decision",
  "outcome",
  "goal",
  "principle",
  "unclassified",
];

const CORE_BASE_KEYS = new Set([
  "fact",
  "note",
  "idea",
  "question",
  "option",
  "decision",
  "outcome",
  "goal",
  "principle",
]);

const MAX_CARD_ENTITIES = 3;
const DATE_TOKEN_RE = /^\d{4}(?:-\d{1,2}(?:-\d{1,2})?)?$/;
const INLINE_AT_RE = /@([^\s@#,;，。；：()（）[\]"']+)/g;
const SOURCE_CITATION_RE = /@source:\s*[^\n]+/gi;
const SINGLE_SOURCE_RE = /@source:\s*([^\n]+)/i;
const ENTITY_BOUNDARY_RE = /[\s@#,;，。；：、()（）[\]"'.!?！？]/;

export type BoardCausalRelationKind = "upstream" | "downstream" | "falsifies";

export interface BoardIndexedCard {
  readonly node: NodeSpatialLayout;
  /** A simulated status must never authorize a write to its mainline owner. */
  readonly projectedStatus: boolean;
  readonly cleanId: string;
  readonly branchId: string;
  readonly key: string;
  readonly docId: string;
  readonly docRelPath: string;
  readonly docTitle: string;
  readonly docKind: "case" | "principle";
  readonly nodeClass: NodeClass;
  readonly kindKey: string;
  readonly maturity: NodeMaturity;
  readonly displayText: string;
  readonly eventDate: string | null;
  readonly recordedDate: string | null;
  readonly entities: readonly string[];
  readonly allEntities: ReadonlySet<string>;
  readonly sourceCount: number;
  readonly firstSource: string | null;
  readonly inDegree: number;
  readonly outDegree: number;
  readonly hasPositiveGround: boolean;
  readonly isUngrounded: boolean;
  readonly searchBlob: string;
}

export interface BoardIndexedDoc {
  readonly id: string;
  readonly relPath: string;
  readonly title: string;
  readonly kind: "case" | "principle";
  readonly cards: readonly BoardIndexedCard[];
}

export interface BoardProjectIndex {
  readonly docs: readonly BoardIndexedDoc[];
  readonly allCards: readonly BoardIndexedCard[];
  readonly causalNeighborsById: ReadonlyMap<
    string,
    ReadonlyMap<string, BoardCausalRelationKind>
  >;
  readonly docTitleById: ReadonlyMap<string, string>;
  readonly sourceFileCount: number;
  readonly hasCases: boolean;
}

export interface BoardVisibleCard extends BoardIndexedCard {
  readonly effectiveStatus: string;
  readonly isNewAtScrubber: boolean;
}

export interface BoardVisibleColumn {
  readonly id: string;
  readonly relPath: string;
  readonly title: string;
  readonly kind: "case" | "principle" | "lane";
  readonly tierColorHint?: string;
  readonly dropMaturity?: NodeMaturity;
  readonly dropKind?: string;
  readonly createDefaultCaseId?: string;
  readonly createDefaultKind?: string;
  readonly createDefaultMaturity?: NodeMaturity;
  readonly cards: readonly BoardVisibleCard[];
  readonly staleCount: number;
  readonly falsifiedCount: number;
}

export interface BoardSliceCounts {
  readonly total: number;
  readonly stale: number;
  readonly ungrounded: number;
  readonly falsified: number;
  readonly whatIfChanged: number;
}

export interface BoardSliceProjection {
  readonly key: string;
  readonly counts: BoardSliceCounts;
  readonly columns: readonly BoardVisibleColumn[];
  readonly columnIndexById: ReadonlyMap<string, number>;
  readonly cardLocationById: ReadonlyMap<string, { colIdx: number; rowIdx: number }>;
  readonly cardLocationByKey: ReadonlyMap<string, { colIdx: number; rowIdx: number }>;
}

let pendingIntent: BoardViewIntent | null = null;

export function setPendingBoardViewIntent(intent: BoardViewIntent | null): void {
  pendingIntent = intent ? { ...intent } : null;
}

export function consumePendingBoardViewIntent(): BoardViewIntent | null {
  const next = pendingIntent;
  pendingIntent = null;
  return next;
}

function isGroupBy(raw: unknown): raw is BoardGroupBy {
  return raw === "flow" || raw === "triage" || raw === "document" || raw === "maturity";
}

function isSortBy(raw: unknown): raw is BoardSortBy {
  return raw === "order" || raw === "time" || raw === "impact" || raw === "risk";
}

function isDensity(raw: unknown): raw is BoardDensity {
  return raw === "standard" || raw === "compact";
}

export function loadBoardViewPrefs(projectId?: string | null): BoardViewPrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_BOARD_VIEW_PREFS;
    }
    const raw = window.localStorage.getItem(BOARD_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_BOARD_VIEW_PREFS;
    const parsed = JSON.parse(raw) as Record<string, Partial<BoardViewPrefs>> | null;
    if (!parsed || typeof parsed !== "object") return DEFAULT_BOARD_VIEW_PREFS;
    const key = (projectId ?? "").trim() || "__default__";
    const entry = parsed[key];
    if (!entry || typeof entry !== "object") return DEFAULT_BOARD_VIEW_PREFS;
    return {
      groupBy: isGroupBy(entry.groupBy) ? entry.groupBy : DEFAULT_BOARD_VIEW_PREFS.groupBy,
      sortBy: isSortBy(entry.sortBy) ? entry.sortBy : DEFAULT_BOARD_VIEW_PREFS.sortBy,
      density: isDensity(entry.density) ? entry.density : DEFAULT_BOARD_VIEW_PREFS.density,
    };
  } catch {
    return DEFAULT_BOARD_VIEW_PREFS;
  }
}

export function saveBoardViewPrefs(projectId: string | null | undefined, prefs: BoardViewPrefs): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(BOARD_PREFS_STORAGE_KEY);
    const parsed =
      raw && raw.trim().startsWith("{")
        ? (JSON.parse(raw) as Record<string, BoardViewPrefs>)
        : {};
    const key = (projectId ?? "").trim() || "__default__";
    parsed[key] = {
      groupBy: prefs.groupBy,
      sortBy: prefs.sortBy,
      density: prefs.density,
    };
    window.localStorage.setItem(BOARD_PREFS_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage write errors
  }
}

export function resolvePrimaryKindForClass(
  cls: NodeClass,
  modeOrSchema?: ModeSchemaManifest | string | null,
): string {
  if (cls === "unclassified") return "note";
  const schema = resolveModeSchema(modeOrSchema);
  const entries = Object.entries(schema.kinds ?? {});
  const domainMatch = entries.find(
    ([k, spec]) => spec.class === cls && !CORE_BASE_KEYS.has(normalizeKindKey(k)),
  );
  if (domainMatch) return domainMatch[0];
  const anyMatch = entries.find(([, spec]) => spec.class === cls);
  if (anyMatch) return anyMatch[0];
  if (cls === "evidence") return "fact";
  if (cls === "claim") return "note";
  return cls;
}

export function resolveClassDisplayTitle(
  cls: NodeClass,
  lang: "zh" | "en",
  modeOrSchema?: ModeSchemaManifest | string | null,
): string {
  if (cls === "unclassified") return DEFAULT_CLASS_LABELS.unclassified[lang];
  const schema = resolveModeSchema(modeOrSchema);
  const entries = Object.entries(schema.kinds ?? {});
  const domainMatch = entries.find(
    ([k, spec]) => spec.class === cls && !CORE_BASE_KEYS.has(normalizeKindKey(k)),
  );
  if (domainMatch) {
    return domainMatch[1].label?.[lang] ?? domainMatch[0];
  }
  const anyMatch = entries.find(([, spec]) => spec.class === cls);
  if (anyMatch && anyMatch[1].label?.[lang]) {
    return anyMatch[1].label[lang];
  }
  return DEFAULT_CLASS_LABELS[cls][lang];
}

function normalizeBoardNodeClass(rawClass: string | undefined): NodeClass {
  return isNodeClass(rawClass) ? rawClass : "evidence";
}

function normalizeMaturity(raw: string | undefined): NodeMaturity {
  if (raw === "draft" || raw === "settled") return raw;
  return "working";
}

function hasExplicitAtMention(content: string, known: string): boolean {
  const needle = `@${known}`;
  let fromIndex = 0;
  while (fromIndex < content.length) {
    const idx = content.indexOf(needle, fromIndex);
    if (idx < 0) return false;
    const prevCh = idx > 0 ? content[idx - 1] : undefined;
    const nextCh = content[idx + needle.length];
    if (
      (prevCh === undefined || ENTITY_BOUNDARY_RE.test(prevCh)) &&
      (nextCh === undefined || ENTITY_BOUNDARY_RE.test(nextCh))
    ) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

function extractBoardCardEntities(
  content: string,
  knownEntityNames: readonly string[],
): { entities: string[]; allEntities: Set<string> } {
  const ordered: string[] = [];
  const all = new Set<string>();
  const add = (rawName: string) => {
    const clean = rawName.replace(/^@/, "").trim();
    if (!clean) return;
    if (!all.has(clean)) {
      all.add(clean);
      if (ordered.length < MAX_CARD_ENTITIES) {
        ordered.push(clean);
      }
    }
  };

  if (content.includes("@")) {
    for (const match of content.matchAll(INLINE_AT_RE)) {
      const atIdx = match.index ?? 0;
      if (atIdx > 0 && !ENTITY_BOUNDARY_RE.test(content[atIdx - 1]!)) continue;
      const token = match[1]?.replace(/[.!?！？、]+$/, "");
      if (!token) continue;
      if (DATE_TOKEN_RE.test(token)) continue;
      const lower = token.toLowerCase();
      if (
        lower === "source" ||
        lower.startsWith("source:") ||
        lower === "risk" ||
        lower.startsWith("risk(") ||
        lower === "recorded" ||
        lower === "falsified"
      ) {
        continue;
      }
      add(token);
    }

    for (const known of knownEntityNames) {
      if (!known || all.has(known)) continue;
      if (hasExplicitAtMention(content, known)) {
        add(known);
      }
    }
  }

  return { entities: ordered, allEntities: all };
}

function formatBoardCardBodyText(rawContent: string): string {
  const withoutSources = rawContent.replace(SOURCE_CITATION_RE, "").trim();
  const source = withoutSources || rawContent.trim();
  if (!source) return "";
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  return lines.slice(0, 2).join("\n");
}

function normalizeIsoDate(rawTime: string | null | undefined): string | null {
  const clean = String(rawTime ?? "").replace(/^@/, "").trim();
  if (!clean || clean === "1970-01-01" || clean.startsWith("1970-01-01T")) {
    return null;
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(clean);
  return match ? match[1] : clean;
}

function resolveFirstSource(node: NodeSpatialLayout): { count: number; first: string | null } {
  if (Array.isArray(node.sources) && node.sources.length > 0) {
    return { count: node.sources.length, first: node.sources[0] ?? null };
  }
  if (!node.content || !node.content.includes("@source")) {
    return { count: 0, first: null };
  }
  const matches = node.content.match(/@source:/gi);
  const inlineMatch = SINGLE_SOURCE_RE.exec(node.content);
  return {
    count: matches ? matches.length : 0,
    first: inlineMatch?.[1]?.trim() ?? null,
  };
}

/** Builds the structural document/card index in Markdown document order (`cases` then `principles`). */
export function buildBoardProjectIndex(
  snapshot: WorkbenchSnapshot | null | undefined,
  view?: Pick<CanvasViewState, "branchId" | "showAllWhatIfBranches">,
): BoardProjectIndex {
  const vaultFiles = snapshot?.vault_files ?? [];
  const nodes = snapshot?.scene?.nodes ?? [];
  const edges = snapshot?.scene?.edges ?? [];
  const branch = view?.branchId ?? snapshot?.active_branch_id ?? "main";
  const compare = view?.showAllWhatIfBranches ?? true;
  // Only the selected branch can override the status of an inherited mainline card.
  const projected = nodes.some(n => n.branch_id && n.branch_id !== "main")
    ? filterAndOverlayCounterfactualScene(nodes, edges, branch, compare)
    : null;
  const sceneNodes = projected?.renderableNodes ?? nodes;
  const sceneEdges = projected?.renderableEdges ?? edges;
  const entityNames = snapshot?.entity_names ?? [];

  const sourceFileCount = vaultFiles.filter((vf) => vf.kind === "source").length;
  const orderedDocFiles = indexTerritoryFiles(vaultFiles);
  const hasCases = vaultFiles.some((vf) => vf.kind === "case");

  const docMetaMap = new Map<
    string,
    {
      id: string;
      relPath: string;
      title: string;
      kind: "case" | "principle";
      rawCards: BoardIndexedCard[];
    }
  >();
  const docTitleById = new Map<string, string>();
  const orderedDocIds: string[] = [];

  for (const [docKey, vf] of orderedDocFiles) {
    const title = vf.title?.trim() || vf.id;
    docMetaMap.set(docKey, {
      id: docKey,
      relPath: vf.rel_path,
      title,
      kind: vf.kind === "principle" ? "principle" : "case",
      rawCards: [],
    });
    docTitleById.set(docKey, title);
    orderedDocIds.push(docKey);
  }

  // Single O(E) pass for causal neighbor lookup, degree metrics, and positive ground presence.
  const causalNeighborsById = new Map<string, Map<string, BoardCausalRelationKind>>();
  const inDegreeMap = new Map<string, number>();
  const outDegreeMap = new Map<string, number>();
  const groundedIds = new Set<string>();

  const recordRel = (fromId: string, toId: string, rel: BoardCausalRelationKind) => {
    if (!fromId || !toId || fromId === toId) return;
    let map = causalNeighborsById.get(fromId);
    if (!map) {
      map = new Map<string, BoardCausalRelationKind>();
      causalNeighborsById.set(fromId, map);
    }
    const existing = map.get(toId);
    if (!existing || rel === "falsifies") {
      map.set(toId, rel);
    }
  };

  const positions = new Map<string, number>();
  if (projected) {
    sceneNodes.forEach((n, i) => positions.set(nodeSelectionKey(n.node_id, n.branch_id), i));
  }
  const endpoint = (id: string, branchId: string) => {
    const clean = nodeSelectionKey(id);
    if (!branchId || branchId === "main") return clean;
    const index = resolveEdgeEndpointIndex(positions, clean, branchId);
    return index < 0 ? "" : nodeSelectionKey(clean, sceneNodes[index].branch_id);
  };

  for (let i = 0; i < sceneEdges.length; i++) {
    const e = sceneEdges[i];
    if (!shouldShowNodeInBranchView(e.branch_id, branch, compare)) continue;
    const u = endpoint(e.source_id, e.branch_id);
    const v = endpoint(e.target_id, e.branch_id);
    if (!u || !v) continue;

    const pol = (e.polarity || "").toLowerCase();
    const rel = (e.relation || "").toLowerCase();
    const isNegative = pol === "negative" || rel === "falsifies" || rel === "supersedes";

    if (isNegative) {
      recordRel(u, v, "falsifies");
      recordRel(v, u, "falsifies");
      continue;
    }

    const upstream = rel === "depends_on" ? v : u;
    const downstream = rel === "depends_on" ? u : v;
    recordRel(upstream, downstream, "downstream");
    recordRel(downstream, upstream, "upstream");

    outDegreeMap.set(upstream, (outDegreeMap.get(upstream) ?? 0) + 1);
    inDegreeMap.set(downstream, (inDegreeMap.get(downstream) ?? 0) + 1);
    if (rel === "causes" || rel === "supports" || rel === "depends_on") {
      groundedIds.add(downstream);
    }
  }

  for (let i = 0; i < sceneNodes.length; i++) {
    const node = sceneNodes[i];
    const targetDocId = nodeTerritoryKey(node, orderedDocFiles) || "default";
    if (!docMetaMap.has(targetDocId)) {
      const kind = isPrincipleTierNode(node) ? "principle" : "case";
      const id = node.case_id || "default";
      docMetaMap.set(targetDocId, {
        id: targetDocId,
        relPath: `${kind === "principle" ? "principles" : "cases"}/${id}.md`,
        title: id,
        kind,
        rawCards: [],
      });
      docTitleById.set(targetDocId, id);
      orderedDocIds.push(targetDocId);
    }

    const bucket = docMetaMap.get(targetDocId)!;
    const cleanId = node.node_id.replace(/^#/, "");
    const branchId = node.branch_id && node.branch_id.trim() ? node.branch_id : "main";
    const key = nodeSelectionKey(cleanId, branchId);
    const kindKey = String(node.kind || "evidence").trim();
    const nodeClass = normalizeBoardNodeClass(node.class);
    const { entities, allEntities } = extractBoardCardEntities(node.content ?? "", entityNames);
    const { count: sourceCount, first: firstSource } = resolveFirstSource(node);
    const hasPositiveGround = groundedIds.has(key) || sourceCount > 0;
    const isUngrounded =
      (nodeClass === "decision" || nodeClass === "claim" || nodeClass === "principle") &&
      !hasPositiveGround;
    const displayText = formatBoardCardBodyText(node.content ?? "");
    const eventDate = normalizeIsoDate(node.event_time);
    const recordedDate = normalizeIsoDate(node.recorded_at);
    const searchParts = [
      cleanId,
      kindKey,
      nodeClass,
      bucket.title,
      bucket.relPath,
      displayText,
      ...Array.from(allEntities),
    ];

    bucket.rawCards.push({
      node,
      projectedStatus: branchId === "main" && !!projected?.counterfactualMainStatusOverrides.has(cleanId),
      cleanId,
      branchId,
      key,
      docId: bucket.id,
      docRelPath: bucket.relPath,
      docTitle: bucket.title,
      docKind: bucket.kind,
      nodeClass,
      kindKey,
      maturity: normalizeMaturity(node.maturity),
      displayText,
      eventDate,
      recordedDate,
      entities,
      allEntities,
      sourceCount,
      firstSource,
      inDegree: inDegreeMap.get(key) ?? 0,
      outDegree: outDegreeMap.get(key) ?? 0,
      hasPositiveGround,
      isUngrounded,
      searchBlob: searchParts.join("\n").toLowerCase(),
    });
  }

  const docs: BoardIndexedDoc[] = [];
  const allCards: BoardIndexedCard[] = [];
  for (const docId of orderedDocIds) {
    const doc = docMetaMap.get(docId)!;
    if (doc.rawCards.length === 0) continue;
    doc.rawCards.sort((a, b) => {
      const lineDiff = (a.node.line_number ?? 0) - (b.node.line_number ?? 0);
      if (lineDiff !== 0) return lineDiff;
      if (a.branchId !== b.branchId) {
        if (a.branchId === "main") return -1;
        if (b.branchId === "main") return 1;
      }
      return a.cleanId.localeCompare(b.cleanId);
    });
    docs.push({
      id: doc.id,
      relPath: doc.relPath,
      title: doc.title,
      kind: doc.kind,
      cards: doc.rawCards,
    });
    for (const card of doc.rawCards) {
      allCards.push(card);
    }
  }

  return {
    docs,
    allCards,
    causalNeighborsById,
    docTitleById,
    sourceFileCount,
    hasCases,
  };
}

export interface ProjectBoardColumnsParams {
  readonly index: BoardProjectIndex;
  readonly api: CanvasViewApi;
  readonly structuralVersion: number;
  readonly state: CanvasViewState;
  readonly groupBy: BoardGroupBy;
  readonly quickFilter: BoardQuickFilter;
  readonly searchQuery: string;
  readonly sortBy: BoardSortBy;
  readonly modeSchema?: ModeSchemaManifest | string | null;
}

function estimateFallbackRiskScore(card: BoardVisibleCard): number {
  if (card.effectiveStatus === "falsified") return 90;
  if (card.effectiveStatus === "stale") return 80;
  let score = 15;
  if (card.isUngrounded) score += 28;
  if (card.outDegree >= 2) score += Math.min(28, card.outDegree * 8);
  if (card.maturity === "draft") score += 10;
  return score;
}

function sortBoardCards(
  cards: BoardVisibleCard[],
  sortBy: BoardSortBy,
  riskCache: Map<string, number>,
  getRisk: ((nodeId: string) => CanvasViewRiskSummary | null) | undefined,
): void {
  if (sortBy === "order") return;
  const resolveRisk = (c: BoardVisibleCard): number => {
    let val = riskCache.get(c.cleanId);
    if (val !== undefined) return val;
    const assessed = getRisk?.(c.cleanId);
    val = assessed ? assessed.riskScore : estimateFallbackRiskScore(c);
    riskCache.set(c.cleanId, val);
    return val;
  };
  cards.sort((a, b) => {
    if (sortBy === "time") {
      const ad = a.eventDate ?? "";
      const bd = b.eventDate ?? "";
      if (ad !== bd) {
        if (!ad) return 1;
        if (!bd) return -1;
        return bd.localeCompare(ad);
      }
      return (a.node.line_number ?? 0) - (b.node.line_number ?? 0);
    }
    if (sortBy === "impact") {
      const outDiff = b.outDegree - a.outDegree;
      if (outDiff !== 0) return outDiff;
      const totDiff = b.inDegree + b.outDegree - (a.inDegree + a.outDegree);
      if (totDiff !== 0) return totDiff;
      return (a.node.line_number ?? 0) - (b.node.line_number ?? 0);
    }
    const rDiff = resolveRisk(b) - resolveRisk(a);
    if (rDiff !== 0) return rDiff;
    return (a.node.line_number ?? 0) - (b.node.line_number ?? 0);
  });
}

function matchesSearchTokens(blob: string, tokens: readonly string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (!blob.includes(tokens[i]!)) return false;
  }
  return true;
}

/** Both the cache lookup and the projection must include the same scope and filter inputs. */
export function boardSliceKey(params: ProjectBoardColumnsParams): string {
  const { structuralVersion, state, groupBy, quickFilter, searchQuery, sortBy, modeSchema } = params;
  const modeId = typeof modeSchema === "string" ? modeSchema : (modeSchema?.id ?? "");
  return JSON.stringify([
    structuralVersion, state.scope,
    state.scope === "file" ? state.activeCanvasDocRelPath ?? state.activeFilePath : "",
    state.branchId, state.showAllWhatIfBranches, state.scrubberTimestamp,
    groupBy, quickFilter, searchQuery.trim().toLowerCase(), sortBy, state.lang, modeId,
  ]);
}

export function projectBoardColumns(params: ProjectBoardColumnsParams): BoardSliceProjection {
  const { index, api, state, groupBy, quickFilter, searchQuery, sortBy, modeSchema } = params;
  const trimmedSearch = searchQuery.trim().toLowerCase();
  const sliceKey = boardSliceKey(params);

  const scrubberDay = normalizeIsoDate(state.scrubberTimestamp);
  const searchTokens = trimmedSearch ? trimmedSearch.split(/\s+/).filter(Boolean) : [];
  const pivotIds = new Set(
    api
      .getWhatIfBranches()
      .map((b) => (b.pivot_node_id ?? "").replace(/^#/, ""))
      .filter(Boolean),
  );

  let totalCount = 0;
  let staleCount = 0;
  let ungroundedCount = 0;
  let falsifiedCount = 0;
  let whatIfChangedCount = 0;

  const visibleCards: BoardVisibleCard[] = [];
  const riskCache = new Map<string, number>();
  const getRisk = api.getRiskAssessment;

  const isCardAtRisk = (card: BoardIndexedCard, effectiveStatus: string): boolean => {
    if (effectiveStatus !== "active") return false;
    if (card.isUngrounded) return true;
    if (getRisk) {
      const summary = getRisk(card.cleanId);
      if (summary) {
        riskCache.set(card.cleanId, summary.riskScore);
        return summary.level === "critical" || summary.level === "warning";
      }
    }
    return false;
  };

  for (let i = 0; i < index.allCards.length; i++) {
    const card = index.allCards[i];
    if (!api.isNodeVisibleInActiveBranch(card.node) || !api.isNodeKnownAtCurrentTime(card.node)) {
      continue;
    }
    if (
      state.scope === "file" &&
      !api.evaluateDocScope(card.node.case_id, card.docRelPath, card.node.tier).isSelectable
    ) {
      continue;
    }
    const effectiveStatus = api.getNodeStatusAtCurrentTime(card.node);
    const isWhatIfChanged = card.branchId !== "main" || pivotIds.has(card.cleanId);

    totalCount++;
    if (effectiveStatus === "stale") staleCount++;
    else if (effectiveStatus === "falsified") falsifiedCount++;
    if (card.isUngrounded && effectiveStatus === "active") ungroundedCount++;
    if (isWhatIfChanged) whatIfChangedCount++;

    if (quickFilter === "stale" && effectiveStatus !== "stale") continue;
    if (quickFilter === "falsified" && effectiveStatus !== "falsified") continue;
    if (quickFilter === "ungrounded" && !(card.isUngrounded && effectiveStatus === "active")) continue;
    if (quickFilter === "whatif_changed" && !isWhatIfChanged) continue;

    if (searchTokens.length > 0 && !matchesSearchTokens(card.searchBlob, searchTokens)) {
      continue;
    }

    const isNewAtScrubber = Boolean(
      scrubberDay && (card.eventDate === scrubberDay || card.recordedDate === scrubberDay),
    );
    visibleCards.push({
      ...card,
      effectiveStatus,
      isNewAtScrubber,
    });
  }

  const columns: BoardVisibleColumn[] = [];
  const pushColumn = (colDraft: Omit<BoardVisibleColumn, "staleCount" | "falsifiedCount">) => {
    const colCards = [...colDraft.cards];
    sortBoardCards(colCards, sortBy, riskCache, getRisk);
    let colStale = 0;
    let colFalsified = 0;
    for (let i = 0; i < colCards.length; i++) {
      const st = colCards[i].effectiveStatus;
      if (st === "stale") colStale++;
      else if (st === "falsified") colFalsified++;
    }
    columns.push({
      ...colDraft,
      cards: colCards,
      staleCount: colStale,
      falsifiedCount: colFalsified,
    });
  };

  if (groupBy === "document") {
    const byDoc = new Map<string, BoardVisibleCard[]>();
    for (let i = 0; i < visibleCards.length; i++) {
      const c = visibleCards[i];
      let list = byDoc.get(c.docId);
      if (!list) {
        list = [];
        byDoc.set(c.docId, list);
      }
      list.push(c);
    }
    for (let d = 0; d < index.docs.length; d++) {
      const doc = index.docs[d];
      const list = byDoc.get(doc.id);
      if (!list || list.length === 0) continue;
      pushColumn({
        id: doc.id,
        relPath: doc.relPath,
        title: doc.title,
        kind: doc.kind,
        createDefaultCaseId: doc.kind === "case" ? doc.id : undefined,
        cards: list,
      });
    }
  } else if (groupBy === "flow") {
    const byClass = new Map<NodeClass, BoardVisibleCard[]>();
    for (let i = 0; i < visibleCards.length; i++) {
      const c = visibleCards[i];
      let list = byClass.get(c.nodeClass);
      if (!list) {
        list = [];
        byClass.set(c.nodeClass, list);
      }
      list.push(c);
    }
    for (const cls of FLOW_CLASS_ORDER) {
      const list = byClass.get(cls);
      if (!list || list.length === 0) continue;
      const primaryKind = resolvePrimaryKindForClass(cls, modeSchema);
      const isPrincipleLane = cls === "principle";
      pushColumn({
        id: cls,
        relPath: "",
        title: resolveClassDisplayTitle(cls, state.lang, modeSchema),
        kind: isPrincipleLane ? "principle" : "lane",
        dropKind: isPrincipleLane ? undefined : primaryKind,
        createDefaultKind: isPrincipleLane ? undefined : primaryKind,
        cards: list,
      });
    }
  } else if (groupBy === "triage") {
    const staleCards: BoardVisibleCard[] = [];
    const riskCards: BoardVisibleCard[] = [];
    const draftCards: BoardVisibleCard[] = [];
    const healthyCards: BoardVisibleCard[] = [];
    const falsifiedCards: BoardVisibleCard[] = [];

    for (let i = 0; i < visibleCards.length; i++) {
      const c = visibleCards[i];
      if (c.effectiveStatus === "stale") {
        staleCards.push(c);
      } else if (c.effectiveStatus === "falsified") {
        falsifiedCards.push(c);
      } else if (isCardAtRisk(c, c.effectiveStatus)) {
        riskCards.push(c);
      } else if (c.maturity === "draft") {
        draftCards.push(c);
      } else {
        healthyCards.push(c);
      }
    }

    const lanes: Array<{
      id: string;
      title: string;
      color: string;
      cards: BoardVisibleCard[];
      defaultMaturity?: NodeMaturity;
    }> = [
      {
        id: "triage:stale",
        title: state.lang === "zh" ? "待复核" : "Needs Review",
        color: "#F59E0B",
        cards: staleCards,
      },
      {
        id: "triage:risk",
        title: state.lang === "zh" ? "缺依据 / 高风险" : "Ungrounded & Risk",
        color: "#F43F5E",
        cards: riskCards,
      },
      {
        id: "triage:draft",
        title: state.lang === "zh" ? "草案待推进" : "Drafts",
        color: "#818CF8",
        cards: draftCards,
        defaultMaturity: "draft",
      },
      {
        id: "triage:healthy",
        title: state.lang === "zh" ? "健康有效" : "Healthy",
        color: "#10B981",
        cards: healthyCards,
      },
      {
        id: "triage:falsified",
        title: state.lang === "zh" ? "已证伪" : "Falsified",
        color: "#F43F5E",
        cards: falsifiedCards,
      },
    ];
    for (const lane of lanes) {
      if (lane.cards.length === 0) continue;
      pushColumn({
        id: lane.id,
        relPath: "",
        title: lane.title,
        kind: "lane",
        tierColorHint: lane.color,
        createDefaultMaturity: lane.defaultMaturity,
        cards: lane.cards,
      });
    }
  } else {
    // `maturity` progression columns: always show `draft -> working -> settled` when non-empty slice
    const draftCards: BoardVisibleCard[] = [];
    const workingCards: BoardVisibleCard[] = [];
    const settledCards: BoardVisibleCard[] = [];
    const falsifiedCards: BoardVisibleCard[] = [];
    for (let i = 0; i < visibleCards.length; i++) {
      const c = visibleCards[i];
      if (c.effectiveStatus === "falsified") {
        falsifiedCards.push(c);
      } else if (c.maturity === "draft") {
        draftCards.push(c);
      } else if (c.maturity === "settled") {
        settledCards.push(c);
      } else {
        workingCards.push(c);
      }
    }
    if (visibleCards.length > 0) {
      const stageSpecs: Array<{
        id: string;
        title: string;
        color: string;
        maturity?: NodeMaturity;
        cards: BoardVisibleCard[];
        alwaysShow: boolean;
      }> = [
        {
          id: "maturity:draft",
          title: state.lang === "zh" ? "草案 Draft" : "Draft",
          color: "#818CF8",
          maturity: "draft",
          cards: draftCards,
          alwaysShow: true,
        },
        {
          id: "maturity:working",
          title: state.lang === "zh" ? "推演中 Working" : "Working",
          color: "#38BDF8",
          maturity: "working",
          cards: workingCards,
          alwaysShow: true,
        },
        {
          id: "maturity:settled",
          title: state.lang === "zh" ? "已定稿 Settled" : "Settled",
          color: "#10B981",
          maturity: "settled",
          cards: settledCards,
          alwaysShow: true,
        },
        {
          id: "maturity:falsified",
          title: state.lang === "zh" ? "已证伪 Falsified" : "Falsified",
          color: "#F43F5E",
          cards: falsifiedCards,
          alwaysShow: false,
        },
      ];
      for (const stage of stageSpecs) {
        if (!stage.alwaysShow && stage.cards.length === 0) continue;
        pushColumn({
          id: stage.id,
          relPath: "",
          title: stage.title,
          kind: "lane",
          tierColorHint: stage.color,
          dropMaturity: stage.maturity,
          createDefaultMaturity: stage.maturity,
          cards: stage.cards,
        });
      }
    }
  }

  const columnIndexById = new Map<string, number>();
  const cardLocationById = new Map<string, { colIdx: number; rowIdx: number }>();
  const cardLocationByKey = new Map<string, { colIdx: number; rowIdx: number }>();
  const locPriorityById = new Map<string, number>();

  for (let colIdx = 0; colIdx < columns.length; colIdx++) {
    const col = columns[colIdx];
    columnIndexById.set(col.id, colIdx);
    for (let rowIdx = 0; rowIdx < col.cards.length; rowIdx++) {
      const card = col.cards[rowIdx];
      cardLocationByKey.set(card.key, { colIdx, rowIdx });
      const priority = card.branchId === state.branchId ? 2 : card.branchId === "main" ? 1 : 0;
      const prevPriority = locPriorityById.get(card.cleanId) ?? -1;
      if (priority > prevPriority) {
        locPriorityById.set(card.cleanId, priority);
        cardLocationById.set(card.cleanId, { colIdx, rowIdx });
      }
    }
  }

  return {
    key: sliceKey,
    counts: {
      total: totalCount,
      stale: staleCount,
      ungrounded: ungroundedCount,
      falsified: falsifiedCount,
      whatIfChanged: whatIfChangedCount,
    },
    columns,
    columnIndexById,
    cardLocationById,
    cardLocationByKey,
  };
}
