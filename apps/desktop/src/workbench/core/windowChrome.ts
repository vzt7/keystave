// Window chrome (`<html data-window-chrome>`): on macOS the host overlays the window title bar on the
// top bar (`desktop_shell.rs`, `TitleBarStyle::Overlay`) and says so before the page runs
// (`window.__KS_WINDOW_CHROME__`), so the top bar's left track clears the traffic lights, except in
// fullscreen, where macOS hides them. The browser build, Windows and Linux keep the system title bar.

export type WindowChrome = "system" | "mac-overlay" | "mac-fullscreen";
export type DesktopOsPlatform = "macos" | "windows" | "linux";

export function resolveDesktopOsPlatform(input?: {
  hostChrome?: unknown;
  platform?: string;
  userAgent?: string;
}): DesktopOsPlatform {
  const hostChrome =
    input?.hostChrome ??
    (typeof window !== "undefined"
      ? (window as { __KS_WINDOW_CHROME__?: unknown }).__KS_WINDOW_CHROME__
      : undefined);
  if (hostChrome === "mac-overlay") return "macos";
  const hint = `${input?.platform ?? (typeof navigator !== "undefined" ? navigator.platform : "")} ${
    input?.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "")
  }`.toLowerCase();
  if (/\bwin/.test(hint)) return "windows";
  if (/mac|darwin/.test(hint)) return "macos";
  return "linux";
}

export function resolveWindowChrome(input: { hostChrome: unknown; fullscreen: boolean }): WindowChrome {
  if (input.hostChrome !== "mac-overlay") return "system";
  return input.fullscreen ? "mac-fullscreen" : "mac-overlay";
}

export function isWindowFullscreenAtZoom(metrics: {
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
  zoomFactor?: number;
}): boolean {
  const { innerWidth, innerHeight, screenWidth, screenHeight } = metrics;
  if (innerWidth === screenWidth && innerHeight === screenHeight) {
    return true;
  }
  const zoom =
    typeof metrics.zoomFactor === "number" &&
    Number.isFinite(metrics.zoomFactor) &&
    metrics.zoomFactor > 0
      ? metrics.zoomFactor
      : 1;
  if (Math.abs(zoom - 1) <= 1e-4) {
    return false;
  }
  return (
    Math.abs(innerWidth * zoom - screenWidth) <= 2 &&
    Math.abs(innerHeight * zoom - screenHeight) <= 2
  );
}

// A fullscreen macOS window fills its screen exactly; a zoomed one stops below the menu bar.
function isWindowFullscreen(zoomFactor?: number): boolean {
  const parsedDomZoom =
    typeof document !== "undefined"
      ? Number(document.documentElement?.dataset?.appZoom ?? "") / 100
      : Number.NaN;
  const effectiveZoom =
    typeof zoomFactor === "number" && Number.isFinite(zoomFactor) && zoomFactor > 0
      ? zoomFactor
      : Number.isFinite(parsedDomZoom) && parsedDomZoom > 0
        ? parsedDomZoom
        : 1;
  return isWindowFullscreenAtZoom({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    zoomFactor: effectiveZoom,
  });
}

export function syncWindowChrome(zoomFactor?: number): WindowChrome {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return "system";
  }
  const next = resolveWindowChrome({
    hostChrome: (window as { __KS_WINDOW_CHROME__?: unknown }).__KS_WINDOW_CHROME__,
    fullscreen: isWindowFullscreen(zoomFactor),
  });
  document.documentElement.dataset.windowChrome = next;
  return next;
}

export function wireWindowChrome(): void {
  const apply = () => {
    syncWindowChrome();
  };
  apply();
  window.addEventListener("resize", apply);
}
