// What the canvas shows at a scrubber date: the `as_of_time` rules of storage-and-bitemporal.md §5.

export interface AsOfTimeNode {
  status: string;
  event_time: string | null;
  recorded_at: string;
  invalidated_at: string | null;
}

/** The `YYYY-MM-DD` day of a date or ISO timestamp. The scrubber works in whole days, like the host. */
export function dayOf(date: string): string {
  return date.trim().slice(0, 10);
}

/**
 * Whether the vault knew `node` at scrubber date `scrubDate` (`null` is live): recorded on or
 * before that day and, when it has an event time, happened on or before it. A node written today
 * about last month stays hidden before today ([PIT-36]).
 */
export function isNodeKnownAsOf(node: AsOfTimeNode, scrubDate: string | null): boolean {
  if (!scrubDate) return true;
  const day = dayOf(scrubDate);
  if (dayOf(node.recorded_at) > day) return false;
  return !node.event_time || dayOf(node.event_time) <= day;
}

/** The status `node` draws with at `scrubDate`: a falsification dated after that day is not yet in effect. */
export function statusAsOf(node: AsOfTimeNode, scrubDate: string | null): string {
  if (
    scrubDate &&
    node.status === "falsified" &&
    node.invalidated_at &&
    dayOf(node.invalidated_at) > dayOf(scrubDate)
  ) {
    return "active";
  }
  return node.status;
}
