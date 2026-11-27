// Agent panel rendering: context bar, chat feed, result cards, activity.
import { Icons } from "../../icons.ts";
import { renderPiThinkingBlockHtml, renderPiToolTraceBlockHtml } from "../../piWebUiComponents.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  fileBaseName,
  findSnapNode,
  getAgentComposerInput,
  nowTimeHHMMSS,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ModeChangePreview, ModeDraftValidation } from "../core/types.ts";
import { syncAgentSubviewSlider } from "../drawer/rightDrawer.ts";
import {
  bumpAgentFeed,
  computeAgentContextItems,
  contextChipIcon,
  detectAgentIntent,
  findSlashCommand,
} from "./agentContext.ts";
import { CONTEXT_CHIP_LIMIT, layoutContextChips } from "./agentContextChipsModel.ts";
import { feedScrollAfterRender } from "./agentConversationModel.ts";
import { renderAgentMarkdown } from "./agentMarkdown.ts";
import {
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
} from "./agentOnboardingModel.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { branchSwitchNotice, buildFeedFromTranscript } from "./agentTranscriptFeed.ts";
import {
  AGENT_SLASH_COMMANDS,
  type AgentActionChip,
  type AgentChatMessage,
  type AgentConfirmCard,
  type AgentContextItem,
} from "./agentTypes.ts";

let agentLoadedProjectId = "";
let agentLoadedBranchId = "main";
/** This run's feed of each conversation of the loaded project (cards and follow-ups included). */
const branchFeeds = new Map<string, AgentChatMessage[]>();
const feedKey = (branchId: string, conversationId: string) => `${branchId}::${conversationId}`;

type TranscriptMessages = Parameters<typeof buildFeedFromTranscript>[0];

/** Keeps the open conversation's feed for when the user comes back to it in this run. */
export function stashAgentConversationFeed() {
  const conversation = piAgentRuntime.getActiveConversationId(agentLoadedProjectId, agentLoadedBranchId);
  branchFeeds.set(feedKey(agentLoadedBranchId, conversation), wb.agentChatHistory);
}

/** Shows a conversation just opened: this run's feed of it, else one rebuilt from its transcript. */
export function showAgentConversationFeed(conversationId: string, transcript: unknown[]) {
  const earlier = branchFeeds.get(feedKey(agentLoadedBranchId, conversationId));
  wb.agentChatHistory = earlier ?? buildFeedFromTranscript(transcript as TranscriptMessages);
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

export function forgetAgentConversationFeed(conversationId: string) {
  branchFeeds.delete(feedKey(agentLoadedBranchId, conversationId));
}

export function pushAgentMessage(msg: Omit<AgentChatMessage, "id" | "timestamp"> & { id?: string }) {
  wb.agentChatHistory.push({
    id: msg.id ?? `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowTimeHHMMSS(),
    ...msg,
  } as AgentChatMessage);
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

export function syncAgentUnreadBadge() {
  const badge = document.getElementById("agent-activity-unread");
  if (!badge) return;
  badge.textContent = wb.agentUnreadActivity > 9 ? "9+" : String(wb.agentUnreadActivity);
  badge.classList.toggle("visible", wb.agentUnreadActivity > 0);
  syncAgentSubviewSlider();
}

// ── Project Scope & Context Chips ──

export function syncAgentProjectScope() {
  if (!wb.SNAP) return;
  const activeBranch = wb.SNAP.active_branch_id || "main";
  if (agentLoadedProjectId !== wb.SNAP.active_project_id) {
    agentLoadedProjectId = wb.SNAP.active_project_id;
    agentLoadedBranchId = activeBranch;
    wb.agentChatHistory = [];
    wb.agentPinnedContext = [];
    wb.agentDismissedContext.clear();
    wb.agentLockedNodeId = null;
    branchFeeds.clear();
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, activeBranch);
    bumpAgentFeed();
    void restoreAgentFeed(wb.SNAP.active_project_id, activeBranch);
  } else if (agentLoadedBranchId !== activeBranch) {
    // A running turn finishes in its own branch's feed; the switch lands right after it.
    if (piAgentRuntime.isBusy()) return;
    const from = agentLoadedBranchId;
    stashAgentConversationFeed();
    agentLoadedBranchId = activeBranch;
    const session = piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, activeBranch);
    const notice = branchSwitchNotice(from, activeBranch, session.forkedFromMain);
    const earlier = branchFeeds.get(feedKey(activeBranch, session.conversationId));
    wb.agentChatHistory = [...(earlier ?? []), notice];
    bumpAgentFeed();
    if (!earlier) void restoreBranchFeed(wb.SNAP.active_project_id, activeBranch, notice.id);
  }
}

/** A branch first opened in this run shows its conversation (saved, or forked from main) above the notice. */
async function restoreBranchFeed(projectId: string, branchId: string, noticeId: string) {
  const transcript = await piAgentRuntime.restoreSession(projectId, branchId);
  const untouched = wb.agentChatHistory.length === 1 && wb.agentChatHistory[0].id === noticeId;
  if (agentLoadedProjectId !== projectId || agentLoadedBranchId !== branchId || !untouched) return;
  if (transcript.length === 0) return;
  wb.agentChatHistory = [
    ...buildFeedFromTranscript(transcript as TranscriptMessages),
    ...wb.agentChatHistory,
  ];
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

/**
 * Shows the project's most recent saved (or this run's) conversation after a project switch or a
 * restart. Only into an empty feed of the same project: a turn started meanwhile owns the feed.
 */
async function restoreAgentFeed(projectId: string, branchId: string) {
  const transcript = await piAgentRuntime.openLatestConversation(projectId, branchId);
  if (agentLoadedProjectId !== projectId || wb.agentChatHistory.length > 0 || transcript.length === 0) return;
  wb.agentChatHistory = buildFeedFromTranscript(transcript as TranscriptMessages);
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
  const node = it.kind === "node" ? findSnapNode(it.value) : undefined;
  const statusCls = node ? ` st-${node.status}` : "";
  const origin = it.pinned ? "pinned" : "followed";
  return `<span class="ap-ctx-chip kind-${it.kind}${statusCls} ${origin}${extraClass}" data-ctx-key="${escapeHtml(it.key)}" title="${escapeHtml(it.kind === "node" && node ? node.content : it.value)}">
        ${contextChipIcon(it.kind)}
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
  const sig = `${wb.currentLang}|${contextChipsExpanded}|${items.map((i) => i.key).join(",")}`;
  if (!force && sig === wb.agentContextSignature) return;
  wb.agentContextSignature = sig;

  const layout = layoutContextChips(items, renderedContextKeys, contextChipsExpanded);
  renderedContextKeys = new Set(items.map((it) => it.key));
  bar.classList.toggle("empty", items.length === 0);
  bar.classList.toggle("expanded", contextChipsExpanded);
  bar.setAttribute("aria-label", t("agent.contextLabel"));
  if (items.length === 0) {
    bar.innerHTML = "";
    return;
  }

  const chips = layout.visible.map(({ item, isNew }) => renderContextChipHtml(item, isNew ? " is-new" : "")).join("");
  const toggle =
    layout.hiddenCount > 0
      ? `<button type="button" class="ap-ctx-more" data-ctx-more aria-expanded="false" title="${escapeHtml(t("agent.ctxMore"))}">+${layout.hiddenCount}</button>`
      : contextChipsExpanded
        ? `<button type="button" class="ap-ctx-more" data-ctx-more aria-expanded="true" title="${escapeHtml(t("agent.ctxLess"))}">${Icons.close}</button>`
        : "";
  bar.innerHTML = `<div class="ap-ctx-chips">${chips}${toggle}</div>`;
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
    hint.className = "ap-intent-hint intent-slash";
    hint.innerHTML = `${Icons.slash}<span>${escapeHtml(cmd ? t(`agent.cmd.${cmd.id}.desc`) : t("agent.hintSlash"))}</span>`;
    hint.removeAttribute("data-toggleable");
    return;
  }
  const effective = wb.agentIntentOverride ?? detected;
  hint.setAttribute("data-toggleable", raw.trim() ? "true" : "false");
  hint.title = raw.trim() ? t("agent.hintToggle") : "";
  if (effective === "weave") {
    hint.className = "ap-intent-hint intent-weave";
    hint.innerHTML = `${Icons.edit}<span>${escapeHtml(t("agent.hintWeave"))} ${escapeHtml(fileBaseName(wb.SNAP.active_file_path))}</span>`;
  } else {
    // Discussing is the default and needs no label; the empty hint hides itself (`:not(:empty)`).
    hint.className = "ap-intent-hint intent-ask";
    hint.innerHTML = "";
    hint.removeAttribute("title");
  }
}

// ── Message Rendering (Trace · Linked Body · Result Card · Follow-Ups) ──

function linkifyAgentRefs(html: string): string {
  return html
    .replace(/<code>#([a-zA-Z0-9_-]+)<\/code>/g, (_m, id: string) => {
      const node = findSnapNode(id);
      const st = node ? ` st-${node.status}` : "";
      return `<button type="button" class="ap-ref ref-node${st}" data-ref-node="${escapeHtml(id)}">#${escapeHtml(id)}</button>`;
    })
    .replace(
      /<code>@(\d{4}-\d{2}-\d{2})<\/code>/g,
      (_m, d: string) =>
        `<button type="button" class="ap-ref ref-date" data-ref-date="${d}">${Icons.clock}${d}</button>`,
    )
    .replace(
      /<code>(what-if\/[a-zA-Z0-9_-]+)<\/code>/g,
      (_m, b: string) =>
        `<button type="button" class="ap-ref ref-branch" data-ref-branch="${escapeHtml(b)}">${Icons.gitBranch}${escapeHtml(b)}</button>`,
    )
    .replace(
      /<code>((?:cases|principles|sources)\/[^<]+?\.(?:md|markdown|txt))<\/code>/g,
      (_m, p: string) => {
        const icon = p.startsWith("sources/") ? Icons.sourceNote : Icons.fileText;
        return `<button type="button" class="ap-ref ref-doc" data-ref-doc="${escapeHtml(p)}">${icon}${escapeHtml(fileBaseName(p))}</button>`;
      },
    )
    .replace(
      /<strong>@([^<]+)<\/strong>/g,
      (_m, e: string) =>
        `<button type="button" class="ap-ref ref-entity" data-ref-entity="${escapeHtml(e)}">@${escapeHtml(e)}</button>`,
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
    case "highlight_entity":
      return Icons.user;
    case "open_doc":
      return Icons.fileText;
    case "open_canvas":
      return Icons.layers;
    case "confirm_onboard_execute":
      return Icons.check;
    case "exec_weave":
      return Icons.edit;
    case "save_to_source":
      return Icons.sourceNote;
    case "run_skill": {
      const cmd = AGENT_SLASH_COMMANDS.find((s) => s.skill === c.value);
      return cmd?.icon ?? Icons.sparkles;
    }
    case "open_activity":
      return Icons.plug;
    default:
      return Icons.sparkles;
  }
}

function renderChipButtons(chips: AgentActionChip[] | undefined, cls = "ap-followup"): string {
  if (!chips || chips.length === 0) return "";
  return chips
    .slice(0, 3)
    .map(
      (c) =>
        `<button type="button" class="${cls}${c.accent ? ` accent-${c.accent}` : ""}" data-chip-kind="${escapeHtml(c.kind)}" data-chip-val="${escapeHtml(c.value)}" data-chip-extra="${escapeHtml(c.extra ?? "")}">${chipIcon(c)}<span>${escapeHtml(c.label)}</span></button>`,
    )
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
    const actions = card.done
      ? `<button type="button" class="ap-card-btn" data-chip-kind="switch_branch" data-chip-val="${escapeHtml(b.slug)}" data-chip-extra="">${Icons.gitBranch}<span>${escapeHtml(t("agent.viewOnCanvas"))}</span></button>
         <button type="button" class="ap-card-btn ghost" data-chip-kind="switch_branch" data-chip-val="main" data-chip-extra="">${Icons.undo}<span>${escapeHtml(t("agent.backToMain"))}</span></button>`
      : `<button type="button" class="ap-card-btn primary" data-card-action="create-branch" data-msg-id="${mid}">${Icons.gitBranch}<span>${escapeHtml(t("agent.createBranch"))}</span></button>`;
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

  if (card.kind === "principle_draft" && card.draft) {
    const d = card.draft;
    const sources = d.candidates
      .map((c) => {
        const on = d.sources.includes(c.id);
        return `<button type="button" class="ap-source-chip st-${escapeHtml(c.status)} ${on ? "on" : ""}" data-card-action="toggle-source" data-msg-id="${mid}" data-source-id="${escapeHtml(c.id)}" title="${escapeHtml(c.label)}">${on ? Icons.check : Icons.hash}<span>${escapeHtml(c.id)}</span></button>`;
      })
      .join("");
    return `<div class="ap-card tone-${card.tone}">
      ${head(Icons.scale)}
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftTitle"))}</span>
        <input type="text" data-draft-field="title" data-msg-id="${mid}" value="${escapeHtml(d.title)}" />
      </label>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftContent"))}</span>
        <textarea data-draft-field="content" data-msg-id="${mid}" rows="4">${escapeHtml(d.content)}</textarea>
      </label>
      <div class="ap-field">
        <span>${escapeHtml(t("agent.draftSources"))}</span>
        <div class="ap-source-list">${sources}</div>
      </div>
      <div class="ap-card-foot">
        <span class="ap-card-note">principles/core-principles.md</span>
        <span class="ap-card-actions"><button type="button" class="ap-card-btn primary" data-card-action="write-principle" data-msg-id="${mid}">${Icons.scale}<span>${escapeHtml(t("agent.draftWrite"))}</span></button></span>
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
        ? `<button type="button" class="ks-modal-submit-btn" data-onboard="scan_selected">${escapeHtml(tf("agent.onboardScanSelectedBtn", { n: selectedCount }))}</button>`
        : `<button type="button" class="ks-modal-submit-btn" data-onboard="scan_plan">${escapeHtml(t("agent.onboardScanPlanBtn"))}</button>`;
    const secondaryScanAll =
      selectedCount > 0
        ? `<button type="button" class="ks-btn" data-onboard="scan_plan">${escapeHtml(t("agent.onboardScanPlanBtn"))}</button>`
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
        <button type="button" class="ap-suggest" data-suggest="skill:mode_design">${Icons.layers}<span>${escapeHtml(t("agent.suggestCustomMode"))}</span></button>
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
          <button type="button" class="ks-modal-submit-btn" data-onboard="kickoff">${escapeHtml(t("agent.onboardKickoffBtn"))}</button>
          <button type="button" class="ks-btn" data-onboard="direct_chat">${escapeHtml(t("agent.onboardDirectChatBtn"))}</button>
        </div>
      </div>
      <div class="ap-suggest-list">
        <button type="button" class="ap-suggest" data-suggest="skill:mode_design">${Icons.layers}<span>${escapeHtml(t("agent.suggestCustomMode"))}</span></button>
      </div>
      <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
    </div>`;
  }

  const suggestions: Array<{ icon: string; label: string; run: string }> = [];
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
      icon: Icons.sparkles,
      label: tf("agent.onboardUnextractedSuggest", { n: onboard.unextractedSources }),
      run: "skill:onboard_project",
    });
  }
  if (stale.length > 0) {
    suggestions.push({ icon: Icons.search, label: tf("agent.suggestStale", { n: stale.length }), run: "skill:inspect_stale" });
  }
  suggestions.push({ icon: Icons.activity, label: t("agent.suggestSummary"), run: "skill:audit_project" });
  if (pivot) {
    suggestions.push({
      icon: Icons.gitBranch,
      label: tf("agent.suggestWhatIf", { id: `#${cleanNodeIdOf(pivot.node_id)}` }),
      run: "skill:propose_what_if",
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
    });
  }

  return `<div class="ap-empty">
    <div class="ap-empty-title">${escapeHtml(t("agent.emptyTitle"))}</div>
    <div class="ap-empty-sub">${escapeHtml(onboard.projectName)}</div>
    <div class="ap-empty-stats">
      <span><b>${wb.SNAP.vault_files.length}</b>${escapeHtml(t("ov.docs"))}</span>
      <span class="st-active"><b>${ov.active_nodes}</b>${escapeHtml(t("ov.active"))}</span>
      <span class="st-stale"><b>${ov.stale_nodes}</b>${escapeHtml(t("ov.stale"))}</span>
      <span class="st-falsified"><b>${ov.falsified_nodes}</b>${escapeHtml(t("ov.falsified"))}</span>
    </div>
    <div class="ap-suggest-list">
      ${suggestions
        .slice(0, 5)
        .map(
          (s) =>
            `<button type="button" class="ap-suggest" data-suggest="${escapeHtml(s.run)}">${s.icon}<span>${escapeHtml(s.label)}</span></button>`,
        )
        .join("")}
    </div>
    <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
  </div>`;
}

let conversationBarSignature = "";
/** What the feed showed at its last full render, to tell a re-render from new content. */
let lastRenderedFeed: { firstId: string | undefined; length: number } = { firstId: undefined, length: 0 };

/** Names the open conversation in `#agent-conversation-bar` (`agent.newConversation` until it has a title). */
export function renderAgentConversationBar() {
  const titleEl = document.getElementById("agent-conversation-title");
  if (!titleEl || !wb.SNAP) return;
  const branch = wb.SNAP.active_branch_id || "main";
  const title = piAgentRuntime.getActiveConversationTitle(wb.SNAP.active_project_id, branch) || t("agent.newConversation");
  const sig = `${wb.currentLang}|${title}`;
  if (sig === conversationBarSignature) return;
  conversationBarSignature = sig;
  titleEl.textContent = title;
  titleEl.closest("button")?.setAttribute("title", `${t("agent.conversations")} · ${title}`);
}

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
  const sig = `${wb.currentLang}|${wb.agentFeedVersion}|${wb.agentChatHistory.length}|${emptySig}`;
  if (!force && sig === wb.agentFeedSignature) return;
  wb.agentFeedSignature = sig;

  if (wb.agentChatHistory.length === 0) {
    feedEl.innerHTML = renderAgentEmptyState();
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
    previewEl.textContent = validation.errors.join(" · ");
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
  previewEl.textContent = parts.join(" · ");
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
      const validation = (valRes.result as ModeDraftValidation | null) ?? null;
      let preview: ModeChangePreview | null = null;
      if (validation?.valid && wb.SNAP?.has_active_project !== false) {
        const prevRes = await callIpcResult("preview_mode_change", {
          mode_id: validation.id || "",
          yaml: rawYaml,
        });
        preview = (prevRes.result as ModeChangePreview | null) ?? null;
      }
      const entry = { validation, preview };
      modeDraftValidationCache.set(cacheKey, entry);
      if (cardEl.isConnected) {
        renderModeDraftCardPreviewText(cardEl, entry);
      }
    })();
  });
}

function renderAgentMessageHtml(msg: AgentChatMessage): string {
  if (msg.kind === "notice") {
    return `<div class="ap-msg ap-notice" role="status" data-msg-id="${escapeHtml(msg.id)}">${Icons.gitBranch}<span>${msg.htmlBody}</span></div>`;
  }
  if (msg.role === "user") {
    const ctx = msg.context?.length
      ? `<div class="ap-user-ctx" role="group" aria-label="${escapeHtml(t("agent.ctxSent"))}">${msg.context.map((it) => renderContextChipHtml(it, "", false)).join("")}</div>`
      : "";
    return `<pi-user-message class="ap-msg ap-user" data-pi-component="user-message">${ctx}<div class="ap-bubble">${msg.htmlBody}</div></pi-user-message>`;
  }
  const thinkingHtml = renderPiThinkingBlockHtml(msg.thinkingText, wb.currentLang, escapeHtml);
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
  const followHtml = renderChipButtons(msg.followUps);
  return `<pi-assistant-message class="ap-msg ap-agent" data-pi-component="assistant-message" data-msg-id="${escapeHtml(msg.id)}" data-pi-provider="${escapeHtml(msg.providerUsed ?? "embedded-pi")}" data-pi-model="${escapeHtml(msg.modelUsed ?? "pi-bitemporal-local")}"${msg.streaming ? ' data-streaming="true"' : ""}>
        ${thinkingHtml}
        ${traceHtml}
        <div class="ap-body">${renderAgentBodyHtml(msg)}</div>
        ${(msg.confirmations ?? []).map((c) => renderConfirmCard(msg.id, c)).join("")}
        ${renderAgentResultCard(msg)}
        ${followHtml ? `<div class="ap-followups">${followHtml}</div>` : ""}
      </pi-assistant-message>`;
}

function renderAgentBodyHtml(msg: AgentChatMessage): string {
  const body = msg.markdownBody !== undefined ? renderAgentMarkdown(msg.markdownBody) : msg.htmlBody;
  const pending = msg.streaming
    ? `<span class="ap-streaming" role="status" aria-label="${escapeHtml(t("agent.streaming"))}"><i></i><i></i><i></i></span>`
    : "";
  const error = msg.errorText ? `<p class="ap-error">${escapeHtml(msg.errorText)}</p>` : "";
  return `${linkifyAgentRefs(body)}${pending}${error}`;
}

function renderConfirmCard(msgId: string, card: AgentConfirmCard): string {
  const ids = `data-msg-id="${escapeHtml(msgId)}" data-confirm-id="${escapeHtml(card.id)}"`;
  const actions =
    card.state === "pending"
      ? `<span class="ap-card-note">${escapeHtml(t("agent.confirmHint"))}</span>
         <button type="button" class="ap-card-btn ghost" data-confirm-action="deny" ${ids}>${Icons.undo}<span>${escapeHtml(t("agent.confirmDeny"))}</span></button>
         <button type="button" class="ap-card-btn primary" data-confirm-action="allow" ${ids}>${Icons.check}<span>${escapeHtml(t("agent.confirmAllow"))}</span></button>`
      : `<span class="ap-card-status">${card.state === "allowed" ? Icons.check : Icons.undo}<span>${escapeHtml(t(card.state === "allowed" ? "agent.confirmAllowed" : "agent.confirmDenied"))}</span></span>`;
  return `<div class="ap-card ap-confirm tone-${card.risk === "danger" ? "rose" : "gold"}" data-confirm-state="${card.state}">
      <div class="ap-card-head">
        <span class="ap-card-title">${card.risk === "danger" ? Icons.activity : Icons.edit}<span>${escapeHtml(card.title)}</span></span>
        <span class="ap-card-meta">${escapeHtml(t(card.risk === "danger" ? "agent.riskDanger" : "agent.riskWrite"))}</span>
      </div>
      ${card.detail ? `<pre class="ap-diff">${escapeHtml(card.detail)}</pre>` : ""}
      <div class="ap-card-actions">${actions}</div>
    </div>`;
}

const pendingConfirms = new Map<string, (approved: boolean) => void>();

/** Shows an approval card in the streaming message and resolves with the user's decision. */
export function askAgentConfirmation(
  messageId: string,
  card: Omit<AgentConfirmCard, "id" | "state">,
): Promise<boolean> {
  const msg = wb.agentChatHistory.find((m) => m.id === messageId);
  if (!msg) return Promise.resolve(false);
  const id = `confirm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  patchStreamingAgentMessage(messageId, {
    confirmations: [...(msg.confirmations ?? []), { ...card, id, state: "pending" }],
  });
  return new Promise((resolve) => pendingConfirms.set(id, resolve));
}

export function answerAgentConfirmation(messageId: string, confirmId: string, approved: boolean) {
  const resolve = pendingConfirms.get(confirmId);
  if (!resolve) return;
  pendingConfirms.delete(confirmId);
  const msg = wb.agentChatHistory.find((m) => m.id === messageId);
  if (msg) {
    patchStreamingAgentMessage(messageId, {
      confirmations: (msg.confirmations ?? []).map((c) =>
        c.id === confirmId ? { ...c, state: approved ? "allowed" : "denied" } : c,
      ),
    });
  }
  resolve(approved);
}

// ── Streaming: patch the live message in place, at most once per frame ──

const pendingStreamPatches = new Set<string>();
let streamPatchFrame = 0;

/** Updates a streaming message and redraws only its element on the next animation frame. */
export function patchStreamingAgentMessage(id: string, patch: Partial<AgentChatMessage>) {
  const idx = wb.agentChatHistory.findIndex((m) => m.id === id);
  if (idx < 0) return;
  wb.agentChatHistory[idx] = { ...wb.agentChatHistory[idx], ...patch };
  pendingStreamPatches.add(id);
  if (!streamPatchFrame) streamPatchFrame = requestAnimationFrame(flushStreamPatches);
}

function flushStreamPatches() {
  streamPatchFrame = 0;
  const feedEl = document.getElementById("agent-chat-feed");
  const ids = [...pendingStreamPatches];
  pendingStreamPatches.clear();
  if (!feedEl) return;
  const pinnedToBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 48;
  for (const id of ids) {
    const msg = wb.agentChatHistory.find((m) => m.id === id);
    const el = feedEl.querySelector(`pi-assistant-message[data-msg-id="${CSS.escape(id)}"]`);
    if (!msg || !el) continue;
    const tpl = document.createElement("template");
    tpl.innerHTML = renderAgentMessageHtml(msg);
    const next = tpl.content.firstElementChild;
    if (!next) continue;
    // Keep the thinking / trace disclosures as the user left them.
    const wasOpen = [...el.querySelectorAll("details")].map((d) => d.open);
    next.querySelectorAll("details").forEach((d, i) => {
      if (i < wasOpen.length) d.open = wasOpen[i];
    });
    el.replaceWith(next);
  }
  if (pinnedToBottom) feedEl.scrollTop = feedEl.scrollHeight;
  hydrateAgentModeDraftCards(feedEl);
}

/** Swaps a message (a finished stream) in place; false when it is gone (the project changed). */
export function replaceAgentMessage(id: string, msg: Omit<AgentChatMessage, "id" | "timestamp">): boolean {
  const idx = wb.agentChatHistory.findIndex((m) => m.id === id);
  if (idx < 0) return false;
  pendingStreamPatches.delete(id);
  wb.agentChatHistory[idx] = { ...msg, id, timestamp: wb.agentChatHistory[idx].timestamp };
  bumpAgentFeed();
  renderAgentChatFeed(true);
  return true;
}

// ── Activity (External MCP Writes) — never interrupts the chat ──

export function renderAgentActivity(force = false) {
  const listEl = document.getElementById("agent-activity-list");
  const followBtn = document.getElementById("agent-activity-follow-btn");
  if (followBtn) {
    followBtn.classList.toggle("active", wb.autoFollowExternalAgent);
    const label = followBtn.querySelector("span");
    if (label) label.textContent = t(wb.autoFollowExternalAgent ? "agent.followOn" : "agent.followOff");
  }
  const onboardBar = document.getElementById("agent-activity-onboard-bar");
  if (onboardBar && wb.SNAP) {
    const onboard = resolveProjectOnboardingState(wb.SNAP);
    const mcpCalls = wb.SNAP.system_tray?.mcp_call_count ?? 0;
    const mcpAgent = wb.SNAP.system_tray?.last_mcp_agent?.replace(/^mcp:/, "") ?? "";
    const statusText =
      mcpCalls > 0 && mcpAgent
        ? tf("agent.launchpadMcpConnected", { agent: mcpAgent, n: mcpCalls })
        : t("agent.launchpadMcpTag");
    const extraInfo =
      onboard.unextractedSources > 0
        ? ` · ${tf("agent.onboardImportedBadge", { n: onboard.unextractedSources })}`
        : "";
    onboardBar.innerHTML = `<span>${escapeHtml(statusText + extraInfo)}</span>
      <span class="ap-activity-onboard-btns">
        <button type="button" class="ap-mini-btn" data-act-copy-onboard="true">${Icons.sparkles}<span>${escapeHtml(t("agent.copyOnboardPrompt"))}</span></button>
        <button type="button" class="ap-mini-btn" data-act-write-rules="agents_md" aria-haspopup="dialog" aria-expanded="false">${Icons.fileText}<span>AGENTS.md</span></button>
      </span>`;
  }

  if (!listEl || !wb.SNAP) return;
  const muts = wb.SNAP.overview.recent_mutations ?? [];
  const sig = `${wb.currentLang}|${muts.map((m) => m.mutation_id).join(",")}`;
  if (!force && sig === wb.agentActivitySignature) return;
  wb.agentActivitySignature = sig;

  if (muts.length === 0) {
    listEl.innerHTML = `<li class="ap-activity-empty">${escapeHtml(t("agent.activityEmpty"))}</li>`;
    return;
  }
  listEl.innerHTML = muts
    .slice(0, 12)
    .map((m) => {
      const isExt = m.source_channel.startsWith("mcp:");
      const nodeMatch = m.summary.match(/#([a-z0-9-]+)/i);
      const focusNode = nodeMatch ? nodeMatch[1] : "";
      const source = isExt ? m.source_channel.replace(/^mcp:/, "") : t("agent.sourceLocal");
      return `<li class="ap-activity-item ${isExt ? "is-external" : ""}">
        <div class="ap-activity-top">
          <span class="ap-activity-source">${isExt ? Icons.plug : Icons.edit}<span>${escapeHtml(source)}</span></span>
          <span class="ap-activity-file">${escapeHtml(fileBaseName(m.file_path))}</span>
          <span class="ap-activity-time">${escapeHtml(m.created_at.slice(11, 19) || "LIVE")}</span>
        </div>
        <div class="ap-activity-summary">${escapeHtml(m.summary)}</div>
        <div class="ap-activity-actions">
          ${focusNode ? `<button type="button" class="ap-mini-btn" data-act-focus="${escapeHtml(focusNode)}">${Icons.target}<span>${escapeHtml(t("agent.activityFocus"))}</span></button>` : ""}
          <button type="button" class="ap-mini-btn" data-act-discuss="${escapeHtml(m.mutation_id)}">${Icons.chat}<span>${escapeHtml(t("agent.activityDiscuss"))}</span></button>
          <button type="button" class="ap-mini-btn" data-act-undo="${escapeHtml(m.mutation_id)}">${Icons.undo}<span>${escapeHtml(t("agent.undo"))}</span></button>
        </div>
      </li>`;
    })
    .join("");
}

/** Syncs dynamic host-probed hints, MCP live status, and project-rule badges in the Dual-Track Launchpad. */
export function renderAgentLaunchpadDynamicUi() {
  if (typeof document === "undefined") return;
  const snap = wb.SNAP;
  const probe = wb.agentEnvProbe;

  const projectChip = document.getElementById("agent-launchpad-project-chip");
  if (projectChip && snap && snap.has_active_project !== false) {
    const onboard = resolveProjectOnboardingState(snap);
    if (onboard.unextractedSources > 0) {
      projectChip.hidden = false;
      projectChip.textContent = tf("agent.onboardImportedBadge", { n: onboard.unextractedSources });
    } else if (onboard.projectName) {
      projectChip.hidden = false;
      projectChip.textContent = onboard.projectName;
    } else {
      projectChip.hidden = true;
    }
  }

  const mcpStatusEl = document.getElementById("agent-launchpad-mcp-status");
  if (mcpStatusEl && snap) {
    const calls = snap.system_tray?.mcp_call_count ?? 0;
    const agent = snap.system_tray?.last_mcp_agent?.replace(/^mcp:/, "") ?? "";
    if (calls > 0 && agent) {
      mcpStatusEl.classList.add("is-connected");
      mcpStatusEl.textContent = tf("agent.launchpadMcpConnected", { agent, n: calls });
    } else {
      mcpStatusEl.classList.remove("is-connected");
      mcpStatusEl.textContent = t("agent.launchpadMcpTag");
    }
  }

  const localBanner = document.getElementById("agent-launchpad-local-detect");
  if (localBanner) {
    const local = pickBestLocalRuntime(probe);
    if (local) {
      localBanner.hidden = false;
      localBanner.innerHTML = `<span>${escapeHtml(tf("agent.quickLocalDetected", { runtime: local.runtimeLabel, model: local.model }))}</span>
        <button type="button" class="ks-btn cmdk-trigger" data-quick-local-enable="true" data-local-runtime="${escapeHtml(local.runtimeLabel)}" data-local-base-url="${escapeHtml(local.baseUrl)}" data-local-model="${escapeHtml(local.model)}" aria-haspopup="dialog" aria-expanded="false">${escapeHtml(t("agent.quickLocalEnableBtn"))}</button>`;
    } else {
      localBanner.hidden = true;
      localBanner.innerHTML = "";
    }
  }

  const ruleStatusMap = new Map(
    (probe?.project_rule_files ?? []).map((r) => [r.target, r]),
  );
  const baseRuleLabel: Record<string, string> = {
    agents_md: "AGENTS.md",
    claude_md: "CLAUDE.md",
    cursor_rule: "Cursor Rule",
  };
  document.querySelectorAll<HTMLElement>("[data-write-project-rules]").forEach((btn) => {
    const target = btn.dataset.writeProjectRules ?? "";
    const status = ruleStatusMap.get(target);
    const installed = Boolean(status?.has_keystave_rules);
    btn.setAttribute("data-installed", installed ? "true" : "false");
    const labelSpan = btn.querySelector("span");
    const label = baseRuleLabel[target] ?? target;
    if (labelSpan) {
      labelSpan.textContent = installed ? `${label} ✓` : label;
    }
    btn.title = status
      ? `${status.rel_path}${installed ? ` (${t("agent.writeRulesInstalled")})` : ""}`
      : target;
  });
}

export function renderAgentPanel() {
  renderAgentContextBar();
  renderAgentChatFeed();
  renderAgentActivity();
  renderAgentIntentHint();
  renderAgentLaunchpadDynamicUi();
  syncAgentUnreadBadge();
}
