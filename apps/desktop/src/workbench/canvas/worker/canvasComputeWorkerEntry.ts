// Web Worker entry point (`dist/canvas-compute-worker.js`) for P3 canvas compute offload (`T3.1`–`T3.3`).
import {
  type CanvasComputeWorkerRequest,
  handleCanvasComputeWorkerRequest,
} from "./canvasComputeCore.ts";

interface DedicatedWorkerGlobalLike {
  onmessage: ((event: MessageEvent<CanvasComputeWorkerRequest>) => void) | null;
  postMessage: (message: unknown) => void;
}

const workerScope = globalThis as unknown as DedicatedWorkerGlobalLike;

if (typeof workerScope.postMessage === "function" && typeof document === "undefined") {
  workerScope.onmessage = (event: MessageEvent<CanvasComputeWorkerRequest>) => {
    const req = event.data;
    if (!req || typeof req.type !== "string" || typeof req.requestId !== "number") {
      return;
    }
    void handleCanvasComputeWorkerRequest(req).then((response) => {
      workerScope.postMessage(response);
    });
  };
}
