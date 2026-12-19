// Agent skills and actions: quick skills, Q&A, what-if, principles, external follow.
import { deriveAsciiWhatIfSlug } from "../../diffAndWhatIf.ts";
import type { PiSourceSelection } from "../../piAgentRuntime.ts";
import { sanitizeVisibleModelLabel, sanitizeVisibleProviderLabel } from "../../piWebUiComponents.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { selectNodeOnCanvas } from "../canvas/canvasNavigation.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  fileBaseName,
  findSnapNode,
  formatDocHumanTitle,
  formatNodeHumanSummary,
  showToast,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc, callIpcResult, probeAgentEnvironment } from "../core/ipc.ts";
import { matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import {
  expandRightDrawer,
  setStageMode,
} from "../drawer/rightDrawer.ts";
import { syncMutationsUnreadBadge } from "../sidebar/leftSidebar.ts";
import {
  buildSourceExtractionAgentPrompt,
  type SourceExtractionPromptInput,
} from "../editor/citationModel.ts";
import { isByokReady } from "../settings/byokModel.ts";
import {
  bumpAgentFeed,
  ensureCanvasStageForAgentAction,
  isAgentByokExplicitlyDisabled,
} from "./agentContext.ts";
import { summarizeToolCall } from "./agentConfirm.ts";
import { extractionSourceLabel } from "./agentConversationModel.ts";
import { startAgentConversation } from "./agentConversations.ts";
import {
  type AgentQuickConfirmPayload,
  type AgentQuickConfirmPopoverState,
  type ScanPlanScopeKind,
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
  buildExternalMcpOnboardPrompt,
  buildModeDesignSkillPrompt,
  buildModeKickoffInterviewPrompt,
  buildQuickSkillPrompt,
  resolveProjectOnboardingState,
  stepAgentQuickConfirmPopoverState,
} from "./agentOnboardingModel.ts";
import {
  agentSessionFeedKey,
  askAgentConfirmation,
  cancelPendingConfirmationsForSession,
  findAgentMessageInSession,
  getActiveAgentSessionKey,
  isActiveAgentSessionBusy,
  patchStreamingAgentMessage,
  pushAgentMessage,
  renderAgentChatFeed,
  renderAgentContextBar,
  renderAgentLaunchpadDynamicUi,
  replaceAgentMessage,
  syncAgentProjectScope,
} from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { setAgentQuickConfirmView } from "./agentStore.ts";
import { callWriteWithReceipt } from "../core/writeReceipts.ts";
import type {
  AgentActionChip,
  AgentChatMessage,
  AgentPrincipleDraft,
  AgentResultCard,
  AgentToolTrace,
} from "./agentTypes.ts";

function formatLocateNodeChipLabel(nodeId: string): string {
  const cleanId = cleanNodeIdOf(nodeId);
  const summary = formatNodeHumanSummary(cleanId, 14);
  if (summary && !summary.startsWith("#")) {
    return tf("agent.locateNode", { label: summary });
  }
  return tf("agent.locateNodeFallback", { id: `#${cleanId}` });
}

/** Camera-safe focus: keeps the panel open, resolves branch/time-slice mismatch, and notifies on missing IDs. */
export function focusNodeFromAgent(nodeId: string) {
  const cleanId = cleanNodeIdOf(nodeId);
  if (!cleanId) return;
  const snap = wb.SNAP;
  const allMatches = (snap?.scene.nodes ?? []).filter((n) => cleanNodeIdOf(n.node_id) === cleanId);
  const nodeObj = findSnapNode(cleanId);
  if (snap && !nodeObj) {
    showToast(tf("node.missingInProject", { id: `#${cleanId}` }), "NODE");
    return;
  }

  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }

  const nodeBranch = nodeObj?.branch_id || "main";
  const activeBranch = snap?.active_branch_id || "main";
  const hasVisibleBranchMatch = allMatches.some(
    (n) => (n.branch_id || "main") === activeBranch || (n.branch_id || "main") === "main",
  );
  const needsBranchSwitch =
    Boolean(snap && nodeObj) &&
    nodeBranch !== activeBranch &&
    nodeBranch !== "main" &&
    !wb.showAllWhatIfBranches &&
    !hasVisibleBranchMatch;

  const slice = snap?.scrubber_timestamp;
  const nodeDay = (nodeObj?.event_time || nodeObj?.recorded_at || "").slice(0, 10);
  const needsSliceReset = Boolean(
    slice && nodeDay && nodeDay !== "1970-01-01" && nodeDay > slice.slice(0, 10),
  );

  const finishFocus = () => {
    wb.focusedNodeId = cleanId;
    revealOnCanvas({ kind: "node", nodeId: cleanId, branchId: nodeBranch }, { motionEnergy: 0.85 });
    if (nodeObj) {
      void selectNodeOnCanvas(nodeObj.case_id, nodeObj.line_number, cleanId, false);
    }
    renderAgentContextBar();
  };

  if (needsBranchSwitch || needsSliceReset) {
    void (async () => {
      if (needsBranchSwitch) {
        await callIpc("set_active_branch", { branch_id: nodeBranch, compare_with_main: true });
        showToast(tf("node.locatedOtherBranch", { branch: nodeBranch }), "BRANCH");
      }
      if (needsSliceReset) {
        await callIpc("set_scrubber_timestamp", { timestamp: null });
        showToast(t("node.locatedClearedSlice"), "TIMELINE");
      }
      finishFocus();
    })();
    return;
  }

  finishFocus();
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

interface CompletedTurn {
  piResult: PiTurn;
  messageId: string;
  sessionKey: string;
  origin: ProjectScope;
  candidates: AgentPrincipleDraft["candidates"];
}

const toAgentToolTrace = (tr: PiTurn["traces"][number]): AgentToolTrace => ({
  tool: tr.tool,
  detail: tr.detail,
  result: tr.result,
});

/** Cancels pending tool confirmations and aborts the active conversation's in-flight turn. */
export function abortActiveAgentTurn(): boolean {
  if (!wb.SNAP) return false;
  syncAgentProjectScope();
  const projectId = wb.SNAP.active_project_id;
  const branchId = wb.SNAP.active_branch_id || "main";
  const conversationId = piAgentRuntime.getActiveConversationId(projectId, branchId);
  const sessionKey = agentSessionFeedKey(projectId, branchId, conversationId);
  if (!piAgentRuntime.isSessionBusy(projectId, branchId, conversationId)) {
    return false;
  }
  cancelPendingConfirmationsForSession(sessionKey);
  return piAgentRuntime.abortSession(projectId, branchId, conversationId);
}

/**
 * Runs one pi turn behind a live placeholder message bound to the conversation active when the
 * turn started. Switching to another conversation lets this turn finish in the background and
 * keeps its deltas, approvals, and final card isolated to its own session feed.
 */
async function runStreamingAgentTurn(
  prompt: string,
  options: { lang: "zh" | "en"; intentOverride: "ask" | "weave"; readOnly?: boolean; selectedSource?: PiSourceSelection },
): Promise<CompletedTurn | null> {
  syncAgentProjectScope();
  const origin = projectScope(wb.SNAP);
  const candidates = getPrincipleCandidates();
  const projectId = wb.SNAP?.active_project_id ?? "default";
  const branchId = wb.SNAP?.active_branch_id || "main";
  const conversationId = piAgentRuntime.getActiveConversationId(projectId, branchId);
  const sessionKey = agentSessionFeedKey(projectId, branchId, conversationId);

  if (piAgentRuntime.isSessionBusy(projectId, branchId, conversationId)) {
    pushAgentMessage(
      { role: "agent", htmlBody: `<p class="ap-error">${escapeHtml(t("agent.busy"))}</p>` },
      sessionKey,
    );
    return null;
  }
  const messageId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const activeEndpoint = piAgentRuntime.hasLlmProvider() ? piAgentRuntime.getEndpointConfig() : null;
  const initialProvider = sanitizeVisibleProviderLabel(activeEndpoint?.provider) || undefined;
  const initialModel = sanitizeVisibleModelLabel(activeEndpoint?.modelId) || undefined;
  pushAgentMessage(
    {
      id: messageId,
      role: "agent",
      htmlBody: "",
      markdownBody: "",
      streaming: true,
      providerUsed: initialProvider,
      modelUsed: initialModel,
    },
    sessionKey,
  );
  try {
    const piResult = await piAgentRuntime.runPrompt(prompt, {
      ...options,
      session: { projectId, branchId, conversationId },
      onStreamingDelta: (markdown, traces, thinking) =>
        patchStreamingAgentMessage(
          messageId,
          {
            markdownBody: markdown,
            thinkingText: thinking || undefined,
            trace: traces.map(toAgentToolTrace),
          },
          sessionKey,
        ),
      confirmToolCall: (request) =>
        askAgentConfirmation(
          messageId,
          {
            risk: request.risk === "danger" ? "danger" : "write",
            ...summarizeToolCall(request.tool, request.args, branchId),
          },
          sessionKey,
        ),
    });
    return { piResult, messageId, sessionKey, origin, candidates };
  } catch (err) {
    replaceAgentMessage(
      messageId,
      {
        role: "agent",
        htmlBody: "",
        errorText: err instanceof Error ? err.message : String(err),
      },
      sessionKey,
    );
    return null;
  }
}

function runReadOnlyTurn(prompt: string) {
  return runStreamingAgentTurn(prompt, { lang: wb.currentLang, intentOverride: "ask", readOnly: true });
}

function finishStreamingAgentTurn(
  turn: CompletedTurn,
  followUps: AgentActionChip[] = [],
) {
  const live = findAgentMessageInSession(turn.sessionKey, turn.messageId);
  replaceAgentMessage(
    turn.messageId,
    {
      ...buildAgentMessageFromPiResult(turn, followUps),
      confirmations: live?.confirmations,
    },
    turn.sessionKey,
  );
}

interface WriteSummary {
  writeDets: any[];
  writtenNodeIds: string[];
  writtenTargets: string[];
  writtenCaseFiles: string[];
}

function extractWriteSummary(toolDetails: PiTurn["toolDetails"]): WriteSummary {
  const writeDets = toolDetails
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
  const writtenTargets = Array.from(
    new Set(writeDets.map((w) => String(w?.filePath ?? "")).filter(Boolean)),
  );
  const writtenCaseFiles = writtenTargets.filter((fp) => fp.startsWith("cases/"));
  return { writeDets, writtenNodeIds, writtenTargets, writtenCaseFiles };
}

/** Builds up to 2 post-write jump chips (canvas focus/overview + case/doc open), returning `[]` when nothing was written. */
function buildWriteFollowUps(turn: CompletedTurn, summary: WriteSummary): AgentActionChip[] {
  if (!matchesScope(turn.origin, wb.SNAP) || summary.writeDets.length === 0) return [];
  const chips: AgentActionChip[] = [];
  if (summary.writtenNodeIds.length === 1) {
    const nid = summary.writtenNodeIds[0]!;
    chips.push({
      kind: "focus_node",
      label: formatLocateNodeChipLabel(nid),
      value: nid,
      accent: "gold",
    });
  } else if (summary.writtenNodeIds.length > 1) {
    chips.push({
      kind: "open_canvas",
      label: t("agent.onboardViewCanvasBtn"),
      value: "fit",
      accent: "gold",
    });
  }
  const targetDoc =
    summary.writtenCaseFiles[0] ??
    summary.writtenTargets.find((fp) => !fp.startsWith("what-if/"));
  if (targetDoc) {
    const title = formatDocHumanTitle(targetDoc) || fileBaseName(targetDoc);
    chips.push({
      kind: "open_doc",
      label: wb.currentLang === "zh" ? `查看 ${title}` : `Open ${title}`,
      value: targetDoc,
    });
  }
  return chips.slice(0, 2);
}

function buildAgentMessageFromPiResult(
  turn: CompletedTurn,
  followUps: AgentActionChip[] = [],
): Omit<AgentChatMessage, "id" | "timestamp"> {
  const { piResult } = turn;
  const snap = matchesScope(turn.origin, wb.SNAP) ? wb.SNAP : null;
  const traces: AgentToolTrace[] = piResult.traces.map(toAgentToolTrace);
  const recallDet = piResult.toolDetails.find((d) => d.details?.kind === "recall")?.details;
  const { writeDets, writtenNodeIds, writtenTargets } = extractWriteSummary(piResult.toolDetails);
  const writeDet = writeDets[0];
  const whatIfDet = piResult.toolDetails.find((d) => d.details?.kind === "what_if_proposal")?.details;
  const distillDet = piResult.toolDetails.find((d) => d.details?.kind === "principle_draft")?.details;
  const targetSummary = writtenTargets
    .map((target) => (target.startsWith("what-if/") ? target : fileBaseName(target)))
    .join(", ");

  const writtenLabels = writtenNodeIds.map((id) => snap ? formatNodeHumanSummary(id, 12) : `#${id}`);
  const traceSummary = writeDet
    ? tf("agent.traceWrite", {
        id:
          writtenLabels.length > 0
            ? writtenLabels.slice(0, 2).join("、") + (writtenLabels.length > 2 ? ` +${writtenLabels.length - 2}` : "")
            : targetSummary,
      })
    : tf("agent.traceSummary", {
        n: recallDet?.recalledCount ?? snap?.scene.nodes.length ?? 0,
        p: recallDet?.principlesRecalled ?? 1,
      });

  let card: AgentResultCard | undefined;
  if (writeDet) {
    const newNode =
      snap && writtenNodeIds.length === 1 ? findSnapNode(writtenNodeIds[0]!) : undefined;
    // A single Undo cannot represent multiple writes. Their individual entries
    // remain available in History.
    const mutationId = writeDets.length === 1 ? writeDet.mutationId : undefined;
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
      mutationId,
      code: combinedDiffCode,
    };
  } else if (whatIfDet) {
    const cleanSlug = deriveAsciiWhatIfSlug(
      String(whatIfDet.branchSlug || whatIfDet.whatIfTitle || whatIfDet.whatIfHypothesis || ""),
      snap?.overview?.branches ?? [],
      "scenario",
    );
    const slug = whatIfDet.createdBranchId ?? `what-if/${cleanSlug}`;
    const rel =
      whatIfDet.initialRelation === "falsifies" || whatIfDet.initialRelation === "supersedes"
        ? whatIfDet.initialRelation
        : "causes";
    const titleText =
      String(whatIfDet.whatIfTitle || "").trim() ||
      String(whatIfDet.whatIfHypothesis || "")
        .trim()
        .slice(0, 48);
    const decText = String(whatIfDet.whatIfDecision || "").trim();
    card = {
      kind: "branch",
      tone: "indigo",
      title: t("agent.cardBranch"),
      meta: titleText || slug,
      done: Boolean(whatIfDet.createdBranchId),
      code: whatIfDet.createdBranchId ? branchWriteLines(
        slug, whatIfDet.insertedNodeIds, whatIfDet.pivotNodeId, rel, whatIfDet.whatIfHypothesis, decText,
      ) : undefined,
      branch: {
        slug,
        title: titleText,
        pivot: whatIfDet.pivotNodeId,
        initialRelation: rel,
        hypothesis: whatIfDet.whatIfHypothesis,
        decision: decText,
      },
    };
  } else if (distillDet) {
    const candidates = snap ? getPrincipleCandidates() : turn.candidates;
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
    aborted: piResult.aborted || undefined,
    errorText: piResult.errorMessage,
    card,
    followUps: piResult.aborted ? [] : followUps,
  };
}

export { buildSourceExtractionAgentPrompt, type SourceExtractionPromptInput };

export async function runSourceExtractionViaAgent(opts?: {
  sourcePath?: string;
  rawExcerpt?: string;
  lineRange?: string;
}): Promise<void> {
  if (!wb.SNAP) return;
  expandRightDrawer({ view: "agent" });
  syncAgentProjectScope();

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

  // Each extraction is its own conversation, named after the passage it reads; any running
  // conversation before stays active in the background and remains selectable from the menu.
  const origin = projectScope(wb.SNAP);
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
    selectedSource: opts?.rawExcerpt && opts.lineRange ? {
      source_path: sourceFile.rel_path,
      excerpt: opts.rawExcerpt.trim(),
      line_range: opts.lineRange.trim().replace(/^#/, ""),
    } : undefined,
  });
  if (!turn) return;

  const writeSummary = extractWriteSummary(turn.piResult.toolDetails);
  const { writtenNodeIds, writtenCaseFiles } = writeSummary;

  finishStreamingAgentTurn(turn, buildWriteFollowUps(turn, writeSummary));

  if (writtenNodeIds.length > 0 && matchesScope(origin, wb.SNAP) && turn.sessionKey === getActiveAgentSessionKey()) {
    const lastId = writtenNodeIds[writtenNodeIds.length - 1]!;
    wb.focusedNodeId = lastId;
    revealOnCanvas({ kind: "node", nodeId: lastId });
    const targetNames = writtenCaseFiles.map((f) => formatDocHumanTitle(f) || fileBaseName(f)).join(", ");
    const firstSummary = formatNodeHumanSummary(writtenNodeIds[0]!, 14);
    const countSuffix = writtenNodeIds.length > 1 ? ` +${writtenNodeIds.length - 1}` : "";
    showToast(
      `${firstSummary}${countSuffix} ← ${fileBaseName(sourceFile.rel_path)}${targetNames ? ` (${targetNames})` : ""}`,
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

let agentQuickConfirmPopoverState: AgentQuickConfirmPopoverState = {
  isOpen: false,
  actionKey: null,
  payload: null,
};
let activeQuickConfirmTriggerEl: HTMLElement | null = null;
let pendingQuickConfirmCallback: (() => Promise<unknown> | unknown) | null = null;

export function isAgentQuickConfirmPopoverOpen(): boolean {
  return agentQuickConfirmPopoverState.isOpen;
}

export function closeAgentQuickConfirmPopover(
  reason: "close" | "confirm" | "cancel" = "close",
): void {
  agentQuickConfirmPopoverState = stepAgentQuickConfirmPopoverState(
    agentQuickConfirmPopoverState,
    { type: reason },
  );
  pendingQuickConfirmCallback = null;
  setAgentQuickConfirmView({
    isOpen: false,
    actionKey: null,
    payload: null,
    leftPx: 12,
    topPx: 44,
    openAbove: false,
  });
  if (typeof document === "undefined") return;
  if (activeQuickConfirmTriggerEl) {
    activeQuickConfirmTriggerEl.removeAttribute("data-confirm-active");
    activeQuickConfirmTriggerEl.setAttribute("aria-expanded", "false");
    activeQuickConfirmTriggerEl = null;
  }
}

export function confirmAgentQuickConfirmPopover(): void {
  const fn = pendingQuickConfirmCallback;
  closeAgentQuickConfirmPopover("confirm");
  if (fn) {
    void fn();
  }
}

function openQuickConfirmPopoverDom(
  triggerEl: HTMLElement,
  actionKey: string,
  payload: AgentQuickConfirmPayload,
  onConfirm: () => Promise<unknown> | unknown,
): void {
  if (activeQuickConfirmTriggerEl && activeQuickConfirmTriggerEl !== triggerEl) {
    activeQuickConfirmTriggerEl.removeAttribute("data-confirm-active");
    activeQuickConfirmTriggerEl.setAttribute("aria-expanded", "false");
  }
  activeQuickConfirmTriggerEl = triggerEl;
  triggerEl.setAttribute("data-confirm-active", "true");
  triggerEl.setAttribute("aria-expanded", "true");
  pendingQuickConfirmCallback = onConfirm;

  const rect = triggerEl.getBoundingClientRect();
  const popW = 316;
  const approxH = 152;
  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;
  const leftPx = Math.round(Math.max(12, Math.min(winW - popW - 12, rect.left)));
  const openAbove = rect.bottom + approxH + 14 > winH && rect.top - approxH - 8 >= 44;
  const topPx = Math.round(
    openAbove
      ? Math.max(44, rect.top - approxH - 6)
      : Math.max(44, Math.min(winH - approxH - 12, rect.bottom + 6)),
  );

  setAgentQuickConfirmView({
    isOpen: true,
    actionKey,
    payload,
    leftPx,
    topPx,
    openAbove,
  });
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
  const actionKey = `local:${params.baseUrl}::${params.model}`;
  agentQuickConfirmPopoverState = stepAgentQuickConfirmPopoverState(
    agentQuickConfirmPopoverState,
    {
      type: "toggle",
      actionKey,
      payload,
    },
  );
  if (!agentQuickConfirmPopoverState.isOpen) {
    closeAgentQuickConfirmPopover("close");
    return;
  }
  openQuickConfirmPopoverDom(triggerEl, actionKey, payload, onConfirm);
}

export function requestAgentTurnWithPopover(
  triggerEl: HTMLElement,
  actionKey: string,
  payload: Extract<AgentQuickConfirmPayload, { kind: "confirm_agent_turn" }>,
  onConfirm: () => Promise<unknown> | unknown,
): void {
  agentQuickConfirmPopoverState = stepAgentQuickConfirmPopoverState(
    agentQuickConfirmPopoverState,
    {
      type: "toggle",
      actionKey,
      payload,
    },
  );
  if (!agentQuickConfirmPopoverState.isOpen) {
    closeAgentQuickConfirmPopover("close");
    return;
  }
  // A confirmation starts a new turn, so it must still refer to the conversation that offered it.
  const origin = projectScope(wb.SNAP);
  const currentConversation = () => piAgentRuntime.getActiveConversationId(origin.project_id, origin.branch_id);
  const conversation = currentConversation();
  openQuickConfirmPopoverDom(triggerEl, actionKey, payload, () => {
    if (!matchesScope(origin, wb.SNAP) || currentConversation() !== conversation) return;
    return onConfirm();
  });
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

export interface RunOnboardingScanPlanOptions {
  echoUser?: boolean | "prompt";
  scopeKind?: ScanPlanScopeKind;
  pinContext?: boolean;
}

/**
 * Phase 1 of post-import onboarding / batch source scan: strictly read-only scan of `sources/`
 * that produces a topic-grouped extraction plan and awaits explicit user confirmation before writing.
 */
export async function runOnboardingScanPlan(
  selectedSources?: string[],
  opts?: RunOnboardingScanPlanOptions,
): Promise<boolean> {
  if (!wb.SNAP) return false;
  syncAgentProjectScope();
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return false;
  }
  if (isActiveAgentSessionBusy()) {
    showToast(t("agent.busy"), "AGENT");
    return false;
  }
  const onboard = resolveProjectOnboardingState(wb.SNAP);
  const picked = (selectedSources ?? []).filter(Boolean);
  const scopeKind: ScanPlanScopeKind =
    opts?.scopeKind ?? (picked.length > 0 ? "selected" : "all");
  const prompt = buildColdStartScanPlanPrompt({
    projectName: onboard.projectName,
    totalSources: onboard.unextractedSources || onboard.totalSources,
    selectedSources: picked,
    scopeKind,
    lang: wb.currentLang,
  });

  const shouldPinContext = opts?.pinContext ?? scopeKind === "selected";
  if (shouldPinContext) {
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
  }

  if (opts?.echoUser === "prompt") {
    pushAgentMessage({
      role: "user",
      htmlBody: `<p>${escapeHtml(prompt)}</p>`,
    });
  } else if (opts?.echoUser !== false) {
    pushAgentMessage({
      role: "user",
      htmlBody: `<p>${escapeHtml(
        scopeKind === "selected" && picked.length > 0
          ? tf("agent.onboardScanSelectedBtn", { n: picked.length })
          : t("agent.onboardScanPlanBtn"),
      )}</p>`,
    });
  }

  const turn = await runReadOnlyTurn(prompt);
  if (!turn) return true;

  finishStreamingAgentTurn(turn, [
    {
      kind: "confirm_onboard_execute",
      label: t("agent.onboardConfirmExecBtn"),
      value: "confirm",
      accent: "emerald",
    },
  ]);
  return true;
}

/** Batch source extraction triggered from the left sidebar `sources/` header. */
export async function runBatchSourceExtractionViaAgent(opts?: {
  sourcePaths?: string[];
}): Promise<void> {
  if (!wb.SNAP) return;
  expandRightDrawer({ view: "agent" });
  syncAgentProjectScope();

  const picked = (opts?.sourcePaths ?? []).map((p) => p.trim()).filter(Boolean);
  if (picked.length === 0) return;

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

  const title = tf("agent.batchExtractConversationTitle", { n: picked.length });
  if (!startAgentConversation(title)) return;

  await runOnboardingScanPlan(picked, {
    scopeKind: "pending_batch",
    echoUser: "prompt",
    pinContext: false,
  });
}

/** Phase 2 of post-import onboarding: executes the user-confirmed extraction plan. */
export async function runOnboardingExecuteConfirmed(): Promise<boolean> {
  if (!wb.SNAP) return false;
  syncAgentProjectScope();
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return false;
  }
  if (isActiveAgentSessionBusy()) {
    showToast(t("agent.busy"), "AGENT");
    return false;
  }
  const prompt = buildColdStartExecutePrompt(wb.currentLang);
  pushAgentMessage({
    role: "user",
    htmlBody: `<p>${escapeHtml(t("agent.onboardConfirmExecBtn"))}</p>`,
  });
  const turn = await runStreamingAgentTurn(prompt, {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  if (!turn) return true;

  const writeSummary = extractWriteSummary(turn.piResult.toolDetails);
  if (matchesScope(turn.origin, wb.SNAP) && turn.sessionKey === getActiveAgentSessionKey()) {
    wb.selectedOnboardingSources.clear();
  }
  finishStreamingAgentTurn(turn, buildWriteFollowUps(turn, writeSummary));
  return true;
}

/** Explicitly read-only interview for newly created empty projects. */
export async function runModeKickoffInterview(): Promise<boolean> {
  if (!wb.SNAP) return false;
  syncAgentProjectScope();
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return false;
  }
  if (isActiveAgentSessionBusy()) {
    showToast(t("agent.busy"), "AGENT");
    return false;
  }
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
  const turn = await runReadOnlyTurn(prompt);
  if (!turn) return true;
  finishStreamingAgentTurn(turn, []);
  return true;
}

export function openCanvasLensFromAgent() {
  setStageMode("canvas");
  expandRightDrawer({ view: "agent", mode: "pinned" });
  revealOnCanvas({ kind: "fit" });
}

export async function runAgentQuickSkill(skillId: string, userRequest?: string) {
  if (!wb.SNAP) return;
  syncAgentProjectScope();

  if (skillId === "onboard_project") {
    await runOnboardingScanPlan([...wb.selectedOnboardingSources], { echoUser: false });
    return;
  }

  if (skillId === "extract_source") {
    await runSourceExtractionViaAgent();
    return;
  }

  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return;
  }
  if (isActiveAgentSessionBusy()) {
    showToast(t("agent.busy"), "AGENT");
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
    const turn = await runReadOnlyTurn(prompt);
    if (!turn) return;
    finishStreamingAgentTurn(turn, []);
    return;
  }

  const mainNodes = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const falsifiedNodes = mainNodes.filter((n) => n.status === "falsified");
  const zh = wb.currentLang === "zh";

  const targetArg =
    skillId === "trace_entities" ? userRequest?.trim() || wb.SNAP.entity_names[0] : userRequest;
  const prompt = buildQuickSkillPrompt(skillId, wb.currentLang, targetArg);
  // Proposal skills only draft editable cards. They share the same no-write
  // boundary as audits and interviews until the user submits a card.
  const turn = await runReadOnlyTurn(prompt);
  if (!turn) return;

  const followUps: AgentActionChip[] = [];
  if (skillId === "inspect_stale" && falsifiedNodes[0]?.event_time) {
    followUps.push({
      kind: "scrub_time",
      label: zh ? `回溯到证伪前 ${falsifiedNodes[0].event_time}` : `Rewind to ${falsifiedNodes[0].event_time}`,
      value: falsifiedNodes[0].event_time,
      accent: "indigo",
    });
  }

  finishStreamingAgentTurn(turn, followUps);
}

export async function answerAgentQuestion(question: string) {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return;
  }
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

  const turn = await runStreamingAgentTurn(question, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });
  if (!turn) return;

  finishStreamingAgentTurn(turn, buildWriteFollowUps(turn, extractWriteSummary(turn.piResult.toolDetails)));
}

function branchWriteLines(
  branchId: string, ids: string[] = [], pivot: string, relation: string, hypothesis: string, decision: string,
) {
  const label = (i: number) => ids[i] ? ` #${cleanNodeIdOf(ids[i])}` : "";
  const lines = [`- [note]${label(0)} (${branchId}) ${hypothesis}`];
  const operator = relation === "falsifies" ? "! falsifies" : relation === "supersedes" ? "~ supersedes" : "<- causes";
  if (pivot) lines.push(`  ${operator}: ${pivot}`);
  if (decision) lines.push(`- [decision]${label(1)} (${branchId}) ${decision}`);
  return lines.join("\n");
}

export async function executeWhatIfBranch(msg: AgentChatMessage) {
  const b = msg.card?.branch;
  if (!b || !msg.card) return;
  const trimmedPivot = b.pivot.trim();
  const cleanPivot = trimmedPivot.replace(/^#/, "");
  const resolvedHypothesis = b.hypothesis.trim() || b.title?.trim() || "What-If hypothesis";
  const resolvedTitle = b.title?.trim() || resolvedHypothesis.slice(0, 48);
  const rawSlugSeed = b.slug.replace(/^what-if\//i, "");
  const cleanSlug = deriveAsciiWhatIfSlug(
    rawSlugSeed || resolvedTitle || resolvedHypothesis,
    wb.SNAP?.overview?.branches ?? [],
    "scenario",
  );
  const pivotCaseId = cleanPivot
    ? wb.SNAP?.scene?.nodes?.find(
        (n) => (n.branch_id || "main") === "main" && n.node_id.replace(/^#/, "") === cleanPivot,
      )?.case_id
    : undefined;
  const rel = b.initialRelation ?? "causes";
  const trimmedDecision = b.decision.trim();
  const receipt = await callWriteWithReceipt("create_what_if_branch", {
    branch_slug: cleanSlug,
    ...(pivotCaseId ? { case_id: pivotCaseId } : {}),
    ...(trimmedPivot ? { pivot_node_id: trimmedPivot } : {}),
    title: resolvedTitle,
    hypothesis: resolvedHypothesis,
    ...(trimmedDecision ? { decision_content: trimmedDecision } : {}),
    initial_relation: rel,
  });
  const branchId = receipt.branch_id;
  const pivot = receipt.pivot_node_id ? `#${cleanNodeIdOf(receipt.pivot_node_id)}` : "";
  if (wb.SNAP?.active_branch_id === branchId) {
    ensureCanvasStageForAgentAction();
    wb.showAllWhatIfBranches = false;
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, branchId);
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    renderWhatIfBottomDock(true);
    revealOnCanvas({
      kind: "whatIf",
      focus: { kind: "branch", branchId, pivotNodeId: pivot },
    });
  }
  b.slug = branchId;
  b.title = resolvedTitle;
  b.pivot = pivot;
  msg.card.code = branchWriteLines(branchId, receipt.inserted_node_ids, pivot, rel, resolvedHypothesis, trimmedDecision);
  msg.card.done = true;
  msg.card.meta = `${resolvedTitle} (${t("agent.created")})`;
  bumpAgentFeed();
  renderAgentChatFeed(true);
  showToast(`${resolvedTitle} (${branchId})`, "WHAT-IF");
}

export async function executeDistillPrincipleWrite(title: string, content: string, linkedNodes: string[]) {
  if (!content.trim()) return;
  const sessionKey = getActiveAgentSessionKey();
  const origin = projectScope(wb.SNAP);
  const receipt = await callWriteWithReceipt("distill_principle", {
    title: title.trim(),
    content: content.trim(),
    linked_nodes: linkedNodes,
  }, origin);
  const newPrinId = `#${cleanNodeIdOf(receipt.principle_id)}`;
  const savedAs = wb.currentLang === "zh"
    ? `，新节点 <code>${escapeHtml(newPrinId)}</code>`
    : ` as <code>${escapeHtml(newPrinId)}</code>`;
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
      meta: newPrinId,
      mutationId: receipt.mutation_id,
      code: `+ - [principle] ${newPrinId} 【${title.trim()}】${content.trim()}\n${linkedNodes.map((n) => `+   -> links: ${n}`).join("\n")}`,
    },
  }, sessionKey);
  if (matchesScope(origin, wb.SNAP) && sessionKey === getActiveAgentSessionKey()) {
    showToast(`${newPrinId} → ${receipt.file_path}`, "PRINCIPLE");
  }
}

export async function executeSemanticWeaveToMarkdown(rawText: string) {
  if (!rawText.trim() || !wb.SNAP) return;
  syncAgentProjectScope();
  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return;
  }
  const fallbackFilePath = wb.SNAP.active_file_path;
  const turn = await runStreamingAgentTurn(rawText.trim(), {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  if (!turn) return;
  const writeSummary = extractWriteSummary(turn.piResult.toolDetails);
  const writeDet = writeSummary.writeDets[0];
  const newNodeId: string | undefined = writeDet?.nodeId || undefined;
  const filePath = writeDet?.filePath ?? fallbackFilePath;

  finishStreamingAgentTurn(turn, buildWriteFollowUps(turn, writeSummary));
  if (writeDet && matchesScope(turn.origin, wb.SNAP) && turn.sessionKey === getActiveAgentSessionKey()) {
    const summaryLabel = newNodeId ? `${formatNodeHumanSummary(newNodeId, 14)} → ` : "";
    showToast(`${summaryLabel}${formatDocHumanTitle(filePath) || fileBaseName(filePath)}`, "WEAVE");
  }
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

  const channel = latest.source_channel;
  const isExternalMcp =
    channel === "mcp" || channel.startsWith("mcp:") || channel.startsWith("mcp-");
  if (!isExternalMcp) return;
  const viewingMutations =
    wb.activeSidebarTab === "mutations" && (wb.sidebarPinnedOpen || wb.sidebarHoverOpen);
  if (!viewingMutations) {
    wb.agentUnreadActivity++;
    syncMutationsUnreadBadge();
  }
  showToast(latest.summary, channel.replace(/^mcp[:\-]?/, "").toUpperCase() || "MCP");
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
