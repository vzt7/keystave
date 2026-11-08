// Per-snapshot & per-view-config static scene cache (`SceneStatic`).
// Precomputes filtered counterfactual graphs, structural node weights, spatial layouts,
// mapped territory nodes, pivot branch lookups, and per-node static metadata once when
// the snapshot or view configuration changes instead of rebuilding them on every rAF tick.
import { resolveChineseNodeTypeLabel } from "../../codemirrorKeystavePlugin.ts";
import {
  type FilteredCounterfactualSceneResult,
  filterAndOverlayCounterfactualScene,
  resolveWhatIfBranchesByPivot,
  shouldShowNodeInBranchView,
} from "../../diffAndWhatIf.ts";
import type { WhatIfBranchDetail } from "../../types.ts";
import { evaluateCanvasDocScopeItem } from "../core/hudModels.ts";
import { wb } from "../core/state.ts";
import type {
  CanvasDocScopeMode,
  EdgeCurveLayout,
  LayoutAlgorithmId,
  NodeSpatialLayout,
  RuntimeSnapshot,
  TerritoryPaddingMode,
} from "../core/types.ts";
import { getResolvedWhatIfDetails, getWhatIfBranchVisualToken } from "../dock/whatIfModel.ts";
import { type LinkedSourceChipSpec, resolveNodeLinkedSources } from "../editor/citationModel.ts";
import {
  type ProjectSpatialLayoutResult,
  type TerritoryLayoutInfo,
} from "../layout/layoutTypes.ts";
import { computeProjectSpatialLayout } from "../layout/projectLayout.ts";
import {
  computeSceneNodeWeights,
  type NodeStructuralWeightProfile,
} from "./edgeStyling.ts";

export interface NodeStaticMeta {
  cleanId: string;
  nodeKey: string;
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
}

export interface MappedSceneNodeEntry {
  n: NodeSpatialLayout;
  meta: NodeStaticMeta;
  territoryKey: string;
  isReachedAtScrubber: boolean;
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
}

export interface ModeSceneStatic {
  mode: "2d" | "3d";
  spatialLayout: ProjectSpatialLayoutResult;
  territories: Map<string, TerritoryLayoutInfo>;
  territoryScopeById: Map<
    string,
    ReturnType<typeof evaluateCanvasDocScopeItem>
  >;
  mappedNodes: MappedSceneNodeEntry[];
  territoryTotals: Map<string, number>;
}

export interface SceneStatic {
  key: string;
  snap: RuntimeSnapshot;
  activeProjectMode: string;
  filteredScene: FilteredCounterfactualSceneResult<NodeSpatialLayout, EdgeCurveLayout>;
  staticEdges: EdgeStaticMeta[];
  nodeWeightsMap: Map<string, NodeStructuralWeightProfile>;
  nodeByCleanId: Map<string, NodeSpatialLayout>;
  nodeStaticByKey: Map<string, NodeStaticMeta>;
  entityHighlightSet: Set<string>;
  whatIfDetailsByBranch: Map<string, WhatIfBranchDetail>;
  whatIfByPivotMap: Map<string, WhatIfBranchDetail[]>;
  mode2d: ModeSceneStatic | null;
  mode3d: ModeSceneStatic | null;
}

let cachedSceneStatic: SceneStatic | null = null;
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
    parts.push(`${k}:${Math.round(v.dx)},${Math.round(v.dy)}`);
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
    breadcrumbCaseId?: string | null;
  },
): string {
  const rev = snap.revisions;
  const revPart = rev
    ? `${rev.scene}:${rev.files}:${rev.mutations}`
    : `${snap.scene.nodes.length}:${snap.scene.edges.length}:${snap.vault_files.length}:${snap.overview?.recent_mutations?.length ?? 0}`;
  const scope = opts?.canvasScope ?? wb.canvasScope;
  const algo = opts?.layoutAlgo ?? wb.activeLayoutAlgo;
  const pad = opts?.territoryPadding ?? wb.activeTerritoryPadding;
  const showAllWi = opts?.showAllWhatIf ?? wb.showAllWhatIfBranches;
  const breadcrumb = opts?.breadcrumbCaseId ?? wb.sourceReturnBreadcrumb?.caseId ?? "";
  const wiCount = snap.overview?.what_if_details?.length ?? 0;
  const branchCount = snap.overview?.branches?.length ?? 0;
  return [
    snap.active_project_id,
    revPart,
    snap.active_branch_id,
    showAllWi ? "1" : "0",
    snap.scrubber_timestamp ?? "LIVE",
    snap.highlighted_entity ?? "",
    snap.active_file_path ?? "",
    scope,
    breadcrumb,
    algo,
    pad,
    `${wiCount}:${branchCount}`,
    computeCustomOffsetsSignature(),
  ].join("||");
}

function buildModeSceneStatic(
  base: SceneStatic,
  mode: "2d" | "3d",
): ModeSceneStatic {
  const { snap, filteredScene, activeProjectMode, entityHighlightSet, nodeStaticByKey } = base;
  const scrubDate = snap.scrubber_timestamp;
  const spatialLayout = computeProjectSpatialLayout({ mode });
  const territories = spatialLayout.territories;
  const territoryScopeById = new Map<
    string,
    ReturnType<typeof evaluateCanvasDocScopeItem>
  >();
  const territoryList = Array.from(territories.values());

  for (const [tid, tinfo] of territories.entries()) {
    territoryScopeById.set(
      tid,
      evaluateCanvasDocScopeItem(
        wb.canvasScope,
        tinfo.case_id,
        tinfo.rel_path,
        snap.active_file_path,
        snap.vault_files,
        wb.sourceReturnBreadcrumb?.caseId,
      ),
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
          (tItem.kind === "principle" && (n.layer === 5 || n.node_type === "principle")),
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
    const isReachedAtScrubber =
      isBranchVisible &&
      !(
        scrubDate &&
        n.event_time &&
        n.event_time > scrubDate &&
        n.recorded_at > scrubDate
      );

    const localIdx = territoryLocalCounter.get(territoryKey) ?? 0;
    if (isBranchVisible) {
      territoryLocalCounter.set(territoryKey, localIdx + 1);
      territoryTotals.set(territoryKey, localIdx + 1);
    }

    let effectiveStatus = n.status;
    if (
      scrubDate &&
      n.status === "falsified" &&
      n.invalidated_at &&
      n.invalidated_at > scrubDate
    ) {
      effectiveStatus = "active";
    }

    let meta = nodeStaticByKey.get(nodeKey);
    if (!meta) {
      const linkedSources = resolveNodeLinkedSources(n);
      meta = {
        cleanId,
        nodeKey,
        territoryKey,
        isBranchVisible,
        isReachedAtScrubber,
        effectiveStatus,
        localIdx,
        resolvedTypeZh: resolveChineseNodeTypeLabel(n.node_type, activeProjectMode),
        resolvedTypeEn: n.node_type.toUpperCase(),
        dateLabel: n.event_time ? n.event_time.slice(5) : "",
        linkedSources,
        linkedSourceCount: linkedSources.length,
        inHighlightedEntity: entityHighlightSet.has(cleanId),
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
    });
  }

  return {
    mode,
    spatialLayout,
    territories,
    territoryScopeById,
    mappedNodes,
    territoryTotals,
  };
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
  if (!cachedSceneStatic || cachedSceneStatic.snap !== snap || cachedSceneStatic.key !== key) {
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
    const nodeByCleanId = new Map<string, NodeSpatialLayout>();
    const entityHighlightSet = new Set<string>();
    const hlEntity = snap.highlighted_entity;
    for (const nd of snap.scene.nodes) {
      const cleanId = nd.node_id.replace(/^#/, "");
      if (!nodeByCleanId.has(cleanId) || nd.branch_id === "main") {
        nodeByCleanId.set(cleanId, nd);
      }
      if (hlEntity && nd.content.includes(hlEntity)) {
        entityHighlightSet.add(cleanId);
      }
    }
    for (const nd of filteredScene.renderableNodes) {
      const cleanId = nd.node_id.replace(/^#/, "");
      if (!nodeByCleanId.has(cleanId)) {
        nodeByCleanId.set(cleanId, nd);
      }
      if (hlEntity && nd.content.includes(hlEntity)) {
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
    const staticEdges: EdgeStaticMeta[] = filteredScene.renderableEdges.map((e, orderIdx) => {
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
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
        isNeg: e.polarity === "negative" || e.polarity === "-",
        isWhatIf,
        wiEdgeToken: isWhatIf ? getWhatIfBranchVisualToken(e.branch_id) : null,
      };
    });

    cachedSceneStatic = {
      key,
      snap,
      activeProjectMode,
      filteredScene,
      staticEdges,
      nodeWeightsMap,
      nodeByCleanId,
      nodeStaticByKey: new Map(),
      entityHighlightSet,
      whatIfDetailsByBranch,
      whatIfByPivotMap,
      mode2d: null,
      mode3d: null,
    };
  }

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
