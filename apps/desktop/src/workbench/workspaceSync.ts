// Applies a snapshot to every HUD panel.
import {
  getActiveEditorDomainMode,
  getActiveEditorModeSchema,
  refreshDynamicTokensEffect,
  resolveNodeTypeLabel,
  setActiveEditorDomainMode,
  setActiveEditorModeSchema,
} from "../codemirrorKeystavePlugin.ts";
import { renderEntityGazeAvatarHtml } from "../entityAvatar.ts";
import { Icons } from "../icons.ts";
import { formatMutationDateTime } from "../lib/localDate.ts";
import { renderAgentLaunchpadDynamicUi, renderAgentPanel, syncAgentProjectScope } from "./agent/agentRender.ts";
import { detectExternalAgentMutationAndFollow, refreshAgentEnvironmentProbe } from "./agent/agentSkills.ts";
import { restoreCanvasViewportForProject, revealOnCanvas } from "./canvasView/reveal.ts";
import { restoreCanvasViewForProject } from "./canvasView/viewHost.ts";
import { hooks } from "./core/hooks.ts";
import {
  clearJumpReturnStack,
  pushJumpReturnPoint,
  renderJumpReturnBar,
  selectNodeOnCanvas,
} from "./canvas/canvasNavigation.ts";
import { scheduleInactiveViewDimensionPrewarm } from "./canvas/dimensionPrewarm.ts";
import {
  applyCanvasThemeCatalog,
  getCanvasThemeDiagnostics,
} from "./canvas/theme/themeRegistry.ts";
import {
  classifyMutationOperation,
  escapeHtml,
  fileBaseName,
  formatDocHumanTitle,
  formatMutationHumanSummary,
  hideSidebarHoverTooltip,
  showSidebarHoverTooltip,
  showToast,
} from "./core/dom.ts";
import { t, tf } from "./core/i18n.ts";
import { callIpc, revealInFileManager } from "./core/ipc.ts";
import { requestUndoMutationWithConfirm } from "./core/modals.ts";
import { wb } from "./core/state.ts";
import type { RuntimeSnapshot } from "./core/types.ts";
import { formatTimelineItemSummary, renderAeonTimelineRuler } from "./dock/timeline.ts";
import { renderWhatIfBottomDock } from "./dock/whatIfDock.ts";
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "./drawer/mutationDiff.ts";
import { activeProjectDisplayLabel, vaultPathLabel } from "./editor/createDocModel.ts";
import { setNewlyWovenLinesEffect } from "./editor/editorCore.ts";
import { syncEditorReadOnlyState } from "./editor/codeMirrorSetup.ts";
import { renderObsidianPropertiesPanel } from "./editor/propertiesPanel.ts";
import { renderProjectOverviewDrawer } from "./overview/projectOverview.ts";
import { openRelocateProjectModal } from "./project/createProjectModal.ts";
import { closeOpenTargetMenu, refreshAvailableOpenTargets } from "./project/projectExport.ts";
import { syncByokSettingsAndRuntimeUi } from "./settings/byokSettings.ts";
import { syncCanvasThemeSettings } from "./settings/themeSettings.ts";
import { syncModeLibrarySettings } from "./settings/modeLibrarySettings.ts";
import {
  buildSidebarChronicleGroups,
  extractSectionHeadingByNodeIdFromMarkdown,
  isSidebarFolderFilter,
  resolveVaultFileFolderTier,
  stepSidebarFolderFilter,
  toggleSidebarChronicleViewMode,
} from "./sidebar/fileTreeModel.ts";
import {
  saveSidebarStateToStorage,
  syncSidebarTreeStateForProject,
} from "./sidebar/leftSidebar.ts";
import {
  autoExpandActiveSourceAncestors,
  bindRenderedSidebarExplorerRows,
  collapseAllExplorerFolders,
  reconcileVaultFileListDom,
  renderSidebarExplorerHtml,
  syncActiveTreeItemInDom,
} from "./sidebar/sidebarExplorer.ts";
import { refreshAllCustomSelects } from "./toolbar/customSelect.ts";
import { syncUnifiedToolbarDropdownUi } from "./toolbar/toolbarUi.ts";
import { syncSystemTrayAndLightweightUi } from "./tray/systemTray.ts";

let lastLoadedFilePath = "";

let lastRenderedProjSelectHtml = "";
let lastRenderedVaultFileHeadHtml = "";
let lastRenderedVaultFileListHtml = "";
let lastRenderedEntityListHtml = "";
let lastRenderedMutationListHtml = "";
let lastTreeProjectId: string | null = null;
let lastTreeAutoExpandedFilePath = "";
let lastPluginPersistenceProjectId: string | null | undefined = undefined;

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

  const hasActiveProj = wb.SNAP.has_active_project !== false;
  const emptyOverlayEl = document.getElementById("ks-empty-workspace-overlay");
  if (emptyOverlayEl) {
    emptyOverlayEl.hidden = hasActiveProj;
    emptyOverlayEl.setAttribute("data-open", hasActiveProj ? "false" : "true");
    if (!hasActiveProj) {
      const missingWrapEl = document.getElementById("empty-workspace-missing-wrap");
      const missingListEl = document.getElementById("empty-workspace-missing-list");
      const missingProjs = (wb.SNAP.projects ?? []).filter((p) => p.path_missing);
      if (missingWrapEl) {
        missingWrapEl.hidden = missingProjs.length === 0;
      }
      if (missingListEl) {
        missingListEl.innerHTML = missingProjs
          .map(
            (p) =>
              `<div class="ks-empty-missing-row">
                <div class="ks-empty-missing-info">
                  <span class="ks-empty-missing-name">${escapeHtml(p.name)}</span>
                  <span class="ks-empty-missing-path">${escapeHtml(p.root_path || "")}</span>
                </div>
                <button type="button" class="ks-btn" data-relocate-proj="${escapeHtml(p.project_id)}">${escapeHtml(t("emptyWorkspace.relocateBtn"))}</button>
              </div>`,
          )
          .join("");
        missingListEl
          .querySelectorAll<HTMLButtonElement>("[data-relocate-proj]")
          .forEach((btn) => {
            btn.onclick = () => {
              const pid = btn.dataset.relocateProj;
              if (pid) openRelocateProjectModal(pid);
            };
          });
      }
    }
  }

  for (const btnId of [
    "new-source-btn",
    "top-reveal-project-btn",
    "top-open-target-menu-btn",
  ]) {
    const btn = document.getElementById(btnId) as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = !hasActiveProj;
    }
  }
  if (!hasActiveProj) {
    closeOpenTargetMenu();
  } else if ((wb.SNAP.active_project_root ?? null) !== wb.openTargetsProjectRoot) {
    wb.openTargetsProjectRoot = wb.SNAP.active_project_root ?? null;
    void refreshAvailableOpenTargets();
  }

  const activeProjEntry =
    wb.SNAP.projects?.find((p) => p.project_id === wb.SNAP?.active_project_id) ??
    (hasActiveProj ? wb.SNAP.projects?.[0] : undefined);
  const prevEditorMode = getActiveEditorDomainMode();
  const prevSchemaId = getActiveEditorModeSchema()?.id ?? "";
  const nextEditorMode =
    wb.SNAP.active_mode_schema?.id ?? activeProjEntry?.mode ?? "decision_os";
  if (wb.SNAP.active_mode_schema) {
    setActiveEditorModeSchema(wb.SNAP.active_mode_schema);
  } else {
    setActiveEditorDomainMode(nextEditorMode);
  }
  if (
    prevEditorMode !== nextEditorMode ||
    prevSchemaId !== (wb.SNAP.active_mode_schema?.id ?? "")
  ) {
    wb.editorView?.dispatch({
      effects: refreshDynamicTokensEffect.of(Date.now()),
    });
  }

  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect && wb.SNAP.projects) {
    const placeholderOpt = !hasActiveProj
      ? `<option value="" selected disabled>${escapeHtml(t("top.noActiveProject"))}</option>`
      : "";
    const projOpts = wb.SNAP.projects
      .map((p) => {
        const isSelected = hasActiveProj && p.project_id === wb.SNAP?.active_project_id;
        const label = p.path_missing
          ? `[${escapeHtml(t("top.projectPathMissingTag"))}] ${escapeHtml(p.name)}`
          : `${escapeHtml(p.name)} (${p.case_count})`;
        return `<option value="${escapeHtml(p.project_id)}" ${isSelected ? "selected" : ""}>${label}</option>`;
      })
      .join("");
    const nextProjHtml = placeholderOpt + projOpts;
    if (nextProjHtml !== lastRenderedProjSelectHtml) {
      lastRenderedProjSelectHtml = nextProjHtml;
      projSelect.innerHTML = nextProjHtml;
    }
  }

  const settingsLayoutSelect = document.getElementById(
    "settings-layout-select",
  ) as HTMLSelectElement | null;
  if (settingsLayoutSelect) {
    settingsLayoutSelect.value = wb.activeLayoutAlgo;
  }
  syncUnifiedToolbarDropdownUi();
  syncCanvasThemeSettings();
  syncModeLibrarySettings();
  refreshAllCustomSelects();

  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    const activeProjLabel = activeProjectDisplayLabel(wb.SNAP);
    const activeProjRoot =
      activeProjEntry?.root_path || wb.SNAP.active_project_root || "";
    const rootFolderLabel = hasActiveProj
      ? `${fileBaseName(activeProjRoot) || activeProjLabel}/`
      : t("top.noActiveProject");
    const activeProjId = hasActiveProj ? wb.SNAP.active_project_id || "" : "";
    const activeFilePath = wb.SNAP.active_file_path || "";
    if (activeProjId !== lastTreeProjectId) {
      lastTreeProjectId = activeProjId;
      lastTreeAutoExpandedFilePath = activeFilePath;
      syncSidebarTreeStateForProject(activeProjId);
    } else if (activeFilePath && activeFilePath !== lastTreeAutoExpandedFilePath) {
      lastTreeAutoExpandedFilePath = activeFilePath;
      const expandedAncestors = autoExpandActiveSourceAncestors(activeFilePath);
      const activeEntry = wb.SNAP.vault_files.find((f) => f.rel_path === activeFilePath);
      const activeTier = resolveVaultFileFolderTier(activeEntry?.kind ?? "", activeFilePath);
      const uncollapsedTier = wb.collapsedSidebarFolders.delete(activeTier);
      if (wb.activeSidebarFolderFilter !== "all" && wb.activeSidebarFolderFilter !== activeTier) {
        wb.activeSidebarFolderFilter = "all";
      }
      if (expandedAncestors || uncollapsedTier) {
        saveSidebarStateToStorage();
      }
    }

    const folderHintByTier = {
      cases: t("sidebar.groupCases"),
      principles: t("sidebar.groupPrinciples"),
      sources: t("sidebar.groupSources"),
    } as const;
    const activeFilter = wb.activeSidebarFolderFilter;
    const activeDocsViewMode = wb.activeSidebarDocsViewMode;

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
    const collapseAllBtnHtml =
      activeDocsViewMode === "files" && hasActiveProj
        ? `<button type="button" class="tree-inline-action-btn tree-collapse-all-btn" id="tree-collapse-all-btn" title="${escapeHtml(t("tree.collapseAll"))}" aria-label="${escapeHtml(t("tree.collapseAll"))}">${Icons.collapseAll}</button>`
        : "";
    const headHtmlParts: string[] = [
      `<div class="tree-vault-root" data-project-root="${escapeHtml(activeProjRoot || activeProjLabel)}" title="${escapeHtml(activeProjRoot || activeProjLabel)}">
        <span class="tree-vault-root-left">
          <span class="tree-vault-root-icon">${Icons.folder}</span>
          <span class="tree-vault-root-path">${escapeHtml(rootFolderLabel)}</span>
        </span>
        <span class="tree-vault-root-right">
          ${collapseAllBtnHtml}
          <span class="tree-vault-root-badge" id="sidebar-doc-count-pill">${wb.SNAP.vault_files.length}</span>
        </span>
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
      groupsHtml.push(renderSidebarExplorerHtml());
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
            const rawLabel = resolveNodeTypeLabel(
              item.nodeKind,
              activeProjMode,
              wb.currentLang,
            );
            const typeLabel = wb.currentLang === "zh" ? rawLabel : rawLabel.toUpperCase();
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
        const vaultRootEl = fileListHeadEl.querySelector<HTMLElement>(".tree-vault-root");
        if (vaultRootEl) {
          vaultRootEl.ondblclick = (ev) => {
            if ((ev.target as HTMLElement | null)?.closest("button")) return;
            if (hasActiveProj) {
              void revealInFileManager();
            }
          };
        }
        const collapseAllBtn = fileListHeadEl.querySelector<HTMLButtonElement>(
          "#tree-collapse-all-btn",
        );
        if (collapseAllBtn) {
          collapseAllBtn.onclick = (ev) => {
            ev.stopPropagation();
            collapseAllExplorerFolders();
          };
        }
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
      reconcileVaultFileListDom(fileListEl, nextVaultFilesHtml);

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
            revealOnCanvas({ kind: "node", nodeId: cleanId });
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

      if (activeDocsViewMode === "files") {
        bindRenderedSidebarExplorerRows(fileListEl);
      }
    } else if (activeDocsViewMode === "files") {
      syncActiveTreeItemInDom(fileListEl, wb.SNAP.active_file_path);
    }
  }

  const tabTitleEl = document.getElementById("active-tab-filename");
  if (tabTitleEl) {
    const docHumanTitle = formatDocHumanTitle(wb.SNAP.active_file_path);
    const fullScopedPath = vaultPathLabel(
      activeProjectDisplayLabel(wb.SNAP),
      wb.SNAP.active_file_path,
    );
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
  syncEditorReadOnlyState();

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
    const nextEntitySig = `${wb.currentLang}|${wb.SNAP.entity_names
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
          entityContainer.querySelectorAll<HTMLElement>(".entity-chip").forEach((chipEl) => {
            chipEl.classList.toggle("active", Boolean(next) && chipEl.dataset.entity === next);
          });
          void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
            if (next) {
              revealOnCanvas({ kind: "entity", entity: next });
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
    } else {
      const highlighted = wb.SNAP.highlighted_entity ?? "";
      entityContainer.querySelectorAll<HTMLElement>(".entity-chip").forEach((chipEl) => {
        chipEl.classList.toggle("active", Boolean(highlighted) && chipEl.dataset.entity === highlighted);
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
  hooks.syncCanvasViewState();
}

function syncAgentWorkbenchUi() {
  syncAgentProjectScope();
  syncByokSettingsAndRuntimeUi();
  if (wb.SNAP) {
    const nextRoot = wb.SNAP.has_active_project === false ? null : (wb.SNAP.active_project_root ?? "");
    if (nextRoot !== wb.agentEnvProbeProjectRoot) {
      wb.selectedOnboardingSources.clear();
      void refreshAgentEnvironmentProbe();
    }
  }
  renderAgentLaunchpadDynamicUi();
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
  const nextPersistenceProjectId =
    data.has_active_project === false ? null : (data.active_project_id || null);
  if (nextPersistenceProjectId !== lastPluginPersistenceProjectId) {
    lastPluginPersistenceProjectId = nextPersistenceProjectId;
    void wb.pluginHost?.switchPersistenceProject(nextPersistenceProjectId);
  }
  if (data.active_project_id && wb.lastRestoredViewportProjectId !== data.active_project_id) {
    clearJumpReturnStack();
    restoreCanvasViewportForProject(data.active_project_id);
  }
  if (data.active_project_id && wb.lastRestoredCanvasViewProjectId !== data.active_project_id) {
    restoreCanvasViewForProject(data.active_project_id);
  }
  if (applyCanvasThemeCatalog(data.canvas_theme_catalog)) {
    reportCanvasThemeLoadErrors();
  }
  syncWorkspaceUi();
  if (command === "set_scrubber_timestamp") {
    wb.pluginHost?.emitTemporalChange(data.scrubber_timestamp ?? "LIVE");
  }
  wb.pluginHost?.emitGraphChange(data);
  hooks.syncCanvasViewState();
  scheduleInactiveViewDimensionPrewarm();
}
