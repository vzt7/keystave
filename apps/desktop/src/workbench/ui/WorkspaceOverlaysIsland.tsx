// React Islands for the two full-stage overlays in `#unified-main-stage`:
// 1. `#ks-lightweight-mcp-hud` (`data-react-island="lightweight-mcp-hud"`)
// 2. `#ks-empty-workspace-overlay` (`data-react-island="empty-workspace-overlay"`)
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { hooks } from "../core/hooks.ts";
import { t } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import { openCreateProjectModal, openRelocateProjectModal } from "../project/createProjectModal.ts";
import {
  checkBuiltinMcpConnection,
  builtinMcpCommand,
  undoLastMcpMutation,
  wakeWorkbenchFromLightweightHud,
} from "../tray/systemTray.ts";
import { isLightweightMcpMode } from "../tray/trayModel.ts";
import { traySettingsStore } from "../tray/traySettingsStore.ts";
import { CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";
import { useHudStore } from "./useHudStore.ts";

function LightweightMcpHudIsland() {
  const storeSnap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const trayRev = useStore(traySettingsStore, (s) => s.revision);
  const snap = storeSnap ?? wb.SNAP;

  const container =
    typeof document !== "undefined" ? document.getElementById("ks-lightweight-mcp-hud") : null;

  const isLightweight =
    trayRev > 0
      ? isLightweightMcpMode(wb.systemTrayUiState)
      : snap?.system_tray?.runtime_mode === "headless_mcp" ||
        isLightweightMcpMode(wb.systemTrayUiState);

  useLayoutEffect(() => {
    if (!container) return;
    container.hidden = !isLightweight;
  }, [container, isLightweight]);

  const stdioCmd = builtinMcpCommand(snap?.system_tray);
  const code = useRef<HTMLElement>(null);
  const { copy, copiedKind, manual } = useCopyFeedback(isLightweight ? stdioCmd : null);
  useLayoutEffect(() => {
    if (manual?.canFocus && code.current) window.getSelection()?.selectAllChildren(code.current);
  }, [manual]);
  if (!container) return null;

  return createPortal(
    <div className="ks-lw-card">
      <div className="ks-lw-head">
        <span className="ks-lw-badge" data-slot="badge">
          <i className="ks-tray-status-dot" data-slot="badge-dot" />
          <span data-i18n="tray.lwBadge">{t("tray.lwBadge")}</span>
        </span>
        <span className="ks-lw-gpu-pill" id="lightweight-gpu-pill" data-i18n="tray.lwGpuSuspended">
          {t("tray.lwGpuSuspended")}
        </span>
      </div>
      <h2 className="ks-lw-title" data-i18n="tray.lwTitle">
        {t("tray.lwTitle")}
      </h2>
      <p className="ks-lw-desc" data-i18n="tray.lwDesc">
        {t("tray.lwDesc")}
      </p>
      <div className="ks-lw-code-box">
        <div className="ks-lw-code-head">
          <span className="ks-lw-code-label" data-i18n="tray.lwStdioLabel">
            {t("tray.lwStdioLabel")}
          </span>
          <button
            type="button"
            className="ks-btn ks-lw-copy-btn"
            id="lightweight-copy-mcp-btn"
            onClick={(ev) => {
              ev.stopPropagation();
              void copy("command", stdioCmd);
            }}
          >
            <CopyFeedback icon copied={copiedKind === "command"} label={t("tray.copyMcpCmd")} />
          </button>
        </div>
        <code ref={code} id="lightweight-mcp-stdio-code">{stdioCmd}</code>
        {manual && <span className="ks-lw-copy-alert" role="alert">{t("copy.failed")}</span>}
      </div>
      <div className="ks-lw-actions">
        <button
          type="button"
          className="ks-modal-submit-btn ks-lw-wake-btn"
          id="lightweight-wake-workbench-btn"
          data-ipc="wake_workbench_from_tray"
          onClick={(ev) => {
            ev.stopPropagation();
            void wakeWorkbenchFromLightweightHud();
          }}
        >
          <span data-i18n="tray.wakeWorkbench">{t("tray.wakeWorkbench")}</span>
        </button>
        <div className="ks-lw-secondary-actions">
          <button
            type="button"
            className="ks-btn"
            id="lightweight-test-mcp-btn"
            data-ipc="dispatch_builtin_mcp_rpc"
            onClick={(ev) => {
              ev.stopPropagation();
              void checkBuiltinMcpConnection();
            }}
          >
            <span data-i18n="tray.testMcpCall">{t("tray.testMcpCall")}</span>
          </button>
          <button
            type="button"
            className="ks-btn"
            id="lightweight-undo-btn"
            data-ipc="undo_last_mutation"
            onClick={(ev) => {
              ev.stopPropagation();
              undoLastMcpMutation();
            }}
          >
            <span data-i18n="tray.undoLastWrite">{t("tray.undoLastWrite")}</span>
          </button>
        </div>
      </div>
    </div>,
    container,
  );
}

function EmptyWorkspaceOverlayIsland() {
  const storeSnap = useHudStore((s) => s.snapshot);
  useHudStore((s) => s.lang);
  const snap = storeSnap ?? wb.SNAP;

  const container =
    typeof document !== "undefined" ? document.getElementById("ks-empty-workspace-overlay") : null;

  const isOpen = snap ? snap.has_active_project === false : false;

  useLayoutEffect(() => {
    if (!container) return;
    container.hidden = !isOpen;
    container.setAttribute("data-open", isOpen ? "true" : "false");
  }, [container, isOpen]);

  if (!container) return null;

  const missingProjs = (snap?.projects ?? []).filter((p) => p.path_missing);

  return createPortal(
    <div className="ks-empty-workspace-card">
      <div className="ks-empty-workspace-head">
        <span className="ks-empty-workspace-badge">
          <i className="ks-empty-workspace-dot" />
          <span data-i18n="emptyWorkspace.badge">{t("emptyWorkspace.badge")}</span>
        </span>
      </div>
      <h2 className="ks-empty-workspace-title" data-i18n="emptyWorkspace.title">
        {t("emptyWorkspace.title")}
      </h2>
      <p className="ks-empty-workspace-desc" data-i18n="emptyWorkspace.desc">
        {t("emptyWorkspace.desc")}
      </p>
      <div className="ks-empty-workspace-actions">
        <button
          type="button"
          className="ks-modal-submit-btn"
          id="empty-workspace-open-btn"
          onClick={() => openCreateProjectModal()}
        >
          <Icon name="folderOpen" />
          <span data-i18n="emptyWorkspace.openFolderBtn">{t("emptyWorkspace.openFolderBtn")}</span>
        </button>
        <button
          type="button"
          className="ks-modal-cancel-btn"
          id="empty-workspace-agent-setup-btn"
          onClick={() =>
            hooks.openFirstRunOnboarding({ resetToFirstStep: true, source: "manual" })
          }
        >
          <Icon name="robot" />
          <span data-i18n="emptyWorkspace.agentSetupBtn">{t("emptyWorkspace.agentSetupBtn")}</span>
        </button>
      </div>
      <div
        className="ks-empty-missing-wrap"
        id="empty-workspace-missing-wrap"
        hidden={missingProjs.length === 0}
      >
        <div className="ks-empty-missing-header" data-i18n="emptyWorkspace.missingHeader">
          {t("emptyWorkspace.missingHeader")}
        </div>
        <div className="ks-empty-missing-list" id="empty-workspace-missing-list">
          {missingProjs.map((p) => (
            <div className="ks-empty-missing-row" key={p.project_id}>
              <div className="ks-empty-missing-info">
                <span className="ks-empty-missing-name">{p.name}</span>
                <span className="ks-empty-missing-path">{p.root_path || ""}</span>
              </div>
              <button
                type="button"
                className="ks-btn"
                data-relocate-proj={p.project_id}
                onClick={() => openRelocateProjectModal(p.project_id)}
              >
                {t("emptyWorkspace.relocateBtn")}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>,
    container,
  );
}

export function WorkspaceOverlaysIsland() {
  return (
    <>
      <LightweightMcpHudIsland />
      <EmptyWorkspaceOverlayIsland />
    </>
  );
}
