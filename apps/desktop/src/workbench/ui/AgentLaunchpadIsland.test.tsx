import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { closeAgentQuickConfirmPopover } from "../agent/agentSkills.ts";
import { bumpAgentLaunchpadRev, resetAgentStoreForTest } from "../agent/agentStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { AgentLaunchpadIsland } from "./AgentLaunchpadIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

const prevSnap = wb.SNAP;
const prevProbe = wb.agentEnvProbe;
let calls: RecordedIpc[] = [];

function makeSnap(opts?: { mcpCallCount?: number; lastMcpAgent?: string }): RuntimeSnapshot {
  const mcpCallCount = opts?.mcpCallCount ?? 3;
  const lastMcpAgent = opts?.lastMcpAgent ?? (mcpCallCount > 0 ? "mcp:cursor" : "");
  return {
    has_active_project: true,
    active_project_id: "proj-lp",
    active_file_path: "sources/notes.md",
    projects: [{ project_id: "proj-lp", name: "Launchpad Demo", root_path: "/tmp/lp", case_count: 0 }],
    vault_files: [{ id: "notes", rel_path: "sources/notes.md", title: "Notes", kind: "source" }],
    scene: { nodes: [], edges: [] },
    overview: { recent_mutations: [] },
    byok: {
      byok_configured: false,
      project_override_enabled: false,
      global_config: {
        enabled: false,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1"],
        base_url: "https://api.openai.com/v1",
        api_key_set: false,
      },
      project_config: {
        enabled: false,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1"],
        base_url: "https://api.openai.com/v1",
        api_key_set: false,
      },
      effective_config: {
        enabled: false,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1"],
        base_url: "https://api.openai.com/v1",
        api_key_set: false,
      },
    },
    system_tray: {
      mcp_call_count: mcpCallCount,
      last_mcp_agent: lastMcpAgent,
    },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  resetAgentStoreForTest();
  closeAgentQuickConfirmPopover("close");
  wb.agentEnvProbe = {
    keystave_cli_installed: true,
    external_clients: [],
    local_runtimes: [
      {
        id: "ollama",
        label: "Ollama",
        base_url: "http://127.0.0.1:11434/v1",
        reachable: true,
        models: ["qwen2.5:14b"],
      },
    ],
    env_keys: [{ provider: "openai", env_var: "OPENAI_API_KEY", present: true }],
  };

  document.body.innerHTML = `
    <div class="ap-byok-hijack" id="agent-byok-hijack-view" data-byok-hijack-view="dual-agent-launchpad" data-react-island="agent-launchpad"></div>
    <div id="ks-react-portal"></div>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "byok_list_models") return ["openai-live-model"];
        if (cmd === "dispatch_ipc") {
          calls.push({
            command: String(args.command ?? ""),
            payload: (args.payload ?? {}) as Record<string, unknown>,
          });
          return { snapshot_omitted: true, result: null, error: null };
        }
        return wb.SNAP;
      },
    },
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  wb.SNAP = prevSnap;
  wb.agentEnvProbe = prevProbe;
  closeAgentQuickConfirmPopover("close");
  resetAgentStoreForTest();
});

test("AgentLaunchpadIsland renders single-column tabs, auto-selects MCP when connected, switches panels, and gates local model activation behind #agent-quick-confirm-popover", async () => {
  wb.SNAP = makeSnap({ mcpCallCount: 3, lastMcpAgent: "mcp:cursor" });
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<AgentLaunchpadIsland />);

  // Connected MCP client auto-selects the External MCP tab and promotes the onboarding prompt CTA
  expect(document.getElementById("agent-launchpad-tab-mcp")?.getAttribute("aria-selected")).toBe("true");
  expect(document.getElementById("agent-launchpad-tab-builtin")?.getAttribute("aria-selected")).toBe("false");
  expect(document.getElementById("agent-launchpad-mcp-card")?.hidden).toBe(false);
  expect(document.getElementById("agent-launchpad-builtin-card")?.hidden).toBe(true);
  const mcpStatus = document.getElementById("agent-launchpad-mcp-status")!;
  expect(mcpStatus.textContent).toContain("cursor");
  expect(document.getElementById("agent-launchpad-tab-mcp")?.getAttribute("aria-description")).toBe(mcpStatus.textContent);
  expect(document.getElementById("agent-launchpad-mcp-status")?.classList.contains("is-connected")).toBe(true);
  expect(
    document.getElementById("agent-copy-onboard-prompt-btn")?.classList.contains("ks-modal-submit-btn"),
  ).toBe(true);
  expect(
    document.querySelector('[data-copy-mcp="prompt"]')?.classList.contains("ks-modal-submit-btn"),
  ).toBe(false);
  expect(document.querySelector('[data-tool-tab="rules"]')).toBeNull();
  expect(document.getElementById("agent-launchpad-rules-bar")).toBeNull();

  // Switch MCP tool tab to DSH and verify panel activates with CLI command copy label
  const dshTab = document.querySelector<HTMLButtonElement>('[data-tool-tab="dsh"]')!;
  fireEvent.click(dshTab);
  expect(dshTab.getAttribute("aria-selected")).toBe("true");
  expect(
    document.querySelector('[data-tool-panel="dsh"]')?.classList.contains("active"),
  ).toBe(true);
  expect(document.querySelector('[data-copy-mcp="dsh"]')?.textContent).toContain("复制命令");

  const openHistoryBtn = document.getElementById("agent-open-activity-btn")!;
  expect(openHistoryBtn).not.toBeNull();
  fireEvent.click(openHistoryBtn);
  expect(wb.activeSidebarTab).toBe("mutations");
  expect(wb.sidebarPinnedOpen).toBe(true);

  // Switch primary track tab to Built-in Agent
  fireEvent.click(document.getElementById("agent-launchpad-tab-builtin")!);
  expect(document.getElementById("agent-launchpad-builtin-card")?.hidden).toBe(false);
  expect(document.getElementById("agent-launchpad-mcp-card")?.hidden).toBe(true);
  expect(document.getElementById("agent-launchpad-local-detect")?.hidden).toBe(false);

  // The detected model is available separately from the manual setup form.
  expect((document.getElementById("agent-quick-model-input") as HTMLInputElement).value).toBe("");
  fireEvent.click(document.getElementById("agent-quick-enable-btn")!);
  expect(document.getElementById("agent-quick-status")?.textContent).toContain("请选择模型");
  expect(calls.some(c => c.command === "configure_byok_provider")).toBe(false);

  // Clicking local Ollama enable button opens #agent-quick-confirm-popover in #ks-react-portal
  const localEnableBtn = document.querySelector<HTMLButtonElement>('[data-quick-local-enable="true"]')!;
  fireEvent.click(localEnableBtn);
  const pop = document.querySelector("#ks-react-portal #agent-quick-confirm-popover");
  expect(pop).not.toBeNull();
  expect(pop?.getAttribute("data-confirm-open")).toBe("true");

  // Confirming dispatches configure_byok_provider for local runtime and closes popover
  fireEvent.click(pop!.querySelector('[data-quick-confirm-action="confirm"]')!);
  await waitFor(() =>
    expect(
      calls.some(
        (c) =>
          c.command === "configure_byok_provider" &&
          c.payload.provider === "openai-compatible" &&
          c.payload.model === "qwen2.5:14b",
      ),
    ).toBe(true),
  );
  expect(document.getElementById("agent-quick-confirm-popover")).toBeNull();

  // Switching quick provider updates preset URL and enables built-in BYOK using detected env var when key is blank
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-quick-provider="openai"]')!);
  expect((document.getElementById("agent-quick-baseurl-input") as HTMLInputElement).value).toBe(
    "https://api.openai.com/v1",
  );
  fireEvent.click(document.getElementById("agent-quick-enable-btn")!);
  await waitFor(() =>
    expect(
      calls.some(
        (c) =>
          c.command === "configure_byok_provider" &&
          c.payload.provider === "openai" &&
          c.payload.model === "openai-live-model" &&
          c.payload.api_key === undefined &&
          c.payload.api_key_env === "OPENAI_API_KEY",
      ),
    ).toBe(true),
  );
  act(() => bumpAgentLaunchpadRev());
});

test("launchpad defaults to built-in when MCP is idle, highlights copy prompt/command CTA before connection, and auto-switches until user picks a tab", () => {
  wb.SNAP = makeSnap({ mcpCallCount: 0, lastMcpAgent: "" });
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<AgentLaunchpadIsland />);

  // Without an active MCP client, Built-in Agent is shown by default
  expect(document.getElementById("agent-launchpad-tab-builtin")?.getAttribute("aria-selected")).toBe("true");
  expect(document.getElementById("agent-launchpad-builtin-card")?.hidden).toBe(false);
  expect(document.getElementById("agent-launchpad-mcp-card")?.hidden).toBe(true);
  expect(document.getElementById("agent-launchpad-tab-mcp")?.getAttribute("aria-description")).toBe("等待连接");

  // While un-connected, the MCP copy prompt/command button is the ivory primary CTA and onboarding prompt is secondary
  expect(
    document.querySelector('[data-copy-mcp="prompt"]')?.classList.contains("ks-modal-submit-btn"),
  ).toBe(true);
  expect(
    document.querySelector('[data-copy-mcp="prompt"]')?.getAttribute("data-primary-cta"),
  ).toBe("true");
  expect(
    document.getElementById("agent-copy-onboard-prompt-btn")?.classList.contains("ks-modal-submit-btn"),
  ).toBe(false);

  // Before any manual tab selection, an incoming MCP connection auto-switches the active tab to MCP
  act(() => {
    wb.SNAP = makeSnap({ mcpCallCount: 1, lastMcpAgent: "mcp:codex" });
    hudStore.getState().setSnapshot(wb.SNAP);
  });
  expect(document.getElementById("agent-launchpad-tab-mcp")?.getAttribute("aria-selected")).toBe("true");
  expect(document.getElementById("agent-launchpad-mcp-card")?.hidden).toBe(false);
  expect(document.getElementById("agent-launchpad-builtin-card")?.hidden).toBe(true);
  expect(
    document.querySelector('[data-copy-mcp="prompt"]')?.classList.contains("ks-modal-submit-btn"),
  ).toBe(false);
  expect(
    document.getElementById("agent-copy-onboard-prompt-btn")?.classList.contains("ks-modal-submit-btn"),
  ).toBe(true);

  // Keyboard navigation switches tracks and pins manual selection against subsequent snapshot updates
  fireEvent.keyDown(document.getElementById("agent-launchpad-track-tabs")!, { key: "ArrowLeft" });
  expect(document.getElementById("agent-launchpad-tab-builtin")?.getAttribute("aria-selected")).toBe("true");
  expect(document.getElementById("agent-launchpad-builtin-card")?.hidden).toBe(false);
  act(() => {
    wb.SNAP = makeSnap({ mcpCallCount: 4, lastMcpAgent: "mcp:codex" });
    hudStore.getState().setSnapshot(wb.SNAP);
  });
  expect(document.getElementById("agent-launchpad-tab-builtin")?.getAttribute("aria-selected")).toBe("true");
});

test("quick setup drops typed keys across endpoints and never saves a stale or duplicate activation", async () => {
  wb.SNAP = makeSnap({ mcpCallCount: 0, lastMcpAgent: "" });
  hudStore.getState().setSnapshot(wb.SNAP);
  render(<AgentLaunchpadIsland />);
  const apiKey = document.getElementById("agent-quick-apikey-input") as HTMLInputElement;
  const url = document.getElementById("agent-quick-baseurl-input") as HTMLInputElement;
  const enable = document.getElementById("agent-quick-enable-btn") as HTMLButtonElement;
  const drafts: unknown[] = [];
  let finish!: (models: string[]) => void;
  const tauri = (window as unknown as { __TAURI__: { core: {
    invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  } } }).__TAURI__;
  const original = tauri.core.invoke;
  tauri.core.invoke = (cmd, args) => {
    if (cmd !== "byok_list_models") return original(cmd, args);
    drafts.push(args.draft);
    return new Promise(resolve => { finish = resolve; });
  };
  fireEvent.change(apiKey, { target: { value: "first-key" } });
  fireEvent.click(document.querySelector('[data-quick-provider="openai"]')!);
  expect(apiKey.value).toBe("");
  fireEvent.change(apiKey, { target: { value: "second-key" } });
  fireEvent.change(url, { target: { value: "https://example.invalid/v1" } });
  expect(apiKey.value).toBe("");
  fireEvent.click(enable);
  fireEvent.click(enable);
  expect(enable.disabled).toBe(true);
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({ base_url: "https://example.invalid/v1", api_key: undefined, api_key_env: undefined });
  fireEvent.click(document.querySelector('[data-quick-provider="openai-compatible"]')!);
  await act(async () => finish(["old-model"]));
  expect(calls.some(c => c.command === "configure_byok_provider")).toBe(false);
  expect(enable.disabled).toBe(false);
});

test("launchpad provides selectable text when clipboard support is missing", async () => {
  wb.SNAP = makeSnap({ mcpCallCount: 3, lastMcpAgent: "mcp:cursor" });
  hudStore.getState().setSnapshot(wb.SNAP);
  render(<AgentLaunchpadIsland />);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  try {
    fireEvent.click(document.querySelector('[data-copy-mcp="prompt"]')!);
    const area = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>("#agent-launchpad-mcp-card textarea");
      expect(el?.readOnly).toBe(true);
      return el!;
    });
    expect(area.value).toBe(document.getElementById("ap-hijack-prompt-snippet")?.textContent);
    fireEvent.click(document.querySelector('[data-tool-tab="cursor"]')!);
    expect(area.isConnected).toBe(false);

    // Trigger fallback again and confirm switching away to Built-in Agent clears it
    fireEvent.click(document.querySelector('[data-copy-mcp="cursor"]')!);
    const cursorArea = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>("#agent-launchpad-mcp-card textarea");
      expect(el?.readOnly).toBe(true);
      return el!;
    });
    fireEvent.click(document.getElementById("agent-launchpad-tab-builtin")!);
    expect(cursorArea.isConnected).toBe(false);
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});
