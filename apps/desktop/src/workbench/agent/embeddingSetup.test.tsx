import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { KeystavePluginHost, createSemanticRecallExtensionPlugin, SEMANTIC_RECALL_PLUGIN_ID as ID } from "../../pluginSystem.ts";
import { wb } from "../core/state.ts";
import {
  chooseEmbeddingKeywords, currentEmbeddingChoice, embeddingSetupStore as store, installEmbeddingModel,
  refreshEmbeddingSetup, rememberEmbeddingChoice, revokeEmbeddingDownload,
} from "./embeddingSetup.ts";

const originalHost = wb.pluginHost;
const scope = { scope: "global" } as const;
const saveGlobal = vi.fn();
let host: KeystavePluginHost;
let status: { model: string; allowed: boolean };
const invoke = vi.fn(async (cmd: string, { action }: {action: string}) => {
  expect(cmd).toBe("embedding_model");
  if (action === "import" || action === "download") status.model = "ready";
  if (action === "download") status.allowed = true;
  if (action === "revoke") status.allowed = false;
  return { ...status } as typeof status | null;
});
const actions = () => invoke.mock.calls.map(([, { action }]) => action);

beforeEach(async () => {
  store.setState(store.getInitialState(), true);
  status = { model: "missing", allowed: false };
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  host = wb.pluginHost = new KeystavePluginHost({
    getLang: () => "en",
    getSnapshot: () => ({}),
    getSelectedNodeIds: () => [],
    getHoveredNodeId: () => null,
    getViewportState: () => ({}),
    persistenceBackend: {
      load: async () => ({
        global: { version: 1, enabledMap: {}, settings: {}, kv: {} },
        project: { version: 1, settings: {}, kv: {} },
        projectId: null, projectRoot: null,
      }),
      saveGlobal, saveProject: vi.fn(),
    },
  } as unknown as ConstructorParameters<typeof KeystavePluginHost>[0]);
  host.registerBuiltinPlugins([createSemanticRecallExtensionPlugin()]);
  await host.hydratePersistenceFromHost(null);
  await refreshEmbeddingSetup();
});

afterEach(async () => {
  await host.flushPersistence();
  wb.pluginHost = originalHost;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("status, deferring setup and a cancelled picker never authorize a download or enable recall", async () => {
  rememberEmbeddingChoice("later");
  invoke.mockResolvedValueOnce(null);
  expect(await installEmbeddingModel("import", true)).toBe(false);
  expect(actions()).toEqual(["status", "import", "status"]);
  expect(host.getPlugin(ID)?.enabled).toBe(false);
  expect(store.getState()).toMatchObject({ choice: "later", error: "", allowed: false });
});

test("a failed package leaves an existing service active and a status error can recover", async () => {
  host.setPluginSetting(ID, "baseUrl", "http://localhost:11434", scope);
  await host.setPluginEnabled(ID, true);
  invoke.mockRejectedValueOnce(new Error("invalid ZIP"));
  expect(await installEmbeddingModel("import", true)).toBe(false);
  expect(store.getState()).toMatchObject({ choice: "service", error: "invalid ZIP", busy: false });
  invoke.mockRejectedValueOnce(new Error("host offline"));
  await refreshEmbeddingSetup();
  expect(store.getState().loaded).toBe(false);
  expect(store.getState().error).toBeTruthy();
  await refreshEmbeddingSetup();
  expect(store.getState()).toMatchObject({ loaded: true, error: "", choice: "service" });
});

test.each(["download", "import"] as const)("organizer %s does not enable Chat or MCP until explicitly selected", async source => {
  expect(await installEmbeddingModel(source, false)).toBe(true);
  expect(store.getState()).toMatchObject({ model: "ready", allowed: source === "download" });
  expect(host.getPlugin(ID)?.enabled).toBe(false);
  expect(await installEmbeddingModel("cached", true)).toBe(true);
  expect(currentEmbeddingChoice()).toBe("builtin");
  expect(saveGlobal.mock.lastCall?.[0]).toMatchObject({
    enabledMap: { [ID]: true }, settings: { [ID]: { provider: "builtin", setupChoice: "builtin" } },
  });
  expect(await revokeEmbeddingDownload()).toBe(true);
  expect(store.getState()).toMatchObject({ choice: "builtin", allowed: false, model: "ready" });
  expect(await chooseEmbeddingKeywords()).toBe(true);
  expect(currentEmbeddingChoice()).toBe("keywords");
  expect(host.getPlugin(ID)?.enabled).toBe(false);
  expect(actions().filter(a => a === "download" || a === "import")).toEqual([source]);
});

test("finishing a guide download never overrides a new service and duplicate clicks are ignored", async () => {
  let finish!: (value: typeof status) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const install = installEmbeddingModel("download", true);
  await vi.waitFor(() => expect(actions()).toContain("download"));
  expect(await installEmbeddingModel("import", true)).toBe(false);
  host.setPluginSetting(ID, "provider", "openai_compat", scope);
  await host.setPluginEnabled(ID, true);
  status = { model: "ready", allowed: true };
  finish(status);
  expect(await install).toBe(false);
  expect(actions()).not.toContain("import");
  expect(currentEmbeddingChoice()).toBe("service");
  expect(host.getPluginSetting(ID, "provider", "", scope)).toBe("openai_compat");
});
