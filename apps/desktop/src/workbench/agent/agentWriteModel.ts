// What the assistant writes and reports from the HUD: payloads and the ids the host actually
// wrote, never a sample id or a placeholder that names no node ([PIT-37]).
import type { LangCode } from "../core/types.ts";

/** Node ids (without `#`) in `after` that were not in `beforeIds`, once each, in scene order. */
export function addedNodeIds(
  beforeIds: ReadonlySet<string>,
  after: readonly { node_id: string }[],
): string[] {
  const added: string[] = [];
  for (const n of after) {
    const id = n.node_id.replace(/^#/, "");
    if (!beforeIds.has(id) && !added.includes(id)) added.push(id);
  }
  return added;
}

/** The principle a `distill_principle` mutation names (`Distilled principle #<id> (<title>)`), else `null`. */
export function distilledPrincipleId(summary: string | undefined): string | null {
  const match = summary?.match(/^Distilled principle #(\S+)/);
  return match ? `#${match[1]}` : null;
}

export interface AgentNoteSourceInput {
  /** The discussed question (the follow-up's value). */
  topic: string;
  /** Plain text of the last assistant reply, else the topic. */
  reply: string;
  lang: LangCode;
  /** The local date, `YYYY-MM-DD`. */
  today: string;
  /** A short suffix that keeps two notes saved the same day apart. */
  stamp: string;
  /** The case open in the editor, if one is. */
  openCaseId?: string;
}

/**
 * The `create_source_file` payload of 保存为随写素材 (Save as Note). It links the open case when
 * there is one and otherwise names none, leaving the choice to the host.
 */
export function buildAgentNoteSource(input: AgentNoteSourceInput): {
  source_id: string;
  title: string;
  content: string;
  linked_case_id?: string;
} {
  const title =
    input.lang === "zh"
      ? `助理对话随写落档 · ${input.topic.slice(0, 18)}`
      : `Agent Discussion Note · ${input.topic.slice(0, 22)}`;
  const content = `## 讨论摘录 (${input.today})\n\n- **议题**：${input.topic}\n- **要点记录**：${input.reply.slice(0, 320)}\n`;
  return {
    source_id: `${input.today}-agent-note-${input.stamp}`,
    title,
    content,
    ...(input.openCaseId ? { linked_case_id: input.openCaseId } : {}),
  };
}
