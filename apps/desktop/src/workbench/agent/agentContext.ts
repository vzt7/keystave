// Agent context items, intents, slash lookup and feed bookkeeping.
import { selectedDocumentIds } from "../canvas/nodeIdentity.ts";
import { Icons } from "../../icons.ts";
import { cleanNodeIdOf, formatNodeHumanSummary } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { isByokReady } from "../settings/byokModel.ts";
import {
  AGENT_SLASH_COMMANDS,
  type AgentChatMessage,
  type AgentContextItem,
  type AgentIntent,
  type AgentSlashCommand,
} from "./agentTypes.ts";

/**
 * Returns `true` only when the current snapshot explicitly carries BYOK state and reports it as
 * disabled/unconfigured. Snapshots without a `byok` section (such as minimal unit-test fixtures)
 * return `false` so non-BYOK unit tests stay decoupled.
 */
export function isAgentByokExplicitlyDisabled(snap = wb.SNAP): boolean {
  const byok = snap?.byok;
  if (!byok) return false;
  if (byok.byok_configured === undefined && byok.effective_config === undefined) {
    return false;
  }
  return !isByokReady(byok);
}

export function bumpAgentFeed() {
  wb.agentFeedVersion++;
}

export function findAgentMessage(id: string | undefined): AgentChatMessage | undefined {
  if (!id) return undefined;
  return wb.agentChatHistory.find((m) => m.id === id);
}

export function isAgentPanelVisible(): boolean {
  return (
    wb.rightPanelView === "agent" &&
    (wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded")
  );
}

export function ensureCanvasStageForAgentAction() {
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
}

export function computeAgentContextItems(): AgentContextItem[] {
  if (!wb.SNAP) return [];
  const items: AgentContextItem[] = [];
  const activeNodeIds = wb.agentFollowCanvas
    ? wb.selectedNodeIds.size > 0
      ? selectedDocumentIds(wb.selectedNodeIds)
      : wb.focusedNodeId
        ? [cleanNodeIdOf(wb.focusedNodeId)]
        : []
    : wb.agentLockedNodeId
      ? [cleanNodeIdOf(wb.agentLockedNodeId)]
      : [];
  for (const rawId of activeNodeIds) {
    const cleanId = cleanNodeIdOf(rawId);
    items.push({
      key: `node:${cleanId}`,
      kind: "node",
      value: cleanId,
      label: formatNodeHumanSummary(cleanId, 14),
      removable: true,
    });
  }
  if (wb.SNAP.highlighted_entity) {
    items.push({
      key: `entity:${wb.SNAP.highlighted_entity}`,
      kind: "entity",
      value: wb.SNAP.highlighted_entity,
      label: `@${wb.SNAP.highlighted_entity}`,
      removable: true,
    });
  }
  if (wb.SNAP.scrubber_timestamp) {
    items.push({
      key: `slice:${wb.SNAP.scrubber_timestamp}`,
      kind: "slice",
      value: wb.SNAP.scrubber_timestamp,
      label: `${t("agent.ctxSlice")} ${wb.SNAP.scrubber_timestamp}`,
      removable: true,
    });
  }
  if (wb.SNAP.active_branch_id && wb.SNAP.active_branch_id !== "main") {
    const activeBranch = wb.SNAP.active_branch_id;
    const branchDetail = wb.SNAP.overview?.what_if_details?.find(
      (d) => d.branch_id === activeBranch,
    );
    const branchLabel =
      branchDetail?.title?.trim() || activeBranch.replace(/^what-if\//i, "");
    items.push({
      key: `branch:${activeBranch}`,
      kind: "branch",
      value: activeBranch,
      label: branchLabel,
      removable: false,
    });
  }
  for (const p of wb.agentPinnedContext) {
    if (!items.some((it) => it.key === p.key)) {
      items.push(p);
    }
  }
  return items.filter((it) => !wb.agentDismissedContext.has(it.key));
}

export function contextChipIconName(kind: AgentContextItem["kind"]): keyof typeof Icons {
  switch (kind) {
    case "project":
      return "layers";
    case "doc":
      return "fileText";
    case "slice":
      return "clock";
    case "branch":
      return "gitBranch";
    case "node":
      return "hash";
    case "entity":
      return "user";
    default:
      return "tag";
  }
}

export function contextChipIcon(kind: AgentContextItem["kind"]): string {
  return Icons[contextChipIconName(kind)];
}

export function detectAgentIntent(text: string): AgentIntent | "slash" {
  const s = text.trim();
  if (!s) return "ask";
  if (s.startsWith("/")) return "slash";
  if (s.startsWith("- [")) return "weave";
  const question =
    /[?？]|为什么|如何|怎么|总结|分析|有哪些|什么|帮我|查看|巡检|诊断|解释|是否|能否|哪些|why|how|what|which|summar|audit|explain|should|could/i.test(
      s,
    );
  const event =
    /\b20\d{2}-\d{2}-\d{2}\b/.test(s) ||
    ((s.includes("@") || s.includes("#")) &&
      /决定|签署|发现|启动|确认|推翻|证伪|完成|切换|上线|撤回|暂停|decided|launched|signed|found|shipped|paused/i.test(
        s,
      ));
  return event && !question ? "weave" : "ask";
}

export function findSlashCommand(token: string): AgentSlashCommand | undefined {
  const lower = token.toLowerCase();
  return AGENT_SLASH_COMMANDS.find((c) => c.aliases.some((a) => a.toLowerCase() === lower));
}

export function slashToken(cmd: AgentSlashCommand): string {
  return cmd.id;
}
