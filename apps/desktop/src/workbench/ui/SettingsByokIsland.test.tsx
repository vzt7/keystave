import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Toaster, toast } from "#components/ui/toast";
import { HUD_PORTAL_ID } from "#lib/portal";
import { effortOptions, effortRequestFields, effortStore, installEffortCatalog, setEffort } from "../../reasoningEffort.ts";
import { syncModelCatalog } from "../settings/byokProbe.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import {
  resetByokSyncStateForTest,
  saveByokSettings,
  selectByokProjectPolicy,
  selectByokScopeTab,
  setByokApiKey,
  setByokBaseUrl,
  addByokModels,
  removeByokModel,
  selectByokActiveModel,
  syncByokSettingsAndRuntimeUi,
} from "../settings/byokSettings.ts";
import { byokSettingsStore, resetByokSettingsStoreForTest } from "../settings/byokSettingsStore.ts";
import { closeSettingsModal, openSettingsModalAtTab, setActiveSettingsTab } from "../settings/settingsModal.ts";
import { SettingsByokIsland } from "./SettingsByokIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

let calls: RecordedIpc[] = [];

function makeSnapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    active_project_id: "alpha-proj",
    active_file_path: "sources/notes.md",
    agent_permission: "confirm_risky",
    projects: [
      {
        project_id: "alpha-proj",
        name: "Alpha Project",
        root_dir: "/tmp/alpha",
        case_count: 1,
        source_count: 1,
        principle_count: 0,
        last_opened_at: "2026-01-01T00:00:00Z",
      },
    ],
    byok: {
      byok_configured: false,
      project_override_enabled: false,
      api_key_env_present: false,
      global_config: {
        enabled: false,
        provider: "openai-compatible",
        model: "",
        models: [],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_env: "",
        api_key_set: false,
        api_key_hint: null,
        api_key_available: false,
        api_key_source: "none",
      },
      project_config: {
        enabled: false,
        provider: "openai-compatible",
        model: "",
        models: [],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_env: "",
        api_key_set: false,
        api_key_hint: null,
        api_key_available: false,
        api_key_source: "none",
      },
      effective_config: {
        enabled: false,
        provider: "openai-compatible",
        model: "",
        models: [],
        base_url: "http://127.0.0.1:11434/v1",
        api_key_env: "",
        api_key_set: false,
        api_key_hint: null,
        api_key_available: false,
        api_key_source: "none",
      },
    },
    ...overrides,
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  wb.currentLang = "zh";
  wb.activeByokScopeTab = "global";
  wb.activeProjectByokPolicy = "inherit";
  wb.byokRemoteModels = null;
  wb.byokCatalog = null;
  hudStore.getState().setLang("zh");
  resetByokSyncStateForTest();
  resetByokSettingsStoreForTest();

  document.body.innerHTML = `
    <div id="ks-settings-modal" data-byok-scope-view="global">
      <div id="settings-byok-section" data-react-island="settings-byok"></div>
    </div>
    <div id="${HUD_PORTAL_ID}"></div>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          const command = String(args.command ?? "");
          const payload = (args.payload ?? {}) as Record<string, unknown>;
          calls.push({ command, payload });
          return { snapshot_omitted: true, result: null, error: null };
        }
        calls.push({ command: cmd, payload: args });
        if (cmd === "byok_catalog_models") {
          return { provider_id: "openai", provider_name: "OpenAI", models: [] };
        }
        if (cmd === "byok_list_models") {
          return ["gpt-4.1", "gpt-4.1-mini"];
        }
        if (cmd === "byok_test_connection") {
          return { ok: true, status: 200, latency_ms: 145, message: "" };
        }
        return wb.SNAP;
      },
    },
  };

  wb.SNAP = makeSnapshot();
  syncByokSettingsAndRuntimeUi(true);
});

afterEach(() => {
  act(() => {
    toast.close();
  });
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = null;
  resetByokSyncStateForTest();
  resetByokSettingsStoreForTest();
  effortStore.setState(effortStore.getInitialState(), true);
});

const byId = (id: string) => document.getElementById(id)!;
const click = (id: string) => fireEvent.click(byId(id));
const fill = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
async function choose(id: string, name: string) {
  click(id);
  const item = await waitFor(() => {
    const found = Array.from(document.querySelectorAll('[role="option"]')).find(el => el.textContent === name);
    if (!found) throw new Error("Missing option " + name);
    return found;
  });
  fireEvent.pointerDown(item);
  fireEvent.mouseUp(item);
  fireEvent.click(item);
}
function manual(id: string) {
  click("byok-add-model-btn");
  click("byok-manual");
  fill("settings-byok-model-input", id);
  click("byok-confirm-manual");
}

test("the composer and active connection show the selected model without counting alternatives", () => {
  document.body.insertAdjacentHTML("beforeend", `
    <span id="agent-model-pill-label"></span>
    <span id="agent-model-scope-tag" class="is-unconfigured"></span>
  `);
  const byok = wb.SNAP!.byok!;
  byok.byok_configured = true;
  byok.effective_config = {
    ...byok.effective_config, enabled: true, provider: "openai",
    model: "gpt-4.1", models: ["gpt-4.1", "gpt-4.1-mini"],
  };
  byok.global_config = byok.effective_config;
  syncByokSettingsAndRuntimeUi();
  render(<SettingsByokIsland />);
  expect(document.getElementById("agent-model-pill-label")?.textContent).toBe("gpt-4.1");
  expect(document.getElementById("agent-model-scope-tag")?.classList.contains("is-unconfigured")).toBe(false);
  expect(byId("byok-edit-connection").textContent).toContain("OpenAI");
  expect(document.querySelector('.ks-byok-choice[aria-pressed="true"]')?.getAttribute("data-model-id")).toBe("gpt-4.1");
  expect(document.getElementById("byok-model-search")).toBeNull();
});

test("relocating the same project clears the previous directory's unsaved BYOK key", () => {
  wb.activeByokScopeTab = "project";
  syncByokSettingsAndRuntimeUi(true);
  byokSettingsStore.setState({ apiKey: "unsaved-draft" });
  wb.SNAP = makeSnapshot({ active_project_root: "/new-directory" });
  syncByokSettingsAndRuntimeUi();
  expect(byokSettingsStore.getState().apiKey).toBe("");
});

test("local settings never fill in or save an assumed model when switching presets", async () => {
  render(<><SettingsByokIsland /><Toaster /></>);
  click("byok-edit-connection");
  await choose("settings-byok-provider-select", "OpenAI");
  await choose("settings-byok-provider-select", "OpenAI 兼容服务");
  click("byok-done");
  await waitFor(() => expect(byokSettingsStore.getState().fetchingModels).toBe(false));
  expect(byokSettingsStore.getState()).toMatchObject({ activeModel: "", models: [] });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  expect(byokSettingsStore.getState().probeStatus.state).toBe("error");
  expect(calls.some(c => c.command === "configure_byok_provider")).toBe(false);
});

test("SettingsByokIsland preserves an unlisted manual ID until corrected, saves and clears the ephemeral key", async () => {
  render(<><SettingsByokIsland /><Toaster /></>);
  expect(document.getElementById("byok-effective-dot")).toBeNull();
  expect(document.querySelectorAll("#byok-model-list [data-model-id]")).toHaveLength(0);
  click("byok-edit-connection");
  await choose("settings-byok-provider-select", "OpenAI");
  expect((byId("settings-byok-baseurl-input") as HTMLInputElement).value).toBe("https://api.openai.com/v1");
  click("byok-done");
  manual("retired-cloud-model");
  click("settings-byok-save-btn");
  await waitFor(() => expect(byId("byok-probe-status").dataset.state).toBe("error"));
  expect(byokSettingsStore.getState().activeModel).toBe("retired-cloud-model");
  expect(calls.some(c => c.command === "configure_byok_provider")).toBe(false);
  act(() => removeByokModel("retired-cloud-model"));
  manual("gpt-4.1");

  // Enter an ephemeral API key, click Save, verify loading state while IPC is pending and toast on resolve
  let resolveSave!: (val: unknown) => void;
  const tauri = (window as unknown as {
    __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
  }).__TAURI__;
  const baseInvoke = tauri.core.invoke;
  tauri.core.invoke = (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "dispatch_ipc" && String(args.command ?? "") === "configure_byok_provider") {
      calls.push({
        command: "configure_byok_provider",
        payload: (args.payload ?? {}) as Record<string, unknown>,
      });
      return new Promise((resolve) => {
        resolveSave = resolve;
      });
    }
    return baseInvoke(cmd, args);
  };

  click("byok-edit-connection");
  fireEvent.change(document.getElementById("settings-byok-apikey-input")!, {
    target: { value: "sk-ephemeral-test-secret" },
  });
  click("byok-done");
  click("settings-byok-save-btn");

  const saveBtn = document.getElementById("settings-byok-save-btn") as HTMLButtonElement;
  expect(saveBtn.disabled).toBe(true);
  expect(saveBtn.getAttribute("aria-busy")).toBe("true");
  expect(saveBtn.querySelector(".ks-byok-save-icon")).not.toBeNull();
  expect(document.getElementById("settings-byok-save-label")?.textContent).toBe("保存设置");

  // Changing a credential invalidates the previous list, so wait for validation first.
  await waitFor(() => expect(resolveSave).toBeTypeOf("function"));
  await act(async () => {
    resolveSave({ snapshot_omitted: true, result: null, error: null });
  });
  // Minimum busy hold keeps the spinner steady briefly instead of flickering away immediately.
  expect(saveBtn.disabled).toBe(true);
  expect(saveBtn.getAttribute("aria-busy")).toBe("true");

  await waitFor(() => {
    expect(saveBtn.disabled).toBe(false);
  });
  expect(saveBtn.getAttribute("aria-busy")).toBe("false");
  expect(document.getElementById("settings-byok-save-label")?.textContent).toBe("保存设置");

  const saveCall = calls.find((c) => c.command === "configure_byok_provider");
  expect(saveCall?.payload).toMatchObject({
    scope: "global",
    enabled: true,
    override_global: false,
    provider: "openai",
    model: "gpt-4.1",
    models: ["gpt-4.1"],
    base_url: "https://api.openai.com/v1",
    api_key: "sk-ephemeral-test-secret",
  });
  expect(byokSettingsStore.getState().apiKey).toBe("");
  click("byok-edit-connection");
  expect((document.getElementById("settings-byok-apikey-input") as HTMLInputElement).value).toBe("");

  const portal = document.getElementById(HUD_PORTAL_ID)!;
  expect(portal.querySelector('[data-slot="toast-badge"]')?.getAttribute("data-tone")).toBe("success");
  expect(portal.querySelector('[data-slot="toast-title"]')?.textContent).toBe("已保存全局模型设置");
});

test("SettingsByokIsland toggles project scope inherit vs custom and updates agent permission via Base UI Select", async () => {
  render(<SettingsByokIsland />);

  // Switch to project tab -> inherits global by default and updates modal slider attribute
  fireEvent.click(document.querySelector('[data-byok-scope-tab="project"]')!);
  expect(document.getElementById("ks-settings-modal")?.getAttribute("data-byok-scope-view")).toBe("project");
  expect(byId("byok-project-inherited-card")).not.toBeNull();
  expect(byId("byok-edit-connection")).toBeNull();
  fireEvent.click(document.querySelector('[data-byok-proj-policy="custom"]')!);
  expect(byId("byok-project-inherited-card")).toBeNull();
  click("byok-edit-connection");
  expect(byId("byok-copy-from-global-btn")).not.toBeNull();
  click("byok-done");

  // Open Base UI Select for agent permission and choose "read_only"
  const permTrigger = document.getElementById("settings-agent-permission-select")!;
  fireEvent.click(permTrigger);
  const readOnlyOpt = await waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    const match = items.find((el) => el.textContent?.includes("只读"));
    if (!match) throw new Error("read_only option not rendered yet");
    return match;
  });
  await act(async () => {
    fireEvent.pointerDown(readOnlyOpt);
    fireEvent.mouseUp(readOnlyOpt);
    fireEvent.click(readOnlyOpt);
  });

  await waitFor(() => {
    expect(calls.some((c) => c.command === "set_agent_permission")).toBe(true);
  });
  const permCall = calls.find((c) => c.command === "set_agent_permission");
  expect(permCall?.payload).toMatchObject({ level: "read_only" });
});

test("SettingsByokIsland supports env-var API key mode, rejects raw secrets as env names, and displays secret storage status", async () => {
  wb.SNAP = makeSnapshot({
    byok: {
      ...makeSnapshot().byok!,
      secret_storage: {
        backend: "macos_keychain",
        encrypted: true,
        store_file: "secrets.enc",
      },
    },
  });
  syncByokSettingsAndRuntimeUi(true);

  render(<SettingsByokIsland />);

  manual("gpt-4.1");
  click("byok-edit-connection");
  const statusEl = document.getElementById("byok-secret-storage-status")!;
  expect(statusEl.getAttribute("data-encrypted")).toBe("true");
  expect(statusEl.getAttribute("data-storage-backend")).toBe("macos_keychain");
  expect(statusEl.textContent).toContain("AES-256-GCM");

  // Unified API Key input well houses both the input and Key | Env Var mode switch.
  const keyWell = document.querySelector(".ks-byok-key-well");
  expect(keyWell?.contains(document.getElementById("settings-byok-apikey-input"))).toBe(true);
  expect(keyWell?.contains(document.getElementById("byok-key-mode-switch"))).toBe(true);

  // Switch to Environment Variable mode -> footer switches to env-only no-secret-on-disk indicator.
  await choose("byok-key-mode-switch", "环境变量");
  const envInput = document.getElementById("settings-byok-keyenv-input") as HTMLInputElement;
  expect(keyWell?.contains(envInput)).toBe(true);
  expect(envInput.type).toBe("text");
  expect(envInput.value).toBe("OPENAI_API_KEY");
  expect(document.getElementById("byok-secret-storage-status")?.getAttribute("data-storage-backend")).toBe("env");

  // Switching provider preset in env mode keeps the standard environment variable name.
  await choose("settings-byok-provider-select", "OpenAI 兼容服务");
  expect(envInput.value).toBe("OPENAI_API_KEY");

  // Empty env var blocks save & enable toggle without mutating `enabled`.
  fill("settings-byok-keyenv-input", "   ");
  click("byok-done");
  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  expect(byokSettingsStore.getState().enabled).toBe(false);
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);

  // Pasting a raw `sk-...` key into the env var field is blocked client-side before IPC and surfaces inline error.
  click("byok-edit-connection");
  fill("settings-byok-keyenv-input", "sk-raw-secret-mistake");
  click("byok-done");
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);
  const probeStatus = document.getElementById("byok-probe-status");
  expect(probeStatus?.getAttribute("data-state")).toBe("error");
  expect(probeStatus?.hidden).toBe(false);
  const saveBtn = document.getElementById("settings-byok-save-btn") as HTMLButtonElement;
  expect(saveBtn.disabled).toBe(false);
  expect(saveBtn.getAttribute("aria-busy")).toBe("false");

  // Entering a valid env var name clears the inline error and dispatches `api_key_env` with no `api_key`.
  click("byok-edit-connection");
  fill("settings-byok-keyenv-input", "MY_CUSTOM_OPENAI_KEY");
  click("byok-done");
  click("settings-byok-save-btn");
  await waitFor(() => expect(calls.some(c => c.command === "configure_byok_provider")).toBe(true));
  const saveCall = calls.find((c) => c.command === "configure_byok_provider");
  expect(saveCall?.payload.api_key).toBeUndefined();
  expect(saveCall?.payload.api_key_env).toBe("MY_CUSTOM_OPENAI_KEY");
  expect(probeStatus?.getAttribute("data-state")).not.toBe("error");
  await waitFor(() => {
    expect(byokSettingsStore.getState().saving).toBe(false);
  });
  expect(byId("settings-byok-save-btn").getAttribute("aria-busy")).toBe("false");
});

test.each(["global", "project"] as const)("%s keeps non-secret edits when enabling or saving fails", async scope => {
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          const command = String(args.command ?? "");
          const payload = (args.payload ?? {}) as Record<string, unknown>;
          calls.push({ command, payload });
          return {
            snapshot_omitted: true,
            result: null,
            error: "Secret store error: macOS Keychain is locked",
          };
        }
        return null;
      },
    },
  };

  if (scope === "project") selectByokProjectPolicy("custom");
  const baseUrl = "http://127.0.0.1:9901/v1";
  setByokBaseUrl(baseUrl);
  addByokModels(["draft-model"]);
  setByokApiKey("temporary-key");
  render(<SettingsByokIsland />);
  expect(byokSettingsStore.getState().enabled).toBe(false);

  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  await waitFor(() => {
    expect(byokSettingsStore.getState()).toMatchObject({
      enabled: false, baseUrl, activeModel: "draft-model", apiKey: "", saving: false,
    });
  });

  // Saving directly surfaces the host error inline and leaves the save button idle.
  calls = [];
  act(() => setByokApiKey("new-key"));
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  await waitFor(() => {
    expect(document.getElementById("byok-probe-status")?.getAttribute("data-state")).toBe("error");
  });
  expect(document.getElementById("byok-probe-status")?.textContent).toContain("Keychain is locked");
  expect(byokSettingsStore.getState()).toMatchObject({ scopeTab: scope, baseUrl, activeModel: "draft-model", apiKey: "" });
  expect(calls.find(c => c.command === "configure_byok_provider")?.payload).toMatchObject({
    scope, base_url: baseUrl, model: "draft-model", api_key: "new-key",
  });
  await waitFor(() => {
    expect(byokSettingsStore.getState().saving).toBe(false);
  });
  expect(byId("settings-byok-save-btn").getAttribute("aria-busy")).toBe("false");
});

test("SettingsByokIsland master toggle on Project Inherit preserves Global api_key_env instead of clobbering with project draft", async () => {
  const base = makeSnapshot();
  wb.SNAP = makeSnapshot({
    byok: {
      ...base.byok!,
      byok_configured: true,
      project_override_enabled: false,
      global_config: {
        enabled: true,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1"],
        base_url: "https://api.openai.com/v1",
        api_key_env: "OPENAI_API_KEY",
        api_key_set: false,
        api_key_available: true,
      },
      effective_config: {
        enabled: true,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1"],
        base_url: "https://api.openai.com/v1",
        api_key_env: "OPENAI_API_KEY",
        api_key_set: false,
        api_key_available: true,
      },
    },
  });
  syncByokSettingsAndRuntimeUi(true);

  render(<SettingsByokIsland />);
  // Switch to Project tab (defaults to Inherit) and click the master toggle.
  fireEvent.click(document.querySelector('[data-byok-scope-tab="project"]')!);
  expect(byId("byok-project-inherited-card")).not.toBeNull();
  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  const toggleCall = calls.find((c) => c.command === "configure_byok_provider");
  expect(toggleCall?.payload).toMatchObject({
    scope: "global",
    enabled: false,
    provider: "openai",
    model: "",
    base_url: "https://api.openai.com/v1",
    api_key_env: "OPENAI_API_KEY",
  });
  expect(toggleCall?.payload.api_key).toBeUndefined();
});

test("switching providers or editing a URL clears the typed key, model list and old test status", async () => {
  render(<SettingsByokIsland />);
  click("byok-edit-connection");
  const key = document.getElementById("settings-byok-apikey-input") as HTMLInputElement;
  const url = document.getElementById("settings-byok-baseurl-input")!;
  fireEvent.change(key, { target: { value: "test-key" } });
  await choose("settings-byok-provider-select", "OpenAI");
  expect(key.value).toBe("");
  await waitFor(() => expect(byokSettingsStore.getState().fetchingModels).toBe(false));
  fireEvent.change(key, { target: { value: "different-key" } });
  fireEvent.change(url, { target: { value: "https://example.invalid/v1" } });
  expect(key.value).toBe("");
  expect(byokSettingsStore.getState().models).toEqual([]);
  expect(wb.byokRemoteModels).toBeNull();
  fireEvent.blur(url);
  await waitFor(() => expect(byokSettingsStore.getState().fetchingModels).toBe(false));
  const lists = calls.filter(c => c.command === "byok_list_models");
  expect(lists).toHaveLength(2);
  expect(lists.map(c => (c.payload.draft as Record<string, unknown>).api_key)).toEqual([undefined, undefined]);
  expect(lists[1].payload.draft).toMatchObject({ base_url: "https://example.invalid/v1", api_key_env: "" });
});

test("overlapping fetch and connection test release their own buttons and edits expire results", async () => {
  render(<SettingsByokIsland />);
  const state = byokSettingsStore.getState;
  click("byok-edit-connection");
  const key = document.getElementById("settings-byok-apikey-input")!;
  act(() => addByokModels(["example-model", "edited-model"]));
  const testBtn = document.getElementById("byok-test-connection-btn")!;
  let finish!: (models: string[]) => void;
  const tauri = (window as unknown as { __TAURI__: { core: {
    invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  } } }).__TAURI__;
  const original = tauri.core.invoke;
  tauri.core.invoke = (cmd, args) => cmd === "byok_list_models"
    ? new Promise(resolve => { finish = resolve; }) : original(cmd, args);
  fireEvent.change(key, { target: { value: "test-key" } });
  fireEvent.blur(key);
  fireEvent.click(testBtn);
  expect(state().fetchingModels && state().testingConnection).toBe(true);
  await waitFor(() => expect(state().probeStatus.state).toBe("ok"));
  const status = state().probeStatus;
  await act(async () => finish(["another-model"]));
  expect(state().fetchingModels || state().testingConnection).toBe(false);
  expect(state().probeStatus).toEqual(status);
  act(() => selectByokActiveModel("edited-model"));
  expect(state().probeStatus.state).toBe("idle");
  fireEvent.click(testBtn);
  fireEvent.change(key, { target: { value: "edited-key" } });
  expect(state().testingConnection).toBe(false);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
  expect(state().probeStatus.state).toBe("idle");
});

test("model drafts stay separate across settings tabs and policies and expire on close", async () => {
  const state = byokSettingsStore.getState;
  openSettingsModalAtTab("byok");
  setByokBaseUrl("http://127.0.0.1:9918/v1");
  addByokModels(["global-draft"]);
  setByokApiKey("temporary-key");
  setActiveSettingsTab("byok");
  expect(state().apiKey).toBe("temporary-key");
  setActiveSettingsTab("mcp");
  setActiveSettingsTab("byok");
  expect(state()).toMatchObject({ activeModel: "global-draft", apiKey: "" });
  selectByokScopeTab("project");
  selectByokProjectPolicy("custom");
  setByokBaseUrl("http://127.0.0.1:9919/v1");
  addByokModels(["project-draft"]);
  setByokApiKey("temporary-key");
  selectByokProjectPolicy("inherit");
  expect(state().drafts.project).not.toHaveProperty("apiKey");
  await saveByokSettings();
  const save = calls.find(c => c.command === "configure_byok_provider")!;
  expect(save.payload).toMatchObject({ scope: "project", override_global: false });
  expect(save.payload).toMatchObject({ model: "", models: [] });
  expect(save.payload.api_key).toBeUndefined();
  selectByokScopeTab("global");
  expect(state()).toMatchObject({ baseUrl: "http://127.0.0.1:9918/v1", activeModel: "global-draft" });
  selectByokScopeTab("project");
  selectByokProjectPolicy("custom");
  syncByokSettingsAndRuntimeUi();
  expect(state()).toMatchObject({ baseUrl: "http://127.0.0.1:9919/v1", activeModel: "project-draft", apiKey: "" });
  closeSettingsModal();
  expect(state()).toMatchObject({ drafts: {}, projectPolicy: "inherit", activeModel: "", apiKey: "" });
});

test("a parked model draft cannot follow a project to a different directory", () => {
  selectByokProjectPolicy("custom");
  addByokModels(["draft"]);
  selectByokScopeTab("global");
  expect(byokSettingsStore.getState().drafts.project?.activeModel).toBe("draft");
  wb.SNAP = makeSnapshot({ active_project_root: "/other" });
  syncByokSettingsAndRuntimeUi();
  selectByokProjectPolicy("custom");
  expect(byokSettingsStore.getState().activeModel).toBe("");
});

test("a rejected IPC request releases Save and keeps a retryable form without the key", async () => {
  const tauri = (window as unknown as {
    __TAURI__: { core: { invoke: (cmd: string) => Promise<unknown> } };
  }).__TAURI__;
  const invoke = tauri.core.invoke;
  tauri.core.invoke = async () => { throw new Error("bridge disconnected"); };
  setByokBaseUrl("http://127.0.0.1:9901/v1");
  addByokModels(["draft-model"]);
  setByokApiKey("temporary-key");
  await saveByokSettings();
  expect(byokSettingsStore.getState()).toMatchObject({
    saving: false, activeModel: "draft-model", apiKey: "", probeStatus: { state: "error" },
  });
  tauri.core.invoke = invoke;
  await saveByokSettings();
  const save = calls.find(c => c.command === "configure_byok_provider")!;
  expect(save.payload).toMatchObject({ model: "draft-model", base_url: "http://127.0.0.1:9901/v1" });
  expect(save.payload.api_key).toBeUndefined();
});

function catalog(updated_at: number, values: string[], stale = false) {
  return { updated_at, stale, effort: {
    "provider-a": { api: "https://gateway.test/a", models: { "new-id": values, "switch-only": [] } },
    "provider-b": { api: "https://gateway.test/b", models: { "new-id": ["none", "high"], "switch-only": ["low", "high"] } },
  } };
}

test("catalog update refreshes both scopes without probing the endpoint or overwriting a draft", async () => {
  const base = "https://gateway.test/a";
  installEffortCatalog(catalog(20, ["low", "high"]));
  setEffort("openai-compatible", "new-id", "chat", "high", base);
  setEffort("openai-compatible", "new-id", "extract", "low", base);
  byokSettingsStore.setState({ baseUrl: base, activeModel: "unsaved", apiKey: "draft-key" });
  const tauri = (window as unknown as { __TAURI__: { core: {
    invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  } } }).__TAURI__;
  const original = tauri.core.invoke;
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>(resolve => { finish = resolve; });
  tauri.core.invoke = async (cmd, args) => {
    if (cmd !== "byok_effort_catalog") return original(cmd, args);
    calls.push({ command: cmd, payload: args });
    return pending;
  };
  render(<><SettingsByokIsland /><Toaster /></>);
  const button = document.getElementById("byok-update-catalog-btn") as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(calls).toEqual([{ command: "byok_effort_catalog", payload: { known: 20, action: "manual" } }]);
  await act(async () => finish(catalog(30, ["low", "medium"])));
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(calls.map(c => c.command)).toEqual(["byok_effort_catalog", "byok_catalog_models"]);
  expect(byokSettingsStore.getState()).toMatchObject({ activeModel: "unsaved", apiKey: "draft-key" });
  expect(document.querySelector("#settings-model-catalog time")?.getAttribute("datetime")).toBe(new Date(30_000).toISOString());
  expect(installEffortCatalog(catalog(15, ["low", "high"]))).toBe(false);
  expect(effortOptions("openai-compatible", "new-id", base)?.levels).toEqual(["low", "medium"]);
  expect(effortOptions("openai-compatible", "new-id", "https://gateway.test/b/")?.levels).toEqual(["none", "high"]);
  expect(effortOptions("openai-compatible", "switch-only", base)).toBeNull();
  expect(effortRequestFields("openai-compatible", "new-id", "chat", base)).toEqual({});
  expect(effortRequestFields("openai-compatible", "new-id", "extract", base)).toEqual({ reasoning_effort: "low" });
  tauri.core.invoke = async () => { throw new Error("offline"); };
  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(effortStore.getState().updatedAt).toBe(30);
  expect(document.body.textContent).toContain("更新失败，已保留当前目录");
  setEffort("openai-compatible", "new-id", "chat", null, base);
  setEffort("openai-compatible", "new-id", "extract", null, base);
});

test("a stale local catalog is immediately usable while an automatic update is pending", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>(resolve => { finish = resolve; });
  const actions: unknown[] = [];
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: {
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== "byok_effort_catalog") throw new Error(cmd);
      actions.push(args.action);
      return args.action === "local" ? catalog(10, ["low", "high"], true) : pending;
    },
  } };
  await syncModelCatalog("local");
  expect(actions).toEqual(["local", "auto"]);
  expect(effortStore.getState().updatedAt).toBe(10);
  expect(effortOptions("openai-compatible", "provider-a/new-id")?.levels).toEqual(["low", "high"]);
  finish(catalog(20, ["low", "medium", "high"]));
  await waitFor(() => expect(effortStore.getState().updatedAt).toBe(20));
});

test("three rows stay compact, a fourth enables keyboard search and only an explicit choice changes the default", () => {
  addByokModels(["gpt-main", "gpt-mini", "llama"]);
  render(<SettingsByokIsland />);
  const rows = () => Array.from(document.querySelectorAll("[data-model-id]"), el => el.getAttribute("data-model-id"));
  expect(rows()).toHaveLength(3);
  expect(byId("byok-model-search")).toBeNull();
  act(() => addByokModels(["api/deepseek-v4.1-flash", "api/deepseek-v4-pro"]));
  const initial = ["api/deepseek-v4.1-flash", "api/deepseek-v4-pro", "gpt-main"];
  expect(rows()).toEqual(initial);
  const field = byId("byok-model-search");
  fill("byok-model-search", "DEEPseek v4");
  expect(rows()).toHaveLength(2);
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  fireEvent.keyDown(field, { key: "Escape", keyCode: 229 });
  expect(rows()).toHaveLength(2);
  expect(byokSettingsStore.getState().activeModel).toBe("gpt-main");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(document.querySelector('.ks-byok-item[data-highlighted="true"]')).toBeNull();
  fill("byok-model-search", "deepseek v4");
  fireEvent.keyDown(field, { key: "ArrowUp" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(byokSettingsStore.getState().activeModel).toBe("api/deepseek-v4-pro");
  expect(rows()).toEqual(initial.slice(0, 2));
  expect(byId("byok-model-search")).toHaveProperty("value", "deepseek v4");
  fill("byok-model-search", "no such");
  expect(rows()).toHaveLength(0);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(rows()).toEqual(initial);
  expect(calls).toEqual([]);
});

test("changing the default in the full list keeps the page, order and selected row", () => {
  const ids = Array.from({ length: 18 }, (_, i) => "model-" + i);
  addByokModels(ids);
  render(<SettingsByokIsland />);
  click("byok-browse-all");
  fireEvent.click(document.querySelector('[aria-label="下一页"]')!);
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-model-id]"));
  const selected = rows()[2];
  fireEvent.click(selected);
  expect(rows().map(row => row.dataset.modelId)).toEqual(ids.slice(7, 14));
  expect(rows()[2]).toBe(selected);
  expect(selected.getAttribute("aria-pressed")).toBe("true");
  expect(byokSettingsStore.getState()).toMatchObject({ activeModel: ids[9], models: ids });
});

test("adding models keeps cross-page checks, excludes duplicates and does not replace the default", async () => {
  const ids = Array.from({ length: 320 }, (_, i) => "provider/model-" + i);
  addByokModels([ids[0]]);
  const { baseUrl, provider, scopeTab } = byokSettingsStore.getState();
  wb.byokRemoteModels = { key: [scopeTab, provider, baseUrl].join("|"), models: ids };
  render(<SettingsByokIsland />);
  click("byok-add-model-btn");
  const choices = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".ks-byok-choice"));
  expect(choices()).toHaveLength(7);
  expect(choices()[0].dataset.modelId).toBe(ids[1]);
  fireEvent.click(choices()[0]);
  fireEvent.click(document.querySelector('[aria-label="下一页"]')!);
  expect(choices()[0].dataset.modelId).toBe(ids[8]);
  fireEvent.click(choices()[0]);
  fill("byok-model-search", "model 319");
  expect(choices()).toHaveLength(1);
  fireEvent.click(choices()[0]);
  expect(byokSettingsStore.getState().models).toEqual([ids[0]]);
  expect(byId("byok-confirm-selection").textContent).toContain("3");
  click("byok-confirm-selection");
  expect(byokSettingsStore.getState().activeModel).toBe(ids[0]);
  expect(new Set(byokSettingsStore.getState().models)).toEqual(new Set([ids[0],ids[1],ids[8],ids[319]]));
  fill("byok-model-search", "not a model id");
  click("settings-byok-save-btn");
  await waitFor(() => expect(byokSettingsStore.getState().saving).toBe(false));
  const save = calls.find(call => call.command === "configure_byok_provider")!;
  expect(save.payload.model).toBe(ids[0]);
  expect(save.payload.models).toHaveLength(4);
  expect(save.payload.models).not.toContain("not a model id");
});

test("a missing cloud model keeps the entire batch editable and identifies the missing ID", async () => {
  setByokBaseUrl("https://example.invalid/v1");
  addByokModels(["gpt-4.1", "retired-cloud-model"]);
  await saveByokSettings();
  expect(calls.some(c => c.command === "configure_byok_provider")).toBe(false);
  expect(byokSettingsStore.getState()).toMatchObject({
    models: ["gpt-4.1", "retired-cloud-model"], activeModel: "gpt-4.1", saving: false,
    probeStatus: { state: "error", text: expect.stringContaining("retired-cloud-model") },
  });
});

test("catalog filters follow endpoint effort levels, and discovery never silently adds a default", async () => {
  const { updatedAt } = effortStore.getState();
  installEffortCatalog(catalog(updatedAt + 1, ["low", "high"]));
  setByokBaseUrl("https://gateway.test/a");
  addByokModels(["new-id", "switch-only", "third", "fourth"]);
  render(<SettingsByokIsland />);
  fireEvent.click(document.querySelector(".ks-byok-filter")!);
  const effort = await waitFor(() => {
    const toggle = document.querySelector(".ks-byok-filter-panel [role=switch]");
    if (!toggle) throw new Error("Filter not open");
    return toggle;
  });
  fireEvent.click(effort);
  expect(document.querySelectorAll("[data-model-id]")).toHaveLength(1);
  expect(document.querySelector("[data-model-id]")?.getAttribute("data-model-id")).toBe("new-id");
  act(() => installEffortCatalog(catalog(updatedAt + 2, [])));
  expect(document.querySelectorAll("[data-model-id]")).toHaveLength(0);
  fireEvent.click(document.querySelector('[data-slot="popover-close"]')!);
  act(() => setByokBaseUrl("http://localhost:8181/v1"));
  click("byok-add-model-btn");
  click("byok-fetch-models-btn");
  await waitFor(() => expect(byokSettingsStore.getState().fetchingModels).toBe(false));
  expect(byokSettingsStore.getState()).toMatchObject({ models: [], activeModel: "" });
  expect(document.querySelectorAll("[data-model-id]")).toHaveLength(2);
  expect(byId("settings-byok-section").textContent).not.toContain("models.dev");
});
