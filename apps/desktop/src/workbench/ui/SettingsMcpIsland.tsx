import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#components/ui/select";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import type { TrayIconStatusMode } from "../../types.ts";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";
import { callIpc, callIpcResult } from "../core/ipc.ts";
import { wb } from "../core/state.ts";
import { closeSettingsModal } from "../settings/settingsModal.ts";
import { syncSystemTrayAndLightweightUi } from "../tray/systemTray.ts";
import { buildMcpClientSnippet, stepSystemTrayRuntimeState } from "../tray/trayModel.ts";
import { bumpTraySettingsRevision, traySettingsStore } from "../tray/traySettingsStore.ts";
import { useHudStore } from "./useHudStore.ts";

interface McpClientRowSpec {
  kind: "prompt" | "claude_code" | "cursor" | "dsh" | "opencode" | "codex" | "pi";
  name?: string;
  shortName?: string;
  nameKey?: string;
  hintKey: string;
  copyLabelKey: string;
}

const MCP_CLIENT_ROWS: readonly McpClientRowSpec[] = [
  {
    kind: "prompt",
    name: "Prompt",
    hintKey: "settings.mcpHintPrompt",
    copyLabelKey: "agent.copyPrompt",
  },
  {
    kind: "claude_code",
    name: "Claude Code",
    hintKey: "settings.mcpHintClaude",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "cursor",
    name: "Cursor",
    hintKey: "settings.mcpHintCursor",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "dsh",
    name: "DSH (DeepSeek Harness)",
    shortName: "DSH",
    hintKey: "settings.mcpHintDsh",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "opencode",
    name: "OpenCode",
    hintKey: "settings.mcpHintOpenCode",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "codex",
    name: "Codex CLI",
    hintKey: "settings.mcpHintCodex",
    copyLabelKey: "agent.copyCmd",
  },
  {
    kind: "pi",
    name: "Pi",
    hintKey: "settings.mcpHintPi",
    copyLabelKey: "agent.copyCmd",
  },
];

const MCP_PERM_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: "read_only", labelKey: "settings.mcpPermReadOnly" },
  { value: "confirm_writes", labelKey: "settings.mcpPermConfirmWrites" },
  { value: "allow_writes", labelKey: "settings.mcpPermAllowWrites" },
];

const TRAY_BADGE_OPTIONS: ReadonlyArray<{ value: TrayIconStatusMode; labelKey: string }> = [
  { value: "none", labelKey: "settings.trayBadgeNone" },
  { value: "mode", labelKey: "settings.trayBadgeMode" },
  { value: "mcp_calls", labelKey: "settings.trayBadgeCalls" },
  { value: "stale_nodes", labelKey: "settings.trayBadgeStale" },
  { value: "project", labelKey: "settings.trayBadgeProject" },
];

export function SettingsMcpIsland({
  inline = false,
  container,
}: {
  inline?: boolean;
  container?: HTMLElement | null;
}) {
  const storeSnap = useHudStore((s) => s.snapshot);
  const hudLang = useHudStore((s) => s.lang);
  useStore(traySettingsStore, (s) => s.revision);
  const [activeClient, setActiveClient] = useState<McpClientRowSpec["kind"]>("prompt");
  const [copiedKind, setCopiedKind] = useState<McpClientRowSpec["kind"] | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mcpTabsRef = useRef<HTMLDivElement | null>(null);
  const snap = storeSnap ?? wb.SNAP;

  useSlidingTabIndicator(
    mcpTabsRef,
    {
      activeSelector: '.ks-mcp-client-tab[aria-selected="true"]',
      axis: "both",
    },
    [activeClient, hudLang],
  );

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const targetEl = inline
    ? null
    : (container ??
      (typeof document !== "undefined" ? document.getElementById("settings-mcp-pane") : null));
  if (!inline && !targetEl) return null;

  const mcpScope =
    snap?.system_tray?.mcp_project_scope ?? wb.systemTrayUiState.mcpProjectScope ?? "all";
  const mcpPermission = snap?.mcp_permission ?? "allow_writes";
  const iconStatusMode =
    snap?.system_tray?.tray_icon_status_mode ?? wb.systemTrayUiState.trayIconStatusMode ?? "none";
  const menuShowStatus =
    snap?.system_tray?.tray_menu_show_status ?? wb.systemTrayUiState.trayMenuShowStatus ?? false;
  const followValue = wb.autoFollowExternalAgent ? "on" : "off";

  const scopeOptions = [
    { value: "all", label: t("tray.scopeAll") },
    ...(snap?.projects ?? []).map((p) => ({
      value: p.project_id,
      label: `${p.name} (${p.case_count})`,
    })),
  ];

  const selectedScopeLabel =
    scopeOptions.find((o) => o.value === mcpScope)?.label ?? t("tray.scopeAll");
  const selectedPermLabel = t(
    MCP_PERM_OPTIONS.find((o) => o.value === mcpPermission)?.labelKey ??
      "settings.mcpPermAllowWrites",
  );
  const selectedBadgeLabel = t(
    TRAY_BADGE_OPTIONS.find((o) => o.value === iconStatusMode)?.labelKey ??
      "settings.trayBadgeNone",
  );
  const selectedMenuStatusLabel = menuShowStatus
    ? t("settings.trayMenuStatusOn")
    : t("settings.trayMenuStatusOff");
  const selectedFollowLabel =
    followValue === "on" ? t("settings.followOn") : t("settings.followOff");

  const handleEnterLightweight = () => {
    closeSettingsModal();
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "enter_lightweight_mcp",
    });
    void callIpc("enter_lightweight_mcp_mode", {}).then(() => {
      syncSystemTrayAndLightweightUi();
      showToast(t("tray.enteredLightweightToast"), "HEADLESS MCP");
    });
  };

  const handleScopeChange = async (next: string) => {
    const cleanScope = (next || "all").trim() || "all";
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "set_mcp_project_scope",
      scope: cleanScope,
    });
    await callIpc("set_mcp_project_scope", { scope: cleanScope });
    syncSystemTrayAndLightweightUi();
    if (cleanScope === "all") {
      showToast(t("tray.scopeAll"), "MCP SCOPE");
    } else {
      const proj = snap?.projects.find((p) => p.project_id === cleanScope);
      showToast(proj?.name ?? cleanScope, "MCP PINNED");
    }
  };

  const handlePermissionChange = async (level: string) => {
    const { error } = await callIpcResult("set_mcp_permission", { level });
    if (error) {
      bumpTraySettingsRevision();
      showToast(error, "MCP");
      return;
    }
    const label = t(
      MCP_PERM_OPTIONS.find((o) => o.value === level)?.labelKey ?? "settings.mcpPermAllowWrites",
    );
    bumpTraySettingsRevision();
    showToast(label, "MCP");
  };

  const handleBadgeModeChange = async (next: string) => {
    const mode = (next || "none") as TrayIconStatusMode;
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "configure_tray_display",
      iconStatusMode: mode,
    });
    await callIpc("configure_system_tray_display", { icon_status_mode: mode });
    syncSystemTrayAndLightweightUi();
  };

  const handleMenuStatusChange = async (next: string) => {
    const showStatus = next === "on";
    wb.systemTrayUiState = stepSystemTrayRuntimeState(wb.systemTrayUiState, {
      type: "configure_tray_display",
      menuShowStatus: showStatus,
    });
    await callIpc("configure_system_tray_display", { menu_show_status: showStatus });
    syncSystemTrayAndLightweightUi();
  };

  const handleFollowChange = (next: string) => {
    wb.autoFollowExternalAgent = next === "on";
    bumpTraySettingsRevision();
  };

  const handleCopyMcp = async (kind: McpClientRowSpec["kind"]) => {
    const snippet = buildMcpClientSnippet(kind);
    try {
      await navigator.clipboard?.writeText(snippet);
    } catch {
      // Clipboard may be unavailable in headless environments
    }
    setCopiedKind(kind);
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedKind((prev) => (prev === kind ? null : prev));
    }, 1400);
    showToast(
      kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied"),
      kind === "prompt" ? "PROMPT" : "MCP",
    );
  };

  const content = (
    <>
      <div className="ks-settings-group" id="settings-tray-config-group">
        <div className="ks-settings-group-title">{t("settings.trayGroupTitle")}</div>

        <div className="ks-settings-row" id="settings-mcp-runtime-strip">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.mcpBuiltinTitle")}</span>
            <span className="ks-settings-desc">{t("settings.mcpBuiltinDesc")}</span>
          </div>
          <button
            type="button"
            className="ks-btn"
            id="settings-enter-lightweight-btn"
            data-ipc="enter_lightweight_mcp_mode"
            onClick={(ev) => {
              ev.stopPropagation();
              handleEnterLightweight();
            }}
          >
            <span>{t("tray.switchToLightweight")}</span>
          </button>
        </div>

        <div className="ks-settings-row">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.mcpScopeLabel")}</span>
          </div>
          <Select
            value={mcpScope}
            onValueChange={(next) => {
              if (typeof next === "string") void handleScopeChange(next);
            }}
          >
            <SelectTrigger
              id="settings-mcp-scope-select"
              data-ipc="set_mcp_project_scope"
              aria-label={t("settings.mcpScopeLabel")}
              className="w-[216px] shrink-0"
            >
              <SelectValue>{() => selectedScopeLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {scopeOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="ks-settings-row">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.mcpPermissionLabel")}</span>
          </div>
          <Select
            value={mcpPermission}
            onValueChange={(next) => {
              if (typeof next === "string") void handlePermissionChange(next);
            }}
          >
            <SelectTrigger
              id="settings-mcp-permission-select"
              aria-label={t("settings.mcpPermissionLabel")}
              className="w-[216px] shrink-0"
            >
              <SelectValue>{() => selectedPermLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {MCP_PERM_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="ks-settings-row">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.followLabel")}</span>
          </div>
          <Select
            value={followValue}
            onValueChange={(next) => {
              if (typeof next === "string") handleFollowChange(next);
            }}
          >
            <SelectTrigger
              id="settings-follow-select"
              aria-label={t("settings.followLabel")}
              className="w-[216px] shrink-0"
            >
              <SelectValue>{() => selectedFollowLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="on">{t("settings.followOn")}</SelectItem>
              <SelectItem value="off">{t("settings.followOff")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="ks-settings-group" id="settings-mcp-connect-group">
        <div className="ks-settings-group-title">{t("settings.mcpSection")}</div>

        <div
          ref={mcpTabsRef}
          className="ks-mcp-client-tabs"
          role="tablist"
          aria-label={t("settings.mcpSection")}
        >
          <span className="ks-tab-slider ks-mcp-client-slider" data-slot="tab-slider" aria-hidden="true" />
          {MCP_CLIENT_ROWS.map((row) => {
            const isSelected = activeClient === row.kind;
            return (
              <button
                key={row.kind}
                type="button"
                role="tab"
                aria-selected={isSelected ? "true" : "false"}
                className={`ks-mcp-client-tab${isSelected ? " active" : ""}`}
                data-mcp-client-tab={row.kind}
                onClick={() => setActiveClient(row.kind)}
              >
                {row.shortName ?? (row.nameKey ? t(row.nameKey) : row.name)}
              </button>
            );
          })}
        </div>

        <div className="ks-mcp-grid">
          {MCP_CLIENT_ROWS.map((row) => {
            const isHidden = activeClient !== row.kind;
            const isCopied = copiedKind === row.kind;
            return (
              <div
                key={row.kind}
                className="ks-mcp-row"
                hidden={isHidden}
                title={t(row.hintKey)}
              >
                <div className="ks-mcp-row-head">
                  <div className="ks-mcp-row-meta">
                    <span className="ks-mcp-name">
                      {row.nameKey ? t(row.nameKey) : row.name}
                    </span>
                    <span className="ks-mcp-hint">{t(row.hintKey)}</span>
                  </div>
                  <span className="ks-mcp-actions">
                    <button
                      type="button"
                      className={`ks-btn ks-settings-ghost-btn${isCopied ? " is-copied" : ""}`}
                      data-copy-mcp={row.kind}
                      onClick={() => {
                        void handleCopyMcp(row.kind);
                      }}
                    >
                      <span>{isCopied ? t("settings.mcpCopied") : t(row.copyLabelKey)}</span>
                    </button>
                  </span>
                </div>
                <code
                  className="ks-mcp-code"
                  onClick={() => {
                    void handleCopyMcp(row.kind);
                  }}
                >
                  {buildMcpClientSnippet(row.kind)}
                </code>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ks-settings-group" id="settings-tray-display-group">
        <div className="ks-settings-group-title">{t("tray.modeWorkbench")}</div>

        <div className="ks-settings-row">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.trayBadgeModeLabel")}</span>
          </div>
          <Select
            value={iconStatusMode}
            onValueChange={(next) => {
              if (typeof next === "string") void handleBadgeModeChange(next);
            }}
          >
            <SelectTrigger
              id="settings-tray-badge-mode-select"
              aria-label={t("settings.trayBadgeModeLabel")}
              className="w-[216px] shrink-0"
            >
              <SelectValue>{() => selectedBadgeLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {TRAY_BADGE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="ks-settings-row">
          <div className="ks-settings-label-col">
            <span className="ks-settings-title">{t("settings.trayMenuStatusLabel")}</span>
          </div>
          <Select
            value={menuShowStatus ? "on" : "off"}
            onValueChange={(next) => {
              if (typeof next === "string") void handleMenuStatusChange(next);
            }}
          >
            <SelectTrigger
              id="settings-tray-menu-status-select"
              aria-label={t("settings.trayMenuStatusLabel")}
              className="w-[216px] shrink-0"
            >
              <SelectValue>{() => selectedMenuStatusLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">{t("settings.trayMenuStatusOff")}</SelectItem>
              <SelectItem value="on">{t("settings.trayMenuStatusOn")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </>
  );

  return inline ? content : createPortal(content, targetEl!);
}
