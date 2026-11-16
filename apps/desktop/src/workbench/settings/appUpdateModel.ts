// Pure state machine and formatters for the desktop in-app updater UI.

export const DEFAULT_RELEASES_LATEST_URL = "https://github.com/vzt7/keystave/releases/latest";

export type AppUpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "installed"
  | "error";

export interface HostAppUpdateStatus {
  current_version: string;
  available: boolean;
  version: string | null;
  pub_date: string | null;
  body: string | null;
  release_url: string;
}

export type HostUpdateInstallEvent =
  | { kind: "progress"; downloaded_bytes: number; total_bytes: number | null }
  | { kind: "downloaded" }
  | { kind: "installed" };

export interface AppUpdateUiState {
  phase: AppUpdatePhase;
  currentVersion: string;
  targetVersion: string | null;
  pubDate: string | null;
  notes: string | null;
  releaseUrl: string;
  downloadedBytes: number;
  totalBytes: number | null;
  errorMessage: string | null;
}

export type AppUpdateAction =
  | { type: "hydrate_local"; status: HostAppUpdateStatus }
  | { type: "start_check" }
  | { type: "check_succeeded"; status: HostAppUpdateStatus; manual: boolean }
  | { type: "check_failed"; message: string; manual: boolean }
  | { type: "start_install" }
  | { type: "install_event"; event: HostUpdateInstallEvent }
  | { type: "install_succeeded"; version: string }
  | { type: "install_failed"; message: string };

export function createInitialAppUpdateState(currentVersion = "0.1.0"): AppUpdateUiState {
  return {
    phase: "idle",
    currentVersion: stripLeadingV(currentVersion) || "0.1.0",
    targetVersion: null,
    pubDate: null,
    notes: null,
    releaseUrl: DEFAULT_RELEASES_LATEST_URL,
    downloadedBytes: 0,
    totalBytes: null,
    errorMessage: null,
  };
}

function stripLeadingV(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/^v/i, "");
}

export function formatVersionTag(raw: string | null | undefined): string {
  const clean = stripLeadingV(raw);
  return clean ? `v${clean}` : "v0.1.0";
}

export function sanitizeUpdaterErrorMessage(raw: unknown): string {
  const text = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : String(raw ?? "");
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (!singleLine) return "Update request failed";
  return singleLine.length > 220 ? `${singleLine.slice(0, 217)}...` : singleLine;
}

export function computeUpdateProgressPercent(
  downloadedBytes: number,
  totalBytes: number | null,
): number | null {
  if (totalBytes === null || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return null;
  }
  const clamped = Math.max(0, Math.min(totalBytes, downloadedBytes));
  return Math.round((clamped / totalBytes) * 100);
}

function formatMegabytes(bytes: number): string {
  const safe = Math.max(0, bytes);
  if (safe < 1024 * 1024) {
    return `${(safe / 1024).toFixed(1)} KB`;
  }
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatUpdateByteProgress(
  downloadedBytes: number,
  totalBytes: number | null,
): string {
  const dl = formatMegabytes(downloadedBytes);
  const pct = computeUpdateProgressPercent(downloadedBytes, totalBytes);
  if (pct === null || totalBytes === null) {
    return dl;
  }
  return `${dl} / ${formatMegabytes(totalBytes)} (${pct}%)`;
}

export function shouldShowRibbonUpdateDot(phase: AppUpdatePhase): boolean {
  return phase === "available" || phase === "downloading" || phase === "installed";
}

export function stepAppUpdateState(
  state: AppUpdateUiState,
  action: AppUpdateAction,
): AppUpdateUiState {
  switch (action.type) {
    case "hydrate_local": {
      const currentVersion = stripLeadingV(action.status.current_version) || state.currentVersion;
      const releaseUrl = action.status.release_url || state.releaseUrl;
      if (state.phase === "downloading" || state.phase === "installed") {
        return { ...state, currentVersion, releaseUrl };
      }
      if (action.status.available && action.status.version) {
        return {
          ...state,
          phase: "available",
          currentVersion,
          targetVersion: stripLeadingV(action.status.version),
          pubDate: action.status.pub_date ?? null,
          notes: action.status.body?.trim() || null,
          releaseUrl,
          errorMessage: null,
        };
      }
      return { ...state, currentVersion, releaseUrl };
    }
    case "start_check": {
      if (state.phase === "downloading" || state.phase === "installed") {
        return state;
      }
      return {
        ...state,
        phase: "checking",
        errorMessage: null,
      };
    }
    case "check_succeeded": {
      const currentVersion = stripLeadingV(action.status.current_version) || state.currentVersion;
      const releaseUrl = action.status.release_url || DEFAULT_RELEASES_LATEST_URL;
      if (action.status.available && action.status.version) {
        return {
          phase: "available",
          currentVersion,
          targetVersion: stripLeadingV(action.status.version),
          pubDate: action.status.pub_date ?? null,
          notes: action.status.body?.trim() || null,
          releaseUrl,
          downloadedBytes: 0,
          totalBytes: null,
          errorMessage: null,
        };
      }
      return {
        phase: action.manual ? "up_to_date" : "idle",
        currentVersion,
        targetVersion: null,
        pubDate: null,
        notes: null,
        releaseUrl,
        downloadedBytes: 0,
        totalBytes: null,
        errorMessage: null,
      };
    }
    case "check_failed": {
      const msg = sanitizeUpdaterErrorMessage(action.message);
      if (!action.manual) {
        return {
          ...state,
          phase: state.targetVersion ? "available" : "idle",
          errorMessage: null,
        };
      }
      return {
        ...state,
        phase: "error",
        errorMessage: msg,
      };
    }
    case "start_install": {
      if (!state.targetVersion || state.phase === "downloading" || state.phase === "installed") {
        return state;
      }
      return {
        ...state,
        phase: "downloading",
        downloadedBytes: 0,
        totalBytes: null,
        errorMessage: null,
      };
    }
    case "install_event": {
      if (action.event.kind === "progress") {
        return {
          ...state,
          phase: "downloading",
          downloadedBytes: Math.max(0, action.event.downloaded_bytes),
          totalBytes: action.event.total_bytes,
        };
      }
      if (action.event.kind === "downloaded") {
        return {
          ...state,
          downloadedBytes: state.totalBytes ?? state.downloadedBytes,
        };
      }
      return {
        ...state,
        phase: "installed",
        downloadedBytes: state.totalBytes ?? state.downloadedBytes,
        errorMessage: null,
      };
    }
    case "install_succeeded": {
      return {
        ...state,
        phase: "installed",
        targetVersion: stripLeadingV(action.version) || state.targetVersion,
        downloadedBytes: state.totalBytes ?? state.downloadedBytes,
        errorMessage: null,
      };
    }
    case "install_failed": {
      return {
        ...state,
        phase: "error",
        errorMessage: sanitizeUpdaterErrorMessage(action.message),
      };
    }
  }
}
