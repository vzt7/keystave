// Agent skills and actions: quick skills, Q&A, what-if, principles, external follow.
import { centerCameraOnNode, centerCameraOnTerritory, focusWhatIfScenarioOnCanvas } from "../canvas/cameraFocus.ts";
import { selectNodeOnCanvas } from "../canvas/canvasNavigation.ts";
import { cleanNodeIdOf, escapeHtml, fileBaseName, findSnapNode, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { setSaveStatus } from "../editor/editorCore.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { bumpAgentFeed, ensureCanvasStageForAgentAction, isAgentPanelVisible } from "./agentContext.ts";
import { summarizeToolCall } from "./agentConfirm.ts";
import {
  askAgentConfirmation,
  patchStreamingAgentMessage,
  pushAgentMessage,
  renderAgentActivity,
  renderAgentChatFeed,
  renderAgentContextBar,
  replaceAgentMessage,
  syncAgentProjectScope,
  syncAgentUnreadBadge,
} from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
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
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.agentSubviewBtn === view);
  });
  if (view === "activity") {
    wb.agentUnreadActivity = 0;
    wb.agentActivitySignature = "";
    renderAgentActivity();
  }
  syncAgentUnreadBadge();
}

/** Camera-safe focus: keeps the panel open and the node visible left of the dragged drawer width. */
export function focusNodeFromAgent(nodeId: string) {
  const cleanId = cleanNodeIdOf(nodeId);
  const nodeObj = findSnapNode(cleanId);
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
  wb.focusedNodeId = cleanId;
  centerCameraOnNode(cleanId);
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.85);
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
        (n.status === "falsified" || n.status === "stale" || n.node_type === "decision"),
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

export interface SourceExtractionPromptInput {
  sourcePath: string;
  rawExcerpt?: string;
  lineRange?: string;
  lang: "zh" | "en";
}

/**
 * Builds the natural-language prompt sent to the built-in AI assistant when extracting a
 * `sources/*.md` manuscript (or a selected passage of it) into structured causal nodes.
 * The assistant inspects the project's `cases/*.md` documents, routes each distinct topic
 * to the best-matching `cases/<id>.md` (splitting across multiple `cases/*.md` files when
 * the note spans multiple topics, or creating a new case document when a topic is new),
 * and attaches `- @source:` provenance citations.
 */
export function buildSourceExtractionAgentPrompt(input: SourceExtractionPromptInput): string {
  const { sourcePath, rawExcerpt, lineRange, lang } = input;
  const excerpt = rawExcerpt?.trim();
  const anchor = lineRange?.trim().replace(/^#/, "");
  if (excerpt) {
    const loc = anchor ? `${sourcePath}#${anchor}` : sourcePath;
    return lang === "zh"
      ? `请将来源随写 \`${loc}\` 中的选中段落提炼为结构化节点，结合当前项目已有的因果文档自动判断归属（支持将不同议题的要点拆分投递到多篇不同的 \`cases/*.md\`，若属于新议题可新建 \`cases/*.md\` 文档），建立因果关联并挂载 \`@source: ${loc}\` 溯源引用：\n\n「${excerpt}」`
      : `Extract the selected passage from \`${loc}\` into structured nodes, automatically determining the target \`cases/*.md\` document(s) (splitting points across multiple \`cases/*.md\` files by topic or creating a new case document if needed), wiring causal edges, and attaching \`@source: ${loc}\` citations:\n\n"${excerpt}"`;
  }
  return lang === "zh"
    ? `请读取来源随写 \`${sourcePath}\` 并将其核心要点提炼为结构化节点，结合当前项目已有的因果文档自动判断每个要点的归属（支持将同一篇随写里的不同要点拆分投递到多篇不同的 \`cases/*.md\`，若属于新议题可新建 \`cases/*.md\` 文档），建立因果关联并挂载 \`@source\` 溯源引用。`
    : `Read the source note \`${sourcePath}\` and extract its key points into structured nodes, automatically determining the target \`cases/*.md\` document for each topic (splitting points across multiple \`cases/*.md\` files or creating a new case document if needed), wiring causal edges, and attaching \`@source\` citations.`;
}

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
          ? `<p>当前项目尚无来源随写文档（<code>sources/*.md</code>）。可先点击左侧 <b>+ 随写</b> 创建自由随写。</p>`
          : `<p>No source manuscript found in <code>sources/*.md</code> yet.</p>`,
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
      label: wb.currentLang === "zh" ? "查看原随写" : "Open source note",
      value: sourceFile.rel_path,
    },
  ];

  finishStreamingAgentTurn(turn, followUps);

  if (writtenNodeIds.length > 0) {
    const lastId = writtenNodeIds[writtenNodeIds.length - 1]!;
    wb.focusedNodeId = lastId;
    centerCameraOnNode(lastId);
    const targetNames = writtenCaseFiles.map((f) => fileBaseName(f)).join(", ");
    showToast(
      `#${writtenNodeIds.join(", #")} ← ${fileBaseName(sourceFile.rel_path)}${targetNames ? ` (${targetNames})` : ""}`,
      "EXTRACT",
    );
  }
}

export async function runAgentQuickSkill(skillId: string) {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");

  if (skillId === "extract_source") {
    await runSourceExtractionViaAgent();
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
  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect) branchSelect.value = branchId;
  if (wb.SNAP) {
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, branchId);
  }
  setActiveBottomDockTab("what-if");
  applyBottomDockOpenState("click_inside");
  renderWhatIfBottomDock(true);
  focusWhatIfScenarioOnCanvas({
    kind: "branch",
    branchId,
    pivotNodeId: b.pivot,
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
  const prinMatch = latestMut?.summary.match(/#(prin-\d+)/);
  const newPrinId = prinMatch ? `#${prinMatch[1]}` : "#prin-new";
  wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;

  pushAgentMessage({
    role: "agent",
    htmlBody:
      wb.currentLang === "zh"
        ? `<p>原则已写入 <code>principles/core-principles.md</code>，新节点 <code>${escapeHtml(newPrinId)}</code>。</p>`
        : `<p>Saved to <code>principles/core-principles.md</code> as <code>${escapeHtml(newPrinId)}</code>.</p>`,
    card: {
      kind: "principle_written",
      tone: "emerald",
      title: `${t("agent.cardWritten")} core-principles.md`,
      meta: newPrinId,
      mutationId: latestMut?.mutation_id,
      code: `+ - [principle] ${newPrinId} 【${title.trim()}】${content.trim()}\n${linkedNodes.map((n) => `+   -> links: ${n}`).join("\n")}`,
    },
  });
  showToast(`${newPrinId} → principles/core-principles.md`, "PRINCIPLE");
}

export async function executeSemanticWeaveToMarkdown(rawText: string) {
  if (!rawText.trim() || !wb.SNAP) return;
  const turn = await runStreamingAgentTurn(rawText.trim(), {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  if (!turn) return;
  const writeDet = turn.piResult.toolDetails.find((d) => d.details?.kind === "write_diff")?.details;
  const newNodeId = writeDet?.nodeId ?? "d-new";
  const filePath = writeDet?.filePath ?? wb.SNAP.active_file_path;

  finishStreamingAgentTurn(turn, [
    {
      kind: "focus_node",
      label: wb.currentLang === "zh" ? `在画布定位 #${newNodeId}` : `Locate #${newNodeId}`,
      value: newNodeId,
      accent: "gold",
    },
    {
      kind: "open_doc",
      label: wb.currentLang === "zh" ? "查看文档" : "Open doc",
      value: filePath,
    },
  ]);
  if (writeDet) showToast(`#${newNodeId} → ${fileBaseName(filePath)}`, "WEAVE");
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
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.9);
    const branchMatch = latest.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
    const nodeMatch = latest.summary.match(/#([a-z0-9_-]+)/i);
    if (
      branchMatch &&
      (wb.SNAP?.active_branch_id === branchMatch[1] || wb.showAllWhatIfBranches)
    ) {
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId: branchMatch[1],
        pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
      });
    } else if (nodeMatch) {
      wb.focusedNodeId = nodeMatch[1];
      centerCameraOnNode(nodeMatch[1]);
    } else if (latest.case_id) {
      centerCameraOnTerritory(latest.case_id);
    }
  }
}

export async function triggerSimulatedExternalAgent(simKind: string) {
  setSaveStatus(t("top.syncing"), "syncing");
  const map: Record<string, { agent_name: string; action_kind: string }> = {
    claude_code: { agent_name: "claude-code", action_kind: "upsert" },
    cursor: { agent_name: "cursor", action_kind: "invalidate" },
    codex: { agent_name: "codex-cli", action_kind: "what_if" },
  };
  const payload = map[simKind] ?? map.claude_code;
  await callIpc("simulate_external_agent_trigger", payload);
  setSaveStatus(t("top.synced"), "synced");
}
