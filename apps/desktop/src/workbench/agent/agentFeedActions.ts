// Agent feed and context bar click/input handlers.
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { activateCanvasView, listAvailableCanvasViewsForAgent } from "../canvasView/viewHost.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  formatNodeHumanSummary,
  getAgentComposerInput,
  showToast,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc, callIpcResult } from "../core/ipc.ts";
import { requestUndoMutationWithConfirm } from "../core/modals.ts";
import { undoConfirmedMutation } from "../core/undo.ts";
import { projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { applyScrubberIndex, triggerSmoothTemporalSliceTransition } from "../dock/timeline.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { expandRightDrawer, setRightPanelView } from "../drawer/rightDrawer.ts";
import { setOptimisticHighlightedEntity } from "../sidebar/sidebarStore.ts";
import { prefillAgentComposer } from "./agentComposer.ts";
import {
  bumpAgentFeed,
  computeAgentContextItems,
  ensureCanvasStageForAgentAction,
  findAgentMessage,
  isAgentByokExplicitlyDisabled,
} from "./agentContext.ts";
import {
  answerAgentConfirmation,
  isActiveAgentSessionBusy,
  renderAgentChatFeed,
  renderAgentContextBar,
  toggleAgentContextExpanded,
} from "./agentRender.ts";
import {
  buildSuggestPrefillDraft,
  resolveProjectOnboardingState,
} from "./agentOnboardingModel.ts";
import {
  closeAgentQuickConfirmPopover,
  executeDistillPrincipleWrite,
  executeWhatIfBranch,
  focusNodeFromAgent,
  openCanvasLensFromAgent,
  requestAgentTurnWithPopover,
  runModeKickoffInterview,
  runOnboardingExecuteConfirmed,
  runOnboardingScanPlan,
} from "./agentSkills.ts";
import {
  type AgentActionChip,
  type AgentContextItem,
} from "./agentTypes.ts";
import { applyViewPreset } from "../toolbar/viewControls.ts";

/** The composer's follow-canvas button: canvas selection becomes context, or the current node stays. */
export function toggleAgentFollowCanvas() {
  wb.agentFollowCanvas = !wb.agentFollowCanvas;
  wb.agentLockedNodeId = wb.agentFollowCanvas ? null : wb.focusedNodeId;
  renderAgentContextBar(true);
}

export function removeAgentContextKey(key: string): void {
  const pinnedIdx = wb.agentPinnedContext.findIndex((p) => p.key === key);
  if (pinnedIdx >= 0) {
    wb.agentPinnedContext.splice(pinnedIdx, 1);
  } else {
    wb.agentDismissedContext.add(key);
  }
  renderAgentContextBar(true);
}

export function activateAgentContextItem(item: AgentContextItem): void {
  if (item.kind === "node") {
    focusNodeFromAgent(item.value);
  } else if (item.kind === "doc") {
    void callIpc("open_markdown_file", { rel_path: item.value });
    setRightPanelView("doc");
  } else if (item.kind === "entity") {
    void executeAgentActionChip("highlight_entity", item.value, "");
  } else if (item.kind === "branch") {
    void executeAgentActionChip("switch_branch", item.value, "");
  }
}

export function onAgentContextBarClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  const removeBtn = target.closest<HTMLElement>("[data-ctx-remove]");
  if (removeBtn) {
    ev.stopPropagation();
    removeAgentContextKey(removeBtn.dataset.ctxRemove ?? "");
    return;
  }
  if (target.closest("[data-ctx-more]")) {
    toggleAgentContextExpanded();
    return;
  }
  const chip = target.closest<HTMLElement>("[data-ctx-key]");
  if (chip) {
    const item = computeAgentContextItems().find((c) => c.key === chip.dataset.ctxKey);
    if (item) activateAgentContextItem(item);
  }
}

export async function onAgentFeedClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;

  const confirm = target.closest<HTMLElement>("[data-confirm-action]");
  if (confirm) {
    answerAgentConfirmation(
      confirm.dataset.msgId ?? "",
      confirm.dataset.confirmId ?? "",
      confirm.dataset.confirmAction === "allow",
    );
    return;
  }

  const sourceToggle = target.closest<HTMLInputElement>("input[data-onboard-source]");
  if (sourceToggle) {
    const relPath = sourceToggle.dataset.onboardSource ?? "";
    if (relPath) {
      closeAgentQuickConfirmPopover("close");
      if (sourceToggle.checked) wb.selectedOnboardingSources.add(relPath);
      else wb.selectedOnboardingSources.delete(relPath);
      renderAgentChatFeed(true);
    }
    return;
  }

  const onboardBtn = target.closest<HTMLElement>("[data-onboard]");
  if (onboardBtn) {
    const actionKind = onboardBtn.dataset.onboard ?? "";
    if (actionKind === "direct_chat") {
      getAgentComposerInput()?.focus();
      return;
    }
    if (!wb.SNAP) return;
    if (isAgentByokExplicitlyDisabled()) {
      showToast(t("agent.requiresByokToast"), "AGENT");
      return;
    }
    if (isActiveAgentSessionBusy()) {
      showToast(t("agent.busy"), "AGENT");
      return;
    }
    if (actionKind === "scan_plan" || actionKind === "scan_selected") {
      const selected = actionKind === "scan_selected" ? [...wb.selectedOnboardingSources] : [];
      const onboard = resolveProjectOnboardingState(wb.SNAP);
      const targetCount =
        actionKind === "scan_selected"
          ? selected.length
          : onboard.unextractedSources || onboard.totalSources;
      const actionKey =
        actionKind === "scan_selected"
          ? `onboard:scan_selected:${[...selected].sort().join(",")}`
          : "onboard:scan_plan";
      requestAgentTurnWithPopover(
        onboardBtn,
        actionKey,
        {
          kind: "confirm_agent_turn",
          title: t("agent.onboardConfirmScanTitle"),
          badge: t("agent.confirmBadgeReadOnly"),
          targetCode:
            actionKind === "scan_selected"
              ? tf("agent.onboardConfirmScanSelectedTarget", { n: targetCount })
              : tf("agent.onboardConfirmScanAllTarget", { n: targetCount }),
          description: t("agent.onboardConfirmScanDesc"),
          submitLabel: t("agent.onboardConfirmSendBtn"),
          tone: "default",
        },
        () => runOnboardingScanPlan(selected),
      );
    } else if (actionKind === "kickoff") {
      const onboard = resolveProjectOnboardingState(wb.SNAP);
      requestAgentTurnWithPopover(
        onboardBtn,
        `onboard:kickoff:${onboard.projectId}`,
        {
          kind: "confirm_agent_turn",
          title: t("agent.onboardConfirmKickoffTitle"),
          badge: t("agent.confirmBadgeReadOnly"),
          targetCode: `${onboard.projectName} (${onboard.projectMode})`,
          description: t("agent.onboardConfirmKickoffDesc"),
          submitLabel: t("agent.onboardConfirmSendBtn"),
          tone: "default",
        },
        () => runModeKickoffInterview(),
      );
    }
    return;
  }

  const suggest = target.closest<HTMLElement>("[data-suggest]");
  if (suggest) {
    const run = suggest.dataset.suggest ?? "";
    if (run.startsWith("skill:")) {
      if (isAgentByokExplicitlyDisabled()) {
        showToast(t("agent.requiresByokToast"), "AGENT");
        return;
      }
      const skill = run.slice(6);
      const draft = buildSuggestPrefillDraft(skill, wb.currentLang, {
        label: suggest.textContent?.trim(),
        arg: suggest.dataset.suggestArg,
      });
      if (draft) {
        prefillAgentComposer(draft, {
          intentOverride: draft.startsWith("/") ? null : "ask",
        });
      }
    }
    return;
  }

  const ref = target.closest<HTMLElement>(".ap-ref");
  if (ref) {
    if (ref.dataset.refNode) focusNodeFromAgent(ref.dataset.refNode);
    else if (ref.dataset.refDate) await executeAgentActionChip("scrub_time", ref.dataset.refDate, "");
    else if (ref.dataset.refBranch) await executeAgentActionChip("switch_branch", ref.dataset.refBranch, "");
    else if (ref.dataset.refDoc) await executeAgentActionChip("open_doc", ref.dataset.refDoc, "");
    else if (ref.dataset.refEntity) await executeAgentActionChip("highlight_entity", ref.dataset.refEntity, "");
    return;
  }

  const chip = target.closest<HTMLElement>("[data-chip-kind]");
  if (chip) {
    if (chip.hasAttribute("disabled") || chip.dataset.chipDone === "true") {
      return;
    }
    await executeAgentActionChip(
      chip.dataset.chipKind as AgentActionChip["kind"],
      chip.dataset.chipVal ?? "",
      chip.dataset.chipExtra ?? "",
      { triggerEl: chip, msgId: chip.dataset.msgId },
    );
    return;
  }

  const modeDraftAction = target.closest<HTMLElement>("[data-mode-draft-action]");
  if (modeDraftAction) {
    const cardEl = modeDraftAction.closest<HTMLElement>('[data-mode-draft-card="true"]');
    const rawYaml = cardEl?.querySelector<HTMLElement>("[data-mode-yaml]")?.textContent?.trim() ?? "";
    const op = modeDraftAction.dataset.modeDraftAction ?? "";
    if (!rawYaml) return;
    if (op === "save-library") {
      const { result, error } = await callIpcResult("save_mode_to_library", { yaml: rawYaml });
      if (error) {
        showToast(error, "MODE");
        return;
      }
      const modeId = result?.entry?.id || "custom";
      showToast(tf("agent.modeDraftSaved", { id: modeId }), "MODE");
      return;
    }
    if (op === "apply-project") {
      const origin = projectScope(wb.SNAP);
      const valRes = await callIpcResult("validate_mode_draft", { yaml: rawYaml });
      const val = valRes.result;
      if (!val?.valid || !val.id) {
        showToast(val?.errors?.[0] || valRes.error || "Invalid mode YAML", "MODE");
        return;
      }
      const { error } = await callIpcResult("apply_mode_to_project", {
        mode_id: val.id,
        yaml: rawYaml,
      }, origin);
      if (error) {
        showToast(error, "MODE");
        return;
      }
      showToast(tf("agent.modeDraftApplied", { id: val.id }), "MODE");
    }
    return;
  }

  const action = target.closest<HTMLElement>("[data-card-action]");
  if (!action) return;
  const msg = findAgentMessage(action.dataset.msgId);
  if (!msg || !msg.card) return;
  const card = msg.card;

  if (action.dataset.cardAction === "undo" && card.mutationId && !card.undone) {
    requestUndoMutationWithConfirm({
      mutationId: card.mutationId,
      summary: card.title,
      relPath: card.meta,
      onConfirm: async (id) => {
        if (!(await undoConfirmedMutation(id))) return;
        card.undone = true;
        bumpAgentFeed();
        renderAgentChatFeed(true);
        showToast(t("agent.undone"), "UNDO");
      },
    });
    return;
  }
  if (action.dataset.cardAction === "toggle-source" && card.draft && !card.done && !card.submitting) {
    const sid = action.dataset.sourceId ?? "";
    const idx = card.draft.sources.indexOf(sid);
    if (idx >= 0) card.draft.sources.splice(idx, 1);
    else card.draft.sources.push(sid);
    bumpAgentFeed();
    renderAgentChatFeed(true);
    return;
  }
  if (action.dataset.cardAction === "write-principle" && card.draft && !card.done && !card.submitting) {
    const d = card.draft;
    if (!d.content.trim()) {
      showToast(t("agent.draftEmpty"), "PRINCIPLE");
      return;
    }
    card.submitting = true;
    try {
      bumpAgentFeed();
      renderAgentChatFeed(true);
      await executeDistillPrincipleWrite(d.title, d.content, [...d.sources]);
      card.done = true;
    } catch (error) {
      showToast(String(error), "ERROR");
    } finally {
      card.submitting = false;
      bumpAgentFeed();
      renderAgentChatFeed(true);
    }
    return;
  }
  if (action.dataset.cardAction === "set-branch-relation" && card.branch && !card.done) {
    const nextRel = action.dataset.relation;
    if (nextRel === "causes" || nextRel === "falsifies" || nextRel === "supersedes") {
      card.branch.initialRelation = nextRel;
      bumpAgentFeed();
      renderAgentChatFeed(true);
    }
    return;
  }
  if (action.dataset.cardAction === "create-branch" && card.branch && !card.done) {
    try {
      await executeWhatIfBranch(msg);
    } catch (error) {
      showToast(String(error), "ERROR");
    }
  }
}

export function onAgentFeedInput(ev: Event) {
  const el = ev.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const draftField = el.dataset?.draftField;
  if (draftField) {
    const msg = findAgentMessage(el.dataset.msgId);
    if (!msg?.card?.draft || msg.card.done || msg.card.submitting) return;
    if (draftField === "title") msg.card.draft.title = el.value;
    if (draftField === "content") msg.card.draft.content = el.value;
    return;
  }
  const branchField = el.dataset?.branchField;
  if (branchField) {
    const msg = findAgentMessage(el.dataset.msgId);
    if (!msg?.card?.branch || msg.card.done) return;
    if (branchField === "title") {
      msg.card.branch.title = el.value;
      msg.card.meta = el.value.trim() || msg.card.branch.slug;
    }
    if (branchField === "pivot") msg.card.branch.pivot = el.value;
    if (branchField === "hypothesis") msg.card.branch.hypothesis = el.value;
    if (branchField === "decision") msg.card.branch.decision = el.value;
  }
}

export function onAgentFeedHover(ev: MouseEvent, entering: boolean) {
  const ref = (ev.target as HTMLElement).closest<HTMLElement>(".ap-ref.ref-node");
  if (!ref) return;
  wb.hoveredNodeId = entering ? cleanNodeIdOf(ref.dataset.refNode ?? "") : null;
  hooks.syncCanvasViewState();
}

// ── Actions ──

/** The assistant's `keystave_navigate`: the same handlers as the feed's reference chips. */
export async function navigateForAgent(action: string, value: string) {
  if (action === "focus_node") return executeAgentActionChip("focus_node", value, "");
  if (action === "set_time_slice") return executeAgentActionChip("scrub_time", value, "");
  if (action === "switch_branch") return executeAgentActionChip("switch_branch", value, "");
  if (action === "highlight_entity") return executeAgentActionChip("highlight_entity", value, "");
  if (action === "open_document") return executeAgentActionChip("open_doc", value, "");
  if (action === "set_view") {
    const target = value.trim();
    if (target === "2d" || target === "3d") {
      applyViewPreset(target === "2d" ? "2d_workflow" : "3d_iso");
      return;
    }
    if (activateCanvasView(target, { persist: true, announce: true })) {
      return;
    }
    const available = listAvailableCanvasViewsForAgent();
    throw new Error(`Unknown canvas view '${target}'. Available views: ${available.join(", ")}`);
  }
  throw new Error(`Unknown navigation: ${action}`);
}

async function executeAgentActionChip(
  kind: AgentActionChip["kind"],
  val: string,
  _extra: string,
  opts?: { triggerEl?: HTMLElement; msgId?: string },
) {
  if (kind === "focus_node") {
    focusNodeFromAgent(val);
    return;
  }
  if (kind === "scrub_time") {
    ensureCanvasStageForAgentAction();
    const targetDate = val === "LIVE" ? null : val;
    const idx = wb.timelinePoints.findIndex((p) => p.date === targetDate);
    if (idx >= 0) {
      applyScrubberIndex(idx, true);
    } else {
      await callIpc("set_scrubber_timestamp", { timestamp: targetDate });
      triggerSmoothTemporalSliceTransition(undefined);
      showToast(targetDate ? `${t("timeline.slicePrefix")}${targetDate}` : t("timeline.liveHead"), "TIMELINE");
    }
    renderAgentContextBar();
    return;
  }
  if (kind === "switch_branch") {
    ensureCanvasStageForAgentAction();
    wb.showAllWhatIfBranches = false;
    await callIpc("set_active_branch", { branch_id: val, compare_with_main: true });
    setActiveBottomDockTab("what-if");
    renderWhatIfBottomDock(true);
    revealOnCanvas({
      kind: "whatIf",
      focus: val === "main" ? { kind: "main" } : { kind: "branch", branchId: val },
    });
    showToast(val, "BRANCH");
    return;
  }
  if (kind === "highlight_entity") {
    ensureCanvasStageForAgentAction();
    const cleanEntity = val.replace(/^@/, "");
    setOptimisticHighlightedEntity(cleanEntity || null);
    await callIpc("highlight_entity_thread", { entity_name: cleanEntity });
    revealOnCanvas({ kind: "entity", entity: cleanEntity });
    showToast(`@${cleanEntity}`, "ENTITY");
    return;
  }
  if (kind === "open_doc") {
    await callIpc("open_markdown_file", { rel_path: val });
    expandRightDrawer({ view: "doc" });
    const vf = wb.SNAP?.vault_files.find((f) => f.rel_path === val);
    if (vf && vf.kind !== "source") revealOnCanvas({ kind: "territory", caseId: vf.id });
    return;
  }
  if (kind === "open_canvas") {
    openCanvasLensFromAgent();
    return;
  }
  if (kind === "confirm_onboard_execute") {
    if (!wb.SNAP) return;
    if (isAgentByokExplicitlyDisabled()) {
      showToast(t("agent.requiresByokToast"), "AGENT");
      return;
    }
    if (isActiveAgentSessionBusy()) {
      showToast(t("agent.busy"), "AGENT");
      return;
    }
    const msg = findAgentMessage(opts?.msgId);
    const targetChip = msg?.followUps?.find((c) => c.kind === "confirm_onboard_execute");
    if (targetChip?.done) return;

    const triggerEl = opts?.triggerEl;
    if (!triggerEl) {
      await runOnboardingExecuteConfirmed();
      return;
    }
    const onboard = resolveProjectOnboardingState(wb.SNAP);
    const msgKey = opts?.msgId || "active";
    requestAgentTurnWithPopover(
      triggerEl,
      `onboard:execute:${msgKey}`,
      {
        kind: "confirm_agent_turn",
        title: t("agent.onboardConfirmExecTitle"),
        badge: t("agent.confirmBadgeWrite"),
        targetCode: tf("agent.onboardConfirmExecTarget", { name: onboard.projectName }),
        description: t("agent.onboardConfirmExecDesc"),
        submitLabel: t("agent.onboardConfirmExecSubmit"),
        tone: "write",
      },
      async () => {
        if (isAgentByokExplicitlyDisabled()) {
          showToast(t("agent.requiresByokToast"), "AGENT");
          return;
        }
        if (isActiveAgentSessionBusy()) {
          showToast(t("agent.busy"), "AGENT");
          return;
        }
        if (targetChip?.done) return;
        if (targetChip) {
          targetChip.done = true;
          bumpAgentFeed();
          renderAgentChatFeed(true);
        }
        const started = await runOnboardingExecuteConfirmed();
        if (!started && targetChip) {
          targetChip.done = false;
          bumpAgentFeed();
          renderAgentChatFeed(true);
        }
      },
    );
  }
}

export async function discussMutationWithAgent(mutationId: string): Promise<void> {
  if (!wb.SNAP) return;
  const m = wb.SNAP.overview.recent_mutations.find((x) => x.mutation_id === mutationId);
  if (!m) return;
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    expandRightDrawer({ view: "agent" });
    return;
  }
  expandRightDrawer({ view: "agent" });
  const nodeMatch = m.summary.match(/#([a-z0-9_-]+)/i);
  if (nodeMatch) {
    const nodeId = nodeMatch[1];
    const ctxKey = `node:${nodeId}`;
    wb.agentDismissedContext.delete(ctxKey);
    if (!wb.agentPinnedContext.some((item) => item.key === ctxKey)) {
      wb.agentPinnedContext.push({
        key: ctxKey,
        kind: "node",
        value: nodeId,
        label: formatNodeHumanSummary(nodeId, 14),
        removable: true,
        pinned: true,
      });
    }
    renderAgentContextBar(true);
  }
  const prompt =
    wb.currentLang === "zh"
      ? `解释这次写入的影响：${m.summary}`
      : `Explain the impact of this write: ${m.summary}`;
  prefillAgentComposer(prompt, { intentOverride: "ask" });
}

export function discussNodesWithAgent(nodeIds: readonly string[]): void {
  if (!wb.SNAP) return;
  const cleanIds = Array.from(new Set(nodeIds.map((id) => cleanNodeIdOf(id)).filter(Boolean)));
  if (cleanIds.length === 0) return;
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    expandRightDrawer({ view: "agent" });
    return;
  }
  expandRightDrawer({ view: "agent" });
  for (const nodeId of cleanIds) {
    const ctxKey = `node:${nodeId}`;
    wb.agentDismissedContext.delete(ctxKey);
    if (!wb.agentPinnedContext.some((item) => item.key === ctxKey)) {
      wb.agentPinnedContext.push({
        key: ctxKey,
        kind: "node",
        value: nodeId,
        label: formatNodeHumanSummary(nodeId, 14),
        removable: true,
        pinned: true,
      });
    }
  }
  renderAgentContextBar(true);
  const prompt =
    cleanIds.length === 1
      ? wb.currentLang === "zh"
        ? `请结合上下游因果链与原文依据，分析并评估 #${cleanIds[0]}（${formatNodeHumanSummary(cleanIds[0], 24)}）：`
        : `Analyze #${cleanIds[0]} (${formatNodeHumanSummary(cleanIds[0], 24)}) with its causal links and source evidence:`
      : wb.currentLang === "zh"
        ? `请对比并梳理这 ${cleanIds.length} 个节点的因果关联、潜在冲突与下一步推演方向（${cleanIds.map((id) => `#${id}`).join("、")}）：`
        : `Compare these ${cleanIds.length} nodes across causal links, conflicts, and next steps (${cleanIds.map((id) => `#${id}`).join(", ")}):`;
  prefillAgentComposer(prompt, { intentOverride: "ask" });
}
