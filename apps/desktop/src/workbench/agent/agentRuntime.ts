// The pi-agent runtime instance and its workbench bridge.
import {
  KeystavePiAgentRuntime,
  type PiLlmApi,
  type PiLlmStreamOutcome,
  type PiSessionStore,
} from "../../piAgentRuntime.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { listAvailableCanvasViewsForAgent } from "../canvasView/viewHost.ts";
import { findSnapNode, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { hooks } from "../core/hooks.ts";
import {
  callDynamicIpcResult,
  callIpc,
  callIpcResult,
  getTauriChannelCtor,
  getTauriInvoke,
} from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { setSaveStatus } from "../editor/editorCore.ts";
import { computeAgentContextItems, ensureCanvasStageForAgentAction } from "./agentContext.ts";
import { addedNodeIds, distilledPrincipleId } from "./agentWriteModel.ts";

type RelayEvent = { kind: "data"; data: string } | { kind: "end" };

/**
 * Streams a BYOK request through the host relay (`byok_proxy_stream`). It resolves once the
 * channel's `end` arrives (the command's reply can overtake the last events), or right away when
 * the host returns a whole body; an abort cancels the host stream and rejects with `AbortError`.
 */
function relayLlmStream(
  api: PiLlmApi,
  body: unknown,
  onData: (data: string) => void,
  signal?: AbortSignal,
): Promise<PiLlmStreamOutcome> {
  const invoke = getTauriInvoke()!;
  const RelayChannel = getTauriChannelCtor()!;
  const requestId = `llm-${crypto.randomUUID()}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    let ended = false;
    let outcome: PiLlmStreamOutcome | null = null;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      finish();
    };
    const resolveWhenDrained = () => {
      if (outcome && (ended || outcome.body !== null)) settle(() => resolve(outcome!));
    };
    const onAbort = () => {
      void invoke("byok_proxy_cancel", { requestId }).catch(() => undefined);
      settle(() => reject(new DOMException("Aborted", "AbortError")));
    };
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const channel = new RelayChannel<RelayEvent>();
    channel.onmessage = (ev) => {
      if (settled) return;
      if (ev.kind === "data") {
        onData(ev.data);
      } else {
        ended = true;
        resolveWhenDrained();
      }
    };
    invoke("byok_proxy_stream", { api, body, requestId, onEvent: channel }).then(
      (res) => {
        outcome = res as PiLlmStreamOutcome;
        resolveWhenDrained();
      },
      (err) => settle(() => reject(err instanceof Error ? err : new Error(String(err)))),
    );
  });
}

let sessionSaveFailing = false;

/** Conversations live host-side (`agent_session_list` / `_load` / `_save` / `_delete`); failures toast. */
const sessionStore: PiSessionStore = {
  load: async (projectId, branchId, conversationId) => {
    try {
      return (await getTauriInvoke()!("agent_session_load", { projectId, branchId, conversationId })) as Awaited<
        ReturnType<PiSessionStore["load"]>
      >;
    } catch (err) {
      showToast(`${t("agent.sessionLoadFailed")} ${String(err)}`, "AGENT");
      return [];
    }
  },
  save: async (projectId, branchId, conversationId, messages, title) => {
    try {
      await getTauriInvoke()!("agent_session_save", { projectId, branchId, conversationId, title, messages });
      sessionSaveFailing = false;
    } catch (err) {
      if (!sessionSaveFailing) showToast(`${t("agent.sessionSaveFailed")} ${String(err)}`, "AGENT");
      sessionSaveFailing = true;
    }
  },
  list: async (projectId, branchId) => {
    try {
      const rows = (await getTauriInvoke()!("agent_session_list", { projectId, branchId })) as Array<{
        id: string;
        title: string;
        updated_at_ms: number;
      }>;
      return rows.map((r) => ({ id: r.id, title: r.title, updatedAtMs: r.updated_at_ms }));
    } catch (err) {
      showToast(`${t("agent.conversationListFailed")} ${String(err)}`, "AGENT");
      return [];
    }
  },
  remove: async (projectId, branchId, conversationId) => {
    await getTauriInvoke()!("agent_session_delete", { projectId, branchId, conversationId });
  },
};

// ── Pi Agent Runtime (`@earendil-works/pi-agent-core` + the Keystave tools, assistant.md §5) ──
export const piAgentRuntime = new KeystavePiAgentRuntime({
  // Inside the desktop shell the host attaches the BYOK key; the browser preview has no relay.
  relayLlmStream: getTauriInvoke() && getTauriChannelCtor() ? relayLlmStream : undefined,
  sessionStore: getTauriInvoke() ? sessionStore : undefined,
  // Host tools apply their snapshot like any IPC call, so the canvas and docs follow the edit.
  callTool: getTauriInvoke()
    ? async (tool, args) => {
        const { error, result } = await callIpcResult("agent_tool_call", { tool, arguments: args });
        if (error) throw new Error(error);
        return result;
      }
    : undefined,
  navigate: getTauriInvoke() ? (action, value) => hooks.runAgentNavigation(action, value) : undefined,
  runCommand: getTauriInvoke()
    ? async (command, payload) => {
        const { error } = await callDynamicIpcResult(command, payload);
        if (error) throw new Error(error);
      }
    : undefined,
  upsertWhatIfNode: getTauriInvoke()
    ? async (step) => {
        const { error } = await callIpcResult("upsert_what_if_node", { ...step });
        if (error) throw new Error(error);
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
      active_view: wb.activeCanvasViewId === "builtin" ? wb.activeViewMode : wb.activeCanvasViewId,
      available_views: listAvailableCanvasViewsForAgent(),
      nodes: (wb.SNAP?.scene.nodes ?? []).map((n) => ({
        node_id: n.node_id,
        branch_id: n.branch_id,
        case_id: n.case_id,
        tier: n.tier,
        kind: n.kind,
        class: n.class,
        maturity: n.maturity,
        rank: n.rank,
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
  executeUpsert: async (rawText: string, caseId?: string) => {
    setSaveStatus(t("top.syncing"), "syncing");
    const knownIds = new Set((wb.SNAP?.scene.nodes ?? []).map((n) => n.node_id.replace(/^#/, "")));
    const snap = await callIpc("submit_cmd_k_dump", {
      raw_text: rawText.trim(),
      ...(caseId?.trim() ? { case_id: caseId.trim() } : {}),
    });
    setSaveStatus(t("top.synced"), "synced");
    const latestMut = snap.overview.recent_mutations[0];
    // The host's summary names no node, so the new node is the one the scene did not have before.
    const newNodeId = addedNodeIds(knownIds, snap.scene.nodes).at(-1) ?? null;
    wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;
    const newNode = newNodeId ? findSnapNode(newNodeId) : undefined;
    return {
      node_id: newNodeId,
      kind: newNode?.kind ?? null,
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
    revealOnCanvas({
      kind: "whatIf",
      focus: {
        kind: "branch",
        branchId,
        pivotNodeId: params.pivot_node_id,
      },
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
    wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;
    return {
      principle_id: distilledPrincipleId(latestMut?.summary),
      title: params.title,
      content: params.content,
      derived_from: params.derived_from,
    };
  },
});
