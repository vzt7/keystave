// Provider stream decoding for `KeystavePiAgentRuntime`.
//
// The host relay (or a direct keyless `fetch`) hands over one SSE `data:` payload at a time;
// the decoders turn OpenAI chat-completion chunks and Anthropic message events into
// `@earendil-works/pi-ai` assistant events, so `pi-agent-core` sees real incremental
// `text_delta` / `thinking_delta` / `toolcall_delta` updates. A provider that ignores
// `stream: true` answers with one JSON body, which `onJson` decodes through the same builder.
import type { AssistantMessageEventStream } from "../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js";

export interface StreamTarget {
  api: string;
  provider: string;
  model: string;
}

export type StreamStopReason = "stop" | "length" | "toolUse";

export interface ProviderStreamDecoder {
  /** One SSE `data:` payload. */
  onData(data: string): void;
  /** A whole non-streamed response body. */
  onJson(body: unknown): void;
  /** The transport finished; settles the stream unless an error already did. */
  finish(): void;
}

interface UsageCounts {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

const MAX_ERROR_CHARS = 240;

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_ERROR_CHARS ? `${flat.slice(0, MAX_ERROR_CHARS)}…` : flat;
}

function errorText(err: unknown): string {
  if (typeof err === "string") return oneLine(err);
  const e = err as { message?: unknown; error?: unknown } | null;
  if (typeof e?.message === "string") return oneLine(e.message);
  if (e?.error !== undefined) return errorText(e.error);
  return "";
}

/** `HTTP <status>: <provider message>` for a non-2xx provider response. */
export function describeHttpError(status: number, body: unknown): string {
  const detail = errorText(body);
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`;
}

const TRANSIENT_STATUS = /^HTTP (408|409|425|429|500|502|503|504|520|522|524|529)\b/;
const TRANSIENT_TEXT =
  /overload|rate[ _-]?limit|too many requests|temporarily|unavailable|try again|retry shortly|timed out|timeout|connection (?:lost|reset|closed|refused)|unexpected eof|econnreset|socket hang up/i;

/**
 * True for a provider failure worth trying again: a busy or rate-limited server, a gateway error,
 * or a dropped connection. A refused request (bad key, malformed body) is reported at once.
 */
export function isTransientProviderError(message: string): boolean {
  if (/^HTTP 4\d\d\b/.test(message) && !TRANSIENT_STATUS.test(message)) return false;
  return TRANSIENT_STATUS.test(message) || TRANSIENT_TEXT.test(message);
}

/**
 * Builds the partial assistant message and pushes the matching pi-ai events. Like pi-ai's own
 * providers it updates the partial in place, so every `message_update` carries the text so far.
 */
export class AssistantStreamBuilder {
  private readonly stream: AssistantMessageEventStream;
  private readonly message: any;
  private started = false;
  private settled = false;
  /** A failure held back because nothing streamed yet and the caller will retry. */
  private heldFailure: string | null = null;
  private openIndex: number | null = null;
  private readonly toolArgs = new Map<string, { index: number; raw: string }>();
  /**
   * Asked when the request fails before any event reached the stream; `true` holds the failure
   * back (see `takeHeldFailure`) instead of ending the stream, so the request can be sent again.
   */
  retryEarlyFailure?: (errorMessage: string) => boolean;

  constructor(stream: AssistantMessageEventStream, target: StreamTarget) {
    this.stream = stream;
    this.message = {
      role: "assistant",
      content: [],
      api: target.api,
      provider: target.provider,
      model: target.model,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
  }

  appendText(delta: string) {
    if (!delta || this.closed) return;
    const index = this.openBlock("text", () => ({ type: "text", text: "" }));
    this.message.content[index].text += delta;
    this.push({ type: "text_delta", contentIndex: index, delta });
  }

  appendThinking(delta: string) {
    if (!delta || this.closed) return;
    const index = this.openBlock("thinking", () => ({ type: "thinking", thinking: "" }));
    this.message.content[index].thinking += delta;
    this.push({ type: "thinking_delta", contentIndex: index, delta });
  }

  hasToolCall(key: string): boolean {
    return this.toolArgs.has(key);
  }

  startToolCall(key: string, id: string, name: string) {
    if (this.closed || this.toolArgs.has(key)) return;
    this.ensureStarted();
    this.closeOpenBlock();
    const index = this.message.content.length;
    this.message.content.push({ type: "toolCall", id, name, arguments: {} });
    this.toolArgs.set(key, { index, raw: "" });
    this.openIndex = index;
    this.push({ type: "toolcall_start", contentIndex: index });
  }

  nameToolCall(key: string, name: string) {
    const entry = this.toolArgs.get(key);
    if (entry && name && !this.message.content[entry.index].name) {
      this.message.content[entry.index].name = name;
    }
  }

  appendToolArguments(key: string, delta: string) {
    const entry = this.toolArgs.get(key);
    if (!entry || !delta || this.closed) return;
    entry.raw += delta;
    const parsed = parseJsonObject(entry.raw);
    if (parsed) this.message.content[entry.index].arguments = parsed;
    this.push({ type: "toolcall_delta", contentIndex: entry.index, delta });
  }

  setUsage(counts: UsageCounts) {
    const usage = this.message.usage;
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
      const value = counts[key];
      if (typeof value === "number" && Number.isFinite(value)) usage[key] = value;
    }
    usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  }

  finish(reason: StreamStopReason = "stop") {
    if (this.closed) return;
    this.closeOpenBlock();
    if (this.message.content.length === 0) {
      this.fail("The model returned an empty reply.");
      return;
    }
    const hasToolCall = this.message.content.some((b: any) => b.type === "toolCall");
    this.message.stopReason = hasToolCall ? "toolUse" : reason;
    this.settled = true;
    this.stream.push({ type: "done", reason: this.message.stopReason, message: this.message });
    this.stream.end(this.message);
  }

  fail(errorMessage: string, aborted = false) {
    if (this.closed) return;
    if (!aborted && !this.started && this.retryEarlyFailure?.(errorMessage)) {
      this.heldFailure = errorMessage;
      return;
    }
    this.message.stopReason = aborted ? "aborted" : "error";
    this.message.errorMessage = errorMessage;
    this.settled = true;
    this.stream.push({ type: "error", reason: this.message.stopReason, error: this.message });
    this.stream.end(this.message);
  }

  /** The failure held back for a retry, if any; taking it reopens the builder for the next attempt. */
  takeHeldFailure(): string | null {
    const held = this.heldFailure;
    this.heldFailure = null;
    return held;
  }

  private get closed(): boolean {
    return this.settled || this.heldFailure !== null;
  }

  private ensureStarted() {
    if (this.started) return;
    this.started = true;
    this.stream.push({ type: "start", partial: this.message });
  }

  private openBlock(type: "text" | "thinking", create: () => Record<string, unknown>): number {
    this.ensureStarted();
    if (this.openIndex !== null && this.message.content[this.openIndex].type === type) {
      return this.openIndex;
    }
    this.closeOpenBlock();
    const index = this.message.content.length;
    this.message.content.push(create());
    this.openIndex = index;
    this.push({ type: type === "text" ? "text_start" : "thinking_start", contentIndex: index });
    return index;
  }

  private closeOpenBlock() {
    if (this.openIndex === null) return;
    const index = this.openIndex;
    const block = this.message.content[index];
    this.openIndex = null;
    if (block.type === "text") {
      this.push({ type: "text_end", contentIndex: index, content: block.text });
    } else if (block.type === "thinking") {
      this.push({ type: "thinking_end", contentIndex: index, content: block.thinking });
    } else {
      this.push({ type: "toolcall_end", contentIndex: index, toolCall: block });
    }
  }

  private push(event: Record<string, unknown>) {
    if (this.closed) return;
    this.stream.push({ ...event, partial: this.message } as any);
  }
}

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

/**
 * Routes a leading `<think>…</think>` section (DeepSeek R1 / Qwen 3 through Ollama and other
 * OpenAI-compatible servers) to the thinking block, even when the tags arrive split across chunks.
 */
class ThinkTagSplitter {
  private readonly builder: AssistantStreamBuilder;
  private state: "probe" | "think" | "text" = "probe";
  private buffer = "";

  constructor(builder: AssistantStreamBuilder) {
    this.builder = builder;
  }

  push(delta: string) {
    if (this.state === "text") {
      this.builder.appendText(delta);
      return;
    }
    this.buffer += delta;
    if (this.state === "probe") {
      const lead = this.buffer.trimStart();
      if (lead.length < THINK_OPEN.length && THINK_OPEN.startsWith(lead)) return;
      if (!lead.startsWith(THINK_OPEN)) {
        this.state = "text";
        const text = this.buffer;
        this.buffer = "";
        this.builder.appendText(text);
        return;
      }
      this.state = "think";
      this.buffer = lead.slice(THINK_OPEN.length);
    }
    const end = this.buffer.indexOf(THINK_CLOSE);
    if (end >= 0) {
      this.builder.appendThinking(this.buffer.slice(0, end));
      const rest = this.buffer.slice(end + THINK_CLOSE.length).trimStart();
      this.buffer = "";
      this.state = "text";
      this.builder.appendText(rest);
      return;
    }
    // Hold back a possible partial `</think>` at the end of the buffer.
    const safe = this.buffer.length - (THINK_CLOSE.length - 1);
    if (safe > 0) {
      this.builder.appendThinking(this.buffer.slice(0, safe));
      this.buffer = this.buffer.slice(safe);
    }
  }

  flush() {
    const rest = this.buffer;
    this.buffer = "";
    if (this.state === "think") this.builder.appendThinking(rest);
    else if (rest.trim()) this.builder.appendText(rest);
  }
}

const OPENAI_FINISH: Record<string, StreamStopReason> = { length: "length", tool_calls: "toolUse" };

/** OpenAI-compatible `/chat/completions` (OpenAI, DeepSeek, OpenRouter, Ollama, magpie...). */
export function createOpenAiChatDecoder(builder: AssistantStreamBuilder): ProviderStreamDecoder {
  const splitter = new ThinkTagSplitter(builder);
  let reason: StreamStopReason = "stop";

  const applyChunk = (chunk: any) => {
    if (chunk?.error) {
      builder.fail(errorText(chunk.error) || "Provider stream error");
      return;
    }
    if (chunk?.usage) {
      builder.setUsage({ input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens });
    }
    const choice = chunk?.choices?.[0];
    if (!choice) return;
    const d = choice.delta ?? choice.message ?? {};
    const reasoning = d.reasoning_content ?? d.reasoning;
    if (typeof reasoning === "string") builder.appendThinking(reasoning);
    if (typeof d.content === "string") splitter.push(d.content);
    if (Array.isArray(d.tool_calls)) {
      d.tool_calls.forEach((tc: any, position: number) => {
        const key = String(tc.index ?? position);
        const name = typeof tc.function?.name === "string" ? tc.function.name : "";
        if (!builder.hasToolCall(key)) {
          splitter.flush();
          builder.startToolCall(key, tc.id || `call_${Date.now()}_${key}`, name);
        } else {
          builder.nameToolCall(key, name);
        }
        const args = tc.function?.arguments;
        builder.appendToolArguments(key, typeof args === "string" ? args : args ? JSON.stringify(args) : "");
      });
    }
    if (typeof choice.finish_reason === "string") reason = OPENAI_FINISH[choice.finish_reason] ?? "stop";
  };

  return {
    onData(data) {
      if (data.trim() === "[DONE]") return;
      const chunk = parseJsonObject(data);
      if (chunk) applyChunk(chunk);
    },
    onJson(body) {
      applyChunk(body);
    },
    finish() {
      splitter.flush();
      builder.finish(reason);
    },
  };
}

const ANTHROPIC_STOP: Record<string, StreamStopReason> = { max_tokens: "length", tool_use: "toolUse" };

/** Anthropic `/v1/messages` server-sent events. */
export function createAnthropicDecoder(builder: AssistantStreamBuilder): ProviderStreamDecoder {
  let reason: StreamStopReason = "stop";

  const applyUsage = (usage: any) => {
    if (!usage) return;
    builder.setUsage({
      input: usage.input_tokens,
      output: usage.output_tokens,
      cacheRead: usage.cache_read_input_tokens,
      cacheWrite: usage.cache_creation_input_tokens,
    });
  };

  const startBlock = (index: number, block: any) => {
    if (block?.type === "text") builder.appendText(block.text ?? "");
    else if (block?.type === "thinking") builder.appendThinking(block.thinking ?? "");
    else if (block?.type === "tool_use") {
      const key = String(index);
      builder.startToolCall(key, block.id || `toolu_${Date.now()}_${key}`, block.name ?? "");
      if (block.input && Object.keys(block.input).length > 0) {
        builder.appendToolArguments(key, JSON.stringify(block.input));
      }
    }
  };

  const applyEvent = (ev: any) => {
    switch (ev?.type) {
      case "message_start":
        applyUsage(ev.message?.usage);
        break;
      case "content_block_start":
        startBlock(ev.index, ev.content_block);
        break;
      case "content_block_delta": {
        const d = ev.delta ?? {};
        if (d.type === "text_delta") builder.appendText(d.text ?? "");
        else if (d.type === "thinking_delta") builder.appendThinking(d.thinking ?? "");
        else if (d.type === "input_json_delta") builder.appendToolArguments(String(ev.index), d.partial_json ?? "");
        break;
      }
      case "message_delta":
        if (typeof ev.delta?.stop_reason === "string") reason = ANTHROPIC_STOP[ev.delta.stop_reason] ?? "stop";
        applyUsage(ev.usage);
        break;
      case "error":
        builder.fail(errorText(ev.error) || "Anthropic stream error");
        break;
    }
  };

  return {
    onData(data) {
      const ev = parseJsonObject(data);
      if (ev) applyEvent(ev);
    },
    onJson(body) {
      const msg = body as any;
      if (!Array.isArray(msg?.content)) {
        builder.fail(errorText(msg) || "Anthropic returned no content");
        return;
      }
      applyUsage(msg.usage);
      msg.content.forEach((block: any, index: number) => startBlock(index, block));
      if (typeof msg.stop_reason === "string") reason = ANTHROPIC_STOP[msg.stop_reason] ?? "stop";
    },
    finish() {
      builder.finish(reason);
    },
  };
}

/** Incremental `text/event-stream` parser: calls `onData` once per event with its joined `data:` lines. */
export function createSseParser(onData: (data: string) => void): { push(chunk: string): void; end(): void } {
  let buffer = "";
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) return;
    const data = dataLines.join("\n");
    dataLines = [];
    onData(data);
  };
  const readLine = (raw: string) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "") dispatch();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
  };

  return {
    push(chunk) {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        readLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    },
    end() {
      if (buffer) readLine(buffer);
      buffer = "";
      dispatch();
    },
  };
}

/**
 * Streams a keyless request straight from the webview (browser preview / local Ollama only;
 * inside the desktop shell every request goes through the host relay instead).
 */
export async function fetchLlmStream(
  url: string,
  body: unknown,
  onData: (data: string) => void,
  signal: AbortSignal | undefined,
): Promise<{ status: number; body: unknown | null }> {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    signal,
    body: JSON.stringify(body),
  });
  const isSse = (resp.headers.get("content-type") ?? "").includes("text/event-stream");
  if (!resp.ok || !isSse || !resp.body) {
    const text = await resp.text();
    return { status: resp.status, body: parseJsonObject(text) ?? text };
  }
  const parser = createSseParser(onData);
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode());
  parser.end();
  return { status: resp.status, body: null };
}
