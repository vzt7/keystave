// Agent panel rendering: context bar, chat feed, result cards.
import { extractEntityNameFromToken, renderEntityAvatarImgHtml } from "../../entityAvatar.ts";
import { Icons } from "../../icons.ts";
import { conversationGeneration, sessionKeyOf } from "../../piAgentRuntime.ts";
import {
  formatPiThinkingLabel,
  renderPiThinkingBlockHtml,
  renderPiToolTraceBlockHtml,
  sanitizeVisibleModelLabel,
  sanitizeVisibleProviderLabel,
} from "../../piWebUiComponents.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  fileBaseName,
  findSnapNode,
  formatNodeHumanSummary,
  formatNodeIdHoverTooltip,
  getAgentComposerInput,
  nodeReferenceStatus,
  nowTimeHHMMSS,
  showToast,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { branchGeneration, matchesScope, projectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { ModeChangePreview, ModeDraftValidation } from "../core/types.ts";
import { syncMutationsUnreadBadge } from "../sidebar/leftSidebar.ts";
import {
  getEntityAvatarSelection,
  getEntityAvatarStoreVersion,
} from "../sidebar/entityAvatarStore.ts";
import {
  bumpAgentFeed,
  computeAgentContextItems,
  contextChipIcon,
  detectAgentIntent,
  findSlashCommand,
} from "./agentContext.ts";
import { captureScope } from "./captureStore.ts";
import { CONTEXT_CHIP_LIMIT, layoutContextChips } from "./agentContextChipsModel.ts";
import { bindAgentComposer, conversationScope, resetComposerDraftsForTest } from "./agentComposerDrafts.ts";
import { feedScrollAfterRender } from "./agentConversationModel.ts";
import { renderAgentMarkdown } from "./agentMarkdown.ts";
import {
  resolveProjectOnboardingState,
} from "./agentOnboardingModel.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import {
  agentStore,
  bumpAgentLaunchpadRev,
  setAgentContextBarView,
  setAgentIntentHintView,
} from "./agentStore.ts";
import { branchSwitchNotice, buildFeedFromTranscript } from "./agentTranscriptFeed.ts";
import {
  type AgentActionChip,
  type AgentChatMessage,
  type AgentConfirmCard,
  type AgentContextItem,
} from "./agentTypes.ts";

let agentLoadedProjectId = "";
let agentLoadedProjectRoot = "";
let agentLoadedBranchId = "main";
let agentLoadedPrefix = "";
/** The same directory, project, branch and conversation identity as the runtime. */
const sessionFeeds = new Map<string, AgentChatMessage[]>();

export const agentSessionFeedKey = (
  projectId: string, branchId: string, conversationId: string,
  projectRoot = wb.SNAP?.active_project_id === projectId ? wb.SNAP.active_project_root ?? "" : "",
) => sessionKeyOf({ projectId, projectRoot, branchId, conversationId });

export function getActiveAgentSessionKey(): string {
  const projectId = agentLoadedProjectId || wb.SNAP?.active_project_id || "default";
  const branchId = agentLoadedBranchId || wb.SNAP?.active_branch_id || "main";
  const root = agentLoadedProjectId ? agentLoadedProjectRoot : wb.SNAP?.active_project_root ?? "";
  const conversationId = piAgentRuntime.getActiveConversationId(projectId, branchId, root, agentLoadedPrefix);
  return agentSessionFeedKey(projectId, branchId, conversationId, root);
}

function ensureSessionFeedBinding(key: string): AgentChatMessage[] {
  if (key === getActiveAgentSessionKey()) {
    sessionFeeds.set(key, wb.agentChatHistory);
    return wb.agentChatHistory;
  }
  let feed = sessionFeeds.get(key);
  if (!feed) {
    feed = [];
    sessionFeeds.set(key, feed);
  }
  return feed;
}

type TranscriptMessages = Parameters<typeof buildFeedFromTranscript>[0];

piAgentRuntime.onTranscriptChange((key, transcript) => {
  if (transcript === null) {
    sessionFeeds.delete(key);
    if (key !== getActiveAgentSessionKey()) return;
    wb.agentChatHistory = [];
    sessionFeeds.set(key, wb.agentChatHistory);
    bumpAgentFeed();
    renderAgentChatFeed(true);
    return;
  }
  // A prompt can race an initial read, retry or reload after discard. Keep
  // its placeholders, notices and confirmations after the saved history.
  const feed = sessionFeeds.get(key);
  const visible = feed === wb.agentChatHistory && key === getActiveAgentSessionKey();
  if (!feed || (!feed.length && !visible)) return;
  feed.unshift(...buildFeedFromTranscript(transcript as TranscriptMessages));
  if (visible) {
    bumpAgentFeed();
    renderAgentChatFeed(true);
  }
});

/** Keeps the open conversation's feed for when the user comes back to it in this run. */
export function stashAgentConversationFeed() {
  if (!agentLoadedProjectId) return;
  sessionFeeds.set(getActiveAgentSessionKey(), wb.agentChatHistory);
}

/** Binds a brand-new empty feed to `conversationId` and displays it. */
export function openFreshAgentConversationFeed(conversationId: string) {
  bindAgentComposer(conversationId);
  const projectId = agentLoadedProjectId || wb.SNAP?.active_project_id || "default";
  const branchId = agentLoadedBranchId || wb.SNAP?.active_branch_id || "main";
  const fresh: AgentChatMessage[] = [];
  sessionFeeds.set(agentSessionFeedKey(projectId, branchId, conversationId), fresh);
  wb.agentChatHistory = fresh;
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

/** Shows a conversation just opened: this run's live feed of it, else one rebuilt from its transcript. */
export function showAgentConversationFeed(conversationId: string, transcript: unknown[]) {
  bindAgentComposer(conversationId);
  const projectId = agentLoadedProjectId || wb.SNAP?.active_project_id || "default";
  const branchId = agentLoadedBranchId || wb.SNAP?.active_branch_id || "main";
  const key = agentSessionFeedKey(projectId, branchId, conversationId);
  const earlier = sessionFeeds.get(key);
  const reuseLive =
    earlier && (earlier.length > 0 || piAgentRuntime.isSessionBusy(projectId, branchId, conversationId));
  const nextFeed = reuseLive ? earlier : buildFeedFromTranscript(transcript as TranscriptMessages);
  sessionFeeds.set(key, nextFeed);
  wb.agentChatHistory = nextFeed;
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

export function forgetAgentConversationFeed(conversationId: string) {
  const projectId = agentLoadedProjectId || wb.SNAP?.active_project_id || "default";
  const branchId = agentLoadedBranchId || wb.SNAP?.active_branch_id || "main";
  sessionFeeds.delete(agentSessionFeedKey(projectId, branchId, conversationId));
}

export function findAgentMessageInSession(
  sessionKey: string,
  id: string | undefined,
): AgentChatMessage | undefined {
  if (!id) return undefined;
  const feed = sessionKey === getActiveAgentSessionKey() ? wb.agentChatHistory : sessionFeeds.get(sessionKey);
  return feed?.find((m) => m.id === id);
}

export function pushAgentMessage(
  msg: Omit<AgentChatMessage, "id" | "timestamp"> & { id?: string },
  targetSessionKey?: string,
) {
  const activeKey = getActiveAgentSessionKey();
  const key = targetSessionKey ?? activeKey;
  const feed = ensureSessionFeedBinding(key);
  feed.push({
    id: msg.id ?? `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowTimeHHMMSS(),
    ...msg,
  } as AgentChatMessage);
  if (!targetSessionKey || key === activeKey) {
    bumpAgentFeed();
    renderAgentChatFeed(true);
  }
}

export function resetAgentSessionFeedsForTest() {
  agentLoadedProjectId = "";
  agentLoadedProjectRoot = "";
  agentLoadedBranchId = "main";
  agentLoadedPrefix = "";
  sessionFeeds.clear();
  resetComposerDraftsForTest();
  pendingConfirms.clear();
  pendingStreamPatches.clear();
  conversationBarSignature = "";
  sendBtnSignature = "";
}

// ── Project Scope & Context Chips ──

export function syncAgentProjectScope() {
  if (!wb.SNAP) return;
  const activeBranch = wb.SNAP.active_branch_id || "main";
  const activeRoot = wb.SNAP.active_project_root ?? "";
  const prefix = piAgentRuntime.sessionPrefix(wb.SNAP.active_project_id, activeBranch);
  // A removed generation no longer has a reachable confirmation card.
  // Switching views alone keeps background approvals alive.
  for (const [id, entry] of pendingConfirms) {
    if (hasLostScenario(entry.origin)) {
      answerAgentConfirmation(entry.messageId, id, false);
    }
  }
  if (agentLoadedProjectId !== wb.SNAP.active_project_id || agentLoadedProjectRoot !== activeRoot) {
    // Preserve the previous project's live feed so background turns finish into it intact.
    stashAgentConversationFeed();
    agentLoadedProjectId = wb.SNAP.active_project_id;
    agentLoadedProjectRoot = activeRoot;
    agentLoadedBranchId = activeBranch;
    agentLoadedPrefix = prefix;
    // A background reply that finished while another project was open may
    // only retry under its original binding. The adapter reports failures.
    if (piAgentRuntime.hasPendingSessionWrites(agentLoadedProjectId)) {
      void piAgentRuntime.flushSessionWrites(agentLoadedProjectId, activeRoot).catch(() => {});
    }
    const session = piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, activeBranch);
    const key = agentSessionFeedKey(wb.SNAP.active_project_id, activeBranch, session.conversationId);
    const existing = sessionFeeds.get(key);
    // The listing may select a newer conversation before its transcript
    // arrives. Bind a blank feed only once the first message has a real key.
    wb.agentChatHistory = existing?.length ? existing : [];
    bumpAgentFeed();
    if (!existing || existing.length === 0) {
      void restoreAgentFeed(wb.SNAP.active_project_id, activeBranch);
    }
  } else if (agentLoadedBranchId !== activeBranch || agentLoadedPrefix !== prefix) {
    const from = agentLoadedBranchId;
    stashAgentConversationFeed();
    agentLoadedBranchId = activeBranch;
    agentLoadedPrefix = prefix;
    const session = piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, activeBranch);
    const notice = branchSwitchNotice(from, activeBranch, session.forkedFromMain);
    const key = agentSessionFeedKey(wb.SNAP.active_project_id, activeBranch, session.conversationId);
    const earlier = sessionFeeds.get(key);
    const nextFeed = [...(earlier ?? []), notice];
    sessionFeeds.set(key, nextFeed);
    wb.agentChatHistory = nextFeed;
    bumpAgentFeed();
    if (!earlier?.length) void restoreBranchFeed(wb.SNAP.active_project_id, activeBranch, session.conversationId, notice.id);
  }
  bindAgentComposer(piAgentRuntime.getActiveConversationId(agentLoadedProjectId, activeBranch));
}

/** A branch first opened in this run shows its conversation (saved, or forked from main) above the notice. */
async function restoreBranchFeed(
  projectId: string,
  branchId: string,
  conversationId: string,
  noticeId: string,
) {
  const key = agentSessionFeedKey(projectId, branchId, conversationId);
  const transcript = await piAgentRuntime.restoreSession(projectId, branchId, conversationId);
  const targetFeed = sessionFeeds.get(key);
  const untouched = targetFeed && targetFeed.length === 1 && targetFeed[0].id === noticeId;
  if (!untouched || transcript.length === 0) return;
  const merged = [...buildFeedFromTranscript(transcript as TranscriptMessages), ...targetFeed];
  sessionFeeds.set(key, merged);
  if (getActiveAgentSessionKey() === key) {
    wb.agentChatHistory = merged;
    bumpAgentFeed();
    renderAgentChatFeed(true);
  }
}

/**
 * Shows the project's most recent saved (or this run's) conversation after a project switch or a
 * restart. Only into an empty feed of the same project: a turn started meanwhile owns the feed.
 */
async function restoreAgentFeed(projectId: string, branchId: string) {
  const origin = projectScope(wb.SNAP);
  const prefix = agentLoadedPrefix;
  await piAgentRuntime.openLatestConversation(projectId, branchId);
  if (agentLoadedPrefix !== prefix || !matchesScope(origin, wb.SNAP) || agentLoadedProjectId !== projectId || agentLoadedBranchId !== branchId) return;
  const convId = piAgentRuntime.getActiveConversationId(projectId, branchId);
  const key = agentSessionFeedKey(projectId, branchId, convId);
  if (piAgentRuntime.getActiveSessionKey() !== key) return;
  bindAgentComposer(convId);
  // A conversation switch may have finished while the initial restore waited.
  // Read its own transcript, never install the delayed result under this key.
  const transcript = piAgentRuntime.agent.state.messages.filter((m) => m.role !== "system");
  const existing = sessionFeeds.get(key);
  if ((existing && existing.length > 0) || wb.agentChatHistory.length > 0 || transcript.length === 0) return;
  const restored = buildFeedFromTranscript(transcript as TranscriptMessages);
  sessionFeeds.set(key, restored);
  wb.agentChatHistory = restored;
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

/** Keys of the chips in the last render: a chip not among them plays the enter animation. */
let renderedContextKeys: ReadonlySet<string> = new Set();
/** The `+N` button unfolds every chip; the row folds again once it fits under the limit. */
let contextChipsExpanded = false;

export function toggleAgentContextExpanded() {
  contextChipsExpanded = !contextChipsExpanded;
  renderAgentContextBar(true);
}

/** One context chip: `pinned` (added with `@`) or following the canvas; `removable` adds the × button. */
export function renderContextChipHtml(it: AgentContextItem, extraClass = "", removable = it.removable): string {
  const node = it.kind === "node" ? findSnapNode(it.value, it.branchId) : undefined;
  const status = it.status ?? node?.status;
  const statusCls = status ? ` st-${status}` : "";
  const origin = it.pinned ? "pinned" : "followed";
  const leading =
    it.kind === "entity"
      ? renderEntityAvatarImgHtml(
          it.value,
          14,
          getEntityAvatarSelection(wb.SNAP?.active_project_id, it.value),
          "ks-entity-avatar-chip",
        )
      : contextChipIcon(it.kind);
  const chipTitle =
    it.kind === "node"
      ? formatNodeIdHoverTooltip(it.value, { preferredBranchId: it.branchId, includeContent: true, includePurpose: true })
      : it.value;
  const tipMode = it.kind === "node" || it.kind === "doc" ? "always" : "overflow";
  const tipMono =
    it.kind === "doc" || it.kind === "branch" || it.kind === "slice"
      ? ' data-ks-tooltip-mono="true"'
      : "";
  return `<span class="ap-ctx-chip kind-${it.kind}${statusCls} ${origin}${extraClass}" data-ctx-key="${escapeHtml(it.key)}" title="${escapeHtml(chipTitle)}" data-ks-tooltip="${escapeHtml(chipTitle)}" data-ks-tooltip-mode="${tipMode}"${tipMono}>
        ${leading}
        <span class="ap-ctx-chip-text">${escapeHtml(it.label)}</span>
        ${removable ? `<button type="button" class="ap-ctx-remove" data-ctx-remove="${escapeHtml(it.key)}" aria-label="remove">${Icons.close}</button>` : ""}
      </span>`;
}

/** The context chips row at the top of the composer box, right where `@` adds to it. */
export function renderAgentContextBar(force = false) {
  const followBtn = document.getElementById("agent-follow-canvas-btn");
  if (followBtn) {
    followBtn.classList.toggle("active", wb.agentFollowCanvas);
    followBtn.setAttribute("aria-pressed", wb.agentFollowCanvas ? "true" : "false");
  }
  const bar = document.getElementById("agent-context-bar");
  if (!bar || !wb.SNAP) return;
  const items = computeAgentContextItems();
  if (items.length <= CONTEXT_CHIP_LIMIT) contextChipsExpanded = false;
  const sig = `${wb.currentLang}|${contextChipsExpanded}|${JSON.stringify(items)}`;
  if (!force && sig === wb.agentContextSignature) return;
  wb.agentContextSignature = sig;

  const layout = layoutContextChips(items, renderedContextKeys, contextChipsExpanded);
  renderedContextKeys = new Set(items.map((it) => it.key));
  bar.classList.toggle("empty", items.length === 0);
  bar.classList.toggle("expanded", contextChipsExpanded);
  bar.setAttribute("aria-label", t("agent.contextLabel"));

  setAgentContextBarView({
    shown: layout.visible,
    hiddenCount: layout.hiddenCount,
    expanded: contextChipsExpanded,
    empty: items.length === 0,
  });
}

export function renderAgentIntentHint() {
  const hint = document.getElementById("agent-intent-hint");
  const input = getAgentComposerInput();
  if (!hint || !input || !wb.SNAP) return;
  const raw = input.value;
  const detected = detectAgentIntent(raw);
  if (detected === "slash") {
    const token = raw.trim().slice(1).split(/\s+/)[0] ?? "";
    const cmd = findSlashCommand(token);
    const label = cmd ? t(`agent.cmd.${cmd.id}.desc`) : t("agent.hintSlash");
    hint.className = "ap-intent-hint intent-slash";
    hint.removeAttribute("data-toggleable");
    hint.removeAttribute("title");
    setAgentIntentHintView({ mode: "slash", label, toggleable: false, title: "" });
    return;
  }
  const effective = wb.agentIntentOverride ?? detected;
  const toggleable = Boolean(raw.trim());
  hint.setAttribute("data-toggleable", toggleable ? "true" : "false");
  if (effective === "weave") {
    const title = toggleable ? t("agent.hintToggle") : "";
    const label = t(wb.agentIntentOverride === "weave" ? "agent.weaveSelected" : "agent.hintWeave");
    hint.className = "ap-intent-hint intent-weave";
    hint.title = title;
    setAgentIntentHintView({ mode: "weave", label, toggleable, title });
  } else {
    // Discussing is the default and needs no label; the empty hint hides itself (`:not(:empty)`).
    hint.className = "ap-intent-hint intent-ask";
    hint.removeAttribute("title");
    setAgentIntentHintView({ mode: "ask", label: "", toggleable, title: "" });
  }
}

// ── Message Rendering (Trace, Linked Body, Result Card, Follow-Ups) ──

function unescapeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'");
}

function referenceWarning(status: string | undefined) {
  if (status === "stale") return { label: t("ov.stale"), icon: Icons.alertTriangle };
  if (status === "falsified") return { label: t("ov.falsified"), icon: Icons.octagonAlert };
  return null;
}

function renderNodeRefButton(rawId: string): string {
  const cleanId = cleanNodeIdOf(rawId);
  const node = findSnapNode(cleanId);
  const state = node && nodeReferenceStatus(node);
  const st = state ? ` st-${state}` : " is-missing";
  const label = node ? formatNodeHumanSummary(cleanId, 16) : `#${cleanId}`;
  const tip = formatNodeIdHoverTooltip(cleanId, {
    includeContent: true,
    includePurpose: true,
  });
  const warning = referenceWarning(state);
  const status = warning ? ` aria-description="${escapeHtml(warning.label)}"` : "";
  return `<button type="button" class="ap-ref ref-node${st}" data-ref-node="${escapeHtml(cleanId)}" title="${escapeHtml(tip)}" data-ks-tooltip="${escapeHtml(tip)}" data-ks-tooltip-mode="always"${status}>${warning?.icon ?? ""}<span class="ap-ref-text">${escapeHtml(label)}</span></button>`;
}

// Keep focus, open traces, and pending approvals mounted when the user scrubs history.
function refreshNodeRefWarnings(feed: HTMLElement): void {
  for (const button of feed.querySelectorAll<HTMLElement>(".ap-ref.ref-node[data-ref-node]")) {
    const node = findSnapNode(button.dataset.refNode!);
    if (!node || button.classList.contains("is-missing")) continue;
    const state = nodeReferenceStatus(node);
    if (button.classList.contains(`st-${state}`)) continue;
    button.classList.remove("st-active", "st-stale", "st-falsified");
    button.classList.add(`st-${state}`);
    const warning = referenceWarning(state);
    syncElementAttr(button, "aria-description", warning?.label ?? null);
    button.querySelector("svg")?.remove();
    if (warning) button.insertAdjacentHTML("afterbegin", warning.icon);
  }
}

function linkifyAgentRefsSegment(segment: string): string {
  return segment
    .replace(/<code>#([a-zA-Z0-9](?:[a-zA-Z0-9_-]*[a-zA-Z0-9])?)<\/code>/g, (_m, id: string) =>
      renderNodeRefButton(id),
    )
    .replace(/<strong>#([a-zA-Z0-9](?:[a-zA-Z0-9_-]*[a-zA-Z0-9])?)<\/strong>/g, (full, id: string) => {
      // Only linkify bold `#id` when it looks like a node ID (contains `-`) or matches a scene node.
      if (!id.includes("-") && !findSnapNode(id)) return full;
      return renderNodeRefButton(id);
    })
    .replace(
      /<code>@(\d{4}-\d{2}-\d{2})<\/code>/g,
      (_m, d: string) =>
        `<button type="button" class="ap-ref ref-date" data-ref-date="${d}" data-ks-tooltip="@${d}" data-ks-tooltip-mode="overflow" data-ks-tooltip-mono="true">${Icons.clock}<span class="ap-ref-text">${d}</span></button>`,
    )
    .replace(
      /<code>(what-if\/[a-zA-Z0-9_-]+)<\/code>/g,
      (_m, b: string) =>
        `<button type="button" class="ap-ref ref-branch" data-ref-branch="${escapeHtml(b)}" data-ks-tooltip="${escapeHtml(b)}" data-ks-tooltip-mode="overflow" data-ks-tooltip-mono="true">${Icons.gitBranch}<span class="ap-ref-text">${escapeHtml(b)}</span></button>`,
    )
    .replace(
      /<code>((?:cases|principles|sources)\/[^<]+?\.(?:md|markdown|txt))<\/code>/g,
      (_m, p: string) => {
        const icon = p.startsWith("sources/") ? Icons.sourceNote : Icons.fileText;
        return `<button type="button" class="ap-ref ref-doc" data-ref-doc="${escapeHtml(p)}" data-ks-tooltip="${escapeHtml(p)}" data-ks-tooltip-mode="always" data-ks-tooltip-mono="true">${icon}<span class="ap-ref-text">${escapeHtml(fileBaseName(p))}</span></button>`;
      },
    )
    .replace(
      /<strong>@([^<]+)<\/strong>/g,
      (_m, e: string) => {
        const decoded = unescapeHtmlEntities(e);
        const cleanEntity = extractEntityNameFromToken(`@${decoded}`) || decoded.trim();
        const avatarHtml = renderEntityAvatarImgHtml(
          cleanEntity,
          14,
          getEntityAvatarSelection(wb.SNAP?.active_project_id, cleanEntity),
          "ks-entity-avatar-chip",
        );
        return `<button type="button" class="ap-ref ref-entity" data-ref-entity="${escapeHtml(cleanEntity)}" data-ks-tooltip="@${escapeHtml(cleanEntity)}" data-ks-tooltip-mode="overflow">${avatarHtml}<span class="ap-ref-text">@${escapeHtml(cleanEntity)}</span></button>`;
      },
    );
}

export function linkifyAgentRefs(html: string): string {
  // Keep markup, link destinations and code samples intact. Plain IDs
  // become links only when this project actually contains the node.
  const formatted = html.split(/(<pre\b[\s\S]*?<\/pre>)/gi)
    .map((part, idx) => (idx % 2 === 1 ? part : linkifyAgentRefsSegment(part)))
    .join("");
  if (!formatted.includes("#")) return formatted;
  return formatted.replace(
    /<(pre|code|a|button)\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>|(?<![\w&/])#([A-Za-z0-9][A-Za-z0-9_/-]*)/gi,
    (full, _tag, id?: string) => id && findSnapNode(id) ? renderNodeRefButton(id) : full,
  );
}

function chipIcon(c: AgentActionChip): string {
  switch (c.kind) {
    case "focus_node":
      return c.accent === "rose" ? Icons.search : Icons.target;
    case "scrub_time":
      return Icons.rewind;
    case "switch_branch":
      return c.value === "main" ? Icons.undo : Icons.gitBranch;
    case "highlight_entity": {
      const cleanEntity = extractEntityNameFromToken(c.value);
      return cleanEntity
        ? renderEntityAvatarImgHtml(
            cleanEntity,
            14,
            getEntityAvatarSelection(wb.SNAP?.active_project_id, cleanEntity),
            "ks-entity-avatar-chip",
          )
        : Icons.user;
    }
    case "open_doc":
      return Icons.fileText;
    case "open_canvas":
      return Icons.layers;
    case "confirm_onboard_execute":
      return Icons.check;
    default:
      return Icons.sparkles;
  }
}

export function renderChipButtons(
  chips: AgentActionChip[] | undefined,
  cls = "ap-followup",
  msgId = "",
): string {
  if (!chips || chips.length === 0) return "";
  const msgIdAttr = msgId ? ` data-msg-id="${escapeHtml(msgId)}"` : "";
  return chips
    .slice(0, 2)
    .map((c) => {
      const labelText =
        c.done && c.kind === "confirm_onboard_execute"
          ? t("agent.onboardExecutedChip")
          : c.label;
      const doneCls = c.done ? " is-done" : "";
      const doneAttrs = c.done
        ? ' disabled aria-disabled="true" data-chip-done="true"'
        : c.kind === "confirm_onboard_execute"
          ? ' aria-haspopup="dialog"'
          : "";
      return `<button type="button" class="${cls}${c.accent ? ` accent-${c.accent}` : ""}${doneCls}" data-chip-kind="${escapeHtml(c.kind)}" data-chip-val="${escapeHtml(c.value)}" data-chip-extra="${escapeHtml(c.extra ?? "")}"${msgIdAttr}${doneAttrs} data-ks-tooltip="${escapeHtml(labelText)}" data-ks-tooltip-mode="overflow">${chipIcon(c)}<span>${escapeHtml(labelText)}</span></button>`;
    })
    .join("");
}

function renderAgentResultCard(msg: AgentChatMessage): string {
  const card = msg.card;
  if (!card) return "";
  const mid = escapeHtml(msg.id);
  const head = (icon: string, right = "") => `<div class="ap-card-head">
      <span class="ap-card-title">${icon}<span>${escapeHtml(card.title)}</span></span>
      ${card.meta ? `<span class="ap-card-meta">${escapeHtml(card.meta)}</span>` : ""}
      ${right}
    </div>`;

  if (card.kind === "write" || card.kind === "principle_written") {
    const undoBtn = card.undone
      ? `<span class="ap-card-status">${Icons.check}<span>${escapeHtml(t("agent.undone"))}</span></span>`
      : card.mutationId
        ? `<button type="button" class="ap-card-btn ghost" data-card-action="undo" data-msg-id="${mid}">${Icons.undo}<span>${escapeHtml(t("agent.undo"))}</span></button>`
        : "";
    return `<div class="ap-card tone-${card.tone}${card.undone ? " is-undone" : ""}">
      ${head(card.kind === "write" ? Icons.edit : Icons.scale, undoBtn)}
      ${card.body ? `<div class="ap-card-body">${escapeHtml(card.body)}</div>` : ""}
      ${card.code ? `<pre class="ap-diff">${escapeHtml(card.code)}</pre>` : ""}
    </div>`;
  }

  if (card.kind === "branch" && card.branch) {
    const b = card.branch;
    if (card.done) {
      const actions = `<button type="button" class="ap-card-btn" data-chip-kind="switch_branch" data-chip-val="${escapeHtml(b.slug)}" data-chip-extra="">${Icons.gitBranch}<span>${escapeHtml(t("agent.viewOnCanvas"))}</span></button>
         <button type="button" class="ap-card-btn ghost" data-chip-kind="switch_branch" data-chip-val="main" data-chip-extra="">${Icons.undo}<span>${escapeHtml(t("agent.backToMain"))}</span></button>`;
      return `<div class="ap-card tone-${card.tone}">
        ${head(Icons.gitBranch)}
        <div class="ap-card-body">${escapeHtml(b.hypothesis)}</div>
        ${card.code ? `<pre class="ap-diff">${escapeHtml(card.code)}</pre>` : ""}
        <div class="ap-card-foot">
          <span class="ap-card-note">${escapeHtml(t("agent.mainUntouched"))}</span>
          <span class="ap-card-actions">${actions}</span>
        </div>
      </div>`;
    }

    const rel = b.initialRelation ?? "causes";
    const mainNodes = (wb.SNAP?.scene?.nodes ?? []).filter(
      (n) => (n.branch_id || "main") === "main",
    );
    const currentPivotClean = b.pivot.trim().replace(/^#/, "");
    const pivotOptionsList: Array<{ value: string; label: string }> = mainNodes.map((n) => {
      const cid = n.node_id.replace(/^#/, "");
      const summary = formatNodeHumanSummary(`#${cid}`, 24);
      return {
        value: `#${cid}`,
        label: summary.startsWith("#") ? `#${cid}` : `${summary} (#${cid})`,
      };
    });
    if (
      b.pivot.trim() &&
      !pivotOptionsList.some((o) => o.value.replace(/^#/, "") === currentPivotClean)
    ) {
      pivotOptionsList.unshift({
        value: b.pivot.startsWith("#") ? b.pivot : `#${currentPivotClean}`,
        label: b.pivot.startsWith("#") ? b.pivot : `#${currentPivotClean}`,
      });
    }
    const pivotSelectHtml =
      pivotOptionsList.length > 0
        ? `<select data-branch-field="pivot" data-msg-id="${mid}">${pivotOptionsList
            .map((opt) => {
              const selected = opt.value.replace(/^#/, "") === currentPivotClean ? " selected" : "";
              return `<option value="${escapeHtml(opt.value)}"${selected}>${escapeHtml(opt.label)}</option>`;
            })
            .join("")}</select>`
        : `<input type="text" data-branch-field="pivot" data-msg-id="${mid}" value="${escapeHtml(b.pivot)}" />`;

    const relModes: Array<{ value: "causes" | "falsifies" | "supersedes"; key: string }> = [
      { value: "causes", key: "whatif.relModeCauses" },
      { value: "falsifies", key: "whatif.relModeFalsifies" },
      { value: "supersedes", key: "whatif.relModeSupersedes" },
    ];
    const relButtonsHtml = relModes
      .map(
        (m) =>
          `<button type="button" class="ap-branch-rel-chip${rel === m.value ? " is-active" : ""}" data-card-action="set-branch-relation" data-relation="${m.value}" data-msg-id="${mid}">${escapeHtml(t(m.key))}</button>`,
      )
      .join("");

    return `<div class="ap-card tone-${card.tone}" data-whatif-proposal="true">
      ${head(Icons.gitBranch)}
      <label class="ap-field">
        <span>${escapeHtml(t("agent.branchDraftTitle"))}</span>
        <input type="text" data-branch-field="title" data-msg-id="${mid}" value="${escapeHtml(b.title ?? "")}" />
      </label>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.branchDraftPivot"))}</span>
        ${pivotSelectHtml}
      </label>
      <div class="ap-field">
        <span>${escapeHtml(t("agent.branchDraftRelation"))}</span>
        <div class="ap-branch-rel-group">${relButtonsHtml}</div>
      </div>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.branchDraftHypothesis"))}</span>
        <textarea data-branch-field="hypothesis" data-msg-id="${mid}" rows="2">${escapeHtml(b.hypothesis)}</textarea>
      </label>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.branchDraftDecision"))}</span>
        <textarea data-branch-field="decision" data-msg-id="${mid}" rows="2" placeholder="${escapeHtml(t("agent.branchDraftDecisionPlaceholder"))}">${escapeHtml(b.decision)}</textarea>
      </label>
      <div class="ap-card-foot">
        <span class="ap-card-note">${escapeHtml(t("agent.mainUntouched"))}</span>
        <span class="ap-card-actions"><button type="button" class="ap-card-btn primary" data-card-action="create-branch" data-msg-id="${mid}">${Icons.gitBranch}<span>${escapeHtml(t("agent.createBranch"))}</span></button></span>
      </div>
    </div>`;
  }

  if (card.kind === "principle_draft" && card.draft) {
    if (card.done) return "";
    const d = card.draft;
    const disabled = card.submitting ? " disabled" : "";
    const sources = d.candidates
      .map((c) => {
        const on = d.sources.includes(c.id);
        const summary = formatNodeHumanSummary(c.id, 14);
        const tip = formatNodeIdHoverTooltip(c.id, { includeContent: true, includePurpose: true }) || c.label;
        return `<button type="button" class="ap-source-chip st-${escapeHtml(c.status)} ${on ? "on" : ""}" data-card-action="toggle-source"${disabled} data-msg-id="${mid}" data-source-id="${escapeHtml(c.id)}" title="${escapeHtml(tip)}" data-ks-tooltip="${escapeHtml(tip)}" data-ks-tooltip-mode="always">${on ? Icons.check : Icons.hash}<span>${escapeHtml(summary)}</span></button>`;
      })
      .join("");
    return `<div class="ap-card tone-${card.tone}">
      ${head(Icons.scale)}
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftTitle"))}</span>
        <input type="text" data-draft-field="title"${disabled} data-msg-id="${mid}" value="${escapeHtml(d.title)}" />
      </label>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftContent"))}</span>
        <textarea data-draft-field="content"${disabled} data-msg-id="${mid}" rows="4">${escapeHtml(d.content)}</textarea>
      </label>
      <div class="ap-field">
        <span>${escapeHtml(t("agent.draftSources"))}</span>
        <div class="ap-source-list">${sources}</div>
      </div>
      <div class="ap-card-foot">
        <span class="ap-card-note">principles/core-principles.md</span>
        <span class="ap-card-actions"><button type="button" class="ap-card-btn primary" data-card-action="write-principle"${disabled} data-msg-id="${mid}">${Icons.scale}<span>${escapeHtml(t("agent.draftWrite"))}</span></button></span>
      </div>
    </div>`;
  }
  return "";
}

function renderAgentEmptyState(): string {
  if (!wb.SNAP) return "";
  const ov = wb.SNAP.overview;
  const onboard = resolveProjectOnboardingState(wb.SNAP);
  const mainNodes = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const stale = mainNodes.filter((n) => n.status === "stale");
  const pivot = stale[0] ?? mainNodes.find((n) => n.class === "decision");

  if (onboard.kind === "imported_sources") {
    const selectedCount = wb.selectedOnboardingSources.size;
    const sourceItemsHtml = onboard.candidateSources
      .slice(0, 8)
      .map((src) => {
        const checked = wb.selectedOnboardingSources.has(src.relPath);
        const shortPath = src.relPath.replace(/^sources\//, "");
        return `<label class="ap-onboard-source-item${checked ? " is-selected" : ""}" title="${escapeHtml(src.relPath)}">
          <input type="checkbox" data-onboard-source="${escapeHtml(src.relPath)}"${checked ? " checked" : ""} />
          <span class="ap-onboard-source-name">${escapeHtml(shortPath)}</span>
        </label>`;
      })
      .join("");
    const primaryAction =
      selectedCount > 0
        ? `<button type="button" class="ks-modal-submit-btn" data-onboard="scan_selected" aria-haspopup="dialog">${escapeHtml(tf("agent.onboardScanSelectedBtn", { n: selectedCount }))}</button>`
        : `<button type="button" class="ks-modal-submit-btn" data-onboard="scan_plan" aria-haspopup="dialog">${escapeHtml(t("agent.onboardScanPlanBtn"))}</button>`;
    const secondaryScanAll =
      selectedCount > 0
        ? `<button type="button" class="ks-btn" data-onboard="scan_plan" aria-haspopup="dialog">${escapeHtml(t("agent.onboardScanPlanBtn"))}</button>`
        : "";
    return `<div class="ap-empty">
      <div class="ap-onboard-card" data-onboard-kind="imported_sources">
        <span class="ap-onboard-badge"><span>${escapeHtml(tf("agent.onboardImportedBadge", { n: onboard.unextractedSources || onboard.totalSources }))}</span></span>
        <div class="ap-onboard-title">${escapeHtml(tf("agent.onboardImportedTitle", { name: onboard.projectName }))}</div>
        <p class="ap-onboard-desc">${escapeHtml(t("agent.onboardImportedDesc"))}</p>
        ${
          sourceItemsHtml
            ? `<div class="ap-onboard-source-hint">${escapeHtml(t("agent.onboardSelectHint"))}</div>
               <div class="ap-onboard-source-list">${sourceItemsHtml}</div>`
            : ""
        }
        <div class="ap-onboard-actions">
          ${primaryAction}
          ${secondaryScanAll}
          <button type="button" class="ks-btn" data-onboard="direct_chat">${escapeHtml(t("agent.onboardDirectChatBtn"))}</button>
        </div>
      </div>
      <div class="ap-suggest-list">
        <button type="button" class="ap-suggest" data-suggest="skill:mode_design" data-ks-tooltip="${escapeHtml(t("agent.suggestCustomMode"))}" data-ks-tooltip-mode="overflow">${Icons.layers}<span>${escapeHtml(t("agent.suggestCustomMode"))}</span></button>
      </div>
      <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
    </div>`;
  }

  if (onboard.kind === "empty_kickoff") {
    return `<div class="ap-empty">
      <div class="ap-onboard-card" data-onboard-kind="empty_kickoff">
        <span class="ap-onboard-badge is-empty"><span>${escapeHtml(t("agent.onboardEmptyBadge"))}</span></span>
        <div class="ap-onboard-title">${escapeHtml(tf("agent.onboardEmptyTitle", { name: onboard.projectName }))}</div>
        <p class="ap-onboard-desc">${escapeHtml(t("agent.onboardEmptyDesc"))}</p>
        <div class="ap-onboard-actions">
          <button type="button" class="ks-modal-submit-btn" data-onboard="kickoff" aria-haspopup="dialog">${escapeHtml(t("agent.onboardKickoffBtn"))}</button>
          <button type="button" class="ks-btn" data-onboard="direct_chat">${escapeHtml(t("agent.onboardDirectChatBtn"))}</button>
        </div>
      </div>
      <div class="ap-suggest-list">
        <button type="button" class="ap-suggest" data-suggest="skill:mode_design" data-ks-tooltip="${escapeHtml(t("agent.suggestCustomMode"))}" data-ks-tooltip-mode="overflow">${Icons.layers}<span>${escapeHtml(t("agent.suggestCustomMode"))}</span></button>
      </div>
      <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
    </div>`;
  }

  const suggestions: Array<{ icon: string; label: string; run: string; arg?: string }> = [];
  const unclassifiedTotal = (ov.unclassified_kinds ?? []).reduce((acc, u) => acc + u.count, 0);
  if (unclassifiedTotal >= 3) {
    suggestions.push({
      icon: Icons.layers,
      label: tf("agent.suggestClassifyKinds", { n: unclassifiedTotal }),
      run: "skill:mode_design",
    });
  }
  if (onboard.unextractedSources > 0) {
    suggestions.push({
      icon: Icons.extractNodes,
      label: tf("agent.onboardUnextractedSuggest", { n: onboard.unextractedSources }),
      run: "skill:onboard_project",
    });
  }
  if (stale.length > 0) {
    suggestions.push({ icon: Icons.search, label: tf("agent.suggestStale", { n: stale.length }), run: "skill:inspect_stale" });
  }
  suggestions.push({ icon: Icons.activity, label: t("agent.suggestSummary"), run: "skill:audit_project" });
  if (pivot) {
    const pivotSummary = formatNodeHumanSummary(pivot.node_id, 14);
    const pivotLabel = pivotSummary.startsWith("#")
      ? pivotSummary
      : wb.currentLang === "zh"
        ? `「${pivotSummary}」`
        : `"${pivotSummary}"`;
    suggestions.push({
      icon: Icons.gitBranch,
      label: tf("agent.suggestWhatIf", { id: pivotLabel }),
      run: "skill:propose_what_if",
      arg: `#${cleanNodeIdOf(pivot.node_id)}`,
    });
  }
  if (unclassifiedTotal < 3) {
    suggestions.push({
      icon: Icons.layers,
      label: t("agent.suggestCustomMode"),
      run: "skill:mode_design",
    });
  }
  if (ov.falsified_nodes > 0) {
    suggestions.push({ icon: Icons.scale, label: t("agent.suggestDistill"), run: "skill:distill_principle" });
  } else if (wb.SNAP.entity_names[0]) {
    suggestions.push({
      icon: Icons.users,
      label: tf("agent.suggestEntity", { e: wb.SNAP.entity_names[0] }),
      run: "skill:trace_entities",
      arg: wb.SNAP.entity_names[0],
    });
  }

  return `<div class="ap-empty">
    <div class="ap-empty-head">
      <div class="ap-empty-title">${escapeHtml(t("agent.emptyTitle"))}</div>
      <div class="ap-empty-sub">${escapeHtml(onboard.projectName)}</div>
      <div class="ap-empty-stats">
        <span><b>${wb.SNAP.vault_files.length}</b>${escapeHtml(t("ov.docs"))}</span>
        <span class="st-active"><b>${ov.active_nodes}</b>${escapeHtml(t("ov.active"))}</span>
        <span class="st-stale"><b>${ov.stale_nodes}</b>${escapeHtml(t("ov.stale"))}</span>
        <span class="st-falsified"><b>${ov.falsified_nodes}</b>${escapeHtml(t("ov.falsified"))}</span>
      </div>
    </div>
    <div class="ap-suggest-list">
      ${suggestions
        .slice(0, 5)
        .map(
          (s) =>
            `<button type="button" class="ap-suggest" data-suggest="${escapeHtml(s.run)}"${s.arg ? ` data-suggest-arg="${escapeHtml(s.arg)}"` : ""} data-ks-tooltip="${escapeHtml(s.label)}" data-ks-tooltip-mode="overflow">${s.icon}<span>${escapeHtml(s.label)}</span></button>`,
        )
        .join("")}
    </div>
    <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
  </div>`;
}

let conversationBarSignature = "";
let sendBtnSignature = "";
/** What the feed showed at its last full render, to tell a re-render from new content. */
let lastRenderedFeed: { firstId: string | undefined; length: number } = { firstId: undefined, length: 0 };

/** True while the currently visible conversation has an active in-flight agent turn. */
export function isActiveAgentSessionBusy(): boolean {
  if (!wb.SNAP) return false;
  const branchId = wb.SNAP.active_branch_id || "main";
  const convId = piAgentRuntime.getActiveConversationId(wb.SNAP.active_project_id, branchId);
  return piAgentRuntime.isSessionBusy(wb.SNAP.active_project_id, branchId, convId);
}

/** Syncs `#agent-send-btn` between Send (idle) and Stop (active conversation generating). */
export function syncAgentComposerSendButton(): void {
  if (typeof document === "undefined") return;
  const btn = document.getElementById("agent-send-btn") as HTMLButtonElement | null;
  if (!btn) return;
  const busy = isActiveAgentSessionBusy();
  const byokOff = document.getElementById("agent-panel-view")?.getAttribute("data-byok-ready") === "false";
  const nextMode = busy ? "stop" : "send";
  const sig = `${nextMode}|${byokOff ? "off" : "on"}|${wb.currentLang}`;
  if (sig === sendBtnSignature && btn.dataset.mode === nextMode) return;
  sendBtnSignature = sig;
  btn.dataset.mode = nextMode;
  btn.classList.toggle("is-stop", busy);
  if (busy) {
    btn.disabled = false;
    btn.innerHTML = Icons.stop;
    btn.title = t("agent.stopGenerating");
    btn.setAttribute("aria-label", t("agent.stopGenerating"));
  } else {
    btn.disabled = byokOff;
    btn.innerHTML = Icons.send;
    btn.title = "Enter";
    btn.setAttribute("aria-label", t("agent.send"));
  }
}

/** Names the open conversation in `#agent-conversation-bar` (`agent.newConversation` until it has a title). */
export function renderAgentConversationBar() {
  syncAgentComposerSendButton();
  if (typeof document === "undefined") return;
  const titleEl = document.getElementById("agent-conversation-title");
  if (!titleEl || !wb.SNAP) return;
  const branch = wb.SNAP.active_branch_id || "main";
  const title = piAgentRuntime.getActiveConversationTitle(wb.SNAP.active_project_id, branch) || t("agent.newConversation");
  const activeKey = getActiveAgentSessionKey();
  const bgBusyCount = piAgentRuntime.getBusySessionKeys().filter((k) => k !== activeKey).length;
  const bgConfirmCount = getBackgroundPendingConfirmCount(activeKey);
  const sig = `${wb.currentLang}|${title}|${bgBusyCount}|${bgConfirmCount}`;
  if (sig === conversationBarSignature) return;
  conversationBarSignature = sig;
  titleEl.textContent = title;
  const btn = titleEl.closest("button");
  if (btn) {
    const background = bgBusyCount > 0 ? tf("agent.backgroundRunning", { n: bgBusyCount }) : "";
    const approval = bgConfirmCount > 0 ? t("agent.conversationNeedsConfirm") : "";
    const activity = document.getElementById("agent-conversation-activity");
    if (activity) {
      activity.textContent = approval || background;
      activity.hidden = !approval && !background;
    }
    const detail = [approval, background].filter(Boolean).join(" ");
    btn.setAttribute("title", `${t("agent.conversations")}: ${title}${detail ? ` (${detail})` : ""}`);
    btn.setAttribute("data-bg-busy", bgBusyCount > 0 ? "true" : "false");
    btn.setAttribute("data-bg-confirm", bgConfirmCount > 0 ? "true" : "false");
  }
}

// Track only the visible session's live action group. A full feed repaint replaces
// the DOM nodes even if the same approval is still pending.
function syncApprovalTarget(feed: HTMLElement) {
  const previous = agentStore.getState().pendingApproval;
  if (!pendingConfirms.size && !previous) return;
  const groups = feed.querySelectorAll<HTMLElement>('.ap-confirm[data-confirm-state="pending"] .ap-card-actions');
  const actions = groups[0];
  if (previous?.actions !== actions || previous?.count !== groups.length) {
    agentStore.setState({ pendingApproval: actions ? { actions, count: groups.length } : null });
  }
}

let renderedReferenceView = "";

export function renderAgentChatFeed(force = false) {
  const feedEl = document.getElementById("agent-chat-feed");
  if (!feedEl || !wb.SNAP) return;
  syncAgentProjectScope();
  renderAgentConversationBar();
  const uncSig = (wb.SNAP.overview.unclassified_kinds ?? []).map((u) => `${u.kind}:${u.count}`).join(",");
  const emptySig =
    wb.agentChatHistory.length === 0
      ? `${wb.SNAP.active_project_id}:${wb.SNAP.overview.stale_nodes}:${wb.SNAP.overview.falsified_nodes}:${wb.SNAP.overview.active_nodes}:${wb.SNAP.vault_files.length}:${wb.SNAP.overview.source_inventory?.unextracted_sources ?? -1}:${[...wb.selectedOnboardingSources].sort().join(",")}:${uncSig}`
      : "";
  const sig = `${wb.currentLang}|${wb.agentFeedVersion}|${getEntityAvatarStoreVersion()}|${wb.agentChatHistory.length}|${emptySig}`;
  const view = `${wb.SNAP.scrubber_timestamp ?? "LIVE"}|${wb.SNAP.revisions?.scene}`;
  const referencesChanged = renderedReferenceView !== view;
  renderedReferenceView = view;
  if (!force && sig === wb.agentFeedSignature) {
    if (referencesChanged) refreshNodeRefWarnings(feedEl);
    return;
  }
  wb.agentFeedSignature = sig;

  if (wb.agentChatHistory.length === 0) {
    feedEl.innerHTML = renderAgentEmptyState();
    syncApprovalTarget(feedEl);
    lastRenderedFeed = { firstId: undefined, length: 0 };
    return;
  }

  const before = {
    scrollTop: feedEl.scrollTop,
    scrollHeight: feedEl.scrollHeight,
    clientHeight: feedEl.clientHeight,
  };
  const next = { firstId: wb.agentChatHistory[0]?.id, length: wb.agentChatHistory.length };
  feedEl.innerHTML = wb.agentChatHistory.map(renderAgentMessageHtml).join("");
  syncApprovalTarget(feedEl);
  // A re-render (language switch, a card updated) leaves a scrolled-up reader where they were.
  const where = feedScrollAfterRender({
    ...before,
    prevFirstId: lastRenderedFeed.firstId,
    nextFirstId: next.firstId,
    prevLength: lastRenderedFeed.length,
    nextLength: next.length,
  });
  feedEl.scrollTop = where === "bottom" ? feedEl.scrollHeight : before.scrollTop;
  lastRenderedFeed = next;
  hydrateAgentModeDraftCards(feedEl);
}

const modeDraftValidationCache = new Map<
  string,
  { validation: ModeDraftValidation | null; preview: ModeChangePreview | null }
>();

function renderModeDraftCardPreviewText(
  cardEl: HTMLElement,
  entry: { validation: ModeDraftValidation | null; preview: ModeChangePreview | null },
): void {
  const titleSpan = cardEl.querySelector<HTMLElement>(".ap-card-title > span");
  if (titleSpan) titleSpan.textContent = t("agent.modeDraftTitle");
  const saveSpan = cardEl.querySelector<HTMLElement>('[data-mode-draft-action="save-library"] > span');
  if (saveSpan) saveSpan.textContent = t("agent.modeDraftSaveLib");
  const applySpan = cardEl.querySelector<HTMLElement>('[data-mode-draft-action="apply-project"] > span');
  if (applySpan) applySpan.textContent = t("agent.modeDraftApplyProj");

  const previewEl = cardEl.querySelector<HTMLElement>("[data-mode-draft-preview]");
  if (!previewEl) return;
  const { validation, preview } = entry;
  if (!validation) return;
  if (!validation.valid) {
    previewEl.setAttribute("data-state", "error");
    previewEl.textContent = validation.errors.join(wb.currentLang === "zh" ? "；" : "; ");
    return;
  }
  const resolved = validation.resolved;
  const clsCount = resolved
    ? new Set(Object.values(resolved.kinds ?? {}).map((k) => k.class)).size
    : 0;
  const kindsCount = resolved ? Object.keys(resolved.kinds ?? {}).length : 0;
  const parts = [tf("agent.modeDraftValidOk", { classes: clsCount, kinds: kindsCount })];
  if (preview && preview.valid && preview.total_nodes > 0) {
    parts.push(
      tf("agent.modeDraftImpact", {
        newly: preview.newly_classified,
        changed: preview.class_changed,
      }),
    );
  }
  previewEl.setAttribute("data-state", "ok");
  previewEl.textContent = parts.join(wb.currentLang === "zh" ? "；" : "; ");
}

function hydrateAgentModeDraftCards(feedEl: HTMLElement): void {
  const cards = feedEl.querySelectorAll<HTMLElement>('[data-mode-draft-card="true"]');
  if (cards.length === 0) return;
  cards.forEach((cardEl) => {
    const parentMsg = cardEl.closest("pi-assistant-message");
    if (parentMsg?.getAttribute("data-streaming") === "true") {
      return;
    }
    const rawYaml = cardEl.querySelector<HTMLElement>("[data-mode-yaml]")?.textContent?.trim() ?? "";
    if (!rawYaml) return;
    const cacheKey = `${wb.SNAP?.active_project_id ?? ""}:${wb.SNAP?.active_mode_schema?.id ?? ""}::${rawYaml}`;
    const cached = modeDraftValidationCache.get(cacheKey);
    if (cached) {
      renderModeDraftCardPreviewText(cardEl, cached);
      return;
    }
    void (async () => {
      const valRes = await callIpcResult("validate_mode_draft", { yaml: rawYaml });
      const validation = valRes.result;
      let preview: ModeChangePreview | null = null;
      if (validation?.valid && wb.SNAP?.has_active_project !== false) {
        const prevRes = await callIpcResult("preview_mode_change", {
          mode_id: validation.id || "",
          yaml: rawYaml,
        });
        preview = prevRes.result;
      }
      const entry = { validation, preview };
      modeDraftValidationCache.set(cacheKey, entry);
      if (cardEl.isConnected) {
        renderModeDraftCardPreviewText(cardEl, entry);
      }
    })();
  });
}

function isMessageThinkingActive(msg: AgentChatMessage): boolean {
  return Boolean(msg.streaming && !(msg.markdownBody && msg.markdownBody.trim()));
}

function renderStreamingDotsHtml(): string {
  return `<span class="ap-streaming" role="status" aria-label="${escapeHtml(t("agent.streaming"))}"><i></i><i></i><i></i></span>`;
}

function renderCaptureAction(msg: AgentChatMessage): string {
  if (msg.streaming || msg.aborted || msg.errorText ||
      !(msg.role === "user" ? msg.userText : msg.markdownBody)?.trim()) return "";
  const id = escapeHtml(msg.id);
  if (msg.savedNote && msg.savedNote.scope === captureScope(wb.SNAP)) {
    return `<span class="ap-saved-note">
      <button type="button" class="ap-capture-message" data-open-note="${id}" title="${escapeHtml(msg.savedNote.path)}">${Icons.check}${escapeHtml(t("capture.openSaved"))}</button>
      <button type="button" class="ap-capture-message" data-capture-message="${id}" data-save-copy>${escapeHtml(t("capture.saveCopy"))}</button>
    </span>`;
  }
  return `<button type="button" class="ap-capture-message" data-capture-message="${id}">${Icons.sourceNote}${escapeHtml(t("capture.message"))}</button>`;
}

function renderAgentMessageHtml(msg: AgentChatMessage, index: number, messages: AgentChatMessage[]): string {
  if (msg.kind === "notice") {
    return `<div class="ap-msg ap-notice" role="status" data-msg-id="${escapeHtml(msg.id)}">${Icons.gitBranch}<span>${msg.htmlBody}</span></div>`;
  }
  const capture = renderCaptureAction(msg);
  if (msg.role === "user") {
    const ctx = msg.context?.length
      ? `<div class="ap-user-ctx" role="group" aria-label="${escapeHtml(t("agent.ctxSent"))}">${msg.context.map((it) => renderContextChipHtml(it, "", false)).join("")}</div>`
      : "";
    return `<pi-user-message class="ap-msg ap-user" data-pi-component="user-message">${ctx}<div class="ap-bubble">${msg.htmlBody}</div>${capture}</pi-user-message>`;
  }
  const thinkingHtml = renderPiThinkingBlockHtml(msg.thinkingText, wb.currentLang, escapeHtml, {
    thinkingActive: isMessageThinkingActive(msg),
  });
  const traceHtml = renderPiToolTraceBlockHtml(
    {
      traces: msg.trace,
      traceSummary: msg.traceSummary,
      traceMs: msg.traceMs,
      providerUsed: msg.providerUsed,
      modelUsed: msg.modelUsed,
    },
    escapeHtml,
  );
  const followHtml = renderChipButtons(msg.followUps, "ap-followup", msg.id);
  const providerAttr = sanitizeVisibleProviderLabel(msg.providerUsed);
  const modelAttr = sanitizeVisibleModelLabel(msg.modelUsed);
  const providerDataAttr = providerAttr ? ` data-pi-provider="${escapeHtml(providerAttr)}"` : "";
  const modelDataAttr = modelAttr ? ` data-pi-model="${escapeHtml(modelAttr)}"` : "";
  return `<pi-assistant-message class="ap-msg ap-agent" data-pi-component="assistant-message" data-msg-id="${escapeHtml(msg.id)}"${providerDataAttr}${modelDataAttr}${msg.streaming ? ' data-streaming="true"' : ""}>
        ${thinkingHtml}
        ${traceHtml}
        <div class="ap-body">${renderAgentBodyHtml(msg, messages[index - 1])}</div>
        ${(msg.confirmations ?? []).map((c) => renderConfirmCard(msg.id, c)).join("")}
        ${renderAgentResultCard(msg)}
        ${capture}
        ${followHtml ? `<div class="ap-followups">${followHtml}</div>` : ""}
      </pi-assistant-message>`;
}

function renderAgentBodyContentHtml(msg: AgentChatMessage): string {
  const body = msg.markdownBody !== undefined ? renderAgentMarkdown(msg.markdownBody) : msg.htmlBody;
  const suggestions = (msg.trace ?? []).flatMap(({ suggestion }) => {
    if (!suggestion) return [];
    const { action, value } = suggestion;
    const label = tf("agent.guideOpen", { target: value });
    return [`<button type="button" class="ap-followup" data-guide-open="${escapeHtml(action)}" data-guide-value="${escapeHtml(value)}" title="${escapeHtml(label)}">${Icons.arrowRight}<span>${escapeHtml(label)}</span></button>`];
  });
  return linkifyAgentRefs(body) + (suggestions.length
    ? `<div class="ap-followups">${[...new Set(suggestions)].join("")}</div>` : "");
}

function renderTurnError(msg: AgentChatMessage, previous?: AgentChatMessage): string {
  if (!msg.errorText || msg.aborted) return "";
  const connection = /connection refused|connect error|failed to connect|network error|failed to fetch|could not connect|dns error/i.test(msg.errorText);
  const restore = previous?.role === "user" && previous.userText?.trim()
    ? `<button type="button" class="ap-card-btn" data-restore-input="${escapeHtml(previous.id)}">${escapeHtml(t("agent.restoreInput"))}</button>` : "";
  return `<div class="ap-error">
    <p>${escapeHtml(t(connection ? "agent.connectionFailed" : "agent.requestFailed"))}</p>
    <details><summary>${escapeHtml(t("agent.errorDetails"))}</summary>${escapeHtml(msg.errorText)}</details>
    <div class="ap-recovery-actions">${restore}<button type="button" class="ap-card-btn ghost" data-check-connection>${escapeHtml(t("agent.checkConnection"))}</button></div>
  </div>`;
}

function renderAgentBodyHtml(msg: AgentChatMessage, previous?: AgentChatMessage): string {
  const pending = !msg.streaming || msg.confirmations?.some(c => c.state === "pending") ? ""
    : msg.retry ? `<span class="ap-retry" role="status">${escapeHtml(tf("agent.retrying", msg.retry))}</span>`
    : renderStreamingDotsHtml();
  const stopped = !msg.streaming && msg.aborted ? `<p class="ap-stopped">${escapeHtml(t("agent.stopped"))}</p>` : "";
  const error = renderTurnError(msg, previous);
  return `<div class="ap-body-content">${renderAgentBodyContentHtml(msg)}</div>${pending}${stopped}${error}`;
}

function renderConfirmCard(msgId: string, card: AgentConfirmCard): string {
  const ids = `data-msg-id="${escapeHtml(msgId)}" data-confirm-id="${escapeHtml(card.id)}"`;
  const actions =
    card.state === "pending"
      ? `<span class="ap-card-note">${escapeHtml(t("agent.confirmHint"))}</span>
         <div class="ap-card-actions"><button type="button" class="ap-card-btn ghost" data-confirm-action="deny" ${ids}>${Icons.undo}<span>${escapeHtml(t("agent.confirmDeny"))}</span></button>
         <button type="button" class="ap-card-btn primary" data-confirm-action="allow" ${ids}>${Icons.check}<span>${escapeHtml(t("agent.confirmAllow"))}</span></button></div>`
      : `<span class="ap-card-status">${card.state === "allowed" ? Icons.check : Icons.undo}<span>${escapeHtml(t(card.state === "allowed" ? "agent.confirmAllowed" : "agent.confirmDenied"))}</span></span>`;
  return `<div class="ap-card ap-confirm tone-${card.risk === "danger" ? "rose" : "gold"}" data-confirm-state="${card.state}">
      <div class="ap-card-head">
        <span class="ap-card-title">${card.risk === "danger" ? Icons.activity : Icons.edit}<span>${escapeHtml(card.title)}</span></span>
        <span class="ap-card-meta">${escapeHtml(t(card.risk === "danger" ? "agent.riskDanger" : "agent.riskWrite"))}</span>
      </div>
      ${card.detail ? `<pre class="ap-diff">${escapeHtml(card.detail)}</pre>` : ""}
      <div class="ap-card-foot">${actions}</div>
    </div>`;
}

interface PendingConfirmEntry {
  resolve: (approved: boolean) => void;
  sessionKey: string;
  messageId: string;
  origin: ReturnType<typeof conversationScope>;
}

const pendingConfirms = new Map<string, PendingConfirmEntry>();
const confirmStateListeners = new Set<() => void>();

export function onAgentConfirmStateChange(listener: () => void): () => void {
  confirmStateListeners.add(listener);
  return () => confirmStateListeners.delete(listener);
}

function notifyConfirmStateChange() {
  renderAgentConversationBar();
  for (const listener of confirmStateListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

export function getPendingConfirmationConversationIds(projectId: string, branchId: string): Set<string> {
  const prefix = agentSessionFeedKey(projectId, branchId, "");
  const ids = new Set<string>();
  for (const entry of pendingConfirms.values()) {
    if (entry.sessionKey.startsWith(prefix)) {
      ids.add(entry.sessionKey.slice(prefix.length));
    }
  }
  return ids;
}

function getBackgroundPendingConfirmCount(activeKey: string): number {
  const sessions = new Set<string>();
  for (const entry of pendingConfirms.values()) {
    if (entry.sessionKey !== activeKey) sessions.add(entry.sessionKey);
  }
  return sessions.size;
}

function hasLostScenario(origin: ReturnType<typeof conversationScope>): boolean {
  if (!origin.targetGeneration || !wb.SNAP?.overview?.what_if_details ||
      origin.project_id !== wb.SNAP.active_project_id ||
      origin.project_root !== (wb.SNAP.active_project_root ?? "")) return false;
  return conversationGeneration(branchGeneration(wb.SNAP, origin.branch_id)) !== origin.targetGeneration;
}

/** Shows an approval card in the streaming message (even if running in the background) and resolves with the user's decision. */
export function askAgentConfirmation(
  messageId: string,
  card: Omit<AgentConfirmCard, "id" | "state">,
  targetSessionKey?: string,
  origin = conversationScope(),
): Promise<boolean> {
  if (hasLostScenario(origin)) return Promise.resolve(false);
  const activeKey = getActiveAgentSessionKey();
  const key = targetSessionKey ?? activeKey;
  const msg = findAgentMessageInSession(key, messageId);
  if (!msg) return Promise.resolve(false);
  const id = `confirm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  patchStreamingAgentMessage(
    messageId,
    { confirmations: [...(msg.confirmations ?? []), { ...card, id, state: "pending" }] },
    key,
  );
  if (key !== activeKey) {
    const title = piAgentRuntime.getSessionTitleByKey(key) || t("agent.conversationUntitled");
    showToast(tf("agent.backgroundConfirmNeeded", { title }), "AGENT");
  }
  return new Promise((resolve) => {
    pendingConfirms.set(id, { resolve, sessionKey: key, messageId, origin });
    notifyConfirmStateChange();
  });
}

export function answerAgentConfirmation(messageId: string, confirmId: string, approved: boolean) {
  const entry = pendingConfirms.get(confirmId);
  if (!entry) return;
  pendingConfirms.delete(confirmId);
  const targetMsgId = entry.messageId || messageId;
  const msg = findAgentMessageInSession(entry.sessionKey, targetMsgId);
  if (msg) {
    patchStreamingAgentMessage(
      targetMsgId,
      {
        confirmations: (msg.confirmations ?? []).map((c) =>
          c.id === confirmId ? { ...c, state: approved ? "allowed" : "denied" } : c,
        ),
      },
      entry.sessionKey,
    );
  }
  notifyConfirmStateChange();
  entry.resolve(approved);
}

/** Denies any pending confirmation cards belonging to `sessionKey` (used when aborting a turn). */
export function cancelPendingConfirmationsForSession(sessionKey: string): void {
  for (const [confirmId, entry] of [...pendingConfirms.entries()]) {
    if (entry.sessionKey === sessionKey) {
      answerAgentConfirmation(entry.messageId, confirmId, false);
    }
  }
}

// ── Streaming: patch the live message in place, at most once per frame ──

const pendingStreamPatches = new Set<string>();
let streamPatchFrame = 0;

const patchedTraceHtmlCache = new WeakMap<Element, string>();
const patchedBodyKeyCache = new WeakMap<Element, string>();
const patchedConfirmHtmlCache = new WeakMap<Element, string>();

function findDirectChild(
  parent: Element,
  match: (child: HTMLElement) => boolean,
): HTMLElement | undefined {
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i] as HTMLElement | undefined;
    if (child && match(child)) return child;
  }
  return undefined;
}

function syncElementAttr(el: HTMLElement, name: string, value: string | null): void {
  const prev = el.getAttribute(name);
  if (value === null) {
    if (prev !== null) el.removeAttribute(name);
  } else if (prev !== value) {
    el.setAttribute(name, value);
  }
}

function parseFragmentNodes(html: string): DocumentFragment {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl.content;
}

function parseFragmentElement(html: string): HTMLElement | null {
  return parseFragmentNodes(html).firstElementChild as HTMLElement | null;
}

function patchAssistantMessageElementInPlace(el: HTMLElement, msg: AgentChatMessage): void {
  const providerAttr = sanitizeVisibleProviderLabel(msg.providerUsed) || null;
  const modelAttr = sanitizeVisibleModelLabel(msg.modelUsed) || null;
  syncElementAttr(el, "data-pi-provider", providerAttr);
  syncElementAttr(el, "data-pi-model", modelAttr);
  syncElementAttr(el, "data-streaming", msg.streaming ? "true" : null);

  const thinkingEl = findDirectChild(el, (c) => c.tagName.toLowerCase() === "pi-thinking-block");
  const traceEl = findDirectChild(el, (c) => c.tagName.toLowerCase() === "pi-tool-message");
  let bodyEl = findDirectChild(el, (c) => c.classList.contains("ap-body"));

  // 1. Thinking slot (preserving <details> open state and node identity)
  const hasThinking = Boolean(msg.thinkingText && msg.thinkingText.trim());
  const thinkingActive = isMessageThinkingActive(msg);
  if (!hasThinking) {
    thinkingEl?.remove();
  } else if (thinkingEl) {
    syncElementAttr(thinkingEl, "data-thinking-active", thinkingActive ? "true" : null);
    const nextLabel = formatPiThinkingLabel(wb.currentLang, thinkingActive);
    const labelEl = thinkingEl.querySelector<HTMLElement>(".ap-thinking-label");
    if (labelEl && labelEl.textContent !== nextLabel) {
      labelEl.textContent = nextLabel;
    }
    const thinkingBodyEl = thinkingEl.querySelector<HTMLElement>(".ap-thinking-body");
    if (thinkingBodyEl && thinkingBodyEl.textContent !== msg.thinkingText) {
      thinkingBodyEl.textContent = msg.thinkingText ?? "";
    }
  } else {
    const nextThinking = parseFragmentElement(
      renderPiThinkingBlockHtml(msg.thinkingText, wb.currentLang, escapeHtml, { thinkingActive }),
    );
    if (nextThinking) {
      el.insertBefore(nextThinking, traceEl ?? bodyEl ?? null);
    }
  }

  // 2. Tool trace slot
  const traceHtml = renderPiToolTraceBlockHtml(
    {
      traces: msg.trace,
      traceSummary: msg.traceSummary,
      traceMs: msg.traceMs,
      providerUsed: msg.providerUsed,
      modelUsed: msg.modelUsed,
    },
    escapeHtml,
  );
  if (!traceHtml) {
    traceEl?.remove();
  } else if (!traceEl || patchedTraceHtmlCache.get(traceEl) !== traceHtml) {
    const wasOpen = traceEl?.querySelector("details")?.open ?? false;
    const nextTrace = parseFragmentElement(traceHtml);
    if (nextTrace) {
      const nextDetails = nextTrace.querySelector("details");
      if (nextDetails) nextDetails.open = wasOpen;
      if (traceEl) {
        traceEl.replaceWith(nextTrace);
      } else {
        el.insertBefore(nextTrace, bodyEl ?? null);
      }
      patchedTraceHtmlCache.set(nextTrace, traceHtml);
    }
  }

  // 3. Body slot (keeping .ap-streaming pulse and .ap-body wrapper untouched)
  if (!bodyEl) {
    bodyEl = document.createElement("div");
    bodyEl.className = "ap-body";
    el.appendChild(bodyEl);
  }
  let contentEl = findDirectChild(bodyEl, (c) => c.classList.contains("ap-body-content"));
  if (!contentEl) {
    contentEl = document.createElement("div");
    contentEl.className = "ap-body-content";
    bodyEl.insertBefore(contentEl, bodyEl.firstChild);
  }
  const bodyInputKey = `${wb.currentLang}|${msg.trace?.length ?? 0}|${msg.markdownBody ?? ""}||${msg.htmlBody}`;
  if (patchedBodyKeyCache.get(contentEl) !== bodyInputKey) {
    const nextBodyHtml = renderAgentBodyContentHtml(msg);
    if (contentEl.innerHTML !== nextBodyHtml) {
      contentEl.innerHTML = nextBodyHtml;
    }
    patchedBodyKeyCache.set(contentEl, bodyInputKey);
  }
  const streamEl = findDirectChild(bodyEl, (c) => c.classList.contains("ap-streaming"));
  const retryEl = findDirectChild(bodyEl, (c) => c.classList.contains("ap-retry"));
  const working = msg.streaming && !msg.confirmations?.some(c => c.state === "pending");
  if (working && msg.retry) {
    const retry = retryEl ?? document.createElement("span");
    retry.className = "ap-retry";
    retry.setAttribute("role", "status");
    retry.textContent = tf("agent.retrying", msg.retry);
    if (!retryEl) bodyEl.appendChild(retry);
  } else retryEl?.remove();
  if (working && !msg.retry) {
    if (!streamEl) {
      const nextStream = parseFragmentElement(renderStreamingDotsHtml());
      if (nextStream) {
        contentEl.insertAdjacentElement("afterend", nextStream);
      }
    }
  } else {
    streamEl?.remove();
  }
  const stoppedEl = findDirectChild(bodyEl, (c) => c.classList.contains("ap-stopped"));
  if (!msg.streaming && msg.aborted) {
    const stoppedText = t("agent.stopped");
    if (stoppedEl) {
      if (stoppedEl.textContent !== stoppedText) stoppedEl.textContent = stoppedText;
    } else {
      const nextStopped = document.createElement("p");
      nextStopped.className = "ap-stopped";
      nextStopped.textContent = stoppedText;
      bodyEl.appendChild(nextStopped);
    }
  } else {
    stoppedEl?.remove();
  }
  const errEl = findDirectChild(bodyEl, (c) => c.classList.contains("ap-error"));
  if (msg.errorText && !msg.aborted) {
    if (!errEl) bodyEl.appendChild(parseFragmentNodes(renderTurnError(msg, wb.agentChatHistory[wb.agentChatHistory.indexOf(msg) - 1])));
  } else errEl?.remove();

  // 4. Confirmations slot
  const confirmsHtml = (msg.confirmations ?? []).map((c) => renderConfirmCard(msg.id, c)).join("");
  const prevConfirmHtml = patchedConfirmHtmlCache.get(el);
  if (prevConfirmHtml === undefined || prevConfirmHtml !== confirmsHtml) {
    if (
      prevConfirmHtml !== undefined ||
      confirmsHtml ||
      findDirectChild(el, (c) => c.classList.contains("ap-confirm"))
    ) {
      for (const child of Array.from(el.children)) {
        if (child.classList.contains("ap-confirm")) child.remove();
      }
      if (confirmsHtml) {
        bodyEl.after(parseFragmentNodes(confirmsHtml));
      }
    }
    patchedConfirmHtmlCache.set(el, confirmsHtml);
  }
}

/** Updates a streaming message in its owning session, and redraws its DOM element when visible. */
export function patchStreamingAgentMessage(
  id: string,
  patch: Partial<AgentChatMessage>,
  targetSessionKey?: string,
) {
  const activeKey = getActiveAgentSessionKey();
  const key = targetSessionKey ?? activeKey;
  const feed = key === activeKey ? ensureSessionFeedBinding(key) : sessionFeeds.get(key);
  if (!feed) return;
  const idx = feed.findIndex((m) => m.id === id);
  if (idx < 0) return;
  feed[idx] = { ...feed[idx], ...patch };
  if (key === activeKey) {
    pendingStreamPatches.add(id);
    if (!streamPatchFrame && typeof requestAnimationFrame === "function") {
      streamPatchFrame = requestAnimationFrame(flushStreamPatches);
    }
  }
}

function flushStreamPatches() {
  streamPatchFrame = 0;
  const feedEl = document.getElementById("agent-chat-feed");
  const ids = [...pendingStreamPatches];
  pendingStreamPatches.clear();
  if (!feedEl) return;
  const pinnedToBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 48;
  let anyNonStreaming = false;
  for (const id of ids) {
    const msg = wb.agentChatHistory.find((m) => m.id === id);
    const el = feedEl.querySelector<HTMLElement>(`pi-assistant-message[data-msg-id="${CSS.escape(id)}"]`);
    if (!msg || !el) continue;
    patchAssistantMessageElementInPlace(el, msg);
    if (!msg.streaming) {
      anyNonStreaming = true;
    }
  }
  syncApprovalTarget(feedEl);
  if (pinnedToBottom) feedEl.scrollTop = feedEl.scrollHeight;
  if (anyNonStreaming) {
    hydrateAgentModeDraftCards(feedEl);
  }
}

/** Flushes pending `patchStreamingAgentMessage` DOM updates synchronously (for deterministic tests). */
export function flushStreamPatchesForTest(): void {
  if (streamPatchFrame && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(streamPatchFrame);
  }
  flushStreamPatches();
}

/** Swaps a message (a finished stream) in place inside its owning session; redraws only if visible. */
export function replaceAgentMessage(
  id: string,
  msg: Omit<AgentChatMessage, "id" | "timestamp">,
  targetSessionKey?: string,
): boolean {
  const activeKey = getActiveAgentSessionKey();
  const key = targetSessionKey ?? activeKey;
  const feed = key === activeKey ? ensureSessionFeedBinding(key) : sessionFeeds.get(key);
  if (!feed) return false;
  const idx = feed.findIndex((m) => m.id === id);
  if (idx < 0) return false;
  feed[idx] = { ...msg, id, timestamp: feed[idx].timestamp };
  if (key === activeKey) {
    pendingStreamPatches.delete(id);
    const feedEl = typeof document !== "undefined" ? document.getElementById("agent-chat-feed") : null;
    const prevEl = feedEl?.querySelector<HTMLElement>(
      `pi-assistant-message[data-msg-id="${CSS.escape(id)}"]`,
    );
    const thinkingOpen = prevEl?.querySelector<HTMLDetailsElement>(".ap-thinking")?.open ?? false;
    const traceOpen = prevEl?.querySelector<HTMLDetailsElement>(".ap-trace")?.open ?? false;
    bumpAgentFeed();
    renderAgentChatFeed(true);
    if (feedEl && (thinkingOpen || traceOpen)) {
      const nextEl = feedEl.querySelector<HTMLElement>(
        `pi-assistant-message[data-msg-id="${CSS.escape(id)}"]`,
      );
      const nextThinking = nextEl?.querySelector<HTMLDetailsElement>(".ap-thinking");
      if (nextThinking && thinkingOpen) nextThinking.open = true;
      const nextTrace = nextEl?.querySelector<HTMLDetailsElement>(".ap-trace");
      if (nextTrace && traceOpen) nextTrace.open = true;
    }
  }
  return true;
}

piAgentRuntime.onBusyChange(() => {
  renderAgentConversationBar();
  syncAgentComposerSendButton();
});

/** Syncs dynamic host-probed hints, MCP live status, and project-rule badges in `<AgentLaunchpadIsland />`. */
export function renderAgentLaunchpadDynamicUi() {
  bumpAgentLaunchpadRev();
}

export function renderAgentPanel() {
  renderAgentContextBar();
  renderAgentChatFeed();
  syncAgentComposerSendButton();
  renderAgentIntentHint();
  renderAgentLaunchpadDynamicUi();
  syncMutationsUnreadBadge();
}
