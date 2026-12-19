// Host-side BYOK relay adapter (`byok_proxy_stream` + `byok_proxy_cancel`).
//
// `byok_proxy_stream` returns immediately after validating the request and spawning the host
// worker, so the underlying `ipc://` fetch never lingers past WebView timeouts (PIT-48). All SSE
// chunks and the terminal `done` / `error` outcome arrive in order over `Channel<RelayEvent>`.
import type { PiLlmApi, PiLlmStreamOutcome, PiRelayScope } from "../../piAgentRuntime.ts";
import type { TauriChannel } from "../core/ipc.ts";

export type RelayEvent =
  | { kind: "data"; data: string }
  | { kind: "done"; outcome: PiLlmStreamOutcome }
  | { kind: "error"; message: string };

export type RelayInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
export type RelayChannelCtor = new <T>() => TauriChannel<T>;

/**
 * Streams a BYOK request through the host relay (`byok_proxy_stream`). The command itself resolves
 * as soon as the host accepts the request; SSE chunks and the final `done` / `error` event arrive
 * in order over `onEvent`. Aborting cancels the host stream and rejects with `AbortError`.
 */
export function createTauriRelayLlmStream(
  invoke: RelayInvoke,
  RelayChannel: RelayChannelCtor,
  generateId: () => string = () => `llm-${crypto.randomUUID()}`,
) {
  return function relayLlmStream(
    api: PiLlmApi,
    body: unknown,
    onData: (data: string) => void,
    signal: AbortSignal | undefined,
    scope: PiRelayScope,
  ): Promise<PiLlmStreamOutcome> {
    const requestId = generateId();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      let settled = false;
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        finish();
      };
      const cancelHostStream = () => {
        void invoke("byok_proxy_cancel", { requestId }).catch(() => undefined);
      };
      const onAbort = () => {
        cancelHostStream();
        settle(() => reject(new DOMException("Aborted", "AbortError")));
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const channel = new RelayChannel<RelayEvent>();
      channel.onmessage = (ev) => {
        if (settled) return;
        if (ev.kind === "data") {
          onData(ev.data);
        } else if (ev.kind === "done") {
          settle(() => resolve(ev.outcome));
        } else if (ev.kind === "error") {
          settle(() => reject(new Error(ev.message)));
        }
      };

      invoke("byok_proxy_stream", { api, body, scope, requestId, onEvent: channel }).catch((err) => {
        if (settled) return;
        cancelHostStream();
        settle(() => reject(err instanceof Error ? err : new Error(String(err))));
      });
    });
  };
}
