// Pure BYOK HUD state derived from the snapshot, shared by the settings UI and the tests.
import type { ByokCatalogModel, LangCode, SecretStorageStatus } from "../core/types.ts";

export type ByokApiKeyMode = "key" | "env";

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Validates an environment variable name for `api_key_env` (empty clears it; rejects raw keys). */
export function isValidByokEnvVarName(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length === 0 || ENV_VAR_NAME_RE.test(trimmed);
}

/** Suggested standard env variable name for a provider preset. */
export function defaultEnvVarForProvider(provider: string): string {
  void provider;
  return "OPENAI_API_KEY";
}

export interface SecretStorageLabel {
  text: string;
  encrypted: boolean;
  envOnly: boolean;
  hasError: boolean;
  tooltip: string;
}

/** Formats how BYOK secrets are protected on this host for the settings footer badge. */
export function formatSecretStorageLabel(
  status: SecretStorageStatus | null | undefined,
  apiKeyMode: ByokApiKeyMode,
  apiKeyEnv: string,
  lang: LangCode,
): SecretStorageLabel {
  const zh = lang === "zh";
  if (apiKeyMode === "env" && apiKeyEnv.trim()) {
    return {
      text: zh ? "仅引用环境变量（不落盘密钥）" : "Env var only (no secret on disk)",
      encrypted: true,
      envOnly: true,
      hasError: false,
      tooltip: zh
        ? `运行时从宿主环境变量 $${apiKeyEnv.trim()} 读取密钥，不会写入磁盘`
        : `Reads secret at runtime from host env $${apiKeyEnv.trim()}; nothing written to disk`,
    };
  }
  if (status?.error?.trim()) {
    const err = status.error.trim();
    return {
      text: zh ? "本机凭据库未解锁或读取失败" : "Local secret store locked or unreadable",
      encrypted: false,
      envOnly: false,
      hasError: true,
      tooltip: err,
    };
  }
  if (!status) {
    return {
      text: zh ? "仅保存在本机" : "Stored locally",
      encrypted: false,
      envOnly: false,
      hasError: false,
      tooltip: zh ? "密钥仅保存在本机宿主进程中" : "Secrets stay host-side on this machine",
    };
  }
  switch (status.backend) {
    case "macos_keychain":
      return {
        text: zh ? "macOS 钥匙串加密存储 (AES-256-GCM)" : "Encrypted via macOS Keychain (AES-256-GCM)",
        encrypted: true,
        envOnly: false,
        hasError: false,
        tooltip: zh
          ? "主密钥由 macOS 钥匙串托管，凭据经 AES-256-GCM 加密保存在 ~/.keystave/secrets.enc"
          : "Master key stored in macOS Keychain; credentials AES-256-GCM encrypted in ~/.keystave/secrets.enc",
      };
    case "windows_dpapi":
      return {
        text: zh ? "Windows DPAPI 加密存储 (AES-256-GCM)" : "Encrypted via Windows DPAPI (AES-256-GCM)",
        encrypted: true,
        envOnly: false,
        hasError: false,
        tooltip: zh
          ? "主密钥由当前 Windows 账户 DPAPI 保护，凭据经 AES-256-GCM 加密保存在 ~/.keystave/secrets.enc"
          : "Master key protected by Windows DPAPI; credentials AES-256-GCM encrypted in ~/.keystave/secrets.enc",
      };
    case "linux_secret_service":
      return {
        text: zh ? "Secret Service 加密存储 (AES-256-GCM)" : "Encrypted via Secret Service (AES-256-GCM)",
        encrypted: true,
        envOnly: false,
        hasError: false,
        tooltip: zh
          ? "主密钥由系统 Secret Service 托管，凭据经 AES-256-GCM 加密保存在 ~/.keystave/secrets.enc"
          : "Master key stored in Linux Secret Service; credentials AES-256-GCM encrypted in ~/.keystave/secrets.enc",
      };
    case "file_0600":
    default: {
      const reason = status.fallback_reason?.trim();
      return {
        text: zh ? "本机独立凭据文件 (0600)" : "Local restricted credentials file (0600)",
        encrypted: false,
        envOnly: false,
        hasError: false,
        tooltip: reason
          ? zh
            ? `与 config.toml 隔离存放在 ~/.keystave/secrets.toml（0600 仅当前用户可读）：${reason}`
            : `Stored separately from config.toml in owner-only 0600 ~/.keystave/secrets.toml (${reason})`
          : zh
            ? "与 config.toml 隔离存放在 ~/.keystave/secrets.toml（0600 仅当前用户可读）"
            : "Stored separately from config.toml in owner-only 0600 ~/.keystave/secrets.toml",
      };
    }
  }
}

/** The snapshot fields BYOK readiness depends on (runtime and IPC-client snapshots both fit). */
export interface ByokReadinessInput {
  byok_configured?: boolean;
  effective_config: { enabled?: boolean };
}

export function isLocalChatEndpoint(provider: string | undefined, baseUrl: string | undefined): boolean {
  const normalized = provider?.trim().toLowerCase();
  if (normalized === "ollama" || normalized === "lmstudio") return true;
  if (normalized !== "openai-compatible" || !baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    return ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/** Whether the built-in model is usable; drives `data-byok-ready` on the agent panel and its triggers. */
export function isByokReady(byok: ByokReadinessInput): boolean {
  return Boolean(byok.byok_configured ?? byok.effective_config.enabled);
}

/** The key fields a snapshot exposes: the host keeps the key, the HUD sees only boolean presence. */
export interface ByokStoredKeyInput {
  api_key_set?: boolean;
  api_key_hint?: string;
}

/** Placeholder for `#settings-byok-apikey-input`: stored keys show a neutral status without revealing key characters. */
export function resolveByokApiKeyPlaceholder(
  cfg: ByokStoredKeyInput,
  lang: LangCode,
  fallback: string,
): string {
  if (!cfg.api_key_set) return fallback;
  return lang === "zh"
    ? "已保存（留空保持不变）"
    : "Saved (leave empty to keep)";
}

/** What the host's `byok_test_connection` command answers. */
export interface ByokConnectionTestResult {
  ok: boolean;
  status: number;
  latency_ms: number;
  message: string;
}

/** `data-state` of `#byok-probe-status`: drives its semantic status colour. */
export type ByokProbeState = "idle" | "pending" | "ok" | "warn" | "error";

export interface ByokProbeStatus {
  state: ByokProbeState;
  text: string;
}

/** Status line after listing models: the count, plus a warning if the active model is unlisted. */
export function describeByokModelList(
  models: readonly string[],
  activeModel: string,
  lang: LangCode,
): ByokProbeStatus {
  if (activeModel && !models.includes(activeModel)) {
    return {
      state: "warn",
      text:
        lang === "zh"
          ? `已获取 ${models.length} 个模型，但当前默认模型 ${activeModel} 不在列表中`
          : `Found ${models.length} models, but the active model ${activeModel} is not among them`,
    };
  }
  return {
    state: "ok",
    text: lang === "zh" ? `已从服务商获取 ${models.length} 个模型` : `Found ${models.length} models`,
  };
}

/** Status line after a connection test of `model`. */
export function describeByokConnectionTest(
  result: ByokConnectionTestResult,
  model: string,
  lang: LangCode,
): ByokProbeStatus {
  if (result.ok) {
    return {
      state: "ok",
      text:
        lang === "zh"
          ? `连接成功：${model}（${result.latency_ms} ms）`
          : `Connected: ${model} (${result.latency_ms} ms)`,
    };
  }
  const detail = result.message ? `: ${result.message}` : "";
  return {
    state: "error",
    text:
      lang === "zh"
        ? `连接失败（HTTP ${result.status}）${detail}`
        : `Connection failed (HTTP ${result.status})${detail}`,
  };
}

/**
 * After switching provider presets, drops the preset's guessed models that the provider does not
 * list. Models the user picked are never pruned. An empty endpoint response keeps an initially
 * empty selection empty instead of manufacturing a model ID.
 */
export function reconcileByokModelsWithRemote(
  models: readonly string[],
  activeModel: string,
  remote: readonly string[],
): { models: string[]; activeModel: string } {
  const live = remote.map((m) => m.trim()).filter(Boolean);
  const listed = models.filter((m) => live.includes(m));
  if (listed.length === 0) {
    const fallback = live.includes(activeModel) ? activeModel : (live[0] ?? activeModel);
    return fallback ? { models: [fallback], activeModel: fallback } : { models: [], activeModel: "" };
  }
  return { models: listed, activeModel: listed.includes(activeModel) ? activeModel : listed[0] };
}

/** Identifies the endpoint a fetched model list belongs to; a list is stale once this changes. */
export function byokDraftKey(scope: string, provider: string, baseUrl: string): string {
  return `${scope}|${provider}|${baseUrl.trim().replace(/\/+$/, "")}`;
}

/** Identifies the provider a models.dev catalog was matched for (it ignores scope and key). */
export function byokCatalogKey(provider: string, baseUrl: string): string {
  return `${provider}|${baseUrl.trim().replace(/\/+$/, "")}`;
}

/** Where a model picker entry came from: the endpoint's own list, models.dev, or the bundled catalog. */
export type ByokModelSource = "provider" | "models.dev" | "bundled";

export interface ByokModelOption {
  id: string;
  name: string;
  reasoning: boolean;
  context: number;
  source: ByokModelSource;
  /** Already in the form's model list. */
  added: boolean;
}

export interface ByokModelOptionsInput {
  /** What the endpoint lists (`byok_list_models`), or `null` before / without a successful fetch. */
  live: readonly string[] | null;
  /** The models.dev entries for this provider, or `null` when none matched / it is not loaded. */
  catalog: readonly ByokCatalogModel[] | null;
  /** The catalog bundled with the app, the last resort. */
  bundled: readonly ByokCatalogModel[];
  added: readonly string[];
}

/**
 * The model picker's entries. The endpoint's own list is authoritative and gets models.dev names
 * and traits where ids match; without it the models.dev catalog is offered, then the bundled one.
 */
export function buildByokModelOptions(input: ByokModelOptionsInput): ByokModelOption[] {
  const added = new Set(input.added);
  const toOption = (m: ByokCatalogModel, source: ByokModelSource): ByokModelOption => ({
    id: m.id,
    name: m.name || m.id,
    reasoning: Boolean(m.reasoning),
    context: m.context || 0,
    source,
    added: added.has(m.id),
  });
  if (input.live) {
    const known = new Map([...input.bundled, ...(input.catalog ?? [])].map((m) => [m.id, m]));
    return input.live.map((id) =>
      toOption(known.get(id) ?? { id, name: id, reasoning: false, context: 0 }, "provider"),
    );
  }
  if (input.catalog && input.catalog.length > 0) {
    return input.catalog.map((m) => toOption(m, "models.dev"));
  }
  return input.bundled.map((m) => toOption(m, "bundled"));
}

/** Case-insensitive match on id or display name; ids that start with the query come first. */
export function filterByokModelOptions(
  options: readonly ByokModelOption[],
  query: string,
): ByokModelOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  const matches = options.filter(
    (o) => o.id.toLowerCase().includes(q) || o.name.toLowerCase().includes(q),
  );
  const startsWith = (o: ByokModelOption) => (o.id.toLowerCase().startsWith(q) ? 0 : 1);
  return matches
    .map((o, index) => ({ o, index }))
    .sort((a, b) => startsWith(a.o) - startsWith(b.o) || a.index - b.index)
    .map(({ o }) => o);
}

/** `1048576` -> `1M`, `128000` -> `128K`, `0` -> `""`. */
export function formatContextWindow(tokens: number): string {
  if (!tokens) return "";
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1000)}K`;
}

/**
 * The status text for a failed host call. A dev host built before a command existed answers
 * "command ... not found" (or the ACL's "not allowed"), which only a host rebuild fixes.
 */
export function describeByokHostError(raw: string, prefix: string, lang: LangCode): string {
  if (/command .* not found|not allowed|unknown command/i.test(raw)) {
    return lang === "zh"
      ? `${prefix}：当前运行的桌面端还没有这个功能，请重新编译并重启（pnpm dev）后再试`
      : `${prefix}: the running desktop host predates this feature; rebuild and restart it (pnpm dev)`;
  }
  return lang === "zh" ? `${prefix}：${raw}` : `${prefix}: ${raw}`;
}
