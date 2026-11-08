// T3.1 OffscreenCanvas + Worker WebGL2 + Worker requestAnimationFrame capability spike.

export interface OffscreenCanvasMainThreadSupport {
  userAgent: string;
  hasWorker: boolean;
  hasOffscreenCanvas: boolean;
  hasTransferControlToOffscreen: boolean;
  hasMainThreadOffscreenWebGL2: boolean;
  mainThreadWebGL2Renderer: string | null;
  mainThreadMaxTextureSize: number;
}

export interface OffscreenCanvasWorkerProbePayload {
  hasOffscreenCanvas: boolean;
  hasWorkerWebGL2: boolean;
  hasTransferredCanvasWebGL2: boolean;
  hasWorkerRequestAnimationFrame: boolean;
  workerRafFired: boolean;
  workerRafDeltaMs: number | null;
  workerWebGL2Renderer: string | null;
  workerWebGL2Vendor: string | null;
  workerMaxTextureSize: number;
  error: string | null;
}

export interface OffscreenCanvasSpikeReport {
  mainThread: OffscreenCanvasMainThreadSupport;
  worker: OffscreenCanvasWorkerProbePayload | null;
  roundTripMs: number | null;
  canMoveRenderLoopToWorker: boolean;
  summary: string;
}

/**
 * Probes `OffscreenCanvas`, `WebGL2RenderingContext`, and `requestAnimationFrame` inside the
 * current execution context (called inside the Worker for the `probe_offscreen` message).
 */
export async function runWorkerSideOffscreenProbe(
  transferredCanvas?: OffscreenCanvas | null,
): Promise<OffscreenCanvasWorkerProbePayload> {
  const hasOffscreenCanvas = typeof OffscreenCanvas !== "undefined";
  const hasWorkerRequestAnimationFrame = typeof requestAnimationFrame === "function";
  let hasWorkerWebGL2 = false;
  let hasTransferredCanvasWebGL2 = false;
  let workerWebGL2Renderer: string | null = null;
  let workerWebGL2Vendor: string | null = null;
  let workerMaxTextureSize = 0;
  let error: string | null = null;

  if (hasOffscreenCanvas) {
    try {
      const scratch = new OffscreenCanvas(4, 4);
      const gl = scratch.getContext("webgl2", {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
      }) as WebGL2RenderingContext | null;
      if (gl) {
        hasWorkerWebGL2 = true;
        workerMaxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        workerWebGL2Renderer = String(
          gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "",
        );
        workerWebGL2Vendor = String(
          gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR) ?? "",
        );
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  if (transferredCanvas) {
    try {
      const glTransferred = transferredCanvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
      }) as WebGL2RenderingContext | null;
      if (glTransferred) {
        glTransferred.viewport(0, 0, 4, 4);
        glTransferred.clearColor(0.06, 0.08, 0.12, 1.0);
        glTransferred.clear(glTransferred.COLOR_BUFFER_BIT);
        hasTransferredCanvasWebGL2 = true;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      error = error ? `${error}; transferred: ${msg}` : `transferred: ${msg}`;
    }
  }

  let workerRafFired = false;
  let workerRafDeltaMs: number | null = null;
  if (hasWorkerRequestAnimationFrame) {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    await new Promise<void>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }, 60);
      requestAnimationFrame(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          workerRafFired = true;
          const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
          workerRafDeltaMs = Number((t1 - t0).toFixed(2));
          resolve();
        }
      });
    });
  }

  return {
    hasOffscreenCanvas,
    hasWorkerWebGL2,
    hasTransferredCanvasWebGL2,
    hasWorkerRequestAnimationFrame,
    workerRafFired,
    workerRafDeltaMs,
    workerWebGL2Renderer,
    workerWebGL2Vendor,
    workerMaxTextureSize,
    error,
  };
}

/**
 * Synchronously inspects main-thread `OffscreenCanvas`, `transferControlToOffscreen`, and `Worker` support.
 */
export function probeMainThreadOffscreenSupport(): OffscreenCanvasMainThreadSupport {
  const userAgent =
    typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
      ? navigator.userAgent
      : "headless";
  const hasWorker = typeof Worker !== "undefined";
  const hasOffscreenCanvas = typeof OffscreenCanvas !== "undefined";
  const hasTransferControlToOffscreen =
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype?.transferControlToOffscreen === "function";

  let hasMainThreadOffscreenWebGL2 = false;
  let mainThreadWebGL2Renderer: string | null = null;
  let mainThreadMaxTextureSize = 0;

  if (hasOffscreenCanvas) {
    try {
      const off = new OffscreenCanvas(4, 4);
      const gl = off.getContext("webgl2") as WebGL2RenderingContext | null;
      if (gl) {
        hasMainThreadOffscreenWebGL2 = true;
        mainThreadMaxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        mainThreadWebGL2Renderer = String(
          gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "",
        );
      }
    } catch {
      // Headless / unsupported OffscreenCanvas WebGL2
    }
  }

  return {
    userAgent,
    hasWorker,
    hasOffscreenCanvas,
    hasTransferControlToOffscreen,
    hasMainThreadOffscreenWebGL2,
    mainThreadWebGL2Renderer,
    mainThreadMaxTextureSize,
  };
}
