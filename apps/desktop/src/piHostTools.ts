// Host-backed tools of the built-in assistant (`agent_tool_call`).
//
// Recall, upsert, invalidate and overview run the same `keystave-core` tools external agents
// call over MCP, against the active project, and the assistant can read a project document and
// edit it by exact-text replacement. Every write lands in `mutation_log`, so the feed's write card
// can undo it. Branch rules: on a what-if branch documents are read-only and new or edited steps
// go to `upsert_what_if_node` (persisted in `.keystave/what-if/<slug>.md`); the host refuses mainline writes there as well.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type, type Static } from "typebox";
import type { ModeSchemaManifest } from "./types.ts";

/** Model-visible tool output is clipped here; the request budget trims further if needed. */
const RESULT_CHARS = 12000;
const DOCUMENT_CHARS = 30000;
const DIFF_LINE_CHARS = 160;
const EDGE_FIELDS = ["causes", "supports", "depends_on", "links", "falsifies", "supersedes"] as const;

interface HostNode {
  node_id: string;
  case_id: string;
  kind: string;
  class?: string;
  content: string;
  branch_id: string;
}

interface HostEdge {
  source_id: string;
  target_id: string;
}

export interface HostVaultView {
  project_id?: string;
  active_branch_id: string;
  active_file_path: string;
  scrubber_timestamp: string | null;
  project_mode?: string;
  active_mode_schema?: ModeSchemaManifest | null;
  nodes: HostNode[];
  edges: HostEdge[];
}

export interface ExternalRecallSeedPayload {
  node_id: string;
  score: number;
  provider?: string;
  max_hops?: number;
}

export interface RecallSeedRequestContext {
  project_id: string;
  branch_id: string;
  query?: string;
  queries: string[];
  entities: string[];
  case_ids: string[];
  tags: string[];
  classes?: string[];
  maturity?: string[];
  as_of_time?: string;
  hop_depth?: number;
  include_principles?: boolean;
  include_folded?: boolean;
  limit: number;
}

/** One deduction step for `upsert_what_if_node` (supports multi-edges, entities, sources, and dates). */
export interface WhatIfStep {
  branch_id: string;
  case_id?: string;
  node_id: string;
  kind: string;
  maturity?: string;
  content: string;
  target_node_id?: string;
  relation?: (typeof EDGE_FIELDS)[number];
  event_time?: string;
  entities?: string[];
  sources?: string[];
  causes?: string[];
  supports?: string[];
  depends_on?: string[];
  links?: string[];
  falsifies?: string[];
  supersedes?: string[];
}

export interface HostToolDeps {
  callTool: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
  upsertWhatIfNode?: (step: WhatIfStep) => Promise<string>;
  collectRecallSeeds?: (ctx: RecallSeedRequestContext) => Promise<ExternalRecallSeedPayload[]>;
  getVaultContext: () => HostVaultView;
}

const cleanId = (id: string) => id.trim().replace(/^#/, "");
const isWhatIf = (branch: string) => Boolean(branch) && branch !== "main";

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…[clipped ${text.length - max} characters]` : text;
}

const clipLine = (text: string) =>
  text.replace(/\s+/g, " ").length > DIFF_LINE_CHARS
    ? `${text.replace(/\s+/g, " ").slice(0, DIFF_LINE_CHARS)}…`
    : text.replace(/\s+/g, " ");

function textResult(text: string, details: Record<string, unknown>): AgentToolResult<any> {
  return { content: [{ type: "text", text }], details };
}

function caseOfActiveFile(view: HostVaultView): string | undefined {
  const match = /^cases\/(.+)\.md$/.exec(view.active_file_path);
  return match?.[1];
}

export const HostRecallParamsSchema = Type.Object({
  query: Type.Optional(
    Type.String({
      description:
        "Primary keywords or topic phrase (BM25 + English stemming + CJK match; pair with `queries` for bilingual/synonym terms)",
    }),
  ),
  queries: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Additional bilingual or synonym keywords (e.g. ['cold start', 'startup latency', '冷启动', '延迟']) so lexical recall hits notes written in Chinese or English",
    }),
  ),
  entities: Type.Optional(Type.Array(Type.String(), { description: "@entity names to follow across cases" })),
  case_ids: Type.Optional(Type.Array(Type.String(), { description: "Limit to these case ids" })),
  tags: Type.Optional(Type.Array(Type.String(), { description: "Limit to cases carrying any of these tags" })),
  classes: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Filter by semantic class: evidence, claim, question, option, decision, outcome, goal, principle, unclassified",
    }),
  ),
  maturity: Type.Optional(
    Type.Array(Type.String(), { description: "Filter by maturity: draft, working, settled" }),
  ),
  as_of_time: Type.Optional(
    Type.String({ description: "ISO date to recall the graph as it was then; defaults to the user's time slice" }),
  ),
  hop_depth: Type.Optional(Type.Integer({ description: "Causal hops to expand (default 2)" })),
  seed_limit: Type.Optional(Type.Integer({ description: "Cap ranked seed nodes before hop expansion (default 24)" })),
  include_principles: Type.Optional(Type.Boolean({ description: "Include matching principles (default true)" })),
});

export async function hostRecall(
  deps: HostToolDeps,
  params: Static<typeof HostRecallParamsSchema> & { seed_node_id?: string; entity?: string },
): Promise<AgentToolResult<any>> {
  const view = deps.getVaultContext();
  const seed = params.seed_node_id ? view.nodes.find((n) => cleanId(n.node_id) === cleanId(params.seed_node_id!)) : undefined;
  const entities = params.entities ?? (params.entity ? [params.entity.replace(/^@/, "")] : []);
  const queries = Array.isArray(params.queries)
    ? params.queries.map((q) => String(q).trim()).filter(Boolean)
    : [];
  const tags = Array.isArray(params.tags)
    ? params.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  const primaryQuery = params.query?.trim() || seed?.content;
  const branchId = view.active_branch_id || "main";
  const asOfTime = params.as_of_time ?? view.scrubber_timestamp ?? undefined;

  const safeHopDepth =
    typeof params.hop_depth === "number" && Number.isFinite(params.hop_depth)
      ? Math.max(0, Math.min(4, Math.trunc(params.hop_depth)))
      : 2;
  const safeSeedLimit =
    typeof params.seed_limit === "number" && Number.isFinite(params.seed_limit) && params.seed_limit >= 1
      ? Math.min(128, Math.trunc(params.seed_limit))
      : undefined;

  let externalSeeds: ExternalRecallSeedPayload[] = [];
  if (deps.collectRecallSeeds && (primaryQuery || queries.length > 0)) {
    try {
      const collected = await deps.collectRecallSeeds({
        project_id: view.project_id ?? "default",
        branch_id: branchId,
        query: primaryQuery,
        queries,
        entities,
        case_ids: params.case_ids ?? [],
        tags,
        ...(params.classes?.length ? { classes: params.classes } : {}),
        ...(params.maturity?.length ? { maturity: params.maturity } : {}),
        as_of_time: asOfTime,
        hop_depth: safeHopDepth,
        include_principles: params.include_principles ?? true,
        limit: safeSeedLimit ?? 24,
      });
      if (Array.isArray(collected)) {
        externalSeeds = collected.filter(
          (s) =>
            s &&
            typeof s.node_id === "string" &&
            s.node_id.trim().length > 0 &&
            typeof s.score === "number" &&
            Number.isFinite(s.score) &&
            s.score > 0,
        );
      }
    } catch {
      // Fail-open: semantic/vector seed plugin errors must never block lexical recall.
      externalSeeds = [];
    }
  }

  const args: Record<string, unknown> = {
    query: primaryQuery,
    ...(queries.length ? { queries } : {}),
    entities,
    case_ids: params.case_ids ?? [],
    ...(tags.length ? { tags } : {}),
    ...(params.classes?.length ? { classes: params.classes } : {}),
    ...(params.maturity?.length ? { maturity: params.maturity } : {}),
    as_of_time: asOfTime,
    hop_depth: safeHopDepth,
    ...(safeSeedLimit ? { seed_limit: safeSeedLimit } : {}),
    ...(externalSeeds.length ? { external_seeds: externalSeeds } : {}),
    include_principles: params.include_principles ?? true,
    branch_id: branchId,
  };
  const result: any = await deps.callTool("keystave_recall", args);
  const nodes = Array.isArray(result?.nodes) ? result.nodes.length : 0;
  const principles = Array.isArray(result?.matched_principles) ? result.matched_principles.length : 0;
  const hasVaultHints = Boolean(result?.vault_hints);
  const trace = [
    args.query ? `query=${String(args.query).slice(0, 24)}` : "",
    queries.length ? `+${queries.length}q` : "",
    entities.length ? `entities=${entities.join(",")}` : "",
    externalSeeds.length ? `pluginSeeds=${externalSeeds.length}` : "",
    args.as_of_time ? `as_of=${args.as_of_time}` : "",
    isWhatIf(String(args.branch_id)) ? `branch=${args.branch_id}` : "",
  ].filter(Boolean);
  return textResult(clip(JSON.stringify(result), RESULT_CHARS), {
    kind: "recall",
    traceDetail: trace.join(" ") || "vault",
    traceResult: `${nodes} nodes, ${principles} principles${hasVaultHints ? " (+hints)" : ""}`,
    recalledCount: nodes,
    principlesRecalled: principles,
    externalSeedCount: externalSeeds.length,
    hasVaultHints,
  });
}

const UpsertNodeSchema = Type.Object({
  id: Type.Optional(
    Type.String({ description: "An existing node id to rewrite that node, or a new id; generated when omitted" }),
  ),
  kind: Type.Optional(
    Type.String({
      description:
        "Mode vocabulary tag or standard class (evidence, claim, question, option, decision, outcome, goal, principle)",
    }),
  ),
  node_type: Type.Optional(Type.String({ description: "Alias of kind" })),
  maturity: Type.Optional(Type.String({ description: "draft | working | settled" })),
  content: Type.String({ description: "The node's text (one line)" }),
  event_time: Type.Optional(Type.String({ description: "When it happened, YYYY-MM-DD" })),
  entities: Type.Optional(Type.Array(Type.String(), { description: "@entity names, without @" })),
  causes: Type.Optional(Type.Array(Type.String(), { description: "Ids of nodes that cause this one" })),
  supports: Type.Optional(Type.Array(Type.String(), { description: "Ids of nodes that support this one" })),
  depends_on: Type.Optional(Type.Array(Type.String(), { description: "Ids of nodes this one depends on" })),
  links: Type.Optional(Type.Array(Type.String(), { description: "Ids of related nodes" })),
  falsifies: Type.Optional(Type.Array(Type.String(), { description: "Ids of nodes this one falsifies" })),
  supersedes: Type.Optional(Type.Array(Type.String(), { description: "Ids of nodes this one supersedes" })),
  sources: Type.Optional(
    Type.Array(
      Type.String({
        description: 'Source citations, e.g. sources/<file>.md#L<start>-L<end> "<Title>"',
      }),
    ),
  ),
});

export type UpsertNodeInput = Static<typeof UpsertNodeSchema>;

export const UpsertParamsSchema = Type.Object({
  nodes: Type.Optional(
    Type.Array(UpsertNodeSchema, {
      description:
        "Omit id to add a node. To rewrite an existing id on main, repeat all its edges or the write is rejected. What-if steps merge listed edges with existing edges.",
    }),
  ),
  case_id: Type.Optional(Type.String({ description: "Target case id (cases/<case_id>.md); defaults to the open case" })),
  section_heading: Type.Optional(Type.String({ description: "H2 section to group new nodes under" })),
  raw_text: Type.Optional(
    Type.String({ description: "Alternative to nodes: a plain-language note the workbench structures itself" }),
  ),
});

function writtenNodeId(raw: unknown): string {
  const id = typeof raw === "string" ? cleanId(raw) : "";
  if (!id) throw new Error("Missing node id in write receipt. Check the project before retrying.");
  return id;
}

const cleanCaseId = (raw: string) => raw.trim().replace(/^cases\//, "").replace(/\.md$/, "");

export async function hostUpsert(
  deps: HostToolDeps,
  params: Static<typeof UpsertParamsSchema>,
): Promise<AgentToolResult<any>> {
  const view = deps.getVaultContext();
  const branch = view.active_branch_id || "main";
  const nodes = (params.nodes ?? []).map((n) => {
    // The scene can be stale or hide folded nodes. Only Core may allocate ids.
    const id = cleanId(n.id ?? "");
    const resolvedKind = (n.kind ?? n.node_type ?? "").trim() || (id ? "" : "claim");
    const cleanedSources = n.sources
      ?.map((s) => s.trim().replace(/^-?\s*@source:\s*/i, ""))
      .filter(Boolean);
    const { node_type: _legacyType, ...rest } = n;
    return {
      ...rest,
      id,
      kind: resolvedKind,
      ...Object.fromEntries(EDGE_FIELDS.filter((f) => n[f]).map((f) => [f, n[f]!.map(cleanId)])),
      ...(cleanedSources && cleanedSources.length > 0 ? { sources: cleanedSources } : {}),
    };
  });
  if (nodes.length === 0) throw new Error("Pass at least one node (or raw_text).");

  if (isWhatIf(branch)) {
    if (!deps.upsertWhatIfNode) throw new Error("What-if steps cannot be written here.");
    const nodeIds: string[] = [];
    for (const node of nodes) {
      if (node.id && nodeIds.includes(node.id)) throw new Error(`Duplicate sandbox step #${node.id}.`);
      const edges = EDGE_FIELDS.flatMap((f) => (node[f] ?? []).map((target) => ({ relation: f, target })));
      const id = await deps.upsertWhatIfNode({
        branch_id: branch,
        case_id:
          (params.case_id ? cleanCaseId(params.case_id) : undefined) ??
          view.nodes.find((n) => cleanId(n.node_id) === edges[0]?.target)?.case_id,
        node_id: node.id,
        kind: node.kind,
        ...(node.maturity ? { maturity: node.maturity } : {}),
        content: node.content,
        target_node_id: edges[0]?.target,
        relation: edges[0]?.relation,
        event_time: node.event_time,
        ...(node.entities?.length ? { entities: node.entities } : {}),
        ...(node.sources?.length ? { sources: node.sources } : {}),
        ...(node.causes ? { causes: node.causes } : {}),
        ...(node.supports ? { supports: node.supports } : {}),
        ...(node.depends_on ? { depends_on: node.depends_on } : {}),
        ...(node.links ? { links: node.links } : {}),
        ...(node.falsifies ? { falsifies: node.falsifies } : {}),
        ...(node.supersedes ? { supersedes: node.supersedes } : {}),
      });
      nodeIds.push(writtenNodeId(id));
    }
    const ids = nodeIds.map((id) => `#${id}`).join(", ");
    return textResult(
      `Wrote ${ids} into the ${branch} sandbox (persisted in .keystave/what-if/*.md; mainline documents unchanged).`,
      {
        kind: "write_diff",
        traceDetail: `${branch} (${ids})`,
        traceResult: `${nodes.length} sandbox step(s)`,
        nodeId: nodeIds[0],
        nodeIds,
        filePath: branch,
        diffCode: nodes.map((n, i) => `+ - [${n.kind || "node"}] #${nodeIds[i]} ${clipLine(n.content)}`).join("\n"),
      },
    );
  }

  const rawCaseId = params.case_id ? cleanCaseId(params.case_id) : caseOfActiveFile(view);
  if (!rawCaseId) throw new Error("Pass case_id: no case document is open.");
  const caseId = rawCaseId;
  const result: any = await deps.callTool("keystave_upsert", {
    case_id: caseId,
    section_heading: params.section_heading,
    nodes,
  });
  const filePath = String(result?.file_path ?? `cases/${caseId}.md`);
  if (!Array.isArray(result?.upserted_node_ids) || result.upserted_node_ids.length !== nodes.length) {
    throw new Error("Incomplete node write receipt. Check the project before retrying.");
  }
  const nodeIds: string[] = result.upserted_node_ids.map(writtenNodeId);
  const ids = nodeIds.map((id) => `#${id}`).join(", ");
  return textResult(`Wrote ${ids} into ${filePath}.`, {
    kind: "write_diff",
    traceDetail: `${filePath} (${ids})`,
    traceResult: `${nodes.length} node(s) woven (undoable)`,
    nodeId: nodeIds[0],
    nodeIds,
    nodeKind: nodes[0].kind || undefined,
    filePath,
    mutationId: result?.mutation_id,
    diffCode: nodes
      .flatMap((n, i) => [
        `+ - [${n.kind || "node"}] #${nodeIds[i]} ${clipLine(n.content)}`,
        ...(n.sources ?? []).map((s) => `+   - @source: ${clipLine(s)}`),
      ])
      .join("\n"),
  });
}

export async function hostInvalidate(
  deps: HostToolDeps,
  params: { target_node_id?: string; falsified_by_node_id?: string; invalidated_at?: string; case_id?: string },
): Promise<AgentToolResult<any>> {
  if (!params.target_node_id) throw new Error("Pass target_node_id: the node to falsify.");
  const view = deps.getVaultContext();
  const target = cleanId(params.target_node_id);
  const caseId = params.case_id ?? view.nodes.find((n) => cleanId(n.node_id) === target)?.case_id;
  if (!caseId) throw new Error(`#${target} is not in this project; pass case_id if it is new.`);
  const result: any = await deps.callTool("keystave_invalidate", {
    case_id: caseId,
    target_node_id: target,
    falsified_by_node_id: params.falsified_by_node_id ? cleanId(params.falsified_by_node_id) : undefined,
    invalidated_at: params.invalidated_at,
  });
  const stale: string[] = Array.isArray(result?.stale_downstream_nodes) ? result.stale_downstream_nodes : [];
  const branch = view.active_branch_id || "main";
  return textResult(clip(JSON.stringify(result), RESULT_CHARS), {
    kind: "write_diff",
    traceDetail: `#${target} → falsified${isWhatIf(branch) ? ` (${branch})` : ""}`,
    traceResult: `${stale.length} downstream stale`,
    nodeId: target,
    filePath: isWhatIf(branch) ? branch : `cases/${caseId}.md`,
    mutationId: result?.mutation_id,
    diffCode: [`! #${target} falsified`, ...stale.map((id) => `~ #${cleanId(String(id))} stale`)].join("\n"),
  });
}

const ReadDocumentParamsSchema = Type.Object({
  path: Type.String({ description: "Project-relative path: cases/<id>.md, sources/<id>.md or principles/<id>.md" }),
});

const EditDocumentParamsSchema = Type.Object({
  path: Type.String({ description: "Project-relative path of an existing free-form source note (`sources/<rel>.md`)" }),
  old_text: Type.String({ description: "Exact text to replace, copied from keystave_read_document; must match once" }),
  new_text: Type.String({ description: "Replacement text" }),
  replace_all: Type.Optional(Type.Boolean({ description: "Replace every occurrence instead of exactly one" })),
});

const OverviewParamsSchema = Type.Object({
  include_findings: Type.Optional(
    Type.Boolean({ description: "When true, include non-blocking schema_findings from active mode lint rules" }),
  ),
});

const ListSourcesParamsSchema = Type.Object({
  dir: Type.Optional(Type.String({ description: "Optional subdirectory under sources/ to filter by" })),
  unextracted_only: Type.Optional(
    Type.Boolean({ description: "When true, return only source notes not yet cited by any case node" }),
  ),
  query: Type.Optional(Type.String({ description: "Optional substring filter on path or title" })),
  limit: Type.Optional(Type.Integer({ description: "Max files to return (default 50, max 200)" })),
});

/** Document and overview tools; offered only when a host can run them. */
export function buildHostDocumentTools(deps: HostToolDeps): AgentTool<any, any>[] {
  const readTool: AgentTool<typeof ReadDocumentParamsSchema, any> = {
    name: "keystave_read_document",
    label: "Read a project document",
    description:
      "Returns the full Markdown of a project document (case, source or principle), to answer from it or to quote text before editing it.",
    parameters: ReadDocumentParamsSchema,
    execute: async (_id, params) => {
      const result: any = await deps.callTool("keystave_read_document", { path: params.path });
      const content = String(result?.content ?? "");
      const header = `${params.path} (${result?.bytes ?? content.length} bytes${result?.truncated ? ", truncated" : ""})`;
      return textResult(`${header}\n\n${clip(content, DOCUMENT_CHARS)}`, {
        kind: "read_document",
        traceDetail: params.path,
        traceResult: `${content.length} chars`,
      });
    },
  };

  const editTool: AgentTool<typeof EditDocumentParamsSchema, any> = {
    name: "keystave_edit_document",
    label: "Edit a free-form source note",
    description:
      "Replaces exact text inside a free-form note under `sources/*` (`cases/*` and `principles/*` are structured read-only documents edited only via keystave_upsert or keystave_invalidate). " +
      "Read the document first and quote old_text exactly. Undoable.",
    parameters: EditDocumentParamsSchema,
    execute: async (_id, params) => {
      const result: any = await deps.callTool("keystave_edit_document", { ...params });
      const replaced = Number(result?.replacements ?? 1);
      return textResult(`Edited ${params.path} (${replaced} replacement${replaced === 1 ? "" : "s"}).`, {
        kind: "write_diff",
        traceDetail: params.path,
        traceResult: `${replaced} replacement(s) (undoable)`,
        filePath: params.path,
        mutationId: result?.mutation_id,
        diffCode: `- ${clipLine(params.old_text)}\n+ ${clipLine(params.new_text)}`,
      });
    },
  };

  const overviewTool: AgentTool<typeof OverviewParamsSchema, any> = {
    name: "keystave_overview",
    label: "Project overview",
    description:
      "Lists the project's cases, tracks, top @entities, node counts by status, source_inventory (total/extracted/unextracted sources/ notes) and recent changes.",
    parameters: OverviewParamsSchema,
    execute: async (_id, params) => {
      const args = params?.include_findings ? { include_findings: true } : {};
      const result: any = await deps.callTool("keystave_overview", args);
      const unextracted = Number(result?.source_inventory?.unextracted_sources ?? 0);
      return textResult(clip(JSON.stringify(result), RESULT_CHARS), {
        kind: "overview",
        traceDetail: params?.include_findings ? "project + lint" : "project",
        traceResult: `${Array.isArray(result?.cases) ? result.cases.length : 0} cases${unextracted > 0 ? `, ${unextracted} sources` : ""}`,
      });
    },
  };

  const listSourcesTool: AgentTool<typeof ListSourcesParamsSchema, any> = {
    name: "keystave_list_sources",
    label: "List source documents",
    description:
      "Lists free-form Markdown/text documents in the project's sources/ folder together with extraction status (whether any mainline node cites them via @source). Use during project onboarding or to find unextracted notes.",
    parameters: ListSourcesParamsSchema,
    execute: async (_id, params) => {
      const result: any = await deps.callTool("keystave_list_sources", { ...params });
      const sources = Array.isArray(result?.sources) ? result.sources : [];
      return textResult(clip(JSON.stringify(result), RESULT_CHARS), {
        kind: "list_sources",
        traceDetail: params.dir ? `sources/${params.dir}` : params.unextracted_only ? "unextracted" : "all sources",
        traceResult: `${sources.length} / ${Number(result?.total_sources ?? sources.length)} files`,
      });
    },
  };

  return [readTool, editTool, overviewTool, listSourcesTool];
}
