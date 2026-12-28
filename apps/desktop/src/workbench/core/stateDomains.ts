// Domain partition and live proxy views for `WorkbenchState` (`workbench/core/state.ts`).
// Intentionally imports no sibling workbench modules so the TS import graph stays strictly acyclic.

export type WorkbenchDomainName = "host" | "editor" | "canvasFrame" | "hudUi" | "agent";

export const WORKBENCH_STATE_DOMAIN_KEYS = {
  host: [
    "SNAP",
    "lastSyncedRevisions",
    "pluginHost",
    "pluginSpotlightSet",
    "systemTrayUiState",
    "openTargets",
    "openTargetsProjectRoot",
    "openTargetsMenuOpen",
    "pendingProjectDirectoryInspection",
    "pendingRelocateProjectId",
    "createProjFieldsManuallyEdited",
  ],
  editor: [
    "editorView",
    "pendingCanvasEditorJump",
    "isApplyingRemoteDoc",
    "lastLoadedFullContent",
    "currentRawFrontmatterBlock",
    "currentFrontmatterLineCount",
    "saveDebounceTimer",
    "activeDiffMutationId",
    "fileContentByRelPathCache",
    "sourceReturnBreadcrumb",
    "jumpReturnStack",
    "pendingCreateDocParentDir",
  ],
  canvasFrame: [
    "timelinePoints",
    "timelinePlaying",
    "timelinePlaybackSpeed",
    "timelineZoom",
    "timelinePanRatio",
    "timelineKeyframesOnly",
    "timelineFollowCamera",
    "timelineMoreMenuOpen",
    "timelineHoveredIdx",
    "timelineViewportProjectId",
    "pendingScrubberTimestamp",
    "lastFrameDt",
    "nodeTemporalStateMap",
    "activeViewMode",
    "activeViewPreset",
    "lastTabletopViewPreset",
    "lastVolumetricViewPreset",
    "modeMorph",
    "viewDimTransitionState",
    "dimensionMorphPlan",
    "dimensionMorphFrame",
    "canvasScope",
    "lastActiveCanvasDocRelPath",
    "activeLayoutAlgo",
    "activeEdgeIntensity",
    "activeTerritoryPadding",
    "hasPendingLayoutLerp",
    "customNodePosMap",
    "customTerritoryOffsetMap",
    "cameraMotionEnergy",
    "cameraIsMoving",
    "cameraTimelineLeadSec",
    "cameraTimelineOmegaScale",
    "focusedNodeKey",
    "focusedChainMode",
    "selectedNodeIds",
    "pinnedDetailNodeIds",
    "hoveredNodeId",
    "hoveredTerritoryId",
    "hoveredTerritoryHeaderId",
    "hoveredEntityName",
    "hoveredSwimlaneHeaderKey",
    "activelyDraggedSwimlaneKey",
    "hoveredSourceChipKey",
    "hoveredWhatIfChipKey",
    "hoveredPluginChipKey",
    "hoveredCardRelationKey",
    "hoveredCardEntityChipKey",
    "hoveredCardTooltipKey",
    "hoveredEdgeBundleKey",
    "nodeHoverLiftMap",
    "nodeSpotlightMixMap",
    "nodeEmphasisMixMap",
    "nodeLightMix3DMap",
    "nodeInfoExpandMap",
    "nodeInspectMixMap",
    "edgeHighlightMixMap",
    "edgeParticleMixMap",
    "edgeLightMix3DMap",
    "territoryFocusAlphaMap",
    "territoryHeaderHoverMixMap",
    "volumetricCaptionVisibilityMap",
    "volumetricCaptionLiftMap",
    "panX",
    "panY",
    "targetPanX",
    "targetPanY",
    "panVelX",
    "panVelY",
    "zoomBoundsByScene",
    "zoom",
    "targetZoom",
    "logZoomVelocity",
    "zoomAnchorScreenX",
    "zoomAnchorScreenY",
    "zoomPivotAroundCursor",
    "isCameraResettingOrbit",
    "orbitPivotLock",
    "cameraYaw",
    "targetCameraYaw",
    "cameraPitch",
    "targetCameraPitch",
    "persistedProjectViewportMap",
    "lastRestoredViewportProjectId",
    "activeCanvasViewId",
    "pendingCanvasViewId",
    "lastRestoredCanvasViewProjectId",
    "persistedProjectCanvasViewMap",
    "pendingPersistedPluginLayoutAlgo",
    "renderedNodeHitBoxes",
    "renderedSourceChipHitBoxes",
    "renderedWhatIfChipHitBoxes",
    "renderedPluginChipHitBoxes",
    "renderedCardRelationHitBoxes",
    "renderedCardEntityHitBoxes",
    "renderedCardTooltipHitBoxes",
    "renderedEdgeBundleBadgeHitBoxes",
    "renderedSwimlaneHeaderHitBoxes",
    "renderedTerritoryHitBoxes",
    "canonicalSpatialLayoutCache",
    "lastSettledSpatialLayoutByMode",
    "pendingWorkerLayoutKey",
    "layoutSolveGeneration",
    "edgeSplineControlCache3D",
    "edgeSplineSolveCache3D",
    "edgeSplineControlCache2D",
    "edgeSplineSolveCache2D",
    "themeTransitionFrom",
    "themeTransitionMix",
    "activeSandboxLookAtX",
    "activeSandboxLookAtY",
    "activeSandboxLookAtZ",
    "targetSandboxLookAtZ",
    "targetSandboxSceneReach3D",
    "activeSandboxSceneReach3D",
    "sandboxSceneReachProjectId",
    "volumetric3DMix",
    "activeSandboxCameraRig",
    "drawerTransitionHoldUntilMs",
    "canvasRectNeedsSync",
  ],
  hudUi: [
    "currentLang",
    "activeStageMode",
    "canvasDrawerState",
    "rightDrawerState",
    "rightDrawerHoverCloseTimer",
    "suppressRightDrawerHoverUntilLeave",
    "canvasDrawerWidth",
    "sidebarPinnedOpen",
    "sidebarHoverOpen",
    "sidebarWidth",
    "activeSidebarTab",
    "activeSidebarFolderFilter",
    "activeSidebarDocsViewMode",
    "collapsedSidebarFolders",
    "expandedSourceSubdirs",
    "sidebarTreeStateByProject",
    "activeSidebarTreeProjectId",
    "treeInlineEdit",
    "bottomDockOpenState",
    "bottomDockPluginHeld",
    "bottomDockPluginOutsideLock",
    "suppressBottomDockHoverUntilLeave",
    "bottomDockHoverCloseTimer",
    "activeBottomDockTab",
    "showAllWhatIfBranches",
    "hoveredWhatIfBranchId",
    "whatIfConfirmPopoverState",
    "actionConfirmModalState",
    "actionConfirmPendingCallback",
    "activeSettingsTab",
    "activeByokScopeTab",
    "activeProjectByokPolicy",
    "editingByokEnabled",
    "editingByokModels",
    "editingActiveModel",
    "byokRemoteModels",
    "byokCatalog",
  ],
  agent: [
    "rightPanelView",
    "agentEnvProbe",
    "agentEnvProbeProjectRoot",
    "selectedOnboardingSources",
    "agentChatHistory",
    "agentFollowCanvas",
    "agentLockedNodeId",
    "agentPinnedContext",
    "agentDismissedContext",
    "agentIntentOverride",
    "agentFeedVersion",
    "agentFeedSignature",
    "agentContextSignature",
    "agentUnreadActivity",
    "agentPopoverItems",
    "autoFollowExternalAgent",
    "lastKnownMutationId",
  ],
} as const satisfies Record<WorkbenchDomainName, readonly string[]>;

/**
 * Builds an enumerable live projection view over `target` restricted to `keys`.
 * Reads and writes delegate directly to `target[key]` with zero state duplication.
 */
export function createDomainView<T extends object, const K extends readonly (keyof T)[]>(
  target: T,
  keys: K,
): Pick<T, K[number]> {
  const view = {} as Pick<T, K[number]>;
  for (const key of keys) {
    Object.defineProperty(view, key, {
      enumerable: true,
      configurable: true,
      get() {
        return target[key];
      },
      set(value: T[K[number]]) {
        target[key] = value;
      },
    });
  }
  return view;
}

export interface CanvasFrameHoverSlice {
  hoveredNodeId: string | null;
  hoveredTerritoryId: string | null;
  hoveredTerritoryHeaderId: string | null;
  hoveredEntityName: string | null;
  hoveredSwimlaneHeaderKey: string | null;
  hoveredSourceChipKey: string | null;
  hoveredWhatIfChipKey: string | null;
  hoveredPluginChipKey: string | null;
  hoveredCardRelationKey: string | null;
  hoveredCardEntityChipKey: string | null;
  hoveredCardTooltipKey: string | null;
  hoveredEdgeBundleKey: string | null;
}

/** Clears transient canvas pointer hover targets (accepts either `wb` or `wb.canvasFrame`). */
export function resetCanvasFrameHoverState(slice: CanvasFrameHoverSlice): void {
  slice.hoveredNodeId = null;
  slice.hoveredTerritoryId = null;
  slice.hoveredTerritoryHeaderId = null;
  slice.hoveredEntityName = null;
  slice.hoveredSwimlaneHeaderKey = null;
  slice.hoveredSourceChipKey = null;
  slice.hoveredWhatIfChipKey = null;
  slice.hoveredPluginChipKey = null;
  slice.hoveredCardRelationKey = null;
  slice.hoveredCardEntityChipKey = null;
  slice.hoveredCardTooltipKey = null;
  slice.hoveredEdgeBundleKey = null;
}

export interface EditorDocumentSlice {
  isApplyingRemoteDoc: boolean;
  lastLoadedFullContent: string;
  currentRawFrontmatterBlock: string;
  currentFrontmatterLineCount: number;
  activeDiffMutationId: string | null;
  sourceReturnBreadcrumb: {
    caseRelPath: string;
    caseId: string;
    nodeId: string;
    lineNumber: number;
  } | null;
}

/** Resets document-tracking state on project switch or empty workspace (accepts `wb` or `wb.editor`). */
export function resetEditorDocumentState(slice: EditorDocumentSlice): void {
  slice.isApplyingRemoteDoc = false;
  slice.lastLoadedFullContent = "";
  slice.currentRawFrontmatterBlock = "";
  slice.currentFrontmatterLineCount = 0;
  slice.activeDiffMutationId = null;
  slice.sourceReturnBreadcrumb = null;
}
