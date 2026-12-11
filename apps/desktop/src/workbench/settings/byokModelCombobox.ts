// Settings: BYOK model combobox option resolution & store-backed open/close control.
// Rendered declaratively inside `<SettingsByokIsland />`.
import { getCatalogModelsForProvider } from "../../piAiBrowserShim.ts";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { wb } from "../core/state.ts";
import type { ByokCatalogModel, ByokProjectPolicyId, ByokScopeViewId, LangCode } from "../core/types.ts";
import {
  buildByokModelOptions,
  byokCatalogKey,
  byokDraftKey,
  filterByokModelOptions,
  type ByokModelOption,
} from "./byokModel.ts";
import { byokSettingsStore } from "./byokSettingsStore.ts";

/** Rendering every OpenRouter model at once is slow and useless; the query narrows the rest. */
export const MAX_RENDERED_BYOK_OPTIONS = 150;
export const BYOK_COMBOBOX_PORTAL_ID = "byok-model-combobox-portal";

export interface ResolvedByokComboboxData {
  all: ByokModelOption[];
  items: ByokModelOption[];
  hasCustomCandidate: boolean;
  query: string;
  sourceLabel: string;
}

export function resolveByokComboboxData(params: {
  provider: PiProviderKind;
  baseUrl: string;
  scopeTab: ByokScopeViewId;
  projectPolicy: ByokProjectPolicyId;
  addedModels: readonly string[];
  query: string;
  lang: LangCode;
}): ResolvedByokComboboxData {
  const scope = params.scopeTab === "project" && params.projectPolicy === "custom" ? "project" : "global";
  const live =
    wb.byokRemoteModels?.key === byokDraftKey(scope, params.provider, params.baseUrl)
      ? wb.byokRemoteModels.models
      : null;
  const catalog =
    wb.byokCatalog?.key === byokCatalogKey(params.provider, params.baseUrl) ? wb.byokCatalog.models : null;
  const bundled: ByokCatalogModel[] = getCatalogModelsForProvider(params.provider).map((m) => ({
    id: m.id,
    name: m.name,
    reasoning: m.reasoning,
    context: m.contextWindow,
  }));
  const all = buildByokModelOptions({ live, catalog, bundled, added: params.addedModels });
  const query = params.query.trim();
  const filtered = filterByokModelOptions(all, query).slice(0, MAX_RENDERED_BYOK_OPTIONS);
  const exact = all.some((o) => o.id === query);
  const hasCustomCandidate = Boolean(query && !exact);
  const items = hasCustomCandidate
    ? [{ id: query, name: query, reasoning: false, context: 0, source: "provider" as const, added: false }, ...filtered]
    : filtered;
  return {
    all,
    items,
    hasCustomCandidate,
    query,
    sourceLabel: formatByokComboboxSourceLabel(all, params.lang),
  };
}

export function formatByokComboboxSourceLabel(options: readonly ByokModelOption[], lang: LangCode): string {
  const zh = lang === "zh";
  const source = options[0]?.source;
  if (source === "provider") return zh ? `服务商接口（${options.length} 个模型）` : `Provider (${options.length} models)`;
  if (source === "models.dev") {
    const name = wb.byokCatalog?.providerName ?? "";
    return name ? `models.dev / ${name} (${options.length})` : `models.dev (${options.length})`;
  }
  return zh ? "内置常用模型" : "Bundled catalog";
}

export function openByokModelCombobox(query = ""): void {
  byokSettingsStore.setState({ comboboxOpen: true, comboboxQuery: query });
}

export function closeByokModelCombobox(): void {
  if (!byokSettingsStore.getState().comboboxOpen) return;
  byokSettingsStore.setState({ comboboxOpen: false });
}
