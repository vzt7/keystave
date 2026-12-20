import {
  SEMANTIC_RECALL_PLUGIN_ID,
  SEMANTIC_SOURCE_INDEX_CONSENT_KEY,
} from "../../plugins/semanticRecallPlugin.ts";
import type { KeystavePluginHost } from "../../pluginSystem.ts";

/** Reads the host-only consent marker. Project plugin state is intentionally never consulted. */
export function hasSemanticSourceIndexConsent(
  host: KeystavePluginHost | null,
  projectRoot: string | null | undefined,
): boolean {
  const root = projectRoot?.trim();
  if (!host || !root) return false;
  const raw = host.getPluginSetting<Record<string, unknown>>(
    SEMANTIC_RECALL_PLUGIN_ID,
    SEMANTIC_SOURCE_INDEX_CONSENT_KEY,
    {},
    { scope: "global" },
  );
  return Boolean(raw && typeof raw === "object" && !Array.isArray(raw) && raw[root] === true);
}

/** Records consent in global host plugin state before a project opt-in is persisted. */
export async function grantSemanticSourceIndexConsent(
  host: KeystavePluginHost | null,
  projectRoot: string | null | undefined,
): Promise<boolean> {
  const root = projectRoot?.trim();
  if (!host || !root) return false;
  if (typeof host.mergeSemanticSourceIndexConsent === "function") {
    return host.mergeSemanticSourceIndexConsent(root);
  }
  const raw = host.getPluginSetting<Record<string, unknown>>(
    SEMANTIC_RECALL_PLUGIN_ID,
    SEMANTIC_SOURCE_INDEX_CONSENT_KEY,
    {},
    { scope: "global" },
  );
  const current = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  host.setPluginSetting(
    SEMANTIC_RECALL_PLUGIN_ID,
    SEMANTIC_SOURCE_INDEX_CONSENT_KEY,
    { ...current, [root]: true },
    { scope: "global" },
  );
  return true;
}
