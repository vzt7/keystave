// Global toast manager shared by React islands and legacy `.ts` HUD modules (#lib/toast).
// Kept in a pure `.ts` module so `node --test` can load `workbench/core/dom.ts` without `.tsx`.
import { Toast as ToastPrimitive, type ToastManagerAddOptions } from "@base-ui/react/toast";

export type ToastTone = "default" | "success" | "warning" | "error" | "info" | "loading";

export interface KeystaveToastData {
  badge?: string;
}

export interface ShowToastOptions {
  /** Reusing an `id` updates an active toast in place and resets its auto-dismiss timer. */
  id?: string;
  type?: ToastTone;
  description?: string;
  timeout?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
}

export const DEFAULT_TOAST_TIMEOUT_MS = 2600;
export const ERROR_TOAST_TIMEOUT_MS = 4200;
export const DEFAULT_TOAST_LIMIT = 3;

export const toastManager = ToastPrimitive.createToastManager<KeystaveToastData>();

let mountedProviderCount = 0;
let pendingBootToasts: Array<ToastManagerAddOptions<KeystaveToastData>> = [];

/** Maps an uppercase HUD badge or explicit `type` to a semantic toast tone. */
export function resolveToastTone(badge?: string, explicitType?: ToastTone): ToastTone {
  if (explicitType) return explicitType;
  const norm = (badge ?? "").trim().toUpperCase();
  if (!norm) return "default";
  if (norm === "ERROR" || norm.endsWith(" ERROR") || norm.endsWith("· ERROR") || norm.includes("FAIL")) {
    return "error";
  }
  if (norm === "WARN" || norm === "WARNING" || norm.endsWith(" WARN") || norm.endsWith("· WARN")) {
    return "warning";
  }
  if (norm === "OK" || norm.endsWith(" OK") || norm.endsWith("· OK") || norm === "PROMOTED" || norm === "SYNC") {
    return "success";
  }
  return "default";
}

/** Builds Base UI `toastManager.add(...)` options from Keystave's `(message, badge, options)` call. */
export function buildToastAddOptions(
  message: string,
  badge = "KEYSTAVE",
  options?: ShowToastOptions,
): ToastManagerAddOptions<KeystaveToastData> {
  const tone = resolveToastTone(badge, options?.type);
  const cleanBadge = badge.trim();
  const defaultTimeout =
    tone === "loading"
      ? 0
      : tone === "error"
        ? ERROR_TOAST_TIMEOUT_MS
        : DEFAULT_TOAST_TIMEOUT_MS;

  return {
    ...(options?.id ? { id: options.id } : {}),
    title: message,
    ...(options?.description ? { description: options.description } : {}),
    type: tone,
    timeout: options?.timeout ?? defaultTimeout,
    priority: tone === "error" ? "high" : "low",
    ...(options?.action
      ? {
          actionProps: {
            children: options.action.label,
            onClick: options.action.onClick,
          },
        }
      : {}),
    data: cleanBadge ? { badge: cleanBadge } : {},
  };
}

/**
 * Queues or dispatches a toast onto `toastManager`.
 * Before `<Toaster />` finishes subscribing on boot, browser calls buffer up to `DEFAULT_TOAST_LIMIT`
 * entries and replay immediately on mount; headless `node --test` runs emit without buffering.
 */
export function dispatchToast(options: ToastManagerAddOptions<KeystaveToastData>): string {
  if (typeof document === "undefined" || mountedProviderCount > 0) {
    return toastManager.add(options);
  }
  const id = options.id ?? `ks-boot-toast-${pendingBootToasts.length + 1}`;
  const withId: ToastManagerAddOptions<KeystaveToastData> = { ...options, id };
  const existingIdx = pendingBootToasts.findIndex((item) => item.id === id);
  if (existingIdx >= 0) {
    pendingBootToasts[existingIdx] = withId;
  } else {
    if (pendingBootToasts.length >= DEFAULT_TOAST_LIMIT) {
      pendingBootToasts.shift();
    }
    pendingBootToasts.push(withId);
  }
  return id;
}

/** Called by `<Toaster />` once `<ToastProvider>`'s effect has subscribed to `toastManager`. */
export function notifyToastProviderMounted(): () => void {
  mountedProviderCount += 1;
  if (pendingBootToasts.length > 0) {
    const queued = pendingBootToasts;
    pendingBootToasts = [];
    for (const item of queued) {
      toastManager.add(item);
    }
  }
  return () => {
    mountedProviderCount = Math.max(0, mountedProviderCount - 1);
    if (mountedProviderCount === 0) {
      pendingBootToasts = [];
    }
  };
}
