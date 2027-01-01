import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { useMenuHoverPill } from "#hooks/useMenuHoverPill";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { hudPortalContainer } from "#lib/portal";
import { resolveNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  fileBaseName,
  formatNodeStatusHumanLabel,
  hideSidebarHoverTooltip,
  markSidebarScrolling,
  showSidebarHoverTooltip,
} from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { revealInFileManager } from "../core/ipc.ts";
import { isImeKey } from "../core/keyboard.ts";
import { matchesScope } from "../core/projectScope.ts";
import { wb } from "../core/state.ts";
import { formatTimelineItemSummary } from "../dock/timeline.ts";
import { drawerStore } from "../drawer/drawerStore.ts";
import { openCreateDocumentDialog } from "../editor/createDocModal.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import {
  chooseExtractSource,
  closeSourceExtractConfirmPopover,
  confirmSourceExtractPopover,
  sourceExtractPopoverPrompt,
  toggleSourceExtractConfirmPopover,
} from "../editor/sourceCitations.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { manualConsent } from "./manualConsent.ts";
import {
  buildMoveSourceEntryPayload,
  buildSidebarChronicleGroups,
  validateInlineTreeEntryName,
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
import { navigateSidebarFilters, useSidebarNavigation } from "./useSidebarNavigation.ts";
import { CopyFallback, CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";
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
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const errorId = useId();
  const edit = wb.treeInlineEdit;
  const rename = mode === "rename";

  // The snapshot can flag an obvious collision while typing. The host still
  // decides on submit because files may have changed outside the workbench.
  function renameHint(value: string) {
    if (!rename || !edit?.targetRelPath || !value.trim()) return;
    const name = validateInlineTreeEntryName(value, "rename", {
      currentFileName: initialValue,
      isFolder: edit.isFolder,
    });
    if (!name.ok) return t("tree.invalidNameToast");
    const { from_rel, to_rel } = buildMoveSourceEntryPayload(edit.targetRelPath, edit.parentDir, name.normalizedName);
    if (to_rel !== from_rel &&
        (wb.SNAP?.vault_files.some(file => file.rel_path === to_rel) || wb.SNAP?.source_dirs?.includes(to_rel))) {
      return t("tree.nameConflict");
    }
  }

  function selectName(input: HTMLInputElement) {
    input.focus();
    const dot = rename && !edit?.isFolder ? input.value.lastIndexOf(".") : -1;
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  }

  useLayoutEffect(() => {
    if (inputRef.current) selectName(inputRef.current);
  }, []);

  function restoreRowFocus(path: string) {
    requestAnimationFrame(() => {
      if (!edit || wb.treeInlineEdit || !matchesScope(edit.scope, wb.SNAP)) return;
      if (document.activeElement !== document.body) return;
      const rows = document.querySelectorAll<HTMLElement>('#vault-file-list [role="treeitem"]');
      Array.from(rows).find(row => (row.dataset.relPath ?? row.dataset.relDir) === path)?.focus();
    });
  }

  function cancel() {
    if (settledRef.current || wb.treeInlineEdit !== edit) return;
    settledRef.current = true;
    if (edit?.targetRelPath && document.activeElement === inputRef.current) restoreRowFocus(edit.targetRelPath);
    cancelInlineTreeEdit();
  }

  async function submit(input: HTMLInputElement) {
    if (settledRef.current || wb.treeInlineEdit !== edit) return;
    settledRef.current = true;
    setPending(true);
    const focused = document.activeElement === input;
    const outcome = await commitInlineTreeEdit(input.value);
    if (outcome && "focusPath" in outcome) {
      if (focused) restoreRowFocus(outcome.focusPath);
      return;
    }
    if (!input.isConnected || wb.treeInlineEdit !== edit) return;
    settledRef.current = false;
    setPending(false);
    setError(outcome?.error);
    if (outcome?.error && (document.activeElement === input || document.activeElement === document.body)) {
      selectName(input);
    }
  }

  const placeholder =
    mode === "new_folder" ? t("tree.inlineFolderPlaceholder") : t("tree.inlineNotePlaceholder");

  return (
    <li
      className="tree-inline-edit-row"
      style={{ paddingLeft: `${indentPx}px` }}
      data-inline-mode={mode}
    >
      <span className="tree-icon">
        <Icon name={mode === "new_folder" ? "folderPlus" : edit?.isFolder ? "folder" : "fileText"} />
      </span>
      <input
        ref={inputRef}
        type="text"
        className="tree-inline-input"
        value={draft}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-label={rename ? t("tree.ctxRename") : placeholder}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        readOnly={pending}
        onChange={(ev) => {
          setDraft(ev.target.value);
          setError(renameHint(ev.target.value));
        }}
        onKeyDown={(ev) => {
          if (isImeKey(ev.nativeEvent)) return;
          if (ev.key !== "Escape" && ev.key !== "Enter") return;
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.key === "Escape") cancel();
          else void submit(ev.currentTarget);
        }}
        onBlur={(ev) => {
          if (error || settledRef.current) return;
          const trimmed = ev.currentTarget.value.trim();
          if (!trimmed || trimmed === initialValue) cancel();
          else void submit(ev.currentTarget);
        }}
      />
      {rename && (
        <span className="tree-rename-actions" onMouseDown={ev => ev.preventDefault()}>
          <button type="button" tabIndex={-1} disabled={pending} aria-label={t("tree.ctxRename")}
            onClick={() => { if (inputRef.current) void submit(inputRef.current); }}>
            <Icon name="check" />
          </button>
          <button type="button" tabIndex={-1} disabled={pending} aria-label={t("modal.cancelBtn")} onClick={cancel}>
            <Icon name="close" />
          </button>
        </span>
      )}
      {error && <span className="tree-inline-error" role="alert" id={errorId}>
        <Icon name="alertTriangle" />{error}
      </span>}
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

  useMenuHoverPill(
    menuRef,
    {
      enabled: menu.open && menu.entries.length > 0,
      itemSelector: ".ks-tree-ctx-item",
      syncHorizontal: true,
      trackFocus: true,
    },
    [menu.open, menu.entries],
  );

  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;
  if (!portalTarget || !menu.open || menu.entries.length === 0) return null;

  return createPortal(
    <>
      <div
        id="ks-tree-context-backdrop"
        className="ks-tree-context-backdrop"
        aria-hidden="true"
        onWheel={(ev) => ev.stopPropagation()}
        onMouseDown={(ev) => {
          const me = ev.nativeEvent;
          if (me.button === 2 || (me.button === 0 && me.ctrlKey && !me.metaKey && !me.altKey)) {
            return;
          }
          ev.preventDefault();
          ev.stopPropagation();
          closeTreeContextMenu();
        }}
        onContextMenu={(ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const backdropEl = ev.currentTarget;
          const prevPointerEvents = backdropEl.style.pointerEvents;
          let under: Element | null = null;
          try {
            backdropEl.style.pointerEvents = "none";
            under =
              typeof document.elementFromPoint === "function"
                ? document.elementFromPoint(ev.clientX, ev.clientY)
                : null;
          } finally {
            backdropEl.style.pointerEvents = prevPointerEvents;
          }
          closeTreeContextMenu();
          if (under instanceof Element && under.closest("#vault-file-list")) {
            under.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                button: 2,
                clientX: ev.clientX,
                clientY: ev.clientY,
              }),
            );
          }
        }}
      />
      <div
        ref={menuRef}
        className="ks-tree-context-menu open"
        id="ks-tree-context-menu"
        role="menu"
        data-open="true"
        data-has-hover-pill="true"
        style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
        onContextMenu={(ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        }}
      >
        <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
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
      </div>
    </>,
    portalTarget,
  );
}

function SourceExtractConfirmPopoverPortal() {
  const extractPop = useStore(drawerStore, (s) => s.sourceExtractPopover);
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: extractPop.leftPx, top: extractPop.topPx });

  const { copy, copiedKind, manual } = useCopyFeedback(extractPop);
  const isBatch = extractPop.mode === "batch";
  const hasTarget = isBatch ? extractPop.batchPaths.length > 0 : Boolean(extractPop.sourcePath);
  const isOpen = Boolean(extractPop.isOpen && (hasTarget || extractPop.choices?.length));

  useLayoutEffect(() => {
    if (!isOpen) return;
    const initial = extractPop.choices?.length ? "input[type=radio]" : "[data-extract-popover-action=cancel]";
    popRef.current?.querySelector<HTMLElement>(initial)?.focus({ preventScroll: true });
  }, [isOpen, extractPop.choices]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const reposition = () => {
      const el = popRef.current;
      if (!el || typeof window === "undefined") return;
      const rect = el.getBoundingClientRect();
      const maxLeft = Math.max(12, window.innerWidth - rect.width - 12);
      const maxTop = Math.max(48, window.innerHeight - rect.height - 12);
      setPos({
        left: Math.round(Math.max(12, Math.min(extractPop.leftPx, maxLeft))),
        top: Math.round(Math.max(48, Math.min(extractPop.topPx, maxTop))),
      });
    };
    reposition();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    if (popRef.current) observer?.observe(popRef.current);
    return () => observer?.disconnect();
  }, [isOpen, extractPop, manual]);

  const portalTarget =
    typeof document !== "undefined" ? (hudPortalContainer() ?? document.body) : null;
  if (!portalTarget || !isOpen) return null;

  const snap = storeSnap ?? wb.SNAP;
  // Touch hudLang so language switch always re-renders localized labels cleanly.
  void hudLang;
  const hasExplicitByok = Boolean(
    snap?.byok && (snap.byok.byok_configured !== undefined || snap.byok.effective_config),
  );
  const byokOff = hasExplicitByok && !isByokReady(snap!.byok!);

  const hasPopSelection = Boolean(
    !isBatch && extractPop.rawExcerpt && extractPop.rawExcerpt.trim().length > 0,
  );
  const popScopeLabel = isBatch
    ? tf("doc.extractBatchScopeCount", { n: extractPop.batchPaths.length })
    : hasPopSelection
      ? tf("doc.extractScopeSelection", { range: extractPop.lineRange ?? "" })
      : extractPop.extractionState === "updated_pending"
        ? t("doc.extractScopeUpdated")
        : extractPop.extractionState === "extracted"
          ? t("doc.extractScopeReextract")
          : t("doc.extractScopeFull");

  const popExcerptPreview =
    hasPopSelection && extractPop.rawExcerpt
      ? extractPop.rawExcerpt.length > 96
        ? `${extractPop.rawExcerpt.slice(0, 96)}…`
        : extractPop.rawExcerpt
      : "";

  const visibleBatchPaths = isBatch ? extractPop.batchPaths.slice(0, 4) : [];
  const hiddenBatchCount = isBatch ? Math.max(0, extractPop.batchPaths.length - visibleBatchPaths.length) : 0;

  return createPortal(
    <div
      ref={popRef}
      className="source-extract-confirm-popover open"
      id="source-extract-confirm-popover"
      aria-label={t("doc.extractBatchConfirmTitle")}
      role="dialog"
      aria-modal="false"
      data-confirm-open="true"
      data-extract-mode={extractPop.mode}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
    >
      <div className="source-extract-confirm-top">
        <div className="source-extract-confirm-head">
          <span className="source-extract-confirm-title">
            {t(hasPopSelection ? "doc.extractConfirmTitle" : "doc.extractBatchConfirmTitle")}
          </span>
        </div>
        <span
          className="source-extract-confirm-badge"
          data-extract-scope={
            isBatch ? "batch" : hasPopSelection ? "selection" : (extractPop.extractionState ?? "full")
          }
        >
          {hasTarget ? popScopeLabel : t("agent.pickSource")}
        </span>
      </div>
      {extractPop.choices?.length ? (
        <div className="source-extract-choices" role="radiogroup" aria-label={t("agent.pickSource")}>
          {extractPop.choices.map(choice => (
            <label key={choice.sourcePath}>
              <input type="radio" name="extract-source" checked={extractPop.sourcePath === choice.sourcePath}
                onChange={() => chooseExtractSource(choice)} />
              <span>
                {choice.origin !== "path" && <strong>{t(choice.origin === "current" ? "agent.currentSource" : "agent.pinnedSource")}</strong>}
                <code>{choice.sourcePath}</code>
              </span>
            </label>
          ))}
        </div>
      ) : isBatch ? (
        <div className="source-extract-confirm-batch-list">
          {visibleBatchPaths.map((relPath) => (
            <code key={relPath} title={relPath}>
              {relPath.replace(/^sources\//, "")}
            </code>
          ))}
          {hiddenBatchCount > 0 ? (
            <span className="source-extract-confirm-batch-more">
              {tf("doc.extractBatchMoreCount", { n: hiddenBatchCount })}
            </span>
          ) : null}
        </div>
      ) : (
        <div className="source-extract-confirm-meta">
          <code>{extractPop.sourcePath}</code>
        </div>
      )}
      {popExcerptPreview ? (
        <div className="source-extract-confirm-excerpt">“{popExcerptPreview}”</div>
      ) : null}
      <div className="source-extract-confirm-desc">
        {hasPopSelection ? t("doc.extractConfirmDesc") : manualConsent(snap?.agent_permission)}
      </div>
      {byokOff ? <div className="source-extract-confirm-byok-hint">{t("doc.extractByokHint")}</div> : null}
      {manual && <CopyFallback text={manual.text} />}
      <div className="source-extract-confirm-actions">
        <button
          type="button"
          className="source-extract-confirm-btn is-ghost"
          data-extract-popover-action="cancel"
          onClick={(ev) => {
            ev.stopPropagation();
            closeSourceExtractConfirmPopover("cancel");
          }}
        >
          {t("modal.cancelBtn")}
        </button>
        <button
          type="button"
          className={`source-extract-confirm-btn${byokOff ? " is-primary" : ""}`}
          data-extract-popover-action="copy-mcp-prompt"
          disabled={!hasTarget}
          onClick={(ev) => {
            ev.stopPropagation();
            void copy("extract", sourceExtractPopoverPrompt());
          }}
        >
          <CopyFeedback copied={copiedKind === "extract"} label={t("doc.extractCopyMcpPrompt")} />
        </button>
        <button
          type="button"
          className={`source-extract-confirm-btn${byokOff ? "" : " is-primary"}`}
          data-extract-popover-action="confirm"
          disabled={!hasTarget || (!hasPopSelection && snap?.agent_permission === "read_only")}
          onClick={(ev) => {
            ev.stopPropagation();
            confirmSourceExtractPopover();
          }}
        >
          {t(hasPopSelection ? "doc.extractConfirmSubmit" : "doc.extractBatchConfirmSubmit")}
        </button>
      </div>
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
  const contextMenu = useStore(sidebarStore, (s) => s.contextMenu);
  const ctxTarget = contextMenu.open ? contextMenu.target : null;
  const extractPop = useStore(drawerStore, (s) => s.sourceExtractPopover);
  const isBatchExtractOpen = Boolean(extractPop.isOpen && extractPop.mode === "batch");
  const openSingleExtractPath =
    extractPop.isOpen && extractPop.mode === "single" ? extractPop.sourcePath : null;

  const snap = storeSnap ?? wb.SNAP;
  const snapshotActivePath = snap?.active_file_path ?? null;
  const lang = hudLang ?? wb.currentLang;
  const activeFilter = wb.activeSidebarFolderFilter;
  const activeDocsViewMode = wb.activeSidebarDocsViewMode;
  const listNavigation = useSidebarNavigation();
  const scopePillsRef = useRef<HTMLDivElement | null>(null);

  useSlidingTabIndicator(
    scopePillsRef,
    {
      isVisible: activeDocsViewMode === "files",
      activeSelector: ".tree-scope-pill.active",
      axis: "both",
      scrollActiveIntoView: true,
    },
    [activeFilter, activeDocsViewMode, lang],
  );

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
                  {tf(snap?.vault_files.length === 1 ? "sidebar.oneFile" : "sidebar.fileCount", { n: snap?.vault_files.length ?? 0 })}
                </span>
              </span>
            </div>

            {activeDocsViewMode === "files" ? (
              <div
                ref={scopePillsRef}
                className="tree-scope-pills"
                onKeyDown={navigateSidebarFilters}
                role="tablist"
                aria-label={t("sidebar.localDir")}
              >
                <span className="ks-tab-slider tree-scope-slider" data-slot="tab-slider" aria-hidden="true" />
                {([
                  ["all", "sidebar.filterAll"],
                  ["sources", "sidebar.filterNotes"],
                  ["cases", "sidebar.filterCases"],
                  ["principles", "sidebar.filterPrinciples"],
                ] as const).map(([tier, label]) => (
                  <button
                    key={tier}
                    type="button"
                    role="tab"
                    className={`tree-scope-pill${activeFilter === tier ? " active" : ""}`}
                    data-folder-filter={tier}
                    aria-selected={activeFilter === tier}
                    tabIndex={activeFilter === tier ? 0 : -1}
                    title={tier === "all" ? undefined : `${tier}/`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      selectDocsFolderFilter(tier);
                    }}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <ul
            id="vault-file-list"
            {...listNavigation}
            role={isChronicleActive ? "group" : "tree"}
            aria-label={t(isChronicleActive ? "sidebar.viewChronicle" : "sidebar.docs")}
            onScroll={() => {
              markSidebarScrolling();
              closeTreeContextMenu();
              closeSourceExtractConfirmPopover("close");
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
                    const isTierBatchOpen = row.tier === "sources" && isBatchExtractOpen;
                    const isContextTarget =
                      ctxTarget?.kind === "tier" && ctxTarget.tier === row.tier;
                    return (
                      <li
                        key={row.key}
                        className={`tree-group-header tree-folder-row ${row.tierClass}${isTierBatchOpen ? " is-extract-open" : ""}${isContextTarget ? " is-context-target" : ""}`}
                        data-nav-row=""
                        role="treeitem"
                        tabIndex={-1}
                        aria-level={1}
                        aria-expanded={!row.collapsed}
                        data-folder-tier={row.tier}
                        data-folder-collapsed={row.collapsed ? "true" : "false"}
                        data-context-target={isContextTarget ? "true" : undefined}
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
                                tabIndex={-1}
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
                                tabIndex={-1}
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
                          {row.withSourceQuickActions && row.pendingExtractPaths.length > 0 ? (
                            <button
                              type="button"
                              id="sidebar-batch-extract-btn"
                              className={`tree-batch-extract-btn${isTierBatchOpen ? " active" : ""}`}
                              tabIndex={-1}
                              data-tree-quick="batch-extract"
                              data-pending-count={row.pendingExtractPaths.length}
                              aria-haspopup="dialog"
                              aria-expanded={isTierBatchOpen ? "true" : "false"}
                              title={tf("tree.batchExtractTitle", {
                                n: row.pendingExtractPaths.length,
                              })}
                              aria-label={tf("tree.batchExtractTitle", {
                                n: row.pendingExtractPaths.length,
                              })}
                              onMouseEnter={() => hideSidebarHoverTooltip()}
                              onClick={(ev) => {
                                ev.preventDefault();
                                ev.stopPropagation();
                                hideSidebarHoverTooltip();
                                closeTreeContextMenu();
                                toggleSourceExtractConfirmPopover({
                                  mode: "batch",
                                  batchPaths: row.pendingExtractPaths,
                                  anchorEl: ev.currentTarget,
                                });
                              }}
                            >
                              <Icon name="extractNodes" />
                              <span>{t("tree.batchExtractBtn")}</span>
                            </button>
                          ) : null}
                          <span className="tree-group-count">{row.count}</span>
                        </span>
                      </li>
                    );
                  }
                  if (row.kind === "subfolder") {
                    const isContextTarget =
                      ctxTarget?.kind === "subdir" && ctxTarget.subDir === row.subDir;
                    return (
                      <li
                        key={row.key}
                        className={`tree-subfolder-row${isContextTarget ? " is-context-target" : ""}`}
                        style={{ paddingLeft: `${row.indentPx}px` }}
                        data-nav-row=""
                        role="treeitem"
                        tabIndex={-1}
                        aria-level={row.depth + 1}
                        aria-expanded={row.expanded}
                        data-source-subdir={row.subDir}
                        data-rel-dir={row.relDir}
                        data-folder-name={row.name}
                        data-file-count={row.fileCount}
                        data-folder-collapsed={row.expanded ? "false" : "true"}
                        data-context-target={isContextTarget ? "true" : undefined}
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
                              tabIndex={-1}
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
                              tabIndex={-1}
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

                  const isExtractOpen = row.isSource && openSingleExtractPath === f.rel_path;
                  const isContextTarget =
                    ctxTarget?.kind === "doc" && ctxTarget.relPath === f.rel_path;

                  return (
                    <li
                      key={row.key}
                      className={`tree-item kind-${f.kind}${row.isActive ? " active" : ""}${isExtractOpen ? " is-extract-open" : ""}${isContextTarget ? " is-context-target" : ""}`}
                      style={
                        row.indentPx !== null ? { paddingLeft: `${row.indentPx}px` } : undefined
                      }
                      data-nav-row=""
                      role="treeitem"
                      tabIndex={-1}
                      aria-level={row.depth + 1}
                      aria-selected={row.isActive}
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
                      data-context-target={isContextTarget ? "true" : undefined}
                      onClick={(ev) => {
                        if ((ev.target as HTMLElement | null)?.closest("[data-tree-quick]")) {
                          return;
                        }
                        openExplorerDocument(f.rel_path, f.id, f.kind);
                      }}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        openExplorerDocumentContextMenu(f.rel_path, f.kind, ev.clientX, ev.clientY);
                      }}
                      onMouseEnter={(ev) => {
                        if (extractPop.isOpen || contextMenu.open) return;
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
                      {row.isSource ? (
                        <span className="tree-item-trailing">
                          <span className={`tree-node-count ${row.countTierClass}`}>
                            {row.countBadge}
                          </span>
                          <button
                            type="button"
                            className={`tree-extract-action-btn${isExtractOpen ? " active" : ""}`}
                            tabIndex={-1}
                            data-tree-quick="extract-source"
                            data-extract-source-path={f.rel_path}
                            aria-haspopup="dialog"
                            aria-expanded={isExtractOpen ? "true" : "false"}
                            title={t("tree.extractRowTitle")}
                            aria-label={`${t("tree.extractRowTitle")} ${row.fileNameLabel}`}
                            onMouseEnter={() => hideSidebarHoverTooltip()}
                            onClick={(ev) => {
                              ev.preventDefault();
                              ev.stopPropagation();
                              hideSidebarHoverTooltip();
                              closeTreeContextMenu();
                              toggleSourceExtractConfirmPopover({
                                mode: "single",
                                sourcePath: f.rel_path,
                                extractionState: row.extractionState,
                                anchorEl: ev.currentTarget,
                              });
                            }}
                          >
                            <Icon name="extractNodes" />
                            <span>{t("tree.extractRowBtn")}</span>
                          </button>
                        </span>
                      ) : (
                        <span className={`tree-node-count ${row.countTierClass}`}>
                          {row.countBadge}
                        </span>
                      )}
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
                        <span className="chronicle-date-label">{dateLabel}</span>
                        <span className="chronicle-date-count">{group.items.length}</span>
                      </li>
                    );
                    const itemEls = group.items.map((item) => {
                      const isFocused = wb.focusedNodeId === item.cleanId;
                      const rawLabel = resolveNodeTypeLabel(item.nodeKind, activeProjMode, lang);
                      const typeLabel = zh ? rawLabel : rawLabel.toUpperCase();
                      const statusLabel = formatNodeStatusHumanLabel(item.status, lang);
                      const summaryText = formatTimelineItemSummary(item.content, item.nodeId);
                      return (
                        <li
                          key={`cnode:${item.nodeId}:${item.docRelPath}:${item.lineNumber}`}
                          className={`chronicle-node-item status-${item.status}${isFocused ? " active" : ""}`}
                          data-nav-row=""
                          role="button"
                          tabIndex={-1}
                          aria-current={isFocused || undefined}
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
                            if (contextMenu.open) return;
                            showSidebarHoverTooltip(ev.currentTarget, {
                              badge: `${typeLabel} (${item.nodeId}) ${statusLabel}`,
                              rightMeta: dateLabel,
                              title: summaryText,
                              subMeta: `${item.docTitle} (${item.docRelPath})`,
                            });
                          }}
                          onMouseLeave={() => hideSidebarHoverTooltip()}
                        >
                          <div className="chronicle-node-top">
                            <span className={`chronicle-node-badge status-${item.status}`}>
                              <span className={item.status === "stale" || item.status === "falsified" ? "chronicle-status" : "ks-sr-only"}>
                                {statusLabel}
                              </span>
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
      <SourceExtractConfirmPopoverPortal />
    </>
  );
}
