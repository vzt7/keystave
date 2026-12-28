// User-dragged node and territory offsets: persistence, keys and header hit-testing.
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { resolveActiveEffectiveLayoutAlgo, wb } from "../core/state.ts";

// ── Item 4: Free Node & Territory Dragging + Automatic Persistence of Custom Layout Positions ──
const CUSTOM_POS_STORAGE_KEY = "keystave_custom_node_positions_v1";
const CUSTOM_TERRITORY_OFFSET_STORAGE_KEY = "keystave_custom_territory_offsets_v1";

export function loadCustomNodePositionsFromStorage() {
  if (wb.SNAP?.scene) wb.zoomBoundsByScene.delete(wb.SNAP.scene);
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = window.localStorage.getItem(CUSTOM_POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { wx: number; wy: number; wz?: number }>;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.wx === "number" && typeof v.wy === "number") {
          wb.customNodePosMap.set(k, {
            wx: v.wx,
            wy: v.wy,
            ...(typeof v.wz === "number" && Number.isFinite(v.wz) ? { wz: v.wz } : {}),
          });
        }
      }
    }
    const rawTerr = window.localStorage.getItem(CUSTOM_TERRITORY_OFFSET_STORAGE_KEY);
    if (rawTerr) {
      const parsedTerr = JSON.parse(rawTerr) as Record<string, { dx: number; dy: number; dz?: number }>;
      for (const [k, v] of Object.entries(parsedTerr)) {
        if (v && typeof v.dx === "number" && typeof v.dy === "number") {
          wb.customTerritoryOffsetMap.set(k, {
            dx: v.dx,
            dy: v.dy,
            ...(typeof v.dz === "number" && Number.isFinite(v.dz) ? { dz: v.dz } : {}),
          });
        }
      }
    }
  } catch {
    // Ignore storage access errors in headless/sandbox environments
  }
}

export function saveCustomNodePositionsToStorage() {
  if (wb.SNAP?.scene) wb.zoomBoundsByScene.delete(wb.SNAP.scene);
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const obj: Record<string, { wx: number; wy: number; wz?: number }> = {};
    for (const [k, v] of wb.customNodePosMap.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(CUSTOM_POS_STORAGE_KEY, JSON.stringify(obj));

    const terrObj: Record<string, { dx: number; dy: number; dz?: number }> = {};
    for (const [k, v] of wb.customTerritoryOffsetMap.entries()) {
      terrObj[k] = v;
    }
    window.localStorage.setItem(CUSTOM_TERRITORY_OFFSET_STORAGE_KEY, JSON.stringify(terrObj));
  } catch {
    // Ignore storage write errors
  }
}

export function getCustomNodePosKey(
  cleanNodeId: string,
  branchId: string,
  mode: "2d" | "3d",
): string {
  const projId = wb.SNAP?.active_project_id ?? "default";
  const effectiveAlgo = resolveActiveEffectiveLayoutAlgo(mode);
  return `${projId}::${effectiveAlgo}::${mode}::${cleanNodeId}::${branchId}`;
}

export function getCustomTerritoryOffsetKey(caseId: string, mode: "2d" | "3d"): string {
  const projId = wb.SNAP?.active_project_id ?? "default";
  const effectiveAlgo = resolveActiveEffectiveLayoutAlgo(mode);
  return `${projId}::${effectiveAlgo}::${mode}::${caseId}`;
}

export interface TerritoryDragSnapshot {
  caseId: string;
  mode: "2d" | "3d";
  startOffsetDx: number;
  startOffsetDy: number;
  startCustomNodes: Array<{
    customKey: string;
    startWx: number;
    startWy: number;
  }>;
}

/**
 * Applies a world-space drag delta `(dWx, dWy)` to a territory's origin offset (`customTerritoryOffsetMap`)
 * AND to any nodes inside that territory that already have custom dragged positions (`customNodePosMap`),
 * so dragging a territory's title bar moves the entire territory and every node inside it as a cohesive unit.
 */
export function applyTerritoryDragDelta(
  snapshot: TerritoryDragSnapshot,
  dWx: number,
  dWy: number,
  territoryOffsetMap: Map<string, { dx: number; dy: number }> = wb.customTerritoryOffsetMap,
  nodePosMap: Map<string, { wx: number; wy: number }> = wb.customNodePosMap,
): { nextOffsetDx: number; nextOffsetDy: number } {
  const roundedDx = Math.round(dWx);
  const roundedDy = Math.round(dWy);
  const nextOffsetDx = snapshot.startOffsetDx + roundedDx;
  const nextOffsetDy = snapshot.startOffsetDy + roundedDy;
  const territoryKey = getCustomTerritoryOffsetKey(snapshot.caseId, snapshot.mode);
  territoryOffsetMap.set(territoryKey, {
    dx: nextOffsetDx,
    dy: nextOffsetDy,
  });
  for (const item of snapshot.startCustomNodes) {
    nodePosMap.set(item.customKey, {
      wx: item.startWx + roundedDx,
      wy: item.startWy + roundedDy,
    });
  }
  return { nextOffsetDx, nextOffsetDy };
}

/**
 * Hit-tests whether a cursor position hits a territory's draggable title header bar:
 * - In `3D` mode: when the exact 2D affine frame of `drawMinimalTerritoryCaption3D` is present
 *   (`headerOriginX`, `headerOriginY`, `headerTx`, `headerTy`, `headerBx`, `headerBy`), inverts the
 *   2×2 affine transform on `(worldMouseX, worldMouseY)` so the hit zone matches the rendered title pill
 *   with 0.00px offset across all zoom levels, pan offsets, territory world positions, and 3D camera angles.
 *   Falls back to the unprojected ground-plane top strip (`groundMinX .. groundMaxX`, `groundMinY .. groundMinY + 56`)
 *   when affine frame fields are omitted.
 * - In `2D` mode: checks the top header strip (`headerWx .. headerWx + headerWw`, `headerWy .. headerWy + headerWh`).
 */
export function hitTestTerritoryHeaderBox(
  box: {
    isSelectable: boolean;
    wx: number;
    wy: number;
    ww: number;
    wh: number;
    headerWx?: number;
    headerWy?: number;
    headerWw?: number;
    headerWh?: number;
    headerOriginX?: number;
    headerOriginY?: number;
    headerTx?: number;
    headerTy?: number;
    headerBx?: number;
    headerBy?: number;
    headerLocalMinX?: number;
    headerLocalMaxX?: number;
    headerLocalMinY?: number;
    headerLocalMaxY?: number;
    groundMinX?: number;
    groundMinY?: number;
    groundMaxX?: number;
    groundMaxY?: number;
    headerHidden?: boolean;
  },
  worldMouseX: number,
  worldMouseY: number,
  mode: "2d" | "3d" = "2d",
  groundPt?: { wx: number; wy: number } | null,
): boolean {
  if (!box.isSelectable || box.headerHidden) return false;
  if (
    mode === "3d" &&
    typeof box.headerOriginX === "number" &&
    typeof box.headerOriginY === "number" &&
    typeof box.headerTx === "number" &&
    typeof box.headerTy === "number" &&
    typeof box.headerBx === "number" &&
    typeof box.headerBy === "number"
  ) {
    const det = box.headerTx * box.headerBy - box.headerBx * box.headerTy;
    if (Math.abs(det) > 1e-6) {
      const dx = worldMouseX - box.headerOriginX;
      const dy = worldMouseY - box.headerOriginY;
      const localX = (dx * box.headerBy - box.headerBx * dy) / det;
      const localY = (box.headerTx * dy - box.headerTy * dx) / det;
      const minX = box.headerLocalMinX ?? -7;
      const maxX = box.headerLocalMaxX ?? 180;
      const minY = box.headerLocalMinY ?? -2;
      const maxY = box.headerLocalMaxY ?? 26.5;
      return localX >= minX && localX <= maxX && localY >= minY && localY <= maxY;
    }
  }
  if (
    mode === "3d" &&
    groundPt &&
    typeof box.groundMinX === "number" &&
    typeof box.groundMinY === "number" &&
    typeof box.groundMaxX === "number" &&
    typeof box.groundMaxY === "number"
  ) {
    const headerBandDepth = 56;
    return (
      groundPt.wx >= box.groundMinX - 8 &&
      groundPt.wx <= box.groundMaxX + 8 &&
      groundPt.wy >= box.groundMinY - 10 &&
      groundPt.wy <= Math.min(box.groundMaxY, box.groundMinY + headerBandDepth)
    );
  }
  const hx = box.headerWx ?? box.wx;
  const hy = box.headerWy ?? box.wy;
  const hw = box.headerWw ?? box.ww;
  const hh = box.headerWh ?? 46;
  return (
    worldMouseX >= hx &&
    worldMouseX <= hx + hw &&
    worldMouseY >= hy &&
    worldMouseY <= hy + hh
  );
}

/**
 * Hit-tests whether a cursor position hits a counterfactual What-If swimlane's draggable title header:
 * - In `3D` mode: when the exact 2D affine frame of `drawMinimalSwimlaneCaption3D` (`Z = 1.2`) is present,
 *   inverts `(headerTx, headerTy, headerBx, headerBy)` on `(worldMouseX, worldMouseY)` for 0.00px-drift hit-testing
 *   across all camera yaw/pitch angles, zoom levels, and swimlane positions.
 * - In `2D` mode: checks the top header strip `[wx .. wx + ww] × [wy .. wy + wh]`.
 */
export function hitTestSwimlaneHeaderBox(
  box: {
    isSelectable?: boolean;
    wx: number;
    wy: number;
    ww: number;
    wh: number;
    headerOriginX?: number;
    headerOriginY?: number;
    headerTx?: number;
    headerTy?: number;
    headerBx?: number;
    headerBy?: number;
    headerLocalMinX?: number;
    headerLocalMaxX?: number;
    headerLocalMinY?: number;
    headerLocalMaxY?: number;
  },
  worldMouseX: number,
  worldMouseY: number,
  mode: "2d" | "3d" = "2d",
): boolean {
  if (box.isSelectable === false) return false;
  if (
    mode === "3d" &&
    typeof box.headerOriginX === "number" &&
    typeof box.headerOriginY === "number" &&
    typeof box.headerTx === "number" &&
    typeof box.headerTy === "number" &&
    typeof box.headerBx === "number" &&
    typeof box.headerBy === "number"
  ) {
    const det = box.headerTx * box.headerBy - box.headerBx * box.headerTy;
    if (Math.abs(det) > 1e-6) {
      const dx = worldMouseX - box.headerOriginX;
      const dy = worldMouseY - box.headerOriginY;
      const localX = (dx * box.headerBy - box.headerBx * dy) / det;
      const localY = (box.headerTx * dy - box.headerTy * dx) / det;
      const minX = box.headerLocalMinX ?? -7;
      const maxX = box.headerLocalMaxX ?? 180;
      const minY = box.headerLocalMinY ?? -2;
      const maxY = box.headerLocalMaxY ?? 26.5;
      return localX >= minX && localX <= maxX && localY >= minY && localY <= maxY;
    }
  }
  return (
    worldMouseX >= box.wx &&
    worldMouseX <= box.wx + box.ww &&
    worldMouseY >= box.wy &&
    worldMouseY <= box.wy + box.wh
  );
}

export function hasCustomDraggedPositionsForActiveLayout(): boolean {
  const projId = wb.SNAP?.active_project_id ?? "default";
  const effectiveAlgo = resolveActiveEffectiveLayoutAlgo(wb.activeViewMode);
  const prefix = `${projId}::${effectiveAlgo}::`;
  for (const key of wb.customNodePosMap.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  for (const key of wb.customTerritoryOffsetMap.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

export function resetCustomDraggedPositions(announce = true) {
  const projId = wb.SNAP?.active_project_id ?? "default";
  const effectiveAlgo = resolveActiveEffectiveLayoutAlgo(wb.activeViewMode);
  const prefix = `${projId}::${effectiveAlgo}::`;
  for (const key of Array.from(wb.customNodePosMap.keys())) {
    if (key.startsWith(prefix)) {
      wb.customNodePosMap.delete(key);
    }
  }
  for (const key of Array.from(wb.customTerritoryOffsetMap.keys())) {
    if (key.startsWith(prefix)) {
      wb.customTerritoryOffsetMap.delete(key);
    }
  }
  saveCustomNodePositionsToStorage();
  wb.cameraMotionEnergy = Math.max(wb.cameraMotionEnergy, 0.7);
  if (announce) {
    showToast(t("layout.resetCustom"), "LAYOUT");
  }
}
