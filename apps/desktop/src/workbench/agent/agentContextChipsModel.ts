// Pure layout rules for the context chips row inside the composer (`#agent-context-bar`).
import type { AgentContextItem } from "./agentTypes.ts";

/** Chips shown before the rest fold into a `+N` button. */
export const CONTEXT_CHIP_LIMIT = 3;

export interface ContextChipSlot {
  item: AgentContextItem;
  /** Not in the previous render: it plays the short enter animation. */
  isNew: boolean;
}

export interface ContextChipLayout {
  visible: ContextChipSlot[];
  /** Chips folded behind `+N` (0 when expanded or under the limit). */
  hiddenCount: number;
}

/**
 * Orders the chips so what the user just did is in view: pinned (`@`) items first, newest first,
 * then the ones that follow the canvas in their own order. Past `limit`, the rest fold into `+N`
 * unless the row is expanded.
 */
export function layoutContextChips(
  items: readonly AgentContextItem[],
  previousKeys: ReadonlySet<string>,
  expanded: boolean,
  limit: number = CONTEXT_CHIP_LIMIT,
): ContextChipLayout {
  const pinned = items.filter((it) => it.pinned).reverse();
  const followed = items.filter((it) => !it.pinned);
  const ordered = [...pinned, ...followed].map((item) => ({ item, isNew: !previousKeys.has(item.key) }));
  if (expanded || ordered.length <= limit) return { visible: ordered, hiddenCount: 0 };
  return { visible: ordered.slice(0, limit), hiddenCount: ordered.length - limit };
}
