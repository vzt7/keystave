// Applies a snapshot to every HUD panel.
import {
  getActiveEditorDomainMode,
  refreshDynamicTokensEffect,
  resolveChineseNodeTypeLabel,
  resolveEnglishNodeTypeLabel,
  setActiveEditorDomainMode,
} from "../codemirrorKeystavePlugin.ts";
import { renderEntityGazeAvatarHtml } from "../entityAvatar.ts";
import { Icons } from "../icons.ts";
import { formatMutationDateTime } from "../lib/localDate.ts";
import { renderAgentPanel, syncAgentProjectScope } from "./agent/agentRender.ts";
import { detectExternalAgentMutationAndFollow } from "./agent/agentSkills.ts";
import {
  centerCameraOnNode,
  centerCameraOnTerritory,
  focusEntityThreadOnCanvas,
  restoreOrFitProjectCanvasViewport,
} from "./canvas/cameraFocus.ts";
import { pushJumpReturnPoint, renderJumpReturnBar, selectNodeOnCanvas } from "./canvas/canvasNavigation.ts";
import { scheduleInactiveViewDimensionPrewarm } from "./canvas/dimensionPrewarm.ts";
import {
  applyCanvasThemeCatalog,
  getCanvasTheme,
  getCanvasThemeDiagnostics,
} from "./canvas/theme/themeRegistry.ts";
import {
  classifyMutationOperation,
  escapeHtml,
  formatDocHumanTitle,
  formatMutationHumanSummary,
  hideSidebarHoverTooltip,
  showSidebarHoverTooltip,
  showToast,
} from "./core/dom.ts";
import { t, tf } from "./core/i18n.ts";
import { callIpc } from "./core/ipc.ts";
import { requestUndoMutationWithConfirm } from "./core/modals.ts";
import { wb } from "./core/state.ts";
import type { RuntimeSnapshot } from "./core/types.ts";
import { formatTimelineItemSummary, renderAeonTimelineRuler } from "./dock/timeline.ts";
import { renderWhatIfBottomDock } from "./dock/whatIfDock.ts";
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "./drawer/mutationDiff.ts";
import { expandRightDrawer } from "./drawer/rightDrawer.ts";
import { setNewlyWovenLinesEffect } from "./editor/editorCore.ts";
import { renderObsidianPropertiesPanel } from "./editor/propertiesPanel.ts";
import { renderProjectOverviewDrawer } from "./overview/projectOverview.ts";
import { syncByokSettingsAndRuntimeUi } from "./settings/byokSettings.ts";
import { syncCanvasThemeSettings } from "./settings/themeSettings.ts";
import {
  buildSidebarChronicleGroups,
  evaluateSourceExtractionStatus,
  extractSectionHeadingByNodeIdFromMarkdown,
  filterSidebarVaultFiles,
  isSidebarFolderFilter,
  resolveVaultFileFolderTier,
  type SidebarFileTreeItemView,
  stepSidebarFolderFilter,
  toggleSidebarChronicleViewMode,
} from "./sidebar/fileTreeModel.ts";
import { saveSidebarStateToStorage } from "./sidebar/leftSidebar.ts";
import { refreshAllCustomSelects } from "./toolbar/customSelect.ts";
import {
  getLayoutShortBadge,
  syncSettingsSummaryPill,
  syncUnifiedToolbarDropdownUi,
  updateLegendHintText,
} from "./toolbar/toolbarUi.ts";
import { syncSystemTrayAndLightweightUi } from "./tray/systemTray.ts";

let lastLoadedFilePath = "";

let lastRenderedProjSelectHtml = "";
let lastRenderedVaultFileHeadHtml = "";
let lastRenderedVaultFileListHtml = "";
let lastRenderedEntityListHtml = "";
let lastRenderedMutationListHtml = "";
let lastTreeAutoExpandedFilePath = "";

export function computeHorizontalWheelTranslation(
  deltaX: number,
  deltaY: number,
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): { shouldTranslate: boolean; nextScrollLeft: number } {
  const maxScrollLeft = scrollWidth - clientWidth;
  if (maxScrollLeft <= 1) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  // Native horizontal trackpad swipe / Shift+Wheel: let browser GPU compositor handle 120fps inertial scroll natively!
  if (Math.abs(deltaX) >= Math.abs(deltaY) && deltaX !== 0) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  if (deltaY === 0) {
    return { shouldTranslate: false, nextScrollLeft: scrollLeft };
  }
  const clamped = Math.max(0, Math.min(maxScrollLeft, scrollLeft + deltaY));
  return {
    shouldTranslate: clamped !== scrollLeft,
    nextScrollLeft: clamped,
  };
}

export function syncWorkspaceUi() {
  if (!wb.SNAP) return;

  const activeProjEntry =
    wb.SNAP.projects?.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP.projects?.[0];
  const prevEditorMode = getActiveEditorDomainMode();
  const nextEditorMode = activeProjEntry?.mode ?? "decision_os";
  setActiveEditorDomainMode(nextEditorMode);
  if (prevEditorMode !== nextEditorMode) {
    wb.editorView?.dispatch({
      effects: refreshDynamicTokensEffect.of(Date.now()),
    });
  }

  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect && wb.SNAP.projects) {
    const nextProjHtml = wb.SNAP.projects
      .map(
        (p) =>
          `<option value="${escapeHtml(p.project_id)}" ${p.project_id === wb.SNAP?.active_project_id ? "selected" : ""}>${escapeHtml(p.name)} (${p.case_count})</option>`,
      )
      .join("");
    if (nextProjHtml !== lastRenderedProjSelectHtml) {
      lastRenderedProjSelectHtml = nextProjHtml;
      projSelect.innerHTML = nextProjHtml;
    }
  }

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.value = wb.SNAP.active_theme_id;
  }

  const settingsLayoutSelect = document.getElementById(
    "settings-layout-select",
  ) as HTMLSelectElement | null;
  if (settingsLayoutSelect) {
    settingsLayoutSelect.value = wb.activeLayoutAlgo;
  }
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  syncCanvasThemeSettings();
  refreshAllCustomSelects();

  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    const activeProjId = wb.SNAP.active_project_id || "proj-2025-venture";
    const activeFilePath = wb.SNAP.active_file_path || "";
    if (activeFilePath && activeFilePath !== lastTreeAutoExpandedFilePath) {
      lastTreeAutoExpandedFilePath = activeFilePath;
      const activeEntry = wb.SNAP.vault_files.find((f) => f.rel_path === activeFilePath);
      const activeTier = resolveVaultFileFolderTier(activeEntry?.kind ?? "", activeFilePath);
      if (wb.activeSidebarFolderFilter !== "all" && wb.activeSidebarFolderFilter !== activeTier) {
        wb.activeSidebarFolderFilter = "all";
      }
    }

    const renderFileItem = (itemView: SidebarFileTreeItemView) => {
      const f = itemView.entry;
      const isActive = f.rel_path === wb.SNAP?.active_file_path;
      const isSource = f.kind === "source";
      const scopedPath = itemView.scopedPath;
      const basename = itemView.basename;
      const iconSvg =
        f.kind === "principle"
          ? Icons.scale
          : isSource
            ? Icons.sourceNote
            : Icons.fileText;
      const docNodes = isSource
        ? []
        : wb.SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.case_id === f.id || (f.kind === "principle" && n.layer === 5)),
          );
      const sourceExtraction = isSource
        ? evaluateSourceExtractionStatus(
            f.rel_path,
            f.id,
            wb.SNAP!.scene.nodes,
            wb.SNAP!.overview.recent_mutations,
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
      const statsText = sourceExtraction
        ? wb.currentLang === "zh"
          ? sourceExtraction.tooltipText.zh
          : sourceExtraction.tooltipText.en
        : wb.currentLang === "zh"
          ? `${activeCount} 有效 · ${staleCount} 待复核 · ${falsifiedCount} 已失效`
          : `${activeCount} Active · ${staleCount} Stale · ${falsifiedCount} Falsified`;

      const countTierClass = sourceExtraction
        ? sourceExtraction.badgeClass
        : f.kind === "principle"
          ? "is-principle-count"
          : "is-case-count";
      const extractionStateAttr = sourceExtraction
        ? ` data-extraction-state="${escapeHtml(sourceExtraction.state)}"`
        : "";

      return `<li class="tree-item kind-${escapeHtml(f.kind)} ${isActive ? "active" : ""}" title="${escapeHtml(f.title)} (${escapeHtml(scopedPath)})" data-rel-path="${escapeHtml(f.rel_path)}" data-scoped-path="${escapeHtml(scopedPath)}" data-file-name="${escapeHtml(basename)}" data-case-id="${escapeHtml(f.id)}" data-doc-title="${escapeHtml(f.title)}" data-doc-kind="${escapeHtml(f.kind)}" data-node-stats="${escapeHtml(statsText)}"${extractionStateAttr}>
        <span class="tree-icon">${iconSvg}</span>
        <div class="tree-meta">
          <div class="tree-title-row">
            <div class="tree-title" title="${escapeHtml(f.title)}">${escapeHtml(f.title)}</div>
            <span class="tree-node-count ${countTierClass}">${escapeHtml(countBadge)}</span>
          </div>
          <div class="tree-path" title="${escapeHtml(scopedPath)}">${escapeHtml(f.rel_path)}</div>
        </div>
      </li>`;
    };

    const folderHintByTier = {
      cases: t("sidebar.groupCases"),
      principles: t("sidebar.groupPrinciples"),
      sources: t("sidebar.groupSources"),
    } as const;
    const activeFilter = wb.activeSidebarFolderFilter;
    const activeDocsViewMode = wb.activeSidebarDocsViewMode;
    const filteredItems = filterSidebarVaultFiles(
      wb.SNAP.vault_files,
      activeProjId,
      activeFilter,
    );

    const chronicleToggleBtn = document.getElementById(
      "sidebar-chronicle-toggle-btn",
    ) as HTMLButtonElement | null;
    if (chronicleToggleBtn) {
      const isChronicleActive = activeDocsViewMode === "chronicle";
      chronicleToggleBtn.classList.toggle("active", isChronicleActive);
      chronicleToggleBtn.setAttribute("aria-pressed", isChronicleActive ? "true" : "false");
      chronicleToggleBtn.onclick = (ev) => {
        ev.stopPropagation();
        hideSidebarHoverTooltip();
        wb.activeSidebarDocsViewMode = toggleSidebarChronicleViewMode(
          wb.activeSidebarDocsViewMode,
        );
        syncWorkspaceUi();
      };
    }

    const fileListHeadEl = document.getElementById("vault-file-list-head");
    const headHtmlParts: string[] = [
      `<div class="tree-vault-root" data-project-root="${escapeHtml(activeProjId)}/">
        <span class="tree-vault-root-left">
          <span class="tree-vault-root-icon">${Icons.folder}</span>
          <span class="tree-vault-root-path">${escapeHtml(activeProjId)}/</span>
        </span>
        <span class="tree-vault-root-badge" id="sidebar-doc-count-pill">${wb.SNAP.vault_files.length}</span>
      </div>`,
    ];

    const groupsHtml: string[] = [];

    if (activeDocsViewMode === "files") {
      headHtmlParts.push(
        `<div class="tree-scope-pills" role="tablist" aria-label="${escapeHtml(t("sidebar.localDir"))}">
          <button type="button" class="tree-scope-pill ${activeFilter === "all" ? "active" : ""}" data-folder-filter="all" aria-pressed="${activeFilter === "all" ? "true" : "false"}">${escapeHtml(t("sidebar.filterAll"))}</button>
          <button type="button" class="tree-scope-pill case-tier ${activeFilter === "cases" ? "active" : ""}" data-folder-filter="cases" title="${escapeHtml(folderHintByTier.cases)}" aria-pressed="${activeFilter === "cases" ? "true" : "false"}"><span class="tree-scope-dot"></span>cases/</button>
          <button type="button" class="tree-scope-pill principle-tier ${activeFilter === "principles" ? "active" : ""}" data-folder-filter="principles" title="${escapeHtml(folderHintByTier.principles)}" aria-pressed="${activeFilter === "principles" ? "true" : "false"}"><span class="tree-scope-dot"></span>principles/</button>
          <button type="button" class="tree-scope-pill source-tier ${activeFilter === "sources" ? "active" : ""}" data-folder-filter="sources" title="${escapeHtml(folderHintByTier.sources)}" aria-pressed="${activeFilter === "sources" ? "true" : "false"}"><span class="tree-scope-dot"></span>sources/</button>
        </div>`,
      );
      if (filteredItems.length > 0) {
        groupsHtml.push(filteredItems.map(renderFileItem).join(""));
      } else {
        groupsHtml.push(
          `<li class="tree-empty-hint">${escapeHtml(t("sidebar.filterEmpty"))}</li>`,
        );
      }
    } else {
      const sectionHeadingByNodeId = extractSectionHeadingByNodeIdFromMarkdown(
        wb.SNAP.active_file_content,
      );
      for (const [, cachedMd] of wb.fileContentByRelPathCache) {
        for (const [nid, heading] of extractSectionHeadingByNodeIdFromMarkdown(cachedMd)) {
          if (!sectionHeadingByNodeId.has(nid)) {
            sectionHeadingByNodeId.set(nid, heading);
          }
        }
      }
      const chronicleGroups = buildSidebarChronicleGroups(
        wb.SNAP.scene.nodes,
        wb.SNAP.vault_files,
        wb.SNAP.active_branch_id || "main",
        sectionHeadingByNodeId,
      );
      const activeProjMode = activeProjEntry?.mode ?? "decision_os";
      if (chronicleGroups.length === 0) {
        groupsHtml.push(
          `<li class="tree-empty-hint">${escapeHtml(t("sidebar.chronicleEmpty"))}</li>`,
        );
      } else {
        for (const group of chronicleGroups) {
          const dateLabel = group.isUndated ? t("timeline.undated") : group.dateKey;
          groupsHtml.push(
            `<li class="chronicle-date-group-header ${group.isUndated ? "is-undated" : ""}" data-chronicle-date="${escapeHtml(group.dateKey)}">
              <span class="chronicle-date-label"><span class="chronicle-date-dot"></span>${escapeHtml(dateLabel)}</span>
              <span class="chronicle-date-count">${group.items.length}</span>
            </li>`,
          );
          for (const item of group.items) {
            const isFocused = wb.focusedNodeId === item.cleanId;
            const typeLabel =
              wb.currentLang === "zh"
                ? resolveChineseNodeTypeLabel(item.nodeType, activeProjMode)
                : resolveEnglishNodeTypeLabel(item.nodeType).toUpperCase();
            const summaryText = formatTimelineItemSummary(item.content, item.nodeId);
            groupsHtml.push(
              `<li class="chronicle-node-item status-${escapeHtml(item.status)} ${isFocused ? "active" : ""}" data-chronicle-node-id="${escapeHtml(item.nodeId)}" data-clean-id="${escapeHtml(item.cleanId)}" data-case-id="${escapeHtml(item.caseId)}" data-rel-path="${escapeHtml(item.docRelPath)}" data-line-number="${item.lineNumber}" data-doc-title="${escapeHtml(item.docTitle)}" data-event-time="${escapeHtml(dateLabel)}" data-node-type-label="${escapeHtml(typeLabel)}" data-node-summary="${escapeHtml(summaryText)}">
                <div class="chronicle-node-top">
                  <span class="chronicle-node-badge status-${escapeHtml(item.status)}">
                    <span class="chronicle-status-dot"></span>
                    <span class="chronicle-type-label">${escapeHtml(typeLabel)}</span>
                    <span class="chronicle-node-id">${escapeHtml(item.nodeId)}</span>
                  </span>
                  <span class="chronicle-doc-pill" title="${escapeHtml(item.docTitle)} (${escapeHtml(item.docRelPath)})">${escapeHtml(item.docBasename)}</span>
                </div>
                <div class="chronicle-node-body">${escapeHtml(summaryText)}</div>
              </li>`,
            );
          }
        }
      }
    }

    const nextVaultHeadHtml = headHtmlParts.join("");
    if (fileListHeadEl) {
      if (nextVaultHeadHtml !== lastRenderedVaultFileHeadHtml) {
        lastRenderedVaultFileHeadHtml = nextVaultHeadHtml;
        fileListHeadEl.innerHTML = nextVaultHeadHtml;
        fileListHeadEl.querySelectorAll<HTMLButtonElement>(".tree-scope-pill[data-folder-filter]").forEach((pillEl) => {
          pillEl.onclick = (ev) => {
            ev.stopPropagation();
            const rawFilter = pillEl.dataset.folderFilter;
            if (!isSidebarFolderFilter(rawFilter)) return;
            hideSidebarHoverTooltip();
            wb.activeSidebarFolderFilter = stepSidebarFolderFilter(
              wb.activeSidebarFolderFilter,
              rawFilter,
            );
            saveSidebarStateToStorage();
            syncWorkspaceUi();
          };
        });
      }
    } else {
      groupsHtml.unshift(nextVaultHeadHtml);
    }

    const nextVaultFilesHtml = groupsHtml.join("");
    if (nextVaultFilesHtml !== lastRenderedVaultFileListHtml) {
      lastRenderedVaultFileListHtml = nextVaultFilesHtml;
      fileListEl.innerHTML = nextVaultFilesHtml;

      fileListEl.querySelectorAll<HTMLButtonElement>(".tree-scope-pill[data-folder-filter]").forEach((pillEl) => {
        pillEl.onclick = (ev) => {
          ev.stopPropagation();
          const rawFilter = pillEl.dataset.folderFilter;
          if (!isSidebarFolderFilter(rawFilter)) return;
          hideSidebarHoverTooltip();
          wb.activeSidebarFolderFilter = stepSidebarFolderFilter(
            wb.activeSidebarFolderFilter,
            rawFilter,
          );
          saveSidebarStateToStorage();
          syncWorkspaceUi();
        };
      });

      fileListEl.querySelectorAll<HTMLElement>(".chronicle-node-item").forEach((el) => {
        el.onclick = () => {
          hideSidebarHoverTooltip();
          const caseId = el.dataset.caseId ?? "";
          const lineNumber = Number(el.dataset.lineNumber ?? "1") || 1;
          const nodeId = el.dataset.chronicleNodeId ?? "";
          const cleanId = el.dataset.cleanId ?? "";
          pushJumpReturnPoint();
          if (caseId && nodeId) {
            void selectNodeOnCanvas(caseId, lineNumber, nodeId, false);
          }
          if (cleanId) {
            centerCameraOnNode(cleanId);
          }
          syncWorkspaceUi();
        };
        el.onmouseenter = () => {
          const typeLabel = el.dataset.nodeTypeLabel ?? "";
          const nodeId = el.dataset.chronicleNodeId ?? "";
          const eventTime = el.dataset.eventTime ?? "";
          const summary = el.dataset.nodeSummary ?? "";
          const docTitle = el.dataset.docTitle ?? "";
          const relPath = el.dataset.relPath ?? "";
          showSidebarHoverTooltip(el, {
            badge: `${typeLabel} · ${nodeId}`,
            rightMeta: eventTime,
            title: summary,
            subMeta: `${docTitle} (${relPath})`,
          });
        };
        el.onmouseleave = () => {
          hideSidebarHoverTooltip();
        };
      });

      fileListEl.querySelectorAll<HTMLElement>(".tree-item").forEach((el) => {
        el.onclick = () => {
          hideSidebarHoverTooltip();
          closeMutationDiffInDrawer();
          const p = el.dataset.relPath;
          const cid = el.dataset.caseId;
          const kind = el.dataset.docKind;
          if (p) {
            wb.sourceReturnBreadcrumb = null;
            void callIpc("open_markdown_file", { rel_path: p });
            expandRightDrawer(kind === "source" ? { view: "doc" } : {});
          }
          if (cid && kind !== "source") {
            centerCameraOnTerritory(cid);
          }
        };

        // Item 1: Instant floating hover tooltip showing full untruncated document title & stats
        el.onmouseenter = () => {
          const title = el.dataset.docTitle ?? "";
          const scopedPath = el.dataset.scopedPath ?? el.dataset.relPath ?? "";
          const rawKind = el.dataset.docKind;
          const kind =
            rawKind === "principle"
              ? wb.currentLang === "zh"
                ? "复盘原则"
                : "PRINCIPLES"
              : rawKind === "source"
                ? wb.currentLang === "zh"
                  ? "来源随写"
                  : "SOURCE NOTE"
                : wb.currentLang === "zh"
                  ? "核心文档"
                  : "DOCUMENT";
          const stats = el.dataset.nodeStats ?? "";
          showSidebarHoverTooltip(el, {
            badge: kind,
            rightMeta: scopedPath,
            title,
            subMeta: stats,
          });
        };
        el.onmouseleave = () => {
          hideSidebarHoverTooltip();
        };
      });
    }
  }

  const tabTitleEl = document.getElementById("active-tab-filename");
  if (tabTitleEl) {
    const docHumanTitle = formatDocHumanTitle(wb.SNAP.active_file_path);
    const fullScopedPath = `${wb.SNAP.active_project_id}/${wb.SNAP.active_file_path}`;
    tabTitleEl.textContent = docHumanTitle
      ? `${docHumanTitle} · ${wb.SNAP.active_file_path}`
      : fullScopedPath;
    tabTitleEl.title = fullScopedPath;
  }

  if (wb.SNAP.active_file_path && typeof wb.SNAP.active_file_content === "string") {
    wb.fileContentByRelPathCache.set(wb.SNAP.active_file_path, wb.SNAP.active_file_content);
  }

  if (
    wb.editorView &&
    (wb.SNAP.active_file_path !== lastLoadedFilePath ||
      wb.SNAP.active_file_content !== wb.lastLoadedFullContent)
  ) {
    const prevFilePath = lastLoadedFilePath;
    const prevBodyLines = wb.editorView.state.doc.toString().split("\n");
    lastLoadedFilePath = wb.SNAP.active_file_path;
    wb.lastLoadedFullContent = wb.SNAP.active_file_content;

    const cleanBody = renderObsidianPropertiesPanel(wb.SNAP.active_file_content);
    const nextBodyLines = cleanBody.split("\n");

    const addedLineNums: number[] = [];
    if (prevFilePath === wb.SNAP.active_file_path) {
      nextBodyLines.forEach((lineText, idx) => {
        if (!prevBodyLines.includes(lineText) && lineText.trim().startsWith("- [")) {
          addedLineNums.push(idx + 1);
        }
      });
    }

    wb.isApplyingRemoteDoc = true;
    wb.editorView.dispatch({
      changes: {
        from: 0,
        to: wb.editorView.state.doc.length,
        insert: cleanBody,
      },
      effects:
        addedLineNums.length > 0 ? [setNewlyWovenLinesEffect.of(addedLineNums)] : [],
    });
    wb.isApplyingRemoteDoc = false;
  }

  const entityCountPill = document.getElementById("sidebar-entity-count-pill");
  if (entityCountPill) {
    entityCountPill.textContent = String(wb.SNAP.entity_names.length);
  }

  const clearEntityBtn = document.getElementById("clear-entity-filter-btn");
  if (clearEntityBtn) {
    clearEntityBtn.style.display = wb.SNAP.highlighted_entity ? "inline-flex" : "none";
    clearEntityBtn.textContent = wb.currentLang === "zh" ? "全部实体" : "All";
    clearEntityBtn.onclick = (ev) => {
      ev.stopPropagation();
      void callIpc("highlight_entity_thread", { entity_name: null });
      showToast("All Entities", "ENTITY");
    };
  }

  const entityContainer = document.getElementById("sidebar-entity-list");
  if (entityContainer) {
    const nextEntitySig = `${wb.currentLang}|${wb.SNAP.highlighted_entity ?? ""}|${wb.SNAP.entity_names
      .map((name) => {
        const refNodes = wb.SNAP!.scene.nodes.filter(
          (n) => n.branch_id === "main" && n.content.includes(name),
        );
        const activeCnt = refNodes.filter((n) => n.status === "active").length;
        const falsifiedCnt = refNodes.filter((n) => n.status === "falsified").length;
        return `${name}:${refNodes.length}:${activeCnt}:${falsifiedCnt}`;
      })
      .join(",")}`;
    if (nextEntitySig !== lastRenderedEntityListHtml) {
      lastRenderedEntityListHtml = nextEntitySig;
      entityContainer.innerHTML = wb.SNAP.entity_names
        .map((name) => {
          const active = wb.SNAP?.highlighted_entity === name;
          const refNodes = wb.SNAP!.scene.nodes.filter(
            (n) => n.branch_id === "main" && n.content.includes(name),
          );
          const refCount = Math.max(1, refNodes.length);
          const activeCnt = refNodes.filter((n) => n.status === "active").length;
          const falsifiedCnt = refNodes.filter((n) => n.status === "falsified").length;
          const caseSet = new Set(refNodes.map((n) => n.case_id));
          const subText =
            wb.currentLang === "zh"
              ? `${Math.max(1, caseSet.size)} 篇文档 · ${activeCnt} 有效${falsifiedCnt > 0 ? ` · ${falsifiedCnt} 已失效` : ""}`
              : `${Math.max(1, caseSet.size)} Docs · ${activeCnt} Active${falsifiedCnt > 0 ? ` · ${falsifiedCnt} Falsified` : ""}`;
          return `<button class="entity-chip ${active ? "active" : ""}" title="@${escapeHtml(name)} (${refCount} nodes)" data-entity="${escapeHtml(name)}" data-ref-count="${refCount}">
            <div class="entity-chip-top">
              <span class="entity-chip-name">${renderEntityGazeAvatarHtml(name, 20)}<span>@${escapeHtml(name)}</span></span>
              <span class="entity-chip-count">${refCount}</span>
            </div>
            <div class="entity-chip-sub">${escapeHtml(subText)}</div>
          </button>`;
        })
        .join("");
      entityContainer.querySelectorAll<HTMLElement>(".entity-chip").forEach((btn) => {
        btn.onclick = () => {
          hideSidebarHoverTooltip();
          const name = btn.dataset.entity ?? "";
          const next = wb.SNAP?.highlighted_entity === name ? null : name;
          void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
            if (next) {
              focusEntityThreadOnCanvas(next);
            }
          });
          showToast(next ? `@${name}` : "All Entities", "ENTITY");
        };
        btn.onmouseenter = () => {
          const name = btn.dataset.entity ?? "";
          const cnt = btn.dataset.refCount ?? "1";
          showSidebarHoverTooltip(btn, {
            badge: wb.currentLang === "zh" ? "关联实体" : "ENTITY THREAD",
            rightMeta: wb.currentLang === "zh" ? `${cnt} 节点` : `${cnt} Nodes`,
            title: `@${name}`,
            subMeta:
              wb.currentLang === "zh"
                ? `点击高亮 @${name} 关联的全部跨文档节点`
                : `Click to filter all nodes involving @${name}`,
          });
        };
        btn.onmouseleave = () => {
          hideSidebarHoverTooltip();
        };
      });
    }
  }

  const graphPaneEl = document.getElementById("ks-graph-pane");
  if (graphPaneEl) {
    graphPaneEl.setAttribute("data-canvas-scope", wb.canvasScope);
  }
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.classList.toggle("active", wb.canvasScope === "file");
    scopeToggleBtn.setAttribute("data-canvas-scope", wb.canvasScope);
    const labelSpan = document.getElementById("scope-toggle-label");
    if (labelSpan) {
      const i18nKey = wb.canvasScope === "file" ? "canvas.currentDoc" : "canvas.allDocs";
      labelSpan.setAttribute("data-i18n", i18nKey);
      labelSpan.textContent = t(i18nKey);
    }
    const countSpan = scopeToggleBtn.querySelector(".scope-doc-count");
    if (countSpan) {
      const totalDocs = wb.SNAP.vault_files.length;
      countSpan.textContent = wb.canvasScope === "file" ? `1/${totalDocs}` : `${totalDocs}`;
    }
  }

  updateLegendHintText();

  const telemetryEl = document.getElementById("wgpu-telemetry-bar");
  if (telemetryEl) {
    const f = wb.SNAP.latest_frame;
    const restoredBadge =
      f.restored_falsified_nodes_at_scrubber > 0
        ? ` · <span class="restored-pill">+${f.restored_falsified_nodes_at_scrubber}</span>`
        : "";
    const worldTitle = escapeHtml(getCanvasTheme(wb.SNAP.active_theme_id).id.toUpperCase());
    const algoBadge = getLayoutShortBadge(wb.activeLayoutAlgo);
    const modeTag =
      wb.activeViewMode === "3d"
        ? `2.5D SANDBOX // ${worldTitle} · ${algoBadge}`
        : `2D WORKFLOW // ${worldTitle} · ${algoBadge}`;
    telemetryEl.innerHTML = `
      <span class="telemetry-chip">${Icons.layers} <strong>${modeTag}</strong></span>
      <span class="telemetry-chip">${wb.SNAP.vault_files.length} Docs · ${f.active_visible_nodes_at_scrubber}/${f.node_count} Nodes · ${f.edge_count} Edges${restoredBadge}</span>
    `;
  }

  renderAeonTimelineRuler(wb.SNAP.scrubber_timestamp);
  renderWhatIfBottomDock();
  renderProjectOverviewDrawer();

  // Dedicated Mutation History List in `[data-tab-panel="mutations"]`
  const mutCountPill = document.getElementById("sidebar-mutation-count-pill");
  const mutLatestLabel = document.getElementById("sidebar-mutation-latest-label");
  const mutList = document.getElementById("sidebar-mutation-list");

  const recentMuts = wb.SNAP.overview.recent_mutations ?? [];
  if (
    wb.activeDiffMutationId &&
    !recentMuts.some((m) => m.mutation_id === wb.activeDiffMutationId)
  ) {
    closeMutationDiffInDrawer();
  }
  if (mutCountPill) {
    mutCountPill.textContent = String(recentMuts.length);
  }
  if (mutLatestLabel) {
    mutLatestLabel.textContent =
      recentMuts.length > 0 ? recentMuts[0].source_channel : t("sidebar.ready");
  }

  if (mutList) {
    const diffHintLabel = wb.currentLang === "zh" ? "点击对比 Diff" : "View Diff";
    const nextMutListHtml = recentMuts
      .map((m) => {
        const opMeta = classifyMutationOperation(m, wb.currentLang);
        const humanSummary = formatMutationHumanSummary(m.summary, wb.currentLang);
        const docTitle = formatDocHumanTitle(m.file_path);
        const fileDisplay =
          docTitle && docTitle !== m.file_path ? `${docTitle} (${m.file_path})` : m.file_path;
        const timeDisplay = formatMutationDateTime(m.created_at);
        return `<li class="mutation-card ${m.mutation_id === wb.activeDiffMutationId ? "active-diff" : ""}" data-mut-id="${escapeHtml(m.mutation_id)}" data-mut-op="${escapeHtml(opMeta.kind)}">
          <div class="mut-summary-row">
            <span class="mut-op-icon" title="${escapeHtml(opMeta.label)}" aria-label="${escapeHtml(opMeta.label)}">${opMeta.icon}</span>
            <div class="mut-summary" title="${escapeHtml(m.summary)}">${escapeHtml(humanSummary)}</div>
          </div>
          <div class="mut-file-line">
            <span class="mut-file-name" title="${escapeHtml(m.file_path)}">${escapeHtml(fileDisplay)}</span>
            <span class="mut-diff-hint">${Icons.code}<span>${escapeHtml(diffHintLabel)}</span></span>
          </div>
          <div class="mut-meta">
            <div class="mut-meta-info">
              ${timeDisplay ? `<time class="mut-time" datetime="${escapeHtml(m.created_at)}" title="${escapeHtml(timeDisplay)}">${escapeHtml(timeDisplay)}</time>` : ""}
              <span class="mut-channel" title="${escapeHtml(m.source_channel)}">${escapeHtml(m.source_channel)}</span>
            </div>
            <button type="button" class="mut-undo-btn" data-mut-id="${escapeHtml(m.mutation_id)}">${Icons.undo} ${escapeHtml(t("top.undo"))}</button>
          </div>
        </li>`;
      })
      .join("");
    if (nextMutListHtml !== lastRenderedMutationListHtml) {
      lastRenderedMutationListHtml = nextMutListHtml;
      mutList.innerHTML = nextMutListHtml;
      mutList.querySelectorAll<HTMLElement>(".mutation-card").forEach((card) => {
        card.onclick = (ev) => {
          if ((ev.target as HTMLElement | null)?.closest(".mut-undo-btn")) return;
          const mutId = card.dataset.mutId;
          if (mutId) {
            void openMutationDiffInDrawer(mutId);
          }
        };
      });
      mutList.querySelectorAll<HTMLElement>(".mut-undo-btn").forEach((btn) => {
        btn.onclick = (ev) => {
          ev.stopPropagation();
          const mutId = btn.dataset.mutId;
          requestUndoMutationWithConfirm({
            mutationId: mutId,
            onConfirm: async () => {
              if (mutId && mutId === wb.activeDiffMutationId) {
                closeMutationDiffInDrawer();
              }
              await callIpc("undo_last_mutation", { mutation_id: mutId });
              renderWhatIfBottomDock(true);
              showToast(t("top.undo"), "UNDO");
            },
          });
        };
      });
    }
  }

  detectExternalAgentMutationAndFollow();
  renderJumpReturnBar();
  syncSystemTrayAndLightweightUi();
  syncAgentWorkbenchUi();
  wb.pluginHost?.syncDynamicDomSlots();
  wb.pluginHost?.refreshActiveDynamicPanels();
}

function syncAgentWorkbenchUi() {
  syncAgentProjectScope();
  syncByokSettingsAndRuntimeUi();
  if (wb.rightPanelView === "agent") {
    renderAgentPanel();
  }
}

/** Everything a freshly applied snapshot triggers: viewport restore, HUD sync, plugin events. */
/** Toasts the first theme file that failed to load (once per catalog change); warnings stay in the snapshot. */
function reportCanvasThemeLoadErrors() {
  const errors = getCanvasThemeDiagnostics().filter((diagnostic) => diagnostic.level === "error");
  if (errors.length === 0) return;
  const [first] = errors;
  const more = errors.length > 1 ? ` (+${errors.length - 1})` : "";
  showToast(`${tf("theme.loadError", { id: first.theme_id, message: first.message })}${more}`, "THEME");
}

export function applySnapshotToWorkspace(data: RuntimeSnapshot, command: string): void {
  if (data.active_project_id && wb.lastRestoredViewportProjectId !== data.active_project_id) {
    restoreOrFitProjectCanvasViewport(data.active_project_id);
  }
  if (applyCanvasThemeCatalog(data.canvas_theme_catalog)) {
    reportCanvasThemeLoadErrors();
  }
  syncWorkspaceUi();
  if (command === "set_scrubber_timestamp") {
    wb.pluginHost?.emitTemporalChange(data.scrubber_timestamp ?? "LIVE");
  }
  wb.pluginHost?.emitGraphChange(data);
  scheduleInactiveViewDimensionPrewarm();
}
