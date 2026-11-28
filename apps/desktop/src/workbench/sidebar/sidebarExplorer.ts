// Nested `sources/` Explorer tree, context menu, inline creation/rename, OS Trash, and 3-way DnD.
import { Icons } from "../../icons.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import {
  escapeHtml,
  fileBaseName,
  getAgentComposerInput,
  hideSidebarHoverTooltip,
  resolveFileManagerIconSvg,
  showSidebarHoverTooltip,
  showToast,
} from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import {
  callIpc,
  callIpcResult,
  listenExternalFileDrop,
  revealInFileManager,
} from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { VaultFileEntry } from "../core/types.ts";
import { closeMutationDiffInDrawer } from "../drawer/mutationDiff.ts";
import { expandRightDrawer } from "../drawer/rightDrawer.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "../editor/createDocModel.ts";
import { openCreateDocumentDialog } from "../editor/createDocModal.ts";
import {
  buildMoveSourceEntryPayload,
  buildNestedSourceTree,
  buildTierFolderContextMenuItems,
  canMoveSourceEntryToDir,
  collectAncestorSourceDirs,
  computeExplorerRowIndentPx,
  evaluateSourceExtractionStatus,
  extractVaultFileBasename,
  normalizeSourceSubdir,
  parentSourceSubdir,
  remapExpandedSourceSubdirsOnMove,
  type SidebarFolderTier,
  type SourceTreeNode,
  toggleSidebarFolderCollapsed,
  validateInlineTreeEntryName,
} from "./fileTreeModel.ts";
import { saveSidebarStateToStorage, setActiveSidebarTab, setSidebarPinnedState } from "./leftSidebar.ts";

interface ContextMenuActionItem {
  kind?: "item";
  icon: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void | Promise<void>;
}

interface ContextMenuDivider {
  kind: "divider";
}

type ContextMenuEntry = ContextMenuActionItem | ContextMenuDivider;

let treeContextMenuOpen = false;
let explorerInteractionsBound = false;

export function isTreeContextMenuOpen(): boolean {
  return treeContextMenuOpen;
}

export function treeContextMenuContains(target: Node | null): boolean {
  if (!target) return false;
  const menuEl = document.getElementById("ks-tree-context-menu");
  return Boolean(menuEl && menuEl.contains(target));
}

export function closeTreeContextMenu(): void {
  treeContextMenuOpen = false;
  const menuEl = document.getElementById("ks-tree-context-menu");
  if (menuEl) {
    menuEl.classList.remove("open");
    menuEl.setAttribute("data-open", "false");
    menuEl.hidden = true;
    menuEl.innerHTML = "";
  }
}

function openTreeContextMenuAt(clientX: number, clientY: number, entries: ContextMenuEntry[]): void {
  const menuEl = document.getElementById("ks-tree-context-menu");
  if (!menuEl || entries.length === 0) return;
  hideSidebarHoverTooltip();

  const htmlParts: string[] = [];
  const callbacks: Array<() => void | Promise<void>> = [];
  for (const entry of entries) {
    if (entry.kind === "divider") {
      htmlParts.push(`<div class="ks-tree-ctx-divider" role="separator"></div>`);
      continue;
    }
    const isDisabled = Boolean(entry.disabled || !entry.onSelect);
    if (isDisabled) {
      htmlParts.push(
        `<button type="button" class="ks-tree-ctx-item ${entry.danger ? "is-danger" : ""} is-disabled" role="menuitem" aria-disabled="true" disabled>
          <span class="ks-tree-ctx-icon">${entry.icon}</span>
          <span class="ks-tree-ctx-label">${escapeHtml(entry.label)}</span>
        </button>`,
      );
      continue;
    }
    const idx = callbacks.length;
    callbacks.push(entry.onSelect!);
    htmlParts.push(
      `<button type="button" class="ks-tree-ctx-item ${entry.danger ? "is-danger" : ""}" role="menuitem" data-ctx-idx="${idx}">
        <span class="ks-tree-ctx-icon">${entry.icon}</span>
        <span class="ks-tree-ctx-label">${escapeHtml(entry.label)}</span>
      </button>`,
    );
  }

  menuEl.innerHTML = htmlParts.join("");
  menuEl.hidden = false;
  menuEl.setAttribute("data-open", "true");
  menuEl.classList.add("open");
  treeContextMenuOpen = true;

  menuEl.querySelectorAll<HTMLButtonElement>(".ks-tree-ctx-item[data-ctx-idx]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const idx = Number(btn.dataset.ctxIdx ?? "-1");
      const fn = callbacks[idx];
      closeTreeContextMenu();
      if (fn) {
        void fn();
      }
    };
  });

  // Clamp within viewport bounds
  menuEl.style.left = `${Math.round(clientX)}px`;
  menuEl.style.top = `${Math.round(clientY)}px`;
  requestAnimationFrame(() => {
    if (!treeContextMenuOpen) return;
    const rect = menuEl.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    menuEl.style.left = `${Math.round(Math.max(8, Math.min(clientX, maxLeft)))}px`;
    menuEl.style.top = `${Math.round(Math.max(8, Math.min(clientY, maxTop)))}px`;
  });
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
    mode,
    parentDir: normParent,
    initialValue: "",
  };
  saveSidebarStateToStorage();
  hooks.syncWorkspaceUi();
}

export function startInlineTreeRename(targetRelPath: string, isFolder: boolean): void {
  if (wb.SNAP?.has_active_project === false) return;
  closeTreeContextMenu();
  const cleanRel = targetRelPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const baseName = extractVaultFileBasename(cleanRel);
  const parentSub = parentSourceSubdir(cleanRel);
  wb.treeInlineEdit = {
    mode: "rename",
    parentDir: parentSub,
    targetRelPath: cleanRel,
    initialValue: isFolder ? baseName : baseName,
  };
  hooks.syncWorkspaceUi();
}

export function cancelInlineTreeEdit(): void {
  if (!wb.treeInlineEdit) return;
  wb.treeInlineEdit = null;
  hooks.syncWorkspaceUi();
}

async function commitInlineTreeEdit(rawValue: string): Promise<void> {
  const edit = wb.treeInlineEdit;
  if (!edit) return;
  const isFolder =
    edit.mode === "new_folder" ||
    Boolean(
      edit.mode === "rename" &&
        edit.targetRelPath &&
        (wb.SNAP?.source_dirs ?? []).includes(edit.targetRelPath),
    );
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
      return;
    }
    showToast(t("tree.invalidNameToast"), "EXPLORER");
    return;
  }

  wb.treeInlineEdit = null;
  const normalizedName = validated.normalizedName;

  if (edit.mode === "new_note") {
    const stem = normalizedName.replace(/\.(?:md|markdown|txt)$/i, "") || normalizedName;
    const { error } = await callIpcResult("create_source_file", {
      source_id: normalizedName,
      title: stem,
      ...(edit.parentDir ? { parent_dir: edit.parentDir } : {}),
    });
    if (error) {
      showToast(error, "ERROR");
      hooks.syncWorkspaceUi();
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
    const { error } = await callIpcResult("create_source_directory", { rel_dir: relDir });
    if (error) {
      showToast(error, "ERROR");
      hooks.syncWorkspaceUi();
      return;
    }
    wb.expandedSourceSubdirs.add(normalizeSourceSubdir(relDir));
    saveSidebarStateToStorage();
    hooks.syncWorkspaceUi();
    showToast(`sources/${relDir}/`, "FOLDER");
    return;
  }

  if (edit.mode === "rename" && edit.targetRelPath) {
    if (normalizedName === currentFileName) {
      hooks.syncWorkspaceUi();
      return;
    }
    const { error, result } = await callIpcResult(
      "move_source_entry",
      buildMoveSourceEntryPayload(edit.targetRelPath, edit.parentDir, normalizedName),
    );
    if (error) {
      showToast(error, "ERROR");
      hooks.syncWorkspaceUi();
      return;
    }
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
      hooks.syncWorkspaceUi();
    }
    const updatedCitations =
      result && typeof result === "object" && "updated_citations" in result
        ? Number((result as { updated_citations?: number }).updated_citations ?? 0)
        : 0;
    const msg =
      updatedCitations > 0
        ? tf("tree.movedWithCitationsToast", { name: normalizedName, n: updatedCitations })
        : normalizedName;
    showToast(msg, "RENAME");
  }
}

function confirmTrashVaultEntry(relPath: string, isFolder: boolean, childCount: number): void {
  const displayName = extractVaultFileBasename(relPath) || relPath;
  const description = isFolder
    ? tf("tree.trashFolderDesc", { path: relPath, n: childCount })
    : tf("tree.trashFileDesc", { path: relPath });
  openActionConfirmModal({
    actionKey: `trash-vault-entry::${relPath}`,
    tone: "danger",
    title: tf("tree.trashTitle", { name: displayName }),
    description,
    targetBadge: t("tree.trashBadge"),
    targetDetail: relPath,
    confirmLabel: t("tree.trashConfirmBtn"),
    onConfirm: async () => {
      const { error } = await callIpcResult("trash_vault_entry", { rel_path: relPath });
      if (error) {
        showToast(error, "ERROR");
        return;
      }
      showToast(displayName, "TRASH");
    },
  });
}

function renderInlineInputRowHtml(
  mode: "new_note" | "new_folder" | "rename",
  depth: number,
  initialValue: string,
): string {
  const indentPx = computeExplorerRowIndentPx(Math.max(1, depth));
  const iconSvg = mode === "new_folder" ? Icons.folderPlus : Icons.fileText;
  const placeholder =
    mode === "new_folder" ? t("tree.inlineFolderPlaceholder") : t("tree.inlineNotePlaceholder");
  return `<li class="tree-inline-edit-row" style="padding-left: ${indentPx}px" data-inline-mode="${escapeHtml(mode)}">
    <span class="tree-icon">${iconSvg}</span>
    <input type="text" class="tree-inline-input" value="${escapeHtml(initialValue)}" placeholder="${escapeHtml(placeholder)}" spellcheck="false" autocomplete="off" />
  </li>`;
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
    hooks.syncWorkspaceUi();
  }
}

export function syncActiveTreeItemInDom(
  fileListEl: HTMLElement,
  activeRelPath: string | null | undefined,
): void {
  const targetRel = activeRelPath || "";
  fileListEl.querySelectorAll<HTMLElement>(".tree-item").forEach((itemEl) => {
    itemEl.classList.toggle("active", Boolean(targetRel) && itemEl.dataset.relPath === targetRel);
  });
}

function resolveExplorerListRowKey(el: Element): string {
  const htmlEl = el as HTMLElement;
  const ds = htmlEl.dataset;
  if (ds?.folderTier) return `tier:${ds.folderTier}`;
  if (ds?.sourceSubdir) return `subdir:${ds.sourceSubdir}`;
  if (ds?.relPath && htmlEl.classList.contains("tree-item")) return `file:${ds.relPath}`;
  if (ds?.chronicleNodeId) {
    return `cnode:${ds.chronicleNodeId}:${ds.relPath ?? ""}:${ds.lineNumber ?? ""}`;
  }
  if (ds?.chronicleDate) return `cdate:${ds.chronicleDate}`;
  if (ds?.inlineMode) return `inline:${ds.inlineMode}`;
  if (htmlEl.classList.contains("tree-empty-hint")) {
    return `hint:${htmlEl.textContent ?? ""}`;
  }
  return `tag:${el.tagName}`;
}

function uniqueExplorerRowKey(base: string, seen: Map<string, number>): string {
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}#${n}`;
}

function syncElementAttributes(existing: HTMLElement, target: HTMLElement): void {
  for (const name of existing.getAttributeNames()) {
    if (!target.hasAttribute(name)) {
      existing.removeAttribute(name);
    }
  }
  for (const name of target.getAttributeNames()) {
    const nextVal = target.getAttribute(name) ?? "";
    if (existing.getAttribute(name) !== nextVal) {
      existing.setAttribute(name, nextVal);
    }
  }
}

function syncExistingExplorerRow(existing: HTMLElement, target: HTMLElement): void {
  if (existing.classList.contains("tree-inline-edit-row")) {
    return;
  }
  if (
    existing.classList.contains("tree-folder-row") ||
    existing.classList.contains("tree-subfolder-row")
  ) {
    // Keep the row and `.tree-folder-chevron` element intact so `:hover` never flashes and
    // chevron rotation animates smoothly across expand/collapse.
    const existingIcon = existing.querySelector<HTMLElement>(
      ".tree-folder-icon, .tree-subfolder-icon",
    );
    const targetIcon = target.querySelector<HTMLElement>(
      ".tree-folder-icon, .tree-subfolder-icon",
    );
    if (existingIcon && targetIcon) {
      if (existingIcon.innerHTML !== targetIcon.innerHTML) {
        existingIcon.innerHTML = targetIcon.innerHTML;
      }
      const existingName = existing.querySelector<HTMLElement>(
        ".tree-folder-name, .tree-subfolder-name",
      );
      const targetName = target.querySelector<HTMLElement>(
        ".tree-folder-name, .tree-subfolder-name",
      );
      if (existingName && targetName) {
        if (existingName.textContent !== targetName.textContent) {
          existingName.textContent = targetName.textContent;
        }
        const nextTitle = targetName.getAttribute("title");
        if (nextTitle !== null) {
          if (existingName.getAttribute("title") !== nextTitle) {
            existingName.setAttribute("title", nextTitle);
          }
        } else if (existingName.hasAttribute("title")) {
          existingName.removeAttribute("title");
        }
      }
      const existingCount = existing.querySelector<HTMLElement>(
        ".tree-group-count, .tree-subfolder-count",
      );
      const targetCount = target.querySelector<HTMLElement>(
        ".tree-group-count, .tree-subfolder-count",
      );
      if (existingCount && targetCount && existingCount.textContent !== targetCount.textContent) {
        existingCount.textContent = targetCount.textContent;
      }
      return;
    }
  }
  if (existing.innerHTML !== target.innerHTML) {
    existing.innerHTML = target.innerHTML;
  }
}

/**
 * Reconciles `#vault-file-list` rows in-place by stable item/folder key instead of resetting
 * `innerHTML`, preventing background/hover flashes when switching active files or toggling folders.
 */
export function reconcileVaultFileListDom(fileListEl: HTMLElement, nextHtml: string): void {
  const prevScrollTop = fileListEl.scrollTop;
  const staging = document.createElement("ul");
  staging.innerHTML = nextHtml;
  const targetNodes = Array.from(staging.children) as HTMLElement[];

  const existingByKey = new Map<string, HTMLElement>();
  const existingSeen = new Map<string, number>();
  for (const child of Array.from(fileListEl.children) as HTMLElement[]) {
    const key = uniqueExplorerRowKey(resolveExplorerListRowKey(child), existingSeen);
    existingByKey.set(key, child);
  }

  const targetSeen = new Map<string, number>();
  const orderedNodes: HTMLElement[] = [];
  for (const target of targetNodes) {
    const key = uniqueExplorerRowKey(resolveExplorerListRowKey(target), targetSeen);
    const reused = existingByKey.get(key);
    if (reused && reused.tagName === target.tagName) {
      existingByKey.delete(key);
      syncElementAttributes(reused, target);
      syncExistingExplorerRow(reused, target);
      orderedNodes.push(reused);
    } else {
      orderedNodes.push(target);
    }
  }

  for (const stale of existingByKey.values()) {
    stale.remove();
  }

  for (let i = 0; i < orderedNodes.length; i++) {
    const desired = orderedNodes[i];
    const currentAtIndex = fileListEl.children[i] as HTMLElement | undefined;
    if (currentAtIndex !== desired) {
      fileListEl.insertBefore(desired, currentAtIndex ?? null);
    }
  }

  if (fileListEl.scrollTop !== prevScrollTop) {
    fileListEl.scrollTop = prevScrollTop;
  }
}

export function renderSidebarExplorerHtml(): string {
  const snap = wb.SNAP;
  if (!snap) return "";
  if (snap.has_active_project === false) {
    return `<li class="tree-empty-hint">${escapeHtml(t("sidebar.noActiveProjectHint"))}</li>`;
  }

  const activeProjLabel = activeProjectDisplayLabel(snap);
  const activeFilter = wb.activeSidebarFolderFilter;
  const inlineEdit = wb.treeInlineEdit;

  const renderFlatEntryRow = (f: VaultFileEntry, depth = 1): string => {
    if (
      inlineEdit?.mode === "rename" &&
      inlineEdit.targetRelPath === f.rel_path
    ) {
      return renderInlineInputRowHtml("rename", Math.max(1, depth), inlineEdit.initialValue);
    }
    const isActive = f.rel_path === snap.active_file_path;
    const isSource = f.kind === "source" || f.rel_path.startsWith("sources/");
    const scopedPath = vaultPathLabel(activeProjLabel, f.rel_path);
    const basename = extractVaultFileBasename(f.rel_path);
    const fileNameLabel = basename || f.title || f.rel_path;
    const iconSvg = f.kind === "principle" ? Icons.scale : Icons.fileText;
    const docNodes = isSource
      ? []
      : snap.scene.nodes.filter(
          (n) =>
            n.branch_id === "main" &&
            (n.case_id === f.id || (f.kind === "principle" && n.tier === "principle")),
        );
    const sourceExtraction = isSource
      ? evaluateSourceExtractionStatus(
          f.rel_path,
          f.id,
          snap.scene.nodes,
          snap.overview.recent_mutations,
        )
      : null;
    const activeCount = docNodes.filter((n) => n.status === "active").length;
    const staleCount = docNodes.filter((n) => n.status === "stale").length;
    const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
    const countBadge = sourceExtraction
      ? wb.currentLang === "zh"
        ? sourceExtraction.badgeText.zh
        : sourceExtraction.badgeText.en
      : `${docNodes.length}`;
    const tipChips = sourceExtraction
      ? [countBadge]
      : wb.currentLang === "zh"
        ? [`${activeCount} 有效`, `${staleCount} 待复核`, `${falsifiedCount} 已失效`]
        : [`${activeCount} Active`, `${staleCount} Stale`, `${falsifiedCount} Falsified`];
    const tipSubMeta = sourceExtraction
      ? wb.currentLang === "zh"
        ? sourceExtraction.tooltipText.zh
        : sourceExtraction.tooltipText.en
      : "";
    const statsText = sourceExtraction ? tipSubMeta : tipChips.join(" · ");

    const countTierClass = sourceExtraction
      ? sourceExtraction.badgeClass
      : f.kind === "principle"
        ? "is-principle-count"
        : "is-case-count";
    const extractionStateAttr = sourceExtraction
      ? ` data-extraction-state="${escapeHtml(sourceExtraction.state)}"`
      : "";
    const indentStyle =
      depth > 0 ? ` style="padding-left: ${computeExplorerRowIndentPx(depth)}px"` : "";

    return `<li class="tree-item kind-${escapeHtml(f.kind)} ${isActive ? "active" : ""}"${indentStyle} data-rel-path="${escapeHtml(f.rel_path)}" data-scoped-path="${escapeHtml(scopedPath)}" data-file-name="${escapeHtml(basename)}" data-case-id="${escapeHtml(f.id)}" data-doc-title="${escapeHtml(f.title || fileNameLabel)}" data-doc-kind="${escapeHtml(f.kind)}" data-node-stats="${escapeHtml(statsText)}" data-tip-chips="${escapeHtml(tipChips.join("|"))}" data-tip-sub="${escapeHtml(tipSubMeta)}"${extractionStateAttr}>
      <span class="tree-icon">${iconSvg}</span>
      <span class="tree-title">${escapeHtml(fileNameLabel)}</span>
      <span class="tree-node-count ${countTierClass}">${escapeHtml(countBadge)}</span>
    </li>`;
  };

  const renderSourceTreeNodes = (nodes: readonly SourceTreeNode[], out: string[]) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        if (
          inlineEdit?.mode === "rename" &&
          inlineEdit.targetRelPath === node.relDir
        ) {
          out.push(renderInlineInputRowHtml("rename", node.depth, inlineEdit.initialValue));
          continue;
        }
        const indentPx = computeExplorerRowIndentPx(node.depth);
        const folderIcon = node.expanded ? Icons.folderOpen : Icons.folder;
        out.push(
          `<li class="tree-subfolder-row" style="padding-left: ${indentPx}px" data-source-subdir="${escapeHtml(node.subDir)}" data-rel-dir="${escapeHtml(node.relDir)}" data-folder-name="${escapeHtml(node.name)}" data-file-count="${node.fileCount}" data-folder-collapsed="${node.expanded ? "false" : "true"}">
            <span class="tree-subfolder-left">
              <span class="tree-folder-chevron">${Icons.chevronDown}</span>
              <span class="tree-subfolder-icon">${folderIcon}</span>
              <span class="tree-subfolder-name" title="${escapeHtml(node.relDir)}">${escapeHtml(node.name)}</span>
            </span>
            <span class="tree-subfolder-right">
              <span class="tree-subfolder-actions">
                <button type="button" class="tree-inline-action-btn" data-tree-quick="new-note" data-target-subdir="${escapeHtml(node.subDir)}" title="${escapeHtml(t("tree.ctxNewNote"))}">${Icons.plus}</button>
                <button type="button" class="tree-inline-action-btn" data-tree-quick="new-folder" data-target-subdir="${escapeHtml(node.subDir)}" title="${escapeHtml(t("tree.ctxNewSubfolder"))}">${Icons.folderPlus}</button>
              </span>
              <span class="tree-subfolder-count">${node.fileCount}</span>
            </span>
          </li>`,
        );
        if (node.expanded) {
          if (
            inlineEdit &&
            (inlineEdit.mode === "new_note" || inlineEdit.mode === "new_folder") &&
            inlineEdit.parentDir === node.subDir
          ) {
            out.push(renderInlineInputRowHtml(inlineEdit.mode, node.depth + 1, inlineEdit.initialValue));
          }
          renderSourceTreeNodes(node.children, out);
        }
      } else {
        out.push(renderFlatEntryRow(node.entry, node.depth));
      }
    }
  };

  const caseFiles = snap.vault_files.filter((f) => f.kind === "case");
  const principleFiles = snap.vault_files.filter((f) => f.kind === "principle");
  const sourceFiles = snap.vault_files.filter(
    (f) => f.kind === "source" || f.rel_path.startsWith("sources/"),
  );
  const sourceDirs = snap.source_dirs ?? [];

  const rows: string[] = [];

  const renderTierHeader = (
    tier: SidebarFolderTier,
    dirLabel: string,
    tierClass: string,
    count: number,
    withSourceQuickActions = false,
  ) => {
    const collapsed = wb.collapsedSidebarFolders.has(tier);
    const actionsHtml = withSourceQuickActions
      ? `<span class="tree-subfolder-actions">
          <button type="button" class="tree-inline-action-btn" data-tree-quick="new-note" data-target-subdir="" title="${escapeHtml(t("tree.ctxNewNote"))}">${Icons.plus}</button>
          <button type="button" class="tree-inline-action-btn" data-tree-quick="new-folder" data-target-subdir="" title="${escapeHtml(t("tree.ctxNewFolder"))}">${Icons.folderPlus}</button>
        </span>`
      : "";
    const folderIcon = collapsed ? Icons.folder : Icons.folderOpen;
    return `<li class="tree-group-header tree-folder-row ${tierClass}" data-folder-tier="${tier}" data-folder-collapsed="${collapsed ? "true" : "false"}">
      <span class="tree-folder-left">
        <span class="tree-folder-chevron">${Icons.chevronDown}</span>
        <span class="tree-folder-icon">${folderIcon}</span>
        <span class="tree-folder-name">${escapeHtml(dirLabel)}</span>
      </span>
      <span class="tree-subfolder-right">
        ${actionsHtml}
        <span class="tree-group-count">${count}</span>
      </span>
    </li>`;
  };

  if ((activeFilter === "all" || activeFilter === "cases") && caseFiles.length > 0) {
    rows.push(renderTierHeader("cases", "cases/", "case-tier", caseFiles.length));
    if (!wb.collapsedSidebarFolders.has("cases")) {
      for (const cf of caseFiles) {
        rows.push(renderFlatEntryRow(cf, 1));
      }
    }
  }

  if ((activeFilter === "all" || activeFilter === "principles") && principleFiles.length > 0) {
    rows.push(renderTierHeader("principles", "principles/", "principle-tier", principleFiles.length));
    if (!wb.collapsedSidebarFolders.has("principles")) {
      for (const pf of principleFiles) {
        rows.push(renderFlatEntryRow(pf, 1));
      }
    }
  }

  if (activeFilter === "all" || activeFilter === "sources") {
    rows.push(renderTierHeader("sources", "sources/", "source-tier", sourceFiles.length, true));
    if (!wb.collapsedSidebarFolders.has("sources")) {
      if (
        inlineEdit &&
        (inlineEdit.mode === "new_note" || inlineEdit.mode === "new_folder") &&
        inlineEdit.parentDir === ""
      ) {
        rows.push(renderInlineInputRowHtml(inlineEdit.mode, 1, inlineEdit.initialValue));
      }
      const nestedTree = buildNestedSourceTree(
        sourceFiles,
        sourceDirs,
        wb.expandedSourceSubdirs,
      );
      if (nestedTree.length === 0 && !inlineEdit) {
        rows.push(`<li class="tree-empty-hint">${escapeHtml(t("tree.sourcesEmptyHint"))}</li>`);
      } else {
        renderSourceTreeNodes(nestedTree, rows);
      }
    }
  }

  if (rows.length === 0) {
    return `<li class="tree-empty-hint">${escapeHtml(t("sidebar.filterEmpty"))}</li>`;
  }
  return rows.join("");
}

export function bindRenderedSidebarExplorerRows(fileListEl: HTMLElement): void {
  // 1. Tier headers (`cases/`, `principles/`, `sources/`)
  fileListEl
    .querySelectorAll<HTMLElement>(".tree-folder-row[data-folder-tier]")
    .forEach((headerEl) => {
      headerEl.onclick = (ev) => {
        if ((ev.target as HTMLElement | null)?.closest("[data-tree-quick]")) return;
        const tier = headerEl.dataset.folderTier as SidebarFolderTier | undefined;
        if (!tier) return;
        hideSidebarHoverTooltip();
        wb.collapsedSidebarFolders = toggleSidebarFolderCollapsed(
          wb.collapsedSidebarFolders,
          tier,
        );
        saveSidebarStateToStorage();
        hooks.syncWorkspaceUi();
      };

      headerEl.oncontextmenu = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const tier = headerEl.dataset.folderTier as SidebarFolderTier | undefined;
        if (!tier) return;
        const specs = buildTierFolderContextMenuItems(tier);
        const entries: ContextMenuEntry[] = [];
        for (const spec of specs) {
          if (spec.id === "reveal_in_finder") {
            entries.push({ kind: "divider" });
            entries.push({
              icon: resolveFileManagerIconSvg(),
              label: t(spec.i18nKey),
              disabled: spec.disabled,
              onSelect: spec.disabled ? undefined : () => revealInFileManager(tier),
            });
          } else if (spec.id === "new_note") {
            entries.push({
              icon: Icons.plus,
              label: t(spec.i18nKey),
              disabled: spec.disabled,
              onSelect: spec.disabled ? undefined : () => openCreateDocumentDialog(""),
            });
          } else if (spec.id === "new_folder") {
            entries.push({
              icon: Icons.folderPlus,
              label: t(spec.i18nKey),
              disabled: spec.disabled,
              onSelect: spec.disabled ? undefined : () => startInlineTreeCreate("new_folder", ""),
            });
          }
        }
        openTreeContextMenuAt(ev.clientX, ev.clientY, entries);
      };
    });

  // 2. Quick `+` / `+Folder` action buttons on `sources/` header and subfolder rows
  fileListEl
    .querySelectorAll<HTMLButtonElement>(".tree-inline-action-btn[data-tree-quick]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const action = btn.dataset.treeQuick;
        const subDir = btn.dataset.targetSubdir ?? "";
        if (action === "new-note") {
          openCreateDocumentDialog(subDir);
        } else if (action === "new-folder") {
          startInlineTreeCreate("new_folder", subDir);
        }
      };
    });

  // 3. Nested `sources/` subfolder rows
  fileListEl
    .querySelectorAll<HTMLElement>(".tree-subfolder-row[data-source-subdir]")
    .forEach((folderEl) => {
      folderEl.onclick = (ev) => {
        if ((ev.target as HTMLElement | null)?.closest("[data-tree-quick]")) return;
        const subDir = folderEl.dataset.sourceSubdir ?? "";
        if (!subDir) return;
        hideSidebarHoverTooltip();
        if (wb.expandedSourceSubdirs.has(subDir)) {
          wb.expandedSourceSubdirs.delete(subDir);
        } else {
          wb.expandedSourceSubdirs.add(subDir);
        }
        saveSidebarStateToStorage();
        hooks.syncWorkspaceUi();
      };

      folderEl.oncontextmenu = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const subDir = folderEl.dataset.sourceSubdir ?? "";
        const relDir = folderEl.dataset.relDir ?? `sources/${subDir}`;
        const fileCount = Number(folderEl.dataset.fileCount ?? "0") || 0;
        openTreeContextMenuAt(ev.clientX, ev.clientY, [
          {
            icon: Icons.plus,
            label: t("tree.ctxNewNote"),
            onSelect: () => openCreateDocumentDialog(subDir),
          },
          {
            icon: Icons.folderPlus,
            label: t("tree.ctxNewSubfolder"),
            onSelect: () => startInlineTreeCreate("new_folder", subDir),
          },
          { kind: "divider" },
          {
            icon: Icons.edit,
            label: t("tree.ctxRename"),
            onSelect: () => startInlineTreeRename(relDir, true),
          },
          {
            icon: resolveFileManagerIconSvg(),
            label: t("tree.ctxRevealInFinder"),
            onSelect: () => revealInFileManager(relDir),
          },
          { kind: "divider" },
          {
            icon: Icons.trash,
            label: t("tree.ctxMoveToTrash"),
            danger: true,
            onSelect: () => confirmTrashVaultEntry(relDir, true, fileCount),
          },
        ]);
      };
    });

  // 4. Document `.tree-item` rows (`case`, `principle`, `source`)
  fileListEl.querySelectorAll<HTMLElement>(".tree-item").forEach((el) => {
    el.onclick = () => {
      hideSidebarHoverTooltip();
      closeMutationDiffInDrawer();
      const p = el.dataset.relPath;
      const cid = el.dataset.caseId;
      const kind = el.dataset.docKind;
      if (p) {
        syncActiveTreeItemInDom(fileListEl, p);
        wb.sourceReturnBreadcrumb = null;
        void callIpc("open_markdown_file", { rel_path: p });
        expandRightDrawer(
          kind === "source" || wb.activeStageMode === "preview" ? { view: "doc" } : {},
        );
      }
      if (cid && kind !== "source") {
        revealOnCanvas({ kind: "territory", caseId: cid });
      }
    };

    el.oncontextmenu = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const relPath = el.dataset.relPath ?? "";
      const kind = el.dataset.docKind ?? "case";
      if (!relPath) return;

      const entries: ContextMenuEntry[] = [
        {
          icon: Icons.fileText,
          label: t("tree.ctxOpen"),
          onSelect: async () => {
            closeMutationDiffInDrawer();
            wb.sourceReturnBreadcrumb = null;
            await callIpc("open_markdown_file", { rel_path: relPath });
            expandRightDrawer(
              kind === "source" || wb.activeStageMode === "preview" ? { view: "doc" } : {},
            );
          },
        },
      ];

      if (kind === "source") {
        const parentSub = parentSourceSubdir(relPath);
        entries.push(
          {
            icon: Icons.sparkles,
            label: t("tree.ctxExtractToCase"),
            onSelect: async () => {
              await callIpc("open_markdown_file", { rel_path: relPath });
              await hooks.extractSourceViaAgent({ sourcePath: relPath });
            },
          },
          {
            icon: Icons.chat,
            label: t("tree.ctxPinToAgent"),
            onSelect: () => pinDocToAgentContext(relPath),
          },
          { kind: "divider" },
          {
            icon: Icons.plus,
            label: t("tree.ctxNewSiblingNote"),
            onSelect: () => openCreateDocumentDialog(parentSub),
          },
          {
            icon: Icons.edit,
            label: t("tree.ctxRename"),
            onSelect: () => startInlineTreeRename(relPath, false),
          },
        );
      } else {
        entries.push({
          icon: Icons.chat,
          label: t("tree.ctxPinToAgent"),
          onSelect: () => pinDocToAgentContext(relPath),
        });
      }

      entries.push(
        {
          icon: resolveFileManagerIconSvg(),
          label: t("tree.ctxRevealInFinder"),
          onSelect: () => revealInFileManager(relPath),
        },
        { kind: "divider" },
        {
          icon: Icons.trash,
          label: t("tree.ctxMoveToTrash"),
          danger: true,
          onSelect: () => confirmTrashVaultEntry(relPath, false, 0),
        },
      );

      openTreeContextMenuAt(ev.clientX, ev.clientY, entries);
    };

    el.onmouseenter = () => {
      const title = el.dataset.docTitle ?? "";
      const scopedPath = el.dataset.scopedPath ?? el.dataset.relPath ?? "";
      const rawKind = el.dataset.docKind;
      const badgeTone =
        rawKind === "principle"
          ? "principle"
          : rawKind === "source"
            ? "source"
            : "case";
      const kind =
        rawKind === "principle"
          ? wb.currentLang === "zh"
            ? "复盘原则"
            : "PRINCIPLES"
          : rawKind === "source"
            ? wb.currentLang === "zh"
              ? "项目文档"
              : "DOCUMENT"
            : wb.currentLang === "zh"
              ? "脉络卷宗"
              : "CASE";
      const chips = (el.dataset.tipChips ?? "")
        .split("|")
        .map((c) => c.trim())
        .filter(Boolean);
      const subMeta =
        el.dataset.tipSub !== undefined
          ? el.dataset.tipSub
          : (el.dataset.nodeStats ?? "");
      showSidebarHoverTooltip(el, {
        badge: kind,
        badgeTone,
        rightMeta: scopedPath,
        title,
        chips,
        subMeta,
      });
    };
    el.onmouseleave = () => {
      hideSidebarHoverTooltip();
    };
  });

  // 5. Inline `<input class="tree-inline-input">` focus & keyboard lifecycle
  const inlineInput = fileListEl.querySelector<HTMLInputElement>(".tree-inline-input");
  if (inlineInput && wb.treeInlineEdit) {
    let settled = false;
    if (inlineInput.dataset.inlineFocused !== "true") {
      inlineInput.dataset.inlineFocused = "true";
      requestAnimationFrame(() => {
        inlineInput.focus();
        const val = inlineInput.value;
        const dotIdx = val.lastIndexOf(".");
        if (dotIdx > 0 && wb.treeInlineEdit?.mode === "rename") {
          inlineInput.setSelectionRange(0, dotIdx);
        } else {
          inlineInput.select();
        }
      });
    }

    inlineInput.onkeydown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        settled = true;
        cancelInlineTreeEdit();
        return;
      }
      if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        settled = true;
        void commitInlineTreeEdit(inlineInput.value);
      }
    };

    inlineInput.onblur = () => {
      if (settled) return;
      settled = true;
      const trimmed = inlineInput.value.trim();
      if (!trimmed || trimmed === wb.treeInlineEdit?.initialValue) {
        cancelInlineTreeEdit();
      } else {
        void commitInlineTreeEdit(trimmed);
      }
    };
  }
}

export function initSidebarExplorerInteractions(): void {
  if (explorerInteractionsBound) return;
  explorerInteractionsBound = true;

  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    // Right-clicking blank space inside `#vault-file-list` opens root `sources/` menu
    fileListEl.addEventListener("contextmenu", (ev) => {
      if (wb.SNAP?.has_active_project === false) return;
      if (wb.activeSidebarDocsViewMode !== "files") return;
      const target = ev.target as HTMLElement | null;
      if (
        target?.closest(".tree-item, .tree-subfolder-row, .tree-folder-row, .tree-inline-edit-row")
      ) {
        return;
      }
      ev.preventDefault();
      openTreeContextMenuAt(ev.clientX, ev.clientY, [
        {
          icon: Icons.plus,
          label: t("tree.ctxNewNote"),
          onSelect: () => openCreateDocumentDialog(""),
        },
        {
          icon: Icons.folderPlus,
          label: t("tree.ctxNewFolder"),
          onSelect: () => startInlineTreeCreate("new_folder", ""),
        },
        { kind: "divider" },
        {
          icon: resolveFileManagerIconSvg(),
          label: t("tree.ctxRevealInFinder"),
          onSelect: () => revealInFileManager(),
        },
      ]);
    });

    // Pointer-based Drag-and-Drop (Tree-internal folder move + Cross-panel drag to AI Assistant)
    let dragCandidate: {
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
              if (dirToExpand) {
                wb.expandedSourceSubdirs.add(dirToExpand);
                saveSidebarStateToStorage();
                hooks.syncWorkspaceUi();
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

      if (!wasDragging) return;
      if (dropAgent && !cand.isFolder) {
        pinDocToAgentContext(cand.relPath);
        return;
      }
      if (dropSubDir !== null) {
        void callIpcResult(
          "move_source_entry",
          buildMoveSourceEntryPayload(cand.relPath, dropSubDir),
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
          hooks.syncWorkspaceUi();
          const updatedCitations =
            result && typeof result === "object" && "updated_citations" in result
              ? Number((result as { updated_citations?: number }).updated_citations ?? 0)
              : 0;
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

  // External Finder / OS File & Folder Drag-Drop (`ks://external-file-drop`)
  let extHighlightEl: HTMLElement | null = null;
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

  void listenExternalFileDrop((payload) => {
    if (payload.phase === "leave") {
      clearExternalDropUi();
      return;
    }
    if (wb.SNAP?.has_active_project === false) {
      clearExternalDropUi();
      return;
    }
    if (payload.phase === "enter" || payload.phase === "over") {
      clearExternalDropUi();
      document.getElementById("ks-sidebar")?.setAttribute("data-external-drop", "true");
      const { rowEl } = resolveExternalDropSubDir(payload.x, payload.y);
      if (rowEl) {
        extHighlightEl = rowEl;
        extHighlightEl.classList.add("is-drop-target");
      }
      return;
    }
    if (payload.phase === "drop") {
      const { subDir } = resolveExternalDropSubDir(payload.x, payload.y);
      clearExternalDropUi();
      if (!payload.paths || payload.paths.length === 0) return;
      setActiveSidebarTab("docs", false);
      setSidebarPinnedState(true, false);
      void callIpcResult("import_external_paths_to_source_dir", {
        external_paths: payload.paths,
        target_dir: subDir,
      }).then(({ error, result }) => {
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
        hooks.syncWorkspaceUi();
        const count = Array.isArray(result) ? result.length : payload.paths.length;
        showToast(tf("tree.importedFilesToast", { n: count }), "IMPORT");
      });
    }
  });
}
