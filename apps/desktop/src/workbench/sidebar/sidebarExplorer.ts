// Nested `sources/` Explorer view model, context menu actions, inline creation/rename, OS Trash, and 3-way DnD.
import { Icons } from "../../icons.ts";
import { pushJumpReturnPoint, selectNodeOnCanvas } from "../canvas/canvasNavigation.ts";
import { pruneOutOfScopeCanvasSelection } from "../canvas/selection.ts";
import { saveCanvasViewportStateToStorage } from "../canvas/viewport.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import {
  escapeHtml,
  fileBaseName,
  getAgentComposerInput,
  hideSidebarHoverTooltip,
  resolveFileManagerIconName,
  showToast,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { buildCanvasDocCounts } from "../core/hudModels.ts";
import { t, tf } from "../core/i18n.ts";
import {
  callIpc,
  callIpcResult,
  listenExternalFileDrop,
  revealInFileManager,
} from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { matchesScope, projectScope, type ProjectScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import type { LangCode, RuntimeSnapshot, VaultFileEntry } from "../core/types.ts";
import { closeMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import { openCreateDocumentDialog } from "../editor/createDocModal.ts";
import { toggleSourceExtractConfirmPopover } from "../editor/sourceCitations.ts";
import {
  buildMoveSourceEntryPayload,
  buildNestedSourceTree,
  buildTierFolderContextMenuItems,
  canMoveSourceEntryToDir,
  collectAncestorSourceDirs,
  computeExplorerRowIndentPx,
  evaluateSourceExtractionStatus,
  extractVaultFileBasename,
  isSidebarFolderFilter,
  normalizeSourceSubdir,
  parentSourceSubdir,
  remapExpandedSourceSubdirsOnMove,
  type SidebarFolderTier,
  type SourceExtractionState,
  type SourceTreeNode,
  stepSidebarFolderFilter,
  toggleSidebarChronicleViewMode,
  toggleSidebarFolderCollapsed,
  validateInlineTreeEntryName,
} from "./fileTreeModel.ts";
import { saveSidebarStateToStorage, setActiveSidebarTab, setSidebarPinnedState } from "./leftSidebar.ts";
import {
  bumpSidebarDocsRev,
  closeTreeContextMenuState,
  openTreeContextMenuState,
  setOptimisticActiveFilePath,
  type SidebarIconName,
  sidebarStore,
  type TreeContextMenuEntry,
  type TreeContextMenuTarget,
} from "./sidebarStore.ts";

export type SidebarExplorerRow =
  | {
      kind: "empty-hint";
      key: string;
      text: string;
    }
  | {
      kind: "tier-header";
      key: string;
      tier: SidebarFolderTier;
      dirLabel: string;
      tierClass: string;
      count: number;
      collapsed: boolean;
      withSourceQuickActions: boolean;
      pendingExtractPaths: string[];
    }
  | {
      kind: "subfolder";
      key: string;
      subDir: string;
      relDir: string;
      name: string;
      fileCount: number;
      expanded: boolean;
      depth: number;
      indentPx: number;
    }
  | {
      kind: "file";
      key: string;
      entry: VaultFileEntry;
      depth: number;
      indentPx: number | null;
      isActive: boolean;
      isSource: boolean;
      scopedPath: string;
      basename: string;
      fileNameLabel: string;
      docTitle: string;
      iconName: SidebarIconName;
      countBadge: string;
      countTierClass: string;
      tipChips: string[];
      tipSubMeta: string;
      statsText: string;
      extractionState: SourceExtractionState | null;
    }
  | {
      kind: "inline-edit";
      key: string;
      mode: "new_note" | "new_folder" | "rename";
      depth: number;
      indentPx: number;
      initialValue: string;
    };

let explorerInteractionsBound = false;

export function isTreeContextMenuOpen(): boolean {
  return sidebarStore.getState().contextMenu.open;
}

export function treeContextMenuContains(target: Node | null): boolean {
  if (!target) return false;
  const menuEl = document.getElementById("ks-tree-context-menu");
  return Boolean(menuEl && menuEl.contains(target));
}

export function closeTreeContextMenu(): void {
  closeTreeContextMenuState();
}

function openTreeContextMenuAt(
  clientX: number,
  clientY: number,
  entries: TreeContextMenuEntry[],
  target: TreeContextMenuTarget | null = null,
): void {
  if (entries.length === 0) return;
  hideSidebarHoverTooltip();
  const scope = projectScope(wb.SNAP);
  const actions = entries.map((entry) => {
    if (entry.kind === "divider" || !entry.onSelect) return entry;
    const select = entry.onSelect;
    return {
      ...entry,
      onSelect: () => {
        if (matchesScope(scope, wb.SNAP)) return select();
      },
    };
  });
  openTreeContextMenuState(clientX, clientY, actions, target);
}

export function pinDocToAgentContext(relPath: string): void {
  const cleanRel = relPath.trim();
  if (!cleanRel) return;
  const key = `doc:${cleanRel}`;
  wb.agentDismissedContext.delete(key);
  if (!wb.agentPinnedContext.some((item) => item.key === key)) {
    wb.agentPinnedContext.push({
      key,
      kind: "doc",
      value: cleanRel,
      label: fileBaseName(cleanRel),
      removable: true,
      pinned: true,
    });
  }
  wb.agentContextSignature = "";
  expandRightDrawer({ view: "agent" });
  hooks.renderAgentPanel();
  requestAnimationFrame(() => {
    getAgentComposerInput()?.focus();
  });
  showToast(fileBaseName(cleanRel), "AI CONTEXT");
}

export function startInlineTreeCreate(
  mode: "new_note" | "new_folder",
  parentSubDir: string,
): void {
  if (wb.SNAP?.has_active_project === false) return;
  closeTreeContextMenu();
  const normParent = normalizeSourceSubdir(parentSubDir);
  wb.collapsedSidebarFolders.delete("sources");
  if (normParent) {
    const parts = normParent.split("/");
    for (let i = 0; i < parts.length; i++) {
      wb.expandedSourceSubdirs.add(parts.slice(0, i + 1).join("/"));
    }
  }
  if (
    wb.activeSidebarFolderFilter !== "all" &&
    wb.activeSidebarFolderFilter !== "sources"
  ) {
    wb.activeSidebarFolderFilter = "all";
  }
  wb.activeSidebarDocsViewMode = "files";
  wb.treeInlineEdit = {
    scope: projectScope(wb.SNAP),
    mode,
    parentDir: normParent,
    initialValue: "",
  };
  saveSidebarStateToStorage();
  bumpSidebarDocsRev();
}

export function startInlineTreeRename(targetRelPath: string, isFolder: boolean): void {
  if (wb.SNAP?.has_active_project === false) return;
  closeTreeContextMenu();
  const cleanRel = targetRelPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const baseName = extractVaultFileBasename(cleanRel);
  const parentSub = parentSourceSubdir(cleanRel);
  wb.treeInlineEdit = {
    scope: projectScope(wb.SNAP),
    mode: "rename",
    parentDir: parentSub,
    targetRelPath: cleanRel,
    isFolder,
    initialValue: baseName,
  };
  bumpSidebarDocsRev();
}

export function cancelInlineTreeEdit(): void {
  if (!wb.treeInlineEdit) return;
  wb.treeInlineEdit = null;
  bumpSidebarDocsRev();
}

/** Keep a rejected rename mounted so the editor can show the error beside the attempted name. */
export async function commitInlineTreeEdit(
  rawValue: string,
): Promise<{ error: string } | { focusPath: string } | undefined> {
  const edit = wb.treeInlineEdit;
  if (!edit || !matchesScope(edit.scope, wb.SNAP)) return;
  const isFolder = edit.mode === "new_folder" || edit.isFolder === true;
  const currentFileName = edit.targetRelPath
    ? extractVaultFileBasename(edit.targetRelPath)
    : undefined;
  const validated = validateInlineTreeEntryName(rawValue, edit.mode, {
    isFolder,
    currentFileName,
  });
  if (!validated.ok) {
    if (validated.reason === "empty") {
      cancelInlineTreeEdit();
      return edit.targetRelPath ? { focusPath: edit.targetRelPath } : undefined;
    }
    return { error: t("tree.invalidNameToast") };
  }

  if (edit.mode !== "rename") cancelInlineTreeEdit();
  const normalizedName = validated.normalizedName;

  if (edit.mode === "new_note") {
    const stem = normalizedName.replace(/\.(?:md|markdown|txt)$/i, "") || normalizedName;
    const { error } = await callIpcResult("create_source_file", {
      ...edit.scope,
      source_id: normalizedName,
      title: stem,
      ...(edit.parentDir ? { parent_dir: edit.parentDir } : {}),
    }, edit.scope);
    if (error) {
      showToast(error, "ERROR");
      bumpSidebarDocsRev();
      return;
    }
    expandRightDrawer({ view: "doc" });
    const relOut = edit.parentDir
      ? `sources/${edit.parentDir}/${normalizedName}`
      : `sources/${normalizedName}`;
    showToast(relOut, "SOURCE");
    return;
  }

  if (edit.mode === "new_folder") {
    const relDir = edit.parentDir
      ? `${edit.parentDir}/${normalizedName}`
      : normalizedName;
    const { error } = await callIpcResult("create_source_directory", { rel_dir: relDir }, edit.scope);
    if (error) {
      showToast(error, "ERROR");
      bumpSidebarDocsRev();
      return;
    }
    wb.expandedSourceSubdirs.add(normalizeSourceSubdir(relDir));
    saveSidebarStateToStorage();
    bumpSidebarDocsRev();
    showToast(`sources/${relDir}/`, "FOLDER");
    return;
  }

  if (edit.mode === "rename" && edit.targetRelPath) {
    if (normalizedName === currentFileName) {
      cancelInlineTreeEdit();
      return { focusPath: edit.targetRelPath };
    }
    const move = buildMoveSourceEntryPayload(edit.targetRelPath, edit.parentDir, normalizedName);
    const { error, result } = await callIpcResult("move_source_entry", move, edit.scope).catch((cause: unknown) => ({
      error: (cause instanceof Error ? cause.message : typeof cause === "string" && cause) || t("tree.renameFailed"),
      result: null,
    }));
    if (wb.treeInlineEdit !== edit || !matchesScope(edit.scope, wb.SNAP)) return;
    if (error) {
      return { error: /already exists/i.test(error) ? t("tree.nameConflict") : error };
    }
    cancelInlineTreeEdit();
    if (isFolder) {
      const nextSubDir = edit.parentDir
        ? `${edit.parentDir}/${normalizedName}`
        : normalizedName;
      wb.expandedSourceSubdirs = remapExpandedSourceSubdirsOnMove(
        wb.expandedSourceSubdirs,
        normalizeSourceSubdir(edit.targetRelPath),
        nextSubDir,
      );
      saveSidebarStateToStorage();
      bumpSidebarDocsRev();
    }
    const updatedCitations = result?.updated_citations ?? 0;
    const msg =
      updatedCitations > 0
        ? tf("tree.movedWithCitationsToast", { name: normalizedName, n: updatedCitations })
        : normalizedName;
    showToast(msg, "RENAME");
    return { focusPath: move.to_rel };
  }
}

function confirmTrashVaultEntry(scope: ProjectScope, relPath: string, isFolder: boolean, childCount: number): void {
  const displayName = extractVaultFileBasename(relPath) || relPath;
  const description = isFolder
    ? tf("tree.trashFolderDesc", { path: relPath, n: childCount })
    : tf("tree.trashFileDesc", { path: relPath });
  openActionConfirmModal({
    scope,
    actionKey: `trash-vault-entry::${relPath}`,
    tone: "danger",
    title: tf("tree.trashTitle", { name: displayName }),
    description,
    targetBadge: t("tree.trashBadge"),
    targetDetail: relPath,
    confirmLabel: t("tree.trashConfirmBtn"),
    onConfirm: async () => {
      const { error } = await callIpcResult("trash_vault_entry", { ...scope, rel_path: relPath }, scope);
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      showToast(displayName, "TRASH");
    },
  });
}

export function autoExpandActiveSourceAncestors(activeFilePath: string): boolean {
  const ancestors = collectAncestorSourceDirs(activeFilePath);
  let changed = false;
  for (const dir of ancestors) {
    if (!wb.expandedSourceSubdirs.has(dir)) {
      wb.expandedSourceSubdirs.add(dir);
      changed = true;
    }
  }
  return changed;
}

export function collapseAllExplorerFolders(): void {
  wb.expandedSourceSubdirs.clear();
  wb.collapsedSidebarFolders = new Set<SidebarFolderTier>([
    "cases",
    "principles",
    "sources",
  ]);
  saveSidebarStateToStorage();
  if (typeof document !== "undefined") {
    hideSidebarHoverTooltip();
  }
  bumpSidebarDocsRev();
}

export function toggleDocsChronicleViewMode(): void {
  hideSidebarHoverTooltip();
  closeTreeContextMenu();
  wb.activeSidebarDocsViewMode = toggleSidebarChronicleViewMode(wb.activeSidebarDocsViewMode);
  bumpSidebarDocsRev();
}

export function selectDocsFolderFilter(rawFilter: string | undefined): void {
  if (!isSidebarFolderFilter(rawFilter)) return;
  hideSidebarHoverTooltip();
  closeTreeContextMenu();
  wb.activeSidebarFolderFilter = stepSidebarFolderFilter(wb.activeSidebarFolderFilter, rawFilter);
  saveSidebarStateToStorage();
  bumpSidebarDocsRev();
}

export function toggleExplorerTierFolder(tier: SidebarFolderTier): void {
  hideSidebarHoverTooltip();
  wb.collapsedSidebarFolders = toggleSidebarFolderCollapsed(wb.collapsedSidebarFolders, tier);
  saveSidebarStateToStorage();
  bumpSidebarDocsRev();
}

export function collectPendingExtractSourcePaths(snap: RuntimeSnapshot | null | undefined): string[] {
  if (!snap) return [];
  const pending: string[] = [];
  for (const f of snap.vault_files ?? []) {
    if (f.kind !== "source" && !f.rel_path.startsWith("sources/")) continue;
    const status = evaluateSourceExtractionStatus(
      f.rel_path,
      f.id,
      snap.scene.nodes,
      snap.overview.recent_mutations,
    );
    if (status.state !== "extracted") {
      pending.push(f.rel_path);
    }
  }
  return pending;
}

export function openExplorerTierContextMenu(
  tier: SidebarFolderTier,
  clientX: number,
  clientY: number,
): void {
  const specs = buildTierFolderContextMenuItems(tier);
  const entries: TreeContextMenuEntry[] = [];
  if (tier === "sources") {
    const pendingPaths = collectPendingExtractSourcePaths(wb.SNAP);
    if (pendingPaths.length > 0) {
      entries.push({
        iconName: "extractNodes",
        label: tf("tree.ctxBatchExtract", { n: pendingPaths.length }),
        onSelect: () => {
          toggleSourceExtractConfirmPopover({
            mode: "batch",
            batchPaths: pendingPaths,
            clientX,
            clientY,
            forceOpen: true,
          });
        },
      });
      entries.push({ kind: "divider" });
    }
  }
  for (const spec of specs) {
    if (spec.id === "reveal_in_finder") {
      if (entries.length > 0) {
        entries.push({ kind: "divider" });
      }
      entries.push({
        iconName: resolveFileManagerIconName(),
        label: t(spec.i18nKey),
        disabled: spec.disabled,
        onSelect: spec.disabled ? undefined : () => revealInFileManager(tier),
      });
    } else if (spec.id === "new_note") {
      entries.push({
        iconName: "plus",
        label: t(spec.i18nKey),
        disabled: spec.disabled,
        onSelect: spec.disabled ? undefined : () => openCreateDocumentDialog(""),
      });
    } else if (spec.id === "new_folder") {
      entries.push({
        iconName: "folderPlus",
        label: t(spec.i18nKey),
        disabled: spec.disabled,
        onSelect: spec.disabled ? undefined : () => startInlineTreeCreate("new_folder", ""),
      });
    }
  }
  openTreeContextMenuAt(clientX, clientY, entries, { kind: "tier", tier });
}

export function toggleExplorerSourceSubdir(subDir: string): void {
  if (!subDir) return;
  hideSidebarHoverTooltip();
  if (wb.expandedSourceSubdirs.has(subDir)) {
    wb.expandedSourceSubdirs.delete(subDir);
  } else {
    wb.expandedSourceSubdirs.add(subDir);
  }
  saveSidebarStateToStorage();
  bumpSidebarDocsRev();
}

export function openExplorerSubdirContextMenu(
  subDir: string,
  relDir: string,
  fileCount: number,
  clientX: number,
  clientY: number,
): void {
  const scope = projectScope(wb.SNAP);
  openTreeContextMenuAt(clientX, clientY, [
    {
      iconName: "plus",
      label: t("tree.ctxNewNote"),
      onSelect: () => openCreateDocumentDialog(subDir),
    },
    {
      iconName: "folderPlus",
      label: t("tree.ctxNewSubfolder"),
      onSelect: () => startInlineTreeCreate("new_folder", subDir),
    },
    { kind: "divider" },
    {
      iconName: "edit",
      label: t("tree.ctxRename"),
      onSelect: () => startInlineTreeRename(relDir, true),
    },
    {
      iconName: resolveFileManagerIconName(),
      label: t("tree.ctxRevealInFinder"),
      onSelect: () => revealInFileManager(relDir),
    },
    { kind: "divider" },
    {
      iconName: "trash",
      label: t("tree.ctxMoveToTrash"),
      danger: true,
      onSelect: () => confirmTrashVaultEntry(scope, relDir, true, fileCount),
    },
  ], { kind: "subdir", subDir });
}

export function openExplorerDocument(relPath: string, caseId: string, kind: string): void {
  hideSidebarHoverTooltip();
  closeMutationDiffInDrawer();
  if (relPath) {
    setOptimisticActiveFilePath(relPath);
    wb.sourceReturnBreadcrumb = null;
    if (kind !== "source" && !relPath.startsWith("sources/")) {
      wb.lastActiveCanvasDocRelPath = relPath;
    }
    void callIpc("open_markdown_file", { rel_path: relPath });
    expandRightDrawer(kind === "source" || wb.activeStageMode === "preview" ? { view: "doc" } : {});
  }
  if (caseId && kind !== "source") {
    revealOnCanvas({ kind: "territory", caseId, widenScope: false });
  }
}

export function openExplorerDocumentContextMenu(
  relPath: string,
  kind: string,
  clientX: number,
  clientY: number,
): void {
  if (!relPath) return;
  const entries: TreeContextMenuEntry[] = [];

  if (kind === "source") {
    const scope = projectScope(wb.SNAP);
    const matchedEntry = wb.SNAP?.vault_files.find((f) => f.rel_path === relPath);
    const extractionState = wb.SNAP
      ? evaluateSourceExtractionStatus(
          relPath,
          matchedEntry?.id ?? relPath.replace(/^sources\//, "").replace(/\.md$/, ""),
          wb.SNAP.scene.nodes,
          wb.SNAP.overview.recent_mutations,
        ).state
      : null;
    entries.push(
      {
        iconName: "extractNodes",
        label: t("tree.ctxExtractToCase"),
        onSelect: () => {
          toggleSourceExtractConfirmPopover({
            mode: "single",
            sourcePath: relPath,
            extractionState,
            clientX,
            clientY,
            forceOpen: true,
          });
        },
      },
      {
        iconName: "chat",
        label: t("tree.ctxPinToAgent"),
        onSelect: () => pinDocToAgentContext(relPath),
      },
      { kind: "divider" },
      {
        iconName: "edit",
        label: t("tree.ctxRename"),
        onSelect: () => startInlineTreeRename(relPath, false),
      },
      {
        iconName: resolveFileManagerIconName(),
        label: t("tree.ctxRevealInFinder"),
        onSelect: () => revealInFileManager(relPath),
      },
      { kind: "divider" },
      {
        iconName: "trash",
        label: t("tree.ctxMoveToTrash"),
        danger: true,
        onSelect: () => confirmTrashVaultEntry(scope, relPath, false, 0),
      },
    );
  } else {
    entries.push(
      {
        iconName: "locate",
        label: t("tree.ctxFocusOnlyDoc"),
        onSelect: async () => {
          wb.canvasScope = "file";
          wb.lastActiveCanvasDocRelPath = relPath;
          wb.hoveredNodeId = null;
          wb.hoveredTerritoryId = null;
          wb.hoveredTerritoryHeaderId = null;
          wb.hoveredEdgeBundleKey = null;
          wb.sourceReturnBreadcrumb = null;
          if (wb.SNAP?.active_file_path !== relPath) {
            setOptimisticActiveFilePath(relPath);
            await callIpc("open_markdown_file", { rel_path: relPath });
          }
          pruneOutOfScopeCanvasSelection();
          saveCanvasViewportStateToStorage();
          hooks.syncWorkspaceUi();
          const caseId = wb.SNAP?.vault_files.find((f) => f.rel_path === relPath)?.id;
          revealOnCanvas(
            caseId
              ? { kind: "territory", caseId, widenScope: false }
              : { kind: "fit", resetOrbit: false },
          );
          showToast(t("canvas.currentDoc"), "SCOPE");
        },
      },
      {
        iconName: "chat",
        label: t("tree.ctxPinToAgent"),
        onSelect: () => pinDocToAgentContext(relPath),
      },
      {
        iconName: resolveFileManagerIconName(),
        label: t("tree.ctxRevealInFinder"),
        onSelect: () => revealInFileManager(relPath),
      },
    );
  }

  openTreeContextMenuAt(clientX, clientY, entries, { kind: "doc", relPath });
}

export function openExplorerBlankContextMenu(clientX: number, clientY: number): void {
  if (wb.SNAP?.has_active_project === false) return;
  if (wb.activeSidebarDocsViewMode !== "files") return;
  openTreeContextMenuAt(clientX, clientY, [
    {
      iconName: "plus",
      label: t("tree.ctxNewNote"),
      onSelect: () => openCreateDocumentDialog(""),
    },
    {
      iconName: "folderPlus",
      label: t("tree.ctxNewFolder"),
      onSelect: () => startInlineTreeCreate("new_folder", ""),
    },
    { kind: "divider" },
    {
      iconName: resolveFileManagerIconName(),
      label: t("tree.ctxRevealInFinder"),
      onSelect: () => revealInFileManager(),
    },
  ], { kind: "blank" });
}

export function openExplorerChronicleNode(
  caseId: string,
  lineNumber: number,
  nodeId: string,
  cleanId: string,
): void {
  hideSidebarHoverTooltip();
  pushJumpReturnPoint();
  if (caseId && nodeId) {
    void selectNodeOnCanvas(caseId, lineNumber, nodeId, false);
  }
  if (cleanId) {
    revealOnCanvas({ kind: "node", nodeId: cleanId });
  }
  bumpSidebarDocsRev();
}

/**
 * Pure view-model builder for `#vault-file-list` in files mode. Shared by `<SidebarDocsIsland />`
 * and pure `node --test` assertions in `workbench.test.ts`.
 */
export function buildSidebarExplorerRows(
  snapOverride?: RuntimeSnapshot | null,
  langOverride?: LangCode,
  activeFilePathOverride?: string | null,
): SidebarExplorerRow[] {
  const snap = snapOverride !== undefined ? snapOverride : wb.SNAP;
  if (!snap) return [];
  if (snap.has_active_project === false) {
    return [{ kind: "empty-hint", key: "hint:no-project", text: t("sidebar.noActiveProjectHint") }];
  }

  const lang = langOverride ?? wb.currentLang;
  const activeFilePath =
    activeFilePathOverride !== undefined ? activeFilePathOverride : snap.active_file_path;
  const activeProjLabel = activeProjectDisplayLabel(snap);
  const activeFilter = wb.activeSidebarFolderFilter;
  const inlineEdit = wb.treeInlineEdit;
  const docCounts = buildCanvasDocCounts(snap.scene.nodes);

  const buildFlatEntryRow = (f: VaultFileEntry, depth = 1): SidebarExplorerRow => {
    if (inlineEdit?.mode === "rename" && inlineEdit.targetRelPath === f.rel_path) {
      return {
        kind: "inline-edit",
        key: `inline:rename:${f.rel_path}`,
        mode: "rename",
        depth: Math.max(1, depth),
        indentPx: computeExplorerRowIndentPx(Math.max(1, depth)),
        initialValue: inlineEdit.initialValue,
      };
    }
    const isActive = Boolean(activeFilePath) && f.rel_path === activeFilePath;
    const isSource = f.kind === "source" || f.rel_path.startsWith("sources/");
    const scopedPath = vaultPathLabel(activeProjLabel, f.rel_path);
    const basename = extractVaultFileBasename(f.rel_path);
    const fileNameLabel = basename || f.title || f.rel_path;
    const iconName: SidebarIconName = f.kind === "principle" ? "scale" : "fileText";
    const { total, active: activeCount, stale: staleCount, falsified: falsifiedCount } = docCounts(f);
    const sourceExtraction = isSource
      ? evaluateSourceExtractionStatus(
          f.rel_path,
          f.id,
          snap.scene.nodes,
          snap.overview.recent_mutations,
        )
      : null;
    const countBadge = sourceExtraction
      ? lang === "zh"
        ? sourceExtraction.badgeText.zh
        : sourceExtraction.badgeText.en
      : `${total}`;
    const tipChips = sourceExtraction
      ? [countBadge]
      : lang === "zh"
        ? [`${activeCount} 有效`, `${staleCount} 待复核`, `${falsifiedCount} 已失效`]
        : [`${activeCount} Active`, `${staleCount} Stale`, `${falsifiedCount} Falsified`];
    const tipSubMeta = sourceExtraction
      ? lang === "zh"
        ? sourceExtraction.tooltipText.zh
        : sourceExtraction.tooltipText.en
      : "";
    const statsText = sourceExtraction ? tipSubMeta : tipChips.join(lang === "zh" ? "，" : ", ");
    const countTierClass = sourceExtraction
      ? sourceExtraction.badgeClass
      : f.kind === "principle"
        ? "is-principle-count"
        : "is-case-count";

    return {
      kind: "file",
      key: `file:${f.rel_path}`,
      entry: f,
      depth,
      indentPx: depth > 0 ? computeExplorerRowIndentPx(depth) : null,
      isActive,
      isSource,
      scopedPath,
      basename,
      fileNameLabel,
      docTitle: f.title || fileNameLabel,
      iconName,
      countBadge,
      countTierClass,
      tipChips,
      tipSubMeta,
      statsText,
      extractionState: sourceExtraction ? sourceExtraction.state : null,
    };
  };

  const pushSourceTreeNodes = (nodes: readonly SourceTreeNode[], out: SidebarExplorerRow[]) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        if (inlineEdit?.mode === "rename" && inlineEdit.targetRelPath === node.relDir) {
          out.push({
            kind: "inline-edit",
            key: `inline:rename:${node.relDir}`,
            mode: "rename",
            depth: Math.max(1, node.depth),
            indentPx: computeExplorerRowIndentPx(Math.max(1, node.depth)),
            initialValue: inlineEdit.initialValue,
          });
          continue;
        }
        out.push({
          kind: "subfolder",
          key: `subdir:${node.subDir}`,
          subDir: node.subDir,
          relDir: node.relDir,
          name: node.name,
          fileCount: node.fileCount,
          expanded: node.expanded,
          depth: node.depth,
          indentPx: computeExplorerRowIndentPx(node.depth),
        });
        if (node.expanded) {
          if (
            inlineEdit &&
            (inlineEdit.mode === "new_note" || inlineEdit.mode === "new_folder") &&
            inlineEdit.parentDir === node.subDir
          ) {
            out.push({
              kind: "inline-edit",
              key: `inline:${inlineEdit.mode}:${node.subDir}`,
              mode: inlineEdit.mode,
              depth: Math.max(1, node.depth + 1),
              indentPx: computeExplorerRowIndentPx(Math.max(1, node.depth + 1)),
              initialValue: inlineEdit.initialValue,
            });
          }
          pushSourceTreeNodes(node.children, out);
        }
      } else {
        out.push(buildFlatEntryRow(node.entry, node.depth));
      }
    }
  };

  const caseFiles = snap.vault_files.filter((f) => f.kind === "case");
  const principleFiles = snap.vault_files.filter((f) => f.kind === "principle");
  const sourceFiles = snap.vault_files.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );
  const sourceDirs = snap.source_dirs ?? [];

  const pendingExtractPaths = collectPendingExtractSourcePaths(snap);

  const rows: SidebarExplorerRow[] = [];

  const pushTierHeader = (
    tier: SidebarFolderTier,
    dirLabel: string,
    tierClass: string,
    count: number,
    withSourceQuickActions = false,
    tierPendingPaths: string[] = [],
  ) => {
    rows.push({
      kind: "tier-header",
      key: `tier:${tier}`,
      tier,
      dirLabel,
      tierClass,
      count,
      collapsed: wb.collapsedSidebarFolders.has(tier),
      withSourceQuickActions,
      pendingExtractPaths: tierPendingPaths,
    });
  };

  if ((activeFilter === "all" || activeFilter === "cases") && caseFiles.length > 0) {
    pushTierHeader("cases", "cases/", "case-tier", caseFiles.length);
    if (!wb.collapsedSidebarFolders.has("cases")) {
      for (const cf of caseFiles) {
        rows.push(buildFlatEntryRow(cf, 1));
      }
    }
  }

  if ((activeFilter === "all" || activeFilter === "principles") && principleFiles.length > 0) {
    pushTierHeader("principles", "principles/", "principle-tier", principleFiles.length);
    if (!wb.collapsedSidebarFolders.has("principles")) {
      for (const pf of principleFiles) {
        rows.push(buildFlatEntryRow(pf, 1));
      }
    }
  }

  if (activeFilter === "all" || activeFilter === "sources") {
    pushTierHeader("sources", "sources/", "source-tier", sourceFiles.length, true, pendingExtractPaths);
    if (!wb.collapsedSidebarFolders.has("sources")) {
      if (
        inlineEdit &&
        (inlineEdit.mode === "new_note" || inlineEdit.mode === "new_folder") &&
        inlineEdit.parentDir === ""
      ) {
        rows.push({
          kind: "inline-edit",
          key: `inline:${inlineEdit.mode}:root`,
          mode: inlineEdit.mode,
          depth: 1,
          indentPx: computeExplorerRowIndentPx(1),
          initialValue: inlineEdit.initialValue,
        });
      }
      const nestedTree = buildNestedSourceTree(
        sourceFiles,
        sourceDirs,
        wb.expandedSourceSubdirs,
      );
      if (nestedTree.length === 0 && !inlineEdit) {
        rows.push({
          kind: "empty-hint",
          key: "hint:sources-empty",
          text: t("tree.sourcesEmptyHint"),
        });
      } else {
        pushSourceTreeNodes(nestedTree, rows);
      }
    }
  }

  if (rows.length === 0) {
    return [{ kind: "empty-hint", key: "hint:filter-empty", text: t("sidebar.filterEmpty") }];
  }
  return rows;
}

export function initSidebarExplorerInteractions(): void {
  if (explorerInteractionsBound) return;
  explorerInteractionsBound = true;

  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    // Pointer-based Drag-and-Drop (Tree-internal folder move + Cross-panel drag to AI Assistant)
    let dragCandidate: {
      scope: ProjectScope;
      pointerId: number;
      relPath: string;
      isFolder: boolean;
      docKind: string;
      label: string;
      startX: number;
      startY: number;
    } | null = null;
    let isDragging = false;
    let ghostEl: HTMLElement | null = null;
    let currentDropFolderEl: HTMLElement | null = null;
    let currentDropSubDir: string | null = null;
    let currentDropAgent = false;
    let hoverExpandTimer: ReturnType<typeof setTimeout> | null = null;
    let hoverExpandSubDir: string | null = null;

    const clearHoverExpand = () => {
      if (hoverExpandTimer) {
        clearTimeout(hoverExpandTimer);
        hoverExpandTimer = null;
      }
      hoverExpandSubDir = null;
    };

    const clearDropHighlights = () => {
      if (currentDropFolderEl) {
        currentDropFolderEl.classList.remove("is-drop-target");
        currentDropFolderEl = null;
      }
      currentDropSubDir = null;
      currentDropAgent = false;
      document.getElementById("agent-panel-view")?.removeAttribute("data-drop-target");
      document
        .querySelector('[data-right-view-btn="agent"]')
        ?.classList.remove("is-drop-target");
    };

    const cleanupPointerDrag = () => {
      clearHoverExpand();
      clearDropHighlights();
      if (ghostEl) {
        ghostEl.remove();
        ghostEl = null;
      }
      document.body.classList.remove("ks-tree-dragging");
      isDragging = false;
      dragCandidate = null;
    };

    fileListEl.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement | null;
      if (!target || target.closest("button, input, textarea")) return;

      const itemEl = target.closest<HTMLElement>(".tree-item[data-rel-path]");
      if (itemEl) {
        const relPath = itemEl.dataset.relPath ?? "";
        const docKind = itemEl.dataset.docKind ?? "case";
        const label = itemEl.dataset.fileName ?? extractVaultFileBasename(relPath);
        if (relPath) {
          dragCandidate = {
            scope: projectScope(wb.SNAP),
            pointerId: ev.pointerId,
            relPath,
            isFolder: false,
            docKind,
            label,
            startX: ev.clientX,
            startY: ev.clientY,
          };
        }
        return;
      }

      const subFolderEl = target.closest<HTMLElement>(".tree-subfolder-row[data-rel-dir]");
      if (subFolderEl) {
        const relDir = subFolderEl.dataset.relDir ?? "";
        const label = subFolderEl.dataset.folderName ?? extractVaultFileBasename(relDir);
        if (relDir) {
          dragCandidate = {
            scope: projectScope(wb.SNAP),
            pointerId: ev.pointerId,
            relPath: relDir,
            isFolder: true,
            docKind: "source",
            label: `${label}/`,
            startX: ev.clientX,
            startY: ev.clientY,
          };
        }
      }
    });

    window.addEventListener("pointermove", (ev: PointerEvent) => {
      if (!dragCandidate || ev.pointerId !== dragCandidate.pointerId) return;
      if (!matchesScope(dragCandidate.scope, wb.SNAP)) return cleanupPointerDrag();
      const dx = ev.clientX - dragCandidate.startX;
      const dy = ev.clientY - dragCandidate.startY;
      if (!isDragging) {
        if (dx * dx + dy * dy < 36) return;
        isDragging = true;
        hideSidebarHoverTooltip();
        closeTreeContextMenu();
        document.body.classList.add("ks-tree-dragging");
        ghostEl = document.createElement("div");
        ghostEl.className = "ks-tree-drag-ghost";
        ghostEl.innerHTML = `<span class="ks-tree-drag-ghost-icon">${dragCandidate.isFolder ? Icons.folder : Icons.sourceNote}</span><span class="ks-tree-drag-ghost-label">${escapeHtml(dragCandidate.label)}</span>`;
        document.body.appendChild(ghostEl);
      }

      if (ghostEl) {
        ghostEl.style.transform = `translate3d(${Math.round(ev.clientX + 12)}px, ${Math.round(ev.clientY + 12)}px, 0)`;
      }

      const hitEl = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      clearDropHighlights();

      // 1) Cross-panel drop onto AI Assistant (`#agent-panel-view` or `[data-right-view-btn="agent"]`)
      if (!dragCandidate.isFolder && hitEl) {
        const agentPanel = hitEl.closest("#agent-panel-view");
        const agentTabBtn = hitEl.closest<HTMLElement>('[data-right-view-btn="agent"]');
        if (agentPanel || agentTabBtn) {
          currentDropAgent = true;
          document.getElementById("agent-panel-view")?.setAttribute("data-drop-target", "true");
          agentTabBtn?.classList.add("is-drop-target");
          clearHoverExpand();
          return;
        }
      }

      // 2) Tree-internal move into a `sources/` subfolder or `sources/` root
      if (dragCandidate.docKind === "source" && hitEl) {
        const subFolderRow = hitEl.closest<HTMLElement>(".tree-subfolder-row[data-source-subdir]");
        const sourcesRootRow = hitEl.closest<HTMLElement>(
          '.tree-folder-row[data-folder-tier="sources"]',
        );
        const sourceItemRow = hitEl.closest<HTMLElement>('.tree-item[data-doc-kind="source"]');

        let targetSubDir: string | null = null;
        let highlightRow: HTMLElement | null = null;

        if (subFolderRow) {
          targetSubDir = subFolderRow.dataset.sourceSubdir ?? "";
          highlightRow = subFolderRow;
          if (
            subFolderRow.dataset.folderCollapsed === "true" &&
            hoverExpandSubDir !== targetSubDir
          ) {
            clearHoverExpand();
            hoverExpandSubDir = targetSubDir;
            const dirToExpand = targetSubDir;
            hoverExpandTimer = setTimeout(() => {
              hoverExpandTimer = null;
              if (dirToExpand && dragCandidate && matchesScope(dragCandidate.scope, wb.SNAP)) {
                wb.expandedSourceSubdirs.add(dirToExpand);
                saveSidebarStateToStorage();
                bumpSidebarDocsRev();
              }
            }, 450);
          }
        } else {
          clearHoverExpand();
          if (sourcesRootRow) {
            targetSubDir = "";
            highlightRow = sourcesRootRow;
          } else if (sourceItemRow) {
            const itemRel = sourceItemRow.dataset.relPath ?? "";
            targetSubDir = parentSourceSubdir(itemRel);
            highlightRow =
              targetSubDir === ""
                ? document.querySelector<HTMLElement>(
                    '.tree-folder-row[data-folder-tier="sources"]',
                  )
                : document.querySelector<HTMLElement>(
                    `.tree-subfolder-row[data-source-subdir="${CSS.escape(targetSubDir)}"]`,
                  );
          }
        }

        if (
          targetSubDir !== null &&
          canMoveSourceEntryToDir(dragCandidate.relPath, dragCandidate.isFolder, targetSubDir)
        ) {
          currentDropSubDir = targetSubDir;
          if (highlightRow) {
            currentDropFolderEl = highlightRow;
            currentDropFolderEl.classList.add("is-drop-target");
          }
        }
      } else {
        clearHoverExpand();
      }
    });

    window.addEventListener("pointerup", (ev: PointerEvent) => {
      if (!dragCandidate || ev.pointerId !== dragCandidate.pointerId) return;
      const cand = dragCandidate;
      const wasDragging = isDragging;
      const dropAgent = currentDropAgent;
      const dropSubDir = currentDropSubDir;
      cleanupPointerDrag();

      if (!wasDragging || !matchesScope(cand.scope, wb.SNAP)) return;
      if (dropAgent && !cand.isFolder) {
        pinDocToAgentContext(cand.relPath);
        return;
      }
      if (dropSubDir !== null) {
        void callIpcResult(
          "move_source_entry",
          buildMoveSourceEntryPayload(cand.relPath, dropSubDir),
          cand.scope,
        ).then(({ error, result }) => {
          if (error) {
            showToast(error, "ERROR");
            return;
          }
          wb.collapsedSidebarFolders.delete("sources");
          if (dropSubDir) {
            const parts = dropSubDir.split("/");
            for (let i = 0; i < parts.length; i++) {
              wb.expandedSourceSubdirs.add(parts.slice(0, i + 1).join("/"));
            }
          }
          if (cand.isFolder) {
            const oldSub = normalizeSourceSubdir(cand.relPath);
            const movedBase = extractVaultFileBasename(cand.relPath);
            const nextSub = dropSubDir ? `${dropSubDir}/${movedBase}` : movedBase;
            wb.expandedSourceSubdirs = remapExpandedSourceSubdirsOnMove(
              wb.expandedSourceSubdirs,
              oldSub,
              nextSub,
            );
          }
          saveSidebarStateToStorage();
          bumpSidebarDocsRev();
          const updatedCitations = result?.updated_citations ?? 0;
          const destLabel = dropSubDir ? `sources/${dropSubDir}/` : "sources/";
          const msg =
            updatedCitations > 0
              ? tf("tree.movedWithCitationsToast", { name: destLabel, n: updatedCitations })
              : `${cand.label} → ${destLabel}`;
          showToast(msg, "MOVE");
        });
      }
    });

    window.addEventListener("pointercancel", () => {
      cleanupPointerDrag();
    });
  }

  window.addEventListener("blur", () => {
    closeTreeContextMenu();
  });

  void bindSidebarExternalFileDrop();
}

// External Finder / OS File & Folder Drag-Drop (`ks://external-file-drop`)
export function bindSidebarExternalFileDrop(): Promise<(() => void) | null> {
  let extHighlightEl: HTMLElement | null = null;
  let dragScope: ProjectScope | null = null;
  const clearExternalDropUi = () => {
    if (extHighlightEl) {
      extHighlightEl.classList.remove("is-drop-target");
      extHighlightEl = null;
    }
    document.getElementById("ks-sidebar")?.removeAttribute("data-external-drop");
  };

  const resolveExternalDropSubDir = (x: number, y: number): {
    subDir: string;
    rowEl: HTMLElement | null;
  } => {
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!hit) return { subDir: "", rowEl: null };
    const subRow = hit.closest<HTMLElement>(".tree-subfolder-row[data-source-subdir]");
    if (subRow) {
      return { subDir: subRow.dataset.sourceSubdir ?? "", rowEl: subRow };
    }
    const srcItem = hit.closest<HTMLElement>('.tree-item[data-doc-kind="source"]');
    if (srcItem?.dataset.relPath) {
      const sub = parentSourceSubdir(srcItem.dataset.relPath);
      const folderRow = sub
        ? document.querySelector<HTMLElement>(
            `.tree-subfolder-row[data-source-subdir="${CSS.escape(sub)}"]`,
          )
        : document.querySelector<HTMLElement>('.tree-folder-row[data-folder-tier="sources"]');
      return { subDir: sub, rowEl: folderRow };
    }
    const rootRow = document.querySelector<HTMLElement>(
      '.tree-folder-row[data-folder-tier="sources"]',
    );
    return { subDir: "", rowEl: rootRow };
  };

  const applyExternalDropHighlight = (x: number, y: number) => {
    clearExternalDropUi();
    document.getElementById("ks-sidebar")?.setAttribute("data-external-drop", "true");
    const { rowEl } = resolveExternalDropSubDir(x, y);
    if (rowEl) {
      extHighlightEl = rowEl;
      extHighlightEl.classList.add("is-drop-target");
    }
  };

  return listenExternalFileDrop((payload) => {
    if (payload.phase === "leave" || wb.SNAP?.has_active_project === false) {
      dragScope = null;
      clearExternalDropUi();
      return;
    }
    if (payload.phase === "enter") {
      dragScope = Array.isArray(payload.paths) && payload.paths.length ? projectScope(wb.SNAP) : null;
      if (!dragScope) {
        clearExternalDropUi();
        return;
      }
      applyExternalDropHighlight(payload.x, payload.y);
      return;
    }
    if (payload.phase === "over") {
      if (!dragScope) return;
      applyExternalDropHighlight(payload.x, payload.y);
      return;
    }
    if (payload.phase === "drop") {
      const scope = dragScope;
      dragScope = null;
      clearExternalDropUi();
      if (!scope || !matchesScope(scope, wb.SNAP) || !payload.paths?.length) return;
      const { subDir } = resolveExternalDropSubDir(payload.x, payload.y);
      setActiveSidebarTab("docs", false);
      setSidebarPinnedState(true, false);
      void callIpcResult("import_external_paths_to_source_dir", {
        external_paths: payload.paths,
        target_dir: subDir,
      }, scope).then(({ error, result }) => {
        if (error) {
          showToast(error, "ERROR");
          return;
        }
        wb.collapsedSidebarFolders.delete("sources");
        if (subDir) {
          const parts = subDir.split("/");
          for (let i = 0; i < parts.length; i++) {
            wb.expandedSourceSubdirs.add(parts.slice(0, i + 1).join("/"));
          }
        }
        saveSidebarStateToStorage();
        bumpSidebarDocsRev();
        const count = result?.imported_count ?? payload.paths.length;
        showToast(tf("tree.importedFilesToast", { n: count }), "IMPORT");
      });
    }
  });
}
