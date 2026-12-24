// What the built-in assistant may do without asking.
//
// Every tool call gets a risk from what it would do (its arguments included):
//   read   - looks at the vault (recall, read a document, audit, a draft or proposal card)
//   view   - changes what the workbench shows (open a document, focus a node, time slice, branch)
//   write  - changes content in a way `mutation_log` can undo, or inside a what-if sandbox
//   danger - deletes a sandbox step (cannot be undone) or mutates/discards/promotes branches or reverts recorded mutations (undoable in Mutation History): discard a branch, delete a sandbox
//            step, promote a branch into mainline documents, revert a recorded change
// The `[agent] permission` level (host `config.toml`, Settings › Models) maps each risk to
// allow / confirm / block. This is a safety net for model-driven actions, not a security boundary
// against the webview, which is the user's own interface.

export type AgentPermissionLevel = "read_only" | "confirm_writes" | "confirm_risky" | "autonomous";
export type ToolRisk = "read" | "view" | "write" | "danger";
export type ToolGate = "allow" | "confirm" | "block";

export const PERMISSION_LEVELS: AgentPermissionLevel[] = ["read_only", "confirm_writes", "confirm_risky", "autonomous"];
export const DEFAULT_PERMISSION: AgentPermissionLevel = "confirm_risky";

const READ_TOOLS = new Set([
  "keystave_recall",
  "keystave_overview",
  "keystave_list_sources",
  "keystave_read_document",
]);
const WRITE_TOOLS = new Set([
  "keystave_upsert",
  "keystave_edit_document",
  "keystave_create_document",
  "keystave_extract_source",
  "keystave_capture_note",
]);
const DANGER_TOOLS = new Set(["keystave_manage_what_if", "keystave_undo"]);

/**
 * Authoritative list of every built-in assistant tool name (used to prevent plugins from
 * shadowing built-in tools and checked against Rust MCP / `agent_tool_call` in unit tests).
 */
export const BUILTIN_AGENT_TOOL_NAMES: readonly string[] = [
  ...READ_TOOLS,
  ...WRITE_TOOLS,
  ...DANGER_TOOLS,
  "keystave_navigate",
  "keystave_invalidate",
  "keystave_branch_what_if",
  "keystave_distill_principle",
];

const GATES: Record<AgentPermissionLevel, Record<ToolRisk, ToolGate>> = {
  read_only: { read: "allow", view: "allow", write: "block", danger: "block" },
  confirm_writes: { read: "allow", view: "allow", write: "confirm", danger: "confirm" },
  confirm_risky: { read: "allow", view: "allow", write: "allow", danger: "confirm" },
  autonomous: { read: "allow", view: "allow", write: "allow", danger: "allow" },
};

export function normalizePermission(raw: string | null | undefined): AgentPermissionLevel {
  return PERMISSION_LEVELS.find((level) => level === raw) ?? DEFAULT_PERMISSION;
}

export function classifyToolCall(
  name: string,
  args: Record<string, unknown>,
  declaredRisk?: ToolRisk,
): ToolRisk {
  if (READ_TOOLS.has(name)) return "read";
  if (name === "keystave_navigate") return "view";
  // This private tool is available only to a leased organizer job, never to chat.
  if (name === "keystave_organize_source") return "write";
  if (WRITE_TOOLS.has(name)) return "write";
  if (DANGER_TOOLS.has(name)) return "danger";
  if (name === "keystave_invalidate") return args.apply === true ? "write" : "read";
  if (name === "keystave_branch_what_if") return args.auto_execute === true ? "write" : "read";
  if (name === "keystave_distill_principle") return args.commit_immediately === true ? "write" : "read";
  if (
    declaredRisk === "read" ||
    declaredRisk === "view" ||
    declaredRisk === "write" ||
    declaredRisk === "danger"
  ) {
    return declaredRisk;
  }
  // Any undeclared plugin tool or future uncategorized write defaults to write.
  return "write";
}

export function gateFor(level: AgentPermissionLevel, risk: ToolRisk): ToolGate {
  return GATES[level][risk];
}

const LEVEL_NOTES: Record<AgentPermissionLevel, string> = {
  read_only: "you may read and navigate; every write is refused, so describe changes for the user to make",
  confirm_writes: "every write waits for the user's approval",
  confirm_risky: "reversible writes run directly; irreversible or wide-reaching operations wait for the user's approval",
  autonomous: "every operation runs without asking",
};

/** One line for the system prompt, so the model knows what to expect before it acts. */
export function describePermission(level: AgentPermissionLevel): string {
  return `Assistant permission level: ${level} (${LEVEL_NOTES[level]}). A declined or refused operation must not be retried.`;
}
