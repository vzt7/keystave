import type { RecentMutationItem, WhatIfBranchDetail, WhatIfStepPreview } from "./types.ts";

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

// Recent mutations are newest first. Never substitute today's file or a
// different revision when the host couldn't reconstruct a historical image.
export function resolveMutationBeforeAfterMarkdown(
  mutationId: string,
  mutations: RecentMutationItem[],
  currentFilePath: string,
  currentFileContent: string,
): {
  mutation: RecentMutationItem | null;
  targetFilePath: string;
} & (
  | { unavailable?: never; beforeMarkdown: string; afterMarkdown: string }
  | { unavailable: "before" | "after"; beforeMarkdown: null; afterMarkdown: null }
) {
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

  const unavailable = (side: "before" | "after") => ({
    mutation: target, targetFilePath, unavailable: side, beforeMarkdown: null, afterMarkdown: null,
  });
  if (target.snapshot_unavailable) return unavailable("before");
  const beforeMarkdown = target.previous_markdown ?? "";
  const isTargetDiscard =
    target.source_channel === "what-if:discard" || target.source_channel === "what-if-discard";
  if (isTargetDiscard) {
    return {
      mutation: target,
      targetFilePath,
      beforeMarkdown,
      afterMarkdown: "",
    };
  }

  // Search from idx - 1 down to 0 for the immediately subsequent mutation on the same file/case
  let afterMarkdown = currentFileContent;
  for (let j = idx - 1; j >= 0; j--) {
    const newer = mutations[j];
    if (
      newer.source_channel === "what-if:discard" ||
      newer.source_channel === "what-if-discard"
    ) {
      continue;
    }
    // A sandbox and main can share a case ID. Only legacy entries missing
    // a path need the case fallback.
    const sameFile = newer.file_path?.trim() && target.file_path?.trim()
      ? newer.file_path === targetFilePath
      : newer.case_id === target.case_id;
    if (!sameFile) continue;
    if (newer.snapshot_unavailable) return unavailable("after");
    if (typeof newer.previous_markdown === "string") {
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

export function deriveAsciiWhatIfSlug(
  raw: string,
  existingBranchIds: readonly string[] = [],
  fallbackPrefix = "scenario",
): string {
  const taken = new Set(
    existingBranchIds.map((b) => String(b ?? "").trim().toLowerCase()),
  );
  const stripped = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^what-if\//i, "");
  const ascii = stripped
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length > 0) {
    if (!taken.has(`what-if/${ascii}`)) {
      return ascii;
    }
    let idx = 2;
    while (true) {
      const candidate = `${ascii}-${idx}`;
      if (!taken.has(`what-if/${candidate}`)) {
        return candidate;
      }
      idx += 1;
    }
  }
  let idx = 1;
  while (true) {
    const candidate = `${fallbackPrefix}-${idx}`;
    if (!taken.has(`what-if/${candidate}`)) {
      return candidate;
    }
    idx += 1;
  }
}

export interface SceneNodeBranchProbe {
  node_id: string;
  is_branch_step?: boolean;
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

  // The host supplies details for current branches. Only a legacy scene
  // missing both the detail and step ownership needs a mainline ID index.
  let mainIds: Set<string> | undefined;
  for (const branchId of whatIfBranches) {
    if (!branchId || branchId === "main") continue;
    if (!detailMap.has(branchId)) {
      const branchNodes = sceneNodes.filter((n) => {
        if (n.branch_id !== branchId) return false;
        if (n.is_branch_step != null) return n.is_branch_step;
        mainIds ??= new Set(sceneNodes
          .filter((item) => !item.branch_id || item.branch_id === "main")
          .map((item) => item.node_id.replace(/^#/, "")));
        return !mainIds.has(n.node_id.replace(/^#/, ""));
      });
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
      // No step links outside the branch: it has no pivot, rather than an unrelated first node.
      const firstNode = branchNodes[0];
      detailMap.set(branchId, {
        branch_id: branchId,
        parent_branch_id: "main",
        pivot_node_id: pivotId,
        case_id: firstNode?.case_id ?? "",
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
 * The pivot the create-what-if form starts on (without `#`): the node it was opened from, else the
 * focused node, each only when it is a mainline node; else none, so the user picks one ([PIT-37]).
 */
export function resolveWhatIfFormPivot(
  requested: string | null | undefined,
  focused: string | null | undefined,
  mainNodeIds: readonly string[],
): string {
  const mainIds = new Set(mainNodeIds.map((id) => id.replace(/^#/, "")));
  for (const candidate of [requested, focused]) {
    const clean = (candidate ?? "").trim().replace(/^#/, "");
    if (clean && mainIds.has(clean)) return clean;
  }
  return "";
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

// ============================================================================
// COUNTERFACTUAL (`what-if/*`) VISUAL IDENTITY, SWIMLANE LAYOUT & FOCUS ENGINE
// ============================================================================

export interface WhatIfBranchPaletteSpec {
  id: string;
  accentHex: string;
  textHex: string;
  badgeBg: string;
  badgeBorder: string;
  laneFill: string;
  laneBorder: string;
  cardSurfaceTint: string;
  cardHeaderTint: string;
}

/**
 * Curated Editorial Obsidian counterfactual branch palettes.
 * Intentionally distinct from mainline baseline accents (`#38BDF8`, `#06B6D4`, `#14B8A6`, `#10B981`)
 * and from the `falsified` (`#F43F5E`) and `stale` (`#F59E0B`) status colors, so a branch never reads
 * as a node status. `workbench.test.ts` enforces the separation (OKLab, `schemas-and-modes.md` §6.2).
 */
export const WHAT_IF_BRANCH_PALETTES: readonly WhatIfBranchPaletteSpec[] = [
  {
    id: "violet",
    accentHex: "#A855F7",
    textHex: "#E9D5FF",
    badgeBg: "rgba(168, 85, 247, 0.20)",
    badgeBorder: "rgba(168, 85, 247, 0.48)",
    laneFill: "rgba(168, 85, 247, 0.055)",
    laneBorder: "rgba(168, 85, 247, 0.34)",
    cardSurfaceTint: "#161124",
    cardHeaderTint: "#1F1633",
  },
  {
    id: "citron",
    accentHex: "#C5D11B",
    textHex: "#E7EEB8",
    badgeBg: "rgba(197, 209, 27, 0.20)",
    badgeBorder: "rgba(197, 209, 27, 0.48)",
    laneFill: "rgba(197, 209, 27, 0.055)",
    laneBorder: "rgba(197, 209, 27, 0.34)",
    cardSurfaceTint: "#161805",
    cardHeaderTint: "#1E2005",
  },
  {
    id: "orchid",
    accentHex: "#D946EF",
    textHex: "#F5D0FE",
    badgeBg: "rgba(217, 70, 239, 0.20)",
    badgeBorder: "rgba(217, 70, 239, 0.48)",
    laneFill: "rgba(217, 70, 239, 0.055)",
    laneBorder: "rgba(217, 70, 239, 0.34)",
    cardSurfaceTint: "#1D101F",
    cardHeaderTint: "#28162B",
  },
  {
    id: "lime",
    accentHex: "#84CC16",
    textHex: "#ECFCCB",
    badgeBg: "rgba(132, 204, 22, 0.20)",
    badgeBorder: "rgba(132, 204, 22, 0.48)",
    laneFill: "rgba(132, 204, 22, 0.055)",
    laneBorder: "rgba(132, 204, 22, 0.34)",
    cardSurfaceTint: "#141D10",
    cardHeaderTint: "#1B2814",
  },
  {
    id: "indigo",
    accentHex: "#818CF8",
    textHex: "#E0E7FF",
    badgeBg: "rgba(129, 140, 248, 0.20)",
    badgeBorder: "rgba(129, 140, 248, 0.48)",
    laneFill: "rgba(129, 140, 248, 0.055)",
    laneBorder: "rgba(129, 140, 248, 0.34)",
    cardSurfaceTint: "#121526",
    cardHeaderTint: "#181C34",
  },
  {
    id: "lavender",
    accentHex: "#C4B5FD",
    textHex: "#EDE9FE",
    badgeBg: "rgba(196, 181, 253, 0.20)",
    badgeBorder: "rgba(196, 181, 253, 0.48)",
    laneFill: "rgba(196, 181, 253, 0.055)",
    laneBorder: "rgba(196, 181, 253, 0.34)",
    cardSurfaceTint: "#171324",
    cardHeaderTint: "#1F1A31",
  },
];

export interface WhatIfBranchVisualToken extends WhatIfBranchPaletteSpec {
  branchId: string;
  isWhatIf: boolean;
  paletteIndex: number;
  shortLabel: string;
  badgeText: string;
  dashPattern2d: [number, number];
  edgeDashPattern: [number, number];
}

function hashBranchString(raw: string): number {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

/**
 * Resolves a deterministic visual identity token for any branch (`"main"` or `"what-if/<slug>"`).
 * - When `orderedBranchIds` is provided, assigns palettes sequentially (`0, 1, 2...`) so active
 *   branches in a project are guaranteed zero color collision.
 * - Falls back to FNV-1a hash of `branchId` when `orderedBranchIds` is omitted.
 * - `palette` is the active canvas theme's branch palette (`themeBranchPalette`); the curated
 *   `WHAT_IF_BRANCH_PALETTES` stand in when it is omitted or empty.
 */
export function resolveWhatIfBranchVisualToken(
  branchId: string | undefined,
  orderedBranchIds?: ReadonlyArray<string>,
  palette: readonly WhatIfBranchPaletteSpec[] = WHAT_IF_BRANCH_PALETTES,
): WhatIfBranchVisualToken {
  const specs = palette.length > 0 ? palette : WHAT_IF_BRANCH_PALETTES;
  const cleanBranch = !branchId || branchId.trim() === "" ? "main" : branchId.trim();
  if (cleanBranch === "main") {
    return {
      id: "mainline",
      branchId: "main",
      isWhatIf: false,
      paletteIndex: -1,
      shortLabel: "MAIN",
      badgeText: "MAIN",
      accentHex: "#38BDF8",
      textHex: "#E0F2FE",
      badgeBg: "rgba(56, 189, 248, 0.16)",
      badgeBorder: "rgba(56, 189, 248, 0.36)",
      laneFill: "rgba(56, 189, 248, 0.03)",
      laneBorder: "rgba(56, 189, 248, 0.18)",
      cardSurfaceTint: "#12121A",
      cardHeaderTint: "#191924",
      dashPattern2d: [0, 0],
      edgeDashPattern: [0, 0],
    };
  }

  let paletteIndex = -1;
  if (orderedBranchIds && orderedBranchIds.length > 0) {
    const nonMain = orderedBranchIds
      .map((b) => b.trim())
      .filter((b, idx, arr) => b.length > 0 && b !== "main" && arr.indexOf(b) === idx);
    const foundIdx = nonMain.indexOf(cleanBranch);
    if (foundIdx >= 0) {
      paletteIndex = foundIdx % specs.length;
    }
  }
  if (paletteIndex < 0) {
    paletteIndex = hashBranchString(cleanBranch) % specs.length;
  }

  const branchPalette = specs[paletteIndex];
  const rawSlug = cleanBranch.replace(/^what-if\//i, "").trim() || cleanBranch;
  const shortLabel = rawSlug.length > 13 ? `${rawSlug.slice(0, 12)}…` : rawSlug;

  return {
    ...branchPalette,
    branchId: cleanBranch,
    isWhatIf: true,
    paletteIndex,
    shortLabel,
    badgeText: `⑂ ${shortLabel}`,
    dashPattern2d: [6, 3.5],
    edgeDashPattern: [8, 4],
  };
}

export interface BranchFocusContext {
  activeBranchId: string;
  showAllWhatIfBranches: boolean;
  hoveredBranchId: string | null;
  /** Maps `what-if/<slug>` -> clean mainline `pivot_node_id` (without `#`) */
  pivotNodeIdsByBranch: ReadonlyMap<string, string>;
}

export interface NodeBranchFocusProfile {
  /** Multiplicative alpha factor (`0.20 .. 1.0`) applied to canvas node/edge presence */
  alphaMultiplier: number;
  /** Additional emphasis boost (`0.0 .. 0.55`) when a branch is actively spotlighted */
  emphasisBoost: number;
  /** True when this mainline node is the direct fork origin of the focused/hovered branch */
  isFocusedPivot: boolean;
  /** True when this node is de-emphasized as baseline reference context */
  isDimmedContext: boolean;
}

/**
 * Computes per-node spotlight alpha and emphasis boost when viewing or hovering counterfactual branches:
 * 1. When hovering a branch card in the Bottom Dock (`hoveredBranchId !== null`), spotlights that branch
 *    + its mainline pivot node (`1.0`) and dims unrelated branches (`0.22`) and non-pivot mainline nodes (`0.46`).
 * 2. When actively simulating a single `what-if/<slug>` branch (`activeBranchId !== "main"` and `!showAllWhatIfBranches`),
 *    keeps the counterfactual nodes + mainline pivot node at `1.0` full intensity while softening unrelated mainline
 *    nodes to `0.66` so the counterfactual trajectory stands out clearly against the factual baseline.
 */
export function computeNodeBranchFocusProfile(
  cleanNodeId: string,
  nodeBranchId: string | undefined,
  ctx: BranchFocusContext,
): NodeBranchFocusProfile {
  const b = !nodeBranchId || nodeBranchId.trim() === "" ? "main" : nodeBranchId.trim();
  const cleanId = cleanNodeId.replace(/^#/, "");
  const activeBranch =
    !ctx.activeBranchId || ctx.activeBranchId.trim() === "" ? "main" : ctx.activeBranchId.trim();

  if (ctx.hoveredBranchId !== null && ctx.hoveredBranchId.trim() !== "") {
    const hovered = ctx.hoveredBranchId.trim();
    if (hovered === "main") {
      if (b === "main") {
        return {
          alphaMultiplier: 1.0,
          emphasisBoost: 0.28,
          isFocusedPivot: false,
          isDimmedContext: false,
        };
      }
      return {
        alphaMultiplier: 0.24,
        emphasisBoost: 0.0,
        isFocusedPivot: false,
        isDimmedContext: true,
      };
    }

    const pivotForHovered = ctx.pivotNodeIdsByBranch.get(hovered)?.replace(/^#/, "");
    if (b === hovered) {
      return {
        alphaMultiplier: 1.0,
        emphasisBoost: 0.52,
        isFocusedPivot: false,
        isDimmedContext: false,
      };
    }
    if (b === "main" && pivotForHovered === cleanId) {
      return {
        alphaMultiplier: 1.0,
        emphasisBoost: 0.42,
        isFocusedPivot: true,
        isDimmedContext: false,
      };
    }
    if (b === "main") {
      return {
        alphaMultiplier: 0.46,
        emphasisBoost: 0.0,
        isFocusedPivot: false,
        isDimmedContext: true,
      };
    }
    return {
      alphaMultiplier: 0.22,
      emphasisBoost: 0.0,
      isFocusedPivot: false,
      isDimmedContext: true,
    };
  }

  if (activeBranch !== "main" && !ctx.showAllWhatIfBranches) {
    const pivotForActive = ctx.pivotNodeIdsByBranch.get(activeBranch)?.replace(/^#/, "");
    if (b === activeBranch) {
      return {
        alphaMultiplier: 1.0,
        emphasisBoost: 0.28,
        isFocusedPivot: false,
        isDimmedContext: false,
      };
    }
    if (b === "main" && pivotForActive === cleanId) {
      return {
        alphaMultiplier: 1.0,
        emphasisBoost: 0.24,
        isFocusedPivot: true,
        isDimmedContext: false,
      };
    }
    return {
      alphaMultiplier: 0.66,
      emphasisBoost: 0.0,
      isFocusedPivot: false,
      isDimmedContext: true,
    };
  }

  return {
    alphaMultiplier: 1.0,
    emphasisBoost: b !== "main" ? 0.16 : 0.0,
    isFocusedPivot: false,
    isDimmedContext: false,
  };
}

export interface WhatIfSwimlaneNodeInput {
  node_id: string;
  branch_id: string;
  event_time?: string | null;
  recorded_at?: string;
  rank?: number;
  causes?: string[];
  supports?: string[];
  depends_on?: string[];
  falsifies?: string[];
  supersedes?: string[];
}

export interface WhatIfSwimlaneEdgeInput {
  source_id: string;
  target_id: string;
  branch_id: string;
}

export interface WhatIfSwimlaneBandLayout {
  branchId: string;
  pivotNodeId: string | null;
  laneIndex: number;
  localMinX: number;
  localMinY: number;
  localMaxX: number;
  localMaxY: number;
  nodeKeys: string[];
}

/**
 * Places counterfactual (`what-if/*`) nodes into dedicated horizontal Parallel Swimlanes
 * directly beneath the territory's `main` baseline nodes:
 * - Preserves 100% invariant `main` node positions (`mainOffsets`) so toggling branches never shifts mainline nodes.
 * - Separates each `what-if/<slug>` branch into its own horizontal lane (`laneIndex = 0, 1, ...`)
 *   anchored horizontally near its mainline `pivotNodeId` and flowing strictly Left -> Right.
 */
export function computeWhatIfSwimlaneOffsets(params: {
  mainOffsets: ReadonlyMap<string, { dx: number; dy: number }>;
  whatIfNodes: ReadonlyArray<WhatIfSwimlaneNodeInput>;
  edges: ReadonlyArray<WhatIfSwimlaneEdgeInput>;
  mode: "2d" | "3d";
  orderedBranchIds?: ReadonlyArray<string>;
  spacingScale2d?: number;
  spacingScale3d?: number;
}): {
  nodeOffsets: Map<string, { dx: number; dy: number }>;
  swimlanes: WhatIfSwimlaneBandLayout[];
} {
  const { mainOffsets, whatIfNodes, edges, mode, orderedBranchIds } = params;
  const nodeOffsets = new Map<string, { dx: number; dy: number }>();
  const swimlanes: WhatIfSwimlaneBandLayout[] = [];

  if (whatIfNodes.length === 0) {
    return { nodeOffsets, swimlanes };
  }

  const is3d = mode === "3d";
  const scale2d = params.spacingScale2d ?? 1.0;
  const scale3d = params.spacingScale3d ?? 1.0;
  const baseStartX = is3d ? 148 : 38;
  const baseStartY = is3d ? 118 : 58;
  const stepX = is3d ? Math.round(268 * scale3d) : Math.round(228 + (288 - 228) * scale2d);
  const rowStepY = is3d ? Math.round(156 * scale3d) : Math.round(82 + (120 - 82) * scale2d);
  const laneGapFromMain = is3d ? Math.round(186 * scale3d) : Math.round(82 + (152 - 82) * scale2d);
  const interLaneGap = is3d ? Math.round(182 * scale3d) : Math.round(82 + (148 - 82) * scale2d);

  let mainMinX = Number.POSITIVE_INFINITY;
  let mainMaxX = Number.NEGATIVE_INFINITY;
  let mainMaxY = Number.NEGATIVE_INFINITY;
  const mainPosByCleanId = new Map<string, { dx: number; dy: number }>();

  for (const [k, pos] of mainOffsets.entries()) {
    const cleanId = k.split("::")[0].replace(/^#/, "");
    mainPosByCleanId.set(cleanId, pos);
    mainMinX = Math.min(mainMinX, pos.dx);
    mainMaxX = Math.max(mainMaxX, pos.dx);
    mainMaxY = Math.max(mainMaxY, pos.dy);
  }

  if (!Number.isFinite(mainMinX)) {
    mainMinX = baseStartX;
    mainMaxX = baseStartX;
  }
  const firstLaneStartY = Number.isFinite(mainMaxY) ? mainMaxY + laneGapFromMain : baseStartY;

  // Group counterfactual nodes by branch_id in deterministic order
  const nodesByBranch = new Map<string, WhatIfSwimlaneNodeInput[]>();
  for (const n of whatIfNodes) {
    const bid = !n.branch_id || n.branch_id.trim() === "" ? "main" : n.branch_id.trim();
    if (bid === "main") continue;
    const list = nodesByBranch.get(bid) ?? [];
    list.push(n);
    nodesByBranch.set(bid, list);
  }

  const branchOrder = Array.from(nodesByBranch.keys()).sort((a, b) => {
    if (orderedBranchIds && orderedBranchIds.length > 0) {
      const idxA = orderedBranchIds.indexOf(a);
      const idxB = orderedBranchIds.indexOf(b);
      if (idxA >= 0 && idxB >= 0 && idxA !== idxB) return idxA - idxB;
      if (idxA >= 0) return -1;
      if (idxB >= 0) return 1;
    }
    return a.localeCompare(b);
  });

  let currentLaneY = firstLaneStartY;

  branchOrder.forEach((branchId, laneIndex) => {
    const branchNodes = nodesByBranch.get(branchId) ?? [];
    if (branchNodes.length === 0) return;

    const branchCleanIds = new Set(branchNodes.map((n) => n.node_id.replace(/^#/, "")));
    let pivotNodeId: string | null = null;

    // 1. Detect mainline pivot node connected to this branch
    for (const e of edges) {
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      if (branchCleanIds.has(tClean) && mainPosByCleanId.has(sClean)) {
        pivotNodeId = sClean;
        break;
      }
      if (branchCleanIds.has(sClean) && mainPosByCleanId.has(tClean)) {
        pivotNodeId = tClean;
        break;
      }
    }
    if (!pivotNodeId) {
      for (const bn of branchNodes) {
        const refs = [
          ...(bn.depends_on ?? []),
          ...(bn.causes ?? []),
          ...(bn.supports ?? []),
          ...(bn.falsifies ?? []),
          ...(bn.supersedes ?? []),
        ];
        const found = refs
          .map((r) => r.replace(/^#/, ""))
          .find((rClean) => mainPosByCleanId.has(rClean));
        if (found) {
          pivotNodeId = found;
          break;
        }
      }
    }

    // 2. Build intra-branch DAG depth so branch nodes flow strictly Left -> Right
    const incoming = new Map<string, string[]>();
    for (const bn of branchNodes) {
      incoming.set(bn.node_id.replace(/^#/, ""), []);
    }
    for (const e of edges) {
      const sClean = e.source_id.replace(/^#/, "");
      const tClean = e.target_id.replace(/^#/, "");
      if (sClean !== tClean && branchCleanIds.has(sClean) && branchCleanIds.has(tClean)) {
        const list = incoming.get(tClean)!;
        if (!list.includes(sClean)) list.push(sClean);
      }
    }

    const depthMemo = new Map<string, number>();
    const visiting = new Set<string>();
    const computeDepth = (cid: string): number => {
      if (depthMemo.has(cid)) return depthMemo.get(cid)!;
      if (visiting.has(cid)) return 0;
      visiting.add(cid);
      let d = 0;
      for (const p of incoming.get(cid) ?? []) {
        d = Math.max(d, computeDepth(p) + 1);
      }
      visiting.delete(cid);
      depthMemo.set(cid, d);
      return d;
    };

    const sortedBranchNodes = branchNodes
      .map((n, idx) => ({
        n,
        cleanId: n.node_id.replace(/^#/, ""),
        depth: computeDepth(n.node_id.replace(/^#/, "")),
        idx,
      }))
      .sort((a, b) => {
        if (a.depth !== b.depth) return a.depth - b.depth;
        const etA = a.n.event_time ?? "9999-99-99";
        const etB = b.n.event_time ?? "9999-99-99";
        if (etA !== etB) return etA.localeCompare(etB);
        if ((a.n.rank ?? 2) !== (b.n.rank ?? 2)) return (a.n.rank ?? 2) - (b.n.rank ?? 2);
        return a.idx - b.idx;
      });

    // Partition into columns (max 2 rows per column so each swimlane stays a clean horizontal ribbon)
    const maxRowsPerLaneCol = 2;
    const colsByDepth = new Map<number, typeof sortedBranchNodes>();
    for (const item of sortedBranchNodes) {
      const list = colsByDepth.get(item.depth) ?? [];
      list.push(item);
      colsByDepth.set(item.depth, list);
    }
    const laneColumns: Array<typeof sortedBranchNodes> = [];
    for (const dVal of Array.from(colsByDepth.keys()).sort((a, b) => a - b)) {
      const group = colsByDepth.get(dVal)!;
      for (let start = 0; start < group.length; start += maxRowsPerLaneCol) {
        laneColumns.push(group.slice(start, start + maxRowsPerLaneCol));
      }
    }

    const pivotPos = pivotNodeId ? mainPosByCleanId.get(pivotNodeId) : undefined;
    const maxAllowedStartX =
      mainMaxX > mainMinX
        ? Math.max(baseStartX, mainMaxX - Math.max(0, laneColumns.length - 1) * stepX)
        : mainMaxX;
    const rawStartX = pivotPos
      ? Math.max(
          baseStartX,
          Math.min(
            maxAllowedStartX,
            Math.round(pivotPos.dx + (mainMaxX > mainMinX ? stepX * 0.18 : 0)),
          ),
        )
      : baseStartX;

    let laneMinX = Number.POSITIVE_INFINITY;
    let laneMinY = Number.POSITIVE_INFINITY;
    let laneMaxX = Number.NEGATIVE_INFINITY;
    let laneMaxY = Number.NEGATIVE_INFINITY;
    const nodeKeys: string[] = [];

    laneColumns.forEach((colItems, colIdx) => {
      colItems.forEach((item, rowIdx) => {
        const dx = Math.round(rawStartX + colIdx * stepX);
        const dy = Math.round(currentLaneY + rowIdx * rowStepY);
        const key = `${item.cleanId}::${branchId}`;
        nodeOffsets.set(key, { dx, dy });
        nodeKeys.push(key);
        laneMinX = Math.min(laneMinX, dx);
        laneMinY = Math.min(laneMinY, dy);
        laneMaxX = Math.max(laneMaxX, dx + (is3d ? 168 : 228));
        laneMaxY = Math.max(laneMaxY, dy + (is3d ? 108 : 82));
      });
    });

    swimlanes.push({
      branchId,
      pivotNodeId,
      laneIndex,
      localMinX: laneMinX,
      localMinY: laneMinY,
      localMaxX: laneMaxX,
      localMaxY: laneMaxY,
      nodeKeys,
    });

    const maxPlacedDy = laneColumns.reduce(
      (acc, col) => Math.max(acc, currentLaneY + Math.max(0, col.length - 1) * rowStepY),
      currentLaneY,
    );
    currentLaneY = maxPlacedDy + interLaneGap;
  });

  return { nodeOffsets, swimlanes };
}

export interface SwimlaneDragSnapshot {
  caseId: string;
  branchId: string;
  mode: "2d" | "3d";
  nodes: Array<{
    cleanId: string;
    customKey: string;
    startWx: number;
    startWy: number;
  }>;
}

/**
 * Applies a world-space drag delta `(dWx, dWy)` to all nodes inside a counterfactual What-If swimlane
 * (`snapshot.nodes`) so dragging a swimlane's header bar moves the entire swimlane and its nodes in lockstep.
 */
export function applySwimlaneDragDelta(
  snapshot: SwimlaneDragSnapshot,
  dWx: number,
  dWy: number,
  nodePosMap: Map<string, { wx: number; wy: number }>,
): { movedCount: number; roundedDx: number; roundedDy: number } {
  const roundedDx = Math.round(dWx);
  const roundedDy = Math.round(dWy);
  for (const item of snapshot.nodes) {
    nodePosMap.set(item.customKey, {
      wx: item.startWx + roundedDx,
      wy: item.startWy + roundedDy,
    });
  }
  return {
    movedCount: snapshot.nodes.length,
    roundedDx,
    roundedDy,
  };
}

export type WhatIfConfirmActionKind = "promote" | "discard";

export interface WhatIfConfirmPopoverState {
  isOpen: boolean;
  action: WhatIfConfirmActionKind | null;
  branchId: string | null;
  caseId: string | null;
  friendlyName: string;
  pivotNodeId: string;
  nodeCount: number;
}

export type WhatIfConfirmPopoverAction =
  | {
      type: "open";
      action: WhatIfConfirmActionKind;
      branchId: string;
      caseId?: string | null;
      friendlyName?: string;
      pivotNodeId?: string;
      nodeCount?: number;
    }
  | { type: "cancel" }
  | { type: "confirm" }
  | { type: "dismiss" };

export function createInitialWhatIfConfirmPopoverState(): WhatIfConfirmPopoverState {
  return {
    isOpen: false,
    action: null,
    branchId: null,
    caseId: null,
    friendlyName: "",
    pivotNodeId: "",
    nodeCount: 0,
  };
}

/**
 * Pure state machine for the Bottom Dock What-If Promote / Discard Secondary Confirmation Popover:
 * - Clicking `.whatif-action-btn.promote` or `.whatif-action-btn.discard` opens the popover anchored above the button.
 * - Clicking the same button again while its popover is already open toggles it closed.
 * - Clicking the opposite action button or another branch card's button switches the popover to the new target.
 * - `cancel`, `confirm`, and `dismiss` (outside click or `Escape`) close the popover cleanly.
 */
export function stepWhatIfConfirmPopoverState(
  prev: WhatIfConfirmPopoverState,
  event: WhatIfConfirmPopoverAction,
): WhatIfConfirmPopoverState {
  if (event.type === "open") {
    const cleanBranch = (event.branchId || "").trim();
    if (!cleanBranch || cleanBranch === "main") {
      return createInitialWhatIfConfirmPopoverState();
    }
    if (prev.isOpen && prev.action === event.action && prev.branchId === cleanBranch) {
      return createInitialWhatIfConfirmPopoverState();
    }
    return {
      isOpen: true,
      action: event.action,
      branchId: cleanBranch,
      caseId: event.caseId ?? null,
      friendlyName:
        (event.friendlyName || "").trim() || cleanBranch.replace(/^what-if\//i, ""),
      pivotNodeId: (event.pivotNodeId || "").trim().replace(/^#/, ""),
      nodeCount: Math.max(1, event.nodeCount ?? 1),
    };
  }
  return createInitialWhatIfConfirmPopoverState();
}

export interface CounterfactualSceneNodeProbe {
  status_changes?: readonly { day: string; status: string }[];
  node_id: string;
  is_branch_step?: boolean;
  branch_id?: string;
  status?: string;
  invalidated_at?: string | null;
}

/** Inherited copies supply the scenario's status history. The document, ID and geometry stay on main. */
export function overlayBranchStatus<T extends CounterfactualSceneNodeProbe>(main: T, inherited: T): T {
  if (inherited.status === main.status && inherited.invalidated_at === main.invalidated_at &&
      !inherited.status_changes?.length && !main.status_changes?.length) return main;
  return {
    ...main,
    status: inherited.status ?? main.status,
    invalidated_at: inherited.invalidated_at === undefined ? main.invalidated_at : inherited.invalidated_at,
    status_changes: inherited.status_changes,
  };
}

export interface CounterfactualSceneEdgeProbe {
  source_id: string;
  target_id: string;
  relation?: string;
  branch_id?: string;
}

export interface CounterfactualStatusOverride {
  status: string;
  invalidated_at?: string | null;
  branchId: string;
}

export interface FilteredCounterfactualSceneResult<
  TNode extends CounterfactualSceneNodeProbe,
  TEdge extends CounterfactualSceneEdgeProbe,
> {
  mainNodeIds: Set<string>;
  renderableNodes: TNode[];
  renderableEdges: TEdge[];
  counterfactualMainStatusOverrides: Map<string, CounterfactualStatusOverride>;
  simulatedFalsifiedCount: number;
  simulatedStaleCount: number;
}

/**
 * Deduplicates baseline `main` nodes/edges cloned into `what-if/*` SQLite branches for cascade calculation,
 * while projecting any counterfactual `falsified` / `stale` cascade statuses computed on the active `what-if/*`
 * branch onto the rendered `main` nodes in real time (without touching `main` or `.md` files).
 */
export function filterAndOverlayCounterfactualScene<
  TNode extends CounterfactualSceneNodeProbe,
  TEdge extends CounterfactualSceneEdgeProbe,
>(
  nodes: ReadonlyArray<TNode>,
  edges: ReadonlyArray<TEdge>,
  activeBranchId: string | undefined,
  showAllWhatIfBranches: boolean,
): FilteredCounterfactualSceneResult<TNode, TEdge> {
  const activeBranch =
    !activeBranchId || activeBranchId.trim() === "" ? "main" : activeBranchId.trim();
  const mainNodeIds = new Set<string>();
  const mainStatusByCleanId = new Map<string, string>();

  for (const n of nodes) {
    const bid = !n.branch_id || n.branch_id.trim() === "" ? "main" : n.branch_id.trim();
    if (bid === "main") {
      const cleanId = n.node_id.replace(/^#/, "");
      mainNodeIds.add(cleanId);
      mainStatusByCleanId.set(cleanId, n.status ?? "active");
    }
  }

  const inheritedById = new Map<string, TNode>();
  const counterfactualMainStatusOverrides = new Map<string, CounterfactualStatusOverride>();
  let simulatedFalsifiedCount = 0;
  let simulatedStaleCount = 0;

  if (activeBranch !== "main" && !showAllWhatIfBranches) {
    for (const n of nodes) {
      const bid = !n.branch_id || n.branch_id.trim() === "" ? "main" : n.branch_id.trim();
      if (bid !== activeBranch || n.is_branch_step) continue;
      const cleanId = n.node_id.replace(/^#/, "");
      if (!mainNodeIds.has(cleanId)) continue;
      inheritedById.set(cleanId, n);
      const baselineStatus = mainStatusByCleanId.get(cleanId) ?? "active";
      const nextStatus = n.status ?? baselineStatus;
      if (nextStatus !== baselineStatus) {
        counterfactualMainStatusOverrides.set(cleanId, {
          status: nextStatus,
          invalidated_at: n.invalidated_at,
          branchId: activeBranch,
        });
        if (nextStatus === "falsified" && baselineStatus !== "falsified") {
          simulatedFalsifiedCount++;
        } else if (nextStatus === "stale" && baselineStatus !== "stale") {
          simulatedStaleCount++;
        }
      }
    }
  }

  const renderableNodes: TNode[] = [];
  const stepsByBranch = new Map<string, Set<string>>();
  for (const n of nodes) {
    const bid = !n.branch_id || n.branch_id.trim() === "" ? "main" : n.branch_id.trim();
    const cleanId = n.node_id.replace(/^#/, "");
    if (bid === "main") {
      const inherited = inheritedById.get(cleanId);
      renderableNodes.push(inherited ? overlayBranchStatus(n, inherited) : n);
      continue;
    }
    // Only old snapshots lack ownership. A promoted sibling may now share
    // both ID and content with a step still owned by the branch.
    if (!(n.is_branch_step ?? !mainNodeIds.has(cleanId))) continue;
    let steps = stepsByBranch.get(bid);
    if (!steps) stepsByBranch.set(bid, (steps = new Set()));
    steps.add(cleanId);
    renderableNodes.push(n);
  }

  const mainEdgeKeys = new Set<string>();
  for (const e of edges) {
    const bid = !e.branch_id || e.branch_id.trim() === "" ? "main" : e.branch_id.trim();
    if (bid === "main") {
      const src = e.source_id.replace(/^#/, "");
      const dst = e.target_id.replace(/^#/, "");
      const rel = (e.relation ?? "CAUSES").toUpperCase();
      mainEdgeKeys.add(`${src}->${dst}:${rel}`);
    }
  }

  const renderableEdges: TEdge[] = [];
  for (const e of edges) {
    const bid = !e.branch_id || e.branch_id.trim() === "" ? "main" : e.branch_id.trim();
    if (bid === "main") {
      renderableEdges.push(e);
      continue;
    }
    const src = e.source_id.replace(/^#/, "");
    const dst = e.target_id.replace(/^#/, "");
    const rel = (e.relation ?? "CAUSES").toUpperCase();
    const owner = rel === "CAUSES" || rel === "SUPPORTS" ? dst : src;
    if (
      !stepsByBranch.get(bid)?.has(owner) &&
      mainNodeIds.has(src) && mainNodeIds.has(dst) &&
      mainEdgeKeys.has(`${src}->${dst}:${rel}`)
    ) {
      continue;
    }
    renderableEdges.push(e);
  }

  return {
    mainNodeIds,
    renderableNodes,
    renderableEdges,
    counterfactualMainStatusOverrides,
    simulatedFalsifiedCount,
    simulatedStaleCount,
  };
}

export type WhatIfStepRelationKind =
  | "causes"
  | "supports"
  | "depends_on"
  | "falsifies"
  | "supersedes";

/**
 * Resolves the primary causal link (`targetNodeId` + `relation`) owned by a counterfactual step node
 * on `branchId` so editing an existing sandbox step pre-populates its exact upstream/falsified target.
 */
export function resolveCounterfactualStepRelation(
  cleanNodeId: string,
  branchId: string,
  edges: ReadonlyArray<CounterfactualSceneEdgeProbe>,
): { targetNodeId: string; relation: WhatIfStepRelationKind } {
  const cid = cleanNodeId.replace(/^#/, "");
  for (const e of edges) {
    if ((e.branch_id || "main") !== branchId) continue;
    const src = e.source_id.replace(/^#/, "");
    const dst = e.target_id.replace(/^#/, "");
    const rel = (e.relation ?? "").toUpperCase();
    if (src === cid && (rel === "FALSIFIES" || rel === "SUPERSEDES" || rel === "DEPENDS_ON")) {
      return {
        targetNodeId: dst,
        relation:
          rel === "FALSIFIES"
            ? "falsifies"
            : rel === "SUPERSEDES"
              ? "supersedes"
              : "depends_on",
      };
    }
    if (dst === cid && (rel === "CAUSES" || rel === "SUPPORTS")) {
      return {
        targetNodeId: src,
        relation: rel === "SUPPORTS" ? "supports" : "causes",
      };
    }
  }
  return { targetNodeId: "", relation: "causes" };
}

export interface WhatIfImpactNodeProbe extends CounterfactualSceneNodeProbe {
  case_id?: string;
  kind?: string;
  content?: string;
}

export interface WhatIfImpactBranchDetailProbe {
  branch_id: string;
  case_id?: string;
  title?: string;
  hypothesis?: string;
  pivot_node_id?: string;
  node_count?: number;
  baseline_changed?: boolean;
}

export interface WhatIfImpactAddedNode {
  nodeId: string;
  kind: string;
  content: string;
  relationSummary: string;
}

export interface WhatIfBranchImpactSummary {
  branchId: string;
  caseId: string;
  targetRelPath: string;
  addedNodes: WhatIfImpactAddedNode[];
  simulatedFalsifiedIds: string[];
  simulatedStaleIds: string[];
  baselineChanged: boolean;
}

export interface WhatIfBranchMetrics {
  branchId: string;
  nodeCount: number;
  falsifiedCount: number;
  staleCount: number;
  baselineChanged: boolean;
}

function formatCompactRelationPrefix(
  relInfo: { targetNodeId: string; relation: string },
): string {
  const target = relInfo.targetNodeId ? `#${relInfo.targetNodeId.replace(/^#/, "")}` : "";
  if (!target) return "";
  switch (relInfo.relation) {
    case "falsifies":
      return `! ${target}`;
    case "supersedes":
      return `~ ${target}`;
    case "depends_on":
      return `-> ${target}`;
    case "links":
      return `links ${target}`;
    default:
      return `<- ${target}`;
  }
}

export function computeWhatIfBranchImpactSummary<
  TNode extends WhatIfImpactNodeProbe,
  TEdge extends CounterfactualSceneEdgeProbe,
>(params: {
  branchId: string;
  detail?: WhatIfImpactBranchDetailProbe | null;
  steps?: readonly WhatIfStepPreview[];
  action?: "promote" | "discard";
  nodes: ReadonlyArray<TNode>;
  edges: ReadonlyArray<TEdge>;
}): WhatIfBranchImpactSummary {
  const { branchId, detail, nodes, edges, steps, action = "promote" } = params;
  const filtered = filterAndOverlayCounterfactualScene(nodes, edges, branchId, false);
  // The host plans IDs against all of main and includes folded steps that
  // don't have a drawable node. Discard refers to the original file IDs.
  const promoted = new Map(
    action === "promote" ? steps?.map((s) => [s.node_id, s.promoted_id] as const) : [],
  );
  const addedNodes: WhatIfImpactAddedNode[] = steps
    ? steps.map((s) => ({
        nodeId: promoted.get(s.node_id) ?? s.node_id,
        kind: s.kind,
        content: s.content,
        relationSummary: s.references.map((ref) => formatCompactRelationPrefix({
          targetNodeId: promoted.get(ref.target_id) ?? ref.target_id,
          relation: ref.relation.toLowerCase(),
        })).join(", "),
      }))
    : filtered.renderableNodes
        .filter((n) => (n.branch_id || "main") === branchId)
        .map((n) => {
          const cleanId = n.node_id.replace(/^#/, "");
          const relInfo = resolveCounterfactualStepRelation(cleanId, branchId, edges);
          return {
            nodeId: cleanId,
            kind: (n.kind || "note").trim(),
            content: (n.content || "").trim(),
            relationSummary: formatCompactRelationPrefix(relInfo),
          };
        });

  const simulatedFalsifiedIds: string[] = [];
  const simulatedStaleIds: string[] = [];
  for (const [cleanId, ov] of filtered.counterfactualMainStatusOverrides.entries()) {
    if (ov.status === "falsified") {
      simulatedFalsifiedIds.push(cleanId);
    } else if (ov.status === "stale") {
      simulatedStaleIds.push(cleanId);
    }
  }

  const caseId =
    (detail?.case_id || "").trim() ||
    (filtered.renderableNodes.find((n) => (n.branch_id || "main") === branchId)?.case_id || "").trim();

  return {
    branchId,
    caseId,
    targetRelPath: caseId ? `cases/${caseId}.md` : "cases/",
    addedNodes,
    simulatedFalsifiedIds,
    simulatedStaleIds,
    baselineChanged: Boolean(detail?.baseline_changed),
  };
}

export function computeAllWhatIfBranchMetrics<
  TNode extends WhatIfImpactNodeProbe,
  TEdge extends CounterfactualSceneEdgeProbe,
>(
  details: ReadonlyArray<WhatIfImpactBranchDetailProbe>,
  nodes: ReadonlyArray<TNode>,
  edges: ReadonlyArray<TEdge>,
): Map<string, WhatIfBranchMetrics> {
  const out = new Map<string, WhatIfBranchMetrics>();
  for (const detail of details) {
    const filtered = filterAndOverlayCounterfactualScene(nodes, edges, detail.branch_id, false);
    const localCount = filtered.renderableNodes.filter(
      (n) => (n.branch_id || "main") === detail.branch_id,
    ).length;
    out.set(detail.branch_id, {
      branchId: detail.branch_id,
      nodeCount: Math.max(detail.node_count ?? 0, localCount),
      falsifiedCount: filtered.simulatedFalsifiedCount,
      staleCount: filtered.simulatedStaleCount,
      baselineChanged: Boolean(detail.baseline_changed),
    });
  }
  return out;
}
