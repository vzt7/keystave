import { conversationGeneration } from "../../piAgentRuntime.ts";
import { getAgentComposerInput } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { branchGeneration, matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { ConversationRow } from "./agentConversationModel.ts";

interface Draft {
  id: string;
  updatedAtMs: number;
  text: string;
  selection: [number, number];
  pinned: typeof wb.agentPinnedContext;
  dismissed: Set<string>;
  intent: typeof wb.agentIntentOverride;
  lockedNode: string | null;
}

// Drafts never enter the transcript or storage. The live textarea belongs to the last
// bound scope, even when the snapshot or runtime has already switched to the next one.
const parked = new Map<string, Map<string, Draft>>();
let active: { scope: string; id: string } | null = null;

export function conversationScope(): ProjectScope {
  const scope = projectScope(wb.SNAP);
  if (scope.branch_id === "main") return scope;
  const generation = conversationGeneration(branchGeneration(wb.SNAP, scope.branch_id));
  return generation ? { ...scope, targetGeneration: generation } : scope;
}

export function matchesConversationScope(origin: ProjectScope): boolean {
  return matchesScope(origin, wb.SNAP) && origin.targetGeneration === conversationScope().targetGeneration;
}

export function bindAgentComposer(id: string) {
  const scope = JSON.stringify(conversationScope());
  if (active?.scope === scope && active.id === id) return;
  const input = typeof document === "undefined" ? null : getAgentComposerInput();
  if (active && input && (input.value || wb.agentPinnedContext.length || wb.agentDismissedContext.size)) {
    const drafts = parked.get(active.scope) ?? new Map<string, Draft>();
    drafts.set(active.id, {
      id: active.id,
      updatedAtMs: Date.now(),
      text: input.value,
      selection: [input.selectionStart, input.selectionEnd],
      pinned: wb.agentPinnedContext,
      dismissed: wb.agentDismissedContext,
      lockedNode: wb.agentLockedNodeId,
      intent: wb.agentIntentOverride,
    });
    parked.set(active.scope, drafts);
  }

  const drafts = parked.get(scope);
  const draft = drafts?.get(id);
  drafts?.delete(id);
  if (!drafts?.size) parked.delete(scope);
  active = { scope, id };
  wb.agentPinnedContext = draft?.pinned ?? [];
  wb.agentDismissedContext = draft?.dismissed ?? new Set();
  wb.agentLockedNodeId = draft?.lockedNode ?? null;
  wb.agentIntentOverride = draft?.intent ?? null;
  if (input) {
    input.value = draft?.text ?? "";
    if (draft) input.setSelectionRange(...draft.selection);
    hooks.onAgentDraftRestored(input);
  }
}

// An unsent first message has no host transcript yet. Keep its conversation reachable.
export function draftConversationRows(origin: ProjectScope): ConversationRow[] {
  const drafts = parked.get(JSON.stringify(origin));
  if (!drafts) return [];
  return [...drafts.values()].reverse().filter(d => d.text.trim() || d.pinned.length)
    .map(({ id, updatedAtMs, text }) => ({ id, updatedAtMs, title: text.trim().split(/\r?\n/)[0].slice(0, 50) }));
}

export function forgetComposerDraft(origin: ProjectScope, id: string) {
  const scope = JSON.stringify(origin);
  const drafts = parked.get(scope);
  drafts?.delete(id);
  if (!drafts?.size) parked.delete(scope);
  if (active?.scope === scope && active.id === id) active = null;
}

export function resetComposerDraftsForTest() {
  active = null;
  parked.clear();
}
