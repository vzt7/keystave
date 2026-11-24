import { setAgentSubView } from "../agent/agentSkills.ts";
import { restoreCanvasViewportForProject, revealOnCanvas } from "../canvasView/reveal.ts";
import { activateCanvasView, restoreCanvasViewForProject } from "../canvasView/viewHost.ts";
import { hasCustomDraggedPositionsForActiveLayout } from "../canvas/customPositions.ts";
import { saveCanvasViewportStateToStorage } from "../canvas/viewport.ts";
import { showToast } from "../core/dom.ts";
import { toggleCanvasDocScope } from "../core/hudModels.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { openActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type {
  CanvasDocScopeMode,
  EdgeIntensityMode,
  LayoutAlgorithmId,
  TerritoryPaddingMode,
  ViewPresetId,
} from "../core/types.ts";
import { stopTimelinePlayback } from "../dock/timeline.ts";
import { setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import { openRelocateProjectModal } from "../project/createProjectModal.ts";
import { syncWorkspaceUi } from "../workspaceSync.ts";
import { refreshAllCustomSelects } from "./customSelect.ts";
import { getLayoutDisplayLabel } from "./toolbarUi.ts";
import {
  applyViewPreset,
  applyVisualTheme,
  cycleSpatialLayoutAlgorithm,
  cycleViewPresetOrMode,
  cycleVisualTheme,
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

  // Settings Modal Layout Select
  const settingsLayoutSelect = document.getElementById(
    "settings-layout-select",
  ) as HTMLSelectElement | null;
  if (settingsLayoutSelect) {
    settingsLayoutSelect.onchange = () => {
      setSpatialLayoutAlgorithm(settingsLayoutSelect.value as LayoutAlgorithmId, true);
    };
  }

  // Item 1 (New): Unified 2D/3D/Viewport Switch Button (Hover opens Droplist, Click directly switches)
  const viewModeCycleBtn = document.getElementById("view-mode-cycle-btn");
  if (viewModeCycleBtn) {
    viewModeCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleViewPresetOrMode();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#view-mode-droplist-menu [data-view-preset]")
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


  // Edge & Particle Anti-Fatigue Mode + 3D Territory Padding in Settings Modal
  const edgeIntensitySelect = document.getElementById(
    "settings-edge-intensity-select",
  ) as HTMLSelectElement | null;
  if (edgeIntensitySelect) {
    edgeIntensitySelect.onchange = () => {
      wb.activeEdgeIntensity = edgeIntensitySelect.value as EdgeIntensityMode;
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.55);
      showToast(
        edgeIntensitySelect.options[edgeIntensitySelect.selectedIndex]?.text ?? wb.activeEdgeIntensity,
        "EDGES",
      );
    };
  }

  const paddingSelect = document.getElementById(
    "settings-territory-padding-select",
  ) as HTMLSelectElement | null;
  if (paddingSelect) {
    paddingSelect.onchange = () => {
      wb.activeTerritoryPadding = paddingSelect.value as TerritoryPaddingMode;
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.45);
      showToast(
        paddingSelect.options[paddingSelect.selectedIndex]?.text ?? wb.activeTerritoryPadding,
        "PADDING",
      );
    };
  }

  // Unified 3-Tab Stage Mode Toggle (Canvas | Chat | Docs)
  const stageBtnCanvas = document.getElementById("stage-toggle-canvas");
  const stageBtnAgent = document.getElementById("stage-toggle-agent");
  const stageBtnPreview = document.getElementById("stage-toggle-preview");
  if (stageBtnCanvas) {
    stageBtnCanvas.onclick = () => {
      setStageMode("canvas");
    };
  }
  if (stageBtnAgent) {
    stageBtnAgent.onclick = () => {
      setRightPanelView("agent");
      setStageMode("preview");
      setAgentSubView("chat");
    };
  }
  if (stageBtnPreview) {
    stageBtnPreview.onclick = () => {
      setRightPanelView("doc");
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
      wb.showAllWhatIfBranches = false;
      await callIpc("switch_project", { project_id: pid });
      restoreCanvasViewportForProject(pid);
      restoreCanvasViewForProject(pid);
      const proj = wb.SNAP?.projects.find((p) => p.project_id === pid);
      showToast(proj?.name ?? pid, "PROJECT");
    };
  }
}

export function wireCanvasDocScopeToggle(): void {
  // Canvas Scope Toggle + Hover Droplist Select (`全部文档` ⇄ `当前文档`: dims & disables other documents in place)
  const applyCanvasDocScope = (nextScope: CanvasDocScopeMode) => {
    wb.canvasScope = nextScope;
    if (wb.canvasScope === "file") {
      wb.hoveredNodeId = null;
      wb.hoveredTerritoryId = null;
    }
    syncWorkspaceUi();
    revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.38 });
    showToast(
      wb.canvasScope === "file" ? t("canvas.currentDoc") : t("canvas.allDocs"),
      "SCOPE",
    );
  };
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
        setAgentSubView("chat");
      }
    };
  }
}
