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
