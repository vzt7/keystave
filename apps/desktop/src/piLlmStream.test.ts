import "./testEffortCatalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { AssistantMessageEventStream } from "../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js";
import { setEffort } from "./reasoningEffort.ts";
import {
  KeystavePiAgentRuntime,
  type KeystavePiHostAdapter,
  type PiLlmApi,
  type PiLlmStreamOutcome,
} from "./piAgentRuntime.ts";
import {
  AssistantStreamBuilder,
  createOpenAiChatDecoder,
  createSseParser,
  describeHttpError,
} from "./piLlmStream.ts";

const TARGET = { api: "openai-completions", provider: "openai", model: "gpt-test" };

async function drain(stream: AssistantMessageEventStream) {
  const events: any[] = [];
  for await (const ev of stream) events.push(ev);
  return { events, final: (await stream.result()) as any, types: events.map((e) => e.type) };
}

function openAi(datas: unknown[]) {
  const stream = new AssistantMessageEventStream();
  const decoder = createOpenAiChatDecoder(new AssistantStreamBuilder(stream, TARGET));
  for (const d of datas) decoder.onData(typeof d === "string" ? d : JSON.stringify(d));
  decoder.finish();
  return drain(stream);
}

const delta = (d: Record<string, unknown>, finish: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason: finish }],
});

test("OpenAI chat chunks become incremental text events", async () => {
  const { events, final, types } = await openAi([
    delta({ role: "assistant", content: "" }),
    delta({ content: "## 结" }),
    delta({ content: "论\n- a" }),
    delta({}, "stop"),
    "[DONE]",
  ]);
  assert.deepEqual(types, ["start", "text_start", "text_delta", "text_delta", "text_end", "done"]);
  assert.deepEqual(
    events.filter((e) => e.type === "text_delta").map((e) => e.delta),
    ["## 结", "论\n- a"],
  );
  assert.equal(final.stopReason, "stop");
  assert.deepEqual(final.content, [{ type: "text", text: "## 结论\n- a" }]);
});

test("OpenAI reasoning fields and a split <think> prefix become a thinking block", async () => {
  const viaTags = await openAi([
    delta({ content: " <thi" }),
    delta({ content: "nk>先回忆" }),
    delta({ content: "图谱</th" }),
    delta({ content: "ink>\n\n结论" }),
    delta({}, "stop"),
  ]);
  assert.deepEqual(viaTags.final.content, [
    { type: "thinking", thinking: "先回忆图谱" },
    { type: "text", text: "结论" },
  ]);

  const viaField = await openAi([delta({ reasoning_content: "想一下" }), delta({ content: "答案" }), delta({}, "stop")]);
  assert.deepEqual(viaField.final.content, [
    { type: "thinking", thinking: "想一下" },
    { type: "text", text: "答案" },
  ]);
  assert.deepEqual(viaField.types.slice(0, 4), ["start", "thinking_start", "thinking_delta", "thinking_end"]);
});

test("OpenAI tool-call fragments assemble into parsed tool calls", async () => {
  const { final, types } = await openAi([
    delta({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "keystave_recall", arguments: "" } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '{"query":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '"stale"}' } }] }),
    delta({ tool_calls: [{ index: 1, id: "call_b", function: { name: "keystave_invalidate", arguments: "{}" } }] }),
    delta({}, "tool_calls"),
  ]);
  assert.equal(final.stopReason, "toolUse");
  assert.deepEqual(final.content, [
    { type: "toolCall", id: "call_a", name: "keystave_recall", arguments: { query: "stale" } },
    { type: "toolCall", id: "call_b", name: "keystave_invalidate", arguments: {} },
  ]);
  assert.ok(types.includes("toolcall_delta"));
  assert.equal(types.filter((t) => t === "toolcall_end").length, 2);
});

test("a non-streamed OpenAI response decodes through the same path", async () => {
  const stream = new AssistantMessageEventStream();
  const decoder = createOpenAiChatDecoder(new AssistantStreamBuilder(stream, TARGET));
  decoder.onJson({
    choices: [
      {
        message: {
          content: null,
          tool_calls: [{ id: "c1", function: { name: "keystave_recall", arguments: { query: "x" } } }],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 12, completion_tokens: 3 },
  });
  decoder.finish();
  const { final } = await drain(stream);
  assert.deepEqual(final.content, [{ type: "toolCall", id: "c1", name: "keystave_recall", arguments: { query: "x" } }]);
  assert.equal(final.usage.input, 12);
  assert.equal(final.usage.totalTokens, 15);
});

test("provider errors and empty replies end the stream with an error", async () => {
  const errored = await openAi([delta({ content: "部分" }), { error: { message: "rate limited" } }]);
  assert.equal(errored.types.at(-1), "error");
  assert.equal(errored.final.stopReason, "error");
  assert.equal(errored.final.errorMessage, "rate limited");

  const empty = await openAi([delta({ content: "" }, "stop")]);
  assert.equal(empty.final.stopReason, "error");
  assert.match(empty.final.errorMessage, /empty reply/);
});

test("the SSE parser splits data payloads across chunk boundaries", () => {
  const out: string[] = [];
  const parser = createSseParser((d) => out.push(d));
  parser.push(': keep-alive\r\nevent: content_block_delta\r\ndata: {"a"');
  parser.push(':1}\r\n\r\ndata: line1\ndata: line2\n\ndata: [DONE]');
  parser.end();
  assert.deepEqual(out, ['{"a":1}', "line1\nline2", "[DONE]"]);
});

test("HTTP errors shrink to one readable line", () => {
  assert.equal(describeHttpError(401, { error: { message: "Invalid API key" } }), "HTTP 401: Invalid API key");
  assert.equal(describeHttpError(500, "upstream exploded"), "HTTP 500: upstream exploded");
  assert.equal(describeHttpError(404, null), "HTTP 404");
});

function sseResponder(script: Array<Array<unknown>>) {
  const requests: Array<{ api: PiLlmApi; body: any }> = [];
  let turn = 0;
  const relayLlmStream = async (
    api: PiLlmApi,
    body: unknown,
    onData: (data: string) => void,
  ): Promise<PiLlmStreamOutcome> => {
    requests.push({ api, body });
    for (const chunk of script[turn++] ?? []) {
      // Network chunks arrive in separate macrotasks, so the agent loop sees each one.
      await new Promise((resolve) => setTimeout(resolve, 0));
      onData(typeof chunk === "string" ? chunk : JSON.stringify(chunk));
    }
    return { status: 200, body: null };
  };
  return { requests, relayLlmStream };
}

function runtimeWith(
  relayLlmStream: KeystavePiHostAdapter["relayLlmStream"],
  vault: Partial<ReturnType<KeystavePiHostAdapter["getVaultContext"]>> = {},
  callTool?: KeystavePiHostAdapter["callTool"],
  upsertWhatIfNodes?: KeystavePiHostAdapter["upsertWhatIfNodes"],
  runCommand?: KeystavePiHostAdapter["runCommand"],
) {
  const runtime = new KeystavePiAgentRuntime({
    relayLlmStream,
    callTool,
    upsertWhatIfNodes,
    runCommand,
    navigate: runCommand ? async () => {} : undefined,
    getVaultContext: () => ({
      project_id: "p",
      project_name: "P",
      project_mode: "general",
      active_file_path: "cases/a.md",
      active_branch_id: "main",
      scrubber_timestamp: null,
      highlighted_entity: null,
      focused_node_id: null,
      pinned_node_ids: [],
      nodes: [],
      edges: [],
      ...vault,
    }),
    executeUpsert: async () => ({ node_id: "n", kind: "note", file_path: "cases/a.md", markdown_line: "" }),
  });
  runtime.setEndpointConfig({ provider: "openai", baseUrl: "https://llm.example/v1", modelId: "gpt-test", apiKeySet: true });
  runtime.setRetryDelays([0, 0]);
  return runtime;
}

test("runPrompt streams partial Markdown through tool calls into the final reply", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [
      delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "keystave_recall", arguments: '{"query":"x"}' } }] }),
      delta({}, "tool_calls"),
      "[DONE]",
    ],
    [delta({ content: "**结论**" }), delta({ content: "：无风险" }), delta({}, "stop"), "[DONE]"],
  ]);
  const runtime = runtimeWith(relayLlmStream);

  const partials: string[] = [];
  const result = await runtime.runPrompt("看看风险", { onStreamingDelta: (md) => partials.push(md) });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].api, "openai_chat");
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.messages[0].role, "system");
  assert.match(requests[0].body.messages[0].content, /Keystave/);
  assert.equal(
    requests[0].body.messages.filter((m: any) => m.role === "system").length,
    1,
    "the transcript's system messages fold into one system prompt",
  );
  assert.ok(requests[0].body.tools.some((t: any) => t.function.name === "keystave_recall"));
  assert.deepEqual(
    requests[1].body.messages.slice(-2).map((m: any) => m.role),
    ["assistant", "tool"],
  );
  assert.equal(result.traces[0].tool, "keystave_recall");
  assert.equal(result.assistantMarkdown, "**结论**：无风险");
  assert.equal(result.errorMessage, undefined);
  assert.ok(partials.includes("**结论**"), `streamed partials: ${JSON.stringify(partials)}`);
  assert.equal(partials.at(-1), "**结论**：无风险");
});

test("a turn pins its effort across retries and tools, while explicit extractions use their own effort", async (t) => {
  const model = "gpt-5.2";
  t.after(() => {
    setEffort("openai", model, "chat", null);
    setEffort("openai", model, "extract", null);
  });
  setEffort("openai", model, "chat", "xhigh");
  setEffort("openai", model, "extract", "medium");
  const sent: unknown[] = [];
  const runtime = runtimeWith(async (_, body, onData) => {
    sent.push((body as Record<string, unknown>).reasoning_effort);
    if (sent.length === 1) {
      setEffort("openai", model, "chat", "low");
      return { status: 503, body: "busy" };
    }
    if (sent.length === 2) {
      onData(JSON.stringify(delta({ tool_calls: [
        { index: 0, id: "read", function: { name: "keystave_recall", arguments: '{"query":"x"}' } },
      ] }, "tool_calls")));
    } else {
      onData(JSON.stringify(delta({ content: "ok" }, "stop")));
    }
    return { status: 200, body: null };
  });
  runtime.setEndpointConfig({ modelId: model });
  await runtime.runPrompt("提炼是什么意思？", { intentOverride: "ask" });
  assert.deepEqual(sent, ["xhigh", "xhigh", "xhigh"]);
  await runtime.runPrompt("a new note", { intentOverride: "weave" });
  await runtime.runPrompt("a passage", {
    selectedSource: { source_path: "sources/a.md", excerpt: "x", line_range: "L1-L1" },
  });
  await runtime.runPrompt("normal chat");
  setEffort("openai", model, "chat", null);
  await runtime.runPrompt("model default");
  assert.deepEqual(sent.slice(3), ["medium", "medium", "low", undefined]);
});

test("a failing configured provider reports its error instead of a canned answer", async () => {
  const runtime = runtimeWith(async () => ({ status: 401, body: { error: { message: "bad key" } } }));
  const result = await runtime.runPrompt("你好");
  assert.equal(result.assistantMarkdown, "");
  assert.equal(result.errorMessage, "HTTP 401: bad key");
  assert.equal(result.traces.length, 0);
});

test("a thinking model's reasoning is sent back with its tool call (DeepSeek thinking mode)", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [
      delta({ reasoning_content: "先读来源随写" }),
      delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "keystave_recall", arguments: '{"query":"x"}' } }] }),
      delta({}, "tool_calls"),
    ],
    [delta({ reasoning_content: "再下结论" }), delta({ content: "好" }), delta({}, "stop")],
    [delta({ content: "嗯" }), delta({}, "stop")],
  ]);
  const runtime = runtimeWith(relayLlmStream);
  await runtime.runPrompt("提炼");
  const toolTurn = requests[1].body.messages.find((m: any) => m.role === "assistant");
  assert.equal(toolTurn.reasoning_content, "先读来源随写");
  assert.equal(toolTurn.tool_calls[0].id, "c1");

  await runtime.runPrompt("继续");
  const replies = requests[2].body.messages.filter((m: any) => m.role === "assistant");
  assert.deepEqual(
    replies.map((m: any) => m.reasoning_content),
    ["先读来源随写", "再下结论"],
    "every earlier reply keeps its reasoning",
  );
});

test("a reply without reasoning sends no reasoning_content field", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [delta({ content: "一" }), delta({}, "stop")],
    [delta({ content: "二" }), delta({}, "stop")],
  ]);
  const runtime = runtimeWith(relayLlmStream);
  await runtime.runPrompt("问一");
  await runtime.runPrompt("问二");
  const reply = requests[1].body.messages.find((m: any) => m.role === "assistant");
  assert.equal("reasoning_content" in reply, false);
});

/** Answers each request with the next scripted outcome: an HTTP error, SSE chunks, or a thrown error. */
function flakyResponder(script: Array<{ status: number; body: unknown } | unknown[] | Error>) {
  let n = 0;
  const relayLlmStream: KeystavePiHostAdapter["relayLlmStream"] = async (_api, _body, onData) => {
    const step = script[n++] ?? [];
    if (step instanceof Error) throw step;
    if (!Array.isArray(step)) return step as PiLlmStreamOutcome;
    for (const chunk of step) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      onData(typeof chunk === "string" ? chunk : JSON.stringify(chunk));
    }
    return { status: 200, body: null };
  };
  return { relayLlmStream, calls: () => n };
}

test("a project switch while reading a note stops the tool continuation before it reaches the new endpoint", async () => {
  const live = { project_id: "a", project_root: "/vault/a", config_revision: 1 };
  const requests: Array<{ scope: unknown; body: unknown }> = [];
  const toolScopes: unknown[] = [];
  const runtime = runtimeWith(async (_, body, onData, _signal, scope) => {
    requests.push({ scope, body });
    if (requests.length === 1) {
      onData(JSON.stringify(delta({ tool_calls: [{
        index: 0, id: "read", function: { name: "keystave_read_document", arguments: '{"path":"sources/note.md"}' },
      }] })));
      onData(JSON.stringify(delta({}, "tool_calls")));
    } else {
      onData(JSON.stringify(delta({ content: "ok" }, "stop")));
    }
    return { status: 200, body: null };
  }, live, async (_tool, _args, scope) => {
    toolScopes.push(scope);
    Object.assign(live, { project_id: "b", project_root: "/vault/b", config_revision: 2 });
    runtime.setEndpointConfig({ baseUrl: "https://b.example/v1" });
    return { content: "PRIVATE_NOTE_A" };
  });
  const reply = await runtime.runPrompt("PRIVATE_PROMPT_A");
  assert.match(reply.errorMessage ?? "", /project.*changed/i);
  assert.equal(requests.length, 1);
  assert.deepEqual(toolScopes, [{ project_id: "a", project_root: "/vault/a", branch_id: "main" }]);
  assert.deepEqual(requests[0].scope, {
    project_id: "a", project_root: "/vault/a", config_revision: 1, base_url: "https://llm.example/v1",
  });
  assert.doesNotMatch(JSON.stringify(requests[0].body), /\/vault\/a/);
  await assert.rejects(runtime.runPrompt("stale", { session: { projectId: "a", branchId: "main" } }), /project/i);
  assert.equal((await runtime.runPrompt("B")).assistantMarkdown, "ok");
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests[1]), /PRIVATE_/);
});

test("a running turn can keep reading across branches but never sends writes after its scope changes", async () => {
  for (const changed of [{ active_branch_id: "what-if/a" }, { project_root: "/moved" }]) {
    const live = { project_id: "a", project_root: "/a", active_branch_id: "main" };
    const tools: unknown[] = [];
    let first = true;
    const runtime = runtimeWith(async (_, _body, onData) => {
      if (first) {
        first = false;
        Object.assign(live, changed);
        onData(JSON.stringify(delta({ tool_calls: [
          { index: 0, id: "read", function: { name: "keystave_read_document", arguments: '{"path":"sources/note.md"}' } },
          { index: 1, id: "write", function: {
            name: "keystave_upsert", arguments: '{"case_id":"a","nodes":[{"kind":"fact","content":"stale"}]}',
          } },
        ] })));
        onData(JSON.stringify(delta({}, "tool_calls")));
      } else {
        onData(JSON.stringify(delta({ content: "ok" }, "stop")));
      }
      return { status: 200, body: null };
    }, live, async (tool, _args, origin) => {
      tools.push({ tool, origin });
      return { content: "note" };
    });
    await runtime.runPrompt("read and weave");
    assert.deepEqual(tools, changed.active_branch_id ? [{
      tool: "keystave_read_document", origin: { project_id: "a", project_root: "/a", branch_id: "main" },
    }] : []);
  }
});

test("a delayed sandbox write stays bound to its original generation through discard and recreation", async () => {
  for (const destination of ["main", "recreated", "same"]) {
    const live = { project_id: "p", project_root: "/p", active_branch_id: "what-if/a", what_if_generations: { "what-if/a": "old" } };
    const writes: string[] = [];
    let first = true;
    const runtime = runtimeWith(async (_, _body, onData) => {
      if (first) {
        first = false;
        if (destination === "main") live.active_branch_id = "main";
        if (destination === "recreated") live.what_if_generations["what-if/a"] = "new";
        onData(JSON.stringify(delta({ tool_calls: [
          { index: 0, id: "late", function: {
            name: "keystave_upsert", arguments: '{"case_id":"a","nodes":[{"kind":"fact","content":"late"}]}',
          } },
        ] })));
        onData(JSON.stringify(delta({}, "tool_calls")));
      } else {
        onData(JSON.stringify(delta({ content: "ok" }, "stop")));
      }
      return { status: 200, body: null };
    }, live, async (name) => { writes.push(name); }, async (batch) => {
      writes.push(batch.generation_id);
      return { upserted_node_ids: ["one"], file_path: "what-if/a.md", mutation_id: "mut-1" };
    });
    await runtime.runPrompt("weave");
    assert.deepEqual(writes, destination === "same" ? ["old"] : [], destination);
  }
});

test("management from main binds the requested sandbox through model delay and confirmation", async () => {
  for (const action of ["delete_step", "promote", "discard"]) {
    for (const replaced of ["model", "approval", "never"]) {
      const branch = "what-if/a";
      const live = { active_branch_id: "main", what_if_generations: { [branch]: "first" } };
      const writes: unknown[] = [];
      let first = true;
      const runtime = runtimeWith(async (_, _body, onData) => {
        if (first) {
          first = false;
          if (replaced === "model") live.what_if_generations[branch] = "second";
          onData(JSON.stringify(delta({ tool_calls: [
            { index: 0, id: "late", function: {
              name: "keystave_manage_what_if", arguments: JSON.stringify({ action, branch_id: branch, node_id: "one" }),
            } },
          ] })));
          onData(JSON.stringify(delta({}, "tool_calls")));
        } else {
          onData(JSON.stringify(delta({ content: "ok" }, "stop")));
        }
        return { status: 200, body: null };
      }, live, undefined, undefined, async (command, payload, origin) => {
        writes.push([command, payload.generation_id, origin.branch_id]);
      });
      runtime.setPermissionLevel("ask");
      await runtime.runPrompt("manage", {
        confirmToolCall: async () => {
          if (replaced === "approval") live.what_if_generations[branch] = "second";
          return true;
        },
      });
      const command = action === "delete_step" ? "delete_what_if_node" : `${action}_what_if_branch`;
      assert.deepEqual(writes, replaced === "never" ? [[command, "first", "main"]] : [], action + " " + replaced);
    }
  }
});

test("every retry keeps the turn's project, root, revision and endpoint even after a transient failure", async () => {
  for (const changed of ["project_id", "project_root", "config_revision", "base_url", "none"]) {
    const live = { project_id: "a", project_root: "/vault/a", config_revision: 3 };
    const initial = { ...live, base_url: "https://llm.example/v1" };
    const scopes: unknown[] = [];
    const runtime = runtimeWith(async (_, _body, onData, _signal, scope) => {
      scopes.push(scope);
      if (scopes.length === 1) {
        if (changed === "project_id") live.project_id = "b";
        if (changed === "project_root") live.project_root = "/vault/b";
        if (changed === "config_revision") live.config_revision++;
        if (changed === "base_url") runtime.setEndpointConfig({ baseUrl: "https://b.example/v1" });
        return { status: 503, body: "busy" };
      }
      onData(JSON.stringify(delta({ content: "ok" }, "stop")));
      return { status: 200, body: null };
    }, live);
    const result = await runtime.runPrompt("A");
    if (changed === "none") {
      assert.equal(result.assistantMarkdown, "ok");
      assert.deepEqual(scopes, [initial, initial]);
    } else {
      assert.match(result.errorMessage ?? "", /project.*changed/i, changed);
      assert.deepEqual(scopes, [initial], changed);
    }
  }
});

test("an overloaded provider is retried before anything streamed", async () => {
  const flaky = flakyResponder([
    { status: 529, body: { error: { message: "Overloaded" } } },
    [{ error: { message: "OpenCode Go: Upstream request failed: [overloaded] the server is overloaded; retry shortly" } }],
    [delta({ content: "终于" }), delta({}, "stop")],
  ]);
  const runtime = runtimeWith(flaky.relayLlmStream);
  runtime.setRetryDelays([0, 0]);
  const result = await runtime.runPrompt("你好");
  assert.equal(flaky.calls(), 3);
  assert.equal(result.errorMessage, undefined);
  assert.equal(result.assistantMarkdown, "终于");
});

test("a dropped connection is retried, but a refused request and a half-streamed reply are not", async () => {
  const dropped = flakyResponder([new Error("connection lost mid-reply (unexpected EOF)"), [delta({ content: "好" }), delta({}, "stop")]]);
  const runtime = runtimeWith(dropped.relayLlmStream);
  runtime.setRetryDelays([0, 0]);
  assert.equal((await runtime.runPrompt("一")).assistantMarkdown, "好");
  assert.equal(dropped.calls(), 2);

  const refused = flakyResponder([{ status: 400, body: { error: { message: "reasoning_content must be passed back" } } }]);
  const strict = runtimeWith(refused.relayLlmStream);
  strict.setRetryDelays([0, 0]);
  assert.match((await strict.runPrompt("二")).errorMessage ?? "", /HTTP 400/);
  assert.equal(refused.calls(), 1, "a client error is reported at once");

  const halfway = flakyResponder([[delta({ content: "写到一半" }), { error: { message: "connection lost mid-reply" } }]]);
  const partial = runtimeWith(halfway.relayLlmStream);
  partial.setRetryDelays([0, 0]);
  const cut = await partial.runPrompt("三");
  assert.equal(halfway.calls(), 1, "output already shown is never repeated");
  assert.match(cut.errorMessage ?? "", /connection lost/);
  assert.equal(cut.assistantMarkdown, "写到一半");
});

test("retries give up after the last attempt and report the provider's error", async () => {
  const busy = { status: 503, body: { error: { message: "busy" } } };
  const flaky = flakyResponder([busy, busy, busy, busy]);
  const runtime = runtimeWith(flaky.relayLlmStream);
  runtime.setRetryDelays([0, 0]);
  const result = await runtime.runPrompt("你好");
  assert.equal(flaky.calls(), 3);
  assert.equal(result.errorMessage, "HTTP 503: busy");
});

test("a fresh branch session still sends the system prompt and tools", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "ok" }), delta({}, "stop")]]);
  const runtime = runtimeWith(relayLlmStream);
  runtime.syncSessionBranch("another-project", "main");
  await runtime.runPrompt("hi");
  assert.match(requests[0].body.messages[0].content, /Keystave/);
  assert.ok(requests[0].body.tools.length >= 5, "the five Keystave tools stay declared");
});

test("the request, default recall and follow-up share the historical canvas slice", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [
      delta({ tool_calls: [{ index: 0, id: "c1", function: { name: "keystave_recall", arguments: '{"query":"投资"}' } }] }),
      delta({}, "tool_calls"),
    ],
    [delta({ content: "ok" }), delta({}, "stop")],
  ]);
  const decision = {
    node_id: "n-7",
    case_id: "a",
    kind: "decision",
    class: "decision",
    rank: 4,
    status: "stale",
    status_changes: [{ day: "2026-05-02", status: "stale" }] as const,
    event_time: "2026-04-02",
    recorded_at: "2026-04-02",
    invalidated_at: null,
    entities: [],
    branch_id: "main",
    content: "继续追加投资",
    line_number: 3,
  };
  const calls: unknown[][] = [];
  const live = {
    focused_node_id: "#n-7",
    pinned_node_ids: ["n-8"],
    scrubber_timestamp: "2026-05-01",
    nodes: [
      decision,
      { ...decision, node_id: "n-8", event_time: "2026-05-03", content: "暂缓追加投资" },
    ],
  };
  const runtime = runtimeWith(async (api, body, onData) => {
    // The user can keep exploring while a tool call is in flight.
    live.focused_node_id = "n-8";
    live.scrubber_timestamp = "2026-05-04";
    return relayLlmStream(api, body, onData);
  }, live, async (tool, args) => {
    calls.push([tool, args.as_of_time]);
    return { nodes: [{ id: "n-7", status: "active" }] };
  });
  await runtime.runPrompt("这个决定还成立吗？");
  assert.deepEqual(calls, [["keystave_recall", "2026-05-01"]]);
  assert.equal(requests.length, 2);
  for (const { body } of requests) {
    const prompt: string = body.messages[0].content;
    assert.match(prompt, /<keystave_context>[\s\S]*Focused node: #n-7 \[decision, active, @2026-04-02\] 继续追加投资/);
    assert.match(prompt, /Time slice: 2026-05-01/);
    assert.doesNotMatch(prompt, /#n-8|暂缓追加投资/);
  }
});

/** Answers summary requests (no tools) with `summarize(body)` and agent turns with a long reply. */
function conversationResponder(summarize: (body: any) => Array<unknown> | { status: number; body: unknown }) {
  const agentRequests: any[] = [];
  const summaryRequests: any[] = [];
  const relayLlmStream: KeystavePiHostAdapter["relayLlmStream"] = async (_api, body: any, onData) => {
    const isSummary = !body.tools;
    (isSummary ? summaryRequests : agentRequests).push(body);
    const reply = isSummary ? summarize(body) : [delta({ content: `答${agentRequests.length}：${"析".repeat(600)}` }), delta({}, "stop")];
    if (!Array.isArray(reply)) return reply;
    for (const chunk of reply) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      onData(JSON.stringify(chunk));
    }
    return { status: 200, body: null };
  };
  return { agentRequests, summaryRequests, relayLlmStream };
}

const requestText = (body: any) => body.messages.map((m: any) => (typeof m.content === "string" ? m.content : "")).join("\n");

test("a long conversation is summarized, and the next summary only adds what aged out since", async () => {
  let n = 0;
  const { agentRequests, summaryRequests, relayLlmStream } = conversationResponder(() => [
    delta({ content: `SUMMARY-${++n}` }),
    delta({}, "stop"),
  ]);
  const runtime = runtimeWith(relayLlmStream);
  runtime.setEndpointConfig({ contextWindow: 2000 });

  for (const q of ["问题一", "问题二", "问题三"]) await runtime.runPrompt(q);
  assert.equal(summaryRequests.length, 0, "short conversations are sent whole");

  await runtime.runPrompt("问题四");
  assert.equal(summaryRequests.length, 1);
  assert.match(requestText(summaryRequests[0]), /问题一/);
  const fourth = requestText(agentRequests[3]);
  assert.match(fourth, /\[Summary of the earlier conversation\]\nSUMMARY-1/);
  assert.doesNotMatch(fourth, /问题一/, "summarized turns leave the request");
  assert.match(fourth, /问题三[\s\S]*问题四/, "the recent turns stay verbatim");

  await runtime.runPrompt("问题五");
  assert.equal(summaryRequests.length, 2);
  const incremental = requestText(summaryRequests[1]);
  assert.match(incremental, /SUMMARY-1/, "builds on the previous summary");
  assert.doesNotMatch(incremental, /问题一/, "already summarized turns are not sent again");
  assert.match(requestText(agentRequests[4]), /SUMMARY-2/);
});

test("a project switch while compacting prevents both summary retries and transcript replay", async () => {
  const live = { project_id: "a", project_root: "/vault/a", config_revision: 1 };
  const { agentRequests, summaryRequests, relayLlmStream } = conversationResponder(() => {
    live.project_id = "b";
    return { status: 503, body: "busy" };
  });
  const runtime = runtimeWith(relayLlmStream, live);
  runtime.setEndpointConfig({ contextWindow: 2000 });
  for (const q of ["一", "二", "三"]) await runtime.runPrompt(q);
  const fourth = await runtime.runPrompt("四");
  assert.match(fourth.errorMessage ?? "", /project.*changed/i);
  assert.equal(summaryRequests.length, 1);
  assert.equal(agentRequests.length, 3);
});

test("a failed summary request leaves a gap note and the turn still runs", async () => {
  const { agentRequests, relayLlmStream } = conversationResponder(() => ({ status: 500, body: "boom" }));
  const runtime = runtimeWith(relayLlmStream);
  runtime.setEndpointConfig({ contextWindow: 2000 });
  for (const q of ["一", "二", "三", "四"]) await runtime.runPrompt(q);
  assert.equal(agentRequests.length, 4);
  assert.match(requestText(agentRequests[3]), /earlier messages were left out/);
});

function memoryStore(initial: Record<string, any[]> = {}) {
  const files = new Map(Object.entries(initial));
  const titles = new Map<string, string>();
  const saves: Array<{ key: string; messages: any[]; title?: string; projectRoot: string }> = [];
  const sessionStore: NonNullable<KeystavePiHostAdapter["sessionStore"]> = {
    load: async (projectId, branchId, conversationId) =>
      structuredClone(files.get(`${projectId}::${branchId}::${conversationId}`) ?? []),
    save: async (projectId, branchId, conversationId, messages, title, projectRoot) => {
      const key = `${projectId}::${branchId}::${conversationId}`;
      files.set(key, structuredClone(messages));
      if (title) titles.set(key, title);
      saves.push({ key, messages: structuredClone(messages), title, projectRoot });
    },
    list: async (projectId, branchId) =>
      [...files.entries()]
        .filter(([key, messages]) => key.startsWith(`${projectId}::${branchId}::`) && messages.length > 0)
        .map(([key, messages], i) => ({
          id: key.split("::")[2],
          title: titles.get(key) ?? String(messages.find((m: any) => m.role === "user")?.content ?? ""),
          updatedAtMs: 1000 - i,
        })),
    remove: async (projectId, branchId, conversationId) => {
      files.delete(`${projectId}::${branchId}::${conversationId}`);
    },
  };
  return { files, titles, saves, sessionStore };
}

function runtimeWithStore(relay: KeystavePiHostAdapter["relayLlmStream"], store: ReturnType<typeof memoryStore>) {
  const runtime = runtimeWith(relay);
  (runtime as any).adapter.sessionStore = store.sessionStore;
  return runtime;
}

test("each finished turn is saved without system messages", async () => {
  const { relayLlmStream } = sseResponder([[delta({ content: "答" }), delta({}, "stop")]]);
  const store = memoryStore();
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("问");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const last = store.saves.at(-1)!;
  assert.equal(last.key, "p::main::default");
  assert.deepEqual(last.messages.map((m) => m.role), ["user", "assistant"]);
});

test("a background transcript keeps the turn's branch and root even if the project moves before completion", async () => {
  const live = { project_root: "/original", active_branch_id: "what-if/a" };
  const store = memoryStore();
  const runtime = runtimeWith(async (_, _body, onData) => {
    Object.assign(live, { project_root: "/moved", active_branch_id: "main" });
    runtime.syncSessionBranch("p", "main");
    onData(JSON.stringify(delta({ content: "answer" }, "stop")));
    return { status: 200, body: null };
  }, live);
  (runtime as any).adapter.sessionStore = store.sessionStore;
  await runtime.runPrompt("question");
  assert.deepEqual(store.saves.map(({ key, projectRoot }) => ({ key, projectRoot })), [
    { key: "p::what-if/a::default", projectRoot: "/original" },
  ]);
  await assert.rejects(runtime.deleteConversation("p", "what-if/a", "default", "/original"), /moved/);
  assert.ok(store.files.has("p::what-if/a::default"));
});

test("a restored transcript is replayed under the current system prompt", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "继续" }), delta({}, "stop")]]);
  const store = memoryStore({
    "p::main::default": [
      { role: "system", content: "an old prompt from a previous version" },
      { role: "user", content: "上次的问题", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "上次的回答" }], stopReason: "stop", timestamp: 2 },
    ],
  });
  const runtime = runtimeWithStore(relayLlmStream, store);
  const restored = await runtime.restoreSession("p", "main");
  assert.deepEqual(restored.map((m: any) => m.role), ["user", "assistant"]);

  await runtime.runPrompt("接着说");
  const sent = requests[0].body.messages;
  assert.match(sent[0].content, /Keystave/);
  assert.doesNotMatch(JSON.stringify(sent), /an old prompt/);
  assert.deepEqual(sent.slice(1).map((m: any) => m.content), ["上次的问题", "上次的回答", "接着说"]);
});

test("a restore never overwrites a session already used in this run", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [delta({ content: "一" }), delta({}, "stop")],
    [delta({ content: "二" }), delta({}, "stop")],
  ]);
  const store = memoryStore();
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("先问");
  store.files.set("p::main::default", [{ role: "user", content: "stale copy" }]);
  await runtime.restoreSession("p", "main");
  await runtime.runPrompt("再问");
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages), /stale copy/);
});

test("starting a new thread clears the saved transcript", async () => {
  const { relayLlmStream } = sseResponder([[delta({ content: "答" }), delta({}, "stop")]]);
  const store = memoryStore();
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("问");
  runtime.resetActiveSession();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(store.files.get("p::main::default"), []);
});

test("a prompt sent while the saved transcript is loading waits for it instead of overwriting it", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "好" }), delta({}, "stop")]]);
  const store = memoryStore({ "p::main::default": [{ role: "user", content: "保存过的问题" }] });
  const slowLoad = store.sessionStore.load;
  store.sessionStore.load = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return slowLoad(...args);
  };
  const runtime = runtimeWithStore(relayLlmStream, store);
  const restoring = runtime.restoreSession("p", "main");
  await runtime.runPrompt("新问题");
  await restoring;
  assert.match(JSON.stringify(requests[0].body.messages), /保存过的问题/);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(JSON.stringify(store.files.get("p::main::default")), /保存过的问题[\s\S]*新问题/);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function pauseSessionWrite(store: ReturnType<typeof memoryStore>) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const save = store.sessionStore.save;
  store.sessionStore.save = async (...args) => {
    if (++calls === 1) await gate;
    return save(...args);
  };
  return { release, calls: () => calls };
}

test("a transient read failure is retryable and never saves or prompts against an unknown transcript", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "answer" }), delta({}, "stop")]]);
  const id = "p::main::default";
  const previous = [{ role: "user", content: "earlier record", timestamp: 1 }];
  const store = memoryStore({ [id]: previous });
  const load = store.sessionStore.load;
  let reads = 0;
  store.sessionStore.load = async (...args) => {
    if (++reads < 3) throw new Error("read failed");
    return load(...args);
  };
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.openLatestConversation("p", "main");
  await assert.rejects(runtime.runPrompt("not sent"), /read failed/);
  assert.equal(requests.length, 0);
  assert.throws(() => runtime.resetCurrentBranchSession(), /not loaded/);
  assert.equal(store.saves.length, 0);
  assert.deepEqual(store.files.get(id), previous);
  await runtime.runPrompt("new request");
  await runtime.flushSessionWrites();
  assert.equal(reads, 3);
  assert.match(JSON.stringify(requests[0].body.messages), /earlier record[\s\S]*new request/);
  assert.deepEqual(store.files.get(id)?.[0], previous[0]);
  assert.equal(store.files.get(id)?.length, 3);
});

test("provider request construction errors settle the stream and release the busy state", { timeout: 1500 }, async () => {
  const { requests, relayLlmStream } = sseResponder([]);
  const store = memoryStore({ "p::main::default": [{ role: "user", content: [null] }] });
  const runtime = runtimeWithStore(relayLlmStream, store);
  const turn = await runtime.runPrompt("new request");
  assert.ok(turn.errorMessage);
  assert.equal(runtime.hasAnyRunningSession(), false);
  assert.equal(requests.length, 0);
});

test("a damaged conversation can be left intact while a new one is used", async () => {
  const { relayLlmStream } = sseResponder([[delta({ content: "answer" }), delta({}, "stop")]]);
  const store = memoryStore();
  store.sessionStore.load = async () => { throw new Error("invalid transcript on line 2"); };
  const runtime = runtimeWithStore(relayLlmStream, store);
  await assert.rejects(runtime.runPrompt("old"), /invalid transcript/);
  const fresh = runtime.startConversation("p", "main");
  await runtime.runPrompt("new");
  await runtime.flushSessionWrites();
  assert.deepEqual(store.saves.map(s => s.key), [`p::main::${fresh}`]);
});

test("a newer read-only project can replay old questions without persisting new replies", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "answer" }), delta({}, "stop")]]);
  const store = memoryStore({ "p::main::default": [{ role: "user", content: "readable history" }] });
  store.sessionStore.isReadOnly = () => true;
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("in memory");
  await runtime.flushSessionWrites();
  assert.match(JSON.stringify(requests[0].body.messages), /readable history/);
  assert.match(JSON.stringify(await runtime.restoreSession("p", "main")), /in memory/);
  runtime.syncSessionBranch("p", "what-if/read-only");
  const fork = await runtime.restoreSession("p", "what-if/read-only");
  assert.deepEqual(fork.map(m => m.content), ["readable history"]);
  assert.equal(store.saves.length, 0);
});

test("recovering write access only saves temporary replies when the same conversation continues", async () => {
  const { relayLlmStream } = sseResponder(["temporary reply", "next reply"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore({ "p::main::default": [{ role: "user", content: "saved" }] });
  let readOnly = true;
  store.sessionStore.isReadOnly = () => readOnly;
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("while paused");
  readOnly = false;
  await runtime.flushSessionWrites();
  runtime.syncSessionBranch("p", "what-if/before-resuming");
  const before = await runtime.restoreSession("p", "what-if/before-resuming");
  assert.deepEqual(before.map(m => m.content), ["saved"]);
  assert.equal(store.saves.length, 0);
  runtime.syncSessionBranch("p", "main");
  await runtime.runPrompt("after repair");
  await runtime.flushSessionWrites();
  assert.equal(store.saves.length, 1);
  assert.match(JSON.stringify(store.saves[0].messages), /while paused.*temporary reply.*after repair.*next reply/);
  runtime.syncSessionBranch("p", "what-if/after-resuming");
  const after = await runtime.restoreSession("p", "what-if/after-resuming");
  assert.deepEqual(after, store.saves[0].messages);
});

test("two turns, reset and a delayed flush respect disk order, also after restart", async () => {
  const { relayLlmStream } = sseResponder(["first", "second", "third"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore();
  const blocked = pauseSessionWrite(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("one");
  let flushed = false;
  const flushing = runtime.flushSessionWrites().then(() => { flushed = true; });
  await runtime.runPrompt("two");
  runtime.resetCurrentBranchSession();
  await runtime.runPrompt("three");
  assert.equal(blocked.calls(), 1);
  assert.equal(flushed, false);
  blocked.release();
  await flushing;
  assert.deepEqual(store.saves.map(s => s.messages.length), [2, 4, 0, 2]);
  const restarted = runtimeWithStore(relayLlmStream, store);
  const history = await restarted.openLatestConversation("p", "main");
  assert.equal(history.length, 2);
  assert.deepEqual(history[0].content, [{ type: "text", text: "three" }]);
});

test("delete waits for older saves, refuses competing turns and prevents late resurrection", async () => {
  const { relayLlmStream } = sseResponder([[delta({ content: "answer" }), delta({}, "stop")]]);
  const store = memoryStore();
  const blocked = pauseSessionWrite(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("remove this");
  const deleted = runtime.deleteConversation("p", "main", "default");
  await assert.rejects(runtime.runPrompt("too late"), /deleted/);
  assert.throws(() => runtime.resetCurrentBranchSession(), /deleted/);
  blocked.release();
  await deleted;
  await runtime.flushSessionWrites();
  await assert.rejects(runtime.runPrompt("stale", {
    session: { projectId: "p", branchId: "main", conversationId: "default" },
  }), /deleted/);
  assert.equal(store.files.has("p::main::default"), false);
  const restarted = runtimeWithStore(relayLlmStream, store);
  assert.deepEqual(await restarted.openLatestConversation("p", "main"), []);
});

test("a save retry retains the newest snapshot, and a confirmed delete cancels it", async () => {
  const { relayLlmStream } = sseResponder(["first", "second", "third"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore();
  const save = store.sessionStore.save;
  let offline = true;
  store.sessionStore.save = async (...args) => {
    if (offline) throw new Error("out of space");
    await save(...args);
  };
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("one");
  await runtime.runPrompt("two");
  await assert.rejects(runtime.flushSessionWrites(), /out of space/);
  offline = false;
  await runtime.flushSessionWrites();
  assert.deepEqual(store.saves.map(s => s.messages.length), [4]);
  offline = true;
  await runtime.runPrompt("three");
  await runtime.deleteConversation("p", "main", "default");
  offline = false;
  await runtime.flushSessionWrites();
  assert.equal(store.files.size, 0);
  assert.equal(store.saves.length, 1);
});

function failSessionSaves(store: ReturnType<typeof memoryStore>) {
  const save = store.sessionStore.save;
  store.sessionStore.save = async () => { throw new Error("disk full"); };
  let discard!: () => Promise<void>;
  store.sessionStore.onSaveBlocked = (_, callback) => { discard = callback; };
  return { discard: () => discard(), recover: () => { store.sessionStore.save = save; } };
}

for (const variant of ["turn", "reset", "first turn"]) {
  test(`a branch visited before discarding a failed main ${variant} inherits only saved messages`, async () => {
    const replies = variant === "reset" ? ["branch reply"] : ["abandoned reply", "branch reply"];
    const { requests, relayLlmStream } = sseResponder(replies.map(content => [delta({ content }, "stop")]));
    const store = memoryStore({ "p::main::default": [{ role: "user", content: "saved" }] });
    const { discard, recover } = failSessionSaves(store);
    const runtime = runtimeWithStore(relayLlmStream, store);
    await runtime.openLatestConversation("p", "main");
    if (variant === "first turn") runtime.startConversation("p", "main");
    if (variant === "reset") runtime.resetCurrentBranchSession();
    else await runtime.runPrompt("abandoned message");

    const branch = "what-if/visited";
    const fork = runtime.syncSessionBranch("p", branch);
    const initial = await runtime.restoreSession("p", branch);
    runtime.syncSessionBranch("p", "main");
    await assert.rejects(runtime.flushSessionWrites("p", "", { beforeLeave: true }), /disk full/);
    await discard();
    recover();
    runtime.syncSessionBranch("p", branch);
    await runtime.runPrompt("branch question", { session: { projectId: "p", branchId: branch } });
    await runtime.flushSessionWrites();

    const saved = variant === "first turn" ? [] : ["saved"];
    assert.equal(fork.forkedFromMain, saved.length > 0);
    assert.deepEqual(initial.map(m => m.content), saved);
    const request = requests.at(-1)!.body.messages;
    assert.match(request[0].content, /Keystave/);
    assert.deepEqual(request.slice(1).map((m: any) => m.content), [...saved, "branch question"]);
    const history = store.files.get(`p::${branch}::default`)!;
    assert.equal(history.length, saved.length + 2);
    assert.doesNotMatch(JSON.stringify(history), /abandoned/);
  });
}

test("only acknowledged snapshots feed new forks across a pending save, retry and reset", async () => {
  const { relayLlmStream } = sseResponder(["first", "second"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore({ "p::main::default": [{ role: "user", content: "saved" }] });
  const blocked = pauseSessionWrite(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  const fork = async (name: string) => {
    const branch = "what-if/" + name;
    runtime.syncSessionBranch("p", branch);
    const history = await runtime.restoreSession("p", branch);
    runtime.syncSessionBranch("p", "main");
    return history.map((m: any) => typeof m.content === "string" ? m.content : m.content[0].text);
  };
  await runtime.runPrompt("one");
  const pending = await fork("pending");
  const { recover } = failSessionSaves(store);
  await runtime.runPrompt("two");
  blocked.release();
  await assert.rejects(runtime.flushSessionWrites(), /disk full/);
  assert.deepEqual(pending, ["saved"]);
  const beforeRetry = await fork("before-retry");
  assert.deepEqual(beforeRetry, ["saved", "one", "first"]);
  recover();
  await runtime.flushSessionWrites();
  assert.deepEqual(await fork("after-retry"), ["saved", "one", "first", "two", "second"]);
  assert.deepEqual(await fork("pending"), pending);
  runtime.resetCurrentBranchSession();
  await runtime.flushSessionWrites();
  assert.deepEqual(await fork("after-reset"), []);
  assert.deepEqual(await fork("before-retry"), beforeRetry);
});

test("an independent branch can answer while main's save fails, then continue after main discards", async () => {
  const { requests, relayLlmStream } = sseResponder(
    ["abandoned reply", "branch reply", "continued"].map(content => [delta({ content }, "stop")]),
  );
  const store = memoryStore({ "p::main::default": [{ role: "user", content: "saved" }] });
  const save = store.sessionStore.save;
  store.sessionStore.save = async (...args) => {
    if (args[1] === "main") throw new Error("disk full");
    return save(...args);
  };
  let discard!: () => Promise<void>;
  store.sessionStore.onSaveBlocked = (_, callback) => { discard = callback; };
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("abandoned question");
  const session = { projectId: "p", branchId: "what-if/live" };
  runtime.syncSessionBranch("p", session.branchId);
  await runtime.runPrompt("branch question", { session });
  await assert.rejects(runtime.flushSessionWrites("p", "", { beforeLeave: true }), /disk full/);
  await discard();
  await runtime.runPrompt("follow up", { session });
  await runtime.flushSessionWrites();
  assert.deepEqual(requests[2].body.messages.slice(1).map((m: any) => m.content),
    ["saved", "branch question", "branch reply", "follow up"]);
  assert.deepEqual(store.saves.map(s => s.key), ["p::what-if/live::default", "p::what-if/live::default"]);
  assert.doesNotMatch(JSON.stringify(store.saves), /abandoned/);
});

test("a slow branch restore overrides its fork even as the failed main save is discarded", async () => {
  const { requests, relayLlmStream } = sseResponder(["abandoned", "done"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore({
    "p::main::default": [{ role: "user", content: "saved main" }],
    "p::what-if/old::default": [{ role: "user", content: "saved branch" }],
  });
  const { recover, discard } = failSessionSaves(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("unsaved main");
  const session = { projectId: "p", branchId: "what-if/old" };
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const load = store.sessionStore.load;
  store.sessionStore.load = async (...args) => {
    if (args[1] === session.branchId) await paused;
    return load(...args);
  };
  runtime.syncSessionBranch("p", session.branchId);
  const restoring = runtime.restoreSession("p", session.branchId);
  await assert.rejects(runtime.flushSessionWrites("p", "", { beforeLeave: true }), /disk full/);
  await discard();
  recover();
  const turning = runtime.runPrompt("continue", { session });
  await settle();
  assert.equal(requests.length, 1);
  release();
  await Promise.all([restoring, turning]);
  await runtime.flushSessionWrites();
  assert.deepEqual(requests[1].body.messages.slice(1).map((m: any) => m.content), ["saved branch", "continue"]);
  assert.doesNotMatch(JSON.stringify(store.saves), /main|abandoned/);
});

test("reusing a scenario slug forks main again and undo restores the earlier conversations", async () => {
  const branch = "what-if/scenario-1";
  const first = "8177f9f310194debbdc0d211f5847f1b";
  const next = "9c5f14ce-b885-4f1f-9ceb-291af2da5f97";
  const live = { active_branch_id: branch, what_if_generations: { [branch]: first } };
  const store = memoryStore();
  const { requests, relayLlmStream } = sseResponder(
    ["old reply", "main reply", "new reply"].map(content => [delta({ content }, "stop")]),
  );
  const create = () => {
    const runtime = runtimeWith(relayLlmStream, live);
    (runtime as any).adapter.sessionStore = store.sessionStore;
    return runtime;
  };
  const runtime = create();
  const send = async (text: string) => {
    await runtime.runPrompt(text);
    await runtime.flushSessionWrites();
  };
  await send("旧情景");
  const oldId = runtime.getActiveConversationId("p", branch);
  const another = runtime.startConversation("p", branch);
  live.active_branch_id = "main";
  await send("main question");
  live.active_branch_id = branch;
  live.what_if_generations[branch] = next;
  const fresh = runtime.syncSessionBranch("p", branch);
  assert.equal(fresh.forkedFromMain, true);
  assert.notEqual(fresh.conversationId, oldId);
  assert.notEqual(fresh.conversationId, another);
  for (const id of [`{${next}}`, `urn:uuid:${next}`, next.toUpperCase().replaceAll("-", "")]) {
    live.what_if_generations[branch] = id;
    assert.equal(runtime.getActiveConversationId("p", branch), fresh.conversationId);
  }
  await send("new scenario");
  assert.deepEqual(requests[2].body.messages.slice(1).map((m: any) => m.content),
    ["main question", "main reply", "new scenario"]);
  assert.doesNotMatch(JSON.stringify(store.saves.at(-1)), /旧情景|old reply/);
  assert.deepEqual((await runtime.listConversations("p", branch)).map(row => row.id), [fresh.conversationId]);
  assert.deepEqual(await runtime.switchConversation("p", branch, oldId), []);
  await assert.rejects(runtime.deleteConversation("p", branch, oldId), /branch changed/);
  await assert.rejects(runtime.runPrompt("late", { session: {
    projectId: "p", branchId: branch, conversationId: oldId,
  } }), /scenario has changed/);

  const reopened = create();
  await reopened.openLatestConversation("p", branch);
  assert.equal(reopened.getActiveConversationId("p", branch), fresh.conversationId);
  const replacement = await reopened.deleteConversation("p", branch, fresh.conversationId);
  assert.ok(replacement);
  for (const id of [oldId, another, fresh.conversationId, replacement]) assert.match(id, /^[\w-]{1,64}$/);
  live.what_if_generations[branch] = first;
  assert.equal(runtime.syncSessionBranch("p", branch).conversationId, another);
  assert.match(JSON.stringify(await create().openLatestConversation("p", branch)), /旧情景/);
});

test("old conversations stay available without auto-loading into a new generation", async () => {
  const branch = "what-if/alt";
  const legacy = [{ role: "user", content: "saved before generations" }];
  const store = memoryStore({ [`p::${branch}::default`]: legacy });
  const live = { active_branch_id: branch, what_if_generations: { [branch]: "generation-1" } };
  const runtime = runtimeWith(sseResponder([]).relayLlmStream, live);
  (runtime as any).adapter.sessionStore = store.sessionStore;
  runtime.syncSessionBranch("p", branch);
  assert.deepEqual(await runtime.openLatestConversation("p", branch), []);
  assert.deepEqual((await runtime.listConversations("p", branch)).map(row => row.id), ["default"]);
  assert.deepEqual(await runtime.switchConversation("p", branch, "default"), legacy);
  live.what_if_generations[branch] = "generation-2";
  runtime.syncSessionBranch("p", branch);
  assert.deepEqual(await runtime.restoreSession("p", branch), []);
  assert.equal(store.saves.length, 0);
  live.what_if_generations[branch] = "legacy-before";
  runtime.syncSessionBranch("p", branch);
  assert.deepEqual(await runtime.restoreSession("p", branch), legacy);
  const id = runtime.startConversation("p", branch);
  live.what_if_generations[branch] = "legacy-after";
  assert.equal(runtime.syncSessionBranch("p", branch).conversationId, id);
  await runtime.deleteConversation("p", branch, "default");
  live.what_if_generations[branch] = "generation-1";
  assert.notEqual(runtime.syncSessionBranch("p", branch).conversationId, "default");
});

test("a late save stays with the replaced generation even on retry", async () => {
  const branch = "what-if/same";
  const live = { active_branch_id: branch, what_if_generations: { [branch]: "old" } };
  const store = memoryStore();
  const { relayLlmStream } = sseResponder(["past", "present"].map(content => [delta({ content }, "stop")]));
  const runtime = runtimeWith(relayLlmStream, live);
  (runtime as any).adapter.sessionStore = store.sessionStore;
  const { recover } = failSessionSaves(store);
  await runtime.runPrompt("past turn");
  const old = runtime.getActiveConversationId("p", branch);
  await assert.rejects(runtime.flushSessionWrites(), /disk full/);
  live.what_if_generations[branch] = "new";
  runtime.syncSessionBranch("p", branch);
  recover();
  await runtime.runPrompt("present turn");
  await runtime.flushSessionWrites();
  const current = runtime.getActiveConversationId("p", branch);
  assert.notEqual(current, old);
  assert.match(JSON.stringify(store.files.get(`p::${branch}::${old}`)), /past turn/);
  assert.doesNotMatch(JSON.stringify(store.files.get(`p::${branch}::${current}`)), /past turn/);
  assert.deepEqual((await runtime.listConversations("p", branch)).map(row => row.id), [current]);
});

test("a new fork uses the same bounded history as a fresh restore", async () => {
  const { relayLlmStream } = sseResponder([[delta({ content: "latest reply" }, "stop")]]);
  const original = Array.from({ length: 200 }, (_, i) => [
    { role: "user", content: `question ${i}`, timestamp: i * 2 },
    { role: "assistant", content: [{ type: "text", text: `reply ${i}` }], stopReason: "stop", timestamp: i * 2 + 1 },
  ]).flat();
  const store = memoryStore({ "p::main::default": original });
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("latest question");
  await runtime.flushSessionWrites();
  const saved = store.files.get("p::main::default")!;
  assert.equal(saved.length, 400);
  assert.equal(saved[0].content, "question 1");
  runtime.syncSessionBranch("p", "what-if/long");
  assert.deepEqual(await runtime.restoreSession("p", "what-if/long"), saved);
});

for (const variant of ["turn", "reset", "new thread"]) {
  test(`discarding a failed ${variant} restores the disk transcript for later prompts and saves`, async () => {
    const { requests, relayLlmStream } = sseResponder(["reply", "again"].map(content => [delta({ content }, "stop")]));
    const store = memoryStore({ "p::main::default": [{ role: "user", content: "on disk" }] });
    const { discard, recover } = failSessionSaves(store);
    const live = { project_id: "p", project_root: "/p" };
    const runtime = runtimeWith(relayLlmStream, live);
    (runtime as any).adapter.sessionStore = store.sessionStore;
    await runtime.openLatestConversation("p", "main");
    const id = variant === "new thread" ? runtime.startConversation("p", "main", "unsaved title") : "default";
    if (variant === "reset") runtime.resetCurrentBranchSession();
    else await runtime.runPrompt("abandoned message");
    await assert.rejects(runtime.flushSessionWrites("p", "/p", { beforeLeave: true }), /disk full/);
    await discard();
    assert.equal(runtime.hasPendingSessionWrites("p"), false);
    assert.equal(store.saves.length, 0);
    assert.equal(runtime.getActiveConversationTitle("p", "main"), variant === "new thread" ? "" : "on disk");
    Object.assign(live, { project_id: "other", project_root: "/other" });
    runtime.syncSessionBranch("other", "main");
    Object.assign(live, { project_id: "p", project_root: "/p" });
    runtime.syncSessionBranch("p", "main");
    await runtime.openLatestConversation("p", "main");
    recover();
    await runtime.runPrompt("new request");
    await runtime.flushSessionWrites();
    const expected = variant === "new thread" ? ["new request"] : ["on disk", "new request"];
    const sent = requests.at(-1)!.body.messages;
    assert.match(sent[0].content, /Keystave/);
    assert.deepEqual(sent.slice(1).map((m: any) => m.content), expected);
    const saved = store.files.get("p::main::" + id)!;
    assert.equal(saved.length, expected.length + 1);
    assert.doesNotMatch(JSON.stringify(saved), /abandoned message/);
    if (variant !== "new thread") assert.equal(saved[0].content, "on disk");
  });
}

test("a prompt during discard reload shares the fresh read and retains the last saved title", async () => {
  const { requests, relayLlmStream } = sseResponder(["saved", "lost", "new"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore();
  const runtime = runtimeWithStore(relayLlmStream, store);
  runtime.startConversation("p", "main", "saved title");
  await runtime.runPrompt("first");
  await runtime.flushSessionWrites();
  const { discard, recover } = failSessionSaves(store);
  await runtime.runPrompt("second");
  await assert.rejects(runtime.flushSessionWrites("p", "", { beforeLeave: true }), /disk full/);
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const load = store.sessionStore.load;
  let loads = 0;
  store.sessionStore.load = async (...args) => {
    loads++;
    await paused;
    return load(...args);
  };
  recover();
  const restoring = discard();
  const sending = runtime.runPrompt("third");
  await settle();
  assert.equal(loads, 1);
  assert.equal(requests.length, 2);
  resume();
  await Promise.all([restoring, sending]);
  await runtime.flushSessionWrites();
  assert.deepEqual(requests[2].body.messages.slice(1).map((m: any) => m.content), ["first", "saved", "third"]);
  assert.equal(runtime.getActiveConversationTitle("p", "main"), "saved title");
});

test("a failed reload after discard blocks writing until a fresh read succeeds", async () => {
  const { requests, relayLlmStream } = sseResponder(["answer", "next"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore();
  const { load } = store.sessionStore;
  const { discard, recover } = failSessionSaves(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("abandoned message");
  await assert.rejects(runtime.flushSessionWrites("p", "", { beforeLeave: true }), /disk full/);
  store.sessionStore.load = async () => { throw new Error("unreadable"); };
  recover();
  await discard();
  assert.throws(() => runtime.resetCurrentBranchSession(), /not loaded/);
  await assert.rejects(runtime.runPrompt("blocked"), /unreadable/);
  assert.equal(requests.length, 1);
  assert.equal(store.saves.length, 0);
  store.files.set("p::main::default", [{ role: "user", content: "latest disk history" }]);
  store.sessionStore.load = load;
  await runtime.runPrompt("continue");
  await runtime.flushSessionWrites();
  assert.deepEqual(requests[1].body.messages.slice(1).map((m: any) => m.content), ["latest disk history", "continue"]);
  assert.equal(store.saves[0].messages[0].content, "latest disk history");
});

test("old discard consent cannot clear a running turn or newer memory-only history", async () => {
  const { relayLlmStream } = sseResponder(["first", "second"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore();
  const { discard } = failSessionSaves(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("one");
  await assert.rejects(runtime.flushSessionWrites("p", "", { beforeLeave: true }), /disk full/);
  store.sessionStore.isReadOnly = () => true;
  const turning = runtime.runPrompt("two");
  await discard();
  assert.ok(runtime.hasPendingSessionWrites("p"));
  await turning;
  await discard();
  assert.ok(runtime.hasPendingSessionWrites("p"));
  assert.match(JSON.stringify(runtime.agent.state.messages), /one.*two/);
  // The read-only turn must not make the earlier unsaved message forkable.
  runtime.syncSessionBranch("p", "what-if/offline");
  assert.deepEqual(await runtime.restoreSession("p", "what-if/offline"), []);
});

test("discard consent only releases the specific failed snapshot the user reviewed", async () => {
  const { relayLlmStream } = sseResponder(["first", "second"].map(content => [delta({ content }, "stop")]));
  const store = memoryStore();
  const { discard, recover } = failSessionSaves(store);
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("one");
  const release = new AbortController();
  await assert.rejects(runtime.prepareSessionRelease(release.signal), /disk full/);
  release.abort();
  await runtime.runPrompt("two");
  await assert.rejects(runtime.flushSessionWrites(), /disk full/);
  await discard();
  assert.ok(runtime.hasPendingSessionWrites("p"));
  recover();
  await runtime.flushSessionWrites();
  assert.deepEqual(store.saves.map(s => s.messages.length), [4]);
});

test("a failed delete vetoes a concurrent close and cancellation restores input", async () => {
  const { relayLlmStream } = sseResponder([[delta({ content: "answer" }), delta({}, "stop")]]);
  const store = memoryStore({ "p::main::default": [{ role: "user", content: "kept" }] });
  let reject!: (error: Error) => void;
  store.sessionStore.remove = () => new Promise((_resolve, fail) => { reject = fail; });
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.openLatestConversation("p", "main");
  const deleting = runtime.deleteConversation("p", "main", "default");
  const controller = new AbortController();
  const closing = runtime.prepareSessionRelease(controller.signal);
  reject(new Error("delete failed"));
  await assert.rejects(deleting, /delete failed/);
  await assert.rejects(closing, /delete failed/);
  controller.abort();
  await runtime.runPrompt("continue");
  const retry = new AbortController();
  assert.equal(await runtime.prepareSessionRelease(retry.signal), true);
  await assert.rejects(runtime.runPrompt("after acknowledgement"), /closing/);
  assert.equal(store.saves.length, 1);
  assert.equal(store.saves[0].messages[0].content, "kept");
  retry.abort();
});

test("a relocated project has independent loads, messages and write queues under the same IDs", async () => {
  const live = { project_root: "/first" };
  const store = memoryStore();
  const blocked = pauseSessionWrite(store);
  store.sessionStore.load = async (_project, _branch, _conversation, root) =>
    [{ role: "user", content: `history ${root}`, timestamp: 1 }];
  const { requests, relayLlmStream } = sseResponder(["A", "B"].map(content => [delta({ content }, "stop")]));
  const runtime = runtimeWith(relayLlmStream, live);
  (runtime as any).adapter.sessionStore = store.sessionStore;
  await runtime.runPrompt("first question");
  live.project_root = "/second";
  await runtime.runPrompt("second question");
  assert.match(JSON.stringify(requests[1].body.messages), /history \/second/);
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages.slice(1)), /first/);
  await runtime.flushSessionWrites("p", "/second");
  assert.deepEqual(store.saves.map(s => s.projectRoot), ["/second"]);
  blocked.release();
  await runtime.flushSessionWrites();
  assert.deepEqual(store.saves.map(s => s.projectRoot), ["/second", "/first"]);
});

test("a new conversation starts empty, saves under its own id and title, and the old one stays", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [delta({ content: "旧答" }), delta({}, "stop")],
    [delta({ content: "新答" }), delta({}, "stop")],
  ]);
  const store = memoryStore();
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("旧问题");

  const id = runtime.startConversation("p", "main", "提炼 · notes.md#L1");
  assert.match(id, /^c-[a-z0-9]+-[a-z0-9]+$/);
  assert.equal(runtime.getActiveConversationId("p", "main"), id);
  await runtime.runPrompt("新问题");
  await settle();

  assert.doesNotMatch(JSON.stringify(requests[1].body.messages), /旧问题/, "a new conversation has no history");
  assert.match(requests[1].body.messages[0].content, /Keystave/, "but keeps the system prompt");
  const saved = store.saves.at(-1)!;
  assert.equal(saved.key, `p::main::${id}`);
  assert.equal(saved.title, "提炼 · notes.md#L1");
  assert.match(JSON.stringify(store.files.get("p::main::default")), /旧问题/);

  const listed = await runtime.listConversations("p", "main");
  assert.deepEqual(listed.map((c) => c.id).sort(), [id, "default"].sort());
  assert.equal(listed.find((c) => c.id === id)?.title, "提炼 · notes.md#L1");
});

test("switching conversations restores each transcript and continues it", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "接着" }), delta({}, "stop")]]);
  const store = memoryStore({
    "p::main::default": [{ role: "user", content: "默认里的问题" }],
    "p::main::c-old": [
      { role: "user", content: "另一个对话" },
      { role: "assistant", content: [{ type: "text", text: "答过" }], stopReason: "stop" },
    ],
  });
  const runtime = runtimeWithStore(relayLlmStream, store);
  const restored = await runtime.switchConversation("p", "main", "c-old");
  assert.deepEqual(restored.map((m: any) => m.role), ["user", "assistant"]);

  await runtime.runPrompt("继续");
  const sent = JSON.stringify(requests[0].body.messages);
  assert.match(sent, /另一个对话[\s\S]*继续/);
  assert.doesNotMatch(sent, /默认里的问题/);
  await settle();
  assert.match(JSON.stringify(store.files.get("p::main::c-old")), /继续/);
});

test("the latest saved conversation opens after a restart, unless one was already chosen", async () => {
  const store = memoryStore({
    "p::main::c-new": [{ role: "user", content: "最近的" }],
    "p::main::default": [{ role: "user", content: "早先的" }],
  });
  const runtime = runtimeWithStore(async () => ({ status: 200, body: null }), store);
  const opened = await runtime.openLatestConversation("p", "main");
  assert.equal(runtime.getActiveConversationId("p", "main"), "c-new");
  assert.match(JSON.stringify(opened), /最近的/);

  const chosen = runtimeWithStore(async () => ({ status: 200, body: null }), store);
  await chosen.switchConversation("p", "main", "default");
  await chosen.openLatestConversation("p", "main");
  assert.equal(chosen.getActiveConversationId("p", "main"), "default");
});

test("deleting the open conversation removes it and leaves a new empty one open", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [delta({ content: "一" }), delta({}, "stop")],
    [delta({ content: "二" }), delta({}, "stop")],
  ]);
  const store = memoryStore();
  const runtime = runtimeWithStore(relayLlmStream, store);
  await runtime.runPrompt("要删的问题");
  await settle();
  await runtime.deleteConversation("p", "main", "default");
  assert.equal(store.files.has("p::main::default"), false);
  assert.notEqual(runtime.getActiveConversationId("p", "main"), "default");
  assert.deepEqual(await runtime.listConversations("p", "main"), []);

  await runtime.runPrompt("新的问题");
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages), /要删的问题/);
});

test("conversations can start, switch, and answer concurrently in the background without cross-contamination", async () => {
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((resolve) => (releaseSlow = resolve));
  const seenModels = new Map<string, string>();
  const store = memoryStore();
  const runtime = runtimeWithStore(async (_api, body: any, onData) => {
    const text = JSON.stringify(body.messages);
    if (text.includes("慢问题")) {
      seenModels.set("slow", String(body.model));
      onData(JSON.stringify(delta({ content: "慢答前半" })));
      await slowGate;
      onData(JSON.stringify(delta({ content: "·后半" })));
      onData(JSON.stringify(delta({}, "stop")));
      return { status: 200, body: null };
    }
    seenModels.set("fast", String(body.model));
    onData(JSON.stringify(delta({ content: "快答完成" })));
    onData(JSON.stringify(delta({}, "stop")));
    return { status: 200, body: null };
  }, store);

  runtime.setEndpointConfig({ modelId: "model-slow" });
  const runningSlow = runtime.runPrompt("慢问题");
  await settle();

  assert.equal(runtime.isBusy(), true, "active slow conversation reports busy");
  assert.equal(runtime.isSessionBusy("p", "main", "default"), true);
  assert.equal(runtime.hasAnyRunningSession(), true);
  assert.deepEqual([...runtime.getBusyConversationIds("p", "main")], ["default"]);

  // Overlapping prompt or deleting the same busy conversation is still rejected.
  await assert.rejects(runtime.runPrompt("同一对话重复发"), /still replying/);
  await assert.rejects(runtime.deleteConversation("p", "main", "default"), /still replying/);

  // Switching to a brand-new conversation while the first runs in the background succeeds immediately.
  const fastId = runtime.startConversation("p", "main", "并发快聊");
  assert.equal(runtime.getActiveConversationId("p", "main"), fastId);
  assert.equal(runtime.isBusy(), false, "the new active conversation is idle");
  assert.equal(runtime.hasAnyRunningSession(), true, "background conversation is still running");

  // Unsaved running background conversation stays listed so the user can return to it.
  const listedMidRun = await runtime.listConversations("p", "main");
  assert.ok(listedMidRun.some((c) => c.id === "default"), "running background conversation remains listed");

  // Switching model for the new conversation leaves the in-flight conversation unaffected.
  runtime.setEndpointConfig({ modelId: "model-fast" });
  const fastResult = await runtime.runPrompt("快问题");
  await settle();
  assert.equal(fastResult.assistantMarkdown, "快答完成");
  assert.equal(fastResult.sessionBranchKey, `p::main::${fastId}`);
  assert.equal(seenModels.get("fast"), "model-fast");

  // Switching back to the still-running conversation resumes observing its busy state.
  await runtime.switchConversation("p", "main", "default");
  assert.equal(runtime.isBusy(), true);

  // Deleting an idle conversation while another streams is allowed.
  await runtime.deleteConversation("p", "main", fastId);
  assert.equal(store.files.has(`p::main::${fastId}`), false);

  releaseSlow();
  const slowResult = await runningSlow;
  await settle();
  assert.equal(slowResult.assistantMarkdown, "慢答前半·后半");
  assert.equal(slowResult.sessionBranchKey, "p::main::default");
  assert.equal(seenModels.get("slow"), "model-slow");
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.hasAnyRunningSession(), false);

  const savedSlow = JSON.stringify(store.files.get("p::main::default"));
  assert.match(savedSlow, /慢问题[\s\S]*慢答前半·后半/);
  assert.doesNotMatch(savedSlow, /快问题|快答完成/);
});

test("background tool confirmations stay bound to their owning session and cross-project writes are refused", async () => {
  let activeProject = "p1";
  const hostCalls: Array<{ project: string; tool: string }> = [];
  let resolveConfirm!: (ok: boolean) => void;
  let confirmRequested = false;

  const runtime = new KeystavePiAgentRuntime({
    relayLlmStream: async (_api, body: any, onData) => {
      const text = JSON.stringify(body.messages);
      if (text.includes("需要确认") && !text.includes("tool_call_id")) {
        onData(
          JSON.stringify(
            delta({
              tool_calls: [
                {
                  index: 0,
                  id: "call_confirm_1",
                  type: "function",
                  function: {
                    name: "keystave_edit_document",
                    arguments: JSON.stringify({ path: "sources/a.md", old_text: "a", new_text: "b" }),
                  },
                },
              ],
            }),
          ),
        );
        onData(JSON.stringify(delta({}, "tool_calls")));
        return { status: 200, body: null };
      }
      onData(JSON.stringify(delta({ content: text.includes("需要确认") ? "确认后完成" : "第二对话完成" })));
      onData(JSON.stringify(delta({}, "stop")));
      return { status: 200, body: null };
    },
    callTool: async (tool) => {
      hostCalls.push({ project: activeProject, tool });
      return { ok: true };
    },
    getVaultContext: () => ({
      project_id: activeProject,
      project_name: activeProject,
      project_mode: "decision_os",
      active_file_path: "sources/a.md",
      active_branch_id: "main",
      scrubber_timestamp: null,
      highlighted_entity: null,
      focused_node_id: null,
      pinned_node_ids: [],
      nodes: [],
      edges: [],
    }),
    executeUpsert: async () => ({ node_id: null, kind: null, file_path: "", markdown_line: "" }),
  });
  runtime.setPermissionLevel("confirm_writes");
  runtime.setEndpointConfig({
    provider: "openai",
    baseUrl: "https://llm.example/v1",
    modelId: "gpt-test",
    apiKeySet: true,
  });

  const turnA = runtime.runPrompt("需要确认", {
    confirmToolCall: () => {
      confirmRequested = true;
      return new Promise<boolean>((resolve) => {
        resolveConfirm = resolve;
      });
    },
  });
  await settle();
  assert.equal(confirmRequested, true, "turn A paused on its own confirmation");

  // Start and complete turn B on another conversation while turn A waits for approval.
  runtime.startConversation("p1", "main", "并行对话");
  const turnB = await runtime.runPrompt("无关问题");
  assert.equal(turnB.assistantMarkdown, "第二对话完成");

  // Switching to another project before approving turn A prevents writing into p2.
  activeProject = "p2";
  resolveConfirm(true);
  const resA = await turnA;
  assert.match(resA.errorMessage ?? "", /project.*changed/i);
  assert.deepEqual(hostCalls, [], "background tool call must not write into switched project p2");
});

test("a what-if branch forks main's open conversation", async () => {
  const { requests, relayLlmStream } = sseResponder([
    [delta({ content: "主线答" }), delta({}, "stop")],
    [delta({ content: "推演答" }), delta({}, "stop")],
  ]);
  const runtime = runtimeWith(relayLlmStream);
  runtime.startConversation("p", "main", "主线");
  await runtime.runPrompt("主线问题");
  const forked = runtime.syncSessionBranch("p", "what-if/x");
  assert.equal(forked.forkedFromMain, true);
  assert.equal(forked.conversationId, "default");
  assert.match(JSON.stringify(await runtime.restoreSession("p", "what-if/x")), /主线问题/);
  void requests;
});

test("abortSession stops an in-flight turn via AbortSignal, preserves partial markdown, and allows the next turn", async () => {
  let abortFired = false;
  const requestsSeen: number[] = [];
  const runtime = runtimeWith(async (_api, _body, onData, signal) => {
    const turnIdx = requestsSeen.length + 1;
    requestsSeen.push(turnIdx);
    if (turnIdx === 1) {
      onData(JSON.stringify(delta({ content: "已输出前半句" })));
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) {
          abortFired = true;
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => {
            abortFired = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
      return { status: 200, body: null };
    }
    onData(JSON.stringify(delta({ content: "新问题回答完成" })));
    onData(JSON.stringify(delta({}, "stop")));
    return { status: 200, body: null };
  });

  // Start another concurrent conversation first so we confirm abort only hits the targeted session.
  const pendingTurn = runtime.runPrompt("长问题");
  await settle();
  assert.equal(runtime.isBusy(), true);
  assert.equal(runtime.isSessionBusy("p", "main", "default"), true);

  assert.equal(runtime.abortActiveSession(), true);
  const abortedResult = await pendingTurn;
  await settle();

  assert.equal(abortFired, true, "relay AbortSignal was fired on abortActiveSession()");
  assert.equal(abortedResult.aborted, true);
  assert.equal(abortedResult.errorMessage, undefined);
  assert.equal(abortedResult.assistantMarkdown, "已输出前半句");
  assert.equal(runtime.isBusy(), false);
  assert.equal(runtime.abortActiveSession(), false);

  // Subsequent turn works cleanly and ignores the aborted assistant message when replaying.
  const followResult = await runtime.runPrompt("重新问一个");
  assert.equal(followResult.aborted, undefined);
  assert.equal(followResult.errorMessage, undefined);
  assert.equal(followResult.assistantMarkdown, "新问题回答完成");
});

test("explicit document reads reach the current provider turn in full before a real context refusal", async () => {
  const source = "较长的章节\n".repeat(60_000) + "这是文件的最后一行";
  const { requests, relayLlmStream } = sseResponder([
    [delta({ tool_calls: [{ index: 0, id: "c1", function: {
      name: "keystave_read_document", arguments: '{"path":"sources/book.md"}',
    } }] }, "tool_calls")],
    [{ error: { code: "context_length_exceeded", message: "Please try again" } }],
  ]);
  const runtime = runtimeWith(relayLlmStream, {}, async () => ({ content: source, truncated: false }));
  const result = await runtime.runPrompt("阅读整篇笔记");
  assert.equal(requests.length, 2);
  assert.ok(requests[1].body.messages.at(-1).content.endsWith(source));
  assert.match(result.errorMessage ?? "", /context window/i);
  assert.match(describeHttpError(400, { error: { code: "context_length_exceeded" } }), /context_length_exceeded/);
});

test("chat surfaces output limits and never runs a truncated tool call", async () => {
  const { requests, relayLlmStream } = sseResponder([[
    delta({ tool_calls: [{ index: 0, id: "c1", function: {
      name: "keystave_read_document", arguments: '{"path":"sources/book.md"}',
    } }] }, "length"),
  ]]);
  let calls = 0;
  const runtime = runtimeWith(relayLlmStream, {}, async () => { calls++; return {}; });
  const result = await runtime.runPrompt("检查笔记");
  assert.equal(calls, 0);
  assert.equal(requests.length, 1);
  assert.match(result.errorMessage ?? "", /output limit/);
});
