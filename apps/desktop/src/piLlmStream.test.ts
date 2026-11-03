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

function runtimeWith(relayLlmStream: KeystavePiHostAdapter["relayLlmStream"]) {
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
    }),
    executeUpsert: async () => ({ node_id: "n", node_type: "note", file_path: "cases/a.md", markdown_line: "" }),
  });
  runtime.setEndpointConfig({ provider: "openai", baseUrl: "https://llm.example/v1", modelId: "gpt-test", apiKeySet: true });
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

test("a fresh branch session still sends the system prompt and tools", async () => {
  const { requests, relayLlmStream } = sseResponder([[delta({ content: "ok" }), delta({}, "stop")]]);
  const runtime = runtimeWith(relayLlmStream);
  runtime.syncSessionBranch("another-project", "main");
  await runtime.runPrompt("hi");
  assert.match(requests[0].body.messages[0].content, /Keystave/);
  assert.ok(requests[0].body.tools.length >= 5, "the five Keystave tools stay declared");
});
