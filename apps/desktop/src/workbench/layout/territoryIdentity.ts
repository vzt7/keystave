// Layout keys stay local to the canvas. The host identifies a document by
// tier + ID and publishes its actual path (which need not match that ID).
import type { NodeSpatialLayout, VaultFileEntry } from "../core/types.ts";

// Colons are not legal in structured document IDs. Keep existing layout and
// custom-position keys for every document except a colliding principle.
const PRINCIPLE_SUFFIX = "::principle";

export function territoryDocumentId(key: string): string {
  return key.endsWith(PRINCIPLE_SUFFIX) ? key.slice(0, -PRINCIPLE_SUFFIX.length) : key;
}

export function indexTerritoryFiles(files: readonly VaultFileEntry[]) {
  const byKey = new Map<string, VaultFileEntry>();
  const cases = new Set<string>();
  for (const file of files) {
    if (file.kind === "case") cases.add(file.id);
  }
  for (const file of files) {
    if (file.kind === "source") continue;
    const collides = file.kind === "principle" && cases.has(file.id);
    byKey.set(collides ? file.id + PRINCIPLE_SUFFIX : file.id, file);
  }
  return byKey;
}

/** Shared by the canonical solve, Worker, screen geometry, selection and drag. */
export function nodeTerritoryKey(
  node: Pick<NodeSpatialLayout, "case_id" | "tier">,
  territories: ReadonlyMap<string, { kind: string }>,
): string {
  const id = node.case_id;
  if (node.tier !== "principle") return id;
  if (territories.get(id)?.kind === "principle") return id;
  const scoped = id + PRINCIPLE_SUFFIX;
  if (territories.has(scoped)) return scoped;
  // Older snapshots used a principles_set value unrelated to the file stem.
  for (const [key, file] of territories) {
    if (file.kind === "principle") return key;
  }
  return scoped;
}
