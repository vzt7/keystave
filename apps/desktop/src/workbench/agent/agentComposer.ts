// Agent composer: input, slash/mention popovers and prompt submission.
import { COMPOSER_MAX_PX, composerShouldExpand, composerTargetHeight } from "./agentComposerModel.ts";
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
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { getEntityAvatarSelection } from "../sidebar/entityAvatarStore.ts";
import { computeAgentContextItems, detectAgentIntent, findSlashCommand, slashToken } from "./agentContext.ts";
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
  setAgentSubView,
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
      overflow: "hidden",
      pointerEvents: "none",
    });
    document.body.appendChild(composerMirror);
  }
  const cs = getComputedStyle(input);
  Object.assign(composerMirror.style, {
    width: `${input.clientWidth}px`,
    boxSizing: cs.boxSizing,
    padding: cs.padding,
    font: cs.font,
    lineHeight: cs.lineHeight,
    letterSpacing: cs.letterSpacing,
    whiteSpace: cs.whiteSpace,
    wordBreak: cs.wordBreak,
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
  const target = composerTargetHeight(measureComposerContent(input), expanded);
  // Until the first resize the height is `auto`, and `auto` → px does not transition: pin the
  // rendered height and flush it, so the first focus animates like every later one.
  if (!input.style.height && input.offsetHeight > 0) {
    input.style.height = `${input.offsetHeight}px`;
    void input.offsetHeight;
  }
  if (input.style.height !== `${target}px`) input.style.height = `${target}px`;
  input.style.overflowY = target >= COMPOSER_MAX_PX ? "auto" : "hidden";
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
    openAgentPopover("slash", beforeCaret.slice(1));
    return;
  }
  const mention = beforeCaret.match(/(^|\s)@([^\s@]*)$/);
  if (mention) {
    openAgentPopover("mention", mention[2]);
    return;
  }
  closeAgentPopover();
}

export function buildSlashPopoverItems(query: string): AgentPopoverItem[] {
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
      const input = getAgentComposerInput();
      if (!input) return;
      if (c.takesArg) {
        input.value = `/${slashToken(c)} `;
        input.focus();
        onAgentComposerInput();
        closeAgentPopover();
        return;
      }
      input.value = "";
      closeAgentPopover();
      onAgentComposerInput();
      void submitAgentPrompt(`/${slashToken(c)}`);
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
            const input = getAgentComposerInput();
            if (!input) return;
            input.value = `/${cleanKey} `;
            input.focus();
            onAgentComposerInput();
            closeAgentPopover();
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
              const input = getAgentComposerInput();
              if (!input) return;
              input.value = `${label} `;
              input.focus();
              onAgentComposerInput();
              closeAgentPopover();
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
              const input = getAgentComposerInput();
              if (input) {
                input.value = "";
                onAgentComposerInput();
              }
              closeAgentPopover();
              void submitAgentPrompt(label);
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
  for (const n of wb.SNAP.scene.nodes) {
    const id = cleanNodeIdOf(n.node_id);
    if (seen.has(id) || n.branch_id !== "main") continue;
    seen.add(id);
    if (!q || id.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)) {
      const summary = formatNodeHumanSummary(id, 18);
      const chipLabel = formatNodeHumanSummary(id, 14);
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

function openAgentPopover(mode: "slash" | "mention", query: string) {
  agentPopoverMode = mode;
  wb.agentPopoverItems = mode === "slash" ? buildSlashPopoverItems(query) : buildMentionPopoverItems(query);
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

export function onAgentComposerKeydown(ev: KeyboardEvent) {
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
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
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

export async function submitAgentPrompt(rawText: string, override: AgentIntent | null = null) {
  const trimmed = rawText.trim();
  if (!trimmed || !wb.SNAP) return;
  if (isActiveAgentSessionBusy()) {
    showToast(t("agent.busy"), "AGENT");
    return;
  }
  if (wb.agentSubView !== "chat") setAgentSubView("chat");

  pushAgentMessage({
    role: "user",
    htmlBody: `<p>${escapeHtml(trimmed)}</p>`,
    context: computeAgentContextItems().map((it) => ({ ...it })),
  });

  if (trimmed.startsWith("/")) {
    const [tokenWithSlash, ...rest] = trimmed.split(/\s+/);
    const token = tokenWithSlash.slice(1).toLowerCase();
    const remainder = rest.join(" ").trim();

    // Check plugin-registered slash commands and agent tools
    if (wb.pluginHost) {
      const slashRes = await wb.pluginHost.executeSlashCommand(token, remainder);
      if (slashRes.executed) {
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
      const validList = AGENT_SLASH_COMMANDS.map((c) => `<code>/${escapeHtml(slashToken(c))}</code>`).join(" ");
      pushAgentMessage({
        role: "agent",
        htmlBody: `<p>${escapeHtml(t("agent.unknownCommand"))} ${validList}</p>`,
      });
      return;
    }
    await runAgentQuickSkill(cmd.skill, remainder);
    return;
  }

  const intent = override ?? (detectAgentIntent(trimmed) as AgentIntent);
  if (intent === "weave") {
    await executeSemanticWeaveToMarkdown(trimmed);
    return;
  }
  await answerAgentQuestion(trimmed);
}
