// First-run guided Agent setup model & React Island flow tests (`#ks-first-run-onboarding`).
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dialogStore } from "../core/dialogStore.ts";
import * as dom from "../core/dom.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { AgentEnvironmentProbe, RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { applyLanguage } from "../language.ts";
import { saveByokSettings } from "../settings/byokSettings.ts";
import { byokSettingsStore, resetByokSettingsStoreForTest } from "../settings/byokSettingsStore.ts";
import { embeddingSetupStore } from "./embeddingSetup.ts";
import { FirstRunOnboardingIsland } from "../ui/FirstRunOnboardingIsland.tsx";
import {
  advanceOnboardingStep,
  dismissFirstRunOnboarding,
  firstRunOnboardingStore,
  maybeAutoOpenFirstRunOnboarding,
  openFirstRunOnboarding,
  renderFirstRunOnboardingUi,
  resetFirstRunOnboardingRuntimeForTest,
  saveMcpAndAdvance,
  setOnboardingSubtab,
  wireFirstRunOnboarding,
} from "./firstRunOnboarding.ts";
import {
  FIRST_RUN_ONBOARDING_STORAGE_KEY,
  matchLiveMcpAgentToClientId,
  ONBOARDING_MCP_CLIENTS,
  readFirstRunOnboardingState,
  resolveConfiguredMcpClientIds,
  resolveDefaultOnboardingMcpClient,
  resolveOnboardingMcpExternalStatus,
  resolveReadyHeroTargets,
  resolveRecommendedOnboardingTrack,
  shouldAutoOpenFirstRunOnboarding,
  validateOnboardingBuiltinForm,
  writeFirstRunOnboardingState,
} from "./firstRunOnboardingModel.ts";

let unmountRoot: (() => void) | null = null;

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function makeFreshSnapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    has_active_project: false,
    active_project_id: "",
    active_project_root: "",
    projects: [],
    active_dimension: "3d",
    active_theme_id: "cosmos",
    active_branch_id: "main",
    show_what_if_overlay: false,
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "",
    active_file_content: "",
    vault_files: [],
    entity_names: [],
    agent_permission: "confirm_risky",
    mcp_permission: "confirm_writes",
    byok: {
      byok_configured: false,
      global_config: {
        enabled: false,
        provider: "ollama",
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_set: false,
        api_key_env: "",
      },
      project_override_enabled: false,
      project_config: {
        enabled: false,
        provider: "ollama",
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_set: false,
        api_key_env: "",
      },
      effective_config: {
        enabled: false,
        provider: "ollama",
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_set: false,
        api_key_env: "",
      },
      api_key_env_present: false,
    },
    system_tray: {
      tray_icon_visible: false,
      runtime_mode: "workbench",
      window_visible: true,
      gpu_rendering_suspended: false,
      builtin_mcp_active: true,
      builtin_mcp_stdio_cmd: "keystave mcp",
      builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
      mcp_call_count: 0,
      last_mcp_tool: null,
      last_mcp_agent: null,
    },
    overview: {
      total_cases: 0,
      active_nodes: 0,
      falsified_nodes: 0,
      stale_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    latest_frame: {
      frame_time_micros: 100,
      node_count: 0,
      edge_count: 0,
      active_visible_nodes_at_scrubber: 0,
      restored_falsified_nodes_at_scrubber: 0,
    },
    scene: { nodes: [], edges: [] },
    ...overrides,
  };
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}

function summarySections() {
  return Array.from(byId("onboarding-summary-list").querySelectorAll<HTMLElement>("[data-onboarding-edit-section]"))
    .map((row) => row.dataset.onboardingEditSection);
}

function summaryDetail(section: string) {
  return byId("onboarding-summary-list").querySelector(
    `[data-onboarding-edit-section="${section}"] .ks-onb-summary-detail`,
  )?.textContent;
}

function mcpSummaryDetail() {
  return summaryDetail("mcp");
}

function readyWaveLinked() {
  return document.querySelector("canvas.ks-onb-ready-link")?.getAttribute("data-linked");
}

const ipcCalls: DispatchCall[] = [];
let delayedIpc: { command: string; wait: Promise<void> } | undefined;
let connectionOk = true;

function pauseIpc(command: string) {
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => { resume = resolve; });
  delayedIpc = { command, wait };
  return async () => {
    delayedIpc = undefined;
    await act(async () => { resume(); });
  };
}

let mockProbe: AgentEnvironmentProbe = {
  local_runtimes: [],
  env_keys: [],
  keystave_cli_installed: true,
  external_clients: [],
};

const embeddingActions: string[] = [];
let modelCached = false;
let failDownload = false;
let downloadAllowed = false;
beforeEach(() => {
  embeddingActions.length = 0;
  modelCached = false;
  failDownload = false;
  downloadAllowed = false;
  embeddingSetupStore.setState(embeddingSetupStore.getInitialState());
  ipcCalls.length = 0;
  delayedIpc = undefined;
  connectionOk = true;
  mockProbe = {
    local_runtimes: [
      {
        id: "ollama",
        label: "Ollama",
        base_url: "http://127.0.0.1:11434/v1",
        reachable: true,
        models: ["qwen2.5:14b", "deepseek-r1:14b"],
      },
    ],
    env_keys: [],
    keystave_cli_installed: true,
    external_clients: [
      { id: "windsurf", label: "Windsurf", installed: true },
      { id: "cursor", label: "Cursor", installed: false },
    ],
  };
  document.body.replaceChildren();
  const rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  window.localStorage.clear();
  resetFirstRunOnboardingRuntimeForTest();
  const freshSnap = makeFreshSnapshot();
  wb.SNAP = freshSnap;
  wb.currentLang = "zh";
  wb.agentEnvProbe = null;
  wb.agentEnvProbeProjectRoot = null;
  hudStore.getState().setSnapshot(freshSnap);
  hudStore.getState().setLang("zh");

  const root = renderRootSync(rootEl, <FirstRunOnboardingIsland />);
  unmountRoot = () => root.unmount();

  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "embedding_model") {
          const action = String(args.action);
          embeddingActions.push(action);
          if (delayedIpc?.command === cmd) await delayedIpc.wait;
          if (action === "download") {
            downloadAllowed = true;
            if (failDownload) throw new Error("Network unavailable");
          }
          if (action === "revoke") downloadAllowed = false;
          if (action === "download" || action === "import") modelCached = true;
          return { model: modelCached ? "ready" : "missing", allowed: downloadAllowed };
        }
        if (cmd === "probe_agent_environment") {
          return mockProbe;
        }
        if (cmd === "byok_list_models") {
          ipcCalls.push({ command: cmd, payload: args });
          if (delayedIpc?.command === cmd) await delayedIpc.wait;
          return ["deepseek-chat", "deepseek-reasoner"];
        }
        if (cmd === "byok_test_connection") {
          ipcCalls.push({ command: cmd, payload: args });
          if (delayedIpc?.command === cmd) await delayedIpc.wait;
          return { ok: connectionOk, status: connectionOk ? 200 : 503, latency_ms: 42, message: connectionOk ? "ok" : "offline" };
        }
        if (cmd === "dispatch_ipc") {
          const command = String(args.command ?? "");
          const payload = (args.payload ?? {}) as Record<string, unknown>;
          ipcCalls.push({ command, payload });
          if (delayedIpc?.command === command) await delayedIpc.wait;
          if (command === "configure_byok_provider") {
            const nextSnap = makeFreshSnapshot({
              mcp_permission: wb.SNAP?.mcp_permission ?? "confirm_writes",
              byok: {
                byok_configured: Boolean(payload.enabled ?? true),
                global_config: {
                  enabled: Boolean(payload.enabled ?? true),
                  provider: String(payload.provider ?? "openai-compatible"),
                  model: String(payload.model ?? ""),
                  models: (payload.models as string[] | undefined) ?? [String(payload.model ?? "")],
                  base_url: String(payload.base_url ?? "http://127.0.0.1:11434/v1"),
                  api_key_set: Boolean(payload.api_key),
                  api_key_hint: "",
                  api_key_env: "",
                },
                project_override_enabled: false,
                project_config: {
                  enabled: false,
                  provider: "ollama",
                  model: "qwen2.5:14b",
                  models: ["qwen2.5:14b"],
                  base_url: "http://127.0.0.1:11434/v1",
                  api_key_set: false,
                  api_key_env: "",
                },
                effective_config: {
                  enabled: Boolean(payload.enabled ?? true),
                  provider: String(payload.provider ?? "openai-compatible"),
                  model: String(payload.model ?? ""),
                  models: (payload.models as string[] | undefined) ?? [String(payload.model ?? "")],
                  base_url: String(payload.base_url ?? "http://127.0.0.1:11434/v1"),
                  api_key_set: Boolean(payload.api_key),
                  api_key_hint: "",
                  api_key_env: "",
                },
                api_key_env_present: false,
              },
            });
            wb.SNAP = nextSnap;
            hudStore.getState().setSnapshot(nextSnap);
            return { snapshot: nextSnap, result: null, error: null };
          }
          if (command === "set_agent_permission") {
            const nextSnap = makeFreshSnapshot({
              ...wb.SNAP,
              agent_permission: String(payload.level ?? "confirm_risky"),
            });
            wb.SNAP = nextSnap;
            hudStore.getState().setSnapshot(nextSnap);
            return { snapshot: nextSnap, result: null, error: null };
          }
          if (command === "set_mcp_permission") {
            const nextSnap = makeFreshSnapshot({
              ...wb.SNAP,
              mcp_permission: String(payload.level ?? "confirm_writes"),
            });
            wb.SNAP = nextSnap;
            hudStore.getState().setSnapshot(nextSnap);
            return { snapshot: nextSnap, result: null, error: null };
          }
          if (command === "dispatch_builtin_mcp_rpc") {
            return {
              snapshot_omitted: true,
              result: { result: { tools: [{ name: "keystave_recall" }, { name: "keystave_upsert" }] } },
              error: null,
            };
          }
          return { snapshot_omitted: true, result: null, error: null };
        }
        return null;
      },
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  dialogStore.getState().closeSettings();
  wb.pluginHost = null;
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  resetFirstRunOnboardingRuntimeForTest();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

function mockSearchPlugin(enabled = false, provider = "builtin") {
  const record = { enabled };
  const settings = new Map<string, unknown>([["provider", provider]]);
  const setPluginEnabled = vi.fn(async (_id: string, value: boolean) => {
    record.enabled = value;
    return true;
  });
  const setPluginSetting = vi.fn((_id: string, key: string, value: unknown) => settings.set(key, value));
  wb.pluginHost = {
    flushPersistence: async () => {},
    getPlugin: () => record,
    getPluginSetting: (_id: string, key: string, fallback: unknown) => settings.get(key) ?? fallback,
    setPluginSetting,
    setPluginEnabled,
  } as unknown as typeof wb.pluginHost;
  return { settings, setPluginEnabled, setPluginSetting };
}

function searchButton(action: string) {
  return document.querySelector<HTMLButtonElement>(`[data-embedding-action="${action}"]`)!;
}

async function skipSearchStep() {
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().step).toBe("search"));
  fireEvent.click(searchButton("later"));
  expect(firstRunOnboardingStore.getState().step).toBe("ready");
}

async function showSearchStep(track: "builtin" | "mcp" | "both") {
  wireFirstRunOnboarding({ onSwitchLanguage: lang => { wb.currentLang = lang; } });
  await act(async () => { openFirstRunOnboarding({ source: "manual" }); });
  fireEvent.click(document.querySelector(`[data-onboarding-track="${track}"]`)!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  if (track !== "mcp") fireEvent.click(byId("onboarding-apply-local-btn"));
  await act(async () => { fireEvent.click(byId("onboarding-step2-primary-btn")); });
  if (track === "both") {
    expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "configure", subtab: "mcp" });
    expect(embeddingActions).toEqual([]);
    await act(async () => { fireEvent.click(byId("onboarding-step2-primary-btn")); });
  }
  expect(firstRunOnboardingStore.getState().step).toBe("search");
}

test.each(["builtin", "mcp", "both"] as const)("the %s guide offers semantic search without model jargon", async track => {
  const host = mockSearchPlugin();
  await showSearchStep(track);
  const panel = document.querySelector<HTMLElement>('[data-onboarding-panel="search"]')!;
  expect(panel.hidden).toBe(false);
  expect(byId("onboarding-step-counter").textContent).toBe("03 / 04");
  expect(byId("onboarding-aside-kicker").textContent).toBe("03 / 搜索");
  expect(document.querySelector<HTMLButtonElement>('[data-onboarding-step-nav="ready"]')!.disabled).toBe(true);
  expect(panel.textContent).toContain("本机");
  expect(panel.textContent).toContain("关键词");
  expect(panel.textContent).toContain("53 MiB");
  expect(panel.textContent).not.toMatch(/E5|向量|模型|MCP|ZIP|Ollama|OpenAI/i);
  expect(panel.querySelectorAll("[data-embedding-action]")).toHaveLength(2);
  expect(searchButton("download").textContent).toBe("下载并开启");
  expect(searchButton("later").textContent).toBe("暂不开启");
  expect(byId("onboarding-search-customize-btn").textContent).toBe("在插件中自定义");
  fireEvent.click(byId("onboarding-lang-toggle-btn"));
  expect(searchButton("download").textContent).toBe("Download and turn on");
  expect(byId("onboarding-search-customize-btn").textContent).toBe("Customize in Plugins");
  expect(panel.textContent).not.toMatch(/E5|embedding|model|MCP|ZIP|Ollama|OpenAI/i);
  expect(panel.textContent).toContain("keywords");
  fireEvent.click(searchButton("later"));
  expect(byId("onboarding-step-counter").textContent).toBe("04 / 04");
  expect(byId("onboarding-aside-kicker").textContent).toBe("04 / FINISH");
  expect(summaryDetail("search")).toBe("Keywords only");
  expect(document.querySelector("[data-embedding-action]")).toBeNull();
  expect(host.settings.get("setupChoice")).toBe("later");
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(embeddingActions).toEqual(["status"]);
  fireEvent.click(byId("onboarding-step4-back-btn"));
  expect(firstRunOnboardingStore.getState().step).toBe("search");
  fireEvent.click(byId("onboarding-step3-back-btn"));
  expect(firstRunOnboardingStore.getState()).toMatchObject({
    step: "configure", track, subtab: track === "builtin" ? "builtin" : "mcp",
  });
});

test("customizing search opens Plugins over step 3 without starting a download or enabling a service", async () => {
  const host = mockSearchPlugin(false, "ollama");
  await showSearchStep("both");
  const customize = byId("onboarding-search-customize-btn");
  expect(customize.getAttribute("aria-haspopup")).toBe("dialog");
  fireEvent.click(customize);
  expect(dialogStore.getState().settings).toMatchObject({ open: true, activeTab: "plugins" });
  dialogStore.getState().closeSettings();
  expect(firstRunOnboardingStore.getState()).toMatchObject({ isOpen: true, step: "search", track: "both" });
  expect(document.querySelector('[data-onboarding-panel="search"]')?.textContent).toContain("自定义搜索服务尚未开启");
  fireEvent.click(searchButton("later"));
  expect(summaryDetail("search")).toBe("仅关键词");
  expect(host.settings.get("provider")).toBe("ollama");
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(embeddingActions).toEqual(["status"]);
});

test("the summary revisits cached E5 without a second download or a new source grant", async () => {
  modelCached = true;
  const host = mockSearchPlugin();
  await showSearchStep("mcp");
  expect(searchButton("download")).toBeNull();
  expect(searchButton("cached").textContent).toBe("开启语义搜索");
  await act(async () => { fireEvent.click(searchButton("cached")); });
  expect([...new Set(embeddingActions)]).toEqual(["status"]);
  expect(host.setPluginEnabled).toHaveBeenCalledWith("ext.semantic-recall", true);
  expect([...host.settings.keys()]).toEqual(["provider", "setupChoice"]);
  expect(summaryDetail("search")).toBe("已在本机开启");
  fireEvent.click(document.querySelector('[data-onboarding-edit-section="search"]')!);
  expect(searchButton("cached")).toBeNull();
  await act(async () => { fireEvent.click(searchButton("keywords")); });
  expect(summaryDetail("search")).toBe("仅关键词");
  expect(host.settings.get("setupChoice")).toBe("keywords");
  expect(host.setPluginEnabled).toHaveBeenLastCalledWith("ext.semantic-recall", false);
  expect(embeddingActions.filter(action => action !== "status")).toEqual(["revoke"]);
});

test("a configured search service keeps its provider and needs no E5 download", async () => {
  const host = mockSearchPlugin(true, "ollama");
  await showSearchStep("mcp");
  expect(searchButton("download")).toBeNull();
  expect(searchButton("later")).toBeNull();
  expect(byId("onboarding-search-customize-btn").textContent).toBe("在插件中自定义");
  expect(document.querySelector('[data-onboarding-panel="search"]')?.textContent).not.toContain("E5");
  fireEvent.click(searchButton("continue"));
  expect(summaryDetail("search")).toBe("使用自定义服务");
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(host.setPluginSetting).not.toHaveBeenCalled();
  expect(embeddingActions.filter(a => a !== "status")).toEqual([]);
});

test("E5 downloads in the background and can finish after entering the workbench", async () => {
  const host = mockSearchPlugin();
  await showSearchStep("both");
  const resume = pauseIpc("embedding_model");
  await act(async () => { fireEvent.click(searchButton("download")); });
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(summaryDetail("search")).toContain("后台下载");
  expect(summaryDetail("search")).not.toContain("E5");
  fireEvent.click(byId("onboarding-step4-back-btn"));
  expect(searchButton("download")).toBeNull();
  fireEvent.click(searchButton("continue"));
  fireEvent.click(byId("onboarding-finish-btn"));
  expect(firstRunOnboardingStore.getState().isOpen).toBe(false);
  await resume();
  expect(host.setPluginEnabled).toHaveBeenCalledWith("ext.semantic-recall", true);
  expect(embeddingActions.filter(a => a !== "status")).toEqual(["download"]);
});

test("a failed download keeps keywords available and can be retried from the summary", async () => {
  const host = mockSearchPlugin();
  await showSearchStep("mcp");
  failDownload = true;
  await act(async () => { fireEvent.click(searchButton("download")); });
  expect(summaryDetail("search")).toContain("暂用关键词");
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  fireEvent.click(document.querySelector('[data-onboarding-step-nav="search"]')!);
  expect(searchButton("download").textContent).toBe("重试并开启");
  expect(searchButton("keywords").textContent).toBe("改用关键词");
  failDownload = false;
  await act(async () => { fireEvent.click(searchButton("download")); });
  expect(summaryDetail("search")).toBe("已在本机开启");
  expect(host.setPluginEnabled).toHaveBeenCalledTimes(1);
});

test("a failed background download after finishing the guide offers recovery in Settings", async () => {
  const host = mockSearchPlugin();
  await showSearchStep("mcp");
  const toast = vi.spyOn(dom, "showToast");
  const resume = pauseIpc("embedding_model");
  failDownload = true;
  await act(async () => { fireEvent.click(searchButton("download")); });
  fireEvent.click(byId("onboarding-finish-btn"));
  await resume();
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(readFirstRunOnboardingState()?.status).toBe("completed");
  expect(toast.mock.lastCall?.[0]).toContain("暂用关键词");
  expect(toast.mock.lastCall?.[1]).toBe("语义搜索");
  toast.mock.lastCall?.[2]?.action?.onClick();
  expect(dialogStore.getState().settings).toMatchObject({ open: true, activeTab: "plugins" });
});

test("a changed host permission returns to configuration before starting a download", async () => {
  const host = mockSearchPlugin();
  await showSearchStep("mcp");
  wb.SNAP = { ...wb.SNAP!, mcp_permission: "read_only" };
  fireEvent.click(searchButton("download"));
  expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "configure", subtab: "mcp", mcpStatus: { state: "error" } });
  expect(embeddingActions).toEqual(["status"]);
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
});

test("an existing project gets a one-time setup link without changing the plugin or downloading", async () => {
  const toast = vi.spyOn(dom, "showToast");
  const host = mockSearchPlugin();
  const snap = makeFreshSnapshot({ has_active_project: true });
  for (let launch = 0; launch < 2; launch++) {
    await act(async () => {
      resetFirstRunOnboardingRuntimeForTest();
      maybeAutoOpenFirstRunOnboarding(snap);
    });
  }
  expect(firstRunOnboardingStore.getState().isOpen).toBe(false);
  expect(toast).toHaveBeenCalledTimes(1);
  expect(toast.mock.calls[0]?.[2]?.id).toBe("embedding-upgrade");
  toast.mock.calls[0]?.[2]?.action?.onClick();
  expect(dialogStore.getState().settings).toMatchObject({ open: true, activeTab: "plugins" });
  expect(embeddingActions).toEqual(["status"]);
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(host.setPluginSetting).not.toHaveBeenCalled();
});

test("an enabled-only legacy profile offers Ollama recovery without contacting a service", async () => {
  const toast = vi.spyOn(dom, "showToast");
  const host = mockSearchPlugin(true);
  host.settings.delete("provider");
  await act(async () => { maybeAutoOpenFirstRunOnboarding(makeFreshSnapshot({ has_active_project: true })); });
  expect(toast.mock.calls[0]?.[2]?.description).toContain("Ollama");
  expect(embeddingActions).toEqual(["status"]);
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(host.setPluginSetting).not.toHaveBeenCalled();
});

test("skipping onboarding and existing external services suppress the migration prompt", async () => {
  const toast = vi.spyOn(dom, "showToast");
  const host = mockSearchPlugin(true, "ollama");
  const snap = makeFreshSnapshot({ has_active_project: true });
  await act(async () => { maybeAutoOpenFirstRunOnboarding(snap); });
  expect(toast).not.toHaveBeenCalled();
  await act(async () => {
    resetFirstRunOnboardingRuntimeForTest();
    openFirstRunOnboarding();
    dismissFirstRunOnboarding();
  });
  toast.mockClear();
  mockSearchPlugin();
  await act(async () => {
    resetFirstRunOnboardingRuntimeForTest();
    maybeAutoOpenFirstRunOnboarding(snap);
  });
  expect(toast).not.toHaveBeenCalled();
  expect(embeddingActions).toEqual([]);
  expect(host.setPluginEnabled).not.toHaveBeenCalled();
  expect(host.setPluginSetting).not.toHaveBeenCalled();
});

test("pure first-run onboarding gating, storage, recommendations, and validation", () => {
  const storage = createMemoryStorage();
  expect(readFirstRunOnboardingState(storage)).toBeNull();
  writeFirstRunOnboardingState("skipped", "mcp", storage);
  expect(readFirstRunOnboardingState(storage)).toMatchObject({ status: "skipped", track: "mcp" });

  // Corrupted storage falls back safely to null.
  storage.setItem(FIRST_RUN_ONBOARDING_STORAGE_KEY, "{not-json");
  expect(readFirstRunOnboardingState(storage)).toBeNull();

  const fresh = makeFreshSnapshot();
  expect(shouldAutoOpenFirstRunOnboarding({ snap: fresh, persisted: null, alreadyEvaluated: false })).toBe(true);
  expect(shouldAutoOpenFirstRunOnboarding({ snap: fresh, persisted: null, alreadyEvaluated: true })).toBe(false);
  expect(
    shouldAutoOpenFirstRunOnboarding({
      snap: fresh,
      persisted: { status: "skipped", updatedAt: 1 },
      alreadyEvaluated: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoOpenFirstRunOnboarding({
      snap: makeFreshSnapshot({ has_active_project: true }),
      persisted: null,
      alreadyEvaluated: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoOpenFirstRunOnboarding({
      snap: makeFreshSnapshot({
        projects: [
          {
            project_id: "p1",
            name: "Existing",
            mode: "universal_core",
            description: "",
            case_count: 1,
            node_count: 1,
            edge_count: 0,
          },
        ],
      }),
      persisted: null,
      alreadyEvaluated: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoOpenFirstRunOnboarding({
      snap: makeFreshSnapshot({
        byok: {
          byok_configured: true,
          global_config: { enabled: true, provider: "openai", model: "gpt-4.1", base_url: "https://api.openai.com/v1", api_key_env: "" },
          project_override_enabled: false,
          project_config: { enabled: false, provider: "ollama", model: "qwen2.5:14b", base_url: "http://127.0.0.1:11434/v1", api_key_env: "" },
          effective_config: { enabled: true, provider: "openai", model: "gpt-4.1", base_url: "https://api.openai.com/v1", api_key_env: "" },
          api_key_env_present: false,
        },
      }),
      persisted: null,
      alreadyEvaluated: false,
    }),
  ).toBe(false);
  expect(
    shouldAutoOpenFirstRunOnboarding({
      snap: makeFreshSnapshot({
        system_tray: {
          ...makeFreshSnapshot().system_tray!,
          mcp_call_count: 2,
        },
      }),
      persisted: null,
      alreadyEvaluated: false,
    }),
  ).toBe(false);

  expect(
    resolveRecommendedOnboardingTrack({
      local_runtimes: [{ id: "ollama", label: "Ollama", base_url: "http://127.0.0.1:11434/v1", reachable: true, models: ["qwen2.5:14b"] }],
      env_keys: [],
      keystave_cli_installed: true,
      external_clients: [{ id: "windsurf", label: "Windsurf", installed: true }],
    }),
  ).toBe("both");
  expect(
    resolveDefaultOnboardingMcpClient({
      local_runtimes: [],
      env_keys: [],
      keystave_cli_installed: true,
      external_clients: [
        { id: "windsurf", label: "Windsurf", installed: false },
        { id: "cursor", label: "Cursor", installed: true },
      ],
    }),
  ).toBe("prompt");

  expect(
    validateOnboardingBuiltinForm({
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1",
      apiKey: "",
      lang: "zh",
    }).ok,
  ).toBe(false);
  expect(
    validateOnboardingBuiltinForm({
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      apiKey: "",
      lang: "zh",
    }).ok,
  ).toBe(true);
});

test("discovery and preset changes offer models without choosing one for the user", async () => {
  await openBuiltinStep();
  const field = byId<HTMLInputElement>("onboarding-byok-model");
  const meta = byId("onboarding-topo-builtin-meta");
  expect(field.value).toBe("");
  expect(meta.textContent).toBe("未选择");
  expect(document.querySelectorAll("[data-onboarding-pick-model]")).toHaveLength(2);
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  expect(byId("onboarding-byok-status").textContent).toContain("请选择模型");
  expect(ipcCalls).toEqual([]);

  fireEvent.click(document.querySelector('[data-onboarding-pick-model="deepseek-r1:14b"]')!);
  expect(meta.textContent).toBe("deepseek-r1:14b");
  fireEvent.click(byId("onboarding-step2-back-btn"));
  fireEvent.click(document.querySelector('[data-onboarding-track="mcp"]')!);
  expect(document.querySelector<HTMLElement>('[data-spec-row="builtin"]')!.hidden).toBe(true);
  fireEvent.click(document.querySelector('[data-onboarding-track="both"]')!);
  expect(meta.textContent).toBe("deepseek-r1:14b");
  fireEvent.click(byId("onboarding-step1-next-btn"));

  for (const preset of ["lmstudio", "ollama", "deepseek", "openrouter", "openai"]) {
    fireEvent.click(document.querySelector(`[data-onboarding-preset="${preset}"]`)!);
    expect(field.value).toBe("");
    expect(meta.textContent).toBe("未选择");
  }
  fireEvent.click(byId("onboarding-apply-local-btn"));
  expect(field.value).toBe("qwen2.5:14b");
  expect(meta.textContent).toBe(field.value);
  fireEvent.change(byId("onboarding-byok-baseurl"), { target: { value: "http://localhost:9080/v1" } });
  expect(meta.textContent).toBe("未选择");
});

test("auto-opens on fresh install and can be skipped and reopened manually", async () => {
  wireFirstRunOnboarding();
  const snap = makeFreshSnapshot();
  act(() => {
    maybeAutoOpenFirstRunOnboarding(snap);
  });

  const overlay = byId("ks-first-run-onboarding");
  expect(overlay.getAttribute("data-onboarding-layout")).toBe("fullscreen-editorial");
  expect(overlay.getAttribute("role")).toBe("region");
  expect(overlay.hidden).toBe(false);
  expect(overlay.getAttribute("data-open")).toBe("true");
  expect(overlay.getAttribute("data-onboarding-dir")).toBe("forward");
  expect(byId("onboarding-step-counter").textContent).toBe("01 / 04");
  expect(document.querySelector<HTMLButtonElement>('[data-onboarding-step-nav="configure"]')?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-onboarding-step-nav="search"]')?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-onboarding-step-nav="ready"]')?.disabled).toBe(true);
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-step-nav="ready"]')!);
  expect(overlay.getAttribute("data-onboarding-step")).toBe("mode");

  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hidden).toBe(false);
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
  });

  // Default track remains MCP even when both local runtime and external CLI are detected, and no "Recommended" badge renders.
  expect(overlay.getAttribute("data-onboarding-active-track")).toBe("mcp");
  expect(overlay.getAttribute("data-onboarding-active-subtab")).toBe("mcp");
  expect(
    document.querySelector<HTMLElement>('[data-onboarding-track="mcp"]')?.getAttribute("aria-checked"),
  ).toBe("true");
  expect(document.querySelectorAll("[data-onboarding-recommended-badge]").length).toBe(0);

  // Detected clients are shared context, outside the clickable choices.
  const group = document.querySelector<HTMLElement>(".ks-onb-track-list")!;
  const envStrip = byId("onboarding-env-strip");
  expect(group.nextElementSibling).toBe(envStrip);
  expect(byId("onboarding-track-both-hint").querySelector('[data-mgc="mgc_check_line"]')).not.toBeNull();
  expect(group.querySelectorAll('[role="radio"]')).toHaveLength(3);
  expect(envStrip.textContent).toContain("已检测到 1 个外部客户端");
  expect(envStrip.textContent).toContain("Windsurf");
  expect(envStrip.textContent).not.toContain("Ollama");

  // Left-rail summary hides inactive track rows and removes decorative dot clutter & shortcut hint copy.
  expect(document.querySelector<HTMLElement>('[data-spec-row="builtin"]')!.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('[data-spec-row="mcp"]')!.hidden).toBe(false);
  expect(document.querySelectorAll(".ks-onb-footer-hint").length).toBe(0);
  expect(
    document.querySelectorAll(
      ".ks-onb-step-dot, .ks-onb-kicker-dot, .ks-onb-spec-dot, .ks-onb-env-dot, .ks-onb-pillar-dot, .ks-onb-subtab-dot, .ks-onb-local-dot, .ks-onb-preset-dot, .ks-onb-model-chip-dot, .ks-onb-perm-rec-dot, .ks-onb-summary-dot",
    ).length,
  ).toBe(0);
  expect(document.querySelectorAll('.ks-onb-spec-icon[data-slot="icon"]').length).toBeGreaterThanOrEqual(5);
  expect(document.querySelectorAll('.ks-onb-pillar-icon[data-slot="icon"]').length).toBe(3);
  expect(envStrip.querySelectorAll('[data-agent-brand-logo="windsurf"] svg').length).toBe(1);

  // Skip via topbar skip button -> triggers exit dissolve immediately, then hides after 200ms.
  fireEvent.click(byId("onboarding-skip-btn"));
  expect(overlay.getAttribute("data-open")).toBe("false");
  expect(overlay.getAttribute("data-closing")).toBe("true");
  expect(readFirstRunOnboardingState()?.status).toBe("skipped");

  await vi.waitFor(() => {
    expect(overlay.hidden).toBe(true);
  });

  // Re-evaluating snapshot does not auto-reopen.
  act(() => {
    maybeAutoOpenFirstRunOnboarding(snap);
  });
  expect(overlay.hidden).toBe(true);

  // Manual open works even after skipping; reopening mid-close cancels pending hide timer.
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });
  expect(overlay.hidden).toBe(false);
  let dismissed = false;
  act(() => {
    dismissed = dismissFirstRunOnboarding();
  });
  expect(dismissed).toBe(true);
  expect(overlay.getAttribute("data-open")).toBe("false");
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });
  expect(overlay.hidden).toBe(false);
  expect(overlay.hasAttribute("data-closing")).toBe(false);
  await new Promise((r) => setTimeout(r, 230));
  expect(overlay.hidden).toBe(false);
});

test("future onboarding steps stay locked while skip remains available", () => {
  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  fireEvent.click(byId("onboarding-step1-next-btn"));
  const overlay = byId("ks-first-run-onboarding");
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  const readyNav = document.querySelector<HTMLButtonElement>('[data-onboarding-step-nav="ready"]')!;
  expect(readyNav.disabled).toBe(true);
  expect(advanceOnboardingStep("ready")).toBe(false);
  expect(embeddingActions).toEqual([]);
  fireEvent.click(readyNav);
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");

  fireEvent.click(byId("onboarding-step2-skip-btn"));
  expect(overlay.getAttribute("data-open")).toBe("false");
  expect(readFirstRunOnboardingState()?.status).toBe("skipped");
});

test("step 1 -> step 2 built-in validation, directional motion, key toggle, BYOK save, and step 4 finish", async () => {
  const onOpenCreateProject = vi.fn();
  wireFirstRunOnboarding({
    onSwitchLanguage: (lang) => {
      applyLanguage(lang);
      renderFirstRunOnboardingUi();
    },
    onOpenCreateProject,
  });

  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });
  // Choose Built-in track explicitly -> Continue
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="builtin"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));

  const overlay = byId("ks-first-run-onboarding");
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  expect(overlay.getAttribute("data-onboarding-dir")).toBe("forward");
  expect(byId("onboarding-step-counter").textContent).toBe("02 / 04");

  // Navigating back flips direction to "backward", then forward flips back to "forward".
  fireEvent.click(byId("onboarding-step2-back-btn"));
  expect(overlay.getAttribute("data-onboarding-step")).toBe("mode");
  expect(overlay.getAttribute("data-onboarding-dir")).toBe("backward");
  fireEvent.click(byId("onboarding-step1-next-btn"));
  expect(overlay.getAttribute("data-onboarding-dir")).toBe("forward");

  // Select DeepSeek preset -> updates live topology readout & blocks save without API key.
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-preset="deepseek"]')!);
  expect(byId<HTMLInputElement>("onboarding-byok-baseurl").value).toBe("https://api.deepseek.com/v1");
  expect(byId("onboarding-topo-builtin-meta").textContent).toBe("未选择");
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  expect(byId("onboarding-byok-status").getAttribute("data-state")).toBe("error");

  // Toggle API key visibility eye button cleanly swaps password <-> text.
  const apiKeyEl = byId<HTMLInputElement>("onboarding-byok-apikey");
  const eyeBtn = byId("onboarding-apikey-toggle-btn");
  expect(apiKeyEl.type).toBe("password");
  fireEvent.click(eyeBtn);
  expect(apiKeyEl.type).toBe("text");
  expect(eyeBtn.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(eyeBtn);
  expect(apiKeyEl.type).toBe("password");

  // Save credentials and permissions before the optional search step.
  expect(byId("onboarding-provider-presets").querySelector(".ks-onb-preset-slider")).not.toBeNull();
  const agentPermRow = byId("onboarding-agent-permission-row");
  expect(agentPermRow.querySelector(".ks-onb-perm-slider")).not.toBeNull();
  expect(agentPermRow.getAttribute("data-active-perm-index")).toBe("2");
  fireEvent.change(apiKeyEl, { target: { value: "sk-deepseek-secret-1234" } });
  fireEvent.change(byId("onboarding-byok-model"), { target: { value: "deepseek-chat" } });
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-agent-perm="confirm_writes"]')!);
  expect(agentPermRow.getAttribute("data-active-perm-index")).toBe("1");
  expect(byId("onboarding-topo-agent-perm-meta").textContent).toContain("写入前确认");
  fireEvent.click(byId("onboarding-step2-primary-btn"));

  await skipSearchStep();
  expect(byId("onboarding-step-counter").textContent).toBe("04 / 04");
  expect(byId("onboarding-visual-stage").getAttribute("data-byok-ready")).toBe("true");
  expect(readyWaveLinked()).toBe("false");
  expect(summarySections()).toEqual(["builtin", "agent-perm", "search"]);
  expect(summaryDetail("agent-perm")).toBe("写入前确认");
  expect(byId("onboarding-summary-list").textContent).toContain("连接未验证（deepseek-chat）");

  const byokCall = ipcCalls.find((c) => c.command === "configure_byok_provider");
  expect(byokCall?.payload).toMatchObject({
    scope: "global",
    enabled: true,
    override_global: false,
    provider: "openai-compatible",
    model: "deepseek-chat",
    base_url: "https://api.deepseek.com/v1",
    api_key: "sk-deepseek-secret-1234",
  });
  const permCall = ipcCalls.find((c) => c.command === "set_agent_permission");
  expect(permCall?.payload).toEqual({ level: "confirm_writes" });

  // Password field is cleared after saving, and localStorage contains no secrets.
  expect(byId<HTMLInputElement>("onboarding-byok-apikey").value).toBe("");

  // Toggle language live -> switches to EN including aside editorial copy.
  fireEvent.click(byId("onboarding-lang-toggle-btn"));
  expect(wb.currentLang).toBe("en");
  expect(byId("onboarding-lang-toggle-btn").textContent).toBe("中文");
  expect(byId("onboarding-aside-headline").textContent).toBe("Setup summary");
  expect(byId("onboarding-summary-list").textContent).toContain("Connection unverified (deepseek-chat)");

  // Finish & open project button persists completed (without secrets) and closes immediately to open modal.
  fireEvent.click(byId("onboarding-finish-open-project-btn"));
  expect(overlay.hidden).toBe(true);
  expect(readFirstRunOnboardingState()?.status).toBe("completed");
  expect(window.localStorage.getItem(FIRST_RUN_ONBOARDING_STORAGE_KEY)).not.toContain("sk-deepseek");
  expect(onOpenCreateProject).toHaveBeenCalledTimes(1);
});

test("both tracks require a saved built-in draft even via controller calls or keyboard shortcuts", async () => {
  act(() => openFirstRunOnboarding({ source: "manual" }));
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().probing).toBe(false));
  fireEvent.click(document.querySelector('[data-onboarding-track="both"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  const mcpTab = document.querySelector<HTMLButtonElement>('[data-onboarding-subtab="mcp"]')!;
  expect(mcpTab.disabled).toBe(true);
  fireEvent.click(mcpTab);
  act(() => setOnboardingSubtab("mcp"));
  await saveMcpAndAdvance();
  expect(advanceOnboardingStep("search")).toBe(false);
  expect(advanceOnboardingStep("ready")).toBe(false);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "configure", subtab: "builtin" });
  expect(ipcCalls).toEqual([]);

  fireEvent.click(byId("onboarding-apply-local-btn"));
  fireEvent.keyDown(byId("ks-first-run-onboarding"), { key: "Enter", metaKey: true });
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().subtab).toBe("mcp"));
  fireEvent.click(byId("onboarding-step2-back-btn"));
  expect(mcpTab.disabled).toBe(false);
  fireEvent.click(document.querySelector('[data-onboarding-agent-perm="read_only"]')!);
  expect(mcpTab.disabled).toBe(true);
  fireEvent.click(document.querySelector('[data-onboarding-agent-perm="confirm_risky"]')!);
  expect(mcpTab.disabled).toBe(false);
  fireEvent.change(byId("onboarding-byok-apikey"), { target: { value: "changed" } });
  expect(mcpTab.disabled).toBe(true);
  fireEvent.change(byId("onboarding-byok-apikey"), { target: { value: "" } });
  fireEvent.change(byId("onboarding-byok-model"), { target: { value: "changed" } });
  expect(mcpTab.disabled).toBe(true);
  fireEvent.click(byId("onboarding-step2-skip-btn"));
  expect(readFirstRunOnboardingState()?.status).toBe("skipped");
  expect(ipcCalls.map(({ command }) => command)).toEqual(["configure_byok_provider"]);
});

test("both tracks recheck saved permissions before writing MCP settings", async () => {
  act(() => openFirstRunOnboarding({ source: "manual" }));
  fireEvent.click(document.querySelector('[data-onboarding-track="both"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  fireEvent.change(byId("onboarding-byok-model"), { target: { value: "local-chat" } });
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().subtab).toBe("mcp"));
  fireEvent.click(document.querySelector('[data-onboarding-mcp-perm="read_only"]')!);
  wb.SNAP = { ...wb.SNAP!, agent_permission: "read_only" };
  fireEvent.keyDown(byId("ks-first-run-onboarding"), { key: "Enter", ctrlKey: true });
  expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "configure", subtab: "builtin" });
  expect(byId("onboarding-byok-status").textContent).toContain("先保存");
  expect(ipcCalls.map(({ command }) => command)).toEqual(["configure_byok_provider"]);
});

test("both track walks built-in -> MCP subtab, detected CLI badge, snippet copy, self-check, and MCP permission", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const snap = makeFreshSnapshot({ mcp_permission: "allow_writes" });
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(
      document
        .querySelector<HTMLElement>('[data-onboarding-mcp-client="windsurf"]')
        ?.getAttribute("data-cli-installed"),
    ).toBe("true");
  });

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="both"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  expect(byId("onboarding-config-subtabs").hidden).toBe(false);

  // Built-in local Ollama saves without API key and switches subtab to MCP.
  fireEvent.click(byId("onboarding-apply-local-btn"));
  fireEvent.click(byId("onboarding-step2-primary-btn"));

  await vi.waitFor(() => {
    expect(byId("onboarding-config-subtabs").getAttribute("data-active-onb-subtab")).toBe("mcp");
  });
  expect(byId("onboarding-mcp-panel").hidden).toBe(false);

  // Switch client tab to Cursor, update topology readout, copy snippet, run self-check, pick confirm_writes.
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-mcp-client="cursor"]')!);
  expect(byId("onboarding-topo-mcp-meta").textContent).toBe("Cursor");
  expect(byId("onboarding-mcp-code").textContent).toContain('"mcpServers"');
  fireEvent.click(byId("onboarding-copy-mcp-btn"));
  await vi.waitFor(() => {
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  fireEvent.click(byId("onboarding-mcp-selfcheck-btn"));
  await vi.waitFor(() => {
    expect(byId("onboarding-mcp-status").getAttribute("data-state")).toBe("ok");
  });
  expect(byId("onboarding-visual-stage").getAttribute("data-mcp-ready")).toBe("true");

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-mcp-perm="confirm_writes"]')!);
  expect(byId("onboarding-mcp-permission-row").getAttribute("data-active-perm-index")).toBe("1");
  fireEvent.click(byId("onboarding-step2-primary-btn"));

  await skipSearchStep();
  expect(ipcCalls.find((c) => c.command === "set_mcp_permission")?.payload).toEqual({
    level: "confirm_writes",
  });
  expect(mcpSummaryDetail()).toBe("已复制 Cursor 配置，等待客户端接通");
  expect(readyWaveLinked()).toBe("false");
  expect(summarySections()).toEqual(["builtin", "agent-perm", "mcp", "mcp-perm", "search"]);
  expect(summaryDetail("agent-perm")).toBe("高危操作确认");
  expect(summaryDetail("mcp-perm")).toBe("写入前确认");

  fireEvent.click(document.querySelector('[data-onboarding-edit-section="mcp-perm"]')!);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ track: "both", step: "configure", subtab: "mcp" });
  fireEvent.click(document.querySelector('[data-onboarding-mcp-perm="allow_writes"]')!);
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await skipSearchStep();
  expect(summaryDetail("mcp-perm")).toBe("允许写入");
  expect(summaryDetail("agent-perm")).toBe("高危操作确认");
  fireEvent.click(document.querySelector('[data-onboarding-edit-section="agent-perm"]')!);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ track: "both", step: "configure", subtab: "builtin" });
});

test("the saved title and MCP status stay separate from write permissions in both languages", () => {
  wireFirstRunOnboarding({ onSwitchLanguage: applyLanguage });
  act(() => openFirstRunOnboarding({ source: "manual" }));
  fireEvent.click(byId("onboarding-step1-next-btn"));
  fireEvent.click(byId("onboarding-step2-primary-btn"));

  fireEvent.click(searchButton("later"));
  const title = () => document.querySelector('[data-onboarding-panel="ready"] .ks-onb-title')?.textContent;
  expect(byId("ks-first-run-onboarding").getAttribute("data-onboarding-step")).toBe("ready");
  expect(title()).toBe("配置已保存");
  expect(summarySections()).toEqual(["mcp", "mcp-perm", "search"]);
  expect(byId("onboarding-aside-headline").textContent).toBe("配置摘要");
  expect(document.getElementById("onboarding-aside-copy")).toBeNull();
  expect(document.querySelector(".ks-onb-visual-caption")).toBeNull();
  expect(document.querySelector<HTMLElement>('[data-spec-row="perm"]')?.hidden).toBe(true);
  expect(byId("onboarding-ready-project-hint").textContent).toBe("选择或新建本地项目文件夹，原有笔记会保留。");
  expect(byId("onboarding-finish-open-project-btn").textContent).toBe("选择项目文件夹…");
  expect(mcpSummaryDetail()).toBe("内置 MCP 服务待命，尚未接入外部客户端");
  expect(readyWaveLinked()).toBe("false");
  expect(summaryDetail("mcp-perm")).toBe("写入前确认");

  fireEvent.click(byId("onboarding-lang-toggle-btn"));
  expect(title()).toBe("Settings saved");
  expect(mcpSummaryDetail()).toBe("Built-in MCP on standby. No external client connected.");
  expect(summaryDetail("mcp-perm")).toBe("Confirm Writes");
  expect(byId("onboarding-ready-project-hint").textContent).toBe("Choose or create a local project folder. Existing notes stay intact.");
  fireEvent.click(document.querySelector('[data-onboarding-edit-section="mcp"]')!);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ track: "mcp", step: "configure", subtab: "mcp" });
  expect(document.querySelector<HTMLElement>('[data-spec-row="perm"]')?.hidden).toBe(false);
});

test("MCP-only setup ignores an existing built-in model and points back to the active project", () => {
  const snap = makeFreshSnapshot({
    has_active_project: true,
    active_project_id: "notes",
    projects: [{
      project_id: "notes", name: "研究笔记", mode: "universal_core", description: "",
      case_count: 0, node_count: 0, edge_count: 0,
    }],
  });
  snap.byok!.byok_configured = true;
  snap.byok!.global_config.enabled = true;
  snap.byok!.effective_config.enabled = true;
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  wireFirstRunOnboarding({ onSwitchLanguage: applyLanguage });
  act(() => openFirstRunOnboarding({ source: "manual" }));
  const builtin = document.querySelector<HTMLElement>('[data-spec-row="builtin"]')!;
  expect(builtin.hidden).toBe(true);
  fireEvent.click(document.querySelector('[data-onboarding-track="builtin"]')!);
  expect(builtin.hidden).toBe(false);
  expect(byId("onboarding-topo-builtin-meta").textContent).toBe("qwen2.5:14b");
  fireEvent.click(document.querySelector('[data-onboarding-track="mcp"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  expect(builtin.hidden).toBe(true);
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  fireEvent.click(searchButton("later"));
  expect(summarySections()).toEqual(["mcp", "mcp-perm", "search"]);
  expect(document.querySelector<HTMLElement>('[data-spec-row="builtin"]')?.hidden).toBe(true);
  expect(byId("onboarding-ready-project-hint").textContent).toBe("回到「研究笔记」随手记录，或在画布上探索关联。");
  expect(byId("onboarding-finish-label").textContent).toBe("打开当前项目");
  expect(byId("onboarding-finish-open-project-btn").hidden).toBe(true);
  fireEvent.click(byId("onboarding-lang-toggle-btn"));
  expect(byId("onboarding-ready-project-hint").textContent).toBe("Return to “研究笔记” to jot down an idea or explore the canvas.");
  expect(byId("onboarding-finish-label").textContent).toBe("Open current project");
});

test.each(["denied", "missing"])("a %s clipboard leaves the snippet selectable without reporting a copy", async (mode) => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: mode === "missing" ? undefined : { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
  });
  try {
    act(() => openFirstRunOnboarding({ source: "manual" }));
    fireEvent.click(byId("onboarding-step1-next-btn"));
    fireEvent.click(document.querySelector('[data-onboarding-mcp-client="cursor"]')!);
    fireEvent.click(byId("onboarding-copy-mcp-btn"));
    await vi.waitFor(() => expect(byId("onboarding-mcp-client-hint").textContent).toContain("手动复制"));
    expect(byId("onboarding-copy-mcp-btn").classList.contains("is-copied")).toBe(false);
    expect(window.getSelection()?.toString()).toBe(byId("onboarding-mcp-code").textContent);
    expect(firstRunOnboardingStore.getState().copiedMcpClient).toBeNull();
    fireEvent.click(byId("onboarding-step2-primary-btn"));
    fireEvent.click(searchButton("later"));
    expect(mcpSummaryDetail()).toBe("内置 MCP 服务待命，尚未接入外部客户端");
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("built-in MCP self-check does not claim an external client is connected", async () => {
  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  fireEvent.click(byId("onboarding-step1-next-btn"));
  fireEvent.click(byId("onboarding-mcp-selfcheck-btn"));
  await vi.waitFor(() => {
    expect(byId("onboarding-mcp-status").getAttribute("data-state")).toBe("ok");
  });
  expect(byId("ks-first-run-onboarding").getAttribute("data-mcp-external-state")).toBe("pending");

  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await skipSearchStep();
  expect(mcpSummaryDetail()).toBe("内置 MCP 服务自检通过，外部客户端尚未接通");
  expect(readyWaveLinked()).toBe("false");
});

test("the ready wave keeps moving after entry and stops on reduced motion or step exit", () => {
  wireFirstRunOnboarding();
  act(() => openFirstRunOnboarding({ source: "manual" }));
  fireEvent.click(byId("onboarding-step1-next-btn"));
  const canvas = document.querySelector<HTMLCanvasElement>("canvas.ks-onb-ready-link")!;
  const clearRect = vi.fn();
  const ctx = { clearRect, setTransform: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn() };
  const context = vi.spyOn(canvas, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const media = vi.spyOn(window, "matchMedia").mockReturnValue(reduced);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  try {
    fireEvent.click(byId("onboarding-step2-primary-btn"));
    fireEvent.click(searchButton("later"));
    vi.advanceTimersByTime(1600);
    clearRect.mockClear();
    vi.advanceTimersByTime(100);
    expect(clearRect).toHaveBeenCalled();

    Object.defineProperty(reduced, "matches", { configurable: true, value: true });
    reduced.dispatchEvent(new Event("change"));
    clearRect.mockClear();
    vi.advanceTimersByTime(100);
    expect(clearRect).not.toHaveBeenCalled();

    Object.defineProperty(reduced, "matches", { configurable: true, value: false });
    reduced.dispatchEvent(new Event("change"));
    vi.advanceTimersByTime(100);
    expect(clearRect).toHaveBeenCalled();
    fireEvent.click(byId("onboarding-step4-back-btn"));
    clearRect.mockClear();
    vi.advanceTimersByTime(100);
    expect(clearRect).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    media.mockRestore();
    context.mockRestore();
  }
});

test("preset readiness indicators, Step 1 Cmd/Ctrl+Enter, copy flash, and Step 4 ledger quick-edit", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(
      document
        .querySelector<HTMLElement>('[data-onboarding-preset="ollama"]')
        ?.getAttribute("data-preset-ready"),
    ).toBe("true");
  });
  expect(
    document
      .querySelector<HTMLElement>('[data-onboarding-preset="deepseek"]')
      ?.getAttribute("data-preset-ready"),
  ).toBe("false");

  // Select single-track Built-in and advance with Cmd/Ctrl+Enter from Step 1.
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="builtin"]')!);
  const overlay = byId("ks-first-run-onboarding");
  fireEvent.keyDown(overlay, { key: "Enter", ctrlKey: true });
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  expect(overlay.getAttribute("data-onboarding-active-subtab")).toBe("builtin");

  // Save local Ollama and skip search setup to reach the summary.
  fireEvent.click(byId("onboarding-apply-local-btn"));
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await skipSearchStep();

  // The built-in summary never adds MCP. Changing tracks is explicit in Step 1.
  expect(summarySections()).toEqual(["builtin", "agent-perm", "search"]);
  fireEvent.click(document.querySelector('[data-onboarding-edit-section="agent-perm"]')!);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "configure", track: "builtin", subtab: "builtin" });
  fireEvent.click(document.querySelector('[data-onboarding-step-nav="mode"]')!);
  fireEvent.click(document.querySelector('[data-onboarding-track="both"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  fireEvent.click(document.querySelector('[data-onboarding-subtab="mcp"]')!);
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  expect(overlay.getAttribute("data-onboarding-dir")).toBe("forward");
  expect(overlay.getAttribute("data-onboarding-active-track")).toBe("both");
  expect(overlay.getAttribute("data-onboarding-active-subtab")).toBe("mcp");
  expect(byId("onboarding-mcp-panel").hidden).toBe(false);

  // Copy button toggles `.is-copied` flash state.
  const copyBtn = byId("onboarding-copy-mcp-btn");
  expect(copyBtn.classList.contains("is-copied")).toBe(false);
  fireEvent.click(copyBtn);
  await vi.waitFor(() => {
    expect(copyBtn.classList.contains("is-copied")).toBe(true);
  });

  // Back via Step 2 -> ready -> edit builtin ledger row returns to builtin subtab.
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await skipSearchStep();
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-edit-section="builtin"]')!);
  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  expect(overlay.getAttribute("data-onboarding-dir")).toBe("backward");
  expect(overlay.getAttribute("data-onboarding-active-subtab")).toBe("builtin");
  expect(byId("onboarding-builtin-panel").hidden).toBe(false);
});

test("Step 1 slides hover and selection independently across the track rows", () => {
  wireFirstRunOnboarding();
  const group = document.querySelector<HTMLElement>(".ks-onb-track-list")!;
  const choices = group.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  choices.forEach((choice, i) => {
    Object.defineProperties(choice, {
      offsetTop: { value: 5 + i * 90 },
      offsetHeight: { value: 90 },
      offsetWidth: { value: 500 },
    });
  });
  act(() => openFirstRunOnboarding({ source: "manual" }));
  const selection = group.querySelector<HTMLElement>('[data-slot="tab-slider"]')!;
  const hover = group.querySelector<HTMLElement>('[data-slot="menu-hover-pill"]')!;
  expect(selection.style.transform).toBe("translate3d(0px, 5px, 0)");
  fireEvent.pointerOver(choices[1]);
  expect(hover.style.transform).toBe("translate3d(0, 95px, 0)");
  fireEvent.pointerOver(choices[2]);
  expect(hover.style.transform).toBe("translate3d(0, 185px, 0)");
  expect(choices[0].getAttribute("aria-checked")).toBe("true");
  expect(selection.style.transform).toBe("translate3d(0px, 5px, 0)");

  fireEvent.click(choices[2]);
  expect(selection.style.transform).toBe("translate3d(0px, 185px, 0)");
  fireEvent.pointerLeave(group);
  fireEvent.keyDown(choices[2], { key: "ArrowUp" });
  expect(selection.style.transform).toBe("translate3d(0px, 95px, 0)");
  expect(hover.style.opacity).toBe("0");
});

test("track particles smooth late frames, retarget continuously and stop on reduced motion or double-click", () => {
  wireFirstRunOnboarding();
  act(() => openFirstRunOnboarding({ source: "manual" }));
  const group = document.querySelector<HTMLElement>(".ks-onb-track-list")!;
  const canvas = group.querySelector("canvas")!;
  const choices = group.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  const ctx = { clearRect: vi.fn(), setTransform: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), stroke: vi.fn() };
  const setWidth = vi.spyOn(canvas, "width", "set");
  const setHeight = vi.spyOn(canvas, "height", "set");
  const bounds = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 64, 282));
  const context = vi.spyOn(canvas, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const rings = Array.from(group.querySelectorAll(".ks-onb-track-radio"), (ring, i) =>
    vi.spyOn(ring, "getBoundingClientRect").mockReturnValue(new DOMRect(24, 37 + 90 * i, 17, 17)),
  );
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const media = vi.spyOn(window, "matchMedia").mockReturnValue(reduced);
  const preference = vi.spyOn(reduced, "matches", "get").mockReturnValue(false);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  const schedule = requestAnimationFrame;
  let lag = 0;
  const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(
    (callback) => schedule((now) => callback(now + lag)),
  );
  try {
    fireEvent.click(choices[0]);
    expect(context).not.toHaveBeenCalled();
    fireEvent.click(choices[1]);
    vi.advanceTimersByTime(240);
    expect(group.hasAttribute("data-moving")).toBe(true);
    // A missed 100 ms in the middle of a 90 px trip should not skip a third of the row.
    const before = ctx.arc.mock.calls.at(-1)!;
    lag = 100;
    vi.advanceTimersToNextFrame();
    const last = ctx.arc.mock.calls.at(-1)!;
    expect(last[1] - before[1]).toBeGreaterThan(0);
    expect(last[1] - before[1]).toBeLessThan(10);
    ctx.arc.mockClear();
    lag = 0;
    fireEvent.keyDown(choices[1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(choices[2]);
    expect(choices[2].getAttribute("aria-checked")).toBe("true");
    expect(ctx.arc.mock.calls.at(-1)).toEqual(last);
    expect(setWidth).toHaveBeenCalledTimes(1);
    expect(setHeight).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(800);
    expect(group.hasAttribute("data-moving")).toBe(false);

    // Reverse a two-row flight. The trailing points should now lead back
    // toward the bottom row, without collapsing into a horizontal line.
    fireEvent.click(choices[0]);
    vi.advanceTimersByTime(256);
    fireEvent.click(choices[2]);
    vi.advanceTimersByTime(272);
    ctx.arc.mockClear();
    vi.advanceTimersToNextFrame();
    const heights = ctx.arc.mock.calls.map(([, y]) => y);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(25);

    fireEvent.click(choices[0]);
    preference.mockReturnValue(true);
    reduced.dispatchEvent(new Event("change"));
    expect(group.hasAttribute("data-moving")).toBe(false);
    fireEvent.click(choices[1]);
    expect(group.hasAttribute("data-moving")).toBe(false);
    expect(choices[1].getAttribute("aria-checked")).toBe("true");

    preference.mockReturnValue(false);
    fireEvent.click(choices[2]);
    expect(group.hasAttribute("data-moving")).toBe(true);
    fireEvent.doubleClick(choices[2]);
    expect(byId("ks-first-run-onboarding").getAttribute("data-onboarding-step")).toBe("configure");
    expect(group.hasAttribute("data-moving")).toBe(false);
    ctx.clearRect.mockClear();
    vi.advanceTimersByTime(800);
    expect(ctx.clearRect).not.toHaveBeenCalled();
  } finally {
    raf.mockRestore();
    vi.useRealTimers();
    for (const spy of [bounds, context, setWidth, setHeight, ...rings, preference, media]) spy.mockRestore();
  }
});

test("default MCP track advances directly to Step 2 MCP panel without extra selection", async () => {
  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hidden).toBe(false);
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
  });

  const overlay = byId("ks-first-run-onboarding");
  expect(overlay.getAttribute("data-onboarding-active-track")).toBe("mcp");
  expect(document.querySelector<HTMLElement>('[data-spec-row="builtin"]')!.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('[data-spec-row="mcp"]')!.hidden).toBe(false);

  // Switching track via keyboard or click updates active-only summary rows cleanly without visible hint text.
  fireEvent.keyDown(overlay, { key: "ArrowDown" });
  expect(overlay.getAttribute("data-onboarding-active-track")).toBe("builtin");
  expect(document.querySelector<HTMLElement>('[data-spec-row="builtin"]')!.hidden).toBe(false);
  expect(document.querySelector<HTMLElement>('[data-spec-row="mcp"]')!.hidden).toBe(true);

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="both"]')!);
  expect(document.querySelector<HTMLElement>('[data-spec-row="builtin"]')!.hidden).toBe(false);
  expect(document.querySelector<HTMLElement>('[data-spec-row="mcp"]')!.hidden).toBe(false);
  expect(byId("onboarding-topo-builtin-meta").textContent).toBe("未选择");
  expect(byId("onboarding-topo-agent-perm-meta").textContent).toBe("高危操作确认");
  expect(byId("onboarding-topo-mcp-perm-meta").textContent).toBe("写入前确认");

  fireEvent.keyDown(overlay, { key: "ArrowDown" });
  expect(overlay.getAttribute("data-onboarding-active-track")).toBe("mcp");

  fireEvent.click(byId("onboarding-step1-next-btn"));

  expect(overlay.getAttribute("data-onboarding-step")).toBe("configure");
  expect(overlay.getAttribute("data-onboarding-active-subtab")).toBe("mcp");
  expect(byId("onboarding-config-subtabs").hidden).toBe(true);
  expect(byId("onboarding-mcp-panel").hidden).toBe(false);
});

test("mainstream external agent probe renders colored brand logos, prioritizes installed tabs, and builds tailored snippets", async () => {
  wireFirstRunOnboarding();
  mockProbe = {
    ...mockProbe,
    external_clients: [
      { id: "windsurf", label: "Windsurf", installed: true },
      { id: "cursor", label: "Cursor", installed: true },
      { id: "vscode", label: "VS Code", installed: true },
      { id: "antigravity", label: "Antigravity", installed: true },
      { id: "gemini_cli", label: "Gemini CLI", installed: true },
      { id: "zed", label: "Zed", installed: false },
    ],
  };

  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
    expect(byId("onboarding-env-strip").querySelectorAll("[data-agent-brand-logo]").length).toBe(5);
  });

  const envStrip = byId("onboarding-env-strip");
  for (const id of ["windsurf", "cursor", "vscode", "antigravity", "gemini_cli"]) {
    expect(envStrip.querySelector(`[data-agent-brand-logo="${id}"] svg`)).not.toBeNull();
  }
  expect(envStrip.querySelector(".ks-onb-env-count")?.textContent).toBe("已检测到 5 个外部客户端");

  // Step 2 prioritizes Prompt first, then installed mainstream clients, mounts gliding pill slider, keeps logos on every tab, and hosts self-check inside code box footer.
  fireEvent.click(byId("onboarding-step1-next-btn"));
  expect(byId("onboarding-mcp-tabs").querySelector(".ks-onb-mcp-tab-slider")).not.toBeNull();
  expect(byId("onboarding-mcp-permission-row").querySelector(".ks-onb-perm-slider")).not.toBeNull();
  expect(byId("onboarding-mcp-permission-row").getAttribute("data-active-perm-index")).toBe("1");
  const tabs = [...byId("onboarding-mcp-tabs").querySelectorAll<HTMLElement>("[data-onboarding-mcp-client]")];
  expect(tabs[0]?.getAttribute("data-onboarding-mcp-client")).toBe("prompt");
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  expect(byId("onboarding-mcp-code").textContent).toContain("Configure Keystave as a stdio MCP server");
  expect(byId("onboarding-mcp-code").textContent).not.toContain("keystave_overview");
  expect(tabs.slice(1, 6).every((el) => el.getAttribute("data-cli-installed") === "true")).toBe(true);
  expect(tabs.every((el) => el.querySelector("[data-agent-brand-logo] svg") !== null)).toBe(true);
  const codeBox = document.querySelector<HTMLElement>("#onboarding-mcp-panel .ks-onb-code-box")!;
  const codeFoot = codeBox.querySelector<HTMLElement>(".ks-onb-code-foot")!;
  expect(codeFoot.contains(byId("onboarding-mcp-selfcheck-btn"))).toBe(true);

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-mcp-client="vscode"]')!);
  expect(byId("onboarding-mcp-code").textContent).toContain('"servers"');

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-mcp-client="gemini_cli"]')!);
  expect(byId("onboarding-mcp-code").textContent).toContain("gemini mcp add keystave");

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-mcp-client="zed"]')!);
  expect(byId("onboarding-mcp-code").textContent).toContain('"context_servers"');

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-mcp-client="antigravity"]')!);
  expect(byId("onboarding-mcp-code").textContent).toContain('"mcpServers"');
});

test("all supported agent brand logos render valid SVG geometry without Cherry Studio or Goose and with unique defs IDs", async () => {
  expect(ONBOARDING_MCP_CLIENTS).toHaveLength(13);
  expect(ONBOARDING_MCP_CLIENTS.some((c) => (c.id as string) === "cherry_studio" || (c.id as string) === "goose")).toBe(
    false,
  );
  wireFirstRunOnboarding();
  mockProbe = {
    ...mockProbe,
    external_clients: ONBOARDING_MCP_CLIENTS.filter((c) => c.id !== "prompt").map((c) => ({
      id: c.id,
      label: c.labelEn,
      installed: true,
    })),
  };

  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
    expect(byId("onboarding-env-strip").querySelectorAll("[data-agent-brand-logo]").length).toBe(10);
  });

  const tabsRoot = byId("onboarding-mcp-tabs");
  for (const client of ONBOARDING_MCP_CLIENTS) {
    const svg = tabsRoot.querySelector(`[data-agent-brand-logo="${client.id}"] svg`);
    expect(svg, `missing SVG for ${client.id}`).not.toBeNull();
    expect(svg!.querySelectorAll("path").length, `expected path geometry for ${client.id}`).toBeGreaterThan(0);
  }
  const promptSvg = tabsRoot.querySelector('[data-agent-brand-logo="prompt"] svg')!;
  expect(promptSvg.querySelector("rect")).toBeNull();
  expect(promptSvg.querySelectorAll("path").length).toBe(3);
  expect(promptSvg.querySelectorAll("linearGradient[id]").length).toBe(2);

  expect(byId("onboarding-env-strip").querySelector(".ks-onb-env-more")?.textContent).toBe("+2");
  // Step 1 clients, Step 2 tabs, and Step 4 ready hero mount simultaneously; gradient/mask/filter IDs must never collide.
  // Installed-only tools (without `configured: true`) keep Step 4 on the single `prompt` fallback tile.
  const readyHeroLogos = document.querySelectorAll(
    ".ks-onb-ready-hero [data-agent-brand-logo] svg",
  ).length;
  expect(readyHeroLogos).toBe(1);
  const allLogoSvgs = document.querySelectorAll("#ks-first-run-onboarding [data-agent-brand-logo] svg");
  expect(allLogoSvgs.length).toBe(10 + ONBOARDING_MCP_CLIENTS.length + readyHeroLogos);
  const svgDefIds: string[] = [];
  for (const svg of document.querySelectorAll("#ks-first-run-onboarding svg")) {
    for (const node of svg.querySelectorAll(
      "pattern[id], mask[id], linearGradient[id], radialGradient[id], clipPath[id], filter[id]",
    )) {
      svgDefIds.push(node.id);
    }
  }
  expect(svgDefIds.length).toBeGreaterThan(0);
  expect(new Set(svgDefIds).size).toBe(svgDefIds.length);
});

test("Step 4 ready hero renders frameless twin-squircle logo pairing with genuinely configured & live MCP clients", async () => {
  expect(matchLiveMcpAgentToClientId("mcp:cursor")).toBe("cursor");
  expect(matchLiveMcpAgentToClientId("Windsurf")).toBe("windsurf");
  expect(matchLiveMcpAgentToClientId("antigravity")).toBe("antigravity");
  expect(matchLiveMcpAgentToClientId("mcp:onboarding-check")).toBeNull();
  expect(matchLiveMcpAgentToClientId("keystave-tray")).toBeNull();

  expect(
    resolveOnboardingMcpExternalStatus({
      probe: { local_runtimes: [], env_keys: [], keystave_cli_installed: true, external_clients: [] },
      copiedMcpClient: null,
      liveMcpAgent: null,
    }),
  ).toEqual({ state: "pending", clientId: null, clientIds: [] });
  expect(
    resolveOnboardingMcpExternalStatus({
      probe: { local_runtimes: [], env_keys: [], keystave_cli_installed: true, external_clients: [] },
      copiedMcpClient: "cursor",
      liveMcpAgent: null,
    }),
  ).toEqual({ state: "copied", clientId: "cursor", clientIds: [] });
  expect(
    resolveOnboardingMcpExternalStatus({
      probe: {
        local_runtimes: [],
        env_keys: [],
        keystave_cli_installed: true,
        external_clients: [{ id: "cursor", label: "Cursor", installed: true, configured: true }],
      },
      copiedMcpClient: null,
      liveMcpAgent: null,
    }),
  ).toEqual({ state: "configured", clientId: "cursor", clientIds: ["cursor"] });
  expect(
    resolveOnboardingMcpExternalStatus({
      probe: { local_runtimes: [], env_keys: [], keystave_cli_installed: true, external_clients: [] },
      copiedMcpClient: null,
      liveMcpAgent: "mcp:cursor",
    }),
  ).toEqual({ state: "connected", clientId: "cursor", clientIds: ["cursor"] });

  expect(
    resolveConfiguredMcpClientIds({
      probe: {
        local_runtimes: [],
        env_keys: [],
        keystave_cli_installed: true,
        external_clients: [
          { id: "windsurf", label: "Windsurf", installed: true, configured: false },
          { id: "antigravity", label: "Antigravity", installed: true, configured: true },
        ],
      },
      liveMcpAgent: "mcp:cursor",
    }),
  ).toEqual(["antigravity", "cursor"]);

  expect(
    resolveReadyHeroTargets({
      track: "builtin",
      copiedMcpClient: "cursor",
      configuredClientIds: ["antigravity"],
    }),
  ).toEqual([{ kind: "builtin", id: "builtin" }]);

  expect(
    resolveReadyHeroTargets({
      track: "mcp",
      copiedMcpClient: "windsurf",
      configuredClientIds: ["antigravity", "windsurf"],
    }),
  ).toEqual([
    { kind: "client", id: "antigravity" },
    { kind: "client", id: "windsurf" },
  ]);

  expect(
    resolveReadyHeroTargets({
      track: "mcp",
      copiedMcpClient: "cursor",
      configuredClientIds: [],
    }),
  ).toEqual([{ kind: "client", id: "cursor" }]);

  expect(
    resolveReadyHeroTargets({
      track: "mcp",
      copiedMcpClient: null,
      configuredClientIds: [],
    }),
  ).toEqual([{ kind: "client", id: "prompt" }]);

  expect(
    resolveReadyHeroTargets({
      track: "both",
      copiedMcpClient: null,
      configuredClientIds: ["windsurf", "cursor", "codex"],
    }),
  ).toEqual([
    { kind: "builtin", id: "builtin" },
    { kind: "client", id: "windsurf" },
    { kind: "client", id: "cursor" },
  ]);

  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
  });

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="mcp"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));

  // Simulate user configuring Keystave MCP inside Antigravity & Codex before advancing to Step 4.
  mockProbe = {
    ...mockProbe,
    external_clients: [
      { id: "windsurf", label: "Windsurf", installed: true, configured: false },
      { id: "cursor", label: "Cursor", installed: false, configured: false },
      { id: "codex", label: "Codex", installed: true, configured: true },
      { id: "antigravity", label: "Antigravity", installed: true, configured: true },
    ],
  };

  fireEvent.click(byId("onboarding-step2-primary-btn"));

  await skipSearchStep();
  await vi.waitFor(() => {
    const heroNow = document.querySelector<HTMLElement>(
      '.ks-onb-ready-hero[data-ready-hero="twin-squircle-pairing"]',
    );
    expect(heroNow?.querySelectorAll("[data-ready-target]").length).toBe(2);
  });

  const hero = document.querySelector<HTMLElement>(
    '.ks-onb-ready-hero[data-ready-hero="twin-squircle-pairing"]',
  )!;
  expect((hero.textContent ?? "").trim()).toBe("");
  expect(hero.querySelectorAll(".ks-onb-ready-brand-tile svg").length).toBe(1);
  expect(readyWaveLinked()).toBe("false");
  const targets = [...hero.querySelectorAll<HTMLElement>("[data-ready-target]")].map((el) =>
    el.getAttribute("data-ready-target"),
  );
  expect(targets).toEqual(["codex", "antigravity"]);

  expect(mcpSummaryDetail()).toBe("已发现 Codex、Antigravity 的配置，尚未确认活动连接");

  // A real client call while this step is open updates the wave and puts that client first.
  act(() => {
    const snap = makeFreshSnapshot();
    snap.system_tray!.last_mcp_agent = "mcp:cursor";
    wb.SNAP = snap;
    hudStore.getState().setSnapshot(snap);
  });
  expect(mcpSummaryDetail()).toBe("最近已接通 Cursor");
  expect(readyWaveLinked()).toBe("true");
  expect(hero.querySelector("[data-ready-target]")?.getAttribute("data-ready-target")).toBe("cursor");
});

async function openBuiltinStep() {
  act(() => openFirstRunOnboarding({ source: "manual" }));
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().probing).toBe(false));
  fireEvent.click(document.querySelector('[data-onboarding-track="builtin"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
}

test.each(["back", "skip"])("a delayed model list cannot save after %s, even on re-entry", async (action) => {
  await openBuiltinStep();
  fireEvent.click(document.querySelector('[data-onboarding-preset="deepseek"]')!);
  fireEvent.change(byId("onboarding-byok-apikey"), { target: { value: "draft" } });
  const resume = pauseIpc("byok_list_models");
  const primary = byId<HTMLButtonElement>("onboarding-step2-primary-btn");
  fireEvent.click(primary);
  expect(primary.disabled).toBe(true);
  fireEvent.keyDown(byId("ks-first-run-onboarding"), { key: "Enter", ctrlKey: true });
  fireEvent.click(byId(`onboarding-step2-${action}-btn`));
  if (action === "back") fireEvent.click(byId("onboarding-step1-next-btn"));
  await resume();
  expect(ipcCalls.map(({ command }) => command)).toEqual(["byok_list_models"]);
  expect(firstRunOnboardingStore.getState()).toMatchObject({
    isOpen: action === "back", step: "configure", fetchingModels: false, busy: false,
    byokStatus: { state: "idle" }, fetchedModels: [],
  });
  if (action === "skip") expect(readFirstRunOnboardingState()?.status).toBe("skipped");
  else expect(primary.disabled).toBe(false);
});

test("back during a dispatched save prevents follow-up permission writes and navigation", async () => {
  await openBuiltinStep();
  fireEvent.click(byId("onboarding-apply-local-btn"));
  fireEvent.click(document.querySelector('[data-onboarding-agent-perm="read_only"]')!);
  const resume = pauseIpc("configure_byok_provider");
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  fireEvent.click(byId("onboarding-step2-back-btn"));
  await resume();
  expect(ipcCalls.map(({ command }) => command)).toEqual(["configure_byok_provider"]);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "mode", busy: false });
});

test("a late MCP permission reply cannot finish a skipped guide", async () => {
  act(() => openFirstRunOnboarding({ source: "manual" }));
  fireEvent.click(byId("onboarding-step1-next-btn"));
  fireEvent.click(document.querySelector('[data-onboarding-mcp-perm="read_only"]')!);
  const resume = pauseIpc("set_mcp_permission");
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  fireEvent.click(byId("onboarding-step2-skip-btn"));
  await resume();
  expect(ipcCalls.map(({ command }) => command)).toEqual(["set_mcp_permission"]);
  expect(firstRunOnboardingStore.getState()).toMatchObject({ step: "configure", isOpen: false, busy: false });
  expect(readFirstRunOnboardingState()?.status).toBe("skipped");
});

test.each(["model", "apikey"])("changing the %s clears successful and in-flight connection checks", async (field) => {
  await openBuiltinStep();
  fireEvent.click(byId("onboarding-apply-local-btn"));
  const testBtn = byId("onboarding-test-connection-btn");
  const input = byId(`onboarding-byok-${field}`);
  fireEvent.click(testBtn);
  await vi.waitFor(() => expect(byId("onboarding-byok-status").textContent).toContain("连接成功"));
  fireEvent.change(input, { target: { value: "changed" } });
  expect(byId("onboarding-byok-status").textContent).toBe("");
  const resume = pauseIpc("byok_test_connection");
  fireEvent.click(testBtn);
  expect(firstRunOnboardingStore.getState().testingConnection).toBe(true);
  fireEvent.change(input, { target: { value: "changed-again" } });
  await resume();
  expect(firstRunOnboardingStore.getState()).toMatchObject({ connection: "untested", testingConnection: false });
  expect(byId("onboarding-byok-status").textContent).toBe("");
});

test.each([
  ["untested", "连接未验证"],
  ["failed", "连接测试失败"],
  ["verified", "连接已验证"],
] as const)("an undetected local provider can be saved with %s connection status", async (state, label) => {
  mockProbe.local_runtimes = [];
  await openBuiltinStep();
  expect(byId<HTMLInputElement>("onboarding-byok-model").value).toBe("");
  fireEvent.change(byId("onboarding-byok-model"), { target: { value: "offline-chat" } });
  if (state !== "untested") {
    connectionOk = state === "verified";
    fireEvent.click(byId("onboarding-test-connection-btn"));
    await vi.waitFor(() => expect(firstRunOnboardingStore.getState().connection).toBe(state));
  }
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await skipSearchStep();
  expect(byId("onboarding-summary-list").textContent).toContain(`${label}（offline-chat）`);
  expect(readyWaveLinked()).toBe(state === "verified" ? "true" : "false");
  expect(ipcCalls.filter(({ command }) => command === "byok_test_connection")).toHaveLength(state === "untested" ? 0 : 1);
});

test("advanced settings keep Step 2 open and refresh only the provider draft on a global save", async () => {
  const onOpenFullByokSettings = vi.fn();
  wireFirstRunOnboarding({ onOpenFullByokSettings });
  await openBuiltinStep();
  fireEvent.click(document.querySelector('[data-onboarding-agent-perm="confirm_writes"]')!);
  fireEvent.click(document.querySelector('[data-onboarding-preset="openai"]')!);
  fireEvent.change(byId("onboarding-byok-apikey"), { target: { value: "draft-key" } });
  fireEvent.click(byId("onboarding-apikey-toggle-btn"));
  fireEvent.click(byId("onboarding-open-full-byok-btn"));
  expect(onOpenFullByokSettings).toHaveBeenCalledOnce();
  act(() => renderFirstRunOnboardingUi());
  expect(firstRunOnboardingStore.getState()).toMatchObject({
    isOpen: true, step: "configure", selectedPreset: "openai", apiKey: "draft-key", apiKeyVisible: false,
  });
  expect(readFirstRunOnboardingState()).toBeNull();

  const render = vi.spyOn(hooks, "renderFirstRunOnboardingUi").mockImplementation(renderFirstRunOnboardingUi);
  try {
    const models = ["local-chat", "a", "b", "c", "d", "e", "f"];
    byokSettingsStore.setState({
      scopeTab: "global", provider: "openai-compatible", baseUrl: "http://localhost:8989/v1",
      activeModel: "local-chat", models, apiKeyMode: "key", apiKey: "saved-key",
    });
    await act(async () => { await saveByokSettings(); });
    expect(firstRunOnboardingStore.getState()).toMatchObject({
      isOpen: true, step: "configure", track: "builtin", agentPermission: "confirm_writes",
      selectedPreset: "custom", baseUrl: "http://localhost:8989/v1", model: "local-chat", apiKey: "",
    });
    expect(byId<HTMLInputElement>("onboarding-byok-apikey").placeholder).toContain("已保存");
    expect(readFirstRunOnboardingState()).toBeNull();
    fireEvent.click(byId("onboarding-step2-primary-btn"));
    await skipSearchStep();
    const saves = ipcCalls.filter((call) => call.command === "configure_byok_provider");
    expect(saves.at(-1)?.payload.models).toEqual(models);
    expect(saves.at(-1)?.payload.api_key).toBeUndefined();
  } finally {
    render.mockRestore();
    resetByokSettingsStoreForTest();
  }
});

test("Custom Provider starts blank, isolates credentials, and saves a typed ID without listing models", async () => {
  mockProbe.env_keys = [{ provider: "openai-compatible", env_var: "DEEPSEEK_API_KEY", present: true }];
  wb.SNAP!.byok!.global_config.api_key_set = true;
  await openBuiltinStep();
  const key = byId<HTMLInputElement>("onboarding-byok-apikey");
  const custom = document.querySelector('[data-onboarding-preset="custom"]')!;
  fireEvent.change(key, { target: { value: "old-key" } });
  fireEvent.click(custom);
  expect(custom.textContent).toBe("Custom Provider");
  expect(custom.getAttribute("aria-pressed")).toBe("true");
  expect(firstRunOnboardingStore.getState()).toMatchObject({
    provider: "openai-compatible", baseUrl: "", model: "", fetchedModels: [], apiKey: "",
  });
  expect(key.placeholder).not.toContain("已保存");
  expect(byId("onboarding-apikey-hint").textContent).toBe("");
  fireEvent.click(byId("onboarding-fetch-models-btn"));
  expect(byId("onboarding-byok-status").getAttribute("data-state")).toBe("error");
  fireEvent.change(byId("onboarding-byok-baseurl"), { target: { value: "https://api.example.com/v1" } });
  fireEvent.change(byId("onboarding-byok-model"), { target: { value: "my-chat" } });
  fireEvent.click(byId("onboarding-test-connection-btn"));
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  expect(byId("onboarding-byok-status").textContent).toContain("API Key");
  expect(ipcCalls).toHaveLength(0);
  fireEvent.change(key, { target: { value: "custom-key" } });
  fireEvent.click(custom);
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await skipSearchStep();
  expect(ipcCalls.map((c) => c.command)).toEqual(["configure_byok_provider"]);
  expect(ipcCalls[0]?.payload).toMatchObject({
    provider: "openai-compatible", base_url: "https://api.example.com/v1", model: "my-chat",
    api_key: "custom-key", models: ["my-chat"],
  });
  expect(ipcCalls[0]?.payload.api_key_env).toBeUndefined();
  expect(key.value).toBe("");
});

test("a pending preset fetch cannot replace a custom draft or pass its env key on to it", async () => {
  mockProbe.env_keys = [{ provider: "openai-compatible", env_var: "DEEPSEEK_API_KEY", present: true }];
  await openBuiltinStep();
  fireEvent.click(document.querySelector('[data-onboarding-preset="deepseek"]')!);
  expect(ipcCalls[0]?.payload.draft).toMatchObject({ api_key_env: "DEEPSEEK_API_KEY" });
  fireEvent.click(document.querySelector('[data-onboarding-preset="custom"]')!);
  fireEvent.change(byId("onboarding-byok-baseurl"), { target: { value: "http://localhost:9999/v1" } });
  fireEvent.change(byId("onboarding-byok-model"), { target: { value: "my-local" } });
  fireEvent.click(byId("onboarding-test-connection-btn"));
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().testingConnection).toBe(false));
  expect(ipcCalls[1]?.payload.draft).toMatchObject({
    base_url: "http://localhost:9999/v1", api_key_env: undefined,
  });
  expect(firstRunOnboardingStore.getState()).toMatchObject({
    selectedPreset: "custom", model: "my-local", fetchedModels: [], fetchingModels: false,
  });
});

test("Step 2 built-in presets and Step 4 builtin hero unify on ModelProviderLogo from the brand registry", async () => {
  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });

  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
  });

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="builtin"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));

  const presetsRoot = byId("onboarding-provider-presets");
  for (const presetId of ["ollama", "lmstudio", "deepseek", "openrouter", "openai"]) {
    const btn = presetsRoot.querySelector<HTMLElement>(`[data-onboarding-preset="${presetId}"]`);
    expect(btn, `missing preset button for ${presetId}`).not.toBeNull();
    expect(
      btn?.querySelector(`[data-model-provider-logo="${presetId}"] svg`),
      `missing provider logo SVG for ${presetId}`,
    ).not.toBeNull();
  }

  // Pick DeepSeek, provide a key, and advance to Step 4: hero & summary show DeepSeek logo.
  fireEvent.click(presetsRoot.querySelector<HTMLElement>('[data-onboarding-preset="deepseek"]')!);
  fireEvent.change(byId("onboarding-byok-apikey"), { target: { value: "sk-deepseek-test" } });
  fireEvent.click(byId("onboarding-fetch-models-btn"));
  await vi.waitFor(() => expect(firstRunOnboardingStore.getState().fetchingModels).toBe(false));
  fireEvent.click(document.querySelector('[data-onboarding-pick-model="deepseek-chat"]')!);
  fireEvent.click(byId("onboarding-step2-primary-btn"));

  await skipSearchStep();

  const hero = document.querySelector<HTMLElement>(
    '.ks-onb-ready-hero[data-ready-hero="twin-squircle-pairing"]',
  )!;
  expect((hero.textContent ?? "").trim()).toBe("");
  expect(hero.querySelector('[data-ready-target="builtin"] [data-model-provider-logo="deepseek"] svg')).not.toBeNull();
  expect(
    document.querySelector('[data-onboarding-edit-section="builtin"] [data-model-provider-logo="deepseek"] svg'),
  ).not.toBeNull();
});

test("cloud preset refreshes endpoint models when a saved BYOK credential is already present", async () => {
  const snap = makeFreshSnapshot();
  snap.byok!.global_config!.api_key_set = true;
  snap.byok!.global_config!.provider = "openai-compatible";
  snap.byok!.global_config!.base_url = "https://api.deepseek.com/v1";
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  wireFirstRunOnboarding();
  act(() => {
    openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" });
  });
  await vi.waitFor(() => {
    expect(byId("onboarding-env-strip").hasAttribute("data-probing")).toBe(false);
  });

  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-track="builtin"]')!);
  fireEvent.click(byId("onboarding-step1-next-btn"));
  fireEvent.click(document.querySelector<HTMLElement>('[data-onboarding-preset="deepseek"]')!);

  await vi.waitFor(() => {
    expect(firstRunOnboardingStore.getState().fetchedModels).toEqual(["deepseek-chat", "deepseek-reasoner"]);
  });
  const model = byId<HTMLInputElement>("onboarding-byok-model");
  expect(model.value).toBe("");
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await vi.waitFor(() => expect(byId("onboarding-byok-status").textContent).toContain("请选择模型"));
  expect(model.value).toBe("");
  fireEvent.change(model, { target: { value: "unlisted" } });
  fireEvent.click(byId("onboarding-step2-primary-btn"));
  await vi.waitFor(() => expect(byId("onboarding-byok-status").textContent).toContain("请重新选择"));
  expect(model.value).toBe("unlisted");
  expect(ipcCalls.some(c => c.command === "configure_byok_provider")).toBe(false);
});
