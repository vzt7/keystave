// Agent panel conversations controller: start, switch, search, and 2-click delete.
// Menu markup (`#agent-conversation-menu`) lives in `workbench/ui/AgentMenusIsland.tsx`.
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import type { ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { conversationScope, draftConversationRows, forgetComposerDraft, matchesConversationScope } from "./agentComposerDrafts.ts";
import { buildConversationMenuItems, type ConversationMenuItem } from "./agentConversationModel.ts";
import {
  forgetAgentConversationFeed,
  getPendingConfirmationConversationIds,
  onAgentConfirmStateChange,
  openFreshAgentConversationFeed,
  showAgentConversationFeed,
  stashAgentConversationFeed,
  syncAgentProjectScope,
} from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import { agentStore, setAgentConversationMenuState } from "./agentStore.ts";

const TRIGGER_ID = "agent-conversations-btn";
/** Matches `.ap-conv-menu` width in agent.css. */
const MENU_WIDTH = 300;
const MENU_MARGIN = 12;
/** How long a delete button waits for its confirming second click. */
const DELETE_CONFIRM_MS = 3000;

let menuRenderToken = 0;
let pendingDelete: { id: string; origin: ProjectScope; timer: ReturnType<typeof setTimeout> } | null = null;

function scope(): { projectId: string; branchId: string } | null {
  if (!wb.SNAP) return null;
  return { projectId: wb.SNAP.active_project_id, branchId: wb.SNAP.active_branch_id || "main" };
}

/**
 * Opens a new, empty conversation on the active branch (any running conversation keeps answering
 * in the background and remains selectable from the menu).
 * `title` names it, e.g. after the source an extraction reads.
 */
export function startAgentConversation(title?: string): boolean {
  const s = scope();
  if (!s) return false;
  syncAgentProjectScope();
  stashAgentConversationFeed();
  const id = piAgentRuntime.startConversation(s.projectId, s.branchId, title);
  openFreshAgentConversationFeed(id);
  closeAgentConversationMenu();
  return true;
}

export async function switchAgentConversation(conversationId: string): Promise<void> {
  const s = scope();
  if (!s) return;
  syncAgentProjectScope();
  closeAgentConversationMenu();
  const origin = conversationScope();
  stashAgentConversationFeed();
  const loading = piAgentRuntime.switchConversation(s.projectId, s.branchId, conversationId);
  if (piAgentRuntime.getActiveConversationId(s.projectId, s.branchId) !== conversationId) return;
  // Selection changes synchronously. Bind the new feed now so a second switch
  // cannot stash the previous transcript under the pending conversation.
  showAgentConversationFeed(conversationId, []);
  const transcript = await loading;
  if (!matchesConversationScope(origin) ||
      piAgentRuntime.getActiveConversationId(s.projectId, s.branchId) !== conversationId) return;
  showAgentConversationFeed(conversationId, transcript);
}

export async function deleteAgentConversation(
  conversationId: string, origin: ProjectScope = conversationScope(),
): Promise<void> {
  const s = scope();
  if (!s || !matchesConversationScope(origin)) return;
  if (piAgentRuntime.isSessionBusy(s.projectId, s.branchId, conversationId)) {
    showToast(t("agent.conversationBusy"), "AGENT");
    return;
  }
  let fresh: string | undefined;
  try {
    fresh = await piAgentRuntime.deleteConversation(s.projectId, s.branchId, conversationId, origin.project_root);
  } catch (err) {
    showToast(
      `${t("agent.conversationDeleteFailed")} ${err instanceof Error ? err.message : String(err)}`,
      "AGENT",
    );
    return;
  }
  forgetComposerDraft(origin, conversationId);
  if (!matchesConversationScope(origin)) return;
  forgetAgentConversationFeed(conversationId);
  if (fresh && piAgentRuntime.getActiveConversationId(s.projectId, s.branchId) === fresh) {
    openFreshAgentConversationFeed(fresh);
  }
  await renderAgentConversationMenu();
}

export function clearAgentConversationPendingDelete(): void {
  if (!pendingDelete) return;
  clearTimeout(pendingDelete.timer);
  pendingDelete = null;
  setAgentConversationMenuState({ pendingDeleteId: null });
}

/** First click arms the row's delete button; a second click within 3 seconds deletes. */
export function triggerAgentConversationDelete(conversationId: string): void {
  if (pendingDelete?.id === conversationId) {
    const { origin } = pendingDelete;
    clearAgentConversationPendingDelete();
    void deleteAgentConversation(conversationId, origin);
    return;
  }
  clearAgentConversationPendingDelete();
  setAgentConversationMenuState({ pendingDeleteId: conversationId });
  pendingDelete = {
    id: conversationId,
    origin: conversationScope(),
    timer: setTimeout(clearAgentConversationPendingDelete, DELETE_CONFIRM_MS),
  };
}

export function isAgentConversationMenuOpen(): boolean {
  return agentStore.getState().conversationMenu.open;
}

export function closeAgentConversationMenu(): void {
  clearAgentConversationPendingDelete();
  if (agentStore.getState().conversationMenu.open) {
    setAgentConversationMenuState({ open: false, items: [], pendingDeleteId: null });
  }
  if (typeof document !== "undefined") {
    document.getElementById(TRIGGER_ID)?.setAttribute("aria-expanded", "false");
  }
}

export function toggleAgentConversationMenu(): void {
  if (isAgentConversationMenuOpen()) {
    closeAgentConversationMenu();
    return;
  }
  const trigger = typeof document !== "undefined" ? document.getElementById(TRIGGER_ID) : null;
  let leftPx = MENU_MARGIN;
  let topPx = 44;
  if (trigger) {
    const rect = trigger.getBoundingClientRect();
    const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
    leftPx = Math.round(
      Math.max(MENU_MARGIN, Math.min(winW - MENU_WIDTH - MENU_MARGIN, rect.left)),
    );
    topPx = Math.round(rect.bottom + 6);
    trigger.setAttribute("aria-expanded", "true");
  }
  setAgentConversationMenuState({ open: true, leftPx, topPx, pendingDeleteId: null });
  void renderAgentConversationMenu();
}

/** Fills the menu from the host listing; a slower earlier render never overwrites a later one. */
export async function renderAgentConversationMenu(): Promise<void> {
  const s = scope();
  if (!s) return;
  const token = ++menuRenderToken;
  const origin = conversationScope();
  const rows = await piAgentRuntime.listConversations(s.projectId, s.branchId);
  if (token !== menuRenderToken || !matchesConversationScope(origin)) return;
  const activeId = piAgentRuntime.getActiveConversationId(s.projectId, s.branchId);
  const busyIds = piAgentRuntime.getBusyConversationIds(s.projectId, s.branchId);
  const pendingConfirmIds = getPendingConfirmationConversationIds(s.projectId, s.branchId);
  const items: ConversationMenuItem[] = buildConversationMenuItems(
    [...rows, ...draftConversationRows(origin)],
    activeId,
    t("agent.conversationUntitled"),
    { busyIds, pendingConfirmIds },
  );
  clearAgentConversationPendingDelete();
  setAgentConversationMenuState({ items });
}

const refreshOpenConversationMenu = () => {
  if (isAgentConversationMenuOpen()) {
    void renderAgentConversationMenu();
  }
};
piAgentRuntime.onBusyChange(refreshOpenConversationMenu);
onAgentConfirmStateChange(refreshOpenConversationMenu);
