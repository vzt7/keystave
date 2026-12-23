// System tray runtime-state sync, native tray callbacks, and lightweight background mode transition.
import type { SystemTrayStatusSnapshot } from "../../types.ts";
import { bumpAgentLaunchpadRev } from "../agent/agentStore.ts";
import { syncCanvasViewRuntimeMode } from "../canvasView/viewHost.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, callIpcResult } from "../core/ipc.ts";
import { isReactOwned } from "../core/islands.ts";
import { wb } from "../core/state.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { buildMcpClientSnippet, stepSystemTrayRuntimeState } from "./trayModel.ts";
import { bumpTraySettingsRevision } from "./traySettingsStore.ts";

export function syncMcpConnectionSnippetsDom(
  _snap?: { system_tray?: Partial<SystemTrayStatusSnapshot> | null } | null,
) {
  bumpAgentLaunchpadRev();
  const hijackView = document.getElementById("agent-byok-hijack-view");
  if (hijackView && isReactOwned(hijackView)) return;
  const kinds = ["prompt", "cursor", "dsh", "opencode", "codex", "pi"] as const;
  for (const kind of kinds) {
    const snippet = buildMcpClientSnippet(kind);
    const hijackCode = document.querySelector<HTMLElement>(
      `#agent-byok-hijack-view [data-tool-panel="${kind}"] .ap-hijack-mcp-cmd`,
    );
    if (hijackCode) {
      hijackCode.textContent = snippet;
    }
  }
}

export function syncSystemTrayAndLightweightUi() {
  if (!wb.SNAP) return;
  if (wb.SNAP.system_tray) {
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "sync_from_snapshot",
      tray: wb.SNAP.system_tray,
    });
    syncCanvasViewRuntimeMode();
  }
  bumpTraySettingsRevision();
  syncMcpConnectionSnippetsDom(wb.SNAP);
}

export async function enterLightweightMode(): Promise<boolean> {
  try {
    const { error } = await callIpcResult("enter_lightweight_mcp_mode", {});
    if (error) throw new Error(error);
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "enter_lightweight_mcp",
    });
    syncSystemTrayAndLightweightUi();
    showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
    return true;
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), "ERROR");
    return false;
  }
}

export function initSystemTrayAndLightweightInteractions() {
  // Expose native OS System Tray bridge callbacks so the Rust `tray-icon` host can
  // immediately open the MCP settings tab or trigger a live state refresh when waking
  // or remounting the Desktop Window/WebView shell.
  if (typeof window !== "undefined") {
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord.__ksOpenMcpSettingsFromTray = () => {
      openSettingsModalAtTab("mcp");
    };
    winRecord.__ksSyncStateFromTray = () => {
      void callIpc("snapshot_state", {});
    };
    if (window.location.search.includes("openSettings=mcp")) {
      openSettingsModalAtTab("mcp");
    }
  }
}
