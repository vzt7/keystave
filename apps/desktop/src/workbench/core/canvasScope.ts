// Single-source-of-truth helpers for `wb.canvasScope` ("project" vs "file") and anchored active canvas docs.
// Strictly leaf-layer (imports only `hudModels`, `state`, `types`) so every canvas, dock, sidebar, and toolbar module can share it without cycles.
import {
  evaluateCanvasDocScopeItem,
  isCanvasDocVaultFile,
  listCanvasDocVaultFiles,
  resolveActiveCanvasDocEntry,
} from "./hudModels.ts";
import { wb } from "./state.ts";
import type { CanvasDocScopeMode, NodeSpatialLayout, RuntimeSnapshot, VaultFileEntry } from "./types.ts";

// Navigation must not use the scope filter's substring fallback. A note, a
// case and a principle can share an ID. Use the project's actual file name.
export function findNodeDocument(id: string, tier?: string) {
  if (!id) return;
  const principle = tier === "principle";
  return wb.SNAP?.vault_files?.find((entry) =>
    (entry.id === id || entry.rel_path === id) && isCanvasDocVaultFile(entry) &&
    (!tier || (entry.kind === "principle" || entry.rel_path.startsWith("principles/")) === principle));
}

export function nodeDocumentPath({ case_id: id, tier }: Pick<NodeSpatialLayout, "case_id" | "tier">): string {
  return findNodeDocument(id, tier)?.rel_path ?? `${tier === "principle" ? "principles" : "cases"}/${id}.md`;
}

/** Resolves the vault file entry for a `case_id` across both `cases/` and `principles/` (never hardcoding `cases/`). */
export function resolveCanvasDocVaultFile(
  caseId: string,
  snap: RuntimeSnapshot | null | undefined = wb.SNAP,
  preferredTier?: string | null,
): VaultFileEntry | undefined {
  const files = snap?.vault_files;
  if (!files || !caseId) return undefined;
  const canvasDocs = listCanvasDocVaultFiles(files);
  if (preferredTier === "principle") {
    const principleMatch = canvasDocs.find(
      (f) =>
        (f.kind === "principle" || f.rel_path.startsWith("principles/")) &&
        (f.id === caseId || f.rel_path === caseId),
    );
    if (principleMatch) return principleMatch;
  }
  return (
    canvasDocs.find((f) => f.id === caseId || f.rel_path === caseId) ??
    canvasDocs.find((f) => caseId.includes(f.id) || f.id.includes(caseId))
  );
}

/** Resolves the active non-source canvas document (`cases/` or `principles/`) respecting breadcrumb & last active anchor. */
export function resolveCurrentActiveCanvasDoc(
  snap: RuntimeSnapshot | null | undefined = wb.SNAP,
): {
  canvasDocs: VaultFileEntry[];
  activeRelPath: string;
  activeCaseId: string;
  activeEntry: VaultFileEntry | null;
} {
  return resolveActiveCanvasDocEntry(
    snap?.active_file_path ?? "",
    snap?.vault_files ?? [],
    wb.sourceReturnBreadcrumb?.caseId,
    wb.lastActiveCanvasDocRelPath,
  );
}

/** Evaluates whether a given `case_id` / `rel_path` is active, dimmed, or selectable under the current canvas scope. */
export function evaluateCurrentCanvasDocScope(
  itemCaseId: string,
  itemRelPath?: string,
  snap: RuntimeSnapshot | null | undefined = wb.SNAP,
  scopeOverride: CanvasDocScopeMode = wb.canvasScope,
): {
  isActiveDoc: boolean;
  isDimmedOtherDoc: boolean;
  isSelectable: boolean;
} {
  const resolvedRelPath =
    itemRelPath ?? resolveCanvasDocVaultFile(itemCaseId, snap)?.rel_path;
  return evaluateCanvasDocScopeItem(
    scopeOverride,
    itemCaseId,
    resolvedRelPath,
    snap?.active_file_path ?? "",
    snap?.vault_files ?? [],
    wb.sourceReturnBreadcrumb?.caseId,
    wb.lastActiveCanvasDocRelPath,
  );
}

/**
 * Keeps `wb.lastActiveCanvasDocRelPath` synced to the most recent active non-source canvas document,
 * while preserving it across `sources/` visits and clearing it if the file no longer exists in the vault.
 */
export function rememberActiveCanvasDocIfApplicable(
  snap: RuntimeSnapshot | null | undefined = wb.SNAP,
): void {
  if (!snap || snap.has_active_project === false) {
    wb.lastActiveCanvasDocRelPath = null;
    return;
  }
  const files = snap.vault_files ?? [];
  if (
    wb.lastActiveCanvasDocRelPath &&
    !files.some(
      (f) => f.rel_path === wb.lastActiveCanvasDocRelPath && isCanvasDocVaultFile(f),
    )
  ) {
    wb.lastActiveCanvasDocRelPath = null;
  }
  const activePath = (snap.active_file_path ?? "").trim();
  if (!activePath) return;
  const activeEntry = files.find((f) => f.rel_path === activePath);
  if (activeEntry && isCanvasDocVaultFile(activeEntry)) {
    wb.lastActiveCanvasDocRelPath = activeEntry.rel_path;
  } else if (activePath.startsWith("cases/") || activePath.startsWith("principles/")) {
    wb.lastActiveCanvasDocRelPath = activePath;
  }
}
