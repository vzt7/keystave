import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { SettingsMcpIsland } from "./SettingsMcpIsland.tsx";

interface DispatchCall {
  command: string;
  payload: Record<string, unknown>;
}

const calls: DispatchCall[] = [];
let portal: HTMLElement;
let paneEl: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

function makeSnapshot(): RuntimeSnapshot {
  return {
    active_project_id: "proj-mcp",
    active_branch_id: "main",
    active_theme_id: "studio",
    active_dimension: "2d",
    active_file_path: "cases/c1.md",
    active_file_content: "",
    mcp_permission: "allow_writes",
    projects: [
      { project_id: "proj-mcp", name: "Core Lab", mode: "decision_os", description: "", case_count: 2, node_count: 5, edge_count: 3 },
      { project_id: "other", name: "Other Lab", case_count: 3 },
    ],
    vault_files: [],
    entity_names: [],
    system_tray: {
      tray_icon_visible: true,
      runtime_mode: "workbench",
      window_visible: true,
      gpu_rendering_suspended: false,
      builtin_mcp_active: true,
      builtin_mcp_stdio_cmd: "keystave mcp",
      builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
      mcp_project_scope: "all",
      tray_icon_status_mode: "none",
      tray_menu_show_status: false,
      mcp_call_count: 0,
      last_mcp_tool: null,
      last_mcp_agent: null,
    },
    overview: {
      total_cases: 2,
      active_nodes: 5,
      stale_nodes: 0,
      falsified_nodes: 0,
      total_edges: 3,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
    },
    scene: { nodes: [], edges: [] },
  } as unknown as RuntimeSnapshot;
}

beforeAll(() => {
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: {
      invoke: async (_cmd: string, args: DispatchCall) => {
        calls.push({ command: args.command, payload: args.payload });
        return { snapshot_omitted: true, result: null, error: null };
      },
    },
  };
});

afterAll(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

beforeEach(() => {
  calls.length = 0;
  wb.currentLang = "zh";
  wb.autoFollowExternalAgent = true;
  hudStore.getState().setLang("zh");

  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  paneEl = document.createElement("div");
  paneEl.id = "settings-mcp-pane";
  paneEl.dataset.reactIsland = "settings-mcp";
  document.body.append(paneEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);

  const snap = makeSnapshot();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);

  const root = renderRootSync(rootEl, <SettingsMcpIsland />);
  unmountRoot = () => root.unmount();
});

afterEach(() => {
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

test("SettingsMcpIsland renders 7 MCP copy rows without project rules and enters lightweight mode", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const copyBtns = paneEl.querySelectorAll("[data-copy-mcp]");
  expect(copyBtns.length).toBe(6);
  expect(paneEl.querySelector('[data-copy-mcp="rules"]')).toBeNull();

  // Default visible client is Prompt; others remain hidden until selected via tab
  const promptRow = paneEl.querySelector<HTMLElement>('[data-copy-mcp="prompt"]')?.closest(".ks-mcp-row") as HTMLElement;
  const cursorRow = paneEl.querySelector<HTMLElement>('[data-copy-mcp="cursor"]')?.closest(".ks-mcp-row") as HTMLElement;
  expect(promptRow.hidden).toBe(false);
  expect(cursorRow.hidden).toBe(true);

  fireEvent.click(paneEl.querySelector('[data-mcp-client-tab="cursor"]')!);
  expect(promptRow.hidden).toBe(true);
  expect(cursorRow.hidden).toBe(false);

  // Client snippet renders cleanly and copies to clipboard
  const cursorBtn = paneEl.querySelector<HTMLButtonElement>('[data-copy-mcp="cursor"]')!;
  const cursorSnippet = '{ "mcpServers": { "keystave": { "command": "keystave", "args": ["mcp"] } } }';
  expect(cursorBtn.closest(".ks-mcp-row")?.querySelector("code")?.textContent).toBe(cursorSnippet);
  fireEvent.click(cursorBtn);
  await waitFor(() => {
    expect(writeText).toHaveBeenCalledWith(cursorSnippet);
  });

  // Enter lightweight mode dispatches IPC
  fireEvent.click(document.getElementById("settings-enter-lightweight-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "enter_lightweight_mcp_mode")).toBe(true);
  });
});

test("SettingsMcpIsland Base UI Selects update MCP permission and auto-follow setting", async () => {
  // Open MCP permission Select and pick confirm_writes
  fireEvent.click(document.getElementById("settings-mcp-permission-select")!);
  const option = await waitFor(() => {
    const items = Array.from(portal.querySelectorAll<HTMLElement>('[role="option"]'));
    const match = items.find((el) => el.textContent?.includes("每次写入前确认"));
    expect(match).toBeDefined();
    return match!;
  });
  fireEvent.pointerDown(option);
  fireEvent.mouseUp(option);
  fireEvent.click(option);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "set_mcp_permission")).toBe(true);
  });
  expect(calls.find((c) => c.command === "set_mcp_permission")?.payload).toEqual({
    level: "confirm_writes",
  });

  // Open auto-follow Select and switch to off
  fireEvent.click(document.getElementById("settings-follow-select")!);
  const offOption = await waitFor(() => {
    const items = Array.from(portal.querySelectorAll<HTMLElement>('[role="option"]'));
    const match = items.find((el) => el.textContent?.trim() === "关闭");
    expect(match).toBeDefined();
    return match!;
  });
  fireEvent.pointerDown(offOption);
  fireEvent.mouseUp(offOption);
  fireEvent.click(offOption);
  await waitFor(() => {
    expect(wb.autoFollowExternalAgent).toBe(false);
  });
});

test("a blocked MCP project switch keeps the previous tray scope and reports only the failure", async () => {
  const release = notifyToastProviderMounted();
  const add = vi.spyOn(toastManager, "add");
  const prepare = vi.spyOn(hooks, "prepareProjectConversations").mockReturnValue({ error: "Still replying" });
  const previous = wb.systemTrayUiState.mcpProjectScope;
  try {
    fireEvent.click(document.getElementById("settings-mcp-scope-select")!);
    const option = await waitFor(() => {
      const match = Array.from(portal.querySelectorAll<HTMLElement>('[role="option"]'))
        .find(el => el.textContent?.includes("Other Lab"));
      expect(match).toBeDefined();
      return match!;
    });
    fireEvent.pointerDown(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);
    await waitFor(() => expect(add).toHaveBeenCalledOnce());
    expect(add.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Still replying" });
    expect(wb.systemTrayUiState.mcpProjectScope).toBe(previous);
    expect(calls.some(c => c.command === "set_mcp_project_scope")).toBe(false);
  } finally {
    prepare.mockRestore();
    add.mockRestore();
    release();
  }
});

test.each([
  ["badge-mode", "显示 MCP 调用计数"],
  ["menu-status", "开启 (在菜单顶部显示状态)"],
])("a failed tray %s change keeps the saved value", async (control, label) => {
  const release = notifyToastProviderMounted();
  const add = vi.spyOn(toastManager, "add");
  const tauri = (window as unknown as { __TAURI__: { core: { invoke: () => Promise<unknown> } } }).__TAURI__;
  const invoke = vi.spyOn(tauri.core, "invoke").mockResolvedValue({ snapshot_omitted: true, error: "Invalid tray settings" });
  const before = wb.systemTrayUiState;
  try {
    fireEvent.click(document.getElementById(`settings-tray-${control}-select`)!);
    const option = await waitFor(() => {
      const match = Array.from(portal.querySelectorAll<HTMLElement>('[role="option"]'))
        .find(el => el.textContent?.includes(label));
      expect(match).toBeDefined();
      return match!;
    });
    fireEvent.pointerDown(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);
    await waitFor(() => expect(add).toHaveBeenCalledOnce());
    expect(add.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Invalid tray settings" });
    expect(wb.systemTrayUiState).toEqual(before);
  } finally {
    invoke.mockRestore();
    add.mockRestore();
    release();
  }
});

test("MCP copy rejection clears any success feedback and exposes the exact snippet", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const button = paneEl.querySelector<HTMLButtonElement>('[data-copy-mcp="prompt"]')!;
  fireEvent.click(button);
  await waitFor(() => expect(button.querySelector('[data-copied="true"]')).not.toBeNull());
  fireEvent.click(button);
  await waitFor(() => {
    expect(button.querySelector('[data-copied="false"]')).not.toBeNull();
    expect(paneEl.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value).toBe(writeText.mock.calls[1][0]);
  });
});
