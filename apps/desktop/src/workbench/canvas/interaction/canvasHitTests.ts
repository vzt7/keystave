// Canvas pointer hit-testing and drag snapshots (territory, swimlane, source / what-if / plugin chips,
// detail-card causal rows).
import {
  filterAndOverlayCounterfactualScene,
  shouldShowNodeInBranchView,
  type SwimlaneDragSnapshot,
} from "../../../diffAndWhatIf.ts";
import { wb } from "../../core/state.ts";
import type { NodeSpatialLayout } from "../../core/types.ts";
import {
  computeProjectSpatialLayout,
  computeProjectTerritories,
  computeTargetNodeOffsetInTerritory,
} from "../../layout/projectLayout.ts";
import type {
  WorldCardEntityHitBox,
  WorldCardRelationHitBox,
  WorldCardTooltipHitBox,
  WorldEdgeBundleBadgeHitBox,
  WorldPluginChipHitBox,
  WorldSourceChipHitBox,
  WorldSwimlaneHeaderHitBox,
  WorldTerritoryHitBox,
  WorldWhatIfChipHitBox,
} from "../canvasTypes.ts";
import {
  getCustomNodePosKey,
  getCustomTerritoryOffsetKey,
  hitTestSwimlaneHeaderBox,
  hitTestTerritoryHeaderBox,
  type TerritoryDragSnapshot,
} from "../customPositions.ts";

export const collectSwimlaneDragSnapshot = (
  caseId: string,
  branchId: string,
  mode: "2d" | "3d",
): SwimlaneDragSnapshot => {
  const nodes: Array<{
    cleanId: string;
    customKey: string;
    startWx: number;
    startWy: number;
  }> = [];
  if (wb.SNAP && wb.SNAP.scene) {
    const spatialLayout = computeProjectSpatialLayout({ mode });
    const territories = spatialLayout.territories;
    const territoryTotals = new Map<string, number>();
    const territoryCounter = new Map<string, number>();
    const filteredDrag = filterAndOverlayCounterfactualScene(
      wb.SNAP.scene.nodes,
      wb.SNAP.scene.edges,
      wb.SNAP.active_branch_id,
      wb.showAllWhatIfBranches,
    );
    const mapped: Array<{
      n: NodeSpatialLayout;
      territoryKey: string;
      isBranchVisible: boolean;
    }> = [];
    for (const n of filteredDrag.renderableNodes) {
      let territoryKey = n.case_id;
      if (!territories.has(territoryKey)) {
        const matched = Array.from(territories.values()).find(
          (tItem) =>
            tItem.case_id === n.case_id ||
            (tItem.kind === "principle" && n.tier === "principle"),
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
      mapped.push({ n, territoryKey, isBranchVisible });
      if (isBranchVisible) {
        territoryTotals.set(territoryKey, (territoryTotals.get(territoryKey) ?? 0) + 1);
      }
    }

    mapped.forEach(({ n, territoryKey, isBranchVisible }, globalIdx) => {
      const localIdx = territoryCounter.get(territoryKey) ?? 0;
      if (isBranchVisible) {
        territoryCounter.set(territoryKey, localIdx + 1);
      }
      if (territoryKey !== caseId || n.branch_id !== branchId) return;
      const tinfo = territories.get(territoryKey);
      if (!tinfo) return;
      const cleanId = n.node_id.replace(/^#/, "");
      const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
      const existingCustom = wb.customNodePosMap.get(customKey);
      if (existingCustom) {
        nodes.push({
          cleanId,
          customKey,
          startWx: existingCustom.wx,
          startWy: existingCustom.wy,
        });
        return;
      }
      const hitBox = wb.renderedNodeHitBoxes.find(
        (b) => b.node_id === cleanId && b.branch_id === n.branch_id,
      );
      if (hitBox) {
        nodes.push({
          cleanId,
          customKey,
          startWx: Math.round(hitBox.nodeWx),
          startWy: Math.round(hitBox.nodeWy),
        });
        return;
      }
      const totalInTerritory = territoryTotals.get(territoryKey) ?? 1;
      const offset = computeTargetNodeOffsetInTerritory(
        n,
        localIdx,
        totalInTerritory,
        globalIdx,
        mode,
        spatialLayout.nodeOffsets,
      );
      nodes.push({
        cleanId,
        customKey,
        startWx: Math.round(tinfo.originX + offset.dx),
        startWy: Math.round(tinfo.originY + offset.dy),
      });
    });
  }
  return {
    caseId,
    branchId,
    mode,
    nodes,
  };
};

export const hitTestSwimlaneHeader = (
  worldX: number,
  worldY: number,
): WorldSwimlaneHeaderHitBox | null => {
  for (let i = wb.renderedSwimlaneHeaderHitBoxes.length - 1; i >= 0; i--) {
    const sh = wb.renderedSwimlaneHeaderHitBoxes[i];
    if (hitTestSwimlaneHeaderBox(sh, worldX, worldY, wb.activeViewMode)) {
      return sh;
    }
  }
  return null;
};

export const collectTerritoryCustomNodeSnapshot = (
  caseId: string,
  mode: "2d" | "3d",
): TerritoryDragSnapshot => {
  const territoryKey = getCustomTerritoryOffsetKey(caseId, mode);
  const curTerr = wb.customTerritoryOffsetMap.get(territoryKey) ?? { dx: 0, dy: 0 };
  const startCustomNodes: Array<{ customKey: string; startWx: number; startWy: number }> = [];
  if (wb.SNAP && wb.SNAP.scene) {
    const territories = computeProjectTerritories(mode);
    for (const n of wb.SNAP.scene.nodes) {
      let nodeTerritoryId = n.case_id;
      if (!territories.has(nodeTerritoryId)) {
        const matched = Array.from(territories.values()).find(
          (tItem) =>
            tItem.case_id === n.case_id ||
            (tItem.kind === "principle" && n.tier === "principle"),
        );
        if (matched) {
          nodeTerritoryId = matched.case_id;
        }
      }
      if (nodeTerritoryId !== caseId) continue;
      const cleanId = n.node_id.replace(/^#/, "");
      const customKey = getCustomNodePosKey(cleanId, n.branch_id, mode);
      const existingPos = wb.customNodePosMap.get(customKey);
      if (existingPos) {
        startCustomNodes.push({
          customKey,
          startWx: existingPos.wx,
          startWy: existingPos.wy,
        });
      }
    }
  }
  return {
    caseId,
    mode,
    startOffsetDx: curTerr.dx,
    startOffsetDy: curTerr.dy,
    startCustomNodes,
  };
};

export const hitTestTerritoryHeader = (
  worldX: number,
  worldY: number,
): WorldTerritoryHitBox | null => {
  const groundPt =
    wb.activeViewMode === "3d"
      ? wb.activeSandboxCameraRig.unprojectPointToGround(worldX, worldY)
      : null;
  for (let i = wb.renderedTerritoryHitBoxes.length - 1; i >= 0; i--) {
    const tb = wb.renderedTerritoryHitBoxes[i];
    if (hitTestTerritoryHeaderBox(tb, worldX, worldY, wb.activeViewMode, groundPt)) {
      return tb;
    }
  }
  return null;
};

export const hitTestSourceChip = (
  worldX: number,
  worldY: number,
): WorldSourceChipHitBox | null => {
  for (let i = wb.renderedSourceChipHitBoxes.length - 1; i >= 0; i--) {
    const chip = wb.renderedSourceChipHitBoxes[i];
    if (
      worldX >= chip.wx &&
      worldX <= chip.wx + chip.ww &&
      worldY >= chip.wy &&
      worldY <= chip.wy + chip.wh
    ) {
      return chip;
    }
  }
  return null;
};

export const hitTestWhatIfChip = (
  worldX: number,
  worldY: number,
): WorldWhatIfChipHitBox | null => {
  for (let i = wb.renderedWhatIfChipHitBoxes.length - 1; i >= 0; i--) {
    const chip = wb.renderedWhatIfChipHitBoxes[i];
    if (
      worldX >= chip.wx &&
      worldX <= chip.wx + chip.ww &&
      worldY >= chip.wy &&
      worldY <= chip.wy + chip.wh
    ) {
      return chip;
    }
  }
  return null;
};

export const hitTestPluginChip = (
  worldX: number,
  worldY: number,
): WorldPluginChipHitBox | null => {
  for (let i = wb.renderedPluginChipHitBoxes.length - 1; i >= 0; i--) {
    const chip = wb.renderedPluginChipHitBoxes[i];
    if (
      worldX >= chip.wx &&
      worldX <= chip.wx + chip.ww &&
      worldY >= chip.wy &&
      worldY <= chip.wy + chip.wh
    ) {
      return chip;
    }
  }
  return null;
};

export const hitTestCardRelation = (
  worldX: number,
  worldY: number,
): WorldCardRelationHitBox | null => {
  for (let i = wb.renderedCardRelationHitBoxes.length - 1; i >= 0; i--) {
    const row = wb.renderedCardRelationHitBoxes[i];
    if (
      worldX >= row.wx &&
      worldX <= row.wx + row.ww &&
      worldY >= row.wy &&
      worldY <= row.wy + row.wh
    ) {
      return row;
    }
  }
  return null;
};

export const hitTestCardEntityChip = (
  worldX: number,
  worldY: number,
): WorldCardEntityHitBox | null => {
  for (let i = wb.renderedCardEntityHitBoxes.length - 1; i >= 0; i--) {
    const chip = wb.renderedCardEntityHitBoxes[i];
    if (
      worldX >= chip.wx &&
      worldX <= chip.wx + chip.ww &&
      worldY >= chip.wy &&
      worldY <= chip.wy + chip.wh
    ) {
      return chip;
    }
  }
  return null;
};

export const hitTestCardTooltip = (
  worldX: number,
  worldY: number,
): WorldCardTooltipHitBox | null => {
  for (let i = wb.renderedCardTooltipHitBoxes.length - 1; i >= 0; i--) {
    const tip = wb.renderedCardTooltipHitBoxes[i];
    if (
      worldX >= tip.wx &&
      worldX <= tip.wx + tip.ww &&
      worldY >= tip.wy &&
      worldY <= tip.wy + tip.wh
    ) {
      return tip;
    }
  }
  return null;
};

/** Hit-tests cross-document edge bundle count badges (with a slight padding for easy targeting). */
export const hitTestEdgeBundleBadge = (
  worldX: number,
  worldY: number,
): WorldEdgeBundleBadgeHitBox | null => {
  const pad = 2 / Math.max(0.35, wb.zoom);
  for (let i = wb.renderedEdgeBundleBadgeHitBoxes.length - 1; i >= 0; i--) {
    const badge = wb.renderedEdgeBundleBadgeHitBoxes[i];
    if (badge.isDimmed) continue;
    if (
      worldX >= badge.wx - pad &&
      worldX <= badge.wx + badge.ww + pad &&
      worldY >= badge.wy - pad &&
      worldY <= badge.wy + badge.wh + pad
    ) {
      return badge;
    }
  }
  return null;
};

/** Resolves a human-readable document title for a bundle's `case_id` from the active snapshot. */
export const resolveBundleDocumentTitle = (caseId: string): string => {
  const files = wb.SNAP?.vault_files;
  if (files) {
    const match = files.find((f) => f.id === caseId);
    if (match?.title) return match.title;
  }
  return caseId;
};
