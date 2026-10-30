// 2D workflow frame preparation: layout, scope dimming, selection and node placement.
import {
  computeNodeBranchFocusProfile,
  filterAndOverlayCounterfactualScene,
  type NodeBranchFocusProfile,
  shouldShowNodeInBranchView,
} from "../../../diffAndWhatIf.ts";
import { evaluateCanvasDocScopeItem } from "../../core/hudModels.ts";
import { wb } from "../../core/state.ts";
import type { NodeSpatialLayout, RuntimeSnapshot } from "../../core/types.ts";
import { buildBranchFocusContext, getResolvedWhatIfDetails } from "../../dock/whatIfModel.ts";
import { getTerritoryPaddingConfig } from "../../layout/layoutGeometry.ts";
import type { TerritoryLayoutInfo } from "../../layout/layoutTypes.ts";
import {
  computeProjectSpatialLayout,
  computeTargetNodeOffsetInTerritory,
  getInterpolatedNodeWorldPos,
} from "../../layout/projectLayout.ts";
import { getCustomNodePosKey } from "../customPositions.ts";
import { resolveNodeDetailCardTier } from "../detailCard/detailCardModel.ts";
import { lerpHexColor, statusAccentColor } from "../drawPrimitives.ts";
import { computeSceneNodeWeights } from "../edgeStyling.ts";
import { computeActiveSpotlightSet } from "../nodeRenderModel.ts";
import { stepNodeTemporalTransition } from "../nodeTemporal.ts";

/** Builds this frame's 2D scene: territories, scope, selection, filtered nodes/edges and weights. */
export function prepareWorkflowScene2D(snap: RuntimeSnapshot) {
  const scrubDate = snap.scrubber_timestamp;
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
      const sNode = snap.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === selId);
      if (
        sNode &&
        !evaluateCanvasDocScopeItem(
          wb.canvasScope,
          sNode.case_id,
          undefined,
          snap.active_file_path,
          snap.vault_files,
          wb.sourceReturnBreadcrumb?.caseId,
        ).isSelectable
      ) {
        wb.selectedNodeIds.delete(selId);
        wb.pinnedDetailNodeIds.delete(selId);
      }
    }
    if (wb.focusedNodeId) {
      const cleanFocus = wb.focusedNodeId.replace(/^#/, "");
      const fNode = snap.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanFocus);
      if (
        fNode &&
        !evaluateCanvasDocScopeItem(
          wb.canvasScope,
          fNode.case_id,
          undefined,
          snap.active_file_path,
          snap.vault_files,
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
      const hNode = snap.scene.nodes.find((nd) => nd.node_id.replace(/^#/, "") === cleanHover);
      if (
        hNode &&
        !evaluateCanvasDocScopeItem(
          wb.canvasScope,
          hNode.case_id,
          undefined,
          snap.active_file_path,
          snap.vault_files,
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
    snap.scene.nodes,
    snap.scene.edges,
    snap.active_branch_id,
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
      inspectMix: number;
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
      snap.active_branch_id,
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
  return {
    CARD_H,
    CARD_W,
    branchFocusCtx,
    filteredScene2d,
    getTerritoryScope,
    hasSelection,
    isNodeSelected,
    mappedNodes,
    nodeWeightsMap,
    nodeWorkflowCoords,
    padCfg,
    scrubDate,
    selectedCleanId,
    spatialLayout2d,
    spotlightSet,
    territories,
    territoryBounds,
    territoryCounter,
    territoryTotals,
    territoryWhatIfLanes,
    whatIfDetailsByBranch,
  };
}

export type WorkflowScene2D = ReturnType<typeof prepareWorkflowScene2D>;

/** Places every node card inside its territory (fills `nodeWorkflowCoords` and territory bounds). */
export function placeWorkflowNodes2D(
  theme: string,
  activelyDraggedNodeId: string | null,
  activelyDraggedTerritoryId: string | null,
  scene: WorkflowScene2D,
) {
  const {
    CARD_H,
    CARD_W,
    branchFocusCtx,
    getTerritoryScope,
    isNodeSelected,
    mappedNodes,
    nodeWeightsMap,
    nodeWorkflowCoords,
    padCfg,
    scrubDate,
    spatialLayout2d,
    spotlightSet,
    territories,
    territoryBounds,
    territoryCounter,
    territoryTotals,
    territoryWhatIfLanes,
  } = scene;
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

    const detailTier = resolveNodeDetailCardTier({
      isSelectable: scopeInfo.isSelectable,
      isHovered,
      isSelected,
      isShiftPinned,
      isHighlightedEntity,
      isEntityFocusSelected: Boolean(wb.SNAP?.highlighted_entity) && isSelected,
    });
    const mixKey = `2d::${cleanId}::${n.branch_id}`;
    const prevExpandMix = wb.nodeInfoExpandMap.get(mixKey) ?? 0.0;
    const nextExpandMix = prevExpandMix + ((detailTier === "none" ? 0.0 : 1.0) - prevExpandMix) * 0.20;
    wb.nodeInfoExpandMap.set(mixKey, nextExpandMix);
    const prevInspectMix = wb.nodeInspectMixMap.get(mixKey) ?? 0.0;
    const nextInspectMix = prevInspectMix + ((detailTier === "inspect" ? 1.0 : 0.0) - prevInspectMix) * 0.20;
    wb.nodeInspectMixMap.set(mixKey, nextInspectMix);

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
      inspectMix: nextInspectMix,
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
}
