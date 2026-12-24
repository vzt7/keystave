import { afterEach, expect, test, vi } from "vitest";
import type { TauriChannel } from "../core/ipc.ts";
import { installHeadlessSnapshot } from "../core/ipcSnapshots.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import type { RelayEvent } from "./agentRelay.ts";
import { organizerStore, syncOrganizer } from "./organizer.ts";
import { ORGANIZE } from "./organizerPrompt.ts";

const job = {
  path: "sources/Inbox/budget.md", token: "lease-1", content: "五月预算要重新核对。",
  context: [], kinds: ["fact"],
};

// Exercise the actual scheduler, IPC envelopes, relay abort handler and SSE decoder.
async function startJob() {
  vi.useFakeTimers();
  const snap = {
    active_project_id: "A", active_project_root: "/A", active_branch_id: "main",
    agent_permission: "confirm_risky",
    byok: {
      byok_configured: true,
      effective_config: { enabled: true, model: "test", provider: "openai", base_url: "https://example.test" },
    },
  } as unknown as RuntimeSnapshot;
  const actions: Record<string, unknown>[] = [];
  const renewals: number[] = [];
  let started = 0;
  let issued = false;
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
    const next = !issued && payload.action === "poll" ? job : undefined;
    if (next) issued = true;
    return {
      snapshot_omitted: true,
      result: { enabled: true, folder: "Inbox", pending: issued ? 0 : 1, review: [], job: next },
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

test("a slow organizer stream renews every 45 seconds until completion and applies once", async () => {
  const { actions, renewals, channel, invoke } = await startJob();
  await vi.advanceTimersByTimeAsync(100_001);
  expect(organizerStore.getState().busy).toBe(job.path);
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
  channel.onmessage({ kind: "done", outcome: { status: 200, body: null } });
  await vi.advanceTimersByTimeAsync(90_000);
  expect(organizerStore.getState().busy).toBe("");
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
      enabled: true, folder: "Inbox", pending: 0, review: [], model_bundled: mode === "immediate" || undefined,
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
  expect(organizerStore.getState().model_bundled).toBe(mode === "immediate");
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
