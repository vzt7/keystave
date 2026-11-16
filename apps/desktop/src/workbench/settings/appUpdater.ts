// Desktop in-app updater HUD controller (`app_update_check`, `app_update_install`, `app_restart`).
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { getTauriChannelCtor, getTauriInvoke, isNativeTauriWindow } from "../core/ipc.ts";
import { openSettingsModalAtTab } from "./settingsModal.ts";
import {
  computeUpdateProgressPercent,
  createInitialAppUpdateState,
  formatUpdateByteProgress,
  formatVersionTag,
  sanitizeUpdaterErrorMessage,
  shouldShowRibbonUpdateDot,
  stepAppUpdateState,
  type AppUpdatePhase,
  type AppUpdateUiState,
  type HostAppUpdateStatus,
  type HostUpdateInstallEvent,
} from "./appUpdateModel.ts";

let updateState: AppUpdateUiState = createInitialAppUpdateState();

export function getAppUpdateUiState(): AppUpdateUiState {
  return updateState;
}

export function getAppUpdatePhase(): AppUpdatePhase {
  return updateState.phase;
}

export function syncAppUpdateSettingsDom(): void {
  if (typeof document === "undefined") return;

  const ribbonDot = document.getElementById("ribbon-update-dot");
  if (ribbonDot) {
    const visible = shouldShowRibbonUpdateDot(updateState.phase);
    ribbonDot.hidden = !visible;
    ribbonDot.setAttribute(
      "data-update-tone",
      updateState.phase === "installed" ? "installed" : "available",
    );
  }

  const versionPill = document.getElementById("settings-app-version-pill");
  if (versionPill) {
    versionPill.textContent = formatVersionTag(updateState.currentVersion);
  }

  const statusPill = document.getElementById("settings-update-status-pill");
  if (statusPill) {
    statusPill.setAttribute("data-update-state", updateState.phase);
  }
  const statusText = document.getElementById("settings-update-status-text");
  if (statusText) {
    const targetTag = formatVersionTag(updateState.targetVersion);
    switch (updateState.phase) {
      case "idle":
        statusText.textContent = t("updater.statusIdle");
        break;
      case "checking":
        statusText.textContent = t("updater.statusChecking");
        break;
      case "up_to_date":
        statusText.textContent = t("updater.statusUpToDate");
        break;
      case "available":
        statusText.textContent = tf("updater.statusAvailable", { version: targetTag });
        break;
      case "downloading":
        statusText.textContent = tf("updater.statusDownloading", { version: targetTag });
        break;
      case "installed":
        statusText.textContent = tf("updater.statusInstalled", { version: targetTag });
        break;
      case "error":
        statusText.textContent = t("updater.statusError");
        break;
    }
  }

  const checkBtn = document.getElementById("settings-check-update-btn") as HTMLButtonElement | null;
  const checkBtnLabel = document.getElementById("settings-check-update-label");
  if (checkBtn) {
    const busy = updateState.phase === "checking" || updateState.phase === "downloading";
    checkBtn.disabled = busy;
    checkBtn.hidden = updateState.phase === "installed";
  }
  if (checkBtnLabel) {
    checkBtnLabel.textContent =
      updateState.phase === "checking" ? t("updater.checkingBtn") : t("updater.checkBtn");
  }

  const installBtn = document.getElementById(
    "settings-install-update-btn",
  ) as HTMLButtonElement | null;
  const installBtnLabel = document.getElementById("settings-install-update-label");
  if (installBtn) {
    const canInstall =
      updateState.phase === "available" ||
      (updateState.phase === "error" && Boolean(updateState.targetVersion));
    installBtn.hidden = !canInstall;
    installBtn.disabled = !canInstall;
  }
  if (installBtnLabel) {
    installBtnLabel.textContent =
      updateState.phase === "error" ? t("updater.retryInstallBtn") : t("updater.installBtn");
  }

  const restartBtn = document.getElementById(
    "settings-restart-update-btn",
  ) as HTMLButtonElement | null;
  const restartBtnLabel = document.getElementById("settings-restart-update-label");
  if (restartBtn) {
    restartBtn.hidden = updateState.phase !== "installed";
  }
  if (restartBtnLabel) {
    restartBtnLabel.textContent = t("updater.restartBtn");
  }

  const detailCard = document.getElementById("settings-update-detail-card");
  const showDetail =
    updateState.phase === "available" ||
    updateState.phase === "downloading" ||
    updateState.phase === "installed" ||
    updateState.phase === "error";
  if (detailCard) {
    detailCard.hidden = !showDetail;
  }

  const detailTitle = document.getElementById("settings-update-detail-title");
  if (detailTitle) {
    if (updateState.targetVersion) {
      const targetTag = formatVersionTag(updateState.targetVersion);
      detailTitle.textContent = updateState.pubDate
        ? `Keystave ${targetTag} · ${updateState.pubDate}`
        : `Keystave ${targetTag}`;
    } else {
      detailTitle.textContent = t("updater.checkErrorTitle");
    }
  }

  const progressWrap = document.getElementById("settings-update-progress-wrap");
  const progressFill = document.getElementById("settings-update-progress-fill");
  const progressLabel = document.getElementById("settings-update-progress-label");
  if (progressWrap) {
    progressWrap.hidden = updateState.phase !== "downloading";
  }
  if (progressFill && updateState.phase === "downloading") {
    const pct = computeUpdateProgressPercent(updateState.downloadedBytes, updateState.totalBytes);
    progressFill.style.width = `${pct ?? 28}%`;
    progressFill.setAttribute("data-indeterminate", pct === null ? "true" : "false");
  }
  if (progressLabel && updateState.phase === "downloading") {
    progressLabel.textContent = formatUpdateByteProgress(
      updateState.downloadedBytes,
      updateState.totalBytes,
    );
  }

  const errorMsg = document.getElementById("settings-update-error-msg");
  if (errorMsg) {
    const hasErr = updateState.phase === "error" && Boolean(updateState.errorMessage);
    errorMsg.hidden = !hasErr;
    errorMsg.textContent = hasErr ? (updateState.errorMessage ?? "") : "";
  }

  const notesEl = document.getElementById("settings-update-notes");
  if (notesEl) {
    const hasNotes = Boolean(updateState.notes) && updateState.phase !== "error";
    notesEl.hidden = !hasNotes;
    notesEl.textContent = hasNotes ? (updateState.notes ?? "") : "";
  }
}

export async function hydrateLocalAppVersion(): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) {
    syncAppUpdateSettingsDom();
    return;
  }
  try {
    const raw = (await tauriInvoke("app_update_check", {
      checkRemote: false,
    })) as HostAppUpdateStatus;
    if (raw && typeof raw === "object" && typeof raw.current_version === "string") {
      updateState = stepAppUpdateState(updateState, { type: "hydrate_local", status: raw });
    }
  } catch {
    // Offline local metadata query is non-fatal.
  }
  syncAppUpdateSettingsDom();
}

export async function checkForAppUpdate(options?: { manual?: boolean }): Promise<void> {
  const manual = options?.manual ?? false;
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) {
    if (manual) {
      showToast(t("updater.desktopOnlyToast"), "UPDATE");
    }
    return;
  }
  if (updateState.phase === "checking" || updateState.phase === "downloading") {
    return;
  }

  updateState = stepAppUpdateState(updateState, { type: "start_check" });
  syncAppUpdateSettingsDom();

  try {
    const status = (await tauriInvoke("app_update_check", {
      checkRemote: true,
    })) as HostAppUpdateStatus;
    updateState = stepAppUpdateState(updateState, {
      type: "check_succeeded",
      status,
      manual,
    });
    syncAppUpdateSettingsDom();

    if (status.available && status.version) {
      showToast(
        tf("updater.newVersionToast", { version: formatVersionTag(status.version) }),
        "UPDATE",
      );
    } else if (manual) {
      showToast(
        tf("updater.upToDateToast", { version: formatVersionTag(status.current_version) }),
        "UPDATE",
      );
    }
  } catch (err) {
    const msg = sanitizeUpdaterErrorMessage(err);
    updateState = stepAppUpdateState(updateState, {
      type: "check_failed",
      message: msg,
      manual,
    });
    syncAppUpdateSettingsDom();
    if (manual) {
      showToast(`${t("updater.checkFailedToast")}: ${msg}`, "UPDATE · ERROR");
    }
  }
}

export async function installPendingAppUpdate(): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  const ChannelCtor = getTauriChannelCtor();
  if (!tauriInvoke || !ChannelCtor || !updateState.targetVersion) {
    return;
  }
  if (updateState.phase === "downloading" || updateState.phase === "installed") {
    return;
  }

  updateState = stepAppUpdateState(updateState, { type: "start_install" });
  syncAppUpdateSettingsDom();

  const onEvent = new ChannelCtor<HostUpdateInstallEvent>();
  onEvent.onmessage = (event) => {
    updateState = stepAppUpdateState(updateState, { type: "install_event", event });
    syncAppUpdateSettingsDom();
  };

  try {
    const outcome = (await tauriInvoke("app_update_install", { onEvent })) as {
      version: string;
      restart_required: boolean;
    };
    updateState = stepAppUpdateState(updateState, {
      type: "install_succeeded",
      version: outcome?.version ?? updateState.targetVersion,
    });
    syncAppUpdateSettingsDom();
    showToast(
      tf("updater.installedReadyToast", { version: formatVersionTag(updateState.targetVersion) }),
      "UPDATE · READY",
    );
  } catch (err) {
    const msg = sanitizeUpdaterErrorMessage(err);
    updateState = stepAppUpdateState(updateState, {
      type: "install_failed",
      message: msg,
    });
    syncAppUpdateSettingsDom();
    showToast(`${t("updater.installFailedToast")}: ${msg}`, "UPDATE · ERROR");
  }
}

export async function restartAppForUpdate(): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return;
  await tauriInvoke("app_restart", {});
}

export function openUpdatesSettingsAndCheck(): void {
  openSettingsModalAtTab("workspace");
  document
    .getElementById("settings-app-update-group")
    ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  void checkForAppUpdate({ manual: true });
}

export function wireAppUpdater(): void {
  const checkBtn = document.getElementById("settings-check-update-btn");
  const installBtn = document.getElementById("settings-install-update-btn");
  const restartBtn = document.getElementById("settings-restart-update-btn");

  if (checkBtn) {
    checkBtn.onclick = () => {
      void checkForAppUpdate({ manual: true });
    };
  }
  if (installBtn) {
    installBtn.onclick = () => {
      void installPendingAppUpdate();
    };
  }
  if (restartBtn) {
    restartBtn.onclick = () => {
      void restartAppForUpdate();
    };
  }

  if (typeof window !== "undefined") {
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord.__ksCheckForUpdatesFromTray = () => {
      openUpdatesSettingsAndCheck();
    };

    void hydrateLocalAppVersion();

    if (window.location.search.includes("openSettings=updates")) {
      openUpdatesSettingsAndCheck();
    } else if (isNativeTauriWindow()) {
      setTimeout(() => {
        void checkForAppUpdate({ manual: false });
      }, 4000);
    }
  }
}
