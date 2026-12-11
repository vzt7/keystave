// Pure helpers for the agent panel's conversation menu (no DOM, no workbench state).

export interface ConversationRow {
  id: string;
  title: string;
  updatedAtMs: number;
}

export interface ConversationMenuItem {
  id: string;
  /** The conversation's title, or `untitled` when it has none. */
  label: string;
  updatedAtMs: number;
  active: boolean;
  /** True while this conversation is actively answering in the background or foreground. */
  busy?: boolean;
  /** True while this conversation is paused on a pending tool confirmation. */
  needsConfirm?: boolean;
}

export type RelativeTime =
  | { unit: "now" }
  | { unit: "minutes" | "hours" | "days"; n: number }
  | { unit: "date"; date: string };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a conversation was written: minutes, hours and days up to a week, then its date. */
export function relativeTime(updatedAtMs: number, nowMs: number): RelativeTime {
  const age = Math.max(0, nowMs - updatedAtMs);
  if (age < MINUTE) return { unit: "now" };
  if (age < HOUR) return { unit: "minutes", n: Math.floor(age / MINUTE) };
  if (age < DAY) return { unit: "hours", n: Math.floor(age / HOUR) };
  if (age < 7 * DAY) return { unit: "days", n: Math.floor(age / DAY) };
  const d = new Date(updatedAtMs);
  const pad = (v: number) => String(v).padStart(2, "0");
  return { unit: "date", date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` };
}

/**
 * The menu rows: every listed conversation, the open one marked. An open conversation that is
 * not listed yet (new and still empty) is left out; the menu's "new conversation" row stands for it.
 */
export function buildConversationMenuItems(
  rows: ConversationRow[],
  activeId: string,
  untitled: string,
  opts?: {
    busyIds?: ReadonlySet<string>;
    pendingConfirmIds?: ReadonlySet<string>;
  },
): ConversationMenuItem[] {
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.id) && seen.add(r.id))
    .map((r) => ({
      id: r.id,
      label: r.title.trim() || untitled,
      updatedAtMs: r.updatedAtMs,
      active: r.id === activeId,
      ...(opts?.busyIds?.has(r.id) ? { busy: true } : {}),
      ...(opts?.pendingConfirmIds?.has(r.id) ? { needsConfirm: true } : {}),
    }));
}

/** `<file name>#L<start>[-L<end>]` for the conversation an extraction opens. */
export function extractionSourceLabel(sourcePath: string, lineRange?: string): string {
  const name = sourcePath.split("/").pop() || sourcePath;
  const anchor = lineRange?.trim().replace(/^#/, "");
  return anchor ? `${name}#${anchor}` : name;
}

const normalizeForSearch = (text: string) => text.normalize("NFKC").toLowerCase();

/** Rows whose shown label contains every space-separated term of `query` (case- and width-insensitive). */
export function filterConversationMenuItems(items: ConversationMenuItem[], query: string): ConversationMenuItem[] {
  const terms = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return items;
  return items.filter((item) => {
    const label = normalizeForSearch(item.label);
    return terms.every((term) => label.includes(term));
  });
}

/** What the feed showed before a full re-render, and what it shows after. */
export interface FeedRenderChange {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  prevFirstId: string | undefined;
  nextFirstId: string | undefined;
  prevLength: number;
  nextLength: number;
}

/** Within this many pixels of the end the user is reading the latest message. */
const FEED_BOTTOM_SLACK_PX = 48;

/**
 * Where a full feed re-render leaves the scroll: at the bottom when the user was already there,
 * when messages were added, or when another conversation is shown; otherwise where it was.
 */
export function feedScrollAfterRender(change: FeedRenderChange): "bottom" | "keep" {
  const atBottom = change.scrollHeight - change.scrollTop - change.clientHeight < FEED_BOTTOM_SLACK_PX;
  const otherConversation = change.prevFirstId !== change.nextFirstId;
  const grew = change.nextLength > change.prevLength;
  return atBottom || otherConversation || grew ? "bottom" : "keep";
}
