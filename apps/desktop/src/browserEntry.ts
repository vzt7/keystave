// Bundle entry for the desktop HUD (esbuild -> dist/workbench-bundle.js). It boots the workbench once
// the static DOM is ready and re-exports the HUD's public API for index.ts and the tests. The
// implementation lives in ./workbench/.
import { registerPiWebUiCustomElements } from "./piWebUiComponents.ts";
import { closeAgentConversationMenu } from "./workbench/agent/agentConversations.ts";
import { discussNodesWithAgent, navigateForAgent } from "./workbench/agent/agentFeedActions.ts";
import { initAgentPanelInteractions } from "./workbench/agent/agentInteractions.ts";
import {
  renderAgentChatFeed,
  renderAgentContextBar,
  renderAgentPanel,
} from "./workbench/agent/agentRender.ts";
import {
  dismissFirstRunOnboarding,
  maybeAutoOpenFirstRunOnboarding,
  openFirstRunOnboarding,
  renderFirstRunOnboardingUi,
  wireFirstRunOnboarding,
} from "./workbench/agent/firstRunOnboarding.ts";
import {
  closeAgentQuickConfirmPopover,
  runBatchSourceExtractionViaAgent,
  runSourceExtractionViaAgent,
} from "./workbench/agent/agentSkills.ts";
import { closeTimelineMoreMenu } from "./workbench/dock/timeline.ts";
import { closeWhatIfConfirmPopover } from "./workbench/dock/whatIfDock.ts";
import {
  closeSourceExtractConfirmPopover,
  openSourceCitation,
} from "./workbench/editor/sourceCitations.ts";
import { closeOpenTargetMenu } from "./workbench/project/projectExport.ts";
import { closeTreeContextMenu } from "./workbench/sidebar/sidebarExplorer.ts";
import { closeActiveCustomSelect } from "./workbench/toolbar/customSelect.ts";
import { loadCustomNodePositionsFromStorage } from "./workbench/canvas/customPositions.ts";
import { prewarmProjectEntityAvatars } from "./workbench/canvas/entityAvatarBitmapCache.ts";
import { initCanvasPerfHudAndScenarios } from "./workbench/canvas/perf/perfScenarios.ts";
import { startDioramaAndBoardLoop } from "./workbench/canvas/renderLoop.ts";
import {
  loadCanvasViewportStateFromStorage,
  saveCanvasViewportStateToStorage,
} from "./workbench/canvas/viewport.ts";
import { revealOnCanvas } from "./workbench/canvasView/reveal.ts";
import {
  loadPersistedCanvasViewsFromStorage,
  notifyCanvasViewHostChange,
} from "./workbench/canvasView/viewHost.ts";
import { hooks, installWorkbenchHooks } from "./workbench/core/hooks.ts";
import { wireHudTooltips } from "./workbench/core/hudTooltip.ts";
import {
  callIpc,
  listenHostRevisionsChanged,
  pollSnapshotIfChanged,
  syncSnapshotOnHostRevisions,
} from "./workbench/core/ipc.ts";
import { wireModalBackdrops } from "./workbench/core/modals.ts";
import { isVolumetric3DSceneActive, wb } from "./workbench/core/state.ts";
import { setActiveBottomDockTab } from "./workbench/dock/bottomDock.ts";
import { wireBottomDock } from "./workbench/dock/bottomDockControls.ts";
import { wireTimelineControls } from "./workbench/dock/timelineControls.ts";
import { wireWhatIfDockControls } from "./workbench/dock/whatIfControls.ts";
import { wireMutationDiffControls } from "./workbench/drawer/drawerControls.ts";
import { wireWindowChrome } from "./workbench/core/windowChrome.ts";
import { syncCanvasDrawerWidth } from "./workbench/drawer/drawerMetrics.ts";
import {
  expandRightDrawer,
  loadRightDrawerStateFromStorage,
} from "./workbench/drawer/rightDrawer.ts";
import { initCodeMirrorEditor } from "./workbench/editor/codeMirrorSetup.ts";
import { wireCreateDocModal } from "./workbench/editor/createDocModal.ts";
import { initPureDocumentDrawerInteractions } from "./workbench/editor/documentDrawer.ts";
import { jumpToEditorLine } from "./workbench/editor/editorCore.ts";
import { openNodeInspectorModal } from "./workbench/editor/nodeInspectorModal.ts";
import { wireGlobalShortcuts, wireOutsideClickDismissal } from "./workbench/globalInput.ts";
import { applyLanguage } from "./workbench/language.ts";
import { wireProjectOverviewToggle } from "./workbench/overview/overviewControls.ts";
import { initKeystavePluginSystem } from "./workbench/pluginHostBootstrap.ts";
import { openCreateProjectModal, wireCreateProjectModal } from "./workbench/project/createProjectModal.ts";
import { wireProjectTopbarActions } from "./workbench/project/projectExport.ts";
import { wireSettingsModal } from "./workbench/settings/settingsControls.ts";
import { openSettingsModalAtTab } from "./workbench/settings/settingsModal.ts";
import { wireAppUpdater } from "./workbench/settings/appUpdater.ts";
import { restorePersistedAppZoom } from "./workbench/settings/appZoom.ts";
import {
  entityAvatarStore,
  loadEntityAvatarsFromStorage,
} from "./workbench/sidebar/entityAvatarStore.ts";
import {
  initLeftSidebarAndRibbonInteractions,
  loadSidebarStateFromStorage,
  setActiveSidebarTab,
} from "./workbench/sidebar/leftSidebar.ts";
import { wireSidebarScrolling } from "./workbench/sidebar/sidebarControls.ts";
import { initSidebarExplorerInteractions } from "./workbench/sidebar/sidebarExplorer.ts";
import { wireCanvasToolbarFit } from "./workbench/toolbar/canvasToolbarFit.ts";
import { initCustomSelectsAndMenuHoverTransitions } from "./workbench/toolbar/customSelect.ts";
import {
  wireCanvasControls,
  wireCanvasDocScopeToggle,
  wireOpenCmdKButton,
  wireToolbarControls,
} from "./workbench/toolbar/toolbarControls.ts";
import { initSystemTrayAndLightweightInteractions } from "./workbench/tray/systemTray.ts";
import { applySnapshotToWorkspace, syncWorkspaceUi } from "./workbench/workspaceSync.ts";

// Public API: the same names the pre-split browserEntry.ts exported.
export { buildSlashPopoverItems } from "./workbench/agent/agentComposer.ts";
export { openAgentPanel, toggleAgentPanel } from "./workbench/agent/agentPanel.ts";
export {
  buildColdStartExecutePrompt,
  buildColdStartScanPlanPrompt,
  buildExternalMcpOnboardPrompt,
  buildModeKickoffInterviewPrompt,
  pickBestLocalRuntime,
  resolveProjectOnboardingState,
  type ColdStartScanPlanInput,
  type DetectedLocalModel,
  type ProjectOnboardingKind,
  type ProjectOnboardingState,
} from "./workbench/agent/agentOnboardingModel.ts";
export {
  FIRST_RUN_ONBOARDING_STORAGE_KEY,
  isLoopbackBaseUrl,
  ONBOARDING_MCP_CLIENTS,
  ONBOARDING_PROVIDER_PRESETS,
  readFirstRunOnboardingState,
  resolveDefaultOnboardingMcpClient,
  resolveRecommendedOnboardingTrack,
  shouldAutoOpenFirstRunOnboarding,
  validateOnboardingBuiltinForm,
  writeFirstRunOnboardingState,
  type AutoOpenOnboardingInput,
  type FirstRunOnboardingPersistedRecord,
  type FirstRunOnboardingPersistStatus,
  type OnboardingAgentTrack,
  type OnboardingConfigureSubtab,
  type OnboardingMcpClientId,
  type OnboardingPresetId,
  type OnboardingPresetSpec,
  type OnboardingStep,
  type ValidateOnboardingBuiltinInput,
} from "./workbench/agent/firstRunOnboardingModel.ts";
export {
  buildSourceExtractionAgentPrompt,
  runAgentQuickSkill,
  runModeKickoffInterview,
  runOnboardingExecuteConfirmed,
  runOnboardingScanPlan,
  runSourceExtractionViaAgent,
  type SourceExtractionPromptInput,
} from "./workbench/agent/agentSkills.ts";
export { type RightPanelView } from "./workbench/agent/agentTypes.ts";
export {
  centerCameraOnNode,
  centerCameraOnTerritory,
  focusEntityThreadOnCanvas,
  focusWhatIfScenarioOnCanvas,
  resetCameraViewAndFit,
  restoreOrFitProjectCanvasViewport,
  type WhatIfFocusTarget,
} from "./workbench/canvas/cameraFocus.ts";
export {
  clearJumpReturnStack,
  formatJumpReturnDisplayLabel,
  jumpToNodeInProject,
  popJumpReturnPoint,
  pushJumpReturnPoint,
  renderJumpReturnBar,
  selectNodeOnCanvas,
} from "./workbench/canvas/canvasNavigation.ts";
export {
  type CanvasViewportPersistedState,
  type CardObstacleBox2D,
  type EdgeArchState3D,
  type EdgeSplineOffsets2D,
  type NodeTemporalTransitionState,
  type SculptureObstacle3D,
  type WorldCardTooltipHitBox,
  type WorldPluginChipHitBox,
  type WorldSourceChipHitBox,
  type WorldSwimlaneHeaderHitBox,
  type WorldWhatIfChipHitBox,
} from "./workbench/canvas/canvasTypes.ts";
export {
  computeSwimlaneCaptionLayout3D,
  computeTerritoryCaptionLayout3D,
  type SwimlaneCaptionLayout3D,
  type TerritoryCaptionLayout3D,
} from "./workbench/canvas/captions3d.ts";
export {
  applyTerritoryDragDelta,
  getCustomNodePosKey,
  getCustomTerritoryOffsetKey,
  hitTestSwimlaneHeaderBox,
  hitTestTerritoryHeaderBox,
  resetCustomDraggedPositions,
  type TerritoryDragSnapshot,
} from "./workbench/canvas/customPositions.ts";
export {
  buildDimensionMorphPlan,
  PLAN_VIEW_PITCH,
  resolveDimensionMorphCamera,
  type DimensionMorphPlan,
} from "./workbench/canvas/dimensionMorph.ts";
export {
  resolveCanvasBackgroundDragKind,
  type CanvasBackgroundDragKind,
} from "./workbench/canvas/interaction/pointerDrag.ts";
export { prewarmInactiveViewDimension } from "./workbench/canvas/dimensionPrewarm.ts";
export {
  NODE_CLASS_COLORS,
  SEMANTIC_HUE_FAMILIES,
  normalizeNodeClass,
  resolveNodeClassAccentColor,
  resolveNodeClassBadgeStyle,
  statusAccentColor,
} from "./workbench/canvas/drawPrimitives.ts";
export {
  classifyMutationOperation,
  formatDocHumanTitle,
  formatMutationHumanSummary,
  formatNodeHumanBadge,
  formatNodeHumanSummary,
  formatNodeIdHoverTooltip,
  formatNodeStatusHumanLabel,
  resolveNodeDisplayMeta,
  type MutationOperationKind,
  type MutationOperationMeta,
} from "./workbench/core/dom.ts";
export {
  compute3DElevatedArchSpline,
  computeEdgeRouteSignature2D,
  computeEdgeRouteSignature3D,
  computeObstacleAware2DSpline,
  doesCubicBezierIntersectCardBox2D,
  getEdgeRoutingObstacleCheckCount,
  resetEdgeRoutingObstacleCheckCount,
  resolveElevatedArch3DMemoized,
  resolveObstacleAware2DSplineMemoized,
  ROUTE_BUDGET_MS,
  setRouteBudgetMsForTest,
  solve3DElevatedArchTarget,
  stepEdgeSplineOffsets2D,
  stepEdgeSplineOffsets3D,
} from "./workbench/canvas/edgeSplines.ts";
export {
  cardObstacleBounds2D,
  DEFAULT_SPATIAL_GRID_CELL_SIZE,
  sculptureObstacleBounds3D,
  UniformSpatialGrid,
  type SpatialBounds2D,
} from "./workbench/canvas/spatialGrid.ts";
export {
  computeEdgeEndpointFadeProfile,
  computeEdgeWeightSalience,
  computeSceneNodeWeights,
  EDGE_PARTICLE_SPEED,
  edgeParticlePhaseAt,
  evaluateCanvasEdgeHighlightProfile,
  hexToRgba,
  resolveEdgeEndpointColors,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
  type CanvasEdgeHighlightProfileInput,
  type CanvasEdgeHighlightProfileResult,
  type EdgeEndpointColorPair,
  type EdgeEndpointFadeProfile,
  type EdgeWeightSalienceProfile,
  type NodeStructuralWeightProfile,
  type ResolveEdgeEndpointColorsInput,
} from "./workbench/canvas/edgeStyling.ts";
export { clampExpandedCardBoxInWorld } from "./workbench/canvas/expandedCard.ts";
export {
  buildNodeDetailCardModel,
  resolveStructuredInspectorActions,
  collectNodeCardEntities,
  collectNodeCardRelations,
  formatCardDate,
  formatCardRelationPhrase,
  resolveCardWhatIfAction,
  resolveNodeDetailCardTier,
  type NodeDetailCardModel,
  type NodeDetailCardTier,
} from "./workbench/canvas/detailCard/detailCardModel.ts";
export {
  DETAIL_CARD_WIDTH,
  fitTextToWidth,
  interpolateDetailCardHeight,
  layoutNodeDetailCard,
  wrapTextToLines,
  type DetailCardLayout,
} from "./workbench/canvas/detailCard/detailCardLayout.ts";
export {
  drawNodeDetailCardContent,
  type DetailCardHitSink,
} from "./workbench/canvas/detailCard/detailCardRenderer.ts";
export { hitTestCardTooltip } from "./workbench/canvas/interaction/canvasHitTests.ts";
export { DETAIL_CARD_MIN_FONT_PX } from "./workbench/canvas/detailCard/detailCardTokens.ts";
export { setHeadlessTestSnapshot } from "./workbench/canvas/headlessSnapshot.ts";
export {
  compute3DNodeVisualOpacity,
  computeActiveSpotlightSet,
  computeNodeCanvasLayerRank,
  resolveActiveEntitySpotlightName,
  resolveActiveTerritorySpotlightId,
  resolveCanvasCursorStyle,
  resolveEntitySpotlightNodeIds,
  shouldExpandNodeDetailCard,
  type Node3DVisualOpacityInput,
  type NodeCanvasLayerRankInput,
} from "./workbench/canvas/nodeRenderModel.ts";
export {
  getNodeTemporalPulseState,
  stepNodeTemporalTransition,
} from "./workbench/canvas/nodeTemporal.ts";
export {
  getSandboxGroundBasis,
  projectSandbox3DPoint,
  unprojectSandboxScreenDeltaToGround,
} from "./workbench/canvas/sandboxProjection.ts";
export { computeTerritoryCornerPropAlpha } from "./workbench/canvas/sandboxProps3d.ts";
export {
  computeFitCameraTargetForBounds,
  computeSceneTargetWorldBounds,
  resolveSettledCanvasViewportMetrics,
  type SettledCanvasViewportMetrics,
  type WorldBoundsBox,
} from "./workbench/canvas/sceneBounds.ts";
export {
  applyCanvasNodeSelection,
  type CanvasNodeSelectionState,
} from "./workbench/canvas/selection.ts";
export {
  evaluateViewDimensionTransitionMetrics,
  stepViewDimensionTransition,
  VIEW_DIMENSION_TRANSITION_SEC,
  type ViewDimensionTransitionState,
} from "./workbench/canvas/viewDimension.ts";
export {
  applyPersistedCanvasViewportState,
  getCurrentSettledCanvasViewportState,
  getCurrentViewDimensionTransitionState,
  loadCanvasViewportStateFromStorage,
  saveCanvasViewportStateToStorage,
} from "./workbench/canvas/viewport.ts";
export {
  eventTargetsElement,
  hideCanvasHoverTooltip,
  hideSidebarHoverTooltip,
  markSidebarScrolling,
  resolveFileManagerIconSvg,
  resolveOpenTargetIconSvg,
  showCanvasHoverTooltip,
  showSidebarHoverTooltip,
  showToast,
} from "./workbench/core/dom.ts";
export {
  createInitialActionConfirmModalState,
  evaluateCanvasDocScopeItem,
  resolveActiveCanvasDocMatch,
  resolveOverviewCardHoverPlacement,
  stepActionConfirmModalState,
  stepBottomDockOpenState,
  stepProjectOverviewOpenState,
  toggleCanvasDocScope,
  type ActionConfirmModalAction,
  type ActionConfirmModalState,
  type ActionConfirmTone,
  type BottomDockOpenAction,
  type BottomDockOpenState,
  type BottomDockStepOptions,
  type OverviewCardHoverPlacement,
  type OverviewCardHoverPlacementInput,
  type ProjectOverviewOpenState,
} from "./workbench/core/hudModels.ts";
export {
  closeActionConfirmModal,
  confirmActionConfirmModal,
  openActionConfirmModal,
  requestUndoMutationWithConfirm,
  type ActionConfirmDialogSpec,
} from "./workbench/core/modals.ts";
export { I18N, resolveI18nText } from "./workbench/core/i18n.ts";
export {
  resolveDesktopOsPlatform,
  type DesktopOsPlatform,
} from "./workbench/core/windowChrome.ts";
export {
  areRevisionsEqual,
  computeSnapshotUiDigest,
  fetchSnapshotRevisions,
  isNativeTauriWindow,
  pollSnapshotIfChanged,
} from "./workbench/core/ipc.ts";
export { isVolumetric3DSceneActive };
export {
  isLayoutSpacingPreset,
  isVolumetric3DLayoutAlgo,
  isVolumetric3DViewPreset,
  LAYOUT_SPACING_PRESETS,
  normalizeSemanticLayoutAlgo,
  resolveCanvasSpaceMode,
  resolveEffectiveLayoutSolverAlgo,
  SEMANTIC_LAYOUT_ALGORITHMS,
  type ByokProjectPolicyId,
  type ByokScopeViewId,
  type CanvasDocScopeMode,
  type EdgeIntensityMode,
  type LayoutAlgorithmId,
  type RuntimeSnapshot,
  type SettingsModalTabId,
  type SidebarTabId,
  type TerritoryPaddingMode,
  type ViewPresetId,
  type WorkbenchRevisions,
} from "./workbench/core/types.ts";
export {
  applyBottomDockOpenState,
  collapseBottomDockFromHeader,
  handleBottomDockTabClick,
  isBottomDockHeldOpen,
  isBottomDockOutsideClickLocked,
  isTimelineDockHoldActive,
  setActiveBottomDockTab,
  setBottomDockPluginHeld,
  toggleBottomDockFromHeader,
} from "./workbench/dock/bottomDock.ts";
export { syncBottomDockTabSlider } from "./workbench/dock/dockTabSlider.ts";
export {
  computeTimelinePlayheadLeftPct,
  formatTimelineItemSummary,
  resolveTimelineTickIndexFromRatio,
} from "./workbench/dock/timeline.ts";
export { openCreateWhatIfModal, openWhatIfStepModal } from "./workbench/dock/whatIfModals.ts";
export {
  computeDrawerSegSliderStyle,
  stepRightDrawerState,
  stepRightDrawerToggleState,
  type DrawerSegButtonMetric,
  type RightDrawerExpandMode,
  type RightDrawerExpandOptions,
  type RightDrawerOpenAction,
  type RightDrawerOpenState,
} from "./workbench/drawer/drawerModel.ts";
export {
  closeMutationDiffInDrawer,
  openMutationDiffInDrawer,
} from "./workbench/drawer/mutationDiff.ts";
export {
  closeRightDrawer,
  expandRightDrawer,
  hideRightDrawerToggleTooltip,
  setCanvasDrawerState,
  setRightPanelView,
  setStageMode,
  showRightDrawerToggleTooltip,
  syncDrawerViewSegSlider,
  toggleRightDrawer,
} from "./workbench/drawer/rightDrawer.ts";
export {
  parseSourceCitationSpec,
  resolveNodeLinkedSources,
  type LinkedSourceChipSpec,
} from "./workbench/editor/citationModel.ts";
export { jumpToEditorLine, setSaveStatus } from "./workbench/editor/editorCore.ts";
export {
  closeSourceExtractConfirmPopover,
  copyBatchSourceExtractMcpPrompt,
  extractActiveSourceToCase,
  isSourceExtractConfirmPopoverOpen,
  openSourceCitation,
  resolveActiveSourceExtractionSelection,
  stepSourceExtractConfirmPopoverState,
  toggleSourceExtractConfirmPopover,
  type ActiveSourceExtractionSelection,
  type SourceExtractConfirmPopoverAction,
  type SourceExtractConfirmPopoverState,
  type ToggleSourceExtractPopoverOptions,
} from "./workbench/editor/sourceCitations.ts";
export { applyLanguage } from "./workbench/language.ts";
export {
  getLayoutSpacingProfile,
  resolveAdaptive2DEdgePorts,
  scaleLayoutStep2D,
  segmentIntersectsCardBox2D,
} from "./workbench/layout/layoutGeometry.ts";
export {
  type AdaptiveEdgePortPair2D,
  type PortSide2D,
  type ProjectSpatialLayoutResult,
  type TerritoryIntrinsicBounds,
  type TerritoryLayoutInfo,
} from "./workbench/layout/layoutTypes.ts";
export { computeProjectSpatialLayout } from "./workbench/layout/projectLayout.ts";
export {
  computeTerritoryChronologicalTimeBands,
  formatTimeBandRangeLabel,
  resolveNodeLayerAltitudeZ,
  type ChronologicalTimeBand,
} from "./workbench/layout/territoryNodeOffsets.ts";
export {
  getKeystavePluginHost,
  initKeystavePluginSystem,
} from "./workbench/pluginHostBootstrap.ts";
export {
  applyInspectionToCreateProjectModal,
  openCreateProjectModal,
  openOrCreateProjectFromPicker,
  openRelocateProjectModal,
  pickDirectoryForCreateProjectModal,
  resetCreateProjectModalState,
} from "./workbench/project/createProjectModal.ts";
export {
  buildProjectSummaryMarkdown,
  type ProjectSummarySnapshotInput,
} from "./workbench/project/projectExport.ts";
export {
  buildBrowserFallbackOpenTargets,
  formatOpenTargetCategoryHeading,
  formatOpenTargetDisplayName,
  formatOpenTargetMenuLabel,
  formatOpenTargetPrimaryLabel,
  formatOpenTargetPrimaryTitle,
  groupOpenTargets,
  isValidOpenTargetId,
  OPEN_TARGET_STORAGE_KEY,
  readPersistedOpenTargetId,
  resolveDefaultFileManagerTargetId,
  resolvePreferredOpenTarget,
  writePersistedOpenTargetId,
} from "./workbench/project/openTargetsModel.ts";
export type {
  OpenProjectTargetOutcome,
  OpenTargetCategory,
  OpenTargetDescriptor,
  OpenTargetId,
} from "./workbench/core/types.ts";
export {
  applyCreateProjectModeSelection,
  HUMANISTIC_PROJECT_MODES,
  switchCreateProjectThemeTab,
  type HumanisticProjectModePreset,
  type ProjectThemeTabId,
} from "./workbench/project/projectModes.ts";
export { renderSettingsPluginsManager } from "./workbench/settings/pluginManager.ts";
export {
  computeUpdateProgressPercent,
  createInitialAppUpdateState,
  formatUpdateByteProgress,
  formatVersionTag,
  sanitizeUpdaterErrorMessage,
  shouldShowRibbonUpdateDot,
  stepAppUpdateState,
  type AppUpdateAction,
  type AppUpdatePhase,
  type AppUpdateUiState,
  type HostAppUpdateStatus,
  type HostUpdateInstallEvent,
} from "./workbench/settings/appUpdateModel.ts";
export {
  buildNestedSourceTree,
  buildSidebarChronicleGroups,
  buildSidebarFileTreeGroups,
  buildTierFolderContextMenuItems,
  canMoveSourceEntryToDir,
  collectAncestorSourceDirs,
  computeExplorerRowIndentPx,
  createDefaultCollapsedSidebarFolders,
  DEFAULT_COLLAPSED_SIDEBAR_FOLDERS,
  evaluateSourceExtractionStatus,
  EXPLORER_CHEVRON_WIDTH_PX,
  EXPLORER_FOLDER_CHEVRON_GAP_PX,
  EXPLORER_INDENT_STEP_PX,
  EXPLORER_ROW_BASE_PAD_PX,
  extractDateFromSectionHeading,
  extractSectionHeadingByNodeIdFromMarkdown,
  extractVaultFileBasename,
  filterSidebarVaultFiles,
  flattenVisibleSourceTree,
  isSidebarDocsViewMode,
  isSidebarFolderFilter,
  isSidebarFolderTier,
  normalizeSourceSubdir,
  parentSourceSubdir,
  remapExpandedSourceSubdirsOnMove,
  resolveEffectiveNodeEventTime,
  resolveVaultFileFolderTier,
  SIDEBAR_FOLDER_TIERS,
  stepSidebarFolderFilter,
  toggleSidebarChronicleViewMode,
  toggleSidebarFolderCollapsed,
  toSourceRelDir,
  validateInlineTreeEntryName,
  type SidebarChronicleDateGroup,
  type SidebarChronicleItemView,
  type SidebarDocsViewMode,
  type SidebarFileTreeGroupView,
  type SidebarFileTreeItemView,
  type SidebarFolderFilter,
  type SidebarFolderTier,
  type SourceExtractionState,
  type SourceExtractionStatusInfo,
  type SourceFileNode,
  type SourceFolderNode,
  type SourceTreeNode,
  type TierFolderContextMenuItemSpec,
} from "./workbench/sidebar/fileTreeModel.ts";
export {
  autoExpandActiveSourceAncestors,
  buildSidebarExplorerRows,
  cancelInlineTreeEdit,
  closeTreeContextMenu,
  collapseAllExplorerFolders,
  isTreeContextMenuOpen,
  pinDocToAgentContext,
  startInlineTreeCreate,
  startInlineTreeRename,
  type SidebarExplorerRow,
} from "./workbench/sidebar/sidebarExplorer.ts";
export {
  setActiveSidebarTab,
  setSidebarHoverState,
  setSidebarPinnedState,
  setSidebarWidth,
  syncSidebarTreeStateForProject,
} from "./workbench/sidebar/leftSidebar.ts";
export {
  closeActiveCustomSelect,
  refreshAllCustomSelects,
} from "./workbench/toolbar/customSelect.ts";
export { getLayoutDisplayLabel } from "./workbench/toolbar/toolbarUi.ts";
export {
  applyViewPreset,
  applyViewSpaceMode,
  applyVisualTheme,
  cycleSpatialLayoutAlgorithm,
  cycleViewPresetOrMode,
  cycleVisualTheme,
  setLayoutSpacingPreset,
  setSpatialLayoutAlgorithm,
  VIEW_PRESET_CYCLE_ORDER,
  VIEW_SPACE_CYCLE_ORDER,
} from "./workbench/toolbar/viewControls.ts";
export {
  buildMcpClientSnippet,
  createInitialSystemTrayRuntimeState,
  resolveMcpWorkspaceVaultPath,
  stepSystemTrayRuntimeState,
  type SystemTrayRuntimeAction,
  type SystemTrayRuntimeUiState,
} from "./workbench/tray/trayModel.ts";
export { computeHorizontalWheelTranslation } from "./workbench/workspaceSync.ts";

export {
  applySwimlaneDragDelta,
  computeMarkdownLineDiff,
  computeNodeBranchFocusProfile,
  computeWhatIfSwimlaneOffsets,
  createInitialWhatIfConfirmPopoverState,
  filterAndOverlayCounterfactualScene,
  resolveCounterfactualStepRelation,
  resolveMutationBeforeAfterMarkdown,
  resolveWhatIfBranchesByPivot,
  resolveWhatIfBranchVisualToken,
  shouldShowNodeInBranchView,
  stepWhatIfConfirmPopoverState,
  stepWhatIfViewState,
  WHAT_IF_BRANCH_PALETTES,
  type BranchFocusContext,
  type CounterfactualSceneEdgeProbe,
  type CounterfactualSceneNodeProbe,
  type CounterfactualStatusOverride,
  type FilteredCounterfactualSceneResult,
  type NodeBranchFocusProfile,
  type SwimlaneDragSnapshot,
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
export {
  CANVAS_VIEW_STORAGE_KEY,
  activateBuiltinCanvasView,
  activateCanvasView,
  buildCanvasViewState,
  buildCanvasViewTokens,
  listAvailableCanvasViewsForAgent,
  loadPersistedCanvasViewsFromStorage,
  notifyCanvasViewHostChange,
  resetCanvasViewHostForTest,
  restoreCanvasViewForProject,
  syncCanvasViewsWithHost,
} from "./workbench/canvasView/viewHost.ts";

installWorkbenchHooks({
  onSnapshotApplied: (data, command) => {
    applySnapshotToWorkspace(data, command);
    maybeAutoOpenFirstRunOnboarding(data);
    renderFirstRunOnboardingUi();
  },
  syncWorkspaceUi,
  renderAgentPanel,
  renderAgentContextBar,
  syncCanvasViewState: notifyCanvasViewHostChange,
  runAgentNavigation: navigateForAgent,
  extractSourceViaAgent: runSourceExtractionViaAgent,
  extractBatchSourcesViaAgent: runBatchSourceExtractionViaAgent,
  openNodeInspector: openNodeInspectorModal,
  discussNodesWithAgent,
  openFirstRunOnboarding,
  dismissFirstRunOnboarding,
  renderFirstRunOnboardingUi,
  closeHostPopups: () => {
    if (typeof document === "undefined") return;
    closeActiveCustomSelect();
    closeTreeContextMenu();
    closeOpenTargetMenu();
    closeAgentConversationMenu();
    closeTimelineMoreMenu();
    closeWhatIfConfirmPopover("dismiss");
    closeSourceExtractConfirmPopover("close");
    closeAgentQuickConfirmPopover("close");
  },
});

// Boot runs once the static `index.html` DOM exists. Keep the order: it is the order in which
// panels initialize and listeners register (several share `document` / `window` events).
function bootWorkbench(): void {
  wireWindowChrome();
  restorePersistedAppZoom();
  restorePersistedHudState();
  mountPanels();
  wireHudControls();
  startWorkbench();
}

function restorePersistedHudState(): void {
  registerPiWebUiCustomElements();
  loadCustomNodePositionsFromStorage();
  loadCanvasViewportStateFromStorage();
  loadPersistedCanvasViewsFromStorage();
  loadEntityAvatarsFromStorage();
  let lastAvatarStoreVersion = entityAvatarStore.getState().version;
  entityAvatarStore.subscribe((state) => {
    if (state.version === lastAvatarStoreVersion) return;
    lastAvatarStoreVersion = state.version;
    if (!wb.SNAP) return;
    if (wb.SNAP.entity_names && wb.SNAP.entity_names.length > 0) {
      prewarmProjectEntityAvatars(wb.SNAP.active_project_id, wb.SNAP.entity_names);
    }
    renderAgentChatFeed();
    notifyCanvasViewHostChange({ skipGraphHash: true });
  });
  loadSidebarStateFromStorage();
  setActiveSidebarTab(wb.activeSidebarTab, false);
  window.addEventListener("beforeunload", () => {
    saveCanvasViewportStateToStorage();
    void wb.pluginHost?.flushPersistence();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      saveCanvasViewportStateToStorage();
      void wb.pluginHost?.flushPersistence();
    }
  });
}

function mountPanels(): void {
  // React-owned panels first, committed synchronously, so they exist before the legacy panels mount
  // and before `wireHudControls()` registers listeners.
  hooks.mountHudRoot();

  const cmMount = document.getElementById("cm6-editor-host");
  if (cmMount) {
    initCodeMirrorEditor(cmMount, "# Loading Keystave Project...\n");
  }

  initPureDocumentDrawerInteractions();
  initLeftSidebarAndRibbonInteractions();
  initSidebarExplorerInteractions();
  initCustomSelectsAndMenuHoverTransitions();
  initSystemTrayAndLightweightInteractions();
  initKeystavePluginSystem();
  loadRightDrawerStateFromStorage();

  // A narrower window can shrink the cap below the dragged width; the preference itself is kept.
  window.addEventListener("resize", () => {
    syncCanvasDrawerWidth();
  });
}

function wireHudControls(): void {
  wireSettingsModal();
  wireAppUpdater();
  wireToolbarControls();
  wireCreateProjectModal();
  wireProjectTopbarActions();
  wireCanvasDocScopeToggle();
  wireProjectOverviewToggle();
  wireCanvasControls();
  wireCanvasToolbarFit();
  wireMutationDiffControls();
  wireWhatIfDockControls();
  wireModalBackdrops();
  wireCreateDocModal();
  wireOpenCmdKButton();
  initAgentPanelInteractions();
  wireFirstRunOnboarding({
    onSwitchLanguage: applyLanguage,
    onOpenCreateProject: openCreateProjectModal,
    onOpenFullByokSettings: () => openSettingsModalAtTab("byok"),
  });
  wireBottomDock();
  wireSidebarScrolling();
  wireOutsideClickDismissal();
  setActiveBottomDockTab(wb.activeBottomDockTab);
  wireTimelineControls();
  wireGlobalShortcuts();
  wireHudTooltips({
    onAction: async (action) => {
      if (action.kind === "open_source") {
        await openSourceCitation(action.rawRef, action.originNodeId);
        return;
      }
      if (action.kind === "open_doc") {
        await callIpc("open_markdown_file", { rel_path: action.relPath });
        expandRightDrawer({ view: "doc" });
        if (action.lineNumber && action.lineNumber > 0) {
          jumpToEditorLine(action.lineNumber, action.nodeId, true);
        }
        const vf = wb.SNAP?.vault_files.find((f) => f.rel_path === action.relPath);
        if (vf && vf.kind !== "source") {
          revealOnCanvas({ kind: "territory", caseId: vf.id });
        }
      }
    },
  });
  initCanvasPerfHudAndScenarios();
}

export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const HOST_EVENT_FALLBACK_POLL_MS = 15_000;

let hostRevisionFallbackPollTimer: ReturnType<typeof setInterval> | null = null;

function startWorkbench(): void {
  applyLanguage("zh");
  startDioramaAndBoardLoop();
  void callIpc("snapshot_state", {});
  const scheduleFallbackPoll = (intervalMs: number) => {
    if (hostRevisionFallbackPollTimer !== null) {
      clearInterval(hostRevisionFallbackPollTimer);
    }
    hostRevisionFallbackPollTimer = setInterval(() => {
      if (!wb.saveDebounceTimer && !wb.timelinePlaying) {
        void pollSnapshotIfChanged();
      }
    }, intervalMs);
  };
  scheduleFallbackPoll(DEFAULT_POLL_INTERVAL_MS);
  void listenHostRevisionsChanged((revisions) => {
    if (!wb.saveDebounceTimer && !wb.timelinePlaying) {
      void syncSnapshotOnHostRevisions(revisions);
    }
  }).then((unlisten) => {
    if (unlisten) {
      scheduleFallbackPoll(HOST_EVENT_FALLBACK_POLL_MS);
    }
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", bootWorkbench);
}
