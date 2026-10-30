// The pi-agent runtime instance and its workbench bridge.
import { KeystavePiAgentRuntime } from "../../piAgentRuntime.ts";
import { focusWhatIfScenarioOnCanvas } from "../canvas/cameraFocus.ts";
import { findSnapNode } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { setSaveStatus } from "../editor/editorCore.ts";
import { computeAgentContextItems, ensureCanvasStageForAgentAction } from "./agentContext.ts";

// ── Pi Agent Runtime (`@mariozechner/pi-agent-core` + 5 Bi-Temporal Causal Tools) ──
export const piAgentRuntime = new KeystavePiAgentRuntime({
  // Inside the desktop shell the host attaches the BYOK key; the browser preview has no relay.
  relayLlmRequest: getTauriInvoke()
    ? async (api, body) =>
        (await getTauriInvoke()!("byok_proxy_request", { api, body })) as {
          status: number;
          body: unknown;
        }
    : undefined,
  getVaultContext: () => {
    const activeProj =
      wb.SNAP?.projects.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP?.projects[0];
    const ctxItems = computeAgentContextItems();
    const ctxNodeId = ctxItems.find((c) => c.kind === "node")?.value ?? wb.focusedNodeId;
    const ctxEntity = ctxItems.find((c) => c.kind === "entity")?.value ?? wb.SNAP?.highlighted_entity ?? null;
    const ctxSlice = ctxItems.find((c) => c.kind === "slice")?.value ?? wb.SNAP?.scrubber_timestamp ?? null;
    const ctxBranch = ctxItems.find((c) => c.kind === "branch")?.value ?? wb.SNAP?.active_branch_id ?? "main";
    const entityNames = wb.SNAP?.entity_names ?? [];

    return {
      project_id: wb.SNAP?.active_project_id ?? "default",
      project_name: activeProj?.name ?? "Keystave Vault",
      project_mode: activeProj?.mode ?? "decision_os",
      active_file_path: wb.SNAP?.active_file_path ?? "cases/index.md",
      active_branch_id: ctxBranch,
      scrubber_timestamp: ctxSlice,
      highlighted_entity: ctxEntity,
      focused_node_id: ctxNodeId,
      pinned_node_ids: ctxItems.filter((c) => c.kind === "node").map((c) => c.value),
      nodes: (wb.SNAP?.scene.nodes ?? []).map((n) => ({
        node_id: n.node_id,
        branch_id: n.branch_id,
        case_id: n.case_id,
        layer: n.layer,
        node_type: n.node_type,
        status: n.status,
        event_time: n.event_time,
        recorded_at: n.recorded_at,
        invalidated_at: n.invalidated_at,
        content: n.content,
        entities: entityNames.filter((e) => n.content.includes(e)),
        sources: n.sources ?? [],
        line_number: n.line_number,
      })),
      edges: (wb.SNAP?.scene.edges ?? []).map((e) => ({
        source_id: e.source_id,
        target_id: e.target_id,
        branch_id: e.branch_id,
        polarity: e.polarity,
        relation: e.relation,
      })),
    };
  },
  executeUpsert: async (rawText: string) => {
    setSaveStatus(t("top.syncing"), "syncing");
    const snap = await callIpc("submit_cmd_k_dump", { raw_text: rawText.trim() });
    setSaveStatus(t("top.synced"), "synced");
    const latestMut = snap.overview.recent_mutations[0];
    const nodeMatch = latestMut?.summary.match(/#([a-z]+-\d+)/i);
    const newNodeId = nodeMatch ? nodeMatch[1] : "d-new";
    wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;
    const newNode = findSnapNode(newNodeId);
    return {
      node_id: newNodeId,
      node_type: newNode?.node_type ?? "decision",
      file_path: snap.active_file_path,
      markdown_line: `+ ${rawText.trim()}`,
      mutation_id: latestMut?.mutation_id,
    };
  },
  executeWhatIfBranch: async (params) => {
    const cleanSlug = params.branch_slug.replace(/^what-if\//i, "");
    const branchId = `what-if/${cleanSlug}`;
    ensureCanvasStageForAgentAction();
    wb.showAllWhatIfBranches = false;
    await callIpc("create_what_if_branch", {
      branch_slug: cleanSlug,
      pivot_node_id: params.pivot_node_id,
      title: params.title || cleanSlug,
      hypothesis: params.hypothesis,
      decision_content: params.decision_content,
    });
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    renderWhatIfBottomDock(true);
    focusWhatIfScenarioOnCanvas({
      kind: "branch",
      branchId,
      pivotNodeId: params.pivot_node_id,
    });
    return {
      branch_id: branchId,
      pivot_node_id: params.pivot_node_id,
      title: params.title,
      hypothesis: params.hypothesis,
      decision_content: params.decision_content,
    };
  },
  executeDistillPrinciple: async (params) => {
    const snap = await callIpc("distill_principle", {
      title: params.title,
      content: params.content,
      linked_nodes: params.derived_from,
    });
    const latestMut = snap.overview.recent_mutations[0];
    const prinMatch = latestMut?.summary.match(/#(prin-\d+)/);
    const newPrinId = prinMatch ? `#${prinMatch[1]}` : "#prin-new";
    wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;
    return {
      principle_id: newPrinId,
      title: params.title,
      content: params.content,
      derived_from: params.derived_from,
    };
  },
});
