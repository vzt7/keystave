// Agent skills and actions: quick skills, Q&A, what-if, principles, external follow.
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { selectNodeOnCanvas } from "../canvas/canvasNavigation.ts";
import { cleanNodeIdOf, escapeHtml, fileBaseName, findSnapNode, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc, callIpcResult, probeAgentEnvironment } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import {
  expandRightDrawer,
  setStageMode,
  syncAgentSubviewSlider,
} from "../drawer/rightDrawer.ts";
import {
  buildSourceExtractionAgentPrompt,
  type SourceExtractionPromptInput,
} from "../editor/citationModel.ts";
import { setSaveStatus } from "../editor/editorCore.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { bumpAgentFeed, ensureCanvasStageForAgentAction, isAgentPanelVisible } from "./agentContext.ts";
import { summarizeToolCall } from "./agentConfirm.ts";
import { extractionSourceLabel } from "./agentConversationModel.ts";
import { startAgentConversation } from "./agentConversations.ts";
import {
  type AgentQuickConfirmPayload,
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
  buildExternalMcpOnboardPrompt,
  buildModeDesignSkillPrompt,
  buildModeKickoffInterviewPrompt,
  type ProjectRulesConfirmPopoverState,
  resolveProjectOnboardingState,
  resolveProjectRuleTargetRelPath,
  stepProjectRulesConfirmPopoverState,
} from "./agentOnboardingModel.ts";
import {
  askAgentConfirmation,
  patchStreamingAgentMessage,
  pushAgentMessage,
  renderAgentActivity,
  renderAgentChatFeed,
  renderAgentContextBar,
  renderAgentLaunchpadDynamicUi,
  replaceAgentMessage,
  syncAgentProjectScope,
  syncAgentUnreadBadge,
} from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { distilledPrincipleId } from "./agentWriteModel.ts";
import type {
  AgentActionChip,
  AgentChatMessage,
  AgentPanelSubView,
  AgentPrincipleDraft,
  AgentResultCard,
  AgentToolTrace,
} from "./agentTypes.ts";

export function setAgentSubView(view: AgentPanelSubView) {
  wb.agentSubView = view;
  const root = document.getElementById("agent-panel-view");
  root?.setAttribute("data-agent-subview", view);
  const segEl = document.getElementById("agent-subview-seg");
  segEl?.setAttribute("data-active-subview", view);
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.agentSubviewBtn === view);
  });
  if (view === "activity") {
    wb.agentUnreadActivity = 0;
    wb.agentActivitySignature = "";
    renderAgentActivity();
  }
  syncAgentUnreadBadge();
  syncAgentSubviewSlider();
}

/** Camera-safe focus: keeps the panel open and the node visible left of the dragged drawer width. */
export function focusNodeFromAgent(nodeId: string) {
  const cleanId = cleanNodeIdOf(nodeId);
  const nodeObj = findSnapNode(cleanId);
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
  wb.focusedNodeId = cleanId;
  revealOnCanvas({ kind: "node", nodeId: cleanId }, { motionEnergy: 0.85 });
  if (nodeObj) {
    void selectNodeOnCanvas(nodeObj.case_id, nodeObj.line_number, cleanId, false);
  }
  renderAgentContextBar();
}

function getPrincipleCandidates(): AgentPrincipleDraft["candidates"] {
  if (!wb.SNAP) return [];
  return wb.SNAP.scene.nodes
    .filter(
      (n) =>
        n.branch_id === "main" &&
        (n.status === "falsified" || n.status === "stale" || n.class === "decision"),
    )
    .slice(0, 8)
    .map((n) => ({ id: `#${cleanNodeIdOf(n.node_id)}`, label: n.content, status: n.status }));
}

type PiTurn = Awaited<ReturnType<typeof piAgentRuntime.runPrompt>>;

const toAgentToolTrace = (tr: PiTurn["traces"][number]): AgentToolTrace => ({
  tool: tr.tool,
  detail: tr.detail,
  result: tr.result,
});

/**
 * Runs one pi turn behind a live placeholder message: the reply, thinking and tool traces fill
 * in as they stream. Pass the result to `finishStreamingAgentTurn`. Returns null when the turn
 * could not start (one is already running) or threw; the placeholder then shows why.
 */
async function runStreamingAgentTurn(
  prompt: string,
  options: { lang: "zh" | "en"; intentOverride: "ask" | "weave" },
): Promise<{ piResult: PiTurn; messageId: string } | null> {
  if (piAgentRuntime.isBusy()) {
    pushAgentMessage({ role: "agent", htmlBody: `<p class="ap-error">${escapeHtml(t("agent.busy"))}</p>` });
    return null;
  }
  const messageId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  pushAgentMessage({ id: messageId, role: "agent", htmlBody: "", markdownBody: "", streaming: true });
  try {
    const piResult = await piAgentRuntime.runPrompt(prompt, {
      ...options,
      onStreamingDelta: (markdown, traces, thinking) =>
        patchStreamingAgentMessage(messageId, {
          markdownBody: markdown,
          thinkingText: thinking || undefined,
          trace: traces.map(toAgentToolTrace),
        }),
      confirmToolCall: (request) =>
        askAgentConfirmation(messageId, {
          risk: request.risk === "danger" ? "danger" : "write",
          ...summarizeToolCall(request.tool, request.args, wb.SNAP?.active_branch_id || "main"),
        }),
    });
    return { piResult, messageId };
  } catch (err) {
    replaceAgentMessage(messageId, {
      role: "agent",
      htmlBody: "",
      errorText: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function finishStreamingAgentTurn(
  turn: { piResult: PiTurn; messageId: string },
  followUps: AgentActionChip[] = [],
) {
  const live = wb.agentChatHistory.find((m) => m.id === turn.messageId);
  replaceAgentMessage(turn.messageId, {
    ...buildAgentMessageFromPiResult(turn.piResult, followUps),
    confirmations: live?.confirmations,
  });
}

function buildAgentMessageFromPiResult(
  piResult: PiTurn,
  followUps: AgentActionChip[] = [],
): Omit<AgentChatMessage, "id" | "timestamp"> {
  const traces: AgentToolTrace[] = piResult.traces.map(toAgentToolTrace);
  const recallDet = piResult.toolDetails.find((d) => d.details?.kind === "recall")?.details;
  const writeDets = piResult.toolDetails
    .filter((d) => d.details?.kind === "write_diff")
    .map((d) => d.details);
  const writeDet = writeDets[0];
  const whatIfDet = piResult.toolDetails.find((d) => d.details?.kind === "what_if_proposal")?.details;
  const distillDet = piResult.toolDetails.find((d) => d.details?.kind === "principle_draft")?.details;

  const writtenNodeIds = Array.from(
    new Set(
      writeDets.flatMap((w) =>
        Array.isArray(w?.nodeIds)
          ? w.nodeIds.map(String)
          : w?.nodeId
            ? [String(w.nodeId)]
            : [],
      ),
    ),
  );
  const writtenTargets = Array.from(
    new Set(writeDets.map((w) => String(w?.filePath ?? "")).filter(Boolean)),
  );
  const targetSummary = writtenTargets
    .map((target) => (target.startsWith("what-if/") ? target : fileBaseName(target)))
    .join(", ");

  const traceSummary = writeDet
    ? tf("agent.traceWrite", {
        id:
          writtenNodeIds.length > 0
            ? writtenNodeIds.map((id) => `#${id}`).join(", ")
            : targetSummary,
      })
    : tf("agent.traceSummary", {
        n: recallDet?.recalledCount ?? wb.SNAP?.scene.nodes.length ?? 0,
        p: recallDet?.principlesRecalled ?? 1,
      });

  let card: AgentResultCard | undefined;
  if (writeDet) {
    const newNode =
      writtenNodeIds.length === 1 ? findSnapNode(writtenNodeIds[0]!) : undefined;
    const lastMutationId = [...writeDets].reverse().find((w) => w?.mutationId)?.mutationId;
    const combinedDiffCode =
      writeDets.length > 1
        ? writeDets
            .map((w) => {
              const fp = String(w?.filePath ?? "");
              const code = String(w?.diffCode ?? "").trim();
              return fp && code ? `# ${fp}\n${code}` : code;
            })
            .filter(Boolean)
            .join("\n")
        : writeDet.diffCode;
    card = {
      kind: "write",
      tone: "gold",
      // A what-if write lands in the branch sandbox, not in a file.
      title: `${t("agent.cardWritten")} ${targetSummary}`,
      meta:
        writtenNodeIds.length > 1
          ? writtenNodeIds.map((id) => `#${id}`).join(", ")
          : newNode
            ? `L${newNode.line_number}`
            : writtenNodeIds[0]
              ? `#${writtenNodeIds[0]}`
              : undefined,
      mutationId: lastMutationId,
      code: combinedDiffCode,
    };
  } else if (whatIfDet) {
    const slug = `what-if/${whatIfDet.branchSlug}`;
    card = {
      kind: "branch",
      tone: "indigo",
      title: t("agent.cardBranch"),
      meta: slug,
      code: `- [note] #wi-hyp (${slug}) ${whatIfDet.whatIfHypothesis}\n  <- causes: ${whatIfDet.pivotNodeId}\n- [decision] #wi-dec (${slug}) ${whatIfDet.whatIfDecision}`,
      branch: {
        slug,
        pivot: whatIfDet.pivotNodeId,
        hypothesis: whatIfDet.whatIfHypothesis,
        decision: whatIfDet.whatIfDecision,
      },
    };
  } else if (distillDet) {
    const candidates = getPrincipleCandidates();
    const sources = (distillDet.sourceNodes as string[]).map((s) => (s.startsWith("#") ? s : `#${s}`));
    card = {
      kind: "principle_draft",
      tone: "emerald",
      title: t("agent.cardDraft"),
      draft: {
        title: distillDet.principleTitle,
        content: distillDet.principleContent,
        sources,
        candidates,
      },
    };
  }

  return {
    role: "agent",
    thinkingText: piResult.thinkingText,
    providerUsed: piResult.providerUsed,
    modelUsed: piResult.modelUsed,
    trace: traces,
    traceSummary,
    traceMs: Math.max(1, piResult.totalDurationMs),
    htmlBody: "",
    markdownBody: piResult.assistantMarkdown,
    errorText: piResult.errorMessage,
    card,
    followUps,
  };
}

export { buildSourceExtractionAgentPrompt, type SourceExtractionPromptInput };

export async function runSourceExtractionViaAgent(opts?: {
  sourcePath?: string;
  rawExcerpt?: string;
  lineRange?: string;
}): Promise<void> {
  if (!wb.SNAP) return;
  expandRightDrawer({ view: "agent", exitPreviewToCanvas: true });
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");

  const requestedPath = opts?.sourcePath?.trim();
  const sourceFile = requestedPath
    ? wb.SNAP.vault_files.find((f) => f.rel_path === requestedPath) ?? {
        id: requestedPath.replace(/^sources\//, "").replace(/\.md$/, ""),
        title: fileBaseName(requestedPath),
        rel_path: requestedPath,
        kind: "source" as const,
      }
    : wb.SNAP.vault_files.find((f) => f.rel_path === wb.SNAP?.active_file_path && f.kind === "source") ??
      wb.SNAP.vault_files.find((f) => f.kind === "source");

  if (!sourceFile) {
    pushAgentMessage({
      role: "agent",
      htmlBody:
        wb.currentLang === "zh"
          ? `<p>当前项目尚无文档（<code>sources/*.md</code>）。可先点击左侧 <b>+ 新建文档</b> 创建。</p>`
          : `<p>No document found in <code>sources/*.md</code> yet.</p>`,
    });
    return;
  }

  const byokReady = Boolean(
    wb.SNAP.byok && isByokReady(wb.SNAP.byok) && piAgentRuntime.hasLlmProvider(),
  );
  if (!byokReady) {
    pushAgentMessage({
      role: "agent",
      htmlBody: `<p>${escapeHtml(t("doc.extractRequiresAi"))}</p>`,
    });
    showToast(t("doc.extractRequiresAi"), "AI EXTRACT");
    return;
  }

  const prompt = buildSourceExtractionAgentPrompt({
    sourcePath: sourceFile.rel_path,
    rawExcerpt: opts?.rawExcerpt,
    lineRange: opts?.lineRange,
    lang: wb.currentLang,
  });

  // Each extraction is its own conversation, named after the passage it reads; the one open
  // before stays in the conversation menu. While a turn runs nothing starts (a toast says why).
  const title = tf("agent.extractConversationTitle", {
    source: extractionSourceLabel(sourceFile.rel_path, opts?.rawExcerpt ? opts?.lineRange : undefined),
  });
  if (!startAgentConversation(title)) return;

  pushAgentMessage({
    role: "user",
    htmlBody: `<p>${escapeHtml(prompt)}</p>`,
  });

  const turn = await runStreamingAgentTurn(prompt, {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  if (!turn) return;

  const writeDets = turn.piResult.toolDetails
    .filter((d) => d.details?.kind === "write_diff")
    .map((d) => d.details);
  const writtenNodeIds = Array.from(
    new Set(
      writeDets.flatMap((w) =>
        Array.isArray(w?.nodeIds)
          ? w.nodeIds.map(String)
          : w?.nodeId
            ? [String(w.nodeId)]
            : [],
      ),
    ),
  );
  const writtenCaseFiles = Array.from(
    new Set(
      writeDets
        .map((w) => String(w?.filePath ?? ""))
        .filter((fp) => fp.startsWith("cases/")),
    ),
  );

  const followUps: AgentActionChip[] = [
    ...writtenNodeIds.slice(0, 4).map((nid) => ({
      kind: "focus_node" as const,
      label: wb.currentLang === "zh" ? `在画布定位 #${nid}` : `Locate #${nid}`,
      value: nid,
      accent: "indigo" as const,
    })),
    ...writtenCaseFiles.slice(0, 3).map((fp) => ({
      kind: "open_doc" as const,
      label: wb.currentLang === "zh" ? `查看 ${fileBaseName(fp)}` : `Open ${fileBaseName(fp)}`,
      value: fp,
    })),
    {
      kind: "open_doc",
      label: wb.currentLang === "zh" ? "查看原文档" : "Open source document",
      value: sourceFile.rel_path,
    },
  ];

  finishStreamingAgentTurn(turn, followUps);

  if (writtenNodeIds.length > 0) {
    const lastId = writtenNodeIds[writtenNodeIds.length - 1]!;
    wb.focusedNodeId = lastId;
    revealOnCanvas({ kind: "node", nodeId: lastId });
    const targetNames = writtenCaseFiles.map((f) => fileBaseName(f)).join(", ");
    showToast(
      `#${writtenNodeIds.join(", #")} ← ${fileBaseName(sourceFile.rel_path)}${targetNames ? ` (${targetNames})` : ""}`,
      "EXTRACT",
    );
  }
}

export async function refreshAgentEnvironmentProbe(): Promise<void> {
  if (!wb.SNAP || wb.SNAP.has_active_project === false) {
    wb.agentEnvProbe = await probeAgentEnvironment();
    wb.agentEnvProbeProjectRoot = null;
    renderAgentLaunchpadDynamicUi();
    return;
  }
  const root = wb.SNAP.active_project_root ?? "";
  wb.agentEnvProbeProjectRoot = root;
  const probe = await probeAgentEnvironment();
  if (probe) {
    wb.agentEnvProbe = probe;
  }
  renderAgentLaunchpadDynamicUi();
}

export async function writeProjectAgentRulesFromUi(target: string): Promise<void> {
  if (!wb.SNAP || wb.SNAP.has_active_project === false) return;
  const { error, result } = await callIpcResult("write_project_agent_rules", { target });
  if (error) {
    showToast(error, "RULES");
    return;
  }
  const relPath =
    result && typeof result === "object" && "rel_path" in result
      ? String((result as { rel_path?: unknown }).rel_path ?? target)
      : target;
  showToast(tf("agent.writeRulesSuccess", { path: relPath }), "RULES");
  await refreshAgentEnvironmentProbe();
}

let projectRulesConfirmPopoverState: ProjectRulesConfirmPopoverState = {
  isOpen: false,
  actionKey: null,
  payload: null,
};
let activeRulesConfirmTriggerEl: HTMLElement | null = null;

export function isProjectRulesConfirmPopoverOpen(): boolean {
  return projectRulesConfirmPopoverState.isOpen;
}

export function closeProjectRulesConfirmPopover(
  reason: "close" | "confirm" | "cancel" = "close",
): void {
  projectRulesConfirmPopoverState = stepProjectRulesConfirmPopoverState(
    projectRulesConfirmPopoverState,
    { type: reason },
  );
  if (typeof document === "undefined") return;
  const popEl = document.getElementById("project-rules-confirm-popover");
  if (popEl) {
    popEl.classList.remove("open", "visible", "is-above");
    popEl.setAttribute("data-confirm-open", "false");
    popEl.hidden = true;
  }
  if (activeRulesConfirmTriggerEl) {
    activeRulesConfirmTriggerEl.removeAttribute("data-confirm-active");
    activeRulesConfirmTriggerEl.setAttribute("aria-expanded", "false");
    activeRulesConfirmTriggerEl = null;
  }
}

function openQuickConfirmPopoverDom(
  triggerEl: HTMLElement,
  payload: AgentQuickConfirmPayload,
  onConfirm: () => Promise<void> | void,
): void {
  const popEl = document.getElementById("project-rules-confirm-popover");
  if (!popEl) return;

  if (activeRulesConfirmTriggerEl && activeRulesConfirmTriggerEl !== triggerEl) {
    activeRulesConfirmTriggerEl.removeAttribute("data-confirm-active");
    activeRulesConfirmTriggerEl.setAttribute("aria-expanded", "false");
  }
  activeRulesConfirmTriggerEl = triggerEl;
  triggerEl.setAttribute("data-confirm-active", "true");
  triggerEl.setAttribute("aria-expanded", "true");

  let titleText = "";
  let badgeText = "";
  let targetCode = "";
  let descText = "";
  let submitText = "";

  if (payload.kind === "write_project_rules") {
    const projName =
      wb.SNAP?.projects.find((p) => p.project_id === wb.SNAP?.active_project_id)?.name || "";
    titleText = payload.hasRules
      ? t("agent.rulesConfirmUpdateTitle")
      : t("agent.rulesConfirmTitle");
    badgeText = payload.hasRules
      ? t("agent.rulesConfirmRefreshBadge")
      : payload.exists
        ? t("agent.rulesConfirmAppendBadge")
        : t("agent.rulesConfirmCreateBadge");
    targetCode = projName ? `${projName}/${payload.relPath}` : payload.relPath;
    descText = payload.hasRules
      ? t("agent.rulesConfirmRefreshDesc")
      : payload.exists
        ? t("agent.rulesConfirmAppendDesc")
        : t("agent.rulesConfirmCreateDesc");
    submitText = t("agent.rulesConfirmSubmit");
  } else {
    titleText = t("agent.localConfirmTitle");
    badgeText = t("agent.localConfirmBadge");
    targetCode = `${payload.runtimeLabel} · ${payload.model}`;
    descText = t("agent.localConfirmDesc");
    submitText = t("agent.localConfirmSubmit");
  }

  popEl.innerHTML = `
    <div class="source-extract-confirm-top">
      <div class="source-extract-confirm-head">
        <span class="source-extract-confirm-title">${escapeHtml(titleText)}</span>
      </div>
      <span class="source-extract-confirm-badge">${escapeHtml(badgeText)}</span>
    </div>
    <div class="source-extract-confirm-meta">
      <code>${escapeHtml(targetCode)}</code>
    </div>
    <div class="source-extract-confirm-desc">${escapeHtml(descText)}</div>
    <div class="source-extract-confirm-actions">
      <button type="button" class="source-extract-confirm-btn" data-rules-popover-action="cancel">${escapeHtml(t("modal.cancelBtn"))}</button>
      <button type="button" class="source-extract-confirm-btn is-primary" data-rules-popover-action="confirm">${escapeHtml(submitText)}</button>
    </div>
  `;

  popEl.hidden = false;
  popEl.setAttribute("data-confirm-open", "true");

  const rect = triggerEl.getBoundingClientRect();
  const popW = 316;
  const approxH = popEl.offsetHeight || 152;
  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(12, Math.min(winW - popW - 12, rect.left));
  const openAbove = rect.bottom + approxH + 14 > winH && rect.top - approxH - 8 >= 44;
  const top = openAbove
    ? Math.max(44, rect.top - approxH - 6)
    : Math.max(44, Math.min(winH - approxH - 12, rect.bottom + 6));

  popEl.style.left = `${Math.round(left)}px`;
  popEl.style.top = `${Math.round(top)}px`;
  popEl.style.right = "auto";
  popEl.classList.toggle("is-above", openAbove);
  popEl.classList.add("open", "visible");

  popEl
    .querySelector('[data-rules-popover-action="cancel"]')
    ?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeProjectRulesConfirmPopover("cancel");
    });

  popEl
    .querySelector('[data-rules-popover-action="confirm"]')
    ?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeProjectRulesConfirmPopover("confirm");
      void onConfirm();
    });
}

export function requestWriteProjectRulesWithPopover(
  triggerEl: HTMLElement,
  rawTarget: string,
): void {
  if (!wb.SNAP || wb.SNAP.has_active_project === false) return;
  const resolved = resolveProjectRuleTargetRelPath(rawTarget);
  if (!resolved) return;
  const probeHit = wb.agentEnvProbe?.project_rule_files.find(
    (r) => r.target === resolved.target,
  );
  const payload: AgentQuickConfirmPayload = {
    kind: "write_project_rules",
    target: resolved.target,
    relPath: resolved.relPath,
    exists: Boolean(probeHit?.exists),
    hasRules: Boolean(probeHit?.has_keystave_rules),
  };
  projectRulesConfirmPopoverState = stepProjectRulesConfirmPopoverState(
    projectRulesConfirmPopoverState,
    {
      type: "toggle",
      actionKey: `rules:${resolved.target}`,
      payload,
    },
  );
  if (!projectRulesConfirmPopoverState.isOpen) {
    closeProjectRulesConfirmPopover("close");
    return;
  }
  openQuickConfirmPopoverDom(triggerEl, payload, () =>
    writeProjectAgentRulesFromUi(resolved.target),
  );
}

export function requestEnableLocalModelWithPopover(
  triggerEl: HTMLElement,
  params: { runtimeLabel: string; baseUrl: string; model: string },
  onConfirm: () => Promise<void> | void,
): void {
  const payload: AgentQuickConfirmPayload = {
    kind: "enable_local_model",
    runtimeLabel: params.runtimeLabel,
    baseUrl: params.baseUrl,
    model: params.model,
  };
  projectRulesConfirmPopoverState = stepProjectRulesConfirmPopoverState(
    projectRulesConfirmPopoverState,
    {
      type: "toggle",
      actionKey: `local:${params.baseUrl}::${params.model}`,
      payload,
    },
  );
  if (!projectRulesConfirmPopoverState.isOpen) {
    closeProjectRulesConfirmPopover("close");
    return;
  }
  openQuickConfirmPopoverDom(triggerEl, payload, onConfirm);
}

export async function copyExternalMcpOnboardPrompt(): Promise<void> {
  if (!wb.SNAP) return;
  const onboard = resolveProjectOnboardingState(wb.SNAP);
  const prompt = buildExternalMcpOnboardPrompt({
    projectId: onboard.projectId,
    projectName: onboard.projectName,
    unextractedCount: onboard.unextractedSources || onboard.totalSources,
    selectedSources: [...wb.selectedOnboardingSources],
    lang: wb.currentLang,
  });
  try {
    await navigator.clipboard?.writeText(prompt);
  } catch {
    // Clipboard may be unavailable in headless environments
  }
  showToast(t("agent.copiedOnboardPrompt"), "MCP");
}

/**
 * Phase 1 of post-import onboarding: strictly read-only scan of imported `sources/` that produces
 * a topic-grouped extraction plan and awaits explicit user confirmation before writing.
 */
export async function runOnboardingScanPlan(
  selectedSources?: string[],
  opts?: { echoUser?: boolean },
): Promise<void> {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");
  const onboard = resolveProjectOnboardingState(wb.SNAP);
  const picked = (selectedSources ?? []).filter(Boolean);
  const prompt = buildColdStartScanPlanPrompt({
    projectName: onboard.projectName,
    totalSources: onboard.unextractedSources || onboard.totalSources,
    selectedSources: picked,
    lang: wb.currentLang,
  });

  for (const relPath of picked) {
    const key = `doc:${relPath}`;
    if (!wb.agentPinnedContext.some((p) => p.key === key)) {
      wb.agentPinnedContext.push({
        key,
        kind: "doc",
        value: relPath,
        label: fileBaseName(relPath),
        removable: true,
        pinned: true,
      });
    }
  }
  if (picked.length > 0) renderAgentContextBar(true);

  if (opts?.echoUser !== false) {
    pushAgentMessage({
      role: "user",
      htmlBody: `<p>${escapeHtml(
        picked.length > 0
          ? tf("agent.onboardScanSelectedBtn", { n: picked.length })
          : t("agent.onboardScanPlanBtn"),
      )}</p>`,
    });
  }

  const turn = await runStreamingAgentTurn(prompt, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });
  if (!turn) return;

  finishStreamingAgentTurn(turn, [
    {
      kind: "confirm_onboard_execute",
      label: t("agent.onboardConfirmExecBtn"),
      value: "confirm",
      accent: "emerald",
    },
  ]);
}

/** Phase 2 of post-import onboarding: executes the user-confirmed extraction plan. */
export async function runOnboardingExecuteConfirmed(): Promise<void> {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");
  const prompt = buildColdStartExecutePrompt(wb.currentLang);
  pushAgentMessage({
    role: "user",
    htmlBody: `<p>${escapeHtml(t("agent.onboardConfirmExecBtn"))}</p>`,
  });
  const turn = await runStreamingAgentTurn(prompt, {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  if (!turn) return;

  const writeDets = turn.piResult.toolDetails
    .filter((d) => d.details?.kind === "write_diff")
    .map((d) => d.details);
  const writtenNodeIds = Array.from(
    new Set(
      writeDets.flatMap((w) =>
        Array.isArray(w?.nodeIds)
          ? w.nodeIds.map(String)
          : w?.nodeId
            ? [String(w.nodeId)]
            : [],
      ),
    ),
  );
  wb.selectedOnboardingSources.clear();
  const followUps: AgentActionChip[] = [
    {
      kind: "open_canvas",
      label: t("agent.onboardViewCanvasBtn"),
      value: "fit",
      accent: "gold",
    },
    ...writtenNodeIds.slice(0, 2).map((nid) => ({
      kind: "focus_node" as const,
      label: wb.currentLang === "zh" ? `在画布定位 #${nid}` : `Locate #${nid}`,
      value: nid,
      accent: "indigo" as const,
    })),
  ];
  finishStreamingAgentTurn(turn, followUps);
}

/** Conversational 3-question kickoff for newly created empty projects (confirms before writing). */
export async function runModeKickoffInterview(): Promise<void> {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");
  const onboard = resolveProjectOnboardingState(wb.SNAP);
  const prompt = buildModeKickoffInterviewPrompt(
    onboard.projectName,
    onboard.projectMode,
    wb.currentLang,
  );
  pushAgentMessage({
    role: "user",
    htmlBody: `<p>${escapeHtml(t("agent.onboardKickoffBtn"))}</p>`,
  });
  const turn = await runStreamingAgentTurn(prompt, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });
  if (!turn) return;
  finishStreamingAgentTurn(turn, []);
}

export function openCanvasLensFromAgent() {
  setStageMode("canvas");
  expandRightDrawer({ view: "agent", mode: "pinned" });
  revealOnCanvas({ kind: "fit" });
}

export async function runAgentQuickSkill(skillId: string, userRequest?: string) {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");

  if (skillId === "onboard_project") {
    await runOnboardingScanPlan([...wb.selectedOnboardingSources], { echoUser: false });
    return;
  }

  if (skillId === "extract_source") {
    await runSourceExtractionViaAgent();
    return;
  }

  if (skillId === "mode_design") {
    const activeProj = wb.SNAP.projects.find((p) => p.project_id === wb.SNAP?.active_project_id);
    const prompt = buildModeDesignSkillPrompt({
      projectName: activeProj?.name || wb.SNAP.active_project_id,
      activeModeId: wb.SNAP.active_mode_schema?.id || "decision_os",
      unclassifiedKinds: wb.SNAP.overview.unclassified_kinds,
      userRequest,
      lang: wb.currentLang,
    });
    const turn = await runStreamingAgentTurn(prompt, {
      lang: wb.currentLang,
      intentOverride: "ask",
    });
    if (!turn) return;
    finishStreamingAgentTurn(turn, []);
    return;
  }

  const mainNodes = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const falsifiedNodes = mainNodes.filter((n) => n.status === "falsified");
  const staleNodes = mainNodes.filter((n) => n.status === "stale");
  const zh = wb.currentLang === "zh";

  const skillPromptMap: Record<string, string> = {
    audit_project: "/总结",
    inspect_stale: "/诊断",
    trace_entities: "/实体",
    propose_what_if: "/推演",
    distill_principle: "/沉淀",
  };
  const prompt = skillPromptMap[skillId] ?? `/${skillId}`;
  const turn = await runStreamingAgentTurn(prompt, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });
  if (!turn) return;

  const followUps: AgentActionChip[] = [];
  if (skillId === "audit_project") {
    if (staleNodes.length > 0) {
      followUps.push({
        kind: "run_skill",
        label: zh ? "诊断待复核原因" : "Diagnose stale nodes",
        value: "inspect_stale",
        accent: "gold",
      });
    }
    followUps.push({
      kind: "run_skill",
      label: zh ? "推演 What-If" : "Simulate What-If",
      value: "propose_what_if",
    });
    if (falsifiedNodes.length > 0) {
      followUps.push({
        kind: "run_skill",
        label: zh ? "沉淀原则" : "Distill principle",
        value: "distill_principle",
        accent: "emerald",
      });
    }
  } else if (skillId === "inspect_stale") {
    if (falsifiedNodes[0]?.event_time) {
      followUps.push({
        kind: "scrub_time",
        label: zh ? `回溯到证伪前 ${falsifiedNodes[0].event_time}` : `Rewind to ${falsifiedNodes[0].event_time}`,
        value: falsifiedNodes[0].event_time,
        accent: "indigo",
      });
    }
    followUps.push({
      kind: "run_skill",
      label: zh ? "推演 What-If" : "Simulate What-If",
      value: "propose_what_if",
    });
    followUps.push({
      kind: "run_skill",
      label: zh ? "沉淀原则" : "Distill principle",
      value: "distill_principle",
      accent: "emerald",
    });
  } else if (skillId === "trace_entities") {
    for (const ent of wb.SNAP.entity_names.slice(0, 3)) {
      followUps.push({
        kind: "highlight_entity",
        label: zh ? `追踪 @${ent}` : `Trace @${ent}`,
        value: ent,
        accent: "indigo",
      });
    }
  }

  finishStreamingAgentTurn(turn, followUps);
}

export async function answerAgentQuestion(question: string) {
  if (!wb.SNAP) return;
  const lower = question.toLowerCase();
  // Keyword shortcuts serve only the embedded planner, which cannot read free text; a configured
  // model gets the user's own words (a shortcut would replace them with a bare slash command).
  const routeByKeyword = !piAgentRuntime.hasLlmProvider();

  if (routeByKeyword && /stale|待复核|证伪|falsif|污染|为什么.*(失效|复核)/.test(lower)) {
    await runAgentQuickSkill("inspect_stale");
    return;
  }
  if (routeByKeyword && /what-if|what if|平行|如果|假设|反事实|分叉/.test(lower)) {
    await runAgentQuickSkill("propose_what_if");
    return;
  }
  if (routeByKeyword && /原则|沉淀|教训|principle|lesson/.test(lower)) {
    await runAgentQuickSkill("distill_principle");
    return;
  }
  if (routeByKeyword && /提炼|来源|随写|extract|source/.test(lower)) {
    await runAgentQuickSkill("extract_source");
    return;
  }
  if (routeByKeyword && /实体|entity|人物|轨迹|角色/.test(lower)) {
    await runAgentQuickSkill("trace_entities");
    return;
  }
  if (routeByKeyword && /总结|概览|主线|summar|overview/.test(lower)) {
    await runAgentQuickSkill("audit_project");
    return;
  }

  const zh = wb.currentLang === "zh";
  const turn = await runStreamingAgentTurn(question, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });
  if (!turn) return;

  finishStreamingAgentTurn(turn, [
    {
      kind: "exec_weave",
      label: zh ? `织入 ${fileBaseName(wb.SNAP.active_file_path)}` : `Weave into ${fileBaseName(wb.SNAP.active_file_path)}`,
      value: question,
      accent: "gold",
    },
    {
      kind: "save_to_source",
      label: t("agent.saveToSource"),
      value: question,
      accent: "indigo",
    },
    { kind: "run_skill", label: zh ? "诊断待复核" : "Diagnose stale", value: "inspect_stale" },
  ]);
}

export async function executeWhatIfBranch(msg: AgentChatMessage) {
  const b = msg.card?.branch;
  if (!b || !msg.card) return;
  const cleanSlug = b.slug.replace(/^what-if\//i, "");
  const branchId = `what-if/${cleanSlug}`;
  ensureCanvasStageForAgentAction();
  wb.showAllWhatIfBranches = false;
  setSaveStatus(t("top.syncing"), "syncing");
  await callIpc("create_what_if_branch", {
    branch_slug: cleanSlug,
    pivot_node_id: b.pivot,
    title: cleanSlug,
    hypothesis: b.hypothesis,
    decision_content: b.decision,
  });
  setSaveStatus(t("top.synced"), "synced");
  if (wb.SNAP) {
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, branchId);
  }
  setActiveBottomDockTab("what-if");
  applyBottomDockOpenState("click_inside");
  renderWhatIfBottomDock(true);
  revealOnCanvas({
    kind: "whatIf",
    focus: {
      kind: "branch",
      branchId,
      pivotNodeId: b.pivot,
    },
  });
  msg.card.done = true;
  msg.card.meta = `${branchId} · ${t("agent.created")}`;
  bumpAgentFeed();
  renderAgentChatFeed(true);
  showToast(branchId, "WHAT-IF");
}

export async function executeDistillPrincipleWrite(title: string, content: string, linkedNodes: string[]) {
  if (!content.trim()) return;
  setSaveStatus(t("top.syncing"), "syncing");
  const snap = await callIpc("distill_principle", {
    title: title.trim(),
    content: content.trim(),
    linked_nodes: linkedNodes,
  });
  setSaveStatus(t("top.synced"), "synced");

  const latestMut = snap.overview.recent_mutations[0];
  const newPrinId = distilledPrincipleId(latestMut?.summary);
  wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;

  const savedAs = newPrinId
    ? wb.currentLang === "zh"
      ? `，新节点 <code>${escapeHtml(newPrinId)}</code>`
      : ` as <code>${escapeHtml(newPrinId)}</code>`
    : "";
  pushAgentMessage({
    role: "agent",
    htmlBody:
      wb.currentLang === "zh"
        ? `<p>原则已写入 <code>principles/core-principles.md</code>${savedAs}。</p>`
        : `<p>Saved to <code>principles/core-principles.md</code>${savedAs}.</p>`,
    card: {
      kind: "principle_written",
      tone: "emerald",
      title: `${t("agent.cardWritten")} core-principles.md`,
      meta: newPrinId ?? "principles/core-principles.md",
      mutationId: latestMut?.mutation_id,
      code: `+ - [principle]${newPrinId ? ` ${newPrinId}` : ""} 【${title.trim()}】${content.trim()}\n${linkedNodes.map((n) => `+   -> links: ${n}`).join("\n")}`,
    },
  });
  showToast(`${newPrinId ? `${newPrinId} → ` : ""}principles/core-principles.md`, "PRINCIPLE");
}

export async function executeSemanticWeaveToMarkdown(rawText: string) {
  if (!rawText.trim() || !wb.SNAP) return;
  const turn = await runStreamingAgentTurn(rawText.trim(), {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  if (!turn) return;
  const writeDet = turn.piResult.toolDetails.find((d) => d.details?.kind === "write_diff")?.details;
  const newNodeId: string | undefined = writeDet?.nodeId || undefined;
  const filePath = writeDet?.filePath ?? wb.SNAP.active_file_path;

  finishStreamingAgentTurn(turn, [
    ...(newNodeId
      ? [
          {
            kind: "focus_node" as const,
            label: wb.currentLang === "zh" ? `在画布定位 #${newNodeId}` : `Locate #${newNodeId}`,
            value: newNodeId,
            accent: "gold" as const,
          },
        ]
      : []),
    {
      kind: "open_doc",
      label: wb.currentLang === "zh" ? "查看文档" : "Open doc",
      value: filePath,
    },
  ]);
  if (writeDet) showToast(`${newNodeId ? `#${newNodeId} → ` : ""}${fileBaseName(filePath)}`, "WEAVE");
}

export function syncFollowSettingSelect() {
  const sel = document.getElementById("settings-follow-select") as HTMLSelectElement | null;
  if (sel) sel.value = wb.autoFollowExternalAgent ? "on" : "off";
}

export function detectExternalAgentMutationAndFollow() {
  if (!wb.SNAP) return;
  const latest = wb.SNAP.overview.recent_mutations?.[0];
  if (!latest) return;
  if (wb.lastKnownMutationId === null) {
    wb.lastKnownMutationId = latest.mutation_id;
    return;
  }
  if (latest.mutation_id === wb.lastKnownMutationId) return;
  wb.lastKnownMutationId = latest.mutation_id;

  if (!latest.source_channel.startsWith("mcp:")) return;
  if (!(isAgentPanelVisible() && wb.agentSubView === "activity")) {
    wb.agentUnreadActivity++;
    syncAgentUnreadBadge();
  }
  showToast(latest.summary, latest.source_channel.replace(/^mcp:/, "").toUpperCase());
  if (wb.autoFollowExternalAgent) {
    const branchMatch = latest.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
    const nodeMatch = latest.summary.match(/#([a-z0-9_-]+)/i);
    if (
      branchMatch &&
      (wb.SNAP?.active_branch_id === branchMatch[1] || wb.showAllWhatIfBranches)
    ) {
      revealOnCanvas(
        {
          kind: "whatIf",
          focus: {
            kind: "branch",
            branchId: branchMatch[1],
            pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
          },
        },
        { motionEnergy: 0.9 },
      );
    } else if (nodeMatch) {
      wb.focusedNodeId = nodeMatch[1];
      revealOnCanvas({ kind: "node", nodeId: nodeMatch[1] }, { motionEnergy: 0.9 });
    } else if (latest.case_id) {
      revealOnCanvas({ kind: "territory", caseId: latest.case_id }, { motionEnergy: 0.9 });
    }
  }
}
