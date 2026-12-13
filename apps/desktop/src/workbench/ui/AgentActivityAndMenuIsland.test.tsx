import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { onAgentComposerKeydown, submitAgentPrompt } from "../agent/agentComposer.ts";
import {
  closeAgentConversationMenu,
  startAgentConversation,
  switchAgentConversation,
} from "../agent/agentConversations.ts";
import { onAgentFeedClick } from "../agent/agentFeedActions.ts";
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
import { piAgentRuntime } from "../agent/agentRuntime.ts";
import {
  abortActiveAgentTurn,
  answerAgentQuestion,
  closeAgentQuickConfirmPopover,
  runBatchSourceExtractionViaAgent,
  runModeKickoffInterview,
  runOnboardingExecuteConfirmed,
  runOnboardingScanPlan,
} from "../agent/agentSkills.ts";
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
import { drawerStore, resetDrawerStoreForTest } from "../drawer/drawerStore.ts";
import { closeSourceExtractConfirmPopover } from "../editor/sourceCitations.ts";
import { resetSidebarStoreForTest } from "../sidebar/sidebarStore.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { AgentActivityAndMenuIsland } from "./AgentActivityAndMenuIsland.tsx";
import { AgentQuickConfirmPopoverPortal } from "./AgentLaunchpadIsland.tsx";
import { SidebarDocsIsland } from "./SidebarDocsIsland.tsx";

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
  resetAgentSessionFeedsForTest();
  closeAgentConversationMenu();
  closeAgentQuickConfirmPopover("close");
  closeSourceExtractConfirmPopover("close");
  closeActionConfirmModal();
  wb.agentPinnedContext = [];
  wb.agentDismissedContext = new Set();
  wb.selectedOnboardingSources = new Set();
  wb.agentSubView = "chat";

  document.body.innerHTML = `
    <div id="agent-conversation-bar">
      <button type="button" class="ap-conv-switcher" id="agent-conversations-btn"><span id="agent-conversation-title">新对话</span></button>
    </div>
    <div id="agent-chat-feed"></div>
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
  wb.activeDiffMutationId = null;
  closeAgentConversationMenu();
  closeAgentQuickConfirmPopover("close");
  closeSourceExtractConfirmPopover("close");
  closeActionConfirmModal();
  wb.agentPinnedContext = [];
  wb.agentDismissedContext = new Set();
  wb.selectedOnboardingSources = new Set();
  wb.agentSubView = "chat";
  resetDrawerStoreForTest();
  resetSidebarStoreForTest();
  resetAgentStoreForTest();
  resetAgentSessionFeedsForTest();
});

test("AgentActivityAndMenuIsland renders activity mutations, conversation search/2-click delete, and model switcher", async () => {
  wb.SNAP = makeSnap();
  hudStore.getState().setSnapshot(wb.SNAP);

  render(<AgentActivityAndMenuIsland />);

  // 1. Activity console displays external MCP write, promotes copy prompt into header without auto-follow, and triggers undo confirm
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item.is-external").length).toBe(1);
  expect(document.getElementById("agent-activity-follow-btn")).toBeNull();
  expect(document.querySelector('.ap-activity-head [data-act-copy-onboard="true"]')).not.toBeNull();
  fireEvent.click(document.querySelector('[data-act-undo="mut-ext-1"]')!);
  expect(dialogStore.getState().actionConfirm.isOpen).toBe(true);

  // 2. Conversation menu portals into #ks-react-portal, shows busy/confirm indicators, filters by search, and arms 2-click delete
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
  expect(menuEl?.querySelector('[data-conv-id="c-2"]')?.getAttribute("data-conv-busy")).toBe("true");
  expect(menuEl?.querySelector('[data-conv-id="c-2"] .ap-conv-time')?.textContent).toBe("正在回答");
  expect(menuEl?.querySelector('[data-conv-id="c-3"]')?.getAttribute("data-conv-confirm")).toBe("true");
  expect(menuEl?.querySelector('[data-conv-id="c-3"] .ap-conv-time')?.textContent).toBe("待确认");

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
  expect(wb.agentChatHistory.some((m) => m.id === "m-a")).toBe(false);
  expect(wb.agentChatHistory.find((m) => m.id === "m-b")?.markdownBody).toBe("B 正在流式输出");

  // Switch back to A: the live streaming text and pending approval card are preserved intact.
  await switchAgentConversation(convA);
  const msgA = wb.agentChatHistory.find((m) => m.id === "m-a");
  expect(msgA?.markdownBody).toBe("A 后台流式片段");
  expect(msgA?.confirmations?.length).toBe(1);
  expect(msgA?.confirmations?.[0].state).toBe("pending");

  // Approve A's card and finalize A; B stays completely untouched when switching back to B.
  const confirmId = msgA!.confirmations![0].id;
  answerAgentConfirmation("m-a", confirmId, true);
  expect(await confirmPromise).toBe(true);
  expect(document.getElementById("agent-conversations-btn")?.getAttribute("data-bg-confirm")).toBe("false");

  replaceAgentMessage("m-a", { role: "agent", htmlBody: "", markdownBody: "A 最终回答", streaming: false }, keyA);
  await switchAgentConversation(convB);
  expect(wb.agentChatHistory.find((m) => m.id === "m-b")?.markdownBody).toBe("B 正在流式输出");
  expect(wb.agentChatHistory.some((m) => m.id === "m-a")).toBe(false);
});

test("runBatchSourceExtractionViaAgent echoes verbatim pending-batch prompt and avoids flooding pinned context", async () => {
  wb.SNAP = makeSnap();
  wb.agentChatHistory = [];
  wb.agentPinnedContext = [];
  hudStore.getState().setSnapshot(wb.SNAP);
  syncAgentProjectScope();

  const origHasProvider = piAgentRuntime.hasLlmProvider.bind(piAgentRuntime);
  const origRunPrompt = piAgentRuntime.runPrompt.bind(piAgentRuntime);
  let sentPrompt = "";
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string) => {
    sentPrompt = prompt;
    return {
      userText: prompt,
      assistantMarkdown: "已生成 17 篇待提炼文档的分主题梳理计划，请确认是否开始写入。",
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
    await runBatchSourceExtractionViaAgent({ sourcePaths: pendingPaths });

    expect(wb.agentPinnedContext.length).toBe(0);
    const userMsg = wb.agentChatHistory.find((m) => m.role === "user");
    expect(userMsg).toBeDefined();
    expect(sentPrompt).toContain("17 篇待提炼或已更新文档");
    expect(sentPrompt).toContain("keystave_overview");
    expect(sentPrompt).toContain("已有 `cases/*.md`");
    expect(sentPrompt).not.toContain("已勾选");
    expect(userMsg?.htmlBody).not.toContain("仅梳理已选");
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
    provider: "anthropic",
    modelId: "claude-3-7-sonnet-latest",
    baseUrl: "https://api.anthropic.com",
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
      providerUsed: "anthropic",
      modelUsed: "claude-3-7-sonnet-latest",
      totalDurationMs: 24,
      sessionBranchKey: "proj-act::main",
      messageCount: 2,
    };
  };

  try {
    await runBatchSourceExtractionViaAgent({ sourcePaths: ["sources/note-01.md"] });
    expect(placeholderDuringStream).toEqual({
      providerUsed: "anthropic",
      modelUsed: "claude-3-7-sonnet-latest",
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

  render(<AgentActivityAndMenuIsland />);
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

test("activity Discuss and empty-state suggest chips prefill composer without firing turns, and block when BYOK is off", async () => {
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
    <div id="agent-panel-view" data-agent-subview="activity" data-byok-ready="true">
      <div id="agent-chat-feed"></div>
      <div class="ap-activity" id="agent-activity-view" data-react-island="agent-activity"></div>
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

  render(<AgentActivityAndMenuIsland />);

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
    // 1. Clicking Discuss in Activity switches to chat, deduplicate-pins #d-7, and prefills without running
    const discussBtn = document.querySelector<HTMLButtonElement>('[data-act-discuss="mut-ext-1"]')!;
    fireEvent.click(discussBtn);
    await waitFor(() => {
      const input = document.getElementById("agent-composer-input") as HTMLTextAreaElement;
      expect(input.value).toContain("解释这次写入的影响");
    });
    expect(wb.agentSubView).toBe("chat");
    expect(wb.agentPinnedContext.filter((c) => c.key === "node:d-7").length).toBe(1);
    fireEvent.click(discussBtn);
    expect(wb.agentPinnedContext.filter((c) => c.key === "node:d-7").length).toBe(1);
    expect(runPromptCalls).toBe(0);
    expect(wb.agentChatHistory.length).toBe(0);

    // 2. Empty-state suggestion chips prefill composer without running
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

    // 3. When BYOK is explicitly disabled, Discuss and suggest chips are blocked cleanly
    const offSnap = {
      ...snap,
      byok: { ...snap.byok!, byok_configured: false, effective_config: { ...snap.byok!.effective_config, enabled: false } },
    } as unknown as RuntimeSnapshot;
    wb.SNAP = offSnap;
    hudStore.getState().setSnapshot(offSnap);
    wb.agentPinnedContext = [];
    input.value = "";
    fireEvent.click(discussBtn);
    expect(wb.agentSubView).toBe("chat");
    expect(wb.agentPinnedContext.length).toBe(0);
    expect(input.value).toBe("");
    await onAgentFeedClick({ target: summaryChip } as unknown as MouseEvent);
    expect(input.value).toBe("");
    expect(runPromptCalls).toBe(0);
  } finally {
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }
});

test("onboard actions & confirm_onboard_execute gate behind #agent-quick-confirm-popover, enforce one-shot done, and /extract opens #source-extract-confirm-popover without orphan bubbles", async () => {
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
    <div id="agent-panel-view" data-agent-subview="chat" data-byok-ready="true">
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
  piAgentRuntime.hasLlmProvider = () => true;
  piAgentRuntime.runPrompt = async (prompt: string) => {
    prompts.push(prompt);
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

    // 3. Clicking confirm_onboard_execute opens popover, confirms Phase 2, and marks chip done
    const execChip = feedEl.querySelector<HTMLButtonElement>('[data-chip-kind="confirm_onboard_execute"]')!;
    expect(execChip).not.toBeNull();
    await onAgentFeedClick({ target: execChip } as unknown as MouseEvent);
    const execPop = document.querySelector("#ks-react-portal #agent-quick-confirm-popover");
    expect(execPop).not.toBeNull();
    expect(execPop?.getAttribute("data-confirm-tone")).toBe("write");
    expect(prompts.length).toBe(1);

    fireEvent.click(execPop!.querySelector('[data-quick-confirm-action="confirm"]')!);
    await waitFor(() => expect(prompts.length).toBe(2));
    const doneChip = feedEl.querySelector<HTMLButtonElement>('[data-chip-kind="confirm_onboard_execute"]')!;
    expect(doneChip.disabled).toBe(true);
    expect(doneChip.getAttribute("data-chip-done")).toBe("true");
    expect(doneChip.classList.contains("is-done")).toBe(true);

    // Re-clicking the done chip neither opens a popover nor sends a third prompt
    await onAgentFeedClick({ target: doneChip } as unknown as MouseEvent);
    expect(document.getElementById("agent-quick-confirm-popover")).toBeNull();
    expect(prompts.length).toBe(2);

    // 4. Submitting /extract opens #source-extract-confirm-popover without pushing an orphan user bubble
    const historyLenBeforeExtract = wb.agentChatHistory.length;
    await submitAgentPrompt("/extract");
    expect(wb.agentChatHistory.length).toBe(historyLenBeforeExtract);
    const extractPop = document.querySelector("#ks-react-portal #source-extract-confirm-popover");
    expect(extractPop).not.toBeNull();
    expect(extractPop?.textContent).toContain("sources/alpha.md");
    expect(prompts.length).toBe(2);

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
    piAgentRuntime.hasLlmProvider = origHasProvider;
    piAgentRuntime.runPrompt = origRunPrompt;
  }
});

test("Activity tab filters sources, shows semantic ops & undone state, opens diff, and renders empty-state actions", async () => {
  const baseSnap = makeSnap();
  const richSnap = {
    ...baseSnap,
    active_file_path: "cases/c1.md",
    active_file_content: "# Case 1\n- [decision] #d-7 Updated content\n",
    mcp_permission: "confirm_writes",
    vault_files: [
      { id: "c1", rel_path: "cases/c1.md", title: "Case 1", kind: "case" },
      { id: "p1", rel_path: "principles/core.md", title: "Core Principles", kind: "principle" },
      { id: "s1", rel_path: "sources/raw.md", title: "Raw Notes", kind: "source" },
    ],
    overview: {
      ...baseSnap.overview,
      recent_mutations: [
        {
          mutation_id: "mut-ext-1",
          case_id: "c1",
          file_path: "cases/c1.md",
          source_channel: "mcp:claude-code",
          summary: "Upsert #d-7 into cases/c1.md",
          undone: false,
          created_at: "2026-04-01T14:22:10Z",
          previous_markdown: "# Case 1\n- [decision] #d-7 Old content\n",
        },
        {
          mutation_id: "mut-builtin-1",
          case_id: "p1",
          file_path: "principles/core.md",
          source_channel: "agent-assistant",
          summary: "Distilled principle #p-1",
          undone: false,
          created_at: "2026-04-01T14:20:00Z",
          previous_markdown: "",
        },
        {
          mutation_id: "mut-local-undone",
          case_id: "s1",
          file_path: "sources/raw.md",
          source_channel: "editor-cm6",
          summary: "Edited sources/raw.md",
          undone: true,
          created_at: "2026-04-01T14:18:00Z",
          previous_markdown: "",
        },
      ],
    },
  } as unknown as RuntimeSnapshot;

  wb.SNAP = richSnap;
  hudStore.getState().setSnapshot(richSnap);
  wb.agentSubView = "activity";

  document.body.innerHTML = `
    <div id="agent-panel-view" data-agent-subview="activity" data-byok-ready="true">
      <div class="drawer-view drawer-view-doc" data-diff-open="false"></div>
      <div id="agent-chat-feed"></div>
      <div class="ap-activity" id="agent-activity-view" data-react-island="agent-activity"></div>
    </div>
    <div id="ks-react-portal"></div>
  `;

  render(<AgentActivityAndMenuIsland />);

  // 1. Header omits auto-follow, MCP status, and metadata pills, and keeps copy onboarding prompt in header with feedback
  expect(document.getElementById("agent-activity-follow-btn")).toBeNull();
  expect(document.getElementById("agent-activity-onboard-bar")).toBeNull();
  expect(document.querySelector('[data-act-open-mcp="true"]')).toBeNull();
  expect(document.querySelector(".ap-activity-pill")).toBeNull();
  const copyBtn = document.querySelector<HTMLButtonElement>('.ap-activity-head [data-act-copy-onboard="true"]')!;
  expect(copyBtn).not.toBeNull();
  fireEvent.click(copyBtn);
  expect(copyBtn.classList.contains("is-copied")).toBe(true);

  // 2. Semantic source classes, operation kinds, and undone item omits undo button
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item").length).toBe(3);
  expect(document.querySelectorAll('#agent-activity-list [data-mut-source="external"]').length).toBe(1);
  expect(document.querySelectorAll('#agent-activity-list [data-mut-source="builtin"]').length).toBe(1);
  expect(document.querySelectorAll('#agent-activity-list [data-mut-source="local"]').length).toBe(1);
  expect(document.querySelector('[data-mut-source="builtin"]')?.getAttribute("data-mut-op")).toBe("distill");
  const undoneItem = document.querySelector("#agent-activity-list .ap-activity-item.is-undone")!;
  expect(undoneItem).not.toBeNull();
  expect(undoneItem.querySelector("[data-act-undo]")).toBeNull();

  // 3. Filter tabs partition external vs built-in/local writes
  fireEvent.click(document.querySelector('[data-act-filter="external"]')!);
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item").length).toBe(1);
  fireEvent.click(document.querySelector('[data-act-filter="local"]')!);
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item").length).toBe(2);
  fireEvent.click(document.querySelector('[data-act-filter="all"]')!);
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item").length).toBe(3);

  // 4. Diff button opens mutation diff in drawerStore
  fireEvent.click(document.querySelector('[data-act-diff="mut-ext-1"]')!);
  await waitFor(() => {
    expect(drawerStore.getState().mutationDiff?.mutationId).toBe("mut-ext-1");
  });

  // 5. Filtered empty state resets to all, and zero-mutation empty state shows MCP + Chat buttons
  const onlyLocalSnap = {
    ...richSnap,
    overview: {
      ...richSnap.overview,
      recent_mutations: richSnap.overview.recent_mutations.slice(1),
    },
  } as unknown as RuntimeSnapshot;
  wb.SNAP = onlyLocalSnap;
  act(() => {
    hudStore.getState().setSnapshot(onlyLocalSnap);
  });
  fireEvent.click(document.querySelector('[data-act-filter="external"]')!);
  expect(document.querySelector('[data-act-filter-reset="true"]')).not.toBeNull();
  fireEvent.click(document.querySelector('[data-act-filter-reset="true"]')!);
  expect(document.querySelectorAll("#agent-activity-list .ap-activity-item").length).toBe(2);

  const emptySnap = {
    ...richSnap,
    system_tray: {
      mcp_call_count: 0,
      last_mcp_agent: "",
    },
    overview: {
      ...richSnap.overview,
      recent_mutations: [],
    },
  } as unknown as RuntimeSnapshot;
  wb.SNAP = emptySnap;
  act(() => {
    hudStore.getState().setSnapshot(emptySnap);
  });
  expect(document.querySelector('[data-act-empty-mcp="true"]')).not.toBeNull();
  const goChatBtn = document.querySelector<HTMLButtonElement>('[data-act-empty-chat="true"]')!;
  fireEvent.click(goChatBtn);
  expect(wb.agentSubView).toBe("chat");
});

test("clearing activity history opens ActionConfirmDialog, dispatches clear_mutation_log, and resets unread state", async () => {
  const snap = makeSnap();
  wb.SNAP = snap;
  hudStore.getState().setSnapshot(snap);
  wb.agentSubView = "activity";
  wb.agentUnreadActivity = 3;
  wb.activeDiffMutationId = "mut-ext-1";

  document.body.innerHTML = `
    <div id="agent-panel-view" data-agent-subview="activity" data-byok-ready="true">
      <span class="ap-unread visible" id="agent-activity-unread">3</span>
      <div class="drawer-view drawer-view-doc" data-diff-open="true"></div>
      <div class="ap-activity" id="agent-activity-view" data-react-island="agent-activity"></div>
    </div>
    <div id="ks-react-portal"></div>
  `;

  render(
    <>
      <AgentActivityAndMenuIsland />
      <ActionConfirmDialog />
    </>,
  );

  const clearBtn = document.querySelector<HTMLButtonElement>('[data-act-clear="true"]')!;
  expect(clearBtn).not.toBeNull();
  fireEvent.click(clearBtn);

  expect(dialogStore.getState().actionConfirm.isOpen).toBe(true);
  expect(dialogStore.getState().actionConfirm.actionKey).toBe("clear-mutation-log");

  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(calls.some((c) => c.command === "clear_mutation_log")).toBe(true);
  });
  expect(wb.agentUnreadActivity).toBe(0);
  expect(document.getElementById("agent-activity-unread")?.classList.contains("visible")).toBe(false);
  expect(wb.activeDiffMutationId).toBeNull();
});
