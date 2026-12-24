// Canvas view host (`docs/modules/canvas-engine.md`): mounts `canvas.view` plugins inside
// `#ks-canvas-view-host`, suspends the built-in canvas, persists per-project view choices,
// preserves workbench reveal linkages, and handles faults / `headless_mcp` fallback.
import { openMcpSelection } from "../canvas/mcpSelection.ts";
import { nodeSelectionKey, selectedDocumentIds, selectionNodeId, selectionNodeRef } from "../canvas/nodeIdentity.ts";
import {
  contentMentionsEntity,
  extractEntityNameFromToken,
  renderEntityAvatarDataUri,
} from "../../entityAvatar.ts";
import { resolveNodeKindLabel } from "../../modeCatalog.ts";
import {
  type CanvasNodeDecoratorResult,
  type CanvasRelationKind,
  type CanvasRelationTokenStyle,
  type CanvasRevealTarget,
  type CanvasViewApi,
  type CanvasViewChangeEvent,
  type CanvasViewExtension,
  type CanvasViewHandle as PluginCanvasViewHandle,
  type CanvasViewNodeRef,
  type CanvasViewSize,
  type CanvasViewState,
  type CanvasViewTokens,
  computeSnapshotStructuralHash,
  DisposableStore,
  resolveLocalizedText,
} from "../../plugins/pluginContracts.ts";
import { createVaultBridge } from "../../plugins/vaultGraphIndex.ts";
import type { NodeSpatialLayout, WhatIfBranchDetail, WorkbenchSnapshot } from "../../types.ts";
import { shouldShowNodeInBranchView } from "../../diffAndWhatIf.ts";
import {
  type AuthoredEdgeRelation,
  collectNodeCardEntities,
  reconstructNodeAuthoredEdges,
  resolveStaleReviewActions,
} from "../canvas/detailCard/detailCardModel.ts";
import {
  notifyCanvasNodePointerHover,
  notifyCanvasNodePointerLeave,
  suppressHoverPeekForGesture,
} from "../canvas/detailCard/nodeDetailStore.ts";
import { isNodeKnownAsOf, statusAsOf } from "../canvas/asOfTime.ts";
import {
  pushJumpReturnPoint,
  renderJumpReturnBar,
} from "../canvas/canvasNavigation.ts";
import { scheduleInactiveViewDimensionPrewarm } from "../canvas/dimensionPrewarm.ts";
import { NODE_CLASS_COLORS, statusAccentColor } from "../canvas/drawPrimitives.ts";
import { resolveEdgeRelationStyle } from "../canvas/edgeStyling.ts";
import { clearRenderedCanvasHitBoxes } from "../canvas/frameLoop.ts";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
import { restoreCanvasScopeMode, widenCanvasScopeToProject } from "../canvas/scopeSync.ts";
import { canvasKeyForDocumentId, findSelectedCanvasNode, setSingleCanvasNodeSelection, syncCanvasSelectionState } from "../canvas/selection.ts";
import { DEFAULT_CANVAS_THEME_ID, getCanvasTheme } from "../canvas/theme/themeRegistry.ts";
import {
  evaluateCurrentCanvasDocScope,
  nodeDocumentPath,
  resolveCurrentActiveCanvasDoc,
} from "../core/canvasScope.ts";
import { cleanNodeIdOf, hideCanvasHoverTooltip, showToast } from "../core/dom.ts";
import { hooks, installWorkbenchHooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc, callIpcResult, navigateDocument } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { getResolvedWhatIfDetails } from "../dock/whatIfModel.ts";
import { expandRightDrawer, setRightPanelView, setStageMode } from "../drawer/rightDrawer.ts";
import { jumpToEditorLine } from "../editor/editorCore.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import {
  getEntityAvatarSelection,
  getEntityAvatarStoreVersion,
} from "../sidebar/entityAvatarStore.ts";
import { setActiveSidebarTab, setSidebarPinnedState } from "../sidebar/leftSidebar.ts";
import { setOptimisticHighlightedEntity } from "../sidebar/sidebarStore.ts";
import type { RiskRadarService } from "../../plugins/riskRadarPlugin.ts";
import { syncUnifiedToolbarDropdownUi } from "../toolbar/toolbarUi.ts";
import { revealOnCanvas, setActiveCanvasViewHandle } from "./reveal.ts";
import type { CanvasViewHandle as DispatcherCanvasViewHandle } from "./types.ts";

export const CANVAS_VIEW_STORAGE_KEY = "keystave_canvas_view_v1";

const RELATION_KINDS: readonly CanvasRelationKind[] = [
  "causes",
  "supports",
  "depends_on",
  "links",
  "falsifies",
  "supersedes",
];

interface ChangeListenerEntry {
  cb: (event: CanvasViewChangeEvent) => void;
}

let testHostEl: HTMLElement | null = null;
let fallbackHostStub: HTMLElement | null = null;

let mountedViewId: string | null = null;
let mountedPluginId: string | null = null;
let mountedLabel = "";
let mountedHandle: PluginCanvasViewHandle | null = null;
let mountedStore: DisposableStore | null = null;
let activeResizeObserver: ResizeObserver | null = null;
const activeChangeListeners = new Set<ChangeListenerEntry>();

let lastNotifiedSnapshotRef: WorkbenchSnapshot | null = null;
let lastNotifiedStructuralHash = "";
let lastNotifiedProjectId = "";
let lastNotifiedThemeId = "";
let lastNotifiedStateSignature = "";
let isNotifying = false;

export function setCanvasViewHostElementForTest(el: HTMLElement | null): void {
  testHostEl = el;
}

function getOrCreateHeadlessHostStub(): HTMLElement {
  if (fallbackHostStub) return fallbackHostStub;
  const children: HTMLElement[] = [];
  let html = "";
  let text = "";
  const stub = {
    tagName: "DIV",
    id: "ks-canvas-view-host",
    hidden: false,
    clientWidth: 960,
    clientHeight: 640,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    children,
    childNodes: children,
    get innerHTML() {
      return html;
    },
    set innerHTML(val: string) {
      html = val;
      if (!val) children.length = 0;
    },
    get textContent() {
      return text;
    },
    set textContent(val: string) {
      text = val;
      if (!val) children.length = 0;
    },
    appendChild(child: HTMLElement) {
      children.push(child);
      return child;
    },
    removeChild(child: HTMLElement) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      return child;
    },
    replaceChildren(...nodes: HTMLElement[]) {
      children.length = 0;
      children.push(...nodes);
    },
  };
  fallbackHostStub = stub as unknown as HTMLElement;
  return fallbackHostStub;
}

function resolveViewHostElement(): HTMLElement | null {
  if (testHostEl) return testHostEl;
  if (typeof document !== "undefined") {
    return document.getElementById("ks-canvas-view-host");
  }
  return getOrCreateHeadlessHostStub();
}

function clearHostElement(el: HTMLElement | null): void {
  if (!el) return;
  if (typeof (el as { replaceChildren?: () => void }).replaceChildren === "function") {
    (el as { replaceChildren: () => void }).replaceChildren();
  }
  el.innerHTML = "";
  el.textContent = "";
}

function syncCanvasViewDomVisibility(viewId: string, hideAllInHeadless = false): void {
  if (typeof document !== "undefined") {
    const graphPane = document.getElementById("ks-graph-pane");
    if (graphPane) {
      graphPane.setAttribute("data-canvas-view", viewId);
    }
    const graphWrap = document.querySelector<HTMLElement>(".graph-canvas-wrap");
    if (graphWrap) {
      graphWrap.hidden = viewId !== "builtin" || hideAllInHeadless;
    }
    const contextHost = document.getElementById("pane-tab-context");
    const entityPill = document.getElementById("ks-entity-filter-pill");
    if (entityPill) {
      if (viewId !== "builtin") {
        if (contextHost && entityPill.parentElement !== contextHost) {
          contextHost.appendChild(entityPill);
        }
      } else if (graphPane && entityPill.parentElement !== graphPane) {
        const detailHost = document.getElementById("ks-canvas-node-detail-host");
        if (detailHost && detailHost.parentElement === graphPane) {
          graphPane.insertBefore(entityPill, detailHost);
        } else {
          graphPane.appendChild(entityPill);
        }
      }
    }
    if (viewId !== "builtin") {
      document.getElementById("canvas-help-popover")?.classList.remove("open");
      document.getElementById("canvas-help-btn")?.classList.remove("active");
      hideCanvasHoverTooltip();
    }
  }
  const hostEl = resolveViewHostElement();
  if (hostEl) {
    hostEl.hidden = viewId === "builtin" || hideAllInHeadless;
  }
  renderJumpReturnBar();
}

function syncToolbarIfDocument(): void {
  if (typeof document !== "undefined") {
    syncUnifiedToolbarDropdownUi();
  }
}

// ── Per-project persistence (`keystave_canvas_view_v1`) ──

export function loadPersistedCanvasViewsFromStorage(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(CANVAS_VIEW_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return;
    for (const [projectId, viewId] of Object.entries(parsed)) {
      if (projectId && typeof viewId === "string" && viewId.trim()) {
        wb.persistedProjectCanvasViewMap.set(projectId, viewId.trim());
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

export function savePersistedCanvasViewsToStorage(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const payload = Object.fromEntries(wb.persistedProjectCanvasViewMap.entries());
    window.localStorage.setItem(CANVAS_VIEW_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage write errors
  }
}

function persistViewChoiceForActiveProject(viewId: string): void {
  const projectId = (wb.SNAP?.active_project_id ?? "").trim();
  if (!projectId) return;
  wb.persistedProjectCanvasViewMap.set(projectId, viewId);
  savePersistedCanvasViewsToStorage();
}

// ── Shared semantic tokens & workbench state ──

export function buildCanvasViewTokens(themeId?: string): CanvasViewTokens {
  const manifest = getCanvasTheme(themeId ?? wb.SNAP?.active_theme_id ?? DEFAULT_CANVAS_THEME_ID);
  const accentPrimary = manifest.tokens["accent.primary"];
  const relations = {} as Record<CanvasRelationKind, CanvasRelationTokenStyle>;
  for (const kind of RELATION_KINDS) {
    const resolved = resolveEdgeRelationStyle(kind);
    relations[kind] = {
      widthScale: resolved.widthScale,
      dash: resolved.dash ? { period: resolved.dash.period, duty: resolved.dash.duty } : null,
      fixedHex: resolved.fixedHex,
    };
  }
  return {
    themeId: manifest.id,
    theme: { ...manifest.tokens },
    classes: { ...NODE_CLASS_COLORS, unclassified: manifest.tokens["ink.muted"] },
    status: {
      active: accentPrimary,
      stale: statusAccentColor("stale", "main", accentPrimary),
      falsified: statusAccentColor("falsified", "main", accentPrimary),
      folded: statusAccentColor("folded", "main", accentPrimary),
    },
    relations,
    branches: manifest.branch_palette.map((b) => ({ ...b })),
  };
}

function viewNodeKey(nodeId: string, branchId?: string): string {
  return branchId ? nodeSelectionKey(nodeId, branchId) : canvasKeyForDocumentId(nodeId);
}

function exactViewKeys(nodes: readonly CanvasViewNodeRef[]): string[] {
  const keys = nodes.map(({ nodeId, branchId }) => nodeSelectionKey(nodeId, branchId));
  return Array.from(new Set(keys.filter(key => key && findSelectedCanvasNode(key))));
}

export function buildCanvasViewState(): CanvasViewState {
  const activeCanvasDoc = resolveCurrentActiveCanvasDoc(wb.SNAP);
  return {
    projectId: wb.SNAP?.active_project_id ?? null,
    branchId: wb.SNAP?.active_branch_id || "main",
    showAllWhatIfBranches: Boolean(wb.showAllWhatIfBranches),
    scrubberTimestamp: wb.pendingScrubberTimestamp ?? wb.SNAP?.scrubber_timestamp ?? null,
    highlightedEntity: wb.SNAP?.highlighted_entity ?? null,
    scope: wb.canvasScope === "file" ? "file" : "project",
    activeFilePath: wb.SNAP?.active_file_path ?? "",
    activeCanvasDocRelPath: activeCanvasDoc.activeRelPath || undefined,
    selectedNodes: Array.from(wb.selectedNodeIds, selectionNodeRef),
    focusedNode: wb.focusedNodeKey ? selectionNodeRef(wb.focusedNodeKey) : null,
    hoveredNode: wb.hoveredNodeId ? selectionNodeRef(wb.hoveredNodeId) : null,
    selectedNodeIds: selectedDocumentIds(wb.selectedNodeIds),
    focusedNodeId: wb.focusedNodeId,
    hoveredNodeId: wb.hoveredNodeId ? cleanNodeIdOf(selectionNodeId(wb.hoveredNodeId)) : null,
    spotlight: wb.pluginSpotlightSet ? Array.from(wb.pluginSpotlightSet) : null,
    lang: wb.currentLang === "en" ? "en" : "zh",
    entityAvatarVersion: getEntityAvatarStoreVersion(),
  };
}

function captureChangeTrackingState(skipGraphHash = false): {
  snapRef: WorkbenchSnapshot | null;
  state: CanvasViewState;
  stateSig: string;
  structuralHash: string;
  projectId: string;
  themeId: string;
} {
  const snapRef = (wb.SNAP ?? null) as WorkbenchSnapshot | null;
  const state = buildCanvasViewState();
  const structuralHash =
    skipGraphHash && snapRef === lastNotifiedSnapshotRef && lastNotifiedStructuralHash !== ""
      ? lastNotifiedStructuralHash
      : computeSnapshotStructuralHash(snapRef);
  const themeId = getCanvasTheme(wb.SNAP?.active_theme_id ?? DEFAULT_CANVAS_THEME_ID).id;
  const projectId = state.projectId ?? "";
  const stateSig = JSON.stringify([
    state.projectId,
    state.branchId,
    state.showAllWhatIfBranches,
    state.scrubberTimestamp,
    state.highlightedEntity,
    state.scope,
    state.activeFilePath,
    state.activeCanvasDocRelPath ?? "",
    state.selectedNodes,
    state.focusedNode,
    state.hoveredNode,
    state.spotlight,
    state.lang,
    state.entityAvatarVersion ?? 0,
  ]);
  return { snapRef, state, stateSig, structuralHash, projectId, themeId };
}

function resetChangeBaseline(): void {
  const snap = captureChangeTrackingState(false);
  lastNotifiedSnapshotRef = snap.snapRef;
  lastNotifiedStructuralHash = snap.structuralHash;
  lastNotifiedProjectId = snap.projectId;
  lastNotifiedThemeId = snap.themeId;
  lastNotifiedStateSignature = snap.stateSig;
}

export function notifyCanvasViewHostChange(options?: { skipGraphHash?: boolean }): void {
  if (
    !mountedHandle ||
    !mountedViewId ||
    !mountedPluginId ||
    mountedViewId !== wb.activeCanvasViewId ||
    isNotifying ||
    activeChangeListeners.size === 0
  ) {
    if (wb.activeCanvasViewId === "builtin") {
      wakeCanvasFrameLoop();
    }
    return;
  }

  const next = captureChangeTrackingState(Boolean(options?.skipGraphHash));
  const graphChanged =
    next.structuralHash !== lastNotifiedStructuralHash || next.projectId !== lastNotifiedProjectId;
  const themeChanged = next.themeId !== lastNotifiedThemeId;
  const stateChanged = next.stateSig !== lastNotifiedStateSignature;

  if (!stateChanged && !graphChanged && !themeChanged) {
    return;
  }

  lastNotifiedSnapshotRef = next.snapRef;
  lastNotifiedStructuralHash = next.structuralHash;
  lastNotifiedProjectId = next.projectId;
  lastNotifiedThemeId = next.themeId;
  lastNotifiedStateSignature = next.stateSig;

  const event: CanvasViewChangeEvent = {
    state: next.state,
    graphChanged,
    themeChanged,
  };
  const pluginId = mountedPluginId;
  const listeners = Array.from(activeChangeListeners);

  isNotifying = true;
  try {
    for (const listener of listeners) {
      if (mountedPluginId !== pluginId || !mountedHandle) break;
      if (wb.pluginHost) {
        wb.pluginHost.runIsolatedPluginHook(pluginId, "canvas.view.onChange", () => {
          listener.cb(event);
        });
      } else {
        try {
          listener.cb(event);
        } catch (err) {
          console.warn("[CanvasViewHost] onChange listener error:", err);
        }
      }
    }
  } finally {
    isNotifying = false;
  }
}

// ── Workbench reveal linkages preserved across non-builtin views ──

function widenDocScopeToProject(): void {
  widenCanvasScopeToProject({ notifyView: false });
}

function areAllNodesSelectableInFileScope(nodes: readonly NodeSpatialLayout[]): boolean {
  if (!wb.SNAP || wb.canvasScope !== "file") return true;
  return nodes.every(
    (node) => evaluateCurrentCanvasDocScope(node.case_id, undefined, wb.SNAP!, "file", node.tier).isSelectable,
  );
}

function applyWorkbenchRevealSideEffects(target: CanvasRevealTarget): void {
  const needsPreviewExit =
    target.kind === "node" ||
    target.kind === "territory" ||
    target.kind === "whatIf" ||
    target.kind === "entity";
  if (needsPreviewExit && wb.activeStageMode === "preview" && typeof document !== "undefined") {
    expandRightDrawer({ exitPreviewToCanvas: true });
  }

  const sceneNodes = wb.SNAP?.scene?.nodes ?? [];
  if (target.kind === "node") {
    const cleanId = cleanNodeIdOf(target.nodeId);
    const matched = findSelectedCanvasNode(viewNodeKey(cleanId, target.branchId));
    if (matched && !areAllNodesSelectableInFileScope([matched])) {
      widenDocScopeToProject();
    }
    return;
  }

  if (target.kind === "territory") {
    if (
      target.widenScope !== false &&
      wb.SNAP &&
      wb.canvasScope === "file" &&
      !evaluateCurrentCanvasDocScope(target.caseId, target.relPath, wb.SNAP, "file").isSelectable
    ) {
      widenDocScopeToProject();
    }
    return;
  }

  if (target.kind === "whatIf") {
    if (target.focus.kind === "branch") {
      const targetBranchId = target.focus.branchId;
      const details = getResolvedWhatIfDetails();
      const matchedDetail = details.find((d) => d.branch_id === targetBranchId);
      const cleanPivot = cleanNodeIdOf(
        target.focus.pivotNodeId || matchedDetail?.pivot_node_id || "",
      );
      const branchNodes = sceneNodes.filter((n) => n.branch_id === targetBranchId && n.is_branch_step !== false);
      const pivotNode = cleanPivot
        ? sceneNodes.find(
            (n) => (!n.branch_id || n.branch_id === "main") && cleanNodeIdOf(n.node_id) === cleanPivot,
          )
        : undefined;
      const focusNodes = pivotNode ? [pivotNode, ...branchNodes] : branchNodes;
      if (focusNodes.length > 0 && !areAllNodesSelectableInFileScope(focusNodes)) {
        widenDocScopeToProject();
      }
      const targetNode = pivotNode ?? branchNodes[0];
      if (targetNode) {
        setSingleCanvasNodeSelection(targetNode.node_id, false, targetNode.branch_id || "main");
      }
      return;
    }

    if (target.focus.kind === "compare-all") {
      const details = getResolvedWhatIfDetails();
      const pivotIds = new Set(
        details.map((d) => cleanNodeIdOf(d.pivot_node_id ?? "")).filter(Boolean),
      );
      const whatIfNodes = sceneNodes.filter(
        (n) => (n.branch_id && n.branch_id !== "main") || pivotIds.has(cleanNodeIdOf(n.node_id)),
      );
      if (whatIfNodes.length > 0 && !areAllNodesSelectableInFileScope(whatIfNodes)) {
        widenDocScopeToProject();
      }
    }
    return;
  }

  if (target.kind === "entity") {
    const cleanEntity = extractEntityNameFromToken(target.entity);
    if (!cleanEntity) return;
    const ribbon = wb.SNAP?.scene?.entity_ribbons?.[cleanEntity];
    const ribbonIds = ribbon ? new Set(ribbon.node_ids.map(cleanNodeIdOf)) : null;
    const matched = sceneNodes.filter((n) => {
      if (ribbonIds?.has(cleanNodeIdOf(n.node_id))) return true;
      const explicitEntities = (n as { entities?: ReadonlyArray<string> }).entities;
      if (
        Array.isArray(explicitEntities) &&
        explicitEntities.some((ent) => extractEntityNameFromToken(ent) === cleanEntity)
      ) {
        return true;
      }
      return contentMentionsEntity(n.content, cleanEntity);
    });
    if (matched.length > 0 && !areAllNodesSelectableInFileScope(matched)) {
      widenDocScopeToProject();
    }
    return;
  }
}

// ── Mount / Teardown & Plugin Host Integration ──

function disposeMountedPluginView(): void {
  const handle = mountedHandle;
  const pluginId = mountedPluginId;
  const store = mountedStore;
  const observer = activeResizeObserver;
  const hostEl = resolveViewHostElement();

  mountedViewId = null;
  mountedPluginId = null;
  mountedLabel = "";
  mountedHandle = null;
  mountedStore = null;
  if (wb.hoveredNodeId !== null) {
    wb.hoveredNodeId = null;
    wb.pluginHost?.emitNodeHover(null);
  }
  notifyCanvasNodePointerLeave(true);
  activeResizeObserver = null;
  activeChangeListeners.clear();
  lastNotifiedSnapshotRef = null;
  lastNotifiedStructuralHash = "";

  if (observer) {
    try {
      observer.disconnect();
    } catch {
      // Ignore ResizeObserver teardown errors
    }
  }
  if (store) {
    try {
      store.dispose();
    } catch {
      // Ignore DisposableStore teardown errors
    }
  }
  if (handle) {
    if (wb.pluginHost && pluginId) {
      wb.pluginHost.runIsolatedPluginHook(pluginId, "canvas.view.dispose", () => {
        handle.dispose();
      });
    } else {
      try {
        handle.dispose();
      } catch {
        // Ignore dispose errors
      }
    }
  }
  clearHostElement(hostEl);
}

function buildViewApiForPlugin(pluginId: string, store: DisposableStore): CanvasViewApi {
  const vault = createVaultBridge(
    () => (wb.SNAP ?? {}) as unknown as WorkbenchSnapshot,
  );

  async function openInView(path: string, line?: number, key?: string) {
    if (!path || store.disposed) return;
    return navigateDocument(path, "ensure", () => {
      if (store.disposed) return;
      const node = key ? findSelectedCanvasNode(key) : undefined;
      if (key && (!node || nodeDocumentPath(node) !== path)) return;
      const currentLine = node?.line_number ?? line;
      if (typeof document !== "undefined") {
        setRightPanelView("doc");
        expandRightDrawer({ view: "doc" });
      }
      if (typeof currentLine === "number" && Number.isFinite(currentLine) && currentLine > 0) {
        jumpToEditorLine(currentLine, node?.node_id, true);
      }
      if (typeof document !== "undefined") renderSourceAndProvenanceBar();
    });
  }

  function selectKeys(keys: string[], pinDetail = false) {
    // A board selection can supersede an open without opening another file,
    // particularly when the new destination is a private sandbox step.
    void navigateDocument("", "canvas");
    syncCanvasSelectionState({
      selectedNodeIds: keys,
      pinnedDetailNodeIds: pinDetail ? keys : [],
      focusedNodeId: keys.at(-1) ?? null,
    });
    if (typeof document !== "undefined") {
      renderSourceAndProvenanceBar();
      hooks.renderAgentContextBar();
    }
  }

  function locateKeys(keys: string[]) {
    activateBuiltinCanvasView({ persist: true });
    if (keys.length > 0) selectKeys(keys, true);
    if (keys.length === 1) {
      revealOnCanvas({ kind: "node", ...selectionNodeRef(keys[0]) }, { motionEnergy: 0.85 });
    } else if (keys.length > 1) {
      revealOnCanvas({ kind: "fit", resetOrbit: false }, { motionEnergy: 0.72 });
    } else {
      revealOnCanvas({ kind: "fit", resetOrbit: false });
    }
  }

  return {
    vault,
    getSnapshot: () => (wb.SNAP ?? {}) as unknown as WorkbenchSnapshot,
    getState: () => buildCanvasViewState(),
    onChange: (cb) => {
      const entry: ChangeListenerEntry = { cb };
      activeChangeListeners.add(entry);
      const reg = store.addFn(() => {
        activeChangeListeners.delete(entry);
      });
      return {
        dispose: () => reg.dispose(),
      };
    },
    select: (ids, options) =>
      selectKeys(Array.from(new Set(ids.map(canvasKeyForDocumentId).filter(Boolean))), options?.pinDetail),
    selectNodes: (nodes, options) => selectKeys(exactViewKeys(nodes), options?.pinDetail),
    hover: (nodeId, branchId) => {
      const key = nodeId ? viewNodeKey(nodeId, branchId) : null;
      const node = key ? findSelectedCanvasNode(key) : undefined;
      const next = branchId && !node ? null : key;
      const changed = wb.hoveredNodeId !== next;
      wb.hoveredNodeId = next;
      if (changed) wb.pluginHost?.emitNodeHover(node ?? null);
      if (changed || next === null) notifyCanvasViewHostChange({ skipGraphHash: true });
    },
    openNode: async (nodeId, branchId) => {
      if (!nodeId || store.disposed) return;
      const key = viewNodeKey(nodeId, branchId);
      const node = findSelectedCanvasNode(key);
      if (!node) return;
      const path = nodeDocumentPath(node);
      if (!path) {
        // A local step has no editor line in the mainline document.
        selectKeys([key], true);
        return;
      }
      return openInView(path, undefined, key);
    },
    openDocument: (relPath, line) => openInView(relPath, line),
    getTokens: () => buildCanvasViewTokens(),
    getNodeDecorators: (node) =>
      wb.pluginHost ? wb.pluginHost.evaluateNodeDecorators(node) : [],
    evaluateDocScope: (caseId, relPath, tier) =>
      evaluateCurrentCanvasDocScope(caseId, relPath, wb.SNAP, wb.canvasScope, tier),
    isNodeKnownAtCurrentTime: (node) =>
      isNodeKnownAsOf(node, wb.pendingScrubberTimestamp ?? wb.SNAP?.scrubber_timestamp ?? null),
    isNodeVisibleInActiveBranch: (node) =>
      shouldShowNodeInBranchView(
        node.branch_id,
        wb.SNAP?.active_branch_id || "main",
        wb.showAllWhatIfBranches,
      ),
    getNodeStatusAtCurrentTime: (node) =>
      statusAsOf(node, wb.pendingScrubberTimestamp ?? wb.SNAP?.scrubber_timestamp ?? null),
    createNodeDecoratorResolver: () =>
      wb.pluginHost ? wb.pluginHost.createNodeDecoratorResolver() : () => [],
    getWhatIfBranches: () => getResolvedWhatIfDetails(),
    getEntityAvatarDataUri: (entityName, size = 14) =>
      renderEntityAvatarDataUri(
        entityName,
        size,
        getEntityAvatarSelection(wb.SNAP?.active_project_id, entityName),
      ),
    toggleEntityFilter: (entityName) => {
      const clean = extractEntityNameFromToken(entityName);
      if (!clean) return;
      if (wb.hoveredEntityName !== null) {
        wb.hoveredEntityName = null;
        wakeCanvasFrameLoop();
      }
      const next =
        extractEntityNameFromToken(wb.SNAP?.highlighted_entity ?? "") === clean ? null : clean;
      setOptimisticHighlightedEntity(next);
      void callIpc("highlight_entity_thread", { entity_name: next });
      showToast(next ? `@${clean}` : t("canvas.allDocs"), "ENTITY");
      hooks.renderAgentContextBar();
    },
    openSourceCitation: async (rawSourceRef, originNodeId, originBranchId) => {
      if (!rawSourceRef) return;
      pushJumpReturnPoint();
      await openSourceCitation(rawSourceRef, originNodeId, originBranchId);
    },
    openNodeInspector: (opts) => {
      hooks.openNodeInspector(opts);
    },
    revalidateStaleNode: ({ caseId, nodeId, branchId = "main", content }) => {
      const cleanId = cleanNodeIdOf(nodeId);
      if (!cleanId || !caseId || wb.SNAP?.read_only_newer_format ||
          (wb.pendingScrubberTimestamp ?? wb.SNAP?.scrubber_timestamp)) return;
      // A branch preview may show an active mainline node as stale. Only
      // the stored status of this exact owner can enable revalidation.
      const owner = findSelectedCanvasNode(nodeSelectionKey(cleanId, branchId));
      if (!owner || owner.case_id !== caseId || owner.tier === "principle" || owner.status !== "stale") return;
      const actions = resolveStaleReviewActions({
        cleanId,
        caseId,
        branchId,
        content,
      });
      const revalidate = actions.find((a) => a.key === "revalidate-stale");
      if (revalidate) void revalidate.onActivate();
    },
    updateNodeField: async ({ caseId, nodeId, branchId = "main", maturity, kind }) => {
      const snap = wb.SNAP;
      if (!snap || snap.read_only_newer_format) return false;
      if (wb.pendingScrubberTimestamp ?? snap.scrubber_timestamp) return false;
      const cleanId = cleanNodeIdOf(nodeId);
      const normBranch = branchId.trim() || "main";
      if (!cleanId || normBranch !== "main") return false;
      const target = snap.scene?.nodes?.find(
        (n) => cleanNodeIdOf(n.node_id) === cleanId && (n.branch_id || "main") === normBranch,
      );
      if (!target || target.tier === "principle" || target.status !== "active") return false;
      const nextKind = (kind ?? target.kind).trim() || target.kind;
      const nextMaturity = maturity ?? target.maturity ?? "working";
      if (nextKind === target.kind && nextMaturity === (target.maturity ?? "working")) {
        return false;
      }
      const edges = reconstructNodeAuthoredEdges(snap.scene?.edges, cleanId, normBranch);
      const bucket = (rel: AuthoredEdgeRelation) =>
        edges.filter((e) => e.relation === rel).map((e) => `#${e.targetId}`);
      const entities = collectNodeCardEntities(snap.scene?.entity_ribbons, cleanId);
      const rawEventTime = (target.event_time ?? "").trim();
      const eventTime =
        rawEventTime && !rawEventTime.startsWith("1970-01-01") ? rawEventTime.slice(0, 10) : null;
      const { error } = await callIpcResult("upsert_structured_node", {
        case_id: caseId || target.case_id,
        branch_id: normBranch,
        node: {
          id: cleanId,
          kind: nextKind,
          maturity: nextMaturity,
          event_time: eventTime,
          entities,
          sources: target.sources ?? [],
          content: target.content,
          causes: bucket("causes"),
          supports: bucket("supports"),
          depends_on: bucket("depends_on"),
          links: bucket("links"),
          falsifies: bucket("falsifies"),
          supersedes: bucket("supersedes"),
        },
      });
      if (error) {
        showToast(error, "WARN");
        return false;
      }
      const lang = wb.currentLang === "en" ? "en" : "zh";
      const activeProj =
        snap.projects?.find((p) => p.project_id === snap.active_project_id) ?? snap.projects?.[0];
      const modeSchemaOrId = snap.active_mode_schema ?? activeProj?.mode ?? null;
      if (nextKind !== target.kind) {
        const kindLabel = resolveNodeKindLabel(nextKind, modeSchemaOrId, lang);
        showToast(
          lang === "zh"
            ? `已将 #${cleanId} 类型改为「${kindLabel}」`
            : `Changed #${cleanId} type to ${kindLabel}`,
          "SAVED",
        );
      } else if (nextMaturity !== (target.maturity ?? "working")) {
        const matLabel =
          nextMaturity === "draft"
            ? lang === "zh"
              ? "草案"
              : "Draft"
            : nextMaturity === "settled"
              ? lang === "zh"
                ? "已定稿"
                : "Settled"
              : lang === "zh"
                ? "推演中"
                : "Working";
        showToast(
          lang === "zh"
            ? `已将 #${cleanId} 成熟度更新为「${matLabel}」`
            : `Marked #${cleanId} as ${matLabel}`,
          "SAVED",
        );
      } else {
        showToast(t("inspector.savedToast").replace("{id}", `#${cleanId}`), "SAVED");
      }
      return true;
    },
    previewMcpSelection: openMcpSelection,
    discussNodesWithAgent: (nodeIds) => {
      hooks.discussNodesWithAgent(nodeIds);
    },
    locateOnSpatialCanvas: (ids) =>
      locateKeys(Array.from(new Set(ids.map(canvasKeyForDocumentId).filter(Boolean)))),
    locateNodesOnSpatialCanvas: (nodes) => locateKeys(exactViewKeys(nodes)),
    openSidebarDocs: () => {
      setActiveSidebarTab("docs", true);
      setSidebarPinnedState(true, true);
    },
    openAgentStage: () => {
      setRightPanelView("agent");
      setStageMode("preview");
    },
    hoverPeek: (nodeId, branchId = "main", anchor) => {
      if (!nodeId || !anchor) {
        notifyCanvasNodePointerLeave();
        return;
      }
      notifyCanvasNodePointerHover(nodeId, branchId, anchor);
    },
    suppressHoverPeek: (autoResumeMs = 180) => {
      suppressHoverPeekForGesture(autoResumeMs);
    },
    getRiskAssessment: (nodeId) => {
      const cleanId = cleanNodeIdOf(nodeId);
      if (!cleanId) return null;
      const service = wb.pluginHost?.getService<RiskRadarService>("ext.risk-radar.service");
      const assessment = service?.getRiskAssessment(cleanId) ?? null;
      if (!assessment) return null;
      return {
        riskScore: assessment.riskScore,
        level: assessment.level,
        reasons: assessment.reasons,
      };
    },
    setScope: (nextScope) => {
      restoreCanvasScopeMode(nextScope);
      showToast(nextScope === "file" ? t("canvas.currentDoc") : t("canvas.allDocs"), "SCOPE");
    },
  };

  void pluginId;
}

function dispatchPluginResize(
  pluginId: string,
  handle: PluginCanvasViewHandle,
  size: CanvasViewSize,
): void {
  if (!handle.resize || mountedHandle !== handle) return;
  if (wb.pluginHost) {
    wb.pluginHost.runIsolatedPluginHook(pluginId, "canvas.view.resize", () => {
      handle.resize?.(size);
    });
  } else {
    handle.resize(size);
  }
}

export function activateBuiltinCanvasView(
  options: { persist?: boolean; clearPending?: boolean } = {},
): void {
  disposeMountedPluginView();
  wb.activeCanvasViewId = "builtin";
  if (options.clearPending !== false) {
    wb.pendingCanvasViewId = null;
  }
  if (options.persist !== false) {
    persistViewChoiceForActiveProject("builtin");
  }
  setActiveCanvasViewHandle(null);
  syncCanvasViewDomVisibility("builtin", false);
  syncToolbarIfDocument();
  scheduleInactiveViewDimensionPrewarm();
  wakeCanvasFrameLoop();
}

export function activateCanvasView(
  viewId: string,
  options: { persist?: boolean; announce?: boolean } = {},
): boolean {
  const cleanId = viewId.trim();
  if (!cleanId || cleanId === "builtin") {
    activateBuiltinCanvasView({ persist: options.persist });
    return true;
  }

  if (wb.pluginHost && !wb.pluginHost.slots.map("canvas.view").has(cleanId)) {
    void wb.pluginHost.triggerActivationEvent(`onCanvasView:${cleanId}`);
  }

  const entry = wb.pluginHost?.slots.map("canvas.view").get(cleanId);
  if (!entry || !wb.pluginHost) {
    return false;
  }

  const lang = wb.currentLang === "en" ? "en" : "zh";
  const label = resolveLocalizedText(entry.ext.label, lang) || cleanId;

  if (options.persist !== false) {
    persistViewChoiceForActiveProject(cleanId);
  }
  wb.pendingCanvasViewId = null;
  wb.activeCanvasViewId = cleanId;

  // Never mount plugin views while running in lightweight `headless_mcp` mode
  if (wb.systemTrayUiState.runtimeMode === "headless_mcp") {
    disposeMountedPluginView();
    setActiveCanvasViewHandle({
      reveal(target) {
        applyWorkbenchRevealSideEffects(target);
        return null;
      },
    });
    syncCanvasViewDomVisibility(cleanId, true);
    syncToolbarIfDocument();
    return true;
  }

  if (mountedViewId === cleanId && mountedHandle) {
    syncCanvasViewDomVisibility(cleanId, false);
    syncToolbarIfDocument();
    if (options.announce) {
      showToast(label, "VIEW");
    }
    return true;
  }

  disposeMountedPluginView();
  clearRenderedCanvasHitBoxes();
  if (wb.hoveredNodeId !== null) {
    wb.hoveredNodeId = null;
    wb.pluginHost?.emitNodeHover(null);
  }
  if (typeof document !== "undefined") {
    hideCanvasHoverTooltip();
  }

  const hostEl = resolveViewHostElement();
  if (!hostEl) {
    activateBuiltinCanvasView({ persist: options.persist !== false });
    return false;
  }

  syncCanvasViewDomVisibility(cleanId, false);
  clearHostElement(hostEl);

  const store = new DisposableStore();
  const api = buildViewApiForPlugin(entry.pluginId, store);

  mountedViewId = cleanId;
  mountedPluginId = entry.pluginId;
  mountedLabel = label;
  mountedStore = store;
  resetChangeBaseline();

  const mounted = wb.pluginHost.runIsolatedPluginHook(
    entry.pluginId,
    "canvas.view.mount",
    () => {
      const handle = entry.ext.mount(hostEl, api);
      if (!handle || typeof handle.reveal !== "function" || typeof handle.dispose !== "function") {
        throw new Error(`Plugin view '${cleanId}' did not return a valid CanvasViewHandle`);
      }
      return handle;
    },
  );

  if (!mounted.ok) {
    const alreadyFellBack = wb.activeCanvasViewId === "builtin" && mountedViewId === null;
    mountedHandle = null;
    disposeMountedPluginView();
    if (alreadyFellBack) {
      persistViewChoiceForActiveProject("builtin");
    } else {
      activateBuiltinCanvasView({ persist: true });
      showToast(tf("view.pluginFaultToast", { name: label }), "VIEW");
    }
    return false;
  }

  const handle = mounted.value;
  mountedHandle = handle;

  if (typeof ResizeObserver !== "undefined") {
    activeResizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const width = Math.max(0, Math.round(rect?.width ?? hostEl.clientWidth ?? 0));
      const height = Math.max(0, Math.round(rect?.height ?? hostEl.clientHeight ?? 0));
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      dispatchPluginResize(entry.pluginId, handle, { width, height, dpr });
    });
    activeResizeObserver.observe(hostEl);
  }

  const initWidth = Math.max(0, Math.round(hostEl.clientWidth || 0));
  const initHeight = Math.max(0, Math.round(hostEl.clientHeight || 0));
  if (initWidth > 0 && initHeight > 0) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    dispatchPluginResize(entry.pluginId, handle, { width: initWidth, height: initHeight, dpr });
  }

  const dispatcherAdapter: DispatcherCanvasViewHandle = {
    canAutoReveal() {
      if (mountedHandle !== handle || !wb.pluginHost) return false;
      const result = wb.pluginHost.runIsolatedPluginHook(entry.pluginId, "canvas.view.canAutoReveal",
        () => handle.canAutoReveal?.() ?? true);
      return result.ok && result.value;
    },
    reveal(target: CanvasRevealTarget) {
      applyWorkbenchRevealSideEffects(target);
      notifyCanvasViewHostChange();
      if (mountedHandle === handle && wb.pluginHost) {
        wb.pluginHost.runIsolatedPluginHook(entry.pluginId, "canvas.view.reveal", () => {
          handle.reveal(target);
        });
      }
      return null;
    },
  };
  setActiveCanvasViewHandle(dispatcherAdapter);
  syncToolbarIfDocument();

  if (options.announce) {
    showToast(label, "VIEW");
  }
  return true;
}

export function handleCanvasViewUnregistered(viewId: string): void {
  if (wb.activeCanvasViewId !== viewId && mountedViewId !== viewId) return;
  const fallbackLabel = mountedLabel || viewId;
  activateBuiltinCanvasView({ persist: false });
  showToast(tf("view.pluginFallbackToast", { name: fallbackLabel }), "VIEW");
}

export function restoreCanvasViewForProject(projectId: string): void {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) return;
  wb.lastRestoredCanvasViewProjectId = cleanProjectId;
  loadPersistedCanvasViewsFromStorage();
  const saved = wb.persistedProjectCanvasViewMap.get(cleanProjectId) ?? "builtin";
  if (!saved || saved === "builtin") {
    activateBuiltinCanvasView({ persist: false });
    return;
  }
  if (wb.pluginHost && !wb.pluginHost.slots.map("canvas.view").has(saved)) {
    void wb.pluginHost.triggerActivationEvent(`onCanvasView:${saved}`);
  }
  if (wb.pluginHost?.slots.map("canvas.view").has(saved)) {
    activateCanvasView(saved, { persist: false, announce: false });
    return;
  }
  // Hold as pending if no plugin currently claims it yet (async/late activation),
  // while keeping the built-in canvas active until registered.
  wb.pendingCanvasViewId = saved;
  activateBuiltinCanvasView({ persist: false, clearPending: false });
}

export function syncCanvasViewsWithHost(): void {
  if (!wb.pluginHost) return;
  const viewsMap = wb.pluginHost.slots.map("canvas.view");
  if (wb.pendingCanvasViewId && viewsMap.has(wb.pendingCanvasViewId)) {
    const pendingId = wb.pendingCanvasViewId;
    wb.pendingCanvasViewId = null;
    activateCanvasView(pendingId, { persist: false, announce: false });
    return;
  }

  if (wb.activeCanvasViewId === "builtin") return;

  if (!viewsMap.has(wb.activeCanvasViewId)) {
    handleCanvasViewUnregistered(wb.activeCanvasViewId);
    return;
  }

  if (wb.systemTrayUiState.runtimeMode === "headless_mcp") {
    if (mountedHandle) {
      disposeMountedPluginView();
      setActiveCanvasViewHandle({
        reveal(target) {
          applyWorkbenchRevealSideEffects(target);
          return null;
        },
      });
    }
    syncCanvasViewDomVisibility(wb.activeCanvasViewId, true);
    return;
  }

  if (mountedViewId !== wb.activeCanvasViewId || !mountedHandle) {
    activateCanvasView(wb.activeCanvasViewId, { persist: false, announce: false });
  }
}

export function syncCanvasViewRuntimeMode(): void {
  syncCanvasViewsWithHost();
}

export function listSortedCanvasViewExtensions(): Array<{
  pluginId: string;
  ext: CanvasViewExtension;
}> {
  if (!wb.pluginHost) return [];
  return Array.from(wb.pluginHost.slots.entries("canvas.view"))
    .map(({ pluginId, ext }) => ({ pluginId, ext }))
    .sort((a, b) => (a.ext.order ?? 100) - (b.ext.order ?? 100) || a.ext.id.localeCompare(b.ext.id));
}

export function listAvailableCanvasViewsForAgent(): string[] {
  return ["2d", "3d", ...listSortedCanvasViewExtensions().map(({ ext }) => ext.id)];
}

export function resetCanvasViewHostForTest(): void {
  disposeMountedPluginView();
  testHostEl = null;
  fallbackHostStub = null;
  wb.activeCanvasViewId = "builtin";
  wb.pendingCanvasViewId = null;
  wb.lastRestoredCanvasViewProjectId = null;
  wb.persistedProjectCanvasViewMap.clear();
  setActiveCanvasViewHandle(null);
  wakeCanvasFrameLoop();
}

installWorkbenchHooks({ syncCanvasViewState: notifyCanvasViewHostChange });
