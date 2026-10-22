import type { RecentMutationItem, WhatIfBranchDetail } from "./types.ts";

export interface MarkdownDiffLine {
  kind: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface MarkdownLineDiffResult {
  lines: MarkdownDiffLine[];
  addedCount: number;
  removedCount: number;
}

/**
 * Computes an exact line-by-line diff between `beforeText` and `afterText`
 * using LCS (Longest Common Subsequence).
 */
export function computeMarkdownLineDiff(
  beforeText: string,
  afterText: string,
): MarkdownLineDiffResult {
  const normalize = (raw: string): string[] => {
    const trimmed = raw.replace(/\r\n/g, "\n").replace(/\n$/, "");
    if (!trimmed) return [];
    return trimmed.split("\n");
  };

  const a = normalize(beforeText);
  const b = normalize(afterText);
  const m = a.length;
  const n = b.length;

  // LCS DP table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: MarkdownDiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let i = 0;
  let j = 0;
  let oldLn = 1;
  let newLn = 1;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({
        kind: "context",
        oldLine: oldLn++,
        newLine: newLn++,
        text: a[i],
      });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({
        kind: "del",
        oldLine: oldLn++,
        newLine: null,
        text: a[i],
      });
      removedCount++;
      i++;
    } else {
      lines.push({
        kind: "add",
        oldLine: null,
        newLine: newLn++,
        text: b[j],
      });
      addedCount++;
      j++;
    }
  }

  while (i < m) {
    lines.push({
      kind: "del",
      oldLine: oldLn++,
      newLine: null,
      text: a[i],
    });
    removedCount++;
    i++;
  }

  while (j < n) {
    lines.push({
      kind: "add",
      oldLine: null,
      newLine: newLn++,
      text: b[j],
    });
    addedCount++;
    j++;
  }

  return { lines, addedCount, removedCount };
}

/**
 * Resolves the exact `beforeMarkdown` and `afterMarkdown` for a given mutation in `recent_mutations`
 * (which is ordered newest-first, index 0 = latest mutation).
 */
export function resolveMutationBeforeAfterMarkdown(
  mutationId: string,
  mutations: RecentMutationItem[],
  currentFilePath: string,
  currentFileContent: string,
): {
  mutation: RecentMutationItem | null;
  targetFilePath: string;
  beforeMarkdown: string;
  afterMarkdown: string;
} {
  const idx = mutations.findIndex((m) => m.mutation_id === mutationId);
  if (idx < 0) {
    return {
      mutation: null,
      targetFilePath: currentFilePath,
      beforeMarkdown: currentFileContent,
      afterMarkdown: currentFileContent,
    };
  }
  const target = mutations[idx];
  const targetFilePath =
    target.file_path && target.file_path.trim().length > 0
      ? target.file_path
      : target.case_id === "core-principles"
        ? "principles/core-principles.md"
        : `cases/${target.case_id}.md`;

  const beforeMarkdown = target.previous_markdown ?? "";

  // Search from idx - 1 down to 0 for the immediately subsequent mutation on the same file/case
  let afterMarkdown = currentFileContent;
  for (let j = idx - 1; j >= 0; j--) {
    const newer = mutations[j];
    const newerPath =
      newer.file_path && newer.file_path.trim().length > 0
        ? newer.file_path
        : newer.case_id === "core-principles"
          ? "principles/core-principles.md"
          : `cases/${newer.case_id}.md`;
    if (
      (newerPath === targetFilePath || newer.case_id === target.case_id) &&
      typeof newer.previous_markdown === "string" &&
      newer.previous_markdown.length > 0
    ) {
      afterMarkdown = newer.previous_markdown;
      break;
    }
  }

  return {
    mutation: target,
    targetFilePath,
    beforeMarkdown,
    afterMarkdown,
  };
}

export interface SceneNodeBranchProbe {
  node_id: string;
  branch_id?: string;
  case_id?: string;
  content?: string;
  causes?: string[];
  supports?: string[];
  depends_on?: string[];
  falsifies?: string[];
  supersedes?: string[];
}

/**
 * Normalizes all `what-if/*` branches into `WhatIfBranchDetail` records and maps each
 * mainline `pivot_node_id` (without `#`, e.g. `"f-101"`) to its attached counterfactual branches.
 */
export function resolveWhatIfBranchesByPivot(
  whatIfBranches: string[],
  whatIfDetails: WhatIfBranchDetail[] | undefined,
  sceneNodes: SceneNodeBranchProbe[] = [],
): {
  details: WhatIfBranchDetail[];
  byPivotNodeId: Map<string, WhatIfBranchDetail[]>;
} {
  const detailMap = new Map<string, WhatIfBranchDetail>();
  for (const d of whatIfDetails ?? []) {
    if (!d || !d.branch_id) continue;
    detailMap.set(d.branch_id, {
      ...d,
      pivot_node_id: (d.pivot_node_id ?? "").replace(/^#/, ""),
    });
  }

  for (const branchId of whatIfBranches) {
    if (!branchId || branchId === "main") continue;
    if (!detailMap.has(branchId)) {
      const branchNodes = sceneNodes.filter((n) => n.branch_id === branchId);
      let pivotId = "";
      for (const bn of branchNodes) {
        const refs = [
          ...(bn.causes ?? []),
          ...(bn.supports ?? []),
          ...(bn.depends_on ?? []),
          ...(bn.falsifies ?? []),
          ...(bn.supersedes ?? []),
        ];
        const ext = refs.find(
          (r) => !branchNodes.some((x) => x.node_id.replace(/^#/, "") === r.replace(/^#/, "")),
        );
        if (ext) {
          pivotId = ext.replace(/^#/, "");
          break;
        }
      }
      if (!pivotId) {
        const firstMain = sceneNodes.find((n) => !n.branch_id || n.branch_id === "main");
        pivotId = firstMain ? firstMain.node_id.replace(/^#/, "") : "f-101";
      }
      const firstNode = branchNodes[0];
      detailMap.set(branchId, {
        branch_id: branchId,
        parent_branch_id: "main",
        pivot_node_id: pivotId,
        case_id: firstNode?.case_id ?? "2025-w-partnership",
        title: branchId.replace(/^what-if\//, ""),
        hypothesis: firstNode?.content ?? `Counterfactual branch ${branchId}`,
        node_count: Math.max(1, branchNodes.length),
      });
    }
  }

  const details = Array.from(detailMap.values());
  const byPivotNodeId = new Map<string, WhatIfBranchDetail[]>();
  for (const d of details) {
    const cleanPivot = (d.pivot_node_id || "").replace(/^#/, "");
    if (!cleanPivot) continue;
    const list = byPivotNodeId.get(cleanPivot) ?? [];
    list.push(d);
    byPivotNodeId.set(cleanPivot, list);
  }

  return { details, byPivotNodeId };
}

/**
 * Evaluates whether a node with `nodeBranchId` should be visible on the spatial canvas:
 * - `main` branch nodes are always visible (they form the factual baseline).
 * - When `showAllWhatIfBranches === true`: all `what-if/*` branch nodes are visible.
 * - When `showAllWhatIfBranches === false`:
 *   - If `activeBranchId === "main"`: all `what-if/*` nodes are hidden (only `[⑂ N]` pivot badges appear on `main` nodes).
 *   - If `activeBranchId === "what-if/<slug>"`: only that specific `what-if/<slug>` branch's nodes are visible alongside `main`.
 */
export function shouldShowNodeInBranchView(
  nodeBranchId: string | undefined,
  activeBranchId: string | undefined,
  showAllWhatIfBranches: boolean,
): boolean {
  const b = !nodeBranchId || nodeBranchId.trim() === "" ? "main" : nodeBranchId;
  if (b === "main") return true;
  if (showAllWhatIfBranches) return true;
  const active = !activeBranchId || activeBranchId.trim() === "" ? "main" : activeBranchId;
  if (active === "main") return false;
  return b === active;
}

export interface WhatIfViewState {
  activeBranchId: string;
  showAllBranches: boolean;
}

export type WhatIfViewAction =
  | { type: "switch_main" }
  | { type: "toggle_show_all" }
  | { type: "select_branch"; branchId: string }
  | { type: "click_status_pill" };

export interface WhatIfViewStepResult extends WhatIfViewState {
  changed: boolean;
  resolvedMode: "main" | "compare-all" | "branch";
}

/**
 * Pure state machine for the What-If Bottom Dock view modes (`主线` | `同屏对比全部方案` | `指定推演分支`):
 * - Ensures `showAllBranches` (`同屏对比全部方案`) and a specific `what-if/*` branch (`指定推演分支`)
 *   are mutually exclusive so switching to a specific branch always clears `showAllBranches`,
 *   and clicking the Layer-1 status pill (`#whatif-active-branch-pill`) from either `指定推演分支`
 *   or `同屏对比全部方案` always returns cleanly to `主线` (`activeBranchId = "main"`, `showAllBranches = false`).
 */
export function stepWhatIfViewState(
  prev: WhatIfViewState,
  action: WhatIfViewAction,
): WhatIfViewStepResult {
  const prevBranch = !prev.activeBranchId || prev.activeBranchId.trim() === "" ? "main" : prev.activeBranchId;
  const prevShowAll = Boolean(prev.showAllBranches);

  if (action.type === "switch_main") {
    return {
      activeBranchId: "main",
      showAllBranches: false,
      changed: prevBranch !== "main" || prevShowAll,
      resolvedMode: "main",
    };
  }

  if (action.type === "toggle_show_all") {
    const nextShowAll = !prevShowAll;
    return {
      activeBranchId: "main",
      showAllBranches: nextShowAll,
      changed: true,
      resolvedMode: nextShowAll ? "compare-all" : "main",
    };
  }

  if (action.type === "select_branch") {
    const targetBranch =
      !action.branchId || action.branchId.trim() === "" ? "main" : action.branchId.trim();
    const isMain = targetBranch === "main";
    return {
      activeBranchId: targetBranch,
      showAllBranches: false,
      changed: prevBranch !== targetBranch || prevShowAll,
      resolvedMode: isMain ? "main" : "branch",
    };
  }

  // `click_status_pill`: returns to mainline from either a specific branch or compare-all mode
  if (prevBranch !== "main" || prevShowAll) {
    return {
      activeBranchId: "main",
      showAllBranches: false,
      changed: true,
      resolvedMode: "main",
    };
  }

  return {
    activeBranchId: "main",
    showAllBranches: false,
    changed: false,
    resolvedMode: "main",
  };
}


