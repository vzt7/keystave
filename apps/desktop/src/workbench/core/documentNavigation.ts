// One ordering for host file opens and for their UI continuations. A queued
// request can have several callers, each with a different line or selection.
import { t } from "./i18n.ts";
import type { IpcCallResult } from "./ipcContracts.ts";
import { matchesScope, projectScope, type ProjectScope } from "./projectScope.ts";
import { wb } from "./state.ts";
import type { RuntimeSnapshot } from "./types.ts";

type SendOpen = (payload: Record<string, unknown>, origin?: ProjectScope) => Promise<IpcCallResult>;
type PendingOpen = {
  scope: ProjectScope;
  canvas: { path: string; started: boolean } | null;
  result: Promise<IpcCallResult>;
};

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

  function begin() {
    wb.pendingCanvasEditorJump = null;
    return ++latest;
  }

  function enqueue(scope: ProjectScope, payload: Record<string, unknown>, origin?: ProjectScope, canvasPath?: string) {
    const previous = tail;
    const canvas = canvasPath === undefined ? null : { path: canvasPath, started: false };
    // Explicit opens are ordering boundaries. Only consecutive unsent canvas
    // destinations can be replaced, and in-flight clicks may share the same file.
    if (canvas && previous?.canvas && matchesScope(previous.scope, wb.SNAP) &&
        (!previous.canvas.started || previous.canvas.path === canvas.path)) {
      previous.canvas.path = canvas.path;
      return previous.result;
    }

    async function start(): Promise<IpcCallResult> {
      if (canvas && previous?.canvas && canvas.path !== wb.SNAP?.active_file_path &&
          typeof document !== "undefined" && !document.hidden && typeof requestAnimationFrame === "function") {
        await nextSelectionFrame();
      }
      if (!matchesScope(scope, wb.SNAP)) {
        return { snapshot: wb.SNAP as RuntimeSnapshot, error: t("doc.saveScopeChanged"), result: null };
      }
      if (canvas) {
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
      if (tail?.result === result) tail = undefined;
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
    const intent = begin();
    if (!path) return;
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
    return !!tail?.canvas && tail.canvas.path !== wb.SNAP?.active_file_path && matchesScope(tail.scope, wb.SNAP);
  }

  return { open, navigate, isSwitchingCanvasDocument };
}
