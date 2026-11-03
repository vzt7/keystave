// Settings: list the BYOK provider's models and test the connection from the unsaved form.
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { t } from "../core/i18n.ts";
import { getTauriInvoke } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { refreshAllCustomSelects } from "../toolbar/customSelect.ts";
import {
  byokDraftKey,
  describeByokConnectionTest,
  describeByokModelList,
  reconcileByokModelsWithRemote,
  type ByokConnectionTestResult,
  type ByokProbeStatus,
} from "./byokModel.ts";
import { normalizePiProvider, populateCatalogModelSelect, renderByokModelsChips } from "./byokSettings.ts";

/** The form fields the host's `byok_list_models` / `byok_test_connection` commands read. */
interface ByokDraft {
  scope: "global" | "project";
  provider: PiProviderKind;
  base_url: string;
  api_key?: string;
}

/** Bumped on every request, so a slow answer for an older form state is dropped. */
let probeSeq = 0;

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

function desktopOnlyStatus(): ByokProbeStatus {
  return {
    state: "warn",
    text: wb.currentLang === "zh" ? "需在桌面端连接服务商" : "Connecting to a provider needs the desktop app",
  };
}

export interface RefreshByokModelsOptions {
  /** Skip when the list for this endpoint is already loaded (opening the pane, switching scope). */
  auto?: boolean;
  /** After a provider preset switch: drop the preset's guessed models the provider does not list. */
  prunePresetModels?: boolean;
}

/** Fetches the provider's model list into the quick-add select and the input's suggestions. */
export async function refreshByokModels(options: RefreshByokModelsOptions = {}): Promise<void> {
  const draft = readByokDraft();
  const key = byokDraftKey(draft.scope, draft.provider, draft.base_url);
  if (options.auto && wb.byokRemoteModels?.key === key) return;
  const invoke = getTauriInvoke();
  if (!invoke) {
    if (!options.auto) setProbeStatus(desktopOnlyStatus());
    return;
  }
  const seq = ++probeSeq;
  setButtonBusy("byok-fetch-models-btn", true);
  setProbeStatus({ state: "pending", text: t("settings.byokFetchingModels") });
  try {
    const models = (await invoke("byok_list_models", { draft })) as string[];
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
    if (seq !== probeSeq) return;
    wb.byokRemoteModels = null;
    const prefix = wb.currentLang === "zh" ? "获取模型列表失败" : "Could not list models";
    setProbeStatus({ state: "error", text: `${prefix}: ${errorText(err)}` });
  } finally {
    if (seq === probeSeq) setButtonBusy("byok-fetch-models-btn", false);
    populateCatalogModelSelect(draft.provider);
    refreshAllCustomSelects();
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
  setButtonBusy("byok-test-connection-btn", true);
  setProbeStatus({
    state: "pending",
    text: wb.currentLang === "zh" ? `正在测试 ${model}…` : `Testing ${model}…`,
  });
  try {
    const result = (await invoke("byok_test_connection", { draft, model })) as ByokConnectionTestResult;
    if (seq !== probeSeq) return;
    setProbeStatus(describeByokConnectionTest(result, model, wb.currentLang));
  } catch (err) {
    if (seq !== probeSeq) return;
    const prefix = wb.currentLang === "zh" ? "连接失败" : "Connection failed";
    setProbeStatus({ state: "error", text: `${prefix}: ${errorText(err)}` });
  } finally {
    setButtonBusy("byok-test-connection-btn", false);
  }
}
