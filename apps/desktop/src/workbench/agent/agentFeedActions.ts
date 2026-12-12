// Agent feed, context bar and activity click/input handlers.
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
import { wb } from "../core/state.ts";
import { setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { applyScrubberIndex, triggerSmoothTemporalSliceTransition } from "../dock/timeline.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { expandRightDrawer, setRightPanelView } from "../drawer/rightDrawer.ts";
import { setOptimisticHighlightedEntity } from "../sidebar/sidebarStore.ts";
import { submitAgentPrompt } from "./agentComposer.ts";
import {
  bumpAgentFeed,
  computeAgentContextItems,
  ensureCanvasStageForAgentAction,
  findAgentMessage,
  slashToken,
} from "./agentContext.ts";
import {
  answerAgentConfirmation,
  isActiveAgentSessionBusy,
  pushAgentMessage,
  renderAgentActivity,
  renderAgentChatFeed,
  renderAgentContextBar,
  toggleAgentContextExpanded,
} from "./agentRender.ts";
import {
  copyExternalMcpOnboardPrompt,
  executeDistillPrincipleWrite,
  executeSemanticWeaveToMarkdown,
  executeWhatIfBranch,
  focusNodeFromAgent,
  openCanvasLensFromAgent,
  runAgentQuickSkill,
  runModeKickoffInterview,
  runOnboardingExecuteConfirmed,
  runOnboardingScanPlan,
  setAgentSubView,
  syncFollowSettingSelect,
} from "./agentSkills.ts";
import {
  AGENT_SLASH_COMMANDS,
  type AgentActionChip,
  type AgentContextItem,
} from "./agentTypes.ts";
import { buildAgentNoteSource } from "./agentWriteModel.ts";
import { localDateString } from "../../lib/localDate.ts";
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
      if (sourceToggle.checked) wb.selectedOnboardingSources.add(relPath);
      else wb.selectedOnboardingSources.delete(relPath);
      renderAgentChatFeed(true);
    }
    return;
  }

  const onboardBtn = target.closest<HTMLElement>("[data-onboard]");
  if (onboardBtn) {
    const actionKind = onboardBtn.dataset.onboard ?? "";
    if (actionKind === "scan_plan") {
      await runOnboardingScanPlan([]);
    } else if (actionKind === "scan_selected") {
      await runOnboardingScanPlan([...wb.selectedOnboardingSources]);
    } else if (actionKind === "kickoff") {
      await runModeKickoffInterview();
    } else if (actionKind === "direct_chat") {
      getAgentComposerInput()?.focus();
    }
    return;
  }

  const suggest = target.closest<HTMLElement>("[data-suggest]");
  if (suggest) {
    const run = suggest.dataset.suggest ?? "";
    if (run.startsWith("skill:")) {
      const skill = run.slice(6);
      if (skill === "onboard_project") {
        await runOnboardingScanPlan([...wb.selectedOnboardingSources]);
        return;
      }
      const cmd = AGENT_SLASH_COMMANDS.find((c) => c.skill === skill);
      pushAgentMessage({ role: "user", htmlBody: `<p>${escapeHtml(suggest.textContent?.trim() ?? (cmd ? `/${slashToken(cmd)}` : skill))}</p>` });
      await runAgentQuickSkill(skill);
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
    await executeAgentActionChip(
      chip.dataset.chipKind as AgentActionChip["kind"],
      chip.dataset.chipVal ?? "",
      chip.dataset.chipExtra ?? "",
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
      const modeId = (result as { entry?: { id?: string } } | null)?.entry?.id || "custom";
      showToast(tf("agent.modeDraftSaved", { id: modeId }), "MODE");
      return;
    }
    if (op === "apply-project") {
      const valRes = await callIpcResult("validate_mode_draft", { yaml: rawYaml });
      const val = valRes.result as { valid?: boolean; id?: string; errors?: string[] } | null;
      if (!val?.valid || !val.id) {
        showToast(val?.errors?.[0] || valRes.error || "Invalid mode YAML", "MODE");
        return;
      }
      const { error } = await callIpcResult("apply_mode_to_project", {
        mode_id: val.id,
        yaml: rawYaml,
      });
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
      onConfirm: async () => {
        await callIpc("undo_last_mutation", { mutation_id: card.mutationId });
        card.undone = true;
        bumpAgentFeed();
        renderAgentChatFeed(true);
        showToast(t("agent.undone"), "UNDO");
      },
    });
    return;
  }
  if (action.dataset.cardAction === "toggle-source" && card.draft) {
    const sid = action.dataset.sourceId ?? "";
    const idx = card.draft.sources.indexOf(sid);
    if (idx >= 0) card.draft.sources.splice(idx, 1);
    else card.draft.sources.push(sid);
    bumpAgentFeed();
    renderAgentChatFeed(true);
    return;
  }
  if (action.dataset.cardAction === "write-principle" && card.draft) {
    const d = card.draft;
    if (!d.content.trim()) {
      showToast(t("agent.draftEmpty"), "PRINCIPLE");
      return;
    }
    card.done = true;
    await executeDistillPrincipleWrite(d.title, d.content, d.sources);
    return;
  }
  if (action.dataset.cardAction === "create-branch" && card.branch && !card.done) {
    await executeWhatIfBranch(msg);
  }
}

export function onAgentFeedInput(ev: Event) {
  const el = ev.target as HTMLInputElement | HTMLTextAreaElement;
  const field = el.dataset?.draftField;
  if (!field) return;
  const msg = findAgentMessage(el.dataset.msgId);
  if (!msg?.card?.draft) return;
  if (field === "title") msg.card.draft.title = el.value;
  if (field === "content") msg.card.draft.content = el.value;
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

async function executeAgentActionChip(kind: AgentActionChip["kind"], val: string, _extra: string) {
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
  if (kind === "exec_weave") {
    if (isActiveAgentSessionBusy()) {
      showToast(t("agent.busy"), "AGENT");
      return;
    }
    await executeSemanticWeaveToMarkdown(val);
    return;
  }
  if (kind === "save_to_source") {
    if (!wb.SNAP) return;
    const openCase = wb.SNAP.vault_files.find(
      (f) => f.rel_path === wb.SNAP?.active_file_path && f.kind === "case",
    );
    const lastAgentMsg = [...wb.agentChatHistory].reverse().find((m) => m.role === "agent" && m.kind !== "notice");
    const plainReply = lastAgentMsg
      ? (lastAgentMsg.markdownBody ?? lastAgentMsg.htmlBody).replace(/<[^>]+>/g, "").trim()
      : val;
    const note = buildAgentNoteSource({
      topic: val,
      reply: plainReply,
      lang: wb.currentLang,
      today: localDateString(),
      stamp: Date.now().toString(36).slice(-4),
      openCaseId: openCase?.id,
    });
    await callIpc("create_source_file", note);
    const slug = note.source_id;
    const relPath = `sources/${slug}.md`;
    pushAgentMessage({
      role: "agent",
      htmlBody:
        wb.currentLang === "zh"
          ? `<p>已将本次探讨保存至文档 <code>${escapeHtml(relPath)}</code>。可随时继续补充，并将核心结论提炼为画布节点。</p>`
          : `<p>Saved this discussion to document <code>${escapeHtml(relPath)}</code>.</p>`,
      followUps: [
        {
          kind: "open_doc",
          label: wb.currentLang === "zh" ? `打开 ${slug}.md` : `Open ${slug}.md`,
          value: relPath,
          accent: "indigo",
        },
      ],
    });
    showToast(`${t("source.savedToast")} ${relPath}`, "SOURCE");
    return;
  }
  if (kind === "open_canvas") {
    openCanvasLensFromAgent();
    return;
  }
  if (kind === "confirm_onboard_execute") {
    if (isActiveAgentSessionBusy()) {
      showToast(t("agent.busy"), "AGENT");
      return;
    }
    await runOnboardingExecuteConfirmed();
    return;
  }
  if (kind === "run_skill") {
    if (isActiveAgentSessionBusy()) {
      showToast(t("agent.busy"), "AGENT");
      return;
    }
    await runAgentQuickSkill(val);
    return;
  }
  if (kind === "open_activity") {
    setAgentSubView("activity");
  }
}

export function toggleAgentAutoFollow(): void {
  wb.autoFollowExternalAgent = !wb.autoFollowExternalAgent;
  syncFollowSettingSelect();
  renderAgentActivity(true);
}

export async function discussAgentActivityMutation(mutationId: string): Promise<void> {
  if (!wb.SNAP) return;
  const m = wb.SNAP.overview.recent_mutations.find((x) => x.mutation_id === mutationId);
  if (!m) return;
  setAgentSubView("chat");
  const nodeMatch = m.summary.match(/#([a-z0-9_-]+)/i);
  if (nodeMatch) {
    wb.agentPinnedContext.push({
      key: `node:${nodeMatch[1]}`,
      kind: "node",
      value: nodeMatch[1],
      label: formatNodeHumanSummary(nodeMatch[1], 14),
      removable: true,
      pinned: true,
    });
    renderAgentContextBar(true);
  }
  await submitAgentPrompt(
    wb.currentLang === "zh" ? `解释这次写入的影响：${m.summary}` : `Explain the impact of this write: ${m.summary}`,
    "ask",
  );
}

export function undoAgentActivityMutation(mutationId: string): void {
  requestUndoMutationWithConfirm({
    mutationId,
    onConfirm: async () => {
      await callIpc("undo_last_mutation", { mutation_id: mutationId });
      showToast(t("agent.undone"), "UNDO");
    },
  });
}

export async function onAgentActivityClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  if (target.closest("[data-act-copy-onboard]")) {
    await copyExternalMcpOnboardPrompt();
    return;
  }
  if (target.closest("#agent-activity-follow-btn")) {
    toggleAgentAutoFollow();
    return;
  }
  const focusBtn = target.closest<HTMLElement>("[data-act-focus]");
  if (focusBtn) {
    focusNodeFromAgent(focusBtn.dataset.actFocus ?? "");
    return;
  }
  const discussBtn = target.closest<HTMLElement>("[data-act-discuss]");
  if (discussBtn?.dataset.actDiscuss) {
    await discussAgentActivityMutation(discussBtn.dataset.actDiscuss);
    return;
  }
  const undoBtn = target.closest<HTMLElement>("[data-act-undo]");
  if (undoBtn?.dataset.actUndo) {
    undoAgentActivityMutation(undoBtn.dataset.actUndo);
  }
}
