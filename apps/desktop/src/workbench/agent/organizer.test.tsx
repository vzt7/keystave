import "../../testEffortCatalog.ts";
import { afterEach, expect, test, vi } from "vitest";
import { setEffort } from "../../reasoningEffort.ts";
import type { TauriChannel } from "../core/ipc.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import type { RelayEvent } from "./agentRelay.ts";
import { enqueueManual, extractionApproval, organizerStore, pauseOrganizer, resolveCause, syncOrganizer, tickBackgroundExtraction } from "./organizer.ts";
import { ORGANIZE, type OrganizerJob } from "./organizerPrompt.ts";

const job = {
  path: "sources/Inbox/budget.md", token: "lease-1", content: "五月预算要重新核对。",
  context: [], kinds: ["fact"],
};

// Exercise the actual scheduler, IPC envelopes, relay abort handler and SSE decoder.
async function startJob(model = "test", deferSync = false) {
  vi.useFakeTimers();
  const snap = {
    active_project_id: "A", active_project_root: "/A", active_branch_id: "main",
    vault_files: [{ rel_path: job.path }, { rel_path: "sources/next.md" }],
    agent_permission: "confirm_risky",
    byok: {
      byok_configured: true,
      effective_config: { enabled: true, model, provider: "openai", base_url: "https://example.test" },
    },
  } as unknown as RuntimeSnapshot;
  const actions: Record<string, unknown>[] = [];
  const renewals: number[] = [];
  let started = 0;
  const jobs: OrganizerJob[] = [job];
  let channel!: TauriChannel<RelayEvent>;
  const invoke = vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "byok_proxy_stream") {
      started = Date.now();
      channel = args.onEvent as TauriChannel<RelayEvent>;
      return;
    }
    if (cmd === "byok_proxy_cancel") return;
    if (cmd !== "dispatch_ipc" || args.command !== "organizer") throw new Error("Unexpected command");
    const payload = args.payload as Record<string, unknown>;
    actions.push(payload);
    if (payload.action === "renew") renewals.push(Date.now() - started);
    if (payload.action === "enqueue") jobs.push({ ...job, path: "sources/next.md", token: "lease-2", manual: true });
    const next = payload.action === "poll" ? jobs.shift() : undefined;
    return {
      snapshot_omitted: true,
      result: {
        enabled: true, folder: "Inbox", pending: jobs.length + Number(payload.action === "enqueue"), review: [], job: next,
        manual: Number(next?.manual || jobs.some(j => j.manual)),
        ...(deferSync && payload.action === "apply" && { enabled: false, checkpoint_pending: true }),
        ...(payload.action === "enqueue" && { enqueue: { queued: 1, reused: 1, skipped: 0 } }),
      },
    };
  });
  vi.stubGlobal("__TAURI__", { core: { invoke, Channel: class {} } });
  installHeadlessSnapshot(snap);
  syncOrganizer(snap);
  await vi.advanceTimersByTimeAsync(200);
  expect(organizerStore.getState().busy).toBe(job.path);
  const stream = invoke.mock.calls.find(([cmd]) => cmd === "byok_proxy_stream")!;
  expect(stream[1].scope).toMatchObject({ organizer_token: job.token });
  return { actions, renewals, channel, invoke, requestId: stream[1].requestId };
}

afterEach(() => {
  syncOrganizer({} as RuntimeSnapshot);
  installHeadlessSnapshot(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("a cause verdict sends the finding token to the host without requesting a model turn", async () => {
  const { actions, invoke } = await startJob();
  const before = invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream").length;
  await resolveCause("verified-review", "withdraw");
  expect(actions.at(-1)).toMatchObject({ action: "resolve_cause", token: "verified-review", decision: "withdraw" });
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream")).toHaveLength(before);
});

test("manual and automatic jobs read extraction effort when each request starts", async () => {
  const model = "gpt-5.2";
  setEffort("openai", model, "chat", "xhigh");
  setEffort("openai", model, "extract", "medium");
  try {
    const { channel, invoke } = await startJob(model);
    await enqueueManual(["sources/next.md"]);
    setEffort("openai", model, "extract", "low");
    const tool = { function: { name: ORGANIZE, arguments: '{"nodes":[],"review":"check"}' } };
    channel.onmessage({ kind: "done", outcome: {
      status: 200, body: { choices: [{ message: { tool_calls: [tool] }, finish_reason: "tool_calls" }] },
    } });
    await vi.advanceTimersByTimeAsync(1_100);
    const streams = invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream").map(([, args]) => args);
    expect(streams).toMatchObject([
      { scope: { organizer_token: "lease-1" }, body: { model, reasoning_effort: "medium" } },
      { scope: { organizer_token: "lease-2" }, body: { model, reasoning_effort: "low" } },
    ]);
    expect(invoke.mock.calls.some(([cmd]) => cmd === "byok_proxy_cancel")).toBe(false);
  } finally {
    setEffort("openai", model, "chat", null);
    setEffort("openai", model, "extract", null);
  }
});

test("a committed job with pending host sync retries only local status after extraction stops", async () => {
  const { actions, channel, invoke } = await startJob("test", true);
  const tool = { function: { name: ORGANIZE, arguments: '{"nodes":[],"review":"check"}' } };
  channel.onmessage({ kind: "done", outcome: {
    status: 200, body: { choices: [{ message: { tool_calls: [tool] }, finish_reason: "tool_calls" }] },
  } });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(organizerStore.getState()).toMatchObject({ enabled: false, manual: 0, checkpoint_pending: true, error: "" });
  expect(actions.map(a => a.action)).toEqual(["status", "poll", "apply"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(actions.at(-1)?.action).toBe("status");
  expect(organizerStore.getState().checkpoint_pending).toBe(false);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream")).toHaveLength(1);
});

test("a slow organizer stream renews every 45 seconds until completion and applies once", async () => {
  const { actions, renewals, channel, invoke } = await startJob();
  const started = Date.now();
  await vi.advanceTimersByTimeAsync(100_001);
  expect(organizerStore.getState().busy).toBe(job.path);
  expect(organizerStore.getState().activity).toEqual({ started });
  expect(renewals).toEqual([45_000, 90_000]);
  await vi.advanceTimersByTimeAsync(35_000);
  expect(renewals).toEqual([45_000, 90_000, 135_000]);
  expect(actions.filter(a => a.action === "renew").map(a => a.token)).toEqual(Array(3).fill(job.token));
  expect(actions.some(a => a.action === "apply" || a.action === "fail")).toBe(false);

  const proposal = {
    nodes: [{ key: "n1", kind: "fact", content: job.content, line_start: 1, line_end: 1, edges: [] }],
    review: "",
  };
  const tool = { function: { name: ORGANIZE, arguments: JSON.stringify(proposal) } };
  channel.onmessage({ kind: "data", data: JSON.stringify({
    choices: [{ delta: { tool_calls: [tool] }, finish_reason: "tool_calls" }],
  }) });
  expect(organizerStore.getState().activity).toEqual({ started, lastData: Date.now() });
  expect(JSON.stringify(organizerStore.getState())).not.toContain(job.content);
  channel.onmessage({ kind: "done", outcome: { status: 200, body: null } });
  await vi.advanceTimersByTimeAsync(90_000);
  expect(organizerStore.getState().busy).toBe("");
  expect(organizerStore.getState().activity).toBeUndefined();
  expect(renewals).toHaveLength(3);
  expect(invoke.mock.calls.some(([cmd]) => cmd === "byok_proxy_cancel")).toBe(false);
  expect(actions.filter(a => a.action === "apply" || a.action === "fail")).toEqual([
    expect.objectContaining({ action: "apply", token: job.token, proposal }),
  ]);
});

test("a context error inside SSE survives relay cancellation without persisting provider text", async () => {
  const { actions, renewals, channel, invoke, requestId } = await startJob();
  const error = { code: "context_length_exceeded", message: `Private provider detail: ${job.content}` };
  channel.onmessage({ kind: "data", data: JSON.stringify({ error }) });
  expect(invoke).toHaveBeenCalledWith("byok_proxy_cancel", { requestId });
  channel.onmessage({ kind: "error", message: "Aborted" });
  await vi.advanceTimersByTimeAsync(45_000);

  expect(renewals).toEqual([]);
  expect(actions.filter(a => a.action === "apply" || a.action === "fail")).toEqual([
    expect.objectContaining({ action: "fail", token: job.token, reason: "context" }),
  ]);
  expect(organizerStore.getState().busy).toBe("");
  expect(JSON.stringify([actions, organizerStore.getState()])).not.toMatch(/Private provider detail|五月预算/);
});

test("native tray ticks service overdue renewals and polls once even with suspended JS timers", async () => {
  const { actions, renewals, channel, invoke } = await startJob();
  // Advance wall time only, leaving the WebView timer queue frozen.
  const tick = async (elapsed: number) => {
    vi.setSystemTime(Date.now() + elapsed);
    tickBackgroundExtraction();
    tickBackgroundExtraction();
    await vi.advanceTimersByTimeAsync(0);
  };
  await tick(40_000);
  expect(renewals).toEqual([]);
  await tick(10_000);
  await tick(50_000);
  expect(renewals).toEqual([50_000, 100_000]);
  const proposal = {
    nodes: [{ key: "n1", kind: "fact", content: job.content, line_start: 1, line_end: 1, edges: [] }],
    review: "",
  };
  const tool = { function: { name: ORGANIZE, arguments: JSON.stringify(proposal) } };
  channel.onmessage({ kind: "done", outcome: {
    status: 200, body: { choices: [{ message: { tool_calls: [tool] }, finish_reason: "tool_calls" }] },
  } });
  await vi.advanceTimersByTimeAsync(0);
  expect(actions.filter(a => a.action === "apply")).toHaveLength(1);
  await tick(20_000);
  expect(actions.filter(a => a.action === "poll")).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(11_999);
  expect(actions.filter(a => a.action === "poll")).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(actions.filter(a => a.action === "poll")).toHaveLength(3);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream")).toHaveLength(1);
  syncOrganizer({} as RuntimeSnapshot);
  await tick(90_000);
  expect(actions.filter(a => a.action === "poll")).toHaveLength(3);
  expect(renewals).toHaveLength(2);
});

test.each(["immediate", "delayed"])("%s semantic matching checks a new pair once without spinning on a model download", async mode => {
  vi.useFakeTimers();
  const snap = {
    active_project_id: "A", active_project_root: "/A", active_branch_id: "main",
    agent_permission: "confirm_risky",
    byok: {
      byok_configured: true,
      effective_config: { enabled: true, model: "test", provider: "openai", base_url: "https://example.test" },
    },
  } as unknown as RuntimeSnapshot;
  const progress = { phase: "scan", extracted: 2, total: 2, checked: 0, checks: 0, links: 0 };
  const pairs = [["point1", "point2"]];
  const context = [{ id: "point1", owned: true }, { id: "point2", owned: false }];
  const proposal = { decisions: [{ from: "point1", target: "point2", relation: "none" }] };
  let polls = 0;
  const linkPoll = mode === "delayed" ? 4 : 2;
  const applies: unknown[] = [];
  const invoke = vi.fn(async (cmd: string, args: Record<string, any>) => {
    if (cmd === "byok_proxy_stream") {
      const channel = args.onEvent as TauriChannel<RelayEvent>;
      const tool = { function: { name: ORGANIZE, arguments: JSON.stringify({ decisions: [{ from: "p1", target: "p2", relation: "none" }] }) } };
      channel.onmessage({ kind: "done", outcome: {
        status: 200, body: { choices: [{ message: { tool_calls: [tool] }, finish_reason: "tool_calls" }] },
      } });
      return;
    }
    const { action } = args.payload;
    if (action === "apply") applies.push(args.payload.proposal);
    if (action === "poll") polls++;
    const link = action === "poll" && polls === linkPoll;
    const model = polls === 2 ? "offline" : "downloading";
    return { snapshot_omitted: true, result: {
      enabled: true, folder: "Inbox", pending: 0, review: [],
      progress: link ? { ...progress, phase: "link", checks: 1 } :
        polls === 1 ? progress : polls > 1 && polls < linkPoll ? { ...progress, phase: "idle", model } :
          { ...progress, phase: "idle", checks: 1, checked: 1 },
      job: link ? { ...job, phase: "link", pairs, context } : undefined,
    } };
  });
  vi.stubGlobal("__TAURI__", { core: { invoke, Channel: class {} } });
  installHeadlessSnapshot(snap);
  syncOrganizer(snap);
  await vi.advanceTimersByTimeAsync(200);
  expect(organizerStore.getState().progress).toEqual(progress);
  await vi.advanceTimersByTimeAsync(200);
  if (mode === "delayed") {
    for (const model of ["offline", "downloading"]) {
      expect(organizerStore.getState().progress).toMatchObject({ model, phase: "idle" });
      expect(applies).toHaveLength(0);
      const before = polls;
      await vi.advanceTimersByTimeAsync(11_999);
      expect(polls).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
    }
  }
  expect(applies).toEqual([proposal]);
  expect(organizerStore.getState().progress).toMatchObject({ phase: "idle", checked: 1 });
  await vi.advanceTimersByTimeAsync(11_000);
  expect(polls).toBe(linkPoll);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(polls).toBe(linkPoll + 1);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream")).toHaveLength(1);
  syncOrganizer({} as RuntimeSnapshot);
  expect(organizerStore.getState().progress).toBeUndefined();
});

test("enqueue joins a live automatic stream without another poll or interrupting renewal", async () => {
  const { actions, renewals, invoke } = await startJob();
  const activity = organizerStore.getState().activity;
  await enqueueManual([job.path, "sources/next.md", job.path]);
  expect(actions.at(-1)).toMatchObject({
    action: "enqueue", sources: [job.path, "sources/next.md"], provider: "openai", model: "test",
    _origin: { project_id: "A", project_root: "/A", branch_id: "main" },
  });
  expect(organizerStore.getState()).toMatchObject({ manual: 1, busy: job.path, activity, pending: 2 });
  await vi.advanceTimersByTimeAsync(46_000);
  expect(renewals).toEqual([45_000]);
  expect(actions.filter(a => a.action === "poll")).toHaveLength(1);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "byok_proxy_stream")).toHaveLength(1);
  expect(invoke.mock.calls.some(([cmd]) => cmd === "byok_proxy_cancel")).toBe(false);
});

test.each(["allow", "skip", "switch", "read_only"])("one-shot approval without unattended access (%s)", async choice => {
  vi.useFakeTimers();
  const snap = {
    active_project_id: "A", active_project_root: "/A", active_branch_id: "main",
    agent_permission: choice === "read_only" ? "read_only" : "confirm_writes",
    vault_files: [{ rel_path: job.path }],
    byok: {
      byok_configured: true,
      effective_config: { enabled: true, model: "test", provider: "openai", base_url: "https://example.test" },
    },
  } as unknown as RuntimeSnapshot;
  const actions: Record<string, unknown>[] = [];
  const proposal = { nodes: [{ topic: "Budget", key: "n", kind: "fact", content: job.content }], review: "" };
  let pending = false;
  const invoke = vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "byok_proxy_stream") {
      const tool = { function: { name: ORGANIZE, arguments: JSON.stringify(proposal) } };
      (args.onEvent as TauriChannel<RelayEvent>).onmessage({ kind: "done", outcome: {
        status: 200, body: { choices: [{ message: { tool_calls: [tool] }, finish_reason: "tool_calls" }] },
      } });
      return;
    }
    if (cmd !== "dispatch_ipc") throw new Error(cmd);
    const payload = args.payload as Record<string, unknown>;
    actions.push(payload);
    const action = payload.action;
    if (action === "enqueue") pending = true;
    if (action === "decline" || action === "apply") pending = false;
    return { snapshot_omitted: true, result: {
      enabled: false, manual: Number(pending), pending: Number(pending), review: [],
      job: action === "poll" && pending ? { ...job, manual: true } : undefined,
    } };
  });
  vi.stubGlobal("__TAURI__", { core: { invoke, Channel: class {} } });
  installHeadlessSnapshot(snap);
  syncOrganizer(snap);
  await vi.advanceTimersByTimeAsync(1000);
  expect(actions.map(a => a.action)).toEqual(["status"]);
  if (choice === "read_only") {
    await expect(enqueueManual([job.path])).rejects.toThrow();
    expect(actions).toHaveLength(1);
    return;
  }
  await expect(enqueueManual(["sources/disappeared.md"])).rejects.toThrow();
  await enqueueManual([job.path]);
  await vi.advanceTimersByTimeAsync(0);
  const approval = extractionApproval.getState().current!;
  expect(approval).toMatchObject({ path: job.path, proposal });
  expect(organizerStore.getState().activity?.awaitingApproval).toBe(true);
  await pauseOrganizer();
  await vi.advanceTimersByTimeAsync(46_000);
  expect(actions.map(a => a.action)).toEqual(["status", "enqueue", "poll", "pause", "renew"]);
  if (choice === "switch") syncOrganizer({} as RuntimeSnapshot);
  approval.decide(choice !== "skip");
  approval.decide(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(extractionApproval.getState().current).toBeNull();
  const tail = actions.slice(5);
  if (choice === "switch") expect(tail).toEqual([]);
  else {
    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject(choice === "allow"
      ? { action: "apply", token: job.token, proposal, confirmed: true }
      : { action: "decline", token: job.token });
  }
});
