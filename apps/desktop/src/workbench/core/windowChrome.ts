// Window chrome (`<html data-window-chrome>`): the native macOS window overlays its title bar on the
// top bar (`desktop_shell.rs`, `TitleBarStyle::Overlay`), so the top bar's left track clears the
// traffic lights, except in fullscreen, where macOS hides them. Other platforms keep the system title bar.
import { isNativeTauriWindow } from "./ipc.ts";

export type WindowChrome = "system" | "mac-overlay" | "mac-fullscreen";

export function resolveWindowChrome(input: {
  nativeWindow: boolean;
  userAgent: string;
  fullscreen: boolean;
}): WindowChrome {
  if (!input.nativeWindow || !/\bMacintosh\b/.test(input.userAgent)) return "system";
  return input.fullscreen ? "mac-fullscreen" : "mac-overlay";
}

// A fullscreen macOS window fills its screen exactly; a zoomed one stops below the menu bar.
function isWindowFullscreen(): boolean {
  return window.innerWidth === window.screen.width && window.innerHeight === window.screen.height;
}

export function wireWindowChrome(): void {
  const apply = () => {
    document.documentElement.dataset.windowChrome = resolveWindowChrome({
      nativeWindow: isNativeTauriWindow(),
      userAgent: navigator.userAgent,
      fullscreen: isWindowFullscreen(),
    });
  };
  apply();
  window.addEventListener("resize", apply);
}
