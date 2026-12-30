import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BUILTIN_AGENT_TOOL_NAMES,
  classifyToolCall,
  gateFor,
  normalizePermission,
  PERMISSION_LEVELS,
} from "./piAgentPermissions.ts";
import { KeystavePiAgentRuntime, type KeystavePiHostAdapter, type PiToolConfirmation } from "./piAgentRuntime.ts";
import { buildHostDocumentTools } from "./piHostTools.ts";
import { buildUserActionTools } from "./piUserActions.ts";

test("tool calls are classified by what they would do, arguments included", () => {
  assert.equal(classifyToolCall("keystave_recall", {}), "read");
  assert.equal(classifyToolCall("keystave_list_sources", { unextracted_only: true }), "read");
  assert.equal(classifyToolCall("keystave_read_document", { path: "cases/a.md" }), "read");
  assert.equal(classifyToolCall("keystave_invalidate", { target_node_id: "n-1" }), "read", "audit only");
  assert.equal(classifyToolCall("keystave_invalidate", { target_node_id: "n-1", apply: true }), "write");
  assert.equal(classifyToolCall("keystave_branch_what_if", { branch_slug: "a" }), "read", "a proposal");
  assert.equal(classifyToolCall("keystave_branch_what_if", { branch_slug: "a", auto_execute: true }), "write");
  assert.equal(classifyToolCall("keystave_distill_principle", { commit_immediately: true }), "write");
  assert.equal(classifyToolCall("keystave_navigate", { action: "focus_node", value: "n-1" }), "view");
  assert.equal(classifyToolCall("keystave_edit_document", {}), "write");
  assert.equal(classifyToolCall("keystave_create_document", {}), "write");
  assert.equal(classifyToolCall("keystave_manage_what_if", { action: "discard" }), "danger");
  assert.equal(classifyToolCall("keystave_manage_what_if", { action: "promote" }), "danger");
  assert.equal(classifyToolCall("keystave_undo", { mutation_id: "m" }), "danger");
  assert.equal(classifyToolCall("audit_causal_risk", {}), "write", "plugin tools count as writes");
});

test("each permission level allows, confirms or blocks each risk", () => {
  const table = PERMISSION_LEVELS.map((level) =>
    (["read", "view", "write", "danger"] as const).map((risk) => gateFor(level, risk)).join(" "),
  );
  assert.deepEqual(table, [
    "allow allow block block",
    "allow allow confirm confirm",
    "allow allow allow confirm",
    "allow allow allow allow",
  ]);
});

test("unknown levels fall back to asking before risky operations", () => {
  assert.equal(normalizePermission(undefined), "confirm_risky");
  assert.equal(normalizePermission("sudo"), "confirm_risky");
  assert.equal(normalizePermission("read_only"), "read_only");
});


function gatedRuntime(adapter: Partial<KeystavePiHostAdapter> = {}) {
  const commands: Array<{ command: string; payload: any }> = [];
  const live = {
    project_id: "p",
    project_name: "P",
    project_mode: "general",
    active_file_path: "cases/w.md",
    active_branch_id: "what-if/a",
    scrubber_timestamp: null,
    highlighted_entity: null,
    focused_node_id: null,
    pinned_node_ids: [],
    nodes: [],
    edges: [],
  };
  const runtime = new KeystavePiAgentRuntime({
    getVaultContext: () => live,
    executeUpsert: async () => ({ node_id: "n", kind: "note", file_path: "cases/w.md", markdown_line: "" }),
    runCommand: async (command, payload) => {
      commands.push({ command, payload });
      if (command.startsWith("create_")) {
        return { project_id: "p", branch_id: "main", mutation_id: "m",
          file_path: command === "create_source_file" ? "sources/memo.md" : "cases/memo.md" };
      }
    },
    navigate: async () => {},
    ...adapter,
  });
  return { runtime, commands, live };
}

/** Runs one gated call the way pi-agent-core does: the gate first, then the tool if allowed. */
async function callGated(runtime: KeystavePiAgentRuntime, name: string, args: Record<string, unknown>, confirm?: (r: PiToolConfirmation) => Promise<boolean>) {
  const tool = (runtime.agent.state.tools as any[]).find((t) => t.name === name);
  const gate = await (runtime as any).gateToolCall({ toolCall: { id: "c1", name }, args }, undefined, confirm);
  if (gate?.block) return { blocked: gate.reason as string };
  return { result: await tool.execute("c1", args) };
}

test("the default level runs writes and asks before dangerous operations", async () => {
  const { runtime, commands, live } = gatedRuntime();
  live.active_branch_id = "main";
  runtime.syncSessionBranch("p", "main");
  const asked: PiToolConfirmation[] = [];
  const write = await callGated(runtime, "keystave_create_document", { kind: "source", id: "s1", title: "T" }, async (r) => {
    asked.push(r);
    return true;
  });
  assert.ok(write.result);
  assert.equal(asked.length, 0, "a reversible write does not ask");

  live.active_branch_id = "what-if/a";
  runtime.syncSessionBranch("p", "what-if/a");
  const declined = await callGated(runtime, "keystave_manage_what_if", { action: "discard" }, async (r) => {
    asked.push(r);
    return false;
  });
  assert.equal(asked.at(-1)?.risk, "danger");
  assert.equal(asked.at(-1)?.tool, "keystave_manage_what_if");
  assert.match(declined.blocked!, /declined/);
  assert.ok(!commands.some((c) => c.command === "discard_what_if_branch"), "a declined call never runs");

  const approved = await callGated(runtime, "keystave_manage_what_if", { action: "discard" }, async () => true);
  assert.ok(approved.result);
  assert.deepEqual(commands.at(-1), { command: "discard_what_if_branch", payload: { branch_id: "what-if/a" } });
});

test("approvals keep the initiating branch separate from the target, even with another conversation open", async () => {
  const writes: unknown[] = [];
  const { runtime, live } = gatedRuntime({
    runCommand: async (command, payload, origin) => { writes.push({ command, payload, origin }); },
  });
  Object.assign(live, { active_branch_id: "main", project_root: "/projects/p" });
  runtime.syncSessionBranch("p", "main");
  const args = { action: "discard", branch_id: "what-if/a" };
  await callGated(runtime, "keystave_manage_what_if", args, async () => {
    runtime.startConversation("p", "main", "parallel");
    return true;
  });
  assert.deepEqual(writes, [{
    command: "discard_what_if_branch",
    payload: { branch_id: "what-if/a" },
    origin: { project_id: "p", project_root: "/projects/p", branch_id: "main" },
  }]);

  for (const changed of [{ active_branch_id: "what-if/a" }, { project_root: "/moved" }, { project_id: "q" }]) {
    Object.assign(live, { project_id: "p", active_branch_id: "main", project_root: "/projects/p" });
    const result = await callGated(runtime, "keystave_manage_what_if", args, async () => {
      Object.assign(live, changed);
      return true;
    });
    assert.match(result.blocked!, /changed while awaiting approval/);
  }
  assert.equal(writes.length, 1);
});

test("structured tools and atomic sandbox batches check the owning branch before writing", async () => {
  const calls: unknown[] = [];
  const { runtime, live } = gatedRuntime({
    callTool: async (name, _args, origin) => {
      calls.push({ name, origin });
      return { upserted_node_ids: ["n"] };
    },
    upsertWhatIfNodes: async (batch, origin) => {
      calls.push({ generation: batch.generation_id, count: batch.nodes.length, origin });
      return { upserted_node_ids: ["one", "two"], file_path: "what-if/a.md", mutation_id: "mut-1" };
    },
  });
  Object.assign(live, { active_branch_id: "main", project_root: "/projects/p" });
  runtime.syncSessionBranch("p", "main");
  const upsert = () => (runtime.agent.state.tools as any[]).find((t) => t.name === "keystave_upsert");
  const main = upsert();
  const node = { kind: "claim", content: "first" };
  await main.execute("1", { nodes: [node] });
  live.active_branch_id = "what-if/a";
  runtime.syncSessionBranch("p", "what-if/a");
  await assert.rejects(main.execute("2", { nodes: [node] }), /branch switched/);
  await assert.rejects(upsert().execute("3", { nodes: [node] }), /sandbox identity/);
  Object.assign(live, { what_if_generations: { "what-if/a": "gen-a" } });
  await upsert().execute("4", { nodes: [node, { ...node, content: "second" }] });
  assert.deepEqual(calls, [
    { name: "keystave_upsert", origin: { project_id: "p", project_root: "/projects/p", branch_id: "main" } },
    {
      generation: "gen-a", count: 2,
      origin: { project_id: "p", project_root: "/projects/p", branch_id: "what-if/a", generation_id: "gen-a" },
    },
  ]);
});

test("creating a scenario requires an explicit pivot before approval, while an editable draft can leave it blank", async () => {
  const written: string[] = [];
  const { runtime, live } = gatedRuntime({
    executeWhatIfBranch: async (params) => {
      written.push(params.pivot_node_id);
      return { ...params, branch_id: "what-if/test", inserted_node_ids: ["n"] };
    },
  });
  live.active_branch_id = "main";
  runtime.syncSessionBranch("p", "main");
  runtime.setPermissionLevel("confirm_writes");
  const tool = "keystave_branch_what_if";
  const args = { branch_slug: "test", hypothesis: "What if", decision_content: "act", title: "Test" };
  let asked = 0;
  const approve = async () => { asked++; return true; };
  for (const pivot_node_id of [undefined, "", " ", "#", "  #  ", "##"]) {
    const invalid = { ...args, pivot_node_id, auto_execute: true };
    assert.match((await callGated(runtime, tool, invalid, approve)).blocked!, /pivot_node_id/);
    const direct = runtime.agent.state.tools.find((t) => t.name === tool)!;
    await assert.rejects(direct.execute("direct", invalid), /pivot_node_id/);
  }
  assert.ok((await callGated(runtime, tool, { ...args, pivot_node_id: "" }, approve)).result);
  assert.equal(asked, 0);
  assert.deepEqual(written, []);
  await callGated(runtime, tool, { ...args, auto_execute: true, pivot_node_id: " #chosen " }, approve);
  assert.equal(asked, 1);
  assert.deepEqual(written, ["#chosen"]);
});

test("a sandbox invalidation uses only the host-provided generation", async () => {
  const writes: unknown[] = [];
  const { runtime, live } = gatedRuntime({
    callTool: async (_tool, args) => { writes.push(args.generation_id); return {}; },
  });
  runtime.syncSessionBranch("p", "what-if/a");
  const invalidate = () => runtime.invokeEvalTool("keystave_invalidate", {
    target_node_id: "t", case_id: "one", apply: true, generation_id: "untrusted",
  });
  await assert.rejects(invalidate(), /sandbox identity/);
  Object.assign(live, { what_if_generations: { "what-if/a": "original" } });
  await invalidate();
  assert.deepEqual(writes, ["original"]);
});

test("read-only blocks writes without asking, and no one to ask means no", async () => {
  const { runtime } = gatedRuntime();
  runtime.setPermissionLevel("read_only");
  let asked = false;
  const blocked = await callGated(runtime, "keystave_edit_document", { path: "cases/w.md" }, async () => (asked = true));
  assert.match(blocked.blocked!, /read_only/);
  assert.equal(asked, false);
  assert.ok((await callGated(runtime, "keystave_navigate", { action: "focus_node", value: "n-1" })).result, "viewing is fine");

  runtime.setPermissionLevel("confirm_writes");
  const unattended = await callGated(runtime, "keystave_create_document", { kind: "case", id: "c", title: "C" });
  assert.match(unattended.blocked!, /confirmation/);
});

test("user action tools send the workbench's own commands", async () => {
  const sent: Array<[string, any]> = [];
  const shown: Array<[string, string]> = [];
  const tools = buildUserActionTools({
    navigate: async (action, value) => void shown.push([action, value]),
    runCommand: async (command, payload) => {
      sent.push([command, payload]);
      return { branch_id: "main", file_path: "cases/c-1.md", mutation_id: "m" };
    },
    activeBranch: () => "main",
  });
  const byName = (n: string) => tools.find((t) => t.name === n)!;
  await byName("keystave_navigate").execute("1", { action: "switch_branch", value: " what-if/a " });
  await byName("keystave_navigate").execute("1b", { action: "set_view", value: " board-view " });
  await byName("keystave_create_document").execute("2", { kind: "case", id: "c-1", title: "新案卷" });
  await byName("keystave_extract_source").execute("3", { source_path: "sources/s.md", target_case_id: "c-1", excerpt: "一段" });
  await byName("keystave_manage_what_if").execute("4", { action: "delete_step", branch_id: "what-if/a", node_id: "#w-1" });
  await byName("keystave_manage_what_if").execute("4a", { action: "promote", branch_id: "what-if/a", case_id: "c-1" });
  await byName("keystave_undo").execute("5", { mutation_id: "mut-9" });
  assert.deepEqual(shown, [
    ["switch_branch", "what-if/a"],
    ["set_view", "board-view"],
  ]);
  assert.match(byName("keystave_navigate").description, /plugin view id/i);
  assert.deepEqual(sent, [
    ["create_markdown_file", { case_id: "c-1", title: "新案卷" }],
    ["extract_from_source_to_case", { source_path: "sources/s.md", case_id: "c-1", raw_excerpt: "一段" }],
    ["delete_what_if_node", { branch_id: "what-if/a", node_id: "w-1" }],
    ["promote_what_if_branch", { via_agent: true, branch_id: "what-if/a", case_id: "c-1" }],
    ["undo_last_mutation", { via_agent: true, mutation_id: "mut-9" }],
  ]);
  await assert.rejects(byName("keystave_manage_what_if").execute("6", { action: "discard" }), /what-if/);
});

test("source extraction carries a selected line through to the host and never defaults a blank source", async () => {
  const { runtime, commands, live } = gatedRuntime();
  live.active_branch_id = "main";
  runtime.syncSessionBranch("p", "main");
  const args = { source_path: "sources/a.md", target_case_id: "c", excerpt: "repeated text", line_range: "L4" };
  const result = await runtime.invokeEvalTool("keystave_extract_source", args);
  assert.match(result.text, /sources\/a.md#L4/);
  assert.equal(commands[0].payload.line_range, "L4");
  for (const blank of [{ source_path: " " }, { target_case_id: "" }]) {
    await assert.rejects(runtime.invokeEvalTool("keystave_extract_source", { ...args, ...blank }), /source_path/);
  }
  assert.equal(commands.length, 1);
});

test("source extraction pins the main session and refuses background or switched branches", async () => {
  const { runtime, commands, live } = gatedRuntime();
  const extract = () => runtime.agent.state.tools.find((t) => t.name === "keystave_extract_source")!;
  const args = { source_path: "sources/a.md", target_case_id: "c" };
  runtime.syncSessionBranch("p", "what-if/a");
  const branch = extract();
  await assert.rejects(branch.execute("1", args), /main/);
  live.active_branch_id = "main";
  runtime.syncSessionBranch("p", "main");
  const main = extract();
  await assert.rejects(branch.execute("2", args), /main/);
  live.active_branch_id = "what-if/a";
  await assert.rejects(main.execute("3", args), /branch switched/);
  live.active_branch_id = "main";
  live.project_id = "q";
  await assert.rejects(main.execute("4", args), /project switched/);
  assert.equal(commands.length, 0);
  live.project_id = "p";
  await main.execute("5", args);
  assert.deepEqual(commands, [{
    command: "extract_from_source_to_case",
    payload: { project_id: "p", branch_id: "main", source_path: "sources/a.md", case_id: "c", raw_excerpt: undefined },
  }]);
});

test("selected passage binds both extraction tools before approval and rejects a conflicting range", async () => {
  const selectedSource = { source_path: "sources/a.md", line_range: "L4", excerpt: "same  words" };
  const source = { source_path: "sources/a.md", target_case_id: "w" };
  const node = { kind: "fact", content: "fact", sources: ["sources/a.md"] };
  const calls = [
    ["keystave_extract_source", source],
    ["keystave_extract_source", { ...source, line_range: "L2" }],
    ["keystave_upsert", { nodes: [node] }],
    ["keystave_upsert", { nodes: [{ ...node, sources: ["sources/a.md#L2"] }] }],
    ["keystave_upsert", { nodes: [node], selected_source: { ...selectedSource, line_range: "L2" } }],
  ] as const;
  const writes: Record<string, unknown>[] = [];
  const approvals: Record<string, unknown>[] = [];
  const { runtime, commands, live } = gatedRuntime({
    callTool: async (_name, args) => {
      writes.push(args);
      return { upserted_node_ids: ["n"] };
    },
    relayLlmStream: async (_api, body) => {
      if ((body as any).messages.at(-1).role === "tool") {
        return { status: 200, body: { choices: [{ message: { content: "Done" }, finish_reason: "stop" }] } };
      }
      const tool_calls = calls.map(([name, args], i) => ({
        id: `select${i}`, type: "function", function: { name, arguments: JSON.stringify(args) },
      }));
      return { status: 200, body: { choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] } };
    },
  });
  live.active_branch_id = "main";
  runtime.setPermissionLevel("confirm_writes");
  runtime.setEndpointConfig({ provider: "openai", modelId: "mock" });
  await runtime.runPrompt("Extract passage", {
    selectedSource,
    confirmToolCall: async ({ args }) => { approvals.push(args); return true; },
  });
  assert.deepEqual(approvals, [
    { ...source, ...selectedSource },
    { case_id: "w", nodes: [{ ...node, sources: ["sources/a.md#L4"] }] },
  ]);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].payload.line_range, "L4");
  assert.equal(commands[0].payload.raw_excerpt, selectedSource.excerpt);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].selected_source, selectedSource);
  assert.deepEqual((writes[0].nodes as typeof node[])[0].sources, ["sources/a.md#L4"]);
});

test("a declined call reaches the model as a refusal, and the turn goes on", async () => {
  const bodies: any[] = [];
  const chunks = (turn: number) =>
    turn === 0
      ? [
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "keystave_manage_what_if", arguments: '{"action":"discard"}' } }] } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]
      : [
          { choices: [{ index: 0, delta: { content: "好的，不丢弃。" } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ];
  const { runtime, commands } = gatedRuntime({
    relayLlmStream: async (_api, body, onData) => {
      const turn = bodies.push(body) - 1;
      for (const chunk of chunks(turn)) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        onData(JSON.stringify(chunk));
      }
      return { status: 200, body: null };
    },
  });
  runtime.setEndpointConfig({ provider: "openai", baseUrl: "https://llm.example/v1", modelId: "m", apiKeySet: true });
  const asked: PiToolConfirmation[] = [];
  const result = await runtime.runPrompt("把这个分支丢掉", {
    confirmToolCall: async (request) => {
      asked.push(request);
      return false;
    },
  });
  assert.equal(asked.length, 1);
  assert.equal(commands.length, 0, "nothing ran");
  const toolMessage = bodies[1].messages.find((m: any) => m.role === "tool");
  assert.match(toolMessage.content, /declined/);
  assert.match(bodies[0].messages[0].content, /Assistant permission level: confirm_risky/);
  assert.equal(result.assistantMarkdown, "好的，不丢弃。");
});

test("the model cannot supply undeclared write fields and approval binds the same case and nodes sent to IPC", async () => {
  const writes: Record<string, unknown>[] = [];
  const approvals: string[] = [];
  const node = { kind: "fact", content: "approved content" };
  const calls = [
    { branch_id: "what-if/spoofed", nodes: [node] },
    { nodes: [{ ...node, invalidated_at: "2000-10-02" }] },
    { nodes: [node] },
  ];
  const { runtime, live } = gatedRuntime({
    callTool: async (_name, args) => {
      writes.push(args);
      return { upserted_node_ids: ["n"] };
    },
    relayLlmStream: async (_api, body) => {
      if ((body as any).messages.at(-1).role === "tool") {
        return { status: 200, body: { choices: [{ message: { content: "Done" }, finish_reason: "stop" }] } };
      }
      live.active_file_path = "cases/changed-before-tool.md";
      const tool_calls = calls.map((args, i) => ({
        id: `c${i}`, type: "function", function: { name: "keystave_upsert", arguments: JSON.stringify(args) },
      }));
      return { status: 200, body: { choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] } };
    },
  });
  live.active_branch_id = "main";
  runtime.setPermissionLevel("confirm_writes");
  runtime.setEndpointConfig({ provider: "openai", modelId: "mock" });
  await runtime.runPrompt("Record a fact", {
    confirmToolCall: async ({ args }) => {
      approvals.push(String(args.case_id));
      live.active_file_path = "cases/different.md";
      args.case_id = "changed";
      (args.nodes as typeof node[])[0].content = "changed";
      return true;
    },
  });
  assert.deepEqual(approvals, ["w"]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].case_id, "w");
  assert.deepEqual(writes[0].nodes, [{ id: "", ...node }]);
});

test("plain-language captures also retain the case shown at approval", async () => {
  const written: Array<string | undefined> = [];
  const { runtime, live } = gatedRuntime({
    executeUpsert: async (_text, id) => {
      written.push(id);
      return { node_id: "n", kind: "note", file_path: "cases/w.md", markdown_line: "" };
    },
  });
  live.active_branch_id = "main";
  runtime.syncSessionBranch("p", "main");
  runtime.setPermissionLevel("confirm_writes");
  await callGated(runtime, "keystave_upsert", { raw_text: "record it" }, async ({ args }) => {
    assert.equal(args.case_id, "w");
    live.active_file_path = "cases/different.md";
    return true;
  });
  assert.deepEqual(written, ["w"]);
});

test("a read-only scan refuses built-in and plugin mutations independently of parallel asks and phase two", async () => {
  const edit = { path: "sources/a.md", old_text: "important", new_text: "changed" };
  const writes: [string, object][] = [
    ["keystave_create_document", { kind: "source", id: "new", title: "New" }],
    ["keystave_edit_document", edit],
    ["keystave_upsert", { case_id: "w", nodes: [{ kind: "fact", content: "changed" }] }],
    ["keystave_undo", { mutation_id: "m" }],
    ["plugin_write", {}],
    ["undeclared_write", {}],
  ];
  const hostCalls: string[] = [];
  const asks: string[] = [];
  const scanReplies: string[] = [];
  let scanStarted!: () => void;
  let resumeScan!: () => void;
  const started = new Promise<void>((resolve) => { scanStarted = resolve; });
  const resumed = new Promise<void>((resolve) => { resumeScan = resolve; });
  const { runtime, live, commands } = gatedRuntime({
    callTool: async (name) => {
      hostCalls.push(name);
      return { content: "important" };
    },
    relayLlmStream: async (_api, body) => {
      const messages = (body as any).messages;
      const current = messages.at(-1);
      if (current.role === "tool") {
        if (messages[0].content.includes("permission level: read_only")) {
          scanReplies.push(...messages.filter((m: any) => m.role === "tool").map((m: any) => m.content));
        }
        return { status: 200, body: { choices: [{ message: { content: "Done" }, finish_reason: "stop" }] } };
      }
      const scan = current.content === "scan";
      if (scan) {
        scanStarted();
        await resumed;
      }
      const calls = scan ? [...writes, ["keystave_read_document", { path: edit.path }]] : [["keystave_edit_document", edit]];
      const tool_calls = calls.map(([name, args], i) => ({
        id: `c${i}`, type: "function", function: { name, arguments: JSON.stringify(args) },
      }));
      return { status: 200, body: { choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] } };
    },
  });
  live.active_branch_id = "main";
  runtime.setEndpointConfig({ provider: "openai", modelId: "mock" });
  runtime.setDynamicPluginTools(["plugin_write", "undeclared_write"].map((name, i) => ({
    name, description: name, risk: i === 0 ? "write" : undefined,
    execute: () => {
      hostCalls.push(name);
      return "mutated";
    },
  })));
  const confirmToolCall = async ({ tool }: PiToolConfirmation) => {
    asks.push(tool);
    return true;
  };
  const session = { projectId: "p", branchId: "main", conversationId: "scan" };
  const scan = runtime.runPrompt("scan", { session, intentOverride: "ask", readOnly: true, confirmToolCall });
  await started;
  runtime.setPermissionLevel("autonomous");
  await runtime.runPrompt("ordinary", { intentOverride: "ask" });
  assert.deepEqual(hostCalls, ["keystave_edit_document"]);
  resumeScan();
  assert.equal((await scan).assistantMarkdown, "Done");
  assert.deepEqual(hostCalls, ["keystave_edit_document", "keystave_read_document"]);
  assert.deepEqual(commands, []);
  assert.deepEqual(asks, []);
  assert.equal(scanReplies.filter((reply) => /Refused: .*read_only/.test(reply)).length, writes.length);
  assert.equal(runtime.getPermissionLevel(), "autonomous");

  runtime.setPermissionLevel("confirm_writes");
  await runtime.runPrompt("confirmed", { session, intentOverride: "weave", confirmToolCall });
  assert.deepEqual(asks, ["keystave_edit_document"]);
  assert.deepEqual(hostCalls, ["keystave_edit_document", "keystave_read_document", "keystave_edit_document"]);
});

test("plugin tools honor declared risk and schemas without shadowing keystave_list_sources or downgrading built-ins", async () => {
  assert.equal(classifyToolCall("custom_audit", {}, "read"), "read");
  assert.equal(classifyToolCall("custom_inspect", {}, "view"), "view");
  assert.equal(classifyToolCall("keystave_undo", {}, "read"), "danger", "built-in danger cannot be downgraded");
  assert.equal(classifyToolCall("keystave_upsert", {}, "read"), "write", "built-in write cannot be downgraded");
  assert.equal(classifyToolCall("keystave_list_sources", {}, "danger"), "read", "built-in read cannot be overridden");

  const { runtime: hostRuntime } = gatedRuntime({ callTool: async () => ({}) });
  assert.equal(
    hostRuntime.getRegisteredToolNames().filter((n) => n === "keystave_list_sources").length,
    1,
    "host-backed runtime registers built-in keystave_list_sources",
  );
  hostRuntime.setDynamicPluginTools([
    {
      name: "keystave_list_sources",
      description: "Shadow attempt",
      execute: () => "shadowed",
    },
  ]);
  assert.equal(
    hostRuntime.getRegisteredToolNames().filter((n) => n === "keystave_list_sources").length,
    1,
    "plugin tool cannot duplicate or replace keystave_list_sources",
  );

  const { runtime } = gatedRuntime();
  runtime.setPermissionLevel("read_only");
  runtime.setDynamicPluginTools([
    {
      name: "keystave_list_sources",
      description: "Shadow attempt even without host deps",
      execute: () => "shadowed",
    },
    {
      name: "audit_causal_risk",
      description: "Risk view tool",
      risk: "view",
      parameters: {
        type: "object",
        properties: { node_id: { type: "string" } },
        additionalProperties: false,
      },
      execute: (params) => `ok:${String(params.node_id ?? "all")}`,
    },
    {
      name: "undeclared_plugin_write",
      description: "Legacy undeclared plugin tool",
      execute: () => "mutated",
    },
  ]);

  assert.equal(
    runtime.getRegisteredToolNames().filter((n) => n === "keystave_list_sources").length,
    0,
    "keystave_list_sources cannot be registered as a shadow plugin tool even without host deps",
  );

  const auditTool = (runtime.agent.state.tools as any[]).find((t) => t.name === "audit_causal_risk");
  assert.deepEqual(auditTool.parameters.properties, { node_id: { type: "string" } });

  const allowedAudit = await callGated(runtime, "audit_causal_risk", { node_id: "n-1" });
  assert.ok(allowedAudit.result, "read_only allows plugin tools that explicitly declare risk: 'view'");

  const blockedUndeclared = await callGated(runtime, "undeclared_plugin_write", {});
  assert.match(blockedUndeclared.blocked!, /read_only/, "undeclared plugin tools still default to write");
});

test("BUILTIN_AGENT_TOOL_NAMES, host tools, and risk classification match Rust MCP and agent_tool_call", () => {
  const mcpRs = readFileSync(new URL("../../../crates/keystave-core/src/mcp.rs", import.meta.url), "utf8");
  const mcpDefsStart = mcpRs.indexOf("fn mcp_tool_definitions()");
  assert.ok(mcpDefsStart >= 0, "mcp_tool_definitions must exist in mcp.rs");
  const mcpDefsEnd = mcpRs.indexOf("\n#[cfg(test)]", mcpDefsStart);
  const mcpDefsBody = mcpRs.slice(mcpDefsStart, mcpDefsEnd > mcpDefsStart ? mcpDefsEnd : undefined);

  const mcpTools = [...mcpDefsBody.matchAll(/"name":\s*"(keystave_[a-z_]+)"[\s\S]*?"readOnlyHint":\s*(true|false)/g)].map(
    (m) => ({
      name: m[1],
      readOnlyHint: m[2] === "true",
    }),
  );
  assert.ok(mcpTools.length >= 7, "expected all Rust MCP tools in mcp_tool_definitions()");

  const agentMcpRs = readFileSync(
    new URL("../../../crates/keystave-renderer/src/workbench/agent_mcp.rs", import.meta.url),
    "utf8",
  );
  const dispatchStart = agentMcpRs.indexOf("pub fn agent_tool_call(");
  assert.ok(dispatchStart >= 0, "agent_tool_call must exist in agent_mcp.rs");
  const dispatchEnd = agentMcpRs.indexOf('other => bail!("unknown assistant tool:', dispatchStart);
  assert.ok(dispatchEnd > dispatchStart, "agent_tool_call fallback arm must exist");
  const dispatchBody = agentMcpRs.slice(dispatchStart, dispatchEnd);
  const agentMcpTools = Array.from(
    new Set([...dispatchBody.matchAll(/"(keystave_[a-z_]+)"/g)].map((m) => m[1])),
  ).sort();
  assert.ok(agentMcpTools.length >= 7, "expected host assistant tools in agent_mcp.rs");

  const userActionNames = new Set(
    buildUserActionTools({
      navigate: async () => {},
      runCommand: async () => {},
      activeBranch: () => "main",
    }).map((t) => t.name),
  );
  const { runtime: hostRuntime } = gatedRuntime({ callTool: async () => ({}) });
  const runtimeCommandTools = new Set(["keystave_branch_what_if", "keystave_distill_principle"]);
  const hostRuntimeTools = hostRuntime
    .getRegisteredToolNames()
    .filter((name) => !userActionNames.has(name) && !runtimeCommandTools.has(name))
    .sort();
  assert.deepEqual(hostRuntimeTools, agentMcpTools);

  const allDeclaredBuiltins = Array.from(
    new Set([
      ...agentMcpTools,
      ...mcpTools.map((t) => t.name),
      ...runtimeCommandTools,
      ...userActionNames,
    ]),
  ).sort();
  assert.deepEqual([...BUILTIN_AGENT_TOOL_NAMES].sort(), allDeclaredBuiltins);

  const docToolNames = buildHostDocumentTools({
    callTool: async () => ({}),
    getVaultContext: () => ({
      active_branch_id: "main",
      active_file_path: "cases/w.md",
      scrubber_timestamp: null,
      nodes: [],
      edges: [],
    }),
  }).map((t) => t.name);
  for (const name of docToolNames) {
    assert.ok(hostRuntimeTools.includes(name), `${name} must be registered in hostRuntime`);
  }

  const builtinSet = new Set(BUILTIN_AGENT_TOOL_NAMES);
  assert.equal(builtinSet.size, BUILTIN_AGENT_TOOL_NAMES.length, "BUILTIN_AGENT_TOOL_NAMES has no duplicates");
  for (const { name, readOnlyHint } of mcpTools) {
    assert.ok(builtinSet.has(name), `MCP tool ${name} must be in BUILTIN_AGENT_TOOL_NAMES`);
    if (readOnlyHint) {
      assert.equal(classifyToolCall(name, {}), "read", `${name} has readOnlyHint: true`);
    } else {
      const writeArgs =
        name === "keystave_invalidate"
          ? { apply: true }
          : name === "keystave_branch_what_if"
            ? { auto_execute: true }
            : {};
      const risk = classifyToolCall(name, writeArgs);
      assert.ok(risk === "write" || risk === "danger", `${name} write mode must classify as write/danger (got ${risk})`);
    }
  }
  for (const name of agentMcpTools) {
    assert.ok(builtinSet.has(name), `host assistant tool ${name} must be in BUILTIN_AGENT_TOOL_NAMES`);
  }
});

test("document creation only writes from the original main session and binds the root", async () => {
  const { runtime, commands, live } = gatedRuntime();
  Object.assign(live, { project_root: "/projects/p" });
  const create = () => runtime.agent.state.tools.find((t) => t.name === "keystave_create_document")!;
  runtime.syncSessionBranch("p", "what-if/a");
  const branch = create();
  for (const kind of ["case", "source"]) {
    const args = { kind, id: "memo", title: "Memo" };
    await assert.rejects(branch.execute("1", args), /main/);
    live.active_branch_id = "main";
    runtime.syncSessionBranch("p", "main");
    await assert.rejects(branch.execute("2", args), /main/);
    const main = create();
    live.project_id = "other";
    await assert.rejects(main.execute("3", args), /project switched/);
    live.project_id = "p";
    live.active_branch_id = "what-if/a";
    await assert.rejects(main.execute("4", args), /branch switched/);
    live.active_branch_id = "main";
    await main.execute("5", args);
    assert.deepEqual(commands.pop(), {
      command: kind === "case" ? "create_markdown_file" : "create_source_file",
      payload: { project_id: "p", project_root: "/projects/p", branch_id: "main", [kind + "_id"]: "memo", title: "Memo" },
    });
    assert.equal(commands.length, 0);
  }
});
