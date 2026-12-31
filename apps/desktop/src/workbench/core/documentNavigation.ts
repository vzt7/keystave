// One ordering for host file opens and for their UI continuations. A queued
// request can have several callers, each with a different line or selection.
import { t } from "./i18n.ts";
import type { IpcCallResult } from "./ipcContracts.ts";
import { matchesScope, projectScope, type ProjectScope } from "./projectScope.ts";
import { wb } from "./state.ts";
import type { RuntimeSnapshot } from "./types.ts";

type SendOpen = (payload: Record<string, unknown>, origin?: ProjectScope) => Promise<IpcCallResult>;
type CanvasOpen = {
  path: string;
  owner: string | null;
  started: boolean;
  readyAt: number;
  deadline: number;
  resume?: () => void;
};

function stillSelected(canvas: CanvasOpen) {
  return !!canvas.path && (!canvas.owner || canvas.owner === wb.focusedNodeKey);
}

type PendingOpen = {
  scope: ProjectScope;
  canvas: CanvasOpen | null;
  result: Promise<IpcCallResult>;
};

// Rebuilding a visible CodeMirror document during every click in a burst
// can starve the next pointer event. Open the first preview immediately and
// bound the wait for a stable destination while the user keeps clicking.
const PREVIEW_BURST_MS = 220;
const PREVIEW_QUIET_MS = 140;
const PREVIEW_MAX_WAIT_MS = 350;

function waitForPreview(canvas: CanvasOpen) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(resume, Math.ceil(canvas.readyAt - performance.now()));
    function resume() {
      clearTimeout(timer);
      canvas.resume = undefined;
      resolve();
    }
    canvas.resume = resume;
  });
}

// Give a newly selected node a frame before another overlapping load. A
// backgrounded window may stop delivering animation frames.
function nextSelectionFrame() {
  return new Promise<void>((resolve) => {
    const frame = requestAnimationFrame(() => {
      clearTimeout(timeout);
      resolve();
    });
    const timeout = setTimeout(() => {
      cancelAnimationFrame(frame);
      resolve();
    }, 50);
  });
}

export function createDocumentNavigation(sendOpen: SendOpen) {
  let tail: PendingOpen | undefined;
  let latest = 0;
  let lastPreview: { scope: ProjectScope; time: number } | undefined;

  function begin(canvas = false) {
    if (!canvas) {
      lastPreview = undefined;
      // Explicit opens preserve queue order but need not wait out a burst.
      if (tail?.canvas) {
        tail.canvas.readyAt = 0;
        tail.canvas.resume?.();
      }
    }
    wb.pendingCanvasEditorJump = null;
    return ++latest;
  }

  function enqueue(scope: ProjectScope, payload: Record<string, unknown>, origin?: ProjectScope, canvasPath?: string) {
    const previous = tail;
    const now = performance.now();
    const preview = canvasPath && wb.activeStageMode === "canvas" && !wb.activeDiffMutationId &&
      wb.rightPanelView === "doc" && wb.canvasDrawerState === "expanded" &&
      (canvasPath.startsWith("cases/") || canvasPath.startsWith("principles/"));
    const burst = preview && lastPreview && matchesScope(lastPreview.scope, wb.SNAP) &&
      now - lastPreview.time < PREVIEW_BURST_MS;
    lastPreview = preview ? { scope, time: now } : undefined;
    const canvas = canvasPath === undefined ? null : {
      path: canvasPath, owner: wb.focusedNodeKey, started: false, readyAt: burst ? now + PREVIEW_QUIET_MS : now,
      deadline: now + PREVIEW_MAX_WAIT_MS,
    };
    // Explicit opens are ordering boundaries. Only consecutive unsent canvas
    // destinations can be replaced, and in-flight clicks may share the same file.
    if (canvas && previous?.canvas?.path && matchesScope(previous.scope, wb.SNAP) &&
        (!previous.canvas.started || previous.canvas.path === canvas.path)) {
      previous.canvas.path = canvas.path;
      previous.canvas.owner = canvas.owner;
      previous.canvas.readyAt = Math.min(canvas.readyAt, previous.canvas.deadline);
      if (!burst || canvas.path === wb.SNAP?.active_file_path) previous.canvas.resume?.();
      return previous.result;
    }

    async function start(): Promise<IpcCallResult> {
      if (canvas && previous?.canvas?.path && canvas.path !== wb.SNAP?.active_file_path &&
          typeof document !== "undefined" && !document.hidden && typeof requestAnimationFrame === "function") {
        await nextSelectionFrame();
      }
      while (canvas && stillSelected(canvas) && canvas.path !== wb.SNAP?.active_file_path &&
          canvas.readyAt > performance.now() && matchesScope(scope, wb.SNAP)) {
        await waitForPreview(canvas);
      }
      if (!matchesScope(scope, wb.SNAP)) {
        return { snapshot: wb.SNAP as RuntimeSnapshot, error: t("doc.saveScopeChanged"), result: null };
      }
      if (canvas) {
        if (!stillSelected(canvas)) return { snapshot: wb.SNAP as RuntimeSnapshot, error: null, result: null };
        canvas.started = true;
        if (wb.SNAP?.active_file_path === canvas.path) {
          return { snapshot: wb.SNAP, error: null, result: null };
        }
        payload = { rel_path: canvas.path };
      }
      return sendOpen(payload, origin);
    }

    // A rejected bridge call must not block the next destination.
    const request = previous ? previous.result.then(start, start) : start();
    const result = request.finally(() => {
      // A slow first open can occupy the event loop longer than the burst
      // interval. The first queued pointer event still follows that preview.
      if (tail?.result === result) {
        if (lastPreview && canvas?.started) lastPreview.time = performance.now();
        tail = undefined;
      }
    });
    tail = { scope, canvas, result };
    return result;
  }

  // Direct bridge callers still receive their own answer even when the user
  // has initiated a newer navigation.
  function open(payload: Record<string, unknown>, origin?: ProjectScope) {
    begin();
    return enqueue(projectScope(wb.SNAP), payload, origin);
  }

  async function navigate<T = void>(path: string, mode: "canvas" | "ensure" | "reload", onReady?: () => T) {
    const intent = begin(mode === "canvas" && !!path);
    if (!path) {
      // Local sandbox steps and plugin selections intentionally leave the
      // current document alone. Cancel an earlier, still unsent preview.
      if (tail?.canvas && !tail.canvas.started) tail.canvas.path = "";
      return;
    }
    // A same-file jump stays synchronous only if no older open can overtake it.
    if (tail || mode === "reload" || path !== wb.SNAP?.active_file_path) {
      const scope = projectScope(wb.SNAP);
      const { error } = await enqueue(scope, { rel_path: path }, undefined, mode === "canvas" ? path : undefined);
      if (error || intent !== latest || !matchesScope(scope, wb.SNAP) ||
          wb.SNAP?.active_file_path !== path) return;
    }
    return onReady?.();
  }

  // An earlier reply changes the host's active path before the latest
  // canvas destination is ready. It cannot decide which selection to prune.
  function isSwitchingCanvasDocument() {
    return !!tail?.canvas && stillSelected(tail.canvas) &&
      tail.canvas.path !== wb.SNAP?.active_file_path && matchesScope(tail.scope, wb.SNAP);
  }

  return { open, navigate, isSwitchingCanvasDocument };
}
