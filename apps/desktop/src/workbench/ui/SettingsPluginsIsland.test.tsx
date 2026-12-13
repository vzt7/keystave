import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { closeAllKsModals } from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { renderSettingsPluginsManager } from "../settings/pluginManager.ts";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";
import { SettingsPluginsIsland } from "./SettingsPluginsIsland.tsx";

let portal: HTMLElement;
let paneEl: HTMLElement;
let rootEl: HTMLElement;
let unmountRoot: (() => void) | null = null;

beforeEach(() => {
  wb.currentLang = "zh";
  hudStore.getState().setLang("zh");

  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  paneEl = document.createElement("div");
  paneEl.id = "settings-plugins-section";
  paneEl.dataset.reactIsland = "settings-plugins";
  document.body.append(paneEl);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);
});

afterEach(() => {
  closeAllKsModals();
  unmountRoot?.();
  unmountRoot = null;
  wb.pluginHost = null;
  cleanup();
  document.body.replaceChildren();
});

test("SettingsPluginsIsland renders builtin/official plugins, toggles, edits settings, and confirms reset", async () => {
  const settingsMap = new Map<string, unknown>([["threshold", 3]]);
  const records = [
    {
      trustTier: "builtin",
      enabled: true,
      active: true,
      state: "active",
      error: null,
      definition: {
        manifest: {
          id: "core-canvas",
          name: { zh: "核心画布", en: "Core Canvas" },
          description: { zh: "内置渲染内核", en: "Built-in renderer" },
          version: "1.0.0",
          author: "Keystave",
          slots: ["canvas.view"],
        },
      },
    },
    {
      trustTier: "official",
      enabled: true,
      active: true,
      state: "active",
      error: null,
      definition: {
        manifest: {
          id: "risk-radar",
          name: { zh: "风险雷达", en: "Risk Radar" },
          description: { zh: "识别高风险断链", en: "Detect high-risk breaks" },
          version: "0.2.0",
          slots: ["canvas.decorator", "canvas.cardChip"],
          settingsSchema: [
            {
              key: "threshold",
              type: "number",
              label: { zh: "告警阈值", en: "Alert Threshold" },
              default: 2,
              min: 1,
              max: 10,
            },
          ],
        },
      },
    },
  ];

  const setPluginEnabled = vi.fn(async (pid: string, next: boolean) => {
    const rec = records.find((r) => r.definition.manifest.id === pid);
    if (rec) {
      rec.enabled = next;
      rec.active = next;
      rec.state = next ? "active" : "disabled";
    }
    return true;
  });
  const setPluginSetting = vi.fn((_pid: string, key: string, val: unknown) => {
    settingsMap.set(key, val);
    return val;
  });
  const resetPluginSettings = vi.fn(() => {
    settingsMap.set("threshold", 2);
  });

  wb.pluginHost = {
    getInstalledPlugins: () => records,
    getPlugin: (pid: string) => records.find((r) => r.definition.manifest.id === pid),
    getPluginSetting: (_pid: string, key: string, defVal: unknown) =>
      settingsMap.get(key) ?? defVal,
    setPluginEnabled,
    setPluginSetting,
    resetPluginSettings,
    reloadPlugin: vi.fn(async () => true),
  } as unknown as typeof wb.pluginHost;

  const root = renderRootSync(
    rootEl,
    <>
      <SettingsPluginsIsland />
      <ActionConfirmDialog />
    </>,
  );
  unmountRoot = () => root.unmount();

  expect(paneEl.querySelectorAll(".ks-plugin-card").length).toBe(2);
  expect(paneEl.querySelector(".is-builtin-locked")?.textContent).toBe("核心常驻");
  const detailsEls = Array.from(paneEl.querySelectorAll<HTMLDetailsElement>(".ks-plugin-slots-details"));
  expect(detailsEls.length).toBe(2);
  expect(detailsEls.every((el) => el.open === false)).toBe(true);
  expect(paneEl.querySelectorAll(".ks-plugin-slot-pill").length).toBeGreaterThan(0);

  // Edit numeric setting
  const numInput = paneEl.querySelector<HTMLInputElement>(
    '[data-plugin-setting-key="threshold"]',
  )!;
  expect(numInput.value).toBe("3");
  fireEvent.change(numInput, { target: { value: "5" } });
  expect(setPluginSetting).toHaveBeenCalledWith("risk-radar", "threshold", 5);

  // Reset triggers ActionConfirmDialog -> confirming calls resetPluginSettings
  fireEvent.click(paneEl.querySelector('[data-plugin-settings-reset="risk-radar"]')!);
  expect(portal.querySelector("#ks-action-confirm-modal:not([data-closed])")).not.toBeNull();
  fireEvent.click(document.getElementById("submit-action-confirm-modal-btn")!);
  await waitFor(() => {
    expect(resetPluginSettings).toHaveBeenCalledWith("risk-radar");
  });
  expect(
    paneEl.querySelector<HTMLInputElement>('[data-plugin-setting-key="threshold"]')?.value,
  ).toBe("2");

  // Toggle official plugin off
  fireEvent.click(paneEl.querySelector('[data-plugin-toggle="risk-radar"]')!);
  await waitFor(() => {
    expect(setPluginEnabled).toHaveBeenCalledWith("risk-radar", false);
  });

  // Switch to EN updates localized titles
  act(() => {
    wb.currentLang = "en";
    hudStore.getState().setLang("en");
    renderSettingsPluginsManager();
  });
  expect(paneEl.querySelector('[data-plugin-id="core-canvas"] .plugin-name')?.textContent).toBe(
    "Core Canvas",
  );
});
