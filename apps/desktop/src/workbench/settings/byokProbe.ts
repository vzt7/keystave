// Settings: list the BYOK provider's models, load its models.dev catalog, and test the
// connection, all from the unsaved form stored in `byokSettingsStore`.
import { effortStore, installEffortCatalog, type CatalogUpdate } from "../../reasoningEffort.ts";
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import type { ByokCatalogModel } from "../core/types.ts";
import {
  byokCatalogKey,
  byokDraftKey,
  describeByokConnectionTest,
  describeByokHostError,
  describeByokModelList,
  isValidByokEnvVarName,
  reconcileByokModelsWithRemote,
  type ByokConnectionTestResult,
  type ByokProbeStatus,
} from "./byokModel.ts";
import { byokSettingsStore, normalizePiProvider } from "./byokSettingsStore.ts";

/** The form fields the host's `byok_list_models` / `byok_test_connection` commands read. */
interface ByokDraft {
  scope: "global" | "project";
  provider: PiProviderKind;
  base_url: string;
  api_key?: string;
  api_key_env?: string;
}

/** What `byok_catalog_models` answers. */
interface ByokCatalogResult {
  provider_id: string | null;
  provider_name: string;
  models: ByokCatalogModel[];
}

/** A click that finishes faster than this still shows its busy state, so it never looks ignored. */
const MIN_BUSY_MS = 450;

// Fetch and test own their busy flags independently. Only the latest action owns the status line.
let probeSeq = 0;
let listSeq = 0;
let testSeq = 0;
let catalogSeq = 0;

export function invalidateByokProbe(clearModels = true) {
  ++probeSeq;
  ++testSeq;
  if (clearModels) {
    ++catalogSeq;
    ++listSeq;
    wb.byokRemoteModels = null;
  }
  byokSettingsStore.setState({
    probeStatus: { state: "idle", text: "" },
    testingConnection: false,
    ...(clearModels ? { fetchingModels: false } : {}),
  });
}

function readByokDraft(): { draft: ByokDraft; invalidEnv: boolean } {
  const s = byokSettingsStore.getState();
  const provider = normalizePiProvider(s.provider);
  const baseUrl = s.baseUrl.trim() || "http://127.0.0.1:11434/v1";
  const isEnvMode = s.apiKeyMode === "env";
  const apiKey = !isEnvMode ? s.apiKey.trim() : "";
  const apiKeyEnv = isEnvMode ? s.apiKeyEnv.trim() : "";
  const invalidEnv = isEnvMode && (!apiKeyEnv || !isValidByokEnvVarName(apiKeyEnv));
  const isProjScope = s.scopeTab === "project" && s.projectPolicy === "custom";
  return {
    invalidEnv,
    draft: {
      scope: isProjScope ? "project" : "global",
      provider,
      base_url: baseUrl,
      // Empty lets the host reuse the stored key (for key mode) while clearing stale `api_key_env`.
      api_key: apiKey || undefined,
      api_key_env: isEnvMode ? apiKeyEnv : "",
    },
  };
}

function setProbeStatus(probeStatus: ByokProbeStatus) {
  byokSettingsStore.setState({ probeStatus });
}

function bumpCatalogRev() {
  byokSettingsStore.setState((prev) => ({ catalogRev: prev.catalogRev + 1 }));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function desktopOnlyStatus(): ByokProbeStatus {
  return {
    state: "warn",
    text: wb.currentLang === "zh" ? "需在桌面端连接服务商" : "Connecting to a provider needs the desktop app",
  };
}

/** A failed manual action also raises a toast, since the status line may be scrolled away. */
function reportFailure(text: string, manual: boolean) {
  setProbeStatus({ state: "error", text });
  if (manual) showToast(text, "BYOK");
}

export interface RefreshByokModelsOptions {
  /** Skip when the list for this endpoint is already loaded (opening the pane, switching scope). */
  auto?: boolean;
  /** The fetch button: hold the busy state briefly and toast a failure, so a click never looks ignored. */
  explicit?: boolean;
}

/** Loads the models.dev entries for the form's provider; failures fall back to the bundled catalog. */
async function refreshByokCatalog(draft: Pick<ByokDraft, "provider" | "base_url">, auto: boolean): Promise<void> {
  const key = byokCatalogKey(draft.provider, draft.base_url);
  if (auto && wb.byokCatalog?.key === key) return;
  const invoke = getTauriInvoke();
  if (!invoke) return;
  const seq = ++catalogSeq;
  try {
    const result = (await invoke("byok_catalog_models", {
      provider: draft.provider,
      baseUrl: draft.base_url,
    })) as ByokCatalogResult;
    if (seq !== catalogSeq) return;
    wb.byokCatalog = { key, providerName: result.provider_name, models: result.models };
  } catch {
    // Offline or an older host: the picker keeps the bundled catalog.
    if (seq === catalogSeq) wb.byokCatalog = null;
  }
  bumpCatalogRev();
}

// Read the better local copy before the first turn. Only the later refresh
// may touch models.dev, and it never probes the configured model endpoint.
export async function syncModelCatalog(action: "local" | "auto" | "manual"): Promise<void> {
  if (byokSettingsStore.getState().updatingCatalog) return;
  const manual = action === "manual";
  const invoke = getTauriInvoke();
  let stale = false;
  byokSettingsStore.setState({ updatingCatalog: true });
  try {
    if (!invoke) throw new Error("Desktop host unavailable");
    const known = effortStore.getState().updatedAt;
    const result = await invoke("byok_effort_catalog", { known, action }) as CatalogUpdate;
    stale = result.stale;
    if (installEffortCatalog(result) && (wb.byokCatalog || manual)) {
      const { provider, baseUrl } = byokSettingsStore.getState();
      await refreshByokCatalog({ provider, base_url: baseUrl }, false);
    }
    if (manual) showToast(t("settings.catalogUpdated"), "models.dev", { type: "success" });
  } catch {
    if (manual) showToast(t("settings.catalogFailed"), "models.dev", { type: "error" });
  } finally {
    byokSettingsStore.setState({ updatingCatalog: false });
  }
  if (action === "local" && stale) void syncModelCatalog("auto");
}

/** Fetches the endpoint's model list (and the models.dev catalog) for the model picker. */
export async function refreshByokModels(options: RefreshByokModelsOptions = {}): Promise<string[] | undefined> {
  const { draft, invalidEnv } = readByokDraft();
  const manual = Boolean(options.explicit);
  void refreshByokCatalog(draft, Boolean(options.auto));
  if (invalidEnv) {
    if (manual) {
      reportFailure(
        wb.currentLang === "zh"
          ? "请输入有效的环境变量名（例如 OPENAI_API_KEY）"
          : "Enter a valid env var name (e.g. OPENAI_API_KEY)",
        true,
      );
    }
    return;
  }
  const key = byokDraftKey(draft.scope, draft.provider, draft.base_url);
  if (options.auto && wb.byokRemoteModels?.key === key) return;
  const invoke = getTauriInvoke();
  if (!invoke) {
    if (!options.auto) setProbeStatus(desktopOnlyStatus());
    return;
  }
  const seq = ++probeSeq;
  const request = ++listSeq;
  const started = performance.now();
  byokSettingsStore.setState({ fetchingModels: true });
  setProbeStatus({ state: "pending", text: t("settings.byokFetchingModels") });
  try {
    const models = (await invoke("byok_list_models", { draft })) as string[];
    if (manual) await wait(MIN_BUSY_MS - (performance.now() - started));
    if (request !== listSeq) return;
    wb.byokRemoteModels = { key, models };
    if (seq !== probeSeq) return;
    const curr = byokSettingsStore.getState();
    let activeModel = curr.activeModel;
    if (manual && !curr.modelInput.trim() && !activeModel) {
      const next = reconcileByokModelsWithRemote(curr.models, curr.activeModel, models);
      wb.editingByokModels = next.models;
      wb.editingActiveModel = next.activeModel;
      activeModel = next.activeModel;
      byokSettingsStore.setState({
        models: next.models,
        activeModel: next.activeModel,
        modelInput: next.activeModel,
      });
    }
    setProbeStatus(describeByokModelList(models, activeModel, wb.currentLang));
    return models;
  } catch (err) {
    if (manual) await wait(MIN_BUSY_MS - (performance.now() - started));
    if (seq !== probeSeq) return;
    wb.byokRemoteModels = null;
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    reportFailure(describeByokHostError(errorText(err), prefix, wb.currentLang), manual);
  } finally {
    if (request === listSeq) byokSettingsStore.setState({ fetchingModels: false });
    bumpCatalogRev();
  }
}

/** Sends a one-line turn to the active model and reports the result in the status line. */
export async function testByokConnection(): Promise<void> {
  const { draft, invalidEnv } = readByokDraft();
  if (invalidEnv) {
    reportFailure(
      wb.currentLang === "zh"
        ? "请输入有效的环境变量名（例如 OPENAI_API_KEY）"
        : "Enter a valid env var name (e.g. OPENAI_API_KEY)",
      true,
    );
    return;
  }
  const s = byokSettingsStore.getState();
  const model = s.modelInput.trim() || s.activeModel;
  const invoke = getTauriInvoke();
  if (!invoke) {
    setProbeStatus(desktopOnlyStatus());
    return;
  }
  const seq = ++probeSeq;
  const request = ++testSeq;
  const started = performance.now();
  byokSettingsStore.setState({ testingConnection: true });
  setProbeStatus({
    state: "pending",
    text: wb.currentLang === "zh" ? `正在测试 ${model}…` : `Testing ${model}…`,
  });
  try {
    const result = (await invoke("byok_test_connection", { draft, model })) as ByokConnectionTestResult;
    await wait(MIN_BUSY_MS - (performance.now() - started));
    if (seq !== probeSeq) return;
    const status = describeByokConnectionTest(result, model, wb.currentLang);
    if (status.state === "error") reportFailure(status.text, true);
    else setProbeStatus(status);
  } catch (err) {
    await wait(MIN_BUSY_MS - (performance.now() - started));
    if (seq !== probeSeq) return;
    const prefix = wb.currentLang === "zh" ? "连接失败" : "Connection failed";
    reportFailure(describeByokHostError(errorText(err), prefix, wb.currentLang), true);
  } finally {
    if (request === testSeq) byokSettingsStore.setState({ testingConnection: false });
  }
}
