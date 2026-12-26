// Bundled Official Semantic Recall plugin (`ext.semantic-recall`, Route 3).
// Registers the `recall.seedProvider` slot (dormant until `onRecall`, disabled by default) and
// delegates vector embedding + `.keystave/vectors.sqlite` similarity search to the lock-free
// Rust host IPC path so API keys never enter the WebView and external MCP shares the same index.
import {
  type KeystavePluginDefinition,
  type PluginSettingsBridge,
  type RecallSeedCandidate,
  defineKeystavePlugin,
} from "./pluginContracts.ts";

export const SEMANTIC_RECALL_PLUGIN_ID = "ext.semantic-recall";
export const SEMANTIC_BUILTIN_MODEL = "multilingual-e5-small";
export const SEMANTIC_DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const SEMANTIC_DEFAULT_OLLAMA_MODEL = "bge-m3";
export const SEMANTIC_DEFAULT_OPENAI_URL = "https://api.openai.com/v1";
export const SEMANTIC_DEFAULT_OPENAI_MODEL = "text-embedding-3-small";

export type SemanticProvider = "builtin" | "ollama" | "openai_compat";

export function semanticSourceIndexKeys(builtin: boolean) {
  return builtin
    ? { toggle: "indexLocalSources", consent: "indexSourcesLocalConsent" } as const
    : { toggle: "indexSources", consent: "indexSourcesConsent" } as const;
}

export interface SemanticRecallPluginSettings {
  provider: SemanticProvider;
  baseUrl: string;
  model: string;
  reuseByokKey: boolean;
  apiKeyEnv: string;
  topK: number;
  // null leaves calibration to the Rust model profile shared by Chat and MCP.
  minScore: number | null;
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
    provider: SemanticProvider;
    base_url: string;
    model: string;
    reuse_byok_key: boolean;
    api_key_env: string;
    top_k: number;
    min_score?: number;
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
  // Older installations could configure Ollama without persisting the provider field.
  const savedUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const savedModel = typeof raw.model === "string" ? raw.model.trim() : "";
  const selected = typeof raw.provider === "string" ? raw.provider.trim().toLowerCase() : null;
  const legacyOllama = selected === null && (savedUrl || savedModel);
  const provider = selected === "openai_compat" || selected === "openai-compat" || selected === "openai"
    ? "openai_compat"
    : selected === "ollama" || legacyOllama ? "ollama" : "builtin";
  const builtin = provider === "builtin";
  const defaultUrl =
    provider === "ollama" ? SEMANTIC_DEFAULT_OLLAMA_URL : SEMANTIC_DEFAULT_OPENAI_URL;
  const defaultModel =
    provider === "ollama" ? SEMANTIC_DEFAULT_OLLAMA_MODEL : SEMANTIC_DEFAULT_OPENAI_MODEL;
  const baseUrl = builtin ? "" : savedUrl || defaultUrl;
  const model = builtin ? SEMANTIC_BUILTIN_MODEL : savedModel || defaultModel;
  const reuseByokKey = !builtin && (raw.reuseByokKey === undefined || raw.reuseByokKey === true);
  const apiKeyEnv = !builtin && typeof raw.apiKeyEnv === "string" ? raw.apiKeyEnv.trim() : "";
  const rawTopK = Number(raw.topK);
  const topK = Number.isFinite(rawTopK) ? Math.max(1, Math.min(32, Math.round(rawTopK))) : 12;
  const minScore =
    typeof raw.minScore === "number" && Number.isFinite(raw.minScore)
      ? Math.max(0.2, Math.min(0.9, raw.minScore))
      : null;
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

/** Keep the panel, Chat and Rust on the same trusted settings scopes. */
export function readSemanticRecallSettings(
  get: PluginSettingsBridge["get"],
  projectRoot?: string | null,
): SemanticRecallPluginSettings {
  const global = { scope: "global" } as const;
  const settings = normalizeSemanticRecallSettings({
    provider: get("provider", null, global),
    baseUrl: get("baseUrl", get("base_url", null, global), global),
    model: get("model", null, global),
    reuseByokKey: get("reuseByokKey", true, global),
    apiKeyEnv: get("apiKeyEnv", "", global),
    topK: get("topK", 12),
    minScore: get("minScore", null),
    autoIndex: get("autoIndex", true, global),
  });
  const keys = semanticSourceIndexKeys(settings.provider === "builtin");
  const consent = get<Record<string, unknown>>(keys.consent, {}, global);
  settings.indexSources = !!projectRoot && consent?.[projectRoot] === true &&
    get<boolean>(keys.toggle, false, { scope: "project" }) === true;
  return settings;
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
    ...(settings.minScore === null ? {} : { min_score: settings.minScore }),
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
        zh: "让 Chat 和 MCP 按语义查找节点和笔记。默认在本机使用内置 E5，按需版首次使用从 Hugging Face 下载约 129 MiB。也可选择 Ollama 或 OpenAI 兼容接口。",
        en: "Find related nodes and notes in Chat and MCP. Built-in E5 runs locally by default. The on-demand edition downloads about 129 MiB from Hugging Face on first use. Ollama and OpenAI-compatible endpoints are also supported.",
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
          default: "builtin",
          options: [
            { value: "builtin", label: { zh: "内置 E5（本机）", en: "Built-in E5 (local)" } },
            { value: "ollama", label: { zh: "Ollama", en: "Ollama" } },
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
          default: "",
          placeholder: {
            zh: "http://127.0.0.1:11434 或 https://api.openai.com/v1",
            en: "http://127.0.0.1:11434 or https://api.openai.com/v1",
          },
        },
        {
          key: "model",
          label: { zh: "向量模型", en: "Embedding Model" },
          type: "string",
          default: "",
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
          label: { zh: "最低相似度（留空自动）", en: "Min Score (blank for auto)" },
          type: "number",
          default: "",
          placeholder: { zh: "自动", en: "Auto" },
          min: 0.2,
          max: 0.9,
          step: 0.01,
        },
        {
          key: "autoIndex",
          label: { zh: "写入时自动增量索引", en: "Auto Incremental Index" },
          type: "boolean",
          default: true,
        },
        {
          key: "indexLocalSources",
          label: { zh: "在本机索引 sources 自由笔记", en: "Index sources notes locally" },
          type: "boolean",
          default: false,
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
          const settings = readSemanticRecallSettings(
            ctx.settings.get,
            ctx.getSnapshot()?.active_project_root,
          );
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
