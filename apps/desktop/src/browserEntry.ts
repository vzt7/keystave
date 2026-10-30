import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { createKeystaveLivePreviewExtension } from "./codemirrorKeystavePlugin.ts";
import { stepWhatIfViewState, type WhatIfStepRelationKind } from "./diffAndWhatIf.ts";
import { reassembleMarkdownFrontmatterAndBody } from "./frontmatterParser.ts";
import type { PiProviderKind } from "./piAgentRuntime.ts";
import { registerPiWebUiCustomElements } from "./piWebUiComponents.ts";
import {
  autosizeAgentComposer,
  closeAgentPopover,
  onAgentComposerInput,
  onAgentComposerKeydown,
  submitAgentPrompt,
} from "./workbench/agent/agentComposer.ts";
import { bumpAgentFeed, detectAgentIntent } from "./workbench/agent/agentContext.ts";
import {
  onAgentActivityClick,
  onAgentContextBarClick,
  onAgentFeedClick,
  onAgentFeedHover,
  onAgentFeedInput,
} from "./workbench/agent/agentFeedActions.ts";
import { openAgentPanel, toggleAgentFocusMode, toggleAgentPanel } from "./workbench/agent/agentPanel.ts";
import {
  renderAgentActivity,
  renderAgentContextBar,
  renderAgentIntentHint,
  renderAgentPanel,
} from "./workbench/agent/agentRender.ts";
import { piAgentRuntime } from "./workbench/agent/agentRuntime.ts";
import { setAgentSubView, triggerSimulatedExternalAgent } from "./workbench/agent/agentSkills.ts";
import type { AgentPanelSubView } from "./workbench/agent/agentTypes.ts";
import {
  centerCameraOnNode,
  centerCameraOnTerritory,
  focusEntityThreadOnCanvas,
  focusWhatIfScenarioOnCanvas,
  resetCameraViewAndFit,
  restoreOrFitProjectCanvasViewport,
} from "./workbench/canvas/cameraFocus.ts";
import { loadCustomNodePositionsFromStorage } from "./workbench/canvas/customPositions.ts";
import { startDioramaAndBoardLoop } from "./workbench/canvas/renderLoop.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  syncCanvasSelectionState,
} from "./workbench/canvas/selection.ts";
import { loadCanvasViewportStateFromStorage, saveCanvasViewportStateToStorage } from "./workbench/canvas/viewport.ts";
import {
  escapeHtml,
  getAgentComposerInput,
  hideSidebarHoverTooltip,
  markSidebarScrolling,
  showToast,
} from "./workbench/core/dom.ts";
import { installWorkbenchHooks } from "./workbench/core/hooks.ts";
import { toggleCanvasDocScope } from "./workbench/core/hudModels.ts";
import { t, tf } from "./workbench/core/i18n.ts";
import { callIpc } from "./workbench/core/ipc.ts";
import { wb } from "./workbench/core/state.ts";
import type {
  ByokProjectPolicyId,
  ByokScopeViewId,
  CanvasDocScopeMode,
  EdgeIntensityMode,
  LayoutAlgorithmId,
  SettingsModalTabId,
  TerritoryPaddingMode,
  ViewPresetId,
} from "./workbench/core/types.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "./workbench/dock/bottomDock.ts";
import { syncBottomDockTabSlider } from "./workbench/dock/dockTabSlider.ts";
import {
  applyScrubberIndex,
  resolveTimelineTickIndexFromRatio,
  stopTimelinePlayback,
  toggleTimelinePlayback,
} from "./workbench/dock/timeline.ts";
import { closeWhatIfConfirmPopover, renderWhatIfBottomDock } from "./workbench/dock/whatIfDock.ts";
import { openCreateWhatIfModal } from "./workbench/dock/whatIfModals.ts";
import { getResolvedWhatIfDetails } from "./workbench/dock/whatIfModel.ts";
import { applyCanvasDrawerWidth } from "./workbench/drawer/drawerMetrics.ts";
import { closeMutationDiffInDrawer } from "./workbench/drawer/mutationDiff.ts";
import {
  closeRightDrawer,
  expandRightDrawer,
  loadRightDrawerStateFromStorage,
  setRightPanelView,
  setStageMode,
  syncDrawerViewSegSlider,
} from "./workbench/drawer/rightDrawer.ts";
import { initPureDocumentDrawerInteractions } from "./workbench/editor/documentDrawer.ts";
import { newlyWovenLinesField, saveMarkdownNow, setSaveStatus } from "./workbench/editor/editorCore.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "./workbench/editor/sourceCitations.ts";
import { applyLanguage } from "./workbench/language.ts";
import { applyProjectOverviewState } from "./workbench/overview/projectOverview.ts";
import { initKeystavePluginSystem } from "./workbench/pluginHostBootstrap.ts";
import { cacheProjectFileContent, registerProjectAssets } from "./workbench/project/projectAssets.ts";
import {
  buildProjectExportMarkdown,
  buildProjectExportPackage,
  type ProjectExportOptions,
  type ProjectExportScope,
} from "./workbench/project/projectExport.ts";
import {
  type AiConversionPlan,
  type AiConvertConfirmPopoverState,
  type BatchImportInputFile,
  type BatchProjectImportPlan,
  classifyImportedFile,
  evaluateAiConversionPlan,
  isAiConversionReady,
  planBatchProjectImport,
  stepAiConvertConfirmPopoverState,
} from "./workbench/project/projectImport.ts";
import {
  applyCreateProjectModeSelection,
  type ProjectThemeTabId,
  switchCreateProjectThemeTab,
} from "./workbench/project/projectModes.ts";
import {
  closeComposerModelSwitcherPopover,
  normalizePiProvider,
  populateByokEditorFieldsFromConfig,
  populateCatalogModelSelect,
  renderByokModelsChips,
  renderComposerModelSwitcherPopover,
  syncByokEnableToggleUi,
  syncByokScopeViewChrome,
  syncByokSettingsAndRuntimeUi,
  syncProviderPresetCardsHighlight,
} from "./workbench/settings/byokSettings.ts";
import { renderSettingsPluginsManager } from "./workbench/settings/pluginManager.ts";
import { openSettingsModalAtTab, setActiveSettingsTab } from "./workbench/settings/settingsModal.ts";
import {
  initLeftSidebarAndRibbonInteractions,
  loadSidebarStateFromStorage,
  setActiveSidebarTab,
} from "./workbench/sidebar/leftSidebar.ts";
import {
  closeActiveCustomSelect,
  initCustomSelectsAndMenuHoverTransitions,
  refreshAllCustomSelects,
} from "./workbench/toolbar/customSelect.ts";
import { updateFloatingNodeInspector } from "./workbench/toolbar/toolbarUi.ts";
import {
  applyViewPreset,
  applyVisualTheme,
  cycleSpatialLayoutAlgorithm,
  cycleViewPresetOrMode,
  cycleVisualTheme,
  setSpatialLayoutAlgorithm,
} from "./workbench/toolbar/viewControls.ts";
import { initSystemTrayAndLightweightInteractions, syncSystemTrayAndLightweightUi } from "./workbench/tray/systemTray.ts";
import { stepSystemTrayRuntimeState } from "./workbench/tray/trayModel.ts";
import { applySnapshotToWorkspace, computeHorizontalWheelTranslation, syncWorkspaceUi } from "./workbench/workspaceSync.ts";

export {
  buildSlashPopoverItems,
} from "./workbench/agent/agentComposer.ts";
export {
  openAgentPanel,
  toggleAgentPanel,
  toggleAgentFocusMode,
} from "./workbench/agent/agentPanel.ts";
export {
  setAgentSubView,
  runAgentQuickSkill,
  triggerSimulatedExternalAgent,
} from "./workbench/agent/agentSkills.ts";
export {
  type RightPanelView,
  type AgentPanelSubView,
} from "./workbench/agent/agentTypes.ts";
export {
  restoreOrFitProjectCanvasViewport,
  resetCameraViewAndFit,
  centerCameraOnTerritory,
  centerCameraOnNode,
  type WhatIfFocusTarget,
  focusWhatIfScenarioOnCanvas,
  focusEntityThreadOnCanvas,
} from "./workbench/canvas/cameraFocus.ts";
export {
  selectNodeOnCanvas,
  jumpToNodeInProject,
} from "./workbench/canvas/canvasNavigation.ts";
export {
  type NodeTemporalTransitionState,
  type CanvasViewportPersistedState,
  type WorldSourceChipHitBox,
  type WorldWhatIfChipHitBox,
  type WorldPluginChipHitBox,
  type WorldSwimlaneHeaderHitBox,
  type SculptureObstacle3D,
  type EdgeArchState3D,
  type CardObstacleBox2D,
  type EdgeSplineOffsets2D,
} from "./workbench/canvas/canvasTypes.ts";
export {
  type TerritoryCaptionLayout3D,
  computeTerritoryCaptionLayout3D,
  type SwimlaneCaptionLayout3D,
  computeSwimlaneCaptionLayout3D,
} from "./workbench/canvas/captions3d.ts";
export {
  getCustomNodePosKey,
  getCustomTerritoryOffsetKey,
  type TerritoryDragSnapshot,
  applyTerritoryDragDelta,
  hitTestTerritoryHeaderBox,
  hitTestSwimlaneHeaderBox,
  resetCustomDraggedPositions,
} from "./workbench/canvas/customPositions.ts";
export {
  statusAccentColor,
} from "./workbench/canvas/drawPrimitives.ts";
export {
  stepEdgeSplineOffsets3D,
  compute3DElevatedArchSpline,
  stepEdgeSplineOffsets2D,
  doesCubicBezierIntersectCardBox2D,
  computeObstacleAware2DSpline,
} from "./workbench/canvas/edgeSplines.ts";
export {
  type NodeStructuralWeightProfile,
  type EdgeWeightSalienceProfile,
  computeSceneNodeWeights,
  computeEdgeWeightSalience,
  type EdgeEndpointFadeProfile,
  computeEdgeEndpointFadeProfile,
  type CanvasEdgeHighlightProfileInput,
  type CanvasEdgeHighlightProfileResult,
  evaluateCanvasEdgeHighlightProfile,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
  hexToRgba,
  type EdgeEndpointColorPair,
  type ResolveEdgeEndpointColorsInput,
  resolveEdgeEndpointColors,
} from "./workbench/canvas/edgeStyling.ts";
export {
  clampExpandedCardBoxInWorld,
} from "./workbench/canvas/expandedCard.ts";
export {
  setHeadlessTestSnapshot,
} from "./workbench/canvas/headlessSnapshot.ts";
export {
  type NodeCanvasLayerRankInput,
  computeNodeCanvasLayerRank,
  shouldExpandNodeDetailCard,
  type Node3DVisualOpacityInput,
  compute3DNodeVisualOpacity,
  resolveCanvasCursorStyle,
} from "./workbench/canvas/nodeRenderModel.ts";
export {
  stepNodeTemporalTransition,
  getNodeTemporalPulseState,
} from "./workbench/canvas/nodeTemporal.ts";
export {
  getSandboxGroundBasis,
  projectSandbox3DPoint,
  unprojectSandboxScreenDeltaToGround,
} from "./workbench/canvas/sandboxProjection.ts";
export {
  computeTerritoryCornerPropAlpha,
} from "./workbench/canvas/sandboxProps3d.ts";
export {
  type WorldBoundsBox,
  type SettledCanvasViewportMetrics,
  resolveSettledCanvasViewportMetrics,
  computeFitCameraTargetForBounds,
  computeSceneTargetWorldBounds,
} from "./workbench/canvas/sceneBounds.ts";
export {
  type CanvasNodeSelectionState,
  applyCanvasNodeSelection,
} from "./workbench/canvas/selection.ts";
export {
  type ViewDimensionTransitionState,
  evaluateViewDimensionTransitionMetrics,
  stepViewDimensionTransition,
  computeZoomThroughLayerTransform,
} from "./workbench/canvas/viewDimension.ts";
export {
  getCurrentViewDimensionTransitionState,
  getCurrentSettledCanvasViewportState,
  applyPersistedCanvasViewportState,
  saveCanvasViewportStateToStorage,
  loadCanvasViewportStateFromStorage,
} from "./workbench/canvas/viewport.ts";
export {
  markSidebarScrolling,
  showSidebarHoverTooltip,
  hideSidebarHoverTooltip,
  showToast,
} from "./workbench/core/dom.ts";
export {
  type WorkbenchHooks,
  installWorkbenchHooks,
} from "./workbench/core/hooks.ts";
export {
  type ProjectOverviewOpenState,
  stepProjectOverviewOpenState,
  type BottomDockOpenState,
  type BottomDockOpenAction,
  stepBottomDockOpenState,
  resolveBottomDockTabSummary,
  toggleCanvasDocScope,
  resolveActiveCanvasDocMatch,
  evaluateCanvasDocScopeItem,
} from "./workbench/core/hudModels.ts";
export {
  I18N,
} from "./workbench/core/i18n.ts";
export {
  isNativeTauriWindow,
  computeSnapshotUiDigest,
} from "./workbench/core/ipc.ts";
export {
  type RuntimeSnapshot,
  type LayoutAlgorithmId,
  type ViewPresetId,
  type EdgeIntensityMode,
  type TerritoryPaddingMode,
  type SidebarTabId,
  type CanvasDocScopeMode,
  type SettingsModalTabId,
  type ByokScopeViewId,
  type ByokProjectPolicyId,
} from "./workbench/core/types.ts";
export {
  setActiveBottomDockTab,
} from "./workbench/dock/bottomDock.ts";
export {
  syncBottomDockTabSlider,
} from "./workbench/dock/dockTabSlider.ts";
export {
  formatTimelineItemSummary,
  resolveTimelineTickIndexFromRatio,
  computeTimelinePlayheadLeftPct,
} from "./workbench/dock/timeline.ts";
export {
  openCreateWhatIfModal,
  openWhatIfStepModal,
} from "./workbench/dock/whatIfModals.ts";
export {
  type RightDrawerExpandMode,
  type RightDrawerOpenState,
  type RightDrawerOpenAction,
  stepRightDrawerState,
  stepRightDrawerToggleState,
  type RightDrawerExpandOptions,
  type DrawerSegButtonMetric,
  computeDrawerSegSliderStyle,
} from "./workbench/drawer/drawerModel.ts";
export {
  closeMutationDiffInDrawer,
  openMutationDiffInDrawer,
} from "./workbench/drawer/mutationDiff.ts";
export {
  showRightDrawerToggleTooltip,
  hideRightDrawerToggleTooltip,
  expandRightDrawer,
  closeRightDrawer,
  toggleRightDrawer,
  setStageMode,
  setCanvasDrawerState,
  syncDrawerViewSegSlider,
  setRightPanelView,
} from "./workbench/drawer/rightDrawer.ts";
export {
  type LinkedSourceChipSpec,
  parseSourceCitationSpec,
  resolveNodeLinkedSources,
} from "./workbench/editor/citationModel.ts";
export {
  setSaveStatus,
  jumpToEditorLine,
} from "./workbench/editor/editorCore.ts";
export {
  openSourceCitation,
  extractActiveSourceToCase,
} from "./workbench/editor/sourceCitations.ts";
export {
  applyLanguage,
} from "./workbench/language.ts";
export {
  segmentIntersectsCardBox2D,
  resolveAdaptive2DEdgePorts,
} from "./workbench/layout/layoutGeometry.ts";
export {
  type TerritoryLayoutInfo,
  type TerritoryIntrinsicBounds,
  type ProjectSpatialLayoutResult,
  type PortSide2D,
  type AdaptiveEdgePortPair2D,
} from "./workbench/layout/layoutTypes.ts";
export {
  computeProjectSpatialLayout,
} from "./workbench/layout/projectLayout.ts";
export {
  getKeystavePluginHost,
  initKeystavePluginSystem,
} from "./workbench/pluginHostBootstrap.ts";
export {
  type ProjectAssetDescriptor,
  getProjectAssets,
  registerProjectAssets,
  cacheProjectFileContent,
  getCachedProjectFileContent,
  type ProjectExportSnapshotInput,
} from "./workbench/project/projectAssets.ts";
export {
  type ProjectExportScope,
  type ProjectExportOptions,
  type ProjectExportFileEntry,
  type ProjectExportPackage,
  buildProjectExportPackage,
  buildProjectExportMarkdown,
} from "./workbench/project/projectExport.ts";
export {
  type ImportedFileCategory,
  type ClassifiedImportFileInfo,
  type ImportedMarkdownTransformResult,
  type BatchImportInputFile,
  type BatchProjectImportPlan,
  type AiConversionTargetItem,
  type AiConversionPlan,
  classifyImportedFile,
  transformImportedMarkdownToProjectFiles,
  planBatchProjectImport,
  evaluateAiConversionPlan,
  type AiConversionReadinessInput,
  isAiConversionReady,
  type AiConvertConfirmPopoverState,
  type AiConvertConfirmPopoverAction,
  stepAiConvertConfirmPopoverState,
} from "./workbench/project/projectImport.ts";
export {
  type ProjectThemeTabId,
  type HumanisticProjectModePreset,
  HUMANISTIC_PROJECT_MODES,
  switchCreateProjectThemeTab,
  applyCreateProjectModeSelection,
} from "./workbench/project/projectModes.ts";
export {
  renderSettingsPluginsManager,
} from "./workbench/settings/pluginManager.ts";
export {
  setActiveSidebarTab,
  setSidebarWidth,
  setSidebarPinnedState,
  setSidebarHoverState,
} from "./workbench/sidebar/leftSidebar.ts";
export {
  closeActiveCustomSelect,
  refreshAllCustomSelects,
} from "./workbench/toolbar/customSelect.ts";
export {
  getLayoutDisplayLabel,
} from "./workbench/toolbar/toolbarUi.ts";
export {
  applyVisualTheme,
  cycleVisualTheme,
  applyViewPreset,
  VIEW_PRESET_CYCLE_ORDER,
  cycleViewPresetOrMode,
  cycleSpatialLayoutAlgorithm,
  setSpatialLayoutAlgorithm,
} from "./workbench/toolbar/viewControls.ts";
export {
  type SystemTrayRuntimeUiState,
  type SystemTrayRuntimeAction,
  createInitialSystemTrayRuntimeState,
  stepSystemTrayRuntimeState,
} from "./workbench/tray/trayModel.ts";
export {
  computeHorizontalWheelTranslation,
} from "./workbench/workspaceSync.ts";

export {
  applySwimlaneDragDelta,
  type BranchFocusContext,
  computeMarkdownLineDiff,
  computeNodeBranchFocusProfile,
  computeWhatIfSwimlaneOffsets,
  type CounterfactualSceneEdgeProbe,
  type CounterfactualSceneNodeProbe,
  type CounterfactualStatusOverride,
  createInitialWhatIfConfirmPopoverState,
  filterAndOverlayCounterfactualScene,
  type FilteredCounterfactualSceneResult,
  type NodeBranchFocusProfile,
  resolveCounterfactualStepRelation,
  resolveMutationBeforeAfterMarkdown,
  resolveWhatIfBranchesByPivot,
  resolveWhatIfBranchVisualToken,
  shouldShowNodeInBranchView,
  stepWhatIfConfirmPopoverState,
  stepWhatIfViewState,
  type SwimlaneDragSnapshot,
  WHAT_IF_BRANCH_PALETTES,
  type WhatIfBranchPaletteSpec,
  type WhatIfBranchVisualToken,
  type WhatIfConfirmActionKind,
  type WhatIfConfirmPopoverAction,
  type WhatIfConfirmPopoverState,
  type WhatIfStepRelationKind,
  type WhatIfSwimlaneBandLayout,
  type WhatIfViewAction,
  type WhatIfViewState,
  type WhatIfViewStepResult,
} from "./diffAndWhatIf.ts";
let sidebarMutationExpanded = false;

function initCodeMirrorEditor(mountEl: HTMLElement, initialBodyDoc: string) {
  const startState = EditorState.create({
    doc: initialBodyDoc,
    extensions: [
      lineNumbers({
        formatNumber: (lineNo) => String(lineNo + wb.currentFrontmatterLineCount),
      }),
      drawSelection({ cursorBlinkRate: 530 }),
      dropCursor(),
      highlightActiveLine(),
      history(),
      markdown(),
      newlyWovenLinesField,
      createKeystaveLivePreviewExtension({
        onCursorNodeChange: (nodeId) => {
          const cleanId = nodeId ? nodeId.replace(/^#/, "") : null;
          if (cleanId && wb.focusedNodeId !== cleanId) {
            wb.focusedNodeId = cleanId;
            const statusEl = document.getElementById("cursor-node-indicator");
            if (statusEl) {
              statusEl.textContent = `#${cleanId}`;
            }
            updateFloatingNodeInspector();
            renderSourceAndProvenanceBar();
          }
        },
      }),
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        {
          key: "Mod-k",
          run: () => {
            openAgentPanel();
            return true;
          },
        },
        {
          key: "Mod-j",
          run: () => {
            toggleAgentPanel();
            return true;
          },
        },
        {
          key: "Mod-s",
          run: (view) => {
            if (wb.SNAP) {
              const fullMd = reassembleMarkdownFrontmatterAndBody(
                wb.currentRawFrontmatterBlock,
                view.state.doc.toString(),
              );
              void saveMarkdownNow(wb.SNAP.active_file_path, fullMd);
              showToast(`Saved ${wb.SNAP.active_file_path}`, "SYNC");
            }
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !wb.isApplyingRemoteDoc && wb.SNAP) {
          const fileToSave = wb.SNAP.active_file_path;
          const fullMd = reassembleMarkdownFrontmatterAndBody(
            wb.currentRawFrontmatterBlock,
            update.state.doc.toString(),
          );
          setSaveStatus(t("top.editing"), "editing");
          if (wb.saveDebounceTimer) {
            clearTimeout(wb.saveDebounceTimer);
          }
          wb.saveDebounceTimer = setTimeout(() => {
            wb.saveDebounceTimer = null;
            void saveMarkdownNow(fileToSave, fullMd);
          }, 380);
        }
      }),
    ],
  });

  wb.editorView = new EditorView({
    state: startState,
    parent: mountEl,
  });

  mountEl.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !wb.editorView) return;
    // Clicking in empty padding/host space below `.cm-content` focuses the editor at document end
    if (target === mountEl || target.classList.contains("cm-scroller") || target.classList.contains("cm-editor")) {
      requestAnimationFrame(() => {
        if (!wb.editorView) return;
        const endPos = wb.editorView.state.doc.length;
        wb.editorView.dispatch({ selection: { anchor: endPos, head: endPos } });
        wb.editorView.focus();
      });
    }
  });

  mountEl.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !target.classList.contains("cm-ks-pill")) return;
    const kind = target.dataset.kind;
    const raw = target.dataset.raw ?? "";
    if (kind === "entity_tag") {
      const entityName = raw.replace(/^@/, "");
      const next = wb.SNAP?.highlighted_entity === entityName ? null : entityName;
      void callIpc("highlight_entity_thread", { entity_name: next }).then(() => {
        if (next) {
          focusEntityThreadOnCanvas(next);
        }
      });
      showToast(next ? `@${entityName}` : "All Entities", "ENTITY");
    } else if (kind === "node_id") {
      wb.focusedNodeId = raw.replace(/^#/, "");
      centerCameraOnNode(wb.focusedNodeId);
      updateFloatingNodeInspector();
      renderSourceAndProvenanceBar();
    } else if (kind === "source_ref") {
      void openSourceCitation(raw, wb.focusedNodeId ?? undefined);
    }
  });
}

function initAgentPanelInteractions() {
  const drawerViewSegEl =
    document.getElementById("drawer-view-seg") ??
    document.querySelector<HTMLElement>(".drawer-view-seg");

  const handleRightViewBtnActivate = (btn: HTMLElement) => {
    const viewAttr = btn.dataset.rightViewBtn;
    if (viewAttr) {
      expandRightDrawer({ view: viewAttr });
      if (
        viewAttr === "agent" &&
        wb.SNAP?.byok?.byok_configured &&
        (wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded")
      ) {
        requestAnimationFrame(() => getAgentComposerInput()?.focus());
      }
    }
  };

  if (drawerViewSegEl) {
    drawerViewSegEl.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(".drawer-seg-btn");
      if (!btn || !drawerViewSegEl.contains(btn)) return;
      ev.stopPropagation();
      handleRightViewBtnActivate(btn);
    });
    drawerViewSegEl.addEventListener(
      "wheel",
      (ev) => {
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          drawerViewSegEl.scrollLeft,
          drawerViewSegEl.scrollWidth,
          drawerViewSegEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          drawerViewSegEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncDrawerViewSegSlider(false));
      ro.observe(drawerViewSegEl);
    }
    if (typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver(() => syncDrawerViewSegSlider(false));
      mo.observe(drawerViewSegEl, { childList: true, subtree: true, characterData: true });
    }
    requestAnimationFrame(() => syncDrawerViewSegSlider(false));
  } else {
    document.querySelectorAll<HTMLElement>("[data-right-view-btn]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        handleRightViewBtnActivate(btn);
      });
    });
  }
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setAgentSubView((btn.dataset.agentSubviewBtn as AgentPanelSubView) || "chat");
    });
  });

  // Hijack Onboarding View CTAs (MCP Primary vs Optional BYOK Fallback)
  document.getElementById("agent-hijack-open-mcp-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("mcp");
  });
  document.getElementById("agent-hijack-open-byok-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openSettingsModalAtTab("byok");
    wb.editingByokEnabled = true;
    syncByokEnableToggleUi();
  });

  document.getElementById("agent-new-thread-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    wb.agentChatHistory = [];
    wb.agentPinnedContext = [];
    wb.agentDismissedContext.clear();
    piAgentRuntime.resetActiveSession();
    bumpAgentFeed();
    setAgentSubView("chat");
    renderAgentPanel();
    if (wb.SNAP?.byok?.byok_configured) {
      getAgentComposerInput()?.focus();
    }
  });
  document.getElementById("agent-focus-mode-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    toggleAgentFocusMode();
  });
  document.getElementById("agent-collapse-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeRightDrawer({ exitPreviewToCanvas: true });
  });

  document.getElementById("agent-context-bar")?.addEventListener("click", (ev) => onAgentContextBarClick(ev));

  const feed = document.getElementById("agent-chat-feed");
  if (feed) {
    feed.addEventListener("click", (ev) => void onAgentFeedClick(ev));
    feed.addEventListener("input", (ev) => onAgentFeedInput(ev));
    feed.addEventListener("mouseover", (ev) => onAgentFeedHover(ev, true));
    feed.addEventListener("mouseout", (ev) => onAgentFeedHover(ev, false));
  }
  document.getElementById("agent-activity-view")?.addEventListener("click", (ev) => void onAgentActivityClick(ev));

  const input = getAgentComposerInput();
  if (input) {
    input.addEventListener("input", () => onAgentComposerInput());
    input.addEventListener("keydown", (ev) => onAgentComposerKeydown(ev));
    input.addEventListener("blur", () => setTimeout(() => closeAgentPopover(), 160));
  }
  document.getElementById("agent-composer-popover")?.addEventListener("mousedown", (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>("[data-pop-idx]");
    if (!item) return;
    ev.preventDefault();
    wb.agentPopoverItems[Number(item.dataset.popIdx)]?.apply();
  });
  document.getElementById("agent-intent-hint")?.addEventListener("click", () => {
    const hint = document.getElementById("agent-intent-hint");
    const inp = getAgentComposerInput();
    if (!hint || !inp || hint.getAttribute("data-toggleable") !== "true") return;
    const detected = detectAgentIntent(inp.value);
    if (detected === "slash") return;
    const current = wb.agentIntentOverride ?? detected;
    wb.agentIntentOverride = current === "weave" ? "ask" : "weave";
    renderAgentIntentHint();
    inp.focus();
  });
  document.getElementById("agent-slash-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled) return;
    inp.value = "/";
    inp.focus();
    onAgentComposerInput();
  });
  document.getElementById("agent-mention-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled) return;
    const needsSpace = inp.value.length > 0 && !/\s$/.test(inp.value);
    inp.value = `${inp.value}${needsSpace ? " " : ""}@`;
    inp.focus();
    onAgentComposerInput();
  });
  document.getElementById("agent-send-btn")?.addEventListener("click", () => {
    const inp = getAgentComposerInput();
    if (!inp || inp.disabled || !inp.value.trim()) return;
    const text = inp.value;
    inp.value = "";
    autosizeAgentComposer(inp);
    const override = wb.agentIntentOverride;
    wb.agentIntentOverride = null;
    renderAgentIntentHint();
    void submitAgentPrompt(text, override);
  });

  // Top-level 3-Tab Settings Modal Switcher (`workspace` | `byok` | `mcp`)
  document.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = (btn.dataset.settingsTab as SettingsModalTabId) || "workspace";
      setActiveSettingsTab(tab);
      if (tab === "byok") {
        syncByokSettingsAndRuntimeUi(true);
      }
    });
  });

  // Model Pill in Composer -> Toggles Multi-Model Switcher Popover (when BYOK active) or opens BYOK Settings
  document.getElementById("agent-model-pill")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!wb.SNAP?.byok?.byok_configured) {
      openSettingsModalAtTab("byok");
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
      return;
    }
    const popEl = document.getElementById("agent-model-switcher-popover");
    if (!popEl) {
      openSettingsModalAtTab("byok");
      return;
    }
    const willOpen = !popEl.classList.contains("open");
    if (willOpen) {
      renderComposerModelSwitcherPopover();
      popEl.classList.add("open");
    } else {
      popEl.classList.remove("open");
    }
  });

  document.getElementById("agent-model-switcher-popover")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const target = ev.target as HTMLElement;
    const openBtn = target.closest<HTMLElement>("[data-open-byok-settings]");
    if (openBtn) {
      closeComposerModelSwitcherPopover();
      openSettingsModalAtTab("byok");
      return;
    }
    const modelBtn = target.closest<HTMLElement>("[data-switch-model]");
    if (modelBtn && wb.SNAP?.byok) {
      const chosenModel = modelBtn.dataset.switchModel?.trim();
      closeComposerModelSwitcherPopover();
      if (!chosenModel) return;
      const isProj = wb.SNAP.byok.project_override_enabled;
      const eff = wb.SNAP.byok.effective_config;
      await callIpc("configure_byok_provider", {
        scope: isProj ? "project" : "global",
        enabled: true,
        override_global: isProj,
        provider: eff.provider,
        model: chosenModel,
        models: eff.models ?? [chosenModel],
        base_url: eff.base_url,
        api_key_env: eff.api_key_env,
      });
      syncByokSettingsAndRuntimeUi(true);
      showToast(
        wb.currentLang === "zh" ? `已切换当前模型为 ${chosenModel}` : `Switched active model to ${chosenModel}`,
        "BYOK · MODEL",
      );
    }
  });

  window.addEventListener("click", () => {
    closeComposerModelSwitcherPopover();
  });

  // 2-Scope BYOK Switcher (`global` vs `project`), Enable Toggle & Multi-Model Chip Manager
  const byokOverrideCheckbox = document.getElementById(
    "settings-byok-override-checkbox",
  ) as HTMLInputElement | null;
  const byokProviderSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  const byokModelInput = document.getElementById(
    "settings-byok-model-input",
  ) as HTMLInputElement | null;
  const byokCatalogSelect = document.getElementById(
    "byok-catalog-model-select",
  ) as HTMLSelectElement | null;
  const byokBaseUrlInput = document.getElementById(
    "settings-byok-baseurl-input",
  ) as HTMLInputElement | null;
  const byokApiKeyInput = document.getElementById(
    "settings-byok-apikey-input",
  ) as HTMLInputElement | null;
  const byokSaveBtn = document.getElementById("settings-byok-save-btn");

  document.getElementById("byok-enabled-toggle-btn")?.addEventListener("click", async () => {
    wb.editingByokEnabled = !wb.editingByokEnabled;
    syncByokEnableToggleUi();
    const provider = normalizePiProvider(byokProviderSelect?.value);
    const model = byokModelInput?.value.trim() || wb.editingActiveModel || "qwen2.5:14b";
    if (!wb.editingByokModels.includes(model)) {
      wb.editingByokModels.unshift(model);
    }
    const base_url = byokBaseUrlInput?.value.trim() || "http://127.0.0.1:11434/v1";
    // Empty keeps the stored key (the host drops it if provider / base URL changed).
    const api_key = byokApiKeyInput?.value.trim() || undefined;
    const isProjScope = wb.activeByokScopeTab === "project" && wb.activeProjectByokPolicy === "custom";
    await callIpc("configure_byok_provider", {
      scope: isProjScope ? "project" : "global",
      enabled: wb.editingByokEnabled,
      override_global: isProjScope,
      provider,
      model,
      models: wb.editingByokModels,
      base_url,
      api_key,
    });
    syncByokSettingsAndRuntimeUi(true);
    showToast(
      wb.editingByokEnabled
        ? wb.currentLang === "zh"
          ? "已启用内置 BYOK 兜底引擎，助理对话已解锁"
          : "Built-in BYOK fallback enabled; Copilot chat unlocked"
        : wb.currentLang === "zh"
          ? "已关闭内置 BYOK 兜底，助理面板已置灰并恢复 MCP 引导"
          : "Built-in BYOK disabled; Copilot dimmed with MCP onboarding",
      "BYOK",
    );
  });

  const addModelToChipList = (rawModelId: string) => {
    const cleaned = rawModelId.trim();
    if (!cleaned) return;
    if (!wb.editingByokModels.includes(cleaned)) {
      wb.editingByokModels.push(cleaned);
    }
    wb.editingActiveModel = cleaned;
    if (byokModelInput) {
      byokModelInput.value = cleaned;
    }
    renderByokModelsChips();
  };

  document.getElementById("byok-add-model-btn")?.addEventListener("click", () => {
    addModelToChipList(byokModelInput?.value ?? "");
  });

  byokModelInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      addModelToChipList(byokModelInput.value);
    }
  });

  byokCatalogSelect?.addEventListener("change", () => {
    const val = byokCatalogSelect.value.trim();
    if (!val) return;
    addModelToChipList(val);
    byokCatalogSelect.value = "";
    refreshAllCustomSelects();
  });

  document.getElementById("byok-models-chip-list")?.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const removeBtn = target.closest<HTMLElement>("[data-byok-model-remove]");
    if (removeBtn) {
      ev.stopPropagation();
      const rmModel = removeBtn.dataset.byokModelRemove ?? "";
      wb.editingByokModels = wb.editingByokModels.filter((m) => m !== rmModel);
      if (wb.editingByokModels.length === 0) {
        wb.editingByokModels = ["qwen2.5:14b"];
      }
      if (wb.editingActiveModel === rmModel) {
        wb.editingActiveModel = wb.editingByokModels[0];
        if (byokModelInput) byokModelInput.value = wb.editingActiveModel;
      }
      renderByokModelsChips();
      return;
    }
    const chipEl = target.closest<HTMLElement>("[data-byok-model-chip]");
    if (chipEl) {
      const m = chipEl.dataset.byokModelChip ?? "";
      if (m) {
        wb.editingActiveModel = m;
        if (byokModelInput) byokModelInput.value = m;
        renderByokModelsChips();
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-byok-scope-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!wb.SNAP?.byok) return;
      closeActiveCustomSelect();
      const nextScope = (btn.dataset.byokScopeTab as ByokScopeViewId) || "global";
      wb.activeByokScopeTab = nextScope;
      if (nextScope === "project") {
        wb.activeProjectByokPolicy = wb.SNAP.byok.project_override_enabled ? "custom" : "inherit";
      }
      const targetCfg =
        nextScope === "global" ? wb.SNAP.byok.global_config : wb.SNAP.byok.project_config;
      populateByokEditorFieldsFromConfig(targetCfg);
      syncByokScopeViewChrome();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-byok-proj-policy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!wb.SNAP?.byok) return;
      closeActiveCustomSelect();
      const nextPolicy = (btn.dataset.byokProjPolicy as ByokProjectPolicyId) || "inherit";
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = nextPolicy;
      if (nextPolicy === "custom") {
        populateByokEditorFieldsFromConfig(wb.SNAP.byok.project_config);
      }
      syncByokScopeViewChrome();
    });
  });

  document.getElementById("byok-jump-global-btn")?.addEventListener("click", () => {
    if (!wb.SNAP?.byok) return;
    wb.activeByokScopeTab = "global";
    populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
    syncByokScopeViewChrome();
  });

  document.getElementById("byok-copy-from-global-btn")?.addEventListener("click", () => {
    if (!wb.SNAP?.byok) return;
    populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
    showToast(
      wb.currentLang === "zh"
        ? "已将全局默认参数复制到当前项目表单"
        : "Copied Global Default parameters into project form",
      "BYOK",
    );
  });

  byokOverrideCheckbox?.addEventListener("change", () => {
    if (!wb.SNAP?.byok) return;
    if (byokOverrideCheckbox.checked) {
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = "custom";
      populateByokEditorFieldsFromConfig(wb.SNAP.byok.project_config);
    } else {
      wb.activeProjectByokPolicy = "inherit";
      populateByokEditorFieldsFromConfig(wb.SNAP.byok.global_config);
    }
    syncByokScopeViewChrome();
  });

  const applyProviderDefaultsToInputs = (prov: PiProviderKind) => {
    syncProviderPresetCardsHighlight(prov);
    if (byokProviderSelect && byokProviderSelect.value !== prov) {
      byokProviderSelect.value = prov;
    }
    if (prov === "openai") {
      wb.editingByokModels = ["gpt-4.1", "gpt-4.1-mini", "o4-mini"];
      wb.editingActiveModel = wb.editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "https://api.openai.com/v1";
    } else if (prov === "anthropic") {
      wb.editingByokModels = ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest"];
      wb.editingActiveModel = wb.editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "https://api.anthropic.com";
    } else {
      // openai-compatible (Custom Base URL: Ollama / DeepSeek / OpenRouter / Magpie / vLLM)
      wb.editingByokModels = ["qwen2.5:14b", "deepseek-chat", "gpt-4.1-mini"];
      wb.editingActiveModel = wb.editingByokModels[0];
      if (byokBaseUrlInput) byokBaseUrlInput.value = "http://127.0.0.1:11434/v1";
    }
    if (byokModelInput) byokModelInput.value = wb.editingActiveModel;
    renderByokModelsChips();
    populateCatalogModelSelect(prov);
    refreshAllCustomSelects();
  };

  document
    .querySelectorAll<HTMLElement>("#byok-provider-preset-cards [data-provider-preset]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const prov = normalizePiProvider(btn.dataset.providerPreset);
        applyProviderDefaultsToInputs(prov);
      });
    });

  byokProviderSelect?.addEventListener("change", () => {
    const prov = normalizePiProvider(byokProviderSelect.value);
    applyProviderDefaultsToInputs(prov);
  });

  byokSaveBtn?.addEventListener("click", async () => {
    const provider = normalizePiProvider(byokProviderSelect?.value);
    const typedModel = byokModelInput?.value.trim() || wb.editingActiveModel || "qwen2.5:14b";
    if (!wb.editingByokModels.includes(typedModel)) {
      wb.editingByokModels.unshift(typedModel);
    }
    wb.editingActiveModel = typedModel;
    const base_url = byokBaseUrlInput?.value.trim() || "http://127.0.0.1:11434/v1";
    // Empty keeps the stored key (the host drops it if provider / base URL changed).
    const api_key = byokApiKeyInput?.value.trim() || undefined;

    if (wb.activeByokScopeTab === "global") {
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
      await callIpc("configure_byok_provider", {
        scope: "global",
        enabled: true,
        override_global: false,
        provider,
        model: wb.editingActiveModel,
        models: wb.editingByokModels,
        base_url,
        api_key,
      });
      syncByokSettingsAndRuntimeUi(true);
      showToast(t("settings.byokSavedGlobal"), "BYOK · GLOBAL");
      return;
    }

    const enableCustom = wb.activeProjectByokPolicy === "custom";
    if (enableCustom) {
      wb.editingByokEnabled = true;
      syncByokEnableToggleUi();
    }
    await callIpc("configure_byok_provider", {
      scope: "project",
      enabled: enableCustom ? true : Boolean(wb.SNAP?.byok?.global_config.enabled),
      override_global: enableCustom,
      provider,
      model: wb.editingActiveModel,
      models: wb.editingByokModels,
      base_url,
      api_key,
    });
    syncByokSettingsAndRuntimeUi(true);
    showToast(
      t(enableCustom ? "settings.byokSavedProject" : "settings.byokSavedInherit"),
      enableCustom ? "BYOK · PROJECT" : "BYOK · INHERIT",
    );
  });

  // Settings & Hijack View → Agent Integrations (MCP) 1-Click Copy
  document.querySelectorAll<HTMLElement>("[data-copy-mcp]").forEach((btn) => {
    btn.onclick = async () => {
      const kind = btn.dataset.copyMcp ?? "claude_code";
      const snippet =
        kind === "cursor"
          ? `{ "mcpServers": { "keystave": { "command": "ks", "args": ["mcp", "--vault", "./my-vault"] } } }`
          : kind === "codex"
            ? `codex --mcp "ks mcp --vault ./my-vault"`
            : `claude mcp add keystave -- ks mcp --vault ./my-vault`;
      try {
        await navigator.clipboard?.writeText(snippet);
      } catch {
        // Clipboard may be unavailable in headless environments
      }
      showToast(t("agent.copied"), "MCP");
    };
  });
  document.querySelectorAll<HTMLElement>("[data-sim-ext]").forEach((btn) => {
    btn.onclick = async () => {
      await triggerSimulatedExternalAgent(btn.dataset.simExt ?? "claude_code");
    };
  });
  const followSel = document.getElementById("settings-follow-select") as HTMLSelectElement | null;
  if (followSel) {
    followSel.onchange = () => {
      wb.autoFollowExternalAgent = followSel.value === "on";
      renderAgentActivity(true);
    };
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    registerPiWebUiCustomElements();
    loadCustomNodePositionsFromStorage();
    loadCanvasViewportStateFromStorage();
    loadSidebarStateFromStorage();
    setActiveSidebarTab(wb.activeSidebarTab, false);
    window.addEventListener("beforeunload", () => {
      saveCanvasViewportStateToStorage();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        saveCanvasViewportStateToStorage();
      }
    });

  const cmMount = document.getElementById("cm6-editor-host");
  if (cmMount) {
    initCodeMirrorEditor(cmMount, "# Loading Keystave Project...\n");
  }

  initPureDocumentDrawerInteractions();
  initLeftSidebarAndRibbonInteractions();
  initCustomSelectsAndMenuHoverTransitions();
  initSystemTrayAndLightweightInteractions();
  initKeystavePluginSystem();
  loadRightDrawerStateFromStorage();

  // A narrower window can shrink the drag ceiling below the stored width — re-clamp on resize.
  window.addEventListener("resize", () => {
    applyCanvasDrawerWidth(wb.canvasDrawerWidth);
  });

  // Item 3: Left Sidebar Bottom Settings Button & Settings Modal (`#ks-settings-modal`)
  const sidebarSettingsBtn = document.getElementById("sidebar-settings-btn");
  const settingsModal = document.getElementById("ks-settings-modal");
  const closeSettingsModalBtn = document.getElementById("close-settings-modal-btn");

  if (sidebarSettingsBtn && settingsModal) {
    sidebarSettingsBtn.onclick = () => {
      hideSidebarHoverTooltip();
      syncByokSettingsAndRuntimeUi(true);
      if (wb.activeSettingsTab === "plugins") {
        renderSettingsPluginsManager();
      }
      settingsModal.classList.add("open");
    };
    // The ribbon gear mirrors the sidebar button (inline `onclick` is blocked by the CSP).
    document.getElementById("ribbon-settings-btn")?.addEventListener("click", () => {
      sidebarSettingsBtn.click();
    });
  }
  if (closeSettingsModalBtn && settingsModal) {
    closeSettingsModalBtn.onclick = () => {
      settingsModal.classList.remove("open");
    };
  }
  if (settingsModal) {
    settingsModal.addEventListener("click", (ev) => {
      if (ev.target === settingsModal) {
        settingsModal.classList.remove("open");
      }
    });
  }

  // Item 6: Compact Collapsible Mutation Log Toggle at Bottom of Left Sidebar
  const mutToggleBtn = document.getElementById("sidebar-mutation-toggle-btn");
  const mutWrap = document.getElementById("sidebar-mutation-compact-wrap");
  if (mutToggleBtn && mutWrap) {
    mutToggleBtn.onclick = () => {
      sidebarMutationExpanded = !sidebarMutationExpanded;
      mutWrap.classList.toggle("expanded", sidebarMutationExpanded);
    };
  }

  // Language Switcher (`zh` ⇄ `en`) inside Settings Modal
  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.onchange = () => {
      const nextLang = langSelect.value === "en" ? "en" : "zh";
      applyLanguage(nextLang);
      showToast(nextLang === "en" ? "Language: English" : "语言：简体中文", "I18N");
    };
  }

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

  // External Canvas Theme Style Switcher Button (`#theme-dropdown-wrap` on canvas toolbar)
  const themeCycleBtn = document.getElementById("theme-cycle-btn");
  if (themeCycleBtn) {
    themeCycleBtn.onclick = (ev) => {
      ev.stopPropagation();
      cycleVisualTheme();
    };
  }
  document
    .querySelectorAll<HTMLButtonElement>("#theme-droplist-menu [data-theme-opt]")
    .forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const nextTheme = btn.getAttribute("data-theme-opt");
        if (nextTheme) {
          applyVisualTheme(nextTheme, true);
        }
      };
    });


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

  // Unified 3-Tab Stage Mode Toggle (Spatial Canvas ⇄ Document Preview ⇄ AI Assistant)
  const stageBtnCanvas = document.getElementById("stage-toggle-canvas");
  const stageBtnPreview = document.getElementById("stage-toggle-preview");
  if (stageBtnCanvas) {
    stageBtnCanvas.onclick = () => {
      setStageMode("canvas");
    };
  }
  if (stageBtnPreview) {
    stageBtnPreview.onclick = () => {
      setRightPanelView("doc");
      setStageMode("preview");
    };
  }

  // Project Switcher & New Project Modal
  const projSelect = document.getElementById("project-select") as HTMLSelectElement | null;
  if (projSelect) {
    projSelect.onchange = async () => {
      const prevProjId = wb.SNAP?.active_project_id;
      if (prevProjId) {
        saveCanvasViewportStateToStorage(prevProjId);
      }
      const pid = projSelect.value;
      stopTimelinePlayback();
      wb.showAllWhatIfBranches = false;
      await callIpc("switch_project", { project_id: pid });
      restoreOrFitProjectCanvasViewport(pid);
      const proj = wb.SNAP?.projects.find((p) => p.project_id === pid);
      showToast(proj?.name ?? pid, "PROJECT");
    };
  }

  const newProjBtn = document.getElementById("new-project-btn");
  const createProjModal = document.getElementById("create-project-modal");
  const closeProjModalBtn = document.getElementById("close-project-modal-btn");
  const cancelProjModalBtn = document.getElementById("cancel-project-modal-btn");
  const createProjForm = document.getElementById("create-project-form") as HTMLFormElement | null;
  const newProjNameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
  const newProjIdInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
  const newProjDescInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;
  const newProjModeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
  const importMdZone = document.getElementById("new-proj-import-md-zone");
  const importMdInput = document.getElementById("new-proj-import-md-input") as HTMLInputElement | null;
  const importDirInput = document.getElementById("new-proj-import-dir-input") as HTMLInputElement | null;
  const importMdBtn = document.getElementById("new-proj-import-md-btn");
  const importDirBtn = document.getElementById("new-proj-import-dir-btn");
  const importMdStatus = document.getElementById("new-proj-import-md-status");
  const importMdClearBtn = document.getElementById("new-proj-import-md-clear-btn") as HTMLButtonElement | null;
  const importFileListEl = document.getElementById("new-proj-import-file-list");

  let pendingBatchImportFiles: BatchImportInputFile[] = [];

  const syncPendingImportedMdUi = () => {
    if (!importMdStatus) return;
    if (pendingBatchImportFiles.length === 0) {
      importMdZone?.classList.remove("has-files");
      importMdStatus.setAttribute("data-i18n", "modal.projImportMdEmpty");
      importMdStatus.textContent = t("modal.projImportMdEmpty");
      if (importMdClearBtn) importMdClearBtn.hidden = true;
      if (importFileListEl) {
        importFileListEl.hidden = true;
        importFileListEl.innerHTML = "";
      }
      if (importMdInput) importMdInput.value = "";
      if (importDirInput) importDirInput.value = "";
      return;
    }
    importMdZone?.classList.add("has-files");
    importMdStatus.removeAttribute("data-i18n");
    const names = pendingBatchImportFiles
      .slice(0, 4)
      .map((f) => f.webkitRelativePath || f.name)
      .join(", ");
    importMdStatus.textContent = tf("modal.projImportMdReady", {
      n: pendingBatchImportFiles.length,
      names: pendingBatchImportFiles.length > 4 ? `${names} ...` : names,
    });
    if (importMdClearBtn) importMdClearBtn.hidden = false;

    if (importFileListEl) {
      const curMode = newProjModeSelect?.value || "universal_core";
      const plan = planBatchProjectImport(pendingBatchImportFiles, curMode);
      const rows: string[] = [];
      for (const s of plan.sourceFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${s.relPath} → cases/${s.slug}.md</span><span class="ks-file-badge is-source">源文件 · AI 自动转化</span></div>`,
        );
      }
      for (const c of plan.caseFiles.filter((x) => !x.aiConverted)) {
        rows.push(
          `<div class="ks-import-file-row"><span>${c.relPath}</span><span class="ks-file-badge is-case">结构化卷宗</span></div>`,
        );
      }
      for (const p of plan.principleFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${p.relPath}</span><span class="ks-file-badge is-case">经验准则</span></div>`,
        );
      }
      for (const a of plan.assetFiles) {
        rows.push(
          `<div class="ks-import-file-row"><span>${a.relPath} (${a.mimeType})</span><span class="ks-file-badge is-asset">非MD资源兼容</span></div>`,
        );
      }
      importFileListEl.innerHTML = rows.join("");
      importFileListEl.hidden = rows.length === 0;
    }
  };

  const readFileListToBatchInput = async (
    fileList: FileList | null | undefined,
  ): Promise<BatchImportInputFile[]> => {
    if (!fileList || fileList.length === 0) return [];
    const loaded: BatchImportInputFile[] = [];
    for (const file of Array.from(fileList)) {
      const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      if (relPath.split("/").some((part) => part.startsWith("."))) {
        continue;
      }
      const classified = classifyImportedFile(relPath, null, file.type, file.size);
      if (classified.isReadableMarkdown) {
        const content = await file.text();
        loaded.push({
          name: file.name,
          webkitRelativePath: relPath !== file.name ? relPath : undefined,
          content,
          type: file.type,
          size: file.size,
        });
      } else {
        loaded.push({
          name: file.name,
          webkitRelativePath: relPath !== file.name ? relPath : undefined,
          content: null,
          type: file.type,
          size: file.size,
          dataRef: `asset://${relPath} (${file.size} bytes)`,
        });
      }
    }
    return loaded;
  };

  const handleSelectedBatchFiles = async (fileList: FileList | null | undefined, append = false) => {
    const loaded = await readFileListToBatchInput(fileList);
    if (loaded.length === 0) return;
    pendingBatchImportFiles = append ? [...pendingBatchImportFiles, ...loaded] : loaded;
    syncPendingImportedMdUi();

    if (!wb.createProjFieldsManuallyEdited) {
      const curMode = newProjModeSelect?.value || "universal_core";
      const plan = planBatchProjectImport(pendingBatchImportFiles, curMode);
      if (newProjNameInput) {
        newProjNameInput.value = plan.inferredProjectName;
      }
      if (newProjIdInput) {
        newProjIdInput.value = plan.inferredProjectSlug;
      }
    }
  };

  importMdBtn?.addEventListener("click", () => {
    importMdInput?.click();
  });
  importDirBtn?.addEventListener("click", () => {
    importDirInput?.click();
  });
  importMdInput?.addEventListener("change", () => {
    void handleSelectedBatchFiles(importMdInput.files, true);
  });
  importDirInput?.addEventListener("change", () => {
    void handleSelectedBatchFiles(importDirInput.files, true);
  });
  importMdClearBtn?.addEventListener("click", () => {
    pendingBatchImportFiles = [];
    syncPendingImportedMdUi();
  });
  importMdZone?.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    importMdZone.classList.add("drag-over");
  });
  importMdZone?.addEventListener("dragleave", () => {
    importMdZone.classList.remove("drag-over");
  });
  importMdZone?.addEventListener("drop", (ev) => {
    ev.preventDefault();
    importMdZone.classList.remove("drag-over");
    void handleSelectedBatchFiles(ev.dataTransfer?.files, true);
  });

  [newProjNameInput, newProjIdInput, newProjDescInput].forEach((inp) => {
    inp?.addEventListener("input", () => {
      wb.createProjFieldsManuallyEdited = true;
    });
  });

  document
    .querySelectorAll<HTMLElement>("#new-proj-theme-tabs [data-proj-theme-tab]")
    .forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const tabId = (tabBtn.dataset.projThemeTab || "universal") as ProjectThemeTabId;
        switchCreateProjectThemeTab(tabId, true);
      });
    });

  document
    .querySelectorAll<HTMLElement>("#new-proj-mode-cards [data-proj-mode-card]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const modeId = cardEl.dataset.projModeCard || "universal_core";
        applyCreateProjectModeSelection(modeId, true);
      });
    });

  newProjModeSelect?.addEventListener("change", () => {
    applyCreateProjectModeSelection(newProjModeSelect.value || "universal_core", true);
  });

  if (newProjBtn && createProjModal) {
    newProjBtn.onclick = () => {
      wb.createProjFieldsManuallyEdited = false;
      pendingBatchImportFiles = [];
      syncPendingImportedMdUi();
      const curMode = newProjModeSelect?.value || "universal_core";
      applyCreateProjectModeSelection(curMode, true);
      createProjModal.classList.add("open");
      newProjNameInput?.focus();
    };
  }
  if (closeProjModalBtn && createProjModal) {
    closeProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }
  if (cancelProjModalBtn && createProjModal) {
    cancelProjModalBtn.onclick = () => createProjModal.classList.remove("open");
  }

  const applyBatchPlanToActiveProject = async (
    projectId: string,
    plan: BatchProjectImportPlan,
    strategy: "overwrite" | "skip_existing" = "overwrite",
  ) => {
    if (plan.assetFiles.length > 0) {
      registerProjectAssets(projectId, plan.assetFiles);
    }
    for (const src of plan.sourceFiles) {
      cacheProjectFileContent(projectId, src.relPath, src.content);
      await callIpc("save_markdown_file", {
        rel_path: src.relPath,
        content: src.content,
      });
    }
    for (const prin of plan.principleFiles) {
      cacheProjectFileContent(projectId, prin.relPath, prin.content);
      await callIpc("save_markdown_file", {
        rel_path: prin.relPath,
        content: prin.content,
      });
    }
    let firstCasePath: string | null = null;
    for (const c of plan.caseFiles) {
      if (strategy === "skip_existing" && c.overwritesExisting) {
        continue;
      }
      cacheProjectFileContent(projectId, c.relPath, c.content);
      await callIpc("save_markdown_file", {
        rel_path: c.relPath,
        content: c.content,
      });
      if (!firstCasePath) {
        firstCasePath = c.relPath;
      }
    }
    if (firstCasePath) {
      await callIpc("open_markdown_file", { rel_path: firstCasePath });
    }
  };

  if (createProjForm && createProjModal) {
    createProjForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const idInput = document.getElementById("new-proj-id") as HTMLInputElement | null;
      const nameInput = document.getElementById("new-proj-name") as HTMLInputElement | null;
      const modeSelect = document.getElementById("new-proj-mode") as HTMLSelectElement | null;
      const descInput = document.getElementById("new-proj-desc") as HTMLInputElement | null;

      const project_id = idInput?.value.trim() || `proj-${Date.now()}`;
      const name = nameInput?.value.trim() || "New Keystave Project";
      const mode = modeSelect?.value || "universal_core";
      const description =
        descInput?.value.trim() || "Multi-document bi-temporal causal project";

      const filesToImport = [...pendingBatchImportFiles];
      pendingBatchImportFiles = [];
      syncPendingImportedMdUi();

      createProjModal.classList.remove("open");
      wb.showAllWhatIfBranches = false;
      await callIpc("create_project", { project_id, name, mode, description });

      if (filesToImport.length > 0) {
        const plan = planBatchProjectImport(filesToImport, mode, []);
        await applyBatchPlanToActiveProject(project_id, plan, "overwrite");
      }

      resetCameraViewAndFit(true);
      showToast(name, "NEW PROJECT");
    };
  }

  // Repeatable In-App AI Auto-Conversion Button (#ai-convert-sources-btn), Secondary Confirm Popover (#ai-convert-confirm-popover), & Overwrite Prompt Modal (#ai-convert-overwrite-modal)
  const aiConvertBtn = document.getElementById("ai-convert-sources-btn") as HTMLButtonElement | null;
  const aiConvertConfirmPopoverEl = document.getElementById("ai-convert-confirm-popover");
  const aiConvertModal = document.getElementById("ai-convert-overwrite-modal");
  const closeAiConvertModalBtn = document.getElementById("close-ai-convert-modal-btn");
  const cancelAiConvertModalBtn = document.getElementById("cancel-ai-convert-modal-btn");
  const skipOverwriteAiConvertBtn = document.getElementById("skip-overwrite-ai-convert-btn") as HTMLButtonElement | null;
  const confirmOverwriteAiConvertBtn = document.getElementById("confirm-overwrite-ai-convert-btn") as HTMLButtonElement | null;
  const aiConvertWarningEl = document.getElementById("ai-convert-overwrite-warning");
  const aiConvertTargetListEl = document.getElementById("ai-convert-target-list");
  const aiConvertImportFilesBtn = document.getElementById("ai-convert-import-files-btn");
  const aiConvertImportDirBtn = document.getElementById("ai-convert-import-dir-btn");

  let activeAiConversionPlan: AiConversionPlan | null = null;
  let aiConvertPopoverState: AiConvertConfirmPopoverState = {
    isOpen: false,
    byokReady: false,
    targetCount: 0,
    conflictCount: 0,
    newCount: 0,
  };

  const closeAiConvertConfirmPopover = (reason: "close" | "confirm" | "cancel" = "close") => {
    aiConvertPopoverState = stepAiConvertConfirmPopoverState(aiConvertPopoverState, {
      type: reason,
    });
    if (aiConvertConfirmPopoverEl) {
      aiConvertConfirmPopoverEl.classList.remove("open");
      aiConvertConfirmPopoverEl.setAttribute("data-confirm-open", "false");
      aiConvertConfirmPopoverEl.hidden = true;
    }
    if (aiConvertBtn) {
      aiConvertBtn.classList.remove("active");
      aiConvertBtn.setAttribute("aria-expanded", "false");
    }
  };

  const renderAiConversionModalTargets = (plan: AiConversionPlan) => {
    if (aiConvertWarningEl) {
      aiConvertWarningEl.hidden = !plan.requiresOverwriteConfirmation;
    }
    if (skipOverwriteAiConvertBtn) {
      skipOverwriteAiConvertBtn.hidden = plan.newCasePaths.length === 0 || !plan.requiresOverwriteConfirmation;
    }
    if (aiConvertTargetListEl) {
      if (plan.targets.length === 0) {
        aiConvertTargetListEl.innerHTML = `<div class="ks-ai-convert-row"><span>当前项目暂无 sources/*.md 源文件，可点击上方按钮追加导入文件或目录</span></div>`;
      } else {
        aiConvertTargetListEl.innerHTML = plan.targets
          .map(
            (tItem) =>
              `<div class="ks-ai-convert-row"><span>${tItem.sourceRelPath} → ${tItem.caseRelPath}</span><span class="ks-file-badge ${tItem.alreadyExists ? "is-conflict" : "is-case"}">${tItem.alreadyExists ? "已存在 · 覆盖提醒" : "新增 AI 转化"}</span></div>`,
          )
          .join("");
      }
    }
  };

  const executeAiConversionTargets = async (
    plan: AiConversionPlan,
    strategy: "overwrite" | "skip_existing",
  ) => {
    closeAiConvertConfirmPopover("confirm");
    const projId = wb.SNAP?.active_project_id || "default";
    const itemsToWrite =
      strategy === "skip_existing"
        ? plan.targets.filter((tItem) => !tItem.alreadyExists)
        : plan.targets;
    if (itemsToWrite.length === 0) {
      aiConvertModal?.classList.remove("open");
      showToast(t("modal.aiConvertNoSourcesToast"), "AI CONVERT");
      return;
    }
    let lastCasePath: string | null = null;
    for (const item of itemsToWrite) {
      cacheProjectFileContent(projId, item.sourceRelPath, item.sourceContent);
      cacheProjectFileContent(projId, item.caseRelPath, item.generatedCaseContent);
      await callIpc("save_markdown_file", {
        rel_path: item.caseRelPath,
        content: item.generatedCaseContent,
      });
      lastCasePath = item.caseRelPath;
    }
    if (lastCasePath) {
      await callIpc("open_markdown_file", { rel_path: lastCasePath });
    }
    aiConvertModal?.classList.remove("open");
    showToast(t("modal.aiConvertSuccessToast"), "AI CONVERT");
  };

  const renderAndOpenAiConvertConfirmPopover = (plan: AiConversionPlan) => {
    if (!aiConvertConfirmPopoverEl || !aiConvertBtn) return;
    const rect = aiConvertBtn.getBoundingClientRect();
    const popW = 284;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
    const top = Math.max(44, rect.bottom + 6);
    aiConvertConfirmPopoverEl.style.left = `${Math.round(left)}px`;
    aiConvertConfirmPopoverEl.style.top = `${Math.round(top)}px`;

    const hasTargets = plan.targets.length > 0;
    const hasConflicts = plan.conflictCasePaths.length > 0;
    const canSkipExisting = hasConflicts && plan.newCasePaths.length > 0;
    const previewHtml = hasTargets
      ? `<div class="ai-convert-confirm-popover-meta">${plan.targets
          .slice(0, 4)
          .map(
            (tItem) =>
              `<div class="ai-convert-confirm-target-row"><span>${escapeHtml(tItem.sourceRelPath)} → ${escapeHtml(tItem.caseRelPath)}</span><span class="ks-file-badge ${tItem.alreadyExists ? "is-conflict" : "is-case"}">${tItem.alreadyExists ? "覆盖" : "新增"}</span></div>`,
          )
          .join("")}${plan.targets.length > 4 ? `<div class="ai-convert-confirm-target-row"><span>… 共 ${plan.targets.length} 个源文件</span></div>` : ""}</div>`
      : "";

    aiConvertConfirmPopoverEl.innerHTML = `
      <div class="ai-convert-confirm-popover-header">
        <span class="ai-convert-confirm-popover-dot" aria-hidden="true"></span>
        <span>确认执行 AI 转化？</span>
      </div>
      <div class="ai-convert-confirm-popover-desc">${
        hasTargets
          ? `即将把当前项目的 <strong>${plan.targets.length}</strong> 个随写笔记 (<code>sources/*.md</code>) 转化为结构化核心文档 (<code>cases/*.md</code>)。`
          : `当前项目暂无可转化的随写笔记 (<code>sources/*.md</code>)，可打开批量转化面板追加导入文件或目录。`
      }</div>
      ${previewHtml}
      ${
        hasConflicts
          ? `<div class="ai-convert-confirm-popover-warning">检测到 ${plan.conflictCasePaths.length} 个同名核心文档已存在，确认继续将覆盖原文件（支持随时 Undo 回滚）。</div>`
          : ""
      }
      <div class="ai-convert-confirm-popover-actions">
        <button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="cancel">取消</button>
        <button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="open-modal">详情 / 导入</button>
        ${
          canSkipExisting
            ? `<button type="button" class="ai-convert-confirm-btn" data-ai-popover-action="skip-existing">仅新增 (${plan.newCasePaths.length})</button>`
            : ""
        }
        ${
          hasTargets
            ? `<button type="button" class="ai-convert-confirm-btn is-primary" data-ai-popover-action="confirm">${hasConflicts ? "确认覆盖转化" : "确认转化"}</button>`
            : ""
        }
      </div>
    `;

    aiConvertConfirmPopoverEl.hidden = false;
    aiConvertConfirmPopoverEl.setAttribute("data-confirm-open", "true");
    aiConvertConfirmPopoverEl.classList.add("open");
    aiConvertBtn.classList.add("active");
    aiConvertBtn.setAttribute("aria-expanded", "true");

    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="cancel"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAiConvertConfirmPopover("cancel");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="open-modal"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAiConvertConfirmPopover("close");
        renderAiConversionModalTargets(plan);
        aiConvertModal?.classList.add("open");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="skip-existing"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void executeAiConversionTargets(plan, "skip_existing");
      });
    aiConvertConfirmPopoverEl
      .querySelector('[data-ai-popover-action="confirm"]')
      ?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void executeAiConversionTargets(plan, "overwrite");
      });
  };

  aiConvertBtn?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const byokReady = isAiConversionReady(wb.SNAP);
    if (!byokReady || aiConvertBtn.disabled) {
      closeAiConvertConfirmPopover("close");
      return;
    }
    const projId = wb.SNAP?.active_project_id || "default";
    if (wb.SNAP?.active_file_path && wb.SNAP?.active_file_content) {
      cacheProjectFileContent(projId, wb.SNAP.active_file_path, wb.SNAP.active_file_content);
    }
    const plan = evaluateAiConversionPlan(wb.SNAP);
    activeAiConversionPlan = plan;
    aiConvertPopoverState = stepAiConvertConfirmPopoverState(aiConvertPopoverState, {
      type: "toggle",
      byokReady,
      plan,
    });
    if (aiConvertPopoverState.isOpen) {
      renderAndOpenAiConvertConfirmPopover(plan);
    } else {
      closeAiConvertConfirmPopover("close");
    }
  });

  aiConvertImportFilesBtn?.addEventListener("click", () => {
    const tmpInput = document.createElement("input");
    tmpInput.type = "file";
    tmpInput.multiple = true;
    tmpInput.accept = ".md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.svg,.pdf,.csv,.json,*/*";
    tmpInput.onchange = async () => {
      const projId = wb.SNAP?.active_project_id || "default";
      const activeProj = wb.SNAP?.projects?.find((p) => p.project_id === projId);
      const mode = activeProj?.mode || "universal_core";
      const existingPaths = (wb.SNAP?.vault_files ?? []).map((f) => f.rel_path);
      const loaded = await readFileListToBatchInput(tmpInput.files);
      if (loaded.length === 0) return;
      const batchPlan = planBatchProjectImport(loaded, mode, existingPaths);
      for (const src of batchPlan.sourceFiles) {
        cacheProjectFileContent(projId, src.relPath, src.content);
        await callIpc("save_markdown_file", { rel_path: src.relPath, content: src.content });
      }
      if (batchPlan.assetFiles.length > 0) {
        registerProjectAssets(projId, batchPlan.assetFiles);
      }
      activeAiConversionPlan = evaluateAiConversionPlan(wb.SNAP);
      renderAiConversionModalTargets(activeAiConversionPlan);
    };
    tmpInput.click();
  });

  aiConvertImportDirBtn?.addEventListener("click", () => {
    const tmpInput = document.createElement("input") as HTMLInputElement & { webkitdirectory?: boolean };
    tmpInput.type = "file";
    tmpInput.multiple = true;
    tmpInput.webkitdirectory = true;
    tmpInput.onchange = async () => {
      const projId = wb.SNAP?.active_project_id || "default";
      const activeProj = wb.SNAP?.projects?.find((p) => p.project_id === projId);
      const mode = activeProj?.mode || "universal_core";
      const existingPaths = (wb.SNAP?.vault_files ?? []).map((f) => f.rel_path);
      const loaded = await readFileListToBatchInput(tmpInput.files);
      if (loaded.length === 0) return;
      const batchPlan = planBatchProjectImport(loaded, mode, existingPaths);
      for (const src of batchPlan.sourceFiles) {
        cacheProjectFileContent(projId, src.relPath, src.content);
        await callIpc("save_markdown_file", { rel_path: src.relPath, content: src.content });
      }
      if (batchPlan.assetFiles.length > 0) {
        registerProjectAssets(projId, batchPlan.assetFiles);
      }
      activeAiConversionPlan = evaluateAiConversionPlan(wb.SNAP);
      renderAiConversionModalTargets(activeAiConversionPlan);
    };
    tmpInput.click();
  });

  closeAiConvertModalBtn?.addEventListener("click", () => aiConvertModal?.classList.remove("open"));
  cancelAiConvertModalBtn?.addEventListener("click", () => aiConvertModal?.classList.remove("open"));
  skipOverwriteAiConvertBtn?.addEventListener("click", () => {
    if (activeAiConversionPlan) {
      void executeAiConversionTargets(activeAiConversionPlan, "skip_existing");
    }
  });
  confirmOverwriteAiConvertBtn?.addEventListener("click", () => {
    if (activeAiConversionPlan) {
      void executeAiConversionTargets(activeAiConversionPlan, "overwrite");
    }
  });

  // Desktop Top-Right Export Button & Multi-File Export Project Modal
  const topExportBtn = document.getElementById("top-export-project-btn");
  const exportProjModal = document.getElementById("export-project-modal");
  const closeExportModalBtn = document.getElementById("close-export-modal-btn");
  const cancelExportModalBtn = document.getElementById("cancel-export-modal-btn");
  const copyExportMdBtn = document.getElementById("copy-export-markdown-btn");
  const confirmExportBtn = document.getElementById("confirm-export-project-btn");
  const exportSummaryEl = document.getElementById("export-project-summary");
  const exportIncludeSourcesCb = document.getElementById("export-include-sources-cb") as HTMLInputElement | null;
  const exportIncludeDerivedCb = document.getElementById("export-include-derived-cb") as HTMLInputElement | null;
  const exportIncludeAssetsCb = document.getElementById("export-include-assets-cb") as HTMLInputElement | null;
  const exportFileListPreviewEl = document.getElementById("export-file-list-preview");
  let activeExportScope: ProjectExportScope = "sources_only";

  const getActiveExportOptions = (): ProjectExportOptions => ({
    includeSources: exportIncludeSourcesCb ? exportIncludeSourcesCb.checked : true,
    includeDerived: exportIncludeDerivedCb ? exportIncludeDerivedCb.checked : activeExportScope === "project_bundle",
    includeAssets: exportIncludeAssetsCb ? exportIncludeAssetsCb.checked : true,
  });

  const renderExportFilePreview = () => {
    if (!exportFileListPreviewEl) return;
    const pkg = buildProjectExportPackage(wb.SNAP, activeExportScope, getActiveExportOptions());
    if (exportSummaryEl) {
      exportSummaryEl.textContent = `${pkg.projectId} · 共导出 ${pkg.files.length} 个文件`;
    }
    exportFileListPreviewEl.innerHTML = pkg.files
      .map((f) => {
        const badgeLabel =
          f.category === "source_md"
            ? "源文件 .md"
            : f.category === "derived_case_md"
              ? "结构化卷宗 .md"
              : f.category === "derived_principle_md"
                ? "经验准则 .md"
                : f.category === "non_md_asset"
                  ? "非MD资源"
                  : "项目清单";
        const badgeCls =
          f.category === "source_md"
            ? "is-source"
            : f.category === "non_md_asset"
              ? "is-asset"
              : "is-case";
        return `<div class="ks-export-file-row"><span>${f.relPath}</span><span class="ks-file-badge ${badgeCls}">${badgeLabel}</span></div>`;
      })
      .join("");
  };

  const syncExportScopeCards = (scope: ProjectExportScope) => {
    activeExportScope = scope;
    document
      .querySelectorAll<HTMLElement>("#export-scope-cards [data-export-scope]")
      .forEach((cardEl) => {
        const isMatch = cardEl.dataset.exportScope === scope;
        cardEl.classList.toggle("active", isMatch);
        cardEl.setAttribute("aria-checked", isMatch ? "true" : "false");
      });
    if (exportIncludeSourcesCb && exportIncludeDerivedCb) {
      if (scope === "sources_only") {
        exportIncludeSourcesCb.checked = true;
        exportIncludeDerivedCb.checked = false;
      } else if (scope === "project_bundle") {
        exportIncludeSourcesCb.checked = true;
        exportIncludeDerivedCb.checked = true;
      }
    }
    renderExportFilePreview();
  };

  document
    .querySelectorAll<HTMLElement>("#export-scope-cards [data-export-scope]")
    .forEach((cardEl) => {
      cardEl.addEventListener("click", () => {
        const raw = cardEl.dataset.exportScope;
        const scope: ProjectExportScope =
          raw === "project_bundle" ? "project_bundle" : raw === "active_doc" ? "active_doc" : "sources_only";
        syncExportScopeCards(scope);
      });
    });

  [exportIncludeSourcesCb, exportIncludeDerivedCb, exportIncludeAssetsCb].forEach((cb) => {
    cb?.addEventListener("change", () => {
      renderExportFilePreview();
    });
  });

  if (topExportBtn && exportProjModal) {
    topExportBtn.onclick = () => {
      const projId = wb.SNAP?.active_project_id || "default";
      if (wb.SNAP?.active_file_path && wb.SNAP?.active_file_content) {
        cacheProjectFileContent(projId, wb.SNAP.active_file_path, wb.SNAP.active_file_content);
      }
      syncExportScopeCards(activeExportScope);
      exportProjModal.classList.add("open");
    };
  }
  closeExportModalBtn?.addEventListener("click", () => exportProjModal?.classList.remove("open"));
  cancelExportModalBtn?.addEventListener("click", () => exportProjModal?.classList.remove("open"));

  copyExportMdBtn?.addEventListener("click", async () => {
    const exported = buildProjectExportMarkdown(wb.SNAP, activeExportScope, getActiveExportOptions());
    try {
      await navigator.clipboard?.writeText(exported.markdown);
    } catch {
      // ignore clipboard permission fallback in headless tests
    }
    exportProjModal?.classList.remove("open");
    showToast(t("modal.exportCopiedToast"), "EXPORT");
  });

  confirmExportBtn?.addEventListener("click", () => {
    const pkg = buildProjectExportPackage(wb.SNAP, activeExportScope, getActiveExportOptions());
    if (typeof document !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      for (const fileEntry of pkg.files) {
        const blob = new Blob([fileEntry.content], {
          type: `${fileEntry.mimeType};charset=utf-8`,
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileEntry.relPath.replace(/\//g, "__");
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    }
    exportProjModal?.classList.remove("open");
    showToast(t("modal.exportDownloadedToast"), "EXPORT");
  });

  // Canvas Scope Toggle + Hover Droplist Select (`全部文档` ⇄ `当前文档`: dims & disables other documents in place)
  const applyCanvasDocScope = (nextScope: CanvasDocScopeMode) => {
    wb.canvasScope = nextScope;
    if (wb.canvasScope === "file") {
      wb.hoveredNodeId = null;
      wb.hoveredTerritoryId = null;
    }
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.38);
    syncWorkspaceUi();
    resetCameraViewAndFit(false);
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

  const overviewBtn = document.getElementById("toggle-project-overview-btn");
  const overviewDrawerEl = document.getElementById("project-overview-drawer");
  const clearOverviewHoverCloseTimer = () => {
    if (wb.overviewHoverCloseTimer) {
      clearTimeout(wb.overviewHoverCloseTimer);
      wb.overviewHoverCloseTimer = null;
    }
  };
  const scheduleOverviewHoverClose = () => {
    clearOverviewHoverCloseTimer();
    wb.overviewHoverCloseTimer = setTimeout(() => {
      wb.overviewHoverCloseTimer = null;
      applyProjectOverviewState("hover_leave_timeout");
    }, 130);
  };
  if (overviewBtn) {
    overviewBtn.addEventListener("mouseenter", () => {
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("hover_enter");
    });
    overviewBtn.addEventListener("mouseleave", () => {
      scheduleOverviewHoverClose();
    });
    overviewBtn.onclick = (ev) => {
      ev.stopPropagation();
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("click_toggle");
    };
  }
  if (overviewDrawerEl) {
    overviewDrawerEl.addEventListener("mouseenter", () => {
      clearOverviewHoverCloseTimer();
      applyProjectOverviewState("hover_enter");
    });
    overviewDrawerEl.addEventListener("mouseleave", () => {
      scheduleOverviewHoverClose();
    });
    overviewDrawerEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
    });
  }
  document.addEventListener("mousedown", (ev) => {
    if (!wb.showProjectOverviewDrawer) return;
    const target = ev.target as Node | null;
    if (
      target &&
      (overviewBtn?.contains(target) || overviewDrawerEl?.contains(target))
    ) {
      return;
    }
    clearOverviewHoverCloseTimer();
    applyProjectOverviewState("dismiss");
  });

  const toggleYamlBtn = document.getElementById("toggle-raw-yaml-btn");
  if (toggleYamlBtn) {
    toggleYamlBtn.onclick = () => {
      wb.showRawYamlDrawer = !wb.showRawYamlDrawer;
      toggleYamlBtn.classList.toggle("active", wb.showRawYamlDrawer);
      const yamlPre = document.getElementById("obs-raw-yaml-pre");
      if (yamlPre) {
        yamlPre.style.display = wb.showRawYamlDrawer ? "block" : "none";
      }
    };
  }

  // The zoom percentage doubles as the "reset view" control (no separate icon button).
  const zoomReadoutBtn = document.getElementById("canvas-zoom-label");
  if (zoomReadoutBtn) {
    zoomReadoutBtn.onclick = (ev) => {
      ev.stopPropagation();
      resetCameraViewAndFit(true);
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

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  const settingsThemeSelect = document.getElementById(
    "settings-theme-select",
  ) as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.onchange = () => {
      if (settingsThemeSelect) settingsThemeSelect.value = themeSelect.value;
      void callIpc("set_visual_theme", { theme_id: themeSelect.value });
    };
  }
  if (settingsThemeSelect) {
    settingsThemeSelect.onchange = () => {
      if (themeSelect) themeSelect.value = settingsThemeSelect.value;
      void callIpc("set_visual_theme", { theme_id: settingsThemeSelect.value });
    };
  }

  // Mutation History Diff Panel Actions (`#diff-revert-mutation-btn` & `#diff-close-btn`)
  const diffRevertBtn = document.getElementById(
    "diff-revert-mutation-btn",
  ) as HTMLButtonElement | null;
  const diffCloseBtn = document.getElementById("diff-close-btn") as HTMLButtonElement | null;
  if (diffRevertBtn) {
    diffRevertBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const mutId = wb.activeDiffMutationId;
      closeMutationDiffInDrawer();
      await callIpc("undo_last_mutation", mutId ? { mutation_id: mutId } : {});
      renderWhatIfBottomDock(true);
      showToast(t("diff.revertedToast"), "UNDO");
    };
  }
  if (diffCloseBtn) {
    diffCloseBtn.onclick = (ev) => {
      ev.stopPropagation();
      closeMutationDiffInDrawer();
    };
  }

  // Bottom Dock What-If Parallel Sandbox Controls & Create What-If Modal
  const whatifMainBtn = document.getElementById(
    "whatif-main-branch-btn",
  ) as HTMLButtonElement | null;
  const whatifShowAllBtn = document.getElementById(
    "whatif-show-all-toggle-btn",
  ) as HTMLButtonElement | null;
  const whatifActivePill = document.getElementById(
    "whatif-active-branch-pill",
  ) as HTMLButtonElement | null;
  const whatifNewBranchBtn = document.getElementById(
    "whatif-new-branch-btn",
  ) as HTMLButtonElement | null;

  if (whatifMainBtn) {
    whatifMainBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = wb.SNAP?.active_branch_id || "main";
      const wasShowAll = wb.showAllWhatIfBranches;
      const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
        { type: "switch_main" },
      );
      wb.showAllWhatIfBranches = next.showAllBranches;
      await callIpc("set_active_branch", {
        branch_id: next.activeBranchId,
        compare_with_main: true,
      });
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "main",
        pivotNodeId: prevDetail?.pivot_node_id,
        fromCompareAll: wasShowAll,
      });
      showToast(t("whatif.switchedMainToast"), "MAIN");
    };
  }
  if (whatifShowAllBtn) {
    whatifShowAllBtn.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = wb.SNAP?.active_branch_id || "main";
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
        { type: "toggle_show_all" },
      );
      wb.showAllWhatIfBranches = next.showAllBranches;
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.55);
      if (wb.SNAP?.scene?.nodes) {
        for (const n of wb.SNAP.scene.nodes) {
          if (n.branch_id !== "main") {
            const cleanId = n.node_id.replace(/^#/, "");
            const key = `${cleanId}::${n.branch_id}`;
            const cur = wb.nodeTemporalStateMap.get(key);
            if (cur) {
              cur.pulse = 0.9;
            }
          }
        }
      }
      if (prevBranch !== next.activeBranchId) {
        await callIpc("set_active_branch", {
          branch_id: next.activeBranchId,
          compare_with_main: true,
        });
      }
      renderWhatIfBottomDock(true);
      if (wb.showAllWhatIfBranches) {
        focusWhatIfScenarioOnCanvas({ kind: "compare-all" });
      } else if (next.activeBranchId !== "main") {
        focusWhatIfScenarioOnCanvas({ kind: "branch", branchId: next.activeBranchId });
      } else {
        focusWhatIfScenarioOnCanvas({ kind: "main", fromCompareAll: true });
      }
      showToast(
        wb.showAllWhatIfBranches ? t("whatif.showAllOnToast") : t("whatif.showAllOffToast"),
        "WHAT-IF",
      );
    };
  }
  if (whatifActivePill) {
    whatifActivePill.onclick = async (ev) => {
      ev.stopPropagation();
      const prevBranch = wb.SNAP?.active_branch_id || "main";
      const wasShowAll = wb.showAllWhatIfBranches;
      const prevDetail = getResolvedWhatIfDetails().find((d) => d.branch_id === prevBranch);
      const next = stepWhatIfViewState(
        { activeBranchId: prevBranch, showAllBranches: wb.showAllWhatIfBranches },
        { type: "click_status_pill" },
      );
      if (!next.changed) return;
      wb.showAllWhatIfBranches = next.showAllBranches;
      if (prevBranch !== next.activeBranchId) {
        await callIpc("set_active_branch", {
          branch_id: next.activeBranchId,
          compare_with_main: true,
        });
      }
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "main",
        pivotNodeId: prevDetail?.pivot_node_id,
        fromCompareAll: wasShowAll,
      });
      showToast(t("whatif.switchedMainToast"), "MAIN");
    };
  }
  if (whatifNewBranchBtn) {
    whatifNewBranchBtn.onclick = (ev) => {
      ev.stopPropagation();
      openCreateWhatIfModal();
    };
  }

  const createWhatIfModal = document.getElementById("create-whatif-modal");
  const createWhatIfForm = document.getElementById(
    "create-whatif-form",
  ) as HTMLFormElement | null;
  const whatifSlugInput = document.getElementById(
    "whatif-slug-input",
  ) as HTMLInputElement | null;
  const whatifPivotSelect = document.getElementById(
    "whatif-pivot-select",
  ) as HTMLSelectElement | null;
  const whatifHypothesisInput = document.getElementById(
    "whatif-hypothesis-input",
  ) as HTMLTextAreaElement | null;
  const whatifDecisionInput = document.getElementById(
    "whatif-decision-input",
  ) as HTMLInputElement | null;
  const whatifBranchPreview = document.getElementById("whatif-branch-preview");

  whatifSlugInput?.addEventListener("input", () => {
    const cleaned = whatifSlugInput.value
      .trim()
      .toLowerCase()
      .replace(/^what-if\//i, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (whatifBranchPreview) {
      whatifBranchPreview.textContent = `what-if/${cleaned || "counterfactual-1"}`;
    }
  });

  document.getElementById("close-whatif-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createWhatIfModal?.classList.remove("open");
  });
  document.getElementById("cancel-whatif-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createWhatIfModal?.classList.remove("open");
  });

  if (createWhatIfForm && createWhatIfModal) {
    createWhatIfForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const rawSlug = whatifSlugInput?.value.trim() || "counterfactual-1";
      const slug =
        rawSlug
          .toLowerCase()
          .replace(/^what-if\//i, "")
          .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "counterfactual-1";
      const pivotNodeId =
        whatifPivotSelect?.value ||
        wb.focusedNodeId ||
        wb.SNAP?.scene.nodes[0]?.node_id ||
        "f-101";
      const hypothesis =
        whatifHypothesisInput?.value.trim() ||
        (wb.currentLang === "zh"
          ? `围绕 [${pivotNodeId}] 的平行推演假设`
          : `What-If hypothesis anchored on [${pivotNodeId}]`);
      const decisionContent =
        whatifDecisionInput?.value.trim() ||
        (wb.currentLang === "zh"
          ? "分阶段签署里程碑协议并保留退路条款"
          : "Sign staged milestone contract with fallback clause");

      createWhatIfModal.classList.remove("open");
      wb.showAllWhatIfBranches = false;
      const createdBranchId = `what-if/${slug}`;
      await callIpc("create_what_if_branch", {
        branch_slug: slug,
        pivot_node_id: pivotNodeId,
        title: slug,
        hypothesis,
        decision_content: decisionContent,
      });
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId: createdBranchId,
        pivotNodeId,
      });
      showToast(`${t("whatif.createdToast")}: ${createdBranchId}`, "WHAT-IF");
    };
  }

  // Counterfactual Sandbox Step Append / Edit Modal (`#whatif-step-modal`)
  const whatifStepModal = document.getElementById("whatif-step-modal");
  const whatifStepForm = document.getElementById("whatif-step-form") as HTMLFormElement | null;
  document.getElementById("close-whatif-step-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    whatifStepModal?.classList.remove("open");
  });
  document.getElementById("cancel-whatif-step-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    whatifStepModal?.classList.remove("open");
  });

  if (whatifStepForm && whatifStepModal) {
    whatifStepForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const branchInput = document.getElementById(
        "whatif-step-branch-input",
      ) as HTMLInputElement | null;
      const nodeIdInput = document.getElementById(
        "whatif-step-node-id-input",
      ) as HTMLInputElement | null;
      const targetSelect = document.getElementById(
        "whatif-step-target-select",
      ) as HTMLSelectElement | null;
      const relationSelect = document.getElementById(
        "whatif-step-relation-select",
      ) as HTMLSelectElement | null;
      const typeSelect = document.getElementById(
        "whatif-step-type-select",
      ) as HTMLSelectElement | null;
      const contentInput = document.getElementById(
        "whatif-step-content-input",
      ) as HTMLTextAreaElement | null;

      const branchId = (
        branchInput?.value.trim() ||
        (wb.SNAP?.active_branch_id !== "main" ? wb.SNAP?.active_branch_id : "") ||
        ""
      ).trim();
      if (!branchId || branchId === "main") {
        whatifStepModal.classList.remove("open");
        return;
      }

      const editNodeId = nodeIdInput?.value.trim().replace(/^#/, "") || "";
      const detail = getResolvedWhatIfDetails().find((d) => d.branch_id === branchId);
      const targetNodeId =
        targetSelect?.value.trim() ||
        detail?.pivot_node_id ||
        wb.focusedNodeId ||
        wb.SNAP?.scene.nodes[0]?.node_id ||
        "f-101";
      const relation = (relationSelect?.value.trim() || "causes") as WhatIfStepRelationKind;
      const nodeType = typeSelect?.value.trim() || "outcome";
      const content =
        contentInput?.value.trim() ||
        (wb.currentLang === "zh"
          ? `基于 ${targetNodeId} 的后续推演节点`
          : `Counterfactual step derived from ${targetNodeId}`);

      whatifStepModal.classList.remove("open");
      await callIpc("upsert_what_if_node", {
        branch_id: branchId,
        case_id: detail?.case_id || undefined,
        node_id: editNodeId || undefined,
        node_type: nodeType,
        content,
        target_node_id: targetNodeId,
        relation,
      });
      renderWhatIfBottomDock(true);
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId,
        pivotNodeId: targetNodeId,
      });
      showToast(
        editNodeId ? t("whatif.stepUpdatedToast") : t("whatif.stepAddedToast"),
        "WHAT-IF",
      );
    };
  }

  // Unified Modal Backdrop Click & Cancel Button Wiring for all `.ks-modal-backdrop` dialogs
  const closeAllKsModals = (): boolean => {
    closeActiveCustomSelect();
    let closedAny = false;
    document
      .querySelectorAll<HTMLElement & { _cleanupModal?: () => void }>(".ks-modal-backdrop.open")
      .forEach((m) => {
        if (m.dataset.pluginModal === "true") {
          m._cleanupModal?.();
          m.remove();
        } else {
          m.classList.remove("open");
        }
        closedAny = true;
      });
    return closedAny;
  };

  document.querySelectorAll<HTMLElement>(".ks-modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) {
        closeActiveCustomSelect();
        backdrop.classList.remove("open");
      }
    });
  });

  document.getElementById("cancel-project-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createProjModal?.classList.remove("open");
  });

  // Unified Create Case / Source Document Dialog (`#create-doc-modal`)
  const createDocModal = document.getElementById("create-doc-modal");
  const createDocForm = document.getElementById("create-doc-form") as HTMLFormElement | null;
  const docTitleInput = document.getElementById("new-doc-title") as HTMLInputElement | null;
  const docSlugInput = document.getElementById("new-doc-slug") as HTMLInputElement | null;
  const docPathPreview = document.getElementById("new-doc-path-preview");
  const docPathPrefix = document.getElementById("new-doc-path-prefix");
  const docSourceFields = document.getElementById("new-doc-source-fields");
  const docLinkedCaseSelect = document.getElementById(
    "new-doc-linked-case",
  ) as HTMLSelectElement | null;
  const docBodyTextarea = document.getElementById("new-doc-body") as HTMLTextAreaElement | null;
  const docKindHint = document.getElementById("create-doc-kind-hint");
  const docSubmitLabel = document.getElementById("submit-doc-modal-label");

  let activeDocModalKind: "case" | "source" = "case";
  let docSlugManuallyEdited = false;

  const sanitizeDocSlug = (raw: string, fallback: string): string => {
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/\.md$/i, "")
      .replace(/^[a-z0-9_-]+\/(?:cases|sources)\//i, "")
      .replace(/^(?:cases|sources)\//i, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return cleaned || fallback;
  };

  const syncDocPathPreview = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    const fallback = activeDocModalKind === "source" ? `${dateStr}-field-note` : "2026-q4-strategy";
    const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallback);
    const projId = wb.SNAP?.active_project_id || "proj-2025-venture";
    const prefix = activeDocModalKind === "source" ? "sources" : "cases";
    if (docPathPrefix) {
      docPathPrefix.textContent = `${projId}/${prefix}/`;
    }
    if (docPathPreview) {
      docPathPreview.textContent = `${projId}/${prefix}/${slug}.md`;
    }
  };

  const syncCreateDocModalKindUi = (kind: "case" | "source", resetDefaults = true) => {
    const isTabSwitch = activeDocModalKind !== kind;
    activeDocModalKind = kind;
    closeActiveCustomSelect();
    createDocModal?.setAttribute("data-doc-modal-kind", kind);
    createDocModal
      ?.querySelectorAll<HTMLElement>("[data-doc-kind-tab]")
      .forEach((tabBtn) => {
        tabBtn.classList.toggle("active", tabBtn.dataset.docKindTab === kind);
      });

    if (docKindHint) {
      if (isTabSwitch) {
        docKindHint.style.opacity = "0";
        docKindHint.style.transform = "translateY(-2px)";
        requestAnimationFrame(() => {
          if (!docKindHint) return;
          docKindHint.textContent = t(kind === "source" ? "modal.sourceHint" : "modal.caseHint");
          docKindHint.style.opacity = "1";
          docKindHint.style.transform = "translateY(0)";
        });
      } else {
        docKindHint.textContent = t(kind === "source" ? "modal.sourceHint" : "modal.caseHint");
      }
    }
    if (docSubmitLabel) {
      docSubmitLabel.textContent = t(
        kind === "source" ? "modal.createSourceBtn" : "modal.createCaseBtn",
      );
    }
    if (docSourceFields) {
      docSourceFields.classList.toggle("open", kind === "source");
    }

    if (docLinkedCaseSelect && wb.SNAP) {
      const caseFiles = wb.SNAP.vault_files.filter((f) => f.kind === "case");
      const activeCase =
        caseFiles.find((f) => f.rel_path === wb.SNAP?.active_file_path) ?? caseFiles[0];
      docLinkedCaseSelect.innerHTML = caseFiles
        .map(
          (cf) =>
            `<option value="${escapeHtml(cf.id)}" ${cf.id === activeCase?.id ? "selected" : ""}>${escapeHtml(cf.title)} (${escapeHtml(cf.id)})</option>`,
        )
        .join("");
    }
    refreshAllCustomSelects();

    if (resetDefaults) {
      docSlugManuallyEdited = false;
      const dateStr = new Date().toISOString().slice(0, 10);
      const existingCount =
        (wb.SNAP?.vault_files.filter((f) => f.kind === kind).length ?? 0) + 1;
      if (kind === "source") {
        if (docTitleInput) {
          docTitleInput.value =
            wb.currentLang === "zh"
              ? `${dateStr} 随写与会议原始记录 #${existingCount}`
              : `${dateStr} Field & Meeting Note #${existingCount}`;
        }
        if (docSlugInput) {
          docSlugInput.value = `${dateStr}-note-${existingCount}`;
        }
        if (docBodyTextarea) {
          docBodyTextarea.value = "";
        }
      } else {
        if (docTitleInput) {
          docTitleInput.value =
            wb.currentLang === "zh"
              ? `2026 关键决策与因果复盘 #${existingCount}`
              : `2026 Strategic Case Review #${existingCount}`;
        }
        if (docSlugInput) {
          docSlugInput.value = `${dateStr}-case-${existingCount}`;
        }
      }
    }
    syncDocPathPreview();
  };

  const openCreateDocumentDialog = (kind: "case" | "source") => {
    hideSidebarHoverTooltip();
    closeAllKsModals();
    syncCreateDocModalKindUi(kind, true);
    createDocModal?.classList.add("open");
    requestAnimationFrame(() => {
      docTitleInput?.focus();
      docTitleInput?.select();
    });
  };

  createDocModal
    ?.querySelectorAll<HTMLElement>("[data-doc-kind-tab]")
    .forEach((tabBtn) => {
      tabBtn.onclick = () => {
        const nextKind = tabBtn.dataset.docKindTab === "source" ? "source" : "case";
        syncCreateDocModalKindUi(nextKind, true);
        docTitleInput?.focus();
      };
    });

  docTitleInput?.addEventListener("input", () => {
    if (!docSlugManuallyEdited && docSlugInput) {
      const dateStr = new Date().toISOString().slice(0, 10);
      const rawTitle = docTitleInput.value.trim();
      const asciiWords = rawTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (asciiWords.length >= 3) {
        docSlugInput.value = asciiWords.slice(0, 40);
      } else {
        const count = (wb.SNAP?.vault_files.filter((f) => f.kind === activeDocModalKind).length ?? 0) + 1;
        docSlugInput.value = `${dateStr}-${activeDocModalKind}-${count}`;
      }
    }
    syncDocPathPreview();
  });

  docSlugInput?.addEventListener("input", () => {
    docSlugManuallyEdited = true;
    syncDocPathPreview();
  });

  document.getElementById("close-doc-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createDocModal?.classList.remove("open");
  });
  document.getElementById("cancel-doc-modal-btn")?.addEventListener("click", () => {
    closeActiveCustomSelect();
    createDocModal?.classList.remove("open");
  });

  if (createDocForm && createDocModal) {
    createDocForm.onsubmit = async (ev) => {
      ev.preventDefault();
      closeActiveCustomSelect();
      const dateStr = new Date().toISOString().slice(0, 10);
      const fallbackSlug =
        activeDocModalKind === "source" ? `${dateStr}-field-note` : "2026-q4-strategy";
      const slug = sanitizeDocSlug(docSlugInput?.value ?? "", fallbackSlug);
      const title = docTitleInput?.value.trim() || slug;
      const projId = wb.SNAP?.active_project_id || "proj-2025-venture";
      createDocModal.classList.remove("open");

      if (activeDocModalKind === "source") {
        const linkedCaseId =
          docLinkedCaseSelect?.value ||
          wb.SNAP?.vault_files.find((f) => f.kind === "case")?.id ||
          "2025-w-partnership";
        const rawBody = docBodyTextarea?.value.trim();
        await callIpc("create_source_file", {
          source_id: slug,
          title,
          body_markdown: rawBody && rawBody.length > 0 ? `## ${dateStr} 原始记录\n\n${rawBody}\n` : undefined,
          linked_case_id: linkedCaseId,
        });
        expandRightDrawer({ view: "doc" });
        showToast(`${projId}/sources/${slug}.md`, "SOURCE");
      } else {
        await callIpc("create_markdown_file", { case_id: slug, title });
        expandRightDrawer({ view: "doc" });
        centerCameraOnTerritory(slug);
        showToast(`${projId}/cases/${slug}.md`, "NEW DOC");
      }
    };
  }

  const newCaseBtn = document.getElementById("new-case-btn");
  if (newCaseBtn) {
    newCaseBtn.onclick = () => {
      openCreateDocumentDialog("case");
    };
  }

  const newSourceBtn = document.getElementById("new-source-btn");
  if (newSourceBtn) {
    newSourceBtn.onclick = () => {
      openCreateDocumentDialog("source");
    };
  }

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
  initAgentPanelInteractions();

  // Authoritative Two-Layer Chronograph Bottom Dock & Timeline Controls
  const aeonDockEl = document.getElementById("aeon-scrubber-dock");
  const bottomDockTabsEl = document.getElementById("bottom-dock-tabs");
  const clearBottomDockHoverCloseTimer = () => {
    if (wb.bottomDockHoverCloseTimer) {
      clearTimeout(wb.bottomDockHoverCloseTimer);
      wb.bottomDockHoverCloseTimer = null;
    }
  };
  const scheduleBottomDockHoverClose = () => {
    clearBottomDockHoverCloseTimer();
    wb.bottomDockHoverCloseTimer = setTimeout(() => {
      wb.bottomDockHoverCloseTimer = null;
      applyBottomDockOpenState("hover_leave_timeout");
    }, 130);
  };
  if (aeonDockEl) {
    aeonDockEl.addEventListener("mouseenter", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("hover_enter");
    });
    aeonDockEl.addEventListener("mouseleave", () => {
      scheduleBottomDockHoverClose();
    });
    aeonDockEl.addEventListener("mousedown", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_inside");
    });
    aeonDockEl.addEventListener("click", () => {
      clearBottomDockHoverCloseTimer();
      applyBottomDockOpenState("click_inside");
    });
  }
  if (bottomDockTabsEl) {
    bottomDockTabsEl.addEventListener(
      "wheel",
      (ev) => {
        if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
          bottomDockTabsEl.scrollLeft += ev.deltaY;
        }
      },
      { passive: true },
    );
    bottomDockTabsEl
      .querySelectorAll<HTMLButtonElement>("[data-bottom-dock-tab]")
      .forEach((tabBtn) => {
        tabBtn.addEventListener("click", () => {
          const tabId = tabBtn.getAttribute("data-bottom-dock-tab") || "timeline";
          setActiveBottomDockTab(tabId);
          clearBottomDockHoverCloseTimer();
          applyBottomDockOpenState("click_inside");
        });
      });
    if (typeof ResizeObserver !== "undefined") {
      const dockTabsRo = new ResizeObserver(() => {
        syncBottomDockTabSlider(false);
      });
      dockTabsRo.observe(bottomDockTabsEl);
      bottomDockTabsEl.querySelectorAll<HTMLElement>(".aeon-dock-tab-btn").forEach((btn) => {
        dockTabsRo.observe(btn);
      });
    }
    if (typeof MutationObserver !== "undefined") {
      const dockTabsMo = new MutationObserver(() => {
        syncBottomDockTabSlider(false);
      });
      dockTabsMo.observe(bottomDockTabsEl, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  }
  // Horizontal overflow wheel support for sidebar section headers (vertical wheel -> horizontal scroll; native trackpad deltaX untouched)
  document.querySelectorAll<HTMLElement>(".sidebar-section-header").forEach((scrollBarEl) => {
    scrollBarEl.addEventListener(
      "wheel",
      (ev: WheelEvent) => {
        markSidebarScrolling();
        const res = computeHorizontalWheelTranslation(
          ev.deltaX,
          ev.deltaY,
          scrollBarEl.scrollLeft,
          scrollBarEl.scrollWidth,
          scrollBarEl.clientWidth,
        );
        if (res.shouldTranslate) {
          ev.preventDefault();
          scrollBarEl.scrollLeft = res.nextScrollLeft;
        }
      },
      { passive: false },
    );
    scrollBarEl.addEventListener(
      "scroll",
      () => {
        markSidebarScrolling();
        if (aiConvertPopoverState.isOpen && aiConvertConfirmPopoverEl && aiConvertBtn) {
          const rect = aiConvertBtn.getBoundingClientRect();
          const popW = 284;
          const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left));
          const top = Math.max(44, rect.bottom + 6);
          aiConvertConfirmPopoverEl.style.left = `${Math.round(left)}px`;
          aiConvertConfirmPopoverEl.style.top = `${Math.round(top)}px`;
        }
      },
      { passive: true },
    );
  });

  // Suppress sidebar hover tooltip layout thrashing while scrolling sidebar lists
  document
    .querySelectorAll<HTMLElement>("#vault-file-list, #sidebar-entity-list, #sidebar-mutation-list")
    .forEach((listEl) => {
      listEl.addEventListener(
        "scroll",
        () => {
          markSidebarScrolling();
        },
        { passive: true },
      );
    });

  document.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (aiConvertPopoverState.isOpen) {
      const clickedAiTrigger = target?.closest("#ai-convert-sources-btn");
      if (target && !aiConvertConfirmPopoverEl?.contains(target) && !clickedAiTrigger) {
        closeAiConvertConfirmPopover("close");
      }
    }
    if (wb.whatIfConfirmPopoverState.isOpen) {
      const popEl = document.getElementById("whatif-confirm-popover");
      const clickedTrigger = target?.closest("[data-whatif-promote], [data-whatif-discard]");
      if (target && !popEl?.contains(target) && !clickedTrigger) {
        closeWhatIfConfirmPopover("dismiss");
      }
    }
    if (!wb.bottomDockOpenState.isOpen && !wb.bottomDockOpenState.pinnedByClick) return;
    if (target && aeonDockEl?.contains(target)) {
      return;
    }
    clearBottomDockHoverCloseTimer();
    applyBottomDockOpenState("click_outside");
  });
  setActiveBottomDockTab(wb.activeBottomDockTab);

  const scrubber = document.getElementById("time-scrubber-input") as HTMLInputElement | null;
  const scrubberLabel = document.getElementById("time-scrubber-label");
  const trackWrap = document.getElementById("kinetic-track-wrap");
  const trackGhost = document.getElementById("kinetic-track-ghost");
  const prevBtn = document.getElementById("timeline-prev-btn");
  const nextBtn = document.getElementById("timeline-next-btn");
  const playBtn = document.getElementById("timeline-play-btn");
  const speedBtn = document.getElementById("timeline-speed-btn");

  if (scrubber) {
    scrubber.oninput = () => {
      stopTimelinePlayback();
      const idx = Number(scrubber.value);
      applyScrubberIndex(idx, false);
    };
  }
  if (scrubberLabel) {
    scrubberLabel.onclick = () => {
      stopTimelinePlayback();
      applyScrubberIndex(wb.timelinePoints.length - 1, true);
    };
  }
  let isScrubbingTimelineTrack = false;
  const scrubTrackAtClientX = (clientX: number, announceToast: boolean) => {
    if (!trackWrap || wb.timelinePoints.length === 0) return;
    const r = trackWrap.getBoundingClientRect();
    if (r.width <= 0) return;
    const idx = resolveTimelineTickIndexFromRatio(
      (clientX - r.left) / r.width,
      wb.timelinePoints.length,
    );
    stopTimelinePlayback();
    applyScrubberIndex(idx, announceToast);
  };
  if (trackWrap) {
    trackWrap.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      isScrubbingTimelineTrack = true;
      scrubTrackAtClientX(ev.clientX, false);
    });
    trackWrap.addEventListener("mousemove", (ev) => {
      const r = trackWrap.getBoundingClientRect();
      if (trackGhost && r.width > 0) {
        const pct = Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100));
        trackGhost.style.left = `${pct}%`;
      }
      if (isScrubbingTimelineTrack) {
        scrubTrackAtClientX(ev.clientX, false);
      }
    });
    window.addEventListener("mouseup", () => {
      isScrubbingTimelineTrack = false;
    });
  }
  if (prevBtn) {
    prevBtn.onclick = () => {
      stopTimelinePlayback();
      const cur = scrubber ? Number(scrubber.value) : wb.timelinePoints.length - 1;
      applyScrubberIndex(Math.max(0, cur - 1), true);
    };
  }
  if (nextBtn) {
    nextBtn.onclick = () => {
      stopTimelinePlayback();
      const cur = scrubber ? Number(scrubber.value) : 0;
      applyScrubberIndex(Math.min(wb.timelinePoints.length - 1, cur + 1), true);
    };
  }
  if (playBtn) {
    playBtn.onclick = () => toggleTimelinePlayback();
  }
  if (speedBtn) {
    speedBtn.onclick = () => {
      const speeds = [1.0, 1.5, 2.0];
      const nextIdx = (speeds.indexOf(wb.timelinePlaybackSpeed) + 1) % speeds.length;
      wb.timelinePlaybackSpeed = speeds[nextIdx];
      speedBtn.textContent = `${wb.timelinePlaybackSpeed.toFixed(1)}×`;
      if (wb.timelinePlaying) {
        stopTimelinePlayback();
        toggleTimelinePlayback();
      }
    };
  }

  window.addEventListener("keydown", (ev) => {
    if (wb.pluginHost && (ev.metaKey || ev.ctrlKey || ev.altKey) && wb.pluginHost.matchAndExecuteShortcut(ev)) {
      ev.preventDefault();
      return;
    }
    const mod = ev.metaKey || ev.ctrlKey;
    if (mod && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      // `Cmd+K` toggles (mirrors `#cmd-k-trigger-btn`): a second press must dismiss the panel,
      // never leave it stuck open with no keyboard way out.
      toggleAgentPanel();
    } else if (mod && ev.key.toLowerCase() === "j") {
      ev.preventDefault();
      toggleAgentPanel();
    } else if (mod && ev.key === "\\") {
      ev.preventDefault();
      if (wb.activeStageMode === "canvas") {
        setRightPanelView("doc");
        setStageMode("preview");
      } else {
        setStageMode("canvas");
      }
    } else if (
      mod &&
      ev.key === "0" &&
      wb.activeStageMode === "canvas" &&
      !(ev.target as HTMLElement | null)?.closest("input, textarea, .cm-editor")
    ) {
      ev.preventDefault();
      resetCameraViewAndFit(true);
    } else if (ev.key === "Escape") {
      hideSidebarHoverTooltip();
      if (wb.systemTrayUiState.trayMenuOpen) {
        wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
          type: "close_tray_menu",
        });
        syncSystemTrayAndLightweightUi();
        return;
      }
      if (aiConvertPopoverState.isOpen) {
        closeAiConvertConfirmPopover("close");
        return;
      }
      if (wb.whatIfConfirmPopoverState.isOpen) {
        closeWhatIfConfirmPopover("dismiss");
        return;
      }
      if (wb.showProjectOverviewDrawer) {
        applyProjectOverviewState("dismiss");
        return;
      }
      if (wb.bottomDockOpenState.isOpen) {
        clearBottomDockHoverCloseTimer();
        applyBottomDockOpenState("dismiss");
        return;
      }
      if (canvasHelpPopover?.classList.contains("open")) {
        canvasHelpPopover.classList.remove("open");
        canvasHelpBtn?.classList.remove("active");
        return;
      }
      if (closeAllKsModals()) {
        return;
      }
      if (wb.activeStageMode === "preview" && wb.rightPanelView === "agent") {
        expandRightDrawer({ exitPreviewToCanvas: true });
        return;
      }
      if (
        wb.activeStageMode === "canvas" &&
        wb.canvasDrawerState === "expanded" &&
        (wb.rightDrawerState.hoverOpen || wb.rightDrawerState.expandMode === "temporary")
      ) {
        closeRightDrawer();
        return;
      }
      if (wb.selectedNodeIds.size > 0 || wb.focusedNodeId !== null) {
        syncCanvasSelectionState(
          applyCanvasNodeSelection(getCurrentCanvasSelectionState(), null, false),
        );
        renderSourceAndProvenanceBar();
        renderAgentContextBar();
      }
    }
  });

  applyLanguage("zh");
  startDioramaAndBoardLoop();
  void callIpc("snapshot_state", {});
  setInterval(() => {
    if (!wb.saveDebounceTimer && !wb.timelinePlaying) {
      void callIpc("snapshot_state", {});
    }
  }, 2000);
  });
}

installWorkbenchHooks({ onSnapshotApplied: applySnapshotToWorkspace, renderAgentPanel });
