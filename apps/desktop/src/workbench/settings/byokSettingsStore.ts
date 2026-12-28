// Leaf vanilla store for Settings › BYOK (pane state, ephemeral draft, probe status, combobox state).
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
  "provider" | "baseUrl" | "apiKeyMode" | "apiKeyEnv" | "models" | "activeModel" | "modelInput"
>;

export interface ByokSettingsUiState {
  drafts: Partial<Record<ByokScopeViewId, ByokFormDraft>>;
  lang: LangCode;
  activeProjectLabel: string;
  scopeTab: ByokScopeViewId;
  projectPolicy: ByokProjectPolicyId;
  byokReady: boolean;
  projectOverrideEnabled: boolean;
  apiKeyEnvPresent: boolean;
  effectiveConfig: RouterSectionSnapshot;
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
  modelInput: string;
  fetchingModels: boolean;
  testingConnection: boolean;
  saving: boolean;
  probeStatus: ByokProbeStatus;
  catalogRev: number;
  updatingCatalog: boolean;
  comboboxOpen: boolean;
  comboboxQuery: string;
  agentPermission: string;
}

function initialByokSettingsState(): ByokSettingsUiState {
  return {
    drafts: {},
    lang: "zh",
    activeProjectLabel: "current-project",
    scopeTab: "global",
    projectPolicy: "inherit",
    byokReady: false,
    projectOverrideEnabled: false,
    apiKeyEnvPresent: false,
    effectiveConfig: { ...DEFAULT_BYOK_ROUTER_SNAPSHOT, models: [...(DEFAULT_BYOK_ROUTER_SNAPSHOT.models ?? [])] },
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
    modelInput: "",
    fetchingModels: false,
    testingConnection: false,
    saving: false,
    probeStatus: { state: "idle", text: "" },
    catalogRev: 0,
    updatingCatalog: false,
    comboboxOpen: false,
    comboboxQuery: "",
    agentPermission: "confirm_risky",
  };
}

export const byokSettingsStore = createStore<ByokSettingsUiState>(() => initialByokSettingsState());

export function resetByokSettingsStoreForTest(): void {
  byokSettingsStore.setState(initialByokSettingsState());
}
