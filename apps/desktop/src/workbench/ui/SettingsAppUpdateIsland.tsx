import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { t, tf } from "../core/i18n.ts";
import {
  computeUpdateProgressPercent,
  formatUpdateByteProgress,
  formatVersionTag,
} from "../settings/appUpdateModel.ts";
import {
  appUpdateStore,
  checkForAppUpdate,
  installPendingAppUpdate,
  restartAppForUpdate,
} from "../settings/appUpdater.ts";
import { useHudStore } from "./useHudStore.ts";

export function SettingsAppUpdateIsland({
  inline = false,
  container,
}: {
  inline?: boolean;
  container?: HTMLElement | null;
}) {
  useHudStore((s) => s.lang);
  const updateState = useStore(appUpdateStore, (s) => s.state);

  const targetEl = inline
    ? null
    : (container ??
      (typeof document !== "undefined" ? document.getElementById("settings-app-update-group") : null));
  if (!inline && !targetEl) return null;

  const targetTag = formatVersionTag(updateState.targetVersion);
  let statusText = t("updater.statusIdle");
  switch (updateState.phase) {
    case "checking":
      statusText = t("updater.statusChecking");
      break;
    case "up_to_date":
      statusText = t("updater.statusUpToDate");
      break;
    case "available":
      statusText = tf("updater.statusAvailable", { version: targetTag });
      break;
    case "downloading":
      statusText = tf("updater.statusDownloading", { version: targetTag });
      break;
    case "installed":
      statusText = tf("updater.statusInstalled", { version: targetTag });
      break;
    case "error":
      statusText = t("updater.statusError");
      break;
    case "idle":
    default:
      statusText = t("updater.statusIdle");
      break;
  }

  const isBusy = updateState.phase === "checking" || updateState.phase === "downloading";
  const canInstall =
    updateState.phase === "available" ||
    (updateState.phase === "error" && Boolean(updateState.targetVersion));
  const showDetail =
    updateState.phase === "available" ||
    updateState.phase === "downloading" ||
    updateState.phase === "installed" ||
    updateState.phase === "error";

  const detailTitle = updateState.targetVersion
    ? updateState.pubDate
      ? `Keystave ${targetTag} · ${updateState.pubDate}`
      : `Keystave ${targetTag}`
    : t("updater.checkErrorTitle");

  const pct = computeUpdateProgressPercent(updateState.downloadedBytes, updateState.totalBytes);
  const progressLabel =
    updateState.phase === "downloading"
      ? formatUpdateByteProgress(updateState.downloadedBytes, updateState.totalBytes)
      : "";
  const hasErr = updateState.phase === "error" && Boolean(updateState.errorMessage);
  const hasNotes = Boolean(updateState.notes) && updateState.phase !== "error";

  const content = (
    <>
      <div className="ks-settings-group-title">{t("settings.groupAppUpdate")}</div>
      <div className="ks-settings-row ks-update-row">
        <div className="ks-settings-label-col">
          <div className="ks-update-title-line">
            <span className="ks-settings-title">{t("updater.currentLabel")}</span>
            <code className="ks-update-version-pill" id="settings-app-version-pill">
              {formatVersionTag(updateState.currentVersion)}
            </code>
            <span
              className="ks-update-status-pill"
              id="settings-update-status-pill"
              data-update-state={updateState.phase}
            >
              <span className="ks-update-status-dot" aria-hidden="true" />
              <span id="settings-update-status-text">{statusText}</span>
            </span>
          </div>
          <span className="ks-settings-desc">{t("updater.desc")}</span>
        </div>
        <div className="ks-update-actions">
          <button
            type="button"
            className="ks-btn"
            id="settings-check-update-btn"
            disabled={isBusy}
            hidden={updateState.phase === "installed"}
            onClick={() => {
              void checkForAppUpdate({ manual: true });
            }}
          >
            <span id="settings-check-update-label">
              {updateState.phase === "checking" ? t("updater.checkingBtn") : t("updater.checkBtn")}
            </span>
          </button>
          <button
            type="button"
            className="ks-modal-primary-btn"
            id="settings-install-update-btn"
            hidden={!canInstall}
            disabled={!canInstall}
            onClick={() => {
              void installPendingAppUpdate();
            }}
          >
            <span id="settings-install-update-label">
              {updateState.phase === "error"
                ? t("updater.retryInstallBtn")
                : t("updater.installBtn")}
            </span>
          </button>
          <button
            type="button"
            className="ks-modal-primary-btn"
            id="settings-restart-update-btn"
            hidden={updateState.phase !== "installed"}
            onClick={() => {
              void restartAppForUpdate();
            }}
          >
            <span id="settings-restart-update-label">{t("updater.restartBtn")}</span>
          </button>
        </div>
      </div>

      <div className="ks-update-detail-card" id="settings-update-detail-card" hidden={!showDetail}>
        <div className="ks-update-detail-head">
          <span className="ks-update-detail-title" id="settings-update-detail-title">
            {detailTitle}
          </span>
          <span className="ks-update-progress-label" id="settings-update-progress-label">
            {progressLabel}
          </span>
        </div>
        <div
          className="ks-update-progress-wrap"
          id="settings-update-progress-wrap"
          hidden={updateState.phase !== "downloading"}
        >
          <div className="ks-update-progress-track">
            <div
              className="ks-update-progress-fill"
              id="settings-update-progress-fill"
              data-indeterminate={
                updateState.phase === "downloading" ? (pct === null ? "true" : "false") : undefined
              }
              style={{ width: updateState.phase === "downloading" ? `${pct ?? 28}%` : "0%" }}
            />
          </div>
        </div>
        <div className="ks-update-error-msg" id="settings-update-error-msg" hidden={!hasErr}>
          {hasErr ? (updateState.errorMessage ?? "") : ""}
        </div>
        <pre className="ks-update-notes" id="settings-update-notes" hidden={!hasNotes}>
          {hasNotes ? (updateState.notes ?? "") : ""}
        </pre>
      </div>
    </>
  );

  return inline ? content : createPortal(content, targetEl!);
}
