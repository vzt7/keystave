import type { WorldNodeHitBox } from "./canvasTypes.ts";

// The core ID grammar permits letters, digits, "_", "-" and "/". Colons
// are reserved here for the same id::branch keys the spatial layout uses.
// Ordinary mainline IDs stay unqualified throughout the hot path.
export function nodeSelectionKey(nodeId: string, branchId?: string | null): string {
  const id = nodeId.startsWith("#") ? nodeId.slice(1) : nodeId;
  return branchId && branchId !== "main" ? `${id}::${branchId}` : id;
}

export function selectionNodeId(key: string): string {
  const separator = key.indexOf("::");
  return separator < 0 ? key : key.slice(0, separator);
}

export function selectionBranchId(key: string): string {
  const separator = key.indexOf("::");
  return separator < 0 ? "main" : key.slice(separator + 2);
}

export function selectionNodeRef(key: string) {
  return { nodeId: selectionNodeId(key), branchId: selectionBranchId(key) };
}

/** Legacy plugin and agent lists accept each document ID once, even in compare mode. */
export function selectedDocumentIds(keys: ReadonlySet<string>): string[] {
  const ids = Array.from(keys, selectionNodeId);
  return ids.length > 1 ? Array.from(new Set(ids)) : ids;
}

/** Resolve the rendered owner, including a branch step with a mainline twin. */
export function findNodeHitBox(boxes: readonly WorldNodeHitBox[], nodeId: string, branchId: string) {
  return boxes.find(b => b.node_id === nodeId && b.branch_id === branchId);
}

/** A branch edge may be anchored at a mainline node. Resolve each endpoint independently. */
export function resolveEdgeEndpointIndex(
  indexByKey: ReadonlyMap<string, number>,
  cleanId: string,
  branchId: string,
  branchKey = `${cleanId}::${branchId}`,
): number {
  return indexByKey.get(branchKey) ?? indexByKey.get(cleanId) ?? -1;
}
