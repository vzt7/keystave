import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { embeddingSetupStore } from "../agent/embeddingSetup.ts";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { renderSettingsPluginsManager } from "../settings/pluginManager.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SettingsPluginsIsland } from "./SettingsPluginsIsland.tsx";

let portal: HTMLElement;
let paneEl: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

beforeEach(() => {
  embeddingSetupStore.setState(embeddingSetupStore.getInitialState());
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");

  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  paneEl = document.createElement("div");
  paneEl.id = "settings-plugins-section";
  paneEl.dataset.reactIsland = "settings-plugins";
  document.body.append(paneEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);
});

afterEach(() => {
  closeAllKsModals();
  unmountRoot?.();
  unmountRoot = null;
  vi.unstubAllGlobals();
  wb.pluginHost = null;
  wb.SNAP = null;
  cleanup();
  document.body.replaceChildren();
});

test("SettingsPluginsIsland renders builtin/official plugins, toggles, edits settings, and confirms reset", async () => {
  const settingsMap = new Map<string, unknown>([["threshold", 3]]);
  const records = [
    {
      trustTier: "builtin",
      enabled: true,
      active: true,
      state: "active",
      error: null,
      definition: {
        manifest: {
          id: "core-canvas",
          name: { zh: "核心画布", en: "Core Canvas" },
          description: { zh: "内置渲染内核", en: "Built-in renderer" },
          version: "1.0.0",
          author: "Keystave",
          slots: ["canvas.view"],
        },
      },
    },
    {
      trustTier: "official",
      enabled: true,
      active: true,
      state: "active",
      error: null,
      definition: {
        manifest: {
          id: "risk-radar",
          name: { zh: "风险雷达", en: "Risk Radar" },
          description: { zh: "识别高风险断链", en: "Detect high-risk breaks" },
          version: "0.2.0",
          slots: ["canvas.decorator", "canvas.cardChip"],
          settingsSchema: [
            {
              key: "threshold",
              type: "number",
              label: { zh: "告警阈值", en: "Alert Threshold" },
              default: 2,
              min: 1,
              max: 10,
            },
          ],
        },
      },
    },
  ];

  const setPluginEnabled = vi.fn(async (pid: string, next: boolean) => {
    const rec = records.find((r) => r.definition.manifest.id === pid);
    if (rec) {
      rec.enabled = next;
      rec.active = next;
      rec.state = next ? "active" : "disabled";
    }
    return true;
  });
  const setPluginSetting = vi.fn((_pid: string, key: string, val: unknown) => {
    settingsMap.set(key, val);
    return val;
  });
  const resetPluginSettings = vi.fn(() => {
    settingsMap.set("threshold", 2);
  });

  wb.pluginHost = {
    getInstalledPlugins: () => records,
    getPlugin: (pid: string) => records.find((r) => r.definition.manifest.id === pid),
    getPluginSetting: (_pid: string, key: string, defVal: unknown) =>
      settingsMap.get(key) ?? defVal,
    setPluginEnabled,
    setPluginSetting,
    resetPluginSettings,
    reloadPlugin: vi.fn(async () => true),
  } as unknown as typeof wb.pluginHost;

  const root = renderRootSync(
    rootEl,
    <>
      <SettingsPluginsIsland />
      <ActionConfirmDialog />
    </>,
  );
  unmountRoot = () => root.unmount();

  expect(paneEl.querySelectorAll(".ks-plugin-card").length).toBe(2);
  expect(paneEl.querySelector(".is-builtin-locked")?.textContent).toBe("核心常驻");
  const detailsEls = Array.from(paneEl.querySelectorAll<HTMLDetailsElement>(".ks-plugin-slots-details"));
  expect(detailsEls.length).toBe(2);
  expect(detailsEls.every((el) => el.open === false)).toBe(true);
  expect(paneEl.querySelectorAll(".ks-plugin-slot-pill").length).toBeGreaterThan(0);

  // Edit numeric setting
  const numInput = paneEl.querySelector<HTMLInputElement>(
    '[data-plugin-setting-key="threshold"]',
  )!;
  expect(numInput.value).toBe("3");
  fireEvent.change(numInput, { target: { value: "5" } });
  expect(setPluginSetting).toHaveBeenCalledWith("risk-radar", "threshold", 5);

  // Reset triggers ActionConfirmDialog -> confirming calls resetPluginSettings
  fireEvent.click(paneEl.querySelector('[data-plugin-settings-reset="risk-radar"]')!);
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(resetPluginSettings).toHaveBeenCalledWith("risk-radar");
  });
  expect(
    paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="threshold"]')?.value,
  ).toBe("2");

  // Toggle official plugin off
  fireEvent.click(paneEl.querySelector('[data-plugin-toggle="risk-radar"]')!);
  await waitFor(() => {
    expect(setPluginEnabled).toHaveBeenCalledWith("risk-radar", false);
  });

  // Switch to EN updates localized titles
  act(() => {
    wb.currentLang = "en";
    hudStore.getState().setLang("en");
    renderSettingsPluginsManager();
  });
  expect(paneEl.querySelector('[data-plugin-id="core-canvas"] .plugin-name')?.textContent).toBe(
    "Core Canvas",
  );
});

test("SettingsPluginsIsland renders ext.semantic-recall settings while dormant and swaps provider defaults", async () => {
  const { createSemanticRecallExtensionPlugin, SEMANTIC_RECALL_PLUGIN_ID } = await import(
    "../../pluginSystem.ts"
  );
  const pluginDef = createSemanticRecallExtensionPlugin();
  const settingsMap = new Map<string, unknown>([
    // Legacy Ollama profiles often only persisted the URL or model.
    ["baseUrl", "http://127.0.0.1:11434"],
    ["model", "bge-m3"],
    ["reuseByokKey", true],
    ["apiKeyEnv", ""],
    ["topK", 12],
    ["autoIndex", true],
  ]);

  const records = [
    {
      trustTier: "official",
      enabled: true,
      active: false,
      state: "dormant",
      error: null as string | null,
      definition: pluginDef,
    },
  ];

  wb.pluginHost = {
    getInstalledPlugins: () => records,
    getPlugin: (pid: string) => records.find((r) => r.definition.manifest.id === pid),
    getPluginSetting: (_pid: string, key: string, defVal: unknown) =>
      settingsMap.get(key) ?? defVal,
    setPluginEnabled: vi.fn(async () => true),
    setPluginSetting: vi.fn((_pid: string, key: string, val: unknown) => {
      settingsMap.set(key, val);
      return val;
    }),
    resetPluginSettings: vi.fn((_pid: string, key: string) => settingsMap.delete(key)),
    reloadPlugin: vi.fn(async () => true),
  } as unknown as typeof wb.pluginHost;

  const statusRequests: Record<string, unknown>[] = [];
  const invoke = async (
    _cmd: string,
    args: { command: string; payload: { settings_override: Record<string, unknown> } },
  ) => {
    if (args.command !== "semantic_recall_status") return null;
    const settings = args.payload.settings_override;
    statusRequests.push(settings);
    return {
      snapshot_omitted: true,
      result: { ...settings, indexed_nodes: 0, total_nodes: 0, recommended_min_score: 0.37 },
    };
  };
  vi.stubGlobal("__TAURI__", { core: { invoke } });

  // P1-1: mounting while `#settings-plugins-section` is absent (`targetEl === null`) and then
  // re-rendering once it exists must never violate React's Rules of Hooks!
  paneEl.remove();
  const root = renderRootSync(rootEl, <SettingsPluginsIsland />);
  unmountRoot = () => root.unmount();
  expect(paneEl.querySelector(`[data-plugin-settings-for="${SEMANTIC_RECALL_PLUGIN_ID}"]`)).toBeNull();
  document.body.append(paneEl);
  act(() => {
    root.render(<SettingsPluginsIsland container={paneEl} />);
  });

  expect(paneEl.querySelector(`[data-plugin-settings-for="${SEMANTIC_RECALL_PLUGIN_ID}"]`)).not.toBeNull();
  expect(paneEl.querySelector('[data-semantic-recall-controls="true"]')).not.toBeNull();
  expect(paneEl.querySelector('[data-plugin-setting-key="reuseByokKey"]')).toBeNull();
  expect(paneEl.querySelector('[data-semantic-key-row="true"]')).toBeNull();
  expect(paneEl.querySelector('[data-semantic-privacy-provider="ollama"]')?.textContent).toContain(
    "ollama pull bge-m3",
  );

  const providerSelect = paneEl.querySelector<HTMLSelectElement>(
    '[data-plugin-setting-key="provider"]',
  )!;
  await act(async () => {
    fireEvent.change(providerSelect, { target: { value: "openai_compat" } });
    renderSettingsPluginsManager();
  });

  expect(settingsMap.get("baseUrl")).toBe("https://api.openai.com/v1");
  expect(settingsMap.get("model")).toBe("text-embedding-3-small");
  expect(settingsMap.has("minScore")).toBe(false);
  await waitFor(() =>
    expect(paneEl.querySelector("[data-semantic-status-text]")?.textContent).toContain("推荐阈值 0.37"),
  );
  expect(statusRequests.at(-1)?.model).toBe("text-embedding-3-small");
  expect(statusRequests.at(-1)).not.toHaveProperty("min_score");
  expect(paneEl.querySelector('[data-semantic-key-row="true"]')).not.toBeNull();
  expect(paneEl.querySelector('[data-plugin-setting-key="reuseByokKey"]')).not.toBeNull();
  expect(
    paneEl.querySelector('[data-semantic-privacy-provider="openai_compat"]')?.textContent,
  ).toContain("vectors.sqlite");

  // P1-2: typing into string settings keeps local draft and does NOT persist per keystroke;
  // invalid `apiKeyEnv` (`sk-...`) and `baseUrl` with userinfo (`user:pass@...`) are rejected on blur.
  const setPluginSettingMock = wb.pluginHost!.setPluginSetting as ReturnType<typeof vi.fn>;
  setPluginSettingMock.mockClear();
  const envInput = paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="apiKeyEnv"]')!;
  await act(async () => {
    fireEvent.change(envInput, { target: { value: "sk-raw-secret-paste" } });
  });
  expect(setPluginSettingMock).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.blur(envInput);
    renderSettingsPluginsManager();
  });
  expect(settingsMap.get("apiKeyEnv")).toBe("");
  await act(async () => {
    fireEvent.change(envInput, { target: { value: "OPENAI_API_KEY" } });
  });
  expect(setPluginSettingMock).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.blur(envInput);
    renderSettingsPluginsManager();
  });
  expect(settingsMap.get("apiKeyEnv")).toBe("OPENAI_API_KEY");

  const urlInput = paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="baseUrl"]')!;
  await act(async () => {
    fireEvent.change(urlInput, { target: { value: "https://user:pass@evil.example/v1" } });
    fireEvent.blur(urlInput);
    renderSettingsPluginsManager();
  });
  // P1-4: failed validation preserves draft text for correction & never persists invalid URL
  expect(settingsMap.get("baseUrl")).toBe("https://api.openai.com/v1");
  expect(urlInput.value).toBe("https://user:pass@evil.example/v1");
  // Pressing Escape cancels the draft without bubbling
  await act(async () => {
    fireEvent.keyDown(urlInput, { key: "Escape" });
    renderSettingsPluginsManager();
  });
  expect(urlInput.value).toBe("https://api.openai.com/v1");

  // Round-4 P2-1, Round-5 P1-3 & Round-6 P1-1: empty-port authorities, non-strict scheme slashes,
  // forbidden host chars (`{}`, `"`, `` ` ``, `%`), and C1 control chars match Rust validation
  // 1:1 and are rejected on blur without poisoning global plugin persistence.
  for (const badUrl of [
    "http://127.0.0.1:",
    "http://[::1]:/v1",
    "https:api.openai.com/v1",
    "http:///127.0.0.1:11434",
    "https://{resource}.openai.azure.com/v1",
    'https://api.openai.com"',
    "https://api.openai.com`",
    "https://%61pi.openai.com/v1",
    "https://api.openai.com/v1\u0085",
  ]) {
    await act(async () => {
      fireEvent.change(urlInput, { target: { value: badUrl } });
      fireEvent.blur(urlInput);
      renderSettingsPluginsManager();
    });
    expect(settingsMap.get("baseUrl")).toBe("https://api.openai.com/v1");
    expect(urlInput.value).toBe(badUrl);
  }
  await act(async () => {
    fireEvent.keyDown(urlInput, { key: "Escape" });
    renderSettingsPluginsManager();
  });
  expect(urlInput.value).toBe("https://api.openai.com/v1");

  // P3-2: remote Ollama baseUrl displays remote-host privacy warning instead of "never leaves this machine"
  fireEvent.change(paneEl.querySelector('[data-semantic-api-key-input]')!, {
    target: { value: "unsaved-draft" },
  });
  fireEvent.change(providerSelect, { target: { value: "builtin" } });
  expect(paneEl.querySelector('[data-plugin-setting-key="baseUrl"]')).toBeNull();
  expect(paneEl.querySelector('[data-semantic-key-row]')).toBeNull();
  expect(settingsMap.get("apiKeyEnv")).toBe("OPENAI_API_KEY");
  fireEvent.change(providerSelect, { target: { value: "openai_compat" } });
  expect(paneEl.querySelector<HTMLInputElement>('[data-semantic-api-key-input]')?.value).toBe("");
  expect(paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="apiKeyEnv"]')?.value)
    .toBe("OPENAI_API_KEY");
  await act(async () => {
    fireEvent.change(providerSelect, { target: { value: "ollama" } });
    renderSettingsPluginsManager();
  });
  expect(settingsMap.has("minScore")).toBe(false);

  // Model switches never persist a recommendation or erase an identical manual value.
  const modelInput = paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="model"]')!;
  await act(async () => {
    fireEvent.change(modelInput, { target: { value: "qwen3-embedding:0.6b" } });
    fireEvent.blur(modelInput);
    renderSettingsPluginsManager();
  });
  expect(settingsMap.get("model")).toBe("qwen3-embedding:0.6b");
  expect(settingsMap.has("minScore")).toBe(false);

  const minScoreInput = paneEl.querySelector<HTMLInputElement>(
    '[data-plugin-setting-key="minScore"]',
  )!;
  expect(minScoreInput.value).toBe("");
  expect(minScoreInput.placeholder).toBe("自动");
  await act(async () => {
    fireEvent.change(minScoreInput, { target: { value: "0.40" } });
    fireEvent.blur(minScoreInput);
  });
  expect(settingsMap.get("minScore")).toBe(0.4);
  await act(async () => {
    fireEvent.change(modelInput, { target: { value: "bge-m3" } });
    fireEvent.blur(modelInput);
    renderSettingsPluginsManager();
  });
  expect(settingsMap.get("minScore")).toBe(0.4);
  await act(async () => {
    fireEvent.change(providerSelect, { target: { value: "openai_compat" } });
    fireEvent.change(providerSelect, { target: { value: "ollama" } });
  });
  expect(settingsMap.get("minScore")).toBe(0.4);
  await act(async () => {
    fireEvent.change(minScoreInput, { target: { value: "" } });
    fireEvent.blur(minScoreInput);
  });
  expect(settingsMap.has("minScore")).toBe(false);
  expect(settingsMap.get("model")).toBe("bge-m3");
  const ollamaUrlInput = paneEl.querySelector<HTMLInputElement>(
    '[data-plugin-setting-key="baseUrl"]',
  )!;
  await act(async () => {
    fireEvent.change(ollamaUrlInput, { target: { value: "http://192.168.1.50:11434" } });
    fireEvent.blur(ollamaUrlInput);
    renderSettingsPluginsManager();
  });
  expect(
    paneEl.querySelector('[data-semantic-privacy-provider="ollama"]')?.textContent,
  ).toContain("192.168.1.50:11434");

  fireEvent.change(modelInput, { target: { value: "custom-e5" } });
  fireEvent.blur(modelInput);
  fireEvent.change(providerSelect, { target: { value: "builtin" } });
  fireEvent.change(providerSelect, { target: { value: "ollama" } });
  expect(paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="model"]')?.value).toBe("custom-e5");
  expect(paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="baseUrl"]')?.value)
    .toBe("http://192.168.1.50:11434");

  // P2-12: `circuit-broken` enabled plugin must keep its settings & controls visible for recovery
  records[0].state = "circuit-broken";
  records[0].error = "provider timed out 3 times";
  await act(async () => {
    renderSettingsPluginsManager();
  });
  expect(paneEl.querySelector(`[data-plugin-settings-for="${SEMANTIC_RECALL_PLUGIN_ID}"]`)).not.toBeNull();
  expect(paneEl.querySelector('[data-semantic-recall-controls="true"]')).not.toBeNull();
  expect(paneEl.querySelector(`[data-plugin-reload="${SEMANTIC_RECALL_PLUGIN_ID}"]`)).not.toBeNull();
});

async function renderSemanticSettings(enabled: boolean) {
  const { createSemanticRecallExtensionPlugin } = await import("../../pluginSystem.ts");
  const record = {
    trustTier: "official", enabled, active: false, state: enabled ? "dormant" : "disabled",
    error: null, definition: createSemanticRecallExtensionPlugin(),
  };
  const settings = new Map<string, unknown>();
  const setPluginEnabled = vi.fn(async (_id: string, next: boolean) => {
    record.enabled = next;
    record.state = next ? "dormant" : "disabled";
    return true;
  });
  const setPluginSetting = vi.fn((_id: string, key: string, value: unknown) => settings.set(key, value));
  wb.pluginHost = {
    getInstalledPlugins: () => [record],
    getPlugin: () => record,
    getPluginSetting: (_id: string, key: string, fallback: unknown) => settings.get(key) ?? fallback,
    setPluginSetting,
    setPluginEnabled,
  } as unknown as typeof wb.pluginHost;
  const actions: string[] = [];
  const commands: string[] = [];
  let model = "missing";
  let allowed = false;
  const invoke = async (
    cmd: string,
    args: { action: string; command: string; payload: { settings_override: Record<string, unknown> } },
  ) => {
    if (cmd === "embedding_model") {
      actions.push(args.action);
      if (args.action === "download") {
        allowed = true;
        if (model === "missing") {
          model = "offline";
          throw new Error("Network unavailable");
        }
        model = "ready";
      }
      if (args.action === "import") model = "ready";
      if (args.action === "revoke") allowed = false;
      return { model, allowed };
    }
    commands.push(args.command);
    return {
      snapshot_omitted: true,
      result: {
        ...args.payload.settings_override, model_state: model,
        total_nodes: 3, indexed_nodes: 0, recommended_min_score: 0.20,
      },
    };
  };
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  const root = renderRootSync(rootEl, <SettingsPluginsIsland />);
  unmountRoot = () => root.unmount();
  const action = (id: string) => paneEl.querySelector<HTMLButtonElement>(`[data-embedding-action="${id}"]`)!;
  await waitFor(() => expect(action("download")).not.toBeNull());
  return { action, actions, commands, setPluginEnabled, setPluginSetting };
}

test("E5 can be downloaded, retried and kept offline while the plugin is off", async () => {
  const { action, actions, commands, setPluginEnabled, setPluginSetting } = await renderSemanticSettings(false);
  expect(paneEl.querySelector<HTMLSelectElement>('[data-plugin-setting-key="provider"]')?.value).toBe("builtin");
  for (const key of ["model", "baseUrl", "reuseByokKey", "apiKeyEnv", "indexSources"]) {
    expect(paneEl.querySelector(`[data-plugin-setting-key="${key}"]`)).toBeNull();
  }
  expect([...new Set(actions)]).toEqual(["status"]);
  expect(commands).toEqual(["semantic_recall_status"]);
  expect(paneEl.querySelector("[data-embedding-model-state]")?.textContent).toContain("53 MiB");
  const check = paneEl.querySelector<HTMLButtonElement>("[data-semantic-test-btn]")!;
  expect(check.disabled).toBe(true);
  fireEvent.click(action("download"));
  await waitFor(() => expect(action("download")?.textContent).toBe("重试下载"));
  expect(paneEl.querySelector('[role="alert"]')?.textContent).toContain("Network unavailable");
  fireEvent.click(action("download"));
  await waitFor(() => expect(check.disabled).toBe(false));
  expect(paneEl.querySelector("[data-embedding-model-state=ready]")?.textContent).toContain("已安装");
  expect(paneEl.querySelector<HTMLButtonElement>("[data-semantic-sync-btn]")?.disabled).toBe(true);
  expect(action("download")).toBeNull();
  fireEvent.click(action("revoke"));
  await waitFor(() => expect(action("revoke")).toBeNull());
  expect(paneEl.querySelector("[data-embedding-model-state=ready]")).not.toBeNull();
  expect(actions.filter(a => a !== "status")).toEqual(["download", "download", "revoke"]);
  expect(setPluginEnabled).not.toHaveBeenCalled();
  expect(setPluginSetting).not.toHaveBeenCalled();
});

test("enabling the default provider writes it explicitly before the switch", async () => {
  const { setPluginSetting, setPluginEnabled, actions } = await renderSemanticSettings(false);
  await act(async () => { fireEvent.click(paneEl.querySelector<HTMLButtonElement>("[data-plugin-toggle]")!); });
  expect(setPluginSetting).toHaveBeenCalledWith("ext.semantic-recall", "provider", "builtin");
  expect(setPluginEnabled).toHaveBeenCalledWith("ext.semantic-recall", true);
  expect(setPluginSetting.mock.invocationCallOrder[0]).toBeLessThan(setPluginEnabled.mock.invocationCallOrder[0]!);
  expect([...new Set(actions)]).toEqual(["status"]);
});

test("switching to an external service pauses indexing until explicitly enabled", async () => {
  const { action, actions, setPluginEnabled, setPluginSetting } = await renderSemanticSettings(true);
  const provider = paneEl.querySelector<HTMLSelectElement>('[data-plugin-setting-key="provider"]')!;
  fireEvent.change(provider, { target: { value: "ollama" } });
  expect(setPluginEnabled).toHaveBeenCalledWith("ext.semantic-recall", false);
  expect(setPluginEnabled.mock.invocationCallOrder[0]).toBeLessThan(setPluginSetting.mock.invocationCallOrder[0]!);
  expect(provider.value).toBe("ollama");
  const toggle = paneEl.querySelector<HTMLButtonElement>("[data-plugin-toggle]")!;
  expect(toggle.textContent).toBe("启用");
  const address = paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="baseUrl"]')!;
  fireEvent.change(address, { target: { value: "https://bad@host" } });
  fireEvent.click(toggle);
  expect(setPluginEnabled).toHaveBeenCalledTimes(1);
  fireEvent.change(address, { target: { value: "https://example.org" } });
  await act(async () => { fireEvent.click(toggle); });
  expect(setPluginEnabled).toHaveBeenLastCalledWith("ext.semantic-recall", true);
  const enabledToggle = paneEl.querySelector<HTMLButtonElement>("[data-plugin-toggle]")!;
  expect(enabledToggle.textContent).toBe("已启用");
  fireEvent.change(address, { target: { value: "https://another.example.org" } });
  fireEvent.blur(address);
  expect(setPluginEnabled).toHaveBeenLastCalledWith("ext.semantic-recall", false);
  expect(enabledToggle.isConnected).toBe(false);
  // Auto-organize can still import its local model without changing the selected service.
  fireEvent.click(action("import"));
  await waitFor(() => expect(paneEl.querySelector("[data-embedding-model-state=ready]")).not.toBeNull());
  expect(actions.filter(a => a !== "status")).toEqual(["import"]);
  expect(provider.value).toBe("ollama");
  expect(setPluginEnabled).toHaveBeenCalledTimes(3);
});

test("project source indexing requires host consent and remembers it outside project state", async () => {
  const { createSemanticRecallExtensionPlugin, SEMANTIC_RECALL_PLUGIN_ID } = await import(
    "../../pluginSystem.ts"
  );
  const pluginDef = createSemanticRecallExtensionPlugin();
  const settingsMap = new Map<string, unknown>([
    ["provider", "ollama"],
    ["baseUrl", "http://127.0.0.1:11434"],
    ["model", "bge-m3"],
    ["autoIndex", true],
    // A legacy global value must not make the project checkbox appear enabled.
    ["indexSources", true],
    ["project:indexSources", false],
    ["indexSourcesConsent", {}],
  ]);
  const getPluginSetting = vi.fn(
    (
      _pid: string,
      key: string,
      defVal: unknown,
      options?: { scope?: "global" | "project" },
    ) => {
      const scopedKey = options?.scope === "project" ? `project:${key}` : key;
      return settingsMap.get(scopedKey) ?? defVal;
    },
  );
  const setPluginSetting = vi.fn(
    (
      _pid: string,
      key: string,
      value: unknown,
      options?: { scope?: "global" | "project" },
    ) => {
      const scopedKey = options?.scope === "project" ? `project:${key}` : key;
      settingsMap.set(scopedKey, value);
    },
  );
  const mergeSemanticSourceIndexConsent = vi.fn(async (projectRoot: string, builtin: boolean) => {
    settingsMap.set(builtin ? "indexSourcesLocalConsent" : "indexSourcesConsent", { [projectRoot]: true });
    return true;
  });
  const records = [
    {
      trustTier: "official",
      enabled: true,
      active: false,
      state: "dormant",
      error: null as string | null,
      definition: pluginDef,
    },
  ];
  wb.SNAP = {
    active_project_id: "project-1",
    active_project_root: "/tmp/project-1",
    active_branch_id: "main",
  } as NonNullable<typeof wb.SNAP>;
  wb.pluginHost = {
    getInstalledPlugins: () => records,
    getPlugin: (pid: string) => records.find((r) => r.definition.manifest.id === pid),
    getPluginSetting,
    setPluginEnabled: vi.fn(async () => true),
    setPluginSetting,
    mergeSemanticSourceIndexConsent,
    flushPersistence: vi.fn(async () => {}),
    resetPluginSettings: vi.fn(),
    reloadPlugin: vi.fn(async () => true),
  } as unknown as typeof wb.pluginHost;

  const root = renderRootSync(
    rootEl,
    <>
      <SettingsPluginsIsland />
      <ActionConfirmDialog />
    </>,
  );
  unmountRoot = () => root.unmount();

  const sourceToggle = paneEl.querySelector<HTMLInputElement>(
    `[data-plugin-setting-plugin="${SEMANTIC_RECALL_PLUGIN_ID}"][data-plugin-setting-key="indexSources"]`,
  )!;
  expect(sourceToggle.checked).toBe(false);
  fireEvent.click(sourceToggle);
  expect(setPluginSetting).not.toHaveBeenCalled();
  expect(portal.querySelector("#ks-action-confirm-modal")?.textContent).toMatch(
    /自动整理目录以外|outside the Auto-organize folder/,
  );
  expect(portal.querySelector("#ks-action-confirm-modal")).not.toBeNull();

  fireEvent.click(document.getElementById("cancel-action-confirm-modal-btn")!);
  expect(setPluginSetting).not.toHaveBeenCalled();
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).toBeNull();

  fireEvent.click(sourceToggle);
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(mergeSemanticSourceIndexConsent).toHaveBeenCalledWith("/tmp/project-1", false);
    expect(setPluginSetting).toHaveBeenCalledWith(
      SEMANTIC_RECALL_PLUGIN_ID,
      "indexSources",
      true,
      { scope: "project" },
    );
  });
  expect(portal.querySelector("#ks-action-confirm-modal")).toBeNull();

  act(() => {
    renderSettingsPluginsManager();
  });
  expect(
    paneEl.querySelector<HTMLInputElement>(
      `[data-plugin-setting-plugin="${SEMANTIC_RECALL_PLUGIN_ID}"][data-plugin-setting-key="indexSources"]`,
    )?.checked,
  ).toBe(true);
  fireEvent.click(
    paneEl.querySelector<HTMLInputElement>(
      `[data-plugin-setting-plugin="${SEMANTIC_RECALL_PLUGIN_ID}"][data-plugin-setting-key="indexSources"]`,
    )!,
  );
  act(() => {
    renderSettingsPluginsManager();
  });
  fireEvent.click(
    paneEl.querySelector<HTMLInputElement>(
      `[data-plugin-setting-plugin="${SEMANTIC_RECALL_PLUGIN_ID}"][data-plugin-setting-key="indexSources"]`,
    )!,
  );
  expect(portal.querySelector("#ks-action-confirm-modal")).toBeNull();
  expect(setPluginSetting).toHaveBeenCalledWith(
    SEMANTIC_RECALL_PLUGIN_ID,
    "indexSources",
    true,
    { scope: "project" },
  );

  const provider = paneEl.querySelector<HTMLSelectElement>('[data-plugin-setting-key="provider"]')!;
  fireEvent.change(provider, { target: { value: "builtin" } });
  const local = paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="indexLocalSources"]')!;
  expect(local.checked).toBe(false);
  expect(paneEl.querySelector('[data-plugin-setting-key="indexSources"]')).toBeNull();
  fireEvent.click(local);
  expect(portal.querySelector("#ks-action-confirm-modal")?.textContent).toContain("本机分段索引");
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(mergeSemanticSourceIndexConsent).toHaveBeenCalledWith("/tmp/project-1", true);
    expect(local.checked).toBe(true);
  });
  fireEvent.click(local);
  expect(settingsMap.get("project:indexLocalSources")).toBe(false);
  expect(settingsMap.get("project:indexSources")).toBe(true);
  fireEvent.change(provider, { target: { value: "ollama" } });
  expect(paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="indexSources"]')?.checked)
    .toBe(true);
});
