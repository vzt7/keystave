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
import {
  getModel,
  getModels,
  getProviders,
} from "../node_modules/@mariozechner/pi-ai/dist/models.js";

export {
  Type,
  EventStream,
  AssistantMessageEventStream,
  createAssistantMessageEventStream,
  validateToolArguments,
  validateToolCall,
  getModel,
  getModels,
  getProviders,
};

export interface CatalogModelEntry {
  id: string;
  name: string;
  provider: string;
  reasoning: boolean;
  contextWindow: number;
}

/**
 * Resolves curated model catalog entries powered by `@mariozechner/pi-ai` (`models.dev`,
 * the same model registry used by `yetone/magpie`) for a given Keystone provider preset.
 */
export function getCatalogModelsForProvider(providerPreset: string): CatalogModelEntry[] {
  const normalized = (providerPreset || "").toLowerCase();
  if (normalized === "ollama") {
    return [
      { id: "qwen2.5:14b", name: "Qwen 2.5 14B (Ollama Local)", provider: "ollama", reasoning: false, contextWindow: 128000 },
      { id: "qwen2.5:7b", name: "Qwen 2.5 7B (Ollama Local)", provider: "ollama", reasoning: false, contextWindow: 128000 },
      { id: "qwen3:14b", name: "Qwen 3 14B (Ollama Local)", provider: "ollama", reasoning: true, contextWindow: 128000 },
      { id: "deepseek-r1:14b", name: "DeepSeek R1 14B (Ollama Local)", provider: "ollama", reasoning: true, contextWindow: 128000 },
      { id: "llama3.3:70b", name: "Llama 3.3 70B (Ollama Local)", provider: "ollama", reasoning: false, contextWindow: 128000 },
    ];
  }

  const catalogProviders: string[] =
    normalized === "anthropic"
      ? ["anthropic"]
      : normalized === "deepseek"
        ? ["deepseek"]
        : normalized === "openrouter"
          ? ["openrouter"]
          : normalized === "magpie"
            ? ["anthropic", "openai", "deepseek", "google", "moonshotai", "zai", "minimax"]
            : ["openai", "deepseek", "google", "moonshotai", "zai", "minimax", "xai"];

  const out: CatalogModelEntry[] = [];
  const seen = new Set<string>();
  for (const prov of catalogProviders) {
    try {
      const list = (getModels as (p: any) => any[])(prov) ?? [];
      for (const m of list.slice(-8).reverse()) {
        if (!m?.id || seen.has(m.id)) continue;
        seen.add(m.id);
        out.push({
          id: String(m.id),
          name: String(m.name || m.id),
          provider: String(m.provider || prov),
          reasoning: Boolean(m.reasoning),
          contextWindow: Number(m.contextWindow || 128000),
        });
      }
    } catch {
      // ignore unknown provider key
    }
  }
  return out;
}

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
