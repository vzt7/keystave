// Settings: list the BYOK provider's models, load its models.dev catalog, and test the
// connection, all from the unsaved form.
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
  reconcileByokModelsWithRemote,
  type ByokConnectionTestResult,
  type ByokProbeStatus,
} from "./byokModel.ts";
import { refreshByokModelCombobox } from "./byokModelCombobox.ts";
import { normalizePiProvider, renderByokModelsChips } from "./byokSettings.ts";

/** The form fields the host's `byok_list_models` / `byok_test_connection` commands read. */
interface ByokDraft {
  scope: "global" | "project";
  provider: PiProviderKind;
  base_url: string;
  api_key?: string;
}

/** What `byok_catalog_models` answers. */
interface ByokCatalogResult {
  provider_id: string | null;
  provider_name: string;
  models: ByokCatalogModel[];
}

/** A click that finishes faster than this still shows its busy state, so it never looks ignored. */
const MIN_BUSY_MS = 450;

/** Bumped on every request, so a slow answer for an older form state is dropped. */
let probeSeq = 0;
let catalogSeq = 0;

function readByokDraft(): ByokDraft {
  const provider = normalizePiProvider(
    (document.getElementById("settings-byok-provider-select") as HTMLSelectElement | null)?.value,
  );
  const baseUrl =
    (document.getElementById("settings-byok-baseurl-input") as HTMLInputElement | null)?.value.trim() ||
    "http://127.0.0.1:11434/v1";
  const apiKey = (document.getElementById("settings-byok-apikey-input") as HTMLInputElement | null)?.value.trim();
  const isProjScope = wb.activeByokScopeTab === "project" && wb.activeProjectByokPolicy === "custom";
  return {
    scope: isProjScope ? "project" : "global",
    provider,
    base_url: baseUrl,
    // Empty lets the host reuse the stored key, but only for the endpoint it was saved for.
    api_key: apiKey || undefined,
  };
}

function setProbeStatus(status: ByokProbeStatus) {
  const el = document.getElementById("byok-probe-status");
  if (!el) return;
  el.setAttribute("data-state", status.state);
  el.textContent = status.text;
  el.title = status.text;
}

function setButtonBusy(id: string, busy: boolean) {
  const btn = document.getElementById(id) as HTMLButtonElement | null;
  if (!btn) return;
  btn.disabled = busy;
  btn.setAttribute("aria-busy", busy ? "true" : "false");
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
  /** After a provider preset switch: drop the preset's guessed models the provider does not list. */
  prunePresetModels?: boolean;
  /** The fetch button: hold the busy state briefly and toast a failure, so a click never looks ignored. */
  explicit?: boolean;
}

/** Loads the models.dev entries for the form's provider; failures fall back to the bundled catalog. */
async function refreshByokCatalog(draft: ByokDraft, auto: boolean): Promise<void> {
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
  refreshByokModelCombobox();
}

/** Fetches the endpoint's model list (and the models.dev catalog) for the model picker. */
export async function refreshByokModels(options: RefreshByokModelsOptions = {}): Promise<void> {
  const draft = readByokDraft();
  const manual = Boolean(options.explicit);
  void refreshByokCatalog(draft, Boolean(options.auto));
  const key = byokDraftKey(draft.scope, draft.provider, draft.base_url);
  if (options.auto && wb.byokRemoteModels?.key === key) return;
  const invoke = getTauriInvoke();
  if (!invoke) {
    if (!options.auto) setProbeStatus(desktopOnlyStatus());
    return;
  }
  const seq = ++probeSeq;
  const started = performance.now();
  setButtonBusy("byok-fetch-models-btn", true);
  setProbeStatus({ state: "pending", text: t("settings.byokFetchingModels") });
  try {
    const models = (await invoke("byok_list_models", { draft })) as string[];
    if (manual) await wait(MIN_BUSY_MS - (performance.now() - started));
    if (seq !== probeSeq) return;
    wb.byokRemoteModels = { key, models };
    if (options.prunePresetModels) {
      const next = reconcileByokModelsWithRemote(wb.editingByokModels, wb.editingActiveModel, models);
      wb.editingByokModels = next.models;
      wb.editingActiveModel = next.activeModel;
      const modelInput = document.getElementById("settings-byok-model-input") as HTMLInputElement | null;
      if (modelInput) modelInput.value = next.activeModel;
      renderByokModelsChips();
    }
    setProbeStatus(describeByokModelList(models, wb.editingActiveModel, wb.currentLang));
  } catch (err) {
    if (manual) await wait(MIN_BUSY_MS - (performance.now() - started));
    if (seq !== probeSeq) return;
    wb.byokRemoteModels = null;
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    reportFailure(describeByokHostError(errorText(err), prefix, wb.currentLang), manual);
  } finally {
    if (seq === probeSeq) setButtonBusy("byok-fetch-models-btn", false);
    refreshByokModelCombobox();
  }
}

/** Sends a one-line turn to the active model and reports the result in the status line. */
export async function testByokConnection(): Promise<void> {
  const draft = readByokDraft();
  const typed = (document.getElementById("settings-byok-model-input") as HTMLInputElement | null)?.value.trim();
  const model = typed || wb.editingActiveModel;
  const invoke = getTauriInvoke();
  if (!invoke) {
    setProbeStatus(desktopOnlyStatus());
    return;
  }
  const seq = ++probeSeq;
  const started = performance.now();
  setButtonBusy("byok-test-connection-btn", true);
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
    setButtonBusy("byok-test-connection-btn", false);
  }
}
