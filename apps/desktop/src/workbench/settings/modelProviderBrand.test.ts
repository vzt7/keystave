import assert from "node:assert/strict";
import test from "node:test";
import { BRAND_LOGO_SPECS } from "../ui/brandLogos.generated.ts";
import {
  getModelProviderBrandLabel,
  resolveModelProviderBrand,
  type ModelProviderBrandId,
} from "./modelProviderBrand.ts";

test("prioritizes model maker over gateway/proxy baseUrl and provider protocol", () => {
  const cases: Array<[Parameters<typeof resolveModelProviderBrand>[0], ModelProviderBrandId, string]> = [
    [
      {
        model: "anthropic/claude-sonnet-4",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "anthropic",
      "Anthropic",
    ],
    [
      {
        model: "openai/gpt-4.1",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "openai",
      "OpenAI",
    ],
    [
      {
        model: "o4-mini",
        baseUrl: "https://my-proxy.internal/v1",
        provider: "openai-compatible",
      },
      "openai",
      "OpenAI",
    ],
    [
      {
        model: "google/gemini-2.5-pro",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "gemini",
      "Gemini",
    ],
    [
      {
        model: "gemma3:27b",
        baseUrl: "http://127.0.0.1:11434/v1",
        provider: "openai-compatible",
      },
      "gemma",
      "Gemma",
    ],
    [
      {
        model: "qwen2.5:14b",
        baseUrl: "http://127.0.0.1:11434/v1",
        provider: "openai-compatible",
      },
      "qwen",
      "Qwen",
    ],
    [
      {
        model: "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B",
        baseUrl: "https://api.siliconflow.cn/v1",
        provider: "openai-compatible",
      },
      "deepseek",
      "DeepSeek",
    ],
    [
      {
        model: "nvidia/llama-3.1-nemotron-70b-instruct",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "nvidia",
      "NVIDIA",
    ],
    [
      {
        model: "us.anthropic.claude-sonnet-4-20250514-v1:0",
        baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
        provider: "openai-compatible",
      },
      "anthropic",
      "Anthropic",
    ],
    [
      {
        model: "kimi-k2-0711-preview",
        baseUrl: "https://api.moonshot.cn/v1",
        provider: "openai-compatible",
      },
      "kimi",
      "Kimi",
    ],
    [
      {
        model: "z-ai/glm-4.5",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "zhipu",
      "Zhipu",
    ],
    [
      {
        model: "MiniMax-M1",
        baseUrl: "https://api.minimax.chat/v1",
        provider: "openai-compatible",
      },
      "minimax",
      "MiniMax",
    ],
    [
      {
        model: "x-ai/grok-3-mini",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "xai",
      "xAI",
    ],
    [
      {
        model: "codestral-latest",
        baseUrl: "https://api.mistral.ai/v1",
        provider: "openai-compatible",
      },
      "mistral",
      "Mistral",
    ],
    [
      {
        model: "meta-llama/llama-3.3-70b-instruct",
        baseUrl: "https://api.groq.com/openai/v1",
        provider: "openai-compatible",
      },
      "meta",
      "Meta",
    ],
    [
      {
        model: "bytedance/seed-1.6",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "doubao",
      "Doubao",
    ],
    [
      {
        model: "microsoft/phi-4",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openai-compatible",
      },
      "microsoft",
      "Microsoft",
    ],
    [
      {
        model: "openrouter/auto",
        baseUrl: "https://custom-proxy.internal/v1",
        provider: "openai-compatible",
      },
      "openrouter",
      "OpenRouter",
    ],
  ];

  for (const [input, expectedId, expectedLabel] of cases) {
    assert.deepEqual(resolveModelProviderBrand(input), {
      id: expectedId,
      label: expectedLabel,
    });
  }
});

test("falls back to baseUrl host/port, then provider protocol, then null for unknown endpoints", () => {
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "local-model",
      baseUrl: "http://127.0.0.1:1234/v1",
      provider: "openai-compatible",
    }),
    { id: "lmstudio", label: "LM Studio" },
  );
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "my-custom-finetune:latest",
      baseUrl: "http://localhost:11434/v1",
      provider: "openai-compatible",
    }),
    { id: "ollama", label: "Ollama" },
  );
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "custom-route",
      baseUrl: "https://openrouter.ai/api/v1",
      provider: "openai-compatible",
    }),
    { id: "openrouter", label: "OpenRouter" },
  );
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "custom-model",
      baseUrl: "https://api.siliconflow.cn/v1",
      provider: "openai-compatible",
    }),
    { id: "siliconflow", label: "SiliconFlow" },
  );
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "custom-model",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      provider: "openai-compatible",
    }),
    { id: "alibaba", label: "Alibaba Cloud" },
  );
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "custom-model",
      baseUrl: "https://corp-gateway.example/v1",
      provider: "anthropic",
    }),
    { id: "anthropic", label: "Anthropic" },
  );
  assert.deepEqual(
    resolveModelProviderBrand({
      model: "custom-model",
      baseUrl: "https://corp-gateway.example/v1",
      provider: "openai",
    }),
    { id: "openai", label: "OpenAI" },
  );
  // Words starting with `o` must not false-match OpenAI's `o1`/`o3`/`o4` family.
  assert.equal(
    resolveModelProviderBrand({
      model: "orca-mini-3b",
      baseUrl: "https://corp-gateway.example/v1",
      provider: "openai-compatible",
    }),
    null,
  );
});

test("generated brand logo registry contains valid SVG geometry with no title nodes", () => {
  const allIds = Object.keys(BRAND_LOGO_SPECS) as Array<keyof typeof BRAND_LOGO_SPECS>;
  assert.ok(allIds.length >= 60, "registry covers model makers, providers, and MCP clients");
  const checkNoTitle = (nodes: readonly { tag: string; children?: readonly any[] }[]) => {
    for (const n of nodes) {
      assert.notEqual(n.tag.toLowerCase(), "title", "SVG <title> must be stripped so textContent stays empty");
      if (n.children) checkNoTitle(n.children);
    }
  };
  for (const id of allIds) {
    const spec = BRAND_LOGO_SPECS[id];
    assert.ok(spec.viewBox.length > 0, `viewBox missing for ${id}`);
    assert.ok(spec.children.length > 0, `children missing for ${id}`);
    checkNoTitle(spec.children);
  }
  assert.equal(getModelProviderBrandLabel("deepseek"), "DeepSeek");
  assert.equal(getModelProviderBrandLabel("lmstudio"), "LM Studio");
});
