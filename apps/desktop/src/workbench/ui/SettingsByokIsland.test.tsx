import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import {
  resetByokSyncStateForTest,
  syncByokSettingsAndRuntimeUi,
} from "../settings/byokSettings.ts";
import { byokSettingsStore, resetByokSettingsStoreForTest } from "../settings/byokSettingsStore.ts";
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
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b", "deepseek-chat"],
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
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b"],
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
        model: "qwen2.5:14b",
        models: ["qwen2.5:14b", "deepseek-chat"],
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
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = null;
  resetByokSyncStateForTest();
  resetByokSettingsStoreForTest();
});

test("SettingsByokIsland switches provider presets, manages model chips, saves global config, and clears ephemeral apiKey", async () => {
  render(<SettingsByokIsland />);

  // Initial global scope and model chips rendered from snapshot
  expect(document.getElementById("byok-provider-preset-cards")?.getAttribute("data-active-provider-preset")).toBe(
    "openai-compatible",
  );
  expect(document.querySelectorAll("#byok-models-chip-list [data-byok-model-chip]").length).toBe(2);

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
    target: { value: "gpt-4.1-nano" },
  });
  fireEvent.click(document.getElementById("byok-add-model-btn")!);
  expect(document.querySelector('[data-byok-model-chip="gpt-4.1-nano"]')?.classList.contains("active")).toBe(
    true,
  );

  // Enter an ephemeral API key, click Save, verify IPC payload and immediate key clearing (Invariant 8)
  fireEvent.change(document.getElementById("settings-byok-apikey-input")!, {
    target: { value: "sk-ephemeral-test-secret" },
  });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);

  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  const saveCall = calls.find((c) => c.command === "configure_byok_provider");
  expect(saveCall?.payload).toMatchObject({
    scope: "global",
    enabled: true,
    override_global: false,
    provider: "openai",
    model: "gpt-4.1-nano",
    base_url: "https://api.openai.com/v1",
    api_key: "sk-ephemeral-test-secret",
  });
  expect(byokSettingsStore.getState().apiKey).toBe("");
  expect((document.getElementById("settings-byok-apikey-input") as HTMLInputElement).value).toBe("");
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

  // Switching provider preset to Anthropic in env mode updates untouched default env var name.
  fireEvent.click(document.querySelector('[data-provider-preset="anthropic"]')!);
  expect(envInput.value).toBe("ANTHROPIC_API_KEY");

  // Empty env var blocks save & enable toggle without mutating `enabled`.
  fireEvent.change(envInput, { target: { value: "   " } });
  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  expect(byokSettingsStore.getState().enabled).toBe(false);
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);

  // Pasting a raw `sk-...` key into the env var field is blocked client-side before IPC.
  fireEvent.change(envInput, { target: { value: "sk-raw-secret-mistake" } });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(false);

  // Entering a valid env var name dispatches `api_key_env` with no `api_key`.
  fireEvent.change(envInput, { target: { value: "MY_CUSTOM_OPENAI_KEY" } });
  fireEvent.click(document.getElementById("settings-byok-save-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  const saveCall = calls.find((c) => c.command === "configure_byok_provider");
  expect(saveCall?.payload.api_key).toBeUndefined();
  expect(saveCall?.payload.api_key_env).toBe("MY_CUSTOM_OPENAI_KEY");
});

test("SettingsByokIsland reverts optimistic enabled state when host configure_byok_provider returns a secret-store error", async () => {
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

  render(<SettingsByokIsland />);
  expect(byokSettingsStore.getState().enabled).toBe(false);

  fireEvent.click(document.getElementById("byok-enabled-toggle-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "configure_byok_provider")).toBe(true);
  });
  await waitFor(() => {
    expect(byokSettingsStore.getState().enabled).toBe(false);
  });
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
    model: "gpt-4.1",
    base_url: "https://api.openai.com/v1",
    api_key_env: "OPENAI_API_KEY",
  });
  expect(toggleCall?.payload.api_key).toBeUndefined();
});
