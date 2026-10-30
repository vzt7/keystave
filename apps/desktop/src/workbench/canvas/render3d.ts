// 3D isometric sandbox scene renderer.
import {
  computeNodeBranchFocusProfile,
  filterAndOverlayCounterfactualScene,
  type NodeBranchFocusProfile,
  resolveWhatIfBranchesByPivot,
  shouldShowNodeInBranchView,
} from "../../diffAndWhatIf.ts";
import { selectNodeMeshArchetype } from "../../meshes3d.ts";
import { type SdfNodeSculptureInput, type SdfTerritorySlabInput, sharedSdfStudioRenderer } from "../../sdfStudioRenderer.ts";
import { evaluateCanvasDocScopeItem } from "../core/hudModels.ts";
import { isNativeTauriWindow } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { EdgeCurveLayout, NodeSpatialLayout } from "../core/types.ts";
import {
  buildBranchFocusContext,
  formatWhatIfFriendlyName,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { resolveNodeLinkedSources } from "../editor/citationModel.ts";
import { getTerritoryPaddingConfig } from "../layout/layoutGeometry.ts";
import type { TerritoryLayoutInfo } from "../layout/layoutTypes.ts";
import {
  computeProjectSpatialLayout,
  computeTargetNodeOffsetInTerritory,
  getInterpolatedNodeWorldPos,
  getInterpolatedTerritoryBounds,
} from "../layout/projectLayout.ts";
import type {
  SculptureObstacle3D,
  WorldNodeHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "./canvasTypes.ts";
import {
  computeSwimlaneCaptionLayout3D,
  computeTerritoryCaptionLayout3D,
  drawMinimalSwimlaneCaption3D,
  drawMinimalTerritoryCaption3D,
  type TerritoryCaptionLayout3D,
} from "./captions3d.ts";
import { getCustomNodePosKey } from "./customPositions.ts";
import {
  computeNodeAnimPhase,
  drawRoundedRect,
  evalCubicBezier,
  lerpHexColor,
  statusAccentColor,
  wrapCjkTextCached,
} from "./drawPrimitives.ts";
import { compute3DElevatedArchSpline } from "./edgeSplines.ts";
import {
  type CanvasEdgeHighlightProfileResult,
  computeEdgeWeightSalience,
  computeSceneNodeWeights,
  createEdgeGradientOrColor,
  evaluateCanvasEdgeHighlightProfile,
  resolveEdgeEndpointColors,
  sampleEdgeFadeAlphaAtT,
  sampleEdgeParticleWeightAtT,
} from "./edgeStyling.ts";
import {
  clampExpandedCardBoxInWorld,
  computeAdaptiveDetailCardScale,
  computeLinkedSourcesBlockHeight,
  computePluginChipsBlockHeight,
} from "./expandedCard.ts";
import { drawNodeSandboxCaption3D } from "./nodeCaption3d.ts";
import {
  compute3DNodeVisualOpacity,
  computeActiveSpotlightSet,
  computeNodeCanvasLayerRank,
  shouldExpandNodeDetailCard,
} from "./nodeRenderModel.ts";
import { stepNodeTemporalTransition } from "./nodeTemporal.ts";
import {
  drawLowPolySandboxIsland,
  drawSkeuomorphicLowPolyNodeModel,
  drawTerritorySceneProps3D,
} from "./sandboxProps3d.ts";
import { getVisibleCanvasCenterX } from "./sceneBounds.ts";

// ============================================================================
// MODE B: 3D ISOMETRIC LOW-POLY SIMULATION SANDBOX DIORAMA
// (一体倾斜底层范围层 + 聚焦高亮/默认淡化 + 自由拖拽自动保存 + 仅选中按链路高亮)
// ============================================================================

export function render3DIsometricSandboxScene(
  ctx: CanvasRenderingContext2D,
  theme: string,
  animTick: number,
  viewportW = 1280,
  viewportH = 800,
  activelyDraggedNodeId: string | null = null,
  activelyDraggedTerritoryId: string | null = null,
) {
  if (!wb.SNAP) return;
  const scrubDate = wb.SNAP.scrubber_timestamp;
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
  const padCfg = getTerritoryPaddingConfig("3d");

  const isoProject = (wx: number, wy: number, wz: number) => rig.projectPoint(wx, wy, wz);
  const filteredScene3d = filterAndOverlayCounterfactualScene(
    wb.SNAP.scene.nodes,
    wb.SNAP.scene.edges,
    wb.SNAP.active_branch_id,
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

  const branchFocusCtx3d = buildBranchFocusContext();
  const whatIfDetailsByBranch3d = new Map(
    getResolvedWhatIfDetails().map((d) => [d.branch_id, d]),
  );
  const territoryWhatIfLanes3d = new Map<
    string,
    Map<string, { minX: number; minY: number; maxX: number; maxY: number; count: number }>
  >();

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
    const targetAccentHex = lerpHexColor(
      statusAccentColor(effectiveStatus, n.branch_id, wb.themeTransitionFrom),
      statusAccentColor(effectiveStatus, n.branch_id, theme),
      wb.themeTransitionMix,
    );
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
    const smoothPos = getInterpolatedNodeWorldPos(
      `3d::${cleanId}::${n.branch_id}`,
      targetWx,
      targetWy,
      isBeingDragged,
    );
    const wx = smoothPos.wx;
    const wy = smoothPos.wy;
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
      const extraSwimlaneTop3d = n.branch_id && n.branch_id !== "main" ? 28 : 0;
      bnd.minX = Math.min(bnd.minX, wx - 84 - padCfg.padX);
      bnd.minY = Math.min(bnd.minY, wy - 56 - padCfg.padTop - extraSwimlaneTop3d);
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

    const prevExpandMix = wb.nodeInfoExpandMap.get(`3d::${cleanId}::${n.branch_id}`) ?? 0.0;
    const targetExpandMix =
      shouldExpandNodeDetailCard({
        isSelectable: docScopeState.isSelectable,
        isHovered,
        isSelected,
        isShiftPinned,
        isHighlightedEntity,
      }) ||
      (Boolean(wb.SNAP?.highlighted_entity) && isSelected)
        ? 1.0
        : 0.0;
    const nextExpandMix = prevExpandMix + (targetExpandMix - prevExpandMix) * 0.20;
    wb.nodeInfoExpandMap.set(`3d::${cleanId}::${n.branch_id}`, nextExpandMix);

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

  // World-space center of the current visible viewport
  const viewCenterWorldX = (getVisibleCanvasCenterX(viewportW) - wb.panX) / wb.zoom;
  const viewCenterWorldY = (viewportH * 0.48 - wb.panY) / wb.zoom;

  // ── Layer 1: Draw True 3D Rounded-Slab Territory Islands (Sorted Back-to-Front by 3D View Depth) ──
  const nextTerritoryBoxes: WorldTerritoryHitBox[] = [];
  const preparedTerritories: Array<{
    tid: string;
    bnd: {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      info: TerritoryLayoutInfo;
      nodeCount: number;
      maxNodePresence: number;
      hasFocusedOrHoveredNode: boolean;
    };
    smoothBnd: { minX: number; minY: number; maxX: number; maxY: number };
    focusAlpha: number;
    centerDepth: number;
    isDimmed: boolean;
    isActiveDoc: boolean;
    isSelectable: boolean;
    boxWx: number;
    boxWy: number;
    boxWw: number;
    boxWh: number;
    clampedMaxX: number;
    clampedMaxY: number;
    captionLayout: TerritoryCaptionLayout3D;
  }> = [];

  for (const [tid, bnd] of territoryBounds.entries()) {
    if (!Number.isFinite(bnd.minX) || (bnd.nodeCount === 0 && bnd.maxNodePresence < 0.08)) {
      continue;
    }
    const smoothBnd = getInterpolatedTerritoryBounds(
      `3d::bnd::${tid}`,
      bnd.minX,
      bnd.minY,
      bnd.maxX,
      bnd.maxY,
      activelyDraggedTerritoryId === tid || Boolean(activelyDraggedNodeId),
    );
    const clampedMaxX = Math.max(smoothBnd.minX + 220, smoothBnd.maxX);
    const clampedMaxY = Math.max(smoothBnd.minY + 160, smoothBnd.maxY);

    const pNW = isoProject(smoothBnd.minX, smoothBnd.minY, 0);
    const pNE = isoProject(clampedMaxX, smoothBnd.minY, 0);
    const pSE = isoProject(clampedMaxX, clampedMaxY, 0);
    const pSW = isoProject(smoothBnd.minX, clampedMaxY, 0);

    const boxWx = Math.min(pNW.x, pNE.x, pSE.x, pSW.x);
    const boxWy = Math.min(pNW.y, pNE.y, pSE.y, pSW.y);
    const boxWw = Math.max(pNW.x, pNE.x, pSE.x, pSW.x) - boxWx;
    const boxWh = Math.max(pNW.y, pNE.y, pSE.y, pSW.y) - boxWy;

    const captionLayout = computeTerritoryCaptionLayout3D(
      ctx,
      smoothBnd.minX,
      smoothBnd.minY,
      clampedMaxX,
      rig,
      bnd.info.title,
      bnd.nodeCount,
    );

    const docScopeState = getTerritoryScope(bnd.info);
    const isActiveDoc = docScopeState.isActiveDoc;
    const isTerritorySelectable = docScopeState.isSelectable;
    const isOtherDocDimmed = docScopeState.isDimmedOtherDoc;

    const centerPt = isoProject(
      (smoothBnd.minX + clampedMaxX) * 0.5,
      (smoothBnd.minY + clampedMaxY) * 0.5,
      0,
    );
    const centerDist = Math.hypot(
      centerPt.x - viewCenterWorldX,
      centerPt.y - viewCenterWorldY,
    );
    const isViewportFocused = centerDist < 520 && wb.zoom >= 0.8;
    const isTerritoryFocused =
      !isOtherDocDimmed &&
      (bnd.hasFocusedOrHoveredNode ||
        wb.hoveredTerritoryId === tid ||
        activelyDraggedTerritoryId === tid ||
        (wb.hoveredTerritoryId === null && selectedCleanId === null && isActiveDoc && isViewportFocused));

    const prevFocus = wb.territoryFocusAlphaMap.get(`3d::${tid}`) ?? 0.15;
    const targetFocus = isOtherDocDimmed ? 0.0 : isTerritoryFocused ? 1.0 : isActiveDoc ? 0.25 : 0.0;
    const focusAlpha = prevFocus + (targetFocus - prevFocus) * 0.16;
    wb.territoryFocusAlphaMap.set(`3d::${tid}`, focusAlpha);

    preparedTerritories.push({
      tid,
      bnd,
      smoothBnd,
      focusAlpha,
      centerDepth: centerPt.depth,
      isDimmed: isOtherDocDimmed,
      isActiveDoc,
      isSelectable: isTerritorySelectable,
      boxWx,
      boxWy,
      boxWw,
      boxWh,
      clampedMaxX,
      clampedMaxY,
      captionLayout,
    });
  }

  // Sort territory islands back-to-front by 3D camera depth (`b.centerDepth - a.centerDepth`)
  preparedTerritories.sort((a, b) => b.centerDepth - a.centerDepth);
  for (const t of preparedTerritories) {
    nextTerritoryBoxes.push({
      case_id: t.bnd.info.case_id,
      rel_path: t.bnd.info.rel_path,
      title: t.bnd.info.title,
      wx: t.boxWx,
      wy: t.boxWy,
      ww: t.boxWw,
      wh: t.boxWh,
      headerWx: t.captionLayout.headerWx,
      headerWy: t.captionLayout.headerWy,
      headerWw: t.captionLayout.headerWw,
      headerWh: t.captionLayout.headerWh,
      headerOriginX: t.captionLayout.originX,
      headerOriginY: t.captionLayout.originY,
      headerTx: t.captionLayout.tx,
      headerTy: t.captionLayout.ty,
      headerBx: t.captionLayout.bx,
      headerBy: t.captionLayout.by,
      headerLocalMinX: t.captionLayout.localMinX,
      headerLocalMaxX: t.captionLayout.localMaxX,
      headerLocalMinY: t.captionLayout.localMinY,
      headerLocalMaxY: t.captionLayout.localMaxY,
      groundMinX: t.smoothBnd.minX,
      groundMinY: t.smoothBnd.minY,
      groundMaxX: t.clampedMaxX,
      groundMaxY: t.clampedMaxY,
      isActiveDoc: t.isActiveDoc,
      isSelectable: t.isSelectable,
    });
  }
  wb.renderedTerritoryHitBoxes = nextTerritoryBoxes;

  // Prepare sorted 3D node models and GPU SDF input descriptors
  const sortedModels = Array.from(sandboxNodes.entries())
    .filter(
      ([key, item]) =>
        !(
          item.node.branch_id === "main" &&
          key === item.node.node_id.replace(/^#/, "") &&
          sandboxNodes.has(`${key}::main`)
        ),
    )
    .sort((a, b) => b[1].depth - a[1].depth);

  const hexToRgb01 = (hex: string): [number, number, number] => {
    const c = hex.replace("#", "").trim();
    if (c.length !== 6) return [0.06, 0.73, 0.51];
    return [
      parseInt(c.slice(0, 2), 16) / 255,
      parseInt(c.slice(2, 4), 16) / 255,
      parseInt(c.slice(4, 6), 16) / 255,
    ];
  };

  const sdfSlabs: SdfTerritorySlabInput[] = preparedTerritories.map((t) => ({
    minX: t.smoothBnd.minX,
    minY: t.smoothBnd.minY,
    maxX: Math.max(t.smoothBnd.minX + 220, t.smoothBnd.maxX),
    maxY: Math.max(t.smoothBnd.minY + 160, t.smoothBnd.maxY),
    isPrinciple: t.bnd.info.kind === "principle",
    focusAlpha: t.focusAlpha,
    isDimmed: t.isDimmed,
  }));

  const sdfNodes: SdfNodeSculptureInput[] = sortedModels.map(([, item]) => {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const isOtherDoc = item.isDimmedOtherDoc;
    const branchAlpha = item.branchFocus.alphaMultiplier;
    const archetype = selectNodeMeshArchetype(
      item.node.node_type,
      item.effectiveStatus,
      item.node.layer,
    );
    const archetypeCode =
      archetype === "note_prism_gem"
        ? 1
        : archetype === "decision_citadel"
          ? 2
          : archetype === "principle_sanctuary"
            ? 3
            : archetype === "falsified_relic"
              ? 4
              : 0;
    const accentHex = isOtherDoc ? "#52525B" : item.smoothAccent;
    return {
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      archetypeCode,
      statusRgb: hexToRgb01(accentHex),
      isFocused: !isOtherDoc && isNodeSelected(cleanId),
      isHovered: !isOtherDoc && wb.hoveredNodeId === cleanId,
      isStale: item.effectiveStatus === "stale",
      inSpotlight: !isOtherDoc ? item.inSpotlight && branchAlpha >= 0.55 : false,
      emphasisMix: !isOtherDoc
        ? Math.max(item.emphMix, item.nodeWeight * 0.36) * item.temporalPresence * branchAlpha
        : 0.0,
      spotlightMix: !isOtherDoc ? item.spotMix * item.temporalPresence * branchAlpha : 0.0,
      opacity: item.visualOpacity,
      sculptureScale: item.scale3d,
      isDimmed: isOtherDoc,
      animPhase: computeNodeAnimPhase(cleanId),
    };
  });

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const sdfScene = {
    pixelWidth: ctx.canvas.width || Math.round(viewportW * dpr),
    pixelHeight: ctx.canvas.height || Math.round(viewportH * dpr),
    dpr,
    panX: wb.panX,
    panY: wb.panY,
    zoom: wb.zoom,
    theme,
    prevTheme: wb.themeTransitionFrom,
    themeMix: wb.themeTransitionMix,
    rig,
    animTick,
    slabs: sdfSlabs,
    nodes: sdfNodes,
  };

  // ── Layer 0: Unified 3D World-Space Stage Plane (Z = -22) physically coupled to all Territory Islands & Nodes ──
  if (!isNativeTauriWindow()) {
    sharedSdfStudioRenderer.renderBackdropPass(ctx, sdfScene);
  }

  // ── Layer 1: GPU Per-Pixel SDF Raymarched Multi-Tiered Territory Islands + 3D Corner Props ──
  const nextWhatIfChipHitBoxes: WorldWhatIfChipHitBox[] = [];
  const nextPluginChipHitBoxes: WorldPluginChipHitBox[] = [];
  const nextSwimlaneHeaderHitBoxes: WorldSwimlaneHeaderHitBox[] = [];
  const gpuSlabsRendered = sharedSdfStudioRenderer.renderSlabsPass(ctx, sdfScene);
  for (const t of preparedTerritories) {
    const clampedMaxX = t.clampedMaxX;
    const clampedMaxY = t.clampedMaxY;
    const isBeingDragged = activelyDraggedTerritoryId === t.bnd.info.case_id;
    if (!gpuSlabsRendered) {
      drawLowPolySandboxIsland(
        ctx,
        theme,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        clampedMaxY,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        animTick,
        t.isDimmed,
        isBeingDragged,
      );
    } else {
      drawMinimalTerritoryCaption3D(
        ctx,
        theme,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        rig,
        t.bnd.info,
        t.bnd.nodeCount,
        t.focusAlpha,
        t.isDimmed,
        isBeingDragged,
      );
    }
    if (wb.themeTransitionMix < 0.999 && wb.themeTransitionFrom !== theme) {
      const smoothMix =
        wb.themeTransitionMix * wb.themeTransitionMix * (3.0 - 2.0 * wb.themeTransitionMix);
      if (1.0 - smoothMix > 0.02) {
        ctx.save();
        ctx.globalAlpha = 1.0 - smoothMix;
        drawTerritorySceneProps3D(
          ctx,
          wb.themeTransitionFrom,
          t.smoothBnd.minX,
          t.smoothBnd.minY,
          clampedMaxX,
          clampedMaxY,
          rig,
          t.focusAlpha,
          animTick,
          t.isDimmed,
        );
        ctx.restore();
      }
      if (smoothMix > 0.02) {
        ctx.save();
        ctx.globalAlpha = smoothMix;
        drawTerritorySceneProps3D(
          ctx,
          theme,
          t.smoothBnd.minX,
          t.smoothBnd.minY,
          clampedMaxX,
          clampedMaxY,
          rig,
          t.focusAlpha,
          animTick,
          t.isDimmed,
        );
        ctx.restore();
      }
    } else {
      drawTerritorySceneProps3D(
        ctx,
        theme,
        t.smoothBnd.minX,
        t.smoothBnd.minY,
        clampedMaxX,
        clampedMaxY,
        rig,
        t.focusAlpha,
        animTick,
        t.isDimmed,
      );
    }

    // ── Layer 1.5: 3D Counterfactual Parallel Swimlane Zones (`what-if/*`) on Territory Slab Deck ──
    const lanes3d = territoryWhatIfLanes3d.get(t.tid);
    if (lanes3d && lanes3d.size > 0) {
      for (const [branchId, laneBnd] of lanes3d.entries()) {
        if (!Number.isFinite(laneBnd.minX)) continue;
        const wiToken = getWhatIfBranchVisualToken(branchId);
        const wiDetail = whatIfDetailsByBranch3d.get(branchId);
        const laneFocusProfile = computeNodeBranchFocusProfile("", branchId, branchFocusCtx3d);
        const laneHeaderKey3d = `whatif-lane-3d::${t.tid}::${branchId}`;
        const isLaneBeingDragged = wb.activelyDraggedSwimlaneKey === laneHeaderKey3d;
        const isLaneHovered =
          wb.hoveredWhatIfBranchId === branchId ||
          wb.hoveredSwimlaneHeaderKey === laneHeaderKey3d ||
          wb.hoveredWhatIfChipKey === laneHeaderKey3d ||
          isLaneBeingDragged;

        const lx0 = Math.max(t.smoothBnd.minX + 18, laneBnd.minX);
        const ly0 = Math.max(t.smoothBnd.minY + 42, laneBnd.minY - 36);
        const lx1 = Math.min(clampedMaxX - 18, Math.max(lx0 + 188, laneBnd.maxX));
        const ly1 = Math.min(clampedMaxY - 18, Math.max(ly0 + 118, laneBnd.maxY + 8));

        const p0 = isoProject(lx0, ly0, 1.2);
        const p1 = isoProject(lx1, ly0, 1.2);
        const p2 = isoProject(lx1, ly1, 1.2);
        const p3 = isoProject(lx0, ly1, 1.2);

        ctx.save();
        ctx.globalAlpha = (t.isDimmed ? 0.22 : 0.88) * laneFocusProfile.alphaMultiplier;
        ctx.fillStyle = t.isDimmed ? "rgba(18, 18, 26, 0.22)" : wiToken.laneFill;
        ctx.strokeStyle = t.isDimmed
          ? "rgba(148, 163, 184, 0.14)"
          : isLaneHovered
            ? wiToken.accentHex
            : wiToken.laneBorder;
        ctx.lineWidth = isLaneHovered ? 1.45 : 1.15;
        ctx.setLineDash([7, 4]);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineTo(p3.x, p3.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Planar 3D Swimlane Title projected onto the tilted `Z = 1.2` swimlane deck (0.00px drift, visual parity with Territory Captions)
        const friendlyName = formatWhatIfFriendlyName(branchId, wiDetail?.title);
        const pivotClean = wiDetail?.pivot_node_id?.replace(/^#/, "") || "";
        const laneBadgeText = pivotClean
          ? `· #${pivotClean} · ${laneBnd.count}`
          : `· ${laneBnd.count}`;
        const laneCaptionLayout = computeSwimlaneCaptionLayout3D(
          ctx,
          lx0,
          ly0,
          lx1,
          rig,
          friendlyName,
          laneBadgeText,
        );

        ctx.save();
        ctx.globalAlpha *= laneFocusProfile.alphaMultiplier;
        drawMinimalSwimlaneCaption3D(
          ctx,
          laneCaptionLayout,
          wiToken,
          t.focusAlpha,
          isLaneHovered,
          t.isDimmed,
          isLaneBeingDragged,
        );
        ctx.restore();

        nextSwimlaneHeaderHitBoxes.push({
          key: laneHeaderKey3d,
          case_id: t.tid,
          branch_id: branchId,
          pivot_node_id: pivotClean,
          wx: laneCaptionLayout.headerWx,
          wy: laneCaptionLayout.headerWy,
          ww: laneCaptionLayout.headerWw,
          wh: laneCaptionLayout.headerWh,
          isSelectable: t.isSelectable,
          headerOriginX: laneCaptionLayout.originX,
          headerOriginY: laneCaptionLayout.originY,
          headerTx: laneCaptionLayout.tx,
          headerTy: laneCaptionLayout.ty,
          headerBx: laneCaptionLayout.bx,
          headerBy: laneCaptionLayout.by,
          headerLocalMinX: laneCaptionLayout.localMinX,
          headerLocalMaxX: laneCaptionLayout.localMaxX,
          headerLocalMinY: laneCaptionLayout.localMinY,
          headerLocalMaxY: laneCaptionLayout.localMaxY,
        });
      }
    }
  }

  // Draw Dashed 3D Counterfactual Plinth Ring on slab floor beneath `what-if/*` sculptures
  for (const [, item] of sortedModels) {
    if (!item.node.branch_id || item.node.branch_id === "main" || item.temporalPresence < 0.15) {
      continue;
    }
    const wiToken = getWhatIfBranchVisualToken(item.node.branch_id);
    const rWorld = 30 * item.scale3d;
    ctx.save();
    ctx.globalAlpha =
      (item.isSelectable ? 0.68 + item.emphMix * 0.30 : 0.22) *
      item.temporalPresence *
      item.branchFocus.alphaMultiplier;
    ctx.strokeStyle = wiToken.accentHex;
    ctx.lineWidth = 1.25 + item.emphMix * 0.55;
    ctx.setLineDash([5, 3.5]);
    ctx.beginPath();
    for (let sIdx = 0; sIdx <= 24; sIdx++) {
      const ang = (sIdx / 24) * Math.PI * 2;
      const pt = isoProject(
        item.wx + Math.cos(ang) * rWorld,
        item.wy + Math.sin(ang) * rWorld,
        1.5,
      );
      if (sIdx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // ── Layer 2: Shadowless 3D Causal Light-Threads (无地面投影 · 纯净悬空流光能量弧) ──
  const sceneSculptureObstacles3D: SculptureObstacle3D[] = sortedModels
    .filter(([, item]) => item.temporalPresence >= 0.15)
    .map(([, item]) => ({
      id: item.node.node_id.replace(/^#/, ""),
      wx: item.wx,
      wy: item.wy,
      wz: item.wz,
      scale3d: item.scale3d,
    }));

  const effectiveSelectedCount3d =
    wb.selectedNodeIds.size > 0 ? wb.selectedNodeIds.size : selectedCleanId ? 1 : 0;
  const preparedEdges3d: Array<{
    edgeIdx: number;
    drawRank: number;
    e: EdgeCurveLayout;
    s: NonNullable<ReturnType<typeof sandboxNodes.get>>;
    tNode: NonNullable<ReturnType<typeof sandboxNodes.get>>;
    sClean: string;
    tClean: string;
    isEdgeOutsideActiveFile: boolean;
    isNeg: boolean;
    isWhatIf: boolean;
    wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
    isCrossDoc: boolean;
    edgeSalience: ReturnType<typeof computeEdgeWeightSalience>;
    edgeKey: string;
    edgeProfile: CanvasEdgeHighlightProfileResult;
  }> = [];

  let rawEdgeIdx = 0;
  for (const e of filteredScene3d.renderableEdges) {
    rawEdgeIdx++;
    const sClean = e.source_id.replace(/^#/, "");
    const tClean = e.target_id.replace(/^#/, "");
    if (
      e.branch_id !== "main" &&
      !shouldShowNodeInBranchView(e.branch_id, wb.SNAP.active_branch_id, wb.showAllWhatIfBranches) &&
      !sandboxNodes.has(`${sClean}::${e.branch_id}`) &&
      !sandboxNodes.has(`${tClean}::${e.branch_id}`)
    ) {
      continue;
    }
    const s = sandboxNodes.get(`${sClean}::${e.branch_id}`) ?? sandboxNodes.get(sClean);
    const tNode = sandboxNodes.get(`${tClean}::${e.branch_id}`) ?? sandboxNodes.get(tClean);
    if (!s || !tNode) continue;

    const edgeBranchAlpha = Math.min(
      s.branchFocus.alphaMultiplier,
      tNode.branchFocus.alphaMultiplier,
    );
    const isNeg = e.polarity === "negative" || e.polarity === "-";
    const isWhatIf = e.branch_id !== "main";
    const wiEdgeToken = isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null;
    const isCrossDoc = s.node.case_id !== tNode.node.case_id;
    const isEdgeOutsideActiveFile =
      wb.canvasScope === "file" && (!s.isSelectable || !tNode.isSelectable);
    const isSourceSelected = isNodeSelected(sClean);
    const isTargetSelected = isNodeSelected(tClean);
    const isSourceHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && sClean === wb.hoveredNodeId;
    const isTargetHovered =
      !isEdgeOutsideActiveFile && wb.hoveredNodeId !== null && tClean === wb.hoveredNodeId;

    const edgeSalience = computeEdgeWeightSalience(s.nodeWeight, tNode.nodeWeight);
    const edgeKey = `3d::${sClean}->${tClean}::${e.branch_id}`;
    const edgeProfile = evaluateCanvasEdgeHighlightProfile({
      mode: "3d",
      isDimmedOtherDoc: isEdgeOutsideActiveFile,
      hasSelection,
      selectedCount: effectiveSelectedCount3d,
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

    preparedEdges3d.push({
      edgeIdx: rawEdgeIdx,
      drawRank: edgeProfile.drawRank,
      e,
      s,
      tNode,
      sClean,
      tClean,
      isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      wiEdgeToken,
      isCrossDoc,
      edgeSalience,
      edgeKey,
      edgeProfile,
    });
  }

  // Sort 3D elevated arch edges so highlighted incident arches draw above dimmed background arches
  preparedEdges3d.sort((a, b) => a.drawRank - b.drawRank || a.edgeIdx - b.edgeIdx);

  for (const item of preparedEdges3d) {
    const {
      edgeIdx,
      e,
      s,
      tNode,
      sClean,
      tClean,
      isEdgeOutsideActiveFile,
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
      isDimmed: isEdgeOutsideActiveFile,
      isNeg,
      isWhatIf,
      branchId: e.branch_id,
      sourceAccentHex: s.smoothAccent,
      targetAccentHex: tNode.smoothAccent,
    });
    const pipeColor = edgeColors.midHex;

    ctx.save();

    // Pure Elevated 3D World-Space Arch Spline between Sculpture Crowns (roofX, roofY) — Zero Ground Projection & Zero Intermediate Sculpture Pierce!
    const startX = s.roofX;
    const startY = s.roofY;
    const endX = tNode.roofX;
    const endY = tNode.roofY;
    const ctrlCacheKey3D = `${wb.SNAP.active_project_id ?? "default"}::${edgeKey}`;
    const prevArch3D = wb.edgeSplineControlCache3D.get(ctrlCacheKey3D);
    const roofSpline = compute3DElevatedArchSpline({
      sourceId: sClean,
      targetId: tClean,
      sWx: s.wx,
      sWy: s.wy,
      sWz: s.wz,
      sScale3d: s.scale3d,
      tWx: tNode.wx,
      tWy: tNode.wy,
      tWz: tNode.wz,
      tScale3d: tNode.scale3d,
      algo: wb.activeLayoutAlgo,
      isCrossDoc,
      backboneWeight: edgeSalience.backboneWeight,
      obstacles3d: sceneSculptureObstacles3D,
      prevState: prevArch3D,
      dtSeconds: wb.lastFrameDt,
      projectPoint: (wx, wy, wz) => isoProject(wx, wy, wz),
    });
    wb.edgeSplineControlCache3D.set(ctrlCacheKey3D, {
      archLiftZ: roofSpline.archLiftZ,
      lateralShift: roofSpline.lateralShift,
    });

    // Pass 1: Soft Optical Bloom Halo (fades out toward unhighlighted endpoint)
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = createEdgeGradientOrColor(
      ctx,
      startX,
      startY,
      endX,
      endY,
      edgeColors,
      fadeProfile,
      0.18 + smoothHighlight * 0.10,
    );
    ctx.lineWidth =
      2.3 + edgeSalience.widthBoost3d * 1.6 + smoothHighlight * 2.5 + (isCrossDoc ? 0.6 : 0);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      endX,
      endY,
    );
    ctx.stroke();

    // Pass 2: Crisp Luminous Core Energy Filament (fades out toward unhighlighted endpoint)
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = createEdgeGradientOrColor(
      ctx,
      startX,
      startY,
      endX,
      endY,
      edgeColors,
      fadeProfile,
      1.0,
    );
    ctx.lineWidth =
      1.1 + edgeSalience.widthBoost3d + smoothHighlight * 0.90 + (isCrossDoc ? 0.25 : 0);
    if (isNeg) {
      ctx.setLineDash([6, 4]);
      ctx.lineDashOffset = -(animTick * 22);
    } else if (wiEdgeToken) {
      ctx.setLineDash(wiEdgeToken.edgeDashPattern);
      ctx.lineDashOffset = -(animTick * 18);
    }
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(
      roofSpline.c1x,
      roofSpline.c1y,
      roofSpline.c2x,
      roofSpline.c2y,
      endX,
      endY,
    );
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    // Fork Origin Ring (`◎`) on mainline pivot sculpture crown when a counterfactual edge diverges
    if (wiEdgeToken && s.node.branch_id === "main" && edgeTemporalPresence > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, fadeProfile.startAlpha * 1.25);
      ctx.strokeStyle = edgeColors.startHex;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(startX, startY, 5.8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Pass 3: Theme-Coordinated 3D Emitter/Receiver Terminals, Relation Badge & Directional Chevron
    if (smoothHighlight > 0.20 && edgeTemporalPresence > 0.1) {
      const termR = 1.6 + smoothHighlight * 0.75;
      ctx.fillStyle = edgeColors.startHex;
      ctx.globalAlpha = fadeProfile.startAlpha;
      ctx.beginPath();
      ctx.arc(startX, startY, termR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = edgeColors.endHex;
      ctx.globalAlpha = fadeProfile.endAlpha;
      ctx.beginPath();
      ctx.arc(endX, endY, termR, 0, Math.PI * 2);
      ctx.fill();

      const pNear = evalCubicBezier(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        0.82,
      );
      const pPrev = evalCubicBezier(
        startX,
        startY,
        roofSpline.c1x,
        roofSpline.c1y,
        roofSpline.c2x,
        roofSpline.c2y,
        endX,
        endY,
        0.78,
      );
      const tangAngle = Math.atan2(pNear.y - pPrev.y, pNear.x - pPrev.x);
      const chevLen = 3.8 + smoothHighlight * 1.5;
      ctx.globalAlpha = sampleEdgeFadeAlphaAtT(fadeProfile, 0.82);
      ctx.strokeStyle = edgeColors.endHex;
      ctx.lineWidth = 1.1 + smoothHighlight * 0.45;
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

      if (smoothHighlight > 0.56) {
        const mid = evalCubicBezier(
          startX,
          startY,
          roofSpline.c1x,
          roofSpline.c1y,
          roofSpline.c2x,
          roofSpline.c2y,
          endX,
          endY,
          0.5,
        );
        const relLabel = isNeg
          ? `! ${e.relation}`
          : wiEdgeToken
            ? `⑂ ${e.relation}`
            : e.relation;
        const midWeight =
          fadeProfile.fadesTowardSource || fadeProfile.fadesTowardTarget ? 0.72 : 1.0;
        ctx.save();
        ctx.globalAlpha =
          Math.min(0.95, (smoothHighlight - 0.56) * 2.2) * edgeTemporalPresence * midWeight;
        ctx.font = `600 8.5px "JetBrains Mono", "SF Mono", monospace`;
        const tw = ctx.measureText(relLabel).width + 10;
        ctx.fillStyle = "rgba(10, 14, 26, 0.90)";
        ctx.strokeStyle = pipeColor;
        ctx.lineWidth = 0.95;
        drawRoundedRect(ctx, mid.x - tw * 0.5, mid.y - 7, tw, 14, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isNeg ? "#FDA4AF" : wiEdgeToken ? wiEdgeToken.textHex : "#F1F5F9";
        ctx.fillText(relLabel, mid.x - tw * 0.5 + 5, mid.y + 2.8);
        ctx.restore();
      }
    }

    // Pass 4: Graduated Multi-Sample Comet Pulse Stream (smoothly fades out toward unhighlighted endpoint)
    if (smoothParticle > 0.03 && edgeTemporalPresence > 0.05) {
      const particleAlpha = Math.min(0.96, smoothParticle * 0.96) * edgeTemporalPresence;
      const speed = 0.19 + smoothHighlight * 0.13;
      const headPhase = (animTick * speed + edgeIdx * 0.19) % 1.0;

      const trailOffsets = [0, 0.026, 0.052];
      trailOffsets.forEach((off, tIdx) => {
        const pPhase = (headPhase - off + 1.0) % 1.0;
        const pWeight = sampleEdgeParticleWeightAtT(fadeProfile, pPhase);
        const weightedParticleAlpha = particleAlpha * pWeight;
        if (weightedParticleAlpha <= 0.02) return;
        const orb = evalCubicBezier(
          startX,
          startY,
          roofSpline.c1x,
          roofSpline.c1y,
          roofSpline.c2x,
          roofSpline.c2y,
          endX,
          endY,
          pPhase,
        );
        const sampleColor = lerpHexColor(edgeColors.startHex, edgeColors.endHex, pPhase);
        const falloff = tIdx === 0 ? 1.0 : tIdx === 1 ? 0.52 : 0.24;
        const rCore =
          (1.75 + smoothHighlight * 0.80) * (1 - tIdx * 0.24) * (0.65 + 0.35 * pWeight);

        ctx.save();
        if (tIdx === 0) {
          ctx.globalAlpha = weightedParticleAlpha * 0.32;
          ctx.fillStyle = sampleColor;
          ctx.beginPath();
          ctx.arc(
            orb.x,
            orb.y,
            (3.6 + smoothHighlight * 1.6) * (0.65 + 0.35 * pWeight),
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
        ctx.globalAlpha = weightedParticleAlpha * falloff;
        ctx.fillStyle = tIdx === 0 ? "#FAF9F5" : sampleColor;
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, rCore, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }

    ctx.restore();
  }

  // Order caption pass so focused/selected/hovered cards always draw on the highest z-layer above overlapping cards
  const captionModels = [...sortedModels].sort((a, b) => {
    const aClean = a[1].node.node_id.replace(/^#/, "");
    const bClean = b[1].node.node_id.replace(/^#/, "");
    const rankA = computeNodeCanvasLayerRank({
      isSelectable: a[1].isSelectable,
      isOtherDoc: a[1].isDimmedOtherDoc,
      isSelected: a[1].isSelectable && isNodeSelected(aClean),
      isFocused: a[1].isSelectable && aClean === selectedCleanId,
      isHovered: a[1].isSelectable && aClean === wb.hoveredNodeId,
      isHighlightedEntity: Boolean(
        a[1].isSelectable &&
          wb.SNAP?.highlighted_entity &&
          a[1].node.content.includes(wb.SNAP.highlighted_entity),
      ),
      inSpotlight: a[1].inSpotlight,
      expandMix: a[1].expandMix,
      spotMix: a[1].spotMix,
    });
    const rankB = computeNodeCanvasLayerRank({
      isSelectable: b[1].isSelectable,
      isOtherDoc: b[1].isDimmedOtherDoc,
      isSelected: b[1].isSelectable && isNodeSelected(bClean),
      isFocused: b[1].isSelectable && bClean === selectedCleanId,
      isHovered: b[1].isSelectable && bClean === wb.hoveredNodeId,
      isHighlightedEntity: Boolean(
        b[1].isSelectable &&
          wb.SNAP?.highlighted_entity &&
          b[1].node.content.includes(wb.SNAP.highlighted_entity),
      ),
      inSpotlight: b[1].inSpotlight,
      expandMix: b[1].expandMix,
      spotMix: b[1].spotMix,
    });
    return rankA - rankB || b[1].depth - a[1].depth;
  });
  const nodePos3d = new Map<string, { wx: number; wy: number; wz: number }>();
  for (const [, item] of captionModels) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    if (!nodePos3d.has(cleanId) || item.node.branch_id === "main") {
      nodePos3d.set(cleanId, { wx: item.wx, wy: item.wy, wz: item.wz });
    }
  }
  wb.pluginHost?.drawCanvasOverlays("under-nodes", {
    ctx,
    mode: "3d",
    zoom: wb.zoom,
    panX: wb.panX,
    panY: wb.panY,
    animTick,
    snapshot: wb.SNAP,
    nodePositions: nodePos3d,
    projectPoint: (wx, wy, wz = 0) => rig.projectPoint(wx, wy, wz),
  });

  // ── Layer 3: GPU Per-Pixel SDF Raymarched 3D Sculptures + Smoothly Expanding Full-Info Captions ──
  const gpuNodesRendered = sharedSdfStudioRenderer.renderNodesPass(ctx, sdfScene);
  const nextHitBoxes: WorldNodeHitBox[] = [];
  const nextSourceChipHitBoxes: WorldSourceChipHitBox[] = [];
  const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
    wb.SNAP.overview.branches ?? [],
    wb.SNAP.overview.what_if_details,
    wb.SNAP.scene.nodes,
  ).byPivotNodeId;

  for (const [, item] of captionModels) {
    const cleanId = item.node.node_id.replace(/^#/, "");
    const pivotBranches =
      item.node.branch_id === "main" ? (whatIfByPivotMap.get(cleanId) ?? []) : [];
    const isOtherDoc = item.isDimmedOtherDoc;
    const isEmphasized =
      !isOtherDoc &&
      (isNodeSelected(cleanId) ||
        wb.hoveredNodeId === cleanId ||
        item.temporalPulse > 0.28 ||
        (Boolean(spotlightSet) && item.inSpotlight));
    const isHighlightedEntity =
      !isOtherDoc &&
      Boolean(wb.SNAP.highlighted_entity && item.node.content.includes(wb.SNAP.highlighted_entity));

    const smoothExpand = item.expandMix * item.expandMix * (3 - 2 * item.expandMix);
    const localScale = computeAdaptiveDetailCardScale(wb.zoom, smoothExpand);
    ctx.font = `450 12px "Plus Jakarta Sans", "Inter", -apple-system, "PingFang SC", sans-serif`;
    const estFullLines = wrapCjkTextCached(ctx, item.node.content, 288 - 24, 6);
    const estLinkedSources = resolveNodeLinkedSources(item.node);
    const estSourcesBlockH = computeLinkedSourcesBlockHeight(estLinkedSources.length);
    const estWhatIfBlockH = 24;
    const estPluginChips = wb.pluginHost?.evaluateCardActionChips(item.node) ?? [];
    const estPluginChipsH = computePluginChipsBlockHeight(estPluginChips.length);
    const estPlateTargetH = Math.max(
      76,
      30 + estFullLines.length * 16.5 + estSourcesBlockH + estWhatIfBlockH + estPluginChipsH + 26,
    );
    const estCardW = (132 + (288 - 132) * smoothExpand) * localScale;
    const estCardH = (21 + (estPlateTargetH - 21) * smoothExpand) * localScale;
    const clampedCard = clampExpandedCardBoxInWorld(
      item.topX,
      item.topY + 13,
      estCardW,
      estCardH,
      smoothExpand,
      viewportW,
      viewportH,
    );
    const sculptureHalfW = 28 * item.scale3d;
    const sculptureTopY = Math.min(item.roofY, item.topY - 26 * item.scale3d) - 6;
    const hitMinX = Math.min(item.topX - sculptureHalfW, clampedCard.centerX - estCardW * 0.5);
    const hitMaxX = Math.max(item.topX + sculptureHalfW, clampedCard.centerX + estCardW * 0.5);
    const hitMinY = Math.min(sculptureTopY, clampedCard.topY);
    const hitMaxY = Math.max(item.topY + 36, clampedCard.topY + estCardH);

    if (item.temporalPresence > 0.45) {
      nextHitBoxes.push({
        node_id: cleanId,
        branch_id: item.node.branch_id,
        case_id: item.node.case_id,
        line_number: item.node.line_number,
        nodeWx: item.wx,
        nodeWy: item.wy,
        wx: hitMinX,
        wy: hitMinY,
        ww: hitMaxX - hitMinX,
        wh: hitMaxY - hitMinY,
        isActiveDoc: item.isActiveDoc,
        isSelectable: item.isSelectable,
      });
    }

    ctx.save();
    // Apply the exact same unified visualOpacity used by the 3D SDF sculpture pass above
    ctx.globalAlpha = item.visualOpacity;

    if (!gpuNodesRendered) {
      drawSkeuomorphicLowPolyNodeModel(
        ctx,
        rig,
        theme,
        item,
        cleanId,
        isEmphasized,
        isHighlightedEntity,
        animTick,
        isOtherDoc,
        viewportW,
        viewportH,
        nextSourceChipHitBoxes,
        pivotBranches,
        nextWhatIfChipHitBoxes,
        nextPluginChipHitBoxes,
      );
    } else {
      drawNodeSandboxCaption3D(
        ctx,
        theme,
        item,
        cleanId,
        isEmphasized,
        isHighlightedEntity,
        isOtherDoc,
        viewportW,
        viewportH,
        nextSourceChipHitBoxes,
        pivotBranches,
        nextWhatIfChipHitBoxes,
        nextPluginChipHitBoxes,
      );
    }

    ctx.restore();
  }
  wb.renderedNodeHitBoxes = nextHitBoxes;
  wb.renderedSourceChipHitBoxes = nextSourceChipHitBoxes;
  wb.renderedWhatIfChipHitBoxes = nextWhatIfChipHitBoxes;
  wb.renderedPluginChipHitBoxes = nextPluginChipHitBoxes;
  wb.renderedSwimlaneHeaderHitBoxes = nextSwimlaneHeaderHitBoxes;

  wb.pluginHost?.drawCanvasOverlays("over-nodes", {
    ctx,
    mode: "3d",
    zoom: wb.zoom,
    panX: wb.panX,
    panY: wb.panY,
    animTick,
    snapshot: wb.SNAP,
    nodePositions: nodePos3d,
    projectPoint: (wx, wy, wz = 0) => rig.projectPoint(wx, wy, wz),
  });
}
