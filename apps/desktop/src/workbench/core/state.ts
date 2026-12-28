// The workbench's shared mutable state. Every `let` (and mutable Map/Set) that more than one
// module reads or writes lives here as a field of `wb`; module-private state stays in its module.
import type { EditorView } from "@codemirror/view";
import { KeystaveCameraRig3D } from "../../cameraRig3d.ts";
import { createInitialWhatIfConfirmPopoverState, type WhatIfConfirmPopoverState } from "../../diffAndWhatIf.ts";
import type { KeystavePluginHost } from "../../pluginSystem.ts";
import { readMcpFollowPreference } from "./mcpFollowPreference.ts";
import type { ProjectScope } from "./projectScope.ts";
import {
  WORKBENCH_STATE_DOMAIN_KEYS,
  createDomainView,
  resetCanvasFrameHoverState,
  resetEditorDocumentState,
  type WorkbenchDomainName,
} from "./stateDomains.ts";
import type {
  AgentChatMessage,
  AgentContextItem,
  AgentIntent,
  AgentPopoverItem,
  RightPanelView,
} from "../agent/agentTypes.ts";
import type {
  CanvasViewportPersistedState,
  WorldBoundsBox,
  EdgeArchState3D,
  EdgeSplineOffsets2D,
  EdgeSplineSolveMemo2D,
  EdgeSplineSolveMemo3D,
  NodeTemporalTransitionState,
  WorldCardEntityHitBox,
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldEdgeBundleBadgeHitBox,
  WorldNodeHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "../canvas/canvasTypes.ts";
import { selectionNodeId } from "../canvas/nodeIdentity.ts";
import type { DimensionMorphPlan } from "../canvas/dimensionMorph.ts";
import { DEFAULT_CANVAS_THEME_ID } from "../canvas/theme/themeRegistry.ts";
import { evaluateViewDimensionTransitionMetrics, type ViewDimensionTransitionState } from "../canvas/viewDimension.ts";
import { DRAWER_DEFAULT_WIDTH, type RightDrawerOpenState } from "../drawer/drawerModel.ts";
import { SpatialLayoutCache } from "../layout/layoutCache.ts";
import type { CanonicalSpatialLayoutCacheEntry } from "../layout/layoutTypes.ts";
import {
  createDefaultCollapsedSidebarFolders,
  type SidebarDocsViewMode,
  type SidebarFolderFilter,
  type SidebarFolderTier,
} from "../sidebar/fileTreeModel.ts";
import { createInitialSystemTrayRuntimeState, type SystemTrayRuntimeUiState } from "../tray/trayModel.ts";
import {
  createInitialActionConfirmModalState,
  SIDEBAR_DEFAULT_WIDTH,
  type ActionConfirmModalState,
  type BottomDockOpenState,
} from "./hudModels.ts";
import {
  isVolumetric3DViewPreset,
  resolveEffectiveLayoutSolverAlgo,
  type AgentEnvironmentProbe,
  type ByokCatalogModel,
  type ByokProjectPolicyId,
  type ByokScopeViewId,
  type CanvasDocScopeMode,
  type EdgeIntensityMode,
  type LangCode,
  type LayoutAlgorithmId,
  type OpenTargetDescriptor,
  type ProjectDirectoryInspection,
  type RuntimeSnapshot,
  type SettingsModalTabId,
  type SidebarTabId,
  type TerritoryPaddingMode,
  type TimelineKeyframePoint,
  type ViewPresetId,
  type WorkbenchRevisions,
} from "./types.ts";

export class WorkbenchState {
  currentLang: LangCode = "zh";

  SNAP: RuntimeSnapshot | null = null;
  lastSyncedRevisions: WorkbenchRevisions | null = null;
  editorView: EditorView | null = null;
  pendingCanvasEditorJump: {
    doc: EditorView["state"]["doc"];
    scope: import("./projectScope.ts").ProjectScope;
    path: string;
    nodeId: string;
    line: number;
  } | null = null;
  isApplyingRemoteDoc = false;
  lastLoadedFullContent = "";
  currentRawFrontmatterBlock = "";
  currentFrontmatterLineCount = 0;
  saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  activeStageMode: "canvas" | "preview" = "preview";
  canvasDrawerState: "closed" | "expanded" = "expanded";
  rightDrawerState: RightDrawerOpenState = {
    stageMode: "preview",
    drawerState: "expanded",
    isOpen: true,
    expandMode: "temporary",
    lastExpandMode: "temporary",
    hoverOpen: false,
    hoverClickedInside: false,
  };
  rightDrawerHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  suppressRightDrawerHoverUntilLeave = false;
  canvasDrawerWidth = DRAWER_DEFAULT_WIDTH;
  pluginHost: KeystavePluginHost | null = null;
  pluginSpotlightSet: Set<string> | null = null;
  sidebarPinnedOpen = true;
  sidebarHoverOpen = false;
  sidebarWidth = SIDEBAR_DEFAULT_WIDTH;
  activeSidebarTab: SidebarTabId = "docs";
  activeSidebarFolderFilter: SidebarFolderFilter = "all";
  activeSidebarDocsViewMode: SidebarDocsViewMode = "files";
  collapsedSidebarFolders = createDefaultCollapsedSidebarFolders();
  expandedSourceSubdirs = new Set<string>();
  sidebarTreeStateByProject = new Map<
    string,
    { collapsedFolders: Set<SidebarFolderTier>; expandedSourceSubdirs: Set<string> }
  >();
  activeSidebarTreeProjectId = "";
  treeInlineEdit: {
    scope: ProjectScope;
    mode: "new_note" | "new_folder" | "rename";
    parentDir: string;
    targetRelPath?: string;
    isFolder?: boolean;
    initialValue: string;
  } | null = null;
  pendingCreateDocParentDir = "";
  pendingProjectDirectoryInspection: ProjectDirectoryInspection | null = null;
  pendingRelocateProjectId: string | null = null;

  // ── Authoritative Zero-Gradient Chronograph Timeline State & Smooth Temporal Morph ──
  timelinePoints: TimelineKeyframePoint[] = [];
  timelinePlaying = false;
  timelinePlaybackSpeed = 1.0;
  timelineZoom = 1.0;
  timelinePanRatio = 0.0;
  timelineKeyframesOnly = false;
  timelineFollowCamera = false;
  timelineMoreMenuOpen = false;
  timelineHoveredIdx = -1;
  timelineViewportProjectId: string | null = null;
  /** Latest optimistic scrubber timestamp while a coalesced `set_scrubber_timestamp` IPC is in flight. */
  pendingScrubberTimestamp: string | null | undefined = undefined;
  lastFrameDt = 1 / 60;

  nodeTemporalStateMap = new Map<string, NodeTemporalTransitionState>();

  // ── 3D Isometric Low-Poly Sandbox vs. 2D Workflow UX + Unified View Presets & 2D <-> 3D Morph ──
  activeViewMode: "2d" | "3d" = "3d";
  activeViewPreset: ViewPresetId = "3d_iso";
  lastTabletopViewPreset: ViewPresetId = "3d_iso";
  lastVolumetricViewPreset: ViewPresetId = "3d_space_iso";
  modeMorph = 1.0;

  viewDimTransitionState: ViewDimensionTransitionState =
    evaluateViewDimensionTransitionMetrics("3d", "3d", 1.0);
  /** Geometry of the running 2D <-> 3D morph; kept across a mid-flight reversal. */
  dimensionMorphPlan: DimensionMorphPlan | null = null;
  /** Set by the frame loop only while it renders the 3D layer of a morph. */
  dimensionMorphFrame: { planNodePositions: DimensionMorphPlan["planNodePositions"]; mix: number } | null =
    null;
  canvasScope: CanvasDocScopeMode = "project";
  /** Last active non-source canvas doc (`cases/` or `principles/`) so opening `sources/` preserves `"file"` scope anchor. */
  lastActiveCanvasDocRelPath: string | null = null;

  bottomDockOpenState: BottomDockOpenState = {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
  };
  bottomDockPluginHeld = false;
  bottomDockPluginOutsideLock = false;
  suppressBottomDockHoverUntilLeave = false;
  bottomDockHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  activeBottomDockTab = "timeline";

  // ── Multi-Layout Algorithm, Edge/Particle Anti-Fatigue Mode, & Node/Territory Spacing Preset ──
  activeLayoutAlgo: LayoutAlgorithmId = "dag_layered";
  activeEdgeIntensity: EdgeIntensityMode = "focus_reactive";
  activeTerritoryPadding: TerritoryPaddingMode = "standard";
  /** True while any node or territory lerp is still settling toward a new layout/spacing target. */
  hasPendingLayoutLerp = false;
  customNodePosMap = new Map<string, { wx: number; wy: number; wz?: number }>();
  customTerritoryOffsetMap = new Map<string, { dx: number; dy: number; dz?: number }>();

  // Camera-motion energy [0.0 .. 1.0] for 3D camera-reactive edge & particle reveal/fade micro-animation
  cameraMotionEnergy = 0.0;
  cameraIsMoving = false;
  /** Active timeline camera-follow glide window (seconds) for smooth camera-first framing (`ω = 7.4 / 8.4 * cameraTimelineOmegaScale`). */
  cameraTimelineLeadSec = 0.0;
  /** Speed-coupled spring frequency multiplier (`1 / paceFactor`) during `cameraTimelineLeadSec`. */
  cameraTimelineOmegaScale = 1.0;

  // ── Item 5: Single-Node Selection vs Shift+Click Multi-Selection & Detail Card Pinning ──
  // - Hovering (`hoveredNodeId`) floats & previews that single node's expanded detail card; moving the pointer away
  //   automatically closes the detail card unless the node was pinned via `Shift + Click`.
  // - Normal Click (`!shiftKey`) selects ONLY that single node (`selectedNodeIds = {id}`) and its direct incident
  //   edges/particles without permanently pinning the expanded detail card after hover leaves (`pinnedDetailNodeIds = {}`).
  // - `Shift + Click` (`shiftKey`) performs Multi-Selection (`多选`): adds/toggles the clicked node in `selectedNodeIds`
  //   AND pins all selected nodes' expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
  // Selection, pins and hover carry canvas keys. Editor and agent code read
  // and write document IDs via focusedNodeId, backed by the same focus key.
  focusedNodeKey: string | null = null;
  get focusedNodeId(): string | null {
    return this.focusedNodeKey ? selectionNodeId(this.focusedNodeKey) : null;
  }
  set focusedNodeId(id: string | null) {
    this.focusedNodeKey = id;
  }
  focusedChainMode = false;
  selectedNodeIds = new Set<string>();
  pinnedDetailNodeIds = new Set<string>();
  hoveredNodeId: string | null = null;
  hoveredTerritoryId: string | null = null;
  hoveredTerritoryHeaderId: string | null = null;
  hoveredEntityName: string | null = null;
  hoveredSwimlaneHeaderKey: string | null = null;
  activelyDraggedSwimlaneKey: string | null = null;
  hoveredSourceChipKey: string | null = null;
  hoveredWhatIfChipKey: string | null = null;
  hoveredPluginChipKey: string | null = null;
  hoveredCardRelationKey: string | null = null;
  hoveredCardEntityChipKey: string | null = null;
  hoveredCardTooltipKey: string | null = null;
  hoveredEdgeBundleKey: string | null = null;
  nodeHoverLiftMap = new Map<string, number>();
  nodeSpotlightMixMap = new Map<string, number>();
  nodeEmphasisMixMap = new Map<string, number>();
  // 3D retains a single mutable pair per branch-qualified key across layout changes.
  nodeLightMix3DMap = new Map<string, { spotMix: number; emphMix: number }>();
  nodeInfoExpandMap = new Map<string, number>();
  // Peek -> inspect detail-card tier mix (`resolveNodeDetailCardTier`), same keys as `nodeInfoExpandMap`
  nodeInspectMixMap = new Map<string, number>();
  edgeHighlightMixMap = new Map<string, number>();
  edgeParticleMixMap = new Map<string, number>();
  edgeLightMix3DMap = new Map<string, { highlight?: number; particle?: number }>();
  territoryFocusAlphaMap = new Map<string, number>();
  territoryHeaderHoverMixMap = new Map<string, number>();
  volumetricCaptionVisibilityMap = new Map<string, number>();
  volumetricCaptionLiftMap = new Map<string, number>();

  // Critically damped spring camera state + 2.5D/3D Sandbox Orbit Yaw / Pitch
  panX = 54;
  panY = 38;
  targetPanX = 54;
  targetPanY = 38;
  panVelX = 0;
  panVelY = 0;
  /** One projected project extent per live scene. A resize needs only the cached span. */
  zoomBoundsByScene = new WeakMap<RuntimeSnapshot["scene"], { key: string; bounds: WorldBoundsBox }>();
  zoom = 0.92;
  targetZoom = 0.92;
  logZoomVelocity = 0;
  zoomAnchorScreenX = 640;
  zoomAnchorScreenY = 400;
  zoomPivotAroundCursor = true;
  isCameraResettingOrbit = false;
  orbitPivotLock: {
    wx: number;
    wy: number;
    wz: number;
    anchorScreenX: number;
    anchorScreenY: number;
  } | null = null;

  cameraYaw = -0.14;
  targetCameraYaw = -0.14;
  cameraPitch = 0.72;
  targetCameraPitch = 0.72;

  persistedProjectViewportMap = new Map<string, CanvasViewportPersistedState>();
  lastRestoredViewportProjectId: string | null = null;

  activeCanvasViewId = "builtin";
  pendingCanvasViewId: string | null = null;
  lastRestoredCanvasViewProjectId: string | null = null;
  persistedProjectCanvasViewMap = new Map<string, string>();

  pendingPersistedPluginLayoutAlgo: string | null = null;

  renderedNodeHitBoxes: WorldNodeHitBox[] = [];
  renderedSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  renderedWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  renderedPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  renderedCardRelationHitBoxes: WorldCardRelationHitBox[] = [];
  renderedCardEntityHitBoxes: WorldCardEntityHitBox[] = [];
  renderedCardTooltipHitBoxes: WorldCardTooltipHitBox[] = [];
  renderedEdgeBundleBadgeHitBoxes: WorldEdgeBundleBadgeHitBox[] = [];
  renderedSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  renderedTerritoryHitBoxes: WorldTerritoryHitBox[] = [];

  systemTrayUiState: SystemTrayRuntimeUiState = createInitialSystemTrayRuntimeState();

  sourceReturnBreadcrumb: {
    branchId?: string;
    branchGeneration?: string;
    caseRelPath: string;
    caseId: string;
    nodeId: string;
    lineNumber: number;
  } | null = null;

  jumpReturnStack: Array<{
    label: string;
    caseId: string;
    fileRelPath: string;
    nodeId: string | null;
    lineNumber: number;
    branchId: string;
    branchGeneration?: string;
    originViewId?: string;
    canvasScope?: CanvasDocScopeMode;
    panX: number;
    panY: number;
    zoom: number;
  }> = [];

  // ── Mutation History Diff View in Right Document Drawer & Bottom Dock What-If Sandbox ──
  activeDiffMutationId: string | null = null;
  fileContentByRelPathCache = new Map<string, string>();
  showAllWhatIfBranches = false;
  hoveredWhatIfBranchId: string | null = null;
  whatIfConfirmPopoverState: WhatIfConfirmPopoverState & { scope?: ProjectScope; submitting?: boolean } =
    createInitialWhatIfConfirmPopoverState();
  actionConfirmModalState: ActionConfirmModalState = createInitialActionConfirmModalState();
  actionConfirmPendingCallback: (() => void | Promise<void>) | null = null;

  rightPanelView: RightPanelView = "agent";
  agentEnvProbe: AgentEnvironmentProbe | null = null;
  agentEnvProbeProjectRoot: string | null = null;
  selectedOnboardingSources = new Set<string>();
  agentChatHistory: AgentChatMessage[] = [];
  agentFollowCanvas = true;
  agentLockedNodeId: string | null = null;
  agentPinnedContext: AgentContextItem[] = [];
  agentDismissedContext = new Set<string>();
  agentIntentOverride: AgentIntent | null = null;
  agentFeedVersion = 0;
  agentFeedSignature = "";
  agentContextSignature = "";
  agentUnreadActivity = 0;
  agentPopoverItems: AgentPopoverItem[] = [];
  autoFollowExternalAgent = readMcpFollowPreference();
  lastKnownMutationId: string | null = null;

  activeSettingsTab: SettingsModalTabId = "workspace";
  activeByokScopeTab: ByokScopeViewId = "global";
  activeProjectByokPolicy: ByokProjectPolicyId = "inherit";
  editingByokEnabled = false;
  editingByokModels: string[] = [];
  editingActiveModel = "";
  /** Models the settings form's provider listed (`byok_list_models`), keyed by `byokDraftKey`. */
  byokRemoteModels: { key: string; models: string[] } | null = null;
  /** The models.dev catalog for the form's provider (`byok_catalog_models`), keyed by `byokCatalogKey`. */
  byokCatalog: { key: string; providerName: string; models: ByokCatalogModel[] } | null = null;

  canonicalSpatialLayoutCache = new SpatialLayoutCache();
  /** Last settled spatial layout per `${projectId}::${mode}`, kept on screen while a Worker cold layout solve is in flight (`T3.2`). */
  lastSettledSpatialLayoutByMode = new Map<string, CanonicalSpatialLayoutCacheEntry>();
  /** Cache key of the cold layout solve currently running in the background Worker (`T3.2`), or `null`. */
  pendingWorkerLayoutKey: string | null = null;
  /** Monotonic counter bumped when a background Worker layout/routing solve completes (`T3.2`/`T3.3`). */
  layoutSolveGeneration = 0;

  edgeSplineControlCache3D = new Map<string, EdgeArchState3D>();

  edgeSplineSolveCache3D = new Map<string, EdgeSplineSolveMemo3D>();

  edgeSplineControlCache2D = new Map<string, EdgeSplineOffsets2D>();

  edgeSplineSolveCache2D = new Map<string, EdgeSplineSolveMemo2D>();

  themeTransitionFrom = DEFAULT_CANVAS_THEME_ID;
  themeTransitionMix = 1.0;

  activeSandboxLookAtX = 620;
  activeSandboxLookAtY = 320;
  activeSandboxLookAtZ = 0;
  targetSandboxLookAtZ = 0;
  /** Reach of the active 3D scene (`measureLayoutSceneReach3D`), set from the 3D scene static. */
  targetSandboxSceneReach3D = 0;
  /** Reach the live rig uses: eases toward the target, snaps on a project switch. */
  activeSandboxSceneReach3D = 0;
  /** Project whose reach `activeSandboxSceneReach3D` holds. */
  sandboxSceneReachProjectId: string | null = null;
  volumetric3DMix = 0.0;
  activeSandboxCameraRig = new KeystaveCameraRig3D({
    yaw: this.cameraYaw,
    pitch: this.cameraPitch,
    lookAtX: this.activeSandboxLookAtX,
    lookAtY: this.activeSandboxLookAtY,
    lookAtZ: this.activeSandboxLookAtZ,
    orthoBlend: 0.42,
  });

  /** Timestamp until which the canvas backing buffer holds the full stage width during a right-drawer open/close CSS transition. */
  drawerTransitionHoldUntilMs = 0;
  /** Set when `--drawer-w` or `--sidebar-width` changes via live drag so `getCachedCanvasBoundingRect` refreshes before the next frame. */
  canvasRectNeedsSync = false;

  createProjFieldsManuallyEdited = false;
  openTargets: OpenTargetDescriptor[] = [];
  openTargetsProjectRoot: string | null = null;
  openTargetsMenuOpen = false;

  #domainViewCache: Partial<Record<WorkbenchDomainName, unknown>> = {};

  private cachedDomain<
    N extends WorkbenchDomainName,
    const K extends readonly (keyof this)[],
  >(name: N, keys: K): Pick<this, K[number]> {
    const existing = this.#domainViewCache[name];
    if (existing) {
      return existing as Pick<this, K[number]>;
    }
    const view = createDomainView(this, keys);
    this.#domainViewCache[name] = view;
    return view;
  }

  /** Live domain view covering host snapshot, plugin host, project registry targets, and tray UI. */
  get host(): Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.host)[number]> {
    return this.cachedDomain("host", WORKBENCH_STATE_DOMAIN_KEYS.host);
  }

  /** Live domain view covering the CodeMirror document session, diff state, and jump breadcrumbs. */
  get editor(): Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.editor)[number]> {
    return this.cachedDomain("editor", WORKBENCH_STATE_DOMAIN_KEYS.editor);
  }

  /** Live domain view covering per-frame camera, hover/selection mixes, hitboxes, and render caches. */
  get canvasFrame(): Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.canvasFrame)[number]> {
    return this.cachedDomain("canvasFrame", WORKBENCH_STATE_DOMAIN_KEYS.canvasFrame);
  }

  /** Live domain view covering shell layout, drawer/sidebar/dock chrome, modals, and settings forms. */
  get hudUi(): Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.hudUi)[number]> {
    return this.cachedDomain("hudUi", WORKBENCH_STATE_DOMAIN_KEYS.hudUi);
  }

  /** Live domain view covering assistant chat history, pinned context, and activity signatures. */
  get agent(): Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.agent)[number]> {
    return this.cachedDomain("agent", WORKBENCH_STATE_DOMAIN_KEYS.agent);
  }
}

export type WorkbenchHostState = Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.host)[number]>;
export type WorkbenchEditorState = Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.editor)[number]>;
export type WorkbenchCanvasFrameState = Pick<
  WorkbenchState,
  (typeof WORKBENCH_STATE_DOMAIN_KEYS.canvasFrame)[number]
>;
export type WorkbenchHudUiState = Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.hudUi)[number]>;
export type WorkbenchAgentState = Pick<WorkbenchState, (typeof WORKBENCH_STATE_DOMAIN_KEYS.agent)[number]>;

export {
  WORKBENCH_STATE_DOMAIN_KEYS,
  resetCanvasFrameHoverState,
  resetEditorDocumentState,
  type WorkbenchDomainName,
};

/** The workbench's one shared mutable state instance. */
export const wb = new WorkbenchState();

/**
 * Returns `true` when the active 3D scene uses true volumetric `(wx, wy, wz)` space.
 * Controlled solely by the active View Space (`3d_space_*` view preset) so View and Layout never conflict.
 */
export function isVolumetric3DSceneActive(): boolean {
  return wb.activeViewMode === "3d" && isVolumetric3DViewPreset(wb.activeViewPreset);
}

/** Resolves the concrete spatial layout solver for the current (or specified) render dimension. */
export function resolveActiveEffectiveLayoutAlgo(
  mode: "2d" | "3d" = wb.activeViewMode,
): LayoutAlgorithmId {
  const volumetric = mode === "3d" && isVolumetric3DViewPreset(wb.activeViewPreset);
  return resolveEffectiveLayoutSolverAlgo(wb.activeLayoutAlgo, volumetric);
}
