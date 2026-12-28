// Stable model profiles for isolated UI and relay tests. Chromium loads the actual release seed.
import { installEffortCatalog } from "./reasoningEffort.ts";

installEffortCatalog({
  updated_at: 1,
  stale: false,
  effort: {
    openai: { api: null, models: {
      "gpt-5.1": ["none", "low", "medium", "high"],
      "gpt-5.2": ["none", "low", "medium", "high", "xhigh"],
      "gpt-6-luna": ["none", "low", "medium", "high", "xhigh", "max"],
      "o3-mini": ["low", "medium", "high"],
    } },
    "openai-codex": { api: null, models: { "gpt-6-luna": ["low", "medium", "high", "xhigh", "max"] } },
    "opencode-go": { api: "https://opencode.ai/inference/go/openai/v1", models: {
      "deepseek-v4.1-flash": ["low", "high", "max"],
    } },
  },
});
