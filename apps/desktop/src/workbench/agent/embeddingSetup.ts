// Shared by the first-run guide, settings and independent Auto-organize.
// Download consent belongs to the native host. Only a successful guide
// choice should change the active Chat/MCP provider.
import { createStore } from "zustand/vanilla";
import { SEMANTIC_RECALL_PLUGIN_ID as ID } from "../../plugins/semanticRecallPlugin.ts";
import { getTauriInvoke } from "../core/ipc.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import { renderSettingsPluginsManager } from "../settings/pluginManager.ts";

type Choice = "unknown" | "builtin" | "keywords" | "service" | "later";
interface ModelStatus {
  model: "missing" | "ready" | "downloading" | "offline";
  allowed: boolean;
}
interface Setup extends ModelStatus {
  busy: boolean;
  loaded: boolean;
  error: string;
  choice: Choice;
}
export const embeddingSetupStore = createStore<Setup>(() => ({
  model: "missing", allowed: false, busy: false, loaded: false, error: "", choice: "unknown",
}));

const store = embeddingSetupStore;
const globalScope = { scope: "global" } as const;
let revision = 0;
let poll: ReturnType<typeof setTimeout> | undefined;

export function currentEmbeddingChoice(): Choice {
  const host = wb.pluginHost;
  if (host?.getPlugin(ID)?.enabled) {
    return readHostSemanticSettings(host).provider === "builtin" ? "builtin" : "service";
  }
  const saved = host?.getPluginSetting<string>(ID, "setupChoice", "", globalScope);
  return saved === "keywords" || saved === "later" ? saved : "unknown";
}

function unavailable() {
  return new Error(wb.currentLang === "en" ? "Model setup is unavailable." : "暂时无法设置本地模型。");
}

async function run(action: "status" | "download" | "import" | "revoke") {
  const invoke = getTauriInvoke();
  if (!invoke) throw unavailable();
  const response = await invoke("embedding_model", { action }) as ModelStatus | null;
  if (response === null && action === "import") return null;
  if (!response || !["missing", "ready", "downloading", "offline"].includes(response.model) ||
      typeof response.allowed !== "boolean") throw unavailable();
  return { model: response.model, allowed: response.allowed };
}

function publish(status: ModelStatus) {
  clearTimeout(poll);
  store.setState({ ...status, loaded: true, choice: currentEmbeddingChoice() });
  if (status.model === "downloading") {
    poll = setTimeout(() => void refreshEmbeddingSetup(), 1000);
  }
}

export async function refreshEmbeddingSetup(): Promise<void> {
  if (store.getState().busy) return;
  if (!getTauriInvoke()) return;
  const request = ++revision;
  try {
    await wb.pluginHost?.flushPersistence?.();
    const status = await run("status");
    if (request === revision && status) {
      if (!store.getState().loaded) store.setState({ error: "" });
      publish(status);
    }
  } catch {
    if (request === revision) store.setState({ loaded: false, error: unavailable().message });
  }
}

function noteChoice(choice: Choice) {
  wb.pluginHost?.setPluginSetting(ID, "setupChoice", choice, globalScope);
  store.setState({ choice });
}

export function rememberEmbeddingChoice(choice: "later"): void {
  if (!store.getState().busy && currentEmbeddingChoice() === "unknown") noteChoice(choice);
}

async function perform(operation: () => Promise<boolean>) {
  if (store.getState().busy) return false;
  ++revision;
  clearTimeout(poll);
  store.setState({ busy: true, error: "" });
  try {
    return await operation();
  } catch (error) {
    store.setState({ error: error instanceof Error ? error.message : String(error) });
    return false;
  } finally {
    store.setState({ busy: false });
    await refreshEmbeddingSetup();
    renderSettingsPluginsManager();
  }
}

export function installEmbeddingModel(
  source: "download" | "import" | "cached",
  enablePlugin: boolean,
): Promise<boolean> {
  return perform(async () => {
    const host = wb.pluginHost;
    await host?.flushPersistence?.();
    const previous = currentEmbeddingChoice();
    const provider = readHostSemanticSettings(host).provider;
    if (source === "download") store.setState({ model: "downloading" });
    const status = await run(source === "cached" ? "status" : source);
    if (!status) return false; // Native picker cancelled.
    publish(status);
    if (status.model !== "ready") throw unavailable();
    if (!enablePlugin) return true;
    if (!host || host !== wb.pluginHost) throw unavailable();
    // The user can leave the guide and change settings during a long download.
    if (currentEmbeddingChoice() !== previous || readHostSemanticSettings(host).provider !== provider) return false;
    host.setPluginSetting(ID, "provider", "builtin", globalScope);
    if (!host.getPlugin(ID)?.enabled && !(await host.setPluginEnabled(ID, true))) throw unavailable();
    noteChoice("builtin");
    await host.flushPersistence();
    return true;
  });
}

export function revokeEmbeddingDownload(): Promise<boolean> {
  return perform(async () => {
    const status = await run("revoke");
    if (!status || status.allowed) throw unavailable();
    publish(status);
    return true;
  });
}

export function chooseEmbeddingKeywords(): Promise<boolean> {
  return perform(async () => {
    const host = wb.pluginHost;
    if (!host) throw unavailable();
    await host.flushPersistence();
    if (!(await host.setPluginEnabled(ID, false))) throw unavailable();
    noteChoice("keywords");
    await host.flushPersistence();
    const status = await run("revoke");
    if (!status || status.allowed) throw unavailable();
    publish(status);
    return true;
  });
}
