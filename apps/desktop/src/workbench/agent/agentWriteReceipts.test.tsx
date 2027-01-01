// Exercise the desktop adapter with the same envelopes as desktop_shell::dispatch_ipc.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { notifyToastProviderMounted, toastManager } from "../../lib/toast.ts";
import type { KeystavePiHostAdapter } from "../../piAgentRuntime.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { callIpcResult } from "../core/ipc.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import { closeActionConfirmModal, confirmActionConfirmModal } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireToolbarControls } from "../toolbar/toolbarControls.ts";
import { callWriteWithReceipt } from "../core/writeReceipts.ts";
import { submitAgentPrompt } from "./agentComposer.ts";
import { conversationScope } from "./agentComposerDrafts.ts";
import { startAgentConversation, switchAgentConversation, triggerAgentConversationDelete } from "./agentConversations.ts";
import {
  askAgentConfirmation, getActiveAgentSessionKey, getPendingConfirmationConversationIds, pushAgentMessage,
  renderAgentChatFeed, resetAgentSessionFeedsForTest, syncAgentProjectScope,
} from "./agentRender.ts";
import { onAgentFeedClick, onAgentFeedInput } from "./agentFeedActions.ts";
import { piAgentRuntime } from "./agentRuntime.ts";
import {
  confirmAgentQuickConfirmPopover, executeDistillPrincipleWrite, requestAgentTurnWithPopover,
  runModeKickoffInterview, runAgentQuickSkill,
} from "./agentSkills.ts";

// The runtime selects the native conversation store at module initialization.
const invoke = vi.hoisted(() => {
  const invoke = vi.fn<(name: string, args: Record<string, unknown>) => Promise<unknown>>();
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  return invoke;
});
const receipt = {
  project_id: "A", branch_id: "main", case_id: "written", file_path: "cases/written.md",
  mutation_id: "mut-here", upserted_node_ids: ["n-1", "n-2"],
};

function snapshot(revision: number, project = "A") {
  return {
    has_active_project: true,
    active_project_id: project, active_project_root: "/" + project, active_branch_id: "main",
    projects: [{ project_id: "A", name: "Alpha" }, { project_id: "B", name: "Beta" }],
    active_file_path: "sources/safe.md", active_file_content: "independent prior edit",
    revisions: { scene: revision, files: revision, mutations: revision, config: 1, tray: 1 },
    vault_files: [],
    overview: { recent_mutations: [{ mutation_id: "mut-prior", summary: "Distilled principle #old (old)" }] },
    scene: { nodes: [{ node_id: "other-" + revision, content: "unrelated", branch_id: "main" }], edges: [] },
  } as unknown as RuntimeSnapshot;
}

function capture() {
  return piAgentRuntime.invokeEvalTool("keystave_upsert", { raw_text: "note", case_id: "written" });
}

beforeEach(() => {
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.spyOn(hooks, "onSnapshotApplied").mockImplementation(() => {});
  installHeadlessSnapshot(snapshot(1));
  wb.lastKnownMutationId = null;
  piAgentRuntime.syncSessionBranch("A", "main");
});

afterEach(() => {
  closeActionConfirmModal();
  resetAgentSessionFeedsForTest();
  invoke.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  installHeadlessSnapshot(null);
  hudStore.setState({ snapshot: null });
  document.body.replaceChildren();
});

test.each(["confirm_risky", "autonomous"])("interviews, proposals and audits block writes even with %s permission", async (level) => {
  invoke.mockResolvedValue([]);
  const adapter = (piAgentRuntime as unknown as { adapter: KeystavePiHostAdapter }).adapter;
  const relay = adapter.relayLlmStream;
  const config = piAgentRuntime.getEndpointConfig();
  const plugin = vi.fn(() => "should never run");
  const refusals: string[] = [];
  adapter.relayLlmStream = async (_api, body) => {
    const messages = (body as any).messages;
    if (messages.at(-1).role === "tool") {
      refusals.push(...messages.slice(-2).map((m: any) => m.content));
      return { status: 200, body: { choices: [{ message: { content: "Finished" }, finish_reason: "stop" }] } };
    }
    const tool_calls = [
      { id: "create", type: "function", function: { name: "keystave_create_document",
        arguments: JSON.stringify({ kind: "source", id: "unapproved", title: "Unapproved" }) } },
      { id: "plugin", type: "function", function: { name: "plugin_write", arguments: "{}" } },
    ];
    return { status: 200, body: { choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] } };
  };
  try {
    piAgentRuntime.setDynamicPluginTools([{ name: "plugin_write", description: "write", execute: plugin }]);
    piAgentRuntime.setPermissionLevel(level);
    piAgentRuntime.setEndpointConfig({ enabled: true, provider: "openai", modelId: "mock" });
    startAgentConversation();
    await runModeKickoffInterview();
    const skills = ["mode_design", "propose_what_if", "distill_principle", "inspect_stale", "trace_entities", "audit_project"];
    for (const skill of skills) {
      startAgentConversation();
      await runAgentQuickSkill(skill, "review");
    }
    expect(refusals).toHaveLength(2 * (1 + skills.length));
    for (const refusal of refusals) expect(refusal).toMatch(/Refused: .*read_only/);
    expect(plugin).not.toHaveBeenCalled();
    expect(invoke.mock.calls.some(([name]) => name === "dispatch_ipc")).toBe(false);
  } finally {
    piAgentRuntime.setDynamicPluginTools([]);
    piAgentRuntime.setPermissionLevel("confirm_risky");
    piAgentRuntime.setEndpointConfig(config);
    adapter.relayLlmStream = relay;
  }
});

test("a background draft can still be proposed and keeps its own project's source candidates", async () => {
  invoke.mockResolvedValue([]);
  const adapter = (piAgentRuntime as unknown as { adapter: KeystavePiHostAdapter }).adapter;
  const relay = adapter.relayLlmStream;
  const config = piAgentRuntime.getEndpointConfig();
  const a = snapshot(1);
  a.scene.nodes[0].status = "stale";
  installHeadlessSnapshot(a);
  adapter.relayLlmStream = async (_api, body) => {
    if ((body as any).messages.at(-1).role === "tool") {
      const b = snapshot(2, "B");
      b.scene.nodes[0].status = "stale";
      installHeadlessSnapshot(b);
      syncAgentProjectScope();
      return { status: 200, body: { choices: [{ message: { content: "Done" }, finish_reason: "stop" }] } };
    }
    const tool_calls = [{ id: "draft", type: "function", function: {
      name: "keystave_distill_principle",
      arguments: JSON.stringify({ title: "Rule", content: "A draft", derived_from: ["other-1"], commit_immediately: false }),
    } }];
    return { status: 200, body: { choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] } };
  };
  try {
    piAgentRuntime.setEndpointConfig({ enabled: true, provider: "openai", modelId: "mock" });
    startAgentConversation();
    await runAgentQuickSkill("distill_principle");
    expect(wb.SNAP?.active_project_id).toBe("B");
    expect(wb.agentChatHistory).toEqual([]);
    installHeadlessSnapshot(a);
    syncAgentProjectScope();
    expect(wb.agentChatHistory[0]?.card?.draft?.candidates.map((c) => c.id)).toEqual(["#other-1"]);
    expect(invoke.mock.calls.some(([name]) => name === "dispatch_ipc")).toBe(false);
  } finally {
    piAgentRuntime.setEndpointConfig(config);
    adapter.relayLlmStream = relay;
  }
});

test("a delayed transcript never replaces another project's feed or aliases the previous conversation", async () => {
  let finish!: (transcript: unknown) => void;
  invoke.mockImplementation(async (name, args) => name === "agent_session_load" && args.conversationId === "slow"
    ? new Promise((resolve) => { finish = resolve; }) : []);
  startAgentConversation();
  pushAgentMessage({ role: "user", htmlBody: "previous conversation" });
  const pending = switchAgentConversation("slow");
  expect(wb.agentChatHistory).toEqual([]);
  installHeadlessSnapshot(snapshot(2, "B"));
  syncAgentProjectScope();
  finish([{ role: "user", content: "project A transcript", timestamp: 123 }]);
  await pending;
  expect(wb.agentChatHistory).toEqual([]);
  expect(piAgentRuntime.getActiveSessionKey()).toMatch(/^B::main::/);
  installHeadlessSnapshot(snapshot(3));
  syncAgentProjectScope();
  await vi.waitFor(() => expect(wb.agentChatHistory[0]?.htmlBody).toContain("project A transcript"));
  expect(wb.agentChatHistory).toHaveLength(1);
});

test("a replacement scenario with the same slug gets a separate feed and parked drafts until undo", async () => {
  const branch = "what-if/scenario-1";
  const show = (revision: number, generation: string, active = branch) => {
    const snap = snapshot(revision, "Scenario");
    snap.active_branch_id = active;
    snap.overview.what_if_details = [{
      branch_id: branch, parent_branch_id: "main", pivot_node_id: "base", case_id: "one",
      title: "访谈", hypothesis: "", node_count: 0, generation_id: generation,
    }];
    installHeadlessSnapshot(snap);
    syncAgentProjectScope();
  };
  document.body.innerHTML = '<textarea id="agent-composer-input"></textarea>';
  const input = document.querySelector("textarea")!;
  invoke.mockResolvedValue([]);
  show(2, "original");
  await piAgentRuntime.restoreSession("Scenario", branch);
  const old = piAgentRuntime.getActiveConversationId("Scenario", branch);
  pushAgentMessage({ role: "user", htmlBody: "original history" });
  pushAgentMessage({ id: "request", role: "agent", htmlBody: "", streaming: true });
  const origin = conversationScope();
  const key = getActiveAgentSessionKey();
  const card = { risk: "write" as const, title: "Apply", detail: "original" };
  input.value = "original draft";
  show(3, "original", "main");
  const approval = askAgentConfirmation("request", card, key, origin);
  syncAgentProjectScope();
  expect(getPendingConfirmationConversationIds("Scenario", branch)).toContain(old);
  show(4, "replacement");
  expect(await approval).toBe(false);
  expect(await askAgentConfirmation("request", card, key, origin)).toBe(false);
  expect(piAgentRuntime.getActiveConversationId("Scenario", branch)).not.toBe(old);
  expect(wb.agentChatHistory.some(m => m.htmlBody === "original history")).toBe(false);
  expect(input.value).toBe("");
  input.value = "new draft";
  show(5, "original");
  expect(wb.agentChatHistory.some(m => m.htmlBody === "original history")).toBe(true);
  expect(input.value).toBe("original draft");
  show(6, "replacement");
  expect(input.value).toBe("new draft");
});

test("desktop transcript reads retry on the same selection and cannot follow an ID to a new root", async () => {
  let first = true;
  invoke.mockImplementation(async (name, args) => {
    if (name !== "agent_session_load") return [];
    if (args.conversationId === "retry-reading" && first) {
      first = false;
      throw new Error("transient read failure");
    }
    return [{ role: "user", content: `from ${args.projectRoot}`, timestamp: 1 }];
  });
  await switchAgentConversation("retry-reading");
  expect(wb.agentChatHistory).toEqual([]);
  await switchAgentConversation("retry-reading");
  expect(wb.agentChatHistory[0]?.htmlBody).toContain("from /A");
  installHeadlessSnapshot({ ...snapshot(2), active_project_root: "/relocated" });
  syncAgentProjectScope();
  await switchAgentConversation("retry-reading");
  expect(wb.agentChatHistory[0]?.htmlBody).toContain("from /relocated");
  expect(wb.agentChatHistory).toHaveLength(1);
  expect(invoke.mock.calls.filter(([name, args]) =>
    name === "agent_session_load" && args.conversationId === "retry-reading",
  ).map(([, args]) => args.projectRoot)).toEqual(["/A", "/A", "/relocated"]);
});

test("a project switch waits for the desktop write and retries a failed save under its original root", async () => {
  let reject!: (error: Error) => void;
  const delayed = new Promise<void>((_resolve, fail) => { reject = fail; });
  invoke.mockImplementationOnce(() => delayed).mockResolvedValueOnce(undefined).mockResolvedValueOnce(snapshot(2, "B"));
  const conversationId = piAgentRuntime.startConversation("A", "main");
  piAgentRuntime.resetCurrentBranchSession();
  const pending = callIpcResult("switch_project", { project_id: "B" });
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(["agent_session_save"]);
  reject(new Error("disk full"));
  expect((await pending).error).toContain("disk full");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(wb.actionConfirmModalState.actionKey).toBe("agent-unsaved-sessions");
  closeActionConfirmModal("cancel");
  await callIpcResult("switch_project", { project_id: "B" });
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(["agent_session_save", "agent_session_save", "dispatch_ipc"]);
  expect(invoke.mock.calls[1][1]).toMatchObject({
    projectId: "A", projectRoot: "/A", branchId: "main", conversationId, messages: [],
  });
});

test.each(["active", "background"])("discard restores only the %s failed conversation and preserves composer drafts", async mode => {
  const adapter = (piAgentRuntime as unknown as { adapter: KeystavePiHostAdapter }).adapter;
  const relay = adapter.relayLlmStream;
  const config = piAgentRuntime.getEndpointConfig();
  const id = "discard-" + mode;
  let reads = 0;
  invoke.mockImplementation(async (name, args) => {
    if (name === "agent_session_save") throw new Error("disk full");
    if (name !== "agent_session_load" || args.conversationId !== id) return [];
    return [{ role: "user", content: ++reads === 1 ? "original" : "latest saved" }];
  });
  adapter.relayLlmStream = async () => ({
    status: 200, body: { choices: [{ message: { content: "unsaved answer" }, finish_reason: "stop" }] },
  });
  document.body.innerHTML = '<div id="agent-chat-feed"></div><textarea id="agent-composer-input"></textarea>';
  const input = document.querySelector("textarea")!;
  const visible = () => wb.agentChatHistory.map(m => m.userText ?? m.markdownBody);
  try {
    piAgentRuntime.setEndpointConfig({ enabled: true, provider: "openai", modelId: "mock" });
    await switchAgentConversation(id);
    await submitAgentPrompt("unsaved question");
    expect(visible()).toEqual(["original", "unsaved question", "unsaved answer"]);
    input.value = "my next draft";
    if (mode === "background") {
      startAgentConversation();
      pushAgentMessage({ role: "user", userText: "other thread", htmlBody: "other thread" });
    }
    expect((await callIpcResult("switch_project", { project_id: "B" })).error).toContain("disk full");
    expect(wb.actionConfirmModalState.actionKey).toBe("agent-unsaved-sessions");
    await confirmActionConfirmModal();
    expect(piAgentRuntime.hasPendingSessionWrites("A")).toBe(false);
    if (mode === "background") {
      expect(visible()).toEqual(["other thread"]);
      await switchAgentConversation(id);
    }
    await vi.waitFor(() => expect(visible()).toEqual(["latest saved"]));
    expect(input.value).toBe("my next draft");
    expect(document.getElementById("agent-chat-feed")!.textContent).not.toContain("unsaved");
    startAgentConversation();
    await switchAgentConversation(id);
    expect(visible()).toEqual(["latest saved"]);
    expect(reads).toBe(2);
  } finally {
    piAgentRuntime.setEndpointConfig(config);
    adapter.relayLlmStream = relay;
  }
});

test.each(["initial", "retry"])("a prompt during the %s read keeps earlier messages above the live feed exactly once", async mode => {
  const adapter = (piAgentRuntime as unknown as { adapter: KeystavePiHostAdapter }).adapter;
  const relay = adapter.relayLlmStream;
  const config = piAgentRuntime.getEndpointConfig();
  let complete!: (rows: unknown[]) => void;
  const history = new Promise<unknown[]>(resolve => { complete = resolve; });
  let reads = 0;
  const id = "live-" + mode;
  invoke.mockImplementation(async (name, args) => {
    if (name !== "agent_session_load" || args.conversationId !== id) return [];
    if (++reads === 1 && mode === "retry") throw new Error("try again");
    return history;
  });
  let request = "";
  adapter.relayLlmStream = async (_api, body) => {
    request = JSON.stringify(body);
    return { status: 200, body: { choices: [{ message: { content: "live answer" }, finish_reason: "stop" }] } };
  };
  try {
    piAgentRuntime.setEndpointConfig({ enabled: true, provider: "openai", modelId: "mock" });
    const opening = switchAgentConversation(id);
    if (mode === "retry") await opening;
    const answering = submitAgentPrompt("live question");
    expect(wb.agentChatHistory[0]?.userText).toBe("live question");
    if (mode === "initial") startAgentConversation();
    complete([{ role: "user", content: "old question" }, { role: "assistant", content: "old answer" }]);
    await Promise.all([opening, answering]);
    expect(request).toMatch(/old question.*old answer.*live question/);
    if (mode === "initial") expect(wb.agentChatHistory).toEqual([]);
    const visible = () => wb.agentChatHistory.map(m => m.userText ?? m.markdownBody);
    const expected = ["old question", "old answer", "live question", "live answer"];
    if (mode === "retry") expect(visible()).toEqual(expected);
    startAgentConversation();
    await switchAgentConversation(id);
    expect(visible()).toEqual(expected);
    expect(reads).toBe(mode === "retry" ? 2 : 1);
  } finally {
    piAgentRuntime.setEndpointConfig(config);
    adapter.relayLlmStream = relay;
  }
});

test.each(["list", "load"])("typing during the initial %s keeps the draft with the visible conversation", async phase => {
  let finish!: (rows: unknown[]) => void;
  const pending = new Promise<unknown[]>(resolve => { finish = resolve; });
  const list = [{ id: "latest", title: "Recent", updated_at_ms: 2 }];
  const project = "typing-" + phase;
  invoke.mockImplementation(async (name, args) => {
    if (name === "agent_session_list") return phase === "list" ? pending : list;
    if (args.conversationId === "latest" && phase === "load") return pending;
    return [{ role: "user", content: String(args.conversationId) }];
  });
  document.body.innerHTML = '<textarea id="agent-composer-input"></textarea>';
  const input = document.querySelector("textarea")!;
  installHeadlessSnapshot(snapshot(2, project));
  syncAgentProjectScope();
  const current = () => piAgentRuntime.getActiveConversationId(project, "main");
  const expected = phase === "list" ? "default" : "latest";
  await vi.waitFor(() => expect(current()).toBe(expected));
  input.value = "unfinished question";
  input.setSelectionRange(3, 8);
  wb.agentIntentOverride = "weave";
  finish(phase === "list" ? list : [{ role: "user", content: "latest" }]);
  await vi.waitFor(() => expect(wb.agentChatHistory.length).toBe(1));
  expect(current()).toBe(expected);
  expect(wb.agentChatHistory[0].userText).toBe(expected);
  expect(input.value).toBe("unfinished question");
  await switchAgentConversation(phase === "list" ? "latest" : "default");
  expect(input.value).toBe("");
  await switchAgentConversation(expected);
  expect([input.value, input.selectionStart, input.selectionEnd, wb.agentIntentOverride])
    .toEqual(["unfinished question", 3, 8, "weave"]);
});

test.each(["normal", "interrupted"])("the %s return to a saved scenario prefers its latest conversation to a provisional main fork", async mode => {
  const project = "reopened-" + mode;
  const branch = "what-if/saved";
  const id = "g_kept_named";
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  let visits = 0;
  invoke.mockImplementation(async (name, args) => {
    if (name === "agent_session_list" && args.branchId === branch && ++visits === 1 && mode === "interrupted") {
      await blocked;
    }
    if (name === "agent_session_list") return args.branchId === branch
      ? [{ id: "default", title: "Older version", updated_at_ms: 3 }, { id, title: "Scenario", updated_at_ms: 2 }] : [];
    if (args.branchId === "main") return [{ role: "user", content: "main history" }];
    return args.conversationId === id ? [{ role: "user", content: "saved scenario" }] : [];
  });
  const snap = snapshot(2, project);
  snap.overview.what_if_details = [{
    branch_id: branch, parent_branch_id: "main", pivot_node_id: "base", case_id: "one",
    title: "Saved", hypothesis: "", node_count: 0, generation_id: "kept",
  }];
  const enter = (active_branch_id: string) => {
    installHeadlessSnapshot({ ...snap, active_branch_id });
    syncAgentProjectScope();
  };
  enter("main");
  await vi.waitFor(() => expect(wb.agentChatHistory[0]?.userText).toBe("main history"));
  enter(branch);
  if (mode === "interrupted") {
    enter("main");
    resume();
    await new Promise(resolve => setTimeout(resolve, 0));
    enter(branch);
  }
  await vi.waitFor(() => expect(wb.agentChatHistory[0]?.userText).toBe("saved scenario"));
  expect(piAgentRuntime.getActiveConversationId(project, branch)).toBe(id);
  expect((await piAgentRuntime.listConversations(project, branch)).map(row => row.id)).toEqual(["default", id]);
  expect(wb.agentChatHistory).toHaveLength(2);
  expect(wb.agentChatHistory[1].kind).toBe("notice");
  enter("main");
  expect(wb.agentChatHistory[0]?.userText).toBe("main history");
});

test("sending during automatic latest-conversation restore cannot alias the default conversation", async () => {
  let finish!: (rows: unknown[]) => void;
  invoke.mockImplementation(async (name, args) => {
    if (name === "agent_session_list") return [{ id: "latest", title: "Recent", updated_at_ms: 2 }];
    if (name === "agent_session_load" && args.conversationId === "latest") {
      return new Promise(resolve => { finish = resolve; });
    }
    return [{ role: "user", content: "original default" }];
  });
  installHeadlessSnapshot(snapshot(2, "cold"));
  syncAgentProjectScope();
  await vi.waitFor(() => expect(piAgentRuntime.getActiveConversationId("cold", "main")).toBe("latest"));
  pushAgentMessage({ role: "user", userText: "live", htmlBody: "live" });
  finish([{ role: "user", content: "recent history" }]);
  const text = () => wb.agentChatHistory.map(m => m.userText);
  await vi.waitFor(() => expect(text()).toEqual(["recent history", "live"]));
  await switchAgentConversation("default");
  expect(text()).toEqual(["original default"]);
  await switchAgentConversation("latest");
  expect(text()).toEqual(["recent history", "live"]);
});

test("project changes reject running replies, including on another branch, then hold new sends until installation", async () => {
  const adapter = (piAgentRuntime as unknown as { adapter: KeystavePiHostAdapter }).adapter;
  const relay = adapter.relayLlmStream;
  const config = piAgentRuntime.getEndpointConfig();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  adapter.relayLlmStream = async () => {
    await gate;
    return { status: 200, body: { choices: [{ message: { content: "done" }, finish_reason: "stop" }] } };
  };
  invoke.mockResolvedValue([]);
  piAgentRuntime.setEndpointConfig({ enabled: true, provider: "openai", modelId: "mock" });
  startAgentConversation();
  const turning = piAgentRuntime.runPrompt("still replying");
  try {
    installHeadlessSnapshot({ ...snapshot(2), active_branch_id: "what-if/alternative" });
    syncAgentProjectScope();
    expect(piAgentRuntime.isBusy()).toBe(false);
    expect((await callIpcResult("switch_project", { project_id: "B" })).error).toBeTruthy();
    expect((await callIpcResult("open_or_init_project_directory", { path: "/B" })).error).toBeTruthy();
    expect((await callIpcResult("relocate_project_directory", { project_id: "A", new_path: "/B" })).error).toBeTruthy();
    expect((await callIpcResult("remove_project_from_registry", { project_id: "A" })).error).toBeTruthy();
    expect((await callIpcResult("set_mcp_project_scope", { scope: "B" })).error).toBeTruthy();
    expect((await callIpcResult("configure_system_tray_display", { mcp_project_scope: "B" })).error).toBeTruthy();
    expect(invoke.mock.calls.some(([name]) => name === "dispatch_ipc")).toBe(false);
  } finally {
    finish();
    await turning;
    piAgentRuntime.setEndpointConfig(config);
    adapter.relayLlmStream = relay;
  }
  await piAgentRuntime.flushSessionWrites();
  expect(invoke).toHaveBeenCalledWith("agent_session_save", expect.objectContaining({
    projectId: "A", projectRoot: "/A", branchId: "main",
  }));
  let apply!: (next: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { apply = resolve; }));
  const pending = callIpcResult("switch_project", { project_id: "B" });
  try {
    await expect(piAgentRuntime.runPrompt("too late")).rejects.toThrow(/changing/);
    const clear = vi.fn();
    await submitAgentPrompt("keep my draft", null, clear);
    expect(clear).not.toHaveBeenCalled();
    expect(await piAgentRuntime.prepareSessionRelease(new AbortController().signal)).toBe(false);
  } finally {
    apply(snapshot(3, "B"));
    await pending;
  }
  expect(piAgentRuntime.isLeavingSession()).toBe(false);
  expect(wb.SNAP?.active_project_id).toBe("B");
});

test("an externally moved or upgraded project needs explicit consent before skipping its failed save", async () => {
  invoke.mockImplementation(async name => {
    if (name === "agent_session_save") throw new Error("project has changed");
    return [];
  });
  piAgentRuntime.startConversation("A", "main");
  piAgentRuntime.resetCurrentBranchSession();
  expect((await callIpcResult("switch_project", { project_id: "B" })).error).toContain("project has changed");
  expect(wb.actionConfirmModalState.targetDetail).toContain("/A");
  closeActionConfirmModal("cancel");
  expect(piAgentRuntime.hasPendingSessionWrites("A")).toBe(true);
  // A native tray or MCP switch can bypass the navigation hook.
  installHeadlessSnapshot(snapshot(2, "B"));
  const attempt = new AbortController();
  await expect(piAgentRuntime.prepareSessionRelease(attempt.signal)).rejects.toThrow(/project has changed/);
  attempt.abort();
  expect(wb.actionConfirmModalState.actionKey).toBe("agent-unsaved-sessions");
  await confirmActionConfirmModal();
  expect(piAgentRuntime.hasPendingSessionWrites("A")).toBe(false);
  const retry = new AbortController();
  expect(await piAgentRuntime.prepareSessionRelease(retry.signal)).toBe(true);
  retry.abort();
  expect(invoke.mock.calls.every(([name, args]) => name === "agent_session_save" && args.projectRoot === "/A")).toBe(true);
});

test.each(["project", "conversation"])("a committed principle retires its own draft after a %s switch", async (change) => {
  let finish!: (value: unknown) => void;
  invoke.mockImplementation(async name => name === "dispatch_ipc" ? new Promise(resolve => { finish = resolve; }) : []);
  document.body.innerHTML = '<div id="agent-chat-feed"></div>';
  startAgentConversation();
  const owner = piAgentRuntime.getActiveConversationId("A", "main");
  pushAgentMessage({
    role: "agent", id: "late", htmlBody: "",
    card: { kind: "principle_draft", title: "Draft", tone: "gold",
      draft: { title: "Late", content: "A's principle", sources: [], candidates: [] } },
  });
  const target = document.querySelector('[data-card-action="write-principle"]')!;
  const pending = onAgentFeedClick({ target } as unknown as MouseEvent);
  if (change === "project") {
    installHeadlessSnapshot(snapshot(3, "B"));
    syncAgentProjectScope();
  }
  startAgentConversation();
  finish({ snapshot: snapshot(2), result: {
    project_id: "A", branch_id: "main", file_path: "principles/core-principles.md",
    principle_id: "assigned", mutation_id: "mut-late",
  } });
  await pending;
  expect(wb.agentChatHistory).toEqual([]);
  if (change === "project") {
    expect(wb.SNAP?.active_project_id).toBe("B");
    installHeadlessSnapshot(snapshot(4));
    syncAgentProjectScope();
  } else {
    await switchAgentConversation(owner);
  }
  expect(wb.agentChatHistory[0].card?.done).toBe(true);
  expect(wb.agentChatHistory[1].card?.mutationId).toBe("mut-late");
  await onAgentFeedClick({ target } as unknown as MouseEvent);
  expect(invoke.mock.calls.filter(([name]) => name === "dispatch_ipc")).toHaveLength(1);
});

test("native transcript saves and deletes include the root and a two-click delete cannot cross roots", async () => {
  const project = { projectId: "A", projectRoot: "/A", branchId: "main" };
  const conversationId = piAgentRuntime.getActiveConversationId("A", "main");
  piAgentRuntime.resetCurrentBranchSession();
  expect(invoke).toHaveBeenCalledWith("agent_session_save", expect.objectContaining({
    ...project, conversationId, messages: [],
  }));
  triggerAgentConversationDelete("other");
  installHeadlessSnapshot({ ...snapshot(2), active_project_root: "/moved" });
  triggerAgentConversationDelete("other");
  expect(invoke).toHaveBeenCalledTimes(1);
  installHeadlessSnapshot(snapshot(3));
  await piAgentRuntime.deleteConversation("A", "main", "other");
  expect(invoke).toHaveBeenCalledWith("agent_session_delete", { ...project, conversationId: "other" });
});

test.each([
  ["case", "中文标题", "cases/new-case.md"],
  ["source", "会议记录.md", "sources/会议记录.md"],
  ["source", "docs/file.txt", "sources/docs/file.txt"],
])("document cards use the host path for %s %s and only the matching receipt", async (kind, id, file_path) => {
  const create = () => piAgentRuntime.invokeEvalTool("keystave_create_document", { kind, id, title: "Title" });
  const result = { project_id: "A", branch_id: "main", file_path, mutation_id: "mut-create" };
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2), result });
  const card = await create();
  expect(card.details).toMatchObject({
    kind: "write_diff", filePath: file_path, traceDetail: file_path,
    mutationId: "mut-create", diffCode: `+ ${file_path} — Title`,
  });
  for (const invalid of [null, { ...result, project_id: "B" }, { ...result, mutation_id: "" }]) {
    invoke.mockResolvedValueOnce({ snapshot: snapshot(3), result: invalid });
    await expect(create()).rejects.toThrow(/creation receipt/);
  }
});

test("a rejected capture cannot claim the last successful mutation or offer to undo it", async () => {
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2), error: "invalid case path" });
  await expect(capture()).rejects.toThrow("invalid case path");
  expect(wb.SNAP?.overview.recent_mutations[0]?.mutation_id).toBe("mut-prior");
  expect(wb.lastKnownMutationId).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({
    command: "submit_cmd_k_dump",
    payload: {
      expected_project_id: "A", expected_branch_id: "main", raw_text: "note",
      _origin: { project_id: "A", project_root: "/A", branch_id: "main" },
    },
  });
});

test("a tool invocation captures the project root before yielding to its permission gate", async () => {
  const pending = capture();
  installHeadlessSnapshot({ ...snapshot(2), active_project_root: "/other" });
  await expect(pending).rejects.toThrow(/project or branch changed/);
  expect(invoke).not.toHaveBeenCalled();
});

test("a deferred receipt write cannot be rebound to a moved root or switched branch", async () => {
  const origin = { project_id: "A", project_root: "/A", branch_id: "main" };
  for (const changed of [{ active_project_root: "/moved" }, { active_branch_id: "what-if/other" }]) {
    installHeadlessSnapshot({ ...snapshot(2), ...changed });
    await expect(callWriteWithReceipt("submit_cmd_k_dump", { raw_text: "old" }, origin)).rejects.toThrow();
  }
  expect(invoke).not.toHaveBeenCalled();
});

test("a mode draft validated after a project switch is never applied to the new project", async () => {
  document.body.innerHTML = `<div data-mode-draft-card="true">
    <code data-mode-yaml>id: custom</code><button data-mode-draft-action="apply-project"></button>
  </div>`;
  invoke.mockResolvedValueOnce({ snapshot: snapshot(2, "B"), result: { valid: true, id: "custom" } });
  await onAgentFeedClick({ target: document.querySelector("button") } as unknown as MouseEvent);
  expect(wb.SNAP?.active_project_id).toBe("B");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0]?.[1]).toMatchObject({ command: "validate_mode_draft" });
});

test("a pending onboarding confirmation cannot start a turn for another root, branch or conversation", () => {
  const start = vi.fn();
  const ask = () => requestAgentTurnWithPopover(document.createElement("button"), "extract", {
    kind: "confirm_agent_turn", title: "Extract", badge: "Write", targetCode: "Alpha",
    description: "Extract sources", submitLabel: "Confirm", tone: "write",
  }, start);
  for (const changed of [{ active_project_root: "/moved" }, { active_branch_id: "what-if/other" }]) {
    ask();
    installHeadlessSnapshot({ ...snapshot(2), ...changed });
    confirmAgentQuickConfirmPopover();
    installHeadlessSnapshot(snapshot(3));
  }
  ask();
  piAgentRuntime.startConversation("A", "main", "other");
  confirmAgentQuickConfirmPopover();
  expect(start).not.toHaveBeenCalled();
  ask();
  confirmAgentQuickConfirmPopover();
  expect(start).toHaveBeenCalledTimes(1);
});

test("a sandbox card uses the host's assigned ID, exact file and single batch mutation", async () => {
  const snap = snapshot(2);
  const branch = "what-if/probe";
  snap.active_branch_id = branch;
  snap.overview.what_if_details = [{
    branch_id: branch, parent_branch_id: "main", pivot_node_id: "base", case_id: "one",
    title: "Probe", hypothesis: "", node_count: 0, generation_id: "generation-A",
  }];
  installHeadlessSnapshot(snap);
  piAgentRuntime.syncSessionBranch("A", branch);
  invoke.mockImplementation(async (name) => name === "dispatch_ipc" ? {
    snapshot: snap,
    result: {
      upserted_node_ids: ["w-base"], remapped_node_ids: { base: "w-base" },
      file_path: "what-if/probe.md", mutation_id: "mut-batch",
    },
  } : []);
  const result = await piAgentRuntime.invokeEvalTool("keystave_upsert", {
    nodes: [{ id: "#base", kind: "fact", content: "Alternative" }],
  });
  expect(invoke).toHaveBeenCalledWith("dispatch_ipc", expect.objectContaining({
    command: "upsert_what_if_nodes",
    payload: expect.objectContaining({
      branch_id: branch, generation_id: "generation-A",
      _origin: { project_id: "A", project_root: "/A", branch_id: branch },
    }),
  }));
  expect(result.details).toMatchObject({
    kind: "write_diff", nodeId: "w-base", nodeIds: ["w-base"], mutationId: "mut-batch",
    filePath: "what-if/probe.md", diffCode: expect.stringContaining("#w-base Alternative"),
  });
});

test("two captures keep their own receipt when a newer snapshot is installed first", async () => {
  let resolveFirst!: (response: unknown) => void;
  invoke.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
  invoke.mockResolvedValueOnce({
    snapshot: snapshot(3),
    result: { ...receipt, mutation_id: "mut-next", upserted_node_ids: ["other"] },
  });
  const first = capture();
  const second = await capture();
  resolveFirst({ snapshot: snapshot(2), result: receipt });
  expect(second.details).toMatchObject({ mutationId: "mut-next", nodeIds: ["other"] });
  expect((await first).details).toMatchObject({
    kind: "write_diff", mutationId: "mut-here", nodeIds: ["n-1", "n-2"], filePath: "cases/written.md",
  });
  expect(wb.SNAP?.revisions?.scene).toBe(3);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("missing, empty and cross-project receipts fail closed even with a usable snapshot", async () => {
  for (const result of [null, {}, { ...receipt, mutation_id: "" },
    { ...receipt, upserted_node_ids: [] }, { ...receipt, project_id: "B" }]) {
    invoke.mockResolvedValueOnce({ snapshot_omitted: true, result });
    await expect(capture()).rejects.toThrow();
  }
  invoke.mockResolvedValueOnce({ snapshot: snapshot(4, "B"), result: receipt });
  await expect(capture()).rejects.toThrow();
  expect(wb.SNAP?.active_project_id).toBe("B");
});

test("a principle draft only submits once, freezes the inputs and unlocks on failure for retry", async () => {
  document.body.innerHTML = '<div id="agent-chat-feed"></div>';
  renderAgentChatFeed(true);
  const draft = {
    title: "Rule", content: "Keep this", sources: ["one"],
    candidates: [{ id: "one", label: "One", status: "active" }],
  };
  pushAgentMessage({
    role: "agent", id: "draft", htmlBody: "",
    card: { kind: "principle_draft", title: "Draft", tone: "gold", draft },
  });
  const button = () => document.querySelector<HTMLButtonElement>('[data-card-action="write-principle"]')!;
  const staleButton = button();
  invoke.mockClear();
  const click = (target: Element) => onAgentFeedClick({ target } as unknown as MouseEvent);
  let release!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const pending = click(staleButton);
  await click(staleButton);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(document.querySelectorAll("[data-msg-id=draft]:disabled")).toHaveLength(4);
  await click(document.querySelector('[data-card-action="toggle-source"]')!);
  const field = document.querySelector("textarea")!;
  field.value = "late input";
  onAgentFeedInput({ target: field } as unknown as Event);
  release({ snapshot: snapshot(2), error: "conflict" });
  await pending;
  expect(button().disabled).toBe(false);
  expect(document.querySelector("textarea")!.value).toBe("Keep this");
  expect(draft.sources).toEqual(["one"]);
  invoke.mockResolvedValueOnce({ snapshot: snapshot(3), result: {
    project_id: "A", branch_id: "main", file_path: "principles/core-principles.md",
    principle_id: "assigned", mutation_id: "mut-principle",
  } });
  await click(button());
  await click(staleButton);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(button()).toBeNull();
});

test("principle and branch errors cannot be converted into an unrelated success", async () => {
  invoke.mockResolvedValue({ snapshot: snapshot(2), error: "write failed" });
  await expect(piAgentRuntime.invokeEvalTool("keystave_distill_principle", {
    title: "new", content: "test", derived_from: [], commit_immediately: true,
  })).rejects.toThrow("write failed");
  await expect(piAgentRuntime.invokeEvalTool("keystave_branch_what_if", {
    branch_slug: "draft", title: "test", pivot_node_id: "#p", hypothesis: "test",
    decision_content: "", auto_execute: true,
  })).rejects.toThrow("write failed");
  await expect(executeDistillPrincipleWrite("new", "test", [])).rejects.toThrow("write failed");
  expect(wb.lastKnownMutationId).toBeNull();

  invoke.mockResolvedValueOnce({ snapshot: snapshot(3), result: {
    project_id: "A", branch_id: "main", file_path: "principles/core-principles.md",
    principle_id: "assigned", mutation_id: "mut-principle",
  } });
  const principle = await piAgentRuntime.invokeEvalTool("keystave_distill_principle", {
    title: "new", content: "test", derived_from: [], commit_immediately: true,
  });
  expect(principle.details).toMatchObject({
    kind: "write_diff", mutationId: "mut-principle", nodeId: "assigned",
  });
});

test("a rejected project switch restores the active selection and reports the error", async () => {
  document.body.innerHTML = '<select id="project-select"><option>A</option><option>B</option></select>';
  const select = document.querySelector("select")!;
  const release = notifyToastProviderMounted();
  const add = vi.spyOn(toastManager, "add");
  try {
    wireToolbarControls();
    select.value = "B";
    invoke.mockResolvedValueOnce({ snapshot: snapshot(1), error: "Duplicate node" });
    await select.onchange?.(new Event("change"));
    expect(select.value).toBe("A");
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Duplicate node" });
  } finally {
    release();
  }
});
