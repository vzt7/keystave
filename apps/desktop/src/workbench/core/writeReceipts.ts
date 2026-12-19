// A snapshot can be newer than the command that returned it. Only the command's
// own receipt can identify a write or authorize an Undo button on its card.
import { t } from "./i18n.ts";
import { callIpcResult, type WorkbenchIpcPayloadMap } from "./ipc.ts";
import type { WorkbenchIpcResultMap } from "./ipcContracts.ts";
import { matchesScope, projectScope, type ProjectScope } from "./projectScope.ts";
import { wb } from "./state.ts";

type ReceiptCommand = "submit_cmd_k_dump" | "distill_principle" | "create_what_if_branch";

function hasId(value: unknown): value is string {
  return typeof value === "string" && value.replace(/^#/, "").trim().length > 0;
}

function hasIds(values: unknown): values is string[] {
  return Array.isArray(values) && values.length > 0 && values.every(hasId);
}

function validReceipt(command: ReceiptCommand, result: WorkbenchIpcResultMap[ReceiptCommand]): boolean {
  if (command === "create_what_if_branch") {
    return /^what-if\/.+/.test(result.branch_id) && "inserted_node_ids" in result &&
      hasIds(result.inserted_node_ids) && typeof result.pivot_node_id === "string";
  }
  if (result.branch_id !== "main" || !("mutation_id" in result) || !hasId(result.mutation_id)) return false;
  if (command === "distill_principle") {
    return "principle_id" in result && hasId(result.principle_id) &&
      result.file_path === "principles/core-principles.md";
  }
  return "upserted_node_ids" in result && hasIds(result.upserted_node_ids) &&
    hasId(result.case_id) && result.file_path === `cases/${result.case_id}.md`;
}

export async function callWriteWithReceipt<K extends ReceiptCommand>(
  command: K, payload: WorkbenchIpcPayloadMap[K], origin: ProjectScope = projectScope(wb.SNAP),
): Promise<WorkbenchIpcResultMap[K]> {
  if (!origin.project_id || !wb.SNAP?.active_branch_id || !matchesScope(origin, wb.SNAP)) {
    throw new Error(t("agent.writeUnconfirmed"));
  }
  const { error, result } = await callIpcResult(command, {
    ...payload,
    expected_project_id: origin.project_id,
    expected_branch_id: origin.branch_id,
  }, origin);
  if (error) throw new Error(error);
  const sameProject = wb.SNAP?.active_project_id === origin.project_id &&
    (wb.SNAP.active_project_root ?? "") === origin.project_root;
  if (!result || typeof result !== "object" ||
      result.project_id !== origin.project_id || !validReceipt(command, result) ||
      (command !== "distill_principle" && !sameProject)) {
    throw new Error(t("agent.writeUnconfirmed"));
  }
  return result;
}
