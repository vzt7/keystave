// What the assistant writes and reports from the HUD: payloads and the ids the host actually
// wrote, never a sample id or a placeholder that names no node ([PIT-37]).
import type { LangCode } from "../core/types.ts";
import type { WorkbenchIpcResultMap } from "../core/ipcContracts.ts";

/** Captures may append several nodes at once. Preserve the host's order for the card. */
export function captureExecution(receipt: WorkbenchIpcResultMap["submit_cmd_k_dump"], rawText: string) {
  const ids = receipt.upserted_node_ids.map((id) => id.replace(/^#/, ""));
  return {
    node_id: ids.at(-1) ?? null,
    node_ids: ids,
    kind: null,
    file_path: receipt.file_path,
    markdown_line: `+ ${rawText.trim()}`,
    mutation_id: receipt.mutation_id,
  };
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
      ? `助理对话记录：${input.topic.slice(0, 18)}`
      : `Agent Discussion: ${input.topic.slice(0, 22)}`;
  const content = `## 讨论摘录 (${input.today})\n\n- **议题**：${input.topic}\n- **要点记录**：${input.reply.slice(0, 320)}\n`;
  return {
    source_id: `${input.today}-agent-note-${input.stamp}`,
    title,
    content,
    ...(input.openCaseId ? { linked_case_id: input.openCaseId } : {}),
  };
}
