import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { appUpdateStore } from "../settings/appUpdater.ts";
import { SettingsAppUpdateIsland } from "./SettingsAppUpdateIsland.tsx";

let groupEl: HTMLElement;
let ribbonDot: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

beforeEach(() => {
  appUpdateStore.getState().reset();
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");

  ribbonDot = document.createElement("span");
  ribbonDot.id = "ribbon-update-dot";
  ribbonDot.hidden = true;
  document.body.append(ribbonDot);

  groupEl = document.createElement("div");
  groupEl.id = "settings-app-update-group";
  groupEl.dataset.reactIsland = "settings-app-update";
  document.body.append(groupEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);
});

afterEach(() => {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  appUpdateStore.getState().reset();
  unmountRoot?.();
  unmountRoot = null;
  cleanup();
  document.body.replaceChildren();
});

test("SettingsAppUpdateIsland runs check -> available -> install progress -> restart lifecycle", async () => {
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "app_update_check") {
      return {
        current_version: "0.1.1",
        available: true,
        version: "0.2.0",
        body: "New React Islands HUD",
        pub_date: "2026-12-01",
        release_url: "https://github.com/vzt7/keystave/releases/latest",
      };
    }
    if (cmd === "app_update_install") {
      const ch = args?.onEvent as { onmessage?: (e: unknown) => void } | undefined;
      ch?.onmessage?.({ kind: "progress", downloaded_bytes: 500, total_bytes: 1000 });
      ch?.onmessage?.({ kind: "downloaded" });
      ch?.onmessage?.({ kind: "installed" });
      return { version: "0.2.0", restart_required: true };
    }
    if (cmd === "app_restart") {
      return null;
    }
    return null;
  });

  class FakeChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }

  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: { invoke, Channel: FakeChannel },
  };

  const root = renderRootSync(rootEl, <SettingsAppUpdateIsland />);
  unmountRoot = () => root.unmount();

  expect(document.getElementById("settings-app-version-pill")?.textContent).toBe("v0.1.0");
  expect(document.getElementById("settings-install-update-btn")?.hidden).toBe(true);

  // Trigger manual check
  fireEvent.click(document.getElementById("settings-check-update-btn")!);
  await waitFor(() => {
    expect(
      document.getElementById("settings-update-status-pill")?.getAttribute("data-update-state"),
    ).toBe("available");
  });
  expect(document.getElementById("settings-app-version-pill")?.textContent).toBe("v0.1.1");
  expect(document.getElementById("settings-update-detail-title")?.textContent).toContain("v0.2.0");
  expect(document.getElementById("settings-update-notes")?.textContent).toBe("New React Islands HUD");
  expect(document.getElementById("settings-install-update-btn")?.hidden).toBe(false);
  expect(ribbonDot.hidden).toBe(false);

  // Install update -> installed state reveals restart button
  fireEvent.click(document.getElementById("settings-install-update-btn")!);
  await waitFor(() => {
    expect(
      document.getElementById("settings-update-status-pill")?.getAttribute("data-update-state"),
    ).toBe("installed");
  });
  expect(document.getElementById("settings-restart-update-btn")?.hidden).toBe(false);
  expect(ribbonDot.getAttribute("data-update-tone")).toBe("installed");

  // A refused release must leave the update installed and restart available.
  invoke.mockRejectedValueOnce(new Error("unsaved document"));
  fireEvent.click(document.getElementById("settings-restart-update-btn")!);
  await waitFor(() => {
    expect(invoke).toHaveBeenCalledWith("app_restart", {});
  });
  expect(document.getElementById("settings-update-status-pill")?.getAttribute("data-update-state")).toBe("installed");
  fireEvent.click(document.getElementById("settings-restart-update-btn")!);
  await waitFor(() => expect(invoke.mock.calls.filter(([cmd]) => cmd === "app_restart")).toHaveLength(2));
});
