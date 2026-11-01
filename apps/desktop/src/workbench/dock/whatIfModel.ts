// What-if branch ordering, visual tokens, focus context and names.
import {
  type BranchFocusContext,
  resolveWhatIfBranchesByPivot,
  resolveWhatIfBranchVisualToken,
  type WhatIfBranchVisualToken,
} from "../../diffAndWhatIf.ts";
import type { WhatIfBranchDetail } from "../../types.ts";
import { themeBranchPalette } from "../canvas/theme/branchPalette.ts";
import { getCanvasTheme } from "../canvas/theme/themeRegistry.ts";
import { wb } from "../core/state.ts";

export function getResolvedWhatIfDetails(): WhatIfBranchDetail[] {
  if (!wb.SNAP) return [];
  return resolveWhatIfBranchesByPivot(
    wb.SNAP.overview.branches ?? [],
    wb.SNAP.overview.what_if_details,
    wb.SNAP.scene.nodes,
  ).details;
}

export function getOrderedWhatIfBranchIds(): string[] {
  if (!wb.SNAP) return [];
  const raw = wb.SNAP.overview?.branches ?? [];
  const list: string[] = [];
  for (const b of raw) {
    if (b && b !== "main" && !list.includes(b)) list.push(b);
  }
  for (const d of wb.SNAP.overview?.what_if_details ?? []) {
    if (d?.branch_id && d.branch_id !== "main" && !list.includes(d.branch_id)) {
      list.push(d.branch_id);
    }
  }
  for (const n of wb.SNAP.scene?.nodes ?? []) {
    if (n.branch_id && n.branch_id !== "main" && !list.includes(n.branch_id)) {
      list.push(n.branch_id);
    }
  }
  return list;
}

export function getWhatIfBranchVisualToken(branchId: string | undefined): WhatIfBranchVisualToken {
  return resolveWhatIfBranchVisualToken(
    branchId,
    getOrderedWhatIfBranchIds(),
    themeBranchPalette(getCanvasTheme(wb.SNAP?.active_theme_id)),
  );
}

export function buildBranchFocusContext(): BranchFocusContext {
  const details = getResolvedWhatIfDetails();
  const pivotMap = new Map<string, string>();
  for (const d of details) {
    if (d.branch_id && d.pivot_node_id) {
      pivotMap.set(d.branch_id, d.pivot_node_id.replace(/^#/, ""));
    }
  }
  return {
    activeBranchId: wb.SNAP?.active_branch_id || "main",
    showAllWhatIfBranches: wb.showAllWhatIfBranches,
    hoveredBranchId: wb.hoveredWhatIfBranchId,
    pivotNodeIdsByBranch: pivotMap,
  };
}

export function formatWhatIfFriendlyName(branchId: string, title?: string): string {
  const raw = (title || branchId || "").trim();
  const stripped = raw
    .replace(/^what-if\//i, "")
    .replace(/^平行推演[：:\s·-]*/i, "")
    .trim();
  return stripped || branchId.replace(/^what-if\//i, "");
}
