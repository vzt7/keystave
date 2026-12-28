import { createStore } from "zustand/vanilla";

export type EffortScope = "chat" | "extract";
export type EffortLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface EffortOptions {
  levels: readonly EffortLevel[];
  defaultLevel: EffortLevel;
  extractDefault?: EffortLevel;
}

// Only expose distinct Chat Completions levels. A catalog's "reasoning" flag
// alone doesn't tell us whether the endpoint accepts reasoning_effort.
const standard = ["low", "medium", "high"] as const;
const extended = [...standard, "xhigh"] as const;
const deepseek = ["low", "high", "max"] as const;
const profiles: readonly [RegExp, EffortOptions][] = [
  [/^gpt-6-luna$/, { levels: [...extended, "max"], defaultLevel: "medium" }],
  [/^gpt-6(?:-astra|\.1-sol|\.2-(?:astra|sol)|\.3-astra)$/, { levels: extended, defaultLevel: "medium" }],
  [/^gpt-5\.5$/, { levels: ["none", ...extended], defaultLevel: "medium" }],
  [/^gpt-5\.(?:2|4(?:-mini|-nano)?)$/, { levels: ["none", ...extended], defaultLevel: "none" }],
  [/^gpt-5\.1$/, { levels: ["none", ...standard], defaultLevel: "none" }],
  [/^gpt-5(?:-mini|-nano)?$/, { levels: ["minimal", ...standard], defaultLevel: "medium" }],
  [/^(?:o1|o3|o3-mini|o4-mini|gpt-oss[-:](?:20b|120b))$/, { levels: standard, defaultLevel: "medium" }],
  [/^deepseek-v4\.1-flash(?:-\d{4})?$/, { levels: deepseek, defaultLevel: "high", extractDefault: "low" }],
  [/^deepseek-(?:flash|v4-(?:flash|pro))$/, { levels: deepseek, defaultLevel: "high" }],
  [/^gemini-3-flash-preview$/, { levels: ["minimal", ...standard], defaultLevel: "high" }],
  [/^gemini-3\.1-flash-lite$/, { levels: ["minimal", ...standard], defaultLevel: "minimal" }],
  [/^gemini-3\.1-pro-preview$/, { levels: standard, defaultLevel: "high" }],
  [/^gemini-3-pro-preview$/, { levels: ["low", "high"], defaultLevel: "high" }],
];

export function effortOptions(provider: string, model: string): EffortOptions | null {
  if (!model || provider === "embedded-pi") return null;
  const id = model.trim().toLowerCase().split("/").pop()!.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  return profiles.find(([pattern]) => pattern.test(id))?.[1] ?? null;
}

// Only the level is persisted. Never include endpoint URLs, credentials or
// project data. The UI and the relay use the same two provider kinds.
function keyFor(provider: string, model: string, scope: EffortScope): string {
  const kind = provider === "openai" ? provider : "openai-compatible";
  return `keystave.effort.v1:${kind}:${model.trim()}:${scope}`;
}

export const effortStore = createStore<Record<string, EffortLevel | null>>(() => ({}));

export function getEffort(provider: string, model: string, scope: EffortScope): EffortLevel | null {
  const options = effortOptions(provider, model);
  if (!options) return null;
  const key = keyFor(provider, model, scope);
  const values = effortStore.getState();
  if (key in values) return values[key];
  try {
    const saved = typeof window === "undefined" ? null : window.localStorage.getItem(key);
    return options.levels.find(level => level === saved) ?? null;
  } catch {
    return null;
  }
}

export function setEffort(provider: string, model: string, scope: EffortScope, level: EffortLevel | null): void {
  const options = effortOptions(provider, model);
  if (!options || (level !== null && !options.levels.includes(level))) return;
  const key = keyFor(provider, model, scope);
  if (typeof window !== "undefined") {
    try {
      if (level === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, level);
    } catch { /* Keep the in-memory preference when storage is unavailable. */ }
  }
  effortStore.setState({ [key]: level });
}

export function effortRequestFields(provider: string, model: string, scope: EffortScope): { reasoning_effort?: EffortLevel } {
  const level = getEffort(provider, model, scope)
    ?? (scope === "extract" ? effortOptions(provider, model)?.extractDefault : undefined);
  return level ? { reasoning_effort: level } : {};
}
