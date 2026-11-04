// 3D sandbox frame preparation: layout, scope dimming, selection and node placement.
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
import { statusAccentColor } from "../drawPrimitives.ts";
import { computeSceneNodeWeights } from "../edgeStyling.ts";
import { compute3DNodeVisualOpacity, computeActiveSpotlightSet } from "../nodeRenderModel.ts";
import { stepNodeTemporalTransition } from "../nodeTemporal.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";

/** Builds this frame's 3D scene: territories, scope, selection, filtered nodes/edges and weights. */
export function prepareSandboxScene3D(snap: RuntimeSnapshot) {
  const scrubDate = snap.scrubber_timestamp;
  const spatialLayout3d = computeProjectSpatialLayout({ mode: "3d" });
  const territories = spatialLayout3d.territories;
  const rig = wb.activeSandboxCameraRig;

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
  const padCfg = getTerritoryPaddingConfig("3d");

  const isoProject = (wx: number, wy: number, wz: number) => rig.projectPoint(wx, wy, wz);
  const filteredScene3d = filterAndOverlayCounterfactualScene(
    snap.scene.nodes,
    snap.scene.edges,
    snap.active_branch_id,
    wb.showAllWhatIfBranches,
  );
  const nodeWeightsMap = computeSceneNodeWeights(
    filteredScene3d.renderableNodes,
    filteredScene3d.renderableEdges,
  );

  const sandboxNodes = new Map<
    string,
    {
      wx: number;
      wy: number;
      wz: number;
      nodeWeight: number;
      scale3d: number;
      depth: number;
      tileX: number;
      tileY: number;
      topX: number;
      topY: number;
      roofX: number;
      roofY: number;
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
      visualOpacity: number;
      isDimmedOtherDoc: boolean;
      isActiveDoc: boolean;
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
  for (const n of filteredScene3d.renderableNodes) {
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

  const branchFocusCtx3d = buildBranchFocusContext();
  const whatIfDetailsByBranch3d = new Map(
    getResolvedWhatIfDetails().map((d) => [d.branch_id, d]),
  );
  const territoryWhatIfLanes3d = new Map<
    string,
    Map<string, { minX: number; minY: number; maxX: number; maxY: number; count: number }>
  >();
  return {
    branchFocusCtx3d,
    filteredScene3d,
    getTerritoryScope,
    hasSelection,
    isNodeSelected,
    isoProject,
    mappedNodes,
    nodeWeightsMap,
    padCfg,
    rig,
    sandboxNodes,
    scrubDate,
    selectedCleanId,
    spatialLayout3d,
    spotlightSet,
    territories,
    territoryBounds,
    territoryCounter,
    territoryTotals,
    territoryWhatIfLanes3d,
    whatIfDetailsByBranch3d,
  };
}

export type SandboxScene3D = ReturnType<typeof prepareSandboxScene3D>;

/** Places every node sculpture inside its territory island (fills `sandboxNodes` and territory bounds). */
export function placeSandboxNodes3D(
  frame: FrameTheme,
  activelyDraggedNodeId: string | null,
  activelyDraggedTerritoryId: string | null,
  scene: SandboxScene3D,
) {
  const {
    branchFocusCtx3d,
    getTerritoryScope,
    hasSelection,
    isNodeSelected,
    isoProject,
    mappedNodes,
    nodeWeightsMap,
    padCfg,
    sandboxNodes,
    scrubDate,
    spatialLayout3d,
    spotlightSet,
    territories,
    territoryBounds,
    territoryCounter,
    territoryTotals,
    territoryWhatIfLanes3d,
  } = scene;
  mappedNodes.forEach(({ n, territoryKey, isReachedAtScrubber }, globalIdx) => {
    const tinfo = territories.get(territoryKey)!;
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

    const docScopeState = getTerritoryScope(tinfo);
    const cleanId = n.node_id.replace(/^#/, "");
    const branchFocus = computeNodeBranchFocusProfile(cleanId, n.branch_id, branchFocusCtx3d);
    const targetAccentHex = statusAccentColor(effectiveStatus, n.branch_id, frame.blend("accent.primary"));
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
    const slicePulseLift = Math.sin(temporalState.pulse * Math.PI) * 9.5;
    const entranceLift = (1.0 - smoothPresence) * -14.0;

    const isHovered = docScopeState.isSelectable && isReachedAtScrubber && cleanId === wb.hoveredNodeId;
    const isSelected =
      docScopeState.isSelectable && isReachedAtScrubber && isNodeSelected(cleanId);
    const isShiftPinned =
      docScopeState.isSelectable && isReachedAtScrubber && wb.pinnedDetailNodeIds.has(cleanId);

    // Item 5: Hovering a single node lifts ONLY that node (`+14px`); selecting lifts `+7px`
    const curLift = wb.nodeHoverLiftMap.get(`${cleanId}::${n.branch_id}`) ?? 0;
    const targetLift = isHovered ? 14 : isSelected ? 7 : 0;
    const nextLift = curLift + (targetLift - curLift) * 0.22;
    wb.nodeHoverLiftMap.set(`${cleanId}::${n.branch_id}`, nextLift);

    // Item 4: Check custom dragged node position first; otherwise use layout algorithm position
    const customKey = getCustomNodePosKey(cleanId, n.branch_id, "3d");
    const customPos = wb.customNodePosMap.get(customKey);
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      localIdx,
      totalInTerritory,
      globalIdx,
      "3d",
      spatialLayout3d.nodeOffsets,
    );
    const targetWx = customPos ? customPos.wx : tinfo.originX + offset.dx;
    const targetWy = customPos ? customPos.wy : tinfo.originY + offset.dy;
    const isBeingDragged =
      activelyDraggedNodeId === cleanId || activelyDraggedTerritoryId === territoryKey;
    // A 2D <-> 3D morph owns node motion: snap the layout lerp and blend from the node's spot under its 2D card
    const morphFrame = wb.dimensionMorphFrame;
    const smoothPos = getInterpolatedNodeWorldPos(
      `3d::${cleanId}::${n.branch_id}`,
      targetWx,
      targetWy,
      isBeingDragged || morphFrame !== null,
    );
    const planPos = morphFrame?.planNodePositions.get(`${cleanId}::${n.branch_id}`);
    const wx = planPos ? planPos.wx + (smoothPos.wx - planPos.wx) * morphFrame!.mix : smoothPos.wx;
    const wy = planPos ? planPos.wy + (smoothPos.wy - planPos.wy) * morphFrame!.mix : smoothPos.wy;
    const wz = nextLift + slicePulseLift + entranceLift;

    const weightProfile = nodeWeightsMap.get(cleanId);
    const nodeWeight = weightProfile?.weight ?? 0;
    const scale3d = weightProfile?.scale3d ?? 1.0;

    const tilePt = isoProject(wx, wy, 0);
    const topPt = isoProject(wx, wy, wz);
    const roofPt = isoProject(wx, wy, wz + 32 * scale3d);

    // Expand 3D document territory boundary with generous redundant padding around every 3D model & nameplate
    const bnd = territoryBounds.get(territoryKey);
    if (bnd) {
      if (isReachedAtScrubber) {
        bnd.nodeCount++;
      }
      bnd.maxNodePresence = Math.max(bnd.maxNodePresence, smoothPresence);
      if (isHovered || isSelected || temporalState.pulse > 0.25) {
        bnd.hasFocusedOrHoveredNode = true;
      }
      const extraChronoTop3d =
        wb.activeLayoutAlgo === "chronological" && bnd.info.kind !== "principle" ? 16 : 0;
      const extraSwimlaneTop3d = n.branch_id && n.branch_id !== "main" ? 28 : 0;
      bnd.minX = Math.min(bnd.minX, wx - 84 - padCfg.padX);
      bnd.minY = Math.min(
        bnd.minY,
        wy - 56 - padCfg.padTop - extraChronoTop3d - extraSwimlaneTop3d,
      );
      bnd.maxX = Math.max(bnd.maxX, wx + 84 + padCfg.padX);
      bnd.maxY = Math.max(bnd.maxY, wy + 52 + padCfg.padBottom);
    }

    if (n.branch_id && n.branch_id !== "main" && isReachedAtScrubber) {
      let byBranch = territoryWhatIfLanes3d.get(territoryKey);
      if (!byBranch) {
        byBranch = new Map();
        territoryWhatIfLanes3d.set(territoryKey, byBranch);
      }
      const laneBnd = byBranch.get(n.branch_id) ?? {
        minX: Number.POSITIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
        count: 0,
      };
      laneBnd.minX = Math.min(laneBnd.minX, wx - 72);
      laneBnd.minY = Math.min(laneBnd.minY, wy - 48);
      laneBnd.maxX = Math.max(laneBnd.maxX, wx + 72);
      laneBnd.maxY = Math.max(laneBnd.maxY, wy + 48);
      laneBnd.count++;
      byBranch.set(n.branch_id, laneBnd);
    }

    const inSpotlight = docScopeState.isSelectable && (!spotlightSet || spotlightSet.has(cleanId));
    const isHighlightedEntity =
      docScopeState.isSelectable &&
      Boolean(wb.SNAP?.highlighted_entity && n.content.includes(wb.SNAP.highlighted_entity));

    const prevSpotMix = wb.nodeSpotlightMixMap.get(`3d::${cleanId}::${n.branch_id}`) ?? 1.0;
    const targetSpotMix = !docScopeState.isSelectable ? 0.0 : inSpotlight ? 1.0 : 0.0;
    const nextSpotMix = prevSpotMix + (targetSpotMix - prevSpotMix) * 0.20;
    wb.nodeSpotlightMixMap.set(`3d::${cleanId}::${n.branch_id}`, nextSpotMix);

    const prevEmphMix = wb.nodeEmphasisMixMap.get(`3d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const baseTargetEmph = isSelected
      ? 1.0
      : isHovered
        ? 0.88
        : Boolean(spotlightSet) && inSpotlight
          ? 0.86
          : isHighlightedEntity
            ? 0.82
            : branchFocus.emphasisBoost;
    const targetEmphMix = Math.max(
      baseTargetEmph,
      docScopeState.isSelectable ? temporalState.pulse * 0.76 : 0.0,
    );
    const nextEmphMix = prevEmphMix + (targetEmphMix - prevEmphMix) * 0.22;
    wb.nodeEmphasisMixMap.set(`3d::${cleanId}::${n.branch_id}`, nextEmphMix);

    const detailTier = resolveNodeDetailCardTier({
      isSelectable: docScopeState.isSelectable,
      isHovered,
      isSelected,
      isShiftPinned,
      isHighlightedEntity,
      isEntityFocusSelected: Boolean(wb.SNAP?.highlighted_entity) && isSelected,
    });
    const mixKey = `3d::${cleanId}::${n.branch_id}`;
    const prevExpandMix = wb.nodeInfoExpandMap.get(mixKey) ?? 0.0;
    const nextExpandMix = prevExpandMix + ((detailTier === "none" ? 0.0 : 1.0) - prevExpandMix) * 0.20;
    wb.nodeInfoExpandMap.set(mixKey, nextExpandMix);
    const prevInspectMix = wb.nodeInspectMixMap.get(mixKey) ?? 0.0;
    const nextInspectMix = prevInspectMix + ((detailTier === "inspect" ? 1.0 : 0.0) - prevInspectMix) * 0.20;
    wb.nodeInspectMixMap.set(mixKey, nextInspectMix);

    const isDimmedOtherDoc = docScopeState.isDimmedOtherDoc;
    const visualOpacity = compute3DNodeVisualOpacity({
      isOtherDoc: isDimmedOtherDoc,
      isSelected,
      hasSelection,
      hasHighlightedEntity: Boolean(wb.SNAP?.highlighted_entity),
      spotMix: nextSpotMix,
      expandMix: nextExpandMix,
      temporalPresence: smoothPresence,
      branchAlphaMultiplier: branchFocus.alphaMultiplier,
    });

    const entry = {
      wx,
      wy,
      wz,
      nodeWeight,
      scale3d,
      depth: topPt.depth,
      tileX: tilePt.x,
      tileY: tilePt.y,
      topX: topPt.x,
      topY: topPt.y,
      roofX: roofPt.x,
      roofY: roofPt.y,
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
      visualOpacity,
      isDimmedOtherDoc,
      isActiveDoc: docScopeState.isActiveDoc,
      isSelectable: docScopeState.isSelectable && smoothPresence > 0.45,
    };

    sandboxNodes.set(`${cleanId}::${n.branch_id}`, entry);
    if (n.branch_id === "main") {
      sandboxNodes.set(cleanId, entry);
    }
  });
}
