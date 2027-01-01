// The pi-agent runtime instance and its workbench bridge.
import {
  KeystavePiAgentRuntime,
  type PiSessionStore,
} from "../../piAgentRuntime.ts";
import { nodeSelectionKey } from "../canvas/nodeIdentity.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { listAvailableCanvasViewsForAgent } from "../canvasView/viewHost.ts";
import { resolveCurrentActiveCanvasDoc } from "../core/canvasScope.ts";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { hooks, installWorkbenchHooks } from "../core/hooks.ts";
import { branchGeneration } from "../core/projectScope.ts";
import {
  callDynamicIpcResult,
  callIpcResult,
  getTauriChannelCtor,
  getTauriInvoke,
} from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { callWriteWithReceipt } from "../core/writeReceipts.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { computeAgentContextItems, ensureCanvasStageForAgentAction } from "./agentContext.ts";
import { visitAgentTarget } from "./agentGuide.ts";
import { captureAgentGuideOrigin } from "./agentGuideOrigin.ts";
import { createTauriRelayLlmStream } from "./agentRelay.ts";
import { captureExecution } from "./agentWriteModel.ts";

const tauriInvoke = getTauriInvoke();
const tauriChannelCtor = getTauriChannelCtor();
const relayLlmStream =
  tauriInvoke && tauriChannelCtor
    ? createTauriRelayLlmStream(tauriInvoke, tauriChannelCtor)
    : undefined;

/** Conversations live host-side (`agent_session_list` / `_load` / `_save` / `_delete`); failures toast. */
const sessionStore: PiSessionStore = {
  onSaveBlocked: (sessions, discard) => {
    const roots = [...new Set(sessions.map(s => s.projectRoot || s.projectId))];
    openActionConfirmModal({
      actionKey: "agent-unsaved-sessions",
      tone: "danger",
      title: t("agent.sessionUnsaved"),
      description: tf("agent.sessionRetryOrDiscard", { count: sessions.length }),
      targetDetail: roots.join("\n"),
      confirmLabel: t("agent.sessionDiscard"),
      onConfirm: discard,
    });
  },
  isReadOnly: () => {
    if (!wb.SNAP?.read_only_newer_format) return false;
    showToast(t("agent.sessionMemoryOnly"), "AGENT");
    return true;
  },
  load: async (projectId, branchId, conversationId, projectRoot) => {
    try {
      return (await getTauriInvoke()!("agent_session_load", { projectId, projectRoot, branchId, conversationId })) as Awaited<
        ReturnType<PiSessionStore["load"]>
      >;
    } catch (err) {
      showToast(`${t("agent.sessionLoadFailed")} ${String(err)}`, "AGENT");
      throw err;
    }
  },
  save: async (projectId, branchId, conversationId, messages, title, projectRoot) => {
    try {
      await getTauriInvoke()!("agent_session_save", { projectId, projectRoot, branchId, conversationId, title, messages });
    } catch (err) {
      showToast(`${t("agent.sessionSaveFailed")} ${String(err)}`, "AGENT");
      throw err;
    }
  },
  list: async (projectId, branchId, projectRoot) => {
    try {
      const rows = (await getTauriInvoke()!("agent_session_list", { projectId, projectRoot, branchId })) as Array<{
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
  remove: async (projectId, branchId, conversationId, projectRoot) => {
    await getTauriInvoke()!("agent_session_delete", { projectId, projectRoot, branchId, conversationId });
  },
};

// ── Pi Agent Runtime (`@earendil-works/pi-agent-core` + the Keystave tools, assistant.md §5) ──
export const piAgentRuntime = new KeystavePiAgentRuntime({
  // Inside the desktop shell the host attaches the BYOK key; the browser preview has no relay.
  relayLlmStream,
  sessionProjectRoot: projectId => wb.SNAP?.active_project_id === projectId ? wb.SNAP.active_project_root ?? "" : "",
  sessionBranchGeneration: (projectId, branchId) =>
    wb.SNAP?.active_project_id === projectId ? branchGeneration(wb.SNAP, branchId) : undefined,
  sessionStore: getTauriInvoke() ? sessionStore : undefined,
  // Host tools apply their snapshot like any IPC call, so the canvas and docs follow the edit.
  callTool: getTauriInvoke()
    ? async (tool, args, origin) => {
        const { error, result } = await callIpcResult("agent_tool_call", {
          tool, arguments: args, project_id: origin.project_id, project_root: origin.project_root,
        }, origin);
        if (error) throw new Error(error);
        return result;
      }
    : undefined,
  navigate: getTauriInvoke() ? (action, value) => hooks.runAgentNavigation(action, value) : undefined,
  runCommand: getTauriInvoke()
    ? async (command, payload, origin) => {
        const { error, result } = await callDynamicIpcResult(command, payload, origin);
        if (error) throw new Error(error);
        return result;
      }
    : undefined,
  upsertWhatIfNodes: getTauriInvoke()
    ? async (batch, origin) => {
        const { error, result } = await callIpcResult("upsert_what_if_nodes", { ...batch }, origin);
        if (error || !result) throw new Error(error || "Missing sandbox write receipt.");
        return result;
      }
    : undefined,
  collectRecallSeeds: (ctx) =>
    wb.pluginHost
      ? wb.pluginHost.collectRecallSeeds({
          projectId: ctx.project_id,
          branchId: ctx.branch_id,
          query: ctx.query,
          queries: ctx.queries,
          entities: ctx.entities,
          caseIds: ctx.case_ids,
          tags: ctx.tags,
          classes: ctx.classes,
          maturity: ctx.maturity,
          asOfTime: ctx.as_of_time,
          hopDepth: ctx.hop_depth,
          includePrinciples: ctx.include_principles,
          includeFolded: ctx.include_folded,
          limit: ctx.limit,
        })
      : Promise.resolve([]),
  getVaultContext: () => {
    const activeProj =
      wb.SNAP?.projects.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP?.projects[0];
    const ctxItems = computeAgentContextItems();
    const nodes = ctxItems.filter(item => item.kind === "node");
    const focus = nodes.find(item => item.focused);
    const branches = [...new Set(nodes.map(item => item.branchId ?? "main"))];
    const activeBranch = wb.SNAP?.active_branch_id || "main";
    const entities = ctxItems.filter(item => item.kind === "entity").map(item => item.value);
    const highlighted = entities.find(entity => entity === wb.SNAP?.highlighted_entity);
    const entityNames = wb.SNAP?.entity_names ?? [];

    return {
      project_id: wb.SNAP?.active_project_id ?? "default",
      project_root: wb.SNAP?.active_project_root,
      config_revision: wb.SNAP?.revisions?.config,
      project_name: activeProj?.name ?? "Keystave Vault",
      project_mode: activeProj?.mode ?? "decision_os",
      active_mode_schema: wb.SNAP?.active_mode_schema ?? null,
      active_file_path: wb.SNAP?.active_file_path ?? "cases/index.md",
      active_branch_id: activeBranch,
      comparison_branch_ids: activeBranch === "main" && branches.some(id => id !== "main") ? branches : undefined,
      what_if_generations: Object.fromEntries((wb.SNAP?.overview?.what_if_details ?? []).map(
        branch => [branch.branch_id, branch.generation_id],
      )),
      scrubber_timestamp: ctxItems.find(item => item.kind === "slice")?.value ?? null,
      highlighted_entity: highlighted ?? null,
      referenced_entities: entities.filter(entity => entity !== highlighted),
      referenced_documents: ctxItems.filter(item => item.kind === "doc").map(item => item.value),
      focused_node_id: focus?.value ?? null,
      focused_node_branch_id: focus?.branchId,
      pinned_node_ids: nodes.map(item => nodeSelectionKey(item.value, item.branchId)),
      active_view: wb.activeCanvasViewId === "builtin" ? wb.activeViewMode : wb.activeCanvasViewId,
      available_views: listAvailableCanvasViewsForAgent(),
      canvas_scope: wb.canvasScope,
      focused_canvas_doc: resolveCurrentActiveCanvasDoc(wb.SNAP).activeRelPath || null,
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
        status_changes: n.status_changes,
        is_branch_step: n.is_branch_step,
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
  executeUpsert: async (rawText, caseId, origin) => {
    const receipt = await callWriteWithReceipt("submit_cmd_k_dump", {
      raw_text: rawText.trim(),
      ...(caseId?.trim() ? { case_id: caseId.trim() } : {}),
    }, origin);
    return captureExecution(receipt, rawText);
  },
  executeWhatIfBranch: async (params, origin) => {
    const cleanSlug = params.branch_slug.replace(/^what-if\//i, "");
    const beforeWrite = captureAgentGuideOrigin();
    const receipt = await callWriteWithReceipt("create_what_if_branch", {
      branch_slug: cleanSlug,
      pivot_node_id: params.pivot_node_id,
      title: params.title || cleanSlug,
      hypothesis: params.hypothesis,
      ...(params.decision_content.trim() ? { decision_content: params.decision_content } : {}),
      ...(params.initial_relation ? { initial_relation: params.initial_relation } : {}),
    }, origin);
    if (wb.SNAP?.active_branch_id === receipt.branch_id) {
      await visitAgentTarget(true, async () => {
        ensureCanvasStageForAgentAction();
        wb.showAllWhatIfBranches = false;
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        renderWhatIfBottomDock(true);
        revealOnCanvas({
          kind: "whatIf",
          focus: {
            kind: "branch",
            branchId: receipt.branch_id,
            pivotNodeId: receipt.pivot_node_id,
          },
        });
      }, beforeWrite);
    }
    return { ...params, ...receipt };
  },
  executeDistillPrinciple: async (params, origin) => {
    const receipt = await callWriteWithReceipt("distill_principle", {
      title: params.title,
      content: params.content,
      linked_nodes: params.derived_from,
    }, origin);
    return { ...params, ...receipt };
  },
});

installWorkbenchHooks({
  prepareProjectConversations(projectId, projectRoot, retiringProject) {
    const affected = retiringProject || projectId;
    const release = piAgentRuntime.holdProjectChange(affected);
    if (!release) {
      return { error: t(piAgentRuntime.isLeavingSession() ? "agent.sessionLeaving" : "agent.sessionProjectBusy") };
    }
    // A relocation or removal also retires pending writes under previous roots.
    const ready = piAgentRuntime.hasPendingSessionWrites(affected)
      ? piAgentRuntime.flushSessionWrites(affected, retiringProject ? undefined : projectRoot, { beforeLeave: true })
      : undefined;
    return { release, ready };
  },
});
