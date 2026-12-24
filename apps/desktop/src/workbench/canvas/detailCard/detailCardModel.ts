// Node detail card data model (pure): tier rules, causal neighbours, entities, what-if action
// and the human-readable labels the peek / inspect card shows.
import { resolveNodeTypeLabel } from "../../../codemirrorKeystavePlugin.ts";
import type { IconName } from "../../../icons.ts";
import type { WhatIfBranchDetail } from "../../../types.ts";
import { findSceneNode, showToast } from "../../core/dom.ts";
import { hooks } from "../../core/hooks.ts";
import { t, tf } from "../../core/i18n.ts";
import { callIpcResult } from "../../core/ipc.ts";
import { openActionConfirmModal } from "../../core/modals.ts";
import { branchScope, matchesScope, projectScope } from "../../core/projectScope.ts";
import { wb } from "../../core/state.ts";
import type { NodeSpatialLayout } from "../../core/types.ts";
import { type LinkedSourceChipSpec, resolveNodeLinkedSources } from "../../editor/citationModel.ts";
import { dayOf, isNodeKnownAsOf } from "../asOfTime.ts";
import type { WorldWhatIfChipHitBox } from "../canvasTypes.ts";
import type { DetailCardStatusTone } from "./detailCardTokens.ts";

/** `peek` = compact hover glance; `inspect` = full card with causal links, sources and actions. */
export type NodeDetailCardTier = "none" | "peek" | "inspect";

/**
 * - Hovering a node shows the `peek` card.
 * - Hovering a selected node, or `Shift + Click` pinning it, upgrades to `inspect`.
 * - Entity filtering and sidebar hover preview spotlight matching nodes in rest state without force-expanding cards.
 * - A normal click does not keep the card open once the pointer leaves the node.
 */
export function resolveNodeDetailCardTier(params: {
  isSelectable: boolean;
  isHovered: boolean;
  isSelected: boolean;
  isShiftPinned: boolean;
  isHighlightedEntity?: boolean;
  isEntityFocusSelected?: boolean;
}): NodeDetailCardTier {
  if (!params.isSelectable) return "none";
  if (params.isSelected && (params.isShiftPinned || params.isHovered)) return "inspect";
  if (params.isHovered) return "peek";
  return "none";
}

// ── Causal neighbours ──

interface SceneEdgeLike {
  source_id: string;
  target_id: string;
  branch_id: string;
  polarity: string;
  relation: string;
}

type SceneNodeLike = Pick<
  NodeSpatialLayout,
  "node_id" | "branch_id" | "case_id" | "line_number" | "content" | "is_branch_step"
> & Partial<Pick<NodeSpatialLayout, "event_time" | "recorded_at">>;

export interface NodeCardRelation {
  direction: "in" | "out";
  /** Lower-cased relation keyword (`causes`, `falsifies`, …). */
  relation: string;
  isNegative: boolean;
  peerId: string;
  peerBranchId: string;
  peerCaseId: string | null;
  peerLineNumber: number | null;
  /** True when the peer ID does not match any node in the scene (dangling link). */
  peerMissing?: boolean;
  /** Peer content, or localized missing-node label when the peer is not in the scene. */
  peerSnippet: string;
}

export interface NodeCardRelations {
  upstream: NodeCardRelation[];
  downstream: NodeCardRelation[];
  upstreamTotal: number;
  downstreamTotal: number;
  hiddenUpstream?: NodeCardRelation[];
  hiddenDownstream?: NodeCardRelation[];
  falsifiedBy: NodeCardRelation | null;
}

interface RelationIndex {
  nodes: ReadonlyArray<SceneNodeLike>;
  incoming: Map<string, SceneEdgeLike[]>;
  outgoing: Map<string, SceneEdgeLike[]>;
}

const relationIndexCache = new WeakMap<ReadonlyArray<SceneEdgeLike>, RelationIndex>();

const cleanNodeId = (id: string) => id.replace(/^#/, "");
const normalizeBranch = (id: string | undefined) => (id && id.trim() !== "" ? id.trim() : "main");

function relationIndexFor(scene: {
  nodes: ReadonlyArray<SceneNodeLike>;
  edges: ReadonlyArray<SceneEdgeLike>;
}): RelationIndex {
  const cached = relationIndexCache.get(scene.edges);
  if (cached && cached.nodes === scene.nodes) return cached;
  const incoming = new Map<string, SceneEdgeLike[]>();
  const outgoing = new Map<string, SceneEdgeLike[]>();
  const push = (map: Map<string, SceneEdgeLike[]>, key: string, e: SceneEdgeLike) => {
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  };
  for (const e of scene.edges) {
    const branch = normalizeBranch(e.branch_id);
    push(outgoing, `${cleanNodeId(e.source_id)}::${branch}`, e);
    push(incoming, `${cleanNodeId(e.target_id)}::${branch}`, e);
  }
  const index = { nodes: scene.nodes, incoming, outgoing };
  relationIndexCache.set(scene.edges, index);
  return index;
}

function toCardRelations(
  index: RelationIndex,
  edges: ReadonlyArray<SceneEdgeLike>,
  direction: "in" | "out",
  branchId: string,
  asOf: string | null,
): NodeCardRelation[] {
  const seen = new Set<string>();
  const out: NodeCardRelation[] = [];
  for (const e of edges) {
    const peerId = cleanNodeId(direction === "in" ? e.source_id : e.target_id);
    const relation = (e.relation || "links").trim().toLowerCase();
    const dedupeKey = `${peerId}::${relation}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    let peer = findSceneNode(index.nodes, peerId, branchId, null, "relation");
    // A copied baseline is rendered on main, even when its simulated status differs.
    if (peer?.is_branch_step === false && peer.branch_id !== "main") {
      peer = findSceneNode(index.nodes, peerId, "main", null, "relation");
    }
    if (asOf && (!peer || !isNodeKnownAsOf({
      recorded_at: peer.recorded_at ?? "", event_time: peer.event_time ?? null,
    }, asOf))) continue;
    const polarity = (e.polarity || "").trim().toLowerCase();
    const peerMissing = !peer;
    out.push({
      direction,
      relation,
      isNegative:
        polarity === "negative" || polarity === "-" || relation === "falsifies" || relation === "supersedes",
      peerId,
      peerBranchId: peer ? normalizeBranch(peer.branch_id) : branchId,
      peerCaseId: peer?.case_id ?? null,
      peerLineNumber: peer?.line_number ?? null,
      peerMissing,
      peerSnippet: peer
        ? stripInlineSourceTokens(peer.content) || `#${peerId}`
        : tf("card.missingPeer", { id: `#${peerId}` }),
    });
  }
  return out;
}

export function collectNodeCardRelations(
  scene: { nodes: ReadonlyArray<SceneNodeLike>; edges: ReadonlyArray<SceneEdgeLike> },
  cleanId: string,
  branchId: string,
  limit = 3,
  asOf: string | null = null,
): NodeCardRelations {
  const index = relationIndexFor(scene);
  const branch = normalizeBranch(branchId);
  const key = `${cleanNodeId(cleanId)}::${branch}`;
  const incoming = toCardRelations(index, index.incoming.get(key) ?? [], "in", branch, asOf);
  const outgoing = toCardRelations(index, index.outgoing.get(key) ?? [], "out", branch, asOf);
  return {
    upstream: incoming.slice(0, limit),
    downstream: outgoing.slice(0, limit),
    upstreamTotal: incoming.length,
    downstreamTotal: outgoing.length,
    hiddenUpstream: incoming.slice(limit),
    hiddenDownstream: outgoing.slice(limit),
    falsifiedBy: incoming.find((r) => r.relation === "falsifies") ?? null,
  };
}

export type AuthoredEdgeRelation =
  | "causes"
  | "supports"
  | "depends_on"
  | "links"
  | "falsifies"
  | "supersedes";

export interface AuthoredNodeEdge {
  relation: AuthoredEdgeRelation;
  targetId: string;
}

/**
 * Reconstructs the authored inline edges owned by `nodeId` on `branchId` so lossless updates
 * (`upsert_structured_node`) preserve every existing relation (`ast.rs::resolved_edges`).
 */
export function reconstructNodeAuthoredEdges(
  edges: ReadonlyArray<SceneEdgeLike> | undefined,
  nodeId: string,
  branchId: string,
): AuthoredNodeEdge[] {
  const clean = cleanNodeId(nodeId);
  if (!edges || !clean) return [];
  const normBranch = normalizeBranch(branchId);
  const out: AuthoredNodeEdge[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    if (normalizeBranch(e.branch_id) !== normBranch) continue;
    const src = cleanNodeId(e.source_id);
    const dst = cleanNodeId(e.target_id);
    const rel = (e.relation || "links").trim().toLowerCase() as AuthoredEdgeRelation;
    if (dst === clean && (rel === "causes" || rel === "supports")) {
      const key = `${rel}::${src}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ relation: rel, targetId: src });
      }
    } else if (
      src === clean &&
      (rel === "depends_on" || rel === "links" || rel === "falsifies" || rel === "supersedes")
    ) {
      const key = `${rel}::${dst}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ relation: rel, targetId: dst });
      }
    }
  }
  return out;
}

// ── Entities (`@entity` thread ribbons carry the node ids that mention each entity) ──

export type EntityRibbonMap = Record<string, { entity_name?: string; node_ids: string[] }>;

const entityIndexCache = new WeakMap<EntityRibbonMap, Map<string, string[]>>();

export function collectNodeCardEntities(ribbons: EntityRibbonMap | undefined, cleanId: string): string[] {
  if (!ribbons) return [];
  let index = entityIndexCache.get(ribbons);
  if (!index) {
    index = new Map<string, string[]>();
    for (const [key, ribbon] of Object.entries(ribbons)) {
      const name = ribbon.entity_name || key;
      for (const nodeId of ribbon.node_ids ?? []) {
        const id = cleanNodeId(nodeId);
        const list = index.get(id);
        if (!list) index.set(id, [name]);
        else if (!list.includes(name)) list.push(name);
      }
    }
    entityIndexCache.set(ribbons, index);
  }
  return index.get(cleanNodeId(cleanId)) ?? [];
}

// ── What-if action ──

export interface CardWhatIfAction {
  action: WorldWhatIfChipHitBox["action"];
  /** Branch the action switches to / appends to / creates. */
  branchId: string;
  label: string;
  key: string;
}

export interface DetailCardPivotBranch {
  branchId: string;
  title: string;
  nodeCount: number;
  isActive: boolean;
}

export function resolveCardWhatIfAction(params: {
  cleanId: string;
  nodeBranchId: string;
  pivotBranches: ReadonlyArray<WhatIfBranchDetail>;
  activeSimBranchId: string | null;
  activeSimBranchTitle?: string | null;
}): CardWhatIfAction {
  const { cleanId, pivotBranches, activeSimBranchId, activeSimBranchTitle } = params;
  const nodeBranch = normalizeBranch(params.nodeBranchId);
  const isNodeOnWhatIf = nodeBranch !== "main";
  const canAppendToActiveSim = !isNodeOnWhatIf && Boolean(activeSimBranchId) && pivotBranches.length === 0;
  const branchId = isNodeOnWhatIf
    ? nodeBranch
    : canAppendToActiveSim && activeSimBranchId
      ? activeSimBranchId
      : pivotBranches.length > 0
        ? pivotBranches[0].branch_id
        : `what-if/plan-${cleanId}`;
  const action: CardWhatIfAction["action"] =
    isNodeOnWhatIf || canAppendToActiveSim
      ? "append-step"
      : pivotBranches.length > 0
        ? "switch-branch"
        : "create-branch";
  const label =
    action === "append-step"
      ? !isNodeOnWhatIf && canAppendToActiveSim && activeSimBranchId
        ? tf("card.whatIfAppendTo", {
            branch: activeSimBranchTitle?.trim() || activeSimBranchId.replace(/^what-if\//, ""),
          })
        : t("card.whatIfStep")
      : action === "switch-branch"
        ? activeSimBranchId && pivotBranches[0]?.branch_id === activeSimBranchId
          ? t("card.whatIfReturnMain")
          : t("card.whatIfSwitch")
        : t("card.whatIfCreate");
  return { action, branchId, label, key: `whatif::${cleanId}::${branchId}` };
}

// ── Labels ──

export function formatCardDate(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return m ? m[1] : value;
}

/** i18n keys per relation: the downstream (`out`) and upstream (`in`) sentence frames around `{peer}`. */
const RELATION_PHRASE_KEYS: Readonly<Record<string, { out: string; in: string }>> = {
  causes: { out: "card.relCauses", in: "card.relCausedBy" },
  supports: { out: "card.relSupports", in: "card.relSupportedBy" },
  depends_on: { out: "card.relDependsOn", in: "card.relRequiredBy" },
  links: { out: "card.relLinks", in: "card.relLinkedFrom" },
  falsifies: { out: "card.relFalsifies", in: "card.relFalsifiedBy" },
  supersedes: { out: "card.relSupersedes", in: "card.relSupersededBy" },
};

/** The words before and after the peer in a causal row. */
export interface CardRelationPhrase {
  before: string;
  after: string;
}

/**
 * A causal row is a sentence whose omitted subject is the card's node, with the peer in its natural slot:
 * downstream "导致 C" (this causes C), upstream "由 A 导致" / "被 X 证伪" (this is caused / falsified by).
 * Chinese puts the agent of a passive between 被 and the verb, so the peer has to sit inside the frame.
 * An unknown relation reads with the peer as subject upstream ("A custom rel") and as object downstream.
 */
export function formatCardRelationPhrase(relation: string, direction: "in" | "out"): CardRelationPhrase {
  const key = RELATION_PHRASE_KEYS[relation]?.[direction];
  if (!key) {
    const words = relation.replace(/_/g, " ");
    return direction === "out" ? { before: words, after: "" } : { before: "", after: words };
  }
  const [before = "", after = ""] = t(key).split("{peer}");
  return { before: before.trim(), after: after.trim() };
}

function resolveStatus(status: string): { label: string; tone: DetailCardStatusTone } {
  switch (status) {
    case "active":
      return { label: t("card.statusActive"), tone: "default" };
    case "stale":
      return { label: t("card.statusStale"), tone: "warning" };
    case "falsified":
      return { label: t("card.statusFalsified"), tone: "danger" };
    case "folded":
      return { label: t("card.statusFolded"), tone: "muted" };
    default:
      return { label: status, tone: "default" };
  }
}

function resolveTypeLabel(nodeType: string, projectMode: string): string {
  return resolveNodeTypeLabel(nodeType, projectMode, wb.currentLang);
}

/** Inline `@source:` citations are shown as source rows, so they are dropped from the prose. */
function stripInlineSourceTokens(content: string): string {
  return content
    .replace(/@source:\s*sources\/[^\s,;)]+(?:\s+"[^"]*")?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const fileBaseName = (relPath: string) => relPath.split("/").pop() ?? relPath;

// ── Model ──

export interface DetailCardBadge {
  text: string;
  accentHex: string;
}

export interface DetailCardBranchBadge extends DetailCardBadge {
  textHex: string;
}

export interface CardPluginAction {
  key: string;
  label: string;
  accentHex: string;
  icon?: IconName;
  tooltip?: string;
  onActivate: () => void | Promise<void>;
}

export interface NodeDetailCardModel {
  cleanId: string;
  idLabel: string;
  branchId: string;
  caseId: string;
  lineNumber: number;
  typeLabel: string;
  statusLabel: string;
  statusTone: DetailCardStatusTone;
  dateLabel: string | null;
  recordedLabel: string | null;
  invalidatedLabel: string | null;
  content: string;
  isContentMuted: boolean;
  entities: string[];
  relations: NodeCardRelations;
  sources: LinkedSourceChipSpec[];
  branchBadge: DetailCardBranchBadge | null;
  pivotCount: number;
  pivotBranches: DetailCardPivotBranch[];
  activeSimBranchId: string | null;
  activeSimBranchTitle: string | null;
  badges: DetailCardBadge[];
  whatIf: CardWhatIfAction;
  pluginActions: CardPluginAction[];
  docTitle?: string | null;
  locationLabel: string | null;
  /** Calm provenance explanation shown when the node has no explicit `@source` citations. */
  originHint?: string | null;
}

export interface NodeDetailCardModelInput {
  node: NodeSpatialLayout;
  effectiveStatus: string;
  projectMode: string;
  scene: { nodes: ReadonlyArray<SceneNodeLike>; edges: ReadonlyArray<SceneEdgeLike> };
  entityRibbons?: EntityRibbonMap;
  pivotBranches: ReadonlyArray<WhatIfBranchDetail>;
  activeSimBranchId: string | null;
  activeSimBranchTitle?: string | null;
  fileRelPath: string | null;
  docTitle?: string | null;
  originChannel?: string | null;
  asOf?: string | null;
  sources?: LinkedSourceChipSpec[];
  branchBadge?: DetailCardBranchBadge | null;
  badges?: DetailCardBadge[];
  pluginActions?: CardPluginAction[];
}

export function resolveStaleReviewActions(params: {
  cleanId: string;
  caseId: string;
  branchId: string;
  content?: string;
}): CardPluginAction[] {
  const { cleanId, caseId, branchId } = params;
  const scope = branchScope(wb.SNAP, branchId);
  const snippet = stripInlineSourceTokens(params.content ?? "").slice(0, 72);
  const targetBadge = `#${cleanId} (cases/${caseId}.md)`;
  return [
    {
      key: "revalidate-stale",
      label: t("card.revalidateStale"),
      accentHex: "#10b981",
      icon: "check",
      tooltip: t("card.revalidateTooltip"),
      onActivate: () => {
        openActionConfirmModal({
          scope,
          actionKey: `revalidate-stale::${cleanId}::${branchId}`,
          tone: "valid",
          title: t("confirm.revalidateNodeTitle"),
          description: t("confirm.revalidateNodeDesc"),
          targetBadge,
          targetDetail: snippet,
          confirmLabel: t("confirm.revalidateNodeConfirmBtn"),
          onConfirm: async () => {
            const { error } = await callIpcResult("revalidate_stale_node", {
              case_id: caseId,
              node_id: cleanId,
              branch_id: branchId,
            }, scope);
            if (error) {
              showToast(error, "ERROR");
              return;
            }
            showToast(t("card.revalidatedToast").replace("{id}", `#${cleanId}`));
          },
        });
      },
    },
    {
      key: "cascade-invalidate",
      label: t("card.cascadeInvalidate"),
      accentHex: "#f43f5e",
      icon: "octagonAlert",
      tooltip: t("card.invalidateTooltip"),
      onActivate: () => {
        openActionConfirmModal({
          scope,
          actionKey: `cascade-invalidate::${cleanId}::${branchId}`,
          tone: "danger",
          title: t("confirm.invalidateNodeTitle"),
          description: t("confirm.invalidateNodeDesc"),
          targetBadge,
          targetDetail: snippet,
          confirmLabel: t("confirm.invalidateNodeConfirmBtn"),
          onConfirm: async () => {
            const { error } = await callIpcResult("invalidate_node", {
              case_id: caseId,
              target_node_id: cleanId,
              branch_id: branchId,
            }, scope);
            if (error) {
              showToast(error, "ERROR");
              return;
            }
            showToast(t("card.invalidatedToast").replace("{id}", `#${cleanId}`));
          },
        });
      },
    },
  ];
}

export function resolveStructuredInspectorActions(params: {
  node: NodeSpatialLayout;
  isHistoricalScrub?: boolean;
  readOnlyNewerFormat?: boolean;
}): CardPluginAction[] {
  const { node, isHistoricalScrub, readOnlyNewerFormat } = params;
  if (isHistoricalScrub || readOnlyNewerFormat) return [];
  if (node.tier === "principle") return [];
  const scope = projectScope(wb.SNAP);
  const cleanId = cleanNodeId(node.node_id);
  const branchId = normalizeBranch(node.branch_id);
  const actions: CardPluginAction[] = [
    {
      key: "edit-node",
      label: t("inspector.editNodeBtn"),
      accentHex: "#38bdf8",
      icon: "edit",
      tooltip: t("inspector.editNodeTooltip"),
      onActivate: () => {
        if (!matchesScope(scope, wb.SNAP)) return;
        hooks.openNodeInspector({
          mode: "edit",
          nodeId: cleanId,
          caseId: node.case_id,
          branchId,
        });
      },
    },
  ];
  if (branchId === "main" && node.class === "principle") {
    const snippet = stripInlineSourceTokens(node.content ?? "").slice(0, 72);
    actions.push({
      key: "promote-principle",
      label: t("inspector.promotePrincipleBtn"),
      accentHex: "#f59e0b",
      icon: "scale",
      tooltip: t("inspector.promotePrincipleTooltip"),
      onActivate: () => {
        openActionConfirmModal({
          scope,
          actionKey: `promote-principle::${node.case_id}::${cleanId}`,
          tone: "valid",
          title: t("confirm.promotePrincipleTitle"),
          description: t("confirm.promotePrincipleDesc"),
          targetBadge: `#${cleanId} -> principles/core-principles.md`,
          targetDetail: snippet,
          confirmLabel: t("inspector.promotePrincipleBtn"),
          onConfirm: async () => {
            const { error } = await callIpcResult("promote_node_to_principle", {
              case_id: node.case_id,
              node_id: cleanId,
            }, scope);
            if (error) {
              showToast(error, "ERROR");
              return;
            }
            showToast(t("inspector.promotedToast").replace("{id}", `#${cleanId}`), "PRINCIPLE");
          },
        });
      },
    });
  }
  return actions;
}

function resolveOriginHint(
  hasSources: boolean,
  originChannel: string | null | undefined,
): string | null {
  if (hasSources) return null;
  const ch = (originChannel ?? "").trim();
  const chLower = ch.toLowerCase();
  let channelNote = "";
  if (chLower.startsWith("mcp:")) {
    channelNote = tf("card.sourceChannelMcp", { client: ch.slice(4) || "MCP" });
  } else if (chLower === "agent" || chLower === "agent-assistant" || chLower === "gui-cmd-k") {
    channelNote = t("card.sourceChannelAgent");
  } else if (chLower === "editor-cm6") {
    channelNote = t("card.sourceChannelEditor");
  } else if (chLower.startsWith("gui-")) {
    channelNote = t("card.sourceChannelManual");
  }
  const base = t("card.sourceDirectCase");
  if (!channelNote) return base;
  return wb.currentLang === "zh"
    ? `${channelNote}，暂无外部原文引用`
    : `${channelNote}; no external source linked`;
}

function buildLocationLabel(
  fileRelPath: string | null,
  docTitle: string | null | undefined,
  lineNumber: number,
): string | null {
  if (!fileRelPath) return null;
  const base = fileBaseName(fileRelPath);
  const stem = base.replace(/\.(md|markdown|txt)$/i, "");
  const cleanTitle = (docTitle ?? "").trim();
  const filePart = `${base}:L${lineNumber}`;
  if (cleanTitle && cleanTitle !== base && cleanTitle !== stem) {
    return `${cleanTitle} (${filePart})`;
  }
  return filePart;
}

export function buildNodeDetailCardModel(input: NodeDetailCardModelInput): NodeDetailCardModel {
  const { node } = input;
  const cleanId = cleanNodeId(node.node_id);
  const branchId = normalizeBranch(node.branch_id);
  const status = resolveStatus(input.effectiveStatus);
  const staleActions =
    input.effectiveStatus === "stale" && !input.asOf
      ? resolveStaleReviewActions({ cleanId, caseId: node.case_id, branchId, content: node.content })
      : [];
  const customActions = (input.pluginActions ?? []).filter(
    (a) => !staleActions.some((s) => s.key === a.key),
  );
  const resolvedSources = input.sources ?? resolveNodeLinkedSources(node);
  const cleanDocTitle = (input.docTitle ?? "").trim() || null;
  const resolvedActiveSimTitle =
    input.activeSimBranchTitle?.trim() ||
    (input.activeSimBranchId ? input.activeSimBranchId.replace(/^what-if\//, "") : null);
  const pivotBranches: DetailCardPivotBranch[] =
    branchId === "main"
      ? input.pivotBranches.map((d) => ({
          branchId: d.branch_id,
          title: d.title?.trim() || d.branch_id.replace(/^what-if\//, ""),
          nodeCount: d.node_count ?? 0,
          isActive: Boolean(input.activeSimBranchId && input.activeSimBranchId === d.branch_id),
        }))
      : [];
  return {
    cleanId,
    idLabel: `#${cleanId}`,
    branchId,
    caseId: node.case_id,
    lineNumber: node.line_number,
    typeLabel: resolveTypeLabel(node.kind, input.projectMode),
    statusLabel: status.label,
    statusTone: status.tone,
    dateLabel: formatCardDate(node.event_time) ?? formatCardDate(node.recorded_at),
    recordedLabel: formatCardDate(node.recorded_at),
    invalidatedLabel: input.asOf && node.invalidated_at && dayOf(node.invalidated_at) > dayOf(input.asOf)
      ? null : formatCardDate(node.invalidated_at),
    content: stripInlineSourceTokens(node.content),
    isContentMuted: input.effectiveStatus === "falsified",
    entities: collectNodeCardEntities(input.entityRibbons, cleanId),
    relations: collectNodeCardRelations(input.scene, cleanId, branchId, 3, input.asOf),
    sources: resolvedSources,
    branchBadge: input.branchBadge ?? null,
    pivotCount: branchId === "main" ? input.pivotBranches.length : 0,
    pivotBranches,
    activeSimBranchId: input.activeSimBranchId ?? null,
    activeSimBranchTitle: resolvedActiveSimTitle,
    badges: input.badges ?? [],
    whatIf: resolveCardWhatIfAction({
      cleanId,
      nodeBranchId: branchId,
      pivotBranches: input.pivotBranches,
      activeSimBranchId: input.activeSimBranchId,
      activeSimBranchTitle: resolvedActiveSimTitle,
    }),
    pluginActions: [...staleActions, ...customActions],
    docTitle: cleanDocTitle,
    locationLabel: buildLocationLabel(input.fileRelPath, cleanDocTitle, node.line_number),
    originHint: resolveOriginHint(resolvedSources.length > 0, input.originChannel),
  };
}
