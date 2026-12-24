// A single device preference. Never persist the project, selection or guide origin.
const key = "keystave.followMcpEdits";

export function readMcpFollowPreference(): boolean {
  try {
    return window.localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

export function saveMcpFollowPreference(enabled: boolean) {
  try {
    window.localStorage.setItem(key, enabled ? "on" : "off");
  } catch {
    // Storage can be disabled. The running workbench still honors the switch.
  }
}
