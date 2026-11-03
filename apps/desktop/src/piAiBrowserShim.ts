// Browser build of `@earendil-works/pi-ai` (esbuild and Vitest alias the package to this file).
//
// `pi-agent-core` runs in the webview, but pi-ai's root entry also loads every provider SDK and
// reads process env. This module re-exports only what the agent loop and Keystave use, from the
// package's public `./utils/*` subpaths and the plain-data model catalog. The paths are relative
// because the alias would also capture `@earendil-works/pi-ai/<subpath>` imports.
import { Type } from "typebox";
import { MODELS } from "../node_modules/@earendil-works/pi-ai/dist/models.generated.js";

export { Type };
export {
  AssistantMessageEventStream,
  EventStream,
  createAssistantMessageEventStream,
} from "../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js";
export { parseStreamingJson } from "../node_modules/@earendil-works/pi-ai/dist/utils/json-parse.js";
export {
  createInitialSystemMessage,
  getCurrentSystemMessage,
  getCurrentSystemPrompt,
  getCurrentTools,
  getToolStateChanges,
  normalizeContext,
  toToolDeclaration,
} from "../node_modules/@earendil-works/pi-ai/dist/utils/transcript.js";
export {
  validateToolArguments,
  validateToolCall,
} from "../node_modules/@earendil-works/pi-ai/dist/utils/validation.js";

type CatalogRecord = { id?: string; name?: string; provider?: string; reasoning?: boolean; contextWindow?: number };
const CATALOG = MODELS as unknown as Record<string, Record<string, CatalogRecord>>;

export function getProviders(): string[] {
  return Object.keys(CATALOG);
}

export function getModels(provider: string): CatalogRecord[] {
  return Object.values(CATALOG[provider] ?? {});
}

export function getModel(provider: string, modelId: string): CatalogRecord | undefined {
  return CATALOG[provider]?.[modelId];
}

export interface CatalogModelEntry {
  id: string;
  name: string;
  provider: string;
  reasoning: boolean;
  contextWindow: number;
}

/**
 * Resolves curated model catalog entries from pi-ai's bundled registry (`models.dev`, the same
 * model registry used by `yetone/magpie`) for a given Keystave provider preset.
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
      : normalized === "openai"
        ? ["openai"]
        : normalized === "deepseek"
          ? ["deepseek"]
          : normalized === "openrouter"
            ? ["openrouter"]
            : ["openai", "deepseek", "anthropic", "google", "moonshotai", "zai", "minimax", "xai"];

  const out: CatalogModelEntry[] = [];
  const seen = new Set<string>();
  for (const prov of catalogProviders) {
    try {
      const list = getModels(prov);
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
