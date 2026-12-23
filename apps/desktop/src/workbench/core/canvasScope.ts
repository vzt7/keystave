// Single-source-of-truth helpers for `wb.canvasScope` ("project" vs "file") and anchored active canvas docs.
import { territoryDocumentId } from "../layout/territoryIdentity.ts";
import {
  evaluateCanvasDocScopeItem,
  isCanvasDocVaultFile,
  resolveActiveCanvasDocEntry,
} from "./hudModels.ts";
import { wb } from "./state.ts";
import type { CanvasDocScopeMode, NodeSpatialLayout, RuntimeSnapshot, VaultFileEntry } from "./types.ts";

// A sandbox step's line is relative to its private delta file. Its parent
// case determines canvas scope, but does not contain that line.
type DocumentNode = Pick<NodeSpatialLayout, "case_id" | "tier"> &
  Partial<Pick<NodeSpatialLayout, "branch_id" | "is_branch_step">>;

export function isLocalBranchStep(node: Pick<DocumentNode, "branch_id" | "is_branch_step">): boolean {
  return !!node.branch_id && node.branch_id !== "main" && node.is_branch_step !== false;
}

export function resolveCanvasDocVaultFile(
  caseId: string,
  snap: RuntimeSnapshot | null | undefined = wb.SNAP,
  preferredTier?: string | null,
): VaultFileEntry | undefined {
  const files = snap?.vault_files;
  if (!files || !caseId) return;
  const id = territoryDocumentId(caseId);
  const tier = id !== caseId ? "principle" : preferredTier;
  let match: VaultFileEntry | undefined;
  for (const file of files) {
    if (file.id !== id && file.rel_path !== id) continue;
    if (!isCanvasDocVaultFile(file)) continue;
    const principle = file.kind === "principle" || file.rel_path.startsWith("principles/");
    if (tier && principle !== (tier === "principle")) continue;
    if (file.rel_path === id || tier || !principle) return file;
    match = file;
  }
  return match;
}

export function findNodeDocument(id: string, tier?: string) {
  return resolveCanvasDocVaultFile(id, wb.SNAP, tier);
}

export function nodeDocumentPath(node: DocumentNode): string {
  if (!node.case_id || isLocalBranchStep(node)) return "";
  const file = findNodeDocument(node.case_id, node.tier);
  if (file) return file.rel_path;
  // Legacy plugin snapshots can omit a file. Never infer a path already
  // claimed by a different principle set or pass a private path to the host.
  const fallback = `${node.tier === "principle" ? "principles" : "cases"}/${node.case_id}.md`;
  return wb.SNAP?.vault_files?.some((f) => f.rel_path === fallback) ? "" : fallback;
}

export function sourceReturnAnchor() {
  const crumb = wb.sourceReturnBreadcrumb;
  return crumb?.caseRelPath || crumb?.caseId;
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
    sourceReturnAnchor(),
    wb.lastActiveCanvasDocRelPath,
  );
}

/** Evaluates whether a given `case_id` / `rel_path` is active, dimmed, or selectable under the current canvas scope. */
export function evaluateCurrentCanvasDocScope(
  itemCaseId: string,
  itemRelPath?: string,
  snap: RuntimeSnapshot | null | undefined = wb.SNAP,
  scopeOverride: CanvasDocScopeMode = wb.canvasScope,
  tier?: string,
): {
  isActiveDoc: boolean;
  isDimmedOtherDoc: boolean;
  isSelectable: boolean;
} {
  const resolvedRelPath =
    itemRelPath ?? resolveCanvasDocVaultFile(itemCaseId, snap, tier)?.rel_path;
  return evaluateCanvasDocScopeItem(
    scopeOverride,
    itemCaseId,
    resolvedRelPath,
    snap?.active_file_path ?? "",
    snap?.vault_files ?? [],
    sourceReturnAnchor(),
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
