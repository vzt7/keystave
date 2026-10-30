// System tray / lightweight mode UI state machine (pure).
import type { AppRuntimeMode, SystemTrayStatusSnapshot, TrayIconStatusMode } from "../../types.ts";

export interface SystemTrayRuntimeUiState {
  runtimeMode: AppRuntimeMode;
  trayMenuOpen: boolean;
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
  | { type: "toggle_tray_menu" }
  | { type: "open_tray_menu" }
  | { type: "close_tray_menu" }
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
  activeProjectId = "proj-2025-venture",
): SystemTrayRuntimeUiState {
  const isLightweight = runtimeMode === "headless_mcp";
  return {
    runtimeMode,
    trayMenuOpen: false,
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
    lastMcpAgent: "mcp-cc",
  };
}

export function stepSystemTrayRuntimeState(
  prev: SystemTrayRuntimeUiState,
  action: SystemTrayRuntimeAction,
): SystemTrayRuntimeUiState {
  switch (action.type) {
    case "toggle_tray_menu":
      return { ...prev, trayMenuOpen: !prev.trayMenuOpen };
    case "open_tray_menu":
      return { ...prev, trayMenuOpen: true };
    case "close_tray_menu":
      return { ...prev, trayMenuOpen: false };
    case "enter_lightweight_mcp":
      return {
        ...prev,
        runtimeMode: "headless_mcp",
        desktopShellReleased: true,
        gpuRenderingSuspended: true,
        workbenchWindowVisible: false,
        trayMenuOpen: false,
      };
    case "wake_workbench":
      return {
        ...prev,
        runtimeMode: "workbench",
        desktopShellReleased: false,
        gpuRenderingSuspended: false,
        workbenchWindowVisible: true,
        trayMenuOpen: false,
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

/** Lightweight background MCP mode: the HUD shows `#ks-lightweight-mcp-hud` instead of the workbench. */
export function isLightweightMcpMode(state: SystemTrayRuntimeUiState): boolean {
  return state.runtimeMode === "headless_mcp";
}
