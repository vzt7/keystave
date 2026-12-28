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
  setByokModelInput,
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
  syncByokSettingsAndRuntimeUi();
  render(<SettingsByokIsland />);
  expect(document.getElementById("agent-model-pill-label")?.textContent).toBe("gpt-4.1");
  expect(document.getElementById("agent-model-scope-tag")?.classList.contains("is-unconfigured")).toBe(false);
  expect(document.getElementById("byok-effective-route-summary")?.textContent).toBe("OpenAI / gpt-4.1");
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
  fireEvent.click(document.querySelector('[data-provider-preset="openai"]')!);
  fireEvent.click(document.querySelector('[data-provider-preset="openai-compatible"]')!);
  await waitFor(() => expect(byokSettingsStore.getState().fetchingModels).toBe(false));
  expect(byokSettingsStore.getState()).toMatchObject({ modelInput: "", activeModel: "", models: [] });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  expect(byokSettingsStore.getState().probeStatus.state).toBe("error");
  expect(calls.some(c => c.command === "configure_byok_provider")).toBe(false);
});

test("SettingsByokIsland switches provider presets, manages model chips, saves global config, and clears ephemeral apiKey", async () => {
  render(
    <>
      <SettingsByokIsland />
      <Toaster />
    </>,
  );

  // Initial global scope and model chips rendered from snapshot
  expect(document.getElementById("byok-effective-dot")).toBeNull();
  expect(
    document.querySelector(".ks-byok-field-head")?.contains(document.getElementById("byok-probe-status")),
  ).toBe(true);
  expect(document.getElementById("byok-provider-preset-cards")?.getAttribute("data-active-provider-preset")).toBe(
    "openai-compatible",
  );
  expect(document.querySelectorAll("#byok-models-chip-list [data-byok-model-chip]").length).toBe(0);

  // Switch provider preset to OpenAI -> slider attr, baseUrl, and models update
  fireEvent.click(document.querySelector('[data-provider-preset="openai"]')!);
  expect(document.getElementById("byok-provider-preset-cards")?.getAttribute("data-active-provider-preset")).toBe(
    "openai",
  );
  expect((document.getElementById("settings-byok-baseurl-input") as HTMLInputElement).value).toBe(
    "https://api.openai.com/v1",
  );

  // Add a custom model via input + Add button
  fireEvent.change(document.getElementById("settings-byok-model-input")!, {
    target: { value: "retired-cloud-model" },
  });
  fireEvent.click(document.getElementById("byok-add-model-btn")!);
  expect(document.querySelector('[data-byok-model-chip="retired-cloud-model"]')?.classList.contains("active")).toBe(
    true,
  );
  // A late preset response and Save must both preserve the manually chosen ID.
  const model = document.getElementById("settings-byok-model-input") as HTMLInputElement;
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  await waitFor(() => expect(document.getElementById("byok-probe-status")?.dataset.state).toBe("error"));
  expect(model.value).toBe("retired-cloud-model");
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);
  fireEvent.change(model, { target: { value: "gpt-4.1" } });
  fireEvent.click(document.getElementById("byok-add-model-btn")!);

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

  fireEvent.change(document.getElementById("settings-byok-apikey-input")!, {
    target: { value: "sk-ephemeral-test-secret" },
  });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);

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
  expect(document.getElementById("byok-project-inherited-card")?.style.display).toBe("flex");
  expect(document.getElementById("byok-endpoint-editor-card")?.style.display).toBe("none");

  // Switch project policy to custom -> shows endpoint editor + copy-from-global button
  fireEvent.click(document.querySelector('[data-byok-proj-policy="custom"]')!);
  expect(document.getElementById("byok-project-inherited-card")?.style.display).toBe("none");
  expect(document.getElementById("byok-endpoint-editor-card")?.style.display).toBe("flex");
  expect(document.getElementById("byok-copy-from-global-btn")?.style.display).toBe("inline-flex");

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

  // Encrypted OS keychain status is surfaced in the settings footer.
  const statusEl = document.getElementById("byok-secret-storage-status")!;
  expect(statusEl.getAttribute("data-encrypted")).toBe("true");
  expect(statusEl.getAttribute("data-storage-backend")).toBe("macos_keychain");
  expect(statusEl.textContent).toContain("AES-256-GCM");

  // Unified API Key input well houses both the input and Key | Env Var mode switch.
  const keyWell = document.querySelector(".ks-byok-key-well");
  expect(keyWell?.contains(document.getElementById("settings-byok-apikey-input"))).toBe(true);
  expect(keyWell?.contains(document.getElementById("byok-key-mode-switch"))).toBe(true);

  // Switch to Environment Variable mode -> footer switches to env-only no-secret-on-disk indicator.
  fireEvent.click(document.querySelector('[data-byok-key-mode="env"]')!);
  const envInput = document.getElementById("settings-byok-keyenv-input") as HTMLInputElement;
  expect(keyWell?.contains(envInput)).toBe(true);
  expect(envInput.type).toBe("text");
  expect(envInput.value).toBe("OPENAI_API_KEY");
  expect(document.getElementById("byok-secret-storage-status")?.getAttribute("data-storage-backend")).toBe("env");

  // Switching provider preset in env mode keeps the standard environment variable name.
  fireEvent.click(document.querySelector('[data-provider-preset="openai-compatible"]')!);
  expect(envInput.value).toBe("OPENAI_API_KEY");

  // Empty env var blocks save & enable toggle without mutating `enabled`.
  fireEvent.change(envInput, { target: { value: "   " } });
  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  expect(byokSettingsStore.getState().enabled).toBe(false);
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);

  // Pasting a raw `sk-...` key into the env var field is blocked client-side before IPC and surfaces inline error.
  fireEvent.change(envInput, { target: { value: "sk-raw-secret-mistake" } });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);
  const probeStatus = document.getElementById("byok-probe-status");
  expect(probeStatus?.getAttribute("data-state")).toBe("error");
  expect(probeStatus?.hidden).toBe(false);
  const saveBtn = document.getElementById("settings-byok-save-btn") as HTMLButtonElement;
  expect(saveBtn.disabled).toBe(false);
  expect(saveBtn.getAttribute("aria-busy")).toBe("false");

  // Entering a valid env var name clears the inline error and dispatches `api_key_env` with no `api_key`.
  fireEvent.change(envInput, { target: { value: "MY_CUSTOM_OPENAI_KEY" } });
  fireEvent.click(document.getElementById("byok-fetch-models-btn")!);
  await waitFor(() => {
    expect(document.querySelector('[data-byok-model-chip="gpt-4.1"]')).not.toBeNull();
  });
  fireEvent.click(saveBtn);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  const saveCall = calls.find((c) => c.command === "configure_byok_provider");
  expect(saveCall?.payload.api_key).toBeUndefined();
  expect(saveCall?.payload.api_key_env).toBe("MY_CUSTOM_OPENAI_KEY");
  expect(probeStatus?.getAttribute("data-state")).not.toBe("error");
  await waitFor(() => {
    expect(saveBtn.disabled).toBe(false);
  });
  expect(saveBtn.getAttribute("aria-busy")).toBe("false");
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
  setByokModelInput("draft-model");
  setByokApiKey("temporary-key");
  render(<SettingsByokIsland />);
  expect(byokSettingsStore.getState().enabled).toBe(false);

  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  await waitFor(() => {
    expect(byokSettingsStore.getState()).toMatchObject({
      enabled: false, baseUrl, modelInput: "draft-model", apiKey: "", saving: false,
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
  expect(byokSettingsStore.getState()).toMatchObject({ scopeTab: scope, baseUrl, modelInput: "draft-model", apiKey: "" });
  expect(calls.find(c => c.command === "configure_byok_provider")?.payload).toMatchObject({
    scope, base_url: baseUrl, model: "draft-model", api_key: "new-key",
  });
  const saveBtn = document.getElementById("settings-byok-save-btn") as HTMLButtonElement;
  await waitFor(() => {
    expect(saveBtn.disabled).toBe(false);
  });
  expect(saveBtn.getAttribute("aria-busy")).toBe("false");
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
  expect(document.getElementById("byok-secret-storage-status")?.getAttribute("data-storage-backend")).toBe("env");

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
  const key = document.getElementById("settings-byok-apikey-input") as HTMLInputElement;
  const url = document.getElementById("settings-byok-baseurl-input")!;
  fireEvent.change(key, { target: { value: "test-key" } });
  fireEvent.click(document.querySelector('[data-provider-preset="openai"]')!);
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
  const key = document.getElementById("settings-byok-apikey-input")!;
  const model = document.getElementById("settings-byok-model-input")!;
  const testBtn = document.getElementById("byok-test-connection-btn")!;
  let finish!: (models: string[]) => void;
  const tauri = (window as unknown as { __TAURI__: { core: {
    invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  } } }).__TAURI__;
  const original = tauri.core.invoke;
  tauri.core.invoke = (cmd, args) => cmd === "byok_list_models"
    ? new Promise(resolve => { finish = resolve; }) : original(cmd, args);
  fireEvent.change(model, { target: { value: "example-model" } });
  fireEvent.change(key, { target: { value: "test-key" } });
  fireEvent.blur(key);
  fireEvent.click(testBtn);
  expect(state().fetchingModels && state().testingConnection).toBe(true);
  await waitFor(() => expect(state().probeStatus.state).toBe("ok"));
  const status = state().probeStatus;
  await act(async () => finish(["another-model"]));
  expect(state().fetchingModels || state().testingConnection).toBe(false);
  expect(state().probeStatus).toEqual(status);
  fireEvent.change(model, { target: { value: "edited-model" } });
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
  setByokModelInput("global-draft");
  setByokApiKey("temporary-key");
  setActiveSettingsTab("byok");
  expect(state().apiKey).toBe("temporary-key");
  setActiveSettingsTab("mcp");
  setActiveSettingsTab("byok");
  expect(state()).toMatchObject({ modelInput: "global-draft", apiKey: "" });
  selectByokScopeTab("project");
  selectByokProjectPolicy("custom");
  setByokBaseUrl("http://127.0.0.1:9919/v1");
  setByokModelInput("project-draft");
  setByokApiKey("temporary-key");
  selectByokProjectPolicy("inherit");
  expect(state().drafts.project).not.toHaveProperty("apiKey");
  await saveByokSettings();
  const save = calls.find(c => c.command === "configure_byok_provider")!;
  expect(save.payload).toMatchObject({ scope: "project", override_global: false });
  expect(save.payload).toMatchObject({ model: "", models: [] });
  expect(save.payload.api_key).toBeUndefined();
  selectByokScopeTab("global");
  expect(state()).toMatchObject({ baseUrl: "http://127.0.0.1:9918/v1", modelInput: "global-draft" });
  selectByokScopeTab("project");
  selectByokProjectPolicy("custom");
  syncByokSettingsAndRuntimeUi();
  expect(state()).toMatchObject({ baseUrl: "http://127.0.0.1:9919/v1", modelInput: "project-draft", apiKey: "" });
  closeSettingsModal();
  expect(state()).toMatchObject({ drafts: {}, projectPolicy: "inherit", modelInput: "", apiKey: "" });
});

test("a parked model draft cannot follow a project to a different directory", () => {
  selectByokProjectPolicy("custom");
  setByokModelInput("draft");
  selectByokScopeTab("global");
  expect(byokSettingsStore.getState().drafts.project?.modelInput).toBe("draft");
  wb.SNAP = makeSnapshot({ active_project_root: "/other" });
  syncByokSettingsAndRuntimeUi();
  selectByokProjectPolicy("custom");
  expect(byokSettingsStore.getState().modelInput).toBe("");
});

test("a rejected IPC request releases Save and keeps a retryable form without the key", async () => {
  const tauri = (window as unknown as {
    __TAURI__: { core: { invoke: (cmd: string) => Promise<unknown> } };
  }).__TAURI__;
  const invoke = tauri.core.invoke;
  tauri.core.invoke = async () => { throw new Error("bridge disconnected"); };
  setByokBaseUrl("http://127.0.0.1:9901/v1");
  setByokModelInput("draft-model");
  setByokApiKey("temporary-key");
  await saveByokSettings();
  expect(byokSettingsStore.getState()).toMatchObject({
    saving: false, modelInput: "draft-model", apiKey: "", probeStatus: { state: "error" },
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
  byokSettingsStore.setState({ baseUrl: base, modelInput: "unsaved", apiKey: "draft-key" });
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
  expect(byokSettingsStore.getState()).toMatchObject({ modelInput: "unsaved", apiKey: "draft-key" });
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
