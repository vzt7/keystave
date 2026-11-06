// Agent panel conversations: start a new one, switch between saved ones, delete one.
//
// Each project branch keeps any number of conversations host-side (`agent_session_*`); the
// runtime decides which one the next prompt goes to. `#agent-conversation-bar` at the top of the
// panel names the open one; its menu (`#agent-conversation-menu`) is a legacy popover at body
// level, placed under the bar's switcher: clicks inside stop at the menu, a click elsewhere or Esc
// closes it, and deleting takes a second click on the same row instead of a native dialog.
import { Icons } from "../../icons.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { bumpAgentFeed } from "./agentContext.ts";
import {
  buildConversationMenuItems,
  type ConversationMenuItem,
  filterConversationMenuItems,
  relativeTime,
  type RelativeTime,
} from "./agentConversationModel.ts";
import {
  forgetAgentConversationFeed,
  renderAgentChatFeed,
  showAgentConversationFeed,
  stashAgentConversationFeed,
  syncAgentProjectScope,
} from "./agentRender.ts";
import { piAgentRuntime } from "./agentRuntime.ts";

const MENU_ID = "agent-conversation-menu";
const TRIGGER_ID = "agent-conversations-btn";
/** Matches `.ap-conv-menu` width in agent.css. */
const MENU_WIDTH = 300;
const MENU_MARGIN = 12;
/** How long a delete button waits for its confirming second click. */
const DELETE_CONFIRM_MS = 3000;

let menuRenderToken = 0;
/** The branch's conversations from the last listing; the search box filters these. */
let menuItems: ConversationMenuItem[] = [];
let pendingDelete: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;

function scope(): { projectId: string; branchId: string } | null {
  if (!wb.SNAP) return null;
  return { projectId: wb.SNAP.active_project_id, branchId: wb.SNAP.active_branch_id || "main" };
}

/** False (with a toast) while a turn runs: its conversation must stay open until it ends. */
function canChangeConversation(): boolean {
  if (!piAgentRuntime.isBusy()) return true;
  showToast(t("agent.conversationBusy"), "AGENT");
  return false;
}

function timeLabel(rel: RelativeTime): string {
  switch (rel.unit) {
    case "now":
      return t("agent.timeJustNow");
    case "minutes":
      return tf("agent.timeMinutes", { n: rel.n });
    case "hours":
      return tf("agent.timeHours", { n: rel.n });
    case "days":
      return tf("agent.timeDays", { n: rel.n });
    case "date":
      return rel.date;
  }
}

/**
 * Opens a new, empty conversation on the active branch (the one before stays in the menu).
 * `title` names it, e.g. after the source an extraction reads. False while a turn runs.
 */
export function startAgentConversation(title?: string): boolean {
  const s = scope();
  if (!s || !canChangeConversation()) return false;
  syncAgentProjectScope();
  stashAgentConversationFeed();
  piAgentRuntime.startConversation(s.projectId, s.branchId, title);
  wb.agentChatHistory = [];
  wb.agentPinnedContext = [];
  wb.agentDismissedContext.clear();
  bumpAgentFeed();
  renderAgentChatFeed(true);
  closeAgentConversationMenu();
  return true;
}

export async function switchAgentConversation(conversationId: string): Promise<void> {
  const s = scope();
  if (!s || !canChangeConversation()) return;
  syncAgentProjectScope();
  closeAgentConversationMenu();
  if (piAgentRuntime.getActiveConversationId(s.projectId, s.branchId) === conversationId) return;
  stashAgentConversationFeed();
  const transcript = await piAgentRuntime.switchConversation(s.projectId, s.branchId, conversationId);
  showAgentConversationFeed(conversationId, transcript);
}

export async function deleteAgentConversation(conversationId: string): Promise<void> {
  const s = scope();
  if (!s || !canChangeConversation()) return;
  const wasActive = piAgentRuntime.getActiveConversationId(s.projectId, s.branchId) === conversationId;
  try {
    await piAgentRuntime.deleteConversation(s.projectId, s.branchId, conversationId);
  } catch (err) {
    showToast(`${t("agent.conversationDeleteFailed")} ${err instanceof Error ? err.message : String(err)}`, "AGENT");
    return;
  }
  forgetAgentConversationFeed(conversationId);
  if (wasActive) {
    wb.agentChatHistory = [];
    bumpAgentFeed();
    renderAgentChatFeed(true);
  }
  await renderAgentConversationMenu();
}

export function isAgentConversationMenuOpen(): boolean {
  return Boolean(document.getElementById(MENU_ID)?.classList.contains("open"));
}

export function closeAgentConversationMenu(): void {
  const menu = document.getElementById(MENU_ID);
  if (menu?.classList.contains("open")) {
    // The next opening starts with an empty search.
    menu.innerHTML = "";
    menuItems = [];
  }
  menu?.classList.remove("open");
  document.getElementById(TRIGGER_ID)?.setAttribute("aria-expanded", "false");
  clearPendingDelete();
}

export function toggleAgentConversationMenu(): void {
  if (isAgentConversationMenuOpen()) {
    closeAgentConversationMenu();
    return;
  }
  const menu = document.getElementById(MENU_ID);
  const trigger = document.getElementById(TRIGGER_ID);
  if (!menu || !trigger) return;
  // Fixed under the trigger, left edges aligned, kept inside the window.
  const rect = trigger.getBoundingClientRect();
  const left = Math.max(MENU_MARGIN, Math.min(window.innerWidth - MENU_WIDTH - MENU_MARGIN, rect.left));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(rect.bottom + 6)}px`;
  menu.classList.add("open");
  document.getElementById(TRIGGER_ID)?.setAttribute("aria-expanded", "true");
  void renderAgentConversationMenu().then(() =>
    menu.querySelector<HTMLInputElement>(".ap-conv-search-input")?.focus({ preventScroll: true }),
  );
}

/** Fills the menu from the host listing; a slower earlier render never overwrites a later one. */
export async function renderAgentConversationMenu(): Promise<void> {
  const menu = document.getElementById(MENU_ID);
  const s = scope();
  if (!menu || !s) return;
  const token = ++menuRenderToken;
  const rows = await piAgentRuntime.listConversations(s.projectId, s.branchId);
  if (token !== menuRenderToken) return;
  const activeId = piAgentRuntime.getActiveConversationId(s.projectId, s.branchId);
  menuItems = buildConversationMenuItems(rows, activeId, t("agent.conversationUntitled"));
  // The head and the search box are drawn once per opening, so typing never loses focus.
  if (!menu.querySelector(".ap-conv-search")) {
    menu.setAttribute("aria-label", t("agent.conversations"));
    menu.innerHTML = `<div class="ap-conv-head">
      <span class="ap-conv-head-label">${escapeHtml(t("agent.conversations"))}</span>
      <button type="button" class="ap-conv-new" data-conv-new="true">${Icons.newChat}<span>${escapeHtml(t("agent.newConversation"))}</span></button>
    </div>
    <label class="ap-conv-search">
      ${Icons.search}
      <input type="search" class="ap-conv-search-input" id="agent-conversation-search" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(t("agent.conversationSearch"))}" aria-label="${escapeHtml(t("agent.conversationSearch"))}">
    </label>
    <div class="ap-conv-list" role="group"></div>`;
  }
  renderConversationList();
}

/** Redraws the rows that match the search box (only the list, never the box). */
function renderConversationList(): void {
  const menu = document.getElementById(MENU_ID);
  const listEl = menu?.querySelector<HTMLElement>(".ap-conv-list");
  if (!listEl) return;
  clearPendingDelete();
  const query = menu?.querySelector<HTMLInputElement>(".ap-conv-search-input")?.value ?? "";
  const shown = filterConversationMenuItems(menuItems, query);
  const now = Date.now();
  if (shown.length === 0) {
    const key = menuItems.length === 0 ? "agent.conversationsEmpty" : "agent.conversationSearchEmpty";
    listEl.innerHTML = `<div class="ap-conv-empty">${escapeHtml(t(key))}</div>`;
    return;
  }
  listEl.innerHTML = shown
    .map(
      (item) => `<div class="ap-conv-item${item.active ? " active" : ""}" role="menuitem" tabindex="0" data-conv-id="${escapeHtml(item.id)}" title="${escapeHtml(item.label)}">
          <span class="ap-conv-dot" aria-hidden="true"></span>
          <span class="ap-conv-title">${escapeHtml(item.label)}</span>
          <span class="ap-conv-time">${escapeHtml(item.active ? t("agent.conversationCurrent") : timeLabel(relativeTime(item.updatedAtMs, now)))}</span>
          <button type="button" class="ap-conv-delete" data-conv-delete="${escapeHtml(item.id)}" data-confirm="false" title="${escapeHtml(t("agent.conversationDelete"))}" aria-label="${escapeHtml(t("agent.conversationDelete"))}">${Icons.close}</button>
        </div>`,
    )
    .join("");
}

export function onAgentConversationSearchInput(): void {
  renderConversationList();
}

function clearPendingDelete(): void {
  if (!pendingDelete) return;
  clearTimeout(pendingDelete.timer);
  const btn = document.querySelector<HTMLElement>(`[data-conv-delete="${CSS.escape(pendingDelete.id)}"]`);
  btn?.setAttribute("data-confirm", "false");
  btn?.setAttribute("title", t("agent.conversationDelete"));
  pendingDelete = null;
}

/** First click arms the row's delete button; a second click within a few seconds deletes. */
function onDeleteClick(btn: HTMLElement, conversationId: string): void {
  if (pendingDelete?.id === conversationId) {
    clearPendingDelete();
    void deleteAgentConversation(conversationId);
    return;
  }
  clearPendingDelete();
  btn.setAttribute("data-confirm", "true");
  btn.setAttribute("title", t("agent.conversationDeleteConfirm"));
  pendingDelete = { id: conversationId, timer: setTimeout(clearPendingDelete, DELETE_CONFIRM_MS) };
}

export function onAgentConversationMenuClick(ev: MouseEvent): void {
  ev.stopPropagation();
  const target = ev.target as HTMLElement;
  if (target.closest("[data-conv-new]")) {
    startAgentConversation();
    return;
  }
  const del = target.closest<HTMLElement>("[data-conv-delete]");
  if (del?.dataset.convDelete) {
    onDeleteClick(del, del.dataset.convDelete);
    return;
  }
  const row = target.closest<HTMLElement>("[data-conv-id]");
  if (row?.dataset.convId) void switchAgentConversation(row.dataset.convId);
}

export function onAgentConversationMenuKeydown(ev: KeyboardEvent): void {
  const target = ev.target as HTMLElement;
  if (target.classList.contains("ap-conv-search-input")) {
    const first = filterConversationMenuItems(menuItems, (target as HTMLInputElement).value)[0];
    if (ev.key === "Enter" && first) {
      ev.preventDefault();
      void switchAgentConversation(first.id);
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      document.getElementById(MENU_ID)?.querySelector<HTMLElement>(".ap-conv-item")?.focus();
    }
    return;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    const row = target.closest<HTMLElement>(".ap-conv-item");
    const next = ev.key === "ArrowDown" ? row?.nextElementSibling : row?.previousElementSibling;
    if (next instanceof HTMLElement) {
      ev.preventDefault();
      next.focus();
    } else if (ev.key === "ArrowUp" && row) {
      ev.preventDefault();
      document.getElementById(MENU_ID)?.querySelector<HTMLElement>(".ap-conv-search-input")?.focus();
    }
    return;
  }
  if (ev.key !== "Enter" && ev.key !== " ") return;
  const row = (ev.target as HTMLElement).closest<HTMLElement>("[data-conv-id]");
  if (!row?.dataset.convId || (ev.target as HTMLElement).closest("[data-conv-delete]")) return;
  ev.preventDefault();
  void switchAgentConversation(row.dataset.convId);
}
