// What a gated assistant tool call would do, in the user's words, for the confirmation card.
import { resolveNodeDisplayMeta } from "../core/dom.ts";
import { tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";

const DETAIL_CHARS = 600;

export interface AgentConfirmSummary {
  /** One line: the operation and its target. */
  title: string;
  /** What exactly would change (a diff, the nodes, the arguments), plain text. */
  detail: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const id = (v: unknown) => `#${str(v).replace(/^#/, "")}`;
const clip = (text: string) => (text.length > DETAIL_CHARS ? `${text.slice(0, DETAIL_CHARS)}…` : text);

function humanNodeTarget(raw: unknown, branch: string): { label: string; detail: string } {
  const ref = id(raw);
  const meta = resolveNodeDisplayMeta(ref, { preferredBranchId: branch, maxChars: 16 });
  if (!meta.exists || meta.branchId !== branch) return { label: ref, detail: "" };
  const label = wb.currentLang === "zh" ? `「${meta.summary}」` : `"${meta.summary}"`;
  const detail = meta.fullContent ? `${meta.idLabel} ${meta.fullContent}` : meta.idLabel;
  return { label, detail: clip(detail) };
}

export function summarizeToolCall(tool: string, args: Record<string, unknown>, activeBranch: string): AgentConfirmSummary {
  // Only the branch-management tool accepts an independent target branch.
  const branch = tool === "keystave_manage_what_if" ? str(args.branch_id) || activeBranch : activeBranch;
  const fields = (...names: string[]) => names.filter((k) => args[k] !== undefined)
    .map((k) => `${k}: ${JSON.stringify(args[k])}`);
  switch (tool) {
    case "keystave_edit_document":
      return {
        title: tf("agent.confirmEdit", { path: str(args.path) }),
        detail: [...fields("replace_all"), `- ${args.old_text}\n+ ${args.new_text}`].join("\n"),
      };
    case "keystave_upsert": {
      const nodes = Array.isArray(args.nodes) ? (args.nodes as Array<Record<string, unknown>>) : [];
      const target = branch !== "main" ? branch : str(args.case_id) || "—";
      return {
        title: tf("agent.confirmUpsert", { n: nodes.length || 1, target }),
        detail: [
          ...fields("section_heading"),
          ...(branch !== "main" ? fields("case_id") : []),
          nodes.length
            ? nodes
                .map((n) => {
                  const kindPart = `[${str(n.kind) || str(n.node_type)}]`;
                  const idPart = n.id ? ` ${id(n.id)}` : "";
                  const { id: _id, kind: _kind, node_type: _alias, content: _text, ...metadata } = n;
                  const fields = Object.entries(metadata).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`);
                  return [`+ ${kindPart}${idPart} ${str(n.content)}`.trimEnd(), ...fields].join("\n");
                })
                .join("\n")
            : str(args.raw_text),
        ].join("\n"),
      };
    }
    case "keystave_invalidate": {
      const target = humanNodeTarget(args.target_node_id, branch);
      return {
        title: tf("agent.confirmInvalidate", { id: target.label }),
        detail: [branch, target.detail, ...fields("case_id", "falsified_by_node_id", "invalidated_at")].filter(Boolean).join("\n"),
      };
    }
    case "keystave_branch_what_if":
      return {
        title: tf("agent.confirmBranch", { branch: `what-if/${str(args.branch_slug).replace(/^what-if\//, "")}` }),
        detail: [...fields("title", "pivot_node_id", "initial_relation"), str(args.hypothesis), str(args.decision_content)].join("\n"),
      };
    case "keystave_distill_principle":
      return {
        title: tf("agent.confirmPrinciple", { title: str(args.title) }),
        detail: [str(args.content), ...fields("derived_from")].join("\n"),
      };
    case "keystave_capture_note":
      return { title: tf("organize.confirmCapture", {}), detail: String(args.raw_text ?? "") };
    case "keystave_create_document":
      return {
        title: tf(args.kind === "source" ? "agent.confirmCreateSource" : "agent.confirmCreateCase", { id: str(args.id) }),
        detail: str(args.title),
      };
    case "keystave_extract_source":
      return {
        title: tf("agent.confirmExtract", { source: str(args.source_path), case: str(args.target_case_id) }),
        detail: [str(args.line_range), str(args.excerpt)].filter(Boolean).join("\n"),
      };
    case "keystave_manage_what_if":
      if (args.action === "delete_step") {
        const target = humanNodeTarget(args.node_id, branch);
        return { title: tf("agent.confirmDeleteStep", { id: target.label, branch }), detail: target.detail };
      }
      if (args.action === "promote") return { title: tf("agent.confirmPromote", { branch }), detail: str(args.case_id) };
      return { title: tf("agent.confirmDiscard", { branch }), detail: "" };
    case "keystave_undo": {
      const mutation = wb.SNAP?.overview?.recent_mutations?.find((m) => m.mutation_id === str(args.mutation_id));
      return {
        title: tf("agent.confirmUndo", { id: str(args.mutation_id) }),
        detail: mutation ? [mutation.file_path, mutation.summary].join("\n") : "",
      };
    }
    default:
      return { title: tf("agent.confirmTool", { tool }), detail: clip(JSON.stringify(args)) };
  }
}
