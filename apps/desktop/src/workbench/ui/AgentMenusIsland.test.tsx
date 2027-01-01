import "../../testEffortCatalog.ts";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { effortRequestFields } from "../../reasoningEffort.ts";
import { onAgentComposerKeydown, sendAgentComposer, submitAgentPrompt } from "../agent/agentComposer.ts";
import {
  closeAgentConversationMenu,
  renderAgentConversationMenu,
  startAgentConversation,
  switchAgentConversation,
} from "../agent/agentConversations.ts";
import { onAgentFeedClick, onAgentFeedInput } from "../agent/agentFeedActions.ts";
import {
  agentSessionFeedKey,
  answerAgentConfirmation,
  askAgentConfirmation,
  flushStreamPatchesForTest,
  patchStreamingAgentMessage,
  pushAgentMessage,
  renderAgentChatFeed,
  replaceAgentMessage,
  resetAgentSessionFeedsForTest,
  syncAgentComposerSendButton,
  syncAgentProjectScope,
} from "../agent/agentRender.ts";
import * as organizer from "../agent/organizer.ts";
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import {
  abortActiveAgentTurn,
  answerAgentQuestion,
  closeAgentQuickConfirmPopover,
  runBatchSourceExtractionViaAgent,
  runSourceExtractionViaAgent,
  runModeKickoffInterview,
  runOnboardingExecuteConfirmed,
  runOnboardingScanPlan,
} from "../agent/agentSkills.ts";
import {
  agentStore,
  resetAgentStoreForTest,
  setAgentConversationMenuState,
  setAgentModelSwitcherOpen,
} from "../agent/agentStore.ts";
import { dialogStore } from "../core/dialogStore.ts";
import { hudStore } from "../core/hudStore.ts";
import { closeActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { closeSourceExtractConfirmPopover, sourceExtractPopoverPrompt } from "../editor/sourceCitations.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { AgentMenusIsland } from "./AgentMenusIsland.tsx";
import { AgentQuickConfirmPopoverPortal } from "./AgentLaunchpadIsland.tsx";
import { SidebarDocsIsland } from "./SidebarDocsIsland.tsx";

interface RecordedIpc {
  command: string;
  payload: Record<string, unknown>;
}

const prevSnap = wb.SNAP;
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
          source_channel: "mcp:cursor",
          summary: "Upsert #d-7 into cases/c1.md",
          created_at: "2026-04-01T14:22:10Z",
          previous_markdown: "",
        },
      ],
    },
    system_tray: {
      mcp_call_count: 2,
      last_mcp_agent: "mcp:cursor",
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
  hudStore.getState().setLang("zh");
  resetAgentStoreForTest();
  resetAgentSessionFeedsForTest();
  closeAgentConversationMenu();
  closeAgentQuickConfirmPopover("close");
  closeSourceExtractConfirmPopover("close");
  closeActionConfirmModal();
  wb.agentPinnedContext = [];
  wb.agentDismissedContext = new Set();
  wb.selectedOnboardingSources = new Set();

  document.body.innerHTML = `
    <div id="agent-conversation-bar">
      <button type="button" class="ap-conv-switcher" id="agent-conversations-btn"><span id="agent-conversation-title">新对话</span><span id="agent-conversation-activity" hidden></span></button>
    </div>
    <div id="agent-chat-feed"></div>
    <button type="button" class="ap-model-pill" id="agent-model-pill">
      <span class="ap-model-pill-icon" id="agent-model-pill-icon" data-react-island="agent-model-pill-icon"></span>
      <span id="agent-model-pill-label">未开启内置模型</span>
    </button>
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
  wb.activeDiffMutationId = null;
  closeAgentConversationMenu();
  closeAgentQuickConfirmPopover("close");
  closeSourceExtractConfirmPopover("close");
  closeActionConfirmModal();
  wb.agentPinnedContext = [];
  wb.agentDismissedContext = new Set();
  wb.selectedOnboardingSources = new Set();
  resetSidebarStoreForTest();
  resetAgentStoreForTest();
  resetAgentSessionFeedsForTest();
});

test("AgentMenusIsland renders conversation search/2-click delete and model switcher", async () => {
  wb.SNAP = makeSnap();
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<AgentMenusIsland />);

  // 1. Conversation menu portals into #ks-react-portal, shows busy/confirm indicators, filters by search, and arms 2-click delete
  act(() => {
    setAgentConversationMenuState({
      open: true,
      leftPx: 100,
      topPx: 80,
      items: [
        { id: "c-1", label: "Latency Analysis", updatedAtMs: Date.now(), active: true },
        { id: "c-2", label: "Pricing Strategy", updatedAtMs: Date.now() - 60_000, active: false, busy: true },
        { id: "c-3", label: "Schema Audit", updatedAtMs: Date.now() - 120_000, active: false, busy: true, needsConfirm: true },
      ],
      pendingDeleteId: null,
    });
  });

  const menuEl = document.querySelector("#ks-react-portal #agent-conversation-menu");
  expect(menuEl).not.toBeNull();
  expect(menuEl?.querySelectorAll(".ap-conv-item").length).toBe(3);
  expect(menuEl?.querySelector('[aria-current="true"] .ap-conv-title')?.textContent).toBe("Latency Analysis");
  expect(menuEl?.querySelector('[data-conv-id="c-2"]')?.getAttribute("data-conv-busy")).toBe("true");
  expect(menuEl?.querySelector('[data-conv-id="c-2"] .ap-conv-time')?.textContent).toBe("正在回答");
  expect(menuEl?.querySelector('[data-conv-id="c-3"]')?.getAttribute("data-conv-confirm")).toBe("true");
  expect(menuEl?.querySelector('[data-conv-id="c-3"] .ap-conv-time')?.textContent).toBe("待确认");

  fireEvent.change(document.getElementById("agent-conversation-search")!, {
    target: { value: "Pricing" },
  });
  expect(menuEl?.querySelectorAll(".ap-conv-item").length).toBe(1);

  const search = document.getElementById("agent-conversation-search")!;
  expect(fireEvent.keyDown(search, { key: "Enter", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(search, { key: "ArrowDown", keyCode: 229 })).toBe(true);
  expect(menuEl!.isConnected).toBe(true);

  const delBtn = menuEl!.querySelector<HTMLButtonElement>('[data-conv-delete="c-2"]')!;
  expect(delBtn.getAttribute("data-confirm")).toBe("false");
  fireEvent.click(delBtn);
  expect(delBtn.getAttribute("data-confirm")).toBe("true");

  // 3. Enter after opening the switcher must not submit the draft behind it.
  const draft = document.createElement("textarea");
  document.body.append(draft);
  draft.focus();
  act(() => {
    closeAgentConversationMenu();
    setAgentModelSwitcherOpen(true);
  });
  expect(menuEl!.isConnected).toBe(false);
  const switcherEl = document.getElementById("agent-model-switcher-popover")!;
  expect(switcherEl.classList.contains("open")).toBe(true);
  const current = switcherEl.querySelector<HTMLButtonElement>('[data-switch-model="gpt-4.1"]')!;
  const other = switcherEl.querySelector<HTMLButtonElement>('[data-switch-model="gpt-4.1-mini"]')!;
  expect(document.activeElement).toBe(current);
  expect([current.tabIndex, other.tabIndex]).toEqual([0, -1]);
  const beforeNavigation = calls.length;
  fireEvent.keyDown(current, { key: "ArrowUp" });
  expect(document.activeElement).toBe(other);
  expect(current.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(other, { key: "ArrowDown" });
  expect(document.activeElement).toBe(current);
  expect(calls.length).toBe(beforeNavigation);
  fireEvent.click(other);
  await waitFor(() =>
    expect(
      calls.some((c) => c.command === "configure_byok_provider" && c.payload.model === "gpt-4.1-mini"),
    ).toBe(true),
  );
  expect(switcherEl.classList.contains("open")).toBe(false);
  expect(document.activeElement).toBe(document.getElementById("agent-model-pill"));
});

test("background streaming deltas, confirmations, and final replies stay isolated to their owning conversation feed", async () => {
  wb.SNAP = makeSnap();
  wb.agentChatHistory = [];
  hudStore.getState().setSnapshot(wb.SNAP);
  syncAgentProjectScope();

  const convA = piAgentRuntime.getActiveConversationId("proj-act", "main");
  const keyA = agentSessionFeedKey("proj-act", "main", convA);
  pushAgentMessage({ id: "u-a", role: "user", htmlBody: "<p>问题 A</p>" }, keyA);
  pushAgentMessage({ id: "m-a", role: "agent", htmlBody: "", markdownBody: "", streaming: true }, keyA);

  // Switch to a brand-new conversation B while A is still streaming.
  expect(startAgentConversation("对话 B")).toBe(true);
  const convB = piAgentRuntime.getActiveConversationId("proj-act", "main");
  const keyB = agentSessionFeedKey("proj-act", "main", convB);
  expect(convB).not.toBe(convA);
  expect(wb.agentChatHistory.length).toBe(0);

  pushAgentMessage({ id: "u-b", role: "user", htmlBody: "<p>问题 B</p>" }, keyB);
  pushAgentMessage({ id: "m-b", role: "agent", htmlBody: "", markdownBody: "B 正在流式输出", streaming: true }, keyB);

  // Background updates & confirmation on A do not leak into B's visible feed.
  patchStreamingAgentMessage("m-a", { markdownBody: "A 后台流式片段" }, keyA);
  const confirmPromise = askAgentConfirmation(
    "m-a",
    { risk: "write", title: "写入节点", detail: "+ [fact] test" },
    keyA,
  );
  expect(document.getElementById("agent-conversations-btn")?.getAttribute("data-bg-confirm")).toBe("true");
  const activity = document.getElementById("agent-conversation-activity")!;
  expect(activity.hidden).toBe(false);
  expect(activity.textContent).toBe("待确认");
  expect(wb.agentChatHistory.some((m) => m.id === "m-a")).toBe(false);
  expect(wb.agentChatHistory.find((m) => m.id === "m-b")?.markdownBody).toBe("B 正在流式输出");

  // Switch back to A: the live streaming text and pending approval card are preserved intact.
  await switchAgentConversation(convA);
  const msgA = wb.agentChatHistory.find((m) => m.id === "m-a");
  expect(msgA?.markdownBody).toBe("A 后台流式片段");
  expect(msgA?.confirmations?.length).toBe(1);
  expect(msgA?.confirmations?.[0].state).toBe("pending");

  // Approve A's card and finalize A; B stays completely untouched when switching back to B.
  const pending = agentStore.getState().pendingApproval;
  expect(pending?.count).toBe(1);
  expect(pending?.actions.querySelectorAll("[data-confirm-action]")).toHaveLength(2);
  expect(pending?.actions.querySelector(".ap-card-note")).toBeNull();
  const confirmId = msgA!.confirmations![0].id;
  answerAgentConfirmation("m-a", confirmId, true);
  expect(await confirmPromise).toBe(true);
  flushStreamPatchesForTest();
  expect(agentStore.getState().pendingApproval).toBeNull();
  expect(document.getElementById("agent-conversations-btn")?.getAttribute("data-bg-confirm")).toBe("false");
  expect(activity.hidden).toBe(true);
  expect(activity.textContent).toBe("");

  replaceAgentMessage("m-a", { role: "agent", htmlBody: "", markdownBody: "A 最终回答", streaming: false }, keyA);
  await switchAgentConversation(convB);
  expect(wb.agentChatHistory.find((m) => m.id === "m-b")?.markdownBody).toBe("B 正在流式输出");
  expect(wb.agentChatHistory.some((m) => m.id === "m-a")).toBe(false);
});

test("confirmed whole notes join the same queue without opening a conversation", async () => {
  wb.SNAP = makeSnap();
  wb.agentChatHistory = [];
  const enqueue = vi.spyOn(organizer, "enqueueManual").mockResolvedValue();
  try {
    await runSourceExtractionViaAgent({ sourcePath: "sources/a.md" });
    await runBatchSourceExtractionViaAgent({ sourcePaths: ["sources/b.md", "sources/c.txt"] });
    expect(enqueue.mock.calls).toEqual([[["sources/a.md"]], [["sources/b.md", "sources/c.txt"]]]);
    expect(wb.agentChatHistory).toHaveLength(0);
  } finally {
    enqueue.mockRestore();
  }
});

test("read-only pending-batch planning echoes the prompt without flooding pinned context", async () => {
  wb.SNAP = makeSnap();
  wb.agentChatHistory = [];
  wb.agentPinnedContext = [];
  hudStore.getState().setSnapshot(wb.SNAP);
  syncAgentProjectScope();

  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  let sentPrompt = "";
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string, options) => {
    expect(options).toMatchObject({ readOnly: true });
    sentPrompt = prompt;
    return {
      userText: prompt,
      assistantMarkdown: "已生成 17 篇待提炼文档的分主题提炼计划，请确认是否开始写入。",
      thinkingText: "",
      traces: [],
      toolDetails: [],
      providerUsed: "openai",
      modelUsed: "gpt-4.1",
      totalDurationMs: 12,
      sessionBranchKey: "proj-act::main",
      messageCount: 2,
    };
  };

  try {
    const pendingPaths = Array.from(
      { length: 17 },
      (_, i) => `sources/note-${String(i + 1).padStart(2, "0")}.md`,
    );
    await runOnboardingScanPlan(pendingPaths, { scopeKind: "pending_batch", echoUser: "prompt", pinContext: false });

    expect(wb.agentPinnedContext.length).toBe(0);
    const userMsg = wb.agentChatHistory.find((m) => m.role === "user");
    expect(userMsg).toBeDefined();
    expect(sentPrompt).toContain("17 篇待提炼或已更新文档");
    expect(sentPrompt).toContain("keystave_overview");
    expect(sentPrompt).toContain("已有 `cases/*.md`");
    expect(sentPrompt).not.toContain("已勾选");
    expect(userMsg?.htmlBody).not.toContain("仅提炼已选");
    expect(userMsg?.htmlBody).toContain("17 篇待提炼或已更新文档");
    expect(userMsg?.htmlBody).toContain("sources/note-01.md");
    expect(userMsg?.htmlBody).toContain("sources/note-17.md");
  } finally {
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }
});

test("streaming and trace rendering omit internal embedded-pi fallback labels and premature durations", async () => {
  wb.SNAP = makeSnap();
  wb.agentChatHistory = [];
  hudStore.getState().setSnapshot(wb.SNAP);
  syncAgentProjectScope();

  const feedEl = document.getElementById("agent-chat-feed")!;
  const sessionKey = agentSessionFeedKey("proj-act", "main", piAgentRuntime.getActiveConversationId("proj-act", "main"));

  // 1. Streaming turn with configured provider/model and finished tool trace (no traceMs/traceSummary yet)
  pushAgentMessage(
    {
      id: "m-stream-real",
      role: "agent",
      htmlBody: "",
      markdownBody: "正在梳理证据链…",
      thinkingText: "先检查已有节点",
      streaming: true,
      providerUsed: "openai",
      modelUsed: "gpt-4.1",
      trace: [{ tool: "keystave_recall", detail: "{}", result: "ok" }],
    },
    sessionKey,
  );
  renderAgentChatFeed(true);

  const realEl = feedEl.querySelector<HTMLElement>('pi-assistant-message[data-msg-id="m-stream-real"]');
  expect(realEl?.getAttribute("data-pi-provider")).toBe("openai");
  expect(realEl?.getAttribute("data-pi-model")).toBe("gpt-4.1");
  expect(realEl?.querySelector(".pi-provider-trace-tag")?.textContent).toBe("openai / gpt-4.1");
  expect(realEl?.querySelector(".ap-trace-tools")?.textContent).toBe("keystave_recall");
  expect(realEl?.querySelector(".ap-trace-ms")).toBeNull();
  expect(feedEl.innerHTML).not.toContain("embedded-pi");
  expect(feedEl.innerHTML).not.toContain("pi-bitemporal-local");

  // 2. Streaming/restored message with missing or internal fallback values omits provider/model chrome
  wb.agentChatHistory = [];
  pushAgentMessage(
    {
      id: "m-stream-missing",
      role: "agent",
      htmlBody: "",
      markdownBody: "正在检索…",
      streaming: true,
      trace: [{ tool: "keystave_recall", detail: "{}", result: "ok" }],
    },
    sessionKey,
  );
  pushAgentMessage(
    {
      id: "m-stream-internal",
      role: "agent",
      htmlBody: "",
      markdownBody: "本地回退结果",
      streaming: false,
      providerUsed: "embedded-pi",
      modelUsed: "pi-bitemporal-local",
      trace: [{ tool: "keystave_recall", detail: "{}", result: "ok" }],
    },
    sessionKey,
  );
  renderAgentChatFeed(true);

  for (const id of ["m-stream-missing", "m-stream-internal"]) {
    const el = feedEl.querySelector<HTMLElement>(`pi-assistant-message[data-msg-id="${id}"]`);
    expect(el?.hasAttribute("data-pi-provider")).toBe(false);
    expect(el?.hasAttribute("data-pi-model")).toBe(false);
    expect(el?.querySelector(".pi-provider-trace-tag")).toBeNull();
  }
  expect(feedEl.innerHTML).not.toContain("embedded-pi");
  expect(feedEl.innerHTML).not.toContain("pi-bitemporal-local");

  // 3. runStreamingAgentTurn seeds the active endpoint's provider/model onto its live placeholder
  const prevEndpoint = piAgentRuntime.getEndpointConfig();
  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  let placeholderDuringStream: { providerUsed?: string; modelUsed?: string } | undefined;
  piAgentRuntime.setEndpointConfig({
    provider: "openai",
    modelId: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    apiKeySet: true,
  });
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string) => {
    const pending = wb.agentChatHistory.find((m) => m.role === "agent" && m.streaming);
    placeholderDuringStream = {
      providerUsed: pending?.providerUsed,
      modelUsed: pending?.modelUsed,
    };
    return {
      userText: prompt,
      assistantMarkdown: "完成梳理。",
      thinkingText: "",
      traces: [],
      toolDetails: [],
      providerUsed: "openai",
      modelUsed: "gpt-4o-mini",
      totalDurationMs: 24,
      sessionBranchKey: "proj-act::main",
      messageCount: 2,
    };
  };

  try {
    expect(startAgentConversation("Planning")).toBe(true);
    await runOnboardingScanPlan(["sources/note-01.md"], { pinContext: false });
    expect(placeholderDuringStream).toEqual({
      providerUsed: "openai",
      modelUsed: "gpt-4o-mini",
    });
  } finally {
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
    piAgentRuntime.setEndpointConfig(prevEndpoint);
  }
});

test("streaming patches update thinking/body in place while preserving DOM identity and disclosure open state", () => {
  const snap = makeSnap();
  wb.SNAP = snap;
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  hudStore.getState().setSnapshot(snap);

  render(<AgentMenusIsland />);
  syncAgentProjectScope();
  const feedEl = document.getElementById("agent-chat-feed")!;
  const sessionKey = agentSessionFeedKey(
    "proj-act",
    "main",
    piAgentRuntime.getActiveConversationId("proj-act", "main"),
  );

  pushAgentMessage(
    {
      id: "m-inplace",
      role: "agent",
      htmlBody: "",
      markdownBody: "",
      streaming: true,
    },
    sessionKey,
  );
  renderAgentChatFeed(true);

  const msgEl = feedEl.querySelector<HTMLElement>('pi-assistant-message[data-msg-id="m-inplace"]')!;
  const bodyEl = msgEl.querySelector<HTMLElement>(".ap-body")!;
  const streamEl = bodyEl.querySelector<HTMLElement>(".ap-streaming")!;
  expect(msgEl).not.toBeNull();
  expect(streamEl).not.toBeNull();

  // Thinking deltas mount <pi-thinking-block> in place without replacing msgEl / bodyEl / streamEl
  patchStreamingAgentMessage("m-inplace", { thinkingText: "第一步" }, sessionKey);
  flushStreamPatchesForTest();

  const thinkingBlock = msgEl.querySelector<HTMLElement>("pi-thinking-block")!;
  const thinkingDetails = thinkingBlock.querySelector<HTMLDetailsElement>(".ap-thinking")!;
  expect(thinkingBlock.getAttribute("data-thinking-active")).toBe("true");
  expect(thinkingBlock.querySelector(".ap-thinking-label")?.textContent).toBe("思考中…");
  expect(thinkingBlock.textContent).not.toContain("双时态因果推理链");

  // User opens the thinking disclosure while thinking is still streaming
  thinkingDetails.open = true;

  patchStreamingAgentMessage("m-inplace", { thinkingText: "第一步\n第二步" }, sessionKey);
  flushStreamPatchesForTest();

  expect(feedEl.querySelector('pi-assistant-message[data-msg-id="m-inplace"]')).toBe(msgEl);
  expect(msgEl.querySelector("pi-thinking-block")).toBe(thinkingBlock);
  expect(msgEl.querySelector(".ap-thinking")).toBe(thinkingDetails);
  expect(msgEl.querySelector(".ap-body")).toBe(bodyEl);
  expect(bodyEl.querySelector(".ap-streaming")).toBe(streamEl);
  expect(thinkingDetails.open).toBe(true);
  expect(thinkingBlock.querySelector(".ap-thinking-body")?.textContent).toBe("第一步\n第二步");

  // First markdown text delta switches label to completed "思考过程" while keeping DOM nodes intact
  patchStreamingAgentMessage("m-inplace", { markdownBody: "结论如下" }, sessionKey);
  flushStreamPatchesForTest();

  expect(feedEl.querySelector('pi-assistant-message[data-msg-id="m-inplace"]')).toBe(msgEl);
  expect(msgEl.querySelector("pi-thinking-block")).toBe(thinkingBlock);
  expect(bodyEl.querySelector(".ap-streaming")).toBe(streamEl);
  expect(thinkingDetails.open).toBe(true);
  expect(thinkingBlock.hasAttribute("data-thinking-active")).toBe(false);
  expect(thinkingBlock.querySelector(".ap-thinking-label")?.textContent).toBe("思考过程");
  expect(bodyEl.querySelector(".ap-body-content")?.textContent).toContain("结论如下");

  // Finishing via replaceAgentMessage removes streaming dots and preserves open thinking disclosure
  replaceAgentMessage(
    "m-inplace",
    {
      role: "agent",
      htmlBody: "",
      markdownBody: "结论如下（已完成）",
      thinkingText: "第一步\n第二步",
      streaming: false,
    },
    sessionKey,
  );

  const finalMsgEl = feedEl.querySelector<HTMLElement>('pi-assistant-message[data-msg-id="m-inplace"]')!;
  const finalThinking = finalMsgEl.querySelector<HTMLDetailsElement>(".ap-thinking")!;
  expect(finalThinking.open).toBe(true);
  expect(finalMsgEl.querySelector(".ap-streaming")).toBeNull();
  expect(finalMsgEl.querySelector(".ap-thinking-label")?.textContent).toBe("思考过程");
});

test("busy session turns send button into stop, guards duplicate Enter/submit, and aborts pending confirm cleanly", async () => {
  const snap = makeSnap();
  wb.SNAP = snap;
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  hudStore.getState().setSnapshot(snap);

  document.body.innerHTML += `
    <div id="agent-panel-view" data-byok-ready="true">
      <textarea id="agent-composer-input" rows="1"></textarea>
      <button type="button" class="ap-send-btn" id="agent-send-btn" title="Enter"></button>
    </div>
  `;

  syncAgentProjectScope();
  const activeConvId = piAgentRuntime.getActiveConversationId("proj-act", "main");
  const sessionKey = agentSessionFeedKey("proj-act", "main", activeConvId);
  const sendBtn = document.getElementById("agent-send-btn") as HTMLButtonElement;
  const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;

  const origIsSessionBusy = piAgentRuntime.isSessionBusy.bind(piAgentRuntime);
  const origAbortSession = piAgentRuntime.abortSession.bind(piAgentRuntime);
  const busySessions = new Set<string>([`${"proj-act"}::main::${activeConvId}`]);
  const abortedCalls: string[] = [];

  piAgentRuntime.isSessionBusy = (projectId: string, branchId: string, conversationId?: string) =>
    busySessions.has(`${projectId}::${branchId || "main"}::${conversationId ?? "default"}`);
  piAgentRuntime.abortSession = (projectId: string, branchId: string, conversationId?: string) => {
    const key = `${projectId}::${branchId || "main"}::${conversationId ?? "default"}`;
    abortedCalls.push(key);
    return busySessions.has(key);
  };

  try {
    pushAgentMessage(
      {
        id: "m-busy",
        role: "agent",
        htmlBody: "",
        markdownBody: "部分回答内容",
        streaming: true,
      },
      sessionKey,
    );
    const confirmPromise = askAgentConfirmation(
      "m-busy",
      { risk: "write", title: "写入节点", detail: "- [note] test" },
      sessionKey,
    );
    syncAgentComposerSendButton();

    expect(sendBtn.dataset.mode).toBe("stop");
    expect(sendBtn.classList.contains("is-stop")).toBe(true);
    expect(sendBtn.disabled).toBe(false);
    expect(sendBtn.title).toBe("停止回答");

    // Duplicate Enter and submitAgentPrompt keep the user draft and do not push an orphan user message.
    input.value = "还没发出去的草稿";
    const beforeCount = wb.agentChatHistory.length;
    const enterEv = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
    onAgentComposerKeydown(enterEv);
    expect(enterEv.defaultPrevented).toBe(true);
    expect(input.value).toBe("还没发出去的草稿");
    await submitAgentPrompt("另一条重复消息");
    expect(wb.agentChatHistory.length).toBe(beforeCount);

    // Switching to another idle conversation flips the button back to Send mode.
    startAgentConversation("另一个空闲对话");
    syncAgentComposerSendButton();
    expect(sendBtn.dataset.mode).toBe("send");
    expect(sendBtn.classList.contains("is-stop")).toBe(false);

    // Switching back restores Stop mode and abortActiveAgentTurn denies pending confirmation + calls abortSession.
    await switchAgentConversation(activeConvId);
    syncAgentComposerSendButton();
    expect(sendBtn.dataset.mode).toBe("stop");

    expect(abortActiveAgentTurn()).toBe(true);
    expect(abortedCalls).toEqual([sessionKey]);
    expect(await confirmPromise).toBe(false);

    busySessions.delete(sessionKey);
    replaceAgentMessage(
      "m-busy",
      {
        role: "agent",
        htmlBody: "",
        markdownBody: "部分回答内容",
        streaming: false,
        aborted: true,
        followUps: [],
      },
      sessionKey,
    );
    syncAgentComposerSendButton();
    expect(sendBtn.dataset.mode).toBe("send");
    expect(sendBtn.classList.contains("is-stop")).toBe(false);

    const finalEl = document.querySelector<HTMLElement>('pi-assistant-message[data-msg-id="m-busy"]');
    expect(finalEl?.querySelector(".ap-stopped")?.textContent).toBe("已停止回答");
    expect(finalEl?.querySelector(".ap-error")).toBeNull();
    expect(finalEl?.querySelector(".ap-followups")).toBeNull();
  } finally {
    piAgentRuntime.isSessionBusy = origIsSessionBusy;
    piAgentRuntime.abortSession = origAbortSession;
  }
});

test("converged follow-up chips: pure Q&A and unknown slash commands emit zero chips, while writes emit at most two", async () => {
  const snap = makeSnap();
  wb.SNAP = snap;
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");
  hudStore.getState().setSnapshot(snap);
  syncAgentProjectScope();

  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  let nextToolDetails: Array<{ toolName: string; details: any }> = [];

  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string) => ({
    userText: prompt,
    assistantMarkdown: "整理完成。",
    traces: [],
    toolDetails: nextToolDetails,
    providerUsed: "openai",
    modelUsed: "gpt-4.1",
    totalDurationMs: 18,
    sessionBranchKey: "proj-act::main",
    messageCount: 2,
  });

  try {
    // 1. Pure Q&A without write tool details emits 0 follow-up chips.
    nextToolDetails = [];
    await answerAgentQuestion("这两个结论为什么矛盾？");
    const qaMsg = wb.agentChatHistory.at(-1)!;
    expect(qaMsg.followUps ?? []).toEqual([]);
    const qaEl = document.querySelector<HTMLElement>(`pi-assistant-message[data-msg-id="${qaMsg.id}"]`);
    expect(qaEl?.querySelector(".ap-followups")).toBeNull();

    // 2. A turn that actually wrote nodes emits at most 2 jump chips (focus/canvas + written case doc).
    nextToolDetails = [
      {
        toolName: "keystave_upsert",
        details: { kind: "write_diff", nodeId: "f-9", filePath: "cases/c1.md", mutationId: "m-9" },
      },
    ];
    await answerAgentQuestion("补记一条关键证据");
    const writeMsg = wb.agentChatHistory.at(-1)!;
    expect(writeMsg.followUps?.map((c) => c.kind)).toEqual(["focus_node", "open_doc"]);
    const writeEl = document.querySelector<HTMLElement>(`pi-assistant-message[data-msg-id="${writeMsg.id}"]`);
    expect(writeEl?.querySelectorAll(".ap-followup").length).toBe(2);

    // 3. Removed legacy slash commands report unknown command in plain text with 0 follow-up chips.
    await submitAgentPrompt("/summary");
    const unknownMsg = wb.agentChatHistory.at(-1)!;
    expect(unknownMsg.followUps).toBeUndefined();
    expect(unknownMsg.htmlBody).toContain("/onboard");
    expect(unknownMsg.htmlBody).toContain("/whatif");
    const unknownEl = document.querySelector<HTMLElement>(`pi-assistant-message[data-msg-id="${unknownMsg.id}"]`);
    expect(unknownEl?.querySelector(".ap-followups")).toBeNull();
  } finally {
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }
});

test("empty-state suggest chips prefill composer without firing turns, and block when BYOK is off", async () => {
  const baseSnap = makeSnap();
  const snap = {
    ...baseSnap,
    entity_names: ["Alice"],
    scene: {
      nodes: [
        {
          node_id: "#f-1",
          case_id: "c1",
          branch_id: "main",
          kind: "fact",
          class: "evidence",
          status: "active",
          content: "Baseline evidence",
          line_number: 1,
        },
        {
          node_id: "#d-7",
          case_id: "c1",
          branch_id: "main",
          kind: "decision",
          class: "decision",
          status: "active",
          content: "Adopt canary rollout",
          line_number: 2,
        },
      ],
      edges: [],
    },
    overview: {
      ...baseSnap.overview,
      active_nodes: 2,
      stale_nodes: 0,
      falsified_nodes: 0,
    },
  } as unknown as RuntimeSnapshot;
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  syncAgentProjectScope();

  document.body.innerHTML = `
    <div id="agent-panel-view" data-byok-ready="true">
      <div id="agent-chat-feed"></div>
      <div class="ap-composer">
        <div class="ap-composer-box">
          <div class="ap-context-bar empty" id="agent-context-bar"></div>
          <textarea id="agent-composer-input" rows="1"></textarea>
          <span class="ap-intent-hint intent-ask" id="agent-intent-hint"></span>
        </div>
      </div>
    </div>
    <div id="ks-react-portal"></div>
  `;

  render(<AgentMenusIsland />);

  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  let runPromptCalls = 0;
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string) => {
    runPromptCalls++;
    return {
      userText: prompt,
      assistantMarkdown: "ok",
      traces: [],
      toolDetails: [],
      providerUsed: "openai",
      modelUsed: "gpt-4.1",
      totalDurationMs: 1,
      sessionBranchKey: "proj-act::main",
      messageCount: 1,
    };
  };

  try {
    // 1. Empty-state suggestion chips prefill composer without running
    const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
    input.value = "";
    wb.agentChatHistory = [];
    renderAgentChatFeed(true);
    const feedEl = document.getElementById("agent-chat-feed")!;
    const summaryChip = feedEl.querySelector<HTMLButtonElement>('[data-suggest="skill:audit_project"]')!;
    expect(summaryChip).not.toBeNull();
    await onAgentFeedClick({ target: summaryChip } as unknown as MouseEvent);
    expect(input.value).toContain("总结当前项目的核心决策脉络");
    expect(runPromptCalls).toBe(0);
    expect(wb.agentChatHistory.length).toBe(0);

    // 2. When BYOK is explicitly disabled, suggest chips are blocked cleanly
    const offSnap = {
      ...snap,
      byok: { ...snap.byok!, byok_configured: false, effective_config: { ...snap.byok!.effective_config, enabled: false } },
    } as unknown as RuntimeSnapshot;
    wb.SNAP = offSnap;
    hudStore.getState().setSnapshot(offSnap);
    input.value = "";
    await onAgentFeedClick({ target: summaryChip } as unknown as MouseEvent);
    expect(input.value).toBe("");
    expect(runPromptCalls).toBe(0);
  } finally {
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }
});

test("onboarding opens the shared manual picker with only the scan's explicit selection and /extract still needs confirmation", async () => {
  const importedSnap = {
    ...makeSnap(),
    active_file_path: "sources/alpha.md",
    vault_files: [
      { id: "alpha", rel_path: "sources/alpha.md", title: "Alpha", kind: "source" },
      { id: "beta", rel_path: "sources/beta.md", title: "Beta", kind: "source" },
    ],
    overview: {
      total_cases: 0,
      active_nodes: 0,
      falsified_nodes: 0,
      stale_nodes: 0,
      total_edges: 0,
      total_principles: 0,
      branches: ["main"],
      recent_mutations: [],
      source_inventory: {
        total_sources: 2,
        extracted_sources: 0,
        unextracted_sources: 2,
        recent_unextracted: [
          { rel_path: "sources/alpha.md", title: "Alpha", size_bytes: 100, modified_at_ms: 10, extracted: false, citation_count: 0 },
          { rel_path: "sources/beta.md", title: "Beta", size_bytes: 100, modified_at_ms: 10, extracted: false, citation_count: 0 },
        ],
      },
    },
  } as unknown as RuntimeSnapshot;

  wb.SNAP = importedSnap;
  hudStore.getState().setSnapshot(importedSnap);
  syncAgentProjectScope();

  document.body.innerHTML = `
    <section id="sidebar-panel-docs"></section>
    <div id="agent-panel-view" data-byok-ready="true">
      <div id="agent-chat-feed"></div>
      <div class="ap-composer">
        <div class="ap-composer-box">
          <textarea id="agent-composer-input" rows="1"></textarea>
          <button type="button" id="agent-send-btn"></button>
        </div>
      </div>
    </div>
    <div id="ks-react-portal"></div>
  `;

  render(
    <>
      <AgentQuickConfirmPopoverPortal />
      <SidebarDocsIsland />
    </>,
  );
  wb.agentChatHistory = [];
  renderAgentChatFeed(true);

  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  const prompts: string[] = [];
  const readOnlyTurns: boolean[] = [];
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string, options) => {
    prompts.push(prompt);
    readOnlyTurns.push(typeof options === "object" && options.readOnly === true);
    return {
      userText: prompt,
      assistantMarkdown: "计划已生成。",
      traces: [],
      toolDetails: [],
      providerUsed: "openai",
      modelUsed: "gpt-4.1",
      totalDurationMs: 10,
      sessionBranchKey: "proj-act::main",
      messageCount: 2,
    };
  };

  try {
    const feedEl = document.getElementById("agent-chat-feed")!;
    // 1. Clicking [data-onboard="scan_plan"] opens #agent-quick-confirm-popover without firing runPrompt
    const scanBtn = feedEl.querySelector<HTMLButtonElement>('[data-onboard="scan_plan"]')!;
    await onAgentFeedClick({ target: scanBtn } as unknown as MouseEvent);
    const scanPop = document.querySelector("#ks-react-portal #agent-quick-confirm-popover");
    expect(scanPop).not.toBeNull();
    expect(scanPop?.getAttribute("data-confirm-kind")).toBe("confirm_agent_turn");
    expect(prompts.length).toBe(0);

    // 2. Confirming runs Phase-1 scan and emits confirm_onboard_execute follow-up chip
    fireEvent.click(scanPop!.querySelector('[data-quick-confirm-action="confirm"]')!);
    await waitFor(() => expect(prompts.length).toBe(1));
    expect(prompts[0]).toContain("阶段 1");
    expect(readOnlyTurns).toEqual([true]);

    // 3. A project-wide scan grants no paths, even if the sidebar selection changed.
    const execChip = feedEl.querySelector<HTMLButtonElement>('[data-chip-kind="confirm_onboard_execute"]')!;
    expect(execChip).not.toBeNull();
    wb.selectedOnboardingSources.add("sources/beta.md");
    await onAgentFeedClick({ target: execChip } as unknown as MouseEvent);
    expect(dialogStore.getState().organizer?.selected).toEqual([]);
    expect(readOnlyTurns).toEqual([true]);
    dialogStore.setState({ organizer: null });

    // Explicit choices stay with the originating plan, and opening the picker never writes.
    await runOnboardingScanPlan(["sources/alpha.md"]);
    const plans = feedEl.querySelectorAll<HTMLButtonElement>('[data-chip-kind="confirm_onboard_execute"]');
    expect(plans.length).toBe(2);
    await onAgentFeedClick({ target: plans[1] } as unknown as MouseEvent);
    expect(dialogStore.getState().organizer?.selected).toEqual(["sources/alpha.md"]);
    expect(readOnlyTurns).toEqual([true, true]);
    expect(calls.some(c => c.command === "organizer" && c.payload.action === "enqueue")).toBe(false);
    dialogStore.setState({ organizer: null });

    // 4. Submitting /extract opens #source-extract-confirm-popover without pushing an orphan user bubble
    const historyLenBeforeExtract = wb.agentChatHistory.length;
    await submitAgentPrompt("/extract");
    expect(wb.agentChatHistory.length).toBe(historyLenBeforeExtract);
    const extractPop = document.querySelector("#ks-react-portal #source-extract-confirm-popover");
    expect(extractPop).not.toBeNull();
    expect(extractPop?.textContent).toContain("sources/alpha.md");
    expect(document.activeElement).toBe(extractPop?.querySelector("[data-extract-popover-action=cancel]"));
    expect(prompts.length).toBe(2);

    closeSourceExtractConfirmPopover("cancel");
    const input = document.querySelector<HTMLTextAreaElement>("#agent-composer-input")!;
    for (const arg of ["没有这篇", "sources/missing.md"]) {
      input.value = `/extract ${arg}`;
      await act(async () => sendAgentComposer());
      expect(input.value).toBe(`/extract ${arg}`);
      expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(arg);
      expect(document.querySelector("#source-extract-confirm-popover")).toBeNull();
    }
    wb.agentPinnedContext = [{
      key: "doc:sources/beta.md", kind: "doc", value: "sources/beta.md", label: "beta.md", pinned: true, removable: true,
    }];
    input.value = "/extract ";
    await act(async () => sendAgentComposer());
    const confirm = document.querySelector<HTMLButtonElement>("[data-extract-popover-action=confirm]")!;
    const copy = document.querySelector<HTMLButtonElement>("[data-extract-popover-action=copy-mcp-prompt]")!;
    expect(confirm.disabled).toBe(true);
    expect(copy.disabled).toBe(true);
    expect(sourceExtractPopoverPrompt()).toBe("");
    const choices = document.querySelectorAll<HTMLInputElement>(".source-extract-choices input");
    expect(choices.length).toBe(2);
    expect(document.activeElement).toBe(choices[0]);
    fireEvent.click(choices[1]);
    expect(sourceExtractPopoverPrompt()).toContain("sources/beta.md");
    expect(copy.disabled).toBe(false);
    fireEvent.click(document.querySelector("[data-extract-popover-action=cancel]")!);
    expect(input.value).toBe("/extract ");
    expect(document.activeElement).toBe(input);
    await act(async () => submitAgentPrompt("/extract alpha.md"));
    expect(document.querySelector(".source-extract-choices")).toBeNull();
    expect(sourceExtractPopoverPrompt()).toContain("sources/alpha.md");
    closeSourceExtractConfirmPopover("cancel");
    expect(prompts).toHaveLength(2);

    // 5. Direct runner guards block busy sessions and BYOK-disabled snapshots without orphan user bubbles
    const origBusy = piAgentRuntime.isSessionBusy.bind(piAgentRuntime);
    piAgentRuntime.isSessionBusy = () => true;
    try {
      const lenWhileBusy = wb.agentChatHistory.length;
      expect(await runOnboardingScanPlan([])).toBe(false);
      expect(await runOnboardingExecuteConfirmed()).toBe(false);
      expect(await runModeKickoffInterview()).toBe(false);
      expect(wb.agentChatHistory.length).toBe(lenWhileBusy);
    } finally {
      piAgentRuntime.isSessionBusy = origBusy;
    }

    const disabledSnap = {
      ...importedSnap,
      byok: { ...importedSnap.byok!, byok_configured: false, effective_config: { ...importedSnap.byok!.effective_config, enabled: false } },
    } as unknown as RuntimeSnapshot;
    wb.SNAP = disabledSnap;
    const lenWhileOff = wb.agentChatHistory.length;
    expect(await runOnboardingScanPlan([])).toBe(false);
    expect(await runOnboardingExecuteConfirmed()).toBe(false);
    expect(await runModeKickoffInterview()).toBe(false);
    expect(wb.agentChatHistory.length).toBe(lenWhileOff);
  } finally {
    dialogStore.setState({ organizer: null });
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }
});

test("Inline-editable /whatif proposal card updates title, relation, hypothesis, and omits blank decision on create", async () => {
  const prevSnap = wb.SNAP;
  const prevLang = wb.currentLang;
  const recorded: Array<{ command: string; payload: Record<string, unknown> }> = [];
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "dispatch_ipc") {
          recorded.push({
            command: String(args.command ?? ""),
            payload: (args.payload ?? {}) as Record<string, unknown>,
          });
          if (args.command === "create_what_if_branch") {
            return { snapshot_omitted: true, result: {
              project_id: "proj-1", branch_id: "what-if/created", pivot_node_id: "d-2",
              inserted_node_ids: ["w-hyp-07"],
            } };
          }
          return { snapshot_omitted: true, result: null, error: null };
        }
        return wb.SNAP;
      },
    },
  };

  try {
    const snap = {
      active_project_id: "proj-1",
      active_project_root: "/tmp/proj-1",
      active_branch_id: "main",
      active_file_path: "cases/c1.md",
      vault_files: [{ id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" }],
      overview: { branches: ["main"], what_if_details: [], recent_mutations: [] },
      scene: {
        nodes: [
          {
            node_id: "#d-1",
            case_id: "c1",
            branch_id: "main",
            kind: "decision",
            class: "decision",
            status: "active",
            content: "Original plan",
            line_number: 5,
            pos_2d: { x: 0, y: 0, z: 0 },
            pos_2_5d: { x: 0, y: 0, z: 0 },
            pos_3d: { x: 0, y: 0, z: 0 },
          },
          {
            node_id: "#d-2",
            case_id: "c2",
            branch_id: "main",
            kind: "decision",
            class: "decision",
            status: "active",
            content: "Secondary case pivot",
            line_number: 6,
            pos_2d: { x: 40, y: 0, z: 0 },
            pos_2_5d: { x: 40, y: 0, z: 0 },
            pos_3d: { x: 40, y: 0, z: 0 },
          },
        ],
        edges: [],
      },
    } as unknown as RuntimeSnapshot;

    wb.SNAP = snap;
    wb.currentLang = "zh";
    hudStore.getState().setSnapshot(snap);
    hudStore.getState().setLang("zh");

    document.body.innerHTML = `<div id="agent-chat-feed"></div>`;
    render(<AgentMenusIsland />);

    pushAgentMessage({
      role: "agent",
      htmlBody: "<p>已为你生成推演方案草案。</p>",
      card: {
        kind: "branch",
        tone: "indigo",
        title: "平行推演方案建议",
        meta: "初版建议",
        branch: {
          slug: "what-if/draft-a",
          title: "初版建议",
          pivot: "#d-1",
          initialRelation: "causes",
          hypothesis: "假设采用缓冲策略",
          decision: "增加两周冗余窗口",
        },
      },
    });
    const msg = wb.agentChatHistory[wb.agentChatHistory.length - 1]!;
    renderAgentChatFeed(true);

    const feed = document.getElementById("agent-chat-feed")!;
    const cardEl = feed.querySelector<HTMLElement>('[data-whatif-proposal="true"]');
    expect(cardEl).not.toBeNull();

    const titleInput = feed.querySelector<HTMLInputElement>('[data-branch-field="title"]')!;
    titleInput.value = "供应商延期压测";
    onAgentFeedInput({ target: titleInput } as unknown as Event);

    const pivotSelect = feed.querySelector<HTMLSelectElement>('[data-branch-field="pivot"]')!;
    pivotSelect.value = "#d-2";
    onAgentFeedInput({ target: pivotSelect } as unknown as Event);

    const falsifiesBtn = feed.querySelector<HTMLButtonElement>(
      '[data-card-action="set-branch-relation"][data-relation="falsifies"]',
    )!;
    await onAgentFeedClick({ target: falsifiesBtn } as unknown as MouseEvent);

    const hypInput = feed.querySelector<HTMLTextAreaElement>('[data-branch-field="hypothesis"]')!;
    hypInput.value = "如果芯片交期延期四周";
    onAgentFeedInput({ target: hypInput } as unknown as Event);

    const decInput = feed.querySelector<HTMLTextAreaElement>('[data-branch-field="decision"]')!;
    decInput.value = "";
    onAgentFeedInput({ target: decInput } as unknown as Event);

    const createBtn = feed.querySelector<HTMLButtonElement>('[data-card-action="create-branch"]')!;
    await onAgentFeedClick({ target: createBtn } as unknown as MouseEvent);

    const call = recorded.find((c) => c.command === "create_what_if_branch")!;
    expect(call).toBeDefined();
    expect(call.payload).toEqual({
      _origin: { project_id: "proj-1", project_root: "/tmp/proj-1", branch_id: "main" },
      expected_project_id: "proj-1",
      expected_branch_id: "main",
      branch_slug: "draft-a",
      case_id: "c2",
      pivot_node_id: "#d-2",
      title: "供应商延期压测",
      hypothesis: "如果芯片交期延期四周",
      initial_relation: "falsifies",
    });
    expect("decision_content" in call.payload).toBe(false);
    expect(msg.card?.done).toBe(true);
    expect(msg.card?.branch?.slug).toBe("what-if/created");
    expect(msg.card?.code).toContain("#w-hyp-07");
  } finally {
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    wb.SNAP = prevSnap;
    wb.currentLang = prevLang;
  }
});

test("model pill and switcher render model-maker brand logos with unique defs IDs and chip fallback", () => {
  const base = makeSnap();
  const gatewaySnap = {
    ...base,
    byok: {
      ...base.byok!,
      byok_configured: true,
      effective_config: {
        enabled: true,
        provider: "openai-compatible",
        model: "google/gemini-2.5-pro",
        models: [
          "google/gemini-2.5-pro",
          "openai/gpt-4.1",
          "deepseek/deepseek-r1",
          "custom-routed-model",
        ],
        base_url: "https://openrouter.ai/api/v1",
        api_key_set: true,
      },
    },
  } as unknown as RuntimeSnapshot;

  wb.SNAP = gatewaySnap;
  hudStore.getState().setSnapshot(gatewaySnap);
  render(<AgentMenusIsland />);

  const pillIcon = document.getElementById("agent-model-pill-icon")!;
  expect(pillIcon.querySelector('[data-model-provider-logo="gemini"] svg')).not.toBeNull();

  const switcher = document.getElementById("agent-model-switcher-popover")!;
  const items = [...switcher.querySelectorAll<HTMLElement>(".ap-model-switcher-item")];
  expect(items.map((el) => el.getAttribute("data-model-brand"))).toEqual([
    "gemini",
    "openai",
    "deepseek",
    "openrouter",
  ]);
  expect(items.map((el) => el.querySelector(".ap-ms-provider")?.textContent)).toEqual([
    "Gemini",
    "OpenAI",
    "DeepSeek",
    "OpenRouter",
  ]);
  expect(items.every((el) => el.querySelector("[data-model-provider-logo] svg") !== null)).toBe(true);

  // Pill and switcher mount Gemini simultaneously; SVG gradient IDs must never collide.
  const defIds = [
    ...document.querySelectorAll(
      "#agent-model-pill-icon [id], #agent-model-switcher-popover [id]",
    ),
  ].map((el) => el.id);
  expect(defIds.length).toBeGreaterThan(0);
  expect(new Set(defIds).size).toBe(defIds.length);

  // Unknown custom endpoint + unknown model falls back cleanly to the generic processor chip icon.
  const customSnap = {
    ...base,
    byok: {
      ...base.byok!,
      byok_configured: true,
      effective_config: {
        enabled: true,
        provider: "openai-compatible",
        model: "private-internal-model",
        models: ["private-internal-model"],
        base_url: "https://internal.corp.example/v1",
        api_key_set: true,
      },
    },
  } as unknown as RuntimeSnapshot;
  act(() => {
    wb.SNAP = customSnap;
    hudStore.getState().setSnapshot(customSnap);
  });
  expect(pillIcon.querySelector('[data-mgc="mgc_chip_line"]')).not.toBeNull();
  expect(pillIcon.querySelector("[data-model-provider-logo]")).toBeNull();
  expect(switcher.querySelector('.ap-model-switcher-item [data-mgc="mgc_chip_line"]')).not.toBeNull();

  // Disabled BYOK also shows the chip icon in the pill.
  const offSnap = {
    ...base,
    byok: {
      ...base.byok!,
      byok_configured: false,
      effective_config: { ...base.byok!.effective_config, enabled: false },
    },
  } as unknown as RuntimeSnapshot;
  act(() => {
    wb.SNAP = offSnap;
    hudStore.getState().setSnapshot(offSnap);
  });
  expect(pillIcon.querySelector('[data-mgc="mgc_chip_line"]')).not.toBeNull();
});

test("drafts, selection, intent and pinned context follow a thread across conversation, branch and project switches", async () => {
  const input = document.createElement("textarea");
  input.id = "agent-composer-input";
  document.body.append(input);
  const snap = { ...makeSnap(), active_project_id: "drafts", active_project_root: "/one" };
  wb.SNAP = snap;
  syncAgentProjectScope();
  const first = piAgentRuntime.getActiveConversationId("drafts", "main");
  input.value = "未发送的正文";
  input.setSelectionRange(2, 4);
  wb.agentIntentOverride = "ask";
  wb.agentPinnedContext = [{ kind: "doc", key: "doc:a", label: "a", value: "a", pinned: true, removable: true }];
  expect(startAgentConversation()).toBe(true);
  expect(input.value).toBe("");
  expect(wb.agentPinnedContext).toEqual([]);
  expect(wb.agentIntentOverride).toBeNull();
  await renderAgentConversationMenu();
  expect(agentStore.getState().conversationMenu.items.some(row => row.id === first)).toBe(true);
  input.value = "second";
  await switchAgentConversation(first);
  expect(input.value).toBe("未发送的正文");
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4]);
  expect(wb.agentIntentOverride).toBe("ask");
  expect(wb.agentPinnedContext[0]?.key).toBe("doc:a");
  for (const change of [{ active_branch_id: "what-if/try" }, { active_project_id: "another" }, { active_project_root: "/two" }]) {
    wb.SNAP = { ...snap, ...change };
    syncAgentProjectScope();
    expect(input.value).toBe("");
    wb.SNAP = snap;
    syncAgentProjectScope();
    expect(input.value).toBe("未发送的正文");
  }
  wb.agentIntentOverride = null;
});

function openEffortSwitcher(initialModel: string) {
  const switchTo = (model: string) => act(() => {
    const snapshot = makeSnap();
    snapshot.byok!.effective_config.model = model;
    snapshot.byok!.effective_config.models = [model];
    wb.SNAP = snapshot;
    hudStore.getState().setSnapshot(snapshot);
    setAgentModelSwitcherOpen(true);
  });
  switchTo(initialModel);
  render(<AgentMenusIsland />);
  const popup = document.getElementById("agent-model-switcher-popover")!;
  const row = (scope: "chat" | "extract") => popup.querySelector<HTMLElement>(`.ap-effort-row[data-scope="${scope}"]`)!;
  const slider = (scope: "chat" | "extract") => row(scope).querySelector<HTMLInputElement>('input[type="range"]')!;
  const reset = (scope: "chat" | "extract") => fireEvent.click(row(scope).querySelector("button")!);
  const maxFlags = () => [row("chat").dataset.max, row("extract").dataset.max];
  return { switchTo, row, slider, reset, maxFlags, popup };
}

test("default effort has no ticks, stays distinct from explicit Off and keeps focus after reset", () => {
  const { row, slider, reset, switchTo } = openEffortSwitcher("gpt-5.2");
  const ticks = (scope: "chat" | "extract") => row(scope).querySelectorAll(".ap-effort-ticks i").length;
  const request = () => effortRequestFields("openai", "gpt-5.2", "chat");
  expect([ticks("chat"), ticks("extract")]).toEqual([0, 0]);
  expect(row("chat").dataset.implicit).toBe("true");
  expect(row("chat").querySelector(".ap-effort-default")?.textContent).toBe("模型默认");
  expect(request()).toEqual({});

  fireEvent.keyDown(slider("chat"), { key: "ArrowLeft" });
  expect(request()).toEqual({ reasoning_effort: "none" });
  expect(row("chat").dataset.implicit).toBe("false");
  expect(row("chat").querySelector(".ap-effort-default")).toBeNull();
  expect([ticks("chat"), ticks("extract")]).toEqual([5, 0]);
  row("chat").querySelector("button")!.focus();
  reset("chat");
  expect(document.activeElement).toBe(slider("chat"));
  expect(request()).toEqual({});
  expect(ticks("chat")).toBe(0);

  switchTo("opencode-go/deepseek-v4.1-flash");
  expect(ticks("extract")).toBe(0);
  expect(slider("extract").getAttribute("aria-valuetext")).toBe("默认低");
  expect(effortRequestFields("openai", "opencode-go/deepseek-v4.1-flash", "extract"))
    .toEqual({ reasoning_effort: "low" });
  expect(calls).toEqual([]);
});

test("effort waves stay idle by default and stop drawing again on reset", () => {
  const clearRect = vi.fn();
  const ctx = { clearRect, setTransform() {}, beginPath() {}, arc() {}, fill() {} };
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  try {
    const { slider, reset } = openEffortSwitcher("gpt-5.2");
    vi.advanceTimersByTime(100);
    expect(clearRect).not.toHaveBeenCalled();

    fireEvent.change(slider("chat"), { target: { value: "2" } });
    clearRect.mockClear();
    vi.advanceTimersByTime(100);
    expect(clearRect).toHaveBeenCalled();

    reset("chat");
    clearRect.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(100);
    expect(clearRect).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    context.mockRestore();
  }
});

test("the model switcher marks only the sliders at maximum and resets each scope independently", () => {
  const badge = document.createElement("span");
  badge.id = "agent-model-effort";
  document.getElementById("agent-model-pill")!.append(badge);
  const { slider, reset, maxFlags } = openEffortSwitcher("gpt-5.2");
  expect(slider("chat").max).toBe("4");
  expect(slider("chat").getAttribute("aria-label")).toBe("聊天推理强度");
  expect(slider("extract").getAttribute("aria-label")).toBe("提炼推理强度");
  expect(maxFlags()).toEqual(["false", "false"]);
  fireEvent.change(slider("chat"), { target: { value: "4" } });
  expect(maxFlags()).toEqual(["true", "false"]);
  expect(badge.textContent).toBe("推理超高");
  fireEvent.change(slider("extract"), { target: { value: "4" } });
  expect(maxFlags()).toEqual(["true", "true"]);
  fireEvent.change(slider("chat"), { target: { value: "3" } });
  expect(maxFlags()).toEqual(["false", "true"]);
  expect(badge.textContent).toBe("推理高");
  reset("chat");
  expect(slider("chat").value).toBe("0");
  expect(slider("chat").getAttribute("aria-valuetext")).toContain("默认");
  expect(badge.textContent).toBe("推理默认");
  fireEvent.keyDown(slider("chat"), { key: "Home" });
  expect(badge.textContent).toBe("推理关");
  expect(slider("chat").getAttribute("aria-valuetext")).toBe("关闭");
  reset("chat");
  expect(slider("extract").value).toBe("4");
  reset("extract");
  expect(maxFlags()).toEqual(["false", "false"]);
  expect(slider("extract").value).toBe("0");
  expect(calls).toEqual([]);
});

test("the picker updates levels and defaults in place so both rails can animate across models", () => {
  const { slider, switchTo, popup } = openEffortSwitcher("codex/gpt-6-luna");
  const rails = () => Array.from(popup.querySelectorAll(".ap-effort-fill, .ap-effort-travel"));
  const original = rails();
  expect(original).toHaveLength(4);
  const labels = () => Array.from(popup.querySelectorAll(".ap-effort-heading span"), el => el.textContent);
  expect(labels()).toEqual(["低", "中", "高", "超高", "最高"]);
  expect([slider("chat").value, slider("extract").value]).toEqual(["1", "1"]);
  switchTo("opencode-go/deepseek-v4.1-flash");
  original.forEach((element, index) => expect(rails()[index]).toBe(element));
  expect(labels()).toEqual(["低", "高", "最高"]);
  expect([slider("chat").value, slider("extract").value]).toEqual(["1", "0"]);
  switchTo("codex/gpt-6-luna-custom");
  expect(popup.querySelector(".ap-effort-row")).toBeNull();
});

test("effort taps glide, real drags follow the pointer and a model change cancels the drag", () => {
  const { slider, switchTo } = openEffortSwitcher("codex/gpt-6-luna");
  const input = slider("chat");
  const row = input.closest<HTMLElement>(".ap-effort-row")!;
  const axis = row.querySelector<HTMLElement>(".ap-effort-axis")!;
  axis.getBoundingClientRect = () => new DOMRect(0, 0, 200, 26);
  input.setPointerCapture = vi.fn();
  const pointer = { button: 0, pointerId: 1, isPrimary: true };
  fireEvent.pointerDown(input, { ...pointer, clientX: 200 });
  expect(row.dataset.max).toBe("true");
  expect(row.dataset.implicit).toBe("false");
  expect(row.dataset.dragging).toBe("false");
  fireEvent.pointerMove(input, { ...pointer, clientX: 150 });
  expect(row.dataset.dragging).toBe("true");
  expect(input.value).toBe("3");
  switchTo("opencode-go/deepseek-v4.1-flash");
  expect(row.dataset.dragging).toBe("false");
  expect(row.dataset.implicit).toBe("true");
  expect(row.querySelector(".ap-effort-ticks")).toBeNull();
  fireEvent.pointerUp(input, { ...pointer, clientX: 200 });
  expect(input.value).toBe("1");
  expect(document.body.classList.contains("ks-effort-dragging")).toBe(false);
});

test("the effort picker restores only valid per-model choices and hides for unsupported models", () => {
  const key = "keystave.effort.v1:openai:gpt-5.1:";
  window.localStorage.setItem(key + "chat", "xhigh");
  window.localStorage.setItem(key + "extract", "medium");
  const { slider, reset, maxFlags, switchTo, popup } = openEffortSwitcher("gpt-5.1");
  expect([slider("chat").value, slider("extract").value]).toEqual(["0", "2"]);
  fireEvent.change(slider("chat"), { target: { value: "3" } });
  expect(window.localStorage.getItem(key + "chat")).toBe("high");
  expect(window.localStorage.getItem(key + "extract")).toBe("medium");
  switchTo("o3-mini");
  expect(slider("chat").max).toBe("2");
  expect(slider("chat").value).toBe("1");
  fireEvent.change(slider("extract"), { target: { value: "2" } });
  expect(maxFlags()).toEqual(["false", "true"]);
  switchTo("gpt-4.1");
  expect(popup.querySelector(".ap-effort-row")).toBeNull();
  switchTo("gpt-5.1");
  expect([slider("chat").value, slider("extract").value]).toEqual(["3", "2"]);
  expect(maxFlags()).toEqual(["true", "false"]);
  reset("chat");
  reset("extract");
  expect(window.localStorage.getItem(key + "chat")).toBeNull();
  expect(window.localStorage.getItem(key + "extract")).toBeNull();
  switchTo("o3-mini");
  expect(slider("extract").value).toBe("2");
  reset("extract");
});
