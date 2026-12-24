// Agent context items, intents, slash lookup and feed bookkeeping.
import { isNodeKnownAsOf, statusAsOf } from "../canvas/asOfTime.ts";
import { nodeSelectionKey, selectionNodeRef } from "../canvas/nodeIdentity.ts";
import { findSelectedCanvasNode, withActiveBranchStatus } from "../canvas/selection.ts";
import { Icons } from "../../icons.ts";
import { formatNodeHumanSummary } from "../core/dom.ts";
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

export function agentContextDate(): string | null {
  const day = wb.SNAP?.scrubber_timestamp;
  return day && !wb.agentDismissedContext.has(`slice:${day}`) ? day : null;
}

/** Keep canvas identities until the tool boundary. A lock holds a selection key too. */
export function computeAgentContextItems(): AgentContextItem[] {
  const snap = wb.SNAP;
  if (!snap) return [];
  const items: AgentContextItem[] = [];
  const day = agentContextDate();
  const focus = wb.agentFollowCanvas ? wb.focusedNodeKey : wb.agentLockedNodeId;
  const selected = wb.agentFollowCanvas && wb.selectedNodeIds.size
    ? wb.selectedNodeIds : focus ? [focus] : [];
  const pinned = new Map(wb.agentPinnedContext.map(item => [item.key, item]));
  const addNode = (id: string) => {
    const key = `node:${id}`;
    const { nodeId, branchId } = selectionNodeRef(id);
    const node = findSelectedCanvasNode(id, snap);
    if (!node || !isNodeKnownAsOf(node, day)) return;
    const active = snap.active_branch_id || "main";
    if (branchId !== "main" && branchId !== active && !(active === "main" && wb.showAllWhatIfBranches)) return;
    const effective = withActiveBranchStatus(node, snap);
    const summary = formatNodeHumanSummary(nodeId, 14, branchId);
    items.push({
      key, kind: "node", value: nodeId, branchId,
      label: branchId === "main" ? summary : `${branchId.replace(/^what-if\//, "")} · ${summary}`,
      status: statusAsOf(effective, day),
      focused: focus === id,
      removable: true,
      pinned: pinned.has(key),
    });
  };
  for (const id of selected) addNode(nodeSelectionKey(id));
  if (snap.highlighted_entity) {
    items.push({
      key: `entity:${snap.highlighted_entity}`,
      kind: "entity",
      value: snap.highlighted_entity,
      label: `@${snap.highlighted_entity}`,
      removable: true,
    });
  }
  if (snap.scrubber_timestamp) {
    items.push({
      key: `slice:${snap.scrubber_timestamp}`,
      kind: "slice",
      value: snap.scrubber_timestamp,
      label: `${t("agent.ctxSlice")} ${snap.scrubber_timestamp}`,
      removable: true,
    });
  }
  if (snap.active_branch_id && snap.active_branch_id !== "main") {
    const activeBranch = snap.active_branch_id;
    const branchDetail = snap.overview?.what_if_details?.find(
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
  for (const item of items) pinned.delete(item.key);
  for (const p of pinned.values()) {
    if (p.kind === "node") addNode(nodeSelectionKey(p.value, p.branchId));
    else items.push(p);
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
