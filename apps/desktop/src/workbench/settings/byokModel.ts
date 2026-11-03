// Pure BYOK HUD state derived from the snapshot, shared by the settings UI and the tests.
import type { LangCode } from "../core/types.ts";

/** The snapshot fields BYOK readiness depends on (runtime and IPC-client snapshots both fit). */
export interface ByokReadinessInput {
  byok_configured?: boolean;
  effective_config: { enabled?: boolean };
}

/** Whether the built-in model is usable; drives `data-byok-ready` on the agent panel and its triggers. */
export function isByokReady(byok: ByokReadinessInput): boolean {
  return Boolean(byok.byok_configured ?? byok.effective_config.enabled);
}

/** The key fields a snapshot exposes: the host keeps the key, the HUD sees a flag and a masked hint. */
export interface ByokStoredKeyInput {
  api_key_set?: boolean;
  api_key_hint?: string;
}

/** Placeholder for `#settings-byok-apikey-input`: a stored key shows its masked hint, else `fallback`. */
export function resolveByokApiKeyPlaceholder(
  cfg: ByokStoredKeyInput,
  lang: LangCode,
  fallback: string,
): string {
  if (!cfg.api_key_set) return fallback;
  return lang === "zh"
    ? `已保存 ${cfg.api_key_hint ?? ""}（留空保持不变）`
    : `Saved ${cfg.api_key_hint ?? ""} (leave empty to keep)`;
}

/** What the host's `byok_test_connection` command answers. */
export interface ByokConnectionTestResult {
  ok: boolean;
  status: number;
  latency_ms: number;
  message: string;
}

/** `data-state` of `#byok-probe-status`: drives its status dot colour. */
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
          ? `连接成功 · ${model} · ${result.latency_ms} ms`
          : `Connected · ${model} · ${result.latency_ms} ms`,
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
 * list. Models the user picked are never pruned, and the list never ends up empty.
 */
export function reconcileByokModelsWithRemote(
  models: readonly string[],
  activeModel: string,
  remote: readonly string[],
): { models: string[]; activeModel: string } {
  const listed = models.filter((m) => remote.includes(m));
  if (listed.length === 0) {
    const fallback = remote.includes(activeModel) ? activeModel : (remote[0] ?? activeModel);
    return { models: [fallback], activeModel: fallback };
  }
  return { models: listed, activeModel: listed.includes(activeModel) ? activeModel : listed[0] };
}

/** Identifies the endpoint a fetched model list belongs to; a list is stale once this changes. */
export function byokDraftKey(scope: string, provider: string, baseUrl: string): string {
  return `${scope}|${provider}|${baseUrl.trim().replace(/\/+$/, "")}`;
}
