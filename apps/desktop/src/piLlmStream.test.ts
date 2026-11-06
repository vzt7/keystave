import assert from "node:assert/strict";
import test from "node:test";
import { AssistantMessageEventStream } from "../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js";
import {
  KeystavePiAgentRuntime,
  type KeystavePiHostAdapter,
  type PiLlmApi,
  type PiLlmStreamOutcome,
} from "./piAgentRuntime.ts";
import {
  AssistantStreamBuilder,
  createAnthropicDecoder,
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

test("Anthropic message events stream thinking, text and tool input", async () => {
  const stream = new AssistantMessageEventStream();
  const decoder = createAnthropicDecoder(
    new AssistantStreamBuilder(stream, { api: "anthropic-messages", provider: "anthropic", model: "claude-test" }),
  );
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 20, output_tokens: 1, cache_read_input_tokens: 4 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "查因果" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "先召回" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "keystave_recall", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"entity":' } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"@W"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "ping" },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } },
    { type: "message_stop" },
  ];
  for (const ev of events) decoder.onData(JSON.stringify(ev));
  decoder.finish();
  const { final } = await drain(stream);
  assert.equal(final.stopReason, "toolUse");
  assert.deepEqual(final.content, [
    { type: "thinking", thinking: "查因果" },
    { type: "text", text: "先召回" },
    { type: "toolCall", id: "toolu_1", name: "keystave_recall", arguments: { entity: "@W" } },
  ]);
  assert.equal(final.usage.input, 20);
  assert.equal(final.usage.output, 9);
  assert.equal(final.usage.cacheRead, 4);
});

test("a non-streamed Anthropic response and a stream error event decode too", async () => {
  const stream = new AssistantMessageEventStream();
  const decoder = createAnthropicDecoder(new AssistantStreamBuilder(stream, TARGET));
  decoder.onJson({ content: [{ type: "text", text: "完成" }], stop_reason: "end_turn", usage: { input_tokens: 2, output_tokens: 1 } });
  decoder.finish();
  assert.deepEqual((await drain(stream)).final.content, [{ type: "text", text: "完成" }]);

  const failing = new AssistantMessageEventStream();
  const failingDecoder = createAnthropicDecoder(new AssistantStreamBuilder(failing, TARGET));
  failingDecoder.onData(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
  failingDecoder.finish();
  const failed = await drain(failing);
  assert.equal(failed.final.errorMessage, "Overloaded");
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
) {
  const runtime = new KeystavePiAgentRuntime({
    relayLlmStream,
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
    executeUpsert: async () => ({ node_id: "n", node_type: "note", file_path: "cases/a.md", markdown_line: "" }),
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

test("agent requests carry the canvas context the user is looking at", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "ok" }), delta({}, "stop")]]);
  const runtime = runtimeWith(relayLlmStream, {
    focused_node_id: "#n-7",
    scrubber_timestamp: "2026-05-01",
    nodes: [
      {
        node_id: "n-7",
        case_id: "a",
        node_type: "decision",
        layer: 3,
        status: "stale",
        event_time: "2026-04-02",
        recorded_at: "2026-04-02",
        invalidated_at: null,
        entities: [],
        branch_id: "main",
        content: "继续追加投资",
        line_number: 3,
      },
    ],
  });
  await runtime.runPrompt("这个决定还成立吗？");
  const prompt: string = requests[0].body.messages[0].content;
  assert.match(prompt, /<keystave_context>[\s\S]*Focused node: #n-7 \[decision, stale, @2026-04-02\] 继续追加投资/);
  assert.match(prompt, /Time slice: 2026-05-01/);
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
  const saves: Array<{ key: string; messages: any[] }> = [];
  const sessionStore: NonNullable<KeystavePiHostAdapter["sessionStore"]> = {
    load: async (projectId, branchId) => structuredClone(files.get(`${projectId}::${branchId}`) ?? []),
    save: async (projectId, branchId, messages) => {
      const key = `${projectId}::${branchId}`;
      files.set(key, structuredClone(messages));
      saves.push({ key, messages: structuredClone(messages) });
    },
  };
  return { files, saves, sessionStore };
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
  assert.equal(last.key, "p::main");
  assert.deepEqual(last.messages.map((m) => m.role), ["user", "assistant"]);
});

test("a restored transcript is replayed under the current system prompt", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "继续" }), delta({}, "stop")]]);
  const store = memoryStore({
    "p::main": [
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
  store.files.set("p::main", [{ role: "user", content: "stale copy" }]);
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
  assert.deepEqual(store.files.get("p::main"), []);
});

test("a prompt sent while the saved transcript is loading waits for it instead of overwriting it", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "好" }), delta({}, "stop")]]);
  const store = memoryStore({ "p::main": [{ role: "user", content: "保存过的问题" }] });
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
  assert.match(JSON.stringify(store.files.get("p::main")), /保存过的问题[\s\S]*新问题/);
});
