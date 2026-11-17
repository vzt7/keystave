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

// A fullscreen macOS window fills its screen exactly; a zoomed one stops below the menu bar.
function isWindowFullscreen(): boolean {
  return window.innerWidth === window.screen.width && window.innerHeight === window.screen.height;
}

export function wireWindowChrome(): void {
  const apply = () => {
    document.documentElement.dataset.windowChrome = resolveWindowChrome({
      hostChrome: (window as { __KS_WINDOW_CHROME__?: unknown }).__KS_WINDOW_CHROME__,
      fullscreen: isWindowFullscreen(),
    });
  };
  apply();
  window.addEventListener("resize", apply);
}
