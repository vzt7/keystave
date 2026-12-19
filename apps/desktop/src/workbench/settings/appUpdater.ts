// Desktop in-app updater pure `.ts` state store & controller (`app_update_check`, `app_update_install`, `app_restart`).
// Settings markup & button handlers live in `workbench/ui/SettingsAppUpdateIsland.tsx`.
import { createStore } from "zustand/vanilla";
import { showToast } from "../core/dom.ts";
import { t, tf } from "../core/i18n.ts";
import { getTauriChannelCtor, getTauriInvoke, isNativeTauriWindow } from "../core/ipc.ts";
import {
  createInitialAppUpdateState,
  formatVersionTag,
  sanitizeUpdaterErrorMessage,
  shouldShowRibbonUpdateDot,
  stepAppUpdateState,
  type AppUpdatePhase,
  type AppUpdateUiState,
  type HostAppUpdateStatus,
  type HostUpdateInstallEvent,
} from "./appUpdateModel.ts";
import { openSettingsModalAtTab } from "./settingsModal.ts";

export interface AppUpdateStoreState {
  state: AppUpdateUiState;
  setState(next: AppUpdateUiState): void;
  reset(): void;
}

export const appUpdateStore = createStore<AppUpdateStoreState>()((set) => ({
  state: createInitialAppUpdateState(),
  setState: (state) => set({ state }),
  reset: () => set({ state: createInitialAppUpdateState() }),
}));

export function getAppUpdateUiState(): AppUpdateUiState {
  return appUpdateStore.getState().state;
}

export function getAppUpdatePhase(): AppUpdatePhase {
  return appUpdateStore.getState().state.phase;
}

function commitUpdateState(next: AppUpdateUiState): void {
  appUpdateStore.getState().setState(next);
  syncAppUpdateSettingsDom();
}

export function syncAppUpdateSettingsDom(): void {
  if (typeof document === "undefined") return;
  const updateState = getAppUpdateUiState();
  const ribbonDot = document.getElementById("ribbon-update-dot");
  if (ribbonDot) {
    const visible = shouldShowRibbonUpdateDot(updateState.phase);
    ribbonDot.hidden = !visible;
    ribbonDot.setAttribute(
      "data-update-tone",
      updateState.phase === "installed" ? "installed" : "available",
    );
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
      commitUpdateState(stepAppUpdateState(getAppUpdateUiState(), { type: "hydrate_local", status: raw }));
      return;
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
  const current = getAppUpdateUiState();
  if (current.phase === "checking" || current.phase === "downloading") {
    return;
  }

  commitUpdateState(stepAppUpdateState(current, { type: "start_check" }));

  try {
    const status = (await tauriInvoke("app_update_check", {
      checkRemote: true,
    })) as HostAppUpdateStatus;
    commitUpdateState(
      stepAppUpdateState(getAppUpdateUiState(), {
        type: "check_succeeded",
        status,
        manual,
      }),
    );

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
    commitUpdateState(
      stepAppUpdateState(getAppUpdateUiState(), {
        type: "check_failed",
        message: msg,
        manual,
      }),
    );
    if (manual) {
      showToast(`${t("updater.checkFailedToast")}: ${msg}`, "UPDATE ERROR");
    }
  }
}

export async function installPendingAppUpdate(): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  const ChannelCtor = getTauriChannelCtor();
  const current = getAppUpdateUiState();
  if (!tauriInvoke || !ChannelCtor || !current.targetVersion) {
    return;
  }
  if (current.phase === "downloading" || current.phase === "installed") {
    return;
  }

  commitUpdateState(stepAppUpdateState(current, { type: "start_install" }));

  const onEvent = new ChannelCtor<HostUpdateInstallEvent>();
  onEvent.onmessage = (event) => {
    commitUpdateState(stepAppUpdateState(getAppUpdateUiState(), { type: "install_event", event }));
  };

  try {
    const outcome = (await tauriInvoke("app_update_install", { onEvent })) as {
      version: string;
      restart_required: boolean;
    };
    const next = stepAppUpdateState(getAppUpdateUiState(), {
      type: "install_succeeded",
      version: outcome?.version ?? getAppUpdateUiState().targetVersion ?? "",
    });
    commitUpdateState(next);
    showToast(
      tf("updater.installedReadyToast", { version: formatVersionTag(next.targetVersion) }),
      "UPDATE READY",
    );
  } catch (err) {
    const msg = sanitizeUpdaterErrorMessage(err);
    commitUpdateState(
      stepAppUpdateState(getAppUpdateUiState(), {
        type: "install_failed",
        message: msg,
      }),
    );
    showToast(`${t("updater.installFailedToast")}: ${msg}`, "UPDATE ERROR");
  }
}

export async function restartAppForUpdate(): Promise<void> {
  const tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return;
  try {
    await tauriInvoke("app_restart", {});
  } catch (err) {
    // A vetoed restart leaves the installed update ready to retry.
    showToast(sanitizeUpdaterErrorMessage(err), "ERROR");
  }
}

export function openUpdatesSettingsAndCheck(): void {
  openSettingsModalAtTab("about");
  document
    .getElementById("settings-app-update-group")
    ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  void checkForAppUpdate({ manual: true });
}

export function wireAppUpdater(): void {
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
