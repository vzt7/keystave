// System tray and lightweight-mode UI sync and interactions.
import type { SystemTrayStatusSnapshot } from "../../types.ts";
import { syncCanvasViewRuntimeMode } from "../canvasView/viewHost.ts";
import { writeClipboardText } from "../core/clipboard.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, callIpcResult } from "../core/ipc.ts";
import { requestUndoMutationWithConfirm } from "../core/modals.ts";
import { undoConfirmedMutation } from "../core/undo.ts";
import { isReactOwned } from "../core/islands.ts";
import { wb } from "../core/state.ts";
import { bumpAgentLaunchpadRev } from "../agent/agentStore.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";
import { refreshAllCustomSelects } from "../toolbar/customSelect.ts";
import {
  buildMcpClientSnippet,
  buildMcpSelfCheckRpc,
  isLightweightMcpMode,
  stepSystemTrayRuntimeState,
  summarizeMcpSelfCheck,
} from "./trayModel.ts";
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
  const isLightweight = isLightweightMcpMode(wb.systemTrayUiState);
  const mcpCalls = wb.SNAP.system_tray?.mcp_call_count ?? wb.systemTrayUiState.mcpCallCount;
  const mcpScope = wb.SNAP.system_tray?.mcp_project_scope ?? wb.systemTrayUiState.mcpProjectScope ?? "all";
  const iconStatusMode =
    wb.SNAP.system_tray?.tray_icon_status_mode ?? wb.systemTrayUiState.trayIconStatusMode ?? "none";
  const menuShowStatus =
    wb.SNAP.system_tray?.tray_menu_show_status ?? wb.systemTrayUiState.trayMenuShowStatus ?? false;
  const lastAgent = wb.SNAP.system_tray?.last_mcp_agent ?? wb.systemTrayUiState.lastMcpAgent ?? "mcp-client";
  const lastTool =
    wb.SNAP.system_tray?.last_mcp_tool ?? wb.systemTrayUiState.lastMcpTool ?? "keystave_upsert";
  const stdioCmd = builtinMcpCommand(wb.SNAP.system_tray);
  const httpEndpoint =
    wb.SNAP.system_tray?.builtin_mcp_http_endpoint ?? "http://127.0.0.1:4319/api/mcp";

  const trayWrap = document.getElementById("ks-system-tray-wrap");
  if (trayWrap) {
    trayWrap.setAttribute("data-tray-open", wb.systemTrayUiState.trayMenuOpen ? "true" : "false");
    trayWrap.setAttribute("data-runtime-mode", wb.systemTrayUiState.runtimeMode);
    trayWrap.setAttribute("data-mcp-scope", mcpScope);
    trayWrap.setAttribute("data-tray-badge-mode", iconStatusMode);
    trayWrap.setAttribute("data-tray-show-status", menuShowStatus ? "true" : "false");
  }
  const trayBtn = document.getElementById("ks-system-tray-btn");
  if (trayBtn) {
    trayBtn.classList.toggle("is-lightweight", isLightweight);
    trayBtn.classList.toggle("active", wb.systemTrayUiState.trayMenuOpen);
    trayBtn.setAttribute("aria-expanded", wb.systemTrayUiState.trayMenuOpen ? "true" : "false");
  }
  const trayPopover = document.getElementById("ks-system-tray-popover");
  if (trayPopover) {
    if (wb.systemTrayUiState.trayMenuOpen && trayBtn) {
      const rect = trayBtn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const rightOffset = Math.max(12, window.innerWidth - rect.right);
        const topOffset = Math.max(46, rect.bottom + 7);
        trayPopover.style.top = `${Math.round(topOffset)}px`;
        trayPopover.style.right = `${Math.round(rightOffset)}px`;
      }
    }
    trayPopover.classList.toggle("open", wb.systemTrayUiState.trayMenuOpen);
  }
  const modeLabel = document.getElementById("ks-tray-mode-label");
  if (modeLabel) {
    const key = isLightweight ? "tray.modeLightweight" : "tray.modeWorkbench";
    modeLabel.setAttribute("data-i18n", key);
    modeLabel.textContent = t(key);
  }
  const callPill = document.getElementById("ks-tray-call-pill");
  if (callPill) {
    if (iconStatusMode === "none") {
      callPill.hidden = true;
      callPill.textContent = String(mcpCalls);
    } else if (iconStatusMode === "mode") {
      callPill.hidden = false;
      callPill.textContent = isLightweight ? "MCP" : wb.currentLang === "zh" ? "桌面" : "GUI";
    } else if (iconStatusMode === "stale_nodes") {
      const staleCount = wb.SNAP.overview?.stale_nodes ?? 0;
      callPill.hidden = false;
      callPill.textContent = staleCount > 0 ? `!${staleCount}` : "OK";
    } else if (iconStatusMode === "project") {
      callPill.hidden = false;
      if (mcpScope === "all") {
        callPill.textContent = wb.currentLang === "zh" ? "全部" : "ALL";
      } else {
        const proj = wb.SNAP.projects?.find((p) => p.project_id === mcpScope);
        callPill.textContent = (proj?.name ?? mcpScope).slice(0, 6);
      }
    } else {
      callPill.hidden = false;
      callPill.textContent = String(mcpCalls);
    }
  }
  const trayStatusBlock = document.getElementById("tray-status-block");
  if (trayStatusBlock) {
    trayStatusBlock.hidden = !menuShowStatus;
  }
  const endpointEl = document.getElementById("tray-endpoint-label");
  if (endpointEl) {
    endpointEl.textContent = httpEndpoint;
  }
  const daemonStatusText = document.getElementById("tray-daemon-status-text");
  if (daemonStatusText) {
    const key = isLightweight ? "tray.daemonLightweight" : "tray.daemonActive";
    daemonStatusText.setAttribute("data-i18n", key);
    daemonStatusText.textContent = t(key);
  }
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  if (modeToggleBtn) {
    modeToggleBtn.setAttribute(
      "data-ipc",
      isLightweight ? "wake_workbench_from_tray" : "enter_lightweight_mcp_mode",
    );
    modeToggleBtn.classList.toggle("is-lightweight", isLightweight);
  }
  const modeBtnLabel = document.getElementById("tray-runtime-mode-btn-label");
  if (modeBtnLabel) {
    const key = isLightweight ? "tray.wakeWorkbench" : "tray.switchToLightweight";
    modeBtnLabel.setAttribute("data-i18n", key);
    modeBtnLabel.textContent = t(key);
  }
  const modeBtnSub = document.getElementById("tray-runtime-mode-btn-sub");
  if (modeBtnSub) {
    const key = isLightweight ? "tray.wakeWorkbenchSub" : "tray.switchToLightweightSub";
    modeBtnSub.setAttribute("data-i18n", key);
    modeBtnSub.textContent = t(key);
  }

  const scopeOptionsHtml = wb.SNAP.projects
    ? [
        `<option value="all" ${mcpScope === "all" ? "selected" : ""} data-i18n="tray.scopeAll">${escapeHtml(t("tray.scopeAll"))}</option>`,
        ...wb.SNAP.projects.map(
          (p) =>
            `<option value="${escapeHtml(p.project_id)}" ${p.project_id === mcpScope ? "selected" : ""}>${escapeHtml(p.name)} (${p.case_count})</option>`,
        ),
      ].join("")
    : "";

  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  if (trayProjSelect && scopeOptionsHtml) {
    trayProjSelect.innerHTML = scopeOptionsHtml;
  }
  if (wb.SNAP.projects) {
    refreshAllCustomSelects();
  }
  bumpTraySettingsRevision();

  const metricActive = document.getElementById("tray-metric-active");
  if (metricActive) metricActive.textContent = String(wb.SNAP.overview?.active_nodes ?? 0);
  const metricStale = document.getElementById("tray-metric-stale");
  if (metricStale) metricStale.textContent = String(wb.SNAP.overview?.stale_nodes ?? 0);
  const metricFalsified = document.getElementById("tray-metric-falsified");
  if (metricFalsified) metricFalsified.textContent = String(wb.SNAP.overview?.falsified_nodes ?? 0);
  const metricCalls = document.getElementById("tray-metric-mcp-calls");
  if (metricCalls) metricCalls.textContent = String(mcpCalls);

  const lastCallCode = document.getElementById("tray-last-mcp-call-code");
  if (lastCallCode) {
    lastCallCode.textContent = `${lastAgent} / ${lastTool}`;
  }

  const lwHud = document.getElementById("ks-lightweight-mcp-hud");
  if (lwHud) {
    lwHud.hidden = !isLightweight;
    if (!isReactOwned(lwHud)) {
      const lwStdioCode = document.getElementById("lightweight-mcp-stdio-code");
      if (lwStdioCode) {
        lwStdioCode.textContent = stdioCmd;
      }
    }
  }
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

export async function wakeWorkbenchFromLightweightHud(): Promise<void> {
  wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
    type: "wake_workbench",
  });
  await callIpc("wake_workbench_from_tray", {});
  syncSystemTrayAndLightweightUi();
  showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
}

// A read-only check (`tools/list`): it proves the built-in server answers without writing
// anything to the vault or signing a write as an external agent.
export async function checkBuiltinMcpConnection(): Promise<void> {
  wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
    type: "record_mcp_call",
    tool: "tools/list",
    agent: "mcp:tray-check",
  });
  const { error, result } = await callIpcResult("dispatch_builtin_mcp_rpc", {
    agent_name: "mcp:tray-check",
    rpc: buildMcpSelfCheckRpc(Date.now()),
  });
  const outcome = summarizeMcpSelfCheck(result, error);
  if (outcome.ok) {
    showToast(t("tray.mcpCheckOkToast").replace("{count}", String(outcome.toolCount)), "MCP OK");
  } else {
    showToast(`${t("tray.mcpCheckFailedToast")}: ${outcome.message}`, "MCP ERROR");
  }
}

export function builtinMcpCommand(tray?: Partial<SystemTrayStatusSnapshot> | null): string {
  return tray?.builtin_mcp_stdio_cmd?.trim() || "keystave mcp";
}

export async function copyBuiltinMcpCommand(): Promise<void> {
  const copied = await writeClipboardText(builtinMcpCommand(wb.SNAP?.system_tray));
  if (copied) showToast(t("agent.copied"), "MCP");
  else showToast(t("copy.retry"), "ERROR");
}

export function undoLastMcpMutation(): void {
  requestUndoMutationWithConfirm({
    onConfirm: async (id) => {
      if (!(await undoConfirmedMutation(id))) return;
      showToast(t("top.undo"), "UNDO");
    },
  });
}

export function initSystemTrayAndLightweightInteractions() {
  const trayWrap = document.getElementById("ks-system-tray-wrap");
  const trayBtn = document.getElementById("ks-system-tray-btn");
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  const trayTestMcpBtn = document.getElementById("tray-test-mcp-btn");
  const trayCopyMcpBtn = document.getElementById("tray-copy-mcp-btn");
  const trayUndoMcpBtn = document.getElementById("tray-undo-mcp-btn");
  const trayOpenSettingsBtn = document.getElementById("tray-open-mcp-settings-btn");

  const lwHud = document.getElementById("ks-lightweight-mcp-hud");
  const lwIsReact = lwHud ? isReactOwned(lwHud) : false;
  const lwWakeBtn = lwIsReact ? null : document.getElementById("lightweight-wake-workbench-btn");
  const lwTestMcpBtn = lwIsReact ? null : document.getElementById("lightweight-test-mcp-btn");
  const lwCopyMcpBtn = lwIsReact ? null : document.getElementById("lightweight-copy-mcp-btn");
  const lwUndoBtn = lwIsReact ? null : document.getElementById("lightweight-undo-btn");

  if (trayBtn) {
    trayBtn.onclick = (ev) => {
      ev.stopPropagation();
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "toggle_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
    };
  }

  const handleToggleRuntimeMode = async () => {
    const isCurrentlyLightweight = isLightweightMcpMode(wb.systemTrayUiState);
    if (isCurrentlyLightweight) {
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "wake_workbench",
      });
      await callIpc("wake_workbench_from_tray", {});
      showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
    } else {
      await enterLightweightMode();
      return;
    }
    syncSystemTrayAndLightweightUi();
  };

  if (modeToggleBtn) {
    modeToggleBtn.onclick = (ev) => {
      ev.stopPropagation();
      void handleToggleRuntimeMode();
    };
  }
  if (lwWakeBtn) {
    lwWakeBtn.onclick = (ev) => {
      ev.stopPropagation();
      void wakeWorkbenchFromLightweightHud();
    };
  }

  const handleSetMcpProjectScope = async (scope: string) => {
    const cleanScope = (scope || "all").trim() || "all";
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "set_mcp_project_scope",
      scope: cleanScope,
    });
    await callIpc("set_mcp_project_scope", { scope: cleanScope });
    syncSystemTrayAndLightweightUi();
    if (cleanScope === "all") {
      showToast(t("tray.scopeAll"), "MCP SCOPE");
    } else {
      const proj = wb.SNAP?.projects.find((p) => p.project_id === cleanScope);
      showToast(proj?.name ?? cleanScope, "MCP PINNED");
    }
  };

  if (trayProjSelect) {
    trayProjSelect.onchange = () => {
      void handleSetMcpProjectScope(trayProjSelect.value);
    };
  }

  if (trayTestMcpBtn) {
    trayTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void checkBuiltinMcpConnection();
    };
  }
  if (lwTestMcpBtn) {
    lwTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void checkBuiltinMcpConnection();
    };
  }

  if (trayCopyMcpBtn) {
    trayCopyMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void copyBuiltinMcpCommand();
    };
  }
  if (lwCopyMcpBtn) {
    lwCopyMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void copyBuiltinMcpCommand();
    };
  }

  if (trayUndoMcpBtn) {
    trayUndoMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      undoLastMcpMutation();
    };
  }
  if (lwUndoBtn) {
    lwUndoBtn.onclick = (ev) => {
      ev.stopPropagation();
      undoLastMcpMutation();
    };
  }

  if (trayOpenSettingsBtn) {
    trayOpenSettingsBtn.onclick = (ev) => {
      ev.stopPropagation();
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "close_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
      openSettingsModalAtTab("mcp");
    };
  }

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

  document.addEventListener("mousedown", (ev) => {
    if (!wb.systemTrayUiState.trayMenuOpen) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (trayWrap?.contains(target) || target.closest("#ks-custom-select-portal")) return;
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "close_tray_menu",
    });
    syncSystemTrayAndLightweightUi();
  });
}
