// Agent panel types and slash commands.
import { Icons } from "../../icons.ts";

// ── Keystave AI Agent Panel (Docked in the Right Container: 文档 | 助理) ──
//
// Design (docs/modules/assistant.md):
// - Lives in the same fixed-width right container as the document drawer, so the canvas stays visible
//   and every reference click drives the canvas WITHOUT closing the conversation.
// - One composer: intent is detected automatically (ask vs. weave), with a non-blocking hint the user can flip.
// - Slash commands replace the old skill buttons; context chips (auto-following canvas selection) replace
//   the old context sidebar and map 1:1 to `keystave_recall` parameters.
// - Agent messages = collapsible tool trace + linked body + result card + ≤3 follow-ups.
// - External MCP writes go to the "Activity" sub-view (never interrupt the chat); MCP config lives in Settings.

export type RightPanelView = "doc" | "agent" | (string & {});
export type AgentPanelSubView = "chat" | "activity";
export type AgentIntent = "ask" | "weave";

export interface AgentActionChip {
  kind:
    | "focus_node"
    | "scrub_time"
    | "switch_branch"
    | "highlight_entity"
    | "open_doc"
    | "open_canvas"
    | "exec_weave"
    | "run_skill"
    | "confirm_onboard_execute"
    | "open_activity"
    | "save_to_source";
  label: string;
  value: string;
  extra?: string;
  accent?: "gold" | "emerald" | "indigo" | "rose";
}

export interface AgentToolTrace {
  tool: string;
  detail: string;
  result: string;
}

export interface AgentPrincipleDraft {
  title: string;
  content: string;
  sources: string[];
  candidates: Array<{ id: string; label: string; status: string }>;
}

export interface AgentResultCard {
  kind: "write" | "branch" | "principle_draft" | "principle_written";
  tone: "gold" | "emerald" | "rose" | "indigo";
  title: string;
  meta?: string;
  body?: string;
  code?: string;
  mutationId?: string;
  undone?: boolean;
  done?: boolean;
  draft?: AgentPrincipleDraft;
  branch?: { slug: string; pivot: string; hypothesis: string; decision: string };
}

/** A tool call that waited for the user's approval, and what they decided. */
export interface AgentConfirmCard {
  id: string;
  risk: "write" | "danger";
  title: string;
  detail: string;
  state: "pending" | "allowed" | "denied";
}

export interface AgentChatMessage {
  id: string;
  role: "agent" | "user";
  /** `notice`: a status line in the conversation (e.g. a branch switch), not a reply. */
  kind?: "notice";
  timestamp: string;
  /** Trusted HTML built by workbench code (every interpolated value escaped). */
  htmlBody: string;
  /** Model reply; when set it is rendered through `renderAgentMarkdown` instead of `htmlBody`. */
  markdownBody?: string;
  /** The reply is still streaming in. */
  streaming?: boolean;
  /** Why the turn failed or stopped, shown under any partial reply. */
  errorText?: string;
  /** Approvals asked during the turn (pending ones carry allow / decline buttons). */
  confirmations?: AgentConfirmCard[];
  thinkingText?: string;
  providerUsed?: string;
  modelUsed?: string;
  trace?: AgentToolTrace[];
  traceSummary?: string;
  traceMs?: number;
  card?: AgentResultCard;
  followUps?: AgentActionChip[];
  /** A user message: the context chips in the composer when it was sent. */
  context?: AgentContextItem[];
}

export interface AgentContextItem {
  key: string;
  kind: "project" | "doc" | "slice" | "branch" | "node" | "entity";
  value: string;
  label: string;
  removable: boolean;
  pinned?: boolean;
}

export interface AgentPopoverItem {
  key: string;
  icon: string;
  iconName?: keyof typeof Icons;
  avatarEntity?: string;
  label: string;
  desc: string;
  apply: () => void;
}

export interface AgentSlashCommand {
  id: "onboard" | "summary" | "stale" | "entity" | "whatif" | "distill" | "weave" | "extract" | "mode";
  aliases: string[];
  skill: string;
  icon: string;
  iconName: keyof typeof Icons;
}

export const AGENT_SLASH_COMMANDS: AgentSlashCommand[] = [
  { id: "onboard", aliases: ["梳理", "onboard", "digest"], skill: "onboard_project", icon: Icons.extractNodes, iconName: "extractNodes" },
  { id: "mode", aliases: ["场景", "mode", "词汇"], skill: "mode_design", icon: Icons.layers, iconName: "layers" },
  { id: "summary", aliases: ["总结", "summary", "audit"], skill: "audit_project", icon: Icons.activity, iconName: "activity" },
  { id: "stale", aliases: ["诊断", "stale", "diagnose"], skill: "inspect_stale", icon: Icons.search, iconName: "search" },
  { id: "entity", aliases: ["实体", "entity", "trace"], skill: "trace_entities", icon: Icons.users, iconName: "users" },
  { id: "whatif", aliases: ["推演", "whatif", "what-if"], skill: "propose_what_if", icon: Icons.gitBranch, iconName: "gitBranch" },
  { id: "distill", aliases: ["沉淀", "distill", "principle"], skill: "distill_principle", icon: Icons.scale, iconName: "scale" },
  { id: "extract", aliases: ["提炼", "extract", "source"], skill: "extract_source", icon: Icons.extractNodes, iconName: "extractNodes" },
  { id: "weave", aliases: ["织入", "weave"], skill: "weave", icon: Icons.edit, iconName: "edit" },
];
