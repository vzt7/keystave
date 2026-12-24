import { shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import { isLocalBranchStep, nodeDocumentPath } from "../core/canvasScope.ts";
import { dialogStore, type McpSelectionPreview } from "../core/dialogStore.ts";
import { findSceneNode, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { branchGeneration, matchesScope, projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { isNodeKnownAsOf } from "./asOfTime.ts";
import { selectionNodeRef } from "./nodeIdentity.ts";
import { findSelectedCanvasNode } from "./selection.ts";

const MAX_CASE_IDS_PER_RECALL = 128; // graph/recall.rs

export function mcpProjectScopeConflict() {
  const scope = wb.SNAP?.system_tray?.mcp_project_scope ?? wb.systemTrayUiState.mcpProjectScope;
  return !!scope && scope !== "all" && scope !== wb.SNAP?.active_project_id;
}

/** Only a reference list and the corresponding read arguments leave the app.
 * Never serialize the snapshot, a local project root, message drafts or node prose. */
export function captureMcpSelection(): McpSelectionPreview | null {
  const snap = wb.SNAP;
  if (!snap?.active_project_id || snap.has_active_project === false || !wb.selectedNodeIds.size) return null;
  const scope = projectScope(snap);
  const { project_id, branch_id: active_branch_id } = scope;
  // These project aliases trigger cross-project reads on unrestricted MCP servers.
  if (project_id === "all" || project_id === "*") return null;
  const day = wb.pendingScrubberTimestamp !== undefined ? wb.pendingScrubberTimestamp : snap.scrubber_timestamp ?? null;
  const selection = [];
  const byBranch = new Map<string, { cases: Set<string>; principles: boolean }>();
  for (const key of wb.selectedNodeIds) {
    const node = findSelectedCanvasNode(key, snap);
    const { nodeId: node_id, branchId: branch_id } = selectionNodeRef(key);
    if (!node || !isNodeKnownAsOf(node, day) ||
      !shouldShowNodeInBranchView(branch_id, active_branch_id, wb.showAllWhatIfBranches)) return null;
    const path = isLocalBranchStep(node) ? branch_id + ".md" : nodeDocumentPath(node);
    if (!/^(?:cases|principles|what-if)\//.test(path) || path.includes("\\") ||
      path.split("/").some(part => !part || part === "." || part === "..")) return null;

    // An inherited node still belongs to the original Markdown file. Its simulated
    // status, however, is read on the active branch unless we are comparing views.
    let target = branch_id;
    if (branch_id === "main" && active_branch_id !== "main" && !wb.showAllWhatIfBranches) {
      const overlay = findSceneNode(snap.scene.nodes, node_id, active_branch_id, active_branch_id, "inspector");
      if (overlay?.branch_id === active_branch_id && !overlay.is_branch_step) target = active_branch_id;
    }
    selection.push({ node_id, branch_id, path, ...(target !== branch_id && { recall_branch_id: target }) });
    const group = byBranch.get(target) ?? { cases: new Set<string>(), principles: false };
    if (node.tier === "principle" || path.startsWith("principles/")) group.principles = true;
    else group.cases.add(node.case_id);
    byBranch.set(target, group);
  }

  const project = { project_id, switch_project: false };
  const keystave_recall = [];
  for (const [branch_id, { cases, principles }] of byBranch) {
    const args = { ...project, branch_id, ...(day && { as_of_time: day }) };
    const ids = [...cases];
    for (let i = 0; i < ids.length; i += MAX_CASE_IDS_PER_RECALL) {
      keystave_recall.push({ ...args, case_ids: ids.slice(i, i + MAX_CASE_IDS_PER_RECALL) });
    }
    // A case filter excludes principle seeds. Their own files can also have
    // the same document ID as a case in another tier.
    if (principles) keystave_recall.push({ ...args, include_principles: true });
  }
  const generations = JSON.stringify([active_branch_id, ...byBranch.keys()].map(id => branchGeneration(snap, id)));
  const text = JSON.stringify({
    ...project, active_branch_id, as_of_time: day, selection,
    instructions: t("canvas.mcpReadInstructions"), keystave_recall,
  }, null, 2);
  return { scope, generations, day, count: selection.length, text };
}

export function isMcpSelectionCurrent(preview: McpSelectionPreview) {
  if (!matchesScope(preview.scope, wb.SNAP)) return false;
  const next = captureMcpSelection();
  return next?.text === preview.text && next.generations === preview.generations;
}

export function openMcpSelection() {
  const mcpSelection = captureMcpSelection();
  if (mcpSelection) dialogStore.setState({ mcpSelection });
  else showToast(t("canvas.mcpSelectionChanged"), "MCP");
}
