// What the canvas shows at a scrubber date: the `as_of_time` rules of storage-and-bitemporal.md §4.

import type { NodeSpatialLayout } from "../core/types.ts";

export type AsOfTimeNode = Pick<
  NodeSpatialLayout,
  "status" | "event_time" | "recorded_at" | "invalidated_at" | "status_changes"
>;

/** The `YYYY-MM-DD` day of a date or ISO timestamp. The scrubber works in whole days, like the host. */
export function dayOf(date: string): string {
  return date.trim().slice(0, 10);
}

/**
 * Whether the vault knew `node` at scrubber date `scrubDate` (`null` is live): recorded on or
 * before that day and, when it has an event time, happened on or before it. A node written today
 * about last month stays hidden before today ([PIT-36]).
 */
export function isNodeKnownAsOf(
  node: Pick<AsOfTimeNode, "recorded_at" | "event_time">,
  scrubDate: string | null,
): boolean {
  if (!scrubDate) return true;
  const day = dayOf(scrubDate);
  if (!day) return true;
  const recorded = node.recorded_at.trim();
  if (recorded !== "1970-01-01T00:00:00Z" && dayOf(recorded) > day) return false;
  return !node.event_time || dayOf(node.event_time) <= day;
}

/** Core emits sorted changes from an initially active historical state. Scrubbing only looks
 * up the last change through the selected calendar day, without walking edges or calling IPC. */
export function statusAsOf(node: AsOfTimeNode, scrubDate: string | null): string {
  if (!scrubDate) return node.status;
  const day = dayOf(scrubDate);
  if (!day) return node.status;
  const changes = node.status_changes;
  if (!changes?.length) {
    // A scene from an older host can still carry a directly dated falsification.
    const invalidated = node.invalidated_at && dayOf(node.invalidated_at);
    return invalidated && invalidated <= day ? "falsified" : "active";
  }
  let lo = 0;
  let hi = changes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (changes[mid].day <= day) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? "active" : changes[lo - 1].status;
}
