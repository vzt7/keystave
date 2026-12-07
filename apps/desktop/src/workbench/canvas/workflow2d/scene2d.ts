// 2D workflow frame preparation: layout, scope dimming, selection and node placement.
import type { NodeBranchFocusProfile } from "../../../diffAndWhatIf.ts";
import { evaluateCanvasDocScopeItem } from "../../core/hudModels.ts";
import { wb } from "../../core/state.ts";
import type { NodeSpatialLayout, RuntimeSnapshot } from "../../core/types.ts";
import { buildBranchFocusContext } from "../../dock/whatIfModel.ts";
import { getTerritoryPaddingConfig } from "../../layout/layoutGeometry.ts";
import type { TerritoryLayoutInfo } from "../../layout/layoutTypes.ts";
import { getInterpolatedNodeWorldPos } from "../../layout/projectLayout.ts";
import { resolveNodeDetailCardTier } from "../detailCard/detailCardModel.ts";
import {
  isDomNodeDetailOverlayActive,
  notifyCanvasNodePointerLeave,
  syncNodeDetailSelection,
} from "../detailCard/nodeDetailStore.ts";
import { statusAccentColor } from "../drawPrimitives.ts";
import {
  computeActiveSpotlightSet,
  resolveActiveEntitySpotlightName,
  resolveActiveTerritorySpotlightId,
  resolveEntitySpotlightNodeIds,
} from "../nodeRenderModel.ts";
import { stepNodeTemporalTransition } from "../nodeTemporal.ts";
import { getOrBuildSceneStatic, type NodeStaticMeta } from "../sceneStatic.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";

/** Builds this frame's 2D scene: territories, scope, selection, filtered nodes/edges and weights. */
export function prepareWorkflowScene2D(snap: RuntimeSnapshot) {
  const scrubDate = snap.scrubber_timestamp;
  const sceneStatic = getOrBuildSceneStatic(snap, "2d");
  const {
    activeModeStatic,
    filteredScene: filteredScene2d,
    nodeWeightsMap,
    nodeByCleanId,
    whatIfDetailsByBranch,
    whatIfByPivotMap,
  } = sceneStatic;
  const {
    spatialLayout: spatialLayout2d,
    territories,
    territoryScopeById,
    mappedNodes,
    territoryTotals,
  } = activeModeStatic;

  const getTerritoryScope = (tinfo: TerritoryLayoutInfo) =>
    territoryScopeById.get(tinfo.case_id) ??
    evaluateCanvasDocScopeItem(
      wb.canvasScope,
      tinfo.case_id,
      tinfo.rel_path,
      wb.SNAP!.active_file_path,
      wb.SNAP!.vault_files,
      wb.sourceReturnBreadcrumb?.caseId,
    );

  const isCaseSelectableInFileScope = (caseId: string): boolean => {
    const tinfo = territories.get(caseId);
    if (tinfo) return getTerritoryScope(tinfo).isSelectable;
    return evaluateCanvasDocScopeItem(
      wb.canvasScope,
      caseId,
      undefined,
      snap.active_file_path,
      snap.vault_files,
      wb.sourceReturnBreadcrumb?.caseId,
    ).isSelectable;
  };

  if (wb.canvasScope === "file") {
    let prunedSelection = false;
    for (const selId of Array.from(wb.selectedNodeIds)) {
      const sNode = nodeByCleanId.get(selId);
      if (sNode && !isCaseSelectableInFileScope(sNode.case_id)) {
        wb.selectedNodeIds.delete(selId);
        wb.pinnedDetailNodeIds.delete(selId);
        prunedSelection = true;
      }
    }
    if (wb.focusedNodeId) {
      const cleanFocus = wb.focusedNodeId.replace(/^#/, "");
      const fNode = nodeByCleanId.get(cleanFocus);
      if (fNode && !isCaseSelectableInFileScope(fNode.case_id)) {
        const remaining = Array.from(wb.selectedNodeIds);
        wb.focusedNodeId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
        wb.focusedChainMode = wb.pinnedDetailNodeIds.size > 0;
        prunedSelection = true;
      }
    }
    if (prunedSelection) {
      syncNodeDetailSelection({
        selectedNodeIds: Array.from(wb.selectedNodeIds),
        focusedNodeId: wb.focusedNodeId,
      });
    }
    if (wb.hoveredNodeId) {
      const cleanHover = wb.hoveredNodeId.replace(/^#/, "");
      const hNode = nodeByCleanId.get(cleanHover);
      if (hNode && !isCaseSelectableInFileScope(hNode.case_id)) {
        wb.hoveredNodeId = null;
        notifyCanvasNodePointerLeave(true);
      }
    }
    if (wb.hoveredTerritoryId) {
      const hTerr = territories.get(wb.hoveredTerritoryId);
      if (hTerr && !getTerritoryScope(hTerr).isSelectable) {
        wb.hoveredTerritoryId = null;
      }
    }
    if (wb.hoveredTerritoryHeaderId) {
      const hHdrTerr = territories.get(wb.hoveredTerritoryHeaderId);
      if (hHdrTerr && !getTerritoryScope(hHdrTerr).isSelectable) {
        wb.hoveredTerritoryHeaderId = null;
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
  const territorySpotlightId = resolveActiveTerritorySpotlightId(null, wb.hoveredTerritoryHeaderId);
  const hoveredEntitySpotlightName = territorySpotlightId
    ? null
    : resolveActiveEntitySpotlightName(wb.hoveredEntityName, null);
  const activeEntitySpotlightName = territorySpotlightId
    ? null
    : resolveActiveEntitySpotlightName(wb.hoveredEntityName, wb.SNAP?.highlighted_entity ?? null);
  const activeEntitySpotlightSet = activeEntitySpotlightName
    ? resolveEntitySpotlightNodeIds(activeEntitySpotlightName)
    : null;
  const spotlightSet = computeActiveSpotlightSet(
    selectedCleanId,
    territorySpotlightId,
    hoveredEntitySpotlightName,
  );
  const padCfg = getTerritoryPaddingConfig("2d");

  const CARD_W = 228;
  const CARD_H = 82;

  type WorkflowNodeEntry2D = {
    cleanId: string;
    meta: NodeStaticMeta;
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
    isHighlightedEntity: boolean;
    spotMix: number;
    emphMix: number;
    expandMix: number;
    inspectMix: number;
    hoverLift: number;
    isActiveDoc: boolean;
    isOtherDoc: boolean;
    isSelectable: boolean;
  };

  const nodeWorkflowCoords = new Map<string, WorkflowNodeEntry2D>();
  const primaryWorkflowEntries: Array<[string, WorkflowNodeEntry2D]> = [];
  const placedNodesByMappedIdx = new Array<WorkflowNodeEntry2D | undefined>(mappedNodes.length);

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

  const branchFocusCtx = buildBranchFocusContext();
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
    placedNodesByMappedIdx,
    primaryWorkflowEntries,
    sceneStatic,
    scrubDate,
    selectedCleanId,
    spatialLayout2d,
    activeEntitySpotlightName,
    activeEntitySpotlightSet,
    hoveredEntitySpotlightName,
    spotlightSet,
    territories,
    territoryBounds,
    territoryCounter,
    territorySpotlightId,
    territoryTotals,
    territoryWhatIfLanes,
    whatIfByPivotMap,
    whatIfDetailsByBranch,
  };
}

export type WorkflowScene2D = ReturnType<typeof prepareWorkflowScene2D>;

/** Places every node card inside its territory (fills `placedNodesByMappedIdx` and territory bounds). */
export function placeWorkflowNodes2D(
  frame: FrameTheme,
  activelyDraggedNodeId: string | null,
  activelyDraggedTerritoryId: string | null,
  scene: WorkflowScene2D,
) {
  const {
    CARD_H,
    CARD_W,
    activeEntitySpotlightName,
    activeEntitySpotlightSet,
    hoveredEntitySpotlightName,
    isNodeSelected,
    mappedNodes,
    padCfg,
    placedNodesByMappedIdx,
    primaryWorkflowEntries,
    spotlightSet,
    territoryBounds,
    territorySpotlightId,
    territoryWhatIfLanes,
  } = scene;
  const activeTerritorySpotlightId = resolveActiveTerritorySpotlightId(
    activelyDraggedTerritoryId,
    territorySpotlightId,
  );
  const accentPrimary = frame.blend("accent.primary");
  const hasHighlightedEntity = Boolean(activeEntitySpotlightName);
  const hasCustomNodePos = wb.customNodePosMap.size > 0;
  const domDetailOverlay = isDomNodeDetailOverlayActive();
  const frameDt = Math.max(0.004, Math.min(0.05, wb.lastFrameDt || 1 / 60));
  const liftAlpha = 1 - Math.exp(-16.5 * frameDt);
  const emphAlpha = 1 - Math.exp(-15.0 * frameDt);
  const mixAlpha = 1 - Math.exp(-13.4 * frameDt);
  for (let globalIdx = 0; globalIdx < mappedNodes.length; globalIdx++) {
    const mapped = mappedNodes[globalIdx];
    const {
      n,
      meta,
      territoryKey,
      isReachedAtScrubber,
      scopeInfo,
      branchFocus,
      baseTargetOriginX,
      baseTargetOriginY,
      nodeWeight,
      scale2d,
      restCardW,
      restCardH,
      mixKey,
      customKey,
      animCache,
    } = mapped;
    const isOtherDoc = scopeInfo.isDimmedOtherDoc;
    const effectiveStatus = meta.effectiveStatus;

    const cleanId = meta.cleanId;
    const temporalKey = meta.nodeKey;
    if (animCache.lastAccentPrimary !== accentPrimary) {
      animCache.lastAccentPrimary = accentPrimary;
      animCache.cachedTargetAccentHex = statusAccentColor(
        effectiveStatus,
        n.branch_id,
        accentPrimary,
        n.class || n.kind,
        frame.theme.tokens["ink.muted"],
      );
    }
    const targetAccentHex = animCache.cachedTargetAccentHex;
    const prevTemporal = wb.nodeTemporalStateMap.get(temporalKey);
    const temporalState = stepNodeTemporalTransition(
      prevTemporal,
      isReachedAtScrubber,
      targetAccentHex,
      wb.lastFrameDt,
      effectiveStatus,
    );
    if (temporalState !== prevTemporal) {
      wb.nodeTemporalStateMap.set(temporalKey, temporalState);
    }
    if (temporalState.presence < 0.012 && !isReachedAtScrubber) {
      continue;
    }
    const smoothPresence =
      temporalState.presence === 1.0
        ? 1.0
        : temporalState.presence * temporalState.presence * (3 - 2 * temporalState.presence);
    const slicePulseLift = temporalState.pulse > 0 ? Math.sin(temporalState.pulse * Math.PI) * 5.5 : 0;
    const entranceLift = (1.0 - smoothPresence) * 12.5;

    const isHovered = !isOtherDoc && isReachedAtScrubber && cleanId === wb.hoveredNodeId;
    const isSelected = !isOtherDoc && isReachedAtScrubber && isNodeSelected(cleanId);
    const isShiftPinned = !isOtherDoc && isReachedAtScrubber && wb.pinnedDetailNodeIds.has(cleanId);

    if (!animCache.initialized) {
      animCache.lift = wb.nodeHoverLiftMap.get(mixKey) ?? 0;
      animCache.spotMix = wb.nodeSpotlightMixMap.get(mixKey) ?? 1.0;
      animCache.emphMix = wb.nodeEmphasisMixMap.get(mixKey) ?? 0.0;
      animCache.expandMix = wb.nodeInfoExpandMap.get(mixKey) ?? 0.0;
      animCache.inspectMix = wb.nodeInspectMixMap.get(mixKey) ?? 0.0;
      animCache.initialized = true;
    }

    const inTerritorySpotlight =
      !isOtherDoc &&
      activeTerritorySpotlightId !== null &&
      territoryKey === activeTerritorySpotlightId;
    const isOutsideTerritorySpotlight =
      activeTerritorySpotlightId !== null && territoryKey !== activeTerritorySpotlightId;
    const inSpotlight =
      !isOtherDoc &&
      (activeTerritorySpotlightId !== null
        ? inTerritorySpotlight
        : !spotlightSet || spotlightSet.has(cleanId));
    const isHighlightedEntity =
      !isOtherDoc &&
      activeTerritorySpotlightId === null &&
      (activeEntitySpotlightSet ? activeEntitySpotlightSet.has(cleanId) : meta.inHighlightedEntity);
    const isOutsideTransientSpotlight =
      isOutsideTerritorySpotlight || (hoveredEntitySpotlightName !== null && !inSpotlight);

    // Item 5: Single-node hover lift animation (and subtle group lift when territory or entity is spotlighted)
    const curLift = animCache.lift;
    const targetLift = isHovered
      ? 6.5
      : isSelected && !isOutsideTransientSpotlight
        ? 3.0
        : inTerritorySpotlight || isHighlightedEntity
          ? 2.5
          : 0;
    const nextLift =
      Math.abs(targetLift - curLift) < 1e-3 ? targetLift : curLift + (targetLift - curLift) * liftAlpha;
    if (nextLift !== curLift) {
      animCache.lift = nextLift;
      wb.nodeHoverLiftMap.set(mixKey, nextLift);
      if (Math.abs(targetLift - nextLift) > 0.02) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    // Item 4: Check custom dragged node position first; otherwise use layout algorithm position
    const customPos = hasCustomNodePos ? wb.customNodePosMap.get(customKey) : undefined;
    const targetCardX = customPos ? customPos.wx : baseTargetOriginX;
    const targetCardY = customPos ? customPos.wy : baseTargetOriginY;
    const isBeingDragged =
      activelyDraggedNodeId === cleanId || activelyDraggedTerritoryId === territoryKey;
    let smoothPos = animCache.smoothPosRef;
    if (!smoothPos || isBeingDragged) {
      smoothPos = getInterpolatedNodeWorldPos(
        mixKey,
        targetCardX,
        targetCardY,
        isBeingDragged,
      );
      animCache.smoothPosRef = smoothPos;
      if (
        !isBeingDragged &&
        (Math.abs(targetCardX - smoothPos.wx) > 0.25 ||
          Math.abs(targetCardY - smoothPos.wy) > 0.25)
      ) {
        wb.hasPendingLayoutLerp = true;
      }
    } else if (
      Math.abs(targetCardX - smoothPos.wx) > 1e-3 ||
      Math.abs(targetCardY - smoothPos.wy) > 1e-3
    ) {
      smoothPos.wx += (targetCardX - smoothPos.wx) * 0.18;
      smoothPos.wy += (targetCardY - smoothPos.wy) * 0.18;
      if (
        Math.abs(targetCardX - smoothPos.wx) > 0.25 ||
        Math.abs(targetCardY - smoothPos.wy) > 0.25
      ) {
        wb.hasPendingLayoutLerp = true;
      }
    }
    const baseCardX = smoothPos.wx;
    const baseCardY = smoothPos.wy;
    const cardX = baseCardX;
    const cardY = baseCardY - nextLift - slicePulseLift + entranceLift;
    const restOffsetX = (CARD_W - restCardW) * 0.5;
    const restOffsetY = (CARD_H - restCardH) * 0.5;

    const bnd = territoryBounds.get(territoryKey);
    if (bnd) {
      if (
        isReachedAtScrubber ||
        (!isReachedAtScrubber && (temporalState.holdSec ?? 0) > 0 && temporalState.presence > 0.5)
      ) {
        bnd.nodeCount++;
      }
      bnd.maxNodePresence = Math.max(bnd.maxNodePresence, smoothPresence);
      if (isHovered || isSelected || temporalState.pulse > 0.25) {
        bnd.hasFocusedOrHoveredNode = true;
      }
      const extraChronoBottom2d =
        wb.activeLayoutAlgo === "chronological" && bnd.info.kind !== "principle" ? 18 : 0;
      const extraSwimlaneTop2d = n.branch_id && n.branch_id !== "main" ? 24 : 0;
      bnd.minX = Math.min(bnd.minX, baseCardX + Math.min(0, restOffsetX) - padCfg.padX);
      bnd.minY = Math.min(
        bnd.minY,
        baseCardY + Math.min(0, restOffsetY) - padCfg.padTop - extraSwimlaneTop2d,
      );
      bnd.maxX = Math.max(
        bnd.maxX,
        baseCardX + Math.max(CARD_W, restOffsetX + restCardW) + padCfg.padX,
      );
      bnd.maxY = Math.max(
        bnd.maxY,
        baseCardY + Math.max(CARD_H, restOffsetY + restCardH) + padCfg.padBottom + extraChronoBottom2d,
      );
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

    const prevSpotMix = animCache.spotMix;
    const targetSpotMix = isOtherDoc ? 0.0 : inSpotlight ? 1.0 : 0.0;
    const nextSpotMix =
      Math.abs(targetSpotMix - prevSpotMix) < 1e-3
        ? targetSpotMix
        : prevSpotMix + (targetSpotMix - prevSpotMix) * mixAlpha;
    if (nextSpotMix !== prevSpotMix) {
      animCache.spotMix = nextSpotMix;
      wb.nodeSpotlightMixMap.set(mixKey, nextSpotMix);
      if (Math.abs(targetSpotMix - nextSpotMix) > 2e-3) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    const prevEmphMix = animCache.emphMix;
    const baseTargetEmph = isOutsideTransientSpotlight
      ? 0.0
      : isSelected
        ? 1.0
        : isHovered || inTerritorySpotlight
          ? 0.85
          : isHighlightedEntity
            ? 0.80
            : Boolean(spotlightSet) && inSpotlight
              ? 0.86
              : branchFocus.emphasisBoost;
    const targetEmphMix = Math.max(baseTargetEmph, isOtherDoc ? 0.0 : temporalState.pulse * 0.72);
    const nextEmphMix =
      Math.abs(targetEmphMix - prevEmphMix) < 1e-3
        ? targetEmphMix
        : prevEmphMix + (targetEmphMix - prevEmphMix) * emphAlpha;
    if (nextEmphMix !== prevEmphMix) {
      animCache.emphMix = nextEmphMix;
      wb.nodeEmphasisMixMap.set(mixKey, nextEmphMix);
      if (Math.abs(targetEmphMix - nextEmphMix) > 2e-3) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    const detailTier = domDetailOverlay
      ? "none"
      : resolveNodeDetailCardTier({
          isSelectable: scopeInfo.isSelectable,
          isHovered,
          isSelected,
          isShiftPinned,
          isHighlightedEntity,
          isEntityFocusSelected: hasHighlightedEntity && isSelected,
        });
    const prevExpandMix = animCache.expandMix;
    const targetExpandMix = detailTier === "none" ? 0.0 : 1.0;
    const nextExpandMix =
      Math.abs(targetExpandMix - prevExpandMix) < 1e-3
        ? targetExpandMix
        : prevExpandMix + (targetExpandMix - prevExpandMix) * mixAlpha;
    if (nextExpandMix !== prevExpandMix) {
      animCache.expandMix = nextExpandMix;
      wb.nodeInfoExpandMap.set(mixKey, nextExpandMix);
      if (Math.abs(targetExpandMix - nextExpandMix) > 2e-3) {
        wb.hasPendingLayoutLerp = true;
      }
    }
    const prevInspectMix = animCache.inspectMix;
    const targetInspectMix = detailTier === "inspect" ? 1.0 : 0.0;
    const nextInspectMix =
      Math.abs(targetInspectMix - prevInspectMix) < 1e-3
        ? targetInspectMix
        : prevInspectMix + (targetInspectMix - prevInspectMix) * mixAlpha;
    if (nextInspectMix !== prevInspectMix) {
      animCache.inspectMix = nextInspectMix;
      wb.nodeInspectMixMap.set(mixKey, nextInspectMix);
      if (Math.abs(targetInspectMix - nextInspectMix) > 2e-3) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    const inPortX = cardX + restOffsetX;
    const inPortY = cardY + CARD_H * 0.5;
    const outPortX = cardX + restOffsetX + restCardW;
    const outPortY = cardY + CARD_H * 0.5;
    const hoverLift = nextLift + slicePulseLift;
    const isSelectable = scopeInfo.isSelectable && smoothPresence > 0.45;
    const renderEffectiveStatus = temporalState.heldStatus ?? effectiveStatus;

    type PlacedEntry2D = NonNullable<(typeof placedNodesByMappedIdx)[number]>;
    let entry = animCache.placedEntry as PlacedEntry2D | undefined;
    let pair = animCache.placedPair as [string, PlacedEntry2D] | undefined;
    if (!entry || !pair) {
      entry = {
        cleanId,
        meta,
        nodeWx: baseCardX,
        nodeWy: baseCardY,
        wx: cardX,
        wy: cardY,
        restCardW,
        restCardH,
        nodeWeight,
        scale2d,
        inPortX,
        inPortY,
        outPortX,
        outPortY,
        node: n,
        effectiveStatus: renderEffectiveStatus,
        smoothAccent: temporalState.accentHex,
        temporalPresence: smoothPresence,
        temporalPulse: temporalState.pulse,
        branchFocus,
        inSpotlight,
        isHighlightedEntity,
        spotMix: nextSpotMix,
        emphMix: nextEmphMix,
        expandMix: nextExpandMix,
        inspectMix: nextInspectMix,
        hoverLift,
        isActiveDoc: scopeInfo.isActiveDoc,
        isOtherDoc,
        isSelectable,
      };
      pair = [temporalKey, entry];
      animCache.placedEntry = entry;
      animCache.placedPair = pair;
    } else {
      entry.nodeWx = baseCardX;
      entry.nodeWy = baseCardY;
      entry.wx = cardX;
      entry.wy = cardY;
      entry.restCardW = restCardW;
      entry.restCardH = restCardH;
      entry.nodeWeight = nodeWeight;
      entry.scale2d = scale2d;
      entry.inPortX = inPortX;
      entry.inPortY = inPortY;
      entry.outPortX = outPortX;
      entry.outPortY = outPortY;
      entry.effectiveStatus = renderEffectiveStatus;
      entry.smoothAccent = temporalState.accentHex;
      entry.temporalPresence = smoothPresence;
      entry.temporalPulse = temporalState.pulse;
      entry.branchFocus = branchFocus;
      entry.inSpotlight = inSpotlight;
      entry.isHighlightedEntity = isHighlightedEntity;
      entry.spotMix = nextSpotMix;
      entry.emphMix = nextEmphMix;
      entry.expandMix = nextExpandMix;
      entry.inspectMix = nextInspectMix;
      entry.hoverLift = hoverLift;
      entry.isActiveDoc = scopeInfo.isActiveDoc;
      entry.isOtherDoc = isOtherDoc;
      entry.isSelectable = isSelectable;
    }

    placedNodesByMappedIdx[globalIdx] = entry;
    primaryWorkflowEntries.push(pair);
  }
}
