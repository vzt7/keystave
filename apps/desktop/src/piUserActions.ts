// The rest of what a user can do in the workbench, as assistant tools.
//
// Each tool calls the same workbench operation the HUD uses (`navigate` runs the HUD's own
// focus / scrub / branch / open handlers; `runCommand` sends a workbench IPC command), so the
// assistant's actions look and undo exactly like the user's. Whether a call runs, asks first or is
// refused is decided by the permission gate (`piAgentPermissions.ts`) before it gets here.
// Settings, keys, projects and app modes are deliberately not tools.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type, type Static } from "typebox";

export type NavigateAction =
  | "open_document"
  | "focus_node"
  | "set_time_slice"
  | "highlight_entity"
  | "switch_branch"
  | "set_view";

/** void is the original adapter contract for a completed navigation. */
export type NavigationOutcome = void | "suggested" | "interrupted";

export interface UserActionDeps {
  navigate: (action: NavigateAction, value: string) => Promise<NavigationOutcome>;
  runCommand: (command: string, payload: Record<string, unknown>) => Promise<unknown>;
  activeBranch: () => string;
}

const cleanId = (id: string) => id.trim().replace(/^#/, "");
const done = (text: string, details: Record<string, unknown>): AgentToolResult<any> => ({
  content: [{ type: "text", text }],
  details,
});

const NavigateParamsSchema = Type.Object({
  action: Type.Union(
    [
      Type.Literal("open_document"),
      Type.Literal("focus_node"),
      Type.Literal("set_time_slice"),
      Type.Literal("highlight_entity"),
      Type.Literal("switch_branch"),
      Type.Literal("set_view"),
    ],
    { description: "What to show" },
  ),
  value: Type.String({
    description:
      "open_document: cases/<id>.md; focus_node: #node-id; set_time_slice: YYYY-MM-DD or LIVE; highlight_entity: @name; switch_branch: main or what-if/<slug>; set_view: 2d, 3d, or a view id listed in <keystave_context>",
  }),
});

const CreateDocumentParamsSchema = Type.Object({
  kind: Type.Union([Type.Literal("case"), Type.Literal("source")], {
    description: "case: a structured causal case (cases/); source: a free-form note (sources/)",
  }),
  id: Type.String({ description: "File slug, e.g. 2026-07-supplier-review" }),
  title: Type.String({ description: "Document title" }),
});

const ExtractSourceParamsSchema = Type.Object({
  source_path: Type.String({ description: "sources/<id>.md to extract from" }),
  target_case_id: Type.String({ description: "Case that receives the extracted node (cites the source)" }),
  excerpt: Type.Optional(Type.String({ description: "Exact passage to extract, defaults to the first two body lines" })),
  line_range: Type.Optional(Type.String({ description: "One-based source lines, e.g. L4 or L4-L8. Include when selecting a specific occurrence." })),
});

const ManageWhatIfParamsSchema = Type.Object({
  action: Type.Union([Type.Literal("delete_step"), Type.Literal("promote"), Type.Literal("discard")], {
    description:
      "delete_step: remove one sandbox step; promote: write the branch into the mainline documents; discard: delete the branch",
  }),
  branch_id: Type.Optional(Type.String({ description: "what-if/<slug>; defaults to the active branch" })),
  node_id: Type.Optional(Type.String({ description: "delete_step: the step's #id" })),
  case_id: Type.Optional(Type.String({ description: "promote: target case, if the branch spans several" })),
});

const UndoParamsSchema = Type.Object({
  mutation_id: Type.String({ description: "The change to revert (a write result's mutation id, or from keystave_overview)" }),
});

export function buildUserActionTools(deps: UserActionDeps): AgentTool<any, any>[] {
  const navigateTool: AgentTool<typeof NavigateParamsSchema, any> = {
    name: "keystave_navigate",
    label: "Show something in the workbench",
    description:
      "Changes what the user sees, as if they clicked it: open a document, focus a node on the canvas, move the time slice, highlight an @entity thread, switch branch, or switch view (2D / 3D / plugin view id). Use it to show what you are talking about.",
    parameters: NavigateParamsSchema,
    execute: async (_id, params) => {
      const value = params.value.trim();
      const outcome = await deps.navigate(params.action, value);
      if (outcome) {
        return done(
          `The user controls the canvas. Navigation was ${outcome === "suggested" ? "offered as a reference only" : "interrupted"}. Do not retry or claim the view moved. Continue the answer with references.`,
          {
            kind: "navigate", traceDetail: `${params.action} ${value}`, traceResult: outcome,
            suggestion: { action: params.action, value },
          },
        );
      }
      return done(`Showing ${params.action.replace(/_/g, " ")}: ${params.value}.`, {
        kind: "navigate",
        traceDetail: `${params.action} ${params.value}`,
        traceResult: "shown",
      });
    },
  };

  const createDocumentTool: AgentTool<typeof CreateDocumentParamsSchema, any> = {
    name: "keystave_create_document",
    label: "Create a document",
    description: "Creates an empty case (cases/<id>.md) or source note (sources/<id>.md) in the active project.",
    parameters: CreateDocumentParamsSchema,
    execute: async (_id, params) => {
      if (deps.activeBranch() !== "main") {
        throw new Error("Creating a document writes to main. Switch to main before creating a document.");
      }
      const id = params.id.trim();
      const isCase = params.kind === "case";
      const receipt = (isCase
        ? await deps.runCommand("create_markdown_file", { case_id: id, title: params.title })
        : await deps.runCommand("create_source_file", { source_id: id, title: params.title })
      ) as { file_path?: unknown; mutation_id?: unknown; branch_id?: unknown } | null;
      const path = receipt?.file_path;
      if (typeof path !== "string" || !path.startsWith(isCase ? "cases/" : "sources/") ||
          receipt?.branch_id !== "main" || typeof receipt.mutation_id !== "string" || !receipt.mutation_id.trim()) {
        throw new Error("Missing or invalid document creation receipt.");
      }
      return done(`Created ${path}.`, {
        kind: "write_diff",
        traceDetail: path,
        traceResult: "created",
        mutationId: receipt.mutation_id,
        filePath: path,
        diffCode: `+ ${path} — ${params.title}`,
      });
    },
  };

  const extractSourceTool: AgentTool<typeof ExtractSourceParamsSchema, any> = {
    name: "keystave_extract_source",
    label: "Extract a source note into a case",
    description:
      "Turns a source note (or one passage of it) into a structured node in a case, citing the source with @source.",
    parameters: ExtractSourceParamsSchema,
    execute: async (_id, params) => {
      if (deps.activeBranch() !== "main") {
        throw new Error("Source extraction writes a mainline case. Switch to main before extracting a source.");
      }
      if (!params.source_path.trim() || !params.target_case_id.trim()) {
        throw new Error("Name a source_path and target_case_id before extracting.");
      }
      await deps.runCommand("extract_from_source_to_case", {
        source_path: params.source_path,
        case_id: params.target_case_id,
        raw_excerpt: params.excerpt,
        ...(params.line_range !== undefined ? { line_range: params.line_range } : {}),
      });
      const path = `cases/${params.target_case_id}.md`;
      const source = params.source_path + (params.line_range ? "#" + params.line_range.replace(/^#/, "") : "");
      return done(`Extracted ${source} into ${path}.`, {
        kind: "write_diff",
        traceDetail: `${source} → ${path}`,
        traceResult: "extracted",
        filePath: path,
        diffCode: `+ @source: ${source}`,
      });
    },
  };

  const manageWhatIfTool: AgentTool<typeof ManageWhatIfParamsSchema, any> = {
    name: "keystave_manage_what_if",
    label: "Manage a what-if branch",
    description:
      "Deletes a sandbox step, promotes a branch into the mainline documents, or discards a branch. Deleting a step cannot be undone, while promoting and discarding can be undone from Mutation History; the user is asked first unless their settings say otherwise.",
    parameters: ManageWhatIfParamsSchema,
    execute: async (_id, params) => {
      const active = deps.activeBranch();
      const branch = params.branch_id ?? (active !== "main" ? active : "");
      if (!branch.startsWith("what-if/")) throw new Error("Pass branch_id: a what-if/<slug> branch.");
      if (params.action === "delete_step") {
        if (!params.node_id) throw new Error("Pass node_id: the sandbox step to delete.");
        await deps.runCommand("delete_what_if_node", { branch_id: branch, node_id: cleanId(params.node_id) });
      } else if (params.action === "promote") {
        await deps.runCommand("promote_what_if_branch", { via_agent: true, branch_id: branch, case_id: params.case_id });
      } else if (params.action === "discard") {
        await deps.runCommand("discard_what_if_branch", { branch_id: branch });
      } else {
        throw new Error("Unknown what-if action.");
      }
      const what =
        params.action === "delete_step"
          ? `Deleted step #${cleanId(params.node_id!)} from ${branch}.`
          : params.action === "promote"
            ? `Promoted ${branch} into the mainline documents.`
            : `Discarded ${branch}.`;
      return done(what, {
        kind: params.action === "promote" ? "write_diff" : "what_if_change",
        traceDetail: `${params.action} ${branch}`,
        traceResult: params.action,
        filePath: params.action === "promote" ? (params.case_id ? `cases/${params.case_id}.md` : branch) : undefined,
        diffCode: params.action === "promote" ? `+ ${branch} → main` : undefined,
      });
    },
  };

  const undoTool: AgentTool<typeof UndoParamsSchema, any> = {
    name: "keystave_undo",
    label: "Revert a recorded change",
    description: "Restores a document to how it was before a recorded change (mutation_log), like the undo button on a write card.",
    parameters: UndoParamsSchema,
    execute: async (_id, params) => {
      if (!params.mutation_id.trim()) throw new Error("Pass the mutation_id of the change to undo.");
      await deps.runCommand("undo_last_mutation", { via_agent: true, mutation_id: params.mutation_id.trim() });
      return done(`Reverted ${params.mutation_id}.`, {
        kind: "undo",
        traceDetail: params.mutation_id,
        traceResult: "reverted",
      });
    },
  };

  const captureParams = Type.Object({ raw_text: Type.String({ minLength: 1 }) }, { additionalProperties: false });
  const captureTool: AgentTool<typeof captureParams, any> = {
    name: "keystave_capture_note",
    label: "Save the user’s words",
    description: "Only when explicitly requested. Save one verbatim passage from the current user message to a new Markdown note. No summary or invented content. Returns its source path.",
    parameters: captureParams,
    execute: async (_id, params) => {
      if (deps.activeBranch() !== "main") throw new Error("Recording requires main.");
      const receipt = await deps.runCommand("capture_note", { raw_text: params.raw_text }) as
        { file_path?: string; mutation_id?: string; branch_id?: string } | null;
      if (receipt?.branch_id !== "main" || !receipt.file_path?.startsWith("sources/") || !receipt.mutation_id) {
        throw new Error("Missing note receipt.");
      }
      return done(`Saved verbatim to ${receipt.file_path}.`, {
        kind: "write_diff", traceDetail: receipt.file_path, traceResult: "saved", filePath: receipt.file_path,
        mutationId: receipt.mutation_id, diffCode: "+ " + params.raw_text,
      });
    },
  };

  return [navigateTool, captureTool, createDocumentTool, extractSourceTool, manageWhatIfTool, undoTool];
}

export type NavigateParams = Static<typeof NavigateParamsSchema>;
