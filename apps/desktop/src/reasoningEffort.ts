import { createStore } from "zustand/vanilla";

export type EffortScope = "chat" | "extract";
export type EffortLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface EffortOptions {
  levels: readonly EffortLevel[];
  defaultLevel: EffortLevel;
  extractDefault?: EffortLevel;
}

export interface CatalogUpdate {
  updated_at: number;
  stale: boolean;
  effort: Record<string, { api: string | null; models: Record<string, string[]> }> | null;
}

type Levels = readonly EffortLevel[];
const supported = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function emptyIndex() {
  return {
    updatedAt: 0,
    providers: new Map<string, Map<string, Levels>>(),
    endpoints: new Map<string, string>(),
    hosts: new Map<string, string>(),
    fallback: new Map<string, Levels>(),
  };
}

export const effortStore = createStore(() => ({
  ...emptyIndex(),
  saved: {} as Record<string, EffortLevel | null>,
}));

function host(url: string): string {
  try { return new URL(url).hostname; } catch { return ""; }
}

// Index once per snapshot. Empty lists are significant, e.g. an endpoint with
// a thinking toggle but no reasoning_effort parameter.
export function installEffortCatalog(update: CatalogUpdate): boolean {
  if (!update?.effort || !(update.updated_at > effortStore.getState().updatedAt)) return false;
  const index = emptyIndex();
  for (const [id, { api, models }] of Object.entries(update.effort)) {
    const entries = new Map<string, Levels>();
    index.providers.set(id, entries);
    if (api) {
      const domain = host(api);
      index.endpoints.set(api.replace(/\/+$/, ""), id);
      const existing = index.hosts.get(domain);
      if (domain && (!existing || id.length < existing.length)) index.hosts.set(domain, id);
    }
    for (const [key, values] of Object.entries(models)) {
      const model = key.toLowerCase();
      const levels = supported.filter(level => values.includes(level));
      entries.set(model, levels);
      const previous = index.fallback.get(model);
      // Bare IDs on unknown gateways can use the same levels when all entries agree.
      index.fallback.set(model, previous && previous.join() !== levels.join() ? [] : levels);
    }
  }
  if (!index.providers.size) return false;
  effortStore.setState({ ...index, updatedAt: update.updated_at });
  return true;
}

function lookup(provider: string, model: string, baseUrl: string): Levels | undefined {
  const { providers, endpoints, hosts, fallback } = effortStore.getState();
  const base = baseUrl.trim().replace(/\/+$/, "");
  const endpoint = provider === "openai" ? provider
    : endpoints.get(base) ?? hosts.get(host(base)) ?? provider;
  const route = model.split("/", 1)[0];
  const slash = model.indexOf("/");
  const leaf = model.slice(slash + 1);
  const full = providers.get(endpoint)?.get(model);
  if (full) return full;
  if (slash >= 0) {
    const routed = providers.get(route === "codex" ? "openai-codex" : route);
    if (routed) return routed.get(leaf);
  }
  // A local OpenAI-compatible gateway often exposes bare upstream IDs.
  return fallback.get(model)?.length ? fallback.get(model)
    : providers.get("openai")?.get(model) ?? providers.get("google")?.get(model)
      ?? providers.get("deepseek")?.get(model);
}

export function effortOptions(provider: string, model: string, baseUrl = ""): EffortOptions | null {
  if (!model || provider === "embedded-pi") return null;
  const id = model.trim().toLowerCase();
  const plain = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const flash = /(?:^|\/)deepseek-v4\.1-flash(?:-\d{4})?$/.test(plain);
  const levels = lookup(provider, id, baseUrl)
    ?? (plain !== id ? lookup(provider, plain, baseUrl) : undefined)
    ?? (flash ? lookup("opencode-go", "deepseek-v4.1-flash", "") : undefined);
  if (!levels || levels.length < 2) return null;
  // The catalog lists choices, not defaults. These positions only affect the
  // implicit display. Reset leaves the provider in control of the actual request.
  const name = plain.split("/").pop();
  const preferred = name === "gpt-5.5" ? "medium"
    : name === "gemini-3.1-flash-lite" ? "minimal"
    : name?.startsWith("gemini-") || flash ? "high"
    : levels.includes("none") ? "none" : "medium";
  return {
    levels,
    defaultLevel: levels.includes(preferred) ? preferred : levels.includes("high") ? "high" : levels[0],
    extractDefault: flash && levels.includes("low") ? "low" : undefined,
  };
}

// Only the level is persisted. Never include endpoint URLs, credentials or
// project data. The UI and the relay use the same two provider kinds.
function keyFor(provider: string, model: string, scope: EffortScope): string {
  const kind = provider === "openai" ? provider : "openai-compatible";
  return `keystave.effort.v1:${kind}:${model.trim()}:${scope}`;
}

export function getEffort(provider: string, model: string, scope: EffortScope, baseUrl = ""): EffortLevel | null {
  const options = effortOptions(provider, model, baseUrl);
  if (!options) return null;
  const key = keyFor(provider, model, scope);
  const { saved } = effortStore.getState();
  if (key in saved) return options.levels.find(level => level === saved[key]) ?? null;
  try {
    const saved = typeof window === "undefined" ? null : window.localStorage.getItem(key);
    return options.levels.find(level => level === saved) ?? null;
  } catch {
    return null;
  }
}

export function setEffort(provider: string, model: string, scope: EffortScope, level: EffortLevel | null, baseUrl = ""): void {
  const options = effortOptions(provider, model, baseUrl);
  if (!options || (level !== null && !options.levels.includes(level))) return;
  const key = keyFor(provider, model, scope);
  if (typeof window !== "undefined") {
    try {
      if (level === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, level);
    } catch { /* Keep the in-memory preference when storage is unavailable. */ }
  }
  effortStore.setState(state => ({ saved: { ...state.saved, [key]: level } }));
}

export function effortRequestFields(provider: string, model: string, scope: EffortScope, baseUrl = ""): { reasoning_effort?: EffortLevel } {
  const level = getEffort(provider, model, scope, baseUrl)
    ?? (scope === "extract" ? effortOptions(provider, model, baseUrl)?.extractDefault : undefined);
  return level ? { reasoning_effort: level } : {};
}
