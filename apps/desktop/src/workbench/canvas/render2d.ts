// 2D workflow scene renderer.
import { resolveChineseNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  computeNodeBranchFocusProfile,
  filterAndOverlayCounterfactualScene,
  type NodeBranchFocusProfile,
  resolveWhatIfBranchesByPivot,
  shouldShowNodeInBranchView,
} from "../../diffAndWhatIf.ts";
import { evaluateCanvasDocScopeItem } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import type { EdgeCurveLayout, NodeSpatialLayout } from "../core/types.ts";
import {
  buildBranchFocusContext,
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { resolveNodeLinkedSources } from "../editor/citationModel.ts";
import { getTerritoryPaddingConfig, resolveAdaptive2DEdgePorts } from "../layout/layoutGeometry.ts";
import type { AdaptiveEdgePortPair2D, TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import {
  computeProjectSpatialLayout,
  computeTargetNodeOffsetInTerritory,
  getInterpolatedNodeWorldPos,
  getInterpolatedTerritoryBounds,
} from "../layout/projectLayout.ts";
import type {
  CardObstacleBox2D,
  WorldNodeHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "./canvasTypes.ts";
import { getCustomNodePosKey } from "./customPositions.ts";
import {
  drawRoundedRect,
  evalCubicBezier,
  lerpHexColor,
  statusAccentColor,
  truncateTextToWidth,
  wrapCjkTextCached,
} from "./drawPrimitives.ts";
import { computeObstacleAware2DSpline, stepEdgeSplineOffsets2D } from "./edgeSplines.ts";
import {
  type CanvasEdgeHighlightProfileResult,
  computeEdgeWeightSalience,
  computeSceneNodeWeights,
  createEdgeGradientOrColor,
  evaluateCanvasEdgeHighlightProfile,
  hexToRgba,
  resolveEdgeEndpointColors,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "./edgeStyling.ts";
import {
  clampExpandedCardBoxInWorld,
  computeAdaptiveDetailCardScale,
  computeLinkedSourcesBlockHeight,
  computePluginChipsBlockHeight,
  drawExpandedCardLinkedSources,
  drawExpandedCardPluginChips,
  drawExpandedCardWhatIfChip,
} from "./expandedCard.ts";
import {
  computeActiveSpotlightSet,
  computeNodeCanvasLayerRank,
  computeNodeDegreeStats,
  shouldExpandNodeDetailCard,
} from "./nodeRenderModel.ts";
import { stepNodeTemporalTransition } from "./nodeTemporal.ts";

// ============================================================================
// MODE A: 2D WORKFLOW GRAPH UI/UX
// (Multi-Layout + Free Dragging + Faded/Focus-Reactive Doc Territories + Selection-Only Chain Highlight)
// ============================================================================

export function render2DWorkflowScene(
  ctx: CanvasRenderingContext2D,
  theme: string,
  animTick: number,
  activelyDraggedNodeId: string | null = null,
  viewportW = 1280,
  viewportH = 800,
  activelyDraggedTerritoryId: string | null = null,
) {
  if (!wb.SNAP) return;
  const scrubDate = wb.SNAP.scrubber_timestamp;
  const spatialLayout2d = computeProjectSpatialLayout({ mode: "2d" });
  const territories = spatialLayout2d.territories;

  const getTerritoryScope = (tinfo: TerritoryLayoutInfo) =>
    evaluateCanvasDocScopeItem(
      wb.canvasScope,
      tinfo.case_id,
      tinfo.rel_path,
      wb.SNAP!.active_file_path,
      wb.SNAP!.vault_files,
      wb.sourceReturnBreadcrumb?.caseId,
    );

  if (wb.canvasScope === "file") {
    for (const selId of Array.from(wb.selectedNodeIds)) {
      const sNode = wb.SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === selId);
      if (
        sNode &&
        !evaluateCanvasDocScopeItem(
          wb.canvasScope,
          sNode.case_id,
          undefined,
          wb.SNAP.active_file_path,
          wb.SNAP.vault_files,
          wb.sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        wb.selectedNodeIds.delete(selId);
        wb.pinnedDetailNodeIds.delete(selId);
      }
    }
    if (wb.focusedNodeId) {
      const cleanFocus = wb.focusedNodeId.replace(/^#/, "");
      const fNode = wb.SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanFocus);
      if (
        fNode &&
        !evaluateCanvasDocScopeItem(
          wb.canvasScope,
          fNode.case_id,
          undefined,
          wb.SNAP.active_file_path,
          wb.SNAP.vault_files,
          wb.sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        const remaining = Array.from(wb.selectedNodeIds);
        wb.focusedNodeId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
        wb.focusedChainMode = wb.pinnedDetailNodeIds.size > 0;
      }
    }
    if (wb.hoveredNodeId) {
      const cleanHover = wb.hoveredNodeId.replace(/^#/, "");
      const hNode = wb.SNAP.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanHover);
      if (
        hNode &&
        !evaluateCanvasDocScopeItem(
          wb.canvasScope,
          hNode.case_id,
          undefined,
          wb.SNAP.active_file_path,
          wb.SNAP.vault_files,
          wb.sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        wb.hoveredNodeId = null;
      }
    }
    if (wb.hoveredTerritoryId) {
      const hTerr = territories.get(wb.hoveredTerritoryId);
      if (hTerr && !getTerritoryScope(hTerr).isSelectable) {
        wb.hoveredTerritoryId = null;
      }
    }
  }

  // Normal Click (`!shiftKey`) selects ONLY the clicked node (`selectedNodeIds = {id}`, unpinned detail card).
  // `Shift + Click` (`shiftKey`) performs Multi-Selection (`多选`): adds/toggles nodes in `selectedNodeIds`
  // and pins their expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
  const selectedCleanId = wb.focusedNodeId ? wb.focusedNodeId.replace(/^#/, "") : null;
  const hasSelection = wb.selectedNodeIds.size > 0 || selectedCleanId !== null;
  const isNodeSelected = (cleanId: string) =>
    wb.selectedNodeIds.has(cleanId) || cleanId === selectedCleanId;
  const spotlightSet = computeActiveSpotlightSet(selectedCleanId);
  const padCfg = getTerritoryPaddingConfig("2d");

  const CARD_W = 228;
  const CARD_H = 82;
  const filteredScene2d = filterAndOverlayCounterfactualScene(
    wb.SNAP.scene.nodes,
    wb.SNAP.scene.edges,
    wb.SNAP.active_branch_id,
    wb.showAllWhatIfBranches,
  );
  const nodeWeightsMap = computeSceneNodeWeights(
    filteredScene2d.renderableNodes,
    filteredScene2d.renderableEdges,
  );

  const nodeWorkflowCoords = new Map<
    string,
    {
      nodeWx: number;
      nodeWy: number;
      wx: number;
      wy: number;
      restCardW: number;
      restCardH: number;
      nodeWeight: number;
      scale2d: number;
      inPortX: number;
      inPortY: number;
      outPortX: number;
      outPortY: number;
      node: NodeSpatialLayout;
      effectiveStatus: string;
      smoothAccent: string;
      temporalPresence: number;
      temporalPulse: number;
      branchFocus: NodeBranchFocusProfile;
      inSpotlight: boolean;
      spotMix: number;
      emphMix: number;
      expandMix: number;
      hoverLift: number;
      isActiveDoc: boolean;
      isOtherDoc: boolean;
      isSelectable: boolean;
    }
  >();

  const territoryTotals = new Map<string, number>();
  const territoryCounter = new Map<string, number>();
  const territoryBounds = new Map<
    string,
    {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    }
  >();

  for (const [tid, tinfo] of territories.entries()) {
    territoryBounds.set(tid, {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      info: tinfo,
      nodeCount: 0,
      maxNodePresence: 0,
      hasFocusedOrHoveredNode: false,
    });
  }

  const mappedNodes: Array<{
    n: NodeSpatialLayout;
    territoryKey: string;
    isReachedAtScrubber: boolean;
  }> = [];
  for (const n of filteredScene2d.renderableNodes) {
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
    const isReachedAtScrubber =
      isBranchVisible &&
      !(
        scrubDate &&
        n.event_time &&
        n.event_time > scrubDate &&
        n.recorded_at > scrubDate
      );
    mappedNodes.push({ n, territoryKey, isReachedAtScrubber });
    if (isBranchVisible) {
      territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
    }
  }

  const branchFocusCtx = buildBranchFocusContext();
  const whatIfDetailsByBranch = new Map(
    getResolvedWhatIfDetails().map((d) => [d.branch_id, d]),
  );
  const territoryWhatIfLanes = new Map<
    string,
    Map<string, { minX: number; minY: number; maxX: number; maxY: number; count: number }>
  >();

  mappedNodes.forEach(({ n, territoryKey, isReachedAtScrubber }, globalIdx) => {
    const tinfo = territories.get(territoryKey)!;
    const scopeInfo = getTerritoryScope(tinfo);
    const isOtherDoc = scopeInfo.isDimmedOtherDoc;
    const isBranchVisible = shouldShowNodeInBranchView(
      n.branch_id,
      wb.SNAP?.active_branch_id,
      wb.showAllWhatIfBranches,
    );
    const localIdx = territoryCounter.get(territoryKey) ?? 0;
    if (isBranchVisible) {
      territoryCounter.set(territoryKey, localIdx + 1);
    }
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;

    let effectiveStatus = n.status;
    if (
      scrubDate &&
      n.status === "falsified" &&
      n.invalidated_at &&
      n.invalidated_at > scrubDate
    ) {
      effectiveStatus = "active";
    }

    const cleanId = n.node_id.replace(/^#/, "");
    const branchFocus = computeNodeBranchFocusProfile(cleanId, n.branch_id, branchFocusCtx);
    const targetAccentHex =
      wb.themeTransitionMix < 0.999 && wb.themeTransitionFrom !== theme
        ? lerpHexColor(
            statusAccentColor(effectiveStatus, n.branch_id, wb.themeTransitionFrom),
            statusAccentColor(effectiveStatus, n.branch_id, theme),
            wb.themeTransitionMix,
          )
        : statusAccentColor(effectiveStatus, n.branch_id, theme);
    const temporalKey = `${cleanId}::${n.branch_id}`;
    const temporalState = stepNodeTemporalTransition(
      wb.nodeTemporalStateMap.get(temporalKey),
      isReachedAtScrubber,
      targetAccentHex,
      wb.lastFrameDt,
    );
    wb.nodeTemporalStateMap.set(temporalKey, temporalState);
    if (temporalState.presence < 0.012 && !isReachedAtScrubber) {
      return;
    }
    const smoothPresence =
      temporalState.presence * temporalState.presence * (3 - 2 * temporalState.presence);
    const slicePulseLift = Math.sin(temporalState.pulse * Math.PI) * 4.5;
    const entranceLift = (1.0 - smoothPresence) * 9.0;

    const isHovered = !isOtherDoc && isReachedAtScrubber && cleanId === wb.hoveredNodeId;
    const isSelected = !isOtherDoc && isReachedAtScrubber && isNodeSelected(cleanId);
    const isShiftPinned = !isOtherDoc && isReachedAtScrubber && wb.pinnedDetailNodeIds.has(cleanId);

    // Item 5: Single-node hover lift animation (only the hovered node itself floats upward!)
    const curLift = wb.nodeHoverLiftMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 0;
    const targetLift = isHovered ? 6.5 : isSelected ? 3.0 : 0;
    const nextLift = curLift + (targetLift - curLift) * 0.24;
    wb.nodeHoverLiftMap.set(`2d::${cleanId}::${n.branch_id}`, nextLift);

    // Item 4: Check custom dragged node position first; otherwise use layout algorithm position
    const customKey = getCustomNodePosKey(cleanId, n.branch_id, "2d");
    const customPos = wb.customNodePosMap.get(customKey);
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      localIdx,
      totalInTerritory,
      globalIdx,
      "2d",
      spatialLayout2d.nodeOffsets,
    );
    const targetCardX = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const targetCardY = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const isBeingDragged =
      activelyDraggedNodeId === cleanId || activelyDraggedTerritoryId === territoryKey;
    const smoothPos = getInterpolatedNodeWorldPos(
      `2d::${cleanId}::${n.branch_id}`,
      targetCardX,
      targetCardY,
      isBeingDragged,
    );
    const baseCardX = smoothPos.wx;
    const baseCardY = smoothPos.wy;
    const cardX = baseCardX;
    const cardY = baseCardY - nextLift - slicePulseLift + entranceLift;

    const bnd = territoryBounds.get(territoryKey);
    if (bnd) {
      if (isReachedAtScrubber) {
        bnd.nodeCount++;
      }
      bnd.maxNodePresence = Math.max(bnd.maxNodePresence, smoothPresence);
      if (isHovered || isSelected || temporalState.pulse > 0.25) {
        bnd.hasFocusedOrHoveredNode = true;
      }
      const extraSwimlaneTop2d = n.branch_id && n.branch_id !== "main" ? 24 : 0;
      bnd.minX = Math.min(bnd.minX, baseCardX - padCfg.padX);
      bnd.minY = Math.min(bnd.minY, baseCardY - padCfg.padTop - extraSwimlaneTop2d);
      bnd.maxX = Math.max(bnd.maxX, baseCardX + CARD_W + padCfg.padX);
      bnd.maxY = Math.max(bnd.maxY, baseCardY + CARD_H + padCfg.padBottom);
    }

    if (n.branch_id && n.branch_id !== "main" && isReachedAtScrubber) {
      let byBranch = territoryWhatIfLanes.get(territoryKey);
      if (!byBranch) {
        byBranch = new Map();
        territoryWhatIfLanes.set(territoryKey, byBranch);
      }
      const laneBnd = byBranch.get(n.branch_id) ?? {
        minX: Number.POSITIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
        count: 0,
      };
      laneBnd.minX = Math.min(laneBnd.minX, baseCardX);
      laneBnd.minY = Math.min(laneBnd.minY, baseCardY);
      laneBnd.maxX = Math.max(laneBnd.maxX, baseCardX + CARD_W);
      laneBnd.maxY = Math.max(laneBnd.maxY, baseCardY + CARD_H);
      laneBnd.count++;
      byBranch.set(n.branch_id, laneBnd);
    }

    const inSpotlight = !isOtherDoc && (!spotlightSet || spotlightSet.has(cleanId));
    const isHighlightedEntity =
      !isOtherDoc &&
      Boolean(wb.SNAP?.highlighted_entity && n.content.includes(wb.SNAP.highlighted_entity));
    const prevSpotMix = wb.nodeSpotlightMixMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 1.0;
    const targetSpotMix = isOtherDoc ? 0.0 : inSpotlight ? 1.0 : 0.0;
    const nextSpotMix = prevSpotMix + (targetSpotMix - prevSpotMix) * 0.20;
    wb.nodeSpotlightMixMap.set(`2d::${cleanId}::${n.branch_id}`, nextSpotMix);

    const prevEmphMix = wb.nodeEmphasisMixMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const baseTargetEmph = isSelected
      ? 1.0
      : isHovered
        ? 0.85
        : Boolean(spotlightSet) && inSpotlight
          ? 0.86
          : isHighlightedEntity
            ? 0.80
            : branchFocus.emphasisBoost;
    const targetEmphMix = Math.max(baseTargetEmph, isOtherDoc ? 0.0 : temporalState.pulse * 0.72);
    const nextEmphMix = prevEmphMix + (targetEmphMix - prevEmphMix) * 0.22;
    wb.nodeEmphasisMixMap.set(`2d::${cleanId}::${n.branch_id}`, nextEmphMix);

    const prevExpandMix = wb.nodeInfoExpandMap.get(`2d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const targetExpandMix =
      shouldExpandNodeDetailCard({
        isSelectable: scopeInfo.isSelectable,
        isHovered,
        isSelected,
        isShiftPinned,
        isHighlightedEntity,
      }) ||
      (Boolean(wb.SNAP?.highlighted_entity) && isSelected)
        ? 1.0
        : 0.0;
    const nextExpandMix = prevExpandMix + (targetExpandMix - prevExpandMix) * 0.20;
    wb.nodeInfoExpandMap.set(`2d::${cleanId}::${n.branch_id}`, nextExpandMix);

    const weightProfile = nodeWeightsMap.get(cleanId);
    const nodeWeight = weightProfile?.weight ?? 0;
    const scale2d = weightProfile?.scale2d ?? 1.0;
    const restCardW = Math.round(CARD_W * scale2d);
    const restCardH = Math.round(CARD_H * (0.97 + 0.08 * nodeWeight));
    const restOffsetX = (CARD_W - restCardW) * 0.5;

    const entry = {
      nodeWx: baseCardX,
      nodeWy: baseCardY,
      wx: cardX,
      wy: cardY,
      restCardW,
      restCardH,
      nodeWeight,
      scale2d,
      inPortX: cardX + restOffsetX,
      inPortY: cardY + CARD_H * 0.5,
      outPortX: cardX + restOffsetX + restCardW,
      outPortY: cardY + CARD_H * 0.5,
      node: n,
      effectiveStatus,
      smoothAccent: temporalState.accentHex,
      temporalPresence: smoothPresence,
      temporalPulse: temporalState.pulse,
      branchFocus,
      inSpotlight,
      spotMix: nextSpotMix,
      emphMix: nextEmphMix,
      expandMix: nextExpandMix,
      hoverLift: nextLift + slicePulseLift,
      isActiveDoc: scopeInfo.isActiveDoc,
      isOtherDoc,
      isSelectable: scopeInfo.isSelectable && smoothPresence > 0.45,
    };

    nodeWorkflowCoords.set(`${cleanId}::${n.branch_id}`, entry);
    if (n.branch_id === "main") {
      nodeWorkflowCoords.set(cleanId, entry);
    }
  });

  const viewCenterWorldX = (viewportW * 0.44 - wb.panX) / wb.zoom;
  const viewCenterWorldY = (viewportH * 0.48 - wb.panY) / wb.zoom;

  // 1. Render 2D Document Territory Ranges (Item 3: Faded by default, Highlighted on Focus, Zero Header Overflow)
  const nextTerritoryBoxes: WorldTerritoryHitBox[] = [];
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  for (const [tid, bnd] of territoryBounds.entries()) {
    if (!Number.isFinite(bnd.minX) || (bnd.nodeCount === 0 && bnd.maxNodePresence < 0.08)) {
      continue;
    }
    const smoothBnd = getInterpolatedTerritoryBounds(
      `2d::bnd::${tid}`,
      bnd.minX,
      bnd.minY,
      bnd.maxX,
      bnd.maxY,
      activelyDraggedTerritoryId === tid || Boolean(activelyDraggedNodeId),
    );
    const gx = smoothBnd.minX;
    const gy = smoothBnd.minY;
    const gw = Math.max(260, smoothBnd.maxX - smoothBnd.minX);
    const gh = Math.max(150, smoothBnd.maxY - smoothBnd.minY);
    const scopeInfo = getTerritoryScope(bnd.info);
    const isActiveDoc = scopeInfo.isActiveDoc;
    const isOtherDoc = scopeInfo.isDimmedOtherDoc;

    // Check if this territory is in viewport focus or hovered/selected
    const centerDist = Math.hypot(
      gx + gw * 0.5 - viewCenterWorldX,
      gy + gh * 0.5 - viewCenterWorldY,
    );
    const isViewportFocused = centerDist < 420 && wb.zoom >= 0.85;
    const isTerritoryFocused =
      !isOtherDoc &&
      (bnd.hasFocusedOrHoveredNode ||
        wb.hoveredTerritoryId === tid ||
        activelyDraggedTerritoryId === tid ||
        (wb.hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = wb.territoryFocusAlphaMap.get(`2d::${tid}`) ?? 0.15;
    const targetFocus = isOtherDoc ? 0.0 : isTerritoryFocused ? 1.0 : isActiveDoc ? 0.25 : 0.0;
    const focusAlpha = prevFocus + (targetFocus - prevFocus) * 0.16;
    wb.territoryFocusAlphaMap.set(`2d::${tid}`, focusAlpha);

    if (bnd.nodeCount > 0) {
      nextTerritoryBoxes.push({
        case_id: bnd.info.case_id,
        rel_path: bnd.info.rel_path,
        title: bnd.info.title,
        wx: gx,
        wy: gy,
        ww: gw,
        wh: gh,
        headerWx: gx + 6,
        headerWy: gy + 6,
        headerWw: Math.max(80, gw - 12),
        headerWh: 30,
        isActiveDoc,
        isSelectable: scopeInfo.isSelectable,
      });
    }

    ctx.save();
    ctx.globalAlpha = bnd.nodeCount > 0 ? 1.0 : bnd.maxNodePresence;
    // Clip to territory rounded rect so nothing ever bleeds outside the doc range
    drawRoundedRect(ctx, gx, gy, gw, gh, 10);
    ctx.fillStyle = isOtherDoc
      ? "rgba(12, 13, 18, 0.07)"
      : `rgba(14, 15, 22, ${(0.12 + focusAlpha * 0.28).toFixed(3)})`;
    ctx.fill();

    const isPrinciple = bnd.info.kind === "principle";
    ctx.strokeStyle = isOtherDoc
      ? "rgba(148, 163, 184, 0.032)"
      : isPrinciple
        ? `rgba(245, 158, 11, ${(0.07 + focusAlpha * 0.26).toFixed(3)})`
        : `rgba(255, 255, 255, ${(0.038 + focusAlpha * 0.14).toFixed(3)})`;
    ctx.lineWidth = isOtherDoc ? 1 : 1 + focusAlpha * 0.4;
    ctx.stroke();
    ctx.clip();

    // Top Info Bar inside 2D Doc Territory (strictly clipped & dynamically truncated -> zero overflow!)
    const hdrX = gx + 8;
    const hdrY = gy + 8;
    const hdrW = Math.max(80, gw - 16);
    const hdrH = 26;
    const isHeaderActive =
      !isOtherDoc && (wb.hoveredTerritoryHeaderId === tid || activelyDraggedTerritoryId === tid);

    ctx.fillStyle = isOtherDoc
      ? "rgba(18, 19, 25, 0.12)"
      : isHeaderActive
        ? "rgba(38, 40, 58, 0.72)"
        : `rgba(22, 23, 33, ${(0.18 + focusAlpha * 0.42).toFixed(3)})`;
    drawRoundedRect(ctx, hdrX, hdrY, hdrW, hdrH, 6);
    ctx.fill();
    if (isHeaderActive) {
      ctx.strokeStyle = isPrinciple ? "rgba(245, 158, 11, 0.38)" : "rgba(255, 255, 255, 0.20)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    const contentAlpha = isOtherDoc ? 0.24 : 0.42 + focusAlpha * 0.52;
    ctx.save();
    ctx.beginPath();
    ctx.rect(hdrX + 4, hdrY, hdrW - 8, hdrH);
    ctx.clip();
    ctx.globalAlpha = contentAlpha;

    // 1) Compact Left Kind Badge Pill
    const badgeLabel = isPrinciple ? "PRINCIPLE" : "CASE";
    ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
    const badgeW = ctx.measureText(badgeLabel).width + 12;
    ctx.fillStyle = isOtherDoc
      ? "rgba(148, 163, 184, 0.08)"
      : isPrinciple
        ? "rgba(245, 158, 11, 0.18)"
        : "rgba(255, 255, 255, 0.07)";
    drawRoundedRect(ctx, hdrX + 6, hdrY + 5, badgeW, 16, 4);
    ctx.fill();
    ctx.fillStyle = isOtherDoc ? "#64748B" : isPrinciple ? "#FBBF24" : "#A1A1AA";
    ctx.fillText(badgeLabel, hdrX + 12, hdrY + 16);

    // 2) Right Metadata (only show path if territory is wide enough, otherwise compact node count)
    const rightMetaText =
      hdrW > 430 ? `${bnd.info.rel_path} · ${bnd.nodeCount}` : `${bnd.nodeCount}N`;
    ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
    const rightMetaW = ctx.measureText(rightMetaText).width;
    ctx.fillStyle = "#71717A";
    ctx.fillText(rightMetaText, hdrX + hdrW - rightMetaW - 8, hdrY + 16.5);

    // 3) Truncated Document Title in between (guaranteed zero overlap / zero overflow)
    const titleStartX = hdrX + 6 + badgeW + 8;
    const maxTitleW = Math.max(24, hdrX + hdrW - rightMetaW - 18 - titleStartX);
    ctx.fillStyle = isOtherDoc ? "#71717A" : "#F4F4F6";
    ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const fittedTitle = truncateTextToWidth(ctx, bnd.info.title, maxTitleW);
    ctx.fillText(fittedTitle, titleStartX, hdrY + 16.8);

    ctx.restore();

    // 4) Counterfactual Parallel Swimlane Sub-Zones (`what-if/*`) inside 2D Territory
    const lanesForTerr = territoryWhatIfLanes.get(tid);
    if (lanesForTerr && lanesForTerr.size > 0) {
      for (const [branchId, laneBnd] of lanesForTerr.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch.get(branchId);
        const laneHeaderKey = `whatif-lane-2d::${tid}::${branchId}`;
        const isLaneHovered =
          wb.hoveredWhatIfBranchId === branchId ||
          wb.hoveredSwimlaneHeaderKey === laneHeaderKey ||
          wb.hoveredWhatIfChipKey === laneHeaderKey ||
          wb.activelyDraggedSwimlaneKey === laneHeaderKey;
        const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx);

        const lx = Math.max(gx + 8, laneBnd.minX - 14);
        const ly = Math.max(gy + 40, laneBnd.minY - 38);
        const lw = Math.min(gx + gw - 8 - lx, Math.max(236, laneBnd.maxX - laneBnd.minX + 28));
        const lh = Math.min(gy + gh - 8 - ly, Math.max(124, laneBnd.maxY - laneBnd.minY + 50));

        ctx.save();
        ctx.globalAlpha = (isOtherDoc ? 0.25 : 0.88) * laneFocusProfile.alphaMultiplier;
        ctx.fillStyle = isOtherDoc ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill;
        ctx.strokeStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.14)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.laneBorder;
        ctx.lineWidth = isLaneHovered ? 1.45 : 1.15;
        ctx.setLineDash([7, 4]);
        drawRoundedRect(ctx, lx, ly, lw, lh, 8);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        // Swimlane Header Bar aligned with 2D Territory Header Typography (`[● WHAT-IF]` + `Plus Jakarta Sans` Title + Right Meta)
        const laneHdrX = lx + 6;
        const laneHdrY = ly + 5;
        const laneHdrW = Math.max(80, lw - 12);
        const laneHdrH = 24;
        if (isLaneHovered && !isOtherDoc) {
          ctx.fillStyle = hexToRgba(wiToken.accentHex, 0.14);
          ctx.strokeStyle = hexToRgba(wiToken.accentHex, 0.42);
          ctx.lineWidth = 1;
          drawRoundedRect(ctx, laneHdrX, laneHdrY, laneHdrW, laneHdrH, 5.5);
          ctx.fill();
          ctx.stroke();
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(laneHdrX + 2, laneHdrY, laneHdrW - 4, laneHdrH);
        ctx.clip();

        // 1) Compact Left `[● WHAT-IF]` Badge Pill
        const laneBadgeLabel = "WHAT-IF";
        ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
        const laneBadgeW = ctx.measureText(laneBadgeLabel).width + 19;
        ctx.fillStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.08)"
          : isLaneHovered
            ? hexToRgba(wiToken.accentHex, 0.28)
            : wiToken.badgeBg;
        ctx.strokeStyle = isOtherDoc
          ? "rgba(148, 163, 184, 0.16)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.badgeBorder;
        ctx.lineWidth = 0.9;
        drawRoundedRect(ctx, laneHdrX + 4, laneHdrY + 4, laneBadgeW, 16, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isOtherDoc ? "#64748B" : wiToken.accentHex;
        ctx.beginPath();
        ctx.arc(laneHdrX + 10.5, laneHdrY + 12, 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isOtherDoc ? "#64748B" : isLaneHovered ? "#FFFFFF" : wiToken.textHex;
        ctx.fillText(laneBadgeLabel, laneHdrX + 16.5, laneHdrY + 15);

        // 2) Right Metadata (`#<pivot> · <N>N` or `<N>N`)
        const pivotClean = wiDetail?.pivot_node_id?.replace(/^#/, "");
        const laneRightMeta =
          pivotClean && laneHdrW > 300
            ? `#${pivotClean} · ${laneBnd.count}N`
            : `${laneBnd.count}N`;
        ctx.font = `500 10px "JetBrains Mono", "SF Mono", monospace`;
        const laneRightMetaW = ctx.measureText(laneRightMeta).width;
        ctx.fillStyle = isOtherDoc ? "#64748B" : "#94A3B8";
        ctx.fillText(
          laneRightMeta,
          laneHdrX + laneHdrW - laneRightMetaW - 6,
          laneHdrY + 15.5,
        );

        // 3) Truncated Swimlane Title in between (`600 12px Plus Jakarta Sans` matching Territory Title)
        const friendlyName = formatWhatIfFriendlyName(branchId, wiDetail?.title);
        const laneTitleStartX = laneHdrX + 4 + laneBadgeW + 8;
        const maxLaneTitleW = Math.max(
          24,
          laneHdrX + laneHdrW - laneRightMetaW - 14 - laneTitleStartX,
        );
        ctx.fillStyle = isOtherDoc ? "#71717A" : isLaneHovered ? "#FFFFFF" : "#F4F4F6";
        ctx.font = `600 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
        ctx.fillText(
          truncateTextToWidth(ctx, friendlyName, maxLaneTitleW),
          laneTitleStartX,
          laneHdrY + 15.8,
        );
        ctx.restore();

        nextSwimlaneHeaderHitBoxes.push({
          key: laneHeaderKey,
          case_id: tid,
          branch_id: branchId,
          pivot_node_id: pivotClean || "",
          wx: laneHdrX,
          wy: laneHdrY,
          ww: laneHdrW,
          wh: laneHdrH,
          isSelectable: scopeInfo.isSelectable,
        });
        ctx.restore();
      }
    }

    ctx.restore();
  }
  wb.renderedTerritoryHitBoxes = nextTerritoryBoxes;

  const nodePos2d = new Map<string, { wx: number; wy: number; wz: number }>();
  for (const [, item] of nodeWorkflowCoords.entries()) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    if (!nodePos2d.has(cleanId) || item.node.branch_id === "main") {
      nodePos2d.set(cleanId, { wx: item.wx, wy: item.wy, wz: 0 });
    }
  }
  wb.pluginHost?.drawCanvasOverlays("under-nodes", {
    ctx,
    mode: "2d",
    zoom: wb.zoom,
    panX: wb.panX,
    panY: wb.panY,
    animTick,
    snapshot: wb.SNAP,
    nodePositions: nodePos2d,
    projectPoint: (wx, wy) => ({ x: wx, y: wy }),
  });

  // 2. Render Obstacle-Aware & Port-Fanned 2D Workflow Splines (Zero Card Body Pass-Through)
  const sceneCardObstacles2D: CardObstacleBox2D[] = [];
  const cardObstacleByCleanId = new Map<string, CardObstacleBox2D>();
  const seenObstacleKeys = new Set<string>();
  for (const [, item] of nodeWorkflowCoords.entries()) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const dedupKey = `${cleanId}::${item.node.branch_id}`;
    if (seenObstacleKeys.has(dedupKey) || item.temporalPresence < 0.15) continue;
    seenObstacleKeys.add(dedupKey);
    const restOffsetX = (CARD_W - item.restCardW) * 0.5;
    const restOffsetY = (CARD_H - item.restCardH) * 0.5;
    const box: CardObstacleBox2D = {
      id: cleanId,
      x: item.wx + restOffsetX,
      y: item.wy + restOffsetY,
      w: item.restCardW,
      h: item.restCardH,
    };
    sceneCardObstacles2D.push(box);
    if (!cardObstacleByCleanId.has(cleanId) || item.node.branch_id === "main") {
      cardObstacleByCleanId.set(cleanId, box);
    }
  }

  // Precompute canonical Left-Input / Right-Output edge port pairs and per-port tangent fan-out offsets
  const resolvedPortPairByEdge = new Map<string, AdaptiveEdgePortPair2D>();
  const outgoingEdgesByNodePort = new Map<string, Array<{ edgeId: string; sortCoord: number }>>();
  const incomingEdgesByNodePort = new Map<string, Array<{ edgeId: string; sortCoord: number }>>();

  for (const e of filteredScene2d.renderableEdges) {
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, wb.SNAP.active_branch_id, wb.showAllWhatIfBranches) &&
      !nodeWorkflowCoords.has(`${sClean}::${e.branch_id}`) &&
      !nodeWorkflowCoords.has(`${tClean}::${e.branch_id}`)
    ) {
      continue;
    }
    const s = nodeWorkflowCoords.get(`${sClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(sClean);
    const tNode =
      nodeWorkflowCoords.get(`${tClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(tClean);
    if (!s || !tNode) continue;
    const edgeId = `${sClean}->${tClean}::${e.branch_id}`;
    const sBox = cardObstacleByCleanId.get(sClean) ?? {
      id: sClean,
      x: s.wx + (CARD_W - s.restCardW) * 0.5,
      y: s.wy + (CARD_H - s.restCardH) * 0.5,
      w: s.restCardW,
      h: s.restCardH,
    };
    const tBox = cardObstacleByCleanId.get(tClean) ?? {
      id: tClean,
      x: tNode.wx + (CARD_W - tNode.restCardW) * 0.5,
      y: tNode.wy + (CARD_H - tNode.restCardH) * 0.5,
      w: tNode.restCardW,
      h: tNode.restCardH,
    };
    const portPair = resolveAdaptive2DEdgePorts(sBox, tBox, wb.activeLayoutAlgo);
    resolvedPortPairByEdge.set(edgeId, portPair);

    const outKey = `${sClean}::${portPair.sourceSide}`;
    const outList = outgoingEdgesByNodePort.get(outKey) ?? [];
    outList.push({ edgeId, sortCoord: portPair.ty });
    outgoingEdgesByNodePort.set(outKey, outList);

    const inKey = `${tClean}::${portPair.targetSide}`;
    const inList = incomingEdgesByNodePort.get(inKey) ?? [];
    inList.push({ edgeId, sortCoord: portPair.sy });
    incomingEdgesByNodePort.set(inKey, inList);
  }

  const outFanOffsetMap = new Map<string, number>();
  for (const [, list] of outgoingEdgesByNodePort.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord);
    list.forEach((item, idx) => {
      const rankOffset = idx - (list.length - 1) * 0.5;
      outFanOffsetMap.set(item.edgeId, Math.max(-22, Math.min(22, rankOffset * 12)));
    });
  }
  const inFanOffsetMap = new Map<string, number>();
  for (const [, list] of incomingEdgesByNodePort.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord);
    list.forEach((item, idx) => {
      const rankOffset = idx - (list.length - 1) * 0.5;
      inFanOffsetMap.set(item.edgeId, Math.max(-22, Math.min(22, rankOffset * 12)));
    });
  }

  const effectiveSelectedCount2d =
    wb.selectedNodeIds.size > 0 ? wb.selectedNodeIds.size : selectedCleanId ? 1 : 0;
  const preparedEdges2d: Array<{
    orderIdx: number;
    drawRank: number;
    e: EdgeCurveLayout;
    s: NonNullable<ReturnType<typeof nodeWorkflowCoords.get>>;
    tNode: NonNullable<ReturnType<typeof nodeWorkflowCoords.get>>;
    sClean: string;
    tClean: string;
    touchesOtherDoc: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: ReturnType<typeof computeEdgeWeightSalience>;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
  }> = [];

  filteredScene2d.renderableEdges.forEach((e, orderIdx) => {
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, wb.SNAP!.active_branch_id, wb.showAllWhatIfBranches) &&
      !nodeWorkflowCoords.has(`${sClean}::${e.branch_id}`) &&
      !nodeWorkflowCoords.has(`${tClean}::${e.branch_id}`)
    ) {
      return;
    }
    const s = nodeWorkflowCoords.get(`${sClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(sClean);
    const tNode =
      nodeWorkflowCoords.get(`${tClean}::${e.branch_id}`) ?? nodeWorkflowCoords.get(tClean);
    if (!s || !tNode) return;

    const touchesOtherDoc = s.isOtherDoc || tNode.isOtherDoc;
    const bothOtherDoc = s.isOtherDoc && tNode.isOtherDoc;
    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const isWhatIf = e.branch_id !== "main";
    const wiEdgeToken = isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered = !touchesOtherDoc && wb.hoveredNodeId !== null && sClean === wb.hoveredNodeId;
    const isTargetHovered = !touchesOtherDoc && wb.hoveredNodeId !== null && tClean === wb.hoveredNodeId;

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const edgeSalience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
    const edgeKey = `2d::${sClean}->${tClean}::${e.branch_id}`;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "2d",
      isDimmedOtherDoc: touchesOtherDoc,
      bothOtherDoc,
      hasSelection,
      selectedCount: effectiveSelectedCount2d,
      isSourceSelected,
      isTargetSelected,
      isSourceHovered,
      isTargetHovered,
      hasActiveSpotlight: Boolean(spotlightSet),
      sourceInSpotlight: s.inSpotlight,
      targetInSpotlight: tNode.inSpotlight,
      sourceSpotMix: s.spotMix,
      targetSpotMix: tNode.spotMix,
      sourceEmphMix: s.emphMix,
      targetEmphMix: tNode.emphMix,
      sourceTemporalPresence: s.temporalPresence,
      targetTemporalPresence: tNode.temporalPresence,
      sourceTemporalPulse: s.temporalPulse,
      targetTemporalPulse: tNode.temporalPulse,
      edgeBranchAlpha,
      backboneWeight: edgeSalience.backboneWeight,
      idleHighlightBoost: edgeSalience.idleHighlightBoost,
      isWhatIf,
      edgeIntensity: wb.activeEdgeIntensity,
      sourceNodeWeight: s.nodeWeight,
      targetNodeWeight: tNode.nodeWeight,
      prevHighlight: wb.edgeHighlightMixMap.get(edgeKey),
      prevParticle: wb.edgeParticleMixMap.get(edgeKey),
    });
    wb.edgeHighlightMixMap.set(edgeKey, edgeProfile.smoothHighlight);
    wb.edgeParticleMixMap.set(edgeKey, edgeProfile.smoothParticle);

    preparedEdges2d.push({
      orderIdx,
      drawRank: edgeProfile.drawRank,
      e,
      s,
      tNode,
      sClean,
      tClean,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    });
  });

  // Sort edges so highlighted incident edges draw cleanly above dimmed background crossings
  preparedEdges2d.sort((a, b) => a.drawRank - b.drawRank || a.orderIdx - b.orderIdx);

  for (const item of preparedEdges2d) {
    const {
      e,
      s,
      tNode,
      sClean,
      tClean,
      touchesOtherDoc,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    } = item;
    const { smoothHighlight, smoothParticle, edgeTemporalPresence, fadeProfile } = edgeProfile;

    const edgeColors = resolveEdgeEndpointColors({
      theme,
      prevTheme: wb.themeTransitionFrom,
      themeMix: wb.themeTransitionMix,
      isDimmed: touchesOtherDoc,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
    });
    const wireColor = edgeColors.midHex;

    const fanEdgeId = `${sClean}->${tClean}::${e.branch_id}`;
    const portPair = resolvedPortPairByEdge.get(fanEdgeId);
    const sx = portPair ? portPair.sx : s.outPortX;
    const sy = portPair ? portPair.sy : s.outPortY;
    const tx = portPair ? portPair.tx : tNode.inPortX;
    const ty = portPair ? portPair.ty : tNode.inPortY;

    const ctrlCacheKey = `${wb.SNAP.active_project_id ?? "default"}::${edgeKey}`;
    const prevOffsets = wb.edgeSplineControlCache2D.get(ctrlCacheKey);
    const targetCtrl = computeObstacleAware2DSpline({
      sourceId: sClean,
      targetId: tClean,
      sx,
      sy,
      tx,
      ty,
      algo: wb.activeLayoutAlgo,
      sourceSide: portPair?.sourceSide ?? "right",
      targetSide: portPair?.targetSide ?? "left",
      obstacles: sceneCardObstacles2D,
      outFanOffsetY: outFanOffsetMap.get(fanEdgeId) ?? 0,
      inFanOffsetY: inFanOffsetMap.get(fanEdgeId) ?? 0,
      prevOffsets,
    });
    const smoothedCtrl = stepEdgeSplineOffsets2D(
      prevOffsets,
      { sx, sy, tx, ty },
      targetCtrl,
      wb.lastFrameDt,
    );
    const { c1x, c1y, c2x, c2y } = smoothedCtrl;
    wb.edgeSplineControlCache2D.set(ctrlCacheKey, {
      dC1x: smoothedCtrl.dC1x,
      dC1y: smoothedCtrl.dC1y,
      dC2x: smoothedCtrl.dC2x,
      dC2y: smoothedCtrl.dC2y,
    });

    ctx.save();
    ctx.globalAlpha = 1.0;

    // Pass 1: Soft Optical Bloom Halo when edge is highlighted (selected, spotlighted, or hovered)
    if (smoothHighlight > 0.18 && edgeTemporalPresence > 0.08) {
      ctx.strokeStyle = createEdgeGradientOrColor(
        ctx,
        sx,
        sy,
        tx,
        ty,
        edgeColors,
        fadeProfile,
        0.14 + smoothHighlight * 0.14,
      );
      ctx.lineWidth =
        2.8 +
        edgeSalience.widthBoost2d * 1.5 +
        smoothHighlight * 2.5 +
        (isCrossDoc ? 0.5 : 0);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
      ctx.stroke();
    }

    // Pass 2: Crisp Luminous Core Wire
    ctx.strokeStyle = createEdgeGradientOrColor(
      ctx,
      sx,
      sy,
      tx,
      ty,
      edgeColors,
      fadeProfile,
      1.0,
    );
    ctx.lineWidth =
      1.15 +
      edgeSalience.widthBoost2d +
      smoothHighlight * 1.15 +
      (isCrossDoc ? 0.25 : 0) +
      (isWhatIf ? 0.2 : 0);
    if (isNeg) {
      ctx.setLineDash([5, 4]);
    } else if (wiEdgeToken) {
      ctx.setLineDash(wiEdgeToken.edgeDashPattern);
      ctx.lineDashOffset = -(animTick * 18);
    }
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    // Directional Chevron on highlighted 2D splines (respecting endpoint fade profile)
    if (smoothHighlight > 0.25 && edgeTemporalPresence > 0.1) {
      const pNear = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.82);
      const pPrev = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.78);
      const tangAngle = Math.atan2(pNear.y - pPrev.y, pNear.x - pPrev.x);
      const chevLen = 4.0 + smoothHighlight * 1.6;
      ctx.save();
      ctx.globalAlpha = sampleEdgeFadeAlphaAtT(fadeProfile, 0.82);
      ctx.strokeStyle = edgeColors.endHex;
      ctx.lineWidth = 1.15 + smoothHighlight * 0.45;
      ctx.beginPath();
      ctx.moveTo(
        pNear.x - Math.cos(tangAngle - 0.48) * chevLen,
        pNear.y - Math.sin(tangAngle - 0.48) * chevLen,
      );
      ctx.lineTo(pNear.x, pNear.y);
      ctx.lineTo(
        pNear.x - Math.cos(tangAngle + 0.48) * chevLen,
        pNear.y - Math.sin(tangAngle + 0.48) * chevLen,
      );
      ctx.stroke();
      ctx.restore();
    }

    // Fork Origin Ring (`◎`) when a counterfactual edge diverges from a mainline pivot card
    if (wiEdgeToken && s.node.branch_id === "main" && edgeTemporalPresence > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, fadeProfile.startAlpha * 1.25);
      ctx.strokeStyle = edgeColors.startHex;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(sx, sy, 6.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (smoothParticle > 0.03 && edgeTemporalPresence > 0.05) {
      const tPulse = (animTick * (0.20 + smoothHighlight * 0.12)) % 1.0;
      const pWeight = sampleEdgeParticleWeightAtT(fadeProfile, tPulse);
      const particleAlpha =
        Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence * pWeight;
      if (particleAlpha > 0.02) {
        const p = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, tPulse);
        const pulseTint = wiEdgeToken
          ? wiEdgeToken.textHex
          : lerpHexColor(
              lerpHexColor(edgeColors.startHex, edgeColors.endHex, tPulse),
              "#F8FAFC",
              0.45,
            );
        ctx.save();
        ctx.globalAlpha = particleAlpha;
        ctx.fillStyle = pulseTint;
        ctx.beginPath();
        ctx.arc(
          p.x,
          p.y,
          (2.0 + smoothHighlight * 1.15) * (0.65 + 0.35 * pWeight),
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }
    }

    if (smoothHighlight > 0.52 && edgeTemporalPresence > 0.15) {
      const mid = evalCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.5);
      const relLabel = isNeg
        ? `! ${e.relation}`
        : wiEdgeToken
          ? `⑂ ${e.relation}`
          : e.relation;
      const midWeight =
        fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
      ctx.save();
      ctx.globalAlpha =
        Math.min(1.0, (smoothHighlight - 0.52) * 2.1) * edgeTemporalPresence * midWeight;
      ctx.font = `600 9.5px "JetBrains Mono", "SF Mono", monospace`;
      const tw = ctx.measureText(relLabel).width + 10;
      ctx.fillStyle = "#0D0D12";
      ctx.strokeStyle = wireColor;
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, mid.x - tw * 0.5, mid.y - 7.5, tw, 15, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#E4E4E7";
      ctx.fillText(relLabel, mid.x - tw * 0.5 + 5, mid.y + 3);
      ctx.restore();
    }
    ctx.restore();
  }

  // 3. Render 2D Workflow Node Cards with Smooth Full-Info Expansion & Top-Layer Focus Ordering
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
    wb.SNAP.overview.branches ?? [],
    wb.SNAP.overview.what_if_details,
    wb.SNAP.scene.nodes,
  ).byPivotNodeId;
  const orderedWorkflowEntries = Array.from(nodeWorkflowCoords.entries())
    .filter(
      ([key, item]) =>
        !(
          item.node.branch_id === "main" &&
          key === item.node.node_id.replace(/^#/, "") &&
          nodeWorkflowCoords.has(`${key}::main`)
        ),
    )
    .sort((a, b) => {
      const aClean = a[1].node.node_id.replace(/^#/, "");
      const bClean = b[1].node.node_id.replace(/^#/, "");
      const rankA = computeNodeCanvasLayerRank({
        isSelectable: a[1].isSelectable,
        isOtherDoc: a[1].isOtherDoc,
        isSelected: !a[1].isOtherDoc && isNodeSelected(aClean),
        isFocused: !a[1].isOtherDoc && aClean === selectedCleanId,
        isHovered: !a[1].isOtherDoc && aClean === wb.hoveredNodeId,
        isHighlightedEntity: Boolean(
          !a[1].isOtherDoc &&
            wb.SNAP?.highlighted_entity &&
            a[1].node.content.includes(wb.SNAP.highlighted_entity),
        ),
        inSpotlight: a[1].inSpotlight,
        expandMix: a[1].expandMix,
        spotMix: a[1].spotMix,
      });
      const rankB = computeNodeCanvasLayerRank({
        isSelectable: b[1].isSelectable,
        isOtherDoc: b[1].isOtherDoc,
        isSelected: !b[1].isOtherDoc && isNodeSelected(bClean),
        isFocused: !b[1].isOtherDoc && bClean === selectedCleanId,
        isHovered: !b[1].isOtherDoc && bClean === wb.hoveredNodeId,
        isHighlightedEntity: Boolean(
          !b[1].isOtherDoc &&
            wb.SNAP?.highlighted_entity &&
            b[1].node.content.includes(wb.SNAP.highlighted_entity),
        ),
        inSpotlight: b[1].inSpotlight,
        expandMix: b[1].expandMix,
        spotMix: b[1].spotMix,
      });
      return rankA - rankB;
    });

  for (const [, item] of orderedWorkflowEntries) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const nodeBranchToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isOtherDoc;
    const isSelected = !isOtherDoc && isNodeSelected(cleanId);
    const isHovered = !isOtherDoc && wb.hoveredNodeId === cleanId;
    const isEmphasized = isSelected || isHovered || item.emphMix > 0.35;
    const accent = isOtherDoc ? "#52525B" : item.smoothAccent;

    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
    const localScale = computeAdaptiveDetailCardScale(wb.zoom, smoothExpand);
    ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const expandedW = 288;
    const fullLines = wrapCjkTextCached(ctx, item.node.content, expandedW - 24, 6);
    const linkedSources = resolveNodeLinkedSources(item.node);
    const sourcesBlockH = computeLinkedSourcesBlockHeight(linkedSources.length);
    const whatIfBlockH = 24;
    const pluginChips = wb.pluginHost?.evaluateCardActionChips(item.node) ?? [];
    const pluginChipsH = computePluginChipsBlockHeight(pluginChips.length);
    const expandedH = Math.max(
      CARD_H + 18,
      48 + fullLines.length * 16.5 + sourcesBlockH + whatIfBlockH + pluginChipsH + 24,
    );
    const drawW = item.restCardW + (expandedW - item.restCardW) * smoothExpand;
    const drawH = item.restCardH + (expandedH - item.restCardH) * smoothExpand;

    const baseCenterX = item.wx + CARD_W * 0.5;
    const baseTopY = item.wy + (CARD_H - item.restCardH) * 0.5 * (1 - smoothExpand);
    const worldCardW = drawW * localScale;
    const worldCardH = drawH * localScale;
    const clampedBox = clampExpandedCardBoxInWorld(
      baseCenterX,
      baseTopY - (worldCardH - item.restCardH) * 0.35 * smoothExpand,
      worldCardW,
      worldCardH,
      smoothExpand,
      viewportW,
      viewportH,
    );
    const worldBoxX = clampedBox.centerX - worldCardW * 0.5;
    const worldBoxY = clampedBox.topY;

    const hitMinX = Math.min(item.wx, worldBoxX);
    const hitMinY = Math.min(item.wy, worldBoxY);
    const hitMaxX = Math.max(item.wx + CARD_W, worldBoxX + worldCardW);
    const hitMaxY = Math.max(item.wy + CARD_H, worldBoxY + worldCardH);

    if (item.temporalPresence > 0.45) {
      nextHitBoxes.push({
        node_id: cleanId,
        branch_id: item.node.branch_id,
        case_id: item.node.case_id,
        line_number: item.node.line_number,
        nodeWx: item.nodeWx,
        nodeWy: item.nodeWy,
        wx: hitMinX,
        wy: hitMinY,
        ww: hitMaxX - hitMinX,
        wh: hitMaxY - hitMinY,
        isActiveDoc: item.isActiveDoc,
        isSelectable: item.isSelectable,
      });
    }

    ctx.save();
    // Smooth spotlight, counterfactual branch focus & temporal presence alpha transition
    // Selected/focused nodes always render at 100% full opacity on the top z-layer
    ctx.globalAlpha =
      (isOtherDoc
        ? 0.28
        : isSelected
          ? 1.0
          : Math.max(
              (hasSelection && wb.SNAP?.highlighted_entity ? 0.12 : 0.18) + item.spotMix * 0.82,
              smoothExpand,
            )) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;

    // Left Input Port Handle (○) & Right Output Port Handle (●) anchored to workflow spline ports
    const portR = 4.2 + item.nodeWeight * 1.5;
    ctx.fillStyle = "#09090C";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6 + item.nodeWeight * 0.5;
    ctx.beginPath();
    ctx.arc(item.inPortX, item.inPortY, portR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(item.outPortX, item.outPortY, portR, 0, Math.PI * 2);
    ctx.fill();

    // Apply zoom-matched local scale so expanded detail card is always clear and legible at any zoom level
    ctx.save();
    ctx.translate(clampedBox.centerX, clampedBox.topY);
    ctx.scale(localScale, localScale);
    const drawX = -drawW * 0.5;
    const drawY = 0;

    // Subtle elevation drop shadow when a single node is hovered or selected
    if (!isOtherDoc && (item.hoverLift > 0.4 || smoothExpand > 0.05 || item.nodeWeight > 0.55)) {
      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.76, item.hoverLift * 0.08 + smoothExpand * 0.34 + item.nodeWeight * 0.16).toFixed(3)})`;
      drawRoundedRect(ctx, drawX + 2, drawY + 5, drawW, drawH, 7.5);
      ctx.fill();
      ctx.restore();
    }

    // Workflow Card Body (Mainline solid dark vs Counterfactual tinted surface + dashed sandbox border)
    ctx.fillStyle = isOtherDoc
      ? "#0E0E13"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.cardSurfaceTint
        : isEmphasized
          ? "#181824"
          : "#12121A";
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 7.5);
    ctx.fill();

    if (nodeBranchToken.isWhatIf && !isOtherDoc) {
      // Subtle solid base rim + high-contrast dashed sandbox perimeter
      ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.save();
      ctx.setLineDash(nodeBranchToken.dashPattern2d);
      ctx.strokeStyle = hexToRgba(nodeBranchToken.accentHex, 0.68 + item.emphMix * 0.32);
      ctx.lineWidth = 1.35 + item.emphMix * 0.85;
      drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 7.5);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.strokeStyle = isOtherDoc
        ? "rgba(255, 255, 255, 0.06)"
        : item.emphMix > 0.15
          ? accent
          : item.nodeWeight > 0.55
            ? hexToRgba(accent, 0.28 + item.nodeWeight * 0.28)
            : `rgba(255, 255, 255, ${(0.11 + item.nodeWeight * 0.14).toFixed(3)})`;
      ctx.lineWidth = 1 + item.nodeWeight * 0.42 + item.emphMix * 0.9;
      ctx.stroke();
    }

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 7.5);
    ctx.clip();

    // Top Workflow Node Category Band
    const hdrH = 22 + smoothExpand * 3;
    ctx.fillStyle = isOtherDoc
      ? "#13131A"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.cardHeaderTint
        : "#191924";
    drawRoundedRect(ctx, drawX + 1, drawY + 1, drawW - 2, hdrH, 6.5);
    ctx.fill();

    // Category Color Dot + #ID + Type + Layer + Date
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(drawX + 11.5, drawY + hdrH * 0.5 + 0.5, 3.3 + item.nodeWeight * 1.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isOtherDoc ? "#71717A" : "#FAF9F5";
    ctx.font = `600 10.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(`#${cleanId}`, drawX + 20, drawY + 16);

    const idTextW = ctx.measureText(`#${cleanId}`).width;
    ctx.fillStyle = isOtherDoc
      ? "#52525B"
      : nodeBranchToken.isWhatIf
        ? nodeBranchToken.textHex
        : "#CBD5E1";
    ctx.font = `500 9.8px "JetBrains Mono", "SF Mono", "PingFang SC", monospace`;
    const activeProjMode2d =
      wb.SNAP?.projects.find((p) => p.project_id === wb.SNAP?.active_project_id)?.mode ?? "decision_os";
    const resolvedType2d =
      wb.currentLang === "zh"
        ? resolveChineseNodeTypeLabel(item.node.node_type, activeProjMode2d)
        : item.node.node_type.toUpperCase();
    const typeAndLayer =
      smoothExpand > 0.35
        ? `${resolvedType2d} · L${item.node.layer}`
        : resolvedType2d;
    ctx.fillText(typeAndLayer, drawX + 26 + idTextW, drawY + 16);

    const dateLabel =
      smoothExpand > 0.35
        ? item.node.event_time || item.node.recorded_at
        : item.node.event_time
          ? item.node.event_time.slice(5)
          : "";
    if (dateLabel) {
      ctx.fillStyle = "#94A3B8";
      const dw = ctx.measureText(dateLabel).width;
      ctx.fillText(dateLabel, drawX + drawW - dw - 9, drawY + 16);
    }

    // Body Text: Smoothly transition from 2-line preview to complete multi-line content
    ctx.fillStyle =
      isOtherDoc || item.effectiveStatus === "falsified" ? "#71717A" : "#F8FAFC";
    ctx.font =
      smoothExpand > 0.25
        ? `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`
        : `450 11.5px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const displayLines =
      smoothExpand > 0.15
        ? fullLines
        : wrapCjkTextCached(ctx, item.node.content, CARD_W - 22, 2);
    const bodyLineH = 14.8 + smoothExpand * 1.7;
    displayLines.forEach((ln, idx) => {
      const ly = drawY + 39 + smoothExpand * 2 + idx * bodyLineH;
      if (ly < drawY + drawH - 19) {
        ctx.fillText(ln, drawX + 12, ly);
      }
    });

    // Clickable @source citation pills inside expanded detail card
    const sourcesTopY = drawY + 36 + fullLines.length * bodyLineH;
    if (smoothExpand > 0.25 && linkedSources.length > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardLinkedSources(
        ctx,
        cleanId,
        item.node.case_id,
        linkedSources,
        drawX,
        sourcesTopY,
        drawW,
        clampedBox.centerX,
        clampedBox.topY,
        localScale,
        smoothExpand,
        item.isSelectable,
        nextSourceChipHitBoxes,
      );
      ctx.restore();
    }

    // Clickable What-If counterfactual action chip inside expanded detail card
    if (smoothExpand > 0.25) {
      const whatIfTopY = sourcesTopY + sourcesBlockH;
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardWhatIfChip(
        ctx,
        cleanId,
        item.node.branch_id,
        pivotBranches,
        drawX,
        whatIfTopY,
        drawW,
        clampedBox.centerX,
        clampedBox.topY,
        localScale,
        smoothExpand,
        item.isSelectable,
        nextWhatIfChipHitBoxes,
      );
      ctx.restore();

      const pluginChipsTopY = whatIfTopY + whatIfBlockH;
      ctx.save();
      ctx.globalAlpha = Math.min(1.0, (smoothExpand - 0.25) / 0.75);
      drawExpandedCardPluginChips(
        ctx,
        item.node,
        drawX,
        pluginChipsTopY,
        drawW,
        clampedBox.centerX,
        clampedBox.topY,
        localScale,
        smoothExpand,
        item.isSelectable,
        nextPluginChipHitBoxes,
      );
      ctx.restore();
    }

    const nodeDecorators2d = wb.pluginHost?.evaluateNodeDecorators(item.node) ?? [];
    for (const dec of nodeDecorators2d) {
      const badgeText = dec.badgeText ?? dec.badge?.text;
      const badgeAccent = dec.colorHex ?? dec.badge?.accentHex ?? accent;
      if (badgeText) {
        ctx.save();
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const bW = ctx.measureText(badgeText).width + 12;
        const bX = drawX + drawW - bW - 44;
        const bY = drawY + 3.5;
        ctx.fillStyle = hexToRgba(badgeAccent, 0.24);
        ctx.strokeStyle = badgeAccent;
        ctx.lineWidth = 0.85;
        drawRoundedRect(ctx, bX, bY, bW, 15, 3.5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = dec.colorHex ?? dec.badge?.accentHex ?? "#FAF9F5";
        ctx.fillText(badgeText, bX + 6, bY + 11);
        ctx.restore();
      }
      if (dec.ringPulse || dec.ring) {
        ctx.save();
        ctx.strokeStyle = dec.ring?.colorHex ?? dec.colorHex ?? accent;
        ctx.lineWidth = dec.ring?.width ?? 1.5;
        if (dec.ring?.dashed ?? dec.ringPulse) ctx.setLineDash([4, 3]);
        drawRoundedRect(ctx, drawX - 3, drawY - 3, drawW + 6, drawH + 6, 9.5);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Footer Status, Case/Degree Metadata, @source Provenance Indicator & Line Number
    ctx.fillStyle = accent;
    ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
    const statusFooter =
      smoothExpand > 0.45
        ? `${item.effectiveStatus.toUpperCase()} · ${computeNodeDegreeStats(cleanId).total}E`
        : item.effectiveStatus.toUpperCase();
    ctx.fillText(statusFooter, drawX + 12, drawY + drawH - 6.5);

    let footerRightTagX = drawX + drawW - 36;
    const srcCount = linkedSources.length;
    if (srcCount > 0) {
      const srcTag = srcCount > 1 ? `SRC×${srcCount}` : "SRC";
      footerRightTagX -= 38;
      ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : "rgba(129, 140, 248, 0.18)";
      drawRoundedRect(ctx, footerRightTagX, drawY + drawH - 17, 36, 13.5, 3);
      ctx.fill();
      ctx.fillStyle = isOtherDoc ? "#71717A" : "#A5B4FC";
      ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
      ctx.fillText(srcTag, footerRightTagX + 5, drawY + drawH - 7);
    }

    // Permanent Branch Identity Pill on Counterfactual Nodes (`⑂ <shortLabel>`) OR Pivot Count Badge (`⑂ N`) on Mainline Pivot Nodes
    if (nodeBranchToken.isWhatIf) {
      ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
      const wiLabel = nodeBranchToken.badgeText;
      const pillW = Math.min(92, Math.max(38, ctx.measureText(wiLabel).width + 17));
      footerRightTagX -= pillW + 4;
      ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : nodeBranchToken.badgeBg;
      ctx.strokeStyle = isOtherDoc ? "rgba(113, 113, 122, 0.25)" : nodeBranchToken.badgeBorder;
      ctx.lineWidth = 0.85;
      drawRoundedRect(ctx, footerRightTagX, drawY + drawH - 17, pillW, 13.5, 3.5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isOtherDoc ? "#71717A" : nodeBranchToken.accentHex;
      ctx.beginPath();
      ctx.arc(footerRightTagX + 6, drawY + drawH - 10.2, 2.0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isOtherDoc ? "#71717A" : nodeBranchToken.textHex;
      ctx.fillText(
        truncateTextToWidth(ctx, wiLabel, pillW - 12),
        footerRightTagX + 10.5,
        drawY + drawH - 7,
      );
      if (item.isSelectable && smoothExpand <= 0.45) {
        nextWhatIfChipHitBoxes.push({
          key: `whatif-node-badge-2d::${cleanId}::${item.node.branch_id}`,
          node_id: cleanId,
          branch_id: item.node.branch_id,
          action: "switch-branch",
          wx: clampedBox.centerX + footerRightTagX * localScale,
          wy: clampedBox.topY + (drawY + drawH - 17) * localScale,
          ww: pillW * localScale,
          wh: 13.5 * localScale,
        });
      }
    } else if (pivotBranches.length > 0) {
      const primaryPivotToken = getWhatIfBranchVisualToken(pivotBranches[0].branch_id);
      const wiTag = `⑂ ${pivotBranches.length}`;
      footerRightTagX -= 32;
      ctx.fillStyle = isOtherDoc ? "rgba(113, 113, 122, 0.14)" : primaryPivotToken.badgeBg;
      ctx.strokeStyle = isOtherDoc ? "rgba(113, 113, 122, 0.25)" : primaryPivotToken.badgeBorder;
      ctx.lineWidth = 0.85;
      drawRoundedRect(ctx, footerRightTagX, drawY + drawH - 17, 29, 13.5, 3.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isOtherDoc ? "#71717A" : primaryPivotToken.textHex;
      ctx.font = `600 8.8px "JetBrains Mono", "SF Mono", monospace`;
      ctx.fillText(wiTag, footerRightTagX + 5, drawY + drawH - 7);
      if (item.isSelectable && smoothExpand <= 0.45) {
        nextWhatIfChipHitBoxes.push({
          key: `whatif-badge-2d::${cleanId}`,
          node_id: cleanId,
          branch_id: pivotBranches[0].branch_id,
          action: "switch-branch",
          wx: clampedBox.centerX + footerRightTagX * localScale,
          wy: clampedBox.topY + (drawY + drawH - 17) * localScale,
          ww: 29 * localScale,
          wh: 13.5 * localScale,
        });
      }
    }

    ctx.fillStyle = "#94A3B8";
    ctx.font = `600 9.8px "JetBrains Mono", "SF Mono", monospace`;
    ctx.fillText(`L${item.node.line_number}`, drawX + drawW - 30, drawY + drawH - 6.5);
    ctx.restore();
    ctx.restore();
    ctx.restore();
  }
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;

  wb.pluginHost?.drawCanvasOverlays("over-nodes", {
    ctx,
    mode: "2d",
    zoom: wb.zoom,
    panX: wb.panX,
    panY: wb.panY,
    animTick,
    snapshot: wb.SNAP,
    nodePositions: nodePos2d,
    projectPoint: (wx, wy) => ({ x: wx, y: wy }),
  });
}
