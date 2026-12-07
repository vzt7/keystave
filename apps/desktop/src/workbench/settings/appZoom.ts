// Global application UI zoom (`75%..175%`): pure scale presets, shortcut classification,
// localStorage persistence, native Tauri WebView zoom (`set_app_zoom`) with browser CSS fallback,
// and macOS overlay traffic-light inset compensation.
import { createStore } from "zustand/vanilla";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";
import { refreshCachedCanvasRectNow } from "../canvas/sceneBounds.ts";
import { showToast } from "../core/dom.ts";
import { tf } from "../core/i18n.ts";
import { isNativeTauriWindow, setNativeAppZoom } from "../core/ipc.ts";
import { syncWindowChrome } from "../core/windowChrome.ts";
import { syncCanvasDrawerWidth } from "../drawer/drawerMetrics.ts";

export const APP_ZOOM_STORAGE_KEY = "keystave_app_zoom_v1";
export const APP_ZOOM_DEFAULT = 1.0;
export const APP_ZOOM_MIN = 0.75;
export const APP_ZOOM_MAX = 1.75;

export const APP_ZOOM_PRESETS = [0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.4, 1.5, 1.75] as const;

export type AppZoomShortcutAction = "in" | "out" | "reset";

export interface AppZoomState {
  factor: number;
  setFactor(factor: number): void;
}

export const appZoomStore = createStore<AppZoomState>()((set) => ({
  factor: APP_ZOOM_DEFAULT,
  setFactor: (factor) =>
    set((prev) => (Math.abs(prev.factor - factor) <= 1e-4 ? prev : { factor })),
}));

/** Clamps and rounds any candidate zoom value into `[APP_ZOOM_MIN, APP_ZOOM_MAX]`. */
export function normalizeAppZoomFactor(value: unknown): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(num) || num <= 0) {
    return APP_ZOOM_DEFAULT;
  }
  const clamped = Math.max(APP_ZOOM_MIN, Math.min(APP_ZOOM_MAX, num));
  return Math.round(clamped * 100) / 100;
}

/** Steps one preset up (`"in"`) or down (`"out"`) along `APP_ZOOM_PRESETS`. */
export function resolveNextAppZoomStep(current: number, direction: "in" | "out"): number {
  const safe = normalizeAppZoomFactor(current);
  if (direction === "in") {
    for (const preset of APP_ZOOM_PRESETS) {
      if (preset > safe + 1e-4) return preset;
    }
    return APP_ZOOM_MAX;
  }
  for (let i = APP_ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
    const preset = APP_ZOOM_PRESETS[i]!;
    if (preset < safe - 1e-4) return preset;
  }
  return APP_ZOOM_MIN;
}

export function formatAppZoomPercent(factor: number): string {
  return `${Math.round(normalizeAppZoomFactor(factor) * 100)}%`;
}

/**
 * Computes CSS left padding for macOS overlay titlebar tracks so native window traffic lights
 * (x `18..78pt`, unaffected by WebView pageZoom) never collide with the Keystave wordmark at
 * sub-100% zoom and do not leave an oversized gap at >100% zoom.
 */
export function computeMacOverlayTrafficLightInsets(factor: number): {
  topbarInsetPx: number;
  onboardingInsetPx: number;
} {
  const safe = normalizeAppZoomFactor(factor);
  if (Math.abs(safe - 1.0) <= 1e-4) {
    return { topbarInsetPx: 84, onboardingInsetPx: 84 };
  }
  return {
    topbarInsetPx: Math.max(0, Math.ceil(96 / safe - 12)),
    onboardingInsetPx: Math.max(0, Math.ceil(102 / safe - 18)),
  };
}

/** Classifies `Cmd/Ctrl +`, `Cmd/Ctrl -`, and `Cmd/Ctrl 0` (including numpad and Shift+= `+`). */
export function classifyAppZoomShortcut(ev: {
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  key: string;
  code?: string;
}): AppZoomShortcutAction | null {
  const mod = Boolean(ev.metaKey || ev.ctrlKey);
  if (!mod || ev.altKey) return null;
  if (ev.key === "+" || ev.key === "=" || ev.code === "Equal" || ev.code === "NumpadAdd") {
    return "in";
  }
  if (ev.key === "-" || ev.key === "_" || ev.code === "Minus" || ev.code === "NumpadSubtract") {
    return "out";
  }
  if (!ev.shiftKey && (ev.key === "0" || ev.code === "Digit0" || ev.code === "Numpad0")) {
    return "reset";
  }
  return null;
}

export function getAppZoomFactor(): number {
  return appZoomStore.getState().factor;
}

export function readPersistedAppZoom(): number {
  if (typeof window === "undefined") return APP_ZOOM_DEFAULT;
  try {
    const raw = window.localStorage?.getItem(APP_ZOOM_STORAGE_KEY);
    if (!raw) return APP_ZOOM_DEFAULT;
    return normalizeAppZoomFactor(raw);
  } catch {
    return APP_ZOOM_DEFAULT;
  }
}

function writePersistedAppZoom(factor: number): void {
  if (typeof window === "undefined") return;
  try {
    if (Math.abs(factor - APP_ZOOM_DEFAULT) <= 1e-4) {
      window.localStorage?.removeItem(APP_ZOOM_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(APP_ZOOM_STORAGE_KEY, String(factor));
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function syncAppZoomDomAttributes(factor: number, useCssFallback: boolean): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  const isZoomed = Math.abs(factor - APP_ZOOM_DEFAULT) > 1e-4;
  root.dataset.appZoom = String(Math.round(factor * 100));
  root.dataset.appZoomed = isZoomed ? "true" : "false";

  const { topbarInsetPx, onboardingInsetPx } = computeMacOverlayTrafficLightInsets(factor);
  if (isZoomed) {
    root.style.setProperty("--ks-mac-overlay-inset", `${topbarInsetPx}px`);
    root.style.setProperty("--ks-mac-overlay-onb-inset", `${onboardingInsetPx}px`);
  } else {
    root.style.removeProperty("--ks-mac-overlay-inset");
    root.style.removeProperty("--ks-mac-overlay-onb-inset");
  }

  // Never double-zoom inside Tauri WebView: native `set_app_zoom` owns scaling there.
  if (useCssFallback) {
    if (isZoomed) {
      root.style.setProperty("zoom", String(factor));
    } else {
      root.style.removeProperty("zoom");
    }
  } else {
    root.style.removeProperty("zoom");
  }
}

function refreshLayoutAfterZoomChange(factor: number): void {
  syncWindowChrome(factor);
  if (typeof document !== "undefined") {
    syncCanvasDrawerWidth();
    refreshCachedCanvasRectNow();
    wakeCanvasFrameLoop();
  }
}

let nativeZoomRequestSeq = 0;

export interface ApplyAppZoomOptions {
  persist?: boolean;
  notifyToast?: boolean;
  skipNativeIfDefault?: boolean;
}

/** Applies a new global UI zoom factor, persists it, and syncs native WebView + layout metrics. */
export function applyAppZoom(factor: unknown, options?: ApplyAppZoomOptions): number {
  const next = normalizeAppZoomFactor(factor);
  const persist = options?.persist !== false;
  const isNative = isNativeTauriWindow();

  appZoomStore.getState().setFactor(next);
  if (persist) {
    writePersistedAppZoom(next);
  }
  syncAppZoomDomAttributes(next, !isNative);

  if (isNative) {
    const shouldInvokeNative =
      !(options?.skipNativeIfDefault && Math.abs(next - APP_ZOOM_DEFAULT) <= 1e-4);
    if (shouldInvokeNative) {
      const seq = ++nativeZoomRequestSeq;
      void setNativeAppZoom(next)
        .then((applied) => {
          if (seq !== nativeZoomRequestSeq) return;
          const settled = typeof applied === "number" ? normalizeAppZoomFactor(applied) : next;
          if (Math.abs(settled - next) > 1e-4) {
            appZoomStore.getState().setFactor(settled);
            if (persist) writePersistedAppZoom(settled);
            syncAppZoomDomAttributes(settled, false);
          }
          refreshLayoutAfterZoomChange(settled);
        })
        .catch(() => {
          if (seq !== nativeZoomRequestSeq) return;
          // Graceful fallback if the host rejected native zoom.
          syncAppZoomDomAttributes(next, true);
          refreshLayoutAfterZoomChange(next);
        });
    } else {
      refreshLayoutAfterZoomChange(next);
    }
  } else {
    refreshLayoutAfterZoomChange(next);
  }

  if (options?.notifyToast) {
    showToast(tf("settings.appZoomToast", { pct: formatAppZoomPercent(next) }), "ZOOM");
  }
  return next;
}

export function stepAppZoom(
  direction: "in" | "out",
  options?: { notifyToast?: boolean },
): number {
  const next = resolveNextAppZoomStep(getAppZoomFactor(), direction);
  return applyAppZoom(next, {
    persist: true,
    notifyToast: options?.notifyToast ?? true,
  });
}

export function resetAppZoom(options?: { notifyToast?: boolean }): number {
  return applyAppZoom(APP_ZOOM_DEFAULT, {
    persist: true,
    notifyToast: options?.notifyToast ?? true,
  });
}

export function restorePersistedAppZoom(): number {
  const saved = readPersistedAppZoom();
  return applyAppZoom(saved, {
    persist: false,
    notifyToast: false,
    skipNativeIfDefault: true,
  });
}

export function resetAppZoomForTest(): void {
  nativeZoomRequestSeq += 1;
  appZoomStore.getState().setFactor(APP_ZOOM_DEFAULT);
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem(APP_ZOOM_STORAGE_KEY);
    } catch {
      // Ignore.
    }
  }
  if (typeof document !== "undefined" && document.documentElement) {
    const root = document.documentElement;
    delete root.dataset.appZoom;
    delete root.dataset.appZoomed;
    root.style.removeProperty("--ks-mac-overlay-inset");
    root.style.removeProperty("--ks-mac-overlay-onb-inset");
    root.style.removeProperty("zoom");
  }
}
