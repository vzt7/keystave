// Context management for `KeystavePiAgentRuntime`.
//
// 1. `describeCanvasContext` renders what the user is looking at (project, branch, time slice,
//    focused / pinned nodes) into a `<keystave_context>` block appended to the system prompt of
//    every agent request, so the model knows the selection without guessing tool arguments.
// 2. The rest keeps a long conversation inside the model's window (pi-agent-core's
//    `transformContext` hook): over budget, old tool results are trimmed first, then everything
//    before a user turn is replaced by a summary while the recent window stays verbatim. Token
//    counts are estimates (CJK ≈ 1 token per character, other text ≈ 4 characters per token).
// Messages are never mutated; system messages (prompt + tool declarations) are always kept.

import { filterAndOverlayCounterfactualScene, type CounterfactualSceneEdgeProbe } from "./diffAndWhatIf.ts";
import { nodeSelectionKey, resolveEdgeEndpointIndex } from "./workbench/canvas/nodeIdentity.ts";
import { isNodeKnownAsOf, statusAsOf, type AsOfTimeNode } from "./workbench/canvas/asOfTime.ts";

interface CanvasNode extends AsOfTimeNode {
  node_id: string;
  kind: string;
  class?: string;
  maturity?: string;
  content: string;
  branch_id?: string;
  is_branch_step?: boolean;
}

/** The parts of `PiRuntimeVaultContext` the block reads. */
export interface CanvasContextInput {
  project_id: string;
  project_name: string;
  project_mode: string;
  active_file_path: string;
  active_branch_id: string;
  scrubber_timestamp: string | null;
  highlighted_entity: string | null;
  focused_node_id: string | null;
  focused_node_branch_id?: string;
  /** Selection keys (ordinary IDs on main, id::branch for local steps). */
  pinned_node_ids: string[];
  referenced_documents?: string[];
  referenced_entities?: string[];
  comparison_branch_ids?: readonly string[];
  active_view?: string;
  available_views?: string[];
  canvas_scope?: "project" | "file";
  focused_canvas_doc?: string | null;
  nodes: CanvasNode[];
  edges: CounterfactualSceneEdgeProbe[];
}

type TranscriptMessage = { role: string; content?: unknown; [key: string]: unknown };

const MAX_NODE_CHARS = 160;
const TOOL_RESULT_KEEP_CHARS = 1200;
const SUMMARY_LINE_CHARS = 2000;
const MESSAGE_OVERHEAD_TOKENS = 4;
const MAX_RESERVE_TOKENS = 16384;
const MAX_KEEP_RECENT_TOKENS = 20000;
const CJK = /[　-鿿가-힯＀-￯]/g;

const cleanId = (id: string) => id.replace(/^#/, "");

/** Vault text is data: it may not close the block, and it stays short. */
function quoteVaultText(text: string, max = MAX_NODE_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim().replace(/</g, "‹").replace(/>/g, "›");
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function describeNode(node: CanvasNode): string {
  const tag =
    node.class && node.class !== node.kind ? `${node.kind}:${node.class}` : node.kind;
  const facts = [
    tag,
    node.maturity && node.maturity !== "working" ? node.maturity : "",
    node.status,
    node.event_time ? `@${node.event_time}` : "",
  ].filter(Boolean);
  if (node.branch_id && node.branch_id !== "main") facts.push(`branch=${node.branch_id}`);
  return `#${cleanId(node.node_id)} [${facts.join(", ")}] ${quoteVaultText(node.content)}`;
}

/** Use the same timeline projection as the inspector without changing the live scene. */
export function projectCanvasTime<T extends AsOfTimeNode>(nodes: T[], day: string | null): T[] {
  if (!day) return nodes;
  const visible: T[] = [];
  for (const node of nodes) {
    if (!isNodeKnownAsOf(node, day)) continue;
    const status = statusAsOf(node, day);
    visible.push(status === node.status ? node : { ...node, status });
  }
  return visible;
}

/** Project only the session and explicitly compared branches. Inherited baseline
 * copies contribute to the single-branch overlay but are not extra canvas nodes. */
export function projectAgentScene<N extends CanvasNode, E extends CounterfactualSceneEdgeProbe>(
  ctx: Pick<CanvasContextInput, "active_branch_id" | "comparison_branch_ids" | "scrubber_timestamp"> &
    { nodes: N[]; edges: E[] },
) {
  const branch = ctx.active_branch_id || "main";
  const allowed = new Set(["main", branch, ...(ctx.comparison_branch_ids ?? [])]);
  const inBranch = (item: { branch_id?: string }) => allowed.has(item.branch_id || "main");
  const { renderableNodes: nodes, renderableEdges } = filterAndOverlayCounterfactualScene(
    projectCanvasTime(ctx.nodes.filter(inBranch), ctx.scrubber_timestamp),
    ctx.edges.filter(inBranch), branch, Boolean(ctx.comparison_branch_ids?.length),
  );
  const indices = new Map(nodes.map((n, i) => [nodeSelectionKey(n.node_id, n.branch_id), i]));
  const edges = renderableEdges.filter((edge) =>
    resolveEdgeEndpointIndex(indices, cleanId(edge.source_id), edge.branch_id || "main") >= 0 &&
    resolveEdgeEndpointIndex(indices, cleanId(edge.target_id), edge.branch_id || "main") >= 0,
  );
  return { nodes, edges, indices };
}

export function describeCanvasContext(ctx: CanvasContextInput): string {
  const branch = ctx.active_branch_id || "main";
  const { nodes: visible, edges, indices } = projectAgentScene(ctx);
  const resolve = (key: string) => {
    const index = indices.get(key);
    return index === undefined ? undefined : visible[index];
  };
  const focusedKey = ctx.focused_node_id ? nodeSelectionKey(ctx.focused_node_id, ctx.focused_node_branch_id) : null;
  const focused = focusedKey ? resolve(focusedKey) : undefined;
  const pinned = [...new Set(ctx.pinned_node_ids.map(cleanId))]
    .filter((id) => id !== focusedKey)
    .map(resolve)
    .filter((n): n is CanvasNode => Boolean(n));
  const count = (status: string) => visible.filter((n) => n.status === status).length;

  const availableViews =
    ctx.available_views && ctx.available_views.length > 0 ? ctx.available_views : null;
  const viewLine =
    ctx.active_view || availableViews
      ? `View: ${quoteVaultText(ctx.active_view || "3d")} (available: ${(availableViews ?? ["2d", "3d"]).map((v) => quoteVaultText(v)).join(", ")})`
      : "";

  const scopeLine =
    ctx.canvas_scope === "file"
      ? `Scope: current document (${quoteVaultText(ctx.focused_canvas_doc || ctx.active_file_path)})`
      : ctx.canvas_scope === "project"
        ? "Scope: all documents"
        : "";

  const lines = [
    `Project: ${quoteVaultText(ctx.project_name)} (${ctx.project_id}, mode ${ctx.project_mode})`,
    branch === "main"
      ? "Branch: main"
      : `Branch: ${branch} (what-if scenario sandbox: steps persist in .keystave/what-if/*.md and replay into SQLite; mainline documents are read-only here)`,
    ctx.comparison_branch_ids?.length ? `Compare branches: ${ctx.comparison_branch_ids.join(", ")}` : "",
    `Time slice: ${ctx.scrubber_timestamp ?? "live"}`,
    `Active doc: ${ctx.active_file_path}`,
    ...(ctx.referenced_documents ?? []).map(path => `Referenced doc: ${path}`),
    scopeLine,
    viewLine,
    ctx.highlighted_entity ? `Highlighted entity: @${quoteVaultText(ctx.highlighted_entity)}` : "",
    ...(ctx.referenced_entities ?? []).map(entity => `Referenced entity: @${entity}`),
    focused ? `Focused node: ${describeNode(focused)}` : "",
    ...pinned.map((n) => `Pinned: ${describeNode(n)}`),
    `Graph: ${visible.length} nodes (${count("active")} active, ${count("stale")} stale, ${count("falsified")} falsified), ${edges.length} edges`,
  ].filter(Boolean).map(line => line.replace(/[\r\n]/g, " ").replace(/</g, "‹").replace(/>/g, "›"));
  return `<keystave_context>\n${lines.join("\n")}\n</keystave_context>`;
}

export function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

function estimateMessageTokens(message: TranscriptMessage): number {
  const content = message.content;
  return MESSAGE_OVERHEAD_TOKENS + estimateTokens(typeof content === "string" ? content : JSON.stringify(content ?? ""));
}

/** System messages count as zero: they are never cut, so they never decide a cut. */
export function estimateMessagesTokens(messages: TranscriptMessage[]): number {
  return messages.reduce((sum, m) => sum + (m.role === "system" ? 0 : estimateMessageTokens(m)), 0);
}

/** Room for the request: the window minus a reply reserve, and the recent part kept verbatim. */
export function contextBudget(contextWindow: number): { budget: number; keepRecent: number } {
  const reserve = Math.min(MAX_RESERVE_TOKENS, Math.floor(contextWindow / 4));
  const budget = contextWindow - reserve;
  return { budget, keepRecent: Math.min(MAX_KEEP_RECENT_TOKENS, Math.floor(budget / 2)) };
}

const lastUserIndex = (messages: TranscriptMessage[]) => messages.map((m) => m.role).lastIndexOf("user");

/** Trims tool output of earlier turns; the current turn's results stay whole. */
export function truncateOldToolResults(messages: TranscriptMessage[]): TranscriptMessage[] {
  const current = lastUserIndex(messages);
  return messages.map((m, i) => {
    if (m.role !== "toolResult" || i > current || !Array.isArray(m.content)) return m;
    const text = m.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
    if (text.length <= TOOL_RESULT_KEEP_CHARS) return m;
    const trimmed = `${text.slice(0, TOOL_RESULT_KEEP_CHARS)}…[truncated ${text.length - TOOL_RESULT_KEEP_CHARS} characters; call the tool again for the full result]`;
    return { ...m, content: [{ type: "text", text: trimmed }] };
  });
}

/**
 * Index of the user message that starts the kept tail: the nearest user turn at or before the
 * largest suffix that fits `keepRecent`, so a tool call is never split from its result. -1 when
 * nothing but system messages would be cut.
 */
export function findCompactionCut(messages: TranscriptMessage[], keepRecent: number): number {
  let start = messages.length;
  let tail = 0;
  while (start > 0) {
    const m = messages[start - 1];
    const tokens = m.role === "system" ? 0 : estimateMessageTokens(m);
    if (tail + tokens > keepRecent) break;
    tail += tokens;
    start--;
  }
  for (let i = Math.min(start, messages.length - 1); i >= 0; i--) {
    if (messages[i].role !== "user") continue;
    return messages.slice(0, i).some((m) => m.role !== "system") ? i : -1;
  }
  return -1;
}

/** Replaces the messages before `cut` with one user message holding the summary (or a gap note). */
export function applySummary(
  messages: TranscriptMessage[],
  cut: number,
  summary: string | null,
): TranscriptMessage[] {
  const older = messages.slice(0, cut);
  const dropped = older.filter((m) => m.role !== "system").length;
  const note = summary
    ? `[Summary of the earlier conversation]\n${summary}`
    : `[${dropped} earlier messages were left out to fit the context window.]`;
  return [
    ...older.filter((m) => m.role === "system"),
    { role: "user", content: note, timestamp: Date.now() },
    ...messages.slice(cut),
  ];
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
}

/** Plain-text transcript for the summarizing request. */
export function renderTranscriptForSummary(messages: TranscriptMessage[]): string {
  const clip = (text: string) =>
    text.length > SUMMARY_LINE_CHARS ? `${text.slice(0, SUMMARY_LINE_CHARS)}…` : text;
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") lines.push(`User: ${clip(textOf(m.content))}`);
    else if (m.role === "toolResult") lines.push(`Tool ${String(m.toolName ?? "")}: ${clip(textOf(m.content))}`);
    else if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const block of m.content as any[]) {
        if (block?.type === "text" && block.text) lines.push(`Assistant: ${clip(block.text)}`);
        else if (block?.type === "toolCall") {
          lines.push(`Assistant called ${block.name}(${JSON.stringify(block.arguments ?? {})})`);
        }
      }
    }
  }
  return lines.join("\n");
}

/**
 * What a saved transcript keeps: no system messages (a restore uses the current prompt and
 * tools), no tool `details` (UI-only payloads), and at most `maxMessages`, starting on a user turn.
 */
export function prepareTranscriptForSave(messages: TranscriptMessage[], maxMessages: number): TranscriptMessage[] {
  const kept = messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      if (m.role !== "toolResult" || !("details" in m)) return m;
      const { details: _details, ...rest } = m;
      return rest;
    });
  if (kept.length <= maxMessages) return kept;
  let start = kept.length - maxMessages;
  while (start < kept.length && kept[start].role !== "user") start++;
  // Never turn one oversized tool loop into an empty save (a reset on disk).
  if (start === kept.length) {
    while (start > 0 && kept[start - 1].role !== "user") start--;
    start = Math.max(start - 1, 0);
  }
  return kept.slice(start);
}
