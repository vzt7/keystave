// Bundled Official Semantic Recall plugin (`ext.semantic-recall`, Route 3).
// Registers the `recall.seedProvider` slot (dormant until `onRecall`, disabled by default) and
// delegates vector embedding + `.keystave/vectors.sqlite` similarity search to the lock-free
// Rust host IPC path so API keys never enter the WebView and external MCP shares the same index.
import {
  type KeystavePluginDefinition,
  type RecallSeedCandidate,
  defineKeystavePlugin,
} from "./pluginContracts.ts";

export const SEMANTIC_RECALL_PLUGIN_ID = "ext.semantic-recall";
export const SEMANTIC_SOURCE_INDEX_CONSENT_KEY = "indexSourcesConsent";
export const SEMANTIC_DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const SEMANTIC_DEFAULT_OLLAMA_MODEL = "bge-m3";
export const SEMANTIC_DEFAULT_OPENAI_URL = "https://api.openai.com/v1";
export const SEMANTIC_DEFAULT_OPENAI_MODEL = "text-embedding-3-small";
export const SEMANTIC_DEFAULT_MIN_SCORE = 0.48;

/**
 * Mirror of `crates/keystave-core/src/semantic/profile.rs::recommended_min_score_for_model`.
 * Provides a calibrated cosine similarity floor per model family when the user has not
 * manually tuned `minScore`.
 */
export function recommendedMinScoreForModel(model: string): number {
  const lower = model.trim().toLowerCase();
  const afterSlash = lower.split("/").pop() ?? lower;
  const base = afterSlash.split(":")[0] ?? afterSlash;
  if (base === "bge-m3" || base.startsWith("bge-m3-") || base.startsWith("bge-m3_")) {
    return SEMANTIC_DEFAULT_MIN_SCORE;
  }
  if (base.startsWith("text-embedding-3-")) {
    return 0.3;
  }
  if (base === "text-embedding-ada-002") {
    return 0.72;
  }
  if (base.startsWith("qwen3-embedding")) {
    return 0.4;
  }
  if (base.includes("e5-") && base.includes("instruct")) {
    return 0.55;
  }
  if (
    base.startsWith("multilingual-e5-") ||
    base.startsWith("e5-small") ||
    base.startsWith("e5-base") ||
    base.startsWith("e5-large")
  ) {
    return 0.72;
  }
  if (base.startsWith("nomic-embed-text")) {
    return SEMANTIC_DEFAULT_MIN_SCORE;
  }
  if (
    base === "bge-small" ||
    base === "bge-base" ||
    base === "bge-large" ||
    base.startsWith("bge-small-") ||
    base.startsWith("bge-base-") ||
    base.startsWith("bge-large-")
  ) {
    return SEMANTIC_DEFAULT_MIN_SCORE;
  }
  if (base.startsWith("mxbai-embed")) {
    return SEMANTIC_DEFAULT_MIN_SCORE;
  }
  if (base.startsWith("snowflake-arctic-embed")) {
    return 0.45;
  }
  if (base.startsWith("embeddinggemma") || base.startsWith("embedding-gemma")) {
    return 0.4;
  }
  if (
    base === "all-minilm" ||
    base.startsWith("all-minilm-") ||
    base.includes("multilingual-minilm")
  ) {
    return 0.42;
  }
  return SEMANTIC_DEFAULT_MIN_SCORE;
}

export interface SemanticRecallPluginSettings {
  provider: "ollama" | "openai_compat";
  baseUrl: string;
  model: string;
  reuseByokKey: boolean;
  apiKeyEnv: string;
  topK: number;
  minScore: number;
  autoIndex: boolean;
  indexSources: boolean;
}

export interface SemanticSeedsHostRequest {
  branch_id: string;
  query?: string;
  queries?: string[];
  case_ids?: string[];
  tags?: string[];
  classes?: string[];
  maturity?: string[];
  as_of_time?: string;
  hop_depth?: number;
  include_principles?: boolean;
  include_folded?: boolean;
  limit: number;
  settings_override: {
    enabled: boolean;
    provider: "ollama" | "openai_compat";
    base_url: string;
    model: string;
    reuse_byok_key: boolean;
    api_key_env: string;
    top_k: number;
    min_score: number;
    auto_index: boolean;
    index_sources: boolean;
  };
}

export interface SemanticRecallPluginDeps {
  fetchSeeds?: (req: SemanticSeedsHostRequest) => Promise<RecallSeedCandidate[]>;
}

export function normalizeSemanticRecallSettings(
  raw: Partial<Record<keyof SemanticRecallPluginSettings, unknown>>,
): SemanticRecallPluginSettings {
  const provider: "ollama" | "openai_compat" =
    raw.provider === "openai_compat" ? "openai_compat" : "ollama";
  const defaultUrl =
    provider === "ollama" ? SEMANTIC_DEFAULT_OLLAMA_URL : SEMANTIC_DEFAULT_OPENAI_URL;
  const defaultModel =
    provider === "ollama" ? SEMANTIC_DEFAULT_OLLAMA_MODEL : SEMANTIC_DEFAULT_OPENAI_MODEL;
  const baseUrl =
    typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? raw.baseUrl.trim() : defaultUrl;
  const model =
    typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : defaultModel;
  const reuseByokKey = raw.reuseByokKey === undefined ? true : Boolean(raw.reuseByokKey);
  const apiKeyEnv = typeof raw.apiKeyEnv === "string" ? raw.apiKeyEnv.trim() : "";
  const rawTopK = Number(raw.topK);
  const topK = Number.isFinite(rawTopK) ? Math.max(1, Math.min(32, Math.round(rawTopK))) : 12;
  const hasExplicitMinScore =
    raw.minScore !== undefined && raw.minScore !== null && raw.minScore !== "";
  const rawMinScore = hasExplicitMinScore ? Number(raw.minScore) : Number.NaN;
  const minScore = Number.isFinite(rawMinScore)
    ? Math.max(0.2, Math.min(0.9, Math.round(rawMinScore * 100) / 100))
    : recommendedMinScoreForModel(model);
  const autoIndex = raw.autoIndex === undefined ? true : Boolean(raw.autoIndex);
  const indexSources = raw.indexSources === undefined ? false : Boolean(raw.indexSources);
  return {
    provider,
    baseUrl,
    model,
    reuseByokKey,
    apiKeyEnv,
    topK,
    minScore,
    autoIndex,
    indexSources,
  };
}

export function toSemanticSettingsOverride(
  settings: SemanticRecallPluginSettings,
  enabled: boolean,
): SemanticSeedsHostRequest["settings_override"] {
  return {
    enabled,
    provider: settings.provider,
    base_url: settings.baseUrl,
    model: settings.model,
    reuse_byok_key: settings.reuseByokKey,
    api_key_env: settings.apiKeyEnv,
    top_k: settings.topK,
    min_score: settings.minScore,
    auto_index: settings.autoIndex,
    index_sources: settings.indexSources,
  };
}

export function createSemanticRecallExtensionPlugin(
  deps?: SemanticRecallPluginDeps,
): KeystavePluginDefinition {
  return defineKeystavePlugin({
    manifest: {
      id: SEMANTIC_RECALL_PLUGIN_ID,
      name: { zh: "语义向量召回", en: "Semantic Recall" },
      version: "0.1.0",
      description: {
        zh: "基于本地 Ollama 或 OpenAI 兼容 Embedding 接口计算节点向量并缓存到 .keystave/vectors.sqlite。可按项目选择把 sources/ 自由笔记切成独立 chunk 索引并返回文件路径与行号引用。",
        en: "Computes node embeddings via local Ollama or OpenAI-compatible /v1/embeddings into .keystave/vectors.sqlite. Projects can opt into a separate sources/ chunk index with file and line citations.",
      },
      author: "Keystave",
      trustTier: "official",
      defaultEnabled: false,
      slots: ["recall.seedProvider"],
      activationEvents: ["onRecall"],
      settingsSchema: [
        {
          key: "provider",
          label: { zh: "向量后端", en: "Provider" },
          type: "select",
          default: "ollama",
          options: [
            { value: "ollama", label: { zh: "Ollama（本地离线）", en: "Ollama (Local Offline)" } },
            {
              value: "openai_compat",
              label: { zh: "OpenAI 兼容 API（BYOK）", en: "OpenAI-Compatible API (BYOK)" },
            },
          ],
        },
        {
          key: "baseUrl",
          label: { zh: "接口地址", en: "Base URL" },
          type: "string",
          default: SEMANTIC_DEFAULT_OLLAMA_URL,
          placeholder: {
            zh: "http://127.0.0.1:11434 或 https://api.openai.com/v1",
            en: "http://127.0.0.1:11434 or https://api.openai.com/v1",
          },
        },
        {
          key: "model",
          label: { zh: "向量模型", en: "Embedding Model" },
          type: "string",
          default: SEMANTIC_DEFAULT_OLLAMA_MODEL,
          placeholder: {
            zh: "bge-m3 / qwen3-embedding:0.6b / text-embedding-3-small",
            en: "bge-m3 / qwen3-embedding:0.6b / text-embedding-3-small",
          },
        },
        {
          key: "reuseByokKey",
          label: { zh: "复用 BYOK 密钥", en: "Reuse BYOK Key" },
          type: "boolean",
          default: true,
        },
        {
          key: "apiKeyEnv",
          label: { zh: "密钥环境变量", en: "API Key Env Var" },
          type: "string",
          default: "",
          placeholder: { zh: "如 OPENAI_API_KEY", en: "e.g. OPENAI_API_KEY" },
        },
        {
          key: "topK",
          label: { zh: "召回种子上限", en: "Top-K Seeds" },
          type: "number",
          default: 12,
          min: 1,
          max: 32,
          step: 1,
        },
        {
          key: "minScore",
          label: { zh: "最低相似度", en: "Min Score" },
          type: "number",
          default: 0.48,
          min: 0.2,
          max: 0.9,
          step: 0.02,
        },
        {
          key: "autoIndex",
          label: { zh: "写入时自动增量索引", en: "Auto Incremental Index" },
          type: "boolean",
          default: true,
        },
        {
          key: "indexSources",
          label: { zh: "索引 sources 自由笔记", en: "Index sources notes" },
          type: "boolean",
          default: false,
        },
      ],
    },
    activate(ctx) {
      const readSettings = (): SemanticRecallPluginSettings =>
        normalizeSemanticRecallSettings({
          provider: ctx.settings.get<string>("provider", "ollama"),
          baseUrl: ctx.settings.get<string>("baseUrl", SEMANTIC_DEFAULT_OLLAMA_URL),
          model: ctx.settings.get<string>("model", SEMANTIC_DEFAULT_OLLAMA_MODEL),
          reuseByokKey: ctx.settings.get<boolean>("reuseByokKey", true),
          apiKeyEnv: ctx.settings.get<string>("apiKeyEnv", ""),
          topK: ctx.settings.get<number>("topK", 12),
          minScore: ctx.settings.get<number | undefined>("minScore", undefined),
          autoIndex: ctx.settings.get<boolean>("autoIndex", true),
          indexSources:
            Boolean(ctx.settings.get<boolean>("indexSources", false, { scope: "project" })) &&
            Boolean(
              ctx.settings.get<Record<string, unknown>>(
                SEMANTIC_SOURCE_INDEX_CONSENT_KEY,
                {},
                { scope: "global" },
              )?.[ctx.getSnapshot()?.active_project_root ?? ""] === true,
            ),
        });

      ctx.registerRecallSeedProvider({
        id: SEMANTIC_RECALL_PLUGIN_ID,
        label: { zh: "语义向量召回", en: "Semantic Recall" },
        // Strictly above Rust's combined 2200ms recall deadline so HTTP timeouts settle cleanly
        // without needlessly tripping the plugin circuit breaker.
        timeoutMs: 3000,
        findSeeds: async (queryCtx) => {
          if (!deps?.fetchSeeds) return [];
          const hasQuery = Boolean(
            (queryCtx.query && queryCtx.query.trim()) ||
              (queryCtx.queries && queryCtx.queries.some((q) => q.trim().length > 0)),
          );
          if (!hasQuery) return [];
          const settings = readSettings();
          return deps.fetchSeeds({
            branch_id: queryCtx.branchId || "main",
            query: queryCtx.query,
            queries: queryCtx.queries,
            ...(queryCtx.caseIds.length > 0 ? { case_ids: queryCtx.caseIds } : {}),
            ...(queryCtx.tags.length > 0 ? { tags: queryCtx.tags } : {}),
            ...(queryCtx.classes && queryCtx.classes.length > 0
              ? { classes: queryCtx.classes }
              : {}),
            ...(queryCtx.maturity && queryCtx.maturity.length > 0
              ? { maturity: queryCtx.maturity }
              : {}),
            ...(queryCtx.asOfTime ? { as_of_time: queryCtx.asOfTime } : {}),
            ...(queryCtx.hopDepth !== undefined ? { hop_depth: queryCtx.hopDepth } : {}),
            ...(queryCtx.includePrinciples !== undefined
              ? { include_principles: queryCtx.includePrinciples }
              : {}),
            ...(queryCtx.includeFolded !== undefined
              ? { include_folded: queryCtx.includeFolded }
              : {}),
            limit: Math.min(queryCtx.limit || settings.topK, settings.topK),
            settings_override: toSemanticSettingsOverride(settings, true),
          });
        },
      });
    },
  });
}
