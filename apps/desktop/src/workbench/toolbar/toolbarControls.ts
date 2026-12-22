import { restoreCanvasViewportForProject, revealOnCanvas } from "../canvasView/reveal.ts";
import { activateCanvasView, restoreCanvasViewForProject } from "../canvasView/viewHost.ts";
import { hasCustomDraggedPositionsForActiveLayout } from "../canvas/customPositions.ts";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
import { pruneOutOfScopeCanvasSelection } from "../canvas/selection.ts";
import { saveCanvasViewportStateToStorage } from "../canvas/viewport.ts";
import { resolveCurrentActiveCanvasDoc } from "../core/canvasScope.ts";
import { showToast } from "../core/dom.ts";
import { toggleCanvasDocScope } from "../core/hudModels.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { isImeKey } from "../core/keyboard.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import {
  type CanvasDocScopeMode,
  type CanvasSpaceMode,
  isLayoutSpacingPreset,
  type LayoutAlgorithmId,
  type ViewPresetId,
} from "../core/types.ts";
import { stopTimelinePlayback } from "../dock/timeline.ts";
import { setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import { openRelocateProjectModal, switchToRegisteredProject } from "../project/createProjectModal.ts";
import { setOptimisticActiveFilePath } from "../sidebar/sidebarStore.ts";
import { syncWorkspaceUi } from "../workspaceSync.ts";
import { refreshAllCustomSelects } from "./customSelect.ts";
import {
  getLayoutDisplayLabel,
  resetScopeDocSearchQuery,
  setScopeDocSearchQuery,
} from "./toolbarUi.ts";
import {
  applyViewPreset,
  applyViewSpaceMode,
  applyVisualTheme,
  cycleSpatialLayoutAlgorithm,
  cycleViewPresetOrMode,
  cycleVisualTheme,
  setLayoutSpacingPreset,
  setSpatialLayoutAlgorithm,
} from "./viewControls.ts";

export function wireToolbarControls(): void {
  // Item 1 (New): Unified Layout Switch Button (Hover opens Droplist, Click directly cycles Layout)
  const layoutCycleBtn = document.getElementById("layout-cycle-btn");
  if (layoutCycleBtn) {
    layoutCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleSpatialLayoutAlgorithm();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#layout-droplist-menu [data-layout-opt]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const algo = btn.getAttribute("data-layout-opt") as LayoutAlgorithmId | null;
        if (algo) {
          if (algo === wb.activeLayoutAlgo && hasCustomDraggedPositionsForActiveLayout()) {
            openActionConfirmModal({
              actionKey: `reset-layout-pos::${algo}`,
              tone: "warning",
              title: t("confirm.resetLayoutPosTitle"),
              description: t("confirm.resetLayoutPosDesc"),
              targetBadge: getLayoutDisplayLabel(algo),
              confirmLabel: t("confirm.resetLayoutPosConfirmBtn"),
              onConfirm: () => {
                setSpatialLayoutAlgorithm(algo, true);
              },
            });
            return;
          }
          setSpatialLayoutAlgorithm(algo, true);
        }
      };
    });
  document
    .querySelectorAll<HTMLButtonElement>("#layout-droplist-menu [data-layout-spacing]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const preset = btn.getAttribute("data-layout-spacing");
        if (isLayoutSpacingPreset(preset)) {
          setLayoutSpacingPreset(preset, true);
        }
      };
    });

  // Item 1 (New): Unified 2D / 2.5D / 3D Space & Camera Angle Switcher
  const viewModeCycleBtn = document.getElementById("view-mode-cycle-btn");
  if (viewModeCycleBtn) {
    viewModeCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleViewPresetOrMode();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#view-mode-droplist-menu [data-view-space]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const space = btn.getAttribute("data-view-space") as CanvasSpaceMode | null;
        if (space === "2d" || space === "2.5d" || space === "3d") {
          applyViewSpaceMode(space, true);
        }
      };
    });
  document
    .querySelectorAll<HTMLButtonElement>("#view-mode-droplist-menu [data-view-preset]:not([data-view-space])")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const preset = btn.getAttribute("data-view-preset") as ViewPresetId | null;
        if (preset) {
          applyViewPreset(preset, true);
        }
      };
    });
  // Delegated: plugin `canvas.view` rows in `#view-mode-droplist-plugins` are added at runtime.
  const viewModeMenu = document.getElementById("view-mode-droplist-menu");
  if (viewModeMenu) {
    viewModeMenu.onclick = (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-canvas-view]");
      const viewId = btn?.getAttribute("data-canvas-view");
      if (!viewId) return;
      ev.stopPropagation();
      activateCanvasView(viewId, { persist: true, announce: true });
    };
  }

  // External Canvas Theme Style Switcher Button (`#theme-dropdown-wrap` on canvas toolbar)
  const themeCycleBtn = document.getElementById("theme-cycle-btn");
  if (themeCycleBtn) {
    themeCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleVisualTheme();
    };
  }
  // Delegated: vault theme rows in `#theme-droplist-custom` are added at runtime.
  const themeMenu = document.getElementById("theme-droplist-menu");
  if (themeMenu) {
    themeMenu.onclick = (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-theme-opt]");
      const nextTheme = btn?.getAttribute("data-theme-opt");
      if (!nextTheme) return;
      ev.stopPropagation();
      applyVisualTheme(nextTheme, true);
    };
  }


  // Unified 2-Tab Stage Mode Toggle (Canvas | Chat)
  const stageBtnCanvas = document.getElementById("stage-toggle-canvas");
  const stageBtnAgent = document.getElementById("stage-toggle-agent");
  if (stageBtnCanvas) {
    stageBtnCanvas.onclick = () => {
      setStageMode("canvas");
    };
  }
  if (stageBtnAgent) {
    stageBtnAgent.onclick = () => {
      setRightPanelView("agent");
      setStageMode("preview");
    };
  }

  // Project Switcher & Missing-Path Relocate Guard
  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect) {
    projSelect.onchange = async () => {
      const pid = projSelect.value;
      if (!pid) return;
      const targetProj = wb.SNAP?.projects.find((p) => p.project_id === pid);
      if (targetProj?.path_missing) {
        projSelect.value = wb.SNAP?.active_project_id || "";
        refreshAllCustomSelects();
        openRelocateProjectModal(pid);
        return;
      }
      const prevProjId = wb.SNAP?.active_project_id;
      if (prevProjId) {
        saveCanvasViewportStateToStorage(prevProjId);
      }
      stopTimelinePlayback();
      if (!(await switchToRegisteredProject(pid))) {
        projSelect.value = wb.SNAP?.active_project_id || "";
        refreshAllCustomSelects();
        return;
      }
      wb.showAllWhatIfBranches = false;
      restoreCanvasViewportForProject(pid);
      restoreCanvasViewForProject(pid);
      const proj = wb.SNAP?.projects.find((p) => p.project_id === pid);
      showToast(proj?.name ?? pid, "PROJECT");
    };
  }
}

export function applyCanvasDocScope(nextScope: CanvasDocScopeMode): void {
  wb.canvasScope = nextScope;
  if (wb.canvasScope === "file") {
    wb.hoveredNodeId = null;
    wb.hoveredTerritoryId = null;
    wb.hoveredTerritoryHeaderId = null;
    wb.hoveredEdgeBundleKey = null;
    pruneOutOfScopeCanvasSelection();
  }
  if (typeof document !== "undefined") {
    document.getElementById("ks-graph-pane")?.setAttribute("data-canvas-scope", wb.canvasScope);
  }
  saveCanvasViewportStateToStorage();
  wakeCanvasFrameLoop();
  syncWorkspaceUi();
  revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.38 });
  const activeEntry = resolveCurrentActiveCanvasDoc(wb.SNAP).activeEntry;
  const toastLabel =
    wb.canvasScope === "file"
      ? activeEntry?.title?.trim()
        ? `${t("canvas.currentDoc")} · ${activeEntry.title.trim()}`
        : t("canvas.currentDoc")
      : t("canvas.allDocs");
  showToast(toastLabel, "SCOPE");
}

export async function focusCanvasScopeDocument(relPath: string, caseId?: string): Promise<void> {
  const cleanRel = relPath.trim();
  if (!cleanRel) return;
  const wrapEl = typeof document !== "undefined" ? document.getElementById("scope-dropdown-wrap") : null;
  const searchInput =
    typeof document !== "undefined"
      ? (document.getElementById("scope-doc-search-input") as HTMLInputElement | null)
      : null;
  searchInput?.blur();
  wrapEl?.classList.remove("search-focused");
  resetScopeDocSearchQuery();

  wb.canvasScope = "file";
  wb.lastActiveCanvasDocRelPath = cleanRel;
  wb.sourceReturnBreadcrumb = null;
  wb.hoveredNodeId = null;
  wb.hoveredTerritoryId = null;
  wb.hoveredTerritoryHeaderId = null;
  wb.hoveredEdgeBundleKey = null;

  if (wb.SNAP?.active_file_path !== cleanRel) {
    setOptimisticActiveFilePath(cleanRel);
    await callIpc("open_markdown_file", { rel_path: cleanRel });
  }
  pruneOutOfScopeCanvasSelection();
  if (typeof document !== "undefined") {
    document.getElementById("ks-graph-pane")?.setAttribute("data-canvas-scope", "file");
  }
  saveCanvasViewportStateToStorage();
  wakeCanvasFrameLoop();
  syncWorkspaceUi();

  const matchedDoc = wb.SNAP?.vault_files.find((f) => f.rel_path === cleanRel);
  const targetCaseId = caseId || matchedDoc?.id;
  revealOnCanvas(
    targetCaseId
      ? { kind: "territory", caseId: targetCaseId, widenScope: false }
      : { kind: "fit", resetOrbit: false },
    { motionEnergy: 0.42 },
  );
  const title = matchedDoc?.title?.trim() || targetCaseId || t("canvas.currentDoc");
  showToast(`${t("canvas.currentDoc")} · ${title}`, "SCOPE");
}

export function wireCanvasDocScopeToggle(): void {
  // Canvas Scope Toggle + Hover Droplist Select (`画布文档` ⇄ `当前文档` + scalable direct doc switcher)
  const scopeToggleBtn = document.getElementById("scope-toggle-btn");
  if (scopeToggleBtn) {
    scopeToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      applyCanvasDocScope(toggleCanvasDocScope(wb.canvasScope));
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#scope-droplist-menu [data-scope-opt]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const opt = btn.getAttribute("data-scope-opt");
        if (opt === "project" || opt === "file") {
          applyCanvasDocScope(opt);
        }
      };
    });

  const scopeWrapEl = document.getElementById("scope-dropdown-wrap");
  const scopeMenuEl = document.getElementById("scope-droplist-menu");
  if (scopeMenuEl) {
    scopeMenuEl.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest("#scope-doc-search-clear")) {
        ev.stopPropagation();
        resetScopeDocSearchQuery();
        (document.getElementById("scope-doc-search-input") as HTMLInputElement | null)?.focus();
        return;
      }
      if (target?.closest("#scope-doc-search-input")) {
        ev.stopPropagation();
        return;
      }
      const docBtn = target?.closest<HTMLElement>("[data-scope-doc-path]");
      const relPath = docBtn?.getAttribute("data-scope-doc-path");
      if (relPath) {
        ev.stopPropagation();
        const docId = docBtn?.getAttribute("data-scope-doc-id") ?? undefined;
        void focusCanvasScopeDocument(relPath, docId);
      }
    });

    scopeMenuEl.addEventListener("input", (ev) => {
      const target = ev.target as HTMLInputElement | null;
      if (target?.id === "scope-doc-search-input") {
        setScopeDocSearchQuery(target.value);
      }
    });

    scopeMenuEl.addEventListener("focusin", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.id === "scope-doc-search-input") {
        scopeWrapEl?.classList.add("search-focused");
      }
    });

    scopeMenuEl.addEventListener("focusout", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.id === "scope-doc-search-input") {
        const related = (ev as FocusEvent).relatedTarget as Node | null;
        if (!related || !scopeWrapEl?.contains(related)) {
          scopeWrapEl?.classList.remove("search-focused");
        }
      }
    });

    scopeMenuEl.addEventListener("keydown", (ev) => {
      const target = ev.target as HTMLInputElement | null;
      if (target?.id !== "scope-doc-search-input" || isImeKey(ev)) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        if (target.value) {
          resetScopeDocSearchQuery();
        } else {
          target.blur();
          scopeWrapEl?.classList.remove("search-focused");
        }
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        const firstDoc = scopeMenuEl.querySelector<HTMLElement>("[data-scope-doc-path]");
        const relPath = firstDoc?.getAttribute("data-scope-doc-path");
        if (relPath) {
          const docId = firstDoc?.getAttribute("data-scope-doc-id") ?? undefined;
          void focusCanvasScopeDocument(relPath, docId);
        }
      }
    });
  }

  if (scopeWrapEl) {
    scopeWrapEl.addEventListener("mouseleave", () => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.id !== "scope-doc-search-input") {
        scopeWrapEl.classList.remove("search-focused");
        resetScopeDocSearchQuery();
      }
    });
  }
}

export function wireCanvasControls(): void {
  // The zoom percentage doubles as the "reset view" control (no separate icon button).
  const zoomReadoutBtn = document.getElementById("canvas-zoom-label");
  if (zoomReadoutBtn) {
    zoomReadoutBtn.onclick = (ev) => {
      ev.stopPropagation();
      revealOnCanvas({ kind: "fit" });
    };
  }

  // Bottom-Right Canvas Help / Legend / Shortcuts Dialog (`#canvas-help-btn` & `#canvas-help-popover`)
  const canvasHelpBtn = document.getElementById("canvas-help-btn");
  const canvasHelpPopover = document.getElementById("canvas-help-popover");
  if (canvasHelpBtn && canvasHelpPopover) {
    canvasHelpBtn.onclick = (ev) => {
      ev.stopPropagation();
      const nextOpen = !canvasHelpPopover.classList.contains("open");
      canvasHelpPopover.classList.toggle("open", nextOpen);
      canvasHelpBtn.classList.toggle("active", nextOpen);
    };
    canvasHelpPopover.addEventListener("click", (ev) => {
      ev.stopPropagation();
    });
    window.addEventListener("click", () => {
      if (canvasHelpPopover.classList.contains("open")) {
        canvasHelpPopover.classList.remove("open");
        canvasHelpBtn.classList.remove("active");
      }
    });
  }
}

export function wireOpenCmdKButton(): void {
  const openCmdKBtn = document.getElementById("open-cmdk-btn");
  if (openCmdKBtn) {
    openCmdKBtn.onclick = () => {
      if (wb.activeStageMode === "preview" && wb.rightPanelView === "agent") {
        setStageMode("canvas");
      } else {
        setRightPanelView("agent");
        setStageMode("preview");
      }
    };
  }
}
