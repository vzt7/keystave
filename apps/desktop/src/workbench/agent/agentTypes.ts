// Agent panel types and slash commands.
import type { NavigateAction } from "../../piUserActions.ts";
import { Icons } from "../../icons.ts";

// ── Keystave AI Agent Panel (Docked in the Right Container: 文档 | 助理) ──
//
// Design (docs/modules/assistant.md):
// - Lives in the same fixed-width right container as the document drawer, so the canvas stays visible
//   and every reference click drives the canvas WITHOUT closing the conversation.
// - Chat keeps an optional intent hint. Local capture has a separate input and never sends a chat.
// - Slash commands replace the old skill buttons; context chips (auto-following canvas selection) replace
//   the old context sidebar and map 1:1 to `keystave_recall` parameters.
// - Agent messages = collapsible tool trace + linked body + result card + ≤2 follow-ups.
// - External MCP write history lives in Left Sidebar History (`SidebarMutationsIsland.tsx`); MCP config lives in Settings.

export type RightPanelView = "doc" | "agent" | (string & {});
export type AgentIntent = "ask" | "weave";

export interface AgentActionChip {
  kind:
    | "focus_node"
    | "scrub_time"
    | "switch_branch"
    | "highlight_entity"
    | "open_doc"
    | "open_canvas"
    | "confirm_onboard_execute";
  label: string;
  value: string;
  /** Explicit scan selection for the extraction picker. A project-wide scan preselects nothing. */
  sources?: string[];
  extra?: string;
  accent?: "gold" | "emerald" | "indigo" | "rose";
  done?: boolean;
}

export interface AgentToolTrace {
  tool: string;
  detail: string;
  result: string;
  suggestion?: { action: NavigateAction; value: string };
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
  submitting?: boolean;
  draft?: AgentPrincipleDraft;
  branch?: {
    slug: string;
    title?: string;
    pivot: string;
    initialRelation?: "causes" | "falsifies" | "supersedes";
    hypothesis: string;
    decision: string;
  };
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
  /** The user message only, excluding reference chips, HTML and tool traces. */
  userText?: string;
  /** Model reply; when set it is rendered through `renderAgentMarkdown` instead of `htmlBody`. */
  markdownBody?: string;
  /** The reply is still streaming in. */
  streaming?: boolean;
  /** The user stopped this turn before it finished. */
  aborted?: boolean;
  /** Why the turn failed or stopped, shown under any partial reply. */
  errorText?: string;
  retry?: { n: number; total: number };
  /** Window-local receipt, never part of the model transcript. */
  savedNote?: { scope: string; path: string };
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
  branchId?: string;
  /** The displayed node status at send time, including historical projections. */
  status?: string;
  focused?: boolean;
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
  id: "onboard" | "extract" | "whatif" | "distill" | "mode";
  aliases: string[];
  skill: string;
  icon: string;
  iconName: keyof typeof Icons;
  takesArg?: boolean;
}

export const AGENT_SLASH_COMMANDS: AgentSlashCommand[] = [
  { id: "onboard", aliases: ["onboard", "digest", "梳理"], skill: "onboard_project", icon: Icons.extractNodes, iconName: "extractNodes" },
  { id: "extract", aliases: ["extract", "source", "提炼"], skill: "extract_source", icon: Icons.extractNodes, iconName: "extractNodes" },
  { id: "whatif", aliases: ["whatif", "what-if", "推演"], skill: "propose_what_if", icon: Icons.gitBranch, iconName: "gitBranch", takesArg: true },
  { id: "distill", aliases: ["distill", "principle", "沉淀"], skill: "distill_principle", icon: Icons.scale, iconName: "scale", takesArg: true },
  { id: "mode", aliases: ["mode", "场景", "词汇"], skill: "mode_design", icon: Icons.layers, iconName: "layers" },
];
