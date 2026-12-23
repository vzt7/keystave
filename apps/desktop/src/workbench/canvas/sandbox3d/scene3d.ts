// 3D sandbox frame preparation: layout, scope dimming, selection and node placement.
import type { SdfNodeSculptureInput } from "../../../sdfStudioRenderer.ts";
import type { NodeBranchFocusProfile } from "../../../diffAndWhatIf.ts";
import { evaluateCurrentCanvasDocScope } from "../../core/canvasScope.ts";
import { hooks } from "../../core/hooks.ts";
import { NODE_FORM_TOP_Z, selectNodeMeshArchetype } from "../../../sdf/nodeForms.ts";
import { isVolumetric3DSceneActive, wb } from "../../core/state.ts";
import type { NodeSpatialLayout, RuntimeSnapshot } from "../../core/types.ts";
import { getTerritoryPaddingConfig } from "../../layout/layoutGeometry.ts";
import type { TerritoryLayoutInfo } from "../../layout/layoutTypes.ts";
import { getInterpolatedNodeWorldPos } from "../../layout/projectLayout.ts";
import {
  hasActiveCausalWave,
  hasCausalWaveTargets,
  sampleCausalWaveNodeEnergy,
} from "../causalWave.ts";
import { resolveNodeDetailCardTier } from "../detailCard/detailCardModel.ts";
import {
  isDomNodeDetailOverlayActive,
  notifyCanvasNodePointerLeave,
  syncNodeDetailSelection,
} from "../detailCard/nodeDetailStore.ts";
import type { WorldNodeHitBox } from "../canvasTypes.ts";
import { statusAccentColor } from "../drawPrimitives.ts";
import {
  compute3DNodeVisualOpacity,
  computeActiveSpotlightSet,
  resolveActiveEntitySpotlightName,
  resolveActiveTerritorySpotlightId,
  resolveEntitySpotlightNodeIds,
} from "../nodeRenderModel.ts";
import { stepNodeTemporalTransition } from "../nodeTemporal.ts";
import { syncSandboxSceneReach3D } from "../sandboxProjection.ts";
import { getOrBuildSceneStatic, type NodeStaticMeta } from "../sceneStatic.ts";
import type { FrameTheme } from "../theme/frameTheme.ts";

/** Builds this frame's 3D scene: territories, scope, selection, filtered nodes/edges and weights. */
export function prepareSandboxScene3D(snap: RuntimeSnapshot) {
  const scrubDate = snap.scrubber_timestamp;
  const sceneStatic = getOrBuildSceneStatic(snap, "3d");
  const {
    activeModeStatic,
    filteredScene: filteredScene3d,
    nodeWeightsMap,
    nodeByCleanId,
    whatIfDetailsByBranch: whatIfDetailsByBranch3d,
    whatIfByPivotMap,
  } = sceneStatic;
  const {
    spatialLayout: spatialLayout3d,
    territories,
    territoryScopeById,
    mappedNodes,
    territoryTotals,
  } = activeModeStatic;
  syncSandboxSceneReach3D(snap.active_project_id, activeModeStatic.sceneReach3D);
  const rig = wb.activeSandboxCameraRig;

  const getTerritoryScope = (tinfo: TerritoryLayoutInfo) =>
    territoryScopeById.get(tinfo.case_id) ??
    evaluateCurrentCanvasDocScope(tinfo.case_id, tinfo.rel_path, snap, wb.canvasScope);

  const isCaseSelectableInFileScope = (caseId: string): boolean => {
    const tinfo = territories.get(caseId);
    if (tinfo) return getTerritoryScope(tinfo).isSelectable;
    return evaluateCurrentCanvasDocScope(caseId, undefined, snap, wb.canvasScope).isSelectable;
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
      hooks.renderAgentContextBar();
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
    if (wb.hoveredEdgeBundleKey) {
      wb.hoveredEdgeBundleKey = null;
    }
  }

  // Normal Click (`!shiftKey`) selects ONLY the clicked node (`selectedNodeIds = {id}`, unpinned detail card).
  // `Shift + Click` (`shiftKey`) performs Multi-Selection (`多选`): adds/toggles nodes in `selectedNodeIds`
  // and pins their expanded detail cards open (`pinnedDetailNodeIds`), NEVER lighting up unselected nodes!
  const selectedCleanId = wb.focusedNodeId ? wb.focusedNodeId.replace(/^#/, "") : null;
  const hasSelection = wb.selectedNodeIds.size > 0 || selectedCleanId !== null;
  const onlyFocused = selectedCleanId !== null &&
    (wb.selectedNodeIds.size === 0 || (wb.selectedNodeIds.size === 1 && wb.selectedNodeIds.has(selectedCleanId)));
  const isNodeSelected = (cleanId: string) =>
    cleanId === selectedCleanId || (!onlyFocused && wb.selectedNodeIds.has(cleanId));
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
  const padCfg = getTerritoryPaddingConfig("3d");

  const isoProject = (wx: number, wy: number, wz: number) => rig.projectPoint(wx, wy, wz);

  type SandboxNodeEntry3D = {
    cleanId: string;
    meta: NodeStaticMeta;
    wx: number;
    wy: number;
    wz: number;
    nodeWeight: number;
    scale3d: number;
    arch: ReturnType<typeof selectNodeMeshArchetype>;
    slot: number;
    gpuInput?: SdfNodeSculptureInput;
    gpuStatus?: string;
    gpuAccent?: string;
    wireFlags?: number;
    sculptureHit?: WorldNodeHitBox;
    projectionVersion: number;
    baseWz: number;
    crownTopZ: number;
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
    waveSource: boolean;
    branchFocus: NodeBranchFocusProfile;
    inSpotlight: boolean;
    isHighlightedEntity: boolean;
    spotMix: number;
    emphMix: number;
    expandMix: number;
    inspectMix: number;
    visualOpacity: number;
    isDimmedOtherDoc: boolean;
    isActiveDoc: boolean;
    isSelectable: boolean;
    selectionMember: boolean;
  };

  const sandboxNodes = new Map<string, SandboxNodeEntry3D>();
  const primarySandboxEntries: Array<[string, SandboxNodeEntry3D]> = [];
  const placedNodesByMappedIdx = new Array<SandboxNodeEntry3D | undefined>(mappedNodes.length);

  const territoryCounter = new Map<string, number>();
  const territoryBounds = new Map<
    string,
    {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      minZ: number;
      maxZ: number;
      sumX: number;
      sumY: number;
      sumZ: number;
      zCount: number;
      minNodeRoofY: number;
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
      minZ: Number.POSITIVE_INFINITY,
      maxZ: Number.NEGATIVE_INFINITY,
      sumX: 0,
      sumY: 0,
      sumZ: 0,
      zCount: 0,
      minNodeRoofY: Number.POSITIVE_INFINITY,
      info: tinfo,
      nodeCount: 0,
      maxNodePresence: 0,
      hasFocusedOrHoveredNode: false,
    });
  }

  const territoryWhatIfLanes3d = new Map<
    string,
    Map<string, { minX: number; minY: number; maxX: number; maxY: number; count: number }>
  >();
  return {
    filteredScene3d,
    getTerritoryScope,
    hasSelection,
    isNodeSelected,
    isoProject,
    mappedNodes,
    neighborIndex: activeModeStatic.neighborIndex!,
    nodeWeightsMap,
    padCfg,
    placedNodesByMappedIdx,
    primarySandboxEntries,
    restOpacity: 1,
    rig,
    sandboxNodes,
    sceneStatic,
    scrubDate,
    selectedCleanId,
    spatialLayout3d,
    activeEntitySpotlightName,
    activeEntitySpotlightSet,
    hoveredEntitySpotlightName,
    spotlightSet,
    territories,
    territoryBounds,
    territoryCounter,
    territorySpotlightId,
    territoryTotals,
    territoryWhatIfLanes3d,
    whatIfByPivotMap,
    whatIfDetailsByBranch3d,
  };
}

export type SandboxScene3D = ReturnType<typeof prepareSandboxScene3D>;

// The rig can be recreated every frame. projectPoint depends only on these
// parameters, not screen pan, zoom or DPR. Version each entry independently
// so a node that was absent during an orbit still gets projected on return.
let projectionRig: SandboxScene3D["rig"] | undefined;
let projectionVersion = 0;
function updateProjectionVersion(rig: SandboxScene3D["rig"]) {
  const prev = projectionRig;
  if (!prev || prev.yaw !== rig.yaw || prev.pitch !== rig.pitch ||
      prev.lookAtX !== rig.lookAtX || prev.lookAtY !== rig.lookAtY || prev.lookAtZ !== rig.lookAtZ ||
      prev.orthoBlend !== rig.orthoBlend || prev.focalDistance !== rig.focalDistance) {
    projectionRig = rig;
    projectionVersion++;
  }
}

/** Places every node sculpture inside its territory island (fills `placedNodesByMappedIdx` and territory bounds). */
export function placeSandboxNodes3D(
  frame: FrameTheme,
  activelyDraggedNodeId: string | null,
  activelyDraggedTerritoryId: string | null,
  scene: SandboxScene3D,
) {
  const {
    activeEntitySpotlightName,
    activeEntitySpotlightSet,
    hasSelection,
    hoveredEntitySpotlightName,
    isNodeSelected,
    isoProject,
    mappedNodes,
    padCfg,
    placedNodesByMappedIdx,
    primarySandboxEntries,
    spotlightSet,
    territoryBounds,
    territorySpotlightId,
    territoryWhatIfLanes3d,
  } = scene;
  const activeTerritorySpotlightId = resolveActiveTerritorySpotlightId(
    activelyDraggedTerritoryId,
    territorySpotlightId,
  );
  const accentPrimary = frame.blend("accent.primary");
  const hasHighlightedEntity = Boolean(activeEntitySpotlightName);
  // A neighbor receives half the spotlight brightness lift, never focus, a halo or a pinned caption.
  const neighbors = hasSelection && !hasHighlightedEntity && !activeTerritorySpotlightId && !wb.pluginSpotlightSet
    ? scene.neighborIndex.neighborsFor(wb.selectedNodeIds, scene.selectedCleanId)
    : null;
  // Plain selection uses the same set for spotlight and membership. Transient
  // spotlights and a separately focused node retain their own lookup rules.
  const spotlightMatchesSelection = neighbors !== null && spotlightSet !== null &&
    (wb.selectedNodeIds.size === 0 || !scene.selectedCleanId || wb.selectedNodeIds.has(scene.selectedCleanId));
  const lightMixes = wb.nodeLightMix3DMap;
  const resetLights = lightMixes.size === 0;
  updateProjectionVersion(scene.rig);
  const hasCustomNodePos = wb.customNodePosMap.size > 0;
  const domDetailOverlay = isDomNodeDetailOverlayActive();
  const checkPinned = !domDetailOverlay && wb.pinnedDetailNodeIds.size > 0;
  const frameDt = Math.max(0.004, Math.min(0.05, wb.lastFrameDt || 1 / 60));
  const liftAlpha = 1 - Math.exp(-15.0 * frameDt);
  const emphAlpha = 1 - Math.exp(-15.0 * frameDt);
  const mixAlpha = 1 - Math.exp(-13.4 * frameDt);
  const morphFrame = wb.dimensionMorphFrame;
  const volumetricTargetMix = isVolumetric3DSceneActive() ? 1.0 : wb.volumetric3DMix;
  const waveNowSec = (typeof performance !== "undefined" ? performance.now() : Date.now()) * 0.001;
  const causalWaveActive = hasActiveCausalWave(waveNowSec);
  const morphExtrusionT = morphFrame ? Math.min(1, morphFrame.mix * 1.45) : 1;
  const morphExtrusionScale = morphFrame
    ? 0.75 + 0.25 * (1 - Math.pow(1 - morphExtrusionT, 3))
    : 1.0;
  const morphExtrusionLift = morphFrame
    ? (1 - Math.min(1, morphFrame.mix * 1.35)) * -14.0
    : 0.0;
  for (let globalIdx = 0; globalIdx < mappedNodes.length; globalIdx++) {
    const mapped = mappedNodes[globalIdx];
    const {
      n,
      meta,
      territoryKey,
      isReachedAtScrubber,
      scopeInfo: docScopeState,
      branchFocus,
      baseTargetOriginX,
      baseTargetOriginY,
      baseTargetOriginZ,
      nodeWeight,
      scale3d,
      mixKey,
      customKey,
      animCache,
    } = mapped;
    if (resetLights) animCache.lightMix3D = undefined;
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
    const statusFlash = temporalState.statusFlash ?? 0;
    const statusFlashLift =
      statusFlash > 0
        ? Math.sin(statusFlash * Math.PI) *
          (temporalState.statusFlashKind === "falsified"
            ? 9.5
            : temporalState.statusFlashKind === "restored"
              ? 6.5
              : 5.0)
        : 0;
    const nodeWaveEnergy =
      causalWaveActive && docScopeState.isSelectable
        ? sampleCausalWaveNodeEnergy(cleanId, waveNowSec)
        : 0;
    const waveLift = nodeWaveEnergy * 6.5;
    const slicePulseLift = temporalState.pulse > 0 ? Math.sin(temporalState.pulse * Math.PI) * 11.0 : 0;
    const entranceLift =
      smoothPresence < 0.999
        ? (1.0 - smoothPresence) * -18.0 + Math.sin(smoothPresence * Math.PI) * 5.0 * (1.0 - smoothPresence)
        : 0;
    const effectiveScale3d =
      scale3d * (smoothPresence < 0.999 ? 0.78 + 0.22 * smoothPresence : 1.0) * morphExtrusionScale;

    const isHovered = docScopeState.isSelectable && isReachedAtScrubber && cleanId === wb.hoveredNodeId;
    const selectionMember = hasSelection && isNodeSelected(cleanId);
    const isSelected = docScopeState.isSelectable && isReachedAtScrubber && selectionMember;
    const isShiftPinned =
      checkPinned && docScopeState.isSelectable && isReachedAtScrubber && wb.pinnedDetailNodeIds.has(cleanId);

    if (!animCache.initialized) {
      animCache.lift = wb.nodeHoverLiftMap.get(temporalKey) ?? 0;
      animCache.expandMix = wb.nodeInfoExpandMap.get(mixKey) ?? 0.0;
      animCache.inspectMix = wb.nodeInspectMixMap.get(mixKey) ?? 0.0;
      animCache.initialized = true;
    }

    // Reattach once on a new snapshot. In-place writes avoid a pair of
    // string-keyed map updates per node on every selection transition frame.
    let light = animCache.lightMix3D;
    if (!light) {
      light = lightMixes.get(mixKey);
      if (!light) {
        light = { spotMix: 1, emphMix: 0 };
        lightMixes.set(mixKey, light);
      }
      animCache.lightMix3D = light;
    }

    const inTerritorySpotlight =
      docScopeState.isSelectable &&
      activeTerritorySpotlightId !== null &&
      territoryKey === activeTerritorySpotlightId;
    const isOutsideTerritorySpotlight =
      activeTerritorySpotlightId !== null && territoryKey !== activeTerritorySpotlightId;
    const inSpotlight =
      docScopeState.isSelectable &&
      (activeTerritorySpotlightId !== null
        ? inTerritorySpotlight
        : spotlightMatchesSelection ? selectionMember : !spotlightSet || spotlightSet.has(cleanId));
    const isHighlightedEntity =
      docScopeState.isSelectable &&
      activeTerritorySpotlightId === null &&
      (activeEntitySpotlightSet ? activeEntitySpotlightSet.has(cleanId) : meta.inHighlightedEntity);
    const isOutsideTransientSpotlight =
      isOutsideTerritorySpotlight || (hoveredEntitySpotlightName !== null && !inSpotlight);

    // Item 5: Hovering a single node lifts ONLY that node (`+14px`); selecting lifts `+7px`; territory/entity spotlight lifts `+5.5px`
    const curLift = animCache.lift;
    const targetLift = isHovered
      ? 14
      : isSelected && !isOutsideTransientSpotlight
        ? 7
        : inTerritorySpotlight || isHighlightedEntity
          ? 5.5
          : 0;
    const nextLift =
      Math.abs(targetLift - curLift) < 1e-3 ? targetLift : curLift + (targetLift - curLift) * liftAlpha;
    if (nextLift !== curLift) {
      animCache.lift = nextLift;
      wb.nodeHoverLiftMap.set(temporalKey, nextLift);
      if (Math.abs(targetLift - nextLift) > 0.03) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    // Item 4: Check custom dragged node position first; otherwise use layout algorithm position
    const customPos = hasCustomNodePos ? wb.customNodePosMap.get(customKey) : undefined;
    const targetWx = customPos ? customPos.wx : baseTargetOriginX;
    const targetWy = customPos ? customPos.wy : baseTargetOriginY;
    const targetWz =
      customPos?.wz !== undefined
        ? customPos.wz * volumetricTargetMix
        : baseTargetOriginZ * volumetricTargetMix;
    const isBeingDragged =
      activelyDraggedNodeId === cleanId || activelyDraggedTerritoryId === territoryKey;
    // A 2D <-> 3D morph owns node motion: snap the layout lerp and blend from the node's spot under its 2D card
    const instantSnap = isBeingDragged || morphFrame !== null;
    let smoothPos = animCache.smoothPosRef;
    if (!smoothPos || instantSnap) {
      smoothPos = getInterpolatedNodeWorldPos(
        mixKey,
        targetWx,
        targetWy,
        instantSnap,
        targetWz,
      );
      animCache.smoothPosRef = smoothPos;
      if (
        !instantSnap &&
        (Math.abs(targetWx - smoothPos.wx) > 0.25 ||
          Math.abs(targetWy - smoothPos.wy) > 0.25 ||
          Math.abs(targetWz - smoothPos.wz) > 0.25)
      ) {
        wb.hasPendingLayoutLerp = true;
      }
    } else if (
      Math.abs(targetWx - smoothPos.wx) > 1e-3 ||
      Math.abs(targetWy - smoothPos.wy) > 1e-3 ||
      Math.abs(targetWz - smoothPos.wz) > 1e-3
    ) {
      smoothPos.wx += (targetWx - smoothPos.wx) * 0.18;
      smoothPos.wy += (targetWy - smoothPos.wy) * 0.18;
      smoothPos.wz += (targetWz - smoothPos.wz) * 0.18;
      if (
        Math.abs(targetWx - smoothPos.wx) > 0.25 ||
        Math.abs(targetWy - smoothPos.wy) > 0.25 ||
        Math.abs(targetWz - smoothPos.wz) > 0.25
      ) {
        wb.hasPendingLayoutLerp = true;
      }
    }
    const planPos = morphFrame?.planNodePositions.get(temporalKey);
    const wx = planPos ? planPos.wx + (smoothPos.wx - planPos.wx) * morphFrame!.mix : smoothPos.wx;
    const wy = planPos ? planPos.wy + (smoothPos.wy - planPos.wy) * morphFrame!.mix : smoothPos.wy;
    const baseWz = planPos ? smoothPos.wz * morphFrame!.mix : smoothPos.wz;
    const wz = baseWz + nextLift + slicePulseLift + statusFlashLift + waveLift + entranceLift + morphExtrusionLift;

    type PlacedEntry3D = NonNullable<(typeof placedNodesByMappedIdx)[number]>;
    let entry = animCache.placedEntry as PlacedEntry3D | undefined;
    // Expand 3D document territory boundary with generous redundant padding around every 3D model & nameplate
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
      const extraChronoBottom3d =
        wb.activeLayoutAlgo === "chronological" && bnd.info.kind !== "principle" ? 18 : 0;
      const extraSwimlaneTop3d = n.branch_id && n.branch_id !== "main" ? 28 : 0;
      bnd.minX = Math.min(bnd.minX, wx - 68 - padCfg.padX);
      bnd.minY = Math.min(bnd.minY, wy - 56 - padCfg.padTop - extraSwimlaneTop3d);
      bnd.maxX = Math.max(bnd.maxX, wx + 68 + padCfg.padX);
      bnd.maxY = Math.max(bnd.maxY, wy + 52 + padCfg.padBottom + extraChronoBottom3d);
      bnd.minZ = Math.min(bnd.minZ, baseWz);
      bnd.maxZ = Math.max(bnd.maxZ, baseWz);
      bnd.sumX += wx;
      bnd.sumY += wy;
      bnd.sumZ += baseWz;
      bnd.zCount += 1;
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

    const prevSpotMix = light.spotMix;
    const targetSpotMix = !docScopeState.isSelectable ? 0 : inSpotlight ? 1 : neighbors?.has(globalIdx) ? 0.5 : 0;
    const nextSpotMix =
      Math.abs(targetSpotMix - prevSpotMix) < 1e-3
        ? targetSpotMix
        : prevSpotMix + (targetSpotMix - prevSpotMix) * mixAlpha;
    if (nextSpotMix !== prevSpotMix) {
      light.spotMix = nextSpotMix;
      if (Math.abs(targetSpotMix - nextSpotMix) > 2e-3) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    const prevEmphMix = light.emphMix;
    const baseTargetEmph = isOutsideTransientSpotlight
      ? 0.0
      : isSelected
        ? 1.0
        : isHovered || inTerritorySpotlight
          ? 0.88
          : isHighlightedEntity
            ? 0.82
            : Boolean(spotlightSet) && inSpotlight
              ? 0.86
              : branchFocus.emphasisBoost;
    const targetEmphMix = Math.min(
      1.0,
      Math.max(
        baseTargetEmph,
        docScopeState.isSelectable
          ? Math.max(temporalState.pulse * 0.76, statusFlash * 0.95, nodeWaveEnergy * 0.85)
          : 0.0,
      ),
    );
    const nextEmphMix =
      Math.abs(targetEmphMix - prevEmphMix) < 1e-3
        ? targetEmphMix
        : prevEmphMix + (targetEmphMix - prevEmphMix) * emphAlpha;
    if (nextEmphMix !== prevEmphMix) {
      light.emphMix = nextEmphMix;
      if (Math.abs(targetEmphMix - nextEmphMix) > 2e-3) {
        wb.hasPendingLayoutLerp = true;
      }
    }

    const detailTier = domDetailOverlay
      ? "none"
      : resolveNodeDetailCardTier({
          isSelectable: docScopeState.isSelectable,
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

    const isDimmedOtherDoc = docScopeState.isDimmedOtherDoc;
    const visualOpacity = compute3DNodeVisualOpacity({
      isOtherDoc: isDimmedOtherDoc,
      isSelected: isSelected && !isOutsideTransientSpotlight,
      hasSelection,
      hasHighlightedEntity,
      spotMix: nextSpotMix,
      expandMix: nextExpandMix,
      temporalPresence: smoothPresence,
      branchAlphaMultiplier: branchFocus.alphaMultiplier,
    });

    // The common background fade can be sent once per draw. Group only
    // exact matches in the GPU pass, so spatial and temporal exceptions stay exact.
    if (!isDimmedOtherDoc && smoothPresence === 1 && branchFocus.alphaMultiplier === 1 &&
        visualOpacity < scene.restOpacity) scene.restOpacity = visualOpacity;
    const isSelectable = docScopeState.isSelectable && smoothPresence > 0.45;
    const renderEffectiveStatus = temporalState.heldStatus ?? effectiveStatus;
    let pair = animCache.placedPair as [string, PlacedEntry3D] | undefined;
    if (!entry || !pair) {
      // Shape and unscaled crown height are fixed for a mapped node's lifetime.
      const arch = selectNodeMeshArchetype(n.mesh_shape, n.class || n.rank);
      entry = {
        selectionMember,
        slot: globalIdx,
        projectionVersion: -1,
        baseWz,
        arch,
        cleanId,
        meta,
        wx,
        wy,
        wz,
        nodeWeight,
        scale3d: effectiveScale3d,
        crownTopZ: Math.min(32, (NODE_FORM_TOP_Z[arch] ?? 24) + 1.5),
        depth: 0,
        tileX: 0,
        tileY: 0,
        topX: 0,
        topY: 0,
        roofX: 0,
        roofY: 0,
        node: n,
        effectiveStatus: renderEffectiveStatus,
        smoothAccent: temporalState.accentHex,
        temporalPresence: smoothPresence,
        temporalPulse: temporalState.pulse,
        waveSource: causalWaveActive && hasCausalWaveTargets(cleanId),
        branchFocus,
        inSpotlight,
        isHighlightedEntity,
        spotMix: nextSpotMix,
        emphMix: nextEmphMix,
        expandMix: nextExpandMix,
        inspectMix: nextInspectMix,
        visualOpacity,
        isDimmedOtherDoc,
        isActiveDoc: docScopeState.isActiveDoc,
        isSelectable,
      };
      pair = [temporalKey, entry];
      animCache.placedEntry = entry;
      animCache.placedPair = pair;
    } else {
      entry.selectionMember = selectionMember;
      entry.nodeWeight = nodeWeight;
      entry.effectiveStatus = renderEffectiveStatus;
      entry.smoothAccent = temporalState.accentHex;
      entry.temporalPresence = smoothPresence;
      entry.temporalPulse = temporalState.pulse;
      entry.waveSource = causalWaveActive && hasCausalWaveTargets(cleanId);
      entry.branchFocus = branchFocus;
      entry.inSpotlight = inSpotlight;
      entry.isHighlightedEntity = isHighlightedEntity;
      entry.spotMix = nextSpotMix;
      entry.emphMix = nextEmphMix;
      entry.expandMix = nextExpandMix;
      entry.inspectMix = nextInspectMix;
      entry.visualOpacity = visualOpacity;
      entry.isDimmedOtherDoc = isDimmedOtherDoc;
      entry.isActiveDoc = docScopeState.isActiveDoc;
      entry.isSelectable = isSelectable;
    }

    if (entry.projectionVersion !== projectionVersion || entry.wx !== wx || entry.wy !== wy ||
        entry.wz !== wz || entry.baseWz !== baseWz || entry.scale3d !== effectiveScale3d) {
      const topPt = isoProject(wx, wy, wz);
      const tilePt = baseWz === wz ? topPt : isoProject(wx, wy, baseWz);
      const roofPt = isoProject(wx, wy, wz + entry.crownTopZ * effectiveScale3d);
      entry.sculptureHit = undefined;
      entry.projectionVersion = projectionVersion;
      entry.baseWz = baseWz;
      entry.wx = wx;
      entry.wy = wy;
      entry.wz = wz;
      entry.scale3d = effectiveScale3d;
      entry.depth = topPt.depth;
      entry.tileX = tilePt.x;
      entry.tileY = tilePt.y;
      entry.topX = topPt.x;
      entry.topY = topPt.y;
      entry.roofX = roofPt.x;
      entry.roofY = roofPt.y;
    }
    if (bnd) bnd.minNodeRoofY = Math.min(bnd.minNodeRoofY, entry.roofY);
    placedNodesByMappedIdx[globalIdx] = entry;
    primarySandboxEntries.push(pair);
  }
}
