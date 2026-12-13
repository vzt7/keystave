// Pure model-provider & model-maker brand resolver shared by the chat model selector,
// onboarding presets, and unit tests. Always prioritizes the model maker over gateway/host.
import type { BrandLogoId } from "../ui/brandLogos.generated.ts";

export type ModelProviderBrandId = Extract<
  BrandLogoId,
  | "openai"
  | "anthropic"
  | "deepseek"
  | "openrouter"
  | "ollama"
  | "lmstudio"
  | "gemini"
  | "gemma"
  | "google"
  | "vertex"
  | "qwen"
  | "alibaba"
  | "kimi"
  | "zhipu"
  | "minimax"
  | "xai"
  | "mistral"
  | "groq"
  | "siliconflow"
  | "meta"
  | "azure"
  | "microsoft"
  | "bedrock"
  | "together"
  | "fireworks"
  | "cerebras"
  | "cohere"
  | "perplexity"
  | "huggingface"
  | "nvidia"
  | "doubao"
  | "volcengine"
  | "stepfun"
  | "hunyuan"
  | "spark"
  | "wenxin"
  | "yi"
  | "baichuan"
  | "xiaomi"
  | "cloudflare"
  | "vercel"
  | "github"
  | "vllm"
  | "deepinfra"
  | "novita"
  | "sambanova"
  | "hyperbolic"
  | "internlm"
  | "ling"
  | "ai21"
>;

export interface ResolvedModelProviderBrand {
  id: ModelProviderBrandId;
  label: string;
}

export interface ResolveModelBrandInput {
  model?: string | null;
  baseUrl?: string | null;
  provider?: string | null;
}

const BRAND_LABELS: Record<ModelProviderBrandId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  gemini: "Gemini",
  gemma: "Gemma",
  google: "Google",
  vertex: "Vertex AI",
  qwen: "Qwen",
  alibaba: "Alibaba Cloud",
  kimi: "Kimi",
  zhipu: "Zhipu",
  minimax: "MiniMax",
  xai: "xAI",
  mistral: "Mistral",
  groq: "Groq",
  siliconflow: "SiliconFlow",
  meta: "Meta",
  azure: "Azure AI",
  microsoft: "Microsoft",
  bedrock: "Bedrock",
  together: "Together",
  fireworks: "Fireworks",
  cerebras: "Cerebras",
  cohere: "Cohere",
  perplexity: "Perplexity",
  huggingface: "Hugging Face",
  nvidia: "NVIDIA",
  doubao: "Doubao",
  volcengine: "Volcengine",
  stepfun: "StepFun",
  hunyuan: "Hunyuan",
  spark: "Spark",
  wenxin: "Wenxin",
  yi: "01.AI",
  baichuan: "Baichuan",
  xiaomi: "Xiaomi",
  cloudflare: "Cloudflare",
  vercel: "Vercel",
  github: "GitHub",
  vllm: "vLLM",
  deepinfra: "DeepInfra",
  novita: "Novita",
  sambanova: "SambaNova",
  hyperbolic: "Hyperbolic",
  internlm: "InternLM",
  ling: "Ling",
  ai21: "AI21",
};

/** Ordered leaf model-name patterns; distill/co-branded makers precede base architectures. */
const LEAF_MODEL_RULES: ReadonlyArray<readonly [RegExp, ModelProviderBrandId]> = [
  // DeepSeek precedes Qwen/Llama so `deepseek-r1-distill-qwen-32b` maps to DeepSeek.
  [/^(?:deepseek|r1-distill)(?:$|[-_.:/])/, "deepseek"],
  // NVIDIA Nemotron precedes Llama so `llama-3.1-nemotron-70b` maps to NVIDIA.
  [/(?:^|[-_.:/])nemotron(?:$|[-_.:/])/, "nvidia"],
  [/^claude(?:[0-9]|$|[-_.:/])/, "anthropic"],
  [/^(?:(?:gpt|chatgpt|codex|davinci|text-davinci)(?:[0-9]|$|[-_.:/])|o[1-9](?:$|[-_.:/]))/, "openai"],
  [/^gemini(?:[0-9]|$|[-_.:/])/, "gemini"],
  [/^gemma(?:[0-9]|$|[-_.:/])/, "gemma"],
  [/^(?:qwen|qwq|qvq|wanx|marco-o1)(?:[0-9]|$|[-_.:/])/, "qwen"],
  [/^(?:kimi|moonshot)(?:$|[-_.:/])/, "kimi"],
  [/^(?:glm|chatglm|codegeex|cogview)(?:[0-9]|$|[-_.:/])/, "zhipu"],
  [/^(?:minimax|abab)(?:[0-9]|$|[-_.:/])/, "minimax"],
  [/^grok(?:[0-9]|$|[-_.:/])/, "xai"],
  [/^(?:mistral|mixtral|codestral|pixtral|ministral|devstral|magistral|open-mistral|open-mixtral)(?:[0-9]|$|[-_.:/])/, "mistral"],
  [/^(?:llama|meta-llama|codellama)(?:[0-9]|$|[-_.:/])/, "meta"],
  [/^(?:phi[-_.:0-9]|mai-)/, "microsoft"],
  [/^(?:command|c4ai-command|aya)(?:$|[-_.:/])/, "cohere"],
  [/^(?:sonar|r1-1776)(?:$|[-_.:/])/, "perplexity"],
  [/^doubao(?:$|[-_.:/])/, "doubao"],
  [/^step(?:[0-9]|[-_.](?:[0-9]|r[0-9]|flash|mini|pro))/, "stepfun"],
  [/^hunyuan(?:$|[-_.:/])/, "hunyuan"],
  [/^(?:sparkdesk|spark[-_.]|generalv[0-9])/, "spark"],
  [/^(?:ernie|wenxin)(?:$|[-_.:/])/, "wenxin"],
  [/^yi(?:$|[-_.:])/, "yi"],
  [/^baichuan(?:[0-9]|$|[-_.:/])/, "baichuan"],
  [/^mimo(?:$|[-_.:/])/, "xiaomi"],
  [/^internlm(?:[0-9]|$|[-_.:/])/, "internlm"],
  [/^(?:ling|ring)-(?:lite|plus|flash|mini|1t)/, "ling"],
  [/^(?:jamba|jurassic)(?:$|[-_.:/])/, "ai21"],
  [/^nova-(?:micro|lite|pro|premier|canvas|reel)/, "bedrock"],
];

/** Vendor/namespace prefixes appearing in gateway model IDs (`anthropic/claude-*`, `us.meta.llama*`, etc.). */
const NAMESPACE_BRAND_MAP: Readonly<Record<string, ModelProviderBrandId>> = {
  openai: "openai",
  anthropic: "anthropic",
  claude: "anthropic",
  deepseek: "deepseek",
  "deepseek-ai": "deepseek",
  google: "gemini",
  gemini: "gemini",
  gemma: "gemma",
  qwen: "qwen",
  alibaba: "qwen",
  alibabacloud: "alibaba",
  moonshot: "kimi",
  moonshotai: "kimi",
  kimi: "kimi",
  "z-ai": "zhipu",
  zai: "zhipu",
  zhipu: "zhipu",
  zhipuai: "zhipu",
  thudm: "zhipu",
  minimax: "minimax",
  "x-ai": "xai",
  xai: "xai",
  grok: "xai",
  mistral: "mistral",
  mistralai: "mistral",
  meta: "meta",
  "meta-llama": "meta",
  microsoft: "microsoft",
  cohere: "cohere",
  perplexity: "perplexity",
  nvidia: "nvidia",
  bytedance: "doubao",
  "bytedance-seed": "doubao",
  doubao: "doubao",
  stepfun: "stepfun",
  "stepfun-ai": "stepfun",
  tencent: "hunyuan",
  hunyuan: "hunyuan",
  baidu: "wenxin",
  "01-ai": "yi",
  baichuan: "baichuan",
  "baichuan-inc": "baichuan",
  xiaomi: "xiaomi",
  internlm: "internlm",
  inclusionai: "ling",
  antgroup: "ling",
  "ant-ling": "ling",
  ai21: "ai21",
  amazon: "bedrock",
  aws: "bedrock",
  openrouter: "openrouter",
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);

const HOST_RULES: ReadonlyArray<readonly [RegExp, ModelProviderBrandId]> = [
  [/(?:^|\.)openai\.com$/, "openai"],
  [/(?:^|\.)anthropic\.com$/, "anthropic"],
  [/(?:^|\.)deepseek\.com$/, "deepseek"],
  [/(?:^|\.)openrouter\.ai$/, "openrouter"],
  [/^generativelanguage\.googleapis\.com$/, "gemini"],
  [/(?:^|\.)aiplatform\.googleapis\.com$/, "vertex"],
  [/^dashscope(?:-[a-z0-9]+)?\.aliyuncs\.com$/, "alibaba"],
  [/(?:^|\.)(?:moonshot\.cn|moonshot\.ai|kimi\.com)$/, "kimi"],
  [/(?:^|\.)(?:bigmodel\.cn|z\.ai)$/, "zhipu"],
  [/(?:^|\.)(?:minimax\.chat|minimaxi\.com|minimax\.io)$/, "minimax"],
  [/(?:^|\.)x\.ai$/, "xai"],
  [/(?:^|\.)mistral\.ai$/, "mistral"],
  [/(?:^|\.)groq\.com$/, "groq"],
  [/(?:^|\.)siliconflow\.(?:cn|com)$/, "siliconflow"],
  [/(?:^|\.)(?:openai\.azure\.com|services\.ai\.azure\.com|inference\.ai\.azure\.com)$/, "azure"],
  [/^bedrock-runtime\.[^.]+\.amazonaws\.com$/, "bedrock"],
  [/(?:^|\.)together\.xyz$/, "together"],
  [/(?:^|\.)fireworks\.ai$/, "fireworks"],
  [/(?:^|\.)cerebras\.ai$/, "cerebras"],
  [/(?:^|\.)cohere\.(?:com|ai)$/, "cohere"],
  [/(?:^|\.)perplexity\.ai$/, "perplexity"],
  [/(?:^|\.)huggingface\.co$/, "huggingface"],
  [/(?:^|\.)nvidia\.com$/, "nvidia"],
  [/(?:^|\.)(?:volces\.com|volcengine\.com)$/, "volcengine"],
  [/(?:^|\.)stepfun\.com$/, "stepfun"],
  [/(?:^|\.)hunyuan\.cloud\.tencent\.com$/, "hunyuan"],
  [/(?:^|\.)xf-yun\.com$/, "spark"],
  [/(?:^|\.)baidubce\.com$/, "wenxin"],
  [/(?:^|\.)lingyiwanwu\.com$/, "yi"],
  [/(?:^|\.)baichuan-ai\.com$/, "baichuan"],
  [/(?:^|\.)(?:cloudflare\.com|workers\.dev)$/, "cloudflare"],
  [/(?:^|\.)vercel\.(?:sh|ai)$/, "vercel"],
  [/(?:^|\.)(?:github\.ai|githubcopilot\.com)$/, "github"],
  [/(?:^|\.)deepinfra\.com$/, "deepinfra"],
  [/(?:^|\.)novita\.ai$/, "novita"],
  [/(?:^|\.)sambanova\.ai$/, "sambanova"],
  [/(?:^|\.)hyperbolic\.xyz$/, "hyperbolic"],
  [/(?:^|\.)ai21\.com$/, "ai21"],
  [/(?:^|\.)intern-ai\.org\.cn$/, "internlm"],
];

function stripBedrockRegionAndVendor(segment: string): { vendor?: string; leaf: string } {
  const withoutRegion = segment.replace(/^(?:us|eu|ap|apac|global)\./, "");
  const dotIdx = withoutRegion.indexOf(".");
  if (dotIdx > 0) {
    const maybeVendor = withoutRegion.slice(0, dotIdx);
    if (NAMESPACE_BRAND_MAP[maybeVendor]) {
      return { vendor: maybeVendor, leaf: withoutRegion.slice(dotIdx + 1) };
    }
  }
  return { leaf: withoutRegion };
}

function resolveBrandFromModelId(rawModel: string | null | undefined): ModelProviderBrandId | null {
  const trimmed = (rawModel ?? "").trim().toLowerCase();
  if (!trimmed) return null;

  // Strip gateway transport prefixes like `hf:` or `ollama/` before splitting.
  const withoutScheme = trimmed.replace(/^(?:hf|ollama):/, "");
  const segments = withoutScheme.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  const rawLast = segments[segments.length - 1];
  const { vendor: dotVendor, leaf } = stripBedrockRegionAndVendor(rawLast);
  const cleanLeaf = leaf.replace(/@.*$/, "");

  // 1. Leaf model-family patterns take top priority (so `nvidia/llama-3.1-nemotron-70b` -> NVIDIA,
  //    `deepseek-ai/DeepSeek-R1-Distill-Qwen-32B` -> DeepSeek, `anthropic/claude-sonnet-4` -> Anthropic).
  for (const [pattern, brand] of LEAF_MODEL_RULES) {
    if (pattern.test(cleanLeaf)) {
      return brand;
    }
  }

  // 2. Fall back to vendor namespace segments (e.g. `bytedance/seed-1.6` or `us.anthropic.custom-v1`).
  if (dotVendor && NAMESPACE_BRAND_MAP[dotVendor]) {
    return NAMESPACE_BRAND_MAP[dotVendor];
  }
  for (let i = segments.length - 2; i >= 0; i--) {
    const seg = segments[i].replace(/^@/, "");
    const mapped = NAMESPACE_BRAND_MAP[seg];
    if (mapped) return mapped;
  }

  return null;
}

function parseHostAndPort(baseUrl: string | null | undefined): { host: string; port: string } | null {
  const raw = (baseUrl ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return {
      host: parsed.hostname.toLowerCase(),
      port: parsed.port,
    };
  } catch {
    return null;
  }
}

function resolveBrandFromBaseUrl(baseUrl: string | null | undefined): ModelProviderBrandId | null {
  const parsed = parseHostAndPort(baseUrl);
  if (!parsed) return null;
  const { host, port } = parsed;

  if (LOOPBACK_HOSTS.has(host)) {
    if (port === "11434") return "ollama";
    if (port === "1234") return "lmstudio";
    return null;
  }

  for (const [pattern, brand] of HOST_RULES) {
    if (pattern.test(host)) {
      return brand;
    }
  }

  return null;
}

function resolveBrandFromProvider(provider: string | null | undefined): ModelProviderBrandId | null {
  const norm = (provider ?? "").trim().toLowerCase();
  switch (norm) {
    case "openai":
      return "openai";
    case "anthropic":
      return "anthropic";
    case "deepseek":
      return "deepseek";
    case "openrouter":
      return "openrouter";
    case "ollama":
      return "ollama";
    case "lmstudio":
      return "lmstudio";
    default:
      return null;
  }
}

export function getModelProviderBrandLabel(brandId: ModelProviderBrandId): string {
  return BRAND_LABELS[brandId];
}

/**
 * Resolves the brand logo & label for a configured model endpoint:
 * 1. Model maker from `model` (e.g. `anthropic/claude-sonnet-4` -> Anthropic, `qwen2.5:14b` -> Qwen)
 * 2. Endpoint host/port from `baseUrl` (e.g. `127.0.0.1:11434` -> Ollama, `openrouter.ai` -> OpenRouter)
 * 3. Protocol/provider fallback (`openai` / `anthropic` / legacy preset IDs)
 * Returns `null` when unknown (UI falls back to the generic chip icon).
 */
export function resolveModelProviderBrand(
  input: ResolveModelBrandInput,
): ResolvedModelProviderBrand | null {
  const id =
    resolveBrandFromModelId(input.model) ??
    resolveBrandFromBaseUrl(input.baseUrl) ??
    resolveBrandFromProvider(input.provider);
  if (!id) return null;
  return { id, label: BRAND_LABELS[id] };
}
