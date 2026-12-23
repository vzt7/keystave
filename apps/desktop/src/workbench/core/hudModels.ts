// Pure open/close state machine for the bottom dock, sidebar sizing constants,
// and canvas document-scope matching.
import type { CanvasDocScopeMode, NodeSpatialLayout, VaultFileEntry } from "./types.ts";

export const SIDEBAR_STORAGE_KEY = "keystave_left_sidebar_state_v1";
export const SIDEBAR_MIN_WIDTH = 180;
export const SIDEBAR_MAX_WIDTH = 420;
export const SIDEBAR_DEFAULT_WIDTH = 248;

export interface BottomDockOpenState {
  hoverOpen: boolean;
  pinnedByClick: boolean;
  isOpen: boolean;
}

export type BottomDockOpenAction =
  | "hover_enter"
  | "hover_leave_timeout"
  | "click_inside"
  | "open"
  | "click_outside"
  | "dismiss";

export interface BottomDockStepOptions {
  /**
   * When true (active timeline playback / historical slice / open menu, or a plugin hold-open
   * lock), suppresses passive auto-close on `hover_leave_timeout`.
   */
  heldOpen?: boolean;
  /**
   * When true (active timeline auto-playback or an explicit `holdBottomDockOpen({ lockOutsideClick: true })`),
   * also keeps Layer 2 open across `click_outside` while keeping `dismiss` (`Esc`, header toggle,
   * repeat active-tab click, or `setBottomDockOpen(false)`) authoritative.
   */
  lockOutsideClick?: boolean;
}

export function stepBottomDockOpenState(
  prev: BottomDockOpenState,
  action: BottomDockOpenAction,
  options?: BottomDockStepOptions,
): BottomDockOpenState {
  const heldOpen = Boolean(options?.heldOpen);
  const lockOutsideClick = Boolean(options?.lockOutsideClick);
  if (action === "hover_enter") {
    return {
      hoverOpen: true,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "open") {
    return {
      hoverOpen: prev.hoverOpen,
      pinnedByClick: prev.pinnedByClick,
      isOpen: true,
    };
  }
  if (action === "hover_leave_timeout") {
    const nextPinned = prev.pinnedByClick;
    const stayOpen = nextPinned || (heldOpen && prev.isOpen);
    return {
      hoverOpen: false,
      pinnedByClick: nextPinned,
      isOpen: stayOpen,
    };
  }
  if (action === "click_inside") {
    return {
      hoverOpen: prev.hoverOpen,
      pinnedByClick: true,
      isOpen: true,
    };
  }
  if (action === "click_outside") {
    if (lockOutsideClick && prev.isOpen) {
      return {
        hoverOpen: false,
        pinnedByClick: prev.pinnedByClick,
        isOpen: true,
      };
    }
    return {
      hoverOpen: false,
      pinnedByClick: false,
      isOpen: false,
    };
  }
  return {
    hoverOpen: false,
    pinnedByClick: false,
    isOpen: false,
  };
}

export const SCOPE_SWITCHER_SEARCH_THRESHOLD = 7;
export const SCOPE_SWITCHER_MAX_VISIBLE = 40;

export function toggleCanvasDocScope(current: CanvasDocScopeMode): CanvasDocScopeMode {
  return current === "project" ? "file" : "project";
}

/** File content can change independently of the ordered catalog shared by the sidebar and layout. */
export function sameVaultFileCatalog(a: readonly VaultFileEntry[], b: readonly VaultFileEntry[]): boolean {
  return a === b || (a.length === b.length && a.every((file, i) => {
    const other = b[i]!;
    return file.id === other.id && file.kind === other.kind &&
      file.rel_path === other.rel_path && file.title === other.title;
  }));
}

export function isCanvasDocVaultFile(file: { rel_path?: string; kind?: string } | null | undefined): boolean {
  if (!file) return false;
  if (file.kind === "source") return false;
  const rel = (file.rel_path ?? "").trim();
  if (rel.startsWith("sources/")) return false;
  return true;
}

/** A case and a principle set may have the same ID. Count mainline scene nodes once per tier. */
export function buildCanvasDocCounts(nodes: readonly NodeSpatialLayout[]) {
  const zero = { total: 0, active: 0, stale: 0, falsified: 0 };
  const cases = new Map<string, typeof zero>();
  const principles = new Map<string, typeof zero>();
  for (const node of nodes) {
    if (node.branch_id && node.branch_id !== "main") continue;
    const counts = node.tier === "principle" ? principles : cases;
    let stats = counts.get(node.case_id);
    if (!stats) {
      stats = { ...zero };
      counts.set(node.case_id, stats);
    }
    stats.total++;
    if (node.status === "active") stats.active++;
    if (node.status === "stale") stats.stale++;
    if (node.status === "falsified") stats.falsified++;
  }
  return (file: VaultFileEntry): Readonly<typeof zero> => {
    if (!isCanvasDocVaultFile(file)) return zero;
    const counts = file.kind === "principle" || file.rel_path.startsWith("principles/") ? principles : cases;
    return counts.get(file.id) ?? zero;
  };
}

export function listCanvasDocVaultFiles<T extends { id: string; rel_path: string; kind?: string }>(
  vaultFiles: readonly T[] | null | undefined,
): T[] {
  if (!vaultFiles || vaultFiles.length === 0) return [];
  const cases: T[] = [];
  const principles: T[] = [];
  for (const f of vaultFiles) {
    if (!isCanvasDocVaultFile(f)) continue;
    if (f.kind === "principle" || f.rel_path.startsWith("principles/")) {
      principles.push(f);
    } else {
      cases.push(f);
    }
  }
  return [...cases, ...principles];
}

export function resolveActiveCanvasDocMatch(
  activeFilePath: string,
  vaultFiles: readonly { id: string; rel_path: string; kind?: string }[],
  fallbackCaseId?: string | null,
  lastActiveCanvasDocRelPath?: string | null,
): { activeRelPath: string; activeCaseId: string } {
  const cleanPath = (activeFilePath || "").trim();
  const isSourcePath = cleanPath.startsWith("sources/");
  const stem = cleanPath
    .replace(/^cases\//, "")
    .replace(/^principles\//, "")
    .replace(/^sources\//, "")
    .replace(/\.md$/, "");
  const canvasDocs = listCanvasDocVaultFiles(vaultFiles);

  if (cleanPath && !isSourcePath) {
    const directMatch = canvasDocs.find(
      (f) => f.rel_path === cleanPath || (Boolean(stem) && f.id === stem),
    );
    if (directMatch) {
      return { activeRelPath: directMatch.rel_path, activeCaseId: directMatch.id };
    }
  }
  if (fallbackCaseId) {
    const cleanFallback = fallbackCaseId.trim();
    const fb = canvasDocs.find(
      (f) => f.rel_path === cleanFallback || f.id === cleanFallback,
    );
    if (fb) {
      return { activeRelPath: fb.rel_path, activeCaseId: fb.id };
    }
  }
  if (lastActiveCanvasDocRelPath) {
    const cleanLast = lastActiveCanvasDocRelPath.trim();
    const lastMatch = canvasDocs.find(
      (f) => f.rel_path === cleanLast || f.id === cleanLast,
    );
    if (lastMatch) {
      return { activeRelPath: lastMatch.rel_path, activeCaseId: lastMatch.id };
    }
  }
  const firstCanvasDoc = canvasDocs[0];
  return {
    activeRelPath: firstCanvasDoc?.rel_path ?? cleanPath,
    activeCaseId: firstCanvasDoc?.id ?? stem,
  };
}

export function resolveActiveCanvasDocEntry<
  T extends { id: string; rel_path: string; title?: string; kind?: string },
>(
  activeFilePath: string,
  vaultFiles: readonly T[] | null | undefined,
  fallbackCaseId?: string | null,
  lastActiveCanvasDocRelPath?: string | null,
): {
  canvasDocs: T[];
  activeRelPath: string;
  activeCaseId: string;
  activeEntry: T | null;
} {
  const canvasDocs = listCanvasDocVaultFiles(vaultFiles);
  const { activeRelPath, activeCaseId } = resolveActiveCanvasDocMatch(
    activeFilePath,
    canvasDocs,
    fallbackCaseId,
    lastActiveCanvasDocRelPath,
  );
  const activeEntry =
    canvasDocs.find((f) => f.rel_path === activeRelPath || f.id === activeCaseId) ?? null;
  return {
    canvasDocs,
    activeRelPath,
    activeCaseId,
    activeEntry,
  };
}

export function evaluateCanvasDocScopeItem(
  scope: CanvasDocScopeMode,
  itemCaseId: string,
  itemRelPath: string | undefined,
  activeFilePath: string,
  vaultFiles: readonly { id: string; rel_path: string; kind?: string }[],
  fallbackCaseId?: string | null,
  lastActiveCanvasDocRelPath?: string | null,
): {
  isActiveDoc: boolean;
  isDimmedOtherDoc: boolean;
  isSelectable: boolean;
} {
  const active = resolveActiveCanvasDocMatch(
    activeFilePath,
    vaultFiles,
    fallbackCaseId,
    lastActiveCanvasDocRelPath,
  );
  return evaluateResolvedCanvasDocScopeItem(scope, itemCaseId, itemRelPath, active);
}

/** Evaluate a batch against one resolved anchor, retaining the same path and ID matching rules. */
export function evaluateResolvedCanvasDocScopeItem(
  scope: CanvasDocScopeMode,
  itemCaseId: string,
  itemRelPath: string | undefined,
  { activeRelPath, activeCaseId }: ReturnType<typeof resolveActiveCanvasDocMatch>,
) {
  const isActiveDoc =
    (Boolean(itemRelPath) && itemRelPath === activeRelPath) ||
    (Boolean(activeCaseId) && itemCaseId === activeCaseId);
  const isDimmedOtherDoc = scope === "file" && !isActiveDoc;
  const isSelectable = !isDimmedOtherDoc;
  return {
    isActiveDoc,
    isDimmedOtherDoc,
    isSelectable,
  };
}

export interface ScopeSwitcherDocSlice<
  T extends { id: string; rel_path: string; title?: string; kind?: string },
> {
  showSearch: boolean;
  totalDocs: number;
  matchedCount: number;
  hiddenCount: number;
  visibleDocs: T[];
  /**
   * Non-null only when not searching and the active document lies beyond `maxVisible`.
   * Keeps `visibleDocs` in strict canonical vault order (never jumping on click) while
   * still allowing large vaults (41+ docs) to surface the active doc in a static footer row.
   */
  activeDocOutsideWindow: T | null;
}

/**
 * Pure filter + cap for the scalable top-bar Document Scope switcher:
 * - Hides the search box when `docs.length < SCOPE_SWITCHER_SEARCH_THRESHOLD` (compact for small vaults).
 * - Preserves strict canonical vault order on every switch (never reorders rows on selection).
 * - Caps rendered rows at `maxVisible` (default 40), reports `hiddenCount`, and exposes
 *   `activeDocOutsideWindow` when the focused doc falls past the initial window.
 */
export function filterScopeSwitcherDocs<
  T extends { id: string; rel_path: string; title?: string; kind?: string },
>(
  docs: readonly T[],
  rawQuery: string,
  activeRelPath: string | null | undefined,
  maxVisible = SCOPE_SWITCHER_MAX_VISIBLE,
): ScopeSwitcherDocSlice<T> {
  const showSearch = docs.length >= SCOPE_SWITCHER_SEARCH_THRESHOLD;
  const query = rawQuery.trim().toLowerCase();
  const tokens = query ? query.split(/\s+/).filter(Boolean) : [];

  const matched: T[] =
    tokens.length === 0
      ? docs.slice()
      : docs.filter((d) => {
          const hay = `${d.title ?? ""} ${d.id} ${d.rel_path}`.toLowerCase();
          for (const tok of tokens) {
            if (!hay.includes(tok)) return false;
          }
          return true;
        });

  const cap = Math.max(1, maxVisible);
  const visibleDocs = matched.length > cap ? matched.slice(0, cap) : matched;
  let activeDocOutsideWindow: T | null = null;
  if (tokens.length === 0 && activeRelPath && matched.length > cap) {
    const activeIdx = matched.findIndex((d) => d.rel_path === activeRelPath);
    if (activeIdx >= cap) {
      activeDocOutsideWindow = matched[activeIdx] ?? null;
    }
  }
  return {
    showSearch,
    totalDocs: docs.length,
    matchedCount: matched.length,
    hiddenCount: Math.max(0, matched.length - visibleDocs.length),
    visibleDocs,
    activeDocOutsideWindow,
  };
}

export type ActionConfirmTone = "danger" | "warning" | "valid";

export interface ActionConfirmModalState {
  isOpen: boolean;
  actionKey: string | null;
  tone: ActionConfirmTone;
  title: string;
  description: string;
  targetBadge: string;
  targetDetail: string;
  confirmLabel: string;
  cancelLabel: string;
}

export type ActionConfirmModalAction =
  | {
      type: "open";
      actionKey: string;
      tone?: ActionConfirmTone;
      title: string;
      description: string;
      targetBadge?: string;
      targetDetail?: string;
      confirmLabel: string;
      cancelLabel: string;
    }
  | { type: "confirm" }
  | { type: "cancel" }
  | { type: "dismiss" };

export function createInitialActionConfirmModalState(): ActionConfirmModalState {
  return {
    isOpen: false,
    actionKey: null,
    tone: "warning",
    title: "",
    description: "",
    targetBadge: "",
    targetDetail: "",
    confirmLabel: "",
    cancelLabel: "",
  };
}

export function stepActionConfirmModalState(
  prev: ActionConfirmModalState,
  action: ActionConfirmModalAction,
): ActionConfirmModalState {
  if (action.type === "open") {
    return {
      isOpen: true,
      actionKey: action.actionKey,
      tone: action.tone ?? "warning",
      title: action.title,
      description: action.description,
      targetBadge: action.targetBadge ?? "",
      targetDetail: action.targetDetail ?? "",
      confirmLabel: action.confirmLabel,
      cancelLabel: action.cancelLabel,
    };
  }
  if (action.type === "confirm" || action.type === "cancel" || action.type === "dismiss") {
    return createInitialActionConfirmModalState();
  }
  return prev;
}
