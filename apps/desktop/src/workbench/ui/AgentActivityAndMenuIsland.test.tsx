import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { closeAgentConversationMenu } from "../agent/agentConversations.ts";
import {
  resetAgentStoreForTest,
  setAgentConversationMenuState,
  setAgentModelSwitcherOpen,
} from "../agent/agentStore.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { closeActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { AgentActivityAndMenuIsland } from "./AgentActivityAndMenuIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

const prevSnap = wb.SNAP;
const prevAutoFollow = wb.autoFollowExternalAgent;
let calls: RecordedIpc[] = [];

function makeSnap(): RuntimeSnapshot {
  return {
    active_project_id: "proj-act",
    active_branch_id: "main",
    active_file_path: "cases/c1.md",
    projects: [{ project_id: "proj-act", name: "Activity Demo", root_path: "/tmp/act", case_count: 1 }],
    vault_files: [{ id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" }],
    scene: { nodes: [], edges: [] },
    overview: {
      recent_mutations: [
        {
          mutation_id: "mut-ext-1",
          case_id: "c1",
          file_path: "cases/c1.md",
          source_channel: "mcp:claude-code",
          summary: "Upsert #d-7 into cases/c1.md",
          created_at: "2026-04-01T14:22:10Z",
          previous_markdown: "",
        },
      ],
    },
    system_tray: {
      mcp_call_count: 2,
      last_mcp_agent: "mcp:claude-code",
    },
    byok: {
      byok_configured: true,
      project_override_enabled: false,
      global_config: {
        enabled: true,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1", "gpt-4.1-mini"],
        base_url: "https://api.openai.com/v1",
        api_key_set: true,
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
        enabled: true,
        provider: "openai",
        model: "gpt-4.1",
        models: ["gpt-4.1", "gpt-4.1-mini"],
        base_url: "https://api.openai.com/v1",
        api_key_set: true,
      },
    },
  } as unknown as RuntimeSnapshot;
}

beforeEach(() => {
  calls = [];
  wb.currentLang = "zh";
  wb.autoFollowExternalAgent = true;
  hudStore.getState().setLang("zh");
  resetAgentStoreForTest();
  closeAgentConversationMenu();
  closeActionConfirmModal();

  document.body.innerHTML = `
    <div class="ap-activity" id="agent-activity-view" data-react-island="agent-activity"></div>
    <div class="ap-model-switcher-popover" id="agent-model-switcher-popover" data-react-island="agent-model-switcher"></div>
    <div id="ks-react-portal"></div>
  `;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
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
  wb.autoFollowExternalAgent = prevAutoFollow;
  closeAgentConversationMenu();
  closeActionConfirmModal();
  resetAgentStoreForTest();
});

test("AgentActivityAndMenuIsland renders activity mutations, conversation search/2-click delete, and model switcher", async () => {
  wb.SNAP = makeSnap();
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<AgentActivityAndMenuIsland />);

  // 1. Activity console displays external MCP write, toggles auto-follow, and triggers undo confirm
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item.is-external").length).toBe(1);
  fireEvent.click(document.getElementById("agent-activity-follow-btn")!);
  expect(wb.autoFollowExternalAgent).toBe(false);
  fireEvent.click(document.querySelector('[data-act-undo="mut-ext-1"]')!);
  expect(dialogStore.getState().actionConfirm.isOpen).toBe(true);

  // 2. Conversation menu portals into #ks-react-portal, filters by search, and arms 2-click delete
  act(() => {
    setAgentConversationMenuState({
      open: true,
      leftPx: 100,
      topPx: 80,
      items: [
        { id: "c-1", label: "Latency Analysis", updatedAtMs: Date.now(), active: true },
        { id: "c-2", label: "Pricing Strategy", updatedAtMs: Date.now() - 60_000, active: false },
      ],
      pendingDeleteId: null,
    });
  });

  const menuEl = document.querySelector("#ks-react-portal #agent-conversation-menu");
  expect(menuEl).not.toBeNull();
  expect(menuEl?.querySelectorAll(".ap-conv-item").length).toBe(2);

  fireEvent.change(document.getElementById("agent-conversation-search")!, {
    target: { value: "Pricing" },
  });
  expect(menuEl?.querySelectorAll(".ap-conv-item").length).toBe(1);

  const delBtn = menuEl!.querySelector<HTMLButtonElement>('[data-conv-delete="c-2"]')!;
  expect(delBtn.getAttribute("data-confirm")).toBe("false");
  fireEvent.click(delBtn);
  expect(delBtn.getAttribute("data-confirm")).toBe("true");

  // 3. Model switcher toggles open and switches active model via configure_byok_provider
  act(() => {
    setAgentModelSwitcherOpen(true);
  });
  const switcherEl = document.getElementById("agent-model-switcher-popover")!;
  expect(switcherEl.classList.contains("open")).toBe(true);
  fireEvent.click(switcherEl.querySelector<HTMLButtonElement>('[data-switch-model="gpt-4.1-mini"]')!);
  await waitFor(() =>
    expect(
      calls.some((c) => c.command === "configure_byok_provider" && c.payload.model === "gpt-4.1-mini"),
    ).toBe(true),
  );
  expect(switcherEl.classList.contains("open")).toBe(false);
});
