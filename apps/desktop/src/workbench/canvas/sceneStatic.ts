// Per-snapshot & per-view-config static scene cache (`SceneStatic`).
// Precomputes filtered counterfactual graphs, structural node weights, spatial layouts,
// mapped territory nodes, pivot branch lookups, and per-node static metadata once when
// the snapshot or view configuration changes instead of rebuilding them on every rAF tick.
import { contentMentionsEntity, extractEntityNameFromToken } from "../../entityAvatar.ts";
import { isPrincipleTierNode, resolveNodeKindLabel } from "../../modeCatalog.ts";
import {
  computeNodeBranchFocusProfile,
  type FilteredCounterfactualSceneResult,
  filterAndOverlayCounterfactualScene,
  type NodeBranchFocusProfile,
  resolveWhatIfBranchesByPivot,
  shouldShowNodeInBranchView,
} from "../../diffAndWhatIf.ts";
import type { WhatIfBranchDetail } from "../../types.ts";
import { evaluateResolvedCanvasDocScopeItem, resolveActiveCanvasDocMatch, sameVaultFileCatalog } from "../core/hudModels.ts";
import { isVolumetric3DSceneActive, wb } from "../core/state.ts";
import type {
  CanvasDocScopeMode,
  EdgeCurveLayout,
  EdgeIntensityMode,
  LayoutAlgorithmId,
  NodeSpatialLayout,
  RuntimeSnapshot,
  TerritoryPaddingMode,
} from "../core/types.ts";
import {
  buildBranchFocusContext,
  getResolvedWhatIfDetails,
  getWhatIfBranchVisualToken,
} from "../dock/whatIfModel.ts";
import { type LinkedSourceChipSpec, resolveNodeLinkedSources } from "../editor/citationModel.ts";
import {
  type ProjectSpatialLayoutResult,
  type TerritoryLayoutInfo,
} from "../layout/layoutTypes.ts";
import {
  computeProjectSpatialLayout,
  computeTargetNodeOffsetInTerritory,
} from "../layout/projectLayout.ts";
import { isNodeKnownAsOf, statusAsOf } from "./asOfTime.ts";
import { getCustomNodePosKey } from "./customPositions.ts";
import { collectCustom3DNodePositions, measureLayoutSceneReach3D } from "./sandboxProjection.ts";
import type {
  EdgeArchState3D,
  EdgeSplineOffsets2D,
  EdgeSplineSolveMemo2D,
  EdgeSplineSolveMemo3D,
} from "./canvasTypes.ts";
import { nodeSelectionKey } from "./nodeIdentity.ts";
import { createSelectionNeighborIndex } from "./nodeRenderModel.ts";
import { statusAccentColor } from "./drawPrimitives.ts";
import { type EdgeBundle, groupEdgeBundles, resolveEdgeBundleKey } from "./edgeBundling.ts";
import {
  computeEdgeWeightSalience,
  computeSceneNodeWeights,
  type CanvasEdgeHighlightProfileResult,
  type EdgeEndpointColorPair,
  type EdgeWeightSalienceProfile,
  type NodeStructuralWeightProfile,
} from "./edgeStyling.ts";

const EMPTY_NODE_ENTITIES: readonly string[] = Object.freeze([]);

/**
 * Moves the active spotlight entity (sidebar hover preview or locked filter) to index 0 so
 * compact node cards and 3D captions always anchor the spotlighted entity first.
 */
export function orderNodeEntitiesForDisplay(
  entities: readonly string[],
  activeSpotlightEntity: string | null | undefined,
): readonly string[] {
  if (entities.length <= 1 || !activeSpotlightEntity) return entities;
  const cleanSpot = activeSpotlightEntity.replace(/^@+/, "").trim();
  if (!cleanSpot) return entities;
  const idx = entities.indexOf(cleanSpot);
  if (idx <= 0) return entities;
  const reordered = [cleanSpot];
  for (let i = 0; i < entities.length; i++) {
    if (i !== idx) reordered.push(entities[i]!);
  }
  return reordered;
}

export interface NodeStaticMeta {
  cleanId: string;
  nodeKey: string;
  selectionKey: string;
  territoryKey: string;
  isBranchVisible: boolean;
  isReachedAtScrubber: boolean;
  effectiveStatus: string;
  localIdx: number;
  resolvedTypeZh: string;
  resolvedTypeEn: string;
  dateLabel: string;
  linkedSources: LinkedSourceChipSpec[];
  linkedSourceCount: number;
  inHighlightedEntity: boolean;
  entities: readonly string[];
}

export interface MappedNodeAnimCache {
  initialized: boolean;
  lift: number;
  spotMix: number;
  emphMix: number;
  expandMix: number;
  inspectMix: number;
  smoothPosRef: { wx: number; wy: number; wz: number } | null;
  lastAccentPrimary: string;
  cachedTargetAccentHex: string;
  lightMix3D?: { spotMix: number; emphMix: number };
  placedEntry?: unknown;
  placedPair?: [string, unknown];
}

export interface MappedSceneNodeEntry {
  n: NodeSpatialLayout;
  meta: NodeStaticMeta;
  territoryKey: string;
  isReachedAtScrubber: boolean;
  tinfo: TerritoryLayoutInfo;
  scopeInfo: ReturnType<typeof evaluateResolvedCanvasDocScopeItem>;
  branchFocus: NodeBranchFocusProfile;
  baseTargetOriginX: number;
  baseTargetOriginY: number;
  baseTargetOriginZ: number;
  nodeWeight: number;
  scale2d: number;
  scale3d: number;
  restCardW: number;
  restCardH: number;
  mixKey: string;
  customKey: string;
  animCache: MappedNodeAnimCache;
}

export interface EdgeAnimCache2D {
  initialized: boolean;
  highlight: number | undefined;
  particle: number | undefined;
  offsets: EdgeSplineOffsets2D | undefined;
  memo: EdgeSplineSolveMemo2D | undefined;
  /** How far the edge sits on its bundle's trunk (`edgeBundling.ts`); reset while it is off screen. */
  bundleMix: number | undefined;
}

export interface EdgeAnimCache3D {
  /** Resume on a scene rebuild. Parallel relations still step their own local animation. */
  savedLight?: { highlight?: number; particle?: number };
  restingProfile?: CanvasEdgeHighlightProfileResult;
  restingIntensity?: EdgeIntensityMode;
  wireColors?: {
    source: string;
    target: string;
    sourceStatus: string;
    targetStatus: string;
    neutral: string;
    dimmed: boolean;
    blend: number;
    pair: EdgeEndpointColorPair;
  };
  initialized: boolean;
  highlight: number | undefined;
  particle: number | undefined;
  arch: EdgeArchState3D | undefined;
  memo: EdgeSplineSolveMemo3D | undefined;
  bundleMix: number | undefined;
}

export interface EdgeStaticMeta {
  edge: EdgeCurveLayout;
  orderIdx: number;
  sClean: string;
  tClean: string;
  sourceBranchKey: string;
  targetBranchKey: string;
  fanEdgeId: string;
  edgeKey2d: string;
  edgeKey3d: string;
  ctrlCacheKey2d: string;
  ctrlCacheKey3d: string;
  isBranchVisible: boolean;
  isNeg: boolean;
  isWhatIf: boolean;
  wiEdgeToken: ReturnType<typeof getWhatIfBranchVisualToken> | null;
  edgeSalience: EdgeWeightSalienceProfile;
  /** The edge's cross-document bundle in `SceneStatic.edgeBundles`, or -1. */
  bundleIdx: number;
  /** Whether the edge's source is in the bundle's `caseA`. */
  bundleSourceOnA: boolean;
  anim2d: EdgeAnimCache2D;
  anim3d: EdgeAnimCache3D;
}

export interface ModeSceneStatic {
  mode: "2d" | "3d";
  spatialLayout: ProjectSpatialLayoutResult;
  territories: Map<string, TerritoryLayoutInfo>;
  territoryScopeById: Map<
    string,
    ReturnType<typeof evaluateResolvedCanvasDocScopeItem>
  >;
  mappedNodes: MappedSceneNodeEntry[];
  territoryTotals: Map<string, number>;
  edgeSourceNodeIdx: Int32Array;
  edgeTargetNodeIdx: Int32Array;
  neighborIndex: ReturnType<typeof createSelectionNeighborIndex> | null;
  /** 3D only: `measureLayoutSceneReach3D` over the layout and dragged nodes; 0 in 2D. */
  sceneReach3D: number;
}

export interface SceneStatic {
  key: string;
  snap: RuntimeSnapshot;
  activeDocument: ReturnType<typeof resolveActiveCanvasDocMatch>;
  activeProjectMode: string;
  filteredScene: FilteredCounterfactualSceneResult<NodeSpatialLayout, EdgeCurveLayout>;
  staticEdges: EdgeStaticMeta[];
  edgeBundles: readonly EdgeBundle[];
  nodeWeightsMap: Map<string, NodeStructuralWeightProfile>;
  nodeBySelectionKey: Map<string, NodeSpatialLayout>;
  nodeStaticByKey: Map<string, NodeStaticMeta>;
  entitiesByCleanId: Map<string, readonly string[]>;
  entityHighlightSet: Set<string>;
  whatIfDetailsByBranch: Map<string, WhatIfBranchDetail>;
  whatIfByPivotMap: Map<string, WhatIfBranchDetail[]>;
  mode2d: ModeSceneStatic | null;
  mode3d: ModeSceneStatic | null;
}

let cachedSceneStatic: SceneStatic | null = null;
let cachedDocumentKey = "";
let sceneStaticBuildCount = 0;

export function getSceneStaticBuildCount(): number {
  return sceneStaticBuildCount;
}

export function resetSceneStaticCache(): void {
  cachedSceneStatic = null;
  sceneStaticBuildCount = 0;
}

function computeCustomOffsetsSignature(): string {
  if (wb.customTerritoryOffsetMap.size === 0) return "";
  const parts: string[] = [];
  for (const [k, v] of wb.customTerritoryOffsetMap.entries()) {
    parts.push(`${k}:${Math.round(v.dx)},${Math.round(v.dy)},${Math.round(v.dz ?? 0)}`);
  }
  return parts.join("|");
}

export function computeSceneStaticKey(
  snap: RuntimeSnapshot,
  opts?: {
    canvasScope?: CanvasDocScopeMode;
    layoutAlgo?: LayoutAlgorithmId;
    territoryPadding?: TerritoryPaddingMode;
    showAllWhatIf?: boolean;
  },
): string {
  const rev = snap.revisions;
  const revPart = rev
    ? `${rev.scene}:${rev.mutations}:${rev.config}`
    : `${snap.scene.nodes.length}:${snap.scene.edges.length}:${snap.vault_files.length}:${snap.overview?.recent_mutations?.length ?? 0}`;
  const scope = opts?.canvasScope ?? wb.canvasScope;
  const algo = opts?.layoutAlgo ?? wb.activeLayoutAlgo;
  const volumetricTag = isVolumetric3DSceneActive() ? "vol3d" : "planar";
  const pad = opts?.territoryPadding ?? wb.activeTerritoryPadding;
  const showAllWi = opts?.showAllWhatIf ?? wb.showAllWhatIfBranches;
  const wiCount = snap.overview?.what_if_details?.length ?? 0;
  const branchCount = snap.overview?.branches?.length ?? 0;
  return [
    snap.active_project_id,
    snap.active_project_root,
    revPart,
    snap.active_branch_id,
    showAllWi ? "1" : "0",
    snap.scrubber_timestamp ?? "LIVE",
    snap.highlighted_entity ?? "",
    scope,
    algo,
    volumetricTag,
    pad,
    `${wiCount}:${branchCount}`,
    computeCustomOffsetsSignature(),
    `${wb.layoutSolveGeneration}:${wb.pendingWorkerLayoutKey ?? ""}`,
  ].join("||");
}

function buildModeSceneStatic(
  base: SceneStatic,
  mode: "2d" | "3d",
): ModeSceneStatic {
  const {
    snap,
    filteredScene,
    activeProjectMode,
    entityHighlightSet,
    entitiesByCleanId,
    nodeStaticByKey,
  } = base;
  const scrubDate = snap.scrubber_timestamp;
  const spatialLayout = computeProjectSpatialLayout({ mode });
  const territories = spatialLayout.territories;
  const territoryScopeById = new Map<
    string,
    ReturnType<typeof evaluateResolvedCanvasDocScopeItem>
  >();
  const territoryList = Array.from(territories.values());

  for (const [tid, tinfo] of territories.entries()) {
    territoryScopeById.set(
      tid,
      evaluateResolvedCanvasDocScopeItem(wb.canvasScope, tinfo.case_id, tinfo.rel_path, base.activeDocument),
    );
  }

  const territoryTotals = new Map<string, number>();
  const territoryLocalCounter = new Map<string, number>();
  const mappedNodes: MappedSceneNodeEntry[] = [];

  for (const n of filteredScene.renderableNodes) {
    let territoryKey = n.case_id;
    if (!territories.has(territoryKey)) {
      const matched = territoryList.find(
        (tItem) =>
          tItem.case_id === n.case_id ||
          (tItem.kind === "principle" && isPrincipleTierNode(n)),
      );
      if (matched) {
        territoryKey = matched.case_id;
      }
    }
    if (!territories.has(territoryKey)) continue;

    const cleanId = n.node_id.replace(/^#/, "");
    const nodeKey = `${cleanId}::${n.branch_id}`;
    const isBranchVisible = shouldShowNodeInBranchView(
      n.branch_id,
      snap.active_branch_id,
      wb.showAllWhatIfBranches,
    );
    const isReachedAtScrubber = isBranchVisible && isNodeKnownAsOf(n, scrubDate);

    const localIdx = territoryLocalCounter.get(territoryKey) ?? 0;
    if (isBranchVisible) {
      territoryLocalCounter.set(territoryKey, localIdx + 1);
      territoryTotals.set(territoryKey, localIdx + 1);
    }

    const effectiveStatus = statusAsOf(n, scrubDate);

    let meta = nodeStaticByKey.get(nodeKey);
    if (!meta) {
      const linkedSources = resolveNodeLinkedSources(n);
      let nodeEntities = entitiesByCleanId.get(cleanId) ?? EMPTY_NODE_ENTITIES;
      if (nodeEntities.length === 0 && n.content.includes("@") && (snap.entity_names?.length ?? 0) > 0) {
        const matched: string[] = [];
        for (const ename of snap.entity_names) {
          if (contentMentionsEntity(n.content, ename)) {
            matched.push(ename);
          }
        }
        if (matched.length > 0) {
          nodeEntities = Object.freeze(matched);
        }
      }
      meta = {
        cleanId,
        nodeKey,
        selectionKey: n.branch_id && n.branch_id !== "main" ? nodeKey : cleanId,
        territoryKey,
        isBranchVisible,
        isReachedAtScrubber,
        effectiveStatus,
        localIdx,
        resolvedTypeZh: resolveNodeKindLabel(
          n.kind,
          snap.active_mode_schema ?? activeProjectMode,
          "zh",
        ),
        resolvedTypeEn: resolveNodeKindLabel(
          n.kind,
          snap.active_mode_schema ?? activeProjectMode,
          "en",
        ).toUpperCase(),
        dateLabel: n.event_time ? n.event_time.slice(5) : "",
        linkedSources,
        linkedSourceCount: linkedSources.length,
        inHighlightedEntity: entityHighlightSet.has(cleanId),
        entities: nodeEntities,
      };
      nodeStaticByKey.set(nodeKey, meta);
    } else {
      meta = {
        ...meta,
        territoryKey,
        isBranchVisible,
        isReachedAtScrubber,
        effectiveStatus,
        localIdx,
      };
    }

    mappedNodes.push({
      n,
      meta,
      territoryKey,
      isReachedAtScrubber,
      tinfo: territories.get(territoryKey)!,
      scopeInfo: territoryScopeById.get(territoryKey)!,
      branchFocus: null as unknown as NodeBranchFocusProfile,
      baseTargetOriginX: 0,
      baseTargetOriginY: 0,
      baseTargetOriginZ: 0,
      nodeWeight: 0,
      scale2d: 1,
      scale3d: 1,
      restCardW: 228,
      restCardH: 80,
      mixKey: `${mode}::${nodeKey}`,
      customKey: getCustomNodePosKey(cleanId, n.branch_id, mode),
      animCache: {
        initialized: false,
        lift: 0,
        spotMix: 1,
        emphMix: 0,
        expandMix: 0,
        inspectMix: 0,
        smoothPosRef: null,
        lastAccentPrimary: "",
        cachedTargetAccentHex: "",
      },
    });
  }

  const branchFocusCtx = buildBranchFocusContext();
  const nodeIdxByKey = new Map<string, number>();
  for (let i = 0; i < mappedNodes.length; i++) {
    const item = mappedNodes[i];
    const { n, meta, territoryKey, tinfo } = item;
    const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
    const offset = computeTargetNodeOffsetInTerritory(
      n,
      meta.localIdx,
      totalInTerritory,
      i,
      mode,
      spatialLayout.nodeOffsets,
    );
    item.baseTargetOriginX = tinfo.originX + offset.dx;
    item.baseTargetOriginY = tinfo.originY + offset.dy;
    item.baseTargetOriginZ = (tinfo.originZ ?? 0) + (offset.dz ?? 0);
    item.branchFocus = computeNodeBranchFocusProfile(meta.cleanId, n.branch_id, branchFocusCtx);
    const wp = base.nodeWeightsMap.get(meta.cleanId);
    const nodeWeight = wp?.weight ?? 0;
    const scale2d = wp?.scale2d ?? 1.0;
    const scale3d = wp?.scale3d ?? 1.0;
    item.nodeWeight = nodeWeight;
    item.scale2d = scale2d;
    item.scale3d = scale3d;
    item.restCardW = Math.round(228 * scale2d);
    item.restCardH = Math.round(82 * (0.97 + 0.08 * nodeWeight));
    const initAccent = statusAccentColor(
      meta.effectiveStatus,
      n.branch_id,
      "#10b981",
      n.class || n.kind,
    );
    item.animCache.lastAccentPrimary = "#10b981";
    item.animCache.cachedTargetAccentHex = initAccent;

    nodeIdxByKey.set(meta.nodeKey, i);
    if (!nodeIdxByKey.has(meta.cleanId) || n.branch_id === "main") {
      nodeIdxByKey.set(meta.cleanId, i);
    }
  }

  const edgeCount = base.staticEdges.length;
  const edgeSourceNodeIdx = new Int32Array(edgeCount);
  const edgeTargetNodeIdx = new Int32Array(edgeCount);
  const neighborIndex = mode === "3d"
    ? createSelectionNeighborIndex((slot) => mappedNodes[slot].meta.selectionKey)
    : null;
  for (let i = 0; i < edgeCount; i++) {
    const em = base.staticEdges[i];
    if (
      !em.isBranchVisible &&
      !nodeIdxByKey.has(em.sourceBranchKey) &&
      !nodeIdxByKey.has(em.targetBranchKey)
    ) {
      edgeSourceNodeIdx[i] = -1;
      edgeTargetNodeIdx[i] = -1;
      continue;
    }
    edgeSourceNodeIdx[i] =
      nodeIdxByKey.get(em.sourceBranchKey) ?? nodeIdxByKey.get(em.sClean) ?? -1;
    edgeTargetNodeIdx[i] =
      nodeIdxByKey.get(em.targetBranchKey) ?? nodeIdxByKey.get(em.tClean) ?? -1;
    neighborIndex?.addEdge(edgeSourceNodeIdx[i], edgeTargetNodeIdx[i], em.isBranchVisible);
  }

  return {
    mode,
    spatialLayout,
    territories,
    territoryScopeById,
    mappedNodes,
    territoryTotals,
    edgeSourceNodeIdx,
    edgeTargetNodeIdx,
    neighborIndex,
    sceneReach3D:
      mode === "3d"
        ? measureLayoutSceneReach3D(
            spatialLayout,
            collectCustom3DNodePositions(),
            wb.activeSandboxLookAtX,
            wb.activeSandboxLookAtY,
          )
        : 0,
  };
}

// File opens advance the file revision but reuse the scene in delta snapshots.
// Recheck the actual layout inputs once per replacement, never once per frame.
function canReuseScene(previous: RuntimeSnapshot, next: RuntimeSnapshot) {
  return !!next.revisions && previous.scene === next.scene &&
    previous.show_what_if_overlay === next.show_what_if_overlay &&
    sameVaultFileCatalog(previous.vault_files, next.vault_files);
}

function resolveSceneDocument(snap: RuntimeSnapshot) {
  return resolveActiveCanvasDocMatch(
    snap.active_file_path ?? "",
    snap.vault_files,
    wb.sourceReturnBreadcrumb?.caseId,
    wb.lastActiveCanvasDocRelPath,
  );
}

function refreshDocumentScope(mode: ModeSceneStatic | null, active: SceneStatic["activeDocument"]) {
  if (!mode) return;
  for (const [id, territory] of mode.territories) {
    // Mapped nodes share this reference with the territory and hit-test pass.
    Object.assign(mode.territoryScopeById.get(id)!,
      evaluateResolvedCanvasDocScopeItem(wb.canvasScope, territory.case_id, territory.rel_path, active));
  }
}

/**
 * Returns the cached `SceneStatic` for `snap` (and lazily populates `mode2d` or `mode3d`),
 * rebuilding only when the snapshot or view configuration key changes.
 */
export function getOrBuildSceneStatic(
  snap: RuntimeSnapshot,
  mode: "2d" | "3d",
): SceneStatic & { activeModeStatic: ModeSceneStatic } {
  const key = computeSceneStaticKey(snap);
  const documentKey = JSON.stringify([
    snap.active_file_path, wb.sourceReturnBreadcrumb?.caseId, wb.lastActiveCanvasDocRelPath,
  ]);
  if (!cachedSceneStatic || cachedSceneStatic.key !== key ||
      (cachedSceneStatic.snap !== snap && !canReuseScene(cachedSceneStatic.snap, snap))) {
    sceneStaticBuildCount += 1;
    const activeProjectMode =
      snap.projects?.find((p) => p.project_id === snap.active_project_id)?.mode ?? "decision_os";
    const filteredScene = filterAndOverlayCounterfactualScene(
      snap.scene.nodes,
      snap.scene.edges,
      snap.active_branch_id,
      wb.showAllWhatIfBranches,
    );
    const nodeWeightsMap = computeSceneNodeWeights(
      filteredScene.renderableNodes,
      filteredScene.renderableEdges,
    );
    const nodeBySelectionKey = new Map<string, NodeSpatialLayout>();
    const entitiesByCleanId = new Map<string, string[]>();
    const ribbons = snap.scene.entity_ribbons;
    if (ribbons && !Array.isArray(ribbons)) {
      for (const [key, ribbon] of Object.entries(ribbons)) {
        const ename = (ribbon?.entity_name || key).replace(/^@+/, "").trim();
        if (!ename || !Array.isArray(ribbon?.node_ids)) continue;
        for (const rawId of ribbon.node_ids) {
          const cid = rawId.replace(/^#/, "");
          let list = entitiesByCleanId.get(cid);
          if (!list) {
            list = [ename];
            entitiesByCleanId.set(cid, list);
          } else if (!list.includes(ename)) {
            list.push(ename);
          }
        }
      }
    }
    const entityHighlightSet = new Set<string>();
    const hlEntity = extractEntityNameFromToken(snap.highlighted_entity ?? "");
    if (hlEntity) {
      for (const [cid, entList] of entitiesByCleanId.entries()) {
        if (entList.includes(hlEntity)) {
          entityHighlightSet.add(cid);
        }
      }
    }
    const matchesHighlighted = (nd: NodeSpatialLayout): boolean => {
      if (!hlEntity) return false;
      const explicitEntities = (nd as { entities?: ReadonlyArray<string> }).entities;
      return (
        (Array.isArray(explicitEntities) &&
          explicitEntities.some((ent) => extractEntityNameFromToken(ent) === hlEntity)) ||
        contentMentionsEntity(nd.content, hlEntity)
      );
    };
    for (const nd of snap.scene.nodes) {
      const cleanId = nd.node_id.replace(/^#/, "");
      if (nd.branch_id && nd.branch_id !== "main") nodeBySelectionKey.set(nodeSelectionKey(cleanId, nd.branch_id), nd);
      if (!nodeBySelectionKey.has(cleanId) || nd.branch_id === "main") {
        nodeBySelectionKey.set(cleanId, nd);
      }
      if (matchesHighlighted(nd)) {
        entityHighlightSet.add(cleanId);
      }
    }
    for (const nd of filteredScene.renderableNodes) {
      const cleanId = nd.node_id.replace(/^#/, "");
      if (!nodeBySelectionKey.has(cleanId)) {
        nodeBySelectionKey.set(cleanId, nd);
      }
      if (matchesHighlighted(nd)) {
        entityHighlightSet.add(cleanId);
      }
    }

    const whatIfDetailsByBranch = new Map(
      getResolvedWhatIfDetails().map((d) => [d.branch_id, d]),
    );
    const whatIfByPivotMap = resolveWhatIfBranchesByPivot(
      snap.overview?.branches ?? [],
      snap.overview?.what_if_details,
      snap.scene.nodes,
    ).byPivotNodeId;
    const projectPrefix = `${snap.active_project_id ?? "default"}::`;
    const caseIdOf = (nodeId: string) => nodeBySelectionKey.get(nodeId.replace(/^#/, ""))?.case_id;
    const isNegativeEdge = (e: EdgeCurveLayout) => e.polarity === "negative" || e.polarity === "-";
    const { bundles: edgeBundles, bundleIdxByEdge } = groupEdgeBundles(
      filteredScene.renderableEdges.map((e) =>
        resolveEdgeBundleKey({
          sourceCaseId: caseIdOf(e.source_id),
          targetCaseId: caseIdOf(e.target_id),
          isNeg: isNegativeEdge(e),
          isWhatIf: e.branch_id !== "main",
        }),
      ),
    );
    const staticEdges: EdgeStaticMeta[] = filteredScene.renderableEdges.map((e, orderIdx) => {
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      const bundleIdx = bundleIdxByEdge[orderIdx] ?? -1;
      const fanEdgeId = `${sClean}->${tClean}::${e.branch_id}`;
      const edgeKey2d = `2d::${fanEdgeId}`;
      const edgeKey3d = `3d::${fanEdgeId}`;
      const isWhatIf = e.branch_id !== "main";
      return {
        edge: e,
        orderIdx,
        sClean,
        tClean,
        sourceBranchKey: `${sClean}::${e.branch_id}`,
        targetBranchKey: `${tClean}::${e.branch_id}`,
        fanEdgeId,
        edgeKey2d,
        edgeKey3d,
        ctrlCacheKey2d: `${projectPrefix}${edgeKey2d}`,
        ctrlCacheKey3d: `${projectPrefix}${edgeKey3d}`,
        isBranchVisible:
          !isWhatIf ||
          shouldShowNodeInBranchView(e.branch_id, snap.active_branch_id, wb.showAllWhatIfBranches),
        isNeg: isNegativeEdge(e),
        isWhatIf,
        wiEdgeToken: isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null,
        edgeSalience: computeEdgeWeightSalience(
          nodeWeightsMap.get(sClean)?.weight ?? 0,
          nodeWeightsMap.get(tClean)?.weight ?? 0,
        ),
        bundleIdx,
        bundleSourceOnA: bundleIdx >= 0 && caseIdOf(e.source_id) === edgeBundles[bundleIdx]?.caseA,
        anim2d: {
          initialized: false,
          highlight: undefined,
          particle: undefined,
          offsets: undefined,
          memo: undefined,
          bundleMix: undefined,
        },
        anim3d: {
          initialized: false,
          highlight: undefined,
          particle: undefined,
          arch: undefined,
          memo: undefined,
          bundleMix: undefined,
        },
      };
    });

    cachedSceneStatic = {
      key,
      snap,
      activeDocument: resolveSceneDocument(snap),
      activeProjectMode,
      filteredScene,
      staticEdges,
      edgeBundles,
      nodeWeightsMap,
      nodeBySelectionKey,
      nodeStaticByKey: new Map(),
      entitiesByCleanId,
      entityHighlightSet,
      whatIfDetailsByBranch,
      whatIfByPivotMap,
      mode2d: null,
      mode3d: null,
    };
  } else if (cachedDocumentKey !== documentKey) {
    cachedSceneStatic.snap = snap;
    const active = resolveSceneDocument(snap);
    cachedSceneStatic.activeDocument = active;
    refreshDocumentScope(cachedSceneStatic.mode2d, active);
    refreshDocumentScope(cachedSceneStatic.mode3d, active);
  } else if (cachedSceneStatic.snap !== snap) {
    // canReuseScene verified that document metadata and order haven't changed.
    cachedSceneStatic.snap = snap;
  }
  cachedDocumentKey = documentKey;

  if (mode === "2d") {
    if (!cachedSceneStatic.mode2d) {
      cachedSceneStatic.mode2d = buildModeSceneStatic(cachedSceneStatic, "2d");
    }
    return Object.assign(cachedSceneStatic, { activeModeStatic: cachedSceneStatic.mode2d });
  }
  if (!cachedSceneStatic.mode3d) {
    cachedSceneStatic.mode3d = buildModeSceneStatic(cachedSceneStatic, "3d");
  }
  return Object.assign(cachedSceneStatic, { activeModeStatic: cachedSceneStatic.mode3d });
}
