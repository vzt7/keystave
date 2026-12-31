// Restored agent transcripts → chat feed messages.
//
// A saved transcript holds pi messages, not the feed's cards and follow-ups, so a restored turn
// shows its question, the final reply (Markdown), thinking, tool traces and any error.
import { escapeHtml, nowTimeHHMMSS } from "../core/dom.ts";
import { tf } from "../core/i18n.ts";
import type { AgentChatMessage, AgentToolTrace } from "./agentTypes.ts";

type TranscriptMessage = { role: string; content?: unknown; [key: string]: unknown };

const TRACE_CHARS = 80;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
}

const clip = (text: string) => (text.length > TRACE_CHARS ? `${text.slice(0, TRACE_CHARS)}…` : text);

function timeOf(message: TranscriptMessage): string {
  return typeof message.timestamp === "number" ? new Date(message.timestamp).toTimeString().slice(0, 8) : "";
}

/** One agent message summing up a turn's assistant and tool messages; null when it left nothing. */
function agentMessageForTurn(turn: TranscriptMessage[], id: string): AgentChatMessage | null {
  const results = new Map(
    turn.filter((m) => m.role === "toolResult").map((m) => [String(m.toolCallId), textOf(m.content)]),
  );
  const assistants = turn.filter((m) => m.role === "assistant");
  const trace: AgentToolTrace[] = [];
  let markdown = "";
  let thinking = "";
  for (const m of assistants) {
    const blocks = Array.isArray(m.content) ? (m.content as any[]) : [];
    const text = typeof m.content === "string"
      ? m.content : blocks.filter((b) => b?.type === "text").map((b) => b.text).join("");
    const thought = blocks.filter((b) => b?.type === "thinking").map((b) => b.thinking).join("\n");
    if (text) markdown = text;
    if (thought) thinking = thought;
    for (const call of blocks.filter((b) => b?.type === "toolCall")) {
      const result = results.get(String(call.id));
      trace.push({
        tool: String(call.name),
        detail: clip(JSON.stringify(call.arguments ?? {})),
        result: result === undefined ? "—" : clip(result.split("\n")[0]),
      });
    }
  }
  const last = assistants.at(-1);
  if (!last) return null;
  const failed = last.stopReason === "error" || last.stopReason === "aborted";
  return {
    id,
    role: "agent",
    timestamp: timeOf(last),
    htmlBody: "",
    markdownBody: markdown,
    errorText: failed ? String(last.errorMessage || last.stopReason) : undefined,
    thinkingText: thinking || undefined,
    trace: trace.length > 0 ? trace : undefined,
    traceSummary: trace.length > 0 ? trace.map((t) => t.tool).join(" → ") : undefined,
    providerUsed: typeof last.provider === "string" ? last.provider : undefined,
    modelUsed: typeof last.model === "string" ? last.model : undefined,
  };
}

export function buildFeedFromTranscript(messages: TranscriptMessage[]): AgentChatMessage[] {
  const feed: AgentChatMessage[] = [];
  let turn: TranscriptMessage[] = [];
  const closeTurn = () => {
    const msg = agentMessageForTurn(turn, `restored-${feed.length}`);
    if (msg) feed.push(msg);
    turn = [];
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role !== "user") {
      turn.push(m);
      continue;
    }
    closeTurn();
    feed.push({
      id: `restored-${feed.length}`,
      role: "user",
      timestamp: timeOf(m),
      userText: textOf(m.content),
      htmlBody: `<p>${escapeHtml(textOf(m.content))}</p>`,
    });
  }
  closeTurn();
  return feed;
}

/**
 * The line shown where the conversation switches branch. Each branch keeps its own conversation
 * (and the assistant its own memory), so the notice says which one continues and what it means.
 */
export function branchSwitchNotice(from: string, to: string, forkedFromMain: boolean): AgentChatMessage {
  const key =
    to === "main"
      ? "agent.branchNoticeMain"
      : forkedFromMain
        ? "agent.branchNoticeFork"
        : "agent.branchNoticeReturn";
  return {
    id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    role: "agent",
    kind: "notice",
    timestamp: nowTimeHHMMSS(),
    htmlBody: escapeHtml(tf(key, { from, branch: to })),
  };
}
