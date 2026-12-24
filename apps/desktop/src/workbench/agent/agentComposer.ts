// Agent composer: input, slash/mention popovers and prompt submission.
import {
  composerShouldExpand,
  composerShouldScroll,
  composerTargetHeight,
  resolveComposerContentHeight,
} from "./agentComposerModel.ts";
import { isNodeKnownAsOf } from "../canvas/asOfTime.ts";
import { renderEntityAvatarHtml } from "../../entityAvatar.ts";
import { Icons } from "../../icons.ts";
import { formatPluginAgentMarkdownToHtml } from "../../pluginSystem.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  fileBaseName,
  formatDocHumanTitle,
  formatNodeHumanSummary,
  getAgentComposerInput,
  showToast,
} from "../core/dom.ts";
import { installWorkbenchHooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { wb } from "../core/state.ts";
import { showChat } from "./captureStore.ts";
import {
  resolveActiveSourceExtractionSelection,
  toggleSourceExtractConfirmPopover,
} from "../editor/sourceCitations.ts";
import { getEntityAvatarSelection } from "../sidebar/entityAvatarStore.ts";
import { evaluateSourceExtractionStatus } from "../sidebar/fileTreeModel.ts";
import {
  agentContextDate,
  computeAgentContextItems,
  findSlashCommand,
  isAgentByokExplicitlyDisabled,
  slashToken,
} from "./agentContext.ts";
import {
  isActiveAgentSessionBusy,
  pushAgentMessage,
  renderAgentContextBar,
  renderAgentIntentHint,
} from "./agentRender.ts";
import {
  answerAgentQuestion,
  executeSemanticWeaveToMarkdown,
  runAgentQuickSkill,
} from "./agentSkills.ts";
import { setAgentComposerPopoverView } from "./agentStore.ts";
import {
  AGENT_SLASH_COMMANDS,
  type AgentContextItem,
  type AgentIntent,
  type AgentPopoverItem,
} from "./agentTypes.ts";

let agentPopoverMode: "slash" | "mention" | null = null;
let agentPopoverIndex = 0;

let composerMirror: HTMLTextAreaElement | null = null;

/**
 * The height `input`'s text needs, read from an offscreen copy with the same width and type, so
 * the visible textarea never collapses to `auto` mid-transition (it can then animate both ways).
 */
function measureComposerContent(input: HTMLTextAreaElement): number {
  if (input.clientWidth <= 0) return 0;
  if (!composerMirror) {
    composerMirror = document.createElement("textarea");
    composerMirror.setAttribute("aria-hidden", "true");
    composerMirror.tabIndex = -1;
    Object.assign(composerMirror.style, {
      position: "fixed",
      left: "-9999px",
      top: "0",
      visibility: "hidden",
      height: "0",
      minHeight: "0",
      maxHeight: "none",
      border: "none",
      margin: "0",
      overflow: "hidden",
      pointerEvents: "none",
      resize: "none",
    });
  }
  if (!composerMirror.isConnected) {
    document.body.appendChild(composerMirror);
  }
  const cs = getComputedStyle(input);
  // Copy explicit font longhands because CSSOM returns `cs.font === ""` whenever a non-normal
  // Fonts L3 sub-property (such as `font-variant-numeric: tabular-nums`) is inherited.
  Object.assign(composerMirror.style, {
    width: `${input.clientWidth}px`,
    boxSizing: cs.boxSizing,
    paddingTop: cs.paddingTop,
    paddingRight: cs.paddingRight,
    paddingBottom: cs.paddingBottom,
    paddingLeft: cs.paddingLeft,
    border: "none",
    fontFamily: cs.fontFamily,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    fontStyle: cs.fontStyle,
    fontStretch: cs.fontStretch,
    fontVariantNumeric: cs.fontVariantNumeric,
    fontOpticalSizing: cs.fontOpticalSizing,
    fontKerning: cs.fontKerning,
    lineHeight: cs.lineHeight,
    letterSpacing: cs.letterSpacing,
    tabSize: cs.tabSize,
    textIndent: cs.textIndent,
    textTransform: cs.textTransform,
    whiteSpace: cs.whiteSpace,
    wordBreak: cs.wordBreak,
    overflowWrap: cs.overflowWrap,
  });
  composerMirror.value = input.value || " ";
  return composerMirror.scrollHeight;
}

/**
 * Fits the composer to its text; while it has focus or holds a draft it keeps about three lines
 * open. The focus and blur handlers pass `focused`, since `document.activeElement` is not settled
 * inside them.
 */
export function autosizeAgentComposer(
  input: HTMLTextAreaElement,
  focused: boolean = document.activeElement === input,
) {
  const expanded = composerShouldExpand(focused, input.value);
  const contentPx = resolveComposerContentHeight(
    measureComposerContent(input),
    input.scrollHeight,
    input.clientHeight,
  );
  const target = composerTargetHeight(contentPx, expanded);
  // Until the first resize the height is `auto`, and `auto` → px does not transition: pin the
  // rendered height and flush it, so the first focus animates like every later one.
  if (!input.style.height && input.offsetHeight > 0) {
    input.style.height = `${input.offsetHeight}px`;
    void input.offsetHeight;
  }
  if (input.style.height !== `${target}px`) input.style.height = `${target}px`;
  input.style.overflowY = composerShouldScroll(
    contentPx,
    target,
    input.scrollHeight,
    input.clientHeight,
  )
    ? "auto"
    : "hidden";
  input.closest(".ap-composer-box")?.setAttribute("data-expanded", expanded ? "true" : "false");
}

export function onAgentComposerInput() {
  const input = getAgentComposerInput();
  if (!input) return;
  autosizeAgentComposer(input);
  if (!input.value.trim()) {
    wb.agentIntentOverride = null;
  }
  renderAgentIntentHint();

  const value = input.value;
  const caret = input.selectionStart ?? value.length;
  const beforeCaret = value.slice(0, caret);

  if (/^\/(?:(?:tool|cmd)(?:\s+[^\s]*)?|[^\s]*)$/.test(beforeCaret)) {
    openAgentPopover("slash", beforeCaret.slice(1), value.slice(caret).trimStart());
    return;
  }
  const mention = beforeCaret.match(/(^|\s)@([^\s@]*)$/);
  if (mention) {
    openAgentPopover("mention", mention[2]);
    return;
  }
  closeAgentPopover();
}

export function prefillAgentComposer(
  rawText: string,
  opts: { intentOverride?: AgentIntent | null; closePopover?: boolean } = {},
): boolean {
  showChat();
  const input = getAgentComposerInput();
  if (!input || input.disabled) return false;
  if (opts.intentOverride !== undefined) {
    wb.agentIntentOverride = opts.intentOverride;
  }
  input.value = rawText;
  input.focus({ preventScroll: true });
  const end = input.value.length;
  input.setSelectionRange(end, end);
  onAgentComposerInput();
  if (opts.closePopover !== false) {
    closeAgentPopover();
  }
  autosizeAgentComposer(input, true);
  return true;
}

export function openSlashMenu() {
  const input = getAgentComposerInput();
  if (!input || input.disabled) return;
  input.focus({ preventScroll: true });
  if (!input.value) {
    input.value = "/";
    onAgentComposerInput();
    return;
  }
  // Leave the selection and text untouched until a command is chosen.
  openAgentPopover("slash", "", input.value);
}

export function buildSlashPopoverItems(query: string, remainder = ""): AgentPopoverItem[] {
  const choose = (command: string) => prefillAgentComposer(`${command} ${remainder}`);
  const q = query.trimStart().toLowerCase();
  const builtins: AgentPopoverItem[] = AGENT_SLASH_COMMANDS.filter(
    (c) => !q || c.aliases.some((a) => a.toLowerCase().startsWith(q)),
  ).map((c) => ({
    key: `slash:${c.id}`,
    icon: c.icon,
    iconName: c.iconName,
    label: `/${slashToken(c)}`,
    desc: t(`agent.cmd.${c.id}.desc`),
    apply: () => {
      choose(`/${slashToken(c)}`);
    },
  }));

  const pluginItems: AgentPopoverItem[] = [];
  if (wb.pluginHost) {
    const seenSlashKeys = new Set<string>(
      builtins.map((b) => b.label.replace(/^\//, "").toLowerCase()),
    );
    for (const [cmdKey, entry] of wb.pluginHost.slots.map("agent.slashCommand").entries()) {
      const cleanKey = cmdKey.replace(/^\//, "");
      seenSlashKeys.add(cleanKey.toLowerCase());
      if (!q || cleanKey.toLowerCase().startsWith(q)) {
        const desc =
          typeof entry.ext.description === "object"
            ? (wb.currentLang === "zh" ? entry.ext.description.zh : entry.ext.description.en)
            : entry.ext.description;
        pluginItems.push({
          key: `slash:plugin:${cleanKey}`,
          icon: Icons.zap,
          iconName: "zap",
          label: `/${cleanKey}`,
          desc,
          apply: () => {
            choose(`/${cleanKey}`);
          },
        });
      }
    }
    const toolMatch = q.match(/^(?:to|too)$|^tool(?:\s+(.*))?$/);
    if (toolMatch) {
      const toolQuery = (toolMatch[1] ?? "").trim();
      for (const [toolName, entry] of wb.pluginHost.slots.map("agent.tool").entries()) {
        const cleanTool = toolName.replace(/^\//, "");
        if (seenSlashKeys.has(cleanTool.toLowerCase())) continue;
        const desc =
          typeof entry.ext.description === "object"
            ? (wb.currentLang === "zh" ? entry.ext.description.zh : entry.ext.description.en)
            : entry.ext.description;
        const label = `/tool ${cleanTool}`;
        if (
          !toolQuery ||
          cleanTool.toLowerCase().includes(toolQuery) ||
          desc.toLowerCase().includes(toolQuery)
        ) {
          pluginItems.push({
            key: `slash:tool:${cleanTool}`,
            icon: Icons.zap,
            iconName: "zap",
            label,
            desc,
            apply: () => {
              choose(label);
            },
          });
        }
      }
    }
    const cmdMatch = q.match(/^cm$|^cmd(?:\s+(.*))?$/);
    if (cmdMatch) {
      const cmdQuery = (cmdMatch[1] ?? "").trim();
      for (const [cmdId, entry] of wb.pluginHost.slots.map("command").entries()) {
        const title =
          typeof entry.ext.title === "object"
            ? (wb.currentLang === "zh" ? entry.ext.title.zh : entry.ext.title.en)
            : entry.ext.title;
        const label = `/cmd ${cmdId}`;
        if (
          !cmdQuery ||
          cmdId.toLowerCase().includes(cmdQuery) ||
          title.toLowerCase().includes(cmdQuery)
        ) {
          pluginItems.push({
            key: `slash:command:${cmdId}`,
            icon: Icons.sparkles,
            iconName: "sparkles",
            label,
            desc: entry.ext.shortcut ? `${title} (${entry.ext.shortcut})` : title,
            apply: () => {
              choose(label);
            },
          });
        }
      }
    }
  }

  return [...builtins, ...pluginItems];
}

function buildMentionPopoverItems(query: string): AgentPopoverItem[] {
  if (!wb.SNAP) return [];
  const q = query.toLowerCase();
  const out: AgentPopoverItem[] = [];
  const pin = (item: AgentContextItem) => {
    wb.agentDismissedContext.delete(item.key);
    if (!wb.agentPinnedContext.some((p) => p.key === item.key)) {
      wb.agentPinnedContext.push(item);
    }
    const input = getAgentComposerInput();
    if (input) {
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret).replace(/(^|\s)@[^\s@]*$/, "$1");
      input.value = before + input.value.slice(caret);
      input.focus();
      input.setSelectionRange(before.length, before.length);
      autosizeAgentComposer(input, true);
    }
    closeAgentPopover();
    renderAgentContextBar(true);
    renderAgentIntentHint();
  };

  for (const ent of wb.SNAP.entity_names) {
    if (!q || ent.toLowerCase().includes(q)) {
      const avatarSel = getEntityAvatarSelection(wb.SNAP.active_project_id, ent);
      out.push({
        key: `m-ent:${ent}`,
        icon: renderEntityAvatarHtml(ent, 16, avatarSel),
        avatarEntity: ent,
        label: `@${ent}`,
        desc: t("agent.mentionEntity"),
        apply: () =>
          pin({ key: `entity:${ent}`, kind: "entity", value: ent, label: `@${ent}`, removable: true, pinned: true }),
      });
    }
  }
  const seen = new Set<string>();
  const day = agentContextDate();
  for (const n of wb.SNAP.scene.nodes) {
    const id = cleanNodeIdOf(n.node_id);
    if (seen.has(id) || n.branch_id !== "main" || !isNodeKnownAsOf(n, day)) continue;
    seen.add(id);
    if (!q || id.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)) {
      const summary = formatNodeHumanSummary(id, 18, "main");
      const chipLabel = formatNodeHumanSummary(id, 14, "main");
      const docTitle = formatDocHumanTitle(n.case_id);
      out.push({
        key: `m-node:${id}`,
        icon: Icons.hash,
        iconName: "hash",
        label: summary,
        desc: docTitle ? `#${id} (${docTitle})` : `#${id}`,
        apply: () =>
          pin({ key: `node:${id}`, kind: "node", value: id, label: chipLabel, removable: true, pinned: true }),
      });
    }
  }
  for (const vf of wb.SNAP.vault_files) {
    if (!q || vf.rel_path.toLowerCase().includes(q) || vf.title.toLowerCase().includes(q)) {
      out.push({
        key: `m-doc:${vf.rel_path}`,
        icon: vf.kind === "principle" ? Icons.scale : Icons.fileText,
        iconName: vf.kind === "principle" ? "scale" : "fileText",
        label: fileBaseName(vf.rel_path),
        desc: vf.title,
        apply: () =>
          pin({
            key: `doc:${vf.rel_path}`,
            kind: "doc",
            value: vf.rel_path,
            label: fileBaseName(vf.rel_path),
            removable: true,
            pinned: true,
          }),
      });
    }
  }
  return out.slice(0, 8);
}

function openAgentPopover(mode: "slash" | "mention", query: string, remainder = "") {
  agentPopoverMode = mode;
  wb.agentPopoverItems = mode === "slash" ? buildSlashPopoverItems(query, remainder) : buildMentionPopoverItems(query);
  agentPopoverIndex = 0;
  renderAgentPopover();
}

export function closeAgentPopover() {
  agentPopoverMode = null;
  wb.agentPopoverItems = [];
  renderAgentPopover();
}

function renderAgentPopover() {
  const pop = document.getElementById("agent-composer-popover");
  if (pop) {
    pop.classList.toggle("open", Boolean(agentPopoverMode));
  }
  setAgentComposerPopoverView({
    mode: agentPopoverMode,
    activeIndex: agentPopoverIndex,
  });
}

installWorkbenchHooks({
  onAgentDraftRestored(input) {
    closeAgentPopover();
    autosizeAgentComposer(input);
    renderAgentIntentHint();
    renderAgentContextBar(true);
  },
});

export function onAgentComposerKeydown(ev: KeyboardEvent) {
  if (isImeKey(ev)) return;
  if (agentPopoverMode) {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const n = wb.agentPopoverItems.length;
      if (n > 0) {
        agentPopoverIndex = (agentPopoverIndex + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
        renderAgentPopover();
      }
      return;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && wb.agentPopoverItems.length > 0) {
      ev.preventDefault();
      wb.agentPopoverItems[agentPopoverIndex]?.apply();
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeAgentPopover();
      return;
    }
  }
  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    if (isActiveAgentSessionBusy()) {
      showToast(t("agent.busy"), "AGENT");
      return;
    }
    const input = getAgentComposerInput();
    if (!input) return;
    const text = input.value;
    if (!text.trim()) return;
    input.value = "";
    autosizeAgentComposer(input);
    const override = wb.agentIntentOverride;
    wb.agentIntentOverride = null;
    renderAgentIntentHint();
    void submitAgentPrompt(text, override);
  }
}

function openExtractConfirmFromSlashCommand(remainder: string): void {
  const snap = wb.SNAP;
  if (!snap) return;
  const sourceFiles = snap.vault_files.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );

  let sourcePath: string | undefined;
  let rawExcerpt: string | undefined;
  let lineRange: string | undefined;

  const cleanArg = remainder.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  if (cleanArg) {
    const normalized = cleanArg.replace(/\\/g, "/");
    const matched = sourceFiles.find(
      (f) =>
        f.rel_path === normalized ||
        f.rel_path === `sources/${normalized}` ||
        f.rel_path === `sources/${normalized}.md` ||
        fileBaseName(f.rel_path) === normalized ||
        f.id === normalized,
    );
    if (matched) {
      sourcePath = matched.rel_path;
    } else if (normalized.startsWith("sources/")) {
      sourcePath = normalized;
    } else {
      showToast(tf("agent.extractTargetNotFound", { target: cleanArg }), "EXTRACT");
      return;
    }
  } else if (snap.active_file_path.startsWith("sources/")) {
    const sel = resolveActiveSourceExtractionSelection();
    sourcePath = sel.sourcePath;
    rawExcerpt = sel.rawExcerpt;
    lineRange = sel.lineRange;
  } else {
    const pinnedSource = wb.agentPinnedContext.find(
      (c) => c.kind === "doc" && c.value.startsWith("sources/"),
    );
    sourcePath = pinnedSource?.value ?? sourceFiles[0]?.rel_path;
  }

  if (!sourcePath) {
    pushAgentMessage({
      role: "agent",
      htmlBody:
        wb.currentLang === "zh"
          ? `<p>当前项目尚无文档（<code>sources/*.md</code>）。可先点击左侧 <b>+ 新建文档</b> 创建。</p>`
          : `<p>No document found in <code>sources/*.md</code> yet.</p>`,
    });
    return;
  }

  const matchedFile = sourceFiles.find((f) => f.rel_path === sourcePath);
  const sourceId = matchedFile?.id ?? sourcePath.replace(/^sources\//, "").replace(/\.md$/, "");
  const extractionState = evaluateSourceExtractionStatus(
    sourcePath,
    sourceId,
    snap.scene.nodes,
    snap.overview.recent_mutations,
  ).state;

  const anchorEl =
    typeof document !== "undefined"
      ? (document.getElementById("agent-send-btn") ?? getAgentComposerInput())
      : null;

  toggleSourceExtractConfirmPopover({
    mode: "single",
    sourcePath,
    rawExcerpt,
    lineRange,
    extractionState,
    anchorEl,
    forceOpen: true,
  });
}

export async function submitAgentPrompt(rawText: string, override: AgentIntent | null = null) {
  const trimmed = rawText.trim();
  if (!trimmed || !wb.SNAP) return;
  if (isActiveAgentSessionBusy()) {
    showToast(t("agent.busy"), "AGENT");
    return;
  }

  const pushUserBubble = () => {
    pushAgentMessage({
      role: "user",
      htmlBody: `<p>${escapeHtml(trimmed)}</p>`,
      context: computeAgentContextItems().map((it) => ({ ...it })),
      userText: rawText,
    });
  };

  if (trimmed.startsWith("/")) {
    const [tokenWithSlash, ...rest] = trimmed.split(/\s+/);
    const token = tokenWithSlash.slice(1).toLowerCase();
    const remainder = rest.join(" ").trim();

    // Check plugin-registered slash commands and agent tools
    if (wb.pluginHost) {
      const slashRes = await wb.pluginHost.executeSlashCommand(token, remainder);
      if (slashRes.executed) {
        pushUserBubble();
        if (slashRes.error) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<p class="ap-error">Plugin command error: ${escapeHtml(slashRes.error)}</p>`,
          });
        } else {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(slashRes.output)}</div>`,
          });
        }
        return;
      }

      if (token === "tool" && rest.length > 0) {
        const [toolName, ...toolRest] = rest;
        const toolArg = toolRest.join(" ").trim();
        const toolResult = await wb.pluginHost.executeAgentTool(toolName, {
          node_id: toolArg,
          query: toolArg,
        });
        if (toolResult.executed) {
          pushUserBubble();
          pushAgentMessage({
            role: "agent",
            htmlBody: toolResult.error
              ? `<p class="ap-error">Plugin tool error: ${escapeHtml(toolResult.error)}</p>`
              : `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(toolResult.output)}</div>`,
          });
          return;
        }
      } else if (wb.pluginHost.slots.map("agent.tool").has(token)) {
        const toolResult = await wb.pluginHost.executeAgentTool(token, {
          node_id: remainder,
          query: remainder,
        });
        if (toolResult.executed) {
          pushUserBubble();
          pushAgentMessage({
            role: "agent",
            htmlBody: toolResult.error
              ? `<p class="ap-error">Plugin tool error: ${escapeHtml(toolResult.error)}</p>`
              : `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(toolResult.output)}</div>`,
          });
          return;
        }
      } else if (token === "cmd" && remainder) {
        const ok = wb.pluginHost.executeCommand(remainder);
        if (ok) {
          pushUserBubble();
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">Executed command: <code>${escapeHtml(remainder)}</code></div>`,
          });
          return;
        }
      } else if (wb.pluginHost.slots.map("command").has(tokenWithSlash.slice(1))) {
        const cmdId = tokenWithSlash.slice(1);
        const ok = wb.pluginHost.executeCommand(cmdId);
        if (ok) {
          pushUserBubble();
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">Executed command: <code>${escapeHtml(cmdId)}</code></div>`,
          });
          return;
        }
      }
    }

    const cmd = findSlashCommand(token);
    if (!cmd) {
      pushUserBubble();
      const validList = AGENT_SLASH_COMMANDS.map((c) => `<code>/${escapeHtml(slashToken(c))}</code>`).join(" ");
      pushAgentMessage({
        role: "agent",
        htmlBody: `<p>${escapeHtml(t("agent.unknownCommand"))} ${validList}</p>`,
      });
      return;
    }
    if (cmd.skill === "extract_source") {
      openExtractConfirmFromSlashCommand(remainder);
      return;
    }
    if (isAgentByokExplicitlyDisabled()) {
      showToast(t("agent.requiresByokToast"), "AGENT");
      return;
    }
    pushUserBubble();
    await runAgentQuickSkill(cmd.skill, remainder);
    return;
  }

  if (isAgentByokExplicitlyDisabled()) {
    showToast(t("agent.requiresByokToast"), "AGENT");
    return;
  }
  pushUserBubble();
  // The heuristic only offers a shortcut. The user must explicitly select it.
  if (override === "weave") {
    await executeSemanticWeaveToMarkdown(trimmed);
    return;
  }
  await answerAgentQuestion(trimmed);
}
