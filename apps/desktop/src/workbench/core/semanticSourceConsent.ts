import {
  SEMANTIC_RECALL_PLUGIN_ID,
  normalizeSemanticRecallSettings,
  readSemanticRecallSettings,
  semanticSourceIndexKeys,
} from "../../plugins/semanticRecallPlugin.ts";
import type { KeystavePluginHost } from "../../pluginSystem.ts";

export function readHostSemanticSettings(
  host: KeystavePluginHost | null,
  projectRoot?: string | null,
) {
  if (!host) return normalizeSemanticRecallSettings({});
  return readSemanticRecallSettings(
    (key, fallback, options) =>
      host.getPluginSetting(SEMANTIC_RECALL_PLUGIN_ID, key, fallback, options),
    projectRoot,
  );
}

/** Reads the host-only consent marker. Project plugin state is intentionally never consulted. */
export function hasSemanticSourceIndexConsent(
  host: KeystavePluginHost | null,
  projectRoot: string | null | undefined,
  builtin: boolean,
): boolean {
  const root = projectRoot?.trim();
  if (!host || !root) return false;
  const raw = host.getPluginSetting<Record<string, unknown>>(
    SEMANTIC_RECALL_PLUGIN_ID,
    semanticSourceIndexKeys(builtin).consent,
    {},
    { scope: "global" },
  );
  return Boolean(raw && typeof raw === "object" && !Array.isArray(raw) && raw[root] === true);
}

/** Records consent in global host plugin state before a project opt-in is persisted. */
export async function grantSemanticSourceIndexConsent(
  host: KeystavePluginHost | null,
  projectRoot: string | null | undefined,
  builtin: boolean,
): Promise<boolean> {
  const root = projectRoot?.trim();
  if (!host || !root) return false;
  if (typeof host.mergeSemanticSourceIndexConsent === "function") {
    return host.mergeSemanticSourceIndexConsent(root, builtin);
  }
  const raw = host.getPluginSetting<Record<string, unknown>>(
    SEMANTIC_RECALL_PLUGIN_ID,
    semanticSourceIndexKeys(builtin).consent,
    {},
    { scope: "global" },
  );
  const current = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  host.setPluginSetting(
    SEMANTIC_RECALL_PLUGIN_ID,
    semanticSourceIndexKeys(builtin).consent,
    { ...current, [root]: true },
    { scope: "global" },
  );
  return true;
}
