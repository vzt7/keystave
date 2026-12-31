// Leaf vanilla store for Settings › BYOK (pane state, ephemeral draft, probe status).
// Ephemeral `apiKey` lives only in memory while editing and is cleared on save, scope switch, or modal close.
import { createStore } from "zustand/vanilla";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import type {
  ByokProjectPolicyId,
  ByokScopeViewId,
  LangCode,
  RouterSectionSnapshot,
  SecretStorageStatus,
} from "../core/types.ts";
import type { ByokApiKeyMode, ByokProbeStatus } from "./byokModel.ts";

export function normalizePiProvider(raw: string | undefined): PiProviderKind {
  if (raw === "openai") return "openai";
  return "openai-compatible";
}

export const DEFAULT_BYOK_ROUTER_SNAPSHOT: RouterSectionSnapshot = {
  enabled: false,
  provider: "openai-compatible",
  model: "",
  models: [],
  base_url: "http://127.0.0.1:11434/v1",
  api_key_env: "",
  api_key_set: false,
  api_key_hint: undefined,
  api_key_available: false,
};

// Only these fields can follow a user between panes in the same settings session.
type ByokFormDraft = Pick<ByokSettingsUiState,
  "provider" | "baseUrl" | "apiKeyMode" | "apiKeyEnv" | "models" | "activeModel"
>;

// Use the same normalization for loading a form and comparing it with the host.
// Disabled providers can still have a stored model ID that the editor omits.
export function savedByokForm(cfg: RouterSectionSnapshot): ByokFormDraft {
  const models = cfg.enabled && Array.isArray(cfg.models) ? [...cfg.models] : [];
  const activeModel = cfg.enabled ? cfg.model.trim() : "";
  if (activeModel && !models.includes(activeModel)) models.push(activeModel);
  const apiKeyEnv = (cfg.api_key_env || "").trim();
  return {
    provider: normalizePiProvider(cfg.provider),
    baseUrl: cfg.base_url || DEFAULT_BYOK_ROUTER_SNAPSHOT.base_url,
    apiKeyMode: !cfg.api_key_set && apiKeyEnv ? "env" : "key",
    apiKeyEnv, models, activeModel,
  };
}

export function byokFormChanged(form: ByokFormDraft, cfg: RouterSectionSnapshot): boolean {
  const saved = savedByokForm(cfg);
  return form.provider !== saved.provider || form.baseUrl.trim() !== saved.baseUrl.trim() ||
    form.apiKeyMode !== saved.apiKeyMode || (form.apiKeyMode === "env" && form.apiKeyEnv.trim() !== saved.apiKeyEnv) ||
    form.activeModel !== saved.activeModel || form.models.length !== saved.models.length ||
    form.models.some((id, i) => id !== saved.models[i]);
}

export function unsavedByokScope(s: ByokSettingsUiState): ByokScopeViewId | "both" | null {
  const changed = (scope: ByokScopeViewId) => {
    const active = scope === s.scopeTab && (scope === "global" || s.projectPolicy === "custom");
    const form = active ? s : s.drafts[scope];
    const cfg = scope === "global" ? s.globalConfig : s.projectConfig;
    return (active && !!s.apiKey.trim()) || (!!form && byokFormChanged(form, cfg));
  };
  const global = changed("global");
  const project = changed("project") || (s.projectPolicy === "custom") !== s.projectOverrideEnabled;
  return global && project ? "both" : global ? "global" : project ? "project" : null;
}

export interface ByokSettingsUiState {
  drafts: Partial<Record<ByokScopeViewId, ByokFormDraft>>;
  pendingExit: { scope: ByokScopeViewId | "both"; canSave: boolean; proceed: () => void } | null;
  lang: LangCode;
  activeProjectLabel: string;
  scopeTab: ByokScopeViewId;
  projectPolicy: ByokProjectPolicyId;
  projectOverrideEnabled: boolean;
  globalConfig: RouterSectionSnapshot;
  projectConfig: RouterSectionSnapshot;
  enabled: boolean;
  provider: PiProviderKind;
  baseUrl: string;
  apiKeyMode: ByokApiKeyMode;
  apiKey: string;
  apiKeyEnv: string;
  apiKeyPlaceholder: string;
  secretStorage: SecretStorageStatus | null;
  models: string[];
  activeModel: string;
  formRevision: number;
  fetchingModels: boolean;
  testingConnection: boolean;
  saving: boolean;
  probeStatus: ByokProbeStatus;
  catalogRev: number;
  updatingCatalog: boolean;
  agentPermission: string;
}

function initialByokSettingsState(): ByokSettingsUiState {
  return {
    drafts: {},
    pendingExit: null,
    lang: "zh",
    activeProjectLabel: "current-project",
    scopeTab: "global",
    projectPolicy: "inherit",
    projectOverrideEnabled: false,
    globalConfig: { ...DEFAULT_BYOK_ROUTER_SNAPSHOT, models: [...(DEFAULT_BYOK_ROUTER_SNAPSHOT.models ?? [])] },
    projectConfig: { ...DEFAULT_BYOK_ROUTER_SNAPSHOT, models: [...(DEFAULT_BYOK_ROUTER_SNAPSHOT.models ?? [])] },
    enabled: false,
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKeyMode: "key",
    apiKey: "",
    apiKeyEnv: "",
    apiKeyPlaceholder: "sk-...（本地免密可留空）",
    secretStorage: null,
    models: [],
    activeModel: "",
    formRevision: 0,
    fetchingModels: false,
    testingConnection: false,
    saving: false,
    probeStatus: { state: "idle", text: "" },
    catalogRev: 0,
    updatingCatalog: false,
    agentPermission: "confirm_risky",
  };
}

export const byokSettingsStore = createStore<ByokSettingsUiState>(() => initialByokSettingsState());

export function resetByokSettingsStoreForTest(): void {
  byokSettingsStore.setState(initialByokSettingsState());
}
