import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import {
  applyWheelZoomImpulse,
  KeystaveCameraRig3D,
  stepCriticallyDampedZoomSpring,
  type ZoomDampingSpringState,
} from "./cameraRig3d.ts";
import {
  createKeystaveLivePreviewExtension,
  refreshDynamicTokensEffect,
  setActiveEditorDomainMode,
  setDynamicEditorTokenRules,
} from "./codemirrorKeystavePlugin.ts";
import {
  applySwimlaneDragDelta,
  filterAndOverlayCounterfactualScene,
  shouldShowNodeInBranchView,
  stepWhatIfViewState,
  type SwimlaneDragSnapshot,
  type WhatIfStepRelationKind,
} from "./diffAndWhatIf.ts";
import { renderEntityGazeAvatarHtml } from "./entityAvatar.ts";
import { reassembleMarkdownFrontmatterAndBody, splitMarkdownFrontmatterAndBody } from "./frontmatterParser.ts";
import { Icons } from "./icons.ts";
import { KeystavePiAgentRuntime, type PiProviderKind } from "./piAgentRuntime.ts";
import { getCatalogModelsForProvider } from "./piAiBrowserShim.ts";
import {
  registerPiWebUiCustomElements,
  renderPiThinkingBlockHtml,
  renderPiToolTraceBlockHtml,
} from "./piWebUiComponents.ts";
import {
  createRiskRadarExtensionPlugin,
  formatPluginAgentMarkdownToHtml,
  KeystavePluginHost,
  type PluginHostEnvironment,
  resolveLocalizedText,
} from "./pluginSystem.ts";
import { renderShadcnBadgeHtml } from "./shadcnPrimitives.ts";
import type { TrayIconStatusMode } from "./types.ts";
import {
  AGENT_SLASH_COMMANDS,
  type AgentActionChip,
  type AgentChatMessage,
  type AgentContextItem,
  type AgentIntent,
  type AgentPanelSubView,
  type AgentPopoverItem,
  type AgentPrincipleDraft,
  type AgentResultCard,
  type AgentSlashCommand,
  type AgentToolTrace,
  type RightPanelView,
} from "./workbench/agent/agentTypes.ts";
import {
  centerCameraOnNode,
  centerCameraOnTerritory,
  focusEntityThreadOnCanvas,
  focusWhatIfScenarioOnCanvas,
  resetCameraViewAndFit,
  restoreOrFitProjectCanvasViewport,
} from "./workbench/canvas/cameraFocus.ts";
import { findVaultFileForCaseId, selectNodeOnCanvas } from "./workbench/canvas/canvasNavigation.ts";
import type {
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "./workbench/canvas/canvasTypes.ts";
import {
  applyTerritoryDragDelta,
  getCustomNodePosKey,
  getCustomTerritoryOffsetKey,
  hitTestSwimlaneHeaderBox,
  hitTestTerritoryHeaderBox,
  loadCustomNodePositionsFromStorage,
  saveCustomNodePositionsToStorage,
  type TerritoryDragSnapshot,
} from "./workbench/canvas/customPositions.ts";
import { drawScreenBackdrop, statusAccentColor, stepThemeTransition } from "./workbench/canvas/drawPrimitives.ts";
import { resolveCanvasCursorStyle } from "./workbench/canvas/nodeRenderModel.ts";
import { render2DWorkflowScene } from "./workbench/canvas/render2d.ts";
import { render3DIsometricSandboxScene } from "./workbench/canvas/render3d.ts";
import { getVisibleCanvasCenterX } from "./workbench/canvas/sceneBounds.ts";
import {
  applyCanvasNodeSelection,
  getCurrentCanvasSelectionState,
  setSingleCanvasNodeSelection,
  syncCanvasSelectionState,
} from "./workbench/canvas/selection.ts";
import { computeZoomThroughLayerTransform, stepViewDimensionTransition } from "./workbench/canvas/viewDimension.ts";
import { loadCanvasViewportStateFromStorage, saveCanvasViewportStateToStorage } from "./workbench/canvas/viewport.ts";
import {
  cleanNodeIdOf,
  escapeHtml,
  fileBaseName,
  findSnapNode,
  getAgentComposerInput,
  hideSidebarHoverTooltip,
  markSidebarScrolling,
  nowTimeHHMMSS,
  showSidebarHoverTooltip,
  showToast,
} from "./workbench/core/dom.ts";
import { installWorkbenchHooks } from "./workbench/core/hooks.ts";
import { stepBottomDockOpenState, toggleCanvasDocScope } from "./workbench/core/hudModels.ts";
import { I18N, t, tf } from "./workbench/core/i18n.ts";
import { callIpc, getTauriInvoke } from "./workbench/core/ipc.ts";
import { wb } from "./workbench/core/state.ts";
import type {
  ByokProjectPolicyId,
  ByokScopeViewId,
  CanvasDocScopeMode,
  EdgeIntensityMode,
  LangCode,
  LayoutAlgorithmId,
  NodeSpatialLayout,
  RouterSectionSnapshot,
  RuntimeSnapshot,
  SettingsModalTabId,
  SidebarTabId,
  TerritoryPaddingMode,
  VaultFileEntry,
  ViewPresetId,
} from "./workbench/core/types.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "./workbench/dock/bottomDock.ts";
import { syncBottomDockTabSlider } from "./workbench/dock/dockTabSlider.ts";
import {
  applyScrubberIndex,
  renderAeonTimelineRuler,
  resolveTimelineTickIndexFromRatio,
  stopTimelinePlayback,
  toggleTimelinePlayback,
  triggerSmoothTemporalSliceTransition,
} from "./workbench/dock/timeline.ts";
import { closeWhatIfConfirmPopover, renderWhatIfBottomDock } from "./workbench/dock/whatIfDock.ts";
import { openCreateWhatIfModal, openWhatIfStepModal } from "./workbench/dock/whatIfModals.ts";
import { getResolvedWhatIfDetails } from "./workbench/dock/whatIfModel.ts";
import { applyCanvasDrawerWidth } from "./workbench/drawer/drawerMetrics.ts";
import type { RightDrawerExpandMode } from "./workbench/drawer/drawerModel.ts";
import { closeMutationDiffInDrawer, openMutationDiffInDrawer } from "./workbench/drawer/mutationDiff.ts";
import {
  closeRightDrawer,
  expandRightDrawer,
  loadRightDrawerStateFromStorage,
  setRightPanelView,
  setStageMode,
  syncDrawerViewSegSlider,
  syncRightDrawerToggleBtn,
  syncStageToggleButtons,
} from "./workbench/drawer/rightDrawer.ts";
import { initPureDocumentDrawerInteractions } from "./workbench/editor/documentDrawer.ts";
import {
  jumpToEditorLine,
  newlyWovenLinesField,
  saveMarkdownNow,
  setNewlyWovenLinesEffect,
  setSaveStatus,
} from "./workbench/editor/editorCore.ts";
import { renderObsidianPropertiesPanel } from "./workbench/editor/propertiesPanel.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "./workbench/editor/sourceCitations.ts";
import {
  computeProjectSpatialLayout,
  computeProjectTerritories,
  computeTargetNodeOffsetInTerritory,
} from "./workbench/layout/projectLayout.ts";
import { applyProjectOverviewState, renderProjectOverviewDrawer } from "./workbench/overview/projectOverview.ts";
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
  initLeftSidebarAndRibbonInteractions,
  loadSidebarStateFromStorage,
  setActiveSidebarTab,
  setSidebarPinnedState,
} from "./workbench/sidebar/leftSidebar.ts";
import {
  closeActiveCustomSelect,
  initCustomSelectsAndMenuHoverTransitions,
  refreshAllCustomSelects,
} from "./workbench/toolbar/customSelect.ts";
import {
  getLayoutShortBadge,
  isBuiltinLayoutAlgo,
  syncSettingsSummaryPill,
  syncUnifiedToolbarDropdownUi,
  updateFloatingNodeInspector,
  updateLegendHintText,
} from "./workbench/toolbar/toolbarUi.ts";
import {
  applyViewPreset,
  applyVisualTheme,
  cycleSpatialLayoutAlgorithm,
  cycleViewPresetOrMode,
  cycleVisualTheme,
  setSpatialLayoutAlgorithm,
} from "./workbench/toolbar/viewControls.ts";
import { stepSystemTrayRuntimeState } from "./workbench/tray/trayModel.ts";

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

export function applyLanguage(lang: LangCode) {
  wb.currentLang = lang;
  if (typeof document === "undefined") {
    syncPluginAgentToolsToPiRuntime();
    return;
  }
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en-US";

  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (key) {
      const resolved = I18N[wb.currentLang][key] ?? I18N.zh[key];
      if (resolved !== undefined) {
        el.textContent = resolved;
      }
    }
  });

  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) {
      const resolved = I18N[wb.currentLang][key] ?? I18N.zh[key];
      if (resolved !== undefined) {
        el.placeholder = resolved;
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.getAttribute("data-i18n-title");
    if (key) {
      const resolved = I18N[wb.currentLang][key] ?? I18N.zh[key];
      if (resolved !== undefined) {
        el.title = resolved;
      }
    }
  });

  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.value = lang;
  }

  updateLegendHintText();
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  syncRightDrawerToggleBtn();
  syncByokSettingsAndRuntimeUi(false);
  syncWorkspaceUi();
  wb.pluginHost?.syncDynamicDomSlots();
  wb.pluginHost?.refreshActiveDynamicPanels(true);
  syncPluginAgentToolsToPiRuntime();
  renderProjectOverviewDrawer(true);
  renderSettingsPluginsManager();
  refreshAllCustomSelects();
  syncDrawerViewSegSlider(false);
  syncBottomDockTabSlider(false);
}
let lastLoadedFilePath = "";
export function getKeystavePluginHost(): KeystavePluginHost | null {
  return wb.pluginHost;
}
let offscreenTransitionCanvas: HTMLCanvasElement | null = null;
let offscreenTransitionCtx: CanvasRenderingContext2D | null = null;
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

let lastRenderedProjSelectHtml = "";
let lastRenderedVaultFileListHtml = "";
let lastRenderedEntityListHtml = "";
let lastRenderedMutationListHtml = "";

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

function syncWorkspaceUi() {
  if (!wb.SNAP) return;

  const activeProjEntry =
    wb.SNAP.projects?.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP.projects?.[0];
  setActiveEditorDomainMode(activeProjEntry?.mode ?? "decision_os");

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

  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect && wb.SNAP.active_branch_id) {
    branchSelect.value = wb.SNAP.active_branch_id;
  }

  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.value = wb.SNAP.active_theme_id;
  }
  const settingsThemeSelect = document.getElementById(
    "settings-theme-select",
  ) as HTMLSelectElement | null;
  if (settingsThemeSelect) {
    settingsThemeSelect.value = wb.SNAP.active_theme_id;
  }

  const settingsLayoutSelect = document.getElementById(
    "settings-layout-select",
  ) as HTMLSelectElement | null;
  if (settingsLayoutSelect) {
    settingsLayoutSelect.value = wb.activeLayoutAlgo;
  }
  syncSettingsSummaryPill();
  syncUnifiedToolbarDropdownUi();
  refreshAllCustomSelects();

  const docCountPill = document.getElementById("sidebar-doc-count-pill");
  if (docCountPill) {
    docCountPill.textContent = String(wb.SNAP.vault_files.length);
  }

  const fileListEl = document.getElementById("vault-file-list");
  if (fileListEl) {
    const activeProjId = wb.SNAP.active_project_id || "proj-2025-venture";
    const renderFileItem = (f: VaultFileEntry) => {
      const isActive = f.rel_path === wb.SNAP?.active_file_path;
      const isSource = f.kind === "source";
      const scopedPath = `${activeProjId}/${f.rel_path}`;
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
      const citedCount = isSource
        ? wb.SNAP!.scene.nodes.filter(
            (n) =>
              n.branch_id === "main" &&
              (n.sources ?? []).some((s) => s.includes(f.rel_path) || s.includes(f.id)),
          ).length
        : 0;
      const activeCount = docNodes.filter((n) => n.status === "active").length;
      const staleCount = docNodes.filter((n) => n.status === "stale").length;
      const falsifiedCount = docNodes.filter((n) => n.status === "falsified").length;
      const countBadge = isSource ? `@${citedCount}` : `${docNodes.length}`;
      const statsText = isSource
        ? wb.currentLang === "zh"
          ? `自由随写与参考资料 · 被文档引用 ${citedCount} 次（不直接显示在画布）`
          : `Free-form Source Note · Cited by ${citedCount} nodes`
        : wb.currentLang === "zh"
          ? `${activeCount} 有效 · ${staleCount} 待复核 · ${falsifiedCount} 已失效`
          : `${activeCount} Active · ${staleCount} Stale · ${falsifiedCount} Falsified`;

      const countTierClass = isSource
        ? "is-source-ref"
        : f.kind === "principle"
          ? "is-principle-count"
          : "is-case-count";

      return `<li class="tree-item kind-${escapeHtml(f.kind)} ${isActive ? "active" : ""}" title="${escapeHtml(f.title)} (${escapeHtml(scopedPath)})" data-rel-path="${escapeHtml(f.rel_path)}" data-scoped-path="${escapeHtml(scopedPath)}" data-case-id="${escapeHtml(f.id)}" data-doc-title="${escapeHtml(f.title)}" data-doc-kind="${escapeHtml(f.kind)}" data-node-stats="${escapeHtml(statsText)}">
        <span class="tree-icon">${iconSvg}</span>
        <div class="tree-meta">
          <div class="tree-title-row">
            <div class="tree-title" title="${escapeHtml(f.title)}">${escapeHtml(f.title)}</div>
            <span class="tree-node-count ${countTierClass}">${countBadge}</span>
          </div>
          <div class="tree-path">${escapeHtml(scopedPath)}</div>
        </div>
      </li>`;
    };

    const caseFiles = wb.SNAP.vault_files.filter((f) => f.kind === "case");
    const sourceFiles = wb.SNAP.vault_files.filter((f) => f.kind === "source");
    const principleFiles = wb.SNAP.vault_files.filter((f) => f.kind === "principle");

    const groupsHtml: string[] = [];
    if (caseFiles.length > 0) {
      groupsHtml.push(
        `<li class="tree-group-header case-tier"><span>${escapeHtml(t("sidebar.groupCases"))}</span><span class="tree-group-count">${caseFiles.length}</span></li>`,
        ...caseFiles.map(renderFileItem),
      );
    }
    if (principleFiles.length > 0) {
      groupsHtml.push(
        `<li class="tree-group-header principle-tier"><span>${escapeHtml(t("sidebar.groupPrinciples"))}</span><span class="tree-group-count">${principleFiles.length}</span></li>`,
        ...principleFiles.map(renderFileItem),
      );
    }
    if (sourceFiles.length > 0) {
      groupsHtml.push(
        `<li class="tree-group-header source-tier"><span>${escapeHtml(t("sidebar.groupSources"))}</span><span class="tree-group-count">${sourceFiles.length}</span></li>`,
        ...sourceFiles.map(renderFileItem),
      );
    }

    const nextVaultFilesHtml = groupsHtml.join("");
    if (nextVaultFilesHtml !== lastRenderedVaultFileListHtml) {
      lastRenderedVaultFileListHtml = nextVaultFilesHtml;
      fileListEl.innerHTML = nextVaultFilesHtml;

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
    tabTitleEl.textContent = `${wb.SNAP.active_project_id}/${wb.SNAP.active_file_path}`;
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

  const graphPaneEl = document.getElementById("obsidian-graph-pane");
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
    const worldTitle =
      wb.SNAP.active_theme_id === "glass"
        ? "GLASS"
        : wb.SNAP.active_theme_id === "tabletop"
          ? "TABLETOP"
          : wb.SNAP.active_theme_id === "terrain"
            ? "TERRAIN"
            : "MAQUETTE";
    const algoBadge = getLayoutShortBadge(wb.activeLayoutAlgo);
    const modeTag =
      wb.activeViewMode === "3d"
        ? `2.5D SANDBOX // ${worldTitle} · ${algoBadge}`
        : `2D WORKFLOW // ${worldTitle} · ${algoBadge}`;
    telemetryEl.innerHTML = `
      <span class="telemetry-chip">${Icons.layers} <strong>${modeTag}</strong></span>
      <span class="telemetry-chip">${wb.SNAP.vault_files.length} Docs · ${f.active_visible_nodes_at_scrubber}/${f.node_count} Nodes · ${f.edge_count} Edges${restoredBadge}</span>
      <span class="telemetry-muted">${(f.frame_time_micros / 1000).toFixed(2)}ms</span>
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
      .map(
        (m) => `<li class="mutation-card ${m.mutation_id === wb.activeDiffMutationId ? "active-diff" : ""}" data-mut-id="${escapeHtml(m.mutation_id)}">
          <div class="mut-summary" title="${escapeHtml(m.summary)}">${escapeHtml(m.summary)}</div>
          <div class="mut-file-line">
            <span>${escapeHtml(m.file_path)}</span>
            <span class="mut-diff-hint">${Icons.code}<span>${escapeHtml(diffHintLabel)}</span></span>
          </div>
          <div class="mut-meta">
            <span>${escapeHtml(m.source_channel)}</span>
            <button type="button" class="mut-undo-btn" data-mut-id="${escapeHtml(m.mutation_id)}">${Icons.undo} ${escapeHtml(t("top.undo"))}</button>
          </div>
        </li>`,
      )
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
        btn.onclick = async (ev) => {
          ev.stopPropagation();
          const mutId = btn.dataset.mutId;
          if (mutId && mutId === wb.activeDiffMutationId) {
            closeMutationDiffInDrawer();
          }
          await callIpc("undo_last_mutation", { mutation_id: mutId });
          renderWhatIfBottomDock(true);
          showToast(t("top.undo"), "UNDO");
        };
      });
    }
  }

  detectExternalAgentMutationAndFollow();
  syncSystemTrayAndLightweightUi();
  syncAgentWorkbenchUi();
  wb.pluginHost?.syncDynamicDomSlots();
  wb.pluginHost?.refreshActiveDynamicPanels();
}

function syncSystemTrayAndLightweightUi() {
  if (!wb.SNAP) return;
  if (wb.SNAP.system_tray) {
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "sync_from_snapshot",
      tray: wb.SNAP.system_tray,
    });
  }
  const isLightweight = wb.systemTrayUiState.runtimeMode === "headless_mcp";
  const mcpCalls = wb.SNAP.system_tray?.mcp_call_count ?? wb.systemTrayUiState.mcpCallCount;
  const mcpScope = wb.SNAP.system_tray?.mcp_project_scope ?? wb.systemTrayUiState.mcpProjectScope ?? "all";
  const iconStatusMode =
    wb.SNAP.system_tray?.tray_icon_status_mode ?? wb.systemTrayUiState.trayIconStatusMode ?? "none";
  const menuShowStatus =
    wb.SNAP.system_tray?.tray_menu_show_status ?? wb.systemTrayUiState.trayMenuShowStatus ?? false;
  const lastAgent = wb.SNAP.system_tray?.last_mcp_agent ?? wb.systemTrayUiState.lastMcpAgent ?? "mcp-cc";
  const lastTool =
    wb.SNAP.system_tray?.last_mcp_tool ?? wb.systemTrayUiState.lastMcpTool ?? "keystave_upsert";
  const stdioCmd =
    wb.SNAP.system_tray?.builtin_mcp_stdio_cmd ??
    'keystave-desktop-tauri --mcp --vault "./my-universe"';
  const httpEndpoint =
    wb.SNAP.system_tray?.builtin_mcp_http_endpoint ?? "http://127.0.0.1:4319/api/mcp";

  const ideRoot = document.querySelector<HTMLElement>(".keystave-obsidian-ide");
  if (ideRoot) {
    ideRoot.setAttribute("data-app-runtime-mode", wb.systemTrayUiState.runtimeMode);
    ideRoot.setAttribute("data-system-tray", "builtin-headless-mcp");
  }

  const trayWrap = document.getElementById("ks-system-tray-wrap");
  if (trayWrap) {
    trayWrap.setAttribute("data-tray-open", wb.systemTrayUiState.trayMenuOpen ? "true" : "false");
    trayWrap.setAttribute("data-runtime-mode", wb.systemTrayUiState.runtimeMode);
    trayWrap.setAttribute("data-mcp-scope", mcpScope);
    trayWrap.setAttribute("data-tray-badge-mode", iconStatusMode);
    trayWrap.setAttribute("data-tray-show-status", menuShowStatus ? "true" : "false");
  }
  const trayBtn = document.getElementById("ks-system-tray-btn");
  if (trayBtn) {
    trayBtn.classList.toggle("is-lightweight", isLightweight);
    trayBtn.classList.toggle("active", wb.systemTrayUiState.trayMenuOpen);
    trayBtn.setAttribute("aria-expanded", wb.systemTrayUiState.trayMenuOpen ? "true" : "false");
  }
  const trayPopover = document.getElementById("ks-system-tray-popover");
  if (trayPopover) {
    if (wb.systemTrayUiState.trayMenuOpen && trayBtn) {
      const rect = trayBtn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const rightOffset = Math.max(12, window.innerWidth - rect.right);
        const topOffset = Math.max(46, rect.bottom + 7);
        trayPopover.style.top = `${Math.round(topOffset)}px`;
        trayPopover.style.right = `${Math.round(rightOffset)}px`;
      }
    }
    trayPopover.classList.toggle("open", wb.systemTrayUiState.trayMenuOpen);
  }
  const modeLabel = document.getElementById("ks-tray-mode-label");
  if (modeLabel) {
    const key = isLightweight ? "tray.modeLightweight" : "tray.modeWorkbench";
    modeLabel.setAttribute("data-i18n", key);
    modeLabel.textContent = t(key);
  }
  const callPill = document.getElementById("ks-tray-call-pill");
  if (callPill) {
    if (iconStatusMode === "none") {
      callPill.hidden = true;
      callPill.textContent = String(mcpCalls);
    } else if (iconStatusMode === "mode") {
      callPill.hidden = false;
      callPill.textContent = isLightweight ? "MCP" : wb.currentLang === "zh" ? "桌面" : "GUI";
    } else if (iconStatusMode === "stale_nodes") {
      const staleCount = wb.SNAP.overview?.stale_nodes ?? 0;
      callPill.hidden = false;
      callPill.textContent = staleCount > 0 ? `!${staleCount}` : "OK";
    } else if (iconStatusMode === "project") {
      callPill.hidden = false;
      if (mcpScope === "all") {
        callPill.textContent = wb.currentLang === "zh" ? "全部" : "ALL";
      } else {
        const proj = wb.SNAP.projects?.find((p) => p.project_id === mcpScope);
        callPill.textContent = (proj?.name ?? mcpScope).slice(0, 6);
      }
    } else {
      callPill.hidden = false;
      callPill.textContent = String(mcpCalls);
    }
  }
  const trayStatusBlock = document.getElementById("tray-status-block");
  if (trayStatusBlock) {
    trayStatusBlock.hidden = !menuShowStatus;
  }
  const endpointEl = document.getElementById("tray-endpoint-label");
  if (endpointEl) {
    endpointEl.textContent = httpEndpoint;
  }
  const daemonStatusText = document.getElementById("tray-daemon-status-text");
  if (daemonStatusText) {
    const key = isLightweight ? "tray.daemonLightweight" : "tray.daemonActive";
    daemonStatusText.setAttribute("data-i18n", key);
    daemonStatusText.textContent = t(key);
  }
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  if (modeToggleBtn) {
    modeToggleBtn.setAttribute(
      "data-ipc",
      isLightweight ? "wake_workbench_from_tray" : "enter_lightweight_mcp_mode",
    );
    modeToggleBtn.classList.toggle("is-lightweight", isLightweight);
  }
  const modeBtnLabel = document.getElementById("tray-runtime-mode-btn-label");
  if (modeBtnLabel) {
    const key = isLightweight ? "tray.wakeWorkbench" : "tray.switchToLightweight";
    modeBtnLabel.setAttribute("data-i18n", key);
    modeBtnLabel.textContent = t(key);
  }
  const modeBtnSub = document.getElementById("tray-runtime-mode-btn-sub");
  if (modeBtnSub) {
    const key = isLightweight ? "tray.wakeWorkbenchSub" : "tray.switchToLightweightSub";
    modeBtnSub.setAttribute("data-i18n", key);
    modeBtnSub.textContent = t(key);
  }

  const scopeOptionsHtml = wb.SNAP.projects
    ? [
        `<option value="all" ${mcpScope === "all" ? "selected" : ""} data-i18n="tray.scopeAll">${escapeHtml(t("tray.scopeAll"))}</option>`,
        ...wb.SNAP.projects.map(
          (p) =>
            `<option value="${escapeHtml(p.project_id)}" ${p.project_id === mcpScope ? "selected" : ""}>${escapeHtml(p.name)} (${p.case_count})</option>`,
        ),
      ].join("")
    : "";

  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  if (trayProjSelect && scopeOptionsHtml) {
    trayProjSelect.innerHTML = scopeOptionsHtml;
  }
  const settingsMcpScopeSelect = document.getElementById(
    "settings-mcp-scope-select",
  ) as HTMLSelectElement | null;
  if (settingsMcpScopeSelect && scopeOptionsHtml) {
    settingsMcpScopeSelect.innerHTML = scopeOptionsHtml;
  }
  const settingsTrayBadgeModeSelect = document.getElementById(
    "settings-tray-badge-mode-select",
  ) as HTMLSelectElement | null;
  if (settingsTrayBadgeModeSelect) {
    settingsTrayBadgeModeSelect.value = iconStatusMode;
  }
  const settingsTrayMenuStatusSelect = document.getElementById(
    "settings-tray-menu-status-select",
  ) as HTMLSelectElement | null;
  if (settingsTrayMenuStatusSelect) {
    settingsTrayMenuStatusSelect.value = menuShowStatus ? "on" : "off";
  }
  if (wb.SNAP.projects) {
    refreshAllCustomSelects();
  }

  const metricActive = document.getElementById("tray-metric-active");
  if (metricActive) metricActive.textContent = String(wb.SNAP.overview?.active_nodes ?? 0);
  const metricStale = document.getElementById("tray-metric-stale");
  if (metricStale) metricStale.textContent = String(wb.SNAP.overview?.stale_nodes ?? 0);
  const metricFalsified = document.getElementById("tray-metric-falsified");
  if (metricFalsified) metricFalsified.textContent = String(wb.SNAP.overview?.falsified_nodes ?? 0);
  const metricCalls = document.getElementById("tray-metric-mcp-calls");
  if (metricCalls) metricCalls.textContent = String(mcpCalls);

  const lastCallCode = document.getElementById("tray-last-mcp-call-code");
  if (lastCallCode) {
    lastCallCode.textContent = `${lastAgent} · ${lastTool}`;
  }

  const lwHud = document.getElementById("ks-lightweight-mcp-hud");
  if (lwHud) {
    lwHud.hidden = !isLightweight;
  }
  const lwStdioCode = document.getElementById("lightweight-mcp-stdio-code");
  if (lwStdioCode) {
    lwStdioCode.textContent = stdioCmd;
  }
}

function initSystemTrayAndLightweightInteractions() {
  const trayWrap = document.getElementById("ks-system-tray-wrap");
  const trayBtn = document.getElementById("ks-system-tray-btn");
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  const settingsMcpScopeSelect = document.getElementById(
    "settings-mcp-scope-select",
  ) as HTMLSelectElement | null;
  const settingsTrayBadgeModeSelect = document.getElementById(
    "settings-tray-badge-mode-select",
  ) as HTMLSelectElement | null;
  const settingsTrayMenuStatusSelect = document.getElementById(
    "settings-tray-menu-status-select",
  ) as HTMLSelectElement | null;
  const trayTestMcpBtn = document.getElementById("tray-test-mcp-btn");
  const trayCopyMcpBtn = document.getElementById("tray-copy-mcp-btn");
  const trayUndoMcpBtn = document.getElementById("tray-undo-mcp-btn");
  const trayOpenSettingsBtn = document.getElementById("tray-open-mcp-settings-btn");

  const lwWakeBtn = document.getElementById("lightweight-wake-workbench-btn");
  const lwTestMcpBtn = document.getElementById("lightweight-test-mcp-btn");
  const lwCopyMcpBtn = document.getElementById("lightweight-copy-mcp-btn");
  const lwUndoBtn = document.getElementById("lightweight-undo-btn");
  const settingsEnterLwBtn = document.getElementById("settings-enter-lightweight-btn");

  if (trayBtn) {
    trayBtn.onclick = (ev) => {
      ev.stopPropagation();
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "toggle_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
    };
  }

  const handleToggleRuntimeMode = async () => {
    const isCurrentlyLightweight = wb.systemTrayUiState.runtimeMode === "headless_mcp";
    if (isCurrentlyLightweight) {
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "wake_workbench",
      });
      await callIpc("wake_workbench_from_tray", {});
      showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
    } else {
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "enter_lightweight_mcp",
      });
      await callIpc("enter_lightweight_mcp_mode", {});
      showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
    }
    syncSystemTrayAndLightweightUi();
  };

  if (modeToggleBtn) {
    modeToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      void handleToggleRuntimeMode();
    };
  }
  if (lwWakeBtn) {
    lwWakeBtn.onclick = (ev) => {
      ev.stopPropagation();
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "wake_workbench",
      });
      void callIpc("wake_workbench_from_tray", {}).then(() => {
        syncSystemTrayAndLightweightUi();
        showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
      });
    };
  }
  if (settingsEnterLwBtn) {
    settingsEnterLwBtn.onclick = (ev) => {
      ev.stopPropagation();
      const settingsModal = document.getElementById("ks-settings-modal");
      settingsModal?.classList.remove("open");
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "enter_lightweight_mcp",
      });
      void callIpc("enter_lightweight_mcp_mode", {}).then(() => {
        syncSystemTrayAndLightweightUi();
        showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
      });
    };
  }

  const handleSetMcpProjectScope = async (scope: string) => {
    const cleanScope = (scope || "all").trim() || "all";
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "set_mcp_project_scope",
      scope: cleanScope,
    });
    await callIpc("set_mcp_project_scope", { scope: cleanScope });
    syncSystemTrayAndLightweightUi();
    if (cleanScope === "all") {
      showToast(t("tray.scopeAll"), "MCP · SCOPE");
    } else {
      const proj = wb.SNAP?.projects.find((p) => p.project_id === cleanScope);
      showToast(proj?.name ?? cleanScope, "MCP · PINNED");
    }
  };

  if (trayProjSelect) {
    trayProjSelect.onchange = () => {
      void handleSetMcpProjectScope(trayProjSelect.value);
    };
  }
  if (settingsMcpScopeSelect) {
    settingsMcpScopeSelect.onchange = () => {
      void handleSetMcpProjectScope(settingsMcpScopeSelect.value);
    };
  }
  if (settingsTrayBadgeModeSelect) {
    settingsTrayBadgeModeSelect.onchange = async () => {
      const mode = (settingsTrayBadgeModeSelect.value || "none") as TrayIconStatusMode;
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "configure_tray_display",
        iconStatusMode: mode,
      });
      await callIpc("configure_system_tray_display", {
        icon_status_mode: mode,
      });
      syncSystemTrayAndLightweightUi();
    };
  }
  if (settingsTrayMenuStatusSelect) {
    settingsTrayMenuStatusSelect.onchange = async () => {
      const showStatus = settingsTrayMenuStatusSelect.value === "on";
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "configure_tray_display",
        menuShowStatus: showStatus,
      });
      await callIpc("configure_system_tray_display", {
        menu_show_status: showStatus,
      });
      syncSystemTrayAndLightweightUi();
    };
  }

  const executeBuiltinMcpWriteTest = async () => {
    const activeCaseFile =
      wb.SNAP?.vault_files.find((f) => f.kind === "case") ?? wb.SNAP?.vault_files[0];
    const caseId = activeCaseFile?.id ?? "w-supply-crisis";
    const nodeId = `f-tray-${Date.now().toString(36).slice(-4)}`;
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "record_mcp_call",
      tool: "keystave_upsert",
      agent: "mcp:tray-agent",
    });
    await callIpc("dispatch_builtin_mcp_rpc", {
      agent_name: "mcp:tray-agent",
      rpc: {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          name: "keystave_upsert",
          arguments: {
            case_id: caseId,
            title: activeCaseFile?.title ?? caseId,
            nodes: [
              {
                id: nodeId,
                node_type: "fact",
                content:
                  wb.currentLang === "zh"
                    ? `由内置 Headless MCP 写入的外部 Agent 事实节点 (${nodeId})`
                    : `External Agent fact written via built-in Headless MCP (${nodeId})`,
                event_time: new Date().toISOString().slice(0, 10),
                entities: ["TrayAgent"],
              },
            ],
            edges: [],
          },
        },
      },
    });
    showToast(t("tray.mcpTestedToast"), "MCP · UPSERT");
  };

  if (trayTestMcpBtn) {
    trayTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void executeBuiltinMcpWriteTest();
    };
  }
  if (lwTestMcpBtn) {
    lwTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void executeBuiltinMcpWriteTest();
    };
  }

  const copyBuiltinMcpCommand = async () => {
    const cmd =
      wb.SNAP?.system_tray?.builtin_mcp_stdio_cmd ??
      'keystave-desktop-tauri --mcp --vault "./my-universe"';
    try {
      await navigator.clipboard?.writeText(cmd);
    } catch {
      // Clipboard may be unavailable in headless test environments
    }
    showToast(t("agent.copied"), "MCP");
  };

  if (trayCopyMcpBtn) {
    trayCopyMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void copyBuiltinMcpCommand();
    };
  }
  if (lwCopyMcpBtn) {
    lwCopyMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void copyBuiltinMcpCommand();
    };
  }

  const undoLastMcpMutation = async () => {
    await callIpc("undo_last_mutation", {});
    showToast(t("top.undo"), "UNDO");
  };

  if (trayUndoMcpBtn) {
    trayUndoMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void undoLastMcpMutation();
    };
  }
  if (lwUndoBtn) {
    lwUndoBtn.onclick = (ev) => {
      ev.stopPropagation();
      void undoLastMcpMutation();
    };
  }

  if (trayOpenSettingsBtn) {
    trayOpenSettingsBtn.onclick = (ev) => {
      ev.stopPropagation();
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "close_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
      setActiveSettingsTab("mcp");
      const settingsModal = document.getElementById("ks-settings-modal");
      settingsModal?.classList.add("open");
    };
  }

  // Expose native OS System Tray bridge callbacks so the Rust `tray-icon` host can
  // immediately open the MCP settings tab or trigger a live state refresh when waking
  // or remounting the Desktop Window/WebView shell.
  if (typeof window !== "undefined") {
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord.__ksOpenMcpSettingsFromTray = () => {
      setActiveSettingsTab("mcp");
      document.getElementById("ks-settings-modal")?.classList.add("open");
    };
    winRecord.__ksSyncStateFromTray = () => {
      void callIpc("snapshot_state", {});
    };
    if (window.location.search.includes("openSettings=mcp")) {
      setActiveSettingsTab("mcp");
      document.getElementById("ks-settings-modal")?.classList.add("open");
    }
  }

  document.addEventListener("mousedown", (ev) => {
    if (!wb.systemTrayUiState.trayMenuOpen) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (trayWrap?.contains(target) || target.closest("#ks-custom-select-portal")) return;
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "close_tray_menu",
    });
    syncSystemTrayAndLightweightUi();
  });
}
let agentLoadedProjectId = "";
let agentPopoverMode: "slash" | "mention" | null = null;
let agentPopoverIndex = 0;
let agentLoadedBranchId = "main";

// ── Pi Agent Runtime (`@mariozechner/pi-agent-core` + 5 Bi-Temporal Causal Tools) ──
const piAgentRuntime = new KeystavePiAgentRuntime({
  // Inside the desktop shell the host attaches the BYOK key; the browser preview has no relay.
  relayLlmRequest: getTauriInvoke()
    ? async (api, body) =>
        (await getTauriInvoke()!("byok_proxy_request", { api, body })) as {
          status: number;
          body: unknown;
        }
    : undefined,
  getVaultContext: () => {
    const activeProj =
      wb.SNAP?.projects.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP?.projects[0];
    const ctxItems = computeAgentContextItems();
    const ctxNodeId = ctxItems.find((c) => c.kind === "node")?.value ?? wb.focusedNodeId;
    const ctxEntity = ctxItems.find((c) => c.kind === "entity")?.value ?? wb.SNAP?.highlighted_entity ?? null;
    const ctxSlice = ctxItems.find((c) => c.kind === "slice")?.value ?? wb.SNAP?.scrubber_timestamp ?? null;
    const ctxBranch = ctxItems.find((c) => c.kind === "branch")?.value ?? wb.SNAP?.active_branch_id ?? "main";
    const entityNames = wb.SNAP?.entity_names ?? [];

    return {
      project_id: wb.SNAP?.active_project_id ?? "default",
      project_name: activeProj?.name ?? "Keystave Vault",
      project_mode: activeProj?.mode ?? "decision_os",
      active_file_path: wb.SNAP?.active_file_path ?? "cases/index.md",
      active_branch_id: ctxBranch,
      scrubber_timestamp: ctxSlice,
      highlighted_entity: ctxEntity,
      focused_node_id: ctxNodeId,
      pinned_node_ids: ctxItems.filter((c) => c.kind === "node").map((c) => c.value),
      nodes: (wb.SNAP?.scene.nodes ?? []).map((n) => ({
        node_id: n.node_id,
        branch_id: n.branch_id,
        case_id: n.case_id,
        layer: n.layer,
        node_type: n.node_type,
        status: n.status,
        event_time: n.event_time,
        recorded_at: n.recorded_at,
        invalidated_at: n.invalidated_at,
        content: n.content,
        entities: entityNames.filter((e) => n.content.includes(e)),
        sources: n.sources ?? [],
        line_number: n.line_number,
      })),
      edges: (wb.SNAP?.scene.edges ?? []).map((e) => ({
        source_id: e.source_id,
        target_id: e.target_id,
        branch_id: e.branch_id,
        polarity: e.polarity,
        relation: e.relation,
      })),
    };
  },
  executeUpsert: async (rawText: string) => {
    setSaveStatus(t("top.syncing"), "syncing");
    const snap = await callIpc("submit_cmd_k_dump", { raw_text: rawText.trim() });
    setSaveStatus(t("top.synced"), "synced");
    const latestMut = snap.overview.recent_mutations[0];
    const nodeMatch = latestMut?.summary.match(/#([a-z]+-\d+)/i);
    const newNodeId = nodeMatch ? nodeMatch[1] : "d-new";
    wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;
    const newNode = findSnapNode(newNodeId);
    return {
      node_id: newNodeId,
      node_type: newNode?.node_type ?? "decision",
      file_path: snap.active_file_path,
      markdown_line: `+ ${rawText.trim()}`,
      mutation_id: latestMut?.mutation_id,
    };
  },
  executeWhatIfBranch: async (params) => {
    const cleanSlug = params.branch_slug.replace(/^what-if\//i, "");
    const branchId = `what-if/${cleanSlug}`;
    ensureCanvasStageForAgentAction();
    wb.showAllWhatIfBranches = false;
    await callIpc("create_what_if_branch", {
      branch_slug: cleanSlug,
      pivot_node_id: params.pivot_node_id,
      title: params.title || cleanSlug,
      hypothesis: params.hypothesis,
      decision_content: params.decision_content,
    });
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    renderWhatIfBottomDock(true);
    focusWhatIfScenarioOnCanvas({
      kind: "branch",
      branchId,
      pivotNodeId: params.pivot_node_id,
    });
    return {
      branch_id: branchId,
      pivot_node_id: params.pivot_node_id,
      title: params.title,
      hypothesis: params.hypothesis,
      decision_content: params.decision_content,
    };
  },
  executeDistillPrinciple: async (params) => {
    const snap = await callIpc("distill_principle", {
      title: params.title,
      content: params.content,
      linked_nodes: params.derived_from,
    });
    const latestMut = snap.overview.recent_mutations[0];
    const prinMatch = latestMut?.summary.match(/#(prin-\d+)/);
    const newPrinId = prinMatch ? `#${prinMatch[1]}` : "#prin-new";
    wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;
    return {
      principle_id: newPrinId,
      title: params.title,
      content: params.content,
      derived_from: params.derived_from,
    };
  },
});

function bumpAgentFeed() {
  wb.agentFeedVersion++;
}

function pushAgentMessage(msg: Omit<AgentChatMessage, "id" | "timestamp"> & { id?: string }) {
  wb.agentChatHistory.push({
    id: msg.id ?? `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowTimeHHMMSS(),
    ...msg,
  } as AgentChatMessage);
  bumpAgentFeed();
  renderAgentChatFeed(true);
}

function findAgentMessage(id: string | undefined): AgentChatMessage | undefined {
  if (!id) return undefined;
  return wb.agentChatHistory.find((m) => m.id === id);
}

function isAgentPanelVisible(): boolean {
  return (
    wb.rightPanelView === "agent" &&
    (wb.activeStageMode === "preview" || wb.canvasDrawerState === "expanded")
  );
}

export function openAgentPanel(
  opts: { prefill?: string; subView?: AgentPanelSubView; mode?: RightDrawerExpandMode } = {},
) {
  expandRightDrawer({ view: "agent", mode: opts.mode });
  setAgentSubView(opts.subView ?? "chat");
  requestAnimationFrame(() => {
    const input = getAgentComposerInput();
    if (input && (opts.subView ?? "chat") === "chat") {
      if (opts.prefill !== undefined) {
        input.value = opts.prefill;
        onAgentComposerInput();
      }
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });
}

export function toggleAgentPanel() {
  if (isAgentPanelVisible()) {
    closeRightDrawer({ exitPreviewToCanvas: true });
  } else {
    openAgentPanel();
  }
}

export function toggleAgentFocusMode() {
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  } else {
    setRightPanelView("agent");
    setStageMode("preview");
  }
  syncStageToggleButtons();
}

export function setAgentSubView(view: AgentPanelSubView) {
  wb.agentSubView = view;
  const root = document.getElementById("agent-panel-view");
  root?.setAttribute("data-agent-subview", view);
  document.querySelectorAll<HTMLElement>("[data-agent-subview-btn]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.agentSubviewBtn === view);
  });
  if (view === "activity") {
    wb.agentUnreadActivity = 0;
    wb.agentActivitySignature = "";
    renderAgentActivity();
  }
  syncAgentUnreadBadge();
}

function syncAgentUnreadBadge() {
  const badge = document.getElementById("agent-activity-unread");
  if (!badge) return;
  badge.textContent = wb.agentUnreadActivity > 9 ? "9+" : String(wb.agentUnreadActivity);
  badge.classList.toggle("visible", wb.agentUnreadActivity > 0);
}

/** Camera-safe focus: keeps the panel open and the node visible left of the dragged drawer width. */
function focusNodeFromAgent(nodeId: string) {
  const cleanId = cleanNodeIdOf(nodeId);
  const nodeObj = findSnapNode(cleanId);
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
  wb.focusedNodeId = cleanId;
  centerCameraOnNode(cleanId);
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.85);
  if (nodeObj) {
    void selectNodeOnCanvas(nodeObj.case_id, nodeObj.line_number, cleanId, false);
  }
  renderAgentContextBar();
}

function ensureCanvasStageForAgentAction() {
  if (wb.activeStageMode === "preview") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }
}

// ── Project Scope & Context Chips ──

function syncAgentProjectScope() {
  if (!wb.SNAP) return;
  const activeBranch = wb.SNAP.active_branch_id || "main";
  if (agentLoadedProjectId !== wb.SNAP.active_project_id) {
    agentLoadedProjectId = wb.SNAP.active_project_id;
    agentLoadedBranchId = activeBranch;
    wb.agentChatHistory = [];
    wb.agentPinnedContext = [];
    wb.agentDismissedContext.clear();
    wb.agentLockedNodeId = null;
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, activeBranch);
    bumpAgentFeed();
  } else if (agentLoadedBranchId !== activeBranch) {
    agentLoadedBranchId = activeBranch;
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, activeBranch);
  }
}

function computeAgentContextItems(): AgentContextItem[] {
  if (!wb.SNAP) return [];
  const items: AgentContextItem[] = [];
  const activeNodeIds = wb.agentFollowCanvas
    ? wb.selectedNodeIds.size > 0
      ? Array.from(wb.selectedNodeIds)
      : wb.focusedNodeId
        ? [cleanNodeIdOf(wb.focusedNodeId)]
        : []
    : wb.agentLockedNodeId
      ? [cleanNodeIdOf(wb.agentLockedNodeId)]
      : [];
  for (const rawId of activeNodeIds) {
    const cleanId = cleanNodeIdOf(rawId);
    items.push({
      key: `node:${cleanId}`,
      kind: "node",
      value: cleanId,
      label: `#${cleanId}`,
      removable: true,
    });
  }
  if (wb.SNAP.highlighted_entity) {
    items.push({
      key: `entity:${wb.SNAP.highlighted_entity}`,
      kind: "entity",
      value: wb.SNAP.highlighted_entity,
      label: `@${wb.SNAP.highlighted_entity}`,
      removable: true,
    });
  }
  if (wb.SNAP.scrubber_timestamp) {
    items.push({
      key: `slice:${wb.SNAP.scrubber_timestamp}`,
      kind: "slice",
      value: wb.SNAP.scrubber_timestamp,
      label: `${t("agent.ctxSlice")} ${wb.SNAP.scrubber_timestamp}`,
      removable: true,
    });
  }
  if (wb.SNAP.active_branch_id && wb.SNAP.active_branch_id !== "main") {
    items.push({
      key: `branch:${wb.SNAP.active_branch_id}`,
      kind: "branch",
      value: wb.SNAP.active_branch_id,
      label: wb.SNAP.active_branch_id,
      removable: true,
    });
  }
  for (const p of wb.agentPinnedContext) {
    if (!items.some((it) => it.key === p.key)) {
      items.push(p);
    }
  }
  return items.filter((it) => !wb.agentDismissedContext.has(it.key));
}

function getAgentContextNodeIds(): string[] {
  return computeAgentContextItems()
    .filter((c) => c.kind === "node")
    .map((c) => c.value);
}

function contextChipIcon(kind: AgentContextItem["kind"]): string {
  switch (kind) {
    case "project":
      return Icons.layers;
    case "doc":
      return Icons.fileText;
    case "slice":
      return Icons.clock;
    case "branch":
      return Icons.gitBranch;
    case "node":
      return Icons.hash;
    case "entity":
      return Icons.user;
    default:
      return Icons.tag;
  }
}

function renderAgentContextBar(force = false) {
  const bar = document.getElementById("agent-context-bar");
  if (!bar || !wb.SNAP) return;
  const items = computeAgentContextItems();
  const sig = `${wb.currentLang}|${wb.agentFollowCanvas}|${items.map((i) => i.key).join(",")}`;
  if (!force && sig === wb.agentContextSignature) return;
  wb.agentContextSignature = sig;

  bar.classList.toggle("empty", items.length === 0);
  if (items.length === 0) {
    bar.innerHTML = "";
    return;
  }

  const chips = items
    .map((it) => {
      const node = it.kind === "node" ? findSnapNode(it.value) : undefined;
      const statusCls = node ? ` st-${node.status}` : "";
      return `<span class="ap-ctx-chip kind-${it.kind}${statusCls}${it.pinned ? " pinned" : ""}" data-ctx-key="${escapeHtml(it.key)}" title="${escapeHtml(it.kind === "node" && node ? node.content : it.value)}">
        ${contextChipIcon(it.kind)}
        <span class="ap-ctx-chip-text">${escapeHtml(it.label)}</span>
        ${it.removable ? `<button type="button" class="ap-ctx-remove" data-ctx-remove="${escapeHtml(it.key)}" aria-label="remove">${Icons.close}</button>` : ""}
      </span>`;
    })
    .join("");

  bar.innerHTML = `<div class="ap-ctx-chips">${chips}</div>
    <button type="button" class="ap-follow-toggle ${wb.agentFollowCanvas ? "active" : ""}" id="agent-follow-canvas-btn" title="${escapeHtml(t("agent.followCanvasTip"))}">
      ${Icons.target}<span>${escapeHtml(t("agent.followCanvas"))}</span>
    </button>`;
}

function onAgentContextBarClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  const removeBtn = target.closest<HTMLElement>("[data-ctx-remove]");
  if (removeBtn) {
    ev.stopPropagation();
    const key = removeBtn.dataset.ctxRemove ?? "";
    const pinnedIdx = wb.agentPinnedContext.findIndex((p) => p.key === key);
    if (pinnedIdx >= 0) {
      wb.agentPinnedContext.splice(pinnedIdx, 1);
    } else {
      wb.agentDismissedContext.add(key);
    }
    renderAgentContextBar(true);
    return;
  }
  if (target.closest("#agent-ctx-add-btn")) {
    const input = getAgentComposerInput();
    if (input) {
      const needsSpace = input.value.length > 0 && !/\s$/.test(input.value);
      input.value = `${input.value}${needsSpace ? " " : ""}@`;
      input.focus();
      onAgentComposerInput();
    }
    return;
  }
  if (target.closest("#agent-follow-canvas-btn")) {
    wb.agentFollowCanvas = !wb.agentFollowCanvas;
    wb.agentLockedNodeId = wb.agentFollowCanvas ? null : wb.focusedNodeId;
    renderAgentContextBar(true);
    return;
  }
  const chip = target.closest<HTMLElement>("[data-ctx-key]");
  if (chip) {
    const item = computeAgentContextItems().find((c) => c.key === chip.dataset.ctxKey);
    if (!item) return;
    if (item.kind === "node") focusNodeFromAgent(item.value);
    else if (item.kind === "doc") {
      void callIpc("open_markdown_file", { rel_path: item.value });
      setRightPanelView("doc");
    } else if (item.kind === "entity") {
      void executeAgentActionChip("highlight_entity", item.value, "");
    }
  }
}

function detectAgentIntent(text: string): AgentIntent | "slash" {
  const s = text.trim();
  if (!s) return "ask";
  if (s.startsWith("/")) return "slash";
  if (s.startsWith("- [")) return "weave";
  const question =
    /[?？]|为什么|如何|怎么|总结|分析|有哪些|什么|帮我|查看|巡检|诊断|解释|是否|能否|哪些|why|how|what|which|summar|audit|explain|should|could/i.test(
      s,
    );
  const event =
    /\b20\d{2}-\d{2}-\d{2}\b/.test(s) ||
    ((s.includes("@") || s.includes("#")) &&
      /决定|签署|发现|启动|确认|推翻|证伪|完成|切换|上线|撤回|暂停|decided|launched|signed|found|shipped|paused/i.test(
        s,
      ));
  return event && !question ? "weave" : "ask";
}

function findSlashCommand(token: string): AgentSlashCommand | undefined {
  const lower = token.toLowerCase();
  return AGENT_SLASH_COMMANDS.find((c) => c.aliases.some((a) => a.toLowerCase() === lower));
}

function slashToken(cmd: AgentSlashCommand): string {
  return wb.currentLang === "zh" ? cmd.aliases[0] : cmd.aliases[1];
}

function renderAgentIntentHint() {
  const hint = document.getElementById("agent-intent-hint");
  const input = getAgentComposerInput();
  if (!hint || !input || !wb.SNAP) return;
  const raw = input.value;
  const detected = detectAgentIntent(raw);
  if (detected === "slash") {
    const token = raw.trim().slice(1).split(/\s+/)[0] ?? "";
    const cmd = findSlashCommand(token);
    hint.className = "ap-intent-hint intent-slash";
    hint.innerHTML = `${Icons.slash}<span>${escapeHtml(cmd ? t(`agent.cmd.${cmd.id}.desc`) : t("agent.hintSlash"))}</span>`;
    hint.removeAttribute("data-toggleable");
    return;
  }
  const effective = wb.agentIntentOverride ?? detected;
  hint.setAttribute("data-toggleable", raw.trim() ? "true" : "false");
  hint.title = raw.trim() ? t("agent.hintToggle") : "";
  if (effective === "weave") {
    hint.className = "ap-intent-hint intent-weave";
    hint.innerHTML = `${Icons.edit}<span>${escapeHtml(t("agent.hintWeave"))} ${escapeHtml(fileBaseName(wb.SNAP.active_file_path))}</span>`;
  } else {
    hint.className = "ap-intent-hint intent-ask";
    hint.innerHTML = `${Icons.chat}<span>${escapeHtml(t("agent.hintAsk"))}</span>`;
  }
}

function autosizeAgentComposer(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${Math.min(168, Math.max(22, input.scrollHeight))}px`;
}

function onAgentComposerInput() {
  const input = getAgentComposerInput();
  if (!input) return;
  autosizeAgentComposer(input);
  if (!input.value.trim()) {
    wb.agentIntentOverride = null;
  }
  renderAgentIntentHint();

  const value = input.value;
  const caret = input.selectionStart ?? value.length;
  const beforeCaret = value.slice(0, caret);

  if (/^\/[^\s]*$/.test(beforeCaret)) {
    openAgentPopover("slash", beforeCaret.slice(1));
    return;
  }
  const mention = beforeCaret.match(/(^|\s)@([^\s@]*)$/);
  if (mention) {
    openAgentPopover("mention", mention[2]);
    return;
  }
  closeAgentPopover();
}

export function buildSlashPopoverItems(query: string): AgentPopoverItem[] {
  const q = query.toLowerCase();
  const builtins: AgentPopoverItem[] = AGENT_SLASH_COMMANDS.filter(
    (c) => !q || c.aliases.some((a) => a.toLowerCase().startsWith(q)),
  ).map((c) => ({
    key: `slash:${c.id}`,
    icon: c.icon,
    label: `/${slashToken(c)}`,
    desc: t(`agent.cmd.${c.id}.desc`),
    apply: () => {
      const input = getAgentComposerInput();
      if (!input) return;
      if (c.id === "weave") {
        input.value = `/${slashToken(c)} `;
        input.focus();
        onAgentComposerInput();
        closeAgentPopover();
        return;
      }
      input.value = "";
      closeAgentPopover();
      onAgentComposerInput();
      void submitAgentPrompt(`/${slashToken(c)}`);
    },
  }));

  const pluginItems: AgentPopoverItem[] = [];
  if (wb.pluginHost) {
    const seenSlashKeys = new Set<string>(
      builtins.map((b) => b.label.replace(/^\//, "").toLowerCase()),
    );
    for (const [cmdKey, entry] of wb.pluginHost.slots.map("agent.slashCommand").entries()) {
      const cleanKey = cmdKey.replace(/^\//, "");
      seenSlashKeys.add(cleanKey.toLowerCase());
      if (!q || cleanKey.toLowerCase().startsWith(q)) {
        const desc =
          typeof entry.ext.description === "object"
            ? (wb.currentLang === "zh" ? entry.ext.description.zh : entry.ext.description.en)
            : entry.ext.description;
        pluginItems.push({
          key: `slash:plugin:${cleanKey}`,
          icon: Icons.zap,
          label: `/${cleanKey}`,
          desc,
          apply: () => {
            const input = getAgentComposerInput();
            if (!input) return;
            input.value = `/${cleanKey} `;
            input.focus();
            onAgentComposerInput();
            closeAgentPopover();
          },
        });
      }
    }
    for (const [toolName, entry] of wb.pluginHost.slots.map("agent.tool").entries()) {
      const cleanTool = toolName.replace(/^\//, "");
      if (seenSlashKeys.has(cleanTool.toLowerCase())) continue;
      const desc =
        typeof entry.ext.description === "object"
          ? (wb.currentLang === "zh" ? entry.ext.description.zh : entry.ext.description.en)
          : entry.ext.description;
      const label = `/tool ${cleanTool}`;
      if (
        !q ||
        cleanTool.toLowerCase().includes(q) ||
        "tool".startsWith(q) ||
        desc.toLowerCase().includes(q)
      ) {
        pluginItems.push({
          key: `slash:tool:${cleanTool}`,
          icon: Icons.zap,
          label,
          desc,
          apply: () => {
            const input = getAgentComposerInput();
            if (!input) return;
            input.value = `${label} `;
            input.focus();
            onAgentComposerInput();
            closeAgentPopover();
          },
        });
      }
    }
    for (const [cmdId, entry] of wb.pluginHost.slots.map("command").entries()) {
      const title =
        typeof entry.ext.title === "object"
          ? (wb.currentLang === "zh" ? entry.ext.title.zh : entry.ext.title.en)
          : entry.ext.title;
      const label = `/cmd ${cmdId}`;
      if (
        !q ||
        cmdId.toLowerCase().includes(q) ||
        "cmd".startsWith(q) ||
        title.toLowerCase().includes(q)
      ) {
        pluginItems.push({
          key: `slash:command:${cmdId}`,
          icon: Icons.sparkles,
          label,
          desc: entry.ext.shortcut ? `${title} (${entry.ext.shortcut})` : title,
          apply: () => {
            const input = getAgentComposerInput();
            if (input) {
              input.value = "";
              onAgentComposerInput();
            }
            closeAgentPopover();
            void submitAgentPrompt(label);
          },
        });
      }
    }
  }

  return [...builtins, ...pluginItems];
}

function buildMentionPopoverItems(query: string): AgentPopoverItem[] {
  if (!wb.SNAP) return [];
  const q = query.toLowerCase();
  const out: AgentPopoverItem[] = [];
  const pin = (item: AgentContextItem) => {
    wb.agentDismissedContext.delete(item.key);
    if (!wb.agentPinnedContext.some((p) => p.key === item.key)) {
      wb.agentPinnedContext.push(item);
    }
    const input = getAgentComposerInput();
    if (input) {
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret).replace(/(^|\s)@[^\s@]*$/, "$1");
      input.value = before + input.value.slice(caret);
      input.focus();
      input.setSelectionRange(before.length, before.length);
    }
    closeAgentPopover();
    renderAgentContextBar(true);
    renderAgentIntentHint();
  };

  for (const ent of wb.SNAP.entity_names) {
    if (!q || ent.toLowerCase().includes(q)) {
      out.push({
        key: `m-ent:${ent}`,
        icon: renderEntityGazeAvatarHtml(ent, 16),
        label: `@${ent}`,
        desc: t("agent.mentionEntity"),
        apply: () =>
          pin({ key: `entity:${ent}`, kind: "entity", value: ent, label: `@${ent}`, removable: true, pinned: true }),
      });
    }
  }
  const seen = new Set<string>();
  for (const n of wb.SNAP.scene.nodes) {
    const id = cleanNodeIdOf(n.node_id);
    if (seen.has(id) || n.branch_id !== "main") continue;
    seen.add(id);
    if (!q || id.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)) {
      out.push({
        key: `m-node:${id}`,
        icon: Icons.hash,
        label: `#${id}`,
        desc: n.content,
        apply: () =>
          pin({ key: `node:${id}`, kind: "node", value: id, label: `#${id}`, removable: true, pinned: true }),
      });
    }
  }
  for (const vf of wb.SNAP.vault_files) {
    if (!q || vf.rel_path.toLowerCase().includes(q) || vf.title.toLowerCase().includes(q)) {
      out.push({
        key: `m-doc:${vf.rel_path}`,
        icon: vf.kind === "principle" ? Icons.scale : Icons.fileText,
        label: fileBaseName(vf.rel_path),
        desc: vf.title,
        apply: () =>
          pin({
            key: `doc:${vf.rel_path}`,
            kind: "doc",
            value: vf.rel_path,
            label: fileBaseName(vf.rel_path),
            removable: true,
            pinned: true,
          }),
      });
    }
  }
  return out.slice(0, 8);
}

function openAgentPopover(mode: "slash" | "mention", query: string) {
  agentPopoverMode = mode;
  wb.agentPopoverItems = mode === "slash" ? buildSlashPopoverItems(query) : buildMentionPopoverItems(query);
  agentPopoverIndex = 0;
  renderAgentPopover();
}

function closeAgentPopover() {
  agentPopoverMode = null;
  wb.agentPopoverItems = [];
  renderAgentPopover();
}

function renderAgentPopover() {
  const pop = document.getElementById("agent-composer-popover");
  if (!pop) return;
  if (!agentPopoverMode) {
    pop.classList.remove("open");
    pop.innerHTML = "";
    return;
  }
  const header = agentPopoverMode === "slash" ? t("agent.popSlash") : t("agent.popMention");
  const rows = wb.agentPopoverItems.length
    ? wb.agentPopoverItems
        .map(
          (it, idx) => `<button type="button" class="ap-pop-item ${idx === agentPopoverIndex ? "active" : ""}" data-pop-idx="${idx}">
            <span class="ap-pop-icon">${it.icon}</span>
            <span class="ap-pop-label">${escapeHtml(it.label)}</span>
            <span class="ap-pop-desc">${escapeHtml(it.desc)}</span>
          </button>`,
        )
        .join("")
    : `<div class="ap-pop-empty">${escapeHtml(t("agent.mentionEmpty"))}</div>`;
  pop.innerHTML = `<div class="ap-pop-header">${escapeHtml(header)}</div>${rows}`;
  pop.classList.add("open");
}

function onAgentComposerKeydown(ev: KeyboardEvent) {
  if (agentPopoverMode) {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const n = wb.agentPopoverItems.length;
      if (n > 0) {
        agentPopoverIndex = (agentPopoverIndex + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
        renderAgentPopover();
      }
      return;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && wb.agentPopoverItems.length > 0) {
      ev.preventDefault();
      wb.agentPopoverItems[agentPopoverIndex]?.apply();
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeAgentPopover();
      return;
    }
  }
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    const input = getAgentComposerInput();
    if (!input) return;
    const text = input.value;
    if (!text.trim()) return;
    input.value = "";
    autosizeAgentComposer(input);
    const override = wb.agentIntentOverride;
    wb.agentIntentOverride = null;
    renderAgentIntentHint();
    void submitAgentPrompt(text, override);
  }
}

async function submitAgentPrompt(rawText: string, override: AgentIntent | null = null) {
  const trimmed = rawText.trim();
  if (!trimmed || !wb.SNAP) return;
  if (wb.agentSubView !== "chat") setAgentSubView("chat");

  pushAgentMessage({ role: "user", htmlBody: `<p>${escapeHtml(trimmed)}</p>` });

  if (trimmed.startsWith("/")) {
    const [tokenWithSlash, ...rest] = trimmed.split(/\s+/);
    const token = tokenWithSlash.slice(1).toLowerCase();
    const remainder = rest.join(" ").trim();

    // Check plugin-registered slash commands and agent tools
    if (wb.pluginHost) {
      const slashRes = await wb.pluginHost.executeSlashCommand(token, remainder);
      if (slashRes.executed) {
        if (slashRes.error) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<p style="color:#F43F5E;">Plugin command error: ${escapeHtml(slashRes.error)}</p>`,
          });
        } else {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(slashRes.output)}</div>`,
          });
        }
        return;
      }

      if (token === "tool" && rest.length > 0) {
        const [toolName, ...toolRest] = rest;
        const toolArg = toolRest.join(" ").trim();
        const toolResult = await wb.pluginHost.executeAgentTool(toolName, {
          node_id: toolArg,
          query: toolArg,
        });
        if (toolResult.executed) {
          pushAgentMessage({
            role: "agent",
            htmlBody: toolResult.error
              ? `<p style="color:#F43F5E;">Plugin tool error: ${escapeHtml(toolResult.error)}</p>`
              : `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(toolResult.output)}</div>`,
          });
          return;
        }
      } else if (wb.pluginHost.slots.map("agent.tool").has(token)) {
        const toolResult = await wb.pluginHost.executeAgentTool(token, {
          node_id: remainder,
          query: remainder,
        });
        if (toolResult.executed) {
          pushAgentMessage({
            role: "agent",
            htmlBody: toolResult.error
              ? `<p style="color:#F43F5E;">Plugin tool error: ${escapeHtml(toolResult.error)}</p>`
              : `<div class="plugin-agent-response">${formatPluginAgentMarkdownToHtml(toolResult.output)}</div>`,
          });
          return;
        }
      } else if (token === "cmd" && remainder) {
        const ok = wb.pluginHost.executeCommand(remainder);
        if (ok) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">Executed command: <code>${escapeHtml(remainder)}</code></div>`,
          });
          return;
        }
      } else if (wb.pluginHost.slots.map("command").has(tokenWithSlash.slice(1))) {
        const cmdId = tokenWithSlash.slice(1);
        const ok = wb.pluginHost.executeCommand(cmdId);
        if (ok) {
          pushAgentMessage({
            role: "agent",
            htmlBody: `<div class="plugin-agent-response">Executed command: <code>${escapeHtml(cmdId)}</code></div>`,
          });
          return;
        }
      }
    }

    const cmd = findSlashCommand(token);
    if (!cmd) {
      pushAgentMessage({
        role: "agent",
        htmlBody: `<p>${escapeHtml(t("agent.unknownCommand"))}</p>`,
        followUps: AGENT_SLASH_COMMANDS.slice(0, 3).map((c) => ({
          kind: "run_skill",
          label: `/${slashToken(c)}`,
          value: c.skill,
        })),
      });
      return;
    }
    if (cmd.skill === "weave") {
      if (!remainder) {
        pushAgentMessage({ role: "agent", htmlBody: `<p>${escapeHtml(t("agent.weaveNeedsText"))}</p>` });
        return;
      }
      await executeSemanticWeaveToMarkdown(remainder);
      return;
    }
    await runAgentQuickSkill(cmd.skill);
    return;
  }

  const intent = override ?? (detectAgentIntent(trimmed) as AgentIntent);
  if (intent === "weave") {
    await executeSemanticWeaveToMarkdown(trimmed);
    return;
  }
  await answerAgentQuestion(trimmed);
}

// ── Message Rendering (Trace · Linked Body · Result Card · Follow-Ups) ──

function linkifyAgentRefs(html: string): string {
  return html
    .replace(/<code>#([a-zA-Z0-9_-]+)<\/code>/g, (_m, id: string) => {
      const node = findSnapNode(id);
      const st = node ? ` st-${node.status}` : "";
      return `<button type="button" class="ap-ref ref-node${st}" data-ref-node="${escapeHtml(id)}">#${escapeHtml(id)}</button>`;
    })
    .replace(
      /<code>@(\d{4}-\d{2}-\d{2})<\/code>/g,
      (_m, d: string) =>
        `<button type="button" class="ap-ref ref-date" data-ref-date="${d}">${Icons.clock}${d}</button>`,
    )
    .replace(
      /<code>(what-if\/[a-zA-Z0-9_-]+)<\/code>/g,
      (_m, b: string) =>
        `<button type="button" class="ap-ref ref-branch" data-ref-branch="${escapeHtml(b)}">${Icons.gitBranch}${escapeHtml(b)}</button>`,
    )
    .replace(
      /<code>((?:cases|principles|sources)\/[^<]+?\.md)<\/code>/g,
      (_m, p: string) => {
        const icon = p.startsWith("sources/") ? Icons.sourceNote : Icons.fileText;
        return `<button type="button" class="ap-ref ref-doc" data-ref-doc="${escapeHtml(p)}">${icon}${escapeHtml(fileBaseName(p))}</button>`;
      },
    )
    .replace(
      /<strong>@([^<]+)<\/strong>/g,
      (_m, e: string) =>
        `<button type="button" class="ap-ref ref-entity" data-ref-entity="${escapeHtml(e)}">@${escapeHtml(e)}</button>`,
    );
}

function chipIcon(c: AgentActionChip): string {
  switch (c.kind) {
    case "focus_node":
      return c.accent === "rose" ? Icons.search : Icons.target;
    case "scrub_time":
      return Icons.rewind;
    case "switch_branch":
      return c.value === "main" ? Icons.undo : Icons.gitBranch;
    case "highlight_entity":
      return Icons.user;
    case "open_doc":
      return Icons.fileText;
    case "exec_weave":
      return Icons.edit;
    case "save_to_source":
      return Icons.sourceNote;
    case "run_skill": {
      const cmd = AGENT_SLASH_COMMANDS.find((s) => s.skill === c.value);
      return cmd?.icon ?? Icons.sparkles;
    }
    case "open_activity":
      return Icons.plug;
    default:
      return Icons.sparkles;
  }
}

function renderChipButtons(chips: AgentActionChip[] | undefined, cls = "ap-followup"): string {
  if (!chips || chips.length === 0) return "";
  return chips
    .slice(0, 3)
    .map(
      (c) =>
        `<button type="button" class="${cls}${c.accent ? ` accent-${c.accent}` : ""}" data-chip-kind="${escapeHtml(c.kind)}" data-chip-val="${escapeHtml(c.value)}" data-chip-extra="${escapeHtml(c.extra ?? "")}">${chipIcon(c)}<span>${escapeHtml(c.label)}</span></button>`,
    )
    .join("");
}

function renderAgentResultCard(msg: AgentChatMessage): string {
  const card = msg.card;
  if (!card) return "";
  const mid = escapeHtml(msg.id);
  const head = (icon: string, right = "") => `<div class="ap-card-head">
      <span class="ap-card-title">${icon}<span>${escapeHtml(card.title)}</span></span>
      ${card.meta ? `<span class="ap-card-meta">${escapeHtml(card.meta)}</span>` : ""}
      ${right}
    </div>`;

  if (card.kind === "write" || card.kind === "principle_written") {
    const undoBtn = card.undone
      ? `<span class="ap-card-status">${Icons.check}<span>${escapeHtml(t("agent.undone"))}</span></span>`
      : card.mutationId
        ? `<button type="button" class="ap-card-btn ghost" data-card-action="undo" data-msg-id="${mid}">${Icons.undo}<span>${escapeHtml(t("agent.undo"))}</span></button>`
        : "";
    return `<div class="ap-card tone-${card.tone}${card.undone ? " is-undone" : ""}">
      ${head(card.kind === "write" ? Icons.edit : Icons.scale, undoBtn)}
      ${card.body ? `<div class="ap-card-body">${escapeHtml(card.body)}</div>` : ""}
      ${card.code ? `<pre class="ap-diff">${escapeHtml(card.code)}</pre>` : ""}
    </div>`;
  }

  if (card.kind === "branch" && card.branch) {
    const b = card.branch;
    const actions = card.done
      ? `<button type="button" class="ap-card-btn" data-chip-kind="switch_branch" data-chip-val="${escapeHtml(b.slug)}" data-chip-extra="">${Icons.gitBranch}<span>${escapeHtml(t("agent.viewOnCanvas"))}</span></button>
         <button type="button" class="ap-card-btn ghost" data-chip-kind="switch_branch" data-chip-val="main" data-chip-extra="">${Icons.undo}<span>${escapeHtml(t("agent.backToMain"))}</span></button>`
      : `<button type="button" class="ap-card-btn primary" data-card-action="create-branch" data-msg-id="${mid}">${Icons.gitBranch}<span>${escapeHtml(t("agent.createBranch"))}</span></button>`;
    return `<div class="ap-card tone-${card.tone}">
      ${head(Icons.gitBranch)}
      <div class="ap-card-body">${escapeHtml(b.hypothesis)}</div>
      ${card.code ? `<pre class="ap-diff">${escapeHtml(card.code)}</pre>` : ""}
      <div class="ap-card-foot">
        <span class="ap-card-note">${escapeHtml(t("agent.mainUntouched"))}</span>
        <span class="ap-card-actions">${actions}</span>
      </div>
    </div>`;
  }

  if (card.kind === "principle_draft" && card.draft) {
    const d = card.draft;
    const sources = d.candidates
      .map((c) => {
        const on = d.sources.includes(c.id);
        return `<button type="button" class="ap-source-chip st-${escapeHtml(c.status)} ${on ? "on" : ""}" data-card-action="toggle-source" data-msg-id="${mid}" data-source-id="${escapeHtml(c.id)}" title="${escapeHtml(c.label)}">${on ? Icons.check : Icons.hash}<span>${escapeHtml(c.id)}</span></button>`;
      })
      .join("");
    return `<div class="ap-card tone-${card.tone}">
      ${head(Icons.scale)}
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftTitle"))}</span>
        <input type="text" data-draft-field="title" data-msg-id="${mid}" value="${escapeHtml(d.title)}" />
      </label>
      <label class="ap-field">
        <span>${escapeHtml(t("agent.draftContent"))}</span>
        <textarea data-draft-field="content" data-msg-id="${mid}" rows="4">${escapeHtml(d.content)}</textarea>
      </label>
      <div class="ap-field">
        <span>${escapeHtml(t("agent.draftSources"))}</span>
        <div class="ap-source-list">${sources}</div>
      </div>
      <div class="ap-card-foot">
        <span class="ap-card-note">principles/core-principles.md</span>
        <span class="ap-card-actions"><button type="button" class="ap-card-btn primary" data-card-action="write-principle" data-msg-id="${mid}">${Icons.scale}<span>${escapeHtml(t("agent.draftWrite"))}</span></button></span>
      </div>
    </div>`;
  }
  return "";
}

function renderAgentEmptyState(): string {
  if (!wb.SNAP) return "";
  const ov = wb.SNAP.overview;
  const mainNodes = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const stale = mainNodes.filter((n) => n.status === "stale");
  const pivot = stale[0] ?? mainNodes.find((n) => n.node_type === "decision");
  const proj = wb.SNAP.projects.find((p) => p.project_id === wb.SNAP?.active_project_id) ?? wb.SNAP.projects[0];

  const suggestions: Array<{ icon: string; label: string; run: string }> = [];
  if (stale.length > 0) {
    suggestions.push({ icon: Icons.search, label: tf("agent.suggestStale", { n: stale.length }), run: "skill:inspect_stale" });
  }
  suggestions.push({ icon: Icons.activity, label: t("agent.suggestSummary"), run: "skill:audit_project" });
  if (pivot) {
    suggestions.push({
      icon: Icons.gitBranch,
      label: tf("agent.suggestWhatIf", { id: `#${cleanNodeIdOf(pivot.node_id)}` }),
      run: "skill:propose_what_if",
    });
  }
  if (ov.falsified_nodes > 0) {
    suggestions.push({ icon: Icons.scale, label: t("agent.suggestDistill"), run: "skill:distill_principle" });
  } else if (wb.SNAP.entity_names[0]) {
    suggestions.push({
      icon: Icons.users,
      label: tf("agent.suggestEntity", { e: wb.SNAP.entity_names[0] }),
      run: "skill:trace_entities",
    });
  }

  return `<div class="ap-empty">
    <div class="ap-empty-title">${escapeHtml(t("agent.emptyTitle"))}</div>
    <div class="ap-empty-sub">${escapeHtml(proj?.name ?? "")}</div>
    <div class="ap-empty-stats">
      <span><b>${wb.SNAP.vault_files.length}</b>${escapeHtml(t("ov.docs"))}</span>
      <span class="st-active"><b>${ov.active_nodes}</b>${escapeHtml(t("ov.active"))}</span>
      <span class="st-stale"><b>${ov.stale_nodes}</b>${escapeHtml(t("ov.stale"))}</span>
      <span class="st-falsified"><b>${ov.falsified_nodes}</b>${escapeHtml(t("ov.falsified"))}</span>
    </div>
    <div class="ap-suggest-list">
      ${suggestions
        .slice(0, 4)
        .map(
          (s) =>
            `<button type="button" class="ap-suggest" data-suggest="${escapeHtml(s.run)}">${s.icon}<span>${escapeHtml(s.label)}</span></button>`,
        )
        .join("")}
    </div>
    <div class="ap-empty-tip">${escapeHtml(t("agent.emptyTip"))}</div>
  </div>`;
}

function renderAgentChatFeed(force = false) {
  const feedEl = document.getElementById("agent-chat-feed");
  if (!feedEl || !wb.SNAP) return;
  syncAgentProjectScope();
  const emptySig =
    wb.agentChatHistory.length === 0
      ? `${wb.SNAP.active_project_id}:${wb.SNAP.overview.stale_nodes}:${wb.SNAP.overview.falsified_nodes}:${wb.SNAP.overview.active_nodes}`
      : "";
  const sig = `${wb.currentLang}|${wb.agentFeedVersion}|${wb.agentChatHistory.length}|${emptySig}`;
  if (!force && sig === wb.agentFeedSignature) return;
  wb.agentFeedSignature = sig;

  if (wb.agentChatHistory.length === 0) {
    feedEl.innerHTML = renderAgentEmptyState();
    return;
  }

  feedEl.innerHTML = wb.agentChatHistory
    .map((msg) => {
      if (msg.role === "user") {
        return `<pi-user-message class="ap-msg ap-user" data-pi-component="user-message"><div class="ap-bubble">${msg.htmlBody}</div></pi-user-message>`;
      }
      const thinkingHtml = renderPiThinkingBlockHtml(msg.thinkingText, wb.currentLang, escapeHtml);
      const traceHtml = renderPiToolTraceBlockHtml(
        {
          traces: msg.trace,
          traceSummary: msg.traceSummary,
          traceMs: msg.traceMs,
          providerUsed: msg.providerUsed,
          modelUsed: msg.modelUsed,
        },
        escapeHtml,
      );
      const followHtml = renderChipButtons(msg.followUps);
      return `<pi-assistant-message class="ap-msg ap-agent" data-pi-component="assistant-message" data-msg-id="${escapeHtml(msg.id)}" data-pi-provider="${escapeHtml(msg.providerUsed ?? "embedded-pi")}" data-pi-model="${escapeHtml(msg.modelUsed ?? "pi-bitemporal-local")}">
        ${thinkingHtml}
        ${traceHtml}
        <div class="ap-body">${linkifyAgentRefs(msg.htmlBody)}</div>
        ${renderAgentResultCard(msg)}
        ${followHtml ? `<div class="ap-followups">${followHtml}</div>` : ""}
      </pi-assistant-message>`;
    })
    .join("");

  feedEl.scrollTop = feedEl.scrollHeight;
}

async function onAgentFeedClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;

  const suggest = target.closest<HTMLElement>("[data-suggest]");
  if (suggest) {
    const run = suggest.dataset.suggest ?? "";
    if (run.startsWith("skill:")) {
      const skill = run.slice(6);
      const cmd = AGENT_SLASH_COMMANDS.find((c) => c.skill === skill);
      pushAgentMessage({ role: "user", htmlBody: `<p>${escapeHtml(suggest.textContent?.trim() ?? (cmd ? `/${slashToken(cmd)}` : skill))}</p>` });
      await runAgentQuickSkill(skill);
    }
    return;
  }

  const ref = target.closest<HTMLElement>(".ap-ref");
  if (ref) {
    if (ref.dataset.refNode) focusNodeFromAgent(ref.dataset.refNode);
    else if (ref.dataset.refDate) await executeAgentActionChip("scrub_time", ref.dataset.refDate, "");
    else if (ref.dataset.refBranch) await executeAgentActionChip("switch_branch", ref.dataset.refBranch, "");
    else if (ref.dataset.refDoc) await executeAgentActionChip("open_doc", ref.dataset.refDoc, "");
    else if (ref.dataset.refEntity) await executeAgentActionChip("highlight_entity", ref.dataset.refEntity, "");
    return;
  }

  const chip = target.closest<HTMLElement>("[data-chip-kind]");
  if (chip) {
    await executeAgentActionChip(
      chip.dataset.chipKind as AgentActionChip["kind"],
      chip.dataset.chipVal ?? "",
      chip.dataset.chipExtra ?? "",
    );
    return;
  }

  const action = target.closest<HTMLElement>("[data-card-action]");
  if (!action) return;
  const msg = findAgentMessage(action.dataset.msgId);
  if (!msg || !msg.card) return;
  const card = msg.card;

  if (action.dataset.cardAction === "undo" && card.mutationId && !card.undone) {
    await callIpc("undo_last_mutation", { mutation_id: card.mutationId });
    card.undone = true;
    bumpAgentFeed();
    renderAgentChatFeed(true);
    showToast(t("agent.undone"), "UNDO");
    return;
  }
  if (action.dataset.cardAction === "toggle-source" && card.draft) {
    const sid = action.dataset.sourceId ?? "";
    const idx = card.draft.sources.indexOf(sid);
    if (idx >= 0) card.draft.sources.splice(idx, 1);
    else card.draft.sources.push(sid);
    bumpAgentFeed();
    renderAgentChatFeed(true);
    return;
  }
  if (action.dataset.cardAction === "write-principle" && card.draft) {
    const d = card.draft;
    if (!d.content.trim()) {
      showToast(t("agent.draftEmpty"), "PRINCIPLE");
      return;
    }
    card.done = true;
    await executeDistillPrincipleWrite(d.title, d.content, d.sources);
    return;
  }
  if (action.dataset.cardAction === "create-branch" && card.branch && !card.done) {
    await executeWhatIfBranch(msg);
  }
}

function onAgentFeedInput(ev: Event) {
  const el = ev.target as HTMLInputElement | HTMLTextAreaElement;
  const field = el.dataset?.draftField;
  if (!field) return;
  const msg = findAgentMessage(el.dataset.msgId);
  if (!msg?.card?.draft) return;
  if (field === "title") msg.card.draft.title = el.value;
  if (field === "content") msg.card.draft.content = el.value;
}

function onAgentFeedHover(ev: MouseEvent, entering: boolean) {
  const ref = (ev.target as HTMLElement).closest<HTMLElement>(".ap-ref.ref-node");
  if (!ref) return;
  wb.hoveredNodeId = entering ? cleanNodeIdOf(ref.dataset.refNode ?? "") : null;
}

// ── Actions ──

async function executeAgentActionChip(kind: AgentActionChip["kind"], val: string, _extra: string) {
  if (kind === "focus_node") {
    focusNodeFromAgent(val);
    return;
  }
  if (kind === "scrub_time") {
    ensureCanvasStageForAgentAction();
    const targetDate = val === "LIVE" ? null : val;
    const idx = wb.timelinePoints.findIndex((p) => p.date === targetDate);
    if (idx >= 0) {
      applyScrubberIndex(idx, true);
    } else {
      await callIpc("set_scrubber_timestamp", { timestamp: targetDate });
      triggerSmoothTemporalSliceTransition(undefined);
      showToast(targetDate ? `${t("timeline.slicePrefix")}${targetDate}` : t("timeline.liveHead"), "TIMELINE");
    }
    renderAgentContextBar();
    return;
  }
  if (kind === "switch_branch") {
    ensureCanvasStageForAgentAction();
    wb.showAllWhatIfBranches = false;
    await callIpc("set_active_branch", { branch_id: val, compare_with_main: true });
    setActiveBottomDockTab("what-if");
    renderWhatIfBottomDock(true);
    focusWhatIfScenarioOnCanvas(
      val === "main" ? { kind: "main" } : { kind: "branch", branchId: val },
    );
    const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
    if (branchSelect) branchSelect.value = val;
    showToast(val, "BRANCH");
    return;
  }
  if (kind === "highlight_entity") {
    ensureCanvasStageForAgentAction();
    const cleanEntity = val.replace(/^@/, "");
    await callIpc("highlight_entity_thread", { entity_name: cleanEntity });
    focusEntityThreadOnCanvas(cleanEntity);
    showToast(`@${cleanEntity}`, "ENTITY");
    return;
  }
  if (kind === "open_doc") {
    await callIpc("open_markdown_file", { rel_path: val });
    expandRightDrawer({ view: "doc" });
    const vf = wb.SNAP?.vault_files.find((f) => f.rel_path === val);
    if (vf && vf.kind !== "source") centerCameraOnTerritory(vf.id);
    return;
  }
  if (kind === "exec_weave") {
    await executeSemanticWeaveToMarkdown(val);
    return;
  }
  if (kind === "save_to_source") {
    if (!wb.SNAP) return;
    const dateStr = new Date().toISOString().slice(0, 10);
    const slug = `${dateStr}-agent-note-${Date.now().toString(36).slice(-4)}`;
    const title =
      wb.currentLang === "zh"
        ? `助理对话随写落档 · ${val.slice(0, 18)}`
        : `Agent Discussion Note · ${val.slice(0, 22)}`;
    const linkedCase =
      wb.SNAP.vault_files.find((f) => f.rel_path === wb.SNAP?.active_file_path && f.kind === "case") ??
      wb.SNAP.vault_files.find((f) => f.kind === "case");
    const lastAgentMsg = [...wb.agentChatHistory].reverse().find((m) => m.role === "agent");
    const plainReply = lastAgentMsg
      ? lastAgentMsg.htmlBody.replace(/<[^>]+>/g, "").trim()
      : val;
    const body = `## 讨论摘录 (${dateStr})\n\n- **议题**：${val}\n- **要点记录**：${plainReply.slice(0, 320)}\n`;
    await callIpc("create_source_file", {
      source_id: slug,
      title,
      content: body,
      linked_case_id: linkedCase?.id ?? "w-supply-crisis",
    });
    const relPath = `sources/${slug}.md`;
    pushAgentMessage({
      role: "agent",
      htmlBody:
        wb.currentLang === "zh"
          ? `<p>已将本次探讨保存至来源随写 <code>${escapeHtml(relPath)}</code>。您可随时在其中自由补充，并将核心结论提炼为节点。</p>`
          : `<p>Archived this discussion as a free-form source note at <code>${escapeHtml(relPath)}</code>.</p>`,
      followUps: [
        {
          kind: "open_doc",
          label: wb.currentLang === "zh" ? `打开 ${slug}.md` : `Open ${slug}.md`,
          value: relPath,
          accent: "indigo",
        },
      ],
    });
    showToast(`${t("source.savedToast")} ${relPath}`, "SOURCE");
    return;
  }
  if (kind === "run_skill") {
    await runAgentQuickSkill(val);
    return;
  }
  if (kind === "open_activity") {
    setAgentSubView("activity");
  }
}

function getPrincipleCandidates(): AgentPrincipleDraft["candidates"] {
  if (!wb.SNAP) return [];
  return wb.SNAP.scene.nodes
    .filter(
      (n) =>
        n.branch_id === "main" &&
        (n.status === "falsified" || n.status === "stale" || n.node_type === "decision"),
    )
    .slice(0, 8)
    .map((n) => ({ id: `#${cleanNodeIdOf(n.node_id)}`, label: n.content, status: n.status }));
}

function buildAgentMessageFromPiResult(
  piResult: Awaited<ReturnType<typeof piAgentRuntime.runPrompt>>,
  followUps: AgentActionChip[] = [],
): Omit<AgentChatMessage, "id" | "timestamp"> {
  const traces: AgentToolTrace[] = piResult.traces.map((tr) => ({
    tool: tr.tool,
    detail: tr.detail,
    result: tr.result,
  }));
  const recallDet = piResult.toolDetails.find((d) => d.details?.kind === "recall")?.details;
  const writeDet = piResult.toolDetails.find((d) => d.details?.kind === "write_diff")?.details;
  const whatIfDet = piResult.toolDetails.find((d) => d.details?.kind === "what_if_proposal")?.details;
  const distillDet = piResult.toolDetails.find((d) => d.details?.kind === "principle_draft")?.details;

  const traceSummary = writeDet
    ? tf("agent.traceWrite", { id: `#${writeDet.nodeId}` })
    : tf("agent.traceSummary", {
        n: recallDet?.recalledCount ?? wb.SNAP?.scene.nodes.length ?? 0,
        p: recallDet?.principlesRecalled ?? 1,
      });

  let card: AgentResultCard | undefined;
  if (writeDet) {
    const newNode = findSnapNode(writeDet.nodeId);
    card = {
      kind: "write",
      tone: "gold",
      title: `${t("agent.cardWritten")} ${fileBaseName(writeDet.filePath)}`,
      meta: newNode ? `L${newNode.line_number}` : `#${writeDet.nodeId}`,
      mutationId: writeDet.mutationId,
      code: writeDet.diffCode,
    };
  } else if (whatIfDet) {
    const slug = `what-if/${whatIfDet.branchSlug}`;
    card = {
      kind: "branch",
      tone: "indigo",
      title: t("agent.cardBranch"),
      meta: slug,
      code: `- [note] #wi-hyp (${slug}) ${whatIfDet.whatIfHypothesis}\n  <- causes: ${whatIfDet.pivotNodeId}\n- [decision] #wi-dec (${slug}) ${whatIfDet.whatIfDecision}`,
      branch: {
        slug,
        pivot: whatIfDet.pivotNodeId,
        hypothesis: whatIfDet.whatIfHypothesis,
        decision: whatIfDet.whatIfDecision,
      },
    };
  } else if (distillDet) {
    const candidates = getPrincipleCandidates();
    const sources = (distillDet.sourceNodes as string[]).map((s) => (s.startsWith("#") ? s : `#${s}`));
    card = {
      kind: "principle_draft",
      tone: "emerald",
      title: t("agent.cardDraft"),
      draft: {
        title: distillDet.principleTitle,
        content: distillDet.principleContent,
        sources,
        candidates,
      },
    };
  }

  return {
    role: "agent",
    thinkingText: piResult.thinkingText,
    providerUsed: piResult.providerUsed,
    modelUsed: piResult.modelUsed,
    trace: traces,
    traceSummary,
    traceMs: Math.max(1, piResult.totalDurationMs),
    htmlBody: piResult.assistantMarkdown,
    card,
    followUps,
  };
}

export async function runAgentQuickSkill(skillId: string) {
  if (!wb.SNAP) return;
  syncAgentProjectScope();
  if (wb.agentSubView !== "chat") setAgentSubView("chat");

  if (skillId === "extract_source") {
    const sourceFile =
      wb.SNAP.vault_files.find((f) => f.rel_path === wb.SNAP?.active_file_path && f.kind === "source") ??
      wb.SNAP.vault_files.find((f) => f.kind === "source");
    const targetCase =
      wb.SNAP.vault_files.find((f) => f.rel_path === wb.SNAP?.active_file_path && f.kind === "case") ??
      wb.SNAP.vault_files.find((f) => f.kind === "case");
    if (!sourceFile) {
      pushAgentMessage({
        role: "agent",
        htmlBody:
          wb.currentLang === "zh"
            ? `<p>当前项目尚无来源随写文档（<code>sources/*.md</code>）。可先点击左侧 <b>+ 随写</b> 创建自由随写。</p>`
            : `<p>No source manuscript found in <code>sources/*.md</code> yet.</p>`,
      });
      return;
    }
    const snap = await callIpc("extract_from_source_to_case", {
      source_path: sourceFile.rel_path,
      case_id: targetCase?.id ?? "w-supply-crisis",
    });
    const latestMut = snap.overview.recent_mutations[0];
    const nodeMatch = latestMut?.summary.match(/#([a-z0-9_-]+)/i);
    const extractedId = nodeMatch ? nodeMatch[1] : "n-src";
    pushAgentMessage({
      role: "agent",
      htmlBody:
        wb.currentLang === "zh"
          ? `<p>已从来源随写 <code>${escapeHtml(sourceFile.rel_path)}</code> 提炼结构化节点 <code>#${escapeHtml(extractedId)}</code> 并写入文档 <code>cases/${escapeHtml(targetCase?.id ?? "w-supply-crisis")}.md</code>，自动挂载 <code>@source</code> 溯源引用。</p>`
          : `<p>Distilled node <code>#${escapeHtml(extractedId)}</code> from <code>${escapeHtml(sourceFile.rel_path)}</code> into <code>cases/${escapeHtml(targetCase?.id ?? "w-supply-crisis")}.md</code> with <code>@source</code> provenance.</p>`,
      card: {
        kind: "write",
        tone: "indigo",
        title: `${t("agent.cardWritten")} cases/${targetCase?.id ?? "w-supply-crisis"}.md`,
        meta: `#${extractedId}`,
        mutationId: latestMut?.mutation_id,
        code: `+ - [note] #${extractedId} ...\n+   - @source: ${sourceFile.rel_path} "${sourceFile.title}"`,
      },
      followUps: [
        {
          kind: "focus_node",
          label: wb.currentLang === "zh" ? `在画布定位 #${extractedId}` : `Locate #${extractedId}`,
          value: extractedId,
          accent: "indigo",
        },
        {
          kind: "open_doc",
          label: wb.currentLang === "zh" ? "查看原随写" : "Open source note",
          value: sourceFile.rel_path,
        },
      ],
    });
    return;
  }

  const mainNodes = wb.SNAP.scene.nodes.filter((n) => n.branch_id === "main");
  const falsifiedNodes = mainNodes.filter((n) => n.status === "falsified");
  const staleNodes = mainNodes.filter((n) => n.status === "stale");
  const zh = wb.currentLang === "zh";

  const skillPromptMap: Record<string, string> = {
    audit_project: "/总结",
    inspect_stale: "/诊断",
    trace_entities: "/实体",
    propose_what_if: "/推演",
    distill_principle: "/沉淀",
  };
  const prompt = skillPromptMap[skillId] ?? `/${skillId}`;
  const piResult = await piAgentRuntime.runPrompt(prompt, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });

  const followUps: AgentActionChip[] = [];
  if (skillId === "audit_project") {
    if (staleNodes.length > 0) {
      followUps.push({
        kind: "run_skill",
        label: zh ? "诊断待复核原因" : "Diagnose stale nodes",
        value: "inspect_stale",
        accent: "gold",
      });
    }
    followUps.push({
      kind: "run_skill",
      label: zh ? "推演 What-If" : "Simulate What-If",
      value: "propose_what_if",
    });
    if (falsifiedNodes.length > 0) {
      followUps.push({
        kind: "run_skill",
        label: zh ? "沉淀原则" : "Distill principle",
        value: "distill_principle",
        accent: "emerald",
      });
    }
  } else if (skillId === "inspect_stale") {
    if (falsifiedNodes[0]?.event_time) {
      followUps.push({
        kind: "scrub_time",
        label: zh ? `回溯到证伪前 ${falsifiedNodes[0].event_time}` : `Rewind to ${falsifiedNodes[0].event_time}`,
        value: falsifiedNodes[0].event_time,
        accent: "indigo",
      });
    }
    followUps.push({
      kind: "run_skill",
      label: zh ? "推演 What-If" : "Simulate What-If",
      value: "propose_what_if",
    });
    followUps.push({
      kind: "run_skill",
      label: zh ? "沉淀原则" : "Distill principle",
      value: "distill_principle",
      accent: "emerald",
    });
  } else if (skillId === "trace_entities") {
    for (const ent of wb.SNAP.entity_names.slice(0, 3)) {
      followUps.push({
        kind: "highlight_entity",
        label: zh ? `追踪 @${ent}` : `Trace @${ent}`,
        value: ent,
        accent: "indigo",
      });
    }
  }

  pushAgentMessage(buildAgentMessageFromPiResult(piResult, followUps));
}

async function answerAgentQuestion(question: string) {
  if (!wb.SNAP) return;
  const lower = question.toLowerCase();

  if (/stale|待复核|证伪|falsif|污染|为什么.*(失效|复核)/.test(lower)) {
    await runAgentQuickSkill("inspect_stale");
    return;
  }
  if (/what-if|what if|平行|如果|假设|反事实|分叉/.test(lower)) {
    await runAgentQuickSkill("propose_what_if");
    return;
  }
  if (/原则|沉淀|教训|principle|lesson/.test(lower)) {
    await runAgentQuickSkill("distill_principle");
    return;
  }
  if (/提炼|来源|随写|extract|source/.test(lower)) {
    await runAgentQuickSkill("extract_source");
    return;
  }
  if (/实体|entity|人物|轨迹|角色/.test(lower)) {
    await runAgentQuickSkill("trace_entities");
    return;
  }
  if (/总结|概览|主线|summar|overview/.test(lower)) {
    await runAgentQuickSkill("audit_project");
    return;
  }

  const zh = wb.currentLang === "zh";
  const piResult = await piAgentRuntime.runPrompt(question, {
    lang: wb.currentLang,
    intentOverride: "ask",
  });

  pushAgentMessage(
    buildAgentMessageFromPiResult(piResult, [
      {
        kind: "exec_weave",
        label: zh ? `织入 ${fileBaseName(wb.SNAP.active_file_path)}` : `Weave into ${fileBaseName(wb.SNAP.active_file_path)}`,
        value: question,
        accent: "gold",
      },
      {
        kind: "save_to_source",
        label: t("agent.saveToSource"),
        value: question,
        accent: "indigo",
      },
      { kind: "run_skill", label: zh ? "诊断待复核" : "Diagnose stale", value: "inspect_stale" },
    ]),
  );
}

async function executeWhatIfBranch(msg: AgentChatMessage) {
  const b = msg.card?.branch;
  if (!b || !msg.card) return;
  const cleanSlug = b.slug.replace(/^what-if\//i, "");
  const branchId = `what-if/${cleanSlug}`;
  ensureCanvasStageForAgentAction();
  wb.showAllWhatIfBranches = false;
  setSaveStatus(t("top.syncing"), "syncing");
  await callIpc("create_what_if_branch", {
    branch_slug: cleanSlug,
    pivot_node_id: b.pivot,
    title: cleanSlug,
    hypothesis: b.hypothesis,
    decision_content: b.decision,
  });
  setSaveStatus(t("top.synced"), "synced");
  const branchSelect = document.getElementById("branch-select") as HTMLSelectElement | null;
  if (branchSelect) branchSelect.value = branchId;
  if (wb.SNAP) {
    piAgentRuntime.syncSessionBranch(wb.SNAP.active_project_id, branchId);
  }
  setActiveBottomDockTab("what-if");
  applyBottomDockOpenState("click_inside");
  renderWhatIfBottomDock(true);
  focusWhatIfScenarioOnCanvas({
    kind: "branch",
    branchId,
    pivotNodeId: b.pivot,
  });
  msg.card.done = true;
  msg.card.meta = `${branchId} · ${t("agent.created")}`;
  bumpAgentFeed();
  renderAgentChatFeed(true);
  showToast(branchId, "WHAT-IF");
}

async function executeDistillPrincipleWrite(title: string, content: string, linkedNodes: string[]) {
  if (!content.trim()) return;
  setSaveStatus(t("top.syncing"), "syncing");
  const snap = await callIpc("distill_principle", {
    title: title.trim(),
    content: content.trim(),
    linked_nodes: linkedNodes,
  });
  setSaveStatus(t("top.synced"), "synced");

  const latestMut = snap.overview.recent_mutations[0];
  const prinMatch = latestMut?.summary.match(/#(prin-\d+)/);
  const newPrinId = prinMatch ? `#${prinMatch[1]}` : "#prin-new";
  wb.lastKnownMutationId = latestMut?.mutation_id ?? wb.lastKnownMutationId;

  pushAgentMessage({
    role: "agent",
    htmlBody:
      wb.currentLang === "zh"
        ? `<p>原则已写入 <code>principles/core-principles.md</code>，新节点 <code>${escapeHtml(newPrinId)}</code>。</p>`
        : `<p>Saved to <code>principles/core-principles.md</code> as <code>${escapeHtml(newPrinId)}</code>.</p>`,
    card: {
      kind: "principle_written",
      tone: "emerald",
      title: `${t("agent.cardWritten")} core-principles.md`,
      meta: newPrinId,
      mutationId: latestMut?.mutation_id,
      code: `+ - [principle] ${newPrinId} 【${title.trim()}】${content.trim()}\n${linkedNodes.map((n) => `+   -> links: ${n}`).join("\n")}`,
    },
  });
  showToast(`${newPrinId} → principles/core-principles.md`, "PRINCIPLE");
}

async function executeSemanticWeaveToMarkdown(rawText: string) {
  if (!rawText.trim() || !wb.SNAP) return;
  const piResult = await piAgentRuntime.runPrompt(rawText.trim(), {
    lang: wb.currentLang,
    intentOverride: "weave",
  });
  const writeDet = piResult.toolDetails.find((d) => d.details?.kind === "write_diff")?.details;
  const newNodeId = writeDet?.nodeId ?? "d-new";
  const filePath = writeDet?.filePath ?? wb.SNAP.active_file_path;

  pushAgentMessage(
    buildAgentMessageFromPiResult(piResult, [
      {
        kind: "focus_node",
        label: wb.currentLang === "zh" ? `在画布定位 #${newNodeId}` : `Locate #${newNodeId}`,
        value: newNodeId,
        accent: "gold",
      },
      {
        kind: "open_doc",
        label: wb.currentLang === "zh" ? "查看文档" : "Open doc",
        value: filePath,
      },
    ]),
  );
  showToast(`#${newNodeId} → ${fileBaseName(filePath)}`, "WEAVE");
}

// ── Activity (External MCP Writes) — never interrupts the chat ──

function renderAgentActivity(force = false) {
  const listEl = document.getElementById("agent-activity-list");
  const followBtn = document.getElementById("agent-activity-follow-btn");
  if (followBtn) {
    followBtn.classList.toggle("active", wb.autoFollowExternalAgent);
    const label = followBtn.querySelector("span");
    if (label) label.textContent = t(wb.autoFollowExternalAgent ? "agent.followOn" : "agent.followOff");
  }
  if (!listEl || !wb.SNAP) return;
  const muts = wb.SNAP.overview.recent_mutations ?? [];
  const sig = `${wb.currentLang}|${muts.map((m) => m.mutation_id).join(",")}`;
  if (!force && sig === wb.agentActivitySignature) return;
  wb.agentActivitySignature = sig;

  if (muts.length === 0) {
    listEl.innerHTML = `<li class="ap-activity-empty">${escapeHtml(t("agent.activityEmpty"))}</li>`;
    return;
  }
  listEl.innerHTML = muts
    .slice(0, 12)
    .map((m) => {
      const isExt = m.source_channel.startsWith("mcp:");
      const nodeMatch = m.summary.match(/#([a-z0-9-]+)/i);
      const focusNode = nodeMatch ? nodeMatch[1] : "";
      const source = isExt ? m.source_channel.replace(/^mcp:/, "") : t("agent.sourceLocal");
      return `<li class="ap-activity-item ${isExt ? "is-external" : ""}">
        <div class="ap-activity-top">
          <span class="ap-activity-source">${isExt ? Icons.plug : Icons.edit}<span>${escapeHtml(source)}</span></span>
          <span class="ap-activity-file">${escapeHtml(fileBaseName(m.file_path))}</span>
          <span class="ap-activity-time">${escapeHtml(m.created_at.slice(11, 19) || "LIVE")}</span>
        </div>
        <div class="ap-activity-summary">${escapeHtml(m.summary)}</div>
        <div class="ap-activity-actions">
          ${focusNode ? `<button type="button" class="ap-mini-btn" data-act-focus="${escapeHtml(focusNode)}">${Icons.target}<span>${escapeHtml(t("agent.activityFocus"))}</span></button>` : ""}
          <button type="button" class="ap-mini-btn" data-act-discuss="${escapeHtml(m.mutation_id)}">${Icons.chat}<span>${escapeHtml(t("agent.activityDiscuss"))}</span></button>
          <button type="button" class="ap-mini-btn" data-act-undo="${escapeHtml(m.mutation_id)}">${Icons.undo}<span>${escapeHtml(t("agent.undo"))}</span></button>
        </div>
      </li>`;
    })
    .join("");
}

async function onAgentActivityClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement;
  if (target.closest("#agent-activity-follow-btn")) {
    wb.autoFollowExternalAgent = !wb.autoFollowExternalAgent;
    syncFollowSettingSelect();
    renderAgentActivity(true);
    return;
  }
  const focusBtn = target.closest<HTMLElement>("[data-act-focus]");
  if (focusBtn) {
    focusNodeFromAgent(focusBtn.dataset.actFocus ?? "");
    return;
  }
  const discussBtn = target.closest<HTMLElement>("[data-act-discuss]");
  if (discussBtn && wb.SNAP) {
    const m = wb.SNAP.overview.recent_mutations.find((x) => x.mutation_id === discussBtn.dataset.actDiscuss);
    if (!m) return;
    setAgentSubView("chat");
    const nodeMatch = m.summary.match(/#([a-z0-9-]+)/i);
    if (nodeMatch) {
      wb.agentPinnedContext.push({
        key: `node:${nodeMatch[1]}`,
        kind: "node",
        value: nodeMatch[1],
        label: `#${nodeMatch[1]}`,
        removable: true,
        pinned: true,
      });
      renderAgentContextBar(true);
    }
    await submitAgentPrompt(
      wb.currentLang === "zh" ? `解释这次写入的影响：${m.summary}` : `Explain the impact of this write: ${m.summary}`,
      "ask",
    );
    return;
  }
  const undoBtn = target.closest<HTMLElement>("[data-act-undo]");
  if (undoBtn) {
    await callIpc("undo_last_mutation", { mutation_id: undoBtn.dataset.actUndo });
    showToast(t("agent.undone"), "UNDO");
  }
}

function syncFollowSettingSelect() {
  const sel = document.getElementById("settings-follow-select") as HTMLSelectElement | null;
  if (sel) sel.value = wb.autoFollowExternalAgent ? "on" : "off";
}

function detectExternalAgentMutationAndFollow() {
  if (!wb.SNAP) return;
  const latest = wb.SNAP.overview.recent_mutations?.[0];
  if (!latest) return;
  if (wb.lastKnownMutationId === null) {
    wb.lastKnownMutationId = latest.mutation_id;
    return;
  }
  if (latest.mutation_id === wb.lastKnownMutationId) return;
  wb.lastKnownMutationId = latest.mutation_id;

  if (!latest.source_channel.startsWith("mcp:")) return;
  if (!(isAgentPanelVisible() && wb.agentSubView === "activity")) {
    wb.agentUnreadActivity++;
    syncAgentUnreadBadge();
  }
  showToast(latest.summary, latest.source_channel.replace(/^mcp:/, "").toUpperCase());
  if (wb.autoFollowExternalAgent) {
    wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.9);
    const branchMatch = latest.summary.match(/(what-if\/[a-z0-9\u4e00-\u9fa5_-]+)/i);
    const nodeMatch = latest.summary.match(/#([a-z0-9_-]+)/i);
    if (
      branchMatch &&
      (wb.SNAP?.active_branch_id === branchMatch[1] || wb.showAllWhatIfBranches)
    ) {
      focusWhatIfScenarioOnCanvas({
        kind: "branch",
        branchId: branchMatch[1],
        pivotNodeId: nodeMatch ? nodeMatch[1] : undefined,
      });
    } else if (nodeMatch) {
      wb.focusedNodeId = nodeMatch[1];
      centerCameraOnNode(nodeMatch[1]);
    } else if (latest.case_id) {
      centerCameraOnTerritory(latest.case_id);
    }
  }
}

export async function triggerSimulatedExternalAgent(simKind: string) {
  setSaveStatus(t("top.syncing"), "syncing");
  const map: Record<string, { agent_name: string; action_kind: string }> = {
    claude_code: { agent_name: "claude-code", action_kind: "upsert" },
    cursor: { agent_name: "cursor", action_kind: "invalidate" },
    codex: { agent_name: "codex-cli", action_kind: "what_if" },
  };
  const payload = map[simKind] ?? map.claude_code;
  await callIpc("simulate_external_agent_trigger", payload);
  setSaveStatus(t("top.synced"), "synced");
}

function renderAgentPanel() {
  renderAgentContextBar();
  renderAgentChatFeed();
  renderAgentActivity();
  renderAgentIntentHint();
  syncAgentUnreadBadge();
}
let lastSyncedProjectIdForByok = "";
let lastByokFormSignature = "";

function normalizePiProvider(raw: string | undefined): PiProviderKind {
  if (raw === "anthropic") return "anthropic";
  if (raw === "openai") return "openai";
  return "openai-compatible";
}

function syncProviderPresetCardsHighlight(prov: PiProviderKind) {
  document
    .querySelectorAll<HTMLElement>("#byok-provider-preset-cards [data-provider-preset]")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.providerPreset === prov);
    });
}

function setActiveSettingsTab(tab: SettingsModalTabId) {
  wb.activeSettingsTab = tab;
  closeActiveCustomSelect();
  const modal = document.getElementById("ks-settings-modal");
  modal?.setAttribute("data-active-settings-tab", tab);
  document.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.settingsTab === tab);
  });
  document.querySelectorAll<HTMLElement>(".ks-settings-pane[data-settings-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.settingsPane !== tab;
  });
  if (tab === "plugins") {
    renderSettingsPluginsManager();
  }
}

export function renderSettingsPluginsManager() {
  if (!wb.pluginHost) return;
  const listEl = document.getElementById("plugins-installed-list") || document.getElementById("settings-plugins-list");
  if (!listEl) return;
  const plugins = wb.pluginHost.getInstalledPlugins();
  const zh = wb.currentLang === "zh";

  listEl.innerHTML = plugins
    .map((record) => {
      const def = record.definition.manifest;
      const isEnabled = record.enabled;
      const isBuiltin = record.trustTier === "builtin";
      const name = resolveLocalizedText(def.name, wb.currentLang === "en" ? "en" : "zh");
      const desc = resolveLocalizedText(def.description, wb.currentLang === "en" ? "en" : "zh");

      const typeBadge = isBuiltin
        ? `<span class="ks-plugin-tier-badge plugin-type-badge builtin">${zh ? "内置核心" : "BUILTIN"}</span>`
        : `<span class="ks-plugin-tier-badge plugin-type-badge official">${zh ? "官方扩展" : "OFFICIAL"}</span>`;

      const slots = (def.slots ?? [])
        .map((s) => `<span class="ks-plugin-slot-pill plugin-slot-pill">${escapeHtml(s)}</span>`)
        .join("");
      const depsHtml = (def.dependencies ?? [])
        .map(
          (depId) =>
            `<span class="ks-plugin-slot-pill plugin-dep-pill" data-plugin-dep="${escapeHtml(depId)}">${zh ? "依赖" : "dep"}: ${escapeHtml(depId)}</span>`,
        )
        .join("");
      const authorText = def.author ? ` · ${escapeHtml(def.author)}` : "";
      const verText = def.version ? `v${escapeHtml(def.version)}` : "";

      const toggleActionHtml = isBuiltin
        ? `<button type="button" class="ks-btn plugin-ctrl-btn active is-builtin-locked" disabled title="${zh ? "内置核心模块常驻启用" : "Built-in core module (always enabled)"}">
            ${zh ? "核心常驻" : "Core Locked"}
          </button>`
        : `<button type="button" class="ks-btn plugin-ctrl-btn ${isEnabled ? "active" : ""}" data-plugin-toggle="${escapeHtml(def.id)}" title="${isEnabled ? (zh ? "停用此插件" : "Disable plugin") : (zh ? "启用此插件" : "Enable plugin")}">
            ${isEnabled ? (zh ? "已启用" : "Enabled") : (zh ? "已停用" : "Disabled")}
          </button>`;

      const canRetry = record.state === "circuit-broken" || record.state === "error";
      const reloadBtnHtml = canRetry
        ? `<button type="button" class="ks-btn plugin-ctrl-btn" data-plugin-reload="${escapeHtml(def.id)}" title="${zh ? "重新激活插件" : "Retry activation"}">
            ${zh ? "重载恢复" : "Retry"}
          </button>`
        : "";

      const hasError = Boolean(record.error);
      const isStandby = isEnabled && !record.active && !hasError;
      const dotClass = hasError
        ? "error"
        : record.active
          ? "active"
          : isStandby
            ? "standby"
            : "disabled";
      const dotLevel = hasError
        ? "critical"
        : record.active
          ? "healthy"
          : isStandby
            ? "warning"
            : "";
      const errorBannerHtml = hasError
        ? `<div class="ks-plugin-card-error" data-plugin-error="${escapeHtml(def.id)}">${escapeHtml(record.error ?? "")}</div>`
        : isStandby
          ? `<div class="ks-plugin-card-standby" data-plugin-standby="${escapeHtml(def.id)}">${zh ? "已启用 · 等待依赖插件激活后自动挂载" : "Enabled · Activates once its dependencies are active"}</div>`
          : "";

      const settingsSchema = def.settingsSchema ?? [];
      const settingsHtml =
        record.active && settingsSchema.length > 0 && wb.pluginHost
          ? `<div class="ks-plugin-card-settings" data-plugin-settings-for="${escapeHtml(def.id)}">
              ${settingsSchema
                .map((field) => {
                  const fLabel = resolveLocalizedText(
                    field.label,
                    wb.currentLang === "en" ? "en" : "zh",
                  );
                  const curVal = wb.pluginHost!.getPluginSetting(def.id, field.key, field.default);
                  if (field.type === "boolean") {
                    const checked = Boolean(curVal);
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <input type="checkbox" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="boolean" ${checked ? "checked" : ""} />
                    </label>`;
                  }
                  if (field.type === "select" && field.options) {
                    const optsHtml = field.options
                      .map((o) => {
                        const oLabel = resolveLocalizedText(
                          o.label,
                          wb.currentLang === "en" ? "en" : "zh",
                        );
                        return `<option value="${escapeHtml(o.value)}" ${String(curVal) === o.value ? "selected" : ""}>${escapeHtml(oLabel)}</option>`;
                      })
                      .join("");
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <select class="ks-input" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="select">${optsHtml}</select>
                    </label>`;
                  }
                  if (field.type === "string") {
                    const ph = resolveLocalizedText(
                      field.placeholder,
                      wb.currentLang === "en" ? "en" : "zh",
                    );
                    return `<label class="ks-plugin-setting-item">
                      <span>${escapeHtml(fLabel)}</span>
                      <input type="text" class="ks-input" style="width:128px;padding:2px 6px;" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="string" value="${escapeHtml(String(curVal ?? field.default))}" ${ph ? `placeholder="${escapeHtml(ph)}"` : ""} />
                    </label>`;
                  }
                  return `<label class="ks-plugin-setting-item">
                    <span>${escapeHtml(fLabel)}</span>
                    <input type="number" class="ks-input" style="width:68px;padding:2px 6px;" data-plugin-setting-plugin="${escapeHtml(def.id)}" data-plugin-setting-key="${escapeHtml(field.key)}" data-plugin-setting-type="number" value="${escapeHtml(String(curVal ?? field.default))}" ${typeof field.min === "number" ? `min="${field.min}"` : ""} ${typeof field.max === "number" ? `max="${field.max}"` : ""} ${typeof field.step === "number" ? `step="${field.step}"` : ""} />
                  </label>`;
                })
                .join("")}
              <button type="button" class="ks-btn plugin-ctrl-btn" data-plugin-settings-reset="${escapeHtml(def.id)}" title="${zh ? "恢复此插件默认参数" : "Reset plugin settings to defaults"}">${zh ? "恢复默认" : "Reset"}</button>
            </div>`
          : "";

      return `<div class="ks-plugin-card plugin-item-card ${record.active ? "is-active" : "is-disabled"}" data-plugin-id="${escapeHtml(def.id)}" data-enabled="${isEnabled ? "true" : "false"}" data-active="${record.active ? "true" : "false"}" data-lifecycle-state="${escapeHtml(record.state ?? "")}">
        <div class="ks-plugin-card-head plugin-item-top">
          <div class="ks-plugin-card-title-row plugin-item-title-row">
            <span class="ks-plugin-status-dot plugin-status-dot ${dotClass}" data-slot="badge-dot" ${dotLevel ? `data-level="${dotLevel}"` : ""}></span>
            <span class="ks-plugin-card-name plugin-name">${escapeHtml(name)}</span>
            <span class="ks-plugin-card-id plugin-meta">${escapeHtml(verText)}${authorText}</span>
            ${typeBadge}
          </div>
          <div class="ks-plugin-card-actions plugin-item-actions">
            ${toggleActionHtml}
            ${reloadBtnHtml}
          </div>
        </div>
        <div class="ks-plugin-card-desc plugin-desc">${escapeHtml(desc)}</div>
        ${errorBannerHtml}
        ${settingsHtml}
        ${slots || depsHtml ? `<div class="ks-plugin-card-slots plugin-slots-row">${depsHtml}${slots}</div>` : ""}
      </div>`;
    })
    .join("");

  listEl.querySelectorAll<HTMLElement>("[data-plugin-toggle]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginToggle;
      if (!pid || !wb.pluginHost) return;
      const rec = wb.pluginHost.getPlugin(pid);
      if (!rec || rec.trustTier === "builtin") return;
      const targetEnabled = !rec.enabled;
      const ok = await wb.pluginHost.setPluginEnabled(pid, targetEnabled);
      renderSettingsPluginsManager();
      if (!ok) {
        const latestRec = wb.pluginHost.getPlugin(pid);
        showToast(
          latestRec?.error ||
            (zh ? `无法切换插件 ${pid} 状态` : `Could not toggle plugin ${pid}`),
          "ERROR",
        );
        return;
      }
      showToast(
        targetEnabled
          ? (zh ? `已启用插件 ${pid}` : `Plugin ${pid} enabled`)
          : (zh ? `已停用插件 ${pid}` : `Plugin ${pid} disabled`),
        "PLUGIN",
      );
    };
  });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-reload]").forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginReload;
      if (!pid || !wb.pluginHost) return;
      const ok = await wb.pluginHost.reloadPlugin(pid);
      renderSettingsPluginsManager();
      if (ok) {
        showToast(zh ? `插件已重新激活: ${pid}` : `Plugin reactivated: ${pid}`, "PLUGIN");
      } else {
        showToast(wb.pluginHost.getPlugin(pid)?.error || (zh ? `重新激活失败` : `Failed to reactivate plugin`), "ERROR");
      }
    };
  });

  listEl
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-plugin-setting-plugin]")
    .forEach((inp) => {
      inp.onchange = () => {
        const pid = inp.dataset.pluginSettingPlugin;
        const key = inp.dataset.pluginSettingKey;
        const typ = inp.dataset.pluginSettingType;
        if (!pid || !key || !wb.pluginHost) return;
        const rawVal =
          typ === "boolean"
            ? (inp as HTMLInputElement).checked
            : typ === "number"
              ? Number(inp.value)
              : inp.value;
        const saved = wb.pluginHost.setPluginSetting(pid, key, rawVal);
        if (typ === "number") {
          inp.value = String(saved);
        }
      };
    });

  listEl.querySelectorAll<HTMLElement>("[data-plugin-settings-reset]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pluginSettingsReset;
      if (!pid || !wb.pluginHost) return;
      wb.pluginHost.resetPluginSettings(pid);
      renderSettingsPluginsManager();
      showToast(
        zh ? `已恢复插件 ${pid} 默认设置` : `Reset ${pid} settings to defaults`,
        "PLUGIN",
      );
    };
  });
}

function syncPluginAgentToolsToPiRuntime() {
  if (!wb.pluginHost) return;
  const lang = wb.currentLang === "en" ? "en" : "zh";
  const specs = Array.from(wb.pluginHost.slots.map("agent.tool").values()).map(({ ext }) => ({
    name: ext.name,
    description: resolveLocalizedText(ext.description, lang),
    execute: async (params: Record<string, unknown>) => {
      const res = await wb.pluginHost!.executeAgentTool(ext.name, params);
      return formatPluginAgentMarkdownToHtml(res.output);
    },
  }));
  piAgentRuntime.setDynamicPluginTools(specs);
}

export function initKeystavePluginSystem(): KeystavePluginHost {
  if (wb.pluginHost) return wb.pluginHost;

  const env: PluginHostEnvironment = {
    getSnapshot: () => wb.SNAP ?? ({} as RuntimeSnapshot),
    getLiveActiveFileContent: () => {
      if (wb.editorView) {
        return reassembleMarkdownFrontmatterAndBody(
          wb.currentRawFrontmatterBlock,
          wb.editorView.state.doc.toString(),
        );
      }
      return wb.SNAP?.active_file_content ?? "";
    },
    getLang: () => (wb.currentLang === "en" ? "en" : "zh"),
    getSelectedNodeIds: () => Array.from(wb.selectedNodeIds),
    getHoveredNodeId: () => wb.hoveredNodeId,
    getViewportState: () => ({
      mode: wb.activeViewMode === "3d" ? "3d" : "2d",
      zoom: wb.zoom,
      panX: wb.panX,
      panY: wb.panY,
      layoutAlgo: wb.activeLayoutAlgo,
      themeId: wb.SNAP?.active_theme_id ?? "maquette",
    }),
    focusNode: (nodeId, options) => {
      const cleanId = cleanNodeIdOf(nodeId);
      if (wb.activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      }
      if (options?.select !== false) {
        wb.selectedNodeIds.clear();
        wb.selectedNodeIds.add(cleanId);
        if (options?.pinDetailCard) {
          wb.pinnedDetailNodeIds.clear();
          wb.pinnedDetailNodeIds.add(cleanId);
        }
        syncCanvasSelectionState({
          selectedNodeIds: Array.from(wb.selectedNodeIds),
          pinnedDetailNodeIds: Array.from(wb.pinnedDetailNodeIds),
          focusedNodeId: cleanId,
        });
      }
      if (options?.openDoc) {
        const node = wb.SNAP?.scene.nodes.find((n) => cleanNodeIdOf(n.node_id) === cleanId);
        if (node?.case_id) {
          void callIpc("open_markdown_file", { rel_path: `cases/${node.case_id}.md` });
          expandRightDrawer({ view: "doc" });
        }
      }
      centerCameraOnNode(cleanId);
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.85);
    },
    focusTerritory: (caseId) => {
      if (wb.activeStageMode === "preview") {
        expandRightDrawer({ exitPreviewToCanvas: true });
      }
      centerCameraOnTerritory(caseId);
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.85);
    },
    selectNodes: (nodeIds, options) => {
      wb.selectedNodeIds.clear();
      for (const nid of nodeIds) {
        wb.selectedNodeIds.add(cleanNodeIdOf(nid));
      }
      if (options?.pinDetailCard && nodeIds.length === 1) {
        wb.pinnedDetailNodeIds.clear();
        wb.pinnedDetailNodeIds.add(cleanNodeIdOf(nodeIds[0]));
      }
      syncCanvasSelectionState({
        selectedNodeIds: Array.from(wb.selectedNodeIds),
        pinnedDetailNodeIds: Array.from(wb.pinnedDetailNodeIds),
        focusedNodeId: nodeIds[0] ? cleanNodeIdOf(nodeIds[0]) : null,
      });
    },
    pulseNodes: (nodeIds, colorHex) => {
      const activeBranch = wb.SNAP?.active_branch_id || "main";
      for (const nid of nodeIds) {
        const clean = cleanNodeIdOf(nid);
        let matched = false;
        const prefix = `${clean}::`;
        for (const [k, cur] of wb.nodeTemporalStateMap.entries()) {
          if (k === clean || k.startsWith(prefix)) {
            cur.pulse = 1.0;
            if (colorHex) cur.accentHex = colorHex;
            matched = true;
          }
        }
        if (!matched) {
          const node = wb.SNAP?.scene?.nodes.find((n) => cleanNodeIdOf(n.node_id) === clean);
          const branchId = node?.branch_id || activeBranch;
          wb.nodeTemporalStateMap.set(`${clean}::${branchId}`, {
            presence: 1.0,
            pulse: 1.0,
            accentHex: colorHex ?? statusAccentColor(node?.status ?? "active", branchId),
          });
        }
      }
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.65);
    },
    setSpotlight: (nodeIds) => {
      wb.pluginSpotlightSet = nodeIds ? new Set(Array.from(nodeIds).map(cleanNodeIdOf)) : null;
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.5);
    },
    getSpotlight: () => wb.pluginSpotlightSet,
    setViewportDimension: (dim) => {
      if (dim === "2d") {
        applyViewPreset("2d_workflow", true);
      } else {
        applyViewPreset("3d_iso", true);
      }
    },
    setLayoutAlgorithm: (algoId) => {
      setSpatialLayoutAlgorithm(algoId as LayoutAlgorithmId, true);
    },
    openFile: async (relPath, options) => {
      await callIpc("open_markdown_file", { rel_path: relPath });
      if (options?.expandDrawer !== false) {
        setRightPanelView("doc");
        expandRightDrawer({ view: "doc" });
      }
      if (typeof options?.line === "number" && Number.isFinite(options.line)) {
        jumpToEditorLine(options.line, undefined, options?.expandDrawer !== false);
      }
    },
    scrollToNode: (nodeId) => {
      const cleanId = cleanNodeIdOf(nodeId);
      const node = wb.SNAP?.scene?.nodes.find((n) => cleanNodeIdOf(n.node_id) === cleanId);
      if (node) {
        expandRightDrawer({ view: "doc", exitPreviewToCanvas: wb.activeStageMode === "preview" });
        const targetFile = findVaultFileForCaseId(node.case_id);
        if (targetFile && targetFile.rel_path !== wb.SNAP?.active_file_path) {
          void callIpc("open_markdown_file", { rel_path: targetFile.rel_path }).then(() => {
            jumpToEditorLine(node.line_number, cleanId, true);
          });
        } else {
          jumpToEditorLine(node.line_number, cleanId, true);
        }
      }
      centerCameraOnNode(cleanId);
      wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.7);
    },
    replaceActiveFileBody: (newBodyOrFullMarkdown) => {
      if (!wb.SNAP || !wb.SNAP.active_file_path) return false;
      const parsedNew = splitMarkdownFrontmatterAndBody(newBodyOrFullMarkdown);
      let rawFm = wb.currentRawFrontmatterBlock;
      if (parsedNew.rawFrontmatterBlock) {
        rawFm = parsedNew.rawFrontmatterBlock;
        wb.currentRawFrontmatterBlock = rawFm;
      } else if (!rawFm && wb.SNAP.active_file_content) {
        rawFm = splitMarkdownFrontmatterAndBody(wb.SNAP.active_file_content).rawFrontmatterBlock;
        wb.currentRawFrontmatterBlock = rawFm;
      }
      const bodyToApply = parsedNew.rawFrontmatterBlock
        ? parsedNew.bodyMarkdown
        : newBodyOrFullMarkdown;
      const fullMd = reassembleMarkdownFrontmatterAndBody(rawFm, bodyToApply);
      wb.SNAP.active_file_content = fullMd;
      if (wb.editorView) {
        wb.editorView.dispatch({
          changes: { from: 0, to: wb.editorView.state.doc.length, insert: bodyToApply },
        });
      } else {
        void saveMarkdownNow(wb.SNAP.active_file_path, fullMd);
      }
      return true;
    },
    insertTextAtCursor: (text) => {
      if (!wb.SNAP || !wb.SNAP.active_file_path || !text) return false;
      if (wb.editorView) {
        const { from, to } = wb.editorView.state.selection.main;
        wb.editorView.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
        });
        wb.SNAP.active_file_content = reassembleMarkdownFrontmatterAndBody(
          wb.currentRawFrontmatterBlock,
          wb.editorView.state.doc.toString(),
        );
        return true;
      }
      const existing = wb.SNAP.active_file_content ?? "";
      const sep = existing && !existing.endsWith("\n") && !text.startsWith("\n") ? "\n" : "";
      const nextFull = `${existing}${sep}${text}`;
      wb.SNAP.active_file_content = nextFull;
      void saveMarkdownNow(wb.SNAP.active_file_path, nextFull);
      return true;
    },
    openCopilotWithPrompt: (prompt) => {
      setRightPanelView("agent");
      expandRightDrawer({ view: "agent" });
      const inp = getAgentComposerInput();
      if (inp) {
        inp.value = prompt;
        inp.focus();
        onAgentComposerInput();
      }
    },
    showToast: (message, badge) => {
      showToast(message, badge ?? "PLUGIN");
    },
    activateSidebarTab: (tabId) => {
      setActiveSidebarTab(tabId as SidebarTabId, true);
      setSidebarPinnedState(true);
    },
    activateBottomDockTab: (tabId, expandLayer2) => {
      setActiveBottomDockTab(tabId);
      if (expandLayer2) {
        const aeonDockEl = document.getElementById("aeon-scrubber-dock");
        wb.bottomDockOpenState = stepBottomDockOpenState(wb.bottomDockOpenState, "click_inside");
        if (aeonDockEl) {
          aeonDockEl.setAttribute(
            "data-dock-open",
            wb.bottomDockOpenState.isOpen ? "true" : "false",
          );
          aeonDockEl.setAttribute(
            "data-dock-pinned",
            wb.bottomDockOpenState.pinnedByClick ? "true" : "false",
          );
        }
      }
    },
    activateRightDrawerTab: (tabId, expandMode) => {
      setRightPanelView(tabId as RightPanelView);
      expandRightDrawer({ view: tabId as RightPanelView, mode: expandMode });
    },
    onSlotsChanged: () => {
      if (wb.pluginHost) {
        wb.canonicalSpatialLayoutCache.clear();
        if (
          wb.pendingPersistedPluginLayoutAlgo &&
          wb.pluginHost.slots.map("canvas.layout").has(wb.pendingPersistedPluginLayoutAlgo)
        ) {
          wb.activeLayoutAlgo = wb.pendingPersistedPluginLayoutAlgo;
          wb.pendingPersistedPluginLayoutAlgo = null;
        } else if (
          !isBuiltinLayoutAlgo(wb.activeLayoutAlgo) &&
          !wb.pluginHost.slots.map("canvas.layout").has(wb.activeLayoutAlgo)
        ) {
          setSpatialLayoutAlgorithm("dag_layered", false);
        }
        wb.pluginHost.syncDynamicDomSlots();
        syncSettingsSummaryPill();
        syncUnifiedToolbarDropdownUi();
        syncPluginAgentToolsToPiRuntime();
        setDynamicEditorTokenRules(wb.pluginHost.getDynamicEditorTokenRules());
        if (wb.editorView) {
          wb.editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
        }
        if (typeof document !== "undefined") {
          refreshAllCustomSelects();
          syncDrawerViewSegSlider(false);
          syncBottomDockTabSlider(false);
          syncStageToggleButtons();
          renderProjectOverviewDrawer(true);
          renderSettingsPluginsManager();
        }
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.5);
      }
    },
  };

  const host = new KeystavePluginHost(env);
  wb.pluginHost = host;

  // Bundled plugins activate synchronously so the first HUD render already sees their slots
  host.registerBuiltinPlugins([createRiskRadarExtensionPlugin()]);

  // Hook dynamic editor tokens and Pi Agent tools
  syncPluginAgentToolsToPiRuntime();
  setDynamicEditorTokenRules(host.getDynamicEditorTokenRules());
  if (wb.editorView) {
    wb.editorView.dispatch({ effects: refreshDynamicTokensEffect.of(Date.now()) });
  }

  return host;
}

function syncByokEnableToggleUi() {
  const toggleBtn = document.getElementById("byok-enabled-toggle-btn");
  const toggleLabel = document.getElementById("byok-enabled-toggle-label");
  const enabledCheckbox = document.getElementById(
    "settings-byok-enabled-checkbox",
  ) as HTMLInputElement | null;
  if (toggleBtn) {
    toggleBtn.classList.toggle("active", wb.editingByokEnabled);
    toggleBtn.classList.toggle("is-enabled", wb.editingByokEnabled);
  }
  if (toggleLabel) {
    toggleLabel.setAttribute(
      "data-i18n",
      wb.editingByokEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff",
    );
    toggleLabel.textContent = t(
      wb.editingByokEnabled ? "settings.byokEnabledOn" : "settings.byokEnabledOff",
    );
  }
  if (enabledCheckbox) {
    enabledCheckbox.checked = wb.editingByokEnabled;
  }
}

function renderByokModelsChips() {
  const listEl = document.getElementById("byok-models-chip-list");
  if (!listEl) return;
  if (wb.editingByokModels.length === 0) {
    wb.editingByokModels = [wb.editingActiveModel || "qwen2.5:14b"];
  }
  if (!wb.editingByokModels.includes(wb.editingActiveModel)) {
    wb.editingActiveModel = wb.editingByokModels[0];
  }
  listEl.innerHTML = wb.editingByokModels
    .map((m) => {
      const isPrimary = m === wb.editingActiveModel;
      const innerHtml = [
        `<span>${escapeHtml(m)}</span>`,
        isPrimary
          ? `<span class="ks-chip-primary-tag">${wb.currentLang === "zh" ? "当前" : "ACTIVE"}</span>`
          : "",
        wb.editingByokModels.length > 1
          ? `<button type="button" class="ks-model-chip-remove ks-chip-remove" data-byok-model-remove="${escapeHtml(m)}" aria-label="remove">×</button>`
          : "",
      ].join("");
      return renderShadcnBadgeHtml({
        labelHtml: innerHtml,
        variant: isPrimary ? "active" : "outline",
        tone: isPrimary ? "emerald" : "neutral",
        active: isPrimary,
        dot: true,
        className: "ks-model-chip",
        attrs: `data-byok-model-chip="${escapeHtml(m)}" title="${escapeHtml(m)}"`,
      });
    })
    .join("");
}

function formatFriendlyProviderName(provRaw: string | undefined): string {
  const prov = normalizePiProvider(provRaw);
  if (prov === "openai") return "OpenAI";
  if (prov === "anthropic") return "Anthropic";
  return wb.currentLang === "zh" ? "OpenAI 兼容服务" : "OpenAI-Compatible";
}

function populateCatalogModelSelect(prov: PiProviderKind) {
  const catalogSelect = document.getElementById(
    "byok-catalog-model-select",
  ) as HTMLSelectElement | null;
  if (!catalogSelect) return;
  const entries = getCatalogModelsForProvider(prov);
  const placeholder =
    wb.currentLang === "zh"
      ? "从常用模型快速添加…"
      : "Quick-add a popular model…";
  const reasoningTag = wb.currentLang === "zh" ? " · 深度推理" : " · Reasoning";
  catalogSelect.innerHTML = [
    `<option value="">${escapeHtml(placeholder)}</option>`,
    ...entries.map(
      (entry) =>
        `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.id)}${entry.reasoning ? reasoningTag : ""}</option>`,
    ),
  ].join("");
  catalogSelect.value = "";
}

function populateByokEditorFieldsFromConfig(cfg: RouterSectionSnapshot) {
  const prov = normalizePiProvider(cfg.provider);
  const providerSelect = document.getElementById(
    "settings-byok-provider-select",
  ) as HTMLSelectElement | null;
  const modelInput = document.getElementById("settings-byok-model-input") as HTMLInputElement | null;
  const baseUrlInput = document.getElementById(
    "settings-byok-baseurl-input",
  ) as HTMLInputElement | null;
  const apiKeyInput = document.getElementById(
    "settings-byok-apikey-input",
  ) as HTMLInputElement | null;

  wb.editingByokEnabled = Boolean(cfg.enabled);
  const rawModels = Array.isArray(cfg.models) && cfg.models.length > 0 ? [...cfg.models] : [];
  const primaryModel = (cfg.model || rawModels[0] || "qwen2.5:14b").trim();
  if (!rawModels.includes(primaryModel)) {
    rawModels.unshift(primaryModel);
  }
  wb.editingByokModels = rawModels;
  wb.editingActiveModel = primaryModel;

  if (providerSelect) providerSelect.value = prov;
  if (modelInput) modelInput.value = wb.editingActiveModel;
  if (baseUrlInput) baseUrlInput.value = cfg.base_url || "http://127.0.0.1:11434/v1";
  if (apiKeyInput) {
    apiKeyInput.value = "";
    apiKeyInput.dataset.defaultPlaceholder ??= apiKeyInput.placeholder;
    apiKeyInput.placeholder = cfg.api_key_set
      ? wb.currentLang === "zh"
        ? `已保存 ${cfg.api_key_hint ?? ""}（留空保持不变）`
        : `Saved ${cfg.api_key_hint ?? ""} (leave empty to keep)`
      : apiKeyInput.dataset.defaultPlaceholder;
  }

  syncByokEnableToggleUi();
  renderByokModelsChips();
  populateCatalogModelSelect(prov);
  syncProviderPresetCardsHighlight(prov);
  refreshAllCustomSelects();
}

function syncByokScopeViewChrome() {
  if (!wb.SNAP?.byok) return;
  const byok = wb.SNAP.byok;
  const isProjActiveInBackend = byok.project_override_enabled;
  const isGlobalTab = wb.activeByokScopeTab === "global";
  const showInheritCard = !isGlobalTab && wb.activeProjectByokPolicy === "inherit";
  const showEditorCard = isGlobalTab || wb.activeProjectByokPolicy === "custom";

  const modal = document.getElementById("ks-settings-modal");
  modal?.setAttribute("data-byok-scope-view", wb.activeByokScopeTab);

  document.querySelectorAll<HTMLElement>("[data-byok-scope-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.byokScopeTab === wb.activeByokScopeTab);
  });

  document.querySelectorAll<HTMLElement>("[data-byok-proj-policy]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.byokProjPolicy === wb.activeProjectByokPolicy);
  });

  const overrideCheckbox = document.getElementById(
    "settings-byok-override-checkbox",
  ) as HTMLInputElement | null;
  if (overrideCheckbox) {
    overrideCheckbox.checked = !isGlobalTab && wb.activeProjectByokPolicy === "custom";
  }

  const policyBar = document.getElementById("byok-project-policy-bar");
  const inheritedCard = document.getElementById("byok-project-inherited-card");
  const editorCard = document.getElementById("byok-endpoint-editor-card");
  const copyFromGlobalBtn = document.getElementById("byok-copy-from-global-btn");
  const editorScopeTitle = document.getElementById("byok-editor-scope-title");
  const targetFileCode = document.getElementById("byok-target-file-code");
  const saveLabel = document.getElementById("settings-byok-save-label");
  const inheritNote = document.getElementById("byok-inherited-status-note");

  if (policyBar) policyBar.style.display = isGlobalTab ? "none" : "flex";
  if (inheritedCard) inheritedCard.style.display = showInheritCard ? "flex" : "none";
  if (editorCard) editorCard.style.display = showEditorCard ? "flex" : "none";
  if (copyFromGlobalBtn) {
    copyFromGlobalBtn.style.display =
      !isGlobalTab && wb.activeProjectByokPolicy === "custom" ? "inline-flex" : "none";
  }

  if (editorScopeTitle) {
    editorScopeTitle.textContent = isGlobalTab
      ? wb.currentLang === "zh"
        ? "服务商与模型参数（对所有项目默认生效）"
        : "Provider & Model Settings (Default for all projects)"
      : wb.currentLang === "zh"
        ? `当前项目专属设置（仅对 ${wb.SNAP.active_project_id} 生效）`
        : `Custom Settings for Project (${wb.SNAP.active_project_id})`;
  }

  if (targetFileCode) {
    targetFileCode.textContent = isGlobalTab
      ? ".keystave/config.toml"
      : `${wb.SNAP.active_project_id}/.keystave/config.toml`;
  }

  if (saveLabel) {
    if (isGlobalTab) {
      saveLabel.textContent = t("settings.byokSaveBtn");
    } else if (wb.activeProjectByokPolicy === "custom") {
      saveLabel.textContent = t("settings.byokSaveProjectBtn");
    } else {
      saveLabel.textContent = t("settings.byokApplyInheritBtn");
    }
  }

  if (inheritNote) {
    const pendingRevert = isProjActiveInBackend && wb.activeProjectByokPolicy === "inherit";
    inheritNote.classList.toggle("is-pending-revert", pendingRevert);
    if (pendingRevert) {
      inheritNote.textContent =
        wb.currentLang === "zh"
          ? `当前项目原本使用了独立设置。点击下方「恢复使用全局默认」即可立即恢复为全局默认模型。`
          : `This project currently uses custom settings. Click "${t("settings.byokApplyInheritBtn")}" below to switch back to the global default.`;
    } else {
      inheritNote.textContent =
        wb.currentLang === "zh"
          ? "当前项目直接沿用全局默认设置。如需为这个项目单独指定其他服务商或模型，请点击上方「为此项目单独设置」。"
          : "This project uses your Global Default model settings. To set a different model just for this project, select 'Custom for This Project' above.";
    }
  }
}

function renderComposerModelSwitcherPopover() {
  const popEl = document.getElementById("agent-model-switcher-popover");
  if (!popEl || !wb.SNAP?.byok) return;
  const eff = wb.SNAP.byok.effective_config;
  const models =
    Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : [eff.model || "qwen2.5:14b"];
  const headerText =
    wb.currentLang === "zh"
      ? "切换当前对话模型"
      : "SWITCH ACTIVE MODEL";
  const settingsBtnText =
    wb.currentLang === "zh"
      ? "管理模型与连接设置…"
      : "Manage Models & Connections…";

  popEl.innerHTML = `
    <div class="ap-model-switcher-head">${escapeHtml(headerText)}</div>
    ${models
      .map(
        (m) => `<button type="button" class="ap-model-switcher-item ${m === eff.model ? "active" : ""}" data-switch-model="${escapeHtml(m)}">
          <span>${escapeHtml(m)}</span>
          <span class="ap-ms-provider">${escapeHtml(formatFriendlyProviderName(eff.provider))}</span>
        </button>`,
      )
      .join("")}
    <button type="button" class="ap-model-switcher-footer-btn" data-open-byok-settings="true">
      ${Icons.sliders}<span>${escapeHtml(settingsBtnText)}</span>
    </button>
  `;
}

function closeComposerModelSwitcherPopover() {
  document.getElementById("agent-model-switcher-popover")?.classList.remove("open");
}

function syncByokSettingsAndRuntimeUi(forceForm = false) {
  if (!wb.SNAP?.byok) return;
  const byok = wb.SNAP.byok;
  const eff = byok.effective_config;
  const globalCfg = byok.global_config;
  const projCfg = byok.project_config;
  const isProj = byok.project_override_enabled;
  const isByokConfigured = Boolean(byok.byok_configured ?? eff.enabled);
  const providerKind = normalizePiProvider(eff.provider);

  if (lastSyncedProjectIdForByok !== wb.SNAP.active_project_id) {
    lastSyncedProjectIdForByok = wb.SNAP.active_project_id;
    wb.activeProjectByokPolicy = isProj ? "custom" : "inherit";
  }

  const hasStoredApiKey = Boolean(eff.api_key_set);

  piAgentRuntime.setEndpointConfig({
    enabled: isByokConfigured,
    provider: providerKind,
    modelId: eff.model || "qwen2.5:14b",
    models: Array.isArray(eff.models) && eff.models.length > 0 ? eff.models : [eff.model || "qwen2.5:14b"],
    baseUrl: eff.base_url || "http://127.0.0.1:11434/v1",
    apiKeyEnv: eff.api_key_env || "OPENAI_API_KEY",
    scope: isProj ? "project" : "global",
    apiKeySet: hasStoredApiKey,
  });

  // Sync dimmed / hijack state (`data-byok-ready="true" | "false"`) on AI Assistant & entry triggers
  const readyAttr = isByokConfigured ? "true" : "false";
  document.getElementById("agent-panel-view")?.setAttribute("data-byok-ready", readyAttr);
  document
    .querySelectorAll<HTMLElement>('[data-right-view-btn="agent"]')
    .forEach((btn) => btn.setAttribute("data-byok-ready", readyAttr));
  document.getElementById("open-cmdk-btn")?.setAttribute("data-byok-ready", readyAttr);

  const composerInput = getAgentComposerInput();
  if (composerInput) {
    composerInput.disabled = !isByokConfigured;
  }
  const sendBtn = document.getElementById("agent-send-btn") as HTMLButtonElement | null;
  if (sendBtn) {
    sendBtn.disabled = !isByokConfigured;
  }

  const aiConvertBtnEl = document.getElementById("ai-convert-sources-btn") as HTMLButtonElement | null;
  if (aiConvertBtnEl) {
    aiConvertBtnEl.disabled = !isByokConfigured;
    aiConvertBtnEl.setAttribute("data-byok-ready", readyAttr);
    aiConvertBtnEl.setAttribute("aria-disabled", isByokConfigured ? "false" : "true");
    aiConvertBtnEl.title = isByokConfigured
      ? wb.currentLang === "zh"
        ? "使用 AI 自动将源文件 (sources/*.md) 转化为结构化卷宗 (cases/*.md)"
        : "Auto-convert source notes (sources/*.md) into structured cases (cases/*.md)"
      : wb.currentLang === "zh"
        ? "请先配置内置 AI 模型 (BYOK) 后使用 AI 转化"
        : "Configure built-in AI model (BYOK) before using AI Convert";
    if (!isByokConfigured) {
      document.getElementById("ai-convert-confirm-popover")?.classList.remove("visible");
      const pop = document.getElementById("ai-convert-confirm-popover");
      if (pop) {
        pop.hidden = true;
        pop.setAttribute("data-confirm-open", "false");
      }
      aiConvertBtnEl.removeAttribute("data-confirm-active");
      aiConvertBtnEl.setAttribute("aria-expanded", "false");
    }
  }

  const friendlyEffProvider = formatFriendlyProviderName(eff.provider);

  const pillLabel = document.getElementById("agent-model-pill-label");
  if (pillLabel) {
    const modelCount = Array.isArray(eff.models) ? eff.models.length : 1;
    pillLabel.textContent = isByokConfigured
      ? `${ eff.model }${modelCount > 1 ? ` (+${modelCount - 1})` : ""}`
      : wb.currentLang === "zh"
        ? "未开启内置模型"
        : "Built-in Model Off";
  }
  const pillScope = document.getElementById("agent-model-scope-tag");
  if (pillScope) {
    pillScope.textContent = !isByokConfigured
      ? "MCP"
      : isProj
        ? wb.currentLang === "zh"
          ? "项目"
          : "PROJECT"
        : wb.currentLang === "zh"
          ? "全局"
          : "GLOBAL";
    pillScope.classList.toggle("is-project", isByokConfigured && isProj);
  }

  const effDot = document.getElementById("byok-effective-dot");
  if (effDot) {
    effDot.classList.toggle("is-unconfigured", !isByokConfigured);
    effDot.classList.toggle("is-disabled", !isByokConfigured);
    effDot.classList.toggle("is-project", isByokConfigured && isProj);
  }
  const effRouteSummary = document.getElementById("byok-effective-route-summary");
  if (effRouteSummary) {
    const extraCount = Array.isArray(eff.models) && eff.models.length > 1 ? ` (+${eff.models.length - 1})` : "";
    effRouteSummary.textContent = isByokConfigured
      ? `${friendlyEffProvider} · ${eff.model}${extraCount}`
      : wb.currentLang === "zh"
        ? "内置 AI 对话助手（当前未开启）"
        : "Built-in AI Chat (Currently Off)";
  }
  const effUrlSummary = document.getElementById("byok-effective-url-summary");
  if (effUrlSummary) {
    effUrlSummary.textContent = isByokConfigured
      ? eff.base_url
      : wb.currentLang === "zh"
        ? "如果你没有使用 Claude Code 或 Cursor 等外部工具，可在此开启内置对话模型"
        : "Enable a built-in model here if you aren't connecting an external tool via MCP";
  }

  const badgeEl = document.getElementById("settings-byok-effective-badge");
  if (badgeEl) {
    badgeEl.classList.toggle("is-unconfigured", !isByokConfigured);
    badgeEl.classList.toggle("is-disabled", !isByokConfigured);
    badgeEl.classList.toggle("is-project", isByokConfigured && isProj);
    badgeEl.textContent = !isByokConfigured
      ? wb.currentLang === "zh"
        ? "未开启"
        : "Off"
      : isProj
        ? wb.currentLang === "zh"
          ? "当前项目专属"
          : "Project Custom"
        : wb.currentLang === "zh"
          ? "全局生效"
          : "Active";
  }

  const envStatusEl = document.getElementById("settings-byok-env-status");
  if (envStatusEl) {
    const hasKey = hasStoredApiKey || byok.api_key_env_present;
    envStatusEl.classList.toggle("is-ready", isByokConfigured && hasKey);
    envStatusEl.textContent = hasStoredApiKey
      ? wb.currentLang === "zh"
        ? "已填写密钥"
        : "Key Configured"
      : wb.currentLang === "zh"
        ? "未填写密钥"
        : "No Key Set";
  }

  // Update 2-Scope Switcher Cards & Read-Only Inherited Snapshot Card
  const globalTabSummary = document.getElementById("byok-scope-global-summary");
  if (globalTabSummary) {
    const gModelsCount = Array.isArray(globalCfg.models) ? globalCfg.models.length : 1;
    globalTabSummary.textContent =
      wb.currentLang === "zh"
        ? `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model} (${gModelsCount})`
        : `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model} (${gModelsCount})`;
  }
  const projTabId = document.getElementById("byok-scope-project-id");
  if (projTabId) {
    projTabId.textContent = wb.SNAP.active_project_id;
  }
  const projTabTag = document.getElementById("byok-scope-project-tag");
  if (projTabTag) {
    projTabTag.classList.toggle("is-project", isProj);
    projTabTag.textContent = isProj
      ? wb.currentLang === "zh"
        ? "独立设置"
        : "Custom"
      : wb.currentLang === "zh"
        ? "使用全局"
        : "Global";
  }
  const projTabSummary = document.getElementById("byok-scope-project-summary");
  if (projTabSummary) {
    projTabSummary.textContent = isProj
      ? `${formatFriendlyProviderName(projCfg.provider)} · ${projCfg.model}`
      : `${formatFriendlyProviderName(globalCfg.provider)} · ${globalCfg.model}`;
  }

  const inhProv = document.getElementById("byok-inherit-val-provider");
  const inhModel = document.getElementById("byok-inherit-val-model");
  const inhUrl = document.getElementById("byok-inherit-val-url");
  const inhEnv = document.getElementById("byok-inherit-val-env");
  if (inhProv) inhProv.textContent = formatFriendlyProviderName(globalCfg.provider);
  if (inhModel) {
    inhModel.textContent =
      Array.isArray(globalCfg.models) && globalCfg.models.length > 0
        ? globalCfg.models.join(", ")
        : globalCfg.model;
  }
  if (inhUrl) inhUrl.textContent = globalCfg.base_url;
  if (inhEnv) {
    inhEnv.textContent = globalCfg.api_key_set
      ? wb.currentLang === "zh"
        ? "已配置密钥"
        : "API Key Set"
      : wb.currentLang === "zh"
        ? "未填写（本地免密服务可留空）"
        : "Empty (Local / Keyless)";
  }

  syncByokScopeViewChrome();

  const gModelsSig = Array.isArray(globalCfg.models) ? globalCfg.models.join(",") : globalCfg.model;
  const pModelsSig = Array.isArray(projCfg.models) ? projCfg.models.join(",") : projCfg.model;
  const sig = `${wb.SNAP.active_project_id}|${wb.activeByokScopeTab}|${isProj}|${isByokConfigured}|${globalCfg.enabled}|${globalCfg.provider}|${globalCfg.model}|${gModelsSig}|${globalCfg.base_url}|${globalCfg.api_key_hint ?? ""}|${projCfg.enabled}|${projCfg.provider}|${projCfg.model}|${pModelsSig}|${projCfg.base_url}|${projCfg.api_key_hint ?? ""}`;
  if (!forceForm && sig === lastByokFormSignature) return;
  lastByokFormSignature = sig;

  const targetCfg = wb.activeByokScopeTab === "global" ? globalCfg : projCfg;
  populateByokEditorFieldsFromConfig(targetCfg);
}

function syncAgentWorkbenchUi() {
  syncAgentProjectScope();
  syncByokSettingsAndRuntimeUi();
  if (wb.rightPanelView === "agent") {
    renderAgentPanel();
  }
}

function openSettingsModalAtTab(tab: SettingsModalTabId) {
  const settingsModal = document.getElementById("ks-settings-modal");
  if (!settingsModal) return;
  setActiveSettingsTab(tab);
  if (tab === "byok") {
    if (wb.SNAP?.byok?.project_override_enabled) {
      wb.activeByokScopeTab = "project";
      wb.activeProjectByokPolicy = "custom";
    }
    syncByokSettingsAndRuntimeUi(true);
  }
  settingsModal.classList.add("open");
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

/**
 * Dual-Mode Spatial Renderer with Unified World-Space Affine Transform (Zero Zoom Text Jitter!):
 * - Mode 3D (`activeViewMode === "3d"`): 2.5D Isometric Low-Poly Simulation Sandbox Diorama
 *   with unified tilted ground-layer territories, free node dragging, and camera-reactive soft splines.
 * - Mode 2D (`activeViewMode === "2d"`): Authoritative Node-Port Workflow Graph UI/UX.
 */
function startDioramaAndBoardLoop() {
  const canvas = document.getElementById("bitemporal-graph-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let isDragging = false;
  let isOrbitDragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let orbitDownClientX = 0;
  let orbitDownClientY = 0;

  // Item 4: Free Node & Territory Dragging State (works in both 2D and 2.5D/3D modes & auto-saves to localStorage)
  let draggingNode: {
    nodeId: string;
    branchId: string;
    caseId: string;
    lineNumber: number;
    startClientX: number;
    startClientY: number;
    startNodeWx: number;
    startNodeWy: number;
    moved: boolean;
  } | null = null;

  let draggingTerritory: {
    caseId: string;
    relPath: string;
    title: string;
    startClientX: number;
    startClientY: number;
    snapshot: TerritoryDragSnapshot;
    moved: boolean;
  } | null = null;

  let draggingSwimlane: {
    key: string;
    caseId: string;
    branchId: string;
    pivotNodeId: string;
    startClientX: number;
    startClientY: number;
    snapshot: SwimlaneDragSnapshot;
    moved: boolean;
  } | null = null;

  const collectSwimlaneDragSnapshot = (
    caseId: string,
    branchId: string,
    mode: "2d" | "3d",
  ): SwimlaneDragSnapshot => {
    const nodes: Array<{
      cleanId: string;
      customKey: string;
      startWx: number;
      startWy: number;
    }> = [];
    if (wb.SNAP && wb.SNAP.scene) {
      const spatialLayout = computeProjectSpatialLayout({ mode });
      const territories = spatialLayout.territories;
      const territoryTotals = new Map<string, number>();
      const territoryCounter = new Map<string, number>();
      const filteredDrag = filterAndOverlayCounterfactualScene(
        wb.SNAP.scene.nodes,
        wb.SNAP.scene.edges,
        wb.SNAP.active_branch_id,
        wb.showAllWhatIfBranches,
      );
      const mapped: Array<{
        n: NodeSpatialLayout;
        territoryKey: string;
        isBranchVisible: boolean;
      }> = [];
      for (const n of filteredDrag.renderableNodes) {
        let territoryKey = n.case_id;
        if (!territories.has(territoryKey)) {
          const matched = Array.from(territories.values()).find(
            (tItem) =>
              tItem.case_id === n.case_id ||
              (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            territoryKey = matched.case_id;
          }
        }
        if (!territories.has(territoryKey)) continue;
        const isBranchVisible = shouldShowNodeInBranchView(
          n.branch_id,
          wb.SNAP.active_branch_id,
          wb.showAllWhatIfBranches,
        );
        mapped.push({ n, territoryKey, isBranchVisible });
        if (isBranchVisible) {
          territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
        }
      }

      mapped.forEach(({ n, territoryKey, isBranchVisible }, globalIdx) => {
        const localIdx = territoryCounter.get(territoryKey) ?? 0;
        if (isBranchVisible) {
          territoryCounter.set(territoryKey, localIdx + 1);
        }
        if (territoryKey !== caseId || n.branch_id !== branchId) return;
        const tinfo = territories.get(territoryKey);
        if (!tinfo) return;
        const cleanId = n.node_id.replace(/^#/, "");
        const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
        const existingCustom = wb.customNodePosMap.get(customKey);
        if (existingCustom) {
          nodes.push({
            cleanId,
            customKey,
            startWx: existingCustom.wx,
            startWy: existingCustom.wy,
          });
          return;
        }
        const hitBox = wb.renderedNodeHitBoxes.find(
          (b) => b.node_id === cleanId && b.branch_id === n.branch_id,
        );
        if (hitBox) {
          nodes.push({
            cleanId,
            customKey,
            startWx: Math.round(hitBox.nodeWx),
            startWy: Math.round(hitBox.nodeWy),
          });
          return;
        }
        const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
        const offset = computeTargetNodeOffsetInTerritory(
          n,
          localIdx,
          totalInTerritory,
          globalIdx,
          mode,
          spatialLayout.nodeOffsets,
        );
        nodes.push({
          cleanId,
          customKey,
          startWx: Math.round(tinfo.originX + offset.dx),
          startWy: Math.round(tinfo.originY + offset.dy),
        });
      });
    }
    return {
      caseId,
      branchId,
      mode,
      nodes,
    };
  };

  const hitTestSwimlaneHeader = (
    worldX: number,
    worldY: number,
  ): WorldSwimlaneHeaderHitBox | null => {
    for (let i = wb.renderedSwimlaneHeaderHitBoxes.length - 1; i >= 0; i--) {
      const sh = wb.renderedSwimlaneHeaderHitBoxes[i];
      if (hitTestSwimlaneHeaderBox(sh, worldX, worldY, wb.activeViewMode)) {
        return sh;
      }
    }
    return null;
  };

  const collectTerritoryCustomNodeSnapshot = (
    caseId: string,
    mode: "2d" | "3d",
  ): TerritoryDragSnapshot => {
    const territoryKey = getCustomTerritoryOffsetKey(caseId, mode);
    const curTerr = wb.customTerritoryOffsetMap.get(territoryKey) ?? { dx: 0, dy: 0 };
    const startCustomNodes: Array<{ customKey: string; startWx: number; startWy: number }> = [];
    if (wb.SNAP && wb.SNAP.scene) {
      const territories = computeProjectTerritories(mode);
      for (const n of wb.SNAP.scene.nodes) {
        let nodeTerritoryId = n.case_id;
        if (!territories.has(nodeTerritoryId)) {
          const matched = Array.from(territories.values()).find(
            (tItem) =>
              tItem.case_id === n.case_id ||
              (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
          );
          if (matched) {
            nodeTerritoryId = matched.case_id;
          }
        }
        if (nodeTerritoryId !== caseId) continue;
        const cleanId = n.node_id.replace(/^#/, "");
        const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
        const existingPos = wb.customNodePosMap.get(customKey);
        if (existingPos) {
          startCustomNodes.push({
            customKey,
            startWx: existingPos.wx,
            startWy: existingPos.wy,
          });
        }
      }
    }
    return {
      caseId,
      mode,
      startOffsetDx: curTerr.dx,
      startOffsetDy: curTerr.dy,
      startCustomNodes,
    };
  };

  const hitTestTerritoryHeader = (
    worldX: number,
    worldY: number,
  ): WorldTerritoryHitBox | null => {
    const groundPt =
      wb.activeViewMode === "3d"
        ? wb.activeSandboxCameraRig.unprojectPointToGround(worldX, worldY)
        : null;
    for (let i = wb.renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
      const tb = wb.renderedTerritoryHitBoxes[i];
      if (hitTestTerritoryHeaderBox(tb, worldX, worldY, wb.activeViewMode, groundPt)) {
        return tb;
      }
    }
    return null;
  };

  const hitTestSourceChip = (
    worldX: number,
    worldY: number,
  ): WorldSourceChipHitBox | null => {
    for (let i = wb.renderedSourceChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = wb.renderedSourceChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const hitTestWhatIfChip = (
    worldX: number,
    worldY: number,
  ): WorldWhatIfChipHitBox | null => {
    for (let i = wb.renderedWhatIfChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = wb.renderedWhatIfChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const hitTestPluginChip = (
    worldX: number,
    worldY: number,
  ): WorldPluginChipHitBox | null => {
    for (let i = wb.renderedPluginChipHitBoxes.length - 1; i >= 0; i--) {
      const chip = wb.renderedPluginChipHitBoxes[i];
      if (
        worldX >= chip.wx &&
        worldX <= chip.wx + chip.ww &&
        worldY >= chip.wy &&
        worldY <= chip.wy + chip.wh
      ) {
        return chip;
      }
    }
    return null;
  };

  const syncCanvasCursor = () => {
    const isAnyDrag =
      isDragging ||
      isOrbitDragging ||
      Boolean(draggingNode) ||
      Boolean(draggingTerritory) ||
      Boolean(draggingSwimlane);
    const cursorStyle = resolveCanvasCursorStyle({
      isDraggingCanvas: isDragging,
      isOrbitDragging,
      isDraggingNode: Boolean(draggingNode),
      isDraggingTerritory: Boolean(draggingTerritory),
      isDraggingSwimlane: Boolean(draggingSwimlane),
      isHoveringSourceChip:
        wb.hoveredSourceChipKey !== null ||
        wb.hoveredWhatIfChipKey !== null ||
        wb.hoveredPluginChipKey !== null,
      isHoveringTerritoryHeader: wb.hoveredTerritoryHeaderId !== null,
      isHoveringSwimlaneHeader: wb.hoveredSwimlaneHeaderKey !== null,
      isHoveringNode: wb.hoveredNodeId !== null,
    });
    canvas.style.cursor = cursorStyle;
    if (isAnyDrag) {
      canvas.setAttribute("data-dragging", "true");
      document.body.classList.add("ks-canvas-dragging");
    } else {
      canvas.removeAttribute("data-dragging");
      document.body.classList.remove("ks-canvas-dragging");
    }
  };

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    // Clicking a linked `@source` pill or `what-if` pill inside an expanded node card acts as a direct button click
    if (
      e.button === 0 &&
      !e.shiftKey &&
      (hitTestSourceChip(worldMouseX, worldMouseY) ||
        hitTestWhatIfChip(worldMouseX, worldMouseY) ||
        hitTestPluginChip(worldMouseX, worldMouseY))
    ) {
      dragMoved = false;
      syncCanvasCursor();
      return;
    }

    if (e.button === 2 || e.shiftKey) {
      isOrbitDragging = true;
      dragMoved = false;
      orbitDownClientX = e.clientX;
      orbitDownClientY = e.clientY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      wb.orbitPivotLock = null;
      syncCanvasCursor();
      return;
    }

    // Check if pointer pressed down on a node for free node dragging (Item 4)
    if (e.button === 0) {
      for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = wb.renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          draggingNode = {
            nodeId: b.node_id,
            branchId: b.branch_id,
            caseId: b.case_id,
            lineNumber: b.line_number,
            startClientX: e.clientX,
            startClientY: e.clientY,
            startNodeWx: b.nodeWx,
            startNodeWy: b.nodeWy,
            moved: false,
          };
          dragMoved = false;
          syncCanvasCursor();
          return;
        }
      }

      // Check if pointer pressed down on a What-If swimlane's title header bar to drag all counterfactual nodes in that swimlane
      const hitSwimlaneHdr = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
      if (hitSwimlaneHdr) {
        wb.activelyDraggedSwimlaneKey = hitSwimlaneHdr.key;
        draggingSwimlane = {
          key: hitSwimlaneHdr.key,
          caseId: hitSwimlaneHdr.case_id,
          branchId: hitSwimlaneHdr.branch_id,
          pivotNodeId: hitSwimlaneHdr.pivot_node_id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectSwimlaneDragSnapshot(
            hitSwimlaneHdr.case_id,
            hitSwimlaneHdr.branch_id,
            wb.activeViewMode,
          ),
          moved: false,
        };
        dragMoved = false;
        syncCanvasCursor();
        return;
      }

      // Check if pointer pressed down on a territory's title header bar to drag the entire territory
      const hitTerrHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
      if (hitTerrHeader) {
        draggingTerritory = {
          caseId: hitTerrHeader.case_id,
          relPath: hitTerrHeader.rel_path,
          title: hitTerrHeader.title,
          startClientX: e.clientX,
          startClientY: e.clientY,
          snapshot: collectTerritoryCustomNodeSnapshot(hitTerrHeader.case_id, wb.activeViewMode),
          moved: false,
        };
        dragMoved = false;
        syncCanvasCursor();
        return;
      }
    }

    isDragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    syncCanvasCursor();
  });

  window.addEventListener("mousemove", (e) => {
    const rect = canvas.getBoundingClientRect();

    // Active What-If Swimlane Header Dragging (moves all counterfactual nodes in the swimlane together)
    if (draggingSwimlane) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingSwimlane.startClientX;
      let dyScreen = e.clientY - draggingSwimlane.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingSwimlane.moved = true;
        dragMoved = true;
      }
      if (draggingSwimlane.moved) {
        if (e.shiftKey) {
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / wb.zoom;
        const py = dyScreen / wb.zoom;
        let dWx = px;
        let dWy = py;
        if (wb.activeViewMode === "3d") {
          const startWorldX = (draggingSwimlane.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (draggingSwimlane.startClientY - rect.top - wb.panY) / wb.zoom;
          const startGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            1.2,
          );
          const curGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            1.2,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        applySwimlaneDragDelta(draggingSwimlane.snapshot, dWx, dWy, wb.customNodePosMap);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Active Territory Header Dragging (moves the entire document territory and all nodes inside it)
    if (draggingTerritory) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingTerritory.startClientX;
      let dyScreen = e.clientY - draggingTerritory.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingTerritory.moved = true;
        dragMoved = true;
      }
      if (draggingTerritory.moved) {
        if (e.shiftKey) {
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / wb.zoom;
        const py = dyScreen / wb.zoom;
        let dWx = px;
        let dWy = py;
        if (wb.activeViewMode === "3d") {
          const startWorldX = (draggingTerritory.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (draggingTerritory.startClientY - rect.top - wb.panY) / wb.zoom;
          const startGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            0.5,
          );
          const curGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            0.5,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        applyTerritoryDragDelta(draggingTerritory.snapshot, dWx, dWy);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    // Item 4: Active Free Node Dragging (1:1 cursor tracking in both 2D and 2.5D/3D; Shift locks dominant axis)
    if (draggingNode) {
      syncCanvasCursor();
      let dxScreen = e.clientX - draggingNode.startClientX;
      let dyScreen = e.clientY - draggingNode.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) {
        draggingNode.moved = true;
        dragMoved = true;
      }
      if (draggingNode.moved) {
        if (e.shiftKey) {
          // Best practice: holding Shift while dragging a node constrains movement to horizontal or vertical axis
          if (Math.abs(dxScreen) >= Math.abs(dyScreen)) {
            dyScreen = 0;
          } else {
            dxScreen = 0;
          }
        }
        const px = dxScreen / wb.zoom;
        const py = dyScreen / wb.zoom;
        let dWx = px;
        let dWy = py;
        if (wb.activeViewMode === "3d") {
          // Invert the exact 3D perspective-blended ground projection so the 3D node slides 1:1 under cursor
          const startWorldX = (draggingNode.startClientX - rect.left - wb.panX) / wb.zoom;
          const startWorldY = (draggingNode.startClientY - rect.top - wb.panY) / wb.zoom;
          const startGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX,
            startWorldY,
            0,
          );
          const curGround = wb.activeSandboxCameraRig.unprojectPointToGround(
            startWorldX + px,
            startWorldY + py,
            0,
          );
          dWx = curGround.wx - startGround.wx;
          dWy = curGround.wy - startGround.wy;
        }
        const nextWx = Math.round(draggingNode.startNodeWx + dWx);
        const nextWy = Math.round(draggingNode.startNodeWy + dWy);
        const customKey = getCustomNodePosKey(
          draggingNode.nodeId,
          draggingNode.branchId,
          wb.activeViewMode,
        );
        wb.customNodePosMap.set(customKey, { wx: nextWx, wy: nextWy });
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.35);
      }
      return;
    }

    if (isOrbitDragging) {
      syncCanvasCursor();
      const totalDist = Math.hypot(e.clientX - orbitDownClientX, e.clientY - orbitDownClientY);
      // 5px deadzone from initial mousedown so `Shift + Click` on a node is never swallowed by micro-tremor
      if (!dragMoved && totalDist <= 5) {
        return;
      }
      if (!dragMoved) {
        dragMoved = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        // Lock 3D orbit pivot at start of gesture: prioritize selected node if visible, else viewport center
        if (wb.activeViewMode === "3d") {
          const visCenterX = getVisibleCanvasCenterX(rect.width);
          const visCenterY = rect.height * 0.48;
          let lockedToSelected = false;
          if (wb.focusedNodeId) {
            const cleanFocus = wb.focusedNodeId.replace(/^#/, "");
            const focusBox = wb.renderedNodeHitBoxes.find((b) => b.node_id === cleanFocus);
            if (focusBox) {
              const proj = wb.activeSandboxCameraRig.projectPoint(
                focusBox.nodeWx,
                focusBox.nodeWy,
                0,
              );
              const sx = proj.x * wb.zoom + wb.panX;
              const sy = proj.y * wb.zoom + wb.panY;
              if (sx >= 40 && sx <= rect.width - 40 && sy >= 40 && sy <= rect.height - 40) {
                wb.orbitPivotLock = {
                  wx: focusBox.nodeWx,
                  wy: focusBox.nodeWy,
                  wz: 0,
                  anchorScreenX: sx,
                  anchorScreenY: sy,
                };
                lockedToSelected = true;
              }
            }
          }
          if (!lockedToSelected) {
            const centerCanvasX = (visCenterX - wb.panX) / wb.zoom;
            const centerCanvasY = (visCenterY - wb.panY) / wb.zoom;
            const gPt = wb.activeSandboxCameraRig.unprojectPointToGround(
              centerCanvasX,
              centerCanvasY,
            );
            wb.orbitPivotLock = {
              wx: gPt.wx,
              wy: gPt.wy,
              wz: 0,
              anchorScreenX: visCenterX,
              anchorScreenY: visCenterY,
            };
          }
        }
      }

      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      dragStartX = e.clientX;
      dragStartY = e.clientY;

      if (wb.activeViewMode === "2d" && e.shiftKey && e.button === 0) {
        // In 2D workflow mode, Shift + Left Drag pans locked to the dominant orthogonal axis
        const totalDx = Math.abs(e.clientX - orbitDownClientX);
        const totalDy = Math.abs(e.clientY - orbitDownClientY);
        if (totalDx >= totalDy) {
          wb.panX += dx;
          wb.targetPanX = wb.panX;
        } else {
          wb.panY += dy;
          wb.targetPanY = wb.panY;
        }
        wb.panVelX = 0;
        wb.panVelY = 0;
        wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
        return;
      }

      // Direct Turntable Manipulation (Three.js OrbitControls / Blender / Sketchfab convention):
      // - Horizontal (`-dx`): front/near side of the 3D turntable moves WITH the cursor (right drag -> front moves right).
      // - Vertical (`+dy` in elevation radians): uniform angular tilt speed across the entire [22°..72°] elevation range.
      wb.targetCameraYaw -= dx * 0.0055;
      const minElev = Math.asin(0.38);
      const maxElev = Math.asin(0.95);
      const curElev = Math.asin(Math.max(0.38, Math.min(0.95, wb.targetCameraPitch)));
      const nextElev = Math.max(minElev, Math.min(maxElev, curElev + dy * 0.0046));
      wb.targetCameraPitch = Math.sin(nextElev);
      wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.032);
      return;
    }

    if (isDragging) {
      syncCanvasCursor();
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        dragMoved = true;
      }
      wb.panX += dx;
      wb.panY += dy;
      wb.targetPanX = wb.panX;
      wb.targetPanY = wb.panY;
      wb.panVelX = 0;
      wb.panVelY = 0;
      wb.cameraMotionEnergy = Math.min(1.0, wb.cameraMotionEnergy + Math.hypot(dx, dy) * 0.025);
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      return;
    }

    // Convert screen cursor (mx, my) into world-space (wx, wy) for exact hit-testing
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      void tauriInvoke("wgpu_update_viewport_state", {
        x: e.clientX,
        y: e.clientY,
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
        theme: wb.SNAP?.active_theme_id ?? "maquette",
      }).catch(() => {});
    }
    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    wb.hoveredSourceChipKey = hitChip ? hitChip.key : null;

    const hitWhatIf = hitChip ? null : hitTestWhatIfChip(worldMouseX, worldMouseY);
    wb.hoveredWhatIfChipKey = hitWhatIf ? hitWhatIf.key : null;

    const hitPlugin = hitChip || hitWhatIf ? null : hitTestPluginChip(worldMouseX, worldMouseY);
    wb.hoveredPluginChipKey = hitPlugin ? hitPlugin.key : null;

    let foundHover: string | null = hitChip
      ? hitChip.node_id
      : hitWhatIf
        ? hitWhatIf.node_id
        : hitPlugin
          ? hitPlugin.node_id
          : null;
    if (!foundHover) {
      for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
        const b = wb.renderedNodeHitBoxes[i];
        if (!b.isSelectable) continue;
        if (
          worldMouseX >= b.wx &&
          worldMouseX <= b.wx + b.ww &&
          worldMouseY >= b.wy &&
          worldMouseY <= b.wy + b.wh
        ) {
          foundHover = b.node_id;
          break;
        }
      }
    }
    const prevHoverNodeId = wb.hoveredNodeId;
    wb.hoveredNodeId = foundHover;
    if (prevHoverNodeId !== wb.hoveredNodeId && wb.pluginHost) {
      const hovId = wb.hoveredNodeId;
      const hovNode = hovId
        ? (wb.SNAP?.scene?.nodes.find((nd) => cleanNodeIdOf(nd.node_id) === cleanNodeIdOf(hovId)) ?? null)
        : null;
      wb.pluginHost.emitNodeHover(hovNode);
    }

    // Track hovered swimlane header and document territory so their background & header highlight smoothly on focus
    const hitSwimlaneHdr = foundHover ? null : hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    wb.hoveredSwimlaneHeaderKey = hitSwimlaneHdr ? hitSwimlaneHdr.key : null;

    let foundTerritory: string | null = null;
    let foundTerritoryHeader: string | null = null;
    const hitHeaderTb =
      foundHover || hitSwimlaneHdr ? null : hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (hitSwimlaneHdr) {
      foundTerritory = hitSwimlaneHdr.case_id;
    } else if (hitHeaderTb) {
      foundTerritory = hitHeaderTb.case_id;
      foundTerritoryHeader = hitHeaderTb.case_id;
    } else {
      for (let i = wb.renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
        const tb = wb.renderedTerritoryHitBoxes[i];
        if (!tb.isSelectable) continue;
        if (
          worldMouseX >= tb.wx &&
          worldMouseX <= tb.wx + tb.ww &&
          worldMouseY >= tb.wy &&
          worldMouseY <= tb.wy + tb.wh
        ) {
          foundTerritory = tb.case_id;
          break;
        }
      }
    }
    wb.hoveredTerritoryId = foundTerritory;
    wb.hoveredTerritoryHeaderId = foundTerritoryHeader;
    syncCanvasCursor();
  });

  canvas.addEventListener("mouseleave", () => {
    if (
      !isDragging &&
      !isOrbitDragging &&
      !draggingNode &&
      !draggingTerritory &&
      !draggingSwimlane
    ) {
      const prevHoverNodeId = wb.hoveredNodeId;
      wb.hoveredNodeId = null;
      if (prevHoverNodeId !== null && wb.pluginHost) {
        wb.pluginHost.emitNodeHover(null);
      }
      wb.hoveredTerritoryId = null;
      wb.hoveredTerritoryHeaderId = null;
      wb.hoveredSwimlaneHeaderKey = null;
      wb.hoveredSourceChipKey = null;
      wb.hoveredWhatIfChipKey = null;
      wb.hoveredPluginChipKey = null;
      syncCanvasCursor();
    }
  });

  window.addEventListener("mouseup", () => {
    if (draggingSwimlane) {
      if (draggingSwimlane.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingSwimlane = null;
      wb.activelyDraggedSwimlaneKey = null;
    }
    if (draggingTerritory) {
      if (draggingTerritory.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingTerritory = null;
    }
    if (draggingNode) {
      if (draggingNode.moved) {
        saveCustomNodePositionsToStorage();
      }
      draggingNode = null;
    }
    if ((isDragging || isOrbitDragging) && dragMoved) {
      saveCanvasViewportStateToStorage();
    }
    if (isOrbitDragging && dragMoved) {
      void callIpc("set_camera_orbit", {
        yaw: wb.targetCameraYaw,
        pitch: wb.targetCameraPitch,
      });
    }
    isDragging = false;
    isOrbitDragging = false;
    syncCanvasCursor();
  });

  window.addEventListener("blur", () => {
    draggingSwimlane = null;
    wb.activelyDraggedSwimlaneKey = null;
    draggingTerritory = null;
    draggingNode = null;
    isDragging = false;
    isOrbitDragging = false;
    syncCanvasCursor();
  });

  // Zoom around mouse cursor position with continuous logarithmic impulse & critically-damped spring
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      wb.zoomAnchorScreenX = mx;
      wb.zoomAnchorScreenY = my;
      wb.zoomPivotAroundCursor = true;
      wb.isCameraResettingOrbit = false;
      const springState: ZoomDampingSpringState = {
        zoom: wb.zoom,
        targetZoom: wb.targetZoom,
        logZoomVelocity: wb.logZoomVelocity,
        panX: wb.panX,
        panY: wb.panY,
        targetPanX: wb.targetPanX,
        targetPanY: wb.targetPanY,
        panVelX: wb.panVelX,
        panVelY: wb.panVelY,
        anchorScreenX: wb.zoomAnchorScreenX,
        anchorScreenY: wb.zoomAnchorScreenY,
        pivotAroundAnchor: true,
      };
      wb.targetZoom = applyWheelZoomImpulse(
        springState,
        e.deltaY,
        e.deltaMode,
        mx,
        my,
        e.ctrlKey || e.metaKey,
      );
      wb.cameraMotionEnergy = Math.min(
        1.0,
        wb.cameraMotionEnergy + Math.min(0.28, Math.abs(e.deltaY) * 0.006),
      );
      saveCanvasViewportStateToStorage();

      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(wb.targetZoom * 100)}%`;
      }
    },
    { passive: false },
  );

  canvas.addEventListener("click", (e) => {
    if (dragMoved) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const worldMouseX = (mx - wb.panX) / wb.zoom;
    const worldMouseY = (my - wb.panY) / wb.zoom;

    // 1. Clicking a linked `@source` pill inside an expanded node card opens the source doc in the right drawer
    const hitChip = hitTestSourceChip(worldMouseX, worldMouseY);
    if (hitChip) {
      e.stopPropagation();
      void openSourceCitation(hitChip.raw_source, hitChip.node_id);
      return;
    }

    // 1.5 Clicking a `what-if` badge or expanded What-If action chip switches branch / opens bottom dock or modal
    const hitWhatIf = hitTestWhatIfChip(worldMouseX, worldMouseY);
    if (hitWhatIf) {
      e.stopPropagation();
      if (hitWhatIf.action === "append-step") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        openWhatIfStepModal({
          branchId: hitWhatIf.branch_id,
          defaultTargetNodeId: hitWhatIf.node_id,
        });
      } else if (hitWhatIf.action === "create-branch") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        openCreateWhatIfModal(hitWhatIf.node_id);
      } else if (hitWhatIf.action === "switch-main") {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        wb.showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: "main",
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas({
            kind: "main",
            pivotNodeId: hitWhatIf.node_id,
          });
        });
        showToast(t("whatif.mainBranch"), "WHAT-IF");
      } else {
        setActiveBottomDockTab("what-if");
        applyBottomDockOpenState("click_inside");
        const nextBranch =
          !wb.showAllWhatIfBranches && wb.SNAP?.active_branch_id === hitWhatIf.branch_id
            ? "main"
            : hitWhatIf.branch_id;
        wb.showAllWhatIfBranches = false;
        void callIpc("set_active_branch", {
          branch_id: nextBranch,
          compare_with_main: true,
        }).then(() => {
          renderWhatIfBottomDock(true);
          focusWhatIfScenarioOnCanvas(
            nextBranch === "main"
              ? { kind: "main", pivotNodeId: hitWhatIf.node_id }
              : { kind: "branch", branchId: nextBranch, pivotNodeId: hitWhatIf.node_id },
          );
        });
        showToast(
          nextBranch === "main"
            ? t("whatif.mainBranch")
            : `${t("whatif.branchSummaryPrefix")}${nextBranch}`,
          "WHAT-IF",
        );
      }
      return;
    }

    // 1.6 Clicking a plugin action chip on an expanded node card invokes the plugin's action
    const hitPlugin = hitTestPluginChip(worldMouseX, worldMouseY);
    if (hitPlugin) {
      e.stopPropagation();
      void hitPlugin.onActivate();
      return;
    }

    for (let i = wb.renderedNodeHitBoxes.length - 1; i >= 0; i--) {
      const b = wb.renderedNodeHitBoxes[i];
      if (!b.isSelectable) continue;
      if (
        worldMouseX >= b.wx &&
        worldMouseX <= b.wx + b.ww &&
        worldMouseY >= b.wy &&
        worldMouseY <= b.wy + b.wh
      ) {
        // Normal Click (`!e.shiftKey`) -> Selects ONLY the clicked node (`selectedNodeIds = [b.node_id]`),
        // without permanently pinning its detail card once hover leaves (`pinnedDetailNodeIds = []`).
        // `Shift + Click` (`e.shiftKey`) -> Multi-Select (`多选`): toggles/adds `b.node_id` in `selectedNodeIds`
        // AND pins all selected nodes' expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
        const isShiftClick = Boolean(e.shiftKey);
        const nextSel = applyCanvasNodeSelection(
          getCurrentCanvasSelectionState(),
          b.node_id,
          isShiftClick,
        );
        syncCanvasSelectionState(nextSel);
        wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.52);
        if (nextSel.focusedNodeId === b.node_id.replace(/^#/, "")) {
          void selectNodeOnCanvas(b.case_id, b.line_number, b.node_id, false, isShiftClick, true);
        } else {
          renderSourceAndProvenanceBar();
          updateFloatingNodeInspector();
        }
        renderAgentContextBar();
        if (wb.rightPanelView === "doc") {
          const count = wb.selectedNodeIds.size;
          showToast(
            count > 1
              ? `${count} NODES · #${Array.from(wb.selectedNodeIds).join(", #")}`
              : isShiftClick
                ? `#${b.node_id} · L${b.line_number} · PINNED`
                : `#${b.node_id} · L${b.line_number}`,
            count > 1 ? "MULTI" : "NODE",
          );
        }
        return;
      }
    }

    const clickedSwimlaneHeader = hitTestSwimlaneHeader(worldMouseX, worldMouseY);
    if (clickedSwimlaneHeader) {
      e.stopPropagation();
      setActiveBottomDockTab("what-if");
      applyBottomDockOpenState("click_inside");
      const nextBranch =
        !wb.showAllWhatIfBranches && wb.SNAP?.active_branch_id === clickedSwimlaneHeader.branch_id
          ? "main"
          : clickedSwimlaneHeader.branch_id;
      const swimlanePivot = getResolvedWhatIfDetails().find(
        (d) => d.branch_id === clickedSwimlaneHeader.branch_id,
      )?.pivot_node_id;
      wb.showAllWhatIfBranches = false;
      void callIpc("set_active_branch", {
        branch_id: nextBranch,
        compare_with_main: true,
      }).then(() => {
        renderWhatIfBottomDock(true);
        focusWhatIfScenarioOnCanvas(
          nextBranch === "main"
            ? { kind: "main", pivotNodeId: swimlanePivot }
            : { kind: "branch", branchId: nextBranch, pivotNodeId: swimlanePivot },
        );
      });
      showToast(
        nextBranch === "main"
          ? t("whatif.mainBranch")
          : `${t("whatif.branchSummaryPrefix")}${nextBranch}`,
        "WHAT-IF",
      );
      return;
    }

    const clickedTerritoryHeader = hitTestTerritoryHeader(worldMouseX, worldMouseY);
    if (clickedTerritoryHeader) {
      wb.pluginHost?.emitTerritoryClick({
        caseId: clickedTerritoryHeader.case_id,
        relPath: clickedTerritoryHeader.rel_path,
      });
      // Do not center or pan the camera on territory title click so zoomed viewports never lose context
      void callIpc("open_markdown_file", { rel_path: clickedTerritoryHeader.rel_path });
      expandRightDrawer();
      showToast(clickedTerritoryHeader.title, "DOCUMENT");
      return;
    }

    // Clicking empty canvas space clears node selection (`selectedNodeIds`, `pinnedDetailNodeIds`, `focusedNodeId`)
    // so highlight smoothly transitions back to neutral without collapsing the content-area right drawer.
    setSingleCanvasNodeSelection(null);
    renderAgentContextBar();
    renderSourceAndProvenanceBar();
  });

  let animTick = 0;
  let lastFrameTimeMs = 0;

  function renderFrame(nowMs = performance.now()) {
    if (wb.systemTrayUiState.runtimeMode === "headless_mcp") {
      lastFrameTimeMs = nowMs;
      requestAnimationFrame(renderFrame);
      return;
    }
    const dt =
      lastFrameTimeMs > 0
        ? Math.max(0.004, Math.min(0.033, (nowMs - lastFrameTimeMs) * 0.001))
        : 1 / 60;
    lastFrameTimeMs = nowMs;
    animTick += dt;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas!.getBoundingClientRect();
    if (
      canvas!.width !== Math.floor(rect.width * dpr) ||
      canvas!.height !== Math.floor(rect.height * dpr)
    ) {
      canvas!.width = Math.floor(rect.width * dpr);
      canvas!.height = Math.floor(rect.height * dpr);
    }

    const w = rect.width;
    const h = rect.height;
    const visCenterX = getVisibleCanvasCenterX(w);
    const visCenterY = h * 0.48;

    // Measure camera velocity before updating spring positions to drive 3D edge & particle reveal/fade
    const panVel = Math.hypot(wb.targetPanX - wb.panX, wb.targetPanY - wb.panY);
    const zoomVel = Math.abs(wb.targetZoom - wb.zoom) * 320;
    const orbitVel =
      (Math.abs(wb.targetCameraYaw - wb.cameraYaw) + Math.abs(wb.targetCameraPitch - wb.cameraPitch)) * 480;
    const instantVel = Math.min(1.0, (panVel + zoomVel + orbitVel) * 0.025);
    wb.cameraMotionEnergy = Math.max(instantVel, wb.cameraMotionEnergy * 0.93);
    if (wb.cameraMotionEnergy < 0.004) {
      wb.cameraMotionEnergy = 0;
    }

    // Step critically-damped log-zoom spring & focal-anchor pan pivot (`ζ = 1.0`, zero cursor drift!)
    const springState: ZoomDampingSpringState = {
      zoom: wb.zoom,
      targetZoom: wb.targetZoom,
      logZoomVelocity: wb.logZoomVelocity,
      panX: wb.panX,
      panY: wb.panY,
      targetPanX: wb.targetPanX,
      targetPanY: wb.targetPanY,
      panVelX: wb.panVelX,
      panVelY: wb.panVelY,
      anchorScreenX: wb.zoomAnchorScreenX,
      anchorScreenY: wb.zoomAnchorScreenY,
      pivotAroundAnchor: wb.zoomPivotAroundCursor,
    };
    const prevZoomBeforeStep = wb.zoom;
    const { isZooming } = stepCriticallyDampedZoomSpring(springState, dt, 14.5, 16.0);
    wb.zoom = springState.zoom;
    wb.logZoomVelocity = springState.logZoomVelocity;
    wb.panX = springState.panX;
    wb.panY = springState.panY;
    wb.targetPanX = springState.targetPanX;
    wb.targetPanY = springState.targetPanY;
    wb.panVelX = springState.panVelX;
    wb.panVelY = springState.panVelY;

    if (isZooming || Math.round(prevZoomBeforeStep * 100) !== Math.round(wb.zoom * 100)) {
      const zoomLabel = document.getElementById("canvas-zoom-label");
      if (zoomLabel) {
        zoomLabel.textContent = `${Math.round(wb.zoom * 100)}%`;
      }
    }

    // Step camera orbit yaw/pitch and keep the locked 3D pivot (selected node or viewport center) anchored at 0.00px drift
    const prevYaw = wb.cameraYaw;
    const prevPitch = wb.cameraPitch;
    const orbitAlpha = 1 - Math.exp(-10.5 * dt);
    wb.cameraYaw += (wb.targetCameraYaw - wb.cameraYaw) * orbitAlpha;
    wb.cameraPitch += (wb.targetCameraPitch - wb.cameraPitch) * orbitAlpha;

    const nextRig = new KeystaveCameraRig3D({
      yaw: wb.cameraYaw,
      pitch: wb.cameraPitch,
      lookAtX: wb.activeSandboxLookAtX,
      lookAtY: wb.activeSandboxLookAtY,
      orthoBlend: 0.42,
      aspectRatio: w / Math.max(1, h),
    });

    const isOrbitMoving =
      Math.abs(wb.cameraYaw - prevYaw) > 1e-6 || Math.abs(wb.cameraPitch - prevPitch) > 1e-6;
    if (wb.activeViewMode === "3d" && isOrbitMoving && !wb.isCameraResettingOrbit) {
      if (wb.orbitPivotLock) {
        const nextProj = nextRig.projectPoint(
          wb.orbitPivotLock.wx,
          wb.orbitPivotLock.wy,
          wb.orbitPivotLock.wz,
        );
        wb.panX = wb.orbitPivotLock.anchorScreenX - nextProj.x * wb.zoom;
        wb.panY = wb.orbitPivotLock.anchorScreenY - nextProj.y * wb.zoom;
        wb.targetPanX = wb.panX;
        wb.targetPanY = wb.panY;
        wb.panVelX = 0;
        wb.panVelY = 0;
      } else {
        const centerCanvasX = (visCenterX - wb.panX) / wb.zoom;
        const centerCanvasY = (visCenterY - wb.panY) / wb.zoom;
        const rawGround = wb.activeSandboxCameraRig.unprojectPointToGround(
          centerCanvasX,
          centerCanvasY,
        );
        const clampedWx = Math.max(
          wb.activeSandboxLookAtX - 1400,
          Math.min(wb.activeSandboxLookAtX + 1400, rawGround.wx),
        );
        const clampedWy = Math.max(
          wb.activeSandboxLookAtY - 1400,
          Math.min(wb.activeSandboxLookAtY + 1400, rawGround.wy),
        );
        const prevProj = wb.activeSandboxCameraRig.projectPoint(clampedWx, clampedWy, 0);
        const nextProj = nextRig.projectPoint(clampedWx, clampedWy, 0);
        const dxScreen = (nextProj.x - prevProj.x) * wb.zoom;
        const dyScreen = (nextProj.y - prevProj.y) * wb.zoom;
        wb.panX -= dxScreen;
        wb.panY -= dyScreen;
        wb.targetPanX -= dxScreen;
        wb.targetPanY -= dyScreen;
      }
    } else if (
      !isOrbitDragging &&
      Math.abs(wb.targetCameraYaw - wb.cameraYaw) < 1e-4 &&
      Math.abs(wb.targetCameraPitch - wb.cameraPitch) < 1e-4
    ) {
      wb.orbitPivotLock = null;
      wb.isCameraResettingOrbit = false;
    }
    wb.activeSandboxCameraRig = nextRig;

    wb.viewDimTransitionState = stepViewDimensionTransition(
      wb.viewDimTransitionState,
      wb.activeViewMode,
      dt,
      0.3,
    );
    wb.modeMorph =
      wb.activeViewMode === "3d"
        ? wb.viewDimTransitionState.toAlpha
        : 1.0 - wb.viewDimTransitionState.toAlpha;
    wb.lastFrameDt = dt;

    const rawTheme = wb.SNAP?.active_theme_id ?? "maquette";
    const { activeTheme: theme } = stepThemeTransition(rawTheme, dt);

    const renderModeLayerToCtx = (
      targetCtx: CanvasRenderingContext2D,
      mode: "2d" | "3d",
      layerPanX: number,
      layerPanY: number,
      layerZoom: number,
      layerRig: KeystaveCameraRig3D,
    ) => {
      const savedPanX = wb.panX;
      const savedPanY = wb.panY;
      const savedZoom = wb.zoom;
      const savedRig = wb.activeSandboxCameraRig;
      wb.panX = layerPanX;
      wb.panY = layerPanY;
      wb.zoom = layerZoom;
      wb.activeSandboxCameraRig = layerRig;
      try {
        targetCtx.save();
        targetCtx.scale(dpr, dpr);
        drawScreenBackdrop(targetCtx, w, h, theme, mode, animTick);
        targetCtx.save();
        targetCtx.translate(layerPanX, layerPanY);
        targetCtx.scale(layerZoom, layerZoom);
        if (wb.SNAP && wb.SNAP.scene) {
          if (mode === "2d") {
            render2DWorkflowScene(
              targetCtx,
              theme,
              animTick,
              draggingNode?.nodeId ?? null,
              w,
              h,
              draggingTerritory?.caseId ?? draggingSwimlane?.caseId ?? null,
            );
          } else {
            render3DIsometricSandboxScene(
              targetCtx,
              theme,
              animTick,
              w,
              h,
              draggingNode?.nodeId ?? null,
              draggingTerritory?.caseId ?? draggingSwimlane?.caseId ?? null,
            );
          }
        }
        targetCtx.restore();
        targetCtx.restore();
      } finally {
        wb.panX = savedPanX;
        wb.panY = savedPanY;
        wb.zoom = savedZoom;
        wb.activeSandboxCameraRig = savedRig;
      }
    };

    if (
      wb.viewDimTransitionState.isTransitioning &&
      wb.viewDimTransitionState.fromMode !== wb.viewDimTransitionState.toMode
    ) {
      // Option C: Stage Depth Zoom-Through & Crossfade Transition (`景深缩放穿云过渡`)
      const outXf = computeZoomThroughLayerTransform(
        wb.transitionOutgoingPanX,
        wb.transitionOutgoingPanY,
        wb.transitionOutgoingZoom,
        visCenterX,
        visCenterY,
        wb.viewDimTransitionState.fromScale,
      );
      const inXf = computeZoomThroughLayerTransform(
        wb.panX,
        wb.panY,
        wb.zoom,
        visCenterX,
        visCenterY,
        wb.viewDimTransitionState.toScale,
      );

      // 1. Render receding/ascending outgoing dimension layer onto main canvas
      renderModeLayerToCtx(
        ctx!,
        wb.viewDimTransitionState.fromMode,
        outXf.panX,
        outXf.panY,
        outXf.zoom,
        wb.transitionOutgoingRig ?? wb.activeSandboxCameraRig,
      );

      // 2. Render incoming dimension layer onto offscreen buffer and cross-dissolve on top
      if (!offscreenTransitionCanvas && typeof document !== "undefined") {
        offscreenTransitionCanvas = document.createElement("canvas");
        offscreenTransitionCtx = offscreenTransitionCanvas.getContext("2d");
      }
      if (offscreenTransitionCanvas && offscreenTransitionCtx) {
        const pxW = canvas!.width || Math.round(w * dpr);
        const pxH = canvas!.height || Math.round(h * dpr);
        if (
          offscreenTransitionCanvas.width !== pxW ||
          offscreenTransitionCanvas.height !== pxH
        ) {
          offscreenTransitionCanvas.width = pxW;
          offscreenTransitionCanvas.height = pxH;
        }
        offscreenTransitionCtx.setTransform(1, 0, 0, 1, 0, 0);
        offscreenTransitionCtx.clearRect(0, 0, pxW, pxH);
        renderModeLayerToCtx(
          offscreenTransitionCtx,
          wb.viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          wb.activeSandboxCameraRig,
        );

        ctx!.save();
        ctx!.setTransform(1, 0, 0, 1, 0, 0);
        ctx!.globalAlpha = wb.viewDimTransitionState.toAlpha;
        ctx!.drawImage(offscreenTransitionCanvas, 0, 0);
        ctx!.restore();
      } else {
        renderModeLayerToCtx(
          ctx!,
          wb.viewDimTransitionState.toMode,
          inXf.panX,
          inXf.panY,
          inXf.zoom,
          wb.activeSandboxCameraRig,
        );
      }

      // 3. Subtle radial atmospheric cloud/depth sheen (`穿云景深雾化光晕`) at peak zoom-through
      if (wb.viewDimTransitionState.cloudVeilAlpha > 0.005) {
        ctx!.save();
        ctx!.scale(dpr, dpr);
        const veilR = Math.hypot(w, h) * 0.62;
        const grad = ctx!.createRadialGradient(
          visCenterX,
          visCenterY,
          veilR * 0.08,
          visCenterX,
          visCenterY,
          veilR,
        );
        const veilA = wb.viewDimTransitionState.cloudVeilAlpha;
        grad.addColorStop(0.0, `rgba(129, 140, 248, ${(veilA * 0.45).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(56, 189, 248, ${(veilA * 0.22).toFixed(3)})`);
        grad.addColorStop(1.0, `rgba(9, 11, 18, ${(veilA * 0.85).toFixed(3)})`);
        ctx!.fillStyle = grad;
        ctx!.fillRect(0, 0, w, h);
        ctx!.restore();
      }
    } else {
      renderModeLayerToCtx(ctx!, wb.activeViewMode, wb.panX, wb.panY, wb.zoom, wb.activeSandboxCameraRig);
    }
    requestAnimationFrame(renderFrame);
  }

  requestAnimationFrame(renderFrame);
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

/** Everything a freshly applied snapshot triggers: viewport restore, HUD sync, plugin events. */
function applySnapshotToWorkspace(data: RuntimeSnapshot, command: string): void {
  if (data.active_project_id && wb.lastRestoredViewportProjectId !== data.active_project_id) {
    restoreOrFitProjectCanvasViewport(data.active_project_id);
  }
  syncWorkspaceUi();
  if (command === "set_scrubber_timestamp") {
    wb.pluginHost?.emitTemporalChange(data.scrubber_timestamp ?? "LIVE");
  }
  wb.pluginHost?.emitGraphChange(data);
}

installWorkbenchHooks({ onSnapshotApplied: applySnapshotToWorkspace, renderAgentPanel });
