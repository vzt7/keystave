import { Type } from "typebox";
import {
  AssistantMessageEventStream,
  EventStream,
  createAssistantMessageEventStream,
} from "../node_modules/@mariozechner/pi-ai/dist/utils/event-stream.js";
import {
  validateToolArguments,
  validateToolCall,
} from "../node_modules/@mariozechner/pi-ai/dist/utils/validation.js";

export {
  Type,
  EventStream,
  AssistantMessageEventStream,
  createAssistantMessageEventStream,
  validateToolArguments,
  validateToolCall,
};

/**
 * Browser-safe default `streamSimple` implementation for `@mariozechner/pi-agent-core`.
 * `KeystonePiAgentRuntime` supplies its own `streamFn` (supporting live Ollama/OpenAI SSE
 * + deterministic local Bi-Temporal Causal Planner fallback), so this only serves as the
 * fallback if `Agent` is constructed without `streamFn`.
 */
export function streamSimple(model: any): AssistantMessageEventStream {
  const stream = new AssistantMessageEventStream();
  queueMicrotask(() => {
    const msg: any = {
      role: "assistant",
      content: [{ type: "text", text: "" }],
      api: model?.api ?? "keystone-pi",
      provider: model?.provider ?? "keystone",
      model: model?.id ?? "keystone-bitemporal",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    stream.push({ type: "start", partial: msg });
    stream.push({ type: "done", reason: "stop", message: msg });
    stream.end(msg);
  });
  return stream;
}

export function parseStreamingJson<T = Record<string, unknown>>(partialJson: string | undefined): T {
  if (!partialJson || !partialJson.trim()) {
    return {} as T;
  }
  try {
    return JSON.parse(partialJson) as T;
  } catch {
    return {} as T;
  }
}
