// System tray / lightweight mode UI state machine (pure).
import type { AppRuntimeMode, SystemTrayStatusSnapshot, TrayIconStatusMode } from "../../types.ts";

export interface SystemTrayRuntimeUiState {
  runtimeMode: AppRuntimeMode;
  desktopShellReleased: boolean;
  closeToTrayEnabled: boolean;
  gpuRenderingSuspended: boolean;
  workbenchWindowVisible: boolean;
  activeProjectId: string;
  mcpProjectScope: string;
  trayIconStatusMode: TrayIconStatusMode;
  trayMenuShowStatus: boolean;
  mcpCallCount: number;
  lastMcpTool: string | null;
  lastMcpAgent: string | null;
}

export type SystemTrayRuntimeAction =
  | { type: "enter_lightweight_mcp" }
  | { type: "wake_workbench" }
  | { type: "set_close_to_tray"; enabled: boolean }
  | { type: "switch_project"; projectId: string }
  | { type: "set_mcp_project_scope"; scope: string }
  | {
      type: "configure_tray_display";
      iconStatusMode?: TrayIconStatusMode;
      menuShowStatus?: boolean;
    }
  | { type: "record_mcp_call"; tool: string; agent: string }
  | { type: "sync_from_snapshot"; tray: SystemTrayStatusSnapshot };

export function createInitialSystemTrayRuntimeState(
  runtimeMode: AppRuntimeMode = "workbench",
  activeProjectId = "",
): SystemTrayRuntimeUiState {
  const isLightweight = runtimeMode === "headless_mcp";
  return {
    runtimeMode,
    desktopShellReleased: isLightweight,
    closeToTrayEnabled: true,
    gpuRenderingSuspended: isLightweight,
    workbenchWindowVisible: !isLightweight,
    activeProjectId,
    mcpProjectScope: "all",
    trayIconStatusMode: "none",
    trayMenuShowStatus: false,
    mcpCallCount: 1,
    lastMcpTool: "keystave_upsert",
    lastMcpAgent: "mcp-client",
  };
}

export function stepSystemTrayRuntimeState(
  prev: SystemTrayRuntimeUiState,
  action: SystemTrayRuntimeAction,
): SystemTrayRuntimeUiState {
  switch (action.type) {
    case "enter_lightweight_mcp":
      return {
        ...prev,
        runtimeMode: "headless_mcp",
        desktopShellReleased: true,
        gpuRenderingSuspended: true,
        workbenchWindowVisible: false,
      };
    case "wake_workbench":
      return {
        ...prev,
        runtimeMode: "workbench",
        desktopShellReleased: false,
        gpuRenderingSuspended: false,
        workbenchWindowVisible: true,
      };
    case "set_close_to_tray":
      return {
        ...prev,
        closeToTrayEnabled: action.enabled,
      };
    case "switch_project":
      return {
        ...prev,
        activeProjectId: action.projectId,
      };
    case "set_mcp_project_scope": {
      const cleanScope = (action.scope || "all").trim() || "all";
      return {
        ...prev,
        mcpProjectScope: cleanScope,
        activeProjectId: cleanScope === "all" ? prev.activeProjectId : cleanScope,
      };
    }
    case "configure_tray_display":
      return {
        ...prev,
        trayIconStatusMode: action.iconStatusMode ?? prev.trayIconStatusMode,
        trayMenuShowStatus:
          typeof action.menuShowStatus === "boolean"
            ? action.menuShowStatus
            : prev.trayMenuShowStatus,
      };
    case "record_mcp_call":
      return {
        ...prev,
        mcpCallCount: prev.mcpCallCount + 1,
        lastMcpTool: action.tool,
        lastMcpAgent: action.agent,
      };
    case "sync_from_snapshot": {
      const isLw = action.tray.runtime_mode === "headless_mcp";
      return {
        ...prev,
        runtimeMode: action.tray.runtime_mode,
        desktopShellReleased: action.tray.desktop_shell_released ?? isLw,
        closeToTrayEnabled: action.tray.close_to_tray_enabled ?? prev.closeToTrayEnabled,
        gpuRenderingSuspended: action.tray.gpu_rendering_suspended ?? isLw,
        workbenchWindowVisible: action.tray.window_visible ?? !isLw,
        mcpProjectScope: action.tray.mcp_project_scope ?? prev.mcpProjectScope,
        trayIconStatusMode: action.tray.tray_icon_status_mode ?? prev.trayIconStatusMode,
        trayMenuShowStatus:
          typeof action.tray.tray_menu_show_status === "boolean"
            ? action.tray.tray_menu_show_status
            : prev.trayMenuShowStatus,
        mcpCallCount: action.tray.mcp_call_count ?? prev.mcpCallCount,
        lastMcpTool: action.tray.last_mcp_tool ?? prev.lastMcpTool,
        lastMcpAgent: action.tray.last_mcp_agent ?? prev.lastMcpAgent,
      };
    }
  }
}

/** Lightweight background MCP mode: the native host releases the desktop window to the OS tray. */
export function isLightweightMcpMode(state: SystemTrayRuntimeUiState): boolean {
  return state.runtimeMode === "headless_mcp";
}

/**
 * Resolves the top-level workspace Vault path for MCP client configs from the current HUD snapshot.
 * Connecting once to the primary workspace root grants access to all projects hosted under it.
 */
export function resolveMcpWorkspaceVaultPath(
  snap?: { system_tray?: Partial<SystemTrayStatusSnapshot> | null } | null,
): string {
  const explicit = snap?.system_tray?.mcp_vault_path?.trim();
  if (explicit) {
    return explicit;
  }
  const cmd = snap?.system_tray?.builtin_mcp_stdio_cmd?.trim() ?? "";
  const quotedMatch = cmd.match(/--vault\s+"([^"]+)"/);
  if (quotedMatch?.[1]?.trim()) {
    return quotedMatch[1].trim();
  }
  const bareMatch = cmd.match(/--vault\s+(\S+)/);
  if (bareMatch?.[1]?.trim()) {
    return bareMatch[1].trim();
  }
  return "./my-vault";
}

function formatShellVaultArg(vaultPath: string): string {
  const clean = vaultPath.trim() || "./my-vault";
  return /\s/.test(clean) ? `"${clean.replace(/"/g, '\\"')}"` : clean;
}

export type McpClientKind = "prompt" | "cursor" | "dsh" | "opencode" | "codex" | "pi";

export interface McpClientSpec {
  kind: McpClientKind;
  shortName: string;
  name: string;
  launchpadTabLabelKey?: string;
  launchpadPanelTitleKey?: string;
  launchpadHintKey: string;
  launchpadCopyLabelKey: string;
  settingsHintKey: string;
  settingsCopyLabelKey: string;
}

/** Single source of truth for external MCP client tabs shared by Agent Launchpad and Settings → MCP. */
export const MCP_CLIENT_SPECS: readonly McpClientSpec[] = [
  {
    kind: "prompt",
    shortName: "Prompt",
    name: "Prompt",
    launchpadTabLabelKey: "agent.toolPrompt",
    launchpadPanelTitleKey: "agent.toolPromptTitle",
    launchpadHintKey: "agent.toolPromptHint",
    launchpadCopyLabelKey: "agent.copyPrompt",
    settingsHintKey: "settings.mcpHintPrompt",
    settingsCopyLabelKey: "agent.copyPrompt",
  },
  {
    kind: "cursor",
    shortName: "Cursor",
    name: "Cursor",
    launchpadHintKey: "agent.toolCursorHint",
    launchpadCopyLabelKey: "agent.copyCmd",
    settingsHintKey: "settings.mcpHintCursor",
    settingsCopyLabelKey: "agent.copyCmd",
  },
  {
    kind: "dsh",
    shortName: "DSH",
    name: "DSH (DeepSeek Harness)",
    launchpadHintKey: "agent.toolDshHint",
    launchpadCopyLabelKey: "agent.copyCliCmd",
    settingsHintKey: "settings.mcpHintDsh",
    settingsCopyLabelKey: "agent.copyCmd",
  },
  {
    kind: "opencode",
    shortName: "OpenCode",
    name: "OpenCode",
    launchpadHintKey: "agent.toolOpenCodeHint",
    launchpadCopyLabelKey: "agent.copyCliCmd",
    settingsHintKey: "settings.mcpHintOpenCode",
    settingsCopyLabelKey: "agent.copyCmd",
  },
  {
    kind: "codex",
    shortName: "Codex CLI",
    name: "Codex CLI",
    launchpadHintKey: "agent.toolCodexHint",
    launchpadCopyLabelKey: "agent.copyCliCmd",
    settingsHintKey: "settings.mcpHintCodex",
    settingsCopyLabelKey: "agent.copyCmd",
  },
  {
    kind: "pi",
    shortName: "Pi",
    name: "Pi",
    launchpadHintKey: "agent.toolPiHint",
    launchpadCopyLabelKey: "agent.copyCmd",
    settingsHintKey: "settings.mcpHintPi",
    settingsCopyLabelKey: "agent.copyCmd",
  },
];

/**
 * Builds the 1-click MCP integration snippet or prompt for a given client.
 * When `vaultPath` is omitted or empty, emits the zero-flag `keystave mcp` command (which automatically
 * connects to the active Keystave workspace and all its projects); when an explicit `vaultPath` is
 * passed, appends `--vault <path>`.
 */
export function buildMcpClientSnippet(kind: string, vaultPath?: string): string {
  const cleanPath = vaultPath?.trim() ?? "";
  const hasExplicitVault = cleanPath.length > 0;
  const shellSuffix = hasExplicitVault ? ` --vault ${formatShellVaultArg(cleanPath)}` : "";
  switch (kind) {
    case "prompt":
      return hasExplicitVault
        ? `Configure Keystave as a stdio MCP server in your MCP settings (name: "keystave", command: "keystave", args: ["mcp", "--vault", ${JSON.stringify(cleanPath)}]) and confirm once it is set up.`
        : `Configure Keystave as a stdio MCP server in your MCP settings (name: "keystave", command: "keystave", args: ["mcp"]) and confirm once it is set up.`;
    case "cursor":
    case "pi":
    case "windsurf":
    case "antigravity":
    case "trae":
    case "kiro":
      return hasExplicitVault
        ? `{ "mcpServers": { "keystave": { "command": "keystave", "args": ["mcp", "--vault", ${JSON.stringify(cleanPath)}] } } }`
        : `{ "mcpServers": { "keystave": { "command": "keystave", "args": ["mcp"] } } }`;
    case "vscode":
      return hasExplicitVault
        ? `{ "servers": { "keystave": { "type": "stdio", "command": "keystave", "args": ["mcp", "--vault", ${JSON.stringify(cleanPath)}] } } }`
        : `{ "servers": { "keystave": { "type": "stdio", "command": "keystave", "args": ["mcp"] } } }`;
    case "zed":
      return hasExplicitVault
        ? `{ "context_servers": { "keystave": { "command": { "path": "keystave", "args": ["mcp", "--vault", ${JSON.stringify(cleanPath)}] } } } }`
        : `{ "context_servers": { "keystave": { "command": { "path": "keystave", "args": ["mcp"] } } } }`;
    case "gemini_cli":
      return `gemini mcp add keystave keystave mcp${shellSuffix}`;
    case "codex":
      return `codex mcp add keystave -- keystave mcp${shellSuffix}`;
    case "dsh":
      return `dsh mcp add keystave -- keystave mcp${shellSuffix}`;
    case "opencode":
      return `opencode mcp add keystave -- keystave mcp${shellSuffix}`;
    default:
      return hasExplicitVault
        ? `Configure Keystave as a stdio MCP server in your MCP settings (name: "keystave", command: "keystave", args: ["mcp", "--vault", ${JSON.stringify(cleanPath)}]) and confirm once it is set up.`
        : `Configure Keystave as a stdio MCP server in your MCP settings (name: "keystave", command: "keystave", args: ["mcp"]) and confirm once it is set up.`;
  }
}

/** The MCP revision the built-in server speaks; the tray's self-check names it on its request. */
export const MCP_SELF_CHECK_PROTOCOL = "2026-07-28";

/**
 * The read-only `tools/list` request used to verify the built-in MCP server responds without
 * writing anything to the vault.
 */
export function buildMcpSelfCheckRpc(id: number): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/list",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MCP_SELF_CHECK_PROTOCOL,
        "io.modelcontextprotocol/clientInfo": { name: "keystave-tray", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  };
}

export type McpSelfCheckOutcome = { ok: true; toolCount: number } | { ok: false; message: string };

/** Reads the self-check answer: how many tools the server lists, or why the check failed. */
export function summarizeMcpSelfCheck(rpcResponse: unknown, ipcError: string | null): McpSelfCheckOutcome {
  if (ipcError) return { ok: false, message: ipcError };
  const reply = rpcResponse && typeof rpcResponse === "object" ? (rpcResponse as Record<string, unknown>) : null;
  const rpcError = reply?.error as { message?: unknown } | undefined;
  if (rpcError) {
    return { ok: false, message: typeof rpcError.message === "string" ? rpcError.message : "MCP error" };
  }
  const tools = (reply?.result as { tools?: unknown } | undefined)?.tools;
  if (Array.isArray(tools)) return { ok: true, toolCount: tools.length };
  return { ok: false, message: "No answer from the built-in MCP server" };
}
