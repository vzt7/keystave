// System tray and lightweight-mode UI sync and interactions.
import type { SystemTrayStatusSnapshot, TrayIconStatusMode } from "../../types.ts";
import { escapeHtml, showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { setActiveSettingsTab } from "../settings/settingsModal.ts";
import { refreshAllCustomSelects } from "../toolbar/customSelect.ts";
import {
  buildMcpClientSnippet,
  isLightweightMcpMode,
  resolveMcpWorkspaceVaultPath,
  stepSystemTrayRuntimeState,
} from "./trayModel.ts";

export function syncMcpConnectionSnippetsDom(
  snap?: { system_tray?: Partial<SystemTrayStatusSnapshot> | null } | null,
) {
  const vaultPath = resolveMcpWorkspaceVaultPath(snap);
  const kinds = ["prompt", "claude_code", "cursor", "dsh", "opencode", "codex", "pi"] as const;
  for (const kind of kinds) {
    const snippet = buildMcpClientSnippet(kind, vaultPath);
    const hijackCode = document.querySelector<HTMLElement>(
      `#agent-byok-hijack-view [data-tool-panel="${kind}"] .ap-hijack-mcp-cmd`,
    );
    if (hijackCode) {
      hijackCode.textContent = snippet;
    }
    const settingsBtn = document.querySelector<HTMLElement>(
      `#settings-mcp-connect-group [data-copy-mcp="${kind}"]`,
    );
    const settingsCode = settingsBtn
      ?.closest(".ks-mcp-row")
      ?.querySelector<HTMLElement>(".ks-mcp-code");
    if (settingsCode) {
      settingsCode.textContent = snippet;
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
  }
  const isLightweight = isLightweightMcpMode(wb.systemTrayUiState);
  const mcpCalls = wb.SNAP.system_tray?.mcp_call_count ?? wb.systemTrayUiState.mcpCallCount;
  const mcpScope = wb.SNAP.system_tray?.mcp_project_scope ?? wb.systemTrayUiState.mcpProjectScope ?? "all";
  const iconStatusMode =
    wb.SNAP.system_tray?.tray_icon_status_mode ?? wb.systemTrayUiState.trayIconStatusMode ?? "none";
  const menuShowStatus =
    wb.SNAP.system_tray?.tray_menu_show_status ?? wb.systemTrayUiState.trayMenuShowStatus ?? false;
  const lastAgent = wb.SNAP.system_tray?.last_mcp_agent ?? wb.systemTrayUiState.lastMcpAgent ?? "mcp-cc";
  const lastTool =
    wb.SNAP.system_tray?.last_mcp_tool ?? wb.systemTrayUiState.lastMcpTool ?? "keystave_upsert";
  const stdioCmd =
    wb.SNAP.system_tray?.builtin_mcp_stdio_cmd ??
    'keystave-desktop-tauri --mcp --vault "./my-universe"';
  const httpEndpoint =
    wb.SNAP.system_tray?.builtin_mcp_http_endpoint ?? "http://127.0.0.1:4319/api/mcp";

  const ideRoot = document.querySelector<HTMLElement>(".keystave-obsidian-ide");
  if (ideRoot) {
    ideRoot.setAttribute("data-app-runtime-mode", wb.systemTrayUiState.runtimeMode);
    ideRoot.setAttribute("data-system-tray", "builtin-headless-mcp");
  }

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
  const settingsMcpScopeSelect = document.getElementById(
    "settings-mcp-scope-select",
  ) as HTMLSelectElement | null;
  if (settingsMcpScopeSelect && scopeOptionsHtml) {
    settingsMcpScopeSelect.innerHTML = scopeOptionsHtml;
  }
  const settingsTrayBadgeModeSelect = document.getElementById(
    "settings-tray-badge-mode-select",
  ) as HTMLSelectElement | null;
  if (settingsTrayBadgeModeSelect) {
    settingsTrayBadgeModeSelect.value = iconStatusMode;
  }
  const settingsTrayMenuStatusSelect = document.getElementById(
    "settings-tray-menu-status-select",
  ) as HTMLSelectElement | null;
  if (settingsTrayMenuStatusSelect) {
    settingsTrayMenuStatusSelect.value = menuShowStatus ? "on" : "off";
  }
  if (wb.SNAP.projects) {
    refreshAllCustomSelects();
  }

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
    lastCallCode.textContent = `${lastAgent} · ${lastTool}`;
  }

  const lwHud = document.getElementById("ks-lightweight-mcp-hud");
  if (lwHud) {
    lwHud.hidden = !isLightweight;
  }
  const lwStdioCode = document.getElementById("lightweight-mcp-stdio-code");
  if (lwStdioCode) {
    lwStdioCode.textContent = stdioCmd;
  }
  syncMcpConnectionSnippetsDom(wb.SNAP);
}

export function initSystemTrayAndLightweightInteractions() {
  const trayWrap = document.getElementById("ks-system-tray-wrap");
  const trayBtn = document.getElementById("ks-system-tray-btn");
  const modeToggleBtn = document.getElementById("tray-toggle-runtime-mode-btn");
  const trayProjSelect = document.getElementById("tray-project-select") as HTMLSelectElement | null;
  const settingsMcpScopeSelect = document.getElementById(
    "settings-mcp-scope-select",
  ) as HTMLSelectElement | null;
  const settingsTrayBadgeModeSelect = document.getElementById(
    "settings-tray-badge-mode-select",
  ) as HTMLSelectElement | null;
  const settingsTrayMenuStatusSelect = document.getElementById(
    "settings-tray-menu-status-select",
  ) as HTMLSelectElement | null;
  const trayTestMcpBtn = document.getElementById("tray-test-mcp-btn");
  const trayCopyMcpBtn = document.getElementById("tray-copy-mcp-btn");
  const trayUndoMcpBtn = document.getElementById("tray-undo-mcp-btn");
  const trayOpenSettingsBtn = document.getElementById("tray-open-mcp-settings-btn");

  const lwWakeBtn = document.getElementById("lightweight-wake-workbench-btn");
  const lwTestMcpBtn = document.getElementById("lightweight-test-mcp-btn");
  const lwCopyMcpBtn = document.getElementById("lightweight-copy-mcp-btn");
  const lwUndoBtn = document.getElementById("lightweight-undo-btn");
  const settingsEnterLwBtn = document.getElementById("settings-enter-lightweight-btn");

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
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "enter_lightweight_mcp",
      });
      await callIpc("enter_lightweight_mcp_mode", {});
      showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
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
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "wake_workbench",
      });
      void callIpc("wake_workbench_from_tray", {}).then(() => {
        syncSystemTrayAndLightweightUi();
        showToast(t("tray.wokeWorkbenchToast"), "WORKBENCH");
      });
    };
  }
  if (settingsEnterLwBtn) {
    settingsEnterLwBtn.onclick = (ev) => {
      ev.stopPropagation();
      const settingsModal = document.getElementById("ks-settings-modal");
      settingsModal?.classList.remove("open");
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "enter_lightweight_mcp",
      });
      void callIpc("enter_lightweight_mcp_mode", {}).then(() => {
        syncSystemTrayAndLightweightUi();
        showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
      });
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
      showToast(t("tray.scopeAll"), "MCP · SCOPE");
    } else {
      const proj = wb.SNAP?.projects.find((p) => p.project_id === cleanScope);
      showToast(proj?.name ?? cleanScope, "MCP · PINNED");
    }
  };

  if (trayProjSelect) {
    trayProjSelect.onchange = () => {
      void handleSetMcpProjectScope(trayProjSelect.value);
    };
  }
  if (settingsMcpScopeSelect) {
    settingsMcpScopeSelect.onchange = () => {
      void handleSetMcpProjectScope(settingsMcpScopeSelect.value);
    };
  }
  if (settingsTrayBadgeModeSelect) {
    settingsTrayBadgeModeSelect.onchange = async () => {
      const mode = (settingsTrayBadgeModeSelect.value || "none") as TrayIconStatusMode;
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "configure_tray_display",
        iconStatusMode: mode,
      });
      await callIpc("configure_system_tray_display", {
        icon_status_mode: mode,
      });
      syncSystemTrayAndLightweightUi();
    };
  }
  if (settingsTrayMenuStatusSelect) {
    settingsTrayMenuStatusSelect.onchange = async () => {
      const showStatus = settingsTrayMenuStatusSelect.value === "on";
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "configure_tray_display",
        menuShowStatus: showStatus,
      });
      await callIpc("configure_system_tray_display", {
        menu_show_status: showStatus,
      });
      syncSystemTrayAndLightweightUi();
    };
  }

  const executeBuiltinMcpWriteTest = async () => {
    const activeCaseFile =
      wb.SNAP?.vault_files.find((f) => f.kind === "case") ?? wb.SNAP?.vault_files[0];
    const caseId = activeCaseFile?.id ?? "w-supply-crisis";
    const nodeId = `f-tray-${Date.now().toString(36).slice(-4)}`;
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "record_mcp_call",
      tool: "keystave_upsert",
      agent: "mcp:tray-agent",
    });
    await callIpc("dispatch_builtin_mcp_rpc", {
      agent_name: "mcp:tray-agent",
      rpc: {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          // MCP 2026-07-28: every request carries its version and client capabilities.
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "keystave-tray", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
          name: "keystave_upsert",
          arguments: {
            case_id: caseId,
            title: activeCaseFile?.title ?? caseId,
            nodes: [
              {
                id: nodeId,
                node_type: "fact",
                content:
                  wb.currentLang === "zh"
                    ? `由内置 Headless MCP 写入的外部 Agent 事实节点 (${nodeId})`
                    : `External Agent fact written via built-in Headless MCP (${nodeId})`,
                event_time: new Date().toISOString().slice(0, 10),
                entities: ["TrayAgent"],
              },
            ],
            edges: [],
          },
        },
      },
    });
    showToast(t("tray.mcpTestedToast"), "MCP · UPSERT");
  };

  if (trayTestMcpBtn) {
    trayTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void executeBuiltinMcpWriteTest();
    };
  }
  if (lwTestMcpBtn) {
    lwTestMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void executeBuiltinMcpWriteTest();
    };
  }

  const copyBuiltinMcpCommand = async () => {
    const cmd =
      wb.SNAP?.system_tray?.builtin_mcp_stdio_cmd ??
      'keystave-desktop-tauri --mcp --vault "./my-universe"';
    try {
      await navigator.clipboard?.writeText(cmd);
    } catch {
      // Clipboard may be unavailable in headless test environments
    }
    showToast(t("agent.copied"), "MCP");
  };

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

  const undoLastMcpMutation = async () => {
    await callIpc("undo_last_mutation", {});
    showToast(t("top.undo"), "UNDO");
  };

  if (trayUndoMcpBtn) {
    trayUndoMcpBtn.onclick = (ev) => {
      ev.stopPropagation();
      void undoLastMcpMutation();
    };
  }
  if (lwUndoBtn) {
    lwUndoBtn.onclick = (ev) => {
      ev.stopPropagation();
      void undoLastMcpMutation();
    };
  }

  if (trayOpenSettingsBtn) {
    trayOpenSettingsBtn.onclick = (ev) => {
      ev.stopPropagation();
      wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
        type: "close_tray_menu",
      });
      syncSystemTrayAndLightweightUi();
      setActiveSettingsTab("mcp");
      const settingsModal = document.getElementById("ks-settings-modal");
      settingsModal?.classList.add("open");
    };
  }

  // Expose native OS System Tray bridge callbacks so the Rust `tray-icon` host can
  // immediately open the MCP settings tab or trigger a live state refresh when waking
  // or remounting the Desktop Window/WebView shell.
  if (typeof window !== "undefined") {
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord.__ksOpenMcpSettingsFromTray = () => {
      setActiveSettingsTab("mcp");
      document.getElementById("ks-settings-modal")?.classList.add("open");
    };
    winRecord.__ksSyncStateFromTray = () => {
      void callIpc("snapshot_state", {});
    };
    if (window.location.search.includes("openSettings=mcp")) {
      setActiveSettingsTab("mcp");
      document.getElementById("ks-settings-modal")?.classList.add("open");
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
