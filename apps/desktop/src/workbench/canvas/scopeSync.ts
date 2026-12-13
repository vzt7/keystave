// Unified canvas scope transition helper: keeps DOM attributes, toolbar dropdown,
// timeline dock, plugin canvas view, and per-project persisted viewport in lockstep.
import { hooks } from "../core/hooks.ts";
import { wb } from "../core/state.ts";
import { syncUnifiedToolbarDropdownUi } from "../toolbar/toolbarUi.ts";
import { wakeCanvasFrameLoop } from "./idleThrottle.ts";
import { pruneOutOfScopeCanvasSelection } from "./selection.ts";
import { saveCanvasViewportStateToStorage } from "./viewport.ts";

/**
 * Widens `wb.canvasScope` from `"file"` to `"project"` when a cross-document jump, spotlight,
 * entity thread, or what-if branch reveal targets a document outside the currently focused doc.
 */
export function widenCanvasScopeToProject(options?: {
  persist?: boolean;
  notifyView?: boolean;
}): boolean {
  if (wb.canvasScope !== "file") return false;
  wb.canvasScope = "project";
  if (typeof document !== "undefined") {
    document.getElementById("ks-graph-pane")?.setAttribute("data-canvas-scope", "project");
    syncUnifiedToolbarDropdownUi();
  }
  if (options?.persist !== false) {
    saveCanvasViewportStateToStorage();
  }
  hooks.syncTimelineDock();
  wakeCanvasFrameLoop();
  if (options?.notifyView !== false) {
    hooks.syncCanvasViewState({ skipGraphHash: true });
  }
  return true;
}

/**
 * Restores a specific `canvasScope` (e.g. from jump-return history) with full DOM, selection,
 * timeline, persistence, and plugin view synchronization.
 */
export function restoreCanvasScopeMode(
  nextScope: "project" | "file",
  options?: { persist?: boolean; notifyView?: boolean },
): void {
  if (wb.canvasScope === nextScope) return;
  wb.canvasScope = nextScope;
  if (nextScope === "file") {
    pruneOutOfScopeCanvasSelection();
  }
  if (typeof document !== "undefined") {
    document.getElementById("ks-graph-pane")?.setAttribute("data-canvas-scope", nextScope);
    syncUnifiedToolbarDropdownUi();
  }
  if (options?.persist !== false) {
    saveCanvasViewportStateToStorage();
  }
  hooks.syncTimelineDock();
  wakeCanvasFrameLoop();
  if (options?.notifyView !== false) {
    hooks.syncCanvasViewState({ skipGraphHash: true });
  }
}
