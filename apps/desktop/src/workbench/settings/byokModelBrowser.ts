import { createStore } from "zustand/vanilla";
import { getCatalogModelsForProvider } from "../../piAiBrowserShim.ts";
import { effortOptions } from "../../reasoningEffort.ts";
import { wb } from "../core/state.ts";
import { buildByokModelOptions, byokCatalogKey, byokDraftKey, filterByokModelOptions, type ByokModelOption } from "./byokModel.ts";
import type { ByokSettingsUiState } from "./byokSettingsStore.ts";
import { resolveModelProviderBrand } from "./modelProviderBrand.ts";

export const HOME_ROWS = 3;
export const PAGE_ROWS = 7;

export interface ModelFilter {
  query: string;
  family: string;
  adjustable: boolean;
  hideAdded: boolean;
  page: number;
}

export const emptyFilter: ModelFilter = {
  query: "", family: "", adjustable: false, hideAdded: false, page: 0,
};

interface BrowserState {
  view: "home" | "connection" | "all" | "add" | "manual";
  from: "home" | "all";
  saved: ModelFilter;
  adding: ModelFilter;
  pending: ReadonlySet<string>;
  manual: string;
  removed: Pick<ByokSettingsUiState, "models" | "activeModel"> | null;
}

// One short-lived browser per mounted form. No results, queries or pending IDs
// follow the user to another project, credential scope or settings session.
export function createModelBrowser() {
  return createStore<BrowserState>(() => ({
    view: "home", from: "home", saved: emptyFilter, adding: emptyFilter,
    pending: new Set(), manual: "", removed: null,
  }));
}
export type ModelBrowser = ReturnType<typeof createModelBrowser>;

export function openAddModels(browser: ModelBrowser, carryQuery = false) {
  const { view, saved } = browser.getState();
  browser.setState({
    view: "add", from: view === "all" ? "all" : "home", removed: null,
    adding: { ...(carryQuery ? saved : emptyFilter), hideAdded: true, page: 0 },
    pending: new Set(),
  });
}

export function backFromModels(browser: ModelBrowser) {
  const { view, from, saved } = browser.getState();
  if (view === "manual") browser.setState({ view: "add", manual: "" });
  else if (view === "add") browser.setState({ view: from, pending: new Set() });
  else browser.setState({ view: "home", saved: { ...saved, page: 0 }, removed: null });
}

export function modelCandidates(
  provider: ByokSettingsUiState["provider"], baseUrl: string,
  scope: ByokSettingsUiState["scopeTab"], models: string[], adding: boolean,
) {
  const remote = wb.byokRemoteModels;
  const live = remote?.key === byokDraftKey(scope, provider, baseUrl) ? remote.models : null;
  const catalog = wb.byokCatalog?.key === byokCatalogKey(provider, baseUrl) ? wb.byokCatalog.models : null;
  const bundled = getCatalogModelsForProvider(provider).map(m => ({
    id: m.id, name: m.name, context: m.contextWindow, reasoning: m.reasoning,
  }));
  const options = buildByokModelOptions({ live: adding ? live : models, catalog, bundled, added: models });
  return { options, fromEndpoint: live !== null };
}

const familyLabels: Record<string, string> = {
  openai: "GPT", zhipu: "GLM", meta: "Llama", xai: "Grok",
};

export function modelFamily(id: string): string {
  const maker = resolveModelProviderBrand({ model: id });
  return maker ? familyLabels[maker.id] ?? maker.label : "";
}

export function filterModels(
  models: readonly ByokModelOption[], filter: ModelFilter, provider: string, baseUrl: string,
) {
  const matching = filterByokModelOptions(models, filter.query);
  return matching.filter(m =>
    (!filter.hideAdded || !m.added) &&
    (!filter.family || modelFamily(m.id) === filter.family) &&
    (!filter.adjustable || effortOptions(provider, m.id, baseUrl) !== null));
}
