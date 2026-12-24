// React Island for `#ks-canvas-node-detail-host`: Adaptive A1 Spatial Node Hover Peek & Floating Inspector.
// - Hover Peek: whisper-light non-obstructing gliding card (`pointer-events: none`), driven by the
//   intent-aware dwell / warm-handoff state machine in `nodeDetailStore.ts`.
// - Click Inspector: persistent Editorial Obsidian floating card that docks on the right when the
//   right drawer is closed & canvas >= 820px, and smoothly yields to a centered dual-column bottom
//   focus sheet whenever the right drawer expands or the canvas narrows.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CopyMark, useCopyFeedback } from "./CopyFeedback.tsx";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon, type IconName } from "#components/icon";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { Icons } from "../../icons.ts";
import {
  extractEntityNameFromToken,
  normalizeEntitySeed,
  renderEntityAvatarDataUri,
} from "../../entityAvatar.ts";
import { renderAgentContextBar } from "../agent/agentRender.ts";
import { isLocalBranchStep, resolveCanvasDocVaultFile } from "../core/canvasScope.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { isNodeKnownAsOf, statusAsOf } from "../canvas/asOfTime.ts";
import { pushJumpReturnPoint, selectNodeOnCanvas } from "../canvas/canvasNavigation.ts";
import {
  buildNodeDetailCardModel,
  formatCardRelationPhrase,
  resolveStructuredInspectorActions,
  type CardWhatIfAction,
  type NodeCardRelation,
  type NodeDetailCardModel,
} from "../canvas/detailCard/detailCardModel.ts";
import {
  CANVAS_NODE_DETAIL_HOST_ID,
  HOVER_PEEK_CARD_WIDTH,
  HOVER_PEEK_EST_HEIGHT,
  NODE_INSPECTOR_FRESH_REVEAL_MS,
  NODE_INSPECTOR_NARROW_CANVAS_WIDTH,
  NODE_INSPECTOR_RIGHT_WIDTH,
  computeHoverPeekPlacement,
  nodeDetailStore,
  resolveAdaptiveInspectorDockMode,
  type AdaptiveInspectorDockMode,
} from "../canvas/detailCard/nodeDetailStore.ts";
import { statusAccentColor } from "../canvas/drawPrimitives.ts";
import { openMcpSelection } from "../canvas/mcpSelection.ts";
import { selectionBranchId, selectionNodeId } from "../canvas/nodeIdentity.ts";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
import {
  setSingleCanvasNodeSelection,
  syncCanvasSelectionState,
  withActiveBranchStatus,
} from "../canvas/selection.ts";
import { findSceneNode, formatNodeHumanSummary, formatNodeIdHoverTooltip, showToast } from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { NodeSpatialLayout, RuntimeSnapshot } from "../core/types.ts";
import { applyBottomDockOpenState, setActiveBottomDockTab } from "../dock/bottomDock.ts";
import { renderWhatIfBottomDock } from "../dock/whatIfDock.ts";
import { openCreateWhatIfModal, openWhatIfStepModal } from "../dock/whatIfModals.ts";
import {
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { openSourceCitation, renderSourceAndProvenanceBar } from "../editor/sourceCitations.ts";
import {
  entityAvatarStore,
  resolveEntityAvatarProjectKey,
} from "../sidebar/entityAvatarStore.ts";
import { setOptimisticHighlightedEntity, sidebarStore } from "../sidebar/sidebarStore.ts";
import { useHudStore } from "./useHudStore.ts";

interface CanvasStageMetrics {
  canvasWidth: number;
  canvasHeight: number;
  stageMode: string;
  activeCanvasViewId: string;
  rightDrawerExpanded: boolean;
  bottomDockOpen: boolean;
  sidebarPinnedWidth: number;
}

function cleanNodeId(id: string | null | undefined): string {
  return (id ?? "").replace(/^#/, "").trim();
}

function resolveNodeOriginChannel(
  snap: RuntimeSnapshot,
  cleanId: string,
  caseId: string,
  relPath: string | null,
): string | null {
  const muts = snap.overview?.recent_mutations ?? [];
  const exactNodeHit = muts.find(
    (m) => m.summary && m.summary.includes(`#${cleanId}`),
  );
  if (exactNodeHit?.source_channel) return exactNodeHit.source_channel;
  const docHit = muts.find(
    (m) => (relPath && m.file_path === relPath) || (caseId && m.case_id === caseId),
  );
  return docHit?.source_channel ?? null;
}

function resolveSceneNode(
  snap: RuntimeSnapshot,
  targetCleanId: string | null,
  preferredBranchId?: string | null,
): NodeSpatialLayout | null {
  if (!targetCleanId || !snap.scene?.nodes) return null;
  const node = findSceneNode(snap.scene.nodes, selectionNodeId(targetCleanId), preferredBranchId, snap.active_branch_id, "inspector");
  if (preferredBranchId && (node?.branch_id || "main") !== preferredBranchId) return null;
  return node && isNodeKnownAsOf(node, snap.scrubber_timestamp) ? withActiveBranchStatus(node, snap) : null;
}

function readStageMetrics(paneEl: HTMLElement | null): CanvasStageMetrics {
  const stageEl = typeof document !== "undefined" ? document.getElementById("unified-main-stage") : null;
  const editorPaneEl = typeof document !== "undefined" ? document.getElementById("ks-editor-pane") : null;
  const workspaceEl =
    typeof document !== "undefined" ? document.querySelector<HTMLElement>(".ks-workspace") : null;

  const rect = paneEl?.getBoundingClientRect();
  const explicitW = Number(paneEl?.dataset.testCanvasWidth ?? "");
  const explicitH = Number(paneEl?.dataset.testCanvasHeight ?? "");
  const canvasWidth =
    Number.isFinite(explicitW) && explicitW > 0
      ? explicitW
      : rect && rect.width > 0
        ? Math.round(rect.width)
        : 1120;
  const canvasHeight =
    Number.isFinite(explicitH) && explicitH > 0
      ? explicitH
      : rect && rect.height > 0
        ? Math.round(rect.height)
        : 760;

  const stageMode = stageEl?.getAttribute("data-stage-mode") ?? wb.activeStageMode ?? "canvas";
  const activeCanvasViewId =
    paneEl?.getAttribute("data-canvas-view") ?? wb.activeCanvasViewId ?? "builtin";
  const rightDrawerExpanded =
    stageEl !== null
      ? stageEl.getAttribute("data-drawer-state") === "expanded" ||
        editorPaneEl?.getAttribute("data-drawer-state") === "expanded"
      : wb.canvasDrawerState === "expanded";
  const bottomDockOpen =
    paneEl?.getAttribute("data-bottom-dock-open") === "true" || wb.bottomDockOpenState.isOpen;

  let sidebarPinnedWidth = 0;
  if (workspaceEl?.getAttribute("data-sidebar-state") === "pinned") {
    const rawCssW =
      typeof getComputedStyle === "function"
        ? parseFloat(getComputedStyle(workspaceEl).getPropertyValue("--sidebar-width"))
        : Number.NaN;
    sidebarPinnedWidth = Number.isFinite(rawCssW) && rawCssW > 0 ? rawCssW : wb.sidebarWidth || 248;
  }

  return {
    canvasWidth,
    canvasHeight,
    stageMode,
    activeCanvasViewId,
    rightDrawerExpanded,
    bottomDockOpen,
    sidebarPinnedWidth,
  };
}

function buildResolvedDetailData(
  snap: RuntimeSnapshot,
  node: NodeSpatialLayout,
): { model: NodeDetailCardModel; accentHex: string; effectiveStatus: string } {
  const cleanId = cleanNodeId(node.node_id);
  const effectiveStatus = statusAsOf(node, snap.scrubber_timestamp);
  const branchId = node.branch_id || "main";
  const branchToken = branchId !== "main" ? getWhatIfBranchVisualToken(branchId) : null;
  const activeSimBranchId =
    !wb.showAllWhatIfBranches && snap.active_branch_id && snap.active_branch_id !== "main"
      ? snap.active_branch_id
      : null;
  // Pivot inference scans the scene. A main-only project without
  // branch metadata has no pivots for either the peek or the inspector.
  const allWhatIfDetails = snap.overview.what_if_details?.length ||
    snap.overview.branches?.some((id) => id && id !== "main")
    ? getResolvedWhatIfDetails() : [];
  const activeSimDetail = activeSimBranchId
    ? allWhatIfDetails.find((d) => d.branch_id === activeSimBranchId)
    : undefined;
  const activeSimBranchTitle = activeSimBranchId
    ? formatWhatIfFriendlyName(activeSimBranchId, activeSimDetail?.title)
    : null;
  const pivotBranches =
    branchId === "main"
      ? allWhatIfDetails.filter((d) => cleanNodeId(d.pivot_node_id) === cleanId)
      : [];

  const file = resolveCanvasDocVaultFile(node.case_id, snap, node.tier);
  const fileRelPath = isLocalBranchStep(node) ? null : file?.rel_path ?? null;
  const model = buildNodeDetailCardModel({
    node,
    effectiveStatus,
    projectMode:
      snap.projects.find((p) => p.project_id === snap.active_project_id)?.mode ?? "decision_os",
    scene: snap.scene,
    entityRibbons: snap.scene.entity_ribbons,
    pivotBranches,
    activeSimBranchId,
    activeSimBranchTitle,
    fileRelPath,
    docTitle: file?.title?.trim() || null,
    originChannel: resolveNodeOriginChannel(snap, cleanId, node.case_id, fileRelPath),
    asOf: snap.scrubber_timestamp,
    branchBadge: branchToken
      ? {
          text: `⑂ ${branchToken.shortLabel}`,
          accentHex: branchToken.accentHex,
          textHex: branchToken.textHex,
        }
      : null,
    badges: (wb.pluginHost?.evaluateNodeDecorators(node) ?? []).flatMap((dec) => {
      const text = dec.badgeText ?? dec.badge?.text;
      return text ? [{ text, accentHex: dec.colorHex ?? dec.badge?.accentHex ?? "#a09d96" }] : [];
    }),
    pluginActions: [
      ...resolveStructuredInspectorActions({
        node,
        isHistoricalScrub: Boolean(snap.scrubber_timestamp),
        readOnlyNewerFormat: Boolean(snap.read_only_newer_format),
      }),
      ...(wb.pluginHost?.evaluateCardActionChips(node) ?? []).map((chip) => ({
        key: chip.key,
        label: chip.ctaText?.trim() ? chip.ctaText : chip.label,
        accentHex: chip.accentHex,
        icon: chip.icon,
        tooltip: chip.ctaText?.trim() && chip.ctaText !== chip.label ? chip.label : undefined,
        onActivate: () => chip.onClick(node),
      })),
    ],
  });

  const accentHex = statusAccentColor(
    effectiveStatus,
    branchId,
    "#38bdf8",
    node.class || node.kind,
    "#9A9892",
  );
  return { model, accentHex, effectiveStatus };
}

function switchCanvasWhatIfBranch(branchId: string, nodeId: string): void {
  setActiveBottomDockTab("what-if");
  applyBottomDockOpenState("click_inside");
  const nextBranch =
    !wb.showAllWhatIfBranches && wb.SNAP?.active_branch_id === branchId
      ? "main"
      : branchId;
  wb.showAllWhatIfBranches = false;
  const matched = getResolvedWhatIfDetails().find((d) => d.branch_id === nextBranch);
  void callIpc("set_active_branch", {
    branch_id: nextBranch,
    compare_with_main: true,
  }).then(() => {
    renderWhatIfBottomDock(true);
    revealOnCanvas({
      kind: "whatIf",
      focus:
        nextBranch === "main"
          ? { kind: "main", pivotNodeId: nodeId }
          : { kind: "branch", branchId: nextBranch, pivotNodeId: nodeId },
    });
  });
  showToast(
    nextBranch === "main"
      ? t("whatif.mainBranch")
      : `${t("whatif.branchSummaryPrefix")}${formatWhatIfFriendlyName(nextBranch, matched?.title)}`,
    "WHAT-IF",
  );
}

function handleWhatIfAction(whatIf: CardWhatIfAction, nodeId: string): void {
  if (whatIf.action === "append-step") {
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    openWhatIfStepModal({
      branchId: whatIf.branchId,
      defaultTargetNodeId: nodeId,
    });
    return;
  }
  if (whatIf.action === "create-branch") {
    setActiveBottomDockTab("what-if");
    applyBottomDockOpenState("click_inside");
    openCreateWhatIfModal(nodeId);
    return;
  }
  switchCanvasWhatIfBranch(whatIf.branchId, nodeId);
}

function NodeIdCopy({ id, title }: { id: string; title: string }) {
  const { copy, copiedKind, pendingKind, manual, dismissManual } = useCopyFeedback(id);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (manual?.canFocus) {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    }
  }, [manual]);

  if (manual?.canFocus) {
    return (
      <label className="ks-nd-id-manual">
        <span role="status">{t("card.copyIdManually")}</span>
        <input
          ref={field}
          readOnly
          value={id}
          onClick={ev => ev.currentTarget.select()}
          onBlur={dismissManual}
          onKeyDown={ev => {
            if (ev.key !== "Escape") return;
            ev.preventDefault();
            ev.stopPropagation();
            dismissManual();
            requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
          }}
        />
      </label>
    );
  }

  const copied = copiedKind === "id";
  const feedback = t("copy.done");
  return (
    <button
      ref={button}
      type="button"
      className="ks-nd-id-btn"
      data-nd-copy-id={id}
      title={title}
      aria-label={copied ? `${feedback} ${id}` : `${t("card.copyIdTip")} ${id}`}
      data-copied={copied}
      aria-busy={pendingKind === "id"}
      aria-live="polite"
      onClick={() => { if (!pendingKind) void copy("id", id); }}
    >
      <span className="ks-nd-id-feedback" data-label={feedback} aria-hidden={!copied}>
        {copied ? `${feedback} ` : null}
      </span>
      <span className="ks-nd-id-main">
        <span className="ks-nd-id-value">{id}</span>
        <CopyMark copied={copied} />
      </span>
    </button>
  );
}

export interface CanvasNodeDetailIslandProps {
  container?: HTMLElement | null;
}

export function CanvasNodeDetailIsland({ container }: CanvasNodeDetailIslandProps) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const lang = useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;
  const detailState = useStore(nodeDetailStore);
  const optimisticHighlighted = useStore(sidebarStore, (s) => s.optimisticHighlightedEntity);
  const avatarProjectKey = resolveEntityAvatarProjectKey(snap?.active_project_id);
  const projectAvatars = useStore(entityAvatarStore, (s) => s.byProject[avatarProjectKey]);

  const hostEl =
    container ??
    (typeof document !== "undefined" ? document.getElementById(CANVAS_NODE_DETAIL_HOST_ID) : null);

  const [metrics, setMetrics] = useState<CanvasStageMetrics>(() =>
    readStageMetrics(
      typeof document !== "undefined" ? document.getElementById("ks-graph-pane") : null,
    ),
  );
  const peekRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const wasPeekVisibleRef = useRef(false);

  // Observe `#ks-graph-pane` dimensions & stage/drawer/dock/sidebar attributes with zero per-frame work.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const paneEl = document.getElementById("ks-graph-pane");
    const stageEl = document.getElementById("unified-main-stage");
    const editorPaneEl = document.getElementById("ks-editor-pane");
    const workspaceEl = document.querySelector<HTMLElement>(".ks-workspace");

    const syncMetrics = () => {
      const next = readStageMetrics(paneEl);
      setMetrics((prev) =>
        prev.canvasWidth === next.canvasWidth &&
        prev.canvasHeight === next.canvasHeight &&
        prev.stageMode === next.stageMode &&
        prev.activeCanvasViewId === next.activeCanvasViewId &&
        prev.rightDrawerExpanded === next.rightDrawerExpanded &&
        prev.bottomDockOpen === next.bottomDockOpen &&
        prev.sidebarPinnedWidth === next.sidebarPinnedWidth
          ? prev
          : next,
      );
    };
    syncMetrics();

    const ro =
      typeof ResizeObserver !== "undefined" && paneEl ? new ResizeObserver(syncMetrics) : null;
    if (ro && paneEl) ro.observe(paneEl);

    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(syncMetrics) : null;
    const observeAttrs = (el: Element | null, attributeFilter: string[]) => {
      if (mo && el) mo.observe(el, { attributes: true, attributeFilter });
    };
    observeAttrs(stageEl, ["data-stage-mode", "data-drawer-state"]);
    observeAttrs(editorPaneEl, ["data-drawer-state"]);
    observeAttrs(paneEl, ["data-bottom-dock-open", "data-canvas-view", "data-test-canvas-width"]);
    observeAttrs(workspaceEl, ["data-sidebar-state", "style"]);

    window.addEventListener("resize", syncMetrics);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", syncMetrics);
    };
  }, [hostEl]);

  const highlightedEntity =
    optimisticHighlighted !== undefined
      ? optimisticHighlighted
      : (snap?.highlighted_entity ?? null);
  const cleanHighlightedEntity = extractEntityNameFromToken(highlightedEntity ?? "");

  const isCanvasVisible =
    Boolean(snap) &&
    metrics.stageMode === "canvas";

  const focusedNode = useMemo(
    () => (isCanvasVisible && snap ? resolveSceneNode(snap, detailState.focusedNodeId, detailState.focusedBranchId) : null),
    [isCanvasVisible, snap, detailState.focusedNodeId, detailState.focusedBranchId],
  );
  const focusedDetail = useMemo(
    () => (focusedNode && snap ? buildResolvedDetailData(snap, focusedNode) : null),
    // Include `lang` so localized labels update immediately on language switches.
    [focusedNode, snap, lang],
  );

  const peekNode = useMemo(() => {
    if (!isCanvasVisible || !snap || detailState.gestureSuppressed || !detailState.peekNodeId) {
      return null;
    }
    if (focusedNode && cleanNodeId(focusedNode.node_id) === detailState.peekNodeId &&
        (focusedNode.branch_id || "main") === (detailState.peekBranchId || "main")) {
      return null;
    }
    return resolveSceneNode(snap, detailState.peekNodeId, detailState.peekBranchId);
  }, [
    isCanvasVisible,
    snap,
    detailState.gestureSuppressed,
    detailState.peekNodeId,
    detailState.peekBranchId,
    focusedNode,
  ]);
  const peekDetail = useMemo(
    () => (peekNode && snap ? buildResolvedDetailData(snap, peekNode) : null),
    [peekNode, snap, lang],
  );

  const effectiveCanvasWidth = Math.max(0, metrics.canvasWidth - metrics.sidebarPinnedWidth);
  const dockMode: AdaptiveInspectorDockMode = resolveAdaptiveInspectorDockMode({
    canvasWidth: effectiveCanvasWidth,
    rightDrawerExpanded: metrics.rightDrawerExpanded,
  });
  const isNarrowBottom = effectiveCanvasWidth < NODE_INSPECTOR_NARROW_CANVAS_WIDTH;
  const inspectorOpen = Boolean(focusedDetail);
  const peekVisible = Boolean(peekDetail && detailState.peekAnchor);

  const focusedCleanId = focusedDetail?.model.cleanId ?? null;
  const [inspectorFreshReveal, setInspectorFreshReveal] = useState(false);
  const ndTabsRef = useRef<HTMLDivElement | null>(null);

  useSlidingTabIndicator(
    ndTabsRef,
    {
      isVisible: inspectorOpen && detailState.selectedNodeIds.length > 1,
      activeSelector: '.ks-nd-tab[data-active="true"]',
      axis: "both",
      scrollActiveIntoView: true,
    },
    [inspectorOpen, focusedCleanId, detailState.selectedNodeIds.length, lang],
  );

  useLayoutEffect(() => {
    if (!inspectorOpen || !focusedCleanId) {
      setInspectorFreshReveal(false);
      return;
    }
    setInspectorFreshReveal(true);
    const timer = setTimeout(() => {
      setInspectorFreshReveal(false);
    }, NODE_INSPECTOR_FRESH_REVEAL_MS);
    return () => clearTimeout(timer);
  }, [inspectorOpen, focusedCleanId]);

  const shouldSnapPeek = peekVisible && !wasPeekVisibleRef.current;
  useEffect(() => {
    wasPeekVisibleRef.current = peekVisible;
  }, [peekVisible]);

  const baseBottomInset = metrics.bottomDockOpen ? 152 : 84;
  const bottomInspectorClearance =
    peekVisible && inspectorOpen && dockMode === "bottom"
      ? (inspectorRef.current?.offsetHeight || (isNarrowBottom ? 320 : 268)) + 14
      : 0;

  const peekPlacement =
    peekVisible && detailState.peekAnchor
      ? computeHoverPeekPlacement({
          anchor: detailState.peekAnchor,
          viewportW: metrics.canvasWidth,
          viewportH: metrics.canvasHeight,
          cardW: HOVER_PEEK_CARD_WIDTH,
          cardH: peekRef.current?.offsetHeight || HOVER_PEEK_EST_HEIGHT,
          leftInset: metrics.sidebarPinnedWidth,
          rightInset:
            inspectorOpen && dockMode === "right" ? NODE_INSPECTOR_RIGHT_WIDTH + 24 : 0,
          topInset: metrics.activeCanvasViewId === "builtin" ? 48 : 92,
          bottomInset: baseBottomInset + bottomInspectorClearance,
        })
      : null;

  const stopCanvasEvent = (ev: React.SyntheticEvent) => {
    ev.stopPropagation();
  };

  const handleCloseInspector = () => {
    setSingleCanvasNodeSelection(null);
    renderAgentContextBar();
    renderSourceAndProvenanceBar();
  };

  const handleFocusMultiTab = (nodeId: string) => {
    syncCanvasSelectionState({
      selectedNodeIds: detailState.selectedNodeIds,
      pinnedDetailNodeIds: Array.from(wb.pinnedDetailNodeIds),
      focusedNodeId: nodeId,
    });
    renderAgentContextBar();
  };

  const handleRemoveMultiTab = (ev: React.MouseEvent, nodeId: string) => {
    ev.stopPropagation();
    const nextSelected = detailState.selectedNodeIds.filter((id) => id !== nodeId);
    const nextPinned = Array.from(wb.pinnedDetailNodeIds).filter((id) => id !== nodeId);
    const nextFocused =
      detailState.focusedNodeId === nodeId
        ? (nextSelected[nextSelected.length - 1] ?? null)
        : detailState.focusedNodeId;
    syncCanvasSelectionState({
      selectedNodeIds: nextSelected,
      pinnedDetailNodeIds: nextPinned,
      focusedNodeId: nextFocused,
    });
    renderAgentContextBar();
    renderSourceAndProvenanceBar();
  };

  const handleJumpToRelation = (rel: NodeCardRelation) => {
    if (rel.peerCaseId === null || rel.peerLineNumber === null) return;
    pushJumpReturnPoint();
    void selectNodeOnCanvas(rel.peerCaseId, rel.peerLineNumber, rel.peerId, false, false, false, rel.peerBranchId);
    revealOnCanvas(
      { kind: "node", nodeId: rel.peerId, branchId: rel.peerBranchId },
      { motionEnergy: 0.85 },
    );
    renderAgentContextBar();
  };

  const handleToggleEntityChip = (entityName: string) => {
    const clean = extractEntityNameFromToken(entityName);
    if (!clean) return;
    if (wb.hoveredEntityName !== null) {
      wb.hoveredEntityName = null;
      wakeCanvasFrameLoop();
    }
    const next = cleanHighlightedEntity === clean ? null : clean;
    setOptimisticHighlightedEntity(next);
    void callIpc("highlight_entity_thread", { entity_name: next });
    showToast(next ? `@${clean}` : "All Entities", "ENTITY");
    renderAgentContextBar();
  };

  const handleOpenSource = (rawSource: string, nodeId: string, branchId: string) => {
    pushJumpReturnPoint();
    void openSourceCitation(rawSource, nodeId, branchId);
  };

  const handleOpenInDoc = (model: NodeDetailCardModel) => {
    void selectNodeOnCanvas(model.caseId, model.lineNumber, model.cleanId, true, false, false, model.branchId);
  };

  const renderAvatarImg = (entityName: string, size = 14) => {
    const seedKey = normalizeEntitySeed(entityName);
    const avatarOverride = projectAvatars?.[seedKey] ?? null;
    const uri = renderEntityAvatarDataUri(entityName, size, avatarOverride);
    return (
      <img
        className="ks-nd-avatar"
        src={uri}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
    );
  };

  // Peek position and fresh-reveal updates do not change peer labels,
  // colors or destinations. A new snapshot or locale always refreshes them.
  const relationsContent = useMemo(() => {
    const model = focusedDetail?.model;
    if (!hostEl || !model) return null;
    const allUpstream = [
      ...model.relations.upstream,
      ...(model.relations.hiddenUpstream ?? []),
    ];
    const allDownstream = [
      ...model.relations.downstream,
      ...(model.relations.hiddenDownstream ?? []),
    ];
    if (allUpstream.length === 0 && allDownstream.length === 0) {
      return <div className="ks-nd-empty-hint">{t("card.noRelations")}</div>;
    }

    const renderRow = (rel: NodeCardRelation) => {
      const phrase = formatCardRelationPhrase(rel.relation, rel.direction);
      const canJump = rel.peerCaseId !== null && rel.peerLineNumber !== null;
      const peerNode = snap ? resolveSceneNode(snap, rel.peerId, rel.peerBranchId) : null;
      const peerAccent = peerNode
        ? statusAccentColor(
            statusAsOf(peerNode, snap?.scrubber_timestamp ?? null),
            peerNode.branch_id,
            "#38bdf8",
            peerNode.class || peerNode.kind,
            "#9A9892",
          )
        : rel.isNegative
          ? "#F43F5E"
          : "#9A9892";
      const relTooltip = rel.peerMissing
        ? tf("card.missingPeerTip", { id: `#${rel.peerId}` })
        : formatNodeIdHoverTooltip(rel.peerId, {
            includeContent: true,
            includePurpose: true,
            preferredBranchId: rel.peerBranchId,
          }) || `#${rel.peerId} ${rel.peerSnippet}`;
      return (
        <button
          key={`${rel.direction}::${rel.peerId}::${rel.relation}`}
          type="button"
          className="ks-nd-rel-row"
          data-nd-rel-peer={rel.peerId}
          data-missing={rel.peerMissing ? "true" : "false"}
          disabled={!canJump}
          title={relTooltip}
          onClick={() => handleJumpToRelation(rel)}
        >
          <span className="ks-nd-dot" style={{ background: peerAccent }} />
          {phrase.before ? (
            <span className="ks-nd-rel-word" data-negative={rel.isNegative ? "true" : "false"}>
              {phrase.before}
            </span>
          ) : null}
          <span className="ks-nd-rel-peer">{rel.peerSnippet}</span>
          {phrase.after ? (
            <span className="ks-nd-rel-word" data-negative={rel.isNegative ? "true" : "false"}>
              {phrase.after}
            </span>
          ) : null}
        </button>
      );
    };

    return (
      <div className="ks-nd-rel-list">
        {allUpstream.map(renderRow)}
        {allUpstream.length > 0 && allDownstream.length > 0 ? (
          <div className="ks-nd-rel-group-gap" aria-hidden="true" />
        ) : null}
        {allDownstream.map(renderRow)}
      </div>
    );
  }, [hostEl, focusedDetail, snap, lang]);

  const renderContextMeta = (model: NodeDetailCardModel, compact = false) => {
    const timeParts: string[] = [];
    if (model.dateLabel) timeParts.push(`${t("card.timeEvent")} ${model.dateLabel}`);
    if (model.recordedLabel && model.recordedLabel !== model.dateLabel) {
      timeParts.push(`${t("card.timeRecorded")} ${model.recordedLabel}`);
    }

    return (
      <>
        {model.entities.length > 0 ? (
          <div className="ks-nd-entity-chips">
            {model.entities.map((entityName) => {
              const clean = extractEntityNameFromToken(entityName);
              const isActive = Boolean(cleanHighlightedEntity && clean === cleanHighlightedEntity);
              return (
                <button
                  key={entityName}
                  type="button"
                  className="ks-nd-entity-chip"
                  data-nd-entity={entityName}
                  data-active={isActive ? "true" : "false"}
                  title={`@${entityName}`}
                  onClick={() => handleToggleEntityChip(entityName)}
                >
                  {renderAvatarImg(entityName, 14)}
                  <span className="ks-nd-entity-label">@{entityName}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {model.sources.length > 0 ? (
          <div className="ks-nd-source-list">
            {model.sources.map((spec) => (
              <button
                key={spec.raw}
                type="button"
                className="ks-nd-source-row"
                data-nd-source={spec.raw}
                title={spec.label}
                onClick={() => handleOpenSource(spec.raw, model.cleanId, model.branchId)}
              >
                <span className="ks-nd-dot" style={{ background: "#818cf8" }} />
                <span className="ks-nd-source-label">{spec.label}</span>
              </button>
            ))}
          </div>
        ) : model.originHint ? (
          <div className="ks-nd-origin-hint" data-nd-origin-hint="true">
            <span className="ks-nd-meta-icon" aria-hidden="true">
              <Icon name="sourceNote" />
            </span>
            <span>{model.originHint}</span>
          </div>
        ) : null}

        {!compact && (timeParts.length > 0 || model.invalidatedLabel || model.locationLabel) ? (
          <div className="ks-nd-meta-rows">
            {timeParts.length > 0 ? (
              <div className="ks-nd-meta-line">
                <span className="ks-nd-meta-icon" aria-hidden="true">
                  <Icon name="clock" />
                </span>
                <span className="ks-nd-mono">{timeParts.join(wb.currentLang === "zh" ? "，" : ", ")}</span>
              </div>
            ) : null}
            {model.invalidatedLabel ? (
              <div className="ks-nd-meta-line" data-tone="danger">
                <span className="ks-nd-meta-icon" aria-hidden="true">
                  <Icon name="octagonAlert" />
                </span>
                <span>
                  {t("card.timeFalsified")} {model.invalidatedLabel}
                  {model.relations.falsifiedBy
                    ? wb.currentLang === "zh"
                      ? `（${model.relations.falsifiedBy.peerSnippet}）`
                      : ` (${model.relations.falsifiedBy.peerSnippet})`
                    : ""}
                </span>
              </div>
            ) : null}
            {model.locationLabel ? (
              <button
                type="button"
                className="ks-nd-location-btn"
                data-nd-open-doc="true"
                title={t("card.openInDocTip")}
                data-ks-tooltip={`${model.locationLabel}\n${t("card.openInDocTip")}`}
                data-ks-tooltip-mode="always"
                data-ks-tooltip-mono="true"
                onClick={() => handleOpenInDoc(model)}
              >
                <Icon name="fileText" />
                <span>{model.locationLabel}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </>
    );
  };

  const resolveActionIcon = (act: NodeDetailCardModel["pluginActions"][number]): IconName => {
    if (act.icon && act.icon in Icons) return act.icon;
    if (act.key === "revalidate-stale") return "check";
    if (act.key === "cascade-invalidate") return "octagonAlert";
    if (act.key === "edit-node") return "edit";
    if (act.key === "promote-principle") return "scale";
    if (act.key.startsWith("risk-chip::")) return "shieldAlert";
    return "sparkles";
  };

  const renderWhatIfActions = (model: NodeDetailCardModel) => {
    const whatIfAccent = getWhatIfBranchVisualToken(model.whatIf.branchId).accentHex;
    const isMain = model.branchId === "main";
    if (isMain && model.pivotBranches.length >= 2) {
      return (
        <div className="ks-nd-wi-branches">
          <span className="ks-nd-wi-strip-label">{t("card.whatIfSectionTitle")}</span>
          <div className="ks-nd-wi-chips">
            {model.pivotBranches.map((b, idx) => {
              const tok = getWhatIfBranchVisualToken(b.branchId);
              return (
                <button
                  key={b.branchId}
                  type="button"
                  className="ks-nd-action-btn ks-nd-wi-chip"
                  data-nd-action={idx === 0 ? "what-if" : undefined}
                  data-nd-whatif-branch={b.branchId}
                  data-active={b.isActive ? "true" : "false"}
                  onClick={() => switchCanvasWhatIfBranch(b.branchId, model.cleanId)}
                >
                  <span
                    className="ks-nd-wi-dot"
                    style={{ backgroundColor: tok.accentHex }}
                  />
                  <span>{b.title}</span>
                </button>
              );
            })}
            <button
              type="button"
              className="ks-nd-action-btn ks-nd-wi-create"
              data-nd-action="what-if-create"
              onClick={() => openCreateWhatIfModal(model.cleanId)}
            >
              <Icon name="plus" className="ks-nd-action-icon" style={{ color: "#38bdf8" }} />
              <span>{t("card.whatIfCreateAnother")}</span>
            </button>
          </div>
        </div>
      );
    }

    const singlePivot = isMain && model.pivotBranches.length === 1 ? model.pivotBranches[0] : null;
    const showSecondaryCreate =
      isMain && (model.pivotBranches.length === 1 || Boolean(model.activeSimBranchId));

    return (
      <>
        <button
          type="button"
          className="ks-nd-action-btn"
          data-nd-action="what-if"
          data-active={singlePivot?.isActive ? "true" : undefined}
          onClick={() => handleWhatIfAction(model.whatIf, model.cleanId)}
        >
          {singlePivot ? (
            <span
              className="ks-nd-wi-dot"
              style={{
                backgroundColor: getWhatIfBranchVisualToken(singlePivot.branchId).accentHex,
              }}
            />
          ) : (
            <Icon name="gitBranch" className="ks-nd-action-icon" style={{ color: whatIfAccent }} />
          )}
          <span>{model.whatIf.label}</span>
        </button>
        {showSecondaryCreate ? (
          <button
            type="button"
            className="ks-nd-action-btn ks-nd-wi-create"
            data-nd-action="what-if-create"
            onClick={() => openCreateWhatIfModal(model.cleanId)}
          >
            <Icon name="plus" className="ks-nd-action-icon" style={{ color: "#38bdf8" }} />
            <span>{t("card.whatIfCreateAnother")}</span>
          </button>
        ) : null}
      </>
    );
  };

  const renderActions = (model: NodeDetailCardModel, accentHex: string) => {
    return (
      <>
        {renderWhatIfActions(model)}
        {model.pluginActions.map((act) => (
          <button
            key={act.key}
            type="button"
            className="ks-nd-action-btn"
            data-nd-action={act.key}
            title={act.tooltip}
            onClick={() => {
              void act.onActivate();
            }}
          >
            <Icon
              name={resolveActionIcon(act)}
              className="ks-nd-action-icon"
              style={{ color: act.accentHex || accentHex }}
            />
            <span>{act.label}</span>
          </button>
        ))}
        {model.locationLabel ? (
          <button
            type="button"
            className="ks-nd-action-btn"
            data-nd-action="open-doc"
            title={t("card.openInDocTip")}
            onClick={() => handleOpenInDoc(model)}
          >
            <Icon name="fileText" className="ks-nd-action-icon" style={{ color: "#818cf8" }} />
            <span>{t("card.openInDoc")}</span>
          </button>
        ) : null}
      </>
    );
  };

  const peekModel = peekDetail?.model ?? null;
  const focusedModel = focusedDetail?.model ?? null;
  const focusedAccent = focusedDetail?.accentHex ?? "#38bdf8";

  const multiSelectNodes = useMemo(() =>
    detailState.selectedNodeIds.length > 1 && snap
      ? detailState.selectedNodeIds
          .map((id) => {
            const nd = resolveSceneNode(snap, id, selectionBranchId(id));
            if (!nd) return null;
            const st = statusAsOf(nd, snap.scrubber_timestamp);
            const dot = statusAccentColor(
              st,
              nd.branch_id,
              "#38bdf8",
              nd.class || nd.kind,
              "#9A9892",
            );
            const summary = formatNodeHumanSummary(nd.node_id, 10, nd.branch_id);
            const tooltip = formatNodeIdHoverTooltip(nd.node_id, {
              includeContent: true,
              includePurpose: true,
              preferredBranchId: nd.branch_id,
            });
            return { id, dot, summary, tooltip };
          })
          .filter(
            (item): item is { id: string; dot: string; summary: string; tooltip: string } =>
              item !== null,
          )
      : [], [detailState.selectedNodeIds, snap, lang]);

  const hasMultiple = detailState.selectedNodeIds.length > 1;
  const selectedCount = hasMultiple ? multiSelectNodes.length : detailState.selectedNodeIds.length;
  const discussSelection = () => hooks.discussNodesWithAgent(
    hasMultiple ? multiSelectNodes.map(item => item.id) : detailState.selectedNodeIds,
  );

  if (!hostEl) return null;
  return createPortal(
    <>
      {/* 1. Gliding Whisper-Light Hover Peek Card (`pointer-events: none`) */}
      <div
        ref={peekRef}
        id="ks-node-hover-peek"
        className="ks-nd-peek"
        data-visible={peekVisible ? "true" : "false"}
        data-snap={shouldSnapPeek ? "true" : "false"}
        data-peek-node={peekModel?.cleanId ?? ""}
        data-peek-side={peekPlacement?.side ?? ""}
        aria-hidden={!peekVisible}
        style={
          peekPlacement
            ? { transform: `translate3d(${peekPlacement.x}px, ${peekPlacement.y}px, 0)` }
            : undefined
        }
      >
        {peekModel && peekDetail ? (
          <div className="ks-nd-peek-inner" key={`${peekModel.cleanId}::${detailState.peekSeq}`}>
            <div className="ks-nd-peek-head">
              <div className="ks-nd-peek-head-left">
                <span className="ks-nd-dot" style={{ background: peekDetail.accentHex }} />
                <span className="ks-nd-type">{peekModel.typeLabel}</span>
                <span className="ks-nd-status ks-status-chip" data-size="compact" data-tone={peekDetail.effectiveStatus}>
                  {peekModel.statusLabel}
                </span>
                {peekModel.badges.slice(0, 1).map((b) => (
                  <span
                    key={b.text}
                    className="ks-nd-badge"
                    style={{ color: b.accentHex, borderColor: `${b.accentHex}55` }}
                  >
                    {b.text}
                  </span>
                ))}
              </div>
              {peekModel.branchBadge ? (
                <span
                  className="ks-nd-badge"
                  style={{
                    color: peekModel.branchBadge.textHex,
                    borderColor: `${peekModel.branchBadge.accentHex}66`,
                  }}
                >
                  {peekModel.branchBadge.text}
                </span>
              ) : peekModel.dateLabel ? (
                <span className="ks-nd-mono">{peekModel.dateLabel}</span>
              ) : null}
            </div>

            <div className="ks-nd-peek-body" data-muted={peekModel.isContentMuted ? "true" : "false"}>
              {peekModel.content}
            </div>

            {peekModel.entities.length > 0 ||
            peekModel.relations.upstreamTotal > 0 ||
            peekModel.relations.downstreamTotal > 0 ||
            peekModel.sources.length > 0 ||
            peekModel.pivotCount > 0 ? (
              <div className="ks-nd-peek-meta">
                <div className="ks-nd-peek-entities">
                  {peekModel.entities.slice(0, 2).map((ent) => (
                    <span key={ent}>{renderAvatarImg(ent, 14)}</span>
                  ))}
                  {peekModel.entities.length > 0 ? (
                    <span className="ks-nd-peek-entity-names">
                      {peekModel.entities.slice(0, 2).join(wb.currentLang === "zh" ? "、" : ", ")}
                      {peekModel.entities.length > 2 ? ` +${peekModel.entities.length - 2}` : ""}
                    </span>
                  ) : null}
                </div>
                <div className="ks-nd-peek-counters">
                  {peekModel.relations.upstreamTotal > 0 ? (
                    <span className="ks-nd-counter">←{peekModel.relations.upstreamTotal}</span>
                  ) : null}
                  {peekModel.relations.downstreamTotal > 0 ? (
                    <span className="ks-nd-counter">→{peekModel.relations.downstreamTotal}</span>
                  ) : null}
                  {peekModel.sources.length > 0 ? (
                    <span className="ks-nd-counter">SRC {peekModel.sources.length}</span>
                  ) : null}
                  {peekModel.pivotCount > 0 ? (
                    <span className="ks-nd-counter">⑂{peekModel.pivotCount}</span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 2. Adaptive A1 Floating Node Inspector (Right Docked <-> Auto-Yield Bottom Dual-Column) */}
      <aside
        ref={inspectorRef}
        id="ks-node-detail-inspector"
        className="ks-nd-inspector"
        data-open={inspectorOpen ? "true" : "false"}
        data-fresh={inspectorFreshReveal ? "true" : "false"}
        data-dock-mode={dockMode}
        data-narrow={isNarrowBottom ? "true" : "false"}
        data-below-entity-pill={
          cleanHighlightedEntity && metrics.activeCanvasViewId === "builtin" ? "true" : "false"
        }
        data-multi-select={multiSelectNodes.length > 1 ? "true" : "false"}
        data-node-id={focusedModel?.cleanId ?? ""}
        aria-hidden={!inspectorOpen}
        onMouseDown={stopCanvasEvent}
        onClick={stopCanvasEvent}
        onWheel={stopCanvasEvent}
      >
        {focusedModel ? (
          <>
            {metrics.activeCanvasViewId === "builtin" && selectedCount > 0 ? (
              <div className="ks-nd-selection">
                <div className="ks-nd-selection-info">
                  <span role="status">{tf("canvas.selectionCount", { n: selectedCount })}</span>
                  <span>{t(selectedCount > 1 ? "canvas.toggleSelectionHint" : "canvas.multiSelectHint")}</span>
                </div>
                <div className="ks-nd-selection-actions">
                  <button
                    type="button"
                    className="ks-nd-action-btn"
                    data-nd-action="discuss"
                    title={t("canvas.discussSelectionTip")}
                    onClick={discussSelection}
                  >
                    <Icon name="chat" className="ks-nd-action-icon" />
                    {t("canvas.discussSelection")}
                  </button>
                  <button
                    type="button"
                    className="ks-nd-action-btn"
                    data-nd-action="mcp"
                    aria-haspopup="dialog"
                    title={t("canvas.copyMcpTip")}
                    onClick={openMcpSelection}
                  >
                    {t("canvas.copyMcp")}
                  </button>
                  <button
                    type="button"
                    className="ks-nd-action-btn"
                    data-nd-action="clear"
                    title={t("canvas.clearSelectionTip")}
                    onClick={handleCloseInspector}
                  >
                    {t("canvas.clearSelection")} <kbd>Esc</kbd>
                  </button>
                </div>
              </div>
            ) : null}
            {multiSelectNodes.length > 1 ? (
              <div ref={ndTabsRef} className="ks-nd-tabs" role="tablist">
                <span className="ks-tab-slider ks-nd-tab-slider" data-slot="tab-slider" aria-hidden="true" />
                {multiSelectNodes.map((item) => {
                  const isActive = item.id === detailState.focusedNodeId;
                  return (
                    <div
                      key={item.id}
                      role="tab"
                      aria-selected={isActive}
                      className="ks-nd-tab"
                      data-active={isActive ? "true" : "false"}
                      data-nd-tab={item.id}
                      title={item.tooltip}
                      onClick={() => handleFocusMultiTab(item.id)}
                    >
                      <span className="ks-nd-dot" style={{ background: item.dot }} />
                      <span className="ks-nd-tab-label">{item.summary}</span>
                      <button
                        type="button"
                        className="ks-nd-tab-remove"
                        aria-label={tf("card.removeSelectedTip", { id: item.summary })}
                        title={tf("card.removeSelectedTip", { id: `#${selectionNodeId(item.id)}` })}
                        onClick={(ev) => handleRemoveMultiTab(ev, item.id)}
                      >
                        <Icon name="close" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="ks-nd-header">
              <div className="ks-nd-header-left">
                <span className="ks-nd-dot" style={{ background: focusedAccent }} />
                <span className="ks-nd-type">{focusedModel.typeLabel}</span>
                <span className="ks-nd-status ks-status-chip" data-size="compact" data-tone={focusedDetail?.effectiveStatus}>
                  {focusedModel.statusLabel}
                </span>
                {focusedModel.branchBadge ? (
                  <span
                    className="ks-nd-badge"
                    style={{
                      color: focusedModel.branchBadge.textHex,
                      borderColor: `${focusedModel.branchBadge.accentHex}66`,
                    }}
                  >
                    {focusedModel.branchBadge.text}
                  </span>
                ) : null}
                {focusedModel.badges.map((b) => (
                  <span
                    key={b.text}
                    className="ks-nd-badge"
                    style={{ color: b.accentHex, borderColor: `${b.accentHex}55` }}
                  >
                    {b.text}
                  </span>
                ))}
              </div>
              <div className="ks-nd-header-right">
                <NodeIdCopy
                  key={JSON.stringify([snap?.active_project_id, snap?.active_project_root, focusedModel.branchId, focusedModel.idLabel])}
                  id={focusedModel.idLabel}
                  title={
                    formatNodeIdHoverTooltip(focusedModel.cleanId, {
                      includeContent: false,
                      includePurpose: true,
                      includeCopyHint: true,
                      preferredBranchId: focusedModel.branchId,
                    }) || t("card.copyIdTip")
                  }
                />
                <button
                  type="button"
                  className="ks-nd-close-btn"
                  id="ks-node-inspector-close-btn"
                  title={t("card.closeInspectorTip")}
                  aria-label={t("card.closeInspectorTip")}
                  onClick={handleCloseInspector}
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>

            <div
              className="ks-nd-swap"
              key={`${focusedModel.cleanId}::${focusedModel.branchId}::${dockMode}`}
            >
              {dockMode === "right" ? (
                <div className="ks-nd-scroll">
                  <div
                    className="ks-nd-body"
                    data-muted={focusedModel.isContentMuted ? "true" : "false"}
                  >
                    {focusedModel.content}
                  </div>

                  <div className="ks-nd-section">
                    <div className="ks-nd-section-title">{t("card.sectionCausal")}</div>
                    {relationsContent}
                  </div>

                  <div className="ks-nd-section">
                    <div className="ks-nd-section-title">{t("card.sectionContext")}</div>
                    {renderContextMeta(focusedModel, false)}
                  </div>
                </div>
              ) : (
                <div className="ks-nd-bottom-grid">
                  <div className="ks-nd-bottom-col ks-nd-bottom-col-left">
                    <div
                      className="ks-nd-body"
                      data-muted={focusedModel.isContentMuted ? "true" : "false"}
                    >
                      {focusedModel.content}
                    </div>
                    {renderContextMeta(focusedModel, true)}
                    {focusedModel.dateLabel || focusedModel.locationLabel ? (
                      <div className="ks-nd-meta-line">
                        {focusedModel.dateLabel ? (
                          <span className="ks-nd-mono">{focusedModel.dateLabel}</span>
                        ) : null}
                        {focusedModel.locationLabel ? (
                          <button
                            type="button"
                            className="ks-nd-location-btn"
                            data-nd-open-doc="true"
                            title={t("card.openInDocTip")}
                            data-ks-tooltip={`${focusedModel.locationLabel}\n${t("card.openInDocTip")}`}
                            data-ks-tooltip-mode="always"
                            data-ks-tooltip-mono="true"
                            onClick={() => handleOpenInDoc(focusedModel)}
                          >
                            <span>{focusedModel.locationLabel}</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="ks-nd-bottom-col ks-nd-bottom-col-right">
                    <div className="ks-nd-section-flush">
                      <div className="ks-nd-section-title">{t("card.sectionCausal")}</div>
                      {relationsContent}
                    </div>
                  </div>
                </div>
              )}

              <div className="ks-nd-actions">{renderActions(focusedModel, focusedAccent)}</div>
            </div>
          </>
        ) : null}
      </aside>
    </>,
    hostEl,
  );
}
