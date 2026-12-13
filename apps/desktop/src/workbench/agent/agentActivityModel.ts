import { formatMutationDateTime, localDateString } from "../../lib/localDate.ts";

export type AgentActivityFilter = "all" | "external" | "local";
export type AgentActivitySourceKind = "external" | "builtin" | "local";
export type AgentActivityDocTier = "case" | "principle" | "source";

export interface ActivityMutationLike {
  mutation_id: string;
  case_id?: string;
  file_path: string;
  source_channel: string;
  summary: string;
  undone?: boolean;
  created_at: string;
}

const BUILTIN_AGENT_CHANNELS = new Set([
  "agent",
  "agent-assistant",
  "gui-agent-distill",
  "source-distiller",
  "gui-source-extract",
]);

/** Classifies a mutation `source_channel` into external MCP, built-in assistant, or local edits. */
export function classifyActivitySource(sourceChannel: string): {
  kind: AgentActivitySourceKind;
  clientName: string;
} {
  const raw = (sourceChannel || "").trim();
  const lower = raw.toLowerCase();
  if (lower.startsWith("mcp:")) {
    return { kind: "external", clientName: raw.slice(4).trim() || "MCP" };
  }
  if (lower === "mcp") {
    return { kind: "external", clientName: "MCP" };
  }
  if (BUILTIN_AGENT_CHANNELS.has(lower)) {
    return { kind: "builtin", clientName: "" };
  }
  return { kind: "local", clientName: "" };
}

/** Resolves the three-tier vault category (`case` | `principle` | `source`) from a relative path. */
export function resolveActivityDocTier(filePath: string): AgentActivityDocTier {
  const trimmed = (filePath || "").trim();
  if (trimmed.startsWith("sources/")) return "source";
  if (trimmed.startsWith("principles/")) return "principle";
  return "case";
}

/**
 * Converts a mutation timestamp to local clock labels: `HH:MM:SS` for today, `MM-DD HH:MM` for
 * earlier days, and full `YYYY-MM-DD HH:MM:SS` for tooltip inspection.
 */
export function formatActivityTimestamp(
  createdAt: string | null | undefined,
  nowDate: Date = new Date(),
): { shortLabel: string; fullLabel: string } {
  const fullLabel = formatMutationDateTime(createdAt);
  if (!fullLabel) {
    return { shortLabel: "LIVE", fullLabel: "" };
  }
  const today = localDateString(nowDate);
  if (fullLabel.startsWith(`${today} `)) {
    return { shortLabel: fullLabel.slice(11, 19), fullLabel };
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(fullLabel)) {
    return { shortLabel: fullLabel.slice(5, 16), fullLabel };
  }
  return { shortLabel: fullLabel, fullLabel };
}

/** Summarizes total, external MCP, and built-in/local counts across recent mutations. */
export function summarizeActivityCounts(mutations: readonly ActivityMutationLike[]): {
  total: number;
  external: number;
  local: number;
} {
  let external = 0;
  for (const m of mutations) {
    if (classifyActivitySource(m.source_channel).kind === "external") {
      external += 1;
    }
  }
  const total = mutations.length;
  return {
    total,
    external,
    local: total - external,
  };
}

/** Filters recent mutations according to the active Activity source filter tab. */
export function filterActivityMutations<T extends ActivityMutationLike>(
  mutations: readonly T[],
  filter: AgentActivityFilter,
): T[] {
  if (filter === "all") return mutations.slice();
  if (filter === "external") {
    return mutations.filter((m) => classifyActivitySource(m.source_channel).kind === "external");
  }
  return mutations.filter((m) => classifyActivitySource(m.source_channel).kind !== "external");
}

/** Extracts the first `#node-id` target mentioned in a mutation summary for quick canvas focus. */
export function extractActivityFocusNodeId(summary: string): string {
  const match = (summary || "").match(/#([a-z0-9_-]+)/i);
  return match ? match[1] : "";
}

/** Formats `[mcp] permission` as a compact status pill tone and localized label. */
export function resolveMcpPermissionBadge(
  permission: string | null | undefined,
  lang: "zh" | "en",
): { tone: "emerald" | "amber" | "muted"; label: string } | null {
  switch ((permission || "").trim()) {
    case "read_only":
      return {
        tone: "muted",
        label: lang === "zh" ? "MCP 只读" : "MCP read-only",
      };
    case "confirm_writes":
      return {
        tone: "amber",
        label: lang === "zh" ? "MCP 写入需确认" : "MCP confirm writes",
      };
    case "allow_writes":
      return {
        tone: "emerald",
        label: lang === "zh" ? "MCP 允许写入" : "MCP writes on",
      };
    default:
      return null;
  }
}
