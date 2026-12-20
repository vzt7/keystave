// Pure first-run onboarding state, persistence, environment recommendation, and form validation.
import type { PiProviderKind } from "../../piAgentRuntime.ts";
import { getCatalogModelsForProvider } from "../../piAiBrowserShim.ts";
import type { AgentEnvironmentProbe, LangCode, RuntimeSnapshot } from "../core/types.ts";

export const FIRST_RUN_ONBOARDING_STORAGE_KEY = "keystave_first_run_onboarding_v1";

export type FirstRunOnboardingPersistStatus = "completed" | "skipped";

export type OnboardingStep = "mode" | "configure" | "ready";
export type OnboardingAgentTrack = "builtin" | "mcp" | "both";
export type OnboardingConfigureSubtab = "builtin" | "mcp";
export type OnboardingMcpClientId =
  | "prompt"
  | "claude_code"
  | "claude_desktop"
  | "cursor"
  | "codex"
  | "windsurf"
  | "vscode"
  | "antigravity"
  | "gemini_cli"
  | "zed"
  | "trae"
  | "opencode"
  | "kiro"
  | "dsh"
  | "pi";
export type OnboardingPresetId =
  | "ollama"
  | "lmstudio"
  | "deepseek"
  | "openrouter"
  | "openai"
  | "anthropic";

export interface FirstRunOnboardingPersistedRecord {
  status: FirstRunOnboardingPersistStatus;
  updatedAt: number;
  track?: OnboardingAgentTrack;
}

export interface OnboardingPresetSpec {
  id: OnboardingPresetId;
  labelZh: string;
  labelEn: string;
  provider: PiProviderKind;
  baseUrl: string;
  /** Local presets may provide a fallback. Cloud presets resolve this from the bundled catalog. */
  model?: string;
  /** Provider key used by the bundled models.dev catalog, when it differs from the runtime kind. */
  catalogProvider?: string;
  requiresApiKey: boolean;
}

export const ONBOARDING_PROVIDER_PRESETS: readonly OnboardingPresetSpec[] = [
  {
    id: "ollama",
    labelZh: "Ollama 本地",
    labelEn: "Ollama Local",
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:14b",
    catalogProvider: "ollama",
    requiresApiKey: false,
  },
  {
    id: "lmstudio",
    labelZh: "LM Studio 本地",
    labelEn: "LM Studio Local",
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    requiresApiKey: false,
  },
  {
    id: "deepseek",
    labelZh: "DeepSeek",
    labelEn: "DeepSeek",
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    catalogProvider: "deepseek",
    requiresApiKey: true,
  },
  {
    id: "openrouter",
    labelZh: "OpenRouter",
    labelEn: "OpenRouter",
    provider: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    catalogProvider: "openrouter",
    requiresApiKey: true,
  },
  {
    id: "openai",
    labelZh: "OpenAI",
    labelEn: "OpenAI",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    catalogProvider: "openai",
    requiresApiKey: true,
  },
  {
    id: "anthropic",
    labelZh: "Anthropic",
    labelEn: "Anthropic",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    catalogProvider: "anthropic",
    requiresApiKey: true,
  },
];

const ONBOARDING_PRESET_ENV_VARS: Partial<Record<OnboardingPresetId, string>> = {
  deepseek: "DEEPSEEK_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
};

export function resolveOnboardingPresetEnvVar(presetId: OnboardingPresetId): string | null {
  return ONBOARDING_PRESET_ENV_VARS[presetId] ?? null;
}

/**
 * Returns the current bundled provider catalog for an onboarding preset. The package catalog is
 * refreshed with the desktop dependency, so presets do not pin retired vendor model IDs.
 */
export function resolveOnboardingPresetModels(
  preset: Pick<OnboardingPresetSpec, "id" | "provider" | "catalogProvider" | "model">,
): string[] {
  const catalogModels = preset.catalogProvider
    ? getCatalogModelsForProvider(preset.catalogProvider)
        .map((entry) => entry.id.trim())
        .filter(Boolean)
    : [];
  const fallback = preset.model?.trim();
  if (catalogModels.length > 0) return catalogModels;
  return fallback ? [fallback] : [];
}

export function resolveOnboardingPresetModel(
  preset: Pick<OnboardingPresetSpec, "id" | "provider" | "catalogProvider" | "model">,
): string {
  return resolveOnboardingPresetModels(preset)[0] ?? "";
}

export interface OnboardingMcpClientSpec {
  id: OnboardingMcpClientId;
  labelZh: string;
  labelEn: string;
  hintZh: string;
  hintEn: string;
}

export const ONBOARDING_MCP_CLIENTS: readonly OnboardingMcpClientSpec[] = [
  {
    id: "prompt",
    labelZh: "Prompt 自动接入",
    labelEn: "Quick Prompt",
    hintZh: "发给任意 AI Agent，自动完成 MCP 接入",
    hintEn: "Send to any AI Agent to configure Keystave MCP automatically",
  },
  {
    id: "claude_code",
    labelZh: "Claude Code",
    labelEn: "Claude Code",
    hintZh: "终端运行以接入 Claude Code",
    hintEn: "Run in terminal to connect Claude Code",
  },
  {
    id: "claude_desktop",
    labelZh: "Claude Desktop",
    labelEn: "Claude Desktop",
    hintZh: "粘贴到 claude_desktop_config.json",
    hintEn: "Paste into claude_desktop_config.json",
  },
  {
    id: "cursor",
    labelZh: "Cursor",
    labelEn: "Cursor",
    hintZh: "粘贴到 ~/.cursor/mcp.json",
    hintEn: "Paste into ~/.cursor/mcp.json",
  },
  {
    id: "codex",
    labelZh: "Codex",
    labelEn: "Codex",
    hintZh: "启动 Codex 时附加 MCP 参数",
    hintEn: "Pass this flag when launching Codex",
  },
  {
    id: "windsurf",
    labelZh: "Windsurf",
    labelEn: "Windsurf",
    hintZh: "粘贴到 ~/.codeium/windsurf/mcp_config.json",
    hintEn: "Paste into ~/.codeium/windsurf/mcp_config.json",
  },
  {
    id: "vscode",
    labelZh: "VS Code",
    labelEn: "VS Code",
    hintZh: "粘贴到 .vscode/mcp.json 或用户配置",
    hintEn: "Paste into .vscode/mcp.json or user settings",
  },
  {
    id: "antigravity",
    labelZh: "Antigravity",
    labelEn: "Antigravity",
    hintZh: "粘贴到 Antigravity MCP 配置文件",
    hintEn: "Paste into Antigravity mcp_config.json",
  },
  {
    id: "gemini_cli",
    labelZh: "Gemini CLI",
    labelEn: "Gemini CLI",
    hintZh: "终端运行以接入 Gemini CLI",
    hintEn: "Run in terminal to add Keystave to Gemini CLI",
  },
  {
    id: "zed",
    labelZh: "Zed",
    labelEn: "Zed",
    hintZh: "粘贴到 Zed settings.json",
    hintEn: "Paste into Zed settings.json",
  },
  {
    id: "trae",
    labelZh: "Trae",
    labelEn: "Trae",
    hintZh: "粘贴到 Trae MCP 配置文件",
    hintEn: "Paste into Trae MCP config",
  },
  {
    id: "opencode",
    labelZh: "OpenCode",
    labelEn: "OpenCode",
    hintZh: "终端运行以接入 OpenCode",
    hintEn: "Run in terminal to add Keystave to OpenCode",
  },
  {
    id: "kiro",
    labelZh: "Kiro",
    labelEn: "Kiro",
    hintZh: "粘贴到 ~/.kiro/settings/mcp.json",
    hintEn: "Paste into ~/.kiro/settings/mcp.json",
  },
  {
    id: "dsh",
    labelZh: "DSH",
    labelEn: "DSH",
    hintZh: "终端运行以接入 DSH",
    hintEn: "Run in terminal to add Keystave to DSH",
  },
  {
    id: "pi",
    labelZh: "Pi",
    labelEn: "Pi",
    hintZh: "粘贴到 ~/.pi/agent/mcp.json",
    hintEn: "Paste into ~/.pi/agent/mcp.json",
  },
];

const VALID_TRACKS: ReadonlySet<string> = new Set(["builtin", "mcp", "both"]);
const VALID_MCP_CLIENTS: ReadonlySet<string> = new Set(ONBOARDING_MCP_CLIENTS.map((c) => c.id));

/** Reads persisted first-run onboarding status (`completed` or `skipped`); returns `null` when absent or invalid. */
export function readFirstRunOnboardingState(
  storage: Pick<Storage, "getItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : undefined,
): FirstRunOnboardingPersistedRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(FIRST_RUN_ONBOARDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (record.status !== "completed" && record.status !== "skipped") return null;
    const updatedAt = typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
    const track = typeof record.track === "string" && VALID_TRACKS.has(record.track)
      ? (record.track as OnboardingAgentTrack)
      : undefined;
    return track ? { status: record.status, updatedAt, track } : { status: record.status, updatedAt };
  } catch {
    return null;
  }
}

/** Persists first-run onboarding completion/skip marker (never stores secrets or vault data). */
export function writeFirstRunOnboardingState(
  status: FirstRunOnboardingPersistStatus,
  track?: OnboardingAgentTrack,
  storage: Pick<Storage, "setItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : undefined,
): void {
  if (!storage) return;
  const payload: FirstRunOnboardingPersistedRecord = {
    status,
    updatedAt: Date.now(),
    ...(track ? { track } : {}),
  };
  try {
    storage.setItem(FIRST_RUN_ONBOARDING_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Storage quota or privacy mode: ignore cleanly.
  }
}

export interface AutoOpenOnboardingInput {
  snap:
    | (Pick<RuntimeSnapshot, "has_active_project" | "projects" | "system_tray"> & {
        byok?: { byok_configured?: boolean; effective_config?: { enabled?: boolean } };
      })
    | null
    | undefined;
  persisted: FirstRunOnboardingPersistedRecord | null;
  alreadyEvaluated: boolean;
}

/**
 * Returns `true` only on a genuine fresh install: no persisted skip/completion, no active or
 * registered project, BYOK not already configured, no prior MCP calls, and not in headless mode.
 */
export function shouldAutoOpenFirstRunOnboarding(input: AutoOpenOnboardingInput): boolean {
  if (input.alreadyEvaluated || !input.snap || input.persisted !== null) {
    return false;
  }
  if (input.snap.system_tray?.runtime_mode === "headless_mcp") {
    return false;
  }
  const byokConfigured = Boolean(
    input.snap.byok?.byok_configured ?? input.snap.byok?.effective_config?.enabled,
  );
  if (byokConfigured) {
    return false;
  }
  if ((input.snap.system_tray?.mcp_call_count ?? 0) > 0) {
    return false;
  }
  if (input.snap.has_active_project === true || (input.snap.projects?.length ?? 0) > 0) {
    return false;
  }
  return true;
}

/** Picks the recommended setup track based on host-probed local models, env keys, and installed CLIs. */
export function resolveRecommendedOnboardingTrack(
  probe: AgentEnvironmentProbe | null | undefined,
): OnboardingAgentTrack {
  if (!probe) return "builtin";
  const hasLocalRuntime = (probe.local_runtimes ?? []).some(
    (rt) => rt.reachable && Array.isArray(rt.models) && rt.models.length > 0,
  );
  const hasEnvKey = (probe.env_keys ?? []).some((k) => Boolean(k.present));
  const hasBuiltinHint = hasLocalRuntime || hasEnvKey;
  const hasMcpHint = (probe.external_clients ?? []).some((c) => Boolean(c.installed));

  if (hasBuiltinHint && hasMcpHint) return "both";
  if (hasMcpHint) return "mcp";
  return "builtin";
}

/** Prioritizes prompt-based MCP onboarding so any AI agent can configure Keystave automatically. */
export function resolveDefaultOnboardingMcpClient(
  _probe?: AgentEnvironmentProbe | null,
): OnboardingMcpClientId {
  void VALID_MCP_CLIENTS;
  return "prompt";
}

/** Matches loopback HTTP/HTTPS endpoints (`127.0.0.1`, `localhost`, `[::1]`) that may run keyless. */
export function isLoopbackBaseUrl(baseUrl: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseUrl.trim());
}

export interface ValidateOnboardingBuiltinInput {
  provider: PiProviderKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasStoredApiKey?: boolean;
  hasEnvApiKey?: boolean;
  lang: LangCode;
}

/** Validates built-in Agent endpoint fields before calling `configure_byok_provider`. */
export function validateOnboardingBuiltinForm(
  input: ValidateOnboardingBuiltinInput,
): { ok: true } | { ok: false; message: string } {
  const url = input.baseUrl.trim();
  const model = input.model.trim();
  const zh = input.lang === "zh";

  if (!/^https?:\/\/\S+/i.test(url)) {
    return {
      ok: false,
      message: zh
        ? "请填写以 http:// 或 https:// 开头的接口地址"
        : "Enter a Base URL starting with http:// or https://",
    };
  }
  if (!model) {
    return {
      ok: false,
      message: zh ? "请填写默认模型 ID" : "Enter a default model ID",
    };
  }
  const hasKey =
    Boolean(input.apiKey.trim()) ||
    Boolean(input.hasStoredApiKey) ||
    Boolean(input.hasEnvApiKey);
  if (!isLoopbackBaseUrl(url) && !hasKey) {
    return {
      ok: false,
      message: zh
        ? "远程服务商需要填写 API Key（或切换为本机 Ollama / LM Studio、也可以先跳过）"
        : "Remote providers require an API key (or pick local Ollama / LM Studio, or skip for now)",
    };
  }
  return { ok: true };
}

export type ReadyHeroTarget =
  | { kind: "builtin"; id: "builtin" }
  | { kind: "client"; id: OnboardingMcpClientId };

export interface ResolveReadyHeroTargetsInput {
  track: OnboardingAgentTrack;
  copiedMcpClient: OnboardingMcpClientId | null;
  configuredClientIds: readonly string[];
  liveMcpAgent?: string | null;
}

/** Maps a runtime `last_mcp_agent` identifier to a known external MCP client ID. */
export function matchLiveMcpAgentToClientId(
  lastMcpAgent: string | null | undefined,
): OnboardingMcpClientId | null {
  const raw = (lastMcpAgent ?? "").trim().replace(/^mcp:/i, "").toLowerCase();
  if (!raw) return null;
  if (
    raw === "onboarding-check" ||
    raw === "keystave-tray" ||
    raw === "tray" ||
    raw === "mcp-cc"
  ) {
    return null;
  }
  const normalized = raw.replace(/[_\s]+/g, "-");
  if (normalized.includes("claude-code")) return "claude_code";
  if (normalized.includes("claude-desktop") || normalized === "claude") return "claude_desktop";
  if (normalized.includes("cursor")) return "cursor";
  if (normalized.includes("codex")) return "codex";
  if (normalized.includes("windsurf")) return "windsurf";
  if (normalized.includes("vscode") || normalized.includes("vs-code") || normalized === "code") {
    return "vscode";
  }
  if (normalized.includes("antigravity") || normalized === "agy") return "antigravity";
  if (normalized.includes("gemini")) return "gemini_cli";
  if (normalized === "zed" || normalized.includes("zed-")) return "zed";
  if (normalized.includes("trae")) return "trae";
  if (normalized.includes("opencode")) return "opencode";
  if (normalized.includes("kiro")) return "kiro";
  if (normalized === "dsh" || normalized.includes("dsh-")) return "dsh";
  if (normalized === "pi" || normalized === "pi-agent") return "pi";
  return null;
}

/** Collects deduplicated external client IDs verified via real config files or live MCP traffic. */
export function resolveConfiguredMcpClientIds(input: {
  probe?: AgentEnvironmentProbe | null;
  liveMcpAgent?: string | null;
}): OnboardingMcpClientId[] {
  const result: OnboardingMcpClientId[] = [];
  const push = (raw: string | null | undefined) => {
    if (!raw || raw === "prompt") return;
    if (!VALID_MCP_CLIENTS.has(raw as OnboardingMcpClientId)) return;
    const id = raw as OnboardingMcpClientId;
    if (!result.includes(id)) result.push(id);
  };
  for (const cli of input.probe?.external_clients ?? []) {
    if (cli.configured === true) {
      push(cli.id);
    }
  }
  push(matchLiveMcpAgentToClientId(input.liveMcpAgent));
  return result;
}

/** Resolves 1–3 honest right-side ecosystem tiles (only truly connected/configured or explicitly copied). */
export function resolveReadyHeroTargets(
  input: ResolveReadyHeroTargetsInput,
): ReadyHeroTarget[] {
  if (input.track === "builtin") {
    return [{ kind: "builtin", id: "builtin" }];
  }

  const realClients: OnboardingMcpClientId[] = [];
  const pushClient = (raw: string | null | undefined) => {
    if (!raw || raw === "prompt") return;
    if (!VALID_MCP_CLIENTS.has(raw as OnboardingMcpClientId)) return;
    const id = raw as OnboardingMcpClientId;
    if (!realClients.includes(id)) realClients.push(id);
  };

  for (const id of input.configuredClientIds) {
    pushClient(id);
  }
  pushClient(matchLiveMcpAgentToClientId(input.liveMcpAgent));
  if (realClients.length === 0) {
    pushClient(input.copiedMcpClient);
  }

  if (input.track === "both") {
    const mcpSlice: ReadyHeroTarget[] =
      realClients.length > 0
        ? realClients.slice(0, 2).map((id) => ({ kind: "client", id }))
        : [{ kind: "client", id: "prompt" }];
    return [{ kind: "builtin", id: "builtin" }, ...mcpSlice];
  }

  if (realClients.length > 0) {
    return realClients.slice(0, 3).map((id) => ({ kind: "client", id }));
  }
  return [{ kind: "client", id: "prompt" }];
}
