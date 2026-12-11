import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hudPortalContainer } from "#lib/portal";
import { resolveNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  fileBaseName,
  hideSidebarHoverTooltip,
  markSidebarScrolling,
  showSidebarHoverTooltip,
} from "../core/dom.ts";
import { glideMenuHoverPillToItem, snapMenuHoverPillToItem } from "../toolbar/customSelect.ts";
import { t } from "../core/i18n.ts";
import { revealInFileManager } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { formatTimelineItemSummary } from "../dock/timeline.ts";
import { openCreateDocumentDialog } from "../editor/createDocModal.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import {
  buildSidebarChronicleGroups,
  extractSectionHeadingByNodeIdFromMarkdown,
} from "../sidebar/fileTreeModel.ts";
import {
  buildSidebarExplorerRows,
  cancelInlineTreeEdit,
  closeTreeContextMenu,
  collapseAllExplorerFolders,
  commitInlineTreeEdit,
  openExplorerBlankContextMenu,
  openExplorerChronicleNode,
  openExplorerDocument,
  openExplorerDocumentContextMenu,
  openExplorerSubdirContextMenu,
  openExplorerTierContextMenu,
  selectDocsFolderFilter,
  startInlineTreeCreate,
  toggleDocsChronicleViewMode,
  toggleExplorerSourceSubdir,
  toggleExplorerTierFolder,
} from "../sidebar/sidebarExplorer.ts";
import { setOptimisticActiveFilePath, sidebarStore } from "../sidebar/sidebarStore.ts";
import { computeHorizontalWheelTranslation } from "../workspaceSync.ts";
import { useHudStore } from "./useHudStore.ts";

function InlineTreeEditRow({
  mode,
  indentPx,
  initialValue,
}: {
  mode: "new_note" | "new_folder" | "rename";
  indentPx: number;
  initialValue: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const settledRef = useRef(false);
  const [draft, setDraft] = useState(initialValue);

  useEffect(() => {
    settledRef.current = false;
    setDraft(initialValue);
    const raf = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const dotIdx = el.value.lastIndexOf(".");
      if (dotIdx > 0 && mode === "rename") {
        el.setSelectionRange(0, dotIdx);
      } else {
        el.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [mode, initialValue]);

  const placeholder =
    mode === "new_folder" ? t("tree.inlineFolderPlaceholder") : t("tree.inlineNotePlaceholder");

  return (
    <li
      className="tree-inline-edit-row"
      style={{ paddingLeft: `${indentPx}px` }}
      data-inline-mode={mode}
    >
      <span className="tree-icon">
        <Icon name={mode === "new_folder" ? "folderPlus" : "fileText"} />
      </span>
      <input
        ref={inputRef}
        type="text"
        className="tree-inline-input"
        value={draft}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(ev) => setDraft(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            settledRef.current = true;
            cancelInlineTreeEdit();
            return;
          }
          if (ev.key === "Enter") {
            ev.preventDefault();
            ev.stopPropagation();
            settledRef.current = true;
            void commitInlineTreeEdit(ev.currentTarget.value);
          }
        }}
        onBlur={(ev) => {
          if (settledRef.current) return;
          settledRef.current = true;
          const trimmed = ev.currentTarget.value.trim();
          if (!trimmed || trimmed === initialValue) {
            cancelInlineTreeEdit();
          } else {
            void commitInlineTreeEdit(trimmed);
          }
        }}
      />
    </li>
  );
}

function TreeContextMenuPortal() {
  const menu = useStore(sidebarStore, (s) => s.contextMenu);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: menu.clientX, top: menu.clientY });

  useLayoutEffect(() => {
    if (!menu.open) return;
    setPos({ left: Math.round(menu.clientX), top: Math.round(menu.clientY) });
    const raf = requestAnimationFrame(() => {
      const el = menuRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      setPos({
        left: Math.round(Math.max(8, Math.min(menu.clientX, maxLeft))),
        top: Math.round(Math.max(8, Math.min(menu.clientY, maxTop))),
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [menu.open, menu.clientX, menu.clientY, menu.entries]);

  useLayoutEffect(() => {
    if (!menu.open || !menuRef.current) return;
    const firstEnabled = menuRef.current.querySelector<HTMLElement>(
      ".ks-tree-ctx-item:not(.is-disabled):not(.is-danger)",
    );
    snapMenuHoverPillToItem(menuRef.current, firstEnabled);
  }, [menu.open, menu.entries]);

  const handlePointerMove = (target: EventTarget | null) => {
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const item = (target as HTMLElement | null)?.closest<HTMLElement>(".ks-tree-ctx-item");
    if (
      item &&
      menuEl.contains(item) &&
      !item.classList.contains("is-disabled") &&
      !item.classList.contains("is-danger")
    ) {
      glideMenuHoverPillToItem(menuEl, item);
    } else {
      glideMenuHoverPillToItem(menuEl, null);
    }
  };

  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;
  if (!portalTarget || !menu.open || menu.entries.length === 0) return null;

  return createPortal(
    <div
      ref={menuRef}
      className="ks-tree-context-menu open"
      id="ks-tree-context-menu"
      role="menu"
      data-open="true"
      data-has-hover-pill="true"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onPointerOver={(ev) => handlePointerMove(ev.target)}
      onMouseOver={(ev) => handlePointerMove(ev.target)}
      onMouseLeave={() => {
        if (menuRef.current) glideMenuHoverPillToItem(menuRef.current, null);
      }}
    >
      <div className="ks-menu-hover-pill" aria-hidden="true" />
      {menu.entries.map((entry, idx) => {
        if (entry.kind === "divider") {
          return <div key={`div-${idx}`} className="ks-tree-ctx-divider" role="separator" />;
        }
        const isDisabled = Boolean(entry.disabled || !entry.onSelect);
        return (
          <button
            key={`item-${idx}-${entry.label}`}
            type="button"
            className={`ks-tree-ctx-item${entry.danger ? " is-danger" : ""}${isDisabled ? " is-disabled" : ""}`}
            role="menuitem"
            aria-disabled={isDisabled ? "true" : undefined}
            disabled={isDisabled}
            onClick={(ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              if (isDisabled) return;
              const fn = entry.onSelect;
              closeTreeContextMenu();
              if (fn) void fn();
            }}
          >
            <span className="ks-tree-ctx-icon">
              <Icon name={entry.iconName} />
            </span>
            <span className="ks-tree-ctx-label">{entry.label}</span>
          </button>
        );
      })}
    </div>,
    portalTarget,
  );
}

export interface SidebarDocsIslandProps {
  container?: HTMLElement | null;
}

export function SidebarDocsIsland({ container }: SidebarDocsIslandProps) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(sidebarStore, (s) => s.docsRev);
  const optimisticActiveFilePath = useStore(sidebarStore, (s) => s.optimisticActiveFilePath);

  const snap = storeSnap ?? wb.SNAP;
  const snapshotActivePath = snap?.active_file_path ?? null;

  // Clear optimistic file highlight once snapshot reconciles the active file path.
  useEffect(() => {
    if (sidebarStore.getState().optimisticActiveFilePath !== undefined) {
      setOptimisticActiveFilePath(undefined);
    }
  }, [snapshotActivePath]);

  const targetEl =
    container ??
    (typeof document !== "undefined"
      ? (document.getElementById("sidebar-panel-docs") ??
        document.querySelector<HTMLElement>('.sidebar-tab-panel[data-tab-panel="docs"]'))
      : null);
  if (!targetEl) return null;

  const lang = hudLang ?? wb.currentLang;
  const zh = lang === "zh";
  const hasActiveProj = snap ? snap.has_active_project !== false : false;
  const activeProjEntry =
    snap?.projects?.find((p) => p.project_id === snap.active_project_id) ??
    (hasActiveProj ? snap?.projects?.[0] : undefined);
  const activeProjLabel = snap ? activeProjectDisplayLabel(snap) : "";
  const activeProjRoot = activeProjEntry?.root_path || snap?.active_project_root || "";
  const rootFolderLabel = hasActiveProj
    ? `${fileBaseName(activeProjRoot) || activeProjLabel}/`
    : t("top.noActiveProject");

  const activeFilter = wb.activeSidebarFolderFilter;
  const activeDocsViewMode = wb.activeSidebarDocsViewMode;
  const isChronicleActive = activeDocsViewMode === "chronicle";
  const activeFilePath =
    optimisticActiveFilePath !== undefined ? optimisticActiveFilePath : snapshotActivePath;

  const explorerRows =
    snap && activeDocsViewMode === "files"
      ? buildSidebarExplorerRows(snap, lang, activeFilePath)
      : [];

  const chronicleGroups = (() => {
    if (!snap || activeDocsViewMode !== "chronicle") return [];
    const sectionHeadingByNodeId = extractSectionHeadingByNodeIdFromMarkdown(
      snap.active_file_content,
    );
    for (const [, cachedMd] of wb.fileContentByRelPathCache) {
      for (const [nid, heading] of extractSectionHeadingByNodeIdFromMarkdown(cachedMd)) {
        if (!sectionHeadingByNodeId.has(nid)) {
          sectionHeadingByNodeId.set(nid, heading);
        }
      }
    }
    return buildSidebarChronicleGroups(
      snap.scene.nodes,
      snap.vault_files,
      snap.active_branch_id || "main",
      sectionHeadingByNodeId,
    );
  })();

  const activeProjMode = activeProjEntry?.mode ?? "decision_os";

  return (
    <>
      {createPortal(
        <>
          <div
            className="sidebar-section-header"
            data-overflow-x="scroll-hidden"
            onWheel={(ev) => {
              markSidebarScrolling();
              const el = ev.currentTarget;
              const res = computeHorizontalWheelTranslation(
                ev.deltaX,
                ev.deltaY,
                el.scrollLeft,
                el.scrollWidth,
                el.clientWidth,
              );
              if (res.shouldTranslate) {
                el.scrollLeft = res.nextScrollLeft;
              }
            }}
            onScroll={() => markSidebarScrolling()}
          >
            <span className="ks-sidebar-action-group">
              <button
                type="button"
                className="ks-sidebar-action-btn"
                id="new-source-btn"
                title="新建文档 (sources/*.md)"
                disabled={!hasActiveProj}
                onClick={() => openCreateDocumentDialog("")}
              >
                <span>{t("sidebar.newSource")}</span>
              </button>
              <button
                type="button"
                className={`ks-sidebar-action-btn tree-view-mode-btn${isChronicleActive ? " active" : ""}`}
                id="sidebar-chronicle-toggle-btn"
                data-docs-view-mode="chronicle"
                aria-pressed={isChronicleActive ? "true" : "false"}
                title="开启 / 关闭时间流视图（按时间倒序浏览全项目节点）"
                onClick={(ev) => {
                  ev.stopPropagation();
                  toggleDocsChronicleViewMode();
                }}
              >
                <svg
                  className="ks-svg-icon"
                  width="11.5"
                  height="11.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="12 7 12 12 15.5 14" />
                </svg>
                <span>{t("sidebar.viewChronicle")}</span>
              </button>
            </span>
          </div>

          <div className="vault-file-list-head" id="vault-file-list-head">
            <div
              className="tree-vault-root"
              data-project-root={activeProjRoot || activeProjLabel}
              title={activeProjRoot || activeProjLabel}
              onDoubleClick={(ev) => {
                if ((ev.target as HTMLElement | null)?.closest("button")) return;
                if (hasActiveProj) {
                  void revealInFileManager();
                }
              }}
            >
              <span className="tree-vault-root-left">
                <span className="tree-vault-root-icon">
                  <Icon name="folder" />
                </span>
                <span className="tree-vault-root-path">{rootFolderLabel}</span>
              </span>
              <span className="tree-vault-root-right">
                {activeDocsViewMode === "files" && hasActiveProj ? (
                  <button
                    type="button"
                    className="tree-inline-action-btn tree-collapse-all-btn"
                    id="tree-collapse-all-btn"
                    title={t("tree.collapseAll")}
                    aria-label={t("tree.collapseAll")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      collapseAllExplorerFolders();
                    }}
                  >
                    <Icon name="collapseAll" />
                  </button>
                ) : null}
                <span className="tree-vault-root-badge" id="sidebar-doc-count-pill">
                  {snap?.vault_files.length ?? 0}
                </span>
              </span>
            </div>

            {activeDocsViewMode === "files" ? (
              <div
                className="tree-scope-pills"
                role="tablist"
                aria-label={t("sidebar.localDir")}
              >
                <button
                  type="button"
                  className={`tree-scope-pill${activeFilter === "all" ? " active" : ""}`}
                  data-folder-filter="all"
                  aria-pressed={activeFilter === "all" ? "true" : "false"}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    selectDocsFolderFilter("all");
                  }}
                >
                  {t("sidebar.filterAll")}
                </button>
                <button
                  type="button"
                  className={`tree-scope-pill case-tier${activeFilter === "cases" ? " active" : ""}`}
                  data-folder-filter="cases"
                  title={t("sidebar.groupCases")}
                  aria-pressed={activeFilter === "cases" ? "true" : "false"}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    selectDocsFolderFilter("cases");
                  }}
                >
                  <span className="tree-scope-dot" />
                  cases/
                </button>
                <button
                  type="button"
                  className={`tree-scope-pill principle-tier${activeFilter === "principles" ? " active" : ""}`}
                  data-folder-filter="principles"
                  title={t("sidebar.groupPrinciples")}
                  aria-pressed={activeFilter === "principles" ? "true" : "false"}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    selectDocsFolderFilter("principles");
                  }}
                >
                  <span className="tree-scope-dot" />
                  principles/
                </button>
                <button
                  type="button"
                  className={`tree-scope-pill source-tier${activeFilter === "sources" ? " active" : ""}`}
                  data-folder-filter="sources"
                  title={t("sidebar.groupSources")}
                  aria-pressed={activeFilter === "sources" ? "true" : "false"}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    selectDocsFolderFilter("sources");
                  }}
                >
                  <span className="tree-scope-dot" />
                  sources/
                </button>
              </div>
            ) : null}
          </div>

          <ul
            id="vault-file-list"
            onScroll={() => {
              markSidebarScrolling();
              closeTreeContextMenu();
            }}
            onContextMenu={(ev) => {
              const target = ev.target as HTMLElement | null;
              if (
                target?.closest(
                  ".tree-item, .tree-subfolder-row, .tree-folder-row, .tree-inline-edit-row",
                )
              ) {
                return;
              }
              ev.preventDefault();
              openExplorerBlankContextMenu(ev.clientX, ev.clientY);
            }}
          >
            {activeDocsViewMode === "files"
              ? explorerRows.map((row) => {
                  if (row.kind === "empty-hint") {
                    return (
                      <li key={row.key} className="tree-empty-hint">
                        {row.text}
                      </li>
                    );
                  }
                  if (row.kind === "inline-edit") {
                    return (
                      <InlineTreeEditRow
                        key={row.key}
                        mode={row.mode}
                        indentPx={row.indentPx}
                        initialValue={row.initialValue}
                      />
                    );
                  }
                  if (row.kind === "tier-header") {
                    return (
                      <li
                        key={row.key}
                        className={`tree-group-header tree-folder-row ${row.tierClass}`}
                        data-folder-tier={row.tier}
                        data-folder-collapsed={row.collapsed ? "true" : "false"}
                        onClick={(ev) => {
                          if ((ev.target as HTMLElement | null)?.closest("[data-tree-quick]")) {
                            return;
                          }
                          toggleExplorerTierFolder(row.tier);
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          openExplorerTierContextMenu(row.tier, ev.clientX, ev.clientY);
                        }}
                      >
                        <span className="tree-folder-left">
                          <span className="tree-folder-chevron">
                            <Icon name="chevronDown" />
                          </span>
                          <span className="tree-folder-icon">
                            <Icon name={row.collapsed ? "folder" : "folderOpen"} />
                          </span>
                          <span className="tree-folder-name">{row.dirLabel}</span>
                        </span>
                        <span className="tree-subfolder-right">
                          {row.withSourceQuickActions ? (
                            <span className="tree-subfolder-actions">
                              <button
                                type="button"
                                className="tree-inline-action-btn"
                                data-tree-quick="new-note"
                                data-target-subdir=""
                                title={t("tree.ctxNewNote")}
                                onClick={(ev) => {
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                  openCreateDocumentDialog("");
                                }}
                              >
                                <Icon name="plus" />
                              </button>
                              <button
                                type="button"
                                className="tree-inline-action-btn"
                                data-tree-quick="new-folder"
                                data-target-subdir=""
                                title={t("tree.ctxNewFolder")}
                                onClick={(ev) => {
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                  startInlineTreeCreate("new_folder", "");
                                }}
                              >
                                <Icon name="folderPlus" />
                              </button>
                            </span>
                          ) : null}
                          <span className="tree-group-count">{row.count}</span>
                        </span>
                      </li>
                    );
                  }
                  if (row.kind === "subfolder") {
                    return (
                      <li
                        key={row.key}
                        className="tree-subfolder-row"
                        style={{ paddingLeft: `${row.indentPx}px` }}
                        data-source-subdir={row.subDir}
                        data-rel-dir={row.relDir}
                        data-folder-name={row.name}
                        data-file-count={row.fileCount}
                        data-folder-collapsed={row.expanded ? "false" : "true"}
                        onClick={(ev) => {
                          if ((ev.target as HTMLElement | null)?.closest("[data-tree-quick]")) {
                            return;
                          }
                          toggleExplorerSourceSubdir(row.subDir);
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          openExplorerSubdirContextMenu(
                            row.subDir,
                            row.relDir,
                            row.fileCount,
                            ev.clientX,
                            ev.clientY,
                          );
                        }}
                      >
                        <span className="tree-subfolder-left">
                          <span className="tree-folder-chevron">
                            <Icon name="chevronDown" />
                          </span>
                          <span className="tree-subfolder-icon">
                            <Icon name={row.expanded ? "folderOpen" : "folder"} />
                          </span>
                          <span className="tree-subfolder-name" title={row.relDir}>
                            {row.name}
                          </span>
                        </span>
                        <span className="tree-subfolder-right">
                          <span className="tree-subfolder-actions">
                            <button
                              type="button"
                              className="tree-inline-action-btn"
                              data-tree-quick="new-note"
                              data-target-subdir={row.subDir}
                              title={t("tree.ctxNewNote")}
                              onClick={(ev) => {
                                ev.preventDefault();
                                ev.stopPropagation();
                                openCreateDocumentDialog(row.subDir);
                              }}
                            >
                              <Icon name="plus" />
                            </button>
                            <button
                              type="button"
                              className="tree-inline-action-btn"
                              data-tree-quick="new-folder"
                              data-target-subdir={row.subDir}
                              title={t("tree.ctxNewSubfolder")}
                              onClick={(ev) => {
                                ev.preventDefault();
                                ev.stopPropagation();
                                startInlineTreeCreate("new_folder", row.subDir);
                              }}
                            >
                              <Icon name="folderPlus" />
                            </button>
                          </span>
                          <span className="tree-subfolder-count">{row.fileCount}</span>
                        </span>
                      </li>
                    );
                  }
                  const f = row.entry;
                  const badgeTone =
                    f.kind === "principle"
                      ? "principle"
                      : f.kind === "source"
                        ? "source"
                        : "case";
                  const kindBadge =
                    f.kind === "principle"
                      ? zh
                        ? "复盘原则"
                        : "PRINCIPLES"
                      : f.kind === "source"
                        ? zh
                          ? "项目文档"
                          : "DOCUMENT"
                        : zh
                          ? "脉络卷宗"
                          : "CASE";

                  return (
                    <li
                      key={row.key}
                      className={`tree-item kind-${f.kind}${row.isActive ? " active" : ""}`}
                      style={
                        row.indentPx !== null ? { paddingLeft: `${row.indentPx}px` } : undefined
                      }
                      data-rel-path={f.rel_path}
                      data-scoped-path={row.scopedPath}
                      data-file-name={row.basename}
                      data-case-id={f.id}
                      data-doc-title={row.docTitle}
                      data-doc-kind={f.kind}
                      data-node-stats={row.statsText}
                      data-tip-chips={row.tipChips.join("|")}
                      data-tip-sub={row.tipSubMeta}
                      data-extraction-state={row.extractionState ?? undefined}
                      onClick={() => openExplorerDocument(f.rel_path, f.id, f.kind)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        openExplorerDocumentContextMenu(f.rel_path, f.kind, ev.clientX, ev.clientY);
                      }}
                      onMouseEnter={(ev) => {
                        showSidebarHoverTooltip(ev.currentTarget, {
                          badge: kindBadge,
                          badgeTone,
                          rightMeta: row.scopedPath || f.rel_path,
                          title: row.docTitle,
                          chips: row.tipChips,
                          subMeta: row.tipSubMeta,
                        });
                      }}
                      onMouseLeave={() => hideSidebarHoverTooltip()}
                    >
                      <span className="tree-icon">
                        <Icon name={row.iconName} />
                      </span>
                      <span className="tree-title">{row.fileNameLabel}</span>
                      <span className={`tree-node-count ${row.countTierClass}`}>
                        {row.countBadge}
                      </span>
                    </li>
                  );
                })
              : chronicleGroups.length === 0
                ? [
                    <li key="chronicle-empty" className="tree-empty-hint">
                      {t("sidebar.chronicleEmpty")}
                    </li>,
                  ]
                : chronicleGroups.flatMap((group) => {
                    const dateLabel = group.isUndated ? t("timeline.undated") : group.dateKey;
                    const headerEl = (
                      <li
                        key={`cdate:${group.dateKey}`}
                        className={`chronicle-date-group-header${group.isUndated ? " is-undated" : ""}`}
                        data-chronicle-date={group.dateKey}
                      >
                        <span className="chronicle-date-label">
                          <span className="chronicle-date-dot" />
                          {dateLabel}
                        </span>
                        <span className="chronicle-date-count">{group.items.length}</span>
                      </li>
                    );
                    const itemEls = group.items.map((item) => {
                      const isFocused = wb.focusedNodeId === item.cleanId;
                      const rawLabel = resolveNodeTypeLabel(item.nodeKind, activeProjMode, lang);
                      const typeLabel = zh ? rawLabel : rawLabel.toUpperCase();
                      const summaryText = formatTimelineItemSummary(item.content, item.nodeId);
                      return (
                        <li
                          key={`cnode:${item.nodeId}:${item.docRelPath}:${item.lineNumber}`}
                          className={`chronicle-node-item status-${item.status}${isFocused ? " active" : ""}`}
                          data-chronicle-node-id={item.nodeId}
                          data-clean-id={item.cleanId}
                          data-case-id={item.caseId}
                          data-rel-path={item.docRelPath}
                          data-line-number={item.lineNumber}
                          data-doc-title={item.docTitle}
                          data-event-time={dateLabel}
                          data-node-type-label={typeLabel}
                          data-node-summary={summaryText}
                          onClick={() =>
                            openExplorerChronicleNode(
                              item.caseId,
                              item.lineNumber,
                              item.nodeId,
                              item.cleanId,
                            )
                          }
                          onMouseEnter={(ev) => {
                            showSidebarHoverTooltip(ev.currentTarget, {
                              badge: `${typeLabel} (${item.nodeId})`,
                              rightMeta: dateLabel,
                              title: summaryText,
                              subMeta: `${item.docTitle} (${item.docRelPath})`,
                            });
                          }}
                          onMouseLeave={() => hideSidebarHoverTooltip()}
                        >
                          <div className="chronicle-node-top">
                            <span className={`chronicle-node-badge status-${item.status}`}>
                              <span className="chronicle-status-dot" />
                              <span className="chronicle-type-label">{typeLabel}</span>
                              <span className="chronicle-node-id">{item.nodeId}</span>
                            </span>
                            <span
                              className="chronicle-doc-pill"
                              title={`${item.docTitle} (${item.docRelPath})`}
                            >
                              {item.docBasename}
                            </span>
                          </div>
                          <div className="chronicle-node-body">{summaryText}</div>
                        </li>
                      );
                    });
                    return [headerEl, ...itemEls];
                  })}
          </ul>
        </>,
        targetEl,
      )}
      <TreeContextMenuPortal />
    </>
  );
}
